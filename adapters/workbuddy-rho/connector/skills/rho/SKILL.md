---
name: rho
description: Open and work in Rho, the local workspace in the person's web browser (npm package @rho-workspace/rho) where they and WorkBuddy share an R/Python project with a live Notebook (local or SSH remote), files, interactive figures, tables, sticky notes, layered work graph and shared notes. Use when the person asks to start, open, upgrade or diagnose Rho; to open a local folder or ssh:// remote folder in Rho; to orient on prior work or check stale claims via the work graph; to inspect what is visually rendered on the Rho page via Visual Lens; to capture WebUI screenshots or replays; to run, reproduce or review an R or Python analysis in Rho so they can watch and steer it; to draw a figure in Rho whose points they can select; or when Rho reports an error. 触发：启动/打开/升级/诊断 Rho，用 Rho 打开本地文件夹或 SSH 远程目录，查看工作图谱/结论是否过期，查看页面视觉状态/截图回放，在 Rho 里做数据分析、画图、复现分析，让我看着分析过程，在图上选点，Rho 报错。
---

# Rho in WorkBuddy

Rho is a local service with a page in the person's web browser. A project is an ordinary folder
on this machine (or a local workspace bound to a remote `ssh://` server folder); Rho adds a page
where the person watches and steers the work: live R and Python sessions with every cell, plot
and variable, files with kept versions, tables, figures whose points they can select, floating
sticky notes, a layered work graph, shared notes (`project-notes.md`), and an Agent panel. There
is no Rho account and no Rho cloud server. This connector installed the `rho` command (`rho.cmd`
on Windows) with WorkBuddy's Node.

## Open a folder (or remote SSH folder) in Rho

```sh
rho open "<folder>"                         # local folder; current folder if omitted
rho open ssh://[user@]host[:port]/path      # zero-Node persistent SSH remote compute workspace
```

It starts Rho in the background when it is not running, makes the folder a Rho project where it
is (nothing is copied or moved), opens the folder's page in the person's browser, and prints the
address and what to tell the person. Do not check Node, look for state folders or read Rho's
files first. `rho open "<folder>" --no-browser` prints the address without opening a tab.

Then tell the person, in their words: **Rho is a page in their web browser**, not this chat; the
address; what they find there (the folder's files, figures and tables, a live R and Python
Notebook, notes, and an Agent panel); and that Rho keeps running until `rho --stop`.

## Work in the project: Rho's tools from your shell

In WorkBuddy, call Rho's tools and Skills with `rho tool` (plus cold zero-wakeup `rho graph digest`,
`rho visual`, `rho capture`, `rho paths`, and `rho skills`). `rho tool` runs Rho's own MCP server
(`rho_graph_read`, `rho_visual_read`, `rho_kernel_run`, `rho_index`, `rho_resolve`, `rho_call`,
`rho_read`, and SEP-2640 `skills/list` & `skills/get`) under one grant for the project, and works
immediately in this conversation:

```sh
rho graph digest "<folder>"                                   # cold <=350-token work-graph & open-notes digest
rho visual tree "<folder>"                                    # live/rendered WebUI visual tree (DOM/Shadow-DOM/iframe)
rho tool graph_read '{}' --as workbuddy --project "<folder>"  # work lines, stale claims and file lineage
rho tool visual_read '{"mode":"tree"}' --as workbuddy --project "<folder>"
rho tool call - --as workbuddy --project "<folder>" < input.json  # auto-resolves contractRef on 0.5.18+ (e.g. kernel.run, notes.append)
rho tool kernel_run - --as workbuddy --project "<folder>" < cell.json # direct Notebook cell when listed by rho tool list (>0.5.20)
rho tool skills --as workbuddy --project "<folder>"           # list canonical Rho & plugin Skills over MCP
rho tool index --as workbuddy --project "<folder>"            # discover operations and scopeHint (projectRoot/sources)
rho tool resolve '{"catalogRef":"…","selected":["kernel.run"]}' --as workbuddy --project "<folder>"
rho tool read '{"ref":"…","path":"…"}' --as workbuddy --project "<folder>"
rho tool list --as workbuddy                                  # each tool's input schema in the installed Rho
```

The input is the tool's JSON input; `-` reads it from standard input, which avoids shell quoting
(on Windows always use `-`). The reply is the tool's JSON reply; the exit code is 1 when it is an
error. `--project` can be left out when the shell is in the folder (or any attached `@<sourceId>`
source folder). Keep `--as workbuddy` the same in every call so the work stays under one grant.
In Rho 0.5.18+, `rho tool call` auto-resolves `contractRef` on first call (`{"operation":"kernel.run","input":{…}}`
or `{"operation":"notes.append","input":{…}}`), and `rho tool resolve` automatically drains all
pages in one call. [tools](references/tools.md) shows the round with real replies.

- **Do not add Rho to WorkBuddy's `mcp.json`.** WorkBuddy starts a server added there only after
  the person approves it in its connectors, and its tools appear only in a new conversation;
  `rho tool` needs neither. Do not read Rho's source or `.rho/` state files, and do not call its
  HTTP API yourself.
