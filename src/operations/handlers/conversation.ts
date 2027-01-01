import { printedParts } from '../../cell-output.js';
import { randomUUID } from 'node:crypto';
import { requireThat } from '@rho-workspace/plugin-contracts';
import { localBrowserId } from '../../browser-access.js';
import { hasLoggedHandoffReceipt, packExternalContinuation } from '../../conversations.js';
import { appendCoordinationEvent, type HandoffReceipt, type HandoffStatus } from '../../graph/coordination-store.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

function handoffNoteText(b: any): string | null {
  const raw = b?.prompt ?? b?.text;
  return raw ? String(raw).slice(0, 180) : null;
}

function handoffRelPath(b: any): string | undefined {
  const raw = typeof b?.uiContext?.path === 'string' ? b.uiContext.path.trim().replace(/\\/g, '/').replace(/^\.\//, '') : '';
  return raw || undefined;
}

async function recordHandoff(
  projectRoot: string,
  callerId: string,
  fields: Omit<HandoffReceipt, 'kind' | 'id' | 'at' | 'callerId'>,
): Promise<void> {
  const receipt: HandoffReceipt = {
    kind: 'handoff',
    id: 'ho_' + randomUUID().slice(0, 12),
    at: new Date().toISOString(),
    callerId,
    ...fields,
  };
  await appendCoordinationEvent(projectRoot, receipt).catch(() => {});
}

function fallbackWhereOf(producer: string): string {
  if (producer === 'dsh') return 'DeepSeek Harness';
  if (producer === 'opencode') return 'OpenCode';
  if (producer === 'antigravity') return 'Antigravity';
  return 'another window';
}

function unavailableNativeMessage(producer: string): string {
  if (producer === 'dsh') {
    return 'Rho continues DeepSeek Harness sessions through Harness\'s ACP command. Add DeepSeek Harness under Agents in Rho, or continue a copy with mode: "context-fork". Nothing was sent.';
  }
  if (producer === 'antigravity') {
    return 'Native Antigravity ACP continuation requires the `agy` CLI (`agy acp`). Install `agy`, or continue a copy in Rho with mode: "context-fork". Nothing was sent.';
  }
  if (producer === 'opencode') {
    return 'Native OpenCode ACP continuation requires the `opencode` CLI (`opencode acp`). Install `opencode`, or continue a copy in Rho with mode: "context-fork". Nothing was sent.';
  }
  return 'Rho cannot natively continue this Agent\'s sessions. Continue a copy with mode: "context-fork". Nothing was sent.';
}

async function startContinueWithReceipt(
  service: ServicePorts,
  p: ProjectCall['p'],
  principalId: string,
  b: any,
  listed: any,
  payload: any,
): Promise<unknown> {
  const noteText = handoffNoteText(b);
  const relPath = handoffRelPath(b);
  try {
    const res = await service.conversations.start(p, principalId, payload);
    const startedConvId = (res as any)?.conversation?.conversationId ?? null;
    const startedAgent = (res as any)?.conversation?.client ?? listed.producer;
    await recordHandoff(p.root, principalId, {
      sourceKind: 'conversation-continue',
      sourceRef: b.changeId || listed.id,
      ...(relPath ? { path: relPath } : {}),
      targetSessionId: listed.id,
      ...(listed.conversationId ? { targetConversationId: listed.conversationId } : {}),
      targetAgent: listed.producer,
      status: 'accepted',
      heldBy: listed.open?.where ?? null,
      reroutedToConversationId: startedConvId,
      ...(startedConvId ? { reroutedToSessionId: startedConvId } : {}),
      reroutedToAgent: startedAgent,
      noteText,
    });
    return res;
  } catch (err: any) {
    if (!hasLoggedHandoffReceipt(err) && (err?.kind === 'condition' || err?.kind === 'conflict' || err?.kind === 'busy' || err?.kind === 'unavailable')) {
      const heldBy = err?.details?.heldBy ?? listed.open?.where ?? null;
      const status: HandoffStatus = heldBy || listed.open || err?.kind === 'busy' ? 'busy_held' : 'failed';
      await recordHandoff(p.root, principalId, {
        sourceKind: 'conversation-continue',
        sourceRef: b.changeId || listed.id,
        ...(relPath ? { path: relPath } : {}),
        targetSessionId: listed.id,
        ...(listed.conversationId ? { targetConversationId: listed.conversationId } : {}),
        targetAgent: listed.producer,
        status,
        heldBy,
        reason: typeof err?.message === 'string' ? err.message : String(err),
        noteText,
      });
    }
    throw err;
  }
}

async function startContextFork(
  service: ServicePorts,
  p: ProjectCall['p'],
  principalId: string,
  b: any,
  listed: any,
  fallbackWhere: string,
): Promise<unknown> {
  const read = await service.readAgentSession(p, listed, { session: listed.id, limit: 40 }).catch(() => null);
  const contextSeed = packExternalContinuation(
    read ? { session: { ...read.session, ...listed }, turns: read.turns } : { session: listed, turns: [] },
    service.conversations.limits,
  );
  const autoTarget =
    b.backend === 'acp:opencode'
      ? await service.conversations.acpBackendForProducer('opencode')
      : b.backend === 'acp:antigravity'
        ? await service.conversations.acpBackendForProducer('antigravity')
        : null;
  return startContinueWithReceipt(service, p, principalId, b, listed, {
    ...b,
    continue: {
      producer: listed.producer as 'claude-code' | 'codex' | 'dsh' | 'opencode' | 'antigravity',
      sessionId: listed.sessionId,
      externalId: listed.id,
      title: listed.title,
      where: listed.where ?? fallbackWhere,
      copy: true,
      mode: 'context-fork',
      ...(b.backend ? { backend: b.backend } : {}),
      ...(autoTarget?.command ? { command: autoTarget.command } : {}),
      contextSeed,
    },
  });
}

async function continueExternalSession(
  service: ServicePorts,
  p: ProjectCall['p'],
  principalId: string,
  b: any,
): Promise<unknown> {
  const listed = (await service.agentSessions(p)).sessions.find((s) => s.id === b.continue.session);
  requireThat(listed, 'not_found', 'That Agent session is not in this project. Nothing was sent.');
  const mode: 'native' | 'context-fork' = b.continue.mode === 'context-fork' ? 'context-fork' : 'native';
  const fallbackWhere = fallbackWhereOf(listed.producer);
  if (mode === 'context-fork') return startContextFork(service, p, principalId, b, listed, fallbackWhere);

  const noteText = handoffNoteText(b);
  const relPath = handoffRelPath(b);
  const recordBlocked = (status: HandoffStatus, reason: string, heldBy = listed.open?.where ?? null) =>
    recordHandoff(p.root, principalId, {
      sourceKind: 'conversation-continue',
      sourceRef: b.changeId || listed.id,
      ...(relPath ? { path: relPath } : {}),
      targetSessionId: listed.id,
      ...(listed.conversationId ? { targetConversationId: listed.conversationId } : {}),
      targetAgent: listed.producer,
      status,
      heldBy,
      reason,
      noteText,
    });

  if (!listed.continueWith) {
    const msg = unavailableNativeMessage(listed.producer);
    await recordBlocked(listed.open ? 'busy_held' : 'failed', msg);
    requireThat(false, 'condition', msg);
  }
  if (listed.conversationId && !b.continue.copy) {
    const msg = 'This session already continues as a conversation here. Open it to send your message.';
    await recordBlocked(listed.open ? 'busy_held' : 'failed', msg);
    requireThat(false, 'conflict', msg);
  }
  if (b.continue.copy && listed.producer === 'dsh') {
    const msg = 'DeepSeek Harness cannot natively fork a session. Continue it in place once it is not answering, or use mode: "context-fork". Nothing was sent.';
    await recordBlocked(listed.open ? 'busy_held' : 'failed', msg);
    requireThat(false, 'condition', msg);
  }
  if (listed.open && !b.continue.copy && (listed.producer === 'dsh' || listed.producer === 'opencode' || listed.producer === 'antigravity')) {
    const holder = listed.open?.where ?? fallbackWhere;
    const msg = `${holder} is active in this session now. Wait until it finishes, or continue a copy. Nothing was sent.`;
    await recordBlocked('busy_held', msg, holder);
    requireThat(false, 'condition', msg, { heldBy: holder });
  }

  const producerTarget =
    listed.producer === 'dsh' || listed.producer === 'opencode' || listed.producer === 'antigravity'
      ? await service.conversations.acpBackendForProducer(listed.producer)
      : null;
  return startContinueWithReceipt(service, p, principalId, b, listed, {
    ...b,
    continue: {
      producer: listed.producer as 'claude-code' | 'codex' | 'dsh' | 'opencode' | 'antigravity',
      sessionId: listed.sessionId,
      externalId: listed.id,
      title: listed.title,
      where: listed.where ?? fallbackWhere,
      copy: !!b.continue.copy,
      mode: 'native',
      backend: listed.continueWith as any,
      ...(producerTarget?.command ? { command: producerTarget.command } : {}),
    },
  });
}

export async function conversationRead(this: ServicePorts, { principal, b, p, owners }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  return this.conversations.read(p, b, owners.documents);
}

export async function conversationPermission(this: ServicePorts, { principal, b, p }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  return this.conversations.permission(p, principal.id, b);
}

export async function conversationStop(this: ServicePorts, { principal, b, p }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  return this.conversations.stop(p, principal.id, b);
}

export async function conversationDecide(this: ServicePorts, { principal, b, p, owners }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  return this.conversations.decide(p, principal.id, b, owners.documents);
}

export async function conversationList(this: ServicePorts, { principal, b, p }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  return { conversations: await this.conversations.list(p, b) };
}

export async function conversationTrash(this: ServicePorts, { principal, b, p }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  return this.conversations.trash(p, principal.id, b);
}

export async function conversationRestore(this: ServicePorts, { principal, b, p }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  return this.conversations.restore(p, b);
}

export async function conversationDelete(this: ServicePorts, { principal, b, p }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  return this.conversations.delete(p, principal.id, b);
}

export async function conversationSettingsRead(this: ServicePorts, { principal }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  return this.conversations.settings();
}

export async function conversationStart(this: ServicePorts, { principal, b, p }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  this.plugins.need('agent');
  if (b.continue) return continueExternalSession(this, p, principal.id, b);
  return this.conversations.start(p, principal.id, b);
}

export async function conversationSend(this: ServicePorts, { principal, b, p }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  this.plugins.need('agent');
  // Guard concurrent external activity on Harness, OpenCode and Antigravity sessions.
  const listed = (await this.agentSessions(p)).sessions.find(
    (s) => s.conversationId === b.conversationId && (s.producer === 'dsh' || s.producer === 'opencode' || s.producer === 'antigravity'),
  );
  const noteText = handoffNoteText(b);
  const relPath = handoffRelPath(b);
  if (listed?.open) {
    const holder = listed.open.where;
    const msg = `${holder ?? 'Another window'} is answering in this session now. Send once that turn ends. Nothing was sent.`;
    await recordHandoff(p.root, principal.id, {
      sourceKind: 'conversation-send',
      sourceRef: b.changeId || b.conversationId,
      ...(relPath ? { path: relPath } : {}),
      targetConversationId: b.conversationId,
      targetSessionId: listed.id,
      targetAgent: listed.producer,
      status: 'busy_held',
      heldBy: holder ?? null,
      reason: msg,
      noteText,
    });
    requireThat(false, 'condition', msg, { heldBy: holder ?? null });
  }
  try {
    return await this.conversations.send(p, principal.id, b);
  } catch (err: any) {
    const isBusyKind = err?.kind === 'condition' || err?.kind === 'conflict' || err?.kind === 'busy';
    const isIdempotentMismatch = typeof err?.message === 'string' && err.message.includes('request identity already sent');
    if (isBusyKind && !isIdempotentMismatch && !hasLoggedHandoffReceipt(err)) {
      await recordHandoff(p.root, principal.id, {
        sourceKind: 'conversation-send',
        sourceRef: b.changeId || b.conversationId,
        ...(relPath ? { path: relPath } : {}),
        targetConversationId: b.conversationId,
        ...(listed?.id ? { targetSessionId: listed.id } : {}),
        targetAgent: listed?.producer ?? 'agent',
        status: 'busy_held',
        heldBy: err?.details?.heldBy ?? null,
        reason: typeof err?.message === 'string' ? err.message : String(err),
        noteText,
      });
    }
    throw err;
  }
}

export async function conversationConfigure(this: ServicePorts, { principal, b, p }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  this.plugins.need('agent');
  return this.conversations.configure(p, principal.id, b);
}

export async function conversationSettingsUpdate(this: ServicePorts, { principal, b }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  this.plugins.need('agent');
  return this.conversations.updateSettings(b);
}

export async function conversationSettingsCheck(this: ServicePorts, { principal, b, p }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  this.plugins.need('agent');
  return this.conversations.check(p, b);
}

export async function conversationAgentsAdd(this: ServicePorts, { principal, b, p }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  this.plugins.need('agent');
  return this.conversations.addAgent(p, b);
}

export async function conversationAgentsRemove(this: ServicePorts, { principal, b }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.',
  );
  this.plugins.need('agent');
  return this.conversations.removeAgent(b);
}

