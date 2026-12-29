---
id: WP-02
title: HTML 选择通道按代次令牌重连与 Markdown/HTML 页码片段保留
track: T4
wave: W0
priority: P0
status: verified
owners: [Rho-plugins]
depends_on: []
assigned_agent: subagent-wp02
worktree: local-main
commits: [Rho-plugins@e32f1a2]
updated_at: 2026-12-29
locked_files:
  - Rho-plugins/plugins/html/src/ui.tsx
  - Rho-plugins/plugins/html/src/page.ts
  - Rho-plugins/plugins/markdown/src/render.ts
  - Rho-plugins/plugins/markdown/src/ui.tsx
  - Rho-plugins/test/html-selection-reconnect.test.mjs [NEW]
shared_gate_files:
  - Rho-plugins/packages/contracts/src/zh-CN.ts
---

# WP-02 · HTML 选择通道按代次令牌重连与 Markdown/HTML 页码片段保留

> 所属赛道：[T4 · 工作台分栏选择连续性与 PDF 原件核查](../tracks/T4-studio-split-continuity-pdf-and-versioned-selection.md) · 并行波次：**Wave 0**（无前置依赖，立即就绪）

## 1. 目标与边界

修复方案三实测复现的“向右拆分后选择 `0/3` 进不了草稿”在插件侧的根因（`!selection` 阻止新端口重连），并让 Markdown 与 HTML 插件不再剥离项目 PDF 引文链接中的 `#page=N` 页码定位信息。

## 2. 交付与核查清单

- [ ] 改造 `plugins/html/src/ui.tsx`：移除僵死的一次性 `!selection` 守卫，按 `(viewId, windowId, pageGeneration, randomToken)` 建立新 `MessagePort`，真实换页或重挂载时显式注销旧连接。
- [ ] 确保同一代次只接一次，旧代次迟到消息一律丢弃不覆盖新选择；完整保留来源校验、真实用户手势门槛（合成点击不污染草稿）与回放只读限制。
- [ ] 改造 `plugins/html/src/page.ts` 与 `plugins/markdown/src/render.ts`（及 `ui.tsx` 打开回调）：在解析项目内相对路径前先安全提取正整数 `#page=N`，将 `{ path, page }` 分离上报给宿主，不把 `#fragment` 拼进文件系统路径。

## 3. 验收硬标准

- `npm --prefix ../Rho-plugins run build` 通过；
- 新增 `Rho-plugins/test/html-selection-reconnect.test.mjs` 与 `test/markdown.test.mjs` 回归：验证重挂载后新端口选择 100% 送达、旧端口迟到消息被拒、无用户手势合成点击不触发草稿修改、`file.pdf#page=4` 正确拆出 `{ path: 'file.pdf', page: 4 }` 且越界路径 `../` 被拒。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`（零依赖，可随时并行派单）。
- `2026-12-29`：由 `subagent-wp02` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho-plugins@e32f1a2`；实测证据: Rho-plugins build + html-selection-reconnect/html/markdown/ui-language tests (22/22) + real Chromium 3/3 split reconnect smoke test。
