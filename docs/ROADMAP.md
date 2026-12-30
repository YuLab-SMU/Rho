# Rho product direction

The next question is whether someone returning to a project can find a
request, check the work and change a decision without starting over.
[Status](STATUS.md) summarizes the current implementation and open evidence.

## First integrated flow

A person or an Agent opens a project and picks up a question about a particular
table row, figure region or line of code. Either participant can edit the
analysis, run it, compare the results and leave a reply linked to the evidence.
Moving a view preserves the underlying work.

A failed run can lead to a deliberate repair. Losing the reply to a submission
leaves the original request to inspect. Closing a view or reconnecting must
preserve acknowledged work without silently repeating it. Exports keep the
actual artifacts and their provenance.

## How the roadmap advances

Each run determines which question to ask next. The
[development stages](DEVELOPMENT.md#stages) distinguish a working path,
review of its screens and observation of someone using it independently.

### What the ozone example taught us

In the [first base-R run](records/BASE-R-EPISODE.md#review-of-the-2026-10-25-run),
an Agent changed the filter and linked the results. Finding the answer still
required comparing two tables. A later [Studio review](records/OZONE-REVIEW.md#which-24-changed)
showed May changing from 24 complete rows to 26 rows with an ozone reading.
The reviewer could also return to the May bar after zooming and reloading.

The [next handoff](records/AGENT-EVIDENCE-REVIEW.md#what-the-work-revealed)
exposed a harder problem. A reply got both counts right and listed seven
changed days. Only May 6 and 11 differed. A person continuing the work needs
to be able to question the row selection even when the totals agree.

### Can the next participant find and check the request?

An [editor's comment](records/AGENT-EVIDENCE-REVIEW.md#finding-an-editors-comment)
was easy to miss when it lived separately from the table. Even when the
Agent found it, a resolved comment could still point to a faulty revision.
A separate [Codex exercise](records/EXTERNAL-CODEX-RECONNECT.md) showed that a
known note, reply and completed cell could survive a restart.

The next useful comparison starts with the original table and a pending
comment. Can another participant find it without a hint about a tool,
identify the affected rows and explain when to restore the earlier rule?
Check the saved files against the original inputs, including changes that
Overview missed. Keep discovery, delivery and correctness as separate results.

### What remains to learn

- Can someone who did not build Rho follow the evidence without coaching,
  spot an incorrect revision and leave a usable explanation for the next person?
- If a save or handoff is interrupted while another participant edits the
  same file, what can each establish about the surviving version?
  [Concurrent submissions](records/GRAPH-PARALLEL.md) and
  [request recovery](records/REQUEST-RECOVERY.md) cover parts of this question.
- Which findings carry over to other work? The [literature reproductions](records/LITERATURE-REPRO-EPISODE.md)
  and [analysis cases](records/ANALYSIS-CONTINUITY.md) provide further examples.
  Each project still needs its own domain checks.

### Research evaluation track

`../Rho-research` owns controlled Agent trials, researcher studies and
scientific evaluation. [Rho-paper](https://github.com/YuLab-SMU/Rho-paper)
owns the paper and its claims. The application records what happened in each
episode. A browser replay alone cannot establish comprehension or scientific
validity.
