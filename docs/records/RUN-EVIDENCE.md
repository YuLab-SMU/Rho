# Tracing a table to a checked run

Which code and data explain a result when the reported values and filtering rule still agree with the saved files?

On 2026-12-20 three returning Agents repeated the [monthly report handoff](FINDING-CHECKS.md) in separate local sessions. The method author and the runner started with identical inputs. The runner submitted the original script, then the author changed just one expression from `mean(x)` to `mean(x, trim=0.1)`. The runner submitted the revision against the same captured input. Both scripts already included the same optional reporting code. The label stayed `observed`.

## What changed

Of 153 rows in R's `airquality`, the same 116 days had observed ozone. An independent Python calculation sorted each month's readings and removed the lowest and highest tenth, rounding the number removed from each end down. June lost zero readings. Its unchanged mean could not identify the calculation.

| Month | Days | Mean (ppb) | Trimmed mean (ppb) |
| --- | ---: | ---: | ---: |
| May | 26 | 23.615385 | 20.409091 |
| June | 9 | 29.444444 | 29.444444 |
| July | 26 | 59.115385 | 58.045455 |
| August | 26 | 59.961538 | 56.863636 |
| September | 29 | 31.448276 | 28.36 |

A native Rscript invocation produced identical bytes to the second managed run. The driver published that native copy, returned the working script to its original expression, changed one input value and wrote the report. The reviewer resumed after the service exited. All three reported rows and filter declarations agreed. No cited file looked stale.

On `c8914ba` the resource registry already linked a managed artifact to its operation. Our first reviewer summary omitted those entries. We restored them and repeated the baseline review. By comparing versions manually the reviewer could now find run B. The request supplied an input reference, but the reviewer still lacked a retained report of the read and the runtime. Separately, replacing both a managed output and its inventory let a second check accept A's bytes under B's identity and export them.

## Reading the evidence

In **Graph → Findings**, look under **Checked outputs**. The May row still agrees with the table. The matching run used script `32caff8c` and reported reading `2c30fd88`. The working files now have digests beginning `1e433471` and `19f35cd5`. Open the saved versions to see the actual expression and the earlier input. Run details give the full digests. The two executions reported R 4.5.2 on `aarch64-apple-darwin20`.

An Agent with `graph.read`, `action.lookup` and `resource.list` can request support by table path or checked claim ID. On a registered local project the same read works after shutdown.

```sh
rho graph read . --mode support --path results/monthly_ozone.csv --json
```

Compare `execution.sha256` with the working version. Each entry in `execution.matches` names a request and a checked output with those exact bytes. Several entries can match. Keep `producer` unconfirmed for the working copy. Reads cannot tell who copied a file. A narrowed grant or historical cutoff can omit this current comparison.

## How the record is made

For an existing managed R operation, observe completion and call `artifact.check`. The Files component verifies the inventory against the outputs. Rho binds the verified versions to the original caller and request only when Core's completed record agrees with the dispatched code and arguments. The source digest covers the script before the library setup line. The executor configuration digest covers the recorded program path and startup arguments. It cannot identify the installed executable bytes or all packages.

A script may emit one line on standard output beginning with `RHO_EVIDENCE_V1 ` followed by JSON. This small R example reads the same raw vector it hashes. The first user argument follows the output directory. It declares one file named `count.csv` and uses `inventory.json` as its completion inventory.

```r
args <- commandArgs(TRUE)
bytes <- readBin(args[2], "raw", file.size(args[2]))
data <- read.csv(text = rawToChar(bytes))
file <- file.path(args[1], "count.csv")
write.csv(data.frame(n = nrow(data)), file, row.names = FALSE)
out <- list(path = "count.csv", bytes = file.size(file),
            sha256 = unname(tools::sha256sum(file)))
manifest <- list(schemaVersion = 1, complete = TRUE,
                 artifacts = list(out))
jsonlite::write_json(manifest, auto_unbox = TRUE,
                     path = file.path(dirname(args[1]), "inventory.json"))
sha <- digest::digest(bytes, algo = "sha256", serialize = FALSE)
input <- list(argument = 1, sha256 = sha)
runtime <- list(name = "R", version = as.character(getRversion()),
                platform = R.version$platform)
report <- list(runtime = runtime, inputs = list(input),
               outputs = list(out))
line <- jsonlite::toJSON(report, auto_unbox = TRUE)
cat("RHO_EVIDENCE_V1 ", line, "\n", sep = "")
```

Each output has a relative `path`, byte count `bytes` and `sha256`. Input positions include literal arguments. When the checker has `action.output`, Rho reads at most one complete page from the original request under `maxLogPageBytes` (65,536 by default). A missing, duplicate, truncated or unreadable report leaves the read and runtime unknown. A conflicting digest remains a conflict even when artifact integrity passes. The script can misreport its own activity. A matching report provides no independent file access audit or scientific judgment. Legacy and native work gain no execution facts from a graph read.

After verification, listing resources preserves the checked references. A replacement inventory cannot supersede the verified one. Export omits substituted bytes and records the discrepancy. Restore the checked files or keep a new analysis under a separate identity.

The service's `executionSupport` limits default to 256 operation files, 32 MiB of operation records and 8 MiB of current file reads per comparison. It returns up to eight matching outputs and eight inputs per match. Exhaustion marks the comparison truncated, retains available matches and leaves unavailable versions unknown.

## Replay and open questions

One Agent-led handoff and two scripted repetitions per version gave the same ten monthly values. Every project recorded two managed analyses and one native control. Resubmitting each original request returned the same identity. Restart, offline inspection and restoration caused no additional analysis. All three replacement probes per version reproduced the change from accepted substitution to refusal. The browser opened the original code and input, recovered from an interrupted lookup, and dropped the match when a byte changed.

Three additional runs produced the same table. The first reported the supplied input, one omitted the report and one read a file with a different solar radiation value. Their reports were matched, unknown and conflicting respectively. A graph-only session received no execution overlay.

The simulated reviewer rated the corrected baseline 4/7 and the revision 6/7. The reviewer kept the numeric findings and requested corrected method and source wording. The same Agents returned with guided commands. Independent human usability remains unmeasured.

Next, keep the main script and data fixed and vary a sourced helper or package. Test whether the recorded runtime can explain the difference without inferring a complete dependency history.
