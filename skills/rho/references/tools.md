# Calling Rho's tools without guessing

Seven MCP tools reach a default-granted project: `rho_graph_read` for zero-round-trip orientation on the project's layered work graph, `rho_visual_read` for read-only Agent Visual Lens inspection (synced live browser tab or warm headless tree + multimodal image), `rho_kernel_run` for direct R/Python Notebook cell execution with compact inline output, plus the progressive-disclosure loop `rho_index`, `rho_resolve`, `rho_call`, `rho_read`.

There are two Skill operation families. `skill.list` and `skill.read` expose immutable application and provider Skills (`rho.work-graph`, `rho.capture`, `rho.studio-layout`, `rho.analysis-run`, `kernel.session`, etc.). `skills.list`, `skills.read`, `skills.change` and `skills.undo` expose the mutable project Skill store (`.claude/skills/`). On a default layered connection, immutable operation Skills are reachable four ways from the same canonical source:
- cold and zero-daemon from shell via `rho skills list` / `rho skills get <id> [--reference <topic>]`;
- automatically bundled with resolved contracts via `rho_resolve`;
- directly via SEP-2640 `skills/list` & `skills/get` (or `rho tool skills [SKILL_ID] --as NAME` from a shell);
- via `skill.list` / `skill.read` through `rho_call`.

## 0. `rho_graph_read`: orient first without indexing

Call `rho_graph_read` first when entering an existing project, resuming across sessions, checking whether a claim in `project-notes.md` is stale, or tracing which script or step produced a file. It is strictly read-only and never wakes a Host, kernel or Agent process:

```json
rho_graph_read {}                                 # overview: paths, notesIndex, openNotes, work lines, staleClaims, openTodos
rho_graph_read {"nodeId":"l:..."}                 # drill down line -> talk -> ask -> activity -> step (full retained stdout)
rho_graph_read {"nodeId":"note:<annotationId>"}   # inspect open sticky note thread, resource version, expectedVersion & replyTo
rho_graph_read {"claimId":"c:..."}                # upstream support, changedByStep staleness & unlinkedInputData scope
rho_graph_read {"path":"results/de_genes.csv"}    # upstream provenance & unlinkedInputData scope for any project file
rho_graph_read {"query":"padj"}                   # bilingual / code / file / open-note search across sessions
```

From a shell without MCP loaded, run `rho graph digest [PROJECT_FOLDER]` (cold ≤ 350-token digest) or `rho tool graph_read '{}' --as NAME`.

## 0b. `rho_visual_read`: inspect the rendered WebUI & live browser tab

Call `rho_visual_read` when you need to see what the person is currently looking at in Rho, check active alerts/filters/sticky notes, or visually inspect a figure/layout pane without disturbing saved layouts or starting kernels:

```json
rho_visual_read {"mode":"tree"}                                       # <20ms synced DOM/Shadow-DOM/iframe tree (zero image tokens)
rho_visual_read {}                                                    # live tab (or headless fallback): compact visual tree + WebP image block
rho_visual_read {"page":"studio","workspace":"workspace","view":"v1"} # deep-link & crop a single Studio pane
```

From a shell without MCP loaded, run `rho visual tree|shot|live|doctor [PROJECT_FOLDER]` or `rho tool visual_read '{"mode":"tree"}' --as NAME [--out screen.webp]`.

## 0c. `rho_kernel_run`: run Notebook cells directly

Call `rho_kernel_run` when you want to run R or Python in the project's shared Notebook without resolving `kernel.run` first. It keeps up to 6,144 characters of stdout/stderr inline (retaining longer output under `resultRef` for `rho_read`) and preserves user tracebacks as structured cell results:

```json
rho_kernel_run {"language":"python","code":"import pandas as pd; df = pd.read_csv('data/counts.csv'); print(df.shape)","purpose":"Load counts"}
```

From a shell without MCP loaded, run `rho tool kernel_run - --as NAME < cell.json` (on Rho > 0.5.20; or `rho tool call - --as NAME` with `{"operation":"kernel.run","input":{…}}` on 0.5.18+).

## 1. `rho_index`: what may be done

