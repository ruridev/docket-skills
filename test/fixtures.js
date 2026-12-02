// A fake Claude Code home: ~/.claude, ~/.claude.json, one plugin and one project. Names are made up.
import path from 'node:path';
import { tmpDir, writeTree } from './helpers.js';

export function makeHome() {
  const home = tmpDir('home');
  const claudeDir = path.join(home, '.claude');
  const claudeJson = path.join(home, '.claude.json');
  const pluginRoot = path.join(claudeDir, 'plugins', 'cache', 'acme', 'tidy', '1.0.0');
  const offRoot = path.join(claudeDir, 'plugins', 'cache', 'acme', 'sleepy', '2.0.0');
  const project = path.join(home, 'work', 'shop');

  writeTree(claudeDir, {
    'skills/release-notes/SKILL.md': '---\nname: release-notes\ndescription: >\n  Write release notes\n  from merged pull requests.\n---\n\n# Release notes\n\nUse create-pr after this.\n',
    'skills/create-pr/SKILL.md': '---\nname: create-pr\ndescription: "Open a pull request."\n---\nbody\n',
    'skills/no-front/SKILL.md': '# No frontmatter here\n',
    'agents/reviewer.md': '---\nname: reviewer\ndescription: Reviews diffs.\n---\n',
    'agents/reader.md': '---\nname: reader\ndescription: Reads code.\nmodel: haiku\ntools:\n  - Read\n  - Bash(git log:*)\n---\n',
    'commands/git/sync.md': '---\ndescription: Sync the branch.\n---\n',
    'CLAUDE.md': '# Global\n\n@notes/missing.md\n',
    'hooks/banner.js': '// prints a banner\n',
    'settings.json': {
      enabledPlugins: { 'tidy@acme': true, 'sleepy@acme': false },
      hooks: {
        SessionStart: [{ hooks: [{ type: 'command', command: 'node ~/.claude/hooks/banner.js' }] }],
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'check --token=abc123secret' }] }],
      },
    },
    'plugins/installed_plugins.json': {
      version: 2,
      plugins: {
        'tidy@acme': [{ scope: 'user', installPath: pluginRoot, version: '1.0.0' }],
        'sleepy@acme': [{ scope: 'user', installPath: offRoot, version: '2.0.0' }],
      },
    },
    'plugins/blocklist.json': { plugins: [{ plugin: 'sleepy@acme' }] },
  });
  writeTree(pluginRoot, {
    '.claude-plugin/plugin.json': {
      name: 'tidy',
      hooks: { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/start.js"' }] }] },
    },
    'skills/tidy-up/SKILL.md': '---\nname: tidy-up\ndescription: Make it tidy.\n---\n',
    'commands/tidy-commit.md': '---\ndescription: Commit tidily.\n---\n',
    '.mcp.json': { mcpServers: { notes: { command: 'npx', args: ['notes-mcp'], env: { NOTES_TOKEN: 'hunter2' } } } },
  });
  writeTree(offRoot, { 'skills/nap/SKILL.md': '---\nname: nap\ndescription: Sleep.\n---\n' });
  writeTree(project, {
    '.claude/skills/create-pr/SKILL.md': '---\nname: create-pr\ndescription: Project PR flow.\n---\n',
    '.claude/skills/deploy/SKILL.md': '---\nname: deploy-app\ndescription: Deploy.\n---\n',
    '.claude/settings.json': { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } },
    'CLAUDE.md': '# Shop\n\n@AGENTS.md\n@docs/gone.md\n',
    'AGENTS.md': '# Agents\n',
    '.mcp.json': { mcpServers: { api: { type: 'http', url: 'https://api.example.com/mcp?key=s3cret', headers: { Authorization: 'Bearer x' } } } },
  });
  writeTree(home, { '.claude.json': { mcpServers: { files: { command: 'files-mcp', args: ['--api-key', 'k-123'] } }, projects: { [project]: {} } } });
  return { home, claudeDir, claudeJson, pluginRoot, project };
}
