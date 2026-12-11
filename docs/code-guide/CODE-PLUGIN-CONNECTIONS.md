# Rho 插件连接与互动

本篇从 `Rho-plugins` 的 descriptor、Rho 的加载器和浏览器组合路径说明插件怎样连接起来。

## 两种插件层

| 层 | 代码位置 | 是否在 Rho 构建时 import | 能力 |
| --- | --- | --- | --- |
| 内置 owner plugin | `../Rho-plugins/plugins/*` | 是，`src/plugins.ts` 的 `entries` 选择性 import | server operation、资源状态、原生运行、编译进应用的 UI、Skills |
| 独立 extension | `src/extensions.ts` 管理的安装包 | 否，`extension-worker.ts` 通过 IPC 加载 host | 独立 operation、独立 Skill、独立 HTML view、受声明限制的 Rho delegation |

编译型 UI extension 由 `scripts/ui-plugin.mjs` 生成，属于内置 owner 的浏览器入口。它可以增加 view，不增加 server operation 或授权。

## 当前内置 owner 选择

版本和依赖都直接来自 `src/plugins.ts` 与各包的 `src/index.ts`。

| owner | 版本 | `requires` | 主要 operation 或 action | 主要 component / Skill |
| --- | --- | --- | --- | --- |
| documents | 0.4.7 | 无 | `document.open/read/edit/save/undo/revert/history` | `rho.editor@0.2.0`、`documents.workspace` |
| files | 0.5.0 | 无 | `resource.list/read/register/capture`、`artifact.check` | 资源和 artifact owner |
| r | 0.4.1 | files | `r.execute`、`action.submit/lookup`、`object.read` | `rho.object@0.2.0` |
| requirements | 0.4.0 | 无 | `requirements.check/prepare` | R 依赖检查与准备 |
| tables | 0.5.2 | files | `data.page`、`data.compare` | `rho.table@0.2.0` |
| media | 0.4.0 | files | `media.describe` | `rho.media@0.2.0` |
| charts | 0.4.0 | tables | `data.plot` | `rho.scatter@0.2.0` |
| annotations | 0.5.2 | documents | `annotation.create/read/reply/decide` | `rho.feedback@0.2.0` |
| agent | 0.4.33 | 无 | `context.*`、`binding.*`、`feedback.*` | `rho.agent-note@0.2.0`、Agent MCP |
| console | 0.3.0 | 无 | `console.*`、`console.terminal.*` | `console.workspace`、`console.events` |
| kernel | 0.5.1 | 无 | `kernel.run/read/inspect/complete/plot/interrupt`、places、servers | `rho.notebook`、`rho.sessions`、`rho.variables`、`rho.plots`、`rho.flow`、`rho.servers` |
| figures | 0.5.1 | kernel | `figure.read`、`figure.select` | `figures.read` |
| skills | 0.1.0 | 无 | `skills.list/read/change/undo` | `skills.project` |

## owner descriptor 到 API 的路径

每个内置包的 `src/index.ts` 导出一个 `plugin` descriptor。descriptor 的关键字段在 `Rho-plugins/packages/contracts/src/common.ts`。

```text
plugin descriptor
  ├─ id / package / version / entryVersion
  ├─ requires / capabilities
  ├─ operations[]       来自该包的 operations.ts
  ├─ actions[]          例如 r.execute
  ├─ components[]       id、version、bindings、propsSchema、ui
  ├─ skills[]            content、digest、requires、example、verify
  └─ 可选 timeline / agent / claudeCode

Plugins.load()
  ├─ 验证选定 id、package、version
  ├─ import 通过的包
  ├─ 删除依赖未加载 owner 的包
  └─ 生成 capability catalog、operation declarations、plugin listing

protocol.ts
  ├─ 读取 ownerContracts.selected
  ├─ 给 owner input 加 projectId
  ├─ 合并 Rho 自己的 operation
  └─ 生成 protocol 和 src/contracts/contract.generated.ts
```

