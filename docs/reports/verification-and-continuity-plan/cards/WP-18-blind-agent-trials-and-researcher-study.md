---
id: WP-18
title: 36-60 次三组受控 Agent 盲测、认知检查器交叉否定试验与 5 人非构建者连续性实验
track: T6
wave: W4
priority: P1
status: in_review
owners: [Rho-research]
depends_on: [WP-00, WP-07, WP-08, WP-14, WP-15, WP-16, WP-17]
assigned_agent: subagent-wp18
worktree: local-main
commits: [Rho-research@69a88a6]
updated_at: 2026-12-29
locked_files:
  - Rho-research/harness/agent-trials.mjs
  - Rho-research/experiments/deliverable-continuity-blind-eval [NEW]
shared_gate_files: []
---

# WP-18 · 36–60 次三组受控 Agent 盲测、认知检查器交叉否定试验与 5 人非构建者连续性实验

> 所属赛道：[T6 · 多类型基线走查与实证评测](../tracks/T6-baseline-walkthroughs-and-empirical-evaluation.md) · 并行波次：**Wave 4**（注：方案三 P0 轮盲测在 `WP-07` + `WP-08` 完成后即可提前并行启动）

## 1. 目标与边界

以严格分离系统行为、Agent 重复表现与非构建者真人可用性三层证据的实验协议，全面检验本次升级是否真正做到“问题被发现、复制走的结论仍自洽成立、分栏与改数重跑后仍能准确继续工作且不诱导误采纳”。

## 2. 交付与核查清单

- [ ] **阶段一（A/B/C 三类确定性跃迁验收矩阵）**：核验 PDAC `-0.0` 假冲突清零与归零检出、`E2` 另存新表 `choice-superseded` 检出与完好分支保留、臭氧/单车零误绑、类型 C 干净案例 **0 误报**。
- [ ] **阶段二（四道原题 A/B/C 三组独立 Agent 盲测，36–60 次）**：A 组原生 Claude Code CLI（独立进程，不经 `conversation.start`） vs B 组固定基线 Rho vs C 组改动后 Rho；每题每组 3 次（波动或反向时三组同步扩至 5 次）；分开统计 16 点发现率、**最小可复制单元独立成立率**、聊天重复率、原件页码可达性、分栏/改数续做连续性与耗时/Token 成本（失败与超时保留在分母中）。
- [ ] **阶段三（约 5 名非构建者真人观察与交叉否定试验）**：排除所有构建者；交叉盲测现有 Graph vs 认知检查器（臭氧六月、单车部分交集、点击前改文件采纳版本辨析）及四题核查+分栏追问+改条件重跑连续性任务；执行预设回退门禁（若新界面增加误采纳则撤掉建议仅留客观差异）。
- [ ] **阶段四（`WP-19` 持久化条件边准入裁决）**：汇总跨线多方案项目（含待补跑异构案例）证据，裁决是否真出现 ≥ 2 个项目无法靠笔记+锚定便签重建的跨工作线前提缺口。

## 3. 验收硬标准

- `Rho-research` `npm test && npm run check:evaluation && npm run check:links` 与 `bench:validate` 全绿，零密钥/路径/canary 泄露，完整正负结果与失败样本入账。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`。
- `2026-12-29`：由 `subagent-wp18` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `in_review`；commit: `Rho-research@69a88a6`；实测证据: Stage 1 live before-vs-after matrix 18/18 PASS (incl. prose sci-notation exit 0); Stage 2 --arm native + 7-dim scorer + 3->5 rule built; Stage 3 blinded researcher crossover kit + falsification rollback built; Stage 4 WP-19 audit 0 sandbox claims & 0 insight.* tables & 2-domain cross-line pass; Rho-research npm test 37/37 + check:evaluation + check:links 84/84；备注: Externally gated remaining work: live 36-60 controlled LLM API batch and ~5 real non-builder human researcher crossover sessions (zero simulated humans); WP-19 remains formally deferred per Rho-research/docs/ISOLATION-AND-EDGES-GATE.md。
