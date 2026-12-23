# Rho

Rho is a shared work-state layer for long-running human-Agent work. It connects
the goal, progress, resources, actions, results and open questions of a task so
that a person or an Agent can enter, understand, change and continue the same
work.

The first release brings natural-language interaction, code/data/graphics and
arranged views within one browser window into one workflow. It is distributed
through npm and runs as a local service with a WebUI. People and Agents can join
the same project state, inspect the same resources, make changes and leave
explicit context for whoever continues the work.

## Quick start (5 steps, no Agent required)

You do not need Claude Code, Codex, or any AI Agent to start using Rho on your own project folder.

1. **Check Node.js** (22.22.3+ on 22.x, 24.15.0+ on 24.x, or 26.x): `node -v`
2. **Install Rho**:
   - macOS / Linux: `npm install -g @rho-workspace/rho`
   - Windows PowerShell: `npm.cmd install -g @rho-workspace/rho`
   - From 0.5.36, npm selects one Core for your Node platform and architecture
     (macOS arm64, Linux arm64 or x64, Windows x64). If your npm settings omit
     optional dependencies, add `--include=optional` to the install command.
3. **Open a project folder** (or run `rho` with no arguments to try the bundled `City bike-share demand` example):
   - macOS / Linux: `rho open /path/to/your/project`
   - Windows PowerShell: `rho.cmd open C:\path\to\your\project`
4. **Optional — enable live R Notebook cells** (skip if you only inspect files or use Python):
   - `Rscript -e "if (!requireNamespace('jsonlite', quietly = TRUE)) install.packages('jsonlite', repos = 'https://cloud.r-project.org')"`
5. **Work in the browser page that opens** — edit R/Python scripts, inspect CSV tables, plots, and PDFs, compare table changes, and record findings in `project-notes.md`. Connect an external Agent later whenever you want (`rho --grant`).

## Upgrading an existing Notebook

Rho 0.5.34 and later use SQLite for project records. **Opening a local project for
the first time upgrades it automatically.** Before switching, finish your
work, stop the earlier service and back up the whole project (including
`.rho`) and its matching service state. Pause cloud sync. Keep the project
on a confirmed local volume and attach network data with `project.source.add`.
Use a supported Node build with SQLite 3.51.3 or later, or the fixed
3.50.7 or 3.44.6 branch.

Use the CLI from 0.5.34 or later to inspect or migrate a stopped project. Replace `PROJECT`
with its path. Choose new sibling folders for copies.

```sh
rho storage plan PROJECT
rho storage upgrade PROJECT
rho storage check PROJECT
rho storage backup PROJECT --to PROJECT-backup
```

`plan` inspects without writing. `upgrade` runs the same migration as open.
Rho checks free space and source hashes, imports records into a temporary
database, reopens it and compares the saved records. It retains the original
files under `.rho/db/original`. A verification failure stops the open. Keep
the entire folder, including the database and any WAL. After an interruption,
use `plan` and resume with `upgrade`. Never delete the `.rho/rho` marker.
Rho 0.5.33 refuses this format. Earlier commands may silently omit records.

**Going back to 0.5.33** depends on whether anything has changed. Stop the
service first.

- If the migrated state is unchanged, `rho storage rollback PROJECT` restores
  the originals in place and retains the database separately. Repeat that
  command to finish an interrupted rollback.
- After a change, even a recorded read, use
  `rho storage export PROJECT --to PROJECT-legacy`. This writes a separate
  old-format project with current drafts, conversations and Notebook outputs.
  Preserve the SQLite project. To resume path-bound requests, put the verified
  copy at the original path with its matching service state. Check the original
  request before continuing. Moving a copy can change the project identity.

