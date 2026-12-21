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
