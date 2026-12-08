// Counting calls and tokens from session files: what counts, where tokens go, and reading only what is new.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { UsageIndex, feed, worthParsing, summarize, daysOf } from '../server/usage.js';
import { dollars } from '../server/price.js';
import { tmpDir } from './helpers.js';
import { hookKey } from '../server/scan.js';

const T = '2026-11-20T10:00:00.000Z';
const base = { sessionId: 's1', cwd: '/tmp/work/shop', timestamp: T, entrypoint: 'cli' };
const usage = (n, extra = {}) => ({ input_tokens: n, output_tokens: n, cache_read_input_tokens: n, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: n }, ...extra });
const typed = (text, e = {}) => ({ ...base, ...e, type: 'user', message: { role: 'user', content: text } });
const skillCall = (name, req, e = {}) => ({ ...base, ...e, type: 'assistant', requestId: req, message: { model: 'm-1', usage: usage(1), content: [{ type: 'tool_use', id: 't1', name: 'Skill', input: { skill: name, args: 'SECRET-ARGS' } }] } });
const toolResult = (e = {}) => ({ ...base, ...e, type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Launching skill' }] } });
const baseDir = (dir, e = {}) => ({ ...base, ...e, type: 'user', isMeta: true, message: { content: [{ type: 'text', text: `Base directory for this skill: ${dir}\n\n# body` }] } });
const reply = (req, n, e = {}) => ({ ...base, ...e, type: 'assistant', requestId: req, message: { model: 'm-1', usage: usage(n), content: [{ type: 'text', text: 'ok' }] } });

function run(records) {
  const totals = { days: {}, last: {} };
  const st = { open: null, pending: null };
  for (const r of records) feed(st, r, totals);
  return totals;
}
const day = (t) => Object.values(t.days)[0];

test('a Skill call is keyed by the folder from the meta line, and takes the tokens until the next prompt', () => {
  const t = run([
    typed('please release'),
    skillCall('release-notes', 'r0'),
    toolResult(),
    baseDir('/home/a/.claude/skills/release-notes'),
    reply('r1', 10), reply('r1', 10), // one response written twice
    reply('r2', 5),
    typed('thanks'),
    reply('r3', 100), // after the next prompt: not this call's
  ]);
  const k = day(t)['dir:/home/a/.claude/skills/release-notes'];
  assert.equal(k.human.n, 1);
  assert.deepEqual(k.human.tok['m-1'], { in: 15, out: 15, cw5: 0, cw1: 15, cr: 15 });
  assert.deepEqual(k.proj, { shop: 1 });
  assert.equal(t.last['dir:/home/a/.claude/skills/release-notes'].who, 'human');
});

test('the first request of a session is kept per folder: input, cache write and cache read', () => {
  const t = run([typed('hi'), reply('x', 7, { isSidechain: true }), reply('r1', 10), reply('r2', 99)]);
  assert.deepEqual(t.first['/tmp/work/shop'].map((x) => x.tok), [30]);
  assert.ok(worthParsing(JSON.stringify(reply('r1', 10)), { open: null }));
});

test('hook runs are counted per day by how they ended, and summed per hook in the range', () => {
  const end = (type, command, ms, e = {}) => ({ ...base, ...e, type: 'attachment', attachment: { type, hookEvent: 'Stop', hookName: 'Stop', command, durationMs: ms, exitCode: 0, stdout: 'SECRET-OUT' } });
  const recs = [end('hook_success', 'guard.sh', 10), end('hook_success', 'guard.sh', 30), end('hook_non_blocking_error', 'guard.sh', 5), end('hook_cancelled', 'guard.sh', 5000), end('hook_blocking_error', 'other', 1)];
  for (const r of recs) assert.ok(worthParsing(JSON.stringify(r), { open: null, first: true }));
  const t = run(recs);
  assert.ok(!JSON.stringify(t).includes('SECRET-OUT'));
  const items = [{ id: 'H', kind: 'hook', runKeys: [hookKey('Stop', 'guard.sh')] }, { id: 'Q', kind: 'hook', runKeys: [hookKey('Stop', 'quiet')] }];
  const sum = summarize({ totals: t, items, range: '30d', prices: { models: {} }, dollars, today: '2026-11-25' });
  assert.deepEqual(sum.hooks, { H: { ok: 2, err: 1, block: 0, cancel: 1, ms: 5045, n: 4 } });
});

test('a slash command counts once, even when it loads a skill; claude -p runs count as automated', () => {
  const e = { entrypoint: 'sdk-cli' };
  const t = run([
    typed('<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>42</command-args>', e),
    baseDir('/repo/.claude/skills/review', e),
    reply('r1', 7, e),
  ]);
  const keys = Object.keys(day(t));
  assert.deepEqual(keys, ['dir:/repo/.claude/skills/review']);
  assert.equal(day(t)[keys[0]].auto.n, 1);
  assert.equal(day(t)[keys[0]].human.n, 0);
});

test('a command that loads no skill is keyed by its name; a skill it calls takes the tokens from then on', () => {
  const t = run([
    typed('<command-name>/git:sync</command-name>'),
    reply('r1', 3),
    skillCall('helper', 'r2'),
    toolResult(),
    reply('r3', 4),
  ]);
  const d = day(t);
  assert.equal(d['cmd:git:sync'].human.n, 1);
  assert.equal(d['cmd:git:sync'].human.tok['m-1'].in, 3);
  assert.equal(d['skill:helper'].human.n, 1);
  assert.equal(d['skill:helper'].human.tok['m-1'].in, 4);
});

test('lines between a Skill call and its meta line (attachments, other tools of the same response) are skipped', () => {
  const otherTool = { ...base, type: 'assistant', requestId: 'r0', message: { model: 'm-1', usage: usage(1), content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: {} }] } };
  const otherResult = { ...base, type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: 'files' }] } };
  const t = run([
    typed('go'),
    skillCall('lint-css', 'r0'),
    otherTool,
    { ...base, type: 'attachment', attachment: { type: 'x' } },
    otherResult,
    toolResult(),
    baseDir('/repo/.claude/skills/lint-css'),
    reply('r1', 6),
  ]);
  assert.deepEqual(Object.keys(day(t)), ['dir:/repo/.claude/skills/lint-css']);
  assert.equal(day(t)['dir:/repo/.claude/skills/lint-css'].human.tok['m-1'].in, 6, 'the calling response is not counted');
});

