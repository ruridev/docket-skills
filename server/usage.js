// Counts skill and command calls, and the tokens they used, from Claude Code's session history
// (~/.claude/projects/**/*.jsonl). Reads each file once and then only what was added since.
// Keeps daily totals only: prompts, arguments and results are never stored.
//
// A call is a Skill tool call, a slash command, or a task handed to an agent (the Agent tool). Its tokens are the usage of every response after
// it, up to the next prompt you type in that session. A skill called in the same stretch takes the
// tokens from then on; an agent called in it does not. A subagent's tokens (kept in a file of its own)
// go to the call that held the stretch when it was started, found through the subagent's .meta.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { readJson, writeJson } from './store.js';
import { hookKey } from './scan.js';

const BASE_DIR = 'Base directory for this skill: ';
const ZERO = () => ({ in: 0, out: 0, cw5: 0, cw1: 0, cr: 0 });

export const dayOf = (ts) => {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// `sdk-cli` is `claude -p` and the Agent SDK; anything else (cli, claude-desktop, ide…) is you.
export const whoOf = (entrypoint) => (entrypoint === 'sdk-cli' ? 'auto' : 'human');

function textsOf(content) {
  if (typeof content === 'string') return [content];
  return Array.isArray(content) ? content.filter((b) => b && b.type === 'text').map((b) => String(b.text || '')) : [];
}
const hasToolResult = (content) => Array.isArray(content) && content.some((b) => b && b.type === 'tool_result');

/**
 * The totals kept on disk:
 *   days: { day: { key: { human, auto, proj } } }, last: { key: { at, who } },
 *   seqs: { sessionId: [{ k: key, at, h }] }: the calls of a session in order; h is true when you typed
 *         a prompt since the call before (so you chained them), false when a skill went on by itself.
 *         A skill that reads another skill's SKILL.md to follow it (before you type again) calls it
 *         too: kept here only, as read:<folder>, not counted as a use.
 *   marks: { sessionId: [{ at, m }] }: progress lines a workflow skill writes ("step 2.1", "verdict 2 PASS"…)
 *   sess:  { sessionId: { file, cwd, branch, who } }: where a session with calls ran (folder name only)
 *   hooks: { day: { hookKey: { ok, err, block, cancel, ms } } }: runs of each hook, by how they ended
 *   first: { cwd: [{ at, tok }] }: input tokens of the first request of the last 20 sessions in a
 *          folder: what Claude Code loads before anything else, plus the first prompt
 *   mcp:   { day: { key: { server: n } } }: MCP tool calls, under the call that held the stretch (or
 *          the agent, inside a subagent); "-" when no call held it
 *   runs:  { "sessionId#at": { k: key, at, end, who, proj, tok: { model: tokens }, reqs } }: one per call
 *          you started (h true), with every token up to your next prompt: the skills it calls and
 *          their subagents included. end: its last response. reqs: the responses counted, dropped once
 *          the run is two days old
 */
export const TOTALS_VERSION = 12;
function emptyTotals() { return { v: TOTALS_VERSION, days: {}, last: {}, seqs: {}, marks: {}, sess: {}, runs: {} }; }
// A progress line is a line of its own: a mention inside a sentence (explaining them, say) is not one
const MARK_RE = /^[ \t]*\[docket-(step|round|verdict|done) ([^\]\n]{1,40})\][ \t]*$/gm;

const HOOK_END = { hook_success: 'ok', hook_non_blocking_error: 'err', hook_blocking_error: 'block', hook_cancelled: 'cancel' };

function bucket(totals, day, key, who) {
  const d = (totals.days[day] ||= {});
  const k = (d[key] ||= { human: { n: 0, tok: {} }, auto: { n: 0, tok: {} }, proj: {} });
  return { k, w: k[who] };
}

/**
 * Feeds one parsed record into a file's running state. Exported for tests.
 * st.pending: a call waiting to learn its skill folder { key, day, who, at, proj, req }
 * st.open:    the call that takes the tokens of the current stretch { key, day, who, reqs }
 */
