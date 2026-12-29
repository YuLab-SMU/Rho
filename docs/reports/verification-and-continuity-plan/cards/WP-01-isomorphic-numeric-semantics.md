---
id: WP-01
title: 同构精确十进制、科学计数法与三级数值匹配契约
track: T1
wave: W0
priority: P0
status: verified
owners: [Rho-plugins]
depends_on: []
assigned_agent: subagent-wp01
worktree: local-main
commits: [Rho-plugins@e32f1a2]
updated_at: 2026-12-29
locked_files:
  - Rho-plugins/packages/contracts/src/numeric.ts [NEW]
  - Rho-plugins/packages/contracts/src/index.ts
  - Rho-plugins/packages/contracts/package.json
  - Rho-plugins/test/numeric-semantics.test.mjs [NEW]
shared_gate_files: []
---

# WP-01 · 同构精确十进制、科学计数法与三级数值匹配契约

> 所属赛道：[T1 · 同构数值语义契约与表跃迁纯内核](../tracks/T1-contracts-and-table-kernel.md) · 并行波次：**Wave 0**（无前置依赖，立即就绪）

## 1. 目标与边界

在 `@rho-workspace/plugin-contracts` 建立全系统唯一的零 I/O、无 Node 平台耦合、不经 IEEE-754 浮点舍入的数值解析与三级匹配纯函数，彻底统一 `note-update`、`finding-check`、`hash`、`table-profile` 与 `plugin-tables` 的底层数值语义。

## 2. 交付与核查清单

- [ ] 实现 `parseExactNumeric`：解析整数、小数、科学计数法（`1.23e-08` === `1.23e-8`）为 `{ sign: -1 | 0 | 1, digits, scale }`，识别 `missing`（空串/`NA`/`null`/`N/A`）与 `non-finite`（`NaN`/`Inf`/`-Inf`）；所有零值强制归一 `sign = 0`。
- [ ] 设置指数绝对值保护上限（如 `|exp| <= 2048`），防止恶意超大指数触发字符串展开内存暴涨。
- [ ] 实现 `compareNumericValues`：明确区分 `exact`、`rounded`（表格高精度值按报告值小数位标准舍入一致且符号不反转，保留原值）、`conflict`、`unknown`。
- [ ] 导出规范化签名辅助函数供 `hash.ts` 实质变更签名使用，保持浏览器端安全导入（不引入 Node 专属模块，确保 `test/boundaries.test.mjs` 通过）。

## 3. 验收硬标准

- `npm --prefix ../Rho-plugins run build` 通过；
- 新增 `Rho-plugins/test/numeric-semantics.test.mjs` 覆盖 `-0.0`（PDAC 18 例模式）、科学计数法、四舍五入边界（含 half-even / half-up、`0.0581428` vs `0.058`）、正负翻转、极端指数与缺失值；
- `node --test ../Rho-plugins/test/boundaries.test.mjs` 通过。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`（零依赖，可随时并行派单）。
- `2026-12-29`：由 `subagent-wp01` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho-plugins@e32f1a2`；实测证据: Rho-plugins build + numeric-semantics.test.mjs (8/8) + boundaries.test.mjs (2/2) + browser-safe import check。
