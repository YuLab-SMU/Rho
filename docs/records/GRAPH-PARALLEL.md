# Five sessions and one handoff file

2026-12-29 · Chrome on macOS · Two disposable projects

Three people or Agents can all see a change to a file. How can the next
person tell which attempts failed, find the command that ran and continue
the work? We repeated the [file map exercise](GRAPH-HANDOFF.md) with
concurrent work and an explicit version check in the project.

## Who took over

Five distinct Codex sessions ran through Rho's ACP connection in each
project. A driver started the sessions and assigned the work. Each Agent
chose and executed native commands. The input was the 153 rows of R's
`datasets::airquality`. The threshold of 80 was a counting convention.

- A wrote monthly counts and means, B identified dates with an ozone
  value and another missing field, and C counted values above 80 and
  calculated maxima. They wrote separate CSVs and submitted their findings
  to the same `handoff.md`, each initially expecting version 0.
- D joined the three tables and appended the handoff for the chart. E
  independently checked the data and wrote `audit.md` alongside D's work.
- A second turn in an existing session read the handoff, report and audit,
  then plotted the counts in `counts.png`. In both projects the five monthly
  rows matched an independent calculation. Keeping all measured days gives
  116 observations. Requiring every field gives 111. Only May and August
  differ. The reporting convention remains a decision for the author.

The project's own `publish.py` waited up to 50 seconds for the three initial
requests. It checked the expected version under a short file lock and
replaced the file atomically on a match. A stale request exited 3 without
writing. Each caller could reread and try again. The script retained a log
and revisions 1 through 4 for comparison. Graph reads its existing scoped
records. The script's locking and version checks apply only to this demo.

| Recorded fact | First project | Second project |
| --- | --- | --- |
| Overlap of A, B and C turns | 30.532 s | 37.423 s |
| Overlap of D and E turns | 33.221 s | 31.120 s |
| Accepted revisions in order | C → B → A → D | A → C → B → D |
| Stale attempts | B once, A twice | B twice, C once |
| File records / disk observations | 22 / 5 | 24 / 5 |
| Chart turn | A | B |

The overlap is the intersection of recorded turn intervals. It includes
waiting. In both runs D and E recorded the same disk timestamp for the
last revision. Five observations therefore accompanied four writes. The
project log identifies the writers here. A path or a shared timestamp alone
cannot establish authorship, causality or a common file version.

## What changed on screen

We reopened the **same completed first project** on `350c74e1` and the
revised client. The earlier map opened on `.sync/events.jsonl`. Four
cards appeared around a large file tile. The fifth session required a page
change. The three stale calls looked like other mentions. Locating one
and reopening the map reset the file choice.

The map now occupies the graph pane. Files explicitly referenced across
more sessions rank first, then session and record counts break ties.
All five sessions appeared together for `handoff.md`. Timeline shows the
two visits in the chart session separately. Connections shows file links
without a direction or inferred transfer. The live reader identifies the
conversation alongside the Agent and update kind.

The ledger puts a completed command at its recorded outcome time and keeps
the underlying path timestamp. Three linked failures show their retained
error text. Session issues also lists E's rejected operation, marked as
unlinked to this path. Selecting a failure opened the recorded `STALE`
output. Reopening the map retained the file and record. Back and Escape
returned to the previous graph without executing work.

The 390 px pass exposed overlapping error targets. Nearby records now share
a count. Selecting a group with issues first visits an issue, then cycles
through the records. The first tested group yielded three distinct records.
The ledger keeps every individual entry.

## Verification and limits

- The live captures used separate projects. In a second observer of the
  second project, the selected record stayed fixed as the list grew from
  3 to 15 entries, and in a later window from 15 to 23. Live capture preceded
  the final narrow-screen grouping and shorter reader title.
- Scripted Chrome checks at 1440 × 960 and 390 × 844 in Chinese and
  1050 × 720 in English dark mode covered both views, stepping, play/pause,
  source navigation, file switching and focus return. These are browser
  observations. No user study or Windows desktop run was conducted.
- An initial CLI selection returned `model_not_found` inside three completed
  turns with no deliverables. We excluded that attempt, selected the working
  local Codex CLI and required files and revisions before continuing.
- The second project's final request to A was refused twice because the
  session was open in another Codex process. Both replies explicitly
  confirmed nothing was sent. We left the holder untouched, checked the
  turn count and absence of an output, then assigned B a separate follow-up.
  An unsent request has no turn in Graph. The dispatch log preserves this gap.
- Application build, pack check, contract checks and 83 Graph, work-graph
  and translation tests passed. The [previous push](https://github.com/YuLab-SMU/Rho/actions/runs/52581367404)
  passed its Windows, Linux, documentation and scope jobs.
