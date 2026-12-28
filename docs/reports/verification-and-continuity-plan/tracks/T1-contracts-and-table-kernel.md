# T1 · 同构数值语义契约与无副作用表画像/跃迁纯内核

> 返回总纲：[README.md](../README.md) · 并行调度：[PARALLEL-DAG.md](../PARALLEL-DAG.md)  
> 包含工作包：[WP-01](../cards/WP-01-isomorphic-numeric-semantics.md)（Wave 0） · [WP-04](../cards/WP-04-pure-table-profile-and-diff-kernel.md)（Wave 1）

---

## 1. 解决的系统性断层

1. **数值比较在四处各算各的**：
   - [note-update.ts](../../../../src/note-update.ts) 的 `decimal()` 仅接受纯十进制正则，把 `-0.0` 留为 `"-0"`（导致 PDAC 18 行假冲突），且完全拒绝科学计数法（`1.23e-08` 与 `1.23e-8` 退化为字符串硬比报错）；
   - [finding-check.ts](../../../../src/graph/finding-check.ts) 要求十进制字面完全相等，表格真实值 `0.0581428` 与笔记常规四舍五入值 `0.058` 直接判为 `conflict`；
   - [hash.ts](../../../../src/graph/hash.ts) 走 JS `Number()`，而 [tables/src/index.ts](../../../../../Rho-plugins/plugins/tables/src/index.ts) 走 IEEE-754 浮点。
2. **表格画像与对比分裂成三座孤岛**：
   - 冷读图谱 [table-profile.ts](../../../../src/graph/table-profile.ts) 做 4 MB 有界扫描算行数与候选单键，但完全没有列分布事实，也不算两版差异；
   - 后端 `data.compare`（[tables/src/index.ts](../../../../../Rho-plugins/plugins/tables/src/index.ts)）强制预注册实体键，且**每次调用都往 `.rho/plugins/comparisons/` 写盘并注册新资源**，只读图谱绝不能调用；
   - 前端 [ui-compare.tsx](../../../../../Rho-plugins/plugins/tables/src/ui-compare.tsx) 只取前 500 行在浏览器内存里盲猜唯一列，服务端、CLI 和 Agent 全部不可见。

---

## 2. 统一技术契约

### 2.1 `WP-01`：同构十进制与三级匹配契约（`@rho-workspace/plugin-contracts`）

在 `packages/contracts/src/numeric.ts` 实现**零 I/O、零浮点舍入误差**的同构纯函数，供浏览器、Node 服务端与全部插件共用：

```ts
export type ParsedNumeric =
  | { kind: 'number'; sign: -1 | 0 | 1; digits: string; scale: number; raw: string }
  | { kind: 'missing'; raw: string }      // '', 'NA', 'null', 'NULL', 'N/A'
  | { kind: 'non-finite'; value: 'NaN' | 'Inf' | '-Inf'; raw: string }
  | { kind: 'non-numeric'; raw: string };

export type NumericMatchKind = 'exact' | 'rounded' | 'conflict' | 'unknown';

export interface NumericComparisonResult {
  status: NumericMatchKind;
  actualNormalized?: string;
  reportedNormalized?: string;
  reportedScale?: number;
}
```

- **零值归一铁律**：任何尾数全 `0` 的合法数值（`0`, `-0`, `-0.000`, `-0.0e-12`）一律规范化为 `{ sign: 0, digits: '0', scale: 0 }`，从根源消除 `-0.0` 假冲突。
- **科学计数法精确展开/移位**：`1.2300e-08` 与 `0.0000000123` 规范化为相同的 `{ sign: 1, digits: '123', scale: 10 }`（限制指数绝对值上限防止指数级字符串膨胀攻击，超限记 `non-finite` 或按指数规范比对）。
- **三级匹配语义**：
  1. `exact`：规范化后的 `(sign, digits, scale)` 完全相等；
  2. `rounded`：报告值为有限小数位 $k$（且非纯整数计数列或显式允许常规舍入），表格高精度值按小数位 $k$ 标准舍入（兼顾 half-away-from-zero 与 half-to-even 边界，如 `0.0581428` 对 `0.058`）后与报告值一致，且不改变正负号；**必须同时保留表格原始值供界面展示**；
  3. `conflict`：超出报告小数位舍入容差、正负号相反（含非零变零）、或有效数值变为 `non-finite`；
  4. `unknown`：任一侧为 `missing` 或非数值且未声明缺失断言。

