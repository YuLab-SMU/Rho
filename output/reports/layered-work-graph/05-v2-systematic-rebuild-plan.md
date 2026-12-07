# 05 · 分层工作图谱（Layered Work Graph）v2.0 系统性重建计划

> 上一卷：[04 · 分阶段实施路线与受控实证评估方案](04-staged-implementation-and-evaluation.md) · 返回目录：[报告总览](README.md)

本计划依据最新完成的《分层工作图谱深度评审、行业对标与 v2.0 最终实现方案》调研结论，结合 Rho 现有的多仓库代码结构（`Rho` 应用容器、`../Rho-plugins` 功能组件库与单包四平台离线分发体系），制定从底层存储索引、核心图算法、跨语言溯源、MCP 协议到前端同源切换与四臂消融验收的**系统性工程重建计划**。

---

## 1. 重建背景与核心目标

### 1.1 保留的四项架构基石（刚性红线）
1. **跨组件只读派生投影，不制造第二套业务真相源**：底层会话、文档未保存缓冲区、文件快照、R/Python 内核与伪终端各自保留独立所有权与版本号；新增的 SQLite 持久化层仅为**可随时删除并 100% 确定性重建**的派生加速索引（`.rho/cache/work-graph.sqlite`），不引入全局科学修订号或跨组件事务锁。
2. **纯确定性折叠，建图路径零大模型调用**：坚持强动作锚点折叠与计数式标题生成（保留 `edits`、`runs`、`rounds`、`failed` 与原始 `said` 意图），离线零 API 成本、零幻觉、不掩盖早期连续报错信号。
3. **纯有界观察，零运行时副作用**：任何图谱读取或启动摘要生成命令（`graph.read`、`rho graph digest`）在冷态下**绝不启动、唤醒或恢复** Core Host、R/Python 交互内核或 ACP 会话进程。
4. **认识论诚实分级与作用域绝对封闭**：严格分离执行完成、字节完整性、领域校验与文本声明四类事实；严格区分 `reported`、`named`、`observed`、`declared` 四级证据基底；所有采集数据在入库前完成项目路径根集封闭校验（仅限项目根目录与显式挂载的 `@<sourceId>/...`，屏蔽 `.rho`、`.git` 与外部路径）及高熵凭据脱敏。

### 1.2 本次系统性重建要根治的六大工程盲区与量化目标

| 编号 | 原架构/v1 方案盲区 | v2.0 重建核心机制 | 量化验收目标 |
| --- | --- | --- | --- |
| **G1** | 低扇出（2–3 会话）辅助脚本/参数文件击穿黑名单引发工作线坍缩；2.5s `settleMs` 多会话并发落盘交叉误归因 | **三门控工作线归并算法**（并发落盘消歧 + 加权主写入重叠度 $\ge 0.45$ + 共触达业务上下文 Jaccard $\ge 0.25$）+ 一等可展开 **`Talk` (`t:<convId>`)** 节点层 | 24 会话多课题基准 ARI $\ge 0.98$（从 v1 的 $0.205$ 提升至 $\sim 0.995$）；16 会话真实项目“13 会话巨型线”彻底拆清 |
| **G2** | `c:<line>:<lineNumber>` 行号漂移；128 版窗口滑出丢失；改错别字把过期数字洗白为“最新”的**静默假新鲜漏洞**（漏报率 50%） | **`mdast` 语法树解析 + 双哈希结论出生账本（`claim_birth_ledger`）**：分离身份锚点 `anchorHash`（配 W3C `TextQuoteSelector`）与定量实质签名 `substantiveSig`，输出零 I/O **`changedByStep`** | 顶部增删行后 `claimId` 存活率 **100%**；文字润色后过期结论静默漏报率 **0%** |
| **G3** | 纯内存缓存在进程重启或 5 分钟空闲释放后全量重扫数百 MB 外部 JSONL 转录（80 会话冷启动耗时 $\sim 5.64\text{ s}$） | **派生 SQLite WAL 持久化 L1（`better-sqlite3` v13.2.0）+ `inode`/`byte_offset` 尾读 + `graphology` L2 热图 + `MiniSearch` 双语/代码混合检索** | 16 会话重启恢复 **$< 40\text{ ms}$**，80 会话冷恢复 **$< 150\text{ ms}$**，L2 内存命中 **$< 5\text{ ms}$**；中文 1–2 字双字词与代码符号 100% 可召回 |
| **G4** | 现有内核 `cell.files` 实为静态字符串扫描（非运行时钩子），且 C/C++/Rust 原生算子（`fread`、`arrow`、`polars`）绕过解释器连接；脚本 `file.path(DATA_DIR, ...)` 缺少常量折叠 | **三级输入溯源**：内核初始化挂载 R/Python 原生高性能算子运行时钩子（真 `observed`）+ **WASM Tree-Sitter（`tree-sitter-r` v1.3.0 / `python`）**过程内路径常量折叠（`named / script-ast`） | 含 `fread`/`arrow`/`polars` 与目录变量拼接的分析链，`support` 100% 穿透至 `data/` 原始表，且 `observed` 与 `named` 零混淆 |
| **G5** | 被动 `SKILL.md` 首跳易被紧急报错跳过；空对象可选 Schema 在 OpenAI `strict: true` / Claude / Gemini 严格模式下不兼容 | **MCP 2026-07-28 契约 + 跨网关 Wire-Schema 自动归一化 + `SessionStart` 确定性钩子推送 `<rho_work_state_digest>`（$\le 350$ Tokens）+ SEP-2640 技能拉取** | 四大主流模型网关严格模式参数合规率 **100%**；新会话零往返延迟获知全局工作线、`staleFiles` 与 `failed`/`unknown` 病灶 |
| **G6** | $N = 6$ 消融样本统计功效极低（$< 8\%$），且缺少 `HANDOFF.md` / `claude-progress.txt` 行业强基线对照 | **四臂配对区组消融协议**（`B0` 裸基线、`B1` 结构化交接文档、`B2` 按需拉取、`B3` 完整对称态；$12\text{ 快照区组} \times 3\text{ 重复} = 144\text{ 次运行}$） | 二分类主效应精确检验功效 **$> 88\%$**，连续型探索步数配对检验（Holm 校正后）功效 **$> 95\%$** |

