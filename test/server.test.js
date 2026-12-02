// The HTTP guards: Host, Origin, the API header and the session.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startServer } from './helpers.js';
import { makeHome } from './fixtures.js';

let s;
let home;
before(async () => {
  const h = makeHome();
  home = h;
  s = await startServer({ claudeDir: h.claudeDir, claudeJson: h.claudeJson });
});
after(() => s.stop());

test('signed out, the page is the sign-in page and the API answers 401', async () => {
  const page = await (await fetch(s.base + '/')).text();
  assert.match(page, /authForm/);
  const r = await fetch(s.base + '/api/inventory', { headers: { 'X-Docket-Skills': '1' } });
  assert.equal(r.status, 401);
});

test('the API needs its header, and a foreign Origin is refused', async () => {
  assert.equal((await s.call('/api/inventory', { headers: { 'X-Docket-Skills': '' } })).status, 403);
  assert.equal((await s.call('/api/inventory', { headers: { Origin: 'http://evil.example' } })).status, 403);
});

test('a request for another host name is refused (DNS rebinding)', async () => {
  // fetch() can't set Host, so use http.request
  const status = await new Promise((resolve, reject) => {
    http.get(s.base + '/', { headers: { Host: 'evil.example' } }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject);
  });
  assert.equal(status, 403);
});

test('signed in, the page is the app and static files stay inside web/', async () => {
  const page = await (await fetch(s.base + '/', { headers: { Cookie: s.cookie } })).text();
  assert.match(page, /id="side"/);
  const r = await fetch(s.base + '/..%2Fpackage.json');
  assert.equal(r.status, 404);
});

