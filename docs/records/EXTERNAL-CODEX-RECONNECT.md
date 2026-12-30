# External Codex in a shared Studio workspace

Updated 2026-12-30.

Can a person tell when an external Codex connects, what it is doing, and what survives a reconnect?

## What went wrong

Recent MCP calls used to count as work for 15 seconds. A layout read could make a completed session look busy again. The shell also counted grants that lacked a live connection. A delayed session poll could outlast a cell, and the workspace title could hide its purpose. The sidebar matched titles and software names, so a session and its recorded collaborator could occupy two rows after disconnect. Closing Agent Activity left a stale view in the address.

## What changed

The project rail, connection summary, session list and Studio use separate evidence for transport and work. The local browser receives the queued or running cell and its purpose from an existing kernel. An unexpired note claim or working task also counts. Passive reads remain in activity history. They leave a settled session's clock, cursor and outcome alone. A failed cell and a missing task outcome have distinct descriptions.

A workspace retains each participant's own last contribution. The sidebar and activity feed join sessions by identity. Several MCP connections using one grant share a participant. The Studio popover shows the individual live connection IDs and latest methods, up to the existing snapshot limit of 16. During inspection its footer overflowed on longer histories. The panel now scrolls within the available height.

Codex also reported an unavailable editor while Chrome displayed the script. The server had compared a package version to a capability descriptor version. It now checks the installed package and the requested component contract separately. Existing workspace receipts retain their original observations.

Rebuilding this fix alone left the old build ID unchanged because the entry points still imported the same modules. The service build now includes a digest of the emitted JavaScript modules in its identity. The build timestamp is excluded.

## What we observed

We used a source build of Rho 0.5.52, a disposable project with copies of a PCA plot, sample table and script, R, a real Chrome window controlled through Playwright, and external Codex CLI 0.172.0 processes. The first noninteractive client connected but its approval policy prevented tool use. It created no workspace. With automatic review enabled for the test process we observed the following sequence.

1. A grant alone showed no online Agent. The MCP handshake made Codex visible on Overview. Codex created a three-view Studio workspace. The sidebar showed its creator. Codex read all three entries as installed. We opened the plot, table and script in Chrome to verify rendering separately.
2. In one trial Codex supplied a workspace ID as a compute place. The service refused it before creating a cell. The old refusal label still said the cell ran. Refusals now name the attempted method and target. After checking the places and empty history, the same thread used the selected local place. A single R cell counted eight sample IDs, four KO and four WT. Studio showed the purpose while it ran. The connection remained visible when the cell finished, then ended when the process exited.
3. We marked the overlapping labels in the plot and used the external handoff button. The browser test captured the clipboard text locally and passed it to a resumed Codex thread. Codex read the anchor, claimed the note, inspected the plot and replied once. Its reply explained the two sample labels and linked back to Studio. The claim cleared and the question stayed open.
4. A read-only resume returned the same completed cell and one reply. Three concurrent clients using two grants appeared as two participants. The second collaborator edited the workspace purpose. After closing Agent Activity and reloading, the three original views and two collaborators remained.

This exercise covered a local source build and observed MCP operations. Work performed entirely outside Rho, unreported process state and the installed desktop build remain outside this evidence.

## Startup and upgrade checks

The [previous CI run](https://github.com/YuLab-SMU/Rho/actions/runs/52820099013) failed the startup check on three platforms and a grant upgrade check on Linux. We reproduced both failures locally. Computing a table difference now loads the CSV parser on demand. The upgrade fixture again uses the historical 111-method set, excluding the later `data.diff` operation. The production checks for complete legacy defaults and custom grants are unchanged.

## Handoff during editing

On [2212bb48](https://github.com/YuLab-SMU/Rho/actions/runs/52827314864), Windows and the documentation site passed. After a dependency download retry, Linux exposed a test that expected a named clipboard target after a single notebook read. We reproduced the timeout in Chrome. The composer correctly offered **Stick & copy** with no connected client. The updated test opens a real MCP connection while the draft remains on screen. **Copy for Codex** then appears with the original text intact. We checked the paste reminder, denied clipboard access and verified that neither action sent a message.

In a separate Chinese browser run, the external Codex CLI reported the same build ID as the source service. It observed three installed views and returned to the same finished cell and one reply. Restarting the isolated service also preserved the original English run's workspace, two participants, finished cell and reply.
