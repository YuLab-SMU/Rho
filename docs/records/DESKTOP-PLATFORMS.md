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

The Windows installer and GUI still need a native Windows run. The
[manual workflow](../../.github/workflows/ci.yml) passed static validation
only. No CI job ran. Windows has no signing identity or enabled remote
feed. No source, packages or manifests were published.
