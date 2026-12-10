# 03 · 图谱结构精化与 Agent 协作工作流设计

> 上一卷：[02 · 服务端同源架构与 `graph.read` 协议设计](02-service-architecture-and-protocol.md) · 返回目录：[报告总览](README.md) · 下一卷：[04 · 分阶段实施路线与受控实证评估方案](04-staged-implementation-and-evaluation.md)

把分层工作图谱搬到服务端并通过 `graph.read` 暴露出去，解决了“能不能读到”和“上下文装不装得下”的问题；但要让 Agent 读完图谱后**做出准确的续接与修复判断**，还必须修补图谱模型在真实长程项目中暴露出的两个结构缺陷，并为 Agent 建立清晰的工具协同规范。

---

## 1. 模型精化一：收敛工作线归并规则，消除“巨型工作线”坍缩

### 1.1 问题复盘：为什么 16 个会话会有 13 个坍缩成 1 条工作线？

在现行算法中，未被 `project-notes.md` 章节显式认领的会话（称为松散会话 `loose`）采用如下归并逻辑：
1. 收集每个回合产出或修改过的所有文件路径（`makes == true`，仅排除了 `project-notes.md` 本身）；
2. 遍历所有松散回合及其产出的每个文件路径 `path`：如果此前已有另一个会话修改过 `path`，就在并查集（Union-Find）中将两个会话无条件合并（`union(convA, convB)`）。

并查集具有**强传递性**。在持续数天的真实分析项目中，以下几类文件极易扮演“超级连接点（Hub File）”的角色：
- 项目级说明与索引文档：`README.md`、`CHANGELOG.md`、`TODO.md`；
- 环境与依赖描述文件：`requirements.txt`、`pyproject.toml`、`environment.yml`、`renv.lock`、`.gitignore`；
- Agent 行为规范与项目级经验文件：`.claude/skills/*/SKILL.md`、`AGENTS.md`、`CLAUDE.md`；
- 被多个独立课题顺手补充过一个辅助函数的公共工具文件：如 `R/utils.R`、`src/helpers.py`。

只要会话 1 和会话 2 都更新过 `README.md`，会话 2 和会话 3 都往 `renv.lock` 里装过包，会话 3 和会话 4 都修过 `R/utils.R`，原本属于四个完全不同科学子问题的会话就会坍缩成同一条包含数十条消息的巨型工作线。对人类而言这表现为长达上万像素的单列卡片；对调用 `graph.read(overview)` 的 Agent 而言，这直接抹平了项目的模块边界，使顶层概览退化为“一个无所不包的大筐”。

### 1.2 三项结构性改进规则

在不引入任何大模型猜测、保持 100% 确定性的前提下，通过以下三项规则即可彻底消除错误坍缩：

1. **建立“非归并共享文件（Non-Grouping Shared Files）”过滤规则**：
   - 保留这些文件的底层 `Touch` 记录（展开步骤或检索文件时依然完整可见），但在计算工作线归并（`madeBy` 用于会话聚类）时，除 `project-notes.md` 外，同步排除以下路径模式：
     - 根目录及各级说明文档：`README*`、`LICENSE*`、`CHANGELOG*`；
     - 环境、构建与版本控制配置：`.gitignore`、`.gitattributes`、`renv.lock`、`.Rprofile`、`requirements*.txt`、`pyproject.toml`、`uv.lock`、`environment*.yml`、`Dockerfile`、`Makefile`、`Snakefile`；
     - Agent 规范与项目级经验目录：`.claude/**`、`AGENTS.md`、`CLAUDE.md`。
2. **用“主要产物归属 + 扇出度抑制”替代无条件传递并集**：
   - 区分“首次创建/重写某分析脚本或结果表的会话”与“跨课题顺手微调公共脚本的会话”；
   - 若某个文件被超过阈值数量（例如 $> 3$ 个）彼此无其他共同产物的独立会话修改过，说明它是跨课题共享基础设施而非单一子课题私有产物，自动停止以该文件作为传递合并桥梁，改用跨线依赖边（`flows`）表达先后修改与使用关系。
