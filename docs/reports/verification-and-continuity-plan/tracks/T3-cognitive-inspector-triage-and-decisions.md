# T3 · 接手者四栏影响分诊、原画布认知检查器与回答处置恢复状态机

> 返回总纲：[README.md](../README.md) · 并行调度：[PARALLEL-DAG.md](../PARALLEL-DAG.md)  
> 包含工作包：[WP-14](../cards/WP-14-four-column-triage-and-inline-capsules.md)（Wave 3） · [WP-15](../cards/WP-15-cognitive-inspector-and-column-trials.md)（Wave 3） · [WP-16](../cards/WP-16-answer-decision-and-followup-recovery.md)（Wave 3）

---

## 1. 设计原则：统一画布、人机对称分诊、绝不越权代决

1. **保留原有 `WorkLayers` 统一画布**：画布负责空间定位与输入→产物主线排布，不在旁边另画第二套论证图坐标系；关于选中对象的问题、依据、部分覆盖、异议、备选与列试算统一在现有的可拖拽宽版 `GraphInspector`（`360–820 px` / 宽版 `780 px`）中渐进展开。
2. **人机看到同一份影响分诊**：Studio 的 `Overview` 与 Agent 调用的 `rho_graph_read` 基于同一套纯规则把既有结论与图表归入四个清晰状态，既不漏掉“另存新表导致的隐性失效”，也明确保护“未受影响的完好分支无需推倒重跑”。
3. **四种决定严格落回各自原对象**：方法取舍写 `project-notes.md` `Choice`，局部质疑写便签锚点，批注回复处置走 `annotation.decide`，整轮回答采纳/退回走本机人专属的 `conversation.decide`——绝不沿文件引用跨对象传递“已批准”，也绝不把最新一条状态覆盖其余三条并存事实。

---

## 2. 工作包工程规约

### 2.1 `WP-14`：接手者四栏影响分诊与行内 `旧值 → 新值` 证据胶囊（Wave 3）

在 [perspective.ts](../../../../src/perspective.ts)、[graph-overview.ts](../../../../src/graph/graph-overview.ts)、[hot-graph.ts](../../../../src/graph/hot-graph.ts) 与 [answer-board.ts](../../../../src/answer-board.ts) 建立对称的四栏分诊投影，并在 [note-update.tsx](../../../../web/note-update.tsx) / [project-notes.tsx](../../../../web/project-notes.tsx) / [graph-findings.tsx](../../../../web/graph-findings.tsx) 呈现拉取式行内胶囊：

| 分诊栏位 | 归入条件（确定性纯规则） | 对人与 Agent 展示的关键事实 |
| :--- | :--- | :--- |
| **1. `Conflicts`（有明确冲突）** | 已声明核对项（字段、行数、静态参数或已绑定图元）与当前绑定资源版本不符 | 具体冲突字段、报告值 vs 表格实际值、所涉声明脚本/方法路径 |
| **2. `Affected by Changes`（受上游变更影响待重审）** | ① `citedPaths` 绑定快照已更新；② 所依赖的 `Choice` 为 `choice-superseded`；③ `partialPropagationRisks`（上游表比下游图新）；④ 出现未纳入血缘的新输入表 | 挂载 `WP-10` 的 `旧版 → 新版` 跃迁摘要（如 `140 → 48 行`、指定行 `旧值 → 新值`）或替代它的新 `Choice` |
| **3. `Incomplete / Deferred`（核对不完整或暂缓）** | ① 未完结交接便签线程；② `FindingCheck` 为 `incomplete`（缺唯一键、超预算、动态参数、单车式部分子句覆盖）；③ 笔记显式标记暂缓归因/待独立证据 | 明确列出尚未证实的子句、缺口原因与原锚点便签入口（未记录 ≠ 已解决） |
| **4. `Intact`（未受影响仍有效）** | 上游输入字节、关联脚本、绑定资源及所倚靠的 `Choice` 均未变动的独立分支 | 明确提示接手者与 Agent **可直接复用，无需重跑** |

- **上下文预算硬约束**：`rho_graph_read(mode: 'overview')` 中的四栏分诊采用定额摘要（每栏计数 + Top-K 指针，总响应严控 `<= 4,096 B`），完整跃迁明细通过 `mode: 'support'` 按需拉取。

### 2.2 `WP-15`：认知检查器、只读列试算与前提/改稿分级质疑（Wave 3）

全部代码置于延迟加载的 Graph 分包内（[graph-inspector.tsx](../../../../web/graph-inspector.tsx)、新增 `web/graph-inspector-trial.tsx`、[graph.tsx](../../../../web/graph.tsx)、[graph.css](../../../../web/graph.css)），**首包增量 = 0 B**：

