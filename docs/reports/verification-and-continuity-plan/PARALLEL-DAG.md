# 并行波次调度（Wave DAG）、文件排他锁与多仓集成规范

> 返回总纲：[README.md](README.md) · 查看实时进度看板：[STATUS-BOARD.md](STATUS-BOARD.md)

本文档定义 20 个工作包（`WP-00`–`WP-19`）的拓扑依赖图、波次并发调度表、**同波次源码文件 100% 排他锁矩阵**，以及跨 `Rho-core`、`Rho-plugins`、`Rho`、`Rho-research` 四仓并行开发时的合流门禁。

---

## 1. 全局拓扑依赖图（Wave 0 → Wave 4 + 独立侧轨）

```mermaid
flowchart LR
  subgraph W0["Wave 0 · 基线与同构契约（4 路并发）"]
    WP00["WP-00 基线三场景走查<br/>(Rho-research)"]
    WP01["WP-01 统一数值语义契约<br/>(Rho-plugins/contracts)"]
    WP02["WP-02 HTML 选择重连 & #page<br/>(Rho-plugins/html,md)"]
    WP03["WP-03 短 Unix Socket 修复<br/>(Rho-core + Rho/bridge)"]
  end

  subgraph W1["Wave 1 · 组件纯内核、身份地基与分栏连续性（5 路并发）"]
    WP04["WP-04 表画像与双版跃迁纯内核<br/>(Rho-plugins/tables)"]
    WP05["WP-05 表格 focusColumns & sort<br/>(Rho-plugins/tables UI)"]
    WP06["WP-06 Claim 身份/三层引用/Choice 替代<br/>(Rho notes & ledger)"]
    WP07["WP-07 分栏稳定挂载 & PDF 页码路由<br/>(Rho web/shell & pdf)"]
    WP08["WP-08 双路径 <=2600B 写作指引<br/>(Rho driver & skill)"]
  end

  subgraph W2["Wave 2 · 核对引擎、冷读跃迁、依赖失效与版本上下文（5 路并发）"]
    WP09["WP-09 作用域核对 & 部分覆盖 & 依赖声明<br/>(Rho finding-check)"]
    WP10["WP-10 冷读自动挂表版本跃迁摘要<br/>(Rho table-profile)"]
    WP11["WP-11 合成弃权/逐判断依赖失效/权限裁剪<br/>(Rho service & synthesizer)"]
    WP12["WP-12 保护未保存缓冲的 notes.append<br/>(Rho notes-append & cli)"]
    WP13["WP-13 概览聚焦预览 & sourceDigests 多选<br/>(Rho previews & ui-context)"]
  end

  subgraph W3["Wave 3 · 交接分诊、认知检查器、回答恢复与离线复核（4 路并发）"]
    WP14["WP-14 四栏影响分诊 & 行内证据胶囊<br/>(Rho overview & perspective)"]
    WP15["WP-15 认知检查器 & 列试算 & 前提质疑<br/>(Rho graph-inspector)"]
    WP16["WP-16 回答采纳/退回与消息独立恢复<br/>(Rho answer-board)"]
    WP17["WP-17 分支结果对照 & --verify-evidence<br/>(Rho export & cli)"]
  end

  subgraph W4["Wave 4 · 实证盲测与真人对照"]
    WP18["WP-18 36-60 次三组盲测 & 交叉否定实验<br/>(Rho-research)"]
    WP19["WP-19 [Deferred] 受控执行隔离 & 跨线持久边<br/>(按门禁独立立项)"]
  end

  WP01 --> WP04 & WP06
  WP02 --> WP07
  WP04 --> WP09 & WP10
  WP05 --> WP13
  WP06 --> WP09 & WP10 & WP11
  WP07 --> WP13
  WP08 --> WP12
  WP09 --> WP11 & WP12 & WP14 & WP15 & WP17
  WP10 --> WP12 & WP14 & WP17
  WP11 --> WP14 & WP15
  WP13 --> WP16
  WP00 & WP07 & WP08 & WP14 & WP15 & WP16 & WP17 --> WP18
  WP18 -. "仅当 >=2 真实项目复现缺口" .-> WP19
```

