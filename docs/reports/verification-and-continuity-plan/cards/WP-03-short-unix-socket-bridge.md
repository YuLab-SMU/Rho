---
id: WP-03
title: macOS / POSIX 短 Unix Socket 路径协同修复（Rho-core + Rho bridge）
track: T7
wave: W0
priority: P1
status: verified
owners: [Rho-core, Rho]
depends_on: []
assigned_agent: subagent-wp03
worktree: local-main
commits: [Rho-core@dd1349e, Rho@9b93a5a9]
updated_at: 2026-12-29
locked_files:
  - Rho-core/src/bin/rho-core/ipc_unix.rs
  - Rho-core/src/bin/rho-core/host.rs
  - Rho-core/src/bin/rho-core/client.rs
  - Rho/src/bridge.ts
  - Rho/src/processes.ts
shared_gate_files: []
---

# WP-03 · macOS / POSIX 短 Unix Socket 路径协同修复（Rho-core + Rho bridge）

> 所属赛道：[T7 · 独立基础设施侧轨](../tracks/T7-independent-infrastructure-and-isolation.md) · 并行波次：**Wave 0 独立侧轨**（与上层核对/UI 完全解耦）

## 1. 目标与边界

彻底解决深层目录或长中文路径项目下 `<projectRoot>/.rho/host.sock` 超过 macOS `SUN_LEN`（103 字节）导致受管 Host 无法启动或探测失败的底座限制，同时 100% 保持单项目单 Host 存储锁、既有 Host 领养（不重启他人 Host）与断线原请求身份恢复语义。

## 2. 交付与核查清单

- [ ] 先完整阅读 `../Rho-core/AGENTS.md` 与 `Rho/docs/EXECUTION.md`。
- [ ] `Rho-core`（`ipc_unix.rs`, `host.rs`, `client.rs`）：当 `state_dir/host.sock` 超过 POSIX `sun_path` 安全上限时，切换到用户专属 `0700` 短运行时路径（按规范化 `state_dir` 哈希命名），并在 `state_dir` 记录端点元数据供 `capability` 与客户端命令透明寻址；普通短路径保持 `state_dir/host.sock` 零回归兼容。
- [ ] `Rho`（`src/bridge.ts`, `src/processes.ts`）：对齐启动前 `capability` 探测、`ready` 行解析、连接恢复与自有子进程生命周期登记/孤儿诊断。
- [ ] **硬性红线**：执行 Cargo 编译与测试时**严禁并发运行任何其他 Cargo 进程**。

## 3. 验收硬标准

- `Rho-core` 串行 `cargo test` 全绿（含 `> 140` 字节超长 `state_dir` 绑定、并发锁冲突、断线 `lookup` 与 `shutdown` 测试）；
- `Rho` `npm run acceptance:execution` 与 `node --test test/process-lifecycle.test.mjs test/cancel-authority.test.mjs` 在超长目录路径下全绿。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`（独立侧轨，可与其他非 Cargo 工作包并行）。
- `2026-12-29`：由 `subagent-wp03` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho-core@dd1349e`；实测证据: Rho-core fmt + clippy -D warnings + cargo test --locked (88/88 incl. >140B UTF-8 relocation) + example; Rho build + acceptance:execution (14/14) + process-lifecycle/cancel-authority/service/short-unix-socket (11/11)。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho@9b93a5a9`；实测证据: Paired Rho bridge.ts + processes.ts short Unix socket support verified with RHO_CORE_BINARY=Rho-core/target/debug/rho-core。
