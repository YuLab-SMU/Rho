# Rechecking the 0.5.33 candidate

On 2026-12-21 we repeated the [earlier recovery work](RECOVERY-AND-EVIDENCE.md)
using disposable projects on macOS arm64 with Node 22.22.3. The revised
application at `bd83b9e5` selects Plugins `48270e4` and the same Core
`19b7ed7`. This is a local, unsigned build. The original and revised
packages both report 0.5.33. Select them by digest.

| Package | SHA-256 |
| --- | --- |
| Original 0.5.33 | `266bb74e6be9d8cfdd0949624eeeb27cc6980098fb00ec33e0ee65ca4b6a3da3` |
| Revised 0.5.33 | `89c329dc435e56f4b3a3c3e6b0926ba04beae92d705ad90e7e4811fe03e229ac` |

## Recovery and observation

| Intervention | Result on the revised build |
| --- | --- |
| Remove the index after a clean stop with 32 sealed cells. Retry the same request eight times. | Both the original 0.5.33 writer and the new writer left recognizable history. All eight attempts were refused in each case. Pages stayed intact. After restoration, all 32 cells returned with one original side effect. |
| Remove a referenced page, attempt a run, then restore it under the same service. Fail one host during shutdown. | A failed passive read was retryable. The original cell ID returned. Shutdown reported the failure, visited the remaining owners and released the service lease. |
| Set both cell and receipt limits to one. Run A and B, detach, restart and request A again. | A returned the original ID with expired output marked cut. New cells in A and B used their respective original processes. This also worked across the original and revised candidates. |
| Keep a 0.5.32 Python interpreter, run a three-second sleep after attaching and ask to interrupt at 250 ms. | The matching readiness message enabled the interrupt. The cell ended interrupted in the same process. The original 0.5.33 and revised supervisors also passed. A pending intent remains cancellable before dispatch. |
| Truncate a verified R operation alongside an independently registered CSV. Remove or damage a snapshot separately. | Catalog and observation reads reported partial results. The unrelated CSV remained readable. Unconfirmed bindings stayed hidden and could not authorize cleanup. Historical verification survived. Current availability changed to missing or unknown and recovered after the matching bytes returned. |
| Scan with only visual and graph read grants. Lower an existing two-entry ledger to a one-entry budget. | The installed Chromium scan and graph read left the baseline absent. An authorized read created it. The reduced limit reported uncertainty and preserved the original ledger byte for byte. |
| Remove the only Notebook output page and inspect the project through the browser, digest, CLI and hook. | The incomplete observation survived an otherwise empty graph. Overview and Graph showed the warning and cleared it after recovery. A read-only hook also disclosed an unpersisted baseline. |
| Close a terminal during sleep. Separately finish two terminals in reverse order and delay the last replacement by 450 ms. | The unseen exit stayed unknown with no confirmed end. The known exits 7 and 0 kept their own step outcomes. Hot, rebuilt and cold CLI views agreed. A group of observed terminal commands can be complete with a failed step. |

The reproductions live in [Notebook recovery](../../test/kernel-recovery.test.mjs),
[artifact publication](../../test/artifact-commit.test.mjs),
[claim history](../../test/graph-ledger.test.mjs) and
[terminal ordering](../../test/graph-terminal-order.test.mjs).
The first combined run exposed five failures. It caught a mistaken equality
between a native ID and a storage key, over-validation of pending operations,
a changed terminal grouping rule, premature reporting of dispatch and a
race between a visible exit and the durable record. The delayed-write test
reproduced that race before the fix. Terminal reads now wait up to
`commandCommitWaitMs` (2,000 ms) for the corresponding save. A timeout or
failed save reports unavailable.

## File paging

Each local service registered the same 8 MiB zero-filled file. After one
warm-up page, curl reused a connection for 128 independent 64 KiB
`resource.read` requests from offset zero. No cursor was supplied. Five
interleaved rounds per installation returned 640 successful full pages
each. The table shows medians of the per-round sum of curl transfer times
and per-round page p95. The slowest round is included.