> [!TIP]
> **P0 快速盲测超车通道**：一旦 `WP-02`、`WP-07`、`WP-08` 在 Wave 1 完成组装，`WP-18` 即可先行启动 **方案三 P0 轮 Agent 盲测**（检验分栏选择、PDF 定位与写作指引的实际交付改善），与 Wave 2 / Wave 3 的图谱及认知检查器研发**完全并行**，大幅缩短整体日历周期。

---

## 2. 各波次并发度与源码文件排他锁矩阵（Zero-Conflict Guarantee）

同一波次内的所有工作包按**源码文件级排他所有权（`locked_files`）**切分。`track.mjs check` 会自动扫描所有工作包卡的 `locked_files`，一旦同波次或同时 `in_progress` 的两个工作包声明了同一个源码路径，立即报错阻断派单。

### Wave 0（最高 4 路并发 · 跨 3 仓零重叠）

| 工作包 | 所属仓库 | 排他锁定文件范围（`locked_files`） | 波次出口门禁 |
| :--- | :--- | :--- | :--- |
| **[WP-00](cards/WP-00-baseline-handoff-walkthrough.md)** | `Rho-research` | 仅写 `Rho-research/work/baseline-walkthrough/`（gitignored）与观察记录；**零产品源码修改** | A/B/C 三类基线摩擦与误报计数归档 |
| **[WP-01](cards/WP-01-isomorphic-numeric-semantics.md)** | `Rho-plugins` | `packages/contracts/src/numeric.ts` `[NEW]`、`packages/contracts/src/index.ts`、`packages/contracts/package.json`、`test/numeric-semantics.test.mjs` `[NEW]` | 负零、科学计数法、三级舍入单测 100% 通过 |
| **[WP-02](cards/WP-02-html-selection-reconnect-and-page-anchors.md)** | `Rho-plugins` | `plugins/html/src/{ui.tsx,page.ts}`、`plugins/markdown/src/{render.ts,ui.tsx}`、`test/html-selection-reconnect.test.mjs` `[NEW]` | 代次重连、迟到旧端口拒收、`#page=N` 解析测试全绿 |
| **[WP-03](cards/WP-03-short-unix-socket-bridge.md)** | `Rho-core` + `Rho` | `Rho-core/src/bin/rho-core/{ipc_unix.rs,host.rs,client.rs}`、`Rho/src/{bridge.ts,processes.ts}` | **串行**跑完 `cargo test` + `Rho` 深路径受管运行回归 |

> **Wave 0 → Wave 1 握手动作**：在 `Rho-plugins` 合入 `WP-01` 与 `WP-02`，执行 `npm --prefix ../Rho-plugins run build && npm --prefix ../Rho-plugins test`，使本地 `file:../Rho-plugins/*` 导出最新类型与产物。

---

### Wave 1（最高 5 路并发 · 跨 2 仓零重叠）

| 工作包 | 所属仓库 | 排他锁定文件范围（`locked_files`） | 关键防撞边界说明 |
| :--- | :--- | :--- | :--- |
| **[WP-04](cards/WP-04-pure-table-profile-and-diff-kernel.md)** | `Rho-plugins` | `plugins/tables/src/{profile-diff.ts [NEW],index.ts,ui-compare.tsx}`、`test/table-profile-diff.test.mjs` `[NEW]` | 独占 `tables/src/index.ts` 与 `ui-compare.tsx`，不触碰 `ui.tsx` / `contract.ts` |
| **[WP-05](cards/WP-05-table-focus-columns-and-sort-props.md)** | `Rho-plugins` | `plugins/tables/src/{focus-columns.ts [NEW],contract.ts,ui.tsx,ui-controls.tsx}`、`test/table-focus-columns.test.mjs` `[NEW]` | 独占 `tables/src/{contract.ts,ui.tsx,ui-controls.tsx}`，不触碰 `index.ts` |
| **[WP-06](cards/WP-06-claim-identity-citations-and-choice-supersession.md)** | `Rho` | `src/{notes-meaning.ts,note-update.ts,work-layers.ts}`、`src/graph/{hash.ts,notes-ledger.ts,claims-ledger.ts}` | 统一交付 V2 `Claim`/`Choice` 类型与选择器，供 Wave 2 消费 |
| **[WP-07](cards/WP-07-studio-split-stability-and-pdf-page-routing.md)** | `Rho` | `web/shell/{regions.tsx,process-views.tsx}`、`web/studio-panel.tsx`、`web/shell-routes.ts`、`web/entries/{media.tsx,pdf-page.tsx,selection.ts}` | 独占 Studio 容器搬移与 PDF 视图入口；复测向右拆分 `3/3` 入草稿 |
| **[WP-08](cards/WP-08-dual-path-writing-guidance-and-skill.md)** | `Rho` | `src/conversation/driver.ts`、`src/project-notes.ts`、`skills/rho/operations/rho-clear-writing/SKILL.md` | 独占会话指引与写作 Skill；产出 8 配置 `<= 2,600 B` 断言测试 |

