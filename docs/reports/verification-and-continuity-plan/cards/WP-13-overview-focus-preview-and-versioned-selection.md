---
id: WP-13
title: 概览与工作台共用 focusColumns 预览及带宿主核实 sourceDigests 的多选追问
track: T4
wave: W2
priority: P1
status: verified
owners: [Rho]
depends_on: [WP-05, WP-07]
assigned_agent: subagent-wp13
worktree: local-main
commits: [Rho@737548e8]
updated_at: 2026-12-29
locked_files:
  - Rho/src/ui-context.ts
  - Rho/web/previews.ts
  - Rho/web/entries/tables.tsx
shared_gate_files:
  - Rho/web/i18n/workbench-zh-CN.ts
---

# WP-13 · 概览与工作台共用 `focusColumns` 预览及带宿主核实 `sourceDigests` 的多选追问

> 所属赛道：[T4 · 工作台分栏选择连续性与 PDF 原件核查](../tracks/T4-studio-split-continuity-pdf-and-versioned-selection.md) · 并行波次：**Wave 2**（仅依赖 `WP-05`, `WP-07`，可与图谱 Wave 2 完全并行）

## 1. 目标与边界

打通 `Overview` 8 列主表预览与工作台 `TableView` 的聚焦列视图选择，并让实时对话多选追问（“那这五项呢”）携带由宿主核实的来源摘要 `sourceDigests` 与分母口径，杜绝改数重跑后的新旧版本静默混答。

## 2. 交付与核查清单

- [ ] `web/previews.ts` & `web/entries/tables.tsx`：接入 `WP-05` 的 `focusColumns` 与 `sort`，使概览主表预览优先展示指定的焦点结果列；预览缓存键纳入 `(resourceVersion, focusColumns, sort)`。
- [ ] `src/ui-context.ts`：在 `panelSelection` 多选通道中注入由宿主核实的 `sourceDigests`、实际指标集合、当前筛选与统计分母（如“只看未达标”仅过滤可见行，保持 `5/8` 分母不变；页面自报标签仅作数据，绝不代替宿主摘要核实）。
- [ ] 预算与防截断门禁：严格执行 `<= 64` 项、每项 `<= 320` 字符、筛选 `<= 240` 字符、含 `sourceDigests` 总计 `<= 8 KiB` 预算；**超限时保留原草稿并提示缩小范围，绝不静默截断**；发送前复核版本，切换筛选不暗改已附草稿，旧版缺失时明示缺口。

## 3. 验收硬标准

- 单测与浏览器集成测试覆盖：14 列就业培训表在概览准确显示聚焦结果列；选 5 项后切换统计口径（`5/8 → 6/9`）草稿保持原 5 项并提示口径差异；改 CSV 重跑乙版后追问清晰区分甲/乙版本；超 `8 KiB` 选择零静默截断。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`。
- `2026-12-29`：由 `subagent-wp13` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho@737548e8`；实测证据: Rho build + check:pack (initial=749.5/750 KiB, gzip=249.2/250 KiB) + overview-focus-and-selection/studio-context/i18n/i18n-workbench (all 74/74 Wave 2A gate pass)。
