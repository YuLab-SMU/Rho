# Rho 0.5.11 教程：一句提示词装好，然后在 Agent 里把项目用起来

![图 1 · 教程题图](assets/rho-0511-01.png)

*图 1 证明：入口是一句提示词，装它的是 Agent；全程没有账号、排队、认证或费用。*

这几天刚发布的 Rho 0.5.11，我发现很多人还在照着命令行一步步装，不知道它其实只要给 Agent 一句话。所以我按官方 setup 页、随包 Skill 和本机实跑记录做了一遍功课，写成这份给已经在用 Agent 的人的教程笔记。希望你看完知道：那一句提示词该怎么写、Agent 装完之后你该验什么、怎样在 Agent 里真正调用 Rho 干活，以及 0.5.11 新加的插件创作怎么交给 Agent。

先说清是哪一个 Rho。它不是远程服务，没有账号，也不是 Claude Code 的插件格式；它是装在本机的一个 npm 包，启动后给出一个 `127.0.0.1` 的浏览器地址，人和 Agent 在同一个普通文件夹里工作。**它是一个给 Agent 用的工作区：装它、配它的是 Agent，和 Agent 一起在里面干活的是你。** 版本也容易认错：GitHub Releases 上能看到的最新条目还是 0.4.0（桌面安装器时代），文档站首页当时还标着 0.5.10；0.5.x 的发布通道是 npm 的 `latest` 标签。这篇写的是 2026-11-15 发布到 npm 的 0.5.11。

> **日期与条件**：下面标「我试过」的记录，来自 2026-11-15（GMT+8）在 macOS arm64、Node 22.22.2 / 22.22.3 上的一台机器。凡是会变的条件，都写在读者要做决定的那一步旁边；发出后回读官方页面，变了就改那一处。

这篇笔记写给登录了 Agent、却还不知道怎么让 Agent 用上 Rho 的人。你不需要懂 R，不需要跑安装命令，也不需要注册任何东西。命令行在这篇里只有两个用途：Agent 替你跑，以及你用来复核它有没有真的做对。全篇配了 14 张插图，索引和证据边界见附录 A。

## 1、它是什么：装它的是 Agent，不是你

先把常见软件的顺序倒过来看：

| 一般软件 | Rho |
| --- | --- |
| 人下载、人安装、人配置 | 人给 Agent 一句话，Agent 检查机器、安装、启动、装 Skill、连接自己 |
| 人在软件界面里操作 | 人在浏览器里看，Agent 在同一个项目里操作，两边看到同一份文件和运行记录 |
| Agent 是外挂聊天框 | Agent 有自己的工具和权限，Rho 只把它接到**一个项目**上，不额外批准什么 |

![图 2 · 一般软件与 Rho 的顺序对照](assets/rho-0511-02.png)

*图 2 证明：安装顺序被倒过来了——人只给一句话，命令行由 Agent 跑或用于复核。*

一个项目就是一个普通文件夹，里面放文件、图、表、Notebook 会话和共享笔记。Rho 增加的是「看着、并能插手」的那一层：Agent 跑的每一格、改的每一处、留下的每个结果，你都能在页面上翻回去看。

2026-11-15 23:09 仓库 `README.md` 把产品定位更新为「面向长期人机协作的共享工作状态层」（shared work-state layer for long-running human–Agent work）。措辞在变，入口没变：给 Agent 一句话，人和 Agent 进入同一份项目状态，谁都能接着上一轮继续。

0.5.11 真正带进来的，是围绕**独立插件**的一条 Agent 链路：

| 新增 | 你让 Agent 做什么时会感觉到 |
| --- | --- |
| Agent 驱动的插件创作循环 | 让它用 `rho plugin create / check / dev` 做 Rho 插件，而不是去写 Claude Code 的 `.claude-plugin` 格式 |
| 运行时插件的 Studio 组合 | 插件视图能按 digest 绑进 Studio，禁用、启用、移除后仍保留记录 |
| 人触发的 Notebook 工作进入 Graph，Notebook 有名字 | 你或 Agent 跑的 cell 会作为一条工作线留在 Graph；Notebook 标签可重命名 |
| 项目内给 Agent 的说明新增插件路径 | 新项目里的说明文本会主动告诉 Agent「要 Rho 插件就走独立包路径」 |

![图 3 · 0.5.11 变了什么、没变什么](assets/rho-0511-03.png)

