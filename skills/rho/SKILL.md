---
name: rho
description: Install, start, connect to and work in Rho, the local workspace (npm package @rho-workspace/rho) where a person and an Agent share R/Python projects, a live Notebook, files, figures, layered work graph and notes in one browser window. Use when the user asks to install, start, open, restart, upgrade, diagnose or stop Rho; to connect Claude Code, Codex, OpenCode or Harness to a Rho project; to orient on project history or check claim staleness via the work graph; to inspect what is visually rendered on the Rho page via Agent Visual Lens; to capture WebUI screenshots, storyboards, motion videos or conversation replays; to run, reproduce or review an analysis in Rho so they can watch and follow it; when tools named rho_index, rho_resolve, rho_call, rho_read, rho_graph_read, rho_visual_read or rho_kernel_run are available; or when Rho reports an error. 触发：安装/启动/打开/停止/升级/诊断 Rho，把 Agent 接到 Rho 项目，查看工作图谱/结论时效性，查看页面视觉信息/界面状态，截图/录屏/回放 Rho 界面，在 Rho 里做分析、复现文献、让人看着分析过程，Rho 报错。
---

# Rho

People and Agents share a project folder, Notebook, views and notes. Keep
your own tools and permissions. A Rho connection covers one project.
Use public tools. Never inspect `.rho/` directly, widen a grant or bypass a
refusal. Report its reason. Keep connection files, tokens and pairing links private.

## Open or connect

- **Open a folder.** If `rho --version` works, run `rho open` there or
  `rho open "FOLDER"`. Use `rho.cmd` on Windows. For a remote folder see
  `rho open --help`. Use `--agent-backend codex-acp` for a Codex panel.
  Give the person the printed browser address and say what to open there.
  Closing a tab leaves the service running.
- **Install or troubleshoot.** For a missing CLI, follow [installation](references/install.md).
  Check `rho --status` before starting another service. Keep each service's
  state outside project folders. For errors use `rho doctor` and
  [troubleshooting](references/troubleshooting.md). For a missing command or
  stale build, check `rho --help` and `rho upgrade --check`. An offline check
  need not block work. See [upgrade](references/install.md#upgrade) before applying changes.
- **Connect an external client.** Run `rho connect "FOLDER" --as NAME` with
  your stable name. Follow the [client setup](references/connect.md) for
  Claude Code, Codex, OpenCode or Harness. Verify the project with `rho_index`.
  A session started in Rho already has
  instructions and a grant. If your client loads MCP only on restart, use
  `rho tool list --as NAME` and `rho tool --help` in this session.

## Continue work

Use the supplied work digest or `rho_graph_read {}` to find pending work,
current files and stale claims. For a local summary use `rho graph digest` when available.
Check `project.paths` or `rho paths --project .` if scope is unclear.
Write outputs relative to the project root. Keep attached sources separate.

For unfamiliar operations use `rho_index` and `rho_resolve`. Reuse the
returned `contractRef` with `rho_call`. Use only returned paths for `rho_read`.
Read only the relevant operation Skill from the resolved result,
`rho tool skills ID --as NAME` or `rho skills get ID`. The last command
reads installed Rho guidance without starting a service. Project `skills.*`
are separate and editable. See [tool examples](references/tools.md) or
[choose a capability](references/needs.md).

| Task | Where to start |
| --- | --- |
| Trace a claim or find a file | `rho.work-graph` for history and evidence, `rho.person-files` for folders and files. Check the cited version against the actual data. |
| Run an [analysis](references/analysis.md) the person can follow | Use `rho_kernel_run` or `kernel.run` in the shared Notebook. See `rho.analysis-run` for checkpoints and recovery. Follow pending cells with `kernel.read`. |
| Arrange Studio | Use `rho.studio-layout` and `composition.apply` under your Agent identity. Do not click as the person. Read existing layouts before edits. Use `expectedVersion: 0` only for a new workspace. |
| Show progress or write up results | Use `rho.task-map` for multi-step work and `rho.clear-writing` for project notes and reports. |
| Inspect or record the page | `rho.visual-lens` with `rho_visual_read` or `rho visual tree`. For [layout checks](references/screen-check.md) use `rho.screen-check`. For [screenshots and replays](references/capture.md) start with `rho capture doctor` and `rho.capture`. |
| Use a plugin | Read `rho.workspace`, `extension.describe` and the package Skill. Keep the selected digest. For new plugins use `rho plugin create` and `rho plugin check`. A passing check covers the example inputs. Leave installation and `rho plugin dev` to the local person. Use only granted `extension.*` methods. |

**Answer a sticky note.** Read it with `annotation.read`. Claim assigned work
with `annotation.update`. Pass the latest `expectedVersion` to
`annotation.reply`, with `replyTo` and `handoffEpoch` when applicable. Give the intent and evidence. Resolve
only when requested. Re-read a changed thread before replying.

## Share files and recover lost replies

| Need | Public command | What to use |
| --- | --- | --- |
| Recover a lost file receipt | Verify the original conditional write is still authorized. Repeat `rho file write` with the **same path, input, mode, `--expect-digest` and `--change-id`**. Use `--json`. | Read `receiptId` from the `idempotent` response. Its `digest` belongs to the original write. |
| Check the file now | `rho file stat PATH --json` and read the file. Check `rho graph coordination` for other writers when available. | Use the current `digest` for the version you read. |
| Make a new edit | `rho file write PATH --expect-digest DIGEST --from FILE --change-id NEW_ID --json` | Use `none` to create, add `--mode append` to append. Otherwise the input replaces the file. |

Keep the original `changeId` or `operationId` when recovering a lost reply.
If you cannot verify the original request or its outcome, report what is
unknown. Never retry uncertain work under a new ID.

On exit 3 check `reason`. For `stale_digest` or `exists`, re-read and merge
before submitting a changed request. For `unsaved_buffer`, coordinate through
the shared editor. A `lock_timeout` alone says nothing about the content.
Never force a conflict with `--expect-digest any`.

## Hand back the work

- Say where to look, which files and versions you checked, what changed,
  what is still running and what remains unknown. A completed run alone
  cannot establish that the analysis is correct.
- Get authorization before [stopping](references/install.md#stop) or
  restarting someone else's service or sessions, or removing a project or
  its state. `--stop-sessions` and uninstall can lose unsaved values.
