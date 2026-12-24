# Rho for WorkBuddy

With the connector enabled, ask a data question in WorkBuddy. Its [Skill](connector/skills/rho/SKILL.md)
directs the Agent to use the current Studio, draw in the shared project Notebook and check
the visible result before replying. A chart request leaves the table and the plot together.
The person can open the producing cell in Studio or continue in WorkBuddy. The Agent
should respect a request to keep the answer in chat or use another tool.

## Finding the conversation

Open the same project folder in both apps. Rho lists matching local WorkBuddy tasks
under **Conversations** using the first question as the title. Select it to see the
question, public updates, tool steps and reply. Select **Workspace** to keep that
conversation beside the table and plot on desktop. Reloading restores the selection.
Continue the original thread in WorkBuddy. Sending from Rho starts a separate copy
with the selected Agent.

Rho reads WorkBuddy desktop history separately from connector activity. The service
needs access to the local `~/.workbuddy/projects` directory. Set `WORKBUDDY_HOME`
to the data directory that contains `projects` if it lives elsewhere. Session IDs
and working folders must match. For Bash, Rho reads the command and optional
description. For a completed Rho Notebook command it also reads the cell ID
from the reply. Completed file tools can identify a table or script by its
project-relative path. The reader excludes edit content, raw output and automatically
attached context. If WorkBuddy has no matching local record, tool
activity alone cannot reconstruct the conversation.

### Moving through Studio

- In **By time**, click **Oldest first** to put the newest entries first. Drag
  either end of the range or use the arrow keys to move between seconds with
  recorded activity. **Reset time range** restores the full interval. Select
  **Load earlier** when more than the latest eight turns are available.
- The range selects messages, commands and windows by when they appeared.
  A file window shows its current contents. Use **Replay** to inspect the
  retained history. Workspaces with only session order support reversing that
  order without assigning times to windows.
- Expand a command to read the full line. Steps with missing, oversized or
  potentially sensitive command text stay in the activity record. Review any
  command before reusing it. The filter cannot detect every secret.
- Click a table or script preview to open its full Studio window. A table
  shows up to six rows and four columns. A script shows its first seven
  lines. Repeated use of one path shares a card at its first appearance.
  **Current file** can include later changes. **Unsaved edits** refers to the
  shared editor buffer.
- Click a Python or R cell to open that run in the Notebook. The card shows
  up to seven lines of recorded code, four lines of printed output and any
  error summary. A table printed as text stays with the code. A CSV or TSV
  written to the project gets its own table preview.
- In **By time**, a Notebook plot appears when its cell finishes. Click the
  image or **Open in Studio** to see that exact output in **Plots**. Studio
  opens a Plots window if needed. A saved image remains available after the
  session ends. Viewing it does not run the code again.
- The timeline checks the latest 500 Notebook cells for outputs linked to this
  conversation. It skips unlinked plots, even if they were created at the
  same time. These previews are separate from **Replay**.
- Use **Open in Studio** on a card, shown as a layout icon in narrow panes.
  **Windows** also lists windows by name. Select **Plots** in the project
  workspace to see the chart or **clinical.csv** to inspect the table.

## Local development

The local entry pairs a custom MCP connector with a companion Skill. The packaged CLI
connector carries its own Skill. Use one installation at a time. Disconnecting the
marketplace connector leaves projects and running sessions in place.

1. Build this checkout and run `node adapters/workbuddy-rho/build.mjs`. The report gives the
   package, local Skill and zip paths. The local connector uses this checkout's `dist/cli.js`
   and the running Rho service. Use the matching web build for automatic side results.
2. Install the generated `work/workbuddy-rho/local/rho-studio-local` folder as a local
   WorkBuddy Skill under `~/.workbuddy/skills/`. Refresh this copy after rebuilding.
3. Add `rho-studio-local` in WorkBuddy's custom connector settings. Merge this entry into
   the existing configuration and leave other entries intact. Substitute absolute paths.
   For an isolated Rho service, append `"--state-dir", "/absolute/state/directory"` to
   `args` for each additional registry. The default registry is checked last.

```json
{
  "mcpServers": {
    "rho-studio-local": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/Rho/adapters/workbuddy-rho/dev.mjs"]
    }
  }
}
```

4. Enable that connector and start a new task in the project folder. After changing the
   connector process, toggle only that service. The companion Skill tells the Agent to
   skip it when the task does not expose `rho_studio`. Tool choice still depends on WorkBuddy.

[The local entry](dev.mjs) exposes a single presentation tool over stdio. Both builds call
[the same Studio helper](connector/skills/rho/scripts/studio.mjs). It requires the exact
registered project root and a running service. It uses `rho tool --as workbuddy` and returns
the matching command for the Agent to run a cell from its own shell. It accepts no code,
starts no runtime and never resubmits a cell. Keep project grants out of connector settings.

## What the helper checks

- It reads Visual Lens and the saved composition. It reuses the matching view or wraps the
  existing tree in a split with a single conditional write. An empty Studio gets the project
  Notebook and Plots for a chart. A saved figure uses an exact captured resource version.
- In a working tab the browser compares the actual old tree, the new root, bindings and active
  Agent. Only one balanced WorkBuddy result split can appear directly beside a held view.
  Existing suggestions, editing, selections, pins, absence and the normal pacing limit still
  defer changes. Replacements stay proposals. The helper leaves protected layouts and
  conversation workspaces alone.
