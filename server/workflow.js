// Workflow skills: a SKILL.md with plain step-by-step instructions for Claude, plus the steps as JSON
// in a comment at the end, so the editor can read it back. The SKILL.md is the only copy: it works
// in Claude Code without docket-skills.
//
// A workflow: { name, description, steps } where a step is one of
//   { type: 'skill', ref, note, produces }   run a skill with the Skill tool
//   { type: 'agent', ref, note, produces }   hand the task to an agent with the Agent tool
//                                     (produces: what the step must hand on, e.g. "PR URL and commit SHA")
//   { type: 'gate', check }           go on only if the check passes
//   { type: 'loop', max, until: check, steps }   repeat the steps until the check passes, max times
// and a check is { by: 'script', run } | { by: 'human', ask } | { by: 'skill' | 'agent', ref }.
// Every check ends in PASS, FAIL or BLOCKED (it could not be run, or what it needs is missing).
// A skill or agent used as a check must end its answer with one of those words on a line of its own.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { lineDiff } from './disable.js';
import { readJson, writeJson } from './store.js';

export const MARK = '<!-- docket-workflow v1';
const MAX_STEPS = 30;
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ANY_REF = { skill: { has: () => true }, agent: { has: () => true } };
const oneLine = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// ---------- checking what the editor sends ----------

function checkOf(c, refs, where, errors) {
  const by = c?.by;
  if (by === 'script') {
    const run = oneLine(c.run, 500);
    if (!run) errors.push(`${where}: command`);
    return { by, run };
  }
  if (by === 'human') {
    const ask = oneLine(c.ask, 300);
    if (!ask) errors.push(`${where}: question`);
    return { by, ask };
  }
  if (by === 'skill' || by === 'agent') {
    const ref = oneLine(c.ref, 120);
    if (!refs[by].has(ref)) errors.push(`${where}: unknown ${by} ${ref || '(none)'}`);
    return { by, ref };
  }
  errors.push(`${where}: check`);
  return { by: 'human', ask: '' };
}

function stepOf(s, refs, where, errors, inLoop) {
  const type = s?.type;
  if (type === 'skill' || type === 'agent') {
    const ref = oneLine(s.ref, 120);
    if (!refs[type].has(ref)) errors.push(`${where}: unknown ${type} ${ref || '(none)'}`);
    return { type, ref, note: oneLine(s.note, 300), produces: oneLine(s.produces, 200) };
  }
  if (type === 'gate') return { type, check: checkOf(s.check, refs, where, errors) };
  if (type === 'loop' && !inLoop) {
    const max = Math.trunc(Number(s.max));
    if (!(max >= 1 && max <= 10)) errors.push(`${where}: max 1-10`);
    const steps = (Array.isArray(s.steps) ? s.steps : []).slice(0, MAX_STEPS).map((x, i) => stepOf(x, refs, `${where}.${i + 1}`, errors, true));
    if (!steps.length) errors.push(`${where}: empty loop`);
    return { type, max: Math.min(10, Math.max(1, max || 1)), until: checkOf(s.until, refs, `${where} until`, errors), steps };
  }
  errors.push(`${where}: ${inLoop && type === 'loop' ? 'loop in loop' : 'type'}`);
  return { type: 'gate', check: { by: 'human', ask: '' } };
}

/**
 * Cleans up a workflow from the editor. refs: { skill: Set(names you can call), agent: Set(...) }.
 * Returns { value, errors }: value is always usable for a preview; errors must be empty to save.
 */
export function normalize(input, refs) {
  const errors = [];
  const name = String(input?.name ?? '').trim();
  if (!NAME.test(name)) errors.push('name');
  const description = oneLine(input?.description, 1024);
  if (!description) errors.push('description');
  const raw = Array.isArray(input?.steps) ? input.steps : [];
  if (!raw.length) errors.push('steps');
  if (raw.length > MAX_STEPS) errors.push('too many steps');
  const steps = raw.slice(0, MAX_STEPS).map((s, i) => stepOf(s, refs, String(i + 1), errors, false));
  return { value: { name, description, steps }, errors };
}

// ---------- to SKILL.md ----------