test('the line filter keeps every line that changes the result', () => {
  const records = [typed('hi'), skillCall('a', 'r0'), toolResult(), baseDir('/x/a'), reply('r1', 2), typed('<command-name>/b</command-name>'), reply('r2', 3), typed('bye'), reply('r3', 9)];
  const full = run(records);
  const totals = { days: {}, last: {} };
  const st = { open: null, pending: null };
  for (const r of records) { const line = JSON.stringify(r); if (worthParsing(line, st)) feed(st, JSON.parse(line), totals); }
  assert.deepEqual(totals, full);
});

test('files are read once, then only what was added; a half-written last line waits', async () => {
  const claudeDir = tmpDir('claude');
  const dataDir = tmpDir('data');
  const file = path.join(claudeDir, 'projects', '-tmp-work-shop', 's1.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lines = (rs) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  fs.writeFileSync(file, lines([typed('go'), skillCall('release-notes', 'r0'), toolResult(), baseDir('/k/release-notes'), reply('r1', 1)]));

  const ix = new UsageIndex({ claudeDir, dataDir });
  await ix.update();
  const key = 'dir:/k/release-notes';
  assert.equal(day(ix.totals)[key].human.tok['m-1'].in, 1);

  // A complete line, then half of another one
  fs.appendFileSync(file, JSON.stringify(reply('r2', 2)) + '\n' + JSON.stringify(reply('r3', 4)).slice(0, 30));
  await ix.update();
  assert.equal(day(ix.totals)[key].human.tok['m-1'].in, 3);
  fs.appendFileSync(file, JSON.stringify(reply('r3', 4)).slice(30) + '\n');
  await ix.update();
  assert.equal(day(ix.totals)[key].human.tok['m-1'].in, 7);
  assert.equal(day(ix.totals)[key].human.n, 1, 'reading again does not count the call twice');

  // A new index picks up from the saved offsets
  const again = new UsageIndex({ claudeDir, dataDir });
  await again.update();
  assert.equal(day(again.totals)[key].human.tok['m-1'].in, 7);

  // Nothing typed or passed to a skill ends up on disk
  const saved = fs.readFileSync(path.join(dataDir, 'usage', 'totals.json'), 'utf8') + fs.readFileSync(path.join(dataDir, 'usage', 'files.json'), 'utf8');
  assert.ok(!saved.includes('SECRET-ARGS'));
  assert.ok(!saved.includes('Launching skill') && !saved.includes('# body'));
});

test('summarize maps keys to items, splits by range and prices tokens', () => {
  const items = [
    { id: 'a', kind: 'skill', source: 'user', name: 'release-notes', invoke: 'release-notes', dir: '/k/release-notes', enabled: true },
    { id: 'b', kind: 'command', source: 'project', name: 'git:sync', invoke: 'git:sync', enabled: true },
    { id: 'c', kind: 'skill', source: 'user', name: 'never', invoke: 'never', enabled: true },
  ];
  const totals = { days: {
    '2026-11-30': { 'dir:/k/release-notes': { human: { n: 2, tok: { 'm-1': { in: 1e6, out: 0, cw5: 0, cw1: 0, cr: 0 } } }, auto: { n: 1, tok: {} }, proj: { shop: 3 } }, 'cmd:clear': { human: { n: 9, tok: {} }, auto: { n: 0, tok: {} }, proj: {} } },
    '2026-10-01': { 'cmd:git:sync': { human: { n: 4, tok: {} }, auto: { n: 0, tok: {} }, proj: {} } },
  }, last: { 'cmd:git:sync': { at: '2026-10-01T00:00:00Z', who: 'human' } } };
  const prices = { models: { 'm-': { in: 3, out: 15, cw5: 0, cw1: 0, cr: 0 } } };
  const s30 = summarize({ totals, items, range: '30d', prices, dollars, skillUsage: { 'release-notes': { usageCount: 40 } }, today: '2026-12-01' });
  assert.equal(s30.items.a.n, 3);
  assert.equal(s30.items.a.human, 2);
  assert.equal(s30.items.a.usd, 3);
  assert.equal(s30.items.a.allTime, 40);
  assert.equal(s30.items.b.n, 0, 'outside 30 days');
  assert.equal(s30.items.b.last.at, '2026-10-01T00:00:00Z', 'last use is all-time');
  assert.equal(s30.sum.calls, 3, '/clear is not one of your items');
  assert.equal(s30.sum.unused, 1);
  assert.equal(s30.items.a.series.length, 30);
  const all = summarize({ totals, items, range: 'all', prices, dollars, today: '2026-12-01' });
  assert.equal(all.items.b.n, 4);
  assert.equal(daysOf('7d', totals, '2026-12-01')[0], '2026-11-25');
});

test('a call through another folder that links to a skill (a --plugin-dir wrapper) counts for that skill', () => {
  const home = tmpDir('link');
  const skills = path.join(home, 'shop', '.claude', 'skills');
  fs.mkdirSync(path.join(skills, 'lint-css'), { recursive: true });
  // e.g. ~/.some-tool/plugins/<hash>/skills -> <project>/.claude/skills
  const wrapper = path.join(home, 'tool', 'plugins', 'abc');
  fs.mkdirSync(wrapper, { recursive: true });
  fs.symlinkSync(skills, path.join(wrapper, 'skills'));
  const items = [{ id: 'p', kind: 'skill', source: 'project', name: 'lint-css', invoke: 'lint-css', dir: path.join(skills, 'lint-css'), enabled: true }];
  const totals = { days: { '2026-11-30': { [`dir:${path.join(wrapper, 'skills', 'lint-css')}`]: { human: { n: 0, tok: {} }, auto: { n: 5, tok: {} }, proj: {} } } }, last: {} };
  const s = summarize({ totals, items, range: '30d', prices: { models: {} }, dollars, today: '2026-12-01' });
  assert.equal(s.items.p.auto, 5);
});

test('the last conversation time ignores records the app appends later (archiving, cost)', async () => {
  const claudeDir = tmpDir('claude');
  const dataDir = tmpDir('data');
  const file = path.join(claudeDir, 'projects', '-tmp-w', 's9.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [typed('go'), reply('r1', 1)].map((r) => JSON.stringify(r)).join('\n') + '\n');
  const ix = new UsageIndex({ claudeDir, dataDir });
  await ix.update();
  assert.equal(ix.files[file].lastAt, T);
  // What the desktop app writes when a session is archived: no user or assistant lines
  fs.appendFileSync(file, [{ type: 'relocated', relocatedCwd: '/x' }, { type: 'cost-state', totalCostUSD: 1, timestamp: '2027-01-01T00:00:00Z' }].map((r) => JSON.stringify(r)).join('\n') + '\n');
  await ix.update();
  assert.equal(ix.files[file].lastAt, T, 'still the last conversation line');
});

test('a skill that reads another skill\'s SKILL.md to follow it calls it: in the order of calls only', async () => {
  const { keyMatcher } = await import('../server/usage.js');
  const use = (name, input, req) => ({ ...base, type: 'assistant', requestId: req, message: { model: 'm-1', usage: usage(1), content: [{ type: 'tool_use', id: `u${req}`, name, input }] } });
  const totals = { days: {}, last: {}, seqs: {} };
  const st = { open: null, pending: null };
  const recs = [
    typed('ship it'),
    skillCall('ship', 'r0'), toolResult(), baseDir('/home/a/.claude/skills/ship'),
    use('Read', { file_path: '/home/a/.claude/skills/ship/SKILL.md' }, 'r1'), // its own text: no
    use('Bash', { command: 'sed -n 1,80p .claude/skills/pr-impl/SKILL.md' }, 'r2'), // relative to the session folder
    use('Read', { file_path: '/tmp/work/shop/.claude/skills/pr-impl/SKILL.md', offset: 80 }, 'r3'), // again: once
    use('Read', { file_path: '/elsewhere/skills/create-pr/SKILL.md' }, 'r4'),
    typed('now look at the review skill'),
    use('Bash', { command: 'cat ~/.claude/skills/review/SKILL.md' }, 'r5'), // after a prompt: editing, not calling
  ];
  for (const r of recs) feed(st, r, totals);
  assert.deepEqual(totals.seqs.s1.map((c) => [c.k, c.h]), [
    ['dir:/home/a/.claude/skills/ship', true],
    ['read:/tmp/work/shop/.claude/skills/pr-impl', false],
    ['read:/elsewhere/skills/create-pr', false],
  ]);
  const k = day(totals);
  assert.ok(!Object.keys(k).some((x) => x.startsWith('read:')), 'not counted as a use');
  assert.equal(k['dir:/home/a/.claude/skills/ship'].human.n, 1);
  // a folder not in the list is found by its name
  const m = keyMatcher([{ id: 'C', kind: 'skill', source: 'user', name: 'create-pr', invoke: 'create-pr', dir: '/home/a/.claude/skills/create-pr' }]);
  assert.equal(m('read:/elsewhere/skills/create-pr')?.id, 'C');
  assert.ok(worthParsing(JSON.stringify(recs[5]), { open: {} }));
  assert.ok(!worthParsing(JSON.stringify(recs[5]), { open: null, called: false, first: true }));
});

test('a subagent\'s tokens go to the call that started it, or to a skill called inside it', async () => {
  const claudeDir = tmpDir('claude');
  const dataDir = tmpDir('data');
  const dir = path.join(claudeDir, 'projects', '-tmp-work-shop');
  const lines = (rs) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const spawn = (id, req, type, e = {}) => ({ ...base, ...e, type: 'assistant', requestId: req, message: { model: 'm-1', usage: usage(1), content: [{ type: 'tool_use', id, name: 'Agent', input: { ...(type ? { subagent_type: type } : {}), prompt: 'look' } }] } });
  const sub = (sid, name, toolUseId, recs) => {
    const d = path.join(dir, sid, 'subagents');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, `${name}.jsonl`), lines(recs.map((r) => ({ ...r, isSidechain: true, sessionId: sid }))));
    if (toolUseId) fs.writeFileSync(path.join(d, `${name}.meta.json`), JSON.stringify({ agentType: 'general-purpose', toolUseId }));
  };
  fs.mkdirSync(dir, { recursive: true });
  // A skill hands two tasks to subagents (one with a type, one without)
  fs.writeFileSync(path.join(dir, 's1.jsonl'), lines([
    typed('review'), skillCall('review', 'r0'), toolResult(), baseDir('/k/review'), reply('r1', 1),
    spawn('toolu_A', 'r2', 'general-purpose'), spawn('toolu_B', 'r3', null), reply('r4', 1),
  ]));
  sub('s1', 'agent-a', 'toolu_A', [typed('look'), reply('x1', 100), skillCall('lint', 'x2'), toolResult(), baseDir('/k/lint'), reply('x3', 50)]);
  sub('s1', 'agent-b', 'toolu_B', [typed('look'), reply('y1', 10)]);
  sub('s1', 'agent-c', null, [typed('look'), reply('z1', 1000)]); // nothing ties it to a call: left out
  // An agent handed a task right after a prompt takes its subagent's tokens itself
  fs.writeFileSync(path.join(dir, 's2.jsonl'), lines([typed('explore', { sessionId: 's2' }), spawn('toolu_C', 'q1', 'Explore', { sessionId: 's2' }), reply('q2', 1, { sessionId: 's2' })]));
  sub('s2', 'agent-d', 'toolu_C', [typed('look'), reply('w1', 7)]);

  const ix = new UsageIndex({ claudeDir, dataDir });
  await ix.update();
  const d = day(ix.totals);
  assert.equal(d['dir:/k/review'].human.tok['m-1'].in, 1 + 1 + 1 + 100 + 10); // r1, the untyped Agent call's own response, r4, then the subagents
  assert.equal(d['dir:/k/lint'].human.n, 1);
  assert.equal(d['dir:/k/lint'].human.tok['m-1'].in, 50); // called inside agent-a: what came after it
  assert.equal(Object.keys(ix.totals.spawn).length, 0);
  assert.equal(d['agent:general-purpose'].human.n, 1);
  assert.equal(d['agent:Explore'].human.tok['m-1'].in, 1 + 7);
  assert.ok(!Object.values(d).some((k) => k.human.tok['m-1']?.in >= 1000));
  // A call inside a subagent is not one you typed: it does not start a run
  assert.deepEqual(ix.totals.seqs.s1.map((c) => [c.k, c.h]), [['dir:/k/review', true], ['agent:general-purpose', false], ['dir:/k/lint', false]]);
});

