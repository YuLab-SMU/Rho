# Handing off a revised monthly report

A new session can now compare the table behind a note with the version on disk and return an independently checked result without running the analysis again.

On 2026-12-20 one operator scripted three roles on macOS. This was a simulated handoff based on the stale evidence task in Rho-human S02. We used real files, R 4.5.2, Python, Chrome, the local service, the cold CLI and a project-scoped client. No participant or live language model took part.

## The handoff

1. An analyst exported all 153 rows of R's `datasets::airquality` to `daily.csv`. They summarized complete cases by month and used `resource.capture` on `results/monthly_ozone.csv`. They wrote a linked finding in `project-notes.md` and read the Graph before closing the service. That read recorded the original content hash.
2. The analyst kept all rows with non-missing ozone and overwrote the same CSV. They captured the file in a new service. The reviewer had to find the old evidence, check May and August, revise the method and result and leave a Chinese question about June.
3. With the service closed, a receiver used `rho graph digest` and `rho graph read --mode support --path results/monthly_ozone.csv`. A fresh connection read both captures and added a June check while a person had unsaved notes. After another restart the person saved the combined draft and opened Graph directly in a fresh browser.

| Observations | Complete cases | Non-missing ozone |
| --- | ---: | ---: |
| All months | 111 | 116 |
| May count | 24 | 26 |
| May mean (ppb) | 24.125 | 23.615385 |
| August count | 23 | 26 |
| August mean (ppb) | 60 | 59.961538 |

Python recomputed all ten monthly rows from the raw CSV. June, July and September were unchanged. June had nine observations and a mean of 29.444444 ppb. The two CSV digests started with `e95353f7` and `d138dde0`. Each project recorded exactly two R computations.

## Where the handoff broke

**The wrong baseline.** On Rho `f8074ef`, Overview and the note both opened the daily input as the earlier monthly table. Studio reported three added columns and six removed columns. The two saved monthlies were intact. The old selector ignored file captures and picked another CSV. The existing browser test happened to have a byte-identical backup beside the report.

**The missing link to evidence.** Graph grouped captures by path. The CLI could identify a stale finding but could not associate its original and current bytes with that path. The ledger already knew both hashes. The service now shares those observations in `claim.fileVersions` across Graph and CLI. A matching observation identifies the bytes. Producer attribution and the scientific conclusion remain separate questions.

**The blank return.** We stopped the failed comparison before changing the report. To exercise the next step independently, we prepared the corrected note in a separate project on the same build. All six expected strings appeared in the browser text, yet the notes reader measured zero pixels high. Its layout rules loaded only after visiting Studio. The view now loads its own rules. At 1366 × 840 the reader measured 737 pixels and the June line passed a pointer hit test. The browser regression also edits, saves and reloads from a fresh Graph tab.

**The silent file-only project.** Without captures, conversations or a workspace, the original Overview omitted the warning even though Graph reported one stale finding. Overview now shows the warning independently of its layout. If no earlier copy matches, the reviewer sees the missing evidence and no automatic comparison opens.

## What the replay established

We created separate projects with the `v0.5.24` source tag (`1540048`, Plugins `2baa7e0`), the second-stage source (`f8074ef`, Plugins `98acb03`) and the revised source. Both older starting points reproduced the wrong comparison when opened with `f8074ef`. All three starting points reached the returned note on the revised source with Plugins `98acb03` and Core `19b7ed7` selected. No Core Host or managed operation was needed.

- Both entry points showed only May and August, matched by `month_key`. The daily input was never captured by the comparison. An already open old table stayed distinct from the new one.
- The local browser uses `project.tableSnapshot` to give a verified saved file a separate lexical table declaration. Its source reference, original bytes and prior declaration survive. A derived view does not count as a new observation. A renamed backup is eligible only on an exact digest match within the existing table profile budget of 64 files and 4 MiB per file. A partial profile cannot establish a match.
- Both disk captures check the expected digest. Replacing the table between reading the warning and clicking compare stopped the action. Refreshing allowed the new pair to open. A wrong vintage at the same path, an unrelated CSV and a missing snapshot never substituted for the bound bytes.
- The reviewer script transferred the four revised numbers from the visible comparison into the note in one edit. The new claim bound to the second hash. The receiver had `graph.read`, `resource.list`, `resource.read` and `notes.append` for the task. A stale edit was rejected. Repeating the append left one receipt, the Chinese draft and the pending question. Disk stayed unchanged until the person saved.

## Regression checks and limits

After `npm run build`, run `node --test test/version-handoff.test.mjs test/answer-readability.test.mjs`. The deterministic fixtures use small CSV files. A local Chromium or Chrome is needed to exercise the browser cases. All nine focused tests passed locally, along with the contract and package preflight checks.

These source builds exercise an existing ledger with a known first observation. They cannot reconstruct unrecorded earlier bytes, validate arbitrary upgrades or measure how an independent user would find the controls. The scripted edit does not demonstrate automatic writing of scientific conclusions. Installation, physical input methods and signed delivery remain outside this run.
