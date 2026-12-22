# 存储设计

[返回总览](README.md)

这份设计对应[第 4 步](02-steps.md#第-4-步统一存储)。标为草案的部分，等第一批记录真正接入后再定。

## 范围

- 每个项目一个 SQLite 数据库，放在项目的 `.rho/` 里，记录仍随项目文件夹走。
- 项目文件夹必须在本地磁盘上。SQLite 的 WAL 模式要求所有进程在同一台机器上，网络盘不满足。
- 只有 Rho 服务写数据库。命令行直接读项目时，用只读方式打开。
- 文件内容、图和检查点仍是普通文件。`project-notes.md` 等项目文件不变。
- 数据库只存 Rho 自己的记录。Core 继续用它自己的数据库。

## 位置和设置

数据库放在单独的子文件夹里，例如 `.rho/db/`，名字在实现时定。这样主文件和它的日志文件总在一起。文件权限和现在的记录一样，只有本人能读写。

设置沿用 Core 已经在用的一套（`Rho-core/src/store.rs`）：

| 设置 | 作用 |
| --- | --- |
| `journal_mode=WAL` | 写入时不挡住读取 |
| `synchronous=FULL`、`fullfsync=ON` | 提交返回前，数据已经落盘 |
| `foreign_keys=ON` | 检查记录之间的引用 |
| `trusted_schema=OFF` | 数据库文件里定义的触发器和视图，不能调用可能有害的函数 |
| `wal_autocheckpoint=256` | 日志到 256 页就并回主文件 |
| `auto_vacuum=INCREMENTAL` | 删除记录后可以逐步收回空间，必须在建表之前设置 |

## 写入

### 单独的写入线程

`node:sqlite` 提交时，会占住所在的线程，直到磁盘确认。现在的 JSON 写入等磁盘时不占主线程，所以如果直接在主线程上提交，磁盘一慢，整个服务都会停住，比现在更差。

因此每个打开的项目有一个写入线程，由它按顺序提交。请求仍然等提交确认后才返回。

### 提交是一份数据

写入在另一个线程里进行，所以不能传入一段在事务里执行的代码。主线程先算好要改什么，把整份改动交给写入线程，写入线程在同一个事务里核对版本并写入：

```ts
// 草案：第二个使用者（Notebook 索引）接入时，再放进 plugin-contracts。
interface StoreCommit {
  owner: string;                                                  // 'rho' 或插件名，只能改自己的记录
  expected: { kind: string; id: string; version: number | null }[]; // null 表示应该还不存在
  changes: { kind: string; id: string; parent?: string; body: unknown | null }[]; // null 表示删除
  events: { type: string; subject: string; principal?: string }[];
  receipt?: { changeId: string; digest: string; result: unknown };
  waitForDisk?: boolean;                                          // 默认 true
}
type StoreResult =
  | { state: 'committed'; cursor: number }
  | { state: 'repeated'; result: unknown }                        // 同一个 changeId 已经提交过
  | { state: 'conflict'; changeId: string }                       // 同一个 changeId，内容不同
  | { state: 'stale'; records: { kind: string; id: string }[] };  // 版本对不上的记录
```

- 除了 `committed`，其他结果都没有写入任何内容。
- 事件序号在事务里分配，通知在提交之后才发出，所以不会通知一个没有写成的改动。
- 同一个 `changeId` 再次提交时，返回原来的回执，不重做。
- 数据库先由 Rho 内部的活动和事件使用。Notebook 索引接入时，接口公开给内置插件。第三方插件没有存储接口，这次也不加。

### 两档落盘

| 档次 | 用在哪里 | 崩溃和断电的后果 |
| --- | --- | --- |
| 等磁盘确认（默认） | 除 Agent 读取活动以外的全部记录 | 已返回的都不丢 |
| 不等磁盘 | 只用于 Agent 的读取活动 | Rho 崩溃不丢，断电可能丢最后几条 |

现在 Agent 每读一次文件都要做 4 次 fsync，第二档就是为它设的。

### 表结构（草案）

```sql
CREATE TABLE record (
  seq     INTEGER PRIMARY KEY,  -- 按插入顺序排列
  owner   TEXT NOT NULL,
  kind    TEXT NOT NULL,
  id      TEXT NOT NULL,
  parent  TEXT,                 -- 例如一个回合所属的会话
  version INTEGER NOT NULL,
  body    TEXT NOT NULL,        -- JSON，格式由 owner 负责
  UNIQUE (owner, kind, id)
);
CREATE TABLE event (
  cursor INTEGER PRIMARY KEY, type TEXT, subject TEXT, principal TEXT, at TEXT
);
CREATE TABLE receipt (
  owner TEXT, change_id TEXT, digest TEXT, result TEXT, at TEXT,
  PRIMARY KEY (owner, change_id)
);
```

按插入顺序排列、另建编号索引，是实测里写盘最少的办法。直接用随机编号当行的顺序，每次提交要写 80 KB，这种布局是 46 KB。

## 读取

- 主线程用一个只读连接读取，不用排在写入后面。提交确认之后开始的读取，一定能看到这次提交。
- 命令行也用只读连接。在不能写项目文件夹的沙箱里，Rho 停止后普通的只读打开会失败，这时改用 SQLite 的 `immutable` 方式，实测可以读取。

## 上限

每个上限都可以配置，默认值在实现时按实测定。现有的保留上限（例如 `maxRetainedMetadataBytes`）先不变。

| 上限 | 保护什么 | 超过时 |
| --- | --- | --- |
| 等待写入的改动数量 | 主线程内存 | 新的写入立即失败，已经排队的照常提交 |
| 日志文件大小 | 磁盘空间、下次打开的时间 | 照常提交，并尽快并回主文件。被读取挡住时记下原因 |
| 单条记录大小 | 读写停顿 | 拒绝写入，说明应改存为文件 |
| 数据库大小 | 磁盘空间 | 拒绝新增，已有记录仍可读取和导出 |

## 打开和损坏

打开项目时依次检查，任何一项不通过就停下来说明原因。前三项只读取，不写任何文件：

1. 检查[占位文件](02-steps.md#05-认出新格式的项目)里的格式编号，当前版本要能读。
2. 确认项目在本地磁盘上。现有的 `localVolume()`（`src/graph/claims-ledger.ts`）不能直接用，它在 macOS 上会把 exFAT 外接盘也判为非本地。
3. SQLite 是 3.51.3 或更新，或者是带有同一修复的 3.50.7、3.44.6。更早的版本在 WAL 模式下可能损坏数据库。
4. 拿到项目锁。
5. 运行 `quick_check`，284 MB 的数据库用 0.09 秒。
6. 启动写入线程，打开只读连接。

发现损坏时停止写入，保留原文件，提示从最近的备份恢复。按 SHA-256 保存的文件版本、图和检查点不在数据库里，不受影响。

写入线程意外退出时，还没有返回的请求先按“结果未知”处理。重新打开数据库后，再按回执判断它们有没有提交。

## 哪些记录进数据库

`atomicJson` 和 `atomicBytes` 共有 116 处调用，按下表处理：

| 位置 | 进数据库 | 仍是文件 |
| --- | --- | --- |
| `.rho/rho/` | `events.json`、`activity.json`、`bindings.json`、`contexts/`、`previews.json`、`selection.json`、`capabilities.json`、`interactions.json`、`task-map.json`、`task-routing.json`、`presentation.json` 等界面状态、`notes-branches.json`、`claims-ledger.json`、`compositions/`、`operations/`、`conversations/`、证据导出的回执 | `workspace.json`、`restore-report.json`、`pre-restore/`、恢复日志、导出的文件夹 |
| `.rho/plugins/` | `documents/<id>.json` 和 `.base`、`annotations/state.json`、`resources.json`、`pending-snapshots.json`、`console/` 的命令和回执、`kernel/state.json`、`kernel/places.json`、`skills/changes.json`、`figures/<key>/f-*.json`、`agent/delivery.json`、`agent/native.json` | `snapshots/`、`restored/`、`comparisons/`、`kernel/outputs`、`kernel/plots`、检查点、`skills/versions/`、`console/<id>.log`、`console/terminal-output/`、R 库、`runs/` |
| 其他进程写的 | 无 | Notebook 监管进程的租约（`kernel/leases/`）、外部 Agent 的会话记录（`.rho/agent/`）、MCP 连接的 `mcp-intents-*` 和 `mcp-knowledge-*`、`.rho-agent/results/` |
| 服务级 | 无 | `principals.json`、`projects.json`、`removed-projects.json`、Agent 连接文件、Agent 设置、扩展状态 |

由其他进程写的记录必须留在文件里，因为只有服务能写数据库。服务级的文件不属于任何一个项目，数量少，也不随历史增长。

`workspace.restore` 要同时恢复文件和记录。先把文件写好，再用一次提交换掉数据库里的记录。文件部分仍用现在的恢复日志。

## 迁移

`rho migrate` 现在只搬动旧的服务文件夹（`src/foundation.ts` 的 `migrateLegacy`），不处理项目里的记录。第 4 步需要项目级的迁移，沿用它先预演、再核对、可回滚的方式。

### 四个阶段

四个阶段对应[第 4 步](02-steps.md#第-4-步统一存储)的 4.2 到 4.5，每个阶段用一个更高的格式编号：

| 移进数据库的记录 | 为什么排在这里 |
| --- | --- |
| 1. 活动和事件 | 只保留最近 256 条，丢了不影响结果，适合先检验写入线程。旧版 Rho 仍能打开项目，它会接着用旧文件。 |
| 2. Notebook 索引 | 写盘增长最明显，也是存储接口的第二个使用者。从这里起放置占位文件，`.rho/rho/` 里剩下的文件移到新文件夹。 |
| 3. 会话 | 长会话写盘最多。 |
| 4. 请求回执和其余记录 | 数量多，每种都要单独核对。做完后，各模块自己的多文件提交代码可以删除。 |

### 占位文件

放占位文件是为了挡住旧版本。我用已发布的 0.5.32 试过两种情况：

- 只把记录移走：它把项目当成空的打开，原有的 5 个单元格不见了，还写进了新记录。
- 在 `.rho/rho` 的位置放一个普通文件：试过的六种操作全部报错，记录没有变化。它只重写 `.rho/` 里的 `.ignore`、`.rgignore` 和 `README.md`。

占位文件挡不住旧版的只读命令，它们会悄悄少报记录，见 [0.5](02-steps.md#05-认出新格式的项目)。所以迁移完成后，还要检查 `PATH` 里的 `rho`，低于 0.5 所在的版本就提醒更新。

### 迁移一个项目

1. 拿到项目锁，列出要迁移的文件，记下大小和摘要，检查剩余空间。
2. 写进一个未完成的数据库，文件名和正式的不同。
3. 重新打开它，逐条读回，比较条数和摘要，再运行 `quick_check`。
4. 把日志并回主文件，改成正式的文件名。
5. 把原文件移到保留文件夹，不删除。
6. 放置占位文件，记下迁移完成。

中途停在任何一步，下次打开都能从磁盘上看出做到了哪里：

- **数据库还没有正式的文件名**：删掉重做。
- **有正式的数据库，原文件还没移走**：核对第 1 步记下的摘要。没有变化就接着做第 5 步，有变化就删掉数据库重做。
- **原文件已经移走，还没有占位文件**：接着做第 6 步。如果 `.rho/rho` 又成了文件夹，说明旧版本在中途打开过项目，这时停下来说明，不自动合并。

正在运行的 Notebook 会话不受影响，它们的文件不移动。

### 回滚

- **迁移后还没有新记录**：移走占位文件和数据库，把原文件放回去。
- **已经有新记录**：用导出命令写出旧格式。导出后用 0.5.32 打开，比较读到的内容。

## 测量结果

环境是 Apple 芯片的 macOS 虚拟机、Node 24.22.3 自带的 SQLite。写盘量取自系统对进程的统计，包含日志合并和文件系统开销，所以不能和[问题和证据](01-findings.md)里的数字直接比较。

写入一条约 1 KB 的记录，并确认落盘：

| 做法 | 已有 100 条 | 已有 1,000 条 | 已有 5,000 条 |
| --- | ---: | ---: | ---: |
| 整份重写 JSON：耗时 | 9.1 ms | 14.1 ms | 18.0 ms |
| SQLite：耗时 | 3.7 ms | 3.6 ms | 3.5 ms |
| 整份重写 JSON：写盘量 | 124 KB | 1,075 KB | 5,298 KB |
| SQLite：写盘量 | 32 KB | 35 KB | 39 KB |

耗时是 200 次写入的中位数，两种做法交替进行。已有 20 万条时，SQLite 每次写 56 KB。

每隔 10 ms 提交一次，两种做法交替进行，各 1,000 次：

| 在哪里提交 | 提交耗时的中位数 | 99% 的主线程停顿不超过 | 主线程最长停顿 |
| --- | ---: | ---: | ---: |
| 主线程 | 5.7 ms | 14.0 ms | 312 ms |
| 写入线程 | 6.2 ms | 2.1 ms | 10 ms |

其他测试：

| 测试 | 结果 |
| --- | --- |
| 随机时刻强制结束写入进程，120 次 | 已确认的 17,728 次提交全部还在，没有只写了一部分的提交 |
| 边写边逐个复制文件，40 次 | 18 份副本损坏 |
| 边写边用 `VACUUM INTO` 导出，40 次 | 没有损坏，这是 SQLite 自己的备份方式 |
| 边写边用 `cp -R` 复制，40 次 | 没有损坏，但 SQLite 不保证这样做安全 |
| 停止写入后只复制主文件，40 次 | 都缺最近的记录。先把日志并回主文件（6 ms），就都完整 |
| 284 MB 的数据库 | `quick_check` 0.09 秒，完整备份 0.3 秒 |

## 代价和应对

| 代价 | 应对 |
| --- | --- |
| 项目文件夹不能放在网络盘上 | 先发布一个只提醒的版本，之后打开时拒绝并说明原因，原有记录不动。把项目移到本地磁盘，网络盘上的数据用 `project.source.add` 接进来 |
| Rho 写入时逐个复制项目文件，副本可能损坏 | 写入停顿时把日志并回主文件，这之后的副本就是完整的。另外提供导出完整副本的命令。项目在云同步文件夹里时，打开时提醒 |
| 全部记录在一个文件里，损坏会影响整个项目 | 打开时检查。每天最多自动备份一次，保留份数可以配置，超过就删最旧的 |
| 升级后旧版 Rho 打不开项目 | 用占位文件挡住旧版本，保留原文件，并提供导出命令 |
| Node 最低版本提高 | 打开项目时检查实际的 SQLite 版本，不够就说明需要哪个 Node 版本 |

也可以保留 `better-sqlite3`：Node 最低版本不用提高，所有人用同一版 SQLite。但它在 glibc 低于 2.34 的 Linux 上无法加载。记录进了数据库以后，这意味着项目打不开，而不只是丢掉缓存。安装包也会继续多带约 8.7 MB。

## 还要写的故障测试

- 在每个写入点和迁移的每一步强制结束进程。
- 磁盘写满：事务应当回滚，请求返回失败，已有记录不变。
- 写入线程意外退出、数据库文件损坏、日志文件丢失。
- 两个服务同时打开同一个项目。
- 断电：在 Linux 上可以用 `dm-flakey` 或 `dm-log-writes` 模拟。
- Windows 上其他程序占用数据库文件，以及真实的云同步客户端。
