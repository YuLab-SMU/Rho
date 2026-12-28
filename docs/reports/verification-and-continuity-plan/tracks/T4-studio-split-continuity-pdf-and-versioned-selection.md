# T4 · 工作台分栏选择连续性、PDF 原件页码核查与带版本聚焦追问

> 返回总纲：[README.md](../README.md) · 并行调度：[PARALLEL-DAG.md](../PARALLEL-DAG.md)  
> 包含工作包：[WP-02](../cards/WP-02-html-selection-reconnect-and-page-anchors.md)（Wave 0） · [WP-05](../cards/WP-05-table-focus-columns-and-sort-props.md)（Wave 1） · [WP-07](../cards/WP-07-studio-split-stability-and-pdf-page-routing.md)（Wave 1） · [WP-13](../cards/WP-13-overview-focus-preview-and-versioned-selection.md)（Wave 2）

---

## 1. 解决的真实操作断点（方案三实测复现）

1. **向右拆分后选择通道 `0/3` 断连 & 视图状态重置**：
   - 在真实 Rho WebUI 三轮独立项目测试中，分栏前选择加入草稿 `3/3` 成功，向右拆分后再次选择 **`0/3` 成功**（无未捕获异常）；同时安装版普通工作台分栏后表格筛选（`8 项中的 5 项`）与展开行被重置回默认态。
   - 双重根因：[plugins/html/src/ui.tsx](../../../../../Rho-plugins/plugins/html/src/ui.tsx) 以 `!selection` 限制重复接入，外层保留旧连接引用时直接忽略分栏重挂载后的新端口；且 [web/shell/regions.tsx](../../../../web/shell/regions.tsx) 布局调整采用先移除再追加 DOM 容器，触发 iframe / 视图完全重载。
2. **引文 `#page=4` 被剥离 & 超 8 MiB 原论文无法核查**：
   - [plugins/html/src/page.ts](../../../../../Rho-plugins/plugins/html/src/page.ts) 与 [plugins/markdown/src/render.ts](../../../../../Rho-plugins/plugins/markdown/src/render.ts) 解析项目路径时直接丢弃了 `#page=N` 片段；
   - 真实论文 PDF（如 `13.4 MiB`）超过活动捕获 `8 MiB` 上限，而阅读器仍尝试 `readWhole` 整文件读取，缺少明确的版本边界提示与本机阅读器降级入口。
3. **概览前 8 列被标识列占满 & 多选追问缺少来源版本绑定**：
   - 14 列主结果表在概览预览中只截前 8 列（全是 ID 和加权前诊断列，核心结果列被截掉）；改数据重跑后，“这五项”的追问缺少宿主核实的 `sourceDigests` 与分母口径，易发生新旧版本混答。

---

## 2. 四大工作包工程规约

### 2.1 `WP-02`：HTML 选择通道按代次重连 & Markdown/HTML 页码片段保留（Wave 0 · `Rho-plugins`）

1. **选择通道代次令牌生命周期（`plugins/html/src/ui.tsx`）**：
   - 移除僵死的单次 `!selection` 锁，按 `(viewId, windowId, pageGeneration, randomToken)` 管理私有 `MessagePort`；
   - 确认真实换页或容器重挂载时显式撤销旧连接并接受新代次端口；同一代次仅接入一次；旧代次迟到消息按令牌直接丢弃，绝不覆盖新选择；
   - 完整保留来源检查（Origin/CSP）、真实用户手势要求（纯粹阅读或合成点击不改动草稿）及回放只读限制。
2. **安全提取 `#page=N` 阅读位置（`plugins/html/src/page.ts`, `plugins/markdown/src/render.ts`）**：
   - 将相对路径与正整数页码 `{ path, page?: number }` 拆开传递给宿主打开动作；文件路径继续走严格的项目根封闭与真实路径（禁符号链接越界）校验，页码仅作为受控阅读定位参数。

### 2.2 `WP-07`：工作台分栏免重载搬移、有限阅读状态恢复与 PDF 原件核查路由（Wave 1 · `Rho`）

1. **减少不必要的容器卸载重载（`web/shell/regions.tsx`, `web/shell/process-views.tsx`）**：
   - 在分栏/移动面板且新旧容器均保持文档连接时，检测并使用原子 DOM 搬移（`moveBefore` 可用且满足同文档前置条件时优先，否则走稳定 Portal Host 挂载路径），兼顾隐藏、关闭、键盘焦点、输入法（IME）与 CodeMirror 未保存缓冲区。
