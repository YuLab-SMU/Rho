# Browser application

Updated 2026-12-17. The frontend was reset at the user's request. Previous frontend
plans, visual specifications, Paper references and appearance rulers have been
removed from the working repository. Git retains their history; they do not govern
this implementation. This document describes the current application, not another
prescriptive design system. How it changes next is decided by reviewing real runs
([Development](DEVELOPMENT.md#stages)); the current
[base-R review](records/BASE-R-EPISODE.md#review-of-the-2026-10-25-run) records what the
screens do not yet show. Avoid unnecessary secondary labels and descriptions: let the
layout do the explaining.

![The application during a short session](assets/demo.gif)

The clip runs for about 30 seconds: the projects list, the answer board with its figure and
table, a script and a table opened, and panes moved and resized while the work stays in place.
It was recorded before the frame below; the places and the work are the same.

## The frame

Every page of a project has the same three regions. The sidebar says where the person is and what
is going on there: the projects, then the open project's tasks, then its files. The project's
places are tabs above the work, which is one panel. One panel beside the work holds the Agent's
conversation or the project's notes. Each can be switched with one click from any page, and
switching never changes what is running.

![The frame: projects, tasks and files; the places as tabs; the work; the Agent](assets/frame-studio.jpg)

- **Projects** lists the eight most recently opened projects by name, in the service's order, the
  one on screen marked and a dot on each one whose Agent is answering (from one bounded
  `conversation.list` per project every five seconds while the page is visible; the open project's
  own record also says when it needs a choice). Choosing one returns to where it was left in this
  tab; `+` and Rho open the projects list, where a project chosen opens on its Overview. A
  project is a folder, and the cross on its row here or in the projects list takes it off Rho's
  list and leaves the folder and its files as they are (`project.remove`), with Undo for fifteen
  seconds (`project.restore`). While an Agent answers in it, or a session, terminal or command
  of the person's runs in it, the service refuses with their counts and the page asks before
  each is stopped. A project
  whose folder is gone from disk is removed the same way, and `rho remove [FOLDER]` does it
  from a shell.
- **Agent** holds the project's Agents and their conversations in one place. The row opens the
  Agents that work here and says when one is working or needs a choice; `+` starts a new
  conversation, and is the one New while this list is on screen. Under it are the open project's
  conversations, newest first (eight, then "All N", which opens every conversation with its
  search, usage and trash), each one line: its Agent's mark, its title (from its section of the
  project notes, else the Agent's title, else its first message) and how long ago it last moved,
  or that it is working or needs a choice. Choosing one opens its Studio with its conversation in
  the panel, whichever window its session began in. The conversation the panel shows is tinted,
  on any page. The person's own workspaces follow, with New workspace.
- **Sources** lists the project's files by kind, as described below.
- At the foot, what the project is set up with: Plugins, Project settings, and the connection's
  state with Connection & access.
- **The tabs** include Overview, Studio, Graph and Skills. Review appears when open,
  when records exist or when a saved result can be questioned. The Notebook, the
  Terminal and the project's files are views of a
  Studio workspace, beside each other, and have no tab or page of their own. The settings or another page
  reached from the sidebar is named after the tabs while it shows. A bar without room keeps the icons and the name of
  the place on screen. At the bar's end: what the Agent is doing while it works, then Notes and Agent,
  which open the panel beside the work.
- Below 768 CSS px the sidebar is a drawer that also lists the places, the bar names only where the
  tab is, and the panel is a sheet over the page.
- **Explicit URL addressing, Agent Visual Lens and Export capture**: read-only hash fragments accept `project`, `page`,
  `workspace`, `conversation`, `panel` (`none|agent|notes`), `replayAt` (epoch ms), `chrome`
  (`full|stage`, hiding the sidebar and topbar for clean stage captures), plus read-only focus keys
  `view` (activates and scrolls to a `[data-rho-view-id]` Studio view without altering saved layouts),
  `note` (expands and scrolls to a sticky note anchor), and `lines` (scrolls an editor read-only to a line range).
  While a local tab (`browser:local`) is visible, a debounced observer (`web/visual-lens.ts`, disabled in headless
  renderers via `window.__rhoVisualRenderer`) syncs its active address, viewport, theme and bounded DOM/Shadow-DOM/iframe
  visual tree (`<= 8 KiB`) into server memory via `visual.session.sync` so external Agents calling `rho_visual_read`,
  `visual.read`, or `rho visual tree|shot|live` can inspect what the person currently sees (or fall back honestly to
  the warm headless renderer). On the local machine
  (`browser:local` only; absent from `--pair` links and Agent grants), the topbar **Export** menu
  calls `capture.export` to save a 2× PNG snapshot, clean-stage PNG, or read-only conversation replay
  GIF/MP4 into an exclusive folder under `exports/captures/<exportId>/` beside a redacted
  `capture-manifest.json`, without starting R/Python sessions or Core Hosts. For deterministic
  multi-stage storyboards and CDP motion capture from the CLI, use `rho capture shot|script|motion|replay|doctor`.

## The Agent's view of the sending tab

Each message sent from the Agent panel carries that tab's page and, in Studio,
its workspace ID, observed layout version and replay position. The service freezes
a bounded view summary with the message; a retry keeps that original context.
Under a Studio message, the workspace name records where it was sent from.
An empty workspace has no views, even when the project contains files. An Agent can
delete a workspace's layout, with its views, through `composition.delete` and restore it
through `composition.undo`; one holding a protected view is refused. Deletion removes the
sidebar entry and moves an observing tab to another workspace, or Overview if none remains.
Project files, unsaved buffers and sessions are separate.

## Starting from the work

A person needs to find a project, work on its contents, ask an Agent for help and
inspect what happened. The application gives those actions direct places:

- **Projects** lists and searches available projects, names the working folder each one
  saves to (explicitly distinguishing legacy managed workspaces from real project folders
  and attached source folders), opens folders, and creates a real folder-backed project
  directly at a chosen empty/matching folder or as a new subfolder inside a chosen parent
  location, with optional external source folders under a collapsed disclosure. It
  opens as one list with one primary action, and with no projects it shows what can
  be started instead of an empty page. A new service state also holds the study Rho
  ships with: the application copies it into the projects folder once, under the name
  it is listed with, and from then on it is an ordinary project the person reads,
  edits, continues or removes.
- **Overview** links to the most recently listed saved question and indicates whether
  the latest Agent reply links versions. The answer board uses the Graph to show
  the newest message that produced results. It shows the topic and answer, then the results by
  role. The figure or table the answer names leads, with the other results beside and
  below it. Then come the method (an outline of the script), the run that produced
  them with its command and output, the message's other commands (which open in the
  Console), the data it read and any report. A result or script the project notes
  describe carries that description, and the session's choices follow the results:
  what each is about and what was taken, with any other option the notes name, under
  the choice or in the same sentence, in a well below with what it gives. Each result has Ask, and selecting a
  passage of the answer offers Ask about this. Either one sends a question to the
  same conversation with what it is about (the exact kept version for a file).
  Questions that make no new results are listed under Asked since with their
  answers, and the board stays on the answer they ask about; a header link names a
  question being answered now. Use this answer (or Accept with note… to record an
  optional basis separating Checks passed from Understood, an evidence rationale,
  and what would change your mind) or Needs changes (with a note, also
  sent to the Agent) records the person's word for the file versions that message
  kept; before accepting, the board names kept files not shown or opened here,
  and afterward it names results it does not cover and files changed since.
  Earlier answers are chosen from a menu. Below the board come a count for each kind
  of step (asked, read, edited, ran, changed on disk, answered), which is also the
  legend and filter of the Graph's timeline below it, in at most three rows: each conversation
  a named piece, with the person's own work and callers outside Rho among them. A project where only the person has
  worked shows the same strip as What you did.
  Without conversations, the results show as pictures, newest first: the newest at
  twice the size, then two or five more, with the rest in Files. A side column draws
  each workspace as its panes, opens the shared notes, and lists the files the
  Agent's tools named, most used first, each with a bar for its tool calls. Its Work
  progress shows Agent sessions started outside Rho and any choice waiting in a
  session; conversations started in Rho answer on the board. Work in the Notebook is
  work: a Notebook section names each session with cells (where it runs, its cells
  and values) and the three newest cells by their purpose, each opening the Notebook
  at that cell; a project with only Notebook cells is not shown as empty.
  A project with no work recorded in Rho offers its existing Markdown and text
  documents, up to five with shallower paths first. Browse files and Work with
  Agent remain available even when a folder listing fails.
- **Sources** counts the project's Data, Code, Results & figures and Notes from one
  bounded walk of its folders, by file name. A project that holds them also lists
  Workflows (`Makefile`, `Snakefile`, `.smk`, `.nf`, `.wdl`, `_targets.R`…), Reports (`.Rmd`,
  `.qmd`, `.Rnw` and the page rendered beside one, whose `_files` folder is left out, as are
  the versioned libraries a saved page keeps in a `lib`, `libs` or `site_libs` folder beside it),
  References (`.bib`, `.ris`, PDFs in a `refs` or `literature` folder) and Environment
  (`renv.lock`, `requirements.txt`, `environment.yml`, `pyproject.toml`, `Dockerfile`…); each file
  is in one row, while the Graph and the board keep calling a file by what it is. Variables,
  between Code and Results, lists what the live R and Python sessions hold, by session, each
  name with its type, read again (at most once a second) as cells run.
  A kind's row shows the kind in the person's workspace, as a view at the workspace's left edge:
  its files in a list (by folder for what the work starts from, newest first for results and
  reports, each with its size and when it last changed, a filter and Read again); for Files, an
  explorer of the project's folders and the source folders it works in (a folder opens in place,
  one level at a time; hidden files on request; a file found by name among the files the sidebar
  counted, the first 200 shown); for Variables, the Variables view of the live sessions. These
  share one pane as tabs, a fifth of the workspace wide when first placed, and widened again
  when another view would squeeze it under 15%. A file chosen in a list, in the explorer or in
  the sidebar opens as a view of the same workspace, so the list stays on screen beside it: a CSV
  as a table, an image, a Markdown file in the Markdown reader (its to-dos tick in place; Edit
  shows the editor with a formatting toolbar), an HTML file as its page (below), other text in
  the editor, highlighted when Rho has its language, a registered result as its exact version. A
  script opens right of the lists. The workspace is the person's own one on screen, else the one
  they last used; a conversation's Studio is not written to. The chevron at a row's end lists
  the kind in the sidebar instead, without changing the workspace: the top level first, then by
  folder, at most 40 there. A tab that cannot arrange views (one opened from a link) keeps the
  kind's page and a file's own page, with ← and → through the kind and Open in Studio.
  `+` adds a source folder.
- **Terminal** is a view of a Studio workspace, placed along its foot from a group's + or the
  command palette, with two forms chosen in its header. Terminal is the person's own login
  shell on a pseudo-terminal in the project folder, drawn with xterm.js: its prompt and colours,
  keys to a running program (Ctrl+C), full-screen programs, at the size of the view. The view
  keeps its terminal with the page, so a reload or another tab returns to the same shell and
  the last megabyte it printed. Closing the view hangs the shell up, a shell that ended offers
  a new one, and a project keeps four at once. An Agent may use it too: it reads what the screen
  shows as text and types there, and the view says who last did and when; a terminal an Agent
  opened of its own is offered here to show, and the person's own is offered back. A terminal
  records its commands
  with who typed each (zsh, bash, fish, sh, dash and ksh93; not mksh or tcsh),
  and keeps a shell history of its own, apart from the machine's. A terminal command's row shows
  the start of what it printed and reads all that is kept, and the full screen a program such as
  `less` left, when asked. Only the
  person at this machine draws one; a tab opened from a link shows Commands. It needs `python3`
  on macOS or Linux; on Windows the view says so and offers Commands. Commands is the record
  the Console page showed, also opened by the board's command count.
  It runs the person's own single shell commands in the project folder. Newest
  first, it lists each message's commands under that message in the order they ran,
  with the person's commands and the commands typed in the terminals (In the terminal, each
  naming You or the Agent) between them, and Rho's managed runs at the end. Each
  command leads with the Agent's own words on what it was for, over the command with
  the project folder read as "."; without those words, it is named by what each part
  runs ("grep → python3 analysis.py"). Commands in a row that changed no file fold into
  one line. A row shows its time, its duration, any ending other than a clean exit,
  and the files that changed on disk while it ran; opening it shows the whole command
  and its output, which streams while it runs. A running command
  has Stop. Edit command loads a command into the prompt for inspection and
  leaves other drafts intact. Run again immediately repeats a person's command
  without clearing the prompt. The board's command count opens the Console
  at that message. Only the person at this machine can run or stop commands; an
  Agent may read them.
