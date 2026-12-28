# T5 · 双路径写作指引、未保存缓冲安全回执与共享离线复核

> 返回总纲：[README.md](../README.md) · 并行调度：[PARALLEL-DAG.md](../PARALLEL-DAG.md)  
> 包含工作包：[WP-08](../cards/WP-08-dual-path-writing-guidance-and-skill.md)（Wave 1） · [WP-12](../cards/WP-12-buffer-safe-notes-append-and-stop-check.md)（Wave 2） · [WP-17](../cards/WP-17-branch-comparison-and-offline-verifier.md)（Wave 3）

---

## 1. 解决的三处 Agent 闭环断层

1. **会话写作指引路径漏覆盖与字节超限风险（方案三 §P0·3 实测校准）**：
   - `claude-cli` 实际走动态 `notesInstructions`，仅特定 Claude ACP 配置走 `staticNotesInstructions`；若只改一处会漏掉真实主力入口；
   - 静态分支当前已有 `2,503 B`，直接追加 212 B 会冲到 `2,715 B` 击穿 `2,600 B` 预算上限。
2. **Agent 写笔记时缺乏尊重共享未保存缓冲区的即时核对反馈，且收尾提醒串会话（方案一 §二.第3层）**：
   - `notes.append`（[routes/notes-append.ts](../../../../src/routes/notes-append.ts)）在人类打开 Studio 修改笔记尚未保存时，必须在合并后的内存 `finalDoc.content` 上运行纯函数核对，绝不能为跑核对强行覆盖磁盘冲掉人类的未保存编辑与 Undo；
   - `evaluateStopCheck`（[src/graph/cli.ts](../../../../src/graph/cli.ts)）需要严格绑定当前 `runningConvId`，避免把历史其他会话遗留的问题反复拦在当前会话退出点。
3. **跨分支结果对照与双导出离线复核缺少统一纯校验内核（方案一 §二.第4层）**：
   - 不同参数/分支的对照需要明确披露未隔离的共享项目文件；
   - `evidence.export` 与 `workspace.export` 权限边界不同，但离线复核（`rho --verify-evidence`）需要共用同一套纯校验内核。

---

## 2. 三大工作包工程规约

### 2.1 `WP-08`：双路径 `<= 2,600 B` 会话写作指引与 `rho.clear-writing` 升级（Wave 1）

1. **同时覆盖 `notesInstructions` 与 `staticNotesInstructions`（[src/conversation/driver.ts](../../../../src/conversation/driver.ts), [src/project-notes.ts](../../../../src/project-notes.ts)）**：
   - 压缩静态分支重复的会话定位、笔记与扫描样板说明，在两条分支同步注入自洽结论核心短稿（约 212 B）：
     > `Include decisive limits in each copyable conclusion. Read rho.clear-writing via skill.read before reports or reviews, lead tables with IDs and key results, and keep chat to the qualified finding and main link.`
   - **预算硬门禁**：逐一核对全部 8 种开关配置（含最长实际会话 ID、工作图与 Notebook 同时开启、权限与未知状态提示），静态与动态分支均严格 **`<= 2,600 B`**（目标静态 `~2,531 B`、动态 `~2,468 B`），且不破坏 Turn-1 前缀缓存不变性与句首 `/command` 零偏移。
   - **融合方案二 §06 Agent 维护纪律**：写可核查 `Finding` 时提供精确路径与可确定的行键/字段（缺键说明欠缺，**严禁为消除红标篡改报告数字**）；仅在存在真实方法分叉时写 `Choice` 及备选各自的链接；用户要求在聊天直接给全内容时尊重用户指定形式。
2. **升级按需技能 [skills/rho/operations/rho-clear-writing/SKILL.md](../../../../skills/rho/operations/rho-clear-writing/SKILL.md)**：
   - **最小可复制单元自洽**：单独复制首段、综述正文、主表行或图注时，关键口径、比较方向限制与数据版本依然完整；不向用户指定的机器可读 CSV 插入破坏解析的说明行；
   - **主结果表先服务读者**：新生成的结果表将标识列、组别核心数值、差值、效应大小与达标判断前置，诊断列后置（既有原始 CSV 保持不改）；
   - **`.rho.html` 严格双门槛**：仅当 ① 用户确需反复切换有限统计口径/阈值且切换会改变主要判断或计数，**且** ② 原生表格/图形加简短说明无法可靠完成时才主动补充；**严禁在 HTML 页面 JS 中重新实现一套独立统计计算公式**，所有口径数值均由分析脚本统一产出；`skill.read` 不可用时按常驻短指引完成任务，绝不阻断交付或塞入评测题答案。

