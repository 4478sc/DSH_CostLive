/**
 * Live dashboard support.
 *
 * `collectLiveReport` reuses the same discovery/fold/report pipeline as the CLI.
 * `renderLiveDocument` reuses the standalone report renderer and only splits its
 * CSS / `.wrap` markup, so the live page keeps the exact report styling and
 * layout. The browser swaps that `.wrap` on every refresh.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sortSessionResults } from './activity.mjs';
import { analyzeEvents } from './engine.mjs';
import { loadPricing, loadUsdPricing, priceTier, resolvePrice } from './pricing.mjs';
import { loadProviderPricing } from './provider-pricing.mjs';
import { providerPageFileName, providerPageHref, writeProviderPages } from './pricing-pages.mjs';
import { buildReport } from './report-data.mjs';
import { buildReportDataset, escapeHtml, renderHtml } from './report-html.mjs';
import { discoverSessions, readSession } from './sessions.mjs';
import { fileFingerprint, pricingFingerprint, projectionFingerprint } from './live-cache.mjs';
import { sortCostMicro } from './money.mjs';
import { applyOfficialOverlay, loadOfficialReport, loadOfficialState, officialWindowTotals } from './opencode-usage.mjs';
import { loadSources } from './sources.mjs';
import { timeRangeRuntimeSource } from './time-range.mjs';
import { DEFAULT_LOCALE, MESSAGES, normalizeLocale, t } from './i18n.mjs';
import { loadBilling } from './billing-config.mjs';
import { normalizeBilling, shanghaiDay } from './billing.mjs';
import { billingClientSource } from './billing-ui.mjs';
import { themeBootstrapScript, themeRuntimeScript } from './theme.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Browser refresh cadence used by every live mode. */
export const DEFAULT_INTERVAL_MS = 20_000;
/** Guard-rail so a mistyped `--interval 0` cannot hammer the disk. */
export const MIN_INTERVAL_MS = 5_000;
export const DEFAULT_PORT = 4173;
export const DEFAULT_OUTPUT = resolve(HERE, '..', 'out', 'dsh-cost-live.html');
export const LIVE_ENDPOINT = '/api/fragment';
export const LIVE_VERSION = 1;

const CLIENT_SOURCE = readFileSync(new URL('./live-client.js', import.meta.url), 'utf8');

/**
 * Live-dock CSS. Appended after the report CSS, so the report itself is
 * untouched; every selector is namespaced with `ld-` / `.live-dock`.
 */
