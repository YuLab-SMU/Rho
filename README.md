# Rho

Rho is a shared work-state layer for long-running human-Agent work. It connects
the goal, progress, resources, actions, results and open questions of a task so
that a person or an Agent can enter, understand, change and continue the same
work.

Open a project in the local WebUI, edit code, inspect a table or figure
and leave a question linked to its source. A person or an Agent can continue
from that point.

[Documentation guide](docs/README.md) · [中文教程](docs/TUTORIAL.md) ·
[Current status](docs/STATUS.md) · [Contributing](CONTRIBUTING.md)

## Quick start (5 steps, no Agent required)

You can start without an Agent. If you have used Rho before, check the
[backup and migration steps](#upgrading-an-existing-notebook) before opening
an existing project.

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
5. **Work in the browser page that opens** — edit R/Python scripts, inspect CSV tables, plots, and PDFs, compare table changes, and record findings in `project-notes.md`. [Connect an external Agent](docs/HEADLESS.md#connect-your-own-agent) when you need one.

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

| Owner | Responsibility |
| --- | --- |
| Rho | Application assembly, local service, workspace layout, shared interactions and desktop previews |
| [Rho-core](https://github.com/YuLab-SMU/Rho-core) | Optional managed execution, retained requests, activity observation and the resident Host |
| [Rho-plugins](https://github.com/YuLab-SMU/Rho-plugins) | Components for files, editors, tables, figures, runtime sessions, Agents and domain tools |

Agents keep their native tools and permissions. The [execution bridge](docs/EXECUTION.md)
covers optional managed runs and observation. [Architecture](docs/ARCHITECTURE.md)
and the [plugin model](https://github.com/YuLab-SMU/Rho-plugins/blob/main/docs/PLUGIN-MODEL.md)
describe how components share a workspace.

## Technology direction

The npm package runs a local service and a React WebUI. People and Agents
arrange views through the same layout contract. [Desktop previews](docs/records/DESKTOP-PLATFORMS.md)
on macOS and Windows reuse that WebUI. See the [technology stack](docs/TECHSTACK.md)
for the libraries and [release guide](docs/RELEASE.md) for delivery boundaries.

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
The [documentation site](https://yulab-smu.top/Rho/docs/) publishes the
[same task guide](docs/README.md) and reference pages as the repository.
Edit the Markdown in `docs/`. The site assembles the reference pages and
dated records from those sources.

```sh
npm run docs:dev      # serve the docs locally
npm run docs:build    # build site/.vitepress/dist
npm run docs:check    # check pages, links, development scripts and assets
npm run pages:build   # build the front page, demo and docs in site/.pages
npm run pages:check   # walk the demo and front page in a browser
npm run pages:capture # record the demo again after npm run build
```

Use `npm run pages:build -- --home` for the front page alone.

`@rho-workspace/rho` is published to npm. The registry entry for 0.5.2 carries no
README, so its package page shows no description; from 0.5.3 the packer ships this README.

For a new component view, start with [Plugin authoring](docs/PLUGIN-AUTHORING.md):
generate a typed package, preview it independently and select its compiled entry
through configuration without adding an application adapter.

Contributions follow [Contributing](CONTRIBUTING.md); source is licensed under
[AGPL-3.0](LICENSE).
