// Workflow skills: SKILL.md text and back, checks on what the editor sends, and saving safely.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { normalize, render, parse, preview, save, targetOf, snapshotList, snapshotRestore } from '../server/workflow.js';
import { tmpDir } from './helpers.js';

const refs = { skill: new Set(['plan', 'review', 'create-pr', 'judge']), agent: new Set(['reviewer']) };
const wf = {
  name: 'ship-it',
  description: 'Plan, review until tests pass, then open a PR.',
  steps: [
    { type: 'skill', ref: 'plan', note: 'Start from the issue.', produces: 'a plan with acceptance criteria' },
    { type: 'loop', max: 3, until: { by: 'script', run: 'npm test' }, steps: [
      { type: 'agent', ref: 'reviewer' },
      { type: 'gate', check: { by: 'skill', ref: 'judge' } },
    ] },
    { type: 'gate', check: { by: 'human', ask: 'Open the PR? --> yes' } },
    { type: 'skill', ref: 'create-pr' },
  ],
};

test('a workflow becomes plain step instructions, and reads back the same', () => {
  const { value, errors } = normalize(wf, refs);
  assert.deepEqual(errors, []);
  const text = render(value);
  assert.match(text, /^---\nname: ship-it\ndescription: Plan, review until tests pass, then open a PR\.\n---/);
  // Each step starts with its own progress line (one list of them at the top was skipped in real runs)
  assert.match(text, /1\. Write `\[docket-step 1\]` first\. Run the `plan` skill with the Skill tool\. Start from the issue\. It must produce: a plan with acceptance criteria\./);
  assert.match(text, /2\. Write `\[docket-step 2\]` first\. Repeat steps 2\.1 to 2\.2, at most 3 times, until this check is PASS: run `npm test` in a terminal: PASS if it exits with 0, FAIL if it exits with anything else, BLOCKED if it cannot be run\./);
  assert.match(text, /At the start of each round R, write `\[docket-round 2 R\/3\]`/);
  assert.match(text, / {3}2\.2\. Write `\[docket-step 2\.2\]` first\. Check: run the `judge` skill \(Skill tool\) .*PASS, FAIL or BLOCKED\. Then write `\[docket-verdict 2\.2 PASS\]`.*Go on only on PASS\..*On BLOCKED, stop and tell the user what is missing\./);
  assert.match(text, /On BLOCKED, stop at once .* another round would not help/);
  assert.match(text, /After 3 rounds without PASS, stop and ask the user/);
  // The rules every workflow carries: hand on outputs, three verdicts, check again after changes, report
  assert.match(text, /a check that is missing what earlier steps had to produce is BLOCKED/);
  assert.match(text, /If anything changes after it \(new commits, edited files\), run that check again/);
  assert.match(text, /report what each step produced and every verdict/);
  // "-->" in a step can't end the comment early
  assert.equal(text.slice(text.indexOf('<!-- docket-workflow')).split('-->').length - 1, 1);
  const back = parse(text);
  assert.deepEqual(back, value);
  assert.equal(render(normalize(back, refs).value), text);
});

test('what the editor sends is checked: names, unknown skills, empty loops, loops in loops', () => {
  const bad = normalize({
    name: 'Bad Name', description: '',
    steps: [
      { type: 'skill', ref: 'nope' },
      { type: 'loop', max: 99, until: { by: 'script', run: '' }, steps: [{ type: 'loop', max: 1, until: { by: 'human', ask: 'x' }, steps: [] }] },
      { type: 'loop', max: 2, until: { by: 'human', ask: 'ok?' }, steps: [] },
    ],
  }, refs);
  assert.deepEqual(bad.errors, ['name', 'description', '1: unknown skill nope', '2: max 1-10', '2.1: loop in loop', '2 until: command', '3: empty loop']);
  assert.equal(normalize({ name: 'x', description: 'd', steps: [] }, refs).errors[0], 'steps');
});

test('it is saved under ~/.claude/skills or a registered project only', () => {
  const ctx = { claudeDir: '/h/.claude', projects: [{ path: '/w/shop' }] };
  assert.equal(targetOf('ship-it', 'user', ctx).file, path.join('/h/.claude', 'skills', 'ship-it', 'SKILL.md'));
  assert.equal(targetOf('ship-it', '/w/shop', ctx).file, path.join('/w/shop', '.claude', 'skills', 'ship-it', 'SKILL.md'));
  assert.equal(targetOf('ship-it', '/elsewhere', ctx).error, 'location');
  assert.equal(targetOf('../x', 'user', ctx).error, 'name');
});

