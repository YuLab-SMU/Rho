---
id: WP-07
title: 工作台分栏免重载搬移、有限阅读状态恢复与 PDF 页码/超限原件核查路由
track: T4
wave: W1
priority: P0
status: verified
owners: [Rho]
depends_on: [WP-02]
assigned_agent: subagent-wp07
worktree: local-main
commits: [Rho@f442c7e1]
updated_at: 2026-12-29
locked_files:
  - Rho/web/shell/regions.tsx
  - Rho/web/shell/process-views.tsx
  - Rho/web/studio-panel.tsx
  - Rho/web/shell-routes.ts
  - Rho/web/entries/media.tsx
  - Rho/web/entries/pdf-page.tsx
  - Rho/web/entries/selection.ts
shared_gate_files:
  - Rho/web/i18n/workbench-zh-CN.ts
---

# WP-07 · 工作台分栏免重载搬移、有限阅读状态恢复与 PDF 页码/超限原件核查路由

> 所属赛道：[T4 · 工作台分栏选择连续性与 PDF 原件核查](../tracks/T4-studio-split-continuity-pdf-and-versioned-selection.md) · 并行波次：**Wave 1**（依赖 `WP-02`）

## 1. 目标与边界

在 `Rho` 容器层配合 `WP-02` 彻底打通“打开证据 → 向右分栏 → 继续筛选选中追问”以及“点正文引用 `#page=4` → 定位完整 PDF 原件（含 `> 8 MiB` 大论文安全降级）”两条核心连续性路径。

## 2. 交付与核查清单

- [ ] **减少分栏卸载重载**（`web/shell/regions.tsx`, `web/shell/process-views.tsx`）：在容器搬移且两端保持文档连接时优先采用特性探测后的 `moveBefore` 或稳定挂载宿主，兼顾隐藏、关闭、焦点、IME 输入法与编辑器未保存缓冲区。
- [ ] **有限阅读状态恢复**（`web/studio-panel.tsx`, `web/entries/selection.ts`）：对必须重挂载的场景按 `(projectId, viewId, docVersion, sourceVersion)` 有界缓存已声明的筛选、排序、展开项与滚动位置；**严禁模拟点击、自动附加选择、自动发送或覆盖用户已写草稿**。
- [ ] **PDF 页码定位与超限原件核查**（`web/shell-routes.ts`, `web/entries/media.tsx`, `web/entries/pdf-page.tsx`）：接收 `{ path, page }` 在新开或已开 PDF 阅读器中跳转目标页（越界或印刷页/物理页未映射时诚实提示）；已有留存快照时显示留存版本身份；超过 `8 MiB` 预览上限时保持内存预算不硬调 `readWhole`，在本机桌面/本地浏览器提供由人点击的系统阅读器入口并附文件名与页码提示（远程环境诚实说明限制，零运行时唤醒）。

## 3. 验收硬标准

- 扩展 `test/studio-follow.test.mjs` 真实浏览器分栏测试：分栏前选两项 → 清空 → 向右拆分 → 选新两项 → **草稿 3/3 准确出现新选择**，筛选状态与展开项不丢失；
- 新增 PDF 页码与超限核查浏览器测试（小 PDF `#page=4` 跳转 + `> 8 MiB` 大文件预算提示与本机入口检查），`npm run check:pack` 首包不超限。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`（待 `WP-02` 完成后自动解锁）。
- `2026-12-29`：由 `subagent-wp07` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho@f442c7e1`；实测证据: Rho build + check:pack (initial=749.0/750 KiB, gzip=248.8/250 KiB) + docs:check + Playwright Chromium studio-follow.test.mjs (2/2 incl. 3/3 split-right + fallback) + pdf-page-routing.test.mjs (1/1 incl. #page=4, out-of-range, retained snapshot & >8 MiB local/paired guard) + i18n/i18n-workbench。
