# Running a server script from Studio

2026-12-29.

We followed two Windows feedback recordings in Chrome on
macOS. We used disposable projects and a stand-in for Hoploom that ran the
server commands in a separate local directory. Both language runtimes and
the MCP connection were real. The [browser regression](../../test/studio-server-feedback.test.mjs)
uses a test client with a scoped grant. No model or live SSH account is required.

## Where the code ran

With both project defaults set to this machine, the editor opened a server
Python file. Run succeeded, but its working directory was the local project.
The request had lost the server location. The graph also gave no reason for
its incomplete folder warning. Opening a Word file from Notes reached the
UTF-8 decoder.

The editor now names the target on Run. The button and shortcut send the
selected buffer or statement to the same notebook. For a server file,
Studio compares the document's transport, destination and folder with the
saved location. The kernel checks the location revision again when admitting
the request. A different live session stays intact. Selecting a server under
Files can explicitly set the defaults for new R and Python sessions. Browsing
alone leaves them unchanged.

## What the replay established

- With a deliberately missing local R executable, the console identified the
  local failure and offered a server choice. The underlying diagnostic was
  available in Details.
- Run on a Python statement and the keyboard shortcut on a selected R script
  both recorded the server location. A separate MCP client used
  `rho_kernel_run` with the same notebook, language and place. In each language
  it read the variable created in Studio and returned the test server folder.
  Its new variable appeared in Studio. Changing the saved folder blocked the
  next run without adding a cell.
- The graph distinguished the R and Python notebook entries by server and
  language. With 251 files in one folder it identified the folder and the
  250-file cap. The file walk also reports project, depth and read failures
  for up to 16 example folders. Its existing scan limits are unchanged.
- The Word file showed a reader suggestion and an action to reveal the local
  project folder. No text document opened. In the static PNG viewer, 200%
  doubled the rendered width relative to 100%. The note stayed on the
  selected area. The external handoff showed a paste-and-send step, and
  denied clipboard access produced a retry message. Neither case started
  an Agent conversation.

## Limits

These checks cover a shared Rho notebook. A separately launched remote
interpreter has its own variables. The graph does not crawl a remote disk.
Zoom preserves the source pixels. Word preview still requires another reader.

## Windows 11 regression

On 2026-12-29 we repeated the reported paths on Windows 11 x64 build
26200.9550 with Chrome 159 and the Rho 0.5.51 source service. Each run used
a disposable project and separate service state. The results below describe
this machine. The original recordings do not identify the installed programs.

### Local R in Notebook

For [issue 125](https://github.com/YuLab-SMU/Rho/issues/125), PowerShell
found Rscript 4.5.1 and the Windows installer had registered R64. We removed
R from the test launcher's PATH only. The direct runner reported a missing
Rscript. With session persistence enabled, the wrapper could exit before
the service read its lease, leaving only a wrapper startup error. Both
cases left the cell unrun and Variables empty.

The [runtime selection](../HEADLESS.md) now consults the installer when
no explicit program or PATH match exists. In Chrome, PATH, `--rscript`,
`RHO_RSCRIPT` and the registered installation all ran `x <- 1 + 1` locally.
The cell printed 2 and Variables showed x. After interrupting `Sys.sleep`
with Ctrl+Break, the same session printed 3 for `x + 1`. Both direct and
supervised runs with a missing explicit executable identified the local
program and how to set it. Neither retried the cell or switched hosts.
We simulated missing executables and a blocked registry query without
uninstalling R.

The installed Desktop 0.5.62 shell reproduced the wrapper failure with
its bundled 0.5.58 service under an isolated profile. With the source
service, the empty profile initially lacked `jsonlite`. Pointing only the
test process at the existing R library let the same shell display 2 and x.
The installed application was unchanged.

### Server directory browsing

For [issue 124](https://github.com/YuLab-SMU/Rho/issues/124), we used
Windows serverctl 0.9.0 through the legacy Hoploom path and Windows
OpenSSH 9.5p1 directly. A loopback SSH endpoint limited reads to test
folders in WSL. We sampled visible console windows and foreground handles
while expanding three uncached levels in the sidebar and three in Files.

| Windows client | Foreground terminals before | After |
| --- | ---: | ---: |
| serverctl | 6 | 0 |
| Direct OpenSSH | 0 | 0 |

Each detached serverctl launch brought Windows Terminal to the foreground
for roughly 1.0–1.2 seconds. Alias lookup opened one additional window,
excluded from the table. Local and cached reads opened none. With hidden
background launches the three sidebar reads took about 4.1 seconds together
in one run, down from 5.7 seconds on this endpoint. These times include
client work and rendering.

Both clients showed a controlled listing error and a 4.2-second test timeout.
The endpoint observed disconnection. Manual retries succeeded without
opening a terminal or taking focus. Keep connected reused one serverctl
connection. Browsing left the language defaults unchanged and started no
analysis session. The Windows interactive terminal tests also passed.
We did not have a standalone Hoploom binary or test a public network.
