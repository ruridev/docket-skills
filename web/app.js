// docket-skills UI. Plain JS, no build step. Every value put into HTML goes through esc().
'use strict';

// ---------- language ----------
const LANGS = { ja: '日本語', ko: '한국어', en: 'English' };
const LANG_KEY = 'docket-skills-lang';
let lang = (() => {
  try { const saved = localStorage.getItem(LANG_KEY); if (LANGS[saved]) return saved; } catch { /* ignore */ }
  const nav = (navigator.language || 'en').slice(0, 2);
  return LANGS[nav] ? nav : 'en';
})();
const tr = (key, p = {}) => (I18N[lang][key] ?? I18N.en[key] ?? key).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const $ = (sel, root = document) => root.querySelector(sel);

// ---------- state ----------
let modal = null; // { type: 'settings' | ..., ... }

// The API token from sign-in, kept in this origin's storage (cookies alone are shared with every localhost port)
const apiToken = () => { try { return localStorage.getItem('docket-token') || '1'; } catch { return '1'; } };
// Signed out, or the cookie is valid but this browser has no token: drop the cookie so the page shows the sign-in form
const signedOut = (header) => fetch('/api/auth/logout', { method: 'POST', headers: { [header]: '1' } }).catch(() => {}).then(() => { location.reload(); return new Promise(() => {}); });

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: { 'X-Docket-Skills': apiToken(), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  // Signed out (or the session ran out): reloading shows the sign-in page.
  if (res.status === 401) return signedOut('X-Docket-Skills');
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, ok: res.ok, data };
}

function toast(text) {
  const box = $('#toastBox');
  box.innerHTML = `<div class="toast" role="status">${esc(text)}</div>`;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { box.innerHTML = ''; }, 3500);
}

const closeIcon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
function closeModal() { modal = null; $('#modal').innerHTML = ''; }

// ---------- header ----------
function renderHeader() {
  $('#reloadBtn').setAttribute('aria-label', tr('reload'));
  $('#reloadBtn').title = tr('reload');
  $('#projectsLabel').textContent = tr('projects');
  $('#settingsBtn').setAttribute('aria-label', tr('settings'));
  $('#settingsBtn').title = tr('settings');
}

// ---------- settings ----------
const PREVIEW = {
  light: { bg: '#f6f8fa', panel: '#ffffff', border: '#d0d7de', text: '#1f2328', muted: '#656d76', accent: '#0969da', bar: '#ffffff', barText: '#1f2328', font: 'inherit', sample: 'docket' },
  dark: { bg: '#0d1117', panel: '#161b22', border: '#30363d', text: '#e6edf3', muted: '#8d96a0', accent: '#2f81f7', bar: '#161b22', barText: '#e6edf3', font: 'inherit', sample: 'docket' },
  green: { bg: '#0b1410', panel: '#111d17', border: '#24412f', text: '#d6f2e0', muted: '#8fb39d', accent: '#2bff88', bar: '#0b1410', barText: '#2bff88', font: "'Barlow Condensed', sans-serif", sample: 'DOCKET' },
  g6: { bg: '#e2e2e0', panel: '#f1f1ef', border: '#8a8a88', text: '#1b1b1b', muted: '#4f4f4f', accent: '#1b1b1b', bar: '#1b1b1b', barText: '#f1f1ef', font: "'Fusion Pixel KO', monospace", sample: '[docket]' },
};

