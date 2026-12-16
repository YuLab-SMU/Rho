# Recursive conversation branches

Rho conversations can branch from a settled message. Each child is a separate Rho conversation with a new native Agent session. A child can create further children, so one research question can be split into recursively linked lines of work while each line retains its own history.

## Start a branch

1. Open a Rho conversation and expand **Research branches**.
2. Select a completed, failed, or stopped message as the branch point.
3. Enter a focused branch goal and create the child conversation.
4. Work in the child conversation. Rho creates `research/branches/<conversation-id>/` for that branch's outputs.

The saved context snapshot includes the root research goal, the parent branch goal, the selected parent's conversation history through the chosen message, the ancestor snapshot that message used, and current accepted results known at the time. Its content and hash are shown in the branch panel. Later parent messages do not change an existing snapshot.

## Update inherited context

When the parent has a newer settled message, the child panel shows that a newer snapshot is available. Choose **Sync latest parent context** to record it. The new snapshot applies to future child messages. Earlier child messages keep the snapshot hashes they already used; Rho does not rewrite their history or restart their Agent session.

A branch can keep up to 16 snapshots and reach 32 levels of depth. A parent retains up to 64 result handoffs.

## Return work for review

In the child conversation, choose a settled source message, summarize the result, and optionally list project-relative result paths. Rho records each listed file's SHA-256 hash and size in the parent's inbox. It does not copy the files; they remain in the shared project folder. A handoff can list up to eight regular files, each at most 8 MiB.

Open the parent conversation to review its inbox. The parent can accept the result or request changes with a review note. Acceptance records the person's review decision; it is not a scientific validity check. It does not start the parent Agent automatically. A current accepted summary and its file references are added to the context of the parent's next message, and Rho records which handoffs were included or excluded.

Rho marks a handoff stale if its selected child message changes, the child has a newer message, or a referenced file is missing, unreadable, or has a different hash. A stale handoff cannot be accepted or included in future parent context; submit an updated result from the child.

## Shared resources and limits

Conversation history and Agent session identity are separate per branch. Project files, permissions, and live Notebook sessions remain shared. Rho creates a branch output directory but does not create a separate project or Notebook. Keep branch outputs in that directory, and use a separately managed Notebook or project when a computation needs isolated runtime state.

Inherited context is bounded to 16,000 UTF-8 bytes per snapshot. It records historical text and provenance; it grants no additional tools or permissions. File references carry path, size, and SHA-256 identity, not embedded copies of file contents. The Agent still reads project files under the existing project and Agent access.

These limits bound retained metadata and context; they do not establish that a branch result is reproducible or scientifically valid. Review the source message, current files, analysis code, and domain evidence before using a result in the main research line.
