import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { MESSAGES } from '../src/i18n.mjs';

const SOURCE = readFileSync(new URL('../src/live-client.js', import.meta.url), 'utf8');
const en = MESSAGES.en;
const zh = MESSAGES.zh;

const FLUSH = () => new Promise((resolve) => setImmediate(resolve));
async function settle() {
  await FLUSH();
  await FLUSH();
}

class FakeClassList {
  constructor() { this.names = new Set(); }
  add(...names) { for (const name of names) this.names.add(name); }
  remove(...names) { for (const name of names) this.names.delete(name); }
  toggle(name) { if (this.names.has(name)) { this.names.delete(name); return false; } this.names.add(name); return true; }
  contains(name) { return this.names.has(name); }
}

class El {
  constructor(tag, env) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.env = env;
    this.attributes = {};
    this.listeners = {};
    this.children = [];
    this.classList = new FakeClassList();
    this.style = {};
    this.dataset = {};
    this.className = '';
    this.textContent = '';
    this.hidden = false;
    this.id = '';
    this.open = false;
    this.offsetWidth = 0;
    this._q = new Map();
    this._qsa = new Map();
    this._html = '';
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  appendChild(child) { this.children.push(child); return child; }
  querySelector(selector) { return this._q.get(selector) || null; }
  querySelectorAll(selector) { return this._qsa.get(selector) || []; }
  closest() { return null; }
  replaceWith(node) {
    if (this.env) {
      this.env.replaceCount += 1;
      if (this.env.document) this.env.document._wrap = node;
    }
  }
  get innerHTML() { return this._html; }
  set innerHTML(value) {
    this._html = String(value);
    for (const selector of ['.ld-dot', '.ld-label', '.ld-time', '.ld-progress i', '.ld-sub', '.ld-metrics', '[data-act="refresh"]', '[data-act="pause"]', '[data-act="server"]', '.ld-note']) {
      this._q.set(selector, new El(selector === '.ld-progress i' ? 'i' : 'div', this.env));
    }
  }
}