test('inventory lists the setup; an item is read only by an id from the scan', async () => {
  const inv = await s.call('/api/inventory');
  assert.equal(inv.status, 200);
  const skill = inv.data.items.find((i) => i.name === 'release-notes');
  const one = await s.call(`/api/items/${skill.id}`);
  assert.match(one.data.body, /# Release notes/);
  assert.equal((await s.call('/api/items/..%2F..%2Fetc%2Fpasswd')).status, 404);
});

test('projects are added by real path, listed as candidates, and removed', async () => {
  const c = await s.call('/api/projects');
  assert.equal(c.data.candidates.length, 1);
  const p = c.data.candidates[0].path;
  assert.equal((await s.call('/api/projects', { method: 'POST', body: { path: 'relative/dir' } })).status, 400);
  assert.equal((await s.call('/api/projects', { method: 'POST', body: { path: p } })).data.project.path, p);
  const inv = await s.call('/api/inventory');
  assert.ok(inv.data.items.some((i) => i.source === 'project' && i.name === 'deploy'));
  assert.equal((await s.call('/api/projects', { method: 'DELETE', body: { path: p } })).status, 200);
});

test('usage answers with totals and reading progress; prices are checked before saving', async () => {
  const u = await s.call('/api/usage?range=7d');
  assert.equal(u.status, 200);
  assert.equal(u.data.range, '7d');
  assert.ok('progress' in u.data && 'sum' in u.data);
  assert.equal((await s.call('/api/prices', { method: 'PUT', body: { models: { 'm-1': { in: -1 } } } })).status, 400);
  assert.equal((await s.call('/api/prices', { method: 'PUT', body: { models: { 'm-1': { in: 3, out: 15, cw5: 3.75, cw1: 6, cr: 0.3 } } } })).status, 200);
  assert.equal((await s.call('/api/prices')).data.models['m-1'].out, 15);
});

test('switching off only accepts ids from the scan and installed plugins', async () => {
  assert.equal((await s.call('/api/skills/0000deadbeef/disable', { method: 'POST' })).status, 404);
  assert.equal((await s.call('/api/plugins/nope%40x/toggle-preview')).status, 404);
  const p = await s.call('/api/plugins/tidy%40acme/toggle-preview');
  assert.equal(p.status, 200);
  assert.equal((await s.call('/api/plugins/tidy%40acme/toggle', { method: 'POST', body: { hash: 'stale', on: false } })).status, 409);
});

test('workflows: preview shows the text and errors, save writes it, and it can be read back', async () => {
  const w = { name: 'notes-then-pr', description: 'Release notes, then a PR.', steps: [{ type: 'skill', ref: 'release-notes' }, { type: 'gate', check: { by: 'human', ask: 'Open it?' } }, { type: 'skill', ref: 'create-pr' }] };
  const bad = await s.call('/api/workflows/preview', { method: 'POST', body: { workflow: { ...w, steps: [{ type: 'skill', ref: 'nope' }] }, location: 'user' } });
  assert.deepEqual(bad.data.errors, ['1: unknown skill nope']);
  const p = await s.call('/api/workflows/preview', { method: 'POST', body: { workflow: w, location: 'user' } });
  assert.deepEqual(p.data.errors, []);
  assert.equal(p.data.exists, false);
  assert.equal((await s.call('/api/workflows/save', { method: 'POST', body: { workflow: w, location: '/not/registered', hash: p.data.hash } })).status, 400);
  assert.equal((await s.call('/api/workflows/save', { method: 'POST', body: { workflow: w, location: 'user', hash: p.data.hash } })).status, 200);
  const inv = await s.call('/api/inventory');
  const it = inv.data.items.find((i) => i.name === 'notes-then-pr');
  assert.equal(it.workflow, true);
  const back = await s.call(`/api/workflows/${it.id}`);
  assert.equal(back.data.location, 'user');
  assert.equal(back.data.workflow.steps[1].check.ask, 'Open it?');
  // a skill made by hand is not a workflow
  const plain = inv.data.items.find((i) => i.name === 'release-notes');
  assert.equal((await s.call(`/api/workflows/${plain.id}`)).status, 404);
});

test('a skill you wrote that calls other skills is listed as a workflow written by hand, read-only', async () => {
  fs.mkdirSync(path.join(home.claudeDir, 'skills', 'ship'), { recursive: true });
  fs.writeFileSync(path.join(home.claudeDir, 'skills', 'ship', 'SKILL.md'), '---\nname: ship\ndescription: Ship it.\n---\nRun [release-notes](../release-notes/SKILL.md), then [create-pr](../create-pr/SKILL.md).\n');
  const inv = await s.call('/api/inventory');
  const it = inv.data.items.find((i) => i.name === 'ship');
  assert.equal(it.handWorkflow, true);
  assert.ok(!it.workflow);
  const w = await s.call(`/api/workflows/${it.id}`);
  assert.equal(w.status, 200);
  assert.equal(w.data.hand, true);
  assert.deepEqual(w.data.workflow.steps.map((x) => x.ref), ['release-notes', 'create-pr']);
  assert.equal((await s.call(`/api/workflows/${it.id}/measure`)).data.hand, true);
  // The list: every workflow with the same steps and measure as asking for each one
  const list = (await s.call('/api/workflows?range=30d')).data.workflows;
  const made = inv.data.items.find((i) => i.name === 'notes-then-pr');
  for (const one of [it, made]) {
    const row = list.find((x) => x.id === one.id);
    assert.ok(row, one.name);
    assert.equal(row.hand, !!one.handWorkflow);
    assert.deepEqual(row.steps, (await s.call(`/api/workflows/${one.id}`)).data.workflow.steps);
    // the window for before and after ends now, a few milliseconds apart between two calls
    const noNow = (m) => JSON.parse(JSON.stringify(m, (k, v) => (k === 'to' ? undefined : v)));
    assert.deepEqual(noNow(row.measure), noNow((await s.call(`/api/workflows/${one.id}/measure?range=30d`)).data));
  }
  assert.ok(!list.some((x) => x.id === inv.data.items.find((i) => i.name === 'release-notes').id), 'a plain skill is not in it');
  // it can't be saved over
  const p = await s.call('/api/workflows/preview', { method: 'POST', body: { workflow: { name: 'ship', description: 'd', steps: [{ type: 'skill', ref: 'create-pr' }] }, location: 'user' } });
  assert.ok(p.data.errors.length);
  fs.rmSync(path.join(home.claudeDir, 'skills', 'ship'), { recursive: true });
});

test('a skill whose runs hardly ever call what its text names is not a workflow', async () => {
  const sk = path.join(home.claudeDir, 'skills', 'mentions');
  fs.mkdirSync(sk, { recursive: true });
  fs.writeFileSync(path.join(sk, 'SKILL.md'), '---\nname: mentions\ndescription: Says where else to look.\n---\nNot for notes: see [release-notes](../release-notes/SKILL.md) or [create-pr](../create-pr/SKILL.md).\n');
  const dir = path.join(home.claudeDir, 'projects', '-tmp-mentions');
  fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const write = (n) => {
    for (let i = 0; i < n; i++) {
      const at = (min) => new Date(now - (i * 60 + 60 + min) * 60_000).toISOString(); // older than what counts as running now
      const base = { sessionId: `m${i}`, cwd: '/tmp/mentions', entrypoint: 'cli' };
      fs.writeFileSync(path.join(dir, `m${i}.jsonl`), [
        { ...base, timestamp: at(10), type: 'user', message: { content: 'check this' } },
        { ...base, timestamp: at(9), type: 'assistant', requestId: `q${i}`, message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'mentions' } }] } },
        { ...base, timestamp: at(8), type: 'assistant', requestId: `w${i}`, message: { content: [{ type: 'text', text: 'done' }] } },
      ].map((l) => JSON.stringify(l)).join('\n') + '\n');
    }
  };
  const settle = async () => {
    await s.call('/api/usage/reindex', { method: 'POST' });
    for (let i = 0; i < 50 && (await s.call('/api/usage')).data.progress.running; i++) await new Promise((r) => setTimeout(r, 100));
    return (await s.call('/api/inventory')).data.items.find((i) => i.name === 'mentions');
  };
  write(9);
  assert.equal((await settle()).handWorkflow, true, 'too few runs to tell');
  write(10);
  assert.ok(!(await settle()).handWorkflow);
  fs.rmSync(sk, { recursive: true });
  fs.rmSync(dir, { recursive: true });
  await settle();
});