### 2.2 `WP-04`：无副作用表画像与双快照跃迁内核（`@rho-workspace/plugin-tables`）

在 `plugins/tables/src/profile-diff.ts` 抽离纯内存流式计算内核（复用 `visitDelimitedRecords` 与 `WP-01` 数值解析）：

- **资源预算与超限行为**：
  - 受保护资源：冷读内存与 CPU 扫描时间；
  - 可配置限额：`maxBytes`（默认单表 `4 MiB`）、`maxRows`（默认 `50,000`）、`maxColumns`（`256`）；
  - 超限行为：**停止继续扫描，保留已获得的表头与前缀统计，强制标记 `exact: false`（非全表精确），并禁止推断隐式唯一主键**。
- **单表列分布事实 `ColumnDistributionSummary`**：
  - 每列产出 `validCount`, `missingCount`, `nonFiniteCount`, `numericCount`, `distinctNumericCount`（有界上限 `1,024`）, `constantValue`, `zeroCount`, `posCount`, `negCount`, `min`, `max`, `exact: boolean`。
- **双版本跃迁纯函数 `diffTableSnapshots(oldBytes, newBytes, options)`**：
  - **诚实主键策略（`keyBasis`）**：
    1. `'registered'`：调用方传入已注册的 `entityKey`（单列或复合键），且两侧均无重复键；
    2. `'inferred-unique'`：无注册键时，**仅当两侧均完整扫完（`exact === true`），且恰有唯一候选标识列在两侧 100% 唯一并存在非空交集**时采用；
    3. `'unkeyed-distribution'`：存在多个候选唯一列、复合键、重复键或任一侧截断（`exact === false`）时，**绝不拿前 500 行瞎猜**，诚实退回结构与列整体分布对比，并把 `candidateKeys` 原样列出。
  - **通用跃迁摘要输出**：
    1. 样本覆盖迁移：`rowsOld`, `rowsNew`, `retainedKeys`, `removedKeys`, `addedKeys`；
    2. 表结构迁移：`addedColumns`, `removedColumns`, `commonColumns`；
    3. 列分布与配对值迁移：`nonZeroToZero`（捕获 PDAC 外分泌非零全归零）、`zeroToNonZero`、`validToMissing`（捕获左连接漏协变量变 `NA`）、`strictSignFlip`（捕获 Paper2Agent 正负号反转，排除 `0`）、`unchangedCount`、极值与中位数区间漂移。

---

## 3. 工作包拆分与验收门禁

| 工作包 | 排他文件范围 | 硬性验收检查 |
| :--- | :--- | :--- |
| **[WP-01](../cards/WP-01-isomorphic-numeric-semantics.md)** | `Rho-plugins/packages/contracts/src/{numeric.ts,index.ts}`、`package.json`、`test/numeric-semantics.test.mjs` | 1. `-0`, `-0.000`, `0e-8` 全部归一为 `0`；<br>2. `1.23e-08 === 1.23e-8` 为 `exact`；<br>3. `0.0581428` vs `0.058` 判 `rounded` 并保留原值，`-0.058` vs `0.058` 判 `conflict`；<br>4. 极端指数（`1e999999`）安全降级无内存暴涨；`test/boundaries.test.mjs` 通过。 |
| **[WP-04](../cards/WP-04-pure-table-profile-and-diff-kernel.md)** | `Rho-plugins/plugins/tables/src/{profile-diff.ts,index.ts,ui-compare.tsx}`、`test/table-profile-diff.test.mjs` | 1. **零写盘断言**：调用画像与双快照对比前后项目目录与 `.rho/` 字节数 0 新增；<br>2. 覆盖 PDAC（`140 → 48` + 非零全归零 + `-0.0` 零假冲突）、反号、左连接半数 `NA`、合法全 `0` 基线列（0 误报）；<br>3. 多候选唯一列与超预算截断表 100% 退回 `unkeyed-distribution`；<br>4. `data.compare` 与 `ui-compare.tsx` 切换复用同一纯内核且既有 `resources.test.mjs` 全绿。 |