class FakeDocument {
  constructor(env) {
    this.env = env;
    this.readyState = 'complete';
    this.hidden = false;
    this.title = '';
    this.listeners = {};
    this.body = new El('body', env);
    this._wrap = new El('div', env);
    this._wrap.id = 'live-wrap';
    this._data = new El('div', env);
    this._data.id = 'dsh-cost-data';
    this._qs = {};
    this._qsa = {};
  }
  createElement(tag) { return new El(tag, this.env); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  getElementById(id) {
    if (id === 'billing-settings') return this.env.editor;
    if (id === 'live-wrap') return this.env.document._wrap;
    if (id === 'dsh-cost-data') return this.env.document._data;
    return null;
  }
  querySelector(selector) { return this._qs[selector] || null; }
  querySelectorAll(selector) { return this._qsa[selector] || []; }
  importNode(node) { return node; }
}

function createClient(options = {}) {
  const locale = options.locale === 'en' ? 'en' : 'zh';
  const mode = options.mode === 'file' ? 'file' : 'http';
  const search = options.search || ('?lang=' + locale + '&range=all&view=session');
  const env = { replaceCount: 0, reloads: 0, editor: options.editor || null, document: null, dock: null };
  const document = new FakeDocument(env);
  env.document = document;

  const card0 = new El('div', env);
  const card1 = new El('div', env);
  const card0Value = new El('div', env);
  const card1Value = new El('div', env);
  card0Value.textContent = '¥1.23';
  card1Value.textContent = '10,000';
  card0._q.set('.v', card0Value);
  card1._q.set('.v', card1Value);
  document._qs['.cards .card.money'] = card0;
  document._qs['.cards .card.money .v'] = card0Value;
  document._qs['.cards .card .v'] = card0Value;
  document._qsa['.cards .card'] = [card0, card1];
  document._qsa['tr.session'] = [];
  document._qsa['tr.detail.open[data-session]'] = [];
  document._qsa['tr.detail[data-session]'] = [];

  function makeStorage() {
    const data = new Map();
    return {
      data,
      getItem(key) { return data.has(key) ? data.get(key) : null; },
      setItem(key, value) { data.set(key, String(value)); },
      removeItem(key) { data.delete(key); },
    };
  }
  const sessionStorage = makeStorage();
  const localStorage = makeStorage();
  if (options.store) {
    for (const [key, value] of Object.entries(options.store)) sessionStorage.setItem('dsh-cost-live:v1:' + key, value);
  }

  const applyCalls = [];
  const scrollToCalls = [];
  const runtime = {
    applyTimeRange(doc, opts) {
      applyCalls.push({
        range: opts.range,
        view: opts.view,
        sessionPages: opts.sessionPages,
        dailyPages: opts.dailyPages,
        messages: opts.messages,
      });
      return { view: opts.view, allShown: false, stats: { sessions: 7 } };
    },
    normalizeTimeRange(value) { return value; },
    normalizeView(value) { return value; },
    readSavedRange() { return 'today'; },
    readSavedView() { return 'daily'; },
    saveRange() {},
    saveView() {},
  };

  const fetchCalls = [];
  const timers = new Map();
  const intervals = new Map();
  let nextTimerId = 0;
  function fakeSetTimeout(fn, ms) { const id = ++nextTimerId; timers.set(id, { fn, ms }); return id; }
  function fakeClearTimeout(id) { timers.delete(id); }
  function fakeSetInterval(fn, ms) { const id = ++nextTimerId; intervals.set(id, { fn, ms }); return id; }
  function fakeClearInterval(id) { intervals.delete(id); }

  function fetch(url, init) {
    const call = { url: String(url), init: init || {}, settled: false };
    call.promise = new Promise((resolve, reject) => {
      call.resolve = (value) => { if (call.settled) return; call.settled = true; resolve(value); };
      call.reject = (error) => { if (call.settled) return; call.settled = true; reject(error); };
    });
    fetchCalls.push(call);
    const signal = init && init.signal;
    if (signal) {
      const onAbort = () => {
        const error = new Error('The operation was aborted');
        error.name = 'AbortError';
        call.reject(error);
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    return call.promise;
  }

  const windowListeners = {};
  const window = {
    __DSH_LIVE__: {
      mode,
      intervalMs: 20000,
      autoReload: options.autoReload === true,
      generatedAt: options.generatedAt ?? Date.now(),
      endpoint: '/api/fragment',
      serverUrl: null,
      locale,
      messages: MESSAGES[locale],
    },
    DSH_TIME_RANGE: runtime,
    location: { search, href: 'http://127.0.0.1:4173/' + search, reload() { env.reloads += 1; } },
    history: { replaceState() {} },
    sessionStorage,
    localStorage,
    scrollY: options.scrollY ?? 180,
    pageYOffset: options.scrollY ?? 180,
    scrollTo(x, y) { scrollToCalls.push(y); },
    requestAnimationFrame(fn) { fn(); return 1; },
    fetch,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    setInterval: fakeSetInterval,
    clearInterval: fakeClearInterval,
    addEventListener(type, fn) { (windowListeners[type] ||= []).push(fn); },
    AbortController: globalThis.AbortController,
  };
  window.document = document;

  class TestDOMParser {
    parseFromString() {
      const wrap = document.createElement('div');
      return { querySelector(selector) { return selector === '.wrap' ? wrap : null; } };
    }
  }

  const context = vm.createContext({
    window,
    document,
    console,
    DOMParser: TestDOMParser,
    AbortController: globalThis.AbortController,
    URL,
    URLSearchParams,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    setInterval: fakeSetInterval,
    clearInterval: fakeClearInterval,
  });
  vm.runInContext(SOURCE, context, { filename: 'live-client.js' });

  const dock = document.body.children.find((child) => child.tagName === 'ASIDE');
  assert.ok(dock, 'the live dock should be mounted');
  env.dock = dock;

  const findTimer = (ms) => [...timers.entries()].find(([, timer]) => timer.ms === ms) || null;
  function fireTimer(ms) {
    const entry = findTimer(ms);
    assert.ok(entry, 'expected a pending timer of ' + ms + 'ms');
    timers.delete(entry[0]);
    entry[1].fn();
  }
  function hasTimer(ms) { return findTimer(ms) !== null; }
  function pressKey(key) {
    for (const listener of document.listeners.keydown || []) {
      listener({ key, altKey: false, ctrlKey: false, metaKey: false, target: { tagName: 'BODY' } });
    }
  }
  function fireWindow(type, event) {
    for (const listener of windowListeners[type] || []) listener(event);
  }
  function respond(call, payload, status = 200) {
    call.resolve({ ok: status >= 200 && status < 300, status, json: async () => payload });
  }
  function respondInvalidJson(call) {
    call.resolve({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } });
  }
  function reject(call, error) { call.reject(error); }

  return {
    locale,
    env,
    window,
    document,
    dock,
    fetchCalls,
    applyCalls,
    scrollToCalls,
    timers,
    intervals,
    runtime,
    pressKey,
    fireWindow,
    fireTimer,
    hasTimer,
    respond,
    respondInvalidJson,
    reject,
  };
}

function param(url, name) {
  return new URL(url, 'http://127.0.0.1:4173').searchParams.get(name);
}
function text(client, selector) { return client.dock.querySelector(selector).textContent; }
function full(version, n, extra = {}) {
  return {
    html: '<div class="wrap">version ' + n + '</div>',
    version,
    unchanged: false,
    refreshing: false,
    stale: false,
    generatedAt: 1798000000000 + n,
    ...extra,
  };
}
function oldFull(html, generatedAt, extra = {}) {
  return { html, generatedAt, unchanged: false, stale: false, ...extra };
}
function metadata(version, extra = {}) {
  return { version, unchanged: true, refreshing: false, stale: false, generatedAt: 1798000001000, ...extra };
}

test('first poll is full; a matching version returns only metadata and does not redraw', async () => {
  const client = createClient({ locale: 'en' });
  assert.equal(client.fetchCalls.length, 0);
  const bootApplies = client.applyCalls.length;
  assert.equal(bootApplies, 1);

  client.pressKey('r');
  assert.equal(client.fetchCalls.length, 1);
  const first = client.fetchCalls[0];
  assert.equal(param(first.url, 'lang'), 'en');
  assert.equal(param(first.url, 'since'), null);
  client.respond(first, full('v1', 1));
  await settle();

  assert.equal(client.env.replaceCount, 1);
  assert.equal(client.applyCalls.length, bootApplies + 1);
  assert.equal(text(client, '.ld-label'), en['client.live']);
  assert.equal(text(client, '.ld-note'), '');
  const appliesAfterFirst = client.applyCalls.length;
  const replacesAfterFirst = client.env.replaceCount;

  client.pressKey('r');
  const second = client.fetchCalls[1];
  assert.equal(param(second.url, 'since'), 'v1');
  client.respond(second, metadata('v1', { refreshing: true, generatedAt: 1798000001500 }));
  await settle();
  assert.equal(client.applyCalls.length, appliesAfterFirst);
  assert.equal(client.env.replaceCount, replacesAfterFirst);
  assert.equal(text(client, '.ld-label'), en['client.refreshing']);
  assert.equal(text(client, '.ld-note'), en['client.note.refreshing']);
  assert.equal(text(client, '.ld-sub'), en['client.sub.refreshing']);

  client.pressKey('r');
  const third = client.fetchCalls[2];
  assert.equal(param(third.url, 'since'), 'v1');
  client.respond(third, metadata('v1', { stale: true, generatedAt: 1798000001600 }));
  await settle();
  assert.equal(client.env.replaceCount, replacesAfterFirst);
  assert.equal(text(client, '.ld-label'), en['client.stale']);
  assert.equal(text(client, '.ld-note'), en['client.note.serverStale']);

  client.pressKey('r');
  client.respond(client.fetchCalls[3], metadata('v1', { generatedAt: 1798000001700 }));
  await settle();
  assert.equal(client.env.replaceCount, replacesAfterFirst);
  assert.equal(text(client, '.ld-label'), en['client.live']);
  assert.equal(text(client, '.ld-note'), '');
});

test('timeout and network errors keep the last result and use different messages', async () => {
  const client = createClient({ locale: 'en' });
  const applies = client.applyCalls.length;
  client.pressKey('r');
  assert.equal(client.fetchCalls.length, 1);
  assert.equal(client.hasTimer(15000), true);
  client.fireTimer(15000);
  await settle();

  assert.equal(client.env.replaceCount, 0);
  assert.equal(client.applyCalls.length, applies);
  assert.equal(text(client, '.ld-label'), en['client.error']);
  assert.equal(text(client, '.ld-sub'), en['client.sub.timeout'].replace('{count}', '1'));
  assert.equal(text(client, '.ld-note'), en['client.note.timeout']);
  assert.equal(client.hasTimer(15000), false);
  assert.equal(client.hasTimer(1500), true);

  client.fireTimer(1500);
  assert.equal(client.fetchCalls.length, 2);
  client.reject(client.fetchCalls[1], new TypeError('Failed to fetch'));
  await settle();
  assert.equal(client.applyCalls.length, applies);
  assert.equal(text(client, '.ld-sub'), en['client.sub.networkError'].replace('{count}', '2'));
  assert.equal(text(client, '.ld-note'), en['client.note.network'].replace('{error}', 'Failed to fetch'));
  assert.equal(client.hasTimer(3000), true);

  client.fireTimer(3000);
  assert.equal(client.fetchCalls.length, 3);
  client.respond(client.fetchCalls[2], full('v1', 1));
  await settle();
  assert.equal(client.env.replaceCount, 1);
  assert.equal(text(client, '.ld-label'), en['client.live']);
  assert.equal(text(client, '.ld-note'), '');
});

test('retry backoff is bounded and a second trigger while busy is ignored', async () => {
  const client = createClient({ locale: 'en' });
  client.pressKey('r');
  client.pressKey('r');
  assert.equal(client.fetchCalls.length, 1, 'only one request may be in flight');

  const delays = [1500, 3000, 4500, 6000, 7500, 9000, 10000, 10000];
  for (let index = 0; index < delays.length; index += 1) {
    if (index > 0) client.fireTimer(delays[index - 1]);
    assert.equal(client.fetchCalls.length, index + 1);
    client.reject(client.fetchCalls[index], new TypeError('Failed to fetch'));
    await settle();
    assert.equal(client.hasTimer(delays[index]), true, 'retry delay at failure ' + (index + 1));
  }
});

test('an old server without version metadata still works and a downgrade clears since', async () => {
  const client = createClient({ locale: 'en' });
  client.pressKey('r');
  let call = client.fetchCalls[0];
  assert.equal(param(call.url, 'since'), null);
  client.respond(call, oldFull('<div class="wrap">old 1</div>', 1798000000001));
  await settle();
  assert.equal(client.env.replaceCount, 1);
  const appliesAfterFirst = client.applyCalls.length;

  client.pressKey('r');
  call = client.fetchCalls[1];
  assert.equal(param(call.url, 'since'), null);
  client.respond(call, oldFull('<div class="wrap">old 1</div>', 1798000000002));
  await settle();
  assert.equal(client.env.replaceCount, 1, 'old servers still dedupe by html');
  assert.equal(client.applyCalls.length, appliesAfterFirst);

  client.pressKey('r');
  client.respond(client.fetchCalls[2], oldFull('<div class="wrap">old 2</div>', 1798000000003));
  await settle();
  assert.equal(client.env.replaceCount, 2);

  client.pressKey('r');
  client.respond(client.fetchCalls[3], full('v1', 3));
  await settle();
  assert.equal(client.env.replaceCount, 3);

  client.pressKey('r');
  call = client.fetchCalls[4];
  assert.equal(param(call.url, 'since'), 'v1');
  client.respond(call, oldFull('<div class="wrap">old 3</div>', 1798000000004));
  await settle();
  assert.equal(client.env.replaceCount, 4);

  client.pressKey('r');
  assert.equal(param(client.fetchCalls[5].url, 'since'), null, 'a version from the new server is not reused after a downgrade');
});

test('an open billing editor holds the version and leaves the document untouched', async () => {
  const editor = { open: false, value: 'unsaved draft' };
  const client = createClient({ locale: 'en', editor });
  client.pressKey('r');
  client.respond(client.fetchCalls[0], full('v1', 1));
  await settle();
  assert.equal(client.env.replaceCount, 1);
  assert.equal(client.applyCalls.length, 2);
  const timeAfterFirst = text(client, '.ld-time');

  editor.open = true;
  client.pressKey('r');
  assert.equal(param(client.fetchCalls[1].url, 'since'), 'v1');
  client.respond(client.fetchCalls[1], full('v2', 2));
  await settle();
  assert.equal(client.env.replaceCount, 1);
  assert.equal(client.applyCalls.length, 2);
  assert.equal(editor.value, 'unsaved draft');
  assert.equal(text(client, '.ld-note'), en['client.note.editing']);
  assert.equal(text(client, '.ld-sub'), en['client.sub.deferred']);
  assert.equal(text(client, '.ld-time'), timeAfterFirst, 'the displayed data timestamp must not advance');

  client.pressKey('r');
  assert.equal(param(client.fetchCalls[2].url, 'since'), 'v1', 'the skipped version must be requested again');
  editor.open = false;
  client.respond(client.fetchCalls[2], full('v2', 2));
  await settle();
  assert.equal(client.env.replaceCount, 2);
  assert.equal(client.applyCalls.length, 3);
  assert.equal(text(client, '.ld-note'), '');

  client.pressKey('r');
  assert.equal(param(client.fetchCalls[3].url, 'since'), 'v2');
});

test('switching language never reuses the version from the other locale', async () => {
  const client = createClient({ locale: 'zh', search: '?lang=zh&range=all&view=session' });
  client.pressKey('r');
  client.respond(client.fetchCalls[0], full('zh-v1', 1));
  await settle();
  assert.equal(client.env.replaceCount, 1);
  assert.equal(text(client, '.ld-label'), zh['client.live']);

  client.window.__DSH_LIVE__.locale = 'en';
  client.pressKey('r');
  const english = client.fetchCalls[1];
  assert.equal(param(english.url, 'lang'), 'en');
  assert.equal(param(english.url, 'since'), null);
  client.respond(english, full('en-v1', 2));
  await settle();
  assert.equal(client.env.replaceCount, 2);

  client.pressKey('r');
  const next = client.fetchCalls[2];
  assert.equal(param(next.url, 'lang'), 'en');
  assert.equal(param(next.url, 'since'), 'en-v1');
});

test('a 503 warming response is distinct from an HTTP error and retries', async () => {
  const client = createClient({ locale: 'en' });
  client.pressKey('r');
  client.respond(client.fetchCalls[0], { warming: true }, 503);
  await settle();
  assert.equal(client.env.replaceCount, 0);
  assert.equal(client.applyCalls.length, 1);
  assert.equal(text(client, '.ld-label'), en['client.warming']);
  assert.equal(text(client, '.ld-sub'), en['client.sub.warming']);
  assert.equal(text(client, '.ld-note'), en['client.note.warming']);
  assert.equal(client.hasTimer(1500), true);

  client.fireTimer(1500);
  client.respond(client.fetchCalls[1], full('v1', 1));
  await settle();
  assert.equal(client.env.replaceCount, 1);
  assert.equal(text(client, '.ld-label'), en['client.live']);
  assert.equal(text(client, '.ld-note'), '');

  const other = createClient({ locale: 'en' });
  other.pressKey('r');
  other.respond(other.fetchCalls[0], { error: 'not warming' }, 503);
  await settle();
  assert.equal(text(other, '.ld-label'), en['client.error']);
  assert.equal(text(other, '.ld-sub'), en['client.sub.httpError'].replace('{count}', '1'));
  assert.equal(text(other, '.ld-note'), en['client.note.http'].replace('{status}', '503'));
  assert.equal(other.hasTimer(1500), true);
});

test('a malformed unchanged response is an error, not a redraw', async () => {
  const client = createClient({ locale: 'en' });
  client.pressKey('r');
  client.respond(client.fetchCalls[0], full('v1', 1));
  await settle();
  const applies = client.applyCalls.length;

  client.pressKey('r');
  client.respond(client.fetchCalls[1], { unchanged: true, generatedAt: 1798000005000 });
  await settle();
  assert.equal(client.env.replaceCount, 1);
  assert.equal(client.applyCalls.length, applies);
  assert.equal(text(client, '.ld-note'), en['client.note.badResponse']);
  assert.equal(client.hasTimer(1500), true);

  client.pressKey('r');
  client.respondInvalidJson(client.fetchCalls[2]);
  await settle();
  assert.equal(text(client, '.ld-note'), en['client.note.badResponse']);
  assert.equal(client.env.replaceCount, 1);

  client.pressKey('r');
  client.respond(client.fetchCalls[3], full('v1', 1));
  await settle();
  assert.equal(text(client, '.ld-note'), '');
});

test('daily view pages and scroll position survive a full refresh and an unchanged reply', async () => {
  const client = createClient({
    locale: 'en',
    search: '?lang=en&range=today&view=daily',
    store: { sessionPages: '3', dailyPages: '2', scroll: '180', open: '[]' },
  });
  assert.equal(client.applyCalls.length, 1);
  assert.equal(client.applyCalls[0].range, 'today');
  assert.equal(client.applyCalls[0].view, 'daily');
  assert.equal(client.applyCalls[0].sessionPages, 3);
  assert.equal(client.applyCalls[0].dailyPages, 2);
  assert.equal(client.applyCalls[0].messages['client.live'], en['client.live']);
  assert.ok(client.scrollToCalls.includes(180));

  const appliesBefore = client.applyCalls.length;
  const scrollsBefore = client.scrollToCalls.length;
  client.pressKey('r');
  client.respond(client.fetchCalls[0], full('v1', 1));
  await settle();
  assert.equal(client.applyCalls.length, appliesBefore + 1);
  assert.equal(client.applyCalls.at(-1).range, 'today');
  assert.equal(client.applyCalls.at(-1).view, 'daily');
  assert.equal(client.applyCalls.at(-1).sessionPages, 3);
  assert.equal(client.applyCalls.at(-1).dailyPages, 2);
  assert.ok(client.scrollToCalls.length > scrollsBefore);

  const scrollsAfterFull = client.scrollToCalls.length;
  const appliesAfterFull = client.applyCalls.length;
  client.pressKey('r');
  client.respond(client.fetchCalls[1], metadata('v1'));
  await settle();
  assert.equal(client.applyCalls.length, appliesAfterFull);
  assert.equal(client.scrollToCalls.length, scrollsAfterFull);
  assert.equal(client.window.sessionStorage.getItem('dsh-cost-live:v1:sessionPages'), '3');
  assert.equal(client.window.sessionStorage.getItem('dsh-cost-live:v1:dailyPages'), '2');
});

test('a billing update stores the returned version for the next poll', async () => {
  const client = createClient({ locale: 'en' });
  const detail = full('vb', 4);
  client.fireWindow('dsh-billing-updated', { detail });
  assert.equal(client.env.replaceCount, 1);
  client.pressKey('r');
  assert.equal(param(client.fetchCalls[0].url, 'since'), 'vb');
});

test('file mode keeps its static and auto-reload status without HTTP traffic', () => {
  const client = createClient({ locale: 'en', mode: 'file', autoReload: false });
  assert.equal(client.fetchCalls.length, 0);
  assert.equal(text(client, '.ld-label'), en['client.static']);
  assert.equal(text(client, '.ld-sub'), en['client.sub.static']);
  assert.equal(client.applyCalls.length, 1);
  client.pressKey('r');
  assert.equal(client.fetchCalls.length, 0);
  assert.equal(client.env.reloads, 1);
});
