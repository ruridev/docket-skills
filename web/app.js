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
let modal = null; // { type: 'settings' | 'projects' | 'toggle', ... }
let inv = null; // { items, plugins, projects, scannedAt }
let usage = null; // { items: { id: totals }, ... } from /api/usage
let flows = null; // { flows: [...] } from /api/flows
let runs = []; // runs of workflow skills, from /api/runs
let live = null; // sessions inside a skill call now, from /api/live
let cmap = null; // { edges, mcp } from /api/map: what called what in the range
const wfInfo = new Map(); // workflow id -> { steps, measure }, for the overview and the list
const ui = {
  view: 'list', flow: '', // the list, or workflow candidates
  peek: null, // { id, tab }: an item shown in the side panel
  wf: null, // the workflow being edited: { id (null when new), draft, location, preview, measure }
  wfTab: 'edit', // 'view' (its runs and numbers on one page) or 'edit'
  sel: '', range: '30d', // sel '' shows the skill map
  folds: new Set(), // folded sections left open, kept across redraws
  q: '', kind: 'all', showOff: false, sort: 'calls',
  open: loadJson('docket-skills-open', { user: true }), more: {},
  mapMode: loadJson('docket-skills-map', 'conn'), // with nothing picked: the connection map, or the skill map tiles
  mapOff: new Set(), mapChecks: false, mapIdle: true, mapRefs: false, // mapRefs: show every mention, not just those of the node in focus
};
const bodies = new Map(); // id -> file text
function loadJson(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; } }
function saveJson(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage blocked */ } }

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
  $('#brand').setAttribute('aria-label', tr('vList'));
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
  const panes = [['theme', 'theme'], ['lang', 'language'], ['prices', 'prices'], ['agentRuns', 'agentRuns'], ['restore', 'restore'], ['account', 'account']];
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
        : pane === 'prices'
        ? pricesHtml()
        : pane === 'agentRuns'
        ? agentRunsHtml()

        : pane === 'restore'
        ? restoreHtml()
        : `<h3>${esc(tr('account'))}</h3><p>${esc(tr('signedInAs', { name: modal.user || '' }))}</p>
          <div><button class="btn" type="button" data-act="signOut">${esc(tr('signOut'))}</button></div>
          <p>${esc(tr('resetHelp'))}</p><p><code class="mono">node server/index.js --reset-password</code></p>`}
      </div>
    </div></section></div>`;
}

// Price table: every model seen in your history, plus any already priced. $ per million tokens.
const PRICE_FIELDS = [['in', 'tIn'], ['out', 'tOut'], ['cw5', 'tCw5'], ['cw1', 'tCw1'], ['cr', 'tCr']];
function pricesHtml() {
  const p = modal.prices;
  if (!p) return `<h3>${esc(tr('prices'))}</h3><p>${esc(tr('loading'))}</p>`;
  const seen = new Set(Object.keys(p.models));
  for (const u of Object.values(usage?.items || {})) for (const m of u.models || []) seen.add(m.model);
  const models = [...seen].sort();
  return `<h3>${esc(tr('prices'))}</h3><p>${esc(tr('pricesHelp'))}</p>
    ${models.length ? `<div class="tbl-wrap"><table class="tbl price-tbl"><thead><tr><th>${esc(tr('model'))}</th>${PRICE_FIELDS.map(([, l]) => `<th>${esc(tr(l))}</th>`).join('')}</tr></thead><tbody>
      ${models.map((m) => `<tr data-model="${esc(m)}"><td>${esc(m)}</td>${PRICE_FIELDS.map(([f, l]) => `<td><input type="number" min="0" step="0.01" inputmode="decimal" aria-label="${esc(`${m} ${tr(l)}`)}" data-f="${f}" value="${p.models[m]?.[f] ?? ''}"></td>`).join('')}</tr>`).join('')}
    </tbody></table></div>
    <div><button class="btn btn-primary" type="button" data-act="savePrices">${esc(tr('save'))}</button></div>` : `<p>${esc(tr('noModels'))}</p>`}`;
}

async function savePrices() {
  const models = {};
  for (const row of document.querySelectorAll('.price-tbl tr[data-model]')) {
    const vals = Object.fromEntries([...row.querySelectorAll('input')].map((i) => [i.dataset.f, i.value.trim()]));
    if (Object.values(vals).every((v) => v === '')) continue; // a row left empty has no price
    models[row.dataset.model] = Object.fromEntries(Object.entries(vals).map(([f, v]) => [f, Number(v || 0)]));
  }
  const r = await api('/api/prices', { method: 'PUT', body: { models } });
  if (!r.ok) return toast(tr('errPrice'));
  toast(tr('saved'));
  loadUsage();
}

// Where the run records of OpenCode and Hermes are read from; empty is each agent's own place
const RUN_FIELDS = [['opencodeRuns', 'opencode', 'runsOf', 'opencode'], ['hermesRuns', 'hermes', 'runsOf', 'hermes'], ['opencodeSkills', 'opencode', 'skillsOf', 'opencodeSkills'], ['agentSkills', 'agentskills', 'agentSkillsDir', 'agentSkills']];
// Skills Claude Code doesn't load: OpenCode's and Hermes' own, and the Agent Skills folder (~/.agents/skills)
const OTHER_SOURCES = ['opencode', 'hermes', 'agentskills'];
const agentOwn = (it) => OTHER_SOURCES.includes(it.source);
function agentRunsHtml() {
  const a = modal.agentRuns;
  if (!a) return `<h3>${esc(tr('agentRuns'))}</h3><p>${esc(tr('loading'))}</p>`;
  const off = (a.value.off || []).map((agent) => `<div class="notice"><span>${esc(tr('agentIsOff', { agent: tr(`ag_${agent}`) }))}</span><button class="btn btn-sm" type="button" data-agent-on="${esc(agent)}">${esc(tr('agentOn'))}</button></div>`).join('');
  return `<h3>${esc(tr('agentRuns'))}</h3><p>${esc(tr('agentRunsHelp'))}</p>${off}
    ${RUN_FIELDS.map(([k, agent, label, def]) => `<label class="field">${esc(tr(label, { agent: tr(`ag_${agent}`) }))}<input type="text" class="mono" data-runs="${k}" value="${esc(a.value[k] || '')}" placeholder="${esc(a.defaults[def] || '')}" spellcheck="false"></label>`).join('')}
    <div><button class="btn btn-primary" type="button" data-act="saveAgentRuns">${esc(tr('save'))}</button></div>`;
}

async function saveAgentRuns() {
  const body = Object.fromEntries(RUN_FIELDS.map(([k]) => [k, document.querySelector(`[data-runs="${k}"]`)?.value ?? modal.agentRuns.value[k]]));
  const r = await api('/api/settings', { method: 'PUT', body });
  if (!r.ok) return toast(tr('errPath'));
  modal.agentRuns = r.data;
  renderSettings();
  toast(tr('saved'));
  loadInventory();
}

function openSettings() {
  modal = { type: 'settings', pane: 'theme', user: '' };
  renderSettings();
  api('/api/auth').then((r) => { if (modal?.type === 'settings') { modal.user = r.data.user || ''; renderSettings(); } });
}

// ---------- inventory helpers ----------
const KINDS = ['skill', 'agent', 'command', 'hook', 'mcp', 'doc'];
const svg = (d, size = 14) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const SUM_ICON = {
  calls: svg('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  tok: svg('<circle cx="12" cy="12" r="8"/><path d="M9 12h6"/>'),
  usd: svg('<path d="M12 3v18M16 7h-6a3 3 0 0 0 0 6h4a3 3 0 0 1 0 6H8"/>'),
  unused: svg('<circle cx="12" cy="12" r="8" stroke-dasharray="3 3"/>'),
  checks: svg('<path d="M12 4l9 16H3zM12 10v4M12 17v.5"/>'),
};
const KIND_ICON = {
  skill: svg('<path d="M4 6h16M4 12h10M4 18h7"/>'),
  agent: svg('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'),
  command: svg('<path d="M5 7l5 5-5 5M12 19h7"/>'),
  hook: svg('<path d="M18 4v7a6 6 0 0 1-12 0V9"/><path d="M3 12l3-3 3 3"/>'),
  mcp: svg('<rect x="4" y="4" width="16" height="6" rx="2"/><rect x="4" y="14" width="16" height="6" rx="2"/>'),
  doc: svg('<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5"/>'),
  // Workflow steps that are not items: a check and a repeat, in the same line style
  gate: svg('<path d="M12 3l9 9-9 9-9-9z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>'),
  loop: svg('<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12"/><path d="M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>'),
};
// The kind of an item or a step, the same icon on every screen; the kind's name is its tooltip
const kindIcon = (kind, title = tr(`k_${kind}`)) => `<span class="ki k-${esc(kind)}"${title ? ` title="${esc(title)}"` : ''}>${KIND_ICON[kind] || ''}</span>`;
const RANGES = ['7d', '30d', '90d', 'all'];
const TOP = 10;
const fmtN = (n) => (n == null ? '' : Number(n).toLocaleString(lang));
const byId = (id) => inv?.items.find((i) => i.id === id);
const isOff = (it) => it.enabled === false;
const statOf = (it) => usage?.items?.[it.id] || null;
// Server checks, plus "unused" from the usage numbers of the chosen period
function diagsOf(it) {
  const ds = (inv?.diags || []).filter((d) => d.id === it.id);
  const st = statOf(it);
  if (it.kind === 'skill' && !agentOwn(it) && !isOff(it) && usage && !usage.progress?.running && st && st.n === 0) {
    ds.push({ id: it.id, code: 'unused', level: 'info', args: { range: tr(`r_${ui.range}`), last: st.last ? fmtDay(st.last.at) : tr('never') } });
  }
  // A hook that failed or timed out in the chosen period
  const hr = it.kind === 'hook' && usage?.hooks?.[it.id];
  if (hr && hr.err + hr.cancel > 0) ds.push({ id: it.id, code: 'hook-failing', level: 'warn', args: { err: hr.err, cancel: hr.cancel, n: hr.n, range: tr(`r_${ui.range}`) } });
  return ds;
}
const chev = '<svg class="chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M3 1l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function groupsOf() {
  const items = inv.items.filter((it) => ui.showOff || !isOff(it));
  const groups = [{ key: 'user', label: '~/.claude', items: items.filter((i) => i.source === 'user') }];
  const plug = items.filter((i) => i.source === 'plugin');
  if (plug.length) groups.push({ key: 'plugin', label: tr('gPlugins'), items: plug });
  for (const p of inv.projects) groups.push({ key: `p:${p.path}`, label: tr('gProject', { name: items.find((i) => i.owner === p.path)?.ownerLabel || p.path.split(/[\\/]/).pop() }), items: items.filter((i) => i.owner === p.path) });
  for (const agent of OTHER_SOURCES) {
    const own = items.filter((i) => i.source === agent);
    if (own.length) groups.push({ key: agent, label: tr(`ag_${agent}`), items: own });
  }
  return groups;
}
// The maps draw Claude Code's setup: an agent's own skills are never called from it
const claudeGroups = () => groupsOf().filter((g) => !OTHER_SOURCES.includes(g.key));

function matches(it) {
  if (ui.kind !== 'all' && it.kind !== ui.kind) return false;
  const q = ui.q.trim().toLowerCase();
  if (!q) return true;
  return [it.name, it.invoke, it.description, it.command, it.ownerLabel].some((v) => v && String(v).toLowerCase().includes(q));
}

function sortRows(rows) {
  const s = (it) => statOf(it) || {};
  const by = {
    calls: (a, b) => nOf(b) - nOf(a),
    cost: (a, b) => (s(b).usd || 0) - (s(a).usd || 0),
    last: (a, b) => String(s(b).last || '').localeCompare(String(s(a).last || '')),
    name: () => 0,
  }[ui.sort];
  return rows.sort((a, b) => by(a, b) || a.name.localeCompare(b.name));
}

function badgeOf(it) {
  // "shared through a link" needs no badge of its own: the link badge says it
  const ds = diagsOf(it).filter((d) => d.code !== 'skill-shared');
  const worst = ds.find((d) => d.level === 'err') || ds.find((d) => d.level === 'warn') || ds.find((d) => d.level === 'info');
  const link = it.real ? `<span class="mark link" data-tip="${esc(`${tr('b_link')} \u2192 ${it.real}`)}" aria-label="${esc(tr('b_link'))}">${svg('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>', 12)}</span>` : '';
  if (isOff(it)) return `<span class="badge">${esc(tr('off'))}</span>${link}`;
  // A coloured dot; the check's name and sentence are in the tooltip
  return (worst ? `<span class="dot ${worst.level}" data-tip="${esc(`${tr(`b_${worst.code}`)}: ${diagText(worst)}`)}" aria-label="${esc(tr(`b_${worst.code}`))}"></span>` : '') + link;
}
// Calls as a short bar, scaled to the most-called item in the list; the number is the tooltip
const callBar = (st, max) => (st ? `<span class="cbar" data-tip="${esc(`${tr('calls')} ${fmtN(st.n)}`)}"><i style="width:${max ? Math.max(st.n ? 4 : 0, (st.n / max) * 100) : 0}%"></i></span>` : '');

// The sentence a check shows in the detail view
const diagText = (d) => tr(`d_${d.code}`, { ...d.args, content: d.args?.content ? tr(d.args.content === 'same' ? 'contentSame' : 'contentDiffers') : '' });

// Tooltip of a group's "!": counts, then each kind of problem with the items it is on
function alertText(found) {
  const errs = found.filter((f) => f.d.level === 'err').length;
  const lines = [tr('errWarn', { e: errs, w: found.length - errs })];
  for (const code of [...new Set(found.map((f) => f.d.code))]) {
    const names = [...new Set(found.filter((f) => f.d.code === code).map((f) => f.it.invoke || f.it.name))];
    lines.push(`${tr(`b_${code}`)}: ${names.slice(0, 6).join(', ')}${names.length > 6 ? ` +${names.length - 6}` : ''}`);
  }
  return lines.join('\n');
}

// ---------- sidebar ----------
function renderSide() {
  if (ui.view === 'live') return renderLiveSide();
  if (ui.view === 'flows') return renderFlowsSide();
  if (ui.view === 'workflows') return renderWfSide();
  const side = $('#side');
  if (!inv) { side.innerHTML = `<div class="side-empty">${esc(tr('loading'))}</div>`; return; }
  const visible = inv.items.filter((it) => ui.showOff || !isOff(it));
  const kindCount = (k) => visible.filter((i) => k === 'all' || i.kind === k).length;
  const searching = !!ui.q.trim() || ui.kind !== 'all';
  const groups = groupsOf().map((g) => {
    const open = searching || !!ui.open[g.key];
    const rows = sortRows(g.items.filter((it) => it.kind !== 'hook' && matches(it)));
    const shown = searching || ui.more[g.key] ? rows : rows.slice(0, TOP);
    const hooks = g.items.filter((it) => it.kind === 'hook' && matches(it));
    const events = [...new Set(hooks.map((h) => h.event))].map((ev) => ({ ev, n: hooks.filter((h) => h.event === ev).length }));
    const total = g.items.filter((it) => it.kind !== 'hook').length;
    const found = g.items.flatMap((it) => diagsOf(it).filter((d) => d.level === 'err' || d.level === 'warn').map((d) => ({ d, it })));
    const alert = found.some((f) => f.d.level === 'err') ? 'err' : found.length ? 'warn' : '';
    const alertTip = alertText(found);
    const llmRows = llmRowsHtml(g, searching);
    if (searching && !rows.length && !events.length && !llmRows) return '';
    const max = Math.max(0, ...rows.map(nOf));
    const rowHtml = (it) => {
      const st = statOf(it);
      const n = nOf(it);
      return `<button class="row-btn${ui.sel === it.id ? ' on' : ''}${isOff(it) ? ' off' : ''}${st && !n ? ' idle' : ''}" type="button" data-sel="${it.id}">${kindIcon(it.kind)}<span class="nm" title="${esc(it.invoke || it.name)}">${esc(it.name)}</span>${badgeOf(it)}${st ? callBar({ n }, max) : ''}</button>`;
    };
    // The Agent Skills folder holds the skills of many services, each name starting with its owner's prefix
    const rowsHtml = g.key === 'agentskills' ? byPrefix(shown, (it) => it.name).map(([pre, l]) => (pre ? `<div class="sub mono">${esc(pre)}-</div>` : '') + l.map(rowHtml).join('')).join('') : shown.map(rowHtml).join('');
    return `<section class="grp-wrap" aria-label="${esc(g.label)}"><button class="grp" type="button" data-group="${esc(g.key)}" aria-expanded="${open}">${chev}<span class="grow">${esc(g.label)}</span><span class="n">${fmtN(total)}${events.length ? ` · hook ${fmtN(hooks.length)}` : ''}</span>${alert ? `<span class="badge ${alert}" data-tip="${esc(alertTip)}" aria-label="${esc(alertTip)}">!</span>` : ''}</button>
      ${open ? `<div class="grp-body">
        ${rowsHtml}
        ${!searching && rows.length > TOP ? `<button class="more" type="button" data-more="${esc(g.key)}">${esc(ui.more[g.key] ? tr('showTop', { n: TOP }) : tr('showRest', { n: rows.length - TOP }))}</button>` : ''}
        ${llmRows}
        ${overviewRows(g) ? `<div class="hook-sec"><div class="sub">${esc(tr('overview'))}</div>${overviewRows(g)}</div>` : ''}
        ${events.length ? `<div class="hook-sec"><div class="sub">${esc(tr('hookEvents'))}</div>${events.map(({ ev, n }) => `<button class="row-btn${ui.sel === `hook:${ev}` ? ' on' : ''}" type="button" data-sel="hook:${esc(ev)}">${kindIcon('hook')}<span class="nm">${esc(ev)}</span>${eventDot(hooks.filter((h) => h.event === ev))}<span class="c">${esc(tr('nHooks', { n }))}</span></button>`).join('')}</div>` : ''}
      </div>` : ''}</section>`;
  }).join('');
  // Redrawing replaces the list: keep where it was scrolled to
  const scrolled = side.querySelector?.('.side-list')?.scrollTop || 0;
  // Kind, sort and "show off" live in a pop-up; it stays open across redraws
  const fltOpen = side.querySelector?.('details.flt')?.open;
  const filtered = ui.kind !== 'all' || ui.showOff || ui.sort !== 'calls';
  side.innerHTML = `<div class="side-tools">
      <div class="search-row">
        <input type="search" id="q" placeholder="${esc(tr('search'))}" aria-label="${esc(tr('search'))}" value="${esc(ui.q)}">
        <details class="flt"${fltOpen ? ' open' : ''}><summary class="btn btn-sm${filtered ? ' on' : ''}">${esc(tr('filter'))}${ui.kind !== 'all' ? ` · ${esc(tr(`k_${ui.kind}`))}` : ''}</summary><div class="flt-pop">
          <div class="kinds" role="group" aria-label="${esc(tr('kind'))}">${['all', ...KINDS].map((k) => `<button type="button" class="kind-chip${ui.kind === k ? ' on' : ''}" data-kind="${k}" aria-pressed="${ui.kind === k}">${esc(k === 'all' ? tr('all') : tr(`k_${k}`))} ${fmtN(kindCount(k))}</button>`).join('')}</div>
          <div class="row">
            <label><input type="checkbox" id="showOff"${ui.showOff ? ' checked' : ''}>${esc(tr('showOff'))}</label>
            <span class="sort">${esc(tr('sort'))} ${pickOne('sort', opts(['calls', 'cost', 'last', 'name'], (v) => tr(`s_${v}`)), ui.sort, 'data-pick="sort"', tr('sort'))}</span>
          </div></div></details>
        <button class="icon-btn${ui.sel ? '' : ' on'}" type="button" data-act="showMap" data-tip="${esc(tr('skillMap'))}" aria-label="${esc(tr('skillMap'))}">${svg('<rect x="3" y="3" width="10" height="10" rx="1"/><rect x="15" y="3" width="6" height="6" rx="1"/><rect x="15" y="11" width="6" height="10" rx="1"/><rect x="3" y="15" width="10" height="6" rx="1"/>', 16)}</button>
      </div>
    </div>
    <nav class="side-list" aria-label="${esc(tr('inventory'))}">${groups || `<div class="side-empty">${esc(tr('noMatch'))}</div>`}</nav>`;
  const list = side.querySelector?.('.side-list');
  if (list) list.scrollTop = scrolled;
}

// The worst check of the hooks on one event, as a dot
function eventDot(hooks) {
  const ds = hooks.flatMap((h) => diagsOf(h).map((d) => ({ d, it: h })));
  const lvl = ds.some((x) => x.d.level === 'err') ? 'err' : ds.some((x) => x.d.level === 'warn') ? 'warn' : '';
  return lvl ? `<span class="dot ${lvl}" data-tip="${esc(ds.map((x) => `${tr(`b_${x.d.code}`)}: ${diagText(x.d)}`).join('\n'))}"></span>` : '';
}

// Pages about a whole group, under its items: what loads at startup
function overviewRows(g) {
  const row = (sel, icon, label) => `<button class="row-btn${ui.sel === sel ? ' on' : ''}" type="button" data-sel="${esc(sel)}">${icon}<span class="nm">${esc(label)}</span></button>`;
  const agents = g.items.filter((i) => i.kind === 'agent').length;
  return (['plugin', ...OTHER_SOURCES].includes(g.key) ? '' : row(`ctx:${g.key}`, kindIcon('doc', ''), tr('ctxTitle')))
    + (agents ? row(`agents:${g.key}`, kindIcon('agent', ''), tr('agentsTitle', { n: fmtN(agents) })) : '');
}
const PAGE_SEL = /^(hook|ctx|agents|llm):/;

// ---------- detail ----------
function renderDetail() {
  if (ui.view === 'live') return renderLive();
  if (ui.view === 'flows') return renderFlowDetail();
  if (ui.view === 'workflows') return renderWfEditor();
  const box = $('#detail');
  if (!inv) { box.innerHTML = ''; return; }
  if (ui.sel.startsWith('hook:')) return renderHookEvent(box, ui.sel.slice(5));
  if (ui.sel.startsWith('ctx:')) return renderContext(box, ui.sel.slice(4));
  if (ui.sel.startsWith('agents:')) return renderAgents(box, ui.sel.slice(7));
  if (ui.sel.startsWith('llm:')) return renderLlm(box, ui.sel.slice(4));
  const it = byId(ui.sel);
  if (!it) {
    box.innerHTML = mapHtml();
    if (ui.mapMode !== 'tiles') drawMap();
    return;
  }
  box.innerHTML = itemHtml(it, 'main');
  if (it.kind !== 'mcp' && !bodies.has(it.id)) loadBody(it.id);
}

// ---------- skill map: shown while nothing is picked ----------
// Split the list in two by weight, along the longer side, until each part is one item.
// Worked out in a 160 x 100 box and drawn in %, so it needs no measuring and follows the window.
const MAP_W = 160, MAP_H = 100, MAP_LBL = 7;
function layOut(items, x, y, w, h, out) {
  if (!items.length) return;
  if (items.length === 1) { out.push({ ...items[0], x, y, w, h }); return; }
  const total = items.reduce((a, i) => a + i.v, 0);
  let acc = items[0].v, k = 1;
  while (k < items.length - 1 && acc + items[k].v <= total / 2) acc += items[k++].v;
  const f = acc / total;
  if (w >= h) { layOut(items.slice(0, k), x, y, w * f, h, out); layOut(items.slice(k), x + w * f, y, w * (1 - f), h, out); }
  else { layOut(items.slice(0, k), x, y, w, h * f, out); layOut(items.slice(k), x, y + h * f, w, h * (1 - f), out); }
}
const pct = (v, of) => `${((v / of) * 100).toFixed(3)}%`;
const box4 = (r) => `left:${pct(r.x, MAP_W)};top:${pct(r.y, MAP_H)};width:${pct(r.w, MAP_W)};height:${pct(r.h, MAP_H)}`;
const mapSwitch = () => `<div class="seg" role="group">${['conn', 'tiles'].map((m) => `<button type="button" class="${ui.mapMode === m ? 'on' : ''}" data-mapmode="${m}" aria-pressed="${ui.mapMode === m}">${esc(tr(m === 'conn' ? 'mapConn' : 'mapTiles'))}</button>`).join('')}</div>`;
function mapHtml() { return ui.mapMode === 'tiles' ? tilesHtml() : connHtml(); }
function tilesHtml() {
  const used = (it) => ['skill', 'agent', 'command'].includes(it.kind) && matches(it);
  const groups = claudeGroups().map((g) => ({ g, items: g.items.filter(used).map((it) => ({ it, n: statOf(it)?.n || 0 })) })).filter((x) => x.items.length);
  const total = groups.reduce((a, x) => a + x.items.reduce((b, i) => b + i.n, 0), 0);
  // Unused items still get a small tile, so they can be seen (and picked)
  const floor = Math.max(1, total * 0.002);
  for (const x of groups) {
    for (const i of x.items) i.v = Math.max(i.n, floor);
    x.items.sort((a, b) => b.v - a.v);
    x.v = x.items.reduce((a, i) => a + i.v, 0);
  }
  groups.sort((a, b) => b.v - a.v);
  const placed = [];
  layOut(groups, 0, 0, MAP_W, MAP_H, placed);
  const srcOf = (g) => (g.key === 'user' ? 'user' : g.key === 'plugin' ? 'plugin' : 'project');
  let tiles = '';
  for (const G of placed) {
    tiles += `<div class="tm-lbl" style="${box4({ ...G, h: MAP_LBL })}">${esc(G.g.label)}</div>`;
    const cells = [];
    layOut(G.items, G.x, G.y + MAP_LBL, G.w, G.h - MAP_LBL, cells);
    for (const c of cells) {
      const ds = diagsOf(c.it).filter((d) => d.level === 'err' || d.level === 'warn');
      const lvl = ds.some((d) => d.level === 'err') ? 'err' : ds.length ? 'warn' : '';
      const name = c.it.invoke || c.it.name;
      tiles += `<button class="tile src-${srcOf(G.g)}${c.n ? '' : ' idle'}${isOff(c.it) ? ' off' : ''}" type="button" style="${box4(c)}" title="${esc(`${name} · ${tr('calls')} ${fmtN(c.n)}${ds.length ? `\n${ds.map(diagText).join('\n')}` : ''}`)}" data-sel="${c.it.id}">${lvl ? `<span class="dot ${lvl}"></span>` : ''}<span class="t-n">${esc(c.it.name)}</span><span class="t-c">${c.n ? fmtN(c.n) : ''}</span></button>`;
    }
  }
  const legend = [['user', tr('srcUser')], ['plugin', tr('gPlugins')], ['project', tr('gProjects')]].map(([k, l]) => `<span><i class="src-${k}"></i>${esc(l)}</span>`).join('')
    + `<span><i class="idle"></i>${esc(tr('unusedShort'))}</span><span><i class="dot err"></i>${esc(tr('checks'))}</span>`;
  return `<div class="map">
    <div class="map-head"><h1>${esc(tr('skillMap'))}</h1><span class="mark" data-tip="${esc(tr('mapHelp', { range: tr(`r_${ui.range}`) }))}">${INFO_ICON}</span><span class="grow"></span><div class="legend">${legend}</div>${mapSwitch()}</div>
    ${placed.length ? `<div class="tm">${tiles}</div>` : `<div class="empty-d">${esc(tr('noMatch'))}</div>`}
  </div>`;
}

// ---------- connection map: what calls what, left to right ----------
// Lanes of docs, commands, skills, agents and MCP servers; hooks in a band below, in event order.
// Solid lines are calls seen in the session history (width = count), dashed ones only mentions in a
// file. Nodes are laid out by CSS; the lines are drawn after, from where the nodes ended up.
const LANES = ['doc', 'command', 'skill', 'agent', 'mcp'];
const HOOK_ORDER = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Notification', 'SubagentStart', 'SubagentStop', 'TeammateIdle', 'Stop', 'StopFailure', 'PreCompact', 'PostCompact', 'SessionEnd'];
const srcKey = (it) => (it.source === 'user' ? 'user' : it.source === 'plugin' ? 'plugin' : 'project');
const callsOf = (it) => (it.kind === 'mcp' ? cmap?.mcp?.[it.id] || 0 : statOf(it)?.n || 0);
const worstOf = (it) => { const ds = diagsOf(it); return ds.some((d) => d.level === 'err') ? 'err' : ds.some((d) => d.level === 'warn') ? 'warn' : ''; };
let cm = null; // what the map drew: { edges, names, checks, live: Set('a>b'), liveNodes }; read when drawing lines
let cmHover = '';
let cmAnimated = false; // lines draw themselves in once, not on every refresh
let cmSize = '';

function connHtml() {
  const groups = claudeGroups();
  const pool = groups.flatMap((g) => g.items).filter((it) => !ui.mapOff.has(srcKey(it)) && matches(it));
  const lane = (k) => pool.filter((it) => it.kind === k && (!ui.mapIdle || k === 'doc' || callsOf(it) > 0));
  const max = Math.max(1, ...pool.filter((it) => it.kind !== 'doc').map(callsOf));
  const names = new Map();
  const also = new Map(); // MCP server id -> the other places a server of its name is set up
  const edges = [];
  let order = 0;

  const node = (it, sub = false) => {
    const n = callsOf(it);
    const used = it.kind === 'doc' || n > 0;
    const h = sub ? 28 : it.kind === 'doc' ? 32 : Math.round(32 + 20 * Math.sqrt(n / max));
    const name = it.kind === 'doc' ? (sub ? it.name : `${it.ownerLabel}/${it.name}`) : it.kind === 'command' ? `/${it.invoke || it.name}` : it.invoke || it.name;
    names.set(it.id, name);
    const lvl = worstOf(it);
    const tip = [name, `${tr(`k_${it.kind}`)} · ${it.source === 'user' ? tr('srcUser') : it.ownerLabel}`, it.kind === 'doc' ? '' : `${tr('calls')} ${fmtN(n)}`, also.has(it.id) ? tr('mcpAlso', { places: also.get(it.id).join(', ') }) : '', ...diagsOf(it).filter((d) => d.level !== 'info').map(diagText)].filter(Boolean).join('\n');
    return `<button class="cn c-${srcKey(it)}${sub ? ' sub' : ''}${h > 44 ? ' big' : ''}${used ? '' : ' idle'}${isOff(it) ? ' off' : ''}${ui.peek?.id === it.id ? ' on' : ''}" type="button" data-goto="${it.id}" data-cn="${it.id}" title="${esc(tip)}" style="--h:${h}px;--d:${cmAnimated ? 0 : Math.min(order++ * 0.02, 0.6).toFixed(2)}s;--u:${it.kind === 'doc' ? 0 : Math.round((100 * n) / max)}%"><span class="cn-n">${esc(name)}</span>${also.has(it.id) ? `<span class="cn-x">\u00d7${also.get(it.id).length + 1}</span>` : ''}<span class="cn-c">${it.kind === 'doc' || !n ? '' : fmtN(n)}</span>${lvl ? `<span class="dot ${lvl}"></span>` : ''}<span class="cn-bar"></span></button>`;
  };

  // Docs as a tree: each with the docs it @imports under it, and imports whose file is missing
  const docs = lane('doc');
  const docIds = new Set(docs.map((d) => d.id));
  const imported = new Set(docs.flatMap((d) => (inv.refs?.[d.id] || []).filter((x) => docIds.has(x))));
  const placed = new Set();
  let docHtml = '';
  const walk = (d, sub) => {
    if (placed.has(d.id)) return;
    placed.add(d.id);
    docHtml += node(d, sub);
    for (const c of inv.refs?.[d.id] || []) if (docIds.has(c)) walk(byId(c), true);
    diagsOf(d).filter((x) => x.code === 'import-broken').forEach((x, i) => {
      const id = `broken:${d.id}:${i}`;
      const name = String(x.args?.path || '').split(/[\\/]/).pop();
      names.set(id, name);
      edges.push({ from: d.id, to: id, n: 0, kind: 'bad' });
      docHtml += `<span class="cn sub broken" data-cn="${id}" title="${esc(diagText(x))}"><span class="cn-n">${esc(name)}</span><span class="dot err"></span></span>`;
    });
  };
  docs.filter((d) => !imported.has(d.id)).forEach((d) => walk(d, false));
  docs.forEach((d) => walk(d, false)); // docs that import each other

  const cols = LANES.map((k, li) => {
    let html;
    let list = [];
    if (k === 'doc') html = docHtml;
    else {
      list = lane(k);
      // Tool names carry only a server's name, so servers of one name are one node: the one the
      // calls are counted for (yours, then a project's, then a plugin's), naming the other places
      if (k === 'mcp') {
        const rank = { user: 0, project: 1, plugin: 2 };
        const byName = new Map();
        for (const it of [...list].sort((a, b) => rank[a.source] - rank[b.source])) byName.set(it.name, [...(byName.get(it.name) || []), it]);
        list = [...byName.values()].map((same) => { if (same.length > 1) also.set(same[0].id, same.slice(1).map((x) => (x.source === 'user' ? tr('srcUser') : x.ownerLabel))); return same[0]; });
      }
      list.sort((a, b) => callsOf(b) - callsOf(a) || (a.invoke || a.name).localeCompare(b.invoke || b.name));
      html = list.map((it) => node(it)).join('');
    }
    const count = k === 'doc' ? docs.length : list.length;
    const sum = list.reduce((a, it) => a + callsOf(it), 0);
    return `<section class="cm-lane" data-lane="${li}"><div class="cm-lh">${kindIcon(k, '')}<span>${esc(tr(`k_${k}`))}</span><span class="n">${fmtN(count)}${k === 'doc' ? '' : ` · ${esc(tr('calls'))} ${fmtN(sum)}`}</span></div><div class="cm-col">${html || '<span class="muted small">—</span>'}</div></section>`;
  }).join('');

  // Lines: calls seen first, then mentions of a pair never seen called
  const shown = new Set(names.keys());
  const seen = new Set();
  for (const e of cmap?.edges || []) {
    if (!shown.has(e.from) || !shown.has(e.to)) continue;
    edges.push({ ...e, kind: 'obs' });
    seen.add(`${e.from}>${e.to}`);
  }
  for (const [from, tos] of Object.entries(inv.refs || {})) {
    for (const to of tos) {
      if (!shown.has(from) || !shown.has(to) || seen.has(`${from}>${to}`)) continue;
      edges.push({ from, to, n: 0, kind: byId(from)?.kind === 'doc' && byId(to)?.kind === 'doc' ? 'imp' : 'ref' });
    }
  }

  // What runs now: the calls of sessions that are working, in order
  const liveSet = new Set();
  const liveNodes = new Set();
  for (const s of (live || []).filter((x) => x.state === 'active')) {
    const ids = s.calls.map((c) => c.id).filter(Boolean);
    ids.forEach((id, i) => { liveNodes.add(id); if (i) liveSet.add(`${ids[i - 1]}>${id}`); });
  }
  const checks = new Set(pool.filter((it) => { const w = worstOf(it); return w === 'err' || w === 'warn'; }).map((it) => it.id));
  cm = { edges, names, checks, live: liveSet, liveNodes };

  // Hooks, one block per event in the order they fire
  const hooks = pool.filter((i) => i.kind === 'hook');
  const rank = (ev) => { const i = HOOK_ORDER.indexOf(ev); return i < 0 ? 99 : i; };
  const events = [...new Set(hooks.map((h) => h.event))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const band = events.length ? `<div class="cm-hooks"><div class="cm-lh">${kindIcon('hook', '')}<span>${esc(tr('hookEvents'))}</span><span class="n">${fmtN(hooks.length)} · ${esc(tr('hooksInOrder'))}</span></div>
    <div class="cm-pipe">${events.map((ev) => {
      const hs = hooks.filter((h) => h.event === ev);
      const r = hs.reduce((a, h) => { const x = usage?.hooks?.[h.id]; if (x) { a.n += x.n; a.block += x.block; a.err += x.err + x.cancel; } return a; }, { n: 0, block: 0, err: 0 });
      return `<button class="cm-ev" type="button" data-sel="hook:${esc(ev)}" style="--d:${cmAnimated ? 0 : 0.5}s"><span class="ev-n">${esc(ev)}</span><span class="ev-h">${hs.map((h) => `<i class="c-${srcKey(h)}"></i>`).join('')}</span>
        <span class="ev-s"><span>${esc(tr('hookRuns'))} ${fmtN(r.n)}</span>${r.block ? `<span class="b-warn">${esc(tr('hookBlock', { n: fmtN(r.block) }))}</span>` : ''}${r.err ? `<span class="b-err">${esc(tr('hookErr', { n: fmtN(r.err) }))}</span>` : ''}</span>${eventDot(hs)}</button>`;
    }).join('')}</div></div>` : '';

  const line = (attrs) => `<svg width="28" height="8" aria-hidden="true"><path d="M1 4h26" ${attrs}/></svg>`;
  const legend = [['user', tr('srcUser')], ['plugin', tr('gPlugins')], ['project', tr('gProjects')]].map(([k, l]) => { const on = !ui.mapOff.has(k); return `<button class="lg-btn lg-src${on ? '' : ' off'}" type="button" data-act="mapSrc" data-src="${k}" aria-pressed="${on}"><i class="c-${k}"></i>${esc(l)}</button>`; }).join('')
    + `<span>${line('class="lg-obs"')}${esc(tr('lgCalls'))}</span><button class="lg-btn${ui.mapRefs ? ' on' : ''}" type="button" data-act="mapRefs" aria-pressed="${ui.mapRefs}" title="${esc(tr('lgMentionTip'))}">${line('class="lg-ref"')}${esc(tr('lgMention'))}</button><span>${line('class="lg-bad"')}${esc(tr('lgBroken'))}</span><span>${line('class="lg-live"')}${esc(tr('lgLive'))}</span>`;
  const empty = !pool.some((it) => LANES.includes(it.kind) || it.kind === 'hook');
  return `<div class="map cm-map">
    <div class="map-head"><h1>${esc(tr('connMap'))}</h1><span class="mark" data-tip="${esc(tr('connHelp', { range: tr(`r_${ui.range}`) }))}">${INFO_ICON}</span>
      <span class="grow"></span>
      <button class="tgl${ui.mapChecks ? ' on' : ''}" type="button" data-act="mapChecks" aria-pressed="${ui.mapChecks}"><span class="dot err"></span>${esc(tr('mapChecks'))}</button>
      <button class="tgl${ui.mapIdle ? ' on' : ''}" type="button" data-act="mapIdle" aria-pressed="${ui.mapIdle}">${esc(tr('mapHideUnused'))}</button>${mapSwitch()}</div>
    <div class="legend cm-legend">${legend}</div>
    ${empty ? `<div class="empty-d">${esc(tr('noMatch'))}</div>` : `<div class="cm-scroll"><div class="cm" id="cm"><svg class="cm-svg" aria-hidden="true"></svg><div class="cm-lanes">${cols}</div>${band}<div class="cm-tip" hidden></div></div></div>`}
  </div>`;
}

// The nodes and lines to bring forward: the one hovered or open in the side panel and its
// neighbours, or every item with a check when "checks only" is on
function cmFocus() {
  if (!cm) return null;
  if (ui.mapChecks) return { nodes: cm.checks, edge: (e) => cm.checks.has(e.from) || cm.checks.has(e.to) };
  const key = cmHover || (ui.peek && cm.names.has(ui.peek.id) ? ui.peek.id : '');
  if (!key) return null;
  const nodes = new Set([key]);
  for (const e of cm.edges) { if (e.from === key) nodes.add(e.to); if (e.to === key) nodes.add(e.from); }
  return { nodes, edge: (e) => e.from === key || e.to === key };
}
function applyFocus() {
  const box = $('#cm');
  if (!box?.querySelectorAll || !cm) return;
  const f = cmFocus();
  for (const el of box.querySelectorAll('[data-cn]')) {
    el.classList.toggle('dim', !!f && !f.nodes.has(el.dataset.cn));
    el.classList.toggle('now', cm.liveNodes.has(el.dataset.cn));
  }
  for (const p of box.querySelectorAll('.cm-svg [data-e]')) {
    const e = cm.edges[Number(p.dataset.e)];
    const hot = !!f && f.edge(e);
    p.classList.toggle('hot', hot);
    p.classList.toggle('dim', !!f && !hot);
    // Mentions are many (a CLAUDE.md names dozens of skills): only those of the node in focus, unless asked
    p.classList.toggle('hide', e.kind === 'ref' && !ui.mapRefs && !hot);
  }
}

const cmObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { const b = $('#cm'); if (b && `${b.scrollWidth}x${b.scrollHeight}` !== cmSize) drawMap(); }) : null;
function drawMap() {
  const box = $('#cm');
  if (!box?.querySelector || !cm) return; // not laid out (no page)
  const svgEl = box.querySelector('.cm-svg');
  const base = box.getBoundingClientRect();
  cmSize = `${box.scrollWidth}x${box.scrollHeight}`;
  svgEl.setAttribute('width', box.scrollWidth);
  svgEl.setAttribute('height', box.scrollHeight);
  const at = new Map();
  for (const el of box.querySelectorAll('[data-cn]')) {
    const r = el.getBoundingClientRect();
    at.set(el.dataset.cn, { l: r.left - base.left, r: r.right - base.left, y: r.top - base.top + r.height / 2, lane: Number(el.closest('[data-lane]').dataset.lane) });
  }
  const maxE = Math.max(1, ...cm.edges.map((e) => e.n));
  const draw = !cmAnimated && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  let out = '';
  cm.edges.forEach((e, i) => {
    const a = at.get(e.from);
    const b = at.get(e.to);
    if (!a || !b) return;
    let d;
    if (a.lane === 0 && b.lane === 0) d = `M${a.l + 8} ${a.y + 10} V${b.y - 6} Q${a.l + 8} ${b.y} ${a.l + 14} ${b.y} H${b.l}`; // a doc and what it imports
    else if (a.lane === b.lane) { const bow = Math.min(40, 16 + Math.abs(b.y - a.y) * 0.05); /* stays in the gap before the next lane */ d = `M${a.r} ${a.y} C${a.r + bow} ${a.y} ${b.r + bow} ${b.y} ${b.r} ${b.y}`; }
    else if (a.lane < b.lane) { const c = (b.l - a.r) / 2; d = `M${a.r} ${a.y} C${a.r + c} ${a.y} ${b.l - c} ${b.y} ${b.l} ${b.y}`; }
    else { const c = (a.l - b.r) / 2; d = `M${a.l} ${a.y} C${a.l - c} ${a.y} ${b.r + c} ${b.y} ${b.r} ${b.y}`; }
    const w = e.kind === 'obs' ? (1.5 + 6.5 * Math.sqrt(e.n / maxE)).toFixed(1) : 1.5;
    const solid = e.kind === 'obs' || e.kind === 'imp';
    const from = byId(e.from);
    out += `<path class="e e-${e.kind} c-${from ? srcKey(from) : 'user'}${draw && solid ? ' draw' : ''}" data-e="${i}" d="${d}" stroke-width="${w}"${draw && solid ? ' pathLength="1"' : ''}/>`;
    if (cm.live.has(`${e.from}>${e.to}`)) out += `<path class="e-flow" data-e="${i}" d="${d}"/>`;
    out += `<path class="e-hit" data-e="${i}" d="${d}"/>`;
  });
  svgEl.innerHTML = out;
  cmAnimated = true;
  applyFocus();
  if (cmObserver && cmObserver.box !== box) { cmObserver.disconnect(); cmObserver.observe(box); cmObserver.box = box; }
}

function edgeText(e) {
  const p = { from: cm.names.get(e.from) || '', to: cm.names.get(e.to) || '', n: fmtN(e.n) };
  return tr(e.kind === 'obs' ? 'eCalls' : e.kind === 'ref' ? 'eMention' : e.kind === 'imp' ? 'eImport' : 'eBroken', p);
}
document.addEventListener('mouseover', (e) => {
  if (!cm || !e.target.closest?.('#cm')) { if (cmHover) { cmHover = ''; applyFocus(); } return; }
  const id = e.target.closest('[data-cn]')?.dataset.cn || '';
  if (id !== cmHover) { cmHover = id; applyFocus(); }
});
document.addEventListener('mousemove', (e) => {
  const box = e.target.closest?.('#cm');
  const tip = box?.querySelector('.cm-tip');
  const hit = e.target.closest?.('.e-hit');
  if (!tip) return;
  if (!hit || !cm) { tip.hidden = true; return; }
  const r = box.getBoundingClientRect();
  tip.textContent = edgeText(cm.edges[Number(hit.dataset.e)]);
  tip.hidden = false;
  tip.style.left = `${e.clientX - r.left + 12}px`;
  tip.style.top = `${e.clientY - r.top + 14}px`;
});

// One item on one page: header, checks, usage, links, then folded details.
// where is 'main' (the detail pane) or 'peek' (the side panel, which has no switch-off buttons:
// those need the item open in the list).
const INFO_ICON = svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>');
const COPY_ICON = svg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>', 16);
function fold(key, title, body) {
  return `<details class="fold" data-fold="${key}"${ui.folds.has(key) ? ' open' : ''}><summary>${esc(title)}</summary><div class="fold-body">${body}</div></details>`;
}
function itemHtml(it, where) {
  const src = it.source === 'user' ? tr('srcUser') : it.source === 'plugin' ? tr('srcPlugin', { name: it.ownerLabel }) : agentOwn(it) ? tr(`ag_${it.source}`) : tr('srcProject', { name: it.ownerLabel });
  const links = [it.real ? `→ ${it.real}` : '', it.alsoIn?.length ? tr('alsoIn', { names: it.alsoIn.join(', ') }) : ''].filter(Boolean).join('\n');
  let head = `<div class="d-head">
      <div class="d-title">
        <div class="line"><h1>${esc(it.invoke && it.invoke !== it.name ? it.invoke : it.name)}</h1><span class="tag">${esc(tr(`k_${it.kind}`))}</span><span class="tag">${esc(src)}</span>${isOff(it) ? `<span class="tag">${esc(tr('off'))}</span>` : ''}${it.source === 'plugin' && inv.plugins.find((p) => p.key === it.owner)?.blocklisted ? `<span class="tag">${esc(tr('blocklisted'))}</span>` : ''}${links ? `<span class="badge link" data-tip="${esc(links)}">${esc(tr('b_link'))}</span>` : ''}
          <button class="icon-btn" type="button" data-copy="${esc(it.path)}" data-tip="${esc(`${tr('copyPath')}\n${it.path}`)}" aria-label="${esc(tr('copyPath'))}">${COPY_ICON}</button></div>
        ${it.description ? `<p class="desc" title="${esc(it.description)}">${esc(it.description)}</p>` : ''}
      </div>
      ${where === 'main' ? `<div class="d-act">${actionHtml(it)}</div>` : ''}
    </div>
    ${diagsOf(it).map((d) => `<div class="notice ${d.level}"><span class="dot ${d.level}"></span><span>${esc(diagText(d))}</span></div>`).join('')}`;
  if (it.kind === 'mcp') return head + mcpHtml(it);
  if (it.kind === 'agent') head += agentMetaHtml(it);
  const usageKind = it.kind !== 'doc';
  const bs = llmOf(it);
  return head
    + (usageKind ? usageHtml(it) : '')
    + (bs ? `<section class="llm-sec"><h2 class="sec-h">${esc(tr('llmTitle'))} <span class="tag">${esc(tr(`r_${ui.range}`))}</span></h2>${llmNotice(bs.b)}${llmSkillHtml(bs.x)}</section>` : '')
    + `<div class="cols">${relHtml(it)}${usageKind ? projHtml(it) : ''}</div>`
    + (usageKind ? fold('runTok', tr('byRun'), runTokHtml(it)) : '')
    + (usageKind ? fold('models', tr('byModel'), modelsHtml(it)) : '')
    + fold('content', tr('t_content'), contentHtml(it));
}

// ---------- dropdown (copied from docket-gits' multiSelect, in a pick-one form) ----------
// <details class="ms">: a summary showing the value, and a list with a search box when it is long.
// Picking an item closes it and hands { dataset, value } to onPick, as a <select> change would.
// The open state and the search text survive redraws. key: unique per dropdown; attrs: data-* to carry.
const msQuery = {};
const cssEsc = (s) => (globalThis.CSS?.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));
function pickOne(key, items, value, attrs = '', label = '', disabled = false) {
  const cur = items.find((i) => i.value === value) || items[0] || { value: '', text: '' };
  if (disabled) return `<span class="ms-static" ${attrs}>${esc(cur.text)}</span>`;
  const open = document.querySelector?.(`details.ms[data-ms="${cssEsc(key)}"]`)?.open;
  const q = (msQuery[key] || '').toLowerCase();
  return `<details class="ms" data-ms="${esc(key)}" ${attrs}${open ? ' open' : ''}><summary aria-label="${esc(label)}" title="${esc(cur.text)}">${esc(cur.text)}</summary><div class="ms-pop">
    ${items.length > 8 ? `<input type="search" data-ms-q placeholder="${esc(tr('search'))}" aria-label="${esc(tr('search'))}" value="${esc(msQuery[key] || '')}">` : ''}
    <div class="ms-list" role="listbox" aria-label="${esc(label)}">${items.map((i) => `<button type="button" role="option" aria-selected="${i.value === cur.value}" class="${i.value === cur.value ? 'on' : ''}" data-ms-pick="${esc(i.value)}" data-ms-text="${esc(i.text.toLowerCase())}"${i.text.toLowerCase().includes(q) ? '' : ' hidden'}><span class="mk" aria-hidden="true">${i.value === cur.value ? '\u2713' : ''}</span>${esc(i.text)}</button>`).join('')}</div></div></details>`;
}
const opts = (values, text = (v) => v) => values.map((v) => ({ value: v, text: text(v) }));

// ---------- side panel: an item's detail next to the current screen ----------
function openPeek(id) {
  ui.peek = { id };
  renderPeek();
  if (ui.view === 'flows' || (ui.view === 'list' && !ui.sel)) renderDetail(); // mark the chosen step or node
}
function closePeek() {
  ui.peek = null;
  renderPeek();
  if (ui.view === 'flows' || (ui.view === 'list' && !ui.sel)) renderDetail();
}
function renderPeek() {
  const box = $('#peek');
  const it = ui.peek && byId(ui.peek.id);
  if (!it) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = `<div class="peek-bar">
      <button class="btn btn-sm" type="button" data-act="peekToList">${esc(tr('openInList'))}</button><span class="grow"></span>
      <button class="icon-btn" type="button" data-act="closePeek" aria-label="${esc(tr('close'))}" title="${esc(tr('close'))}">${closeIcon}</button></div>
    <div class="peek-body">${itemHtml(it, 'peek')}</div>`;
  if (it.kind !== 'mcp' && !bodies.has(it.id)) loadBody(it.id);
}

function contentHtml(it) {
  const body = bodies.get(it.id);
  return `<div class="file"><div class="file-head"><span class="mono">${esc(it.path.split(/[\\/]/).pop())}</span><span class="grow"></span><span>${esc(tr('readOnly'))}</span>
      <button class="btn btn-sm" type="button" data-copy="${esc(it.path)}">${esc(tr('copyPath'))}</button></div>
    <pre>${body == null ? esc(tr('loading')) : esc(body)}</pre></div>`;
}

async function loadBody(id) {
  const r = await api(`/api/items/${encodeURIComponent(id)}`);
  bodies.set(id, r.ok ? r.data.body : '');
  if (ui.view === 'list' && ui.sel === id) renderDetail();
  if (ui.peek?.id === id) renderPeek();
}

function mcpHtml(it) {
  const m = it.mcp || {};
  const kv = (k, v) => (v ? `<div class="kv"><span>${esc(k)}</span><code>${esc(v)}</code></div>` : '');
  return `<div class="hook" style="grid-template-columns: minmax(0, 1fr)">
    ${kv(tr('transport'), m.transport)}${kv(tr('command'), m.command)}${kv('URL', m.url)}
    ${kv('env', m.envKeys?.length ? m.envKeys.join(', ') + '  (' + tr('valuesHidden') + ')' : '')}
    ${kv('headers', m.headerKeys?.length ? m.headerKeys.join(', ') + '  (' + tr('valuesHidden') + ')' : '')}
  </div>`;
}

// How a hook's runs ended in the chosen period, from the session history
function hookRunsText(h) {
  const r = usage?.hooks?.[h.id];
  if (!r) return tr('hookNoRuns', { range: tr(`r_${ui.range}`) });
  return [tr('hookRunsN', { n: fmtN(r.n), range: tr(`r_${ui.range}`) }), r.err && tr('hookErr', { n: fmtN(r.err) }), r.block && tr('hookBlock', { n: fmtN(r.block) }), r.cancel && tr('hookCancel', { n: fmtN(r.cancel) }), tr('hookAvg', { ms: fmtN(Math.round(r.ms / r.n)) })].filter(Boolean).join(' \u00b7 ');
}

// Every hook of one event, listed by source: yours, plugins, projects (matching hooks run in parallel).
function renderHookEvent(box, ev) {
  const order = { user: 0, plugin: 1, project: 2 };
  const hooks = inv.items.filter((i) => i.kind === 'hook' && i.event === ev).sort((a, b) => order[a.source] - order[b.source]);
  const where = (h) => (h.source === 'user' ? tr('srcUser') : h.source === 'plugin' ? tr('srcPlugin', { name: h.ownerLabel }) : tr('srcProject', { name: h.ownerLabel }));
  box.innerHTML = `<div class="d-head"><div class="d-title">
      <div class="line"><h1>${esc(ev)}</h1><span class="tag">${esc(tr('hookEvent'))}</span></div>
      <p>${esc(tr('hookEventHelp', { n: hooks.length }))}</p></div></div>
    <div class="hooks">${hooks.map((h, i) => `<div class="hook">
      <span class="no">${i + 1}</span>
      <div class="kv"><span>${esc(tr('where'))}</span><code>${esc(where(h))}${isOff(h) ? ` · ${esc(tr('off'))}` : ''}  ${esc(h.path)}</code></div>
      <div class="kv"><span>matcher</span><code>${esc(h.matcher || tr('any'))}</code></div>
      <div class="kv"><span>${esc(h.hookType)}</span><code>${esc(h.command || '—')}</code></div>
      <div class="kv"><span>${esc(tr('hookRuns'))}</span><code>${esc(hookRunsText(h))}</code></div>
      ${diagsOf(h).map((d) => `<div class="notice ${d.level}"><span class="dot ${d.level}"></span><span>${esc(diagText(d))}</span></div>`).join('')}
    </div>`).join('')}</div>`;
}

// ---------- startup context: what loads before the first prompt ----------
const ctxData = new Map(); // group key -> the server's answer; null while asking
async function loadContext(key) {
  ctxData.set(key, null);
  const r = await api(`/api/context?owner=${encodeURIComponent(key === 'user' ? 'user' : key.slice(2))}`);
  ctxData.set(key, r.ok ? r.data : { error: r.data?.error || r.status });
  if (ui.view === 'list' && ui.sel === `ctx:${key}`) renderDetail();
}
function renderContext(box, key) {
  const g = groupsOf().find((x) => x.key === key);
  const c = ctxData.get(key);
  if (c === undefined) loadContext(key);
  const head = `<div class="d-head"><div class="d-title"><div class="line"><h1>${esc(tr('ctxTitle'))}</h1><span class="tag">${esc(g ? g.label : key)}</span><span class="mark" data-tip="${esc(tr('ctxHelp'))}">${INFO_ICON}</span></div></div></div>`;
  if (!c || c.error) { box.innerHTML = `${head}<div class="empty-d">${esc(c?.error ? tr('errGeneric', { message: c.error }) : tr('loading'))}</div>`; return; }
  const rows = [];
  const walk = (t, depth) => { rows.push({ name: t.path, tok: t.tok, depth }); t.imports.forEach((i) => walk(i, depth + 1)); };
  c.docs.forEach((t) => walk(t, 0));
  rows.push({ name: tr('ctxSkills', { n: fmtN(c.skills.n) }), tok: c.skills.tok, depth: 0 }, { name: tr('ctxAgents', { n: fmtN(c.agents.n) }), tok: c.agents.tok, depth: 0 });
  const max = Math.max(1, ...rows.map((r) => r.tok));
  const m = c.measured;
  box.innerHTML = `${head}<div class="usage-row">${bigN(`~${fmtTok(c.total)}`, tr('ctxEst'), tr('ctxEstTip'))}${bigN(m ? fmtTok(m.median) : '\u2014', tr('ctxMeasured'), m ? tr('ctxMeasuredTip', { n: m.n }) : tr('ctxNoSessions'))}${bigN(fmtN(c.mcp.n), tr('ctxMcp'), tr('ctxMcpTip'))}</div>
    <section class="panel ctx"><h3>${esc(tr('ctxParts'))}</h3>${rows.map((r) => `<div class="hbar"><span class="nm mono" style="padding-left:${r.depth * 14}px" title="${esc(r.name)}">${r.depth ? '\u21b3 ' : ''}${esc(r.name)}</span><span class="track"><i style="width:${(r.tok / max) * 100}%"></i></span><span class="c">${fmtTok(r.tok)}</span></div>`).join('')}</section>`;
}

// ---------- agents: model and tools side by side ----------
const toolsText = (it) => (it.tools === null ? tr('allTools') : it.tools.length ? it.tools.join(', ') : tr('noTools'));
function agentMetaHtml(it) {
  const kv = (k, v) => `<div class="kv"><span>${esc(k)}</span><code>${esc(v)}</code></div>`;
  return `<div class="hook" style="grid-template-columns: minmax(0, 1fr)">${kv('model', it.model || 'inherit')}${kv('tools', toolsText(it))}${it.disallowed?.length ? kv('disallowedTools', it.disallowed.join(', ')) : ''}</div>`;
}
function renderAgents(box, key) {
  const g = groupsOf().find((x) => x.key === key);
  const agents = sortRows((g?.items || []).filter((i) => i.kind === 'agent'));
  box.innerHTML = `<div class="d-head"><div class="d-title"><div class="line"><h1>${esc(tr('agentsTitle', { n: fmtN(agents.length) }))}</h1><span class="tag">${esc(g ? g.label : key)}</span><span class="mark" data-tip="${esc(tr('agentsHelp'))}">${INFO_ICON}</span></div></div></div>
    <div class="tbl-wrap"><table class="tbl agents"><thead><tr><th>${esc(tr('k_agent'))}</th><th>model</th><th>tools</th><th>${esc(tr('calls'))}</th></tr></thead><tbody>
    ${agents.map((it) => `<tr><td><button class="link-btn" type="button" data-sel="${it.id}">${esc(it.invoke || it.name)}</button>${isOff(it) ? ` <span class="badge">${esc(tr('off'))}</span>` : ''}</td><td class="mono">${esc(it.model || 'inherit')}</td><td class="mono${it.tools === null ? ' muted' : ''}">${esc(toolsText(it))}${it.disallowed?.length ? `<div class="muted">\u2212 ${esc(it.disallowed.join(', '))}</div>` : ''}</td><td>${fmtN(statOf(it)?.n || 0)}</td></tr>`).join('')}
    </tbody></table></div>`;
}

// ---------- LLM call records a project declares (call-records.json), per skill ----------
// Names grouped by the prefix before their first hyphen, when two or more share it; the rest last
function byPrefix(list, nameOf) {
  const pre = (x) => { const n = nameOf(x) || ''; const i = n.indexOf('-'); return i > 0 ? n.slice(0, i) : ''; };
  const count = {};
  for (const x of list) count[pre(x)] = (count[pre(x)] || 0) + 1;
  const groups = new Map();
  for (const x of list) {
    const k = count[pre(x)] > 1 ? pre(x) : '';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  return [...groups].sort((a, b) => (a[0] ? 0 : 1) - (b[0] ? 0 : 1));
}
// Added projects that declare LLM call records, each with its calls per skill
const llmSrc = (dir) => usage?.calls?.find((b) => b.dir === dir) || null;
const llmOf = (it) => {
  if (it.kind !== 'skill') return null;
  for (const b of usage?.calls || []) { const x = b.skills.find((y) => y.itemId === it.id); if (x) return { b, x }; }
  return null;
};
// Calls in the list: Claude Code's, OpenCode's and Hermes', and the declared LLM calls of a skill they link
const nOf = (it) => (statOf(it)?.n || 0) + (usage?.calls || []).reduce((a, b) => a + (b.skills.find((y) => y.itemId === it.id)?.calls || 0), 0);
const share = (n, of) => (of ? `${(Math.round((n / of) * 1000) / 10).toLocaleString(lang)}%` : '\u2014');
const fmtMs = (ms) => (ms == null ? '\u2014' : ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : fmtDur(ms));
// Pages: llm:<folder>| for every skill, llm:<folder>|@<name> for one (a path never holds |)
const llmSel = (dir, name) => `llm:${dir}|${name == null ? '' : `@${name}`}`;
const skillLabel = (name) => name || tr('llmNoSkill');

// Inside the group of a project that declares call records: its skills by calls, and the table
function llmRowsHtml(g, searching) {
  if (!g.key.startsWith('p:')) return '';
  const b = llmSrc(g.key.slice(2));
  if (!b) return '';
  const q = ui.q.trim().toLowerCase();
  const skills = b.skills.filter((x) => !q || x.name.toLowerCase().includes(q));
  if (searching && (!skills.length || (ui.kind !== 'all' && ui.kind !== 'skill'))) return '';
  const key = `llm:${b.dir}`;
  const shown = searching || ui.more[key] ? skills : skills.slice(0, TOP);
  const max = Math.max(0, ...skills.map((x) => x.calls));
  const row = (x) => `<button class="row-btn${ui.sel === llmSel(b.dir, x.name) ? ' on' : ''}" type="button" data-sel="${esc(llmSel(b.dir, x.name))}">${kindIcon('skill', '')}<span class="nm${x.name ? '' : ' muted'}" title="${esc(skillLabel(x.name))}">${esc(skillLabel(x.name))}</span>${x.failed ? `<span class="dot warn" data-tip="${esc(`${tr('llmFailed')} ${share(x.failed, x.calls)}`)}"></span>` : ''}${callBar({ n: x.calls }, max)}</button>`;
  return `<div class="hook-sec"><div class="sub">${esc(tr('llmSection', { n: fmtN(b.total.calls) }))}${llmWhy(b) ? ` <span class="dot info" data-tip="${esc(llmWhy(b))}" aria-label="${esc(llmWhy(b))}"></span>` : ''}</div>
      ${byPrefix(shown, (x) => x.name).map(([pre, l]) => (pre ? `<div class="sub mono">${esc(pre)}-</div>` : '') + l.map(row).join('')).join('')}
      ${!searching && skills.length > TOP ? `<button class="more" type="button" data-more="${esc(key)}">${esc(ui.more[key] ? tr('showTop', { n: TOP }) : tr('showRest', { n: skills.length - TOP }))}</button>` : ''}
      <button class="row-btn${ui.sel === llmSel(b.dir) ? ' on' : ''}" type="button" data-sel="${esc(llmSel(b.dir))}">${kindIcon('doc', '')}<span class="nm">${esc(tr('llmBySkill'))}</span></button></div>`;
}

// A quiet line when the records can't be read, and one when they are in a newer format
const llmWhy = (b) => ({ unsupported: tr('llmUnsupported', { format: b.format || '?', version: b.version || '?' }), invalid: tr('llmInvalid'), outside: tr('llmOutside'), nofiles: tr('llmNoFiles'), unreadable: tr('llmUnreadable'), none: tr('llmNone') })[b.error] || '';
function llmNotice(b) {
  const why = llmWhy(b);
  return (why ? `<div class="notice"><span>${esc(why)}</span></div>` : '')
    + (b.reading ? `<div class="notice"><span>${esc(tr('llmReading'))}</span></div>` : '');
}

function llmNumbers(x) {
  const big = (v, label, tip) => `<div class="big-n"${tip ? ` data-tip="${esc(tip)}"` : ''}><strong>${esc(v)}</strong><span>${esc(label)}</span></div>`;
  const clients = x.clients.map((c) => `${c.name}: ${fmtN(c.n)}`).join('\n');
  return `<section class="usage-row">
    ${big(fmtN(x.calls), tr('kCalls', { range: tr(`r_${ui.range}`) }), clients)}
    ${big(`${fmtTok(x.tokensIn)} / ${fmtTok(x.tokensOut)}`, tr('llmTokens'), tr('llmTokensTip', { i: x.avgIn == null ? '\u2014' : fmtN(x.avgIn), o: x.avgOut == null ? '\u2014' : fmtN(x.avgOut) }))}
    ${big(`${fmtMs(x.avgMs)} / ${fmtMs(x.p95Ms)}`, tr('llmTime'), tr('llmTimeTip'))}
    ${big(share(x.refused, x.calls), tr('llmRefused'), tr('llmRefusedTip'))}
    ${big(share(x.failed, x.calls), tr('llmFailed'), tr('llmFailedTip'))}
  </section>`;
}

// One skill: its numbers, the versions of its prompt side by side, its clients and its runs
function llmSkillHtml(x) {
  const labels = (l) => l.map((y) => (y.label ? `@${y.label}` : tr('llmNoLabel'))).join(', ');
  const day = (d) => fmtDay(`${d}T12:00:00`);
  const versions = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>${esc(tr('llmVersion'))}</th><th>${esc(tr('llmLabels'))}</th><th>${esc(tr('calls'))}</th><th>${esc(tr('llmAvgIn'))}</th><th>${esc(tr('llmAvgOut'))}</th><th>${esc(tr('llmAvg'))}</th><th>p95</th><th>${esc(tr('llmRefused'))}</th><th>${esc(tr('llmFailed'))}</th><th>${esc(tr('llmSeen'))}</th></tr></thead><tbody>
    ${x.versions.map((v) => `<tr><td title="${esc(v.version)}">${esc(v.version ? v.version.replace(/^sha256:/, '').slice(0, 8) : tr('llmNotAssembled'))}</td><td>${esc(labels(v.labels))}</td><td>${fmtN(v.calls)}</td><td>${v.avgIn == null ? '\u2014' : fmtN(v.avgIn)}</td><td>${v.avgOut == null ? '\u2014' : fmtN(v.avgOut)}</td><td>${esc(fmtMs(v.avgMs))}</td><td>${esc(fmtMs(v.p95Ms))}</td><td>${share(v.refused, v.calls)}</td><td>${share(v.failed, v.calls)}</td><td>${esc(`${day(v.first)} \u2013 ${day(v.last)}`)}</td></tr>`).join('')}
  </tbody></table></div>`;
  const cmax = Math.max(1, ...x.clients.map((c) => c.n));
  const clients = `<section class="panel"><h3>${esc(tr('llmClients'))}</h3>${x.clients.slice(0, 8).map((c) => `<div class="hbar"><span class="nm mono" title="${esc(c.name)}">${esc(c.name)}</span><span class="track"><i style="width:${(c.n / cmax) * 100}%"></i></span><span class="c">${fmtN(c.n)}</span></div>`).join('') || '<span class="muted small">\u2014</span>'}</section>`;
  const r = x.runs;
  const runs = `<section class="panel"><h3>${esc(tr('llmRuns'))} <span class="mark" data-tip="${esc(tr('llmRunsHelp'))}">${INFO_ICON}</span></h3>${r.n ? `<div class="small">${esc(tr('llmRunsLine', { n: fmtN(r.n), calls: (Math.round(r.avgCalls * 10) / 10).toLocaleString(lang), time: fmtMs(r.avgMs), failed: share(r.failed, r.n) }))}</div>` : '<span class="muted small">\u2014</span>'}</section>`;
  const when = (iso) => new Date(iso).toLocaleString(lang, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const recent = r.recent.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>${esc(tr('runStart'))}</th><th>${esc(tr('runTime'))}</th><th>${esc(tr('calls'))}</th><th>${esc(tr('llmSkills'))}</th><th>${esc(tr('llmClient'))}</th><th>${esc(tr('llmFailed'))}</th></tr></thead><tbody>
    ${r.recent.map((y) => `<tr><td>${esc(when(y.at))}</td><td>${esc(fmtMs(y.ms))}</td><td>${fmtN(y.n)}</td><td class="mono">${esc(y.skills.map((k) => `${skillLabel(k.name)}${k.n > 1 ? ` \u00d7${k.n}` : ''}`).join(', '))}</td><td class="mono">${esc(y.client)}</td><td>${y.failed ? fmtN(y.failed) : ''}</td></tr>`).join('')}
  </tbody></table></div>` : '';
  return llmNumbers(x)
    + fold('llmVersions', tr('llmVersions'), `<p class="small muted">${esc(tr('llmVersionsHelp'))}</p>${versions}`)
    + `<div class="cols">${clients}${runs}</div>`
    + (recent ? fold('llmRecent', tr('llmRecent'), recent) : '');
}

function renderLlm(box, sel) {
  const cut = sel.lastIndexOf('|');
  const b = llmSrc(sel.slice(0, cut));
  sel = sel.slice(cut + 1);
  const tag = `<span class="tag">${esc(tr('llmTitle'))}</span><span class="tag">${esc(tr(`r_${ui.range}`))}</span>`;
  if (!b) { box.innerHTML = `<div class="empty-d">${esc(tr('llmOff'))}</div>`; return; }
  if (sel.startsWith('@')) {
    const name = sel.slice(1);
    const x = b.skills.find((y) => y.name === name);
    const it = x?.itemId && byId(x.itemId);
    box.innerHTML = `<div class="d-head"><div class="d-title"><div class="line"><h1 class="${name ? '' : 'muted'}">${esc(skillLabel(name))}</h1>${tag}
        ${it ? `<button class="btn btn-sm" type="button" data-sel="${it.id}">${esc(tr('llmOpenSkill'))}</button>` : name ? `<span class="tag" data-tip="${esc(tr('llmNoFileTip'))}">${esc(tr('llmNoFile'))}</span>` : ''}</div>
        ${it?.description ? `<p class="desc">${esc(it.description)}</p>` : ''}</div></div>
      ${llmNotice(b)}${x ? llmSkillHtml(x) : `<div class="empty-d">${esc(tr('llmNone'))}</div>`}`;
    return;
  }
  const rows = (l) => l.map((x) => {
    const it = x.itemId && byId(x.itemId);
    return `<tr><td><button class="link-btn${x.name ? '' : ' muted'}" type="button" data-sel="${esc(llmSel(b.dir, x.name))}">${esc(skillLabel(x.name))}</button>${it ? '' : x.name ? ` <span class="muted small" data-tip="${esc(tr('llmNoFileTip'))}">${esc(tr('llmNoFile'))}</span>` : ''}</td><td>${fmtN(x.calls)}</td><td>${fmtTok(x.tokensIn)}</td><td>${fmtTok(x.tokensOut)}</td><td>${esc(fmtMs(x.avgMs))}</td><td>${esc(fmtMs(x.p95Ms))}</td><td>${share(x.refused, x.calls)}</td><td>${share(x.failed, x.calls)}</td><td class="mono">${esc(x.clients.slice(0, 3).map((c) => c.name).join(', '))}${x.clients.length > 3 ? ` +${x.clients.length - 3}` : ''}</td><td>${fmtN(x.runs.n)}</td><td>${fmtN(x.versions.filter((v) => v.version).length) || ''}</td></tr>`;
  }).join('');
  const body = b.skills.length ? `<div class="tbl-wrap"><table class="tbl llm"><thead><tr><th>${esc(tr('k_skill'))}</th><th>${esc(tr('calls'))}</th><th>${esc(tr('tIn'))}</th><th>${esc(tr('tOut'))}</th><th>${esc(tr('llmAvg'))}</th><th>p95</th><th>${esc(tr('llmRefused'))}</th><th>${esc(tr('llmFailed'))}</th><th>${esc(tr('llmClients'))}</th><th>${esc(tr('llmRuns'))}</th><th>${esc(tr('llmVersionsN'))}</th></tr></thead><tbody>
    ${byPrefix(b.skills, (x) => x.name).map(([pre, l]) => (pre ? `<tr class="grp-row"><th colspan="11" class="mono">${esc(pre)}-</th></tr>` : '') + rows(l)).join('')}
  </tbody></table></div>` : `<div class="empty-d">${esc(tr('llmNone'))}</div>`;
  box.innerHTML = `<div class="d-head"><div class="d-title"><div class="line"><h1>${esc(tr('llmBySkill'))}</h1>${tag}<span class="mark" data-tip="${esc(tr('llmPageHelp', { dir: b.dir }))}">${INFO_ICON}</span></div></div></div>
    ${llmNotice(b)}${llmNumbers(b.total)}${b.tokenCounting ? `<p class="small muted m0" data-tip="${esc(tr('llmTokenCountingTip'))}">${esc(tr('llmTokenCounting', { n: fmtN(b.tokenCounting) }))}</p>` : ''}${body}`;
}

// ---------- usage ----------
const fmtTok = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n || 0));
const fmtUsd = (v) => (v == null ? '—' : v >= 100 ? `$${Math.round(v).toLocaleString(lang)}` : `$${v.toFixed(2)}`);
const fmtDay = (iso) => (iso ? new Date(iso).toLocaleDateString(lang, { month: '2-digit', day: '2-digit' }) : '—');
const whoLabel = (w) => tr(w === 'auto' ? 'who_auto' : 'who_human');
// Who ran a use: OpenCode and Hermes by name, Claude Code as you or automated
const runBy = (r) => (r.agent ? tr(`ag_${r.agent}`) : whoLabel(r.who));
const AGENT_KEYS = ['claude', 'opencode', 'hermes'];

function usageHtml(it) {
  if (!usage) return `<div class="empty-d">${esc(tr('noUsageYet'))}</div>`;
  const u = statOf(it) || { n: 0, human: 0, auto: 0, tok: 0, usd: null, models: [], proj: [], series: null };
  const per = u.n ? fmtTok(Math.round(u.tok / u.n)) : '—';
  const series = u.series || [];
  const max = Math.max(1, ...series.map((b) => b.h + b.a));
  // Big numbers; what used to be written under each one is its tooltip
  const big = (v, label, tip) => `<div class="big-n" data-tip="${esc(tip)}"><strong>${esc(v)}</strong><span>${esc(label)}</span></div>`;
  // Calls per agent, one line each, when any other than Claude Code ran it
  const agents = AGENT_KEYS.filter((a) => u.agents?.[a]);
  const byAgent = agents.some((a) => a !== 'claude') ? agents.map((a) => `${tr(`ag_${a}`)}: ${fmtN(u.agents[a])}`) : [];
  const callsTip = [tr('humanAuto', { h: fmtN(u.human), a: fmtN(u.auto) }), ...byAgent, `${tr('kAllTime')}: ${u.allTime == null ? '—' : fmtN(u.allTime)}`, `${tr('kLast')}: ${u.last ? `${fmtDay(u.last.at)} (${runBy(u.last)})` : tr('never')}`].join('\n');
  const costTip = usage.priced ? (u.unpriced ? tr('partlyPriced') : usage.pricesAsOf ? tr('priceAsOf', { d: usage.pricesAsOf }) : tr('estimate')) : tr('noPrices');
  const range = `${fmtDay(usage.first)} – ${fmtDay(usage.last)}`;
  return `<section class="usage-row">
      ${big(fmtN(u.n), tr('kCalls', { range: tr(`r_${ui.range}`) }), callsTip)}
      ${big(fmtTok(u.tok), tr('kTokens'), tr('perCall', { n: per }))}
      ${big(fmtUsd(u.usd), tr('kCost'), costTip)}
      <div class="usage-chart">
        <div class="bars" role="img" data-tip="${esc(`${usage.step === 7 ? tr('weeklyCalls') : tr('dailyCalls')}\n${range}`)}" aria-label="${esc(tr('humanAuto', { h: u.human, a: u.auto }))}">${(series.length ? series : Array.from({ length: 30 }, () => ({ h: 0, a: 0 }))).map((b) => `<div class="col" title="${b.h + b.a}"><i class="c-auto" style="height:${(b.a / max) * 100}%"></i><i class="c-human" style="height:${(b.h / max) * 100}%"></i></div>`).join('')}</div>
        <div class="legend"><span><i class="c-human"></i>${esc(tr('who_human'))}</span><span><i class="c-auto"></i>${esc(tr('who_auto'))}</span></div>
      </div>
    </section>`;
}

// Calls by project: the top five as bars
function projHtml(it) {
  const proj = statOf(it)?.proj || [];
  const max = Math.max(1, ...proj.map((p) => p.n));
  const top = proj.slice(0, 5);
  const rest = proj.slice(5).reduce((a, p) => a + p.n, 0);
  return `<section class="panel"><h3>${esc(tr('byProject'))}</h3>${top.length ? top.map((p) => `<div class="hbar"><span class="nm" title="${esc(p.name)}">${esc(p.name)}</span><span class="track"><i style="width:${(p.n / max) * 100}%"></i></span><span class="c">${fmtN(p.n)}</span></div>`).join('') + (rest ? `<div class="small muted">+${fmtN(rest)}</div>` : '') : '<span class="muted small">—</span>'}</section>`;
}

// Runs started with this item: every token up to the next prompt, the skills and subagents it called included
function runTokHtml(it) {
  const runs = statOf(it)?.runs || [];
  const reading = !!usage?.progress?.running;
  const when = (iso) => new Date(iso).toLocaleString(lang, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  return runs.length ? `<p class="small muted">${esc(tr('byRunHelp'))}</p><div class="tbl-wrap"><table class="tbl"><thead><tr><th>${esc(tr('runStart'))}</th><th>${esc(tr('agent'))}</th><th>${esc(tr('project'))}</th><th>${esc(tr('kTokens'))}</th><th>${esc(tr('runTime'))}</th><th>${esc(tr('kCost'))}</th></tr></thead><tbody>
    ${runs.map((r) => `<tr><td>${esc(when(r.at))}</td><td>${esc(r.agent ? tr(`ag_${r.agent}`) : `${tr('ag_claude')} (${whoLabel(r.who)})`)}</td><td>${esc(r.proj || '—')}</td><td>${fmtTok(r.tok)}${r.open || reading ? ` <span class="tag" data-tip="${esc(tr('countingTip'))}">${esc(tr('counting'))}</span>` : ''}</td><td>${r.ms ? esc(fmtDur(r.ms)) : '—'}</td><td>${fmtUsd(r.usd)}</td></tr>`).join('')}
  </tbody></table></div>` : '<span class="muted small">—</span>';
}

function modelsHtml(it) {
  const models = statOf(it)?.models || [];
  return models.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>${esc(tr('model'))}</th><th>${esc(tr('tIn'))}</th><th>${esc(tr('tOut'))}</th><th>${esc(tr('tCw'))}</th><th>${esc(tr('tCr'))}</th><th>${esc(tr('kCost'))}</th></tr></thead><tbody>
    ${models.map((m) => `<tr><td>${esc(m.model)}</td><td>${fmtTok(m.in)}</td><td>${fmtTok(m.out)}</td><td>${fmtTok(m.cw5 + m.cw1)}</td><td>${fmtTok(m.cr)}</td><td>${fmtUsd(m.usd)}</td></tr>`).join('')}
  </tbody></table></div>` : '<span class="muted small">—</span>';
}

