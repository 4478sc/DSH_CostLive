/** Shared light/dark theme contract for the dashboard, live dock and price pages. */
import { t } from './i18n.mjs';

export const THEME_STORAGE_KEY = 'dsh-cost-theme';

/** Light keeps the original palette. Dark only overrides these semantic tokens. */
export const THEME_CSS = `
  :root {
    color-scheme: light;
    --bg: #f4f6f9;
    --card: #ffffff;
    --text: #1c2430;
    --muted: #6b7787;
    --line: #e3e8ef;
    --accent: #0f766e;
    --accent-soft: #ccfbf1;
    --warn: #b45309;
    --warn-soft: #fef3c7;
    --shadow: 0 1px 2px rgba(16, 24, 40, .04), 0 8px 24px rgba(16, 24, 40, .05);
    --mono: ui-monospace, "Cascadia Code", "SFMono-Regular", Consolas, monospace;
    --bg-code: #eef1f5;
    --bg-chip: #eef2f6;
    --bg-bar: #edf0f4;
    --bg-hover: #fafbfc;
    --bg-provider-link: #fbfcfd;
    --bg-running-hover: #f0fdfa;
    --bg-subtle-hover: #eef2f6;
    --bg-danger: #fee4e2;
    --text-subtle: #98a2b3;
    --text-secondary: #475569;
    --text-strong: #0f172a;
    --text-danger: #b42318;
    --on-accent: #ffffff;
    --control-bg: #f8fafc;
    --control-border: #e2e8f0;
    --control-border-hover: #d5dbe4;
    --control-hover-bg: #e2e8f0;
    --control-active-bg: #38bdf8;
    --control-active-text: #0f172a;
    --control-active-shadow: 0 1px 2px rgba(14, 165, 233, .28);
    --view-active-bg: #e2e8f0;
    --view-active-ring: #cbd5e1;
    --focus: #0ea5e9;
    --info-bg: #e0f2fe;
    --info-border: #bae6fd;
    --info-text: #0369a1;
    --success-bg: #dcfce7;
    --success-border: #bbf7d0;
    --success-text: #15803d;
    --success-dot: #16a34a;
    --source-bg: #eef2ff;
    --source-border: #c7d2fe;
    --source-text: #3730a3;
    --warn-border: #fcd34d;
    --accent-border: #99f6e4;
    --danger-dot: #d92d20;
    --danger-ring: rgba(217, 45, 32, .14);
    --paused-dot: #98a2b3;
    --stale-dot: #d97706;
    --stale-ring: rgba(217, 119, 6, .14);
    --accent-ring: rgba(15, 118, 110, .14);
    --accent-ring-soft: rgba(15, 118, 110, .07);
    --running-start: rgba(15, 118, 110, .07);
    --running-end: rgba(15, 118, 110, 0);
    --flash-bg: #ecfdf5;
    --dock-bg: rgba(255, 255, 255, .96);
    --dock-shadow: 0 2px 6px rgba(16, 24, 40, .06), 0 16px 40px rgba(16, 24, 40, .14);
    --long-row-bg: #fbfdff;
    --note-bg-soft: #fffbeb;
    --billing-border: #dfe5e9;
    --billing-muted: #667085;
  }
  html[data-theme="dark"] {
    color-scheme: dark;
    --bg: #0f141b;
    --card: #151c25;
    --text: #e6edf5;
    --muted: #9ba9ba;
    --line: #2a3543;
    --accent: #5eead4;
    --accent-soft: #123c38;
    --warn: #fbbf24;
    --warn-soft: #3a2c0c;
    --shadow: 0 1px 2px rgba(0, 0, 0, .35), 0 8px 24px rgba(0, 0, 0, .35);
    --bg-code: #1a222d;
    --bg-chip: #1e2835;
    --bg-bar: #24303e;
    --bg-hover: #1a2430;
    --bg-provider-link: #18212c;
    --bg-running-hover: #122a2a;
    --bg-subtle-hover: #24303e;
    --bg-danger: #3a1a1a;
    --text-subtle: #7f8ea3;
    --text-secondary: #b6c3d4;
    --text-strong: #f8fafc;
    --text-danger: #fca5a5;
    --on-accent: #04211d;
    --control-bg: #1a222d;
    --control-border: #334155;
    --control-border-hover: #475569;
    --control-hover-bg: #2a3747;
    --control-active-bg: #38bdf8;
    --control-active-text: #082f49;
    --control-active-shadow: 0 1px 2px rgba(0, 0, 0, .35);
    --view-active-bg: #2a3747;
    --view-active-ring: #475569;
    --focus: #38bdf8;
    --info-bg: #122a3a;
    --info-border: #1e4a63;
    --info-text: #7dd3fc;
    --success-bg: #12321f;
    --success-border: #1f5a36;
    --success-text: #86efac;
    --success-dot: #4ade80;
    --source-bg: #1e1b4b;
    --source-border: #3730a3;
    --source-text: #c7d2fe;
    --warn-border: #6b4e13;
    --accent-border: #1e6b63;
    --danger-dot: #f87171;
    --danger-ring: rgba(248, 113, 113, .16);
    --paused-dot: #64748b;
    --stale-dot: #f59e0b;
    --stale-ring: rgba(245, 158, 11, .16);
    --accent-ring: rgba(94, 234, 212, .16);
    --accent-ring-soft: rgba(94, 234, 212, .08);
    --running-start: rgba(94, 234, 212, .08);
    --running-end: rgba(94, 234, 212, 0);
    --flash-bg: #0f2f2a;
    --dock-bg: rgba(21, 28, 37, .96);
    --dock-shadow: 0 2px 6px rgba(0, 0, 0, .35), 0 16px 40px rgba(0, 0, 0, .45);
    --long-row-bg: #141d28;
    --note-bg-soft: #33280d;
    --billing-border: #2a3543;
    --billing-muted: #9ba9ba;
  }
  .theme-selector { display: inline-flex; gap: 2px; padding: 3px; background: var(--control-bg); border: 1px solid var(--control-border); border-radius: 999px; }
  .theme-btn {
    appearance: none; border: none; background: transparent; color: var(--text-secondary);
    font: inherit; font-size: 12px; font-weight: 600; line-height: 1.3;
    padding: 4px 11px; border-radius: 999px; cursor: pointer; white-space: nowrap;
    transition: background .15s ease, color .15s ease;
  }
  .theme-btn:hover { background: var(--control-hover-bg); color: var(--text-strong); }
  html[data-theme="dark"] .theme-btn[data-theme-choice="dark"],
  html:not([data-theme="dark"]) .theme-btn[data-theme-choice="light"] { background: var(--accent); color: var(--on-accent); }
  .theme-btn:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  html[data-theme="dark"] #billing-form input,
  html[data-theme="dark"] #billing-form select,
  html[data-theme="dark"] #billing-form button,
  html[data-theme="dark"] .billing-mode-btn:not(.active) { color: var(--text); }
  html[data-theme="dark"] #billing-form input,
  html[data-theme="dark"] #billing-form select { background: var(--bg-code); }
`;

