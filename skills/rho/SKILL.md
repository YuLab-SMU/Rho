---
name: rho
description: Install, start, connect to and work in Rho, the local workspace (npm package @rho-workspace/rho) where a person and an Agent share R/Python projects, a live Notebook, files, figures, layered work graph and notes in one browser window. Use when the user asks to install, start, open, restart, upgrade, diagnose or stop Rho; to connect Claude Code, Codex, OpenCode or Harness to a Rho project; to orient on project history or check claim staleness via the work graph; to inspect what is visually rendered on the Rho page via Agent Visual Lens; to capture WebUI screenshots, storyboards, motion videos or conversation replays; to run, reproduce or review an analysis in Rho so they can watch and follow it; when tools named rho_index, rho_resolve, rho_call, rho_read, rho_graph_read, rho_visual_read or rho_kernel_run are available; or when Rho reports an error. 触发：安装/启动/打开/停止/升级/诊断 Rho，把 Agent 接到 Rho 项目，查看工作图谱/结论时效性，查看页面视觉信息/界面状态，截图/录屏/回放 Rho 界面，在 Rho 里做分析、复现文献、让人看着分析过程，Rho 报错。
---

# Rho

Rho is a local service with a browser interface. It runs on this machine, in folders the
person chooses, and drives the Agent client they already have (Claude Code or Codex). There
is no Rho server and no account. A project is an ordinary folder; Rho adds a place where the
person watches and steers the work: live R and Python sessions with every cell, plot and
variable, files with kept versions, shared notes, and a layout of views.

You keep your own tools and permissions. Rho adds project-scoped MCP tools (`rho_graph_read` for zero-round-trip orientation on work lines, stale claims and provenance; `rho_visual_read` for read-only live/headless WebUI visual trees and multimodal screenshots; `rho_kernel_run` for direct R/Python Notebook cell execution with compact inline output; plus `rho_index`, `rho_resolve`, `rho_call`, `rho_read`) and SEP-2640 `skills/list` & `skills/get` over canonical operation Skills. It grants nothing beyond that project and adds no approval of its own.

## The person asks you to start or open Rho

When `rho --version` answers, one command does it, in the folder they mean or naming it:

```sh
rho open                      # or: rho open "<folder>" | rho open ssh://[user@]host[:port]/path   (rho.cmd on Windows)
```

It starts Rho in the background when it is not running, makes the folder a Rho project where
it is (nothing is copied or moved), opens the folder's page in the person's browser, and prints
the address, what to tell the person and how you work in it. Do not check Node, look for state
folders or read Rho's files first: those checks are for installing and for failures. Codex adds
`--agent-backend codex-acp`, so Rho's Agent panel uses Codex too.

Then tell the person, in their words, what it printed: **Rho is a page in their web browser**,
not this chat or a terminal; the address; what they find there (the folder's files, figures and
tables, a live R and Python Notebook, notes, and an Agent panel where they can ask an Agent to
work while they watch); and that Rho keeps running until `rho --stop`.

Without `rho`, or when `rho open` is unknown (versions up to 0.5.7), see
[install](references/install.md). When it fails, it says why: report that.

## The person asks you to work in the project

- **Rho's tools are loaded** (`rho_graph_read`, `rho_index`, or `mcp__rho-<folder>__rho_index`): start with `rho_graph_read {}` on an existing project to orient on project paths (`paths.root`, attached `@<sourceId>` `sources`), work lines, stale notes claims and file lineage before scanning directories, then use `rho_index` (whose `scopeHint` also carries `projectRoot`, `projectKind` and `sources`) / `rho_resolve` / `rho_call` / `rho_read`. Call `project.paths` (or cold `rho paths --project [FOLDER]`) whenever unsure which local folders or remote compute places belong to the project, and write generated outputs inside `projectRoot` using project-relative paths.
- **They are not loaded in this session**, as in clients that load MCP servers only when a session
  starts: call the same tools and Skills from your shell, now, with `rho tool index|resolve|call|read|graph_read|visual_read|kernel_run|skills`
  `--as NAME` (`rho tool --help`; `rho tool list --as NAME` gives their inputs), read version-matched local Skills and reference pages without waking a service via `rho skills list` / `rho skills get <id> [--reference <topic>]`, inspect the work graph or coordination status cold with `rho graph digest|read|coordination [PROJECT_FOLDER]` (never wakes a service or kernel), or inspect the live/rendered WebUI with `rho visual tree|shot|live|doctor [PROJECT_FOLDER]`. Do not read Rho's source or call its HTTP API yourself. `rho connect` adds the tools to your client for later sessions.
