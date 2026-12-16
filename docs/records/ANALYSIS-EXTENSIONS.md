# Analysis continuity after the 19-case audit

Local checks on macOS, 2026-12-15. These episodes continue the
[original audit](ANALYSIS-CONTINUITY.md). Each ran in a disposable project.
The [headless guide](../HEADLESS.md#live-r-and-python-sessions-notebook)
describes how to request recovery, a branch or a dated preview.

## Recover at the original place

A remote lease alone could not restore values once its interpreter exited.
The checkpoint now stays on the machine running the interpreter. Rho records
its place, transport, destination, working folder, notebook and language.
A new process can restore a matching checkpoint without replaying cells.

The loopback check used OpenSSH with Python and the installed `serverctl`
with R. Each session saved `x = 41`. After closing the host and starting a
new one, the process ID changed and `x + 1` returned 42. This covered real
transports to a temporary local SSH server. It did not exercise a production
cluster, a different computer or shared home directories.

The repeatable transport fixtures in the plugin owner's
`test/kernel-continuity.test.mjs` also exercised missing payloads, changed
places and failed saves. A failed restore left the waiting cell unexecuted.
A failed automatic save warned on stop and disabled automatic use of an older
copy. Restoring a project deactivates its remote records without deleting
files on the server.

## Branch a notebook

A saved session used to belong to just one notebook. Fork in Sessions now
creates a separate checkpoint for an unused notebook at the same place.
A busy source must finish or the caller must select a saved checkpoint.
Only serializable values cross the boundary. Check `skipped` for omissions.
Both notebooks still share project files. Code and cell history stay with
the original notebook.

On both transports the branch changed `x` to 43 and the parent still returned
41. In Chrome, opening a fork and appending to a Python list showed
`[41, 42]` in the child and `[41]` in the parent. The fixture also discarded
a parent checkpoint before loading its saved branch.

## Inspect while a cell runs

Python and remote sessions, like Windows R, cannot use the local R memory
fork. An explicit `snapshot: true` can return the preceding completed cell's
summary, retained drawing or matching inspected page. The UI names the
earlier cell. A new or uncached part can still return `busy`. During a long
cell the R and Python checks read the earlier value and image, received
`busy` without opting in and saw 88 after completion. The R check disabled
forking. No Windows computer was used.

## Select the data behind a plot

- A scalar matplotlib `imshow` image now carries a cell grid. The tests
  checked both origins, a custom extent and the original image. RGB images
  retain their picture. The loopback connections returned value 4 from a
  Python heatmap cell and 2 from an R ggplot point.
- A standalone Python script drew two grouped bars. Chrome opened the PNG
  and selecting the first bar showed both A and B in Table. The accompanying
  `rho.figure-map/1` file declares the source rows and image digest. A
  changed image or an invalid row reference lost its binding. The declaration
  supplies membership, without proving the producer's calculation.
- Local R and matplotlib PDF writers previously lost page identity. A recorded
  page now owns its marks and selections. R gave first values 1 and 4 on
  successive pages. The second Python page returned 21 for its second point.
  Clicking the middle of a hollow point originally missed the mark. The
  [browser regression](../../test/figures.test.mjs) selected that point in
  Chrome and switched pages without carrying the selection across. Page
  recording uses the plot budget, eight by default. Keep Python `PdfPages`
  in one cell. Unrecorded pages remain in the original PDF. Page-specific
  sticky notes are unavailable.

The plugin checks live in `test/figure-continuity.test.mjs` and
`test/figures.test.mjs`. A picture alone cannot establish source rows.

## Keep remote plot messages intact

The longer loopback run exposed an intermittent loss. R reported a completed
cell, but 22 of 30 ggplot records went missing. A stdout marker could arrive
partway through a JSON message on the shared connection. The remote supervisor
now serializes writes and replay in sequence order and decodes UTF-8 across
chunk boundaries. Repeating the same 30 plots returned all 30 expected row
values. The fixtures also returned all 6,000 repetitions of a Chinese label
in both languages. Existing remote processes retain their original supervisor
until they end.

## Recognize script inputs and outputs

The [graph regression cases](../../test/graph-scripts.test.mjs) exercised
eight script formats on disk and revisited them with a warm index.
Tree-sitter covers shell, Make, JavaScript and TypeScript alongside R and
Python. SQL, Snakemake and Nextflow use a limited set of file declarations.
Jupyter parsing reads R or Python code cells and ignores stored output.
Dynamic expansions, arbitrary commands and computed paths can remain
unknown. Static references do not establish that a command ran.

## Refresh a large directory

A second quiet read used to inspect all 1,600 data files again. Native
directory events and per-read directory and script checks reduced those
1,600 file checks to zero on a warm read. Changing a file invalidated the
cached walk. A subscribed client received `project.files.changed` without
a file name. Closing the project released its watches. On watch failure or
above `maxWatchDirectories` (512 per project), the bounded walk still works.
The next read after `reconcileMs` (5 seconds) reconciles a cached walk.
A first file in an empty leaf is checked through the directory signature on
the next read. Native events were exercised on macOS only.

Subscribing to thousands of empty leaves caused a 5,879.8 ms second read
in the original scale probe's eight-directory phase. Excluding empty leaves
kept that phase at 38.4, 3.1 and 1.1 ms in the final replay. In the single
wide directory case the first read saw 50,005 entries in 99.6 ms. The next
two read zero directory entries in 2.3 and 0.9 ms. Both phases still reported
truncation and retained the script and output. These are local observations,
not timing guarantees or complete indexes of the large directories.

## Verification

Both owners built locally. The related application and plugin suite passed
243 checks with one Windows-only locale check skipped. The contract suite
passed 16 checks. The focused graph run passed 44. The 13 original probes
were replayed together and their output inspected separately from the
assertions. The remote, restore, remote file, checkpoint and kernel probes
ran again after the transport fix. This work stayed in local Git commits.
