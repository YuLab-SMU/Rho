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

Start with [Status](docs/STATUS.md), [Architecture](docs/ARCHITECTURE.md),
[Roadmap](docs/ROADMAP.md), the [execution bridge](docs/EXECUTION.md)
and the [documentation guide](docs/README.md). Follow the task into the
relevant reference.

- For backend work, read [Headless backend](docs/HEADLESS.md) and its
  [original acceptance record](docs/records/BACKEND-ACCEPTANCE.md).
- For browser work, read [Frontend](docs/FRONTEND.md).
- For product, interface or plugin work, read [Development](docs/DEVELOPMENT.md).
  Use its [checks](docs/DEVELOPMENT.md#checks) to match evidence to a change.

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

Follow the [technology stack](docs/TECHSTACK.md). Verify the
[integrated flow](docs/ROADMAP.md#first-integrated-flow) in the chosen
composition. Record immutable source and artifact identities, explicit
local overrides and acceptance. Keep npm, browser and
[desktop preview](docs/records/DESKTOP-PLATFORMS.md) evidence separate.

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

Run one real episode, inspect the result, identify its owner, make the
smallest change and repeat the episode. Record observations, decisions,
evidence and failures in the episode record. Use several parallel runs of
`../Rho-research/harness/agent-trials.mjs` to investigate Agent behavior.
Explore quickly while a question is open. Harden what results confirm.
Keep unobserved gaps in Status until a run encounters them. Do not specify
screens, plugins or design values ahead of observed work.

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
replace outdated entries and link to the episode when behavior, verification,
focus or unresolved work changes.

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

## Devflow routing & Rule-to-Enforcement Table

Before editing, check [LESSONS.md](LESSONS.md) for recent regressions and
[product decisions](docs/reports/product-decisions.md) for human-locked UX and
architectural invariants. For multi-step runs, log key inflection points to
`.devflow/decisions.tsv` and verify every fix with a behavioral Red/Break check
plus an explicit `Not run` section.

| Rule | Enforced by |
| --- | --- |
| Public contracts, generated types, and Agent-surface parity stay in sync | `npm run check:contracts && npm run test:contracts` |
| Documentation site assembly, anchors, and relative Markdown links resolve | `npm run docs:build && npm run docs:check` and `devflow check .` |
| Package tarballs, component pins, and bundle budgets pass preflight | `npm run check:pack` |
| Ragged/shifted CSV columns and narrative-vs-table direction conflicts surface across native and MCP writes | `node --test test/field-handoff-regressions.test.mjs` |
| External MCP sessions preserve the human review question, anchor inputs, and verified deliverables when collapsed | `node --test test/mcp-agent-sessions.test.mjs test/field-handoff-regressions.test.mjs` |
| Workspace review handoff indexes project one-way from `.rho` annotation state without split-brain staleness | `node --test test/field-handoff-regressions.test.mjs` |
| `LESSONS.md` stays `<= 250` lines with `Seen >= 3` promotion and 90-day archival | `devflow check .` |
| Human product/UX decisions are never silently reversed | Review gate ([docs/reports/product-decisions.md](docs/reports/product-decisions.md)) |