- **Orient before scanning.** On an existing project, run `rho graph digest "<folder>"` or
  `rho tool graph_read '{}' --as workbuddy` first to see prior work lines, open sticky notes
  (`epoch=N`), stale notes claims and file lineage.
- **Run R and Python as cells in the project's Notebook** (`kernel.run` via `rho tool call` or
  `rho tool kernel_run`), not with a separate `Rscript` or `python`, so the person sees each step,
  value and figure on the page and can select points in a figure ([analysis](references/analysis.md)).
- **Update shared notes cleanly.** Use `notes.append` (supports idempotent `changeId` and inline
  sticky-note `replies[]` honoring `expectedVersion`/`handoffEpoch`) rather than rewriting
  `project-notes.md` blindly.
- **Say where to look** when you report: the project's page in their browser, with its address
  (`rho open "<folder>" --no-browser` prints it). "The notebook" alone can read as some other
  notebook.

## Live version-matched docs (anti-drift, zero-daemon)

Rho updates faster than this WorkBuddy connector package. Rather than relying only on static
files bundled here, query the **installed `rho` binary** directly (<30 ms, never wakes a service
or kernel) whenever you need exact operation guidance or suspect newer capabilities exist:

```sh
rho skills list                                   # all Skills & references in the installed Rho
rho skills get rho                                # latest root guide for the installed Rho
rho skills get rho --reference <tools|analysis|install|connect|capture|needs|troubleshooting>
rho skills get <rho.work-graph|rho.visual-lens|rho.analysis-run|rho.capture|rho.studio-layout|rho.workspace|rho.person-files|rho.task-map|rho.screen-check>
```

Canonical operation Skills (`rho tool skills [ID] --as workbuddy` or `rho skills get <id>`):
- `rho.work-graph`: orient on work lines, stale claims and file lineage.
- `rho.visual-lens`: inspect the live browser tab or rendered WebUI visual tree and screenshots (`rho visual` / `rho tool visual_read`).
- `rho.analysis-run`: live Notebook R/Python session practice and checkpoints.
- `rho.capture`: `rho capture` Paint-Settled screenshots, storyboards, motion and replays ([capture](references/capture.md)).
- `rho.workspace`: discovery, schemas and request identity rules.
- `rho.studio-layout`: Studio split/tab views and cross-window companion panes.
- `rho.person-files`: project paths (`project.paths`), folder entries and files.
- `rho.task-map`: task-map progress tracking.
- `rho.screen-check`: multi-width layout checks.
Project Skills use the separate mutable `skills.*` namespace (`.claude/skills/`).

## Lifecycle, paths & self-updates

Use `rho upgrade --check` (fast, cached, offline-safe; and `rho upgrade --apply --restart` with
the person's agreement when a newer Rho release, stale running service or outdated Skill copy is
reported), `rho doctor [--repair] [--check-update]`, `rho paths [--project "<folder>"]` (and
`project.paths` via `rho tool call` to inspect working root, attached `@<sourceId>` source folders
and remote compute places), `rho remove [--missing]`, or `rho plugin --help` (`rho --help`).
Run `rho upgrade --check` first whenever a command, flag or tool appears missing or behaves
unexpectedly.

## When something fails

| What happened | What to do |
| --- | --- |
| `rho` is not found, or a command / `rho tool` verb is unknown | Run `rho upgrade --check` (or `rho --version`). If older than 0.5.20 or missing, ask the person to reconnect Rho in WorkBuddy's connectors or upgrade via `rho upgrade --apply --restart` / `npm install -g @rho-workspace/rho@latest` |
| R cells fail: no R | Rho runs R through `Rscript`. Tell the person R is needed for R cells; Python cells still run. If R is installed outside PATH, `rho --stop` and `rho open "<folder>" --rscript "<path to Rscript>"` |
| A Rho command refuses | Its message names the rule. Report it in those words; do not route around it |
| Anything else | `rho skills get rho --reference troubleshooting` or [troubleshooting](references/troubleshooting.md); start, stop and upgrade in [install](references/install.md) |

What Rho offers for a need (tables, figures, notes, packages): [needs](references/needs.md).

## Rules

- **Ask before ending anything someone else is using.** Normal `rho --stop` or restarting keeps
  local supervised R and Python sessions alive (`keepSessions`); passing `--stop-sessions`
  checkpoints idle sessions and stops them. Do not stop the person's Rho or remove/delete its
  folders without their word.
- **Connection files are credentials.** `connection.json` and `agent-*.json` in Rho's state
  folder: never print their contents, paste them into chat or copy them into the project.
- **Spend calls on the work, not on rediscovery.** Reuse verified `contractRef`s or direct tools.
  Read a large reply by the paths `rho_read` gives you; never assemble a path from memory.
- **Identity makes retries safe.** A write carries a `changeId`; the same `changeId` returns the
  original result and never runs twice. New work gets a new `changeId`. Honour `expectedVersion`
  and `handoffEpoch` on sticky-note replies.
- **Report the state reached, not the state intended.** Say which files exist, which cell is
  still running, which numbers you checked, and what you could not do.

Guide and reference: <https://yulab-smu.top/Rho/docs/>. Source: <https://github.com/YuLab-SMU/Rho>.
