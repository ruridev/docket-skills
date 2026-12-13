<p align="center"><img src="web/icon.svg" width="96" alt=""></p>

<h1 align="center">docket-skills</h1>

<p align="center">See the Claude Code setup on your PC, and how much of it you use.</p>

<p align="center"><a href="https://github.com/ruridev/docket-skills/releases/latest"><img src="https://img.shields.io/github/v/release/ruridev/docket-skills" alt="Release"></a> <a href="LICENSE"><img src="https://img.shields.io/github/license/ruridev/docket-skills" alt="License: MIT"></a></p>

docket-skills is a local web app that lists the [Claude Code](https://claude.com/claude-code) skills, agents, commands, hooks, MCP servers and instruction files on your PC in one place, and shows how often each one runs and what it costs, from your own session history.

- **Inventory**: everything under `~/.claude`, your installed plugins, and the project folders you add.
- **Connection map**: what calls what, from commands and skills to agents and MCP servers, drawn from your session history, with the sessions running right now.
- **Usage**: calls, tokens and an estimated cost per skill and command, split into your own sessions and automated `claude -p` runs.
- **OpenCode and Hermes Agent**: the runs apps keep a record of in each agent's folder count too, with the agent shown per run. OpenCode and Hermes skills are listed in groups of their own.
- **Agent Skills and LLM call records**: the skills in `~/.agents/skills`, and, for a project that declares records of its LLM calls, the calls per skill: tokens, time, refused and failed calls, clients, runs, and each version of a prompt side by side.
- **Workflows**: skills you keep calling in the same order, made into one workflow skill, and each run followed step by step. docket-skills never starts Claude: you run skills in Claude Code as usual.
- **Checks**: broken `@` imports, skills that share a name or say the same thing, CLAUDE.md and AGENTS.md that repeat each other, missing hook scripts, unused skills.
- **Switch off**: move a skill out of the way, or turn a plugin off, and undo it later.

Everything runs on your machine. There are no dependencies to install, and session text is never stored: only counts.

## Getting started

Needs Node.js 22+ on macOS, Windows or Linux.

```bash
git clone https://github.com/ruridev/docket-skills.git
cd docket-skills
npm start
```

Open http://127.0.0.1:4610 and create your account. Details: [docs/setup.md](docs/setup.md).

## Security

docket-skills reads your Claude Code settings and session history, and can change `~/.claude/settings.json`, `~/.claude/skills` and the skills of projects you add when you ask it to. It listens on `127.0.0.1` only. Don't run it on a PC you share with other people. Details: [docs/SECURITY.md](docs/SECURITY.md).

## Documentation

- [Setup](docs/setup.md): requirements, first run, options, troubleshooting
- [Usage](docs/usage.md): the inventory, usage numbers, checks, switching things off
- [Security](docs/SECURITY.md): what docket-skills reads and writes, and how to report a vulnerability
- [Development](docs/development.md): tests

## License

[MIT](LICENSE)
