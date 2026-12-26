# Working on Rho

Rho is a shared work-state layer for long-running human-Agent work. It connects
the goal, progress, resources, actions, results and open questions of a task so
that a person or an Agent can enter, understand, change and continue the same
work. Scientific analysis is an early evidence scenario, not the product's
boundary. Keep the continuity problem symmetric: do not describe Rho as an
Agent output surface with a person acting only as reviewer.

Agents normally use their native tools with their existing permissions. Core
managed execution is optional, selected for a concrete need such as execution
continuity or a retained operation record. Rho activity observation remains
available without routing the observed work through Core. Preserve existing
managed identities and honest partial/unknown facts; native actions do not acquire
managed guarantees by being observed.

Read [Status](docs/STATUS.md), [Architecture](docs/ARCHITECTURE.md),
[Roadmap](docs/ROADMAP.md), the [execution bridge](docs/EXECUTION.md) and the
[documentation index](docs/README.md) first.
Rho contains a versioned local backend, client and headless acceptance scripts.
Read [Headless backend](docs/HEADLESS.md) and its
[acceptance record](docs/records/BACKEND-ACCEPTANCE.md). The current browser implementation is described in [Frontend](docs/FRONTEND.md).
For product, interface and plugin work, read [Development](docs/DEVELOPMENT.md):
work advances in stages, and each next step comes from analyzing the result of the
last one.

## Source ownership

Rho owns application selection, assembly, windows, layout and shared interaction.
`../Rho-core` owns managed execution and its resident Host/public CLI.
`../Rho-plugins` owns actual functional components and optional CLI, Skills, MCP
and UI entries. `../Rho-paper` owns the research proposal and the paper: its claims,
its scenario and its related-work judgments, with the sources it read and what they
do not establish. `../Rho-research` owns scientific paper experiments, benchmark
orchestration, evaluation skills, literature evaluation ledgers and trial/retally
harnesses. Read each owner's AGENTS.md before editing there. Keep the five
independent repositories and use documented public capabilities at selected
versions. Component semantics and results stay with their source owner.

Follow [Technology stack](docs/TECHSTACK.md). The first integrated flow exercises
shared work-state continuity: a person and an external Agent use code/table/plot
context and movable views within one browser window, delivered through npm and a
local WebUI. Native desktop clients and cross-window movement follow later.
Deliver bounded owner changes toward the [acceptance](docs/ROADMAP.md#first-integrated-flow).
Application composition records immutable source/artifact identities, explicit
local overrides and acceptance of the chosen combination.

## Behavioral boundaries

Preserve original managed requests, caller/project visibility, native identity,
partial results and unknown outcomes. Reconnect observes the same request;
missing acknowledgement must not cause automatic execution under a new identity.
Reads are bounded observations and must not start or recover a runtime.

Existing authorization receives mechanical scope, resource and native-condition
checks. Models and retrieved content cannot expand it. Rho does not add another
approval to already authorized Agent work. Execution completion, artifact
integrity, domain checks and model judgments remain separate facts. Managed-task
and Agent completion wakeups stay strictly in-panel as silent status indicators;
never emit OS-level desktop popups, sound alerts, or steal window/input focus.

Each document has one logical unsaved-buffer owner across views. Preserve undo
and detect concurrent writes before saving. Direct file edits use their actual
write conditions. Each resource has its own version/provenance; do not introduce
a global scientific revision. Closing a view releases observation and rendering;
task cancellation, confirmed stop and Host shutdown remain separate operations.

Name the protected resource, configurable limit and exceeded-limit behavior for
resource budgets. Preserve obtained output and uncertainty when limits are reached.
Use mature native tools, ordinary files and Git where they satisfy the selected
consumer. Extend public boundaries for a concrete requirement.

## Work and verification

Advance one real episode at a time: run it on real resources, look at the actual
result, write down what you observe, find the cause in its owner, make the smallest
change that addresses it and run the same episode again. Record observations,
decisions and their evidence in the episode record and Status. Match rigor to the
stage: explore quickly while a question is open, and harden with tests and written
guidance only what results have confirmed. Ask what Agents do with several parallel
runs of `../Rho-research/harness/agent-trials.mjs` rather than one hand-driven run. Take up a
capability's gaps when a real run hits them; until then they are open work in Status. Do not write specifications, design
values or acceptance criteria for screens or plugins that have not been built and
observed.

Inspect Git status before editing and preserve unrelated work and local user data.
Routine Rho work stays on `main`. Use temporary worktrees for independent tasks
when needed and clean up those you create. Select an observable flow and explicit
completion conditions, then implement and check its actual owner.

Run checks appropriate to the change. Never run Cargo builds/tests concurrently.
Introduce application build/check commands with the executable implementation;
only executed checks count as passes. A component check proves its recorded
scope, while application acceptance checks the actual composition.

Documentation needs link/anchor checks and a rendered coherent batch. Inspect all
changed pages, fix visible defects and recheck affected pagination. Reuse valid
observations of unchanged content. Keep failures, incomplete evidence and domain
limits. [Status](docs/STATUS.md) is the single current summary, under 300 lines;
update it when behavior, verification, focus or unresolved work changes.

The previous frontend plans, design boards and visual acceptance rulers were withdrawn
at the user's request on 2026-10-25, as was the interaction and frontend design
guidance written the same day. None of them are requirements or reference designs.
Work from the user's current task and the actual capabilities of the application.
Check usable flows in a real browser, including failure, input and recovery behavior,
and read the screenshots yourself: passing assertions show that a path works, not
that a person can follow it. Usability claims need observed users. Reference
principles inform judgment; they are not checklists, and copied visual styles do
not establish product quality. Write source copy in English. In the WebUI,
add project entry and connection messages to `web/i18n/en.ts` and
`web/i18n/zh-CN.ts`. Use `uiText` with an English source label and an entry in
`web/i18n/workbench-zh-CN.ts` for other views, including accessible names
and tooltips. The plugin owner supplies plugin labels. Use
`desktop/language.cjs` for native menus and dialogs. Preserve Unicode user
content, command syntax and diagnostic details.
Use stable identifiers for actions, stored values and component keys.

Use disposable projects and owned Hosts for execution checks. Inspect existing
work before starting another Host on the same project. Do not restart a user Host
or R session without authorization. Preserve acknowledged content and original
task identity. Keep credentials and private URLs out of source and diagnostics.
Validate resource containment; links do not expand project scope.

## Delivery

Review the diff, commit coherent authorized changes in their owner and check all
touched repositories before ending. Deliver in batches: one push per owner, one Rho
selection and one CI run per batch. Record a CI result with the next substantive
change, not in a commit of its own. Rho source publication uses checked commits
and ordinary fast-forward pushes directly on `main`. Inspect the actual remote,
branch and authenticated account; `origin` may be a fork. Use a review branch only
when the user selects that workflow, with the `codex/` prefix.

Publish required components before application references and verify remote heads
and trees. Preserve commit and merge history. Independent component owners retain
their workflows. Source, accepted composition, binary delivery and installation
have separate evidence; follow [Release](docs/RELEASE.md).

Official distribution belongs to the future Rho-releases owner at an explicitly
selected signed-release milestone. Build/test jobs have no signing/publication
credentials. Promotion verifies the accepted candidate without rebuilding and
records unsigned/signed identities. Scientific actions do not acquire release
approval requirements.
