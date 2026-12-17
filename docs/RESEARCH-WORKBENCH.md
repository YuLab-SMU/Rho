# Research workbench

Rho's Research page is a first-party view over existing project state. It adds no
parallel study database, server, plugin, or DSH compatibility path.

## Native state

| Research view | Rho owner |
| --- | --- |
| Research question and task status | `task.map.read` and the existing Task Map / Graph |
| Durable ideas and study notes | Shared `project-notes.md`, through the Documents buffer |
| Work and Agent activity | `task.map.read` and `project.work.read` |
| Execution and declared output records | `project.runs` |
| Review decisions | Existing annotations and the Review page |
| Output inspection | `action.export` creates an ordinary project folder with output and provenance files; those files open through `project.openFile` into Rho Studio |

The view is a navigation and presentation surface; it does not declare or infer
scientific validity. Run execution, declared-file presence, artifact integrity,
domain checks, and scientific interpretation remain distinct facts.

`project.runs` exposes declared artifact names relative to their run output
directory, not as files at the project root. The Results view therefore does not
open those names directly. A person chooses **Export run files**; Rho's existing
`action.export` checks the retained run, writes into a new project folder, and
records provenance. The view then opens only files reported as exported, including
the provenance report. Unsaved script text is explicitly left out; the code from
the run's own record and its outputs remain separate from current working files.

Ideas are ordinary level-2 sections such as `## Idea: ...` in project notes, with
`### Question` and optional `### Data & method` subsections. They have no
`rho:session` marker and therefore do not masquerade as Agent conversations.
Edits use the shared Documents buffer's expected version and revision, preserve
existing unsaved edits, and save only when the buffer was already clean.

## Checks

`npm run build` checks the service and browser composition. `node --test
test/project-notes.test.mjs` checks append formatting and that an idea does not
become a conversation; `node --test test/run-export.test.mjs` checks the export
boundary, portable default folder names and provenance. `npm run
test:research-workbench` runs the paired-browser workflow in a disposable project:
it executes a base-R fixture, saves an idea to shared notes, reads the task map,
exports a result with one intentionally absent output, opens the exported table
in Studio, navigates to Review, and checks the narrow viewport for horizontal
overflow. It needs a local Rho Core, Rscript and Chrome or Edge; configure
`RHO_CORE_BINARY`, `RHO_RSCRIPT`, or `RHO_UI_CHROME` when they are not discoverable.
The check owns its service and state directory and does not restart a user's Rho.