export function feed(st, rec, totals) {
  const msg = rec.message || {};
  const content = msg.content;
  const req = rec.type === 'assistant' ? rec.requestId || msg.id || null : null;

  // A hook ran: Claude Code notes how it ended as an attachment
  const end = rec.type === 'attachment' && HOOK_END[rec.attachment?.type];
  if (end && rec.attachment.hookEvent) {
    const day = dayOf(rec.timestamp);
    if (day) {
      const a = rec.attachment;
      const h = (((totals.hooks ||= {})[day] ||= {})[hookKey(a.hookEvent, String(a.command || ''))] ||= { ok: 0, err: 0, block: 0, cancel: 0, ms: 0 });
      h[end]++;
      h.ms += Number(a.durationMs) || 0;
    }
    return;
  }
  // Records Claude Code keeps for itself (attachments, request copies…) say nothing about calls
  if (rec.type !== 'user' && rec.type !== 'assistant') return;


  if (rec.type === 'assistant' && msg.usage && !st.first && !rec.isSidechain && rec.cwd && !String(st.file || '').includes(SUBAGENT)) {
    st.first = true;
    const u = msg.usage;
    const list = ((totals.first ||= {})[rec.cwd] ||= []);
    const cw = u.cache_creation_input_tokens ?? ((u.cache_creation?.ephemeral_5m_input_tokens || 0) + (u.cache_creation?.ephemeral_1h_input_tokens || 0));
    list.push({ at: rec.timestamp, tok: (u.input_tokens || 0) + cw + (u.cache_read_input_tokens || 0) });
    list.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    if (list.length > 20) list.splice(0, list.length - 20);
  }

  // Progress lines of a workflow skill, from Claude's own replies only (the skill's text that asks
  // for them comes in as a user line)
  if (rec.type === 'assistant' && rec.sessionId && Array.isArray(content)) {
    const text = textsOf(content).join('\n');
    if (text.includes('[docket-')) {
      for (const m of text.matchAll(MARK_RE)) ((totals.marks ||= {})[rec.sessionId] ||= []).push({ at: rec.timestamp, m: `${m[1]} ${m[2].trim()}` });
      noteSession(totals, rec, st);
    }
  }

  const event = (() => {
    if (rec.type === 'assistant' && Array.isArray(content)) {
      const use = content.find((b) => b && b.type === 'tool_use' && b.name === 'Skill' && b.input && b.input.skill);
      if (use) return `skill:${String(use.input.skill).replace(/^\//, '')}`;
      // An agent handed a task (the Agent tool; Task in older versions)
      const agent = content.find((b) => b && b.type === 'tool_use' && (b.name === 'Agent' || b.name === 'Task') && b.input && b.input.subagent_type);
      if (agent) return `agent:${String(agent.input.subagent_type)}`;
    }
    if (rec.type === 'user' && !rec.isMeta) {
      const m = /<command-name>\/?([^<\s]+)<\/command-name>/.exec(textsOf(content).join('\n'));
      if (m) return `cmd:${m[1]}`;
    }
    return null;
  })();
  const typed = rec.type === 'user' && !rec.isMeta && !rec.isSidechain && !hasToolResult(content);
  // Tasks handed to subagents: their files are read later and give their tokens to this stretch's call
  const spawns = rec.type === 'assistant' && Array.isArray(content)
    ? content.filter((b) => b && b.type === 'tool_use' && (b.name === 'Agent' || b.name === 'Task') && b.id)
      .map((b) => ({ id: String(b.id), agent: b.input?.subagent_type ? `agent:${b.input.subagent_type}` : '' })) : [];

  // A pending call is settled by the meta line naming its skill folder. Lines in between (its tool
  // result, other tools of the same response) wait; a new response, prompt or call settles it by name.
  if (st.pending) {
    const dir = rec.type === 'user' && rec.isMeta
      ? textsOf(content).map((t) => (t.startsWith(BASE_DIR) ? t.slice(BASE_DIR.length).split('\n')[0].trim() : '')).find(Boolean) : '';
    if (dir) { settle(st, totals, `dir:${dir}`); return; }
    const newResponse = req && req !== st.pending.req;
    if (!event && !typed && !newResponse) return;
    settle(st, totals, st.pending.key);
  }

  // A prompt you typed ends the stretch (and the run)
  if (typed) { st.open = null; st.typed = true; st.reads = []; }

  // MCP tools (mcp__<server>__<tool>) used, by the call (settled above) or agent the stretch belongs to
  if (rec.type === 'assistant' && Array.isArray(content)) {
    for (const b of content) {
      if (!b || b.type !== 'tool_use' || typeof b.name !== 'string' || !b.name.startsWith('mcp__')) continue;
      const server = b.name.slice(5).split('__')[0];
      const day = dayOf(rec.timestamp);
      if (!server || !day) continue;
      const d = (((totals.mcp ||= {})[day] ||= {})[st.via || st.open?.key || '-'] ||= {});
      d[server] = (d[server] || 0) + 1;
    }
  }

  // Inside a call, reading another skill's SKILL.md (the Read tool, or cat / sed / head / tail) is
  // following it. After a prompt it is more likely editing or reviewing it, so that is left out.
  if (st.open && rec.type === 'assistant' && Array.isArray(content) && rec.sessionId) {
    for (const dir of skillReads(content, rec.cwd)) {
      const key = `read:${dir}`;
      if (st.open.key === `dir:${dir}` || (st.reads ||= []).includes(key)) continue;
      st.reads.push(key);
      ((totals.seqs ||= {})[rec.sessionId] ||= []).push({ k: key, at: rec.timestamp, h: false });
    }
  }

  if (st.open) noteSpawns(totals, spawns, st.open);
  // The run takes every response, the ones that call a skill too. A forked subagent's file starts
  // with a copy of its parent's responses: their request ids are already in the run.
  const run = rec.type === 'assistant' && msg.usage && st.open?.run && totals.runs?.[st.open.run];
  if (run && !(req && (run.reqs ||= []).includes(req))) {
    if (req) run.reqs.push(req);
    addUsage(run.tok, msg);
    if (rec.timestamp && !(rec.timestamp <= run.end)) run.end = rec.timestamp;
  }
  if (event) {
    const day = dayOf(rec.timestamp);
    if (day) st.pending = { key: event, day, who: whoOf(rec.entrypoint), at: rec.timestamp, proj: rec.cwd ? path.basename(rec.cwd) : '', req, sid: rec.sessionId || '', h: !st.called || !!st.typed, spawns: st.open ? [] : spawns }; // the first call of a file has nothing before it
    noteSession(totals, rec, st);
    st.typed = false;
    st.called = true;
    return;
  }

  if (rec.type === 'assistant' && msg.usage && st.open) {
    // One response is written as several lines that repeat the same usage
    if (req && st.open.reqs.includes(req)) return;
    if (req) { st.open.reqs.push(req); if (st.open.reqs.length > 50) st.open.reqs.shift(); }
    const { w } = bucket(totals, st.open.day, st.open.key, st.open.who);
    addUsage(w.tok, msg);
  }
}

