---
id: WP-14
title: 接手者四栏影响分诊（Overview 与 rho_graph_read 对称）及行内证据胶囊
track: T3
wave: W3
priority: P0
status: verified
owners: [Rho]
depends_on: [WP-09, WP-10, WP-11]
assigned_agent: subagent-wp14
worktree: local-main
commits: [Rho@8db5928f]
updated_at: 2026-12-29
locked_files:
  - Rho/src/perspective.ts
  - Rho/src/answer-board.ts
  - Rho/src/graph/graph-overview.ts
  - Rho/src/graph/hot-graph.ts
  - Rho/web/graph-findings.tsx
  - Rho/web/note-update.tsx
  - Rho/web/project-notes.tsx
shared_gate_files:
  - Rho/web/i18n/workbench-zh-CN.ts
---

# WP-14 · 接手者四栏影响分诊（`Overview` 与 `rho_graph_read` 对称）及行内证据胶囊

> 所属赛道：[T3 · 接手者四栏分诊、认知检查器与回答处置恢复](../tracks/T3-cognitive-inspector-triage-and-decisions.md) · 并行波次：**Wave 3**（依赖 `WP-09`, `WP-10`, `WP-11`）

## 1. 目标与边界

把既有 `Choices`、`Claim Ledger`、`partialPropagationRisks`、双版本表跃迁摘要与核对结果拧成一条清晰的人机对称交接主干：任何修改发生后，人和 Agent 无需盲翻全目录即可一眼区分“明确冲突 / 受上游或决定变更影响 / 核对不完整或暂缓 / 完好可直接复用”。

## 2. 交付与核查清单

- [ ] `src/perspective.ts`、`src/graph/graph-overview.ts`、`src/graph/hot-graph.ts`、`src/answer-board.ts`：实现确定性四栏分诊归类（`Conflicts` / `Affected by Changes` [含文件换版、`choice-superseded`、半截传播、新未关联输入表] / `Incomplete or Deferred` / `Intact`）。
- [ ] 确保 `rho_graph_read(mode: 'overview')` 输出四栏计数与 Top-K 指针摘要且总载荷继续严格 **`<= 4,096 B`**（完整 `旧版 → 新版` 跃迁明细通过 `mode: 'support'` 按需读取）。
- [ ] `web/note-update.tsx`、`web/project-notes.tsx`、`web/graph-findings.tsx`：放弃误导性的“绿色 Checked = 结论正确”徽章，改为诚实四态标签与拉取式行内 `旧值 → 新值` / `rounded (原值)` 证据胶囊。

## 3. 验收硬标准

- 在类型 A（PDAC）、类型 B（`E2` 另存新表 + 无关完好质控分支）、类型 C（干净对照）三类项目上，`Overview` 与 `rho_graph_read` 四栏归类 100% 对称，`overview <= 4,096 B` 门禁通过，完好质控分支 100% 落入 `Intact`。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`。
- `2026-12-29`：由 `subagent-wp14` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho@8db5928f`；实测证据: Rho build + check:contracts (190 ops) + test:contracts (19/19) + check:pack (initial=749.5/750 KiB, 0 B growth) + check:engineering (longFunctions=0) + four-column-triage/perspective-and-scan/answer-board/synthesis-invalidation/work-graph-v2/i18n/i18n-workbench/web-style (all 64/64 pass) + overview=3595B<=4096B。
