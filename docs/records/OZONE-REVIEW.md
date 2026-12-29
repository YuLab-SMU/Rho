# Checking a changed number in Studio

2026-12-29 · Chrome on macOS · Disposable Ozone review project

A note said May had 24 observations and August had 23. Could someone
check both numbers, find the same bar on the figure and return to a pending
question after other work arrived? We ran the task with the original browser
build from `50de0bda` and then with the changes below, using the same R script
and input data. The baseline selected Plugins `26f67d1`. The first comparison
used Plugins `64b345e`. We repeated it with `0c167fc` after checking the dark theme.

## Which 24 changed?

The first run kept complete rows across all variables in R's
`datasets::airquality`. After the project recorded the finding, a second run
kept every row with a recorded ozone value. June, July and September stayed
the same.

| Month | Count before | Count after | Mean before (ppb) | Mean after (ppb) |
| --- | ---: | ---: | ---: | ---: |
| May | 24 | 26 | 24.125 | 23.615385 |
| August | 23 | 26 | 60 | 59.961538 |

The median of the five monthly counts also moved from 24 to 26. Graph now
identifies a column summary without matched rows. Both `month` and `month_key`
were unique. Previously the comparison accepted a choice and the note review
discarded it. The table now passes the selected key to review. Review checks
both complete snapshots for a one-to-one match and respects a declared key.
Partial tables and tables above 500 rows still require manual review.

At 1440 and 1050 pixels wide, the comparison needed 533 pixels inside panes
of 365 and 315 pixels. Grouping changes by month brought the content widths
down to 365 and 315. Both means and both counts were visible alongside the
original note. Changing the key discarded the proposal. Changing the CSV
while the preview was open blocked application and left the note untouched.

In the Obsidian theme at 315 pixels, the last digit of each negative change
wrapped onto another line. The dark orange text came from a light-theme
fallback. Sizing columns by content, keeping numbers together and using the
theme’s amber text kept both differences on one line. The approximate contrast
of the text against the tinted row rose from 2.3 to 10.1. We measured the
rendered lines of all four differences as well as the scroll width in both
themes. Longer unbroken numbers can still require horizontal scrolling.

With a neutral sentence we applied four numeric edits and compared the saved
Markdown byte for byte after reload. The original sentence specified the old
filter. We cancelled that preview, edited the method and numbers together and
reopened the note. The stale finding count went from one to zero. That check
only establishes which file version the note references.

## Which bar is the question about?

May, July and August each showed 26. We marked May at 37.5% in the 1800 × 1100
PNG. After reopening the pin, the original 100% button showed July and the
May region left the viewport. The toolbar now follows the selected region on
the same image version. Wheel zoom retains its pointer anchor.

The selected region stayed in view through 100%, 60%, Fit, reload and 100%
again. Each normalized coordinate varied by less than 0.002. We then
replaced the file with the earlier chart. The pin now identifies an earlier
image before opening. Its text survives and its location is explicitly
unverified. The test waits for the image and overlay to align before measuring.

We also drew the same data at 4252 × 5032, the dimensions in the feedback.
The May region stayed inside the viewport at two of seven checkpoints before
the change and all seven afterwards. At 200% the note covered the top of the
region. Dragging its author label moved the card up 156 pixels with no change
to the rectangle. With Ctrl and the wheel, the image point under the pointer
shifted by about 0.45 CSS pixels when going from 60% to 79%.

[Linux CI](https://github.com/YuLab-SMU/Rho/actions/runs/52556356911/job/162611957007)
found a second copy of the note text in the sidebar during the Studio note
test. Waiting for the sidebar preview reproduced the ambiguous match locally.
The test now checks the text and folds the note inside the open sticky note
article. The same timing and all seven focused note checks passed in Chrome.
[The next run](https://github.com/YuLab-SMU/Rho/actions/runs/52559210279)
passed the Windows and Linux jobs before the table styling follow-up.

## Who needs an answer?

A local ACP test process tried to read a missing `may.csv`, read the actual
monthly file and asked whether to replace only the numbers. Another checked
the figure. Studio showed one pending choice and one active session. With
14 more recent sessions following the first request, the original activity
bar showed six active sessions and lost the pending question. The same limit
of six detailed reads now prioritizes known pending choices and shows 6/15.
Editor focus stayed put. Enter opened the original question.

The process reported 810,000 tokens used out of 1,000,000. Studio showed
190,000 available and explained that the compaction trigger was unknown.
When the process stopped reporting a capacity the accessible label also
reported it as unknown.

After keeping the original wording, replay could previously skip the failed
read. We selected the new issue button with the keyboard and verified that
the cursor landed in the receipt's second. End returned to the present.
There was one original turn, one unsuccessful read and one returned read.
Replay sent no new prompt, choice, kernel run or document edit or save.
The unsuccessful read adds no input dependency to the graph.

## Initial load and connection details

[Linux CI](https://github.com/YuLab-SMU/Rho/actions/runs/52554970192/job/162606982311)
measured 768,148 bytes of initial JavaScript on `52785bf2`. We reproduced the
148-byte overrun with `npm run check:pack`. The connection drawer loaded
its external Agent details with the initial entry even when closed.
Keeping the live summary available and loading those details on demand
reduced the measured total to 763,204 bytes. The original 750 KiB limit
and the 250 KiB gzip limit both passed. In the same project, Chrome made no
request for that module on entry, one on opening the drawer and no further
request after Escape and reopening.

## Repeat the exercise

With the selected components, dependencies, a capture browser and Rscript
available, run from the Rho checkout.

```sh
npm run build
node scripts/ozone-review/run.mjs
node scripts/ozone-review/run.mjs --record --crowded --dark
```

Each command that runs the exercise creates a fresh project under
`work/ozone-*`. It retains the project files, screenshots, `checks.json`
and optional WebM. It closes its own service and removes its service state.
The default run uses two sessions. The crowded run raises the connection
and running limits to 15 for that service alone. The `--dark` option selects Obsidian
in the disposable browser context. Both runs passed.

The R calculations, files, application service and browser interactions
were real. The local peer scripted timing, usage and the choice. No live
model was called. These observations cover the exercised paths. They do
not measure comprehension or model performance. The focused application
checks passed 101 tests and skipped one Windows-only check on macOS.
The plugin checks passed 30 tests.
