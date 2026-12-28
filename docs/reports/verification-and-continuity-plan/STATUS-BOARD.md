# Rho 证据链、认知图谱 V2 与成果连续性：动态开发总看板

> **自动生成文件（请勿在并行分支手工编辑）**：本看板由 `node docs/reports/verification-and-continuity-plan/track.mjs sync` 从 [`cards/WP-*.md`](README.md#4-模块化文档结构与导读) 确定性汇总生成。并行 Agent 仅修改各自负责的单张工作包卡片。

- **最近同步日期**：`2026-12-28` · **主线完成度**：**0 / 19** 已验证（另有 1 项受门禁保护暂缓项）
- **当前在途并行 Agent**：**0** · **待合流复核**：**0** · **此刻可零冲突立即并发派单**：**6 路**
- **导航**：[总计划 README](README.md) · [并行波次与文件锁矩阵](PARALLEL-DAG.md)

---

## 1. 各波次推进概况

| 波次 | 说明 | 已验证 | 在途 / 待审 | 就绪可派 | 等待前置 / 暂缓 |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **W0** | Wave 0 · 基线走查与同构基础契约（最高 4 路并发） | 0 / 4 | 0 | **4** | 0 |
| **W1** | Wave 1 · 组件纯内核、身份地基与分栏连续性（最高 5 路并发） | 0 / 5 | 0 | **2** | 3 |
| **W2** | Wave 2 · 核对引擎、冷读跃迁、依赖失效与版本上下文（最高 5 路并发） | 0 / 5 | 0 | **0** | 5 |
| **W3** | Wave 3 · 四栏交接分诊、认知检查器、回答恢复与离线复核（最高 4 路并发） | 0 / 4 | 0 | **0** | 4 |
| **W4** | Wave 4 · 实证盲测、真人对照与受门禁远期立项 | 0 / 2 | 0 | **0** | 2 |

---

## 2. 此刻可零文件冲突并行派发的 Ready 队列

| 工作包 | 波次 | 优先级 | 所属仓库 | 赛道 | 排他锁定源码文件数 | 快速认领命令 |
| :--- | :---: | :---: | :--- | :---: | :---: | :--- |
| **[WP-00](cards/WP-00-baseline-handoff-walkthrough.md)** 多类型真实交接现状基线走查（A/B/C 三类零改动观测） | W0 | P0 | `Rho-research` | [T6](tracks/T6-baseline-walkthroughs-and-empirical-evaluation.md) | 1 | `node .../track.mjs claim WP-00 --agent <id>` |
| **[WP-01](cards/WP-01-isomorphic-numeric-semantics.md)** 同构精确十进制、科学计数法与三级数值匹配契约 | W0 | P0 | `Rho-plugins` | [T1](tracks/T1-contracts-and-table-kernel.md) | 4 | `node .../track.mjs claim WP-01 --agent <id>` |
| **[WP-02](cards/WP-02-html-selection-reconnect-and-page-anchors.md)** HTML 选择通道按代次令牌重连与 Markdown/HTML 页码片段保留 | W0 | P0 | `Rho-plugins` | [T4](tracks/T4-studio-split-continuity-pdf-and-versioned-selection.md) | 5 | `node .../track.mjs claim WP-02 --agent <id>` |
| **[WP-03](cards/WP-03-short-unix-socket-bridge.md)** macOS / POSIX 短 Unix Socket 路径协同修复（Rho-core + Rho bridge） | W0 | P1 | `Rho-core, Rho` | [T7](tracks/T7-independent-infrastructure-and-isolation.md) | 5 | `node .../track.mjs claim WP-03 --agent <id>` |
| **[WP-05](cards/WP-05-table-focus-columns-and-sort-props.md)** 非破坏性表格聚焦列（focusColumns）与排序视图属性 | W1 | P1 | `Rho-plugins` | [T4](tracks/T4-studio-split-continuity-pdf-and-versioned-selection.md) | 5 | `node .../track.mjs claim WP-05 --agent <id>` |
| **[WP-08](cards/WP-08-dual-path-writing-guidance-and-skill.md)** 双路径 <=2,600 B 会话写作指引注入与 rho.clear-writing 技能升级 | W1 | P0 | `Rho` | [T5](tracks/T5-agent-writing-notes-feedback-and-offline-verify.md) | 3 | `node .../track.mjs claim WP-08 --agent <id>` |

---

## 3. 全量 20 项工作包跟踪总表

| ID | 波次 | 赛道 | 工作包名称 | 责任仓库 | 前置依赖 | 当前状态 | 负责 Agent | 验证提交 |
| :--- | :---: | :---: | :--- | :--- | :--- | :--- | :--- | :--- |
| **[WP-00](cards/WP-00-baseline-handoff-walkthrough.md)** | W0 | [T6](tracks/T6-baseline-walkthroughs-and-empirical-evaluation.md) | 多类型真实交接现状基线走查（A/B/C 三类零改动观测） | `Rho-research` | — | `ready` | `unassigned` | — |
| **[WP-01](cards/WP-01-isomorphic-numeric-semantics.md)** | W0 | [T1](tracks/T1-contracts-and-table-kernel.md) | 同构精确十进制、科学计数法与三级数值匹配契约 | `Rho-plugins` | — | `ready` | `unassigned` | — |
| **[WP-02](cards/WP-02-html-selection-reconnect-and-page-anchors.md)** | W0 | [T4](tracks/T4-studio-split-continuity-pdf-and-versioned-selection.md) | HTML 选择通道按代次令牌重连与 Markdown/HTML 页码片段保留 | `Rho-plugins` | — | `ready` | `unassigned` | — |
| **[WP-03](cards/WP-03-short-unix-socket-bridge.md)** | W0 | [T7](tracks/T7-independent-infrastructure-and-isolation.md) | macOS / POSIX 短 Unix Socket 路径协同修复（Rho-core + Rho bridge） | `Rho-core, Rho` | — | `ready` | `unassigned` | — |
| **[WP-04](cards/WP-04-pure-table-profile-and-diff-kernel.md)** | W1 | [T1](tracks/T1-contracts-and-table-kernel.md) | 无副作用有界表画像与双版本跃迁纯函数内核（diffTableSnapshots） | `Rho-plugins` | WP-01 | `waiting (WP-01)` | `unassigned` | — |
| **[WP-05](cards/WP-05-table-focus-columns-and-sort-props.md)** | W1 | [T4](tracks/T4-studio-split-continuity-pdf-and-versioned-selection.md) | 非破坏性表格聚焦列（focusColumns）与排序视图属性 | `Rho-plugins` | — | `ready` | `unassigned` | — |
| **[WP-06](cards/WP-06-claim-identity-citations-and-choice-supersession.md)** | W1 | [T2](tracks/T2-claim-identity-invalidation-and-choice-graph.md) | 项目作用域 Claim 唯一身份、三层引用拆分与 Choice 替代边 | `Rho` | WP-01 | `waiting (WP-01)` | `unassigned` | — |
| **[WP-07](cards/WP-07-studio-split-stability-and-pdf-page-routing.md)** | W1 | [T4](tracks/T4-studio-split-continuity-pdf-and-versioned-selection.md) | 工作台分栏免重载搬移、有限阅读状态恢复与 PDF 页码/超限原件核查路由 | `Rho` | WP-02 | `waiting (WP-02)` | `unassigned` | — |
| **[WP-08](cards/WP-08-dual-path-writing-guidance-and-skill.md)** | W1 | [T5](tracks/T5-agent-writing-notes-feedback-and-offline-verify.md) | 双路径 <=2,600 B 会话写作指引注入与 rho.clear-writing 技能升级 | `Rho` | — | `ready` | `unassigned` | — |
| **[WP-09](cards/WP-09-scoped-finding-check-and-partial-coverage.md)** | W2 | [T2](tracks/T2-claim-identity-invalidation-and-choice-graph.md) | 显式作用域 FindingCheck v2、部分覆盖检测、静态参数/图元核对与字段依赖元数据 | `Rho` | WP-01, WP-04, WP-06 | `waiting (WP-01, WP-04, WP-06)` | `unassigned` | — |
| **[WP-10](cards/WP-10-cold-read-table-transition-summaries.md)** | W2 | [T2](tracks/T2-claim-identity-invalidation-and-choice-graph.md) | 图谱冷读自动挂载双版本表跃迁摘要（stale 结论客观变化摘要） | `Rho` | WP-04, WP-06 | `waiting (WP-04, WP-06)` | `unassigned` | — |
| **[WP-11](cards/WP-11-synthesis-abstention-invalidation-and-clipping.md)** | W2 | [T2](tracks/T2-claim-identity-invalidation-and-choice-graph.md) | 合成绑定双向弃权、逐判断实际证据依赖签名失效与生成前共同权限裁剪 | `Rho` | WP-06, WP-09 | `waiting (WP-06, WP-09)` | `unassigned` | — |
| **[WP-12](cards/WP-12-buffer-safe-notes-append-and-stop-check.md)** | W2 | [T5](tracks/T5-agent-writing-notes-feedback-and-offline-verify.md) | 保护共享未保存缓冲区的 notes.append 核对回执与会话归属 evaluateStopCheck | `Rho` | WP-08, WP-09, WP-10 | `waiting (WP-08, WP-09, WP-10)` | `unassigned` | — |
| **[WP-13](cards/WP-13-overview-focus-preview-and-versioned-selection.md)** | W2 | [T4](tracks/T4-studio-split-continuity-pdf-and-versioned-selection.md) | 概览与工作台共用 focusColumns 预览及带宿主核实 sourceDigests 的多选追问 | `Rho` | WP-05, WP-07 | `waiting (WP-05, WP-07)` | `unassigned` | — |
| **[WP-14](cards/WP-14-four-column-triage-and-inline-capsules.md)** | W3 | [T3](tracks/T3-cognitive-inspector-triage-and-decisions.md) | 接手者四栏影响分诊（Overview 与 rho_graph_read 对称）及行内证据胶囊 | `Rho` | WP-09, WP-10, WP-11 | `waiting (WP-09, WP-10, WP-11)` | `unassigned` | — |
| **[WP-15](cards/WP-15-cognitive-inspector-and-column-trials.md)** | W3 | [T3](tracks/T3-cognitive-inspector-triage-and-decisions.md) | 统一画布认知检查器（GraphInspector）、只读列试算与共用前提/改稿分级质疑 | `Rho` | WP-09, WP-11 | `waiting (WP-09, WP-11)` | `unassigned` | — |
| **[WP-16](cards/WP-16-answer-decision-and-followup-recovery.md)** | W3 | [T3](tracks/T3-cognitive-inspector-triage-and-decisions.md) | AnswerBoard 回答处置点击前文件漂移对比与退回跟进消息独立请求恢复 | `Rho` | WP-13 | `waiting (WP-13)` | `unassigned` | — |
| **[WP-17](cards/WP-17-branch-comparison-and-offline-verifier.md)** | W3 | [T5](tracks/T5-agent-writing-notes-feedback-and-offline-verify.md) | 现有分支多版本结果对照（明示共享状态）与双导出共用离线复核（rho --verify-evidence） | `Rho` | WP-09, WP-10 | `waiting (WP-09, WP-10)` | `unassigned` | — |
| **[WP-18](cards/WP-18-blind-agent-trials-and-researcher-study.md)** | W4 | [T6](tracks/T6-baseline-walkthroughs-and-empirical-evaluation.md) | 36-60 次三组受控 Agent 盲测、认知检查器交叉否定试验与 5 人非构建者连续性实验 | `Rho-research` | WP-00, WP-07, WP-08, WP-14, WP-15, WP-16, WP-17 | `waiting (WP-00, WP-07, WP-08, WP-14, WP-15, WP-16, WP-17)` | `unassigned` | — |
| **[WP-19](cards/WP-19-execution-isolation-and-persistent-edges-rnd.md)** | W4 | [T7](tracks/T7-independent-infrastructure-and-isolation.md) | 受控执行隔离环境与跨工作线持久化条件引用边（按准入门禁独立立项） | `Rho-core, Rho-plugins, Rho` | WP-18 | `deferred` | `unassigned` | — |

---

## 4. 波次合流必跑门禁（Wave Integration Gate Checklist）

1. `node docs/reports/verification-and-continuity-plan/track.mjs check`（DAG 无环、文件排他锁、源码路径与 Markdown 链接 0 错误）
2. `npm --prefix ../Rho-plugins run build && npm --prefix ../Rho-plugins test`（当本波次涉及 `Rho-plugins` 时先行合入验证）
3. `npm run build && npm run check:contracts && npm run test:contracts`（统一重生成并校验 190+ 操作协议契约）
4. `npm run check:pack && npm run check:engineering && npm run docs:check`（守住首包 `< 750 KiB` / `gzip < 250 KiB` 与 0 超长函数门禁）
5. `node docs/reports/verification-and-continuity-plan/track.mjs sync`（在 `main` 刷新本看板并同步 `docs/STATUS.md`）
