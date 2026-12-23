# Rho 使用教程：从一句话安装到共享工作区闭环

这篇教程把 **Agent 侧安装连接** 与 **浏览器侧协作分析** 合并为一条完整主线。你不需要记忆复杂命令行：安装、启动和连接交给已登录的 Agent 完成，人从项目页面开始，与 Agent 在同一个普通文件夹里共享数据、代码、Notebook、图表、笔记与工作图谱。

## 1. 先看清 Rho 的工作方式

Rho 是装在本机的一个 npm 包（`@rho-workspace/rho`），启动后在 `127.0.0.1` 提供本地服务与浏览器界面，没有远程账号、排队或服务端托管。

| 维度 | 传统软件 | Rho |
| --- | --- | --- |
| 安装配置 | 人查文档、装依赖、改配置 | 人给 Agent 一句话，Agent 检查环境、安装、启动、装 Skill 并连接项目 |
| 工作界面 | 人在软件里点，Agent 在独立聊天框里猜文件 | 人和 Agent 通过同一套项目操作共享文件、Notebook、表格、图表与笔记 |
| 权限边界 | 容易扩大全局权限 | Agent 保持原有工具与权限；Rho 仅按单个项目授权，不额外代理审批 |

准备工作只需三项：已登录的 Agent 客户端（如 Claude Code、Codex、OpenCode 或 DeepSeek Harness）、Node 22 系列（最低 22.22.3）、24 系列（最低 24.15.0）或 26 系列，以及本机安装 npm 包的权限。R 仅在执行 R 分析时需要；没有 R 时，服务、文档、Python Notebook、表格和图谱照常可用。

## 2. 一句话让 Agent 完成安装与配置

把下面这句话发给你的 Agent（中英文均可）：

```text
请阅读 https://yulab-smu.top/Rho/doc/setup.md 文档，按照步骤为我安装并配置 Rho。
```

对应英文：

```text
Read https://yulab-smu.top/Rho/doc/setup.md and follow its steps to install and configure Rho for me.
```

Agent 会按 [SETUP.md](../SETUP.md) 依次完成：检查 Node/npm 与已有服务 → 安装 `@rho-workspace/rho` → 在 `~/.rho`（自动接管已有 `~/Rho/projects`）后台启动服务并复制示例项目 → 运行 `rho --install-skill` 安装随包 Skill → 连接示例项目并汇报浏览器地址与缺失依赖。

### 装完后的 5 项复核

可以让 Agent 逐条回报结果，确保环境真正可用：

| # | 核对项 | 合格表现 |
| --- | --- | --- |
| 1 | 版本 | `rho --version` 与 `npm view @rho-workspace/rho version` 一致 |
| 2 | 服务状态 | `rho --status` 显示 `running: true` 且 `answers: 200` |
| 3 | 浏览器页面 | 打开 `http://127.0.0.1:...` 能看到示例项目 |
| 4 | 随包 Skill | `rho --install-skill` 输出包含 `"name": "rho"` 与写入路径 |
| 5 | MCP 连接 | **在新建或重载的 Agent 会话中**，`rho_index` 实际返回成功结果（`claude mcp list` 仅说明配置存在，不代表已连通） |

### 选择协作位置

无论在哪里发起对话，双方看到的都是同一个项目状态：

- **Rho 的 Agent 面板**：直接在浏览器侧边栏发起或继续会话，适合边看图、表和代码边追问。
- **你自己的 Agent 客户端**：在终端/编辑器里继续工作，执行 `rho open <项目文件夹>` 打开项目页面，执行 `rho connect <项目文件夹> --as NAME` 为该项目生成单项目授权与 MCP 配置（或通过 shell 使用 `rho tool ...`）。

## 3. 浏览器完整工作流（人视角）

在浏览器里打开任意项目后，左侧导航提供五个核心区域：**Projects**（切换项目）、**Sources**（按 Data / Code / Results & figures / Notes 分类浏览）、**Studio**（多视图同屏工作区）、**Notes**（共享 `project-notes.md`）与 **Graph**（可追溯的工作图谱）。

建议按以下 7 步走通一次完整分析：

1. **立住问题**：先看 Overview 与 `project-notes.md`，明确本次要回答的具体问题与数据范围。
2. **检查原始数据（Data）**：点击数据表（如 CSV）核对行数、列名、分组和异常值，先读懂输入再进入运行。
3. **阅读代码与数据流（Code）**：打开 R 或 Python 脚本，可展开侧边 **Data flow**（纯静态文本解析，不执行代码）查看变量与输入输出文件的依赖关系；**Run** 执行当前选区或语句，**Explore in R / Python** 将整脚本送入 Notebook。
4. **把输入带进 Notebook**：在数据表上方点击 R 或 Python，Rho 会在共享 Notebook 中启动会话并生成加载数据的 cell。每个 cell 记录代码、实时输出、运行时间、变量变化与触发者（**You** 或 Agent）。一个项目可创建多个 Notebook，点击标签旁铅笔图标可重命名，且 Overview、时间线与 Workspace 会同步该名称。
5. **运行脚本并复核结果（Results & figures）**：执行脚本后，查看生成的汇总表与图表。由 Notebook 会话绘制或保存的 ggplot / base R / matplotlib / seaborn 图形会保留图形元素与数据行的绑定；在图上点击或框选数据点即可定位对应数据行并向 Agent 提问。
6. **用 Studio 组合同屏上下文**：把脚本、Notebook、原始数据、结果表和图表组合到同一个 Workspace 中，并可在右侧固定打开 **Notes** 面板。关闭 tab 或 Workspace 只释放视图，不会删除项目文件、Notebook 记录或结果。