const LIVE_CSS = `
  body.live-body { padding-bottom: 152px; }
  .live-dock {
    position: fixed; right: 20px; bottom: 20px; z-index: 1000; width: 272px;
    padding: 12px 14px 11px; background: var(--dock-bg);
    border: 1px solid var(--line); border-radius: 14px;
    box-shadow: var(--dock-shadow);
    backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
    color: var(--text);
    font: 12px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif;
  }
  .live-dock * { box-sizing: border-box; }
  .ld-head { display: flex; align-items: center; gap: 7px; }
  .ld-dot {
    flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-ring); animation: ld-breathe 2.4s ease-in-out infinite;
  }
  .ld-label { font-weight: 650; letter-spacing: .01em; }
  .ld-time { margin-left: auto; color: var(--muted); font: 11px/1.45 var(--mono); font-variant-numeric: tabular-nums; }
  .ld-progress { height: 3px; margin: 9px 0 8px; border-radius: 999px; background: var(--bg-bar); overflow: hidden; }
  .ld-progress i {
    display: block; width: 0; height: 100%; border-radius: 999px;
    background: var(--accent); transition: width .24s linear;
  }
  .ld-sub { color: var(--muted); font-size: 11px; }
  .ld-metrics { margin-top: 7px; font-size: 12.5px; font-weight: 600; font-variant-numeric: tabular-nums; letter-spacing: -.01em; white-space: pre-line; line-height: 1.5; }
  .ld-actions { display: flex; align-items: center; gap: 6px; margin-top: 10px; }
  .ld-btn {
    appearance: none; border: 1px solid var(--line); background: var(--control-bg); color: var(--text);
    border-radius: 8px; padding: 4px 10px; font: inherit; font-size: 11.5px; cursor: pointer;
    transition: background .15s ease, border-color .15s ease;
  }
  .ld-btn:hover { background: var(--bg-subtle-hover); border-color: var(--control-border-hover); }
  .ld-btn:disabled { opacity: .55; cursor: default; }
  .ld-link { margin-left: auto; color: var(--accent); font-size: 11.5px; font-weight: 550; text-decoration: none; }
  .ld-link:hover { text-decoration: underline; }
  .ld-link[hidden] { display: none; }
  .ld-note { margin-top: 9px; padding: 7px 9px; border-radius: 8px; background: var(--warn-soft); color: var(--warn); font-size: 11px; line-height: 1.5; }
  .ld-note[hidden] { display: none !important; }
  .ld-note.error { background: var(--bg-danger); color: var(--text-danger); }
  .live-dock[data-state="error"] .ld-dot { background: var(--danger-dot); box-shadow: 0 0 0 3px var(--danger-ring); animation: none; }
  .live-dock[data-state="error"] .ld-progress i { background: var(--danger-dot); }
  .live-dock[data-state="paused"] .ld-dot,
  .live-dock[data-state="static"] .ld-dot { background: var(--paused-dot); box-shadow: none; animation: none; }
  .live-dock[data-state="paused"] .ld-progress i,
  .live-dock[data-state="static"] .ld-progress i { background: var(--paused-dot); }
  .live-dock[data-state="stale"] .ld-dot { background: var(--stale-dot); box-shadow: 0 0 0 3px var(--stale-ring); animation: none; }
  .live-dock[data-state="stale"] .ld-progress i { background: var(--stale-dot); }
  .live-dock[data-state="loading"] .ld-dot { animation-duration: .8s; }
  .live-dock.ld-pulse { animation: ld-dock-pulse .9s ease-out; }
  .card.money.ld-flash { animation: ld-card-flash 1.6s ease-out; }
  @keyframes ld-breathe {
    0%, 100% { box-shadow: 0 0 0 3px var(--accent-ring); }
    50% { box-shadow: 0 0 0 5px var(--accent-ring-soft); }
  }
  @keyframes ld-dock-pulse { from { border-color: var(--accent); } to { border-color: var(--line); } }
  @keyframes ld-card-flash { from { background: var(--flash-bg); } to { background: var(--card); } }
  @media (max-width: 640px) {
    body.live-body { padding-bottom: 196px; }
    .live-dock { left: 12px; right: 12px; bottom: 12px; width: auto; }
  }
  @media (prefers-reduced-motion: reduce) {
    .ld-dot, .live-dock.ld-pulse, .card.money.ld-flash { animation: none !important; }
  }
`;

/** Parse a date bound exactly like the CLI (`date-only` means local day boundary). */
export function parseDateBound(value, endOfDay) {
  if (value === undefined) return undefined;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/u.test(value);
  const ms = Date.parse(dateOnly ? `${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}` : value);
  if (!Number.isFinite(ms)) throw new Error(`invalid date: ${value}`);
  return ms;
}

/** Filter and sort analyzed sessions with the same semantics as `dsh-cost list`. */
function filterResults(results, options) {
  let filtered = results;
  if (typeof options.model === 'string' && options.model !== '') {
    const needle = options.model.toLowerCase();
    filtered = filtered.filter((result) =>
      result.analysis.byModel.some((entry) => String(entry.model ?? '').toLowerCase().includes(needle)),
    );
  }
  if (options.pricedOnly === true)
      filtered = filtered.filter(
        (result) => (result.analysis.totals.costMicroCny ?? 0) > 0 || (result.analysis.totals.costMicroUsd ?? 0) > 0,
      );
  if (options.includeEmpty !== true) filtered = filtered.filter((result) => result.analysis.totals.samples > 0);
  // Match the CLI: cost decides --top selection, then running sessions float up.
  filtered.sort(
    (a, b) =>
      sortCostMicro(b.analysis.totals) - sortCostMicro(a.analysis.totals) ||
      (b.meta.createdAt ?? 0) - (a.meta.createdAt ?? 0),
  );
  if (options.top !== undefined) filtered = filtered.slice(0, options.top);
  return sortSessionResults(filtered);
}

/**
 * Collect one fresh report. Synchronous by design: one scan takes ~0.2 s on a
 * normal DSH home, and the server serializes refresh requests.
 *
 * @param {object} options - home/pricing/model/workspace/since/until/top filters.
 * @returns {object} the same document emitted by `dsh-cost report --format json`.
 */
