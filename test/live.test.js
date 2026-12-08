import path from 'node:path';
// Running now: sessions inside a skill call, written to recently; one entry per session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLive, openRuns, ACTIVE_MS, SHOW_MS } from '../server/live.js';

const NOW = Date.parse('2026-12-02T10:00:00Z');
const at = (min) => new Date(NOW - min * 60_000).toISOString();
const items = [
  { id: 'R', kind: 'skill', source: 'user', name: 'review', invoke: 'review', dir: '/s/review' },
  { id: 'F', kind: 'skill', source: 'user', name: 'fix', invoke: 'fix', dir: '/s/fix' },
];

test('sessions inside a call: running, idle, too old to show, and a subagent file merged', () => {
  const lastAt = (ms) => new Date(ms).toISOString();
  const files = {
    '/p/A.jsonl': { open: { sid: 'A', at: at(10) }, lastAt: lastAt(NOW - 5 * 60_000) },
    '/p/A/subagents/x.jsonl': { open: { sid: 'A', at: at(8) }, lastAt: lastAt(NOW - 30_000) },
    '/p/B.jsonl': { open: { sid: 'B', at: at(20) }, lastAt: lastAt(NOW - 10 * 60_000) },
    '/p/C.jsonl': { open: { sid: 'C', at: at(90) }, lastAt: lastAt(NOW - SHOW_MS - 1) },
    '/p/D.jsonl': { open: null, lastAt: lastAt(NOW) }, // a prompt was typed after its last call
  };
  const totals = {
    seqs: {
      A: [{ k: 'dir:/s/review', at: at(60) }, { k: 'dir:/s/review', at: at(10) }, { k: 'dir:/s/fix', at: at(9) }, { k: 'dir:/s/fix', at: at(8) }],
      B: [{ k: 'skill:gone-now', at: at(20) }],
    },
    sess: { A: { cwd: 'shop', branch: 'feat', who: 'human' }, B: { cwd: 'blog', who: 'auto' } },
  };
  const runs = [{ sid: 'A', start: at(10), state: 'running', steps: [] }];
  const live = buildLive({ files, totals, items, runs, now: NOW });
  assert.deepEqual(live.map((e) => [e.sid, e.state]), [['A', 'active'], ['B', 'idle']]);
  const a = live[0];
  assert.deepEqual(a.calls.map((c) => c.name), ['review', 'fix'], 'only calls since the prompt, a repeat once');
  assert.equal(a.last, new Date(NOW - 30_000).toISOString(), 'the subagent wrote last');
  assert.equal(a.run.sid, 'A');
  assert.deepEqual([a.cwd, a.branch, a.who], ['shop', 'feat', 'human']);
  assert.deepEqual(live[1].calls, [{ id: null, name: 'gone-now' }]);
  assert.ok(NOW - (NOW - 10 * 60_000) > ACTIVE_MS);
});

test('a session whose workflow run has finished is shown as finished, until a skill is called again', () => {
  const files = { '/p/G.jsonl': { open: { sid: 'G', at: at(10) }, lastAt: new Date(NOW).toISOString() } };
  const totals = { seqs: { G: [{ k: 'dir:/s/review', at: at(10) }] }, sess: {} };
  const done = { sid: 'G', start: at(10), state: 'done', result: 'PASS', doneAt: at(5), steps: [] };
  const [g] = buildLive({ files, totals, items, runs: [done], now: NOW });
  assert.equal(g.state, 'finished');
  totals.seqs.G.push({ k: 'dir:/s/fix', at: at(2) });
  assert.equal(buildLive({ files, totals, items, runs: [done], now: NOW })[0].state, 'active');
});

test('a run is still being counted while no prompt has been typed in its session and it was written to lately', () => {
  const now = Date.parse('2026-11-20T10:30:00Z');
  const files = {
    '/p/s1.jsonl': { open: { run: 's1#a' }, lastAt: '2026-11-20T10:20:00Z' },
    '/p/s2.jsonl': { open: { run: 's2#a' }, lastAt: '2026-11-20T09:00:00Z' }, // quiet too long
    '/p/s3.jsonl': { open: null, lastAt: '2026-11-20T10:29:00Z' }, // a prompt typed since
    [`/p/s3${path.sep}subagents${path.sep}agent-a.jsonl`]: { open: { run: 's3#a' }, lastAt: '2026-11-20T10:29:00Z' },
  };
  assert.deepEqual([...openRuns(files, now)], ['s1#a']);
});
