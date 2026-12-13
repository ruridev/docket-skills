# Using docket-skills

For setup, see [Setup](setup.md).

## Signing in

The first time you open docket-skills, create the one account: a name and a password of 8 characters or more.

- Creating the account needs a setup code. While there is no account, the server prints a link with the code when it starts (`Create the account: http://127.0.0.1:4610/?setup=...`). Opening the link fills in the code. The code is also in `data/setup-code`.
- A session lasts 30 days and survives restarts.
- **Sign out** ends every session of this account, in every browser.
- Forgot the password? Run `node server/index.js --reset-password` in this folder. It removes only the account and prints a new setup code. Your data stays.

## The list

The sidebar groups everything by where it comes from: `~/.claude`, your plugins, and each project you added.

- An open group shows its top 10 and a **Show more** button. While you search or filter, every match is shown.
- Hooks are grouped by event (`SessionStart`, `PreToolUse`…). An event lists every hook on it from all groups.
- Each hook shows its runs in the chosen period: how many, and how many failed, blocked the action or timed out.
- **Filter** picks the kind of item and the sort order. Skills of a plugin that is off are hidden unless you tick **Show plugins that are off**.
- With nothing picked, you see the [connection map](#connection-map), or the **Tiles** view: one tile per skill, agent and command, sized by its calls in the period.
- Click an item for its page: calls, tokens, cost, calls by day and by project, and links. Hover over a number for what it counts.
- Values that look like secrets (tokens and passwords in hook commands, MCP `env` and header values, MCP URL query strings) are hidden.

What is read:

| From | Items |
| --- | --- |
| `~/.claude` | skills, agents, commands, `CLAUDE.md`, hooks in `settings.json`, MCP servers in `~/.claude.json` |
| Plugins | installed plugins: their skills, agents, commands, hooks and MCP servers |
| Projects you add | `.claude/skills`, `.claude/agents`, `.claude/commands`, hooks in `.claude/settings.json` and `settings.local.json`, `.mcp.json`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.claude/CLAUDE.md` |
| OpenCode | its skills folder, by default `~/.config/opencode/skills` |
| Hermes Agent | `skills/` in the Hermes home |
| Agent Skills | `~/.agents/skills/<name>/SKILL.md`, the folder Codex and OpenCode read too |

OpenCode, Hermes and Agent Skills skills are listed in their own groups, read-only. In **Agent Skills**, names that share a prefix before their first hyphen (`myapp-summary`, `myapp-tags`) are listed together under it.

OpenCode and Hermes skills Claude Code never loads them, so the connection map, checks, startup context and workflows leave them out.

When one added project's skills link to another's, they are listed once, under the project that holds the files.

## Connection map

The connection map shows what calls what, left to right: docs, commands, skills, agents and MCP servers, with hooks below in the order their events fire.

- A node's height is its calls in the period. Unused nodes are dashed, and a dot marks a failed check. An `@import` whose file is missing is struck through in red.
- **Solid lines** are calls seen in your session history, as wide as their count. A call with no prompt typed before it is drawn from the skill or command that was running.
- **Dashed lines** are names a file mentions that were never called in the period. They show for the node you point at; press **Mentioned only** to show them all.
- **Moving green lines** are sessions running right now (see [Running now](#running-now)).
- Click a node for its details, or a hook event for its hooks.
- **Scope** picks one group. **Checks only** highlights items with a check. **Hide unused** (on at first) leaves out what was not called in the period.

## Usage numbers

docket-skills reads your Claude Code session history (`~/.claude/projects/`) and counts:

- **Calls**: each skill run through the Skill tool, each slash command, and each task handed to an agent. Two skills with the same name in different places are counted apart.
- **You or automated**: sessions started with `claude -p` or the Agent SDK count as automated. All others count as yours.
- **Tokens**: everything used after a call until your next prompt, or until another skill is called. Tokens a subagent used go to the call that started it.
- **Cost**: tokens times the prices in **Settings › Prices**. A model with no price adds nothing, and the cost is marked as partial.
- **All time (Claude Code's count)**: Claude Code's own count of skill uses. It ignores the chosen period.

Built-in commands such as `/clear` are not counted. Only daily totals are kept, never prompts or replies.

## OpenCode and Hermes runs

Apps that run skills with OpenCode or Hermes Agent keep one `.jsonl` record per run:

| Agent | Records |
| --- | --- |
| OpenCode | `~/.local/share/opencode/runs/<app>/*.jsonl` |
| Hermes | `<Hermes home>/runs/<app>/*.jsonl`. The Hermes home is `HERMES_HOME`, else `%LOCALAPPDATA%\hermes` on Windows, else `~/.hermes` |

Each skill a run used counts as one automated call, and the run's tokens go to its first skill. The app's name shows where projects do. An item's **Calls** tooltip splits calls by agent.

If an agent is installed somewhere else, change its folders in **Settings › Agent folders**. A deleted record no longer counts.

OpenCode and Hermes are listed when their folders are there. To take one off the list, open **Projects** and press **Remove from list** next to it under **Other agents**: its skills, runs and calls go away everywhere, and nothing is read from its folders until you press **Put back** there (or in **Settings › Agent folders**). No file is deleted.

## LLM call records

A project can declare that it keeps records of the LLM calls it makes or passes on, so that docket-skills shows them per skill. It does so with `call-records.json` in its root folder:

```json
{ "format": "llm-call-records", "version": 1, "files": ["data/calls-*.jsonl"] }
```

`files` lists the record files, relative to the project folder; `*` stands for any part of a file name (not of a folder name). A path that leads out of the project folder, or a link to a file outside it, is not read.

Add the project with **Add projects** (type its path and press **Add**, or tick it in the list). When it is added or listed, docket-skills reads its `call-records.json`. Another format or version is shown as a short notice on the project, and nothing is read.

### The format: llm-call-records, version 1

Each file is JSON lines, oldest first, and grows at the end. A line is a call when it has `"kind": "call"` and `"v": 1`; every other line (other kinds, other versions, text that isn't JSON, a line still being written) is skipped. A call may have these fields; any of them may be missing, and others are ignored:

| Field | Type | Meaning |
| --- | --- | --- |
| `t` | string | ISO 8601 time the call ended (a call without one is skipped) |
| `id` | string | unique id of the call |
| `ms` | integer | milliseconds the call took |
| `client` | string | who made the call |
| `model` | string | the model asked for |
| `path` | string | the request path, such as `/v1/chat/completions` |
| `status` | integer | the HTTP status the caller got; `0` for none |
| `aborted` | boolean | the answer was cut short |
| `refused` | string | the call was turned away before reaching the model, and why |
| `skill` | string | the skill as named, possibly with a label: `name@label` |
| `skillName` | string | the skill without its label |
| `skillLabel` | string | the label |
| `skillFile` | string | the prompt file used |
| `skillVersion` | string | a name for the exact prompt text used, such as a hash |
| `run` | string | an id shared by the calls of one piece of work |
| `tokensIn`, `tokensOut` | integer | prompt and generated tokens |

A call **failed** when it was not refused and was aborted, or has status `0` or `400` or more.

A request whose `path` ends in `/tokenize` or `/detokenize` (after any prefix, such as `/v1/tokenize`) only counts tokens and is not an LLM call. It is left out of every number below, runs included, and shown only as a count under **Calls by skill**. A record without `path` counts as a call.

### What is shown

The files are read directly and read-only, so the program writing them need not be running: everything there the first time, then only what was added, at most every 20 seconds while the page asks. docket-skills keeps daily counts per skill, prompt version and client, and a summary of the 5,000 most recent runs, in `data/usage/`, so the numbers stay when old files are deleted. No prompt or reply is kept.

The project's group in the list shows **LLM calls** with each skill and its calls, grouped by name prefix, and **Calls by skill** puts them in one table. For the chosen period, per skill:

- **Calls**, **tokens in and out**, and **time** (`ms`) on average and at the 95th percentile (to within 5%). Refused calls have no time.
- **Refused** and **failed** calls, each as a share of all calls.
- **Clients**, and **runs**: the calls that share a `run`, from the first call's start (`t` minus `ms`) to the last call's end, with how many calls a run has, how long it takes and how many had a failed call.
- **Versions of the prompt**: each `skillVersion` on its own row, with the labels it was called by (`name@next`), so a new prompt can be compared with the old one. Calls named `name@label` count under `name`.

A skill with a folder of the same name in the Agent Skills folder links to its `SKILL.md`, and that skill's page has an **LLM calls** section.

## Agent tools

**Overview › Agent tools** lists a group's agents side by side: the model (`inherit` when none is set), the tools each may and may not use, and its calls in the period.

## Startup context

**Overview › Startup context** shows what Claude Code reads before your first prompt, and roughly how many tokens it takes:

- the `CLAUDE.md` files, including those of parent folders and the files they `@import`;
- the names and descriptions of skills, commands and agents (plugins only when on);
- how many MCP servers there are. Their tools have no number, since they are only known once a server answers.

The numbers are estimates from text length and can be 30% off. **First request, measured** comes from your last 20 sessions there. It also includes Claude Code's own system prompt and your first prompt, so it is always larger.

## Running now

**Running** (in the header) shows sessions using a skill right now. docket-skills never starts Claude: run skills in Claude Code as usual, and they show up here.

- A session is listed when it called a skill since its last prompt and was active in the last 30 minutes.
- The bar on the left is its state: green while working (active in the last 2 minutes), yellow while waiting, grey once its workflow finished.
- Each line shows the folder, git branch, and the skills called since the last prompt, with the one in use marked. Press a skill for its details.
- A workflow also shows its steps as dots (see [Runs](#runs)).

## Workflow candidates

**Workflow candidates** (in the header) lists runs of 2 to 4 skills you called in the same order, within one session, in 3 sessions or more in the period. A line is solid when you went on by hand and dashed when a skill went on by itself.

- **To automate**: you typed a prompt before most steps. These are worth making into one skill.
- **Already automatic**: the earlier skill usually called the next one. It probably works as a workflow already.
- Each candidate has a SKILL.md draft you can copy.
- A candidate you already made into a workflow is marked **made**, with a button to open it.

## Workflows

**Workflows** (in the header) makes skills that run other skills in order. Start from scratch, or press **Make a workflow of this order** on a candidate.

A workflow is a list of steps:

| Step | What Claude is told to do |
| --- | --- |
| Run a skill | Run that skill, with your extra instructions, and hand on what you said it must produce. |
| Hand to an agent | Hand the task to that agent; the same. |
| Check (gate) | Go on only on PASS. On FAIL or BLOCKED, stop and say why. |
| Repeat | Repeat the steps inside up to N times (1 to 10) until a check is PASS. FAIL starts the next round; BLOCKED stops. After N rounds, stop and ask you. Repeats can't be nested. |

Every check ends in **PASS**, **FAIL** or **BLOCKED** (it could not be run, or something it needs is missing). A check is one of:

- a command: PASS on exit code 0, FAIL on any other, BLOCKED when it cannot run;
- a question for you: PASS when you approve;
- a judge skill or agent whose answer ends with a line `PASS`, `FAIL` or `BLOCKED`.

For a skill or agent step you can say what it must produce (for example "PR URL and commit SHA"). Every workflow also tells Claude to:

- treat a check as BLOCKED when what earlier steps had to produce is missing;
- run a check again when anything changed after it passed;
- end with a report of what each step produced and every verdict.

**Saving** writes `SKILL.md` to `~/.claude/skills/<name>/` or to `.claude/skills/<name>/` in a project you added, after you see the diff. It works in Claude Code without docket-skills. docket-skills edits only skills it made, never one you wrote. Before changing one, it keeps the old file so you can undo. If the file changed since the diff was shown, nothing is written.

### Measure

A workflow's page shows its steps, its recent runs, and for the chosen period:

- how many runs there were and how they ended (PASS, FAIL, BLOCKED, stopped, no answer, still running);
- the PASS rate, the median run time, and the average round a repeat reached;
- the steps where runs end in FAIL (red) or BLOCKED (yellow);
- folded, before and after: how often you still chained its skills by hand, next to runs of the workflow, per week around the day it was first saved.

Tokens and cost per run are not measured. **Edit** opens the editor.

### Runs

Run a workflow in Claude Code as usual (`/<name>`, or `claude -p`). docket-skills follows it from the session history: skill and agent steps from the calls Claude makes, and checks from short progress lines the workflow tells Claude to write. Each call of a workflow is one run.

Each run is a line of dots, one per step. A run is:

| State | When |
| --- | --- |
| Running | It has started and not finished. |
| Waiting for you | It is at a question for you. |
| Finished | It wrote its last line, or the same session called a workflow again. |
| No answer | Nothing was written for 15 minutes: it was stopped or closed. |

### Workflows written by hand

A skill you wrote whose `SKILL.md` calls two or more other skills or agents is listed under **Written by hand**. A call is a Markdown link to the other file (`[review](../review/SKILL.md)`, `agents/reviewer.md`) or a slash command (`/review`). A name in a sentence is not a call. A skill that has run 10 times or more but almost never called the ones its text names is not listed.

These are not edited here and write no progress lines, so their page has runs and numbers only:

- A run is a call of the skill and what it calls before your next prompt that calls a skill, or 15 minutes of silence.
- Steps are shown in the order runs called them. Steps never called are marked **mentioned only**.
- Reading another skill's `SKILL.md` during a run counts as calling it.
- There are no verdicts, only how many runs called each step and the median run time.
- **Make a workflow of this order** opens the editor with those steps, to save as a new skill. Your skill stays as it is.

## Checks

| Check | Means |
| --- | --- |
| broken | A `@path` in `CLAUDE.md` or `AGENTS.md` points to a file that doesn't exist. |
| same name | A skill or command has the same name in two places. The detail says whether their contents match. |
| link | The item is reached through a symlink. The detail shows where it really is. |
| no header | A `SKILL.md` has no `---` header with a name and a description. |
| name differs | The name in a skill's header differs from its folder name. |
| similar description | Two skills have nearly the same description. Claude Code picks a skill by its description, so it may pick the wrong one. |
| same content | `CLAUDE.md` and `AGENTS.md` in one folder share half or more of their lines. Claude Code reads only `CLAUDE.md`, so keep the shared part in `AGENTS.md` and load it with `@AGENTS.md`. |
| unused | A skill had no calls in the period. |
| no script | A hook runs a file by its path, and the file doesn't exist. |
| not executable | A hook's command is a file that is not executable. |
| failing | A hook failed or timed out in the period. |
| every tool | An agent has no `tools` line, so it can use every tool. Shown grey: often intended, but an agent that only reads is safer with its tools listed. |

## Links

The links graph on an item's page shows which items it mentions and which mention it. A short plain name such as `test` counts only when written as `/test` or `` `test` ``.

## Switching things off

- **Switch off** (your own skills in `~/.claude/skills` only) moves the skill's folder to `data/disabled-skills/`. Nothing is deleted. Claude Code stops seeing it from the next session.
- **Turn plugin off / on** changes only that plugin's value in `enabledPlugins` in `~/.claude/settings.json`. You see the diff first. If the file changed since then, nothing is written and you see the new diff.
- **Settings › Undo** puts back a switched-off skill, an earlier version of a workflow skill, or an earlier `settings.json`.
- Project skills are shown only, not switched off.
