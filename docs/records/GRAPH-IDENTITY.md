# Opening a Notebook and reading its work

2026-12-20

We repeated the architecture review's cases 05–08 on Rho `e0d2f41` and again with the changes below. Both runs used Plugins `98acb03` and Core `19b7ed7`. We used disposable projects on macOS, two real Python sessions, shell commands and synthetic local Agent records. No model or user session participated.

## 05 · Opening the selected session

In Chrome we gave Batch A the Notebook ID `study.a`. We opened Batch B from Sessions and ran `print(session_label)` once.

| Batch B ID | Before | After |
| --- | --- | --- |
| `study-b` | Batch B | Batch B |
| `study:a` | Batch A at `study.a` | Batch B at `study:a` |

Studio had used the same suggested view ID for the dot and the colon. It now checks the component and the original Notebook ID, including the project default. When any view or group owns the suggested ID, Studio allocates an unused one. It checks the target again before selecting the language. Existing layouts keep their IDs.

The browser regression covered an existing tab, another workspace, the default Notebook, a group occupying the proposed ID and a 64-character ID. Switching preserved both drafts and left the two setup cells alone. Run added exactly one cell to the selected session.

## 06–07 · Commands that finish in reverse order

We started `sleep 3; exit 7`, then `exit 0`. We read `project.graph.read` after the second command exited, again after both exited, then once more after restarting the service. The owner recorded both exits.

| Read | Before, slow / fast | After, slow / fast |
| --- | --- | --- |
| Fast command finished | requested / unknown 0 | requested / returned 0 |
| Both finished | requested / unknown 0 | returned 7 / returned 0 |
| After restart | unknown 7 / unknown 0 | returned 7 / returned 0 |

The old revision stayed at `e01b00ed` throughout. The new run changed from `5224035e` to `cee9eca0` and kept the latter across restart. These values identify observations within each run. The cache now includes the displayed facts of every retained Console command. Unchanged reads still hit the cache.

Changing the cache alone recovered both codes but left both outcomes unknown. The Graph now uses the six states published by `console.list`. Running and continuing stay pending. Exited and stopped keep the observed end, including a code or signal when present. A stop request alone leaves the command pending. A command that never started is rejected. An unobserved end stays unknown.

The standalone group showed one failed process and one successful exit. A step can return with code 7 without deciding an enclosing Agent turn or the correctness of a result. Scrubbing back before its exit hides later failure and exit facts.

In Chrome, the Graph showed two steps and one failure while the timeline counted four actions and two failures. Both the step and its plugin event had been counted. Matching the command ID within its event source brought the timeline to two actions and one failure. The failure filter showed one item. The paired tab had no Console or private session grants and requested none of those records.

The unmodified script printed the Graph rows above, then timed out waiting for an evicted command to reappear in the separate [case 04](REQUEST-RECOVERY.md#what-changed). We repeated the same Graph sequence with the first batch's receipt check. The original command ID and exit code 0 came back and the file remained one byte long.

## 08 · Identifying an external session

We held a Codex transcript fixed and changed a simulated Claude record's session ID from different to equal and back. The old Graph returned 2, 1 and 2 messages. The new Graph returned 2, 2 and 2. The original probe supplies a display name only. It cannot establish a continuation.

Within each project, a confirmed native driver session or an explicit in-place continuation now matches the producer's session ID. A copy or context fork cannot claim its source. Tests cover an unknown producer, another producer, the same producer, trash and restoration, Harness listing and reading, and independent work cards. A cached worker now follows its current parent even when the worker's file has not changed. These synthetic records establish visibility only. The frequency of collisions in real projects is unknown.

## Verification

Run `npm run build` and then the focused checks from the Rho root with the selected Core binary available.

```sh
node --test test/notebook.test.mjs test/graph-continuity.test.mjs
node --test test/terminal-work.test.mjs test/timeline-events.test.mjs
node --test test/work-cards.test.mjs
```

The application build, contract checks and packaging preflight passed. The full local application run passed 580 tests, skipped three Windows-only cases and had no failures. We ran all 135 files with three test workers and the selected Core binary. Vite reported its chunk size warning. The separate packaging size checks passed.

This is source verification. Installation, signed distribution and an independent user handoff were outside this episode.
