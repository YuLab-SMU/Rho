import { metadata, storesMetadata } from '../storage/metadata.js';
import { MCP_SESSION_WHERE } from '../external-work.js';
import { requireThat } from '@rho-workspace/plugin-contracts';
import type { Principal, Project } from '../state.js';
import type { PreparedRestore, Workspace } from '../workspace.js';
import type { Conversations } from '../conversations.js';
import type { RuntimeHosts } from '../runtime-hosts.js';
import type { WorkLayersService } from '../graph/service.js';
import { readColdManagedOperations } from '../graph/service.js';
import type { ProjectWriteBarrier } from '../project-write-barrier.js';
import type { VisualLensService } from '../visual/index.js';
import {
  acquireRestoreLock,
  diffDiskSamples,
  sampleProjectDisk,
  stashPreRestoreArtifacts,
  type RestoreJournalRecord,
} from '../restore-guard.js';

export const DEFAULT_RESTORE_QUIESCENT_MS = 15_000;

export interface RestoreExternalSession {
  id: string;
  producer: string;
  sessionId: string;
  title?: string;
  state: string;
  lastAt: string;
  where?: string;
  open?: { where: string; since?: string; pid?: number } | null;
  conversationId?: string;
}

export interface RestoreActivityEntry {
  principal: string;
  method: string;
  at: string;
  outcome: string;
}

export interface RestoreExternalAcpSession {
  id: string;
  agent: string;
  sessionId?: string | null;
  connected: boolean;
  heartbeatAt: string;
}

export interface WorkspaceRestoreContext {
  project: Project;
  principal: Principal;
  stateDir: string;
  limits: { stopWaitMs: number; commandsRead: number; quiescentWindowMs?: number };
  workspace: Workspace;
  conversations: Conversations;
  hosts: RuntimeHosts;
  barrier: ProjectWriteBarrier;
  workGraph: Pick<WorkLayersService, 'invalidate'>;
  visualLens?: VisualLensService;
  tornRestores: Map<string, RestoreJournalRecord>;
  isReadOnlyMethod: (method: string) => boolean;
  runningIn: (p: Project, commandsRead: number) => Promise<{
    conversations: Array<{ conversationId: string; turnId: string }>;
    sessions: Array<{ sessionId: string; language: 'r' | 'python'; notebook?: string; state: string }>;
    terminals: Array<{ terminalId: string }>;
    commands: Array<{ commandId: string }>;
  }>;
  agentSessions?: (p: Project) => Promise<{ sessions: RestoreExternalSession[] }>;
  projectActivity?: (p: Project) => Promise<{ entries: RestoreActivityEntry[] }>;
  readExternalAcp?: (p: Project) => { sessions: RestoreExternalAcpSession[] } | null;
  emit: (p: Project, type: string, subject: string) => Promise<void>;
}