// ---------- workflow candidates ----------
const flowKey = (f) => f.steps.join('>');
const nameOf = (id) => { const t = byId(id); return t ? t.invoke || t.name : '?'; };

function renderViews() {
  // The same tabs as docket-gits: an underline for the open one, counts as small round badges
  $('#views').innerHTML = `<nav class="vtabs" aria-label="${esc(tr('view'))}">${[['list', 'vList'], ['flows', 'vFlows'], ['workflows', 'vWorkflows'], ['live', 'vLive']].map(([v, l]) => `<button type="button" class="${ui.view === v ? 'on' : ''}" data-view="${v}" aria-pressed="${ui.view === v}">${esc(tr(l))}${v === 'live' && live?.length ? `<span class="badge-n${live.some((e) => e.state === 'active') ? ' on' : ''}">${live.length}</span>` : ''}</button>`).join('')}</nav>`;
}

async function loadFlows() {
  const r = await api(`/api/flows?range=${ui.range}`);
  if (r.ok) flows = r.data;
  // A candidate that is gone shows the overview again
  if (flows && ui.flow && !flows.flows.some((f) => flowKey(f) === ui.flow)) ui.flow = '';
  if (ui.view === 'flows') { renderSide(); renderDetail(); }
}

const CHECK_ICON = svg('<path d="M5 12l5 5 9-10"/>');
// How the runs went from one step to the next: by hand, mixed, or by itself. A bar; the counts are the tooltip.
const mixTip = (f) => `${tr('kChained')} ${fmtN(f.human)} · ${tr('kMixed')} ${fmtN(f.mixed)} · ${tr('kInside')} ${fmtN(f.inside)}`;
const mixBar = (f) => `<span class="mix" data-tip="${esc(mixTip(f))}" aria-label="${esc(mixTip(f))}">${[['m-h', f.human], ['m-x', f.mixed], ['m-i', f.inside]].map(([c, n]) => (n ? `<i class="${c}" style="width:${(n / f.sessions) * 100}%"></i>` : '')).join('')}</span>`;
const madeMark = (f) => (f.madeAs ? `<span class="made" data-tip="${esc(tr('madeAs', { name: f.madeAs.name }))}" aria-label="${esc(tr('made'))}">${CHECK_ICON}</span>` : '');