### 2.2 `WP-12`：保护未保存缓冲区的 `notes.append` 即时核对回执与会话级 `evaluateStopCheck`（Wave 2）

1. **`notes.append` 内存纯函数核对回执（[src/routes/notes-append.ts](../../../../src/routes/notes-append.ts)）**：
   - 对合并后的内存文档 `finalDoc.content` 直接调用 `WP-09`（作用域核对）与 `WP-10`（版本跃迁摘要）的零写盘纯函数；
   - 严格保持 `Documents` 单一未保存缓冲区所有权：人类存在未保存修改时保留缓冲区脏状态与完整 Undo 栈，响应体显式分开返回 `{ savedToDisk: boolean, bufferDirty: boolean, sectionChecks, affectedDownstream }`（并在草稿检查结果上标注 `source: 'buffer'`，禁止将未保存草稿当作已落盘决定的正式依据）。
2. **会话归属收尾提醒（[src/graph/cli.ts](../../../../src/graph/cli.ts) `evaluateStopCheck`）**：
   - 严格按当前 `runningConvId` 过滤，**仅对本会话新产生或修改后出现明确冲突（`conflict`）的断言，或指派给本会话且尚未回复的交接便签**发出单次提醒；历史遗留或其他并发会话的未决项绝不阻塞本会话收尾。

### 2.3 `WP-17`：现有分支结果对照与共享离线复核内核 `rho --verify-evidence`（Wave 3）

1. **诚实披露共享状态的分支/多版本结果对照（[src/graph/run-comparison.ts](../../../../src/graph/run-comparison.ts)）**：
   - 调用 `WP-04` 双快照纯比较引擎对比不同参数运行或笔记分支（`note-branches`）产出的结果表与变量快照；
   - **强制附带未隔离边界清单**：明文列出两次运行共享的项目输入文件、可变目录与未隔离环境状态，在 `WP-19` 真正受控隔离环境落地前**绝不声称“沙盒隔离”或“零磁盘副作用”**。
2. **双导出保留独立权限边界，共用纯离线复核内核（[src/evidence-export.ts](../../../../src/evidence-export.ts), [src/run-export.ts](../../../../src/run-export.ts), [src/cli.ts](../../../../src/cli.ts)）**：
   - `evidence.export`（本机用户交互选定的审阅证据包）与 `workspace.export`（工作区完整归档）各自原有的权限检查、脱敏边界与包格式保持不变；
   - 抽离纯离线校验入口 `rho --verify-evidence <path>`，在完全离线、零服务/内核进程启动的条件下，复用 `WP-01`、`WP-04`、`WP-09` 纯函数按导出清单声明范围复核文件 SHA-256、作用域 `[check]` 断言与双版本跃迁摘要，诚实输出 `verified-scoped` / `incomplete` / `conflict`。

---

## 3. 验收门禁汇总

- **指引预算门禁**（`WP-08`）：自动化单测遍历全部 8 种会话配置，静态与动态指引 100% `<= 2,600 B`，`test:clear-writing`（`capabilities.test.mjs`, `notes-relay.test.mjs`）全绿。
- **未保存缓冲区零破坏门禁**（`WP-12`）：模拟浏览器人类未保存编辑期间 Agent 调用 `notes.append`——人类文本与 Undo 栈 100% 无损，Agent 同步拿到 `bufferDirty: true` 及新段落核对冲突摘要；跨会话 `evaluateStopCheck` 零串扰。
- **离线复核门禁**（`WP-17`）：在无网络、无运行中 Rho 服务与无 R/Python 进程条件下，`rho --verify-evidence` 对两类导出包均能准确复算精确/舍入匹配、冲突与未覆盖项。
