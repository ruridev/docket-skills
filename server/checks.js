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

/** [{ id, code, level: 'err' | 'warn' | 'info', args }] */
export function diagnose(items, plugins = []) {
  const out = [];
  for (const it of items) {
    if (it.kind === 'skill') {
      if (it.fmName === null || !it.description) out.push({ id: it.id, code: 'skill-no-frontmatter', level: 'warn' });
      else if (it.fmName && it.fmName !== it.name) out.push({ id: it.id, code: 'skill-name-mismatch', level: 'warn', args: { fm: it.fmName, dir: it.name } });
    }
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
  for (const p of plugins) {
    if (!p.exists) for (const it of items.filter((i) => i.owner === p.key)) out.push({ id: it.id, code: 'plugin-path-missing', level: 'err' });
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