`src/contracts/owners.generated.ts` 是构建时从 owner contract 生成的 snapshot。业务 schema 仍由 owner 包拥有，Rho 只增加项目范围、认证和应用级关系检查。

## owner 之间怎样互相调用

`Plugins.project()` 构造 `ProjectPlugins`。构造顺序会把底层状态传给依赖它的 owner。

```text
Files ───────> Tables ───────> Charts
  │               │
  ├──────────────> Media
  ├──────────────> Objects (r)
  └─ source paths

Documents ───> Annotations

Kernel ───────> Figures

Documents + Files + Tables + Media + Annotations + run facts ──> AgentContext
```

服务分派时仍由 Rho 检查 capability selection。一个 provider 被项目禁用后，直接方法、组合 view 的 binding 和 Agent delegation 都会读到同一个不可用状态。

## operation 的调用关系

```text
Agent 或 BrowserClient
  └─ POST /api/v2/data.page
       └─ RhoService.dispatch()
            ├─ Capabilities.assertAvailable()
            ├─ owners.need('tables').page()
            │    └─ files.bytes() 读取已登记的 resource 版本
            └─ 返回分页 rows、columns、entityKey、namespace
```

典型的分析路径是 `resource.register` 先登记一个带声明的文件，`data.page` 或 `data.plot` 读取该资源，`selection.set` 保存稳定 entity key，再由 `context.create` 把精确 resource 版本和选中实体冻结给 Agent。

## view、binding 和 composition

一个 owner component 由四部分确定

```text
component id + version
propsSchema
bindings: { name: "document" | "table" | "media" | ... }
ui entry
```

Studio 保存的 view 还会带上 `bindings` 的实际引用。

- 文档可以绑定 live buffer，也可以绑定 `{ documentId, version }`。
- 资源绑定必须是精确 `{ id, version }`，Rho 会按 owner 的 kind 验证。
- 表格 selection 只接受当前资源版本中存在的唯一 entity key。
- 组件 props 会按 descriptor 的 `propsSchema` 验证。
- `composition.apply` 写入后，`Workspace` 返回新版本和 availability，浏览器通过 `composition.changed` 重新取数。

## 编译型 UI extension

`rho-ui create` 生成 `rho-ui.json`、`src/ui.tsx`、`preview.json` 和 `rho-selection.json`。manifest 的字段在 `src/ui-extension.ts` 中验证。

```text
React View ──> UiViewProps.client.call()
                   │
                   └─ BrowserClient ──> 已存在的 owner operation
```

UI extension 必须声明已有的 `plugin`、`component`、`bindings`、`propsSchema` 和 `requiredOperations`。`vite.config.ts` 把选中的 package 编译进同一个浏览器 build。它不会声明 server host、操作实现或新的 Agent grant。

## 独立 extension 的运行链

```text
extension.describe
  └─ 读取 manifest、operation、Skill、view 和 digest

extension.call
  └─ Extensions.call()
       ├─ 校验 expectedDigest、enabled、inputSchema、changeId
       ├─ fork(extension-worker.js)
       ├─ host.run(operation, input, context)
       ├─ context.call(method, body)
       │    └─ 回到 Rho dispatch，检查 methods 与 effect
       └─ 返回 receipt

rho.extension.html@1
  └─ extension.content 取 HTML
       └─ sandbox iframe 注入 rho.call()
            └─ 父窗口转成 extension.call
```

独立插件的 host 是可信的本机代码。worker 是崩溃、超时和 IPC 边界，不是 OS sandbox。Rho 不把 service token 传给 host，host 只能通过已声明的 `context.call` 委托 Rho operation。

## digest 和版本

- 内置 owner 在应用选择中固定 package version，加载时验证 identity/version。
- 独立 extension 的整个安装树计算 SHA-256 digest，Studio view props 保存 `expectedDigest`。
- `extension.call` 每次都检查 selected digest。更新后旧 view 会得到 stale，读取新 descriptor 后再打开。
- 市场索引保存 URL、digest、revision。刷新失败保留上一次索引，安装还会检查 manifest id 和 package version。