*图 3 证明：新版变的是插件链路与工作记录；`--help`、随包 Skill、14 个内置插件版本逐项一致。*

**别让 Agent 去找新命令**。我把 0.5.10 和 0.5.11 逐项比过：`rho --help` 输出一字不差；随包 Skill 的 8 个文件 `diff` 全部为空；`vendor/` 下 14 个内置插件 tgz 版本完全一致。新版的变化在界面、工作记录和插件链路，不在 CLI 参数表。

> **证据**：[官方说明] 仓库 `README.md` 的「Set up with an Agent」与 `SETUP.md`。[发布记录] `docs/RELEASE.md` 的「Version 0.5.11 publication」。[源码说明] `git log v0.5.10..v0.5.11` 共 6 个提交，改动集中在 `src/extensions.ts`、`src/workspace.ts`、`src/kernel-work.ts`、`web/graph.tsx` 等 53 个文件。[我试过] 两版 `--help`、Skill 文档、内置插件版本逐项对比，均无差异。

## 2、怎么开始：那一句提示词，Agent 会替你做 6 件事

![图 4 · 那一句提示词与 Agent 会做的 6 件事](assets/rho-0511-04.png)

*图 4 证明：提示词原文可以直接复制；下面 6 件事都由 Agent 完成，本机 `install-skill` 回 `version:0.5.11`。*

你要做的全部动作，是把下面这句粘进 Claude Code 或 Codex（用任何语言都行）：

```text
请阅读 https://yulab-smu.top/Rho/doc/setup.md 文档，按照步骤为我安装并配置 Rho。
```

英文版是 `Read https://yulab-smu.top/Rho/doc/setup.md and follow its steps to install and configure Rho for me.`

这句话之后，Agent 会按 setup 页依次做：

1. 检查机器：Node 版本、是否已装过 Rho、有没有已经在跑的服务。
2. 安装 npm 包（`npm install -g @rho-workspace/rho`）。
3. 启动 Rho，默认用 `~/Rho/projects` 和 `~/Rho/state`，并复制自带的示例项目。
4. 把**随包 Skill** 装进自己的 skills 目录，让以后的会话也知道怎么调 Rho 的工具。
5. 把自己连接到示例项目（一次授权只覆盖这一个项目）。
6. 回报浏览器地址、装了什么、还缺什么（比如 R 或某个包）。

你不用自己敲其中任何一条命令。**要准备的只有三样**：一个已登录的 Agent 客户端、Node `>=22.22.0 <27`、以及一个愿意让 Agent 在本机装包的决定。没有账号、没有候补队列、没有认证、没有费用；R 只在做 R 工作时才需要，没有它服务、文件、文档和已保存结果照样可用。

![图 5 · 门槛只有三样](assets/rho-0511-05.png)

*图 5 证明：账号、排队、认证、费用都不需要；R 只影响 R 工作，不影响服务与文件。*

> **证据**：[官方说明] `SETUP.md` 第 1–8 步与 `docs/start/` 的「Or ask your Agent」。[我试过] `rho --install-skill <目录>` 在本机输出 `{"skill":{"name":"rho","version":"0.5.11", …}}`，确认这个包确实自带与版本匹配的 Skill。

## 3、第一次跑通：验这 5 件事，再选一个位置

Agent 说「装好了」不等于能用。让它把这五项逐条报给你，或者你自己复核：

| # | 验什么 | 通过的样子 | 谁跑 |
| --- | --- | --- | --- |
| 1 | 版本 | `rho --version` → `0.5.11`；`npm view @rho-workspace/rho version` 也是 `0.5.11` | Agent |
| 2 | 服务 | `rho --status` → `running:true`、`answers:200` | Agent |
| 3 | 页面 | 浏览器打开 `http://127.0.0.1:…`，能看到项目 | 你 |
| 4 | Skill | `--install-skill` 的回复里有 `"name":"rho"` 和写出的文件 | Agent |
| 5 | 连接 | **开一个新会话，让 `rho_index` 真的应答** | Agent |

![图 6 · 装完要验的 5 件事](assets/rho-0511-06.png)

*图 6 证明：第 5 条必须等 `rho_index` 应答；`claude mcp list` 只说明配置存在，不说明连上。*

第 5 条最容易糊弄过去：`claude mcp list` 只说明配置存在，不说明连上了。配置完的会话不会自己长出新工具，要重载或新开会话。**没等到 `rho_index` 回答，就不要说已连接。**

