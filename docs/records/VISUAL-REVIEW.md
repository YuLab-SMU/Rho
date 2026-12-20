# Reading the same work across views

On 2026-12-17 we replayed the [three project tasks](PROJECT-READING.md) on
copies with an isolated service and runtime. We followed the report, lesson
and tree before changing the workspace. We compared browser captures and
repeated actions in the application. No human participants were observed.

## Opening a running session

On 2026-12-19, starting Python in Project notebook left Sessions in front.
The tab called Notebook still said Python had not started. That tab had its
own sessions. Choosing the same server there could request another allocation.

Sessions now opens the notebook and language returned by the start request.
The session menu also opens that notebook from Notebook or Console. In a
400-pixel browser window, two local Python processes ran in separate notebooks.
The R draft with Chinese text stayed in its original notebook. Switching
sessions sent no cells. Running the pending Python cell returned 42 in the
selected process and left the other process at zero cells.

With a simulated Slurm scheduler, the prompt warned about a new job and
offered the existing one. Returning to it and running a cell used the same
session and only one allocation. A separate restore recovered the saved value.
A refused start showed the scheduler error without a successful start entry.
In a live workspace the menu distinguished R and Python jobs on the same
compute node. Switching between them kept their job IDs and ran no cells.

## Saving before a Slurm time limit

On 2026-12-19 a running R session showed elapsed time from a single sample.
Its previous allocation had expired with no new checkpoint. We scheduled
one save through the existing kernel for the current job, two minutes before
its limit. After the process ended, the record still listed all four values
and automatic restore. We left the cluster queue untouched.

With a simulated scheduler and real R and Python runners, the new host timer
saved idle sessions without an open view. A busy cell finished before saving.
A blocked directory left the prior checkpoint available for explicit recovery.
After repair, another completed cell saved fresh values. In a 410 px browser,
Sessions showed the countdown and the four saved R values. After the test
runner exited, the next cell restored those values and returned 110 for the
sum of rides. A connection loss through expiry or a cell that never returns
to idle can still leave later work unsaved.

In Console, the server chooser opened upward into a clipped window header.
Only its shadow or the last line remained visible. The shell now places the
chooser over the workspace. At 390 px in Studio and 1050 px in By time, both
locations accepted pointer input and Escape returned focus to the trigger.

## Selecting points in Console

On 2026-12-19 a retained R plot showed a PNG without its recorded diagnostic in
Console. Its original session could not load `svglite`. Console reduced the next
live plot to a link. We installed a compatible CRAN archive of `svglite` in a
personal R library using a working compiler on the allocated compute node. We
ran just the drawing line using the restored table. The job and process stayed
the same. The new figure bound all six points. Hover showed hour 4 and 34 rides.
Click selected one point and a drag selected three. The selection offered table,
note and Agent actions. Escape cleared it.

In a disposable project, a blocked library produced an installation error.
A retry downloaded `gridGraphics` from CRAN into a temporary library. Repeating
the identical drawing command initially gave no output. R now compares snapshots
within the current page and records a new page even with identical values.
A 390 px browser replay verified the error, retry and selection after ending R.
The automated test restores a local dependency for the retry so it works offline.
A general CRAN install can still fail on incompatible system libraries or compilers.

## Sending a sticky note

On 2026-12-19 we marked an image region in a temporary project, wrote a
Chinese audit note and clicked **Ask Agent**. The browser received HTTP 200
for `annotation.update` and HTTP 400 for `conversation.send`. The second
request lacked `changeId`. The card showed both a schema error and **Sent to
Agent** because it treated the saved handoff request as confirmation. The
local test Agent received no additional message.

After giving each operation its own typed request and change ID, we saw the
note ID, chart position and text in the original conversation. We also tried
**Ask Agent** from the composer while the test Agent was busy. The note
survived the refusal. A first attempt at showing a page notice left the
warning visible after recovery. Moving the outcome to the saved card let
**Nudge Agent** clear that warning and send once without creating another note.

We dropped a response after the service accepted a subsequent message.
The card asked us to check the conversation and the service recorded one
new turn. Reopening a card with only a saved request showed **Requested**.
With no conversation, simulated clipboard denial and success produced an
error and **Prompt copied** respectively. Neither started an Agent.

