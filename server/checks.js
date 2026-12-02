// Checks on the scanned setup, and which items mention which. Reads files, changes nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bodyOf } from './scan.js';

// @path lines in CLAUDE.md / AGENTS.md: what Claude Code would import. Code blocks and `code` are skipped,
// and only tokens that look like paths count (so @scope/package names in prose are left alone).
export function importsOf(text) {
  const out = [];
  let fence = false;
  String(text || '').split(/\r?\n/).forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return; }
    if (fence) return;
    const plain = line.replace(/`[^`]*`/g, '');
    for (const m of plain.matchAll(/(?:^|\s)@([~./\w-][^\s)\]]*)/g)) {
      const p = m[1].replace(/[.,;:]+$/, '');
      if (/^(~|\.{1,2}\/|\/)/.test(p) || /\.(md|txt|json|ya?ml)$/i.test(p)) out.push({ path: p, line: i + 1 });
    }
  });
  return out;
}

const expand = (p, from) => (p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : path.resolve(path.dirname(from), p));

// ponytail: about 4 Latin characters or 1 CJK character per token, no tokenizer; ±30% against a real one
export function estTokens(text) {
  const s = String(text || '');
  const wide = (s.match(/[^\x00-\x7f]/g) || []).length;
  return Math.ceil((s.length - wide) / 4 + wide);
}

const readAll = (p) => { try { return fs.statSync(p).isFile() ? fs.readFileSync(p, 'utf8').slice(0, 1 << 20) : null; } catch { return null; } };
const shortPath = (p) => (p.startsWith(os.homedir() + path.sep) ? `~${p.slice(os.homedir().length)}` : p);

// A CLAUDE.md and what it @imports, as Claude Code loads them: 5 levels deep at most, each file once
function docTree(file, seen, depth = 0) {
  if (seen.has(file)) return null;
  const text = readAll(file);
  if (text == null) return null;
  seen.add(file);
  const imports = depth < 5 ? importsOf(text).map((i) => docTree(expand(i.path, file), seen, depth + 1)).filter(Boolean) : [];
  return { path: shortPath(file), tok: estTokens(text), imports };
}
const treeTok = (t) => t.tok + t.imports.reduce((a, i) => a + treeTok(i), 0);

/**
 * What Claude Code loads before the first prompt, estimated: the CLAUDE.md files (yours, then the
 * project's folder and every folder above it) with their @imports, the list of skills and commands
 * and the list of agents (name and description each), and how many MCP servers. project: a
 * registered folder, or null for what loads in any folder.
 */
export function startupContext({ items, claudeDir, project = null }) {
  const seen = new Set();
  const docs = [];
  const add = (p) => { const t = docTree(p, seen); if (t) docs.push(t); };
  add(path.join(claudeDir, 'CLAUDE.md'));
  if (project) {
    const dirs = [];
    for (let d = project; ; d = path.dirname(d)) { dirs.unshift(d); if (path.dirname(d) === d) break; }
    for (const d of dirs) for (const f of ['CLAUDE.md', 'CLAUDE.local.md', path.join('.claude', 'CLAUDE.md')]) add(path.join(d, f));
  }
  const on = (kinds) => items.filter((i) => kinds.includes(i.kind) && i.enabled !== false && (i.source !== 'project' || i.owner === project));
  const listTok = (xs) => estTokens(xs.map((i) => `- ${i.invoke || i.name}: ${i.description || ''}`).join('\n'));
  const skills = on(['skill', 'command']);
  const agents = on(['agent']);
  const out = {
    docs,
    skills: { n: skills.length, tok: listTok(skills) },
    agents: { n: agents.length, tok: listTok(agents) },
    mcp: { n: on(['mcp']).length },
  };
  out.total = docs.reduce((a, t) => a + treeTok(t), 0) + out.skills.tok + out.agents.tok;
  return out;
}

/** [{ id, code, level: 'err' | 'warn' | 'info', args }] */
export function diagnose(items, plugins = []) {
  const out = [];
  for (const it of items) {
    if (it.kind === 'skill') {
      if (it.fmName === null || !it.description) out.push({ id: it.id, code: 'skill-no-frontmatter', level: 'warn' });
      else if (it.fmName && it.fmName !== it.name) out.push({ id: it.id, code: 'skill-name-mismatch', level: 'warn', args: { fm: it.fmName, dir: it.name } });
    }
    if (it.kind === 'hook' && it.script) {
      let st = null;
      try { st = fs.statSync(it.script.path); } catch { /* missing */ }
      if (!st?.isFile()) out.push({ id: it.id, code: 'hook-script-missing', level: 'err', args: { path: it.script.path } });
      else if (it.script.direct && process.platform !== 'win32' && !(st.mode & 0o111)) out.push({ id: it.id, code: 'hook-not-executable', level: 'warn', args: { path: it.script.path } });
    }
    if (it.kind === 'agent' && it.tools === null && it.enabled !== false) out.push({ id: it.id, code: 'agent-all-tools', level: 'info' });
    if (it.kind === 'doc') {
      for (const imp of importsOf(bodyOf(it))) {
        if (!fs.existsSync(expand(imp.path, it.path))) out.push({ id: it.id, code: 'import-broken', level: 'err', args: imp });
      }
    }
  }
  // The same name in more than one place (plugin skills are called plugin:name, so they never clash).
  // Copies reached through symlinks to the same folder are one skill, shared: not a clash.
  const byName = new Map();
  for (const it of items) {
    if (!['skill', 'command'].includes(it.kind) || it.source === 'plugin' || it.enabled === false) continue;
    if (!byName.has(it.invoke)) byName.set(it.invoke, []);
    byName.get(it.invoke).push(it);
  }
  const realOf = (it) => { try { return fs.realpathSync(it.dir || it.path); } catch { return it.dir || it.path; } };
  const where = (o) => (o.source === 'user' ? '~/.claude' : o.ownerLabel);
  for (const [name, same] of byName) {
    if (same.length < 2) continue;
    for (const it of same) {
      const others = same.filter((o) => o !== it);
      const apart = others.filter((o) => realOf(o) !== realOf(it));
      const shared = others.filter((o) => realOf(o) === realOf(it));
      if (apart.length) {
        const text = bodyOf(it);
        const content = apart.every((o) => bodyOf(o) === text) ? 'same' : 'differs';
        out.push({ id: it.id, code: 'skill-shadowed', level: 'warn', args: { name, others: apart.map(where).join(', '), content } });
      } else if (shared.length) {
        out.push({ id: it.id, code: 'skill-shared', level: 'info', args: { others: shared.map(where).join(', '), real: realOf(it) } });
      }
    }
  }
  // Skills whose descriptions say nearly the same thing: Claude Code picks a skill by its description
  for (const [a, b, score] of similarDescriptions(items)) {
    out.push({ id: a.id, code: 'desc-similar', level: 'warn', args: { other: b.invoke || b.name, score: score.toFixed(2) } });
    out.push({ id: b.id, code: 'desc-similar', level: 'warn', args: { other: a.invoke || a.name, score: score.toFixed(2) } });
  }
  for (const [a, b, share] of docOverlaps(items)) {
    out.push({ id: a.id, code: 'doc-overlap', level: 'warn', args: { other: b.name, pct: Math.round(share * 100) } });
    out.push({ id: b.id, code: 'doc-overlap', level: 'warn', args: { other: a.name, pct: Math.round(share * 100) } });
  }
  for (const p of plugins) {
    if (!p.exists) for (const it of items.filter((i) => i.owner === p.key)) out.push({ id: it.id, code: 'plugin-path-missing', level: 'err' });
  }
  return out;
}

/**
 * CLAUDE.md and AGENTS.md in the same folder that say much the same: [docA, docB, share 0..1], where
 * share is how many of the shorter file's lines (8 characters or more, trimmed) are also in the other.
 * One that @imports the other is the usual way to share them, and is left alone.
 */
export function docOverlaps(items, threshold = 0.5) {
  const out = [];
  const docs = items.filter((i) => i.kind === 'doc' && /^(CLAUDE|AGENTS)\.md$/.test(path.basename(i.path)));
  for (const a of docs.filter((d) => path.basename(d.path) === 'CLAUDE.md')) {
    const b = docs.find((d) => path.basename(d.path) === 'AGENTS.md' && path.dirname(d.path) === path.dirname(a.path));
    if (!b) continue;
    const ta = bodyOf(a), tb = bodyOf(b);
    const imports = (t, from, to) => importsOf(t).some((i) => expand(i.path, from.path) === to.path);
    if (imports(ta, a, b) || imports(tb, b, a)) continue;
    const lines = (t) => new Set(t.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length >= 8));
    const la = lines(ta), lb = lines(tb);
    const [small, big] = la.size <= lb.size ? [la, lb] : [lb, la];
    if (!small.size) continue;
    const share = [...small].filter((l) => big.has(l)).length / small.size;
    if (share >= threshold) out.push([a, b, share]);
  }
  return out;
}

/**
 * Which items mention which: { id: [ids] }. A name with - or : counts as a plain word; a short plain
 * name (test, spec…) only as /name or `name`, so ordinary words don't link everything to it.
 * CLAUDE.md / AGENTS.md also link to the files they @import.
 */
export function relations(items) {
  const named = items.filter((i) => ['skill', 'agent', 'command'].includes(i.kind) && i.invoke && i.invoke.length >= 3);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = named.map((t) => {
    const names = [...new Set([t.invoke, t.name])];
    const distinct = names.filter((n) => /[-:]/.test(n));
    const plain = names.filter((n) => !/[-:]/.test(n));
    const parts = [
      ...distinct.map((n) => `(?<![\\w:-])/?${esc(n)}(?![\\w:-])`),
      ...plain.map((n) => `(?<![\\w:-])/${esc(n)}(?![\\w:-])|\`/?${esc(n)}\``),
    ];
    return { t, re: new RegExp(parts.join('|')) };
  });
  const docs = items.filter((i) => i.kind === 'doc');
  const out = {};
  for (const it of items) {
    if (!['skill', 'agent', 'command', 'doc'].includes(it.kind)) continue;
    const body = bodyOf(it);
    if (!body) continue;
    const hits = new Set();
    // An item with the same name is a copy, not a mention
    for (const { t, re } of patterns) if (t.id !== it.id && t.invoke !== it.invoke && re.test(body)) hits.add(t.id);
    if (it.kind === 'doc') {
      for (const imp of importsOf(body)) {
        const target = expand(imp.path, it.path);
        const d = docs.find((x) => x.path === target);
        if (d && d.id !== it.id) hits.add(d.id);
      }
    }
    if (hits.size) out[it.id] = [...hits];
  }
  return out;
}

