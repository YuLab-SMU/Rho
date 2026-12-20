# Following a result across three Rscript processes

On 2026-12-20 three returning Agents repeated the [monthly handoff](RUN-OBSERVATION.md)
with a new question. Can a read-only collaborator explain a changed result
when even the child script has identical bytes?

The previous child just printed a number. Before scoring either build we
replaced it with a fixed chain. The original `monthly.R` (`0c367c69`),
`daily.csv` (`2c30fd88`), 153 rows, 116 valid observations, `observed`
filter, calculation arguments and precision stayed fixed. The entry points
`adjust.R` (`7445da90`), `relay.R` (`3895eea3`) and `stage.R` (`510ef60b`)
also stayed fixed throughout. The analysis programs supplied no dependency
report. Only code files and local packages read inside the children varied.

## Handoff

The maintainer updated the internal functions and installed the local test
package. The runner verified each inventory and retried the same identity.
The reviewer returned after restart with read access and no execution grant.

| Run | Change inside the child | May (ppb) | Recorded caller chain |
| --- | --- | ---: | --- |
| A | Baseline | 23.615385 | First record |
| B | `base::source` read a new `correction.R` | 24.615385 | adjust |
| C | `rhoPulse` 1.0.0 to 1.1.0, unloaded before exit | 26.615385 | adjust |
| D | `factor.R` changed | 29.615385 | adjust → relay |
| E | `shift.R` changed | 33.615385 | adjust → relay → stage |

The [previous build](https://github.com/YuLab-SMU/Rho/commit/1cdb1f0f4c961270629ec913717373b2d4c80f1f)
showed the same direct child and four empty differences. Saved versions
alone could not identify the callers. With child observation enabled,
the reviewer identified all four paths and versions. The amounts are
synthetic offsets used to check the handoff. Observing a loaded package
cannot establish which function or coefficient affected the result.

## Counterexamples

We repeated the five runs in a separate project on each build and continued
with four more conditions. The reviewer received just the pairwise summaries
before the experimental conditions were compared.

| Pair | Intervention | Table | Revised observation |
| --- | --- | --- | --- |
| E → F | Change three unused files and one unused package | Same | No difference |
| F → G | Change a hidden helper at level three | May rose to 38.615385 | Unexplained |
| G → H | Change only a comment in the loaded helper | Same | One file version |
| H → I | Restore two helpers at levels one and three | Same bytes as E | Both paths |

Each of eight adjacent pairs was checked against five used dependencies and
four unused candidates. The reference counts a changed version even if a
comment had no effect. The final pair contributes two changes. These are
72 decisions in a controlled example. Repetitions do not enlarge that sample.

| Build | Found | Missed | Spurious | Incorrect caller |
| --- | ---: | ---: | ---: | ---: |
| Direct observation | 0/8 | 8/8 | 0/64 | No paths to judge |
| Child observation | 7/8 | 1/8 | 0/64 | 0/7 |

The hidden helper was outside the permitted path format. Its call left
all revised comparisons partial. The effect of F → G remained unexplained.
In the four extra pairs the simulated reviewer assigned an unsupported
unique cause zero times on each build. Identical tables from E and I also
illustrate why a matching hash cannot identify the last writer.

## How to inspect a result

For trusted scripts on a new authorized [managed request](../HEADLESS.md#execute-an-explicit-project),
select the additional option inside the input. The following example
observes no environment values.

```json
{"observeDependencies":{"publicSettings":[],"followRscript":true}}
```

Use **Graph → Findings → Runtime observations** or inspect
`action.lookup.evidence.observation` after a verified check with output
access. **Run comparisons** and `execution.comparisons` match the same
kind, name and ordered `via` chain. A missing side cannot establish that
a dependency was removed. A changed caller version within one run makes
its descendants ambiguous. Inspect captured files to read their contents.
The separate script report stays `unknown`.

The [R component](https://github.com/YuLab-SMU/Rho-plugins/blob/01dc9d2ac550f139213b191280549cdd7fb47dbd/plugins/r/README.md#following-a-child-script)
uses in-process tracing and a temporary child startup profile for selected
synchronous `Rscript --vanilla` calls. Startup flags, call stacks and timing
can change. Three levels and eight child launches bound internal observation.
The default stays off. Missing receipts never trigger a resubmission. Scripts
can interfere with tracing or print their own secrets. Keep private settings
out of the public selection, including values with a small range.

## Verification and open questions

- On macOS with R 4.5.2, one guided run and two automated repetitions per
  build matched all 150 independently calculated monthly results. Plain
  Rscript reproduced all nine control tables byte for byte. Changing each
  of five dependencies separately affected I. Restoring them reproduced I.
- Eight disposable projects scanned 2,020 files at shutdown. No random
  private name, value or corresponding digest appeared in the scanned
  project, service or collected evidence. The scripts read the test value
  in each process. This covers the exercised paths only.
- Simulated review ease rose from 3/7 to 6/7. The runner rated archiving
  6/7 both times and subsequent checks 3/7 and 6/7. The maintainer rated
  both 7/7. No role reported paper fallback or manual transfers. Role
  commands were supplied. No human participated.
- A regression caught an orphaned file after two versions of a caller ran
  under the same name. Its chain is now withheld without losing unrelated
  records. Tests also covered distinct callers, failed or missing receipts,
  custom profiles, private paths and budgets. Reopening the original five
  requests preserved their direct observations without inventing children.
- Browser checks covered captured programs and results, a failed read and
  retry, a changed table, and widths from 390 to 1440 pixels. A repeated
  warning is now shown once when all pairs have incomplete coverage.

The [first platform checks](https://github.com/YuLab-SMU/Rho/actions/runs/50623014528)
passed on Linux. Windows returned partial coverage for a two-level call.
R can join temporary paths with a backslash on Windows. The observer now
constructs both names with the same separator as the canonical directory
and still rejects redirected receipts. On macOS a terminal test checked
the exit state too early. Delaying shell exit also exposed a race with
the disk record. The test now waits for both exit and a flushed log.

A next experiment could reinstall different implementations under one
package version and leave every script fixed. Compare two library locations
and a native call with independent interventions, keeping private paths and
settings out of the record.