- **Inspect live or rendered WebUI visuals (Agent Visual Lens)**: call `rho_visual_read({ mode: "tree" })` (sub-20ms synced DOM/Shadow-DOM/iframe tree when the person's tab is open) or `rho_visual_read({})` (structured tree + multimodal WebP image), or `rho visual tree|shot|live` from shell (canonical Skill `rho.visual-lens`).
- **Capture archival WebUI screens, storyboards, motion or replays**: run `rho capture doctor` then `rho capture shot|script|motion|replay` ([capture](references/capture.md), canonical Skill `rho.capture`).
- Run R and Python as cells in the project's Notebook (`kernel.run`), not with a separate
  `Rscript` or `python`, so the person sees each step, value and figure on the page and can
  select points in a figure ([analysis](references/analysis.md)).
- **Workspaces & Sticky Notes (keep your Agent identity!)**:
  - When asked to create or arrange a named Studio workspace (e.g. opening scripts, tables, figures, and a Notebook together), ALWAYS use `composition.apply` directly through your own Rho MCP / `rho tool` identity with `expectedVersion: 0`, `meta: { title, purpose }`, `document.open` (for scripts/notes), and `resource.capture({ path, infer: true })` (for CSV/TSV tables and PNG/PDF figures) — read `rho.studio-layout` for the exact recipe. Never click browser UI buttons to create a workspace on the user's behalf.
  - When handling a sticky note, first read it (`annotation.read`), claim it with `annotation.update` (`claim: { label: "<your name>", ttlMs: 300000 }`) so the user sees you are actively investigating that specific note, keep `task.map.declare` updated for multi-step work, and finish with `annotation.reply` (passing `intent` and concrete findings/evidence; pass `resolve: true` only if the user asked to resolve it).
- Once connected, read the immutable operation Skill matching the work (via `rho_resolve`, `skills/list` & `skills/get`, `skill.list` / `skill.read`, or `rho tool skills [ID] --as NAME`):
  - `rho.work-graph`: orient on work lines, multi-session history, stale claims and file provenance (`rho_graph_read` / `graph.read` / `rho graph`).
  - `rho.visual-lens`: inspect the live browser tab or deep-linked WebUI visual tree and multimodal screenshots (`rho_visual_read` / `visual.read` / `rho visual`).
  - `rho.workspace`: application-wide discovery, schemas and request identity rules.
  - `rho.analysis-run`: live Notebook R/Python session practice and checkpoints.
  - `rho.studio-layout`: `composition.*` and `view.close` layout rules.
  - `rho.clear-writing`: writing/tightening `project-notes.md` entries, summaries, and scientific drafts without AI filler while locking numbers, paths, and causal boundaries.
  - `rho.capture`: Paint-Settled screenshots, storyboards, CDP motion and read-only replays (`rho capture`).
  - `rho.person-files`: inspecting project paths (`project.paths`), listing folders (`project.entries`) and opening files from the person's project folder.
  - `rho.task-map`: declaring and updating task-map progress.
  - `rho.screen-check`: multi-width browser layout checks (`rho-screen-check`).
  Project Skills remain a separate mutable `skills.*` namespace for `.claude/skills/`.
- When you report, say where to look: the project's page in their browser, with its address
  (`rho open --no-browser` prints it; without the flag it also opens the page). "The notebook"
  alone can read as some other notebook.

## Multi-Agent Coordination & Safe Concurrent File Writes

When multiple Agents (or a person and an Agent) edit the same project folder, coordinate writes and handoffs through Rho's built-in coordination ledger and conditional file writes instead of racing on disk or writing ad-hoc per-project lock/publish scripts:

1. **Check active contention and blocked handoffs cold** before editing shared files or taking over a colleague's blocked handoff:
   ```sh
   rho graph coordination [PROJECT_FOLDER] [--json] [--limit 50]
   ```
   This cold-reads `.rho/coordination/events.jsonl` and live disk SHA-256 digests without starting any daemon or runtime, returning contested/recently written files with their current `--expect-digest`, recent write conflicts, blocked or unresolved handoffs awaiting takeover, and the recommended visual lens (`swimlane` | `lineage` | `hotspot`).
2. **Read the current digest before writing conditionally**:
   ```sh
   rho file stat <path> --json
   rho file write <path> --expect-digest <sha256|none> --mode replace|append --change-id <unique-id>
   ```
   Pass `--expect-digest none` when creating a new file or the exact 64-character SHA-256 digest returned by `rho file stat` / `rho graph coordination` when updating an existing file. Use a fresh `--change-id` for each distinct write (reusing the same `changeId` safely recovers a lost reply without writing twice).
3. **Handle version conflicts cleanly (exit code `3`)**:
   If `rho file write` exits with code `3`, another writer modified the file (or an editor holds an unsaved buffer). Re-read the latest file on disk, merge your changes with the latest version, and retry with a new `--change-id` and the returned `actualDigest` (for `unsaved_buffer`, coordinate via `document.edit` instead of overwriting disk). Never blindly overwrite a conflict with `--expect-digest any`.
4. **Do not build ad-hoc lock or publish scripts**:
   Always use Rho's built-in `rho file write` (which enforces project path confinement, per-file locking, unsaved-buffer protection, idempotent retries, and coordination receipts) rather than custom `.lock` files or shell wrappers.

## Keep Rho up to date

Rho evolves rapidly — new commands, MCP operations, bugfixes and Skill improvements ship often. Maintain active version awareness instead of working around old bugs:

- **Check proactively** with `rho upgrade --check` (fast, cached, offline-safe, changes nothing) whenever:
  1. A command, flag or MCP tool seems missing (`rho paths --project`, `rho graph`, `rho capture`, `project.paths`, `rho_graph_read`) or behaves unexpectedly — check for a newer release before debugging workarounds.
  2. `rho` prints a stale-build warning, `rho_index` returns `scopeHint.staleBuild: true` or `scopeHint.updateAvailable`, or `rho doctor` warns on `service-build`, `agent-skills` or `rho-update`.
  3. You open Rho after a while or the person mentions a recent Rho fix or capability.
- **Upgrade cleanly in full** (a package install alone leaves running services and copied Agent Skills stale):
  1. Run `rho upgrade --check` to see installed vs latest version, install mode (`global-npm`, `local-prefix` or `source-checkout`), stale running services and stale Agent-local Skill copies.
  2. With the person's agreement before restarting any running Rho service they may be using, run `rho upgrade --apply --restart` (for npm installs: installs `@rho-workspace/rho@latest`, automatically refreshes installed Agent-local Rho Skills via `rho doctor --refresh-skills`, and reloads stale services with `rho restart --if-stale` while preserving projects, notes, default Agent tokens and local supervised R/Python sessions). For a `source-checkout`, follow the exact command `rho upgrade --check` prints (`git pull && npm run build && rho doctor --refresh-skills && rho restart --if-stale`).
  3. Verify with `rho --version` and `rho --status` (`staleBuild: false`, `answers: 200`), and remind the person to reload their open Rho browser tab.
- **Keep boundaries intact**: never run `sudo` silently on `EACCES` (see [install](references/install.md#install)), never restart someone else's active Rho without asking, and never let an offline update check block the person's scientific work.

## Find out where things stand

Before installing, or when `rho open` is unavailable or fails.

| Question | How to check | Next |
| --- | --- | --- |
| Is Node in range? | `node -v` | Use Node 22.22.3+ on 22.x, 24.15.0+ on 24.x, or 26.x. Upgrade other versions first. |
| Is Rho installed, which version? | `rho --version`, `rho upgrade --check`, or `npm ls -g @rho-workspace/rho` (`npm ls --prefix <folder> @rho-workspace/rho` for an install into a folder). Versions before `--version` exit 2 on it; `rho --help` lists what this install accepts | Not installed: [install](references/install.md); outdated or stale: [upgrade](references/install.md#upgrade) |
| Is a service already running? | `rho --status [--state-dir <state>]` prints one JSON line: whether Rho runs for the platform state folder (`rho paths` shows active config/state/log/projects paths; `rho paths --project [FOLDER]` shows a project's canonical working root, attached sources and configured remote places cold), its `url`, whether it `answers` (`200`), how it last ended, and the `others` running on this machine. Run `rho doctor [--json]` (and `rho doctor --repair`) to diagnose stale locks, stale installed Agent skills, or missing-folder projects (`rho remove`). Legacy installs used `~/Rho/state` or `~/.rho-service`. | Running: use that address. Not running: [start](references/install.md#start) |
| Are you connected to a project? | You can call `rho_index` (it may be listed as `mcp__rho-<folder>__rho_index`) | Not connected: [connect](references/connect.md) |
| Were you started from Rho's Agent panel? | Your instructions say "This session was started in Rho as session …" | Yes: you are connected; follow those instructions |

The installed version decides several commands. This skill marks what appeared after the
published 0.5.3. When it and `rho --help` disagree, `rho --help` wins.

## Routes

1. Install, start, stop or upgrade: [references/install.md](references/install.md)
2. Connect an Agent to a project: [references/connect.md](references/connect.md)
3. Call Rho's tools without guessing: [references/tools.md](references/tools.md)
4. Run an analysis the person can follow: [references/analysis.md](references/analysis.md)
5. Choose what Rho offers for a need: [references/needs.md](references/needs.md)
6. Something failed: [references/troubleshooting.md](references/troubleshooting.md)
7. Check how a page lays out in a real browser: [references/screen-check.md](references/screen-check.md)
8. Capture verified screenshots, storyboards, motion videos or conversation replays: [references/capture.md](references/capture.md)

Read only the reference the task needs.

## Create a plugin from a request

When a person asks for a project-specific panel or tool, use the independent
plugin path before changing Rho itself:

```sh
rho plugin create my-plugin --id lab.my-plugin
rho plugin check ./my-plugin
rho plugin dev ./my-plugin
```

Read `extension.list`, `extension.describe` and the package Skill before calling
an installed plugin. A generated package includes a read-only task and Agent
status example. Replace its declared owner methods with the capabilities the
request actually needs, keep the project scope supplied by Rho, and show loading,
empty and error states in the view. `rho plugin check` runs the host and every
declared operation with sample input. Run it after each edit. Its result proves
host control flow, while a real project and browser run prove data, authorization
and presentation.

`rho plugin dev` keeps the last working package snapshot when a source check or
install fails. After a successful update, refresh the Plugins page and reopen the
view to load the new digest. Plugin installation and management remain local
person actions. An Agent can discover and call an installed package only through
its granted `extension.*` methods.

To place a runtime HTML view in Studio, read the current workspace with
`composition.read`, then apply a conditional layout change containing a view like:

```json
{
  "id": "extension-lab.my-plugin-main",
  "kind": "view",
  "component": "rho.extension.html",
  "version": "1",
  "props": {
    "title": "Task panel",
    "pluginId": "lab.my-plugin",
    "expectedDigest": "digest returned by extension.describe",
    "entryId": "main"
  },
  "bindings": {}
}
```

Keep the plugin id, entry id and digest in the composition. If the package is
updated, disabled or removed, Studio keeps this reference and shows the recovery
reason; read `extension.describe` and explicitly reopen it at the new digest.

## Rules that hold in every version

- **Ask before ending anything someone else is using.** A normal `rho --stop` or restart keeps local supervised R and Python sessions alive (`keepSessions`); passing `--stop-sessions` (or `rho uninstall`) checkpoints idle sessions and stops them, and values not captured in checkpoints or scripts are lost. Do not stop or restart a person's Rho, stop a session, or remove a project/state folder (`rho remove`) without their word. Stop only a service you started yourself.
- **Connection files are credentials.** `connection.json`, the `agent-*.json` files a grant
  makes, and `--pair` links: name their paths, never print their contents, paste them into
  chat or commit them.
- **One service per state folder, and the state folder outside the projects folder.** A
  second start on the same state is refused. After 0.5.3 the refusal names the running address;
  on 0.5.3 and earlier, read `url` from `<state>/connection.json`. Use that address.
- **Spend calls on the work, not on rediscovery.** Index and resolve an operation once per
  session and reuse its `contractRef`. Read a large reply by the paths `rho_read` gives you.
  Never assemble a path from memory ([tools](references/tools.md)).
- **Identity makes retries safe.** A write carries a `changeId`. The same `changeId` returns
  the original result and never runs twice, so use it to recover a lost reply. New work gets a
  new `changeId`.
- **Nothing wakes you later.** No monitor, timer or event resumes your turn. A cell still
  running when you stop is running for nobody, and ending your reply does not finish the work.
- **A refusal names its rule.** Report it in those words. Do not route around it with another
  tool or a wider grant.
- **Report the state reached, not the state intended.** Say which files exist on disk, which
  cell is still running, which numbers you checked, and what you could not do.

## More

- Setting Rho up from nothing: <https://yulab-smu.top/Rho/doc/setup.md>
- This skill's published copy, to update it: <https://yulab-smu.top/Rho/skills/rho/SKILL.md>,
  with its references beside it
- Guide and reference: <https://yulab-smu.top/Rho/docs/>
- Live demo of the interface: <https://yulab-smu.top/Rho/>
- Source: <https://github.com/YuLab-SMU/Rho>
