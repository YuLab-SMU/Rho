---
id: WP-06
title: 项目作用域 Claim 唯一身份、三层引用拆分与 Choice 替代边
track: T2
wave: W1
priority: P0
status: verified
owners: [Rho]
depends_on: [WP-01]
assigned_agent: subagent-wp06
worktree: local-main
commits: [Rho@f442c7e1]
updated_at: 2026-12-29
locked_files:
  - Rho/src/notes-meaning.ts
  - Rho/src/note-update.ts
  - Rho/src/work-layers.ts
  - Rho/src/graph/hash.ts
  - Rho/src/graph/notes-ledger.ts
  - Rho/src/graph/claims-ledger.ts
shared_gate_files: []
---

# WP-06 · 项目作用域 Claim 唯一身份、三层引用拆分与 Choice 替代边

> 所属赛道：[T2 · 结论身份对齐、三层引用、Choice 替代边与逐判断依赖失效](../tracks/T2-claim-identity-invalidation-and-choice-graph.md) · 并行波次：**Wave 1**（依赖 `WP-01`）

## 1. 目标与边界

一次性统一方案一与方案二在结论账本层的核心结构改造：① 限定项目作用域身份与跨进程可还原原句选择器；② 拆开背景/显式引用/核对目标三层文件关联；③ 分离 `Choice` 主项与各 `alternative` 独立链接，并增加 `Choice` 生命周期替代边（穿透另存新表的假新鲜）。

## 2. 交付与核查清单

- [ ] **项目作用域身份与选择器**（`claims-ledger.ts`, `notes-ledger.ts`, `work-layers.ts`）：将项目标识纳入 `claimId`/`anchorHash` 派生并提供可序列化 `ClaimSelector`，消除跨项目同 ID 碰撞与跨模块对象引用丢失；对已有账本提供平滑迁移兼容。
- [ ] **三层文件关联分离**（`notes-meaning.ts`, `notes-ledger.ts`, `work-layers.ts`）：拆分 `sectionContextPaths`（仅聚类）、`citedPaths`（行内显式引用，决定 `stale`）、`checkedTargets`（实际核对资源与字段）。
- [ ] **`Choice` 分项链接与替代边**（`notes-meaning.ts`, `notes-ledger.ts`）：主项与每个 `alternative` 各自保留独立链接（不再向备选分发并集 `Claim.paths`）；支持后续 `Choice` 声明替代前序决定（`status: 'active' | 'superseded' | 'deferred'`），将依赖旧决定的结论标为 `choice-superseded`。
- [ ] **数值签名升级与迁移守卫**（`note-update.ts`, `graph/hash.ts`）：切换至 `WP-01` 精确数值归一（根除 `-0.0` 与科学计数法差异），并保护升级前既有结论的 `substantiveAt` 诞生时间戳不被误刷。

## 3. 验收硬标准

- 既有 `test/note-update.test.mjs`、`test/work-graph-v2.test.mjs`、`test/notes-relay.test.mjs` 全绿；
- 新增单测覆盖：两独立项目同文六月结论 ID 严格不同、`May → Mayy` 改字不串绑、章节 `Files` 背景文件变化不误触发无引用条目 `stale`、`Choice` 备选链接零串味、另存 `results_paired.csv` 替代旧 `Choice` 后旧 `results_all.csv` 结论准确变为 `choice-superseded`。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`（待 `WP-01` 完成后自动解锁）。
- `2026-12-29`：由 `subagent-wp06` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho@f442c7e1`；实测证据: Rho build + check:contracts (190 ops) + test:contracts (19/19) + check:engineering (longFunctions=0, largeFiles=24) + claim-identity-and-choice/note-update/notes-meaning/work-layers/finding-consistency/work-graph-v2/notes-relay/graph-ledger (60/60)。
