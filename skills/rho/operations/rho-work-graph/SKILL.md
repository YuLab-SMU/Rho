---
name: rho-work-graph
description: Orient on a project's layered work graph, claim freshness and multi-session file lineage before reading transcripts or rerunning scripts.
---

# Layered Work Graph (`graph.read` / `rho_graph_read`)

Before exploring a project with broad `grep` or `ls` commands, or re-running an existing script, inspect the project's shared layered work graph:

1. **First hop (`mode: "overview"`)**: Call `rho_graph_read` with `{}` (or `rho_call` on `graph.read`). Read `paths` (`kind`, `root`, attached `@<sourceId>` `sources`), `notesIndex` (tail offset & section `[Lstart-Lend]` ranges in `project-notes.md`), `openNotes`, `topology`, `lines`, `flows`, `staleClaims` and `openTodos` to orient on the project's canonical folder layout, every work line (`l:...`), multi-session conversations (`t:...`), key produced files and any stale claims in `project-notes.md`. Call `project.paths` (or `rho paths --project .`) when you also need source availability (`available`/`missing`/`moved`) or configured remote compute places.
2. **Drill down (`mode: "node"`)**: Pass `nodeId` (`l:...`, `t:...`, `a:...`, `v:...`, `s:...`, or `note:<annotationId>`) to inspect a work line, conversation, message, activity, full retained command output of a step, or an open sticky note thread (including bound `resource`, `expectedVersion`, `replyTo` and anchored table rows). Follow `nextCursor` (including `text:<offset>` on long answers) when `truncated` is `true`.
3. **Trace provenance, staleness & input-data scope (`mode: "support"`)**: Pass `claimId` (e.g. `c:l:c1:9f3b1a04`) or `path` (e.g. `results/de_genes.csv`) to trace every upstream script, command and input file behind a conclusion or output, see which step (`changedByStep`) modified a file after a claim was written, and inspect `unlinkedInputData` (raw workspace data tables outside that lineage — distinct from byte-freshness `stale`).
4. **Targeted search (`mode: "search"`)**: Pass `query` (English/Chinese keywords, file names, sticky notes or code symbols) to locate specific claims, notes, files or steps across all sessions.

Keep recorded bases distinct: `reported` (tool call record), `observed` (runtime I/O hook or file snapshot), `named` (command line or static AST constant propagation) and `declared` (written in `project-notes.md`). Reading the graph never starts a Host, kernel or Agent session; do not scrape `.rho/` or `~/.claude/projects/` internal files directly.

## Check a reported result

A finding can include one explicit row check in `project-notes.md`. Put the
exact row key first, followed by the reported values using the table's column
names. Link one project CSV or TSV. For example, a Key results item can read

```md
- Finding: May [check month_key=month-05, n=26, mean_ozone=23.615385, unit=ppb] [table](results/monthly_ozone.csv).
```

To compare the filtering rule too, include `filter=observed` in the check,
link one Markdown method and one R script on that line, and use the same
field name in the table. The method needs a single line such as
`filter = "observed"` and the script needs a single top-level literal such as
`filter <- "observed"` and a declared write to the table. Use the project's
actual rule and values.

Look for `counts.conflictingClaims` and `counts.uncheckedClaims` in overview.
Read the finding's `consistency` in support. Inspect `fields`, `declarations`
and `problems` even if `stale` is false. A match covers only the specified
fields and declarations. Use `fileVersions` and `consistency.notesSha256`
to locate exact captures through authorized resource reads. Keep ambiguous
rows and missing evidence open. Script declarations alone cannot prove which
code ran or establish that the conclusion is sound.

## Trace a checked output

Use `graph.read` with `{"mode":"support","path":"results/monthly_ozone.csv"}`
or the finding ID. With `action.lookup` and `resource.list` grants, inspect
`execution.matches` for managed outputs with the same full SHA-256. Follow
the request ID and compare the run script and input versions with the current
ones. Treat missing or truncated evidence as incomplete. Several runs and
native copies can share the same bytes. Keep the working copy's writer open.

For a completed managed R run, `artifact.check` records checked output versions.
Read `action.lookup` for the retained `evidence`. The source digest covers the
script, while the code digest covers what Core received. An optional
`RHO_EVIDENCE_V1` line on stdout can supply the script's own runtime and
input read report when the checker has `action.output`. Report a conflict
if those reads differ from the supplied versions. An argument alone leaves
the read unknown. Never resubmit an analysis to fill in a missing record.

## Inspect an observed R run

For a new, authorized `r.execute` where the script supplies no dependency
report, the caller can include an optional field in its input.

```json
{"observeDependencies":{"publicSettings":["RHO_PUBLIC_DIGITS"]}}
```

Use an empty array for no settings. Only list nonsecret public names. Values
with few possibilities can be guessed from their digests. The monitor adds
an R search path entry and a final stdout line. Check that the script can
tolerate that. Never enable monitoring by retrying a different request.

After `artifact.check` by a caller with `action.output`, look for
`evidence.observation` and the matching graph entry's `observation`.
`report: "unknown"` still describes the script's own report. Check the
observed input positions against the supplied hashes. Follow the file or
Rscript child digest to a captured version. The default observer sees newly
loaded packages still present at exit. Qualified calls and child internals
can go unseen.

If the work needs child evidence and can tolerate changes to R startup
flags and tracing, set `followRscript: true` inside `observeDependencies`.
This follows selected synchronous `Rscript --vanilla` calls through three
levels. It can also capture a namespace before unloading. Compare each
`via` chain in order from the first child to the immediate caller. Match
the chain, kind and name together. A missing path, an unloaded package
without a version or a different chain cannot establish a removal. Treat
missing evidence as unknown, even if the output changed.

For a trusted project package at a fixed version you can also select
public top-level library directories and exported functions on a new run.

```json
{"observeDependencies":{"publicSettings":[],"followRscript":true,"packages":[{"name":"projectStats","libraries":["primary","backup"],"functions":["adjust"]}]}}
```

Check the caller chain. `function` fingerprints the selected R function
on entry. `library` records the selected directory name in `version`.
`native` identifies the same-named loaded binary sampled at load and
first selected entry. Neither the called native routine nor captured
values are established. Tracing can change execution. Check an ordinary
run and keep changes distinct from causes.

## Compare runs with the same script and arguments

Start from a checked output. Read `execution.comparisons` in acceptance order.
Each pair names two requests and output versions at one output path. Check
`outputChanged` independently of `changes`. Compare a reported file with
the matching capture, a package version with its optional code digest and
a nonsecret setting with its digest. A setting digest alone cannot tell you
the value. A missing side means unreported. If the output changed without
a recorded difference, say the change is unexplained.

The optional `dependencies` section of the same producer line has three
arrays. Report the project-relative `path` and `sha256` of file bytes used
in `files`, loaded `name` and `version` with optional `sha256` in `packages`,
and selected `name` and `sha256` in `settings`. Use empty arrays for unused
categories. Keep the total within 32 entries. Never log secrets or dump
the environment. Only matching input and output reports qualify.

Check `coverage` and each difference's `observed` flag. Both `observed`
and `reported` can miss dependencies. Treat `partial` as incomplete.
A version difference suggests what to investigate. Check the method
against its source before attributing a change to it.