function addUsage(tok, msg) {
  const u = msg.usage;
  const cc = u.cache_creation || {};
  const t = (tok[msg.model || 'unknown'] ||= ZERO());
  t.in += u.input_tokens || 0;
  t.out += u.output_tokens || 0;
  t.cr += u.cache_read_input_tokens || 0;
  if (cc.ephemeral_5m_input_tokens != null || cc.ephemeral_1h_input_tokens != null) {
    t.cw5 += cc.ephemeral_5m_input_tokens || 0;
    t.cw1 += cc.ephemeral_1h_input_tokens || 0;
  } else {
    t.cw5 += u.cache_creation_input_tokens || 0;
  }
}

// The skill folders whose SKILL.md a response reads
const SKILL_MD = /[^\s'"`]*[\\/]skills[\\/][^\\/\s'"`]+[\\/]SKILL\.md/g;
function skillReads(content, cwd) {
  const out = [];
  for (const b of content) {
    if (!b || b.type !== 'tool_use' || !b.input) continue;
    let paths = [];
    if (b.name === 'Read' && typeof b.input.file_path === 'string') paths = String(b.input.file_path).match(SKILL_MD) || [];
    else if (b.name === 'Bash' && /(^|[\s;&|(])(cat|sed|head|tail)\s/.test(String(b.input.command || ''))) paths = String(b.input.command).match(SKILL_MD) || [];
    for (const p of paths) {
      const abs = p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : path.resolve(cwd || '/', p);
      const dir = path.dirname(abs);
      if (!out.includes(dir)) out.push(dir);
    }
  }
  return out;
}

// Where a session ran: its file (to see when it was last written), folder name, branch, you or automated
function noteSession(totals, rec, st) {
  if (!rec.sessionId || totals.sess?.[rec.sessionId]?.file) return;
  (totals.sess ||= {})[rec.sessionId] = { file: st.file || '', cwd: rec.cwd ? path.basename(rec.cwd) : '', branch: rec.gitBranch || '', who: whoOf(rec.entrypoint) };
}

// Counts the pending call under key. It takes the stretch's tokens from here on, unless it is an
// agent (its subagent's tokens come through spawn instead); the response that made the call is
// already over, so its usage is not counted again.
// ponytail: a skill has no end on record, so tokens after it hands back to its caller stay with it
function settle(st, totals, key) {
  const p = st.pending;
  st.pending = null;
  const { k, w } = bucket(totals, p.day, key, p.who);
  w.n += 1;
  if (p.proj) k.proj[p.proj] = (k.proj[p.proj] || 0) + 1;
  if (!totals.last[key] || totals.last[key].at < p.at) totals.last[key] = { at: p.at, who: p.who };
  if (p.sid) ((totals.seqs ||= {})[p.sid] ||= []).push({ k: key, at: p.at, h: p.h });
  // A call you started begins a run; a call it makes stays in its run
  let run = st.open?.run || null;
  if (p.h && p.sid) {
    run = `${p.sid}#${p.at}`;
    (totals.runs ||= {})[run] = { k: key, at: p.at, who: p.who, proj: p.proj, tok: {} };
  }
  // sid and at: which session is inside a call right now, since when (for the live view)
  if (!st.open || !key.startsWith('agent:')) { st.open = { key, day: p.day, who: p.who, reqs: p.req ? [p.req] : [], sid: p.sid, at: p.at, run }; st.reads = []; }
  noteSpawns(totals, p.spawns || [], st.open);
}

function noteSpawns(totals, spawns, open) {
  for (const s of spawns) (totals.spawn ||= {})[s.id] = { key: open.key, day: open.day, who: open.who, sid: open.sid, at: open.at, run: open.run, agent: s.agent };
}

const SUBAGENT = `${path.sep}subagents${path.sep}`;
// A subagent's file, read for the first time: its stretch belongs to the call that started it
function adopt(file, st, totals) {
  st.adopted = true;
  const id = readJson(file.replace(/\.jsonl$/, '.meta.json'), {}).toolUseId;
  const owner = id && totals.spawn?.[id];
  if (!owner) return;
  delete totals.spawn[id];
  st.open = { ...owner, reqs: [] };
  st.via = owner.agent || ''; // MCP tools used in here go to the agent
  st.called = true; // calls inside it were not typed by you
}

// Most lines are tool output and replies. Only these can matter, so the rest skip JSON.parse.
export function worthParsing(line, st) {
  if (line.includes('"hookEvent"') && line.includes('"type":"hook_')) return true; // a hook's end
  if (line.includes('"name":"mcp__')) return true; // an MCP tool used
  if (line.includes('"name":"Skill"') || line.includes('"name":"Agent"') || line.includes('"name":"Task"') || line.includes('<command-name>') || line.includes('[docket-')) return true;
  if (st.pending) return true;
  if (!st.first && line.includes('"usage":') && line.includes('"type":"assistant"')) return true;
  const typedLine = line.includes('"type":"user"') && !line.includes('"tool_use_id"');
  // After a call, a typed prompt matters for the order of calls (did you chain the next one?)
  if (!st.open) return !!st.called && typedLine;
  return line.includes('"usage":') || typedLine;
}

function listFiles(dir) {
  const out = [];
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
    }
  };
  walk(dir);
  // Subagents after the sessions that started them
  return out.sort((a, b) => a.includes(SUBAGENT) - b.includes(SUBAGENT));
}