---

## 2. 技术栈选型与 Rho 四平台单包分发适配方案

在引入新依赖前，必须解决调研报告技术栈与 Rho **单 `.tgz` 四平台离线打包机制**（`scripts/pack-local.mjs` 执行 `npm install --omit=dev --omit=optional --ignore-scripts`，产出一份同时供 `darwin-arm64`、`linux-x64`、`linux-arm64`、`win32-x64` 在 Node `>=22.22.0 <27` 离线安装的候选包）之间的工程兼容问题：

| 模块 | 锁定依赖与版本基线 | 明确排除项 | Rho 单包四平台适配策略（关键工程决策） |
| --- | --- | --- | --- |
| **持久化 L1 索引** | `better-sqlite3` `^13.2.0`（N-API 架构，内置 **SQLite 3.54.1**，开启 WAL） | 已归档的 `KuzuDB`、已停更的 `CozoDB`、列式引擎 `duckdb-node`、补丁版本随宿主波动的实验态 `node:sqlite` | **修复 2026 FTS5 高危漏洞**（强制启动自检 `sqlite_version() >= 3.54.0`，免疫 `CVE-2026-11822` / `CVE-2026-11824` / `ALAS2023-2026-3457`）。因 `better-sqlite3` v13+ 采用跨 Node 版本通用的 **N-API**，`pack-local.mjs` 参照 `vendor/core/<platform>/` 模式，在打包阶段校验并置入 4 个平台的预编译 `better_sqlite3.node`（`vendor/sqlite/<platform>/`），运行时通过 `nativeBinding` 显式加载，确保 `--ignore-scripts` 离线安装 100% 可用。 |
| **内存热图 L2** | `graphology` `^0.26.0` + `graphology-types` | 外部图数据库进程、纯 SQL 递归连表 | 纯 JS/TS 零原生编译开销；统一实例化有向多重图（`DirectedMultiGraph`），使用 `.addEdgeWithKey` 与 `.forEachEdge` 回调迭代实现亚毫秒级 `support()` 反向 BFS 与按展开状态动态上浮/下沉。 |
| **中英与代码检索** | `minisearch` `^7.2.0`（L2 内存 BM25+）+ SQLite FTS5 `trigram`（冷日志子串） | 单一 FTS5 `unicode61`（中文 0 命中）或单一 FTS5 `trigram`（1–2 字符查询失效） | 纯 JS 零外部依赖；定制分词器同时产出 **CJK 单字 + 相邻双字 Bigram** 以及英文/代码标识符的 **驼峰、下划线与路径段切分**，配置字段权重 `claim/title (3.0) > path (2.5) > said (2.0) > command/output (1.0)`。 |
| **R / Python 静态语法树** | `web-tree-sitter` `0.27.2`（WASM ABI 15）+ `r-lib/tree-sitter-r` `v1.3.0` `.wasm` + `tree-sitter-python` `.wasm` | 纯正则解析、Python `ast`（不支持 R 且遇局部语法错误崩溃）、依赖 `--omit=optional` 平台包的原生 C/Rust 绑定 | **选用 WASM 版 `web-tree-sitter` 而非原生插件**：1 份 `.wasm` 语法文件在 macOS / Linux / Windows 四平台及 Node 22/24/26 下字节级完全通用，彻底规避 `--omit=optional --ignore-scripts` 丢失非打包机平台二进制的陷阱；核验 `scripts/prune-bundled.mjs` 完整保留 `.wasm` 资产。 |
| **项目笔记 AST 与锚定** | `unified` `^11` + `remark-parse` `^11` + `remark-gfm` `^4.0.1` | 按行 `split('\n')` + 行号主键 | 纯 ESM 零原生依赖；直接产出带精确行列与字节偏移（`position.start.offset`）的 `mdast` 节点树，支撑双哈希账本与 W3C `TextQuoteSelector` 模糊重锚定。 |
| **MCP 与技能协议** | MCP `2026-07-28` 契约特性 + SEP-2640 `io.modelcontextprotocol/skills` + ACP `@agentclientprotocol/sdk` | 碎片化拆分为多个 `graph.*` 工具 | 在现有 `@modelcontextprotocol/sdk` 上升级或扩展自定义请求处理器（`skills/list`、`skills/get`），为工具补齐 `annotations`、`outputSchema`、`structuredContent`、`resource_link` 与网关 `Wire-Schema` 归一化转换器。 |

---

## 3. 跨仓库所有权划分与模块落点图（Source Ownership）

