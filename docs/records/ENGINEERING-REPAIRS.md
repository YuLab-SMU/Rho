# Engineering repairs

## Finding the current evidence

On 2026-12-30, following the documentation link on the home page opened the
backend manual. In [the previous Status](https://github.com/YuLab-SMU/Rho/blob/c95ee4ca7d68515c8296f92ef8e5c2d99a74ecde/docs/STATUS.md),
131 entries under Current focus put the capability table roughly 45,700 CSS
pixels down the page in Chrome at 1440 × 900. The file was under 300 lines.
Adding each run as one long entry hid the current question.

The home page now opens the [same task guide](../README.md) as the repository.
[Status](../STATUS.md) links to the individual runs and the full earlier log.
At the same viewport the table heading appeared about 680 pixels from the
top. This measures where the information appears. We have no observations
of an independent reader using the new guide.

The previous site check passed with a link to a removed verification file
and six missing npm scripts in Development. The [site builder](../../scripts/site/docs-site.mjs)
now checks local link targets, and `npm run docs:check` compares the
[development commands](../DEVELOPMENT.md#checks) with the package scripts.
The [activity record](../AGENT-ACTIVITY.md#real-episode-and-review) points
to the ledger at the commit that recorded the run.

Following [Notes and handoffs](../FRONTEND.md#notes-and-handoffs) from the
guide reached the right URL but landed in the preceding section. Two
images loaded above the target and moved its heading from 134 to 859
pixels below the top of the viewport. Reserving their space kept the
heading at 134 pixels in Chrome at both 1440 and 390 pixels wide, including
a replay with delayed image responses.

## Missing project folders on Windows

On 2027-01-02 the [runtime regression](../../test/agent-surface-parity.test.mjs)
failed on Windows x64 at service shutdown. An earlier diagnostic exposed
the first error. The test tried to delete `records.sqlite-shm` while SQLite
still held it open. Windows returned `EBUSY`. The partially deleted project
then failed record verification during shutdown.

The test now registers two projects, closes its service, moves the folders
and starts a new service against the same registry. It derives state, config
and host paths from the temporary home. Previously the inherited Windows
AppData path let the test change the caller's registrations. A repeat run
left a separate outer registry unchanged and removed its temporary folders.
Both missing projects stayed listed until explicit removal. A conversation
read returned `not_found` and capture refused the missing folder.

All 19 contract tests passed. Project removal, record storage and CLI
checks passed 23 cases and skipped one requiring a pseudo-terminal.
With the global npm CLI upgraded from 0.5.7 to 0.5.53, `rho remove --missing`
removed two registrations, then zero. Across two restarts the live project
kept its ID and Chinese CSV content, the sample remained listed and the
two moved SQLite databases kept their SHA-256 hashes. The local Windows
Desktop 0.5.64 preview showed bundled 0.5.60 and connected 0.5.53. Closing
the window left the CLI service running with the same process ID.

## Local MCP configuration

On 2026-12-28, disabling a test server removed its startup timeout and the
following display table from a temporary Codex configuration. A JSON entry
lost its custom field. Reconstructing files from a display model discarded
settings that the inventory did not understand.

The writer now edits TOML syntax ranges and JSON paths. Toggling changes only
the enable flags. Save and rename preserve unedited options. Explicit sync
still replaces the target command or URL and its modeled credentials. The
browser sends the observed source versions. The service checks them and
rereads the destination before replacement. This detects a changed snapshot
but does not lock out an external editor during the final rename.

Malformed or ambiguous layouts, linked files, partial inventories above 200
servers and files above 2 MiB block edits. DeepSeek remains read-only.
Parsing YAML items keeps a trailing disabled flag with its own server.

The regression tests in `test/local-mcp-config.test.mjs` use disposable files
with CRLF, Unicode, quoted keys, unknown settings and nested secrets.
In `test/mcp-and-theme.test.mjs`, Chrome showed a conflict after an external
edit, kept the original switch state, then disabled and re-enabled the
server after refresh. Both the external field and the token survived.
The build, package preflight and 190-operation contract checks passed.

## Filters, probes and project reads

In a three-row figure table, searching for `ph` returned no rows. The
predicate treated every operator after equality and less-than as greater-than.
The file and figure views now share the predicate while retaining their
different equality rules. All three table views share operator choices and
Escape handling. Chrome displayed only Alpha for that search and Alpha and
Gamma for counts above two. Clearing the filter restored all three rows.
Composition followed by Escape kept the object and figure filters open.
A separate Escape dismissed them.

A loopback HTTP server rejected tool enumeration until it received the
initialized notification. The Agent plugin's SDK entry now sends all three
messages in order. Rho obtained one tool on the same server. The probe allows
12 seconds, 64 KiB per response and 80 tools from the first page by default.
An incomplete list carries a note with no total. The local stdio path keeps
the platform launcher and distinguishes list failure from zero tools.

The project walker missed two of five exclusions across eight paths.
The `ignore` matcher agreed with Git on the replay and on additional cases
for case sensitivity, directory exclusions and negation. Only the configured
root files are loaded, up to 64 KiB each, with project rules applied last.
A workbook created and read back with openpyxl had a literal entity in its
heading. Using the XML decoder from `entities` once kept that heading intact.
The profile still reads bounded ZIP and XML prefixes.

## Skills, Notebook and navigation

Opening a newly created project skill and clicking “Edit SKILL.md” left
Chrome blank. The editor returned before a hook used by the overview.
Both modes now call the hook. Chrome opened a built-in source, created a
project skill with a quoted description, edited it, read the saved instructions
back and used an installed skill in chat. The catalog delegates these three
views to separate modules. Project edits and undo still use the same writer.

The CLI, workbench and plugins now share the contract owner's metadata reader.
A one-line change to a skill with 2,100 body lines used to report 2,105 added
and 2,105 removed. The Skills plugin now trims common ends and uses `diff`
for the middle. It reported one of each and undo restored the old version.
Beyond 2,000 edits it marks a replacement of the unmatched middle as cut.
The unused CodeMirror legacy modes dependency was removed.

In Chrome two Notebook views switched from A to B. A delayed A reply changed
both back to A. With the new read module, both stayed on B, sent one shared
request on the next cursor and recovered after a failed read. The composer
and cell editor have separate modules. Each queue entry point sees ten host
members and the compiled queue code was byte-identical.

The settings menu passes through navigation as one element. The local app
hook owns the dialog and actions, and the app list owns its menu. Navigation
went from 112 declared properties to 80. At widths of 390 and 1,440 pixels
Escape returned focus to the settings trigger. Cancelling a local app edit
kept the same running frame.

## Verification follow-up

The [first run](https://github.com/YuLab-SMU/Rho/actions/runs/52316150787)
repeated three Linux R fixture failures also seen on the prior baseline.
The [second run](https://github.com/YuLab-SMU/Rho/actions/runs/52318314398)
passed the code and object table checks after provisioning `jsonlite`.
The AI test checked the call count immediately after clicking. It now waits
for the reply banner before checking the same count and context. Windows
refused to open a test project when it could not verify the volume. The log
does not distinguish a timeout from other probe failures. The local-volume
requirement remains in place.

Two full local runs inherited npm's global prefix and compared three commands
from a separate installation with the checkout. Replaying with that prefix
reproduced the failure. The update fixture now owns its prefix. One diagnostic
run also saw an unexpected kernel refresh during an activity change.
The same comparison passed on two focused reruns. With the selected Core,
30 focused application checks passed and one Windows-only check was skipped.

## Skill controls and package verification

Splitting the skill views exposed six matching code blocks across the new
files. The overview and editor now share the toolbar and back action.
The installed and project views also share the menu trigger and dismissal.
Their actions remain local to each view. In Chrome, Escape closed each menu.
Choosing Download closed it too. Both filenames and the downloaded text
matched the corresponding skill. The editor now has a heading for its
accessible name.

The plugin installation check stopped at Documents because it expected
the npm version 0.4.11 to equal the public descriptor version 0.4.7.
The plugin owner now compares each installed package with its manifest
and each descriptor with its built entry. Markdown runs with the Documents
editor and its browser peers. All 14 isolated imports passed. Separate
checks rejected a changed package version, descriptor version or digest.
The selected plugin change affects verification only.

The [third run](https://github.com/YuLab-SMU/Rho/actions/runs/52321423422)
passed Linux, Windows and documentation checks. Both macOS jobs were still
queued at review time. On macOS the clean checkouts passed 837 application
and 432 plugin tests with 4 and 12 platform skips. Two clients also edited
the same temporary Codex configuration simultaneously in 12 trials. Each
trial produced one conflict and a successful retry after refresh. All other
bytes stayed unchanged.

Replaying the first revision under load also produced the extra kernel
refresh during a document read. Five traced replays of that interval
showed the expected activity-only response. The cause is unresolved.
The assertion and refresh behavior remain unchanged.
Running the verification script directly in clean checkouts with their
original plugin pins passed 834 application tests on the first revision's
rerun and 837 on the second. Each skipped four platform checks and passed
79 tests in the CI plugin subset with five skips.

## Conversation delivery and history

In Chrome two clicks during the same render issued two sends. While the Agent
was running, the same clicks queued two messages. In a separate trial the
service accepted the turn and the browser lost its reply. After reload the
composer showed the original text read-only with no way to retry.

The composer consumes a draft once. Its project and conversation now scope
the draft, queue and pending request together. It also reads the previous
project-wide pending record for the matching conversation. Only the panel
sends. Reload offers an explicit retry using the saved request. History
merging, search, scroll tracking and turn rendering no longer run in the
composer body.

On replay, two clicks made one request and reload made none. Retry sent
the same payload and change ID. The service recorded one new turn. Stash,
search, a second conversation's draft and a running conversation's queue
survived their respective round trips. The test used a local CLI stand-in.

A later Chrome replay caught a separate loss. With a follow-up queued,
writing another draft and choosing **Stop & send** cleared the new text.
Both paths had treated the response as a draft acknowledgement. A queued
send now keeps its origin in browser storage, outside the service request.
A refusal restored the queue entry. Losing the next reply, reloading and
retrying recorded one follow-up and left the new draft intact.

## Project navigation

The sidebar used separate rename inputs for sessions and manual workspaces.
It also repeated the file button in grouped and flat lists. The workspace
list now shares one rename input with separate length limits. The local file
tree uses one button for both layouts. Remote browsing has its own module.
All three project menus use the same arrow-key handler.

Before and after extraction, F2 opened the selected row in Chrome. Enter
during composition kept the session editor open, Escape cancelled and Enter
saved the workspace title. With the keyboard, a long table opened in Studio
and an empty file opened a read-only preview. The local Hoploom stand-in
received no directory request until expansion. After a simulated outage,
retry listed a nested Unicode filename without copying it. The existing
server save and local copy checks still detected concurrent changes.

## Native session history

With 201 short prompts, both a Codex JSONL log and an OpenCode SQLite
database kept the last 200 turns but reported a complete history. The
readers now carry the loss of earlier turns through listing, paging and
incremental reads. Each of the five sources has its own reader. The JSONL
cursor and message parser use the same decoded record.

Temporary OpenCode databases and legacy JSON files exercised ordering,
project visibility, tool result redaction and session identity. All 11
runtime exports were preserved. The old and new TypeScript interfaces
were assignable in both directions. On macOS 56 plugin and 57 application
checks passed, with one Linux and two Windows checks skipped.

## Kernel operations and retained figures

The output reader used four of the 81 host members available to it.
Across five modules the 45 operations used every member, with zero to 35
per operation. A test now compares each TypeScript receiver with the
members used in its body. The five modules emitted byte-identical JavaScript.
The host still owns the live state.

The separate figure reader shares plot lookup and saved record checks.
A Python cell wrote identical images to two paths. A second host required
the path to resolve a match and emitted no process events. Lowering the
record budget by one byte blocked both deferred reads. Restoring it
returned the same bytes. The public host types remained compatible in
both directions. On macOS 157 focused checks passed with seven Windows
checks skipped.

## Kernel lifecycle

With one running Python cell and another queued, closing the host left both
callers waiting for their 15-second timeouts. Detaching released only the
queued caller. The old host settled the session without waking every caller
observing its cells. Plugins `9e8f00a` releases those observers after the final
snapshot. On close the active outcome stayed unknown. On detach the same
cell remained running and accepted an interrupt after reattachment. Both
runs retained the queued identity as not run, including on retry.

The checkpoint owner selects the notebook and place, retains receipts and
schedules automatic saves. Saving and restoring share a bounded runner
request. A late response can release only its own operation. The host entry
fell from 1,466 to 992 lines. Public types compiled in both directions.
On macOS, 169 plugin and 38 application checks passed. Eight Windows checks
skipped. In Chrome at 390 and 1,320 pixels the failed cell supplied its own
error to the Agent composer and preserved the existing Chinese draft.

## Engineering baseline

Run `npm run check:engineering` with both source checkouts. It reports
growth against `scripts/ci/engineering-baseline.json`. The first clean
snapshot had 788 production files and 194,528 lines, up 141 lines despite
the smaller Kernel entry. It contained 32 files of at least 1,000 lines,
eight functions over 800 lines and 171 matching pairs. These are review
signals. They do not block delivery or justify merging distinct owners.

The report counts physical lines including styles and runner scripts.
Tests and generated contract types are excluded. TypeScript syntax supplies
function spans, state and effect calls, JSX attributes including spreads,
host port names and direct receiver members per operation. Duplicate windows
start at eight trimmed lines and 100 characters, then expand to at least
250 characters. Shared contract text can match. The latest commit and
working tree file counts show the scope of each change separately.

After replaying the affected behavior, compare the candidate from
`node scripts/ci/engineering.mjs --snapshot` in clean checkouts with the
reviewed file. Retain improvements and explain any increases before
updating it. Continue running `npm run check:costs` and `npm run check:pack`
for runtime and distribution limits.

## Conversation input and delivery

Chrome reproduced a queued send after a refused stop. Double-clicking
Stop & send made two stop requests. Both failed. Pressing Stop afterward
sent the queued message anyway. The old flag survived the refusal.

The delivery hook now owns starting, replying, continuing, retrying and
stopping. It ties the confirmed stop to the original turn and the queued
item. In the same browser episode, the double click made one stop request.
Ordinary Stop left the message queued and the newer draft intact. Moving
a different message to the front during a delayed stop kept both queued.
Dropping a send response, reloading and retrying used the same request and
produced one turn. Local Agent executables stand in for remote providers.

The input owns composition, history keys and sizing. Skill and reference
completion share a picker and keyboard handler. Selecting the same chat
with Tab and Enter produced one reference and no send. The component
entry fell from 1,178 to 428 lines and its longest function from 1,007
to 328. The six affected sources grew by 180 lines in total, including
typed interfaces and the stop checks. Their state calls fell from 35 to
32 and effects rose from 19 to 20. The reviewed two-owner snapshot now
has 31 large files, seven long functions and 171 duplicate pairs.

On macOS, 88 focused checks passed with one Windows skip. Chrome screenshots
showed the explicit retry, retained queue and draft, and skill completion.
Build and package budgets passed. History reads used 57 requests in each
case. All 14 plugin packages passed isolated installation. The default
desktop test picked a previous Rho 0.5.38 package and failed to find its
Chinese language control. That package does not contain this change.

## Interpreting the growth report

The first five duplicate matches were contract declarations. The report
now separates paths for contracts, translations and styles from other
implementation files. Of 171 matching pairs, 28 are between implementation
files. The largest spans 59 lines in Agent and Console process handling.
Classification is by path. A file with mixed content has one category.

`npm run verify` writes `engineering.json` beside the per-commit test
ledger under `work/verification`. It includes both source identities,
paths, counts and all duplicate locations. Size warnings and unavailable
measurements are reported separately from the test outcome.

On application `0e7a6b7c` and Plugins `9e8f00a`, the first clean local run
passed 441 plugin tests with 12 skips. Application tests had 842 passes,
four skips and one timeout waiting for a wider table header. Three repeats
of that resize test passed with the same five-second limit and layout
checks. Its intermittent cause remains open.

A local Desktop 0.5.54 package built from the same sources with Rho 0.5.50
passed all four packaged Electron tests and local manifest verification.
The archive also passed all 24 desktop tests after extraction. Passing
the physical path of the extracted app resolved two exact-path assertions
that distinguish the macOS temporary directory from its symlink. No
installed app was replaced.

## Application and plugin boundaries

Batch 11 moved connection, panel, playback and chrome state out of the
application entry. Its state calls fell from 63 to 27. The same 36 calls
now live in the four hooks. The Apps, MCP and Processes handlers retain
person-only access and request limits of 16, 64 and 4 KiB respectively.
An oversized process request failed before dispatch. The conversation and
graph operations declare the host members they use. The hosts still supply
60 and 28 members across their operations. All 96 focused checks passed.

Batch 12 separated cross-window transfers from versioned layout writes,
and graph data reads from replay and viewport control. Fingerprinting
and turn assembly now share the graph input module. Chrome showed the
main editor and companion table in different windows. The graph replay
exercised manual navigation and following. All 90 focused checks passed.

In batch 13 an old table request failed after a filter change. Its alert
appeared on the new selection. The grid serializes requests, so the test
holds the old page, switches filters and then releases the failure.
Retired responses release the grid slot without changing the active
cache, page metadata or error. File, object and figure tables share
column controls. The 44 plugin and 33 application checks included a
live R table, Notebook interactions and the original five-second resize
check. The earlier intermittent resize failure has no confirmed cause.

Batch 14 found 59 identical lines in Agent and Console process handling.
The build now includes one private signal implementation in each of
Agent, Console and Kernel. Kernel retains its Windows interruption
fallback. The CLI already uses Node argument parsing. Its two connection
paths now share explicit discovery. The two SQLite loaders remain local
so an independently installed Agent can load its optional dependency
without adding runtime behavior to the contracts package.

One early application run lacked the selected Core binary. With the
pinned binary available, 64 application checks passed. Plugins passed
104 with five platform skips. All 14 plugin packages installed and
imported in isolation. Windows argument fixtures on macOS do not test
native Windows signal delivery.

Batch 15 reproduced a lost empty argument and a tab changed to a literal
letter when saving an untouched MCP configuration in Chrome. The editor
and Agent command field now share tokenization with separate quoting
rules. The service keeps empty arguments. An unfinished quote leaves
the original file intact. Canceling JSON import also left it intact.
The saved layout draft survived switching tabs. The editor and layout
save form now own their respective state.

The graph service delegates directory observation and cold disk reads.
Six conversation operation files moved together under `src/conversation`.
The same graph test entry loads benchmark, wire and lineage cases so
the CLI and platform jobs still run all ten. The batch passed 134 focused
checks, followed by 32 targeted repeats and a ten-case graph replay.
These counts overlap.

## Reviewed growth after batch 15

| Two-owner production sources | Batch 10 | Batch 11 | Batch 12 | Batch 13 | Batch 14 | Batch 15 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Lines | 194,708 | 194,793 | 195,015 | 194,952 | 194,824 | 194,789 |
| Files | 792 | 794 | 800 | 803 | 805 | 811 |
| Files with at least 1,000 lines | 31 | 31 | 29 | 27 | 27 | 25 |
| Functions over 800 lines | 7 | 7 | 6 | 4 | 4 | 2 |
| Matching pairs | 171 | 171 | 171 | 166 | 160 | 158 |
| Implementation pairs | 28 | 28 | 28 | 23 | 17 | 15 |

The first two batches added 307 lines, including the extracted hooks
and explicit dependencies. Shared table controls, process signaling
and browser management types helped recover 226 lines. Implementation
files now have 151,739 lines. The other categories were unchanged.
The main application and workspace functions still span 1,245 and
886 lines. Both remain in the report alongside the extracted modules.

The report now tracks implementation growth separately and counts
literal receiver reads in parameter defaults. The graph digest uses
17 members including its default notes reader. The old count missed
that read. The two per-file maxima for explicit `Pick` keys and direct
reads may come from different operations. Both remain advisory.

### Integration with the Windows desktop changes

After batch 15 the two incoming Windows startup commits added 67 net
production lines. On macOS, the new packaging test lost a lazy import
when the temporary folder used a linked path. Running the same case
through its physical path passed. A directory link reproduced the loss
independently of the temporary folder. The tracer now resolves imports
from the physical working directory. The copy filter keeps the original
source paths. Both directory cases retained the lazy import and CommonJS
dependency while still omitting the unused browser module. All 15 local
compatibility, update and Windows packaging checks passed.

The path correction added two more lines. The integrated snapshot has
812 files and 194,858 lines including 151,808 implementation lines. Large
file, long function and duplicate counts stayed at their batch 15 values.

## Main shell, workspace and table resize

Batch 16 extracted project routing and navigation actions into
`web/shell-routes.ts` and the Agent panel body and main stage switch into
`web/shell-views.tsx`, using grouped hook return objects instead of repeating
flat prop lists. `web/main.tsx` fell from 1,375 to 657 lines (`App` from
1,245 to 554 lines; `useState` calls from 27 to 12), reducing net production
lines by 50 and removing `web/main.tsx` from both large-file and long-function
counts. All 53 focused shell, local-app, MCP, theme, layout, i18n and
multi-window checks passed.

Batch 17 extracted workspace view/session/notebook bridging into
`web/shell/workspace-views-bridge.ts`, the narrow single-group tab strip into
`web/shell/workspace-narrow.tsx`, and view-body rendering plus layout palette
commands into `web/shell/workspace-body.tsx`. `web/shell/workspace.tsx` fell
from 946 to 497 lines (`Workspace` from 886 to 447 lines; `useState` from 21
to 13; effects from 15 to 11; max JSX props from 11 to 10), bringing functions
over 800 lines across both repositories to zero while staying two production
lines below the pre-batch-16 baseline. Static IME guard checks moved with the
narrow tab rename input to `web/shell/workspace-narrow.tsx` while keeping
bare-Escape checks on both files. All 49 focused Studio, workspace, notebook,
Markdown, figure and table checks passed.

Batch 18 traced the earlier intermittent five-second timeout waiting for a
wider table header in `test/table-background.test.mjs`. At the initial
1,040 px desktop viewport with the 330 px sidebar open, the `id` column width
is 168 px — already below the 180 px narrow threshold. When `resize(380)`
polled immediately on that stale 168 px width before Blink dispatched the
`767px` media change for the next frame, the following `resize(892)` arrived
with `narrow` still `false`. Because `useShellChromeEffects` in
`web/shell-observation.ts` only checked `matchMedia('(max-width: 1023px)')`
when `[layoutOpen, narrow]` changed and had no `1023px` media/resize listener,
crossing 1,023 px directly from 1,040 px to 892 px left project navigation
stuck open (`el.offsetWidth = 562 px`, `id = 131 px <= 180 px`), reproducing
the exact five-second timeout in 6 of 15 unmodified probe trials.

`useShellChromeEffects` now listens to `(max-width: 1023px)` transitions
strictly in the 768–1,023 px desktop band (never overriding narrow `<= 767px`
resizes), avoids flashing navigation open on `<= 767px → 768–1,023px` Studio
transitions, and skips no-op `setNavigation` dispatches so desktop resize
cycles retain zero extra React updates. After the fix, the same 15-trial probe
dropped from 6/15 to 0/15 timeouts, 12 concurrent full `table-background`
stress runs passed 12/12 with zero leaked focus handlers or queued React
updates, and a new regression test in `test/table-background.test.mjs` covers
direct `1040 → 892 px` folding, manual sidebar reopen preservation across
`892 → 960 px`, and Overview navigation restoration without loosening the
original five-second assertions.

| Two-owner production sources | Batch 15 (integrated) | Batch 16 | Batch 17 | Batch 18 |
| --- | ---: | ---: | ---: | ---: |
| Lines | 194,858 | 194,808 | 194,856 | 194,886 |
| Implementation lines | 151,808 | 151,758 | 151,806 | 151,836 |
| Files | 812 | 814 | 817 | 817 |
| Files with at least 1,000 lines | 25 | 24 | 24 | 24 |
| Functions over 800 lines | 2 | 1 | 0 | 0 |
| Matching pairs | 158 | 158 | 158 | 158 |
| Implementation pairs | 15 | 15 | 15 | 15 |

The updated baseline watches 137 files including the six new and touched shell
modules. Batches 16–18 added 28 net production lines (`+0.014%`); rebasing
onto the concurrent Windows Node-check commit (`7ac78eea5`, `desktop/windows-node.cjs`)
added 1 file and 91 production lines for an integrated baseline of 818 files
and 194,977 lines (`151,927` implementation lines, 24 large files, 0 functions
over 800 lines, 158 matching / 15 implementation pairs). Full local
verification with pinned Core `19b7ed71` and untouched Plugins `13149d22`
passed 849 Rho tests (4 platform skips, 0 failures), 442 Rho-plugins tests
(12 platform skips, 0 failures), 190-operation contract checks
(`test:contracts` 19/19), `check:pack` (`entry=320.6 KiB`,
`initial=743.7 KiB`, `gzip=245.1 KiB`), `check:costs`, `docs:check`
(56 documents), and `check:engineering` (`0` warnings,
`test/engineering.test.mjs` 7/7).