export async function handleWorkspaceRestore(ctx: WorkspaceRestoreContext, b: any) {
  const {
    project: p,
    principal,
    stateDir,
    limits,
    workspace,
    conversations,
    hosts,
    barrier,
    workGraph,
    visualLens,
    tornRestores,
    isReadOnlyMethod,
    runningIn,
    agentSessions,
    projectActivity,
    readExternalAcp,
    emit,
  } = ctx;

  const quiescentWindowMs = typeof b.quiescentWindowMs === 'number'
    ? b.quiescentWindowMs
    : (limits.quiescentWindowMs ?? DEFAULT_RESTORE_QUIESCENT_MS);

  const releaseRestoreLock = await acquireRestoreLock(stateDir, p.id);
  try {
    // Strictly ordered:
    //   Phase 0 (inside workspace.restore): pure read-only archive/SHA-256/schema/quota preflight
    //     BEFORE touching or stopping any runtime.
    //   Phase 1A (beforeApply): 5 mechanical concurrency & dirty-state hard gates (G1–G5).
    //   Phase 1B (beforeApply): reset/align kernels, sessions, checkpoints & stashed buffers +
    //     TOCTOU quiescence re-verification.
    //   Phase 2 (inside workspace.restore): durable journal + idempotent snapshot replacement.
    const result = await workspace.restore(b.source, principal.id, {
      stateDir,
      dirtyDocumentsPolicy: b.dirtyDocumentsPolicy,
      beforeApply: async (prepared: PreparedRestore) => {
        const nowMs = Date.now();
        const nextEpoch = barrier.epoch(p.id) + 1;
        const restoreId = `epoch-${nextEpoch}-${nowMs}`;

        // Drain any in-flight bypassed mutating dispatches (e.g. kernel.* / console.terminal.*)
        // briefly before inspecting active state; anything still running becomes a G4 blocker.
        await barrier.drainPrefix('conv:' + p.id);
        const drainedInFlight = await barrier.drainInFlight(p.id, Math.min(limits.stopWaitMs, 1_500));
        const inFlightWriters = drainedInFlight ? 0 : barrier.inFlightCount(p.id);

        // --- Gate G1 (Hard, non-overridable): External active sessions, orphans & pending Core ops ---
        const externalList = agentSessions ? (await agentSessions(p).catch(() => ({ sessions: [] }))).sessions : [];
        // MCP-projected entries represent short-lived CLI/RPC calls unless `open` confirms a live persistent MCP connection;
        // recent completed RPC mutations are enforced by Gate G2 (`recent_external_write`), not a hard Gate G1 lock.
        const heldExternalSessions = externalList.filter(s =>
          Boolean(s.open) || (!s.conversationId && s.where !== MCP_SESSION_WHERE && s.state === 'running'),
        );
        const connectedExternalAcp = (readExternalAcp?.(p)?.sessions ?? []).filter(
          s => s.connected || (Number.isFinite(Date.parse(s.heartbeatAt)) && nowMs - Date.parse(s.heartbeatAt) < Math.max(quiescentWindowMs, 15_000)),
        );
        const livingOrphans = await conversations.livingOrphans(p).catch(() => []);
        const pendingManagedOps = await readColdManagedOperations(p.root, undefined, metadata(p));

        if (heldExternalSessions.length || connectedExternalAcp.length || livingOrphans.length || pendingManagedOps.length) {
          const parts: string[] = [];
          if (heldExternalSessions.length) {
            parts.push(`${heldExternalSessions.length} active external session lock(s) (${heldExternalSessions.slice(0, 3).map(s => `${s.producer}${s.open?.where ? ` in ${s.open.where}` : ''}`).join(', ')})`);
          }
          if (connectedExternalAcp.length) parts.push(`${connectedExternalAcp.length} connected external ACP relay(s)`);
          if (livingOrphans.length) parts.push(`${livingOrphans.length} surviving orphan Agent process(es) (PID ${livingOrphans.map(o => o.pid).join(', ')})`);
          if (pendingManagedOps.length) parts.push(`${pendingManagedOps.length} unsettled Core managed operation(s) (${pendingManagedOps.slice(0, 3).map(o => o.operationId).join(', ')})`);
          requireThat(false, 'conflict',
            `Workspace restore refused while external or unmanaged work is active: ${parts.join('; ')}. Close external sessions or let unsettled runs finish before restoring.`,
            {
              reason: 'external_session_active',
              overridable: false,
              blockers: {
                externalSessions: heldExternalSessions.map(s => ({ id: s.id, producer: s.producer, sessionId: s.sessionId, state: s.state, open: s.open ?? null })),
                externalAcp: connectedExternalAcp.map(s => ({ id: s.id, agent: s.agent, connected: s.connected, heartbeatAt: s.heartbeatAt })),
                orphanAgents: livingOrphans,
                managedOperations: pendingManagedOps.map(o => ({ operationId: o.operationId, execution: o.execution, delivery: o.delivery })),
              },
            });
        }

        // --- Gate G2: Recent external Agent writes (MCP mutations + active external disk writes) ---
        const diskBefore = await sampleProjectDisk(p.root, b.source);
        if (quiescentWindowMs > 0) {
          const activityEntries = projectActivity ? (await projectActivity(p).catch(() => ({ entries: [] }))).entries : [];
          const recentExternalCalls = activityEntries.filter(e =>
            e.principal.startsWith('agent:')
            && e.outcome === 'returned'
            && !isReadOnlyMethod(e.method)
            && Number.isFinite(Date.parse(e.at))
            && nowMs - Date.parse(e.at) < quiescentWindowMs,
          );
          const recentExternalSessions = externalList.filter(s =>
            !s.conversationId
            && Number.isFinite(Date.parse(s.lastAt))
            && nowMs - Date.parse(s.lastAt) < quiescentWindowMs,
          );
          const recentlyModifiedFiles: string[] = [];
          for (const [rel, entry] of diskBefore.files) {
            if (nowMs - entry.mtimeMs < quiescentWindowMs) recentlyModifiedFiles.push(rel);
          }
          const hasRecentExternalWrite = recentExternalCalls.length > 0 || recentExternalSessions.length > 0;
          if (hasRecentExternalWrite && b.allowRecentDiskWrites !== true) {
            requireThat(false, 'conflict',
              `Workspace restore refused because an external Agent wrote to this project within the last ${Math.round(quiescentWindowMs / 1000)} s. Wait for external writes to settle, or retry with allowRecentDiskWrites: true once confirmed idle.`,
              {
                reason: 'recent_external_write',
                action: 'allowRecentDiskWrites',
                quiescentWindowMs,
                recentExternalCalls: recentExternalCalls.slice(-8),
                recentExternalSessions: recentExternalSessions.slice(0, 5).map(s => ({ id: s.id, producer: s.producer, lastAt: s.lastAt })),
                recentlyModifiedFiles: recentlyModifiedFiles.slice(0, 20),
              });
          }
        }

        // --- Gate G3: Unsaved dirty Documents buffers, pendingSave or external disk divergence ---
        const dirty = await workspace.inspectDirtyDocuments(prepared.workspace.documents ?? []);
        if (dirty.blockers.length) {
          requireThat(b.dirtyDocumentsPolicy === 'stash-and-reset', 'conflict',
            `Workspace restore refused while ${dirty.blockers.length} document(s) have unsaved changes or unacknowledged disk divergence (${dirty.blockers.map(d => d.path).join(', ')}). Save or reconcile them first, or retry with dirtyDocumentsPolicy: "stash-and-reset" to preserve a backup under ${metadata(p).rho}/pre-restore/ before restoring.`,
            {
              reason: 'dirty_documents_present',
              action: 'dirtyDocumentsPolicy',
              dirtyDocuments: dirty.blockers,
            });
        }

        // --- Gate G4 (Executing runtimes) & Gate G5 (Idle live runtimes + checkpoints) ---
        const found = await runningIn(p, limits.commandsRead);
        const verifyRemote = async () => {
          const ids = await hosts.unverifiedRemoteSessions(p);
          requireThat(!ids.length, 'conflict',
            'Workspace restore refused while remote Notebook sessions are unverified. Reconnect and confirm their state first.',
            { reason: 'remote_runtime_unverified', sessions: ids });
        };
        await verifyRemote();
        const liveLease = await hosts.hasLiveKernelLease(p);
        const kernelSnap = await hosts.readKernel(p, 50).catch(() => null);
        const kernelSessions = (kernelSnap?.sessions ?? []).filter((s: any) => s.state !== 'ended');
        const executingCells = (kernelSnap?.cells ?? []).filter((c: any) => c.state === 'running' || c.state === 'queued');
        const busySessions = kernelSessions.filter((s: any) => s.state === 'busy' || s.state === 'running');
        const activeAutoCheckpoints = (kernelSnap?.checkpoints ?? []).filter((c: any) => c.autoRestore);

        const executingCounts = {
          conversations: found.conversations.length,
          executingSessions: Math.max(busySessions.length, executingCells.length > 0 ? 1 : 0),
          executingCells: executingCells.length,
          commands: found.commands.length,
          inFlightWriters,
        };
        const hasExecuting = executingCounts.conversations > 0
          || executingCounts.executingSessions > 0
          || executingCounts.commands > 0
          || executingCounts.inFlightWriters > 0;

        if (hasExecuting) {
          const desc = [
            [executingCounts.conversations, 'Agent answering', 'Agents answering'],
            [executingCounts.executingSessions, 'executing Notebook kernel', 'executing Notebook kernels'],
            [executingCounts.commands, 'running command', 'running commands'],
            [executingCounts.inFlightWriters, 'in-flight runtime write', 'in-flight runtime writes'],
          ].filter(([n]) => n).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(', ');
          requireThat(b.interruptExecutingRuntimes === true, 'conflict',
            `Workspace restore refused while computations are actively executing: ${desc}. Let them finish or interrupt them first, or retry with interruptExecutingRuntimes: true.`,
            {
              reason: 'executing_runtime_active',
              action: 'interruptExecutingRuntimes',
              executing: executingCounts,
              cells: executingCells.map((c: any) => ({ cellId: c.cellId, language: c.language, state: c.state })),
            });
        }

        const countOf = (r: typeof found, lease: boolean) => ({
          conversations: r.conversations.length,
          sessions: Math.max(r.sessions.length, lease ? 1 : 0),
          terminals: r.terminals.length,
          commands: r.commands.length,
        });
        const describeRunning = (n: { conversations: number; sessions: number; terminals: number; commands: number }) =>
          [[n.conversations, 'Agent answering', 'Agents answering'], [n.sessions, 'live session', 'live sessions'], [n.terminals, 'terminal', 'terminals'], [n.commands, 'command', 'commands']]
            .filter(([count]) => count).map(([count, one, many]) => `${count} ${count === 1 ? one : many}`).join(', ');
        const activeCounts = countOf(found, liveLease);
        const activeSummary = describeRunning(activeCounts);
        if (activeSummary) {
          requireThat(b.stopLiveRuntimes === true || (hasExecuting && b.interruptExecutingRuntimes === true), 'conflict',
            `Workspace restore refused while live runtimes are active: ${activeSummary}. Stop them first, or retry workspace.restore with stopLiveRuntimes: true to align runtimes, archive pre-restore checkpoints, and restore.`,
            {
              reason: 'live_runtimes_active',
              running: activeCounts,
              sessions: found.sessions.map(s => ({ sessionId: s.sessionId, language: s.language, state: s.state })),
              action: 'stopLiveRuntimes',
            });
        }

        // --- Phase 1B: Strictly reset/align runtimes, checkpoints & dirty buffers BEFORE Phase 2 writes ---
        let preRestoreBackup: string | undefined;
        let clearedCheckpoints = 0;
        let stashedDocuments = 0;

        // 1. Stop Rho-owned active conversations, commands, terminals, and live Notebook kernels.
        if (activeSummary || activeAutoCheckpoints.length > 0) {
          for (const c of found.conversations) await conversations.stop(p, principal.id, c);
          const kernelHost = hosts.existingKernel(p.id) ?? (liveLease || activeAutoCheckpoints.length > 0 ? hosts.kernelFor(p) : undefined);
          if (kernelHost) {
            const sessionsToStop = found.sessions.length
              ? found.sessions
              : (await kernelHost.read(1).catch(() => ({ sessions: [] }))).sessions.filter(s => s.state !== 'ended');
            // Interrupt running cells first when explicitly authorized.
            for (const cell of executingCells) {
              await kernelHost.interrupt(cell.cellId, principal.id).catch(() => {});
            }
            // Save idle session state into a pre-restore checkpoint BEFORE quarantining checkpoints.
            const checkpointScopes = new Map<string, { language: 'r' | 'python'; notebook?: string }>();
            for (const cp of activeAutoCheckpoints) {
              if (cp.place) continue;
              const key = `${cp.language}:${cp.notebook ?? ''}`;
              checkpointScopes.set(key, { language: cp.language, ...(cp.notebook ? { notebook: cp.notebook } : {}) });
            }
            for (const s of sessionsToStop) {
              const key = `${s.language}:${s.notebook ?? ''}`;
              if (!kernelSessions.some(k => k.sessionId === s.sessionId && k.place)) checkpointScopes.set(key, { language: s.language, ...(s.notebook ? { notebook: s.notebook } : {}) });
              if (s.state === 'idle') {
                await kernelHost.checkpoint({ language: s.language, ...(s.notebook ? { notebook: s.notebook } : {}), purpose: 'Pre-restore archived snapshot' }, principal.id).catch(() => {});
              }
              // Stop with save: false so kernel stop does NOT recreate an active autoRestore checkpoint.
              await kernelHost.stop(s.sessionId, principal.id, { save: false }).catch(() => {});
            }
            clearedCheckpoints += await kernelHost.deactivateRemoteCheckpoints();
            // Quarantine pre-restore checkpoint files under `.rho/rho/pre-restore/<restoreId>/` and discard active slots.
            if (checkpointScopes.size > 0) {
              const stashed = await stashPreRestoreArtifacts(p.root, restoreId, {
                directory: metadata(p).rho,
                archiveSource: b.source,
                workspaceEpoch: nextEpoch,
                dirtyDocuments: dirty.records,
                checkpointDirs: ['.rho/plugins/kernel/checkpoints', '.rho/kernel/checkpoints'],
              });
              preRestoreBackup = stashed.backupRelativePath;
              stashedDocuments = stashed.stashedDocuments;
              for (const scope of checkpointScopes.values()) {
                await kernelHost.checkpoint({ ...scope, place: 'local', discard: true }, principal.id).catch(() => {});
                clearedCheckpoints++;
              }
            }
          }
          for (const t of found.terminals) hosts.existingTerminal(p.id)?.close(t.terminalId);
          for (const c of found.commands) await hosts.existingConsole(p.id)?.stop(c.commandId, principal.id).catch(() => {});

          const until = Date.now() + limits.stopWaitMs;
          let left = await runningIn(p, limits.commandsRead);
          let leftLease = await hosts.hasLiveKernelLease(p);
          while ((describeRunning(countOf(left, leftLease)) || barrier.inFlightCount(p.id) > 0) && Date.now() < until) {
            await new Promise(resolve => setTimeout(resolve, 100));
            left = await runningIn(p, limits.commandsRead);
            leftLease = await hosts.hasLiveKernelLease(p);
          }
          const remainingSummary = describeRunning(countOf(left, leftLease));
          requireThat(!remainingSummary && barrier.inFlightCount(p.id) === 0, 'conflict',
            `Workspace restore did not start: ${remainingSummary || `${barrier.inFlightCount(p.id)} in-flight write(s)`} had not ended ${Math.round(limits.stopWaitMs / 1000)} s after being stopped.`,
            { reason: 'live_runtimes_active', running: countOf(left, leftLease), inFlightWriters: barrier.inFlightCount(p.id) });
        }

        // 2. Release idle conversation ACP drivers so no driver holds pre-restore working-tree state.
        await conversations.release(p.id).catch(() => {});
        await barrier.drainPrefix('conv:' + p.id);

        // 3. Stash and reset dirty document buffers (if not already stashed above with checkpoints).
        if (dirty.records.length) {
          if (!preRestoreBackup) {
            const stashed = await stashPreRestoreArtifacts(p.root, restoreId, {
              directory: metadata(p).rho,
              archiveSource: b.source,
              workspaceEpoch: nextEpoch,
              dirtyDocuments: dirty.records,
            });
            preRestoreBackup = stashed.backupRelativePath;
            stashedDocuments = stashed.stashedDocuments;
          }
          await workspace.resetStashedDocumentBuffers(dirty.blockers.map(d => d.documentId));
        }

        // 4. TOCTOU quiescence double-check right before Phase 2 snapshot writes begin.
        await verifyRemote();
        const diskAfterReset = await sampleProjectDisk(p.root, b.source);
        const concurrentMutations = diffDiskSamples(diskBefore, diskAfterReset);
        requireThat(concurrentMutations.length === 0, 'conflict',
          `Workspace restore aborted before writing snapshots because project files changed concurrently on disk: ${concurrentMutations.slice(0, 5).join(', ')}.`,
          {
            reason: 'concurrent_disk_mutation',
            files: concurrentMutations.slice(0, 32),
          });

        return {
          workspaceEpoch: nextEpoch,
          ...(preRestoreBackup ? { preRestoreBackup } : {}),
          ...(clearedCheckpoints > 0 ? { clearedCheckpoints } : {}),
          ...(stashedDocuments > 0 ? { stashedDocuments } : {}),
        };
      },
    });

    barrier.commitRestoreEpoch(p.id);
    tornRestores.delete(p.id);
    workGraph.invalidate(p.id);
    visualLens?.clearProject(p.id);
    if (!storesMetadata(p)) await emit(p, 'workspace.restored', p.id);
    return result;
  } finally {
    await releaseRestoreLock();
  }
}