2. **重载兜底的有限阅读状态恢复（`web/studio-panel.tsx`, `web/entries/selection.ts`）**：
   - 对确实需要重新挂载的场景，按 `(projectId, viewId, docVersion, sourceVersion)` 有界缓存已声明的筛选、排序、展开项与滚动位置（LRU 上限，防内存泄漏）；
   - **安全红线**：状态恢复绝不模拟点击、绝不自动向草稿附加选择或自动发送消息、绝不覆盖用户已输入的未发送草稿。
3. **PDF 受控页码跳转与超限原件核查（`web/shell-routes.ts`, `web/entries/media.tsx`, `web/entries/pdf-page.tsx`）**：
   - 新打开或切换到已打开的 PDF 视图均响应目标 `page`；页码越界、原件换版或出版页码（如 1275 页）与 PDF 物理页序（第 4 页）缺少映射时明确说明并允许在完整文档查找；
   - **大文件分级边界**：
     - 已有可读留存快照：打开留存版本并显示版本身份，避免静默切换为磁盘新版；
     - 超过应用内预览字节预算（`8 MiB`）：保持现有内存保护预算不盲目放大 `readWhole`；在本机桌面/本地浏览器（`browser:local`）提供由人点击的系统阅读器打开入口并保留文件名与目标页提示（远程/纯浏览器环境诚实说明限制，绝不假装已在本机打开）；读取操作零执行环境唤醒。

### 2.3 `WP-05` & `WP-13`：非破坏性 `focusColumns` 聚焦预览与 `sourceDigests` 多选追问（Wave 1 & Wave 2）

- **`WP-05`（`Rho-plugins/plugins/tables`）**：
  - 为 `TableView` 增加可选视图属性 `focusColumns?: string[]` 与 `sort`；不改原始 CSV/TSV 文件、不把任何领域列名写进通用组件；
  - 界面明示当前聚焦列数（如 `已聚焦 6 / 14 列`）、筛选与排序状态，提供一键“恢复全部列”；仅有样本页时禁止冒充全表排序；新版本缺列时保留原表并提示重新选择。
- **`WP-13`（`Rho` `web/previews.ts`, `web/entries/tables.tsx`, `src/ui-context.ts`）**：
  - 让 `Overview` 主表预览与工作台 `TableView` 共用同一份视图列选择，预览缓存按 `(resourceVersion, focusColumns, sort)` 隔离；
  - 在实时对话多选通道 `panelSelection` 中附加**由宿主核实**的 `sourceDigests`（页面自报标签仅作普通数据，不作版本真值）、当前筛选与分母口径（如“8 项中的 5 项，切换只看未达标不把分母 5/8 篡改为 5/5”）；
  - **资源预算与超限行为**：严格执行最多 `64` 项、每项 `<= 320` 字符、筛选 `<= 240` 字符、含 `sourceDigests` 总计 `<= 8 KiB` 上限；**超限时保留原草稿并提示缩小选择范围，严禁静默截断**；发送前复查版本，旧版不可得时明示缺口，禁止 Agent 对着新版盲猜旧选择。

---

## 3. 验收门禁汇总

- **分栏连续性回归**（`WP-02` + `WP-07`）：在 `test/studio-follow.test.mjs` 扩展真实分栏回归——“选甲 → 清空 → 向右拆分 → 选乙 → 草稿仅出现乙（`3/3` 成功）”，同时验证筛选行数、统计分母、展开项与迟到旧端口拒收。
- **PDF 页码与超限核查**（`WP-02` + `WP-07`）：小 PDF 从 Markdown 与 HTML 点击 `#page=4` 精准定位第 4 页（含已打开阅读器跳转与越界页提示）；`> 8 MiB` PDF（13.4 MiB 级）保持内存预算不崩溃并正确呈现留存身份与本机打开引导。
- **聚焦列与多选版本门禁**（`WP-05` + `WP-13`）：14 列结果表在概览与工作台一致呈现指定焦点结果列；`> 8 KiB` 或 `> 64` 项多选零静默截断；改 CSV 重跑后旧选择明确提示版本差异。