- **Notebook** is a view of a Studio workspace, from a group's +, the command palette, Skills or
  the Overview (offered while the Notebook plugin is selected). Each Notebook put on a workspace,
  the first too,
  is a notebook with R and Python sessions of its own: a value made in one is
  not in another. A workspace can hold several:
  once a page has one, a group's + offers New notebook (Notebook 2, 3, …, renamed from its tab's
  menu). An Agent's cells run in the project's own sessions unless it names a notebook; they show
  in its conversation's Studio and, from a cell's link, in a Project notebook view. A Notebook
  saved before this without a notebook of its own stays the Project notebook.
  A notebook split beside itself or shown on another page is the same notebook.
  Starting or restoring a session in Sessions opens its notebook in the right
  language. Open notebook returns to an active session. In Notebook or Console,
  click the language and status at the top to choose a running session by
  notebook, host and job ID. This opens its notebook without running a cell.
  If Run would request another Slurm job for the same language on the same
  server, a message above the prompt offers the existing session.
  Each lists only its own cells. A script's line, a table to explore and an expression from a
  value's view go to the notebook the person last worked in, and Variables, Plots and Data flow
  show its sessions (at first the first Notebook drawn), with a choice of notebook in their
  header when more than one has a session.
  Sessions lists every notebook's sessions, by notebook. Cells read in the order
  they ran, drawn as a notebook draws them:
  the cell's count in the gutter beside the first line of its code (`[3]`, `[*]` while it
  runs, red when it failed); above the code, who ran it (the Agent's name opens its
  conversation) and its purpose, for an Agent's cell or a named one only; the code
  highlighted; under it how long it took or how it ended, and when; then what it printed,
  streamed while it runs, with messages, warnings and errors in their place and its plots.
  In the local browser, **Ask Agent about this error** opens an editable question
  below the conversation in the Agent panel. It adds the failed cell's identity,
  code and diagnostic to the draft. Long excerpts show an omission marker. Check
  the text before sending. The button also works for past errors in Console and
  Notebook. **Ask Agent about this cell** covers unknown outcomes and cells that
  did not run. Neither action runs the cell.
  A cell names its language only in a notebook that holds cells of both. Long code and
  output show their first lines. Where a session started or ended the list says so, and
  that values from before an end are gone. A cell is edited where it stands: pressing its code,
  or Edit over its corner, makes it a box to type in with the caret where it was pressed;
  Shift+Enter (or ⌘/Ctrl+Enter) runs it there, Esc leaves it as it was, and code left
  unchanged is a cell again once the keyboard leaves it. Run again, the other icon, runs it
  there too. The run is a new cell in the same place (`kernel.run` with `replaces`), with
  its own count; the runs it took the place of stay in the record and open under it from
  "1 earlier run". The new cell stays at the foot, drawn as a cell, with a hint from what
  the session holds; under the code R or Python, and Run. Both boxes are Rho's editor
  (`codeBox`): the language's colours, matching and closing brackets, indentation, undo, and
  the names the live session offers (`kernel.complete`) once a name is three letters long,
  at once after `$`, `@`, `::`, a dot in Python or an open quote in a subscript, and on
  Tab: its values, a table's columns, a call's arguments, files, installed packages. Esc
  closes the list; in the new cell Esc then Tab moves on from the box. With no session to
  ask, or one running a cell, the values it listed last are offered.
  On the person's own page the Notebook is the cells and that line, and leaves the rest to
  the other views of the sessions:
  a plot of a live session is a picture in its cell, numbered as Plots counts it, that brings
  it forward in the Plots view, which is put on the page when it has none; a value named under
  a cell opens in its own view; and the session's state ("R 4.5.2 · idle"), in the view's own
  bar beside the form switch, opens Sessions, with where the session runs next to it when the
  project names a server. Interrupt stays at the new cell while a cell runs. A wide view
  centers the cells; under 840 px where the session runs moves to the new cell, which is one
  line there, and below 420 px the code takes its own line above R or Python and Run. Elsewhere (a conversation's
  Studio, and the Notebook page of a tab that may not arrange one) the Notebook keeps the
  sessions' state, variables and latest plots beside the cells, or folded into one line above
  them in a view under 840 px. A conversation's Studio
  has a Notebook view of the sessions its Agent ran cells in, with the person's cells
  since the conversation began, cut at the moment shown; on the person's own pages it
  shows the sessions whole. The view scrolls itself and stays at the newest cell while
  the reader is there, also when it is shown again or resized. Only the reader's own
  wheel, touch, keys or scroll bar take it off the end.
