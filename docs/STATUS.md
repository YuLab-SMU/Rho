# Rho status

Updated 2027-01-02.

People and Agents can resume work in the same project, inspect the evidence
behind a result and leave a question on a specific version. For setup or a
particular operation, use the [documentation guide](README.md).

[Long Agent turns](records/LONG-TURNS.md) now keep the latest answer and
pending choices separately from activity. The first scripted checks cover
large records, replay, a lost response and recovery after an oversized plan.
Four concurrent SDK readers drained 18 GiB. The application also preserved
an escaped permission choice after 1,000 tools and exposed a failed save.
Completed tools can fold without renumbering later actions. Chrome preserved
the marked gap in a copied and exported answer across reload and restart.
New messages use the latest eight turns and an index of earlier identities.
An optional saved reply survived restart. A Python cell kept a marked gap
and its actual ending. Full result caches now report which references
their owner can release.

## Current focus

**Can the next participant find a review request and check the revision?**
In the [editor comment comparison](records/AGENT-EVIDENCE-REVIEW.md#finding-an-editors-comment),
six of six sessions with a file listing the pending comment retrieved it through
MCP, while none of six matched sessions without the file found it, and two
resolved revisions still contained a column shift or an inverted gap description.

Granting or handing off a project with an open person-authored review note now
projects a tool-free workspace review index automatically, keeps human review
threads open (`resolutionDeferredToReviewer`) until a person verifies the
revision, retains read-only external MCP sessions that modified files since
grant, and surfaces ragged CSV rows and prose-vs-table direction or ranking
contradictions in [Overview](../web/overview.tsx), `project.graph.read` and
`annotation.reply` warnings. Controlled multi-model and independent researcher
sessions remain open on the [roadmap](ROADMAP.md).

## Capability matrix

| Area | What works and where the evidence ends |
| --- | --- |
| Studio | People and Agents arrange workspaces, edit shared documents and inspect tables and figures. [Companion windows](records/COMPANION-FILES.md) shared edits and undo in sequence. Simultaneous typing was outside that replay. |
| Agent sessions | An [external Codex](records/EXTERNAL-CODEX-RECONNECT.md) resumed the same R cell and note reply. A connection, work in progress and a delivered message are separate observations. [Copying a prompt](records/EXTERNAL-CODEX-RECONNECT.md#handoff-during-editing) still requires a paste. |
| Notes and review | A [changed ozone count](records/OZONE-REVIEW.md) can be followed to rows, a figure region and an earlier note. [Numbers that agree](records/RUN-EVIDENCE.md) can come from different calculations. |
| Work Graph | [Graph](FRONTEND.md#work-graph) connects sessions, files, claims and choices. [Desktop file history](records/GRAPH-HISTORY.md#desktop-rendering) indexes touches once per snapshot. [Active refreshes](records/GRAPH-HISTORY.md#refreshing-an-active-history) reuse unchanged turns and keep the live clock separate. In a 442-turn replay, appending a turn took 809–886 ms in the service. Larger histories build their full-text index on first search. [A shared path](records/GRAPH-PARALLEL.md) alone cannot identify the writer. |
| Notebook and servers | R and Python support [checkpoints, forks and plot selections](records/ANALYSIS-EXTENSIONS.md). The [server exercise](records/SERVER-FEEDBACK.md) used a local transport substitute. Plain images carry no row identity. |
| Files and recovery | [Conditional writes](HEADLESS.md#conditional-file-writes) check an expected digest. A lost reply requires checking the original request. [Interrupted runs](records/REQUEST-RECOVERY.md) can have unknown outcomes. |
| Managed execution | Agents normally use native tools. The optional [Core bridge](EXECUTION.md) retains managed request identities. [Observed activity](AGENT-ACTIVITY.md) does not imply managed execution. |
| Extensions | [Compiled views](PLUGIN-AUTHORING.md) use existing capabilities. [Independent plugins](THIRD-PARTY-PLUGINS.md) supply their own operations, Skills or HTML views. |

## Verification

The [package manifest](../package.json), [component pins](../components.json)
and [operation index](../protocol/index.json) identify the source selection.
Local overrides, the installed package and the running service can differ.
Use the [check guide](DEVELOPMENT.md#checks) to select a check. The
[verification runner](../scripts/ci/verification.mjs) writes per-commit results
under `work/verification/<commit>/`, with skipped and failed checks separate.

- [Rho 0.5.53 on npm](records/LONG-TURNS.md#published-npm-archive) passed six
  installations on four platforms. The downloaded package matched the tested
  archive. [Desktop 0.5.55](../desktop/package.json) selects that version.
  A compatible service already running can still serve an earlier WebUI.
  Check the bundled and connected versions in the desktop menu.
- The [Windows missing-folder check](records/ENGINEERING-REPAIRS.md#missing-project-folders-on-windows)
  now releases SQLite before moving two test projects. All 19 contract tests
  passed. The installed CLI removed only the two missing registrations and
  left both databases intact across two restarts.
- In the [restart exercise](records/AGENT-EVIDENCE-REVIEW.md#finding-an-editors-comment),
  all 130 final files across 24 project copies kept their hashes and modification
  times. No computation was running during those restarts.
- On the YuLab Slurm cluster (`0.5.52` candidate inside Apptainer), a blinded
  external Claude Code handoff completed 8/8 MCP calls with zero injected tool
  hints while keeping the human review note open; deterministic OmicsBench DAG
  trials scored 1.0000 on `bovine` (continuous and fresh-session-per-node) and
  `melanoma` (2.5× faster and 60% fewer weighted tokens than native). Two
  cluster-exposed graph defects—absolute paths under `/tmp` or `/scratch` roots
  being sliced into `EXPLORATION` scratch alerts, and zero-defect QA counters
  (`n_zero_*`, `n_missing_*`) triggering `all-0` preprocessing warnings—were
  fixed and regression-tested before the 0.5.52 release.
- [Source CI for 4671e1c4](https://github.com/YuLab-SMU/Rho/actions/runs/53288945745)
  passed. An [earlier Windows job](https://github.com/YuLab-SMU/Rho/actions/runs/52831499679/job/163542191669)
  failed the effort setting test after a simulated HTTP 400 response.

The [December snapshot](https://github.com/YuLab-SMU/Rho/blob/c95ee4ca7d68515c8296f92ef8e5c2d99a74ecde/docs/STATUS.md)
preserves the full change log, test counts, component selections and failures
through that commit. [Episode records](README.md#find-the-evidence) describe
individual runs and their limits, including the
[documentation review](records/ENGINEERING-REPAIRS.md#finding-the-current-evidence).

## Scope and open work

Rho ships through npm with a local WebUI on macOS arm64, Linux arm64 and x64,
and Windows x64. See [runtime requirements](HEADLESS.md#install-and-start).
[Mac and Windows desktop previews](records/DESKTOP-PLATFORMS.md) have separate
local checks. [Official signed distribution](RELEASE.md#official-distribution)
remains open.

- **Review and discovery.** Check missing native edits and misleading resolutions
  against the saved files. The [research plan](reports/verification-and-continuity-plan/STATUS-BOARD.md)
  leaves controlled Agent comparisons and independent researcher sessions open.
  The initial ten sessions included nine automatic tool suggestions.
- **Input and clients.** Physical IME input, the standalone Harness desktop
  settings view and the WorkBuddy desktop app need direct observation.
  Subagent details beyond Codex remain limited.
- **Recovery and scale.** Multi-host storage recovery, native Linux file
  notifications and wider Windows preview coverage remain open. Dynamic
  workflow steps can escape static analysis. [Large project reads](records/ANALYSIS-EXTENSIONS.md#refresh-a-large-directory)
  can return partial results.