严格遵守 Rho 的多仓库职责边界：**组件语义与原生运行时归 `../Rho-plugins`（先行提交并验证），跨组件组装、派生图谱、本地服务与浏览器画布归 `Rho`（引用已发布的 `Rho-plugins` 提交），`../Rho-core` 无需改动**。

```mermaid
flowchart TB
  subgraph Plugins["../Rho-plugins（功能组件所有者 · 先行交付）"]
    PK["@rho-workspace/plugin-kernel<br/>• 拆分静态 codeFiles (named) 与运行时 runtimeFiles (observed)<br/>• R 初始化算子钩子 (fread/readr/vroom/arrow/readxl/readRDS)<br/>• Python sys.addaudithook (禁 logging) + polars/pyarrow/duckdb/h5py 装饰器"]
    PA["@rho-workspace/plugin-agent<br/>• native-sessions.ts: inode + byte_offset 增量尾读与轨迹去噪<br/>• 采集侧前置路径根集封闭与高熵密钥脱敏<br/>• claude-plugin.ts: 新增 SessionStart 钩子事件支持<br/>• acp-conversation.ts: session/new|load|resume 追加态势卡<br/>• mcp.ts: Wire-Schema 归一化 + rho_graph_read 直通工具 + SEP-2640 skills"]
  end

  subgraph App["Rho（应用容器所有者 · 引用 Plugins 版本组装）"]
    G1["src/graph/sqlite-store.ts<br/>.rho/cache/work-graph.sqlite WAL 四表与自动重建"]
    G2["src/graph/ast-lineage.ts<br/>web-tree-sitter (R v1.3.0 + Python) 过程内路径常量折叠"]
    G3["src/graph/notes-ledger.ts<br/>remark mdast + anchorHash/substantiveSig 双哈希出生账本"]
    G4["src/graph/clustering.ts<br/>2.5s 并发消歧 + 加权主写入/Jaccard 三门控聚类 + Talk 树节点"]
    G5["src/graph/hot-graph.ts & search.ts<br/>graphology v0.26.0 L2 热图 + MiniSearch v7.2.0 双语代码检索"]
    G6["src/graph/service.ts & digest-cli.ts<br/>graph.read v2.0 四模式服务 + LocAgent 拓扑文本 + rho graph digest"]
    W["web/graph.tsx & web/overview.tsx & src/layers-layout.ts<br/>切换服务端同源读取 + SSE 失效通知 · 下线前端多路分页钩子 · 支持 Talk 与模糊跳转"]
  end

  PK & PA --> G1
  G1 --> G2 & G3 & G4 --> G5 --> G6 --> W
```

### 3.1 `../Rho-plugins` 具体改造清单
1. **`@rho-workspace/plugin-kernel`（解决现有 `cell.files` 静态假扮运行时问题 + C/C++/Rust 算子穿透）**：
   - **现状纠正**：现行 `plugins/kernel/src/index.ts` 中的 `cell.files` 注释明确写着 *"the project files its strings name"*（由静态词法分析得出），若直接当成 `observed` 会违反诚实证据原则。需在 `CellRecord` 中将**运行时真实捕获的文件触达**（`observedFiles`，`basis: "observed"`）与**代码文本命名的文件**（`files` / `namedFiles`，`basis: "named"`）明确区分，保持向后兼容。
   - **R 内核运行时包裹**：在 R 会话启动脚本中对基础文件连接及 `data.table::fread`、`data.table::fwrite`、`readr::read_*`、`readr::write_*`、`vroom::vroom`、`arrow::read_*`、`arrow::open_dataset`、`arrow::write_*`、`readxl::read_excel`、`readRDS`、`saveRDS`、`ggsave` 等入口挂载非侵入轻量参数记录器（包加载时通过 `setHook(packageEvent(...))` 按需挂载，绝不强制预装未使用的 R 包），解析规范化相对路径写入当前执行单元的 `observedFiles`。
   - **Python 内核运行时包裹**：在 Python 会话启动脚本中注册 `sys.addaudithook` 拦截 `open` 事件（钩子函数体**仅向预分配 `list` 追加 `(path, mode)` 元组，严禁调用 `logging` 或复杂 Python I/O**，彻底规避 CPython Issue `#98105` `findCaller` 栈溢出递归），并在模块导入钩子（`sys.meta_path` / post-import hook）上为 `polars.read_*`/`scan_*`、`pyarrow.parquet`、`pandas.read_*`/`to_*`、`duckdb.read_*`、`h5py.File` 挂载轻量路径捕获装饰器。
