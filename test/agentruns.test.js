// OpenCode and Hermes run records: reading one, finding Hermes skills, keeping summaries, and counting
// them next to Claude Code's calls. Every value here is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readRun, agentSkills, AgentRuns } from '../server/agentruns.js';
import { hermesHome, opencodeSkills } from '../server/paths.js';
import { summarize, feed } from '../server/usage.js';
import { scan } from '../server/scan.js';
import { dollars } from '../server/price.js';
import { tmpDir, writeTree, startServer } from './helpers.js';
import { makeHome } from './fixtures.js';

const jsonl = (...lines) => lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
const head = (e = {}) => ({ type: 'docket-run', v: 1, app: 'notes-app', agent: 'hermes', skills: ['study-notes'], model: 'local-7b', prompt: 'SECRET-PROMPT', startedAt: '2026-11-20T10:00:00.000Z', ...e });
const hermesResult = { type: 'result', session_id: 'x', exit_code: 0, text: 'SECRET-REPLY', tokens: { input: 1000, output: 50, total: 1050, cache_read: 600, cache_write: 100 }, timestamp: Date.parse('2026-11-20T10:02:00.000Z') };
const ocSkill = (name) => ({ type: 'tool_use', timestamp: Date.parse('2026-11-21T09:00:05.000Z'), part: { type: 'tool', tool: 'skill', state: { status: 'completed', input: { name } } } });
const ocStep = (n) => ({ type: 'step_finish', timestamp: Date.parse('2026-11-21T09:00:10.000Z'), part: { type: 'step-finish', tokens: { total: 0, input: n, output: n, reasoning: 1, cache: { write: 2, read: n } } } });

function write(dir, rel, text) {
  writeTree(dir, { [rel]: text });
  return path.join(dir, rel);
}

test('a record with the common first line: skills, model, start time and app from it; tokens from the events', async () => {
  const dir = tmpDir('runs');
  const f = write(dir, 'notes-app/a.jsonl', jsonl(head(), { type: 'system', subtype: 'init', model: '' }, { type: 'tool_use', name: 'skill_view', input: { name: 'other-skill' } }, hermesResult));
  const r = await readRun(f, { agent: 'opencode', app: 'folder-name' });
  assert.equal(r.agent, 'hermes', 'the first line names the agent');
  assert.equal(r.app, 'notes-app');
  assert.deepEqual(r.skills, ['study-notes'], 'the first line wins over the events');
  assert.equal(r.model, 'local-7b');
  assert.equal(r.at, '2026-11-20T10:00:00.000Z');
  assert.equal(r.end, '2026-11-20T10:02:00.000Z');
  assert.deepEqual(r.tok, { in: 300, out: 50, cw5: 100, cw1: 0, cr: 600 }, 'Hermes input holds the cache reads and writes');
  assert.equal(r.ok, true);
  assert.ok(!JSON.stringify(r).includes('SECRET'), 'no prompt or reply is kept');
});

test('an OpenCode record without the first line: skills from the skill tool and loaded skill text, tokens per step', async () => {
  const dir = tmpDir('runs');
  const loaded = { type: 'text', timestamp: Date.parse('2026-11-21T09:00:00.000Z'), part: { type: 'text', text: 'Base directory for this skill: C:\\Users\\alice\\.claude\\skills\\brief\nbody' } };
  const f = write(dir, 'app/b.jsonl', jsonl(loaded, ocSkill('release-notes'), ocStep(10), ocStep(5)));
  const r = await readRun(f, { agent: 'opencode', app: 'app' });
  assert.equal(r.agent, 'opencode');
  assert.equal(r.app, 'app', 'the app is the folder under runs/');
  assert.deepEqual(r.skills, ['brief', 'release-notes']);
  assert.deepEqual(r.tok, { in: 15, out: 17, cw5: 4, cw1: 0, cr: 15 }, 'reasoning counts as output');
  assert.equal(r.at, '2026-11-21T09:00:00.000Z');
});

