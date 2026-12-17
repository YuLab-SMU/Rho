# Codex continuation after a stale Windows writer file

Recorded: 2026-12-18. Scope: the local Windows Codex ACP continuation failure and
an explicitly selected Agent component patch.

## Observed failure and cause

A completed Codex conversation displayed “This session is open in Codex. Close it
there to continue here. Nothing was sent.” after Rho retired its idle Agent
connection. The native session had settled and its process had exited, but its
empty writer-lock file remained. An exclusive read-only open succeeded. The
previous Agent reader treated the file's existence as an active writer.

The continuation guard runs before prompt dispatch. This episode retained the
conversation and native-session identities, its two completed turns, and the
person's pending composer text. No manuscript instruction was dispatched during
diagnosis or verification.

## Component correction

The native-session reader in Rho-plugins owns the check. On Windows it batches the
project's existing Codex lock candidates into one hidden PowerShell process and
attempts an exclusive, read-only open of each file. A released handle is treated
as available even when its file persists. An occupied handle, denied access,
malformed response, unavailable probe, or five-second timeout retains the
conservative occupied status. UTF-8 JSON on stdin preserves Unicode and quoted
paths. The probe has a 64 KiB output cap and no ownership cache.

The reader never creates, rewrites or deletes a lock. Other platforms retain
their previous behavior. Native writer ownership still protects real concurrent
sessions. The change does not substitute a new native identity or replay a
message automatically.

## Explicit source selection

The normal component pin remains unchanged. The application carries a
[reviewed owner patch](../../patches/rho-plugins-codex-writer-lock.patch) and
[hash manifest](../../patches/rho-plugins-codex-writer-lock.json), based on Plugins
commit `6ff060c4acf1906e80d037491a56ea32baf5ed37`. The source correction was committed
locally in the component owner; that commit is not claimed as an upstream release.
The patch includes the Agent reader and its three Windows regressions, and
excludes the independent Markdown/Zotero override.

With the normal sibling component checkout and dependencies present, select and
check this correction explicitly from the Rho application directory:

```sh
node scripts/setup/apply-codex-writer-lock-patch.mjs
npm --prefix ../Rho-plugins run build --workspace plugins/agent
node --test ../Rho-plugins/test/codex-writer-lock.test.mjs
node --test scripts/checks/codex-idle-reconnect.mjs test/acp-conversations.test.mjs test/conversation-navigation.test.mjs test/conversation-branches.test.mjs
```

Use `npm.cmd` for npm commands in Windows PowerShell. The selection script checks
patch and input/output hashes, accepts an already applied matching patch, and
preserves unrelated working-tree and staged changes. It stops before applying
when the targeted input files differ from the reviewed base. The integration
check is opt-in because unmodified upstream components remain the default pin.

## Verification

- Agent component build passed; the three Windows ownership tests passed. They
  distinguish stale and absent files, an actually held handle followed by release,
  and a failed probe. They also check quoted/Unicode paths and unchanged lock
  contents and modification times.
- The selected application batch passed **20/20**. Its disposable fake ACP peer
  writes a native transcript and persistent empty lock, completes a first turn,
  retires the idle connection and accepts a second explicit message through
  `session/load`. It verifies unchanged conversation/native-session identities,
  exactly one `session/new`, one `session/load` and two prompt dispatches. The same
  batch checks ACP continuity, recursive conversations and navigation ancestry.
- Disposable clean-base installation passed with both LF and CRLF source files.
  A second selection was a verified no-op, expected output hashes matched, and an
  unrelated staged change remained unchanged in each fixture.
- The existing native-session suite passed 4/5. Its Antigravity Windows path
  decoding failure was reproduced against the unchanged component base. That
  unrelated failure remains outside this correction.

## Installed recovery and limits

The installed Agent reader received the same ownership check, with a backup and
before/after hashes retained locally. Only the Rho service was restarted after
confirming that project turns had settled and R kernels had ended. No user Codex,
Host, live Agent or R session was restarted.

The running service returned HTTP 200 and a healthy process report. Public
`conversation.read` retained the original conversation/native-session identities
and two completed turns. Public `agent.sessions.list` returned `open: null` for
the affected session. No native lock or research file was removed.

Another extension UI blocked control of the person's Chrome tab, so there is no
post-fix visual send acceptance for that live tab. The pending instruction was
left for the person to send. Service/API recovery and disposable continuation
were verified; a real manuscript request was not sent as a test. Existing title
editing, hover-close controls, research work tree, Zotero and manuscript code
were unchanged by this correction.