const code = (s) => '`' + String(s).replace(/`/g, "'") + '`';

function checkText(c) {
  if (c.by === 'script') return `run ${code(c.run)} in a terminal: PASS if it exits with 0, FAIL if it exits with anything else, BLOCKED if it cannot be run`;
  if (c.by === 'human') return `ask the user: "${c.ask}" and wait for their answer: PASS if they approve, FAIL if they don't`;
  return `run the ${code(c.ref)} ${c.by === 'skill' ? 'skill (Skill tool)' : 'agent (Agent tool)'} on the work so far: the last line of its answer is the verdict, PASS, FAIL or BLOCKED`;
}

// Each step starts with its own progress line, written right there: a list of them at the top alone
// was skipped in real runs.
const mark = (line) => `Write \`${line}\` first.`;
const verdictLine = (num) => `Then write \`[docket-verdict ${num} PASS]\`, \`[docket-verdict ${num} FAIL]\` or \`[docket-verdict ${num} BLOCKED]\`.`;

function stepText(s, num) {
  const note = s.note ? ` ${s.note}` : '';
  const produces = s.produces ? ` It must produce: ${s.produces}.` : '';
  const start = mark(`[docket-step ${num}]`);
  if (s.type === 'skill') return [`${num}. ${start} Run the ${code(s.ref)} skill with the Skill tool.${note}${produces}`];
  if (s.type === 'agent') return [`${num}. ${start} Hand the task to the ${code(s.ref)} agent with the Agent tool.${note}${produces}`];
  if (s.type === 'gate') return [`${num}. ${start} Check: ${checkText(s.check)}. ${verdictLine(num)} Go on only on PASS. On FAIL, stop and tell the user what failed. On BLOCKED, stop and tell the user what is missing.`];
  const inner = s.steps.length === 1 ? `step ${num}.1` : `steps ${num}.1 to ${num}.${s.steps.length}`;
  return [
    `${num}. ${start} Repeat ${inner}, at most ${s.max} time${s.max > 1 ? 's' : ''}, until this check is PASS: ${checkText(s.until)}.`,
    `   At the start of each round R, write \`[docket-round ${num} R/${s.max}]\`. After each round, run the check and write its verdict as \`[docket-verdict ${num} …]\`.`,
    ...s.steps.flatMap((x, i) => stepText(x, `${num}.${i + 1}`).map((l) => `   ${l}`)),
    `   On FAIL, start the next round. On BLOCKED, stop at once and tell the user what is missing: another round would not help.`,
    `   After ${s.max} round${s.max > 1 ? 's' : ''} without PASS, stop and ask the user how to go on.`,
  ];
}

/** The SKILL.md text for a workflow (from normalize). */
export function render(w) {
  // "-->" inside a string would end the comment: write its ">" as a JSON escape
  // created: when it was first saved (kept on later saves), for comparing before and after
  const json = JSON.stringify(w.created ? { created: w.created, steps: w.steps } : { steps: w.steps }, null, 2).replace(/-->/g, '--\\u003e');
  return [
    '---',
    `name: ${w.name}`,
    `description: ${w.description.replace(/\n/g, ' ')}`,
    '---',
    '',
    `# ${w.name}`,
    '',
    'Follow these steps in order. Do not skip a step. If a step cannot be done, stop and tell the user why.',
    '',
    '- Hand on what each step produced to the next one. When a step says what it must produce, check it is there before going on; a check that is missing what earlier steps had to produce is BLOCKED.',
    '- Every check ends in PASS, FAIL or BLOCKED. BLOCKED means it could not be run, or something it needs is missing.',
    '- A PASS holds only for what was checked. If anything changes after it (new commits, edited files), run that check again before relying on it.',
    '- At the end, report what each step produced and every verdict, with what it was checked on (for example the commit SHA).',
    '',
    '## Progress lines',
    '',
    'Each step below says which line to write, exactly and on a line of its own, so the progress can be followed (docket-skills reads them). Do not skip them, also for steps inside a repeat.',
    'When you finish or stop, write `[docket-done PASS]` if every check passed, otherwise `[docket-done FAIL]`, `[docket-done BLOCKED]` or `[docket-done STOPPED]`.',
    '',
    '## Steps',
    '',
    ...w.steps.flatMap((s, i) => stepText(s, String(i + 1))),
    '',
    `${MARK} (made with docket-skills; edit it there, or delete this comment to edit by hand)`,
    json,
    '-->',
    '',
  ].join('\n');
}

/** Reads a workflow back from SKILL.md text, or null when it isn't one. */
export function parse(text) {
  const s = String(text || '');
  const at = s.lastIndexOf(MARK);
  if (at < 0) return null;
  const end = s.indexOf('-->', at);
  if (end < 0) return null;
  const head = s.slice(at, end);
  const jsonStart = head.indexOf('{');
  if (jsonStart < 0) return null;
  let data;
  try { data = JSON.parse(head.slice(jsonStart)); } catch { return null; }
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(s)?.[1] || '';
  const field = (k) => (new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(fm)?.[1] || '').trim();
  // The file may come from anyone (a plugin, a cloned project): its steps get the editor's checks,
  // with any skill or agent name allowed
  const steps = (Array.isArray(data.steps) ? data.steps : []).slice(0, MAX_STEPS).map((x, i) => stepOf(x, ANY_REF, String(i + 1), [], false));
  const w = { name: field('name'), description: field('description'), steps };
  if (typeof data.created === 'string') w.created = data.created;
  return w;
}

export const isWorkflowText = (text) => String(text || '').includes(MARK);

// ---------- saving ----------

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

/**
 * Where a workflow is saved: ~/.claude/skills/<name>/SKILL.md, or <project>/.claude/skills/<name>/SKILL.md
 * for a registered project. Returns { file } or { error }.
 */
export function targetOf(name, location, { claudeDir, projects }) {
  if (!NAME.test(name)) return { error: 'name' };
  const base = location === 'user' ? path.join(claudeDir, 'skills')
    : projects.some((p) => p.path === location) ? path.join(location, '.claude', 'skills') : null;
  if (!base) return { error: 'location' };
  const file = path.join(base, name, 'SKILL.md');
  if (path.dirname(path.dirname(file)) !== base) return { error: 'name' };
  // A link in the way would send the write elsewhere: the skill's folder must not be a link, and a
  // project's skills folder must really be inside the project
  const dir = path.join(base, name);
  if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) return { error: 'location' };
  if (location !== 'user') {
    const root = realOf(location);
    if (!realOf(base).startsWith(root + path.sep)) return { error: 'location' };
  }
  return { file };
}

