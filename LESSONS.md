<!-- reviewed-through: d09163800 (2026-12-30) -->
# Lessons Learned (`Rho`)

Append verified regressions and review findings here (`<= 250` lines). When an
item hits `Seen 3×` across distinct dates—or repeats twice in one wave—promote
it up the 4-level enforcement ladder (`Architecture -> Type/Lint -> Behavior Test -> Docs`)
and move it under `## Promoted`.

## Active lessons

- **Keep evaluation prompts free of automatic tool prescriptions when measuring spontaneous adoption.** Nine of ten early handoff trials injected `<rho_work_state_digest>` with imperative tool hints into Turn 1 (`103ef95c`), confounding spontaneous adoption rates; separate pure factual state digests from tool coaching (`RHO_DIGEST_FACTS_ONLY=1` / `includeToolHints: false`).
  - Done right: [docs/records/AGENT-EVIDENCE-REVIEW.md](docs/records/AGENT-EVIDENCE-REVIEW.md) audits actual delivered Turn-1 messages and separates factual orientation from tool suggestions.
  - Seen 1× (2026-12-30).

- **Isolate concurrent sessions in dedicated git worktrees before building or testing.** Parallel sessions touching `main` (`d0916380`) can collide with in-flight edits or dirty `dist/` builds when sharing one checkout.
  - Done right: Create sibling detached worktrees under `.worktrees/` before building, running Red/Break fault injections, or committing.
  - Seen 1× (2026-12-30).

## Promoted

- **Never restrict mechanical table/prose integrity checks to `makes`-attributed graph touches** -> Promoted to Level 1/3 (`src/graph/table-profile-core.ts`, `src/graph/graph-digest.ts`, `src/graph/narrative-check.ts`, `test/field-handoff-regressions.test.mjs`): external Agents write deliverables (`revised.csv`, `REVISION.md`) via native `Bash`/`Write`, so ragged CSV columns and prose-vs-table direction inversions are scanned across all workspace deliverables.
- **Never hide the original review question or reported/baseline-changed deliverables when collapsing an external MCP session answer** -> Promoted to Level 1/3 (`src/mcp-agent-sessions.ts`, `src/graph/ports.ts`, `src/external-work.ts`, `test/field-handoff-regressions.test.mjs`): external MCP sessions recover the human annotation prompt/anchor, read-only session participation, and verified deliverable files (`Non-Hiding Soundness`).
- **Keep workspace review handoff indexes one-way derived from `.rho` annotation state** -> Promoted to Level 1/3 (`src/review-index.ts`, `src/operations/handlers/annotation.ts`, `test/field-handoff-regressions.test.mjs`): eliminates static `交接索引.md` split-brain after replies or resolutions.
- **Relativize absolute paths against `project.root` before classifying scratch paths** -> Promoted to Level 1/3 (`src/work-layers.ts`, `test/work-layers.test.mjs`): prevents HPC `/tmp` and `/scratch` project roots (or out-of-project `/tmp` files) from turning official deliverables into `EXPLORATION` scratch alerts.
- **Share one zero-defect QA counter exemption across digest and cited-table audits** -> Promoted to Level 1/3 (`src/graph/table-profile-core.ts`, `src/graph/table-baselines.ts`, `src/graph/graph-digest.ts`, `test/review-continuity.test.mjs`): stops `n_zero_*`/`n_missing_*`/`n_failed_*` clean audit tables from emitting false `all-0` preprocessing warnings.
