// Checks and links on the fake home: broken @imports, shared names, missing headers, mentions.
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { scan } from '../server/scan.js';
import { diagnose, relations, importsOf, similarDescriptions, startupContext, estTokens, handWorkflows } from '../server/checks.js';
import { makeHome } from './fixtures.js';
import { writeTree } from './helpers.js';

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

test('a skill linked to the same folder as another is shared, not a clash; the link is shown', () => {
  const h2 = makeHome();
  // ~/.claude/skills/deploy -> the project's deploy skill
  fs.symlinkSync(path.join(h2.project, '.claude', 'skills', 'deploy'), path.join(h2.claudeDir, 'skills', 'deploy'));
  const r2 = scan({ claudeDir: h2.claudeDir, claudeJson: h2.claudeJson, projects: [{ path: h2.project }] });
  const d2 = diagnose(r2.items, r2.plugins);
  const deploys = r2.items.filter((i) => i.kind === 'skill' && i.invoke === 'deploy');
  assert.equal(deploys.length, 2);
  const mine = deploys.find((i) => i.source === 'user');
  assert.equal(mine.real, fs.realpathSync(path.join(h2.project, '.claude', 'skills', 'deploy')));
  for (const it of deploys) {
    const codes = d2.filter((x) => x.id === it.id).map((x) => x.code);
    assert.ok(codes.includes('skill-shared') && !codes.includes('skill-shadowed'), codes.join());
  }
});

test('two different folders with the same name are a clash, and say whether the contents differ', () => {
  const pr = d.filter((x) => x.code === 'skill-shadowed' && x.args.name === 'create-pr');
  assert.equal(pr.length, 2);
  assert.ok(pr.every((x) => x.args.content === 'differs'));
  assert.equal(item((i) => i.source === 'user' && i.name === 'create-pr').real, undefined, 'a plain folder has no link');
});

test('skills whose descriptions say the same thing are flagged; different ones and same-name copies are not', () => {
  const its = [
    { id: 'a', kind: 'skill', source: 'user', name: 'sort-photos', invoke: 'sort-photos', enabled: true, description: 'Sort the photos in a folder into albums by date and place.' },
    { id: 'b', kind: 'skill', source: 'user', name: 'tidy-photos', invoke: 'tidy-photos', enabled: true, description: 'Sort the photos in a folder into albums by date and place.' },
    { id: 'c', kind: 'skill', source: 'user', name: 'deploy', invoke: 'deploy', enabled: true, description: 'Deploy the app to staging with wrangler.' },
    { id: 'd', kind: 'skill', source: 'project', name: 'deploy', invoke: 'deploy', enabled: true, description: 'Deploy the app to staging with wrangler.' },
    { id: 'e', kind: 'skill', source: 'user', name: 'ja-review', invoke: 'ja-review', enabled: true, description: 'プルリクエストをレビューしてコメントを書く' },
    { id: 'f', kind: 'skill', source: 'user', name: 'ja-review2', invoke: 'ja-review2', enabled: true, description: 'プルリクエストをレビューしてコメントを書く' },
  ];
  const pairs = similarDescriptions(its).map(([x, y]) => `${x.id}${y.id}`);
  assert.deepEqual(pairs, ['ab', 'ef'], 'Japanese text is compared too');
  const dd = diagnose(its).filter((x) => x.code === 'desc-similar');
  assert.deepEqual(dd.map((x) => [x.id, x.args.other]), [['a', 'tidy-photos'], ['b', 'sort-photos'], ['e', 'ja-review2'], ['f', 'ja-review']]);
});

