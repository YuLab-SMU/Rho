# Figure assets in the Work Graph

2026-12-27

Two runs produced identical charts for different trips. How can a person
select a bar and an Agent continue from the same evidence a day later?

**Design proposal from a local episode.** Give each output a durable identity
in Figures. Let the Work Graph explain how it was produced and where it was
used. A selection pins the particular rendering and data correspondence the
person or Agent saw. These changes are proposed. The experiments below used
the current implementation and a separate test script.

![Proposed flow from producers through a figure revision to Work Graph and scoped interaction](../assets/figure-assets.svg)

## One bar, two answers

I used the 360 trips in Rho's bike-share example in a disposable project.
Between two runs I exchanged the start stations of T0001 (casual) and T0004
(member). Each run used three Python cells to read the CSV, group trips and
save two Matplotlib bar charts. R and managed execution were unavailable.

In both runs the Union Station bar in `total.png` was mark `0.10`, length 24.
Even the full PNG digest matched. The producing cells and figure records
differed. The companion chart `member.png` went from 11 to 12. After both
runs, `graph.read` support for `total.png` returned two observed writers.

| Question | Trips | At Union | Members among those trips |
| --- | ---: | ---: | ---: |
| What did the first bar represent? | 24 | 24 | 11 |
| Where are those same keys in the second table? | 24 | 23 | 11 |
| Which trips now start at Union? | 24 | 24 | 12 |

The second question follows entities. The third applies a rule again and
drops T0001 while adding T0004. Both create new results referring back to
the first selection. A click alone supplies no rule to apply again.

**What the test supplied.** `resource.capture` retained each CSV with
`rides` as the key namespace and `trip_id` as the key. Python reported the
digest of the bytes it actually parsed. The first read was absent from
`observedFiles`. Both charts had built bar geometry with no source rows.
The script exported group membership from the calculation, joined on the
unique station label within each chart and checked the keys against
`data.page`. That join is specific to this fixture.

The script saved figure selections and independently wrote shared keyed
selections through `interaction.selection.set`. After service restart a
client with an Agent grant read all four row sets and checked them against
their original tables. No model ran. Automatic mark-to-table binding and
atomic sharing remain open.

## Where continuity breaks today

- **Selection creation.** After the second run I submitted the first mark,
  path and image digest with a fresh change ID. The selection named the
  second cell. Retrying the first saved change ID returned a conflict.
  Reading the old selection via the current file also returned a conflict.
  The read guard caught the mismatch after a write could already target the
  wrong record. In a separate Chrome run the open SVG still showed
  `First-1` while Ask saved a selection for `Second-1`. No prompt was sent.
- **Geometry.** In a local R comparison with `mtcars`, `ggsave` and an
  unpinned jitter position, 31 of 32 centers in Rho's interactive SVG
  differed from the saved SVG by more than one point. The median shift was
  27.5 points. Plain points, pinned jitter and the single-draw gloss capture
  each had zero shifts over that threshold. The R adapter builds the plot
  again. Sorting or matching nearby points cannot reconstruct that draw.
- **Lifetime.** With the test kernel limited to two cells, eviction deleted
  the saved figure record while the SVG remained. Reload showed a static
  file. Separately, a PNG with a matching `rho.figure-map/1` sidecar still
  resolved a group of 11 rows after restart. Replacing the map caused a
  conflict. This gives a second producer path to exercise.

## What belongs to a figure

Borrow the single draw, addressable scene and source tables from **gloss**,
and the separation of source, view and ongoing work from **gloss-tools**.
Rho already has project resources, work history, annotations and conditional
selections. A Python cell, a native program and an imported capture can all
supply evidence to those same owners. A gloss bundle would be one import
format. The bike-share case needs neither R nor a second project index.

### Identity and lifetime

| Reference | Meaning and owner |
| --- | --- |
| Locator | A project path, an open cell plot or a search by image digest helps find candidates. Resolve once on open. |
| Output occurrence | Figures records the project and place, original producer event, output kind and ordinal, and page. A new write creates a new occurrence even with identical bytes. An import has its own receipt and may have an unknown original producer. |
| Figure revision | An immutable reference ties one occurrence to digests of its media, scene and binding manifest, including explicit missing parts. Corrected bindings create a successor on the same occurrence. |
| Data reference | Files and Tables retain a resource ID **and** version. Entity membership adds a key namespace and keys. Each input keeps its own history. |
| Work reference | A selection, annotation, saved view or cited result names a revision and a local target within it. Its author, visibility and change history belong to the corresponding owner. |

A logical family of figures can follow an explicit derivation or a recorded
replacement. A matching filename, row position, label or image digest alone
cannot establish that lineage. Reopening a path may discover a newer
occurrence. Reopening a citation resolves the pinned one.
If an external tool leaves identical files with no observable write or
producer receipt, Rho can identify its captures only. The number of
underlying runs remains unknown.

