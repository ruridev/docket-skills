// Runs of OpenCode and Hermes Agent, from the run records apps keep in each agent's folder:
// one .jsonl file per run under <opencode data>/runs/ and <Hermes home>/runs/ (a folder per app,
// whatever its name). The first line of a file is the common record head
//   { "type": "docket-run", "v": 1, "app", "agent", "skills": [...], "model", "prompt", "startedAt" }
// and the rest are the agent's own events (`opencode run --format json`, `hermes --format stream-json`).
// A file without that head still counts, as far as its events tell.
// Keeps one short summary per file (skills, model, times, tokens): never prompts or replies.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { readJson, writeJson } from './store.js';
import { frontmatter, idOf } from './scan.js';

export const AGENTS = ['opencode', 'hermes'];
const MAX_FILES = 20_000; // per agent: plenty, and a folder set to the wrong place can't run forever
const MAX_DEPTH = 4; // runs/<app>/<file>, with room for an app that sorts its runs into folders
const BASE_DIR = 'Base directory for this skill: ';
const STORE_VERSION = 1;

/** The run files under a folder, depth-first, at most MAX_FILES. */
export function runFiles(root) {
  const out = [];
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= MAX_FILES) return;
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < MAX_DEPTH && !e.name.startsWith('.')) walk(p, depth + 1);
      else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
    }
  };
  walk(root, 0);
  return out;
}

