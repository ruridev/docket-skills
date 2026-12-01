// Counting calls and tokens from session files: what counts, where tokens go, and reading only what is new.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { UsageIndex, feed, worthParsing, summarize, daysOf } from '../server/usage.js';
import { dollars } from '../server/price.js';
import { tmpDir } from './helpers.js';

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

test('a command that loads no skill is keyed by its name; a second call in one stretch is counted without tokens', () => {
  const t = run([
    typed('<command-name>/git:sync</command-name>'),
    reply('r1', 3),
    skillCall('helper', 'r2'),
    toolResult(),
    reply('r3', 4),
  ]);
  const d = day(t);
  assert.equal(d['cmd:git:sync'].human.n, 1);
  assert.equal(d['cmd:git:sync'].human.tok['m-1'].in, 7);
  assert.equal(d['skill:helper'].human.n, 1);
  assert.deepEqual(d['skill:helper'].human.tok, {});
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
  assert.ok(!worthParsing(JSON.stringify(recs[5]), { open: null, called: false }));
});
