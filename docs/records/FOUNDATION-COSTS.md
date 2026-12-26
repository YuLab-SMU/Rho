# Project access and the cost of observation

## Preparing Rho 0.5.38

On December 26 we selected Plugins `95f1278` and kept Core `19b7ed7`
for the application after [0.5.37](https://github.com/YuLab-SMU/Rho/actions/runs/51423113989).
The [source checks](https://github.com/YuLab-SMU/Rho/actions/runs/51916575228)
passed on Linux, macOS and Windows, including the three figure jobs.
This version adds WorkBuddy conversation history and previews in Studio.
It includes the [idle](#idle-studio-windows-in-workbuddy) and
[resize](#resizing-a-studio-table) fixes. The WorkBuddy connector and
desktop menu have their own delivery.

We repeated the resize test on a 650-row table starting at row 345.
Each of 40 round trips took 32 steps. At desktop widths, the original
renderer retained 50 more destroyed focus handlers after collection.
The selected renderer retained no additional handlers and returned to
rows 345–363. Crossing from 768 to 767 pixels returned both renderers
to row one. That scroll position issue remains open.

The [Core publication](https://github.com/YuLab-SMU/Rho/actions/runs/51925978479)
used the [verified offline archive](../../scripts/ci/core-source.json).
Local packing with owner-only permissions initially produced different
tar headers. Using the CI file permissions reproduced all four published
archives byte for byte. The local npm session could not list the current
publisher bindings. We checked the prior binding records and verified
each new npm signature and provenance against the GitHub workflow and
commit. With empty caches, the private test application selected exactly
one matching Core package per target. Only macOS arm64 ran natively in
this local check. The [application release](../RELEASE.md#ci-and-npm-publication)
separately checks the candidate on all four targets.

## Resizing a Studio table

On December 26 we repeated the [interaction left open by the idle replay](#idle-studio-windows-in-workbuddy).
Each run used a disposable project, the same keyed 110-row, four-column
CSV and Chrome 159.0.8154.113. One cycle changed the viewport from 892
to 380 pixels and back at a constant height of 720 pixels, with 65 ms at
each width. We allowed 700 ms to settle at each checkpoint, read the used
JavaScript heap, forced two collections, read it again and took a heap
snapshot. Only the test harness forces garbage collection.

### Why objects survived

The original renderer `f3c71f47` measured cell contents again on each
pane resize. When AG Grid 36.2.0 applied different widths, it refreshed
the displayed columns and reattached header focus handlers. A bound
cleanup callback in the header controller's `destroyFunctions` array
still referenced each destroyed handler. The header row controller
kept a second set of expired helpers through closures. Live focus
handlers stayed at eight. They were counted separately from destroyed
handlers by their focus properties and destruction flag.

Reusing the measured widths stopped both series. That change alone
still left 1,660 updates in React queues of three or more entries after
100 cycles. The row containers kept setting the same visibility and
the grid body kept setting the same sticky width and pinned overflow.
In a separate 50-cycle desktop-only replay between 892 and 1,192 pixels,
the shell also queued 86 copies of the same view list.

[Tables](https://github.com/YuLab-SMU/Rho-plugins/blob/c6d0e2d71e71904a240610771a7dd4ae05b49de4/plugins/tables/src/ui-grid.tsx)
now keeps measured widths by column in a weak map. It fits the current
viewport once per frame, respects manual widths and lets the native grid
own its DOM. React owns the host and controls. Unmounting destroys the
grid. The [workspace](../../web/shell/workspace.tsx) reuses its notebook
list across width changes, keeping layout notifications tied to actual
changes. In the fixed desktop replay no queue held three or more entries.

### What collection reclaimed

The fixed renderer was `7a1fb26a`. Heap readings are in MiB. The last
column counts objects with the React update fields `revertLane` and
`hasEagerState` throughout the page, including short queues.

| Build and cycle | Before GC | After GC | Retired handlers | Updates |
| --- | ---: | ---: | ---: | ---: |
| Earlier, 0 | 14.004 | 12.437 | 2 | 157 |
| Earlier, 100 | 25.561 | 16.768 | 89 | 1,956 |
| Earlier, 500 | 19.689 | 18.274 | 462 | 9,102 |
| Earlier, 32 s later | 18.400 | 18.274 | 462 | 9,102 |
| Fixed, 0 | 13.937 | 11.323 | 2 | 10 |
| Fixed, 100 | 19.590 | 14.279 | 2 | 8 |
| Fixed, 500 | 17.678 | 15.894 | 2 | 8 |
| Fixed, 32 s later | 16.007 | 15.895 | 2 | 8 |

On the fixed build the two original handlers kept the same snapshot IDs through
all 500 cycles. From cycle 100 to 500 the number of nodes classified as JavaScript
objects grew by 9,740 on the earlier build and by one on the fixed build.
In the fixed run, DOM nodes held at 1,816, listeners at 1,113 and nodes
flagged detached at 118 over that interval. The native grid includes
unused pinned cell containers. Detached counts were higher than the
earlier build's 56 and stayed level. Closing the table left two detached
nodes and zero live or retired focus handlers in both runs.

From cycle 100 to 500, the heap after collection grew by 1,579,112 bytes
on the earlier build and 1,694,088 bytes on the fixed build. Snapshot
code grew by 1,564,224 bytes on the fixed build over that interval.
Over the final 100 cycles, heap growth fell from 155,248 to 33,748
bytes. Heap readings and snapshot sizes use different accounting.

We disabled V8 just-in-time compilation in a separate pair of runs.
Between cycles 100 and 500, the heap after collection grew by 365,184
bytes on the earlier build and 1,656 bytes on the fixed build.
The inspector also kept native network records during the replay.
The counts and heap readings describe this interaction in Chrome.
They do not bound the physical footprint of WorkBuddy.

Changing density once after the rest raised the fixed count of retired
handlers from two to four until unmount. Repeated content or density
changes remain outside this width-only result.

The [browser regression](../../test/table-background.test.mjs) waits
for actual column widths on both sides of the mobile breakpoint and
at two desktop widths. It compares post-collection snapshots while the
original grid stays mounted, then sorts and drags a column. It failed
on the original build with six retired handlers growing to 54. The fixed
build kept two retired handlers and 15 React update objects before
and after both sets of 12 cycles. In additional checks a 184-pixel manual width survived resizing, a failed
filter showed an error and recovered after editing, and changing the
selected figure row preserved the new selection.

### Height changes in four open tables

The width test missed a second path. Changing width renders the
workspace, which can drain pending updates. We opened four Chrome
pages in one browser context with a separate disposable project per
page. Each page started at 892 × 720 and made 200 round trips to its
own target, spending 90 ms at each size. We checked that the original
grid stayed mounted and took snapshots after two collections per page.

On `7a1fb26a`, changing only the height left 403 React update objects
after 100 cycles and 803 after 200. Waiting 32 seconds and collecting
again left all 803. Two queues held 400 entries each. Studio kept
submitting the same stage width. The table kept clearing an already
empty row range because the entire dataset fit in one data page.

The [workspace](../../web/shell/workspace.tsx) now compares widths
before scheduling a state update. The [table and figure views](https://github.com/YuLab-SMU/Rho-plugins/blob/95f1278850e5aba837007cc957d1e493614091b7/plugins/tables/src/ui-grid.tsx)
compare the visible range and scroll indicators before submitting them.
The height test waits for the rendered row count to change and return.
In 24 cycles the update count went from 14 to 81 before the fix and
from eight to three after it. With 650 rows, changing the height took
the visible range from 345–363 to 345–356 and back.

On renderer `9d6f9cf0`, each page had the same number of JavaScript
objects at cycles 100 and 200. The last column counts retired focus
handlers absent from the initial snapshot. Closing all four tables
left zero live or retired focus handlers on each page.

| Target size | Updates at 100 | Updates at 200 | New retired handlers at 200 |
| --- | ---: | ---: | ---: |
| 380 × 720 | 6 | 6 | 0 |
| 380 × 500 | 6 | 6 | 0 |
| 892 × 500 | 3 | 3 | 0 |
| 1,192 × 720 | 3 | 3 | 0 |

We repeated the 500-cycle width test on this renderer. At cycle 500,
two collections took the heap from 20.248 to 15.747 MiB. The two
original retired handlers remained, with no new ones. React update
objects stayed at six from cycle 100 through the 32-second rest.
Over cycles 100–500, the JavaScript object count grew by two. The
collected heap grew by 1,688,296 bytes, slightly more than the original
1,579,112. Snapshot code grew by 1,558,096 bytes. With just-in-time
compilation disabled, the collected heap grew by 1,176 bytes over the
same interval, down from 365,184. A separate density change still left
two additional handlers until unmount. These measurements cover resize
retention in Chrome. The WorkBuddy idle run below used an earlier build.

## Idle Studio windows in WorkBuddy

After the [paused table fix](#studio-tables-in-paused-previews), a
background conversation table still gained 7.297 MiB in 110 minutes.
Every 30-second sample after minute ten was higher than the last.
We kept that WorkBuddy 5.13.2 renderer running and used its own inspector
before reloading any pages. By the time we attached, another three hours
and 45 minutes had added only about 1.3 MiB.

### What survived collection

Two forced collections took the displayed JavaScript heap from 47.5 to
38.1 MB and from 38.1 to 36.6 MB. In the two heap snapshots about four
minutes apart, node count fell from 414,929 to 414,301. Both contained
one grid, 485 nodes flagged as detached, 1,998 native event listeners
and no live storage or message events. The summed snapshot sizes grew by 144,593
bytes including 118,336 bytes of code. The inspector readings, snapshot
sizes and macOS process footprints measure different things.

Two effects were visible in the original renderer.

- **Background traffic.** A 35-second trace recorded 29 events reaching
  each of three storage listeners, 1.2 seconds apart. A primary window
  with no companion was repeatedly renewing a lease. Changing only the
  foreground sender reduced that to one event per listener in 40 seconds
  on the unchanged receiver. The latter trace still recorded 97 timer
  callbacks while the table received no animation frames.
- **Retained table objects.** The grid's cleanup list still referenced
  destroyed focus handlers. Their count grew from 64 to 78 between the
  two inspections. Returning to the table made its session poll active.
  In Chrome an untouched visible table went from three such handlers
  to 34 in about a minute and a half. Hiding it stopped this growth.
  Each unchanged session list had invalidated the collaboration context
  and column definitions, replacing rows every three seconds.

### Changes and controls

The [coordinator](../../web/window-coordinator.ts) now lets a solitary
primary's initial lease expire. Joining peers still find each other by
storage or broadcast. A companion keeps renewing while the primary reloads.
[Visible timers](../../web/visible-interval.ts) stop when the page hides.
The [session list](../../web/external-conversations.tsx) keeps the last
displayed result when only the observation time changes. A failed read kept
the last title visible. The retry cleared the warning even when the
session details stayed the same. Removing the incidental render
also exposed a missing Markdown source pin. The [editor](../../web/entries/documents.tsx)
now reapplies marks when its extensions load.

We isolated the two paths in disposable Chrome projects using the same
110-row, four-column data. The background control used an ordinary Studio
workspace that received both storage and broadcast traffic. The original
conversation table received the storage events only. We held paint in
three tabs and shortened the foreground heartbeat interval to 6 ms.
We counted delivered events and compared heap use before and after
garbage collection (GC) to the initial collected heap in each run.

| Six-second run | Storage | Broadcast | Before GC | After GC |
| --- | ---: | ---: | ---: | ---: |
| Both paths | 996 | 996 | +0.766 MiB | +0.012 MiB |
| Broadcast only | 0 | 995 | +0.612 MiB | +0.004 MiB |
| Storage only | 997 | 0 | +0.181 MiB | +0.011 MiB |
| Neither | 0 | 0 | +0.028 MiB | +0.003 MiB |
| Fixed build | 0 | 0 | +0.028 MiB | +0.002 MiB |

For the visible control we called the session reader 60 times, allowing
three frames each time. With just the lease and timer fixes, Chrome
removed 1,740 row nodes, retained 62 destroyed focus handlers instead of
the initial two and used 1.696 MiB more heap after collection. With the
session fix it removed zero rows, retained the same two handlers and
used 0.029 MiB more. The [table check](../../test/table-background.test.mjs)
also changed a title, edited notes and resumed painting.
The [window check](../../test/multi-window-studio.test.mjs) waited past
lease expiry, opened a companion and verified renewal and return. Separate
storage-only and broadcast-only runs recovered from abrupt closure.

### Two hours with four previews

On December 25 we refreshed the four WorkBuddy previews in place with
renderer build `f3c71f47`. The foreground showed Plots. The three
background previews showed a workspace table, a conversation table with
the Agent panel and a table beside Plots.
We restored the manual preview to its intended workspace after finding
a second copy of the conversation project. The earlier manual preview's
project throughout the baseline run is uncertain. The target conversation
renderer was identified directly.

Each two-hour run recorded 241 macOS physical footprint samples at
30-second intervals, including compressed memory. The WorkBuddy and
Rho processes and the four renderers had the same start times in both runs.
We left the windows untouched during the timed replay and forced no
collections there. Earlier partial runs are excluded. Inspection and
reloads changed starting footprints, so the comparison uses changes
from minute 10 to minute 120 within each run.

| Process group | Earlier build `d5b0cda3` | Fixed build |
| --- | ---: | ---: |
| Conversation table | +7.297 MiB | +0.797 MiB |
| Three background previews | +16.547 MiB | +2.078 MiB |
| All four previews | +16.266 MiB | +1.984 MiB |

The conversation table rose in 47 of 220 intervals, down from 220.
Its footprint went from 183.158 to 183.955 MiB after warm-up, a drift
of 0.435 MiB per hour. The WorkBuddy process tree fell by 10.873 MiB
and the Rho service fell by 3.000 MiB over the same interval.

In a separate one-hour Chrome replay at normal speed, the heap after
collection every 15 minutes was 12.2275, 12.2277, 12.2277 and 12.2281 MiB.
The snapshots at minutes 30 and 60 differed by 536 bytes, all in code.
DOM and listener counts stayed fixed. Adding 480 observation stream
keepalives in a separate control grew the heap by about 0.51 MiB and left
0.002 to 0.011 MiB more afterwards. This supports a recoverable component
in the residual drift. It cannot apportion all native memory.

Repeated interaction has different costs. In Chrome, 100 rapid width
changes from 892 to 380 pixels and back left 67 additional destroyed
focus handlers until the table unmounted. In 100 rapid hide and show cycles, UI
updates accumulated until a density change drained most of the queue.
Unmounting cleared the rest. The [resize replay](#resizing-a-studio-table) follows the width changes separately.

## Studio tables in paused previews

On December 25, three long-running WorkBuddy renderers had a combined
macOS memory footprint of about 32 GiB, including compressed or swapped
pages. Two launch times matched local Studio previews. We closed the
application before testing on disposable projects. There was no heap
snapshot of those processes, so the share attributable to Rho is unknown.

Two Studio projects reproduced the growth in Chrome. One preview stopped
receiving animation frames while its peer kept renewing a window lease
every 1.2 seconds. The [name listener](../../web/canvas.ts) treated every
storage write as a rename. Each render passed fresh options to AG Grid.
The grid replaced rows and retained per-row work until its next frame.
Over 12 seconds the pending count rose from 87 to 1,044. Resuming paint
drained the queue.

Rho now listens for this project's name keys and storage clears. The
[window coordinator](../../web/window-coordinator.ts) renews leases without
notifying the layout when only the timestamp changed. Tables reuse grid
options and note callbacks. These changes stopped the heartbeat case,
but a preview that still reported itself visible queued 145 tasks in 12
seconds without a peer. Twelve column notes also queued 377 tasks.
The [Tables component](https://github.com/YuLab-SMU/Rho-plugins/blob/dcb6574fbaac5ae55d5962492c301c16d5f3583c/plugins/tables/src/ui-grid.tsx)
now keeps one pending callback per paint operation, applies the latest
committed state on the next frame and cancels the callback on unmount.
Both replays then had zero pending grid tasks.

For the accelerated comparison we loaded the same keyed 110-row, six-column
CSV in an embedded Studio page. We hid its frame, set the page visibility
to hidden and issued 600 lease writes from another project at 25 ms
intervals. Every 120 writes a test-only weak reference exposed the grid's
pending tasks. Chrome reported JavaScript heap use after forced garbage
collection. These measurements cover the test page, separate from process
memory and swap.

| Build | Pending grid tasks after 600 writes | Heap at pause | Heap after 600 writes |
| --- | ---: | ---: | ---: |
| Before | 52,461 | 15.10 MiB | 34.33 MiB |
| With the selected fix | 0 | 14.39 MiB | 14.78 MiB |

In a longer replay the queue stayed empty and the heap moved from 14.79
to 14.82 MiB between writes 600 and 2,400. A separate run with 16 notes
kept two browser callbacks pending until leaving Studio cancelled both.
The [browser regression](../../test/table-background.test.mjs) holds
frames through peer writes, renames and four real notes. The earlier
build removed 725 row nodes during the peer updates. The fixed build
kept its rows and showed all four notes on return.

The linked table showed the last of 49 selection changes on return and
sent a new selection back in the full table. In the resource table, a
failed filter request showed an error and also the misleading empty
result text on both builds. Editing the filter returned 28 rows and
clearing it restored 110. The conflicting message remains open. These
short Chrome runs do not measure day-long WorkBuddy memory use.

## Idle WAL checkpoints, daily backups and shell modules

On December 24 we closed the remaining items from the
[foundation upgrade review](https://github.com/YuLab-SMU/Rho/pull/121).
An open [record store](../../src/storage/store.ts) now runs a passive
idle checkpoint after writes pause (`idleCheckpointMs`, default 15 s)
and checks daily UTC date rollover (`backupCheckMs`, default 1 h) to
write verified `VACUUM INTO` backups and trim copies beyond `backupDays`
(7) without restarting the service. Passive folding preserves the live
WAL and `.open` crash-reopen invariant, retries when a reader pins an
older snapshot and clears the delay warning once the reader releases it.
Physical disk-controller power loss and live file-by-file cloud
synchronization over an active database remain outside software safety
guarantees.

We also separated [web/main.tsx](../../web/main.tsx) (1,781 to 981 lines)
by state owner into eight sibling shell modules (`shell-collab.ts`,
`shell-capture.tsx`, `shell-project-remove.tsx`, `shell-commands.ts`,
`shell-chrome.tsx`, `shell-studio-bars.tsx`, `shell-workspace-actions.ts`
and `shell-observation.ts`) without changing DOM roles or test assertions.
`npm run build`, `check:contracts` and `check:pack` passed (`entry`
433.8 KiB, `initial` 707.2 KiB, `gzip` 236.2 KiB). Focused storage,
browser, contract, grant and capture checks passed 131 tests with zero
failures, including the new idle-checkpoint and multi-day backup cases in
[record-store.test.mjs](../../test/record-store.test.mjs). `check:costs`
measured 39 requests / 423,016 bytes for 60 reads (zero request-thread
syncs), 10 ms longest document reads during a 2,184 ms cold graph, 6 ms
maximum table gap, 70,272 and 200,521 browser bytes (482,112 and 527,176
WAL bytes) for short and long conversations, and 34,627 to 44,231 mean
WAL bytes per cell across 490 Python cells; `storage-costs.mjs` measured
574,336 and 576,432 WAL bytes for the short and long conversations and
39,397 to 45,599 WAL bytes per cell across 10 blocks. A headless Chrome
check on a disposable copy verified Overview, the command palette,
Connection & access, Studio, `Settings & tools`, mobile `390 × 844`
drawer navigation and project remove/undo with zero page, console or
HTTP errors and zero horizontal overflow.

## Running the screen check from source

On December 23 the shell returned 126 for `rho-screen-check --help`.
The development link pointed at the expected script, but Git stored it
as 100644. Running the script through Node and installing the npm package
had both hidden the missing execute permission. The [development
test](../../test/dev.test.mjs) creates a link to the declared package
entry and runs it from another directory. It reproduced `EACCES` and
passed with mode 100755. The original link then opened the project list
in Chrome at 1440 × 900 and 390 × 844. Both reports showed no page,
console or HTTP errors and no horizontal overflow.

The [Core source](../../scripts/ci/core-source.json) still selects
the checked offline 0.5.35 archive and Core `19b7ed7`. We prepared
the 0.5.37 packages locally and installed a private test application
for each platform from an empty cache. Only macOS arm64 ran natively
on this machine. The other three checks verified npm selection and
binary digests.

### Checking the 0.5.37 packages

The [source checks](https://github.com/YuLab-SMU/Rho/actions/runs/51403017821)
passed on the same commit after retries. A hosted Mac was unavailable
on the first attempt. On macOS 26 arm64, [all 13 figure checks](https://github.com/YuLab-SMU/Rho/actions/runs/51403017821/job/158838559220)
ran with Plugins `04a9a79`. Linux and Windows passed too. On Windows,
the artifact test process had exited with code 1 and a later Console test
process timed out after printing its results. Both passed on retry.
Locally, a private npm prefix kept the checkout's launcher checks separate
from the developer's links. The two suites passed 1,150 tests with 16 skips.

The [Core release](https://github.com/YuLab-SMU/Rho/actions/runs/51411331480)
used GitHub OIDC. All four npm archives matched the local files byte for
byte. We verified the signatures and provenance against that workflow and
commit. Once Linux arm64 appeared on npm, each of the four platform targets
installed only its matching Core from an empty cache. These checks used a
private application manifest before we selected version 0.5.37 for Rho.

### Keeping an image and its description together

One macOS run recorded the digest of an empty file for a 34-byte PNG.
The file was complete when the test read it back. In the [focused
replay](../../test/file-describer.test.mjs) a write during model lookup
could pair an earlier image's dimensions with either an empty file or a
different image of the same length. The service now drops that sample
before charging a call, then reads the facts again on the next observation.
The replay sent the replacement once with its own dimensions. The first
run also returned a nonzero update check from a temporary installation.
The isolated check and the eight combined checks passed on retry.

## One record store per open project

On 2026-12-23 we opened disposable projects on macOS arm64 with Node
22.22.3. Without a record provider, the conversation owner still wrote
a conversation and its list as two JSON files. A standalone Notebook
writer could create a second index and history beside a migrated project.

The service now requires the project's record store for conversations,
requests, activity, events and the Notebook index. Recovery updates a
turn, its summary and notification in one commit. A lost binding stops
the write before any old files appear. [A disconnected writer](../../test/storage-service.test.mjs)
left the version, list and event cursor unchanged. After reconnection and
restart, an interrupted turn kept its text and changed to unknown once.
No Agent started. The [cache test](../../test/record-store.test.mjs) also
caught five bytes still counted after close. Close now resets both the
rows and the counter. The 8 MiB default, version checks and
[ordering for reads with side effects](#waiting-for-a-writer) remain.

[Kernel 0.5.34](https://github.com/YuLab-SMU/Rho-plugins/commit/e9c8c071856413344be27e90d44a941fd30585bd)
uses the host index throughout a project session. An independent file
owner still needs checksummed generations to detect a mixed backup or
finish an interrupted rename. It uses the shared file primitive only in
standalone mode. The project marker blocks that mode and a migration
directory blocks new standalone writes. Legacy readers remain available
for inventory, explicit export, rollback and offline artifact audit.
Output pages, checkpoints and ordinary project files stay on disk.
The live service has no switch back to JSON. This change keeps format 4.

The [storage measurement](../../scripts/ci/storage-costs.mjs) now seeds
history through a real legacy export. An identical answer added 575,384
WAL bytes after either 199,057 or 2,384,036 bytes of history. For 490
Python cells the first and last groups of 49 averaged 39,482 and 44,701
WAL bytes per cell. These are log bytes between checkpoints. The 0.5.32
reader opened a separate export and recovered both conversations, a
sealed output and the last cell.

| Browser check | Observed before packaging |
| --- | --- |
| 60 document reads | 41 requests, 422,322 bytes, zero request-thread file syncs |
| Same streamed answer after four and 48 turns | 70,140 and 205,232 bytes received |
| Reads while a cold graph took 2,247 ms | At most 9 ms in that project and 10 ms in another |
| First page of a 5,200,012-byte table | 6 ms maximum timer gap |

The [replay](../../scripts/ci/upgrade-replay.mjs) used installed or
unpacked npm versions 0.5.32 through 0.5.36 against the local source
candidate. Each retry kept the project, session, cell and command IDs.
Each output file changed once. A different input with the same ID was
rejected. [Upgrade and rollback](../../scripts/ci/upgrade-evidence.mjs)
from both 0.5.32 and 0.5.33 preserved R output identity, a draft, undo
and a checkpoint. The 0.5.33 guard refused the SQLite project.
An unchanged project rolled back in place. After edits, a separate
inline export opened in the older reader. Four forced exits recovered
as not run, unknown, done and done in dispatch order. Process exits
do not simulate a physical power cut or a live cloud synchronization race.

### Loading shared contracts in Chrome

The first local application run at `d781235e` had 23 browser or capture
failures and one protocol test failure. Opening Project notes from an
outdated result left the window blank. The lazy UI bundle evaluated
`process.platform` while importing shared schemas. Moving that check into
the [standalone write](https://github.com/YuLab-SMU/Rho-plugins/commit/04a9a7942ffb2dbf4fe1560a9fa0c1c246916986)
removed it from the browser bundle. A fresh module import without a Node
process global now exercises this boundary. The [same Chrome replay](../../test/answer-readability.test.mjs)
then displayed the stale note, its changed CSV rows and the narrow view.
The [protocol check](../../test/protocol.test.mjs) still looked for the
removed file wrapper. It now collects operation events from the record
saves, including artifact audit, and checks the observation event too.

## Observation after a second caller acts

On 2026-12-23 the [0.5.34 build](https://github.com/YuLab-SMU/Rho/actions/runs/51308653164)
passed all 14 selected jobs and the [release](https://github.com/YuLab-SMU/Rho/actions/runs/51319312789)
shipped the SQLite layout. The observation and storage checks used
subsequent application source with the same Core and Plugins. The media
check below changed the Plugins selection. We did not publish a new package.

### What Chrome showed

A second client could confirm a completed R run while Console still
showed it as active. Checking the CSV could also leave the view saying
that its bytes were unchecked. A separate timing test held the first
response to a new tab across the check. The tab kept waiting on that
old response after it had already received a newer notification.

The [Console test](../../test/managed-observation.test.mjs) starts real
R, waits for the active row, releases the script and observes the
original request from another client. The operation and its notification
now commit together. The browser shares pending reads only at the same
observation cursor. Both tabs showed the finished run and verified bytes
without a reload. The domain check stayed unchecked. An identical
observation caused no second notification. The [concurrent reads](../../test/reconcile.test.mjs)
also retained one identity and one terminal notification.

The [Chrome comparison](../../test/incremental-observation.test.mjs)
uses real calls for document edits, disk changes, table comparisons,
selections, annotations, contexts, previews, layouts, sources, notes,
skills, routing, bindings, feedback, Console, Kernel, conversation
delivery, capability selection and restore. An Agent selected marks
on an R plot. The person's [incremental response](../../test/figures.test.mjs)
included the selection. Injected events separately exercise every
consumer mapping and gap recovery. The Console check also observes
submission, file export and cancellation of another request.

The first suite exposed three incorrect assumptions. Chrome could pass
the full snapshot's cursor during comparison. We now sample a common
cursor, wait for the final turn after its text delta and fail on any
owner mismatch at that cursor. Opening a new shared document correctly
advanced the cursor once. Reopening it unchanged did not. Recording
the internal intent to send a request had also emitted a second delivery
event. We kept the durable intent and restored one delivery event per
attempt. Configuring feedback now publishes the draft and configuration
together even if a client already observed the route.

### Waiting for a writer

Of 56 project reads under format 4, 46 observe committed data, seven
may reconcile native records and one lists resources. The catalog
lookup joins the project writer only when it can register artifacts.
The two remaining reads acknowledge a context or annotation. Those
receipts and notifications commit in one batch. Submission, cancellation,
observation and verification share an ordering key for the project.
Console commands have their own key. Restore drains admitted reads.

The [service check](../../test/storage-service.test.mjs) paused an edit
after staging it. The document, partial snapshot, runs, conversation
list, catalog, Console, notes, file overview, extension list, graph and
action list returned before the edit was released. The visible draft
remained at version 1. Reading request names now selects only IDs.

### Cost on the development Mac

The [cost script](../../scripts/ci/foundation-costs.mjs) ran with Chrome,
Node 22.22.3 and temporary projects on macOS arm64. The same scripted
1,800-character answer followed either four or 48 prior turns.

| Episode | Observation |
| --- | --- |
| 60 Agent reads | 41 browser requests, 420,786 bytes and zero request-thread file syncs |
| Short and long conversations | 70,272 and 200,527 bytes received, 482,112 and 527,176 WAL bytes |
| 490 Python cells | 20,930,976 WAL bytes, averaging 34,478 for the first 49 and 44,894 for the last 49 |
| Cold graph, 2,146 ms to finish | Longest document reads of 11 ms in that project and 10 ms in another |
| First page of a 5,200,012-byte CSV | 6 ms maximum timer gap |

WAL growth excludes checkpoint writes and daily backups. Timing varies
with host load. The screenshots showed a rejected read and recovery,
visible final text in the conversation and the latest answer on Overview.

### Storage on other hosts

We ran a disposable arm64 Linux guest with Debian kernel 6.1, Node
22.24.0, SQLite 3.54.1 and a 128 MiB ext4 disk. The only network
interface in use was loopback.

- We stopped the VM without guest shutdown after acknowledgements 20,
  40 and 60. Each boot checked the text, receipt and event for every
  committed change. Filling the disk then produced the space limit.
  After freeing space and reopening, all 60 sets remained. The refused
  change left no row, receipt or event. This covers guest power loss.
  It cannot establish what a physical controller does on power loss.
- Samba served a writable SMB 3.0 mount. Preflight refused a new folder
  and a legacy project there before creating a lease. The old event file
  and both folder inventories were unchanged.
- Two Syncthing 1.19.2 processes transferred a stopped project's checked
  backup. Both roots triggered the sync warning. We compared all 16
  entries and every file's bytes, ran `rho storage check` and reopened
  a separate local copy with the unsaved Unicode draft intact. A repeat
  timed out during the peers' handshake. Staggering their startup and
  waiting for file equality passed. Copying a live database and its log
  independently remains unsafe.
- The [Windows test](../../test/storage-production.test.mjs) uses a
  separate PowerShell process to deny file sharing, then releases the
  handle and checks the original database, marker and draft. It passed
  in the [Windows job](https://github.com/YuLab-SMU/Rho/actions/runs/51329942797/job/158574354848).

The [upgrade replay](../../scripts/ci/upgrade-replay.mjs) and
[evidence check](../../scripts/ci/upgrade-evidence.mjs) used installed
0.5.32 and 0.5.33 writers. The first 0.5.32 replay exposed a missing
historical artifact binding. The audit repaired that binding once.
Pass the installed 0.5.33 folder as the third argument to the evidence
check for a 0.5.32 source. Only 0.5.33 tests refusal of the new format.
The original writer reads the legacy export. We checked rollback before
new changes, stale evidence, draft undo, checkpoint recovery and one
execution of each retained cell.

### Switching media

The [Linux job](https://github.com/YuLab-SMU/Rho/actions/runs/51329942797/job/158574354829)
on `8f142360` failed the zero-error check when navigating from a PNG to
a PDF. A local trace showed a second PNG request when the previous tab
briefly reopened. Chrome was still loading the detached image when the
component revoked its URL. The earlier fix only retired the DOM element.

The [browser regression](../../test/answer-readability.test.mjs) returns
to Overview as soon as the figure appears. Chrome on macOS and Chromium
on Linux both caught early release. Plugins `042fa14` waits for pending
image decoding to finish or fail. Both runs then released the URL,
downloaded the original PDF bytes and reported no console errors.
The component tests also checked cancellation, an unused URL and an
already loaded image.

### Saving a split

The [Linux job](https://github.com/YuLab-SMU/Rho/actions/runs/51333270278/job/158585763715)
passed the media switch and the [Windows job](https://github.com/YuLab-SMU/Rho/actions/runs/51333270278/job/158585763739)
passed the platform tests. On the same source, a local suite exposed
two other timing problems.

- The [Studio check](../../test/studio-follow.test.mjs) saw two panes
  after saving a split and three after returning to it. The controls
  reflected the new layout one render before the panes did. The
  conversation now renders both from the same merged layout. The test
  checks the first render and both selected files after replay.
- On a 390-pixel screen, refusing an Agent request inserted an activity
  bar above Servers. Holding the pointer down across this update moved
  the tab from y=97 to y=139 and the click missed. The [session
  test](../../test/session-resources.test.mjs) now checks the refusal
  before clicking and verifies which tab and server opened. The bar
  still takes space when it appears.

Both paths passed three times in succession on local Chrome.

## SQLite projects in 0.5.34

The [0.5.33 CI run](https://github.com/YuLab-SMU/Rho/actions/runs/51290183518)
passed all 14 selected jobs. The [npm release](https://github.com/YuLab-SMU/Rho/actions/runs/51293095036)
shipped its reader guard on 2026-12-23. We installed that tarball and
checked the cutover using temporary projects on macOS arm64, Node 22.22.3
and SQLite 3.51.3. The application selects Plugins `03ff2e8c` and Core
`19b7ed71`. The earlier rehearsals below describe the pre-cutover releases.

New projects and the first open of an older project now use format 4.
The [storage commands](../../README.md#upgrading-an-existing-notebook)
share the [migration code](../../src/storage/migration.ts) with the service.
An offline plan leaves the project alone. The writer lease protects import,
readback, source comparison and retention of the originals. A project marker
binds the inventory to a database identity. An unrelated database with the
same schema failed to open. Missing files, damaged imports and interrupted
rollback also stopped open. A forced exit after moving the sources resumed
without a second import. The [production checks](../../test/storage-production.test.mjs)
reopened a Unicode draft from both the backup and an exported legacy copy.

The [installed replay](../../scripts/ci/upgrade-evidence.mjs) compared the
restored originals before any new writes. Version 0.5.33 refused to open the
upgraded folder or read its graph. After changes, a legacy export restored at
the original path kept draft undo, the checkpoint, old and new cells, verified
CSV and the original stale binding. Interruptions before dispatch, at intent,
before result and after reply gave `not-run`, `unknown`, `done` and `done`.
A missing acknowledgement never authorized a new execution.

### Write measurements

The [browser workload](../../scripts/ci/foundation-costs.mjs) sends the
same scripted 1,800 characters over 40 steps. It checks visible progress
and the final answer. Pages of 1 KiB reduced the cost of small independent
index updates compared with the 2 and 4 KiB trials. We measured WAL growth
between explicit checkpoints. Each sample fits within the current
8,192-page automatic checkpoint interval. Browser bytes include decoded events and responses.

| Existing conversation | Bytes received by Chrome | WAL bytes |
| --- | ---: | ---: |
| 199,329 bytes | 70,266 | 482,112 |
| 2,387,035 bytes | 206,498 | 527,176 |

For 490 live Python cells, WAL growth was 20,881,720 bytes in
total. The first and last groups of 49 averaged 34,670
and 44,765 bytes per cell. Sixty Agent document reads
made 41 browser requests and transferred 419,096
bytes. We saw zero file sync calls on the request thread. Only read activity
uses relaxed synchronization and a power failure can lose recent observations.
The longest reads during a cold graph build were 9 ms
in that project and 11 ms in another. Timings depend on
load. A concurrent packaging run previously gave 51 and 50 ms.

A separate [legacy import workload](../../scripts/ci/storage-costs.mjs)
included a sealed 8 KiB output. We sampled the macOS service process with
`proc_pid_rusage` through checkpoint, excluding interpreter processes.
The same answer after 199,057 and 2,384,036 bytes of history wrote 1,867,776
and 1,675,264 bytes respectively. The first and last groups averaged 95,462
and 112,515 bytes per cell. The npm 0.5.32 reader recovered both conversations,
the document, the sealed output and cell 490 from the export. These figures
cover steady work. Initial import and a daily backup can scale with the
database. Earlier JSON measurements counted application writes and cannot
give an exact physical savings ratio.

### Default checkpoints and Windows operation reads

The [first candidate](https://github.com/YuLab-SMU/Rho/actions/runs/51305686619)
passed six offline installations. Its Windows suite found that a budget
test still read the old operations directory. A Unix directory error had
made that check pass without looking at any operations. The
[updated test](../../test/run-evidence.test.mjs) first requires both
matching operations from the service's record source, then applies each
zero budget. All 20 local tests in that file passed.

With the default Notebook batching, one 8 KiB output stays inline on macOS.
We checked the inline bytes and the last cell after every 49 small Python
cells. With 256-page checkpoints the process wrote 76,947,456 bytes over
490 cells. A separate sweep at 1,024, 2,048 and 8,192 pages gave 56.0,
51.0 and 47.6 MB. The latter run had the lowest total and kept the journal
below the 16 MiB checkpoint trigger. The default is now 8,192 pages.
Resetting a WAL also releases spare capacity so its old length cannot
repeatedly trigger checkpoints after read activity. A
[reopen check](../../test/record-store.test.mjs) recovered both a large
record and a receipt after reuse.

Repeating the full workload with that default gave 48,406,528 process
bytes including the final checkpoint. The first and last groups averaged
86,183 and 116,025 bytes per cell. The 0.5.32 reader recovered the inline
output and cell 490. The CI workloads use the production checkpoint
settings and also exercise early output sealing.

An online project needs a local volume. The service warns about recognized
sync folders and npm readers older than 0.5.33 on PATH. Leave sync paused
and keep the project, service state and external sources together in backups.
A stopped copy is required for export. The default seven daily database copies
do not include ordinary files. Real power interruption, external Windows
locks, network mounts and live sync clients remain outside these tests.

## Earlier file storage measurements

On 2026-12-22 we repeated the same work in disposable projects on macOS
arm64, Node 22.22.3. Rho started from the merged 0.5.33 candidate
`d9e61d36` with Plugins `5469ace4` and Core `19b7ed71`. The cost checks use
an unavailable Core and Rscript so observation cannot start managed work.
The Notebook check uses a real Python runner. These are source checks.

## Two restart failures

- A named session with 64 methods returned with 112 after restart. The
  service had inferred a default grant from its size and two method names.
  It now records explicit choices, matches the complete known profiles
  for older unmarked grants and checks the principal against its connection
  file. Unrecognized grants keep their scope. A grant already expanded by
  a prior version cannot be reconstructed from the expanded list alone.
  The [grant tests](../../test/agent-grants.test.mjs) compare the full
  default Agent, local browser and paired browser lists (112, 146 and 69).
- When a file replaced the `.rho/rho` directory, the service registered
  the project and direct Graph reads could report empty history. The service
  now checks before locking or recovering the project. Graph read and digest
  report the upgrade requirement. Both session hooks exit successfully with
  a warning, without echoing the file. The [format tests](../../test/project-format.test.mjs)
  compare paths, contents and modification times and cover reopening after
  the directory is restored. No storage conversion ran.

## Sixty reads with Overview open

A project-scoped Agent read the same document every 200 ms. Chrome showed
Overview and Connection & access on a copy of tracked application files.
We matched the time of the last visible call to a fresh full snapshot.

| Browser observation | Before | First complete replay |
| --- | ---: | ---: |
| API requests | 621 | 44 |
| Decoded bytes | 41,330,969 | 659,900 |
| Snapshot requests | 60 | 13 |
| Graph reads | 120 | 4 |
| Kernel reads | 132 | 0 |
| Folder requests | 62 | 2 |

The first change alone left 120 requests, including two rounds of 31
folder reads. The browser now requests a bounded file overview in one
response. Each directory goes through the same permission and containment
checks, yielding to other work between folders. The walk still stops at
48 folders, five levels or 4,000 files and reports partial results.
Ordinary `project.entries` still lists a single directory.

`observation.snapshot` still returns a complete response by default.
The browser can send `knownCatalogDigest` to reuse its caller-visible
catalog. Only the native probe timestamp is excluded. With `activityAfter`,
the service can return activity and Agent summaries alone if **every**
retained event since that cursor is a document read. During a burst the
browser checks once per second, with slower checks of files, Graph,
Skills, external work and the Host. An intervening edit or missing history
requires workspace facts again. Reconnection and stream gaps start with a
full request. Resource versions remain independent.

A separate native file creation during the burst produced a file-change
event and 57 requests. The mixed replay checks that the new file appears.
A refused read with no target used to display the preceding file. The
connection panel now matches the specific call and still shows the earlier
success in history. The next valid read restored the live status.

## Costs still visible

The scripted Agent replied with forty 45-byte segments over about 12 seconds.
We seeded prior turns, restarted the disposable service and verified the
loaded history length before measuring. We discarded an initial attempt
that reused a shorter conversation in memory.

| First complete replay | Browser bytes | FileHandle bytes | Sync calls |
| --- | ---: | ---: | ---: |
| 60 document reads | 659,900 | 1,048,467 | 240 |
| 4 prior turns, about 199 KB | 30,421,456 | 8,898,453 | 254 |
| 48 prior turns, about 2.39 MB | 311,473,777 | 102,968,721 | 256 |
| 490 Python cells after warmup | — | 380,728,134 | 2,940 |

The 1,800-byte answer still caused 104 conversation reads with the longer
history. The first 50 cells averaged 94,241 written bytes each and the
last 90 averaged 1,397,972. A cold Graph read took 1,974 ms. A document
read waited up to 1,960 ms in that project and 82 ms elsewhere. Timings
are observations. Incremental conversation delivery, history persistence,
Graph contention and the SQLite transition remain open.

## Repeating the checks

After building the selected owners, run `npm run check:costs` and
`npm run verify`. The [workloads and ceilings](../../scripts/ci/foundation-costs.mjs)
cover browser API requests, decoded response bytes including event data,
and successful Node FileHandle writes and syncs under the temporary project.
Native database writes, child processes and physical disk traffic fall outside
that counter. The [negative checks](../../test/foundation-costs.test.mjs)
inject a duplicate request at the limit and exercise missing measurements,
shared imports, cycles and dynamic imports.

Both pack checks now follow static imports from Home. The local build
measured 411.7 KiB for the entry, 689.8 KiB for all initial scripts and
228.7 KiB after separate gzip compression. The ceilings are 450, 750 and
250 KiB. Exceeding a ceiling fails the check. Linux CI uploads the cost
report and per-commit test counts, keeping the selected plugin subset
distinct from the two full local suites.

[Current status](../STATUS.md)

## Incremental observation and SQLite

On 2026-12-23 we replayed the same disposable projects in Chrome on macOS
arm64 with Node 22.22.3. The first incremental build still received over
102 MB. Breaking down the payload showed 98 MB from Graph alone. The
Overview timeline needed the order of previous turns on each change.
It now sends the digests it already has and receives only unmatched turns.
A repeated clear of an already empty retry indicator no longer invalidates
the conversation.

Three consecutive runs measured all decoded API data on the page during
each episode, including the open event stream. Initial page loading precedes
the measurement. The browser had to display part 9 while the reply was still
running, part 39 on completion and the latest answer on Overview.

| Workload | Requests | Bytes received |
| --- | ---: | ---: |
| 60 document reads | 41 | 384,030 |
| 4 prior turns | 48–56 | 70,254–74,917 |
| 48 prior turns | 54–56 | 86,840–91,646 |

The budget for each reply is now 1,000,000 bytes. A stream delta carries
the step index and UTF-16 offset. Only a subscribed local browser with
conversation access receives it. A missing prefix asks for that turn.
Durable notifications retain their cursor. A missing interval or reconnect
reloads all facts. Chrome checked a second caller's document edit, injected
each declared invalidation and compared merged state with a fresh snapshot.
The event matrix exercises the consumer. Separate tests exercise the writers.

Node's SQLite reader passed the focused Graph and native-session checks on
22.22.3, 24.15.0 and 26.5.0. The linked library determines whether trigram
search is available. Doctor reports the fallback. A browser regression caught
the Node loader running during chart initialization. The Agent owns its
loader and the application owns the cache loader. The chart note and browser
boundary tests passed after the correction.

The third run still counted 98.3 MB of conversation writes, 380.7 MB of
Notebook writes and 240 sync calls for the reads. The longest document read
during a cold Graph request took 2,318 ms. These figures are the baseline
for runtime and storage work. No project was migrated.

## Operation rules and project workers

The build checks 184 handlers against the protocol. The Agent, local browser
and paired browser default grants were compared with all three saved lists.
A separate change removed seven methods that always rejected Agents from
the explicit grant choices. Existing request identities still go through the
original receipt check. The typed service entry is retained for callers that
instrument dispatch, including the MCP tests.

Each opened project retains its plugin instances and services. Discovery
reads each caller's route and bindings again. Changing providers, installing
an extension, changing a runtime limit or restoring a workspace replaces the
affected instance. The first visibility test exposed a stale limit after a
configuration change. The corrected check and the other 25 focused tests passed.

The service keeps at most two compute workers by default. A project stays
on one worker so its parsed tables and graph are available on the next read.
The service accepts up to 32 waiting reads. Set `maxComputeWorkers` and
`maxComputeQueue` on the service to change those limits. A full queue
refuses the new read. A worker exit fails its active read without replay.
Restore invalidates observations in flight. The graph checks the project
lease before publishing a ledger change and checks its inputs again before
returning. The table reader verifies the requested resource version.

Three runs on disposable copies measured the first graph read while two
callers read documents every 10 ms. Both callers used the browser protocol.
The table check requested ten rows from a new 5,200,012-byte CSV and then
sorted it. A 5 ms timer sampled the main thread throughout both page reads.

| Run | Graph | Longest same-project read | Longest other-project read | Largest timer gap |
| --- | ---: | ---: | ---: | ---: |
| 1 | 1,892 ms | 9 ms | 9 ms | 6 ms |
| 2 | 1,914 ms | 9 ms | 9 ms | 6 ms |
| 3 | 1,948 ms | 9 ms | 9 ms | 6 ms |

These are local timings. The cost script records them alongside the byte and
request budgets. The previous Linux CI job failed a package observation and
two browser waits in the server panel. The same tests passed on this Mac.
The Linux cause is still open.

## Isolated record storage

The [previous CI run](https://github.com/YuLab-SMU/Rho/actions/runs/51269504998)
passed all eight jobs across Linux, Windows and macOS. We then exercised
the HTTP service on temporary projects on macOS arm64 with Plugins
`432558c5` and Core `19b7ed71`. The 0.5.33 service kept its file
layout. A stable npm release with the format guard must precede any switch
by at least one release. The offline package excludes the migration,
restore rehearsal and [test service](../../src/storage/rehearsal.ts).
No HTTP request or environment setting selects them.

After building, run `node scripts/ci/storage-preview.mjs create`. Supply
the returned directory to `plan`, `upgrade`, `check`, `rollback` or `export`
in the same script. Plan and upgrade accept a layout number from 1 to 4.
The [migration](../../src/storage/preview.ts) checks the directory identity,
project lease, local volume and source digests. It reads back each record
after reopening the database. An older writer, missing state directory
or interrupted rollback stops the service from opening conflicting records.

| Layout | Records added | Recovery check |
| --- | --- | --- |
| 1 | Activity and events | Reject competing activity written by an old client |
| 2 | Notebook index | Keep output pages as files and block older writers |
| 3 | Conversation headers and turns | Read a committed page while the last turn is still saving |
| 4 | Requests and [owner metadata](../../src/storage/schema.ts) | Reopen the original request with its evidence and receipt |

Each layout retained the same unsaved edit, completed conversation and
Python cell through restart and export. A workspace update could change
a file without advancing the database version. Rollback now also compares
the remaining files with the preserved originals. If either side changed,
export a new legacy copy to preserve current work.

### Service observations

The [service tests](../../test/storage-service.test.mjs) paused edits
before commit. An unrelated read returned the previous draft without
waiting. Aborting the write left the draft and event cursor unchanged.
A live conversation could report completion before its final write.
Pausing that write now leaves the HTTP response at the committed version.
Live text still arrives on the event stream. In Chrome, a 1,800-byte
scripted reply after 48 prior turns used 45 requests and 95,649 decoded
bytes including events. The view displayed part 9 during delivery and
part 39 on completion.

At this rehearsal, 40 observations could bypass the
project queue under layout 4. Restore drains active observations. Calls
that reconcile work, change files or acknowledge requests keep their
owner checks. For 36 operations the service staged related metadata
and events, verified versions and submitted one transaction. The [writer](../../src/storage/store.ts)
also checks cached row versions before reuse. Graph and table workers open
read-only connections. A proposed claims update goes through the service
writer and requires the version the worker observed.

A workspace archive restored the document buffer and a verified CSV.
Failure after staging files or preparing individual owners left metadata
unchanged. The restore journal preserves the next recovery action.
A stop after publishing the records recovered the same report. An
[execution replay](../../test/run-evidence.test.mjs) with R and Core
reopened the original request, catalog and graph evidence. The counter in
the project confirmed a single execution. The Console test likewise kept
one command through removal, reopening and concurrent retries.

### Runner evidence after exit

The [macOS job](https://github.com/YuLab-SMU/Rho/actions/runs/51279840743/job/158404629340)
reported a missing input observation in the nested Rscript test. Six
local runs passed. In a disposable copy a helper held the output handles
open for 480 ms. Core reported a successful exit while it still held the
request. The [evidence reader](../../src/run-evidence.ts) correctly left
the observation unknown. That reproduced the symptom. The original CI
log did not capture the stream state.

The test now observes the original request within its existing deadline
and requires terminal output and end of stream before checking the files.
Both delayed runs retained their input observations and the cold Graph
identified the changed file. The execution count stayed at two. The
[platform suite](../../scripts/ci/test-platform.mjs) now includes the
service restart, receipt, draft and restore checks on macOS and Windows.

### Costs and recovery limits

Run `node scripts/ci/storage-costs.mjs` with the installed 0.5.32 package
directory as an optional argument to check the legacy export. The
[workload](../../scripts/ci/storage-costs.mjs) sends HTTP requests and
measures WAL growth between explicit checkpoints. It excludes writes to
the main database at checkpoint, filesystem amplification and child I/O.
File replacement measurements elsewhere on this page count different work.

| Workload | WAL bytes |
| --- | ---: |
| 1,800-byte answer after 199,053 bytes of history | 1,194,832 |
| Same answer after 2,387,252 bytes | 1,174,232 |
| First 49 small Python cells, mean per cell | 78,617 |
| Remaining nine blocks of 49, range of means | 100,142–108,298 |
| Final block, mean per cell | 107,121 |

Sixty Agent document reads retained all 60 activities with zero main-thread
file syncs in the project. Only read activity uses relaxed synchronization.
A power cut can lose recent observations. The 0.5.33 file layout
performed four syncs per read. A separate 0.5.32 installation read both
complete conversations, an 8 KiB sealed output, cell 490 and the document
from a legacy export. The [upgrade replay](../../scripts/ci/upgrade-replay.mjs)
and [evidence replay](../../scripts/ci/upgrade-evidence.mjs) separately
exercise installed versions on ordinary projects.

The [writer checks](../../test/record-store.test.mjs) and
[migration checks](../../test/storage-preview.test.mjs) include five writer
exits, six migration interruptions, four rollback interruptions, competing
leases, lost WAL, corruption, a full database and receipt replay. Twelve
forced process exits recovered all 180 acknowledged transactions. An exit
immediately after an HTTP cell response preserved the checkpoint and the
original result without running the code again. Focused checks passed on
Node 22.22.3, 24.15.0 and 26.5.0.

[Limits](../../src/storage/policy.ts) bound pending jobs, record and
transaction sizes, database and cache bytes, history and daily backups.
A full queue refuses new writes. A pinned reader delayed a checkpoint and
the WAL cleared once the reader released it. A stopped reader checks for
a live journal before using immutable mode. Network or unknown volumes
block rehearsal before migration. Later [host checks](#storage-on-other-hosts)
exercised VM power loss, a real sync client and a network mount.

## Module ownership and installation

The [preceding CI run](https://github.com/YuLab-SMU/Rho/actions/runs/51263156378)
passed on Windows and macOS. Linux reported a missing blob while switching
media in Chrome. The view now releases the previous URL after retiring its
image. The same browser episode passed three times locally. The earlier
Linux package and panel failures did not recur in that run.

Kernel now separates session launch, reattachment, queued work, runner
output and remote places. Conversation history, delivery, preferences and
commands have separate modules. The shell owns navigation and window
state. Graph separates canvas, inspector, filters and search in the browser,
and collection, grouping and read projections in the service. A ksh burst
reached the read deadline in the full component suite. Sharing saves that
had yet to start serialization preserved the deadline and the next disk
acknowledgement. The component rerun passed 391 tests with 12 skips.

The single-file offline candidate installed with an empty cache. It
retains all four Core binaries and one installed copy of each selected
plugin. The first local candidate measured 23.72 MB. With four selected
binaries, add `--platform-candidates` to the `npm run pack:local --`
arguments to prepare a private
application and four private Core packages under `platforms/`. Run
`node scripts/ci/platform-install-check.mjs CANDIDATE_DIRECTORY` to
repeat the empty-cache tests against the local registry.

| npm target | Application plus selected Core, MB |
| --- | ---: |
| macOS arm64 | 17.74 |
| Linux arm64 | 17.82 |
| Linux x64 | 17.89 |
| Windows x64 | 17.34 |

The local registry saw exactly one Core download per installation. The
native macOS run also checked missing, damaged and mismatched packages.
The other targets exercised npm selection and digest checks on this Mac.
That rehearsal wrote proposed GitHub publisher bindings to
`platforms/candidates.json` and left the registry unchanged.

## Core packages from 0.5.35

The [0.5.35 candidate](https://github.com/YuLab-SMU/Rho/actions/runs/51342263049)
weighed 23,745,185 bytes. The [Core release workflow](../RELEASE.md#core-packages-by-platform)
uses the four binaries in that archive. Repackaging them on macOS yielded a
15,694,158-byte private application with four exact optional dependencies.
The local registry served one binary archive per empty-cache install.

| npm target | Core bytes | Total download in bytes |
| --- | ---: | ---: |
| macOS arm64 | 2,066,841 | 17,760,999 |
| Linux arm64 | 2,152,405 | 17,846,563 |
| Linux x64 | 2,218,521 | 17,912,679 |
| Windows x64 | 1,665,167 | 17,359,325 |

Each total counts the two tarballs. On this Mac, npm selected all four
targets in separate tests. Only macOS arm64 ran the native lookup and
rejected a missing package, a changed version and a damaged executable.
The upload check rejected a Linux arm64 archive renamed to x64 even
when its checksum file matched. The public application release still
requires all four embedded binaries for offline installation.

On December 23 the public registry served the exact 0.5.35 application
archive from CI. Its signature and provenance verified against `v0.5.35`.
A fresh installation with an empty cache passed startup, stop, recovery
and the ordinary R project. Replaying a 0.5.34 session retained cell and
command identities and wrote each file once. A 0.5.33 project exercised
migration, export and rollback. The installed Chrome test covered project
notes, table changes, the graph and file previews.

The [first Core publication](https://github.com/YuLab-SMU/Rho/actions/runs/51352104810)
used the four binaries in that same archive. All four registry signatures,
provenance records and tarball digests verified. With a symlinked temporary
directory, npm wrote lockfile keys relative to a different path than the
installer used. Resolving the directory before passing it to npm restored
the expected keys. Both local and public registry checks now assert the
selected URL and integrity. Public downloads matched the table above.

On December 23 at about 14:17 UTC, `npm trust list` confirmed all four
publishers for `YuLab-SMU/Rho`, `release.yml` and environment `npm`.
The first upload used the bootstrap credential. The [next trusted
publication](../RELEASE.md#core-packages-by-platform) must validate each
binding within two days. Check for expiration before using it.

## Core 0.5.36 on npm

All four bindings were used on December 23. The [Core publication](https://github.com/YuLab-SMU/Rho/actions/runs/51357686755)
ran with GitHub OIDC and no npm token. It reused the reviewed Core binaries
from 0.5.35. The new version identifies their npm packages. Each registry
signature and provenance record verified against `release.yml` on `main`
at `d9caec86`. The published tarballs matched the four CI artifacts.

Before releasing the application, we installed a private test application
with each of the four registry packages using separate empty caches on
macOS. Each install contained the expected Core alone. The local 0.5.36
application build then passed launcher, recovery and ordinary R project
acceptance with both the npm Core and the offline binaries. The release
check requires a native install report for each platform and fetches the
four binary packages again before publishing the application.
