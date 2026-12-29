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
The recordings do not establish the cause of the Windows console flashes
or whether the local R installation was discoverable. Native investigation
continues in [issue 124](https://github.com/YuLab-SMU/Rho/issues/124)
and [issue 125](https://github.com/YuLab-SMU/Rho/issues/125).
