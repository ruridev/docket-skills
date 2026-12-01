import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WEB_DIR = path.join(ROOT, 'web');
export const DATA_DIR = path.resolve(process.env.DOCKET_SKILLS_DATA || path.join(ROOT, 'data'));
// Claude Code's own files. Tests point these at fixtures.
export const CLAUDE_DIR = path.resolve(process.env.DOCKET_SKILLS_CLAUDE_DIR || path.join(os.homedir(), '.claude'));
export const CLAUDE_JSON = path.resolve(process.env.DOCKET_SKILLS_CLAUDE_JSON || path.join(os.homedir(), '.claude.json'));

export function portFromArgs(argv = process.argv) {
  const arg = argv.find((a) => a.startsWith('--port='));
  const v = Number(arg ? arg.slice(7) : process.env.DOCKET_SKILLS_PORT || 4610);
  return Number.isInteger(v) && v > 0 && v < 65536 ? v : 4610;
}
