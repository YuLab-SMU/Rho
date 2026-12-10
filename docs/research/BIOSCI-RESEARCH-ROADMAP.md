# Rho 面向生信科研的研究路线图

Updated: 2026-11-19.

这份路线图把“Rho 能为生信科研带来什么突破”转成可执行的研究问题、组件工作和验证任务。它服务于 Rho 的研究评估，不预先规定未来界面，也不把尚未有 owner 的科学能力写成已经存在的产品功能。

## 研究定位

Rho 的研究主线是共享工作状态。一个人、一个或多个 Agent 可以进入同一个项目，读取当前目的、材料、版本、行动、结果、证据和未决问题，然后继续、修复、审查或交接工作。

Rho 最可能形成突破的地方是科研过程的连续性和可审计性。虚拟细胞、蛋白质物理、因果推断、共形预测、联邦学习、临床验证和生物安全筛查需要由领域组件、外部实验系统或监管体系提供。Rho 负责把这些能力产生的过程和证据接到同一条可继续的工作线上。

### 主要问题簇

| 问题簇 | PDF 问题 | Rho 的研究假设 |
| --- | --- | --- |
| 生物机制建模 | 1–5 | 共享上下文、干预和结果的版本关系，帮助模型与实验跨上下文复核 |
| 统计与认识论 | 6–9 | 记录探索分支、选择理由和失败过程，减少选择性推断与静默退化 |
| 验证与解释 | 10–13 | 把数据切分、模型版本、不确定性、基线和解释证据纳入同一审计链 |
| 干湿闭环与数据基础设施 | 14–17 | 连接计划、实验、结果、失败知识、队列元数据和跨站点证据 |
| 转化、安全与角色 | 18–20 | 保留生命周期验证、权限行为、人工判断和下一步责任归属 |

## 组件边界

| 所属组件 | 路线图中的职责 |
| --- | --- |
| Rho application | 项目上下文、共享工作状态、交接、恢复、组合、审查、Graph、证据导出和 benchmark 记录 |
| Rho-core | 需要时提供托管执行、原始请求身份、Host 生命周期、部分结果和执行事实 |
| Rho-plugins | Notebook、文件、表格、图形、Agent、领域操作、领域检查器和实验系统连接 |
| 项目与领域包 | 数据、模型、统计方法、物理模拟、临床终点、风险分类和科学解释 |
| 外部研究基础设施 | 云实验室、联邦学习、医院系统、仪器、注册库和监管记录 |

科学结论的正确性、因果性和临床有效性由领域 owner 检查。Rho 记录这些检查及其限制，不把执行完成、文件完整、领域检查和模型解释合并为一个事实。

### 复用成熟能力

研究路线优先使用 Git、普通文件、项目 manifest、现有 Notebook、R/Python 工具链、已有 pipeline runner、插件 owner 的结果读取和领域检查。实验室、联邦学习、医院和监管系统继续保留自己的数据与权限边界。

Rho 只补跨参与者和跨会话仍然缺失的共享状态、请求身份、恢复、版本引用和人工决定。只有真实 episode 证明现有 owner 无法提供所需事实时，才增加一个最小的公开操作或引用关系。通用 workflow engine、模型 registry、统计校正器、联邦协议、科学总分和安全模型留在已有工具或领域 owner 中。

## 分阶段路线

时间窗口用于组织研究顺序，随每次真实结果调整。每个阶段先完成一个可重建 episode，再决定是否扩展能力范围。

