// The two things docket-skills changes, both undoable:
// - a skill in ~/.claude/skills is moved to data/disabled-skills (and back), never deleted;
// - a plugin is turned on or off in ~/.claude/settings.json, after you saw the diff. The file is
//   copied to data/snapshots first, and only that one value is edited, so the rest stays as written.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readJson, writeJson } from './store.js';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

// ---------- skills ----------

/** Moves dir to dest; across disks (EXDEV) copies, then removes the original only once the copy is whole. */
function move(src, dest) {
  try {
    fs.renameSync(src, dest);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    try {
      fs.cpSync(src, dest, { recursive: true, verbatimSymlinks: true, errorOnExist: true });
    } catch (copyError) {
      fs.rmSync(dest, { recursive: true, force: true }); // a half copy; the original is untouched
      throw copyError;
    }
    fs.rmSync(src, { recursive: true });
  }
}

export function disabledList(dataDir) {
  return readJson(path.join(dataDir, 'disabled.json'), { skills: [] }).skills || [];
}

/** Moves a skill of yours out of ~/.claude/skills. Returns { ok, entry } or { error }. */
export function disableSkill(item, { claudeDir, dataDir }) {
  const skillsDir = path.join(claudeDir, 'skills');
  if (item?.kind !== 'skill' || item.source !== 'user') return { error: 'not_yours' };
  const src = item.dir;
  // Only a direct child of ~/.claude/skills, by its own name (a symlink is moved as the link)
  if (path.dirname(src) !== skillsDir || path.basename(src) !== item.name || !/^[^/\\]+$/.test(item.name) || item.name.startsWith('.')) return { error: 'not_yours' };
  try { fs.lstatSync(src); } catch { return { error: 'gone' }; }
  const store = path.join(dataDir, 'disabled-skills');
  fs.mkdirSync(store, { recursive: true, mode: 0o700 });
  let dest = path.join(store, item.name);
  if (fs.existsSync(dest)) dest = path.join(store, `${item.name}-${stamp()}`);
  move(src, dest);
  const entry = { name: item.name, from: src, stored: path.basename(dest), at: new Date().toISOString() };
  writeJson(path.join(dataDir, 'disabled.json'), { skills: [...disabledList(dataDir), entry] });
  return { ok: true, entry };
}

/** Puts a disabled skill back where it was. Refuses when something is there now. */
export function restoreSkill(stored, { claudeDir, dataDir }) {
  const list = disabledList(dataDir);
  const entry = list.find((e) => e.stored === stored);
  if (!entry) return { error: 'not_found' };
  const src = path.join(dataDir, 'disabled-skills', entry.stored);
  const back = path.join(claudeDir, 'skills', entry.name);
  if (path.dirname(back) !== path.join(claudeDir, 'skills')) return { error: 'not_found' };
  if (fs.existsSync(back)) return { error: 'exists' };
  try { fs.lstatSync(src); } catch { return { error: 'gone' }; }
  fs.mkdirSync(path.dirname(back), { recursive: true });
  move(src, back);
  writeJson(path.join(dataDir, 'disabled.json'), { skills: list.filter((e) => e !== entry) });
  return { ok: true };
}

// ---------- plugins ----------

const settingsPath = (claudeDir) => path.join(claudeDir, 'settings.json');

/** The settings text with one plugin switched, editing only that value when it is already there. */
export function switchedText(text, key, on) {
  const re = new RegExp(`("${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*:\\s*)(true|false)`, 'g');
  const hits = text.match(re) || [];
  if (hits.length === 1) return text.replace(re, `$1${on}`);
  // Not listed yet (or listed oddly): write the file again, two-space indented
  const json = text.trim() ? JSON.parse(text) : {};
  json.enabledPlugins = { ...(json.enabledPlugins || {}), [key]: on };
  return JSON.stringify(json, null, 2) + '\n';
}

/** A line diff with 3 lines of context: [{ t: ' ' | '-' | '+', s }], gaps as { t: '…' }. */
export function lineDiff(a, b) {
  const x = a.split('\n');
  const y = b.split('\n');
  // Trim the common start and end, then diff the middle (small for one switched value)
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start++;
  let ex = x.length - 1;
  let ey = y.length - 1;
  while (ex >= start && ey >= start && x[ex] === y[ey]) { ex--; ey--; }
  const out = [];
  const from = Math.max(0, start - 3);
  if (from > 0) out.push({ t: '…' });
  for (let i = from; i < start; i++) out.push({ t: ' ', s: x[i] });
  for (let i = start; i <= ex; i++) out.push({ t: '-', s: x[i] });
  for (let i = start; i <= ey; i++) out.push({ t: '+', s: y[i] });
  const to = Math.min(x.length, ex + 4);
  for (let i = ex + 1; i < to; i++) out.push({ t: ' ', s: x[i] });
  if (to < x.length) out.push({ t: '…' });
  return out;
}

export function togglePreview(key, { claudeDir }) {
  const file = settingsPath(claudeDir);
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  let current;
  try { current = (text.trim() ? JSON.parse(text) : {}).enabledPlugins?.[key] === true; } catch { return { error: 'bad_settings' }; }
  const on = !current;
  return { on, hash: sha(text), diff: lineDiff(text, switchedText(text, key, on)) };
}

function snapshot(file, text, dataDir) {
  const dir = path.join(dataDir, 'snapshots');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `settings-${stamp()}.json`;
  fs.writeFileSync(path.join(dir, name), text, { mode: 0o600 });
  return name;
}

function writeKeepingMode(file, text) {
  let mode = 0o600;
  try { mode = fs.statSync(file).mode & 0o777; } catch { /* new file */ }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode });
  fs.renameSync(tmp, file);
}

/** Applies the switch shown in the preview; refuses (conflict) when the file changed since. */
export function toggleApply(key, { hash, on }, { claudeDir, dataDir }) {
  const file = settingsPath(claudeDir);
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (sha(text) !== hash) return { error: 'conflict' };
  const next = switchedText(text, key, !!on);
  JSON.parse(next); // never write a file Claude Code can't read
  const snap = snapshot(file, text, dataDir);
  writeKeepingMode(file, next);
  return { ok: true, snapshot: snap };
}

export function snapshotList(dataDir) {
  const dir = path.join(dataDir, 'snapshots');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => /^settings-[\w-]+\.json$/.test(n)); } catch { /* none yet */ }
  return names.sort().reverse().map((name) => ({ name, size: fs.statSync(path.join(dir, name)).size }));
}

/** Puts a snapshot back as settings.json, after taking a snapshot of the current file. */
export function snapshotRestore(name, { claudeDir, dataDir }) {
  if (!/^settings-[\w-]+\.json$/.test(String(name))) return { error: 'not_found' };
  const src = path.join(dataDir, 'snapshots', name);
  let text;
  try { text = fs.readFileSync(src, 'utf8'); } catch { return { error: 'not_found' }; }
  try { if (text.trim()) JSON.parse(text); } catch { return { error: 'bad_settings' }; }
  const file = settingsPath(claudeDir);
  let current = '';
  try { current = fs.readFileSync(file, 'utf8'); } catch { /* none */ }
  snapshot(file, current, dataDir);
  writeKeepingMode(file, text);
  return { ok: true };
}
