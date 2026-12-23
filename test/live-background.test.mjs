import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { zstdCompressSync } from 'node:zlib';
import { collectLiveReport } from '../src/live.mjs';
import { startLiveServer } from '../src/live-server.mjs';
import { SessionAnalysisCache, fileFingerprint } from '../src/live-cache.mjs';

const USAGE = { mode: 'usage' };

function writeSession(home, id, lines) {
  const dir = join(home, 'sessions', '--F-test--', id);
  mkdirSync(dir, { recursive: true });
  const frames = lines.map((line) => zstdCompressSync(Buffer.from(`${JSON.stringify(line)}\n`)));
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), Buffer.concat(frames));
  return dir;
}

function sessionLines(id, { provider = 'anthropic', model = 'claude-sonnet-5-5', input = 1000, output = 100, cacheRead = 0, cacheWrite = 0, createdAt = 1792830000000, title = null } = {}) {
  return [
    { type: 'session', version: 4, id, createdAt, cwd: 'F:\\test', agentPreset: 'standard' },
    { type: 'model/selection', seq: 0, time: createdAt + 1, data: { provider, model } },
    {
      type: 'assistant/message',
      seq: 1,
      time: createdAt + 2,
      data: { turn: 1, step: 1, usage: { inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite } },
    },
    ...(title === null ? [] : [{ type: 'session/title', seq: 2, time: createdAt + 3, data: { title } }]),
  ];
}

function makeHome() {
  return mkdtempSync(join(tmpdir(), 'dsh-cost-live-bg-'));
}

function stripScanTime(report) {
  const { generatedAt, generatedAtISO, ...rest } = report;
  return rest;
}

function pricingDoc(input, output) {
  return {
    currency: 'CNY',
    unitTokens: 1_000_000,
    models: {
      'claude-sonnet-5-5': { input, output, cacheWrite: input, cacheRead: input / 10 },
    },
    aliases: {},
  };
}

const logger = { log() { }, warn() { } };

test('session analysis cache is bounded and forgets entries when pricing changes', () => {
  const cache = new SessionAnalysisCache({ maxEntries: 2, maxBytes: 1_000_000 });
  cache.prepare('price-a');
  const value = (id) => ({ meta: { id }, analysis: { records: [] }, projection: null });
  assert.equal(cache.set('a', 'f1', value('a')), true);
  assert.equal(cache.set('b', 'f2', value('b')), true);
  assert.equal(cache.get('a', 'f1')?.meta.id, 'a');
  assert.equal(cache.set('c', 'f3', value('c')), true);
  assert.equal(cache.size, 2);
  assert.equal(cache.get('b', 'f2'), null, 'least recently used entry is evicted');
  assert.equal(cache.get('c', 'f3')?.meta.id, 'c');
  assert.equal(cache.set('c', 'different', value('c2')), true);
  assert.equal(cache.get('c', 'f3'), null, 'fingerprint change is a miss');
  assert.equal(cache.get('c', 'different')?.meta.id, 'c2');
  assert.equal(cache.prepare('price-b'), true, 'pricing change clears the cache');
  assert.equal(cache.size, 0);
  assert.equal(cache.prepare('price-b'), false);
  assert.ok(cache.stats().evictions >= 1);

  const tiny = new SessionAnalysisCache({ maxEntries: 100, maxBytes: 100 });
  tiny.prepare('p');
  assert.equal(tiny.set('big', 'f', value('big')), false, 'an entry larger than the byte budget is not stored');
});

