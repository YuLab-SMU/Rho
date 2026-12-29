---
id: WP-16
title: AnswerBoard 回答处置点击前文件漂移对比与退回跟进消息独立请求恢复
track: T3
wave: W3
priority: P0
status: verified
owners: [Rho]
depends_on: [WP-13]
assigned_agent: subagent-wp16
worktree: local-main
commits: [Rho@e9e0c75e]
updated_at: 2026-12-29
locked_files:
  - Rho/web/answer-board.tsx
  - Rho/src/conversations.ts
  - Rho/src/operations/handlers/conversation.ts
shared_gate_files:
  - Rho/web/i18n/workbench-zh-CN.ts
---

# WP-16 · `AnswerBoard` 回答处置点击前文件漂移对比与退回跟进消息独立请求恢复

> 所属赛道：[T3 · 接手者四栏分诊、认知检查器与回答处置恢复](../tracks/T3-cognitive-inspector-triage-and-decisions.md) · 并行波次：**Wave 3**（仅依赖 `WP-13`）

## 1. 目标与边界

修复方案二本地服务实验（`answer.py`）实测确认的两处回答处置风险：① 点击“采纳”前已修改磁盘文件因 `mtime > decidedAt + 1s` 筛选被漏报；② “退回决定”生效后跟进消息发送失败，用户重试导致重复追加决定；同时对齐方案三概览首屏主成果与决定性限制呈现。

## 2. 交付与核查清单

- [ ] **精确捕获版本对比**（`web/answer-board.tsx`, `src/conversations.ts`）：用决定记录所保存的回答捕获快照版本（`results`）直接对比当前工作区文件/缓冲区版本摘要，无论文件是在点击前还是点击后被修改，均准确提示*“采纳的是回答所附版本。当前文件另有变化。”*（无捕获版本时单独标明）。
- [ ] **决定与跟进消息请求身份解耦**（`web/answer-board.tsx`, `src/operations/handlers/conversation.ts`）：保持 `browser:local` 本机人硬权限边界；分开维护决定请求 ID 与修改消息请求 ID：
  - 退回决定已生效但消息未发出/校验失败 → 显示*“已记录退回，消息未发出”*，仅允许补发或编辑消息，绝不重复追加决定；
  - 重载后发送状态未知 → 先按原请求标识重读查证，无法确证时显示*“送达未确认”*，严禁自动重发；
  - 多窗口已被新决定替代 → 显示最新处置链并暂停旧跟进草稿；
  - 消息送达后显示*“已发送修改请求”*，等待后续工作，不冒充已修改完成。

## 3. 验收硬标准

- 扩展 `test/answer-decisions.test.mjs` 与 Chrome 交互测试：完整复跑点击前改文件、退回后空消息报错补发、迟到原 `changeId` 重试、多窗口并发替代与断线重载未知态 5 组用例，`0` 重复决定、`0` 版本漏报。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`。
- `2026-12-29`：由 `subagent-wp16` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho@e9e0c75e`；实测证据: Rho build + check:pack (0.0 B initial delta, 749.5/750 KiB) + answer-decisions/answer-decision-recovery/answer-board (18/18 incl. Chrome E2E across all 5 drift/recovery scenarios, EN/zh-CN, 390x844)。