function renderFlowsSide() {
  const side = $('#side');
  if (!flows || !inv) { side.innerHTML = `<div class="side-empty">${esc(tr('loading'))}</div>`; return; }
  // A small route (one dot per step), then the first and last step; the whole order is the tooltip
  const row = (f) => `<button class="row-btn flow-row${ui.flow === flowKey(f) ? ' on' : ''}" type="button" title="${esc(f.steps.map(nameOf).join(' → '))}" data-flow="${esc(flowKey(f))}">
      ${routeMini(f.steps.map(kindOf), f.kind)}
      <span class="nm">${esc(nameOf(f.steps[0]))} … ${esc(nameOf(f.steps[f.steps.length - 1]))}</span>${madeMark(f)}<span class="c">${fmtN(f.sessions)}</span></button>`;
  const mine = flows.flows.filter((f) => f.kind === 'human');
  const inside = flows.flows.filter((f) => f.kind === 'inside');
  const scrolled = side.querySelector?.('.side-list')?.scrollTop || 0;
  side.innerHTML = `<nav class="side-list flows-side" aria-label="${esc(tr('vFlows'))}">
      <section class="grp-wrap"><div class="grp" role="heading" aria-level="2">${esc(tr('flowsMine'))}<span class="grow"></span><span class="n">${fmtN(mine.length)}</span></div>
        <div class="grp-body">${mine.map(row).join('') || `<div class="side-empty">${esc(tr('noFlows'))}</div>`}</div></section>
      ${inside.length ? `<section class="grp-wrap"><div class="grp" role="heading" aria-level="2">${esc(tr('flowsInside'))}<span class="grow"></span><span class="n">${fmtN(inside.length)}</span></div>
        <div class="grp-body">${inside.map(row).join('')}</div></section>` : ''}
    </nav>`;
  const list = side.querySelector?.('.side-list');
  if (list) list.scrollTop = scrolled;
}