test('a Hermes record with an older first line: a leading /name in the prompt, and skill_view calls', async () => {
  const dir = tmpDir('runs');
  const f = write(dir, 'x/c.jsonl', jsonl({ type: 'query', text: '/tidy:sum the text' }, { type: 'tool_use', name: 'skill_view', input: { name: 'study-notes', file_path: 'refs/a.md' } }, { ...hermesResult, exit_code: 1 }));
  const r = await readRun(f, { agent: 'hermes', app: 'x' });
  assert.deepEqual(r.skills, ['tidy:sum', 'study-notes']);
  assert.equal(r.ok, false);
  const g = write(dir, 'x/d.jsonl', jsonl(head({ skills: [], prompt: '/brief now' })));
  assert.deepEqual((await readRun(g, { agent: 'hermes', app: 'x' })).skills, ['brief'], 'an empty skills list falls back to the prompt');
});

test('Hermes skills: <name>/SKILL.md and <category>/<name>/SKILL.md, hidden folders left out', () => {
  const dir = tmpDir('hermes-skills');
  writeTree(dir, {
    'study-notes/SKILL.md': '---\nname: study-notes\ndescription: Notes.\n---\n',
    'software-development/plan/SKILL.md': '---\nname: plan\ndescription: Plans.\n---\n',
    '.archive/old/SKILL.md': '---\nname: old\n---\n',
  });
  const s = agentSkills(dir, 'hermes');
  assert.deepEqual(s.map((i) => [i.name, i.category, i.source]), [['plan', 'software-development', 'hermes'], ['study-notes', '', 'hermes']]);
  assert.equal(s[1].description, 'Notes.');
  assert.deepEqual(agentSkills(path.join(dir, 'missing'), 'hermes'), []);
});

test('OpenCode skills: under XDG_CONFIG_HOME, else ~/.config; listed as OpenCode', () => {
  assert.equal(opencodeSkills({ XDG_CONFIG_HOME: '/tmp/cfg' }, '/home/a'), path.join(path.resolve('/tmp/cfg'), 'opencode', 'skills'));
  assert.equal(opencodeSkills({}, '/home/a'), path.join('/home/a', '.config', 'opencode', 'skills'));
  const dir = tmpDir('oc-skills');
  writeTree(dir, { 'brief/SKILL.md': '---\nname: brief\ndescription: Brief.\n---\n' });
  assert.deepEqual(agentSkills(dir, 'opencode').map((i) => [i.name, i.source, i.ownerLabel]), [['brief', 'opencode', 'OpenCode']]);
});

test('Hermes home: HERMES_HOME, else LOCALAPPDATA on Windows, else ~/.hermes', () => {
  assert.equal(hermesHome({ HERMES_HOME: '/tmp/h' }, 'linux', '/home/a'), path.resolve('/tmp/h'));
  assert.equal(hermesHome({ LOCALAPPDATA: 'C:\\L' }, 'win32', 'C:\\U'), path.join('C:\\L', 'hermes'));
  assert.equal(hermesHome({ LOCALAPPDATA: '/x' }, 'darwin', '/home/a'), path.join('/home/a', '.hermes'));
});

test('summaries are kept per file, read again only when a file changes, and dropped when it is gone', async () => {
  const data = tmpDir('data');
  const oc = tmpDir('oc');
  const hm = tmpDir('hm');
  write(oc, 'app-one/r1.jsonl', jsonl(ocSkill('brief'), ocStep(1)));
  const h1 = write(hm, 'app-two/r2.jsonl', jsonl(head({ app: undefined, agent: undefined }), hermesResult));
  const a = new AgentRuns({ dataDir: data, roots: () => ({ opencode: oc, hermes: hm }) });
  await a.update();
  assert.deepEqual(a.list().map((r) => [r.agent, r.app]).sort(), [['hermes', 'app-two'], ['opencode', 'app-one']]);
  // Kept on disk: a new index reads nothing again
  const b = new AgentRuns({ dataDir: data, roots: () => ({ opencode: oc, hermes: hm }) });
  assert.equal(b.list().length, 2);
  fs.appendFileSync(h1, JSON.stringify({ type: 'tool_use', name: 'skill_view', input: { name: 'late' } }) + '\n');
  await b.update();
  assert.equal(b.list().find((r) => r.agent === 'hermes').skills[0], 'study-notes');
  fs.rmSync(h1);
  await b.update();
  assert.deepEqual(b.list().map((r) => r.agent), ['opencode']);
  assert.ok(!fs.readFileSync(path.join(data, 'usage', 'agent-runs.json'), 'utf8').includes('SECRET'));
});

