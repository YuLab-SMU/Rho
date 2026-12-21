# Recovery and evidence after 0.5.32

## Baseline on 2026-12-21

We built [0.5.32](https://github.com/YuLab-SMU/Rho/tree/v0.5.32)
with Plugins `b5c3eb3` and Core `19b7ed7`. All projects were disposable.
The 12 checks in [kernel recovery](../../test/kernel-recovery.test.mjs)
and [Graph continuity](../../test/graph-continuity.test.mjs) passed.
The following probes varied the order of events outside those controls.

| ID | Intervention | Result before repairs |
| --- | --- | --- |
| F1 | Run R through Core and verify its CSV. Replace it with equal-length bytes after the first file closes during a second check. | The check failed with `condition`. The evidence still named A. Both resource lists returned B. The operation-specific listing said `verified`. |
| K1 | Exit after saving a running intent, before sending it to the remote shim. Reattach and resubmit the same identity. | The original stayed unknown without writing. The session said idle. A new cell remained queued through the 2.4 s wait and wrote nothing. |
| K2 | Hold the dispatched Python message, ask twice to interrupt, then release. Compare fresh and reattached interpreters. | Both fresh sessions interrupted the cell. Both reattached sessions signalled before release and ran it to completion. The next cell worked in all four. |
| G1 | Hold the first of two real Bash terminals outside the project. Read after the second exited 0. Release the first to exit 7. | The terminal recorded 7. A hot read retained the same revision and a running step. A cold read showed 7 and 0. |
| G2 | Hold a CLI reader before replacing its claim ledger. Change the note, read it through the service and then release the CLI. | The service saved the latest binding. The CLI replaced it with the earlier view. The latest binding was absent on disk. |
| C1 | Compare the generated operation keys and the check log. | The index had 184 keys. The check counted the shared definitions too and printed 185. |

K1 and K2 used the POSIX shim and real interpreters with a local SSH
stand-in. They do not establish how a cluster behaves. The controlled
interleavings establish reachability, not frequency.

## Cost of the original commits

One warm Python interpreter printed 8,192 bytes per cell on macOS arm64
with Node 22.22.3. Each series used a fresh project. We summed the sizes
of the files replaced under the kernel directory during the measured
cells and timed the response including persistence. Reopening and
retrying the last identity returned the original cell and output.

| Cells | Replacements | Total bytes | Median of last ten | Overall p95 |
| ---: | ---: | ---: | ---: | ---: |
| 60 | 180 | 53,900,840 | 38.2 ms | 44.0 ms |
| 120 | 360 | 212,208,473 | 41.0 ms | 46.1 ms |
| 501 | 1,503 | 3,654,963,318 | 66.2 ms | 56.7 ms |

These are single-run baselines, not device write counts or latency
guarantees. Compare [the earlier measurements](REQUEST-RECOVERY.md#cost-and-limits)
only with the same acknowledgement boundary.