## Running on a compute node

The first resource check showed a direct R session on the login controller.
On 2026-12-19 we used a disposable shared directory and separate one-CPU jobs
with two-minute limits. The server check and Files stayed on the login side.
An R job on a compute node printed six rows and drew a 1008 × 720 PNG. Slurm
buffered a subsequent print without a newline. Terminating the runner's output
marker with a newline let the next cell print the row count without changing
the displayed text. At 480 and 360 px the dark Sessions card showed the worker,
login host, job, partition, limits, allocation, step use and node load. The
controller reported memory in the request and omitted it from the grant.
Refresh kept the two original cells.

Two successful runs initially ended with signal 9 in accounting when the relay
stopped. Closing input before escalating let the final Python job finish with
exit code zero. We interrupted a sleeping cell, reattached to the same job and
PID, then read a value retained by that interpreter. A 390 px browser check
covered an invalid partition, corrected settings and a blocked direct session.
Simulated refusals, a login host and a mismatched allocation ran no setup or
cell. No GPU or long queue was exercised.

## Where a remote session runs

On 2026-12-19 the Sessions card showed a remote alias and a PID. The runner
had already reported its hostname. A separate check found it on a Slurm
controller with no job detected. The node was idle in Slurm while the live
R process held memory. These facts describe different resources.

We checked supervised and direct R sessions over Hoploom in disposable folders.
Both reported a host, CPU time, one thread and about 66 MiB resident memory.
Refresh left the cell count at zero. We inspected dark cards at 535 and 360 px.
After three metrics wrapped onto two rows, shorter labels let them fit together.
A 390 px light card used a real Python runner with a simulated scheduler reply
to check a two-node allocation, differing request and grant, GPU count, time
limit and step statistics. A failed identity check retained the last timestamp
and values. Refresh after recovery removed the old allocation. No Slurm job
was submitted. The job figures are test data.

## Asking about a failed cell

On 2026-12-19 a remote R 4.5.2 session printed six rows, then exited as the
runner tried to draw its PNG preview. The server had no display. The default
Xlib device failed and Cairo drew the same plot. In a fresh session, running
only the last line passed the R function `profile` to `plot` because the
data frame had never been defined there.

We replayed the unchanged example in a disposable server folder over Hoploom.
The old runner exited. With the new runner the Studio browser showed six rows
and a 1008 × 720 plot. In a separate check an invalid device produced a cell
error, then the same session still had all six rows and drew again.

The Console had no action at either failure. We checked **Ask Agent about
this error** in a 390 px Console, a 1320 px Notebook and the remote example
in a 1300 px dark workspace. The editable question identified the selected
cell and included its code and diagnostic. A Python process that exited after
printing an error tested recovery of a diagnostic from ordinary output.
A second click kept one copy and preserved a Chinese draft. No message was sent
and no cell was rerun by the action. We did not evaluate an Agent response.

## Keeping a file connection open

On 2026-12-19, opening an unseen directory still waited for a Hoploom
command even with a shared SSH connection. We timed a single command
serving several reads. In a disposable project on the same real server,
the plugin read five small directories in 10–20 ms each after connecting.
Reading the 298-byte script took 11 ms. No analysis session started.

In Chromium, **Keep connected** took about 1.8 seconds to reach **Ready**.
Reloading the page renewed the connection before we selected the server.
Across two reloads, opening Files at the root took 349 and 374 ms, including
the view change. Clicks into four uncached subfolders took 47–119 ms.
An earlier run included a 221 ms visit. The script editor took 212–829 ms
to appear. These are individual observations with small folders. We checked
the connection control in a narrow pane and at a 390 px viewport.

The disposable transport recorded one command across renewal, folder
changes and document opening. A separate command handled the save.
Tests exercised a dropped connection, a changed root, a stalled read,
idle expiry, invalid replies and a rejected Agent grant. A failed probe
after expiry exposed a stale connection record. With the fix a subsequent
ordinary listing succeeded.

## Returning to a server folder

