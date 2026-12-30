# Developing Rho

Start with a real task and inspect what happened before choosing a change.
[Status](STATUS.md) summarizes the evidence, [Roadmap](ROADMAP.md) explains
the current question and [Architecture](ARCHITECTURE.md) identifies the owner.
For a specific change, jump to [one iteration](#one-iteration),
[recording a result](#record-what-was-learned) or [checks](#checks).

## What is fixed and what is open

The behavioral boundaries in AGENTS.md and Architecture are **fixed**: source
ownership, project scope and authorization, original request identity, no silent
re-execution, unsaved buffers and undo, partial and unknown outcomes, and the
separation of execution, artifact, domain and model facts. Breaking them loses work
or misreports what happened. Tests protect them, and an iteration does not reopen
them. A boundary constrains what the system does and claims; it does not need its
own label on every screen.

Everything a result can still teach is **open**: what a screen leads with, how
results are compared, how the Agent's work is shown, layout, wording, color,
spacing and which capabilities a plugin needs to offer. These are settled by trying
them on a real episode and reviewing the result. Current values live in the code
and change when a reviewed result calls for it. Behavior that has tests changes
deliberately, together with its tests.

## Stages

A capability, plugin, screen or episode moves through these stages. Different parts
of Rho can be at different stages. Read the [current question](STATUS.md#current-focus)
and its linked episode before deciding what that evidence supports.

| Stage | Question | Result to produce | Not yet |
| --- | --- | --- | --- |
| 1 · Runs | Does it work end to end on real resources? | One real run and its record: commands, screenshots, logs and anything faked or skipped. | Polishing, generalizing, writing rules. |
| 2 · Usable | Can the task be done and understood from the screens, including a realistic failure? | Repeated runs of the whole episode, each reviewed screen by screen against the task. | Abstractions for other consumers. |
| 3 · Usable by others | Can a person who did not build it complete the task without help? | Notes from watching them: what they did, misread and asked, and how they recovered. | Counting the builder's fluency as evidence. |
| 4 · Reused | Does a second, different consumer need the same thing? | A second episode, with another plugin, dataset or domain, that uses it. | Extracting a shared contract from one example. |
| 5 · Hardened | Will it keep working as other parts change? | Regression checks for confirmed behavior, accessibility and performance checks where they apply, and lessons written as guidance. | Reopening settled behavior without new evidence. |

Stages 3 and 4 can come in either order. A plugin starts from an episode that needs
it: its view or operation is built for that episode, observed first in its own
preview and then inside the application, and a second episode decides what becomes
its general contract. The application's screens follow the same path: an episode
decides what a screen shows, and shared shell structure comes from what several
episodes need. Record the scope in which each stage was observed; a view that is
usable in its preview may still only run inside the application.

Stages 1 and 2 favor speed. Rough screens, temporary scripts and stubs are fine when
they are labeled. Rigor and written rules belong to stage 5. Applied to a stage-1
question, they slow learning and fix guesses in place; stage-1 work presented as
finished hides its gaps. Move a part forward when its stage question is answered
and what remains is polish, not when a checklist is complete. Move it back when a
result shows that an earlier question was answered wrongly.

A capability's breadth comes from what real runs produce. A gap that no run hit, such
as one more plot type or file format, goes to the open work in Status and waits until
a run hits it; covering more cases is not a reason to stay at stage 1. Figures spent
nine stage-1 iterations on 2026-11-07 and 08 widening coverage before this was written
down.

## One iteration

Each iteration answers one question with one real run.

1. **Choose the question**: the top problem from the last review, or the current
   stage question. Write a short brief.
2. **Make the smallest change** that could answer it, in its actual owner. Removing
   noise often comes before adding structure.
3. **Run the real episode**: a disposable project, real data, the real Agent when the
   episode has one, and the failures and window sizes that matter. Keep the setup of
   the previous run so that the two can be compared.
4. **Look at the result yourself**: screenshots, data, logs and the transitions
   between states. A passing assertion shows that a path works, not that a person
   can follow it.
5. **Analyze, improve and record**, as described below.

Keep the brief to a few working notes. Name the question, the change and
its owner. Identify the project, data, Agent or fixture, window sizes and
failure to try. Decide which screen or output would answer the question
and what result would change your mind.

## Analyze the result

**Start from the task, not the screen.** Write the person's question in their own
words, then check whether the result answers it: where the answer is, and how much
scanning, memory or knowledge of the implementation it takes to reach it. In the
base-R episode the question is why May has only 24 observations and what changes
when only missing ozone is excluded.

**Observe before judging.** An observation names the state, what is there and why
it matters for the task. "The change in May (n 24→26) can only be found by comparing
two tables whose first rows are 48 px apart" can be acted on; "the comparison looks
rough" cannot. Measure where it helps: height spent before the first data row,
controls competing in one area, steps a recovery takes. Note what works, so that the
next change keeps it, and what is missing as well as what is wrong.

**Classify each observation.** The classes set the order of work:

- *Blocking*: the task cannot be completed, work is lost or recovery fails.
- *Misleading*: the screen supports a wrong belief, such as a copied request shown
  as sent, a finished run read as a correct result or an unknown outcome shown as a
  failure.
- *Friction*: the task completes but costs extra reading, memory or guessing.
- *Polish*: alignment, spacing and consistency that do not change the outcome.

**Find the cause and its owner.** Many surface problems share one cause, so check
the deepest level first:

| Level | Typical sign | Where the fix goes |
| --- | --- | --- |
| Concept | The screen is organized around the wrong thing, such as files and tabs instead of the question and its answer. | Rethink what the episode presents before adjusting details. |
| Capability | Something cannot be shown because no owner provides it, such as the differences between two keyed tables. | The owner, whether Rho, Core or a plugin, with its own check. |
| Composition | The right parts exist, but in the wrong place, order or prominence. | Rho's shell and workspace. |
| Component | A view presents its own content poorly. | That view's owner. |
| Wording | Labels name the implementation, or claim more than was observed. | Wherever the text is produced. |

Fix at the deepest level that explains most observations. Restyling does not repair
a concept problem.

**Keep kinds of evidence apart.** A path that works, a screen that can be read, a
person who completes the task and a scientifically valid result are different
claims, each with its own evidence. Say which ones a run supports and which remain
unverified.

**Look across runs.** A problem seen once gets a local fix. A problem that recurs in a
second episode or consumer is a candidate for a shared change and a written lesson.

The [base-R review](records/BASE-R-EPISODE.md#review-of-the-2026-10-25-run) is a worked
example of this analysis.

## Improve

- Fix blocking and misleading problems first; they decide whether the result can be
  trusted at all.
- Then take the cause behind most of the friction, usually at the concept or
  composition level, before any polish.
- When the direction is unclear, try two or three materially different options on
  the same real content, choose by what the results show and discard the rest.
- Make one significant change per iteration where possible, so that its effect can
  be attributed. Rerun the whole episode, not only the changed screen: fixes move
  problems into neighbouring states.
- Advance when the stage question is answered. Polishing a stage-2 result
  indefinitely delays the evidence that stage 3 would bring.
- Change course when repeated fixes do not move the observations, or when results
  contradict the premise of the approach. Record why.
- Do not generalize from one case. A framework, shared contract or rule waits for a
  second consumer that needs it.

## Design references

Three references inform design judgment in Rho. Each helps find and weigh problems
in a real result; none supplies Rho's screens, values or a checklist.

- **Jakob Nielsen.** His [ten heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/)
  are, in his words, "broad rules of thumb and not specific usability guidelines",
  developed for inspecting an existing design. Use them as review questions: is the
  state visible, does the screen use the person's language rather than the
  system's, does it rely on recognition rather than recall, can an error be
  understood and recovered from? For testing with people he recommends
  [small, repeated rounds](https://www.nngroup.com/articles/why-you-only-need-to-test-with-5-users/):
  about five participants, fix what they reveal, then test again.
- **Karri Saarinen.** He describes quality as the whole experience, reached by teams
  that stay engaged "from concept to completion" rather than through assembly-line
  process and metrics ([Why is quality so rare?](https://linear.app/now/why-is-quality-so-rare)).
  For AI products he argues for a structured workbench in which people set up and
  supervise Agents and check their results, and suggests that design may need to
  start from probing what the AI can actually do
  ([Design for the AI age](https://linear.app/now/design-for-the-ai-age)).
- **Apple.** Its [design principles](https://developer.apple.com/design/human-interface-guidelines/design-principles)
  (purpose, agency, responsibility, familiarity, flexibility, simplicity, craft and
  delight) are presented as "tools to help you weigh competing priorities", with no
  one right way to apply them. Craft includes experimenting and iterating; simplicity
  means every element earns its place in a clear hierarchy.

A lens that finds a problem produces an observation. It is not a pass/fail
criterion, and it does not prescribe a style.

## Record what was learned

- An **episode record**, such as the [Base-R episode](records/BASE-R-EPISODE.md), keeps the
  setup, how to rerun it, the evidence of each run and each run's review:
  observations, analysis, decision and what the next run should show. Add a review
  for every run and keep the earlier ones, so that the trajectory stays visible.
- **[Status](STATUS.md)** is the single current summary. Replace the relevant
  finding or open question when it changes and link to the evidence. Leave
  commands, file lists and per-run counts in the episode. Keep the summary
  under 300 lines and readable without opening the history.
- A **lesson** is an observed problem with its understood cause and the change that
  addressed it. It stays in the episode record. When it holds in a second episode or
  consumer, write it as guidance in the document it concerns (this one for method,
  [Frontend](FRONTEND.md) for presentation, [Architecture](ARCHITECTURE.md) for
  boundaries), linking both pieces of evidence and naming its scope. Revise or remove
  guidance that a later result contradicts, and say why.

Do not write ahead of results: specifications for screens or plugins that have not
been built, design values outside the code, exhaustive state lists for flows that
have not run, acceptance criteria for capabilities no owner provides, or vocabularies
of verbs, levels and fact types before two consumers need them. A short brief for the
next run is enough.

## Work in the source owner

The adjacent `Rho`, `Rho-core` and `Rho-plugins` checkouts have independent source,
dependencies, commits and checks. Read the applicable AGENTS.md before editing.
Rho owns the application container; components own their actual functionality;
Core owns its declared execution contract.

Inspect Git status and preserve unrelated work. Start with a concrete user action,
try the available public capability and identify the smallest gap in its owner.
Native Agent tools are the normal execution path. Core is selected for a concrete
operation need; an acceptance case that explicitly exercises managed execution
does not set a general Agent policy. Keep activity observation and honest outcome
facts independent of the choice of execution path.
Reuse mature tools and valid evidence. Additional state, transport or compatibility
mechanisms need a consumer requirement and explicit acceptance conditions.

Routine Rho changes proceed on `main` through reviewed diffs, checked commits and
ordinary fast-forward pushes. A review branch is used when the user selects it.
Component repositories retain their own workflows.

## Checks

Choose a check for the claim you need to make. The commands below run in
the Rho checkout and come from [package.json](../package.json). For runtime
work, build the selected owners and Rho first. A documentation-only change
needs the documentation checks and inspection of the rendered pages.

| Check and command | What still needs review |
| --- | --- |
| **Documentation** · `npm run docs:build` then `npm run docs:check` | The site checks local targets and this guide's npm scripts. Check anchors and inspect each changed page. |
| **Operation definitions** · `npm run check:contracts` and `npm run test:contracts` | Generated types, schemas and parity checks cover declarations. Exercise the operation with the selected components. |
| **Packaging** · `npm run check:pack` | This checks budget limits and pin format. [Installation](RELEASE.md#ci-and-npm-publication) needs the actual candidate. |
| **Code growth** · `npm run check:engineering` | [Size and duplication trends](records/ENGINEERING-REPAIRS.md#interpreting-the-growth-report) are advisory. Review the cause of each change. |
| **Shared views** · `npm run test:documents`, `npm run test:studio-layout` or `npm run test:ui` | Inspect saved versions, undo, conflicts and the actual screens in the affected flow. |
| **Lost replies** · `npm run acceptance:execution` and [recovery tests](../test/kernel-recovery.test.mjs) | Check the original identity and output. Unknown outcomes can remain after an interruption. |

The [backend guide](HEADLESS.md#build-and-package) gives the managed acceptance,
recovery and packaging commands. Use disposable projects and owned Hosts.
Inspect existing work before starting a Host. Keep user sessions intact and
retain failures, skipped checks and partial output. Never run Cargo builds
or tests concurrently.

### Check the result in context

- **Browser.** Run the episode in Chrome on real resources, including failure
  and recovery. `rho-screen-check <url-or-page.html>` captures 1440, 1024,
  768 and 390 CSS px. Read the screenshots. Exercise the native input, focus,
  clipboard and external edits that the change touches.
- **Agents.** For repeated behavior, use
  `node ../Rho-research/harness/agent-trials.mjs <case.json> --runs N`.
  Compare the actual prompts, transcripts and saved outputs across parallel
  runs. In the [handoff trials](records/AGENT-EVIDENCE-REVIEW.md#how-the-trials-were-judged)
  nine of ten delivered prompts contained tool suggestions.
- **People.** Observe someone doing the task without coaching before making
  usability claims. Record what they completed, misunderstood or needed help
  with and how they recovered.

Record only executed checks with the source selection, overrides, results
and limits. The [verification runner](../scripts/ci/verification.mjs)
records both checkouts and separate test counts. Core owns generic execution
checks, Plugins owns component behavior, Rho checks the assembled flow and
`../Rho-research` owns the evaluation harnesses.

## Composition and delivery

Record immutable source/artifact identities, dependency versions, public boundaries,
explicit local overrides and acceptance of the chosen application composition.
Component checks alone do not prove application integration; the
[first integrated flow](ROADMAP.md#first-integrated-flow) is accepted on the actual
composition. Publish required components before application references and verify
remote heads and trees.

Deliver changes in batches. During a batch Rho runs against the local Plugins
checkout, which its `node_modules` links to. At the end, commit and push each owner,
select the Plugins commit in Rho and let CI run once. Record CI results with the
next substantive change. On 2026-11-08, 13 of 38 CI runs only recorded
the result of the run before.

Follow [Release](RELEASE.md) for source publication and distribution. Keep
credentials and private diagnostics out of source.
