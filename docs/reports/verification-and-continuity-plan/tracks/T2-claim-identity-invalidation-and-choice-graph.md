# T2 · 项目级结论身份对齐、三层引用、Choice 替代边与逐判断依赖失效

> 返回总纲：[README.md](../README.md) · 并行调度：[PARALLEL-DAG.md](../PARALLEL-DAG.md)  
> 包含工作包：[WP-06](../cards/WP-06-claim-identity-citations-and-choice-supersession.md)（Wave 1） · [WP-09](../cards/WP-09-scoped-finding-check-and-partial-coverage.md)（Wave 2） · [WP-10](../cards/WP-10-cold-read-table-transition-summaries.md)（Wave 2） · [WP-11](../cards/WP-11-synthesis-abstention-invalidation-and-clipping.md)（Wave 2）

---

## 1. 解决的系统性断层（打通方案一第 1–4 层内核与方案二 P0）

1. **跨模块结论身份错位与误绑（方案二 §03 实测复现）**：
   - [service.ts](../../../../src/graph/service.ts) 用账本对齐后的 `claimIds` 构图，[synthesizer.ts](../../../../src/graph/synthesizer.ts) 另行解析笔记，[use-graph-data.ts](../../../../web/use-graph-data.ts) 按首个同线同文匹配；加上 `synthesizer.ts` / [inquiry-binding.ts](../../../../src/graph/inquiry-binding.ts) 的 basename、首个 touch 和首线兜底，导致明确写 June 的解释错挂到 May，两个独立临时项目甚至撞出相同六月 ID。
2. **`Claim.paths` 一袋混装三种角色 + `Choice` 备选链接串味 + `Choice` 断头路**：
   - [notes-ledger.ts](../../../../src/graph/notes-ledger.ts) 把章节背景 `Files` 塞进缺链接条目的 `stmt.links`；`Choice` 的 `Claim.paths` 把主项与所有 `alternatives` 的链接取并集分发；
   - `Choice` 无替代边：第 3 轮改了决定并另存为 `results_paired.csv` 后，第 1 轮指着 `results_all.csv` 的旧结论因原文件字节未变而永远显示“新鲜且匹配”。
3. **证据部分覆盖与粗粒度失效签名（方案二 §04、§08 实测复现）**：
   - 单车案例两次运行的总量图字节完全相同（总骑行均为 24），但会员骑行从 11 变为 12——总量图只能证明前半句“24 次”，不能证明后半句“其中 11 次为会员”；
   - `claimsRevisionSig` 与 `checkSig` 在上游 `daily.csv` 从 `116 → 117` 连续修改时均未变化（漏报），而在笔记末尾追加无关注释时 `checkSig` 却因整份 `notesSha256` 改变而失效（误报）。

---

## 2. 四大工作包设计与边界

### 2.1 `WP-06`：统一 `Claim/Choice` AST、三层引用与项目级唯一身份（Wave 1）

- **项目作用域身份与可核对选择器**：
  - `claimId` 与 `anchorHash` 显式纳入项目作用域（消除跨项目同 ID 碰撞），并生成跨进程可序列化的 `ClaimSelector`（`{ projectId, notesRevision, lineKey, kind, exactQuote, prefixQuote, suffixQuote, occurrenceIndex }`）；
  - 原句重复且上下文无法唯一消歧、草稿与已保存账本不同步、或账本不可读时，禁止强行一对一绑定。
- **三层文件关联分离**：
  - `sectionContextPaths: string[]`：来自所属章节 `Data & method` / `Files` 的背景文件（仅用于工作线聚类，不触发单条结论 `stale`）；
  - `citedPaths: string[]`：原句行内显式点名引用的文件（决定版本绑定与 `stale`）；
  - `checkedTargets: CheckedTargetRef[]`：实际执行断言核对的资源、行键与字段集合。
- **`Choice` 分项链接与替代边（`supersedes`）**：
  - `Statement` 主项与每个嵌套 `alternative` 各自持有独立 `citedPaths`，前端与图谱不再把并集分发给每个备选；
  - 支持 `Choice` 显式声明替代前序决定或同主题槽位更新（如 `[supersedes: <choiceSelectorOrTopic>]` 或结构化槽位键），保留原分支理由；被替代的 `Choice` 变为 `status: 'superseded'`，所有依赖该决定的旧结论标记 `choiceStatus: 'choice-superseded'`。
- **历史签名迁移守卫**：[note-update.ts](../../../../src/note-update.ts) 与 [hash.ts](../../../../src/graph/hash.ts) 接入 `WP-01` 精确数值归一；对升级前已有账本条目提供旧版兼容比对守卫，避免升级瞬间刷掉历史 `substantiveAt` 诞生时间。

### 2.2 `WP-09`：显式作用域 `FindingCheck` v2、部分覆盖与外部静态核对（Wave 2）

