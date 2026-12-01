// Measuring a workflow: how its runs ended, and chaining by hand before and after it was made.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runStats, handChained, measure } from '../server/measure.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-02T12:00:00Z');
const iso = (daysAgo, min = 0) => new Date(NOW - daysAgo * DAY + min * 60_000).toISOString();

const items = [
  { id: 'W', kind: 'skill', source: 'user', name: 'review-loop', invoke: 'review-loop', dir: '/s/review-loop', workflow: true },
  { id: 'R', kind: 'skill', source: 'user', name: 'review', invoke: 'review', dir: '/s/review' },
  { id: 'F', kind: 'skill', source: 'user', name: 'fix', invoke: 'fix', dir: '/s/fix' },
];
const workflow = { name: 'review-loop', description: 'd', steps: [
  { type: 'loop', max: 3, until: { by: 'skill', ref: 'judge' }, steps: [{ type: 'skill', ref: 'review' }, { type: 'skill', ref: 'fix' }] },
] };
const run = (daysAgo, state, result, extra = {}) => ({
  workflowId: 'W', sid: `s${daysAgo}`, start: iso(daysAgo), last: iso(daysAgo, 30), state, result,
  steps: [{ path: '1', type: 'loop', round: extra.round || '', status: extra.loop || 'done' }, { path: '1.1', type: 'skill', ref: 'review', status: 'done' }, { path: '1.2', type: 'skill', ref: 'fix', status: extra.fix || 'done' }],
});

test('run results: endings, the median time, rounds of repeats and where runs stop', () => {
  const runs = [
    run(1, 'done', 'PASS', { round: '1/3', loop: 'pass' }),
    run(2, 'done', 'PASS', { round: '3/3', loop: 'pass' }),
    run(3, 'done', 'FAIL', { round: '3/3', loop: 'fail', fix: 'fail' }),
    run(4, 'stale', null, { fix: 'blocked' }),
    run(40, 'done', 'PASS'), // outside 30 days
  ];
  const s = runStats(runs, NOW - 30 * DAY, NOW + 1);
  assert.equal(s.runs, 4);
  assert.deepEqual(s.results, { PASS: 2, FAIL: 1, BLOCKED: 0, STOPPED: 0, stale: 1, active: 0 });
  assert.equal(s.medianMs, 30 * 60_000);
  assert.equal(s.avgRounds, 7 / 3);
  assert.deepEqual(s.trouble.map((t) => [t.path, t.fail, t.blocked]), [['1.2', 1, 1], ['1', 1, 0]]);
});

test('chained by hand: the steps in order with a prompt before each, within the window', () => {
  const c = (k, daysAgo, h) => ({ k, at: iso(daysAgo), h });
  const totals = { seqs: {
    a: [c('dir:/s/review', 20, true), c('dir:/s/fix', 20, true)], // by hand
    b: [c('dir:/s/review', 18, true), c('dir:/s/fix', 18, false)], // fix called by a skill: not by hand
    c: [c('dir:/s/fix', 16, true), c('dir:/s/review', 16, true)], // wrong order
    d: [c('dir:/s/review', 2, true), c('dir:/s/review', 2, true), c('dir:/s/fix', 2, true)], // repeat once, by hand
  } };
  assert.equal(handChained(totals, items, ['R', 'F'], NOW - 30 * DAY, NOW), 2);
  assert.equal(handChained(totals, items, ['R', 'F'], NOW - 10 * DAY, NOW), 1);
  assert.equal(handChained(totals, items, ['R'], 0, NOW), null, 'one step is not a chain');
});

test('before and after: windows of the period on both sides of when it was made, per week', () => {
  const c = (k, daysAgo, h) => ({ k, at: iso(daysAgo), h });
  const totals = { seqs: {
    a: [c('dir:/s/review', 25, true), c('dir:/s/fix', 25, true)],
    b: [c('dir:/s/review', 20, true), c('dir:/s/fix', 20, true)],
    e: [c('dir:/s/review', 3, true), c('dir:/s/fix', 3, true)],
  } };
  const runs = [run(5, 'done', 'PASS'), run(4, 'done', 'PASS'), run(1, 'running', null)];
  const created = NOW - 14 * DAY;
  const m = measure({ workflow, workflowId: 'W', created, runs, totals, items, range: '30d', now: NOW });
  assert.equal(m.chainable, true);
  assert.equal(m.compare.before.hand, 2);
  assert.equal(m.compare.after.hand, 1);
  assert.equal(m.compare.after.ran, 3);
  assert.equal(m.compare.after.days, 14, 'after is cut at now');
  assert.equal(m.compare.before.days, 11, 'before starts at the first call on record (25 days ago)');
  assert.equal(m.stats.runs, 3);
  assert.equal(m.stats.results.active, 1);
});

test('a workflow written by hand: runs, time, and how often each step was called; no verdicts or before and after', () => {
  const hw = { name: 'ship', hand: true, steps: [{ type: 'skill', ref: 'review' }, { type: 'skill', ref: 'fix' }] };
  const hrun = (daysAgo, fix, review = 'done') => ({ workflowId: 'H', sid: `h${daysAgo}`, start: iso(daysAgo), last: iso(daysAgo, 20), state: 'done', result: null,
    steps: [{ path: '1', type: 'skill', ref: 'review', status: review }, { path: '2', type: 'skill', ref: 'fix', status: fix }] });
  const m = measure({ workflow: hw, workflowId: 'H', created: null, runs: [hrun(1, 'done'), hrun(2, 'todo'), hrun(3, 'done'), hrun(4, 'todo', 'todo')], totals: { seqs: {} }, items, range: '30d', now: NOW });
  assert.equal(m.hand, true);
  assert.equal(m.stats.runs, 4);
  assert.equal(m.stats.reached, 3, 'the run that called none of its steps');
  assert.equal(m.stats.medianMs, 20 * 60_000);
  assert.deepEqual(m.steps.map((s) => [s.ref, s.called]), [['review', 3], ['fix', 2]]);
  assert.equal(m.compare, null);
});
