# Setup

How to install and run docket-skills. For an overview, see the [README](../README.md).

## Requirements

- Node.js 22 or later
- macOS, Windows or Linux
- [Claude Code](https://claude.com/claude-code), used on this PC at least once (docket-skills reads its files; it does not run it)

## First run

1. Clone the repository and start docket-skills:

   ```bash
   git clone https://github.com/ruridev/docket-skills.git
   cd docket-skills
   npm start
   ```

   There are no dependencies, so there is no `npm install`.

2. Open the link the server prints (`Create the account: http://127.0.0.1:4610/?setup=...`) and create your account (see [Signing in](usage.md#signing-in)).
3. The list shows your skills, agents, commands, hooks and MCP servers from `~/.claude` and your installed plugins. The first time, reading your session history takes a little while (about 15 seconds for 2.5 GB); the summary bar shows the progress.
4. Press **Add projects** to add the project folders you want to see. The dialog lists the folders you have opened Claude Code in that hold `.claude/`, `CLAUDE.md`, `AGENTS.md` or `.mcp.json`.

| Option | Default | |
| --- | --- | --- |
| `--port=<n>` or `DOCKET_SKILLS_PORT` | `4610` | Port to listen on |
| `DOCKET_SKILLS_DATA` | `./data` | Where the account, usage totals, snapshots and switched-off skills are kept |
| `DOCKET_SKILLS_CLAUDE_DIR` | `~/.claude` | Claude Code's folder |
| `DOCKET_SKILLS_CLAUDE_JSON` | `~/.claude.json` | Claude Code's settings file in your home folder |
| `DOCKET_SKILLS_OPENCODE_RUNS` | `~/.local/share/opencode/runs` | Default folder of OpenCode run records (**Settings › Agent folders** overrides it) |
| `DOCKET_SKILLS_OPENCODE_SKILLS` | `$XDG_CONFIG_HOME/opencode/skills`, else `~/.config/opencode/skills` | Default OpenCode skills folder |
| `DOCKET_SKILLS_HERMES_RUNS` | `<Hermes home>/runs` | Default folder of Hermes run records; Hermes skills are read from `skills` next to it |
| `DOCKET_FRAME_ANCESTORS` | `'self'` | Opt-in: pages allowed to show docket-skills in a frame (`Content-Security-Policy: frame-ancestors`). By default no other page may. To embed it in a page of your own, list that page's origin, e.g. `"'self' http://localhost:9000"` |

To update, stop docket-skills, run `git pull` and start it again. Your data is in `data/`, which git does not track.

## Costs

docket-skills ships with an empty price table, so at first it shows tokens and no dollars. Fill in the prices for the models you use in **Settings › Prices** (dollars per million tokens). They are saved in `data/prices.json`.

## Troubleshooting

**Port 4610 is already in use.** Start docket-skills with `npm start -- --port=4710`.

**A skill shows no calls, but you use it.** Claude Code deletes old session files (by default after 30 days, see `cleanupPeriodDays` in its settings). docket-skills keeps totals for what it has read, so numbers before its first run are limited to what is still on disk. The **All time (Claude Code's count)** number in a skill's usage tab comes from Claude Code itself and is not limited this way.

**The numbers look wrong after a Claude Code update.** Press **Read again**. If that doesn't help, delete `data/usage/` and restart; the history is read again from the start.

**Starting over.** Stop docket-skills and delete `data/`. Put back any skills you switched off first (**Settings › Undo**), because they are kept in `data/disabled-skills/`.
