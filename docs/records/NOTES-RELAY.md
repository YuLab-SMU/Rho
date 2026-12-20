# Updating a finding across shifts

Can a reviewer update a finding without copying numbers and still recover every contribution after 96 shifts?

On 2026-12-20 we resumed the [monthly ozone handoff](VERSION-HANDOFF.md). The previous reviewer could see four revised values but had to transfer them into the finding. A later reviewer needed to add a qualification without rewriting those results or losing a colleague's margin note.

We used disposable local projects, the same two R computations and a simulated review. Three language-model Agents worked through separate scoped clients. Three additional scripted clients ran the repeated shifts. The experiment compressed the shifts into minutes. It measured what survived the operations, without measuring human effort or retention over calendar time.

## Review the numbers once

We opened a project from `23e74ea` with the revised application. In Studio, **Review note update** showed the proposed sentence, each matching row and column, and the old and new numbers. **Apply to notes** changed four text ranges together. The original Markdown link, method and Chinese task remained intact. The reviewer then changed the method, closed the task and added a question about June. One undo of the numeric update in a separate check preserved the other writer's text.

| Finding | Previous | Revised |
| --- | ---: | ---: |
| May count | 24 | 26 |
| May mean in ppb | 24.125 | 23.615385 |
| August count | 23 | 26 |
| August mean in ppb | 60.000 | 59.961538 |

The earlier script moved the four numbers into the editor in one batch. The new script entered no numbers. Python recomputed both tables from 153 daily rows, with 111 complete cases and 116 non-missing ozone values. After restart, the CLI and browser found the new claim, the June question and both original captures. No extra analysis ran.

The app proposes changes for one uniquely located finding linked to one table. It uses the selected table plugin's pages. To bound browser work, `noteUpdateRows` permits 500 rows per complete snapshot. Both versions need the same columns and one stable row key. Repeated values, unmatched prose numbers, partial pages and uncertain matches require manual review. The proposal preserves link text and uses decimal strings. A unique numeric match still needs a reader to check its meaning.

Cancel left the file unchanged. Replacing the table or changing the notes after preview stopped the edit. With a pending draft the reviewer had to finish saving it before trying again. The application rechecks both table digests and the finding before submitting the edit, then uses the shared document version, revision and disk digest. An unrelated native file write can still occur between those checks. The two files have no shared transaction.

## What happened over 96 shifts

We prepared separate relay projects with the same verified revision. The count and mean Agents inspected both captures independently. A reviewer read their comments and asked about June. We saved a margin under the count section. After a restart, three other identities took 96 shifts. Every shift had concurrent count and mean updates followed by a review of the actual two writes. The three client processes were replaced every eight shifts across 12 service starts. We checked the last state again in a fresh service.

The original three Agents returned with only their new judgments. We replayed those same six messages on both builds. On the older build, a rejected extension was followed by an explicit ordinary update in the disposable test. Another isolated run tested a misdirected session ID so that it could not affect the comparison.

| Observation | `23e74ea` | Revised |
| --- | --- | --- |
| Saved margin at shift 2 | Lost | Kept |
| Draft added at shift 8, then saved | Lost at shift 9 | Kept through restart |
| Retry of shift 1 at shift 3 | No change | No change |
| Same retry at shift 48 | Conflict | No change |
| Same retry at shift 96 | Rolled count back to shift 1 | No change |
| Reviewer named the count session | Replaced count | Rejected before writing |
| Earlier judgments after three follow-ups | 0 of 3 | 3 of 3 |
| Final checks in notes and on disk | 5 of 12 | 12 of 12 |

The 12 checks cover three first judgments, three follow-ups, three final shift markers and three separate margins. Both the Agent run and the deterministic replay retained all twelve on the revised path. The run log records all 288 writes. The notes keep each worker's latest update.

## Updating a session safely

- A save had turned a protected draft margin into replaceable text. The service now verifies the length and digest of the last generated prefix for that author. It replaces just that part and separates the margin into its own Markdown paragraph. An unverified or changed saved prefix causes a conflict. A writer must reconcile the text before trying another replacement.
- A scoped caller could supply a peer's session ID. The service derives the target from the connection and rejects a different ID. A notes update must stay in a single section with balanced code fences. A general document edit remains a separate permission.
- The edit and save each used a receipt. After the 256-receipt window rotated, the original edit was still in history. After the 256-edit window rotated, its undo group still carried the original request digest. The service checks retained evidence and author before recognizing a retry. A reused ID with different content fails. This test establishes replay protection while that evidence survives. It cannot establish identity after all records have been removed.
- The default `notes.append` updates a session's generated text. To add a new subsection, send `mode: "extend"` with a fresh `changeId`, a new `title` and a `body`. Omit `sections` and `sessionId`. Use the same ID and identical input for a retry. Extension requires a verifiable existing section. An unsupported extension must never be retried automatically as a replacement.

## Repeating the checks

After `npm run build`, run the following with a local Chromium or Chrome available.

```sh
node --test test/note-update.test.mjs \
  test/notes-relay.test.mjs test/version-handoff.test.mjs
```

All 19 focused checks passed. The final local suite passed 599 tests and skipped three Windows-only cases. Contract and package preflight checks passed. The fast tests shorten the receipt and history windows. They also exercise duplicate numbers, reordered rows, out-of-date previews, concurrent appends, reconnection, undo and retry after later work. This is source verification with Core `19b7ed7` and Plugins `98acb03`. No managed execution, installer or signed release was involved.

The reviewers correctly left June's daily coverage open. Monthly summaries alone cannot establish which dates contributed. Independent user observation, physical input methods and work over elapsed days remain open.
