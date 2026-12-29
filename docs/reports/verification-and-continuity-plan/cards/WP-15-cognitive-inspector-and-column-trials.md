---
id: WP-15
title: 统一画布认知检查器（GraphInspector）、只读列试算与共用前提/改稿分级质疑
track: T3
wave: W3
priority: P1
status: verified
owners: [Rho]
depends_on: [WP-09, WP-11]
assigned_agent: subagent-wp15
worktree: local-main
commits: [Rho@8db5928f]
updated_at: 2026-12-29
locked_files:
  - Rho/web/graph-inspector.tsx
  - Rho/web/graph-inspector-trial.tsx [NEW]
  - Rho/web/graph.tsx
  - Rho/web/graph.css
shared_gate_files:
  - Rho/web/i18n/workbench-zh-CN.ts
---

# WP-15 · 统一画布认知检查器（`GraphInspector`）、只读列试算与共用前提/改稿分级质疑

> 所属赛道：[T3 · 接手者四栏分诊、认知检查器与回答处置恢复](../tracks/T3-cognitive-inspector-triage-and-decisions.md) · 并行波次：**Wave 3**（依赖 `WP-09`, `WP-11`）

## 1. 目标与边界

保留原有 `WorkLayers` 统一画布与可拖拽宽版 `GraphInspector`（`360–820 px` / 宽版 `780 px`），将认知图谱 V2 原型验证过的“原句→覆盖范围→逐项核对→分项备选→只读列试算→分级质疑”完整落入延迟加载的 Graph 分包中。

## 2. 交付与核查清单

- [ ] **检查器结构化阅读流**（`web/graph-inspector.tsx`）：按“原句与证据覆盖范围 → 一句话差异 → 字段与声明核对 → 适用条件 / `Choice` 分项备选（各自独立 `links`）→ 原件与下一步”组织；查看原件返回恢复选中、缩放与滚动位置；对象消失时停在历史位置提示重定位（禁止跳至首条相似原句）；P1 对回答处置仅提供跳转至原回答入口。
- [ ] **只读列试算模块**（`web/graph-inspector-trial.tsx`）：同组多选排除非主键列，基于 `WP-09` 的 `dependedFields` 机械联动声明比较（如排除 `filter` 后字段冲突 `7/12 → 4/9` 且声明比较标为“不再适用”）；显式展示分母，有未知或 `0` 剩余项绝不亮绿灯；试算与历史模式下禁用一切写入/便签/交接/采纳按钮，**零模型合成触发**；`Esc` 优先退出试算，再按收起检查器。
- [ ] **前提质疑 vs 改稿质疑**：对接既有便签锚点与意图（`audit` / `revise` / `protect` / `compare`），清晰区分质疑共用适用前提与仅质疑改稿的影响范围。
- [ ] **硬性包体积门禁**：全部新增代码留在 `web/shell-views.tsx` 延迟加载的 Graph 分包，确保 `check:pack` 首包零膨胀。

## 3. 验收硬标准

- `npm run build && npm run check:pack && npm run check:engineering` 全绿（首包 `< 750 KiB`, `gzip < 250 KiB`）；
- 真实 Chrome 走查 `1440 / 1024 / 768 / 390 px` 宽度、深浅双主题、`en / zh-CN` 双语截图（`0` 页面错误），完整复现臭氧列试算、分级质疑与单车同图异成员场景。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`。
- `2026-12-29`：由 `subagent-wp15` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho@8db5928f`；实测证据: Rho build + check:pack (0 B initial delta, lazy Graph chunk) + cognitive-inspector-trial/graph-continuity/web-style/i18n-workbench (all pass) + live Chrome screenshots visually inspected across 1440/1024/768/390 px, Dark/Light, EN/zh-CN (0 page/console errors; live column trial 4/7->3/4 + 2-stage Esc + Bike partial coverage verified)。
