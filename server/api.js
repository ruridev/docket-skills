// The signed-in API. index.js has already checked the Host, Origin, header and session.
import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR, CLAUDE_JSON, DATA_DIR, AGENT_RUNS } from './paths.js';
import { Projects, Settings, OFFABLE, readJson } from './store.js';
import { AgentRuns, agentSkills } from './agentruns.js';
import { CallRecords, declaration } from './callrecords.js';
import { scan, bodyOf, idOf } from './scan.js';
import { UsageIndex, summarize } from './usage.js';
import { diagnose, relations, handWorkflows, startupContext } from './checks.js';
import { findFlows, draftSkill } from './flows.js';
import { daysOf } from './usage.js';
import { buildRuns, flatSteps } from './runs.js';
import { buildLive, openRuns } from './live.js';
import { mapEdges } from './map.js';
import { measure, reachedStep } from './measure.js';
import { normalize, parse as parseWorkflow, render as renderWorkflow, preview as previewWorkflow, save as saveWorkflow, snapshotList as workflowSnapshots, snapshotRestore as restoreWorkflowSnapshot } from './workflow.js';
import { disableSkill, restoreSkill, disabledList, togglePreview, toggleApply, snapshotList, snapshotRestore } from './disable.js';
import { loadPrices, validatePrices, savePrices, dollars } from './price.js';

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const count = (dir, test) => { try { return fs.readdirSync(dir).filter((f) => test(path.join(dir, f), f)).length; } catch { return 0; } };

/** What a folder holds for Claude Code, e.g. { skills: 12, agents: 2, docs: ['CLAUDE.md'] }, or null for nothing. */
export function setupOf(dir) {
  const c = path.join(dir, '.claude');
  const found = {
    skills: count(path.join(c, 'skills'), (p) => fs.existsSync(path.join(p, 'SKILL.md'))),
    agents: count(path.join(c, 'agents'), (p, f) => f.endsWith('.md')),
    commands: count(path.join(c, 'commands'), () => true),
    settings: fs.existsSync(path.join(c, 'settings.json')),
    mcp: fs.existsSync(path.join(dir, '.mcp.json')),
    docs: ['CLAUDE.md', 'AGENTS.md'].filter((f) => fs.existsSync(path.join(dir, f))),
  };
  // LLM call records it declares in call-records.json
  const d = declaration(dir);
  if (d) found.calls = d.error ? { error: d.error, format: d.format, version: d.version } : { ok: true };
  const any = found.skills || found.agents || found.commands || found.settings || found.mcp || found.docs.length || found.calls;
  return any ? found : null;
}

/**
 * Folders Claude Code was opened in (~/.claude.json "projects") that hold Claude Code files. A git
 * worktree (.git is a file) is left out: it has the same files as the repository it came from.
 */
export function projectCandidates({ claudeDir, claudeJson, registered }) {
  const known = Object.keys(readJson(claudeJson, {}).projects || {});
  const taken = new Set(registered);
  let worktrees = 0;
  const out = [];
  for (const p of known) {
    if (!path.isAbsolute(p) || !isDir(p)) continue;
    let real;
    try { real = fs.realpathSync(p); } catch { continue; }
    try { if (fs.statSync(path.join(real, '.git')).isFile()) { worktrees++; continue; } } catch { /* not a git folder */ }
    const setup = setupOf(real);
    if (!setup) continue;
    // Claude Code keeps each folder's sessions in projects/<path with every non-alphanumeric as ->
    let last = 0;
    try { last = fs.statSync(path.join(claudeDir, 'projects', p.replace(/[^A-Za-z0-9]/g, '-'))).mtimeMs; } catch { /* never */ }
    if (!out.some((x) => x.path === real)) out.push({ path: real, setup, lastUsed: last ? new Date(last).toISOString() : null, registered: taken.has(real) });
  }
  out.sort((a, b) => (b.lastUsed || '').localeCompare(a.lastUsed || ''));
  return { candidates: out, worktrees };
}

