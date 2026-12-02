// Reading the setup: the three sources, plugin manifests, frontmatter and hidden secrets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scan, frontmatter, maskSecrets, bodyOf } from '../server/scan.js';
import { toolList, scriptOf, hookKey } from '../server/scan.js';
import { projectCandidates } from '../server/api.js';
import { makeHome } from './fixtures.js';

const h = makeHome();
const r = scan({ claudeDir: h.claudeDir, claudeJson: h.claudeJson, projects: [{ path: h.project }] });
const find = (pred) => r.items.find(pred);

test('frontmatter reads plain, quoted and folded values', () => {
  assert.deepEqual(frontmatter('---\na: one\nb: "two"\nc: >\n  three\n  four\n---\n'), { a: 'one', b: 'two', c: 'three four' });
  assert.equal(frontmatter('# none'), null);
});

test('skills, agents and commands from ~/.claude', () => {
  const s = find((i) => i.source === 'user' && i.name === 'release-notes');
  assert.equal(s.kind, 'skill');
  assert.equal(s.description, 'Write release notes from merged pull requests.');
  assert.equal(s.invoke, 'release-notes');
  assert.ok(find((i) => i.kind === 'agent' && i.name === 'reviewer'));
  assert.ok(find((i) => i.kind === 'command' && i.name === 'git:sync'), 'a command in a subfolder is dir:name');
  assert.ok(find((i) => i.name === 'no-front' && i.description === ''));
});

test('plugins: hooks from plugin.json, skills called as plugin:name, on/off and blocklist', () => {
  const p = r.plugins.find((x) => x.key === 'tidy@acme');
  assert.equal(p.enabled, true);
  assert.equal(r.plugins.find((x) => x.key === 'sleepy@acme').blocklisted, true);
  assert.equal(find((i) => i.name === 'tidy-up').invoke, 'tidy:tidy-up');
  assert.equal(find((i) => i.name === 'tidy-commit').invoke, 'tidy:tidy-commit');
  const hook = find((i) => i.kind === 'hook' && i.source === 'plugin');
  assert.equal(hook.event, 'SessionStart');
  assert.equal(hook.matcher, 'startup');
  assert.equal(find((i) => i.name === 'nap').enabled, false, 'a skill of a plugin that is off is marked off');
});

test('projects: skills, hooks, docs and MCP servers', () => {
  const ps = r.items.filter((i) => i.source === 'project');
  assert.ok(ps.find((i) => i.kind === 'skill' && i.name === 'create-pr'));
  assert.ok(ps.find((i) => i.kind === 'skill' && i.name === 'deploy'), 'a skill is named by its folder');
  assert.ok(ps.find((i) => i.kind === 'hook' && i.event === 'SessionStart'));
  assert.deepEqual(ps.filter((i) => i.kind === 'doc').map((i) => i.name).sort(), ['AGENTS.md', 'CLAUDE.md']);
  assert.equal(ps[0].ownerLabel, 'shop');
});

test('secrets are hidden in hook commands and MCP servers', () => {
  const hook = find((i) => i.kind === 'hook' && i.event === 'PreToolUse');
  assert.equal(hook.command, 'check --token=••••');
  const plug = find((i) => i.kind === 'mcp' && i.name === 'notes');
  assert.deepEqual(plug.mcp.envKeys, ['NOTES_TOKEN']);
  assert.ok(!JSON.stringify(r).includes('hunter2'));
  const http = find((i) => i.kind === 'mcp' && i.name === 'api');
  assert.equal(http.mcp.url, 'https://api.example.com/mcp?••••');
  assert.deepEqual(http.mcp.headerKeys, ['Authorization']);
  const user = find((i) => i.kind === 'mcp' && i.name === 'files');
  assert.equal(user.mcp.command, 'files-mcp --api-key ••••');
  assert.ok(!JSON.stringify(r).includes('s3cret') && !JSON.stringify(r).includes('k-123'));
  assert.ok(!maskSecrets('curl -H "Authorization: Bearer abcdefghijkl"').includes('abcdefghijkl'));
  assert.equal(maskSecrets('fetch --header "X: Bearer abcdefghijkl"'), 'fetch --header "X: Bearer ••••"');
});

