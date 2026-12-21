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

## A · Verified output identity

The second check of the same R output now refuses the same-length replacement
from F1. The original receipt and both listings retain A. Reading the live
reference detects drift. Export omits B and Graph finds no matching execution
for B. The service was reopened with Core unavailable. Its resource listing
was unchanged. See the [R and Core replay](../../test/run-evidence.test.mjs).

Files checks the declarations, completion digest and exact bytes of every
output, including any existing snapshot. The pending manifest only names
newly staged versions. One project writer serializes changes to the catalog.
A writer recovering an interrupted prepare checks ordinary and committed
references before removing unreferenced staged content. The application
publishes all versions, the original check time and inventory digest in one
replacement of the original operation. The optional R report is independent.
A later change to a live path cannot change the committed set.

The [process exit tests](../../test/artifact-commit.test.mjs) stopped after
each of two snapshot renames, before and after the operation rename, and
before notification. Cold reads returned zero or two checked entries at the
expected boundary, including with Files disabled. The first concurrent retry
test rejected a second successful check as a conflict. After requiring the
same request, plan, manifest and output versions, eight retries converged
at each boundary. A simulated full disk preserved a partial listing.
A lost rename reply was reconciled against the saved record. The directory
flush must succeed before the caller receives success.

### Checking an older project

On a disposable copy, run `node dist/artifact-audit.js PROJECT_DIRECTORY PROJECT_ID`
from the built application. This read-only inventory groups original request
IDs by consistency, conflict or missing proof. It reads retained snapshots
and the original evidence or matching inventory. With the project closed,
append `--repair` to take the project lease and bind only complete proven
sets. Repeat the read-only check. Never mix older and newer writers.
Retain the original copy for rollback. Unknown entries need their original
evidence and bytes. Neither retry nor audit runs the producer.

A legacy catalog pointed to B while A was still present in snapshot storage.
The whole association was withheld. Removing the manifest left it unknown.
After restoring the manifest, one repair recovered A, left the raw B record
and bytes intact, and made no change on repetition. A second caller's
same-named run kept its own versions. A missing snapshot stayed unknown.
The 15 Files checks and 67 combined checks passed locally on macOS arm64.

The [baseline CI run](https://github.com/YuLab-SMU/Rho/actions/runs/50729392499)
passed Linux x64 and documentation. Windows x64 timed out on a Notebook
completion in the shared-session test. That failure remains open for B.

## B · Kernel recovery and interruption

The [A workflow](https://github.com/YuLab-SMU/Rho/actions/runs/50731390852)
passed on all three test systems. The Windows completion failure from the
baseline did not recur. A separate local test delayed the Python interactive
completer import and reproduced the same timeout. Resolving plain names
from existing Python names returned `shared` at position 4 without loading
that module. The original Windows cause remains unconfirmed.

Local reattachment, remote reconnection and remote restart now share a
decision based on interpreter identity, dispatch history and the supervisor's
available frame range. A previous host's queued cells become `not-run`.
An unconfirmed dispatch stays unknown if the same supervisor last received
a different, already finished cell. An old supervisor missing this field
cannot establish non-delivery. The current request then waits for evidence.
An unexpected identity or missing replay range blocks new dispatch and
reports the reason. Cold reads leave the session detached.

The new receipt retains Python start capability and the matching cell's
phase. An interrupt intent waits for that cell's start notice. Its delivery
attempt is recorded before signalling. A later cell waits for both the
signal path and the original outcome. The client distinguishes bytes received,
effects applied and a saved cursor. An incomplete frame, pending answer or
failed flush cannot advance an acknowledgement. The shim also checks the
connection, session and cell before signalling.

### Replaying K1 and K2

A controlled SSH substitute ran the POSIX shim with a real Python process.
We stopped the host after saving dispatch intent and before sending code.
The same request remained unknown without a file write. A fresh cell used
the same PID and session, wrote once, returned 42 and allowed a checkpoint.
Holding the next dispatch and requesting two interrupts produced zero early
signals and one after the notice. The following cell retained the variable.
The fresh and retained cases passed locally and over the shim.

The first owner run timed out when cancellation waited for the dispatch
write that it had to prevent. The new cancellation flag permits the pending
write to finish without sending code. Wider tests exposed a gap while
switching between two R snapshots and a lost Notebook error action after
Python exited with status 1. Inspection now follows the pending transition.
A reported abnormal exit keeps its diagnostic. Unobserved exits remain
uncertain. All three failures passed on replay.

On macOS arm64, 108 owner checks passed. Two tests required Windows or
Linux. The 42 application and reproduction checks included [four service
exit points](../../test/kernel-recovery.test.mjs), interrupted writes,
shared sessions and [Notebook interaction](../../test/notebook.test.mjs).
The local shim and scheduler controls do not establish external SSH or
Slurm behavior. Those results require separate runs.