function renderSettings() {
  const pane = modal.pane;
  const cur = window.docketTheme.current();
  const cards = [['', 'tSystem', [PREVIEW.light, PREVIEW.dark]], ['light', 'tLight', [PREVIEW.light]], ['dark', 'tDark', [PREVIEW.dark]], ['green', 'tGreen', [PREVIEW.green]], ['g6', 'tPixel', [PREVIEW.g6]]]
    .map(([id, label, parts]) => `<button type="button" class="theme-card${cur === id ? ' on' : ''}" role="radio" aria-checked="${cur === id}" data-theme-pick="${id}">
      <span class="prev" aria-hidden="true">${parts.map((p) => `<span class="prev-part" style="background:${p.bg}">
        <span class="prev-bar" style="background:${p.bar};color:${p.barText};font-family:${p.font};box-shadow:inset 0 -1px 0 ${p.border}">${esc(p.sample)}</span>
        <span class="prev-body"><i style="height:18px;background:${p.panel};box-shadow:inset 0 0 0 1px ${p.border}"></i><i style="height:6px;width:70%;background:${p.text}"></i><i style="height:5px;width:50%;background:${p.muted}"></i><i style="margin-top:auto;height:10px;width:44%;background:${p.accent}"></i></span>
      </span>`).join('')}</span>
      <span class="hint">${esc(tr(label))}</span></button>`).join('');
  const langs = Object.entries(LANGS).map(([id, label]) => `<button type="button" class="radio${lang === id ? ' on' : ''}" role="radio" aria-checked="${lang === id}" data-lang-pick="${id}"><span class="ring"></span>${esc(label)}</button>`).join('');
  const panes = [['theme', 'theme'], ['lang', 'language'], ['account', 'account']];
  $('#modal').innerHTML = `<div class="overlay" data-overlay><section class="dlg settings-dlg" role="dialog" aria-modal="true" aria-label="${esc(tr('settings'))}">
    <div class="dlg-head"><h2>${esc(tr('settings'))}</h2><span class="grow"></span>
      <button class="icon-btn" type="button" data-act="close" aria-label="${esc(tr('close'))}">${closeIcon}</button></div>
    <div class="settings-body">
      <nav class="snav" aria-label="${esc(tr('settings'))}">
        ${panes.map(([id, label]) => `<button type="button" class="${pane === id ? 'on' : ''}" data-pane="${id}">${esc(tr(label))}</button>`).join('')}
      </nav>
      <div class="spane">${pane === 'theme'
        ? `<h3>${esc(tr('theme'))}</h3><p>${esc(tr('themeHelp'))}</p><div class="theme-grid" role="radiogroup" aria-label="${esc(tr('theme'))}">${cards}</div>`
        : pane === 'lang'
        ? `<h3>${esc(tr('language'))}</h3><p>${esc(tr('langHelp'))}</p><div class="radios" role="radiogroup" aria-label="${esc(tr('language'))}">${langs}</div>`
        : `<h3>${esc(tr('account'))}</h3><p>${esc(tr('signedInAs', { name: modal.user || '' }))}</p>
          <div><button class="btn" type="button" data-act="signOut">${esc(tr('signOut'))}</button></div>
          <p>${esc(tr('resetHelp'))}</p><p><code class="mono">node server/index.js --reset-password</code></p>`}
      </div>
    </div></section></div>`;
}

function openSettings() {
  modal = { type: 'settings', pane: 'theme', user: '' };
  renderSettings();
  api('/api/auth').then((r) => { if (modal?.type === 'settings') { modal.user = r.data.user || ''; renderSettings(); } });
}

// ---------- events ----------
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button, a, [data-overlay]');
  if (!t) return;
  if (t.matches('[data-overlay]')) { if (e.target === t) closeModal(); return; }
  const d = t.dataset;
  if (t.id === 'settingsBtn') return openSettings();
  if (d.pane && modal?.type === 'settings') { modal.pane = d.pane; return renderSettings(); }
  if (d.themePick !== undefined) { window.docketTheme.apply(d.themePick); return renderSettings(); }
  if (d.langPick) {
    lang = d.langPick;
    try { localStorage.setItem(LANG_KEY, lang); } catch { /* ignore */ }
    document.documentElement.lang = lang;
    render();
    return renderSettings();
  }
  switch (d.act) {
    case 'close': return closeModal();
    case 'signOut': await api('/api/auth/logout', { method: 'POST' }); return location.reload();
    default:
  }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && modal) closeModal(); });

function render() {
  renderHeader();
}

document.documentElement.lang = lang;
render();