function renderFlowDetail() {
  const box = $('#detail');
  if (!flows || !inv) { box.innerHTML = `<div class="empty-d">${esc(tr('loading'))}</div>`; return; }
  const f = flows.flows.find((x) => flowKey(x) === ui.flow);
  box.innerHTML = f ? flowHtml(f) : flowsMapHtml();
}

// Every candidate as a route: a stop per step, the line as thick as the number of sessions,
// solid when you went on by hand and dashed when a skill went on by itself.
function flowsMapHtml() {
  if (!flows.flows.length) return `<div class="empty-d">${esc(tr('noFlowsLong'))}</div>`;
  const max = Math.max(1, ...flows.flows.map((f) => f.sessions));
  const lane = (f) => `<button class="lane${f.kind === 'inside' ? ' auto' : ''}" type="button" data-flow="${esc(flowKey(f))}" aria-label="${esc(f.steps.map(nameOf).join(' → '))}">
      <span class="route" style="--w:${(2 + (f.sessions / max) * 8).toFixed(1)}px">${f.steps.map((id) => stopHtml(kindOf(id), nameOf(id))).join(wireHtml())}</span>
      ${mixBar(f)}
      <span class="lane-n" data-tip="${esc(`${tr('kSessions')} · ${tr('kLast')} ${fmtDay(f.last)}`)}"><strong>${fmtN(f.sessions)}</strong><small>${esc(tr('kSessions'))}</small></span>
      ${madeMark(f) || '<span></span>'}</button>`;
  const sec = (kind, title) => {
    const list = flows.flows.filter((f) => f.kind === kind);
    return list.length ? `<section class="lanes-sec"><h2>${esc(title)}</h2><div class="lanes">${list.map(lane).join('')}</div></section>` : '';
  };
  const legend = `<span><i class="lg-line"></i>${esc(tr('kChained'))}</span><span><i class="lg-line auto"></i>${esc(tr('kInside'))}</span><span><i class="m-x"></i>${esc(tr('kMixed'))}</span><span><span class="made">${CHECK_ICON}</span>${esc(tr('made'))}</span>`;
  return `<div class="flows-map">
    <div class="map-head"><h1>${esc(tr('vFlows'))}</h1><span class="mark" data-tip="${esc(`${tr('flowsHelp', { range: tr(`r_${ui.range}`) })}\n${tr('flowsWidth')}`)}">${INFO_ICON}</span><span class="grow"></span><div class="legend">${legend}</div></div>
    ${sec('human', tr('flowsMine'))}${sec('inside', tr('flowsInside'))}
  </div>`;
}