/**
 * Skills you wrote whose text calls two or more other skills or agents by name: a Markdown link to
 * their file (../review/SKILL.md, agents/reviewer.md) or a slash command (/review). A name in a
 * sentence is not a call. Map(id -> { steps: [{ kind, ref }] in the order the text first calls them,
 * pick }). pick: every one is first called in a table row, as a skill that picks one of them does.
 * Ones made with the workflow editor are the other kind of workflow and are left out.
 */
export function handWorkflows(items) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const targets = items.filter((i) => (i.kind === 'skill' || i.kind === 'agent') && i.invoke && i.path).map((t) => {
    const file = t.kind === 'skill' ? `${esc(path.basename(path.dirname(t.path)))}/SKILL\\.md` : esc(path.basename(t.path));
    return { t, re: new RegExp(`\\]\\([^)\\s]*(?<![\\w.-])${file}\\)|(?<![\\w/:.-])/${esc(t.invoke)}(?![\\w:/-])`) };
  });
  const out = new Map();
  for (const it of items) {
    if (it.kind !== 'skill' || it.workflow) continue;
    const body = bodyOf(it);
    if (!body) continue;
    const found = new Map(); // "kind:ref" -> { kind, ref, at, table }
    for (const { t, re } of targets) {
      if (t.id === it.id || t.invoke === it.invoke) continue;
      const m = re.exec(body);
      if (!m) continue;
      const key = `${t.kind}:${t.invoke}`;
      const lineStart = body.lastIndexOf('\n', m.index) + 1;
      // Two copies of one skill (user and project) are one step
      if (!found.has(key) || found.get(key).at > m.index) found.set(key, { kind: t.kind, ref: t.invoke, at: m.index, table: /^\s*\|/.test(body.slice(lineStart, m.index)) });
    }
    if (found.size < 2) continue;
    const steps = [...found.values()].sort((a, b) => a.at - b.at);
    out.set(it.id, { steps: steps.map(({ kind, ref }) => ({ kind, ref })), pick: steps.every((x) => x.table) });
  }
  return out;
}

