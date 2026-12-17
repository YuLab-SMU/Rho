# Reading the same work across views

On 2026-12-17 we replayed the [three project tasks](PROJECT-READING.md) on
copies with an isolated service and runtime. We followed the report, lesson
and tree before changing the workspace. We compared browser captures and
repeated actions in the application. No human participants were observed.

## Reconcile a report before the meeting

The incoming reader had to distinguish a set of 429 papers from its 97-paper
subset, inspect the sources and leave a question about one version of a table.
Project notes, the report and the conversation were separate records.

- A trial with five destinations in the sidebar pushed files below conversations
  and repeated the Graph label three times. We kept the horizontal destinations
  with a line under the current one. Narrowing a table with the Agent panel open
  recovered space by folding navigation but initially lost the project name.
  The project switcher now moves into the bar when the desktop sidebar closes.
- The question competed with a long topic list and the files it cited were
  further down the page. A topic selector, unfinished work, figure and cited
  files now share the reading area. We switched topics and returned. Graph
  keeps the topic near Findings and Activity map. A note linked by path still
  cannot establish a particular version.
- Two language buttons clipped result names. Opening the Load in menu and
  leaving with Escape returned focus to the trigger. Choosing R loaded the
  copied table and previewed 429 rows and 17 columns in an isolated notebook.
  Choosing a language runs code. Opening the menu does not.
- Review broke extensions over lines in a grid of twelve cards. It now searches
  the latest results by path, kind or digest before the twelve-row limit.
  A separate selector retains the exact version. A Chinese draft survived a
  search with no matches, changing between two versions of one table and
  returning to the original. Keeping a question and sending it remain separate.

## Teach from the page and its source

Matching report and source filenames can open together. Both panes initially
had an accent line and each used a separate row for a short control. A single
short control now fits beside a single tab where space allows. In the first
trial, clicking Edit in the left pane kept the right tab accented. The control
was rendered into the pane from a different part of the application. After
tracking its owning view, the indicator followed the source editor, Edit and
Page. A separate Markdown replay showed the same use of the title row.

## Find a tree, select an object and hand over the selection

An image gallery exposed actual saved plots. A static image did not become
an interactive tree. The interactive test used an RDS made from the project's
Newick example. On a rapid clear and layout change, a focused mark resembled a
saved selection. The optional view now separates keyboard focus from selection
and exposes a pending save. We cleared the rectangular selection, selected a
mark in the circular plot and checked its label and the retained context.

## Composition and limits

Rho selects Core `19b7ed7` and Plugins `6ff060c`. Ink is the default for new
preferences. Existing palettes remain selectable. The command palette follows
the chosen theme. Optional views support light and dark chrome and retain plot
colors. The three replays included widths from 390 to 1440 CSS pixels. The
table toolbar can still wrap in a small split.

We opened all thirteen built-in plugin detail pages. The single-convention
Skills case used a local fixture. Documents, Markdown, HTML, media, tables,
notebook, figures and review had additional interaction checks. The sclet
example read session state and reported missing dependencies. We did not
install packages or run that analysis. Agent icons were observed in context.
Agent evaluation has no separate project screen. Opening an entry does not
verify all of its operations.

Local checks covered both owner builds, application contracts, focused tests,
the two-window browser replay and the Review episode. The latter also exercised
unavailable actions, narrow Files, delayed navigation, comparison and Console
recovery. One intermediate run timed out waiting for a shared file row
in a companion window. The complete six-test window and skills group passed
on rerun with a fixed build. The cause of the timeout is unconfirmed.
The browser evidence establishes behavior for these cases. The effect
on comprehension, speed and error rates is still unknown.

A simulated design review drew on [Karri Saarinen's redesign account](https://linear.app/now/how-we-redesigned-the-linear-ui).
It challenged the sidebar trial and the missing project name. The simulation
and an unaided model each scored 4 out of 6 on three held-out questions.
Saarinen did not participate. The palette and layout are local design decisions.

## A disappearing table after a normal close

[Linux CI for the first design batch](https://github.com/YuLab-SMU/Rho/actions/runs/50017643258/attempts/1)
saw a companion indicator even though the table had already returned.
Four local runs with the original close path passed. One instrumented forced
close returned the table after 5.2 seconds, consistent with expiry. With
normal browser unload events, we saw the table return and then vanish again.
In one trace the companion released its views, announced them again as
hidden, and put the entry back in storage. The primary showed the table at
11 ms and removed it at 35 ms. These are observations of one run.

A visibility change following pagehide had published another heartbeat.
The coordinator now releases on pagehide, suspends announcements and resumes
on pageshow. Background visibility alone still updates a live window. A
cancelled navigation no longer releases views at beforeunload. This changes
the temporary window placement only. The document owner and saved workspace
are unchanged.

The regression failed against the previous build when the late visibility
event restored the entry. It now checks the storage transitions, page
restoration and a real close while retaining the separate abrupt-close case.
The web build and all six window and Skills tests passed. Three additional
focused runs passed. Repeating the trace showed one release and no later
announcement. The earlier timeout opening the shared file remains a separate
observation.