export async function conversationCode(this: ServicePorts, { principal, b, p }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId || principal.id === 'operator',
    'unauthorized',
    'Inline AI code generation belongs to the person at this machine. Open Rho in a browser on this machine.',
  );
  this.plugins.need('agent');
  let context: import('../../conversation/code.js').CodeAssistContext | undefined;
  if (this.plugins.availableIds().includes('kernel')) {
    const read = await this.hosts.readKernel(p, 24).catch(() => null);
    if (read) {
      const nb = typeof b.notebook === 'string' && b.notebook ? b.notebook : null;
      const lang = b.language === 'python' ? 'python' : 'r';
      const sessions = (read.sessions ?? []).filter((s: any) => s.language === lang && (s.notebook ?? null) === nb);
      const latestSession = sessions.sort((a: any, c: any) => String(c.startedAt ?? '').localeCompare(String(a.startedAt ?? '')))[0];
      const liveVars = latestSession && latestSession.state !== 'ended'
        ? (latestSession.variables ?? [])
        : ((read.checkpoints ?? [])
            .filter((cp: any) => cp.language === lang && (cp.notebook ?? null) === nb)
            .sort((a: any, c: any) => String(c.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))[0]?.variables ?? []);
      const recentCells = (read.cells ?? [])
        .filter((cell: any) => cell.language === lang && (cell.notebook ?? null) === nb)
        .slice(-5)
        .map((cell: any) => {
          const outs = Array.isArray(cell.outputs) ? cell.outputs : [];
          const errOut = outs.findLast((o: any) => o.kind === 'error' && o.text)?.text;
          const stdOut = printedParts({ ...cell, outputs: outs }, true).join('\n').trim();
          return {
            number: Number(cell.number ?? 0),
            purpose: typeof cell.purpose === 'string' ? cell.purpose : null,
            code: String(cell.code ?? ''),
            state: String(cell.state ?? 'done'),
            ...(stdOut ? { output: stdOut } : {}),
            ...(errOut || cell.problem ? { error: String(errOut ?? cell.problem) } : {}),
          };
        });
      context = {
        variables: liveVars.slice(0, 24).map((v: any) => ({
          name: String(v.name ?? ''),
          type: String(v.type ?? ''),
          ...(v.size ? { size: String(v.size) } : {}),
          ...(v.summary ? { summary: String(v.summary) } : {}),
        })).filter((v: any) => v.name),
        recentCells,
      };
    }
  }
  return this.conversations.code(p, {
    mode: b.mode,
    language: b.language,
    intent: b.intent,
    currentCode: b.currentCode,
    notebook: b.notebook,
    backend: b.backend,
    locale: b.locale,
    context,
  });
}