| Installation | Full file | Page p95 | Slowest full file |
| --- | ---: | ---: | ---: |
| 0.5.32 | 386 ms | 3.98 ms | 1,014 ms |
| Original 0.5.33 | 1,557 ms | 12.99 ms | 1,966 ms |
| Revised 0.5.33 | 256 ms | 2.41 ms | 554 ms |

Every independent page still checks both complete streams. Up to
`maxReadCacheBytes` (16 MiB) one previously checked copy can be compared
byte for byte. Larger or competing reads fall back to streaming hashes.
Equal timestamps alone never validate a page.

A second test used the installed client and a single-use cursor starting
at offset zero. All three runs at each size reassembled the expected
digest. Median end-to-end times were 195 ms for 8 MiB and 1,479 ms for
64 MiB (1,024 pages). The first and final pages check both complete files.
Intermediate pages verify both copies of touched blocks against the opening
version. A change outside those blocks can be detected at the final check.
The cursor cannot transfer a grant or select a different version. Complete
the sequence to confirm the full snapshot.

## Persistence cost and rollback

Kernel 0.5.29 pairs a generation in the Notebook index with a bounded,
checksummed commit history. Two staged files sync in parallel. A reader
can identify a committed index before finalization. A writer can finish
that rename without sending code. Missing or mismatched evidence blocks
adoption. The history retains 16 transitions by default, configurable
from 1 to 128. It does not contain a second copy of cell output.

Three interleaved runs per installed plugin used
`scripts/kernel-state-cost.mjs 60 8192` from the Plugins repository, one
warm Python process and 60 cells per run. Median cell latency rose from
42.0 to 55.2 ms and median p95 rose from 48.7 to 63.1 ms. Total bytes
written rose from 28.88 to 30.16 MB per run. The first implementation
took about 120 ms per cell. The remaining extra sync cost matters for
short cells. These are machine-local measurements.

Back up the complete stopped project and service state. Retain the index,
history, any pending history, output pages, plots and checkpoints together.
A missing index cannot be reconstructed from payloads. If an older writer
left no surviving evidence at all, local inspection cannot establish what
it executed. Restore a matching backup before resuming uncertain work.
Use the [conversion procedure](../../scripts/ci/upgrade-evidence.mjs)
only on an isolated copy. Do not alternate writers on one project.

## Verification boundary

The final application suite passed 666 checks and skipped three Windows
cases. Plugins passed 377 and skipped five Windows cases and one Linux
process check. Contract checks agreed on 184 operations. Pack preflight
passed. The [offline installation](../../scripts/ci/ci-install-check.mjs)
verified the digest, started the packaged Core and passed seven recovery
and seven ordinary R checks. The [installed handoff](../../scripts/ci/installed-handoff.mjs)
covered browser input, a changed-file refusal, recovery, scoped MCP access,
CLI agreement, a plain CSV card and a single retained notes update.

Orderly upgrades and rollback on a copy passed from 0.5.24, 0.5.25 and
0.5.32. At four interrupted boundaries, 0.5.32 yielded not-run, unknown,
done and done in order. All eight ambiguous 0.5.24 and 0.5.25 projects
remained blocked. Original 0.5.26–31 packages were unavailable. This run
did not exercise Windows, Linux installation, live SSH or Slurm, physical
power loss, user studies, signing or publication.

## Notebook performance and recovery

The local candidate tested on 2026-12-21 uses Rho `2d65e7c1`, Plugins `a3120ab` (Kernel
0.5.32) and unchanged Core `19b7ed7`. The unsigned 0.5.33 archive for all
four targets has SHA-256
`b8990c9b9dd2532bbcf5f380e8143f7d8ad8c821996bdfcfbe1452bf6c194686`.
All builds were local. No tag, push or publication followed.