On 2026-12-19, four alternating reads of two small folders through
`kernel.place.list` took 3.63 to 3.75 seconds each. On the same Hoploom
host a timed login shell running `true` took 2.23 seconds. The directory
scan took 5 ms. Skipping the extra login profile for listings brought four
reads through the plugin to 1.56–2.07 seconds. Session startup was unchanged.

In a disposable Chromium workspace using that host, clicks to first visible
rows took 2.58 seconds for the root and 2.31 seconds for its child. Returning
to the root showed its previous rows in 25 ms and revisiting the child took
39 ms. The refresh icon indicated pending reads. Fresh results arrived after
1.82 and 1.87 seconds respectively. These timings describe that run.

In a separate replay we held the remote replies while navigating between
two previously read folders. Three visits shared two requests. Releasing
the replies showed a new file. A simulated disconnection cleared the old
rows and offered a retry. Reconnecting and retrying recovered the listing.
The same replay covered editing, conflicting saves and explicit downloads.

## Editing server files in place

On 2026-12-19, opening a server file made a local copy. Saving that copy left
the original unchanged. In the revised Files view the name opens the server
text and the download icon makes a separate copy.

In Chromium, we opened a CSV with a Chinese name through a disposable server
fixture. Typing left the original unchanged. The save button and keyboard
shortcut both replaced it, and Files picked up the changed byte count.
Reopening used one editor. An outside edit blocked the next save and left
both the draft and the outside edit intact. No project copy existed until
we used the download action. The separate copy still opened as a table.

With a real Hoploom host we created an example R script, opened it through
the application, added a Unicode comment and saved. Repeating the request
returned the original receipt. A separate server read matched all 298 bytes.
The disposable project had no user files and started no analysis session.
This checks direct text editing on that host. It does not establish preservation
of custom file metadata or exclude a race with independent writers.

## Server folders in Files

On 2026-12-19, Servers had its own folder list and a project copy had no way
back to its source in Files. The old command name also hid which Hoploom version
was in use. We moved the workspace's server folder list into Files and kept
host selection, checks and session defaults in Servers.

In Chromium, we opened Servers in a disposable project with a local stand-in
for Hoploom. Searching by tag and cancelling made no remote request. Open in
Files reached the remote root. A link outside the root was refused and the
breadcrumb returned to the root. Filtering by a Chinese filename, opening
the CSV and updating a changed copy all worked. A local edit blocked the next
update. A separate script with an unsaved editor buffer also kept its contents.
The project copy linked back to the focused original. The sidebar reused the
same Files window. No R or Python session started.

At 390 px, the first layout cut off the file extension. The revised row keeps
the suffix visible. We also checked the 1320 px layout. This replay covers
explicit local copies. It provides no evidence of two-way editing or of how
quickly a person can find these controls.

With Hoploom 0.12.1 on PATH and a second disposable project, we selected an
existing host and read the four expected folders. The session count stayed
at zero. The copy tests above used only the local fixture.

## Reading long commands in Console

On 2026-12-19 we opened a copy of City bike-share demand in three columns.
At 334 px wide, the middle Console had 16 commands and 15 separate horizontal
scroll areas. The reported screenshot showed a thick track under each long
command. In Chrome with overlay scrollbars, the ends disappeared off the right
edge. The prompts occupied a separate column with one mark per source line.

The Notebook plugin now puts the prompt on its source line. A wrapped line
continues with an indent. At the same width all 16 commands fit, and selecting
each command returned its original text. We checked light and dark views.
Notebook and table scrollbars use a thin thumb on a transparent track.

The [browser check](../../test/notebook.test.mjs) ran a Python cell in a
disposable project. It checked the selected code and prompt sequence at
390 and 1500 px, the continuation prompt after a wrapped line and horizontal
scrolling of wide printed output. The bike-share R session stayed closed.

## Opening the same windows

On 2026-12-19 we opened a copy of a completed conversation on a separate
local service. The conversation had 28 outputs and no manual workspace.
Choosing it in the sidebar showed the work. **Open Workspace** on Overview
opened an empty space. That button always looked for a manual layout.

