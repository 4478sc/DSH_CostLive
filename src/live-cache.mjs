/**
 * Bounded analysis cache and content versioning for the live dashboard.
 *
 * The live server runs scans in a worker thread and re-runs them periodically.
 * Re-reading and re-parsing every DSH session log on each scan is the expensive
 * part, so this module keeps only the folded per-session analysis (never the raw
 * event/message stream) keyed by source + log path + file fingerprint. A file
 * that changed, was truncated, replaced or is still being written misses the
 * cache; price documents are fingerprinted too, so a pricing edit invalidates
 * all cached analyses instead of mixing old rates with new ones.
 */
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_ANALYSIS_CACHE_ENTRIES = 2048;
export const DEFAULT_ANALYSIS_CACHE_BYTES = 64 * 1024 * 1024;

function sha256(value) {
  return createHash('sha256').update(value).digest('base64url');
}

/**
 * Reliable identity for one file: device+inode catch replace/rename, size and
 * nanosecond timestamps catch truncation/append, including writes that land
 * while a scan is reading the file. Callers compare the value before and after
 * a read and only cache the result when both match.
 */
export function fileFingerprint(logPath, info = null) {
  const stat = info ?? statSync(logPath, { bigint: true });
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

/**
 * Fingerprint the projection cache that contributes title / running / subagent
 * metadata even when the durable session log itself has not changed.
 */
export function projectionFingerprint(home, descriptor) {
  const ids = new Set();
  const rawId = typeof descriptor?.id === 'string' ? descriptor.id : '';
  if (rawId !== '') {
    ids.add(rawId);
    const canonical = rawId.replace(/^session-/u, '');
    if (canonical !== '') {
      ids.add(canonical);
      // The durable header, directory name and projection file do not always
      // agree on the optional `session-` prefix; watch every spelling.
      ids.add(`session-${canonical}`);
    }
  }
  const parts = [];
  for (const id of ids) {
    const file = join(home, 'storages', 'session_projcache', 'sessions', `${id}.json`);
    try {
      const info = statSync(file, { bigint: true });
      parts.push(`${id}:${fileFingerprint(file, info)}`);
    } catch {
      /* no projection cache is a valid, stable state */
    }
  }
  parts.sort();
  return parts.join('|');
}

/** Fingerprint every price document that feeds analyzeEvents(). */
export function pricingFingerprint({ pricing = null, usdPricing = null, providerPricing = null } = {}) {
  return sha256(JSON.stringify({
    pricing: pricing ?? null,
    usdPricing: usdPricing ?? null,
    providerPricing: providerPricing ?? null,
  }));
}

/** Hash the report's displayed data while ignoring the scan timestamp. */
export function reportContentFingerprint(report) {
  return sha256(JSON.stringify(report, (key, value) => {
    if (key === 'generatedAt' || key === 'generatedAtISO') return undefined;
    return value;
  }));
}

/** Fingerprint provider pricing cards rendered alongside the report body. */
export function providerDocsFingerprint(docs = null) {
  return sha256(JSON.stringify({ card: docs?.card ?? null, usd: docs?.usd ?? null }));
}

/**
 * Opaque version tied to locale + actual displayed content (report data and
 * provider price-card documents), deliberately ignoring pure scan time.
 */
export function liveContentVersion({ reportFingerprint, docsFingerprint = '', locale = 'zh', schema = 1 } = {}) {
  return sha256(`costlive:v${schema}\u0000${locale}\u0000${docsFingerprint}\u0000${reportFingerprint}`).slice(0, 22);
}

function estimateBytes(value) {
  try {
    return Math.max(256, Buffer.byteLength(JSON.stringify(value)));
  } catch {
    return 4096;
  }
}

/**
 * LRU cache for folded session analyses.
 *
 * Values are `{meta, analysis, projection}`; raw events are never stored.
 * `prepare(pricingFingerprint)` clears the cache whenever the price documents
 * change so old rates can never leak into a new scan.
 */
export class SessionAnalysisCache {
  constructor({ maxEntries = DEFAULT_ANALYSIS_CACHE_ENTRIES, maxBytes = DEFAULT_ANALYSIS_CACHE_BYTES } = {}) {
    this.maxEntries = Math.max(1, Math.floor(Number(maxEntries) || DEFAULT_ANALYSIS_CACHE_ENTRIES));
    this.maxBytes = Math.max(1, Math.floor(Number(maxBytes) || DEFAULT_ANALYSIS_CACHE_BYTES));
    this.entries = new Map();
    this.bytes = 0;
    this.pricingFingerprint = null;
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }

  /** Switch price documents; any change invalidates every cached analysis. */
  prepare(pricing = '') {
    const next = typeof pricing === 'string' ? pricing : JSON.stringify(pricing ?? null);
    if (this.pricingFingerprint === null) {
      this.pricingFingerprint = next;
      return false;
    }
    if (this.pricingFingerprint !== next) {
      this.clear();
      this.pricingFingerprint = next;
      return true;
    }
    return false;
  }

  get size() {
    return this.entries.size;
  }

  get(key, fingerprint) {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      this.misses += 1;
      return null;
    }
    if (entry.fingerprint !== fingerprint || entry.pricingFingerprint !== this.pricingFingerprint) {
      this.misses += 1;
      return null;
    }
    // Refresh LRU position.
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  set(key, fingerprint, value) {
    const bytes = estimateBytes(value);
    if (bytes > this.maxBytes) return false;
    const previous = this.entries.get(key);
    if (previous !== undefined) {
      this.bytes -= previous.bytes;
      this.entries.delete(key);
    }
    this.entries.set(key, {
      fingerprint,
      pricingFingerprint: this.pricingFingerprint,
      value,
      bytes,
    });
    this.bytes += bytes;
    while (this.entries.size > this.maxEntries || this.bytes > this.maxBytes) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      const evicted = this.entries.get(oldest);
      this.entries.delete(oldest);
      this.bytes -= evicted.bytes;
      this.evictions += 1;
    }
    return true;
  }

  clear() {
    this.entries.clear();
    this.bytes = 0;
  }

  stats() {
    return {
      entries: this.entries.size,
      bytes: this.bytes,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      pricingFingerprint: this.pricingFingerprint,
    };
  }
}
