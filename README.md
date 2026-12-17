# Rho Research Workbench | Rho 研究工作台

**Rho 0.5.22 research-workflow edition** · Local-first workspace for connected research, analysis, collaboration and manuscript writing.

[简体中文](#简体中文) · [English](#english)

## 简体中文

### 项目简介

Rho Research Workbench 是基于 Rho 0.5.22 构建的研究工作台版本。它把研究目标、进度、资料、分析过程、结果、讨论和待解决问题连接到同一个项目工作区，让研究者与 AI Agent 能够围绕共享文件和明确的上下文持续协作。

研究流程直接进入 Rho 的对话、文件、Notes、Notebook 和工作区状态。它面向从构思与任务拆分，到分析、结果审阅、引用整理和终稿定位的连续工作。Rho 提供过程和文件的组织与衔接；研究设计、统计判断和科学结论仍需研究者核实。

本仓库发布的是包含本项目功能的源码。仅安装 npm 上游包 `@rho-workspace/rho` 不会得到本仓库的定制版本，请按下方源码方式构建和运行。

### 研究工作流

1. 在项目 Notes 中记录研究问题、目标、决策和下一步。
2. 从已完成的对话消息创建研究分支，把相互独立的问题交给不同分支处理；每个分支也可以继续创建子分支。
3. 在共享项目中使用脚本、表格、图形、文档和 Notebook 完成工作，并将分析产物保存在项目文件夹中。
4. 子分支提交结果摘要和文件引用，主分支审阅后决定是否纳入后续上下文。
5. 在 Notes 或 Markdown 中检索 Zotero 文献并插入引用，再从 Files 的 Manuscript 分类打开当前终稿。

### 主要功能

- **共享研究工作区**：项目对话、文件、代码、表格、图形、Notes 和 Notebook 在同一个本地 Web 界面中协同使用。
- **递归对话分支**：从已完成、失败或已停止的消息创建独立对话和 Agent 会话；分支最多 32 层，每个分支最多保留 16 个上下文快照。子分支可同步较新的父级上下文，并把结果交回父级审阅。父级最多保留 64 个结果交接。
- **结果交接与追踪**：交接记录结果摘要以及项目内文件的相对路径、SHA-256 和大小，不复制文件。每次交接最多引用 8 个普通文件，单个文件不超过 8 MiB；文件变化或缺失会使交接标记为过期。
- **Zotero 文献引用**：Notes 和 Markdown 编辑器可通过本机 Zotero MCP 搜索记录、选择已安装的 CSL 样式，并插入文内引用或参考文献表。默认 MCP 地址为 `http://127.0.0.1:23120/mcp`。
- **Manuscript 终稿入口**：在 Files 的 Manuscript 分类中，为每个项目选择项目目录或附加来源目录中的终稿。打开终稿时会跟随磁盘更新，并通过文档缓冲区保护未保存编辑与处理冲突。
- **中英文界面**：可在 **Settings & tools > Language / 语言** 切换英文和简体中文；界面翻译范围以当前版本实际提供的标签为准。

### 引用、同步与文件留存

Zotero 插入的引用和参考文献表是普通文本，不是 Word 中可更新的 Zotero 域；以后更换 CSL 样式或修改文献记录，不会自动重排已插入内容。提交前请检查文献元数据与排版。引用功能读取并格式化 Zotero 数据，不会修改 Zotero 文库。

分支各自保存对话历史和 Agent 会话，但共享项目文件、权限和正在运行的 Notebook。创建分支会建立 `research/branches/<conversation-id>/` 输出目录，不会复制一份独立项目或 Notebook。交接中的文件引用指向共享目录中的原文件。

创建新分支、选择 Manuscript 终稿或提交结果交接时，Rho 不会自动删除、移动或归档旧结果。旧文件通常仍在原路径；如果后续操作写入相同路径，原内容可能被覆盖。建议使用带日期或版本号的文件名，并通过 Git 或其他备份方式保留重要版本。对于 Manuscript 文档，干净缓冲区会跟随磁盘变化；可分离的编辑可合并；重叠的未保存编辑会保留并提示冲突。

### 依赖与边界

- **Node.js**：Rho 的运行时范围为 `>=22.22.0 <27`。当前固定的 `Rho-plugins` 源码包声明范围较窄（`>=22.22.0 <23`）；源码安装建议使用 Node 22.22.x，以避免 npm 引擎版本提示。
- **R**：仅在运行 R Notebook 或 R 分析时需要；对应 R 环境需安装 `jsonlite`。没有 R 时仍可使用文件、文档以及其他已配置的工具。
- **Zotero**：引用功能需要本机 Zotero 与 Zotero MCP 服务正在运行；如需更换地址，可设置 `RHO_ZOTERO_MCP_URL`，并保持为本机 loopback HTTP MCP 地址。
- **Codex ACP**：可选 Agent 后端；启动服务时可通过 `--agent-backend codex-acp` 选择。Agent 客户端本身需已安装并完成配置。
- **Rho Core**：源码 checkout 不包含预编译 Core。普通工作区和原生 Agent 工具可在没有 Core 的情况下启动；托管执行与 Host 活动记录需要单独提供匹配的 Core 二进制。

对话分支共享活动 Notebook 和项目文件，不提供运行环境隔离。交接审阅记录的是人的审阅决定，不代表科学有效性验证。引用插入是静态文本。Rho 不会替研究者证明分析可复现或结论正确。

### 从源码构建和运行

源码中的 `Rho` 与 `Rho-plugins` 使用同级目录布局；Rho 通过本地文件依赖使用 Plugins 仓库。当前 `components.json` 固定的 Plugins 提交为 `b3bb23ef3c3a9bacd6b057fed268474448c8974c`。 为使全新 checkout 也包含本版本的 Zotero 引用功能，本仓库附带对 Plugins 原生 Markdown owner 的源码补丁；`node scripts/setup/apply-plugins-patch.mjs` 会校验上游基线、补丁 SHA-256、工作区状态和目标文件树，然后直接更新同级 `Rho-plugins` checkout，不增加运行时适配层。

```powershell
mkdir rho-workbench-source
cd rho-workbench-source
git clone https://github.com/lineex/Rho-research-workbench.git Rho-research-workbench
git clone https://github.com/YuLab-SMU/Rho-plugins.git Rho-plugins
git -C Rho-plugins checkout b3bb23ef3c3a9bacd6b057fed268474448c8974c

cd Rho-plugins
npm ci
cd ..\Rho-research-workbench
node scripts/setup/apply-plugins-patch.mjs
npm ci
npm run build
```

构建后，可启动源码 Web 界面并指定项目与服务状态目录：

```powershell
npm run dev -- --root "D:\Rho\projects" --state-dir "D:\Rho\state" --open
```

也可直接通过构建后的 CLI 打开项目；按需替换路径和 Agent/Rscript 选项：

```powershell
node dist/cli.js open "D:\Rho\projects\my-study" --state-dir "D:\Rho\state" --root "D:\Rho\projects" --agent-backend codex-acp --rscript "C:\Program Files\R\R-4.6.0\bin\Rscript.exe"
```

Windows 上也可用 PowerShell 命令 `Rscript -e "if (!requireNamespace('jsonlite', quietly = TRUE)) install.packages('jsonlite', repos = 'https://cloud.r-project.org')"` 安装 R 端可选依赖。源码 checkout 不等于带 Core 的发布安装包；托管执行的 Core 配置见 [Headless backend](docs/HEADLESS.md)。

### 文档与开发检查

- [架构说明](docs/ARCHITECTURE.md)
- [递归对话分支](docs/CONVERSATION-BRANCHES.md)
- [Notes、Zotero 与 Manuscript](docs/WRITING.md)
- [运行与命令参考](docs/HEADLESS.md)
- [当前状态与已知边界](docs/STATUS.md)
- [完整文档目录](docs/README.md)

常用源码命令：`npm run build`、`npm run docs:check`、`npm run test:conversation-branches`。这些命令分别用于构建、检查文档站覆盖情况和运行对话分支测试；具体覆盖范围以各命令为准。

### 许可证

本项目采用 [GNU Affero General Public License v3.0 only](LICENSE)（AGPL-3.0-only）。

## English

### About

Rho Research Workbench is a research-workflow edition based on Rho 0.5.22. It connects research goals, progress, resources, analysis, results, discussion and open questions within one project workspace, so researchers and AI agents can continue work around shared files and explicit context.

Research workflows are integrated with Rho conversations, Files, Notes, Notebooks and workspace state. The workbench supports a continuous process from ideation and task decomposition through analysis, result review, citation management and locating the current manuscript. Rho organizes and connects work and artifacts; researchers remain responsible for validating study design, statistical decisions and scientific conclusions.

This repository contains the source for this customized edition. Installing the upstream npm package `@rho-workspace/rho` alone does not install the features in this repository. Build and run this source checkout as described below.

### Research workflow

1. Record research questions, goals, decisions and next steps in project Notes.
2. Create branches from settled conversation messages to separate lines of work; each branch can create child branches of its own.
3. Work with scripts, tables, figures, documents and Notebooks in the shared project, saving analysis artifacts in the project folder.
4. A child branch submits a result summary and file references. The parent reviews the handoff and decides whether to include it in future context.
5. Search Zotero and insert citations in Notes or Markdown, then open the current final draft from the Manuscript category in Files.

### Features

- **Shared research workspace**: project conversations, files, code, tables, figures, Notes and Notebooks work together in one local web interface.
- **Recursive conversation branches**: create a separate conversation and Agent session from a completed, failed or stopped message. Branches support up to 32 levels and 16 context snapshots per branch. A child can sync newer parent context and hand results back for review. A parent can retain up to 64 handoffs.
- **Traceable result handoffs**: a handoff records a summary and project-relative file paths, SHA-256 hashes and sizes; it does not copy files. Each handoff can reference up to eight regular files, each no larger than 8 MiB. Changed or missing files make a handoff stale.
- **Zotero citations**: Notes and Markdown editors can search records through the local Zotero MCP service, select an installed CSL style, and insert in-text citations or a bibliography. The default MCP endpoint is `http://127.0.0.1:23120/mcp`.
- **Manuscript entry point**: select a final manuscript from the project or an attached source folder for each project in the Manuscript category in Files. When open, the manuscript follows disk updates through the document buffer, which protects unsaved edits and reports conflicts.
- **Chinese and English interface**: switch between English and Simplified Chinese under **Settings & tools > Language / 语言**. Translation coverage follows the labels available in this version.

### Citations, synchronization and file retention

Zotero citations and bibliographies are inserted as plain text, not as live Zotero fields in Word. Changing the CSL style or editing a Zotero record does not automatically regenerate earlier insertions. Review bibliographic metadata and formatting before submission. Citation operations read and format Zotero data without modifying the Zotero library.

Branches have separate conversation histories and Agent sessions, but share project files, permissions and live Notebook sessions. Creating a branch adds an output directory at `research/branches/<conversation-id>/`; it does not create a separate project or Notebook. Handoff file references point to the original files in the shared project.

Creating a branch, selecting a Manuscript final draft or submitting a result handoff does not automatically delete, move or archive older results. Existing files generally remain at their current paths; a later write to the same path may replace existing content. Use dated or versioned filenames and Git or another backup method to preserve important revisions. For Manuscript documents, clean buffers follow disk changes, disjoint edits can merge, and overlapping unsaved edits are retained with a conflict notice.

### Requirements and boundaries

- **Node.js**: Rho runtime range is `>=22.22.0 <27`. The pinned `Rho-plugins` source package currently declares a narrower range (`>=22.22.0 <23`); Node 22.22.x is recommended for source installation to avoid npm engine warnings.
- **R**: required only for R Notebook cells or R analyses; install `jsonlite` in the selected R environment. Files, documents and other configured tools remain available without R.
- **Zotero**: citation features require Zotero and the local Zotero MCP service to be running. To change the endpoint, set `RHO_ZOTERO_MCP_URL` to a loopback HTTP MCP URL.
- **Codex ACP**: optional Agent backend, selected at service startup with `--agent-backend codex-acp`. The Agent client must already be installed and configured.
- **Rho Core**: source checkouts do not include a prebuilt Core binary. The workspace and native Agent tools can start without Core; managed execution and Host activity records require a separately supplied matching Core binary.

Branches share the active Notebook and project files, so they do not isolate runtime state. Handoff review records a human review decision; it does not validate scientific findings. Inserted citations are static text. Rho does not prove that an analysis is reproducible or that its conclusions are correct.

### Build and run from source

The Rho and Rho-plugins checkouts use a sibling-directory layout. Rho uses local file dependencies from the Plugins repository. The Plugins commit pinned by the current `components.json` is `b3bb23ef3c3a9bacd6b057fed268474448c8974c`. To reproduce this version's Zotero citation feature from a fresh checkout, this repository includes a source patch for the native Markdown owner in Plugins. `node scripts/setup/apply-plugins-patch.mjs` verifies the upstream base, patch SHA-256, worktree state and resulting tree, then updates the sibling `Rho-plugins` checkout directly; it adds no runtime adapter.

```powershell
mkdir rho-workbench-source
cd rho-workbench-source
git clone https://github.com/lineex/Rho-research-workbench.git Rho-research-workbench
git clone https://github.com/YuLab-SMU/Rho-plugins.git Rho-plugins
git -C Rho-plugins checkout b3bb23ef3c3a9bacd6b057fed268474448c8974c

cd Rho-plugins
npm ci
cd ..\Rho-research-workbench
node scripts/setup/apply-plugins-patch.mjs
npm ci
npm run build
```

After building, start the source web interface and select the project and service-state folders:

```powershell
npm run dev -- --root "D:\Rho\projects" --state-dir "D:\Rho\state" --open
```

You can also open a project directly with the built CLI; replace the paths and Agent/Rscript options as needed:

```powershell
node dist/cli.js open "D:\Rho\projects\my-study" --state-dir "D:\Rho\state" --root "D:\Rho\projects" --agent-backend codex-acp --rscript "C:\Program Files\R\R-4.6.0\bin\Rscript.exe"
```

On Windows, install the optional R dependency with `Rscript -e "if (!requireNamespace('jsonlite', quietly = TRUE)) install.packages('jsonlite', repos = 'https://cloud.r-project.org')"`. A source checkout is not a release installation with Core bundled. See [Headless backend](docs/HEADLESS.md) for managed execution setup.

### Documentation and development checks

- [Architecture](docs/ARCHITECTURE.md)
- [Recursive conversation branches](docs/CONVERSATION-BRANCHES.md)
- [Notes, Zotero and Manuscript](docs/WRITING.md)
- [Runtime and CLI reference](docs/HEADLESS.md)
- [Current status and known boundaries](docs/STATUS.md)
- [Documentation index](docs/README.md)

Common source commands: `npm run build`, `npm run docs:check` and `npm run test:conversation-branches`. They build the application, check documentation-site coverage and run the conversation-branch tests, respectively; consult each command for its precise scope.

### License

This project is licensed under the [GNU Affero General Public License v3.0 only](LICENSE) (AGPL-3.0-only).
