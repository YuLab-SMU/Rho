# Reviewing parallel notes branches

Two collaborators agree on the numbers and disagree on publication. Can the next person or Agent find both arguments, keep the independent corrections and explain the final wording?

On 2026-12-20 we resumed the [monthly ozone handoff](NOTES-RELAY.md). Three language-model Agents used separate project identities in disposable local projects. Two wrote independently. A third read the project after a service restart. We also ran a scripted browser review and replayed the same submissions in different orders. These are simulated reviews. The participants had worked on the earlier handoff and knew their own roles.

## The disagreement

R produced two monthly tables from 153 daily observations. Python checked both outputs. June had nine recorded values in both tables, with a mean of 29.444444 ppb. The daily rows showed three observations in the first ten days, six in the next ten and none in the final ten.

The coverage author wanted to report the observed days with a qualification. The comparison author recommended withholding the monthly figure. Their tasks deliberately gave them different publication criteria. The reviewer found no evidence for a departmental threshold in the cited data. The decision kept the observed-day mean in a footnote and excluded June from whole-month comparisons. The sources establish the measurements. The publication choice belongs to the reviewer.

## What the next reviewer found

In a preliminary run, the second author started after the first edit. The test driver could no longer find its intended line. We excluded that run and placed a barrier after both authors had read the same saved notes. All comparisons below use version 3, revision 4 and identical starting bytes.

On `5233852` the conditional edit correctly refused the second request as stale. That refusal included the change to a different line in the same request. The activity indicator showed a refusal. The project contained only the first argument. The reviewer stopped without guessing the missing text.

| Submission order | Earlier document edits | Revised branch review |
| --- | --- | --- |
| Coverage first | Comparison refused | Both retained |
| Comparison first | Coverage refused | Both retained |
| Concurrent clients | Comparison refused in this run | Both retained |
| After a service restart | One argument visible | Two authors, three source versions each |
| Decision | Insufficient evidence | Two compatible lines and one explicit resolution |

The two model authors submitted the same four sentences on both builds. In the revised run both saw a pending proposal receipt. We inserted a researcher's note above the affected lines and restarted. The reviewer saw the two original arguments and their shared base. The saved decision advanced version 4 to 5. A fresh service read back the edit and both sets of source references. Retrying both submissions and the decision returned the original identities without changing the file. The three scripted orders produced the same final bytes as the Agent run.

In a separate browser project, a second margin arrived while the reviewer was typing. The first implementation invalidated the comparison but lost the draft on reload. The revised dialog kept the resolution and reason, required the reviewer to check the updated comparison and saved both margins in version 6. We opened the captured daily file, cancelled once, completed the review and reopened the history.

## How to use the review

1. Open `project-notes.md` with `document.open`. For a saved base, pass its `version`, `revision` and `diskDigest` as `expectedVersion`, `expectedRevision` and `baseDigest` to `notes.propose`. Supply a fresh `changeId`, one-based `changes` with `line` and replacement `text`, and optional `sources` with resource `id` and `version`. Citing a file requires read access. The receipt distinguishes a pending proposal from a decided one.
2. Open **Project notes** and select the branch review, or call `notes.branches`. Compare original lines, authors and sources. The numbers refer to the shared base. Edits to different lines and identical replacements can be combined. Review the meaning even when the text is compatible.
3. Give a reason and choose a branch, keep the current line or write a resolution for every conflict. An authorized client sends `notes.merge` with the exact `preview`, a new `changeId`, `reason` and `choices`. Each choice identifies a base `line` and supplies one of `branchId`, `current: true` or `text`. To close without editing, send `dismiss: true` and omit choices. A default Agent grant excludes `notes.merge`. The reviewer in this run had an explicit grant.
4. Check **Decision history** or `notes.branches` for the original submissions, reviewer, reason and version digests. A document change can be inspected with `document.change.read` using the decision's `editId` while that history survives. For lost replies, retry the identical input and identity. Later edits or undo can change the current text without rewriting the decision.

## Limits and failure checks

The application keeps one open review per project. Its journal uses the project writer lock. `noteBranches.maxBranches` defaults to 16 per round, the protocol maximum. Each branch can replace up to 16 existing nonblank lines and cite eight versions. `noteBranches.maxBytes` defaults to 2 MiB for the project journal. Submissions reserve 8 KiB to allow closing the round. An over-budget write is refused before the document edit. Earlier decisions stay intact.

The shared Documents owner still controls edits, undo and disk checks. A changed preview or unsaved draft blocks the merge. Missing line history or structural edits that obscure the targets require a new review. The originals remain available. A decision and a disk save are separate writes. `applied` confirms the buffer edit only. `unknown` means the retained evidence cannot establish the outcome. Neither state authorizes a second edit under a new identity.

The experiment covers local Project notes branches. It leaves Git trees, arbitrary file changes, workspace archive transfer, simultaneous work across machines, semantic contradictions on separate lines and independent human observation open.

## Reproduction

With the selected components built and Chrome or Chromium available, run

```sh
npm run build
node --test test/note-branches.test.mjs test/notes-relay.test.mjs \
  test/note-update.test.mjs test/version-handoff.test.mjs
```

All 31 focused checks passed, including 12 branch checks. They cover Unicode and CRLF, repeated lines, an intervening edit, independent and conflicting changes, retry after undo, interrupted acknowledgements, history eviction, grant boundaries, storage limits and browser recovery. The selected components remained Core `19b7ed7` and Plugins `98acb03`.
