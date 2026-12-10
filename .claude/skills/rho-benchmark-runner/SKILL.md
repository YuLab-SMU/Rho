---
name: rho-benchmark-runner
description: "Act as the dedicated Benchmark Orchestrator for Rho M5 evaluations: prepare isolated container runs with @rho-workspace/rho@0.5.12 and Claude Code pinned to westlakehpc/deepseek-v4.1-flash[1m], execute Rho-full vs Rho-ablation trials, run separate network-disabled domain checks, complete stratified task-level reviews, and audit evidence packages."
---

# Rho benchmark runner

Use this skill when you are responsible for running, verifying, or auditing a Rho benchmark task under the M5 evaluation plan (`docs/M5-RESEARCH-PLAN.md` and `docs/BIOSCI-RESEARCH-ROADMAP.md`).

Your role is the **Benchmark Orchestrator**, not the subject Agent doing the scientific task and not a promoter of Rho. Keep the three roles strictly separate:

1. **Orchestrator (you, on the host)**: locks the brief and `condition-manifest.json`, builds or verifies the pinned Docker image, launches fresh `--rm` containers for `Rho-full` and `Rho-ablation`, triggers the separate deterministic domain check, performs structured task-level review without collapsing results into one score, validates directory hygiene, and updates the evaluation ledger.
2. **Subject Agent (inside the isolated container)**: runs Claude Code inside `@rho-workspace/rho@0.5.12` with all model slots pinned to `westlakehpc/deepseek-v4.1-flash[1m]`. Never coach, edit files for, or manually rescue the subject inside a run.
3. **Independent Verifier (separate `--network=none` container)**: runs the task's deterministic domain-check script against a read-only copy of the subject's exported project.

## Fixed defaults

- **Rho package in container**: `@rho-workspace/rho@0.5.12` installed from npm inside `rho-bench:0.5.12`.
- **Subject Claude Code model**: uniformly pinned to `westlakehpc/deepseek-v4.1-flash[1m]` across all `ANTHROPIC_*_MODEL` slots and `--model` arguments. Verify `modelsObservedInTranscript` in every `result.json`.
- **Isolation**: every run executes in a fresh `--rm` container with read-only task snapshots (`/input/*:ro`), explicit budgets (`--cpus 2`, `--memory 4g`, `--pids-limit 256`, wall-time cap), and host loopback gateway mapping via `host.docker.internal` without writing credentials to disk.
- **Output root**: keep raw benchmark runs under ignored `work/bench-<task>-<tag>/` directories; never commit raw transcripts, credentials, private URLs, or host absolute paths.

## Workflow

Read [protocol-rules.md](references/protocol-rules.md) before launching a new experiment, [fault-injection.md](references/fault-injection.md) when selecting a boundary event, and [review-rubric.md](references/review-rubric.md) when grading runs.

### 1. Lock the iteration brief

Before running any container, confirm and state six facts:

- **Task ID & family** (for example `base-r-airquality` for `result-change-and-method-rationale`, or a second task for `partial-or-failed-recovery`).
- **Single capability removed** in `Rho-ablation` (`task.json` -> `capabilityRemoved`), holding data, model, permissions, Rho version, prompt, timeout, and domain check identical.
- **Single declared fault** (`session-boundary`, `partial-output`, `concurrent-edit`, or `lost-acknowledgement`).
- **Run count**: always run a `--runs 1` smoke pass first; expand to `--runs 3` or more only after confirming the image, gateway, ablation boundary, and domain check all work cleanly.
- **Resource budgets**: CPU, memory, PID limit, and wall-time minutes.
- **Stop / change-course condition**: what observation would invalidate the fixture or capability isolation.

### 2. Verify Docker and build the pinned image

Check that Docker/OrbStack is running, then build or inspect the pinned image:

```sh
node .claude/skills/rho-benchmark-runner/scripts/build-image.mjs \
  --rho-version 0.5.12 \
  --claude-version 2.1.337 \
  --tag rho-bench:0.5.12
```