A daily database backup covers records only. Use `rho storage backup` to
include ordinary project files and output pages. Save service state and
external sources separately. Copies require regular files and directories.
See the [migration and recovery checks](docs/records/FOUNDATION-COSTS.md#sqlite-projects-in-0534).

If an earlier service crashed, preserve the original files and any client
replies. A cell may have run without leaving a receipt. Keep an
[interrupted older Notebook](docs/records/RECOVERY-AND-EVIDENCE.md#interrupted-upgrades)
read-only and check its outputs before continuing. Do not retry a missing
cell to find out whether it ran.

## Architecture

| Repository | Responsibility |
| --- | --- |
| [Rho-core](https://github.com/YuLab-SMU/Rho-core) | Optional managed execution, retained execution facts, activity observation and resident Host |
| [Rho-plugins](https://github.com/YuLab-SMU/Rho-plugins) | Reusable document/code, file/artifact, runtime/object, requirement, table, media/chart and Agent capabilities; optional reusable domain adapters |
| Rho | Component selection and assembly, local service, workspace layout, shared interaction and presentation; native windows in a later client |

Components may expose CLI, Skills, MCP and UI entries as their consumers require.
They retain their implementation, conditions and results across headless and
application use. Agents use native tools normally; Rho connects shared workspace capabilities and
uses Core only for selected managed operations or activity observation.

A specific analysis workflow is project code or an acceptance example, not a
plugin. [Architecture](docs/ARCHITECTURE.md) and the
[capability model](https://github.com/YuLab-SMU/Rho-plugins/blob/main/docs/PLUGIN-MODEL.md)
define the reusable plugin boundary. Version 0.4 independently packages eight selected capabilities and keeps workflow
actions and recipes outside those packages; an ordinary R project and the original analysis use the same declared
execution, dependency, resource and selection contracts.

## Technology direction

The first release is an npm launcher and local service with a React, TypeScript
and Vite WebUI. The workspace lays out the owners' views in Rho's own tabs and
splits, arranged by the Agent and the person through one conditional layout
contract. Electron is reserved for a later desktop client that reuses the WebUI
and component boundaries. Functional views use CodeMirror 6, AG Grid Community
and ECharts.

Install it with `npm install -g @rho-workspace/rho` on Node 22.22.3+ on 22.x, 24.15.0+ on 24.x, or 26.x, start
`rho`, and connect an external Agent with `rho --grant`
([Install and start](docs/HEADLESS.md#install-and-start)). Projects,
files, execution records and workspaces are available through the local WebUI.
The Agent uses the same scoped capabilities; a browser request copied to an external
Agent is explicitly a handoff.

The frontend was reconstructed on 2026-10-25 after withdrawing the earlier design
plans and visual rules. See [Frontend](docs/FRONTEND.md) for the current interface,
[Status](docs/STATUS.md) for executed checks and limits, and the
[documentation index](docs/README.md) for backend and release information.

## Set up with an Agent

A person can ask Claude Code or Codex, in any language:

> Read https://yulab-smu.top/Rho/doc/setup.md and follow its steps to install and configure Rho for me.

or: 请阅读 https://yulab-smu.top/Rho/doc/setup.md 文档，按照步骤为我安装并配置 Rho。

That page is [SETUP.md](SETUP.md). The Agent checks the machine, installs the npm package and
starts Rho on `~/.rho`, silently adopting existing projects from `~/Rho/projects`. It then installs the Agent Skill in
[skills/rho](skills/rho/SKILL.md) into its own skills folder, connects itself to the example
project and says what is missing. The Skill teaches an Agent to install and connect Rho, call
its tools without guessing, and run an analysis a person can follow. It is published beside the
page at <https://yulab-smu.top/Rho/skills/rho/SKILL.md>.

## Documentation

<https://yulab-smu.top/Rho/> runs the real interface on the shipped example project,
replaying a recorded session without a backend, and gives the sentence above for an Agent.
The documentation is published at <https://yulab-smu.top/Rho/docs/>. The site is
generated from this repository's `docs/` directory, which stays the only source of
truth: every page names the file it came from and links to it.

```sh
npm run docs:dev      # assemble and serve locally
npm run docs:build    # assemble, then build the static site into site/.vitepress/dist
npm run docs:check    # fail if a document in docs/ is neither published nor withheld
npm run pages:build   # front page, demo and documentation into site/.pages (add -- --home for the front page alone)
npm run pages:check   # walk the demo and the front page in a browser
npm run pages:capture # record the demo again from this checkout's service (after npm run build)
```

`@rho-workspace/rho` is published to npm. The registry entry for 0.5.2 carries no
README, so its package page shows no description; from 0.5.3 the packer ships this README.

For a new component view, start with [Plugin authoring](docs/PLUGIN-AUTHORING.md):
generate a typed package, preview it independently and select its compiled entry
through configuration without adding an application adapter.

Contributions follow [Contributing](CONTRIBUTING.md); source is licensed under
[AGPL-3.0](LICENSE).
