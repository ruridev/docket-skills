# Security

For an overview, see the [README](../README.md).

## Reporting a vulnerability

Please report security problems privately through [GitHub's private vulnerability reporting](https://github.com/ruridev/docket-skills/security/advisories/new), not in a public issue.

## What docket-skills reads and writes

- **Reads**: `~/.claude` (skills, agents, commands, settings, plugins and session history), `~/.claude.json`, the project folders you add, and the run records and skills of OpenCode and Hermes Agent (`.jsonl` files under their `runs` folders, and `SKILL.md` files under the OpenCode skills folder and the Hermes `skills` folder; nothing else in the Hermes home, such as `.env` or `auth.json`), and `SKILL.md` files under the Agent Skills folder (`~/.agents/skills`). In a project you add that has a `call-records.json`, it reads the files that file names, only inside the project folder. The API accepts item ids from its own scan, never file paths, so it can't be pointed at other files.
- **Writes**, only when you press a button and confirm: it moves a skill folder out of `~/.claude/skills` (and back), it changes one plugin's value in `~/.claude/settings.json` after a snapshot, and it saves workflow skills it made to `~/.claude/skills/<name>/SKILL.md` or `.claude/skills/<name>/SKILL.md` in a project you added (never over a skill it didn't make). Everything else it writes is in `data/`.
- A workflow skill tells Claude to run the commands you put in its checks. Claude Code asks for permission as usual before running them; docket-skills itself runs nothing.
- **Keeps** in `data/`: the account, the registered project folders, the run-record folders you set, a summary of each OpenCode and Hermes run record (skills, model, times, tokens), daily counts of the LLM calls projects declare, per skill, prompt version and client, with a summary of recent runs (call records hold no prompts or replies), daily usage totals (counts, token numbers, the folder name a call ran in, the path of the skill folder), snapshots of `settings.json` and skills you switched off. It never stores prompts, skill arguments or replies from your session history.
- **Shows** the text of skill, agent, command and instruction files as plain text, never as HTML. Values that look like secrets in hook commands, and the values of MCP server `env` and headers, are hidden.
- It runs no commands and sends nothing anywhere. There is no telemetry.

## What docket-skills protects

- The page and the API listen on `127.0.0.1` only, so they cannot be reached from another device.
- Because the API reads your Claude Code setup and can change it, it checks the `Host` header (against DNS rebinding), the `Origin` header and a custom `X-Docket-Skills` header to reject requests from other web pages. No other page may show docket-skills in a frame (`frame-ancestors 'self'`).
- The API needs the signed-in session and its API token (see [Signing in](usage.md#signing-in)). A program running as your user can still read `data/` and `~/.claude`, so this is no defense against malware on your account. Don't run docket-skills on a PC you share with other people. `data/` is created with mode 0700 and its files with 0600 (owner only); on Windows it gets an access list for your user only (`icacls`).
- The page loads scripts only from docket-skills itself (`Content-Security-Policy`).
- Error responses never include file paths or stack traces; those stay in the server's own output.
