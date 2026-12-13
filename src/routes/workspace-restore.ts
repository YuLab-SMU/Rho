import { requireThat } from '@rho-workspace/plugin-contracts';
import type { Principal, Project } from '../state.js';
import type { Workspace } from '../workspace.js';
import type { Conversations } from '../conversations.js';
import type { RuntimeHosts } from '../runtime-hosts.js';
import type { WorkLayersService } from '../graph/service.js';
import type { ProjectWriteBarrier } from '../project-write-barrier.js';
import { acquireRestoreLock, type RestoreJournalRecord } from '../restore-guard.js';

export interface WorkspaceRestoreContext {
  project: Project;
  principal: Principal;
  stateDir: string;
  limits: { stopWaitMs: number; commandsRead: number };
  workspace: Workspace;
  conversations: Conversations;
  hosts: RuntimeHosts;
  barrier: ProjectWriteBarrier;
  workGraph: WorkLayersService;
  tornRestores: Map<string, RestoreJournalRecord>;
  runningIn: (p: Project, commandsRead: number) => Promise<{
    conversations: Array<{ conversationId: string; turnId: string }>;
    sessions: Array<{ sessionId: string; language: 'r' | 'python'; notebook?: string; state: string }>;
    terminals: Array<{ terminalId: string }>;
    commands: Array<{ commandId: string }>;
  }>;
  emit: (p: Project, type: string, subject: string) => Promise<void>;
}

export async function handleWorkspaceRestore(ctx: WorkspaceRestoreContext, b: any) {
  const { project: p, principal, stateDir, limits, workspace, conversations, hosts, barrier, workGraph, tornRestores, runningIn, emit } = ctx;
  const releaseRestoreLock = await acquireRestoreLock(stateDir, p.id);
  try {
    const found = await runningIn(p, limits.commandsRead);
    const liveLease = await hosts.hasLiveKernelLease(p);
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
      requireThat(b.stopLiveRuntimes === true, 'conflict',
        `Workspace restore refused while live runtimes are active: ${activeSummary}. Stop them first, or retry workspace.restore with stopLiveRuntimes: true to checkpoint idle sessions, stop live runtimes, and restore.`,
        {
          reason: 'live_runtimes_active',
          running: activeCounts,
          sessions: found.sessions.map(s => ({ sessionId: s.sessionId, language: s.language, state: s.state })),
          action: 'stopLiveRuntimes',
        });
      for (const c of found.conversations) await conversations.stop(p, principal.id, c);
      const kernelHost = hosts.existingKernel(p.id) ?? (liveLease ? hosts.kernelFor(p) : undefined);
      if (kernelHost) {
        const sessionsToStop = found.sessions.length
          ? found.sessions
          : (await kernelHost.read(1).catch(() => ({ sessions: [] }))).sessions.filter(s => s.state !== 'ended');
        for (const s of sessionsToStop) {
          if (s.state === 'idle') {
            await kernelHost.checkpoint({ language: s.language, ...(s.notebook ? { notebook: s.notebook } : {}), purpose: 'Before workspace restore' }, principal.id).catch(() => {});
          }
          await kernelHost.stop(s.sessionId, principal.id).catch(() => {});
        }
      }
      for (const t of found.terminals) hosts.existingTerminal(p.id)?.close(t.terminalId);
      for (const c of found.commands) await hosts.existingConsole(p.id)?.stop(c.commandId, principal.id).catch(() => {});
      const until = Date.now() + limits.stopWaitMs;
      let left = await runningIn(p, limits.commandsRead);
      let leftLease = await hosts.hasLiveKernelLease(p);
      while (describeRunning(countOf(left, leftLease)) && Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 100));
        left = await runningIn(p, limits.commandsRead);
        leftLease = await hosts.hasLiveKernelLease(p);
      }
      const remainingSummary = describeRunning(countOf(left, leftLease));
      requireThat(!remainingSummary, 'conflict',
        `Workspace restore did not start: ${remainingSummary} had not ended ${Math.round(limits.stopWaitMs / 1000)} s after being stopped.`,
        { reason: 'live_runtimes_active', running: countOf(left, leftLease) });
    }
    await barrier.drainPrefix('conv:' + p.id);
    const nextEpoch = barrier.epoch(p.id) + 1;
    const result = await workspace.restore(b.source, principal.id, { stateDir, workspaceEpoch: nextEpoch });
    barrier.commitRestoreEpoch(p.id);
    tornRestores.delete(p.id);
    workGraph.invalidate(p.id);
    await emit(p, 'workspace.restored', p.id);
    return result;
  } finally {
    await releaseRestoreLock();
  }
}