/** Reads the new part of one file, from st.offset to its last complete line. */
async function readFrom(file, st, totals) {
  const size = fs.statSync(file).size;
  if (size < st.offset) Object.assign(st, { offset: 0, open: null, pending: null }); // rewritten: start over
  if (size === st.offset) return;
  const stream = fs.createReadStream(file, { start: st.offset, end: size - 1 });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let pos = st.offset;
  let held = null; // the last line may still be being written
  for await (const line of rl) {
    if (held !== null) processLine(held);
    held = line;
    pos += Buffer.byteLength(line) + 1;
  }
  // A last line that ends with a newline is complete
  if (held !== null) {
    const endsWithNewline = (() => {
      const fd = fs.openSync(file, 'r');
      try { const b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, size - 1); return b[0] === 10; } finally { fs.closeSync(fd); }
    })();
    if (endsWithNewline) processLine(held);
    else pos -= Buffer.byteLength(held) + 1;
  }
  st.offset = Math.min(pos, size);

  function processLine(line) {
    if (!line) return;
    // When the conversation last moved: user and assistant lines only. The app also appends its own
    // records (archiving, costs…) to the file, so the file's write time says nothing about activity.
    if (line.startsWith('{"type":"user"') || line.startsWith('{"type":"assistant"') || line.includes('"type":"user","') || line.includes('"type":"assistant","')) {
      const m = /"timestamp":"([^"]+)"/.exec(line);
      if (m && (!st.lastAt || m[1] > st.lastAt)) st.lastAt = m[1];
    }
    if (!worthParsing(line, st)) return;
    let rec;
    try { rec = JSON.parse(line); } catch { return; }
    feed(st, rec, totals);
  }
}

