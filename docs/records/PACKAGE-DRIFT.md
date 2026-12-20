# When the package version stays the same

On 2026-12-20 three returning Agents repeated the [child handoff](CHILD-OBSERVATION.md).
The read-only collaborator had to distinguish a new calculation from a
move between two local libraries. Both installations reported `rhoPulse`
1.0.0. With the [previous build](https://github.com/YuLab-SMU/Rho/commit/edc8b31b9184ee1dbcbdf9b73087a2f60b80df3c),
all four comparisons showed no changed dependencies.

## What we held fixed

We kept `monthly.R` (`0c367c69`), `daily.csv` (`2c30fd88`), 153 rows,
116 valid observations, the `observed` filter, six decimal places,
arguments and every child script byte-for-byte unchanged. The child
`helpers/adjust.R` calls `rhoPulse::calibrate(0)` and unloads the
namespace before it launches `relay.R`. The latter calls `stage.R`.
No analysis script reports dependencies. The package calls its native
extension and the exported helper `term`. We used synthetic offsets to
test the observation, with the same search order and R 4.5.2 throughout.

The maintainer installed the package and swapped one resource at a time.
The runner checked each output and retried the original request. After
a restart the reviewer could read the graph and look up actions without
permission to run the analysis.

| Run | Only change since the previous run | May (ppb) | Observation via adjust.R |
| --- | --- | ---: | --- |
| A | Original package | 23.615385 | First record |
| B | Add one in the R entry point | 24.615385 | Called function `rhoPulse::calibrate` |
| C | Move the same installed files | 24.615385 | `r-library` to `backup-lib` |
| D | Replace the loaded shared object | 26.615385 | Native binary digest |
| E | Add three in the called helper | 29.615385 | Called function `rhoPulse::term` |

Each of two automated repeats reproduced the guided result on both builds.
In each run the checked table matched an ordinary `Rscript --vanilla`
execution byte for byte. A separate Python calculation checked every
monthly mean against the input and intervention. Recompiling the same C
source in separate projects produced different binary digests. We also
replayed both builds with the very same pair of binaries.

## What could still mislead a collaborator

We repeated A through E in separate projects and added five adjacent
comparisons. The reviewer saw normalized observations and table changes
before the interventions were revealed.

| Pair | Intervention | Table | Revised observation |
| --- | --- | --- | --- |
| E → F | Change an unused export and an uncalled package | Same | No change |
| F → G | Write `+ 1L` instead of `+ 1` on a double | Same | Entry point changed |
| G → H | Change only the captured coefficient from 0 to 5 | May 34.615385 | Unexplained |
| H → I | Restore the first library, wrapper and binary together | May 31.615385 | Three changes |
| I → J | Reinstall the same code | Same | No change |

Each of nine comparisons had eight candidate facts. They were the two
called functions, library, binary, coefficient, unused export, unused
package function and an unchanged function from `rhoEstimate`. A change
means different implementation, location or value on the executed path,
even when the output stays the same. We checked both endpoints, their
request identities and the full child chain. We scored the latest pair
after each run. The final view retains eight pairs and marks truncation,
so the first pair comes from the checkpoint at B.

| Build | Detected | Missed | False alarms | Correct negatives | Wrong caller |
| --- | ---: | ---: | ---: | ---: | ---: |
| Previous | 0 | 9 | 0 | 63 | No detections |
| Revised | 8 | 1 | 0 | 63 | 0 of 8 |

These totals include the first four pairs once. Replays are checks on
repeatability. Neither set of five blind judgments assigned a unique cause
without evidence. A change of syntax can leave the result unchanged. A
captured value can change it with identical syntax. All comparisons remain
partial, including the earlier unobserved read of a fixed hidden helper.

## Using the observation

For a trusted [managed request](../HEADLESS.md#execute-an-explicit-project)
choose public project directories and the exported R functions to observe.
This example watches the two calls without collecting settings.

```json
{
  "observeDependencies": {
    "publicSettings": [],
    "followRscript": true,
    "packages": [{
      "name": "rhoPulse",
      "libraries": ["r-library", "backup-lib"],
      "functions": ["calibrate", "term"]
    }]
  }
}
```

The [R component](https://github.com/YuLab-SMU/Rho-plugins/blob/b5c3eb358177cff97d4389f707adf69cffc88982/plugins/r/README.md#comparing-code-at-one-package-version)
traces first entry to selected exports of newly loaded packages. The
request binds the selection to the runner. The reader checks the same
package, allowed library and call chain together. Old records retain
their original coverage. A missing side cannot establish a move.
The browser shows these differences in **Findings → Run comparisons**.
Open **Runtime observations** for each run. The script report remains
unknown. Output integrity and observation are separate facts.

A function digest covers its formal arguments and body. The observer
does not traverse the enclosing environment. It samples the same-named
loaded binary at load and first selected entry. This cannot establish
the routine called or the bytes in process memory. Tracing can affect
evaluation and timing. It is opt-in and can miss unselected code.

We checked for a random private setting name, its value and both digests
in the saved service, project and experiment files. None appeared.
The observations excluded absolute library paths and child settings.
Public selection names and ordinary script output remain visible.
The scan covers those probes, with no guarantee for arbitrary code.

## Handoff and remaining work

The simulated reviewer distinguished all four changes after the fix and
had distinguished none before it. Reported ease rose from 3 to 6 out of
7 with guided commands. The reviewer still compared records manually.
Browser checks covered historical versions, a changed output, connection
failure, retry and widths from 390 to 1440 pixels. No person took part.

The next test should hold both function and binary digests fixed. Vary
one public package data resource at a time. Check whether a collaborator
can distinguish a consumed value from nearby unused data without
serializing a namespace or exposing private values.