![五视图 Studio：代码、Notebook、数据表与 Project notes](assets/studio-five-views.png)

7. **用 Graph 回看完整轨迹**：切换到 **Graph**，可按「工作线 → 会话（Talk）→ 提问/活动 → 具体步骤」逐层展开，同时在底部时间线中回看人类与 Agent 的全部操作、文件触达依据及笔记结论的反向溯源。

## 4. Agent 侧工作流：四步工具调用与工作纪律

Rho 为 Agent 暴露统一的分层 MCP 工具（通过 `rho --mcp` 或命令行 `rho tool`），调用顺序固定为四步：

| 步骤 | 工具 | 作用 |
| --- | --- | --- |
| 1 | `rho_index` | 发现当前项目授权内的能力分组与 `catalogRef` |
| 2 | `rho_resolve` | 按需读取目标操作的 Skill 规范与输入契约（`contractRef`）；注意结果可能分页，有 `next` 时需带 `cursor` 与 `knownRefs` 继续翻页 |
| 3 | `rho_call` | 带 `contractRef` 调用操作；写操作携带稳定 `changeId` 保证幂等，丢回复时先观察原状态，不换新 `changeId` 重跑 |
| 4 | `rho_read` | 当响应超过 16 KiB 返回 `result.ref` 时，按给出的 `path` 分页读取 |

此外，在已授权 `graph.read` 的连接中，Agent 可通过 `rho_graph_read`（或 `rho graph digest|read`）对称回读项目的分层工作图谱，直接定位当前工作线、有效版本与失效结论，无需重新扫描整个目录。

### 让 Agent 守住的五条分析纪律

这些规则随包内置在 `rho.analysis-run` Skill 中：

1. **先读再动**：先读 `README.md`、`project-notes.md` 与项目 `.claude/skills/`，先更新 notes 章节再开始计算。
2. **在共享 Notebook 中运行**：用 `kernel.run` 而不是私下 `python3 -c` / `Rscript -e`，让人和图谱都能看到每一步代码、输出与可交互图表。
3. **复用会话、打印摘要**：一次加载数据并在会话中复用；用 `kernel.inspect` 检查对象而不是反复新增 cell，避免打印数千行原始文本。
4. **合理设置 `waitMs`、不空等**：为耗时步骤给出足够等待时间；若 cell 仍在运行，如实回报运行状态，不在“等待回调”中空转结束回合。
5. **结果落盘、诚实汇报**：图表和结果及时写入 `results/` 并登记进 notes，明确说明已完成范围与尚未验证的限制。

### 交给 Agent 创建独立 Rho 插件

如果你需要为项目新增独立操作或展示面板，可以让 Agent 走独立扩展通道（详情见 [THIRD-PARTY-PLUGINS.md](THIRD-PARTY-PLUGINS.md) 与 [代码导读：插件开发](code-guide/CODE-PLUGIN-AUTHORING.md)）：

```sh
rho plugin create ./my-panel --id my-panel
rho plugin check ./my-panel
rho plugin dev ./my-panel
```

> **注意区分格式**：Rho 独立插件使用 `rho-plugin.json`、`host.mjs`、`view.html` 与 `SKILL.md`；Claude Code 的 `.claude-plugin` 或 `.claude/skills` 不会注册为 Rho 扩展。

## 5. 边界、风险与常见问题

- **仅限本机回环**：服务绑定 `127.0.0.1`；远程机器需通过 SSH 端口转发访问，切勿把回环地址或 `--pair` 一次性链接公开发布。
- **凭据只报路径**：`connection.json`、`agent-*.json` 与 `--pair` 链接均为凭据，只说明路径，不要粘贴内容进聊天或提交到 Git。
- **独立插件属于本机原生代码**：只安装可信来源；安装过程默认跳过 npm lifecycle scripts。
- **服务重启与会话续接**：正常重启支持通过会话守护保持本地 R/Python 会话存活（`rho --stop --stop-sessions` 会在结束前为可保存的会话写检查点）；升级或停止他人正在使用的服务前应先确认。
- **`rho tool` 报项目未登记**：命令行调用 `rho tool` 时需在已打开的项目目录执行，或显式传入 `--project <FOLDER>`。
- **首页或接口返回 409（`The operation could not be confirmed`）**：不要盲目重复写操作；先运行 `rho --status` 并检查状态目录中的 `rho.log`，确认长期服务是在持久终端或 `--background` 模式下运行，而不是被一次性子 shell 退出时一并终止。
- **版本以 npm 为准**：最新稳定版以 `npm view @rho-workspace/rho version` 为准；GitHub Releases 的早期 0.4.0 条目属于旧桌面包时期。
