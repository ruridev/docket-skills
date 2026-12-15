// Runs web/app.js against a tiny fake DOM and the real API on the fake home: every view renders
// without throwing, and file text and names are escaped.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { startServer, writeTree, tmpDir, ROOT } from './helpers.js';
import { makeHome } from './fixtures.js';

let s;
let h;
before(async () => {
  h = makeHome();
  // A skill whose text tries to inject markup
  writeTree(h.claudeDir, { 'skills/evil/SKILL.md': '---\nname: evil\ndescription: <img src=x onerror=alert(1)>\n---\n<script>alert(1)</script>\n' });
  // A skill that calls two others: a workflow written by hand
  writeTree(h.claudeDir, { 'skills/ship/SKILL.md': '---\nname: ship\ndescription: Ship it.\n---\nRun /release-notes, then [create-pr](../create-pr/SKILL.md).\n' });
  // A Hermes skill and a run of it that an app recorded
  const agentDir = tmpDir('agents');
  writeTree(agentDir, {
    'opencode/skills/brief/SKILL.md': '---\nname: brief\ndescription: Brief.\n---\n',
    'hermes/skills/study-notes/SKILL.md': '---\nname: study-notes\ndescription: <b>Notes</b>\n---\n',
    // Two skills of one owner in the Agent Skills folder
    'agentskills/example-text-to-summary/SKILL.md': '---\nname: example-text-to-summary\ndescription: Summarize.\n---\n',
    'agentskills/example-text-to-title/SKILL.md': '---\nname: example-text-to-title\ndescription: Title.\n---\n',
    'hermes/runs/notes-app/r.jsonl': `${JSON.stringify({ type: 'docket-run', v: 1, app: 'notes-app', agent: 'hermes', skills: ['study-notes'], model: 'local', prompt: 'p', startedAt: new Date().toISOString() })}\n`,
  });
  s = await startServer({ claudeDir: h.claudeDir, claudeJson: h.claudeJson, agentDir });
  await s.call('/api/projects', { method: 'POST', body: { path: h.project } });
});
after(() => s.stop());