const timeOf = (v) => {
  if (v == null || v === '') return null;
  const d = new Date(typeof v === 'number' || /^\d+$/.test(String(v)) ? Number(v) : v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
// "/a/b/skills/name" or "C:\\a\\skills\\name" -> "name"
const lastPart = (p) => String(p).trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop();
// A prompt that starts with /name calls that skill (Hermes); /plugin:name keeps its plugin
const slashSkill = (text) => /^\s*\/([A-Za-z0-9][\w.:-]*)(?=\s|$)/.exec(String(text || ''))?.[1] || null;

/**
 * Reads one run record into { agent, app, at, end, skills, model, tok, ok }. agent and app come from
 * the head, else from where the file is (fallback). Exported for tests.
 */
export async function readRun(file, { agent: fallbackAgent, app: fallbackApp }) {
  const run = { agent: fallbackAgent, app: fallbackApp, at: null, end: null, skills: [], model: '', tok: { in: 0, out: 0, cw5: 0, cw1: 0, cr: 0 }, ok: null };
  const seen = new Set(); // skills found in the events, in order
  let head = null;
  let first = true;
  const note = (t) => {
    const iso = timeOf(t);
    if (!iso) return;
    if (!run.at || iso < run.at) run.at = iso;
    if (!run.end || iso > run.end) run.end = iso;
  };
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    const isFirst = first;
    first = false;
    if (!line) continue;
    // Most lines are text pieces and tool output; parse only the ones that can matter
    const matters = isFirst || line.includes('"skill') || line.includes(BASE_DIR) || /"type":\s*"(step_finish|result|system)"/.test(line);
    if (!matters) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (!ev || typeof ev !== 'object') continue;
    if (isFirst && ev.type === 'docket-run') { head = ev; continue; }
    if (isFirst && ev.type === 'query') { const s = slashSkill(ev.text); if (s) seen.add(s); continue; } // an older head: the prompt only
    note(ev.timestamp);
    if (ev.type === 'tool_use') {
      // OpenCode: { part: { tool: 'skill', state: { input: { name } } } }; Hermes: { name: 'skill_view', input: { name } }
      const name = ev.part?.tool === 'skill' ? ev.part.state?.input?.name : ev.name === 'skill_view' ? ev.input?.name : null;
      if (typeof name === 'string' && name.trim()) seen.add(name.trim());
    }
    // A skill loaded into the conversation (OpenCode --command, or the skill tool's output)
    if (line.includes(BASE_DIR)) {
      for (const m of JSON.stringify(ev).matchAll(/Base directory for this skill: ((?:[^"\\]|\\\\)+)/g)) {
        const name = lastPart(m[1].replace(/\\\\/g, '\\'));
        if (name) seen.add(name);
      }
    }
    const t = ev.type === 'step_finish' ? ev.part?.tokens : null;
    if (t) { // OpenCode: input leaves out the cache
      run.tok.in += Number(t.input) || 0;
      run.tok.out += (Number(t.output) || 0) + (Number(t.reasoning) || 0);
      run.tok.cr += Number(t.cache?.read) || 0;
      run.tok.cw5 += Number(t.cache?.write) || 0;
    }
    if (ev.type === 'result') { // Hermes: input holds the cache reads and writes
      const r = ev.tokens || {};
      const cr = Number(r.cache_read) || 0;
      const cw = Number(r.cache_write) || 0;
      run.tok.in += Math.max(0, (Number(r.input) || 0) - cr - cw);
      run.tok.out += Number(r.output) || 0;
      run.tok.cr += cr;
      run.tok.cw5 += cw;
      if (ev.exit_code != null) run.ok = Number(ev.exit_code) === 0;
      if (ev.is_error != null) run.ok = !ev.is_error;
    }
    if (!run.model && typeof ev.model === 'string' && ev.model) run.model = ev.model;
    if (!run.model && typeof ev.part?.modelID === 'string') run.model = ev.part.modelID;
  }
  if (head) {
    if (AGENTS.includes(head.agent)) run.agent = head.agent;
    if (typeof head.app === 'string' && head.app) run.app = head.app.slice(0, 80);
    if (typeof head.model === 'string' && head.model) run.model = head.model;
    const at = timeOf(head.startedAt);
    if (at) { run.at = at; if (!run.end || run.end < at) run.end = at; }
    const s = slashSkill(head.prompt);
    if (s) seen.add(s);
  }
  const named = Array.isArray(head?.skills) ? head.skills.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()) : [];
  run.skills = [...new Set(named.length ? named : [...seen])].slice(0, 20).map((s) => s.slice(0, 120));
  run.model = String(run.model || '').slice(0, 120);
  if (!run.at) { try { run.at = run.end = fs.statSync(file).mtime.toISOString(); } catch { /* gone */ } }
  return run;
}

const LABEL = { opencode: 'OpenCode', hermes: 'Hermes', agentskills: 'Agent Skills' };
/**
 * Skills in an agent's own skills folder: <name>/SKILL.md, or <category>/<name>/SKILL.md (Hermes).
 * source 'agentskills' is the shared Agent Skills folder (~/.agents/skills), which has no categories.
 */
export function agentSkills(skillsDir, agent, { nested = agent !== 'agentskills' } = {}) {
  const out = [];
  const readHead = (file) => { try { return fs.readFileSync(file, 'utf8').slice(0, 16 * 1024); } catch { return ''; } };
  const dirs = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort(); } catch { return []; } };
  const add = (dir, category) => {
    const file = path.join(dir, 'SKILL.md');
    if (!fs.existsSync(file)) return false;
    const fm = frontmatter(readHead(file));
    const name = path.basename(dir);
    out.push({
      kind: 'skill', source: agent, owner: agent, ownerLabel: LABEL[agent], enabled: true,
      name, invoke: name, category, path: file, dir, description: fm?.description || '', fmName: fm ? fm.name || '' : null,
      id: idOf('skill', file, name),
    });
    return true;
  };
  for (const a of dirs(skillsDir)) {
    const p = path.join(skillsDir, a);
    if (!add(p, '') && nested) for (const b of dirs(p)) add(path.join(p, b), a);
  }
  return out;
}

/**
 * The run summaries of both agents, kept in data/usage/agent-runs.json and read again only for files
 * that changed. roots() gives { opencode, hermes }: the runs folders (settings may change them).
 */
export class AgentRuns {
  constructor({ dataDir, roots }) {
    this.file = path.join(dataDir, 'usage', 'agent-runs.json');
    this.roots = roots;
    const saved = readJson(this.file, null);
    this.files = saved?.v === STORE_VERSION ? saved.files || {} : {};
    this.run = null;
    this.at = 0;
  }

  /** Reads new and changed files. Runs once at a time. */
  update() {
    if (this.run) return this.run;
    this.run = (async () => {
      const roots = this.roots();
      const seen = new Set();
      let changed = false;
      for (const agent of AGENTS) {
        const root = roots[agent];
        if (!root) continue;
        for (const file of runFiles(root)) {
          seen.add(file);
          let st;
          try { st = fs.statSync(file); } catch { continue; }
          const old = this.files[file];
          if (old && old.size === st.size && old.mtime === st.mtimeMs) continue;
          // The app's folder: the first folder under the runs folder
          const app = path.relative(root, file).split(path.sep).length > 1 ? path.relative(root, file).split(path.sep)[0] : '';
          try {
            this.files[file] = { size: st.size, mtime: st.mtimeMs, run: await readRun(file, { agent, app }) };
            changed = true;
          } catch (e) { console.warn(`Could not read a run record: ${e.code || 'unreadable'}`); }
        }
      }
      // A record that is gone (deleted, or the folder setting changed) no longer counts
      for (const f of Object.keys(this.files)) if (!seen.has(f)) { delete this.files[f]; changed = true; }
      if (changed) writeJson(this.file, { v: STORE_VERSION, files: this.files });
      this.at = Date.now();
    })().finally(() => { this.run = null; });
    return this.run;
  }

  /** Forgets every summary; the next update reads every file again. */
  reset() { this.files = {}; this.at = 0; }

  /** Reads again when asked after ms since the last read. */
  freshen(ms = 20_000) { return Date.now() - this.at > ms ? this.update() : null; }

  list() { return Object.values(this.files).map((f) => f.run); }
}
