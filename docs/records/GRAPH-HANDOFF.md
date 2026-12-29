# Following a changed table across three sessions

2026-12-29 · Chrome on macOS · Two disposable projects

A project note still quoted 24 observations in May and 23 in August.
A new table gave 26 for both. Which conversations mentioned the change,
and what did the person writing the caption still need to decide?

## The work behind the graph

We started from the [Studio ozone exercise](OZONE-REVIEW.md). In each
empty project we ran `Rscript --vanilla ozone.R complete` with the repository's
`scripts/ozone-review/ozone.R`, copied the monthly table to
`results/baseline.csv` and kept the original counts in the note. Three
separate Codex conversations used the local ACP connection. The driver
started each handoff after the previous answer and required file arrived.

1. The first conversation ran `Rscript --vanilla ozone.R ozone` and wrote the
   differing rows to `results/changes.csv`.
2. Another conversation checked the dates from R's `datasets::airquality`
   and wrote `review.md`.
3. A read-only caption check compared the script, chart and review and
   raised a question about the inclusion rule.
4. A follow-up in the second conversation checked the denominators again.

The two runs produced byte-identical change tables. An independent R check
found that May 6 and 11 and August 4, 5 and 6 lacked only `Solar.R`. The two
months together went from 47 to 52 observations. Across all five months the
counts went from 111 to 116. The choice of inclusion rule remains open.
Neither run changed the original note.

## What changed in Graph

On `2b1f235d` the overview hid the read-only line. The file history contained
six records. One was a disk change and five were path mentions. Two fell in
the same second. Counting those entries as six reads or six handoffs would
misrepresent the work.

The file map groups these records by conversation, including the read-only
one. It keeps the file in the middle and gives each conversation a number
shared by its card and record rows. Selecting a row changes the highlighted
link and shows the source action. Playback steps through recorded events in
order at a fixed interval. The line style distinguishes an observation, a
mention and a report or declaration. Position and distance have no measured
meaning. No direct transfer, writer identity or identical file version follows
from a common path.

The first run retained four refused calls across those conversations. The
map lists them separately from file records. Following one opened a step
called “Ran”. Its neighbor had the same label. Both now show the tool name
and outcome. At 390 pixels the inspector covered the neighboring step, so we
added links within the same turn and tool. The visual read at 12:39:33 was
refused and a later one returned at 12:39:41. The records do not establish
that the arguments matched or that the intended check passed.

## Replaying the same record

We used the same completed first project and selected Plugins `0c167fc`
for both web builds. In each window we searched for `changes.csv`, pressed
Enter and measured the intersection of the search list and inspector
rectangles as a share of the inspector. Before the change, Escape was
needed to dismiss the list. Afterward an arrow key reopened it.

| Chrome viewport | Covered before | Covered after | History rows before and after |
| --- | ---: | ---: | ---: |
| 1440 × 960 | 63.2% | 0% | 6 |
| 1050 × 720 | 59.3% | 0% | 6 |
| 390 × 844 | 50.9% | 0% | 6 |

The last row opened the same native step in each pair. Chrome also exercised
pause, switching to the review, revealing the hidden line, navigating from
the refused call to the later return, and closing with Escape. Focus returned
to the opener. We checked Chinese light and English dark views. No page errors
or calls to start or send a conversation, run a kernel or save a document
appeared during these navigation checks. Automatic note synthesis was off.

## Live observation and limits

With a live reader open, the first run showed 43% and then 32% zoom.
Graph now frames current work in the space beside the reader when the
whole graph would shrink too far. This can leave other lines offscreen.
Manual navigation takes precedence. During a second live run the sampled
frames with the reader open showed 100%. That run produced five records
for the same path and three refused calls. Its activity and timing differed.
Only the search comparison held the underlying record fixed.

We retained the two real-session recordings, controlled browser captures
and exported task files locally. Chrome interaction was automated. The
sessions took turns, so the exercise does not measure simultaneous writes,
large groups or usability with observed participants.

The [preceding build](https://github.com/YuLab-SMU/Rho/actions/runs/52562303538)
passed Linux tests, documentation and the Linux and Windows figure checks.
The Windows test job and both macOS jobs were cancelled. Packaging did not run.
