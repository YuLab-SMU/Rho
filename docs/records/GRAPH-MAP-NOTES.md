# Agent notes on the Activity map

On December 26, 2026, the bike-share example showed three work lines and
34 steps. “When does the city need bikes?” led to the files and the finding
about two weekday peaks. The card left a practical question open. Did the
same pattern hold at individual stations?

## What changed

Select a work line, conversation group, message, activity or step and choose
**Ask Agent for a note**. Rho prepares a new message in the side panel.
Sending it uses the chosen Agent with its usual permissions. The message
asks it to read that branch with `rho_graph_read`, explain a result or choice
in the original question’s language, identify a remaining question and cite
specific work IDs. Opening the map alone starts no Agent.

The Inspector shows a draft with links back to those records. **Add to map**
saves the interpretation to the project’s `graph-notes.json` through the
shared Documents buffer. Each note keeps the target ID, a fingerprint of the
recorded branch, the source IDs, the Agent and available model name, the
reply time and the conversation and turn IDs. Saving a note does not verify
a finding. The normal side conversation remains in the activity history.

**Agent notes** lists drafts and saved notes. Turn off **Show on map** to
read the original graph. Removing a saved note leaves the conversation
available. Replay hides the layer. A changed or missing branch requires
review. This check covers the recorded branch and does not establish that
the files on disk are current or that the cited records support the wording.

## What we observed

A disposable copy ran in Chrome with a local Agent stand-in. The first
reply used JSON, which made the conversation hard to scan. The final
reply used a heading, a short explanation, a quoted question and linked
work IDs in the Inspector. Following the new conversation had shifted the
selected work out of sight. Keeping the original line in view and placing
the label above a wrapping card preserved the source text.

The browser run saved the draft, reloaded it, hid and restored the layer,
opened the cited original question and removed the note. An unrelated
file at the same path survived a save attempt. After the document was
repaired, **Reload** allowed the same draft to be saved again. This run
tested the interaction and storage. Real model compliance, interpretation
quality and usability with participants remain unevaluated.

## Bounds

`mapNoteLimits` in `src/graph/map-notes.ts` limits the browser’s work per
branch to 512 nodes and 262,144 characters of record data. Larger branches
need a smaller selection. A reply must fit 4,096 characters and cite one to
three nodes in the branch. An incomplete or mismatched reply stays out of
the saved layer. The shared document holds up to 128 notes and 262,144
characters. A limit, pending write or conflicting edit blocks replacement.
The current buffer and original conversation remain available.