2. **`@rho-workspace/plugin-agent`（增量尾读、前置脱敏、双轨首跳与现代 MCP 接入）**：
   - **`native-sessions.ts` 增量尾读接口**：新增 `readNativeSessionIncremental(file, cursor: { inode, byteOffset })`，文件增长时仅从 `byteOffset` 流式解析新增 JSONL 行；若 `inode` 变化或文件截断则自动归零重读；同步剥离 UI 渲染事件、重复信封与加密推理块（对齐 `@letta-ai/trajectory` 降噪准则），并在产出 `ExternalTurn` 前执行**前置安全裁剪**（丢弃越出项目根与 `@<sourceId>` 的路径，对命令文本与 `2 KiB` 输出尾部执行 API Key / Bearer Token / 私钥连接串正则与高熵掩码脱敏）。
   - **`claude-plugin.ts` 与 `acp-conversation.ts` 首跳注入支持**：将 `ClaudePluginHook['event']` 从 `'PreToolUse' | 'PostToolUse'` 扩展为支持 `'SessionStart'`；在 ACP 会话 `session/new`、`session/load`、`session/resume` 构造系统指令时，支持追加来自本地服务的 `<rho_work_state_digest>`（$\le 350$ Tokens）。
   - **`mcp.ts` 协议升级**：
     - 除保留现有 `rho_index`、`rho_resolve`、`rho_call`、`rho_read` 四工具兼容性外，在 `ListTools` 中新增**零解析直通只读工具 `rho_graph_read`**（与 `/api/v2/graph.read` 同构，附带 `annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }` 与 `outputSchema`），使外部 MCP 客户端无需先走两轮 `index -> resolve` 即可首跳空参调用，且严格模式网关可直接校验其 8 个扁平参数；
     - 实现 **Wire-Schema 归一化适配器**：针对开启 `strict: true` 的网关（如 OpenAI / Codex），将 8 个可选参数动态转为全部 `required` + `["string", "null"]` / `["integer", "null"]` 可空类型（共 8 个联合字段，满足 Claude $\le 16$ 联合参数上限，禁用 `oneOf` / `$ref`），服务端入口统一将 `null` / `""` 归一化为 `undefined`；
     - 实现 **SEP-2640 技能扩展（`io.modelcontextprotocol/skills`）**：暴露 `skills/list` 与 `skills/get`，原生分发 `skill://rho/layered-work-graph/SKILL.md`（带 `sha256`、`allowed-tools: ["rho_graph_read", "rho_call"]` 与 `ttlMs`）。

---

## 4. `Rho` 服务端核心数据结构与三大算法重建规约

### 4.1 派生 SQLite WAL 索引规约（`src/graph/sqlite-store.ts`）

数据库文件固定位于 `<projectRoot>/.rho/cache/work-graph.sqlite`（随 `.rho/` 天然被 Git 忽略，同时加入 Rho 内部路径屏蔽列表，任何文件列举或资源注册操作均不可见）。库头部写入 `PRAGMA user_version = 200;`——每次 schema 升级、校验失败或文件被手动删除时，自动清空并从六路原始记录确定性重建：

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA user_version = 200;