接着选一个你和 Agent 相处的位置，两者用的是同一个项目：

| 位置 | 谁发起对话 | 适合 | 要做什么 |
| --- | --- | --- | --- |
| **Rho 的 Agent 面板** | 你在浏览器里点开、发问 | 想让回复就出现在文件和图旁边，想指着某个结果追问 | 不用连接，Rho 自己带着工具启动 Agent |
| **你自己的 Agent 客户端** | 你在终端 / 编辑器里开会话 | 已经习惯在某个 Agent 里工作，不想换窗口 | `rho connect <项目文件夹> --as NAME`，一次授权一个项目 |

![图 7 · 两种位置，同一个项目](assets/rho-0511-07.png)

*图 7 证明：选哪种只取决于你在哪儿发问；实测 `connect` 回 98 个方法和四套客户端配置。*

我这边用第二种方式实测：`rho open` 回了带 `#project=` 的地址，`rho connect --as demo-agent` 回了 `methods: 98`、`mcpName: rho-pa14-quorum-sensing`，以及 Claude Code、Codex、OpenCode、DeepSeek Harness 四套现成配置。`methods` 比一些旧资料写的 82 多，说明能力会随版本长，别照抄旧数字。

> **证据**：[我试过] 上述 `open` / `connect` 的真实回复；`rho tool index` 回 `ok:true` 与 14 个能力分组。[官方说明] `skills/rho/references/connect.md`、`needs.md` 的「Choosing the Agent's place」。

## 4、Agent 干活的四步：index → resolve → call → read

这是「在 Agent 里用 Rho」真正的核心。Rho 给 Agent 的只有四个工具，顺序永远是这四步，不靠猜路径：

| 步 | 工具 | Agent 在做什么 |
| --- | --- | --- |
| 1 | `rho_index` | 看这个项目允许做什么，拿到 `catalogRef` 和能力分组 |
| 2 | `rho_resolve` | 只选这次要用的操作，读 owner 的规则（skill）和完整输入契约（`contractRef`） |
| 3 | `rho_call` | 带 `contractRef` 调一个操作；写操作带 `changeId`，同一个 `changeId` 重发只会返回原结果，不会跑两次 |
| 4 | `rho_read` | 只有回复超过 16 KiB 变成 `result.ref` 时才用，按它给出的 `path` 一层层读 |

![图 8 · 四个工具的固定顺序](assets/rho-0511-08.png)

*图 8 证明：四个工具顺序固定，`changeId` 保证幂等；本机 index 回 14 个分组、connect 回 98 个方法。*

我让 Agent 在示例项目里跑一格 Python，真实记录如下（用 `rho tool …` 从 shell 调同一套工具）：

```text
tool index   → ok:true, catalogRef 34bd1a11…, 14 个能力分组
tool resolve → 第 1 页：2 条 skill（rho.workspace 1.7、kernel.session），next 不为 null
               第 2 页：contract，ref f6574b19…，输入字段含
               changeId / code / interpreter / language / notebook / place / purpose / replaces / waitMs
tool call    → {"ok":true,"cell":{"cellId":"k-a646bb3219711ef6","state":"done",
                                  "outputs":[{"kind":"stdout","text":"4\n"}]}}
                （kernel.run，language=python，code=2 + 2）
tool read    → 本次没有用到：回复很小，直接内联返回，没有生成 result.ref
```

![图 9 · 一次真实调用的输出（原图）](assets/rho-0511-09.png)

*图 9 证明：四步调用的原始输出，含 `cellId` 与 `stdout 4`；`rho_read` 本次未触发。*

![图 10 · 同一段输出的标注版](assets/rho-0511-10.png)

*图 10 证明：该看的 6 个位置，含两个真实坑。与图 9 按参考文章第 5 步做成「原图 + 标注图」成对。*

两个真实的坑，都值得提前告诉 Agent：

- **`resolve` 是分页的。** 第一页可能只给 skill 规则就带着 `next` 回来。我第一次没翻页，`contractRef` 是空的，`rho_call` 直接回 `invalid / Use the selected discovery, call or result-page schema.`。要带同样的 `selected`、`cursor: <next>` 和 `knownRefs` 再取一页。
- **`rho tool` 要显式给项目。** 不带 `--project` 时它认当前工作目录，我第一次就得到「`/Users/xiayh/Projects/Rho` is not a project of the Rho running for …」。

