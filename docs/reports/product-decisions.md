# Product & UX Decisions (Human-Owned Invariants)

Decisions explicitly locked by the human maintainer across product direction,
field reviews (`work/field-2XRW2t`), and architectural boundaries.

**Rule for all Agents:** Do **not** silently reverse, weaken, or work around any
decision recorded here. Surface any conflict explicitly for human decision.

## Locked Decisions

| Date | Area | Decision | Why / Source |
| --- | --- | --- | --- |
| 2026-10-25 | Product framing | Rho is a symmetric shared work-state layer for people and Agents; do not frame Rho as an Agent output viewer where the person acts only as a passive reviewer, and do not reinstate withdrawn 2026-10-25 design boards. | `AGENTS.md` |
| 2026-10-25 | Native tools & execution | Agents use native tools (`Bash`, `Read`, `Write`, `Edit`) normally with existing permissions; Core managed execution is optional and observation never fabricates managed guarantees or replays lost requests under new IDs. | `AGENTS.md`, `docs/ARCHITECTURE.md` |
| 2026-10-25 | Silent status indicators | Managed-task and Agent completion wakeups stay strictly in-panel as silent indicators; never emit OS desktop popups, sound alerts, or steal window/input focus. | `AGENTS.md` |
| 2026-12-30 | Review authority | Only a person may mark a human-authored review annotation `resolved`. Agent replies record revisions (`addressed` / pending verification) without closing or hiding the human's review request. | `work/field-2XRW2t` (`Intake-F`, `Summer-F`) |
| 2026-12-30 | Non-Hiding Soundness | Overview and collapsed views must lead with open review requests, mechanical data/structure anomalies (such as ragged CSV columns or direction contradictions), and the original question/sources before or beside AI prose. | `work/field-2XRW2t` (`hidden-Intake-F.png`, `checked-Intake-F.png`) |
| 2026-12-30 | Single-owner review projection | `.rho` annotation state is the sole owner of review status. Workspace review handoff indexes (`REVIEW-INDEX.md` / `交接索引.md`) are projected one-way when handed off or present, never maintained as a second hand-edited truth. | `work/field-2XRW2t` (`Summer-F`, `Intake-F`) |
