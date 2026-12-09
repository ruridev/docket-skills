# Using docket-skills

For setup, see [Setup](setup.md).

## Signing in

The first time you open docket-skills, it asks you to create an account: a name and a password of 8 characters or more. There is one account and no email, because nothing is ever sent out and the account only guards this app on this PC. From then on every API call needs the signed-in session.

- Creating the account needs a setup code. While there is no account, the server prints a link with the code when it starts (`Create the account: http://127.0.0.1:4610/?setup=...`), and the code is also in `data/setup-code` (readable by your user only). Opening the link fills in the code; the code is removed once the account exists.
- The account is kept in `data/auth.json` (0600): a scrypt hash of the password and the secret that signs the session cookie. A session lasts 30 days and survives restarts.
- Browsers send `localhost` cookies to every port, so the cookie alone is not a session: signing in also gives the page an API token, kept in this browser's storage for this address only and sent with every API call.
- **Sign out** ends every session of this account, in every browser.
- Forgot the password? Run `node server/index.js --reset-password` in this folder. It removes only the account and prints a new setup code; your data stays.

## The list

The sidebar groups everything by where it comes from: `~/.claude`, your plugins, and each project you added.

- A group opens and closes when you press its name. An open group shows its top 10 (by the sort you chose) and a **Show more** button. While you search or filter by kind, every match is shown.
- Hooks are shown per event (`SessionStart`, `PreToolUse`…). Opening an event lists every hook on it, from `~/.claude`, plugins and projects, with its matcher and command. Hooks whose matcher fits run together, in parallel.
- Each hook also shows its runs in the chosen period, from your session history: how many, how many ended in an error, blocked the action or timed out, and how long one took on average. A run is matched to its hook by the hook's `statusMessage` if it has one, otherwise by its command.
- Skills of a plugin that is off are hidden; tick **Show plugins that are off** under **Filter** to see them. **Filter** also picks the kind of item and the sort order.
- With nothing picked, the list shows the **connection map** (see below), or, after you switch to **Tiles**, the **skill map**: one tile per skill, agent and command, sized by its calls in the chosen period and coloured by where it comes from. Unused ones are grey, and a dot marks a check that failed. Click a tile, or the map button next to **Filter** to come back.
- An item opens on one page: its calls, tokens and cost, calls by day, links and calls by project. Calls by model and the file text are folded; hover over a number for what it counts.
- Values that look like secrets are hidden: tokens and passwords in hook commands, MCP server `env` and header values, and the query string of MCP URLs.

What is read:

