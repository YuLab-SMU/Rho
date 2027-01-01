# Long Agent turns

## First batch

On 2027-01-01 four scripted checks failed on Rho
`4f936ff23bfac0aafbaf41a574b06c051c0c4699` with Plugins
`8b2516b22c9e5a5486740224b51351951942e907`. A large update broke a prompt,
replay spent its budget, a full activity list lost later information and
a large observation prevented a later small plan from appearing.

[Agent framing](../../test/acp-conversations.test.mjs) now has an independent
application check. On macOS with Node 22.22.3 and ACP SDK 2.0.2, the adjacent
Plugins checkout at `18622a26f1939071bf7557f51291e31128628df4` passed 85
focused checks. Prompts finished after 33 MiB of thought records and 33 MiB of
diagnostics, 24 MiB of replay with 10 MiB of new records, and 33 MiB of replay.
A 5 MiB image and a 32 MiB diff retained their tool outcomes. A lost prompt
response left its outcome unknown. The fixture saw one prompt per request.

The [retention checks](../../test/conversation-retention.test.mjs) exercise
optional prompt limits and a 2,048 byte legacy turn. By default the activity,
latest answer and permission records get 192, 128 and 32 KiB respectively.
At capacity, details can be dropped, the answer keeps marked excerpts and
a permission that cannot fit its largest possible decision is declined before
display. Both start and send reserve space before delivery. The existing
8 MiB record and 200 message limits remain.

The first integration pass exposed a missing initial text delta in Chrome
and a limit report schema that could no longer describe the configuration.
After correction, 64 focused application checks passed, including Chrome
incremental observation. After 42 commands of 7,800 characters each the
scripted peer received the selected option and the stored answer held 70,000
characters. The local build used sibling workspace links. Browser asset digest
was `8b8b4ea84f5205f6f047c140ba5856c9fa5fcf5333ef6d3754149bebada4f4b3`.

### Not run

The first batch used scripted peers. Concurrent soak, cross-view folding,
provider interaction, long-term archival, desktop preview and installed
packages were outside this run.

## Second batch

A short 10,000 chunk test serialized 70,625,000 UTF-16 code units on the
first implementation. The same [test input](../../test/conversation-retention.test.mjs)
now serializes 494,015. The ledger measures new JSON values, accounts for
split surrogate pairs and rebuilds from actual rows at checkpoints. The
activity index contains only retained tools. A rolling tail limits repeated
work after clipping. A failed terminal write had hidden a confirmed outcome.
The live reader now labels the unsaved result until a checkpoint succeeds.
Restart still uses only committed facts.

Plugins `b0d9ca4a6c6454f1663447ef8c98384068c81212` passed 91 component
checks. On an Apple M4 Pro with Node 22.22.3 and SDK 2.0.2,
`node --expose-gc scripts/agent-pressure.mjs` ran four SDK readers with
256 KiB thought messages fed in 64 KiB pieces. Each row below combines four
readers. Memory values are MiB after collection except for peak RSS. The
cancellation column measures local release of a stalled writer. It cannot
establish that an external job stopped.

| MiB each | Seconds | Peak RSS | Idle RSS | Idle heap | p99 delay (ms) | Cancel (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 512 | 4.99 | 194.41 | 134.56 | 10.39 | 18.4 | 0.28 |
| 512 | 5.88 | 184.75 | 125.81 | 10.44 | 30.7 | 0.19 |
| 512 | 5.10 | 234.97 | 133.78 | 10.46 | 29.5 | 0.88 |
| 1024 | 10.73 | 186.12 | 119.83 | 10.47 | 26.7 | 0.51 |
| 1024 | 10.54 | 224.17 | 141.52 | 10.49 | 24.8 | 0.19 |
| 1024 | 12.34 | 205.50 | 125.36 | 10.51 | 39.3 | 0.20 |

All six runs finished with 2.04 MiB external memory, 0.27 MiB of array
buffers, no outstanding transport charges, timers or pending requests. The
first reader published 6 to 14 observation copies per run, measuring 1,245 to
2,920 serialized code units. A concurrent build overlapped the run. The
longest event loop delay was 227.5 ms. A further 16 rounds at 128 MiB per
reader ended with 10.87 to 10.92 MiB on the heap over the last six rounds.
Separate pressure checks held two permissions, refused 200 excess requests
by ID and delivered the original response.

All 69 application checks and 19 contract checks passed. The application
retained a 70,000 character reply after 1,000 tools and
delivered an option consisting of 256 double quotes. Failure injection
verified one reply after a failed selection write and concurrent retries.
The application build used the selected sibling source and emitted browser
digest `935c8fc50561c9b635be42db36bc30207bbb52100c6e9b93eedd1db511745326`.

### Not run in the second batch

The throughput measurement used in-memory streams. External provider
latency, desktop rendering and the installed package were outside this run.


### First CI follow-up

[The first CI run](https://github.com/YuLab-SMU/Rho/actions/runs/53125987234)
passed the Windows and macOS jobs. The Linux traffic check counted 271
requests on a short history and 176 on a long history. Each budget is 100.
A scripted CLI produced 40 adjacent, unnamed text blocks. Only the first
used the delta channel. The remaining blocks each forced a refresh.
The compatibility driver now appends these blocks until a tool or identity
boundary. A second local run of `npm run check:costs` measured 42 and 85
requests respectively. All 35 focused checks passed with the same Plugins
selection. The local browser digest for this correction was
`7b98ec881cd2df72fc4f1eb28f7dc142868657eb38a5f7a0825c094a2bd891f8`.

## Third batch

Four regressions failed on the previous application. Folding lost action
identity, an out-of-order read rewound a replacement, an older graph key
lost its target and an earlier progress message became the final answer.
[Stable sequence tests](../../test/work-graph.test.mjs) now distinguish
legacy activity positions from new sequences. A late tool result cannot
create another action. A separate 128 byte activity test found that marking
a missing field could cost more than retaining it. The writer checks the
net cost including the fold marker before removal.

The [browser episode](../../scripts/ci/long-turn.mjs) uses a disposable
project and a scripted ACP peer. Of 130 tool calls, 110 folded. A person
could see the choice without scrolling after the activity list closed.
The script reloaded before selecting it, copied the partial reply, checked
the downloaded Markdown, went offline and back online, then stopped the next
message. After a service restart, the Chinese panel showed the original
question, the omission and the retained ending. The first inspection found
an offscreen choice and a misleading label offering the whole reply.
The second showed the button in view and an offer to show the retained text.

The adjacent Plugins source was `36a9d3a35c8a1c455dcd2167532346921973d9b8`.
The browser digest was
`5e7ca2dab7d5d2f70909798061ef4551f1a19338f56c836574b8f708546a9c0f`.
The 91 component checks and 19 contract checks passed. The request check
measured 42 and 44 for short and long histories. During concurrent local
inference three application requests timed out after 144 to 160 seconds.
The isolated repeat passed all 129 application checks on the final code.
The browser script separately passed after the small-budget correction.

### Local adapter check

In a disposable project, Claude Code 2.1.346 through Claude Agent ACP
0.97.0 sent a text request and the client received the required phrase
and `end_turn`. An isolated Ollama instance used local deepseek-r1:8b
(model digest prefix `6995872bfe4c`). A loopback relay forwarded user text
without tool definitions or system reminders. This was a real model call.
Earlier probes hit a Qwen template failure, a cancellation without a
confirmed outcome, a relay selecting a reminder and a provider token limit.
Each probe used a fresh, read-free test prompt with no tools or real keys.

### Not run in the third batch

No production provider, live router job, installed application or desktop
package was tested. The consent and oversized output checks used fixtures.