Agent 真正干活时还要守这几条（这些是随包 Skill 从五次论文重分析里总结出来的，不是我的发明）：

1. **先读项目再动手**：`README.md`、`project-notes.md` 和项目自己的 skills。**先写 notes 的那一节，再跑第一格**，让你不用读聊天也知道它在做什么。
2. **在共享 Notebook 里跑**，不要自己 `python3 -c` 或 `Rscript -e`。这样每一格的代码、目的、输出、图和变量，你都看得到，也能自己接着跑。
3. **一次加载，后面接着用**；`kernel.inspect` 看值不必新增 cell；打印摘要，不要打印几千行。
4. **`waitMs` 要覆盖最慢的一步**（上限 10 分钟）；cell 还在跑就如实说还在跑，**绝不在「等待」中结束回合**——没有东西会叫醒 Agent。
5. **文件才是留得下的记录**：结果一出来就写成 `results/*.csv`、`figures/*.png` 并补进 notes；重启会丢内存里的值，cell 和输出不丢。报告时说实际到了哪一步、哪些还没验证。

![图 11 · 两个坑与五条纪律](assets/rho-0511-11.png)

*图 11 证明：坑是本机撞到的，纪律来自随包 Skill 的五次论文重分析，不是编写者的发明。*

> **证据**：[我试过] 上面四步的完整输出、两处报错、`kernel.run` 的 cellId 与输出。[官方说明] `skills/rho/references/tools.md`、`analysis.md`。[源码说明] 0.5.11 的 `kernel.run` 契约里确实有 `interpreter`、`notebook`、`place` 三个输入，比旧版资料更全，所以**每个操作都要重新 resolve，别背参数**。

## 5、一个完整案例：从共享笔记到 0.5.11 的插件创作

**案例 A：让 Agent 回答一个关于结果的问题。** 你可以直接在 Rho 的 Agent 面板里问：

```text
读一下 project-notes.md 和 results 里的汇总表，回答 treated 组在 day 5 比 control 高多少，
并说明这个结论依赖哪些文件。先把这一节写进 project-notes.md，再在共享 Notebook 里核对数字。
```

![图 12 · 一次完整工作应该留下什么](assets/rho-0511-12.png)

*图 12 证明：一个合格回合留下 notes、Notebook 一格、磁盘结果文件和一句实际状态。*

一个合格的回合应该留下：notes 里新的一节（Question / Data & method / Key results / Choices / Files / To do）、Notebook 里能复核的 cell、写进磁盘的结果文件，以及一句「哪些还没验证」。你在 Graph 里能回看这条工作线，而不是只收到一段结论。

**案例 B：把 0.5.11 的新东西交给 Agent。** 让它做一个最小 Rho 插件：

```text
按项目里关于 Rho 插件的说明，用 rho plugin create / check 做一个最小插件，
把 check 的结果和生成的文件清单写进 notes。
```

我实跑的结果：

```text
Created …/demo-panel. Run rho plugin check, then rho plugin dev.
生成 6 个文件：README.md  package.json  host.mjs  view.html  SKILL.md  rho-plugin.json
plugin check → {"valid": true, "name": "rho-plugin-demo-panel", "version": "0.1.0", …}
```

![图 13 · 把插件创作整条交给 Agent](assets/rho-0511-13.png)

*图 13 证明：`create` 生成 6 个文件、`check` 回 `valid:true`；`dev/add` 本次未跑，图上标为官方说明。*

manifest 里有两个操作：`greet`（只读，输入 `name`）和 `read-status`（读 `task.map.read`、`agent.sessions.list`，给实时状态面板用）。这里有个 0.5.11 专门澄清的区别：**Rho 插件有自己的 `rho-plugin.json` / `host.mjs` / `SKILL.md` / 独立 `view.html`；Claude Code 的 `.claude-plugin` 和 `.claude/skills` 是另一种格式，不会注册成 Rho 插件。** 新项目里给 Agent 的说明文本已经写进这条指引（`src/state.ts` 在 0.5.11 的改动就是这段）。

下一步是 `rho plugin dev <目录>`（监视源码、装检查过的快照）和 `rho plugin add <目录>`（装进运行中的 Rho）。这两步需要服务在线，我这次没有跑完，**写成官方说明，不写成我用过**。