Record the printed image `id` and `architecture`. Do not silently switch container images between `full` and `ablation`.

### 3. Run the isolated benchmark (smoke first, then pilot)

Run `full` and `ablation` through the host orchestrator:

```sh
node .claude/skills/rho-benchmark-runner/scripts/run-benchmark.mjs \
  --task base-r-airquality \
  --conditions full,ablation \
  --runs 1 \
  --fault session-boundary \
  --model "westlakehpc/deepseek-v4.1-flash[1m]" \
  --out work/bench-base-r-airquality-smoke
```

For multi-run pilots after smoke passes, increase `--runs` (for example `--runs 3 --concurrency 2`) into a fresh output directory.

### 3b. Run public BixBench A/B trials (`claude-only` vs `claude-rho`)

To test non-interference, cost/latency delta, and reviewable-artifact differences on public BixBench capsules (from `../rho-bio-eval`) using the same pinned image and model:

```sh
node .claude/skills/rho-benchmark-runner/scripts/run-bixbench-ab.mjs \
  --capsules bix-18,bix-51,bix-41 \
  --runs 1 \
  --arms claude-only,claude-rho \
  --model "westlakehpc/deepseek-v4.1-flash[1m]" \
  --concurrency 2 \
  --out work/bixbench-ab-pilot
```

Keep BixBench question text and `.gold.json` strictly inside ignored `work/` (never commit canary material into tracked files), and do not report statistical significance below 10 capsules × 3 runs (`rho-bio-eval/docs/RHO-MEASUREMENT.md` §7).

### 4. Inspect actual artifacts and complete task-level review

Do not rely solely on `summary.md`. For every `run-k`:

1. Check `result.json`: confirm `endpointStatus`, `modelsObservedInTranscript`, `seedingLog`, `limitsHit`, and `processMetrics`.
2. Check `domain-check.json`: inspect every deterministic check and `reproducibility.matchesExpectedV2`.
3. Read `result.json`'s `answer`, `fault-injection.json`, and `project/` outputs directly.
4. Fill in `review.template.json` (saving completed judgment in `review.json`) using [review-rubric.md](references/review-rubric.md). Prefer blind review when grading open-ended explanations (`changeRationaleAccuracy`, `provenanceCompleteness`, `unsupportedClaimPresent`, `uncertaintyRetained`) by hiding condition labels during scoring.
5. Record open issues and limits in `unresolved.md`.

### 5. Validate evidence completeness and secret hygiene

Run the automated directory auditor on every completed benchmark folder:

```sh
node .claude/skills/rho-benchmark-runner/scripts/validate-benchmark-dir.mjs \
  work/bench-base-r-airquality-smoke
```

Fix any missing evidence file, model-pinning mismatch, or leaked secret/host path before reporting results.

### 6. Update research ledger (only when reporting a completed pilot)

- Append a sanitized summary entry (no raw transcripts, tokens, private URLs, or host paths) to `research/rho-evaluation/run-log.jsonl` when recording a milestone pilot.
- Never promote a mechanism claim in `research/rho-evaluation/claim-register.csv` from a single run or a single task family; follow the gate in `docs/M5-RESEARCH-PLAN.md` (direction must repeat across two task families and not be explained by single failures or turn limits).
- Re-validate the research package whenever `research/rho-evaluation/` changes:

```sh
python3 .claude/skills/rho-research-evaluation/scripts/validate_research_package.py \
  research/rho-evaluation --strict
```

## Non-negotiable guardrails

- **Task-level unit**: one complete handoff-and-recovery run is one sample; never count clicks, turns, or tool calls as independent samples.
- **Preserve honest endpoints**: keep `completed`, `partial`, `abandoned`, `unknown`, and `failed` as distinct categories.
- **No silent retries**: a timeout, permission stop, or lost acknowledgement must never trigger automatic re-execution under a new identity.
- **Separate evidence layers**: never deduce researcher usability or general scientific benefit from Stage 1 container runs.
