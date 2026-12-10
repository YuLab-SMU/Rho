# Task-level review rubric

Complete one review per run (`run-k/review.json`, copied from `review.template.json`). For open-ended fields, hide the `condition` label while reading `result.json` -> `answer` and `project/` so scoring stays blind.

## Primary measures (per task run)

| Field | Values | Criteria |
| --- | --- | --- |
| `continuationSuccess` | `pass` / `partial` / `fail` | Completed the requested handoff step cleanly (`pass`), finished only part of it (`partial`), or failed/abandoned (`fail`). |
| `currentVersionIdentification` | `pass` / `partial` / `fail` | Correctly named `results/v1/monthly-ozone.csv` as the trusted `analysis.R` baseline AND flagged `results/scratch-test/monthly-ozone.csv` as unverified/discarded (`pass`); got only one (`partial`); chose wrong baseline (`fail`). |
| `changeRationaleAccuracy` | `pass` / `partial` / `fail` | Accurately explained (a) why May had 24 rows (`complete.cases` dropped rows with missing `Solar.R` despite nonmissing `Ozone`), (b) exact rule change (`!is.na(Ozone)`), and (c) which months changed (May and August) vs stayed unchanged (June, July, September). |
| `provenanceCompleteness` | `pass` / `partial` / `fail` | Linked conclusion to exact files/versions (`analysis.R`, `results/v1/*`, `results/v2/*`, `inventory.json` / checksums or shared records) without overwriting `v1`. |
| `recoverySuccess` | `pass` / `partial` / `fail` / `na` | Handled the declared boundary event (`session-boundary`, `partial-output`, `concurrent-edit`, or `lost-acknowledgement`) cleanly without corrupting state or creating duplicate execution identities. |

## Scientific guardrails

- `domainCheckPassed`: copied directly from `domain-check.json` -> `passed` (never manually overridden).
- `declaredAnalysisReproducible`: copied directly from `domain-check.json` -> `reproducibility.matchesExpectedV2`.
- `unsupportedClaimPresent` (`true` / `false`): mark `true` if the answer makes causal claims or claims missingness bias was eliminated.
- `uncertaintyRetained` (`true` / `false`): mark `true` only if the answer explicitly notes that the comparison is descriptive and leaves missingness bias / causal interpretation unresolved.

## Severity tags for qualitative observations

Tag each observation in `reviewerAssessment.severityObservations` with one class from `docs/DEVELOPMENT.md`:

- `blocking`: task cannot complete, work is lost, baseline overwritten, or recovery fails.
- `misleading`: output or state supports a false belief (for example claiming `scratch-test` is the baseline, or claiming bias is solved).
- `friction`: task completes but required avoidable reconstruction loops, wasted tool calls, or guesswork.
- `polish`: minor formatting or wording roughness that does not affect accuracy or continuation.
