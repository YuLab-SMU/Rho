---
id: WP-17
title: 现有分支多版本结果对照（明示共享状态）与双导出共用离线复核（rho --verify-evidence）
track: T5
wave: W3
priority: P1
status: verified
owners: [Rho]
depends_on: [WP-09, WP-10]
assigned_agent: subagent-wp17
worktree: local-main
commits: [Rho@e9e0c75e]
updated_at: 2026-12-29
locked_files:
  - Rho/src/graph/run-comparison.ts
  - Rho/src/evidence-export.ts
  - Rho/src/run-export.ts
  - Rho/src/cli.ts
shared_gate_files: []
---

# WP-17 · 现有分支多版本结果对照（明示共享状态）与双导出共用离线复核（`rho --verify-evidence`）

> 所属赛道：[T5 · 双路径写作指引、未保存缓冲安全回执与共享离线复核](../tracks/T5-agent-writing-notes-feedback-and-offline-verify.md) · 并行波次：**Wave 3**（依赖 `WP-09`, `WP-10`）

## 1. 目标与边界

在不伪造“沙盒隔离”承诺的前提下，基于现有分支与历史快照提供诚实的双版本结果对照（明文披露共享未隔离文件）；并在保留 `evidence.export` 与 `workspace.export` 各自权限/格式边界的同时，打通共用的纯离线校验入口 `rho --verify-evidence`。

## 2. 交付与核查清单

- [ ] `src/graph/run-comparison.ts`：接入 `WP-04` 双版本表格纯比较内核对比不同参数/分支的产出表与变量快照，并**强制列出两次运行共享的项目文件与未隔离可变状态**。
- [ ] `src/evidence-export.ts`、`src/run-export.ts`、`src/cli.ts`：维持两类导出的原有权限校验与格式不变，接入 `WP-01 / WP-04 / WP-09` 纯离线复核函数实现 `rho --verify-evidence <target>`，按清单声明范围离线核对字节 SHA-256、作用域 `[check]`（含 `exact / rounded / conflict / incomplete`）与版本跃迁摘要，零服务/内核唤醒。

## 3. 验收硬标准

- 单测与 CLI 进程测试：在无后台 Rho 服务、无网络条件下对 `evidence.export` 包与 `workspace.export` 归档运行 `rho --verify-evidence`，篡改 1 字节、四舍五入匹配、字段冲突与部分覆盖均 100% 准确报告。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`。
- `2026-12-29`：由 `subagent-wp17` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho@e9e0c75e`；实测证据: Rho build + branch-comparison-and-offline-verify/evidence-export/run-evidence (with RHO_CORE_BINARY=debug/rho-core: 20/20 + 9/9 + 3/3 pass; offline CLI exit codes 0/2/1 + zip-slip rejection verified)。