// Words for comparing descriptions: Latin words, plus every two characters of Japanese, Chinese or
// Korean text (they have no spaces to split on, or few).
export function tokens(text) {
  const s = String(text || '').toLowerCase();
  const out = s.match(/[a-z0-9][a-z0-9_-]+/g) || [];
  for (const seg of s.replace(/[^\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+/g, ' ').split(' ')) {
    for (let i = 0; i + 1 < seg.length; i++) out.push(seg.slice(i, i + 2));
  }
  return out;
}

/**
 * Pairs of skills (that are on) whose descriptions are alike: [itemA, itemB, score 0..1], by cosine
 * of tf-idf word weights. Two copies of one skill (same name) are the "same name" check's business.
 */
export function similarDescriptions(items, threshold = 0.8) {
  const sk = items.filter((i) => i.kind === 'skill' && i.enabled !== false && i.description);
  const docs = sk.map((i) => tokens(i.description));
  const df = new Map();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) || 0) + 1);
  const vecs = docs.map((d) => {
    const v = new Map();
    for (const t of d) v.set(t, (v.get(t) || 0) + 1);
    for (const [t, c] of v) v.set(t, c * Math.log(1 + sk.length / df.get(t)));
    const norm = Math.hypot(...v.values()) || 1;
    for (const [t, c] of v) v.set(t, c / norm);
    return v;
  });
  const out = [];
  for (let i = 0; i < sk.length; i++) {
    for (let j = i + 1; j < sk.length; j++) {
      if (sk[i].invoke === sk[j].invoke) continue;
      let score = 0;
      for (const [t, c] of vecs[i]) if (vecs[j].has(t)) score += c * vecs[j].get(t);
      if (score >= threshold) out.push([sk[i], sk[j], Math.min(1, score)]);
    }
  }
  return out;
}
