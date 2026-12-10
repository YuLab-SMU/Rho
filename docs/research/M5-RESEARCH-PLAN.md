# M5 研究评估 pilot 规划

Updated: 2026-11-17.

M5 承接 2026-11-16 完成的文献评估包和现有 Rho episode。它先把共享工作状态的机制主张变成一次可复核的内部 pilot，再根据结果决定是否进入研究者的 native workflow 对照。

## 里程碑问题

当长程研究任务跨越会话或参与者边界时，显式的共享工作状态能否减少重建目的、当前版本、变更理由和下一步所需的工作，同时保留部分结果、不确定性和领域检查？

M5 的分析单位是完整的 handoff-and-recovery task。一次任务中的点击、工具调用、cell 或重复读取都属于同一条运行记录。

## 进入 M5 时的证据

- 文献包已完成 28 篇论文的全文深读、28 份论文笔记、paper matrix、claim register、定位 brief 和两阶段评估协议。严格包验证已经通过。
- Rho 已有 continuity、Graph、review、literature reproduction、Notebook 和 foundation episodes，能说明记录、资源版本、动作、结果和恢复在已声明范围内的系统行为。
- `rho-internal-capability-v1` 已经 pilot-ready，仍需在运行前选定精确的 capability removal。`rho-native-workflow-v1` 等待内部 pilot 对任务、检查和时间边界的审查。
- HCI、CSCW、research-software、notebook 和 provenance 的定向比较仍未完成。独立研究者使用和 scientific work quality 也没有直接观察。

## M5 范围

### 纳入

1. 对相邻工作做一次有目标的补充检索，记录它覆盖的共享状态、交接、研究软件和 provenance 能力，并更新定位边界。
2. 选定一个能在同一任务、数据、Agent/model 和权限下被拿掉或重放的共享工作状态能力。候选能力需要满足四个条件：能从现有记录中观察，能保持科学任务不变，消融条件有清楚的行为边界，结果可由独立检查复核。
3. 固定两个 disposable task family。一个延续已有的 literature re-analysis 或 base-R 结果比较，另一个从 partial 或 failed run 中识别最后可信状态并修复下一步。
4. 固定 task snapshot、输入数据、软件和插件版本、Agent/model route、权限、提示词、资源版本和结果检查。每次运行注入一个已声明的 session boundary、lost acknowledgement、concurrent edit 或 partial output 事件。
5. 运行 `Rho-full` 与 `Rho-ablation`，使用数个并行 Agent runs 观察方向是否跨任务族重复。复用 `scripts/agent-trials.mjs` 的 disposable project 和记录方式，必要时为条件 fixture 增加最小 runner 适配。
6. 按 task-level 结果审查 primary、process 和 scientific measures，保留失败、部分结果、unknown endpoint、恢复尝试和 reviewer decision。

### 本轮暂缓

- 独立研究者招募、native workflow 对照和 participant-level 统计分析。
- broad novelty claim、general scientific benefit 和跨领域收益的判断。
- 在 pilot 之前锁定样本量、时间上限或统计检验。

## 工作包

### M5.1 证据与比较条件锁定

输出一页 capability brief，说明主张、机制、待消融能力、完整条件、消融条件、注入事件和观察边界。相邻工作补充检索与这份 brief 一起更新 `positioning-brief.md`、`claim-register.csv` 和 `evaluation-map.md` 的适用范围。

若候选能力无法在不改变任务或科学检查的情况下被隔离，记录原因并更换候选。若只能得到模型质量或执行质量的差异，保留 system evidence，机制主张继续保持 proposed。

### M5.2 任务 fixture 与领域检查

为两个 task family 写可重建的输入快照、起始状态、目标状态、变更点、故障注入点、输出清单和领域检查。任务选择以现有真实 episode 为起点，优先保留已经有明确问题、结果变化和 provenance 关系的案例。

每个条件都要能回答当前状态、发生了什么变化、变化为什么发生、下一步如何继续，以及输出是否通过领域拥有者的检查。无法建立这些检查的 fixture 留在候选清单，不进入 pilot。

### M5.3 运行记录与审查表

每条运行记录保留 task identity、condition、model and tool versions、input data、resource versions、actions、partial results、failure、recovery、final state、reviewer decision 和 unresolved uncertainty。

Primary measures 使用 continuation success、current-version identification、change-rationale accuracy、provenance completeness 和 recovery success。Process measures 记录 first correct continuation、reconstruction actions、turns/cells/tool calls、failed attempts、help requests 和 mismatches。Scientific measures 单独报告 domain-owned result check 和 declared analysis reproducibility。

### Benchmark 调整

M5 的 benchmark 单位是完整的 handoff-and-recovery task。它包含任务目标、输入数据、起始状态、参与者行动、故障、部分结果、恢复、最终状态和领域检查。点击、工具调用、cell 和重复读取属于同一条 task 记录，不作为独立样本。