- **Figures.** An R plot built with ggplot2 (directly or by a package on it) is drawn in the
  cell and in the Plots view from its figure record. Pointing at a mark shows its row;
  click, Shift/⌘-click or drag selects, Esc clears, and the rows behind the selection are
  listed by layer. **Ask the Agent** keeps the selection and opens the Agent panel with it
  attached to the next message; the chip's × detaches it. Marks the Agent pointed at appear
  as an amber chip above the plot with its note, shown on the plot when the person has
  nothing selected. A plot nothing described stays a picture; one that failed says why
  under it. A ggplot a cell saved with `ggsave` is drawn the
  same way wherever its file is shown with the bytes the cell saved: on the answer board, in
  the Results & figures file view and Studio's media view, and under the cell, which names
  the file. Layers that draw the same rows count the
  selection once. Pages drawn with base graphics and ComplexHeatmaps are drawn and selected
  the same way; heatmap cells keep their colour while others are selected, and a selection
  outlines them.
- **Two forms.** Notebook | Console switches how the same sessions read: as a notebook (above)
  or as a console, one transcript as R or Python print it at a terminal. Each cell is its code
  after the prompt (`>`/`+` in R, `>>>`/`...` in Python, a new statement at the prompt) and what
  it printed under it, messages muted, warnings amber, errors red; a cell someone else ran has
  a comment line with who and why (`# Claude Code · Fit the model`). Console shows each plot under its prompt.
  With a figure record, hover, selection and **Ask the Agent** work there even after
  the session ends. **Open in Plots** also opens a live plot in its own view.
  A static picture shows the reason R supplied. In a live R session, **Install**
  adds recognized CRAN dependencies to the user's personal library on that machine.
  Run the plotting command again once R can load them. Session starts and ends are marked. A bar above names each session's state (there, a click opens
  Sessions) with Interrupt, and Stop where Sessions is not the place for it, and Clear
  (Ctrl+L) hides earlier output from this view only. The prompt sits under the last output:
  Enter runs finished code and goes on to another line, indented, in unfinished code (an
  open bracket or string, a trailing operator, a Python block before its empty line);
  Shift+Enter adds a line, ⌘/Ctrl+Enter runs whatever is there, ↑/↓ bring back what the person
  ran, a closing bracket on an empty line steps back, Esc interrupts, and the R/Python word
  beside the prompt switches language, as the one under the notebook form's new cell does. A click in the transcript puts the keyboard in the prompt. A Studio view
  saves its form with the page (`props.form`). A
  Notebook placed under a script by running one of its lines starts as a console.
- **Text** in Files opens CSV, TSV and TAB files as read-only UTF-8 text.
  In a table header it reads the displayed resource version. Use Previous
  and Next to page through large files. Snapshot and read limits still apply.
  A missing or overly wide header opens text with the reason.
- **Explore in R or Python** sits in the header of a table view (`.csv`, `.tsv`, also
  gzipped) and of an R or Python script, on the answer board's tables and on the file
  page. A table opens on the person's workspace with the page's Notebook beside it, or
  a Notebook placed in a pane right of the table, and loads into the session of that
  language as a new value named from the file (`model_fit`, then `model_fit_2`; a value
  the session has is never replaced). The cell is the person's, named for what it loads.
  A script opens the same way with a line that runs it (`source()` in R, `exec` with
  `__file__` in Python) waiting in the Notebook to check and run, since running it again
  writes its outputs again. On the person's own page this happens in place; from a
  conversation's Studio, the Overview or the file page it opens the person's workspace.
  The file is read as it is on disk now, by its project path, also when the view shows an
  older kept version. Files of added source folders are outside the sessions' folder and
  have no Explore.
- **A script's lines** run in the live session of their language from the editor of an R
  or Python script on the person's own page: ⌘/Ctrl+Enter, or Run in the script's header,
  sends the selection, or the whole statement the cursor is in (a call over several lines,
  a pipe, a function, a Python block with its decorators and `else`/`except` parts), as the
  person's cell named for the script and its lines (`analysis.R · lines 12–13`). The cursor
  goes on to the next statement; a blank or comment line runs nothing. The text runs as it
  is in the editor, saved or not. A page without the Notebook gets one under the script; one
  in another pane comes forward there, and the script keeps the keyboard. Lines run in the
  order they were sent.