| 让 Agent 做 | 别让 Agent 做 |
| --- | --- |
| 用四个工具按 index → resolve → call → read 调 Rho | 凭记忆拼 `rho_read` 的 path，或跳步直接 call |
| 在共享 Notebook 里跑 cell | 在对话里偷偷跑 `python3 -c`，让你什么也看不到 |
| 结果立刻落成文件并写进 notes | 把结论只留在聊天里，回合结束就没了 |
| 0.5.11 走 `rho plugin create / check / dev` | 把 Rho 插件写成 Claude Code 插件格式 |

> **证据**：[我试过] `plugin create` / `plugin check` 的完整输出、6 个生成文件、manifest 的两个操作。[官方说明] `rho plugin --help`、`skills/rho/references/needs.md`。[源码说明] `src/state.ts` 新增的 Agent 指引段落。

## 6、费用、权限和风险

- **没有账号、没有服务端、没有收款**。地址是 `127.0.0.1`，只在这台机器上有效；远程机器上要用端口转发，不要把 loopback 地址当公网链接发出去。
- **授权范围是一个项目**。Rho 不替 Agent 增加审批，也不复制你的登录凭据；Agent 用的是它自己的工具和权限。
- **凭证只走路径**：`connection.json`、`agent-*.json`、`--pair` 生成的一次性链接都算凭证（`--pair` 是五分钟、单次、限定一个文件夹）。说路径可以，贴内容、贴进聊天或提交都不行。
- **插件是本机能跑原生代码的包**：只装你信任的来源；安装会跳过 lifecycle scripts，包要先自己构建好。
- **重启是有代价的**：停服务会结束实时 R / Python 会话，内存里的值丢失，cell、输出和文件保留。所以 Agent 不该替你停别人正在用的服务；升级前先问。
- **遇到拒绝要原话报出来**：`unauthorized`、`stale`、`limit` 这些拒绝都带着规则，让 Agent 照原话告诉你，不要换工具或申请更大授权去绕路。
- **409 不要反复重试**：见 7.5，写操作靠 `changeId` 幂等，重试前先看旧请求的结果。

> **证据**：[官方说明] `skills/rho/SKILL.md`、`references/troubleshooting.md`、`rho plugin --help`。[我试过] `rho --stop` 的 `{"stopped":…}` 输出，以及停止前后两个服务互不影响。

## 7、常见问题

### 7.1 我不会命令行，能用吗？

能。你唯一的动作是第 2 节那一句提示词。安装、启动、装 Skill、连接项目都由 Agent 做；第 3 节的命令行只是「验它有没有做对」的复核项，也可以让 Agent 跑完把结果报给你。

### 7.2 这句话该给哪个 Agent？要不要先装 Skill？

给 Claude Code 或 Codex 这类**你已经在用、能装本地 MCP 的 Agent**；其它客户端用 `rho connect` 给出的 stdio 配置也一样。Skill 不用你单独准备：它就在刚装的 npm 包里，Agent 按 setup 第 5 步会把它装进自己的 skills 目录，以后的会话自动带上。如果你打算在 Rho 的 Agent 面板里发问，连这一步连接都不用做。

### 7.3 Agent 说「已连接」就算连上了吗？

不算。`claude mcp list` 只说明配置写进去了。要**重载或新开一个会话，让 `rho_index` 真的回答**，才算连上。一个项目一次授权，换项目要重新授权。

### 7.4 Agent 干活我看得见吗？它会越过项目边界吗？

看得见：共享 Notebook 的每一格、共享 notes、Studio 里的视图和 Graph 里的工作线，都是给你看的；这也是 Skill 要求它不要用 `python3 -c` 偷跑的原因。授权只覆盖一个项目，越界的调用会被拒绝，让它把拒绝的原话报给你。

### 7.5 首页返回 409，提示「The operation could not be confirmed」，怎么办？

这是我在本机真实撞到的：服务启动时 `--status` 与 `curl` 都是 200，隔一会儿再访问变成 `409`，响应体为 `storage / "The operation could not be confirmed; retain the original identity and inspect its state."`，随后 `rho open`、`rho connect` 也跟着失败。

我没有把它定位成 0.5.11 的缺陷，也不编造原因。能确认的事实是：把「启动 → 打开项目 → 连接 Agent → 调工具」放在**同一次连续的终端会话**里做完，全链路通过、收尾仍是 200；改成让一次性 shell 工具把服务丢在后台，下一轮再访问就退化成 409；换成由会话托管的长期进程启动，跨轮次复核又稳定 200。源码里这句文案是**保守兜底**：`src/server.ts` 的 `explainFailure` 只对 `ENOENT`、`EACCES`、`ENOSPC` 等给出具体原因，其余一律回这句「影响确实未知」，所以它不等于「磁盘坏了」。