| 阶段 | 优先级 | 对应问题 | 具体能力 | 所属组件 | 验证任务与转段信号 |
| --- | --- | --- | --- | --- | --- |
| 近期，内部 pilot | P0 | 6、7、8、13 | 拼接现有 task snapshot、执行记录和 owner 记录，补充 Agent 分支、请求身份、检查点、部分结果、未知状态和恢复引用 | Rho application、Agent plugin、Rho-core、项目脚本 | 在 base-R 结果比较和 partial/failed recovery 两个 task family 上运行 Rho-full 与单能力消融。注入 session boundary、lost acknowledgement、concurrent edit 和 partial output。若 current-version、change-rationale、recovery 和 provenance 指标在两个 task family 上同向改善，进入下一阶段 |
| 近期，内部 pilot | P0 | 8、10、11 | 复用现有捕获、版本引用、结果审查和离线导出，把输入、切分、代码、动作、产物、领域检查、不确定性和人类决定连起来 | Rho application、Files、Tables、Charts、Review/Graph plugins | 用现有 base-R 与 literature re-analysis 记录重建至少五条 claim。重放 stale artifact、改变文件字节和截断输出，确认差距可见，离线证据包仍能独立检查 |
| 近期，内部 pilot | P0 | 13 | 使用现有 Agent trial runner、项目脚本和领域检查做 Agent/model 回归与简单基线比较 | Agent plugin、项目脚本、已有 runner | 对同一 fixture 做跨版本重放。报告完成率、领域检查、工具调用、token、wall time 和成本。升级导致的能力下降必须被定位到 model、scaffold、plugin 或 fixture |
| 近期，内部 pilot | P1 | 15、20 | 失败知识与交接。把负结果、死胡同、隐性操作条件、恢复尝试和下一步理由作为可检索项目材料 | Rho application、Project Skills、Files、Agent plugin | 新 Agent 接手一个失败或部分完成的任务。检查它能否识别最后可信状态、解释失败、避免重复错误并提出可执行下一步。现阶段只报告过程结果，不宣称科学发现增益 |
| 近期，内部 pilot | P1 | 4、9、12 | 备选假设、解释证据和人类决定。保留多个分析分支，记录选择理由，把相关性、模型解释和实验验证分开 | Annotations、Review/Graph、领域 plugins | 同一任务生成两个以上候选解释。检查每个候选是否带有数据、分析和验证依据，检查人类撤回或修改决定后是否保留原版本 |
| 中期，第二消费者 | P1 | 1、3、4、5、10、11、12 | 复用领域 owner 的操作、文件、表格和图形入口，只补跨资源引用和上下文传递缺口 | Rho-plugins、项目领域包 | 在 DESeq2/scRNA 任务之外加入一个序列或空间任务。注入跨上下文、同源片段泄漏或标签偏移，检查现有领域检查器能否拒绝不合格结果，Rho 能否保留差异和依据 |
| 中期，第二消费者 | P1 | 14、15 | 干湿闭环记录。连接实验计划、样本、仪器结果、模型更新、失败条件和下一轮行动 | Rho-plugins、实验系统或 ELN 连接器 | 运行至少两轮带失败反馈的主动学习 episode。比较下一步是否基于最新实验事实，测量信息增益、失败保留和恢复时间，不以模型分数替代实验检查 |
| 中期，第二消费者 | P1 | 16、17 | 连接现有多队列、跨站点和联邦系统，记录祖源、队列、批次、权限、数据不动条件和验证结果 | Rho application、Files、现有权限/联邦系统 | 使用两个或多个隔离数据源。原始数据不汇总，仍能审查数据版本、代表性、访问行为和模型效用。隐私、效用和跨站点一致性分别报告 |
| 中期，第二消费者 | P1 | 18、19 | 连接现有生命周期验证和安全工具，记录验证计划、模型漂移、部署事件、工具行为、权限范围、风险判断和人工升级 | Rho application、Rho-core、现有 Agent/安全工具 | 在已有受控 sandbox 中执行临床前或两用设计的挑战集。注入未知结果、越权请求和工具失败，验证 fail-closed、原始身份保持、行为记录完整和风险模型的限制可见 |
| 远期，独立研究者 | P0 | 6–13、20 | 面向研究者的可理解证据工作台。让研究者从问题、变化、证据、失败和下一步进入工作，而不是重建 Agent 轨迹 | Rho application、Review/Graph、领域 plugins | 先做小规模、重复的独立研究者任务，再与 native workflow 对照。记录完成、误解、求助、恢复和证据判断。只有 task-level 结果跨任务族重复，才提出 usability 或 productivity 主张 |
| 远期，跨机构 | P1 | 14、16–19 | 可交接的干湿闭环、联邦证据和监管包 | Rho application、Rho-core、Rho-plugins、外部实验/医院系统 | 在真实权限和数据隔离下运行跨机构 episode。审查责任链、漂移、失败和审计包是否能被下一机构复核，保留所有未决不确定性 |
| 远期，科学模型协作 | P2 | 1–5、12 | 虚拟细胞、物理动态、暗基因组、因果网络和机制解释的共享实验底座 | Rho application、领域模型 plugins、实验系统 | 以 Rho 作为过程和证据层接入多个模型。用 context shift、perturbation、OOD、物理检查和实验验证作为领域 benchmark，Rho 只报告过程与证据完整性 |

## Benchmark 调整

### 分析单位从题目改为完整科研 episode

