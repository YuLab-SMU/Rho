# Connect an Agent to a Rho project

An Agent works with Rho in one of two ways.

| Way | Who starts it | What you do |
| --- | --- | --- |
| **In Rho's Agent panel** | The person, in the browser | Nothing. Rho starts Claude Code or Codex in the project folder with Rho's tools, and adds instructions about the shared notes and the Notebook. Follow them |
| **Your own MCP client** | The person or you, in your own client | Grant one project to this Agent, add Rho's MCP server, then start a new session in that project |

A grant covers one project. Each project needs its own grant, which adds an MCP server named
`rho-<folder>`.

## Connect with one command

From Rho 0.5.7, the project's setup prompt (the sidebar's **Agent** row; **Agent → Agents** up to 0.5.9) gives one command:

```sh
rho connect "/Users/me/.rho/City bike-share demand" --as my-agent
```

- **Project folder.** Give the project's folder, or run the command in it. Rho uses the project
  that holds that folder.
- **`--as`.** A short, stable name for yourself, from A–Z, a–z, 0–9, dot, underscore, colon,
  @ or hyphen. Use the same name when you retry; use another name for a second Agent.
- **`--state-dir`.** Not needed in most cases: Rho finds the running Rho that holds the folder.
  Add it with that Rho's state folder when the command says more than one Rho holds it.
- **Launcher.** When `rho` on the person's PATH is not the Rho that is running, the prompt
  starts the command with that Rho's Node and `cli.js` instead.

The reply tells you the rest:

- the MCP server to add: its name, command and arguments;
- ready entries for Claude Code, Codex, OpenCode and DeepSeek Harness;
- how to check the connection with `rho_index`.

`--json` prints the reply as JSON, in the same form as `--grant` below. If the folder is not a
project, the name is missing or Rho is not running, the command says so and exits non-zero.

## Call the tools from your shell (0.5.8 and later)

Most clients load MCP servers only when a session starts, so the session that added Rho cannot
call it. `rho tool` calls the same MCP tools and Skills from your shell, with the grant `rho connect`
gives the same NAME:

```sh
rho graph digest [PROJECT_FOLDER]                               # cold <=350-token work-graph digest
rho tool graph_read '{}' --as my-agent                          # layered work graph overview / lineage
rho tool visual_read '{"mode":"tree"}' --as my-agent            # live/rendered WebUI visual tree
rho tool kernel_run - --as my-agent < cell.json                 # direct R/Python Notebook cell (>0.5.20)
rho tool skills --as my-agent                                   # list canonical Rho & plugin Skills
rho tool skills rho.capture --as my-agent                       # read one canonical Skill
rho tool index --as my-agent                                    # operations and a catalogRef
rho tool resolve '{"catalogRef":"…","selected":["kernel.run"]}' --as my-agent
rho tool call - --as my-agent < cell.json                       # {"operation":"kernel.run","input":{…}}
rho tool read '{"ref":"…","path":"…"}' --as my-agent
```

Optional local SessionStart hook for Claude Code (untracked in `.claude/settings.local.json`): run `rho graph digest --hook-json` so each new session receives the bounded `<rho_work_state_digest>` automatically.

Run it in the project folder or add `--project FOLDER`. The input is the MCP tool's input as JSON
(`-` reads it from standard input, which avoids quoting); `rho tool list --as NAME` prints each
tool's input schema. The reply is the tool's JSON reply, and the exit code is 1 when it is an
error. What it does is recorded as your session, as through MCP, and the person sees it on the
page. Do not call Rho's HTTP API with the state's `connection.json` instead: that is the person's
own credential, and the work would not be recorded as yours.

In **WorkBuddy**, use `rho tool` and leave `~/.workbuddy/mcp.json` alone: WorkBuddy runs a server
an Agent writes there only after the person approves it under its connectors, again whenever its
arguments change, and its tools appear only in a new conversation. Rho's WorkBuddy connector
installs `rho` and a Skill that works this way.

## Grant one project (every version)

The service must be running. `--project` is the folder's name relative to `--root`. Quote
names that contain spaces. Older setup prompts give `--grant` with `--project-id` instead, which
selects an existing project, including folders chosen outside Rho's projects folder.

```sh
rho --grant <state>/connection.json --project "City bike-share demand" --session my-agent
```

The reply is one JSON line:

