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

## Not run

The Desktop follow-up covers a single Mac and one large local project.
Windows rendering and remote disks were not measured.
The first full response still carries the retained turn details, about
103 MB in the generated browser case. Slower disks, larger histories or
concurrent reads may still exceed the unchanged request deadline.
