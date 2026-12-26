---
name: rho-clear-writing
description: Write and tighten project-notes.md entries, analytical summaries, and scientific drafts by removing AI staging, filler symmetry, and passive voice while strictly locking numbers, statistics, file links, quotes, and causal boundaries.
---

# Rho clear writing

Use this Skill when writing or revising `project-notes.md` (`notes.append`),
analytical summaries, progress reports, or scientific/technical prose. It stays
out of Turn-1 prompts until needed and adds zero overhead to routine execution.

## 1. Hard facts lock (highest priority — never break)

Before changing a single word, lock every factual and epistemic boundary:

- **Numbers & statistical scope**: Preserve every exact numeric value, unit,
  p-value, confidence interval, effect size, FDR threshold, and derived cohort
  tag (`[N=..., filter=...]`). Never round away significance or silently drop
  sample sizes.
- **Paths, identifiers & quotes**: Keep project file links (`[path](path)`),
  code/function/column names, citations, and direct human quotes verbatim.
- **Causal & epistemic boundaries**: Never upgrade correlation (`associated
  with`, `correlated with`) to causation (`drives`, `causes`); never upgrade a
  plan or exploratory observation to a verified result; keep Core `"unknown"`
  execution states and missing-snapshot gaps honest.
- **Person's voice & language**: Write in the language the person writes in.
  Preserve their naming, terminology, and direct phrasing. Leave clear prose
  that already works alone — do not rewrite for the sake of rewriting.

## 2. High-signal cleanup (what to cut)

Apply edits only when multiple weak signals stack or obvious machine residue is
present:

1. **Lead with the conclusion**: Put the core finding, key metric, and primary
   deliverable `[path](path)` in sentence 1. Cut chatbot greetings (`Sure!`,
   `Great question!`, `好的，我来帮你…`), staging throat-clearing (`Let's dive
   in`), heading-repeating opening lines, and inflated `-ing` sign-offs
   (`underscoring the importance of…`, `paving the way for…`).
2. **Cut empty symmetry & padding**: Do not force three-item lists when two
   facts suffice. Do not pad tables/sections with `—` placeholder rows. Avoid
   decorative bolding on every bullet and decorative emojis in headings — keep
   symbols only when they convey state differences.
3. **Use concrete subjects & verbs**: Replace subjectless passive voice (`An
   error was made`, `The data was analyzed`) with the actual tool, script, or
   method (`DESeq2 filtered 412 low-count genes`, `Rscript exited 1 on missing
   column condition`).
4. **Do the arithmetic for the reader**: When a proportion, threshold, or delta
   drives a decision, include the concrete scale (`14 of 380 samples (3.7%)`,
   `+1.8 °C (+12%)`, `43 minutes of downtime/year`).
5. **Scope uncertainty locally**: State a data gap or caveat right next to the
   affected result; skip blanket page-wide disclaimers when unaffected.

## 3. Match the register

- **`project-notes.md` (`notes.append`)**: Stay `<= 30` lines per session
  milestone; omit empty sections; put the primary deliverable link first in
  `keyResults` (it drives Overview & Studio lead placement); record real
  trade-offs only in `choices` (`chose A over B because C`); list final
  deliverables only in `files`.
- **Working chat replies**: Direct answer, verified numbers/files, and the next
  action — no meta-narration about the prompt or UI.
- **Standalone reports / paper drafts**: Self-contained context, explicit
  Methods vs. Results separation, neutral evidence-first tone.
