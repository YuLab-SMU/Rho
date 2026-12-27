# Rho implementation stack

The package lock and owner entry inventory identify exact build inputs. This document
records the current combination; it does not prescribe a visual style or future UI
framework. [Architecture](ARCHITECTURE.md) defines source ownership.

| Layer | Current implementation |
| --- | --- |
| Local service and launcher | Node 22.22.3+ on 22.x, 24.15.0+ on 24.x, or 26.x, TypeScript 5.9.3, built-in HTTP, Ajv 8.20.0 |
| [Desktop previews](records/DESKTOP-PLATFORMS.md) | Electron 45.8.2 and electron-builder 26.18.0 with a shared Rho archive, platform Node.js and Core. Mac arm64 runs locally. On [Windows 11 x64](records/DESKTOP-PLATFORMS.md#windows-11-x64) the unsigned NSIS installer ran locally and the ZIP passed extraction checks. Configured Mac builds use electron-updater 6.8.11 for [desktop updates](records/MAC-DESKTOP.md#testing-desktop-updates). |
| Public API | Generated JSON Schema request/response contracts; authenticated JSON and SSE |
| Browser application | React/React DOM 19.3.1, Vite 8.3.4, TypeScript; motion/shared-element transitions via `motion` 15.0.2, trigger-anchored popovers via `@floating-ui/dom` 1.8.0, rolling numeric counters via `@number-flow/react` 0.6.2, and Studio tab drag/reorder via `@dnd-kit/core` 6.3.1 |
| Workspace | Rho renders the owner's conditional composition tree as tabs and splits |
| Documents | Documents owner with a CodeMirror 6 view; Rho adds Python (lang-python), R (legacy mode) and Markdown (lang-markdown) by file name, each loaded on first use |
| Markdown | Markdown reader (UI extension over Documents) with markdown-it 14.3.2 and KaTeX 0.16.47, loaded when a Markdown view first shows |
| Review evidence | Files immutable captures, Annotations append-only human decisions, owner code/table comparison; Rho Graph and static offline export |
| Layered work graph | Disposable per-user L1 cache via `node:sqlite` (FTS5 trigram on SQLite ≥ 3.54.0 when available, otherwise LIKE), `graphology` 0.26.0 + `MiniSearch` 7.2.0 L2 hot index, `web-tree-sitter` 0.27.2 WASM R/Python AST lineage, `unified`/`remark-parse`/`remark-gfm` `mdast` notes parser |
| Tables | Tables owner with AG Grid Community |
| Figures and charts | Original versioned media; Charts owner with ECharts |
| External Agent | Project-scoped MCP adapter and selected external Agent client |
| Managed execution | Public Core CLI and an independently held resident Host |
| Browser automation | Playwright 1.64.1 driving installed Google Chrome |

## Local service and workspace

The browser has no shell, filesystem or Core access of its own. Its client calls
named scoped operations on the local service. Credentials do not enter frontend
assets. Reads and reconnects do not start or recover a Host.

View rendering and local cursor/scroll state stay in the browser; document content,
undo, resource versions and execution facts stay with their owners. Layout writes
use `composition.apply` or `composition.undo`, with the version actually observed.
There is no additional layout persistence model to reconcile.

The installed application is assembled from selected component packages and a
Core artifact. Native R and selected scientific libraries remain external runtime
requirements. A component check does not accept an application combination.

[Frontend](FRONTEND.md) documents navigation and browser checks.
[Headless backend](HEADLESS.md) documents installation and runtime limits.
[Release](RELEASE.md) separates source publication from package distribution.
