# Rho documentation

Start with [Status](STATUS.md) for the current implementation, verification and the
stage of each part. [Development](DEVELOPMENT.md) describes how work advances: each
stage produces a real result, and the next step comes from reviewing it.
[Frontend](FRONTEND.md) describes the rebuilt application and its actual capabilities.
Frontend plans, designs and guidance written before there were results to learn from
were withdrawn on 2026-10-25; Git keeps their history.

These files are also published as a site at <https://yulab-smu.top/Rho/docs/>. The site
is assembled from this directory by `scripts/docs-site.mjs`, which sorts each document
into Concepts, Reference or Records, rewrites its links and records the source file of
every page. `npm run docs:check` fails when a Markdown file here is neither published
nor explicitly withheld, so the two cannot drift apart. The
[documentation site episode](DOCS-SITE-EPISODE.md) records what was built and what was
observed.

## Code-derived guide

The following pages were organized from the current TypeScript, Rust, manifest, CLI and browser code in `Rho`, `Rho-core` and `Rho-plugins`. They are the entry point for understanding the running components, plugin connections, human and Agent usage paths, and plugin generation.

| Document | Purpose |
| --- | --- |
| [Code guide](CODE-GUIDE.md) | Reading order, vocabulary and the shared runtime model |
| [Code architecture](CODE-ARCHITECTURE.md) | Service startup, HTTP operations, state, authorization and Core boundary |
| [Plugin connections](CODE-PLUGIN-CONNECTIONS.md) | Built-in owners, independent extensions, UI entries and composition bindings |
| [Agent and person](CODE-AGENT-PERSON.md) | Browser, Rho-started conversations, external Agent connections and permissions |
| [Plugin authoring](CODE-PLUGIN-AUTHORING.md) | Independent plugin generation, UI extensions, built-in owners and checks |

