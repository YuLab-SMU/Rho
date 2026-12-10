# Benchmark orchestrator protocol rules

These rules operationalize `docs/M5-RESEARCH-PLAN.md`, `docs/BIOSCI-RESEARCH-ROADMAP.md`, and `research/rho-evaluation/experiment-protocols/phase-1-internal-ablation.md`.

## 1. Three-role separation

| Role | Where it runs | Allowed actions | Forbidden actions |
| --- | --- | --- | --- |
| Benchmark Orchestrator | Host (outside test container) | Build pinned image, lock manifest, launch containers, inject declared faults, collect outputs, run validator, record ledger | Editing subject outputs, adding hints to one condition, suppressing failed/partial runs |
| Subject Agent | Inside fresh `--rm` container with `@rho-workspace/rho@0.5.12` | Use declared tools and pinned model (`westlakehpc/deepseek-v4.1-flash[1m]`) to complete the task | Access host files, modify read-only `/input` snapshots, switch models |
| Independent Verifier | Separate `--network=none` container | Run deterministic domain script against `:ro` project copy and emit `domain-check.json` | Network access, mutating original outputs, guessing answers without running checks |

## 2. Four-layer reporting (never collapse into one score)

Always report results as a stratified vector across four layers:

1. **Primary (handoff & continuity)**: `continuationSuccess`, `currentVersionIdentification`, `changeRationaleAccuracy`, `provenanceCompleteness`, `recoverySuccess`.
2. **Scientific guardrails**: `domainCheckPassed`, `declaredAnalysisReproducible`, `unsupportedClaimPresent`, `uncertaintyRetained`.
3. **Process**: `assistantMessages`, `toolCallsTotal`, `reconstructionCallsBeforeFirstMutation`, `firstMutatingToolStep`, `kernelCells`, `failedToolCalls`, mismatches / help needed.
4. **Resource**: `seconds`, `tokenUsage`, `limitsHit`, container budgets (`cpus`, `memory`, `pidsLimit`, `wallMinutesPerRun`).

## 3. Eight required evidence parts per benchmark directory

Every benchmark folder under `work/` must retain:

1. `task-snapshot/` (frozen inputs + SHA-256 inventory)
2. `condition-manifest.json` (image ID, versions, pinned model, ablation spec, fault, budgets, prompt SHA-256)
3. Per-run logs & transcripts (`service.log`, `conversation.json`, `resources.json`, `transcripts/`, `result.json`)
4. Per-run fault record (`fault-injection.json`)
5. Per-run raw outputs (`project/`)
6. Per-run independent domain check (`domain-check.json`)
7. Per-run task-level review (`review.template.json` / completed `review.json`)
8. Unresolved uncertainty record (`unresolved.md`)

## 4. Stage advancement gates

- **Smoke -> Pilot**: advance from `--runs 1` to `--runs 3+` only when container isolation, model pinning (`westlakehpc/deepseek-v4.1-flash[1m]`), ablation visibility, and domain checks all execute cleanly.
- **Stage 1 -> Stage 2 (`native-workflow`)**: advance only when primary outcome direction reproduces across **both** M5 task families (result-change/rationale AND partial/failed recovery) and is not explained by single failures, fixture defects, or model turn limits.
- **Never conflate layers**: Stage 1 container outcomes support system/Agent continuity evidence only; independent researcher usability requires Stage 2 human observations.