export function createApi({ readBody, claudeDir = CLAUDE_DIR, claudeJson = CLAUDE_JSON, dataDir = DATA_DIR, agentRoots = AGENT_RUNS } = {}) {
  const projects = new Projects(dataDir);
  const settings = new Settings(dataDir);
  // The runs folders of OpenCode and Hermes: the setting, or each agent's own place
  // An agent taken off the list (Settings off) has no folder: nothing is read from it
  const runsDir = (agent) => settings.value[`${agent}Runs`] || agentRoots[agent];
  const roots = () => ({ opencode: settings.isOff('opencode') ? null : runsDir('opencode'), hermes: settings.isOff('hermes') ? null : runsDir('hermes') });
  const agentRuns = new AgentRuns({ dataDir, roots });
  agentRuns.update();
  // LLM call records, from each added project that declares them (call-records.json)
  const callSources = new Map();
  const callList = () => {
    const dirs = projects.all().map((p) => p.path).filter((dir) => declaration(dir));
    for (const dir of callSources.keys()) if (!dirs.includes(dir)) callSources.delete(dir);
    for (const dir of dirs) if (!callSources.has(dir)) { const c = new CallRecords({ dataDir, dir, id: idOf('calls', dir) }); callSources.set(dir, c); c.update(); }
    return [...callSources.values()];
  };
  callList();
  // A project with what it declares about call records, for the page
  // OpenCode and Hermes for the projects dialog: on or taken off the list, and whether their folders are there
  const agentList = () => OFFABLE.map((agent) => {
    const runs = runsDir(agent);
    const skills = agent === 'hermes' ? path.join(path.dirname(runs), 'skills') : settings.value.opencodeSkills || agentRoots.opencodeSkills;
    return { agent, off: settings.isOff(agent), runs, skills, found: isDir(runs) || isDir(skills) };
  });
  const withCalls = (p) => { const d = declaration(p.path); return d ? { ...p, calls: d.error ? { error: d.error, format: d.format, version: d.version } : { ok: true } } : p; };
  let last = null; // the latest scan, for looking items up by id
  const usage = new UsageIndex({ claudeDir, dataDir });
  usage.update(); // the first read of the session history starts with the server
  // Read what is new when the screen asks, at most every 20 seconds (3 for the live run view: a read
  // of what was added is a few tens of milliseconds)
  const freshen = (ms = 20_000) => { if (!usage.progress.running && Date.now() - Date.parse(usage.progress.at || 0) > ms) return usage.update(); return null; };

  // When a session's conversation last moved (its last user or assistant line), from the usage index
  const mtimeOf = (file) => (file && Date.parse(usage.files[file]?.lastAt || '')) || 0;

  const rescan = () => {
    const r = scan({ claudeDir, claudeJson, projects: projects.all() });
    const hand = handWorkflows(r.items);
    // A skill whose runs hardly ever call what its text names only mentions them (see also, not this one…)
    const asRuns = new Map([...hand].map(([id, h]) => [id, { hand: true, steps: h.steps.map((x) => ({ type: x.kind, ref: x.ref })) }]));
    const runs = buildRuns({ totals: usage.totals, items: r.items, workflows: asRuns, mtimeOf, perWorkflow: Infinity });
    for (const id of asRuns.keys()) {
      const mine = runs.filter((x) => x.workflowId === id);
      if (mine.length >= 10 && mine.filter(reachedStep).length < mine.length * 0.05) hand.delete(id);
    }
    for (const it of r.items) if (hand.has(it.id)) it.handWorkflow = true;
    // The agents' own skills: OpenCode's skills folder, and Hermes' next to its runs folder, in the
    // Hermes home. They are listed and counted, but are not part of Claude Code's setup: the checks,
    // maps and workflows leave them out.
    const agents = [
      ...(settings.isOff('opencode') ? [] : agentSkills(settings.value.opencodeSkills || agentRoots.opencodeSkills, 'opencode')),
      ...(settings.isOff('hermes') ? [] : agentSkills(path.join(path.dirname(runsDir('hermes')), 'skills'), 'hermes')),
      ...agentSkills(settings.value.agentSkills || agentRoots.agentSkills, 'agentskills'),
    ];
    last = { ...r, agents, diags: diagnose(r.items, r.plugins), refs: relations(r.items), hand, at: new Date().toISOString() };
    return last;
  };
  // A workflow written by hand, in the shape runs.js and measure.js read: its steps as its text names them
  const handOf = (it) => {
    const h = it?.handWorkflow && (last || rescan()).hand.get(it.id);
    return h ? { name: it.name, description: it.description || '', hand: true, pick: h.pick, steps: h.steps.map((x) => ({ type: x.kind, ref: x.ref })) } : null;
  };
  const all = (l) => [...l.items, ...l.agents];
  const find = (id) => all(last || rescan()).find((i) => i.id === id) || all(rescan()).find((i) => i.id === id);

  return async function api(req, url) {
    const parts = url.pathname.split('/').filter(Boolean).slice(1); // after "api"
    const m = req.method;

    if (parts[0] === 'inventory' && m === 'GET') {
      const r = rescan();
      return { status: 200, body: { items: all(r), plugins: r.plugins, diags: r.diags, refs: r.refs, projects: projects.all().map(withCalls), scannedAt: r.at } };
    }

    // What loads before the first prompt: in any folder (owner=user) or in a registered project
    if (parts[0] === 'context' && parts.length === 1 && m === 'GET') {
      const owner = url.searchParams.get('owner') || 'user';
      const project = owner === 'user' ? null : projects.all().find((p) => p.path === owner)?.path;
      if (owner !== 'user' && !project) return { status: 404, body: { error: 'not_found' } };
      freshen();
      const c = startupContext({ items: (last || rescan()).items, claudeDir, project });
      const firsts = Object.entries(usage.totals.first || {})
        .filter(([cwd]) => !project || cwd === project || cwd.startsWith(project + path.sep))
        .flatMap(([, l]) => l.map((x) => x.tok)).sort((a, b) => a - b);
      const measured = firsts.length ? { median: firsts[Math.floor(firsts.length / 2)], n: firsts.length } : null;
      return { status: 200, body: { ...c, measured, progress: usage.progress } };
    }

    // Only ids from the scan are accepted, never a path: the API can't be pointed at other files.
    if (parts[0] === 'items' && parts[1] && m === 'GET') {
      const it = find(parts[1]);
      if (!it) return { status: 404, body: { error: 'not_found' } };
      return { status: 200, body: { item: it, body: bodyOf(it) } };
    }

    if (parts[0] === 'usage' && parts.length === 1 && m === 'GET') {
      freshen();
      agentRuns.freshen();
      for (const c of callList()) c.freshen();
      const range = ['7d', '30d', '90d', 'all'].includes(url.searchParams.get('range')) ? url.searchParams.get('range') : '30d';
      const prices = loadPrices(dataDir);
      const items = all(last || rescan());
      const s = summarize({ totals: usage.totals, items, range, prices, dollars, skillUsage: readJson(claudeJson, {}).skillUsage, open: openRuns(usage.files), agentRuns: agentRuns.list() });
      return { status: 200, body: { ...s, calls: callList().map((c) => c.summary({ range, items })), progress: usage.progress, pricesAsOf: prices.asOf, priced: Object.keys(prices.models).length > 0 } };
    }
    if (parts[0] === 'flows' && parts.length === 1 && m === 'GET') {
      freshen();
      const range = ['7d', '30d', '90d', 'all'].includes(url.searchParams.get('range')) ? url.searchParams.get('range') : '30d';
      const items = (last || rescan()).items;
      const since = range === 'all' ? '' : daysOf(range, usage.totals)[0];
      // A candidate already made: a workflow whose skill and agent steps are these, in this order
      const made = new Map();
      for (const it of items) {
        if (!it.workflow) continue;
        const w = parseWorkflow(bodyOf(it));
        const key = w && flatSteps(w.steps).filter((st) => st.type === 'skill' || st.type === 'agent').map((st) => st.ref).join('>');
        if (key && !made.has(key)) made.set(key, { id: it.id, name: it.name });
      }
      const nameOf = (id) => { const t = items.find((i) => i.id === id); return t ? t.invoke || t.name : ''; };
      // Chained inside a skill that is a workflow written by hand: that skill is the workflow
      const handFirst = (f) => { const t = f.kind === 'inside' && items.find((i) => i.id === f.steps[0]); return t?.handWorkflow ? { id: t.id, name: t.name } : null; };
      const flows = findFlows({ totals: usage.totals, items, since }).map((f) => ({ ...f, draft: draftSkill(f, items), madeAs: made.get(f.steps.map(nameOf).join('>')) || handFirst(f) || null }));
      return { status: 200, body: { flows, range, progress: usage.progress } };
    }
    // What called what in the range, for the connection map
    if (parts[0] === 'map' && parts.length === 1 && m === 'GET') {
      freshen();
      const range = ['7d', '30d', '90d', 'all'].includes(url.searchParams.get('range')) ? url.searchParams.get('range') : '30d';
      const map = mapEdges({ totals: usage.totals, items: (last || rescan()).items, days: daysOf(range, usage.totals) });
      return { status: 200, body: { ...map, range, progress: usage.progress } };
    }
    // ---------- workflow skills ----------
    // What a step may call: the skills and agents that are on
    const refsOf = (items) => ({
      skill: new Set(items.filter((i) => i.kind === 'skill' && i.enabled !== false).map((i) => i.invoke)),
      agent: new Set(items.filter((i) => i.kind === 'agent' && i.enabled !== false).map((i) => i.invoke)),
    });
    const wfCtx = () => ({ claudeDir, dataDir, projects: projects.all() });
    if (parts[0] === 'workflows' && parts[1] && parts.length === 2 && !['preview', 'save'].includes(parts[1]) && m === 'GET') {
      const it = find(parts[1]);
      const hw = handOf(it);
      if (hw) {
        // Its steps in the order its runs call them (runs.js), or as the text names them
        const [r] = buildRuns({ totals: usage.totals, items: last.items, workflows: new Map([[it.id, hw]]), mtimeOf, perWorkflow: 1 });
        if (r) hw.steps = r.steps.map((x) => ({ type: x.type, ref: x.ref }));
        return { status: 200, body: { workflow: hw, hand: true, location: it.source === 'user' ? 'user' : it.owner } };
      }
      if (!it || !it.workflow) return { status: 404, body: { error: 'not_found' } };
      const w = parseWorkflow(bodyOf(it));
      if (!w) return { status: 404, body: { error: 'not_found' } };
      return { status: 200, body: { workflow: w, location: it.source === 'user' ? 'user' : it.owner } };
    }
    if (parts[0] === 'workflows' && parts[1] === 'preview' && m === 'POST') {
      const body = await readBody(req);
      const { value, errors } = normalize(body.workflow, refsOf((last || rescan()).items));
      if (errors.length) return { status: 200, body: { errors, text: renderWorkflow(value) } };
      const p = previewWorkflow(value, String(body.location || ''), wfCtx());
      if (p.error) return { status: 200, body: { errors: [p.error], text: renderWorkflow(value) } };
      return { status: 200, body: { errors: [], ...p } };
    }
    if (parts[0] === 'workflows' && parts[1] === 'save' && m === 'POST') {
      const body = await readBody(req);
      const { value, errors } = normalize(body.workflow, refsOf((last || rescan()).items));
      if (errors.length) return { status: 400, body: { error: 'invalid', errors } };
      const r = saveWorkflow(value, String(body.location || ''), String(body.hash || ''), wfCtx());
      if (r.error) return { status: r.error === 'conflict' || r.error === 'not_workflow' ? 409 : 400, body: { error: r.error } };
      rescan();
      return { status: 200, body: { ok: true } };
    }

    // ---------- what runs now (read every few seconds by the page) ----------
    const runsNow = (items) => {
      const workflows = new Map();
      for (const it of items) {
        if (it.workflow) { const w = parseWorkflow(bodyOf(it)); if (w) workflows.set(it.id, w); }
        else if (it.handWorkflow) workflows.set(it.id, handOf(it));
      }
      return buildRuns({ totals: usage.totals, items, workflows, mtimeOf });
    };
    if (parts[0] === 'runs' && parts.length === 1 && m === 'GET') {
      await freshen(3_000);
      return { status: 200, body: { runs: runsNow((last || rescan()).items), progress: usage.progress } };
    }
    // A workflow as runs.js and measure.js read it: saved with the editor, or written by hand
    const workflowOf = (it) => (it?.workflow ? parseWorkflow(bodyOf(it)) : handOf(it));
    const rangeOf = () => (['7d', '30d', '90d', 'all'].includes(url.searchParams.get('range')) ? url.searchParams.get('range') : '30d');
    const measureOf = (it, w, runs, items, range) => {
      // When it was first saved; one saved before that was recorded: when its file was made
      let created = Date.parse(w.created || '');
      if (!Number.isFinite(created) && !w.hand) { try { created = fs.statSync(it.path).birthtimeMs || fs.statSync(it.path).ctimeMs; } catch { created = null; } }
      return measure({ workflow: w, workflowId: it.id, created, runs, totals: usage.totals, items, range });
    };
    if (parts[0] === 'workflows' && parts[1] && parts[2] === 'measure' && m === 'GET') {
      await freshen(3_000);
      const items = (last || rescan()).items;
      const it = items.find((i) => i.id === parts[1]);
      const w = workflowOf(it);
      if (!w) return { status: 404, body: { error: 'not_found' } };
      const runs = buildRuns({ totals: usage.totals, items, workflows: new Map([[it.id, w]]), mtimeOf, perWorkflow: Infinity });
      return { status: 200, body: measureOf(it, w, runs, items, rangeOf()) };
    }
    // Every workflow with its steps and measure, from one pass over the history (the workflows view)
    if (parts[0] === 'workflows' && parts.length === 1 && m === 'GET') {
      await freshen(3_000);
      const items = (last || rescan()).items;
      const workflows = new Map();
      for (const it of items) { if (it.workflow || it.handWorkflow) { const w = workflowOf(it); if (w) workflows.set(it.id, w); } }
      const runs = buildRuns({ totals: usage.totals, items, workflows, mtimeOf, perWorkflow: Infinity, apart: true });
      const range = rangeOf();
      const out = [...workflows].map(([id, w]) => {
        const it = items.find((i) => i.id === id);
        const mine = runs.filter((r) => r.workflowId === id);
        // Written by hand: its steps in the order its runs call them, as asking for it alone gives
        const steps = w.hand && mine[0] ? mine[0].steps.map((x) => ({ type: x.type, ref: x.ref })) : w.steps;
        return { id, hand: !!w.hand, steps, measure: measureOf(it, w, mine, items, range) };
      });
      return { status: 200, body: { workflows: out, progress: usage.progress } };
    }
    if (parts[0] === 'live' && parts.length === 1 && m === 'GET') {
      await freshen(3_000);
      const items = (last || rescan()).items;
      const live = buildLive({ files: usage.files, totals: usage.totals, items, runs: runsNow(items) });
      return { status: 200, body: { live, progress: usage.progress } };
    }

    if (parts[0] === 'usage' && parts[1] === 'reindex' && m === 'POST') {
      await usage.run;
      usage.reset();
      usage.update();
      await agentRuns.run;
      agentRuns.reset();
      agentRuns.update();
      for (const c of callList()) { await c.run; c.reset(); c.update(); }
      return { status: 200, body: { ok: true } };
    }

    // Where the run records of OpenCode and Hermes and other agents' skills are read from
    if (parts[0] === 'settings' && parts.length === 1) {
      if (m === 'GET') return { status: 200, body: { value: settings.get(), defaults: agentRoots } };
      if (m === 'PUT') {
        const r = settings.set(await readBody(req));
        if (r.error) return { status: 400, body: { error: r.error } };
        await agentRuns.update(); // one already running reads the old folders: read again
        await agentRuns.update();
        rescan();
        return { status: 200, body: { value: r.value, defaults: agentRoots } };
      }
    }

    if (parts[0] === 'prices') {
      if (m === 'GET') { const p = loadPrices(dataDir); return { status: 200, body: { asOf: p.asOf, models: p.models, own: p.own } }; }
      if (m === 'PUT') {
        const v = validatePrices((await readBody(req)).models);
        if (v.error) return { status: 400, body: { error: v.error } };
        savePrices(dataDir, v.value);
        return { status: 200, body: { ok: true } };
      }
    }

    // ---------- switching off (each step can be undone) ----------
    const fail = (r) => ({ status: r.error === 'not_found' || r.error === 'gone' ? 404 : r.error === 'exists' || r.error === 'conflict' ? 409 : 400, body: { error: r.error } });
    if (parts[0] === 'skills' && parts[1] && parts[2] === 'disable' && m === 'POST') {
      const it = find(parts[1]);
      if (!it) return { status: 404, body: { error: 'not_found' } };
      const r = disableSkill(it, { claudeDir, dataDir });
      if (r.error) return fail(r);
      rescan();
      return { status: 200, body: r };
    }
    if (parts[0] === 'disabled' && parts.length === 1 && m === 'GET') return { status: 200, body: { skills: disabledList(dataDir) } };
    if (parts[0] === 'disabled' && parts[1] === 'restore' && m === 'POST') {
      const r = restoreSkill(String((await readBody(req)).stored || ''), { claudeDir, dataDir });
      if (r.error) return fail(r);
      rescan();
      return { status: 200, body: r };
    }
    if (parts[0] === 'plugins' && parts[1] && (parts[2] === 'toggle-preview' || parts[2] === 'toggle')) {
      const key = decodeURIComponent(parts[1]);
      // Only a plugin that is installed
      if (!(last || rescan()).plugins.some((p) => p.key === key)) return { status: 404, body: { error: 'not_found' } };
      if (parts[2] === 'toggle-preview' && m === 'GET') {
        const r = togglePreview(key, { claudeDir });
        return r.error ? fail(r) : { status: 200, body: r };
      }
      if (parts[2] === 'toggle' && m === 'POST') {
        const r = toggleApply(key, await readBody(req), { claudeDir, dataDir });
        if (r.error) return fail(r);
        rescan();
        return { status: 200, body: r };
      }
    }
    if (parts[0] === 'snapshots' && parts.length === 1 && m === 'GET') return { status: 200, body: { snapshots: snapshotList(dataDir), skills: workflowSnapshots(dataDir) } };
    if (parts[0] === 'skill-snapshots' && parts[1] && parts[2] === 'restore' && m === 'POST') {
      const r = restoreWorkflowSnapshot(decodeURIComponent(parts[1]), { claudeDir, dataDir, projects: projects.all() });
      if (r.error) return fail(r);
      rescan();
      return { status: 200, body: { ok: true } };
    }
    if (parts[0] === 'snapshots' && parts[1] && parts[2] === 'restore' && m === 'POST') {
      const r = snapshotRestore(parts[1], { claudeDir, dataDir });
      if (r.error) return fail(r);
      rescan();
      return { status: 200, body: r };
    }

    if (parts[0] === 'projects' && parts.length === 1) {
      if (m === 'GET') return { status: 200, body: { projects: projects.all().map(withCalls), agents: agentList(), ...projectCandidates({ claudeDir, claudeJson, registered: projects.all().map((p) => p.path) }) } };
      if (m === 'POST') {
        const body = await readBody(req);
        const r = projects.add(body.path);
        return r.error ? { status: 400, body: r } : { status: 200, body: { project: withCalls(r.project) } };
      }
      if (m === 'DELETE') {
        const body = await readBody(req);
        return projects.remove(String(body.path || '')) ? { status: 200, body: { ok: true } } : { status: 404, body: { error: 'not_found' } };
      }
    }

    return { status: 404, body: { error: 'not_found' } };
  };
}
