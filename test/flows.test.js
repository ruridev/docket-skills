// Workflow candidates: the call order kept per session, runs found in it, and the SKILL.md draft.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { feed } from '../server/usage.js';
import { findFlows, draftSkill } from '../server/flows.js';

const items = ['plan', 'build', 'review', 'ship', 'other'].map((n) => ({ id: n, kind: 'skill', source: 'user', name: n, invoke: n, dir: `/s/${n}`, enabled: true, description: `Does ${n}.` }));

// Calls of one session as [name, typed-before?]
const seq = (calls) => calls.map(([n, h], i) => ({ k: `dir:/s/${n}`, at: `2026-11-20T10:${String(i).padStart(2, '0')}:00Z`, h }));
const totals = (sessions) => ({ days: {}, last: {}, seqs: Object.fromEntries(sessions.map((s, i) => [`s${i}`, seq(s)])) });

test('the indexer keeps the order of calls, and whether you typed a prompt before each one', () => {
  const base = { sessionId: 'S', cwd: '/w', entrypoint: 'cli' };
  const typed = (t, at) => ({ ...base, timestamp: at, type: 'user', message: { content: t } });
  const call = (n, req, at) => ({ ...base, timestamp: at, type: 'assistant', requestId: req, message: { model: 'm', usage: {}, content: [{ type: 'tool_use', name: 'Skill', input: { skill: n } }] } });
  const tot = { days: {}, last: {}, seqs: {} };
  const st = { open: null, pending: null };
  for (const r of [
    typed('go', '2026-11-20T10:00:00Z'), call('plan', 'r1', '2026-11-20T10:01:00Z'),
    { ...base, timestamp: '2026-11-20T10:02:00Z', type: 'assistant', requestId: 'r2', message: { usage: {}, content: [] } },
    call('build', 'r3', '2026-11-20T10:03:00Z'), // the skill went on by itself
    typed('now review', '2026-11-20T10:04:00Z'), call('review', 'r4', '2026-11-20T10:05:00Z'),
    typed('thanks', '2026-11-20T10:06:00Z'),
  ]) feed(st, r, tot);
  assert.deepEqual(tot.seqs.S.map((c) => [c.k, c.h]), [['skill:plan', true], ['skill:build', false], ['skill:review', true]]);
});

test('runs seen in 3 sessions are candidates; chained by you or inside a skill', () => {
  const t = totals([
    [['plan', true], ['build', true], ['review', true]],
    [['plan', true], ['build', true], ['review', true], ['ship', true]],
    [['other', true], ['plan', true], ['build', true], ['review', true]],
    [['review', true], ['ship', false]],
    [['review', true], ['ship', false]],
    [['review', true], ['ship', false]],
  ]);
  const f = findFlows({ totals: t, items });
  const show = f.map((x) => `${x.steps.join('>')} ${x.sessions} ${x.kind}`);
  assert.deepEqual(show, ['review>ship 4 inside', 'plan>build>review 3 human']);
  // plan>build appears in exactly the sessions plan>build>review does: left out
  assert.ok(!show.some((x) => x.startsWith('plan>build ')));
});

test('a call repeated right away counts once; a call to something unknown breaks the run; the period filters', () => {
  const t = totals([
    [['plan', true], ['plan', true], ['build', true]],
    [['plan', true], ['gone', true], ['build', true]],
    [['plan', true], ['build', true]],
    [['plan', true], ['build', true]],
  ]);
  assert.equal(findFlows({ totals: t, items })[0].sessions, 3);
  assert.equal(findFlows({ totals: t, items, since: '2027-01-01' }).length, 0);
});

test('the draft names the steps in order and is plain SKILL.md', () => {
  const d = draftSkill({ steps: ['plan', 'build', 'review'], sessions: 5 }, items);
  assert.equal(d.name, 'flow-plan-to-review');
  assert.match(d.text, /^---\nname: flow-plan-to-review\ndescription: Runs plan, then build, then review/);
  assert.match(d.text, /1\. `plan` — Does plan\.\n2\. `build`/);
});