1. **检查器可追溯阅读路径**：
   - 选中原句依次展示：原句与覆盖范围（含部分覆盖提示与 `rounded` 原值）→ 一句话差异 → 逐项字段/声明核对 → 适用条件或 `Choice` 分项备选（各自独立 `links`，无理由写“未说明”）→ 原件入口与下一步；
   - 查看原件返回时恢复选中对象、画布缩放与滚动位置；若对象已被删改且无法唯一重锚定，停在历史位置提示重定位，**严禁跳到第一条相似原句**；
   - 返回项目时恢复上次浏览位置或按工作线浏览，禁止由模型替用户自动挑一个“最重要问题”强行居中。
2. **只读列试算（临时缩小观察范围）**：
   - 仅对同一 `(project, notesSnapshot, workLine, tableVersion, keyColumn, comparableFields)` 成组开放多选列排除；主键列禁止排除；切换表、换版本、换权限、离开组或关闭即自动清空；
   - **机械依赖联动**：读取 `WP-09` 的 `dependedFields`——排除 `filter` 列时一并移除依赖 `filter` 的方法/脚本声明比较（如臭氧六月字段冲突 `7/12 → 4/9`，声明比较变为“不再适用”，五月和八月数值差异照常保留），绝不用正则猜英文报错；
   - **诚实试算状态**：有冲突优先示警并保留未知项；`0` 冲突但含未知项时显示“未知”；全部排除显示“无剩余项”；仅当剩余项均已核对且无任何限制时才显示“试算范围内一致”；
   - **零副作用隔离**：试算与历史回看模式下**全部禁用保存、便签提交、交接、发送、采纳与批量操作**，且切换试算/回放/检查器**绝不触发后台 `project.graph.synthesize` 模型调用**；按 `Esc` 优先退出试算，第二次 `Esc` 再收起检查器。
3. **区分“质疑共用适用前提”与“只质疑改稿”**：
   - 对接既有便签锚点与意图（`audit` / `revise` / `protect` / `compare`）：质疑共用适用前提（如“两种筛选在本范围是否可视作等价”）时，依赖该前提的相斥建议同时标为待核，但不抹除原始字面差异，也不连带取消其他月份的独立数值冲突；只质疑“应当改稿”时仅暂停改稿建议。

### 2.3 `WP-16`：`conversation.decide` 点击前文件漂移核对与跟进消息独立恢复（Wave 3）

修复方案二 §05 本地服务实测暴露的两处高危状态机缺陷（[web/answer-board.tsx](../../../../web/answer-board.tsx)、[src/conversations.ts](../../../../src/conversations.ts)、[src/operations/handlers/conversation.ts](../../../../src/operations/handlers/conversation.ts)）：

1. **按捕获快照摘要对比当前文件，替代 `mtime > decidedAt + 1s`**：
   - `conversation.decide` 记录的是该轮回答捕获的 `results` 快照版本；即使本机人在点击“采纳”**之前**已经改了磁盘文件，界面也必须准确对比捕获快照版本与当前磁盘/缓冲区摘要，明确提示*“采纳的是回答所附版本。当前文件另有变化。”*（无捕获快照时诚实显示无捕获版本）。
2. **拆开“记录决定”与“发送修改请求”的请求身份与恢复流**：
   - 保持 `browser:local` 本机人专属硬边界（拒绝 Agent、配对端与 `operator`；Graph Inspector P1 仅提供跳转至原回答完成决定，不增设第二写入口）；
   - 为 `conversation.decide`（`decisionChangeId`）与 `conversation.send`（`followUpRequestId`）分别持久化独立请求身份，明确呈现四态：
     - **已记录退回，消息未发出**：第二步发送校验失败或网络中断时，界面锁住已生效的退回决定，**仅暴露“补发/编辑修改请求”按钮**，彻底杜绝重新走完整流程重复追加决定；
     - **送达未确认**：页面重载后若发送结果未知，先重读会话按原请求标识查证；查无确证时显示*“送达未确认”*，绝不自动重发；
     - **后续已有新处置**：多窗口并发下另一窗口已签发新决定 `B` 取代 `A` 时，展示最新处置链并暂停旧跟进草稿；
     - **已发送修改请求，等待后续工作**：请求送达后不伪装为“已修改完成”。

---

## 3. 验收门禁汇总

- **四栏分诊对称门禁**（`WP-14`）：同一项目在 `Overview` 与 `rho_graph_read(overview)` 四栏归类计数 100% 一致，且 `overview` 载荷 `<= 4,096 B`。
- **认知检查器与包体积门禁**（`WP-15`）：复现方案二 11 种状态与臭氧/单车交互；`check:pack` 首包体积保持 `< 750 KiB`（`gzip < 250 KiB`）；Chrome `1440 / 1024 / 768 / 390 px` 深浅主题与 `en / zh-CN` 检查 `0` 页面错误。
- **回答处置状态机门禁**（`WP-16`）：复跑方案二 `answer.py` 四步序列（点击前改盘 → 退回后空消息报错 → 原 `changeId` 迟到重试 → 同标识重复发送），界面四态提示 100% 准确且 `0` 重复签发决定。
