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
