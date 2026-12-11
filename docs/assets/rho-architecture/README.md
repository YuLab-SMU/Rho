# Rho architecture line drawings

These diagrams use black lines, white space and gray fills to show Rho's architecture from broad to detailed views. They are generated from [scripts/site/generate-architecture-diagrams.mjs](../../scripts/site/generate-architecture-diagrams.mjs), so labels and geometry stay editable as SVG.

## Reading order

1. [00-overview.svg](00-overview.svg) gives the broad architecture.
2. [10-rho-container.svg](10-rho-container.svg), [20-rho-plugins.svg](20-rho-plugins.svg) and [30-rho-core.svg](30-rho-core.svg) give one coarse view per owner.
3. [11-rho-container-expanded.svg](11-rho-container-expanded.svg), [21-rho-plugins-expanded.svg](21-rho-plugins-expanded.svg) and [31-rho-core-expanded.svg](31-rho-core-expanded.svg) expand each module.
4. [40-shared-work-state.svg](40-shared-work-state.svg) follows continuity across modules.

## Boundary used in the drawings

- **Rho** selects and assembles components, owns application layout, shared interaction and the local service boundary.
- **Rho-plugins** owns functional behavior, native conditions, resources, results, checks and optional entries such as CLI, Skills, MCP and UI.
- **Rho-core** is optional. It owns managed execution and retained activity observations through its public CLI. Native Agent work keeps its own identity, permissions and process lifetime.
- **Shared work state** connects goals, progress, resources, actions, results and open questions without introducing a global scientific revision.

The diagrams are intentionally conceptual. They reflect the current architecture boundary and do not claim that every owner, view or native runtime is present in every composition.
