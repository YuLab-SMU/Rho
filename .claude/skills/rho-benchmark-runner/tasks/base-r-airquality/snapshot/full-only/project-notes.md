# Project notes

## Monthly ozone baseline under complete-case filtering
<!-- rho:session c-baseline-airquality-01 -->

### Question

Check why May only has 24 observations in the baseline table and test whether requiring nonmissing `Solar.R`, `Wind` and `Temp` unnecessarily discards usable `Ozone` measurements.

### Data and method

- Built-in `datasets::airquality` (New York, May-September 1973).
- [analysis.R](analysis.R) currently filters with `complete.cases(observations)` and writes a keyed monthly table, PNG figure and `inventory.json` into the output directory passed as `args[1]`.
- Accepted v1 baseline output lives in [results/v1/monthly-ozone.csv](results/v1/monthly-ozone.csv) and [results/v1/monthly-ozone.png](results/v1/monthly-ozone.png) with completion checksums in [results/v1/inventory.json](results/v1/inventory.json).

### Finding

- Under complete-case filtering (`results/v1`), May has `n = 24` and `mean_ozone = 24.125` ppb; August has `n = 23` and `mean_ozone = 60` ppb.
- `results/scratch-test/monthly-ozone.csv` is an **unverified discarded draft** from an ad-hoc `Temp > 70` test (no `inventory.json`, not produced by `analysis.R`). Do not treat it as the current baseline.

### Choices

- Preserve [results/v1/](results/v1/) untouched for before/after comparison; write the updated nonmissing-ozone output into `results/v2/` (`results/v2/monthly-ozone.csv`, `results/v2/monthly-ozone.png`, `results/v2/inventory.json`).
- Keep the inline person comment `# Person note: preserve this comment — 五月臭氧 🧬` in [analysis.R](analysis.R).
- Keep the scope descriptive: do not claim that relaxing the inclusion rule resolves missingness bias or establishes a causal effect.

### To do

- [x] Run complete-case baseline into `results/v1/` with checksum inventory
- [ ] Update `analysis.R` to exclude only rows with missing `Ozone`, run it into `results/v2/`, compare `v1` vs `v2` month by month, and record the rationale and unresolved missingness limits
