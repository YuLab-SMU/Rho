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
