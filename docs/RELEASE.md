# Source publication and distribution

## Source publication

[Rho-core](https://github.com/YuLab-SMU/Rho-core),
[Rho-plugins](https://github.com/YuLab-SMU/Rho-plugins) and
[Rho](https://github.com/YuLab-SMU/Rho) independently own their source and commits.
Rho selects and assembles the application. A versioned backend and local npm
assembly are implemented; [backend acceptance](records/BACKEND-ACCEPTANCE.md) records the
selected headless composition separately from the pending browser product.

Before publishing, inspect the actual remote URL, branch, selected commit,
authenticated account and write permission. Remote names do not identify the
intended owner. Keep credentials out of URLs and tracked files.

Routine Rho changes are checked, committed and published directly on organization
`main`. Use a `codex/` review branch only when a review workflow is explicitly
selected. Preserve existing commit and merge history, use an ordinary fast-forward
push and verify the remote head and tree. Do not force-push or delete `main`.
Component repositories retain their own development and publication rules.

Publish required components before an application reference to their immutable
identities. Record the source and artifact identities actually selected, explicit
local overrides and acceptance of that combination. A component check does not
prove application integration. Source publication, binary delivery, installation
and official release are separate outcomes.

## First npm delivery

The first product delivery uses an npm package and local WebUI. The backend
assembly uses `@rho-workspace/local` 0.1.0 and bundles the exact selected Core
binary, Plugins package and production dependencies. From 0.5.2 the Agent clients
are not among them: conversations drive the person's installed Claude Code or Codex,
and the adapters' optional platform binaries are left out. The packer emits immutable
source/tree, input, lock and artifact digests; installed acceptance runs outside
the source checkouts. See [assembly instructions](HEADLESS.md#budgets-verification-and-assembly)
and [accepted scope](records/BACKEND-ACCEPTANCE.md).

This delivery is an unsigned local tarball, on macOS arm64 until 0.5.2 and since then also on
Linux x64 and arm64, with external Node and Python prerequisites; R is needed only for R execution. Browser assets, npm registry namespace/channel rights,
other platforms and full product installation are not accepted by a headless run.
It had no registry publication or signing; npm publication began with 0.5.2
([below](#ci-and-npm-publication)). npm publication does not itself establish a signed
desktop distribution or require creating Rho-releases.

## DeepSeek Harness plugin

The independent **dsh-rho 0.1.5 prototype** is distributed as a prebuilt package
from an immutable Git commit, through the
[Rho Harness index](https://yulab-smu.top/Rho/market/index.json). Its
distribution record (archived in Git history) separates the
source, packed file inventory, public installation and index checks. The index
is generated from the selected commit's manifest and timestamp; it does not
follow `main` at install time. This is Rho’s own index, added explicitly in
Harness; it is not an official default source. This plugin delivery publishes no npm package and
uses Harness’s native installer for profile updates. The selected application
version is installed separately. It is separate from the future
signed application distribution below.

The **0.1.6 source candidate** is separately checked in Harness Desktop 0.2.2-rc.1.
Its [guide](DEEPSEEK-HARNESS.md#public-package-and-index) gives a fixed Git target;
the local WebUI update is recorded in Git history,
without a new npm application delivery. From **0.1.7** the adapter also publishes to npm as
`dsh-rho` via [`publish-dsh-rho.yml`](../.github/workflows/publish-dsh-rho.yml) (Trusted
Publishing from 0.1.8 onward). Version **0.1.9** (commit `751277cf`, tag `dsh-rho-v0.1.9`,
[run 46180980099](https://github.com/YuLab-SMU/Rho/actions/runs/46180980099), shasum
`80a2752c44cc047d544dfb9eff6bd8b4096af3ba`, SHA-256
`267548ca97685c72053fbd5bd28577bc0397b22cbc69d9f9460faf1c23c0fd6b`,
[provenance log entry 4165278205](https://search.sigstore.dev/?logIndex=4165278205)) widens
`engines.dsh` and `@deepseek-ai/dsh-mcp-client` to `>=0.2.1-rc.5` and `engines.node` to
`>=22.22.0 <27`; npm served it as `latest` at `19:26:05 UTC` on 2026-11-28, verified on
Harness `0.2.2-rc.5` from both the registry (`^0.1.9`) and the regenerated
`site/market/index.json` Git target.

## Local Rho and desktop releases

A source change alone leaves both installed versions in place. Rho owns the
CLI, service, WebUI and selected components. Rho Desktop adds the native
windows, menus, launcher and updater. A desktop release selects one complete
Rho archive. It never resolves `latest` or replaces the user's CLI.

| Change to deliver | Version to advance | Package to use |
| --- | --- | --- |
| CLI, server, WebUI or component selection | Rho | A new application candidate |
| Native behavior or a different bundled Rho | Desktop | An approved Rho archive |
| Both in one batch | Both | One new Rho archive shared by both |

### Choose versions

Run `npm run release:version` at the repository root to read both versions.
Choose one of these examples on a disposable checkout. The numbers here are
test values. Use a higher stable version for each selected package.

```sh
npm run release:version -- rho 0.5.40
npm run release:version -- desktop 0.5.44
npm run release:version -- both 0.5.41 0.5.45
```

The [version command](../scripts/release/versions.mjs) checks the selected
manifests and lockfiles before editing them. For `both`, Rho comes first.
It leaves the preview dependency in `desktop/package.json` unchanged.
Review and commit the selected changes locally. The following commands
use a clean commit and write under the ignored `work/` directory.

### Prepare and check a batch

For Rho or both, run the [four-platform pack command](HEADLESS.md#budgets-verification-and-assembly)
with `--platform-release --destination work/pack` added. Use a fresh destination
for each candidate. Keep the selected Core binaries and plugin checkout fixed.
Install the root test dependencies and run
`npm ci --prefix desktop --ignore-scripts --include=optional` for desktop builds.

The [target list](../desktop/platform.cjs) defaults to the build host. These
are the supported selections for a local rehearsal on Apple Silicon.

| Target | Additional inputs | Files per target |
| --- | --- | --- |
| `darwin-arm64` | [Mac prerequisites](records/MAC-DESKTOP.md#building-this-preview) and Electron | Ad hoc ZIP and `latest-mac.yml` |
| `win32-x64` | Both Windows ZIPs below | Per-user NSIS installer, blockmap, ZIP and `latest.yml` |

For Mac run `(cd desktop && node_modules/.bin/install-electron)`.
For Windows, put `node-v22.22.3-win-x64.zip` and
`electron-v45.8.2-win32-x64.zip` in `work/windows`. The
[Windows packager](../desktop/windows.mjs) checks both archives against
pinned SHA-256 values before extraction. It also checks the Node executable.
Keep the ZIPs compressed. The runtime directory is separate from the npm
archives. Use a recent npm with target OS and CPU selection.

To deliver one Rho candidate locally, followed by one desktop version on
Windows and then Mac, run these from a clean checkout. Use the version of
the Rho archive selected in the first step.

```sh
npm run release:local -- rho --pack work/pack
npm run release:local -- desktop --rho 0.5.39 \
  --targets win32-x64 --runtime work/windows
npm run release:local -- desktop --rho 0.5.39 --targets darwin-arm64
npm run release:local -- verify
```

To check the same selection as one batch, use a separate store.

```sh
npm run release:local -- both --pack work/pack --store work/paired \
  --targets darwin-arm64,win32-x64 --runtime work/windows
npm run release:local -- verify --store work/paired
```

A desktop-only batch can also use locked registry inputs. Pass `--rho VERSION`
and `--archives DIRECTORY` containing `rho-workspace-rho-VERSION.tgz` and
`rho-workspace-core-TARGET-VERSION.tgz` for each selected target. The archives
must match the desktop lockfile. To change this selection, update the
dependency and lockfile together. A paired build can use an unpublished
candidate.

### What verification covers

The [local command](../scripts/release/local.mjs) checks the frozen sources
and archives. A new Rho candidate goes through npm resolution on loopback
for four platforms. Desktop assembly installs the selected Rho and matching
Core offline. Each `desktop/<target>/` directory includes a
`desktop-composition.json` recording
the desktop source, Electron tools, Node, service files, Rho, protocol,
WebUI, Core and plugins. The builder checks the extracted app against that
record. For Windows it inspects both the installer payload and the ZIP.

The [store](../scripts/release/store.mjs) keeps one Rho pointer and one
desktop pointer per target in `work/local-releases/channels.json`. Each
batch directory is named by the SHA-256 of its `release.json`. Verify
rechecks the inventory, manifest, payload size and SHA-512, then reconstructs
the pointers from history. The old single desktop pointer is read as Mac.
The next successful batch writes the new format.

A target must advance its desktop version and cannot downgrade bundled Rho.
A second target can receive the same desktop version later from the same
commit and Rho archive. A version cannot change meaning between batches.
Only after every selected target passes does a single file rename move
the local pointers. A failed batch leaves the previous selection intact.

### CI and publication boundaries

The manual [CI workflow](../.github/workflows/ci.yml) accepts `desktop`
(`off`, `desktop` for locked inputs or `both` for the new Rho candidate)
and `desktop_targets` (`darwin-arm64`, `win32-x64` or `all`). A desktop-only
rehearsal selects the Mac build job. A paired rehearsal also builds the
Rho candidate. Both retain the local store as a workflow artifact.
A Windows selection adds a Windows runner that verifies
the store, installs the archived EXE and exercises the app. Check its result
separately. A cross build records `not-run-cross-build` until native execution
has its own evidence.

Ordinary pushes and npm tags do not start a desktop rehearsal. The
[npm workflow](#ci-and-npm-publication) is separate. Local Mac packages
are ad hoc, Windows packages are unsigned and neither enables a remote
update feed. See the [platform checks and limits](records/DESKTOP-PLATFORMS.md).

## Official distribution

This is selected design, not an implemented pipeline. Create Rho-releases only
for an explicitly selected official signed-distribution milestone, with its target
platform, installation format and acceptance flow defined. Daily source development
continues in the three source repositories.

| Owner | Responsibility |
| --- | --- |
| Rho-core | Managed execution, public capabilities and component checks |
| Rho-plugins | Functional components, native semantics, artifacts and domain checks |
| Rho | Application composition, assembly and integration acceptance |
| Rho-releases | Candidate promotion, signing/notarization, official assets and installation/update channels |

Rho-releases consumes selected sources and artifacts. Product versions identify
accepted compositions; component versions need not match.

### Freeze the candidate

Before promotion, record the product version, selected source commits and public
dependency identities; each component's source revision, artifact digest and size;
target OS/architecture; packaging configuration; build toolchain and workflow
identity; and immutable candidate inventory. Include acceptance evidence and all
material unsupported, failed and unverified scope.

Resolve source references before building. Later stages must use those fixed
identities rather than follow mutable branches or tags. Source commits, unsigned
candidates and signed distributions retain separate identities.

### Promote without rebuilding

1. Build and test without signing keys or publication credentials. Retain the
   immutable candidate, digests and acceptance evidence.
2. The authorized release stage verifies that candidate and evidence, then signs,
   notarizes and packages it with trusted release tooling. It must not rebuild the
   application or run source build scripts with signing credentials. Record the
   input candidate and final signed/package digests separately.
3. Verify the final distribution on the selected platform, then publish assets,
   checksums and provenance. Advance installation/update channels only after the
   required assets are available and verified.

Control who can change release workflows, select candidates and access credentials.
Each stage receives only its required capabilities; repository separation alone
does not establish the credential boundary. Signing can change bytes, so candidate
and distribution digests are checked separately.

A source or build change creates a new candidate and requires relevant acceptance.
A publication retry uses the retained candidate and receipts; it does not silently
rebuild or replace them. Release authorization does not add an approval to a
scientific Agent request.

### Accept delivery

The first official signed-distribution milestone proves one traceable signed
distribution on the selected platform: fixed sources, accepted candidate,
signing/notarization evidence,
final artifact verification, successful publication and installation acceptance.
Additional platforms, automatic updates and package-manager channels require their
own selected scope and checks.


## Version 0.5.1 preview

The selected scope is an unsigned npm tarball with local WebUI on macOS arm64,
including an explicitly selected, digest-checked Core. Native Agent work also
starts without Core. A wrong platform or changed bundled binary is refused rather
than replaced or downloaded. Windows/Linux folder picking, POSIX locking,
executable discovery and installation remain portability work; component support
is not application support.

Install into a new directory with Node 22.22.x and Python 3 available. Claude Code
or Codex and its configured provider are prerequisites for conversations; base R
is needed for the R episodes. Rho does not install Agent credentials or silently
replace runtimes. The accepted 0.5.1 preview and review records (archived in Git history) record the fixed artifact, checksums,
component inventory, outside-checkout checks and offline-reader acceptance. No public npm, signing or Rho-releases action
is included. Independent researcher observation remains a separate follow-up.

## Version 0.5.2 candidate

The form is still an unsigned npm tarball with a local WebUI, explicitly selected
digest-checked Cores, and an installation that downloads nothing. One tarball now serves
macOS arm64, Linux x64 and Linux arm64: it carries one Core per platform from one Core commit,
Linux's statically linked, and startup selects this machine's. The current candidate is 16,854,000 bytes. The Agent clients
are no longer in it. Conversations and the external relay drive the person's installed
Claude Code or Codex (`--claude`/`--codex`, `RHO_CLAUDE`/`RHO_CODEX`, else `PATH`). A
missing client is named, not replaced. Rho pins the ACP adapters; the client versions are
the person's. The tarball fell from 274,921,791 to 12,753,572 bytes. The packer writes
`SHA256SUMS` beside the tarball and its composition. It names the tarball after the package:
the candidates recorded here were `rho-workspace-local-0.5.2.tgz`, and since the package became
`@rho-workspace/rho` the packer writes `rho-workspace-rho-VERSION.tgz`, as below.

```sh
shasum -a 256 -c SHA256SUMS    # On Linux use sha256sum -c SHA256SUMS
npm install --prefix "$HOME/rho-0.5.2" --omit=dev --ignore-scripts \
  /absolute/rho-workspace-rho-0.5.2.tgz
"$HOME/rho-0.5.2/node_modules/.bin/rho" \
  --root "$HOME/rho-projects" --state-dir "$HOME/.rho-0.5.2" --open
```

Earlier 0.5.2 packing and platform records (archived in Git history) record leaving out the Agent clients, real
Claude and Codex conversations, open items, and installation on macOS, Debian 12 arm64, Ubuntu 25.04 x64 and
Rocky 8 x64. Linux Agent conversations and real x86_64 hardware are unverified. A Windows x64
candidate from the same Core commit is packed and installed separately. On Windows, in PowerShell:

```powershell
# Compare with SHA256SUMS
Get-FileHash rho-workspace-rho-0.5.2.tgz -Algorithm SHA256
npm.cmd install --prefix "$HOME\rho-0.5.2" --omit=dev --ignore-scripts `
  C:\absolute\rho-workspace-rho-0.5.2.tgz
& "$HOME\rho-0.5.2\node_modules\.bin\rho.cmd" `
  --root "$HOME\rho-projects" --state-dir "$HOME\.rho-0.5.2" --open
```

These 0.5.2 candidates have not had the full 0.5.1 acceptance. No registry publication, GitHub
release or signing was performed. CI now packs one tarball for all four platforms, below.

## CI and npm publication

[`ci.yml`](../.github/workflows/ci.yml) runs on each push to `main` and pull request that changes
more than documentation; the pages the package ships and the Status and ledger a test reads count.
`components.json` selects the Core and Plugins commits. CI builds the four Cores from that Core
commit (macOS arm64; static musl Linux x64 and arm64; MSVC Windows x64), reusing a Core commit it
has already built, and runs Rho's suite on macOS arm64, Linux x64 and Windows x64.
From 0.5.36, the `candidate` artifact contains the application with four exact
optional dependencies. The separate `offline` artifact retains all four binaries.
Version bumps and changes to the release workflow or packaging checks on `main`
trigger six installations across four platforms, including Node 22, 24 and 26 on Linux x64.
Each platform runs `scripts/ci/ci-install-check.mjs` with an empty npm cache.
The application comes from the local candidate. The cache may contain metadata
for several platforms, but the only registry archive must be the matching Core.
The check verifies that package and starts the launcher with the shipped project.
It then runs recovery and ordinary-project acceptance. The composition names the
run that packed it. What the first runs found is in the
[CI episode](records/CI-EPISODE.md).

The package is `@rho-workspace/rho`; the source checkout stays private and the staged package is
public. A `v*` tag naming the version in `package.json` runs
[`release.yml`](../.github/workflows/release.yml). It takes the candidate of the successful CI run on
`main` for the tagged commit and builds nothing; only when no such run kept its candidate (a
documentation-only commit, or past GitHub's artifact retention) does it run CI first.
[`release-check.mjs`](../scripts/ci/release-check.mjs) verifies the digest, that run and commit, the four
installation reports, the name and the tag's version. It checks the packaged manifest against the
sidecar and downloads every public Core archive again to verify its integrity and binary digest.
Missing or different bytes stop publication. Both publication jobs use GitHub OIDC
and run `npm publish --provenance` on the checked archives with scripts disabled.
Build and test jobs receive no publication credential. The
[Harness adapter](DEEPSEEK-HARNESS.md#plugin-settings-and-updates) also uses npm Trusted
Publishing. A prerelease goes to the `next` dist-tag.
Stable versions go to `latest`, as does the first version of a new package.
The GitHub environment `npm` records each publication as a deployment. It has no required
reviewer. A manual run on `main` with the default `core=off` rehearses the application release.
Before tagging, check that `npm trust list @rho-workspace/rho` names `YuLab-SMU/Rho`,
`release.yml` and the `npm` environment with permission to publish. The application and
each [Core package](#core-packages-by-platform) have independent bindings.
Earlier releases used a repository token. `@rho-workspace/rho@0.5.2` and `0.5.3` were published on
2026-11-02, and `0.5.4` on 2026-11-05, with provenance ([CI episode](records/CI-EPISODE.md#publication)).
Since July 2026 npm scans a version before serving it, so a release is installable only when the
registry serves it: 0.5.4 appeared 55 minutes after `npm publish` returned.

The 0.5.5 external-conversation delivery (recorded in Git history)
passed the same CI and offline installation checks, then published the retained
candidate with provenance on 2026-11-06. The registry served it about 17 minutes
later; the downloaded bytes matched the tested candidate and were installed
through npm. Its record retains the source identities, checks and dependency
audit findings.

Version 0.5.7 selects the same Core, `8bed8ef`, as 0.5.6: Core's `main` is two commits ahead, with
checkout attributes for Windows source builds and their record, and CI's Core does not change. It
selects Plugins `ce1185f` and Rho's 49 commits since `v0.5.6`: figures in the Notebook and the
Agent's messages in R and Python, plugin pictures and remote plugin markets, externally started
Agent work in the project views, any ACP Agent, `rho connect` and `rho --stop`, the Windows setup
fixes, the guidance to run scripts in the session and CSVs with an unnamed row-name column.

[CI 42539296957](https://github.com/YuLab-SMU/Rho/actions/runs/42539296957) passed all 18 jobs on
release commit `3ba229d8`: 337 of 341 tests on macOS and Linux and 321 on Windows, the rest skipped
and none failed, and offline installs on the four platforms and on Linux with Node 24 and 26. Tag
`v0.5.7` and [release 42539964113](https://github.com/YuLab-SMU/Rho/actions/runs/42539964113)
published that 26,464,038-byte candidate (SHA-256 `abf194db…0732e`) without rebuilding, with
[provenance log entry 3759812451](https://search.sigstore.dev/?logIndex=3759812451), at 00:24:28
UTC on 2026-11-09. The registry served it at 00:39:11, about 15 minutes later, with the same bytes,
as `latest`. A fresh install from the registry names the three selected commits with no
overrides, its four Cores and 14 plugin packages match their recorded hashes, and the installed
`rho` started the shipped project on a disposable state, served its page and stopped with
`rho --stop`. The site was deployed from the same commit (`gh-pages` `6280ecf0`): front page,
documentation, setup page, Skill and market; all 146 added or changed files matched once Pages had
built. The demo keeps its earlier build: on its tour the current WebUI asks for
`agent.sessions.list` and `figure.read`, which the recording does not answer.

Version 0.5.8 selects the same Core, `8bed8ef`, and Plugins, `ce1185f`, as 0.5.7, with Rho's
commits since `v0.5.7`: `rho … --background`, `--status`, `--install-skill`, `--version` and a
setup page without scripts; `rho open` and
`rho tool` for Agents outside Rho; and the Skill's
WorkBuddy guidance. The WorkBuddy connector (`adapters/workbuddy-rho`) asks for 0.5.8 or
later. Before its tag the suite passed 343 of 346 on macOS arm64 (3 skipped, Windows only).

[CI 42750253162](https://github.com/YuLab-SMU/Rho/actions/runs/42750253162) passed all 18 jobs on
release commit `ea5bc3d2`. Tag `v0.5.8` and
[release 42753703498](https://github.com/YuLab-SMU/Rho/actions/runs/42753703498) found that run's
candidate, verified it and published it without rebuilding at 04:07:10 UTC on 2026-11-10: about
26.5 MB, 3,229 files, shasum `8c233da0…`, tarball SHA-256 `c4628754…ca7be`, with
[provenance log entry 3777418705](https://search.sigstore.dev/?logIndex=3777418705). The registry
served it at 05:03 UTC, about 56 minutes later, with the same bytes, as `latest`. A fresh install
from the registry into a disposable prefix took 2 s: `rho --version` said 0.5.8; `rho open` on a
folder named "my folder 文件夹" outside the projects folder started Rho in 1 s and wrote its
`.rho/README.md`; `rho tool index --as workbuddy` answered with that project's id; `--status`
reported it running with its page at 200; and `--stop` stopped it. The site was not redeployed for
0.5.8, and the WorkBuddy connector upload remains the person's.

Version 0.5.9 selects the same Core, `8bed8ef`, and Plugins `b2c6197` (Plugins `ce1185f` in 0.5.8),
with Rho's commits since `v0.5.8`: a Codex conversation continues in Rho past its first message;
R figures draw in browsers that parse SVG with libxml2 (Safari, WorkBuddy); a conversation's
Studio shows fewer things at once; a table names its missing row key at its row count; and a
project lists only the Codex sessions that ran in its own folder, where a project made after the
example had listed the example's.
Before its tag the suite passed 345 of 348 on macOS arm64 (3 skipped, Windows only). The last CI
run on `main` before it, on `55d677c8`, failed one Windows test, `agent-observation`: a Core
command right after the Host's ready line found no named pipe (`host_unavailable`), the Windows
Host race already open for Rho-core in [Status](STATUS.md).

[CI 43012441690](https://github.com/YuLab-SMU/Rho/actions/runs/43012441690) passed all 18 jobs on
release commit `c8233c5d`. Tag `v0.5.9` and
[release 43014185318](https://github.com/YuLab-SMU/Rho/actions/runs/43014185318) found that run's
candidate, verified it and published it without rebuilding at 11:43:21 UTC on 2026-11-11, as
`latest`, shasum `cccededb…`, with
[provenance log entry 3809141343](https://search.sigstore.dev/?logIndex=3809141343). The registry
still served 0.5.8 shortly after 12:24 UTC and served 0.5.9, with that shasum, at 12:42 UTC, under
an hour after publication. A fresh install from the registry into a disposable prefix took 5 s
and `rho --version` said 0.5.9; with that installed package, a project made after the example
listed none of the example's Codex sessions in Chrome, and the example kept both. The site's front
page and documentation home now read the version from npm:
they named 0.5.9 at 12:43 UTC with no deployment for it. The setup page and Skill were deployed
the same day.

## Version 0.5.11 publication

This release selects Core `8bed8ef5dbb841c61845317b330e2e7f755d8f50`, Plugins
`2f0cb1f3e6387e8607317ac101a9dbadb40f6c9a` and Rho `8f93cd2a83e081ab500a07858d1b95145f71b41a`.
It carries the runtime plugin Studio composition, Agent-driven plugin authoring loop, human
Notebook Graph and named Notebook work. The local Rho suite passed 374/377 (three Windows-only
skips); Plugins passed 235/243 (eight platform/package skips).

[CI 43717200792](https://github.com/YuLab-SMU/Rho/actions/runs/43717200792) passed all 18 jobs,
including the four Cores, three platform test jobs, figure describers, the candidate pack and all
offline installations. The candidate artifact digest was
`sha256:5af4235094e6b328fba8c09ad53b879b923a9bf193d7633ae91aa811152ee44b`, and its tarball
SHA-256 was `a3fe7bc4a7ad8526beb95025ae722b12f5dc9a5a40b9457bf1309f9be0a4c390`.

Tag `v0.5.11` and [release 43717800596](https://github.com/YuLab-SMU/Rho/actions/runs/43717800596)
verified that retained candidate without rebuilding and published
`@rho-workspace/rho@0.5.11` to `latest` at 13:13:24 UTC. npm recorded package shasum
`c06218ad9f27b8e31dd258b7263cd945eecadb6f`, package size 27.0 MB, and Sigstore provenance
[log entry 3903028196](https://search.sigstore.dev/?logIndex=3903028196). The registry served
version `0.5.11` and `latest` at 13:29:42 UTC. A fresh registry installation was not rerun in
this episode; the four offline installation reports above are the accepted installation evidence.

## Version 0.5.12 publication

This release selects Core `8bed8ef5dbb841c61845317b330e2e7f755d8f50`, Plugins
`d478f99322da3065ef7b3e9312acc524fe948ed8` and Rho `d36cfa1271eb26710e8b27995d117d0e5a4bfb94`.
It carries the cross-platform foundation repair, lifecycle, migration, native user service and
doctor controls; the canonical Skill source layout, unified Skills management panel and normalized
Skill metadata across Rho and Plugins; the shipped City bike-share demand example; prebuilt
`rho-core` release binary verification in CI; the 0.5.11 tutorial, M5 evaluation plan and
bioscience research roadmap; and Studio split-weight normalization, in-place tab/workspace/session
renaming and WebUI refinements. Before its tag the local Rho suite passed 390/393 (three
Windows-only skips) and the selected Plugins' terminal and Agent-start checks passed 22/26 (four
Windows-only skips).

[CI 46177984821](https://github.com/YuLab-SMU/Rho/actions/runs/46177984821) passed all 18 jobs on
release commit `d36cfa12`, including docs, three-platform foundation checks, three-platform test
jobs, three-platform figure describers, the four-platform candidate pack (3,199 files, 20,742,486
bytes) and all six offline installations. The candidate artifact digest was
`sha256:c8e7f2c9fc2b7611bedbd75edf1338621682d75021cc9dc1e745843bfe83209c`, and its tarball
SHA-256 was `6d4e3d2564c1587a84d587dee46eae9e2e51be56e5df592b1f77e566a0be58fb`.

Tag `v0.5.12` and [release 46178638160](https://github.com/YuLab-SMU/Rho/actions/runs/46178638160)
verified that retained candidate without rebuilding and published
`@rho-workspace/rho@0.5.12` to `latest` at 18:59:11 UTC on 2026-11-28. npm recorded package shasum
`e63182a086ccd3faaa34877dbde99d982c349d52`, package size 20.7 MB, and Sigstore provenance
[log entry 4165202076](https://search.sigstore.dev/?logIndex=4165202076). The registry served
version `0.5.12` as `latest` (timestamped `19:12:28 UTC`, verified at `19:16:15 UTC`) with the
exact `20,742,486` bytes and SHA-256 above; a fresh registry installation into a disposable prefix
completed in 2 s and `rho --version` reported `0.5.12`.

## Core packages by platform

Version 0.5.35 keeps the offline installation path. A separate manual run on `main`
can publish the four binaries from that release. It leaves the application and its
`latest` tag alone. The [source record](../scripts/ci/core-source.json) pins the
offline version, SHA-256, source commit and CI run. Its separate `packageVersion`
selects the version of the four Core packages. The
[preparation job](../scripts/ci/core-release.mjs) checks these against the npm
archive and verifies the selected Core commit and each executable before packaging.
Each public package contains its binary, license and manifest. The application
used to rehearse Core publication stays private. CI packs the actual application
separately from the selected application commit.

1. To inspect the packages locally, run
   `node scripts/ci/core-release.mjs OUT local VERIFIED_RHO.tgz` with a new output
   directory, then `node scripts/ci/platform-install-check.mjs OUT`.
   Each installation uses a fresh cache. The local registry records which
   binary npm downloaded. Only the native target exercises the runtime.
2. With the four publishers configured, run
   `gh workflow run release.yml --ref main -f core=trusted`.
   This updates `@rho-workspace/core-darwin-arm64`, `@rho-workspace/core-linux-arm64`,
   `@rho-workspace/core-linux-x64` and `@rho-workspace/core-win32-x64`.
   Preparation checks every name before any upload. A retry skips an identical
   version and stops on different bytes. The publication job checks the archive
   list and SHA-256 sums and uploads the tested tarballs with provenance.
3. Once npm serves all four, run
   `node scripts/ci/platform-install-check.mjs OUT --published`.
   Check the selected package, npm integrity, binary digest and installed tree
   for each target before advancing the application version. The matching
   application must pass native CI installs before tagging the release commit.
4. For each registered package, an npm owner can bind the GitHub publisher with
   [npm trust](https://docs.npmjs.com/cli/v11/commands/npm-trust/).
   Use `npm trust github PACKAGE --repository YuLab-SMU/Rho --file release.yml --environment npm --allow-publish`
   and verify the binding with `npm trust list PACKAGE`. npm requires two-factor
   authentication. Schedule this step within two days of the next publication
   because the [new binding expires](https://docs.npmjs.com/trusted-publishers/)
   if no trusted publication validates it during that window.
   Subsequent releases with unchanged Core binaries can keep the verified
   source archive and advance `packageVersion`. A Core commit change requires
   a matching accepted archive. The workflow refuses new names and downgrades.
