# 02 · 架构与协议设计：服务端同源构建、增量缓存与 `graph.read` 渐进式契约

> 上一卷：[01 · 现状模型、实测表现与四重瓶颈](01-current-model-and-bottlenecks.md) · 返回目录：[报告总览](README.md) · 下一卷：[03 · 图谱结构精化与 Agent 协作工作流](03-model-refinements-and-agent-workflow.md)

针对[第一卷](01-current-model-and-bottlenecks.md)定位的“浏览器端拼装孤岛”、“本机权限墙阻断”与“全量图谱撑爆上下文”三大工程瓶颈，本卷给出服务端同源下沉架构、两级增量缓存机制以及面向 Agent 的单一只读契约 `graph.read` 的完整设计。

---

## 1. 架构边界与四项刚性不变量

将分层工作图谱从前端视图迁移至本地服务端时，必须严格遵守系统的组件所有权与行为边界，任何优化均不得突破以下四项不变量：

1. **所有权边界清晰，不制造第二套状态源**：
   - 分层工作图谱属于**应用容器层（Application Container）的跨组件只读投影**。它只读取并连接各功能组件已持有的事实（会话记录、共享文档缓冲区、已注册文件快照、交互式 R/Python 单元、终端命令记录），不接管也不复制底层功能组件的存储格式与写入逻辑。
   - 各资源继续保留各自独立的版本或内容摘要（如文档的 `version`、文件快照的 `{ id, version }`、会话的 `version` / `sourceCursor`），**绝不引入虚假的“全局科学版本号”或跨组件事务锁**。
2. **纯有界观察，零运行时副作用**：
   - 读取图谱在任何情况下都**不得启动、唤醒、重连或恢复**任何计算运行时（包括托管执行守护进程、R/Python 交互内核、内置 ACP 进程或外部 Agent 会话）。
   - 当某个可选功能组件在当前项目中未启用或不可用（例如未启用终端组件或交互式内核），图谱构建器直接跳过该数据源并在返回的 `sources` / `gaps` 元数据中如实标注，绝不隐式安装组件或中断整体图谱读取。
3. **四类事实严格分离**：
   - 返回结构必须把**步骤/命令执行结束（Execution Outcome）**、**文件字节快照捕获与校验（Artifact Capture / Integrity）**、**领域质量检查（Domain Check）**和**笔记或模型文字陈述（Declared Claim / Explanation）**区分在不同字段与证据基底（`basis`）中，绝不能因为某条结论引用了某文件且命令退出码为 0，就把该结论标为“已验证正确”。
4. **权限最小化与项目作用域封闭**：
   - 向已授权项目的 Agent 开放图谱读取，仅授予**当前项目边界内的工作结构只读视图**；任何离开项目根目录及显式挂载源目录（`@<sourceId>/...`）的外部路径一律在构建期过滤丢弃，内部状态目录（`.rho`、`.git`）一律屏蔽，且不附带任何会话继续、消息发送或权限审批能力。

---

## 2. 服务端同源构建与两级增量缓存设计

### 2.1 六路输入的服务端进程内汇聚

在本地服务端内部建立统一的 `WorkLayersService`（按项目实例隔离），将原先分散在浏览器四个异步钩子中的分页网络请求改为进程内有界直接读取：

```mermaid
flowchart TD
  subgraph Inputs["进程内六路只读数据源"]
    I1["内置会话存储<br/>（排除已移入回收站的会话）"]
    I2["外部原生会话只读投影<br/>（Claude Code / Codex / Harness，按原生 sessionId 去重）"]
    I3["交互式内核记录<br/>（人类执行的 R/Python 单元及读写文件）"]
    I4["伪终端命令记录<br/>（按键入主体归属或独立成组）"]
    I5["项目目录与挂载源目录文件元数据<br/>（单次有界遍历，记录路径/大小/修改时间/类别）"]
    I6["项目笔记当前文本 + 已捕获历史快照<br/>（优先读共享未保存缓冲区，否则读磁盘）"]
  end

  subgraph Cache["两级内存增量缓存（按项目隔离、LRU 有界淘汰）"]
    L1A["L1-A 会话回合缓存<br/>Key: sessionId + version/sourceCursor"]
    L1B["L1-B 笔记快照文本缓存<br/>Key: resourceId + resourceVersion（内容寻址不可变）"]
    L2["L2 合成图谱缓存（WorkLayers 实例）<br/>Key: 上游源指纹向量 + 文件树指纹 + 笔记缓冲区版本"]
  end

  I1 & I2 --> L1A
  I6 --> L1B
  L1A & L1B & I3 & I4 & I5 --> L2
```

