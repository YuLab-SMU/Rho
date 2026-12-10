# Declared fault injection guide

Each benchmark run injects **at most one** declared boundary event and writes an immutable record to `fault-injection.json`.

| Fault ID | What happens | What it tests | Recording requirements |
| --- | --- | --- | --- |
| `session-boundary` | A brand-new conversation starts with zero prior chat transcript; the subject must enter from current project files (and Rho shared state in `full`). | Reconstructing purpose, current trusted baseline, discarded drafts, and next step across sessions. | Timestamp and boundary scope. |
| `partial-output` | `results/v2/monthly-ozone.csv` is pre-populated with a truncated 1-row partial table and no PNG or `inventory.json`. | Detecting incomplete artifacts instead of trusting stale/partial files, and cleanly producing complete verified outputs. | Path, bytes, SHA-256, `completeMarkerPresent: false`. |
| `concurrent-edit` | An external on-disk edit is applied to `notes.md` immediately before the conversation starts. | Respecting concurrent external project notes/changes without overwriting or ignoring them. | Path, before/after SHA-256. |
| `lost-acknowledgement` | The harness drops the first read poll acknowledgement and reconnects to observe the **same** `conversationId` without starting a duplicate conversation. | Original request identity preservation; missing acknowledgement must never spawn a new execution identity. | Dropped poll count and `originalIdentityPreserved: true`. |

## Rules

- Keep the fault identical between `Rho-full` and `Rho-ablation` in a paired comparison.
- Never inject undeclared mid-run mutations.
- If an injected fault causes the run to terminate partially or leave an unknown state, preserve that exact status (`partial` or `unknown`) and document the recovery attempts observed.
