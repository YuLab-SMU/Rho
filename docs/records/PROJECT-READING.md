# Reading across project files

On 2026-12-17 we reconstructed three tasks from existing files before opening
Rho. We used copies, a disposable service and an isolated runtime. Three
independent simulated readers tried the tasks in a browser without a tour.
They retried them after the first changes. We inspected the remaining failures
and repeated the affected steps. No human participants were observed.

## Which denominator belongs in the report?

A meeting handoff included seven archived conversations, project notes, a
report, tables, a plot and code. The incoming reader needed to decide which
number to use, show the evidence and leave the next unresolved question.

- The earlier search record said 31,090. The scan contained 30,483 distinct
  keys, with 30,358 full texts and 125 abstract-only records. The available
  evidence did not explain the difference of 607.
- All 97 keys in the public-data list occurred in the strict subset of 429.
  Ten group counts also summed to 97. The chart script used fixed totals.
  Checking membership and arithmetic cannot verify each paper's classification.

At 1440 × 900 the first reader had to reconstruct the topic from a list of
files. The 14 MB scan was refused. A static image suggested an unrelated
table. Opening the Agent panel hid the selected filename.

Overview now groups the question, open work and files cited in each notes
section. Only paths present in the bounded project listing become shortcuts.
The image offers candidates with their reasons, such as a shared mention or
folder. Neither is a provenance assertion. The selected tab stays in view.

The first replay exposed a filter that displayed the old field after typing
the new one. An exact field now selects that column. A missing field prevents
applying the filter. Returning through Overview restored the 125 matches and
the report's scroll position. A keyed comparison of the two lists found 332
additional rows in the larger list. A question kept on a particular version
was readable from another browser without sending it.

## Can I explain the figure?

Running the existing analysis directly and then in the isolated R workflow
gave the same summary. The script counted 1,128 of 30,483 records (3.70%).
The core group in this separate analysis contained 7,130 records, of which
510 (7.15%) met the script's condition.

At 1024 × 820 a fourth column clipped the plot. The first correction still
lost the selected plot when the reader left Studio. Studio now considers the
width of the work area, including the space taken by the Agent panel. Three
or more columns with less than 320 px each default to tabs. People can restore
the split when there is room. The saved composition stays intact. Returning
to Plots and opening the originating cell both worked on replay.

A small linked chart now offers numbered values that select the same row in
the table. Selecting the core group highlighted the 7,130 row. A plot with
only rectangle coordinates discloses that source rows are unavailable.

## Can I teach from this?

The instructor needed to compare section four of a rendered lesson with the
source and then check a set of names on a nine-tip tree. The HTML lesson
exceeded the editor limit. After it opened, navigating away still lost the
place in both panes. A pixel offset alone drifted in the virtualized editor.

A uniquely matching source beside an HTML file can now open with it in a
new workspace. Identical stems offer a reading shortcut without certifying
the build. The editor restores a document position. Both the split and tab
replays returned to the same passage. Some embedded scripts still cannot use
local storage in the sandbox. The lesson text and charts were visible.

The tree's bottom labels were outside a panel with no usable scroll range.
The panel now scrolls. Four selected tips and circular layout survived leaving
and returning. The reader still picked the tree object manually.

## What carries over?

- Documents in this application default to 4 MiB per buffer. CSV snapshots
  use the lower of the Files limit and its 16 MiB CSV limit. Configured lower
  limits still apply. Excess input is refused. Other media retain their own
  limits and ordinary standalone CSV callers retain the 8 MiB default.
- Reading positions are local to the current client. The shell and editor
  each keep up to 64 locations. Recent workspace focus and extension modes
  each keep up to 32 entries. The table reader keeps up to 32 filters of at
  most 1,024 characters for matching versions and views. Old entries expire
  first. Another client starts without those filters.
- At 390 px the activity summary clipped the word “unknown”. We checked the
  wrapped label and its selected state in dark mode. The rules page now keeps
  the rule visible beside an unsent draft. Plugin search shows entry points.
  The optional sclet example reported missing dependencies in the isolated
  library. No packages were installed and no sclet analysis ran.

## Verification

The application build, contract checks, 148 selected application tests, 70
component tests and the browser Review episode passed locally. We reproduced
a timing failure in the old narrow-panel replay. It now waits for the selected
table and explicitly switches back to split view before checking the narrow
Files controls. Three consecutive reruns passed. The generic evaluator also
checked the arithmetic. These checks cover specific actions and displayed
evidence. They cannot establish comprehension, preference or scientific
validity.

See [current status](../STATUS.md) and the [browser implementation](../FRONTEND.md).
