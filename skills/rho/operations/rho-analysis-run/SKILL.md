---
name: rho-analysis-run
description: Run long R and Python analyses so interruption preserves outputs, uncertainty and continuation state.
---

# Rho analysis run

A whole analysis has to survive interruption. Rho keeps no step cap and no wall time
by default, and a long analysis may still be stopped by the person or by the Agent
client, so write results as you go instead of holding them until the end.

1. Spend calls on the analysis, not on discovery. Pre-cached core operations (`kernel.run`,
   `kernel.read`) can be called directly in 1 step via `rho_call({ operation: "kernel.run",
   input: { language: "python", code: "...", changeId: "step1-load" } })` without repeating
   `rho_index`/`rho_resolve`. For any other operation, resolve once and reuse the verified
   contract across sessions of the same project and profile. In the runs behind this Skill
   one Agent spent 36 capability.index calls in a single analysis and ended with only its
   quality-control table written.
2. Do not guess what a result reference contains. Oversized replies include an inline
   `preview` (cell state, errors and tail text output) alongside the retained `ref`, and
   a missing `rho_read` pointer reports `availableKeys`. Check the preview first and page
   only the exact path you still need.
3. Nothing wakes you later. No monitor, timer or event resumes your turn: a cell still
   running when you stop is left running for nobody, and ending your reply is not
   proof the analysis finished. Pass a waitMs long enough for the slowest step (a
   normalisation over 90,000 nuclei can take many minutes), or read the cell with
   kernel.read in your own next call.
4. Load once, build on it. A session keeps what a cell defines, so read the data in one
   cell and derive in the next. When exploring directories with multiple raw workbooks or
   compressed tables (e.g. >=5 `.xlsx`/`.rds`/`.tsv.gz` files) or heavy scientific stacks
   (Bioconductor/tidyverse), load them once into a live `kernel.run` session (or consolidate
   them once on turn 1 into a compact `.parquet`/`.tsv`/`.rds`/`.pkl` cache) instead of
   cold-parsing spreadsheets across repeated shell probes. Local sessions stay alive across a normal Rho service
   restart, and stopping an idle local session (or calling kernel.checkpoint after an
   expensive preprocessing or modeling step) saves serializable objects within the
   checkpoint budget so the next session restores them; oversized values, external
   handles and remote sessions are not checkpointed, so still keep a script that
   rebuilds what matters.
5. Prefer a few large cells to many small ones, and keep each short enough to finish. A
   cell that hangs costs time: interrupt it with kernel.interrupt and continue with the
   part that is cheap to redo.
6. Draw figures when the question or visual diagnostics call for them, using an explicit
   device (`png()` / `dev.off()` instead of a blocking `ggsave` in a shared session).
   Skip decorative figures for purely tabular or scalar checks, and avoid re-reading your
   own large PNG outputs unless checking for layout defects.
7. Write each file once, complete, and save it to disk before you rely on it. Pick one
   primary execution surface per step rather than running the same computation in both a
   shell and a live kernel: run via `kernel.run` (`source()` in R, `exec()` in Python)
   when preserving in-memory session state or mark-by-mark Notebook figures, or run a
   one-shot CLI script directly when no live session state is needed.
8. Check packages in one call, and do not install into a temporary library. Name what is
   missing, and when you substitute a gene-set source or an annotation build, say so
   beside the result, because that choice changes the numbers.
9. Say what did not reproduce, and why. Only when a choice (a threshold, direction or
   model) is genuinely undefined or ambiguous, name it and compute cheap alternatives
   beside your main result instead of tuning until it fits; when the specification is
   explicit, execute it directly.
10. Batch updates to `project-notes.md` at natural milestones and before finishing, and
    report the state you actually reached (which outputs exist on disk, which cell was
    still running, and what a stopped turn left behind).