// One candidate: its steps as big stops, how many sessions and how they went on, then the draft (folded)
function flowHtml(f) {
  // An arrow is dotted when an earlier step's text already mentions the next skill
  const mentioned = (i) => f.steps.slice(0, i).some((id) => (inv.refs?.[id] || []).includes(f.steps[i]));
  const chain = f.steps.map((id, i) => `${i ? wireHtml(mentioned(i) ? 'known' : '', mentioned(i) ? tr('alreadyMentioned') : '') : ''}${stopHtml(kindOf(id), nameOf(id), { id, lg: true, now: ui.peek?.id === id })}`).join('');
  const share = (cls, key, n) => `<span><i class="${cls}"></i>${esc(tr(key))} ${fmtN(n)}</span>`;
  return `<div class="d-head"><div class="d-title"><div class="line">
      <button class="btn btn-sm" type="button" data-act="flowsAll">← ${esc(tr('flowsAll'))}</button>
      <h1>${esc(tr(f.kind === 'inside' ? 'flowsInside' : 'flowsMine'))}</h1><span class="mark" data-tip="${esc(tr(f.kind === 'inside' ? 'flowInsideHelp' : 'flowMineHelp', { n: f.sessions }))}">${INFO_ICON}</span></div></div>
      ${f.madeAs ? '' : `<div class="d-act"><button class="btn btn-primary" type="button" data-act="flowToWorkflow">${esc(tr('makeWorkflow'))}</button></div>`}</div>
    ${f.madeAs ? `<div class="made-box">${CHECK_ICON}<span class="grow">${esc(tr('madeAs', { name: f.madeAs.name }))}</span><button class="btn btn-sm" type="button" data-wfopen="${esc(f.madeAs.id)}">${esc(tr('openWorkflow'))}</button></div>` : ''}
    <div class="route lg">${chain}</div>
    <section class="usage-row">
      <div class="big-n" data-tip="${esc(`${tr(`r_${ui.range}`)} · ${tr('kLast')} ${fmtDay(f.last)}`)}"><strong>${fmtN(f.sessions)}</strong><span>${esc(tr('kSessions'))}</span></div>
      <div class="how">${mixBar(f)}<div class="legend">${share('m-h', 'kChained', f.human)}${share('m-x', 'kMixed', f.mixed)}${share('m-i', 'kInside', f.inside)}</div></div>
    </section>
    ${fold('draft', tr('draftTitle'), `<div class="file"><div class="file-head"><span class="mono">${esc(f.draft.name)}/SKILL.md</span><span class="grow"></span><span>${esc(tr('draftNote'))}</span>
      <button class="btn btn-sm" type="button" data-act="copyDraft">${esc(tr('copyDraft'))}</button></div><pre>${esc(f.draft.text)}</pre></div>`)}`;
}

// ---------- workflow editor ----------
const skillRefs = () => [...new Set(inv.items.filter((i) => i.kind === 'skill' && !agentOwn(i) && !isOff(i)).map((i) => i.invoke))].sort();
const agentRefs = () => [...new Set(inv.items.filter((i) => i.kind === 'agent' && !isOff(i)).map((i) => i.invoke))].sort();
const newStep = (type) => (type === 'agent' ? { type, ref: agentRefs()[0] || '', note: '', produces: '' }
  : type === 'gate' ? { type, check: { by: 'human', ask: '' } }
  : type === 'loop' ? { type, max: 3, until: { by: 'script', run: '' }, steps: [newStep('skill')] }
  : { type: 'skill', ref: skillRefs()[0] || '', note: '', produces: '' });
const newCheck = (by) => (by === 'script' ? { by, run: '' } : by === 'skill' ? { by, ref: skillRefs()[0] || '' } : by === 'agent' ? { by, ref: agentRefs()[0] || '' } : { by: 'human', ask: '' });
const locationLabel = (loc) => (loc === 'user' ? '~/.claude/skills' : `${inv.items.find((i) => i.owner === loc)?.ownerLabel || loc.split(/[\\/]/).pop()} / .claude/skills`);

// "2" is the 2nd step, "2.1" the 1st step inside the loop at 2
function stepAt(path) {
  const ix = path.split('.').map((n) => Number(n) - 1);
  let list = ui.wf.draft.steps;
  for (let i = 0; i < ix.length - 1; i++) list = list[ix[i]].steps;
  return { list, i: ix[ix.length - 1] };
}

function startWorkflow(draft, id = null, location = 'user', hand = false) {
  ui.wfTab = id ? 'view' : 'edit';
  ui.view = 'workflows';
  ui.wf = { id, draft, location, preview: null, hand };
  ui.peek = null;
  render();
  if (!hand) previewSoon(0);
  loadRuns();
  if (id) loadMeasure();
}

async function openWorkflow(id) {
  const r = await api(`/api/workflows/${encodeURIComponent(id)}`);
  if (!r.ok) return toast(tr('errGeneric', { message: r.data.error || r.status }));
  startWorkflow(r.data.workflow, id, r.data.location, !!r.data.hand);
}

// A step's kind: the same line icon as in the list (see KIND_ICON)
const shape = (type, title = '') => kindIcon(type, title);
// One look for a skill, agent or step wherever it appears: its kind's icon, then its name.
// lg on a page of its own; with an id it opens in the side panel; now marks the one in use.
function stopHtml(type, name, { id, lg, now, me, badge = '', title = '' } = {}) {
  const cls = `stop k-${esc(type)}${lg ? ' lg' : ''}${now ? ' now' : ''}${me ? ' me' : ''}`;
  const inner = `${KIND_ICON[type] ? shape(type) : ''}<span class="stop-l">${esc(name)}</span>${badge}`;
  const t = title ? ` title="${esc(title)}"` : '';
  return id ? `<button class="${cls}" type="button"${t} data-goto="${id}">${inner}</button>` : `<span class="${cls}"${t}>${inner}</span>`;
}
const wireHtml = (cls = '', tip = '') => `<span class="wire${cls ? ` ${cls}` : ''}"${tip ? ` data-tip="${esc(tip)}"` : ''}></span>`;
// The same steps, small, for a list row: icons joined by short lines
const routeMini = (types, cls = '') => `<span class="route-mini${cls ? ` ${cls}` : ''}" aria-hidden="true">${types.map((t) => shape(t)).join('<b></b>')}</span>`;
const kindOf = (id) => byId(id)?.kind || 'skill';
// Steps in order, a repeat followed by the steps inside it: [{ path, type, label, step }]
function flatSteps(steps, prefix = '') {
  return (steps || []).flatMap((st, i) => {
    const path = `${prefix}${i + 1}`;
    const one = { path, type: st.type, label: stepLabel(st), step: st };
    return st.type === 'loop' ? [one, ...flatSteps(st.steps, `${path}.`)] : [one];
  });
}
const liveRuns = (id) => runs.filter((r) => r.workflowId === id && (r.state === 'running' || r.state === 'waiting')).length;
const liveDot = (id) => { const n = liveRuns(id); return n ? `<span class="live" data-tip="${esc(tr('nRunning', { n }))}" aria-label="${esc(tr('nRunning', { n }))}"></span>` : ''; };
const wfLists = () => [['wfGroupMade', inv.items.filter((i) => i.workflow), 'noWorkflows'], ['wfGroupHand', inv.items.filter((i) => i.handWorkflow && !isOff(i)), 'noHandWorkflows']];

function renderWfSide() {
  const side = $('#side');
  if (!inv) { side.innerHTML = `<div class="side-empty">${esc(tr('loading'))}</div>`; return; }
  const row = (it) => `<button class="row-btn${ui.wf?.id === it.id ? ' on' : ''}" type="button" title="${esc(it.source === 'user' ? '~/.claude' : it.ownerLabel)}" data-wfopen="${it.id}"><span class="nm mono">${esc(it.name)}</span>${liveDot(it.id)}
      ${routeMini(flatSteps(wfInfo.get(it.id)?.steps).map((x) => x.type))}</button>`;
  side.innerHTML = `<div class="side-tools"><div class="search-row"><button class="btn btn-primary grow" type="button" data-act="newWorkflow">+ ${esc(tr('newWorkflow'))}</button><span class="mark" data-tip="${esc(tr('wfSideHelp'))}">${INFO_ICON}</span></div></div>
    <nav class="side-list" aria-label="${esc(tr('vWorkflows'))}">
      ${wfLists().map(([label, list, empty]) => `<section class="grp-wrap"><div class="grp" role="heading" aria-level="2">${esc(tr(label))}<span class="grow"></span><span class="n">${fmtN(list.length)}</span></div>
        <div class="grp-body">${list.map(row).join('') || `<div class="side-empty">${esc(tr(empty))}</div>`}</div></section>`).join('')}
    </nav>`;
}

// Steps and numbers of every workflow, for the overview and the shapes in the list.
async function loadWfInfo() {
  if (!inv) return;
  const r = await api(`/api/workflows?range=${ui.range}`);
  if (r.ok) for (const w of r.data.workflows) wfInfo.set(w.id, { steps: w.steps, measure: w.measure });
  if (ui.view !== 'workflows') return;
  renderWfSide();
  if (!ui.wf) renderWfEditor();
}

// Results of the runs as one bar; written-by-hand ones: how many reached a step
const RES_KEYS = ['PASS', 'FAIL', 'BLOCKED', 'STOPPED'];
function resBar(m) {
  const s = m?.stats;
  if (!s?.runs) return '';
  if (m.hand) return `<span class="res" data-tip="${esc(`${tr('mReached')}: ${fmtN(s.reached)} / ${fmtN(s.runs)}`)}"><i class="r-PASS" style="width:${(s.reached / s.runs) * 100}%"></i></span>`;
  const tip = RES_KEYS.map((k) => `${tr(`res_${k}`)} ${fmtN(s.results[k])}`).join(' · ');
  return `<span class="res" data-tip="${esc(tip)}" aria-label="${esc(tip)}">${RES_KEYS.filter((k) => s.results[k]).map((k) => `<i class="r-${k}" style="width:${(s.results[k] / s.runs) * 100}%"></i>`).join('')}</span>`;
}

