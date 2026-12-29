---
id: WP-00
title: 多类型真实交接现状基线走查（A/B/C 三类零改动观测）
track: T6
wave: W0
priority: P0
status: verified
owners: [Rho-research]
depends_on: []
assigned_agent: subagent-wp00
worktree: local-main
commits: []
updated_at: 2026-12-29
locked_files:
  - Rho-research/work/baseline-handoff-walkthrough [NEW]
shared_gate_files: []
---

# WP-00 · 多类型真实交接现状基线走查（A/B/C 三类零改动观测）

> 所属赛道：[T6 · 多类型基线走查与实证评测](../tracks/T6-baseline-walkthroughs-and-empirical-evaluation.md) · 并行波次：**Wave 0**（无前置依赖，立即就绪）

## 1. 目标与边界

在不修改任何产品源码的前提下，使用当前 `Rho 0.5.50` 跑通三类异构交接场景，锁定改动前人与 Agent 的真实摩擦步数、误信点与假冲突基线，防止后续迭代滑向“只适配 PDAC 单一案例”的定制补丁。

## 2. 交付与核查清单

- [ ] **类型 A（原地重算与分布坍缩）**：复跑 PDAC 两版结果（`140 → 48` 行，外分泌列非零全变 `0`，含 `-0.0`），记录 `-0.0` 假冲突条数（基线 18 条）与查明变化所需点击/命令步数。
- [ ] **类型 B（决定改口另存新表 & 同图异成员）**：复跑 `E2` 队列口径翻转（另存新表后旧结论假新鲜状态、无关质控分支识别度），并对齐方案二臭氧/单车十次观测基线。
- [ ] **类型 C（正常无错修订 `noop` 对照）**：准备含合法全 `0` 基线列、常规四舍五入报告值（如 `0.058` 对应 `0.0581428`）与末尾独立注释的干净副本，记录当前误报数。
- [ ] 所有原始运行材料保存在 gitignored 的 `Rho-research/work/baseline-handoff-walkthrough/`，不向 Git 提交任何密钥、家目录路径或 canary 文本。

## 3. 验收硬标准

- 三类场景均有可复现实验输入快照摘要、观测记录表与截图/命令日志，可直接作为 `WP-01`..`WP-17` 回归前后对比分母。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`（零依赖，可随时并行派单）。
- `2026-12-29`：由 `subagent-wp00` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；实测证据: run-baseline.mjs exit 0 on untouched Rho 0.5.50 (8a9ae3d4): Type A 18 -0.0 false conflicts & 4-6 steps; Type B1 2/2 false freshness; Type B2 Ozone 116->117 miss + cross-project ID collision + June->May misbind + Bike partial coverage miss; Type C 3/5 false conflicts & 5/5 trailing-comment invalidation。
