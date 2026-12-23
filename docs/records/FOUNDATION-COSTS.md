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