// The real path of p, following links in the part of it that exists
function realOf(p) {
  for (let q = p; ; q = path.dirname(q)) {
    try { return path.join(fs.realpathSync(q), path.relative(q, p)); } catch { if (q === path.dirname(q)) return p; }
  }
}

function current(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

/** What saving would change: { file, exists, hash, diff, text } or { error }. A skill made by hand is never replaced. */
export function preview(w, location, ctx) {
  const t = targetOf(w.name, location, ctx);
  if (t.error) return t;
  const old = current(t.file);
  if (old != null && !isWorkflowText(old)) return { error: 'not_workflow' };
  const text = render({ ...w, created: (old != null && parse(old)?.created) || new Date().toISOString() });
  return { file: t.file, exists: old != null, hash: sha(old ?? ''), diff: lineDiff(old ?? '', text), text };
}

/** Writes it, if the file is still as the preview saw it. The old file is kept in data/snapshots first. */
export function save(w, location, hash, ctx) {
  const p = preview(w, location, ctx);
  if (p.error) return p;
  if (p.hash !== hash) return { error: 'conflict' };
  const old = current(p.file);
  if (old != null) keepSnapshot(w.name, location, old, ctx.dataDir);
  writeAtomic(p.file, p.text);
  return { ok: true, file: p.file };
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

// ---------- earlier versions (shown in Settings › Undo) ----------
// Each replaced SKILL.md is kept in data/snapshots, listed in skills.json with where it belongs.

const snapIndex = (dataDir) => path.join(dataDir, 'snapshots', 'skills.json');
const SNAP = /^skill-[a-z0-9-]{1,64}-[\w-]+\.md$/;

function keepSnapshot(name, location, text, dataDir) {
  const dir = path.join(dataDir, 'snapshots');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const snap = `skill-${name}-${stamp()}.md`;
  fs.writeFileSync(path.join(dir, snap), text, { mode: 0o600 });
  const list = readJson(snapIndex(dataDir), { snapshots: [] }).snapshots || [];
  writeJson(snapIndex(dataDir), { snapshots: [{ snap, name, location, at: new Date().toISOString() }, ...list] });
  return snap;
}

/** Earlier versions of workflow skills, newest first: [{ snap, name, location, at }]. */
export function snapshotList(dataDir) {
  return (readJson(snapIndex(dataDir), { snapshots: [] }).snapshots || []).filter((e) => SNAP.test(e.snap) && fs.existsSync(path.join(dataDir, 'snapshots', e.snap)));
}

/**
 * Puts an earlier version back where it was. The place is worked out again (registered projects only),
 * a skill written by hand there is never replaced, and the current file is kept as a snapshot first.
 */
export function snapshotRestore(snap, ctx) {
  const entry = snapshotList(ctx.dataDir).find((e) => e.snap === snap);
  if (!entry) return { error: 'not_found' };
  const t = targetOf(entry.name, entry.location, ctx);
  if (t.error) return t;
  const text = fs.readFileSync(path.join(ctx.dataDir, 'snapshots', entry.snap), 'utf8');
  const now = current(t.file);
  if (now != null && !isWorkflowText(now)) return { error: 'not_workflow' };
  if (now != null) keepSnapshot(entry.name, entry.location, now, ctx.dataDir);
  writeAtomic(t.file, text);
  return { ok: true, file: t.file };
}