### Rendering, marks and membership

Keep the original page and its dimensions. A scene can describe panels,
coordinate transforms, clipping, layers, scales and hit regions. Map a
pointer back through the displayed transform before hit testing. A region
can cover several marks and one mark can span many drawing primitives.
Existing `rho.figure/1` element units and layer/row addresses can serve as
local identifiers within a revision.

A mark can have built values, zero or more input sets and a reason for
missing evidence. One bar can reference a set of 24 keys, one trip can
contribute to several charts, and a join can involve multiple resources.
Keep large membership lists behind paged references. A count of 24 never
supplies 24 identities by itself.

Record the basis and coverage separately for geometry, row membership
and producer provenance. A verified page can have unknown rows. A producer
can declare membership that passes a key check while the calculation still
needs review. Preserve ambiguous matches, excluded rows, omitted ranges
and unknown totals. Offer only the operations the evidence supports.

| Evidence available | Work it supports |
| --- | --- |
| Media alone | View, cite a page and trace known writers. |
| Aligned scene | Inspect or annotate marks and built values. |
| Verified keyed membership | Resolve the recorded subset. Link to another bound chart on the same resource version and namespace. |
| Recorded transformation or rule | Explain the calculation. A separate authorized action may apply it to another input. |

Capture geometry during the actual rendering when possible. For R, test
recording the grobs or device output of that draw. For Python, associate
artists and group keys during the save. Accept external maps only against
their stated media and page. A captured table without stable project keys
can still support local inspection. Leave an uncertain overlay disabled
while preserving the original image. Never run producer code on a read.

## How Work Graph would use it

Keep the existing workspace, line, talk, ask, activity and step hierarchy.
The current graph folds file versions and projects touches by path.
Keep that useful discovery route. Add an exact route through a bounded
summary from Figures, using the original source event to find the current
step projection. Step groupings can change when history is rebuilt.

In this replay the proposed joins would give the following two answers
for the same `total.png` and mark `0.10`. IDs and digests are abbreviated.

| Evidence | First run | Second run |
| --- | --- | --- |
| Producer cell | `k-72ec6d` | `k-f17696` |
| Figure record | `5f93fc73` | `84a04d43` |
| Table version | `167f0deb` | `85c17fdd` |
| Key unique to this bar | T0001 | T0004 |

Keep `Artifact` and `Touch` in `src/work-layers.ts` as the path history.
Join a producing touch to zero or more output references by event and
output identity. Both charts came from one cell in each run. An inline
plot can attach to its event without inventing a file. Keep the existing
`observed`, `declared`, `named` and `reported` bases on touches. Certainty
about a write says nothing about the keys inside the bar.

For `Claim`, retain path mentions for discovery and attach an exact
reference only when the source cites one. Index output references by
event, input version and explicit citation. These links support three
different traversals.

1. **From a figure.** Resolve its revision to one output and its producer
   event. Join that event to the step, code and conversation when recorded.
   Follow each evidenced input to a specific resource version or an earlier
   calculation. Distinguish a captured file from proof that a producer read
   it. Variable names, AST references and nearby timestamps are leads.
2. **From a row.** Find candidate bindings for the resource version and
   namespace. Ask Figures for marks containing the key. Intersecting the
   original 24 keys with the first member bar yields 11 of 24. A match
   on one row should report partial overlap with an aggregate.
3. **From a changed input.** Traverse the reverse links to dependent
   revisions, selections and explicit citations. The old claim of 11
   members still describes its original evidence. For the new input the
   station count holds and the member count differs. A path mention alone
   warrants investigation. It cannot invalidate a claim.

The graph indexes references and evidence summaries. Geometry and row lists
stay with Figures and Tables. Rebuild the index from owner records, including
a change marker for new bindings even if file bytes and cell history stay
unchanged. Apply the graph's time cutoff to both occurrences and later
enrichments. Missing history stays unknown.

Use a cold public reader through `src/graph/ports.ts`. The graph service
can join caller-visible detail at read time as it does for execution
support. Keep private selections and row payloads out of shared caches,
search and browser broadcasts. Check project, place, resource and caller
access on each dereference. An observed native write keeps its native
identity. Core remains optional.

## One selection across views

A view opens a pinned revision. Hover and brushing can stay local. A saved
selection records the exact revision, page, targets, author and optional
note. Sharing it with a table or Agent is a separate, scoped action. Pass
a reference and a bounded preview. Resolve the full set under the reader's
grant. Reverse selection from a table uses the same membership relation.
The current Ask path slices to 5,000 marks. Surface that limit before
saving and retain the local set if it cannot be stored in full.