test('a skill called inside another takes the tokens from then on, up to the next prompt', () => {
  const t = run([
    typed('ship it'),
    skillCall('ship', 'r0'), toolResult(), baseDir('/k/ship'),
    reply('r1', 2),
    skillCall('review', 'r2'), toolResult(), baseDir('/k/review'),
    reply('r3', 30),
    typed('thanks'),
    reply('r4', 100),
  ]);
  const d = day(t);
  assert.equal(d['dir:/k/ship'].human.tok['m-1'].in, 2);
  assert.equal(d['dir:/k/review'].human.tok['m-1'].in, 30);
  assert.equal(d['dir:/k/review'].human.n, 1);
});

test('a task handed to an agent whose file never shows up is forgotten after two days', async () => {
  const claudeDir = tmpDir('claude');
  const dataDir = tmpDir('data');
  fs.mkdirSync(path.join(claudeDir, 'projects'), { recursive: true });
  const ix = new UsageIndex({ claudeDir, dataDir });
  const today = new Date().toISOString().slice(0, 10);
  ix.totals.spawn = { old: { key: 'dir:/k/a', day: '2026-01-01' }, now: { key: 'dir:/k/a', day: today } };
  await ix.update();
  assert.deepEqual(Object.keys(ix.totals.spawn), ['now']);
});

