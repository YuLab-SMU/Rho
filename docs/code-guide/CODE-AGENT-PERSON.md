# Agent 与人的使用路径

本篇把浏览器中的人、Rho 启动的 Agent、从外部窗口连接的 Agent 放在同一条代码路径上说明。

## 人打开项目

```text
rho open FOLDER
  ├─ 启动或找到目标 state directory 的 Rho
  ├─ project.open { path: FOLDER }
  └─ 打开服务 URL 的 #project=<projectId>

浏览器
  ├─ BrowserClient.call('observation.snapshot', { projectId })
  ├─ 读取 catalog、documents、resources、compositions、agents、conversations
  └─ BrowserClient.observe() 连接 /api/v2/events 并在游标变化后重新 snapshot
```

同机同源浏览器由 `browser:local` principal 授权。浏览器客户端在 `src/browser.ts` 中使用 `credentials: omit`，窄化链接才携带 token。项目文件列表和打开文件走 `project.entries`、`project.openFile`，真正的编辑走 `document.*`。

## 人在页面里做什么

| 人的动作 | 浏览器调用 | 代码 owner |
| --- | --- | --- |
| 看项目文件并打开文本 | `project.entries`、`project.openFile`、`document.read` | Rho + documents |
| 编辑、撤销、保存 | `document.edit`、`document.undoOwn`、`document.save` | documents |
| 跑 R/Python Notebook | `kernel.run`、`kernel.read`、`kernel.inspect` | kernel |
| 看图、表格、对象 | `figure.read`、`data.page`、`object.read`、`media.describe` | figures、tables、r、media |
| 跑 shell 命令 | `console.run`、`console.output`、`console.stop` | console |
| 打开交互终端 | `console.terminal.*` | console |
| 调整 Studio | `composition.read/apply/undo`、`view.close` | Workspace |
| 看 Agent 工作 | `conversation.read`、`agent.sessions.read`、`project.work.read` | Rho + agent |
| 提问、继续或停止 Agent | `conversation.start/send/stop` | Conversations + agent |
| 读取或修改项目 Skill | `skills.list/read/change/undo` | skills |
| 安装独立扩展 | `extension.list/describe/content/install/manage` | Extensions |

浏览器能看到的内容来自 `observation.snapshot` 和 owner API。事件流只负责通知“重新读取”，不会把完整 owner 状态塞进事件。

## Rho 启动的 Agent

`src/conversations.ts` 为每个 conversation 创建一个 Agent grant，向选定的 Claude ACP、Codex ACP、CLI 或通用 ACP 后端传入项目工作目录和 Rho MCP server。对话的输入和 Agent 的可见文本由 Rho 保存，模型隐藏推理不进入 conversation record。

人可以通过 `conversation.settings.*` 选择已发现的 Agent backend 和它提供的配置。`conversation.start`、`conversation.send`、`conversation.stop`、`conversation.permission` 和 `conversation.decide` 都只能由本机浏览器 principal 调用。

每个 Agent turn 的工作会被压缩成可观察的 text、tool、error step，文件变化会由 Agent plugin 和 Rho 的文件观察路径汇总。Rho 的 Agent panel 展示这些记录，不把一个外部 session 复制成新的原始 session。

## 外部 Agent 连接 Rho

外部 Agent 可以从当前 shell 使用两种入口。

### 直接调用

```sh
rho tool index --as NAME --project FOLDER
rho tool resolve '{"catalogRef":"...","selected":["kernel.run"]}' --as NAME
rho tool call - --as NAME < request.json
rho tool read '{"resultRef":"..."}' --as NAME
```

`src/open-cli.ts` 的 `tool` 入口会为本次调用启动同一个 MCP server，保持与正常 MCP session 相同的授权、contract、结果分页和 session identity。

### 连接到 Agent 客户端

```sh
rho connect FOLDER --as NAME
```

`rho connect` 先找到已经登记 FOLDER 的 Rho，再调用 `session.grant`。返回值包含项目 id、connection file、stdio MCP command 和客户端适配配置。Agent 执行返回的命令后，`rho --mcp CONNECTION_FILE` 由 `Rho-plugins/plugins/agent/src/mcp.ts` 提供四个工具

| MCP 工具 | 作用 |
| --- | --- |
| `rho_index` | 分页发现当前 grant 可用的 operation，不加载完整 schema |
| `rho_resolve` | 读取选定 operation 的完整 contract、Skill 和 contract reference |
| `rho_call` | 调用一个已经 resolve 的 operation，大结果返回 immutable result reference |
| `rho_read` | 读取结果页或 JSON pointer，不重新调用原 operation |

