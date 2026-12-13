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

// Where OpenCode and Hermes Agent keep run records (Settings can point elsewhere). Hermes finds its
// home the same way: HERMES_HOME, else %LOCALAPPDATA%\hermes on Windows, else ~/.hermes.
export function hermesHome(env = process.env, platform = process.platform, home = os.homedir()) {
  if (env.HERMES_HOME) return path.resolve(env.HERMES_HOME);
  if (platform === 'win32' && env.LOCALAPPDATA) return path.join(env.LOCALAPPDATA, 'hermes');
  return path.join(home, '.hermes');
}
// OpenCode's own skills folder: $XDG_CONFIG_HOME/opencode/skills, else ~/.config/opencode/skills
export function opencodeSkills(env = process.env, home = os.homedir()) {
  return path.join(env.XDG_CONFIG_HOME ? path.resolve(env.XDG_CONFIG_HOME) : path.join(home, '.config'), 'opencode', 'skills');
}
export const AGENT_RUNS = {
  opencode: path.resolve(process.env.DOCKET_SKILLS_OPENCODE_RUNS || path.join(os.homedir(), '.local', 'share', 'opencode', 'runs')),
  hermes: path.resolve(process.env.DOCKET_SKILLS_HERMES_RUNS || path.join(hermesHome(), 'runs')),
  opencodeSkills: path.resolve(process.env.DOCKET_SKILLS_OPENCODE_SKILLS || opencodeSkills()),
  // The user skills folder of the Agent Skills layout, which Codex and OpenCode read too
  agentSkills: path.resolve(process.env.DOCKET_SKILLS_AGENT_SKILLS || path.join(os.homedir(), '.agents', 'skills')),
};
