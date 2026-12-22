# 升级步骤

[返回总览](README.md)

第 0 到第 5 步按顺序进行，第 6 步随时可以做。表里的每一批都可以单独提交、单独回退。文件名和函数名以 Rho `2f74f7ac`、Rho-plugins `35a1c15` 为准。

从第 2 步开始，新操作不再加进 `src/server.ts`。

## 第 0 步：固定测量

先让 CI 能重现这次测到的数字，后面每一步才能判断做到了没有。另外提前做两件事：换用 Node 自带的 SQLite，以及让 Rho 认得出新格式的项目。

| 批次 | 改动 |
| --- | --- |
| 0.1 测量脚本 | 把测量脚本整理进 `scripts/ci/`，覆盖网页请求、长会话输出、Notebook 写盘和图谱冷启动。请求次数、传输字节、写盘字节和 fsync 次数各设上限。耗时只记录，因为它随机器变化。 |
| 0.2 授权列表 | 用测试固定三份完整的授权列表：默认 Agent 112 项、本人 146 项、配对标签页 69 项。列表一变，测试就列出差异。 |
| 0.3 首屏体积 | 首屏体积检查从入口文件扩大到全部首屏 JS，现在是 706 KB（gzip 233 KB）。检查写在 `scripts/ci/check-pack.mjs` 和 `scripts/ci/check-pack-preflight.mjs`。 |
| 0.4 验证账本 | `test/verification-ledger.json` 改由 CI 按提交生成。`test/verification-ledger.test.mjs` 会核对 [Status](../../STATUS.md) 引用的数字，要一起改。 |
| 0.5 认出新格式 | 遇到比当前 Rho 更新的项目格式时，说明需要升级，不改任何文件。 |
| 0.6 换 SQLite | 用 `node:sqlite` 换掉 `better-sqlite3`，并提高 Node 最低版本。 |

### 0.5 认出新格式的项目

第 4 步会把 `.rho/rho` 从文件夹换成一个普通文件，下文叫它占位文件。里面写着格式编号、需要的最低 Rho 版本和一句说明。这一批先教会 Rho 认这个文件，有两类入口要改：

- **服务**：在 `src/state.ts` 的 `acquireProject()` 里，拿锁之前就检查。这个函数随后会写 `README.md`、`.ignore` 和 `.rgignore`，检查要赶在它们前面。
- **不经过服务、直接读项目文件的命令**：`rho graph digest`、`rho graph read`、会话开始时的 hook（`--hook-json`）和结束检查，都在 `src/graph/cli.ts`。hook 仍正常退出，但要告诉 Agent：这个项目有记录，当前版本读不了。

第二类不改会误导 Agent。我用已发布的 0.5.32 试过，这几条命令遇到占位文件时正常退出，却悄悄少报记录：原来有 7 步，放了占位文件后剩 3 步，Notebook 索引也移走后是 0 步。hook 随后告诉 Agent “No prior work lines or open notes yet”。

已发布的版本改不了，所以这一批要比第 4 步早至少一个正式版本发布。

### 0.6 换用 `node:sqlite`

