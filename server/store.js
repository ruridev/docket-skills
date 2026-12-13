// Small JSON files in data/: written to a temp file first, then renamed over the old one.
import fs from 'node:fs';
import path from 'node:path';

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** The registered project folders (data/projects.json): [{ path, addedAt }]. */
export class Projects {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'projects.json');
    this.list = readJson(this.file, { projects: [] }).projects || [];
  }

  all() { return this.list; }

  /** Adds a folder by its real path. Returns { project } or { error }. */
  add(input) {
    const raw = String(input ?? '').trim();
    if (!raw || !path.isAbsolute(raw)) return { error: 'path' };
    let real;
    try { real = fs.realpathSync(raw); } catch { return { error: 'missing' }; }
    if (!fs.statSync(real).isDirectory()) return { error: 'missing' };
    const found = this.list.find((p) => p.path === real);
    if (found) return { project: found };
    const project = { path: real, addedAt: new Date().toISOString() };
    this.list.push(project);
    writeJson(this.file, { projects: this.list });
    return { project };
  }

  remove(p) {
    const before = this.list.length;
    this.list = this.list.filter((x) => x.path !== p);
    if (this.list.length === before) return false;
    writeJson(this.file, { projects: this.list });
    return true;
  }
}

const PATHS = ['opencodeRuns', 'hermesRuns', 'opencodeSkills', 'agentSkills'];
// Agents that can be taken off the list: nothing is read from their folders until they are put back
export const OFFABLE = ['opencode', 'hermes'];
/** data/settings.json: folders to read OpenCode and Hermes run records and other agents' skills from ('' is each one's own place). */
export class Settings {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'settings.json');
    const saved = readJson(this.file, {});
    this.value = { opencodeRuns: '', hermesRuns: '', opencodeSkills: '', agentSkills: '', off: [] };
    for (const k of PATHS) if (typeof saved[k] === 'string') this.value[k] = saved[k];
    if (Array.isArray(saved.off)) this.value.off = OFFABLE.filter((a) => saved.off.includes(a));
    // Keys this version no longer has (such as an older address setting) are dropped from the file
    if (saved && typeof saved === 'object' && Object.keys(saved).some((k) => !(k in this.value))) writeJson(this.file, this.value);
  }

  get() { return { ...this.value, off: [...this.value.off] }; }

  /** Whether an agent was taken off the list. */
  isOff(agent) { return this.value.off.includes(agent); }

  /** Sets the keys given: a folder is '' or an absolute path; off is the agents taken off the list. Returns { value } or { error }. */
  set(patch) {
    const next = this.get();
    if (patch?.off !== undefined) {
      if (!Array.isArray(patch.off) || patch.off.some((a) => !OFFABLE.includes(a))) return { error: 'off' };
      next.off = OFFABLE.filter((a) => patch.off.includes(a));
    }
    for (const k of PATHS) {
      if (patch?.[k] === undefined) continue;
      const v = String(patch[k] ?? '').trim();
      if (v && (!path.isAbsolute(v) || v.length > 1000 || v.includes('\0'))) return { error: 'path' };
      next[k] = v ? path.resolve(v) : '';
    }
    this.value = next;
    writeJson(this.file, next);
    return { value: this.get() };
  }
}
