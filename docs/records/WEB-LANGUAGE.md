# Choosing a language in Rho

Updated 2026-12-26. We opened a project containing `数据.csv` in Chrome
with Simplified Chinese as the preferred language. The filename appeared
correctly, but the project list, folder picker instructions and connection
panel stayed in English.

## What changes when the language changes

Open **Settings & tools → Language** to choose **System**, **English** or
**简体中文**. The default follows the browser's preferred UI language.
A Simplified Chinese locale such as `zh-CN` or `zh-SG` selects Chinese.
Other locales, including Traditional Chinese, currently use English.

The [language store](../../web/i18n/index.ts) keeps the choice under
`rho.language.v1` in local browser storage. Tabs sharing a profile and
origin receive changes. Another profile can use its own language on the
same project. If storage is blocked, the open tab still accepts changes.
The document language and title change with the controls.

[English](../../web/i18n/en.ts) supplies the source text and fallback.
[Simplified Chinese](../../web/i18n/zh-CN.ts) uses the same keys and
formatter signatures. The service still receives the same operations
and data. User text, paths, diagnostics and prompts sent to Agents retain
their original content.

## Project entry and connection checks

- The [browser checks](../../test/i18n.test.mjs) exercised the empty
  project list, search, form validation, selection and removal with undo.
  We replaced the system chooser in a disposable service to test cancellation,
  a diagnostic and retry through the real `project.pick` operation.
- The same textarea kept the unsent Unicode draft and its selection.
  A second tab followed the change while an independent client kept English.
  A simulated system change affected only System mode. Missing entries
  fell back to English in a partial catalog.
- At 390 × 455 pixels, adding the language choices put the bottom commands
  below the menu. After enabling scrolling we could reach the last export
  command and return to the language buttons.
- We reran the [paired reconnect exercise](../../test/reconnect-files.test.mjs)
  in English and Simplified Chinese. Automatic recovery and the reconnect
  button both showed files added during the outage. The page, project and
  access scope stayed in place.
- A link opened in English still reported revocation in English after
  we switched to Chinese. The subscription had captured its initial language.
  It now reads the preference when the failure arrives. Repeating the test
  showed the Chinese notice and cleared the revoked tab credential.
- In a separate disposable project a Python cell waited for a file.
  We changed English to Chinese, went offline, switched back and reconnected.
  The original cell was still running in the same Python process. Releasing
  it produced `42`, one cell record and one execution marker.
- An isolated Electron 45.8.2 window on macOS arm64 opened the project and
  showed connection details. Relaunching with the same profile, host and
  port retained the explicit choice.

The first pass included 93 focused checks. Its language tests compare
404 message keys, exercise fallback and check
literal JSX captions and attributes in the migrated controls.

## Workbench, plugins and desktop

The second pass started with a Chinese sidebar and an English plugin
catalog. Opening a CSV also showed an English column count and filter.
The [workbench catalog](../../web/i18n/workbench-zh-CN.ts) now covers
Rho controls in Studio, Graph, project notes, Agent conversations,
skills, review, settings and process management. The plugin owner supplies
separate view labels and descriptions. The [loader](../../web/i18n/messages.ts)
selects both catalogs together. A missing translation leaves the English
label visible. A failed catalog request can be retried on the next switch.

- In the [browser exercise](../../test/i18n-workbench.test.mjs), we searched
  for 表格 and Tables, checked a missing Rscript notice and read the table
  plugin description in both languages. The active filter on `Save`
  stayed in place until we removed it in English. The same page stayed
  open and the source file was unchanged. We also checked the Graph empty
  state, the notes panel, Markdown and a Python file. Opening a notebook
  and switching twice left R unstarted.
- The [desktop menu](../../desktop/main.cjs) offers **View → Language**.
  On first use, a verified local workspace can carry over its existing
  preference. The [desktop profile](../../desktop/language.cjs) then owns
  the choice across windows, restarts and local service ports. Embedded
  frames cannot select the desktop language. In System mode the desktop
  uses the first preferred OS language. Changing it leaves the updater's
  download and verification state in place.
- The optional Semantic figures view still showed “Capture figure” after
  the host switched to Chinese. The [HTML bridge](../../web/extensions.tsx)
  now gives each sandboxed view `window.rho.language` at startup and sends a
  `rho-language-change` event with `en` or `zh-CN` in `event.detail`.
  A view can listen without reloading or receiving a new permission.
  With version 0.1.3, we selected a clade, typed an RDS path and switched
  twice. The input, selection and stored revision 1 survived. We recorded
  one list, one read and one selection call. No kernel session started.

## Verification and limits

Rho 0.5.43 and Desktop 0.5.47 were built in isolated local checkouts.
The plugin selection points at a local commit. Both desktop platforms
used the same Rho archive. We checked the package size limits, the 184
operation contracts and the local release store. In the final check we ran
95 tests for Rho, 57 for the plugins and 3 for the packaged Mac app.
The first packaging attempt lacked a cached dependency. After fetching
it we built offline. The platform install test used a disposable npm
registry on loopback.

- **Mac arm64.** The [packaged application test](../../desktop/test/desktop.test.mjs)
  exercised both directions of menu synchronization, the companion window,
  a new project, relaunch and reconnect. The search field retained its
  text in the original page. We also forced a disposable service onto
  another port. Reconnect kept the English preference on a Chinese Mac.
  A separate test kept an older 0.5.38 CLI service running with its
  original process ID. Older services still
  supply their own WebUI. They need a compatible WebUI build to follow
  desktop language changes.
- **Windows x64.** We extracted the NSIS installer and the portable ZIP,
  verified the executables and compared the packaged components. We did
  not run the client on a Windows machine.
- The CLI, operating system dialogs, third-party content, code, data,
  saved prompts and raw tool diagnostics keep their own language.
  Standalone extensions need their own translations. This exercise did
  not test every UI state, replace the installed app or publish a build.

## Merging the revised workspace

The revised project rail moved connection status and put project actions
behind a menu. We kept these controls and the new Skills workbench, and
used the same language choice as the desktop menu. In Chrome we typed
`Open 保存 🌱` into the Skills search, switched to English and back to
Simplified Chinese and checked the exact input after each switch. The
[workbench exercise](../../test/i18n-workbench.test.mjs) also retained
the table filter. Tool titles are translated for display. Project names,
file paths and stored view titles keep their original text.

The combined entry script exceeded the existing 450 KiB limit. We moved
project navigation and animation features out of the initial bundle and
split out the shared React runtime. The entry script measured 310.9 KiB.
Initial JavaScript fell from 276.7 to 246.1 KiB compressed, within the
unchanged 250 KiB limit.

The local merge selects Plugins `9181c20` and keeps Core `19b7ed7`.
All 160 focused application tests and 17 desktop and release checks
passed. The plugin run passed 45 checks and skipped a Linux-only check.
The contract checks covered 185 operations. These changes left the
installed Mac application and running services alone. They do not include
the old Mac preview's machine-specific bridge to the 0.5.38 WebUI.
