# Analysis continuity across restarts and edits

On 2026-12-15 we replayed the original 19 findings in disposable projects. Each
change was checked against the corresponding original script before proceeding.
The scripts print observations. We compared the values below and repeated the
complete set after integration. The case numbers follow the original audit.

## Priority 0

| Case and probe | Failure and change | Observed after the change |
| --- | --- | --- |
| 01 · `restore`, `remote` | A remote-only project skipped startup reconciliation. Include remote leases, identify the original live session and block restore when its status is unverified. | Before and after restart, an executing cell blocked workspace restore. Reads opened no transport. The original session and PID produced 76 after work finished and 43 in the idle case. |
| 02 · `checkpoint` | A partial Python restore let a cell compute with defaults. Check the manifest and values, stage the namespace and stop on failure. | A healthy restart computed 127. A missing or short value and missing or invalid metadata each yielded `not-run` with a reason. |
| 03 · `kernel` | Identical PNGs shared a lookup despite different data. Resolve by path on collisions and check cell identity and record digest for a selection. | After saving `two.png` the original selection and conversation brief for `one.png` still named New1 and the original cell. |

## Priority 1

| Case and probe | Failure and change | Observed after the change |
| --- | --- | --- |
| 04 · `browser` | Selection broadcasts crossed projects. Scope both directions and active selections to the project. | Clicking in Trial A selected one point. Trial B showed no linked row. Clicking S2 in B did not select a point in A. |
| 05 · `kernel` | Equal coordinates and post-draw edits could change row identity. Capture bounded direct pandas scatter inputs and reject ambiguous row keys. | Both the duplicate-coordinate and mutation cases kept R1. A subsequent drawing showed New1. |
| 06 · `remote-files` | A remote relative path created local lineage. Keep the cell's place and exclude remote paths and timing from local attribution. | Remote rows R and R2 stayed separate from L. Local `report.csv` had no attributed reader or maker. |
| 07 · `graph` | Losing access to bound evidence cleared the warning. Keep an unverified reason. | Deleting and ignoring the file both retained the alert. |
| 08 · `graph` | Size and mtime alone missed replacements. Include file identity and change time and clear content caches on invalidation. | Replacing 10 with 90 with equal size and mtime was detected on warm, invalidated and cold reads. |
| 09 · `kernel` | Eviction allowed a retry to run again. Retain compact request identities and refuse new work when the configured budget fills. | With two cells and three detailed receipts retained, both retries returned the original cell. Four distinct runs incremented the counter four times. |
| 10 · `kernel`, `checkpoint` | Per-variable pickling split aliases. Share the pickle memo across retained fragments. | After restart `x is y` was true and both showed `[1]`. Corrupt checkpoints still blocked execution. |
| 11 · `continuity` | Section replacement removed an unsaved addition. Compare the generated prefix or saved base and merge independent edits. | The manual note survived the update and undo. Disk still contained Batch two. |
| 12 · `continuity` | An invalid reply left a written body. Preflight all replies, bind retries to their request and report receipts on interruption. | A missing thread left no notes file. The next valid request created Batch two. The integration test rejected changed content for an acknowledged ID. |
| 13 · `table` | Physical lines inflated counts. Share the delimited record parser. | The table and graph agreed on two records, including one quoted newline. The graph counted two distinct keys. |
| 14 · `table` | Similar headers suggested an unrelated subset. Require upstream support and complete, unique key containment. | No 10% warning for independent IDs. The existing linked 15-of-50 test retained its 30% warning. |
| 15 · `lens`, `lens-api` | Lens and the default digest had different budgets. Share the 350-token default and label the current preview. | Long annotation fixtures and real annotation API reads returned equal text at equal revisions. |
| 16 · `graph` | Function locals leaked into outer paths and serializer arguments were misread. Scope bindings and handle file modes, path literals and fenced blocks. | Eleven R and Python samples included Unicode and spaced names, NumPy and Torch outputs and read-write mode. A write payload created no path. |
| 17 · `graph`, `scale` | Coverage changes could reuse a complete view. Include truncation in the cache key, cache sorted directory names and prioritize evidence paths, scripts and outputs. | File 251 set the truncation flag on warm and cold reads. The 2,000-file sample retained both the script and its output. |

## Priority 2

| Case and probe | Failure and change | Observed after the change |
| --- | --- | --- |
| 18 · `r-picture` | A list-backed ggplot was treated as an ordinary list. Prefer the ggplot class for picture requests. | Both ggplot2 3.5.2 and 4.0.3.9000 returned an image and a semantic figure under R 4.5.2. |
| 19 · `lens` | A streaming step changed text without changing its count. Fingerprint content. | The second projection contained the final count of 42 and missed the old cache. |

## Verification and limits

- Local builds used the adjacent plugin checkout selected in [components.json](../../components.json). The related Node suite passed 192 tests and skipped one Windows-only locale check. During integration a repeated update to a dirty section and two layers sharing a table initially failed. Both passed on replay. Regression coverage includes [application cases](../../test/analysis-continuity.test.mjs), [notes and cohort cases](../../test/wp16-wp21-architecture.test.mjs) and the kernel and figure tests in the plugin owner.
- The remote fixture used a local POSIX transport with the real shim and Python interpreter. The browser fixture used two Chrome tabs. No production cluster, Windows host, network filesystem or model service was involved. Remote checkpoint restore, arbitrary image binding and new language parsers were outside these reproductions.
- On the 50,000-file local fixture, the two warm reads in case 17 went from 56.4 and 55.6 ms to 2.6 and 2.4 ms. The integrated replay measured 3.2 and 2.7 ms. Both runs avoided reading directory entries again. The probe counts `readdir` and `stat`. Directory and retained-file `lstat` checks still run. The per-project listing cache holds up to 100,000 names including directory records. Larger listings bypass the cache and file coverage remains bounded. No native watcher was added.
- Legacy independent pickles cannot reconstruct lost aliases. Separate `dill` values do not share the pickle memo. Previously discarded request identities cannot be recovered. Notes and replies have separate persistence boundaries. A failure after successful preflight can still leave a recorded note and a partial reply batch.