- **先改图谱的版本规则。** 现在 SQLite 低于 3.54.0 时，图谱会整个报错。改成只停用全文检索，搜索退回已有的 `LIKE` 查询，并在 `rho doctor` 里说明。不先改这一条，Node 22.22.3–22.23.4、24.15.0–24.22.2 和 26.12.0 之前的 26 都会读不出图谱。
- **两处使用者。** 一处是图谱缓存 `src/graph/sqlite-store.ts`，另一处是 `Rho-plugins/plugins/agent/src/native-sessions.ts`，它读取其他 Agent 的会话库。
- **接口差别。** 要打开 `setAllowUnknownNamedParameters(true)`，并把错误码 5、6、11、26 对应到代码现在判断的 `SQLITE_BUSY`、`SQLITE_LOCKED`、`SQLITE_CORRUPT` 和 `SQLITE_NOTADB`。
- **Node 22 的警告。** 加载时会输出一条实验性警告，只屏蔽这一条，不影响其他警告。
- **检查实际的 SQLite 版本。** Homebrew 和 conda-forge 的 Node 用系统里的 SQLite，所以不能只看 Node 版本。这一批只影响可以重建的缓存，版本低于要求时提醒即可。从第 4 步起，版本不够就不打开项目，要求见[存储设计](03-storage.md#打开和损坏)。
- **写着 Node 版本的地方。** 包括两个仓库的 `package.json`、CI 工作流、`adapters/` 下的两个适配器、`README.md`、`SETUP.md`、`docs/`、`site/` 和 `skills/rho/`。用 `git grep '22\.22'` 可以列全。

把 `better-sqlite3` 换成兼容层后，5 个图谱测试文件共 28 项，在 Node 22.24.0、24.22.1 和 26.15.1 上全部通过。

### 完成条件

- 连续运行三次，CI 的检查都通过。故意增加一处重复请求，对应的检查会失败。
- 打开标成新格式的项目时，服务和上面的命令都给出清楚的提示，项目文件逐字节不变。
- 图谱和 `native-sessions.ts` 的测试，在 Node 22.22.3、24.15.0 和 26 上全部通过。

**风险**：正常使用时行为不变。Node 版本太低的人要先升级 Node。

**回退**：直接回退代码。

## 第 1 步：变更通知

网页收到事件后只更新对应的部分，不再重新取整份快照。事件已经写明类型和对象，所以主要的改动在网页和快照接口。

| 批次 | 改动 |
| --- | --- |
| 1.1 补齐事件 | 让每种改动都有自己的事件。必须最先做，否则后面几批会让网页显示旧内容。 |
| 1.2 快照分部分取 | `observation.snapshot` 增加可选参数，只返回指定的部分。操作目录单独取，按内容摘要缓存。 |
| 1.3 网页按类型更新 | 替换 22 个文件里的 37 处 `snapshot.cursor` 引用。 |
| 1.4 会话只发新增文字 | 输出回答时，网页不再重读最近 50 个回合。 |

### 1.1 补齐事件

- Agent 用 `document.open` 打开本地文件时，发出 `document.changed`。
- `data.compare` 发出 `resource.changed`。
- Agent 用 `figure.select` 标记图时，`figure.changed` 也发给本人打开的网页。
- `operation.observed` 补进协议的事件清单。加一个测试：代码发出的每种事件都必须在清单里。
- `action.export` 和 `extension.call` 还没有测过，先测，再决定要不要补。

### 1.2 快照分部分取

不传新参数时，返回值和现在完全一样，旧客户端不受影响。

每次返回都带上操作目录的摘要，网页发现摘要变了，才重新取目录。收到 `capability.changed` 时也要核对一次。计算摘要时要排除 `nativeAvailability.checkedAt`，否则每次都不同。

其余部分按事件更新：

| 快照的部分 | 对应的事件 |
| --- | --- |
| `documents` | `document.changed` |
| `resources` | `resource.changed` |
| `operations` | `operation.*` |
| `annotations` | `annotation.changed` |
| `compositions`、`presentation` | `composition.changed`、`view.closed`、`task.routing.changed` |
| `previews` | `preview.changed` |
| `selection`、`interactions` | `selection.changed`、`interaction.selection.changed` |
| `taskMap` | `task.map.changed` |
| `bindings`、`feedback` | `binding.changed`、`binding.native.changed`、`task.routing.changed`、`feedback.changed` |
| `contexts` | `context.changed` |
| `conversations` | `conversation.changed` |
| `activity`、`agents` | `activity.changed`，每秒最多一次，最后一次更新不能丢 |
| `project` | `project.sources.changed` |
| 全部 | `workspace.restored`、`gap` |

这张表是按代码里发出事件的位置整理的，实现时要逐项测试。

### 1.3 网页按类型更新

网页还会单独读取一些内容。只有 Rho 会改的，在收到对应的事件时更新：

| 网页读取的内容 | 对应的事件 |
| --- | --- |
| `kernel.read`、`kernel.events`、`kernel.places`、Notebook 变量 | `kernel.changed` |
| `console.events`、`console.terminal.commands` | `console.changed` |
| `project.runs` | `operation.*` |
| `task.map.read` | `task.map.changed` |
| `notes.branches` | `notes.changed`、`document.changed` |
| `figure.read` | `figure.changed`、`kernel.changed` |
| 批注里的代码改动和表格对比 | `annotation.changed`、`document.changed`、`resource.changed` |
| `conversation.read` | `conversation.changed` |

另一些内容会被 Rho 之外的程序直接改动，例如 Agent 用自己的工具写文件、记录会话。这类改动没有可靠的事件，现在是靠其他事件顺带刷新的，所以要保留低频重读：

| 网页读取的内容 | 什么时候更新 |
| --- | --- |
| `project.graph.read` | 收到会话、Notebook、Console、文档、笔记、资源和项目文件的事件时更新。收到其他事件时，最多每 5 秒重读一次。请求带上已有的 `revision`，没有变化时服务只回答“没变”。 |
| `project.entries` | 收到任何事件都重读，最多每 5 秒一次，和现在一样。 |
| `skills.list` | 收到 `skills.changed` 时更新。收到其他事件时，最多每 5 秒重读一次。 |
| `project.work.read` | `web/work-progress.tsx` 沿用现有的 1.5 秒轮询。`web/outside-agents.tsx` 没有轮询，收到任何事件时重读，最多每 5 秒一次。 |
| 快照的 `host`，即 Core 的状态 | 收到 `operation.*` 时更新。收到其他事件时，最多每 5 秒重读一次。 |

`src/observation.ts` 只负责接收事件，每个读取处写明自己依赖哪些类型。断线重连或收到 `gap` 时，仍然取完整快照。

### 1.4 会话只发新增文字

- 新增 `conversation.delta` 事件，带上会话、回合、起始位置和新增文字。它只发给声明支持的网页，不写进事件记录，也不推进事件序号。
- 起始位置和网页已有的长度对不上时，只重读这一个回合。
- `conversation.read` 增加一个可选参数，只读一个回合。

### 完成条件

- 60 次 Agent 读取，网页请求不超过 50 次、接收不超过 2 MB，条件同[测量方法](01-findings.md#怎么重做这些测量)。现在是 565 次、50.4 MB。原型测到 33 次、1.3 MB，但它没有处理 Rho 之外的改动，补上低频重读后预计多 6 到 10 次。
- 在 2.4 MB 的旧会话里输出 1.8 KB 的回答，网页接收不超过 1 MB。现在是 141 MB 以上。
- 每种事件有一个浏览器测试：由另一个参与者改动，页面对应的部分更新，其他部分不重新请求。断线重连和 `gap` 也各有一个。
- 每个浏览器测试结束时取一次完整快照，和页面显示的状态比较，不一致就失败。这样能发现没有想到的依赖。

**风险**：漏掉一种依赖，页面就会一直显示旧内容，而且不报错。最后两条完成条件就是为它设的。

**回退**：直接回退代码。完整快照的接口一直保留。

## 第 2 步：操作定义

每个操作只在一个地方写明谁能用、怎样排队、发出什么事件。请求分发、Agent 授权、网页授权和排队规则都由这份定义生成。

现有的 `OperationDeclaration`（`Rho-plugins/packages/contracts/src/common.ts`）已经写明输入输出格式、所需能力和影响类型，再加四个字段：

| 新字段 | 内容 |
| --- | --- |
| 谁能用 | 分别写明 Agent、本人、配对标签页和操作者。Agent 分三种：默认可用、操作者明确授权才可用、不可用 |
| 排队 | 进项目队列，还是由所属模块自己排队 |
| 事件 | 成功后会发出哪些事件 |
| 活动记录 | Agent 调用时是否记入活动 |

没有写明的操作不给 Agent 使用，也无法通过构建。

操作按领域逐组移到 `src/operations/<领域>.ts` 或所属的插件。没有迁移的继续走 `server.ts` 的 `dispatch()`。

| 批次 | 操作组 |
| --- | --- |
| 2.1 | 新字段、生成器和对照测试。生成的列表必须和 0.2 固定的三份逐项相同 |
| 2.2 | data、media、object、graph、skill、protocol |
| 2.3 | annotation、context、figure、skills、notes、task map、interaction、selection |
| 2.4 | document、resource、composition、view、workspace、feedback、binding |
| 2.5 | kernel、console |
| 2.6 | action、requirements、artifact、evidence |
| 2.7 | project、session、conversation、agent、capability、extension、observation |
| 2.8 | 删除 `dispatch()` 里的判断链，以及[散落的名单](01-findings.md#4-一个操作的规则散在多处) |

迁移时要处理这些不一致。原则是先照现状写进定义，再单独提交改正：

- **43 个操作没有影响类型。** 迁移到哪一组，就补上哪一组。
- **5 个操作的影响类型和排队方式矛盾。** `console.terminal.commands`、`console.terminal.output` 声明为读取，却按写入排队。`feedback.read`、`kernel.place.check`、`kernel.session.resources` 正好相反。
- **7 个操作可以授权给 Agent，但总会被拒绝。** 改成“不可用”：`annotation.decide`、`task.map.respond`、`view.observe`、`view.observations.read`、`feedback.submit`、`evidence.preview`、`evidence.export`。`test/task-map.test.mjs` 现在先授权 `task.map.respond` 再检查它被拒绝，要跟着改。
- **2 个操作是有意只在明确授权后开放。** 照样写进定义：`notes.merge`、`binding.activity.append`。
- **5 个操作没有写明意图。** 见总览里[还没定的事](README.md#还没定的事)。

### 完成条件

- 三份授权列表和迁移前逐项相同。操作者能授权的范围只少了那 7 个本来就会被拒绝的操作。
- `dispatch()` 里的判断链和散落的名单全部删除。
- 故意新增一个不写定义的操作，构建失败。

**风险**：授权出错。升级时 `reconcileAgentGrants()` 会把新的默认操作加进已有的授权，所以还要用旧版本留下的授权文件测一遍。

**回退**：按组回退代码。

## 第 3 步：项目运行时

每个打开的项目只保留一个常驻对象。重计算移到单独的线程，不再占住主线程和项目队列。

| 批次 | 改动 |
| --- | --- |
| 3.1 常驻对象 | 在 `acquireProject()` 里建立，不再每个请求重建一遍。 |
| 3.2 图谱 | 图谱计算移到计算线程，沿用命令行直接读项目文件的代码。还在内存里的会话状态，用一条小消息传过去。 |
| 3.3 表格 | 表格解析移到计算线程。解析好的表格留在线程里，只返回需要的一页，因为把整张表传回来同样会让主线程停顿。 |
| 3.4 线程上限 | 计算线程的数量设上限，可以配置。线程都在忙时排队，队列也满了就明确拒绝。 |

常驻对象持有插件实例、`Requests`、`Workspace`、`Interactions`、`TaskRouting`、`Capabilities`、`Discovery`、`TaskMap` 和 `Presentation`。执行 `capability.configure`、扩展有变化或 `workspace.restore` 之后，重建这个对象。

图谱和表格返回前要核对输入文件的摘要，计算期间有变化就重算。

这一步有意不做两件事：

- **项目对象不缓存状态。** 现在的正确性依赖每次从磁盘重读。第 4 步有了统一的版本检查之后再加缓存。
- **其他读取仍然排队。** 现在的队列还防止读到只写了一半的几个文件。第 4 步之后，读取看到的是数据库的一致状态，那时再放开。

### 完成条件

- 图谱冷启动期间，同项目和其他项目的 `document.read` 都在 50 ms 内返回。现在最长要等 1.7–2.2 秒和 73–405 ms。
- 第一次打开 5.2 MB 的 CSV，主线程停顿不超过 50 ms。现在是 212–282 ms。
- 工作区恢复和写入顺序的现有测试全部通过。

**风险**：常驻对象可能留着过时的配置。每一种需要重建的情况都要有测试。

**回退**：直接回退代码。

## 第 4 步：统一存储

记录从各自的 JSON 文件移进每个项目的数据库。设计、记录清单、迁移办法和代价见[存储设计](03-storage.md)。

| 批次 | 改动 | 旧版 Rho 还能打开项目吗 |
| --- | --- | --- |
| 4.1 存储模块 | 写入线程、只读连接、上限和故障测试，先不接任何记录。同时加上网络盘的识别，先只提醒。 | 能 |
| 4.2 活动和事件 | 移入这两种记录。网络盘上的项目从这一批起拒绝打开。 | 能 |
| 4.3 Notebook 索引 | 移入索引，放置占位文件。同时交付项目迁移、回滚和导出回旧格式的命令，并把存储接口公开到 `plugin-contracts`。 | 不能，会报错 |
| 4.4 会话 | 移入会话记录。 | 不能 |
| 4.5 其余记录 | 移入请求回执，以及剩下的全部记录。 | 不能 |
| 4.6 缓存和清理 | 项目对象开始缓存状态，其余读取移出项目队列，删除各模块自己的多文件提交代码。 | 不能 |

### 完成条件

- 连续运行 490 个小单元格，每个的写盘量基本不变。现在从 81 KB 涨到 1,354 KB。
- 旧会话是 199 KB 还是 2.4 MB，输出同样的回答写盘量基本相同。现在是 9 MB 和约 105 MB。
- Agent 的 `document.read` 不再等待 fsync。现在每次 4 次。
- 在每个写入点强制结束进程，重启后都是写入前或写入后的状态。
- 两份修复记录里的 14 个问题全部重跑通过：[ARCHITECTURE-CLOSEOUT](../../records/ARCHITECTURE-CLOSEOUT.md) 里 8 个，[RECOVERY-AND-EVIDENCE](../../records/RECOVERY-AND-EVIDENCE.md) 里 6 个。
- `scripts/ci/upgrade-replay.mjs` 和 `scripts/ci/upgrade-evidence.mjs` 通过。升级后的项目导出回旧格式，能用已发布的 0.5.32 打开，读到的内容一致。

**风险**：只有这一步会改磁盘格式。

**回退**：每个阶段都保留原文件。没有新记录时直接恢复原文件，有新记录时先导出。

## 第 5 步：拆剩下的大文件

前四步会移走 `server.ts` 的分发、`main.tsx` 的数据读取，以及各处的存储代码。剩下的按各自管理的状态拆分，一次只移动一类状态，行为不变，也不改测试的断言。

| 文件 | 现在的行数 | 初步的拆分方向 |
| --- | ---: | --- |
| `Rho-plugins/plugins/kernel/src/index.ts` | 3,391 | 会话的启动和重连、运行队列、输出、远程位置 |
| `src/conversations.ts` | 1,782 | 会话记录、发送和续接、Agent 设置 |
| `web/main.tsx` | 1,920 | 窗口布局、页面切换 |
| `web/graph.tsx` | 1,696 | 画布、详情面板、筛选和搜索 |
| `src/graph/hot-graph.ts` | 1,627 | 收集记录、分组和汇总 |

具体怎么拆，等前四步做完，看剩下的代码再定。这里不设行数目标。

### 完成条件

- 新增一个操作，只需要改它的模块和定义。现在改动 `src/protocol.ts` 的提交里，85% 也改了 `src/server.ts`。
- 现有测试全部通过。

**风险**：移动代码时漏掉一处状态。一次只移动一类，就是为了容易发现。

**回退**：直接回退代码。

## 第 6 步：按平台拆 Core

Core 按平台拆成单独的 npm 包，主包用 `optionalDependencies` 声明，安装时只下载当前平台的那一个。同时去掉安装包里重复的插件压缩包。

- 需要改 `scripts/ci/pack-local.mjs`、`scripts/ci/ci-install-check.mjs` 和 `.github/workflows/release.yml`。
- 包的所有者要先在 npm 上建立四个平台的包名，并配置 Trusted Publishing。
- 还需要离线安装的话，可以另外提供一个包含全部平台的压缩包。

### 完成条件

每人下载约 18 MB。现在是 33.5 MB，第 0 步换掉 `better-sqlite3` 后约 25 MB。

**风险**：发布从一个包变成五个，任何一个没发成功，对应平台就装不上。要先发布平台包并确认能下载，再发布主包。

**回退**：下一个版本恢复成单个包。
