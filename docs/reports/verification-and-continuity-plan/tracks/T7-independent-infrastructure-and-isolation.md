# T7 · 独立基础设施侧轨：macOS 短 Unix Socket 修复与远期受控执行隔离

> 返回总纲：[README.md](../README.md) · 并行调度：[PARALLEL-DAG.md](../PARALLEL-DAG.md)  
> 包含工作包：[WP-03](../cards/WP-03-short-unix-socket-bridge.md)（Wave 0 独立侧轨） · [WP-19](../cards/WP-19-execution-isolation-and-persistent-edges-rnd.md)（Deferred 门禁立项）

---

## 1. 为什么要与上层核对及界面主线彻底解耦

方案一与方案二中各有两项容易“绑架主线工期或做出虚假安全承诺”的工作：
1. **macOS Unix Domain Socket 103 字节路径上限**：深层目录或长中文/UUID 项目路径下，`<projectRoot>/.rho/host.sock` 极易超过 macOS `SUN_LEN`（103 字节，含结尾 NUL 为 104 字节）导致 `rho-core serve` 绑定失败。这是纯粹的 `Rho-core` + `Rho/src/bridge.ts` 传输底座问题，不应与上层表格对比或图谱核对混绑。
2. **受控执行隔离（“沙盒试跑”）与跨工作线持久化论证边**：
   - 在没有真正攻克 CoW 工作树、绝对路径写拦截、子进程组回收、远程 SSH/Hoploom 会话语义与崩溃清理前，任何 UI 上的“沙盒试跑 / 零磁盘副作用”按钮都是**误导性虚假承诺**（违反 [Development](../../../DEVELOPMENT.md) 中 *Misleading* 最高优先级禁令）；
   - 在 `WP-18` 尚未证明 ≥ 2 个真实异构项目存在“现有笔记 + 便签锚点无法重建跨线前提”之前，提前冻结持久化论证边协议违反 Stage 4 复用门禁。

---

## 2. 工作包工程规约

### 2.1 `WP-03`：macOS / POSIX 短 Unix Socket 路径协同修复（Wave 0 独立侧轨）

- **跨仓责任边界**：
  - `../Rho-core`：[src/bin/rho-core/ipc_unix.rs](../../../../../Rho-core/src/bin/rho-core/ipc_unix.rs)、[host.rs](../../../../../Rho-core/src/bin/rho-core/host.rs)、[client.rs](../../../../../Rho-core/src/bin/rho-core/client.rs)（阅读 `Rho-core/AGENTS.md` 后实施）；
  - `Rho`：[src/bridge.ts](../../../../src/bridge.ts)、[src/processes.ts](../../../../src/processes.ts)（严格遵循 [Execution bridge](../../../EXECUTION.md)）。
- **设计要点**：
  - 当 `state_dir/host.sock` 字节长度接近或超过 POSIX `sockaddr_un.sun_path` 安全阈值（macOS `<= 103 B`）时，`Rho-core` 在当前用户专属短运行时目录（权限 `0700`，按 `state_dir` 规范化真实路径哈希命名）绑定实际 Unix Socket，并在 `state_dir` 内持久化受存储锁保护的端点元数据记录（且在 `ready` JSON 行与 `capability` 探测命令中透明解析）；
  - 短路径直连继续兼容原有 `state_dir/host.sock`，零破坏既有单包测试；
  - `Rho/src/bridge.ts` 启动前 `capability` 探测、已有 Host 领养（绝不替换或强杀非自身启动的 Host）、断线按原请求身份 `lookup` 恢复、以及自身启动子进程的退出清理与孤儿进程诊断（`processes.ts`）保持 100% 语义一致；
  - **并发铁律**：在 `Rho-core` 运行 `cargo build` 或 `cargo test` 时**严格串行执行**，绝不与其他 Cargo 任务并发。

### 2.2 `WP-19`：受控执行隔离环境 & 跨工作线持久化条件引用边（`deferred` · 独立准入门禁）

本包默认处于 **`deferred`（暂缓/门禁等待）** 状态，不阻塞 `Wave 0`–`Wave 4` 任何交付：

#### 子方向 19A：受控执行隔离环境（仅在全部 5 项前置条件攻克后才允许向 UI/Agent 暴露“隔离试跑”）
1. **工作区文件系统隔离**：基于 APFS `clonefile` / Btrfs CoW / 临时受管 Git Worktree 建立一次性可写副本，保护主项目目录与 `.rho/` 状态；
2. **路径逃逸防护**：检测或限制脚本对工作区外绝对路径与父目录符号链接的写入（同时在文档中诚实声明：无 OS 级容器时原生 R/Python 仍持有宿主 OS 权限，不伪称安全沙箱）；
3. **进程树完整回收**：超时、取消或崩溃时按进程组/Job Object 完整清理派生子进程；
4. **远程执行位置语义**：明确 Hoploom / SSH / Slurm 远程环境下的隔离试跑拒绝或远端临时目录协议，禁止静默回退到本机执行；
5. **异常恢复清道夫**：服务崩溃重启后自动识别并回收残留临时副本，不污染正式账本。

#### 子方向 19B：跨工作线持久化条件引用边（准入前提：`WP-18` 实证触发）
- **唯一准入条件**：`WP-18` 在 ≥ 2 个不同领域的真实多工作线项目中反复观测到同一缺口（例如同一条适用前提同时支配两条独立工作线、需要单独撤销并在跨会话重启后精确恢复，且现有 `project-notes.md` + 锚定便签无法可靠重建）；
- **最小试做边界**：若触发准入，仅试做单一带 `{ source, scope, resourceVersions }` 的轻量条件引用记录，先用对照实验证明其消除了漏判，绝不借机恢复 V1 的全套 `insight.*` 论证数据库。
