---
name: rho-person-files
description: Inspect a project's canonical path map (working root, attached sources and remote places), list folders and open files while respecting project scope.
---

# Rho person files and project paths

A person opens a folder themselves; an Agent is not required to read it. Both people and Agents share the same project path boundaries.

1. `project.paths` returns the project's canonical read-only path map without starting any runtime:
   - `kind`: `"folder"` (an ordinary user-chosen folder) or `"managed-workspace"` (a Rho-managed workspace separate from any user folder).
   - `root` and `rootExists`: the canonical working directory where scripts, intermediate data, results, figures and `project-notes.md` belong (using project-relative paths).
   - `sources`: attached external source folders with `{ id, alias: "@<id>", name, root, status: "available" | "missing" | "moved" }`. In R/Python/shell scripts read them via their real disk `root`; in Rho file/document APIs address them as `@<id>/<relative>`.
   - `remotePlaces`: configured remote SSH or Hoploom compute places (`placeId`, `label`, `via`, `destination`, `folder`, `defaultFor`).
   Call `project.paths` (or inspect `scopeHint` from `rho_index`, `paths` in `rho_graph_read`, or cold `rho paths --project .`) whenever unsure which folders belong to the project or before writing files.
2. `project.entries` lists one level of a folder inside the project, bounded and confined to the folder it names, skipping owner state and symbolic links. Pass `path` to descend; `..` and absolute paths are refused. At the project root, attached external source folders appear as `@<sourceId>` entries alongside `projectRoot` and `sources` metadata, and descend the same way.
3. `project.openFile` opens one text file as a document and places a single editor view for it in the tab layout. Opening the same file again folds into one view.
4. A file the person opened is a document in the shared buffer: they and the Agent edit and conditionally save the same text.

Conscious path hygiene:
- Write generated scripts, results, figures and `project-notes.md` inside `root`, never silently into `/tmp`, home, or attached external source folders unless explicitly asked.
- If `kind` is `"managed-workspace"`, or if the person mentions a folder or file outside `root` and `sources`, point out the mismatch explicitly and confirm whether they want to read from it, attach it as a source folder, or work in a project at that path.

The boundary is deliberate and worth stating to a person who asks: a tab may read its folder, edit a buffer and conditionally save it; it may not register resources, run anything or reach a sibling project. Those stay Agent or operator work. When a person expects otherwise, say which rule refuses them rather than reporting a bug.

Files the project shows as registered are not the same as files in the folder: the sidebar counts registered resources, while Files lists the folder itself.