export function collectLiveReport(options = {}) {
  const billing = normalizeBilling({ ...(options.billingDocument ?? loadBilling(options.billingPath)), ...(options.billingMode ? { mode: options.billingMode } : {}) });
  if (billing.mode === 'real' && (options.model || options.workspace || options.top || options.pricedOnly)) throw new Error('Real pricing requires the complete subscription scope; model/workspace/top/priced-only filters are unsupported');
  const sources = loadSources({
    sources: options.sources,
    sourcesPath: options.sourcesPath,
    home: options.home,
  });
  const pricing =
    options.pricingDocument ??
    loadPricing(options.pricingPath === undefined ? undefined : resolve(options.pricingPath));
  const usdPricing =
    options.usdPricingDocument ??
    loadUsdPricing(options.usdPricingPath === undefined ? undefined : resolve(options.usdPricingPath));
  // Provider-scoped card (AICodeMirror). Only its own route is priced from it,
  // so an unrelated provider with the same model id keeps its old price.
  const providerPricing =
    options.providerPricingDocument ??
    loadProviderPricing(options.providerPricingPath === undefined ? undefined : resolve(options.providerPricingPath));
  // Optional per-session analysis cache used by the live worker. The price
  // documents are part of the identity, so a pricing edit clears old rates.
  const analysisCache = options.analysisCache ?? null;
  if (analysisCache !== null && typeof analysisCache.prepare === 'function') {
    analysisCache.prepare(pricingFingerprint({ pricing, usdPricing, providerPricing }));
  }
  const billingDate = (value) => {
    if (value === undefined) return undefined;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      if (!Number.isFinite(Date.parse(value + 'T00:00:00Z')) || new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value) throw new Error('Invalid billing date');
      return value;
    }
    if (!/(Z|[+-]\d{2}:\d{2})$/.test(value)) throw new Error('Real pricing ISO dates require an explicit time zone');
    const day = shanghaiDay(Date.parse(value)); if (!day) throw new Error('Invalid billing date'); return day;
  };
  const billingBounds = billing.mode === 'real' ? { since: billingDate(options.since), until: billingDate(options.until) } : {};
  const since = billing.mode === 'real' ? undefined : parseDateBound(options.since, false);
  const until = billing.mode === 'real' ? undefined : parseDateBound(options.until, true);
  const results = [];
  const sourceStats = [];
  for (const source of sources) {
    if (!existsSync(source.home)) {
      const message = `DSH 数据目录不存在: ${source.home}`;
      if (typeof options.onWarning === 'function') options.onWarning(`${source.label}: ${message}`);
      sourceStats.push({ label: source.label, home: source.home, sessions: 0, error: message });
      continue;
    }
    let scanned = 0;
    const descriptors = discoverSessions({ home: source.home, workspace: options.workspace, since: billing.mode === 'real' ? undefined : since, until: billing.mode === 'real' ? undefined : until });
    const sourceKey = `${source.label}\u0000${source.home}`;
    for (const descriptor of descriptors) {
      const cacheKey = analysisCache !== null ? `${sourceKey}\u0000${descriptor.logPath}` : null;
      try {
        let fingerprint = null;
        if (analysisCache !== null) {
          try {
            fingerprint = `${fileFingerprint(descriptor.logPath)}|${projectionFingerprint(source.home, descriptor)}`;
          } catch {
            fingerprint = null;
          }
        }
        if (fingerprint !== null) {
          const cached = analysisCache.get(cacheKey, fingerprint);
          if (cached !== null) {
            // Fresh wrapper objects: the official overlay mutates result and
            // result.meta, so cached entries must stay pristine between scans.
            results.push({
              meta: { ...cached.meta, source: source.label, sourceHome: source.home },
              analysis: cached.analysis,
              projection: cached.projection,
            });
            scanned += 1;
            continue;
          }
        }
        const { meta, events, projection } = readSession(descriptor);
        const analysis = analyzeEvents(events, pricing, usdPricing, providerPricing);
        if (analysisCache !== null && fingerprint !== null) {
          let after = null;
          try {
            after = `${fileFingerprint(descriptor.logPath)}|${projectionFingerprint(source.home, descriptor)}`;
          } catch {
            after = null;
          }
          // A file still being appended/replaced between the two stats is
          // used for this scan but not cached; the next scan re-reads it.
          if (after === fingerprint) {
            analysisCache.set(cacheKey, fingerprint, { meta: { ...meta }, analysis, projection });
          }
        }
        meta.source = source.label;
        meta.sourceHome = source.home;
        results.push({ meta, analysis, projection });
        scanned += 1;
      } catch (error) {
        if (typeof options.onWarning === 'function') {
          options.onWarning(`${source.label}: 无法读取 ${descriptor.logPath}: ${error.message}`);
        }
      }
    }
    sourceStats.push({ label: source.label, home: source.home, sessions: scanned, error: null });
  }
  if (sourceStats.every((source) => source.error !== null)) {
    throw new Error(`没有可用的 DSH 数据目录：${sources.map((source) => `${source.label}=${source.home}`).join(', ')}`);
  }
  const filtered = filterResults(results, options);
  let official = null;
  try {
    const officialReport = loadOfficialReport({
      officialPath: options.officialPath ?? options.official,
      enabled: billing.mode !== 'real' && options.official !== false && options.noOfficial !== true,
    });
    if (officialReport !== null && billing.mode !== 'real') {
      const tierOf = (model, at) => {
        const resolved = resolvePrice(model, pricing);
        return resolved === null ? null : priceTier(resolved.price, at);
      };
      const stats = applyOfficialOverlay(filtered, {
        records: officialReport.records,
        providers: officialReport.config.providers,
        usdRates: officialReport.config.usdRates ?? {},
        tierOf,
      });
      const officialState = loadOfficialState(officialReport.config.store);
      official = {
        store: officialReport.config.store,
        requests: officialReport.summary.requests,
        sessions: stats.applied,
        skippedMixed: stats.skippedMixed,
        windows: officialWindowTotals(officialReport.records),
        storeUpdatedAt: officialState?.lastSyncAt ?? null,
        syncError: officialState?.lastError ?? null,
      };
    }
  } catch (error) {
    if (typeof options.onWarning === 'function') options.onWarning(`official usage ignored: ${error.message}`);
  }
  for (const source of sourceStats) {
    source.sessions = filtered.filter((result) => result.meta.source === source.label).length;
  }
  const report = buildReport({
    home: sources[0].home,
    sources: sourceStats,
    pricing,
    results: filtered,
    generatedAt: Date.now(),
    billing,
    billingBounds,
  });
  if (official !== null) report.official = official;
  return report;
}

