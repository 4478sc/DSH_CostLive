/*
 * dsh-cost live dashboard client.
 *
 * In `http` mode it polls `/api/fragment` every N seconds and swaps only the
 * report body (`.wrap`), so the page keeps the exact dsh-cost report layout
 * while the numbers update in place.
 *
 * In `file` mode the page is opened through file:///; a browser cannot execute
 * the CLI there, so a background regenerator (dsh-cost-live-watch.cmd) rewrites
 * this HTML file and the page reloads itself every N seconds. Scroll position
 * and expanded session rows survive the reload. If two reloads in a row see the
 * same snapshot, auto-reload pauses and asks the user to start the watcher.
 */
(function () {
  'use strict';

  var CONFIG = window.__DSH_LIVE__ || {};
  var MESSAGES = (CONFIG && CONFIG.messages) || (window.__DSH_I18N__ && window.__DSH_I18N__.messages) || {};

  /** Translated UI string; falls back to the key so a gap is visible. */
  function tr(key, params) {
    var value = Object.prototype.hasOwnProperty.call(MESSAGES, key) ? MESSAGES[key] : key;
    if (!params) return value;
    return String(value).replace(/\{(\w+)\}/g, function (match, name) {
      return params[name] === undefined || params[name] === null ? match : String(params[name]);
    });
  }
  var MODE = CONFIG.mode === 'file' ? 'file' : 'http';
  var INTERVAL = Math.max(5000, Number(CONFIG.intervalMs) || 20000);
  var AUTO_RELOAD = MODE === 'file' && CONFIG.autoReload === true;
  var ENDPOINT = typeof CONFIG.endpoint === 'string' && CONFIG.endpoint ? CONFIG.endpoint : '/api/fragment';
  var SERVER_URL = typeof CONFIG.serverUrl === 'string' && CONFIG.serverUrl ? CONFIG.serverUrl : null;
  var STORE = 'dsh-cost-live:v1:';
  var MAX_STALE = 2;
  var REFRESH_TIMEOUT_MS = 15000;
  var RETRY_STEP_MS = 1500;
  var MAX_RETRY_MS = 10000;

  var state = {
    paused: false,
    autoPausedForStale: false,
    busy: false,
    nextAt: 0,
    lastGeneratedAt: typeof CONFIG.generatedAt === 'number' ? CONFIG.generatedAt : null,
    lastCost: null,
    staleCount: 0,
    fails: 0,
    error: null,
    hiddenAt: null,
    retryTimer: null,
    tickTimer: null,
    requestId: 0,
    storageBlocked: false,
    lastHtml: null,
    sessionPages: 1,
    dailyPages: 1,
    range: 'all',
    view: 'session',
    lastView: null,
    version: null,
    versionLocale: null,
    refreshing: false,
    serverStale: false,
    warming: false,
    errorKind: null,
    errorDetail: null,
    deferred: false,
    controller: null,
  };

  var dock = null;
  var ui = {};

  /* ------------------------------------------------------------------ utils */

  function currentLocale() {
    return CONFIG.locale === 'en' ? 'en' : 'zh';
  }

  function retryDelay(fails) {
    return Math.min(MAX_RETRY_MS, RETRY_STEP_MS * Math.max(1, fails));
  }

  function abortInflight() {
    var controller = state.controller;
    state.controller = null;
    if (controller) {
      try {
        controller.abort();
      } catch (error) {
        /* already settled */
      }
    }
  }

  function httpError(status) {
    var error = new Error('HTTP ' + status);
    error.__liveKind = 'http';
    error.__liveStatus = status;
    return error;
  }

  function protocolError(messageKey) {
    var error = new Error(tr(messageKey));
    error.__liveKind = 'protocol';
    return error;
  }

  function pad2(value) {
    return value < 10 ? '0' + value : String(value);
  }

  function clock(ms) {
    if (typeof ms !== 'number' || !isFinite(ms)) return '—';
    var date = new Date(ms);
    return pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds());
  }

  function readStore(key, fallback) {
    try {
      var raw = window.sessionStorage.getItem(STORE + key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch (error) {
      return fallback;
    }
  }

  function writeStore(key, value) {
    try {
      window.sessionStorage.setItem(STORE + key, JSON.stringify(value));
    } catch (error) {
      /* private mode / storage disabled: live updates still work */
    }
  }

  /** file:// auto-reload relies on sessionStorage for stale detection. */
  function storageWorks() {
    try {
      var probe = STORE + 'probe';
      window.sessionStorage.setItem(probe, '1');
      window.sessionStorage.removeItem(probe);
      return true;
    } catch (error) {
      return false;
    }
  }

  function textOf(root, selector) {
    var node = root && root.querySelector(selector);
    return node && node.textContent ? node.textContent.trim() : '';
  }

  function currentCost() {
    return textOf(document, '.cards .card.money .v') || textOf(document, '.cards .card .v');
  }

  function currentSummary() {
    var cards = document.querySelectorAll('.cards .card');
    var cost = cards[0] ? textOf(cards[0], '.v') : '—';
    var tokens = cards[1] ? textOf(cards[1], '.v') : '—';
    // Count only sessions inside the active time range: rows paged away by
    // "show more" stay in the DOM but are not hidden by the range filter.
    var rows = document.querySelectorAll('tr.session');
    var sessions = 0;
    for (var index = 0; index < rows.length; index += 1) {
      if (!rows[index].hasAttribute('data-range-hidden')) sessions += 1;
    }
    if (state.view === 'daily' && state.lastView && state.lastView.stats) {
      sessions = state.lastView.stats.sessions;
    }
    var unpriced = document.querySelector('.note.warn');
    var rangeNote = document.querySelector('[data-range-note]');
    return {
      cost: cost || '—',
      tokens: tokens || '—',
      sessions: sessions,
      range: rangeNote ? rangeNote.textContent.trim() : '',
      unpriced: unpriced ? unpriced.textContent.trim() : '',
    };
  }

  function openSessionIds() {
    var ids = [];
    var rows = document.querySelectorAll('tr.detail.open[data-session]');
    for (var index = 0; index < rows.length; index += 1) {
      var id = rows[index].getAttribute('data-session');
      if (id) ids.push(id);
    }
    return ids;
  }

  function findDetail(id) {
    var rows = document.querySelectorAll('tr.detail[data-session]');
    for (var index = 0; index < rows.length; index += 1) {
      if (rows[index].getAttribute('data-session') === id) return rows[index];
    }
    return null;
  }

  function restoreOpen(ids) {
    if (!Array.isArray(ids)) return;
    for (var index = 0; index < ids.length; index += 1) {
      var row = findDetail(ids[index]);
      if (row) row.classList.add('open');
    }
  }

  /* ------------------------------------------------ time range + paging */

  /** localStorage handle; file:// / private mode may throw on access. */
  function localStorageRef() {
    try {
      return window.localStorage;
    } catch (error) {
      return null;
    }
  }

  function urlParam(name) {
    try {
      return new URLSearchParams(window.location.search).get(name);
    } catch (error) {
      return null;
    }
  }

  function syncUrl() {
    try {
      var next = new URL(window.location.href);
      next.searchParams.set('range', state.range);
      next.searchParams.set('view', state.view);
      window.history.replaceState(null, '', next.toString());
    } catch (error) {
      /* file:// / restricted history: URL state is optional */
    }
  }

  function readRange() {
    var runtime = window.DSH_TIME_RANGE;
    if (!runtime) return 'all';
    var fromUrl = urlParam('range');
    if (fromUrl) return runtime.normalizeTimeRange(fromUrl);
    return runtime.readSavedRange(localStorageRef());
  }

  function readView() {
    var runtime = window.DSH_TIME_RANGE;
    if (!runtime) return 'session';
    var fromUrl = urlParam('view');
    if (fromUrl) return runtime.normalizeView(fromUrl);
    return runtime.readSavedView(localStorageRef());
  }

  /**
   * Re-apply the selected time range and the "show all sessions" state.
   *
   * `window.DSH_TIME_RANGE` is injected by live.mjs from the same source the
   * standalone report embeds: it hides out-of-range rows, re-pages survivors,
   * and recomputes the cards + model table from the embedded dataset. Calling
   * it after every fragment swap also keeps the user's range across refreshes.
   */
  function applyView() {
    var runtime = window.DSH_TIME_RANGE;
    if (!runtime) return null;
    var result = runtime.applyTimeRange(document, {
      range: state.range,
      sessionPages: state.sessionPages,
      dailyPages: state.dailyPages,
      view: state.view,
      messages: MESSAGES,
    });
    if (result) state.lastView = result;
    return result;
  }

  function setSessionPages(pages) {
    state.sessionPages = Math.max(1, Math.floor(Number(pages) || 1));
    writeStore('sessionPages', state.sessionPages);
    applyView();
    writeStore('open', openSessionIds());
  }

  function setDailyPages(pages) {
    state.dailyPages = Math.max(1, Math.floor(Number(pages) || 1));
    writeStore('dailyPages', state.dailyPages);
    applyView();
    writeStore('open', openSessionIds());
  }

  function setRange(range) {
    var runtime = window.DSH_TIME_RANGE;
    if (!runtime) return;
    state.range = runtime.normalizeTimeRange(range);
    runtime.saveRange(localStorageRef(), state.range);
    applyView();
    syncUrl();
    writeStore('open', openSessionIds());
    render();
  }

  function setView(view) {
    var runtime = window.DSH_TIME_RANGE;
    if (!runtime) return;
    state.view = runtime.normalizeView(view);
    runtime.saveView(localStorageRef(), state.view);
    applyView();
    syncUrl();
    writeStore('open', openSessionIds());
    render();
  }

  function rememberState() {
    writeStore('open', openSessionIds());
    writeStore('scroll', window.scrollY || window.pageYOffset || 0);
  }

  function restoreScroll() {
    var saved = readStore('scroll', null);
    if (typeof saved !== 'number') return;
    window.requestAnimationFrame(function () {
      window.scrollTo(0, saved);
    });
  }

  /* --------------------------------------------------------------- the dock */

  function buildDock() {
    dock = document.createElement('aside');
    dock.className = 'live-dock';
    dock.setAttribute('aria-label', tr('client.statusAria'));
    dock.innerHTML = [
      '<div class="ld-head">',
      '<span class="ld-dot" aria-hidden="true"></span>',
      '<span class="ld-label">' + tr('client.live') + '</span>',
      '<span class="ld-time">—</span>',
      '</div>',
      '<div class="ld-progress" aria-hidden="true"><i></i></div>',
      '<div class="ld-sub">—</div>',
      '<div class="ld-metrics">—</div>',
      '<div class="ld-actions">',
      '<button type="button" class="ld-btn" data-act="refresh" title="' + tr('client.refreshTitle') + '">' + tr('client.refresh') + '</button>',
      '<button type="button" class="ld-btn" data-act="pause" title="' + tr('client.pauseTitle') + '">' + tr('client.pause') + '</button>',
      '<a class="ld-link" data-act="server" target="_blank" rel="noopener" hidden>' + tr('client.openLive') + '</a>',
      '</div>',
      '<div class="ld-note" hidden></div>',
    ].join('');
    document.body.appendChild(dock);

    ui.dot = dock.querySelector('.ld-dot');
    ui.label = dock.querySelector('.ld-label');
    ui.time = dock.querySelector('.ld-time');
    ui.progress = dock.querySelector('.ld-progress i');
    ui.sub = dock.querySelector('.ld-sub');
    ui.metrics = dock.querySelector('.ld-metrics');
    ui.refresh = dock.querySelector('[data-act="refresh"]');
    ui.pause = dock.querySelector('[data-act="pause"]');
    ui.server = dock.querySelector('[data-act="server"]');
    ui.note = dock.querySelector('.ld-note');

    if (SERVER_URL && MODE === 'file') {
      ui.server.href = SERVER_URL;
      ui.server.hidden = false;
    }

    dock.addEventListener('click', function (event) {
      var action = event.target.closest('[data-act]');
      if (!action) return;
      var name = action.getAttribute('data-act');
      if (name === 'refresh') {
        event.preventDefault();
        manualRefresh();
      } else if (name === 'pause') {
        event.preventDefault();
        setPaused(!state.paused);
      }
    });
  }

  function setNote(message, kind) {
    if (!message) {
      ui.note.hidden = true;
      ui.note.className = 'ld-note';
      ui.note.textContent = '';
      return;
    }
    ui.note.hidden = false;
    ui.note.className = 'ld-note show' + (kind ? ' ' + kind : '');
    ui.note.textContent = message;
  }

  function statusOf() {
    if (state.busy) return { key: 'loading', label: tr('client.loading') };
    if (state.paused) return { key: state.autoPausedForStale ? 'stale' : 'paused', label: tr('client.paused') };
    if (state.warming) return { key: 'loading', label: tr('client.warming') };
    if (state.error) return { key: 'error', label: tr('client.error') };
    if (state.refreshing) return { key: 'loading', label: tr('client.refreshing') };
    if (state.serverStale) return { key: 'stale', label: tr('client.stale') };
    if (MODE === 'file') return AUTO_RELOAD ? { key: 'file', label: tr('client.autoReload') } : { key: 'static', label: tr('client.static') };
    return { key: 'live', label: tr('client.live') };
  }

  function render() {
    if (!dock) return;
    var status = statusOf();
    var summary = currentSummary();
    var remaining = state.paused ? 0 : Math.max(0, state.nextAt - Date.now());
    var ratio = state.paused ? 0 : Math.max(0, Math.min(1, remaining / INTERVAL));
    var seconds = Math.ceil(remaining / 1000);
    var intervalSeconds = Math.round(INTERVAL / 1000);

    dock.dataset.state = status.key;
    ui.label.textContent = status.label;
    ui.time.textContent = state.lastGeneratedAt ? clock(state.lastGeneratedAt) : '—';
    ui.time.title = state.lastGeneratedAt ? tr('client.dataAt', { time: new Date(state.lastGeneratedAt).toLocaleString() }) : '';
    ui.progress.style.width = (ratio * 100).toFixed(1) + '%';
    ui.metrics.textContent = tr('client.metrics', { cost: summary.cost, sessions: summary.sessions, tokens: summary.tokens });
    ui.metrics.title = [summary.range, summary.unpriced || tr('client.allSessions')].filter(Boolean).join('\n');

    if (MODE === 'http') {
      if (state.paused) ui.sub.textContent = tr('client.sub.paused');
      else if (state.busy) ui.sub.textContent = tr('client.sub.busy');
      else if (state.warming) ui.sub.textContent = tr('client.sub.warming');
      else if (state.error) {
        if (state.errorKind === 'timeout') ui.sub.textContent = tr('client.sub.timeout', { count: state.fails });
        else if (state.errorKind === 'network') ui.sub.textContent = tr('client.sub.networkError', { count: state.fails });
        else if (state.errorKind === 'http') ui.sub.textContent = tr('client.sub.httpError', { count: state.fails });
        else ui.sub.textContent = tr('client.sub.error', { count: state.fails });
      }
      else if (state.deferred) ui.sub.textContent = tr('client.sub.deferred');
      else if (state.refreshing) ui.sub.textContent = tr('client.sub.refreshing');
      else if (state.serverStale) ui.sub.textContent = tr('client.sub.stale');
      else ui.sub.textContent = tr('client.sub.live', { seconds: intervalSeconds, remaining: seconds });
    } else if (AUTO_RELOAD) {
      if (state.paused) ui.sub.textContent = state.autoPausedForStale ? tr('client.sub.filePaused') : tr('client.sub.paused');
      else ui.sub.textContent = tr('client.sub.file', { seconds: intervalSeconds, remaining: seconds });
    } else {
      ui.sub.textContent = tr('client.sub.static');
    }

    ui.refresh.textContent = MODE === 'file' ? tr('client.reload') : tr('client.refresh');
    ui.refresh.disabled = state.busy;
    ui.pause.textContent = state.paused ? tr('client.resume') : tr('client.pause');

    if (state.error) {
      var errorNote;
      if (state.errorKind === 'timeout') errorNote = tr('client.note.timeout');
      else if (state.errorKind === 'network') errorNote = tr('client.note.network', { error: state.errorDetail || state.error || '' });
      else if (state.errorKind === 'http') errorNote = tr('client.note.http', { status: state.errorDetail || '' });
      else if (state.errorKind === 'protocol') errorNote = tr('client.note.badResponse');
      else errorNote = tr('client.note.cannotConnect', { error: state.error });
      setNote(errorNote, 'error');
    } else if (MODE === 'http' && state.warming) {
      setNote(tr('client.note.warming'), '');
    } else if (MODE === 'http' && state.deferred) {
      setNote(tr('client.note.editing'), '');
    } else if (MODE === 'http' && state.serverStale) {
      setNote(tr('client.note.serverStale'), '');
    } else if (MODE === 'http' && state.refreshing) {
      setNote(tr('client.note.refreshing'), '');
    } else if (state.autoPausedForStale) {
      setNote(tr('client.note.stale', { count: MAX_STALE }), '');
    } else if (MODE === 'file' && state.storageBlocked) {
      setNote(tr('client.note.noStorage'), '');
    } else if (MODE === 'file' && !AUTO_RELOAD) {
      setNote('file:/// 页面不能直接执行 dsh-cost 命令；需要自动更新请使用 dsh-cost-live.cmd 或 dsh-cost-live-watch.cmd。', '');
    } else if (
      MODE === 'file' &&
      AUTO_RELOAD &&
      !state.paused &&
      state.lastGeneratedAt &&
      Date.now() - state.lastGeneratedAt > 60000
    ) {
      setNote('这份快照生成于 ' + clock(state.lastGeneratedAt) + ' 且已超过 1 分钟未更新。运行 dsh-cost-live-watch.cmd 可保持自动重建。', '');
    } else {
      setNote('');
    }

    document.title = (summary.cost && summary.cost !== '—' ? summary.cost + ' · ' : '') + 'DSH 会话费用';
  }

  /* --------------------------------------------------------------- refresh */

  function applyFragment(payload, forceBilling) {
    var html = payload && payload.html;
    if (typeof html !== 'string' || html.indexOf('<div class="wrap"') === -1) {
      throw protocolError('client.badFragment');
    }
    // Do not discard unsaved subscription edits during background polling.
    var editor = document.getElementById('billing-settings');
    if (editor && editor.open && !forceBilling) return false;
    var scrollY = window.scrollY || window.pageYOffset || 0;
    var open = openSessionIds();
    var parsed = new DOMParser().parseFromString(html, 'text/html');
    var next = parsed.querySelector('.wrap');
    if (!next) throw protocolError('client.badStructure');
    var imported = document.importNode(next, true);
    imported.id = 'live-wrap';
    var current = document.getElementById('live-wrap');
    if (!current) throw protocolError('client.badPage');
    if (forceBilling && editor) {
      var replacementEditor = imported.querySelector('#billing-settings');
      if (replacementEditor) replacementEditor.replaceWith(editor);
    }
    current.replaceWith(imported);
    // The cards are recomputed from the embedded dataset, so it has to travel
    // with every fragment; otherwise a long-open tab freezes its totals.
    if (payload && payload.dataset) {
      var dataNode = document.getElementById('dsh-cost-data');
      if (dataNode) dataNode.textContent = JSON.stringify(payload.dataset);
    }
    restoreOpen(open);
    applyView();
    window.scrollTo(0, scrollY);
    window.requestAnimationFrame(function () {
      window.scrollTo(0, scrollY);
    });
  }

  function flashChanged() {
    var card = document.querySelector('.cards .card.money');
    if (card) {
      card.classList.remove('ld-flash');
      void card.offsetWidth; /* restart the animation */
      card.classList.add('ld-flash');
      window.setTimeout(function () {
        card.classList.remove('ld-flash');
      }, 1600);
    }
    dock.classList.add('ld-pulse');
    window.setTimeout(function () {
      dock.classList.remove('ld-pulse');
    }, 900);
  }

  function settleSuccess() {
    state.busy = false;
    state.error = null;
    state.errorKind = null;
    state.errorDetail = null;
    state.fails = 0;
    state.warming = false;
    state.nextAt = Date.now() + INTERVAL;
    window.clearTimeout(state.retryTimer);
    state.retryTimer = null;
  }

  function scheduleRetry() {
    if (state.paused) return;
    window.clearTimeout(state.retryTimer);
    state.retryTimer = window.setTimeout(function () {
      state.retryTimer = null;
      if (!state.paused) refresh('retry');
    }, retryDelay(state.fails));
  }

  function handleFailure(error, timedOut) {
    state.busy = false;
    state.fails += 1;
    state.warming = false;
    if (timedOut || (error && error.name === 'AbortError')) {
      state.errorKind = 'timeout';
      state.error = 'timeout';
      state.errorDetail = null;
    } else if (error && error.__liveKind === 'http') {
      state.errorKind = 'http';
      state.error = 'HTTP ' + error.__liveStatus;
      state.errorDetail = String(error.__liveStatus);
    } else if (error && error.__liveKind === 'protocol') {
      state.errorKind = 'protocol';
      state.error = error.message || 'protocol';
      state.errorDetail = null;
    } else {
      state.errorKind = 'network';
      state.error = (error && error.message) || 'network';
      state.errorDetail = state.error;
    }
    state.nextAt = Date.now() + INTERVAL;
    render();
    scheduleRetry();
  }

  function handleWarming() {
    state.busy = false;
    state.error = null;
    state.errorKind = null;
    state.errorDetail = null;
    state.fails += 1;
    state.warming = true;
    state.nextAt = Date.now() + INTERVAL;
    render();
    scheduleRetry();
  }

  function handlePayload(payload, locale) {
    if (!payload || typeof payload !== 'object') throw protocolError('client.badFragment');
    var unchanged = payload.unchanged === true;
    var version = typeof payload.version === 'string' && payload.version ? payload.version : null;
    var generatedAt = typeof payload.generatedAt === 'number' && isFinite(payload.generatedAt) ? payload.generatedAt : null;

    // A matching version is metadata only: the displayed document is already
    // correct, so no DOM, range, pager or scroll work happens here.
    if (unchanged) {
      if (!version) throw protocolError('client.badFragment');
      state.version = version;
      state.versionLocale = locale;
      state.serverStale = payload.stale === true;
      state.refreshing = payload.refreshing === true;
      state.deferred = false;
      if (generatedAt !== null) state.lastGeneratedAt = generatedAt;
      settleSuccess();
      render();
      return;
    }

    // Old servers have no version and send the full fragment on every poll.
    // Keep deduping by html for them; the new protocol dedupes on the version.
    var sameVersion = version !== null && state.version === version && state.versionLocale === locale;
    var sameOldHtml = version === null && typeof payload.html === 'string' && payload.html === state.lastHtml;
    if (sameVersion || sameOldHtml) {
      state.version = version;
      state.versionLocale = version !== null ? locale : null;
      if (generatedAt !== null) state.lastGeneratedAt = generatedAt;
      state.serverStale = payload.stale === true;
      state.refreshing = payload.refreshing === true;
      state.deferred = false;
      settleSuccess();
      render();
      return;
    }

    var before = currentSummary();
    var applied = applyFragment(payload);
    if (applied === false) {
      // An open billing editor keeps the old document. Do not advance the
      // version, otherwise the next poll would skip the still-undisplayed data.
      state.deferred = true;
      settleSuccess();
      render();
      return;
    }
    state.lastHtml = payload.html;
    state.version = version;
    state.versionLocale = version !== null ? locale : null;
    if (generatedAt !== null) state.lastGeneratedAt = generatedAt;
    else state.lastGeneratedAt = Date.now();
    state.serverStale = payload.stale === true;
    state.refreshing = payload.refreshing === true;
    state.deferred = false;
    settleSuccess();
    var after = currentSummary();
    if (before.cost !== after.cost || before.tokens !== after.tokens || before.sessions !== after.sessions) {
      flashChanged();
    }
    state.lastCost = after.cost;
    render();
  }

  function refresh(reason) {
    if (MODE !== 'http' || state.busy) return;
    state.busy = true;
    state.error = null;
    state.errorKind = null;
    state.errorDetail = null;
    state.warming = false;
    var requestId = ++state.requestId;
    var locale = currentLocale();
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    state.controller = controller;
    var timedOut = false;
    // Never extend this deadline to hide a slow scan. A refresh that does not
    // answer in time is retried with the bounded backoff below.
    var timeout = window.setTimeout(function () {
      timedOut = true;
      if (controller) controller.abort();
    }, REFRESH_TIMEOUT_MS);
    window.clearTimeout(state.retryTimer);
    state.retryTimer = null;
    render();

    // Ask the server for the page's locale: without it the fragment would come
    // back in the server default and the English page would flip to Chinese.
    var url =
      ENDPOINT + (ENDPOINT.indexOf('?') === -1 ? '?' : '&') + 'lang=' + locale + '&t=' + Date.now();
    // The version is only reusable for the same language: a different locale
    // must send the full fragment, and the first round has no version at all.
    if (state.version && state.versionLocale === locale) {
      url += '&since=' + encodeURIComponent(state.version);
    }

    window
      .fetch(url, {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: controller ? controller.signal : undefined,
      })
      .then(function (response) {
        if (response.status === 503) {
          return response.json().then(function (payload) {
            if (payload && payload.warming === true) return { __liveWarming: true };
            throw httpError(503);
          }, function () {
            throw httpError(503);
          });
        }
        if (!response.ok) throw httpError(response.status);
        return response.json().then(function (payload) {
          return payload;
        }, function () {
          throw protocolError('client.badFragment');
        });
      })
      .then(function (payload) {
        window.clearTimeout(timeout);
        if (state.controller === controller) state.controller = null;
        if (requestId !== state.requestId) return;
        if (payload && payload.__liveWarming) {
          handleWarming();
          return;
        }
        handlePayload(payload, locale);
      })
      .catch(function (error) {
        window.clearTimeout(timeout);
        if (state.controller === controller) state.controller = null;
        if (requestId !== state.requestId) return;
        handleFailure(error, timedOut);
      });
  }

  function reloadFile() {
    rememberState();
    writeStore('generatedAt', state.lastGeneratedAt);
    writeStore('staleCount', state.staleCount);
    writeStore('paused', state.paused);
    writeStore('cost', currentCost());
    window.location.reload();
  }

  function manualRefresh() {
    if (MODE === 'http') {
      if (state.busy) return;
      window.clearTimeout(state.retryTimer);
      state.retryTimer = null;
      state.fails = 0;
      refresh('manual');
      return;
    }
    if (state.autoPausedForStale) {
      state.autoPausedForStale = false;
      state.staleCount = 0;
      writeStore('staleCount', 0);
    }
    reloadFile();
  }

  function setPaused(paused) {
    state.paused = paused;
    state.error = null;
    state.errorKind = null;
    state.errorDetail = null;
    state.fails = 0;
    state.busy = false;
    state.warming = false;
    state.requestId += 1;
    abortInflight();
    window.clearTimeout(state.retryTimer);
    state.retryTimer = null;

    if (paused) {
      state.nextAt = 0;
      writeStore('paused', true);
      render();
      return;
    }

    if (state.autoPausedForStale) {
      state.autoPausedForStale = false;
      state.staleCount = 0;
      writeStore('staleCount', 0);
      writeStore('paused', false);
      reloadFile();
      return;
    }

    writeStore('paused', false);
    if (MODE === 'http') {
      refresh('resume');
    } else {
      state.nextAt = AUTO_RELOAD ? Date.now() + INTERVAL : 0;
      render();
    }
  }

  function tick() {
    if (!state.paused && !state.busy) {
      if (MODE === 'http') {
        if (state.nextAt && Date.now() >= state.nextAt) refresh('auto');
      } else if (AUTO_RELOAD && state.nextAt && Date.now() >= state.nextAt) {
        reloadFile();
      }
    }
    render();
  }

  /* ------------------------------------------------------------------- boot */

  function bootHttp() {
    var open = readStore('open', []);
    state.sessionPages = Math.max(1, Number(readStore('sessionPages', 1)) || 1);
    state.dailyPages = Math.max(1, Number(readStore('dailyPages', 1)) || 1);
    state.range = readRange();
    state.view = readView();
    restoreOpen(open);
    applyView();
    restoreScroll();
    state.lastCost = currentCost();
    state.nextAt = Date.now() + INTERVAL;
    render();
  }

  function bootFile() {
    var previousGeneratedAt = readStore('generatedAt', null);
    var savedPaused = readStore('paused', false) === true;
    var previousCost = readStore('cost', null);
    var open = readStore('open', []);
    state.sessionPages = Math.max(1, Number(readStore('sessionPages', 1)) || 1);
    state.dailyPages = Math.max(1, Number(readStore('dailyPages', 1)) || 1);
    state.range = readRange();
    state.view = readView();
    restoreOpen(open);
    applyView();
    restoreScroll();

    if (previousGeneratedAt !== null && previousGeneratedAt === state.lastGeneratedAt) {
      state.staleCount = (Number(readStore('staleCount', 0)) || 0) + 1;
    } else {
      state.staleCount = 0;
    }
    writeStore('generatedAt', state.lastGeneratedAt);
    writeStore('staleCount', state.staleCount);

    if (state.staleCount >= MAX_STALE) {
      state.paused = true;
      state.autoPausedForStale = true;
    } else {
      state.paused = savedPaused;
    }

    state.lastCost = currentCost();
    state.nextAt = AUTO_RELOAD ? Date.now() + INTERVAL : 0;
    if (previousCost && previousCost !== state.lastCost) flashChanged();
    render();
    if (state.staleCount >= MAX_STALE) writeStore('paused', true);
  }

  function bindEvents() {
    document.addEventListener('click', function (event) {
      var rangeButton = event.target.closest ? event.target.closest('.range-btn') : null;
      if (rangeButton) {
        event.preventDefault();
        setRange(rangeButton.getAttribute('data-range'));
        return;
      }
      var viewButton = event.target.closest ? event.target.closest('.view-btn') : null;
      if (viewButton) {
        event.preventDefault();
        setView(viewButton.getAttribute('data-view'));
        return;
      }
      var toggle = event.target.closest ? event.target.closest('[data-sessions-toggle]') : null;
      if (toggle) {
        event.preventDefault();
        var sessionView = state.lastView && state.lastView.view === 'session' ? state.lastView : null;
        if (sessionView && sessionView.allShown === true) setSessionPages(1);
        else setSessionPages(state.sessionPages + 1);
        return;
      }
      var sessionsCollapse = event.target.closest ? event.target.closest('[data-sessions-collapse]') : null;
      if (sessionsCollapse) {
        event.preventDefault();
        setSessionPages(1);
        return;
      }
      var daysCollapse = event.target.closest ? event.target.closest('[data-days-collapse]') : null;
      if (daysCollapse) {
        event.preventDefault();
        setDailyPages(1);
        return;
      }
      var daysToggle = event.target.closest ? event.target.closest('[data-days-toggle]') : null;
      if (daysToggle) {
        event.preventDefault();
        var dailyView = state.lastView && (state.lastView.view === 'daily' || state.lastView.view === 'real') ? state.lastView : null;
        if (dailyView && dailyView.allShown === true) setDailyPages(1);
        else setDailyPages(state.dailyPages + 1);
        return;
      }
      var row = event.target.closest ? event.target.closest('tr.session, tr.day') : null;
      if (!row) return;
      if (event.target.closest('a, button')) return;
      var detail = document.getElementById(row.getAttribute('data-target'));
      if (!detail) return;
      detail.classList.toggle('open');
      writeStore('open', openSessionIds());
    });

    document.addEventListener('keydown', function (event) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      var target = event.target || {};
      var tag = String(target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable) return;
      if (event.key === 'r' || event.key === 'R') manualRefresh();
      if (event.key === 'p' || event.key === 'P') setPaused(!state.paused);
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        state.hiddenAt = Date.now();
        return;
      }
      var hiddenFor = state.hiddenAt ? Date.now() - state.hiddenAt : 0;
      state.hiddenAt = null;
      if (state.paused) {
        render();
        return;
      }
      if (MODE === 'http') {
        var age = state.lastGeneratedAt ? Date.now() - state.lastGeneratedAt : INTERVAL + 1;
        if (hiddenFor > 0 && age >= INTERVAL) refresh('visible');
        else state.nextAt = Date.now() + INTERVAL;
      } else if (AUTO_RELOAD && hiddenFor > 0) {
        state.nextAt = Date.now() + INTERVAL;
      } else if (MODE === 'file' && !AUTO_RELOAD) {
        state.nextAt = 0;
      }
      render();
    });

    window.addEventListener('beforeunload', function () {
      if (MODE === 'file') rememberState();
    });
  }

  window.addEventListener('dsh-billing-updated', function (event) {
    ++state.requestId; // Ignore any older poll racing the mode update.
    abortInflight();
    window.clearTimeout(state.retryTimer);
    state.retryTimer = null;
    state.busy = false;
    state.error = null;
    state.errorKind = null;
    state.errorDetail = null;
    state.fails = 0;
    state.warming = false;
    var detail = event && event.detail;
    try {
      var applied = applyFragment(detail, true);
      if (applied !== false) {
        var locale = currentLocale();
        state.lastHtml = detail.html;
        if (typeof detail.version === 'string' && detail.version) {
          state.version = detail.version;
          state.versionLocale = locale;
        } else {
          state.version = null;
          state.versionLocale = null;
        }
        if (typeof detail.generatedAt === 'number') state.lastGeneratedAt = detail.generatedAt;
        state.serverStale = detail.stale === true;
        state.refreshing = detail.refreshing === true;
        state.deferred = false;
      }
    } catch (error) {
      state.errorKind = 'protocol';
      state.error = (error && error.message) || 'protocol';
      state.errorDetail = null;
    }
    state.nextAt = Date.now() + INTERVAL;
    render();
  });

  function boot() {
    if (MODE === 'file' && AUTO_RELOAD && !storageWorks()) {
      AUTO_RELOAD = false;
      state.storageBlocked = true;
    }
    buildDock();
    if (MODE === 'file') bootFile();
    else bootHttp();
    bindEvents();
    state.tickTimer = window.setInterval(tick, 200);
    render();
    if (MODE === 'http' && state.lastGeneratedAt && Date.now() - state.lastGeneratedAt > INTERVAL) {
      refresh('boot');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
