// What is running now: sessions that are inside a skill call (no prompt typed since the call) and
// were written to recently, from the session history the usage index reads.
import path from 'node:path';
import { keyMatcher } from './usage.js';

export const ACTIVE_MS = 2 * 60_000; // written to this recently: running
export const SHOW_MS = 30 * 60_000; // quiet for longer than this: not shown

/**
 * [{ sid, cwd, branch, who, start, last, state: 'active' | 'idle' | 'finished', calls: [{ id, name }], run }]
 * finished: the session's workflow run wrote its last line and no skill was called after it.
 * files: the usage index's per-file state ({ open: { sid, at }, lastAt }): lastAt is when its last user or
 * assistant line was written (not the file's write time: the app appends records when archiving).
 * runs: from runs.js, to show a workflow's steps.
 */
/**
 * The runs (usage.js totals.runs ids) still being counted: no prompt typed in their session since,
 * and the session written to in the last SHOW_MS. Subagent files are left out: they keep their run
 * after you type.
 */
export function openRuns(files, now = Date.now()) {
  const out = new Set();
  for (const [file, st] of Object.entries(files || {})) {
    if (!st.open?.run || file.includes(`${path.sep}subagents${path.sep}`)) continue;
    const last = Date.parse(st.lastAt || '') || 0;
    if (now - last <= SHOW_MS) out.add(st.open.run);
  }
  return out;
}

export function buildLive({ files, totals, items, runs = [], now = Date.now() }) {
  const match = keyMatcher(items);
  const bySid = new Map();
  for (const [file, st] of Object.entries(files || {})) {
    const sid = st.open?.sid;
    if (!sid) continue;
    const last = Date.parse(st.lastAt || '') || 0;
    if (!last || now - last > SHOW_MS) continue;
    // A session's subagents write files of their own: one entry per session, the latest write wins
    const e = bySid.get(sid) || { sid, start: st.open.at, last: 0 };
    if (st.open.at < e.start) e.start = st.open.at;
    e.last = Math.max(e.last, last);
    bySid.set(sid, e);
  }
  const out = [];
  for (const e of bySid.values()) {
    const sess = totals.sess?.[e.sid] || {};
    // The calls since the prompt that started this stretch, in order, a repeat right away once
    const calls = [];
    let lastCallAt = '';
    for (const c of [...(totals.seqs?.[e.sid] || [])].filter((x) => x.at >= e.start).sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
      const it = match(c.k);
      if (c.at > lastCallAt) lastCallAt = c.at;
      const call = it ? { id: it.id, name: it.invoke || it.name } : { id: null, name: c.k.slice(c.k.indexOf(':') + 1).split(/[\\/]/).pop() };
      if (calls[calls.length - 1]?.name !== call.name) calls.push(call);
    }
    if (!calls.length) continue;
    const run = runs.find((r) => r.sid === e.sid && r.start >= e.start) || null;
    const finished = run?.state === 'done' && run.doneAt && run.doneAt >= lastCallAt;
    out.push({
      sid: e.sid, cwd: sess.cwd || '', branch: sess.branch || '', who: sess.who || '',
      start: e.start, last: new Date(e.last).toISOString(),
      state: finished ? 'finished' : now - e.last <= ACTIVE_MS ? 'active' : 'idle', calls, run,
    });
  }
  const order = { active: 0, idle: 1, finished: 2 };
  out.sort((a, b) => order[a.state] - order[b.state] || b.last.localeCompare(a.last));
  return out;
}