Agent 的正常顺序是 `rho_index → rho_resolve → rho_call → rho_read`。`LayeredMcp` 会把已经读过的 immutable contract 放在连接旁边的 bounded cache 中。`rho_call` 如果收不到结果，会要求 Agent 观察原始身份，不应通过新 changeId 重跑写操作。

## grant 的两种 profile

`RhoService.agentConnection()` 生成两类可选方法集合。

| profile | 用途 | 代码提供的范围 |
| --- | --- | --- |
| `layered-business` | 让外部 Agent 读取资源、编辑文档、跑 Notebook 和提交业务操作 | 当前项目 owner 提供的可用方法，加上 `capability.index/resolve` |
| `layered-presentation` | 让被指定的 presenter 读取和增强 Studio 布局 | `binding.open`、`capability.index/resolve`、`workspace.observe/enhance` 等展示方法 |

没有显式 methods 时，Rho 根据当前 capability selection 和依赖计算可用方法。`extension.install`、`extension.manage`、`extension.market.change`、项目移除、浏览器配对、对话和人的 shell 命令不进入 Agent grant。

## 共享资源的使用顺序

### Notebook 分析

1. `rho_resolve` 读取 `kernel.run` 和 `kernel.read` 的 contract 与 Skill。
2. Agent 用 `kernel.run` 把代码放进当前项目的 R 或 Python session。
3. 通过 `kernel.read` 观察 cell、输出、错误和 session 状态。
4. 需要图时读 `kernel.plot` 或 `figure.read`。需要可追踪 mark 时使用 figures owner 记录的 cell 和 plot。
5. 通过 `resource.list`、`artifact.check` 读取输出资源和完整性事实。
6. 人在浏览器中从 Notebook、Plots、Tables 或 Agent panel 打开同一个精确 resource version。

### 文档编辑

1. Agent 用 `document.open` 或 `document.read` 获取当前 buffer 和 version。
2. 用 `document.edit` 传入 `expectedVersion`。浏览器自己的写入还需要 `changeId` 和 `expectedRevision`。
3. 用 `document.save` 携带 `expectedDiskDigest`，避免覆盖磁盘上的并发写入。
4. 人可以从同一个 `rho.editor` view 继续编辑、撤销自己的变更或查看 history。

### 人向 Agent 提问

1. 人在表格、文档、图或结果上创建 annotation。
2. `context.create` 冻结精确 document version、resource version、table entities 或图区域。
3. `conversation.send` 携带 context id，Agent 用 `context.read` 拉取内容。
4. Agent 用 `annotation.reply` 回复原消息，并在消息中链接它实际读取或生成的 resource version。
5. 人用 `annotation.decide` 对 exact result versions 记录 accepted 或 needs-changes。

## 外部 session 的观察

外部 Claude Code、Codex、ACP 或 Harness session 由 Agent plugin 的 native-session、external-session 和 activity 代码读取。Rho 会显示 session、tool step、文件变化和连接位置。

观察读取不会启动或恢复一个 runtime。一个已经运行的 native session 可以继续绑定到 Rho，也可以在它结束后由 `conversation.start` 以 continuation identity 继续。缺少 acknowledgement、`unknown` 结果或连接中断都要求读取原始 operation/session，再决定下一步。

## 人与 Agent 的权限分工

| 能力 | 人 | Agent |
| --- | --- | --- |
| 选择本机文件夹、添加 source、创建 workspace | 可以 | 不在普通 Agent grant 中 |
| 读取项目文件和 owner 资源 | 可以 | 取决于 grant methods 与 capability selection |
| 编辑并保存共享 document | 可以 | 可以，遵循 version、revision 和 changeId |
| 运行 Notebook cell | 可以 | 可以，首个 `kernel.run` 可启动 session |
| 启动或结束整套 Kernel session | 可以 | 不在普通 grant 中 |
| 启动和停止人的 shell command | 可以 | 不在普通 grant 中 |
| 读 terminal、写入自己打开的 terminal | 可以 | 取决于 terminal methods，Agent 只能关闭自己打开的 terminal |
| 安装、启用、禁用、移除独立插件 | 可以 | 不在普通 grant 中 |
| 声明 Task Map | 浏览器只能 present/respond | Agent 声明 |
| 记录 review decision | 可以 | 不能用 browser-only `annotation.decide` |
