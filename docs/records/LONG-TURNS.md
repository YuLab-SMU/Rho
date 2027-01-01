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

## Fourth batch

The [second CI run](https://github.com/YuLab-SMU/Rho/actions/runs/53128346880)
and [third CI run](https://github.com/YuLab-SMU/Rho/actions/runs/53129935509)
passed on Linux, macOS and Windows. The fourth batch kept the admission
policy of 200 messages and 8 MiB per conversation.

### Result references and cell output

Five initial component checks failed. A private result store with 64
references or less than one reservation free now reports its owner's
releasable references before dispatch. A separate fault after execution
kept the observed reply without claiming a saved reference. Reading or
releasing an existing reference consumed no extra slot. Other connections
could not read it. The tests preserved the original invocation count.

In [Chrome with a local Python cell](../../scripts/ci/long-output.mjs),
Python 3.14.4 printed 300,012 bytes. The first 131,072 bytes and the last
131,072 bytes survived. The second range started at byte 168,940. The
Chinese Notebook showed a 37,868 byte gap and the actual final line
`DONE!`. With `keepOutput` enabled on a separate request, all 300,012
bytes survived restart. The quota test covered a full project reserve.

### Earlier requests and saved answers

Before the change, the [cold history check](../../test/acp-conversations.test.mjs)
read the whole history. The new test selects the second turn directly,
adds the 200th after restarting and retries the original start and second
message. No retry or 201st request reached the peer. The older row remained
unchanged. A stale index rebuilt in memory during a read. A separate test
filled the record close to 8 MiB. The original identity still resolved
after refusal of a new message.

An opt-in answer initially failed to survive the preview limit. The saved
copy now commits with the turn. A full reserve, a write fault and deletion
each left an accurate retrieval state. After restarting the service, the
[browser check](../../scripts/ci/long-turn.mjs) observed a failed offline
read, reopened the saved answer online and compared the clipboard with
every original character. The preview kept its gap throughout.

### Review and corrections

Two tests needed the selected Core executable. An offline build of Core
`f80083ab3ca15bab2c0f874f6fe51f49ccecd6f6` had SHA-256
`8b33cf72c9ca74834a5057302b96bc24c03612879816cedb50fc00f7d1c15b15`.
The isolated tests used `RHO_CORE_BINARY` and their own project state.
Two other failures exposed older records with missing per-turn request
identities and a legacy import with 230 turns. Read and recovery now allow
a bounded index rebuild up to 4,096 rows. Ambiguous retries cannot start
new work.

Additional checks covered escaped file metadata, rollback of a rejected
decision and an asynchronous file description arriving in a later turn.
A forced checkpoint reproduced a race in a provider error. The first
terminal read now includes the corrected effort setting and recovery
message together. No provider request was repeated.

An unversioned HTTP read initially exposed the answer receipt to older
clients. The full-response compatibility check now compares the original
cut flag and retained text with the negotiated reply. The current browser
opts into turn details separately from the incremental stream.

### Selected source and build

The component implementation was `a1458f2c0aea7b6be883d9ba7972ed6ad26a2a56`.
The first published tree omitted four Chinese labels present in the local
build. A direct lookup against that tree returned English. A follow-up
commit added the labels and assertions before the application selection.
Rho used sibling workspace links at Plugins
`b6c9206d262a95ea6e421c619edd18e6167df3f3`.
The final browser asset digest was
`e48cfc99b63a098e0c2fa0474059ab5058cbdfcff48c0281483da434dec7d2f5`.

On macOS 221 component tests passed, 10 Windows tests were inapplicable
and two Python tests needed plotting dependencies. Both passed separately
in a disposable Python 3.13.11 environment after adding pandas to
Matplotlib and NumPy. Without pandas the first inspection failed. All
13 focused component checks passed after the label correction.

A concurrent contract compilation briefly rewrote `dist/interactions.js`
during an application run. Two test files failed to import the module.
The final run kept compilation and application tests separate. All 19
contract checks and the package preflight passed. The initial compressed
browser bundle was 249.1 KiB against 250 KiB.

### Write cost and recovery

The first traffic run measured 43 HTTP requests for each history. SQLite
wrote 483,160 and 609,968 WAL bytes. The 26.2% increase failed the existing
25% guard. The original design put every request identity in the changing
header. The current row now shares the header with a checksum. Earlier
positions occupy a separate record in the same transaction, updated on
append, earlier edits or index repair. The 200-turn check verifies that
streaming leaves this record's version unchanged. The next measurement
was 433,904 and 486,304 bytes, a 12.1% increase. The two browser request
counts were 44 and 41 against an unchanged limit of 100 each.

The application suite passed 220 tests. The remaining plot case passed
separately with the temporary Python environment. The browser and Kernel
checks used separate disposable projects. A recorded outcome confirms
only the operation measured.

The [fourth source CI run](https://github.com/YuLab-SMU/Rho/actions/runs/53135020158)
passed at `7adce2130c34996534a7f8d2943350c125e81b7e`. Linux, Windows
and macOS passed their application and figure checks. Linux measured
45 and 70 browser requests and a 14.9% increase in WAL bytes. A second
local stress run with the final plugin selection drained 18 GiB across
four connections. The six post-collection heap readings were between
10.38 and 10.50 MiB. No outstanding request, write or timer remained.

### Not run in the fourth batch

No production-provider job, live multi-hour Magpie router workflow, user
Host restart, signed distribution or installed desktop upgrade was run.
The local pressure measurements use scripted inputs. Automated browser
checks establish the tested flows without measuring user comprehension.

## Published npm archive

The [first candidate for Rho 0.5.53](https://github.com/YuLab-SMU/Rho/actions/runs/53137130821)
failed installation because the matching Core packages were missing. After
[publishing those four packages](https://github.com/YuLab-SMU/Rho/actions/runs/53137970959),
the [replacement](https://github.com/YuLab-SMU/Rho/actions/runs/53137961971)
passed six installations across four platforms. Linux measured 45 and 72
browser requests for the two histories and a 12.1% increase in WAL bytes.

The [release](https://github.com/YuLab-SMU/Rho/actions/runs/53140120836)
promoted the archive from `1449b977b6791a06680ce4b26fdb033eb93bf76f`.
The npm download matched all 17,240,147 bytes. Its SHA-256 was
`a2ed4572156d142d02e076825e4116a9cb0c3f49bb9554cdc79dd2b9a4991803`.
The whole-tree signature audit queried an unpublished bundled plugin.
The npm verifier checked the signatures and provenance of the application
and four public Core packages individually.

An empty-cache Mac installation passed 15 checks. In one scripted turn,
33 MiB of thought updates, 33 MiB of diagnostics, a 5 MiB tool result
and 1,000 tool calls left the choice selectable and the 70,000-character
answer intact. Another run replayed 33 MiB of history before completing
a prompt with a 1 KiB allowance. The browser and Python cell checks passed
against the installed package.

Desktop 0.5.55 pins this archive in the [lockfile](../../desktop/package-lock.json).
The [desktop checks](MAC-DESKTOP.md#connecting-across-versions) distinguish
the bundled service from an older service that is still running. Quitting
the desktop shell leaves that service in place.
