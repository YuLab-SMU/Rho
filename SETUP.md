# Set up Rho

This page is for an Agent. A person asked you to read it and install and configure Rho for
them. If you are reading a summary of this page, get the whole file first:
`curl -fsSL https://yulab-smu.top/Rho/doc/setup.md` (`curl.exe` in Windows PowerShell).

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
| npm | `npm -v` and `npm prefix -g` | A version, and the folder npm installs into; `node -p process.execPath` says where this Node is. No npm means this Node came with another program, such as your own app's runtime: tell the person Rho needs a Node with npm, from nodejs.org or a version manager, and stop. Do not fetch npm into that program's folder. If `npm prefix -g` is inside your own app's runtime (such as `.cache/codex-runtimes`), ask the person before installing there: an update of the app can remove what is installed in it |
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

- **Nothing installed, or no state folder has run Rho:** go on with step 3.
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
`"name":"rho"`, the native loader routes and the files it wrote. New sessions load the skill
through the Agent's own Skill loader.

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

The steps above apply, typed as below, in PowerShell or in Git Bash. They need no script file,
no change to the execution policy and no hidden window: run each command as it is. Earlier
versions of this page had Agents write PowerShell files that bypassed the execution policy,
downloaded the skill and started Rho hidden, and security software such as Huorong flagged them
as a downloader.

- Call `npm.cmd`, `npx.cmd` and `rho.cmd` rather than `npm`, `npx` and `rho`. In PowerShell
  those are scripts, which Windows' default execution policy refuses to run. In Git Bash, `npm`
  fails when `C:\Windows\System32` comes first in `PATH`, because the `bash` there is WSL's.
- Write paths as `"$HOME\.rho"` in PowerShell and `"$HOME/.rho"` in Git Bash. In
  Windows PowerShell 5.1, `curl` is another command: use `curl.exe`.
- Python is not needed.

1. **Check the machine** as in step 1, with `npm.cmd -v` and `npm.cmd prefix -g`. Commands go
   in the `npm prefix -g` folder itself.
2. **Look for a Rho that is already here** with `npm.cmd ls -g @rho-workspace/rho`,
   `rho.cmd --status`, `rho.cmd --status --state-dir "$HOME\.rho-service"` and
   `rho.cmd --status --state-dir "$HOME\Rho\state"`, and go on as step 2 says.
3. **Install** with `npm.cmd install -g @rho-workspace/rho`, and check with
   `rho.cmd --version`. A `PATH` the person changed reaches your shells only after your app
   restarts; until then use the full path, `<npm prefix -g>\rho.cmd`.
4. **Start a new setup** in PowerShell with

   ```powershell
   rho.cmd --root "$HOME\.rho" --open --background
   ```

   If you are Codex:
   `rho.cmd --root "$HOME\.rho" --agent-backend codex-acp --open --background`.
   In Git Bash, use `rho.cmd --root "$HOME/.rho" --open --background`.
   To restart an existing service, keep both original folders as in step 4. For example,
   the earlier PowerShell setup used
   `rho.cmd --root "$HOME\Rho\projects" --state-dir "$HOME\Rho\state" --open --background`.
   Run the status command printed by that start in a separate shell command.
5. **Install the skill** with `rho.cmd --install-skill "$HOME\.claude\skills\rho"`. Codex:
   `"$env:USERPROFILE\.codex\skills\rho"` in PowerShell, or `$env:CODEX_HOME\skills\rho` when
   `CODEX_HOME` is set.
6. **Connect yourself** as in step 6, with
   `rho.cmd --grant "<connectionFile>" --project "City bike-share demand" --agent codex`
   (or `--agent claude-code`), or `rho.cmd connect "$HOME\.rho\City bike-share demand" --as YOUR_AGENT_NAME`.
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
