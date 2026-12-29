---
id: WP-05
title: 非破坏性表格聚焦列（focusColumns）与排序视图属性
track: T4
wave: W1
priority: P1
status: verified
owners: [Rho-plugins]
depends_on: []
assigned_agent: subagent-wp05
worktree: local-main
commits: [Rho-plugins@e32f1a2]
updated_at: 2026-12-29
locked_files:
  - Rho-plugins/plugins/tables/src/focus-columns.ts [NEW]
  - Rho-plugins/plugins/tables/src/contract.ts
  - Rho-plugins/plugins/tables/src/ui.tsx
  - Rho-plugins/plugins/tables/src/ui-controls.tsx
  - Rho-plugins/test/table-focus-columns.test.mjs [NEW]
shared_gate_files:
  - Rho-plugins/packages/contracts/src/zh-CN.ts
---

# WP-05 · 非破坏性表格聚焦列（`focusColumns`）与排序视图属性

> 所属赛道：[T4 · 工作台分栏选择连续性与 PDF 原件核查](../tracks/T4-studio-split-continuity-pdf-and-versioned-selection.md) · 并行波次：**Wave 1**（文件锁与 `WP-04` 严格分离，可并行）

## 1. 目标与边界

让用户或 Agent 能够在不修改原始 CSV/TSV 文件、不向通用路由硬编码任何领域列名的前提下，为表格视图指定当前任务关注的列集合及顺序（`focusColumns`）与排序（`sort`），解决宽表前 8 列被标识/诊断列占满的问题。

## 2. 交付与核查清单

- [ ] 在 `plugins/tables/src/contract.ts` 与 `focus-columns.ts` 定义可选视图属性 `focusColumns?: string[]` 与 `sort`，校验列名有效性与去重。
- [ ] 在 `plugins/tables/src/ui.tsx` 与 `ui-controls.tsx` 实现聚焦列投影、显式状态条（显示“已聚焦 K / N 列”、当前筛选与排序）及一键“恢复全部列”控件。
- [ ] 诚实边界：当仅有前缀样本页时禁止冒充全表排序；当表格换版后缺失某聚焦列时保留原表可读并给出温和重选提示。
- [ ] 注意：本包不修改 `plugins/tables/src/index.ts`（该文件在 Wave 1 归 `WP-04` 独占）。

## 3. 验收硬标准

- 新增 `Rho-plugins/test/table-focus-columns.test.mjs` 覆盖 14 列宽表聚焦投影、一键恢复全列、换版缺列降级与样本页排序限制；
- `node --test ../Rho-plugins/test/ui-language.test.mjs ../Rho-plugins/test/owners.test.mjs` 全绿。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`。
- `2026-12-29`：由 `subagent-wp05` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho-plugins@e32f1a2`；实测证据: Rho-plugins build + table-focus-columns/boundaries/ui-language/owners/resources (56/56); Rho check:pack initial=744.5/750 KiB & check:engineering longFunctions=0 largeFiles=24。
