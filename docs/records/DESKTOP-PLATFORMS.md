# One Rho archive on Mac and Windows

Local rehearsal on 2026-12-26. The starting point was the
[Mac preview](MAC-DESKTOP.md#independent-and-paired-releases). The installed
Mac app, its service and an unrelated UI checkout stayed in place.

## A tab that missed a file

In a paired Chrome tab at 390 pixels wide, we cut network access beyond
the stream retry window. We wrote a CSV under a project whose path contained
Chinese characters and a space. The tab failed to return to live observation
when the network came back. Replacing a subscription could also reuse its
first refresh number. In the same-cursor test a new read was indistinguishable
from one that had populated the old file list.

The [browser client](../../src/browser.ts) now retains the read counter
across subscriptions. The service cursor keeps its original meaning.
An offline tab resubscribes on the browser's online event. A superseded file
read cannot overwrite a later result.

The [same exercise](../../test/reconnect-files.test.mjs) then showed the
new file. During a second outage we blocked reads even after the online
event, kept the old list visible and recovered with Reconnect. Both paths
kept the document, project and scoped credential. The recorded requests
included a file listing and no project opening, message send, action or
kernel call. The browser, incremental observation, snapshot and recovery
suites passed 36 tests. A further 18 kernel, session and managed observation
tests passed with the selected Core binary. The Windows holder test was
skipped on Mac.

## One selection, two packages

Rho `0.5.39` and Desktop `0.5.43` came from commit `be35da38`, with Core
`19b7ed7` and Plugins `95f1278`. The npm archive SHA-256 was
`09e4dc440669f37d65bfb8594777bfae13334fa10c1e7392a6ed1f867154aa09`.
Both desktop compositions recorded this archive and identical WebUI assets.
Their Node and Core executables differ by platform. A trial with another
archive carrying the same version failed the lockfile integrity check.

The [shared launcher](../../desktop/platform.cjs) uses the selected service's
Node and CLI directly. Windows keeps its Chromium profile under
`%LOCALAPPDATA%\Rho Desktop`. It verifies and copies the service into a
directory named for its content before starting it. Closing the last
window quits the Windows shell. The resident service owns the work.
Both platforms check the local service, lock, API and project methods
before showing a workspace.

We ran the [local release commands](../RELEASE.md#prepare-and-check-a-batch)
in two fresh stores. The first selected Rho and both desktops together.
The second advanced Rho, Windows and then Mac in three batches. Missing
Windows runtime files left the Rho pointer unchanged. The finished store
rejected another Windows release at the same version. Both histories
verified. Five release tests also covered the legacy Mac pointer and a
corrupt second update manifest. The protocol check covered 184 operations.

## Checks on each platform

- **Mac arm64.** All 12 desktop tests passed against the expanded ZIP.
  The app reused Rho 0.5.38, then started 0.5.39 and found the same project
  after an explicit stop of the disposable service. Two separate Mac update
  runs rejected a damaged file and an unexpected signer respectively.
  Restart and install on quit each retained the original service and Python
  process IDs and wrote one result. These used a temporary signing identity
  and a loopback server.
- **Windows x64.** We extracted both the per-user NSIS payload and the ZIP.
  The three executables (Rho, Node and Core) were x64. The shell archive,
  service contents, WebUI assets, Core identity and component records passed
  verification. We checked the installer against the local manifest and
  retained its blockmap. Under Wine 10 the packaged Windows Node verified
  the joint release store. Core answered `--help` and the retained service
  matched its recorded digest. A separate client on the same isolated
  loopback interface read the Windows service's HTML, JavaScript, project
  list and both protocol descriptions with HTTP 200.

  Opening a project stopped at the [volume check](../../src/storage/volume.ts).
  Wine's PowerShell stub returned no drive type. Rho classified the volume
  as unknown and refused to open it. We kept that guard in place. Rosetta
  translation errors interrupted subprocesses and the GUI attempt produced
  no usable workspace.
- **Linux arm64.** In an offline container the same npm archive and Linux Core
  opened a Unicode folder, answered the API 2.0 project requests and served
  HTML and JavaScript with HTTP 200. This covered the service and WebUI only.

That rehearsal left the Windows installer and GUI untested on native Windows. The
[manual workflow](../../.github/workflows/ci.yml) passed static validation
only. No CI job ran. Windows has no signing identity or enabled remote
feed. No source, packages or manifests were published.

## Windows 11 x64

On 2026-12-28 we followed [issue #122](https://github.com/YuLab-SMU/Rho/issues/122)
on Windows 11 Pro for Workstations 25H2, build 26200.9550. We used the
current source with a fix for the volume check. The original 0.5.43 installer
from the Mac rehearsal was unavailable.

### Opening a local folder without PowerShell on PATH

Windows reported a fixed drive for the folder `Rho 测试 01`. The desktop
launcher inherited a PATH without Windows PowerShell. Node failed to start
`powershell.exe` with `ENOENT` and the [storage preflight](../../src/storage/format.ts)
refused the project. Adding the PowerShell directory for that process made
the same preflight pass.

[Volume detection](../../src/storage/volume.ts) now uses the system path to
Windows PowerShell. The same folder passed with the original PATH. Unresolved
paths still return `unknown` and the local-volume requirement remains in place.
All 22 tests in `record-store.test.mjs` and `storage-production.test.mjs`
passed, including the isolated PATH regression and the external file lock.

### Building on Windows

We built source `306db77a` (upstream `ba5184e8` plus the volume fix) with
Plugins `9e24173` and the verified Core binaries from `19b7ed7`. Only the
disposable build checkout advanced the versions to Rho 0.5.45 and Desktop
0.5.49 (`595af5d0`). The Windows runtime used Node 22.22.3 and Electron
45.8.2. No existing CLI, project or system PATH was replaced.

The desktop lockfile installed with npm 10.9.8. npm 11.12.1 rejected missing
optional Codex entries on that step. The reverse happened during offline
assembly. npm 10 failed while saving the dependency tree (`edge.spec`).
npm 11 installed the same locally packed Rho and Core. The loopback checks
selected the expected Core for all four targets.

The [Windows archive check](../../desktop/windows.mjs) originally looked for
`$PLUGINSDIR/app-64.7z`. The pinned Windows 7za listed the embedded 7z
directly at offset 180415. Requesting the 7z format extracted the application
from the EXE. We reran the extractor and checked both payloads against the
build output, including the x64 executables, desktop composition, ASAR,
Node and service fingerprint. The failed combined run did not advance the
local release store. We used the retained output of the separate desktop
stage. No installer was signed or published.

SHA-256 of the local files

- `rho-workspace-rho-0.5.45.tgz`\
  `13fda03d5afae2fbf0941871e2718429db95276e6fac0b9e1318a7702f33a3c1`
- `Rho-0.5.49-win32-x64.exe`\
  `04450d061ed672dc0d21cefffc719b525520d6430aa5189a16cb8a23d28061cf`
- `Rho-0.5.49-win32-x64.zip`\
  `b71bb0d950315219fb72b18da8157b5006db744e5850dab3465e7c8c025e98be`

### Installed client

We used an existing non-elevated account with isolated home, profile,
temporary and service directories. No default service was running at the
start. The machine had Rho CLI 0.5.7. The shortcut
launch inherited a test PATH with neither that CLI nor PowerShell.

| Step | Observation |
| --- | --- |
| Install | Shell Open on the unsigned EXE, with no arguments, returned 0. No elevation or security prompt appeared. Windows registered Rho 0.5.49 and created a Start menu shortcut. The installed executable and ASAR matched the checked build. |
| First start | Launching the Start menu shortcut showed the project list and 已连接 within about 69 seconds. The native Versions menu was absent from the visible window, including after Alt and F10. Electron's menu data in an installed-client test, the installation record and CLI status agreed on Desktop 0.5.49, bundled Rho 0.5.45 and connected Rho 0.5.45. |
| Open | The first system picker reported that the temporary home lacked a Desktop folder. After creating the standard folders in that home, Ctrl+O opened the native picker. `Rho 测试 01` showed `数据.csv` with two rows, 苏州 12 and 深圳 19. |
| Quit and reopen | We closed the example window first and the project window last with Alt+F4. The shell exited. The shortcut reopened the same project overview in about 3.5 seconds with the same service PID. |
| Manual reconnect | With `新增.csv` added externally, Ctrl+R returned to the same project and showed both files. Explorer paste had not created the file, so we used a filesystem copy and checked the result in Explorer. |
| Recover | After verifying the isolated state, retained executable, lock PID and idle projects, we used the bundled CLI's `--stop --state-dir`. The window showed 离线 and kept the two files visible. We copied in `离线新增.csv` and pressed Ctrl+R. The same window showed 已连接 and all three files. The new file opened with 杭州 42. No app restart was needed. |

The service PID changed only after the explicit stop. Before and after both
reconnects the project list had one matching root with the same ID plus the
built-in example. The checks found no actions, runs, commands, terminals,
kernel sessions or cells. We started no calculation in this episode.
We closed the windows and stopped only the dedicated idle services.

### Automated checks and remaining failures

The 14 desktop unit tests and both browser reconnect tests passed. The
Chrome screenshots showed the additional CSV after each recovery. The
desktop suite included Windows PowerShell on its test PATH for the legacy
Rho 0.5.38 compatibility case.

The first [Electron run](../../desktop/test/desktop.test.mjs) timed out
after 390 seconds in the project restoration test. The shell process had
exited with code 0. Playwright still awaited stream closure while the
retained service ran. Stopping that disposable service released the wait
but prevented the next check from observing the original service. The
Windows fixture now checks the shell's exit code before relaunching and
waits for Playwright cleanup after stopping the service.

On the installed EXE, three of four tests then passed. The restoration
case took 44 seconds. It kept the service before the explicit stop and
reconnected to a new PID afterwards. The compatibility case reused Rho
0.5.38 and found the registered project after switching to 0.5.45.

Window size restoration failed repeatedly at 150% display scaling.
Electron reported 1121 × 741 immediately before quitting after a request
for 1120 × 740. The restored window measured 1124 × 743. The original
width assertion remains in place. The size change, cold-start delay and
missing visible Versions menu remain open. This run did not test Windows
10, a downloaded installer's SmartScreen behavior or a separate OS account.

### Recheck after the Agents update

During the first run upstream advanced to `e0df57dd`, including an Agents
page change and the same version numbers as our first local build. We
merged those changes with both Windows fixes at `8cc8adeb`. A disposable
checkout changed only the versions and lockfiles for Desktop 0.5.50 and
Rho 0.5.46 (`3412918a`). Core, Plugins, Node and Electron stayed the same.
The EXE and ZIP passed the local payload checks. Their executables, ASAR
and composition records matched the unpacked build.

SHA-256 of the local files

- `rho-workspace-rho-0.5.46.tgz` (platform release package)\
  `2e1d40bdbbd822ab7b0a614a514eec2cb8c24067df289c7ff0fb47f1ba5fe088`
- `Rho-0.5.50-win32-x64.exe`\
  `1052bab8f6f464c9acfb33b3897723697884d0a7f379628d91761fa9c4543f76`
- `Rho-0.5.50-win32-x64.zip`\
  `4a219c66262d57b6018c3af6704340dc43e1438a7699c8d5d4c313d56abe24a2`

Two storage CLI tests started during the plugin build and could not import
the kernel entry point. With the build complete, all 37 tests passed on
the same checkout (22 storage, 14 desktop and one local Agent detection).

We checked that the first installation still matched our build, with
no running shell or default service. We used the same account, a fresh
isolated profile and the same restricted PATH for a second project.

| Issue #122 step | Result on Desktop 0.5.50 |
| --- | --- |
| Install | Passed. Shell Open on the EXE upgraded our 0.5.49 installation and exited with code 0. No administrator or security prompt appeared. The Start menu shortcut was present. The installed EXE, ASAR, composition, Node and CLI matched the payload. |
| First launch | Connected with the project list in about 67 seconds from the Start menu shortcut. The visible Versions menu check failed again, including with F10. The installed composition and service status gave Desktop 0.5.50, bundled Rho 0.5.46 and connected Rho 0.5.46. |
| Open folder | Passed. Ctrl+O and the native picker opened `Rho 测试 01`. The table showed 苏州 12 and 深圳 19 from `数据.csv`. |
| Quit and reopen | Passed manually. We closed the home window, then the project. The shortcut returned to the original project in about 3.3 seconds. The overview showed `数据.csv`. |
| Manual reconnect | Passed. We pasted `新增.csv` into the folder in File Explorer. The overview showed one file before Ctrl+R and two after it. The service PID was unchanged. |
| Interrupt and recover | Passed. After the same identity and idle checks we stopped only the test service with the bundled CLI. The window showed 离线 and the last two files. We pasted `离线新增.csv` in Explorer. One Ctrl+R restored 已连接 and all three files in the same window without restarting the app. The new table showed 杭州 42. |

The responding service had a new PID after recovery. We found a single
registration for the test folder with its original ID in every check.
Both projects had zero actions, runs, commands, terminals, kernel sessions
and cells. We closed the client and stopped its idle test service.

The packaged Electron suite passed two of four cases on the extracted
EXE. It timed out waiting ten seconds for `数据.csv` on relaunch and
reported the same 1124 versus 1120 width failure. The compatibility case
retained the existing 0.5.38 PID and found the project after the explicit
switch to 0.5.46.

The first installed run also passed two of four. In a new test profile
the application reported that it could not prepare the local service,
before opening a folder. Both drives had free space. A repeat with the
same installation and unchanged assertions passed the folder, relaunch
and recovery case in 46 seconds. It also verified the three version
values through Electron's application menu data. Three of four cases
passed on that repeat. Only the width assertion still failed (1124
versus 1120). We could not establish the causes of the startup error or
the earlier restoration timeout. Neither the installer nor the ZIP was
signed or published. No update feed was created.
