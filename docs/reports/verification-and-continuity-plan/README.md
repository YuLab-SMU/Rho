# Rho 证据链传播、认知决策图谱 V2 与工作成果连续性：模块化并行开发总计划

**基线版本**：`Rho 0.5.50` · `Rho-plugins 13149d22` · `Rho-core 19b7ed71` · `Rho-research 9ad1d49`  
**维护模式**：Agent 动态模块化维护（单工作包独立状态卡 `cards/WP-*.md` + 零依赖编排校验器 `track.mjs` + 波次门禁汇总看板 `STATUS-BOARD.md`）

---

## 1. 为什么把三份方案收拢为同一套工程底座

三份前期方案分别从**底层证据核对与版本传播**、**原画布认知与决策检查器（V2）**、**成果交付与跨分栏核查连续性**切入，但它们在生产源码里共同收敛于同一条核心链路：

$$\text{方法取舍 (Choice)} \longrightarrow \text{受管/原生执行与声明参数 (Execution)} \longrightarrow \text{带版本资源与图元 (Resource@v)} \longrightarrow \text{显式作用域与覆盖边界的判断 (Scoped Claim)} \longrightarrow \text{人机交接、质疑与续做 (Handoff \& Continuation)}$$

如果把三份方案拆给不同 Agent 各自独立推进，会在 **5 处共享模块**发生正面冲突或重复造轮子；统一收口后，不仅彻底消除了语义分叉，还能拆出 **4–5 路无文件锁冲突的并行工作流（Git Worktrees）**：

| 跨方案交叉点 | 三份方案原本各自的要求 | 统一后的单一契约与所有权边界 |
| :--- | :--- | :--- |
| **1. `Claim` / `Choice` 身份与引用结构**<br>(`notes-meaning.ts`, `notes-ledger.ts`, `claims-ledger.ts`) | **方案一**：拆开三层文件关联（背景/显式引用/核对目标），补齐 `Choice` 替代边穿透另存新表；<br>**方案二**：限定项目内唯一 `claimId`，主项与 `alternatives` 分离各自 `links`，跨进程可核对原句选择器。 | 在 **`WP-06`** 一次性落定 **Claim/Choice V2 结构**：项目作用域 `claimId` + 可还原选择器 + `sectionContextPaths / citedPaths / checkedTargets` 三层引用 + `Choice` 分项独立 `links` 与 `supersedes` 替代状态。 |
| **2. `FindingCheck` 范围、部分覆盖与精确失效**<br>(`finding-check.ts`, `service.ts`, `synthesizer.ts`) | **方案一**：三级数值匹配（`exact/rounded/conflict`）、显式前缀（`@rows/@col/@param`）、四态诚实表达；<br>**方案二**：修复 `claimsRevisionSig/checkSig` 漏报上游变更与误报末尾注释、单车案例“只证一半”部分覆盖、以及 `filter` 列试算依赖声明。 | **`WP-09`** 输出带 `matchKind`、`dependedFields` 与子句覆盖边界的四态 `FindingCheck`；**`WP-11`** 以**逐条判断实际证据依赖版本**替代整份 `notesSha256` 粗粒度失效，并在模型调用前执行权限交集裁剪。 |
| **3. `plugin-tables` 纯计算内核与聚焦视图**<br>(`plugins/tables/src/*`, `table-profile.ts`, `previews.ts`) | **方案一**：抽离零写盘副作用的列分布画像与双版本跃迁纯函数 `diffTableSnapshots`；<br>**方案三**：新增非破坏性 `focusColumns` 与 `sort` 视图属性，打通工作台与概览前 8 列预览。 | 在 `Rho-plugins` 内拆为**零文件重叠**的两路：**`WP-04`** 负责无 DOM 纯计算内核（`profile-diff.ts` + `index.ts`），**`WP-05`** 负责表格视图聚焦列（`focus-columns.ts` + `contract.ts` + `ui.tsx`）。 |
| **4. 概览看板、认知检查器与回答处置状态机**<br>(`answer-board.tsx`, `graph-inspector.tsx`, `perspective.ts`) | **方案一**：四栏接手影响分诊（`Conflicts / Affected / Incomplete / Intact`）+ 行内 `旧值 → 新值` 胶囊；<br>**方案二**：保留统一 `WorkLayers` 画布，在 Inspector 做只读列试算与前提/改稿分级质疑；修复 `conversation.decide` 点击前改文件漏判与退回后发消息失败状态分离；<br>**方案三**：概览首屏呈现主成果与决定性限制，不重复堆砌聊天全文。 | 按状态所有者拆成并行三包：**`WP-14`** 负责服务端与图谱四栏分诊投影及证据胶囊；**`WP-15`** 负责延迟加载包内的认知检查器与列试算；**`WP-16`** 负责 `AnswerBoard` 回答处置与跟进消息独立请求身份恢复。 |
| **5. 会话写作指引与共享笔记回执预算**<br>(`driver.ts`, `project-notes.ts`, `notes-append.ts`) | **方案一**：保护未保存缓冲区的 `notes.append` 内存纯函数核对回执 + 会话归属 `evaluateStopCheck`；<br>**方案二**：Agent 最小维护纪律（禁止为消红标篡改报告数字、仅在真实分叉写备选）；<br>**方案三**：同时覆盖 `notesInstructions` 与 `staticNotesInstructions` 两条路径，严守 `<= 2,600 B` 预算。 | **`WP-08`** 统一审计两条会话指引路径（212 B 核心要求入常驻指引，全部 8 种配置严控 `<= 2,600 B`，细则入 `rho.clear-writing`）；**`WP-12`** 独立改造 `notes-append.ts` 与 `graph/cli.ts`。 |

