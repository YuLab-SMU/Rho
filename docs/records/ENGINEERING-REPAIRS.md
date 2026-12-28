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