test('runs count as automated calls of the skill each agent would load, with the agent per use', () => {
  const h = makeHome();
  const { items } = scan({ claudeDir: h.claudeDir, claudeJson: h.claudeJson, projects: [] });
  const dir = tmpDir('hermes-skills');
  writeTree(dir, { 'release-notes/SKILL.md': '---\nname: release-notes\ndescription: Hermes copy.\n---\n' });
  const ocDir = tmpDir('oc-skills');
  writeTree(ocDir, { 'release-notes/SKILL.md': '---\nname: release-notes\ndescription: OpenCode copy.\n---\n', 'only-oc/SKILL.md': '---\nname: only-oc\n---\n' });
  const all = [...items, ...agentSkills(dir, 'hermes'), ...agentSkills(ocDir, 'opencode')];
  const id = (pred) => all.find(pred).id;
  const userNotes = id((i) => i.source === 'user' && i.name === 'release-notes');
  const hermesNotes = id((i) => i.source === 'hermes');
  const tidy = id((i) => i.invoke === 'tidy:tidy-up');
  const ocNotes = id((i) => i.source === 'opencode' && i.name === 'release-notes');
  const tok = { in: 10, out: 1, cw5: 0, cw1: 0, cr: 0 };
  const agentRuns = [
    { agent: 'opencode', app: 'a', at: '2026-11-20T10:00:00.000Z', end: '2026-11-20T10:01:00.000Z', skills: ['release-notes', 'tidy-up'], model: 'm', tok },
    { agent: 'hermes', app: 'b', at: '2026-11-21T10:00:00.000Z', end: '2026-11-21T10:00:30.000Z', skills: ['release-notes'], model: 'm', tok },
    { agent: 'hermes', app: 'b', at: '2026-11-21T11:00:00.000Z', end: '', skills: ['nobody-has-this'], model: 'm', tok },
    { agent: 'opencode', app: 'a', at: '2026-01-01T10:00:00.000Z', end: '', skills: ['release-notes'], model: 'm', tok }, // before the range
  ];
  // And one Claude Code call of the same user skill
  const totals = { days: {}, last: {} };
  const st = { open: null, pending: null };
  const base = { sessionId: 's', cwd: '/tmp/w', timestamp: '2026-11-22T10:00:00.000Z', entrypoint: 'cli' };
  feed(st, { ...base, type: 'user', message: { content: 'go' } }, totals);
  feed(st, { ...base, type: 'assistant', requestId: 'r', message: { content: [{ type: 'tool_use', id: 't', name: 'Skill', input: { skill: 'release-notes' } }] } }, totals);
  feed(st, { ...base, type: 'user', message: { content: 'next' } }, totals);
  const sum = summarize({ totals, items: all, range: '30d', prices: { models: {} }, dollars, today: '2026-11-25', agentRuns });
  const u = sum.items[userNotes];
  assert.deepEqual(u.agents, { claude: 1 }, "Claude Code's call; OpenCode loads its own copy first");
  const oc = sum.items[ocNotes];
  assert.deepEqual(oc.agents, { opencode: 1 });
  assert.equal(oc.tok, 11, "the run's tokens go to its first skill");
  assert.deepEqual(oc.proj.map((p) => p.name), ['a']);
  assert.deepEqual(oc.runs.map((r) => r.agent), ['opencode']);
  assert.deepEqual(u.runs.map((r) => r.agent || 'claude'), ['claude']);
  assert.deepEqual(sum.items[hermesNotes].agents, { hermes: 1 }, 'Hermes loads its own skill first');
  assert.equal(sum.items[hermesNotes].last.agent, 'hermes');
  assert.deepEqual(sum.items[tidy].agents, { opencode: 1 }, "a plugin's skill copied for the run matches by its own name");
  assert.equal(sum.items[tidy].tok, 0);
  assert.equal(sum.sum.calls, 4);
});