// Nothing open: every workflow on a line, its steps as shapes, how its runs ended, and how many
function wfOverviewHtml() {
  const legend = ['skill', 'agent', 'gate', 'loop'].map((t) => `<span>${shape(t)}${esc(tr(`sh_${t}`))}</span>`).join('')
    + ['PASS', 'FAIL', 'BLOCKED'].map((k) => `<span><i class="r-${k}"></i>${esc(tr(`res_${k}`))}</span>`).join('');
  const row = (it) => {
    const info = wfInfo.get(it.id);
    const n = info?.measure?.stats?.runs || 0;
    return `<button class="lane named" type="button" data-wfopen="${it.id}"><span class="nm">${esc(it.name)}${liveDot(it.id)}</span>
      <span class="route">${pipeHtml(info?.steps || [], () => '', '', false)}</span>
      ${n ? resBar(info.measure) : `<span class="small muted">${esc(tr('noRunsShort'))}</span>`}
      <span class="lane-n"><strong>${fmtN(n)}</strong><small>${esc(tr('runsWord'))}</small></span><span></span></button>`;
  };
  return `<div class="flows-map">
    <div class="map-head"><h1>${esc(tr('vWorkflows'))}</h1><span class="mark" data-tip="${esc(tr('wfHelp'))}">${INFO_ICON}</span><span class="grow"></span><div class="legend">${legend}</div></div>
    ${wfLists().map(([label, list, empty]) => `<section class="lanes-sec"><h2>${esc(tr(label))}</h2>${list.length ? `<div class="lanes">${list.map(row).join('')}</div>` : `<p class="m0 small muted">${esc(tr(empty))}</p>`}</section>`).join('')}
  </div>`;
}

function checkHtml(c, path, field) {
  const by = pickOne(`wf:${path}:${field}.by`, opts(['script', 'human', 'skill', 'agent'], (b) => tr(`by_${b}`)), c.by, `data-wfp="${path}" data-f="${field}.by" data-structural`, tr('checkBy'));
  const refSel = (refs) => pickOne(`wf:${path}:${field}.ref`, opts(refs), c.ref, `data-wfp="${path}" data-f="${field}.ref"`, tr(`by_${c.by}`));
  const input = c.by === 'script' ? `<input class="mono grow" data-wfp="${path}" data-f="${field}.run" value="${esc(c.run || '')}" placeholder="npm test" aria-label="${esc(tr('by_script'))}">`
    : c.by === 'human' ? `<input class="grow" data-wfp="${path}" data-f="${field}.ask" value="${esc(c.ask || '')}" placeholder="${esc(tr('askPh'))}" aria-label="${esc(tr('by_human'))}">`
    : refSel(c.by === 'skill' ? skillRefs() : agentRefs());
  return `${by}${input}${c.by === 'skill' || c.by === 'agent' ? `<span class="small muted">${esc(tr('passFailNote'))}</span>` : ''}`;
}

function stepHtml(st, path, inLoop) {
  const types = pickOne(`wf:${path}:type`, opts(['skill', 'agent', 'gate', ...(inLoop ? [] : ['loop'])], (t) => tr(`st_${t}`)), st.type, `data-wfp="${path}" data-f="type" data-structural`, tr('stepType'));
  let body = '';
  if (st.type === 'skill' || st.type === 'agent') {
    const refs = st.type === 'skill' ? skillRefs() : agentRefs();
    body = `${pickOne(`wf:${path}:ref`, opts(refs), st.ref, `data-wfp="${path}" data-f="ref"`, tr(`st_${st.type}`))}
      <input class="grow" data-wfp="${path}" data-f="note" value="${esc(st.note || '')}" placeholder="${esc(tr('notePh'))}" aria-label="${esc(tr('notePh'))}">
      <input class="grow wf-produces" data-wfp="${path}" data-f="produces" value="${esc(st.produces || '')}" placeholder="${esc(tr('producesPh'))}" aria-label="${esc(tr('producesPh'))}">`;
  } else if (st.type === 'gate') {
    body = checkHtml(st.check, path, 'check');
  } else {
    body = `<label class="small">${esc(tr('loopMax'))} <input type="number" min="1" max="10" data-wfp="${path}" data-f="max" value="${esc(st.max)}" style="width:56px"></label>
      <span class="small muted">${esc(tr('loopUntil'))}</span>${checkHtml(st.until, path, 'until')}`;
  }
  const tools = `<span class="wf-tools"><button class="icon-btn" type="button" data-mv="${path}" data-d="-1" aria-label="${esc(tr('moveUp'))}">↑</button><button class="icon-btn" type="button" data-mv="${path}" data-d="1" aria-label="${esc(tr('moveDown'))}">↓</button><button class="icon-btn" type="button" data-rm="${path}" aria-label="${esc(tr('remove'))}">✕</button></span>`;
  return `<div class="wf-step${st.type === 'loop' ? ' loop' : ''}">
      <div class="wf-row"><span class="wf-no">${esc(path)}</span>${types}${body}${tools}</div>
      ${st.type === 'loop' ? `<div class="wf-inner">${st.steps.map((x, i) => stepHtml(x, `${path}.${i + 1}`, true)).join('')}
        <button class="more" type="button" data-add="${path}">+ ${esc(tr('addStep'))}</button></div>` : ''}
    </div>`;
}

function renderWfEditor() {
  const box = $('#detail');
  if (!inv) { box.innerHTML = ''; return; }
  if (!ui.wf) { box.innerHTML = wfOverviewHtml(); return; }
  const w = ui.wf.draft;
  const existing = !!ui.wf.id;
  if (ui.wf.hand || (existing && ui.wfTab === 'view')) return renderWfPage(box, w);
  const locs = ['user', ...inv.projects.map((p) => p.path)];
  box.innerHTML = `<div class="d-head"><div class="d-title"><div class="line">${existing ? `<button class="btn btn-sm" type="button" data-act="wfView">← ${esc(tr('wfBack'))}</button>` : `<button class="btn btn-sm" type="button" data-act="wfAll">← ${esc(tr('flowsAll'))}</button>`}
      <h1>${esc(existing ? w.name : tr('newWorkflow'))}</h1><span class="mark" data-tip="${esc(tr('wfHelp'))}">${INFO_ICON}</span></div></div></div>
    <div class="wf-form">
      <label class="field">${esc(tr('wfName'))}<input data-wf="name" class="mono" value="${esc(w.name)}" placeholder="my-workflow"${existing ? ' disabled' : ''}></label>
      <div class="field">${esc(tr('wfWhere'))}${pickOne('wf:location', opts(locs, locationLabel), ui.wf.location, 'data-wf="location"', tr('wfWhere'), existing)}</div>
      <label class="field wide">${esc(tr('wfDesc'))}<textarea data-wf="description" placeholder="${esc(tr('wfDescPh'))}">${esc(w.description)}</textarea></label>
    </div>
    <section class="panel"><h3>${esc(tr('wfSteps'))}</h3>
      <div class="wf-steps">${w.steps.map((x, i) => stepHtml(x, String(i + 1), false)).join('')}</div>
      <div><button class="more" type="button" data-add="">+ ${esc(tr('addStep'))}</button></div>
    </section>
    <div id="wfErrors"></div>
    <div><button class="btn btn-primary" type="button" data-act="saveWorkflow" id="wfSave">${esc(tr('save'))}</button></div>
    ${fold('wfPreview', tr('wfPreviewNote'), `<div class="file"><div class="file-head"><span class="mono" id="wfFile">SKILL.md</span></div><pre id="wfPreview">${esc(ui.wf.preview?.text || '')}</pre></div>`)}`;
  showPreview();
}

// A saved workflow, or one written by hand, on one page: its steps (with where runs got stuck),
// its numbers and its recent runs. Made here: an Edit button; written by hand: read-only.
function renderWfPage(box, w) {
  const hand = ui.wf.hand;
  box.innerHTML = `<div class="d-head"><div class="d-title"><div class="line">
      <button class="btn btn-sm" type="button" data-act="wfAll">← ${esc(tr('flowsAll'))}</button>
      <h1 class="mono">/${esc(w.name)}</h1><span class="tag">${esc(tr(hand ? 'wfGroupHand' : 'wfGroupMade'))}</span>
      <span class="mark" data-tip="${esc(`${tr(hand ? 'handHelp' : 'wfRunHelp')}${hand && w.pick ? `\n${tr('handPick')}` : ''}`)}">${INFO_ICON}</span></div></div>
      <div class="d-act">${hand
        ? `<button class="btn btn-sm" type="button" data-goto="${esc(ui.wf.id)}">${esc(tr('openBody'))}</button><button class="btn btn-sm" type="button" data-act="handToWorkflow">${esc(tr('makeWorkflow'))}</button>`
        : `<button class="btn" type="button" data-act="wfEdit">${esc(tr('wt_edit'))}</button>`}</div></div>
    <div id="wfMeasure">${measureHtml(ui.wf.measure)}</div>
    <section class="runs2"><h3>${esc(tr('wfRecent'))}</h3><div id="wfRuns">${runsHtml()}</div></section>`;
}

// ---------- measuring a workflow ----------
const fmtDur = (ms) => (ms == null ? '\u2014' : ms < 3_600_000 ? tr('minutes', { n: Math.max(1, Math.round(ms / 60_000)) }) : tr('hours', { n: Math.floor(ms / 3_600_000), m: Math.round((ms % 3_600_000) / 60_000) }));
// Steps as stops joined by wires; a repeat is a box around its steps. badge(path) adds a corner number.
// link: stops open in the side panel (not inside a row that is a button itself).
function pipeHtml(steps, badge, prefix = '', link = true) {
  return steps.map((st, i) => {
    const path = `${prefix}${i + 1}`;
    const wire = i ? wireHtml() : '';
    if (st.type === 'loop') return `${wire}<span class="loopbox"><span class="lbl">↻ ${esc(tr('loopUpTo', { n: st.max }))}</span>${pipeHtml(st.steps, badge, `${path}.`, link)}</span>`;
    const id = link && (st.type === 'skill' || st.type === 'agent') && inv.items.find((x) => x.kind === st.type && (x.invoke || x.name) === st.ref)?.id;
    // A check shows what it asks or runs; who checks is in the tooltip
    const what = st.type === 'gate' ? st.check?.ask || st.check?.run || st.check?.ref || tr('sh_gate') : st.ref;
    return wire + stopHtml(st.type, what, { id, lg: link, badge: badge(path, st), title: stepLabel(st) });
  }).join('');
}
const bigN = (v, label, tip) => `<div class="big-n"${tip ? ` data-tip="${esc(tip)}"` : ''}><strong>${esc(v)}</strong><span>${esc(label)}</span></div>`;

function measureHtml(m) {
  if (!m) return `<div class="empty-d">${esc(tr('loading'))}</div>`;
  if (m.hand) return handMeasureHtml(m);
  const s = m.stats;
  const r = s.results;
  const ended = r.PASS + r.FAIL + r.BLOCKED + r.STOPPED;
  // Where runs stopped: FAIL (red) or BLOCKED (yellow) count in the node's corner
  const trouble = new Map(s.trouble.map((t) => [t.path, t]));
  const badge = (path) => {
    const t = trouble.get(path);
    if (!t) return '';
    const tip = [t.fail ? `FAIL ${t.fail}` : '', t.blocked ? `BLOCKED ${t.blocked}` : ''].filter(Boolean).join(' · ');
    return `<span class="hot${t.fail ? '' : ' warn'}" data-tip="${esc(`${tr('mTrouble')}: ${tip}`)}">${fmtN((t.fail || 0) + (t.blocked || 0))}</span>`;
  };
  const c = m.compare;
  const per = (n) => (Math.round(n * 10) / 10).toLocaleString(lang);
  const cell = (side, key) => `<strong>${fmtN(side[key])}</strong> <span class="muted small">${esc(tr('perWeek', { n: per(side[`${key}PerWeek`]) }))}</span>`;
  const change = c && c.before.handPerWeek > 0 ? Math.round((1 - c.after.handPerWeek / c.before.handPerWeek) * 100) : null;
  const compare = !m.chainable ? `<p class="m0 small muted">${esc(tr('mNotChainable'))}</p>`
    : !c ? `<p class="m0 small muted">${esc(tr('mNoCreated'))}</p>`
    : `<p class="m0 small muted">${esc(tr('mCompareHelp', { date: m.created ? fmtDay(m.created) : '—' }))}</p>
      <div class="tbl-wrap"><table class="tbl mtbl"><thead><tr><th></th><th>${esc(tr('mBefore'))}<div class="small muted">${esc(tr('mWindow', { from: fmtDay(c.before.from), to: fmtDay(c.before.to), n: c.before.days }))}</div></th><th>${esc(tr('mAfter'))}<div class="small muted">${esc(tr('mWindow', { from: fmtDay(c.after.from), to: fmtDay(c.after.to), n: c.after.days }))}</div></th></tr></thead>
      <tbody><tr><td>${esc(tr('mHand'))}</td><td>${cell(c.before, 'hand')}</td><td>${cell(c.after, 'hand')}</td></tr>
      <tr><td>${esc(tr('mRan'))}</td><td>${cell(c.before, 'ran')}</td><td>${cell(c.after, 'ran')}</td></tr></tbody></table></div>
      ${change != null ? `<p class="m0">${esc(tr(change >= 0 ? 'mDown' : 'mUp', { n: Math.abs(change) }))}</p>` : ''}`;
  const legend = RES_KEYS.filter((k) => r[k]).map((k) => `<span><i class="r-${k}"></i>${esc(tr(`res_${k}`))} ${fmtN(r[k])}</span>`).join('');
  return `<div class="route lg">${pipeHtml(ui.wf.draft.steps, badge)}</div>
    ${s.runs ? `<section class="usage-row">
      ${bigN(fmtN(s.runs), tr('runsWord'), `${tr(`r_${m.range}`)}${s.runs < 5 ? `\n${tr('mFew')}` : ''}`)}
      ${bigN(ended ? `${Math.round((r.PASS / ended) * 100)}%` : '—', tr('mPassRate'), tr('mEnded', { n: ended }))}
      ${bigN(fmtDur(s.medianMs), tr('mTook'), `${tr('mMedianSub')}${s.avgRounds == null ? '' : `\n${tr('mRounds')}: ${per(s.avgRounds)}`}`)}
      <div class="how">${resBar(m)}<div class="legend">${legend}</div></div>
    </section>` : `<p class="m0 small muted">${esc(tr('mNoRuns', { name: ui.wf?.draft.name || '' }))}</p>`}
    ${fold('compare', tr('mCompare'), compare)}`;
}

// Written by hand: the skills and agents its text calls, with how many runs called each
function handMeasureHtml(m) {
  const s = m.stats;
  const badge = (path) => {
    const x = m.steps[Number(path) - 1];
    if (!x) return '';
    return x.called ? `<span class="hot calls" data-tip="${esc(tr('calledOf', { n: fmtN(x.called), m: fmtN(s.runs) }))}">${fmtN(x.called)}/${fmtN(s.runs)}</span>` : '';
  };
  const steps = m.steps.map((x) => ({ type: x.type, ref: x.ref }));
  const mention = m.steps.some((x) => !x.called) ? `<p class="m0 small muted">${m.steps.filter((x) => !x.called).map((x) => `${esc(x.ref)}: ${esc(tr('mentionOnly'))}`).join(' · ')}</p>` : '';
  return `<div class="route lg">${pipeHtml(steps, badge)}</div>${mention}
    ${s.runs ? `<section class="usage-row">
      ${bigN(fmtN(s.runs), tr('runsWord'), `${tr(`r_${m.range}`)}${s.runs < 5 ? `\n${tr('mFew')}` : ''}`)}
      ${bigN(`${Math.round((s.reached / s.runs) * 100)}%`, tr('mReached'), `${fmtN(s.reached)} / ${fmtN(s.runs)}\n${tr('mReachedSub')}`)}
      ${bigN(fmtDur(s.medianMs), tr('mTook'), tr('mHandMedianSub'))}
    </section>` : `<p class="m0 small muted">${esc(tr('mNoRuns', { name: ui.wf?.draft.name || '' }))}</p>`}`;
}

async function loadMeasure() {
  const id = ui.wf?.id;
  if (!id) return;
  const r = await api(`/api/workflows/${encodeURIComponent(id)}/measure?range=${ui.range}`);
  if (ui.wf?.id !== id) return;
  ui.wf.measure = r.ok ? r.data : null;
  const box = $('#wfMeasure');
  if (box) box.innerHTML = measureHtml(ui.wf.measure);
}

// The SKILL.md text and the problems, from the server; drawn without redrawing the form
let previewTimer = 0;
function previewSoon(ms = 350) {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(runPreview, ms);
}
async function runPreview() {
  if (!ui.wf) return;
  const r = await api('/api/workflows/preview', { method: 'POST', body: { workflow: ui.wf.draft, location: ui.wf.location } });
  if (!ui.wf) return;
  ui.wf.preview = r.ok ? r.data : null;
  showPreview();
}
const wfErrText = (e) => (I18N.en[`wfErr_${e}`] ? tr(`wfErr_${e}`) : e);
function showPreview() {
  const p = ui.wf?.preview;
  if (!p || ui.view !== 'workflows') return;
  const pre = $('#wfPreview');
  if (pre) pre.textContent = p.text || '';
  const errs = $('#wfErrors');
  if (errs) errs.innerHTML = p.errors.length ? `<div class="notice err"><span>${esc(tr('wfProblems'))}</span><span>${p.errors.map((e) => esc(wfErrText(e))).join(' · ')}</span></div>` : '';
  const btn = $('#wfSave');
  if (btn) btn.disabled = !!p.errors.length;
  const file = $('#wfFile');
  if (file && p.file) file.textContent = p.file;
}

function openWfSave() {
  const p = ui.wf?.preview;
  if (!p || p.errors.length) return;
  modal = { type: 'wfsave' };
  $('#modal').innerHTML = `<div class="overlay" data-overlay><section class="dlg toggle-dlg" role="alertdialog" aria-modal="true" aria-labelledby="dlgTitle">
    <div class="dlg-head"><h2 id="dlgTitle">${esc(tr(p.exists ? 'wfUpdateTitle' : 'wfCreateTitle', { name: ui.wf.draft.name }))}</h2></div>
    <div class="dlg-body">
      <p class="m0">${esc(tr(p.exists ? 'wfUpdateText' : 'wfCreateText'))}</p>
      <div class="diff"><div class="file-head"><span class="mono">${esc(p.file)}</span></div>
        <pre>${p.diff.map((l) => (l.t === '…' ? '<span class="d-gap">…</span>' : `<span class="d-${l.t === '-' ? 'del' : l.t === '+' ? 'add' : 'ctx'}">${esc(l.t)} ${esc(l.s)}</span>`)).join('\n')}</pre></div>
      <div class="dlg-foot">
        <button class="btn" type="button" data-act="close">${esc(tr('cancel'))}</button>
        <button class="btn btn-primary" type="button" data-act="doSaveWorkflow">${esc(tr('save'))}</button>
      </div></div></section></div>`;
}

async function doSaveWorkflow() {
  const p = ui.wf.preview;
  const r = await api('/api/workflows/save', { method: 'POST', body: { workflow: ui.wf.draft, location: ui.wf.location, hash: p.hash } });
  closeModal();
  if (r.status === 409) { toast(tr(r.data.error === 'not_workflow' ? 'wfErr_not_workflow' : 'wfConflict')); return previewSoon(0); }
  if (!r.ok) return toast(tr('errGeneric', { message: (r.data.errors || [r.data.error]).join(', ') }));
  toast(tr('wfSaved'));
  await loadInventory();
  const it = inv.items.find((i) => i.workflow && i.name === ui.wf.draft.name && (ui.wf.location === 'user' ? i.source === 'user' : i.owner === ui.wf.location));
  if (it) ui.wf.id = it.id;
  render();
  previewSoon(0);
}

