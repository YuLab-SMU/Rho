# Project access and the cost of observation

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

On 2026-12-23 we used temporary projects on macOS arm64 with Plugins
`2a3e7a42` and Core `19b7ed71`. The service still uses the file layout by
default. A stable npm release containing the future-format guard has to
precede any format switch by at least one release. The offline install
excludes the migration and restore rehearsal modules.

[The rehearsal](../../scripts/ci/storage-preview.mjs) creates its own
directory and verifies its identity before every operation. After building,
run `node scripts/ci/storage-preview.mjs create`. Use the returned directory
with `plan`, `upgrade`, `check`, `rollback` or `export`. Choose a final layout
from 1 through 4 for the plan and upgrade. Layout 1 holds events and
activity. Layout 2 adds the Notebook index and a barrier for older writers.
Layout 3 adds conversations. Layout 4 adds managed requests and the
[metadata inventory](../../src/storage/layout.ts). The migration keeps
originals and verifies each selected record after reopening. Once the store
has new commits, export to a fresh folder to retain those changes. The
old reader needs inline cell outputs. A first check with small outputs
missed this. We added a sealed 8 KiB output and verified it with 0.5.32.

[Writer checks](../../test/record-store.test.mjs) and
[migration checks](../../test/storage-preview.test.mjs) passed on Node
22.22.3, 24.15.0 and 26.5.0. These cover five writer exits, six migration
interruptions, four rollback interruptions, competing leases, missing WAL,
corruption, full database, version conflicts and receipt replay. A real
workspace archive restored the document buffer and a verified CSV. A stop
after the files left metadata unchanged. A stop after the database commit
recovered the same report with no second metadata swap.

With the activity adapter, 60 HTTP Agent document reads produced 60 events
and 60 activity entries. There were zero main-thread FileHandle syncs
within the project. Only read activity uses relaxed SQLite synchronization.
A power loss could lose recent observations. The default file layout still
performs four syncs per read.

The [write workload](../../scripts/ci/storage-costs.mjs) measured WAL
growth between explicit checkpoints. It excludes writes to the main
database at checkpoint, filesystem overhead and child processes. The file
replacement measurements above count different work.

| Workload | WAL bytes |
| --- | ---: |
| 1,800-byte answer after 199,057 bytes of history | 1,178,352 |
| Same answer after 2,384,036 bytes | 1,174,232 |
| First 49 small Python cells, mean per cell | 77,524 |
| Remaining nine blocks of 49, range of means | 99,469–106,784 |
| Final block, mean per cell | 106,112 |

A separate installation of 0.5.32 read both complete conversations, the
sealed output and cell 490 from a legacy export. The ordinary
[upgrade replay](../../scripts/ci/upgrade-replay.mjs) and
[evidence replay](../../scripts/ci/upgrade-evidence.mjs) preserved the
original requests, draft and undo, checkpoint and CSV identity.

The writer bounds pending jobs, transaction size, record size, database
size, cache and history. [Store limits](../../src/storage/policy.ts) also
set the WAL checkpoint threshold and daily backup retention. An overfull
queue rejects new jobs. A delayed checkpoint leaves the WAL in place.
The stopped reader checks for a live journal before using immutable mode.
Opening a rehearsal on a network or unknown volume fails before migration.

The HTTP exercise selects layout 1. The later layouts exercise the owners
and migration in isolation. Connecting every live metadata writer, removing
file transactions and releasing remaining reads from the project queue
depend on the format cutover. Process exits do not establish power-loss
behavior. Real sync clients, network mounts and third-party Windows locks
still need host tests.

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
The rehearsal writes proposed GitHub publisher bindings to
`platforms/candidates.json`. We made no changes to package names or
trust settings on npm. The release check requires the four embedded binaries.