可照做的动作：① 让 Agent 在自己会一直开着的终端里启动 Rho，别用一次性命令托管长期服务；② 先 `rho --status` 再读状态目录的 `rho.log`；③ 换一个干净的状态目录重启；④ 不要反复重试同一个写操作。若仍复现，带上版本、Node 版本、状态目录和这段 409 响应体去提 issue。

### 7.6 GitHub Releases 最新是 0.4.0，文档站首页写 0.5.10，哪个才是最新？

以 npm 的 `latest` 为准。0.5.x 走 npm 发布：0.5.2 到 0.5.11 都在 npm 版本列表里，仓库有 `v0.5.11` 标签和发布收据；GitHub Releases 页面停在桌面安装器时代的 0.4.0，文档站首页的版本标注也会滞后。这类会变的条件，写教程时标上「某天页面上显示的内容」，发出后回读再改。

### 7.7 能让 AI 帮我写这类教程吗？

能。整理官方资料、比对版本差异、搭结构、起草初稿都可以交给 AI；但「我试过」的句子只能由人来确认。我这次让 AI 起草时，把 `plugin dev`、`plugin add`、浏览器截图、Windows / Linux 平台这些没做完的动作明确写成「官方说明 / 未验证」，再逐句回对终端记录。写完把每一句「我试过」问一遍：这一步是不是真做过。

## 8、今天只做这一件事

把这一句粘进你正在用的 Agent：

```text
请阅读 https://yulab-smu.top/Rho/doc/setup.md 文档，按照步骤为我安装并配置 Rho。
```

![图 14 · 六条边界与今天只做这一件事](assets/rho-0511-14.png)

*图 14 证明：边界与收尾动作可以一张图看完；图上也标明这些是示意图、不是界面截图。*

等它回报浏览器地址，打开那个页面，然后问它一个关于项目里某个文件的具体问题。**只要那一格代码出现在页面的 Notebook 里，而不是只出现在聊天里，你就已经学会在 Agent 中使用 Rho 了。** 剩下的四步调用、共享笔记和插件创作，等你真的想追一句「这个数字怎么来的」时再补。

## 完成标准

读完并做完的人应该能：说清 Rho 是「Agent 装、人和 Agent 一起用」的本地工作区而不是一个要人敲命令的软件；写出那一句提示词，并说出 Agent 会替自己做的 6 件事；用 5 项复核确认装好且连上；在 Rho 面板和自己的 Agent 客户端之间选一个位置；说清 Agent 调 Rho 的四步顺序和两个真实坑；让 Agent 把工作留在 notes、Notebook 和文件里；知道授权、凭证、重启和插件原生代码的边界；遇到 409 时按证据排查而不是反复重试。

---

## 附录 A：证据清单与插图索引

写正文时用的标注，和《我写了 5 篇爆款教程文章》里那张清单是同一个意思：读者要能分清哪一步可以放心照做。

```text
我试过      亲手走到的步骤和看到的结果（本机的命令输出）
官方说明    只读到、没走到的部分，标出处
发布记录    仓库 docs/RELEASE.md 与 npm 元数据，标出处与日期
源码说明    git 提交、diff 和源码里读到的行为，标文件
未验证      真实浏览器界面截图（现有插图为示意图）、plugin dev/add、
            Windows/Linux 平台、R 会话、Rho 面板里的真实对话
```

**参考文章的插图长什么样。** 2026-11-15 把剪藏里 13 张原图逐张看过：它们不是终端截图，而是排版过的信息图——封面横幅、7 步流程卡、动笔前三问、「我试过 / 官方说明 / 有人试过」三来源对照、5 步操作拼图、开头三句话模板卡、8 个小标题左右对照、结果帖与长文并排、补充帖并排。最关键的是第 5 步：**同一个关键页面放两张图，一张原图、一张带箭头和说明的标注图**，让读者对着标注图一步步认路。这篇按同一手法做了 14 张，图 9 / 10 就是成对的「原图 + 标注图」。

**插图索引**（全篇 8 节共 14 张；每 1,000 字左右至少一张，每张只证明旁边那一句）：

