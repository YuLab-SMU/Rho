---
name: rho-visual-lens
description: Inspect what is visually rendered on the Rho WebUI page — both the live browser tab the person is viewing and any deep-linked workspace/view — as a compact Shadow-DOM/iframe visual tree and optional multimodal screenshot via rho_visual_read, visual.read or rho visual.
---

# Rho visual lens

Read what the Rho WebUI is visually showing right now without interrupting the person's layout, starting R/Python sessions, or launching Core Hosts.

## When to use which perception layer

Choose the lightest layer that answers the question:

1. **Project history, claims, files & provenance**: call `rho_graph_read({})` first. Never take a screenshot just to find file paths, notes, or work lines.
2. **Agent-dedicated high-density visual scan (`mode: "scan"`) — preferred for scientific figures & revision checks**: call `rho_visual_read({ mode: "scan", preset: "integrity" | "delta" | "gallery" | "empathy", targets?: [...] })`. Instead of screenshotting the human's interactive browser chrome (scrollbars, sidebars, hidden hover tooltips), this synthesizes a zero-chrome `1536×1024` contact sheet with `[A1..D4]` coordinate fiducials, `S0 → S1` side-by-side retained baseline comparison (`delta`), mechanical `rho.figure/1` integrity alerts (`!LABEL_MISMATCH`, `!AXIS_CLIP`, `!NONFINITE_DROP`), unrolled table key/head/tail micro-strips, and `K`-set read-only badges (works both with warm Chromium and zero-Chromium Pillow/Node fallback).
   - **Task-proportional discipline**: skip `mode: "scan"` on pure scalar/tabular checks or `noop`/`defer` runs with missing prerequisites; use at most **2 scans per visual revision episode** (once for `integrity`/`gallery` orientation when figures or visual alerts exist, once for `delta` verification after regenerating plots).
3. **Current live screen structure, errors, filters or active tab (`mode: "tree"`)**: call `rho_visual_read({ mode: "tree" })` (or `rho visual tree` from shell). When the person has Rho open in a local browser tab, this reads the synced DOM + Shadow-DOM + sandboxed-iframe semantic tree directly from memory in `< 20 ms` with zero Chromium startup and zero image tokens.
4. **Human WebUI layout or "look at this screen" (`mode: "both"` or `"shot"`)**: call `rho_visual_read({})` (defaults to `mode: "both"`, `target: "live"`, WebP `<= 1280px`) to receive both the bounded visual tree (`text`) and a native multimodal `image` block. Pass `view: "<viewId>"` to crop cleanly to one `[data-rho-view-id]` pane.
5. **High-resolution archival exports, multi-step storyboards, CDP videos or conversation replays**: use `rho capture shot|script|motion|replay` (`rho.capture`), not `rho_visual_read`.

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

## Interactive `*.rho.html` panels & visual closed loop

Follow the native-first ladder before generating custom HTML UI:

1. **80% native Rho views first**: Write ordinary data tables (`.csv`/`.tsv`), R/Python figures (`.png`/`.svg`), scripts, Markdown reports, and diffs directly as project files. Native views carry version snapshots, WorkGraph provenance, and contextual `ReviewDrawer` automatically at zero extra token cost.
2. **20% `*.rho.html` escape hatch**: Create a self-contained offline `*.rho.html` panel only when the person needs interactive controls (parameter sliders, multi-column linked filters, interactive sample/cohort explorers) that send selections back to the conversation via `window.rho.select(items, filter)`.
3. **Host theme tokens & Anti-Slop rules**: Rho injects live Light/Dark CSS tokens (`--color-surface`, `--color-well`, `--color-ink`, `--color-muted`, `--color-meta`, `--color-hairline`, `--color-control-border`, `--color-accent`, `--color-accent-soft`, `--color-verified`, `--color-amber`, `--color-failed`, `--font-ui`, `--font-mono`) and `:where(...)` control resets into every `*.rho.html` panel, syncing Light/Dark switches live without reloading or losing state.
   - Always style panels with `var(--color-*)` and `font-variant-numeric: tabular-nums`.
   - Never hardcode `#ffffff`/`#000000` page backgrounds, purple-blue gradients, filler 3-card hero sections, placeholder copy, or external CDN URLs.
4. **1-pass integrity check**: After generating or revising a `*.rho.html` panel or multi-panel figure, run one `rho_visual_read({ mode: "scan", preset: "integrity" })` (or `rho_visual_read({ page: "studio", view: "<viewId>", mode: "both" })`) check to verify there is no clipping, zero-height container, overlap, or dark/light contrast defect before finishing.
