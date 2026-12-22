# Set up Rho

This page is for an Agent. A person asked you to read it and install and configure Rho for
them. If you are reading a summary of this page, get the whole file first:
`curl -fsSL https://yulab-smu.top/Rho/doc/setup.md`.

If a reader rejects `text/markdown`, open the [HTML guide](https://yulab-smu.top/Rho/doc/setup.html)
or read the full Markdown in PowerShell with
`curl.exe -fsSL https://yulab-smu.top/Rho/doc/setup.md`.
A format error calls for another reader. If the host blocks network access,
use an allowed connection. For a timeout check connectivity. For an HTTP
error check the URL and status. For a local access error check the target
directory and permissions before retrying.

Rho is a local workspace with a browser interface. The person and their Agent work on the same
R and Python projects there: a live Notebook, files, figures and notes. Rho runs on this machine
and drives the Agent client the person already has (Claude Code or Codex). There is no Rho
account and no Rho server. Steps 4 and 5 need a version whose `rho --help` lists `--background`
and `--install-skill`; step 3 installs one.

Do the steps in order; each one says how to check it. Write to the person in the language they
used. Ask the person only where a step says so, and otherwise go on. If you cannot run commands
on this machine, give the person these steps instead. On Windows, read [On Windows](#on-windows)
first.

## Rules

- Use the person's own permissions. Never run `sudo`. When a step needs it, say why and what
  the person can do, then wait.
- Leave alone anything that already exists or runs. Do not stop, restart, overwrite or delete
  it unless the person says so.
- Run each command as it is given. Do not write the steps into a script file, and do not change
  a shell's execution policy or security settings to run them.
- The `connection.json` and `agent-*.json` files in Rho's state folder are credentials. Name
  their paths, but never print or paste their contents.
- Report what you saw. When a step fails, give the command and what it printed, and stop. Tell
  the person which steps are done and which one to continue from: each step checks before it
  changes anything, so running the steps again is safe.

## 1. Check the machine

| Check | Command | What is needed |
| --- | --- | --- |
| System | `uname -s` | `Darwin` (macOS) or `Linux`. Anything else is Windows, such as `MINGW64_NT-…` in Git Bash, and so is a shell with no `uname`: follow [On Windows](#on-windows) |
| Node | `node -v` | Rho is tested on 22.22 or later, below 27. A Node 22 below 22.22 has not been tested: say so in your report and go on (npm prints one `EBADENGINE` warning). Below 22, or 27 and later: tell the person to install Node 22, 24 or 26 (from nodejs.org or a version manager), and stop |
| npm | `npm -v` and `npm prefix -g` | A version, and the folder npm installs into; `node -p process.execPath` says where this Node is. If npm is unavailable, stop and use an installation with npm. Node might belong to another program. Do not fetch npm into that program's folder. If `npm prefix -g` is inside your own app's runtime (such as `.cache/codex-runtimes`), ask the person before installing there: an update of the app can remove what is installed in it |
| Python 3 | `python3 -c "import fcntl"` | It prints nothing. Rho's file lock needs it on macOS and Linux. On a Mac where it fails, the person installs the Command Line Tools with `xcode-select --install`; wait for that |
| R | `Rscript --version` | Optional: only R work needs R |
| Your client | `claude --version` or `codex --version` | Which Agent you are. Another client works too; steps 5 and 6 say how |

## 2. Look for a Rho that is already here

```sh
npm ls -g @rho-workspace/rho
rho --status
rho --status --state-dir "$HOME/.rho-service"
rho --status --state-dir "$HOME/Rho/state"
```

The first command shows the installed version, if there is one. `rho --status` looks at the
platform state folder (`rho paths` names it). The last two look at the state folders earlier
instructions used, `~/.rho-service` and `~/Rho/state`. Each prints one JSON line:
`status.running`, its `url`, `answers` (`200` when the address answers), a `note` saying how it
stands or how it last ended, and `others`, the other Rho services running on this machine.

- **No package installed.** Continue at step 3.
- **Package installed, no service yet.** Verify the launcher and continue at step 4.
- **A service is running and answers `200`.** Keep its `status.state`, `status.url` and
  `status.log` (when present). Use that service and skip to step 5.
- **A service has run here but is stopped.** Ask whether to restart it or set up a new one.
  To restart it, keep its `status.state` and original projects folder and go to step 4.
- **`rho --status` is refused as an unknown option:** that Rho is older. Read a state folder's
  address with `node -p "require('<state folder>/connection.json').url"`, and check it with
  `curl -s -o /dev/null -w '%{http_code}' <url>` (`200` running, `000` nothing answering).

For an existing service, find the original projects folder in `ready.startup.projects` in its
startup output or log. Earlier setups often paired `~/Rho/state` with `~/Rho/projects` and
`~/.rho-service` with `~/rho-projects`. If the folder is unclear, check with the person before
restarting. Leave the services in `others` alone.

## 3. Install

```sh
npm install -g @rho-workspace/rho
```

- **`EACCES`:** npm's global folder belongs to root. Do not use `sudo`. Offer the person three
  ways, then wait for their choice:
  - they run `sudo npm install -g @rho-workspace/rho` themselves;
  - npm uses a folder they own: `npm config set prefix ~/.npm-global`, add `~/.npm-global/bin`
    to `PATH` in their shell profile, and install again;
  - a Node version manager such as nvm, fnm or Volta.
- **Very slow or timing out** (common in mainland China): tell the person. With their
  agreement, install again with `--registry=https://registry.npmmirror.com`.

Check: `npm ls -g @rho-workspace/rho` shows the version, and `rho --version` prints it.

- **The install succeeded but `rho` is not found:** the folder npm puts commands in is not on
  this shell's `PATH`. It is `$(npm prefix -g)/bin` on macOS and Linux and the `npm prefix -g`
  folder itself on Windows. Check that `rho` is there, use its full path in place of `rho` in
  the steps below, and tell the person to open a new terminal, or restart their Agent app, so
  that it finds `rho`. A `PATH` changed after a program started does not reach that program or
  the shells it starts. Do not install again: the package is installed.

## 4. Start Rho

For a new setup, run

```sh
rho --open --background
```

If you are Codex, use `rho --agent-backend codex-acp --open --background` for a new setup.

**To restart an existing service**, reuse both folders from step 2 and any original start
options. For example, if the previous service used these two folders, run

```sh
rho --root "$HOME/Rho/projects" --state-dir "$HOME/Rho/state" \
  --open --background
```

Quick start can move projects from `~/Rho/projects` into `~/.rho` and select a different
state folder when both flags are omitted.

The command returns once Rho is ready, within a minute. The first JSON line gives the address
in `ready.url`, the private file path in `ready.connectionFile`, and the two folders in
`ready.startup.projects` and `ready.startup.state`. The next lines name the process, the log
and the commands to check and stop this service. The previous log is `rho.previous.log` beside
the current one. If `--open` cannot open a browser, the log says why.

- **It printed an error instead:** show the person what it printed and stop.
- **Check again in a separate command.** Run the check printed at startup. For the default
  state use `rho --status`. For the example restart use `rho --status --state-dir "$HOME/Rho/state"`.
  Expect `"running":true` and `"answers":200`. Otherwise check `status.note` and the log.
  If your client ended the background process, give the person the same start command without
  `--background` to run in a terminal they keep open. Go on when it answers.

A fresh default setup puts the example project, `City bike-share demand`, in `~/.rho`. Quick
start records any migration from `~/Rho/projects` in the platform state folder.

Rho keeps running until it is stopped, the person logs out or the machine restarts, or the
container or sandbox it runs in ends; it does not start again by itself. On a remote machine or
in a sandbox, `127.0.0.1` is that machine's own address, not the person's: say so, and say that
reaching it from their browser needs a forwarded port.

## 5. Install the Rho skill for yourself

The skill tells you, and your later sessions, how to work with Rho: its tools, the live
Notebook, how to connect, and what to do when something fails. It ships in the package you
installed, matching its version, so nothing is downloaded:

```sh
rho --install-skill "$HOME/.claude/skills/rho"
```

Codex: `rho --install-skill "${CODEX_HOME:-$HOME/.codex}/skills/rho"`.

- **Another client:** use the folder it loads user skills from. If you do not know it, skip this
  step and say so in your report.
- **A `rho` folder is already there:** it is an earlier copy of this skill, and these files
  replace it. If it holds another skill, the command refuses: ask the person first.
- **`--install-skill` is refused as an unknown option:** the installed Rho is older. Run
  `npx -y @rho-workspace/rho@latest --install-skill "<folder>"`, which installs the skill of the
  latest version without changing the installed Rho.

Check: the command prints one JSON line with `"kind":"agent-local"`, `"owner":"agent"`,
`"name":"rho"`, its mode and the files it wrote. In `stub` mode check
`SKILL.md` and `references/README.md`, then run `rho skills get rho --reference install`.
The remaining topics come from the installed CLI. Use `--full` for a static offline copy
and check every listed file. A new session loads the Skill through the client's own loader.

## 6. Connect yourself to the example project

Use the state folder from step 2 if Rho was already set up. First check that your client can
read its own configuration: `claude mcp list` or `codex mcp list` lists its MCP servers, or says
there are none, without an error. If it cannot, such as Codex's `failed to resolve CODEX_HOME`,
your shell does not see the configuration folder the person's app uses. Do not set `HOME` or
`CODEX_HOME` for the whole system to work around it: give the person the command below to run
in their own terminal, and go on with step 7.

For Claude Code and Codex, replace `<connectionFile>` with `ready.connectionFile` from step 4.
If you skipped step 4, use `connection.json` inside the `status.state` folder from step 2.

```sh
rho --grant "<connectionFile>" --project "City bike-share demand" \
  --agent claude-code
```

(or `--agent codex`). Its reply is one JSON line, and `added` names the entry it made.

Another client gives itself a stable session name and asks Rho how to connect:

```sh
rho connect "$HOME/.rho/City bike-share demand" --as YOUR_AGENT_NAME
```

For an existing service, use the example's actual folder under the original projects folder
and add `--state-dir "<state folder>"` to `rho connect`.

The reply names the MCP server to add, its `command` and `args`, ready entries for the clients
Rho has been used with, and how to check the connection. Add it with your own client's mechanism
for a local stdio MCP server, keep unrelated settings, and use private configuration scoped to
this project when available. The reply names the path of your credential file: use it to
configure, and do not paste the reply whole into chats or issues.

Reload your MCP tools if supported, or start a new session in the project folder.
Check that `rho_index` answers and names the correct project scope. A configuration
entry alone is not a successful connection. If the current session cannot reload,
tell the person what was configured and that verification needs a new session.
A client without local stdio MCP support must report that limitation.

## 7. Check R for the Notebook

Skip this step if there is no R: everything except running R works without it. Rho's live R
session needs the package `jsonlite`:

```sh
Rscript -e 'cat(requireNamespace("jsonlite", quietly = TRUE), "\n")'
```

If it prints `FALSE`, install it with
`Rscript -e 'install.packages("jsonlite", repos = "https://cloud.r-project.org")'`.

The example project's scripts also use ggplot2, dplyr, tidyr, patchwork and scales. Say which
are missing, and install them only when the person asks:

```sh
Rscript -e 'p <- c("ggplot2", "dplyr", "tidyr", "patchwork", "scales"); cat("missing:", p[!vapply(p, requireNamespace, logical(1), quietly = TRUE)], "\n")'
```

## 8. Tell the person

Keep it brief, in their language:

1. **Rho is a page in their web browser,** not this chat or a terminal: the address
   `http://127.0.0.1:…`. Opening it in a browser on this machine is all the access needed: no
   account, link or code.
2. **Where things are.** Give the actual projects folder, state folder, log path and installed
   version. If you skipped step 4, use the folders from step 2 and `status.log` when available.
3. **What is done and what is missing,** step by step, and what works without what is missing.
4. **How to start working**, in either place:
   - in the browser: open `City bike-share demand` and ask in Rho's Agent panel;
   - in a new session of this client started in the example's folder under the projects folder, where
     Rho's tools and the skill are available.

   Read the example's `README.md` and suggest three questions they could ask about it.
5. **How to open their own folders:** `rho open <folder>`, or asking an Agent to open the folder
   with Rho. The folder stays where it is and opens as a project in their browser.
6. **How to check, stop and restart Rho.** Give the check and stop commands for this service.
   The defaults are `rho --status` and `rho --stop`. For another state folder, add
   `--state-dir "<state folder>"` to both. The restart command in step 4 must keep both
   `--root` and `--state-dir` for an existing custom or legacy setup.

## On Windows

Use PowerShell 5.1 or 7. Run commands directly, without saving a script or changing
execution policy. Use the `.cmd` launchers to avoid blocked PowerShell wrappers. In
Git Bash also use `npm.cmd` and `rho.cmd`, with paths like `"$HOME/.rho"`. Use
PowerShell for the checks below. Python and R are optional for setup.

### Before installing

**1. Check this shell.** Run the following together. These checks need no Rho
installation. Keep the output local because it can identify the account.

```powershell
$commands = 'node.exe', 'npm.cmd', 'rho.cmd', 'Rscript.exe'
$found = Get-Command $commands -CommandType Application -ErrorAction Ignore
$found | Format-List Name, Source
if ('node.exe' -notin $found.Name) { throw 'Install Node with npm first.' }
node.exe -p "process.version + ' ' + process.execPath"
if ('npm.cmd' -notin $found.Name) {
  throw 'This shell has no npm.cmd. Use a Node installation with npm.'
}
npm.cmd --version
if ($LASTEXITCODE) { throw 'Check the npm installation.' }
$prefix = npm.cmd prefix -g
if ($LASTEXITCODE -or -not $prefix) { throw 'Check the npm prefix.' }
$rho = Join-Path $prefix 'rho.cmd'
[pscustomobject]@{
  Prefix = $prefix
  OnPath = ($env:Path -split ';').TrimEnd('\') -contains $prefix.TrimEnd('\')
  Launcher = Test-Path -LiteralPath $rho -PathType Leaf
} | Format-List
npm.cmd root -g
```

Apply the Node version check in step 1. If Node or npm is missing, stop before
installing. Check both command sources and the prefix. An editor or Codex Desktop
may supply Node under `.cache\codex-runtimes`. Use a separate Node installation
with npm. Never bootstrap npm inside the host application. If the prefix belongs
to that application, stop and choose a user-managed installation with the person.

Check the client you are setting up. For Codex run `codex --version` and
`codex mcp list`. For Claude Code run `claude --version` and `claude mcp list`.
An empty list with exit code 0 is fine. If listing fails, keep the error local
and pause the Skill and MCP steps. Compare the CLI's configuration directory
with the desktop app's. For Codex check `CODEX_HOME`, `HOME` and `USERPROFILE`.
A version can print even when the CLI cannot read its configuration. Never set
a system-wide home or create a second configuration to work around this.

**2. Find an existing installation.** Run `npm.cmd ls -g @rho-workspace/rho`.
Compare the package version, the launcher at `$rho` and the `rho.cmd` found
on PATH. If they disagree, identify the intended installation before proceeding.
When the prefix has the right launcher, use `& $rho --version` and substitute
`& $rho` for `rho.cmd` below. In a fresh shell set
`$rho = Join-Path (npm.cmd prefix -g) 'rho.cmd'` again after checking the prefix.
If the desktop app started before PATH changed, restart it to inherit the new PATH.
A missing PATH entry alone needs no reinstall.

If Rho is installed, check `rho.cmd --status`, `rho.cmd --status --state-dir "$HOME\.rho-service"`
and `rho.cmd --status --state-dir "$HOME\Rho\state"`. Include any known custom state.
Follow step 2 for running or stopped services. If only the package is installed,
continue at step 4.

**3. Install only if missing.** Once you have confirmed the target, test whether
you can create a file in the prefix or its nearest existing parent. This creates
an empty file that Windows removes on close. Stop on a permissions error.

```powershell
$probeDir = $prefix
while ($probeDir -and -not (Test-Path -LiteralPath $probeDir)) {
  $probeDir = Split-Path -Parent $probeDir
}
if (-not $probeDir) { throw 'Check the npm prefix.' }
$probe = Join-Path $probeDir ([IO.Path]::GetRandomFileName())
$stream = [IO.FileStream]::new(
  $probe, 'CreateNew', 'Write', 'None', 1, 'DeleteOnClose'
)
$stream.Dispose()
```

Run `npm.cmd install -g @rho-workspace/rho`. Repeat step 2 and confirm that
`& $rho --version` matches the installed package. If the package is listed but
the launcher is missing, check the prefix and npm's link settings before retrying.

### Start and connect

**4. Start once.** For a new installation choose one command.

```powershell
# Codex
rho.cmd --root "$HOME\.rho" --agent-backend codex-acp --open --background
```

```powershell
# Claude Code
rho.cmd --root "$HOME\.rho" --agent-backend claude-acp --open --background
```

When restarting, use the original `--root`, `--state-dir` and backend from step 4.
Run the printed status command in a separate shell. Look for `running: true`
and `answers: 200`, then open **City bike-share demand** at the reported address.
For an existing service, use the same state option as the status command above.
Get the private path without reading the file.

```powershell
# Include --state-dir after --status for a custom state directory.
$status = (rho.cmd --status | ConvertFrom-Json).status
if (-not $status.running -or $status.answers -ne 200) {
  throw 'Check the service log.'
}
$connectionFile = Join-Path $status.state 'connection.json'
```

Confirm it matches `ready.connectionFile` if you just started the service.

**5. Install the Skill** only after confirming the client's configuration folder.
Use the matching block. Keep an existing verified copy of the same version.

```powershell
# Codex
$codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { "$HOME\.codex" }
rho.cmd --install-skill "$codexHome\skills\rho"
```

```powershell
# Claude Code
$claudeHome = $env:CLAUDE_CONFIG_DIR
if (-not $claudeHome) { $claudeHome = "$HOME\.claude" }
rho.cmd --install-skill "$claudeHome\skills\rho"
```

**6. Connect to the example.** If the client already lists this project,
verify it first. Otherwise use one command with the connection file from step 4.

```powershell
# Codex
rho.cmd --grant "$connectionFile" --project "City bike-share demand" --agent codex
```

```powershell
# Claude Code
rho.cmd --grant "$connectionFile" --project "City bike-share demand" --agent claude-code
```

For another client use `rho.cmd connect "$HOME\.rho\City bike-share demand" --as YOUR_AGENT_NAME`
with the actual project folder and state. Check the client's MCP list again
from the project folder. Claude Code uses a local entry and Codex uses a user entry.
In a new session in the project, discover the tools and call `rho_index` with
`{}`. Check its project scope. If interrupted, report the last verified step
and resume at the first missing one. Keep “configured” and “verified in a new
session” separate.

### Finish

7. **Check R** as in step 7. Windows PowerShell 5.1 drops the double quotes inside an argument it
   passes to a program, so these use single quotes in R:

   ```powershell
   Rscript -e "cat(requireNamespace('jsonlite', quietly = TRUE), '\n')"
   Rscript -e "p <- c('ggplot2', 'dplyr', 'tidyr', 'patchwork', 'scales'); cat('missing:', p[!vapply(p, requireNamespace, logical(1), quietly = TRUE)], '\n')"
   ```

   Install `jsonlite` with `Rscript -e "install.packages('jsonlite', repos = 'https://cloud.r-project.org')"`.
   A first line `Setting LC_CTYPE=C.UTF-8 failed` is R reading Git Bash's locale; the checks
   still hold, and Rho keeps that locale from its own R.
8. **Tell the person** as in step 8. Use `rho.cmd --stop` for the default state. For another
   state folder, include the same `--state-dir` in both the status and stop commands. A clean
   stop prints `{"stopped":…}` and stops any managed Host this service started.
