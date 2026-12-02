// docket-skills: see and measure the Claude Code skills, agents, hooks and settings on this PC.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DATA_DIR, WEB_DIR, portFromArgs } from './paths.js';
import { createAuth } from './auth.js';
import { createApi } from './api.js';

const PORT = portFromArgs();
const auth = createAuth({ file: path.join(DATA_DIR, 'auth.json'), cookie: 'docket_skills_session', header: 'x-docket-skills' });

if (process.argv.includes('--reset-password')) {
  console.log(auth.reset() ? 'Removed the account. Open docket-skills and create it again with setup code ' + auth.setupCode() + '.' : 'There is no account.');
  process.exit(0);
}

// File modes do nothing on Windows: give the folder an ACL for this user only (its files inherit it).
function windowsOwnerOnly(dir) {
  if (process.platform !== 'win32') return;
  const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : process.env.USERNAME;
  try {
    execFileSync('icacls', [dir, '/inheritance:r', '/grant:r', `${user}:(OI)(CI)F`], { stdio: 'ignore', windowsHide: true });
  } catch {
    console.warn(`Could not limit ${path.basename(dir)}/ to this user with icacls`);
  }
}

// data/ holds usage totals, snapshots of your settings and disabled skills: only this user may read it.
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
fs.chmodSync(DATA_DIR, 0o700);
windowsOwnerOnly(DATA_DIR);

// ---------- HTTP plumbing ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.json': 'application/json' };
// Pages that may show this app in a frame: itself and the page on port 4600, nothing else.
// X-Frame-Options can't list pages, so CSP alone does it.
const FRAME_ANCESTORS = process.env.DOCKET_FRAME_ANCESTORS || "'self' http://localhost:4600 http://127.0.0.1:4600";
const CSP = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors ${FRAME_ANCESTORS}`;
const BASE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': CSP, 'Referrer-Policy': 'no-referrer' };

function send(res, status, body) {
  res.writeHead(status, { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e6) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  } catch {
    res.writeHead(400, BASE_HEADERS);
    return res.end('Bad request');
  }
  // Signed out, the app page is the sign-in page (its files are public; the API is not).
  if (rel === 'index.html' && !auth.user(req)) rel = 'login.html';
  const file = path.resolve(WEB_DIR, rel);
  if (!file.startsWith(WEB_DIR + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, BASE_HEADERS);
    return res.end('Not found');
  }
  res.writeHead(200, { ...BASE_HEADERS, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

const allowedHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const allowedOrigins = new Set([...allowedHosts].map((h) => `http://${h}`));
const api = createApi({ readBody });

async function handleApi(req, res, url) {
  // The API reads your Claude Code setup and can change it: only this page may call it. A custom
  // header forces a CORS preflight that this server never approves, and a sent Origin must be ours.
  const origin = req.headers.origin;
  if (!req.headers['x-docket-skills'] || (origin && !allowedOrigins.has(origin))) return send(res, 403, { error: 'forbidden' });
  const signIn = await auth.route(req, res, url.pathname, () => readBody(req));
  if (signIn) return send(res, signIn.status, signIn.body);
  if (!auth.apiUser(req)) return send(res, 401, { error: 'signin' });
  const r = await api(req, url);
  return send(res, r.status, r.body);
}

const server = http.createServer(async (req, res) => {
  if (!allowedHosts.has(req.headers.host || '')) { res.writeHead(403); return res.end('Forbidden host'); }
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, BASE_HEADERS); return res.end(); }
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    console.error(e);
    // Details (paths, stack) stay in the server log.
    if (!res.headersSent) send(res, 500, { error: 'internal' });
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is in use. Set DOCKET_SKILLS_PORT or pass --port=<n>.`);
  else console.error(e);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  // Make the setup code before announcing the server, so it exists once the address is printed
  const code = !auth.hasAccount() && auth.setupCode();
  console.log(`docket-skills: http://127.0.0.1:${PORT}`);
  if (code) console.log(`Create the account: http://127.0.0.1:${PORT}/?setup=${code}`);
});