Reuse the [conditional selection mechanism](../COLLABORATION.md#composition-and-selection)
for validated keyed sets. Keep the link to the originating figure selection.
If a shared channel advances or a table cannot be opened, preserve the
figure selection and report which part failed. A missing channel update
does not imply the original save failed. A channel name alone cannot stand
in for a historical selection because the channel is mutable.

For a different data version, following keys requires a compatible identity
mapping and reports missing or duplicate keys. Applying the station rule
requires the rule itself and records a new input, result and membership
diff. Neither action rewrites the old selection.

Pan and zoom change view state. A saved presentation change can refer to
its base revision and preserve hit geometry through a known transform.
Changing filters, aggregation or data creates derived work. When execution
is needed, preserve the original request and the evidence of what actually
ran. A comment or model interpretation cannot change a captured fact.

## Refactoring order

### 1. Protect the click

Start with the delayed selection and the two labels in Chrome. In
`Rho-plugins/plugins/figures/src/index.ts`, `read` already returns a digest
and checks stored selections against the cell and record. `select` resolves
the locator again before looking for a prior change. In `src/ui.tsx` the
file cache can outlive that association.

- Carry a server-issued reference from the displayed read through the
  Figures UI, Rho's `web/entries/media.tsx`, `src/operations/handlers/figure.ts`
  and `src/ui-context.ts`. Initially it can bind the existing cell or map
  identity, output, path, page, image and record digests. A digest alone
  misses repeated occurrences. Check the same resolved record used to save.
- Within the authorized project, check a receipt by caller, operation and
  change ID before consulting a moving locator. Compare the original
  target and request contents. Return a retained receipt on an identical
  retry. Reject conflicting reuse. If proof of a prior result has expired,
  expose the uncertainty. Do not issue a second write on recovery.
- Key records, pending responses and change notifications by the resolved
  reference. Old responses cannot replace a newer view. A stale first
  write whose revision cannot be recovered returns a conflict and leaves
  the local selection available. Never silently resend against the latest
  file. Preserve the page in annotations and Ask or decline that anchor.

Keep legacy locators for discovery. Update the operation contracts and
generated bindings together. Older mutable references that cannot prove
the displayed target need a fresh read before a guarded write. This first
change can prevent a wrong save even before historical media are retained.

### 2. Keep evidence after cell eviction

Today `kernel/src/run-queue.ts` deletes the record and
`src/runtime-hosts.ts` supplies Figures with a kernel lookup. At output
completion, have the producer offer the exact media and record to Figures
through a public handoff. Move the current hard dependency on Kernel to the
notebook adapter once the native map route can read independently. Reuse
verified Files snapshots where available.
Stage and verify the parts, publish the immutable manifest last, then index
it. Duplicate delivery of the same output is idempotent. A failed capture
leaves the original output and an explicit gap.

Read retained records first. Fall back to verifiable legacy cell records or
maps on an explicit capture or migration. Ordinary reads stay cold. Start
with the two-cell eviction run and a changed sidecar. Preserve references
to missing parts without substituting today's file. Bound project disk by
configurable retained bytes, protect cited revisions, reclaim unreferenced
parts first and report refused captures when space runs out. Bound reads
by bytes, marks and keys with totals or explicit unknowns and continuation
where available.

### 3. Make the draw and membership agree

Test the R capture change in `figures/r/figures.R` against the saved jitter
positions. Exercise explicit aggregate keys in `figures/py/figures.py` and
the native PNG map reader against the same table. Keep existing record
and map readers as adapters. Check repeated labels, facets, absent keys
and one-to-many marks before treating any heuristic as reliable.

### 4. Connect the graph and the shared selection

Replace value matching in `web/figure-link.ts` and the fallback lookup in
`web/figure-table.tsx` with revision and membership references when present.
Keep `src/interactions.ts` responsible for scope and conditional updates.
Extend `src/graph/service.ts` and `src/graph/graph-support.ts` to distinguish
the two writers, query one revision and trace a changed input back to its
citations. Repeat with a restricted reader and an earlier time cutoff.

Keep detailed semantics and persistence in Rho-plugins. Select each checked
plugin change in Rho before exercising the composed browser and Agent
paths. Preserve read access to existing artifacts throughout. No Core
change is needed for this episode.

## Evidence limits

These were local runs against working trees, including Rho 0.5.43,
Plugins `9181c20` with local changes, R 4.5.2 and ggplot2 4.0.3.9000.
The geometry comparison used a 7 by 4 inch svglite output and reset the
seed to 391 per case. The two table version prefixes were `167f0debd4ae`
and `85c17fddb7a5`. The common PNG digest started with `7bdde99fa6ee`.
The episode establishes the ambiguity and the value of retaining evidence.
It leaves the retention cost, other renderers, collaboration with real users
and the proposed implementation unverified. See [Status](../STATUS.md#current-focus)
for current application behavior.
