# Architecture closeout for Rho 0.5

This maintenance batch covers the eleven review rounds after
[0.5.25](https://github.com/YuLab-SMU/Rho/tree/v0.5.25).
Versions 0.5.26 through 0.5.31 are local builds. Only 0.5.32 is
selected for registry publication after installation checks. The
[release workflow](../RELEASE.md#ci-and-npm-publication) publishes
the retained candidate. A source commit alone establishes no installation.

## 0.5.26 · Original findings

We replayed the review against the integrated source at
[`fba7e43c`](https://github.com/YuLab-SMU/Rho/commit/fba7e43c2e6b07769cc90664aab597961e181a15).
Every probe used a fresh disposable project. The baseline used the
0.5.25 tag. The eight findings below keep their original priorities.

| ID | Before | Observed after the repairs |
| --- | --- | --- |
| P0 01 | A completed Python cell ran again after exit | Forced exit after a delayed reply. Retrying returned the original session and cell with one byte on disk. |
| P1 02 | Reading the timeline adopted and closed Python | No registration on either read. Python stayed alive after the reader closed. |
| P1 03 | Late save A replaced a newer B | A retained its retired ID. Only B remained available. |
| P1 04 | Console receipt eviction let a command run again | The original command ID and exit 0 came back. The file still held one byte. |
| P1 05 | Opening B ran a cell in A | Both distinct and colliding view IDs printed Batch B in the selected Notebook. |
| P1 06 | Reverse completion left a stale running command | The graph revision changed on the slow exit and matched the cold read. |
| P1 07 | Known exits appeared unknown | The graph showed returned exits 7 and 0, two actions and one failure. |
| P2 08 | Matching session IDs hid one producer | Both synthetic messages survived all three ID combinations. |

The [request replay](REQUEST-RECOVERY.md) checks the original receipt
and file after eviction. The [session and graph replay](GRAPH-IDENTITY.md)
checks the selected Notebook, the live and cold graph, and a paired
browser without private grants. The three timing controls kept the
original cell. In three projects, eight simultaneous retries per action
after restart and eviction left one write per action. Changed inputs
conflicted. The old probes that expected a missing receipt or a new
history entry used the corrected assertions documented in those records.

The service and browser subset passed 41 checks. The component subset
passed 135 and skipped five Windows checks on macOS. Offline verification
of all eleven evidence bundles covered recorded results and expected
baseline failures. A recorded simulation cannot establish how an
independent person would use Rho.

## 0.5.27 · Reading the handoff

The monthly handoff started with two tables derived from the same
153 records. The first calculation retained 111 rows and the second
retained 116. An independent calculation found changes in May and
August only.

To check a handoff in the existing WebUI, open the outdated note and
compare its saved table with the current one. In Graph, inspect the
same versions from file history. Check the keyed row before updating
a number. If the comparison cannot recover the older bytes, leave the
question open. If another writer saves during review, reopen the
comparison before applying a correction.

The 25 focused checks covered both comparison paths, missing captures,
a stale preview, a lost edit response, draft recovery, scoped edits and
the decision on an earlier answer. The [browser episode](VERSION-HANDOFF.md)
distinguishes a scripted walkthrough from independent usability evidence.

## 0.5.28 · Shared work after restart

A fresh [relay](NOTES-RELAY.md) passed 96 handoffs with 288
updates. The late retry preserved the final state. An intervening
edit remained separate from the earlier author's text.

For the [branch replay](NOTES-BRANCHES.md), two simulated contributors
started from the same note. One counted the nine available days in
June. The other calculated their mean. We submitted the count first,
the mean first and both concurrently in three separate projects.
Both proposals survived each ordering. After explicit selection,
all three cold reads returned identical note bytes. The note kept
29.44 ppb as a mean for the observed days and left the full month
out of the comparison.

The original verifiers checked these four new projects alongside
archived controls. All 65 focused continuity checks passed. These
runs exercise the application merge and retry paths. They do not
measure agreement between independent people.

## 0.5.29 · Documents, commands and code

The document tests exercised HTTP and a separate MCP process, including
author undo and targeted revert. Other checks covered native attachments,
previous valid outputs after a failed update, scoped feedback and a
managed request after a lost acknowledgement. This subset passed 53
checks and skipped a Windows command shell case on macOS.

The [upgrade regression](../../scripts/ci/upgrade-replay.mjs) opens a
disposable project, appends to separate files from Python and Console,
closes the old service, and resubmits both requests to the new one.
The registry packages 0.5.24 and 0.5.25 and the local 0.5.26 each
passed when reopened with the installed 0.5.27 build. Each retained
the project, session, cell, output, command and exit code. Both files
kept one append and reusing an ID with changed input failed.

Run `node scripts/ci/upgrade-replay.mjs OLD_PACKAGE NEW_PACKAGE`
from the checkout with paths to the two installed package directories.
This tests an orderly upgrade with saved receipts. A receipt lost
before an old service exited cannot be reconstructed from the retry.

## 0.5.30 · Recovery and installation

The 20 stability checks passed, including the 50,000-file walk, a
restore interrupted during a write, refusal of a corrupt archive
before touching an active kernel, preservation of unsaved buffers,
passive reads after restart and an unknown execution outcome. This
is a functional scale check. It establishes no latency guarantee.

The [installation episode](../../scripts/ci/foundation-episode.mjs)
passed all 32 steps with a disposable home directory and npm prefix.
The test repacked a copy of the bundled 0.5.28 installation so its
dependencies were available offline. It exercised migration, restart
after a crash, local upgrade and removal. Native service registration
stayed in preview. The separate platform matrix checked simulated
paths. Each original local tarball gets its own empty-cache install
check on Apple silicon.

One source build raced a rebuild of the shared plugin output directory
and missed the requirements module. Separate worktrees for packaging
and source checks removed the overlap. The repeated build passed.

## 0.5.31 · Freeze and integrated checks

Through 0.5.31 the runtime, WebUI, protocol and component selection
remained unchanged from the eleven-round integration. The selected Core commit begins
`19b7ed7` and the Plugins commit begins `b5c3eb3`. The contract check
reported 185 operations. **Correction on 2026-12-21.** The index contained
184 operations. The historical check counted `shared.json` as one more
operation. Generation and checking now count the same index keys. Pack preflight
checked 15 package manifests including contracts. The application
bundles 13 selected plugins and their contracts package.

On installed 0.5.29 we repeated the [same-version package
experiment](PACKAGE-DRIFT.md) using the bundled Core, three scoped
roles and a simulated review. We recomputed five monthly values per
execution outside R and checked them after restart.

| Series | Executions | Detected | Missed | False positives | Wrong caller |
| --- | ---: | ---: | ---: | ---: | ---: |
| Main | 5 | 4 | 0 | 0 | 0 |
| Extended, including the main cases | 10 | 8 | 1 | 0 | 0 |

Changing a captured coefficient from 0 to 5 with the same function
body still changed the table without a recorded explanation. The
browser showed this limit. Differences in loaded code alone do not
establish cause. Neither scan found any of the four seeded private
patterns. These scans cover only the files and patterns tested.
No further dependency tracking is part of this release.

## 0.5.32 · Delivery

Before the final build, the macOS source suite passed 642 checks
with three Windows skips and no failures. We verified the digests
of the four Core binaries from the preceding package against the
selected Core release. Each local build from 0.5.26 through 0.5.31
passed an empty-cache install, launcher shutdown, managed recovery
and the ordinary R project on macOS arm64.

Projects from installed versions 0.5.24 through 0.5.30 retained
both request identities in 0.5.31. For 0.5.24 and 0.5.25 we also
repeated the monthly review in Chromium. Both handoffs preserved
the original tables, rejected the stale write and retained the
draft through restart. Neither ran the analysis again.

For the final check, repeat both upgrade paths from each of
0.5.24 through 0.5.31. Compare the current and saved tables before
accepting the edit. Confirm two computations, one follow-up and
zero stale claims after reopening. Keep the upgrade evidence with
the release, including the digest of the installed package.

### Pairing during startup

The original paired Graph probe passed at first. On a repeat with
the first 0.5.32 source build, the tab requested the full graph,
session list and terminal commands. The service denied these reads.
Holding the pairing response for 800 ms exposed 15 earlier requests
using this machine's access in a disposable project. The browser had
already mounted the local workspace while it waited for the link.

The [browser regression](../../test/graph-continuity.test.mjs) failed
before the repair. The page now resolves the link before mounting
any workspace reader. Under the same delay there were zero project
requests before redemption. The first visit and reload used the
narrowed session, with one redemption and no private graph calls.
A rejected link still reports the fallback to local access. When
the tab cannot store an accepted session, it stops before opening
the project. Discard the earlier local build.

### Publication

Only tag `v0.5.32` after the main candidate passes CI. The
[release check](../../scripts/ci/release-check.mjs) matches the
tag, source, build run, tarball and installation receipts on macOS
arm64, Linux arm64 and x64, and Windows x64. Compare the published
npm bytes with this exact candidate. Local builds have their own
digests. This batch makes no signed desktop distribution claim.
