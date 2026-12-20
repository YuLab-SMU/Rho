# Why the same script produced four tables

In the [previous handoff](RUN-EVIDENCE.md) the script itself changed. On 2026-12-20 three returning Agents investigated a harder question. If the script and data stay identical, which other differences can a person or Agent see after the work changes hands?

## The controlled handoff

The runner and maintainer read the same 153 rows of R's `airquality`. All four runs used the same captured input, the same main script, the same supplied arguments and the same `observed` filter. Each included the same 116 days. The script already reported selected dependencies in both versions of Rho.

The maintainer changed an indirectly loaded function from an ordinary mean to a 10% trimmed mean. The runner computed H. The maintainer then installed a real test package into the disposable project's library. The new version multiplied its argument by 1.05. After P, the operator restarted the service and its own Host with the rounding setting changed from six decimal places to one. Every output went through the original request's inventory check.

| Month | Days | A · Original | H · Helper | P · Package | E · Setting |
| --- | ---: | ---: | ---: | ---: | ---: |
| May | 26 | 23.615385 | 20.409091 | 21.429545 | 21.4 |
| June | 9 | 29.444444 | 29.444444 | 30.916667 | 30.9 |
| July | 26 | 59.115385 | 58.045455 | 60.947727 | 60.9 |
| August | 26 | 59.961538 | 56.863636 | 59.706818 | 59.7 |
| September | 29 | 31.448276 | 28.36 | 29.778 | 29.8 |

The units are ppb. An independent Python calculation sorted each month's observed values, dropped the lowest and highest tenth rounded down for H onward, applied the test factor for P and E, then rounded. June had too few days to trim any. The calibration is an experimental intervention with no claim of scientific validity.

## What the reviewer could establish

On `651a955`, Rho retained a matching input, output and R runtime but discarded the dependency section of the same report. The reviewer could see two saved helpers and four tables. No record connected a helper to a particular calculation. A 5% change and a rounded value suggested two further hypotheses.

In **Graph → Findings**, **Reported dependencies** now lists the matching run's observations. **Run comparisons** shows these differences in acceptance order.

- A → H identifies `helpers/estimate.R`. The main script loaded a dispatcher which assembled the second file name at runtime. Open either captured digest to inspect the expression.
- H → P identifies `rhoEstimate` 1.0.0 → 1.1.0 and a change in the digest of the function body. The version alone cannot establish the multiplier.
- P → E identifies a change in the digest of `RHO_DEMO_DIGITS`. The experiment controlled the values. A reviewer who has only two digests cannot read those values from the record.

The reviewer kept three numerical findings and requested support for any stronger method or causal claim. The simulated ease rating rose from 4/7 to 6/7. Both rounds used guided role commands. Neither required copying a value between tools. Independent human usability remains unmeasured.

## Reporting selected dependencies

For a managed R run, add `dependencies` to the [single producer report](RUN-EVIDENCE.md#how-the-record-is-made) before serializing it. This example records bytes before evaluating them and uses the loaded function and the same rounding setting in the calculation. It assumes the test package is on the project library path and the helper defines `estimate`.

```r
sha <- function(x) digest::digest(x, algo = "sha256", serialize = FALSE)
path <- "helpers/estimate.R"
bytes <- readBin(path, "raw", file.size(path))
eval(parse(text = rawToChar(bytes)))
fn <- rhoEstimate::calibrate
places <- as.integer(Sys.getenv("RHO_DEMO_DIGITS"))
calculate <- function(x) round(fn(estimate(x)), places)

deps <- list(
  files = list(list(path = path, sha256 = sha(bytes))),
  packages = list(list(
    name = "rhoEstimate",
    version = as.character(getNamespaceVersion("rhoEstimate")),
    sha256 = sha(paste(deparse(body(fn)), collapse = "\n")))),
  settings = list(list(name = "RHO_DEMO_DIGITS",
                       sha256 = sha(as.character(places)))))
```

Use the function for the intended calculation, prepare the verified output inventory and set `report$dependencies <- deps` before emitting the line. Only include selected nonsecret settings. Small sets of possible values can be guessed from their hashes. Omit secret settings entirely. Package digests are optional and their meaning depends on what the producer measured. A function body excludes its bindings and native libraries.

Include all three arrays, with at most 32 entries combined and at least one observation. Use distinct canonical project paths and distinct names in each category. Invalid, duplicate or oversized sections leave dependency evidence unavailable. Independent input and output checks survive. The original stdout must fit the checker's single complete page and the read and output report must match. Reading a legacy project does not backfill missing reports.

## Reading comparisons and their limits

With `graph.read`, `action.lookup` and `resource.list`, read support for the table or a checked finding. An offline read of a registered project works too.

```sh
rho graph read . --mode support --path results/monthly_ozone.csv --json
```

Follow `execution.matches` for byte matches and `execution.comparisons` for pairs ending at or before the latest returned match in each group. Grouping uses action version, script path and digest, exact supplied arguments including resource identities and versions, and output path. Each pair has two request IDs and output versions. Order reflects request acceptance. It cannot show which operation wrote the working copy.

`coverage` describes only the reported observations. A missing side means unreported. Inspect `outputChanged` separately. The service adds an `executionSupport.comparisons` budget of eight pairs per read to the [existing limits](RUN-EVIDENCE.md#how-the-record-is-made). Current helper reads share the 8 MiB source budget and require visible project paths. A limit leaves partial results with `truncated` set. No comparison starts a runtime.

## Checks against false explanations

One guided run and two scripted repetitions on each version yielded the same four output digests. Each project recorded four computations. Retries retained identity. The reviewer and cold CLI agreed after restart. The browser opened both helpers and a prior table, recovered from a failed read and dropped the match when a byte changed. Opening the baseline project in the new version preserved four original receipts with unknown dependency coverage.

A separate project continued from E with four controls. A comment changed a helper digest but preserved the table. Replacing the calibration function under version 1.1.0 changed its digest and the output. Changing only an unreported environment variable then moved May from 22.5 to 23.5. Rho showed the change as unexplained. Finally, restoring the original helper and changing precision together exposed both differences.

The next experiment should start with an ordinary script that reports no dependencies. Compare independently observed local reads with computed file names, lazy package loading and subprocesses. Keep any unobserved activity unknown.

## Two failures during application verification

The application suite caught a separate Python session race. On two runs the client timed out while waiting for an interrupt. Three isolated Notebook suites passed. In an earlier-build probe, an Agent submitted a cell which printed an entry marker and slept for one second. A second client interrupted the running cell. Nine of twelve requests still showed a running cell after 2.1 seconds, all without a visible marker at interruption. A component test held delivery after dispatch and reproduced a lost interrupt. The cell ran to completion.

With Plugins `3703098`, a new Python runner tells the host when it is inside that cell's interrupt handler. An early request stays attached to the cell until the matching notice. All 36 probes across three repetitions returned interrupted. The component test read the original variable in the following cell. Already running interpreters without the notice keep the earlier behavior. A request for an interrupt cannot establish that the cell stopped or rule out effects before interruption.

A Studio replay also showed the export command where the previous command should have been the report. A controlled example reproduced that ordering when the command and its following narration had identical millisecond timestamps. Replay now breaks such ties with the original step positions in the same turn. It leaves the timestamps intact.
