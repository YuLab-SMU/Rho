---
id: WP-12
title: 保护共享未保存缓冲区的 notes.append 核对回执与会话归属 evaluateStopCheck
track: T5
wave: W2
priority: P1
status: verified
owners: [Rho]
depends_on: [WP-08, WP-09, WP-10]
assigned_agent: subagent-wp12
worktree: local-main
commits: [Rho@e9e0c75e]
updated_at: 2026-12-29
locked_files:
  - Rho/src/routes/notes-append.ts
  - Rho/src/graph/cli.ts
shared_gate_files: []
---

# WP-12 · 保护共享未保存缓冲区的 `notes.append` 核对回执与会话归属 `evaluateStopCheck`

> 所属赛道：[T5 · 双路径写作指引、未保存缓冲安全回执与共享离线复核](../tracks/T5-agent-writing-notes-feedback-and-offline-verify.md) · 并行波次：**Wave 2**（依赖 `WP-08`, `WP-09`, `WP-10`）

## 1. 目标与边界

让 Agent 在调用 `notes.append` 记录阶段性发现或方法变更时，能够在不破坏人类未保存 Studio 缓冲区与 Undo 栈的前提下立即获知当次章节的数值/参数核对结果与下游波及范围；同时把会话退出时的 `evaluateStopCheck` 严格收敛到本会话责任边界。

## 2. 交付与核查清单

- [ ] `src/routes/notes-append.ts`：针对合并后的内存 `finalDoc.content` 运行 `WP-09` 纯核对与 `WP-10` 版本跃迁摘要；保持单一未保存缓冲区语义，显式返回 `{ savedToDisk, bufferDirty, sectionChecks, affectedDownstream }`（缓冲区脏时标注草稿核对状态，不强刷磁盘，不作为正式已保存决定的依据）。
- [ ] `src/graph/cli.ts`（`evaluateStopCheck`）：严格绑定当前 `runningConvId`，仅当**本会话**新写入/更新的结论存在明确 `conflict`，或存在指派给本会话且未回复的交接便签时才做单次提醒，屏蔽历史会话与其他并发 Agent 会话的噪音。

## 3. 验收硬标准

- 扩展 `test/notes-relay.test.mjs` 与 `test/document-u2.test.mjs`：人类持有未保存编辑时 Agent `notes.append` 后人类缓冲区内容与 Undo 100% 完好，且 Agent 立即收到 `bufferDirty: true` 与冲突明细；多会话并发下 `evaluateStopCheck` 零跨会话误拦。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`。
- `2026-12-29`：由 `subagent-wp12` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho@e9e0c75e`；实测证据: Rho build + notes-append-buffer-and-stop/notes-relay/document-u2 (all pass; isolated 52/52 pass) + Ajv notes.append response check + longFunctions=0。
