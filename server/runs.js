// Runs of workflow skills, from the session history: each call of a workflow skill starts a run in
// its session, and the progress lines Claude writes after it (see workflow.js) say where it is.
// Several sessions can run the same workflow at once; each is its own run.
import { keyMatcher } from './usage.js';

export const STALE_MS = 15 * 60_000; // no new lines in the session for this long: it stopped or was closed

/** The steps of a workflow in reading order: [{ path, type, ref?, check?, max? }], loops before their steps. */
export function flatSteps(steps, prefix = '') {
  return steps.flatMap((s, i) => {
    const path = prefix ? `${prefix}.${i + 1}` : String(i + 1);
    const own = { path, type: s.type, ref: s.ref, check: s.type === 'gate' ? s.check : s.type === 'loop' ? s.until : undefined, max: s.max };
    return s.type === 'loop' ? [own, ...flatSteps(s.steps, path)] : [own];
  });
}

/**
 * runs: [{ workflowId, sid, start, last, cwd, branch, who, state, result, current, steps }]
 *   state: 'running' | 'waiting' (at a question for you) | 'done' | 'stale' (no new lines for a while)
 *   steps: [{ path, type, ref, status: 'todo' | 'current' | 'done' | 'pass' | 'fail' | 'blocked', round }]
 * workflows: Map(item id -> workflow from workflow.js parse). mtimeOf(file): when a session file was last written.
 */
export function buildRuns({ totals, items, workflows, now = Date.now(), mtimeOf = () => 0, perWorkflow = 10 }) {
  const match = keyMatcher(items);
  const runs = [];
  for (const [sid, calls] of Object.entries(totals.seqs || {})) {
    const all = [...calls].sort((a, b) => String(a.at).localeCompare(String(b.at))).map((c) => ({ at: c.at, it: match(c.k) }));
    const starts = all.filter((c) => c.it && workflows.has(c.it.id));
    if (!starts.length) continue;
    const marks = [...(totals.marks?.[sid] || [])].sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const sess = totals.sess?.[sid] || {};
    starts.forEach((c, i) => {
      const end = starts[i + 1]?.at;
      const inRun = (at) => at >= c.at && (!end || at < end);
      const mine = marks.filter((m) => inRun(m.at));
      // The skills and agents it called, which are always on record (progress lines are not)
      const used = all.filter((x) => x.it && x !== c && inRun(x.at) && x.at > c.at).map((x) => ({ at: x.at, kind: x.it.kind, name: x.it.invoke || x.it.name }));
      runs.push(runOf(c.it.id, workflows.get(c.it.id), sid, c.at, mine, used, sess, now, mtimeOf, !!end));
    });
  }
  // Running first, then waiting, stopped, finished; newest first in each
  const order = { running: 0, waiting: 1, stale: 2, done: 3 };
  runs.sort((a, b) => order[a.state] - order[b.state] || String(b.start).localeCompare(String(a.start)));
  const seen = new Map();
  return runs.filter((r) => { const n = (seen.get(r.workflowId) || 0) + 1; seen.set(r.workflowId, n); return n <= perWorkflow; });
}

function runOf(workflowId, wf, sid, start, marks, used, sess, now, mtimeOf, followedByAnother) {
  const flat = flatSteps(wf.steps);
  const verdicts = {};
  const rounds = {};
  const callRounds = {};
  const reached = new Set();
  let current = '';
  let result = null;
  let doneAt = null;
  // The last step of a repeat, by index: a call of its first step again while still inside starts a round
  const parentOf = (p) => (p.includes('.') ? p.slice(0, p.lastIndexOf('.')) : null);
  const spanEnd = (loopPath) => flat.reduce((end, s, j) => (s.path.startsWith(`${loopPath}.`) ? j : end), -1);
  let cursor = 0;
  const events = [...marks.map((m) => ({ at: m.at, m: m.m })), ...used.map((c) => ({ at: c.at, call: c }))]
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  for (const e of events) {
    if (e.call) {
      const fits = (st) => (st.type === 'skill' || st.type === 'agent') && st.type === e.call.kind && st.ref === e.call.name;
      let i = flat.findIndex((st, j) => j >= cursor && fits(st));
      if (i < 0) i = flat.findIndex((st, j) => j < cursor && fits(st) && st.path.endsWith('.1') && cursor - 1 <= spanEnd(parentOf(st.path)));
      if (i < 0) continue; // a call that is not one of its steps (a skill a step used, say)
      const st = flat[i];
      reached.add(st.path);
      current = st.path;
      cursor = i + 1;
      const loop = parentOf(st.path);
      if (loop && st.path.endsWith('.1')) { callRounds[loop] = (callRounds[loop] || 0) + 1; reached.add(loop); }
      continue;
    }
    const [kind, ...rest] = e.m.split(' ');
    // A step line means that step is starting: its own call may still come, so the cursor stays on it
    if (kind === 'step') { current = rest[0]; reached.add(rest[0]); const j = flat.findIndex((st) => st.path === rest[0]); if (j >= 0) cursor = Math.max(cursor, j); }
    else if (kind === 'round') { rounds[rest[0]] = rest[1]; reached.add(rest[0]); current = rest[0]; }
    else if (kind === 'verdict') { const v = String(rest[1] || '').toUpperCase(); if (['PASS', 'FAIL', 'BLOCKED'].includes(v)) verdicts[rest[0]] = v; }
    else if (kind === 'done') { result = String(rest[0] || '').toUpperCase(); doneAt = e.at; }
  }
  for (const [loop, n] of Object.entries(callRounds)) {
    if (!rounds[loop]) rounds[loop] = `${n}/${flat.find((st) => st.path === loop)?.max || n}`;
  }
  const steps = flat.map((s) => ({
    ...s,
    round: rounds[s.path] || '',
    status: verdicts[s.path] ? verdicts[s.path].toLowerCase() : s.path === current ? 'current' : reached.has(s.path) ? 'done' : 'todo',
  }));
  // Claude sometimes skips a progress line. A step before the current one was passed through, and a
  // run that ended in PASS went through every step.
  const at = steps.findIndex((s) => s.path === current);
  for (const [i, s] of steps.entries()) if (s.status === 'todo' && (i < at || result === 'PASS')) s.status = 'done';
  const fileTime = mtimeOf(sess.file);
  const last = Math.max(fileTime || 0, Date.parse(events[events.length - 1]?.at || start) || 0);
  const here = steps.find((s) => s.path === current);
  // A later call of a workflow in the same session ends this run, finished or not
  const state = result || followedByAnother ? 'done'
    : here && here.type === 'gate' && here.check?.by === 'human' && !verdicts[current] ? 'waiting'
    : now - last > STALE_MS ? 'stale' : 'running';
  return { workflowId, sid, start, last: new Date(last).toISOString(), cwd: sess.cwd || '', branch: sess.branch || '', who: sess.who || '', state, result: result || (followedByAnother ? 'STOPPED' : null), doneAt, current, steps };
}
