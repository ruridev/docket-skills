// The HTTP guards: Host, Origin, the API header and the session.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { startServer, tmpDir } from './helpers.js';

let s;
before(async () => {
  const home = tmpDir('home');
  s = await startServer({ claudeDir: path.join(home, '.claude'), claudeJson: path.join(home, '.claude.json') });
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
