# Rho documentation

Start with [Status](STATUS.md) for current behavior, verification and open work, or [Tutorial](TUTORIAL.md) for an end-to-end Agent + browser walkthrough.

These files are assembled into <https://yulab-smu.top/Rho/docs/> by `scripts/site/docs-site.mjs`. Run `npm run docs:build && npm run docs:check` to verify coverage and links.

## Core reference & product specs

| Document | Purpose |
| --- | --- |
| [Status](STATUS.md) | Current implementation, verification state and open work |
| [Tutorial](TUTORIAL.md) | End-to-end Chinese tutorial: Agent setup, 4-step MCP workflow and browser Studio/Notebook/Graph loop |
| [Frontend](FRONTEND.md) | Browser application: navigation, Studio, Notebook, Figures, Graph and checks |
| [Headless backend](HEADLESS.md) | Installation, CLI, HTTP/SSE contracts, Agent adapters, persistence and resource budgets |
| [Architecture](ARCHITECTURE.md) | Repository ownership, interaction model, state/lifecycle boundaries and resource limits |
| [Collaboration](COLLABORATION.md) | Conditional compositions, selections, feedback and recovery |
| [Execution bridge](EXECUTION.md) | Core request identity, exit codes and Host lifetime |
| [Technology stack](TECHSTACK.md) | Libraries and runtimes used by the current implementation |
| [Development](DEVELOPMENT.md) | Staged episode-driven workflow, owner boundaries and verification |
| [Roadmap](ROADMAP.md) | Product direction and open questions |
| [Release](RELEASE.md) | Source publication, npm delivery and signed-release boundary |
| [Skills map](SKILLS-MAP.md) | Canonical `SKILL.md` packages for Rho, plugins, projects and servers |
| [Agent activity](AGENT-ACTIVITY.md) | Core Host activity observations, output snapshots and limits |
| [Plugin authoring](PLUGIN-AUTHORING.md) | Compiled React UI extensions (`rho-ui`) over existing capabilities |
| [Third-party plugins](THIRD-PARTY-PLUGINS.md) | Independent runtime plugins (`rho plugin`), HTML views and remote markets |
| [DeepSeek Harness plugin](DEEPSEEK-HARNESS.md) | Installing and operating the `dsh-rho` adapter with Harness |

## Code-derived guide (`docs/code-guide/`, Chinese)

Organized directly from the `Rho`, `Rho-core` and `Rho-plugins` source tree for navigating runtime code paths:

| Document | Purpose |
| --- | --- |
| [Code guide](code-guide/CODE-GUIDE.md) | Reading order, vocabulary and shared runtime model |
| [Code architecture](code-guide/CODE-ARCHITECTURE.md) | Service startup, HTTP operations, state, authorization and Core boundary |
| [Plugin connections](code-guide/CODE-PLUGIN-CONNECTIONS.md) | Built-in owners, independent extensions, UI entries and composition bindings |
| [Agent and person](code-guide/CODE-AGENT-PERSON.md) | Browser, Rho-started conversations, external Agent connections and permissions |
| [Plugin authoring](code-guide/CODE-PLUGIN-AUTHORING.md) | Independent plugin generation, UI extensions, built-in owners and checks |

## Technical reports

| Document | Purpose |
| --- | --- |
| [Layered Work Graph v2 reports](reports/layered-work-graph/README.md) | Six-part architecture, protocol, clustering/provenance model and systematic rebuild report |
| [Foundation upgrade plan](reports/foundation-upgrade/README.md) | Measured problems in notifications, operation rules, scheduling and storage, with staged steps and the SQLite design (in Chinese; not implemented) |

Scientific evaluation plans, literature evaluation packages, benchmark orchestrators and parallel trial harnesses live in the dedicated sibling repository `../Rho-research` (paired with manuscripts in [Rho-paper](https://github.com/YuLab-SMU/Rho-paper)).

## Selected milestone records (`docs/records/`)

Earlier per-iteration episodes, withdrawn design commissions and superseded acceptance logs remain in Git history; the working tree retains only enduring baseline records:

| Record | Scope |
| --- | --- |
| [Architecture closeout](records/ARCHITECTURE-CLOSEOUT.md) | Original findings, installed handoffs, regression coverage and release limits |
| [Recovery and evidence after 0.5.32](records/RECOVERY-AND-EVIDENCE.md) | Interrupted writes, reattachment, competing readers and retention costs |
| [Backend acceptance 0.1](records/BACKEND-ACCEPTANCE.md) | Initial headless backend acceptance boundary and limits |
| [Base-R episode](records/BASE-R-EPISODE.md) | Canonical integrated flow: anchored question, external edit, comparison and recovery |
| [CI and npm delivery](records/CI-EPISODE.md) | Cross-platform CI matrix, offline installs and npm Trusted Publishing |
| [Literature reproduction](records/LITERATURE-REPRO-EPISODE.md) | Five open-data papers reproduced in the shared Notebook |
| [Graph as linked levels](records/GRAPH-LAYERS-EPISODE.md) | Multi-level Graph folding and timeline foundation preceding v2.0 |

Repository policies cover [contributions](../CONTRIBUTING.md), [privacy](../PRIVACY.md), [security](../SECURITY.md) and [artifact trust](../CODE_SIGNING_POLICY.md). Execution belongs to [Rho-core](https://github.com/YuLab-SMU/Rho-core); functional component APIs belong to [Rho-plugins](https://github.com/YuLab-SMU/Rho-plugins); scientific paper experiments and evaluation harnesses belong to `../Rho-research`; the research paper and related-work positioning belong to [Rho-paper](https://github.com/YuLab-SMU/Rho-paper).