/**
 * Split the standalone report into its CSS and its `.wrap` markup.
 * @param {string} html - output of `renderHtml(report)`.
 * @returns {{styles: string, body: string}}
 */
export function splitReportHtml(html) {
  const style = /<style>([\s\S]*?)<\/style>/u.exec(html);
  const openTag = '<div class="wrap">';
  const start = html.indexOf(openTag);
  const script = html.indexOf('<script>', start + openTag.length);
  const end = html.lastIndexOf('</div>', script === -1 ? html.length : script);
  if (style === null || start === -1 || end <= start) {
    throw new Error('无法解析 dsh-cost 报告 HTML（模板结构已变化？）');
  }
  return { styles: style[1], body: html.slice(start, end + '</div>'.length) };
}

/** Public API answer for `/api/fragment` and `GET /api/report`. */
export function summarizeReport(report) {
  return {
    generatedAt: report.generatedAt,
    generatedAtISO: report.generatedAtISO,
    home: report.home,
    sources: report.sources ?? [],
    currency: report.currency,
    billingMode: report.billing?.config.mode ?? 'usage',
    timeZone: report.realPricing?.timeZone ?? null,
    unitTokens: report.unitTokens,
    sessions: report.summary.sessions,
    pricedSessions: report.summary.pricedSessions,
    costCny: report.summary.costCny,
    costUsd: report.summary.costUsd ?? 0,
    totalTokens: report.summary.totalTokens,
    inputTokens: report.summary.inputTokens,
    outputTokens: report.summary.outputTokens,
    cacheReadTokens: report.summary.cacheReadTokens,
    cacheWriteTokens: report.summary.cacheWriteTokens,
    cacheHit: report.summary.cacheHit,
    unpricedModels: report.summary.unpricedModels,
  };
}

/** HTML body fragment swapped into the open page on every refresh. */
export function renderLiveFragment(report, options = {}) {
  const locale = options.locale;
  // The fragment is the dashboard body, so it carries the same provider links as
  // the full page; swapping it never drops the price section.
  const { body } = splitReportHtml(
    renderHtml(report, {
      locale,
      providerPricing: options.providerPricing,
      usdPricing: options.usdPricing,
      pricingHref: options.pricingHref,
    }),
  );
  return {
    generatedAt: report.generatedAt,
    generatedAtISO: report.generatedAtISO,
    summary: summarizeReport(report),
    html: body,
    dataset: buildReportDataset(report),
    locale: normalizeLocale(locale),
    messages: MESSAGES[normalizeLocale(locale)],
  };
}

/** Escape a JSON value so it is safe inside an inline `<script>`. */
function scriptJson(value) {
  return JSON.stringify(value)
    .replace(/</gu, '\\u003c')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029');
}