3. **将 `Talk`（会话段）正式纳入可寻址节点树**：
   - 现行模型中，`WorkNode` 的层级直接从 `line` 跳到 `ask`（`line.children` 全是 `a:...`），`talksOf()` 只是画布渲染时临时拼出的旁路辅助结构。
   - 优化后，当一条工作线包含 $\ge 2$ 个会话时，树结构显式插入 `talk` 层级（`line` → `talk (t:<convId>)` → `ask` → `activity` → `step`；单会话工作线亦可在 `line` 摘要中保留 `talks` 元信息并兼容直接展开 `asks`）。这样即使某条核心工作线真的历经了 5 个会话、56 条消息，`node("l:...")` 返回的也是清晰的 **5 个会话阶段**（各自带标题、日期、消息数、步数与成败统计），Agent 只需再对目标会话调一次 `node("t:...")`，每层信息量始终收敛在 10 条左右。

---

## 2. 模型精化二：补齐数据输入触达，打通直达原始数据的溯源链

### 2.1 问题复盘：为什么 `support()` 常常在脚本文件处断链？

反向溯源函数 `support(layers, paths)` 的核心价值是回答：**“这条结论 / 这张结果表，究竟用了哪些原始数据、经过哪几步算出来的？”**

它的回溯逻辑是交替查找“生成步骤”与“同步骤输入文件”：
$$\text{结果文件 } R \xrightarrow{\text{makes}=\text{true}} \text{运行步骤 } S_{\text{run}} \xrightarrow{\text{makes}=\text{false}} \text{脚本 } C \xrightarrow{\text{makes}=\text{true}} \text{写脚本步骤 } S_{\text{write}}$$

走到 $S_{\text{write}}$ 之后，如果写脚本前 Agent 并没有用 `Read` 工具完整读过 `data/counts.csv`（例如只在终端跑过 `ls data/` 或 `head -n 5 data/counts.csv`——而 `head` 虽会产生 `named` 边，却挂在早先的 `look` 步骤上，不挂在 $S_{\text{run}}$ 或 $S_{\text{write}}$ 上！），回溯队列在 `scripts/analysis.R` 处就找不到任何未生成的上游文件，只能把脚本本身列入终止集合 `open`，漏掉了真正的原始输入 `data/counts.csv`。

在交互式 R/Python 会话（Notebook）中同样存在断链：内核在运行每个单元时，其实已经通过底层追踪记录了 `cell.files`（包含 `{ path, how: "read" | "wrote" }`），但现行转换函数在将人类或 Agent 单元转为图谱结构时，**只提取了 `how === "wrote"` 写入变更，把 `how === "read"` 丢弃了**。

### 2.2 双通道分级补全方案（严守诚实证据基底）

为了在不虚构因果保证的前提下打通最后一公里，按证据确定性分两级补全上游输入触达：

| 补全通道 | 数据来源（均已存在于现有组件中） | 注入的图谱触达关系（`Touch`） | 证据可靠性说明 |
| --- | --- | --- | --- |
| **通道 A：交互式内核运行时读取（高可信度）** | 内核单元记录 `cell.files` 中 `how === "read"` 的项目内路径（含人类运行的单元与 Agent 通过 `kernel.run` 运行的单元，包括在会话内 `source()` / `exec()` 执行脚本时触发的读取） | 绑定到对应单元步骤 `s:...`，标记 `verb: "read"`，`basis: "observed"`，`makes: false` | 由 R/Python 会话运行时在单元执行期间直接记录，属于真实发生的文件读取观察事实。 |
| **通道 B：被运行脚本的静态字面量输入解析（辅助可信度）** | 对行为图中存在 `runs` 边的 R/Python 脚本文件（优先取运行当时捕获的快照字节，无快照时取当前文件并注明），复用已有的静态代码数据流分析器提取读写调用中的项目内字面量路径（如 `read.csv`、`read.table`、`readRDS`、`fread`、`pd.read_csv`、`pl.read_parquet` 等） | 绑定到执行该脚本的步骤 `s:...`，仅当项目内存在对应路径或历史曾触达过该路径时生效，标记 `verb: "named"`，`basis: "named"`（附来源细类 `source: "script-static"`），`makes: false` | 明确标为静态代码文本命名（`named`）而非运行时观察（`observed`）：若脚本内部通过动态拼接字符串或条件分支决定文件名，静态解析不强猜，未覆盖部分保持诚实留白。 |

补上这两条通道后，再来运行 `support("results/rnaseq_mutant_overlap.csv")`：