The button now resumes the selected work. We chose `top20.tsv` from 21 TSVs
on the answer board and opened the workspace. The file appeared in the
step where it first opened. In Studio, the first implementation listed only
the three tables already loaded. The tab now lists all 21 in the same folder
and role. We chose `samples.tsv` and returned to its five-file batch by time.
Replay lists the files per step. A step without a retained copy of
`top20.tsv` reported that gap. A PDF now opens from its name on the board
without the broken image thumbnail.

After a split was saved, selecting an output outside the original pane
limit gave an unavailable message. Selecting it now opens a temporary
view. We saw both tables on returning to the split. In a separate manual
workspace we stacked three tables beside a PDF, moved one table into its
own pane, switched layouts twice and checked the two visible tables.
At 390 px wide the picker and both layout controls remained in reach.

[The conversation check](../../test/studio-follow.test.mjs) also selects
a file in Replay without moving the clock. [The ordinary workspace
check](../../test/studio-notes.test.mjs) switches images, types in an
editor, switches layouts and undoes the edit. The saved nodes and layout
version stayed unchanged. These are browser observations on copies.
They do not measure how quickly someone finds the controls.

## Reading an answer and marking its files

On 2026-12-18 we opened the last reply at 21:22:55 in the same completed
conversation. The time view cut the message at 240 characters. Expanding
it left heading markers, a figure caption without the figure and a raw
file citation. The record contained the figure, PDF, Markdown and tables.
It had no saved copy of the 38.8 MB archive.

After the change the first screen showed the author's conclusion and
figure. We enlarged the image, opened the methods and the per-sample
table, and closed the preview at the same replay position. The browser's
embedded PDF frame was blank. The new page viewer showed the saved
handout. The archive exceeds the ordinary snapshot limit, so the reply
shows its current project path with a copy action. A separate controlled
conversation exercised opening a current report with no earlier copy.

We copied the chart, saved mark record, handout, script and Markdown to an
isolated project. Initially, choosing the top note control still selected
data points. Saving from the chart toolbar put the card roughly 850 pixels
to the right of the selection. Folding it left no marker. The area layer
had only been mounted over the static image.

The two chart actions now name their targets. Selecting two lines and two
points showed **Add note** beside the pointer. We saved there and separately
marked a title using **Stick note on area**. After reload, three pins
remained, including the older mark note without stored bounds. Its original
marks supplied its position. Opening a pin showed the note beside the plot.
A caret on line 13 offered that line, and a two-line selection offered
lines 12–13. A note on a rendered paragraph reopened on line 5 in Edit.
A PDF pin stayed on the same region after fitting the page to the width.

The automated browser check also used a second PDF page, repeated paragraphs,
an unbound image and an interactive PNG with an explicit row map. It
verified that page 2's note disappeared on page 1 and could be reopened
on page 2. These are interaction checks on local data. We did not rerun
the analysis or add test notes to the original project.