---

## 2. 刚性架构红线与工程预算门禁（所有并行 Agent 必守）

任何工作包的实现与验收不得突破 [Rho AGENTS.md](../../../AGENTS.md)、[Architecture](../../ARCHITECTURE.md)、[Development](../../DEVELOPMENT.md) 与 [Rho-plugins AGENTS.md](../../../../Rho-plugins/AGENTS.md) 中的固定边界：

1. **单一写入所有者，零独立论证数据库**：撤销 V1 的 `insight.*` 与 `rho/insights/*.json`；认知图谱、四栏分诊与版本跃迁全部建立在已有项目笔记、账本、便签、资源快照与 `conversation.decide` 之上。`.rho/cache/work-graph.sqlite` 保持随时可删、100% 确定性重建的只读派生定位。
2. **只读有界观察，零运行时唤醒**：`graph.read`、表格快照对比、概览预览、PDF 页码核查与 Inspector 列试算**绝不启动或恢复** Core Host、R/Python 内核、PTY 终端或模型合成任务。
3. **单一逻辑未保存缓冲区与独立请求身份**：跨分栏移动、重载恢复与 `notes.append` 核对必须保护人类在 Studio 中的未保存编辑与 Undo 历史；`conversation.decide` 与 `conversation.send`、以及 Core 受管请求在传输结果未知时必须以原请求标识查证，**严禁静默生成新身份重跑**。
4. **认识论诚实与越界禁令**：执行完成、产物字节完整、领域核对与模型解释四类事实严格分开；只陈述可证明的观察事实（如“48 个样本由非零变为 0”“总量图未区分会员身份”），**严禁输出“实锤代码写死”“实锤预处理洗掉信号”等越界因果断言**；先按共同权限裁剪来源，再生成文本或下发投影。
5. **硬性工程预算门禁**：
   - **WebUI 首包预算**（`npm run check:pack`）：当前 `initial = 743.7 / 750 KiB`、`gzip = 245.1 / 250 KiB`（余量仅 `6.3 KiB` / `4.9 KiB`）。新增认知检查器与试算逻辑必须留在延迟加载的 Graph 分包（`web/shell-views.tsx`），严禁挤入首包。
   - **代码规模与复杂度门禁**（`npm run check:engineering`）：跨 `Rho` 与 `Rho-plugins` 保持 `> 800` 行函数为 **0**；避免受监控大文件（如 `src/graph/service.ts`、`web/graph.tsx`）膨胀，新增逻辑优先拆为内聚纯模块。
   - **Agent 上下文预算**：7 项 MCP 工具定义序列化合计 `<= 4,500 B`（本计划不新增顶层 MCP 工具定义）；`notesInstructions` 与 `staticNotesInstructions` 在全部 8 种配置下 `<= 2,600 B`；`rho_graph_read(overview)` 默认响应 `<= 4,096 B`。
   - **构建并发禁令**：涉及 `Rho-core`（`WP-03`）时，**严禁并发运行 Cargo 构建或测试**；WebUI 新增文案一律英文入源码、中文入 `web/i18n/workbench-zh-CN.ts`（插件入 `@rho-workspace/plugin-contracts` 的 `zh-CN.ts`）。

---

## 3. 三份原始方案 → 模块化工作包 100% 追溯矩阵

