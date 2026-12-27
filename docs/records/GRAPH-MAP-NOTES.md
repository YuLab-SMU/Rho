# Unified smart-folding Activity map and background inquiry synthesis

On December 27, 2026, inspecting `Mouse-KO-DGE` and `City bike-share demand`
in a real browser exposed three product problems across the Graph views:

1. **Splitting meaning and execution across separate tabs created page sprawl.**
   Because inquiry turning points are derived directly from the recorded work
   and files on the Activity map, placing them in a separate `Inquiry web`
   canvas forced people to switch between two competing graphs of the same
   project.
2. **Flat raw layouts treated turning points and routine plumbing equally.**
   On `Mouse-KO-DGE`, 10 output files and 4 activities rendered as 22 heavy
   solid boxes fanning out 35 wires; routine setup/bookkeeping steps occupied
   the same visual weight as pivotal QC discoveries and model decisions.
3. **Opaque nested cards and `200%` physical magnification clashed with IDE chrome.**
   CSS scaling up to `2.0` blew 14 px card text up to 28 px solid bricks that
   duplicated the right-hand Inspector and drowned out the network topology.

## What changed

### 1. Background sub-agent synthesis (`src/graph/synthesizer.ts`)
- `GraphSynthesizer` and `project.graph.synthesize` (`effect: 'document'`,
  `agent: 'never'`, `local: true`, `paired: false`) distill completed project
  records (`<= 42 KiB` redacted Evidence Packet) in an isolated scratch
  directory (`stateDir/graph-synthesizer`, `mcpServers: []`), producing zero
  foreground conversations or project-root transcripts.
- Pure graph reads (`graph.read`, `project.graph.read`) remain bounded
  observations and start no runtime or model.
- Synthesized file paths and source node IDs are mechanically grounded against
  real project files and `WorkLayers` IDs before saving `data.web` and
  branch-level `MapNote`s into `graph-notes.json` through the shared
  `Documents` buffer (never overwriting unsaved drafts or manual notes).

### 2. One single unified Graph — no sub-page switcher (`src/graph/inquiry-binding.ts`, `src/layers-layout.ts`, `web/graph.tsx`, `web/graph-findings.tsx`)
- Removed both the separate `Inquiry web` tab and the `Findings | Activity map`
  heading switcher row so `Graph` is one single canvas with a single 42 px
  toolbar.
- Merged `Findings` verification capabilities (`ClaimEvidence`: consistency
  checks, `ColumnCheck`, JSON `FileChanges`, `RecordedFigure` before/after
  toggle, and pull-based `Open traced/matching/saved version` snapshot reader)
  directly into `ClaimCard` selection on the unified Graph, alongside a compact
  `Findings · N` toolbar jump-popover.
- `bindInquiryToLayers` binds synthesized discoveries (`anomaly`), choices
  (`decision`), conclusions (`finding`), and unresolved checks (`open`) directly
  onto their owning `WorkLayers` lines, activities, claims, and hero files.
- **Smart stretching vs. smart folding/stacking (`Smart fold` / `智能折叠`)**:
  - **Stretched**: Activities carrying a synthesized turning point stretch into
    milestone rows showing a semantic dot, human-readable title, and 1-line
    monospace metric/trade-off whisper; closed `LineCard`s on multi-line DAGs
    show their lead turning-point whisper and stage figure; up to 2 hero
    figures per line render compact thumbnails; unresolved checks appear as
    dashed **Open inquiry** cards at the foot of `Concluded`.
  - **Folded / stacked**: Consecutive routine activities collapse into a quiet
    `N routine steps` pill, and secondary output tables/files (`> 3` outputs)
    stack into layered role decks (`N result tables`, `N auxiliary outputs`)
    that fan out in place on click or via the toolbar `Smart fold` toggle.
  - Deep-linking or searching any stacked file or step (`focusedId`) unstacks
    and reveals it automatically.
- **Interactive pivot stepping & compact floating Inspector (`web/graph-inspector.tsx`, `web/graph.css`)**:
  - Replaced the floor-to-ceiling flex-column sidebar with an auto-height,
    frosted-glass floating HUD card (`position: absolute; top: 12px; right: 12px;
    width: 334px`) that promotes synthesized milestone summaries directly into
    the card header, folds raw file/step provenance into `<details>` accordions,
    supports `−` pill minimization, and pans right-side `Made`/`Concluded` nodes
    clear of the card.

### 3. Sub-agent enhanced narrative Timeline (`web/timeline.tsx`, `web/graph.tsx`)
- Added **`Pivots` (`转折`)** as the primary replay granularity alongside
  `Updates` (`更新`) and `All` (`全部`), stepping chronologically across
  synthesized discoveries, decisions, and findings.
- Overlaid semantic milestone pins on the collapsed scrubber bar, interactive
  turning-point chapter chips inside `.tl-dock-status` when resting, and
  collision-free milestone flag pills/dots with vertical stems and band-hover
  summaries inside the expanded multi-lane timeline.

### 4. Translucent matte visual language & `125%` zoom discipline (`web/graph.css`, `web/graph-text.ts`)
- Replaced heavy opaque outer frames and nested pill borders with an airy
  translucent line zone, backdrop-filtered matte nodes, 7 px semantic milestone
  dots, soft glare-tamed figure mats, de-collided inner wire labels, and a
  single-row toolbar.
- Capped `zoomLimits.max` at `1.25` (`125%`) so cards stay aligned with
  desktop workbench typography instead of magnifying into oversized billboards.

## Verification

- **Real-Agent trials (`DeepSeek Harness` · `deepseek-flash`)**:
  Verified on `Mouse-KO-DGE` (3 turning points, 2 stacked output decks, 1 open
  inquiry, `0` foreground conversations) and `City bike-share demand` (3-line
  DAG at `100%` native scale with 5 steppable turning points).
- **Automated & live browser checks**:
  `test/graph-inquiry-web.test.mjs`, `test/graph-map-notes.test.mjs`,
  `test/answer-readability.test.mjs`, `test/version-handoff.test.mjs`,
  `test/graph-continuity.test.mjs`, `test/i18n-workbench.test.mjs`,
  `test/web-style.test.mjs`, `test/operation-definitions.test.mjs`, and
  `test/contract-coverage.test.mjs` passed; live Chrome inspection in Dark and
  Light modes confirmed `0` node overlaps, `0` console errors, and `0` HTTP
  4xx/5xx responses.