```json
rho_index {}
→ {"ok":true,"value":{"catalogRef":"0c7e…","scopeHint":{"projectId":"…","projectRoot":"/path/to/project","projectKind":"folder",…},"groups":[{"owner":"kernel","operations":13,"name":"Notebook","summary":"A live R session and a live Python session…"}, …]}}

rho_index {"owner":"kernel"}            # or {"search":"table"} / {"query":"table"} (singular owner aliases accepted)
→ {"ok":true,"value":{"catalogRef":"0c7e…","entries":[{"id":"kernel.run","summary":"…","contractRef":"cd85…","skillRefs":["…"]}, …],"next":null}}
```

When `next` is not null, continue with `{"owner":"kernel","cursor":<next>}`. Keep the
`catalogRef` and the `contractRef` of each operation you will use.

## 2. `rho_resolve`: the contract and the owner's own guidance

```json
rho_resolve {"catalogRef":"0c7e…","selected":["kernel.run","kernel.read"]}
→ {"ok":true,"value":{"items":[{"kind":"skill","content":{"id":"rho.workspace",…}},
                              {"kind":"skill","content":{"id":"kernel.session",…}},
                              {"kind":"contract",…"kernel.run"…}, …],"next":null}}
```

A selection can come back in pages. When `next` is not null over MCP, call again with the same
`selected`, `"cursor":<next>` and `"knownRefs"` listing the `ref`s you already hold. From a shell,
`rho tool resolve` automatically drains `next` pages in one invocation (64 KiB pages, up to 8 pages / 256 KiB)
unless you pass an explicit `cursor` or `maxBytes`.

Read the `skill` items. They are the owners' rules for these operations. The `contract` items
hold the full input schema. Check the schema for which inputs this version accepts: later
versions add some, such as the Notebook's `interpreter`. Resolve once per operation per
session. If your context lost a contract, resolve it again; do not index again.

## 3. `rho_call`: one operation

```json
rho_call {"operation":"kernel.run",
          "input":{"language":"r","code":"nrow(x)","purpose":"Count rows","changeId":"count-rows","waitMs":30000}}
```

In live MCP (`0.5.18+`), `rho_call` automatically verifies and resolves `contractRef` on first call when omitted (`autoResolve: true`; opt out with `RHO_MCP_REQUIRE_EXPLICIT_RESOLVE=1`). Once a contract is cached under its `contractRef`, `operation` is also optional (derived automatically from the verified contract). For updating shared notes without reading the full file first, use `notes.append` (supports idempotent `changeId` and inline sticky-note `replies[]`).

A small reply comes inline:

```json
{"ok":true,"value":{"cell":{"cellId":"k-c00c…","state":"done","outputs":[{"kind":"stdout","text":"[1] 200\n"}],"defined":[],"used":["x"],"files":[]},"session":{…,"variables":[…]}}}
```

A reply over 16 KiB (raise it with `maxBytes`, up to 65536) comes back as a **result
reference**. The reference is at `result.ref`, not inside `value`:

```json
{"ok":true,"result":{"ref":"bd3e…","bytes":75081,"type":"object","length":3},"complete":false}
```

Do not call the operation again to see the reply. A write that comes back as a reference has
already happened.

## 4. `rho_read`: walk a result reference by the paths it gives you

Start with no `path`. Every entry in the reply carries its exact `path`; descend by copying it.

```json
rho_read {"ref":"bd3e…"}
→ entries: [{"key":"apiVersion","path":"/apiVersion"}, {"key":"ok","path":"/ok"}, {"key":"value","path":"/value","type":"object","length":2}]

rho_read {"ref":"bd3e…","path":"/value"}
→ entries: [{"key":"cell","path":"/value/cell"}, {"key":"session","path":"/value/session"}]

rho_read {"ref":"bd3e…","path":"/value/cell/state"}
→ {"value":"done"}

rho_read {"ref":"bd3e…","path":"/value/cell/outputs/0/text"}
→ {"length":70893,"offset":0,"next":15437,"complete":false,"value":"row 1 …"}
```

- Text arrives in pages of up to 16 KiB (`maxBytes` up to 65536). Continue with
  `"offset":<next>`. Offsets count UTF-16 units.
