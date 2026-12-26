# Choosing a language in the WebUI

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

## What we observed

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

The build, contract checks, package preflight and 93 focused tests passed
locally. The tests compare 404 message keys, exercise fallback and check
literal JSX captions and attributes in the migrated controls.

## Limits

This pass covers project entry, the settings menu and connection controls.
Other work views still contain English. Native desktop menus, the actual
OS chooser, cross-port preference retention, full plugin translation and
CLI localization remain outside these checks. We did not run a Windows
desktop, replace the installed Mac application or publish a build.
