// Switching off: moving a skill out and back, and turning a plugin off with a diff, a snapshot and a conflict check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { scan } from '../server/scan.js';
import { disableSkill, restoreSkill, disabledList, togglePreview, toggleApply, snapshotList, snapshotRestore, switchedText } from '../server/disable.js';
import { makeHome } from './fixtures.js';
import { tmpDir } from './helpers.js';

function setup() {
  const h = makeHome();
  const dataDir = tmpDir('data');
  const items = scan({ claudeDir: h.claudeDir, claudeJson: h.claudeJson, projects: [{ path: h.project }] }).items;
  return { ...h, dataDir, items, ctx: { claudeDir: h.claudeDir, dataDir } };
}

test('a skill of yours moves out of ~/.claude/skills and back; nothing is deleted', () => {
  const s = setup();
  const it = s.items.find((i) => i.source === 'user' && i.name === 'release-notes');
  const r = disableSkill(it, s.ctx);
  assert.equal(r.ok, true);
  assert.ok(!fs.existsSync(it.dir));
  const stored = path.join(s.dataDir, 'disabled-skills', 'release-notes', 'SKILL.md');
  assert.match(fs.readFileSync(stored, 'utf8'), /Release notes/);
  assert.equal(disabledList(s.dataDir).length, 1);

  // Something new in its place: restoring would overwrite it, so it is refused
  fs.mkdirSync(it.dir);
  assert.equal(restoreSkill(r.entry.stored, s.ctx).error, 'exists');
  fs.rmdirSync(it.dir);
  assert.equal(restoreSkill(r.entry.stored, s.ctx).ok, true);
  assert.ok(fs.existsSync(path.join(it.dir, 'SKILL.md')));
  assert.equal(disabledList(s.dataDir).length, 0);
});

test('only your own skills, by their own folder, can be moved', () => {
  const s = setup();
  const project = s.items.find((i) => i.source === 'project' && i.kind === 'skill');
  assert.equal(disableSkill(project, s.ctx).error, 'not_yours');
  const plugin = s.items.find((i) => i.source === 'plugin' && i.kind === 'skill');
  assert.equal(disableSkill(plugin, s.ctx).error, 'not_yours');
  const mine = s.items.find((i) => i.source === 'user' && i.name === 'create-pr');
  assert.equal(disableSkill({ ...mine, dir: path.join(s.claudeDir, 'skills', '..', 'agents'), name: '..' }, s.ctx).error, 'not_yours');
  assert.equal(disableSkill({ ...mine, dir: path.join(s.claudeDir, 'agents') }, s.ctx).error, 'not_yours');
});

test('a symlinked skill is moved as the link, leaving its target alone', () => {
  const s = setup();
  const target = path.join(tmpDir('elsewhere'), 'linked');
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'SKILL.md'), '---\nname: linked\ndescription: x\n---\n');
  fs.symlinkSync(target, path.join(s.claudeDir, 'skills', 'linked'));
  const it = scan({ claudeDir: s.claudeDir, claudeJson: s.claudeJson, projects: [] }).items.find((i) => i.name === 'linked');
  assert.equal(disableSkill(it, s.ctx).ok, true);
  assert.ok(fs.lstatSync(path.join(s.dataDir, 'disabled-skills', 'linked')).isSymbolicLink());
  assert.ok(fs.existsSync(path.join(target, 'SKILL.md')));
});

test('turning a plugin off edits one value, after a snapshot', () => {
  const s = setup();
  const file = path.join(s.claudeDir, 'settings.json');
  const before = fs.readFileSync(file, 'utf8');
  const p = togglePreview('tidy@acme', s.ctx);
  assert.equal(p.on, false);
  assert.deepEqual(p.diff.filter((l) => l.t === '-' || l.t === '+').map((l) => l.s.trim()), ['"tidy@acme": true,', '"tidy@acme": false,']);
  assert.equal(toggleApply('tidy@acme', { hash: p.hash, on: p.on }, s.ctx).ok, true);
  const after = fs.readFileSync(file, 'utf8');
  assert.equal(after, before.replace('"tidy@acme": true', '"tidy@acme": false'));
  assert.equal(snapshotList(s.dataDir).length, 1);
  assert.equal(fs.readFileSync(path.join(s.dataDir, 'snapshots', snapshotList(s.dataDir)[0].name), 'utf8'), before);
  // Back to how it was
  assert.equal(snapshotRestore(snapshotList(s.dataDir)[0].name, s.ctx).ok, true);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(snapshotRestore('../settings.json', s.ctx).error, 'not_found');
});

test('a settings file changed after the preview is not overwritten', () => {
  const s = setup();
  const file = path.join(s.claudeDir, 'settings.json');
  const p = togglePreview('tidy@acme', s.ctx);
  fs.appendFileSync(file, '\n');
  assert.equal(toggleApply('tidy@acme', { hash: p.hash, on: p.on }, s.ctx).error, 'conflict');
  assert.equal(snapshotList(s.dataDir).length, 0);
});

test('a plugin not listed yet is added to enabledPlugins', () => {
  const text = switchedText('{\n  "model": "x"\n}\n', 'new@m', true);
  assert.deepEqual(JSON.parse(text), { model: 'x', enabledPlugins: { 'new@m': true } });
});
