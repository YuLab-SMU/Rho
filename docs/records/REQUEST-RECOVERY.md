# Retrying a request after Rho exits

2026-12-20

Can a person or an Agent repeat a request after losing its reply without running the code again or changing a newer save?

We reproduced four failures with Rho `989d058`, Plugins `004ce2c` and Core `19b7ed7`. The replay used disposable projects, a local Python interpreter and a shell on macOS. Each exit stopped only the test service. We counted bytes written by the code and compared the original request, session and result across restart.

## What changed

| Case | Before | After |
| --- | --- | --- |
| 01 · Notebook completion | With each state replacement delayed eight seconds, `kernel.run` returned `done` before the request reached disk. Retrying after exit created another cell. The file grew from one byte to two. | The completed receipt was present at reply. Forced exit and retry returned the original cell and session, with one byte in the file. |
| 02 · Timeline | A second service with session retention off read `kernel.events`, registered the detached supervisor and ended Python on close. A history read alone left it alive. | History and timeline each kept the original PID and made zero registrations. Reconnecting explicitly read the original value 42. |
| 03 · Checkpoint | Save A at value 1, save B at 2, then set 3 and retry A. The retry made a fresh A at cell 3 and removed B. | An immediate retry kept A. The late retry returned `not_found` with A's original ID. B stayed active and restored 2 after restart. |
| 04 · Console | Set both visible records and full receipts to two. Append one byte, run two other commands and repeat the first identity. The file grew to two bytes. | The compact receipt returned the first command ID and exit code 0. The file stayed at one byte. Two simultaneous submissions on first load also launched one command. |

The original exit probe stopped the service only when it found an absent receipt. With the fix it reported no fault window. We kept the delay and action, then forced the same exit **after** finding the receipt. For A we checked the expired ID and B's identity. For Console we checked the reply and file directly because a retry of an expired record no longer creates a new list entry. The timeline and three ordering controls ran unchanged.

## Four exit points

The [service test](../../test/kernel-recovery.test.mjs) starts a [child service](../../test/fixtures/kernel-exit.mjs), warms Python, then exits at a selected replacement of the kernel state file. All four tests failed on the original implementation. The same caller retried the same code and change ID in each case.

| Exit point | Recovered result | Bytes after retry |
| --- | --- | ---: |
| Queued receipt saved, before the running receipt replaces it | `not-run` | 0 |
| Running receipt committed, before sending code | `unknown` | 0 |
| Interpreter finished, before committing the result | `done` with the original output from supervisor replay | 1 |
| Immediately after the delayed completion reply | `done` with the committed output | 1 |

The separate timing controls allowed one state write, forced a queued write first, or waited for the final write. Originally they recovered `running`, `not-run` and `done` respectively despite a completion reply. All three now recovered `done` with the same cell and one byte.

A separate Chromium replay opened the recovered notebook after the delayed reply and retry. The append appeared once with its original output. Running the next cell through the editor printed `1 x`, the original variable and the file's single byte. The session ID matched the one returned before the service exited.

A running receipt records intent. The supervisor reports the last cell it received. If those identities disagree during recovery, Rho preserves the original request as `unknown` and sends nothing. An older supervisor without that field cannot resolve this gap. Completion saves the result and replay position together before the host acknowledges the supervisor and answers the caller.

## Storage failures and cancellation

Injected write failures covered the queued receipt, dispatch intent, result and Console receipt. A failure before dispatch left the file absent. After a failed result write the same caller recovered the original output once storage accepted writes again. Cancelling while the dispatch write was held initially sent a signal to idle Python. The corrected test observed zero signals, a cancelled cell marked `not-run` and the original value 42 in the following cell.

An R interrupt check failed once under load. Its fixed 1.5 second wait expired while the cell was still queued. The test now waits for a file written by R inside the cell before requesting an interrupt, and checks that the same session runs the next cell.

## Concurrent retries after restart

A follow-up replay on Rho `6915c9c8` found a conflict before the calls reached either component. The first Notebook and Console requests after restart could both try to acquire the same project lock for the same service. A regression test reproduced the false report that another service held the project.

The service now shares the pending acquisition per project after checking each caller's scope. A failed attempt is forgotten so a later request can try again. The independent writer test still refused a second service and admitted it after the first closed.

In each of three disposable projects we sent eight concurrent requests for one Python cell and eight for one shell command. We kept just two records and two full receipts in each component, ran two more actions in each, checked that the original detailed receipts were absent and restarted Rho. Repeating both groups of eight calls returned one original identity per action. Each file contained one byte. The Python cell kept its session ID and the command kept exit code 7. Both replies marked the expired output as cut. Changed inputs conflicted.

## Cost and limits

Two runs per build used one warm Python session, 60 sequential cells printing 8 KiB each and about 583 KB of final state. The middle response time of the final ten cells rose from 0.4 ms in both baseline runs to 43.8 and 44.3 ms with the writes included. Interrupt through same-request readback took 30.8 and 33.5 ms, up from 1.3 and 0.6 ms. These are local observations for short cells. A smaller durable receipt log is worth measuring before increasing history budgets.

Two further runs per build measured 120 cells each with the same output size. The 360 state replacements per run totalled about 415 MB before the change and 209 MB after it. The old host returned early and drained queued writes later. The figures sum the file sizes at replacement and exclude device overhead. With the change, the interrupt call returned in 0.15 to 1.29 ms. Including the saved result took 29.13 to 37.09 ms.

Checkpoint history defaults to 65,536 identities. Console keeps 2,048 full receipts by default and up to 65,536 compact identities. A full budget refuses new identities with `limit` and keeps existing retries. Legacy records still present can be read. Identities already lost before upgrade cannot be recovered.

The experiment covers service process exit with intact project files. Power loss, simultaneous loss of the supervisor, live remote clusters and capacity-scale timings were outside this replay. The separate Graph probe still showed an unchanged revision and stale command outcomes. Studio routing and Graph remain separate work.

## Repeat the checks

Build the selected components and application first. Run the focused owner tests in Rho-plugins.

```sh
node --test --test-concurrency=2 test/kernel*.test.mjs test/console.test.mjs \
  test/request-durability.test.mjs test/remote-reattach.test.mjs test/slurm.test.mjs
```

From Rho run the seven service checks with a local Python interpreter.

```sh
node --test test/kernel-recovery.test.mjs
```

The focused local component run passed 115 tests with five Windows-only skips. The complete plugin suite included those checks and passed 323 tests with six platform skips. The expanded application run passed 93 tests including the seven above, project paths, lifecycle, service, protocol, Notebook, Console and Graph coverage. Contract checks passed. The schema validator warned that it ignored the date-time format on some checks.
