---
name: rho-capture
description: Capture Rho screens, deterministic multi-stage storyboards, live CDP motion interactions, and read-only conversation replays to PNG, GIF, MP4 or WebM with a redacted manifest.
---

# Rho capture

Capture Rho interfaces and recorded work into reproducible media without manual screen recording, timing guesses, or loading flashes.

## Preflight

Run `rho capture doctor [--json]` before recording video or GIF. It checks for a Chromium-based browser (`chrome`, `msedge`, Playwright Chromium) and optional native media tools (`ffmpeg`, `ffprobe`, `magick`), and prints the active resource budgets (`maxConcurrent`, `maxSteps`, `maxMotionFrames`, `maxDurationMs`, `maxOutputBytes`). PNG shots work without `ffmpeg`; GIF, MP4 and WebM require `ffmpeg` and `ffprobe`.

## Commands

1. **Single crisp screenshot (`shot`)**:
   `rho capture shot [PROJECT_FOLDER] --out shot.png [--page overview|studio|graph|skills|review|agent|plugins] [--workspace ID] [--conversation ID] [--panel none|agent|notes] [--replay-at MS] [--chrome full|stage] [--view VIEW_ID] [--viewport WxH] [--dpr 1..2]`
   Use `--workspace workspace` to pin a Studio workspace layout without conversation takeover. Use `--chrome stage` to hide the sidebar and topbar. Use `--view VIEW_ID` to crop one `[data-rho-view-id]` pane.

2. **Deterministic storyboard (`script`, Mode A)**:
   `rho capture script STORYBOARD.json [--project FOLDER] --out out.gif [--also out.mp4,final.png] [--width N] [--fps N] [--keep-frames DIR]`
   Each step runs its action (`goto`, `composition`, `api`, `click`, `press`, `hover`, `type`, `drag`, `scroll`, `wait`), waits for Rho's Paint-Settled barrier (`data-rho-phase="live"`, fonts, images, `data-rho-view-state="ready|empty"`, and 2× `requestAnimationFrame` geometry stability), and captures one lossless PNG before encoding all requested outputs from the same frames.
   In `composition` actions, portable `{ "documentPath": "path/to/file.R" }` bindings resolve through `document.open`, and `"restoreComposition": true` restores or cleans up temporary layouts when finished.
   For `rho.variables`, `rho.plots`, `rho.flow`, `rho.notebook` and `rho.object` views, `props.notebook` controls which notebook session the pane shows: omit `notebook` to follow whichever notebook was last active, pass `"notebook": null` to explicitly lock the Project shared notebook, or pass `"notebook": "<id>"` to lock a named notebook.

3. **Live browser motion (`motion`, Mode B)**:
   `rho capture motion STORYBOARD.json [--project FOLDER] --out demo.mp4 [--also demo.gif] [--max-duration MS] [--fps 15]`
   (or `rho capture script --mode motion` / `"mode": "motion"` in the JSON).
   Leading steps with `"capture": false` run and settle before Chromium CDP `Page.startScreencast` starts, so `t = 0.000s` is never blank or loading. Each recorded step appends an exact timestamp entry to `markers[]` in the manifest.

4. **Read-only conversation & Notebook replay (`replay`, Mode C)**:
   `rho capture replay [PROJECT_FOLDER] [--conversation ID] [--granularity chapter|step] [--from MS] [--to MS] [--panel agent|none] --out replay.mp4 [--also replay.gif]`
   Drives ProcessStudio `replayAt` timestamps in-place strictly read-only. Never starts an R/Python session or Core Host and never reruns cells.
   When a project has no ACP or native Claude/Codex conversations yet, `replay` automatically falls back to persisted Notebook runs (`notebook:...`, including cells executed by people or external `rho tool call` / MCP clients; pass `--conversation notebook:all` to combine all Notebook trajectories). To self-check full conversation replay without starting a live Claude/Codex session, run `rho capture replay` against Rho's built-in seeded `bike-share-demand` example project (`--example on`, enabled by default on a fresh Rho projects folder).

## Authorization, budgets and verification

- Capture is a bounded read-only observation (except explicit storyboard `composition`/`api` actions on an authorized client). It never starts live kernels or Core Hosts.
- The `capture.export` API operation (used by the WebUI Export menu) belongs exclusively to the person at this machine (`browser:local`), writes into a new folder under `exports/captures/<exportId>/`, and never overwrites an existing folder. Agents and narrowed `--pair` links cannot call `capture.export`.
- Every run writes a redacted `capture-manifest.json` (`<home>` / `<path>` substitution, secret guard) unless `--no-manifest` is passed.
- Always read the manifest (`partial`, `partialReason`, `stages[].settled`, `stages[].visibleViews`, `stages[].identicalToPreviousStage`, `diagnostics`) and visually inspect exported PNG frames before claiming a capture succeeded. `diagnostics.emptyViews` flags settled panes with no rendered text/SVG/image content, and `diagnostics.unchangedStages` flags consecutive stages whose PNG bytes are identical.

## Pitfalls observed in real runs

- Opening `#project=...&page=studio` without `--workspace` can land on an active conversation's Studio layout instead of the shared workspace. Pass `--workspace workspace` explicitly when capturing a multi-pane workspace.
- Do not wrap a single `split` group inside a 1-child tab group in a `composition` storyboard; use the `split` node directly as `rootId` so panes stay side-by-side instead of collapsing into tabs. A `presentation.mode: "split"` group always requires at least 2 child nodes and 2 weights; for a single-child group omit `presentation`.
- `rho capture` verifies that the target project folder exists on disk before launching the browser. If one or more registered project folders were deleted, inspect them with `rho doctor` and remove stale registrations with `rho remove --missing` (or `rho remove <folder> ...`).
- If `rho --status`, `rho doctor`, or CLI `stderr` warns that a running Rho service is serving an older build (`service-build`), stop and restart Rho (`rho --stop --state-dir <state> && rho --background --state-dir <state>`) before testing new changes.
- Do not point capture at a running user project with mutating storyboards unless `"restoreComposition": true` is set; prefer a disposable copy when testing layouts.
- When `rho open` or `rho capture` reports a stale lock from an exited PID, run `rho doctor --repair` rather than killing an active Rho service.