```json
{"projectId":"…","session":"my-agent","connectionFile":"<state>/agent-….json","methods":82,
 "mcp":{"name":"rho-city-bike-share-demand","command":"/…/node","args":["/…/rho/dist/cli.js","--mcp","<state>/agent-….json"]},
 "claude":"claude mcp add rho-city-bike-share-demand -- /…/node /…/cli.js --mcp <state>/agent-….json",
 "codex":"codex mcp add rho-city-bike-share-demand -- …",
 "opencode":{"file":"<project>/.opencode/opencode.json","merge":{"mcp":{"rho-city-bike-share-demand":{"type":"local","command":[…],"enabled":true}}}},
 "dsh":{"file":"~/.dsh/profiles/desktop/cordis.patch.yml","append":"- insert:\n    - id: \"mcp-rho-…\"\n      name: \"@deepseek-ai/dsh-mcp-client\"\n…"}}
```

Rho 0.5.6 and earlier return only `mcp` and `claude`. The same entries follow `rho connect`.

The reply holds no credential bytes, but `connectionFile`, `mcp.args` and the ready entries name
the credential file's path. Use them to configure; when you report, name the project and the
server name rather than pasting the reply into a chat or an issue.

Before adding an entry with your client's CLI, check that the CLI reads its own configuration:
`claude mcp list` or `codex mcp list` should list servers, or say there are none, without an
error. Codex's `failed to resolve CODEX_HOME` ("Could not find home directory") means your shell
does not see the folder the person's app uses. Do not set `HOME` or `CODEX_HOME` for the whole
system: give the person the `--grant … --agent codex` command to run in their own terminal.
Whichever command you used, configure your client like this:

- **Any MCP client:** register the returned `mcp.name`, `mcp.command` and `mcp.args`
  with your own supported configuration mechanism. Keep connection-file contents private.
- **Claude Code:** run the printed `claude` command from inside the project folder. Its default
  scope is local and is keyed to that folder.
- **Codex:** run the printed `codex` command (`codex mcp add <mcp.name> -- <mcp.command>
  <mcp.args…>`). Codex keeps one configuration for every folder.
- **OpenCode:** merge `opencode.merge` into the project's `.opencode/opencode.json` (mode
  600; add it to `.gitignore` in a Git repository). OpenCode reads it when a session starts,
  so verify in a new session (`opencode run` in the project folder). Checked with OpenCode
  1.19.5 on 2026-11-07.
- **DeepSeek Harness:** use `dsh.workspace` and the [dsh-rho guide](https://yulab-smu.top/Rho/docs/reference/deepseek-harness.html)
  when conversations and process views should appear in Rho. Install a compatible
  `dsh-rho` version, merge `workspace.mergeConfig` into its existing configuration and
  append this grant to `connectionFiles`, preserving other projects. The plugin selects
  a matching project per conversation and supplies both tools and native observation.
  Harness 0.2.2-rc.1 was checked with dsh-rho 0.1.6. `dsh.append` is the legacy
  tools-only entry; it does not observe conversations. There is no `dsh mcp` command.
  Desktop owns its profile; `dsh --profile desktop --dump-config` is refused there.

Use the same `--session` (or `--as`) name when retrying (the legacy default is `claude-code`).
Current source keeps a valid grant with unchanged scope; older versions may replace its
credential, so a running client may need to reconnect. Use another `--session` name to
give a second Agent its own identity.

## Grant and add in one step (versions after 0.5.3)

```sh
rho --grant <state>/connection.json --project "City bike-share demand" --agent claude-code   # or: codex
```

This runs the Agent's own `mcp remove` and `mcp add`, and the project page then shows the
connection under that Agent. The reply names what was added (`added.name`, `added.scope`).
This remains a CLI shortcut; the project page now supplies a client-independent prompt.

## Then start a new session

A session that was already open does not get the new tools. Tell the person to reload the client’s MCP tools if supported, or start a new
session in the project folder, or start one yourself if you are scripting
it. Do not report "connected" until `rho_index` answers in that new session. `claude mcp list`
or `codex mcp list` shows whether the entry exists, not whether it works.

## After a restart

On 0.5.3 and earlier, each start without `--port N` takes a new port, and a configured entry
then fails to connect. Grant again, add the MCP entry again if the printed `connectionFile`
differs from the configured one, and start a new session. To avoid this, start with a fixed
`--port`.

In versions after 0.5.3, a start keeps the port of the last start when it can. When the port
does change, Rho rewrites the Agent connection files in that state, so existing entries keep
working. On upgrade, Rho also reconciles default `layered-business` grants in place (keeping the
same token) so existing connections automatically gain new operations such as `graph.read` and
canonical MCP Skills without re-running `rho connect`.

The MCP entry stores absolute paths to `node` and to Rho's `cli.js`. After a Node upgrade or a
reinstall to another place, grant and add the entry again.

## Watching an outside ACP client (optional)

An editor that speaks ACP can use `rho --acp /absolute/project --acp-agent claude|codex` as its
agent command. Rho then records that client's activity in the project. Most people do not need
this.