test('live and runs answer even with no history', async () => {
  const l = await s.call('/api/live');
  assert.equal(l.status, 200);
  assert.deepEqual(l.data.live, []);
  assert.deepEqual((await s.call('/api/runs')).data.runs, []);
});

test('measure answers only for workflow skills', async () => {
  const inv = await s.call('/api/inventory');
  const plain = inv.data.items.find((i) => i.name === 'release-notes');
  assert.equal((await s.call(`/api/workflows/${plain.id}/measure`)).status, 404);
});

test('a workflow candidate that is already a workflow says so', async () => {
  // Three sessions where release-notes then create-pr were called by hand (the saved notes-then-pr has these steps)
  const dir = path.join(home.claudeDir, 'projects', '-tmp-shop');
  fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();
  for (let i = 0; i < 3; i++) {
    const at = (min) => new Date(now - (i * 60 + min) * 60_000).toISOString();
    const base = { sessionId: `h${i}`, cwd: '/tmp/shop', entrypoint: 'cli' };
    const lines = [
      { ...base, timestamp: at(10), type: 'user', message: { content: 'notes please' } },
      { ...base, timestamp: at(9), type: 'assistant', requestId: `a${i}`, message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'release-notes' } }] } },
      { ...base, timestamp: at(8), type: 'user', message: { content: 'now the PR' } },
      { ...base, timestamp: at(7), type: 'assistant', requestId: `b${i}`, message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'create-pr' } }] } },
      { ...base, timestamp: at(6), type: 'assistant', requestId: `c${i}`, message: { content: [{ type: 'text', text: 'done' }] } },
    ];
    fs.writeFileSync(path.join(dir, `h${i}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  }
  await s.call('/api/usage/reindex', { method: 'POST' });
  for (let i = 0; i < 50 && (await s.call('/api/usage')).data.progress.running; i++) await new Promise((r) => setTimeout(r, 100));
  const f = (await s.call('/api/flows?range=7d')).data.flows;
  const c = f.find((x) => x.madeAs);
  assert.ok(c, JSON.stringify(f));
  assert.equal(c.madeAs.name, 'notes-then-pr');
});

test('only the page on port 4600 and this app itself may show it in a frame', async () => {
  const res = await fetch(`${s.base}/`);
  const fa = /frame-ancestors([^;]*)/.exec(res.headers.get('content-security-policy'))[1].trim();
  assert.equal(fa, "'self' http://localhost:4600 http://127.0.0.1:4600");
  assert.equal(res.headers.get('x-frame-options'), null);
});