-- 1. 多源会话增量游标表（支持内置会话、Claude Code、Codex、通用 ACP、Notebook、Terminal）
CREATE TABLE IF NOT EXISTS session_cursors (
  session_key    TEXT PRIMARY KEY,           -- 'builtin:<id>' | 'claude:<id>' | 'codex:<id>' | 'acp:<id>' | 'kernel:<id>' | 'terminal:<id>'
  native_id      TEXT NOT NULL,              -- 跨内外客户端 Continue 接续时的去重主键
  source_path    TEXT,
  inode          INTEGER,
  byte_offset    INTEGER NOT NULL DEFAULT 0,
  source_version TEXT,
  is_trashed     INTEGER NOT NULL DEFAULT 0,
  updated_at_ms  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_native_id ON session_cursors(native_id);

-- 2. 已脱敏、已做路径根集封闭的归一化回合表
CREATE TABLE IF NOT EXISTS normalized_turns (
  turn_id        TEXT PRIMARY KEY,           -- '<convId>/<msgId>'
  session_key    TEXT NOT NULL REFERENCES session_cursors(session_key) ON DELETE CASCADE,
  started_at_ms  INTEGER NOT NULL,
  ended_at_ms    INTEGER,
  actor_kind     TEXT NOT NULL,              -- 'agent' | 'person_notebook' | 'terminal'
  payload_json   TEXT NOT NULL               -- 紧凑 GraphTurn JSON（输出尾部已限长 2 KiB 并脱敏）
);
CREATE INDEX IF NOT EXISTS idx_turns_session_time ON normalized_turns(session_key, started_at_ms);

-- 3. 脚本快照 AST 静态读写血缘缓存表（内容寻址，同一 SHA-256 永不重解析）
CREATE TABLE IF NOT EXISTS script_ast_lineage (
  content_sha256 TEXT PRIMARY KEY,
  lang           TEXT NOT NULL,              -- 'r' | 'python'
  parser_version TEXT NOT NULL,              -- 例如 'tree-sitter-r@1.3.0+fold@1'
  static_reads   TEXT NOT NULL,              -- JSON 数组：常量折叠后的项目内读取路径
  static_writes  TEXT NOT NULL               -- JSON 数组：常量折叠后的项目内写出路径
);

-- 4. 项目笔记双哈希结论出生账本（抗行号平移 + 防文字润色洗白过期告警）
CREATE TABLE IF NOT EXISTS claim_birth_ledger (
  anchor_hash      TEXT PRIMARY KEY,         -- 8-16 hex: 章节键 + 去数值核心词干 + 主引用文件
  line_key         TEXT NOT NULL,
  substantive_sig  TEXT NOT NULL,            -- SHA-256(排序引用路径 + 定量数值序列)
  first_born_step  TEXT,                     -- 首次写入该结论的步骤 ID (s:...)
  first_born_at    TEXT NOT NULL,
  substantive_step TEXT,                     -- 最近一次实质修改数值或引用文件的步骤 ID
  substantive_at   TEXT NOT NULL,            -- 判定 staleFiles 的真实基准时间戳
  bound_resources  TEXT NOT NULL,            -- JSON: 实质更新时刻各引用文件的 { id, version }
  quote_selector   TEXT NOT NULL             -- JSON: W3C TextQuoteSelector { exact, prefix, suffix }
);
```

### 4.2 算法重建一：三门控工作线归并与显式 `Talk` 层（`src/graph/clustering.ts`）

对所有未通过 `project-notes.md` 二级标题 `<!-- rho:session <id> -->` 显式绑定的松散会话，废除原无条件并查集，按顺序执行三道门控：

1. **门控一：并发落盘窗口（`settleMs = 2500ms`）交叉消歧**
   - 若会话 $C_A$ 的步骤 $S_A$ 对文件 $p$ 仅有 `basis = "observed"` 的磁盘时间窗观察边，而在重叠窗口 $[t_{\text{start}}(S_A), t_{\text{end}}(S_A) + 2500\text{ ms}]$ 内，另一并行会话 $C_B$ 的步骤 $S_B$ 对同一文件 $p$ 持有更高确定性的写入证据（`basis = "reported"`，或 $S_B$ 运行单元的 `observedFiles` / 运行脚本的 `script_ast_lineage.static_writes` 明确包含 $p$），则将 $S_A$ 对 $p$ 的触达降级为 `verb = "concurrent_changed"` 且 `makes = false`，阻断并发污染。
2. **门控二与门控三：主写入质量重叠度 + 业务上下文 Jaccard 双阈值**
   - 剔除非归并元数据文件（`project-notes.md`、`README*`、`CHANGELOG*`、`LICENSE*`、锁文件与环境配置 `.gitignore`/`renv.lock`/`requirements*.txt`/`pyproject.toml`/`uv.lock`/`environment*.yml`/`Dockerfile`/`Makefile`、以及 `.claude/**`/`AGENTS.md`/`CLAUDE.md`）。
   - 对会话 $C_i$ 产出的每个业务文件 $p \in P_i$，按操作角色赋基础权重 $r(C_i, p)$：新建或完整写出数据/图形产物为 `1.0`，修改分析脚本为 `0.85`，微幅局部补丁为 `0.30`；若路径命中通用辅助/配置特征（含 `utils`、`helpers`、`common`、`theme`、`config`、`params` 或后缀 `.yaml`/`.yml`/`.toml`/`.json`），乘以基础设施惩罚系数 $\gamma(p) = 0.15$（其余核心业务文件 $\gamma(p) = 1.0$），得有效写入质量 $w(C_i, p) = r(C_i, p)\cdot\gamma(p)$。
   - 令 $U_i$ 为会话 $C_i$ 触达过的所有非配置业务文件全集（含读取的数据表、运行的脚本与产出的结果）。仅当同时满足以下两式时才合并 $C_i$ 与 $C_j$：
     $$\text{Overlap}_w(C_i, C_j) = \frac{\sum_{p \in P_i \cap P_j} \min\bigl(w(C_i, p), w(C_j, p)\bigr)}{\min\bigl(\sum_{p \in P_i} w(C_i, p), \sum_{p \in P_j} w(C_j, p)\bigr)} \ge 0.45, \qquad J_{\text{ctx}}(C_i, C_j) = \frac{|U_i \cap U_j|}{|U_i \cup U_j|} \ge 0.25$$
   - 未达合并阈值但存在上下游文件读写承接的会话保持为独立工作线，自动生成跨线依赖边 `flows`。
3. **显式插入 `Talk` (`t:<convId>`) 树节点**：
   - 将 `WorkNode['level']` 扩展为 `'workspace' | 'line' | 'talk' | 'ask' | 'activity' | 'step'`；当一条 `line` 聚合了 $\ge 2$ 个会话时，`line.children` 指向按开始时间排序的 `t:<convId>` 节点，`talk.children` 再指向各自的 `a:<convId>/<msgId>`，彻底消除展开单条工作线出现五六十条消息长列的现象。

### 4.3 算法重建二：`mdast` 双哈希结论出生账本（`src/graph/notes-ledger.ts`）

1. **AST 精确提取**：使用 `unified().use(remarkParse).use(remarkGfm)` 解析 `project-notes.md`（共享未保存缓冲区优先，磁盘次之），提取各章节下的 `finding` 与 `choice`（含嵌套 `alternatives`）、起止字节偏移与当前行号。
2. **双哈希分离**：
   - **身份锚点 `anchorHash`（决定稳定 `claimId = c:<lineKey>:<8-hex>`）**：由 `章节标识 + 剥离所有数字与标点空白后的语义词干 + 主引用文件路径` 计算摘要，同时保存前后各 32 字符的 W3C `TextQuoteSelector`（`{ exact, prefix, suffix }`）。若用户大幅润色措辞导致词干变化，通过“同一章节内引用路径交集非空 + `TextQuoteSelector` 模糊匹配度 $\ge 0.75$”自动继承原账本条目，行号增删实现 **0 ID 漂移**。
   - **实质内容签名 `substantiveSig`（决定 `substantive_at` 与过期判定基准）**：仅提取结论文本中的**有序定量数值序列**（整数、小数、科学计数法、百分比、`p`/`FDR` 阈值）与**排序后的引用文件路径集合**计算 SHA-256。
     - 仅修改错别字、标点或措辞风格 → `substantiveSig` 不变 → 保留账本中原有的 `substantive_at` 与 `bound_resources` → 此前已被重跑覆盖的底层文件**继续触发 `staleFiles` 告警**（静默假新鲜率降至 `0%`）；
     - 实质更新统计数字或引用文件 → `substantiveSig` 改变 → 更新 `substantive_at`、`substantive_step` 并重新绑定当前最新资源快照 `bound_resources`。
3. **零 I/O 致变步骤直指（`changedByStep`）**：当检测到某引用文件的当前快照或磁盘修改时间晚于 `substantive_at` 时，直接在内存图谱的 `touches` 索引中查找 `at > substantive_at && makes == true` 的最新步骤 ID、标题与时间，填入 `staleFiles[].changedByStep`，省去 Agent 二次翻找日志的开销。

### 4.4 算法重建三：WASM Tree-Sitter 过程内路径常量折叠（`src/graph/ast-lineage.ts`）

针对行为图中存在 `runs` 边的 R / Python 脚本（优先读取执行时刻捕获的快照字节，按 `content_sha256` 查写 `script_ast_lineage` 表）：
1. 用 `web-tree-sitter` 加载 `tree-sitter-r` v1.3.0 或 `tree-sitter-python` `.wasm` 构建容错具体语法树（局部语法未写完时仍可解析其余语句）；
2. 在模块顶层与同一函数作用域内收集纯字符串常量赋值（如 `RAW_DIR <- "data/raw"`、`OUT_DIR = Path("results/v2")`——不再受限于“变量值本身必须带文件后缀”的旧限制！）；
3. 对路径拼接表达式执行一趟过程内常量折叠：
   - **R**：`file.path(...)`、`paste0(...)`、`paste(..., sep = "/")`、`here::here(...)`、` glue::glue(...)`（纯常量占位符）；
   - **Python**：`os.path.join(...)`、`pathlib.Path(...) / ...`、`.joinpath(...)`、以及仅含已解析字符串常量的 `f"{RAW_DIR}/counts.csv"`；
4. 若折叠后的路径位于项目作用域内，且对应磁盘现有文件或历史曾捕获过的文件，则按外层读写算子（涵盖 `fread`/`fwrite`、`read_*`/`write_*`、`vroom`、`arrow`/`parquet`、`readRDS`/`saveRDS`、`ggsave`、`polars`、`duckdb`、`h5py`、`open` 等）向该运行步骤注入 `verb: "named"`（或写出提示）、`basis: "named"`、`source: "script-ast"`、`makes: false` 边；对依赖循环变量或外部参数输入的动态路径保持诚实留白。

---

## 5. `graph.read` v2.0 协议与双轨首跳工作流规约

### 5.1 扁平 8 参数契约与不透明游标分页

移除易产生跨模型严格模式摩擦的复杂联合结构，固定为 **8 个顶层扁平标量参数**（`offset` 升级为绑定图谱快照摘要的不透明 `cursor`）：
- `mode`：`["overview", "node", "support", "search"]`（省略时按 `nodeId -> node`、`claimId/path -> support`、`query -> search`、否则 `overview` 自动推断）
- `nodeId`：展开任意层节点（`w`、`l:...`、`t:...`、`a:...`、`v:...`、`s:...`）
- `claimId`：双哈希稳定结论 ID（如 `c:l:c2:9f3b1a04`）
- `path`：项目相对路径或 `@<sourceId>/...`
- `query`：中英文关键词、代码符号或文件子串（走 `MiniSearch` BM25+ 与 FTS5 `trigram` 双擎）
- `before`：ISO-8601 历史时间截断面
- `limit`：`1..200`（默认 `50`）
- `cursor`：上一页返回的 `nextCursor`

**高信噪比双格式输出**：
- `structuredContent`：严格通过 `outputSchema` 校验的结构化 JSON，含 `staleFiles[].changedByStep`、`sources`、`omitted` 及标准资源链接 `rho://resources/<id>/versions/<version>`；
- `TextContent`：同步附带借鉴 LocAgent 的紧凑树状拓扑摘要（以缩进与显式流向箭头 `──▶` 表达工作线 `flows`、过期结论与支撑步骤链），降低模型多跳因果推理的 Token 消耗。

### 5.2 确定性首跳推送（`rho graph digest`）+ 按需技能拉取

1. **新增只读 CLI 子命令 `rho graph digest [--project FOLDER] [--max-tokens 350] [--json]`**：
   - 直接读取项目的 `.rho/cache/work-graph.sqlite`（必要时做毫秒级增量尾读同步，绝不启动任何计算运行时，耗时控制在 `10–25 ms`）；
   - 输出 $\le 350$ Tokens 的 `<rho_work_state_digest>` 态势卡：仅列出活跃工作线及跨线流向、所有 `staleFiles` 非空的过期结论 ID + `changedByStep`、以及最近处于 `failed` 或 `unknown` 状态的步骤 ID 与一行建议调用（如 `graph.read({ claimId: "c:..." })`）。
2. **分宿主无侵入接入（严守不擅自污染用户 Git 追踪文件原则）**：
   - **Rho 内置启动的 Claude Code 会话**：通过 `claude-plugin.ts` 生成的临时 `--plugin-dir` 自动注入 `SessionStart` 钩子；
   - **Rho 内置与中继的 ACP 会话（Codex / OpenCode / Harness / Hermes 等）**：在会话建立或恢复时向系统上下文追加 `<rho_work_state_digest>`；
   - **外部独立启动的客户端**：`rho connect` 在打印连接指引时给出可选的本地非追踪 `.claude/settings.local.json` `SessionStart` 钩子配置片段，并在 `.rho/README.md` 置顶提示 `rho graph digest`，同时通过 MCP SEP-2640 暴露 `skill://rho/layered-work-graph/SKILL.md`。

---

## 6. 四阶段渐进式实施计划与量化退出门禁

每一阶段完成后必须跑通对应检查集并满足量化退出判据，方可推进下一阶段；涉及跨仓库修改时，严格执行 **`../Rho-plugins` 先提交测试 → `Rho` 更新引用版本 → 联调验收** 的批次纪律。

### 阶段 0：依赖安全锁与四平台离线打包预检（第 1–2 天）
- **工程任务**：
  1. 在 `Rho` 中引入 `better-sqlite3@^13.2.0`、`graphology@^0.26.0`、`graphology-types`、`minisearch@^7.2.0`、`web-tree-sitter@0.27.2`（及 R v1.3.0 / Python `.wasm` 语法包）、`unified@^11`、`remark-parse@^11`、`remark-gfm@^4.0.1`；
  2. 适配 `scripts/pack-local.mjs` 与 `scripts/prune-bundled.mjs`：置入四平台 N-API `better_sqlite3.node` 预编译校验与 `.wasm` 文件保留检查；
  3. 编写启动期 SQLite 安全基线断言（强制 `sqlite_version() >= 3.54.0`）与 `.rho/cache/work-graph.sqlite` 路径封闭断言。
- **退出门禁**：`npm run build`、`npm run check:contracts` 与本地 `pack:local`（`--ignore-scripts` 离线安装冒烟）全部通过，内置 SQLite 版本确认为 `3.54.1+`。

### 阶段 1：派生 SQLite L1 底座与服务端同源 `graph.read` 闭环（第 1–2 周）
- **工程任务**：
  1. **`../Rho-plugins`（`plugin-agent`）**：实装外部 JSONL `inode + byte_offset` 增量尾读、轨迹去噪、前置路径根集过滤与高熵密钥脱敏；
  2. **`Rho`（`src/graph/`）**：落地 `.rho/cache/work-graph.sqlite`（`session_cursors`、`normalized_turns`）、L2 `graphology` 热图与 `MiniSearch` 中英/代码混合索引；**本阶段暂保持既有 v1 五层折叠与笔记规则不变**，上线 `/api/v2/graph.read` 四模式与 Wire-Schema 归一化器。
- **退出门禁**：
  - **100% 同源对齐**：在 PA14（5 会话 / 237 步）与 16 会话（3,951 步）真实记录上，服务端输出的工作线、活动、步骤及 `claims` 计数与现行浏览器端逐项完全一致；
  - **安全与零副作用**：冷态调用全部四模式零进程唤醒；注入越界路径、`.rho`/`.git` 与模拟 API Key 确认 0 泄露；删掉 `work-graph.sqlite` 后下次调用自动无损重建；
  - **性能指标**：16 会话项目模拟进程重启恢复 **$< 40\text{ ms}$**，80 会话（30,000 步）合成基准冷恢复 **$< 150\text{ ms}$**，L2 命中查询 **$< 5\text{ ms}$**；中文双字词（如“表型”“聚类”“收缩”）与短缩写（“QC”）`mode=search` 准确召回。

### 阶段 2：三大算法重建与内核/AST 三级溯源贯通（第 3–4 周）
- **工程任务**：
  1. **`../Rho-plugins`（`plugin-kernel`）**：拆分静态命名文件与运行时观察文件，上线 R（`fread`/`readr`/`vroom`/`arrow`/`readxl`/`readRDS`）与 Python（`sys.addaudithook` 禁 `logging` + `polars`/`pyarrow`/`duckdb`/`h5py`）运行时 I/O 捕获钩子；
  2. **`Rho`（`src/graph/`）**：
     - 切换为**三门控工作线归并算法**（2.5s 并发落盘消歧 + $\text{Overlap}_w \ge 0.45$ + $J_{\text{ctx}} \ge 0.25$）并正式插入 **`Talk` (`t:<convId>`)** 可展开节点层；
     - 上线 **`mdast` + `claim_birth_ledger` 双哈希结论账本**（`anchorHash` + `TextQuoteSelector` + `substantiveSig`）与 `staleFiles[].changedByStep`；
     - 上线 **`web-tree-sitter` R/Python 路径常量折叠分析器**（写 `script_ast_lineage` 表）。
- **退出门禁**：
  - **聚类保真度**：50 组随机种子 24 会话多课题合成基准 **ARI $\ge 0.98$**；16 会话真实项目中的“13 会话巨型工作线”准确拆回各独立子课题，跨课题共享中间表通过 `flows` 正确连接；
  - **假新鲜清零**：在 180 次笔记保存演进回归集（顶部插入 15 行待办 + 50% 过期结论微调标点/错字）上，**`claimId` 存活率 = 100%**，**真实过期结论召回率 = 100%**，**静默假新鲜误报率 = 0%**；
  - **溯源穿透**：包含 `DATA_DIR <- "data/raw"; fread(file.path(DATA_DIR, "counts.csv"))` 及 `polars.scan_parquet(Path(DIR) / "x.parquet")` 的分析链，`support` 100% 穿透至 `data/` 原始输入文件，且 `observed` 与 `named` 证据基底零混淆。

### 阶段 3：浏览器同源切换、双轨首跳钩子与跨网关严格模式集成（第 5 周）
- **工程任务**：
  1. **`../Rho-plugins`（`plugin-agent`）**：上线 `claude-plugin.ts` `SessionStart` 钩子、ACP `systemPrompt` 态势卡追加、`mcp.ts` 直通工具 `rho_graph_read` 与 SEP-2640 `skills/list` & `skills/get`；
  2. **`Rho`（`web/` & `src/`）**：
     - 改造 `web/graph.tsx`、`web/overview.tsx` 与 `src/layers-layout.ts` 直接消费服务端同源图谱投影与 SSE 变更失效事件，下线前端多路分页拉取钩子，适配 `Talk` 节点展开与 `TextQuoteSelector` 笔记高亮跳转；
     - 发布 `rho graph digest --max-tokens 350` CLI 命令与 `rho connect` 可选钩子模板。
- **退出门禁**：
  - **前端多视口实测**：真实 Chrome 下打开图谱页初始请求从数十次收敛为 1 次；通过 `rho-screen-check` 与 `npm run acceptance:graph` 在 **1440 / 1024 / 768 / 390 CSS px** 四种宽度下逐屏人工复核截图（画布缩放、展开连线下沉、时间轴联动与回放零退化）；
  - **跨网关兼容性**：`Wire-Schema` 通过 Claude 严格模式、OpenAI `strict: true`、Gemini 函数调用与 DeepSeek 工具调用实测校验，`rho graph digest` 热态耗时 **$\le 25\text{ ms}$**。

### 阶段 4：异常边界硬化与 144 轮四臂配对消融验收（第 6–7 周）
- **工程任务**：
  1. **异常故障硬化回归**：注入半行截断损坏的外部 JSONL、不可读早期笔记快照、$> 64\text{ KiB}$ 标准错误输出、`> 200` 子节点 `cursor` 翻页及并发读写压力，验证局部损坏源绝不中断整体建图、`sources` / `omitted` 缺口计数准确、绝不伪造 `written` 归属；
  2. **144 轮四臂区组消融评估（扩展 `scripts/agent-trials.mjs`）**：
     - **12 个跨领域快照区组（Blocks）**：覆盖两大任务族（结果变化溯源与方法复核；中断/报错/`unknown` 状态恢复续接）× 四类单变量边界事件（会话硬切换、并发重跑致结论失步、部分产出报错、缺失回执 `unknown` 状态），融合 PA14 多组学 RNA-seq、环境统计分析、BLADE 多路径建模与 BixBench 生信胶囊现场；
     - **四臂阶梯对照**（每区组 × 4 臂 × 3 独立随机种子 = **每臂 36 次、全矩阵 144 条完整运行档案**）：
       - `B0 (Rho-ablation)`：无 `graph.read`、无交接摘要；
       - `B1 (Structured-Handoff)`：无 `graph.read`，提供前序会话按 `claude-progress.txt` / `HANDOFF.md` 规范留下的结构化进度文档；
       - `B2 (Rho-Graph-Pull)`：开放 `graph.read` v2.0 + SEP-2640 Skill，关闭 `SessionStart` 自动态势卡推送；
       - `B3 (Rho-Graph-Symmetric)`：开放 `graph.read` v2.0 + SEP-2640 Skill + `SessionStart` `<rho_work_state_digest>`（$\le 350$ Tokens）。
- **最终定型门禁**：
  - 在 36 对配对区组上，`B3` 相比 `B0` 与行业强基线 `B1` 在主效应指标（续接成功率、当前版本识别率、变更理由准确率、证据完整度、恢复成功率，采用配对精确 McNemar 检验）与过程重建指标（首次实质正确动作前的只读探索步数与耗时，采用经 Holm-Bonferroni 多重校正的配对精确 Wilcoxon 符号秩检验）上取得统计显著的正向改善；
  - 科学护栏指标（独立领域脚本校验通过率、分析可复现性、无依据主张率、不确定性保留率）实现**零退化**；
  - 将全部实验记录、参数配置与残余限制同步归档至项目状态文档。

---

## 7. 启动阶段 0/1 前待确认的三项工程决策

在正式动手修改代码前，建议确认以下三项具体工程取舍：

1. **SQLite 跨平台打包落地方式确认**：
   锁定 `better-sqlite3@^13.2.0`（内置 SQLite 3.54.1），由 `scripts/pack-local.mjs` 像打包四平台 `rho-core` 二进制一样，将 `darwin-arm64`、`linux-x64`、`linux-arm64`、`win32-x64` 四个平台的预编译 N-API `.node` 文件校验置入 `vendor/sqlite/<platform>/`（确保单 `.tgz` 离线 `--ignore-scripts` 安装零编译开箱即用）。是否同意按此方式进入阶段 0？
2. **MCP 工具暴露形态确认（直通 + 分层双兼容）**：
   在保留 `rho_call({ operation: "graph.read", ... })` 与 `rho tool call` 完全兼容的同时，是否在 `rho --mcp` 的顶层 `ListTools` 中同步暴露第 5 个轻量只读直通工具 `rho_graph_read`（省去首跳前 `rho_index -> rho_resolve` 两轮往返，并让各模型网关 Strict Schema 直接校验其 8 个扁平参数）？
3. **外部客户端 `SessionStart` 钩子的写入边界确认**：
   对 Rho 内部发起的会话默认启用 `<rho_work_state_digest>` 自动注入；对外部终端独立运行的 Claude Code / Codex，为遵守“不静默篡改用户受 Git 追踪配置文件”的原则，仅在 `rho connect` 时提示或按显式标志（如 `rho connect --with-hook`）写入非追踪的 `.claude/settings.local.json`。这一边界是否符合预期？
