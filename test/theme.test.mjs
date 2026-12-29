import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { renderHtml } from '../src/report-html.mjs';
import { renderLiveDocument, renderLiveFragment } from '../src/live.mjs';
import { renderProviderPage } from '../src/pricing-pages.mjs';
import { buildReport } from '../src/report-data.mjs';
import { normalizePricing } from '../src/pricing.mjs';
import { MESSAGES } from '../src/i18n.mjs';
import { THEME_CSS, THEME_STORAGE_KEY, themeBootstrapScript, themeRuntimeScript, themeSelector } from '../src/theme.mjs';

function sampleReport() {
  const pricing = normalizePricing({
    models: { 'claude-sonnet-5-5': { input: 2.3, output: 11.5, cacheWrite: 2.875, cacheRead: 0.23 } },
  });
  const buckets = { uncachedInputTokens: 1200, outputTokens: 300, cacheWriteTokens: 0, cacheReadTokens: 4000 };
  const record = {
    time: 1794000000000,
    provider: 'proxy',
    model: 'claude-sonnet-5-5',
    priceKey: 'claude-sonnet-5-5',
    priced: true,
    buckets: { ...buckets },
    costMicroCny: 1000,
    costMicroUsd: 0,
  };
  const model = {
    provider: 'proxy',
    model: 'claude-sonnet-5-5',
    priceKey: 'claude-sonnet-5-5',
    priced: true,
    tokens: { ...buckets },
    costCny: 0.001,
    costMicroCny: 1000,
    costUsd: 0,
    costMicroUsd: 0,
    share: 1,
    samples: 1,
  };
  const analysis = {
    records: [record],
    totals: {
      tokens: { ...buckets },
      totalTokens: 5500,
      costMicroCny: 1000,
      costCny: 0.001,
      costMicroUsd: 0,
      costUsd: 0,
      cacheHit: 4000 / 5200,
      samples: 1,
    },
    byModel: [model],
    byTurn: [],
    unpricedModels: [],
  };
  return buildReport({
    home: 'demo',
    sources: [{ label: 'host', home: 'demo' }],
    pricing,
    results: [{ meta: { id: 's1', title: 'demo session', createdAt: 1794000000000, source: 'host' }, analysis }],
    generatedAt: 1794003600000,
  });
}

function assertThemeVariables(html) {
  const style = /<style>([\s\S]*?)<\/style>/u.exec(html);
  assert.ok(style, 'page should contain a style block');
  const used = [...new Set([...style[1].matchAll(/var\(--([a-zA-Z0-9-]+)\)/gu)].map((match) => match[1]))];
  const defined = new Set([...THEME_CSS.matchAll(/--([a-zA-Z0-9-]+):/gu)].map((match) => match[1]));
  for (const name of used) assert.ok(defined.has(name), 'theme variable --' + name + ' is not defined');
}

function headBeforeStyle(html) {
  const bootstrap = html.indexOf(themeBootstrapScript());
  const style = html.indexOf('<style>');
  assert.ok(bootstrap !== -1, 'bootstrap script should be present');
  assert.ok(style !== -1, 'style should be present');
  assert.ok(bootstrap < style, 'the theme bootstrap must run before the stylesheet to avoid a white flash');
}

