# Can someone explain what changed?

2026-12-17 · Local Chrome on macOS · [Status](../STATUS.md) · [Browser](../FRONTEND.md)

## Start with the work

A colleague needs to brief a group on a correction after an interruption. What was
questioned? Do the table, figure and written report agree? What still needs a
decision? A fresh computation alone does not answer those questions.

Seven archived command-line trials without Rho reached the recorded revision and
minimal recomputation checks. Two involved PBMC, two lung and three pancreatic
cancer data. In the PBMC trace the operator read the handoff, configuration,
scripts and earlier report, inspected the new inputs, changed the configuration,
recorded a protected output's digest, ran the affected steps and read back the
report. Another trace checked partial work and resumed downstream. These were
Agent trials on prepared corrections. They establish a working alternative for
these cases. They measure neither human performance nor an effect of using Rho.

We opened disposable copies of archived Rho projects from the same scenarios,
registering their result tables and figures for viewing. The task was to explain
the change and leave a precise follow-up. No analysis or model ran. All values
below describe those files. We made no judgment about the scientific methods.

## Walk from the question to a decision

| Observation | Change | Result on replay |
| --- | --- | --- |
| A folder with 19 files said “No work yet”. | Show existing documents on entry. | Opening the handoff led to its text in Studio. |
| The PBMC graph showed 62 steps, a separate 45-action timeline and six statements. A simulated reader found the new percentage but could only quote the old one from a note. | Start with the recorded question, reported findings, choices and open work. Put the selected finding beside captured values. Keep the activity map one step away. | The reader could inspect 91.98 and 4.32 in two versions of the conclusion file. A path shared with a note does not establish its cited version. |
| A second simulated reader could not verify “every row” from a summary or figure. | Look up an explicit field equality in complete delimited captures. | For the recorded method field, 0 of 7,865 earlier rows and 7,865 of 7,865 later rows matched the stated value. This checks literal text only. |
| A reader stopped at twelve question targets instead of opening the report. | Separate reading and composing. Keep the original question, response, preserved row and file reader together. | A fresh simulated reader found the question in one click from Overview, then read the table and summary. Opening the row now leaves the report in place. |
| The original table reference was unavailable. A same-path version lacked the old key. The Agent reply linked no results. | Show the retained row, check another version under the same key and namespace, and label the missing reply link. | The row had 1,797 cells. The comparison found no matching key. A missing key says nothing by itself about lineage or correctness. A project file cannot be accepted on an unlinked reply. |

The handoff described an interruption between plot and report. For a controlled
mismatch we kept the new captures and substituted the earlier summary on disk in
a separate copy. Before checking, both projects showed the same recorded summary.
An explicit disk check distinguished them. Switching between the two copies
exposed different revision tags. The real archived before and after summaries,
conclusion files, tables and plots differed. The protected RNA summary had the
same SHA-256 in both archives. Equal contents alone cannot establish whether a
command ran.

On the consistent copy we kept a Chinese question against the recorded report.
Reloading the explicit Overview link and opening the question recovered that exact
version. Switching back recovered the original row comparison. We did not send a
request, accept a result or change the archived project.

## When the file changed after the note

[Linux CI](https://github.com/YuLab-SMU/Rho/actions/runs/49990488166) timed out
waiting for a map node on the new Findings page. The Windows and macOS jobs
passed. Replaying the [air quality fixture](../../test/answer-readability.test.mjs)
showed another problem. A warning said the source had changed, but the only
way into the table was an eight-character hash. The file list now offers
“Open saved version” with the observation time. In Chrome the note said 24
observations in May and the saved table showed 26. The check then opened the
activity map, verified the original layout and returned to the finding. Opening
the two PBMC conclusion files from that list at 1366 and 390 pixels recovered
their respective values.

## Scope of the checks

Independent simulated walkthroughs saw the visible interface only. They surfaced
friction, not evidence of usability with people. The archive does not show that
the investigator would have missed the mismatch without Rho. The optional external
replication remains open. No handoff was sent and no report was approved.

- We inspected the Graph, its focused map and return path at 1366, 1024 and
  390 pixels, plus a dark view. We read the retained values and toggled the
  earlier figure. A narrow timeline initially clipped its last control.
- Repeating the table lookup on the lung project found both keys and displayed
  changed fields. The pancreas project had a missing key. A failed page read
  showed a retry, which recovered without a false absence. The browser regression
  also rejects different key namespaces, tests Unicode and checks focus return.
- The [browser regression](../../scripts/ci/review-episode.mjs) and
  [finding checks](../../test/graph-findings.test.mjs) use ordinary fixtures.
  Project data, logs and private connection material stay outside this repository.
  Local source checks passed for 91 application and 24 component tests, the
  composed build, contract checks and the browser regression. This is source
  evidence. It does not establish an installed build or a release.