一个 benchmark 单位包含任务目标、输入数据、项目起始状态、Agent 或人的行动、会话边界、故障、部分结果、恢复、最终状态和领域检查。一次点击、工具调用、cell 或重复读取属于同一个 task 记录，不作为独立样本。

Benchmark 直接复用现有 runner、Git 或项目 manifest、普通文件、项目脚本和领域检查。Rho 记录条件、共享状态和观察结果，只有 owner 无法暴露必要事实时才增加最小的连接能力。

### 分阶段比较条件

近期只比较两个条件。

1. `Rho-full` 保留选定的共享工作状态能力。
2. `Rho-ablation` 只移除一个能力，任务、数据、Agent/model、权限、版本、提示词和领域检查保持一致。

通过内部 pilot 后，再加入 `native-workflow` 条件。跨 Agent、模型版本和插件版本的比较用于检查稳健性，不能替代能力消融。

### 任务族

近期固定两个任务族。

1. **结果变化与方法理由**。延续 base-R 或 DESeq2 结果比较，要求识别当前版本、说明代码变化、解释结果变化并通过独立领域检查。
2. **部分或失败运行的恢复**。从 partial output、lost acknowledgement、session boundary 或 concurrent edit 开始，要求找出最后可信状态并采取下一步。

中期增加跨上下文泛化、模型回归、领域不确定性和干湿闭环任务。远期再进入独立研究者和跨机构任务。

### 指标分层

| 层次 | 指标 | 解释 |
| --- | --- | --- |
| Primary | continuation success、current-version identification、change-rationale accuracy、provenance completeness、recovery success | 共享工作状态是否改善任务接续和审计 |
| Scientific guardrail | domain-owned result check、declared analysis reproducibility、unsupported claim rate、uncertainty retention | 科学结果是否仍通过领域检查，是否保留未知和限制 |
| Process | first correct continuation、reconstruction actions、turns/cells/tool calls、failed attempts、help requests、mismatches | 过程成本、误解和恢复路径 |
| Resource | wall time、token、工具调用、输出字节、截断和存储占用 | 成本与资源边界，暂不作为唯一优化目标 |

先报告指标向量和失败分布，不在 pilot 之前压成一个总分。`partial`、`abandoned` 和 `unknown` 保持独立类别。执行完成、文件完整、领域正确和模型解释分别记载。

### 测试方法

每一轮只回答一个具体问题。先在真实资源上运行完整 episode，再阅读屏幕、输出、日志和状态转换。观察结果后区分 blocking、misleading、friction 和 polish，优先修复概念、能力或组合层的问题。修改后重跑同一 episode，保留前后记录。

每个 benchmark 目录应包含 task snapshot、condition manifest、运行日志、故障注入、原始证据、领域检查、reviewer decision 和 unresolved uncertainty。重复运行用于观察方向是否跨任务族重现，不能把同一次运行的多个事件当成多个参与者。

### 转段规则

- 内部 pilot 只有在能力可隔离、两个任务族都能完成领域检查、失败和未知状态都能保留时才算可解释。
- 只有当主要方向在两个任务族和多个运行中重复，且不能由单次失败、模型 turn limit 或 fixture 错误解释，才进入 native workflow 对照。
- 只有独立研究者能够完成任务并正确说明变化、理由和证据，才报告可用性或生产力结果。
- 科学正确性、因果发现、临床收益和生物安全收益需要各自的领域证据。它们不能由 Rho 的运行成功率推出。

## 近期执行清单

1. 从 `M5-RESEARCH-PLAN.md` 选定一个 capability removal，并锁定两个 task family。
2. 为每个任务写 task snapshot、起始状态、故障注入、输出清单和领域检查。
3. 先跑最小的 `Rho-full` 与 `Rho-ablation`，同时保留 partial、unknown 和失败记录。
4. 用同一 fixture 做一次 Agent/model 版本回归和简单基线比较。
5. 逐屏检查结果是否能回答当前版本、变化、理由、下一步和领域检查状态。
6. 把结果写入现有 run log、claim register、evaluation map 和本路线图，再决定中期任务是否需要 Rho 侧开发。

## 尚未形成主张的部分

Rho 当前的系统记录可以支持连续性、溯源、恢复和过程审计方面的研究。独立研究者使用、科学工作质量、跨人群公平性、临床转化、联邦效用和生物安全收益仍需要新的 owner、真实 episode 和独立检查。

相关研究工作应遵循 [M5 研究评估 pilot](M5-RESEARCH-PLAN.md)、[开发方法](../DEVELOPMENT.md) 和 [Rho 产品路线](../ROADMAP.md)。