- **显式作用域语法 + 四态诚实核对**：
  - `[check key=val, col=val]` 默认保持纯**行内列语义**（绝不与名叫 `N` 的真实列名冲突）；表级、列分布级、脚本参数级一律走显式前缀：`@rows=48`、`@col(exocrine).nonzero>0`、`@param(filter)=observed`。
  - 核对状态严格区分四态：`unchecked`（未声明核对）、`incomplete`（原 `unknown`：缺唯一键、超 4 MB 预算、动态计算、未绑定图元、或**证据部分覆盖**）、`checked-scoped`（已声明字段一致，附 `exact` / `rounded` 明细及适用字段分母）、`conflict`（存在明确冲突）。
- **“出处精确 vs 证据充分”部分覆盖检测 + 声明依赖元数据**：
  - 当原句包含多个定量断言/分组限定词，但所引用的表格列或图形图层（如单车总量图 vs 会员图）仅覆盖其中子集时，标记 `coverage: 'partial'` 并列明已证实子句与未覆盖子句；[graph-support.ts](../../../../src/graph/graph-support.ts) 在进入检查器前严格区分**完整 `figureRevision` 命中**、**仅路径提及**与**待核候选**（禁止仅按 ID 前缀相等判定）。
  - 每条 `declarations` 检查项显式输出 `dependedFields: string[]`（例如 `['filter']`），供 `WP-15` 列试算机械联动，禁止靠解析英文报错字符串判断。
- **有界静态参数与图元核对**：
  - [ast-lineage.ts](../../../../src/graph/ast-lineage.ts) 扩展 Python 与 R 的单一定值字面量提取（`method ↔ R/Python 单一定值赋值 ↔ 表`）；对 `rho.figure/1` 仅核对明确 `bound === 'mark'` 的图层；遇函数重赋值、运行时动态计算、聚合图层或静态位图一律报 `incomplete` + 具体原因，**零越界因果定论**。

### 2.3 `WP-10`：图谱冷读接入双版本表跃迁摘要（Wave 2）

- 在 [table-profile.ts](../../../../src/graph/table-profile.ts) 的 4 MB 有界冷读扫描中调用 `WP-04` 的 `profileTableColumns` 与 `diffTableSnapshots`（零磁盘写入、零进程启动）；
- 只要某条结论 `citedPaths` / `checkedTargets` 绑定的历史快照（`bound.kept.resource`，经 [cold-records.ts](../../../../src/graph/cold-records.ts) 只读提取）与当前文件字节摘要不同，即使该结论未写任何 `[check]`，也自动生成有界 `TableTransitionSummary`（如 `140 → 48 行`、主键策略、归零/反号/缺失列摘要，以及有唯一键时的指定行 `旧值 → 新值`）。

### 2.4 `WP-11`：合成绑定双向弃权、逐判断证据依赖失效与权限前置裁剪（Wave 2）

- **同一份解析结果 + 前后双向弃权**：
  - `service.ts`、`synthesizer.ts`、`inquiry-binding.ts` 与 `web/use-graph-data.ts` 共用同一份服务端对齐映射；
  - 移除 `synthesizer.ts` 的 basename / 首个 touch / 首线兜底，移除 `inquiry-binding.ts` 的首线与共享路径抢占；多项同分、零候选、或整线全局概括（非针对指定原句发起）一律**弃权不进 `byClaim`**。
- **逐条判断实际证据依赖签名（`evidenceDependencySig`）**：
  - 替代粗粒度整份 `notesSha256`：每条判断/解释绑定其实际读取的 `{ statementSelector, perItemLinks, checkedTableAndSelector, checkOutcomes, citedResourceDigests, upstreamStaticInputDigests, figureRevisionsAndMarks, stepReceipts }`；
  - 上游 `daily.csv` 再次变化时精准触发待复核并立即清除旧推荐/高亮；仅在笔记末尾加无关注释时局部判断保持有效；`synthesizer.ts` 保存前重新校验投影，目标已变则丢弃迟到模型响应。
- **先按共同权限裁剪来源，再生成文本**：
  - 派生标题、解释、理由与建议在送入模型前和下发客户端前，均按**正文来源 + 全部输入依赖 + 目标对象的共同权限交集**过滤；依赖不明或权限不足时整段不返回（绝不下发后用 CSS 隐藏）；撤权或切换身份时立即清空缓存、历史预览与剪贴板候选。

---

## 3. 验收门禁汇总

- **身份与弃权门禁**（`WP-06`, `WP-11`）：同表乱序、同句重复、改字（`May → Mayy`）、草稿分歧、跨独立项目同文、生成中变更、撤权回归中，**已知歧义误绑率 = 0%**，正例精确绑定保留率 100%。
- **失效精确性门禁**（`WP-11`）：复现方案二 §04 十次观测矩阵——上游 `daily.csv` `116 → 117 → 111` 变更 100% 触发依赖重审，笔记末尾追加独立注释 0% 误触发局部重算。
- **核对与跃迁门禁**（`WP-09`, `WP-10`）：PDAC `-0.0` 假冲突 = 0 且冷读自动产出 `140 → 48` 与外分泌列归零摘要；`E2` 另存新表旧结论 100% 标为 `choice-superseded`；单车案例总量图引用准确标记会员子句未覆盖；动态参数 100% 诚实报 `incomplete`。