function fakeDom() {
  const els = new Map();
  const el = (id) => {
    if (!els.has(id)) els.set(id, { id, innerHTML: '', textContent: '', title: '', value: '', dataset: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, focus() {}, setSelectionRange() {} });
    return els.get(id);
  };
  const document = {
    documentElement: { lang: '', dataset: {} },
    querySelector: (sel) => (sel.startsWith('#') ? el(sel.slice(1)) : null),
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  return { document, els };
}

test('every view renders, and text from files is escaped', async () => {
  const { document, els } = fakeDom();
  const store = new Map();
  const asked = []; // the API paths the page asked for
  const pending = new Set(); // requests the page has not had an answer to yet
  const ctx = {
    document, console, URLSearchParams, setTimeout: () => 0, clearTimeout: () => {},
    navigator: { language: 'en' },
    localStorage: { getItem: (k) => (k === 'docket-token' ? s.token : store.get(k) ?? null), setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
    location: { reload() {} },
    fetch: (p, opts = {}) => { asked.push(p); const f = fetch(s.base + p, { ...opts, headers: { ...opts.headers, Cookie: s.cookie } }); pending.add(f); f.catch(() => {}).finally(() => pending.delete(f)); return f; },
    window: {},
  };
  ctx.window = ctx;
  ctx.window.docketTheme = { current: () => '', apply() {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'web', 'i18n.js'), 'utf8'), ctx);
  const app = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8')
    // let the test call into the app
    + '\nwindow.__t = { get usage() { return usage; }, ui, render, loadWfInfo, renderWfEditor, renderDetail, renderSide, loadInventory, loadUsage, loadFlows, openPeek, closePeek, startWorkflow, openWorkflow, onWfInput, runPreview, openWfSave, doSaveWorkflow, loadRuns, runsHtml, loadLive, onPick, pickOne, loadMeasure, measureHtml, openToggle, openProjects, registerProjects, openDisable, openSettings, renderSettings, get inv() { return inv; }, get modal() { return modal; }, setFlows(v) { flows = v; }, setLive(v) { live = v; } };';
  vm.runInContext(app, ctx);
  const t = ctx.window.__t;
  await t.loadInventory();
  await t.loadUsage();
  assert.ok(t.inv.items.length > 10);
  // A group's "!" says what is wrong and where
  t.renderSide();
  const tip = /class="badge err" data-tip="([^"]*)"/.exec(els.get('side').innerHTML)[1].split('\n');
  assert.equal(tip[0], '1 errors · 2 warnings');
  assert.deepEqual(tip.slice(1).sort(), ['broken: CLAUDE.md', 'no header: no-front', 'same name: create-pr']);

  // Nothing picked: the connection map, a lane per kind with a node per item
  assert.equal(t.ui.sel, '');
  t.renderDetail();
  assert.match(els.get('detail').innerHTML, /class="cm-lanes"/);
  assert.match(els.get('detail').innerHTML, /<button class="cn c-user[^"]*" type="button" data-goto="[0-9a-f]+" data-cn="[0-9a-f]+"/);
  assert.match(els.get('detail').innerHTML, /class="cn sub broken"/); // the CLAUDE.md @import whose file is missing
  // Or the skill map, one tile per skill, agent or command
  t.ui.mapMode = 'tiles';
  t.renderDetail();
  assert.match(els.get('detail').innerHTML, /class="tm"/);
  assert.match(els.get('detail').innerHTML, /class="tile src-user[^"]*" type="button" style="left:[\d.]+%;top:[\d.]+%;width:[\d.]+%;height:[\d.]+%"/);
  // Kind, sort and "show off" sit in the filter pop-up
  assert.match(els.get('side').innerHTML, /<details class="flt">/);

  for (const it of t.inv.items.filter((i) => i.kind !== 'hook')) {
    t.ui.sel = it.id;
    t.renderDetail();
  }
  // A group's startup context: asked for once, then drawn
  t.renderSide();
  assert.match(els.get('side').innerHTML, /data-sel="ctx:user"/);
  t.ui.sel = 'ctx:user';
  t.renderDetail();
  await new Promise((r) => setTimeout(r, 200));
  t.renderDetail();
  assert.match(els.get('detail').innerHTML, /Startup context[^]*CLAUDE\.md/);
  // The agents of a group side by side
  assert.match(els.get('side').innerHTML, /data-sel="agents:user"/);
  t.ui.sel = 'agents:user';
  t.renderDetail();
  assert.match(els.get('detail').innerHTML, /haiku[^]*Read, Bash\(git log:\*\)[^]*every tool/);
  t.ui.sel = 'hook:SessionStart';
  t.renderDetail();
  assert.match(els.get('detail').innerHTML, /banner\.js/);
  assert.match(els.get('detail').innerHTML, /Runs<\/span><code>none in 30 days/);
  for (const kind of ['all', 'skill', 'hook', 'mcp']) { t.ui.kind = kind; t.renderSide(); }
  t.ui.kind = 'all';
  t.ui.q = 'tidy';
  t.renderSide();
  assert.match(els.get('side').innerHTML, /tidy-up/);
  t.ui.q = '';

  // Escaping: the description and the file text stay text
  const evil = t.inv.items.find((i) => i.name === 'evil');
  t.ui.sel = evil.id;
  t.renderDetail();
  await new Promise((r) => setTimeout(r, 200)); // the body loads
  t.renderDetail();
  const html = els.get('detail').innerHTML + els.get('side').innerHTML;
  assert.ok(!html.includes('<img src=x') && !html.includes('<script>alert'));
  assert.match(els.get('detail').innerHTML, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

  // In the list, a node in the links graph opens in the side panel and leaves the detail as it is
  const notes = t.inv.items.find((i) => i.name === 'release-notes');
  t.ui.sel = notes.id; t.renderDetail();
  assert.match(els.get('detail').innerHTML, /class="graph"/);
  assert.match(els.get('detail').innerHTML, /<button class="stop k-skill" type="button" title="[^"]*" data-goto="[0-9a-f]{12}"><span class="ki k-skill"><svg[^]*?<\/svg><\/span><span class="stop-l">create-pr/);
  assert.ok(!/data-sel="[0-9a-f]{12}"[^>]*>[^<]*create-pr/.test(els.get('detail').innerHTML));

  // Dropdowns (no <select>): sorting by name, and a searchable list once it is long
  t.renderSide();
  assert.match(els.get('side').innerHTML, /<details class="ms" data-ms="sort"/);
  t.onPick({ dataset: { pick: 'sort' } }, 'name');
  assert.equal(t.ui.sort, 'name');
  const many = Array.from({ length: 12 }, (_, i) => ({ value: `v${i}`, text: `Item ${i}` }));
  const dd = t.pickOne('k', many, 'v3', 'data-x="1"', 'Things');
  assert.match(dd, /data-ms-q/, 'a search box for long lists');
  assert.match(dd, /<summary aria-label="Things" title="Item 3">Item 3<\/summary>/);
  assert.match(dd, /aria-selected="true" class="on" data-ms-pick="v3"/);
  assert.match(t.pickOne('k', many.slice(0, 3), 'v1', '', 'Few', true), /class="ms-static"/, 'disabled: plain text');

  // Workflow candidates view (the fake home has no history: an empty list, no errors)
  t.ui.view = 'flows';
  await t.loadFlows();
  t.renderSide(); t.renderDetail();
  assert.match(els.get('side').innerHTML, /To automate/);
  // With candidates: an overview of routes, and one candidate on its own page
  const ids = ['release-notes', 'create-pr'].map((n) => t.inv.items.find((i) => i.name === n).id);
  t.setFlows({ flows: [
    { steps: ids, sessions: 5, human: 3, inside: 1, mixed: 1, kind: 'human', last: '2026-01-02T00:00:00Z', draft: { name: 'notes-pr', text: '<b>draft</b>' } },
    { steps: [...ids].reverse(), sessions: 4, human: 0, inside: 4, mixed: 0, kind: 'inside', last: '2026-01-02T00:00:00Z', madeAs: { id: 'x', name: 'made-one' }, draft: { name: 'pr-notes', text: '' } },
  ] });
  t.ui.flow = '';
  t.renderSide(); t.renderDetail();
  assert.equal((els.get('detail').innerHTML.match(/<button class="lane/g) || []).length, 2);
  assert.match(els.get('detail').innerHTML, /class="lane auto"/);
  t.ui.flow = ids.join('>');
  t.renderDetail();
  assert.match(els.get('detail').innerHTML, /data-act="flowToWorkflow"/);
  assert.match(els.get('detail').innerHTML, /&lt;b&gt;draft&lt;\/b&gt;/);
  t.ui.flow = [...ids].reverse().join('>');
  t.renderDetail();
  assert.match(els.get('detail').innerHTML, /data-wfopen="x"/);
  // The same stop as on the workflow and running pages
  assert.match(els.get('detail').innerHTML, /class="stop k-skill lg" type="button" data-goto="[0-9a-f]{12}"><span class="ki k-skill"><svg[^]*?<\/svg><\/span><span class="stop-l">release-notes/);
  t.ui.flow = '';
  await t.loadFlows();

  // A step opens in the side panel; the flows screen stays as it is
  const notesId = t.inv.items.find((i) => i.name === 'release-notes').id;
  t.openPeek(notesId);
  assert.equal(t.ui.view, 'flows');
  assert.match(els.get('peek').innerHTML, /release-notes/);
  assert.equal(els.get('peek').hidden, false);
  assert.match(els.get('peek').innerHTML, /data-goto="[0-9a-f]{12}"><span class="ki k-skill"><svg[^]*?<\/svg><\/span><span class="stop-l">create-pr/);
  assert.ok(!/data-act="disable"/.test(els.get('peek').innerHTML), 'no switch-off button in the side panel');
  t.closePeek();
  assert.equal(els.get('peek').hidden, true);
  t.ui.view = 'list';

  // Workflow editor: build one, see the SKILL.md, save it
  t.startWorkflow({ name: 'notes-flow', description: 'Release notes, then a PR.', steps: [{ type: 'skill', ref: 'release-notes', note: '' }] });
  assert.match(els.get('detail').innerHTML, /data-wf="name"/);
  t.ui.wf.draft.steps.push({ type: 'skill', ref: 'create-pr', note: '' });
  // Turning step 2 into a loop gives it a check and one step inside
  t.onWfInput({ dataset: { wfp: '2', f: 'type', structural: '' }, value: 'loop' });
  assert.equal(t.ui.wf.draft.steps[1].type, 'loop');
  assert.match(els.get('detail').innerHTML, /data-wfp="2\.1"/);
  t.onWfInput({ dataset: { wfp: '2', f: 'until.run' }, value: 'npm test' });
  await t.runPreview();
  assert.deepEqual(t.ui.wf.preview.errors, []);
  assert.match(t.ui.wf.preview.text, /until this check is PASS: run `npm test`/);
  t.openWfSave();
  assert.match(els.get('modal').innerHTML, /notes-flow/);
  await t.doSaveWorkflow();
  assert.ok(fs.existsSync(path.join(h.claudeDir, 'skills', 'notes-flow', 'SKILL.md')));
  assert.ok(t.ui.wf.id, 'the saved workflow is now open for editing');
  // Its runs panel: none yet, and it says how to start one
  await t.loadRuns();
  assert.match(t.runsHtml(), /notes-flow/);
  // Its page: the steps as a pipeline (the repeat as a box), no runs yet, a before/after once it has 2 skill steps
  t.ui.wfTab = 'view';
  t.renderDetail();
  await t.loadMeasure();
  assert.equal(t.ui.wf.measure.stats.runs, 0);
  assert.equal(t.ui.wf.measure.chainable, true);
  assert.match(els.get('detail').innerHTML, /data-act="wfEdit"/);
  const page = t.measureHtml(t.ui.wf.measure);
  assert.match(page, /notes-flow/);
  assert.match(page, /class="loopbox"/);
  assert.match(page, /class="stop k-skill lg" type="button" title="release-notes" data-goto="[0-9a-f]{12}"><span class="ki k-skill"><svg[^]*?<\/svg><\/span><span class="stop-l">release-notes/);
  // Where runs stopped is a number on the node
  const stuck = t.measureHtml({ ...t.ui.wf.measure, stats: { ...t.ui.wf.measure.stats, runs: 3, results: { PASS: 1, FAIL: 2, BLOCKED: 0, STOPPED: 0, stale: 0, active: 0 }, trouble: [{ path: '2.1', type: 'skill', ref: 'create-pr', fail: 2, blocked: 0 }] } });
  assert.match(stuck, /<span class="hot" data-tip="[^"]*FAIL 2">2<\/span>/);
  assert.match(stuck, /<strong>33%<\/strong><span>PASS rate/);
  // Nothing open: the overview lists it with its step shapes
  t.ui.wf = null;
  asked.length = 0;
  await t.loadWfInfo();
  assert.deepEqual(asked, ['/api/workflows?range=30d'], 'one request for every workflow');
  t.renderWfEditor();
  assert.match(els.get('detail').innerHTML, /<button class="lane named" type="button" data-wfopen="[0-9a-f]{12}"><span class="nm">notes-flow/);
  assert.match(els.get('side').innerHTML, /class="ki k-loop"/);
  // Written by hand: listed in its own group, opened read-only with runs and measure only
  t.renderSide();
  assert.match(els.get('side').innerHTML, /Written by hand[\s\S]*data-wfopen="[0-9a-f]{12}"><span class="nm mono">ship/);
  const ship = t.inv.items.find((i) => i.name === 'ship');
  await t.openWorkflow(ship.id);
  assert.equal(t.ui.wf.hand, true);
  await t.loadMeasure();
  const d = els.get('detail').innerHTML;
  assert.ok(!/data-act="wfEdit"/.test(d), 'no edit button');
  assert.match(d, /data-act="handToWorkflow"/);
  assert.match(els.get('wfMeasure').innerHTML, /release-notes: mentioned only/);
  const reached = t.measureHtml({ ...t.ui.wf.measure, steps: t.ui.wf.measure.steps.map((x, i) => ({ ...x, called: i ? 0 : 3 })), stats: { ...t.ui.wf.measure.stats, runs: 4, reached: 3 } });
  assert.match(reached, /<strong>75%<\/strong><span>Runs that reached a step/);
  assert.match(reached, /class="hot calls"[^>]*>3\/4</);
  t.ui.view = 'list';

  // Running now: nothing in the fake home, and the view still draws
  t.ui.view = 'live';
  await t.loadLive();
  assert.match(els.get('detail').innerHTML, /No session is using a skill|liveNoneLong/);
  assert.match(els.get('views').innerHTML, /data-view="live"/);
  // A session on a line: its state as a colour, the skill in use marked, a workflow's step dots
  const notesItem = t.inv.items.find((i) => i.name === 'release-notes');
  t.setLive([{ sid: 'abcdef123456', cwd: '/tmp/app', branch: 'main', who: 'human', start: new Date().toISOString(), last: new Date().toISOString(), state: 'active',
    calls: [{ id: notesItem.id, name: '<b>x</b>' }, { id: notesItem.id, name: 'release-notes' }], run: { steps: [{ path: '1', type: 'skill', ref: 'release-notes', status: 'current' }] } }]);
  t.renderSide(); t.renderDetail();
  const lv = els.get('detail').innerHTML;
  assert.match(lv, /class="sl st-active"/);
  assert.match(lv, /class="stop k-skill now" type="button" data-goto="[0-9a-f]{12}"><span class="ki k-skill"><svg[^]*?<\/svg><\/span><span class="stop-l">release-notes/);
  assert.match(lv, /class="sd skill s-current"/);
  assert.ok(lv.includes('&lt;b&gt;x&lt;/b&gt;') && !lv.includes('<b>x</b>'));
  assert.match(els.get('side').innerHTML, /<span class="nm mono">release-notes/);
  t.ui.view = 'list';

  // Dialogs
  await t.openToggle('tidy@acme');
  assert.match(els.get('modal').innerHTML, /tidy@acme&quot;: false|tidy@acme": false/);
  t.ui.sel = t.inv.items.find((i) => i.source === 'user' && i.name === 'release-notes').id;
  t.openDisable();
  assert.match(els.get('modal').innerHTML, /release-notes/);
  await t.openProjects();
  // A registered project is listed with a button that takes it off the list, not as a candidate
  assert.match(els.get('modal').innerHTML, /data-unreg="[^"]*shop"/);
  assert.doesNotMatch(els.get('modal').innerHTML, /data-cand="[^"]*shop"/);
  // OpenCode and Hermes, whose folders are there, each with a way off the list
  assert.match(els.get('modal').innerHTML, /Other agents[^]*data-agent-off="opencode"[^]*data-agent-off="hermes"/);
  // A Hermes skill: its own group, and its runs say which agent ran them
  await t.loadUsage();
  t.ui.view = 'list';
  t.ui.sel = t.inv.items.find((i) => i.source === 'hermes').id;
  t.ui.folds.add('runTok');
  t.renderSide();
  assert.match(els.get('side').innerHTML, /data-group="hermes"/);
  assert.match(els.get('side').innerHTML, /data-group="opencode"/);
  t.renderDetail();
  assert.match(els.get('detail').innerHTML, /<td>Hermes<\/td><td>notes-app<\/td>/);
  assert.ok(!els.get('detail').innerHTML.includes('<b>Notes</b>'));

  // Declared LLM call records: in the project's group, the calls by skill, one skill, and the section on a linked skill's page
  const at = new Date().toISOString();
  const rec = (e) => ({ id: Math.random().toString(16).slice(2, 18), t: at, ms: 1200, client: '<b>svc</b>', model: 'local', path: '/v1/chat/completions', status: 200, tokensIn: 10, tokensOut: 5, ...e });
  // Each call as an OTLP/JSON trace request with OpenTelemetry's standard attributes
  const attr = (key, v) => (v === undefined ? null : { key, value: typeof v === 'number' ? { intValue: String(v) } : { stringValue: v } });
  const trace = (c) => ({ resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ scope: {}, spans: [{
    traceId: c.run ?? 'f'.repeat(32), spanId: c.id, ...(c.run && { parentSpanId: '00f067aa0ba902b7' }), kind: 3,
    startTimeUnixNano: `${BigInt(Date.parse(c.t) - c.ms) * 1_000_000n}`, endTimeUnixNano: `${BigInt(Date.parse(c.t)) * 1_000_000n}`,
    attributes: [attr('gen_ai.request.model', c.model), attr('gen_ai.prompt.name', c.skillName), attr('gen_ai.prompt.version', c.skillVersion), attr('url.path', c.path),
      attr('http.response.status_code', c.status), attr('user_agent.original', c.client), attr('gen_ai.usage.input_tokens', c.tokensIn), attr('gen_ai.usage.output_tokens', c.tokensOut)].filter(Boolean),
    status: c.status >= 400 ? { code: 2 } : {},
  }] }] }] });
  const calls = [rec({ skill: 'example-text-to-summary', skillName: 'example-text-to-summary', skillVersion: 'sha256:0123456789abcdef', run: 'r1' }), rec({ skill: 'example-text-to-summary@next', skillName: 'example-text-to-summary', skillLabel: 'next', skillVersion: 'sha256:fedcba9876543210', status: 500, run: 'r1' }), rec({ skill: 'example-text-to-tags', skillName: 'example-text-to-tags' }), rec({ path: '/tokenize' }), rec({ path: undefined })];
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const llmDir = tmpDir('calls-project');
  writeTree(llmDir, { 'call-records.json': { format: 'otlp-json', files: ['data/calls-*.jsonl'] }, [`data/calls-${day}.jsonl`]: calls.map((c) => JSON.stringify(trace(c))).join('\n') + '\n' });
  await t.openProjects();
  await t.registerProjects([llmDir]);
  for (let i = 0; i < 40 && t.usage?.calls?.[0]?.total?.calls !== 4; i++) { await t.loadUsage(); await new Promise((r) => setTimeout(r, 50)); }
  assert.equal(t.usage.calls[0].total.calls, 4);
  const bdir = t.usage.calls[0].dir;
  t.ui.sel = '';
  t.ui.open[`p:${bdir}`] = true;
  t.ui.open.agentskills = true;
  t.renderSide();
  const side = els.get('side').innerHTML;
  assert.match(side, /LLM calls 4/);
  assert.match(side, /data-group="agentskills"[^]*<div class="sub mono">example-<\/div>[^]*example-text-to-summary/, 'the Agent Skills folder grouped by prefix');
  assert.ok(side.includes(`data-sel="llm:${bdir}|@example-text-to-tags"`));
  t.ui.sel = `llm:${bdir}|`;
  t.renderDetail();
  let bp = els.get('detail').innerHTML;
  assert.match(bp, /Calls by skill/);
  assert.match(bp, /<tr class="grp-row"><th colspan="10" class="mono">example-<\/th><\/tr>/);
  assert.match(bp, /\(no skill\)/);
  assert.match(bp, /Token counting: 1 requests/);
  assert.match(bp, /example-text-to-tags<\/button> <span class="muted small"[^>]*>no SKILL\.md/);
  assert.ok(bp.includes('&lt;b&gt;svc&lt;/b&gt;') && !bp.includes('<b>svc</b>'), 'a client name is escaped');
  t.ui.sel = `llm:${bdir}|@example-text-to-summary`;
  t.ui.folds.add('llmVersions');
  t.renderDetail();
  bp = els.get('detail').innerHTML;
  assert.match(bp, /Open SKILL\.md/);
  assert.match(bp, /<td title="sha256:fedcba9876543210">fedcba98<\/td><td>1<\/td>/);
  assert.match(bp, /<td title="sha256:0123456789abcdef">01234567<\/td><td>1<\/td>/);
  assert.match(bp, /1 runs · 2 calls per run/);
  // The skill's own page has an LLM calls section, and its calls count in the list
  const own = t.inv.items.find((i) => i.source === 'agentskills' && i.name === 'example-text-to-summary');
  t.ui.sel = own.id;
  t.renderDetail();
  assert.match(els.get('detail').innerHTML, /class="llm-sec"[^]*LLM calls[^]*50%/);
  t.renderSide();
  assert.match(els.get('side').innerHTML, new RegExp(`data-sel="${own.id}"[^]*?class="cbar" data-tip="Calls 2"`));

  t.openSettings();
  for (const pane of ['theme', 'lang', 'prices', 'agentRuns', 'restore', 'account']) { t.modal.pane = pane; t.modal.prices = { models: {} }; t.modal.restore = { skills: [], snapshots: [] }; t.modal.agentRuns = { value: { opencodeRuns: '"><x>', hermesRuns: '' }, defaults: { opencode: '/tmp/oc', hermes: '/tmp/h' } }; t.renderSettings(); }
  t.modal.pane = 'agentRuns';
  t.renderSettings();
  assert.ok(!els.get('modal').innerHTML.includes('"><x>'), 'a folder setting is escaped');
  // The page's last requests (such as the signed-in name) end before the server stops
  while (pending.size) await Promise.allSettled([...pending]);
});
