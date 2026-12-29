---
id: WP-11
title: 合成绑定双向弃权、逐判断实际证据依赖签名失效与生成前共同权限裁剪
track: T2
wave: W2
priority: P0
status: verified
owners: [Rho]
depends_on: [WP-06, WP-09]
assigned_agent: subagent-wp11
worktree: local-main
commits: [Rho@e9e0c75e]
updated_at: 2026-12-29
locked_files:
  - Rho/src/graph/service.ts
  - Rho/src/graph/synthesizer.ts
  - Rho/src/graph/inquiry-binding.ts
  - Rho/src/graph/map-notes.ts
  - Rho/web/use-graph-data.ts
shared_gate_files: []
---

# WP-11 · 合成绑定双向弃权、逐判断实际证据依赖签名失效与生成前共同权限裁剪

> 所属赛道：[T2 · 结论身份对齐、三层引用、Choice 替代边与逐判断依赖失效](../tracks/T2-claim-identity-invalidation-and-choice-graph.md) · 并行波次：**Wave 2**（依赖 `WP-06`, `WP-09`）

## 1. 目标与边界

根治方案二实测暴露的三项认知图谱底层缺陷：① 合成解释跨月错挂（June 落到 May）；② `claimsRevisionSig` 与 `checkSig` 在上游 `daily.csv` 连续修改时漏报、在笔记末尾加无关注释时误报；③ 派生文本可能跨权限暴露无权查看的原文数值。

## 2. 交付与核查清单

- [ ] **统一映射与前后双向弃权**（`service.ts`, `synthesizer.ts`, `inquiry-binding.ts`, `web/use-graph-data.ts`）：共用服务端对齐的 `ClaimSelector` 映射；移除解析端 basename / 首个 touch / 首线兜底与绑定端首线 / 共享路径抢占；同分、零候选或整线概括一律**不进 `byClaim`**。
- [ ] **逐条判断实际证据依赖失效**（`service.ts`, `map-notes.ts`, `synthesizer.ts`）：按每条判断实际引用的原句选择器、分项链接、核对表与结果、引用及上游静态输入（如 `daily.csv`）当前摘要、完整 `figureRevision` + 图元、运行步骤回执计算依赖签名；保存前重取投影拦截生成期间已过期的迟到模型响应。
- [ ] **生成前与下发前共同权限裁剪**：按正文来源、全部输入依赖及目标对象的共同权限交集过滤模型输入与服务端输出；依赖不明或越权时整段不返回；撤权或身份切换时清空旧缓存与面板状态。
- [ ] 注意：`service.ts` 与 `use-graph-data.ts` 属于 `check:engineering` 监控文件，拆出纯辅助函数避免大文件行数与状态数超标。

## 3. 验收硬标准

- 复跑方案二 §03、§04、§08 回归集：同表乱序、同句重复、改字、草稿分歧、跨项目同文、生成中变更、撤权测试 **已知歧义零误绑**；`daily.csv` `116 → 117 → 111` 100% 精准失效/恢复，末尾独立注释 0% 误触发局部重算；哨兵权限隔离测试 100% 通过；`npm run check:engineering` 0 警告。

## 4. 已执行证据与交接日志（Executed Evidence & Handoff Log）

- `2026-12-28`：初始化工作包卡片，状态 `pending`。
- `2026-12-29`：由 `subagent-wp11` 认领（worktree: `local-main`），状态切换为 `in_progress`。
- `2026-12-29`：状态更新为 `verified`；commit: `Rho@e9e0c75e`；实测证据: Rho build + check:contracts (190 ops) + test:contracts (19/19) + check:pack (initial=749.5/750 KiB) + check:engineering (longFunctions=0) + synthesis-invalidation-and-clipping/graph-inquiry-web/work-graph-v2/finding-consistency/graph-ledger (all pass, 0 fail)。
