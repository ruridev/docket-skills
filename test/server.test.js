// The HTTP guards: Host, Origin, the API header and the session.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startServer } from './helpers.js';
import { makeHome } from './fixtures.js';

let s;
before(async () => {
  const h = makeHome();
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