export class UsageIndex {
  constructor({ claudeDir, dataDir }) {
    this.root = path.join(claudeDir, 'projects');
    this.filesFile = path.join(dataDir, 'usage', 'files.json');
    this.totalsFile = path.join(dataDir, 'usage', 'totals.json');
    this.files = readJson(this.filesFile, {});
    this.totals = readJson(this.totalsFile, emptyTotals());
    // Totals from an older version lack what this one keeps: read the history again
    if (this.totals.v !== TOTALS_VERSION) { this.files = {}; this.totals = emptyTotals(); }
    this.progress = { running: false, done: 0, total: 0, at: null };
    this.run = null;
  }

  /** Reads what is new. Runs once at a time; a call while running returns the running one. */
  update() {
    if (this.run) return this.run;
    this.run = (async () => {
      // A subagent's file after the one that started it, which may be a subagent too
      const depth = (f) => (!f.includes(SUBAGENT) ? 0 : this.files[f]?.adopted ? 1 : readJson(f.replace(/\.jsonl$/, '.meta.json'), {}).spawnDepth || 1);
      const files = listFiles(this.root).map((f) => [f, depth(f)]).sort((a, b) => a[1] - b[1]).map(([f]) => f);
      this.progress = { running: true, done: 0, total: files.length, at: this.progress.at };
      let sinceSave = 0;
      for (const file of files) {
        let stat;
        try { stat = fs.statSync(file); } catch { this.progress.done++; continue; }
        const st = (this.files[file] ||= { offset: 0, open: null, pending: null });
        st.file = file;
        if (!st.adopted && file.includes(SUBAGENT)) adopt(file, st, this.totals);
        if (stat.size !== st.offset) {
          try { await readFrom(file, st, this.totals); } catch (e) { console.warn(`Could not read a session file: ${e.code || e.message}`); }
          if (++sinceSave >= 200) { this.save(); sinceSave = 0; }
        }
        this.progress.done++;
        if (this.progress.done % 50 === 0) await new Promise((r) => setImmediate(r));
      }
      // Forget files Claude Code has deleted; their totals stay
      const seen = new Set(files);
      for (const f of Object.keys(this.files)) if (!seen.has(f)) delete this.files[f];
      // A task whose subagent file has not shown up in two days never will (or was deleted)
      const cutoff = dayOf(Date.now() - 2 * 86_400_000);
      for (const [id, s] of Object.entries(this.totals.spawn || {})) if (s.day < cutoff) delete this.totals.spawn[id];
      for (const r of Object.values(this.totals.runs || {})) if (r.reqs && dayOf(r.at) < cutoff) delete r.reqs;
      this.save();
      this.progress = { running: false, done: files.length, total: files.length, at: new Date().toISOString() };
    })().finally(() => { this.run = null; });
    return this.run;
  }