// Typing changes the draft only; a change of type or check kind redraws the form
function onWfInput(el) {
  if (el.dataset.wf) {
    ui.wf[el.dataset.wf === 'location' ? 'location' : 'draft'] = el.dataset.wf === 'location' ? el.value : { ...ui.wf.draft, [el.dataset.wf]: el.value };
    return previewSoon();
  }
  const { list, i } = stepAt(el.dataset.wfp);
  const f = el.dataset.f;
  if (f === 'type') list[i] = newStep(el.value);
  else if (f.endsWith('.by')) { const key = f.split('.')[0]; list[i][key] = newCheck(el.value); }
  else if (f.includes('.')) { const [key, sub] = f.split('.'); list[i][key] = { ...list[i][key], [sub]: el.value }; }
  else list[i][f] = f === 'max' ? Number(el.value) : el.value;
  if ('structural' in el.dataset) renderWfEditor();
  previewSoon();
}

// ---------- runs of a workflow (from the session history, refreshed while the view is open) ----------
const fmtAgo = (iso) => {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return min < 60 ? tr('minutes', { n: min }) : tr('hours', { n: Math.floor(min / 60), m: min % 60 });
};
function stepLabel(s) {
  if (s.type === 'skill' || s.type === 'agent') return s.ref;
  const c = s.check || {};
  const what = c.by === 'script' ? c.run : c.by === 'human' ? c.ask : c.ref;
  return `${tr(s.type === 'loop' ? 'st_loop' : 'st_gate')} · ${tr(`by_${c.by}`)}${what ? `: ${what}` : ''}`;
}
// Each run on one line: a dot per step, coloured by how far it got; details in the tooltips
const RUN_DOT = { running: 'var(--accent)', waiting: 'var(--warn)', done: 'var(--ok)', stale: 'var(--muted)' };
function runsHtml() {
  const mine = runs.filter((r) => r.workflowId === ui.wf?.id);
  if (!mine.length) return `<p class="m0 small muted">${esc(tr('noRuns', { name: ui.wf?.draft.name || '' }))}</p>`;
  return mine.map((r) => {
    const state = `${tr(`rs_${r.state}`)}${r.result ? ` · ${r.result}` : ''}`;
    const where = [r.cwd, r.branch].filter(Boolean).join(' · ') || r.sid.slice(0, 8);
    const when = `${r.who === 'auto' ? tr('who_auto') : tr('who_human')} · ${tr('startedAgo', { t: fmtAgo(r.start) })}${r.state === 'stale' ? ` · ${tr('quietFor', { t: fmtAgo(r.last) })}` : ''}`;
    return `<div class="run2"><span class="st" style="background:${RUN_DOT[r.state] || 'var(--muted)'}" data-tip="${esc(state)}" aria-label="${esc(state)}"></span>
      ${stepDots(r)}
      <span class="when" data-tip="${esc(`${where}\n${when}`)}">${esc(Date.now() - Date.parse(r.start) < 86_400_000 ? fmtAgo(r.start) : fmtDay(r.start))}</span></div>`;
  }).join('');
}
// A run's steps as dots: shape by kind, colour by how far it got; the step and its state in the tooltip
const stepDots = (r) => `<span class="dots" role="img" aria-label="${esc(r.steps.map((x) => `${x.path} ${tr(`ss_${x.status}`)}`).join(', '))}">${r.steps.map((x, i) => `${i ? `<b class="${x.status === 'todo' ? '' : 'on'}"></b>` : ''}<i class="sd ${esc(x.type)} s-${esc(x.status)}" title="${esc(`${x.path} ${stepLabel(x)}${x.round ? ` \u00b7 ${tr('roundOf', { r: x.round })}` : ''} \u00b7 ${tr(`ss_${x.status}`)}`)}"></i>`).join('')}</span>`;
let runsTimer = 0;
async function loadRuns() {
  clearTimeout(runsTimer);
  const r = await api('/api/runs');
  if (r.ok) runs = r.data.runs;
  if (ui.view !== 'workflows') return;
  renderWfSide();
  const box = $('#wfRuns');
  if (box) box.innerHTML = runsHtml();
  runsTimer = setTimeout(loadRuns, 3000);
}

// ---------- running now: sessions inside a skill call ----------
function renderLiveSide() {
  const side = $('#side');
  if (!live) { side.innerHTML = `<div class="side-empty">${esc(tr('loading'))}</div>`; return; }
  // How many sessions are in each skill now, as a bar
  const count = new Map();
  for (const e of live) for (const c of new Set(e.calls.map((x) => x.name))) count.set(c, (count.get(c) || 0) + 1);
  const max = Math.max(1, ...count.values());
  side.innerHTML = `<nav class="side-list flows-side" aria-label="${esc(tr('vLive'))}"><section class="grp-wrap"><div class="grp" role="heading" aria-level="2">${esc(tr('liveBySkill'))}<span class="grow"></span><span class="n">${fmtN(count.size)}</span></div>
      <div class="grp-body">${[...count].sort((a, b) => b[1] - a[1]).map(([name, n]) => {
        const it = inv?.items.find((i) => (i.invoke || i.name) === name);
        return `<button class="row-btn" type="button" title="${esc(tr('nSessions', { n }))}"${it ? ` data-goto="${it.id}"` : ' disabled'}><span class="nm mono">${esc(name)}</span><span class="cbar live-bar"><i style="width:${(n / max) * 100}%"></i></span><span class="c">${fmtN(n)}</span></button>`;
      }).join('') || `<div class="side-empty">${esc(tr('liveNone'))}</div>`}</div></section></nav>`;
}

// One line per session: a colour bar for its state, where it runs, the skills called since the last
// prompt (the last one is in use), a workflow's step dots, and how long it has run.
function renderLive() {
  const box = $('#detail');
  if (!live) { box.innerHTML = `<div class="empty-d">${esc(tr('loading'))}</div>`; return; }
  const n = (st) => live.filter((e) => e.state === st).length;
  const legend = [['active', 'lvActive'], ['idle', 'lvIdle'], ['finished', 'rs_done']].map(([k, l]) => `<span><i class="st-${k}"></i>${esc(tr(l))}</span>`).join('');
  const head = `<div class="map-head"><h1>${esc(tr('vLive'))}</h1><span class="mark" data-tip="${esc(`${tr('liveHelp')}\n${tr('liveLong')}`)}">${INFO_ICON}</span>
      ${live.length ? `<span class="cnt"><span class="live"></span><strong>${fmtN(n('active'))}</strong>${esc(tr('lvActive'))}</span><span class="cnt"><strong>${fmtN(n('idle'))}</strong>${esc(tr('lvIdle'))}</span>
      <span class="grow"></span><div class="legend">${legend}</div>` : ''}</div>`;
  if (!live.length) { box.innerHTML = `<div class="flows-map">${head}<div class="empty-d">${esc(tr('liveNoneLong'))}</div></div>`; return; }
  const row = (e) => {
    const where = e.cwd ? e.cwd.split(/[\\/]/).pop() : e.sid.slice(0, 8);
    const who = e.who === 'auto' ? tr('who_auto') : tr('who_human');
    const state = tr(e.state === 'active' ? 'lvActive' : e.state === 'finished' ? 'rs_done' : 'lvIdle') + (e.state === 'finished' && e.run?.result ? ` · ${e.run.result}` : '');
    const chip = (c, i) => `${i ? wireHtml() : ''}${stopHtml(c.id ? kindOf(c.id) : 'skill', c.name, { id: c.id, now: i === e.calls.length - 1 })}`;
    return `<div class="sl st-${e.state}"><span class="bar" data-tip="${esc(state)}" aria-label="${esc(state)}"></span>
      <div class="who" title="${esc([e.cwd, e.branch, who].filter(Boolean).join(' · '))}"><span class="p">${esc(where)}</span><span class="b">${e.state === 'active' ? '<span class="live"></span>' : ''}${esc(e.branch || who)}</span></div>
      <div class="route wrap">${e.calls.map(chip).join('')}${e.run ? stepDots(e.run) : ''}</div>
      <div class="t" data-tip="${esc(`${tr('startedAgo', { t: fmtAgo(e.start) })} · ${who}`)}"><strong>${esc(fmtAgo(e.start))}</strong>${esc(e.state === 'idle' ? tr('quietFor', { t: fmtAgo(e.last) }) : state)}</div></div>`;
  };
  box.innerHTML = `<div class="flows-map">${head}<div class="lanes2">${live.map(row).join('')}</div></div>`;
}

// Every 3 seconds while the view is open; every 10 otherwise, for the count in the header
let liveTimer = 0;
async function loadLive() {
  clearTimeout(liveTimer);
  const r = await api('/api/live');
  if (r.ok) live = r.data.live;
  renderViews();
  if (ui.view === 'live') { renderSide(); renderDetail(); }
  if (ui.view === 'list' && !ui.sel && ui.mapMode !== 'tiles' && inv) renderDetail(); // lines of what runs now
  liveTimer = setTimeout(loadLive, ui.view === 'live' ? 3000 : 10000);
}

let usageTimer = 0;
async function loadUsage() {
  clearTimeout(usageTimer);
  const [r, m] = await Promise.all([api(`/api/usage?range=${ui.range}`), api(`/api/map?range=${ui.range}`)]);
  if (r.ok) usage = r.data;
  if (m.ok) cmap = m.data;
  renderSummary();
  renderSide();
  if (ui.view === 'list') renderDetail();
  if (ui.peek) renderPeek();
  // While the history is being read, check again soon
  if (usage?.progress?.running || usage?.calls?.some((b) => b.reading)) usageTimer = setTimeout(loadUsage, 1500);
}

// ---------- links ----------
// A linked item opens in the side panel, so the item you were looking at stays
// Links as a small graph: what mentions this on the left, what this mentions on the right.
// A node opens in the side panel, so the item you were looking at stays.
const REL_CAP = 6, REL_ROW = 36;
function relHtml(it) {
  const outIds = (inv.refs?.[it.id] || []).filter(byId);
  const inIds = Object.entries(inv.refs || {}).filter(([, ids]) => ids.includes(it.id)).map(([id]) => id).filter(byId);
  const head = `<h3>${esc(tr('t_rel'))} <span class="mark" data-tip="${esc(tr('refsHelp'))}">${INFO_ICON}</span></h3>`;
  if (!outIds.length && !inIds.length) return `<section class="panel">${head}<span class="muted small">—</span></section>`;
  const side = (ids) => ({ shown: ids.slice(0, REL_CAP), more: Math.max(0, ids.length - REL_CAP) });
  const L = side(inIds), R = side(outIds);
  const slots = (s) => s.shown.length + (s.more ? 1 : 0);
  const H = Math.max(slots(L), slots(R), 1) * REL_ROW;
  const node = (id) => { const t = byId(id); return stopHtml(t.kind, t.invoke || t.name, { id: t.id, title: `${tr(`k_${t.kind}`)} · ${t.source === 'user' ? tr('srcUser') : t.ownerLabel}` }); };
  const col = (s, cls) => `<div class="gcol ${cls}" style="height:${H}px">${s.shown.map(node).join('')}${s.more ? `<span class="gmore">+${s.more}</span>` : ''}</div>`;
  // Each wire runs from a node's middle to this item's middle; nodes sit at (i + .5) / n of the column
  const wire = (n, fromLeft) => `<svg class="gwire" width="40" height="${H}" viewBox="0 0 40 ${H}" aria-hidden="true">${Array.from({ length: n }, (_, i) => {
    const y = ((i + 0.5) * H) / n;
    return fromLeft ? `<path d="M0 ${y}C20 ${y} 20 ${H / 2} 40 ${H / 2}"/>` : `<path d="M0 ${H / 2}C20 ${H / 2} 20 ${y} 40 ${y}"/>`;
  }).join('')}</svg>`;
  return `<section class="panel rel">${head}
    <div class="graph-cap"><span>${esc(tr('refsIn'))}</span><span>${esc(tr('refsOut'))}</span></div>
    <div class="graph">${col(L, 'in')}${wire(slots(L), true)}${stopHtml(it.kind, it.invoke || it.name, { me: true })}${wire(slots(R), false)}${col(R, 'out')}</div>
  </section>`;
}

// ---------- switching off ----------
function actionHtml(it) {
  if (it.kind === 'skill' && it.source === 'user') {
    return `<span data-tip="${esc(tr('disableNote'))}"><button class="btn btn-danger" type="button" data-act="disable">${esc(tr('disable'))}</button></span>`;
  }
  if (it.source === 'plugin') {
    const p = inv.plugins.find((x) => x.key === it.owner);
    return `<span data-tip="${esc(tr('pluginNote'))}"><button class="btn${p?.enabled ? ' btn-danger' : ''}" type="button" data-toggle-plugin="${esc(it.owner)}">${esc(p?.enabled ? tr('pluginOff') : tr('pluginOn'))}</button></span>`;
  }
  if (it.kind === 'skill' && it.source === 'project') return `<span class="mark" data-tip="${esc(tr('projectNote'))}" aria-label="${esc(tr('projectNote'))}">${INFO_ICON}</span>`;
  return '';
}

function openDisable() {
  const it = byId(ui.sel);
  modal = { type: 'disable', id: it.id };
  $('#modal').innerHTML = `<div class="overlay" data-overlay><section class="dlg conflict-dlg" role="alertdialog" aria-modal="true" aria-labelledby="dlgTitle">
    <div class="dlg-head"><h2 id="dlgTitle">${esc(tr('disableTitle', { name: it.name }))}</h2></div>
    <div class="dlg-body">
      <p class="m0">${esc(tr('disableText'))}</p>
      <pre class="log">${esc(it.dir)}</pre>
      <div class="dlg-foot">
        <button class="btn" type="button" data-act="close">${esc(tr('cancel'))}</button>
        <button class="btn btn-primary" type="button" data-act="doDisable">${esc(tr('disable'))}</button>
      </div></div></section></div>`;
}

async function doDisable() {
  const r = await api(`/api/skills/${encodeURIComponent(modal.id)}/disable`, { method: 'POST' });
  closeModal();
  if (!r.ok) return toast(tr('errGeneric', { message: r.data.error || r.status }));
  toast(tr('disabled'));
  ui.sel = '';
  await loadInventory();
  loadUsage();
}

async function openToggle(key) {
  const r = await api(`/api/plugins/${encodeURIComponent(key)}/toggle-preview`);
  if (!r.ok) return toast(tr('errGeneric', { message: r.data.error || r.status }));
  const p = inv.plugins.find((x) => x.key === key);
  const counts = KINDS.map((k) => [k, inv.items.filter((i) => i.owner === key && i.kind === k).length]).filter(([, n]) => n).map(([k, n]) => `${tr(`k_${k}`)} ${n}`).join(' · ');
  modal = { type: 'toggle', key, ...r.data };
  $('#modal').innerHTML = `<div class="overlay" data-overlay><section class="dlg toggle-dlg" role="alertdialog" aria-modal="true" aria-labelledby="dlgTitle">
    <div class="dlg-head"><h2 id="dlgTitle">${esc(tr(r.data.on ? 'toggleOnTitle' : 'toggleOffTitle', { name: p?.name || key }))}</h2></div>
    <div class="dlg-body">
      <p class="m0">${esc(tr(r.data.on ? 'toggleOnText' : 'toggleOffText', { what: counts }))}</p>
      <div class="diff"><div class="file-head"><span class="mono">~/.claude/settings.json</span></div>
        <pre>${r.data.diff.map((l) => (l.t === '…' ? '<span class="d-gap">…</span>' : `<span class="d-${l.t === '-' ? 'del' : l.t === '+' ? 'add' : 'ctx'}">${esc(l.t)} ${esc(l.s)}</span>`)).join('\n')}</pre></div>
      <ul class="m0 hint muted"><li>${esc(tr('toggleCheck'))}</li><li>${esc(tr('toggleSnap'))}</li></ul>
      <div class="dlg-foot">
        <button class="btn" type="button" data-act="close">${esc(tr('cancel'))}</button>
        <button class="btn btn-primary" type="button" data-act="doToggle">${esc(tr(r.data.on ? 'pluginOn' : 'pluginOff'))}</button>
      </div></div></section></div>`;
}

async function doToggle() {
  const { key, hash, on } = modal;
  const r = await api(`/api/plugins/${encodeURIComponent(key)}/toggle`, { method: 'POST', body: { hash, on } });
  if (r.status === 409) { toast(tr('toggleConflict')); return openToggle(key); }
  closeModal();
  if (!r.ok) return toast(tr('errGeneric', { message: r.data.error || r.status }));
  toast(tr(on ? 'pluginTurnedOn' : 'pluginTurnedOff'));
  await loadInventory();
  loadUsage();
}

// Settings pane: put back what was switched off
function restoreHtml() {
  const r = modal.restore;
  if (!r) return `<h3>${esc(tr('restore'))}</h3><p>${esc(tr('loading'))}</p>`;
  return `<h3>${esc(tr('restore'))}</h3>
    <p>${esc(tr('restoreSkillsHelp'))}</p>
    ${r.skills.length ? `<div class="picks">${r.skills.map((e) => `<div class="pick"><span class="ttl mono">${esc(e.name)}</span><span class="small muted">${esc(new Date(e.at).toLocaleString(lang))}</span><button class="btn btn-sm" type="button" data-restore-skill="${esc(e.stored)}">${esc(tr('putBack'))}</button></div>`).join('')}</div>` : `<p>${esc(tr('nothingYet'))}</p>`}
    <p>${esc(tr('restoreWfHelp'))}</p>
    ${(r.workflows || []).length ? `<div class="picks">${r.workflows.map((x) => `<div class="pick"><span class="ttl mono">${esc(x.name)}</span><span class="small muted">${esc(x.location === 'user' ? '~/.claude' : x.location.split(/[\\/]/).pop())} \u00b7 ${esc(new Date(x.at).toLocaleString(lang))}</span><button class="btn btn-sm" type="button" data-restore-wf="${esc(x.snap)}">${esc(tr('putBack'))}</button></div>`).join('')}</div>` : `<p>${esc(tr('nothingYet'))}</p>`}
    <p>${esc(tr('restoreSnapsHelp'))}</p>
    ${r.snapshots.length ? `<div class="picks">${r.snapshots.map((x) => `<div class="pick"><span class="ttl mono">${esc(x.name)}</span><button class="btn btn-sm" type="button" data-restore-snap="${esc(x.name)}">${esc(tr('putBack'))}</button></div>`).join('')}</div>` : `<p>${esc(tr('nothingYet'))}</p>`}`;
}

async function loadRestore() {
  const [a, b] = await Promise.all([api('/api/disabled'), api('/api/snapshots')]);
  if (modal?.type !== 'settings') return;
  modal.restore = { skills: a.ok ? a.data.skills : [], snapshots: b.ok ? b.data.snapshots : [], workflows: b.ok ? b.data.skills || [] : [] };
  renderSettings();
}

async function restoreOne(kind, name) {
  const r = kind === 'skill'
    ? await api('/api/disabled/restore', { method: 'POST', body: { stored: name } })
    : kind === 'wf'
    ? await api(`/api/skill-snapshots/${encodeURIComponent(name)}/restore`, { method: 'POST' })
    : await api(`/api/snapshots/${encodeURIComponent(name)}/restore`, { method: 'POST' });
  if (r.status === 409) toast(tr('restoreExists'));
  else if (!r.ok) toast(tr('errGeneric', { message: r.data.error || r.status }));
  else toast(tr('restored'));
  await loadRestore();
  await loadInventory();
  loadUsage();
}

