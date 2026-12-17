# From finding a file to reviewing a version

2026-12-16 · Chrome 158 on macOS · Local disposable projects and an owned R session.
See the [current status](../STATUS.md) and the [browser guide](../FRONTEND.md).

## What happened

The starting task was to check a Wednesday count against a note, keep a question
on the right result and continue after a change. An independent simulated review
used six images under four conditions. All four found both planted faults and
none reported that fault in either clean control. No condition had a unique
confirmed finding. Planted faults do not count as product defects. A second pass
recorded predictions before revealing the next state. A pair from different
projects was excluded and navigation was replayed within one project.

| Observed in the browser | Cause and change | Replay |
| --- | --- | --- |
| Searching for Markdown showed an R editor. Opening and returning left keyboard focus on the page body. | The filter searched serialized metadata and the card always used its first preview. The matched entry now drives the label and view. Focus is restored when the destination mounts. | Markdown, data flow, kernel.session, PreToolUse and a miss. Clear focused the input. Enter focused the heading and Back returned to the filtered card. All 13 detail headings opened in view. |
| The command palette admitted text from the page beneath it. | The translucent fill is now opaque in the active theme. | Read the file match on light and the Review command on dark. Enter opened the selection. |
| With a note and table open at 1024 px, the Files pane was 100 px wide and its text input had zero width. The last filter was out of sight. | The controls competed for one row and the filters scrolled horizontally. They now wrap and use a labeled select in a narrow pane. | Input widths changed from 0 to 76 px at 1024 and 27 to 91 px at 1360. Typed a miss and a Chinese filename, cleared it, filtered by Notes and restored all files. |
| Empty Review required a saved version without a route to obtain one. Opening a second table and immediately choosing Review could pull the page back to Studio. | Review now offers Browse files when capture is available. A late placement no longer overrides a newer navigation. | Opened CSV from Files and held the second placement response until Review was visible. Review remained active. A session without Annotations explained the missing capability before editing. |
| Two result cards and an unselected picker gave no indication of the draft target. Re-selecting a result opened another draft. | Annotations retains the editor, marks the selected card and names the path and version both before and after saving. | Repeated a choice, switched files and versions, then read back the Unicode question and exact resource. A same-path replay kept the question on the earlier count of 35. |
| A direct Agent reply appeared above a message saying the review had not been sent. | A direct reply, a frozen-context read and an explicitly linked response are reported separately. | A local test client attached the later count of 51. The requested change applied only to that version. Evidence preview listed the absent code and conversation links. |
| Running an old command cleared an unrelated correction in the prompt. Two controls named Run again behaved differently. | Console now offers Edit command for preparation and Run again for immediate repetition of a person's command. Only the submitted prompt can be cleared on acknowledgement. | Expanded a missing-file failure, loaded it without execution, corrected the path, repeated the original and ran the intact correction. The output matched the file. |

## Narrow Agent panel

The [first Linux run](https://github.com/YuLab-SMU/Rho/actions/runs/49967700119/job/154018233441)
reported 20 px of overflow at 390 × 844 after Use in chat. In a timed local
replay the outgoing desktop composer and incoming sheet coexisted. The old panel
moved 20 px past the edge before unmounting. The sheet now replaces the desktop
panel without an exit animation at that breakpoint.

A screenshot also showed an empty-looking prompt with a live send button.
The draft still contained 23 characters. The textarea measured itself before
the dialog opened, leaving 2 px of height. It now waits for a visible width
and measures again on width changes. Eight local samples through 320 ms showed
one composer and no horizontal overflow. Its 47 px input showed both Skill
names. The [Skills regression](../../test/skills-autocomplete-and-ui.test.mjs)
checks both the text and room for a line, alongside the original overflow check.

## Breadth and limits

Both 1440 and 840 px layouts were inspected for every default plugin. The
project gallery mounted 12 views, including a live R table, plot and value.
The HTML reader, keyed-row feedback and Agent note required separate fixtures.
The other listed R object renderer was unavailable in this browser build.
A separate ggplot replay selected one of five points and opened the corresponding
table row with day 3 and count 8. It did not establish that the transient mark
selection had been persisted. A read-only probe with one absent package reported
missing requirements. No packages were installed.
At 390 px the live table and Review were checked separately. A conflicting
disk write left both the external content and the unsaved document text intact.

The optional Semantic figures extension ran in a separate project. A selection
on a synthetic four-tip tree remained highlighted across two layouts. The test
does not cover the enrichment adapter. The shared icon package has no separate
page. Headless evaluation has no standalone browser interaction to rate.

This was an inspection and engineering replay. No human participant was
observed. The results leave first-use comprehension, recovery from interrupted
remote work, screen-reader behavior and other platforms open.

## Repeat the focused checks

After building the selected plugin workspaces, run from Rho with a supported
local browser installed.

```sh
npm run build
node scripts/ci/review-episode.mjs
node --test test/skills-autocomplete-and-ui.test.mjs test/ime-matrix.test.mjs
npm run check:contracts
```

The [browser script](../../scripts/ci/review-episode.mjs) uses a fresh project,
local test identities and read-only shell commands. It exercises the interrupted
navigation, question binding, direct reply, capability loss and input recovery.
The gallery, optional extension, disk conflict and human decision above were
separate local runs.