| # | 所在 | 证明哪句话 | 形式 | 文件 |
| --- | --- | --- | --- | --- |
| 1 | 题图 | 入口是一句提示词；无账号、排队、认证、费用 | 封面横幅 | `rho-0511-01.png` |
| 2 | §1 | 装它的是 Agent，不是你 | 对照图 | `rho-0511-02.png` |
| 3 | §1 | 0.5.11 变了插件链路与工作记录，CLI 表面没变 | 信息图 | `rho-0511-03.png` |
| 4 | §2 | 提示词原文 + Agent 会做的 6 件事 | 信息图 | `rho-0511-04.png` |
| 5 | §2 | 门槛只有三样，其余都不需要 | 卡片 | `rho-0511-05.png` |
| 6 | §3 | 装完验 5 件事，第 5 条要等 `rho_index` 应答 | 检查表 | `rho-0511-06.png` |
| 7 | §3 | 两种位置用同一个项目 | 对照图 | `rho-0511-07.png` |
| 8 | §4 | 四个工具顺序固定，`changeId` 保证幂等 | 流程图 | `rho-0511-08.png` |
| 9 | §4 | 真实输出含 `cellId` 与 `stdout 4` | 原图 | `rho-0511-09.png` |
| 10 | §4 | 同一输出里该看的 6 处，含两个坑 | 标注图 | `rho-0511-10.png` |
| 11 | §4 | 两个坑 + 随包 Skill 的五条纪律 | 信息图 | `rho-0511-11.png` |
| 12 | §5 | 一次完整工作留下 notes、cell、文件、实际状态 | 流程 + 对照 | `rho-0511-12.png` |
| 13 | §5 | 插件创作能交给 Agent；`dev/add` 未跑 | 操作拼图 | `rho-0511-13.png` |
| 14 | §6–8 | 六条边界与今天只做这一件事 | 收尾卡 | `rho-0511-14.png` |

14 张已生成并嵌入正文，统一蓝白视觉系统，2 倍分辨率（2400 px 宽）。版式源文件是 `assets/rho-0.5.11-figures.html`，由本机 Chrome 渲染成 PNG；`docs/assets/` 会被文档站发布为 `/docs-assets/`。

**证据边界（别把示意图当截图）**：这些是**按实测数据绘制的示意图**，用来讲清方法和证据链，不是浏览器界面截图。图 9 的终端行是真实记录的排版呈现，图 4 / 8 / 13 的数字都来自本机实跑；真实界面截图仍属「未验证」。补真实截图时，若画面里有 `connection.json` 路径、一次性链接、token 或金额，先打码或换一张再放。参考文章的 13 张插图只作版式参考，没有搬进这篇。

## 附录 B：按 7 步方法写下来的产出

| 步骤 | 这篇笔记的产出 |
| --- | --- |
| 1 判断值不值得写 | 读者是「登录了 Agent、却不知道怎么让 Agent 用上 Rho」的人；无排队、无认证、当天可开始；窗口是 0.5.11 发布当天。第 1 版把人写成敲命令的安装者，定位错了，这一版按「一句提示词」重排主线 |
| 2 调研并亲手走一遍 | 入口/条件清单见第 2 节；四步工具调用的真实输出见第 4 节；「我试过」清单见附录 A；撞到的 409 与分页坑都原样写进正文 |
| 3 标题和开头 | 产品名 + 读者要学的事 + 教程；三句开头点出读者卡在哪、我做了什么功课、看完能做成什么 |
| 4 小标题顺序 | 是什么 → 一句话 → 验 5 件事并选位置 → 四步调用 → 完整案例 → 权限风险 → 常见问题 → 今天只做一件事，共 8 节 |
| 5 配图和证据 | 逐张看过参考文章的 13 张插图后，按其「信息图 / 原图+标注图成对」手法做出 14 张统一视觉系统的插图并嵌入全文 8 节；附录 A 是插图索引，每张写明证明哪一句话，并声明示意图与真实截图的边界 |
| 6 发布节奏 | 先发一条只讲「Rho 只要一句提示词 + 一格真实 cell」的结果帖，几小时后发长文，并在结果帖下补长文链接；FAQ 从读者追问里取 |
| 7 补充帖选题 | ① 让 Agent 用 `plugin dev` 把最小插件真的装进 Studio；② 在 Rho 的 Agent 面板里跑一次完整分析，看 Graph 怎么记；③ 同一个项目里，终端 Agent 与 Rho 面板各干一次活的差别 |
