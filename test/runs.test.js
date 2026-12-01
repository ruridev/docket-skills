// Workflow runs from the session history: several at once, progress per step, and the four states.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRuns, flatSteps, STALE_MS } from '../server/runs.js';
import { feed } from '../server/usage.js';

const wf = { name: 'ship-it', description: 'd', steps: [
  { type: 'skill', ref: 'plan' },
  { type: 'loop', max: 3, until: { by: 'script', run: 'npm test' }, steps: [{ type: 'skill', ref: 'review' }, { type: 'gate', check: { by: 'skill', ref: 'judge' } }] },
  { type: 'gate', check: { by: 'human', ask: 'Open the PR?' } },
  { type: 'skill', ref: 'create-pr' },
] };
const items = [{ id: 'W', kind: 'skill', source: 'user', name: 'ship-it', invoke: 'ship-it', dir: '/s/ship-it', workflow: true }];
const workflows = new Map([['W', wf]]);
const NOW = Date.parse('2026-12-01T12:00:00Z');
const at = (min) => new Date(NOW - min * 60_000).toISOString();
const call = (min) => ({ k: 'dir:/s/ship-it', at: at(min), h: true });
const mark = (min, m) => ({ at: at(min), m });

test('the steps of a workflow in reading order, loops before their steps', () => {
  assert.deepEqual(flatSteps(wf.steps).map((s) => s.path), ['1', '2', '2.1', '2.2', '3', '4']);
});

test('two sessions running the same workflow are two runs, each with its own place and state', () => {
  const totals = {
    seqs: { A: [call(30)], B: [call(5)] },
    marks: {
      A: [mark(29, 'step 1'), mark(25, 'step 2'), mark(25, 'round 2 1/3'), mark(24, 'step 2.1'), mark(20, 'step 2.2'), mark(19, 'verdict 2.2 FAIL'), mark(18, 'round 2 2/3'), mark(18, 'step 2.1')],
      B: [mark(4, 'step 1'), mark(3, 'step 2'), mark(3, 'verdict 2 PASS'), mark(2, 'step 3')],
    },
    sess: { A: { file: '/f/A.jsonl', cwd: 'shop', branch: 'feature/login', who: 'human' }, B: { file: '/f/B.jsonl', cwd: 'shop', branch: 'fix/cart', who: 'auto' } },
  };
  const runs = buildRuns({ totals, items, workflows, now: NOW, mtimeOf: (f) => (f === '/f/A.jsonl' ? NOW - 60_000 : NOW - 30_000) });
  assert.equal(runs.length, 2);
  const a = runs.find((r) => r.sid === 'A');
  assert.equal(a.state, 'running');
  assert.equal(a.current, '2.1');
  assert.deepEqual(a.steps.map((s) => `${s.path}:${s.status}${s.round ? `@${s.round}` : ''}`), ['1:done', '2:done@2/3', '2.1:current', '2.2:fail', '3:todo', '4:todo']);
  assert.deepEqual([a.cwd, a.branch, a.who], ['shop', 'feature/login', 'human']);
  const b = runs.find((r) => r.sid === 'B');
  assert.equal(b.state, 'waiting', 'at a question for you');
  assert.equal(b.steps.find((s) => s.path === '2').status, 'pass');
});

test('finished, stopped without a word, and a second call in the same session', () => {
  const totals = {
    seqs: { C: [call(120), call(60)], D: [call(50)] },
    marks: {
      C: [mark(119, 'step 1'), mark(110, 'step 2'), mark(59, 'step 1'), mark(58, 'step 4'), mark(57, 'done PASS')],
      D: [mark(49, 'step 1')],
    },
    sess: { C: { file: '/f/C' }, D: { file: '/f/D' } },
  };
  const runs = buildRuns({ totals, items, workflows, now: NOW, mtimeOf: () => NOW - STALE_MS - 1000 });
  const c = runs.filter((r) => r.sid === 'C');
  assert.deepEqual(c.map((r) => [r.state, r.result]), [['done', 'PASS'], ['done', 'STOPPED']]);
  assert.equal(runs.find((r) => r.sid === 'D').state, 'stale');
});

test('the indexer keeps progress lines from Claude, not from the skill text that asks for them', () => {
  const totals = { days: {}, last: {}, seqs: {}, marks: {}, sess: {} };
  const st = { open: null, pending: null, file: '/f/S.jsonl' };
  const base = { sessionId: 'S', cwd: '/w/shop', gitBranch: 'main', entrypoint: 'cli', timestamp: '2026-12-01T10:00:00Z' };
  feed(st, { ...base, type: 'user', isMeta: true, message: { content: [{ type: 'text', text: 'write `[docket-step N]` when you start' }] } }, totals);
  feed(st, { ...base, type: 'assistant', requestId: 'r1', message: { content: [{ type: 'text', text: 'Starting.\n[docket-step 1]' }] } }, totals);
  feed(st, { ...base, type: 'assistant', requestId: 'r2', message: { content: [{ type: 'text', text: '[docket-verdict 1 PASS]\n[docket-done PASS]' }] } }, totals);
  assert.deepEqual(totals.marks.S.map((x) => x.m), ['step 1', 'verdict 1 PASS', 'done PASS']);
  assert.deepEqual(totals.sess.S, { file: '/f/S.jsonl', cwd: 'shop', branch: 'main', who: 'human' });
});