test('a skill whose text calls two or more other skills is a workflow written by hand', async () => {
  const { handWorkflows } = await import('../server/checks.js');
  const h3 = makeHome();
  const skills = path.join(h3.claudeDir, 'skills');
  const put = (name, text) => { fs.mkdirSync(path.join(skills, name), { recursive: true }); fs.writeFileSync(path.join(skills, name, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n---\n${text}`); };
  put('ship', 'First use [tidy-up](../tidy-up/SKILL.md).\nThen hand it to the [reviewer](../../agents/reviewer.md) agent.\nLast, run /create-pr, then [create-pr](../create-pr/SKILL.md) again.\n');
  put('router', '| kind | skill |\n|---|---|\n| a | [tidy-up](../tidy-up/SKILL.md) |\n| b | [create-pr](../create-pr/SKILL.md) |\n');
  put('one-only', 'Use /create-pr.\n');
  put('chatty', 'Like tidy-up and create-pr, but different: a name in a sentence is no call.\n');
  put('made-here', 'Use /tidy:tidy-up, then /create-pr.\n<!-- docket-workflow v1 -->\n');
  const r3 = scan({ claudeDir: h3.claudeDir, claudeJson: h3.claudeJson, projects: [] });
  const by = (n) => r3.items.find((i) => i.kind === 'skill' && i.name === n);
  const hand = handWorkflows(r3.items);
  const ship = hand.get(by('ship').id);
  assert.deepEqual(ship.steps.map((s) => `${s.kind}:${s.ref}`), ['skill:tidy:tidy-up', 'agent:reviewer', 'skill:create-pr'], 'in the order of the text, each once');
  assert.equal(ship.pick, false);
  assert.equal(hand.get(by('router').id).pick, true, 'all in a table: one of them is picked');
  assert.ok(!hand.has(by('one-only').id), 'one other skill is a hand-off, not a workflow');
  assert.ok(!hand.has(by('chatty').id));
  assert.ok(!hand.has(by('made-here').id), 'one made with the editor is a workflow of the other kind');
  assert.ok(!hand.has(by('create-pr').id));
});

test('startup context: CLAUDE.md files with their @imports, and the lists of skills and agents that are on', () => {
  assert.equal(estTokens('abcdefgh'), 2);
  assert.equal(estTokens('\uac00\uac01\uac02'), 3);
  const any = startupContext({ items: r.items, claudeDir: h.claudeDir });
  assert.deepEqual(any.docs.map((x) => path.basename(x.path)), ['CLAUDE.md']);
  assert.deepEqual([any.skills.n, any.agents.n, any.mcp.n], [6, 2, 2]); // the plugin that is off is left out
  const shop = startupContext({ items: r.items, claudeDir: h.claudeDir, project: h.project });
  assert.equal(shop.docs.length, 2);
  // AGENTS.md loads only because the project's CLAUDE.md imports it
  assert.deepEqual(shop.docs[1].imports.map((x) => path.basename(x.path)), ['AGENTS.md']);
  assert.deepEqual([shop.skills.n, shop.mcp.n], [8, 3]);
  assert.ok(shop.total > any.total);
});

test('agents: model and tools from the header; one with no tools line gets every tool', () => {
  const reader = item((i) => i.name === 'reader');
  assert.deepEqual([reader.model, reader.tools], ['haiku', ['Read', 'Bash(git log:*)']]);
  assert.deepEqual(codesOf(reader), []);
  const reviewer = item((i) => i.name === 'reviewer');
  assert.equal(reviewer.tools, null);
  assert.deepEqual(codesOf(reviewer), ['agent-all-tools']);
});

test('a hook whose script is missing is an error; one run directly that is not executable is a warning', () => {
  const h2 = makeHome();
  writeTree(h2.claudeDir, {
    'hooks/plain.sh': 'exit 0\n',
    'settings.json': { hooks: { Stop: [{ hooks: [
      { type: 'command', command: '~/.claude/hooks/gone.sh' },
      { type: 'command', command: '~/.claude/hooks/plain.sh' },
      { type: 'command', command: 'sh ~/.claude/hooks/plain.sh' },
    ] }] } },
  });
  const r2 = scan({ claudeDir: h2.claudeDir, claudeJson: h2.claudeJson, projects: [] });
  const d2 = diagnose(r2.items, r2.plugins);
  const codes = r2.items.filter((i) => i.event === 'Stop').map((it) => d2.filter((x) => x.id === it.id).map((x) => x.code));
  assert.deepEqual(codes, [['hook-script-missing'], process.platform === 'win32' ? [] : ['hook-not-executable'], []]);
});

test('CLAUDE.md and AGENTS.md that say the same are flagged, unless one imports the other', () => {
  const rules = '- Run the tests before every commit.\n- Write commit messages in English.\n- Never print tokens in logs.\n';
  const h2 = makeHome();
  writeTree(h2.project, { 'CLAUDE.md': `# Shop\n${rules}`, 'AGENTS.md': `# Agents\n${rules}- One more rule for agents only.\n` });
  const r2 = scan({ claudeDir: h2.claudeDir, claudeJson: h2.claudeJson, projects: [{ path: h2.project }] });
  const d2 = diagnose(r2.items, r2.plugins).filter((x) => x.code === 'doc-overlap');
  assert.deepEqual(d2.map((x) => [x.args.other, x.args.pct]).sort(), [['AGENTS.md', 100], ['CLAUDE.md', 100]]);
  // The fixture's CLAUDE.md imports AGENTS.md: fine
  assert.ok(!d.some((x) => x.code === 'doc-overlap'));
});

test('a skill folder name with regex characters is matched as text, not as a pattern', () => {
  const its = ['foo[', 'x(a+)+b'].map((n) => ({ id: n, kind: 'skill', source: 'project', name: n, invoke: n, path: `/p/.claude/skills/${n}/SKILL.md`, enabled: true }));
  its.push({ id: 'w', kind: 'skill', source: 'project', name: 'w', invoke: 'w', path: '/p/.claude/skills/w/SKILL.md', enabled: true });
  const t0 = Date.now();
  assert.doesNotThrow(() => handWorkflows(its));
  assert.ok(Date.now() - t0 < 1000);
});