[Linux CI](https://github.com/YuLab-SMU/Rho/actions/runs/50442473028)
exposed two gaps. Escape could dismiss the shortcut before the next frame
measured the selection, then the measurement brought it back. The old PDF
test waited for a browser frame. Its other checks identified missing links
to open and download the original PDF. We reproduced both failures locally.

Dismissal now cancels the pending measurement. The browser check sends
Escape in the same frame as a keyboard selection. It also waits for a
rendered PDF page and compares the downloaded bytes with the source.
During a separate check, clicking **Next** in area mode started a note on
page 1. Restricting the gesture to the drawing let us switch to page 2
without opening a note and mark the intended region there.

We then selected part of the saved handout immediately after choosing
**Fit width**. In four attempts the box began about 78 pixels below the
pointer. Its first corner used the overlay from the preceding frame.
Selection now measures the displayed page at each pointer event. Four
repeats placed the corner within one pixel. We saved a note, reloaded
the project, checked its marker at both scales and reopened it. All four
edges stayed within one pixel of the intended area.

## Folded activity in Studio

On 2026-12-18 the folded window in a person's screenshot said only
“Commands 7 commands”. We opened the same completed conversation at
20:59:09. Four commands had finished. Three Context7 library lookups
were still open. Replay stepped over their finish times because the
timeline used the starts of the calls.

We included the recorded finishes and checked the same interval again.
The folded card showed a read of the project files and three lookups.
The running count fell from three at 20:59:09 to two at 20:59:11.
At 20:59:12 all seven had finished. The ring rotated during playback
and stopped on pause. Before the first command appeared, the next
marker showed a time without revealing the command. Later, folding
Notebook kept the titles of cells 15 and 16 visible.

The first live browser check showed counts without the command text.
After the fix, folding Commands showed the script name. That check used
a controlled Agent in a disposable project. The completed conversation
was read from its records without starting a new analysis.

## Returning to the Notebook in Replay

On 2026-12-18 a person reported that Studio followed later work back to
the first Notebook window. The layout placed each window once. Following
the window therefore took the reader away from the update that explained
the new calculation.

We opened the completed Codex conversation in Studio on the original local
service. The record contained 19 Notebook cells. We used the saved times,
messages, cell IDs and outputs. We did not start an Agent or repeat the analysis.

- At 21:14:20 cell 15 showed its code and a running state. Continuing
  playback revealed the recorded output, including a median of 0.1944
  in the row for three groups.
- At 21:16:07 cells 14–16 followed the 21:13:28 update. With cell 15
  expanded, **Previous use** showed cell 13. Escape and **Back to this step**
  each restored the expanded view. In a repeat check the scroll position
  remained at 1676 pixels through opening and closing the preview.
- Playback placed cell 17 below the next update. Scrolling up paused it.
  At the end, cell 19 and the answer stayed in the stream.
- The same plotting script had different captured versions in two steps.
  A table without a capture at the selected point showed a missing version
  message. We did not substitute the final file.

The browser checks cover the recorded conversation in **By time**. They
do not measure user effort, validate the analysis or change live following.

## Interactive panels in a live conversation

On 2026-12-18 we opened Studio in Chromium and sent real prompts to Codex
through Rho on isolated copies. The browser selected items in the pages
Codex wrote. We used the original conversation for each follow-up. We
did not supply either page or play back recorded Agent events.

The first task asked for a filter over a local TAP report of 180 passing
tests. Codex wrote `regression-timing.rho.html`. The original file walk
had stopped at its budget. A refresh exposed the page, but a frame URL
with a query returned 404. Studio now rechecks just the project root
every five seconds during live work when the walk was incomplete. The
HTML component uses the existing frame URL and a private message port.

Selecting at least five seconds attached tests 127, 87 and 15. The message
was `把这三个优化一下`. The retained context contained all three labels.
Codex located all three tests and changed their timing or scheduling in
the copy. It had already listed the three slowest tests in its first
answer, so that exchange alone cannot distinguish picking from guessing.

For the second task we asked for a checklist made from the current Views
menu. The empty workspace followed the new conversation. The person's
request and Codex's explanation preceded Commands. A later explanation
of alternate labels preceded the new panel, which appeared automatically.
The pane showed three checks but the draft had none. The document record
had arrived after the frame and closed the port. The application suite
also failed at this step. After keeping the port independent of the
reading-position key, the browser regression passed three times in a row.

We reloaded the updated client in the same session and selected Files,
Sessions and Data flow, positions 2, 4 and 7 of eight. The draft showed
one, then two, then three labels. We sent only `把这三个优化一下`. Codex
named those three and changed just the three default descriptions in
`web/page-add.tsx`. We compared the file with its starting copy.
The form's labels are page-provided data. The host cannot verify that
a page describes its checks honestly. No human comparison was run.

### Files and Views

More tools exposed two scrolling containers in Views. The header now stays
put and only the list scrolls. Five existing TSVs, including a 3.5 MB
feature table, opened as tables here. The originally reported file failure
remains unidentified. Separate checks reproduced an empty file, a header
with 300 fields and inconsistent row widths. The first two now open as text
with the reason. The third offers Text in the table header. We also paged
forward and back across a UTF-8 character split at the byte limit.

## Windows by time and stacked files

On 2026-12-18 a controlled ACP peer read an orders table, reported a command,
wrote twelve CSV exports and a JSON record, then added a Markdown report.
We used an isolated service, real files and Chromium. Before this change,
one export appeared in Tabs and six in Split. We chose another export
through the output picker.

We repeated the run with By time. The first read, Commands, the export
stack, the JSON record and the report each had one window. Reading
`export-10.csv` brought it to the front. We selected `export-8.csv`.
It stayed visible when the report arrived. The report and the table were
both reachable through the picker. Switching to Tabs, Split and back
preserved the selection. A saved layout with only Commands reopened with
its original root and version.

In three of four early TSV checks, the command notification landed inside
a burst of writes. It split twelve files into groups of nine and three or
seven and five. A larger check split eighty CSVs at a timestamp shared
with another directory. Studio now groups consecutive files of the same
role and extension in one directory and turn. For display it also tolerates
up to 100 ms between such files when notifications or other folders interleave.
Different known runs stay separate. Grouping changes no event or attribution.
The command shows a single link only when all stack members changed during it.

The repeated large check had eighty CSVs in one stack, thirty documents in
different directories and a JSON record. We counted three document open or
capture requests through the first screen. We could select the eightieth
table, jump to the later report and return. The window list uses the files
in the conversation record. Missing or unobserved work can still be absent.

In a separate run, a command draft kept focus and its unsent text when
the report arrived. Deleting an unopened table produced an inline error.
The next table opened. At narrow widths the expanded list could push the
selected filename below the screen. After adjusting the scroll position,
we saw the selection at 690 and 422 px. We checked light and dark themes
and reduced motion. This exercise tests the interface with controlled
events. It does not measure human usability or model behavior.

Stepping through Replay showed the input, Commands and then the export
stack before the report appeared. Returning to Now kept the last sheet
shown during replay. It did not restore the original manual selection.

### Terminal records during the Studio checks

In the [first Windows run](https://github.com/YuLab-SMU/Rho/actions/runs/50309795365/attempts/1)
the terminal test expected retained output before it saw the stored flag.
The [retry](https://github.com/YuLab-SMU/Rho/actions/runs/50309795365/attempts/2)
caught a command still running when the test expected it to have exited.
A quiet terminal screen only describes recent output. The test now sends
each command once and waits up to eight seconds for the next command record
to settle. It checks the terminal, command and exit state before checking
attribution, saved output and pagination. An unknown result fails the test.
Both terminal tests passed in three consecutive local runs. The application
and terminal implementation were unchanged in this follow-up.

## Motion when Studio opens a view

On 2026-12-18 we recorded Studio in Chromium while a controlled ACP peer
read an orders table, reported a command, wrote exports and added a report.
At 1320 by 800 pixels the output picker moved Commands down 40 pixels in one
frame. Splitting the view cut the table height from 589 to 275 pixels in
one frame. Only tab positions and the selection indicator were moving.

We repeated those actions while following the conversation. The first view
now rises into place. Switching tabs brings the new pane in from the side
of its tab. The output picker opens above the work. A new pane grows beside
the one that remains, and returning to tabs expands the retained pane from
its previous bounds. The shared shell moves the view containers and keeps
one owner per view. A divider interaction takes over immediately.

In the first recording with motion, selecting a different export briefly
showed Commands while the new table opened. We kept the previous output
in its slot until the replacement had a binding. Repeating the selection
went straight from one table to the other. We also removed a separate
position animation that briefly drew two tab names on top of each other.
The report arrived in a background tab without moving the selected table.

One pass with an unsent draft exposed a focus problem. Returning to Commands
took the arrow keys away from the tab strip. Focus now travels with a view
only during the same move. Four consecutive arrow presses switched tabs
and left the draft intact. Removing the requested export before it could
open left the previous table visible with an availability message. Another
export opened successfully. We checked the narrow layout, a wide split,
keyboard and pointer resizing, and the reduced motion preference.
These checks cover the browser interaction. They do not measure reader
comfort or the behavior of a particular model.

### Opening a second editor during typing

A separate client changed an ordinary workspace layout while Chromium
typed in a Python editor. The new test file opened beside the first file.
In the first recording it wrapped into short fragments as its pane grew.
We now size the incoming content before revealing it. In the second run
the outer pane grew from 0 to 507 pixels wide. The editor inside stayed
507 pixels wide, with its first line 20 pixels high in the opening frames
and at rest. Adding Files as a background tab left keyboard focus in the
original editor. The typed function was complete and Undo removed it.
Both runs used disposable files and the public composition operation.

## Following a conversation in Graph and Studio

On 2026-12-18 a live conversation showed two progress messages and 22 steps
before the first output. The map was empty. The record correctly described
that work as read-only, but the map hid it. At the end, the map gave 38 files
their own cards. Replaying individual operations gave little indication of
what the person had asked or what the Agent had said along the way.

We read the completed record without running the task again. In the projection
at 2 minutes 51 seconds the open line now includes the question. The full
record has 94 steps and 130 graph events. It gives 12 message and failure
stops, including the question, nine progress messages, one refusal and the
reply. Four stacks of 11, 6, 8 and 3 tables leave 14 output cards. Expanding
them exposes all 38 paths. File changes previously assigned to a command
that started later now respect the recorded start time.

We then used an isolated order reconciliation project with a controlled ACP
peer in Chromium. The peer wrote actual files and sent messages in chunks.
The second chunk appeared before any output. A message named one export.
The other changes appeared separately and the stack expanded to show 12
tables. Stepping back cleared the selected file inspector. An early replay
kept the scale used for the expanded stack, making the message hard to read.
Following a message now brings its step into view at a readable scale.

Studio opened the running work in tabs. Selecting a table outside the initial
set exposed a render loop when the shell republished layout commands. Limiting
that subscription to changes in layout mode fixed it. The selected table
stayed visible when the report arrived. A person could then split the views.
The compact Notebook also let a long editor overlap its previous result at
600 pixels. Restricting flexible height to the new cell removed the overlap
at 600 and 380 pixels.

The browser test covers the stream, stack, replay and selected table. It uses
a protocol peer with known messages. The replay counts come from the earlier
record. Neither check measures time saved or whether an interpretation is
correct. A message can name a file without using it as evidence. An observed
change can still have an unknown writer.

### Returning with the Agent panel open

Reopening the completed conversation in the original dark theme at 1241 by
890 pixels left 653 pixels for Graph. The update text fit, but the initial
map scale was 30%. A single open line now starts with its work and outputs
together when they fit. The same map opened at 88%. The Go to menu reached
the inputs, work, outputs and conclusions. At Conclusions the two figures
and the notes appeared side by side at 100%. Fit still showed the full map
at 30%. At 390 pixels with the Agent panel closed, the work column opened
at 91% and the other columns were available in the menu. The change leaves
the multi-line overview and the person's explicit pan and zoom in place.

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

## Two-round blind persona review and follow-up fixes

On 2026-12-18 we ran two independent blind browser review rounds across isolated
copies of the three real projects (`clusterprofiler-lin-xiaoman`,
`Rho-Playground`, `ggtree-tutorial`), all 13 built-in plugins and both optional
runtime plugins (`Semantic figures`, `sclet`) at `1440×900`, `768×1024` and
`390×844` in Light and Dark schemes. Two simulated reviewers (Karri Saarinen and
Jeff Johnson personas) operated Chromium directly without access to the prior
redesign notes or source code and visually inspected captured screenshots.

Round 1 surfaced blocking and misleading defects across tables, charts, Review,
editor undo, command palette, theme propagation, process health and optional
plugin views. Follow-up changes in `Rho` and `Rho-plugins` fixed:

- **Tables and Charts**: lexical CSV `contains`, numeric `lt`/`gt` filtering and
  numeric sorting; right-aligned numeric columns and inline invalid-value hints;
  `Compare with…` version deduplication, prominent added/removed column banners
  and right-aligned numeric diff cells; dynamic `ResizeObserver` column refit
  when Studio splits resize panes; portaled viewport-clamped `Filter`, `Columns`,
  `Go to row`, `Plot…` and `Compare with…` popovers; keyless CSV `Plot…` opening
  a linked side-by-side scatter with drag-brushing, high-contrast selection
  halos, `user-select: none` on SVG axes and live `Charts → Show it here`
  previews.
- **Documents, Review, Skills and Overview**: clearing `dirty` and the tab dot
  when undo returns to disk bytes; inline per-file version switching, synced
  left-list hashes, distinct `Questioned` vs `Latest` rows, inline validation
  alerts, left-aligned first text columns in `Open original` and unified `Send to`
  conversation titles; surfacing `Unreviewed outside edit` warnings on project
  skills inside `Installed Agent Skills`; excluding hidden tool config files from
  Overview outputs and checking `.rho.json` sidecars before probing `figure.read`
  (removing blind `404` responses on static Overview PNGs).
- **Shell, Navigation, Graph and Theme**: first-open `⌘K` focus, iframe `⌘K`
  forwarding, `Manage Agents` / `Projects` / extension entries and `Escape`
  dismissal on `Create project`; portaling `AnchoredPopover` into active Top
  Layer `<dialog>` elements so mobile `390×844` `Settings & tools` renders above
  the drawer; always-loaded `.process-nav-badge` styling and healthy `R kernel`
  classification for direct child runners under a live `rho-service`; mutually
  exclusive `Agent Lens` and `Agent view` panels contained inside `.graph-canvas`
  so neither overlaps the `Line of work` inspector or `Agent` drawer; extension-
  preserving `Files` truncation; dark-mode tinted `.plugin-symbol` tiles and
  transparent-background agent icons; and clickable `.rds` handoff pre-filling
  `Semantic figures`.
- **Optional Plugins (`Semantic figures`, `sclet`)**: host dark-scheme syncing,
  CTM-aware circular tree framing and increased circular tip-label offset
  eliminating label/circle collisions, clickable tip labels, honest cleared-
  selection status, bounded in-memory `rememberState`/`savedState` persistence
  across `1440 → 768` resizes, structured `sclet` dependency rows distinguishing
  `Required · Missing` from `Unavailable (needs sclet)` and deduplicated
  `R version` labels.

Round 2 blind re-tests (with fresh isolated instances and no knowledge of Round
1 edits) confirmed the Round 1 fixes and uncovered the mobile drawer Top Layer
stacking, narrow-pane popover clipping, dynamic table column resize, Graph
overlay stacking, Overview `figure.read` 404s, scatter drag-brushing and
circular tip-label offset issues fixed in the second pass. Rho selects Core
`19b7ed7` and Plugins `6588f0b`. Both owner builds,
`Rho-plugins` full test suite, `Rho` contract/docs/browser/extension/process
tests and Chromium visual replays passed on the final build. As before,
simulated persona reviews check concrete interaction and visual paths; real
human usability, live external LLM reply quality and `sclet` execution with
installed single-cell packages remain unverified here.

## Findings and plugin checks on 2026-12-18

We reproduced the four [Linux failures](https://github.com/YuLab-SMU/Rho/actions/runs/50216718943)
on macOS. Three checks still expected earlier text. In Chrome, the selected
finding named `monthly_ozone.csv` as changed. Opening the saved table showed
26 observations for May while the note still reported 24. Console's details
identified Terminal as a Studio view. The MCP check now compares the Documents
summary with the first sentence supplied by the installed plugin.

The stylesheet check could not see icon colors supplied inline. We declared
defaults on each icon and kept the plugin overrides. In light and dark mode,
the computed foreground and background colors matched the previous build for
all 13 built-in icons and for an icon with no overrides. All 15 tests in the
four affected files passed locally.

The first full local run timed out waiting for a second popup after docking
Files. The unchanged multi-window suite passed three times on its own. With
test concurrency reduced from five to three, the full run passed 527 tests
and skipped three Windows cases. The cause of the timeout remains unknown.

## Switching notes in a companion window

On 2026-12-18 the [next Linux run](https://github.com/YuLab-SMU/Rho/actions/runs/50233357392)
passed those four checks but timed out earlier in the multi-window test,
waiting for the editor in `记录.md`. We delayed one layout read by 450 ms in
a local replay. The click on Edit reached `初稿.md` while it was still selected.
When `记录.md` opened, it was in reading mode.

The test now waits for the requested heading before editing. After docking,
it waits for the companion indicator to clear and the note to appear before
opening a new window. With the same delay, Edit reached `记录.md` and the
shared draft, undo and window checks passed. The delay was confined to the
replay.