| From | Items |
| --- | --- |
| `~/.claude` | `skills/*/SKILL.md`, `agents/`, `commands/`, `CLAUDE.md`, hooks in `settings.json`, MCP servers in `~/.claude.json` |
| Plugins | the ones in `plugins/installed_plugins.json`: their skills, agents, commands, hooks and MCP servers, also when `.claude-plugin/plugin.json` names other folders or holds the hooks itself |
| Projects you add | `.claude/skills`, `.claude/agents`, `.claude/commands`, hooks in `.claude/settings.json` and `settings.local.json`, `.mcp.json`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.claude/CLAUDE.md` |
| OpenCode | `<name>/SKILL.md` in its own skills folder, `$XDG_CONFIG_HOME/opencode/skills` (by default `~/.config/opencode/skills`) |
| Hermes Agent | `skills/<name>/SKILL.md` and `skills/<category>/<name>/SKILL.md` in the Hermes home (the folder that holds its `runs` folder) |

A plugin's skills and commands are called as `plugin:name`, and the detail view shows that name.

OpenCode and Hermes skills from those folders are listed in an **OpenCode** and a **Hermes** group. Claude Code never loads them, so the connection map, the checks, startup context and workflows leave them out.

Two added projects can hold the same files, when one project's `.claude/skills` (or a skill in it) links to another project's. Those are listed once, under the project where the files are, with a note naming the other project. A link from `~/.claude` to a project's skill stays a separate item, since it makes the skill available everywhere.

## Connection map

The connection map shows what calls what, left to right: docs, commands, skills, agents and MCP servers, each in a column, with the hooks below in the order their events fire.

- A node's colour stripe is where it comes from (`~/.claude`, a plugin, a project); its height and the thin bar under it are its calls in the chosen period. Unused ones are dashed, and a dot marks a check that failed. Docs are shown with the files they `@import` under them; an import whose file is missing is struck through in red.
- **Solid lines** are calls seen in your session history, as wide as their count. A call made with no prompt typed since the call before was made by the skill or command holding that stretch: the last one called, not counting agents. A call made after you typed a prompt has no line in.
- An agent's or skill's line to an MCP server counts the MCP tools it used: inside a subagent they go to the agent, otherwise to the call holding the stretch.
- **Dashed lines** are names a file mentions that were never seen called in the period. They show for the node you point at or pick; press **Mentioned only** in the legend to show them all.
- **Moving green lines** and a pulsing ring are what sessions are running right now (see [Running now](#running-now)).
- Hover over a node to bring forward it and what it is connected to; hover over a line to see its count. Click a node for its details in the side panel, or a hook event for its hooks.
- **Scope** picks one group (`~/.claude`, plugins, a project); **Checks only** brings forward the items with a check; **Hide unused** (on at first) leaves out what was not called in the period. The search box and the kind filter apply too.

## Usage numbers

docket-skills reads your session history in `~/.claude/projects/` and counts:

- **Calls**: each time a skill runs through the Skill tool, each slash command, and each task handed to an agent (the Agent tool). When a slash command loads a skill, that is one call. A call is matched to the exact skill folder Claude Code loaded, so two skills with the same name in different places are counted apart. Symlinks are followed, so a call through a folder that links to a skill (for example a `--plugin-dir` folder another tool builds around a project's `.claude/skills`) counts for that skill.
- **You or automated**: a session started with `claude -p` or the Agent SDK counts as automated; any other session (the terminal, the desktop app, an IDE) counts as yours.
- **Tokens**: the usage of every response after a call, up to the next prompt you type in that session. If another skill is called before that, it takes the tokens from then on (there is no record of when a skill hands back, so what comes after stays with it). An agent called in between does not. Tokens a subagent used go to the call that held the stretch when the subagent was started (a skill that hands out reviews pays for them). A subagent whose file does not say which call started it (older versions) is left out.
- **Cost**: tokens times the prices in **Settings › Prices**. A model with no price adds no dollars; the number is marked as partial.
- **All time (Claude Code's count)**: Claude Code's own count of skill uses, from `~/.claude.json`. It is not limited to the period you chose.
- Built-in commands such as `/clear` or `/model` are not counted, because they are not part of your setup.

The history is read once in full, then only what was added since, at most every 20 seconds while the page asks. Only daily totals are kept, in `data/usage/`: never prompts, skill arguments or replies.

## OpenCode and Hermes runs

Apps that run skills with OpenCode or Hermes Agent keep one `.jsonl` record per run in the agent's own folder, in a folder per app:

| Agent | Records |
| --- | --- |
| OpenCode | `~/.local/share/opencode/runs/<app>/*.jsonl` |
| Hermes | `<Hermes home>/runs/<app>/*.jsonl`. The Hermes home is `HERMES_HOME`, else `%LOCALAPPDATA%\hermes` on Windows, else `~/.hermes`, as Hermes itself finds it |

docket-skills reads every record there, whatever app wrote it, and counts:

- **Calls**: one for each skill a run used. The first line of a record names them (`{"type":"docket-run","app":…,"agent":…,"skills":[…],"model":…,"startedAt":…}`). A record without that line counts the skills its events show: OpenCode's `skill` tool, or a skill's text loaded into the run, and Hermes' `skill_view` tool, or a prompt that starts with `/name`.
- **Which skill**: each agent loads its own skill of that name first (OpenCode's skills folder, Hermes' skills), then yours in `~/.claude/skills`, a project's and a plugin's (an app may copy a plugin's skill for the run, so its own name matches too).
- Runs are started by apps, so they count as automated. Their app's name shows where projects do, and the run's tokens go to its first skill.
- An item's **Calls** tooltip gives the calls per agent, and its runs table has an **Agent** column.

**Settings › Agent folders** changes either runs folder and the OpenCode skills folder, for an agent installed somewhere else. A record that is deleted no longer counts. Only a short summary of each record is kept in `data/usage/` (skills, model, times, tokens), never its prompt or replies.

## Agent tools

Under each group that has agents, **Overview › Agent tools** lists them side by side: the model each one uses (`inherit` when it has none), the tools it may use, the tools it may not (`disallowedTools`), and its calls in the chosen period. An agent's own page shows the same.

## Startup context

Under each group (`~/.claude` and every project), **Overview › Startup context** shows what Claude Code reads before your first prompt, and about how many tokens it takes:

- The `CLAUDE.md` files: yours in `~/.claude`, and for a project its `CLAUDE.md`, `CLAUDE.local.md` and `.claude/CLAUDE.md`, and those of every folder above it. Each comes with the files it `@imports` (5 levels deep at most, each file once), shown under it.
- The list of skills and commands, and the list of agents: a name and a description each. Plugins count only when they are on.
- How many MCP servers there are. Their tool definitions are only known once a server answers, so they have no number.

The numbers are estimates from the text length (about 4 Latin characters, or 1 Chinese, Japanese or Korean character, per token) and can be 30% off. Next to them, **First request, measured** is the median of the input tokens of the first request in the last 20 sessions opened in that folder (or in any folder, for `~/.claude`), from your session history. It also holds Claude Code's own system prompt and tools, and your first prompt, so it is always larger.

## Running now

**Running** (in the header) shows the sessions that are using a skill right now, refreshed every 3 seconds while it is open; the number on the tab is refreshed every 10 seconds. docket-skills never starts Claude: run skills in Claude Code as usual, and they show up here.

- A session is shown when it called a skill since its last prompt and its session file was written in the last 30 minutes. Written in the last 2 minutes: **Running**; otherwise **Idle** (for example waiting for your answer).
- Each session is a line. The bar on its left is its state: green while it is working (something written in the last 2 minutes), yellow while it waits, grey once its workflow finished. Then the folder and git branch, the skills called since the last prompt (including ones a skill read to follow) in order, with the one in use marked, and how long ago it started. Hover for whether you or `claude -p` started it; press a skill to see its details in the side panel.
- A workflow skill also shows its steps as dots after the skills (see [Runs](#runs)).
- The list on the left shows how many sessions are in each skill, as a bar.

## Workflow candidates

**Workflow candidates** (in the header) lists skills you called in the same order, within one session, in 3 sessions or more in the chosen period. Each candidate is drawn as a route: one stop per skill, the line as thick as the number of sessions, solid when you went on by hand and dashed when a skill went on by itself. A bar beside it splits the sessions into by hand, mixed and automatic. Runs are 2 to 4 calls long; a call repeated right away counts once, and a run inside a longer one that appears just as often is left out.

- **To automate**: before most steps, you typed a prompt to call the next skill. These are the ones worth making into a single skill.
- **Already automatic**: most of the time there was no prompt in between, so the earlier skill called the next one. It probably works as a workflow already. On a candidate's page, an arrow is dotted when an earlier step's text mentions the next skill.
- Each candidate comes with a SKILL.md draft (folded on its page) that runs the steps in order. It is made from a template, is never saved, and can be copied.
- A candidate whose skills are already the skill and agent steps of a workflow you made, in the same order, is marked with a check (**made**), with a button to open that workflow.

To know who chained what, docket-skills also keeps the order of calls per session: the skill, the time, and whether a prompt was typed before it. Nothing you typed is kept.

## Workflows

**Workflows** (in the header) makes skills that run other skills in order. Start from scratch, or press **Make a workflow of this order** on a workflow candidate.

A workflow is a list of steps:

| Step | What Claude is told to do |
| --- | --- |
| Run a skill | Run that skill with the Skill tool, with your extra instructions if any, and hand on what you said it must produce. |
| Hand to an agent | Hand the task to that agent with the Agent tool; the same. |
| Check (gate) | Go on only on PASS. On FAIL, stop and say what failed; on BLOCKED, stop and say what is missing. |
| Repeat | Repeat the steps inside, at most N times (1 to 10), until a check is PASS. FAIL starts the next round; BLOCKED stops at once, since another round would not help. After N rounds, stop and ask you. Repeats can't be nested. |

Every check ends in **PASS**, **FAIL** or **BLOCKED** (it could not be run, or something it needs is missing). A check is one of:

- a command: PASS when it exits with 0, FAIL on any other exit code, BLOCKED when it cannot be run;
- a question for you: PASS when you approve;
- a judge skill or agent, whose answer ends with a line `PASS`, `FAIL` or `BLOCKED`. Judging is left to a skill or agent of its own, so the same judge can be reused and shows up in the list and the usage numbers.

For a skill or agent step you can say what it must produce (for example "PR URL and commit SHA"). Every workflow also tells Claude to:

- check that what earlier steps had to produce is there before a check; if it is missing, the check is BLOCKED;
- run a check again when anything changed after it passed (new commits, edited files);
- end with a report of what each step produced and every verdict, with what it was checked on (for example the commit SHA).

Saving writes `SKILL.md` to `~/.claude/skills/<name>/` or to `.claude/skills/<name>/` in a project you added, after you see the diff. The file holds the steps as plain instructions, so it works in Claude Code without docket-skills, and the same steps as JSON in a comment at the end, so docket-skills can open it again. docket-skills edits only skills it made (with that comment); it never replaces a skill you wrote yourself. When it changes one, the old file is kept in `data/snapshots/` first, and if the file changed since the diff was shown, nothing is written.

### Measure

With nothing open, **Workflows** lists every workflow on a line: its steps as shapes (a dot for a skill, a square for an agent, a diamond for a check, a ring for a repeat), a bar of how its runs ended, and how many there were. A saved workflow opens on one page: its steps as a pipeline (a repeat is a box around its steps), the numbers below, and its recent runs. **Edit** opens the editor. The page shows, for the period chosen at the top:

- how many runs there were, and how they ended (PASS, FAIL, BLOCKED, stopped, no answer, still running);
- the PASS rate of finished runs, the median time from start to the last progress line, and the average round a repeat step reached;
- the steps where runs end in FAIL or BLOCKED, as a number in the corner of the step (red for FAIL, yellow for BLOCKED);
- folded, before and after it was made: sessions where you still called its skills one after another by hand (a prompt before each step), next to runs of the workflow, per week, over a window of the period's length on each side of the day it was first saved.

The day a workflow was first saved is kept in its `SKILL.md` (and stays the same when you save it again). For one saved before this was kept, the file's creation time is used. Tokens and cost per run are not measured.

### Runs

Run a workflow in Claude Code as usual (`/<name>`, in the terminal, the desktop app, or `claude -p`). docket-skills follows it from the session history, every 3 seconds while **Workflows** is open:

- skill and agent steps, and the round of a repeat, from the skills and agents Claude actually calls (a call goes to the next step that uses it; calling the first step of a repeat again starts its next round);
- checks and the end, from short progress lines the workflow tells Claude to write (`[docket-verdict 2.2 FAIL]`, `[docket-done PASS]`, and `[docket-step 3]` when a step starts).

A progress line counts only on a line of its own, so mentioning one in a sentence does nothing. Claude does not always write a progress line when it goes straight from one tool call to the next, so a step before the current one counts as passed through, and a run that ended in PASS went through every step.

Each call of a workflow is one run, so several sessions running the same workflow show up as separate runs. Each run is a line of dots, one per step: empty for not yet, blinking for in progress, green for passed through or PASS, red for FAIL, yellow for BLOCKED. Hover over a dot for the step and the round of a repeat, and over the time for the folder, git branch and whether you or `claude -p` started it. A run is:

| State | When |
| --- | --- |
| Running | It has started and not finished. |
| Waiting for you | It is at a question for you that has no answer yet. |
| Finished | It wrote its last line, or the same session called a workflow again. |
| No answer | Nothing was written to its session for 15 minutes: it was stopped or closed. |

Only the progress lines are kept, with the folder name, branch and session file of each session that ran a workflow; nothing else Claude wrote. A workflow saved before progress lines existed needs to be saved again to write them.

### Workflows written by hand

A skill you wrote whose `SKILL.md` calls two or more other skills or agents is listed under **Written by hand** in **Workflows**. A call is a Markdown link to the other skill's file (`[review](../review/SKILL.md)`, `agents/reviewer.md`) or a slash command (`/review`); a name in a sentence is not one. Skills made with the editor are listed under **Made here**.

A skill that has run 10 times or more, but in fewer than 5% of those runs called any of the skills or agents its text names, only mentions them ("not for this, see …", a script in another skill's folder) and is not listed as a workflow.

These are not edited here, and they write no progress lines, so their page has runs and numbers only:

- A run is a call of the skill and the skills and agents called after it with no prompt typed in between. It ends when you type a prompt that calls a skill, or after 15 minutes with nothing written. A skill it calls that is a workflow itself does not end it.
- Steps are the skills and agents its text calls, in the order its runs called them; ones never called keep the order of the text and are marked **mentioned only**.
- A skill often follows another by reading its `SKILL.md` (the Read tool, or `cat`, `sed`, `head`, `tail`) instead of calling it. Inside a call, before you type again, that counts as calling it. It is kept in the order of calls only, so the usage numbers in the list stay the same. A read after you type is taken as editing or reviewing that skill and left out.
- The page shows how many runs called each step (in the corner of the step), the number of runs, how many of them called at least one step (a skill that only mentions its steps in passing shows a low share), and the median time from the start to the last call. There are no verdicts and no before and after.
- A skill whose calls are all in a table is marked as picking one of them.
- **Make a workflow of this order** opens the editor with the steps its runs called, to save as a new skill; the skill you wrote stays as it is.

A workflow candidate chained inside such a skill is marked **made**, with a button to open it.

## Checks

| Check | Means |
| --- | --- |
| broken | A `@path` in `CLAUDE.md` or `AGENTS.md` points to a file that doesn't exist. Code blocks and `` `code` `` are skipped. |
| same name | A skill or command has the same name in `~/.claude` and a project (or two projects), in different folders. The detail says whether their contents are the same. |
| link | The item is reached through a symlink inside `~/.claude`, the project or the plugin; the detail shows the folder it really is in. Two items with the same name that link to the same folder are one skill, shared, and not a clash. |
| no header | A `SKILL.md` has no `---` header with a name and a description. |
| name differs | The name in a skill's header differs from its folder name. |
| similar description | Two skills (that are on) have nearly the same description. Claude Code picks a skill by its description, so it can be unclear which one it uses. Compared locally, by shared words (and pairs of characters in Japanese, Chinese and Korean text). |
| same content | `CLAUDE.md` and `AGENTS.md` in one folder share half or more of their lines (those of 8 characters or more). Claude Code reads only `CLAUDE.md`, so the usual way is to keep the shared part in `AGENTS.md` and load it from `CLAUDE.md` with `@AGENTS.md`; a pair where one imports the other is not flagged. |
| unused | A skill had no calls in the chosen period. |
| no script | A hook's command runs a file by its full path (also through `~`, `$HOME`, `${CLAUDE_PLUGIN_ROOT}` or `${CLAUDE_PROJECT_DIR}`), and the file doesn't exist. |
| not executable | A hook's command is the path of a file that is not executable. Through `sh`, `node` and the like it need not be. |
| failing | A hook ended in an error or timed out in the chosen period. |
| every tool | An agent has no `tools` line, so it can use every tool (editing, Bash, MCP…). Shown grey: it is often meant, but an agent that only reads is safer with its tools listed. |

## Links

The links graph on an item's page shows which items a skill, agent, command or instruction file mentions, and which mention it. A name with `-` or `:` counts wherever it appears as a word; a short plain name such as `test` counts only when written as `/test` or `` `test` ``, so ordinary words don't link everything. `CLAUDE.md` and `AGENTS.md` also link to the files they `@import`.

## Switching things off

- **Switch off** (your own skills only) moves the skill's folder from `~/.claude/skills` to `data/disabled-skills/`. Nothing is deleted. A symlinked skill is moved as the link. Claude Code no longer sees it from the next session.
- **Turn plugin off / on** changes that plugin's value in `enabledPlugins` in `~/.claude/settings.json`. You see the diff first. Only that one value is edited, so the rest of the file stays exactly as written. Right before writing, the file is read again: if it changed since the diff was made (Claude Code writes this file too), nothing is written and you see the new diff. The file is copied to `data/snapshots/` first.
- **Settings › Undo** puts a skill back (unless something with its name is in its old place now), puts an earlier version of a workflow skill back where it was (to `~/.claude` or a project still added), and puts a snapshot of `settings.json` back. Putting a file back keeps the current one as a snapshot too.
- Project skills are shown only. Moving one would show as a deletion in that project's git repository.