test('a run you start holds every token up to your next prompt: skills it calls, their calls and subagents', async () => {
  const claudeDir = tmpDir('claude');
  const dataDir = tmpDir('data');
  const dir = path.join(claudeDir, 'projects', '-tmp-work-shop');
  const lines = (rs) => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const spawn = (id, req) => ({ ...base, type: 'assistant', requestId: req, message: { model: 'm-1', usage: usage(1), content: [{ type: 'tool_use', id, name: 'Agent', input: { subagent_type: 'general-purpose', prompt: 'look' } }] } });
  fs.mkdirSync(path.join(dir, 's1', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(dir, 's1.jsonl'), lines([
    typed('ship it'),
    skillCall('ship', 'r0'), toolResult(), baseDir('/k/ship'),
    reply('r1', 2),
    skillCall('review', 'r2'), toolResult(), baseDir('/k/review'), // its own response (1) goes to the run
    reply('r3', 30),
    spawn('toolu_A', 'r4'),
    typed('thanks'),
    reply('r5', 100), // after your next prompt: not the run's
  ]));
  fs.writeFileSync(path.join(dir, 's1', 'subagents', 'agent-a.jsonl'), lines([{ ...typed('look'), isSidechain: true }, { ...reply('x1', 400), isSidechain: true }, { ...spawn('toolu_F', 'x2'), isSidechain: true }]));
  fs.writeFileSync(path.join(dir, 's1', 'subagents', 'agent-a.meta.json'), JSON.stringify({ toolUseId: 'toolu_A' }));
  // A fork started by agent-a: listed before it, and its file starts with a copy of agent-a's responses
  fs.writeFileSync(path.join(dir, 's1', 'subagents', 'agent-0.jsonl'), lines([{ ...typed('look'), isSidechain: true }, { ...reply('x1', 400), isSidechain: true }, { ...reply('f1', 5000, { timestamp: '2026-11-20T10:41:00.000Z' }), isSidechain: true }]));
  fs.writeFileSync(path.join(dir, 's1', 'subagents', 'agent-0.meta.json'), JSON.stringify({ toolUseId: 'toolu_F', isFork: true, spawnDepth: 2 }));

  const ix = new UsageIndex({ claudeDir, dataDir });
  await ix.update();
  const runs = Object.values(ix.totals.runs);
  assert.equal(runs.length, 1); // review was called inside ship: not a run of its own
  assert.equal(runs[0].k, 'dir:/k/ship');
  assert.equal(runs[0].tok['m-1'].in, 2 + 1 + 30 + 1 + 400 + 1 + 5000);

  const items = [{ id: 'ship', kind: 'skill', dir: '/k/ship', invoke: 'ship', source: 'user' }, { id: 'review', kind: 'skill', dir: '/k/review', invoke: 'review', source: 'user' }];
  const prices = { models: { 'm-1': { in: 1e6, out: 0, cw5: 0, cw1: 0, cr: 0 } } };
  const s = summarize({ totals: ix.totals, items, range: '7d', prices, dollars, today: '2026-11-20' });
  assert.deepEqual(s.items.ship.runs.map((r) => [r.proj, r.tok, r.usd, r.ms, r.open]), [['shop', 5435 * 4, 5435, 41 * 60_000, false]]);
  assert.deepEqual(s.items.review.runs, []);
});
