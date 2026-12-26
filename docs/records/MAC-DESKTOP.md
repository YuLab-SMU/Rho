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