test('plugin skills count from slash commands and Skill calls by their plugin:name', () => {
  const h = makeHome();
  const { items } = scan({ claudeDir: h.claudeDir, claudeJson: h.claudeJson, projects: [] });
  const totals = { days: {}, last: {} };
  const st = { open: null, pending: null };
  const base = { sessionId: 's', cwd: '/tmp/w', timestamp: '2026-11-22T10:00:00.000Z', entrypoint: 'cli' };
  feed(st, { ...base, type: 'user', message: { content: '<command-name>/tidy:tidy-up</command-name>' } }, totals);
  feed(st, { ...base, type: 'assistant', requestId: 'r1', message: { content: [{ type: 'tool_use', id: 't', name: 'Skill', input: { skill: 'tidy:tidy-up' } }] } }, totals);
  feed(st, { ...base, type: 'user', message: { content: 'done' } }, totals);
  const sum = summarize({ totals, items, range: '30d', prices: { models: {} }, dollars, today: '2026-11-25' });
  assert.equal(sum.items[items.find((i) => i.invoke === 'tidy:tidy-up').id].n, 2);
});

test('the server lists Hermes skills, counts the runs, and keeps the folders in its settings', async () => {
  const h = makeHome();
  const agentDir = tmpDir('agents');
  writeTree(agentDir, {
    'hermes/skills/study-notes/SKILL.md': '---\nname: study-notes\ndescription: Notes.\n---\n',
    'hermes/runs/notes-app/r.jsonl': jsonl(head({ startedAt: new Date().toISOString() }), hermesResult),
    'elsewhere/runs/app/o.jsonl': jsonl(ocSkill('release-notes'), ocStep(3)),
  });
  const s = await startServer({ claudeDir: h.claudeDir, claudeJson: h.claudeJson, agentDir });
  try {
    const inv = await s.call('/api/inventory');
    const notes = inv.data.items.find((i) => i.source === 'hermes' && i.name === 'study-notes');
    assert.ok(notes);
    assert.match((await s.call(`/api/items/${notes.id}`)).data.body, /Notes\./);
    const u = await s.call('/api/usage?range=7d');
    assert.deepEqual(u.data.items[notes.id].agents, { hermes: 1 });

    const g = await s.call('/api/settings');
    assert.deepEqual(g.data.value, { opencodeRuns: '', hermesRuns: '', opencodeSkills: '', agentSkills: '', off: [] });
    assert.equal(g.data.defaults.agentSkills, path.join(agentDir, 'agentskills'));
    assert.equal(g.data.defaults.opencodeSkills, path.join(agentDir, 'opencode', 'skills'));
    assert.equal(g.data.defaults.hermes, path.join(agentDir, 'hermes', 'runs'));
    assert.equal((await s.call('/api/settings', { method: 'PUT', body: { opencodeRuns: 'relative/runs' } })).status, 400);
    const p = await s.call('/api/settings', { method: 'PUT', body: { opencodeRuns: path.join(agentDir, 'elsewhere', 'runs') } });
    assert.equal(p.status, 200);
    const notesUser = inv.data.items.find((i) => i.source === 'user' && i.name === 'release-notes');
    const u2 = await s.call('/api/usage?range=all');
    assert.equal(u2.data.items[notesUser.id].agents.opencode, 1, 'runs in the folder set in Settings count');
    // An OpenCode skills folder set in Settings: its skill is listed and takes the OpenCode run
    writeTree(agentDir, { 'oc-skills/release-notes/SKILL.md': '---\nname: release-notes\ndescription: Copy.\n---\n' });
    assert.equal((await s.call('/api/settings', { method: 'PUT', body: { opencodeSkills: path.join(agentDir, 'oc-skills') } })).status, 200);
    const oc = (await s.call('/api/inventory')).data.items.find((i) => i.source === 'opencode');
    assert.equal(oc.name, 'release-notes');
    const u3 = await s.call('/api/usage?range=all');
    assert.deepEqual(u3.data.items[oc.id].agents, { opencode: 1 });
    assert.equal(u3.data.items[notesUser.id].agents.opencode, undefined);
  } finally { s.stop(); }
});