  save() {
    writeJson(this.filesFile, this.files);
    writeJson(this.totalsFile, this.totals);
  }

  /** Starts over: forgets offsets and totals. */
  reset() {
    this.files = {};
    this.totals = emptyTotals();
    this.save();
  }
}

// ---------- from daily totals to numbers per item ----------

const RANGE_DAYS = { '7d': 7, '30d': 30, '90d': 90 };
const addTok = (a, b) => { for (const f of Object.keys(b)) a[f] = (a[f] || 0) + b[f]; return a; };
const sumTok = (t) => (t.in || 0) + (t.out || 0) + (t.cw5 || 0) + (t.cw1 || 0) + (t.cr || 0);

function shiftDay(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return dayOf(new Date(y, m - 1, d + n).getTime());
}

/** The days a range covers, oldest first, ending today; 'all' starts at the first day with data. */
export function daysOf(range, totals, today = dayOf(Date.now())) {
  const n = RANGE_DAYS[range];
  const first = n ? shiftDay(today, -(n - 1)) : Object.keys(totals.days).sort()[0] || today;
  const out = [];
  for (let d = first; d <= today && out.length < 4000; d = shiftDay(d, 1)) out.push(d);
  return out;
}

/**
 * Which item a stored key belongs to. dir:<folder> is the same folder, after following symlinks;
 * skill:<name> and cmd:<name> go by the
 * name the item is called with, preferring your own over a project's over a plugin's.
 */
// Skills Claude Code doesn't load: OpenCode's and Hermes' own, and the shared Agent Skills folder
export const AGENT_SOURCES = new Set(['opencode', 'hermes', 'agentskills']);

export function keyMatcher(all) {
  const items = all.filter((i) => !AGENT_SOURCES.has(i.source)); // Claude Code never loads an agent's own skills
  const byDir = new Map();
  for (const it of items) {
    if (it.kind !== 'skill' || !it.dir) continue;
    byDir.set(it.dir, it);
    try { byDir.set(fs.realpathSync(it.dir), it); } catch { /* gone */ }
  }
  const rank = { user: 0, project: 1, plugin: 2 };
  const byName = (name, kinds) => items.filter((i) => kinds.includes(i.kind) && i.invoke === name)
    .sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || rank[a.source] - rank[b.source])[0] || null;
  const cache = new Map();
  return (key) => {
    if (cache.has(key)) return cache.get(key);
    const i = key.indexOf(':');
    const kind = key.slice(0, i);
    const rest = key.slice(i + 1);
    // A folder reached another way (e.g. a plugin folder that links to a project's skills) is the same skill
    const real = () => { try { return byDir.get(fs.realpathSync(rest)); } catch { return null; } };
    // A SKILL.md read from a copy elsewhere (a worktree, say) is the skill of that folder's name
    const it = kind === 'dir' ? byDir.get(rest) || byDir.get(path.resolve(rest)) || real() || null
      : kind === 'read' ? byDir.get(rest) || real() || byName(path.basename(rest), ['skill'])
      : kind === 'skill' ? byName(rest, ['skill', 'command'])
      : kind === 'cmd' ? byName(rest, ['command', 'skill'])
      : kind === 'agent' ? byName(rest, ['agent']) : null;
    cache.set(key, it);
    return it;
  };
}

/**
 * The skill a run of OpenCode or Hermes used, by the name its record gives. Each agent loads its own
 * skills first; OpenCode also reads ~/.claude/skills and project skills. An app may have copied a plugin's
 * skill for the run, so a plugin skill matches by its own name too, and plugin:name by its full name.
 */