/**
 * Build the complete live page.
 *
 * @param {object} options
 * @param {object} options.report - report object from `collectLiveReport`.
 * @param {'http'|'file'} [options.mode] - polling source.
 * @param {number} [options.intervalMs] - refresh cadence.
 * @param {boolean} [options.autoReload] - file mode only: reload after `intervalMs`.
 * @param {string|null} [options.serverUrl] - "open the live version" link in file mode.
 * @param {string} [options.title]
 * @returns {string} standalone HTML document.
 */
export function renderLiveDocument(options) {
  const {
    report,
    mode = 'http',
    intervalMs = DEFAULT_INTERVAL_MS,
    autoReload = false,
    serverUrl = null,
    locale: rawLocale = DEFAULT_LOCALE,
    title = null,
  } = options;
  const locale = normalizeLocale(rawLocale);
  // In http mode the links are same-origin routes; a static file page points at
  // the companion pricing-<id>.html files written next to it.
  const pricingHref =
    typeof options.pricingHref === 'function'
      ? options.pricingHref
      : (id) => (mode === 'file' ? providerPageFileName(id) : providerPageHref(id));
  const { styles, body } = splitReportHtml(
    renderHtml(report, { locale, providerPricing: options.providerPricing, usdPricing: options.usdPricing, pricingHref }),
  );
  const bodyWithId = body.replace('<div class="wrap">', '<div class="wrap" id="live-wrap">');
  const config = {
    version: LIVE_VERSION,
    mode: mode === 'file' ? 'file' : 'http',
    intervalMs,
    autoReload: mode === 'file' && autoReload === true,
    generatedAt: report.generatedAt,
    endpoint: LIVE_ENDPOINT,
    serverUrl,
    locale,
    messages: MESSAGES[locale],
  };

  return `<!doctype html>
<html lang="${locale === 'en' ? 'en' : 'zh-CN'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Cache-Control" content="no-cache, no-store, must-revalidate">
<meta name="color-scheme" content="light dark">
<script>${themeBootstrapScript()}</script>
<meta name="generator" content="dsh-cost live ${LIVE_VERSION}">
<title>${escapeHtml(title ?? t(locale, 'app.title'))}</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%230f766e'/%3E%3Ctext x='16' y='22' font-family='sans-serif' font-size='16' font-weight='700' text-anchor='middle' fill='white'%3E%C2%A5%3C/text%3E%3C/svg%3E">
<style>
${styles}${LIVE_CSS}</style>
</head>
<body class="live-body">
${bodyWithId}
<noscript><style>.theme-selector{display:none!important}</style><div class="note warn">${escapeHtml(t(locale, 'noscript'))}</div></noscript>
<script>window.__DSH_LIVE__ = ${scriptJson({ ...config, locale, messages: MESSAGES[locale] })};</script>
<script>
${themeRuntimeScript()}
${timeRangeRuntimeSource()}
${billingClientSource()}
</script>
<script>
${CLIENT_SOURCE}
</script>
</body>
</html>`;
}

/**
 * Atomically write a standalone live HTML file.
 * @returns {string} absolute path written.
 */
export function writeLiveSnapshot(options) {
  const target = resolve(options.outPath);
  mkdirSync(dirname(target), { recursive: true });
  const html = renderLiveDocument(options);
  const temporary = `${target}.${process.pid}.${Date.now().toString(36)}.tmp`;
  writeFileSync(temporary, html, 'utf8');
  try {
    renameSync(temporary, target);
  } catch {
    // Some Windows setups refuse to replace a file another process holds open;
    // fall back to a direct write rather than leaving the dashboard unbuilt.
    writeFileSync(target, html, 'utf8');
    try {
      unlinkSync(temporary);
    } catch {
      /* best effort */
    }
  }
  // A file:// snapshot cannot serve /pricing/<id>, so the companion pages are
  // written next to it and the links stay relative.
  try {
    const report = options.report;
    if (report !== null && report !== undefined && report.summary !== undefined) {
      writeProviderPages({
        outPath: target,
        report,
        card: options.providerPricing ?? safeCard(),
        usdPricing: options.usdPricing ?? safeUsd(),
        pricing: report.pricing ?? null,
        locale: options.locale,
      });
    }
  } catch {
    /* the snapshot itself is still useful without its companion pages */
  }
  return target;
}

/** Provider card from config/, or null. */
function safeCard() {
  try {
    return loadProviderPricing();
  } catch {
    return null;
  }
}

/** USD table from config/, or null. */
function safeUsd() {
  try {
    return loadUsdPricing();
  } catch {
    return null;
  }
}
