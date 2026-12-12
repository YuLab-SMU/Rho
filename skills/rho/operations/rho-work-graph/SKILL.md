---
name: rho-work-graph
description: Orient on a project's layered work graph, claim freshness and multi-session file lineage before reading transcripts or rerunning scripts.
---

# Layered Work Graph (`graph.read` / `rho_graph_read`)

Before exploring a project with broad `grep` or `ls` commands, or re-running an existing script, inspect the project's shared layered work graph:

1. **First hop (`mode: "overview"`)**: Call `rho_graph_read` with `{}` (or `rho_call` on `graph.read`). Read `paths` (`kind`, `root`, attached `@<sourceId>` `sources`), `topology`, `lines`, `flows`, `staleClaims` and `openTodos` to orient on the project's canonical folder layout, every work line (`l:...`), multi-session conversations (`t:...`), key produced files and any stale claims in `project-notes.md`. Call `project.paths` (or `rho paths --project .`) when you also need source availability (`available`/`missing`/`moved`) or configured remote compute places.
2. **Drill down (`mode: "node"`)**: Pass `nodeId` (`l:...`, `t:...`, `a:...`, `v:...` or `s:...`) to inspect a work line, conversation, message, activity or concrete command step. Follow `nextCursor` when `truncated` is `true`.
3. **Trace provenance & staleness (`mode: "support"`)**: Pass `claimId` (e.g. `c:l:c1:9f3b1a04`) or `path` (e.g. `results/de_genes.csv`) to trace every upstream script, command and input file behind a conclusion or output, and see which step (`changedByStep`) modified a file after a claim was written.
4. **Targeted search (`mode: "search"`)**: Pass `query` (English/Chinese keywords, file names or code symbols) to locate specific claims, files or steps across all sessions.

Keep recorded bases distinct: `reported` (tool call record), `observed` (runtime I/O hook or file snapshot), `named` (command line or static AST constant propagation) and `declared` (written in `project-notes.md`). Reading the graph never starts a Host, kernel or Agent session.
