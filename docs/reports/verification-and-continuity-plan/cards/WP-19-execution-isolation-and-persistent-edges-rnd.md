---
id: WP-19
title: 受控执行隔离环境与跨工作线持久化条件引用边（按准入门禁独立立项）
track: T7
wave: W4
priority: P2
status: deferred
owners: [Rho-core, Rho-plugins, Rho]
depends_on: [WP-18]
assigned_agent: unassigned
worktree: none
commits: []
updated_at: 2026-12-28
locked_files:
  - Rho-research/docs/ISOLATION-AND-EDGES-GATE.md [NEW]
shared_gate_files: []
---

# WP-19 · 受控执行隔离环境与跨工作线持久化条件引用边（`deferred` · 门禁立项）

> 所属赛道：[T7 · 独立基础设施侧轨](../tracks/T7-independent-infrastructure-and-isolation.md) · 状态：**`deferred`（受准入门禁严格保护，绝不阻塞主线 Wave 0–4）**

## 1. 目标与准入门禁

防止在底座未做实前向用户承诺虚假的“沙盒零副作用”，也防止在单案例假设下过早冻结新的持久化论证图数据库协议。

## 2. 独立准入清单（未全部满足前严禁合入产品入口）

- [ ] **子轨道 19A（受控执行隔离环境）五项前置验证**：
  1. 工作目录 CoW 副本 / 临时工作树创建与原子丢弃；
  2. 工作区外绝对路径与符号链接写入拦截/审计；
  3. 超时、取消与异常退出时的子进程组（Process Group / Windows Job Object）完整清理；
  4. Hoploom / SSH / Slurm 远程执行位置的隔离语义（禁止静默回退本机）；
  5. 服务崩溃重启后的残留临时目录自动回收。
- [ ] **子轨道 19B（跨工作线持久化条件引用边）唯一准入证据**：
  - `WP-18` 在 **≥ 2 个不同领域的真实项目**中反复复现同一跨线条件缺口，且证明现有 `project-notes.md` 与版本锚定便签无法可靠重建。

## 3. 验收硬标准

- 未通过 19A 全部 5 项验证前，全仓 UI 与提示词中 **0 处**宣称“沙盒”或“零磁盘副作用”；未通过 19B 实证门禁前，**0 新增**图谱持久化存储表或 `insight.*` 写协议。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态锁定为 `deferred`（受门禁保护）。
