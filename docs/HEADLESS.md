# Rho local backend

Rho serves project operations to the browser, command line and external
Agents through a local service. Clients share the same operation contracts
and each caller keeps its own permissions.

- [Install and start](#install-and-start), [open a folder](#open-a-folder)
  or [connect an Agent](#connect-your-own-agent).
- [Read the work graph](#read-the-work-graph), [write a file conditionally](#conditional-file-writes)
  or [use a live Notebook](#live-r-and-python-sessions-notebook).
- [Call the HTTP API](#public-contract-and-client), [submit a managed R script](#execute-an-explicit-project)
  or [check limits and package the application](#budgets-verification-and-assembly).

Agents normally use native tools. Choose managed execution when a script
needs a retained request or execution continuity. Activity observation is
independent of that choice. See [Execution](EXECUTION.md) for request
identity and [Frontend](FRONTEND.md) for the browser.

## Headless collaboration extension

[Collaboration](COLLABORATION.md) documents project capability configuration,
shipped Skills, live MCP filtering, conditional structured compositions and undo,
explicit view protection, caller/view/shared selections, document/table-anchored
feedback, explicit replies, context delivery facts, DOM-free snapshot/event
coordination and explicit format-3 archives. These are additive capabilities of
the single served contract. Workspace exports older than format 3 reject
collaboration state they cannot represent.
The `annotations` owner requires Documents and optionally Tables for entities.
Service `--plugins` remains a finite allowlist; project configuration cannot expand
it. Missing browser renderers do not disable the headless protocol.

## Install and start

Use Node.js `^22.22.3 || ^24.15.0 || ^26.0.0` with npm. The
[package manifest](../package.json) records the supported versions.
The npm package bundles Plugins and selects a platform Core through optional
dependencies. Keep them enabled with `--include=optional`. The targets are
macOS arm64, Linux x64 and arm64, and Windows x64. On Windows use `rho.cmd`.

The service can open documents, files and saved results without R or an
Agent client. Install the interpreter and packages needed for the work you
run. Missing Rscript leaves the dependency probe unknown and blocks managed
R execution. For an older project, see [backup and migration](../README.md#upgrading-an-existing-notebook)
before opening it.

```sh
npm install -g @rho-workspace/rho
rho open /path/to/project
```

Run `rho` without arguments to try the bundled example. For a persistent
profile, `rho install` creates platform directories and an installation
manifest. `rho start --profile default` records the profile, process ID,
port and lock owner.

### Paths, updates and diagnostics

- `rho paths` lists the effective directories. `rho paths --project [FOLDER] --json`
  reads the working root, attached source folders and remote places without
  starting a service or kernel.
- `rho upgrade --check` compares the installation with the registry and
  reports stale services and Skill copies. Results are cached for six hours.
  Use `--force` to refresh or `RHO_NO_UPDATE_CHECK=1` to disable the check.
- `rho upgrade --apply` installs the latest release and refreshes local
  Skills. Adding `--restart` also restarts stale services.
- `rho doctor --json` reports permissions, paths, runtimes, registrations and
  package identity. `--check-update` adds the update check.
  `rho doctor --repair` applies repairs with recorded ownership.

`rho doctor --bundle FILE` writes a redacted diagnostic package. `rho service install NAME` writes a platform-native LaunchAgent, systemd user unit or Windows task descriptor under the Rho service directory. Add `--apply` to register it with that platform's manager; `rho service uninstall NAME --apply` removes the registration. Descriptor generation is safe to inspect in a disposable HOME.

`rho migrate --dry-run` inventories legacy roots. `rho migrate --apply` copies recognized service state into the platform state directory, verifies copied digests and records an operation journal. `rho migrate --rollback OPERATION_ID` removes only unchanged imported entries and leaves changed entries for review. `rho uninstall --dry-run` lists package, shims, staging directories, host entries and Rho-owned data. `rho uninstall` completes package and shim cleanup and can resume a failed operation with `--resume OPERATION_ID`. `rho uninstall --purge` also removes Rho-owned state, cache, runtime and logs after the operation has been reviewed; its journal and receipt remain in the application data directory.

### Service startup and shutdown

To try the package without a global installation, run

```sh
npx @rho-workspace/rho
```

That start uses the platform application, state, cache and log directories, creates the selected
project root and state, ships the example project on a new state, and prints — after the machine line — the address to open,
the two folders, and whether the Agent client and R were found, so a missing one is
read at startup rather than discovered later. It opens the address in a browser when
stdout is an interactive terminal. Every flagged start keeps the output it had; no
argument used to print this page and exit 2.

Startup prints the loopback URL and private connection-file location, never the
credential. Opening that URL in a browser on the same machine is the access: the
service answers a same-origin request from loopback as the local person, with the
reviewed browser scope, no link, no code and no expiry. `rho --pair` still mints a
one-time link when a tab must be narrower — one folder below the service root — or
must expire; that link is a credential and is only as good as its five-minute
window and single use. A credential that is present must still be valid, so an old
link never silently widens to local access; a same-origin request that carries no
credential is the machine's own. Host and Origin are checked on every request, and
a browser request marked as coming from another site is refused.

A start without `--port` takes the port this state's last start had, so a bookmarked
address and every Agent connection still reach it after a restart; only when another
program holds that port does it take a new one, and then each Agent connection file in
the state that named the old address is rewritten to the new one, keeping its token.
`--port 0` always takes a new port. A selected port that is in use is refused with the
port named, never replaced. A second start on a state that is already running is
refused with the running service's address.

`rho --stop [--stop-sessions] [--state-dir DIR]` (the platform state directory without the flag) stops the service that
holds that state as Ctrl+C does, from any program; local supervised R and Python sessions keep running across a normal stop or restart unless `--stop-sessions` (or `rho uninstall`) asks to checkpoint idle sessions and end them. On Windows no signal reaches a
console program from another process, so an Agent that started Rho in the background
had no orderly way to stop it. The command leaves
`service.stop` in the state folder, which the running launcher takes within half a
second, then waits until the state's writer lock is free and the process that served
it, named in `connection.json`, has ended. It prints `{"stopped":{"state":…}}`, and the
service's own output ends with its `{"shutdown":…}` line. It exits 1 when nothing holds
that state, or when the service there is an earlier version that never takes the
request (after 10 s, removing it). A start removes a request no service took. The
`{"shutdown":…}` line names what stopped the service (`by`: `rho --stop`, `SIGTERM`,
`SIGINT` or `SIGBREAK`) and when (`at`).

`--background` added to a start runs the same start detached, with its output in the platform log
directory or `<state>/rho.log` for an explicitly selected state. The previous start's log becomes
`rho.previous.log`, with older files rotated through bounded files. The command returns
once the service prints its ready line, which it prints first, then the process and the log,
and exits 0. When the service ends first it prints the service's output and exits with its
code; after 60 s without a ready line it says so and exits 1, leaving the service starting.
A state that is already running is refused before anything is started. On Windows the
service runs under `cmd.exe` with a console that shows no window, so the console programs it
starts share that console; the service is outside the job that ends `cmd.exe` when the
command returns. `rho --status [--state-dir DIR]`
prints one JSON line: whether a service holds that state, its address, process and lock owner, whether
the address answers, the log, a note on how the last service ended (in order, with its
`by` and `at`, or without a shutdown line), and the other services that announced
themselves on this machine. `rho --install-skill DIR` copies the Agent Skill the package
ships into DIR, refusing a folder that holds another skill, and returns an Agent-local
record with `kind`, `owner`, `mutable`, `source`, native `access` routes, the target
`dir` and copied `files`. The Agent's own loader reads that directory. `rho --version`
prints the version.

### Open a folder

`rho open [FOLDER]` (the current folder without it) uses the running Rho that already has the
folder as a project, else the one for `--state-dir` (the platform state directory), which it starts with
`--background` on the platform project root and any start flags given when nothing runs there.
It opens the folder as a project where it is and opens `<url>/#project=<id>` in the default
browser (`--no-browser` skips that; `--json` prints one line). Its text reply says what to tell
the person, that Rho is a page in their browser, and how an Agent works there. To open a folder
outside the projects folder it calls `project.open` with the folder's full path, which only the
state's operator credential may do: the folder becomes a project of the local person's tab
alone (`selectedProjects`, as a folder chosen in the system dialog), kept across restarts. A tab
or an Agent still names folders inside its root. An earlier Rho refuses the full path, and the
command says how to proceed.

`rho tool index|resolve|call|read|graph_read|visual_read|kernel_run [INPUT | -] --as NAME [--project FOLDER] [--out FILE]` serves an Agent whose
client cannot load the MCP server in the current session. It grants the project to session NAME
as `rho connect` does (the same NAME keeps the same credential), starts `rho --mcp` on that grant
for one call, and prints the tool's JSON reply (writing any multimodal image block to `--out FILE` when supplied), exiting 1 on an error reply. `rho tool list`
prints the granted tools' input schemas. Work done this way is the Agent session's, as over MCP.

`rho visual tree|shot|live|doctor [PROJECT_FOLDER]` exposes the read-only Agent Visual Lens directly from a shell: `tree` and `live` inspect the person's active synced browser tab visual tree (`< 20 ms`, zero Chromium launch when a live tab is open) or fall back to the server's idle-evicting warm headless renderer (`120 s` TTL); `shot --out FILE` writes a bounded WebP/PNG screenshot (`<= 1.5 MiB`) alongside the visual tree; `doctor` reports Chromium availability and active resource budgets.

### Runtime and plugin selection

`--port`, `--rscript`, `--core`, `--plugins` and `--limits` are explicit
operator selections; `RHO_RSCRIPT`, `RHO_CORE_BINARY` and `RHO_PYTHON` select
equivalent runtimes. A Core override is outside bundled digest verification.

On Windows x64, local R selection follows `--rscript`, `RHO_RSCRIPT`, then
`PATH`. An explicit path stays selected even if it is missing. If no path
was set or found, a hidden PowerShell process reads the current user's
and then the machine's R installer keys (`R64` before `R`). Rho checks
`bin/Rscript.exe` under each registered installation. If the query fails,
exceeds three seconds or returns over 16 KiB, Rho discards its output and
can still start without local R. A local Notebook session also needs `jsonlite`.

A source checkout has no bundled Core. The npm launcher resolves
`@rho-workspace/core-PLATFORM` and checks the name, version, operating system,
architecture and binary digest before startup. Offline archives keep the same
executables under `vendor/core/PLATFORM/`. A missing or incompatible platform
package stops startup and identifies the problem. In a source checkout without a Core
binary on PATH, the workspace and native Agent tools still start. Explicit managed
operations and Host activity require `--core`/`RHO_CORE_BINARY` or a bundled Core.
An explicitly selected missing binary or invalid bundled artifact still fails
startup; no alternate executable silently replaces it. Execution acceptance needs
an explicit Core selection. General project diagnosis does not treat absent R as
a broken workspace; diagnosis for the managed `run-r` intent does.

For long project paths on Unix, Core can use a short socket in a private
runtime directory. Windows uses a named pipe. See [Host lifetime](EXECUTION.md#host-lifetime)
for endpoint discovery and recovery.

`--plugins documents,files` selects those two built-in owners.
`--plugins ""` selects none. By default Rho selects all entries in the
[plugin loader](../src/plugins.ts). It checks the selected package versions
before connecting their services. Files is required for R object reads and
resource resolution. The `r.execute` action needs Requirements.
Buffer execution also requires Documents.
Files is required by Tables/Media; Tables by Charts. Agent
context requests need only the sources they actually use. Missing/incompatible
packages and missing required services report `unavailable`; nothing is installed
implicitly. `capability.list` returns selected package availability and only the
available owners' actions/entries. `unavailableActions` names missing action
providers. Selecting only Files/R retains `r-objects` and object reads without
Requirements, Documents or an R installation; managed R execution stays unavailable.

Owner removal preserves retained request identities, bytes, drafts/undo and layout
references. Existing accepted intent delivery returns its original record;
new work requiring an absent owner is unavailable. Metadata snapshots and
workspace save retain persisted facts even with no plugin selected. Byte exports
need Files. Restores report each missing owner/conflict and retain the verified
source archive for an explicit later import; they do not install providers.
Typed readers validate their own semantics when selected; raw bytes stay usable.
Document/resource reads and provider reselection start neither R nor a Host.
An explicit `requirements.check` runs its bounded Rscript probe.

Exact Host and supplied Origin are checked. The bearer credential is project
scoped for external callers. CLI shutdown stops only Hosts started by this
service and reports confirmation separately. Existing Hosts keep their owner.

### Connect your own Agent

The project's **Agents** page, opened by the sidebar's **Agent** row, offers one prompt for any Agent
that can configure and run a local stdio MCP server. The prompt names the project
and gives one command:

```sh
rho connect "/absolute/project folder" --as NAME
```

The Agent puts a short, stable name for itself in place of `NAME`.

Each Rho started from the command line writes a note in `~/Rho/running/`: its state
folder, address and process ID, with no credential. It removes the note when it
stops, and a note whose process is gone is ignored. `RHO_RUNNING_DIR` moves that
folder.

Without `--state-dir`, `rho connect` asks each running Rho with a note, and the Rho
on `~/Rho/state`, which of them holds the folder. It refuses when more than one does.
The prompt adds `--state-dir` only for a Rho that has no note and does not use
`~/Rho/state`, such as one started by a program rather than the CLI.

When the first `rho` on the service's PATH is not this installation, or cannot run,
the prompt starts the command with this Node and `cli.js` instead. The build marks
`dist/cli.js` executable, so a source checkout linked onto PATH keeps working.

`rho connect` finds the innermost project holding the folder, grants it to the named
Agent and tells the Agent the rest in its reply:

- the MCP server to add, and the ready entries below;
- to keep the entry private and out of version control;
- to call `rho_index` and check the project ID.

`--json` prints the `--grant` reply instead. The command refuses, without a grant:

- a missing or placeholder name (exit 2);
- a folder that is not a project, or a state folder no Rho has used (exit 1);
- a folder that more than one running Rho holds (exit 1);
- no running Rho, naming the last address it knows (exit 1).

`session.instructions` is a read-only operation for the local browser or operator.
It returns the prompt and the command, without credential contents. Reading or
copying starts no Agent, grants no access and edits no client configuration. The
Agent uses its own supported configuration mechanism and writes its own entry; the
ready entries only spare it the search. See the [external Codex trial](records/EXTERNAL-CODEX-RECONNECT.md) for a checked connection.

The running service's operator connection also grants one project to a named Agent
directly, which setup prompts gave before `rho connect`:

```sh
rho --grant /absolute/service-state/connection.json \
  --project-id EXISTING_PROJECT_ID --session my-agent
```

`--project-id` selects an already registered project, including one chosen outside
the service's projects folder. The older `--project PROJECT_FOLDER` form remains
available for a folder relative to `--root`; select exactly one form. Choose a
stable session name for each Agent and reuse it on retry. Without `--session`, the
legacy default is `claude-code`.

Register `mcp.name`, `mcp.command` and `mcp.args` from the reply in the
Agent client. `rho --mcp FILE` serves that project grant over stdio.
Keep connection files private and out of prompts and projects.

The general tools are `rho_index`, `rho_resolve`, `rho_call` and `rho_read`.
Depending on the grant, `rho_graph_read` reads the graph, `rho_visual_read`
inspects the browser and `rho_kernel_run` executes a Notebook cell. Check the
client's tool list for availability. Use `skills/list` and `skills/get` for
the [operation Skills](SKILLS-MAP.md).

The reply also holds ready entries
for the clients whose own mechanism has been used with Rho: `claude` and `codex`
(their `mcp add` commands), `opencode` (the project's `.opencode/opencode.json` and
the entry to merge) and `dsh` (the DeepSeek Harness profile patch and the entry to
append). The bridge sends its MCP client's `clientInfo` name and version as
`x-rho-client`; Rho keeps it with the grant and shows it as `client` in the
snapshot's `agents`, ignoring anything that is not short printable text.

Repeating the same grant keeps a valid credential with the same project, methods
and profile; changing scope, expired access or stale connection data requires a
fresh one. A client may need to reload its tools or open a new session. A saved
entry alone does not verify a connection: call `rho_index` in that client and check
its project scope. The page observes grants and actual calls separately and does
not claim that an old successful call means the Agent is online now.

The existing `--agent claude-code|codex` shortcut and `session.connect` remain
available. They use those clients' own `mcp add` commands (Claude Code in the project
folder, Codex in user configuration). They are no longer the page's setup workflow.
A stopped service is reported with exit 1; an unknown CLI option exits 2 with usage.

### Agent sessions over ACP

The Agent plugin provides persistent Claude and Codex ACP entries and retains each
tool step's human title, ACP category and one identifying input (command, file path,
pattern or query; bounded). Since 0.4.17 a command also keeps its exit code and the last
20 lines it printed (at most 2 KiB), and Rho records when each step started. Since 0.4.23
a command keeps the Agent's own few words on what it is for (`purpose`, from Claude
Code's Bash description; one line of at most 200 characters) when it gave them. Other tool
output is not kept, and a message that is full gives up a command's output first. The Agent panel
selects a backend for a new conversation; existing records retain their choice.
`--claude PATH` / `RHO_CLAUDE` selects the native CLI; its existing provider/model
configuration is used. Rho MCP tools retain a project grant, while native
tools follow the selected Agent's own permission policy. A native permission request displays
only its offered choices to this machine's browser. It adds no Rho approval to an
already authorized operation. `--agent-backend claude-cli` / `RHO_AGENT_BACKEND`
selects the old per-message driver for new conversations; existing records keep
their original backend and session identity. That driver now keeps native tools
and configured MCP servers, with native permission settings; it no longer disables
built-in tools or forces `dontAsk`. Rho MCP calls keep their existing grant. The
noninteractive CLI cannot answer a new native permission prompt; use ACP when
interactive permission choices are needed. Configuration changes do not migrate
sessions. See [Status](STATUS.md) for current limits and recovery semantics.

`--agent-backend codex-acp` selects Codex as the service default; `--codex PATH` /
`RHO_CODEX` optionally selects its native CLI, otherwise `codex` on `PATH`, just as
`--claude` / `RHO_CLAUDE` or `claude` on `PATH` selects Claude Code. The pinned official
adapters (`@agentclientprotocol/codex-acp` 2.3.0, written against Codex 0.164.0, and
`claude-agent-acp` 0.97.0) drive that installed client; the packed application omits
their optional bundled native clients. Native provider
configuration stays with Codex (`CODEX_CONFIG` and its native config); Rho does not
copy Claude credentials to Codex. The Westlake acceptance harness supplies an
isolated native configuration with `tools.update_plan.enabled=true` and
`features.apply_patch_freeform=true`. This enables real tools, not synthetic plans.
Rho sets no step cap (`maxAgentTurns`, Claude's `maxTurns`) and no message wall time
(`turnWallMs`) by default. A `--limits` file can set either under `conversations`.
The person can stop a message at any time. A new
Claude Code session opens in Auto unless the person chose a mode in Rho or their Claude
settings name one; a model without Auto runs in Accept edits with the adapter's warning.
Codex's adapter already opens in its own auto-review mode. ACP cancellation confirms the
turn, not every native job.

#### Long messages and stored replies

For a persistent conversation, the service counts traffic separately during
connection, history replay and the current prompt. To give one prompt an
explicit ceiling, set `conversations.maxOutputBytes` to a positive byte count
in `--limits`. Omission or `null` turns this ceiling off. It applies to
stdout after the prompt begins. Stderr keeps a diagnostic tail of 4 KiB
(`maxStderrBytes`). Short calls can supply their own limits.

| Protected resource | Default under `conversations` | When exhausted |
| --- | --- | --- |
| One ACP record | `maxLineBytes` 4 MiB, `maxProjectionLineBytes` 64 MiB, `maxDrainBytes` 128 MiB | Project selected fields, then scan for the envelope only. A missing answer is marked. An unidentifiable response or unbounded record ends the connection. |
| Unfinished record | `partialFrameIdleMs` 60 seconds | Close a stalled partial frame. A silent process between records can wait. |
| In-flight requests and writes | `maxPendingRequests` 32, `maxPendingBytes` 8 MiB, `maxWriteMessages` 128, `maxWriteBytes` 8 MiB | Refuse additional work. Control messages have reserved room. |
| Shared payloads and reply reservations | `maxTransportBytes` 96 MiB | Decline excess work or end a transport that cannot respond. This counts retained wire data. |
| Saved steps and choices | `maxTurnBytes` 352 KiB split into activity 192 KiB, answer 128 KiB and permissions 32 KiB | Fold older activity. Mark missing text. Decline excess choices explicitly. |
| Other observations | `maxObservationBytes` 512 KiB and `maxMetadataBytes` 384 KiB for turn metadata | Omit excess display fields, file changes or descriptions with partial status. |
| Message admission | `maxTurns` 200 and `maxRecordBytes` 8 MiB | Resolve retries by identity first. Refuse new delivery if the message and its reservations cannot fit. Existing records remain readable. |

The browser and Node clients send `X-Rho-Turn-Version: 2` for the extended
turn shape. Raw HTTP clients can use the same header. Using `keepAnswer`
or `fullAnswer` also requests the extended shape. Older clients keep the
previous fields, including `cut` and `omitted`, and full refreshes. SSE
clients independently opt into `conversationDelta=2`.

Choose **Save the next long reply** before sending, or set `keepAnswer` to
`true` on `conversation.start` or `conversation.send`. If a complete reply
outgrows the preview, the service can save the original text in the same
project transaction. `maxArchivedAnswerBytes` allows 2 MiB of encoded text.
`maxProjectAnswerBytes` allows 16 MiB of records and `maxArchivedAnswers`
allows 128 per project. A transport gap or a failed save leaves the marked
preview. The message is never resent to recover missing text.

When `answerArchive.state` is `saved`, the original browser scope can use
`conversation.read` with the conversation ID, `turnId` and `fullAnswer` set
to `true`. The service verifies the stored text before returning
`archivedAnswer`. Moving a conversation to the trash preserves its replies.
Deleting it releases the space. See [Long Agent turns](records/LONG-TURNS.md).

#### Other ACP Agents

Any other Agent that speaks ACP v1 runs through the generic driver, with no adapter of its
own. `conversation.agents.add` adds one for new conversations in every project, given its
program (on `PATH` or a path) and arguments, such as `["hermes", "acp"]`. Rho starts it
once in the project, as `conversation.settings.check` does: a session is opened, what the
Agent offers is read and the session is removed; no message is sent. The Agent is kept as
`acp:<name>` only when it answered; otherwise the reply is the Agent's error, or the last
line it printed when it exited first. `conversation.settings.read` lists the added Agents
(`added`) and, from `PATH`, the Agents with a known ACP command that are installed and not
added (`installed`; Agent's `knownAcpAgents`). `conversation.agents.remove` takes one out
of new conversations. Each conversation records the command it started with, so it
continues with the same Agent. `--acp-command '<argv JSON>'` / `RHO_ACP_COMMAND` still
names one ACP Agent at start (`acp`); without it, `dsh acp` is used when Harness's `acp`
profile is installed. A Harness session in the folder continues only through Harness's own
ACP command, named at start or added.

| Protected resource | Configuration and default | Exhaustion |
| --- | --- | --- |
| Added Agents, kept in the service's Agent settings | `conversations.maxAddedAgents` 16 | Adding another is refused until one is removed. |
| Starting an Agent to add it | `conversations.connectTimeoutMs` 60 s; one start per command at a time | The start ends; nothing is added and the reason is returned. |

For an external ACP client, select this command as that client's Agent executable:

```sh
rho --acp /absolute/project --acp-agent codex
# Use --acp-agent claude for Claude Code.
```

The external client sends `session/new` or loads its existing `sessionId` with
`session/load`. The relay forwards unchanged stdio bytes and records selected
updates in `.rho/agent/acp/`; prompts and permission choices stay in that client.
`project.work.read` reads the projection without starting a runtime or taking over
input. It shows up to eight external sessions, prioritizing connected sessions and
then recency, and counts omissions. Rho restart/closing a view does not stop the
external client. ACP v1 has no generic passive attach to an uninstrumented live
client; native transcript collection remains the explicit fallback.

## Named workspaces and selected source folders

The browser creates real folder-backed projects directly through `project.create`
(accepting optional `parentSelectionId`, `useSelectedFolder`, `folderName`,
`sourceSelectionIds`, and `changeId` alongside the classic `{ name }` form), so
scripts, outputs, Notebook sessions and `project-notes.md` live in the directory the
person chose. `project.source.pick` accepts an optional `purpose` (`'project' | 'source'`)
and returns a caller-bound receipt with an `empty` hint. The service also retains
`project.createWorkspace` for named multi-source managed workspaces whose random ID and
private owner-state/working directory are independent of the display name and source
locations. Source content stays in place; `project.source.add` attaches an external
folder to an authorized project without self-mounting `project.root`. Legacy
single-directory APIs and original managed operations retain their identities and
behavior. When the service's own projects root is `~/.rho`, internal-state guards inspect
path segments below that root so projects inside `~/.rho` work while `~/.rho` itself and
nested `.rho`/`.git` folders stay refused.

`project.remove` takes a project off the service's list; its folder, its files and
the records in `.rho` are not touched. Only the person at this machine or the
operator may call it. The service first counts what it runs there from the hosts it
already holds (messages being answered, live sessions, open terminals, the person's
running commands; managed runs are Core's and are not counted) and refuses with
`conflict` and the counts. With `stop: true` each is stopped by its owner's stop as
the person's, and the project is removed once all have ended; if one has not ended
after `projectRemoval.stopWaitMs` (15 s) the project stays listed and the reply
names what is left. `project.restore` lists a removed project again as it was. The
last `projectRemoval.kept` (64) removals are kept across restarts, the oldest
forgotten first; a forgotten one is listed again by opening its folder. The removal
reads no file of the project, so one whose folder is gone from disk is removed too, and
an Agent's idle connection to a removed project ends with it.

`rho remove [FOLDER] [--stop] [--state-dir SERVICE_STATE] [--json]` is the same
operation from a shell, as the person at this machine. It names a project by its own
folder (the current one without FOLDER; a folder that is gone by the path it had),
never the project a folder lies in. With work running it prints the counts, stops
nothing and exits 1; `--stop` stops each and removes the project. `rho open FOLDER`
lists it again as it was.

Source entries have stable IDs and canonical roots. Files resolves references
`@<sourceId>/<relative-path>` inside the chosen folders; Documents uses that port
for its existing buffers and actual write conditions. Saved R script snapshots
can use the same resolver. `project.entries` mounts attached external source folders as
`@<sourceId>` entries at the project root only (never inside subfolders and skipping any
legacy self-reference to `project.root`), so a project with sources lists them cleanly at
top level; descending one of them lists that folder under the same reference, and
`project.openFile` accepts it. When a project has attached external source folders,
Rho-managed Agent session instructions name both `project.root` and each attached source
folder's `@<sourceId>` and disk path. A source that moved or disappeared is reported
instead of followed. Plain relative paths and generated outputs belong to the project's
working directory; no implicit union, file copying, symlinks or change of native working
directory is performed. Callers must choose explicit sources and inputs. The existing
macOS socket-path bound still applies to an actual execution. Native folder selection is
platform-specific; source references do not expand scope.

## Read the work graph

Use `rho_graph_read` through MCP or call `graph.read` with the project grant.
Start with the overview, then ask for one node, the support behind a claim or
a search result. In the CLI, run these commands from a registered project.
Replace the example path with a file in that project.

```sh
rho graph digest .
rho graph read . --mode support --path results/monthly_ozone.csv --json
rho graph coordination .
rho graph topology .
rho graph impact . --path results/monthly_ozone.csv
```

The digest summarizes current work. Support identifies retained evidence.
Coordination shows recorded writes, conflicts and handoffs. Topology describes
the graph structure. Impact follows links around the selected item. A link
can reflect a static reference or a disk observation. Check the
[original records](records/RUN-EVIDENCE.md#reading-the-evidence) before
attributing an output to a particular run.

These CLI reads do not start a service, Core Host or kernel. The
[local graph cache](../src/graph/sqlite-store.ts) is disposable. Project
records and the claim ledger preserve evidence separately.

## Public contract and client

The Node [`RhoClient`](../src/client.ts) reads a connection file and can
retain an operation on disk before submission. Its `call` method uses
[generated input and output types](../src/contracts/contract.generated.ts)
for each operation. Its `events` method returns a raw stream.
The separate `@rho-workspace/rho/observation` transport entry provides DOM-free
HTTP/SSE parsing and snapshot-first reconnect reconciliation without Node files. Browser consumers should use the versioned HTTP/SSE boundary.

[protocol/index.json](../protocol/index.json) publishes requests, responses, typed
errors, events and resource declarations, one hashed file per operation under
`protocol/operations/`. Individual operation files reference shared definitions in
`protocol/operations/shared.json` (`$id: "shared.json"`), so standalone validators
load `shared.json` first (`ajv.addSchema(shared)`). `protocol.describe` returns the same contract. Operations
use authenticated `POST /api/v2/{operation}`, returning
`{apiVersion:"2.0",ok:true,value}` or `{apiVersion:"2.0",ok:false,error}`.
Documents, resources, compositions and event cursors have independent versions.

```js
import { RhoClient } from '@rho-workspace/rho';
const file = '/absolute/service-state/connection.json';
const rho = await RhoClient.fromFile(file);
const project = await rho.call('project.create', {
  name: 'my-project'
});
const check = await rho.call('requirements.check', {
  projectId: project.id, requirements: []
});
```

| Operations | Contract |
| --- | --- |
| `project.open`, `project.create`, `project.list`, `capability.list` | Scoped projects and versioned action/component catalog. Reads do not start a Host. |
| `requirements.check`, `requirements.prepare` | Declare each `package` once with a `source` of `cran` or `bioconductor` and an optional `minimumVersion`. The probe reports the environment, time and present, missing or unknown status. Explicit preparation installs missing packages into the project library and rechecks. |
| `action.submit`, `action.lookup`, `action.observe`, `action.retry`, `action.cancel`, `action.list`, `action.output` | Original durable caller intent, Core identity, delivery/native facts and bounded logs. Any principal of the project reads a run by `operationId` (lookup, observe, output, `artifact.check`); a missing, guessed or other project's ID gets one `not_found`. Only the submitter retries. The submitter cancels, and so may a browser tab whose access includes the project; `cancellation.requestedBy` names who asked. `repairOf` names the failed or unknown run a new submission repairs. While no Host answers, a read reports `execution: "unknown"` and leaves the stored facts unchanged. |
| `document.open`, `document.read`, `document.edit`, `document.undo`, `document.save` | One shared UTF-8 buffer, UTF-16 offsets, conditional transactions, authors, undo, snapshots and disk conditions. |
| `resource.register`, `resource.list`, `resource.read`, `artifact.check` | Declared existing or produced bytes, independent digests, provenance, partial availability and byte-inventory checks. |
| `data.page`, `data.plot`, `data.compare`, `selection.set` | Explicit table types/null encodings, string entity keys/namespaces, numeric chart fields and two-input keyed joins. |
| `media.describe`, `object.read` | Original media reference and declared dimensions/pages; bounded exported JSON object snapshots. Neither starts R or decodes an interactive view. |
| `context.create`, `context.read` | Exact buffer/version/range, declared selected entities, a media rectangle with page and pixels/points, or one run (`run: {operationId}`): its state, exit, stop, the last 8 KiB of retained stderr with its byte offset and Core's truncation flag, the script reference, args and declared files. |
| `session.grant`, `binding.open`, `binding.close`, `binding.list`, `binding.activity` | Operator-selected methods, external binding metadata and bounded tool receipts. The [project rules](../src/operations/rules/project.ts) allow `project.entries` and `project.paths` in the default Agent grant. Check the actual grant before calling either. |
| `session.connect` | The person at this machine only: grants Claude Code or Codex access to one project and runs that Agent's own `mcp add` (`claude mcp add -s local` in the project folder, `codex mcp add`) with the project-scoped connection. A grant that still reaches this service is kept; a new one the Agent refuses is removed. Each CLI call: 20 s and 8 KiB of output, then stopped with what it printed. |
| `conversation.start`, `conversation.send`, `conversation.stop`, `conversation.read`, `conversation.permission` | Only the browser on this machine. Original message identities, retained text/tool steps and one selected Agent session. New conversations use the selected Claude or Codex ACP connection; `continue: {session, copy}` instead loads a session listed by `agent.sessions.list` under its own native ID, or forks it, and is refused while another process holds that session. Cancel is confirmed by the original prompt response; lost transport keeps an unknown outcome. Reads and reconnect never replay a prompt. Native permission choices are scoped to the original pending request. Limits are in `conversationLimits` and `--limits`. |
| `agent.sessions.list`, `agent.sessions.read` | Only the browser on this machine; excluded from Agent grants. Claude Code and Codex sessions in the project folder read from their own records, and observed Harness conversations, each with where it started, whether another window holds it now and its resume command. Reading starts no Agent and is bounded (`nativeSessionLimits` in the Agent plugin). |
| `composition.put`, `composition.read`, `composition.apply`, `composition.undo`, `view.close` | Registered entry/version, props and binding checks; `apply`/`undo` are conditional tree transactions with receipts ([Collaboration](COLLABORATION.md#composition-and-selection)). Uninstalled UI is explicitly unavailable. `rho.action` (version `1`, no bindings) is Rho's own form for one proposed action: props `{title, action, actionVersion, operationId, input, repairOf?}`, and the action must be registered at that version. |
| `workspace.save`, `workspace.export`, `workspace.restore` | Drafts/undo, bytes/provenance, selections and composition intent; native execution is not replayed. |
| `action.export` | One run as ordinary files in a new project folder (default `exports/<operationId>`): `script/` holds the code that ran, from the run's own record; `outputs/` holds each declared file as the run left it; `provenance.json` and `PROVENANCE.md` give the run, script digest, arguments, inputs, each file's SHA-256 and whether it matches the inventory the run wrote. A declared file that was not written, or no longer matches that inventory, is named and left out, and the export says `partial`. When the script has unsaved changes the call must say `unsaved: "include"` (written as `<name>.unsaved.<ext>`, marked as never run) or `"leave"`. Runs nothing; never writes into an existing folder. |
| `observation.snapshot`, `GET /api/v2/events` | Current facts and finite event cursors. Gaps require a new snapshot. `activity` holds the recorded calls of Agents granted on the project (method, time, outcome, refusal kind, recorded ids; no inputs), and each recorded call emits `activity.changed`, including reads and requests the schema refused. `agents` lists the Agent sessions with access (label, granted methods, expiry, latest recorded call); no token. `conversations` lists the conversations started in Rho, for the browser on this machine only. `project.runs` adds `stop` (`requested`, `signalled`, `stopped`, `finished-first`, `unconfirmed`, with who asked and Core's exit) and `repairOf`. |

## Execute an explicit project

This example assumes the project already contains `analysis.R`. Retain
the exact input and identity before delivery. A saved script uses
`{kind:"disk",path,digest}`; an unsaved script uses the exact buffer version.

```js
const document = await rho.call('document.open', {
  projectId: project.id, path: 'analysis.R'
});
const intentFile = '/absolute/caller/intent.json';
const intent = await rho.retainOperation(intentFile, {
  projectId: project.id, action: 'r.execute', actionVersion: '0.2.0',
  input: {
    script: {
      kind: 'buffer', documentId: document.id, version: document.version
    },
    args: [], requirements: [], artifacts: [], completion: null
  }
});
const accepted = await rho.call('action.submit', intent);
const observed = await rho.call('action.observe', {
  projectId: project.id, operationId: intent.operationId
});
```

The first R argument is a new output-directory path; the script creates it.
Further arguments are literal strings or `{resource:{id,version}}`, resolved to
frozen resource bytes after project/freshness checks. The code snapshot, arguments,
requirements and artifact declarations stay with the original request.
Literal R arguments retain the native program's OS authority.

Artifact declarations contain `path`, `kind` and `format`. Paths stay inside
that run's output directory. A completion filename is relative to the run
directory, beside its `artifacts` directory; the public plan returns the full
project-relative `plan.completion`. This keeps transport evidence outside a
producer's immutable artifact inventory. Its optional JSON shape is:

```json
{"schemaVersion":1,"complete":true,"artifacts":[
  {"path":"output.txt","bytes":3,"sha256":"<64 hexadecimal characters>"}
]}
```

The producer or explicit project consumer writes that declaration. Registration
can expose partial files before it exists. `artifact.check` verifies exactly the
declared files and their bytes. It never runs scientific checkers or interprets
their results. A project may run its checker through another `r.execute` and
publish a separate report resource.

Same operation ID and identical input return the retained record; changed input
conflicts. On lost delivery, look up the original identity. Explicit retry uses
the original frozen code/Core identity; only a retained `not-sent` request may
start its missing owned Host. Observation never recovers a runtime.
Core CLI exit 0/1/2/3/4 retains its documented success/rejection/usage/unavailable/
uncertain-delivery meaning. Completion, byte integrity, domain checks and model
judgment stay separate. Cancel acknowledgement is followed by native observation
before confirmed stop/process-group release.

## Resources, shared buffers and entries

A CSV or JSON-row table declares its columns, each type and CSV null encodings.
Declare a unique nonempty string key and namespace for entity interaction, or
`key:null` for ordinary unkeyed reading. `001` and literal `NA` remain strings
unless that column explicitly declares them missing. Sorting and filtering never
create entity IDs. `data.plot` takes numeric `x`/`y` field names and reports
deterministic sampling. Comparisons require both versions, keys, namespaces,
numeric fields, `mapping:"equal-string"` and `join:"left"|"inner"|"full"`.
The project owns whether that mapping is scientifically meaningful.

Media is explicitly PNG/JPEG/SVG/PDF with provider-declared page/dimension facts.
Original bytes and versions remain readable; rectangle context validates page,
units and bounds. Rendering, raster decoding, zoom and accessibility are UI work.
An object is an explicit JSON `exported-snapshot` with classes/provenance.
Batch Rscript supplies no live R variables or R-memory recovery.

Selected owners declare the available views and validate their properties
and resource roles. Scatter plots require explicit numeric `x` and `y`
fields and an entity key. Rho persists the chosen bindings and layout.
[Live values](FRONTEND.md#sessions-and-servers) use the Kernel plugin.

Document edits reject stale versions, surrogate splits and invalid Unicode.
Human and Agent share content and undo. Save checks the expected buffer version
and actual base disk digest immediately before replacement; this is not a
filesystem CAS against outside writers. A kernel writer lease protects each
project. Acknowledgement follows fsync, rename and directory fsync.

### Conditional file writes

For direct file changes, read the current digest with `rho file stat PATH --json`.
Supply the digest you actually inspected to `rho file write PATH --expect-digest SHA256 --from FILE`.
Use `none` to require a new file. `any` removes the digest precondition.
The [CLI](../src/file-cli.ts) also accepts `--stdin` or `--content TEXT`.

Exit 3 reports a conflict, such as a stale digest, an existing file, an
observed unsaved buffer or a lock timeout. Inspect the receipt and current
version before deciding how to reconcile the change. Retain the original
`--change-id` when retrying the same request. The [concurrency tests](../test/concurrent-file-cas.test.mjs)
exercise cooperating writers. An unrelated editor can bypass that lock.
Use the document operations above to change an open buffer and preserve undo.

## External Agent and compatibility

The stdio MCP entry exposes only granted methods and injects the credential's
project. The private descriptor includes `apiVersion:"2.0"`. Before managed
delivery it fsyncs a write-once original identity/input record; changed reuse
conflicts. `RHO_MAX_AGENT_INTENTS` defaults to 256 per project/session; exhaustion
preserves prior intents. The external client owns its model loop, provider and
conversation. Explicit context fetch is a tool receipt; proactive external-chat
delivery remains unsupported.

Retained operations stay observable through the one served contract: lookup,
observation, explicit retry/cancel, retained resource bytes, documents and context
reads all use the same authenticated operations as new work. A retired version
path is not served. Historical typed readers/checkers needing a removed provider
report unavailable; stored bytes, frozen plans and Core identities remain.
Schema-1/2 workspace exports remain readable. Choose format 3 explicitly for
collaboration state; format 2 remains the default and rejects lossy exports.
Restoration preserves missing entries without installing or executing them.

<a id="observation-budgets-and-recovery"></a>
<a id="development-and-assembly"></a>

## Budgets, verification and assembly

Configure scalar service/request limits and nested `documents`, `resources`,
`r` and `workspace` objects through `--limits`. Snapshots expose selected limits.

| Protected resource | Default limit | Exhaustion |
| --- | --- | --- |
| HTTP/queue | `maxRequestBytes` 1 MiB; `maxQueue` 32 | Reject new input; retain original identity. |
| Managed intents/code | `maxConcurrentActions` 2; `maxOperations` 256; `maxCodeBytes` 1 MiB | Reject additional work; unknown native work occupies a slot. |
| R script snapshots | `r.maxScriptBytes` 1 MiB, independent of Documents | Reject planning for oversized disk/buffer code before dispatch. |
| Logs/events | `maxLogPageBytes` 64 KiB; `eventRetention` 256; `maxSubscriptions` 8; `maxEventBytes` 64 KiB | Reject oversized pages/subscriptions; slow or old observers receive a gap. |
| Context/Agent | `maxContexts` 128; `maxContextBytes` 1 MiB; `maxBindings` 64; `maxActivities` 256 | Reject new context/bindings; evict oldest receipts with cursor facts. |
| Documents | 64 buffers; 1 MiB each; 8 MiB total and undo per buffer | Reject mutation; preserve acknowledged content/undo. |
| Artifacts/rows | 64 MiB/file; 1024 resources; 512 MiB retained bytes; 100,000 rows | Reject over-budget reads/registration; preserve prior bytes. |
| Pages/previews | 1000 rows/page; 20,000 chart points; 64 KiB byte/object/completion reads | Reject oversized requests; declare chart sampling. |
| Retained owner metadata | `maxRetainedMetadataBytes` 32 MiB and document count limit | Reject oversized observations; keep owner files. |
| Composition/export | 32 compositions, 32 views each; 32 MiB metadata | Reject additional metadata; keep owner state. |

Core CLI observation uses 20 s/2 MiB; base-R dependency probes use 20 s/1 MiB.
Artifact inventories allow 128 files. Native execution retains Core's own
budgets and OS authority; these limits do not constrain R memory or provide
an OS sandbox. Closing observers/views does not cancel tasks.

### Build and package

```sh
# npm ci in Rho-plugins first, then Rho
npm run build
RHO_CORE_BINARY=/absolute/rho-core npm test
RHO_CORE_BINARY=/absolute/rho-core npm run acceptance -- \
  /absolute/trial /absolute/explicit-project
RHO_CORE_BINARY=/absolute/rho-core npm run recovery
npm run pack:local -- --core darwin-arm64=/absolute/mac/rho-core \
  --core linux-x64=/absolute/linux-x64/rho-core \
  --core linux-arm64=/absolute/linux-arm64/rho-core \
  --core win32-x64=/absolute/win32-x64/rho-core.exe \
  --core-source /absolute/Rho-core --plugins /absolute/Rho-plugins
node scripts/ci/ci-install-check.mjs \
  /absolute/candidate-dir /absolute/ordinary-project
```

The same packaged acceptance runner reads an explicit project specification and
scripts. Neither example is bundled. Trial outputs use disposable projects and
owned Hosts. [Read-only fixtures](../protocol/fixtures/README.md) cannot be replayed.

The packer rejects dirty selected build inputs unless explicitly recording
`--allow-dirty`, builds the Node owners, stages production dependencies and
one Core per `--core PLATFORM=BINARY` (a bare path is this machine's), and checks that project recipes/native R scripts and the old aggregate
package are absent. Its plugin list must equal the application's runtime selection.
Production dependencies install with `--omit=optional`, which leaves out only the
Agent adapters' platform-specific Claude Code and Codex binaries; a native Agent
client found in the package fails packing, and the installed smoke check fails if
npm fetched one. The bundled third-party packages then lose what Node never
loads: type declarations other than those Rho's own declarations reach, source maps,
TypeScript sources, tests, examples, documentation and tool configuration. Licenses,
first-party packages and every file a package names as an entry stay; each file costs
a Windows installation far more than its bytes. Notebook's R and Python runners are its only packed `.R`/`.py`
inputs. Each Core's own header (Mach-O, ELF or PE and its machine) must match its
platform, and the composition records whether a Linux Core is statically linked. Every
other file is platform-neutral JavaScript: a native Node addon (`.node`) fails packing.
The packer writes `SHA256SUMS` beside the offline tarball and composition.
With all four binaries, `--platform-release` also writes the npm package under
`npm/`. Pass that subdirectory to `ci-install-check.mjs` to test a fresh
registry Core installation. Use the parent directory for an offline check.
`--select-plugins documents,files` builds a reduced artifact
with other capability packages physically absent. A separate
`--select-plugins files,r` artifact exercises exported object reads with no editor
or dependency checker installed. `test/plugin-presentation.test.mjs` and
`test/prune-bundled.test.mjs` check reduced plugin inventories, bundled dependency
pruning and no-Host behavior. Only Tables installs csv-parse;
only Agent installs the MCP SDK. The sidecar
records source commits/trees, build-input and lock hashes, binary/package digests
and platform, plus each selected plugin tarball identity. It does not build Core, sign or publish to a registry. Direct
packing of the development source-linked root is rejected.

Each Core is built as CI's `core` job in [`ci.yml`](../.github/workflows/ci.yml) builds it.
Check out the Core commit that `components.json` selects with LF line endings
(`git config --global core.autocrlf false` before cloning). Core compiles
`docs/ACTIVITY.md` and `docs/MANAGED-RUN.md` in byte for byte, and under Git for
Windows' default a fresh clone gave a Core whose contract text ended its lines in CRLF
where CI's has LF. Core keeps those two files LF itself from `8ef933a`, and the packer
records them among Core's build inputs. Then run
`CARGO_PROFILE_DEV_DEBUG=0 cargo build --locked --target TARGET`: on Windows, TARGET is
`x86_64-pc-windows-msvc` (MSVC Build Tools) and the binary is
`target/x86_64-pc-windows-msvc/debug/rho-core.exe`. A Core built on another machine is
not CI's: it names that machine's Cargo registry folder, under the builder's user
folder, 78 times. To carry the accepted Cores instead, take CI's `core-PLATFORM`
artifacts or the offline archive's `vendor/core/PLATFORM/` binaries, and add
`--core-composition` with the composition that records them (the package's
`vendor/composition.json`); the packer refuses a binary whose digest it does not record. On Windows, `npm ci` in Rho-plugins also
unpacks the Agent adapters' optional platform clients (Codex 462 MiB, the Claude Agent
SDK 284 MiB), which the package leaves out. In one run that took 14.5 of its 15
minutes ([#112](https://github.com/YuLab-SMU/Rho/issues/112)).

## Retained review evidence

`resource.capture` copies a project file into Files' independent immutable store;
`resource.register` retains its existing semantics. A Documents snapshot records
its confirmed buffer version/dirty state separately from disk. `annotation.decide`
is browser-person-only and records accepted, needs-changes (reason required) or a
withdrawal/correction against an exact Agent reply and result refs. Agent grants do
not include this operation. New results never inherit decisions. `data.compare`
accepts `fields: [{leftField,rightField}, ...]` while preserving old single-field
requests; stable keys, namespaces and an explicit mapping remain required.

`conversation.start/send` accept optional `contexts` containing frozen context IDs.
Those IDs join the original message digest. Only turns started by Rho automatically
capture explicit file locations and final identified changes; reads do not backfill.
`conversation.read.evidence` records captures, pending/interrupted/unavailable states
and omissions. Buffer and disk bytes have separate provenance. A capture is an
observation, not proof of process input/output. The browser Review/Graph and offline
export share the Graph derivation of retained reported/named/observed relationships.

Local-browser-only `evidence.preview` takes an annotation ID; `evidence.export`
also requires the preview's digest and an original `exportId`. It writes a new
`exports/ID` directory with static `index.html`, original selected bytes and the
final `evidence.json`. It does not include full conversation/tool output or discover
unstated dependencies. `rho --verify-evidence PATH` checks it without starting Rho.
A complete package can contain explicit missing analysis evidence. This read-only
format does not restore a workspace or run an analysis.

| Protected resource | Configuration and default | Exhaustion |
| --- | --- | --- |
| Automatic file capture | `conversations.maxSnapshotBytes` 8 MiB | Keep a gap, no partial file. |
| Turn captures | `maxCaptureFiles` 64, `maxCaptureBytes` 32 MiB in `conversations` | Keep obtained versions/output; count omissions. |
| Project capture workers | `conversations.maxCaptureConcurrent` 2 (initial collector serializes) | Queue only bounded turn candidates. |
| Project Files store | `resources.maxArtifactBytes` 512 MiB, `maxResources` 1024 | Refuse new versions, preserve earlier data. |
| Offline package | `evidence.maxBytes` 512 MiB, `maxFiles` 128, `maxMetadataBytes` 4 MiB | Refuse expansion; retain incomplete directory without final success. |

New capture/export limits can be lowered through `--limits`; observation diagnostics
expose them. Table/text previews are bounded to 200 rows, 20 columns and 64 KiB.
See [Status](STATUS.md) for current trials and open user observation.

### File descriptions while a message runs

While a message started in Rho runs, its project is compared with the start every
`describe.everyMs`; each changed file that has rested `settleMs` is read for facts and
recorded in `conversation.read` as the message's `descriptions`, bound to the digest of
the bytes read (the same digest Files gives a kept version). Each file is then
described in one sentence by the person's own Claude Code with no tools (Agent's
`describeFile`), using the model the conversation uses. A text file is described from
its facts and first lines. A PNG, JPEG, GIF or WebP figure is sent as an image when
[models.dev](https://models.dev) lists the model as taking images; otherwise, and for a
PDF or another binary file, it is described from what made it: the command that wrote it, the lines of the scripts that
command ran around where the figure is named, and the Agent's last words before it
(`strategy` `context`, with `from` naming the scripts and `why` saying why the image
was not sent). A model that refuses the image is given that context once, and the
message's later figures are not sent as images. A binary file with nothing in the
record that made it keeps its facts. A later version with the same facts keeps its
sentence.

Each sentence names its model, the version it read, its strategy and its `cost`:
Claude Code's own figure when it knows the model's list price (`reported`), else the
tokens it reports at the price models.dev lists (`estimated`, naming the listing used),
else `unknown` with Claude Code's guess named. The message's `descriptionSpend` counts
its calls, their dollars and how many were estimated or unknown; it is not part of the
session cost the Agent reports. Rho keeps the models.dev catalog in `models-dev.json`
in its state folder and reads it again once a day.

`conversation.settings.update` with `describe: { enabled: false }` switches describing
off for every conversation of the person: facts are still read, and no model is asked.
Codex sessions and a service started without a named Claude binary record facts only.
A description still being written when Rho stops reads back as `unknown`. Facts are
observations; a sentence is generated and checks nothing.

| Protected resource | Configuration and default | Exhaustion |
| --- | --- | --- |
| Disk comparison while a message runs | `describe.everyMs` 5 s, `settleMs` 2 s, `conversations.maxComparedFiles` | A file still being written waits for the next check. |
| File reads for facts | `describe.maxFactBytes` 4 MiB, `maxDigestBytes` 256 MiB | Facts say "at least"; a larger file is not described. |
| Files described per message | `describe.maxPerMessage` 24 | Further files are counted in `descriptionsOmitted`. |
| The person's model budget | `describe.maxCalls` 24 per message, `againMs` 60 s per file, Agent `describeLimits` | Keep the facts and say the limit was reached. |
| Memory for a figure sent as an image | `describe.maxImageBytes` 3.5 MiB | Describe it from what made it. |
| Memory for what made a figure | file-describer `contextLimits`: 6 KiB of context, scripts up to 256 KiB, 25 lines before and 3 after | Cut the context; a larger script is not read. |
| Network and disk for the model catalog | `modelsDev` in the service configuration; Agent `modelCatalogLimits`: 16 MiB, 20 s, once a day, 10 min after a failure | Keep the last catalog; without one, figures are described from what made them and costs Claude Code does not know are `unknown`. |

### Decisions on an answer and the Console

`conversation.decide` is local-browser-only. It records `accepted` or `needs-changes`
(a note is required) on one finished message of a conversation started in Rho. The
decision holds the exact resource versions that message kept (`results`); a file
changed later is not covered by it. A request is retried under its `changeId`.
A different intent under the same identity is a conflict. A later decision names the
one it `supersedes`, and every earlier decision is retained. Agent grants exclude it.

The Console plugin runs a person's shell commands in the project folder. `console.run`
and `console.stop` accept only the local browser principal. An operator credential
or Agent grant cannot use them, while `console.list` and `console.output` can be
granted to read the record. Each command keeps its text, folder, `changeId`, who ran
it, pid, start/end, exit code or signal and bounded output in
`.rho/plugins/console/` in the project. Stop signals the command's process group,
then kills it after a grace period. After a restart, a command still alive reads
`continuing` and a vanished one `unknown`. Neither is run again.

| Protected resource | `console` in `--limits`, default | Exhaustion |
| --- | --- | --- |
| Command records | `maxRecords` 200 | The oldest finished record and its output make room; running ones stay. |
| Running commands | `maxRunning` 4 | Refuse to start another (`limit`, named). |
| Kept output | `maxOutputBytes` 1 MiB, then `tailBytes` 64 KiB | Keep head and tail, count the bytes between. |
| Output reads | `maxReadBytes` 64 KiB per page | Refuse a larger page. |
| Stop | `stopGraceMs` 3000 | SIGKILL the process group. |

## Live R and Python sessions (Notebook)

The Kernel plugin (`@rho-workspace/plugin-kernel`) manages shared R and
Python sessions. `kernel.run` queues a cell in the selected notebook and
language, starting a session if needed. `waitMs` waits up to `maxWaitMs`
for the cell to end.

Since Notebook 0.5.3 a cell may name `interpreter`, a program in a folder of the project
such as an environment's `.venv/bin/python`; the project keeps it for that language's later
sessions, and a session in which only that caller ran cells starts again with it, while one
where anyone else ran a cell is refused. Each session and each cell records the program
(relative to the project when it is in it) and the version that ran it.
`kernel.read` returns the sessions, their variables and the cells, and never starts
a session. `kernel.inspect` returns one value of a live session as its session
describes it: its kind (table, model, vector, list, function, value or other), class,
size and facts, a page of its rows, elements or parts, the code that reaches it and
each part (`path` names parts by position), and the cell it was read after. A table
sorts by a column on request; a model gives its fit and coefficients, and with
`picture` an R value that draws when printed comes with a PNG of what it drew. It
answers `none` without a live session, `missing`, `timeout`, `failed` or `ended`, and
never starts, waits for or changes a session; a cell asked for during a reading of
the session waits for it. While a cell runs, a local R session on macOS or Linux is
read from a copy of itself forked when that cell started: the value is as it was then,
`runningCell` names the cell and `afterCell` the one before it. On Windows, in Python and on servers, set `snapshot: true`
to accept a dated reading of the preceding completed cell. An identical earlier
inspection can supply a page. A listed top-level value can supply a summary and
its identified drawing. The response describes the preview in `problem`. A
request without an available preview still returns `busy`. `kernel.plot` returns one kept plot as PNG bytes. `kernel.interrupt` names
a cell: a running cell is stopped with SIGINT and its session and values stay; a
waiting cell is not run; an ended cell is returned unchanged. `kernel.stop` names a
session and ends it (SIGTERM, then SIGKILL after `stopGraceMs`); its running cell
ends with an error and its waiting cells are not run. Agent grants receive run, read,
inspect, plot and interrupt; `kernel.stop` accepts only the local browser principal. These
operations do not wait in the project's request queue (only their activity record
does), so a run waiting for a long cell holds no read and no interrupt.

`kernel.run` with `replaces` runs a cell in the place of an ended cell of the same
notebook and language: a new cell that names the earlier one, which stays in the
record. A notebook shows the newest run where the first stood; a transcript lists
both. `kernel.complete` gives the names a live session offers after a line being
typed (`line`, up to the cursor): its values and attached packages' names, a value's
parts after `$`, `@` or a dot, a table's columns or a dict's keys inside the quotes of
a subscript, a call's arguments and files in R, installed packages inside `library()`.
`from` is where the name being completed starts. A value named before `$` or a dot is
read, as R's console completion reads it; a call is never run and a Python property is
not read. It starts no session and waits for no cell (`busy` while one runs or waits),
gives at most `completeItems` (200) names with a count of the rest, and a session that
has not answered after `completeTimeoutMs` (2 s) is interrupted.

A cell keeps its `changeId` per caller: the same identity returns the same cell and
never runs it twice. Cells run one at a time per session, in the order they came,
and record who ran them (`by`), their purpose, code, printed output, messages,
warnings and error in the order printed, plots, and how they ended: `done`,
`error`, `interrupted` (with who asked and when), `not-run` or `unknown`. R output
reaches Rho as it is printed; each answer about a cell follows a numbered mark on
standard output, so it lands after the text printed before it. After each cell the
session lists its variables (type, size, one-line summary; Python leaves out modules
and imported classes and functions), and the cell names the values it made or changed
(`defined`) and, when neither list was cut, removed (`removed`). R draws on one device
that stays open for the session, as the console's does: a later cell can draw over an
earlier cell's plot and reports the plot it changed, and each page a cell starts is kept
(a sourced script with two plots has both). Python closes its figures after each cell.
State lives in `.rho/plugins/kernel/` in the
project. Under `keepSessions: true` (the CLI default), local R and Python sessions run
under a detached wrapper (`supervisor.mjs`, authenticated over a local socket under
`.rho/plugins/kernel/leases/`) so a normal service restart reattaches to the running
processes and keeps their values and in-flight cells; an unattached session whose
process ended is recorded as `rho-closed`, a running cell as `unknown` and a waiting
one as `not-run`, and nothing reruns. Stopping an idle session with `kernel.stop` or saving explicitly
with `kernel.checkpoint` keeps serializable values at the same place. Local
payloads live in `.rho/plugins/kernel/checkpoints/`. SSH and Hoploom payloads
stay in the remote account's `~/.cache/rho/checkpoints/`. The next start uses the
matching notebook, language and place. A failed restore leaves queued code
`not-run`. The person can start clean with `restore: false` or discard that
place's copy with `discard: true`.

To branch a session, pass `forkTo` and a new `changeId` to `kernel.checkpoint`.
Use `fromCheckpointId` for an exact saved copy. Otherwise the source must be idle.
The destination starts on demand and owns its checkpoint. Inspect `skipped`
before relying on the copied values. Files remain shared within the project.

A saved PDF's page is addressed with `figure.read` or `figure.select` using
`path`, optionally `sha256` and a one-based `page`. An external PNG can carry a
sibling `.rho.json` file whose regions explicitly list their source rows.
The [analysis episode](records/ANALYSIS-EXTENSIONS.md) describes the tested cases.

Rho prompts its sessions to explore data in the Notebook and keep the code
behind results in project scripts.

### Notebook limits

| Protected resource | `kernel` in `--limits`, default | Exhaustion |
| --- | --- | --- |
| Processes | One session per language and notebook, `maxSessions` 8 per project | A cell joins its matching session. A new session above the limit is refused. |
| Waiting cells | `maxQueued` 16 per session | Refuse the cell (`limit`, named). |
| Code | `maxCodeBytes` 64 KiB | Refuse the cell (`invalid`). |
| Kept output | `maxOutputBytes` 256 KiB and `maxOutputSegments` 2,048 per cell | Keep the beginning and end. `cut` and `outputRange` mark missing bytes. |
| Extended output | `kernel.run` with `keepOutput` set to `true`, `maxSavedOutputBytes` 1 MiB per cell, `maxProjectSavedOutputBytes` 8 MiB total | Reserve before running. If full, `outputRetention` is `capacity` and the ordinary window applies. A larger result can still be cut. |
| Plots | `maxPlots` 8 per cell, `maxPlotBytes` 4 MiB each | Keep the first plots; a larger file is dropped with a note in the cell. |
| Cell records | `maxCells` 500 | The oldest ended cell and its plots make room. |
| Variables listed | `maxVariables` 200 | List the first, count the rest (`variablesOmitted`). |
| A value read | `inspectRows` 50 (up to 200 asked), `inspectColumns` 50, `inspectChildren` 200, `inspectCellChars` 120, `inspectTextBytes` 16 KiB | Return the page; count the rest (`columnsTotal`, `total`); cut text is marked `cut`. |
| Sorting a table | `inspectSortRows` 1,000,000 rows | Return the rows unsorted with the reason (`sortRefused`). |
| Reading time | `inspectTimeoutMs` 10 s, then `inspectGiveUpMs` 5 s | Interrupt the reading (SIGINT), answer `timeout`; the session and its values stay. |
| Waiting for a cell | `maxWaitMs` 10 min | Return the cell as it stands; read it later. |
| Start | `startTimeoutMs` 30 s | Kill the process; waiting cells are not run, with what it printed. |
| Stop | `stopGraceMs` 3000 | SIGKILL the process group. |
| Ended sessions kept | `maxEndedSessions` 20 | The oldest ended session record goes. |
| Busy inspection cache | `inspectSnapshotBytes` 4 MiB per session | Evict older pages first, skip oversize pages, clear after the next cell. |
| Checkpoints & supervision | `checkpointAutoBytes` 512 MiB (`checkpointAutoObjectBytes` 256 MiB, `checkpointAutoTimeoutMs` 10 s); `checkpointManualBytes` 4 GiB (`checkpointManualObjectBytes` 2 GiB, `checkpointManualTimeoutMs` 60 s); `checkpointRestoreTimeoutMs` 30 s; `idleDetachMs` 24 hours | Skip oversized or external-handle values with reason in `skipped`; interrupt slow save/restore; end the local wrapper after 24 hours unattached. A failed restore leaves queued cells unexecuted. |
| Notebook run identities | `maxReceipts` 4,096 detailed receipts, at least `maxCells`, plus `maxRetiredRequests` 65,536 compact identities | Return the original cell ID on retry. Reject new runs when both budgets fill. |
| Remote supervision | `keepSessions` with the POSIX shim, `idleDetachMs` 24 hours | Reconcile the original session at startup. Unverified remote leases block workspace restore. Cold reads do not connect. |
| Places | `maxPlaces` 16 | Refuse another (`limit`, named). |
| Start on a server | `remoteStartTimeoutMs` 90 s | End its ssh or Hoploom; waiting cells are not run, with what they and the login printed. |
| A place's check, listing, signal | `remoteCheckTimeoutMs` 60 s, `remoteListTimeoutMs` 30 s, `remoteSignalTimeoutMs` 15 s | End that ssh or Hoploom; say it took too long. |
| A session through Hoploom | `serverctlSessionS` 7 days, Hoploom's own limit for one command | Hoploom ends it, the session ends with that said. |
| Reading Hoploom's registry, a server's skill | `serverctlReadMs` 15 s; `serverSkillBytes` 256 KiB | Report the Hoploom error or that it took too long; refuse a larger skill (`limit`, named) with its path. |
| A listing | `remoteEntries` 500 from `remoteListBytes` 1 MiB | List the first, count the rest (`omitted`), mark a cut listing (`cut`). |
| A copy from a server | `remoteCopyBytes` 64 MiB, `remoteCopyTimeoutMs` 10 min; `maxCopies` 500 records | Refuse a larger file (`limit`, named) before it is sent; a file that changed while copied is refused. |

Memory and time used by a cell's own code are not bounded. `--python` (or
`RHO_PYTHON`) names Python; R is `--rscript` and needs the `jsonlite` package. `--ssh`
(or `RHO_SSH`) names the ssh program sessions on a server use; it is `ssh`, with the
person's own config, unless named. Use `--hoploom` or `RHO_HOPLOOM` to name the managed
program. The older `--serverctl` and `RHO_SERVERCTL` settings still work. Flags take
precedence over environment settings. Without an override, Rho looks for `hoploom`
on PATH first, then `serverctl`. The service's `SSM_*` settings select the registry.
New managed places use `via: hoploom` with Hoploom. Existing `via: serverctl` places
keep their identity. `kernel.servers` includes `tool.version` when available.
The Notebook's
operations `kernel.places`, `kernel.place.set`, `kernel.place.check`, `kernel.place.list` and
`kernel.place.copy` name and check places, choose where each language runs, and list and copy
a place's files; `kernel.servers` and `kernel.server.skill` read the servers Hoploom manages
and the skills bound to each.

### Remote sessions and server files

The local browser or operator can set `place.slurm` in `kernel.place.set`
with `partition`, `cpus`, `memoryMiB` and `minutes`. Omitting this field keeps
the current choice. A server with `srun` and `scontrol` refuses direct launches.
Each scheduled session needs Python 3 and shared home and project directories.
The relay requests one task on a single node and excludes the login host.
The compute step verifies the job before setup and restore. Allocation waits
up to 30 seconds within the remote startup timeout. Failed starts leave
queued cells unrun. The session reports `jobId`, `loginHost` and the worker's
`host` and `pid`.

After allocation, `session.slurmTime` records the expected `endAt`, planned
`saveAt`, source (`scheduler` or a `request` estimate) and save status. A
verified resource refresh can correct the deadline. A connected kernel host
schedules the save with `slurmCheckpointLeadMs` (120,000 ms by default,
capped at half the allocation). No open view is needed. A busy session waits
until idle and can miss the deadline. The automatic checkpoint limits above
apply. Inspect `skipped` and `autoRestore` before relying on a saved value.
The timer never launches another job.

The local browser or operator can call `kernel.session.resources` with
`projectId` and a live remote `sessionId` from `kernel.read`. Scheduled
sessions expose job and step accounting where available. The sample omits
process metrics across hosts. A direct process sample requires Python 3
and access to the runner's Linux process information on the same host. It never starts or reconnects a session. The `slurm` field
distinguishes a verified job (`job`), an unverified job identifier
(`unverified`), no detected allocation (`not-detected`) and unavailable
scheduler evidence (`unknown`). Omitted fields have no measurement.

The local browser or operator can use `kernel.place.connection` with
`projectId`, `placeId`, the current place's `at` from `kernel.places` and
`connected` set to true to open or renew a read-only Hoploom connection.
Set it to false to close it. This requires access to `kernel.place.list`.
Still use `kernel.place.list` and `document.open` to read. The connection
expires after five idle minutes by default. No analysis session starts.

The local browser and operator can open a server text file with `document.open`.
Send a relative `path` and a `server` object with the exact `placeId`, `via`,
`destination` and `folder` from `kernel.places`. The response carries the bound
source, a `server://` display path and the normal document ID. Use that ID for
`document.edit` and `document.save`. Saving requires `changeId`, `expectedRevision`,
`expectedVersion` and the original `expectedDiskDigest`. A document-only grant
cannot open or write server files. Reading a retained draft stays local.

Existing regular UTF-8 files use the Documents buffer limit (4 MiB by default
in Rho) and `remoteListTimeoutMs` per transfer. Missing files, binary input,
links below the server root and changes to the configured location are refused.
A Python 3 helper checks content on the server before replacing the file in
its parent directory. The last check and replacement cannot exclude simultaneous
external writes. An unconfirmed save retains its original request for retry.
The editor keeps history and drafts in project state. Only `kernel.place.copy`
creates a local project file.

Historical remote-server trial records in Git history describe how a session
runs there and ends, and how a server's skills are used.

## Earlier integration trials

The five phases below record the original native artifact, presentation
and feedback trials. Their package versions, tool lists, budgets and test
counts describe the candidates exercised then. For the current interface
use the [operation index](../protocol/index.json) and
[Agent connection guide](#connect-your-own-agent).

### Native artifact intake (phase 1)

The phase-1 source candidate selects Agent 0.4.1 independently; unchanged owners
stay at 0.4.0. Core, Files, Tables and Documents need no source changes. This is
native artifact intake, not the later automatic layout or feedback queue.
The inert application wire snapshot remains usable without an installed Agent.

The trusted embedding integration observes a real Claude Code init/session ID,
provisions separate business/adapter credentials with existing `agentConnection`,
and calls `RhoService.registerNativeAdapter`. This Node control-plane method is
not an HTTP/MCP tool and does not start the CLI. Its selected capabilities remain
pull context only, with no native deduplication or consumption acknowledgement.

`binding.open` accepts the frozen optional attachment. Existing IDs and legacy
calls remain unchanged. Only the control plane uses conditional
`task.routing.put`; the selected profile allows one task and one business binding
per project. Two projects may share one Rho service. Extra same-project tasks and
presentation assignments are refused in this phase. An ordinary default Agent
session receives neither routing control nor observation-append authority.

`binding.activity.append` accepts the frozen native source/epoch/sequence batch
only from the separately registered adapter. Existing tool-return association is
required for an artifact hint. MCP excludes this method even for an explicitly
provisioned adapter descriptor. `binding.activity` with `source: native` reads
complete bounded objects; its old profile remains the principal-filtered API log.
Event invalidation reuses SSE, with no new event bus. Layered discovery is later
work; these real business sessions used native tools and no Rho MCP tools.

The integration passes an `artifact.ready` event ID to the internal
`RhoService.observeNativeOutput(projectId, eventId)`. It reuses Files registration
and Tables paging, checks current project capability selection and returns
separate source, registration and validation facts. Only `typed-ready` returns a
consumer resource reference. It supports declared tables in this selected flow;
other format policies remain unimplemented. The first page validates the entire
bounded table; it is not a domain correctness or teacher-adoption receipt.

Existing matching Files metadata supplies the resource identity; re-observation
does not register it again. Changed output bytes require a new versioned path.
An invalid hint stays in activity history; rejection retains prior valid files
and references. A valid CSV prefix with an incorrect completion claim still
requires the recipe's expected-row/domain check. Generic readers do not know
class sizes. Completion discovery and arithmetic remain project recipe concerns.
There is no resident file watcher in this phase.

Native history uses the existing project kernel lease/serializer and atomic JSON,
not a second queue/lock/database. Its defaults under `agentNativeActivity` are:
16 KiB per event, 64 events / 256 KiB per batch, 256 retained events / 4 MiB,
and 128 source epochs. Epoch exhaustion rejects; event eviction exposes gaps and
retains watermarks. Expired original sequences reject without replay. A complete
object too large for its requested page returns `limit`; no object is truncated.
Fresh routing explicitly initializes history; missing/corrupt retained history
fails closed. Read operations do not initialize or recover a native runtime.
Routing receipts reuse `capabilityLimits.maxReceipts` (256) and the existing
`maxRetainedMetadataBytes` bound. Native registrations reuse `maxBindings` (64).
Existing workspace archive/restore formats reject active native tasks because
they omit routing/history; they must not silently claim a complete checkpoint.

Run the explicit synthetic recipe from this source checkout after building owners
and Rho sequentially:

```sh
npm run test:native
```

It uses the existing private Claude environment, explicitly selects
`westlakehpc/deepseek-v4.1-flash[1m]`, and confirms the actual client/model/session.
The protected process defaults are 25 CLI turns, 900 seconds, 16 MiB stdout,
256 KiB stderr, 1 MiB per line and 2,048 observed tool IDs. A zero-model wrapper
preflight runs first. On limits, retained output/usage and uncertainty survive;
there is no hard provider-token cap or global OS sandbox claim.

The 2026-10-21 trial used Claude Code 2.1.306. A was accepted directly; B placed
its ready manifest in the wrong directory. An explicit original-session resume,
limited to Read/Write/Edit, corrected that path without rerunning Python. This
was not delivery through a Rho queue. The successful run plus repair used 31 model
tool calls, 225,883 input tokens including cache and 12,761 output tokens. An
initial instrumentation failure used 25 calls / 185,286 input / 18,941 output
and remains in the denominator. These CLI usage figures are not provider billing.
The independent expected-row/key/value/arithmetic checks stay separate from model
conclusions. Two designated Python computations entered once each; one extra
read-only Python hash check is separately recorded.

Source checks cover native provenance, concurrent original retries, target
isolation, typed/digest rejection, retention/cursor gaps and missing/corrupt state.
This phase does not accept automatic side-by-side UI, DOM visibility, reliable
feedback delivery, queue/ACK recovery, same-project multi-task isolation, native
execution exactly-once or an independently installed application composition.

### Automatic base presentation and DOM receipts (phase 2)

The phase-2 source candidate selected Agent 0.4.1 and Tables 0.4.1; other owners
remained at 0.4.0. This continuation authorizes the scoped phase 2–5 implementation.
The recorded scenario used a source and candidate side by side. This is historical
verification context, not a requirement for frontend layout.

After original resources and task routing exist, a trusted embedding integration
calls `RhoService.configurePresentation(projectId, policy)`. The complete
`BasicPolicy` profile is the inert application snapshot in
[src/presentation-contracts.ts](../src/presentation-contracts.ts). Its canonical
SHA-256 must equal the route's `policyRef`. It declares the source resource,
exact candidate declaration, two view IDs, table component version, equal-string
key/namespace mapping and horizontal split weights. It starts no runtime and is
not an HTTP/MCP tool. Fresh setup precedes native observations; missing prior
presentation/history cannot be silently initialized after work has begun. Each policy
configuration is immutable; phase 3 adds explicit conditional selection of a new
configuration ID, described below.

A registered adapter's `artifact.ready` append now triggers the deterministic
internal controller immediately: Files registration, typed Tables read, then the
existing conditional composition transaction. No presentation model call or later
poll is required. The accepted native-source receipt, integrity/shape result,
layout commit and DOM receipt remain separate. A failed or incompatible placement
keeps the registered output and current layout, with a bounded pending notice.
The project's files remain reachable from Files. It never silently replaces unrelated
views or adopts a candidate as a domain decision.

The controller persists the original layout transaction before commit. The same
source/candidate retries its original changeId, input and expectedVersion. Original
receipts remain readable at the composition count limit. A binding witness names
exact layout version, source event, policy, view/component versions and resources;
a write does not claim visibility. Post-commit witness failure returns pending and
can reconcile the original transaction. A lost historical layout snapshot returns
expired. Existing protected views/ancestors retain their geometry. Background
binding/metadata updates preserve owner input and focus. The browser consumes
structured split groups as actual Dockview groups; below 768 it retains the
selected single-view/tab adaptation.

`view.observe` accepts the frozen `VisibilityInput` only from a scoped browser
principal whose `clientId` matches that principal. `rendererBuild` identifies the
selected source build and is associated with asset hashes in the web manifest.
This is authenticated client evidence, not compositor or human-perception attestation.
Tables supplies the optional `renderObservation` UI callback and its exact
`tableDomCoverageSchema`. It waits two animation frames after data, checks actual
DOM cell text, viewport bounds and element hit tests, and hashes the exact typed
owner values in visible row/column order. Buffered, clipped and header-covered
rows are excluded. Scrolled/filtered pages name their actual query; coverage never
stands for an entire virtual table. Native hidden events report immediately,
because background pages suspend animation frames.

Rho rechecks the witness, assignment, selected renderer, current Tables availability,
page keys/columns/namespace and the typed digest. Identical observation IDs return
original receipts; changed reuse conflicts. Resource-first and layout-first facts
are independent of latest observations and survive refresh/epoch changes. Old
layout observations are retained as historical and cannot advance current indexes.
`view.observations.read` pages complete records with caller/query/snapshot-pinned
cursors. A changed snapshot is stale; reads neither mount views nor start runtimes.

| Protected metadata | Configuration / defaults | At the limit |
| --- | --- | --- |
| Binding witnesses and original layout intents | `presentationWitness`: 256 records / 4 MiB | Keep layout/output; pending or expired witness remains explicit. |
| DOM records | `visibility`: 256 records, 16 KiB/record, 4 MiB total | Refuse a new receipt; keep rendered data, previous receipts and original first facts. |
| First/latest indexes | `visibility`: 512 entries / 2 MiB | Refuse new retained metadata; never reset first facts or silently evict them. |

All writes reuse the project lease/serializer and atomic JSON. Missing or corrupt
configured visibility storage fails closed. No new database, event bus, managed
execution journal or queue is introduced. Format-3 native-state export guards
remain in force. Service shutdown rejects new observations before draining, so
SSE reconnection cannot keep an owned closing service alive.

Source verification: four new application suites plus the existing suite total
48/48; Plugins total 43/43. Disposable real-browser checks cover two grade fixtures,
wide/narrow rendering, exact cells, refresh, service restart, input/focus retention,
virtual paging/filtering, pending placement, genuine native hidden tabs and an
occluding overlay. These are zero-model display checks; they do not repeat the
Claude business experiment or accept reliable feedback, optional enhancement or
outside-checkout installation. The remaining phases must repeat those actual
flows with Claude Code and the selected Westlake HPC model.


### Original-session feedback and durable delivery (phase 3)

`configureFeedback(projectId, { draftPath, relatedDocumentId })` is an explicit
Node control-plane selection after task routing. Documents opens the ordinary
question draft; the application stores only its task/draft pointers. The browser
uses the existing table selection and contextual Annotations `rho.feedback`
entry. It reuses Documents' one logical live buffer and own undo. Pending edits
and native composition disable submission; a confirmed version is checked again
before freezing. Browser storage retains only a bounded original submission
intent (16 KiB), scoped to project/task/view/principal. The original text remains
with Documents/Annotations. Reload observes that intent before offering a retry.

`feedback.submit` is browser-only and retains its original input, authenticated
author and responsibility snapshot before calling owners. Annotations owns the
committed message/source and explicit replies; Agent prepares that exact committed
message even if the thread advances. Agent then writes the frozen delivery.
Retrying an original submission never replaces its source, target or identity.
Changed draft/source conditions without a retained receipt need reconciliation.
`feedback.read` is only for the original business binding and returns one whole
frozen object plus `relatedDocumentId`; that pointer requires a current Documents
read and conditional edit/save to preserve human changes. Legacy `context.read`
cannot bypass a selected feedback delivery's target/fetch ledger. Ordinary
unselected projects retain their legacy behavior without initializing a queue.

`feedback.status` is a read for its submitting browser, original business or
operator. It distinguishes committed message, queued envelope, durable inbox,
observed enqueue ACK, emission attempt, hook stdout acknowledgement, owner-served
fetch, actual native MCP-tool return and an explicit `replyTo` response from the
assigned business principal. None proves model consumption, understanding or
scientific correctness. Whole-item paging pins caller/query/delivery/thread
versions; stale continuation requires rereading. Reads start no model, tool or Host.

Agent's sole `.rho/plugins/agent/delivery.json` uses the exact private
`deliveryStoreSchema`, `rho.agent-delivery/1` plus `coordinationVersion: 1`.
The frozen public profiles stay unchanged. The private refinement retains only
ACK-observation time and original hook boundary/emission times; the phase-0 draft
had no fields for those concrete coordination facts. No second queue, database
or execution journal is introduced. All writes reuse Rho's project serializer,
writer lease and atomic files. Schema and cross-reference/digest corruption or a
missing activated store fail closed; reading/retrying never recreates it.

The trusted integration can select a transport with `selectFeedbackTransport`.
`stepFeedback` persists its sole attempt before acceptance; every later step only
looks up that original inbox receipt. Lost ACK, missing receipt or client loss
retains uncertainty without re-enqueue, new delivery IDs or automatic native
resume. The private authenticated adapter ports `feedback.pending/step/next/emitted`
are transport endpoints, absent from public MCP. They verify the registered
project, adapter and native session. `next` requires an actual retained original
native tool boundary and persists emission intent before helper stdout. After
an ambiguous crash it never emits the reference again. This intentionally does
not guarantee native computation deduplication or model-consumption ACKs.

The optional Agent package exports `./claude-feedback-worker` and
`./claude-feedback-hook`; the embedding harness explicitly starts its bounded
worker and configures Claude's PostToolUse hook. The worker may share at most 16
selected project/session descriptors. It never starts/resumes Claude. Stopping
it stops coordination only. The hook sends a small original fetch reference;
questions are fetched by the assigned Agent, and the presenter receives no body.

| Protected resource | Configuration / default | Exceeded-limit behavior |
| --- | --- | --- |
| Durable submissions | `agentDelivery.maxRecords`: 128 maximum; `maxBytes`: 4 MiB | Refuse new intent/stage; keep draft, completed owner receipts and original identities. |
| Fetch receipts | `maxFetchReceiptsPerDelivery`: 128 maximum | Refuse new receipt/fetch; retain earlier facts. |
| Whole selected feedback | `maxFeedbackObjectBytes`: 12 KiB maximum; request page maximum 64 KiB | Refuse before serving a partial object; report required size. |
| Hook input / HTTP | 64 KiB stdin / 5-second requests | Keep original emission uncertainty; never re-emit automatically. |
| Worker observations | 16 connections; 1,200 cycles / 600,000 ms by default; each request at most 6 seconds and remaining time | Stop coordination at the selected bound; preserve owner state. |
| Policy configurations | `presentationWitness.maxConfigurations`: 32 / existing 4 MiB aggregate file | Refuse a new configuration; preserve policies, layout and artifacts. |

A new candidate path selects a new immutable BasicPolicy ID using conditional
`task.routing.put`, then `configurePresentation`. Prior configurations and binding
witnesses remain. A known source/candidate pair updates only the candidate binding,
preserving manual titles, extra views, geometry and protection checks. Incompatible
or protected placement remains pending. A late old artifact can only observe its
original registered resource/transaction; it cannot switch the UI back. This is
an explicit per-task policy change, not same-project multi-task support.

Verification: Rho 57/57 and Plugins 44/44 source regressions; eight targeted feedback
suites include killed worker restart after durable acceptance, lost ACK lookup,
hook helper crashes before/after stdout, isolation, original-message recovery,
whole fetch limits, stale pages and corrupt/missing/full stores. Actual Chrome
checks exercise two separate grade fixtures, native Unicode input held pending,
lost submit/save responses, current human edits, original-business linked replies
and 1600/390 widths. Native event metadata is fixture evidence here. No Claude or
provider request ran in this phase, so subject model calls/input/output tokens are
0/0/0. Actual live-Claude consumption and native computation counts, optional
presentation enhancement and outside-checkout installation remain phases 4–5.

### Optional presentation and layered MCP (phase 4)

The selected Agent source candidate is 0.4.3; Documents/Tables/Annotations keep
0.4.1/0.4.2/0.4.1 and Core is unchanged. `session.grant` or the trusted Node
`agentConnection(..., pluginFilter, profile)` explicitly chooses
`layered-business` or `layered-presentation`. Existing descriptors without a
profile retain compatibility behavior. A layered descriptor has at most
`layeredGrantLimits.maxMethods` methods (128 since terminal command output; 96 since the Notebook; 64 before), and a
default business grant that would exceed this is refused, never cut. The Agent pages
through its methods 20 at a time, so the limit bounds the grant rather than the Agent's
context. In the current composition the default business grant includes `graph.read` alongside owner operations, exposing both `rho_call({ operation: 'graph.read', ... })` and direct read-only `rho_graph_read` plus SEP-2640 `io.modelcontextprotocol/skills` (`rho.work-graph`), while Rho-managed sessions inject `<rho_work_state_digest>` on `SessionStart` / ACP bootstrap unless `RHO_DISABLE_WORK_DIGEST=1` is set. Its authenticated principal retains the profile and plugin filter;
changing a model argument or local tool request cannot widen that grant.

A presentation grant supplies only index/resolve, `workspace.observe/enhance`
and `binding.open` for trusted bootstrap. The two display methods alone appear
in its small index; the harness opens its native-evidenced binding. Rho assigns
one business binding and at most one presentation binding to the selected one
task per project. It computes a monotonic presenter generation on replacement,
including removal/reassignment. Original feedback ownership remains separate.
P gets no full catalog/protocol, `observation.snapshot`, business documents,
feedback, raw native trace, raw composition writes or protection authority.
These are Rho capability boundaries, not an OS sandbox; the external harness
must also select the presentation client's native tools. Live-Claude harness
selection/consumption remains part of phase 5.

`workspace.observe` is the assigned presenter's bounded projection: current
layout identity/version, retained binding witness, latest exact-layout visibility
identity, typed owner summary and gap. It contains no question body or full table
rows. Complete witness/visibility/summary objects may page; cursors pin caller,
query and snapshot. One object that cannot fit returns a size refusal. The owner
rechecks current Tables availability; reads start no model, renderer or Host.

`workspace.enhance` accepts only emphasis, an optional title and a plain note of
at most 600 Unicode characters. A new write requires the current assignment
and generation, conditional layout version, exact binding witness and a real
visible observation for that layout. It retains the original enhancement intent
in the existing presentation file before translating to `composition.apply`.
Protected views/ancestors and manual layout/input remain with their existing
owners. A note can be placed below the unprotected target while the original
view stays in place. Rho writes its author binding and basis; raw layout writes
cannot create or modify a forged note. Normal layout undo may restore authentic
retained note history. A duplicate uses the exact original body/receipt, even
after layout/generation advances, only while the principal remains the assigned
presenter. Replacement presenters cannot use an old principal's assignment.
A commit never claims visibility; old commit and current versions are separate.

Agent supplies optional read-only `rho.agent-note` 0.2.0 via `./ui`: plain React
text, the existing type/color system, and author/basis details. It has no document
buffer, chat loop, arbitrary code or feedback state. Rho consumes the frozen
optional view `presentation.emphasis` metadata in wide/narrow tabs. Missing or
disabled UI owners remain unavailable; no domain result is inferred from a note.
Formal DOM coverage remains the selected Tables port. Note visibility is checked
by the real browser acceptance, not represented as fabricated table coverage.

`capability.index` projects the current authorized/enabled descriptor sources,
short summaries, scope hints and immutable Skill/contract hashes. A requested
role can only match/narrow its authenticated role. `capability.resolve` combines
relevant shipped Skills and full public owner contracts, stripping only the
privately injected project field and including the complete schema dependency
closure. It does not duplicate a second capability registry. A contract records
its effect, provider/version and current public conditions. Pagination keeps whole
objects and pins the catalog/bundle/caller/query; each page rechecks availability
and authorization. Immutable content cannot substitute for current task, resource
or permission state. A stale catalog requires a fresh small index.

The default MCP entry exposes `rho_index`, `rho_resolve`, `rho_call`, `rho_read`.
Its tools/list has small fixed input schemas and no initial full protocol/catalog
fetch. Resolve returns one JSON text body without a structuredContent mirror.
`rho_call` requires a complete cached contract and relevant guidance, checks its
closed input schema, preserves existing managed intents, and sends a contract
precondition on the ordinary operation request. Rho rechecks that precondition
under the same project serializer immediately before dispatch. Missing/partial
schemas, changed contracts, revoked scope and unavailable providers do not run.
`rho_index` starts with owner summaries. Select an owner or search before fetching
operation contracts. `rho_call` returns replies up to 16 KiB by default (64 KiB
maximum); larger replies carry a scoped immutable reference. `rho_read` selects
JSON-pointer fields, container pages or Unicode-safe UTF-16 text ranges and can
explicitly release the retained result. It never invokes the original operation.
Result retention defaults to 16 MiB per reply, 64 MiB total and 64 replies, set by
`RHO_MAX_RESULT_BYTES`, `RHO_MAX_RETAINED_RESULT_BYTES`, `RHO_MAX_RESULTS`.
Capacity is checked before a new call; exhaustion preserves retained results and
refuses dispatch. Process loss preserves results but requires refetching contracts.
New descriptors use this entry by default; old per-operation MCP tools are removed.
Runtime `protocol.describe` also pages summaries or selects one complete contract.
The static `protocol/index.json` is an index of hashed operation files.

| Protected knowledge resource | Limit / configuration | Exceeded or changed state |
| --- | --- | --- |
| Selected entries / known references | Frozen profile: 16 / 128 | Reject the request before expanding it. |
| Knowledge response | Default convention 16 KiB; maximum 64 KiB | Page whole objects. A first object that does not fit yields requiredBytes and complete=false; over 64 KiB refuses rather than splitting a schema. |
| Complete cached immutable bodies | `RHO_KNOWLEDGE_CACHE_ENTRIES`: 128 maximum; `RHO_KNOWLEDGE_CACHE_BYTES`: 4 MiB default | Evict complete least-recently-used bodies. Fetched outputs are still returned; missing proof requires refetch, never execution from half a body. This bounds serialized bodies/count, not a hard OS heap budget. |
| Projection / enhancement metadata | Existing query limits and `presentationWitness` record/byte caps | Refuse new state or expose pending witness; preserve layout, prior receipts and original intents. |

Known references are omitted only for currently selected/available immutable
bodies. The MCP adapter advertises only references it actually retained complete.
After model context loss, omit missing knownRefs to get their bodies again. A page's
`next` counts in the selection's own list, so continuing it with knownRefs that now name
the bodies earlier pages gave is the same continuation, not a stale one. A new MCP
process under the same private connection keeps the bodies that connection retained,
so the next message of one conversation begins with them rather than refetching;
another connection, an evicted body, a body over the budget and a superseded contract
all force refetch, and the service rechecks the current contract reference on every
call. Availability/configuration/role changes invalidate catalog and
continuation state. Cached content never restarts a task or native session.
Actual native `rho_call` feedback.read results now carry the same exact fetch
attribution as the compatibility tool; other operations/prose cannot assert it.

Source verification: Rho 63/63, Plugins 45/45. Real SDK subprocess checks cover
partial/oversized first objects, complete schemas, knownRefs, context/process loss,
revocation, stale selection and bounded cache refusal. Two-project Chrome checks
show base tables before P calls, separate presentation sessions, real DOM bases,
visible emphasis and notes, retained unconfirmed filter/focus, resource-first
receipts and 1600/390 widths. These use fixture native metadata and SDK clients,
with zero model requests/tokens. The following phase-5 evidence covers the selected
real model and installed consumer; same-project multi-task remains unselected.

### Installed native grades acceptance (phase 5)

The darwin-arm64 local candidate was packed with the explicit dirty-source override
and installed offline outside all three source checkouts. Its 3,887 installed
files and selected Core binary match the recorded SHA-256 inventory. Application
0.4.0 selects Agent 0.4.3, Documents 0.4.1, Files 0.4.0, Tables 0.4.2 and
Annotations 0.4.1; unselected owners have no runtime authority. Documentation
updated after acceptance is separate from the immutable package build inputs.

Claude Code 2.1.306 with Westlake HPC `westlakehpc/deepseek-v4.1-flash[1m]`
completed two grade projects with distinct original business sessions and two
restricted presentation sessions. Both base tables were actually visible before
their presenter started. Native-ready to server-received DOM-visible evidence was
2,391/296 ms for initial A/B and 328/271 ms for updated A/B. These same-host
measurements include rendering and receipt processing; they are not calibrated
browser frame times or a general performance result.

The successful trial used 77 model tool calls: 50 native and 27 MCP. Input tokens
including cache were 1,098,713; output tokens were 29,705. Each presenter used four
MCP calls. Three native command permission refusals recovered, no MCP schema or
cross-task misuse occurred, and one deliberately lost save response returned
unknown before the original document receipt was read. An earlier selector-failed
trial retains 23 tool calls and observed usage of at least 125,099 input/9,491
output tokens; its aborted in-flight usage is unavailable, not zero. These trials
do not establish a matched token-saving comparison with earlier shorter tasks.

Actual teacher questions stayed with their original business sessions. A shared
worker was killed after durable B acceptance and lost ACK; its replacement only
looked up the original receipt. Accept counts were one per project, B lookup one.
Each business entered Python analysis once per intended initial/feedback phase,
preserved teacher buffer edits, saved v3 and linked an explicit original-author
reply. Core Host starts and managed submissions were both zero. The native review
wait is explicit test coordination, separate from computation and throughput.

Acceptance records 32 unique installed checks, a stronger pending-save rerun,
34 real-model assertions, 14 installed browser/restart checks and 95 independent
domain/identity assertions mapped to frozen AC01–AC21. Contract paging, knownRefs,
context/process loss, stale authorization, hook crashes and expired-receipt cases
use installed SDK/fault fixtures; native automatic compaction was not forced.
Local evidence is `work/phase5-installed-dual-agent-20261021/results.html` with
requirements, exact identities, filtered actual traces and failure accounting.
The 900px view retains internal scrolling/column ellipsis. Human usability, accessibility, same-project multi-task, OS execution deduplication
and official distribution are not accepted by this bounded flow. No registry
publication or signing was performed.