> **Wave 1 → Wave 2 握手动作**：合入 `Rho-plugins`（`WP-04`, `WP-05`）并运行 `npm --prefix ../Rho-plugins test`；在 `Rho` 合入 `WP-06`, `WP-07`, `WP-08`，统一运行一次 `npm run build:contracts && npm run check:contracts && npm run check:pack`。

---

### Wave 2（最高 5 路并发 · `Rho` 仓内模块级零重叠）

> [!IMPORTANT]
> 注意 `WP-11` 需要消费 `WP-09` 新增的 `FindingCheck` 字段级依赖元数据。若 5 路同时启动，`WP-09` 先提交包含 `FindingCheck` 扩展接口声明的轻量契约头（或 `WP-11` 在 `WP-09` 接口定型后合流），两者的实现文件集合**完全不交叠**。

| 工作包 | 所属仓库 | 排他锁定文件范围（`locked_files`） | 关键防撞边界说明 |
| :--- | :--- | :--- | :--- |
| **[WP-09](cards/WP-09-scoped-finding-check-and-partial-coverage.md)** | `Rho` | `src/graph/{finding-check.ts,ast-lineage.ts,graph-support.ts}` | 独占核对器、R/Python 静态字面量提取与图元绑定范围核对 |
| **[WP-10](cards/WP-10-cold-read-table-transition-summaries.md)** | `Rho` | `src/graph/{table-profile.ts,cold-records.ts,graph-read-types.ts}` | 独占冷读表画像与历史版本双快照跃迁摘要挂载 |
| **[WP-11](cards/WP-11-synthesis-abstention-invalidation-and-clipping.md)** | `Rho` | `src/graph/{service.ts,synthesizer.ts,inquiry-binding.ts,map-notes.ts}`、`web/use-graph-data.ts` | 独占图服务签名、合成器弃权规则与权限裁剪 |
| **[WP-12](cards/WP-12-buffer-safe-notes-append-and-stop-check.md)** | `Rho` | `src/routes/notes-append.ts`、`src/graph/cli.ts` | 独占 `notes.append` 内存缓冲核对回执与 `evaluateStopCheck` 会话归属 |
| **[WP-13](cards/WP-13-overview-focus-preview-and-versioned-selection.md)** | `Rho` | `src/ui-context.ts`、`web/previews.ts`、`web/entries/tables.tsx` | 独占概览表格聚焦预览缓存与 `panelSelection` `sourceDigests` |

---

### Wave 3（最高 4 路并发 · 产品界面、分诊与离线复核）

