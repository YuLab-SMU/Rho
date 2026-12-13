# 插件开发与生成

Rho 代码中存在三条开发路径。选择路径取决于是否需要新的 server capability、是否只需要新的浏览器视图，以及功能是否要独立于 Rho 构建发布。

## 选择路径

| 目标 | 路径 | 入口 |
| --- | --- | --- |
| 新的资源或操作 owner | 在 `Rho-plugins` 增加内置 plugin package | `plugins/<id>/src/index.ts`、`operations.ts` |
| 给已有 owner 增加 React 视图 | 编译型 UI extension | `rho-ui create`、`rho-ui check`、`rho-ui build` |
| 独立 operation、Skill 和 HTML view | 独立第三方 extension | `rho plugin create`、`rho plugin check`、`rho plugin dev` |
| 只提供 Agent 使用说明 | owner Skill 或项目 `.claude/skills` | `SkillDeclaration` 或 `SkillsHost` |

## 独立插件的最短路径

```sh
rho plugin create ./my-status --id my-status
rho plugin check ./my-status
rho plugin dev ./my-status
```

`src/plugin-cli.ts` 的 `create` 会生成以下文件

```text
my-status/
  package.json
  rho-plugin.json
  host.mjs
  view.html
  SKILL.md
  README.md
```

插件 package 还必须在 `package.json` 中把 manifest 指到 `rho-plugin.json`。`Extensions.check()` 会先读取这个字段，再检查 manifest、host、Skill 和 view 的路径。

```json
{
  "name": "rho-plugin-my-status",
  "version": "0.1.0",
  "type": "module",
  "rhoPlugin": "rho-plugin.json",
  "files": ["rho-plugin.json", "host.mjs", "view.html", "SKILL.md"]
}
```

生成的示例包含 `greet` 和 `read-status` 两个 read operation。`read-status` 通过 `context.call()` 委托 `task.map.read` 和 `agent.sessions.list`，HTML view 通过 `rho.call('read-status')` 读取它。

## manifest 的实际字段

`src/extension-contract.ts` 和 `src/extensions.ts` 对 `rho-plugin.json` 做 schema 与运行时检查。

```json
{
  "apiVersion": 1,
  "id": "my-status",
  "title": "Project status",
  "description": "Reads the current task and Agent status.",
  "host": "host.mjs",
  "operations": [
    {
      "id": "read-status",
      "title": "Read status",
      "description": "Read the task map and Agent sessions.",
      "effect": "read",
      "methods": ["task.map.read", "agent.sessions.list"],
      "inputSchema": {
        "type": "object",
        "additionalProperties": false
      }
    }
  ],
  "skills": [{ "id": "guide", "title": "Use this plugin", "file": "SKILL.md" }],
  "views": [{ "id": "main", "title": "Status", "file": "view.html" }]
}
```

关键规则来自代码

- `id`、operation id、Skill id、view id 都必须是小写标识符。
- operation 的 `inputSchema` 必须是 object schema。
- `effect` 只能是 `read` 或 `native`。
- `methods` 是该 operation 允许委托的 Rho methods，不能包含 `extension.*`、`session.*`、`project.*`。
- operation 数量最多 32，Skill 最多 16，view 最多 16。
- host、Skill 和 view 的文件必须留在 package 内，不能通过绝对路径、`..` 或外部链接逃逸。

## host 的调用契约

`host.mjs` 必须导出 `run(operation, input, context)`。worker 传入的 context 只有下列字段

```js
export async function run(operation, input, context) {
  if (operation === 'read-status') {
    const [taskMap, agents] = await Promise.all([
      context.call('task.map.read', {}),
      context.call('agent.sessions.list', {})
    ])
    return { taskMap, agents }
  }
  throw new Error('Unknown operation')
}
```

| context 字段 | 作用 |
| --- | --- |
| `projectRoot` | 当前项目根目录，供 host 在自己的 native 权限下工作 |
| `invocationId` | 当前 extension invocation 的 digest 身份 |
| `check` | `rho plugin check` 干跑检查时为 `true`，正常调用时为 `false`；直接调外部 CLI/云服务的 host 可据此只做参数校验不触发真实副作用 |
| `changeId(label)` | 为 host 委托的 native 写操作生成稳定的扩展前缀 changeId |
| `call(method, body)` | 回到 Rho dispatch，仍经过 caller、project、method 和 effect 检查 |

worker 进程默认透传标准系统路径/配置目录（`PATH`、`HOME`、`XDG_*`、Windows `USERPROFILE`/`APPDATA`/`LOCALAPPDATA`）、HTTP/HTTPS 代理变量及 TLS CA 路径，不透传 Rho service token 或任意自定义密钥环境变量。

host 的 `context.call()` 只能调用 manifest 中声明过的 method。read operation 只能委托 read effect。native operation 的委托会写入 extension receipt，保留每个 delegation 的 request、state、value 或 unknown。

## view 的调用契约

HTML view 由 `web/extensions.tsx` 放进 `/extension-frame.html` 的 sandbox iframe。父窗口注入一个只含 `rho.call` 的 bridge。

```js
const receipt = await rho.call('read-status')
```

view 不会拿到 HTTP token、service connection file 或 Node API。父窗口收到 `rho-plugin-call` 后，以保存的 `pluginId`、`expectedDigest`、`entryId` 调用 `extension.call`，再把结果通过 `postMessage` 发回 iframe。

Studio 中的 view 节点必须是

```json
{
  "component": "rho.extension.html",
  "version": "1",
  "props": {
    "pluginId": "my-status",
    "expectedDigest": "<64 hex chars>",
    "entryId": "main"
  },
  "bindings": {}
}
```

