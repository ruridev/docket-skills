// Workflow skills: a SKILL.md with plain step-by-step instructions for Claude, plus the steps as JSON
// in a comment at the end, so the editor can read it back. The SKILL.md is the only copy: it works
// in Claude Code without docket-skills.
//
// A workflow: { name, description, steps } where a step is one of
//   { type: 'skill', ref, note }      run a skill with the Skill tool
//   { type: 'agent', ref, note }      hand the task to an agent with the Agent tool
//   { type: 'gate', check }           go on only if the check passes
//   { type: 'loop', max, until: check, steps }   repeat the steps until the check passes, max times
// and a check is { by: 'script', run } | { by: 'human', ask } | { by: 'skill' | 'agent', ref }.
// A skill or agent used as a check must end its answer with a line PASS or FAIL.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { lineDiff } from './disable.js';

export const MARK = '<!-- docket-workflow v1';
const MAX_STEPS = 30;
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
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
    return { type, ref, note: oneLine(s.note, 300) };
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
  if (c.by === 'script') return `run ${code(c.run)} in a terminal; it passes when it exits with 0`;
  if (c.by === 'human') return `ask the user: "${c.ask}" and wait for their answer; it passes only when they approve`;
  return `run the ${code(c.ref)} ${c.by === 'skill' ? 'skill (Skill tool)' : 'agent (Agent tool)'} on the work so far; it passes when the last line of its answer is PASS, and fails on FAIL`;
}

function stepText(s, num) {
  const note = s.note ? ` ${s.note}` : '';
  if (s.type === 'skill') return [`${num}. Run the ${code(s.ref)} skill with the Skill tool.${note}`];
  if (s.type === 'agent') return [`${num}. Hand the task to the ${code(s.ref)} agent with the Agent tool.${note}`];
  if (s.type === 'gate') return [`${num}. Check: ${checkText(s.check)}. Go on only if it passes; if it fails, stop and tell the user what failed.`];
  return [
    `${num}. Repeat steps ${num}.1 to ${num}.${s.steps.length}, at most ${s.max} time${s.max > 1 ? 's' : ''}, until this check passes: ${checkText(s.until)}.`,
    ...s.steps.flatMap((x, i) => stepText(x, `${num}.${i + 1}`).map((l) => `   ${l}`)),
    `   After ${s.max} round${s.max > 1 ? 's' : ''} without passing, stop and ask the user how to go on.`,
  ];
}

/** The SKILL.md text for a workflow (from normalize). */
export function render(w) {
  // "-->" inside a string would end the comment: write its ">" as a JSON escape
  const json = JSON.stringify({ steps: w.steps }, null, 2).replace(/-->/g, '--\\u003e');
  return [
    '---',
    `name: ${w.name}`,
    `description: ${w.description.replace(/\n/g, ' ')}`,
    '---',
    '',
    `# ${w.name}`,
    '',
    'Follow these steps in order. Carry what each step produced into the next one.',
    'Do not skip a step. If a step cannot be done, stop and tell the user why.',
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
  return { name: field('name'), description: field('description'), steps: Array.isArray(data.steps) ? data.steps : [] };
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
  return { file };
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
  const text = render(w);
  return { file: t.file, exists: old != null, hash: sha(old ?? ''), diff: lineDiff(old ?? '', text), text };
}

/** Writes it, if the file is still as the preview saw it. The old file is kept in data/snapshots first. */
export function save(w, location, hash, ctx) {
  const p = preview(w, location, ctx);
  if (p.error) return p;
  if (p.hash !== hash) return { error: 'conflict' };
  const old = current(p.file);
  if (old != null) {
    const dir = path.join(ctx.dataDir, 'snapshots');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, `skill-${w.name}-${stamp()}.md`), old, { mode: 0o600 });
  }
  fs.mkdirSync(path.dirname(p.file), { recursive: true });
  const tmp = `${p.file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, p.text);
  fs.renameSync(tmp, p.file);
  return { ok: true, file: p.file };
}
