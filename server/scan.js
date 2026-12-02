// Reads the Claude Code setup on this PC into one list of items: skills, agents, commands, hooks,
// MCP servers and instruction files, from ~/.claude, installed plugins and the registered projects.
// Only reads. Every scan starts over (a few hundred small files).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { readJson } from './store.js';

const HEAD_BYTES = 16 * 1024; // enough for any frontmatter
export const BODY_BYTES = 64 * 1024; // the most the detail view shows
const WORKFLOW_MARK = '<!-- docket-workflow v1'; // see workflow.js

export const idOf = (...parts) => crypto.createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 12);

function readHead(file, bytes = HEAD_BYTES) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const list = (dir) => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };

/** The `---` block at the top of a Markdown file as { key: string }. Handles `>` / `|` blocks and quotes. */
export function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text || '');
  if (!m) return null;
  const out = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let value = kv[2].trim();
    if (value === '' || /^[>|][-+]?$/.test(value)) {
      const keepLines = value.startsWith('|');
      const more = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')) more.push(lines[++i].trim());
      value = more.join(keepLines ? '\n' : ' ').trim();
    } else if (/^(["']).*\1$/.test(value)) {
      value = value.slice(1, -1);
    }
    out[kv[1]] = value;
  }
  return out;
}

// Hides values that look like secrets in a command line: token=..., --api-key ..., Bearer ...
export function maskSecrets(s) {
  return String(s ?? '')
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ••••')
    .replace(/((?:token|secret|password|passwd|api[_-]?key|auth|credential)[A-Za-z0-9_-]*["']?\s*[=:]\s*["']?)[^\s"'&]+/gi, '$1••••')
    .replace(/(--?(?:token|secret|password|api[_-]?key)[A-Za-z0-9_-]*\s+)\S+/gi, '$1••••');
}

/** An MCP server entry, with env and header values hidden. */
function mcpInfo(def) {
  const d = def && typeof def === 'object' ? def : {};
  const url = d.url ? String(d.url).replace(/\?.*$/, '?••••') : '';
  return {
    transport: d.type || (d.url ? 'http' : 'stdio'),
    command: d.command ? maskSecrets([d.command, ...(Array.isArray(d.args) ? d.args : [])].join(' ')) : '',
    url,
    envKeys: Object.keys(d.env || {}),
    headerKeys: Object.keys(d.headers || {}),
  };
}

// ---------- one source folder ----------

// Skills: <dir>/<name>/SKILL.md (the folder may be a symlink)
function skillsIn(dir, base) {
  const out = [];
  for (const name of list(dir)) {
    const file = path.join(dir, name, 'SKILL.md');
    if (!isFile(file)) continue;
    const fm = frontmatter(readHead(file));
    out.push({ ...base, kind: 'skill', name, path: file, dir: path.join(dir, name), fm, description: fm?.description || '' });
  }
  return out;
}

// Agents and commands: Markdown files, in subfolders too. A command in a subfolder is called as dir:name.
function markdownIn(dir, kind, base) {
  const out = [];
  const walk = (d, prefix) => {
    for (const f of list(d)) {
      const p = path.join(d, f);
      if (isDir(p)) walk(p, prefix ? `${prefix}:${f}` : f);
      else if (f.endsWith('.md')) {
        const fm = frontmatter(readHead(p));
        const stem = f.slice(0, -3);
        const name = kind === 'agent' ? fm?.name || stem : prefix ? `${prefix}:${stem}` : stem;
        out.push({ ...base, kind, name, path: p, fm, description: fm?.description || '' });
      }
    }
  };
  walk(dir, '');
  return out;
}

// Hooks from a settings or hooks file: { Event: [{ matcher, hooks: [{ type, command }] }] }
function hooksFrom(hooks, file, base) {
  const out = [];
  if (!hooks || typeof hooks !== 'object') return out;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    groups.forEach((g, gi) => {
      (Array.isArray(g?.hooks) ? g.hooks : []).forEach((h, hi) => {
        const command = h.type === 'command' || h.command ? String(h.command || '') : '';
        const pluginRoot = base.source === 'plugin' ? base.root : '';
        out.push({
          ...base, kind: 'hook', name: event, event, path: file, key: `${event}.${gi}.${hi}`,
          matcher: String(g.matcher ?? ''), hookType: h.type || 'command',
          command: maskSecrets(command.length > 4000 ? command.slice(0, 4000) + '…' : command),
          description: '',
          // How the session history names a run of it: its status message if it has one, else its command
          runKeys: [...new Set([h.statusMessage || command, command.replaceAll('${CLAUDE_PLUGIN_ROOT}', pluginRoot)].filter(Boolean).map((c) => hookKey(event, c)))],
          script: scriptOf(command, { home: base.home, pluginRoot, projectDir: base.source === 'project' ? base.root : '' }),
        });
      });
    });
  }
  return out;
}

