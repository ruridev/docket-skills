// What is running now: sessions that are inside a skill call (no prompt typed since the call) and
// were written to recently, from the session history the usage index reads.
import { keyMatcher } from './usage.js';

export const ACTIVE_MS = 2 * 60_000; // written to this recently: running
export const SHOW_MS = 30 * 60_000; // quiet for longer than this: not shown

/**
 * [{ sid, cwd, branch, who, start, last, state: 'active' | 'idle', calls: [{ id, name }], run }]
 * files: the usage index's per-file state ({ open: { sid, at } }). runs: from runs.js, to show a
 * workflow's steps. mtimeOf(file): when a session file was last written.
 */
export function buildLive({ files, totals, items, runs = [], now = Date.now(), mtimeOf = () => 0 }) {
  const match = keyMatcher(items);
  const bySid = new Map();
  for (const [file, st] of Object.entries(files || {})) {
    const sid = st.open?.sid;
    if (!sid) continue;
    const last = mtimeOf(file);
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
    for (const c of [...(totals.seqs?.[e.sid] || [])].filter((x) => x.at >= e.start).sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
      const it = match(c.k);
      const call = it ? { id: it.id, name: it.invoke || it.name } : { id: null, name: c.k.slice(c.k.indexOf(':') + 1).split(/[\\/]/).pop() };
      if (calls[calls.length - 1]?.name !== call.name) calls.push(call);
    }
    if (!calls.length) continue;
    const run = runs.find((r) => r.sid === e.sid && r.start >= e.start && r.state !== 'done') || null;
    out.push({
      sid: e.sid, cwd: sess.cwd || '', branch: sess.branch || '', who: sess.who || '',
      start: e.start, last: new Date(e.last).toISOString(),
      state: now - e.last <= ACTIVE_MS ? 'active' : 'idle', calls, run,
    });
  }
  out.sort((a, b) => (a.state === b.state ? b.last.localeCompare(a.last) : a.state === 'active' ? -1 : 1));
  return out;
}