test('ids are stable across scans and the body is plain file text', () => {
  const again = scan({ claudeDir: h.claudeDir, claudeJson: h.claudeJson, projects: [{ path: h.project }] });
  assert.deepEqual(again.items.map((i) => i.id), r.items.map((i) => i.id));
  assert.equal(new Set(r.items.map((i) => i.id)).size, r.items.length);
  assert.match(bodyOf(find((i) => i.name === 'release-notes')), /# Release notes/);
});

test('project candidates come from ~/.claude.json and show what they hold', () => {
  const c = projectCandidates({ claudeDir: h.claudeDir, claudeJson: h.claudeJson, registered: [] });
  assert.equal(c.candidates.length, 1);
  assert.equal(c.candidates[0].setup.skills, 2);
  assert.deepEqual(c.candidates[0].setup.docs, ['CLAUDE.md', 'AGENTS.md']);
});

test('a project whose skills folder links to another project\'s: one skill, kept where the files are', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const h2 = makeHome();
  const blog = path.join(h2.home, 'work', 'blog');
  fs.mkdirSync(path.join(blog, '.claude'), { recursive: true });
  fs.symlinkSync(path.join(h2.project, '.claude', 'skills'), path.join(blog, '.claude', 'skills'));
  fs.symlinkSync(path.join(h2.project, '.claude', 'skills', 'deploy'), path.join(h2.claudeDir, 'skills', 'deploy'));
  // blog first: which one stays does not depend on the order
  const r2 = scan({ claudeDir: h2.claudeDir, claudeJson: h2.claudeJson, projects: [{ path: blog }, { path: h2.project }] });
  const deploys = r2.items.filter((i) => i.kind === 'skill' && i.invoke === 'deploy');
  assert.deepEqual(deploys.map((i) => i.source).sort(), ['project', 'user'], 'the link from ~/.claude stays: it makes the skill available everywhere');
  const kept = deploys.find((i) => i.source === 'project');
  assert.equal(kept.ownerLabel, 'shop');
  assert.deepEqual(kept.alsoIn, ['blog']);
  assert.ok(!r2.items.some((i) => i.ownerLabel === 'blog' && i.kind === 'skill'));
});

test('a tools line in any of its forms', () => {
  assert.deepEqual(toolList('Read, Grep'), ['Read', 'Grep']);
  assert.deepEqual(toolList('[Read, "Grep"]'), ['Read', 'Grep']);
  assert.deepEqual(toolList('- Read - Bash(npm run test)'), ['Read', 'Bash(npm run test)']);
  assert.deepEqual(toolList('Read Grep'), ['Read', 'Grep']);
});

test('the script a hook command runs, when it names one by a full path', () => {
  assert.deepEqual(scriptOf('~/.claude/hooks/guard.sh --strict', { home: '/home/a' }), { path: '/home/a/.claude/hooks/guard.sh', direct: true });
  assert.deepEqual(scriptOf('/bin/sh "$HOME/hooks/x.sh"', { home: '/home/a' }), { path: '/home/a/hooks/x.sh', direct: false });
  assert.deepEqual(scriptOf('node "${CLAUDE_PLUGIN_ROOT}/hooks/start.js"', { pluginRoot: '/p/tidy' }), { path: '/p/tidy/hooks/start.js', direct: false });
  assert.equal(scriptOf('echo hi'), null);
  assert.equal(scriptOf('if [ -z "$X" ]; then exit 0; fi'), null);
  assert.equal(scriptOf('$UNKNOWN/run.sh'), null);
});

test('a hook is matched to its runs by its status message, or else its command', () => {
  const h = makeHome();
  const r = scan({ claudeDir: h.claudeDir, claudeJson: h.claudeJson, projects: [] });
  const banner = r.items.find((i) => i.kind === 'hook' && i.command.includes('banner.js'));
  assert.ok(banner.runKeys.includes(hookKey('SessionStart', 'node ~/.claude/hooks/banner.js')));
  const plugin = r.items.find((i) => i.kind === 'hook' && i.source === 'plugin');
  assert.ok(plugin.runKeys.includes(hookKey('SessionStart', `node "${h.pluginRoot}/hooks/start.js"`)));
});
