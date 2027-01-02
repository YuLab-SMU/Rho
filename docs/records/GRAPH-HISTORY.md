# Rebuilding a large work history

On 2027-01-01 the Agent panel still showed a conversation while the graph
reported `signal timed out`. The [browser client](../../src/browser.ts)
allows 30 seconds for a request. The panel reads an individual session.
The graph combines sessions, project files and evidence before it replies.

## Reproduction

The initial profile spent 24 seconds reading transcripts. Long JSONL
records repeatedly copied and scanned earlier chunks. Folding commands
scanned all edges for each run. Building the search index added another
12 seconds before the first view, even without a query.

For a controlled comparison, a disposable project used 1,389 files and
a fixed sample of 64 native transcripts totaling 1,043,338,635 bytes.
Both runs used the same clock, a separate empty cache and the same
discovered inputs. These macOS timings exclude discovery, HTTP transfer
and browser rendering. Each row reports a single observation.

| Operation | Before | After |
| --- | ---: | ---: |
| Build the graph from scratch | 43.067 s | 6.284 s |
| Read again with unchanged inputs | 144 ms | 48 ms |
| First Chinese search | 42 ms | 6.452 s |

The ordered checksums matched across 432 turns, 57,086 internal edges
with generated edge keys excluded, and 21,203 file touches. The search
returned the same first page with the same scores and 969 total hits.

## Changes and regression checks