// ---------- projects ----------
async function openProjects() {
  modal = { type: 'projects', data: null, picked: new Set(), error: '' };
  renderProjects();
  const r = await api('/api/projects');
  if (modal?.type === 'projects' && r.ok) { modal.data = r.data; renderProjects(); }
}

function setupText(h) {
  const parts = [];
  if (h.calls) parts.push(tr(h.calls.ok ? 'llmDeclared' : 'llmBadDeclaration'));
  if (h.skills) parts.push(`.claude/skills ${h.skills}`);
  if (h.agents) parts.push(`agents ${h.agents}`);
  if (h.commands) parts.push(`commands ${h.commands}`);
  if (h.settings) parts.push('settings.json');
  if (h.mcp) parts.push('.mcp.json');
  parts.push(...h.docs);
  return parts.join(' · ');
}

function renderProjects() {
  const d = modal.data;
  const reg = d?.projects || [];
  const setupOf = new Map((d?.candidates || []).map((c) => [c.path, c.setup]));
  const open = (d?.candidates || []).filter((c) => !reg.some((p) => p.path === c.path));
  $('#modal').innerHTML = `<div class="overlay" data-overlay><section class="dlg projects-dlg" role="dialog" aria-modal="true" aria-labelledby="dlgTitle">
    <div class="dlg-head"><h2 id="dlgTitle">${esc(tr('projects'))}</h2><span class="grow"></span>
      <button class="icon-btn" type="button" data-act="close" aria-label="${esc(tr('close'))}">${closeIcon}</button></div>
    <div class="dlg-body">
      ${!d ? `<p>${esc(tr('loading'))}</p>` : `<h3>${esc(tr('projRegistered'))}</h3>
      ${reg.length ? `<p class="m0 muted hint">${esc(tr('projRemoveHelp'))}</p>
      <div class="cands">${reg.map((p) => {
        const setup = setupOf.get(p.path);
        return `<div class="cand"><span class="grow"><span class="mono">${esc(p.path)}</span><span class="small muted">${esc(setup ? setupText(setup) : p.calls ? setupText({ docs: [], calls: p.calls }) : '')}</span></span>
          <button class="btn btn-sm" type="button" data-unreg="${esc(p.path)}">${esc(tr('unregister'))}</button></div>`;
      }).join('')}</div>` : `<p class="m0 muted">${esc(tr('nothingYet'))}</p>`}
      ${agentRowsHtml(d.agents || [])}
      <h3>${esc(tr('projCandidates'))}</h3>
      <p class="m0 muted hint">${esc(tr('projectsHelp'))}</p>
      <div class="cands">
        ${open.map((c) => `<label class="cand"><input type="checkbox" data-cand="${esc(c.path)}"${modal.picked.has(c.path) ? ' checked' : ''}>
            <span class="grow"><span class="mono">${esc(c.path)}</span><span class="small muted">${esc(setupText(c.setup))}</span></span>
            <span class="small muted when">${esc(c.lastUsed ? fmtDay(c.lastUsed) : '')}</span></label>`).join('') || `<p class="muted m0">${esc(tr('noCandidates'))}</p>`}
        ${d.worktrees ? `<p class="small muted m0">${esc(tr('worktreesHidden', { n: d.worktrees }))}</p>` : ''}
      </div>`}
      <label class="field">${esc(tr('typePath'))}
        <span class="chips"><input id="projPath" class="mono" placeholder="/path/to/project" style="flex:1 1 auto"><button class="btn" type="button" data-act="addPath">${esc(tr('add'))}</button></span></label>
      ${modal.error ? `<p class="note err">${esc(modal.error)}</p>` : ''}
      <div class="dlg-foot">
        <button class="btn" type="button" data-act="close">${esc(tr('close'))}</button>
        <button class="btn btn-primary" type="button" data-act="regPicked"${modal.picked.size ? '' : ' disabled'}>${esc(tr('registerN', { n: modal.picked.size }))}</button>
      </div></div></section></div>`;
}

// OpenCode and Hermes: listed when their folders are there or they were taken off; each can be taken off the list and put back
function agentRowsHtml(agents) {
  const shown = agents.filter((a) => a.found || a.off);
  if (!shown.length) return '';
  return `<h3>${esc(tr('projAgents'))}</h3><p class="m0 muted hint">${esc(tr('projAgentsHelp'))}</p>
    <div class="cands">${shown.map((a) => `<div class="cand${a.off ? ' off' : ''}"><span class="grow"><span>${esc(tr(`ag_${a.agent}`))}${a.off ? ` <span class="badge">${esc(tr('off'))}</span>` : ''}</span><span class="small muted mono">${esc(a.runs)}</span></span>
      <button class="btn btn-sm" type="button" ${a.off ? `data-agent-on="${esc(a.agent)}">${esc(tr('agentOn'))}` : `data-agent-off="${esc(a.agent)}">${esc(tr('unregister'))}`}</button></div>`).join('')}</div>`;
}

/** Takes OpenCode or Hermes off the list, or puts it back. No file is deleted. */
async function setAgentOff(agent, off) {
  const cur = await api('/api/settings');
  if (!cur.ok) return toast(tr('errGeneric', { message: cur.status }));
  const list = new Set(cur.data.value.off || []);
  if (off) list.add(agent); else list.delete(agent);
  const r = await api('/api/settings', { method: 'PUT', body: { off: [...list] } });
  if (!r.ok) return toast(tr('errGeneric', { message: r.data?.error || r.status }));
  toast(tr(off ? 'agentOffDone' : 'agentOnDone', { agent: tr(`ag_${agent}`) }));
  if (modal?.type === 'projects') await openProjects();
  if (modal?.type === 'settings') { modal.agentRuns = r.data; renderSettings(); }
  await loadInventory();
  return loadUsage();
}

async function registerProjects(paths) {
  for (const p of paths) {
    const r = await api('/api/projects', { method: 'POST', body: { path: p } });
    if (!r.ok) { modal.error = tr(r.data.error === 'missing' ? 'errNoFolder' : 'errPath'); return renderProjects(); }
    if (r.data.project?.calls) toast(tr(r.data.project.calls.ok ? 'llmAdded' : 'llmBadDeclaration'));
  }
  closeModal();
  await loadInventory();
  loadUsage();
}

// ---------- summary and period ----------
// The period sits at the start of the summary bar: it sets the numbers shown there
const rangesHtml = () => `<div class="seg" role="group" aria-label="${esc(tr('period'))}">${RANGES.map((r) => `<button type="button" class="${ui.range === r ? 'on' : ''}" data-range="${r}" aria-pressed="${ui.range === r}">${esc(tr(`r_${r}`))}</button>`).join('')}</div>`;
function renderRanges() { renderSummary(); }
function renderSummary() {
  if (!inv) { $('#summary').innerHTML = ''; return; }
  const sum = usage?.sum;
  const pg = usage?.progress;
  const diags = inv.diags || [];
  const errs = diags.filter((d) => d.level === 'err').length;
  const warns = diags.filter((d) => d.level === 'warn').length;
  const right = pg?.running
    ? `<span class="note-r">${esc(tr('reading', { done: fmtN(pg.done), total: fmtN(pg.total) }))} <span class="progress"><i style="width:${pg.total ? (pg.done / pg.total) * 100 : 0}%"></i></span></span>`
    : `<span class="note-r">${esc(tr('readFiles', { n: fmtN(pg?.total || 0), t: pg?.at ? new Date(pg.at).toLocaleTimeString(lang) : '—' }))}</span>`;
  // Icon and number only; what the number is, and its breakdown, are in the tooltip
  const count = (icon, value, tip, cls = '') => `<span class="count${cls}" data-tip="${esc(tip)}" aria-label="${esc(tip.replace(/\n/g, ' · '))}">${icon}<strong>${value}</strong></span>`;
  $('#summary').innerHTML = rangesHtml() + (sum ? count(SUM_ICON.calls, fmtN(sum.calls), `${tr('calls')} (${tr(`r_${ui.range}`)})\n${tr('humanAuto', { h: fmtN(sum.human), a: fmtN(sum.auto) })}`)
    + count(SUM_ICON.tok, fmtTok(sum.tok), tr('kTokens'))
    + (usage.priced ? count(SUM_ICON.usd, fmtUsd(sum.usd), `${tr('about')} ${fmtUsd(sum.usd)}\n${usage.pricesAsOf ? tr('priceAsOf', { d: usage.pricesAsOf }) : tr('estimate')}`) : count(SUM_ICON.usd, '—', tr('noPricesShort')))
    + count(SUM_ICON.unused, fmtN(sum.unused), tr('unused'))
    + (errs + warns ? count(SUM_ICON.checks, fmtN(errs + warns), `${tr('checks')}\n${tr('errWarn', { e: errs, w: warns })}`, ' warn') : '')
    + right : right);
}

async function loadInventory() {
  const r = await api('/api/inventory');
  if (!r.ok) return toast(tr('errGeneric', { message: r.data.error || r.status }));
  inv = r.data;
  bodies.clear();
  ctxData.clear();
  if (ui.sel && !(byId(ui.sel) || PAGE_SEL.test(ui.sel))) ui.sel = '';
  render();
}

// ---------- events ----------
// Dropdown: pick a value, close outside clicks
document.addEventListener('click', (e) => {
  const pick = e.target.closest('[data-ms-pick]');
  for (const d of document.querySelectorAll('details.ms[open]')) if (!d.contains(e.target) || pick) d.open = false;
  for (const d of document.querySelectorAll('details.flt[open]')) if (!d.contains(e.target)) d.open = false;
  if (!pick) return;
  const ms = pick.closest('details.ms');
  const value = pick.dataset.msPick;
  const summary = ms.querySelector('summary');
  summary.textContent = pick.textContent.replace(/^\u2713/, '');
  for (const b of ms.querySelectorAll('[data-ms-pick]')) { const on = b === pick; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); b.querySelector('.mk').textContent = on ? '\u2713' : ''; }
  onPick(ms, value);
}, true);
document.addEventListener('input', (e) => {
  if (!e.target.matches?.('[data-ms-q]')) return;
  const ms = e.target.closest('.ms');
  const q = (msQuery[ms.dataset.ms] = e.target.value).toLowerCase();
  for (const b of ms.querySelectorAll('[data-ms-text]')) b.hidden = !b.dataset.msText.includes(q);
});
// What a pick does, by the dropdown it came from
function onPick(ms, value) {
  if (ms.dataset.pick === 'sort') { ui.sort = value; return renderSide(); }
  if (ui.wf && (ms.dataset.wf || ms.dataset.wfp)) return onWfInput({ dataset: ms.dataset, value, tagName: 'SELECT' });
}

document.addEventListener('click', async (e) => {
  const t = e.target.closest('button, a, [data-overlay]');
  if (!t) return;
  if (t.matches('[data-overlay]')) { if (e.target === t) closeModal(); return; }
  const d = t.dataset;
  if (t.id === 'settingsBtn') return openSettings();
  if (t.id === 'brand') { ui.view = 'list'; ui.sel = ''; ui.peek = null; return render(); }
  if (t.id === 'reloadBtn') { await loadInventory(); return loadUsage(); }
  if (t.id === 'projectsBtn') return openProjects();
  if (d.togglePlugin) return openToggle(d.togglePlugin);
  if (d.restoreSkill) return restoreOne('skill', d.restoreSkill);
  if (d.restoreSnap) return restoreOne('snap', d.restoreSnap);
  if (d.restoreWf) return restoreOne('wf', d.restoreWf);
  if (d.agentOff) return setAgentOff(d.agentOff, true);
  if (d.agentOn) return setAgentOff(d.agentOn, false);
  if (d.unreg) {
    await api('/api/projects', { method: 'DELETE', body: { path: d.unreg } });
    await openProjects();
    await loadInventory();
    return loadUsage();
  }
  // Links inside the side panel open in the side panel
  if (d.sel && t.closest('#peek')) return openPeek(d.sel);
  if (d.sel) { ui.sel = d.sel; renderSide(); return renderDetail(); }
  if (d.group) { ui.open[d.group] = !ui.open[d.group]; saveJson('docket-skills-open', ui.open); return renderSide(); }
  if (d.more) { ui.more[d.more] = !ui.more[d.more]; return renderSide(); }
  if (d.kind) { ui.kind = d.kind; return renderSide(); }
  if (d.range) {
    ui.range = d.range;
    renderRanges();
    await loadUsage();
    if (ui.view === 'flows') return loadFlows();
    if (ui.view === 'workflows' && ui.wf?.id) return loadMeasure();
    if (ui.view === 'workflows') return loadWfInfo();
    return;
  }
  if (d.view) {
    ui.view = d.view;
    ui.peek = null;
    renderPeek();
    if (ui.view === 'workflows') { loadRuns(); loadWfInfo(); }
    if (ui.view === 'live') loadLive();
    renderViews(); renderSide(); renderDetail();
    return ui.view === 'flows' ? loadFlows() : undefined;
  }
  if (d.flow) { ui.flow = d.flow; renderSide(); return renderDetail(); }
  if (d.goto) return openPeek(d.goto);
  if (d.mapmode) { ui.mapMode = d.mapmode; saveJson('docket-skills-map', ui.mapMode); cmAnimated = false; return renderDetail(); }
  if (d.wfopen) return openWorkflow(d.wfopen);
  if (d.add !== undefined && ui.wf) {
    const list = d.add ? stepAt(d.add).list[stepAt(d.add).i].steps : ui.wf.draft.steps;
    list.push(newStep('skill'));
    renderWfEditor();
    return previewSoon();
  }
  if (d.rm && ui.wf) { const { list, i } = stepAt(d.rm); list.splice(i, 1); renderWfEditor(); return previewSoon(); }
  if (d.mv && ui.wf) {
    const { list, i } = stepAt(d.mv);
    const j = i + Number(d.d);
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    renderWfEditor();
    return previewSoon();
  }
  if (d.copy) { try { await navigator.clipboard.writeText(d.copy); toast(tr('copied')); } catch { toast(d.copy); } return; }
  if (d.pane && modal?.type === 'settings') {
    modal.pane = d.pane;
    if (d.pane === 'restore') loadRestore();
    if (d.pane === 'agentRuns' && !modal.agentRuns) api('/api/settings').then((r) => { if (modal?.type === 'settings' && r.ok) { modal.agentRuns = r.data; renderSettings(); } });
    if (d.pane === 'prices' && !modal.prices) api('/api/prices').then((r) => { if (modal?.type === 'settings' && r.ok) { modal.prices = r.data; renderSettings(); } });
    return renderSettings();
  }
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
    case 'savePrices': return savePrices();
    case 'saveAgentRuns': return saveAgentRuns();
    case 'closePeek': return closePeek();
    case 'newWorkflow': return startWorkflow({ name: '', description: '', steps: [newStep('skill')] });
    case 'flowToWorkflow': {
      const f = flows?.flows.find((x) => flowKey(x) === ui.flow);
      if (!f) return;
      return startWorkflow({ name: f.draft.name, description: tr('wfFromFlowDesc', { steps: f.steps.map(nameOf).join(' → ') }), steps: f.steps.map((id) => ({ type: 'skill', ref: nameOf(id), note: '' })) });
    }
    case 'handToWorkflow': {
      // The steps its runs called, in that order; with no runs yet, the ones its text names
      const w = ui.wf?.draft;
      if (!w) return;
      const called = (ui.wf.measure?.steps || []).filter((x) => x.called);
      const steps = (called.length ? called : w.steps).map((x) => ({ type: x.type, ref: x.ref, note: '' }));
      return startWorkflow({ name: `${w.name}-flow`.slice(0, 64), description: tr('wfFromFlowDesc', { steps: steps.map((x) => x.ref).join(' → ') }), steps });
    }
    case 'saveWorkflow': return openWfSave();
    case 'doSaveWorkflow': return doSaveWorkflow();
    case 'peekToList': {
      ui.view = 'list'; ui.sel = ui.peek.id; ui.peek = null;
      return render();
    }
    case 'copyDraft': {
      const f = flows?.flows.find((x) => flowKey(x) === ui.flow);
      if (!f) return;
      try { await navigator.clipboard.writeText(f.draft.text); toast(tr('draftCopied')); } catch { toast(tr('errGeneric', { message: 'clipboard' })); }
      return;
    }
    case 'showMap': ui.sel = ''; renderSide(); return renderDetail();
    case 'mapChecks': ui.mapChecks = !ui.mapChecks; return renderDetail();
    case 'mapIdle': ui.mapIdle = !ui.mapIdle; return renderDetail();
    case 'mapSrc': if (!ui.mapOff.delete(d.src)) ui.mapOff.add(d.src); cmAnimated = false; return renderDetail();
    case 'mapRefs': ui.mapRefs = !ui.mapRefs; return renderDetail();
    case 'flowsAll': ui.flow = ''; renderSide(); return renderDetail();
    case 'wfAll': ui.wf = null; renderSide(); renderDetail(); return loadWfInfo();
    case 'wfEdit': ui.wfTab = 'edit'; renderWfEditor(); return previewSoon(0);
    case 'wfView': ui.wfTab = 'view'; renderWfEditor(); return loadMeasure();
    case 'disable': return openDisable();
    case 'doDisable': return doDisable();
    case 'doToggle': return doToggle();
    case 'regPicked': return registerProjects([...modal.picked]);
    case 'addPath': {
      const v = $('#projPath').value.trim();
      if (v) return registerProjects([v]);
      return;
    }
    default:
  }
});
// Folded sections remember being open; a description opens to full length on click
document.addEventListener('toggle', (e) => {
  const key = e.target.dataset?.fold;
  if (!key) return;
  if (e.target.open) ui.folds.add(key); else ui.folds.delete(key);
}, true);
document.addEventListener('click', (e) => { const d = e.target.closest?.('.desc'); if (d) d.classList.toggle('open'); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const openMs = document.querySelector('details.ms[open]');
  if (openMs) { openMs.open = false; openMs.querySelector('summary').focus(); return; }
  const openFlt = document.querySelector('details.flt[open]');
  if (openFlt) { openFlt.open = false; openFlt.querySelector('summary').focus(); return; }
  if (modal) closeModal();
  else if (ui.peek) closePeek();
});
document.addEventListener('input', (e) => {
  if (ui.wf && (e.target.dataset?.wf || e.target.dataset?.wfp)) return onWfInput(e.target);
  if (e.target.id !== 'q') return;
  ui.q = e.target.value;
  renderSide();
  // Rendering replaced the box: put the cursor back
  const q = $('#q');
  q.focus();
  q.setSelectionRange(q.value.length, q.value.length);
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'showOff') { ui.showOff = e.target.checked; renderSide(); }
  if (e.target.dataset.cand && modal?.type === 'projects') {
    if (e.target.checked) modal.picked.add(e.target.dataset.cand); else modal.picked.delete(e.target.dataset.cand);
    // Update the button only, so a path being typed below stays
    const b = $('[data-act="regPicked"]');
    b.disabled = !modal.picked.size;
    b.textContent = tr('registerN', { n: modal.picked.size });
  }
});

function render() {
  document.documentElement.lang = lang;
  renderHeader();
  renderViews();
  renderRanges();
  renderSummary();
  renderSide();
  renderDetail();
  renderPeek();
}

render();
loadInventory().then(() => { loadUsage(); loadLive(); });
