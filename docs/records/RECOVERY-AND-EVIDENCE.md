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

## Graph observations and single-writer history

[Batch B CI](https://github.com/YuLab-SMU/Rho/actions/runs/50733236304)
passed at `cde3e3c` with Plugins `185ade0`. A separate OpenSSH run
from macOS to an isolated Ubuntu 24.04 arm64 container kept the Python PID,
left the original write absent, executed the new write once and allowed
a checkpoint. Two interrupt requests sent one signal after start and
the next result was 43. This exercised a real SSH transport on one
machine. An external host and scheduler need separate evidence.

### What changed in the graph

We held the first of [two Bash commands](../../test/graph-terminal-order.test.mjs)
outside the project until the second exited successfully. After release,
the first exited 7. The hot graph, forced rebuild, CLI revision and restarted
service agreed on the two steps with one failure. The graph hashes the same
bounded facts it displays. The default selection includes 500 terminal
commands with up to 16 KiB of visible output each and 200 Console commands.
Truncation or an unavailable source produces `observationIssues` and prevents
a cache hit. No log or screen recording is fetched to decide a hit.

[Single-field probes](../../test/graph-continuity.test.mjs) also exposed
stale output, names and managed action details. Wider checks caught a
second problem when a script's declared input changed ahead of its file
watch event. The reader now checks paths in the durable bindings too.
Another replay found distinct revisions for a default project name in
HTTP and CLI. Both now use the effective name.

### How a claim gains a durable baseline

The graph derives changes from a snapshot. Service reads share a project
queue and check the service lease and restore epoch. An offline CLI can
acquire the same lease without recovery or project setup. Hooks, restricted
readers and `rho graph read --read-only` only observe. An occupied lease or
a volume outside the local filesystem policy leaves new observations
uncommitted. Cross-machine writers are unsupported.

The writer rechecks the ledger digest, effective notes including draft
source, and referenced file versions. It retries one conflict and derives
the projection afresh after a replacement. [Two-process tests](../../test/graph-ledger.test.mjs)
held a CLI after derivation while the service or a second CLI committed.
The later binding and first observation survived. An older cache upgrade
had dropped the SQLite claim table before migration. Keeping that table
preserved the stale finding through an occupied lease and a later retry.

The default `ledgerLimits` protect the project file and the reader with
2,048 entries, 16 MiB and a 250 ms elapsed read budget checked between
chunks and after parsing. This cannot preempt a blocked system call.
Inactive rows retire first. Active overflow preserves existing bindings
and reports uncommitted lines. Unsupported, damaged, unreadable and
over-budget ledgers retain the original and report unknown history.
A damaged disposable database is set aside with its side files. Unresolved
legacy history prevents a new baseline from silently replacing it.

### Contract counts and verification

The generator and verifier now count index methods. The [contract tests](../../test/protocol.test.mjs)
change the method set and shared definitions independently and exercise
missing, stale and surplus files. The index still has 184 operations.
All 144 selected macOS checks passed after the corrections, including
unsaved notes, eviction, the 203-cell restart, restore and MCP reads.

## D · Saving retained output

[Batch C CI](https://github.com/YuLab-SMU/Rho/actions/runs/50735550718)
passed at `f98d45b`. We held Core at `19b7ed7` and compared Plugins
`185ade0` with `86bd0ae` on macOS arm64 and Node 22.22.3. The
[cost probe](https://github.com/YuLab-SMU/Rho-plugins/blob/86bd0aec03633d7e1697c99d47a078e7b09fe783/scripts/kernel-state-cost.mjs)
takes the number of cells and bytes per cell. It warms one Python session
and counts the files replaced during requests, including new output pages.
It then detaches, opens a new host and retries the last identity.

### Where the time went

At 120 cells with 8 KiB each, coalescing alone still needed 360 writes
and 212.26 MB. The queue, dispatch intent and reply each require evidence.
Saving each output separately added a sync and produced responses over
230 ms. We kept the three boundaries, coalesced callers covered by the
same snapshot and grouped large closed outputs. Local receipts share the
retained session until eviction. Remote and legacy summaries stay intact.

| Cells | Bytes before | Bytes after | Replacements before / after | Last ten median, ms |
| ---: | ---: | ---: | ---: | ---: |
| 60 | 53,926,529 | 28,881,561 | 180 / 181 | 45.8 → 36.5 |
| 120 | 212,259,842 | 69,391,072 | 360 / 363 | 46.6 → 35.4 |
| 501 | 3,655,177,797 | 614,093,699 | 1,503 / 1,518 | 54.8 → 67.8 |

These single runs repeat the original payload. The median per-cell
replacement in the last ten of 501 fell from 14.40 to 2.06 MB.
The following five-pair runs alternate order. Bytes are median per run
in decimal MB. Times are pooled nearest-rank percentiles in milliseconds
from submission to durable reply. Each side has the indicated sample size.

| Output and cells per run | Samples | MB before → after | p50 | p95 | p99 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 8 KiB distinct × 220 | 1,100 | 709.07 → 167.35 | 44.12 → 36.60 | 70.87 → 54.87 | 89.19 → 105.69 |
| 32 bytes × 220 | 1,100 | 110.69 → 79.25 | 40.22 → 38.64 | 49.69 → 45.47 | 62.45 → 66.65 |
| 8 KiB repeated × 501 | 2,505 | 3,654.80 → 614.09 | 51.95 → 46.14 | 79.33 → 62.11 | 132.74 → 74.31 |

An initial 5 × 60 small-output control gave p95 of 53.59 → 59.36 ms
(+10.8%). It missed the proposed 10% guard, with individual baseline
rounds ranging from 36.00 to 77.76 ms. We separated the longer small
and repeated-output runs from builds and installation. We kept the change
because repeated output cut bytes by 83.2% and both longer controls
cleared the p95 guard.
Distinct output cut bytes by 76.4%. Its p99 rose and the slowest
requests took 1.01 and 1.25 seconds. Device traffic and UI paint time
were outside this measurement.

For distinct outputs the median run spent 4.10 → 1.36 ms per cell
serializing the index, 1.23 → 0.64 writing, 41.29 → 40.59 syncing and
1.03 → 0.95 renaming. The overlapping queue, dispatch through interpreter
completion and final reply intervals were 16.29 → 14.60, 17.98 → 15.83
and 17.09 → 15.10 ms. Peak save depth was three. Peak process RSS was
138,528 → 120,656 KiB. Reopening and retrying took 39.94 → 30.44 ms.

### Capacity and concurrent requests

After 4,098 small cells the index held 500 cells and 4,096 full receipts.
The oldest request resolved to its retired ID. The run replaced 15.69 GB,
down from 26.53 GB with pages alone. Peak RSS was 169,936 KiB. The
remaining index still grows with retained metadata. Two notebooks then
interrupted 1,000 distinct requests twice each with eight concurrent
retries per identity. Both interpreters retained their variable.
The running acknowledgement took 46.49 / 81.88 / 135.99 ms at p50 / p95 /
p99. Interrupt through the last retry took 50.62 / 87.26 / 129.90 ms.
Peak RSS was 124,016 KiB.

The Graph probe supplied 500 terminal records with 300 output bytes each.
With two files the first read including module load took 470.6 ms. Median
hot read, command digest, older command exit and forced rebuild took 1.96,
1.12, 23.90 and 45.88 ms. With 50,002 files in the warmed process the
first read took 97.54 ms and reported a partial file list. The same four
measurements were 41.73, 1.02, 57.50 and 80.77 ms. Both series hit on
20 of 20 idle reads. The ledger was replaced once across both series.

### Reading, retiring and backing up pages

The default `outputBatchCells` is 32. Completed outputs of at least
4 KiB stay inline until the count or 4 MiB is reached. Each sealed page
holds at most 4 MiB and identifies each cell. Larger single entries stay
inline. Pages reach disk before the index. A cold read checks the size,
digest and membership. A lost or damaged page blocks recovery. Collection
runs after commits and retries on failure. A shared page retains retired
bytes until the last reference leaves the index.

[Process exits](../../test/kernel-recovery.test.mjs) after writing a page
and after publishing the index exposed the old and new generations
respectively. Eight retries preserved one write, the original cell and
the full Graph output in both cases. Under load, Python import completion
timed out while scanning unrelated packages. Filtering before directory
inspection fixed the replay. Local checks passed 117 owner tests with
two platform skips and 70 application tests.

Stop writers before copying the whole project, including the hidden
`.rho` directory and the matching state directory. Keep the original
intact. Older clients cannot read the paged index. Never share a project
between different writer versions. For an offline rollback, verify a
separate copy with `exportInlineKernelState(projectRoot)` from the selected
Kernel package. Write the complete returned object to the **copy's**
`.rho/plugins/kernel/state.json` and verify the identities and output with
the older reader before switching. Preserve the newer backup on failure.

### Two failures in platform testing

[The first D run](https://github.com/YuLab-SMU/Rho/actions/runs/50739574015)
failed at `eac007b`. All three systems lost two external Notebook steps in
[the Graph replay](../../test/work-graph-v2.test.mjs). The local suite
also showed zero steps, with 660 passes, one failure and three platform
skips. The new reader required a session list even when observing an older
inline array of cells. Plugins `8a6a3c5` accepts that array for observation
only. Recovery, backup export and paged indexes still require sessions.

Windows also accepted a same-length overwrite during re-registration.
Holding all file metadata constant reproduced the failure locally. The
cache returned the previous digest. We removed that cache and copy the
requested range from the same stream used to compute its digest. Even
damage outside the page now invalidates the read. This trades repeated
scans of the live file and snapshot for integrity. Each file is bounded
by `maxFileBytes` (64 MiB by default) and each `resource.read` response
by `maxReadBytes` (64 KiB of source bytes by default).

The [history test](https://github.com/YuLab-SMU/Rho-plugins/blob/8a6a3c56f5a30cb13f6a0d7e4edb1d9179a51fcd/test/kernel-output-store.test.mjs) and
[byte test](https://github.com/YuLab-SMU/Rho-plugins/blob/8a6a3c56f5a30cb13f6a0d7e4edb1d9179a51fcd/test/verified-artifacts.test.mjs)
failed before the correction. All 42 focused component and 122 application
checks then passed locally, including the original interleavings, chunk
boundaries, expiry, export and Graph ingestion.

## E · Installed handoff and upgrade

[The corrected D workflow](https://github.com/YuLab-SMU/Rho/actions/runs/50741349928)
passed at `4eab94c` on Windows, macOS and Linux. The 0.5.33 candidate
selects Plugins `549e7ac` with Core still at `19b7ed7`. The source changes
leading to this combination are recorded below.

| Case | Rho | Plugins | Evidence |
| --- | --- | --- | --- |
| Baseline | `126e6fa` | `b5c3eb3` | Six reproductions against `c13956c` |
| F1 | `155c7cd` | `3844ede` | Five exits, two outputs, eight concurrent retries |
| K1 and K2 | `cde3e3c` | `185ade0` | Local recovery, shim, SSH and scheduler |
| G1, G2 and C1 | `f98d45b` | `185ade0` | Terminal order, competing processes and 184 operations |
| Persistence and corrections | `eac007b`, `4eab94c` | `86bd0ae`, `8a6a3c5` | Sealed output, old history and file identity |

### Original installations

The previous tarballs matched npm's SHA-512 integrity metadata. We
installed the archives offline with scripts disabled and an empty cache.
These SHA-256 values identify the actual test inputs.

| Version | Archive source | SHA-256 |
| --- | --- | --- |
| 0.5.24 | npm | `6af32e0e3d42a4cc9cb5d41273778fefee1044ee20c15129e8168b6e551ea4a9` |
| 0.5.25 | npm | `f6425cf54f14eb5bd189e54f9167d09cd026fd1b8b1a6c72a36d0f721b1a6623` |
| 0.5.32 | retained npm archive | `1a614ba1ad18714c18661770f6251002788f37adc84e8e2a786e243ecc489a83` |

Original local archives for 0.5.26–31 were unavailable. Their recorded
source revisions and 0.5.32 share the same `src`, `protocol` and
`components.json` objects. Installation of those six archives remains
unverified in this replay.

### Orderly shutdown and rollback

Run [upgrade-replay](../../scripts/ci/upgrade-replay.mjs) and
[upgrade-evidence](../../scripts/ci/upgrade-evidence.mjs) with the previous
and new installed package directories as arguments. The second script uses
R, Python and the vendored Core. The initial long temporary path exceeded
the Unix socket limit on macOS. The test now uses a short temporary root.

All three upgrades preserved project, request, cell, session and Console
identities. Changed requests were rejected. The first read matched the
original output and checkpoint without changing the index. In 0.5.24 and
0.5.25 the operation recorded successful verification while the listing
only reported `declared`. Their Graph also omitted file hashes. We checked
the original operation, the stored CSV digest and the ledger using the new
read-only CLI. One audit repair bound the proven set. A second changed
nothing. An input change marked the original claim stale.

Each older reader rejected the paged state. We retained the complete
project and service state, then converted a separate copy back to inline
history at the original project path. All three older readers reopened
both generations of output under their existing IDs. The Unicode draft,
undo and checkpoint survived. Each file still contained exactly one byte.

### Interrupted upgrades

The [exit fixture](../../test/fixtures/kernel-exit.mjs) killed only the
disposable writer. The first two boundaries refer to the first running
index replacement. Older releases could already have sent the code.

| Exit | Upgrade from 0.5.32 | Upgrade from 0.5.24 and 0.5.25 |
| --- | --- | --- |
| Before the first replacement | Not run, no write | The file changed without a committed request |
| After the first replacement | Unknown, no write | A running receipt survived |
| Before the result replacement | Original output, one write | The last committed state was running |
| After the client reply | Original output, one write | Holding the first replacement left no committed request |

Eight simultaneous retries from 0.5.32 preserved the original identity at
each exit. The next cell ran on the original PID. With the older writers
a pre-fix probe sent the missing request again. An exclusive file create
caught the second attempt. We stopped candidate preparation and retained
the failed projects. An uncommitted file cannot establish a result.

[Kernel 0.5.28](https://github.com/YuLab-SMU/Rho-plugins/blob/549e7acd65642388bb0f8e0b8a733510c54fb604/plugins/kernel/README.md)
checks for an unfinished writer predating durable queue receipts before
connecting. For both older releases all eight interrupted projects stayed
readable. Eight retries and a fresh submission per case returned
`unavailable`, with identical index bytes and a single output byte.
[Application checks](../../test/kernel-recovery.test.mjs) also cover
a partial replacement left alongside a closed session.

**Before switching versions**, finish and close sessions in the original
service if it is healthy. Back up the entire project and service state.
If an older writer has already failed, preserve its project, client
replies, pending files and produced output. Compare them offline against
a known backup. Keep ambiguous history read-only. Never resubmit a missing
cell to reconstruct its outcome. Bytes that survived only in a client
reply cannot be recovered from the index.

### Four interfaces and two remote environments

[installed-handoff](../../scripts/ci/installed-handoff.mjs) takes the
installed package and a new screenshot directory. Chrome showed a stale
finding and refused a comparison after another program replaced the CSV.
Refreshing displayed both changed rows. From the browser we saved a
Unicode request for an independent check. A scoped MCP client read both
snapshots, verified the hashes and found that the May count went from
24 to 27. Repeating the same append created one note. A separate read-only
CLI agreed on the original binding. The reopened browser displayed both
messages and retained the warning. We inspected all five screenshots.
This was a scripted handoff. Independent user observation remains open.

The installed Kernel ran K1 and K2 separately through an isolated Ubuntu
OpenSSH server and an authorized external SSH connection with Slurm.
The scheduler placed one CPU and 1 GiB on a compute node separate from
the login host. A host exit left the unsent request unknown, its target
file absent and the next output present once. The same session, process
and allocation survived two reattachments. A checkpoint succeeded.
Two interrupt requests sent one signal after the matching start notice.
The next result was 43. Both pre-commit external runs ended with scheduler status
`COMPLETED` and exit code zero. These tests cover Python on a single CPU
allocation. They do not establish GPU behavior, multi-node execution,
time-limit termination or remote R recovery.

### Scope of the local candidate

The local macOS arm64 build used the explicit application source override
before the final documentation edit. Its SHA-256 was
`a62430e557f62ca5843ee2920c72b2a130ca02f52c7710e201ab35e326b550c3`.
The offline installation selected its own Core and passed seven recovery
and seven ordinary R checks. The owner suite passed 136 with two platform
skips. The local application run passed 662 tests with three platform
skips. Contract generation, verification and pack preflight passed.
The release candidate requires a clean build from
the committed sources, the same artifact digest in every platform report
and an independent installation check. No tag or npm promotion is part
of this exercise.

## Windows desktop recovery

On 2026-12-22 we repeated [the Windows checks](https://github.com/YuLab-SMU/Rho/issues/120)
in a standard Windows 11 x64 desktop session with disposable projects. The original
WinPE archive was unavailable. The baseline was a clean local build of 0.5.33
from `f6912b8`, Plugins `549e7ac` and Core `19b7ed7`. The offline installation
passed seven recovery and seven ordinary R checks. Three additional probes found
failures outside those checks.

- We set a Python variable to 41. A second cell printed a marker and slept.
  Detaching immediately saved the frame position but left the cell waiting for
  the start notice it had already consumed. Two interrupts sent no signal.
  Waiting 1.1 seconds before detaching allowed the periodic save to finish.
  The kernel now saves both fields together before releasing the session.
  Both timings on a local repair build produced one native Ctrl+C, the same
  Python process and a next result of 43.
- Removing a retained output page blocked execution as expected. Shutdown
  repeated the failed load. The kernel now discards the rejected load before
  it owns any session. Shutdown left the index unchanged and restoring the
  page recovered all 8,193 bytes.
- Stopping the supervised runner or shutting down the service left a Python
  subprocess alive. The parent exited before the Windows console helper attached.
  The supervisor now invokes system `taskkill /T /F` while the parent is alive.
  Both probes ended the runner and subprocess. A missing or timed-out system tool
  can still leave descendants after a direct stop.

Plugins [357208e](https://github.com/YuLab-SMU/Rho-plugins/commit/357208e4b4e3da19f879fe5304c8b7d62157098f)
passed six session and 17 storage and frame tests. The terminal suite passed
19 with three Unix-only skips. Both Windows PowerShell 5.1 and PowerShell 7
ran. The tests now wait for a child PID or a cell start, use the utilities
shipped with Git for Windows and allow trailing console spaces after a prompt.
The application selected kernel package 0.5.29 and entry 0.5.6. All ten
[recovery tests](../../test/kernel-recovery.test.mjs), both [launcher tests](../../test/launcher-stop.test.mjs)
and the [development server test](../../test/dev.test.mjs) passed. The issue
records the package digests, environment and separate installation results.

An additional [protocol check](../../test/protocol.test.mjs) inherited CommonJS
from a parent of the Windows temporary directory. A disposable CommonJS parent
reproduced the import failure. Declaring the test package as an ES module
matched the application's module type and the same check passed.

## Windows session and terminal checks

For [#116](https://github.com/YuLab-SMU/Rho/issues/116) we used disposable
projects on Windows 11 x64 build 26200.9550 with Chrome 159, Node 22.23.4,
R 4.5.1 and Python 3.13.9. The application selected Plugins
[35a1c15](https://github.com/YuLab-SMU/Rho-plugins/commit/35a1c159b547ebb1cfb768c7a04b5e47e5914919)
with kernel 0.5.31 and kept Core `19b7ed7`.

### Terminal and history

Studio already used the Windows ConPTY host and a PowerShell bridge. Resizing
the browser changed the size reported by `mode con` from 144 × 30 to 112 × 24.
The terminal echoed Chinese text, Ctrl+C interrupted a foreground loopback
ping, and an Agent wrote and read back `Agent116`. The shell exited with code 3.
In two further runs, closing a live terminal and shutting down its host each
ended the shell, a child and a grandchild. Recording stays off in `cmd.exe`
because its prompt cannot reliably report the last exit code.

![Chinese input, Ctrl+C and the Agent's echo in Studio](../assets/windows/conpty.png)

Windows PowerShell 5.1 and PowerShell 7.7 each recorded three commands from
the browser and four from the test Agent named `terminal`. Multiline input
stayed together and successive failures kept exit codes 1, 1 and 7. The test
marker appeared only in project history. The component tests also exercised
Git Bash 5.2.37, mixed input, typeahead and forged marks.

![PowerShell history with both authors and repeated failures](../assets/windows/powershell-history.png)

### Reading during a cell

Windows R has no live memory fork. Cell 2 changed the table and then slept.
An ordinary `kernel.inspect` returned `busy` without a value. An explicit
`snapshot: true` request for a previously read page returned 41 and 42 with
`afterCell: 1` and `runningCell: 2`. Opening a different page in Studio showed
only the summary from cell 1. After cell 2 finished the table showed 51 and 52.

![Variables and Object label the earlier data while cell 2 runs](../assets/windows/r-previous-cell.png)

### Connections and live Agents

The [ownership check](../../test/session-continuity.test.mjs) still accepted
a child PID after the child exited. Rho now shares only concurrent Windows
process queries, checks that the same adapter is still active and queries
again on a later request. The regression failed before the change and passed
afterwards. It tests exit directly. We did not force Windows to reuse a PID.
A [connection test](../../test/agent-connect.test.mjs) also found local
state outside its temporary home. The test now isolates Windows application
data and Rho's state and configuration directories.

Codex CLI 0.179.0 answered in the same session after we closed and reopened
the panel. It remembered 41 and added two.

![The reopened Codex conversation returns 43](../assets/windows/codex-resume.png)

In a separate live run Codex used Rho tools to run R and Python cells and
write and read back `TERM116`. The command record showed exit 0. The local
browser ran `console.run` and received `Browser116`. That method is reserved
for the local browser.

![Codex reports both cells and the terminal readback](../assets/windows/codex-tools.png)

Claude Code 2.1.355 initially received HTTP 403 on the first message. After
a provider change the panel timed out and separate CLI checks saw HTTP 502.
Once network access was restored, the first reply was `READY`. An early
test clicked while the panel still showed Stop and left the follow-up in
the input box. We repeated the run in a fresh project, waiting for the
completed reply and the Send button before continuing.

After we closed and reopened the panel, Claude Code added two to the 41
from the first message and returned 43. The Rho conversation ID and the
Agent session ID stayed the same through all three turns.

![Claude Code remembers 41 and answers 43 after the panel reopens](../assets/windows/claude-resume.png)

The local browser ran `echo Browser116` through `console.run` and received
`Browser116`. In the third turn Claude Code used `kernel.run` for R and
Python. The two completed Notebook cells credited the Agent and recorded
`[1] 41` and `42`. Rho observed `console.terminal.write` and
`console.terminal.screen`. The terminal recorded a single Agent command,
`echo TERM116`, with output `TERM116` and exit code 0. The screenshots
mask the model and cost.

![Claude Code reports both cell results and the terminal output](../assets/windows/claude-tools.png)

### Windows test coverage

Direct SSH failed the Unix control socket permission check before the client
could start. Windows now opens a connection per request with batch mode and
timeouts intact. All seven [remote tests](https://github.com/YuLab-SMU/Rho-plugins/blob/35a1c159b547ebb1cfb768c7a04b5e47e5914919/test/kernel-places.test.mjs)
passed with local SSH, serverctl and Hoploom stand-ins and real R and Python.
Git Bash's POSIX login locale initially corrupted the multiplication sign in
a table size. The test relay lets native R use the Windows locale. This run
did not contact a live SSH server.

The [first Windows CI run](https://github.com/YuLab-SMU/Rho/actions/runs/51016291615/job/157505014526)
passed the application tests but timed out in both R interrupt tests. The
runner selected `bin/Rscript.exe`. The desktop had found `bin/x64/Rscript.exe`
first. With the launcher's directory first on PATH both timeouts reproduced.
The launcher and R had different PIDs. Matching the signal to R's reported
PID delivered the interrupt, but the next cell had lost its variables.

Both direct and supervised local sessions also lost their identity after
an interrupt through this launcher. Kernel 0.5.31 starts the x64 interpreter
from the same installation for that layout. Both sessions then kept their
PID, session ID and value. A cell following the interrupt returned 42 from
`kept + 1`. The seven remote cases passed with either directory first on PATH.

In Chrome we clicked Interrupt while cell 2 slept after changing the table.
Rho recorded the interruption. Cell 3 ran in the same R process and read
51 and 52. Interrupting the cell preserved changes R had already made.

![Cell 3 sees the table after interrupting cell 2](../assets/windows/r-interrupted.png)

The [first Linux run](https://github.com/YuLab-SMU/Rho/actions/runs/51016291615/job/157505014700)
also missed a work graph cache hit. The same check passed on the Windows
runner, on this desktop and on the [next Linux run](https://github.com/YuLab-SMU/Rho/actions/runs/51020353417/job/157518736511).
The cause of the first miss remains unknown.

The selected plugin tests passed 42 cases with five skips for Unix shells
and forks. The Windows equivalents ran. All 40 focused application tests
passed across eleven files. On [Rho 070e722](https://github.com/YuLab-SMU/Rho/commit/070e7224cd6e7e9fd5ad0b389c1a328c8326cfa3)
the [Windows test job](https://github.com/YuLab-SMU/Rho/actions/runs/51020353417/job/157518736504)
reported 261 passes, no failures and 16 skips across four suites. All three
Rscript tests and all seven remote tests ran and passed. The conversation
suite ran too. The [Windows figure job](https://github.com/YuLab-SMU/Rho/actions/runs/51020353417/job/157518736416)
passed. Both macOS jobs were cancelled, leaving the [workflow](https://github.com/YuLab-SMU/Rho/actions/runs/51020353417)
with a failure result.

### Tool status when a reply stops

A [later Windows run](https://github.com/YuLab-SMU/Rho/actions/runs/51027590118/job/157543289693)
read a stopped reply with a tool still marked `requested`. The same test
passed alone on this desktop. To reproduce the timing, the
[regression test](../../test/conversations.test.mjs) holds a file capture
open after stopping the test client. The first read of the stopped reply
then showed `requested` locally too.

Rho used to wait for file comparisons and snapshots before marking
unanswered tool calls `unknown`. It now does that as the Agent driver
finishes, preserving the outcomes it already received. The held capture
test passed, as did the original test. The five conversation, continuity,
presentation and evidence suites passed all 33 tests on Windows.

## First Windows install

On 2026-12-22 we checked [#114](https://github.com/YuLab-SMU/Rho/issues/114)
on Windows 11 x64 build 26200.9550 with Node 22.23.4 and npm 10.9.9. The
public Markdown already specified `codex-acp` and `--agent codex`. Its
Windows steps used the earlier projects and state directories. The hosted
Skill mentioned npm and PATH but lacked a PowerShell check. The equivalent
HTML setup URL returned 404.

The local npm cache initially reported 0.5.9. A fresh cache and the npm
registry agreed on 0.5.32. We checked the registry tarball against its
published integrity value and installed it offline in a disposable global
prefix containing spaces and Chinese characters. These tests used isolated
profiles on this machine. We did not change the desktop user's PATH, home,
client settings or existing services.

### Check each stage

- In PowerShell 5.1 and 7.7 the [preflight](../../SETUP.md#before-installing)
  stopped with Node alone. Both shells distinguished an absent PATH entry,
  a working PATH and an older launcher ahead of the intended one. With no
  prefix on PATH the package and launcher existed and the absolute path
  printed 0.5.32. We kept that installation.
- With an invalid `CODEX_HOME`, `codex --version` succeeded and
  `codex mcp list` failed. Restoring the test home fixed the listing.
  We used a file in place of a directory to cause the failure. We did not
  reproduce the reporter's exact home resolution error.
- Without R, the background service answered HTTP 200 from a new shell.
  Chrome 159 opened the example with Codex selected. We followed the
  printed URL instead of asking the launcher to open the default browser.
- Both clients' default Skill installations matched the two generated
  files. The CLI returned the install reference. A separate full copy
  matched all 18 shipped files.
- Codex Desktop's bundled CLI 0.179.0 loaded the test profile's registration
  in a new ephemeral read-only app-server thread. It discovered seven Rho
  tools. `rho_index` returned 14 groups and the project ID seen in Chrome.
  Checking the running service kept its PID. After an orderly stop and a
  restart with both original folders, another fresh thread got the same
  scope without a new grant. This exercised the Desktop binary through
  its protocol. We did not change the running Desktop window's profile.

![The installed example opens with Codex selected](../assets/windows/codex-install.png)

A separate plain profile started the Claude Code backend with the default
state folder. Both shells located the private connection file through
`status.state`. Claude Code listed the local MCP entry as connected.
We supplied only that registration to a fresh signed-in Claude Code
2.1.355 session. The first call did not confirm the scope. A fresh check
observed exactly one `rho_index` call with empty arguments, a successful
result and the matching project ID. Both trial services were stopped.

### Publishing the guide

The Windows home build could not spawn the npm command shim. Using npm's
CLI under Node exposed a second failure when the module loader read a
drive letter as a URL scheme. File URLs fixed the imports. The home build
now renders the same guide as the raw Markdown without requiring the
full documentation site. The full build also exercises the demo and
documentation. The seven focused test files passed 27 cases and skipped
one Unix socket test on Windows.

## Extension checks and worker shutdown

On 2026-12-22 we tried three local extensions on Windows 11 x64 with Node
22.23.4. A Skill without a host installed and opened, but `rho plugin check`
rejected its missing entry path. A second package called `graph.read` without
declaring it. The check passed, then the service rejected the call. The third
package declared all three reads. It recovered a retained table after a change
and reported the original bytes unavailable in a project without a capture.

The [plugin checks](../THIRD-PARTY-PLUGINS.md) now skip the host step for
content alone and check each sampled delegation against its operation.
In a live `rho plugin dev` session we installed the Skill, added the invalid
operation and saw the old digest stay selected. Declaring the method allowed
the watcher to install the next revision.

In 20 read-only calls, trying to remove the worker's empty working directory
immediately after the reply failed with `EBUSY`. Waiting for process exit
released it every time. Rho now keeps the first outcome until the worker
closes. Immediate removal passed all 20 repeats. Closing the extension manager
during an unanswered call left its original receipt `unknown`.

The three new reproductions failed before the fix and passed afterward.
Seven focused suites passed 42 tests and skipped one Unix socket case.
The platform CI list now includes the extension suite.
