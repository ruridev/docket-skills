// LLM calls a project declares in call-records.json at its root, written as OpenTelemetry traces:
//   { "format": "otlp-json", "files": ["data/traces-*.jsonl"] }
// Each file is JSON lines, each line an OTLP/JSON ExportTraceServiceRequest (the body an OTLP/HTTP exporter sends to
// /v1/traces). A span with gen_ai.request.model is one LLM call; only OpenTelemetry's standard attributes are read
// (docs/usage.md). The files are read directly and read-only. Keeps daily counts per prompt, prompt version and
// client, and a short summary per run: never prompts or replies.
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './store.js';
import { dayOf, daysOf } from './usage.js';

export const FORMAT = 'otlp-json';
const STATUS_ERROR = 2;

function valueOf(v) {
  if (!v || typeof v !== 'object') return undefined;
  if ('stringValue' in v) return v.stringValue;
  if ('intValue' in v) return Number(v.intValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('boolValue' in v) return v.boolValue;
  return undefined;
}
const ms = (nanos) => { try { return Number(BigInt(nanos) / 1_000_000n); } catch { return NaN; } };

/**
 * The LLM calls of one OTLP/JSON trace request, as the counts take them: { t, id, ms, client, model, path, status,
 * failed, skill, skillName, skillVersion, run, tokensIn, tokensOut }. A span is a call when it has
 * gen_ai.request.model; its run is its trace when it has a parent (the caller's trace), else none.
 */
export function callsOf(request) {
  const out = [];
  for (const rs of Array.isArray(request?.resourceSpans) ? request.resourceSpans : []) {
    for (const ss of Array.isArray(rs?.scopeSpans) ? rs.scopeSpans : []) {
      for (const span of Array.isArray(ss?.spans) ? ss.spans : []) {
        const a = Object.fromEntries((Array.isArray(span?.attributes) ? span.attributes : []).map((x) => [x?.key, valueOf(x?.value)]));
        const model = a['gen_ai.request.model'];
        const end = ms(span?.endTimeUnixNano);
        if (typeof model !== 'string' || !Number.isFinite(end)) continue;
        const start = ms(span.startTimeUnixNano);
        out.push({
          t: new Date(end).toISOString(), id: typeof span.spanId === 'string' ? span.spanId : '', ms: Number.isFinite(start) ? end - start : null,
          client: a['user_agent.original'], model, path: a['url.path'], status: a['http.response.status_code'],
          failed: span.status?.code === STATUS_ERROR, skill: a['gen_ai.prompt.name'], skillName: a['gen_ai.prompt.name'],
          skillVersion: a['gen_ai.prompt.version'], run: span.parentSpanId ? span.traceId : undefined,
          tokensIn: a['gen_ai.usage.input_tokens'], tokensOut: a['gen_ai.usage.output_tokens'],
        });
      }
    }
  }
  return out;
}
const STORE_VERSION = 3; // 3: read from OTLP/JSON traces (stores of earlier formats are read again)
const MAX_RUNS = 5000; // the most recent runs are kept
const MAX_FILES = 2000; // per project
const CHUNK = 4 * 1024 * 1024;
const STEP = Math.log(1.05); // time buckets 5% wide, for the 95th percentile

const inside = (root, p) => p === root || p.startsWith(root + path.sep);

/**
 * What a folder declares in call-records.json: null when it has none, { files } for a format this
 * reads, or { error: 'unsupported', format, version } / { error: 'invalid' }.
 */
export function declaration(dir) {
  const file = path.join(dir, 'call-records.json');
  if (!fs.existsSync(file)) return null;
  const d = readJson(file, undefined);
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { error: 'invalid' };
  if (d.format !== FORMAT) return { error: 'unsupported', format: String(d.format ?? '').slice(0, 80), version: String(d.version ?? '').slice(0, 20) };
  if (!Array.isArray(d.files) || !d.files.length || d.files.some((f) => typeof f !== 'string' || !f.trim())) return { error: 'invalid' };
  if (!d.files.every((f) => globParts(dir, f))) return { error: 'outside' };
  return { files: d.files.slice(0, 20) };
}

/**
 * A glob of the declaration as { dir, re }: a folder inside the project, and a pattern for file
 * names in it where * is any run of characters. null for a path that leaves the folder, or a * in a
 * folder name.
 */
export function globParts(root, glob) {
  const g = String(glob).trim().replace(/\\/g, '/');
  if (!g || path.isAbsolute(g) || /^[A-Za-z]:/.test(g) || g.includes('\0')) return null;
  const parts = g.split('/');
  const name = parts.pop();
  if (!name || parts.some((x) => x.includes('*') || x === '..' || x === '') || name === '..' || name === '.') return null;
  const base = path.resolve(root);
  const folder = path.resolve(base, ...parts);
  if (!inside(base, folder)) return null;
  const re = new RegExp(`^${name.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return { dir: folder, re };
}

/** The files a declaration names, relative to the project, sorted; never outside the project, links included. */
export function declaredFiles(root, globs) {
  let real;
  try { real = fs.realpathSync(root); } catch { return []; }
  const out = new Set();
  for (const glob of globs) {
    const g = globParts(root, glob);
    if (!g) continue;
    let names;
    try { names = fs.readdirSync(g.dir, { withFileTypes: true }); } catch { continue; }
    for (const e of names) {
      if (out.size >= MAX_FILES || !g.re.test(e.name)) continue;
      const file = path.join(g.dir, e.name);
      let target;
      try { target = fs.realpathSync(file); if (!fs.statSync(target).isFile()) continue; } catch { continue; }
      if (!inside(real, target)) continue; // a link out of the project
      out.add(path.relative(root, file));
    }
  }
  return [...out].sort();
}

/** A call failed when its span's status is ERROR (callsOf). */
export const failed = (c) => c.failed === true;

const str = (v, max = 120) => (typeof v === 'string' && v ? v.slice(0, max) : '');
const num = (v) => (Number.isFinite(v) && v >= 0 ? v : null);
const emptyStore = (dir) => ({ v: STORE_VERSION, dir, files: {}, days: {}, runs: {}, counting: {} });

/** A request that only counts or turns tokens back into text (path ending in /tokenize or /detokenize) is not an LLM call. */
export const isTokenCounting = (rec) => typeof rec.path === 'string' && /(^|\/)(de)?tokenize$/.test(rec.path.split('?')[0]);
const bucketOf = (ms) => (ms <= 1 ? 0 : Math.ceil(Math.log(ms) / STEP));

/** Adds one call record to the daily counts and its run. Exported for tests. */
export function addCall(store, rec) {
  const t = Date.parse(rec.t);
  if (isTokenCounting(rec)) { // counted apart, in no other number
    const d = dayOf(t);
    store.counting ||= {};
    store.counting[d] = (store.counting[d] || 0) + 1;
    return;
  }
  const day = dayOf(t);
  const name = str(rec.skillName, 80) || (rec.skill ? str(rec.skill, 80).replace(/@[^@]*$/, '') : '');
  const version = str(rec.skillVersion, 40);
  const ms = num(rec.ms);
  const bad = failed(rec);
  const key = `${name}\n${version}`;
  const a = ((store.days[day] ||= {})[key] ||= { n: 0, refused: 0, failed: 0, tin: 0, tinN: 0, tout: 0, toutN: 0, ms: 0, msN: 0, hist: {}, labels: {}, clients: {}, models: {} });
  a.n++;
  if (rec.refused) a.refused++;
  if (bad) a.failed++;
  const tin = num(rec.tokensIn);
  const tout = num(rec.tokensOut);
  if (tin != null) { a.tin += tin; a.tinN++; }
  if (tout != null) { a.tout += tout; a.toutN++; }
  if (ms != null && !rec.refused) { a.ms += ms; a.msN++; const b = bucketOf(ms); a.hist[b] = (a.hist[b] || 0) + 1; }
  const label = str(rec.skillLabel, 80);
  a.labels[label] = (a.labels[label] || 0) + 1;
  const client = str(rec.client, 80) || 'unknown';
  a.clients[client] = (a.clients[client] || 0) + 1;
  const model = str(rec.model);
  if (model) a.models[model] = (a.models[model] || 0) + 1;

  const run = str(rec.run, 80);
  if (run) {
    const start = t - (ms || 0);
    const r = (store.runs[run] ||= { start, end: t, n: 0, failed: 0, refused: 0, tin: 0, tout: 0, skills: {}, client });
    r.start = Math.min(r.start, start);
    r.end = Math.max(r.end, t);
    r.n++;
    if (bad) r.failed++;
    if (rec.refused) r.refused++;
    r.tin += tin || 0;
    r.tout += tout || 0;
    r.skills[name] = (r.skills[name] || 0) + 1;
  }
}

/**
 * Reads the call records a project declares and keeps their counts in data/usage/calls-<id>.json.
 * Files are taken to grow at the end, so each is read on from where the last read stopped. A file
 * that got shorter was written anew: it is read from the start, leaving out the calls up to the
 * last one counted from it.
 */
export class CallRecords {
  constructor({ dataDir, dir, id }) {
    this.dir = dir; // the project folder
    this.file = path.join(dataDir, 'usage', `calls-${id}.json`);
    const saved = readJson(this.file, null);
    this.store = saved?.v === STORE_VERSION && saved.dir === dir ? saved : emptyStore(dir);
    this.state = { at: null, error: null };
    this.run = null;
    this.tried = 0;
  }

  /** Reads what is new. Runs once at a time; never throws. */
  update() {
    if (this.run) return this.run;
    this.run = this.read().catch((e) => { console.warn(`Could not read call records: ${e.code || 'unreadable'}`); this.state = { ...this.state, error: 'unreadable' }; })
      .finally(() => { this.run = null; this.tried = Date.now(); });
    return this.run;
  }

  async read() {
    const d = declaration(this.dir);
    if (!d || d.error) { this.state = { at: this.state.at, error: d?.error || 'none', format: d?.format, version: d?.version }; return; }
    const names = declaredFiles(this.dir, d.files);
    const s = this.store;
    let changed = false;
    for (const name of names) {
      const file = path.join(this.dir, name);
      let size;
      try { size = fs.statSync(file).size; } catch { continue; }
      const f = (s.files[name] ||= { offset: 0, last: 0, edge: [] });
      if (size === f.offset) continue;
      const again = size < f.offset; // written anew: from the start, skipping what was counted
      if (again) f.offset = 0;
      const edge = new Set(f.edge);
      const fd = fs.openSync(file, 'r');
      try {
        let rest = '';
        let pos = f.offset;
        while (pos < size) {
          const buf = Buffer.alloc(Math.min(CHUNK, size - pos));
          const n = fs.readSync(fd, buf, 0, buf.length, pos);
          if (!n) break;
          pos += n;
          const text = rest + buf.toString('utf8', 0, n);
          const end = text.lastIndexOf('\n');
          // A line cut short (still being written) waits for the next read
          rest = end < 0 ? text : text.slice(end + 1);
          for (const line of (end < 0 ? '' : text.slice(0, end)).split('\n')) {
            if (!line.includes('"resourceSpans"')) continue;
            let request;
            try { request = JSON.parse(line); } catch { continue; }
            for (const rec of callsOf(request)) { // spans that aren't LLM calls are skipped
              const t = Date.parse(rec.t);
              const id = rec.id;
              if (again && (t < f.last || (t === f.last && (!id || edge.has(id))))) continue;
              if (t > f.last) { f.last = t; edge.clear(); }
              if (t === f.last && id) edge.add(id);
              addCall(s, rec);
            }
          }
        }
        f.offset = pos - Buffer.byteLength(rest);
        f.edge = [...edge];
        changed = true;
      } finally { fs.closeSync(fd); }
    }
    // Files that are gone (deleted as they got old) keep their counts
    for (const name of Object.keys(s.files)) if (!names.includes(name)) { delete s.files[name]; changed = true; }
    if (changed) {
      const runs = Object.entries(s.runs);
      if (runs.length > MAX_RUNS) s.runs = Object.fromEntries(runs.sort((x, y) => y[1].end - x[1].end).slice(0, MAX_RUNS));
      writeJson(this.file, s);
    }
    this.state = { at: new Date().toISOString(), error: names.length ? null : 'nofiles' };
  }

  /** Reads again when asked after ms since the last try. */
  freshen(ms = 20_000) { return Date.now() - this.tried > ms ? this.update() : null; }

  reset() { this.store = emptyStore(this.dir); this.tried = 0; }

  /** What the usage screens show for a range. */
  summary(opts) {
    const { error, format, version, at } = this.state;
    return { dir: this.dir, at, error, format, version, reading: !!this.run && !at, ...summarizeCalls(this.store, opts) };
  }
}

const add = (to, from) => { for (const [k, v] of Object.entries(from)) to[k] = (to[k] || 0) + v; return to; };
const list = (o) => Object.entries(o).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
const emptyAgg = () => ({ n: 0, refused: 0, failed: 0, tin: 0, tinN: 0, tout: 0, toutN: 0, ms: 0, msN: 0, hist: {}, labels: {}, clients: {}, models: {} });
function merge(to, a) {
  for (const k of ['n', 'refused', 'failed', 'tin', 'tinN', 'tout', 'toutN', 'ms', 'msN']) to[k] += a[k];
  for (const k of ['hist', 'labels', 'clients', 'models']) add(to[k], a[k]);
  return to;
}
/** The 95th percentile (nearest rank) from the time buckets, to within 5%. */
function p95(hist, n) {
  if (!n) return null;
  let left = Math.ceil(n * 0.95);
  for (const b of Object.keys(hist).map(Number).sort((x, y) => x - y)) {
    left -= hist[b];
    if (left <= 0) return Math.round(Math.exp(b * STEP));
  }
  return null;
}
function numbers(a) {
  return {
    calls: a.n, refused: a.refused, failed: a.failed,
    tokensIn: a.tin, tokensOut: a.tout,
    avgIn: a.tinN ? Math.round(a.tin / a.tinN) : null, avgOut: a.toutN ? Math.round(a.tout / a.toutN) : null,
    avgMs: a.msN ? Math.round(a.ms / a.msN) : null, p95Ms: p95(a.hist, a.msN),
    clients: list(a.clients), labels: list(a.labels).map((l) => ({ label: l.name, n: l.n })), models: list(a.models),
  };
}

/**
 * Per skill, for the days of a range: calls, tokens, time, refused and failed calls, clients, the
 * versions of its prompt side by side, and the runs it was part of. items: the scan, to link a
 * skill to the SKILL.md of the same name in the Agent Skills folder. Exported for tests.
 */
export function summarizeCalls(store, { range = '30d', items = [], today } = {}) {
  const days = daysOf(range, { days: { ...store.counting, ...store.days } }, today);
  const first = days[0];
  const last = days[days.length - 1];
  const per = new Map();
  for (const day of days) {
    for (const [key, a] of Object.entries(store.days[day] || {})) {
      const [name, version] = key.split('\n');
      const s = per.get(name) || { all: emptyAgg(), versions: new Map(), first: day, last: day };
      merge(s.all, a);
      const v = s.versions.get(version) || { agg: emptyAgg(), first: day, last: day };
      merge(v.agg, a);
      v.last = day;
      s.versions.set(version, v);
      s.last = day;
      per.set(name, s);
    }
  }
  // Runs that ended in the range, for each skill they called
  const runsOf = new Map();
  for (const [id, r] of Object.entries(store.runs)) {
    const day = dayOf(r.end);
    if (day < first || day > last) continue;
    for (const name of Object.keys(r.skills)) {
      const l = runsOf.get(name) || [];
      l.push({ id, ...r });
      runsOf.set(name, l);
    }
  }
  const linked = new Map();
  for (const it of items) if (it.kind === 'skill' && it.source === 'agentskills' && !linked.has(it.name)) linked.set(it.name, it.id);

  const total = emptyAgg();
  const skills = [...per].map(([name, s]) => {
    merge(total, s.all);
    const runs = (runsOf.get(name) || []).sort((a, b) => b.end - a.end);
    return {
      name, itemId: (name && linked.get(name)) || null, first: s.first, last: s.last,
      ...numbers(s.all),
      versions: [...s.versions].map(([version, v]) => ({ version, first: v.first, last: v.last, ...numbers(v.agg) })).sort((a, b) => b.last.localeCompare(a.last) || b.calls - a.calls),
      runs: {
        n: runs.length,
        avgCalls: runs.length ? runs.reduce((x, r) => x + r.n, 0) / runs.length : null,
        avgMs: runs.length ? Math.round(runs.reduce((x, r) => x + (r.end - r.start), 0) / runs.length) : null,
        failed: runs.filter((r) => r.failed > 0).length,
        recent: runs.slice(0, 10).map((r) => ({ at: new Date(r.start).toISOString(), ms: r.end - r.start, n: r.n, failed: r.failed, refused: r.refused, tokensIn: r.tin, tokensOut: r.tout, skills: list(r.skills), client: r.client })),
      },
    };
  }).sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
  const tokenCounting = days.reduce((a, d) => a + (store.counting?.[d] || 0), 0);
  return { range, first, last, total: numbers(total), tokenCounting, skills };
}
