# Opening Rho from Finder

On 2026-12-26, double-clicking the desktop shortcut to `~/Applications/Rho.app`
opened **Your projects** with the four existing projects and a **Connected**
indicator. The default service had been stopped. Its new process used the
installed app's Node.js and Core. No terminal or browser tab was needed.
Command-O opened the macOS folder chooser. Cancelling kept the project list
in place.

## What runs

The [desktop package](../../desktop/package.json) selects Electron 45.8.2,
electron-builder 26.18.0 and the published Rho 0.5.38 application from
[`b9f5c18e`](https://github.com/YuLab-SMU/Rho/commit/b9f5c18ec5b5caddd3a2c33e815e43c8b3187ef8).
That package includes Plugins `95f1278` and selects the arm64 Core package
from `19b7ed7`. Changes in a source checkout do not change this installed copy.

The [launcher](../../desktop/service.cjs) checks the usual Rho service using
`--status` and uses `--background` if it is stopped. An unresponsive lock
holder stays in place. The launcher checks the process, lock, loopback address
and versioned project list before opening the WebUI. **File → Open Folder…**
calls `rho open` with `--no-browser --json`, which can find a project already
served by another Rho. The renderer receives no operator token or Node.js bridge.

Closing the last workspace saves a limited set of address fields in the separate
`Rho Desktop` profile. Reopening checks that the project is still listed and
available. Quitting leaves the shared service running. To stop that service
explicitly, use [the usual service controls](../HEADLESS.md#install-and-start).
R, Python and Agent clients come from the local machine.

## Building this preview

On macOS arm64 we used the standalone Node.js 22.22.3 distribution with
its adjacent license, npm 10.9.8 and the checkout's Playwright dependency.
The first lockfile missed optional transitive packages and failed a clean
installation. Updating the lockfile and repeating the clean install worked.
From the repository root we ran the following commands.

```sh
npm ci --prefix desktop --include=optional --ignore-scripts
npm --prefix desktop run build
npm --prefix desktop test
```

The [builder](../../desktop/build.mjs) creates `desktop/dist/mac-arm64/Rho.app`.
It copies the installed Rho package, its matching Core and the build machine's
Node.js outside the Electron archive. The app has a local ad hoc signature.
Both the built and installed copies passed `codesign --verify --deep --strict`.
Node.js and Core kept their input digests. The table records the installed files.

| File | SHA-256 |
| --- | --- |
| Desktop app.asar | `2610fa4bf27bdcd921ad18b472b0cb4218ef75b8057f639f6ecd8e61dc905ab6` |
| Node.js | `5d9d3872911e2340a43b707962e68143de8a4e8d54628845c0c4f2de1fb7cd5c` |
| Core | `6d9dfe06f1ceee9124bba630cb6cf7e4e3193358aff6fe103d82937232f19774` |

## Checks and fixes

Both [desktop tests](../../desktop/test/desktop.test.mjs) passed. The packaged
run used a disposable home with a system-only initial search path and supplied
the native chooser response. The installed Finder check exercised the real
dialog separately.

- A newly chosen folder changed the address while the first window still
  showed the bike-share study. That tab had loaded its project list before
  registration. A new window fetched the updated list and showed `数据.csv`
  in `本机 测试`. The original study stayed open. Its 360-row table also
  opened in a Studio companion window.
- The first bookmark parser included the fragment marker in the project key.
  Removing it restored the selected folder after window close and app quit.
  Reopening reused the same service process.
- In a separate disposable project, a Python cell wrote a start marker,
  waited four seconds, set a variable to 42 and appended one line. We quit
  the app before the output appeared. The cell finished. After relaunch the
  next cell read that variable and printed 43 from the same Python process.
- We then explicitly stopped the test service and its sessions. The offline
  page retained both files. The desktop menu initially brought back the
  service but left the page offline because loading the same fragment did
  not renew its subscriptions. **View → Reconnect to Rho** now reloads the
  page after checking the service. Both cells were visible with the ended
  session and the result still had exactly one line.
- The main window rejected navigation to a different local port and a
  file popup. Neither the workspace nor the companion exposed Node.js
  globals to the page.

These observations cover one Apple Silicon Mac. This preview has no
Developer ID signature, notarization, installer or updater. It does not
establish other-platform support, full window layout restoration or
independent user testing. [Official distribution](../RELEASE.md#official-distribution)
remains separate.

## Testing desktop updates

Later on 2026-12-26 we tested updates on the same Mac with two isolated
application bundles. The installed Finder preview stayed in place. It has no
update feed and will need a separate first installation to join a channel.

### Keeping the service available

We started the service from a disposable copy of the first preview and moved
its app bundle. The same process that had returned HTTP 200 for both the home
page and its script now returned 503 and 404. Restoring the path fixed both.

An update-enabled app now [retains the service](../../desktop/runtime.cjs) in
`Rho Desktop/runtimes` under Application Support. It keys each copy by content,
checks the copy before using it and leaves earlier copies in place. Moving the
bundle in the same experiment now gave two 200 responses throughout. The
[updater](../../desktop/updates.cjs) also checks service status before download
and defers if a known service still uses the replaceable bundle.

The menu shows the desktop and service versions separately. Relaunching the
desktop reconnects to the existing service. Its current WebUI, Core and
sessions can therefore outlive a desktop update. The new bundled service
takes effect when the desktop next starts a service. CLI installation and
`rho upgrade` remain separate.

### From the feed to the Mac

The [build](../../desktop/build.mjs) publishes nothing. By default it produces
the local preview. Setting `RHO_DESKTOP_UPDATE_URL` to an HTTPS directory
at build time selects a generic feed and produces a ZIP and
`latest-mac.yml`. An ad hoc app cannot enable this channel. For a future
[signed distribution](../RELEASE.md#promote-without-rebuilding), the manifest
must describe the **final signed ZIP**. Make that versioned file available
and verify it before advancing the manifest. No public feed was selected.

The app polls the manifest after 15 seconds and every 30 minutes thereafter.
**Updates → Check for Updates** runs the same check. The background download
uses a full Apple Silicon ZIP. Only after macOS verifies it does **Update
Ready** offer **Restart to Update…**. Choosing **Later** leaves the update
for a normal quit. There is no idle restart. Setting `RHO_NO_UPDATE_CHECK=1`
before launch disables the desktop checks.

### Local replay

We used the clean install and preview commands above, then ran these
[isolated checks](../../desktop/test/update-mac.mjs) with Python available
and `rcodesign` 0.29.0 on PATH or selected by `RCODESIGN`. Each run uses
a temporary home, bundle ID, loopback feed and disposable signing identity.
The application uses the same native updater in both paths.

```sh
npm --prefix desktop run test:update
npm --prefix desktop run test:update -- --quit
```

The first test build omitted its isolated entry file. Selecting the file
from its directory fixed packaging. The replay used desktop versions
0.5.38 and 0.5.39 with the same published 0.5.38 service and distinct
test markers in their service directories. The 0.5.39 number belongs only
to the test. We supplied dialog responses programmatically.

- The first check rejected a corrupt ZIP. The scheduled check downloaded
  the intact archive. A native restart replaced the bundle and the new
  window connected to the same service process.
- With a correct SHA-512 and a different signer, macOS rejected the
  replacement. The scheduled check then obtained the correctly signed
  update. After **Later** and a normal quit the on-disk version changed
  without a relaunch during observation.
- In both paths a Python cell set a variable to 42 before installation,
  waited for a file and wrote one result after installation. The next
  cell printed 43 in the same interpreter. Neither the service PID nor
  the Python PID changed. The relaunched window showed the new Study
  project and the green **Connected** indicator.

These exercises used local test certificates. Developer ID distribution,
notarization, an external update host and migration between different
service versions remain untested. The app retains earlier runtime copies.
It does not yet reclaim their disk space or download incremental updates.

## Independent and paired releases

On 2026-12-26 the [local release commands](../RELEASE.md#local-rho-and-desktop-releases)
ran in a disposable checkout on Apple Silicon. The installed Finder app and
the two checked-in versions stayed at 0.5.38. All higher numbers below were
local test values. No tags, packages or updates were published.

| Batch | Rho channel | Desktop channel | Bundled Rho |
| --- | --- | --- | --- |
| Rho alone | 0.5.39 | Empty | — |
| Desktop alone | 0.5.39 | 0.5.40 | 0.5.39 |
| Failed pair | 0.5.39 | 0.5.40 | 0.5.39 |
| Retried pair | 0.5.40 | 0.5.41 | 0.5.40 |
| Desktop in a fresh store | Empty | 0.5.42 | 0.5.38 |

The first two batches shared the Rho archive with SHA-256
`28134ecf359af6c3c96a56a6965d4f468a09115f367bd0a3281396ada3325627`.
The fresh store used both published archives pinned by the desktop lockfile.
The paired attempt deliberately identified the disposable Electron distribution
as 0.0.0. The build rejected it after the npm checks. The channel file stayed
byte-for-byte unchanged. Restoring the 45.8.2 marker and retrying the same
Rho candidate advanced both pointers together.

The pair's Rho archive and the desktop's recorded input had the same SHA-256,
`5b372b539aff6ae99b7a6610e9d4ab7b0812a4e0dd5e00362082cd243cf72037`.
The ad hoc Mac ZIP had SHA-256
`a95f8800d14e5d262159d7f0ed5562ae9296b07cb160c6358def602224c44f56`.
The [composition check](../../desktop/composition.mjs) recorded the desktop
source and tools, Node, Rho, API, Core `19b7ed7`, fourteen plugin packages
including Contracts from `95f1278`, the catalog and WebUI. It checked the
individual assets and the installed Core binary. npm chose the expected Core
archive for all four target selections on loopback. Only macOS arm64 ran
natively. The workflow passed local actionlint checks. Remote CI was not run.

### Connecting across versions

The 0.5.37 and 0.5.38 services both described the project operations over API
2.0 and schema 2. The [compatibility check](../../desktop/compatibility.cjs)
compares the required inputs and outputs of `project.list` and `project.open`
at build time and on connection. The service supplies its own WebUI. Other
method revisions can change. A simulated incompatible service received no
folder registration, stop or replacement. Correcting the contract allowed
the next connection.

Three release tests and nine desktop tests passed. The expanded 0.5.41 ZIP
showed the example project, opened a table in a second window, restored a
folder with a Chinese name and reconnected after a test service stop. Its
**Versions** menu distinguished bundled 0.5.40 from connected 0.5.38.
The independent CLI process stayed in place through app quit. After we
explicitly stopped that test CLI, reopening started 0.5.40 and found the
same registered project.

For both native update tests we set `RHO_TEST_RELEASE_STORE` to the absolute
path of the paired store and used the two `test:update` commands above. The
tests built separately signed, isolated fixtures from the selected Rho bytes.
The 0.5.38 client rejected a damaged download in one run and a different
signer in the other. The next check succeeded. Restart and normal quit each
installed Desktop 0.5.41 with Rho 0.5.40. The running 0.5.38 service and
Python interpreter kept their PIDs. Each waiting cell produced one result.
This tests continued work on the existing service. Live migration of a
running interpreter to another service remains untested.