```mermaid
flowchart RL
  R["results/rnaseq_mutant_overlap.csv<br/>（结果表）"] -->|"changed / wrote (observed)"| Run["步骤：Rscript scripts/rnaseq_overlap.R<br/>或 kernel.run 单元"]
  Run -->|"runs (named)"| Script["scripts/rnaseq_overlap.R<br/>（分析脚本）"]
  Run -->|"read (observed) 或 named (script-static)"| D1["results/phenotypes_clean.csv<br/>（上游清洗表）"]
  Run -->|"read (observed) 或 named (script-static)"| D2["data/rnaseq_counts.csv<br/>（原始计数矩阵 → openInput）"]
  Script -->|"wrote (reported)"| Write["步骤：Wrote scripts/rnaseq_overlap.R"]
  D1 -->|"wrote (observed)"| PrevRun["工作线 l:c1 的清洗步骤"]
  PrevRun -->|"read (observed)"| D0["data/phenotypes_raw.csv<br/>（原始表型表 → openInput）"]
```

整条证据链将从最终结论无缝穿透脚本与跨工作线中间表，一直落到最底层的原始输入文件 `data/rnaseq_counts.csv` 和 `data/phenotypes_raw.csv`，同时每一跳是“运行时观察到的读取”还是“脚本源码字面量命名的读取”都一目了然。

### 2.3 为什么不在建图阶段引入大模型生成节点摘要？

一个常见的诱惑是：“要不要让后台调一个小模型，把每个活动和每条工作线总结成更漂亮的一句话？”

本方案明确**不在服务端图谱构建路径中引入大模型调用**，理由如下：
1. **违背纯只读零副作用与无凭据依赖原则**：本地服务可能在离线环境、无模型 API 凭据或外部客户端自带私有路由的场景下运行，只读查询不应发起外部网络调用或消耗用户模型配额。
2. **确定性与防幻觉**：规则计数标题（如 `"Edited fit.R and ran it 3 times · 1 failed"`）虽然朴素，但对 Agent 而言**信息密度极高且 100% 准确**；而模型摘要很容易把失败尝试误写成已完成结果。
3. **现成的意图文本已足够丰富**：会话记录中已保存了 Agent 在动作前输出的过渡句（`said`）、Bash 工具的 `purpose` 描述、Notebook 单元的 `purpose` 参数以及脚本中的 `# means:` 变量语义注释。把这些**执行当时留下的第一手原话**直接透出到 `WorkNode.said` 中，既零延迟又完全忠于原始记录。

---

## 3. 三类共享状态机制的职责边界

在引入 `graph.read` 之后，工作台中存在三类与“任务进展和知识传递”相关的机制。必须在系统设计与 Agent 操作指引中把三者的职责划清，避免功能重叠或认知混乱：

| 维度 | 分层工作图谱（`graph.read`） | 任务地图（`task.map.*`） | 项目笔记与项目级经验（`project-notes.md` & `.claude/skills/`） |
| --- | --- | --- | --- |
| **本质属性** | **客观事后/实时派生记录（Derived Ground Truth）** | **主观当前意图与计划板（Declared Plan & Focus）** | **共享科学结论账本与方法规范（Shared Knowledge & Conventions）** |
| **谁来写入** | **无人手动写入**——由服务端从会话、内核、终端、文件快照与笔记自动计算生成 | 由当前执行任务的 Agent 通过 `task.map.declare` 主动声明，人类可固定或回退展示形态 | 人与各会话 Agent 共同在共享缓冲区或经验记录中编写与修订 |
| **外部原生会话覆盖度** | **100% 覆盖**（终端里的 Claude Code / Codex、Harness、人类自己的 Notebook 操作全部自动入图） | 仅当 Agent 显式调用了声明接口时才有内容；外部未调用时为空或停留在旧状态 | 笔记由按约定的会话维护；项目级 `.claude/skills/` 由 Claude Code 自动加载或其他 Agent 通过工具读取 |
| **核心擅长回答的问题** | “过去所有会话到底干了什么？哪个结果文件是由哪步算出来的？结论写完后底层文件有没有被改过（`later`）？哪一步报错或结果未知？” | “当前正在干活的这个 Agent 把大任务拆成了哪几块？现在算到第几个基因了？下一步打算干什么？” | “研究问题是什么？得出了什么生物学/统计结论？为什么选方法 A 而不是方法 B？这个项目有哪些复现陷阱要避开？” |

简言之：**`project-notes.md` 写结论与选择，`task.map` 报当前计划与进度，而 `graph.read` 则是把所有人的真实行动、文件版本与笔记结论串联并做交叉核验的“客观审计与导航底座”**。

---

## 4. 面向 Agent 的标准回读工作流与操作指引（Skill）设计

