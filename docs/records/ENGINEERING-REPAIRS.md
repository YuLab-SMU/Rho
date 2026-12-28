# Engineering repairs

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