| 工作包 | 所属仓库 | 排他锁定文件范围（`locked_files`） | 关键防撞边界说明 |
| :--- | :--- | :--- | :--- |
| **[WP-14](cards/WP-14-four-column-triage-and-inline-capsules.md)** | `Rho` | `src/{perspective.ts,answer-board.ts}`、`src/graph/{graph-overview.ts,hot-graph.ts}`、`web/{graph-findings.tsx,note-update.tsx,project-notes.tsx}` | 负责四栏分诊数据模型、`rho_graph_read` 对称输出与笔记行内胶囊；不改 `web/answer-board.tsx` 处置交互 |
| **[WP-15](cards/WP-15-cognitive-inspector-and-column-trials.md)** | `Rho` | `web/{graph-inspector.tsx,graph-inspector-trial.tsx [NEW],graph.tsx,graph.css}` | 留在延迟加载的 Graph 分包内，保护首包 `750 KiB` 预算 |
| **[WP-16](cards/WP-16-answer-decision-and-followup-recovery.md)** | `Rho` | `web/answer-board.tsx`、`src/conversations.ts`、`src/operations/handlers/conversation.ts` | 独占 `AnswerBoard` 采纳/退回版本对比与消息补发恢复状态机 |
| **[WP-17](cards/WP-17-branch-comparison-and-offline-verifier.md)** | `Rho` | `src/graph/run-comparison.ts`、`src/{evidence-export.ts,run-export.ts,cli.ts}` | 独占多分支对照与 `rho --verify-evidence` 离线复核 CLI |

---

## 3. 三类共享聚合文件的免冲突门禁（Shared Gate Files）

并行分支最容易在以下三类“全局登记表”上产生无谓的 Git 行级冲突，各并行 Worktree 必须按此规约操作：

1. **多语言词典（`Rho/web/i18n/workbench-zh-CN.ts`、`Rho-plugins/packages/contracts/src/zh-CN.ts`）**：
   - 在并行分支开发时，各工作包把本包新增的 `zh-CN` 词条集中放在独立子字典模块（或文件内以 `// --- WP-XX ---` 锚定在各自分区，不在文件末尾扎堆追加），在波次合流门禁（Wave Gate）统一跑 `node --test test/i18n.test.mjs test/i18n-workbench.test.mjs`。
2. **自动生成协议产物（`Rho/protocol/index.json`、`Rho/protocol/operations/*`、`*.generated.ts`）**：
   - 并行特性分支**不提交手工修改的生成产物**；当波次合入 `main` 后，由波次集成者统一执行一次 `npm run build:contracts && npm run check:contracts && npm run test:contracts`。
3. **工程基线与状态汇总（`Rho/scripts/ci/engineering-baseline.json`、`docs/STATUS.md`、`STATUS-BOARD.md`）**：
   - `engineering-baseline.json` 绝不自动改写（见 `scripts/ci/engineering.mjs` 头部注释）；每个波次合流后运行 `npm run check:engineering` 与 `npm run check:pack` 核验零退化，并运行 `node docs/reports/verification-and-continuity-plan/track.mjs sync` 刷新 `STATUS-BOARD.md`。

---

## 4. 标准 Git Worktree 并行开发工作流

```sh
# 1. 在主仓查看当前可零冲突并行派发的 Ready 工作包
node docs/reports/verification-and-continuity-plan/track.mjs next

# 2. 为每个并行 Agent 建立独立临时 worktree（位于已 gitignore 的 .worktrees/ 下）
git -C /Users/xiayh/Projects/Rho worktree add .worktrees/wp-06 -b wp-06-claim-choice-v2
git -C /Users/xiayh/Projects/Rho worktree add .worktrees/wp-07 -b wp-07-split-pdf-continuity
git -C /Users/xiayh/Projects/Rho worktree add .worktrees/wp-08 -b wp-08-writing-budget

# 3. 认领工作包（锁住各自源码范围）
node docs/reports/verification-and-continuity-plan/track.mjs claim WP-06 --agent agent-a --worktree .worktrees/wp-06
node docs/reports/verification-and-continuity-plan/track.mjs claim WP-07 --agent agent-b --worktree .worktrees/wp-07
node docs/reports/verification-and-continuity-plan/track.mjs claim WP-08 --agent agent-c --worktree .worktrees/wp-08

# 4. 各 Agent 在自身 worktree 内完成最小改动、聚焦测试与自身卡片证据更新后，快进合回 main 并清理临时 worktree
git -C /Users/xiayh/Projects/Rho worktree remove .worktrees/wp-06
```

遵循 [Rho Delivery 规范](../../../AGENTS.md#delivery)：优先提交并验证 `Rho-core` / `Rho-plugins`，再在 `Rho` 中选择对应组件版本做整包组装验收（`npm run build && npm run check:contracts && npm run check:pack && npm run check:engineering && npm run docs:check`），每批次集中推送与触发一次 CI。
