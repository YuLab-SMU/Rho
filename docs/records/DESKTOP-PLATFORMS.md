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

### Windows startup and window recovery

We [reported the 0.5.50 results](https://github.com/YuLab-SMU/Rho/issues/122#issuecomment-8126093814).
On [CI for d08de9c8](https://github.com/YuLab-SMU/Rho/actions/runs/52144087583)
the Windows and documentation jobs passed. The Linux job reported eight
failures across Chrome, window and file handling, guidance, layout and
visual tools. That workflow did not run the packaged desktop suite.

On the first launch of installed Desktop 0.5.50 the profile existed about 53 seconds before
the runtime directory appeared. Another empty profile using the same
installation took only 1.1 seconds to reach that point and 13.8 seconds
to connect. A fresh ZIP extraction restored the delay. It took 44.1
seconds to begin copying and 55.9 seconds to connect. A new profile alone
was insufficient to reproduce a first launch.

The service contained 4,244 files in 742 subdirectories. In separate
system-drive trials, copying took 3.5 seconds and a first sequential
verification of that copy took 35.4 seconds. Batched reads cut verification
to 11.8 seconds with the identical service digest. These observations
do not establish which part of the Windows I/O stack incurred the delay.

The [runtime preparation code](../../desktop/runtime.cjs) began using
the selected Windows service digest to name the destination. It staged a
private copy, checked both trees against the recorded SHA-256 in packaging
order, and published only a matching copy. At this stage the read and
copy batches had at most 32 entries. Files larger than 256 KiB used the
existing streaming hash. Links and altered files still failed. A simulated sharing
violation verified that a rename can retry without recopying. The original
failure did not record an error code, so its cause remains uncertain.

At 100%, 125% and 150% process scaling the same 1120 × 740 request
produced outer sizes of 1120 × 740, 1122 × 741 and 1121 × 741 respectively.
At 150% the constructor inflated a saved outer width of 1121 to 1124.
The [window controller](../../desktop/chrome.cjs) saves normal client
dimensions and keeps the outer position. The shell applies the dimensions
before showing the window. The test checks the exact client size and the
whole outer rectangle against its value before quitting. The last project
address is captured at close and saved once the final window actually
closes.

Calling `setMenuBarVisibility(true)` left the menu hidden with the Windows
title bar overlay. The new top bar button opens Electron's application
menu. F10 also works without a button in the connected WebUI. Menu requests
from the page require a focused window and its verified main frame.

### Desktop 0.5.51 on Windows 11

We built `6893cad7` with a version-only commit in a temporary checkout
(`cd768c56`, Desktop 0.5.51 and Rho 0.5.47). The selected Core, Plugins,
Electron and Node were unchanged. The local WebUI checkout initially
lacked dependencies. We built the isolated checkout with the lockfiles.
An optional HTML plugin installation failed once. A browser test tried
to remove its SQLite file before closing the service, leaving the test
process running. We corrected the cleanup order and used a separate
temporary directory for the combined run. All 53 storage, desktop,
language and style checks passed without skips.

Both archives passed the payload checks and all four packaged Electron
cases passed. The folder, relaunch and recovery case took 48.5 seconds.
The compatibility case reused the 0.5.38 service with the same PID and
found the project after switching to 0.5.47. The window test passed at
150% with a 1120 × 740 client and an unchanged 1121 × 741 frame.

We extracted each ZIP to a new directory on the system drive with a
new isolated profile on that drive. Timings start at launch, excluding
extraction. Each is a single observation on this workstation. Build
activity overlapped the trials.

| First observed milestone | Desktop 0.5.50 | Desktop 0.5.51 |
| --- | ---: | ---: |
| Runtime directory created | 50.2 s | 1.6 s |
| Verified runtime available | 65.8 s | 26.3 s |
| Connected project list | 71.6 s | 32.7 s |

We opened a Chinese folder in the new portable app and reopened the
project three times (4.0, 3.1 and 4.7 seconds to connect). Each time
the service PID, project ID, client dimensions and frame rectangle were
unchanged. At 760 × 600 the English top bar kept the menu as an ellipsis
with an accessible name. There was no horizontal page overflow.

We upgraded the per-user installation through Windows Open. As in the
0.5.50 check, we launched the Start menu shortcut on the system drive
with a fresh profile on the data drive. The test PATH excluded the global
CLI and PowerShell. The first window appeared after 26.9 seconds. The
project list and Connected status were available after **29.1 seconds**,
down from **66.8 seconds** on 0.5.50. Both figures are single observations.
The wait before a window appears is still noticeable.

The menu button showed Desktop 0.5.51, bundled Rho 0.5.47 and connected
Rho 0.5.47. F10 opened the same menu. File → Open Folder opened
`Rho 测试 01` and `数据.csv` showed 苏州 12 and 深圳 19. Closing the home
window first and the project last restored the same project and service
in 3.6 seconds. Ctrl+R showed the second CSV. After an explicit stop of
the idle test service, the offline view retained both files. A single
Ctrl+R connected the original window to a new service PID. The third CSV
showed 杭州 42. We used external file copies in this run. The project was
registered once and no actions or runs appeared. We stopped the isolated
service and left the local test installation in place.

All four Electron cases passed again against the installed files in
99 seconds, including 43.9 seconds for the folder and recovery case.
Neither the preparation error nor the relaunch timeout recurred in these
runs. We have not established the original causes of those two failures.
The EXE and ZIP remain unsigned and local.

SHA-256 of the local files

- `rho-workspace-rho-0.5.47.tgz` (platform release package)\
  `a636804b0cc6f69e246eb0e666dc349b44fd63091a81710efd906ee5e71b3b78`
- `Rho-0.5.51-win32-x64.exe`\
  `000cb7b6968925f7ab4e085df21072fcb67ee18cdaf5d4d409eed612d67286bd`
- `Rho-0.5.51-win32-x64.zip`\
  `f3029267e4daa79f649665f2d0729ad0453eadd74540a2176b42fa8e81071306`

### First window during service preparation

We repeated the runtime preparation measurement with two more fresh
extractions on the system drive. Four Node file workers took 22.1 seconds,
including 17.5 seconds to check the copy. Sixteen took 16.0 seconds.
With previously read files on the data drive both settings took under
three seconds. The two cold trials still left a long wait with no visible
window. We kept the default process settings.

Desktop 0.5.52 (`5710e8db`, temporary version commit `66402d3d`) uses
the same Rho 0.5.47 package and service digest. When the service needs a
new copy, the workspace window first shows a local preparation page.
Copy and connection have indeterminate indicators. Verification counts
completed entries in both trees. A normal relaunch skips this page.

On the unpacked build the English light window displayed the copy status
in 1.5 seconds. The Chinese dark window displayed the same stage in
0.5 seconds on the next attempt. During verification we saw the progress
bar advance from 53.5% to 54.5%. Neither preparation page exposed the
workspace, language or Node APIs. Closing the first window during copying
and the next one during verification left the runtime directory empty
and created no service state. All 54 focused tests passed without skips.

The EXE and ZIP passed the payload checks. All four Electron cases passed
on the extracted build. We upgraded the per-user installation from 0.5.51
using Windows Open without elevation. Setup returned zero. With a new
isolated profile and the same restricted PATH, we observed these times
from launching the Start menu shortcut.

| Milestone on installed Desktop 0.5.52 | Elapsed |
| --- | ---: |
| Window detected | 0.8 s |
| Copy status readable | 1.6 s |
| Verification status readable | 4.5 s |
| Connecting to service | 21.7 s |
| Connected with project list in the same window | 28.1 s |

The connected list appeared about 39 seconds earlier than on 0.5.50.
These are single runs on this machine. The verification interval still
accounts for about 17 seconds. The button and F10 opened the menu. Versions
showed Desktop 0.5.52 and Rho 0.5.47 for both bundled and connected.

The Windows folder picker initially warned that the isolated home lacked
a Desktop directory. After creating the standard test directories, we
opened the Chinese project, read both CSV rows and confirmed that Ctrl+O
reopened the picker without the warning. Relaunch skipped preparation
and restored the project and service PID in 3.7 seconds. Both external
copy and Ctrl+R checks passed again, including reading 杭州 42 after the
service interruption. The service PID changed, the project ID did not,
and we found one registration and no duplicate work. We stopped the idle
test service. The unsigned installation remains local.

The installed Electron suite passed all four cases in 104 seconds.
It covered the compatible 0.5.38 service, the switch to 0.5.47 and exact
window restoration at 150% scaling. The earlier intermittent errors
did not recur on 0.5.52.

SHA-256 of the local files

- `Rho-0.5.52-win32-x64.exe`\
  `9ea5a61b9bf20418b023d2113b1cb0d96793d4702bcdc7768f329e505de29259`
- `Rho-0.5.52-win32-x64.zip`\
  `c03bdb39df3d937d1601ca5c09e92157e48bedc211eca0e017466ac48a89d6ac`

### Reducing Windows verification time

[CI for 9d24fc3c](https://github.com/YuLab-SMU/Rho/actions/runs/52151655256)
passed the Windows and documentation jobs. The Linux job failed. The
installer job was skipped.

We timed runtime preparation with fresh 0.5.52 extractions on this
Windows 11 machine. In a system-drive trial the copy took about 3.4
seconds, then checking the new tree took about 12.4 seconds. The SHA-256
updates themselves took about 0.2 seconds across both trees. A few large
files spent 2.7 seconds in synchronous opens. For small JavaScript files
the mean read time including the queue was 58 ms for the new copy and
2 ms for the original. In separate trials copying to the data drive, the
combined check took about one second. Reading back files on their write
handles shifted the delay to the initial read and took 17.6 seconds to
stage. These measurements do not identify the source of individual OS
delays.

[Runtime preparation](../../desktop/runtime.cjs) now checks the two
trees concurrently. Each reader queues up to 96 entries, waits for the
oldest when full, and streams the bytes in packaging order through one
1 MiB buffer. This overlaps slow opens even for large files. Only the
first Windows copy uses a [separate verifier](../../desktop/verify.cjs)
with a 32-thread I/O pool. The desktop and the resident CLI keep their
normal settings. Both digests must match the selected service before
the directory can be published. A later launch still verifies both
trees without starting the extra process.

We built Desktop 0.5.53 from `30932e71` with a local version selection
in `6306119a`. The Rho 0.5.47 archive and service digest were unchanged.
All 20 desktop unit tests passed. In the unpacked application closing
during copying or verification left no service state or staged files.
We then changed one byte of the staged Node license without changing its
length. An initial attempt to capture the error through a test substitute
timed out. The repeat with the native dialog reported a preparation
failure, discarded the copy and did not start a service.

The EXE and ZIP passed the payload checks and all four Electron cases
passed on the extracted app. On 0.5.53 only the new copy used the wider
pool. The installed shortcut still spent 12.5 seconds showing the
verification stage. In a separate ZIP run with the app on the system drive
and the profile on the data drive, the copy verifier exited 6.5 seconds
after launch. Both checks finished and the runtime appeared at 8.2
seconds. Checking the installed source could also delay publication.

SHA-256 of the local files

- `Rho-0.5.53-win32-x64.exe`\
  `5ca321d936337f79b0f4bc53cdc02b21f145959798461b7fc30b5fa8c675cf12`
- `Rho-0.5.53-win32-x64.zip`\
  `7a12ed2f06dc61c43556c2665c42a4732de4fba8c5f444de5c983172a8b4274c`

Desktop 0.5.54 (`d737312a`, local selection `53db3843`) sends both
trees to the same verifier. On Windows it reads physical files directly,
without Electron's archive handling. The desktop compares both returned
digests with the composition and waits for the verifier to exit before
publishing. With a fresh system-drive extraction, timing this step from
verifier launch through publication gave 6.3 seconds. Rho 0.5.47, Core
and Plugins stayed fixed throughout.

All 56 focused tests passed. In the new unpacked build, closing the
English window during copying and the Chinese window during verification
again left no staging directory or service state. The latter showed
progress from 53.3% to 54.5%. The same one-byte change to the staged
license triggered the native error dialog. The app discarded the
staging directory without starting the service.

The EXE and ZIP agreed on the payload. All four Electron cases passed
on the extracted build. We upgraded the per-user install from 0.5.52
to 0.5.53 and then 0.5.54 using Windows Open. Both installers returned
zero. These are individual measurements on this workstation, using the
Start menu shortcut, the same restricted PATH and fresh profiles. Each
first launch started without a retained runtime or a running service.

| Installed desktop and profile | Copy visible | Verifying | Connecting | Project list | Reopen |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0.5.52, data drive | 1.6 s | 4.5 s | 21.7 s | 28.1 s | 3.7 s |
| 0.5.53, data drive | 1.5 s | 4.2 s | 16.7 s | 23.7 s | 3.0 s |
| 0.5.54, data drive | 1.3 s | 4.5 s | 10.1 s | 16.9 s | 3.0 s |
| 0.5.54, system drive | 0.9 s | 3.5 s | 9.8 s | 15.1 s | — |

Times are elapsed from launch to the first observation of each status
through Windows accessibility. The list required both Connected and the
City bike-share project. Reopen is a separate launch with the service
still running. The earlier 0.5.52 reopen restored the Chinese project.
The later two reopened the example project list. For the last row we
kept the same 0.5.54 installation and changed to another empty profile.
Windows file caches were left intact.

With the profile on the data drive, the visible verification interval
fell from 17.2 to 5.6 seconds. The first list appeared 11.2 seconds
earlier. The 0.5.54 run still spent 4.5 seconds reaching verification
and 6.8 seconds between the connecting status and the list. F10 showed
Desktop 0.5.54 and Rho 0.5.47 for both bundled and connected. Both
isolated services answered 200 and had one project and no work in
progress. We stopped them after the checks.

For a second comparison we extracted each ZIP to a new directory and
created its profile on the same system drive. Playwright observed the
verification and connecting messages, then the connected example list.
We ran one build at a time and stopped its service before the next.

| ZIP | Showing verification | Launch to connected list |
| --- | ---: | ---: |
| 0.5.52 | 20.4 s | 31.4 s |
| 0.5.53 | 7.7 s | 17.5 s |
| 0.5.54 | 7.2 s | 18.2 s |

Both changes together shortened verification in the installed and ZIP
runs. The last ZIP reached the list 0.7 seconds later than 0.5.53.
The timings vary with file location and run conditions. They do not
establish an improvement from the second change in every configuration.

The same four Electron cases passed against installed 0.5.54 in 97
seconds. They covered service identity, opening and restoring a folder,
reusing a 0.5.38 service without a PID change, the explicit switch to
0.5.47, theme sync and window restoration. The unsigned local install
remains at 0.5.54.

SHA-256 of the local files

- `Rho-0.5.54-win32-x64.exe`\
  `b721a9206c19cab2f943250644d8f772cf2e85bc61d95195f14ab07469c21675`
- `Rho-0.5.54-win32-x64.zip`\
  `080cbd509130002c1461b5aaeb4ae6cf2222bcd82d9f94f54b6158f4da213188`

### Windows launch from the updated service

On December 28 we repeated [issue #122](https://github.com/YuLab-SMU/Rho/issues/122)
on Windows 11 x64 build 26200.9550 at 150% scaling. We fast-forwarded to
`47108288` and built the selected Plugins `25676a7` and Core `19b7ed7`
combination in isolated checkouts, reusing the verified Core artifacts.
The [upstream run](https://github.com/YuLab-SMU/Rho/actions/runs/52304416215)
passed Windows, macOS and documentation checks. Linux failed and the
installer job was skipped.

The unpacked upstream build spent 7.15 seconds between showing the
connection message and displaying the connected example project. A trace
showed two status processes taking 0.96 and 0.55 seconds. Even a status
probe loaded the kernel plugin. The server also compiled every operation
schema before the first request. An early timing probe broke the promise
interface of `execFile` and produced a spurious disk error. The corrected
probe and uninstrumented launches both opened the example.

On Windows the verified bundle can now check, start if necessary and
recheck the service from one launcher. Desktop still checks the lock,
responding loopback service and API before navigation. Older bundles,
folder opens and reconnects keep their previous paths. Status skips the
kernel import and protocol validation reuses the request validator for
the selected operation. Both service trees still undergo full integrity
checks.

In a separate development comparison we timed connection after integrity
checks, without rendering. On fresh copies of the same service the old,
new, new and old runs took 5.98, 5.11, 5.04 and 6.28 seconds. Each returned
one example project. The next comparison includes rendering.

For the local unsigned build we used `6f9adb8f` with version-only changes
in a disposable checkout (`9fc709a2`). We installed desktop dependencies
with npm 10 because npm 11 rejected the optional dependency entries in
the lock. Offline assembly with npm 10 failed while reading a dependency
specification. Assembly with npm 11 succeeded with the same lockfiles.
All 84 focused checks passed. Three folder and browser reconnect tests
passed after the plugin build finished. The initial run during the
rebuild could not import the plugin.

Playwright observed the unpacked desktop and a different empty profile
for each run on the data drive. It waited for the live connection
indicator and a visible City bike-share demand project. We stopped
each dedicated service before the next run and left OS caches intact.
Desktop 0.5.54 bundled Rho 0.5.50 and 0.5.55 bundled 0.5.51. Setup
ends at the first connecting message. Connection ends when the list
is ready. All times in the table are in milliseconds.

| Desktop | Setup | Connection | Total |
| --- | ---: | ---: | ---: |
| 0.5.54 | 5195 | 7153 | 12348 |
| 0.5.55 | 4820 | 5214 | 10034 |
| 0.5.55 | 5207 | 5750 | 10957 |
| 0.5.54 | 5457 | 7148 | 12605 |

In these four runs mean time to the list fell from 12.48 to 10.50
seconds. The connection phase accounted for 1.67 seconds of the
difference. Two runs per build cannot establish a typical startup time.

We upgraded the previous local 0.5.54 test installation as a standard
user by opening the EXE through the Windows shell. Setup exited with
code 0 without elevation. We checked the Start menu shortcut, installed
version and application archive. The test process excluded the global
Rho CLI and PowerShell from its search path. We used fresh profiles
under the same Windows account.

With Desktop installed on the system drive and the profile on the data
drive, Windows UI Automation first saw copy progress at 2.80 seconds,
verification at 4.12, connecting at 10.85 and a selectable project at
16.52. We confirmed Connected under Settings & tools afterwards.
F10 showed Desktop 0.5.55 and Rho 0.5.51 for both bundled and connected.
The verification message lasted 6.73 seconds, longer than the previous
5.6-second observation with Rho 0.5.47.

A second fresh profile on the system drive showed progress at 0.92
seconds, verification at 3.78, connecting at 10.40 and the list at
14.29. We confirmed Connected and stopped the idle example service.
The first activity check assumed a second project. We corrected the
test script and checked the single example before stopping it.

All four Electron tests passed both on the extracted build and on
the installed application. They covered the lock and service response,
folder restoration, reuse of 0.5.38 with the same PID, switching to
0.5.51, theme sync and window bounds. We also checked the installed
client against the remaining steps of the issue.

- File → Open Folder registered `Rho 测试 01`. We read both rows of
  `数据.csv` in the grid, 苏州 12 and 深圳 19. Closing that window last
  and opening the shortcut again returned to its overview in 3.31 seconds.
- We copied `新增.csv` in File Explorer. Ctrl+R showed two CSV files
  with the same service PID and project ID.
- We checked the answering process, state, executable, lock and empty
  activity lists before stopping only that service. The open window
  reported the lost connection and retained the earlier contents.
  We copied `离线新增.csv` in Explorer and pressed Ctrl+R once.
  The same window showed Connected and all three files. We read 杭州 42.
  The PID changed and the project ID stayed the same. There was still
  one test registration plus the example. Both projects had zero actions,
  runs, commands, terminals, kernel sessions and cells. We stopped the
  idle test service after closing the window.

SHA-256 of the unsigned local files

- `Rho-0.5.55-win32-x64.exe`\
  `ba8bb76de1ba93d8ab36dd200a504200a4c2374622e71eb0535d02dbe78102d3`
- `Rho-0.5.55-win32-x64.zip`\
  `d26d0762a13f6cd9146b57515f6b57336f1a364b27906101fb929eca8d9b324e`

### Overlapping slow file opens on Windows

On December 28 we retested the installed Desktop 0.5.55 on the same
Windows 11 x64 workstation (build 26200.9550, 150% scaling). With a
fresh system-drive profile the verification message lasted 6.44 seconds.
On the data drive it lasted only 1.56 seconds, although the earlier run
there took 6.73. We did not reset OS caches or change security settings.

A separate trace of all 4,291 files on the system drive finished reading
the installed tree in 0.67 seconds. The staged copy took 5.83 seconds.
Individual opens of the new Node executable and two JavaScript files each
took over 0.6 seconds including queue time. This measurement does not
identify the cause of the Windows delays. Increasing the pool from 32
to 64 threads saved only about 0.2 seconds in one trial.

The first Windows launch now runs copying and verification in the same
packaged utility process. Up to 16 workers copy files of 16 KiB or more,
largest first, and open them for reading while eight workers copy smaller
files. After 8,192 queued paths the producer waits for both groups to
drain. The early handles are closed. Both trees are then walked again
and hashed in full in packaging order. The verifier waits for the oldest
entry at 192 pending entries in the fresh copy and 96 in the original.
The desktop publishes the directory only after a clean verifier exit and
two matching digests. Subsequent launches keep the previous limits.

We isolated preparation using the identical 0.5.51 service on both sides
and a 32-thread pool in a Node harness. Each run used a new destination
and processed 10,068 entries across both trees. The order was old, new,
new, old on each drive. Times below include copying and full verification.

| Profile drive | Old (s) | New (s) |
| --- | ---: | ---: |
| System | 6.65, 6.88 | 4.78, 4.63 |
| Data | 2.55, 2.37 | 2.24, 2.39 |

On the system drive, verification alone took 4.02 and 4.16 seconds
before the change and 2.41 and 2.21 seconds afterwards. On the data
drive all four verification times were within 0.02 seconds of 1.08.

We merged upstream `06c3f640` with the desktop change `00a21d92`.
The test checkout `de4b8887` differs from `02fd8586` only in version
selection. It uses Plugins `bd0984c` and Core `19b7ed7`. The first build
flagged generated files after a Windows line-ending change. Refreshing
the temporary index yielded no content differences.
The local npm cache lacked metadata for `ignore@7.0.18`. We refreshed
it, verified integrity against the lock and packed without an override.

The previous [startup CI run](https://github.com/YuLab-SMU/Rho/actions/runs/52315493849)
was cancelled. On [the merged upstream revision](https://github.com/YuLab-SMU/Rho/actions/runs/52321423422)
the Windows, Linux and documentation jobs passed. In the local test
checkout all 55 desktop, launcher, storage, locale and example checks
passed with the selected Core. The first run omitted the Core path and
had one failure and one skip. The 23 desktop checks include changed
content after a cold open and a mid-copy error with other copies in
flight. The local sandbox prevented loopback and junction checks. Both
ran successfully under normal Windows user permissions.

Closing the unpacked client while copying or verifying left no service
state or staging directory. We also changed one byte of a staged
documentation file without changing its size. Desktop showed the
preparation error and exited without publishing a directory or starting
a service. The original file stayed intact. We inspected the English
copy and Chinese verification screens.

The unsigned 0.5.56 EXE upgraded the previous test install as an
ordinary user. Its application archive matched the build. The Versions
menu showed Desktop 0.5.56 and Rho 0.5.52 for both bundled and connected.
The service contained 4,522 files. The same four Electron tests passed
on both the extracted and installed app.

We launched the Start menu shortcut with separate empty profiles on the
same account. The test PATH excluded the global CLI and PowerShell.
Windows UI Automation timed the verification message until connecting,
and launch until the first selectable example project. We checked
Connected in Settings & tools and confirmed HTTP 200 independently.
The table gives seconds in run order, with C for the system drive and
D for the data drive. The program was installed on C throughout.

| Desktop | Profile | Verifying | To list |
| --- | --- | ---: | ---: |
| 0.5.55 | D | 1.56 | 11.25 |
| 0.5.55 | C | 6.44 | 13.99 |
| 0.5.56 | D | 5.75 | 14.43 |
| 0.5.56 | C | 3.46 | 11.14 |
| 0.5.56 | C | 3.34 | 11.19 |
| 0.5.56 | D | 1.61 | 10.77 |

The third row was the first launch after the upgrade. The corresponding
[earlier installation](#windows-launch-from-the-updated-service) took
16.52 seconds, with 6.73 seconds showing verification. The old D run
in this table used an installation that had already launched. Fresh
profiles do not reset Windows caches. A standalone copy experiment
could not reproduce the long first D wait consistently. Opening both
sources and destinations early increased preparation time on D from
2.24 to 2.69 seconds, so we kept early opens limited to staged files.

Reopening the first C profile took 3.31 seconds with the same service
PID. We stopped the dedicated services after checking the executable,
lock, state, sole example project and empty activity lists. We merged
the later Skills change `4d2a59d4` after the build. The desktop sources
were identical. The installer uses the earlier plugin selection.

SHA-256 of the unsigned local files

- `Rho-0.5.56-win32-x64.exe`\
  `62ac3b2e151ce35ebfa9aa3ec9e3caac3e3f38f89d4a64fef31c09d798285992`
- `Rho-0.5.56-win32-x64.zip`\
  `8aa4a47aa2a7dc7448726e538c041173d8ef2c03fb0090d142381a0aed47cc26`

### Preparing the Windows runtime and connecting to the service

On December 28–29 we traced Desktop 0.5.56 on the same Windows 11 x64
workstation. With a fresh profile on C, the runtime was published at
6.01 seconds. Electron showed Connecting at 6.84, the service wrote
its connection file at 9.68 and the example was selectable at 10.77.
The on-screen verification interval includes some launcher time.
We therefore recorded both screen transitions and publication.

In a separate instrumented copy the server import took 1.33 seconds.
We retained the local volume check, example migration and service
lock. The launcher saw the ready line about 0.13 seconds after the
service announcement. Opening every small file early or adding more
copy workers did not improve total preparation.

- Desktop on Windows starts preparing the runtime while the progress page
  loads. Both must succeed before publication. A late page receives
  the most recent progress. A window failure cancels preparation.
- The Windows packager excludes TypeScript declarations from the
  private runtime before computing its digest. The npm archive and
  offline installation still contain the declarations.
  All 3,605 retained Rho files matched the offline installation byte
  for byte. All 914 omitted files were declarations. With Node, Core
  and their licenses the service contains 3,610 files, down from
  4,522 in 0.5.56.
- Browser capture loads Playwright on demand. The local MCP route
  loads configuration parsers after authentication. Link extraction
  no longer imports the Markdown parser. Graph reads and synthesis
  load note parsing when needed. The server import trace went from
  676 resolved modules to 385. A quiet Windows launch with a fresh
  log checks for readiness every 50 ms for the first five seconds,
  then every 250 ms. The startup timeout and service checks are unchanged.

The [previous CI run](https://github.com/YuLab-SMU/Rho/actions/runs/52327295454)
passed Windows, Linux and documentation. Local build `66b7eae3` differs
from `2eb10cee` only in versions. It selects Desktop 0.5.57 with Rho
0.5.53, Plugins `146dd6f` and Core `19b7ed7`.

The first test run lacked the WebUI. Two launcher checks saw HTTP 503
and a Chrome test timed out. One failed fixture had removed its own lock.
We identified and stopped that empty test process and changed the test
to retain the matching PID before asserting readiness. After building
the WebUI, 75 checks passed. All 102 checks on the final selection
passed, including storage recovery, the launcher, capture, MCP, notes
and graph synthesis. We inspected the Chrome conflict and recovery
screens. Closing the extracted client while copying or verifying left
no staging directory or service. Changing one byte of a staged file
produced a preparation error and prevented publication and startup.

Both archives passed verification. The unsigned EXE upgraded the per-user
installation on C. Its application archive and service digest matched
the build. We used the
Start menu shortcut and empty profiles. The test PATH excluded both the
global CLI and PowerShell. Windows UI Automation timed three intervals
in seconds, from launch until Verifying, then until Connecting, then
until the example project was selectable. The first includes opening
the window and the last includes loading the page. The rows show
Desktop versions 0.5.56 and 0.5.57 in run order, with profiles on the
system drive C or the data drive D.

| Run | Prep | Verify | Connect | Total |
| --- | ---: | ---: | ---: | ---: |
| 56 D | 3.20 | 1.63 | 5.48 | 10.31 |
| 56 C | 3.76 | 3.40 | 4.02 | 11.18 |
| 57 D | 2.91 | 4.89 | 4.34 | 12.13 |
| 57 C | 3.10 | 3.09 | 3.27 | 9.46 |
| 57 C | 3.17 | 3.27 | 3.26 | 9.70 |
| 57 D | 3.21 | 1.37 | 4.56 | 9.14 |

On C, preparation and connection together fell from 7.78 seconds to
6.40 on average, a drop of about 18%. Total time fell from 11.18 to 9.58 seconds.
The verified runtime appeared at 6.19 seconds on 0.5.56 and at 5.20
and 5.05 on 0.5.57. The connection file appeared at 9.88 seconds and
then at 8.27 and 8.49. The project list still took about 1.2 seconds
after that file appeared. Two earlier 0.5.56 launches overlapped the
build and took 13.05 seconds on D and 11.80 on C. We excluded both
from the comparison.

The first D run on 0.5.57 was the first launch after the upgrade.
The [previous upgrade](#overlapping-slow-file-opens-on-windows)
took 14.43 seconds on its first launch. Verification still varied by
several seconds between D runs. Fresh profiles do not reset Windows
caches. These measurements cover one machine.

Settings & tools showed Connected and the service returned HTTP 200.
Reopening the first C profile on 0.5.57 took 2.97 seconds and kept
the same service PID. We checked the lock, executable, project and
idle state before stopping each dedicated service.

All four Electron tests passed on the extracted app. On the first
installed run, three passed. The independent 0.5.38 CLI in the reuse
test could not find PowerShell by name and rejected the local volume
before launching Desktop. We added the Windows PowerShell directory
to the test process PATH for the rerun. The installed service uses
the absolute path and needed no such change in the timed runs.
All four tests then passed. Desktop reused 0.5.38 with the same PID
and found its project again after explicitly switching to 0.5.53.

SHA-256 of the unsigned local files

- `Rho-0.5.57-win32-x64.exe`\
  `9ac59be873cfe57a9f099f7f44d2ec1a6c37f797f0539fd7b7ef48ffcd543111`
- `Rho-0.5.57-win32-x64.zip`\
  `469b109e851a6c1020078192accfed657a71a11f9ff55e6fcdf810ebdcfdfbc0`

### Reducing Windows first copy and verification time

On December 29, we separated the progress messages from the appearance
of the verified service directory on Windows 11 x64. In the
[previous two C runs](#preparing-the-windows-runtime-and-connecting-to-the-service),
Connecting appeared at 6.18 and 6.44 seconds. The verified copy was
already in place at 5.20 and 5.05. The screen interval includes the
time to open the window and part of the launcher delay.

With the installed 0.5.57 service and fresh C destinations, the first
isolated measurement took 2.29 seconds to copy and 2.16 seconds to
verify both trees. A separate hash worker took 4.41 seconds overall
against 4.38 in the same trial. Reading and writing small files in
JavaScript reduced the verification wait but raised total time from
4.23 to 4.91 seconds. We kept the existing copy and verification code.

A build experiment omitted 868 scripts. Inspection found that the MCP
consumer resolves a client through `createRequire` at runtime. We
kept the protocol SDKs and their validation libraries in full. The
narrower selection omitted 513 scripts from a copy of 0.5.57.
Preparation took 3.39 and 3.45 seconds. The unfiltered run between
them took 4.09 seconds.

- The Windows desktop packager traces imports from every service
  script outside the reviewed packages and the compiled WebUI.
  It follows both Node loaders and literal dynamic imports. Only
  JavaScript in five reviewed package versions can be omitted.
  An unknown version or a package with no traced entry keeps its
  scripts. The existing declaration filter is unchanged.
- esbuild runs at build time. The retained files are byte copies
  from the offline install. The npm archive, WebUI, licenses and
  Core are unchanged by this step. Both service trees are still
  hashed in full before the verified copy can be used.
- The [preceding CI run](https://github.com/YuLab-SMU/Rho/actions/runs/52338092348)
  reported failure overall. Windows, Linux and documentation passed.
  Both macOS jobs were cancelled. We built from `519f5021` with
  the packaging change `4148af63`. Local selection `11790eb1` changes
  only the versions to Desktop 0.5.58 and Rho 0.5.54, with Plugins
  `5b85ea8` and Core `19b7ed7`.

The 76 focused checks passed, including the real stdio MCP and R
test. After narrowing the filter we reran all 25 desktop checks,
including imports through both loaders, untraced packages and version
changes. A separate probe initially imported an internal ACP file
out of order and hit a circular import on 0.5.57. We corrected the
probe to use the exported conversation entry.

The first offline install used npm 10.9.8 inherited from packing
and failed while writing the lockfile. In a fresh directory npm
11.12.1 installed the same local archives. The embedded Node remained
22.22.3. The offline Rho installation had 4,537 files. We compared the
3,101 retained files with it byte for byte. The 923 declarations were
already excluded by the existing rule. The new rule omitted 380 Hono,
79 YAML, 26 diff, 18 entities and 10 csv-parse scripts. The complete
service has 3,106 files compared with 3,610 on 0.5.57.

Closing the packaged app during copy and during verification left no
staging directory or service. We inspected both progress screens.
Flipping one byte of the staged documentation produced the preparation
error. No copy was published and the original file was intact.

The unsigned installer upgraded 0.5.57 for the same user. Its installed
manifest, Node executable and app archive matched the build. The EXE
and ZIP passed content verification. A probe on each installed
version used its own Node, rejected module resolution outside the
service and checked YAML, Skills diffs, two CSV entry points, XML and
both Hono MIME helpers. The conversation and MCP probe imports, real
stdio handshake and filtered tool listing passed.

All four Electron checks passed on both the extracted installer
payload and the installed app. Both reused CLI 0.5.38 and found the
project again after an explicit switch to 0.5.54. We kept PowerShell
on the test PATH for the older CLI.

We launched the Start menu shortcut with a fresh profile for each row.
The executable stayed on C. The test PATH excluded PowerShell and the
global CLI. Times are cumulative seconds from launch. Check and Connect
are the first observed progress labels. Ready marks the appearance of
the verified runtime directory. List marks the first selectable
example project. Rows show Desktop 0.5.57 and 0.5.58 in order, with
C for the system drive and D for the data drive.

| Run | Check | Ready | Connect | List |
| --- | ---: | ---: | ---: | ---: |
| 57 D | 2.85 | 3.76 | 4.35 | 8.69 |
| 57 C | 3.23 | 5.19 | 6.14 | 9.46 |
| 57 C | 3.24 | 5.18 | 6.14 | 9.51 |
| 58 D | 3.05 | 6.88 | 7.37 | 12.14 |
| 58 C | 3.02 | 4.62 | 7.98 | 11.30 |
| 58 C | 2.91 | 4.56 | 5.54 | 8.79 |
| 58 D | 2.49 | 3.31 | 3.83 | 8.42 |
| 58 C | 2.85 | 4.47 | 5.53 | 8.67 |
| 58 C | 3.02 | 4.61 | 5.53 | 8.71 |
| 58 C | 2.91 | 4.50 | 5.37 | 8.64 |

Across the two old and five new C profiles, mean time to the verified
directory fell from 5.19 to 4.55 seconds, a 12% reduction. Median time
to Connecting fell from 6.14 to 5.53 seconds and median time to the
list fell from 9.48 to 8.71. Means for these two UI observations were
6.14 and 9.48 seconds before the upgrade and 5.99 and 9.22 after it.

The first new C profile took 11.30 seconds. After publication it waited
3.36 seconds for Connecting. The service state directory appeared at
8.05 seconds. We added three C runs after observing this delay and
kept the slow run in the results. The gap ranged from 0.87 to 1.06
seconds in the other four runs. We could not establish the cause.
The first D run after the upgrade took 12.14 seconds, essentially
unchanged from 12.13 after the previous upgrade. Fresh profiles do
not reset Windows caches. These timings cover a single machine.

Settings & tools showed Connected and each service returned HTTP 200.
Reopening the first new C profile took 2.85 seconds with the same PID.
We checked each dedicated service's lock, executable, example project
and idle state before stopping it.

SHA-256 of the unsigned local files

- `Rho-0.5.58-win32-x64.exe`\
  `95b236c88990bd8b8f093610f2bc9c023147c6c7850c2854055f624b8bbb42f0`
- `Rho-0.5.58-win32-x64.zip`\
  `7e822928fd52bffde340206fcddbbf29841d0d390e52cc6de1e1d42478360588`

### Starting Node after Windows verification

On December 29 we investigated the [earlier 3.36-second wait](#reducing-windows-first-copy-and-verification-time)
from the appearance of the verified service directory to the first
Connecting label. This interval precedes most of the service's work.
On Desktop 0.5.58 the first new C profile in this round took 944 ms
between these observations. Windows recorded the launcher's process
start 802 ms after publication. The service state appeared after 959 ms.
A separate trace measured 837 ms inside the call that creates the
launcher process. We did not reproduce the full 3.36 seconds on demand.

An independent version check shortened that call. Waiting for the
check before hashing the service delayed publication. We tested overlapping
the check with both tree digests. With the same 0.5.58 files, the call
returned in 20 and 19 ms and the verified connection took 2.90 and
2.96 seconds after publication. The intervening control took 790 ms
and 3.47 seconds. These probes exclude the Electron UI.

- On the first Windows copy only, the utility process copies Node when
  it encounters `bin/node.exe`. It makes a temporary hard link in a
  separate directory next to the new service tree. Neither name links
  to the installed executable or any earlier runtime.
- A worker checks the executable against the packager's SHA-256 pin.
  It then runs `node --version` in that directory. The child gets only
  `SystemRoot`. It has a ten-second timeout. A bad hash, wrong version
  or failed check blocks publication. Where hard links are unavailable
  the normal copy and full verification still apply.
- No service script runs until both complete trees match the composition.
  Closing the window cancels preparation and drains the worker before
  cleanup. An early packaged test hit a sharing violation removing the
  temporary name. Cleanup now waits for the readers and the worker and
  retries transient sharing failures.

We built from `029b9d4b` plus `7ac78eea`. The local version selection
`d75a2291` changes only version fields to Desktop 0.5.59 and Rho 0.5.55.
The build used Plugins `13149d2`, Core `19b7ed7` and Node 22.22.3. The
[previous Windows change](https://github.com/YuLab-SMU/Rho/actions/runs/52350096078)
passed Windows, Linux and documentation. Its Mac test was cancelled and
the workflow reported failure. [Upstream CI](https://github.com/YuLab-SMU/Rho/actions/runs/52359403487)
passed on the new base. Its Windows installer job was skipped.

The sandbox denied hard links and directory junctions. All 29 desktop
checks passed on NTFS outside it, including a simulated volume without
hard links. The first launcher run overlapped the Plugins rebuild
and could not import `external-session.js`. After packing the plugins, all
33 desktop and background launcher checks passed on the same selection.

On the unpacked app we inspected the English copy and Chinese verification
screens. The new executable had two names while the installation's file
had one. Closing during either phase discarded staging without starting
the service. Changing one byte of the new documentation produced the
preparation error and left the installed file intact. No service started.
The packaged service passed YAML, CSV, XML, Skills, Hono, ACP imports,
a real MCP stdio handshake and tool filtering.

The EXE and ZIP passed content verification. The unsigned per-user
installer took 65 seconds to upgrade 0.5.58. The installed manifest,
application archive and Node executable matched the build. The private
service contains 3,123 files, up from 3,106 with the older sources.
All four Electron tests passed on both the extracted and installed app,
including reuse of CLI 0.5.38 and recovery of the project after switching
explicitly to 0.5.55.

We used the Start menu shortcut and fresh Windows 11 x64 profiles on C
and D, with the app on C. The timing PATH excluded PowerShell and the
global CLI. Each run identifies the Desktop version (58 or 59), the
profile drive and the run number on that drive.

**Seconds from launch.** Verified marks the appearance of the verified
runtime directory. File marks the service's connection file and List
the first selectable example project.

| Run | Verified | File | List |
| --- | ---: | ---: | ---: |
| 58C1 | 4.97 | 8.03 | 9.19 |
| 58C2 | 4.62 | 7.61 | 8.78 |
| 58D1 | 3.64 | 7.47 | 9.03 |
| 58C3 | 4.45 | 7.42 | 8.51 |
| 59D1 | 7.76 | 11.23 | 13.06 |
| 59C1 | 4.84 | 7.39 | 8.60 |
| 59C2 | 4.86 | 7.40 | 8.59 |
| 59D2 | 4.26 | 7.53 | 9.10 |
| 59C3 | 4.96 | 7.54 | 8.77 |
| 59C4 | 4.89 | 7.38 | 8.52 |
| 59C5 | 4.84 | 7.36 | 8.53 |

**Milliseconds after verification.** Launcher is the Windows process
start time for the retained Node launcher. Connecting is the first
observation of the on-screen label. File is the same connection file
as above. File sampling paused for 15 ms and UI polling waited at least
46 ms between reads. Values near zero indicate no resolvable delay.

| Run | Launcher | Connecting | File |
| --- | ---: | ---: | ---: |
| 58C1 | 802 | 944 | 3054 |
| 58C2 | 777 | 926 | 2991 |
| 58D1 | 391 | 568 | 3833 |
| 58C3 | 751 | 892 | 2973 |
| 59D1 | 9 | 174 | 3467 |
| 59C1 | 13 | 153 | 2555 |
| 59C2 | 7 | 277 | 2542 |
| 59D2 | 4 | 131 | 3270 |
| 59C3 | 12 | 213 | 2576 |
| 59C4 | 13 | 138 | 2491 |
| 59C5 | 14 | 140 | 2516 |

Across the three old and five new C profiles, the median wait after
verification fell from 926 to 153 ms for Connecting and from 2.99 to
2.54 seconds for the connection file. The median time from launch to
the verified directory increased from 4.62 to 4.86 seconds. The project
list median fell from 8.78 to 8.59 seconds and the mean fell from
8.83 to 8.60 seconds. The full startup improvement was
smaller than the change in launcher time.

The first D launch after upgrading took 13.06 seconds, up from 12.14
in the previous upgrade. The longer wait was before publication. The
next fresh D profile took 9.10 seconds compared with 9.03 on 0.5.58.
We cannot attribute the first D difference to one cause. These small
samples use one machine without clearing Windows caches. New upstream
sources also changed the service between installations.

Settings & tools showed Connected. Reopening the first C profile on
0.5.59 took 3.04 seconds with the same PID. Each test service answered
HTTP 200. We checked the lock, executable, example and idle state
before stopping each dedicated service.

SHA-256 of the unsigned local files

- `Rho-0.5.59-win32-x64.exe`\
  `f87f0f767935f98995eb786501bbdfe5a2a7e1cd3cdaa50bf661fb6d1a771486`
- `Rho-0.5.59-win32-x64.zip`\
  `d2cd0d1a47769d2e3243aad6842d96c788b15ca7fdfbd06a1a32dc824f63bd39`

### First launch after a Windows upgrade

On December 29 we traced the [previous 13.06-second launch](#starting-node-after-windows-verification)
on Windows 11 x64. The application was installed on C. The profile and
its private service directory were on D. In a controlled reproduction,
most of the extra wait came from opening the **installed files** on C
for the first time.

Extracting the 0.5.59 service with 7-Zip did not reproduce the delay.
Writing a fresh source tree on C with Node and copying it to D did.
During verification the D reader finished in about 0.49 seconds and
the C reader took 4.29 seconds. With that same C source and another
empty destination the entire verification took 0.83 seconds. These
timings do not identify which Windows component delayed the opens.

The Windows utility process now opens up to 16 large installed files
for reading while the copies run. The installed Node executable is
included even though its private copy has a separate version check.
Up to eight small files in the new copy can have an early read-only
open in flight. When those slots are busy, copying continues without
the optional open. Opening every small file delayed copying. Doubling
the slots did not consistently help.

All early handles close before both complete trees are opened again
and hashed in packaging order. A failure stops new work and drains
pending reads and writes before cleanup. Reopening a retained runtime
is unchanged. We kept all service files. An experimental filter would
have omitted JSON parser modules loaded at runtime.

**Preparation without Electron, in seconds.** We used identical 0.5.59
files and a new destination each time in the order old, new, new, old.
Each D run used a separately written C source. The C runs used the
existing installation. The total includes the Node version check and
both complete digests.

| Profile | Old | New |
| --- | --- | --- |
| D | 5.68, 5.88 | 3.79, 3.68 |
| C | 4.17, 4.17 | 3.95, 3.94 |

The [previous CI run](https://github.com/YuLab-SMU/Rho/actions/runs/52367425733)
passed Windows, Linux and documentation. The installer job was skipped.
We built from `beb390e8` with `ef238bd4`. Local selection `a3e5e5d4`
changes only version fields to Desktop 0.5.60 and Rho 0.5.56. The
selection keeps Plugins `13149d2`, Core `19b7ed7` and Node 22.22.3.

All 31 desktop checks passed, including changes to the source and
copy after the early reads. Delayed reads occupied at most eight
small-file slots. A simulated failure waited for the remaining handles
to close. The same tests and the background launcher checks passed
on the local selection (35 total).

On the unpacked app we inspected the English copy and Chinese verification
screens. Closing either screen released the temporary Node name and the
staging directory before any service started. Changing one byte in the
staged documentation produced the expected error. The installation
was untouched and no private runtime or service state remained.
The service passed YAML, CSV, XML, Skills, Hono, ACP imports, a local
MCP stdio handshake and tool filtering.

The EXE and ZIP passed content verification. The unsigned per-user
installer upgraded 0.5.59 in 64 seconds. The installed composition,
app archive and Node executable matched the build. The service still
contains 3,123 files. Both the extracted and installed app passed
all four Electron checks, including reuse of CLI 0.5.38 and project
recovery after an explicit switch to Rho 0.5.56. The installed service
also passed the parsing, import and MCP checks above.

**Seconds from the Start menu shortcut.** As before, the app was on C,
with fresh profiles on C and D. Verified marks the appearance of the
verified runtime directory, File the new connection file, and List
the first selectable example. File polling paused for 15 ms and UI
polling for at least 46 ms. The timing PATH excluded the global CLI
and PowerShell. Runs are listed in order by Desktop version, profile
drive and run number. The first launch after installing 0.5.60 was
60D1.

| Run | Verified | File | List |
| --- | ---: | ---: | ---: |
| 59C1 | 5.05 | 7.59 | 8.81 |
| 59C2 | 5.18 | 7.94 | 9.10 |
| 59D1 | 4.68 | 8.28 | 9.87 |
| 59C3 | 5.12 | 7.86 | 9.08 |
| 60D1 | 6.02 | 9.21 | 10.67 |
| 60C1 | 4.79 | 7.31 | 8.47 |
| 60C2 | 4.37 | 6.82 | 7.96 |
| 60D2 | 4.57 | 7.97 | 9.48 |
| 60C3 | 5.18 | 7.68 | 8.82 |
| 60C4 | 4.73 | 7.28 | 8.46 |
| 60C5 | 4.80 | 7.32 | 8.55 |

The two first launches immediately after upgrades were **13.06 seconds
on 0.5.59** in the [previous round](#starting-node-after-windows-verification)
and **10.67 seconds on 0.5.60** here. Both used a new D profile. The
verified directory appeared at 7.76 and 6.02 seconds respectively.
A second empty D profile took 9.10 seconds last round and 9.48 this
round. The 0.5.59 run labelled 59D1 above was on an already used
installation.

Across three old and five new C profiles in this round, median
preparation fell from 5.12 to 4.79 seconds and the median time to
the list from 9.08 to 8.47 seconds. Compared with the previous
0.5.59 medians of 4.86 and 8.59 seconds, the differences are small.
The new C preparation times ranged from 4.37 to 5.18 seconds.
These are observations on one machine without clearing OS caches.
Each version has only one first launch after upgrading.

Settings & tools showed Connected. Reopening 60C1 with the same
service PID took 2.83 seconds. We also reopened the 59D1 profile
on 0.5.60 after stopping its dedicated service. The new runtime
appeared at 4.08 seconds, the connection file changed at 5.80 and
the existing project was selectable at 7.41. Both runtime digests
still matched. Every test service returned HTTP 200. We checked
its identity and idle state before stopping it.

SHA-256 of the unsigned local files

- `Rho-0.5.60-win32-x64.exe`\
  `24e8f8e35f5e71cb16a11d4ed91428059b24c9459cf89990ec5f750e566eeeef`
- `Rho-0.5.60-win32-x64.zip`\
  `e0766c69705c6cc3c633c959260783ea6683d869727c750fbc69050bc40294e1`

### Parallel verification on Windows

On December 29 we repeated the [previous upgrade](#first-launch-after-a-windows-upgrade)
on Windows 11 x64. Desktop 0.5.60 had taken 4.79 seconds to prepare
the service on C and 10.67 seconds to reach the project list on the
first D launch. Its readers could overlap opens, but synchronous reads
and SHA-256 updates shared one thread.

In `7306742c` the installed tree gets its own worker on first copy.
Both readers hash all files in packaging order after copying. Rho
waits for both digests to match the expected identity and for the
pinned Node check before publishing the runtime. It opens the installed
Node executable during enumeration and extends read-ahead to installed
files of at least 8 KiB. Reopening a retained runtime is unchanged.

The Windows build also combines JavaScript modules behind four entries
in pinned versions of `diff`, `yaml` and `zod-to-json-schema`. A separate
reference to an internal file in the traced graph prevents that bundle.
The desktop retains entry paths, external imports, package metadata
and notices. This brought the service from 3,123 files to 2,958.
The npm distribution is unchanged by this packaging step.

**Preparation outside Electron, in seconds.** Both layouts used the
0.5.60 service as input. We ran old, new, new, old with empty destinations,
including the Node check and both digests. Each D run started from
a freshly written C source. C runs used existing sources.

| Profile | Old | New |
| --- | --- | --- |
| C | 4.22, 3.97 | 3.71, 3.51 |
| D | 3.74, 3.59 | 3.52, 3.39 |

On D, verification after copying fell from 1.71 and 1.76 seconds to
1.17 and 1.09. Copying took longer, reducing the overall savings.
Increasing the worker count and starting verification before read-ahead
finished gave inconsistent results.

The [previous CI run](https://github.com/YuLab-SMU/Rho/actions/runs/52378429474)
passed Windows, Linux and documentation. The installer job was skipped.
We built both local candidates from `9ad52665` plus the changes here,
with Core `19b7ed71`, Plugins `13149d22`, Node 22.22.3 and Electron 45.8.2.
The first local selection `52852674` paired Desktop 0.5.61 with Rho
0.5.57. All 37 desktop and launcher checks passed. We discarded
a build after a test locked Rho.exe during packaging and reran the
build and tests in a clean directory.

#### Preparing the Windows example while the window loads

On 0.5.61 the freshly installed D profile spent 3.61 seconds between
verification and the connection file. Copying the example files took
about 0.03 seconds. The service then created the database, migrated
the example records and made a backup before it could show the list.

In a separate D profile experiment, waiting until the first project
request to initialize the example shortened the time to the list API
from 2.93–2.97 seconds to 1.50–1.52, but reading the conversations
then took 1.67–1.73 seconds instead of 0.06. We rejected that trade.

In `fd6d73fb` a new Windows example still has to pass the volume
and format checks and obtain its exclusive project lease before
registration. The import starts immediately. The service can finish
connecting and load the window in parallel. Access to the example
waits on that same import, including its original failure. Failed
startup and normal shutdown wait for acquisition before closing
stores. This applies to Windows services that seed the example,
including the CLI. Existing projects keep their normal open path.

We rebuilt Desktop 0.5.62 and Rho 0.5.58 from the isolated version
selection `06118df8`, retaining the component pins above. All 49
desktop, launcher, example and production storage tests passed.
With the packaged service we held the example import open and listed
the project. A conversation request waited for the import and returned
all three completed conversations. In a separate run, immediate shutdown
also waited. Both runs created one store, completed migration and left
no stale project lock or unclean marker.

Both rebuilt EXEs and ZIPs passed content checks. The unsigned
installers took 62 and 64 seconds to upgrade the per-user app. The
installed composition, app archive and Node matched each build.
Each extracted and installed version passed all four Electron checks,
including reuse of CLI 0.5.38 and project recovery after an explicit
service switch. We also checked YAML, Skills diffs, CSV, XML, Hono,
ACP imports and an MCP stdio handshake with tool filtering. Closing
the unpacked app during copying or verification removed staging in
both builds. A one-byte change blocked startup without touching the
installation.

#### Windows installation timings

**Seconds from the Start menu shortcut.** The app was installed on C.
Each row uses a fresh profile on the indicated drive. Verified means the
verified runtime directory appeared, File means the connection file was
created and List means the example project was selectable. We checked
the files every 15 ms and the UI at intervals of at least 46 ms. The
timing PATH excluded PowerShell and any global Rho. We did not reset
Windows caches. 61D1 and 62D1 were the first launches after each
upgrade. 61D3 was a separate first launch after reinstalling 0.5.61
over itself. The other D runs used an existing installation.

| Run | Verified | File | List |
| --- | ---: | ---: | ---: |
| 60C1 | 5.10 | 7.67 | 8.87 |
| 60C2 | 5.27 | 7.91 | 9.11 |
| 60D1 | 4.60 | 8.25 | 9.76 |
| 60C3 | 5.21 | 7.75 | 8.99 |
| 61D1 | 5.86 | 9.47 | 11.04 |
| 61C1 | 4.32 | 6.77 | 7.95 |
| 61C2 | 4.46 | 7.32 | 8.50 |
| 61D2 | 4.30 | 7.59 | 8.96 |
| 61C3 | 4.52 | 6.99 | 8.17 |
| 61C4 | 4.25 | 6.65 | 7.79 |
| 61C5 | 4.60 | 7.25 | 8.39 |
| 61D3 | 5.45 | 8.85 | 10.40 |
| 62D1 | 6.22 | 8.55 | 10.48 |
| 62C1 | 4.65 | 6.81 | 8.06 |
| 62C2 | 4.42 | 6.53 | 7.75 |
| 62D2 | 4.64 | 7.06 | 9.08 |
| 62C3 | 4.78 | 6.84 | 8.15 |
| 62C4 | 4.66 | 6.76 | 7.91 |
| 62C5 | 4.60 | 6.68 | 7.91 |

**C profiles.** The 0.5.60 controls in this round took 5.21 seconds
to verify and 8.99 to reach the list (medians of three). Five fresh
profiles per new version gave 4.46 and 8.17 on 0.5.61 and **4.65 and
7.91** on 0.5.62. The previous five-run 0.5.60 medians were 4.79
and 8.47. Reopening 61C1 and 62C1 with their respective service PIDs
unchanged took 2.86 and 2.93 seconds.

**First D launch after upgrading.** Compared with 0.5.60, verification
took longer on 0.5.62 (6.02 to 6.22 seconds). The wait from verification
to the connection file fell from 3.19 to **2.33 seconds**, while the
remaining time to the list rose from 1.46 to 1.93. The overall change
from **10.67 to 10.48 seconds** was small. There was one first launch
per upgrade. Even the two freshly installed 0.5.61 runs differed by
0.64 seconds. We cannot infer a reliable reduction in total D launch
time. Preparing files on the first launch is still the largest delay.

On 62D1, the migration completion marker was written at 9.44 seconds.
The last directory hint after opening the store was written at 10.13,
before the list appeared at 10.48. Across the seven new 0.5.62 profiles
the last hint preceded the first list observation by 0.35–0.85 seconds.
We opened the D example, saw its three conversations, the CSV preview
and Connected in Settings & tools.

**Existing D profiles.** With the test service stopped, reopening
60D1 on 0.5.61 took 6.22 seconds to the list. Reopening 61D1 on
0.5.62 took 2.96 seconds to verify, 4.77 to the updated connection
file and 6.45 to the list. Both old and new runtime hashes matched
in each profile. The test services returned HTTP 200. We checked
their identity and idle state before stopping them.

SHA-256 of the unsigned local files

- `Rho-0.5.61-win32-x64.exe`\
  `f98ec0f338bf6f1baab8ad4e535ea42692e4108dd0a08e59902dc39d6fbe5e1e`
- `Rho-0.5.61-win32-x64.zip`\
  `35ec38ecaafc2260ca23dd16bc80e5ff057c0aa91bd5a83782ca26a00e999d0a`
- `Rho-0.5.62-win32-x64.exe`\
  `f3cb37e1a8bc8e79526b8c3ec69d7896b700ab92c76e43c8ad99feabd6921672`
- `Rho-0.5.62-win32-x64.zip`\
  `f84abee6b7ab15186b096c12fe1b7dde219147a27a8430248816109ae3006d72`