/** Runs in the head before the stylesheet so the stored theme applies to the first paint. */
export function themeBootstrapScript() {
  return "(function(){var t='light';try{if(window.localStorage.getItem('__KEY__')==='dark')t='dark';}catch(e){}document.documentElement.setAttribute('data-theme',t);})();".replace('__KEY__', THEME_STORAGE_KEY);
}

/** Delegated two-state control: click, persistence and cross-tab sync; missing storage only skips saving. */
export function themeRuntimeScript() {
  return `(function(){
  var KEY='__KEY__';
  function theme(){return document.documentElement.getAttribute('data-theme')==='dark'?'dark':'light';}
  function sync(){
    var current=theme();
    var nodes=document.querySelectorAll('[data-theme-choice]');
    for(var i=0;i<nodes.length;i++){
      var choice=nodes[i].getAttribute('data-theme-choice');
      nodes[i].setAttribute('aria-pressed', choice===current?'true':'false');
    }
  }
  function apply(value){
    var next=value==='dark'?'dark':'light';
    document.documentElement.setAttribute('data-theme',next);
    sync();
  }
  function save(value){try{window.localStorage.setItem(KEY,value);}catch(e){}}
  document.addEventListener('click',function(event){
    var target=event.target && event.target.closest ? event.target.closest('[data-theme-choice]') : null;
    if(!target) return;
    event.preventDefault();
    var next=target.getAttribute('data-theme-choice')==='dark'?'dark':'light';
    apply(next);
    save(next);
  });
  window.addEventListener('storage',function(event){
    if(event.key!==KEY) return;
    apply(event.newValue==='dark'?'dark':'light');
  });
  function start(){
    sync();
    if(window.MutationObserver){
      try{new window.MutationObserver(sync).observe(document.body,{childList:true,subtree:true});}catch(e){}
    }
  }
  if(document.body) start(); else document.addEventListener('DOMContentLoaded',start,{once:true});
})();`.replace('__KEY__', THEME_STORAGE_KEY);
}

/** Two labelled toggle buttons; visible state is driven by html[data-theme], aria by the runtime. */
export function themeSelector(locale) {
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const group = esc(t(locale, 'theme.group'));
  const light = esc(t(locale, 'theme.light'));
  const dark = esc(t(locale, 'theme.dark'));
  const lightTitle = esc(t(locale, 'theme.lightTitle'));
  const darkTitle = esc(t(locale, 'theme.darkTitle'));
  return '<div class="theme-selector" role="group" aria-label="' + group + '">' +
    '<button type="button" class="theme-btn" data-theme-choice="light" aria-pressed="true" title="' + lightTitle + '">' + light + '</button>' +
    '<button type="button" class="theme-btn" data-theme-choice="dark" aria-pressed="false" title="' + darkTitle + '">' + dark + '</button>' +
    '</div>';
}