| 来源方案与章节 | 核心事项 | 落位赛道 | 工作包 ID |
| :--- | :--- | :--- | :--- |
| **方案一 · 第 1 层** | 精确十进制/科学计数法/`-0.0` 归零 + `exact/rounded/conflict` 三级数值匹配 | [T1](tracks/T1-contracts-and-table-kernel.md) | [WP-01](cards/WP-01-isomorphic-numeric-semantics.md) |
| **方案一 · 第 1 层** | `Claim` 三层引用拆分（`sectionContextPaths / citedPaths / checkedTargets`）与 `hash.ts` 迁移守卫 | [T2](tracks/T2-claim-identity-invalidation-and-choice-graph.md) | [WP-06](cards/WP-06-claim-identity-citations-and-choice-supersession.md) |
| **方案一 · 第 1 层** | `[check]` 默认行内列语义 + `@rows/@col/@param` 显式前缀 + 四态诚实核对表达 | [T2](tracks/T2-claim-identity-invalidation-and-choice-graph.md) | [WP-09](cards/WP-09-scoped-finding-check-and-partial-coverage.md) |
| **方案一 · 第 2 层** | `plugin-tables` 零副作用有界列画像与 `diffTableSnapshots`（诚实主键策略 + 分布跃迁） | [T1](tracks/T1-contracts-and-table-kernel.md) | [WP-04](cards/WP-04-pure-table-profile-and-diff-kernel.md) |
| **方案一 · 第 2 层** | 图谱冷读自动为 `stale` 结论挂载 `boundVersion → current` 双版本跃迁摘要 | [T2](tracks/T2-claim-identity-invalidation-and-choice-graph.md) | [WP-10](cards/WP-10-cold-read-table-transition-summaries.md) |
| **方案一 · 第 3 层** | `Choice` 生命周期与替代边（`choice-superseded` 穿透另存新表的假新鲜） | [T2](tracks/T2-claim-identity-invalidation-and-choice-graph.md) | [WP-06](cards/WP-06-claim-identity-citations-and-choice-supersession.md) |
| **方案一 · 第 3 层** | 接手者四栏影响分诊（`Overview` & `rho_graph_read` 对称）+ 行内 `旧值 → 新值` 证据胶囊 | [T3](tracks/T3-cognitive-inspector-triage-and-decisions.md) | [WP-14](cards/WP-14-four-column-triage-and-inline-capsules.md) |
| **方案一 · 第 3 层** | 保护未保存缓冲区的 `notes.append` 核对回执 + 当前 `runningConvId` 归属 `evaluateStopCheck` | [T5](tracks/T5-agent-writing-notes-feedback-and-offline-verify.md) | [WP-12](cards/WP-12-buffer-safe-notes-append-and-stop-check.md) |
| **方案一 · 第 4 层** | R/Python 单一定值字面量参数核对 + `rho.figure/1` `bound === 'mark'` 图层核对（其余诚实报 `unknown`） | [T2](tracks/T2-claim-identity-invalidation-and-choice-graph.md) | [WP-09](cards/WP-09-scoped-finding-check-and-partial-coverage.md) |
| **方案一 · 第 4 层** | 现有分支/多版本结果对照（明示未隔离共享文件）+ 双导出共用 `rho --verify-evidence` 离线复核 | [T5](tracks/T5-agent-writing-notes-feedback-and-offline-verify.md) | [WP-17](cards/WP-17-branch-comparison-and-offline-verifier.md) |
| **方案一 · 独立轨道** | macOS Unix Socket 103 字节上限（`Rho-core` `ipc_unix.rs` + `Rho` `bridge.ts`） | [T7](tracks/T7-independent-infrastructure-and-isolation.md) | [WP-03](cards/WP-03-short-unix-socket-bridge.md) |
| **方案一 · 独立轨道** | 远期真正的文件系统 CoW / 子进程组 / 远程会话级受控执行隔离环境 | [T7](tracks/T7-independent-infrastructure-and-isolation.md) | [WP-19](cards/WP-19-execution-isolation-and-persistent-edges-rnd.md) |
| **方案一 · 方法论** | 动工前 A/B/C 三类结构（PDAC / E2 另存新表 / 干净对照）现状基线走查与五态跃迁验收矩阵 | [T6](tracks/T6-baseline-walkthroughs-and-empirical-evaluation.md) | [WP-00](cards/WP-00-baseline-handoff-walkthrough.md), [WP-18](cards/WP-18-blind-agent-trials-and-researcher-study.md) |
| **方案二 · P0 (02–03)** | 项目作用域唯一身份、`Choice` 分项 `links`、移除解析/绑定兜底抢占（歧义零误绑、明确弃权） | [T2](tracks/T2-claim-identity-invalidation-and-choice-graph.md) | [WP-06](cards/WP-06-claim-identity-citations-and-choice-supersession.md), [WP-11](cards/WP-11-synthesis-abstention-invalidation-and-clipping.md) |
| **方案二 · P0 (04, 08)** | 逐条判断实际证据依赖签名失效（修 `daily.csv` 漏报与末尾注释误报）+ 生成前共同权限裁剪 | [T2](tracks/T2-claim-identity-invalidation-and-choice-graph.md) | [WP-11](cards/WP-11-synthesis-abstention-invalidation-and-clipping.md) |
| **方案二 · P0/P1 (08)** | 单车案例“出处精确 vs 证据充分”分离（部分子句覆盖表达 + 图完整 `revision` 命中分级） | [T2](tracks/T2-claim-identity-invalidation-and-choice-graph.md) | [WP-09](cards/WP-09-scoped-finding-check-and-partial-coverage.md) |
| **方案二 · P1 (05)** | `conversation.decide` 点击前文件变更核对 + 决定记录与修改请求发送独立请求身份恢复 | [T3](tracks/T3-cognitive-inspector-triage-and-decisions.md) | [WP-16](cards/WP-16-answer-decision-and-followup-recovery.md) |
| **方案二 · P1 (07)** | 统一 `WorkLayers` 画布上的认知检查器、只读列试算（`dependedFields` 联动）与共用前提/改稿分级质疑 | [T3](tracks/T3-cognitive-inspector-triage-and-decisions.md) | [WP-15](cards/WP-15-cognitive-inspector-and-column-trials.md) |
| **方案二 · P2 (09)** | 臭氧+单车+跨线多方案项目交叉对照否定试验，评估是否真需持久化跨线条件引用边 | [T6](tracks/T6-baseline-walkthroughs-and-empirical-evaluation.md), [T7](tracks/T7-independent-infrastructure-and-isolation.md) | [WP-18](cards/WP-18-blind-agent-trials-and-researcher-study.md), [WP-19](cards/WP-19-execution-isolation-and-persistent-edges-rnd.md) |
| **方案三 · P0-1** | 分栏后选择通道按代次令牌重连、减少容器移除重载（`moveBefore`/稳定挂载）与有限阅读状态恢复 | [T4](tracks/T4-studio-split-continuity-pdf-and-versioned-selection.md) | [WP-02](cards/WP-02-html-selection-reconnect-and-page-anchors.md), [WP-07](cards/WP-07-studio-split-stability-and-pdf-page-routing.md) |
| **方案三 · P0-2** | Markdown/HTML 保留 `#page=N` 定位完整 PDF 原件 + 超 8 MiB 原件留存身份与桌面阅读器兜底 | [T4](tracks/T4-studio-split-continuity-pdf-and-versioned-selection.md) | [WP-02](cards/WP-02-html-selection-reconnect-and-page-anchors.md), [WP-07](cards/WP-07-studio-split-stability-and-pdf-page-routing.md) |
| **方案三 · P0-3** | `notesInstructions` + `staticNotesInstructions` 双路径 `<= 2,600 B` 写作指引 + `rho.clear-writing` 升级 | [T5](tracks/T5-agent-writing-notes-feedback-and-offline-verify.md) | [WP-08](cards/WP-08-dual-path-writing-guidance-and-skill.md) |
| **方案三 · P1-1** | 非破坏性 `focusColumns` & `sort`（工作台与概览共用）+ 多选追问附带宿主核实 `sourceDigests`（`<= 8 KiB`） | [T4](tracks/T4-studio-split-continuity-pdf-and-versioned-selection.md) | [WP-05](cards/WP-05-table-focus-columns-and-sort-props.md), [WP-13](cards/WP-13-overview-focus-preview-and-versioned-selection.md) |
| **方案三 · P1-2** | 四道原题 A/B/C 三组 36–60 次盲测（发现率与复制自洽度分开评分）+ 约 5 名非构建者连续性实验 | [T6](tracks/T6-baseline-walkthroughs-and-empirical-evaluation.md) | [WP-18](cards/WP-18-blind-agent-trials-and-researcher-study.md) |

