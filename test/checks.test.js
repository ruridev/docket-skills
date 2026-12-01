// Checks and links on the fake home: broken @imports, shared names, missing headers, mentions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scan } from '../server/scan.js';
import { diagnose, relations, importsOf } from '../server/checks.js';
import { makeHome } from './fixtures.js';

const h = makeHome();
const r = scan({ claudeDir: h.claudeDir, claudeJson: h.claudeJson, projects: [{ path: h.project }] });
const d = diagnose(r.items, r.plugins);
const item = (pred) => r.items.find(pred);
const codesOf = (it) => d.filter((x) => x.id === it.id).map((x) => x.code);

test('@imports: paths only, outside code', () => {
  const text = 'See @AGENTS.md and @docs/a.md.\n`@not/this.md`\n```\n@nor/this.md\n```\nmail me@example.com, use @types/node';
  assert.deepEqual(importsOf(text).map((i) => i.path), ['AGENTS.md', 'docs/a.md']);
});

test('a missing @import is an error on its file; one that exists is fine', () => {
  const projectDoc = item((i) => i.source === 'project' && i.name === 'CLAUDE.md');
  const broken = d.filter((x) => x.id === projectDoc.id && x.code === 'import-broken');
  assert.deepEqual(broken.map((x) => x.args.path), ['docs/gone.md']);
  assert.ok(codesOf(item((i) => i.source === 'user' && i.kind === 'doc')).includes('import-broken'));
});

test('the same skill name in ~/.claude and a project is flagged on both', () => {
  const both = r.items.filter((i) => i.kind === 'skill' && i.invoke === 'create-pr');
  assert.equal(both.length, 2);
  for (const it of both) assert.ok(codesOf(it).includes('skill-shadowed'));
});

test('a skill without a header, or whose header names another folder, is a warning', () => {
  assert.ok(codesOf(item((i) => i.name === 'no-front')).includes('skill-no-frontmatter'));
  const deploy = d.find((x) => x.id === item((i) => i.name === 'deploy').id);
  assert.deepEqual([deploy.code, deploy.args], ['skill-name-mismatch', { fm: 'deploy-app', dir: 'deploy' }]);
  assert.deepEqual(codesOf(item((i) => i.name === 'release-notes')), []);
});

test('links: a skill mentioning another, and a doc importing a doc', () => {
  const refs = relations(r.items);
  const notes = item((i) => i.name === 'release-notes');
  const prs = r.items.filter((i) => i.invoke === 'create-pr').map((i) => i.id);
  assert.ok(refs[notes.id].some((id) => prs.includes(id)));
  const projectDoc = item((i) => i.source === 'project' && i.name === 'CLAUDE.md');
  const agents = item((i) => i.source === 'project' && i.name === 'AGENTS.md');
  assert.ok(refs[projectDoc.id].includes(agents.id));
  // two copies of create-pr don't link to each other
  for (const id of prs) assert.ok(!(refs[id] || []).some((x) => prs.includes(x)));
});
