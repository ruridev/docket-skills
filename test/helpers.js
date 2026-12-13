// Runs docket-skills for real on a free port, with temporary data and a fake Claude Code home.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

export const tmpDir = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `docket-skills-${name}-`));

/** Writes files given as { 'relative/path': text } under dir. */
export function writeTree(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text, null, 2));
  }
}

/** Starts the server; returns { base, call, stop, dataDir }. call() is signed in. */
export async function startServer({ claudeDir, claudeJson, dataDir = tmpDir('data'), agentDir = tmpDir('agents') }) {
  const port = await freePort();
  const proc = spawn(process.execPath, ['server/index.js', `--port=${port}`], {
    cwd: ROOT,
    env: { ...process.env, DOCKET_SKILLS_DATA: dataDir, DOCKET_SKILLS_CLAUDE_DIR: claudeDir, DOCKET_SKILLS_CLAUDE_JSON: claudeJson,
      // Never this PC's own OpenCode and Hermes records, or its Agent Skills folder
      DOCKET_SKILLS_OPENCODE_RUNS: path.join(agentDir, 'opencode', 'runs'), DOCKET_SKILLS_HERMES_RUNS: path.join(agentDir, 'hermes', 'runs'), DOCKET_SKILLS_OPENCODE_SKILLS: path.join(agentDir, 'opencode', 'skills'), DOCKET_SKILLS_AGENT_SKILLS: path.join(agentDir, 'agentskills') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout.on('data', (c) => { out += c; });
  proc.stderr.on('data', (c) => { out += c; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100 && !out.includes('docket-skills:'); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(out.includes('docket-skills:'), out);

  const code = fs.readFileSync(path.join(dataDir, 'setup-code'), 'utf8').trim();
  const res = await fetch(base + '/api/auth/setup', { method: 'POST', headers: { 'X-Docket-Skills': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'alice', password: 'correct horse', code }) });
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const token = (await res.json()).token;

  async function call(p, { method = 'GET', body, headers = {} } = {}) {
    const r = await fetch(base + p, {
      method,
      headers: { 'X-Docket-Skills': token, Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await r.json(); } catch { /* not json */ }
    return { status: r.status, data };
  }

  return { base, call, cookie, token, dataDir, agentDir, output: () => out, stop: () => proc.kill() };
}