export function agentMatcher(items) {
  const skills = items.filter((i) => i.kind === 'skill');
  const order = { hermes: { hermes: 0, user: 1, project: 2, plugin: 3, opencode: 4, agentskills: 5 }, opencode: { opencode: 0, user: 1, project: 2, plugin: 3, hermes: 4, agentskills: 5 } };
  const cache = new Map();
  return (agent, name) => {
    const key = `${agent} ${name}`;
    if (cache.has(key)) return cache.get(key);
    const rank = order[agent] || order.opencode;
    const it = skills.filter((i) => i.invoke === name || i.name === name).sort((a, b) => rank[a.source] - rank[b.source] || (a.invoke === name ? 0 : 1) - (b.invoke === name ? 0 : 1))[0] || null;
    cache.set(key, it);
    return it;
  };
}

/**
 * Numbers for the screen: per item and for the whole range.
 * skillUsage is Claude Code's own all-time count (~/.claude.json), shown next to ours.
 * agentRuns: runs of OpenCode and Hermes (agentruns.js). Apps start them, so they count as automated;
 * a run's tokens go to its first skill. agents: calls per agent (claude, opencode, hermes).
 */
export function summarize({ totals, items, range, prices, dollars, skillUsage = {}, today, open = new Set(), agentRuns = [] }) {
  // 'all' starts at the first day of either history
  const firstRun = agentRuns.map((r) => dayOf(r.at)).filter(Boolean).sort()[0];
  const days = daysOf(range, firstRun ? { days: { [firstRun]: {}, ...totals.days } } : totals, today);
  const step = range === 'all' && days.length > 120 ? 7 : 1; // weekly bars for long histories
  const buckets = Math.ceil(days.length / step);
  const match = keyMatcher(items);
  const per = {};
  const get = (id) => (per[id] ||= { n: 0, human: 0, auto: 0, agents: {}, tok: {}, models: {}, proj: {}, series: Array.from({ length: buckets }, () => ({ h: 0, a: 0 })) });

  days.forEach((day, di) => {
    for (const [key, k] of Object.entries(totals.days[day] || {})) {
      const it = match(key);
      if (!it) continue; // built-in commands (/clear, /model…) and things since removed
      const p = get(it.id);
      for (const who of ['human', 'auto']) {
        const w = k[who];
        if (!w) continue;
        p.n += w.n;
        p[who] += w.n;
        if (w.n) p.agents.claude = (p.agents.claude || 0) + w.n;
        p.series[Math.floor(di / step)][who === 'human' ? 'h' : 'a'] += w.n;
        for (const [model, t] of Object.entries(w.tok)) {
          addTok(p.tok, t);
          addTok((p.models[model] ||= {}), t);
        }
      }
      for (const [name, c] of Object.entries(k.proj || {})) p.proj[name] = (p.proj[name] || 0) + c;
    }
  });

  // Runs you started in the range, newest first: the tokens of the whole run, the calls inside included.
  // open: still being counted (see live.js openRuns)
  const runs = {};
  for (const [id, r] of Object.entries(totals.runs || {})) {
    const day = dayOf(r.at);
    const it = day >= days[0] && day <= days[days.length - 1] && match(r.k);
    if (!it) continue;
    const usd = Object.entries(r.tok).map(([model, t]) => dollars(prices, model, t));
    (runs[it.id] ||= []).push({ at: r.at, ms: r.end ? Date.parse(r.end) - Date.parse(r.at) : 0, who: r.who, proj: r.proj, tok: Object.values(r.tok).reduce((a, t) => a + sumTok(t), 0), usd: usd.includes(null) ? null : usd.reduce((a, v) => a + v, 0), open: open.has(id) });
  }
  // OpenCode and Hermes runs: one call of each skill a run used
  const agentMatch = agentMatcher(items);
  const dayIndex = new Map(days.map((d, i) => [d, i]));
  const lastAgent = {};
  for (const r of agentRuns) {
    const day = dayOf(r.at);
    const di = dayIndex.get(day);
    const its = [...new Set(r.skills.map((s) => agentMatch(r.agent, s)).filter(Boolean))];
    for (const [i, it] of its.entries()) {
      if (!lastAgent[it.id] || lastAgent[it.id].at < r.at) lastAgent[it.id] = { at: r.at, who: 'auto', agent: r.agent };
      if (di === undefined) continue;
      const p = get(it.id);
      p.n += 1;
      p.auto += 1;
      p.agents[r.agent] = (p.agents[r.agent] || 0) + 1;
      p.series[Math.floor(di / step)].a += 1;
      if (r.app) p.proj[r.app] = (p.proj[r.app] || 0) + 1;
      if (i > 0) continue; // the run's tokens go to its first skill
      const model = r.model || 'unknown';
      addTok(p.tok, r.tok);
      addTok((p.models[model] ||= {}), r.tok);
      const usd = dollars(prices, model, r.tok);
      (runs[it.id] ||= []).push({ at: r.at, ms: r.end ? Date.parse(r.end) - Date.parse(r.at) : 0, who: 'auto', agent: r.agent, proj: r.app, tok: sumTok(r.tok), usd, open: false });
    }
  }
  for (const list of Object.values(runs)) list.sort((a, b) => String(b.at).localeCompare(String(a.at))).splice(10);

  // Last use is all-time, from every key that maps to the item
  const last = {};
  for (const [key, l] of Object.entries(totals.last || {})) {
    const it = match(key);
    if (it && (!last[it.id] || last[it.id].at < l.at)) last[it.id] = l;
  }
  for (const [id, l] of Object.entries(lastAgent)) if (!last[id] || last[id].at < l.at) last[id] = l;

  // Claude Code's own count goes to the item that wins the name
  const rank = { user: 0, project: 1, plugin: 2 };
  const allTime = {};
  for (const [name, v] of Object.entries(skillUsage || {})) {
    const it = items.filter((i) => i.kind === 'skill' && !AGENT_SOURCES.has(i.source) && (i.invoke === name || i.name === name)).sort((a, b) => rank[a.source] - rank[b.source])[0];
    if (it && Number.isFinite(v?.usageCount)) allTime[it.id] = v.usageCount;
  }

  const out = {};
  const sum = { calls: 0, human: 0, auto: 0, tok: 0, usd: 0, unpriced: false, unused: 0 };
  for (const it of items) {
    if (it.kind === 'hook' || it.kind === 'mcp' || it.kind === 'doc') continue;
    const p = per[it.id];
    const models = p ? Object.entries(p.models).map(([model, t]) => ({ model, ...t, total: sumTok(t), usd: dollars(prices, model, t) })).sort((a, b) => b.total - a.total) : [];
    const priced = models.filter((m) => m.usd != null);
    const row = {
      n: p?.n || 0, human: p?.human || 0, auto: p?.auto || 0, agents: p?.agents || {},
      tok: p ? sumTok(p.tok) : 0,
      usd: priced.length ? priced.reduce((s, m) => s + m.usd, 0) : null,
      unpriced: models.length > priced.length,
      models, series: p?.series || null,
      proj: p ? Object.entries(p.proj).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n).slice(0, 8) : [],
      last: last[it.id] || null, allTime: allTime[it.id] ?? null,
      runs: runs[it.id] || [],
    };
    out[it.id] = row;
    if (it.enabled === false) continue;
    sum.calls += row.n; sum.human += row.human; sum.auto += row.auto; sum.tok += row.tok;
    if (row.usd != null) sum.usd += row.usd;
    if (row.unpriced) sum.unpriced = true;
    if (it.kind === 'skill' && !AGENT_SOURCES.has(it.source) && row.n === 0) sum.unused++;
  }
  // Hook runs in the range, per hook item
  const hookRuns = {};
  for (const day of days) for (const [k, h] of Object.entries(totals.hooks?.[day] || {})) addTok((hookRuns[k] ||= {}), h);
  const hooks = {};
  for (const it of items) {
    if (it.kind !== 'hook') continue;
    const found = (it.runKeys || []).map((k) => hookRuns[k]).filter(Boolean);
    if (!found.length) continue;
    const r = found.reduce((a, h) => addTok(a, h), {});
    hooks[it.id] = { ...r, n: r.ok + r.err + r.block + r.cancel };
  }
  return { items: out, hooks, sum, range, first: days[0], last: days[days.length - 1], step };
}
