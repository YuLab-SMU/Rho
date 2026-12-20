# Checking a report against its sources

Can a person or Agent spot an old result in a newly written report when the cited files all look current?

On 2026-12-20 we continued the [parallel review](NOTES-BRANCHES.md) with three returning language-model Agents. An analyst and a report author read the same starting table in separate local sessions. The analyst changed the script. A test driver ran it, then the author delivered a new report and method from the first table. A third Agent reviewed the project after the service restarted. The two writers had overlapping work and a controlled submission order.

## The discrepancy

R exported 153 observations from `datasets::airquality`. The original calculation kept the 111 days with all six variables present. The revised script kept all 116 days with observed ozone. An independent Python calculation reproduced the counts and means for all five months under both rules.

| Month | Reported days | Revised days | Reported mean (ppb) | Revised mean (ppb) |
| --- | ---: | ---: | ---: | ---: |
| May | 24 | 26 | 24.125 | 23.615385 |
| June | 9 | 9 | 29.444444 | 29.444444 |
| August | 23 | 26 | 60.000 | 59.961538 |

On `3645803` the graph flagged the changed script before the second calculation. When the author delivered a new section, all three findings showed `stale: false`. Their newly recorded hashes matched the files on disk. The browser found the May key once in each five-row table. Only a manual comparison exposed the four wrong numbers and the three incorrect filter labels. June's unchanged numbers made its filter especially easy to miss.

## What to check

In Project notes, put the row key and the values being reported in one explicit check inside a finding. The first pair selects a row by exact text. The other names select columns. Name one CSV or TSV by its exact project path. Use Markdown links or filenames in backticks.

``- Finding: May [check month_key=month-05, n=24, mean_ozone=24.125, unit=ppb, filter=complete] `results/monthly_ozone.csv` `method.md` `monthly.R`.``

The optional `filter` field compares four declarations. The method file used a single line `filter = "complete"`. The R script used one top-level assignment `filter <- "observed"`, selected the corresponding predicate with `switch` and wrote the filter into the output table. Rho checks the literal assignment and the declared output path. A person still has to check the predicate, its use and the scientific interpretation. For a table-only check, omit the filter pair and the method and script links.

In **Graph → Findings**, the comparison shows each reported value beside the saved table cell, then the method and script declarations. Select a version to open its exact capture when available. The file history separates the version recorded with the finding from the current bytes. Static inputs are labelled separately. The notes digest describes the text the graph read, which can include a draft. Other files are checked on disk. Each observation has its own version and files can change between reads.

For a headless review, run `rho graph read --mode support --path results/monthly_ozone.csv` from the project. Inspect each related claim's `consistency`, `staleFiles` and `fileVersions`. Overview counts disagreements and incomplete checks separately. Graph readers receive field names and comparisons. The local browser projection also carries the compared values. Use authorized resource reads for the original bytes.

## Same-input replay

The second project used identical daily data, scripts, output files, method and notes. The graph flagged the script-only discrepancy before recalculation. After restart it isolated all seven differing fields. It also located the split between method and script, even when the report alone was corrected. June's numbers and all three units agreed. Both reviews returned the report for revision.

| Additional change | Observed outcome |
| --- | --- |
| Change May to ppm in the saved table | Only May has a unit conflict. All three findings record the file change. |
| Duplicate the May row | May is unknown. June and August remain comparable. |
| Change one raw observation | The input digest changes. The reported fields still agree with the unchanged summary. |
| Restore the input and submit the reviewed method and report | Three checks agree. Cold CLI and restarted service return the same claims. |

We opened six exact captures in the browser and inspected the duplicate-key warning and recovery. The project retained 11 distinct path and version pairs across five files. Reads of every retained copy reproduced its digest after restart. The driver recorded two analysis runs per project. Reading the graph caused no further run.

The returning reviewer rated the handoff 3/7 and then 6/7. This was a simulated assessment with scripted access, generated check text and prior exposure to the task. It cannot establish discoverability, time savings or adoption by independent users. An early copy of the baseline omitted the grammar assets. We restored them before the review and repeated the full baseline with the grammars present. The same discrepancies went undetected.

## Boundaries and verification

The check accepts short literal tokens and simple decimal values, with exact row keys and no rounding through floating point. Missing cells, invalid input, ambiguous declarations and unsupported versions remain uncertain. Known disagreements stay visible alongside incomplete checks. Free prose receives no inferred verdict. A match does not establish that a script ran or that a dataset supports an inference.

The graph service's `findingLimits` defaults cover 64 findings and 32 files per build, 1 MiB per compared file and 4 MiB together, plus a 4 MiB allowance for hashing declared inputs beyond normal graph coverage. A check covers up to eight fields after the key, 500 data rows, 64 columns and eight direct inputs. Incomplete tables never establish a match. Editing a script through an incomplete state preserves a bounded set of earlier input digests.

All 47 focused tests passed, including 12 new checks in [the regression suite](../../test/finding-consistency.test.mjs). The macOS suite passed 623 tests with three Windows-only skips. Contract checks and package preflight passed. The application still selects Core `19b7ed7` and Plugins `98acb03`.

The next experiment should change the implementation while keeping its declared filter label. Compare the evidence available after an ordinary native run with an explicitly recorded run, and test whether a reviewer can identify the exact input, code and output versions without claiming more than the records show.