近期只比较两个条件。`Rho-full` 保留选定的共享工作状态能力，`Rho-ablation` 只移除这一项能力。任务、数据、Agent/model、权限、软件和插件版本、提示词、资源版本、turn limit 与领域检查保持一致。native workflow 对照留到内部 pilot 证明 capability removal 可隔离之后。

两个 task family 固定为结果变化与方法理由、部分或失败运行的恢复。每次运行注入一个已声明的 session boundary、lost acknowledgement、concurrent edit 或 partial output 事件。并行 Agent runs 用来观察方向能否重复，不把同一次运行里的多个事件当作多个样本。

指标先保持分层。Primary measures 评估接续、当前版本、变化理由、证据完整性和恢复。Scientific guardrails 单独报告领域检查、分析可重现性、无依据主张和不确定性保留。Process measures 与 resource measures 用来解释成本、误解和失败原因，不压成单一总分。

完整的任务快照、条件清单、运行日志、故障注入、原始证据、领域检查、reviewer decision 和 unresolved uncertainty 进入同一 run record。`partial`、`abandoned` 和 `unknown` 保持独立类别。

实现直接复用现有 `scripts/agent-trials.mjs`、项目 fixture、Git 或普通文件、插件 owner 的领域检查和已有运行记录。Rho 只补条件、共享状态、请求身份和恢复事实的连接，暂不建立新的通用 runner、模型 registry 或科学总分。

详细的生信研究阶段、组件 owner 和后续 benchmark 任务见 [Rho 面向生信科研的研究路线图](BIOSCI-RESEARCH-ROADMAP.md#benchmark-调整)。

### M5.4 Pilot 执行

先用同一 fixture 在两个条件和两个 task family 上跑通最小覆盖，检查能力消融是否可见、科学检查是否仍然有效、失败是否能被完整记录。随后按 pilot 结果决定确认性运行的数量和时间边界。

缺少 acknowledgement 时继续观察原始 request。任何 recovery 都保留原身份、已确认输出和 unknown 状态。新的 execution identity 不能由缺失的 acknowledgement 触发。

### M5.5 结果复核与转段决策

把每个 task 作为分析单位，比较条件层面的结果和分布，报告所有 partial、abandoned 和 unknown run。审查系统记录、运行轨迹、领域检查和 reviewer judgement 的分工，不把同一条运行中的多个观察当作独立样本。

M5 结束时更新 `run-log.jsonl`、`evaluation-map.md` 和 claim register，并给出一项转段决定。若主结果方向在两个 task family 上重复，且差异无法由单次失败或 model turn limit 解释，才进入 `rho-native-workflow-v1` 的任务和参与者 pilot。否则保留机制主张的 proposed 状态，先修正 capability、fixture 或记录方式。

## 首个迭代 brief

```text
Question:       选定的共享工作状态能力能否在同一任务上被清楚隔离，并改变 handoff-and-recovery 的重建与恢复结果
Setup:          两个 disposable task family，固定项目快照、数据、版本、权限、Agent/model route 和领域检查
Change:         建立 Rho-full 与一个 Rho-ablation 条件，并为每次运行注入一个已声明的边界事件
Run:            两个条件各覆盖两个 task family，使用并行 Agent runs，保留完整运行目录与 partial/unknown 状态
Look at:        能否识别当前版本和变化理由，能否采取正确续接动作，provenance 是否完整，科学检查是否仍然通过
Change course:  若能力不可隔离、任务检查失效或模型限制主导结果，记录原因并回到 capability 或 fixture 选择
```

## M5 完成条件

- capability brief 已记录精确的消融范围、条件边界和选择依据。
- 两个 task family 都有可重建 fixture，两个条件都能执行领域检查。
- 两个条件和两个 task family 的 pilot 运行都有完整记录，失败、部分结果和 unknown endpoint 没有被折叠成成功或失败。
- task-level review 已给出 primary、process、scientific 三层结果和限制。
- claim register、evaluation map 和 run log 已同步，下一阶段是进入 native workflow pilot、修正内部比较，或暂停机制主张并补充证据。

## 现阶段保持开放的决定

1. 精确的 capability removal 及其可观察替代条件。
2. 两个 task family 的最终 fixture 和故障事件分配。
3. 运行所用 Agent/model route、版本和时间边界。
4. 领域拥有者、运行观察者和独立 rubric scorer 的具体角色。
5. 相邻 HCI、CSCW、research-software、notebook 和 provenance 工作的补充来源。

## 依据

- [Rho evaluation map](../../research/rho-evaluation/evaluation-map.md)
- [Phase 1 internal capability comparison](../../research/rho-evaluation/experiment-protocols/phase-1-internal-ablation.md)
- [Phase 2 native workflow comparison](../../research/rho-evaluation/experiment-protocols/phase-2-native-workflow.md)
- [Rho status](../STATUS.md)
- [Rho roadmap](../ROADMAP.md)
- [Rho development method](../DEVELOPMENT.md)