`src/workspace.ts` 会检查插件仍存在、digest 仍相同、view entry 存在且插件已启用。更新后应先重新 `extension.describe`，再使用新 digest 重新应用 composition。

## Skill 应该写什么

Skill 是 Agent 读取的操作指导，不是 server authorization。独立插件的 `SKILL.md` 可以说明

- 先调用 `extension.describe` 和 `extension.content` 读取当前 package digest
- 每个 operation 的输入如何组装
- 哪些 Rho method 会被委托
- native 调用如何保存稳定 `changeId`
- 丢失回复时使用 `extension.read` 或底层 owner 的原始 operation 观察
- 如何把 `rho.extension.html@1` 放入 composition

内置 owner Skill 由 `parseSkillFile()` 读取，生成的 `SkillDeclaration` 带 digest、intent、requires、example、failureRecipes 和 verify。Agent 只能读取当前 grant 和 capability selection 能看到的 Skill。

## 检查、安装和开发循环

### 本地检查

```sh
rho plugin check ./my-status
```

检查分两步。`Extensions.check()` 验证 package、manifest、schema、路径和文件预算。`checkRuntime()` 在独立 worker 中加载 host，对每个 manifest operation 做运行检查。两步都通过才返回 `valid: true`。

### 本地开发

```sh
rho plugin dev ./my-status
```

`dev` 监听目录变化。每次变化都重新 check、runtime check，再以新 digest 安装。无效编辑保留上一版本，已有 view 不会自动切换到新 digest。

### 安装来源

```sh
rho plugin add /absolute/path/to/my-status
rho plugin add ./my-status.tgz
rho plugin add https://example.org/my-status.tgz
rho plugin add 'git+https://example.org/repo.git#<ref>:path/to/plugin'
rho plugin add my-npm-package@1.0.0
```

安装过程使用 `npm install --ignore-scripts --engine-strict --omit=dev`，要求最终 package 只含一个插件包，检查后计算安装树 digest，再原子切换到 `extensions/versions/<digest>`。更新必须同时提供 `replace` 和 `expectedDigest`，保留旧版本和 receipts。

### 管理已安装包

```sh
rho plugin list
rho plugin enable ID
rho plugin disable ID
rho plugin update ID --source SOURCE
rho plugin remove ID
```

启用、禁用和移除只改变安装清单。项目文件、Native session、R session、原始 operation 和已保留的 package revision 会继续保留。

## 编译型 UI extension 的路径

```sh
rho-ui create ./my-document-view --name @example/document-view --component example.document-view
cd ./my-document-view
npm install
npm run dev
npm run check
npm run build
```

`rho-ui create` 生成 `rho-ui.json`、React source、fixture `preview.json` 和 `rho-selection.json`。manifest 必须声明已有 owner、component、props schema、resource bindings 和 required operations。`src/ui-extension.ts` 会拒绝 `rho.*` 以外的 component namespace、外部 `$ref` 和未声明的 binding。

UI package 由 `vite.config.ts` 选入同一个浏览器 build，使用 `UiViewProps.client` 调用已有 API。它复用 owner 的状态和授权，不创建新的 server plugin。

## 内置 owner plugin 的路径

内置功能要在 `Rho-plugins` 中实现，因为 Rho 只负责加载和组合。

```text
plugins/my-owner/
  src/contract.ts        resource 或输入输出类型
  src/operations.ts      OperationDeclaration 的 input/output schema
  src/index.ts           class、plugin descriptor、components、skills
  src/ui.tsx             可选的编译型 owner UI
  skills/<name>/SKILL.md
  package.json
```

实现步骤按代码边界排列

1. 在 `operations.ts` 定义该 owner 真正拥有的 input/output schema、`requires` 和 `effect`。
2. 在 `index.ts` 导出 owner class 和 `plugin` descriptor，保证 `id`、package、version 与应用选择一致。
3. 如果 owner 依赖其他资源，通过 `plugin.requires` 和 `ProjectPlugins` 的构造参数连接，不在 Rho 中复制业务逻辑。
4. 如果需要 view，声明 component 的 `bindings`、`propsSchema` 和 package UI entry。
5. 为 Skill 生成 digest、intent、example、failureRecipes 和 verify。
6. 运行 `npm run build:contracts`，让 `src/contracts/owners.generated.ts`、protocol artifact 和 `src/contracts/contract.generated.ts` 与新 owner 一致。
7. 在 `Rho-plugins` 运行该 owner 的 focused tests，再在 Rho 中运行组合检查。单个 owner 的测试只证明 owner scope。

## 运行限制

限制名称和 exceeded 行为都在代码中显式声明。独立 extension 的默认边界包括

| 限制 | 默认值 | 超出后的行为 |
| --- | ---: | --- |
| 安装插件数 | 32 | 拒绝新增，保留已安装包 |
| 保留版本数 | 128 | 拒绝新增版本，保留旧版本与 receipts |
| 单次 host 运行 | 30 s | 结束 worker，native delegation 的结果保持 unknown |
| 单次 install | 180 s | 结束 staging，上一包继续有效 |
| 单次 delegation | 32 次 | 拒绝后续 delegation |
| extension result | 1 MiB | 保留原始 native identity，插件结果变成 unknown |

内置 owner 的资源预算由各包的 `*Limits` 导出，例如 `kernelLimits`、`fileLimits`、`tableLimits` 和 `figureLimits`。增加新限制时，应在拥有该资源的 package 中声明并返回 limit 名称。