- A check reads the returned view ID without writing a layout. After the initial observation
  it makes at most three extra live reads for a missing pane or figure, then can check the
  link headlessly. Each CLI reply has a 1 MiB limit and a 30 second timeout. An incomplete
  reply stops that operation. Inspect the saved layout before retrying a write.
- `liveTab` says whether the workspace was already visible. A live display claim needs
  `observed.source=live`, the matching version and a ready pane. For charts compare the
  figure signal and summary with the cell. A headless check proves only what the link can show.
  The connector cannot validate a statistical interpretation.

## Desktop trial

On 2026-12-23, WorkBuddy 5.13.2 with Hy4 flash received the same ordinary first message in
fresh tasks with an open Studio and a 110-row CSV copy with replacement IDs.

> 帮我看看这批患者的年龄分布，画张图。

The MCP tool alone lost the first task to the spreadsheet assistant. With the companion
Skill, WorkBuddy saved a plot view, but the held table left it behind **Open update**.
After the narrow split change, the plot appeared in the original tab. WorkBuddy then used
`present_files` and put its image editor in front. The Skill and tool now reserve that step
for explicit exports or attachments.

In the final task WorkBuddy called the connector, drew one Python histogram, checked the
live pane and returned a Studio link. The single selected preview showed the CSV beside
Plots after the reply, with **Show the cell** available. The input was unchanged. Independent
counts agreed with all ten bars. The Agent called the distribution slightly right-skewed
despite a negative third standardized moment. The task checked presentation, and that
interpretation was incorrect. A separate empty workspace check returned a headless link
and reused the same plot on a second call. The helper also opened a saved PNG as
`rho.media`. Episode 2 reproduced the prior CI failure where narrow panes hid the
static image badge. The toolbar now drops the image dimensions first and keeps the
static label visible. The browser check passed after the fix.

On 2026-12-24 we found that the trial had verified the chart while **Conversations**
was still empty. The local reader now finds the existing question and answer in both
projects without resending. The original task has 38 tool steps after a cancelled
attempt was replaced. The later task has 15. The embedded WorkBuddy preview showed
the first question in the sidebar. In the browser, refreshing initially opened the
previous workspace and hid the conversation. After correcting the URL, both the
timeline and the table with the plot reopened with the selected conversation.
A [browser regression](../../test/external-sessions.test.mjs) starts with no history,
appends the prompt and answer separately, and checks project isolation and reload.

The timeline initially showed five empty command rows. The reader had discarded
the Bash input along with the other arguments. Rereading the same records exposed
all five commands in the chart task and 25 in the original task. In the chart
task, dragging the left handle narrowed five commands to three. Reset restored
the list. Selecting **Windows** and **Plots** opened the original histogram.
The Notebook cell IDs, change IDs and states stayed the same in both projects.

The histogram was missing from **By time** because filtering Bash output also
discarded the Notebook cell ID. Reading that ID from the saved reply restored
the chart between the plotting update and the answer. We checked the preview
at 390, 697 and 1360 pixels wide. Clicking it opened the existing Plots window.
In a separate project, two of three charts belonged to the conversation.
Only those two appeared. Selecting the older plot opened a new Plots window
with the original image. After the interpreter stopped, the same image bytes
were still available and the interpreter stayed stopped.

The chart conversation also had a completed file read and a Python cell.
We opened the full 110-row table from its first six rows. That run printed
statistics without saving a separate table. In the other project we opened
the R script and the six-row counts table from the timeline. The Notebook
observed the table write even though the first plotting attempt failed.
The later attempts shared the same file card. We checked both timelines at
390, 697 and 1360 pixels wide. In a disposable project, clicking earlier
code after a rerun expanded the original cell without adding another run.

The desktop trial did not test an unopened project, other models or the marketplace
installation of this candidate.

## CLI connector package

[Metadata](connector/connector-meta.json) describes `rho-workspace` 1.2.1.
[CLI configuration](connector/cli.json) installs `@rho-workspace/rho@latest` with a supported
Node, checks for at least 0.5.37 and uses `rho --version` for status and disconnect.
The minimum covers the tested command set. An older browser build can still offer **Open
update**. The package includes the [icon](connector/icon.svg), Skill, helper, and the
references and operations from [Rho's canonical Skill](../../skills/rho/SKILL.md).

The [builder](build.mjs) validates metadata, Node and CLI versions, packaged links and
possible local secrets. With `zip` installed it writes `work/workbuddy-rho/rho-workspace-1.2.1.zip`
with a single `rho-workspace/` root. Run `node --test test/workbuddy-connector.test.mjs`
against a built checkout. The local service configuration stays outside the zip.

On 2026-12-24 we extracted the 22 files from 1.2.1 and ran the packaged helper
in two disposable projects. The npm installation of Rho 0.5.37 and the local
development build each returned a cell ID and displayed a Python histogram in
a live Studio tab. The new Skill asks WorkBuddy to preserve the complete cell
reply and project file paths. The published 0.5.37 app lacks the WorkBuddy
history reader required for timeline previews. Installing the connector alone
does not add that reader. This check did not install the ZIP through the
WorkBuddy marketplace.

## Submission

Distribution is separate from local testing. Before submission verify that npm provides
the required CLI and web behavior. Use the [WorkBuddy open platform](https://open.workbuddy.cn/)
to update the connector metadata and submit the zip for review. Publishing after approval
is a separate action. No marketplace submission is part of the build.
