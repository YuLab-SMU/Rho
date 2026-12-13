---
name: rho-visual-lens
description: Inspect what is visually rendered on the Rho WebUI page — both the live browser tab the person is viewing and any deep-linked workspace/view — as a compact Shadow-DOM/iframe visual tree and optional multimodal screenshot via rho_visual_read, visual.read or rho visual.
---

# Rho visual lens

Read what the Rho WebUI is visually showing right now without interrupting the person's layout, starting R/Python sessions, or launching Core Hosts.

## When to use which perception layer

Choose the lightest layer that answers the question:

1. **Project history, claims, files & provenance**: call `rho_graph_read({})` first. Never take a screenshot just to find file paths, notes, or work lines.
2. **Current live screen structure, errors, filters or active tab (`mode: "tree"`)**: call `rho_visual_read({ mode: "tree" })` (or `rho visual tree` from shell). When the person has Rho open in a local browser tab, this reads the synced DOM + Shadow-DOM + sandboxed-iframe semantic tree directly from memory in `< 20 ms` with zero Chromium startup and zero image tokens.
3. **Visual layout, figure aesthetics, overlapping labels or "look at this screen" (`mode: "both"` or `"shot"`)**: call `rho_visual_read({})` (defaults to `mode: "both"`, `target: "live"`, WebP `<= 1280px`) to receive both the bounded visual tree (`text`) and a native multimodal `image` block. Pass `view: "<viewId>"` to crop cleanly to one `[data-rho-view-id]` pane.
4. **High-resolution archival exports, multi-step storyboards, CDP videos or conversation replays**: use `rho capture shot|script|motion|replay` (`rho.capture`), not `rho_visual_read`.

## MCP, `rho_call` and CLI parity

- **Direct MCP tool (preferred)**:
  - `rho_visual_read({})` — live browser tab (or headless fallback if no tab is open), returning structured tree + WebP image.
  - `rho_visual_read({ mode: "tree" })` — ultra-fast text-only visual tree (visible panes, AG Grid columns/filters, CodeMirror lines, open sticky notes, alerts, Shadow-DOM widgets and sandboxed `rho.html` / `rho.extension.html` iframe summaries).
  - `rho_visual_read({ page: "studio", workspace: "workspace", view: "<viewId>", mode: "both" })` — render and crop one specific Studio pane via read-only deep link.
  - `rho_visual_read({ page: "studio", workspace: "workspace", lines: "40-90", mode: "both" })` — scroll an editor deep-link read-only without editing saved layout.
- **`rho_call` parity**: calling `rho_call({ operation: "visual.read", contractRef, input: { ... } })` returns the exact same multimodal `{ type: "text" }` + `{ type: "image" }` blocks.
- **Shell CLI**:
  - `rho visual live [PROJECT_FOLDER]` — inspect whether a local browser tab is actively synced and which page/view is in focus.
  - `rho visual tree [PROJECT_FOLDER] [--target live|headless] [--page ...] [--view ID] [--json]` — print compact visual tree.
  - `rho visual shot [PROJECT_FOLDER] --out shot.webp [--target live|headless] [--page ...] [--workspace ID] [--view ID] [--format webp|png] [--max-width 1280]` — render through the warm server pool and save to disk.
  - `rho visual doctor [--json]` — check live session status, Chromium availability and active resource budgets.
  - `rho tool visual_read '{"mode":"tree"}' --as NAME [--project FOLDER]` — shell fallback with the exact MCP contract (`--out FILE` saves the image instead of printing base64 to stdout).

## Honest provenance & resource budgets

- Always inspect `source` and `liveSession`:
  - `source: "live-session"` (`liveSession.connected: true, stale: false`): reflects the person's active local browser tab (`viewport`, `theme`, route, active Studio tab, and live DOM tree; `pixelSource: "headless-hydrated"` when pixels were rendered against that synced state).
  - `source: "headless-render"` (`liveSession.connected: false` or explicit `target: "headless"`): rendered directly from persisted project state. Do not claim to have seen transient hover tooltips or un-synced local UI state.
- Strict read-only budgets protect machine memory and context windows:
  - Warm headless Chromium pool: `1` reusable page, auto-closed after `120 s` idle (`0 MB` RAM when idle), max `2` concurrent queued renders.
  - Image budget: `<= 1.5 MiB` raw (default WebP `maxWidth: 1280`, `dpr: 1`); oversized PNGs automatically step down to WebP; if still over budget or Chromium is unavailable/busy, `partial: true` preserves the structured `tree` with an explicit `imageOmittedReason`.
  - Visual tree budget: `<= 8 KiB` (`truncated: true`, `omittedNodes` reported honestly); sandboxed iframes probe read-only with a `150 ms` timeout (`state: "ok" | "timeout" | "unbridged"`).