| Document | Purpose |
| --- | --- |
| [From-scratch design requirements · v2](design/2026-10-26/index.html) / [PDF](../output/pdf/rho-design-handoff-2026-10-26.pdf) | Designer commission: separate application/project navigation, Studio, panoramic Graph, dynamic Agent experience, dedicated conversation component, plugin standards and cross-mode scenarios; current implementation is not the design target |
| [Notebook follow-up and 0.5.10](NOTEBOOK-FOLLOWUP-EPISODE.md) | Python arguments and imports, session-correct reruns, local/SSH/Studio checks, real Claude and Codex removal, repaired page and shell acceptances, and the selected npm version |
| [Rho 0.5.10 人类教程](RHO-0.5.10-TUTORIAL.md) | 从 Projects、Data、Code 和 Notebook，到 Results、Studio、Notes 和 Graph 的浏览器操作路径 |
| [Rho 0.5.11 教程笔记](RHO-0.5.11-TUTORIAL.md) | 一句提示词让 Agent 装好并配置 Rho，再到 Agent 的四步工具调用、共享 Notebook 与插件创作循环 |
| [Frontend](FRONTEND.md) | Project navigation, workspaces, Agent conversations and handoff, browser checks |
| [Seeing what a plugin looks like](PLUGIN-PICTURES-EPISODE.md) | Plugin kinds from declarations and linked commands, captured pictures of real views, live views on project files and the restyled third-party section; observations, checks and limits |
| [Layout checks in a real browser](SCREEN-CHECK-EPISODE.md) | `rho-screen-check`: a page at four widths, what the browser measures and the screenshots to read; the 404 found on the workspace's first load; checks and limits |
| [Home and project screens](HOME-PROJECT-EPISODE.md) | The 2026-10-27 pass over home, projects and the empty project: setup, observations, changes, checks and open gaps |
| [Project sidebar and Agent canvas](AGENT-CANVAS-EPISODE.md) | The sidebar's places, Sources browsing by kind, the one Agent entry and its page of what the Agent did, and the canvas that opens what it reads and changes; runs, owner changes, checks and limits |
| [One workspace and the Graph](GRAPH-EPISODE.md) | The person and the Agent in one workspace, and the Graph of what the Agent read, changed, ran and what changed while it ran; runs, checks and limits |
| [The Graph as linked levels](GRAPH-LAYERS-EPISODE.md) | The Graph as levels from the workspace's lines of work down to each recorded step, with statements in the notes tied to files and steps and no size cap; the PA14 records, a 25-conversation run, a real project of 16 conversations and its timeline, checks and limits |
| [OpenCode through the standard boundaries](OPENCODE-EPISODE.md) | A never-checked Agent joined by MCP, ACP and its own plugin events with no OpenCode code in Rho: what worked, the naming fix, the gaps in listing and observation, checks and limits |
| [What “this workspace” means](STUDIO-CONTEXT-EPISODE.md) | Per-message sending-tab context, empty Studio layout deletion and undo; the original project-directory misunderstanding and a real OpenCode run |
| [Continue any Agent session](SESSION-CONTINUITY-EPISODE.md) | One list of every Claude Code, Codex and Harness session in the folder, continued in Rho under its own ID wherever it started; held-elsewhere refusal and copies; the Agents tab; real Claude Code and Harness runs, checks and limits |
| [Connect your own Agent](AGENT-CONNECT-EPISODE.md) | One client-independent setup prompt, private project connection, observed calls, real-client and browser checks |
| [Agents and conversations](AGENT-PAGE-EPISODE.md) | The Agents tab (version, models by provider, Claude Code's own names, settings, default) and the conversations list with usage, export and a trash; runs, checks and limits |
| [The Agent panel](AGENT-PANEL-EPISODE.md) | The 2026-10-28 pass over the conversation window: work folded under each answer, the answer's type, the message box and usage line; runs, checks and limits |
| [Agent panel live activity](AGENT-UI-EPISODE.md) | Streaming replies, per-action rows, permission and plan treatment, Markdown and reading position; observations, checks and limits |
| [An Agent's edit beside unsaved text](DOCUMENTS-EPISODE.md) | Claude Code's native edit while a person has unsaved text in Studio: the fork observed, the owner merge and Studio's follow, the Documents hook that sends the Agent to the shared buffer, real runs, checks and limits |
| [Result review and retained evidence](REVIEW-EVIDENCE-EPISODE.md) | Immutable capture, version-bound human decisions, historical Graph, offline packages and observed trials |
| [Code, Markdown and runs in a project](CODE-MARKDOWN-EPISODE.md) | Python, R and a Markdown report in the test project: what Rho showed, highlighting by language through the Documents editor, then Markdown rendering and legible Agent runs |
| [Live sessions on a server](REMOTE-EPISODE.md) | R and Python run in a folder on a server reached with ssh: places, checks, the Servers view, copies of server files and a dropped connection; the episode on a disposable server, fixes and limits |
| [Skills map](SKILLS-MAP.md) | The canonical `SKILL.md` packages for Rho, Rho-plugins and project guidance, their owners, loading path and lifecycle |
| [Project skills](SKILLS-EPISODE.md) | How work is done in a project, kept as skills every Agent reads: recorded changes with author, reason and evidence, undo, edits outside Rho, the Skills page, and a case where the person's notes carried over to new Agents; runs, checks and limits |
| [Timeline events](TIMELINE-EVENTS-EPISODE.md) | Plugins hand the timeline who did what and when: the person's Notebook cells and Console commands in their own lane, an Agent's cells in its conversation's; the Notebook's name and what Agents take "the notebook" to mean |
| [Agent activity](AGENT-ACTIVITY.md) | Live Claude Code/dsh observations, errors, captured outputs, recovery and real-run evidence |
| [dsh-rho bundle](DSH-RHO-EPISODE.md) | Harness connected to the full existing Rho through MCP; shared Notebook, selected-row question handoff and reply, local installation and recovery; earlier embedded-view prototype retained |
| [Literature reproduction as an application test](LITERATURE-REPRO-EPISODE.md) | Five open-data papers reproduced through Rho 0.5.2 with R in the Notebook: what the screens showed, the 64-turn stop and its recovery, approval load, guessed resource paths and a conversation lost with its tab |
| [How variables relate in a script and in the Notebook](VARIABLE-FLOW-EPISODE.md) | What Data flow showed for small cells, a whole script, `source()` and `Rscript`; a script's flow read from its text beside its editor; each cell's and value's links to other cells; the redesign as a graph of values from data to results, and the meaning the code gives each value (`# means:` comments); checks and limits |
| [Python environments in the Notebook](PYTHON-ENV-EPISODE.md) | An Agent given work that needs packages the machine's Python lacks: five real runs and where they stopped, `interpreter` for `kernel.run`, the program each cell records, installs read in the Agent panel, checks and limits |
| [Documentation site](DOCS-SITE-EPISODE.md) | The landing page and documentation site published from `docs/`: assembly and link rewriting, VitePress build, what the screenshots showed, the two stale statements corrected, and the surfaces that must keep serving 0.4.0 desktop installs |
| [Conversation episode](CONVERSATION-EPISODE.md) | Conversations with Claude Code started in Rho, who holds a session's input, limits, real runs and their reviews |
| [Claude ACP episode](ACP-EPISODE.md) | Agent-owned ACP, real Westlake HPC multi-turn conversation, cancellation and recovery; legacy compatibility and limits |
| [Claude, Codex and external ACP](ACP-MULTI-AGENT-EPISODE.md) | Second Agent, external-client relay, shared workspace loops and installed Westlake HPC acceptance |
| [Base-R episode](BASE-R-EPISODE.md) | Real selected-row question, external Agent edit, result comparison and browser recovery; evidence, limits and the review that sets the next run |
| [What Rho-core earns](CORE-VALUE-EPISODE.md) | A real analysis run through plain tools, a 30-line convention and the Core CLI, plus two Agents on the same task: what Core costs, what only it can report, and which parts to keep, simplify or drop |
| [Third-party plugins](THIRD-PARTY-PLUGINS.md) | Create, install, develop, manage and contribute independent packages; optional sclet adapter |
| [Third-party episode](THIRD-PARTY-PLUGINS-EPISODE.md) | Real sclet analysis, package lifecycle, development and browser evidence |
| [Agent plugin episode](PLUGIN-AGENT-EPISODE.md) | One-sentence task-panel request, local Magpie DeepSeek run, generated package, runtime check and browser evidence |
| [Remote plugin markets](PLUGIN-MARKETS-EPISODE.md) | User-added indexes, keyword discovery, cached refresh failures and real public Git installation |
| [Figures](FIGURES-EPISODE.md) | Every ggplot a cell draws kept with marks bound to their rows: selecting in the Notebook and Plots view, asking the Agent, the Agent reading and pointing back |
| [Saved figures](SAVED-FIGURES-EPISODE.md) | A ggplot saved with `ggsave` is a figure of its file on the answer board, in Results & figures and in its cell, while the file keeps those bytes |
| [Drawn figures](DRAWN-FIGURES-EPISODE.md) | Base graphics pages (DESeq2's `plotMA`) and ComplexHeatmaps are figures: points bound to the session table they were drawn from, heatmap cells named by row, column and value |
| [Figure files](FIGURE-FILES-EPISODE.md) | Pages R code writes to files with `png()`, `pdf()` or `svg()` and `dev.off()` are figures of those files; base graphics bound through transforms, with a note when two layers place one column on different scales |
| [Python figures](PYTHON-FIGURES-EPISODE.md) | matplotlib and seaborn figures and `savefig` files are figures: points, lines and labels bound to session tables through transforms, heatmap cells bound to their matrix, mislabelled rows noted |
| [Script runs](SCRIPT-RUNS-EPISODE.md) | Agents ran their scripts from a shell because Rho asked for scripts that run without the session; they now run them in the Notebook session, where the figures the scripts save stay figures |
| [Plugin authoring](PLUGIN-AUTHORING.md) | Create, preview, check and select an independent UI extension |
| [DeepSeek Harness plugin](DEEPSEEK-HARNESS.md) | Install dsh-rho, open the full Rho from Harness, analyse in the shared Notebook and ask about a selected result |
| [magpie's frontend, studied](MAGPIE-FRONTEND-STUDY.md) | A reference project read in depth: a no-framework app shell, its click-and-scroll engine, plugin kernel, i18n and verification machinery, and candidate actions for Rho; it sets no design for Rho |
| [Architecture](ARCHITECTURE.md) | Source ownership, state and lifecycle boundaries |
| [Foundation repair and upgrade plan](FOUNDATION-REPAIR-PLAN.md) | Six work packages that turn the three-round installation, path, lifecycle, temporary-resource, host-coupling and observability findings into staged repair and migration work |
| [Foundation repair episode F0](FOUNDATION-REPAIR-EPISODE.md) | Disposable HOME and npm-prefix reproduction of installation, half-uninstall, legacy-state and host-residue findings |
| [Foundation repair implementation audit](FOUNDATION-REPAIR-AUDIT.md) | Requirement-by-requirement F0–F6 evidence, command coverage and platform/host limits |
| [Technology stack](TECHSTACK.md) | Libraries and runtimes used by the current implementation |
| [Roadmap](ROADMAP.md) | Product direction and the questions being worked on |
| [Headless backend](HEADLESS.md) | Installation, HTTP/SSE, Agent adapters, persistence and resource budgets |
| [Execution bridge](EXECUTION.md) | Core request identity, exit codes and Host lifetime |
| [Collaboration](COLLABORATION.md) | Conditional compositions, selections, feedback and recovery |
| [Development](DEVELOPMENT.md) | Stages, iterations, analyzing results, owner workflow and checks |
| [macOS 0.5.1 preview](PREVIEW-0.5.1.md) | Fixed unsigned artifact, selected components, installation, acceptance and limits |
| [0.5.2 on macOS and Linux](PLATFORMS-0.5.2-EPISODE.md) | One tarball with a Core per platform: Core's Unix repair, the Rosetta stall, the Linux Notebook and Open folder, installation on four systems, and what is unverified |
| [0.5.2 on Windows](WINDOWS-0.5.2-EPISODE.md) | Core with MSVC, a Host that outlives Rho and stops with its report, the Plugins on Windows, the Windows candidate installed and checked |
| [Windows setup from an Agent's shell](WINDOWS-SETUP-EPISODE.md) | Issues #112 and #113 checked on current main; the setup page's Windows steps run from Git Bash; a background start that returns, `rho --stop`, R without a `C.UTF-8` locale, the Overview's timeline and Core's line endings |
| [Windows: the terminal, its records and the Unix-only tests](WINDOWS-TERMINAL-EPISODE.md) | Issue #116: the terminal on Windows' own console host, Ctrl+C, exit codes and closing; command records under PowerShell and Git Bash and why cmd.exe has none; R reads while a cell runs; Rho's own Claude Code connection; npm batch-file shims and the stand-in tests; probes, real browser and real Claude Code runs, checks and limits |
| [Setup reports: Windows with Codex Desktop, a Linux sandbox and a security warning](INSTALL-FEEDBACK-EPISODE.md) | Issues #114 and #115 and Huorong's downloader flag traced to the page's PowerShell script; `--background`, `--status`, `--install-skill` and `--version`; npm, `PATH` and Node checks; the page followed again on macOS |
| [An outside Agent opens a folder with Rho and works in it](OUTSIDE-AGENT-EPISODE.md) | A WorkBuddy session read and replayed with parallel trials: `rho open` opens a folder where it is and says that Rho is a browser page, `rho tool` gives shell Agents Rho's tools, `.rho/README.md` and a reordered help send them there |
| [A WorkBuddy connector for Rho](WORKBUDDY-CONNECTOR-EPISODE.md) | What WorkBuddy did with Rho's servers, experts and skills, its agent core on the user's requests, and the CLI connector built for its open platform: `rho` from npm and a Skill for `rho open` and `rho tool` |
| [CI on three systems and npm](CI-EPISODE.md) | Cores built per platform, the suite on macOS, Linux and Windows, one candidate for four platforms installed on each, what the runners exposed, and publishing a tag to npm |
| [Packing 0.5.2](PACKAGE-0.5.2-EPISODE.md) | The 12 MB candidate without bundled Agent clients: what 0.5.1 carried, owner changes, a missing client named, offline installation, real Claude/Codex runs and open items |
| [Release](RELEASE.md) | Source publication and distribution |
| [Research positioning](https://github.com/YuLab-SMU/Rho-paper) | Shared work-state organization for long-running human–Agent work: plugin capabilities, material and view composition, continuity and evidence; the paper and its annotated positioning record live in the Rho-paper project (written in Chinese) |
| [M5 research evaluation pilot](M5-RESEARCH-PLAN.md) | 以内部 capability comparison 为起点，规划共享工作状态机制的 pilot、证据记录和进入 native workflow 对照的转段条件 |
| [Rho 面向生信科研的研究路线图](BIOSCI-RESEARCH-ROADMAP.md) | 按近期、中期、远期组织生信科研方向、组件职责、验证任务和 episode-level benchmark 调整 |

The following records retain their historical backend or component scope. They do
not impose layouts, colors or frontend process requirements:

| Record | Scope |
| --- | --- |
| [Backend plan](BACKEND-FIRST.md) | The original headless implementation packages |
| [Backend acceptance](BACKEND-ACCEPTANCE.md) | Selected installed backend composition and limits |
| [Extraction plan](PLUGIN-EXTRACTION.md) | Reusable component extraction |
| [Extraction acceptance](EXTRACTION-ACCEPTANCE.md) | Versioned public APIs and two R consumers |
| [Plugin split acceptance](PLUGIN-SPLIT-ACCEPTANCE.md) | Independent component packages |
| [Plugin boundary acceptance](PLUGIN-BOUNDARY-ACCEPTANCE.md) | Owner contracts and selected dependencies |
| [Collaboration acceptance](COLLABORATION-ACCEPTANCE.md) | Shared state, Agent replies and recovery |
| [Contract acceptance](CONTRACT-ACCEPTANCE.md) | Generated public contract checks |

Repository policies cover [contributions](../CONTRIBUTING.md), [privacy](../PRIVACY.md),
[security](../SECURITY.md) and [artifact trust](../CODE_SIGNING_POLICY.md).
Execution belongs to [Rho-core](https://github.com/YuLab-SMU/Rho-core); functional
component APIs belong to [Rho-plugins](https://github.com/YuLab-SMU/Rho-plugins).

- [External work views](EXTERNAL-WORK-EPISODE.md): one native session across Conversations, Graph, Console, the answer board and Studio; the real Harness mean-comparison episode and compatibility/recovery fixes.

- [External conversations episode](EXTERNAL-CONVERSATIONS-EPISODE.md): native Harness history, operations and exact result versions.

- [Figures episode](FIGURES-EPISODE.md): the built-in, package-independent figure capability in the Notebook and Agent workflow.
- [Saved figures episode](SAVED-FIGURES-EPISODE.md): figures saved with `ggsave` stay selectable on the answer board and in Results & figures.
- [Drawn figures episode](DRAWN-FIGURES-EPISODE.md): `plotMA` and a ComplexHeatmap selected, asked about and marked by the Agent.
- [Python figures episode](PYTHON-FIGURES-EPISODE.md): a PyDESeq2 volcano and a seaborn clustermap selected, asked about and marked by the Agent; the Westlake route refused, and why runs 2 and 3 left points unbound.
- [Figure files episode](FIGURE-FILES-EPISODE.md): `plotMA` and a heatmap saved with `png()` read, selected, asked about and marked by the Agent in the file view; a misplaced MA overlay noted and explained.
- [Script runs episode](SCRIPT-RUNS-EPISODE.md): why a figure file an Agent's script wrote ended as a picture, and the same prompts after the guidance asked for scripts to run in the session.
- [Semantic figures episode](SEMANTIC-FIGURES-EPISODE.md): native ggtree clade selection across layouts and enrichplot term/gene linking through an independently installed plugin.