test('saving: a new file, an update with a snapshot, a conflict, and never over a skill made by hand', () => {
  const home = tmpDir('wf');
  const ctx = { claudeDir: path.join(home, '.claude'), projects: [], dataDir: path.join(home, 'data') };
  const w = normalize(wf, refs).value;
  const p1 = preview(w, 'user', ctx);
  assert.equal(p1.exists, false);
  assert.equal(save(w, 'user', p1.hash, ctx).ok, true);
  const file = path.join(ctx.claudeDir, 'skills', 'ship-it', 'SKILL.md');
  const saved = parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.steps, w.steps);
  assert.ok(Date.parse(saved.created), 'the first save is dated');

  const w2 = { ...w, description: 'Changed.' };
  const p2 = preview(w2, 'user', ctx);
  assert.ok(p2.diff.some((l) => l.t === '+' && l.s === 'description: Changed.'));
  assert.ok(!p2.diff.some((l) => (l.t === '+' || l.t === '-') && l.s.includes('created')), 'the first date is kept, so it is not in the diff');
  fs.appendFileSync(file, '\n'); // changed by someone else after the preview
  assert.equal(save(w2, 'user', p2.hash, ctx).error, 'conflict');
  const p3 = preview(w2, 'user', ctx);
  assert.equal(save(w2, 'user', p3.hash, ctx).ok, true);
  assert.equal(parse(fs.readFileSync(file, 'utf8')).created, saved.created, 'a later save keeps the first date');
  assert.equal(fs.readdirSync(path.join(ctx.dataDir, 'snapshots')).filter((f) => f.endsWith('.md')).length, 1);

  fs.mkdirSync(path.join(ctx.claudeDir, 'skills', 'by-hand'));
  fs.writeFileSync(path.join(ctx.claudeDir, 'skills', 'by-hand', 'SKILL.md'), '---\nname: by-hand\n---\nmine\n');
  assert.equal(preview({ ...w, name: 'by-hand' }, 'user', ctx).error, 'not_workflow');
});

test('a workflow saved before steps had "produces" still opens and saves the same way', () => {
  const old = { name: 'old-one', description: 'd', steps: [{ type: 'skill', ref: 'plan', note: '' }] };
  const { value, errors } = normalize(old, refs);
  assert.deepEqual(errors, []);
  assert.equal(value.steps[0].produces, '');
  assert.doesNotMatch(render(value), /It must produce/);
});

test('an earlier version can be put back, where it was, keeping the current one too', () => {
  const home = tmpDir('wf2');
  const project = path.join(home, 'shop');
  fs.mkdirSync(project, { recursive: true });
  const ctx = { claudeDir: path.join(home, '.claude'), projects: [{ path: project }], dataDir: path.join(home, 'data') };
  const w = normalize(wf, refs).value;
  save(w, project, preview(w, project, ctx).hash, ctx);
  const w2 = { ...w, description: 'Second.' };
  save(w2, project, preview(w2, project, ctx).hash, ctx);
  const list = snapshotList(ctx.dataDir);
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].name, list[0].location], ['ship-it', project]);
  assert.equal(snapshotRestore(list[0].snap, ctx).ok, true);
  const file = path.join(project, '.claude', 'skills', 'ship-it', 'SKILL.md');
  assert.equal(parse(fs.readFileSync(file, 'utf8')).description, w.description);
  assert.equal(snapshotList(ctx.dataDir).length, 2, 'the version it replaced is kept');
  // Not to a project that is no longer registered, and only names from the list
  assert.equal(snapshotRestore(list[0].snap, { ...ctx, projects: [] }).error, 'location');
  assert.equal(snapshotRestore('../../etc/passwd', ctx).error, 'not_found');
});

test('steps read back from a SKILL.md are checked like the editor\'s: unknown types and odd values are dropped', () => {
  const text = `---\nname: odd\ndescription: d\n---\n${'<!-- docket-workflow v1'} ${JSON.stringify({ steps: [
    { type: 'loop', max: '"><a href=x>', until: { by: 'human', ask: 'ok?' }, steps: [{ type: 'skill', ref: 'plan' }] },
    { type: '"><b>x</b>', ref: 'y' },
  ] })} -->\n`;
  const w = parse(text);
  assert.equal(w.steps[0].max, 1);
  assert.equal(w.steps[1].type, 'gate');
  assert.ok(!JSON.stringify(w.steps).includes('<'));
});

test('a workflow is never written through a link inside a project', () => {
  const root = tmpDir('wf-link');
  const project = path.join(root, 'proj');
  const elsewhere = path.join(root, 'elsewhere');
  fs.mkdirSync(path.join(project, '.claude', 'skills'), { recursive: true });
  fs.mkdirSync(elsewhere);
  fs.symlinkSync(elsewhere, path.join(project, '.claude', 'skills', 'deploy'));
  const ctx = { claudeDir: path.join(root, 'home'), projects: [{ path: project }] };
  assert.ok(targetOf('deploy', project, ctx).error, 'the skill folder is a link');
  // The project's .claude is a link out of the project
  const other = path.join(root, 'proj2');
  fs.mkdirSync(other);
  fs.symlinkSync(elsewhere, path.join(other, '.claude'));
  assert.ok(targetOf('deploy', other, { ...ctx, projects: [{ path: other }] }).error, '.claude leads out of the project');
  assert.ok(targetOf('fresh', project, ctx).file, 'a new folder in the project is fine');
});