test('cached scans match fresh scans across add, truncate, replace, delete and torn writes', () => {
  const home = makeHome();
  const cache = new SessionAnalysisCache({ maxEntries: 64 });
  const fresh = (extra = {}) => collectLiveReport({ home, billingDocument: USAGE, official: false, ...extra });
  const cached = (extra = {}) => collectLiveReport({ home, billingDocument: USAGE, official: false, analysisCache: cache, ...extra });
  const check = (extra = {}) => {
    const a = cached(extra);
    const b = fresh(extra);
    assert.deepEqual(stripScanTime(a), stripScanTime(b));
    return a;
  };
  try {
    const s1 = writeSession(home, 'session-cache-0001', sessionLines('session-cache-0001', { input: 1000, output: 100, title: 'cache-one' }));
    writeSession(home, 'session-cache-0002', sessionLines('session-cache-0002', { input: 2000, output: 200, cacheRead: 500, title: 'cache-two' }));

    let report = check();
    assert.equal(report.summary.sessions, 2);
    const firstTokens = report.summary.totalTokens;
    report = check();
    assert.equal(report.summary.sessions, 2, 'repeated scans do not accumulate sessions');
    assert.equal(report.summary.totalTokens, firstTokens, 'repeated scans do not double count tokens');
    assert.ok(cache.stats().hits >= 2);
    for (const entry of cache.entries.values()) {
      assert.deepEqual(Object.keys(entry.value).sort(), ['analysis', 'meta', 'projection']);
      assert.equal('events' in entry.value, false, 'raw events/messages are never cached');
    }

    writeSession(home, 'session-cache-0003', sessionLines('session-cache-0003', { input: 100, output: 10 }));
    report = check();
    assert.equal(report.summary.sessions, 3);

    // Truncate to a header with no usage: the session drops out of the default view.
    writeSession(home, 'session-cache-0001', [
      { type: 'session', version: 4, id: 'session-cache-0001', createdAt: 1792830000000, cwd: 'F:\\test' },
    ]);
    report = check();
    assert.equal(report.summary.sessions, 2);
    // Replace the same path with a smaller but valid log.
    writeSession(home, 'session-cache-0001', sessionLines('session-cache-0001', { input: 500, output: 50 }));
    report = check();
    assert.equal(report.summary.sessions, 3);
    const smaller = report.sessions.find((row) => row.id === 'session-cache-0001');
    assert.equal(smaller.totals.totalTokens, 550);
    assert.ok(report.summary.totalTokens < firstTokens);

    // Delete a session; the old cache entry must not resurrect it.
    rmSync(join(home, 'sessions', '--F-test--', 'session-cache-0002'), { recursive: true, force: true });
    report = check();
    assert.equal(report.summary.sessions, 2);
    assert.equal(report.sessions.some((row) => row.id === 'session-cache-0002'), false);

    // A file with a half-written trailing zstd frame must not crash or poison
    // the cache: the complete append is picked up on the next scan.
    const good = sessionLines('session-cache-0001', { input: 500, output: 50 });
    const complete = Buffer.concat(good.map((line) => zstdCompressSync(Buffer.from(`${JSON.stringify(line)}\n`))));
    const extraLine = {
      type: 'assistant/message',
      seq: 3,
      time: 1792830000020,
      data: { turn: 2, step: 1, usage: { inputTokens: 700, outputTokens: 70 } },
    };
    const extraFrame = zstdCompressSync(Buffer.from(`${JSON.stringify(extraLine)}\n`));
    const cut = Math.max(1, Math.floor(extraFrame.length / 2));
    const file = join(s1, 'session.v4.jsonl.zstd');
    writeFileSync(file, Buffer.concat([complete, extraFrame.subarray(0, cut)]));
    const torn = check();
    const tornTokens = torn.summary.totalTokens;
    writeFileSync(file, Buffer.concat([complete, extraFrame]));
    const completeReport = check();
    assert.ok(completeReport.summary.totalTokens > tornTokens, 'completed frame is read on the next scan');
    // Fingerprint changes with size/mtime (or inode on replacement).
    const fp1 = fileFingerprint(file);
    writeFileSync(file, Buffer.concat([complete, extraFrame, zstdCompressSync(Buffer.from('{"type":"session/title","data":{"title":"changed"}}\n'))]));
    assert.notEqual(fileFingerprint(file), fp1);

    // Projection cache edits (title/running live outside the session log) must
    // also invalidate the cached analysis/meta.
    writeSession(home, 'session-cache-0004', sessionLines('session-cache-0004', { input: 400, output: 40 }));
    const projDir = join(home, 'storages', 'session_projcache', 'sessions');
    mkdirSync(projDir, { recursive: true });
    const projFile = join(projDir, 'session-cache-0004.json');
    writeFileSync(projFile, JSON.stringify({ record: { rows: { title: { val: 'proj-one' } } } }));
    const projOne = check();
    assert.equal(projOne.sessions.find((row) => row.id === 'session-cache-0004').title, 'proj-one');
    writeFileSync(projFile, JSON.stringify({ record: { rows: { title: { val: 'proj-two-longer' } } } }));
    const projTwo = check();
    assert.equal(projTwo.sessions.find((row) => row.id === 'session-cache-0004').title, 'proj-two-longer');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('cache keys keep same-id sessions from two sources separate and untainted', () => {
  const homeA = makeHome();
  const homeB = makeHome();
  const cache = new SessionAnalysisCache({ maxEntries: 32 });
  const options = {
    sources: [`host=${homeA}`, `vm=${homeB}`],
    billingDocument: USAGE,
    official: false,
  };
  try {
    writeSession(homeA, 'session-dup-0001', sessionLines('session-dup-0001', { input: 1000, output: 100 }));
    writeSession(homeB, 'session-dup-0001', sessionLines('session-dup-0001', { input: 9000, output: 900 }));
    const cached = collectLiveReport({ ...options, analysisCache: cache });
    const fresh = collectLiveReport(options);
    assert.deepEqual(stripScanTime(cached), stripScanTime(fresh));
    assert.equal(cached.summary.sessions, 2);
    const rows = cached.sessions.filter((row) => row.id === 'session-dup-0001');
    assert.deepEqual(rows.map((row) => row.source).sort(), ['host', 'vm']);
    assert.deepEqual(rows.map((row) => row.totals.totalTokens).sort((a, b) => a - b), [1100, 9900]);

    // Repeated scans with the cache must not duplicate or merge the two sources.
    const again = collectLiveReport({ ...options, analysisCache: cache });
    assert.deepEqual(stripScanTime(again), stripScanTime(fresh));
    assert.equal(again.summary.totalTokens, fresh.summary.totalTokens);
  } finally {
    rmSync(homeA, { recursive: true, force: true });
    rmSync(homeB, { recursive: true, force: true });
  }
});

test('price document edits and official overrides bypass stale cached analyses', () => {
  const home = makeHome();
  const meta = makeHome();
  const cache = new SessionAnalysisCache({ maxEntries: 32 });
  const pricingPath = join(meta, 'pricing.json');
  const officialPath = join(meta, 'official.json');
  const storeDir = join(meta, 'store');
  mkdirSync(storeDir, { recursive: true });
  const officialRecord = (costUsd) => ({
    id: 'req-1',
    startedAt: 1792830000100,
    finishedAt: 1792830000200,
    sessionID: 'session-official-0001',
    provider: 'opencode-go',
    model: 'deepseek-v4.1-flash',
    tokens: { uncachedInputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costUsd,
    statusCode: 200,
  });
  try {
    writeSession(home, 'session-cache-0001', sessionLines('session-cache-0001', { input: 1000, output: 100 }));
    writeFileSync(pricingPath, JSON.stringify(pricingDoc(2, 10), null, 2));
    const scan = (extra = {}) => collectLiveReport({
      home,
      billingDocument: USAGE,
      pricingPath,
      officialPath,
      analysisCache: cache,
      ...extra,
    });
    const baseline = (extra = {}) => collectLiveReport({
      home,
      billingDocument: USAGE,
      pricingPath,
      officialPath,
      ...extra,
    });
    const first = scan();
    assert.deepEqual(stripScanTime(first), stripScanTime(baseline()));
    const firstCost = first.summary.costMicroCny;
    assert.ok(firstCost > 0);

    writeFileSync(pricingPath, JSON.stringify(pricingDoc(4, 20), null, 2));
    const second = scan();
    assert.equal(second.summary.costMicroCny, firstCost * 2);
    assert.deepEqual(stripScanTime(second), stripScanTime(baseline()));

    // Official OpenCode rows override the local estimate for a matching session.
    writeSession(home, 'session-official-0001', sessionLines('session-official-0001', {
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      input: 1000,
      output: 100,
    }));
    writeFileSync(join(storeDir, 'requests.jsonl'), `${JSON.stringify(officialRecord(0.5))}\n`);
    writeFileSync(officialPath, JSON.stringify({
      opencode: {
        enabled: true,
        store: 'store',
        providers: ['opencode', 'opencode-go'],
        usdRates: { 'deepseek-v4.1-flash': { input: 0.16, output: 0.66, cacheRead: 0.003 } },
      },
    }, null, 2));
    const withOfficial = scan();
    assert.equal(withOfficial.summary.costMicroUsd, 500000);
    assert.equal(withOfficial.sessions.find((row) => row.id === 'session-official-0001').official, true);
    assert.deepEqual(stripScanTime(withOfficial), stripScanTime(baseline()));

    writeFileSync(join(storeDir, 'requests.jsonl'), `${JSON.stringify(officialRecord(0.75))}\n`);
    const changed = scan();
    assert.equal(changed.summary.costMicroUsd, 750000);
    assert.deepEqual(stripScanTime(changed), stripScanTime(baseline()));

    // Removing the official archive must revert to the pristine local analysis
    // (a cached object must not keep the overlay's meta/analysis mutations).
    writeFileSync(join(storeDir, 'requests.jsonl'), '');
    const reverted = scan();
    assert.equal(reverted.summary.costMicroUsd, 0);
    assert.equal(reverted.sessions.find((row) => row.id === 'session-official-0001').official, false);
    assert.deepEqual(stripScanTime(reverted), stripScanTime(baseline()));
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(meta, { recursive: true, force: true });
  }
});

test('live server returns full protocol once and a light unchanged envelope when since matches', async () => {
  const home = makeHome();
  const live = await startLiveServer({
    host: '127.0.0.1',
    port: 0,
    intervalMs: 60_000,
    reportOptions: { home, billingDocument: USAGE, official: false },
    open: false,
    logger,
  });
  try {
    writeSession(home, 'session-light-0001', sessionLines('session-light-0001', { input: 1000, output: 100, title: 'light' }));
    // The snapshots above were created before the session; force one fresh scan.
    await live.refresh();

    const fullResponse = await fetch(`${live.url}api/fragment?lang=zh&t=1`);
    assert.equal(fullResponse.status, 200);
    const full = await fullResponse.json();
    assert.equal(full.unchanged, false);
    assert.equal(typeof full.version, 'string');
    assert.ok(full.version.length > 10);
    assert.equal(typeof full.refreshing, 'boolean');
    assert.equal(full.stale, false);
    assert.equal(typeof full.generatedAt, 'number');
    assert.equal(full.locale, 'zh');
    assert.match(full.html, /light/u);

    const lightResponse = await fetch(`${live.url}api/fragment?lang=zh&since=${encodeURIComponent(full.version)}`);
    const lightText = await lightResponse.text();
    assert.equal(lightResponse.status, 200);
    assert.ok(Buffer.byteLength(lightText) < 1024, `light envelope was ${Buffer.byteLength(lightText)} bytes`);
    const light = JSON.parse(lightText);
    assert.equal(light.unchanged, true);
    assert.equal(light.version, full.version);
    assert.equal(light.generatedAt, full.generatedAt);
    assert.equal(light.stale, false);
    assert.equal(typeof light.refreshing, 'boolean');
    assert.equal('html' in light, false);

    const englishResponse = await fetch(`${live.url}api/fragment?lang=en&since=${encodeURIComponent(full.version)}`);
    const english = await englishResponse.json();
    assert.equal(english.unchanged, false);
    assert.notEqual(english.version, full.version, 'version is tied to the displayed language');
    assert.match(english.html, /light/u);

    // A new scan updates generatedAt but not the content version when the
    // report content is unchanged.
    await delay(5);
    await live.refresh();
    const afterRefresh = await (await fetch(`${live.url}api/fragment?lang=zh&since=${encodeURIComponent(full.version)}`)).json();
    assert.equal(afterRefresh.unchanged, true);
    assert.equal(afterRefresh.version, full.version);
    assert.ok(afterRefresh.generatedAt >= full.generatedAt);

    // ?refresh=1 waits for a scan that starts after the request, so a manual
    // refresh can bypass the background interval without blocking normal polls.
    writeSession(home, 'session-light-0002', sessionLines('session-light-0002', { input: 500, output: 50, title: 'forced-fresh' }));
    const forced = await (await fetch(`${live.url}api/fragment?lang=zh&refresh=1`)).json();
    assert.equal(forced.unchanged, false);
    assert.notEqual(forced.version, full.version);
    assert.match(forced.html, /forced-fresh/u);
    assert.equal(forced.stale, false);
  } finally {
    await live.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('cold start answers 503 warming before the first snapshot is published', async () => {
  const home = makeHome();
  const live = await startLiveServer({
    host: '127.0.0.1',
    port: 0,
    intervalMs: 5_000,
    reportOptions: { home, billingDocument: USAGE, official: false },
    open: false,
    logger,
    waitForWarmup: false,
    scanDelayMs: 800,
  });
  try {
    const first = await fetch(`${live.url}api/fragment?lang=zh`);
    assert.equal(first.status, 503);
    assert.deepEqual(await first.json(), { warming: true });
    const health = await (await fetch(`${live.url}api/health`)).json();
    assert.equal(health.warming, true);
    assert.equal(health.ok, true);

    let ready = null;
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const response = await fetch(`${live.url}api/fragment?lang=zh`);
      if (response.status === 200) { ready = await response.json(); break; }
      await delay(40);
    }
    assert.ok(ready !== null, 'first snapshot should publish after warmup');
    assert.equal(ready.unchanged, false);
    assert.equal(typeof ready.version, 'string');
    const warm = await (await fetch(`${live.url}api/health`)).json();
    assert.equal(warm.warming, false);
    assert.ok(warm.scans >= 1);
  } finally {
    await live.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('slow scans do not block HTTP and only one scan round runs at a time', async () => {
  const home = makeHome();
  const live = await startLiveServer({
    host: '127.0.0.1',
    port: 0,
    intervalMs: 30,
    reportOptions: { home, billingDocument: USAGE, official: false },
    open: false,
    logger,
    scanDelayMs: 400,
  });
  try {
    writeSession(home, 'session-slow-0001', sessionLines('session-slow-0001', { input: 1000, output: 100, title: 'slow' }));
    const full = await (await fetch(`${live.url}api/fragment?lang=zh`)).json();
    const version = full.version;

    // Wait until a background scan is actually in flight.
    let sawRefreshing = false;
    const waitUntil = Date.now() + 3_000;
    while (Date.now() < waitUntil) {
      const health = await (await fetch(`${live.url}api/health`)).json();
      if (health.refreshing) { sawRefreshing = true; break; }
      await delay(10);
    }
    assert.equal(sawRefreshing, true);

    const started = performance.now();
    const responses = await Promise.all([
      fetch(`${live.url}api/health`),
      ...Array.from({ length: 8 }, () => fetch(`${live.url}api/fragment?lang=zh&since=${encodeURIComponent(version)}`)),
    ]);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 250, `HTTP waited ${elapsed.toFixed(1)} ms behind a 400 ms scan`);
    assert.equal(responses[0].status, 200);
    const healthDuring = await responses[0].json();
    assert.equal(healthDuring.refreshing, true);
    for (const response of responses.slice(1)) {
      assert.equal(response.status, 200);
      const payload = await response.json();
      assert.equal(payload.unchanged, true);
    }

    // Over ~1.2 s a 400 ms scan + 30 ms idle can finish only a few rounds; if
    // every client fetch triggered a scan this counter would explode.
    const before = (await (await fetch(`${live.url}api/health`)).json()).scans;
    await delay(1_200);
    const after = await (await fetch(`${live.url}api/health`)).json();
    assert.ok(after.scans - before >= 1, 'background loop should keep scanning');
    assert.ok(after.scans - before <= 5, `background loop ran ${after.scans - before} scans in 1.2s`);
    assert.ok(after.cacheStats.entries >= 1, 'worker analysis cache is reported');
  } finally {
    await live.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('a failed scan keeps the last good snapshot marked stale and recovery publishes a new version', async () => {
  const home = makeHome();
  const live = await startLiveServer({
    host: '127.0.0.1',
    port: 0,
    intervalMs: 60_000,
    reportOptions: { home, billingDocument: USAGE, official: false },
    open: false,
    logger,
  });
  try {
    writeSession(home, 'session-stale-0001', sessionLines('session-stale-0001', { input: 1000, output: 100, title: 'before-outage' }));
    await live.refresh();
    const good = await (await fetch(`${live.url}api/fragment?lang=zh`)).json();
    assert.equal(good.stale, false);

    rmSync(home, { recursive: true, force: true });
    await assert.rejects(live.refresh(), /没有可用的 DSH 数据目录/u);

    const staleFull = await (await fetch(`${live.url}api/fragment?lang=zh`)).json();
    assert.equal(staleFull.stale, true);
    assert.match(staleFull.error, /没有可用的 DSH 数据目录/u);
    assert.equal(staleFull.version, good.version, 'a failed scan keeps the old content version');
    assert.match(staleFull.html, /before-outage/u, 'last good report is still served');

    const staleLight = await (await fetch(`${live.url}api/fragment?lang=zh&since=${encodeURIComponent(good.version)}`)).json();
    assert.equal(staleLight.unchanged, true);
    assert.equal(staleLight.stale, true);
    const health = await (await fetch(`${live.url}api/health`)).json();
    assert.equal(health.ok, false);
    assert.equal(health.stale, true);

    writeSession(home, 'session-stale-0002', sessionLines('session-stale-0002', { input: 2000, output: 200, title: 'after-recovery' }));
    await live.refresh();
    const recovered = await (await fetch(`${live.url}api/fragment?lang=zh`)).json();
    assert.equal(recovered.stale, false);
    assert.equal(recovered.error, null);
    assert.notEqual(recovered.version, good.version);
    assert.match(recovered.html, /after-recovery/u);
    const recoveredHealth = await (await fetch(`${live.url}api/health`)).json();
    assert.equal(recoveredHealth.ok, true);
    assert.equal(recoveredHealth.stale, false);
  } finally {
    await live.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('close terminates a worker during an in-flight scan without waiting for it', async () => {
  const home = makeHome();
  const live = await startLiveServer({
    host: '127.0.0.1',
    port: 0,
    intervalMs: 60_000,
    reportOptions: { home, billingDocument: USAGE, official: false },
    open: false,
    logger,
    waitForWarmup: false,
    scanDelayMs: 1500,
  });
  const pending = live.refresh();
  const rejection = pending.then(() => null, (error) => error);
  await delay(30);
  const started = performance.now();
  await live.close();
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 800, `close waited ${elapsed.toFixed(1)} ms for a 1500 ms scan`);
  const error = await rejection;
  assert.match(error?.message ?? '', /live server closed/u);
  rmSync(home, { recursive: true, force: true });
});
