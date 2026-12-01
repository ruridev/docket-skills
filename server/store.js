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
