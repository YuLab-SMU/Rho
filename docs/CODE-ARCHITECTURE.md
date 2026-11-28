# Rho 代码架构

本篇只根据源码描述运行时边界、状态位置、请求路径和执行生命周期。

## 三个仓库的运行边界

| 仓库 | 代码边界 | Rho 通过什么连接 |
| --- | --- | --- |
| `Rho` | 服务、CLI、浏览器 shell、组合布局、访问控制、协议拼装、扩展管理 | `@rho-workspace/rho` 的 API、`CoreBridge`、插件包 |
| `Rho-plugins` | 文档、文件、表格、图、Kernel、Console、Agent、Skills 等功能 owner | `PluginDescriptor`、owner operation、component、Skill |
| `Rho-core` | 托管进程、持久运行记录、输出保留、恢复观察和 Host IPC | `rho-core` CLI 与项目 `.rho` Host socket 或 Windows named pipe |

Rho 的 `src/plugins.ts` 只加载 `entries` 中列出的内置包。独立扩展由 `src/extensions.ts` 单独管理，运行时通过子进程 IPC 调用。

## 服务启动路径

```text
rho open FOLDER
  └─ openCli()                     src/open-cli.ts
       ├─ 找到或启动 Rho 服务
       ├─ project.open              登记项目
       └─ 打开 http://127.0.0.1:PORT/#project=<id>

RhoService.start()
  ├─ Plugins.load()                 加载选定的内置 owner
  ├─ installedWebEntries()          检查浏览器 build 的 owner/UI 身份
  ├─ State.init()                   service lock、projects.json、principals.json
  ├─ Extensions.init()              独立包、版本目录、调用 receipts
  ├─ 建立 operator 与 browser:local principal
  ├─ 监听 127.0.0.1
  └─ 写 state/connection.json
```

`src/server.ts` 的 `start()` 会按已选版本验证每个内置 package 的 `id`、package 名和版本。项目被打开时，`State.openRoot()` 以规范化路径的 digest 生成稳定项目 id。

## 一次 HTTP 操作的路径

```text
POST /api/v2/<method>
  1. handle() 检查 Host、Origin、Content-Type 和 body 大小
  2. authenticate() 根据 token 或本机同源浏览器找到 principal
  3. readOperation() 按 protocol.ts 的 schema 解析，不替 caller 改写 body
  4. 以 projectId 为键进入 serial()，保证该项目的写操作排队
  5. dispatch() 检查方法仍在 principal 的授权集合中
  6. 分派到 State、Workspace、Extensions、CoreBridge 或 owner plugin
  7. recordActivity() 记录 Agent 的操作摘要
  8. emit() 写入事件游标并通知 SSE 观察者
  9. 返回 { apiVersion: "2.0", ok, value | error }
```

长时间运行的 `kernel.*`、`console.terminal.*` 和 `extension.call` 会先进入 dispatch，再记录活动。其他带 `projectId` 的操作在项目队列中串行化。错误保留 `kind`、message、details 和 continuation，调用方可以据此读取原始状态。

## 认证和范围

`src/state.ts` 的 `Principal` 至少包含 `id`、`tokenHash`、`methods`，项目 Agent principal 还会包含 `projectId`、profile、external session 和可选的 plugin filter。

- 本机同源浏览器使用 `browser:local`，没有 token 也能访问本机页面。
- 配对浏览器使用 `BrowserAccess` 生成的短期 token，只能看到选定项目。
- Agent 使用 connection file 中的 bearer token。HTTP 层和 `Capabilities.authorized()` 都会检查方法。
- `confined()` 在 `@rho-workspace/plugin-contracts` 中拒绝绝对路径、父目录遍历和符号链接边界。
- 项目范围和方法范围在 `session.grant` 创建时确定。`dispatch()` 不会因为请求内容或模型输出扩大授权。

## 每个项目的对象图

```text
RhoService
  ├─ State                     项目、principal、项目登记
  ├─ Plugins                   全局内置包选择
  │   └─ ProjectPlugins         当前项目的 owner 实例
  │       ├─ Documents / Files / Tables / Charts / Media / Objects
  │       ├─ Annotations / Agent
  │       └─ owner descriptor 与 capability catalog
  ├─ Workspace                  composition 与 workspace archive
  ├─ Interactions               selection channel
  ├─ TaskRouting / TaskMap      任务和展示角色
  ├─ ConsoleRunner / TerminalHost
  ├─ KernelHost                 项目生命周期内的 R/Python session
  ├─ Figures                    读取 Kernel 记录的图和 mark
  ├─ SkillsHost                 .claude/skills 与 changes journal
  ├─ Conversations              Rho 启动的 Agent 对话
  ├─ Extensions                 独立插件版本和 receipts
  └─ CoreBridge                 可选的 rho-core Host
```

`RhoService` 以项目 id 缓存 Console、Terminal、Kernel、Figures 和 Skills host。读取 `observation.snapshot` 只读取这些已有状态，不会因为读取而启动 Host、R session 或恢复操作。

## 状态放在哪里

| 状态 | 代码位置 | 作用 |
| --- | --- | --- |
| service lock、项目和 principals | `State` 的 service state directory | 单服务写锁、项目清单、访问主体 |
| owner 状态 | 项目 `.rho/plugins/*` | 文档 buffer、资源 metadata、表格和 owner receipt |
| Rho 项目状态 | 项目 `.rho/rho/*` | capabilities、events、bindings、contexts、compositions、selection、workspace archive |
| Kernel 和 Console 状态 | `KernelHost`、`ConsoleRunner` 对应的 owner 状态 | cells、sessions、commands、输出和事件 |
| 独立扩展 | service state 的 `extensions/versions`、`receipts`、`installed.json` | 安装版本、digest、调用结果和市场索引 |
| Core managed run | 项目 `.rho` 下的 Core state | 原始请求、执行事实、输出块和 Host 恢复记录 |

## Core 的位置

`src/bridge.ts` 的 `CoreBridge` 是 Rho 到 `rho-core` 的 CLI 边界。

1. 普通读取先调用 `capability`，不会启动 Host。
2. 只有明确需要 managed operation 时才调用 `ensureOwnedHost()`。
3. Host 使用项目 `.rho` 状态目录，Unix 使用 `.rho/host.sock`，Windows 使用按路径派生的 named pipe。
4. Core 接受 `caller + requestId` 作为原始身份，并把请求写入持久 store。
5. 后续 `lookup`、`observe`、`output`、`cancel` 读取或改变原始记录，不会用新身份重派同一工作。

`Rho-core/src/lib.rs` 将 dispatch、execution、cancellation、output、group release 和 retention 分成独立事实。`Gone`、`Detached`、`Unknown` 都保留未知性，不能被客户端当成成功或失败的替代品。

## 组合布局的生命周期

`src/composition.ts` 保存 `rho.composition/1` 的节点树、历史和 receipts。`src/workspace.ts` 在写入前验证

- view 的 component、version、props schema 和 resource binding
- document 的 live buffer 或具体版本
- resource 的 `{ id, version }` 和表格选择
- runtime extension 的 `pluginId + expectedDigest + entryId`
- protected view 与当前 task route 的关系

写入需要 `expectedVersion` 和 `changeId`。`composition.apply`、`composition.undo`、`composition.delete` 和 `view.close` 都会生成新的版本。浏览器收到 `composition.changed` 后重新读取 owner snapshot。