光把 `graph.read` 放进工具列表里还不够。过往在多个外部 Agent 客户端上的实测反复证明：**如果没有在入口操作指引（Skill）中给出明确的调用时机与顺序，Agent 接手项目时的本能反应往往是用 `ls`、`find`、`grep`、`cat` 连跑十几轮去盲目拼凑上下文，耗时动辄十余分钟且极易漏看历史版本差异**。

### 4.1 Agent 在四种典型场景下的标准调用路径

```mermaid
sequenceDiagram
  participant P as 用户 / 任务触发
  participant A as 新进入或接手的 Agent
  participant G as graph.read（服务端同源图谱）
  participant O as 精确资源工具（data.page / figure.read / document.read / kernel.read）

  P->>A: 跨会话接手 / 追问某个结果差异 / 修复中断或报错的分析
  A->>G: 1. graph.read({}) —— 获取 overview（工作线、flows、claims、staleFiles、failedSteps）
  G-->>A: 返回全局工作线骨架 + 过期结论提示 + 失败计数（仅数 KiB）
  alt 场景 A：核查结论依据或结果为何变化
    A->>G: 2a. graph.read({ claimId / path }) —— 获取 support 反向溯源链与版本对照
    G-->>A: 返回 makers 步骤链、boundAtClaim vs latestCaptured 版本引用、openInputs
  else 场景 B：排查失败、中断或未知状态运行
    A->>G: 2b. graph.read({ nodeId: "l:..." }) -> nodeId: "s:..." 下钻到失败/运行中步骤
    G-->>A: 返回具体命令/单元代码、退出码、尾部错误输出与当时捕获的文件快照
  end
  A->>O: 3. 按精确 { id, version } 或路径读取目标表格页、图形标记或代码缓冲区
  O-->>A: 返回精确数据与当前状态
  A->>P: 4. 基于确凿版本与原因执行最小必要续接，并同步更新结果与项目笔记
```

### 4.2 建议挂载的操作指引（Operation Skill）核心规则文本

在应用层的全局工作区指引及 `graph.read` 绑定的专属操作指引中，应当用最简练、可执行的祈使句向 Agent 传达以下五条准则：

1. **接手先看图，忌盲扫全盘**：当你进入一个已有工作记录的项目、跨会话续接任务、或被问及“之前做了什么 / 为什么结果变了 / 哪里出错了”时，**第一步先调用 `graph.read`（不传参获取 `overview`）**，不要先遍历全目录读取所有脚本和日志。
2. **用 `staleFiles` 和 `ground` 检查结论新鲜度**：在引用 `project-notes.md` 中的既有结论前，检查 `overview` 中该 `claim` 的 `ground` 与 `staleFiles`。若 `ground` 为 `named` 或 `none`，说明缺少生成步骤记录；若 `staleFiles` 非空（`later` 为 `"kept"` 或 `"written"`），说明底层文件在结论写下后已被改动，必须先调 `graph.read({ claimId })` 核实新旧版本差异，不得直接沿用过期数字。
3. **按需逐层下钻，不拉无关历史**：需要查看某条工作线的具体过程时，沿 `line` → `talk` → `ask` → `activity` → `step` 只展开目标分支；查具体报错只点开 `failed > 0` 的分支直至 `step` 读取尾部报错信息。
4. **严格区分证据基底（`basis`）与未知状态（`unknown`）**：将 `observed`（运行期间磁盘文件发生变化）表述为时间关联观察而非绝对因果证明；遇到状态为 `unknown` 或缺失确认的托管/原生步骤时，先观察现有记录与磁盘产物，**绝不因为结果未知就盲目用新身份重跑重型计算**。
5. **读完精确版本再动手**：从 `graph.read` 拿到目标文件的精确资源引用 `{ id, version }` 后，配合 `data.page`、`data.compare`、`figure.read` 或 `document.read` 检查具体内容；完成新的分析修改后，及时把更新后的结果链接与选择理由写回 `project-notes.md`，使图谱的语义层与行为层保持闭环同步。

---

## 小结

通过**过滤共享辅助文件防止工作线传递坍缩**、**显式化会话层 `Talk`**、**补齐内核运行时读取与脚本静态输入打通溯源链**，再辅以清晰的**首跳 `overview` → 定向 `support`/`node` 操作指引**，分层工作图谱才能真正从“给人看的可视化事后回顾”升级为“Agent 接手复杂科研项目时的第一导航仪”。

最后一卷（[04 · 分阶段实施路线与受控实证评估方案](04-staged-implementation-and-evaluation.md)）将给出稳健的三阶段落地步骤，以及如何用严格的受控消融实验证明这套设计在跨会话交接与恢复中的真实增益。