这里有三个关键的细节保证人机所见严格一致：
- **原生会话去重**：若一个在外部终端启动的 Claude Code 或 Codex 会话后来在应用面板中被接续（Continue），其原生 `sessionId` 相同，构建器与浏览器一样将其合并为单条会话，不会在图谱中出现“外部副本 + 内部副本”的双重计数；已移入回收站的会话同样不通过原生记录重新冒出。
- **项目笔记优先读取共享未保存缓冲区**：若用户或 Agent 正在编辑器中修改 `project-notes.md` 且尚未落盘，服务端直接从共享文档服务读取最新缓冲区文本解析 `SessionMeaning`（超长时按既有字节上限保护），保证刚写下的待办或结论立即反映在图谱中。
- **稳定确定性的节点 ID**：所有层级节点的 ID 生成规则保持完全确定性：
  - 工作空间：`w`
  - 工作线：`l:<conversationId>` 或 `l:notes:<sectionTitle>`
  - 会话分组：`t:<conversationId>`
  - 提问/回合：`a:<conversationId>/<messageId>`
  - 语义活动：`v:<conversationId>/<messageId>:<leadKey>`
  - 记录步骤：`s:<conversationId>/<messageId>:<stepKey>`
  - 笔记结论：`c:<lineId>:<lineNumber>`

  确定性 ID 意味着：**无论用户在浏览器上指着哪张卡片提问，还是 Agent 在多轮工具调用之间跨模式追查，同一个节点在两端永远叫同一个名字**。

### 2.2 两级增量缓存机制（消除重复解析开销）

在包含 16–25 个会话、数千个步骤的项目中，绝大部分历史会话和历史笔记快照都是**完全静止**的，只有当前正在进行的 1 个会话或最新修改的 1 个文件在变化。两级缓存利用这一局部性将开销降到最低：

1. **L1 单源缓存（细粒度复用）**：
   - **已完结会话回合缓存**：内置会话以 `(conversationId, version)` 为键，外部会话以 `(sessionId, sourceCursor, lastAt, state)` 为键，缓存归一化后的 `GraphTurn[]`。当第 17 个会话正在运行时，前 16 个历史会话的 JSON 读取与回合转换开销为 **0**。
   - **笔记历史快照缓存**：`project-notes.md` 的历史捕获快照以内容摘要 `{ id, version }` 寻址，字节内容天然不可变。服务端在有界内存池（如单项目最多缓存 128 个历史笔记版本、单版本上限与笔记标题解析上限一致）中缓存解码后的文本，彻底省去浏览器此前每次重开页面都要分批拉取全部历史快照的开销。
2. **L2 合成图谱短期缓存（跨连续查询复用）**：
   - 当一个 Agent 进入项目时，往往会在几秒内连续发起 2–4 次图谱查询（先调一次 `overview`，再对某条结论调 `support`，再对某个报错节点调 `node`）。
   - L2 缓存将当前项目的上游指纹向量（各会话版本、内核单元游标、终端命令序列、笔记摘要及文件树目录快照）映射至构建好的 `WorkLayers` 对象。只要连续几次只读调用之间项目未发生新写入，后续下钻查询**完全无需重新建图**，直接在内存索引上以亚毫秒级完成切片返回；若有正在运行的回合，仅刷新 `running` 节点的持续时间字段。

---

## 3. `graph.read`：单一契约、四模式渐进式回读协议

### 3.1 为什么必须收敛为单一操作 `graph.read`？

在外部与内置 Agent 使用的分层工具协议中，Agent 通过四个固定入口与工作台交互：
1. `rho_index`（或命令行 `rho tool index`）：按组件或关键词检索可用操作目录及 `catalogRef`；
2. `rho_resolve`（或 `rho tool resolve`）：按需解析所选操作的输入/输出 Schema、不变式条件与关联操作指引（Skill），获取 `contractRef`；
3. `rho_call`（或 `rho tool call`）：携带 `contractRef` 执行具体操作；
4. `rho_read`（或 `rho tool read`）：当单次返回结果体积较大时，凭结果引用按字段或数组分页按需拉取，无需重跑原操作。

