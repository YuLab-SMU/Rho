---
id: WP-10
title: 图谱冷读自动挂载双版本表跃迁摘要（stale 结论客观变化摘要）
track: T2
wave: W2
priority: P0
status: verified
owners: [Rho]
depends_on: [WP-04, WP-06]
assigned_agent: subagent-wp10
worktree: local-main
commits: [Rho@737548e8]
updated_at: 2026-12-29
locked_files:
  - Rho/src/graph/table-profile.ts
  - Rho/src/graph/cold-records.ts
  - Rho/src/graph/graph-read-types.ts
shared_gate_files: []
---

# WP-10 · 图谱冷读自动挂载双版本表跃迁摘要（`stale` 结论客观变化摘要）

> 所属赛道：[T2 · 结论身份对齐、三层引用、Choice 替代边与逐判断依赖失效](../tracks/T2-claim-identity-invalidation-and-choice-graph.md) · 并行波次：**Wave 2**（依赖 `WP-04`, `WP-06`）

## 1. 目标与边界

打通历史绑定快照与纯计算对比内核：只要结论 `citedPaths` / `checkedTargets` 绑定的历史版本（`bound.kept.resource`）与当前磁盘快照发生字节变化，即使作者一个 `[check]` 都没写，冷读图谱也能在 4 MB 有界预算内零写盘算出“自该结论写下后，底层表到底变了什么”。

## 2. 交付与核查清单

- [ ] `table-profile.ts`：在现有 4 MB 有界冷读扫描中接入 `WP-04` 的 `profileTableColumns` 与 `diffTableSnapshots`，零磁盘写入、零进程唤醒。
- [ ] `cold-records.ts` & `graph-read-types.ts`：只读提取结论诞生时绑定的已留存表格快照字节（若历史快照已超出留存配额被淘汰，诚实标明 `historicalSnapshotUnavailable` 而非伪称无变化），与当前版本计算有界 `TableTransitionSummary`（样本行数增减、列增删、列归零/反号/变缺失计数、以及有唯一键时的目标行 `旧值 → 新值`）。

## 3. 验收硬标准

- 冷读无副作用测试：对 PDAC 两版项目执行冷读，`.rho/` 与工作区文件无任何写入，未写 `[check]` 的 `stale` 结论准确挂出 `140 → 48` 样本变化及外分泌列非零全归零摘要；历史快照缺失时诚实降级。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`。
- `2026-12-29`：由 `subagent-wp10` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho@737548e8`；实测证据: Rho build + cold-table-transitions.test.mjs (8/8 incl. zero-write PDAC 140->48 & >4.6 MiB truncation & .rho/ symlink confinement) + work-graph-v2 (11/11)。
