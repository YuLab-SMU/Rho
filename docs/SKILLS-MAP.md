# Skills map

Rho's Skill guidance is organized by owner, lifecycle and delivery path. A
Skill is an on-demand workflow file with a name, a one-line description, an H1
title and instructions that an Agent can follow in a fresh session. The file is
versioned with the owner that implements the workflow and is included in the
package that serves it.

## Source layout

| Owner | Source | What it teaches | Lifecycle |
| --- | --- | --- | --- |
| Integration | [`skills/rho/SKILL.md`](../skills/rho/SKILL.md) | Install Rho, connect an Agent and choose the right entry point | Rho package, installed before a project connection |
| Rho operation | [`skills/rho/operations/`](../skills/rho/operations/) | Application-wide workflows such as discovery, layout, person files, analyses, task maps and browser checks | Immutable, served by `skill.list`/`skill.read` or layered resolution |
| Plugin operation | `../Rho-plugins/plugins/<plugin>/skills/*/SKILL.md` | The workflow for each selected functional plugin, such as documents, tables, R/Python sessions, figures and feedback | Immutable, served with the selected plugin |
| Project | `.claude/skills/<name>/SKILL.md` in the project | The person's methods, conventions, decisions and lessons for this project | Mutable, journaled through `skills.*` |
| Server | A configured server's Skill files | Server-specific compute and data-use rules | Externally mutable, observed through `kernel.servers` and `kernel.server.skill` |
| Agent-local | The Agent's own Skill folders (`~/.codex/skills`, `~/.claude/skills`, `~/.agents/skills`, `~/.gemini/antigravity/skills`, `~/.config/opencode/skills`, `~/.cursor/skills`, `~/.workbuddy/skills`, `~/.codebuddy/skills`) | That Agent's personal or installed guidance | User-managed, loaded by the Agent's native loader; Rho cold-indexes them on the local machine (`agent.skills.list` / `agent.skills.read`, never `--pair` or external Agent grants) for the Skills workbench and Composer autocomplete |
| Extension | A third-party `rho-plugin.json` package | Independent package workflows | Digest-bound, read through `extension.content` |

The package source is the canonical body. TypeScript declarations supply the
operation id, version, required operations, examples, failure recipes,
verification command and presentation metadata. At build time the module reads
its neighboring `SKILL.md`, validates its frontmatter and computes the digest
from the body. A missing, malformed or unshipped file is a build or package
defect. Served operation Skills also carry `kind`, `owner`, `name`, `mutable`,
`source` and `access`, so a caller does not infer a layer from an id or a path.
Server Skills use the same identity fields with `kind: server`, the server alias
as `owner`, `source`/`path` for the bound file and `access` routes for listing
and reading. Agent-local installation results use `kind: agent-local`,
`owner: agent`, `source` for the packaged Rho Skill, `dir` for the native
loader's target and explicit native/install routes.

## Rho operation catalog

| Skill id | File | Use it when |
| --- | --- | --- |
| `rho.workspace` | `skills/rho/operations/rho-workspace/SKILL.md` | An Agent is discovering Rho operations, composing views or preserving request identity |
| `rho.person-files` | `skills/rho/operations/rho-person-files/SKILL.md` | A person needs to browse or open files from the selected project folder |
| `rho.analysis-run` | `skills/rho/operations/rho-analysis-run/SKILL.md` | An analysis must survive a stopped turn and leave outputs and uncertainty readable |
| `rho.task-map` | `skills/rho/operations/rho-task-map/SKILL.md` | An Agent needs to show the whole task, evidence and next step to a person |
| `rho.screen-check` | `skills/rho/operations/rho-screen-check/SKILL.md` | A real browser check must inspect visible states, input, failure and recovery |
| `rho.studio-layout` | `skills/rho/operations/rho-studio-layout/SKILL.md` | An Agent must open, arrange, close or recover person-visible Studio views |
| `rho.capture` | `skills/rho/operations/rho-capture/SKILL.md` | Capturing verified WebUI screenshots, motion recordings or read-only ProcessStudio replays |
| `rho.work-graph` | `skills/rho/operations/rho-work-graph/SKILL.md` | Orienting on a project's work lines, talks, claims and file provenance via `graph.read` / `rho graph` |
| `rho.visual-lens` | `skills/rho/operations/rho-visual-lens/SKILL.md` | Inspecting the live browser tab or deep-linked WebUI visual tree and multimodal screenshots via `rho_visual_read` / `visual.read` / `rho visual` |
| `rho.clear-writing` | `skills/rho/operations/rho-clear-writing/SKILL.md` | Writing or tightening `project-notes.md` entries, summaries, and scientific drafts without AI filler while locking numbers, paths, and causal boundaries |

Plugin Skills follow the same id-to-file convention. `documents.workspace`,
`files.workspace`, `r.workspace`, `requirements.workspace`,
`tables.workspace`, `media.workspace`, `charts.workspace`,
`agent.workspace`, `agent.feedback`, `agent.presentation`,
`annotations.workspace`, `console.workspace`, `kernel.session`,
`figures.read` and `skills.project` each have a package-local `SKILL.md` under
`Rho-plugins/plugins/<owner>/skills/`.

## How the layers work together

`skill.list` and `skill.read` expose immutable operation Skills that are
available in the selected application and plugin composition. They guide
discovery and execution; they do not grant authorization. A layered connection
receives the exact operation Skill references needed by `rho_resolve`, and the
same metadata identifies `rho_index` and `rho_resolve` as its list/read route.
`skills.list`, `skills.read`, `skills.change` and `skills.undo` operate on the
project's mutable `.claude/skills` files and their change journal. On the local
machine (`browser:local` / `operator` only), `agent.skills.list` and
`agent.skills.read` cold-index installed Agent-local and project `SKILL.md`
directories (`maxSkills: 512`, `maxReadBytes: 128 KiB`, symlinks confined to
`$HOME` for user skills and `projectRoot` for project skills) without starting
any Agent, feeding both the unified `Skills` page (`Installed Agent Skills` +
`Project Conventions`) and IME-safe Composer `/` / `$` autocomplete alongside
live ACP `available_commands_update` commands.

The public ids and file names have one rule. `owner.topic` is the id,
`owner-topic` is the package-local directory and frontmatter `name`. The
served `name` and `source` fields make the rule inspectable. Project Skills use
their directory name as `name` because they are not operation declarations.

Studio layout, UI capture, Agent Visual Lens and the Layered Work Graph each carry their own operation Skill (`rho.studio-layout`, `rho.capture`, `rho.visual-lens`, `rho.work-graph`). `graph.read` and `visual.read` are strictly read-only and never wake a Core Host, kernel or Agent process; Agents authorizing them receive direct `rho_graph_read`, `rho_visual_read` and SEP-2640 `skills/list` / `skills/get` discovery.

The ownership boundary stays explicit. Rho owns application workflows and
their package files. Rho-plugins owns plugin workflows and project Skill
storage. Independent extensions own their package Skills. Server owners and
Agent users retain their own folders. The source module, served declaration,
packaged file and verification run must agree before an operation Skill is
considered ready.
