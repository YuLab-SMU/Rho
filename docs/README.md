# Rho documentation

Start with the task you want to do. [Status](STATUS.md) summarizes what works,
how it was checked and what remains open. [Roadmap](ROADMAP.md) explains
which questions the latest results raised.

## Work on a project

- **Open a folder.** [Install and start Rho](HEADLESS.md#install-and-start)
  or ask an Agent to [set it up](../SETUP.md). Before upgrading an existing
  project, read the [backup and migration steps](../README.md#upgrading-an-existing-notebook).
- **Connect an Agent.** [Grant access to one project](HEADLESS.md#connect-your-own-agent)
  and confirm the client can see it. For Harness, use the
  [DeepSeek adapter](DEEPSEEK-HARNESS.md). The [Chinese tutorial](TUTORIAL.md)
  walks through both sides of a session.
- **Pick up existing work.** Start in [Overview](FRONTEND.md#projects-and-overview),
  open [Studio](FRONTEND.md#studio-and-replay) and follow a
  [note or selection](FRONTEND.md#notes-and-handoffs) back to a table or figure.
- **Run code.** Use the [Notebook](FRONTEND.md#notebook-and-figures) or
  [Terminal](FRONTEND.md#files-and-terminals). The
  [session reference](HEADLESS.md#live-r-and-python-sessions-notebook)
  covers checkpoints, remote servers and recovery.
- **Check a result.** Trace a [finding in Graph](FRONTEND.md#work-graph),
  inspect the [saved versions](HEADLESS.md#retained-review-evidence) or
  follow the [ozone example](records/OZONE-REVIEW.md).

## Understand the system

| Question | Read |
| --- | --- |
| Who owns a document, session or run? | [Architecture](ARCHITECTURE.md) and [technology stack](TECHSTACK.md) |
| How do people and Agents share views, edits and selections? | [Collaboration](COLLABORATION.md) and [browser behavior](FRONTEND.md) |
| What can a client call? | [Backend and client](HEADLESS.md#public-contract-and-client) and [operation schemas](../protocol/index.json) |
| What happens if a reply is lost? | [Managed execution](EXECUTION.md) and [recovery examples](records/REQUEST-RECOVERY.md) |
| What can Rho observe during native work? | [Agent activity](AGENT-ACTIVITY.md) and [observation limits](AGENT-ACTIVITY.md#boundaries-and-limits) |

## Build or extend Rho

- [Development](DEVELOPMENT.md) covers how to reproduce a problem, choose its
  owner and [select checks](DEVELOPMENT.md#checks). See [Release](RELEASE.md)
  for source publication, package verification and desktop previews.
- Choose a [compiled view](PLUGIN-AUTHORING.md) for an existing capability or
  an [independent plugin](THIRD-PARTY-PLUGINS.md) for separately installed
  operations and HTML views. The [Skills map](SKILLS-MAP.md) identifies who
  supplies each kind of Agent guidance.
- The [Chinese code guide](code-guide/CODE-GUIDE.md) traces
  [service startup](code-guide/CODE-ARCHITECTURE.md),
  [people and Agents](code-guide/CODE-AGENT-PERSON.md),
  [plugin connections](code-guide/CODE-PLUGIN-CONNECTIONS.md) and
  [plugin authoring](code-guide/CODE-PLUGIN-AUTHORING.md).

## Find the evidence

Browse [all episode records](records/) or start with one of the questions
below. Each record keeps the setup, observations, failures and limits of its run.

- **Handoffs** · [First base-R run](records/BASE-R-EPISODE.md),
  [reviewing revisions](records/AGENT-EVIDENCE-REVIEW.md),
  [external Codex reconnect](records/EXTERNAL-CODEX-RECONNECT.md),
  [parallel writes](records/GRAPH-PARALLEL.md) and
  [competing notes](records/NOTES-BRANCHES.md).
- **Results** · [Checking claims](records/FINDING-CHECKS.md),
  [tracing a run](records/RUN-EVIDENCE.md), [changed dependencies](records/RUN-DEPENDENCIES.md),
  [plot selections](records/ANALYSIS-EXTENSIONS.md) and
  [five literature reproductions](records/LITERATURE-REPRO-EPISODE.md).
- **Continuity** · [Interrupted writes](records/RECOVERY-AND-EVIDENCE.md),
  [recheck after repairs](records/RECOVERY-0533-RECHECK.md),
  [companion windows](records/COMPANION-FILES.md),
  [project storage](records/FOUNDATION-COSTS.md) and
  [server sessions](records/SERVER-FEEDBACK.md).
- **Delivery** · [Backend 0.1](records/BACKEND-ACCEPTANCE.md),
  [architecture review](records/ARCHITECTURE-CLOSEOUT.md),
  [engineering repairs](records/ENGINEERING-REPAIRS.md),
  [CI and npm](records/CI-EPISODE.md) and [desktop runs](records/DESKTOP-PLATFORMS.md).

The [Work Graph reports](reports/layered-work-graph/README.md) and
[verification plan](reports/verification-and-continuity-plan/README.md)
explain earlier design decisions and experiments. Scientific evaluation
belongs to `../Rho-research` and paper claims to
[Rho-paper](https://github.com/YuLab-SMU/Rho-paper).

## Repository policies

[Contributing](../CONTRIBUTING.md) · [Privacy](../PRIVACY.md) ·
[Security](../SECURITY.md) · [Artifact trust](../CODE_SIGNING_POLICY.md)