- The [Agent reader](https://github.com/YuLab-SMU/Rho-plugins/blob/6a9ef712ba4479581aaa53787c86fcfa4c474778/plugins/agent/src/native-sessions.ts)
  now joins fragments once at the newline. The old reader copied
  140,423,951 bytes for a 4,194,421-byte test transcript. The regression
  covers split UTF-8, CRLF and a partial next prompt.
- [Folding](../../src/work-graph.ts) indexes incident edges in one pass.
  The [command test](../../test/work-graph.test.mjs) previously observed
  33,491 inspections of 182 edges.
- The [service](../../src/graph/service.ts) tracks the last complete line
  separately from the point where it resumes an unfinished prompt.
  An appended tool previously left the graph revision unchanged. The
  [tests](../../test/work-graph-v2/benchmarks.mjs) also check that a new
  prompt preserves the prior stopped turn.
- [Search](../../src/graph/hot-graph.ts) prebuilds the index up to
  `maxEagerSearchChars` (8,388,608 UTF-16 units by default). Above that
  threshold the first search indexes every document for that revision.
  Deferring all indexing missed the 250 ms limit in the 30,000-step
  test. Grouping Chinese terms at unequal widths changed prefix scores.
  The final tests cover both latency and score parity.

In Chrome a separate generated history of 64 sessions and 432 turns
rendered 192 nodes and 128 relationships. Searching for a result opened
its file details. Injecting a timeout on reload reproduced the error
screen. The next successful read restored all 192 nodes automatically.

## Desktop rendering

On 2027-01-02 both installed Mac apps still bundled services built before
the fix. A local build from `89024e38` restored the selected conversation,
but the graph stayed at zero nodes while the renderer used one CPU core.
A separate read of the same project returned 441 turns and 29,781 steps
in 4.26 seconds. A generated 64-session project had already passed on
that build. Its files were spread across far fewer paths.

The [history panel](../../web/use-graph-data.ts) looked for the first
work line that made each file. On a local replay, 1,721 paths and 61
lines required 81,835 calls to `lineFiles`. Each call scanned 19,295
file touches. The [new index](../../src/work-layers.ts) groups touches
once per snapshot. History still prefers the first maker in display
order, then the first line that touched the file, then one that cited it.
It tracks the latest edit separately.

The [regression](../../test/work-layers.test.mjs) counted 1,024 visits
to 32 touches before the fix and 32 after it. On the captured projection,
the ordered file lists matched across builds. All 1,721 paths kept their
line and most recent write. The history lookup table took 4 ms to build
after line indexing. That timing excludes network transfer and drawing.

The local Apple Silicon build from `df9a67ef` passed all 33 Desktop
checks. Opening the original project from its desktop shortcut showed
64 sessions and 3,046 writes in the timeline alongside the restored
conversation. File history opened with 741 entries and closed again.
The running service reported the same source commit and plugin
`6a9ef712`. The local build used an ad hoc signature and no update feed.

## Refreshing an active history

The first Desktop fix restored the graph. In the same project an update
could still take several seconds. A live request that returned just one
turn took 4.3 seconds while the transcript was changing. This observation
includes other traffic. It cannot isolate the cost of that turn.

On January 2, a local replay compared `4671e1c4` with `82511112`.
The starting snapshot held 442 turns, 29,880 steps and 1,391 files.
One harness seeded disposable SQLite rows, then added a native prompt
and command, alternating append and unchanged reads. Another fed the
same history and one new turn at a time to the browser's graph, layer
and topology builders in Node. The table shows individual elapsed times
in milliseconds. The rows use separate harnesses and exclude network
transfer, React rendering and painting.

| Operation | Previous | Updated |
| --- | ---: | ---: |
| Service, append one turn after warmup | 2,453 / 2,305 | 886 / 809 |
| Service, unchanged | 4 / 3 / 4 | 24 / 3 / 4 |
| Graph builders, initial snapshot | 1,421 | 1,032 |
| Graph builders, append one turn | 1,364 / 1,515 / 1,381 | 458 / 392 / 404 |

The checksums matched for service turns, files, node summaries and
touches. The second replay also checked ordered edges excluding generated
IDs, events, the node hierarchy and per-line exploration statistics.
Append CPU time fell from 2.95–3.00 to 1.06–1.21 seconds in the service
and from 1.56–1.68 to 0.51–0.73 seconds in the graph builders. One
unchanged read took 24 ms. The sample does not establish an improvement
for unchanged requests.

- The [native merge](../../src/graph/graph-inputs.ts) compares the
  current row bytes with the previous projection by digest. An edited
  row or a different subagent parent gets a fresh object. The worker
  computes the wire digest after applying visibility and attaching
  terminal actions. Parsing is shared across passes on immutable inputs.
- The [graph builder](../../src/work-graph.ts) reads disk timestamps once
  per snapshot. File exploration shares the history index. A 16-line
  check fell from 544 touch visits to 32. Disjoint work lines avoid
  reading the larger set of output paths.
- In a [Chrome test](../../test/graph-refresh.test.mjs), a slow poll, clock ticks,
  an equivalent project object and a metadata-only revision previously
  produced seven graph and layer builds including the initial one. The
  same sequence now builds once. Live timeline time still advances.
  A file change and a coalesced append each produce a new graph. Changing
  the project or reader clears the retained turn keys.

### Viewport and selection changes

With `82511112` installed, a live refresh took 1,174 ms even though the
response had no new turns. Only the viewport time, perspective, digest
and revision changed. In a separate replay with 443 fixed turns, moving
the viewport time forward twice took 813 and 787 ms. With `ed72e883` the
same reads took 7 and 6 ms. The service reuses the relationship graph
and search documents, then computes a fresh perspective and digest.
A [regression test](../../test/graph-continuity.test.mjs) checks that an
output leaves the unseen list, the earlier view stays intact and a cold
read produces the same result. Editing a message still rebuilds the graph.

An instrumented Chrome run displayed 3,000 writes across 60 sessions.
Each of three unrelated parent updates rendered all 3,000 event buttons
before the change and zero afterwards. Selecting one write rendered one
button instead of 3,000. Escape cleared the selection. Filtering by file
and clearing the filter changed the write count from 3,000 to 60 and
back. The initial render still ran twice as the layout measured its width.

### Installed Desktop check

The Apple Silicon build `0.5.56-local.ed72e883` embedded Rho `0.5.53`
from `ed72e883`, plugins `6a9ef712` and Core `f80083ab`. Its service
SHA-256 was `1fe5d5f64c319eaa40475652778dbd1602f38cc7ce9215bb0325372df7b28eb0`.
The ad hoc signature and installed service fingerprint verified. The
running service reported the expected application and plugin commits.
Local checks passed for 152 targeted tests, 19 contract tests, 33
Desktop tests and the package preflight. This was a local installation.

After opening the desktop shortcut, the previous conversation was visible
by 6.3 seconds. The graph was loading at 9.4 seconds and visible by 13.7
seconds. It showed 64 sessions and 3,063 writes. Filtering to the status
file showed 62 sessions and 99 writes. Clearing the filter restored the
original counts. File history opened with 745 files and closed again.
One later viewport-only refresh took 145 ms over the local service API.
Live samples include concurrent activity and differ from the fixed replay.

## Not run

The Desktop follow-up covers a single Mac and one large local project.
Windows rendering and remote disks were not measured.
The first full response still carries the retained turn details. A separate
read from the running service transferred 99.7 MB in 2.46 seconds before
any browser rendering. The generated browser case used about 103 MB.
Slower disks, larger histories or concurrent reads may still exceed the
unchanged request deadline. No public binary was published in this check.
