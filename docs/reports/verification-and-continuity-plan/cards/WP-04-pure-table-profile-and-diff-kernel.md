---
id: WP-04
title: 无副作用有界表画像与双版本跃迁纯函数内核（diffTableSnapshots）
track: T1
wave: W1
priority: P0
status: verified
owners: [Rho-plugins]
depends_on: [WP-01]
assigned_agent: subagent-wp04
worktree: local-main
commits: [Rho-plugins@a284f54]
updated_at: 2026-12-29
locked_files:
  - Rho-plugins/plugins/tables/src/profile-diff.ts [NEW]
  - Rho-plugins/plugins/tables/src/index.ts
  - Rho-plugins/plugins/tables/src/ui-compare.tsx
  - Rho-plugins/test/table-profile-diff.test.mjs [NEW]
shared_gate_files: []
---

# WP-04 · 无副作用有界表画像与双版本跃迁纯函数内核（`diffTableSnapshots`）

> 所属赛道：[T1 · 同构数值语义契约与表跃迁纯内核](../tracks/T1-contracts-and-table-kernel.md) · 并行波次：**Wave 1**（依赖 `WP-01`）

## 1. 目标与边界

在 `@rho-workspace/plugin-tables` 抽离**纯内存计算、零磁盘写盘副作用、受字节/行数预算严格约束**的单表列分布画像与双版本跃迁比较内核，打通冷读图谱、`data.compare` 与前端表格对比三座孤岛。

## 2. 交付与核查清单

- [ ] 新建 `plugins/tables/src/profile-diff.ts`：基于 `WP-01` 精确数值语义与有界预算（默认 `4 MiB` / `50,000` 行 / `256` 列）计算每列 `valid / missing / nonFinite / distinctNumeric / constantValue / zeroCount / posCount / negCount / min / max` 及 `exact: boolean`。
- [ ] 实现 `diffTableSnapshots(vOld, vNew, keyPolicy)`：
  - 诚实主键策略：`registered` → `inferred-unique`（仅当两侧 `exact === true` 且单一候选键在全表 100% 唯一并有交集时采用）→ 否则退回 `unkeyed-distribution` 并附 `candidateKeys`（绝不按前 500 行盲猜主键）；
  - 统一输出样本覆盖迁移（如 `140 → 48`）、结构迁移（增删列）与列分布迁移（`nonZeroToZero`, `zeroToNonZero`, `validToMissing`, `strictSignFlip`, `unchangedCount`, 极值与中位数区间变化）。
- [ ] 重构 `plugins/tables/src/index.ts` 中的 `data.compare` 与 `ui-compare.tsx` 复用该纯内核（写 `.rho/plugins/comparisons/` 的副作用严格仅保留在显式 `data.compare` 操作内）。

## 3. 验收硬标准

- 新增 `Rho-plugins/test/table-profile-diff.test.mjs`：验证零磁盘写入、PDAC 坍缩模式、反号模式、左连接 `NA` 模式、合法全 `0` 基线列（0 误报）、多唯一键候选退回与超预算截断退回；
- `node --test ../Rho-plugins/test/resources.test.mjs ../Rho-plugins/test/tables-lexical-and-charts.test.mjs` 全绿。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`（待 `WP-01` 完成后自动解锁）。
- `2026-12-29`：由 `subagent-wp04` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho-plugins@a284f54`；实测证据: Rho-plugins build + table-profile-diff/resources/tables-lexical/boundaries/ui-language/owners (30/30; extended 57/57); zero disk writes verified; ui-compare longest fn 525->275。