export const hookKey = (event, command) => idOf('hook', event, command);

const RUNNERS = new Set(['sh', 'bash', 'zsh', 'node', 'python', 'python3', 'bun', 'deno', 'ruby', 'perl', 'npx', 'tsx']);
/**
 * The script file a hook command runs, when it names one by an absolute path (after ~, $HOME,
 * ${CLAUDE_PLUGIN_ROOT} and ${CLAUDE_PROJECT_DIR}): { path, direct }. direct: run as the command itself,
 * so it must be executable; through sh or node it need not. Anything else (shell code, a program on
 * the PATH, a variable it can't know) is null.
 */
export function scriptOf(command, { home = os.homedir(), pluginRoot = '', projectDir = '' } = {}) {
  const words = (String(command).match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) => w.replace(/^(["'])(.*)\1$/, '$2'));
  const runner = RUNNERS.has(path.basename(words[0] || ''));
  const word = runner ? words.slice(1).find((w) => !w.startsWith('-')) : words[0];
  if (!word) return null;
  let p = word.replace(/^~(?=\/)/, home).replace(/^\$\{?HOME\}?(?=\/)/, home);
  if (pluginRoot) p = p.replace(/^\$\{?CLAUDE_PLUGIN_ROOT\}?(?=\/)/, pluginRoot);
  if (projectDir) p = p.replace(/^\$\{?CLAUDE_PROJECT_DIR\}?(?=\/)/, projectDir);
  if (!path.isAbsolute(p) || p.includes('$')) return null;
  return { path: p, direct: !runner };
}

function mcpFrom(servers, file, base) {
  return Object.entries(servers && typeof servers === 'object' ? servers : {}).map(([name, def]) => ({
    ...base, kind: 'mcp', name, path: file, key: `mcp.${name}`, mcp: mcpInfo(def), description: '',
  }));
}

function docsIn(dir, names, base) {
  return names.map((n) => path.join(dir, n)).filter(isFile).map((p) => ({
    ...base, kind: 'doc', name: path.relative(dir, p), path: p, description: '',
  }));
}

// ---------- the three kinds of source ----------

function userItems(claudeDir, claudeJson) {
  const base = { source: 'user', owner: 'user', ownerLabel: '~/.claude', enabled: true, root: claudeDir, home: path.dirname(claudeDir) };
  const settingsFile = path.join(claudeDir, 'settings.json');
  const settings = readJson(settingsFile, {});
  return [
    ...skillsIn(path.join(claudeDir, 'skills'), base),
    ...markdownIn(path.join(claudeDir, 'agents'), 'agent', base),
    ...markdownIn(path.join(claudeDir, 'commands'), 'command', base),
    ...hooksFrom(settings.hooks, settingsFile, base),
    ...mcpFrom(readJson(claudeJson, {}).mcpServers, claudeJson, base),
    ...docsIn(claudeDir, ['CLAUDE.md'], base),
  ];
}

/** Installed plugins, from plugins/installed_plugins.json, with on/off from settings.json. */
export function pluginList(claudeDir) {
  const installed = readJson(path.join(claudeDir, 'plugins', 'installed_plugins.json'), {}).plugins || {};
  const enabled = readJson(path.join(claudeDir, 'settings.json'), {}).enabledPlugins || {};
  const blocked = new Set((readJson(path.join(claudeDir, 'plugins', 'blocklist.json'), {}).plugins || []).map((b) => b.plugin));
  return Object.entries(installed).map(([key, entries]) => {
    const e = (Array.isArray(entries) ? entries : []).find((x) => x.scope === 'user') || (Array.isArray(entries) ? entries[0] : null) || {};
    return {
      key, name: key.split('@')[0], marketplace: key.split('@')[1] || '', version: e.version || '',
      installPath: e.installPath || '', exists: !!e.installPath && isDir(e.installPath),
      enabled: enabled[key] === true, blocklisted: blocked.has(key),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

// A plugin.json field may name a file or folder, or a list of them, relative to the plugin root.
const pathsOf = (root, v) => (Array.isArray(v) ? v : v ? [v] : []).filter((x) => typeof x === 'string').map((x) => path.resolve(root, x));
const inside = (root, p) => p === root || p.startsWith(root + path.sep);

function pluginItems(p, home) {
  if (!p.exists) return [];
  const root = p.installPath;
  const manifest = readJson(path.join(root, '.claude-plugin', 'plugin.json'), {});
  const name = manifest.name || p.name;
  const base = { source: 'plugin', owner: p.key, ownerLabel: name, enabled: p.enabled, plugin: name, root, home };
  const dirs = (field, def) => [path.join(root, def), ...pathsOf(root, manifest[field])].filter((d, i, a) => inside(root, d) && a.indexOf(d) === i);
  const items = [];
  for (const d of dirs('skills', 'skills')) items.push(...(isFile(path.join(d, 'SKILL.md')) ? skillsIn(path.dirname(d), base).filter((s) => s.dir === d) : skillsIn(d, base)));
  for (const d of dirs('agents', 'agents')) items.push(...(isFile(d) ? [] : markdownIn(d, 'agent', base)));
  for (const d of dirs('commands', 'commands')) items.push(...(isFile(d) ? [] : markdownIn(d, 'command', base)));
  // Hooks and MCP servers: written in plugin.json itself, or in the file it names, or the default file.
  const hookFile = typeof manifest.hooks === 'string' ? path.resolve(root, manifest.hooks) : path.join(root, 'hooks', 'hooks.json');
  const hooks = manifest.hooks && typeof manifest.hooks === 'object' ? manifest.hooks : inside(root, hookFile) ? readJson(hookFile, {}).hooks : null;
  items.push(...hooksFrom(hooks, typeof manifest.hooks === 'object' ? path.join(root, '.claude-plugin', 'plugin.json') : hookFile, base));
  const mcpFile = typeof manifest.mcpServers === 'string' ? path.resolve(root, manifest.mcpServers) : path.join(root, '.mcp.json');
  const mcp = manifest.mcpServers && typeof manifest.mcpServers === 'object' ? manifest.mcpServers : inside(root, mcpFile) ? (readJson(mcpFile, {}).mcpServers ?? readJson(mcpFile, {})) : null;
  items.push(...mcpFrom(mcp, typeof manifest.mcpServers === 'object' ? path.join(root, '.claude-plugin', 'plugin.json') : mcpFile, base));
  // Plugin skills, agents and commands are called as plugin:name.
  for (const it of items) if (it.kind === 'skill' || it.kind === 'command' || it.kind === 'agent') it.invoke = `${name}:${it.name}`;
  return items;
}

function projectItems(project, claudeJson, label, home) {
  const dir = project.path;
  const base = { source: 'project', owner: dir, ownerLabel: label, enabled: true, root: dir, home };
  if (!isDir(dir)) return [];
  const cdir = path.join(dir, '.claude');
  const settingsFile = path.join(cdir, 'settings.json');
  const localFile = path.join(cdir, 'settings.local.json');
  const mcpFile = path.join(dir, '.mcp.json');
  return [
    ...skillsIn(path.join(cdir, 'skills'), base),
    ...markdownIn(path.join(cdir, 'agents'), 'agent', base),
    ...markdownIn(path.join(cdir, 'commands'), 'command', base),
    ...hooksFrom(readJson(settingsFile, {}).hooks, settingsFile, base),
    ...hooksFrom(readJson(localFile, {}).hooks, localFile, base),
    ...mcpFrom(readJson(mcpFile, {}).mcpServers, mcpFile, base),
    ...mcpFrom(readJson(claudeJson, {}).projects?.[dir]?.mcpServers, claudeJson, { ...base }),
    ...docsIn(dir, ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', path.join('.claude', 'CLAUDE.md')], base),
  ];
}

/** A tools line as a list: "Read, Grep", [Read, Grep], or a YAML list (read as "- Read - Grep"). */
export function toolList(v) {
  const s = String(v).trim().replace(/^\[|\]$/g, '');
  const parts = s.includes(',') ? s.split(',') : /^- /.test(s) ? s.slice(2).split(/\s+-\s+/) : s.split(/\s+/);
  return parts.map((x) => x.trim().replace(/^(["'])(.*)\1$/, '$2')).filter(Boolean);
}

/** Short, unique labels for project folders: the folder name, plus its parent when two collide. */
export function projectLabels(paths) {
  const names = paths.map((p) => path.basename(p));
  return paths.map((p, i) => (names.filter((n) => n === names[i]).length > 1 ? `${path.basename(path.dirname(p))}/${names[i]}` : names[i]));
}

/** Everything, as { items, plugins }. Each item gets a stable id from its kind, file and place in the file. */
export function scan({ claudeDir, claudeJson, projects }) {
  const home = path.dirname(claudeDir); // ~ in hook commands
  const plugins = pluginList(claudeDir);
  const labels = projectLabels(projects.map((p) => p.path));
  const items = [
    ...userItems(claudeDir, claudeJson),
    ...plugins.flatMap((p) => pluginItems(p, home)),
    ...projects.flatMap((p, i) => projectItems(p, claudeJson, labels[i], home)),
  ];
  for (const it of items) {
    it.id = idOf(it.kind, it.path, it.key || it.name);
    if (!it.invoke && (it.kind === 'skill' || it.kind === 'command' || it.kind === 'agent')) it.invoke = it.name;
    // What the checks need from the frontmatter; the detail view reads the file itself
    if (it.kind === 'agent') {
      // No tools line: the agent gets every tool
      it.model = it.fm?.model || '';
      it.tools = it.fm?.tools ? toolList(it.fm.tools) : null;
      it.disallowed = it.fm?.disallowedTools ? toolList(it.fm.disallowedTools) : [];
    }
    if (it.kind === 'skill') {
      it.fmName = it.fm ? it.fm.name || '' : null;
      if ((bodyOf(it) || '').includes(WORKFLOW_MARK)) it.workflow = true; // made with the workflow editor
    }
    // Reached through a symlink inside its source (the item itself, or a folder between it and
    // ~/.claude / the project / the plugin): where it really is. Links above the source don't count.
    if (it.kind !== 'hook' && it.kind !== 'mcp') {
      const at = it.dir || it.path;
      try {
        const real = fs.realpathSync(at);
        if (real !== path.join(fs.realpathSync(it.root), path.relative(it.root, at))) it.real = real;
      } catch { /* gone */ }
    }
    delete it.root;
    delete it.home;
    delete it.fm;
  }
  return { items: dropProjectCopies(items), plugins };
}

// Two registered projects can hold the same files: one project's .claude/skills (or a skill in it)
// links to another's. Those are one item, kept where the files are (the copy reached through no
// link); alsoIn names the other projects. A link from ~/.claude stays as an item of its own: it
// makes the skill available everywhere.
function dropProjectCopies(items) {
  const groups = new Map();
  for (const it of items) {
    if (it.source !== 'project' || !['skill', 'agent', 'command'].includes(it.kind)) continue;
    let real;
    try { real = fs.realpathSync(it.dir || it.path); } catch { continue; }
    const key = `${it.kind}\0${real}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  const drop = new Set();
  for (const same of groups.values()) {
    if (same.length < 2) continue;
    const keep = same.find((i) => !i.real) || same[0];
    keep.alsoIn = same.filter((i) => i !== keep).map((i) => i.ownerLabel);
    for (const i of same) if (i !== keep) drop.add(i);
  }
  return drop.size ? items.filter((i) => !drop.has(i)) : items;
}

/** The file text of one item for the detail view: at most BODY_BYTES, as plain text. */
export function bodyOf(item) {
  if (item.kind === 'hook' || item.kind === 'mcp') return '';
  const text = readHead(item.path, BODY_BYTES + 1);
  if (text == null) return '';
  return text.length > BODY_BYTES ? text.slice(0, BODY_BYTES) + '\n…' : text;
}