Each cell still passes three durable boundaries. The writer saves the
queue entry, saves the dispatch intent before sending the code and
persists the outcome before replying. On macOS the writer uses
`O_SYNC` for the history in the same directory, waits for that file to
close, then syncs the index. If the filesystem rejects the flag, both
files receive explicit syncs. Linux and Windows retain both file syncs.
The writer still publishes the pending history, replaces the index and
finalizes the history in that order, then syncs the directory on POSIX.
The macOS change avoids one repeated device flush per transition.
See [the libuv sync path](https://github.com/libuv/libuv/blob/v1.x/src/unix/fs.c#L158-L177)
and [Apple’s explanation of file and device flushing](https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/fsync.2.html).

With 32 eligible cells per output page, warm cells were still slow on
Linux. Testing 8, 12, 16 and 20 cells on XFS favored 8. On macOS, sealing
every 8 or 12 cells increased the 95th percentile. Kernel now defaults
to 16 on macOS, 8 on Linux and 32 elsewhere, including Windows. Explicit
`outputBatchCells` still wins. The 4 MiB page bound, output retention,
request identities and on-disk format are unchanged. Only new outputs
use the new batch size. There is no migration or background rewrite.

On longer runs the extra pages made serial checking visible. The writer
now checks referenced pages while preparing the two private files. All
three operations settle before the first rename or cleanup. Uncertain
commits and pending history still require page checks before recovery.
Fault injection held the last page check until both files had closed,
then failed it. Neither published file changed and no temporary file
survived. Removing a page before a pending promotion kept the pending
file intact until that page was restored.

### Measurements

We ran `scripts/kernel-state-cost.mjs 60 8192` from Plugins with the
kernel and contracts from each archive. Each run warmed one Python
interpreter, printed 8,192 bytes in each of 60 cells, checked the saved
terminal state, detached and retried the final identity after reconnect.
Each platform ran the three archives in all six orders. Entries show
the medians of the six per-run statistics. The byte count sums file sizes at rename, including
both renames of the journal. It does not measure physical device writes.

| Platform and kernel | Cell p50 | Cell p95 | Reconnect and retry | MB at rename |
| --- | ---: | ---: | ---: | ---: |
| macOS arm64 · 0.5.28 | 40.35 ms | 48.59 ms | 32.72 ms | 28.88 |
| macOS arm64 · 0.5.29 | 59.20 ms | 68.24 ms | 47.71 ms | 30.16 |
| macOS arm64 · 0.5.32 | 41.43 ms | 46.79 ms | 35.88 ms | 18.85 |
| Linux x64 XFS · 0.5.28 | 8.68 ms | 11.82 ms | 15.43 ms | 29.09 |
| Linux x64 XFS · 0.5.29 | 10.53 ms | 13.20 ms | 30.20 ms | 30.37 |
| Linux x64 XFS · 0.5.32 | 7.67 ms | 11.69 ms | 16.14 ms | 13.40 |

On macOS the median cell took 17.77 ms less than with the first paired
writer. Compared with the original, the median was 1.08 ms higher, the
95th percentile was 1.80 ms lower and reconnect with retry took 3.16 ms
longer. The six per-run medians ranged from 35.45 to 43.59 ms for the
original and 35.65 to 44.00 ms for this candidate.

On the same native Linux node, six runs per archive also exercised
longer histories and larger output. The paired writer is Kernel 0.5.29.
The original 0.5.33 uses Kernel 0.5.28.

| Linux XFS workload | Original p50 / p95 | Paired p50 / p95 | Current p50 / p95 |
| --- | ---: | ---: | ---: |
| 180 cells, 8 KiB | 10.13 / 14.34 ms | 12.51 / 17.40 ms | 9.56 / 13.16 ms |
| 60 cells, 64 KiB | 27.91 / 49.48 ms | 37.71 / 69.98 ms | 15.03 / 24.56 ms |

On Linux the two extended workloads took 25.99 and 43.31 ms respectively
to reconnect and retry. The original took 38.64 and 51.92 ms. The small
Linux case recovered 0.71 ms more slowly than the original in this run.
The benchmark checks the identity and exact retained byte count on every
retry. These timings describe the tested machines and filesystems.

### Regression evidence

- The macOS arm64 suites passed 666 application tests and 386 component
  tests with three and seven platform skips. Contracts agreed on 184
  operations and pack preflight passed. In Chrome a stale comparison
  refused a changed CSV, recovery showed the new rows and the note
  appeared once after reload. CLI and scoped MCP observations agreed.
- The earlier 8 MiB file paging test ran again against the two packages.
  Five interleaved runs without cursors verified the byte offsets,
  lengths and overall digest for 640 pages per package. The median sum of
  transfer times was 1,550 ms originally and 260 ms on this candidate.
  The median per-run p95 fell from 12.84 to 2.53 ms.
- The [process exit cases](../../test/kernel-recovery.test.mjs) preserved
  the request at queue, dispatch and both sides of the reply. Stopping
  before and after page publication kept complete results. A missing
  index after 32 cells blocked all eight retries. Restoring an index with
  a missing referenced page kept the graph and hook explicitly incomplete.
- Injected failures during history write, history sync, index sync and
  POSIX directory sync produced no false acknowledgement. A fresh reader
  found the complete old or new generation and the next save succeeded.
  A 32-cell page, two newer pages and an inline tail reopened together.
  Removing a middle page blocked both reading and saving. Replacing the
  original bytes restored the complete record. Five consecutive runs of
  12 storage, interruption and retry tests passed against the extracted
  package on macOS.
- We kept live Python sessions from Kernels 0.5.28 and 0.5.29. In both
  cases Kernel 0.5.32 reopened the original PID, cell and session IDs,
  Unicode output page and variable. Retrying appended nothing. The next
  cell returned 42. A cold read left the older unpaired index untouched.
  The first new commit recorded its digest as the predecessor.
- Upgrade and rollback on separate copies passed again from Rho 0.5.24,
  0.5.25 and 0.5.32. All eight ambiguous early histories stayed blocked.
  The four interrupted 0.5.32 outcomes remained not-run, unknown, done
  and done.
- Both Linux containers ran 39 focused checks, including the Linux-only
  process identity case, and skipped one Windows helper test. The arm64
  container ran in a Linux VM on Apple silicon. The x64 container used
  translation. The separate XFS measurements ran on a native x64 Slurm compute node.
- An isolated OpenSSH server and a separate live Slurm allocation each
  exercised a client exit just after the running intent replaced the index.
  The old request remained unknown and created no file. The next request
  wrote once and returned 42. After checkpoint and reattachment, two
  interrupt requests sent one signal following the start notice. The next
  cell returned 43 on the same PID. The Slurm allocation stayed the same
  on a distinct compute node and finished with exit code zero.
- One archive passed empty-cache offline installation, bundled Core
  selection, seven recovery checks and seven ordinary R checks on
  macOS arm64, both Linux targets and Windows x64. macOS and Windows
  used Node 22.22.3. Linux used Node 22.24.0.
- Windows ran in an offline Windows 11 24H2 x64 PE VM with an NTFS
  test volume, Python 3.13.5 and R 4.5.2. On that volume the installed
  package passed 24 storage checks, 12 application recovery checks and
  four additional R, path and shutdown tests. The R session test required
  installing its documented `jsonlite` dependency. Reattachment first
  reproduced a missed Ctrl+C because PowerShell was absent. A missing
  PowerShell executable now allows one isolated host Python helper.
  A timeout, denied launch or failed helper never triggers a second signal.
- WinPE lacks `taskkill` and PowerShell. The test driver stopped its
  launcher through `rho --stop` and cleaned up the deliberately paused
  R process after verifying its PID and executable. The Ctrl+Break test
  used the same Windows control event through a Python test helper.
  These substitutions leave the stock Windows runner, PowerShell terminal
  tests and full desktop installation outside this evidence.

This is process-crash, filesystem-error and restoration evidence.
Physical loss of power, full desktop Windows CI and usability studies
remain untested. Keep the stopped project and service state together
as described above.