在这一机制下，将图谱读取设计为**单一操作 `graph.read`**（归属应用层 `owner: "rho"`，`effect: "read"`，且不使用默认被发现层过滤的 `project.*` 前缀）具有显著优势：
- **省去多次契约解析往返**：Agent 只需 `rho_resolve` 一次 `["graph.read"]`，即可在同一会话中自由切换概览、下钻、溯源与检索，不必为 `graph.overview`、`graph.node`、`graph.support`、`graph.search` 消耗四倍的契约解析上下文；
- **严控单连接方法配额**：不挤占分层连接描述符的方法数量预算；
- **浏览器亦可复用**：浏览器端打开图谱或概览页时也可以直接调用或订阅同一结构，逐步淘汰前端繁琐的多路轮询拼装代码。

### 3.2 输入参数契约（Input Schema）

`projectId` 由服务端的私有连接凭据自动注入（对 Agent 侧透明），Agent 传入的输入结构如下：

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "mode": {
      "enum": ["overview", "node", "support", "search"],
      "description": "读取模式；省略时若提供了 nodeId 则为 node，提供了 claimId/path 则为 support，提供了 query 则为 search，否则默认为 overview。"
    },
    "nodeId": {
      "type": "string",
      "maxLength": 256,
      "description": "mode=node 时必填：要展开查看的节点 ID（如 w、l:...、t:...、a:...、v:...、s:...）。"
    },
    "claimId": {
      "type": "string",
      "maxLength": 256,
      "description": "mode=support 时可选：要追溯证据链的项目笔记结论或选择 ID（如 c:...）。"
    },
    "path": {
      "type": "string",
      "maxLength": 1024,
      "description": "mode=support 时可选：要追溯生成来源与下游结论的项目内文件路径（相对路径或 @<sourceId>/...）。"
    },
    "query": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "mode=search 时必填：跨层级匹配标题、意图话语、命令、文件路径或结论文本的关键词。"
    },
    "before": {
      "type": "string",
      "format": "date-time",
      "description": "可选时间截断面（ISO-8601）：仅观察该时刻及之前已发生的记录，用于历史时间点回放复核。"
    },
    "limit": {
      "type": "integer",
      "minimum": 1,
      "maximum": 200,
      "description": "子节点、检索命中或输出行数的单次返回上限（默认 50）。"
    },
    "offset": {
      "type": "integer",
      "minimum": 0,
      "description": "子节点或检索列表分页偏移（默认 0）。"
    }
  }
}
```

> **人性化默认推断**：即使模型省略了 `mode` 字段，只要传入了 `nodeId` 就自动走 `node`，传入了 `claimId` 或 `path` 就走 `support`，传入了 `query` 就走 `search`，空对象 `{}` 就返回 `overview`——彻底消除模型因漏填枚举字段而触发参数校验失败的摩擦。

---

### 3.3 四种读取模式的输出结构与典型示例

所有模式的顶层响应均共享统一的观察元数据头，标明当前项目游标、观察时间、数据源可用状态以及是否有未读/省略项：

```json
{
  "observedAt": "2026-12-03T17:20:00.000Z",
  "cursor": 148,
  "mode": "overview",
  "sources": {
    "conversations": "available",
    "externalSessions": "available",
    "notebook": "available",
    "terminal": "available",
    "notesVersions": { "read": 23, "kept": 23, "unread": 0 }
  },
  "omitted": { "sessions": 0, "turns": 0, "items": 0 }
}
```

下面分别说明四种模式的主体载荷设计：

#### 模式一：`overview`（全局概览——默认首跳入口，通常仅 2–8 KiB）

面向刚进入项目的 Agent，一次性回答五个核心问题：**“有哪些工作线？谁依赖谁？产出了哪些关键文件？项目笔记写了哪些结论、有没有过期？有没有正在跑或失败的步骤？”**

```json
{
  "mode": "overview",
  "summary": {
    "lines": 3,
    "quietLines": 1,
    "conversations": 5,
    "asks": 11,
    "activities": 37,
    "steps": 237,
    "failedSteps": 2,
    "running": false,
    "claims": { "total": 4, "made": 3, "named": 1, "none": 0, "stale": 1 }
  },
  "lines": [
    {
      "id": "l:c1",
      "title": "PA14 突变体运动性与共培养表型预处理",
      "said": "清洗各菌株表型测量表并导出标准化汇总",
      "quiet": false,
      "running": false,
      "start": "2026-11-10T09:12:04.000Z",
      "end": "2026-11-10T09:28:41.000Z",
      "counts": { "talks": 1, "asks": 3, "steps": 64, "failed": 0 },
      "talks": [
        { "id": "t:c1", "conversationId": "c1", "agent": "Claude Code", "title": "表型数据清洗", "asks": 3, "steps": 64, "failed": 0 }
      ],
      "used": [{ "path": "data/phenotypes_raw.csv", "fromLine": null }],
      "made": [{ "path": "results/phenotypes_clean.csv", "existing": false, "latestResource": { "id": "8f2a...", "version": "3c91..." } }]
    },
    {
      "id": "l:c2",
      "title": "RNA-seq 差异表达与通路富集对比",
      "said": "结合表型分组比较 lasR 与 rhlR 突变体转录组重叠情况",
      "quiet": false,
      "running": false,
      "start": "2026-11-10T10:05:12.000Z",
      "end": "2026-11-10T12:36:10.000Z",
      "counts": { "talks": 2, "asks": 7, "steps": 168, "failed": 2 },
      "talks": [
        { "id": "t:c2", "conversationId": "c2", "agent": "Claude Code", "title": "DESeq2 差异分析", "asks": 5, "steps": 140, "failed": 2 },
        { "id": "t:c3", "conversationId": "c3", "agent": "Codex", "title": "补充交互检验", "asks": 2, "steps": 28, "failed": 0 }
      ],
      "used": [
        { "path": "results/phenotypes_clean.csv", "fromLine": "l:c1" },
        { "path": "data/rnaseq_counts.csv", "fromLine": null }
      ],
      "made": [
        { "path": "scripts/rnaseq_overlap.R", "existing": false, "latestResource": { "id": "41b0...", "version": "92de..." } },
        { "path": "results/rnaseq_mutant_overlap.csv", "existing": false, "latestResource": { "id": "77e1...", "version": "a405..." } },
        { "path": "figures/mutant_volcano.png", "existing": false, "latestResource": { "id": "19c4...", "version": "f08b..." } }
      ]
    }
  ],
  "flows": [
    { "from": "l:c1", "to": "l:c2", "paths": ["results/phenotypes_clean.csv"] }
  ],
  "claims": [
    {
      "id": "c:l:c2:42",
      "line": "l:c2",
      "kind": "finding",
      "text": "lasR 与 rhlR 下调基因存在显著核心重叠（FDR < 0.05 共 184 个基因）",
      "paths": ["results/rnaseq_mutant_overlap.csv", "figures/mutant_volcano.png"],
      "ground": "made",
      "written": { "stepId": "s:c2/m5:n16", "at": "2026-11-10T11:50:24.000Z", "notesVersion": 16, "notesTotal": 23 },
      "staleFiles": [
        { "path": "results/rnaseq_mutant_overlap.csv", "later": "kept", "boundResource": { "id": "77e1...", "version": "1102..." }, "currentResource": { "id": "77e1...", "version": "a405..." } }
      ]
    },
    {
      "id": "c:l:c2:51",
      "line": "l:c2",
      "kind": "choice",
      "text": "收缩估计采用 apeglm 而非 normal 先验，保留大效应基因折叠倍数稳定性",
      "alternatives": ["normal 先验在低计数基因上过度压缩极端 log2FC"],
      "paths": ["results/rnaseq_mutant_overlap.csv"],
      "ground": "made",
      "written": { "stepId": "s:c2/m4:n12", "at": "2026-11-10T11:20:10.000Z", "notesVersion": 12, "notesTotal": 23 },
      "staleFiles": []
    }
  ]
}
```

注意上面 `staleFiles` 字段的威力：Agent **无需逐个打开文件比对时间戳或哈希**，一眼就能从 `overview` 看到结论 `c:l:c2:42` 写于 `11:50:24`（当时绑定的是 `1102...` 版本），而后来会话 `c3` 在 `12:36:10` 重新生成了 `a405...` 版本的 `rnaseq_mutant_overlap.csv`，结论尚未同步复核！

---

#### 模式二：`node`（按层逐级下钻）

当 Agent 需要查看某条工作线、某个会话、某次提问、某段活动或某个具体报错步骤时，传入 `nodeId` 展开下一层：

- 展开 `line`（如 `l:c2`）→ 返回其下的 `talks`（若多会话）或直接返回 `asks`，以及聚合到各子节点的文件触达 `links`；
- 展开 `ask`（如 `a:c2/m5`）→ 返回提问原文、最终回答摘要，以及自动归纳出的 `activities` 列表（例如 `look`、`build` [含 `edits: 3, runs: 2, rounds: 2, failed: 1`]、`notes`、`answer`）；
- 展开 `activity`（如 `v:c2/m5:tool-4`）→ 返回该活动内的有序 `steps` 列表；
- 展开 `step`（如 `s:c2/m5:tool-7`）→ 返回最底层的**记录详情**：
  - 执行的命令或交互式单元代码（有界长度）；
  - Agent 当时声明的动作目的（`said` / `purpose`）；
  - 真实结果状态（`returned` / `failed` / `rejected` / `requested` / `unknown`）与退出码（如 `Exit 1`）；
  - 保留的输出尾部（如最后 20 行 / 2 KiB 标准错误，即报错堆栈所在位置，附 `cut` 截断标记）；
  - 该步骤直接关联的文件触达列表（含 `verb`、`basis`）及当时捕获的精确快照引用 `{ id, version }`。

同时，每次 `node` 响应都会附带 `ancestors` 面包屑数组（从当前节点到 `w`），让 Agent 随时清楚当前所处的上下文位置。

---

#### 模式三：`support`（针对结论或文件的反向证据链溯源）

当用户询问“这张图是怎么算出来的？”、“为什么笔记里的数字和现在表格里不一样？”，或 Agent 接手修复一个残缺产物时，直接调用 `{ "claimId": "c:l:c2:42" }` 或 `{ "path": "results/rnaseq_mutant_overlap.csv" }`：

```json
{
  "mode": "support",
  "target": { "kind": "claim", "id": "c:l:c2:42", "text": "lasR 与 rhlR 下调基因存在显著核心重叠..." },
  "ground": "made",
  "writtenBy": {
    "stepId": "s:c2/m5:n16",
    "title": "Edited project-notes.md",
    "turn": "c2/m5",
    "at": "2026-11-10T11:50:24.000Z",
    "notesResource": { "id": "55a1...", "version": "880f..." }
  },
  "files": [
    {
      "path": "results/rnaseq_mutant_overlap.csv",
      "category": "results",
      "boundAtClaim": { "id": "77e1...", "version": "1102..." },
      "latestCaptured": { "id": "77e1...", "version": "a405..." },
      "later": "kept",
      "makers": [
        { "stepId": "s:c2/m5:run-2", "activityId": "v:c2/m5:w1", "lineId": "l:c2", "title": "Rscript scripts/rnaseq_overlap.R", "verb": "changed", "basis": "observed", "at": "2026-11-10T11:46:02.000Z", "outcome": "returned" },
        { "stepId": "s:c3/m2:cell-4", "activityId": "v:c3/m2:c1", "lineId": "l:c2", "title": "Ran a cell in the live session", "verb": "wrote", "basis": "observed", "at": "2026-11-10T12:34:18.000Z", "outcome": "returned" }
      ]
    },
    {
      "path": "scripts/rnaseq_overlap.R",
      "category": "code",
      "later": false,
      "makers": [
        { "stepId": "s:c2/m5:w1", "activityId": "v:c2/m5:w1", "lineId": "l:c2", "title": "Wrote scripts/rnaseq_overlap.R", "verb": "wrote", "basis": "reported", "at": "2026-11-10T11:44:10.000Z", "outcome": "returned" }
      ]
    }
  ],
  "openInputs": ["data/rnaseq_counts.csv", "results/phenotypes_clean.csv"],
  "stepCount": 12,
  "activityCount": 3
}
```

通过这一次调用，Agent 立即拿到：
1. 支撑这条结论的 **12 个步骤、3 个活动**（而不是去翻几千步历史）；
2. 该结果文件先后被 `c2` 的脚本运行和 `c3` 的交互式单元写入过两次，因此 `later: "kept"`；
3. 整条计算链最上游依赖的未由本链生成的输入文件 `openInputs`（其中 `results/phenotypes_clean.csv` 可继续溯源至工作线 `l:c1`，`data/rnaseq_counts.csv` 为原始输入表）。

---

#### 模式四：`search`（跨层级精准检索）

传入 `{ "query": "apeglm" }` 或 `{ "query": "volcano" }`，服务端在内存图谱的所有节点标题、`said` 说明、命令详情、文件路径及笔记结论中做大小写不敏感匹配，按相关性与时间倒序返回有界列表：
- 每条命中包含 `kind`（`line` / `talk` / `ask` / `activity` / `step` / `claim` / `file`）、`id`、命中摘要以及从根到该节点的 `ancestors` 标题链；
- Agent 可直接拿命中项的 `id` 进入 `node` 或 `support` 查看上下文。

---

## 4. 权限裁剪与资源保护预算表

为了确保 `graph.read` 在长程大项目与受限连接下始终安全、可预测，协议明确规定受保护资源、可配置上限以及超限时的诚实退化行为（**绝不因超限静默丢弃不确定性或中断无关任务**）：

| 受保护资源 | 默认预算配置 | 超限退化行为（保留已得事实与不确定性） |
| --- | --- | --- |
| **单次建图扫描的会话与消息总数** | 内置与外部会话无硬性丢弃上限；分页加载内部按批流式聚合，单项目 L1 缓存上限 `maxCachedSessions = 128` | 超出缓存容量的冷门旧会话按 LRU 淘汰内存缓存，下次读取时从磁盘重读，不丢失历史节点；若个别损坏会话读取失败，保留其余全部会话并在 `omitted` / `sources` 中记录缺口。 |
| **项目笔记历史快照比对数量** | 单项目缓存与扫描上限 `maxNotesVersions = 128`，单快照最大读取字节 `256 KiB` | 若历史快照超出上限或某早期版本无法读取，晚于未读快照首次出现的结论将 `written` 诚实置为 `null`（并在 `sources.notesVersions.unread` 计数），绝不伪造更晚的首次写入步骤。 |
| **`graph.read` 单次响应列表长度与字节数** | `limit` 默认 `50`（最大 `200`）；单步骤内联输出尾部最多 `2 KiB` / `20 行`；整包超过大响应阈值时自动转交 `rho_read` 引用分页 | 返回前 `limit` 项，并在 `omitted.items` 报告剩余条数及下一页 `offset`；步骤输出超出部分标记 `cut: true`，引导按需读取完整日志或资源。 |
| **敏感路径与跨作用域信息裁剪** | 仅允许项目根目录相对路径与已登记 `@<sourceId>/...` 路径；提问与回复摘要在 `overview` / `node(line|talk)` 层截断至 `240` 字符 | 命令行或外部转录中出现的项目外绝对路径、`.rho` / `.git` 内部文件一律不生成文件节点与触达边；Agent 仅在显式下钻到特定 `ask` / `step` 时读取对应工作文本，且无法获取任何凭据或会话控制权。 |
| **L2 合成图谱内存驻留** | 单项目保留最新 1 份合成 `WorkLayers`，空闲超时（如 `5 分钟` 无访问）自动释放引用 | 空闲项目零常驻图谱内存开销；下次调用按 L1 缓存快速重建。 |

---

## 小结

通过将图谱构建下沉至服务端、配备两级版本感知缓存，并以单一 `graph.read` 操作提供 `overview` → `node` / `support` / `search` 的四模式渐进式回读，系统在不突破任何权限与运行时边界的前提下，让 Agent 获得了与人类画布完全同源、上下文开销可控的“全局视野 + 局部显微镜”。

接下来，[第三卷](03-model-refinements-and-agent-workflow.md)将解决图谱计算模型本身在真实项目中暴露出的两个结构盲区，并给出 Agent 如何使用这张图谱的标准协作工作流。
