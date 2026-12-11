# Rho 代码导读

这组中文文档直接从 `Rho`、`Rho-core` 和 `Rho-plugins` 源码整理，聚焦运行时代码路径与模块职责（基线 2026-11-28；规范契约与英文对外文档请看上级目录的 [ARCHITECTURE.md](../ARCHITECTURE.md)、[HEADLESS.md](../HEADLESS.md) 与 [THIRD-PARTY-PLUGINS.md](../THIRD-PARTY-PLUGINS.md)）。

## 先读哪一篇

| 文档 | 解决的问题 | 主要源码 |
| --- | --- | --- |
| [代码架构](CODE-ARCHITECTURE.md) | Rho 的进程、状态、请求和执行边界如何组成 | `src/server.ts`、`src/state.ts`、`src/bridge.ts`、`Rho-core/src/lib.rs` |
| [插件连接](CODE-PLUGIN-CONNECTIONS.md) | 内置插件、运行时扩展、UI 和组合布局如何互相调用 | `src/plugins.ts`、`src/extensions.ts`、`src/workspace.ts`、`Rho-plugins/packages/contracts` |
| [Agent 与人](CODE-AGENT-PERSON.md) | 浏览器中的人、Rho 启动的 Agent、外部 Agent 如何使用同一个项目 | `src/client.ts`、`src/browser.ts`、`src/agent-connect.ts`、`Rho-plugins/plugins/agent` |
| [插件开发](CODE-PLUGIN-AUTHORING.md) | 如何生成、检查、运行和分发独立插件，如何开发内置插件和 UI 扩展 | `src/plugin-cli.ts`、`src/extension-contract.ts`、`scripts/ui-plugin.mjs` |

## 一句话模型

Rho 是一个绑定到本机 `127.0.0.1` 的 Node 服务。它把浏览器、人和 Agent 都接到同一套带 `projectId` 的版本化操作上，再把操作分派给选定的功能插件、可选的 `rho-core` 托管执行边界，或独立安装的第三方插件。

```text
浏览器 BrowserClient ───────┐
                            │ HTTP /api/v2/<method>
Agent 的 stdio MCP ─────────┼──> RhoService ──> Plugins ──> 每个 owner 的状态与实现
Rho 自己启动的 Agent ───────┘       │  │
                                    │  ├──> Workspace / Composition / Events
                                    │  ├──> Extensions ──> extension-worker ──> 独立插件 host
                                    │  └──> CoreBridge ──> rho-core Host ──> 托管进程
```

## 代码中的基本名词

| 名词 | 代码含义 |
| --- | --- |
| service | `RhoService`，负责 HTTP、认证、分派、项目串行队列和事件流 |
| project | `State` 中登记的一个真实文件夹。项目范围的 operation 带 `projectId` |
| principal | `State.principals` 中的访问主体。浏览器、Agent、operator 都有自己的方法集合 |
| owner plugin | `Rho-plugins/plugins/*` 中导出 `plugin` descriptor 的功能包 |
| extension | `src/extensions.ts` 管理的独立第三方包，不会被 Rho 直接 import |
| operation | 一个版本化方法，例如 `document.read`、`kernel.run`、`data.page` |
| component | 可放入 Studio 组合的视图 descriptor，例如 `rho.editor@0.2.0` |
| resource | 带 `{ id, version }` 的文件、表格、图、对象或媒体引用 |
| composition | `Workspace` 保存的视图树、绑定、props、布局和版本 |
| connection file | 含 URL、token、项目和方法范围的私有 Agent 凭据 |
| receipt | 对需要保留身份的操作或扩展调用留下的原始请求和结果记录 |

## 从代码进入系统

- 服务入口在 `src/cli.ts`。`rho open` 负责启动后台服务、打开项目和打开浏览器，`rho connect` 负责给外部 Agent 生成项目范围的 MCP 连接，`rho --mcp` 启动 stdio MCP 端点，`rho plugin ...` 管理独立扩展。
- HTTP 服务在 `src/server.ts`。`start()` 加载插件、读取 UI build manifest、建立 operator 和本机浏览器 principal、监听 `127.0.0.1`，然后写入 service connection file。
- 浏览器入口在 `web/main.tsx`，请求类型来自 `src/contracts/contract.generated.ts`，实际 HTTP 客户端是 `src/browser.ts` 的 `BrowserClient`。
- Agent 客户端通过 `Rho-plugins/plugins/agent/src/mcp.ts` 暴露四个 MCP 工具。工具再调用 Rho 的 `/api/v2/*`，而不是直接读取项目状态文件。
- 内置插件的公开 contract 来自各插件的 `operations.ts` 和 `src/index.ts`。`src/protocol.ts` 将这些 contract 加上项目范围后形成唯一的 API schema。

## 读源码的推荐顺序

1. 从 `src/cli.ts` 看服务如何启动、连接和退出。
2. 从 `src/server.ts` 的 `handle()` 看 HTTP、认证、schema、项目队列和 `dispatch()`。
3. 从 `src/plugins.ts` 看内置插件选择、依赖和每个项目的 owner 实例。
4. 从 `src/protocol.ts`、`src/contracts/contract.generated.ts` 看操作和响应的版本化形状。
5. 从 `src/workspace.ts`、`src/composition.ts` 看视图、资源绑定和条件写入。
6. 从 `src/agent-connect.ts`、`src/connect-cli.ts` 和 Agent 的 `mcp.ts` 看外部 Agent 连接。
7. 从 `src/extensions.ts`、`src/extension-contract.ts` 和 `src/extension-worker.ts` 看独立插件。
8. 需要托管执行时，再看 `src/bridge.ts` 和 `Rho-core/src/bin/rho-core`。
