// Did a workflow help? Two things, from the session history:
// - its runs: how they ended, how long they took, how many rounds its repeats needed, where they stop;
// - before and after it was made: how often you still chained its skills by hand, next to how often
//   the workflow ran instead.
import { keyMatcher } from './usage.js';
import { flatSteps } from './runs.js';

const DAY = 86_400_000;
const RANGE_DAYS = { '7d': 7, '30d': 30, '90d': 90 };

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Results of runs that started in [from, to). runs: from runs.js for this workflow (all of them). */
export function runStats(runs, from, to) {
  const mine = runs.filter((r) => Date.parse(r.start) >= from && Date.parse(r.start) < to);
  const results = { PASS: 0, FAIL: 0, BLOCKED: 0, STOPPED: 0, stale: 0, active: 0 };
  const durations = [];
  const rounds = [];
  const trouble = {};
  for (const r of mine) {
    if (r.state === 'done') results[results[r.result] !== undefined ? r.result : 'STOPPED']++;
    else if (r.state === 'stale') results.stale++;
    else results.active++;
    if (r.state === 'done') durations.push(Date.parse(r.last) - Date.parse(r.start));
    // The round a repeat reached: "2/3" -> 2
    for (const s of r.steps) {
      if (s.type === 'loop' && s.round) rounds.push(Number(s.round.split('/')[0]) || 0);
      if (s.status === 'fail' || s.status === 'blocked') {
        const t = (trouble[s.path] ||= { path: s.path, type: s.type, ref: s.ref, check: s.check, fail: 0, blocked: 0 });
        t[s.status]++;
      }
    }
  }
  return {
    runs: mine.length, results,
    medianMs: median(durations),
    avgRounds: rounds.length ? rounds.reduce((a, b) => a + b, 0) / rounds.length : null,
    trouble: Object.values(trouble).sort((a, b) => b.fail + b.blocked - (a.fail + a.blocked)).slice(0, 3),
  };
}

/**
 * Sessions where the workflow's skills were chained by hand, in its order, in [from, to): every step
 * after the first came after a prompt you typed. ids: the item ids of its skill and agent steps.
 */
export function handChained(totals, items, ids, from, to) {
  if (ids.length < 2) return null;
  const match = keyMatcher(items);
  let n = 0;
  for (const calls of Object.values(totals.seqs || {})) {
    const seq = [];
    for (const c of [...calls].sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
      const t = Date.parse(c.at);
      if (!(t >= from && t < to)) continue;
      const it = match(c.k);
      const id = it ? it.id : null;
      if (seq.length && seq[seq.length - 1].id === id && id) continue;
      seq.push({ id, h: c.h });
    }
    const found = seq.some((_, i) => ids.every((id, j) => seq[i + j]?.id === id && (j === 0 || seq[i + j].h)));
    if (found) n++;
  }
  return n;
}

/**
 * Everything the measure tab shows. created: when the workflow was first saved (ms). range: the
 * period chosen in the header; before and after are windows of that length on each side of created.
 */
/** A run that called at least one of its steps */
export const reachedStep = (r) => r.steps.some((x) => x.status !== 'todo');

export function measure({ workflow, workflowId, created, runs, totals, items, range, now = Date.now() }) {
  const mine = runs.filter((r) => r.workflowId === workflowId);
  const days = RANGE_DAYS[range];
  const from = days ? now - days * DAY : 0;
  const stats = runStats(mine, from, now + 1);
  if (workflow.hand) {
    // Written by hand: no verdicts and no date it was made; how often each step was called instead
    const inRange = mine.filter((r) => Date.parse(r.start) >= from);
    const order = inRange[0]?.steps || workflow.steps.map((s) => ({ type: s.type, ref: s.ref }));
    const steps = order.map((s) => ({ type: s.type, ref: s.ref, called: inRange.filter((r) => r.steps.some((x) => x.ref === s.ref && x.type === s.type && x.status !== 'todo')).length }));
    // Runs that called at least one of its steps, and their time from start to the last call
    const reached = inRange.filter(reachedStep);
    const durations = reached.filter((r) => r.state === 'done').map((r) => Date.parse(r.last) - Date.parse(r.start));
    return { hand: true, created: null, range, stats: { ...stats, medianMs: median(durations), reached: reached.length }, steps, compare: null, chainable: false };
  }

  const ids = flatSteps(workflow.steps)
    .filter((s) => s.type === 'skill' || s.type === 'agent')
    .map((s) => items.find((i) => i.kind === s.type && (i.invoke || i.name) === s.ref)?.id)
    .filter(Boolean);
  let compare = null;
  if (created && ids.length >= 2) {
    const firstSeen = Math.min(...Object.values(totals.seqs || {}).flat().map((c) => Date.parse(c.at)).filter(Number.isFinite), created);
    const len = days ? days * DAY : Math.max(now - created, created - firstSeen);
    const after = { from: created, to: Math.min(now, created + len) };
    const before = { from: Math.max(firstSeen, created - len), to: created };
    const weeks = (w) => Math.max(1 / 7, (w.to - w.from) / (7 * DAY));
    const side = (w) => {
      const hand = handChained(totals, items, ids, w.from, w.to);
      const ran = mine.filter((r) => Date.parse(r.start) >= w.from && Date.parse(r.start) < w.to).length;
      return { from: new Date(w.from).toISOString(), to: new Date(w.to).toISOString(), days: Math.round((w.to - w.from) / DAY), hand, ran, handPerWeek: hand / weeks(w), ranPerWeek: ran / weeks(w) };
    };
    compare = { before: side(before), after: side(after) };
  }
  return { created: created ? new Date(created).toISOString() : null, range, stats, compare, chainable: ids.length >= 2 };
}
