# Rho for WorkBuddy

With the connector enabled, ask a data question in WorkBuddy. Its [Skill](connector/skills/rho/SKILL.md)
directs the Agent to use the current Studio, draw in the shared project Notebook and check
the visible result before replying. A chart request leaves the table and the plot together.
The person can open the producing cell in Studio or continue in WorkBuddy. The chat stays in
WorkBuddy. The Agent should respect a request to keep the answer in chat or use another tool.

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

The desktop trial did not test an unopened
project, other models or the marketplace installation of this candidate.

## CLI connector package

[Metadata](connector/connector-meta.json) describes `rho-workspace` 1.2.0.
[CLI configuration](connector/cli.json) installs `@rho-workspace/rho@latest` with a supported
Node, checks for at least 0.5.37 and uses `rho --version` for status and disconnect.
The minimum covers the tested command set. An older browser build can still offer **Open
update**. The package includes the [icon](connector/icon.svg), Skill, helper, and the
references and operations from [Rho's canonical Skill](../../skills/rho/SKILL.md).

The [builder](build.mjs) validates metadata, Node and CLI versions, packaged links and
possible local secrets. With `zip` installed it writes `work/workbuddy-rho/rho-workspace-1.2.0.zip`
with a single `rho-workspace/` root. Run `node --test test/workbuddy-connector.test.mjs`
against a built checkout. The local service configuration stays outside the zip.

## Submission

Distribution is separate from local testing. Before submission verify that npm provides
the required CLI and web behavior. Use the [WorkBuddy open platform](https://open.workbuddy.cn/)
to update the connector metadata and submit the zip for review. Publishing after approval
is a separate action. No marketplace submission is part of the build.
