---
id: WP-09
title: 显式作用域 FindingCheck v2、部分覆盖检测、静态参数/图元核对与字段依赖元数据
track: T2
wave: W2
priority: P0
status: verified
owners: [Rho]
depends_on: [WP-01, WP-04, WP-06]
assigned_agent: subagent-wp09
worktree: local-main
commits: [Rho@737548e8]
updated_at: 2026-12-29
locked_files:
  - Rho/src/graph/finding-check.ts
  - Rho/src/graph/ast-lineage.ts
  - Rho/src/graph/graph-support.ts
shared_gate_files: []
---

# WP-09 · 显式作用域 `FindingCheck` v2、部分覆盖检测、静态参数/图元核对与字段依赖元数据

> 所属赛道：[T2 · 结论身份对齐、三层引用、Choice 替代边与逐判断依赖失效](../tracks/T2-claim-identity-invalidation-and-choice-graph.md) · 并行波次：**Wave 2**（依赖 `WP-01`, `WP-04`, `WP-06`）

## 1. 目标与边界

升级 `finding-check.ts` 为诚实四态核对引擎：接入 `WP-01` 三级数值匹配（`exact / rounded / conflict`），支持 `@rows / @col / @param` 显式作用域前缀，识别单车案例式的“出处精确但只证明一半”部分覆盖，输出声明比较的 `dependedFields` 供认知检查器列试算机械联动，并完成有界 R/Python 静态字面量与 `bound === 'mark'` 图元核对。

## 2. 交付与核查清单

- [ ] `finding-check.ts`：接入 `compareNumericValues`（`0.0581428` vs `0.058` 判 `rounded` 并保留 `actual` 原值）；默认键值保持纯行内列语义，新增 `@rows`、`@col(x)`、`@param(k)` 显式前缀解析；输出四态（`unchecked / incomplete / checked-scoped / conflict`）及适用字段分母。
- [ ] 为每项 `declarations` 检查显式标注 `dependedFields: string[]`（如 `['filter']`），供 `WP-15` 列试算直接按字段过滤，不靠字符串匹配英文报错。
- [ ] `ast-lineage.ts` & `graph-support.ts`：扩展 R 与 Python 单一定值字面量参数提取；核对 `rho.figure/1` 中明确 `bound === 'mark'` 的图层，在 `graph-support.ts` 严格区分完整 `figureRevision` 命中、仅路径提及与候选（禁用 ID 前缀比较）；识别多子句结论的部分证据覆盖（如总量图覆盖 24 次骑行但未覆盖 11 次会员骑行）；动态参数、聚合图层与位图一律报 `incomplete` + 原因，**零越界因果表述**。

## 3. 验收硬标准

- 单测覆盖：四舍五入 `rounded` vs `conflict`、`N` 列名不与 `@rows` 冲突、单车总量图部分覆盖判定、`filter` 声明 `dependedFields` 输出、R/Python 动态重赋值与静态位图 100% 返回 `incomplete`、权限裁剪摘要 `checkSummary` 不泄露原始字面值。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`。
- `2026-12-29`：由 `subagent-wp09` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho@737548e8`；实测证据: Rho build + check:contracts (190 ops) + test:contracts (19/19) + check:engineering (longFunctions=0, largeFiles=24) + scoped-finding-check/finding-consistency/graph-scripts/figure-work-graph/work-graph-v2 (34+11 pass, 0 fail)。
