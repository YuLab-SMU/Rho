---
id: WP-08
title: 双路径 <=2,600 B 会话写作指引注入与 rho.clear-writing 技能升级
track: T5
wave: W1
priority: P0
status: verified
owners: [Rho]
depends_on: []
assigned_agent: subagent-wp08
worktree: local-main
commits: [Rho@9b93a5a9]
updated_at: 2026-12-29
locked_files:
  - Rho/src/conversation/driver.ts
  - Rho/src/project-notes.ts
  - Rho/skills/rho/operations/rho-clear-writing/SKILL.md
shared_gate_files: []
---

# WP-08 · 双路径 `<= 2,600 B` 会话写作指引注入与 `rho.clear-writing` 技能升级

> 所属赛道：[T5 · 双路径写作指引、未保存缓冲安全回执与共享离线复核](../tracks/T5-agent-writing-notes-feedback-and-offline-verify.md) · 并行波次：**Wave 1**（无前置代码依赖，立即就绪）

## 1. 目标与边界

同时覆盖 `claude-cli` 实际走的动态 `notesInstructions` 与 Claude ACP 走的 `staticNotesInstructions` 两条指引路径，在严守 `<= 2,600 B` 预算上限与前缀缓存不变性的前提下注入“最小可复制单元自洽、结果列前置、聊天去重”核心规则，并升级按需 `rho.clear-writing` 技能。

## 2. 交付与核查清单

- [ ] 改造 `src/project-notes.ts` 与 `src/conversation/driver.ts`：压缩静态分支重复的会话定位、笔记与扫描说明，在动态与静态两条路径同步加入 212 B 核心要求，同时保留用户指定在聊天直接交付完整内容时的优先级。
- [ ] 对齐方案二 §06 维护纪律：可核查结果写明精确路径与行键/字段（缺键说明限制，**严禁为消除红标篡改报告数字**），仅在真实方法分叉处写 `Choice` 及各自独立链接。
- [ ] 升级 `skills/rho/operations/rho-clear-writing/SKILL.md`：写入最小可复制单元自洽检查、新生成主结果表标识与关键结果列前置（既有 CSV 原样保留）、`.rho.html` 严格双门槛（确需反复切换口径改变主判断 + 原生表图不足，且严禁页面 JS 重写独立统计公式）、不塞任何评测题标准答案。

## 3. 验收硬标准

- 新增/扩展字节预算测试：遍历全部 8 种开关组合（含最大实际会话 ID、开启工作图与 Notebook、权限与未知状态提示），`staticNotesInstructions` 与 `notesInstructions` 100% **`<= 2,600 B`**，且 Turn-1 句首 `/command` 偏移为 0；
- `npm run test:clear-writing` 与 `node --test test/acp-conversations.test.mjs` 全绿。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`（零依赖，可随时并行派单）。
- `2026-12-29`：由 `subagent-wp08` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho@9b93a5a9`；实测证据: Rho build + check:contracts (190 ops) + test:contracts (19/19) + test:clear-writing (10/10) + writing-guidance-budget/acp-conversations (17/17); static<=2423B, dynamic<=2597B across all 8 configs。