test('report and live pages expose a bilingual light/dark choice with dark tokens', () => {
  const report = sampleReport();
  const zh = renderHtml(report, { locale: 'zh', providerPricing: null, usdPricing: null });
  const en = renderHtml(report, { locale: 'en', providerPricing: null, usdPricing: null });

  for (const [html, locale, messages] of [[zh, 'zh', MESSAGES.zh], [en, 'en', MESSAGES.en]]) {
    assert.ok(html.includes(themeSelector(locale)));
    assert.equal((html.match(/<button type="button" class="theme-btn"/gu) ?? []).length, 2);
    assert.ok(html.includes('aria-label="' + messages['theme.group'] + '"'));
    assert.ok(html.includes('title="' + messages['theme.lightTitle'] + '"'));
    assert.ok(html.includes('title="' + messages['theme.darkTitle'] + '"'));
    assert.ok(html.includes('>' + messages['theme.light'] + '</button>'));
    assert.ok(html.includes('>' + messages['theme.dark'] + '</button>'));
    assert.ok(html.includes(themeBootstrapScript()));
    assert.ok(html.includes(themeRuntimeScript()));
    assert.ok(html.includes(THEME_STORAGE_KEY));
    assert.match(html, /<meta name="color-scheme" content="light dark">/u);
    assert.match(html, /html\[data-theme="dark"\]/u);
    assert.match(html, /--bg: #f4f6f9;/u, 'the default light background must stay unchanged');
    assert.match(html, /--accent: #0f766e;/u, 'the default light accent must stay unchanged');
    assert.match(html, /--bg: #0f141b;/u, 'the dark background token should be present');
    headBeforeStyle(html);
    assertThemeVariables(html);
  }
  assert.match(zh, /颜色主题/u);
  assert.match(en, /Color theme/u);
});

test('live documents keep the theme runtime and fragments keep the selector without scripts', () => {
  const report = sampleReport();
  const live = renderLiveDocument({ report, mode: 'http', intervalMs: 20000, locale: 'en', providerPricing: null, usdPricing: null });
  assert.ok(live.includes(themeBootstrapScript()));
  assert.ok(live.includes(themeRuntimeScript()));
  assert.ok(live.includes(themeSelector('en')));
  assert.ok(live.includes('MutationObserver'));
  assert.match(live, /<meta name="color-scheme" content="light dark">/u);
  assert.match(live, /html\[data-theme="dark"\]/u);
  assertThemeVariables(live);
  headBeforeStyle(live);

  const fragment = renderLiveFragment(report, { locale: 'en', providerPricing: null, usdPricing: null });
  assert.ok(fragment.html.includes(themeSelector('en')));
  assert.ok(fragment.html.includes('data-theme-choice="dark"'));
  assert.equal(fragment.html.includes('<script>'), false, 'the fragment must not duplicate the runtime scripts');
  assert.equal(fragment.html.includes(themeRuntimeScript()), false);
});

test('provider pages share the same theme choice and scripts', () => {
  const report = sampleReport();
  const page = renderProviderPage({ id: 'opencode', report, card: null, usdPricing: null, pricing: null, locale: 'en', backHref: '/' });
  assert.ok(page);
  assert.ok(page.includes(themeSelector('en')));
  assert.ok(page.includes(themeBootstrapScript()));
  assert.ok(page.includes(themeRuntimeScript()));
  assert.match(page, /<meta name="color-scheme" content="light dark">/u);
  assert.match(page, /html\[data-theme="dark"\]/u);
  assert.ok(page.includes('class="pp-actions"'));
  assert.ok(page.includes('class="pp-back"'));
  assertThemeVariables(page);
  headBeforeStyle(page);
});

test('bootstrap applies a stored preference before paint and falls back to light when storage is blocked', () => {
  function boot(value, blocked) {
    const attrs = {};
    const context = vm.createContext({
      window: {
        localStorage: {
          getItem() {
            if (blocked) throw new Error('blocked');
            return value;
          },
        },
      },
      document: {
        documentElement: {
          setAttribute(name, next) { attrs[name] = next; },
        },
      },
    });
    vm.runInContext(themeBootstrapScript(), context);
    return attrs['data-theme'];
  }
  assert.equal(boot('dark', false), 'dark');
  assert.equal(boot('light', false), 'light');
  assert.equal(boot(null, false), 'light');
  assert.equal(boot('auto', false), 'light');
  assert.equal(boot('dark', true), 'light');
});

test('runtime switches, persists, syncs across tabs and survives a replaced fragment', () => {
  function run(initialTheme = 'light', throwOnSet = false) {
    function makeButton(choice) {
      return {
        attrs: { 'data-theme-choice': choice, 'aria-pressed': 'false' },
        getAttribute(name) { return this.attrs[name] ?? null; },
        setAttribute(name, value) { this.attrs[name] = String(value); },
      };
    }
    const state = { buttons: [makeButton('light'), makeButton('dark')], docListeners: {}, winListeners: {}, observer: null, stored: null };
    const documentElement = {
      attrs: { 'data-theme': initialTheme },
      getAttribute(name) { return this.attrs[name] ?? null; },
      setAttribute(name, value) { this.attrs[name] = String(value); },
    };
    class FakeMutationObserver {
      constructor(callback) { this.callback = callback; }
      observe() { state.observer = this; }
    }
    const document = {
      documentElement,
      body: {},
      querySelectorAll(selector) { return selector === '[data-theme-choice]' ? state.buttons : []; },
      addEventListener(type, listener) { (state.docListeners[type] ||= []).push(listener); },
    };
    const window = {
      localStorage: {
        setItem(key, value) {
          if (throwOnSet) throw new Error('blocked');
          state.stored = { key, value };
        },
      },
      addEventListener(type, listener) { (state.winListeners[type] ||= []).push(listener); },
      MutationObserver: FakeMutationObserver,
    };
    const context = vm.createContext({ window, document });
    vm.runInContext(themeRuntimeScript(), context);
    return {
      state,
      documentElement,
      click(choice) {
        const target = state.buttons.find((button) => button.getAttribute('data-theme-choice') === choice);
        let prevented = false;
        for (const listener of state.docListeners.click || []) {
          listener({ target: { closest: (selector) => (selector === '[data-theme-choice]' ? target : null) }, preventDefault() { prevented = true; } });
        }
        return prevented;
      },
      storageChange(newValue) {
        for (const listener of state.winListeners.storage || []) listener({ key: THEME_STORAGE_KEY, newValue });
      },
      replaceButtons() {
        state.buttons = [makeButton('light'), makeButton('dark')];
        return state.buttons;
      },
    };
  }

  const runtime = run();
  assert.equal(runtime.documentElement.attrs['data-theme'], 'light');
  assert.equal(runtime.state.buttons[0].getAttribute('aria-pressed'), 'true');
  assert.equal(runtime.state.buttons[1].getAttribute('aria-pressed'), 'false');
  assert.equal(runtime.click('dark'), true);
  assert.equal(runtime.documentElement.attrs['data-theme'], 'dark');
  assert.deepEqual(runtime.state.stored, { key: THEME_STORAGE_KEY, value: 'dark' });
  assert.equal(runtime.state.buttons[0].getAttribute('aria-pressed'), 'false');
  assert.equal(runtime.state.buttons[1].getAttribute('aria-pressed'), 'true');

  runtime.storageChange('light');
  assert.equal(runtime.documentElement.attrs['data-theme'], 'light');
  assert.equal(runtime.state.buttons[0].getAttribute('aria-pressed'), 'true');

  runtime.click('dark');
  const replaced = runtime.replaceButtons();
  runtime.state.observer.callback();
  assert.equal(runtime.documentElement.attrs['data-theme'], 'dark');
  assert.equal(replaced[0].getAttribute('aria-pressed'), 'false');
  assert.equal(replaced[1].getAttribute('aria-pressed'), 'true');

  const blocked = run('light', true);
  assert.equal(blocked.click('dark'), true);
  assert.equal(blocked.documentElement.attrs['data-theme'], 'dark', 'switching still works when storage is unavailable');
  assert.equal(blocked.state.buttons[1].getAttribute('aria-pressed'), 'true');
});

test('dark palette keeps readable contrast for text, status and semantic surfaces', () => {
  const darkBlock = /html\[data-theme="dark"\]\s*\{([\s\S]*?)\}/u.exec(THEME_CSS);
  assert.ok(darkBlock, 'dark token block should exist');
  const vars = {};
  for (const match of darkBlock[1].matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6});/gu)) vars[match[1]] = match[2];
  assert.ok(Object.keys(vars).length >= 40);

  const luminance = (hex) => {
    const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255);
    const linear = channels.map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const contrast = (foreground, background) => {
    const a = luminance(vars[foreground]);
    const b = luminance(vars[background]);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  const pairs = [
    ['text', 'bg'], ['text', 'card'], ['muted', 'card'], ['muted', 'bg'],
    ['accent', 'card'], ['accent', 'bg'], ['on-accent', 'accent'], ['accent', 'accent-soft'],
    ['info-text', 'info-bg'], ['success-text', 'success-bg'], ['source-text', 'source-bg'],
    ['warn', 'warn-soft'], ['text-danger', 'bg-danger'], ['text-secondary', 'control-bg'],
    ['text', 'control-bg'],
  ];
  for (const [foreground, background] of pairs) {
    const ratio = contrast(foreground, background);
    assert.ok(ratio >= 4.5, foreground + ' on ' + background + ' has contrast ' + ratio.toFixed(2));
  }
});