- A container lists `limit` entries at a time. Continue with `"offset":<next>`.
- `{"ref":"…","release":true}` frees a result you are done with. Reading it afterwards answers
  `not_found`.
- Paths differ by operation. `kernel.run` puts one cell at `/value/cell`, while `kernel.read`
  lists cells at `/value/cells/<i>`. That is why you read the parent first.

In the five reproductions this skill comes from, Agents guessed paths such as `/cells`,
`/cells/0` and `/value/cell/state` before finding the right one, and their transcripts count up
to 11 refused calls in one analysis. Reading the parent costs one call.

## Errors

Errors read `{"ok":false,"error":{"kind":…,"message":…,"continuation":…}}`.

| `kind` | Meaning | Do |
| --- | --- | --- |
| `invalid` | The input does not match the schema, or `ref` is missing or not a reference | Read the contract's input schema. For `rho_read`, copy `result.ref` exactly |
| `not_found` ("Result field is unavailable") | That path does not exist in this reply | Read the parent path and pick from its entries |
| `not_found` ("This result is unavailable in this connection") | The reference was released or evicted, or belongs to another connection | Observe the original request (for a cell, `kernel.read` with its `cellId`). Never run it again to get a new reference |
| `unauthorized` | Not in this project's grant | Tell the person which operation was refused. Do not look for another way in |
| `stale` | A version changed since you read it | Read the owner's record again and retry with the current version. Keep the `changeId` only for the same request |
| `limit` | A named budget was reached | Report the budget's name. Wait, interrupt, or narrow the request |

## Identities

Writes carry a `changeId` (cells, document edits, task maps, skills). The same `changeId` from
the same caller returns the original result and never runs twice. When a reply is lost or comes
back unknown, resend the same request with the same `changeId` to find out what happened. Give
new work a new `changeId`.

## What is in the default grant

`rho_index {}` is the authority, because grants and versions differ. Default `layered-business` grants automatically inherit newly added default operations when Rho upgrades (keeping the existing token). As a map:

| Owner | For | Main operations |
| --- | --- | --- |
| `rho` | Layered work graph, canonical Skills, project paths & folder entries, shared notes, Studio layout, task map, managed runs, extensions | `graph.read` (`rho_graph_read`), `visual.read` (`rho_visual_read`), `skill.list`, `skill.read`, `project.paths`, `project.entries`, `notes.append`, `composition.read`, `composition.apply`, `composition.undo`, `composition.delete`, `view.close`, `interaction.selection.read`, `task.map.declare`, `task.map.read`, `observation.snapshot`, `extension.list`, `extension.describe`, `extension.call`, `action.lookup`, `action.output` |
| `kernel` (Notebook) | Live R and Python sessions shared with the person, plus checkpoints and remote places | `kernel.run`, `kernel.read`, `kernel.inspect`, `kernel.complete`, `kernel.interrupt`, `kernel.checkpoint`, `kernel.plot`; servers: `kernel.places`, `kernel.place.set`, `kernel.place.check`, `kernel.servers`, `kernel.server.skill` |
| `figures` | Row-bound interactive figures drawn or saved from R/Python Notebook cells | `figure.read`, `figure.select`, `figure.clear` |
| `documents` | Editing a file the person also has open, with shared undo and conditional save | `document.open`, `document.read`, `document.edit`, `document.save`, `document.undoOwn` |
| `files` | Registering and checking outputs and their bytes | `resource.list`, `resource.read`, `resource.register`, `artifact.check` |
| `tables`, `charts`, `media` | Typed tables with stable row keys, scatter charts, images and PDFs | `data.page`, `data.compare`, `selection.set`; `data.plot`; `media.describe` |
| `skills` | The project's own mutable skills in `.claude/skills/` | `skills.list`, `skills.read`, `skills.change`, `skills.undo` |
| `agent`, `annotations` | Requests and comments the person sent you from Rho | `context.read`, `feedback.read`, `annotation.list`, `annotation.read`, `annotation.reply` |
| `r`, `requirements` | Managed R runs of a saved script with declared inputs and outputs (needs Core, bundled in the npm package) | `action.submit`, `object.read`, `requirements.check` |
| `console` | Commands the person ran from Rho's Console | `console.list`, `console.output` |
