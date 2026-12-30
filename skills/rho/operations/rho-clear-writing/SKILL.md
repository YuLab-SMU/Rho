---
name: rho-clear-writing
description: Write and tighten project-notes.md entries, analytical summaries, result tables, and scientific reviews by keeping every copyable unit self-contained, leading new result tables with IDs and key results, gating .rho.html deliverables strictly, and locking all numbers, paths, and causal boundaries.
---

# Rho clear writing

Use this Skill via `skill.read` before writing or revising `project-notes.md`
(`notes.append`), analytical summaries, result tables, reports, or scientific
reviews. It stays out of Turn-1 prompts until needed and adds zero overhead to
routine execution.

If `skill.read` is unavailable (for example, on a restricted connection or
offline client), do not block delivery — proceed directly using the compact
resident writing guidance from your session instructions. Never hardcode,
memorize, or smuggle benchmark or evaluation answers into prose, templates, or
scripts; derive every reported value from the project's actual data and code.

## 1. Hard facts lock (highest priority — never break)

Before changing a single word, lock every factual and epistemic boundary:

- **Numbers & statistical scope**: Preserve every exact numeric value, unit,
  p-value, confidence interval, effect size, FDR threshold, and derived cohort
  tag (`[N=..., filter=...]`). Never round away significance or silently drop
  sample sizes.
- **Paths, identifiers & quotes**: Keep project file links (`[path](<path>)`),
  code/function/column names, citations, and direct human quotes verbatim.
- **Verifiable findings & honest conflicts**: When writing verifiable `Finding`
  entries in `project-notes.md`, cite exact project-relative paths and concrete
  row keys/fields (`[check key=..., col=...]`). If a row key, denominator, or
  input version cannot be established from the files, state that gap honestly.
  **Never alter or fudge reported numbers just to clear a conflict or red
  badge** — trace the underlying script, filter, or table change and document
  what actually changed.
- **Real forks only for `Choice`**: Record `Choice` entries — with separate
  links for each option — only at real methodological forks (`chose A over B
  because C`). Do not invent synthetic alternatives.
- **Causal & epistemic boundaries**: Never upgrade correlation (`associated
  with`, `correlated with`) to causation (`drives`, `causes`); never upgrade a
  plan or exploratory observation to a verified result; keep Core `"unknown"`
  execution states and missing-snapshot gaps honest.
- **Person's voice & language**: Write in the language the person writes in.
  Preserve their naming, terminology, and direct phrasing. Leave clear prose
  that already works alone — do not rewrite for the sake of rewriting.

## 2. Minimal copyable unit self-containment

Assume a reader will copy the opening summary / lead paragraph, review body, a
main result table row, or a figure caption by itself into a manuscript, slide,
or colleague message. Every standalone copyable unit must remain factually
qualified without relying on surrounding paragraphs:

- **Carry decisive limits locally**: Include the scope / denominator (`N`,
  cohort filter), comparison-direction limits (for example, unadjusted vs.
  adjusted, cross-sectional vs. paired, subgroup vs. full cohort), and data or
  snapshot version whenever omitting them would change how the claim reads.
- **Keep machine-readable CSVs/TSVs strictly parseable**: Never insert human
  prose header banners, title lines, summary footers, or comment rows into
  user-requested machine-readable CSV or TSV files. Place caveats and narrative
  qualifications in `project-notes.md`, reports, figure captions, or explicit
  typed metadata columns/sidecars instead.

## 3. Reader-first main result tables

- **Lead newly generated result tables with what readers judge first**: Put
  entity identifiers (gene, sample, stratum, model), core group numbers,
  differences / effect sizes, and pass/status judgment columns first. Move
  diagnostic, intermediate, and bookkeeping columns (raw standard errors,
  convergence flags, intermediate counts, debug fields) later.
- **Never rewrite existing raw input CSVs**: Apply reader-first column ordering
  only to newly created summary or result tables. Preserve existing raw input
  and upstream CSVs untouched; use non-destructive view properties when
  displaying existing tables.

## 4. Strict dual-gate for interactive `.rho.html` pages

Default to plain deliverables: CSV/TSV result tables, static figures, and
concise Markdown prose. Add an interactive `.rho.html` page **only** when
**both** gates pass:

1. **Interactive definition-switching need**: The user genuinely needs to
   toggle repeatedly among a small, finite set of statistical definitions or
   thresholds whose choice changes main conclusions or counts; **and**
2. **Static views are insufficient**: Native tables, figures, and short prose
   cannot reliably accomplish the comparison.

When both gates pass, keep one shared source of truth for numbers:

- **Forbidden to re-implement an independent statistical calculation engine in
  HTML page JavaScript**: Never re-run regressions, p-values, FDR adjustments,
  aggregations, or custom statistical formulas inside page `<script>` code.
- **Precompute every view in the analysis script**: Compute all numeric values
  across all selectable definitions/thresholds in the project's R/Python
  analysis script from one shared source of truth, then embed or load those
  precomputed results into `.rho.html` strictly for presentation and toggling.

## 5. High-signal cleanup (what to cut)

Apply edits only when multiple weak signals stack or obvious machine residue is
present:

1. **Lead with the conclusion**: Put the qualified finding, key metric,
   decisive limit, and primary deliverable `[path](<path>)` in sentence 1. Cut
   chatbot greetings (`Sure!`, `Great question!`, `好的，我来帮你…`), staging
   throat-clearing (`Let's dive in`), heading-repeating opening lines, and
   inflated `-ing` sign-offs (`underscoring the importance of…`, `paving the
   way for…`).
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

## 6. Match the register

- **`project-notes.md` (`notes.append`)**: Stay `<= 30` lines per session
  milestone; omit empty sections; put the primary deliverable link first in
  `keyResults` (it leads Overview & Studio); cite exact paths and concrete row
  keys/fields on verifiable `Finding` lines; record real methodological forks
  only in `choices` with per-option links; list final deliverables only in
  `files`.
- **Working chat replies**: Keep chat concise to the qualified finding,
  decisive limit, main deliverable link, and next action — with no
  meta-narration about the prompt or UI. **When the user explicitly asks for
  full content directly in chat, respect their requested format and deliver it
  in full.**
- **Standalone reports / reviews / paper drafts**: Self-contained opening
  summary, review body, table rows, and figure captions; explicit Methods vs.
  Results separation; neutral evidence-first tone.