---

## 4. 模块化文档结构与导读

本目录设计为**人机共读、并行无冲突**的模块化工程账本：

```text
docs/reports/verification-and-continuity-plan/
├── README.md                  # 总纲：架构收口、刚性红线、100% 追溯矩阵与 Agent 动态维护协议（本文档）
├── PARALLEL-DAG.md            # 并行调度：W0–W4 波次拓扑图、文件排他锁矩阵、跨仓发版握手与共享文件门禁
├── STATUS-BOARD.md            # 动态总看板：由 track.mjs sync 从 cards/*.md 自动确定性汇总生成
├── track.mjs                  # 零依赖 Agent 进度跟踪与校验 CLI（状态查询、并行派单、锁冲突检查、证据门禁、链接校验）
├── tracks/                    # 7 条领域赛道详细工程规约（按业务边界独立维护）
│   ├── T1-contracts-and-table-kernel.md
│   ├── T2-claim-identity-invalidation-and-choice-graph.md
│   ├── T3-cognitive-inspector-triage-and-decisions.md
│   ├── T4-studio-split-continuity-pdf-and-versioned-selection.md
│   ├── T5-agent-writing-notes-feedback-and-offline-verify.md
│   ├── T6-baseline-walkthroughs-and-empirical-evaluation.md
│   └── T7-independent-infrastructure-and-isolation.md
└── cards/                     # 20 张原子工作包状态卡（1 包 1 文件，并行 Worktree 各自更新零 Git 冲突）
    ├── WP-00-baseline-handoff-walkthrough.md
    └── ... (WP-01 至 WP-19)
```

