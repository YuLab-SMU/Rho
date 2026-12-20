# Following a monthly result without a script report

On 2026-12-20 three returning Agents repeated the [dependency handoff](RUN-DEPENDENCIES.md).
The maintainer changed the method, package and child script. The runner submitted
each calculation and retried the original identity. A reviewer resumed the
project after restart with read access and no permission to calculate.

The same R file served both versions. It wrote a table and the usual output
inventory. It contained no observation hooks, runtime or dependency report.
The 153 input rows, supplied resource version, arguments and `observed` filter
stayed fixed. The 116 days with an ozone measurement entered every calculation.

## What changed

| ID | Change since prior run | May (ppb) | Difference in Graph |
| --- | --- | ---: | --- |
| A | Baseline | 23.615385 | First record |
| H | Trim 10% from each end before averaging | 20.409091 | File `helpers/estimate.R` |
| P | Install a test package that scales by 1.05 | 21.429545 | Package `rhoEstimate` 1.0.0 to 1.1.0 |
| C | Change the child program's contribution from 0 to 2 | 23.429545 | Rscript child `helpers/adjust.R` |
| E | Round to one decimal place instead of six | 23.4 | A different digest for `RHO_PUBLIC_DIGITS` |

The source path depended on the row count. The calibration function first
loaded its namespace inside a monthly calculation. The ordinary script took
an offset from a child and precision from its environment. In the original
application, all five inventories verified and the three findings matched,
but all four comparisons were unknown. Two versions of a saved helper did
not establish which version was called.

In **Graph → Findings**, expand **Runtime observations** for the matching
table. **Run comparisons** links each difference to the old and new requests.
The reviewer opened the recorded source versions and identified the four
changes. The experiment controlled the multiplier and precision values.
The reviewer could not establish them from a version or digest. These
numbers are experimental conditions with no claim of a valid calibration.

## Testing for false explanations

A separate project on each build continued from E with four more runs.

| Pair | Controlled change | Table | Revised comparison |
| --- | --- | --- | --- |
| E→Q | Change files and a setting in branches never taken | Same | No recorded difference |
| Q→I | Change only a private adjustment | May rose from 23.4 to 24.4 | Unexplained |
| I→T | Change a comment in the loaded helper | Same | One file digest changed |
| T→M | Restore the original helper and six decimal places | May became 27.796154 | Both differences shown |

Each of eight adjacent pairs was scored against nine candidates. Five could
affect the calculation. Four represented the unused helper, package, child
and public setting. The reference counted a changed version of a dependency
that was used, even if the numbers stayed the same. It excluded changes in
unused branches. The last pair contributed two changes.

| Build | Changes found out of 8 | Missed | Spurious differences out of 64 |
| --- | ---: | ---: | ---: |
| Earlier | 0 | 8 | 0 |
| Revised | 7 | 1 | 0 |

The earlier reader abstained throughout. The one remaining miss was the
private adjustment outside the public selection. In a separate blind read of
the four extra pairs, the simulated reviewer made zero unsupported claims
of a unique cause on either build. This measures that review only. Rho
presents differences and gaps without ranking causes.

## Using the observer

For a new managed `r.execute`, add this optional member to the existing
[action input](../HEADLESS.md#execute-an-explicit-project). Omit the member
to keep ordinary execution. An empty list observes no environment settings.

```json
{"observeDependencies":{"publicSettings":["RHO_PUBLIC_DIGITS"]}}
```

Use only explicitly public, nonsecret settings. At most eight distinct names
beginning with `RHO_PUBLIC_` are eligible. Values can be guessed from hashes
when the possible range is small. The observer records no raw values or
child arguments. It cannot redact output printed by analysis code itself.

With Plugins `207c7a0`, a fresh R process receives a temporary search path
entry and a final stdout line. This can affect name lookup and call stacks.
It observes selected unqualified calls to `source`, `read.csv`, `system2`
and `Sys.getenv`, plus newly loaded namespaces still present at the end.
A CSV read must identify a unique frozen argument. File hashes sample bytes
before and after a successful call. A matching sample cannot exclude a
concurrent edit. Child coverage is limited to a synchronous, successful
`Rscript` call with a simple project script path and optional `--vanilla`.
The [R component](https://github.com/YuLab-SMU/Rho-plugins/blob/207c7a040c14003e8b6458670c3c6c0b26be9211/plugins/r/README.md#optional-execution-observations)
documents limits and exclusions.

After a verified `artifact.check` with stdout access, read
`action.lookup.evidence.observation` or the corresponding entry in
`execution.matches`. In `execution.comparisons`, `observed: true` marks
differences from that channel. The separate `report` field stays `unknown`
without the script's own report. A missing, duplicated, malformed or
truncated monitor line leaves observation unavailable. Observing a legacy
record never inserts facts. Both channels run inside the script process,
which can interfere with either one. A checked inventory, matching bytes,
a call and a scientific explanation answer different questions.

## Verification and remaining limits

- One guided round and two automated repetitions on each build agreed across
  all 150 monthly values with a separate Python calculation. Plain Rscript
  without Rho reproduced the nine control tables byte for byte. Changing the
  helper, package, child, precision and private adjustment individually
  changed M. Restoring all conditions reproduced M.
- The guided reviewer rated ease 3/7 and 6/7. The runner's initial scores
  were 3/7 both times. The role command had shown only field names. Reading
  both sets of existing receipts with values scored 3/7 and 6/7. This extra
  check made no submissions. No participant reported manual copying or a
  paper fallback. The roles were guided and simulated. The operator separately
  verified browser navigation, narrow layout, lost-read recovery and a
  changed working copy.
- Each project used a random private test name and value. A scan of the
  disposable project, service state and collected receipts found neither
  string nor their digests. This check covers the exercised flows only.
- The first test copy lacked the syntax grammars. Its incomplete finding
  checks were discarded and the original build was reassembled before both
  scored rounds. Another test caught a wrong relative path after a directory
  change. The observer now preserves the project-relative identity and
  withholds conflicting versions.

The next experiment should hold the child script itself fixed and vary a
file or package used only inside it. Include a qualified read and a package
loaded and unloaded during one run. Compare against independent interventions
to measure missed and spurious links without collecting private settings.
