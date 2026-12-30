---
name: rho-studio-layout
description: Change and recover the person-visible Studio layout without changing project work.
---

# Rho Studio layout

Studio layout is shared metadata. It controls which views are open and how they
are arranged. It does not edit files, start a session, rerun work or create a
second copy of a document buffer.

1. Read the current composition with `composition.read` before changing it. Keep
   its `compositionId` and `version` as the condition for the next write.
2. Use one conditional `composition.apply` for the smallest layout change. Use
   `composition.put` only when the owner contract explicitly calls for a full
   layout snapshot. Keep every existing node that the person did not ask to
   move, and use stable view and group IDs from the composition you read.
3. A view is a composition leaf. Keep its component, version, props and exact
   bindings together. For a runtime plugin view, read `extension.describe` and
   retain its package digest in `rho.extension.html` props.
4. `view.close` closes one view. `composition.delete` removes one Studio layout
   and keeps its history. Neither operation deletes the project folder,
   documents, resources, conversations or a running session. Use `composition.undo`
   to recover a retained layout when its current version allows it.
5. A successful layout reply acknowledges metadata. It does not prove that the
   browser has painted the view. When the task depends on what the person can
   see, read the current composition and use the browser's visible state.
6. If a write is stale, read again and retry the same intended change against the
   new version. Keep the original `changeId` only when recovering that exact
   request after a lost acknowledgement.
7. Treat a protected view, an active conversation layout and an unavailable
   component as conditions to report. Preserve the retained layout reference and
   its uncertainty while the person decides what to do.

The Graph is a derived read-only projection of recorded work. To inspect work
lines, multi-session history, stale claims or file provenance, use `rho_graph_read`
or `graph.read` (governed by `rho.work-graph`), not Studio layout operations;
Studio layout operations never mutate graph history.

## Reusable workspace layout templates (`rho.workspace-template/1`)

- Use `layout.template.list` to read built-in starter layouts (`workbench`,
  `notebook-plots`, `files-commands`, `agent-cowork`, `blank`), personal saved
  layouts, retained community galleries, and the active `defaultTemplateId`.
- Use `layout.template.manage` (`save`, `clone`, `export`, `import`) or
  `rho layout` to create, clone, or share purely declarative layout templates
  (JSON + `RECIPE.md`) with zero executable code and zero private project file
  bindings. Built-in templates are read-only; clone before editing.
- To design a custom layout for the user: inspect `layout.template.list`, apply
  your candidate arrangement with `composition.apply`, visually verify with
  `rho visual shot`, then save a privacy-scrubbed template with
  `layout.template.manage { action: "save", template }`.

## Creating a named workspace as an external Agent

When the user asks you to create a new Studio workspace (for example: *"create a
workspace called PCA 样本检查 and open the data, script and PCA plot"*), ALWAYS
create it directly through your own authorized Rho MCP / `rho tool` identity —
**never** click "New personal workspace" in a browser on the user's behalf, which
loses your Agent creator attribution and collaborator record.

1. Check `scopeHint.workspaces` and `scopeHint.activeWorkspaceId` from `rho_index`
   (or `composition.read`) to avoid colliding with an existing `compositionId`.
2. Prepare view bindings for the files you want open:
   - Scripts / Markdown / text: `document.open({ path })` -> bind `{ document: { kind: "live-document", documentId } }` in `rho.editor` (`0.2.0`), `markdown.reader` (`0.2.0`), or `html.reader` (`0.2.0`).
   - CSV / TSV tables or PNG / JPEG / SVG / PDF figures: `resource.capture({ path, infer: true })` -> bind `{ data: { id, version } }` in `rho.table` (`0.2.0`) or `rho.media` (`0.2.0`).
   - Live R/Python Notebook: view component `rho.notebook` (`version: "1"`, `props: { title: "Notebook" }`, `bindings: {}`).
3. Create the workspace in one atomic `composition.apply` call with `expectedVersion: 0`,
   a descriptive ASCII slug `compositionId` (e.g. `pca-sample-check`), a stable `changeId`,
   `meta: { title: "PCA 样本检查", purpose: "Check KO1 & KO2 PCA label overlap" }`, and
   `operations: [{ op: "replace", rootId: "root", nodes: [...] }]`. Every container node has
   `kind: "group"`, `children: [...]`, and `presentation: { mode: "split", axis: "horizontal" | "vertical", weights: [...] }` or `{ mode: "tabs" }`; every leaf has `kind: "view"`, `component`, `version`, `props`, and `bindings`:
   ```json
   [
     { "id": "root", "kind": "group", "children": ["left", "right"], "presentation": { "mode": "split", "axis": "horizontal", "weights": [1.2, 1] } },
     { "id": "left", "kind": "group", "children": ["v-plot"], "presentation": { "mode": "tabs" } },
     { "id": "right", "kind": "group", "children": ["v-table", "v-script"], "presentation": { "mode": "tabs" } },
     { "id": "v-plot", "kind": "view", "component": "rho.media", "version": "0.2.0", "props": { "title": "pca_qc.png" }, "bindings": { "data": { "id": "<id>", "version": "<ver>" } } }
   ]
   ```
4. To rename or update task purpose later without touching panes, call `composition.apply`
   with `operations: [{ op: "meta", title, purpose }]`. Rho records your immutable
   `createdBy` identity separately from later human or multi-Agent `collaborators`.

## Native-first & focus-safe curation

- **Prefer `project-notes.md` over manual tree rewrites**: Leading `keyResults` in
  `notes.append` with the primary deliverable `[path](<path>)` automatically sets the
  lead artifact in both Overview and Conversation Studio without replacing the
  person's saved split tree. Reserve `composition.apply` for cases where the person
  explicitly asks to arrange or compare specific panes.
- **Respect human focus and reversibility**: Never assume a layout write should yank
  the person away from an unsaved editor buffer or reading selection; every
  `composition.apply` write remains reversible in one click via `composition.undo`.
- **Native views before `*.rho.html`**: Keep tables, plots, scripts, and Markdown
  reports as ordinary project files; only generate a self-contained `*.rho.html`
  panel when interactive sliders, linked filters, or custom exploration controls are
  genuinely needed (see `rho.visual-lens` for host theme tokens and visual checks).