test('OpenCode and Hermes can each be taken off the list and put back; off, nothing is read from their folders', async () => {
  const h = makeHome();
  const agentDir = tmpDir('agents');
  const now = new Date().toISOString();
  writeTree(agentDir, {
    'hermes/skills/study-notes/SKILL.md': '---\nname: study-notes\ndescription: Notes.\n---\n',
    'hermes/runs/notes-app/r.jsonl': jsonl(head({ startedAt: now }), hermesResult),
    'opencode/skills/brief/SKILL.md': '---\nname: brief\ndescription: Brief.\n---\n',
    'opencode/runs/app/o.jsonl': jsonl({ ...ocSkill('brief'), timestamp: Date.now() }, ocStep(3)),
  });
  const s = await startServer({ claudeDir: h.claudeDir, claudeJson: h.claudeJson, agentDir });
  const sources = async () => new Set((await s.call('/api/inventory')).data.items.map((i) => i.source).filter((x) => x === 'opencode' || x === 'hermes'));
  const agentCalls = async () => {
    const u = (await s.call('/api/usage?range=all')).data;
    const n = { opencode: 0, hermes: 0 };
    for (const it of Object.values(u.items)) for (const a of ['opencode', 'hermes']) n[a] += it.agents?.[a] || 0;
    return n;
  };
  const agents = async () => Object.fromEntries((await s.call('/api/projects')).data.agents.map((a) => [a.agent, a]));
  try {
    // A fresh install: both on, listed because their folders are there
    assert.deepEqual([...await sources()].sort(), ['hermes', 'opencode']);
    assert.deepEqual(await agentCalls(), { opencode: 1, hermes: 1 });
    let a = await agents();
    assert.equal(a.opencode.off, false);
    assert.equal(a.hermes.found, true);
    assert.equal(a.opencode.runs, path.join(agentDir, 'opencode', 'runs'));

    assert.equal((await s.call('/api/settings', { method: 'PUT', body: { off: ['claude'] } })).status, 400, 'only OpenCode and Hermes');
    assert.equal((await s.call('/api/settings', { method: 'PUT', body: { off: 'opencode' } })).status, 400);

    // Off: gone from the list and the numbers, and a run or skill added meanwhile is not read
    const off = await s.call('/api/settings', { method: 'PUT', body: { off: ['opencode', 'hermes'] } });
    assert.deepEqual(off.data.value.off, ['opencode', 'hermes']);
    writeTree(agentDir, {
      'hermes/runs/notes-app/r2.jsonl': jsonl(head({ startedAt: now }), hermesResult),
      'opencode/skills/later/SKILL.md': '---\nname: later\ndescription: Later.\n---\n',
    });
    await s.call('/api/usage/reindex', { method: 'POST' });
    assert.deepEqual([...await sources()], []);
    assert.deepEqual(await agentCalls(), { opencode: 0, hermes: 0 });
    a = await agents();
    assert.equal(a.opencode.off && a.hermes.off, true, 'listed as off, to be put back');
    const stored = fs.readFileSync(path.join(s.dataDir, 'usage', 'agent-runs.json'), 'utf8');
    assert.ok(!stored.includes('r2.jsonl') && !stored.includes('notes-app'), 'no record read from a folder that is off');
    assert.ok(fs.existsSync(path.join(agentDir, 'hermes', 'runs', 'notes-app', 'r.jsonl')), 'no file is deleted');

    // Each comes back on its own
    await s.call('/api/settings', { method: 'PUT', body: { off: ['opencode'] } });
    assert.deepEqual([...await sources()], ['hermes']);
    assert.deepEqual(await agentCalls(), { opencode: 0, hermes: 2 });
    await s.call('/api/settings', { method: 'PUT', body: { off: [] } });
    assert.deepEqual([...await sources()].sort(), ['hermes', 'opencode']);
    assert.ok((await s.call('/api/inventory')).data.items.some((i) => i.source === 'opencode' && i.name === 'later'));
    assert.deepEqual(await agentCalls(), { opencode: 1, hermes: 2 });
    // Kept across a restart of the settings file
    await s.call('/api/settings', { method: 'PUT', body: { off: ['hermes'] } });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.dataDir, 'settings.json'), 'utf8')).off, ['hermes']);
  } finally { s.stop(); }
});
