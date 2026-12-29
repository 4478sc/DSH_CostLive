/**
 * Live dashboard HTTP server.
 *
 * Routes (GET/HEAD unless noted, no directory serving):
 *   /                 the live page (server-rendered snapshot + polling client)
 *   /api/fragment     report body + metadata; optional ?since=<version> returns
 *                     a small unchanged envelope when the content matches
 *   /api/report       the same JSON document as `dsh-cost report --format json`
 *   /api/health       liveness/scan diagnostics (never triggers a scan)
 *   /api/billing      local settings (PUT is loopback-only, same-origin JSON)
 *   /api/report.csv   current server report in CSV format
 *   /pricing/<id>     one standalone price page per provider; a legacy id (such
 *                     as /pricing/deepseek) redirects to the canonical page
 *
 * Scans run in a persistent worker thread. The HTTP server never scans inline:
 * every route reads the atomically published last-good snapshot, so a 30-second
 * scan cannot block requests or health checks.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { formatMoney } from './money.mjs';
import { formatTokens, loadUsdPricing } from './pricing.mjs';
import { loadProviderPricing } from './provider-pricing.mjs';
import { canonicalPageId, providerPageHref, renderProviderPage } from './pricing-pages.mjs';
import {
  DEFAULT_INTERVAL_MS,
  DEFAULT_PORT,
  LIVE_VERSION,
  renderLiveDocument,
  renderLiveFragment,
  summarizeReport,
} from './live.mjs';
import {
  liveContentVersion,
  providerDocsFingerprint,
  reportContentFingerprint,
} from './live-cache.mjs';
import { localeFromAcceptLanguage, normalizeLocale } from './i18n.mjs';
import { themeBootstrapScript } from './theme.mjs';
import { loadBilling, saveBilling } from './billing-config.mjs';
import { toCsv } from './report-data.mjs';
import { normalizeBilling } from './billing.mjs';

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  Pragma: 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  Pragma: 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const WARMING_HTML = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta http-equiv="refresh" content="2"><meta name="viewport" content="width=device-width, initial-scale=1"><script>${themeBootstrapScript()}</script><style>
:root{color-scheme:light}html[data-theme="dark"]{color-scheme:dark}
body{font-family:system-ui,sans-serif;padding:2rem;color:#334155;background:#fff}
html[data-theme="dark"] body{color:#e6edf5;background:#0f141b}
.muted{color:#64748b}
html[data-theme="dark"] .muted{color:#9ba9ba}
</style><title>CostLive</title></head>
<body>
<p>CostLive 正在预热数据… / CostLive is warming up…</p>
<p class="muted">页面会在首次扫描完成后自动刷新。</p>
</body>
</html>`;

/** `HH:mm:ss` in local time, for console lines. */
export function clockLabel(ms = Date.now()) {
  const date = new Date(ms);
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Open a URL in the platform browser without blocking (or throwing). */
export function openBrowser(url) {
  const options = { stdio: 'ignore', detached: true, windowsHide: true };
  try {
    let child;
    if (process.platform === 'win32') child = spawn('cmd', ['/c', 'start', '', url], options);
    else if (process.platform === 'darwin') child = spawn('open', [url], options);
    else child = spawn('xdg-open', [url], options);
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** Write a JSON response. */
function sendJson(response, status, value, headOnly = false) {
  const body = Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
  response.writeHead(status, { ...JSON_HEADERS, 'Content-Length': body.length });
  response.end(headOnly ? undefined : body);
}

/** Write an HTML response. */
function sendHtml(response, status, html, headOnly = false) {
  const body = Buffer.from(html, 'utf8');
  response.writeHead(status, { ...HTML_HEADERS, 'Content-Length': body.length });
  response.end(headOnly ? undefined : body);
}

/** Write a plain-text response. */
function sendText(response, status, text) {
  const body = Buffer.from(`${text}\n`, 'utf8');
  response.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': body.length,
  });
  response.end(body);
}

/** Wait for `server.listen`, resolving to the bound port. */
function listenOnce(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(server.address().port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

/**
 * Start the live server.
 *
 * @param {object} [options]
 * @param {string} [options.host='127.0.0.1']
 * @param {number} [options.port=4173] - 0 picks a free port.
 * @param {number} [options.intervalMs=20000] - background scan interval and
 *   browser refresh hint.
 * @param {object} [options.reportOptions] - home/pricing/model/... filters.
 * @param {boolean} [options.open=false] - open the page after listening.
 * @param {boolean} [options.portFallback=true] - try port+1..+20 when busy.
 * @param {string} [options.title]
 * @param {Console} [options.logger]
 * @param {boolean} [options.waitForWarmup=true] - wait for the first snapshot
 *   before resolving; with false the server listens immediately and answers
 *   /api/fragment with 503 {warming:true} until the first scan finishes.
 * @param {number} [options.scanDelayMs=0] - test-only artificial scan delay.
 * @param {object} [options.cacheOptions] - SessionAnalysisCache limits.
 * @returns {Promise<{server: import('node:http').Server, host: string, port: number, url: string, close: () => Promise<void>, refresh: () => Promise<object>, current: () => object|null}>}
 */
export async function startLiveServer(options = {}) {
  const {
    host = '127.0.0.1',
    port = DEFAULT_PORT,
    intervalMs = DEFAULT_INTERVAL_MS,
    reportOptions = {},
    open = false,
    portFallback = true,
    title = null,
    logger = console,
    locale: rawLocale = null,
    waitForWarmup = true,
    scanDelayMs = 0,
    cacheOptions,
  } = options;
  // Server default locale: --lang / DSH_COST_LANG, else zh; a request can still
  // override it with ?lang= or Accept-Language.
  const defaultLocale = normalizeLocale(rawLocale ?? 'zh');
  // With no explicit title, each render falls back to app.title in its own
  // locale (see renderLiveDocument), so an English page gets an English title.
  const pageTitle = typeof title === 'string' && title !== '' ? title : null;

  const startedAt = Date.now();
  const warned = new Set();
  const workerOptions = { ...reportOptions };
  delete workerOptions.onWarning;

  // Provider price pages read the same config documents the report uses, so a
  // custom --pricing/--usd path keeps the page and the bill in agreement.
  function providerDocs() {
    let card = reportOptions.providerPricingDocument;
    if (card === undefined) {
      try {
        card = loadProviderPricing(reportOptions.providerPricingPath === undefined ? undefined : resolve(reportOptions.providerPricingPath));
      } catch {
        card = null;
      }
    }
    let usd = reportOptions.usdPricingDocument;
    if (usd === undefined) {
      try {
        usd = loadUsdPricing(reportOptions.usdPricingPath === undefined ? undefined : resolve(reportOptions.usdPricingPath));
      } catch {
        usd = null;
      }
    }
    return { card, usd };
  }

  let snapshot = null; // { report, docs, reportFingerprint, docsFingerprint, rendered, pages }
  let lastError = null;
  let lastCacheStats = null;
  let scans = 0;
  let lastScanMs = 0;
  let lastSignature = '';
  let dirty = false; // a settings write needs a fresh report before it is clean
  let invalidationSeq = 0;
  let closed = false;
  let closing = null;
  let worker = null;
  let currentJob = null;
  let queuedJob = null;
  let timer = null;
  let nextJobId = 1;
  const pendingRequests = new Map(); // job id -> { resolve, reject }

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function staleNow() {
    return Boolean(lastError) || dirty;
  }

  function signatureOf(report) {
    return `${report.summary.sessions}|${report.summary.costMicroCny}|${report.summary.costMicroUsd}|${report.summary.totalTokens}`;
  }

  function logChange(previous, report, scanMs) {
    const signature = signatureOf(report);
    if (signature === lastSignature) return;
    lastSignature = signature;
    const parts = [
      `${report.summary.sessions} 会话`,
      formatMoney(report.summary.costMicroCny, report.summary.costMicroUsd),
      `${formatTokens(report.summary.totalTokens)} tokens`,
    ];
    if (previous !== null) {
      const deltaCny = report.summary.costMicroCny - previous.summary.costMicroCny;
      const deltaUsd = (report.summary.costMicroUsd ?? 0) - (previous.summary.costMicroUsd ?? 0);
      const deltaTokens = report.summary.totalTokens - previous.summary.totalTokens;
      if (deltaCny > 0 || deltaUsd > 0 || deltaTokens > 0) {
        parts.push(`(+${formatMoney(Math.max(0, deltaCny), Math.max(0, deltaUsd))} · +${formatTokens(deltaTokens)} tokens)`);
      }
    }
    parts.push(`${scanMs}ms`);
    logger.log?.(`[${clockLabel()}] ${parts.join(' · ')}`);
  }

  /** Atomically publish a complete successful snapshot. */
  function publishSnapshot(report, scanMs) {
    const docs = providerDocs();
    const reportFingerprint = reportContentFingerprint(report);
    const docsFingerprint = providerDocsFingerprint(docs);
    const version = liveContentVersion({ reportFingerprint, docsFingerprint, locale: defaultLocale, schema: LIVE_VERSION });
    const fragment = renderLiveFragment(report, {
      locale: defaultLocale,
      providerPricing: docs.card,
      usdPricing: docs.usd,
      pricingHref: providerPageHref,
    });
    const previous = snapshot;
    snapshot = {
      report,
      docs,
      reportFingerprint,
      docsFingerprint,
      rendered: new Map([[defaultLocale, { fragment, version }]]),
      pages: new Map(),
      publishedAt: Date.now(),
    };
    logChange(previous?.report ?? null, report, scanMs);
  }

  /** Render (and cache) the fragment for one locale against one snapshot. */
  function renderForLocale(locale) {
    const current = snapshot;
    if (current === null) throw new Error('no snapshot');
    let entry = current.rendered.get(locale);
    if (entry === undefined) {
      const version = liveContentVersion({
        reportFingerprint: current.reportFingerprint,
        docsFingerprint: current.docsFingerprint,
        locale,
        schema: LIVE_VERSION,
      });
      const fragment = renderLiveFragment(current.report, {
        locale,
        providerPricing: current.docs.card,
        usdPricing: current.docs.usd,
        pricingHref: providerPageHref,
      });
      entry = { fragment, version };
      current.rendered.set(locale, entry);
    }
    return entry;
  }

  function pageForLocale(locale) {
    const current = snapshot;
    if (current === null) throw new Error('no snapshot');
    let page = current.pages.get(locale);
    if (page === undefined) {
      page = renderLiveDocument({
        report: current.report,
        mode: 'http',
        intervalMs,
        title: pageTitle,
        serverUrl: null,
        locale,
        providerPricing: current.docs.card,
        usdPricing: current.docs.usd,
        pricingHref: providerPageHref,
      });
      current.pages.set(locale, page);
    }
    return page;
  }

  function handleWorkerMessage(message) {
    if (message === null || typeof message !== 'object') return;
    if (message.type === 'warning') {
      const text = typeof message.message === 'string' ? message.message : String(message.message ?? '');
      if (text !== '' && !warned.has(text)) {
        warned.add(text);
        logger.warn?.(`[${clockLabel()}] 警告: ${text}`);
      }
      return;
    }
    if (message.type === 'worker-error') {
      logger.warn?.(`[${clockLabel()}] 扫描线程异常: ${message.message}`);
      return;
    }
    if (message.type === 'result') {
      const waiter = pendingRequests.get(message.id);
      if (waiter === undefined) return;
      pendingRequests.delete(message.id);
      if (message.ok === true) waiter.resolve(message);
      else waiter.reject(new Error(message.error || '扫描失败'));
    }
  }

  function rejectPending(error) {
    for (const [id, waiter] of pendingRequests) {
      pendingRequests.delete(id);
      waiter.reject(error);
    }
  }

  function workerFailed(instance, error) {
    if (worker === instance) worker = null;
    const failure = error instanceof Error ? error : new Error(String(error));
    rejectPending(failure);
    if (closed) return;
    lastError = failure.message;
    if (currentJob === null && queuedJob === null) {
      scheduleNext(Math.min(intervalMs, 5000));
    }
  }

  function ensureWorker() {
    if (worker !== null) return worker;
    const instance = new Worker(new URL('./live-worker.mjs', import.meta.url), {
      workerData: {
        cacheOptions: cacheOptions ?? {},
        scanDelayMs: Number.isFinite(Number(scanDelayMs)) ? Math.max(0, Number(scanDelayMs)) : 0,
      },
    });
    worker = instance;
    instance.on('message', handleWorkerMessage);
    instance.on('error', (error) => workerFailed(instance, error));
    instance.on('exit', (code) => {
      if (worker !== instance) return;
      worker = null;
      if (!closed) workerFailed(instance, new Error(`扫描线程已退出（code ${code}）`));
    });
    // The HTTP server keeps the process alive; the worker should not.
    instance.unref?.();
    return instance;
  }

  function sendScan(job) {
    return new Promise((resolveScan, rejectScan) => {
      let instance;
      try {
        instance = ensureWorker();
      } catch (error) {
        rejectScan(error);
        return;
      }
      pendingRequests.set(job.id, { resolve: resolveScan, reject: rejectScan });
      try {
        instance.postMessage({ type: 'scan', id: job.id, options: workerOptions });
      } catch (error) {
        pendingRequests.delete(job.id);
        rejectScan(error);
      }
    });
  }

  function scheduleNext(delay) {
    if (closed) return;
    clearTimer();
    const ms = Math.max(10, Number.isFinite(delay) ? delay : 5000);
    timer = setTimeout(() => {
      timer = null;
      if (closed) return;
      requestScan({ wait: false, reason: 'background' });
    }, ms);
    timer.unref?.();
  }

  async function runScan(job) {
    try {
      const result = await sendScan(job);
      if (closed) throw new Error('live server closed');
      const scanMs = Math.max(1, Number(result.scanMs) || 0);
      publishSnapshot(result.report, scanMs);
      lastScanMs = scanMs;
      scans += 1;
      lastCacheStats = result.cache ?? lastCacheStats;
      lastError = null;
      if (job.invalidationSeqAtStart === invalidationSeq) dirty = false;
      for (const waiter of job.waiters) waiter.resolve(snapshot);
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      if (closed) {
        for (const waiter of job.waiters) waiter.reject(new Error('live server closed'));
      } else {
        lastError = failure.message;
        for (const waiter of job.waiters) waiter.reject(failure);
      }
    } finally {
      if (currentJob === job) currentJob = null;
      if (!closed) {
        if (queuedJob !== null) {
          const next = queuedJob;
          queuedJob = null;
          startJob(next);
        } else {
          scheduleNext(lastError === null ? intervalMs : Math.min(intervalMs, 5000));
        }
      }
    }
  }

  function startJob(job) {
    currentJob = job;
    job.invalidationSeqAtStart = invalidationSeq;
    clearTimer();
    void runScan(job);
  }

  /**
   * Ask the single background scan loop for a scan. With `fresh` a caller that
   * arrives during a scan waits for the next round (never the in-flight one).
   */
  function requestScan({ fresh = false, wait = false, reason = 'background' } = {}) {
    if (closed) {
      return wait ? Promise.reject(new Error('live server closed')) : undefined;
    }
    let resolveWait;
    let rejectWait;
    const promise = wait ? new Promise((resolve, reject) => { resolveWait = resolve; rejectWait = reject; }) : null;
    const waiter = wait ? { resolve: resolveWait, reject: rejectWait } : null;
    if (currentJob === null) {
      const job = { id: nextJobId++, reason, waiters: waiter ? [waiter] : [] };
      startJob(job);
    } else if (fresh) {
      if (queuedJob === null) queuedJob = { id: nextJobId++, reason, waiters: [] };
      if (waiter !== null) queuedJob.waiters.push(waiter);
    } else if (wait) {
      if (waiter !== null) currentJob.waiters.push(waiter);
    } else {
      /* a background request during an in-flight scan coalesces into it */
    }
    return promise;
  }

  const server = createServer(async (request, response) => {
    const method = request.method ?? 'GET';
    if (method === 'PUT' && ['/api/billing', '/api/billing/mode'].includes(request.url)) {
      // Custom JSON header + exact Origin stops CSRF and cross-origin writes.
      // Host checking also stops DNS rebinding against this local/trusted-LAN service.
      const peer = request.socket.remoteAddress;
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer)) { sendJson(response, 403, { error: 'Settings writes require a loopback connection; use an SSH tunnel for remote administration' }); request.resume(); return; }
      const authority = request.headers.host ?? '';
      const hostname = authority.startsWith('[') ? authority.slice(1, authority.indexOf(']')) : authority.split(':')[0];
      const address = server.address();
      const allowedHosts = ['localhost', '127.0.0.1', '::1', host, address?.address];
      const { networkInterfaces } = await import('node:os');
      for (const entries of Object.values(networkInterfaces())) for (const entry of entries ?? []) allowedHosts.push(entry.address);
      const origin = request.headers.origin;
      if (!allowedHosts.includes(hostname) || !origin || origin !== 'http://' + authority || request.headers['x-costlive-settings'] !== '1' || request.headers['content-type'] !== 'application/json' || (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin')) {
        sendJson(response, 403, { error: 'Only same-origin settings requests are allowed' }); return;
      }
      try {
        if (Number(request.headers['content-length'] ?? 0) > 65536) { sendJson(response, 413, {error:'Settings body too large'}); request.resume(); return; }
        let text = ''; let size = 0;
        for await (const chunk of request) { size += chunk.length; if (size > 65536) { sendJson(response, 413, {error:'Settings body too large'}); request.destroy(); return; } text += chunk.toString('utf8'); }
        const input = JSON.parse(text);
        const modeOnly = request.url === '/api/billing/mode';
        if (modeOnly && !['usage', 'real'].includes(input?.mode)) throw new Error('Invalid billing mode');
        const config = normalizeBilling(modeOnly ? { ...loadBilling(reportOptions.billingPath), mode: input.mode } : input);
        if (reportOptions.billingDocument || reportOptions.billingMode || reportOptions.model || reportOptions.workspace || reportOptions.top || reportOptions.pricedOnly) throw new Error('Settings are read-only when report overrides or scope filters are active');
        saveBilling(reportOptions.billingPath, config);
        // Settings changed: invalidate the published snapshot's clean state and
        // wait for a scan that starts after this write before answering.
        dirty = true;
        invalidationSeq += 1;
        await requestScan({ fresh: true, wait: true, reason: 'billing' });
        const targetLocale = normalizeLocale(input.locale);
        const fragment = modeOnly ? renderForLocale(targetLocale).fragment : null;
        sendJson(response, 200, { ok: true, config, ...(modeOnly ? { fragment } : {}) });
      } catch (error) { sendJson(response, 400, { error: error.message }); }
      return;
    }
    if (method !== 'GET' && method !== 'HEAD') {
      sendText(response, 405, 'Method Not Allowed');
      return;
    }
    const headOnly = method === 'HEAD';
    let pathname = '/';
    let query = new URLSearchParams();
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      pathname = url.pathname;
      query = url.searchParams;
    } catch {
      sendText(response, 400, 'Bad Request');
      return;
    }
    // `?lang=en` wins, then Accept-Language, then the default (zh).
    const requested = query.get('lang');
    const locale =
      requested !== null && requested !== ''
        ? normalizeLocale(requested)
        : localeFromAcceptLanguage(request.headers['accept-language'] ?? '');
    const since = query.get('since');
    const wantsRefresh = ['1', 'true', 'yes'].includes((query.get('refresh') ?? '').toLowerCase());

    function sendWarmingJson() {
      const body = Buffer.from(`${JSON.stringify({ warming: true })}\n`, 'utf8');
      response.writeHead(503, { ...JSON_HEADERS, 'Retry-After': '2', 'Content-Length': body.length });
      response.end(headOnly ? undefined : body);
    }

    function sendWarmingHtml() {
      const body = Buffer.from(WARMING_HTML, 'utf8');
      response.writeHead(503, { ...HTML_HEADERS, 'Retry-After': '2', 'Content-Length': body.length });
      response.end(headOnly ? undefined : body);
    }

    async function ensureFreshIfRequested() {
      if (!wantsRefresh) return;
      try {
        await requestScan({ fresh: true, wait: true, reason: 'forced' });
      } catch {
        /* keep serving the last good snapshot if there is one */
      }
    }

    try {
      if (pathname === '/' || pathname === '/index.html') {
        if (snapshot === null) {
          sendWarmingHtml();
          return;
        }
        sendHtml(response, 200, pageForLocale(locale), headOnly);
        return;
      }
      // Provider price pages: same-origin, one document per provider id. The URL
      // carries nothing but the id, and the page itself lists aggregate usage
      // only, so it cannot leak a session title, id or workspace.
      if (pathname === '/pricing' || pathname === '/pricing/') {
        response.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
        response.end();
        return;
      }
      const pricingMatch = /^\/pricing\/([^/]+)\/?$/u.exec(pathname);
      if (pricingMatch !== null) {
        let providerId;
        try {
          providerId = decodeURIComponent(pricingMatch[1]);
        } catch {
          sendText(response, 400, 'Bad Request');
          return;
        }
        // Old bookmarks used /pricing/deepseek, but the route a session records is
        // /pricing/deepseek-account. Redirect so one service keeps one page, and
        // carry the query string over so ?lang=en still selects English.
        const pageId = canonicalPageId(providerId);
        if (pageId !== providerId) {
          const search = query.toString();
          response.writeHead(302, { Location: providerPageHref(pageId) + (search === '' ? '' : '?' + search), 'Cache-Control': 'no-store' });
          response.end();
          return;
        }
        if (snapshot === null) { sendWarmingJson(); return; }
        const current = snapshot;
        const page = renderProviderPage({
          id: pageId,
          report: current.report,
          card: current.docs.card,
          usdPricing: current.docs.usd,
          pricing: current.report.pricing ?? null,
          locale,
          backHref: '/',
          generatedAt: current.report.generatedAt,
        });
        if (page === null) {
          sendText(response, 404, 'Not Found');
          return;
        }
        sendHtml(response, 200, page, headOnly);
        return;
      }
      if (pathname === '/api/fragment') {
        await ensureFreshIfRequested();
        if (snapshot === null) { sendWarmingJson(); return; }
        const entry = renderForLocale(locale);
        if (typeof since === 'string' && since !== '' && since === entry.version) {
          sendJson(
            response,
            200,
            {
              version: entry.version,
              unchanged: true,
              refreshing: currentJob !== null,
              stale: staleNow(),
              generatedAt: snapshot.report.generatedAt,
              generatedAtISO: snapshot.report.generatedAtISO,
              locale,
              intervalMs,
              scans,
              error: lastError === null ? null : String(lastError).slice(0, 300),
            },
            headOnly,
          );
          return;
        }
        sendJson(
          response,
          200,
          {
            ...entry.fragment,
            version: entry.version,
            unchanged: false,
            refreshing: currentJob !== null,
            stale: staleNow(),
            error: lastError ?? null,
            intervalMs,
            scans,
          },
          headOnly,
        );
        return;
      }
      if (pathname === '/api/billing') { sendJson(response, 200, loadBilling(reportOptions.billingPath), headOnly); return; }
      if (pathname === '/api/report.csv') {
        await ensureFreshIfRequested();
        if (snapshot === null) { sendWarmingJson(); return; }
        const text = toCsv(snapshot.report);
        response.writeHead(200, { ...JSON_HEADERS, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="costlive.csv"' });
        response.end(headOnly ? undefined : text); return;
      }
      if (pathname === '/api/report') {
        await ensureFreshIfRequested();
        if (snapshot === null) { sendWarmingJson(); return; }
        sendJson(
          response,
          200,
          {
            ...snapshot.report,
            live: {
              stale: staleNow(),
              error: lastError ?? null,
              scans,
              lastScanMs,
              refreshing: currentJob !== null,
            },
          },
          headOnly,
        );
        return;
      }
      if (pathname === '/api/health') {
        const current = snapshot;
        sendJson(
          response,
          200,
          {
            ok: lastError === null,
            tool: 'dsh-cost-live',
            version: LIVE_VERSION,
            uptimeMs: Date.now() - startedAt,
            scans,
            lastScanMs,
            lastError,
            intervalMs,
            warming: current === null,
            refreshing: currentJob !== null,
            stale: staleNow(),
            home: current?.report.home ?? null,
            generatedAt: current?.report.generatedAt ?? null,
            cacheStats: lastCacheStats,
            ...(current ? summarizeReport(current.report) : {}),
          },
          headOnly,
        );
        return;
      }
      if (pathname === '/favicon.ico') {
        response.writeHead(204, { 'Cache-Control': 'no-store' });
        response.end();
        return;
      }
      sendText(response, 404, 'Not Found');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(response, 500, { ok: false, error: message });
    }
  });

  const attempts = portFallback && port !== 0 ? 20 : 1;
  let boundPort = null;
  let lastListenError = null;
  for (let offset = 0; offset < attempts; offset += 1) {
    const candidate = port + offset;
    if (candidate > 65535) break;
    try {
      boundPort = await listenOnce(server, host, candidate);
      break;
    } catch (error) {
      lastListenError = error;
      if (error.code !== 'EADDRINUSE' || offset === attempts - 1) throw error;
    }
  }
  if (boundPort === null) {
    throw lastListenError ?? new Error('无法绑定本地端口');
  }

  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const url = `http://${displayHost.includes(':') ? `[${displayHost}]` : displayHost}:${boundPort}/`;

  async function close() {
    if (closing !== null) return closing;
    closing = (async () => {
      closed = true;
      clearTimer();
      const error = new Error('live server closed');
      for (const job of [currentJob, queuedJob]) {
        if (job === null) continue;
        for (const waiter of job.waiters) waiter.reject(error);
        job.waiters = [];
      }
      rejectPending(error);
      const dying = worker;
      worker = null;
      if (dying !== null) {
        dying.removeAllListeners();
        try {
          await dying.terminate();
        } catch {
          /* best effort */
        }
      }
      try {
        server.closeAllConnections?.();
      } catch {
        /* Node < 18.2 */
      }
      await new Promise((resolveClose) => {
        server.close(() => resolveClose());
      });
    })();
    return closing;
  }

  if (waitForWarmup) {
    try {
      await requestScan({ fresh: true, wait: true, reason: 'startup' });
    } catch (error) {
      await close();
      throw error;
    }
  } else {
    requestScan({ fresh: true, wait: false, reason: 'startup' });
  }

  const current = snapshot;
  logger.log?.('dsh-cost live · 实时费用面板');
  logger.log?.(`  地址   ${url}`);
  if (current !== null) {
    logger.log?.(
      current.report.sources?.length > 0
        ? `  数据   ${current.report.sources.map((source) => `${source.label}=${source.sessions}${source.error ? '(offline)' : ''}`).join(' · ')}`
        : `  数据   ${current.report.home}`,
    );
  } else {
    logger.log?.('  状态   预热中（首次后台扫描完成后可用）');
  }
  logger.log?.(`  刷新   每 ${Math.round(intervalMs / 1000)} 秒后台扫描（浏览器读取最近快照）`);
  if (current !== null) {
    logger.log?.(`  会话   ${current.report.summary.sessions} 个 · ${formatMoney(current.report.summary.costMicroCny, current.report.summary.costMicroUsd)} · ${formatTokens(current.report.summary.totalTokens)} tokens`);
  }
  logger.log?.('  停止   Ctrl+C');
  if (open) openBrowser(url);

  return {
    server,
    host,
    port: boundPort,
    url,
    close,
    refresh: () => requestScan({ fresh: true, wait: true, reason: 'manual' }),
    current: () => snapshot,
  };
}