---

## 5. Agent 动态维护与进度跟踪协议

为了支持多 Agent（如多个 `git worktree`、子 Agent、Orca / Lead 编排器或跨会话接力）并行开发而不互相踩踏同一份 Markdown 表格，所有进度维护严格遵守以下 4 条机械规则：

1. **单包单卡写入隔离（Per-Card Write Isolation）**：
   - 并行执行某个工作包（例如 `WP-04`）的 Worker Agent **只允许修改对应的 `cards/WP-04-*.md`**（记录状态、分支/Worktree、已执行测试与 Commit SHA）。
   - **禁止**在并行特性分支或子 Worktree 中手工修改 `STATUS-BOARD.md`，从而保证多个并行分支合入 `main` 时 **0 文档合并冲突**。
2. **用 `track.mjs` 做派单前锁校验与完成门禁**：
   ```sh
   # 1. 查看当前总体进度、各波次完成度，以及此刻可零冲突并行派发的 Ready 队列
   node docs/reports/verification-and-continuity-plan/track.mjs status

   # 2. 供编排 Agent 读取的机器可读 JSON（自动过滤未解依赖与同文件锁冲突项）
   node docs/reports/verification-and-continuity-plan/track.mjs next --json

   # 3. 认领工作包（自动校验前置依赖与在途工作包的 locked_files 是否零重叠）
   node docs/reports/verification-and-continuity-plan/track.mjs claim WP-01 --agent codex-w1 --worktree .worktrees/wp-01

   # 4. 登记验证完成（强制要求提供 --evidence 实测记录，未执行检查不得标为 verified）
   node docs/reports/verification-and-continuity-plan/track.mjs update WP-01 \
     --status verified \
     --commit Rho-plugins@<sha> \
     --evidence "npm --prefix ../Rho-plugins test 18/18 numeric-semantics.test.mjs"

   # 5. 在主干波次合流点（Wave Gate）重算总看板并校验全部 DAG、文件锁与 Markdown 链接/锚点
   node docs/reports/verification-and-continuity-plan/track.mjs sync
   node docs/reports/verification-and-continuity-plan/track.mjs check
   ```
3. **动态拆包与加包规范**：
   - 当真实运行暴露预期外缺口（符合 [Development](../../DEVELOPMENT.md) 的迭代发现原则）需要拆分或插入子工作包时，新建 `cards/WP-XXa-<slug>.md`，在 YAML 头写明 `depends_on` 与精确 `locked_files`，更新所属 `tracks/T*.md`，然后运行 `track.mjs check && track.mjs sync`。
4. **产品级 `docs/STATUS.md` 同步时机**：
   - 本目录下的 `STATUS-BOARD.md` 跟踪本专项的细粒度开发态势；当某一批次工作包在所属仓库实测通过并合入 `main` 时，按各仓 `AGENTS.md` 规范同步更新 `Rho/docs/STATUS.md`（保持 `< 300` 行）与 `Rho-plugins/docs/STATUS.md`。
