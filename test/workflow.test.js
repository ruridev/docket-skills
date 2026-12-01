// Workflow skills: SKILL.md text and back, checks on what the editor sends, and saving safely.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { normalize, render, parse, preview, save, targetOf } from '../server/workflow.js';
import { tmpDir } from './helpers.js';

const refs = { skill: new Set(['plan', 'review', 'create-pr', 'judge']), agent: new Set(['reviewer']) };
const wf = {
  name: 'ship-it',
  description: 'Plan, review until tests pass, then open a PR.',
  steps: [
    { type: 'skill', ref: 'plan', note: 'Start from the issue.' },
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
  assert.match(text, /1\. Run the `plan` skill with the Skill tool\. Start from the issue\./);
  assert.match(text, /2\. Repeat steps 2\.1 to 2\.2, at most 3 times, until this check passes: run `npm test` in a terminal; it passes when it exits with 0\./);
  assert.match(text, / {3}2\.2\. Check: run the `judge` skill \(Skill tool\) .* PASS/);
  assert.match(text, /After 3 rounds without passing, stop and ask the user/);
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
  assert.equal(fs.readFileSync(file, 'utf8'), render(w));

  const w2 = { ...w, description: 'Changed.' };
  const p2 = preview(w2, 'user', ctx);
  assert.ok(p2.diff.some((l) => l.t === '+' && l.s === 'description: Changed.'));
  fs.appendFileSync(file, '\n'); // changed by someone else after the preview
  assert.equal(save(w2, 'user', p2.hash, ctx).error, 'conflict');
  const p3 = preview(w2, 'user', ctx);
  assert.equal(save(w2, 'user', p3.hash, ctx).ok, true);
  assert.equal(fs.readdirSync(path.join(ctx.dataDir, 'snapshots')).length, 1);

  fs.mkdirSync(path.join(ctx.claudeDir, 'skills', 'by-hand'));
  fs.writeFileSync(path.join(ctx.claudeDir, 'skills', 'by-hand', 'SKILL.md'), '---\nname: by-hand\n---\nmine\n');
  assert.equal(preview({ ...w, name: 'by-hand' }, 'user', ctx).error, 'not_workflow');
});