test('a progress line Claude skipped: steps before the current one, and all of a PASS run, count as passed through', () => {
  const totals = {
    seqs: { E: [call(30)], F: [call(20)] },
    marks: {
      E: [mark(29, 'step 1'), mark(28, 'verdict 2 PASS'), mark(27, 'step 3')], // 2 and 2.1 skipped
      F: [mark(19, 'step 1'), mark(18, 'verdict 3 PASS'), mark(17, 'done PASS')],
    },
    sess: { E: {}, F: {} },
  };
  const runs = buildRuns({ totals, items, workflows, now: NOW, mtimeOf: () => NOW });
  const e = runs.find((r) => r.sid === 'E');
  assert.deepEqual(e.steps.map((s) => `${s.path}:${s.status}`), ['1:done', '2:pass', '2.1:done', '2.2:done', '3:current', '4:todo']);
  const f = runs.find((r) => r.sid === 'F');
  assert.ok(f.steps.every((s) => s.status !== 'todo'));
  assert.equal(f.doneAt, at(17));
});

test('steps and rounds come from the calls Claude made, even with no step lines', () => {
  const its = [...items,
    { id: 'P', kind: 'skill', source: 'user', name: 'plan', invoke: 'plan', dir: '/s/plan' },
    { id: 'V', kind: 'skill', source: 'user', name: 'review', invoke: 'review', dir: '/s/review' },
    { id: 'J', kind: 'skill', source: 'user', name: 'judge', invoke: 'judge', dir: '/s/judge' },
  ];
  const c = (k, min) => ({ k, at: at(min), h: false });
  const totals = {
    // the workflow, then plan, review (round 1), judge, review again (round 2), judge
    seqs: { G: [call(30), c('dir:/s/plan', 29), c('dir:/s/review', 28), c('dir:/s/judge', 27), c('dir:/s/review', 26), c('dir:/s/judge', 25)] },
    marks: { G: [mark(29.5, 'step 1'), mark(27, 'verdict 2.2 FAIL')] }, // only two lines written
    sess: { G: {} },
  };
  const [g] = buildRuns({ totals, items: its, workflows, now: NOW, mtimeOf: () => NOW });
  assert.equal(g.steps.find((s) => s.path === '2').round, '2/3', 'review called twice: round 2 of 3');
  assert.equal(g.steps.find((s) => s.path === '2.1').status, 'current');
  assert.equal(g.steps.find((s) => s.path === '2.2').status, 'fail');
  assert.equal(g.steps.find((s) => s.path === '1').status, 'done');
  assert.equal(g.current, '2.1', 'the last call was review in round 2 (judge as a check has no step of its own here)');
});

test('a step line written before that step\'s own call keeps the call on that step', () => {
  // As in a real run: [docket-step 1], then the skill of step 1, then the same skill again in the repeat
  const wf2 = { name: 'w', description: 'd', steps: [
    { type: 'skill', ref: 'eli5' },
    { type: 'loop', max: 2, until: { by: 'script', run: 'true' }, steps: [{ type: 'skill', ref: 'eli5' }] },
  ] };
  const its = [...items, { id: 'E', kind: 'skill', source: 'user', name: 'eli5', invoke: 'eli5', dir: '/s/eli5' }];
  const totals = {
    seqs: { H: [call(30), { k: 'dir:/s/eli5', at: at(28), h: false }, { k: 'dir:/s/eli5', at: at(27), h: false }] },
    marks: { H: [mark(29, 'step 1'), mark(26, 'verdict 2 PASS')] },
    sess: { H: {} },
  };
  const [h] = buildRuns({ totals, items: its, workflows: new Map([['W', wf2]]), now: NOW, mtimeOf: () => NOW });
  assert.equal(h.steps.find((s) => s.path === '2').round, '1/2');
});

test('a progress line counts only on a line of its own, not when mentioned in a sentence', () => {
  const tot = { days: {}, last: {}, seqs: {}, marks: {}, sess: {} };
  const st = { open: null, pending: null, file: '/f/M.jsonl' };
  const base = { sessionId: 'M', cwd: '/w', entrypoint: 'cli', timestamp: '2026-12-01T10:00:00Z' };
  feed(st, { ...base, type: 'assistant', requestId: 'a', message: { content: [{ type: 'text', text: 'Claude writes `[docket-step 1]` before each step, like [docket-verdict 2 PASS] here.' }] } }, tot);
  feed(st, { ...base, type: 'assistant', requestId: 'b', message: { content: [{ type: 'text', text: 'Done.\n  [docket-verdict 2 PASS]  \n\n[docket-step 3]' }] } }, tot);
  assert.deepEqual(tot.marks.M.map((x) => x.m), ['verdict 2 PASS', 'step 3']);
});