- **Sessions**, **Variables** and **Plots** are views of the live sessions of their own
  (`rho.sessions`, `rho.variables`, `rho.plots`), added from a group's +, an empty page or a
  link in another view of the sessions. Variables or Plots takes a column along the page's
  right side, the other above or below it there, so a script with its Notebook under it and
  these two make the four panes of a script, a console, an environment and plots; Sessions,
  Data flow and Servers are tabs beside Variables. **Sessions** is the R and Python processes:
  each one's version, state, where it runs (this machine and its name, or a place), the
  program, its process ID, who started it and when, its cells and waiting cells, what its
  values take as the session measures them, and the cell running now (which opens in the
  Notebook), with Interrupt, Save, Restart and Stop (Restart and Stop ask first; stopping an idle
  local session saves its serializable values to a notebook-scoped checkpoint); when a checkpoint
  is waiting with no live process, it shows Saved checkpoint with Restore, Start clean and Discard,
  and otherwise says how the session ended and where the next starts, with Start. Sessions that
  ended earlier are listed under them.
  In **Servers → Edit**, choose **Slurm compute node** and enter the partition,
  CPU count, memory in MiB and time in minutes. Each R or Python session
  requests its own job. The time limit includes idle time. **Save and check**
  tests the login host. **Start** requests a worker. If a direct session is
  still open, new cells are blocked. **Stop** can save eligible values from
  an idle session. **Restart on Slurm** starts clean after confirmation.
  **Remaining** counts down locally. **Auto-save** shows when Rho will try
  to save, then the result. Keep Rho connected. The default window starts
  two minutes before expiry, or halfway through a shorter job if later.
  Running cells continue. Rho saves once the session is idle and updates the
  checkpoint if more cells finish in time. The next cell in the same notebook
  and language at the same place restores the active checkpoint. **Restore**
  starts with those values and **Start clean** skips them.
  The Notebook server chooser opens over the workspace in both layouts.
  Press Escape to close it without changing the next session's location.
  For a remote session, **Run host** names the machine reported by the runner.
  **Sessions** samples once on display and again on **Refresh**. Direct process
  metrics include memory, CPU time, threads and CPU with one core at 100%.
  Slurm lists the job, partition, assigned nodes, requested and allocated
  resources, time and step usage when available. Node CPU and memory allocation
  cover all jobs. A failed refresh leaves the previous sample and its time visible.
  **Variables** is an environment pane of the session the
  newest cell ran in (or the one chosen): its state (opening Sessions), Save checkpoint when idle,
  Find, and a table of Data (two-dimensional values: a data frame's observations and variables, a
  matrix's dimensions), Values (the value at a glance as the session prints it, with its length)
  and Functions, with type and size, sorted by name, type or size, plus any values skipped from a
  checkpoint (oversized, external handle or unserializable) with their reason and cell link; when
  no session is running, it lists the saved checkpoint's values read-only without starting R or
  Python, with Restore and Start clean. A name opens the value; its arrow unfolds a table's
  columns with their first values, or a list's parts, and the cell that made it and those
  that read it, each opening in the Notebook. Under 440 px the type is left to the value's
  words. Plots shows the newest plot of the live sessions at the size of the view with the
  cell that drew it (Show the cell brings it forward in the Notebook), steps back through the
  24 newest (arrows, or the strip below), and brings a new one forward as it is drawn, or the
  one a cell's picture asked for. Plots of an ended session stay with their cells in the
  Notebook.
- **Data flow** (`rho.flow`) shows how the values of a live session were made, as a tab beside
  Variables (else in the right column). It is a graph of values: the project files and folders
  the session read at the top, the results at the bottom (the files it wrote and the plots it
  drew, else the values nothing reads), and the values between in rows. Each node is titled with
  the meaning its `# means:` comment gives (the Agent writes these above the statement that first
  makes the value; `# means NAME:` names one of several), with the name beneath, and shows the
  name alone without one. A bar names the results: choosing one draws what leads to it, and the
  first is chosen when every result at once would put more than six values in a row. Values that
  lead to no result are named below the graph, and choosing one draws what leads to it. A chosen
  value colors what it comes from and what comes of it; its panel gives its meaning, how and where
  it was made, what it uses and leads to, and which results it reaches. A value can be looked at,
  a file opened, and the cell that made it shown in the Notebook. A narrow view (under 640 px)
  puts the chosen value above the graph. Its values come from the kernel's records (below), each
  meaning from the code of the cell that made the value, and at most 80 values are drawn at once.
- **How variables relate**. Under each Notebook cell, what it
  read and from which cell ("Read co from R 3"), and the later cells that read what it made ("ratio
  read in R 6"); a cell named there goes to that cell and marks it. A cell that makes at least three
  values offers "How its values came about", the same graph, under it. Variables names the cell that
  made each value as it is now and the cells that read it. An R or Python script's editor has a Data
  flow switch in its header, kept with the page: the script's flow, read from the text in the editor
  as it is typed (nothing runs), shows beside the code, or below it in a view under 640 px. Its
  nodes are titled by the same comments as the session's, and the flow line says how many values
  have a meaning written in the code. The code marks the lines that make the chosen value, those it
  comes from and those it leads to, in the colors of the key above the flow; choosing a value puts
  the cursor on the line that makes it, and a click on a line that makes a value chooses it.
- **Servers** (`rho.servers`) lets you choose where the next R and Python sessions
  start. Running sessions keep their current locations. Add a server searches Hoploom
  hosts by name or tag and also offers SSH. Select a host, review its skills, set the
  remote folder and any setup commands, then save to check the connection. Servers
  shows the installed Hoploom version when available, check results and live sessions.
- **Open in Files** takes you to that folder in the workspace's Files view. You can
  also use the source sidebar or follow a server path from Data flow. The location
  menu switches between the project and its remote folders. Selecting a remote folder
  reads its entries on demand. Use the breadcrumb to go up or filter the current folder.
  In the local browser, **Keep connected** remembers one Hoploom server for
  this project and connects when the project is visible. **Ready** means the
  last check succeeded. New folders and text files use the same read-only
  connection. Uncheck it to disconnect. An unused connection expires after
  five minutes without reads or renewals. This leaves running sessions alone.
  In the local browser, click a UTF-8 file name to edit on the server. The editor
  shows the host and relative path. Use **Save to server** or Cmd/Ctrl+S to write
  to that file. The folder refreshes after a save. A changed server file blocks
  the write and leaves the draft open. Reopen the file to merge changes on other
  lines. After an uncertain reply, **Retry save** checks the same request.
  The download button explicitly creates a separate project copy under
  `remote/<place>/`, useful for a table view or a binary file. Edits to that copy
  stay local. The server icon beside the copy returns to the original.
- **HTML pages** (a knitted report, a saved widget, a page an Agent wrote) open as the page they
  make, with Page and Edit (Source) in the header over the same buffer as the editor. The page
  runs in a sandboxed frame of its own: its scripts run, it cannot reach Rho, and nothing loads
  from the web. The styles, scripts, images and fonts it names in the project are read and put
  into it; a note says how many web files it named and which project files could not be read.
  A link to a project file opens it in Rho; a link outside is named, not followed.
- **Values** of the live sessions open as views of their own (`rho.object`). A variable's
  name in the Notebook, and each name a cell made or changed (listed under the cell while
  its session is live; removed names are struck through), opens it. On the person's page
  it opens there: in a pane right of the Notebook when both keep 360 px, otherwise as a
  tab of the pane next to the Notebook's, and later values join its tabs. From a
  conversation's Studio it opens on the person's workspace. The view
  says where in the value it is (a trail of parts back to the name), its kind, class and
  size, the session and the cell it was read after, and the code that reaches it, which
  Use in Notebook puts in the Notebook's line. A table shows its facts and a page of 50
  rows with each column's type and summary; a column name sorts by it, again the other
  way, a third time back. A model shows its formula, fit statistics and coefficients,
  then its printed summary and its parts, folded; a vector its facts, counts when categorical,
  and values; a list its parts, each opening in place; a function its code; anything
  else as printed. The view reads the value again when the sessions change while it is
  shown, and when it is shown again; hidden behind another tab it reads nothing. While a cell
  runs, or after the value or its session is gone, the last reading stays, dimmed, with
  what it is and when it was read.
- **Skills** (listed as a project place while the Skills plugin is selected) holds how work is
  done in the project: the methods the person chose, the conventions they keep and the traps
  its work ran into, as `SKILL.md` files in `.claude/skills/` that Claude Code loads by itself
  and other Agents read through Rho. The subtitle counts them and names the newest change.
  The list gives each skill's name, what it is for and who changed it last, or that it was
  written or changed outside Rho, or why Agents could not load it; removed skills fold under
  Removed. A skill opens on its newest change: its reason as the headline, who made it (an
  Agent's name opens its conversation) and when, its evidence (a Notebook cell opens the
  Notebook at that cell, a file opens the file, a note is quoted) and the lines it added and
  removed, with Undo this change (Bring it back after a removal, Put the change back after an
  undo). A change that writes or removes the whole file folds its text. An edit made outside
  Rho comes first, amber, tagged as an unreviewed outside edit with what changed since
  the last recorded version: Agents read it as it is, the next recorded change starts
  from it, and it is undone where it was made. Active Agent-authored changes recorded
  via `skills.change` are tagged `Agent-proposed · active` so the person can inspect
  or undo them, and active changes without attached evidence say so explicitly. On the
  local machine (`browser:local` only), `Mark reviewed` calls `skills.review` to record
  an explicit acknowledgement of the current version without altering `SKILL.md` (any
  later edit leaves the new version unreviewed). Then
  the text as Agents read it (a first heading that repeats the name is left out), Edit the
  file, and the earlier changes, each opening to its evidence and lines. With no skills the
  page says what will appear and how, with two things to tell the Agent. Below 760 px of page
  one region shows at a time: the list, then a skill with All skills to go back. The Overview's
  side column shows the three newest changes, each opening its skill.
- **Rho Skills** is the application-level catalog in the navigation footer beside Plugins.
  It lists Rho-owned operation Skills and the observed Server, Extension and Agent-local
  sources. Search and layer filters narrow the inventory. A detail keeps the owner, source,
  digest or version, mutability and read/write routes visible, then reads the body through
  `skill.read`, `kernel.server.skill` or `extension.content` where that source permits it.
  Agent-local guidance shows the native install contract because its folders belong to the
  Agent. Plugin-owned Skills remain with their plugin in Plugins.
- **The Agent page** has two lists, each with its own way in: Conversations from "All N" under
  the sidebar's Agent row and from the panel's title, Agents from that row itself; its tabs switch between them.
  The bar above the work names the list on show.
  Conversations lists every session in
  the project folder by day, searchable and by Agent: Rho's conversations, Claude
  Code and Codex sessions read from the Agents' own records, and observed Harness
  conversations. Each row names where the session started (Terminal, VS Code, Codex
  app, Script…) and whether another window has it open now, and offers Continue,
  the terminal resume command, Markdown export and the trash. Agents is one list of
  the project's Agents in one row design, whatever way each works here: the Agents
  this service can start (a radio for new conversations, the model and folded
  settings; one not found on this computer is greyed out), and the Agents connected
  from their own windows. A window sits under the Agent it belongs to, named by its
  MCP client's own name (`clientInfo`) or else by the session name the Agent chose;
  each window shows its name, a waiting, verified, refused or ended state, what its
  grant allows and its last call. Marks and Agent names come from the Agent icons
  plugin, by the words of the name an Agent gave; a name it does not know shows
  its initial. Below the list, one setup prompt is for the person's own local
  MCP client. The prompt names the project and gives one `rho connect` command,
  whose reply tells the Agent how to configure its own client. Reading or copying grants no
  access. Copy failure leaves selectable text; request failure
  offers retry. ACP observations and Host activity remain under a disclosure. Conversation rows retain title,
  model, effort, messages, state, usage, cost and their files, commands and answers;
  the trash restores or deletes. Runs follow when present.
- **Project settings** shows the project's actual working folder (`project.root`, labelled
  as a managed workspace when separate from attached sources), manages additional external
  source folders, and explicitly checks available tools.
- **Conversation & answer input**: the Agent composer and Overview Answer Board follow-up
  boxes submit on `Enter` (`Shift+Enter` for a new line, with `⌘/Ctrl+Enter` kept as an
  alias) and ignore IME composition `Enter` events (`isComposing` / `keyCode 229` /
  same-tick `compositionend`), matching sticky notes and inline rename inputs.
- **Work from other windows** feeds the same Graph, Console, answer board
  and session Studio through `agent.sessions.read`. File links in a native answer are
  reported results; current bytes are not labelled historical. A continued native session
  is listed once. Notebook cells join its timeline by exact cell IDs in their receipts,
  not by assuming every call on one connection belongs to that conversation. See [Status](STATUS.md) for current Harness checks.
- **Studio** shows how a conversation's work was done. The sidebar lists each
  recorded Agent session under Agent and then the person's own workspaces, marking the one
  shown; a conversation's Studio names its conversation in a bar above it.
  The **project notes** (`project-notes.md` at the project root) are one Markdown file
  shared by the person and every session, shown in the panel beside the work from Notes
  at the end of the tabs' bar, on any page of the project. The panel holds the notes or the
  Agent's conversation, one at a time, so the work keeps the rest of the window. Rho appends to each session's Agent instructions that it keep one
  section there: a level-2 heading naming its task with a `<!-- rho:session <id> -->`
  marker below it, then Question, Data & method, Key results with a figure, and To do as
  a task list. The panel reads the file formatted, opens at the shown session's section,
  ticks to-dos in place, and edits it as Markdown with a formatting toolbar; the person's
  own edits are saved after a 1.5 s pause (`notesTiming`) with the buffer's write
  conditions, and the Agent's edits arrive through the file. The notes are read only
  when the project has sessions or the panel shows them; below 768 px they are a sheet
  over the page. The notes take no place in a conversation's Studio layout.
  On Overview, **Open Workspace** resumes a conversation selected in the
  panel or on the answer board. A file picked in a result stack opens with
  that conversation. Use **New workspace** for a blank layout.

  **By time** shows conversation windows in order of first appearance.
  The person's request and the Agent's own updates appear between windows.
  Expand a selection to see what went with a message. A new conversation
  started in an empty Studio follows the work automatically.
  Each file keeps its place through edits. Commands and Notebook each appear once.
  Click a window title to fold it or drag its lower corner to change its height.
  Folded Commands and Notebook show up to two activities and counts by
  outcome. A running step or a problem can stay visible through later successes.
  The ring on the left turns while work is in progress or a file is opening.
  A batch of similar files shares a window. Click the count to see the filenames
  or use the arrows to switch files. Inspect an output jumps to that file, even in
  a folded stack. Studio groups files with the same extension in the same
  folder and pane. The count on a tab opens its list. Separate panes can
  show different members side by side. In Replay, files are grouped within
  each step.

  Ordinary workspaces also offer **By time** and **Studio**. They start
  with the saved window order and append windows opened in this session.
  The numbers are positions. Opening timestamps are unavailable. Switching
  layouts keeps the editor and its undo history and leaves saved splits
  intact. See [the browser check](records/VISUAL-REVIEW.md#opening-the-same-windows).

  A completed turn ending in text shows the full **Answer**. A leading
  illustration can sit beside the next section when space allows. File links
  use the last copy captured by the message time. When there is no such
  copy, **Current file** identifies an existing project file. Only clicking
  it requests its bytes. Files over the ordinary 8 MiB snapshot limit show
  a copyable project path instead. Missing files stay unavailable.

  In **Replay** with **By time**, each recorded message starts a new section.
  Notebook cells, commands and files appear under the update they followed.
  Open a cell to see its code. Output appears after the recorded finish.
  Playback marks the next step before the first window appears. Pausing
  leaves a still ring for work in progress at that moment. See the
  [folded activity](records/VISUAL-REVIEW.md#folded-activity-in-studio) example.
  **Previous use** shows the last use from an earlier section in place.
  Escape returns to the current step. Scrolling in the stream pauses playback.
  A file preview shows the last capture available by that step or says when
  none was kept. Closing Replay restores the ordinary windows.
  See the [recorded check](records/VISUAL-REVIEW.md#returning-to-the-notebook-in-replay).

  In a live document view, click a code line or select a passage in code or
  Markdown and choose **Add note** beside it. The line label shows the target.
  Formatted Markdown uses a unique match within the selected blocks when
  possible and the source lines of those blocks otherwise. Read and Edit
  share the same document and notes.

  On interactive charts, select marks and choose **Add note** or **Note on
  selection**. **Stick note on area** lets you mark any part of the drawing.
  In a static image or PDF, click or drag directly. Select a pin to reopen
  the note. The header lists notes even when the original marks are missing.

  **Ask Agent** saves the note and requests a handoff. With an available
  conversation in Rho, **Sent to Agent** means the conversation accepted
  the message. **Read** and **Replied** require separate evidence. If the
  card says **Prompt copied**, paste it into the Agent conversation.
  **Requested** means Rho has a saved handoff request. You may see this
  when reopening a card. If delivery is uncertain, check the conversation
  before using **Nudge Agent** to send again from the same note.
  See the [handoff check](records/VISUAL-REVIEW.md#sending-a-sticky-note).

  The PDF reader displays one page at a time within the media byte budget.
  It lowers the render scale beyond six million pixels per page
  (`PdfPage.maxPixels`) or 8192 pixels along either edge. It reports a
  read or render failure with a retry. Each page occupies an equal vertical
  band of the resource's normalized region. A note on a different PDF version
  stays in the list without assuming the page still matches.
  See [the browser check](records/VISUAL-REVIEW.md#reading-an-answer-and-marking-its-files).

  **Tabs** uses one pane before the first saved arrangement. **Studio** groups the work by role,
  with the inputs, script, Notebook and Commands beside figures, tables and reports.
  Each role has a limit in these layouts (`studioLimits`). A stage under 1100 px
  wide (`studioWidths`) or 700 px high uses rows for the split.
  One line above a file says what it
  holds and, when the work kept more than one version, which one shows, with earlier and later.
  The parts of the work sit in a chip in the Studio bar, named by the Agent's own words
  between steps or by what the steps did, with rounds of editing and running; time runs
  down the stage's right edge beside the Agent panel, long pauses folded, with the cells and
  commands its Agent and the person ran since it began. In Tabs and Studio,
  a moment at one of them brings its view forward. Choosing a
  moment there, a part, or another version replays it: the views, the commands, the
  part and the conversation in the Agent panel all show the record as it stood then, to
  the second, and a text file shows its version kept then, read only, or says that none was kept.
  Arranging views from Tabs or Studio saves the layout as `conversation-<id>`.
  Later files join their role's place and
  files the person closed stay closed. Selecting a specific output outside
  the saved panes opens it temporarily. A moment replayed still shows every view the work
  had then, also those closed. With every view closed, Lay out the work again lays them out
  by role once more, and each group's + lists the work's closed views to open one there.
  Studio opens on the work going on now, else the
  Studio last open, else the newest conversation's. The person's workspace is shared with
  the Agent. Sending a message keeps an occupied workspace in place. An empty
  workspace or a conversation's Studio follows the conversation receiving the
  message. On the Overview the board follows the turn. Pressing the topbar's
  Agent chip in Studio opens the running conversation's Studio.
  The tab of an open file the Agent last
  named says Reading, Edited, Ran…, and the topbar names the Agent's newest action on
  every project page. Files open from the board, the Graph and Sources.
  Eight views render at once: those on screen, then the most recently shown, then the
  rest in layout order. A hidden view past that unmounts and mounts again from its
  owner when shown, keeping its buffer and undo but not its scroll or selection.
- **Review** can also be opened with Review results in the command palette when
  questions are available. Before the first result, Browse files leads to Studio
  when the connection can capture results there. Review brings a frozen question,
  explicit Agent replies, exact result versions, keyed
  table differences, captured code changes and append-only human decisions together. Table
  row and document selection controls open the same record; whole-resource questions cover
  figures. A saved question opens first. Project files open read-only alongside
  the discussion. A different result at the same path can be checked against up
  to three retained row keys using an exact filter and matching namespace.
  A failed lookup gives no absence claim. Check against disk explicitly captures
  the ordinary file within the Files owner's 8 MiB limit. It compares its digest
  with the selected version and leaves both available on a mismatch. This operation
  cannot attach files to a reply. New question lists up to twelve paths and counts
  distinct versions at each path. The picker
  holds up to 128 recent versions including the selection. Changing the target
  keeps the draft. A direct Agent reply does not establish receipt of frozen
  context. Sending and deciding are separate actions. A result can focus
  Graph. Reloading an explicit project page returns to that page. Review remembers
  its chosen record within the tab. Evidence export
  previews that record and its retained references before writing a static offline reader.
- **Graph** opens Findings for recorded lines with findings or choices. A direct
  result link or following live work opens Activity map. Findings presents the
  question, reported statements and pending items in the notes. The
  [handoff replay](records/READING-A-HANDOFF.md) shows why the trace to a note
  is separate from other captures at the same path.
  - The reader compares the two most recent distinct dated versions of a named
    JSON file. It shows changes to common top-level string, number and boolean
    fields. Numbers appearing in the note affect display order only. The board
    text budget of 256 KiB per file bounds parsing. Truncated or invalid input
    leaves the individual versions available without a computed difference.
  - A simple literal such as `method=revised` can trigger a column check.
    To bound browser reads, `maxPaths` limits it to four named CSV or TSV paths
    with two captures per path. The Tables plugin accepts complete UTF-8 captures
    within 1 MiB and 100,000 records each. Skipped files are disclosed. A count
    says how many rows match the text. It cannot validate the method.
  - Trace on map focuses the selected statement. The map opens down to each
    recorded step ([levels](records/GRAPH-LAYERS-EPISODE.md)), reading the same server-owned
  projection that Agents query through `graph.read` and `rho_graph_read`. On the local
  machine (`browser:local`), both the Graph page and the Overview `WorkStrip` load from
  one homogeneous `project.graph.read` request refreshed on SSE snapshot cursors (falling
  back to per-conversation reads only on narrowed `--pair` links that omit
  `project.graph.read`). Closed, the project is its lines of
  work in the order they began, joined by 3-gate complete-linkage clustering (concurrent
  2.5 s write disambiguation, primary-write overlap with utility-file guards, and
  business-context similarity): a section of the notes with its conversations, or work
  the notes do not cover. A card carries the question, the newest figure
  and counts, and an arrow says that one line builds on files another made.
  Conversations that changed no file stand below. A line that several conversations
  worked on lists them on its card, and open it groups each conversation into its own
  collapsible `Talk` row (`t:<convId>`) above that conversation's messages; a conversation
  chosen there or in the timeline shows its messages and the files it changed. Past eight
  lines of work the closed cards are names and counts, so that all of them read at once.
  An open line reads left to right: the files it used, the work, the files the work
  made, and what the notes conclude from them. The work opens in place, a multi-session
  line into its `Talk` rows, a message into its activities (looking around, cells, a
  script written and run in rounds, the notes, the answer) and an activity into its steps.
  A line to a file says whether the Agent reported it, a command or Tree-Sitter script AST
  statically named it, or a runtime I/O hook or disk change was observed, and it is drawn
  on the deepest open node that stands for the step it was recorded on. Nothing is left out
  for size: what is drawn is what is open, and Close all returns to the lines.
  Commands typed in a terminal are steps too: an
  Agent's within the message it was answering, the rest under Typed in the terminal by whoever
  entered them, which is not a message and is not answered; a file is a command's when it
  changed while that command ran (or marked `concurrent_changed` without causal merge when
  two sessions run concurrently).
  Choosing a finding or choice lights the files it rests on and the work behind them,
  names how many recorded steps that is, and offers the step that wrote it, anchored
  through a dual-hash `mdast` birth ledger (`anchorHash` + W3C `TextQuoteSelector` line
  resolution and `substantiveSig`) and naming the exact later step (`changedByStep`) when
  an underlying file has changed since the statement was written. Choosing a file shows the version
  kept, its reviews, what happened to it step by step and what is concluded from it;
  opening the current file is a separate action. A step shows its command, output,
  ending and the files as kept after it. A choice shows the option in use beside the
  others; Use this instead drafts a message the person edits and sends. Search covers
  every level and opens what it finds. Arrow keys open and close a node and move along
  its column.
  The timeline below draws time where work happened
  ([many conversations](records/GRAPH-LAYERS-EPISODE.md#many-conversations)). A conversation is
  a named piece from its first message to its last, and pieces that do not overlap share
  a row, so sixteen conversations held over five days are four rows and all in sight.
  A message is a band and its steps are columns stacked by kind (read, edited, ran,
  changed on disk, versions kept), taller where more happened, with a dot under a column
  that holds a failed, refused or unknown step. What the plugins record joins it: each
  plugin may name a read of who did what and when (Notebook cells, Console commands),
  and each event goes to the piece of whoever did it: You, or the conversation whose
  Agent did it, wherever that conversation was started. An Agent the person connected
  from its own window (Claude Code in a terminal, WorkBuddy) has a piece under its name
  for what no session's record names; the `rho` command and callers whose access is gone
  have the two left. Every stretch of time is wide enough for its steps before the rest
  is shared by duration, pauses fold to a short gap, and the axis names each day. The
  timeline zooms and scrolls; hovering names the conversation, the message and the steps
  under the pointer; a message or a conversation's name chosen there is chosen in the
  graph, and what is chosen in the graph is marked there. The legend counts and filters
  the steps, and the work replays at 1×, 2× or 4× from the axis; replay hides what came
  later than its cursor.
  While the Agent works the Graph stays and follows it: its line and message open and
  its flag sits on the node that stands for the step it is on. A step waiting for the
  person's choice turns amber and is answered there. The map of the whole shows while
  the person moves the view; the key to the lines opens from a button.
  While a message runs, each file it writes is read once it rests: its facts (a table's
  rows and columns, an image's size, a script's lines and functions) show at once, then
  a sentence from the model the conversation's Agent uses, marked with that model and
  the version it read. The notes' words replace both when the Agent writes them.
- **Workspaces** hold real owner views in tabs and splits, which the person arranges by
  hand. The shown tab has a close button; any tab closes with a middle click, Delete or
  its menu, and a close names what it closed with Undo while the layout is as it left
  it. A tab's menu (right click, the context-menu key or Shift+F10) closes it or the
  group's other tabs, splits it right or down and maximizes its group. Each group's +
  puts a view into that group from the choices an empty page offers. A tab drags onto
  another group's tabs (a line marks the place), onto the middle of a group to join it,
  or within a quarter of a group's side to open a pane there; the empty strip beside a
  group's tabs drags the whole group the same ways, keeping its tabs. While something
  drags, each side of the page takes it as a column or row a third of the page.
  Double-clicking that strip shows the group alone in this browser tab until Restore.
  Tabs narrow to their icons before they scroll, the shown tab keeping its name, and a
  view's controls take a second row when the group has no room for both. A file's name shortens
  in its stem and keeps its extension; tabs short of room share it evenly, and one without room
  for a few letters is its icon alone. Each change is one
  conditional write of the saved layout, the same the commands and the Agent use, and
  Undo reverses it. The command palette offers split, move, close and undo for the
  focused view. Below 768 px nothing drags.
  A stage narrower than 640 px, as in a small window with the panel open beside it,
  shows a layout of several groups one view at a time with all its tabs, as a phone
  does; the saved layout is unchanged. New workspace, under Studio in the sidebar and in
  the command palette, makes an empty page of the person's own (Workspace 2, 3, …). An
  empty page offers the Notebook, Sessions, Variables, Plots, Data flow, Servers, the Terminal,
  Files and the project's files by kind; a group's + offers the same on any of the person's
  pages. A file opens in the view it has elsewhere in Studio, the Notebook in a pane right of
  what is there. The person's workspace has no bar of its own above its views. A workspace
  closes from the × on its sidebar row or Close this workspace in the command palette: its
  views go with it, so its terminals hang up, while its files, documents, sessions and
  conversations stay; a notice offers Undo, which brings it back with its views. Pages cannot
  yet be renamed, and closed ones still count toward the 32 layouts a project keeps.
- **View headers** give each view's controls one form, whichever component puts them there,
  also on a file's page and atop the notes: words and an icon on no ground until pointed at,
  the view's main action (Run) in the accent, a choice of forms (Notebook or Console, Read or
  Edit, Fit or 100%, R or Python) as one well with the chosen one raised, and Highlight changes
  as its words beside a bar in the Agent's colour. A control is there while it can act: Save
  while the text has unsaved edits, Review selected text and Ask the Agent with a selection, the
  highlight while Agent or disk edits remain (Documents 0.4.9). A file with one language has one
  Explore in R or Python button. The tabs give way to the controls, narrowing to their icons,
  down to room for the shown tab's name and every other tab's icon (168 px for one tab, 44 px
  more for each other); below that the controls take a row of their own, and a control that
  comes with a selection can then move the view.
- **The Agent panel** opens beside any page from the Agent button at the end of the
  tabs' bar, from a conversation in the sidebar, or from Continue on the Agent page. Its one header is the
  conversation's title and Close; New conversation joins them while the sidebar's Agent list, which
  has its own, is not on screen. The title opens the project's conversations, the same ones the sidebar
  lists, to change the conversation without leaving the page; its last entry leads to the Agent
  page's full list. A new
  conversation shows only what the Agent can do here. In a tab on this machine it holds conversations with
  Claude Code or Codex started in Rho: follow a streaming reply and its actions, reply,
  stop a turn and return to it after a reload. Its left edge drags, or moves
  24 px per arrow key, between 280 px and 760 px (at most 60% of the window); a
  double-click returns it to 340 px, and each browser keeps its own width. One chip under the message box
  names the model (Default model until one is chosen), its provider, the effort and what is switched on: the saved choices
  for a new conversation and the open conversation's own, changed between messages. It
  opens a short menu with a row per setting the Agent offers (the Agent for a new
  conversation, the model with its search, effort, mode); a row opens its list in place,
  an On/Off setting is a switch, and Escape steps back, then closes the menu, not the
  panel. Each ending names the model that answered. The panel renders the retained
  record rather than protocol events: the
  Agent's last words stay open as Markdown prose, lists, code with Copy and tables
  that scroll sideways with their numbers whole; what it did before them folds into one line ("Worked · Ran 8 commands ·
  Edited 1 file · 6 choices"), open while it works. Inside, each tool step names what it
  did (`Read data.csv`, `Ran Rscript analysis.R`, `Wrote results/summary.csv`,
  `Called data.page`) with an icon for its kind and the Agent's title and reported path
  behind a disclosure; files are counted once; answered choices stay in the fold. Each
  message ends with its outcome, model, time and Copy; a failure the Agent's last words
  already state is shown once. A native permission request is
  an amber choice card. The message box is one rounded surface with the settings chip and
  a round Send or Stop; under it, the plan entry in progress and the context and cost
  the Agent reported open a card with context as a bar, the cost and the whole plan. New activity is followed only while
  the person is at the end; scrolling up keeps the position and offers "Jump to latest". The Agent's tool status and
  reported path are distinct from Work progress's independently observed files.
  Sessions started elsewhere are listed with where to continue them. In an open
  workspace it also shows the Agent's recorded work and linked questions. A tab
  opened from a narrower link keeps a request draft for an external Agent: copying a
  request is not sending it or receiving a reply.

Connection & access, at the sidebar's foot, opens a drawer: the focused document's Changes, then
the connection (its state, when it was last read, Refresh or Reconnect, and why the service did not
answer) and this tab (this machine or a link, its folder and expiry, what it can and cannot do, and
for a link the way back to this machine's access), each as a card. With the sidebar hidden, the bar says the
connection's state. Between 768 and 1023 CSS px the sidebar folds away while a Studio layout is
open and comes back with the Overview. Narrow screens show one workspace view at a time.
Closing a panel does not cancel work.


## State and code

`web/main.tsx` owns navigation and session observation. `web/home.tsx` handles project
entry, `web/overview.tsx` the project sections, and `web/plugins.tsx` the installed
capability catalog. `web/shell/` renders the persisted composition tree and embeds
registered owner views. `web/agents.tsx` handles the explicit external-Agent handoff and the session list;
`web/conversation.tsx` shows a conversation started in Rho. Its presentation comes
from `src/conversation-presentation.ts` (text, action lines, folded runs, plan entry),
and Agent prose is rendered by `src/agent-markdown.ts` with `web/markdown.tsx`.
`web/project-list.tsx` draws the sidebar's projects and `web/project.tsx` its tasks and
sources; the places are `placeTabs` in `web/main.tsx`. `web/sources.ts` walks the project folders
within its limits, names each file's kind and orders each kind's files for the sidebar,
its page and `web/preview.tsx`, which shows one file in place. `web/agent-now.ts` reads the running
turn's record (`conversation.read`, last turn) and maps its steps to project paths;
`web/canvas.ts` resolves a file's owner view (`viewFor`) and places it in a workspace
with one conditional `composition.apply`, through `document.open` for text and `agent.activity.capture`
for a CSV or image. Following is a tab-local choice; the workspace layout is saved.
Every owner view receives the shell's services (`ShellServices` in `src/ui-contract.ts`,
made in `web/shell-services.ts`): a linked project file opens in place, or in the
workspace on screen in Studio; an image is read as its current bytes (`readImage` in
`web/previews.ts`, at most 64 per page of 8 MiB each, past which the view shows its
description); `web/languages.ts` gives Python, R and Markdown to the editor and to code
in rendered text, one set of token classes coloured in `theme.css`.
A command the Agent ran shows how it ended (its exit code when the Agent reported one; a
command that ran and failed is "failed", not "refused"), how long the call took from its
last description to its result, and the last lines it printed, opened at their end, in
the panel row and the Graph's run card and details (`commandEnd`, `stepDuration` in
`src/conversation-presentation.ts`). A leading `rtk` output wrapper is left out of the
command's name; the row's details keep what ran.
`src/work-graph.ts` builds the Graph from `conversation.read` records (a finished
message keeps the project files that changed on disk while it ran) and the folder walk
(`project.entries` gives each file's `modifiedAt`): questions, file versions and runs with their
reported, named and observed edges (`ranFiles` tells a script a command ran from one it only
looked at). `src/work-layers.ts` builds the levels on it without a DOM: the workspace, lines of
work, messages, activities and steps (`buildWorkLayers`), the touches between work and files,
the statements of the notes with the step that wrote each, and the reads over them
(`trajectory`, `links`, `shownAs`, `lineFiles`, `flows`, `support`). `src/layers-layout.ts` places
what is open (`layoutLayers`; `sizes.roomy` is the count of lines past which closed cards are
brief). `web/work-turns.ts` reads every session for the Graph, `turnLimits.sessionsAtOnce` at a
time and each in pages of `turnLimits.pageTurns` messages. `web/graph.tsx` draws the levels and
the inspector; `web/timeline.tsx` draws the timeline, also the Overview's `WorkStrip`, as
`src/timeline-layout.ts` places it without a DOM (`layoutTimeline`, `timelineSizes`). `web/timeline-events.ts` reads each plugin's `timeline` read named in
the catalog, and `src/timeline-events.ts` places its events in lanes by principal. `src/answer-board.ts` derives the Overview's answer board from
the same graph: `answerBoard` gives each file and command of a message a role,
`boardThreads` keeps a later question that made no results with the answer it asks
about, and `src/asking.ts` writes and reads back what a question was asked about.
`web/answer-board.tsx` draws the board and records decisions (`conversation.decide`);
`web/console.tsx` draws the Console from the same graph, with the person's command line and
records from the Console plugin's `./ui` (`useCommands`, `useCommandLine`, `CommandLine`,
`CommandRecord`); the Agent's commands and the managed runs stay Rho's.
The live sessions' views come from the Kernel plugin's `./ui` (Rho-plugins, Notebook 0.4.0):
the Notebook, Variables, Plots, Data flow, Servers and a value's view (`rho.notebook`,
`rho.variables`, `rho.plots`, `rho.flow`, `rho.servers`, `rho.object` at version 1), registered
in `web/ui-entries.json` and drawn through the registry like the other plugin views.
`web/entries/kernel.tsx` hands them the page's services from `web/shell/workspace-views.ts`:
opening a value or a server's file as a view, code waiting for the Notebook's line, saving the
Notebook's form with the page, which views the page has, and a conversation's share of the
sessions. Highlighting and Markdown come from the shell services (`highlight`, `markdown`).
The plugin's `./code` finds the statement a script line runs (`statementAt`), writes the code
that loads a table or runs a script, what each cell read from which cell (`cellRelations`), and
Data flow's graph of values from a session (`sessionGraph`) or a script's text (`scriptGraph`);
`web/entries/documents.tsx` sends a line through the page's `runCode` shell service, draws a
script's graph with the plugin's `ScriptFlowView`, keeps the chosen value (from the graph or the
cursor's line, `graphNodeAt`) and marks the lines behind and in front of it (`graphMarks`).
The HTML page view is `html.reader` from Rho-plugins (HTML 0.1.0); Rho gives it `pageFrame`, the
service's `/frame.html` (sandboxed, with its own policy and no network; the page's policy adds
only `frame-src 'self'`), and `fileBytes`, a file snapshot's bytes (`readFile` in `web/previews.ts`).
`web/project-skills.tsx` draws the project Skills page from `skills.list` and `skills.read`;
`web/skills.tsx` draws the Rho Skills catalog from the operation, Server, Extension and
Agent-local sources. `web/skills-work.tsx` holds the project list read, the authors and the
Overview's Skills section, and hands a chosen project skill to the project page.
The Notebook's views share one `kernel.read`; inside a conversation's Studio the Notebook is
scoped to the conversation's principal, its start and the moment shown. `web/explore.ts` places the Notebook
(`addBeside` in `src/shell-layout.ts`), values (`addWithRoom`) and Variables and Plots
(`addAtEdge`), loads a table and
makes the person's pages;
the Kernel plugin's `./code` writes the code; `web/page-add.tsx` lists what a page can add.
A conversation's Studio (`web/studio-process.tsx`) reads its record, builds the graph
whole and as cut at the moment shown (`turnsAt` in `src/replay.ts`), takes each file's
role and kept versions from the whole record (`studioFiles` in `src/studio-layout.ts`)
and builds the time view with `studioRows`. The list in `web/studio-flow.tsx`
opens only the front file of a stack near the viewport. The shell supplies the
same view owners across layouts. Tabs and Split use `studioTree`. A saved
arrangement takes precedence and accepts new views through `studioMerge`.

In a conversation's Studio, ask the Agent to make an interactive panel for the
current task. It can write a self-contained `*.rho.html` file in the project
root. From a filter or selection event the page can call
`window.rho?.select(items, filter)` synchronously. Each string in `items`
identifies a selected item. The optional filter describes the current choice.
Send an empty list to clear it. A draft holds at most 64 labels of up to
320 characters each, a filter of up to 240 characters and 8 KiB in total.
Narrow an oversized selection or remove the attachment before sending.
The page has no send operation. The person can inspect or remove the
selection before sending it with the next message. The host treats these
labels as untrusted data. A regular HTML page or a replay has no selection port.

`src/project-notes.ts` reads the notes' sections and session markers (`notesSections`,
`sessionTitles`, bounded by `notesLimits`) and writes the instructions a session is
given; `web/project-notes.tsx` keeps the notes' one buffer open for the project, saves the
person's edits and draws the panel. `src/notes-meaning.ts` reads each section into
statements with the files they link (`notesMeaning`, `fileDescriptions`) and traces each
to the kept notes versions (`traceStatement`); `web/meaning.ts` reads every kept notes
version, `meaningLimits.versionsAtOnce` at a time, and `web/choices.tsx` draws a choice's options. `src/file-describer.ts`
reads a file's facts (`fileFacts`, `describeLimits`) and chooses what a file holds as shown
(`holdsOf`); `Conversations` checks the project while a message runs and asks the Agent
component's `describeFile` for the sentence. A figure goes as an image when the Agent
component's `./models` finds the model on models.dev taking images, else `figureContext`
gathers what made it. `web/holds.tsx` draws the line with its source and the cost of its
call. The session popover in `web/conversation.tsx` holds the person's switch for
describing (`describeFiles` in `web/agent-settings.tsx`) and the conversation's spend.
`src/studio-chapters.ts` names the parts of a message. The views find their file and
moment through `web/process-context.ts`; `web/shell/process-views.tsx` frames a file's
versions and `CommandPane` in `web/console.tsx` shows the conversation's commands. For the Graph, `foldVersions` merges a message's versions of one
file and folds its unrelated commands (`foldLimits`); the `WorkStrip` keeps every step. `web/previews.ts` reads the card and Overview previews from a captured
snapshot, or a registered result at its exact version: at most 16 files, two at a time, figures
up to 2 MiB and tables to 3 rows by 4 columns.
`web/work-progress.tsx` reads `project.work.read` for the local person's project
Overview: Agent-reported plans/usage, retained native source identities and current
referenced files. Under the answer board it shows a conversation started in Rho only
while it waits for a choice (without the board, also while it answers), and links to
the Agent page for the finished ones; references the observation left out are counted
under the file list.
`web/agent-manage.tsx` draws the Agent page's tabs from the conversation summaries in
the snapshot and `conversation.list` for the trash; an opened row reads its latest
four messages through `web/agent-work.tsx`, the same step model as the panel.
`web/agent-settings.tsx` keeps one copy of `conversation.settings.read` per tab for
the Agents tab and the panel's settings menu (`web/settings-menu.tsx`);
asking an Agent what it offers (`conversation.settings.check`) is always the
person's click. The Agents tab adds an ACP Agent (`conversation.agents.add`) when the
person clicks Add on one found installed, types its command, or clicks Use in Rho on an
Agent connected from its own window whose command Rho knows; an added Agent's settings
show its command and Remove from Rho. An Agent that offers no settings says so in the
message box rather than offering to ask.
Shared notes opens `project-notes.md` in the existing Documents owner. A failed work read keeps the previous
view and offers Refresh. The cursor invalidates the read model; individual sources
and resources retain their own versions.
Work progress shows one card per conversation of an Agent, whichever way Rho came to
know it: the conversation in the Agent panel, the session the Agent keeps in its own
files, the same session seen while another window runs it, and its activity kept by the
Host are one card. A card names its Agent and its state, shows the plan, usage and latest
reply Rho has, and opens the conversation in the Agent panel; none says where the
session began. A permission choice waiting in another window is said to wait there, and
the Agent panel continues such a session once no other window holds it. The visible Overview rereads external projections every
1.5 seconds; it does not start a collector, Agent or Host. Turn cancellation keeps
unfinished tool outcomes unknown and does not claim all native processes exited.

The browser calls the existing `BrowserClient` contract. Document content, undo,
conditional save, execution identity, output and versions remain with their existing
owners. Views of the same document do not acquire independent document buffers.
Opening exact results uses both resource identity and version. Reconnect only reads.

A linked result initially opens as a local view. When the person arranges it, Rho
includes that exact descriptor in the same conditional composition write as the
split or move. The original view and its selection retain their own version;
reload restores the saved arrangement. No unrelated preview is saved with it.
The [base-R episode](records/BASE-R-EPISODE.md) exercises this path with a real Agent reply.

Opening the service URL on this machine is the access: the tab starts as the local
person, so there is no link to redeem, no session credential in tab storage and no
first screen asking for one. A deliberately narrower link (`rho --pair`, one folder
or an expiring tab) still arrives as a one-time code in the fragment. The tab
[waits for the exchange](records/ARCHITECTURE-CLOSEOUT.md#pairing-during-startup)
before listing projects or loading a workspace. It keeps an accepted credential
only in this tab's session storage. If storage fails, the project stays closed.
A rejected link displays a notice when the tab falls back to local access.
Leaving a link forgets a credential and preserves open views, unsaved edits
and running work.

A request draft is scoped to the project and to the principal using the tab in
session storage. It is local preparation, not a saved project document or Agent
message. Using this machine's access instead of a link forgets only that link's
credential. The existing Documents editor owns acknowledged document recovery; a
view change makes no new save claim.

A conversation's messages, steps and endings belong to the service's record, not to
the tab. The tab keeps only an unsent message per conversation and the identity of
a message being sent. When the reply to a send is lost, Retry sends that same message
once; when the service refuses it, the words go back into the box. A session started
elsewhere opens in the same panel with its history, its turns marked with where they
were sent, and its next message continues that session. While another window holds
it, the box is disabled with where it is open and a link to continue a copy; Rho
reloads a session whose record changed after its own last message.

The palette and responsive dialogs use native dialog focus containment and Escape.
Typography, color and layout are implemented in the three CSS files under `web/`.
These are current implementation values, not an accepted design system; they change
when a reviewed result calls for it. The shared CSS variable interface lets owner
views use the application's colors.

## From source

`npm run dev` serves the browser application as `web/` is on disk, through Vite's dev server on
this machine (port 5173 or the next free one; `--port`). A saved stylesheet shows in place. A
saved component shows once the page has reloaded itself, at the same address. The page stands in
front of a built service (`dist/`). Without folders that is the Rho already running on the folders
`rho` uses, which is left running when the command ends; when none runs, one is started for the
run and stopped with it. `--root` and `--state-dir` choose other folders, such as a throwaway
project folder, and `--example off` leaves the shipped project out of a new state. Changes under
`src/` need `npm run build:service` and a new service, and a plugin's views follow that plugin's
own build.

The service still answers only its own origin. The page server passes its own page's requests on
as the service's and passes any other origin on as it came, which the service refuses. A view's
rendered receipt names the selected browser build, so a receipt from this page is refused.
`test/dev.test.mjs` starts the command on a throwaway folder and checks the page, both service
cases and the refused origin.

## Verification

`npm test` (and targeted suites `npm run test:ui`, `npm run test:studio-layout`,
`npm run test:work-graph`, `npm run test:capture`, and `npm run test:screen-check`)
exercises browser state, Studio composition, conversation and ACP turns, source
browsing, work-graph folds, deterministic paint-settled capture, and multi-viewport
layout checks (`390x844`–`1440x900`) in headless Chrome without substituting fake
service contracts. For multi-session live Agent trials and controlled ablations, use the
dedicated sibling research repository `../Rho-research` (`npm run trial:agent`).

Only executed checks in [Status](STATUS.md) are current evidence. Native physical
IME behavior and human usability require their own evidence; functional browser
checks show that paths work, not that screens can be read without observation
(see the [base-R review](records/BASE-R-EPISODE.md#review-of-the-2026-10-25-run)).
