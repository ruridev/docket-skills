// Workflow candidates: skills you call in the same order again and again, found in the order of
// calls within each session (usage totals, `seqs`). Reads only.
import { keyMatcher } from './usage.js';

/**
 * [{ steps: [ids], sessions, human, inside, mixed, kind: 'human' | 'inside', last }]
 * - Only runs of 2 to maxLen calls in a row within one session; a call repeated right away counts once.
 * - sessions: how many sessions have the run. human / inside: in how many of them every step after the
 *   first came after a prompt you typed (you chained them), or with no prompt in between (a skill went
 *   on by itself, so it is a workflow already).
 * - A run is left out when a longer run that contains it appears in just as many sessions.
 */
export function findFlows({ totals, items, since = '', minSessions = 3, maxLen = 4 }) {
  const match = keyMatcher(items);
  const found = new Map(); // "id>id>id" -> { steps, sids: Map(sid -> 'human' | 'inside' | 'mixed'), last }

  for (const [sid, calls] of Object.entries(totals.seqs || {})) {
    // In order, mapped to items; a call to something not in the list breaks the run
    const seq = [];
    for (const c of [...calls].sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
      if (since && c.at < since) continue;
      const it = match(c.k);
      if (!it) { seq.push(null); continue; }
      const prev = seq[seq.length - 1];
      if (prev && prev.id === it.id) continue;
      seq.push({ id: it.id, h: c.h, at: c.at });
    }
    for (let i = 0; i < seq.length; i++) {
      for (let len = 2; len <= maxLen && i + len <= seq.length; len++) {
        const run = seq.slice(i, i + len);
        if (run.some((x) => !x)) break;
        const links = run.slice(1).map((x) => x.h);
        const how = links.every(Boolean) ? 'human' : links.some(Boolean) ? 'mixed' : 'inside';
        const key = run.map((x) => x.id).join('>');
        const f = found.get(key) || { steps: run.map((x) => x.id), sids: new Map(), last: '' };
        // The same run twice in a session, once chained by you and once not: mixed
        if (!f.sids.has(sid)) f.sids.set(sid, how); else if (f.sids.get(sid) !== how) f.sids.set(sid, 'mixed');
        if (run[len - 1].at > f.last) f.last = run[len - 1].at;
        found.set(key, f);
      }
    }
  }

  let flows = [...found.entries()].map(([key, f]) => {
    const kinds = [...f.sids.values()];
    const human = kinds.filter((k) => k === 'human').length;
    const inside = kinds.filter((k) => k === 'inside').length;
    // Mostly no prompt in between: a skill already runs the next one. Otherwise you had a hand in it.
    return { key, steps: f.steps, sessions: f.sids.size, human, inside, mixed: f.sids.size - human - inside, kind: inside * 2 > f.sids.size ? 'inside' : 'human', last: f.last };
  }).filter((f) => f.sessions >= minSessions);

  // A run inside a longer one that appears just as often adds nothing
  flows = flows.filter((f) => !flows.some((g) => g !== f && g.steps.length > f.steps.length && g.sessions >= f.sessions && `>${g.key}>`.includes(`>${f.key}>`)));
  flows.sort((a, b) => b.sessions - a.sessions || b.steps.length - a.steps.length || b.last.localeCompare(a.last));
  return flows.map(({ key, ...f }) => f);
}

/** A SKILL.md draft that runs the steps in order. Plain text from a template; nothing is written. */
export function draftSkill(flow, items) {
  const steps = flow.steps.map((id) => items.find((i) => i.id === id)).filter(Boolean);
  const call = (it) => it.invoke || it.name;
  const short = (it) => call(it).split(':').pop();
  const name = `flow-${short(steps[0])}-to-${short(steps[steps.length - 1])}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').slice(0, 64);
  const chain = steps.map(call).join(', then ');
  const lines = [
    '---',
    `name: ${name}`,
    `description: Runs ${chain}, in that order. Use when you would otherwise call these skills one after another.`,
    '---',
    '',
    `# ${steps.map(call).join(' → ')}`,
    '',
    `You have run these skills in this order in ${flow.sessions} sessions. Run them in order with the Skill tool.`,
    'Carry what each step produced into the next one. If a step fails or needs a decision, stop and ask before going on.',
    '',
    '## Steps',
    '',
    ...steps.map((it, i) => `${i + 1}. \`${call(it)}\`${it.description ? ` — ${it.description.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`),
    '',
  ];
  return { name, text: lines.join('\n') };
}
