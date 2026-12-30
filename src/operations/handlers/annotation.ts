import { randomUUID } from 'node:crypto';
import { requireThat } from '@rho-workspace/plugin-contracts';
import { localBrowserId } from '../../browser-access.js';
import { appendCoordinationEvent, type HandoffReceipt, type HandoffStatus } from '../../graph/coordination-store.js';
import { collectWorkspaceReplyWarnings, syncWorkspaceReviewIndex } from '../../review-index.js';
import type { Principal } from '../../state.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

type HandoffReceiptFields = Omit<HandoffReceipt, 'kind' | 'id' | 'at' | 'callerId'>;

function annotationPathOf(thread: any): string | undefined {
  const raw = String(
    thread?.anchor?.path ??
      thread?.source?.path ??
      thread?.source?.source?.path ??
      thread?.source?.metadata?.path ??
      thread?.anchor?.figure?.path ??
      '',
  )
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .trim();
  if (!raw || raw === '.rho' || raw.startsWith('.rho/')) return undefined;
  return raw;
}

function annotationNoteTextOf(thread: any, fallback?: string): string | null {
  const raw =
    (typeof thread?.intent === 'string' && thread.intent.trim()) ||
    thread?.messages?.[0]?.draft?.text ||
    thread?.messages?.at(-1)?.draft?.text ||
    fallback ||
    '';
  const cleaned = String(raw).replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 180) : null;
}

function expiredClaimOf(thread: any, nowMs: number): any | null {
  if (!thread || thread.status === 'resolved' || !thread.claim || typeof thread.claim.expiresAt !== 'string') return null;
  const exp = Date.parse(thread.claim.expiresAt);
  if (!Number.isFinite(exp) || exp > nowMs) return null;
  const claimedAtMs = Date.parse(String(thread.claim.claimedAt ?? thread.claim.expiresAt));
  const messages = Array.isArray(thread.messages) ? thread.messages : [];
  const repliedAfter = messages.some(
    (m: any) => typeof m?.author === 'string' && m.author.startsWith('agent:') && Date.parse(String(m.at ?? '')) >= claimedAtMs,
  );
  return repliedAfter ? null : thread.claim;
}

function mapHandoffStatus(raw: unknown): HandoffStatus | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase();
  if (v === 'requested') return 'requested';
  if (v === 'claimed' || v === 'accepted' || v === 'resolved') return 'accepted';
  if (v === 'busy' || v === 'busy_held') return 'busy_held';
  if (v === 'offline') return 'offline';
  if (v === 'expired' || v === 'claim_expired') return 'claim_expired';
  if (v === 'superseded') return 'superseded';
  if (v === 'failed') return 'failed';
  return null;
}

function actorLabelOf(principal: Pick<Principal, 'id' | 'label' | 'client'>): string {
  return principal.label || principal.client?.name || principal.id;
}

function handoffIdentity(handoff: any): { sessionId?: string; conversationId?: string; agent: string } {
  const conversationId = typeof handoff?.targetConversationId === 'string' && handoff.targetConversationId ? handoff.targetConversationId : undefined;
  const sessionId = conversationId || (typeof handoff?.targetPrincipal === 'string' && handoff.targetPrincipal ? handoff.targetPrincipal : undefined);
  const agent = handoff?.targetLabel || handoff?.targetPrincipal || handoff?.targetChannel || 'agent';
  return { ...(sessionId ? { sessionId } : {}), ...(conversationId ? { conversationId } : {}), agent: String(agent) };
}

function handoffFieldUpdateReceipt(
  base: { sourceKind: 'sticky-note'; sourceRef: string; path?: string; noteText: string | null },
  handoffInput: any,
  before: any,
  expiredClaim: any | null,
): HandoffReceiptFields | null {
  if (handoffInput === null) {
    if (!before?.handoff) return null;
    const prev = handoffIdentity(before.handoff);
    return {
      ...base,
      targetAgent: prev.agent,
      ...(prev.sessionId ? { targetSessionId: prev.sessionId } : {}),
      ...(prev.conversationId ? { targetConversationId: prev.conversationId } : {}),
      status: 'superseded',
      reason: 'Sticky note handoff cleared.',
    };
  }
  const next = handoffIdentity(handoffInput);
  if (expiredClaim) {
    return {
      ...base,
      targetAgent: String(expiredClaim.label || expiredClaim.principal),
      targetSessionId: String(expiredClaim.sessionId || expiredClaim.principal),
      status: 'claim_expired',
      reason: `Prior claim by ${expiredClaim.label || expiredClaim.principal} expired; handoff reassigned.`,
      reroutedToSessionId: next.sessionId ?? null,
      reroutedToConversationId: next.conversationId ?? null,
      reroutedToAgent: next.agent,
    };
  }
  const prev = before?.handoff ? handoffIdentity(before.handoff) : null;
  if (prev && (prev.sessionId !== next.sessionId || prev.agent !== next.agent)) {
    return {
      ...base,
      targetAgent: prev.agent,
      ...(prev.sessionId ? { targetSessionId: prev.sessionId } : {}),
      ...(prev.conversationId ? { targetConversationId: prev.conversationId } : {}),
      status: 'superseded',
      reason: `Sticky note handoff reassigned to ${next.agent}.`,
      reroutedToSessionId: next.sessionId ?? null,
      reroutedToConversationId: next.conversationId ?? null,
      reroutedToAgent: next.agent,
    };
  }
  return {
    ...base,
    targetAgent: next.agent,
    ...(next.sessionId ? { targetSessionId: next.sessionId } : {}),
    ...(next.conversationId ? { targetConversationId: next.conversationId } : {}),
    status: 'requested',
  };
}

function claimFieldUpdateReceipt(
  base: { sourceKind: 'sticky-note'; sourceRef: string; path?: string; noteText: string | null },
  claimInput: any,
  before: any,
  principal: Pick<Principal, 'id' | 'label' | 'conversationId' | 'client'>,
  expiredClaim: any | null,
): HandoffReceiptFields | null {
  if (claimInput === null) {
    if (!before?.claim) return null;
    return {
      ...base,
      targetAgent: String(before.claim.label || before.claim.principal),
      targetSessionId: String(before.claim.sessionId || before.claim.principal),
      status: expiredClaim ? 'claim_expired' : 'superseded',
      reason: expiredClaim ? 'Sticky note claim expired and was cleared.' : 'Sticky note claim released.',
    };
  }
  const claimerSession = String(claimInput.sessionId || principal.conversationId || principal.id);
  const claimerAgent = String(claimInput.label || actorLabelOf(principal));
  if (expiredClaim) {
    const prevSession = String(expiredClaim.sessionId || expiredClaim.principal);
    const prevAgent = String(expiredClaim.label || expiredClaim.principal);
    if (prevSession !== claimerSession && expiredClaim.principal !== principal.id) {
      return {
        ...base,
        targetAgent: prevAgent,
        targetSessionId: prevSession,
        status: 'claim_expired',
        reason: `Claim by ${prevAgent} expired at ${expiredClaim.expiresAt}; claimed by ${claimerAgent}.`,
        reroutedToSessionId: claimerSession,
        reroutedToAgent: claimerAgent,
      };
    }
  }
  const orig = before?.handoff ? handoffIdentity(before.handoff) : null;
  const differsFromTarget = Boolean(orig?.sessionId && orig.sessionId !== claimerSession && before?.handoff?.targetPrincipal !== principal.id);
  return {
    ...base,
    targetAgent: differsFromTarget ? orig!.agent : claimerAgent,
    targetSessionId: differsFromTarget ? orig!.sessionId : claimerSession,
    ...(orig?.conversationId ? { targetConversationId: orig.conversationId } : {}),
    status: 'accepted',
    ...(differsFromTarget ? { reroutedToSessionId: claimerSession, reroutedToAgent: claimerAgent, reason: `Claimed by ${claimerAgent}.` } : {}),
  };
}

function buildUpdateHandoffReceipt(
  b: any,
  before: any,
  result: any,
  principal: Pick<Principal, 'id' | 'label' | 'conversationId' | 'client'>,
  nowMs: number,
): HandoffReceiptFields | null {
  const notePath = annotationPathOf(result ?? before);
  const noteText = annotationNoteTextOf(result ?? before);
  const base = { sourceKind: 'sticky-note' as const, sourceRef: String(b.annotationId), ...(notePath ? { path: notePath } : {}), noteText };
  const expiredClaim = expiredClaimOf(before, nowMs);

  if (b.handoffStatus !== undefined || b.assignedTo !== undefined || b.claimedBy !== undefined) {
    const status = mapHandoffStatus(b.handoffStatus) ?? (b.claimedBy ? 'accepted' : 'requested');
    const target = String(b.claimedBy ?? b.assignedTo ?? before?.handoff?.targetLabel ?? before?.claim?.principal ?? 'agent');
    const prevTarget = expiredClaim?.sessionId ?? expiredClaim?.principal ?? before?.handoff?.targetConversationId ?? before?.handoff?.targetPrincipal;
    const rerouted = Boolean(b.claimedBy && prevTarget && prevTarget !== b.claimedBy);
    return {
      ...base,
      targetAgent: rerouted ? String(expiredClaim?.label ?? before?.handoff?.targetLabel ?? prevTarget) : target,
      targetSessionId: rerouted ? String(prevTarget) : target,
      status: expiredClaim && rerouted ? 'claim_expired' : status,
      ...(rerouted ? { reroutedToSessionId: String(b.claimedBy), reroutedToAgent: String(b.claimedBy) } : {}),
    };
  }
  if (b.handoff !== undefined) return handoffFieldUpdateReceipt(base, b.handoff, before, expiredClaim);
  if (b.claim !== undefined) return claimFieldUpdateReceipt(base, b.claim, before, principal, expiredClaim);
  if (b.status !== undefined && before?.handoff) {
    const target = handoffIdentity(before.handoff);
    if (b.status === 'open' && before.status === 'resolved') {
      return { ...base, targetAgent: target.agent, ...(target.sessionId ? { targetSessionId: target.sessionId } : {}), ...(target.conversationId ? { targetConversationId: target.conversationId } : {}), status: 'requested', reason: 'Handed-off sticky note reopened.' };
    }
    if (b.status === 'resolved' && before.status !== 'resolved') {
      const byAgent = principal.id.startsWith('agent:');
      return { ...base, targetAgent: target.agent, ...(target.sessionId ? { targetSessionId: target.sessionId } : {}), ...(target.conversationId ? { targetConversationId: target.conversationId } : {}), status: byAgent ? 'accepted' : 'superseded', reason: byAgent ? 'Resolved by Agent.' : 'Resolved without further Agent handoff.' };
    }
  }
  return null;
}

function buildReplyHandoffReceipt(
  b: any,
  before: any,
  result: any,
  principal: Pick<Principal, 'id' | 'label' | 'conversationId' | 'client'>,
  nowMs: number,
): HandoffReceiptFields | null {
  if (!before || (!before.handoff && !before.claim)) return null;
  const notePath = annotationPathOf(result ?? before);
  const lastMsg = result?.messages?.at(-1);
  const noteText = annotationNoteTextOf(result ?? before, typeof b.text === 'string' ? b.text : undefined);
  const base = { sourceKind: 'sticky-note' as const, sourceRef: String(b.annotationId), ...(notePath ? { path: notePath } : {}), noteText };
  const replierSession = String(b.sessionId || lastMsg?.sessionId || principal.conversationId || principal.id);
  const replierAgent = actorLabelOf(principal);
  const expiredClaim = expiredClaimOf(before, nowMs);

  if (expiredClaim) {
    const prevSession = String(expiredClaim.sessionId || expiredClaim.principal);
    const prevAgent = String(expiredClaim.label || expiredClaim.principal);
    const isDifferent = prevSession !== replierSession && expiredClaim.principal !== principal.id;
    if (isDifferent || principal.id.startsWith('agent:') || Boolean(b.sessionId)) {
      return {
        ...base,
        targetAgent: prevAgent,
        targetSessionId: prevSession,
        ...(before.handoff?.targetConversationId ? { targetConversationId: before.handoff.targetConversationId } : {}),
        status: 'claim_expired',
        reason: isDifferent
          ? `Claim by ${prevAgent} expired at ${expiredClaim.expiresAt}; taken over by ${replierAgent}.`
          : `Claim by ${prevAgent} expired at ${expiredClaim.expiresAt} before reply.`,
        ...(isDifferent ? { reroutedToSessionId: replierSession, reroutedToAgent: replierAgent } : {}),
      };
    }
  }

  const isAgentReply = principal.id.startsWith('agent:') || Boolean(b.sessionId);
  if (before.handoff && (isAgentReply || b.resolve === true)) {
    const orig = handoffIdentity(before.handoff);
    const differs = Boolean(orig.sessionId && orig.sessionId !== replierSession && before.handoff.targetPrincipal !== principal.id);
    return {
      ...base,
      targetAgent: orig.agent,
      targetSessionId: orig.sessionId ?? replierSession,
      ...(orig.conversationId ? { targetConversationId: orig.conversationId } : {}),
      status: 'accepted',
      ...(differs
        ? { reroutedToSessionId: replierSession, reroutedToAgent: replierAgent, reason: `Handed-off sticky note answered by ${replierAgent}.` }
        : { reason: 'Handed-off sticky note answered.' }),
    };
  }

  if (before.claim && isAgentReply) {
    const prevSession = String(before.claim.sessionId || before.claim.principal);
    const prevAgent = String(before.claim.label || before.claim.principal);
    const differs = prevSession !== replierSession && before.claim.principal !== principal.id;
    return {
      ...base,
      targetAgent: prevAgent,
      targetSessionId: prevSession,
      status: 'accepted',
      ...(differs
        ? { reroutedToSessionId: replierSession, reroutedToAgent: replierAgent, reason: `Claimed sticky note answered by ${replierAgent}.` }
        : { reason: 'Claimed sticky note answered.' }),
    };
  }
  return null;
}

export function buildAnnotationHandoffReceipt(input: {
  method: 'annotation.update' | 'annotation.reply';
  b: any;
  before: any;
  result: any;
  principal: Pick<Principal, 'id' | 'label' | 'conversationId' | 'client'>;
  nowMs?: number;
}): HandoffReceipt | null {
  const nowMs = input.nowMs ?? Date.now();
  const fields =
    input.method === 'annotation.update'
      ? buildUpdateHandoffReceipt(input.b, input.before, input.result, input.principal, nowMs)
      : buildReplyHandoffReceipt(input.b, input.before, input.result, input.principal, nowMs);
  if (!fields) return null;
  return {
    kind: 'handoff',
    id: 'ho_' + randomUUID().slice(0, 12),
    at: new Date(nowMs).toISOString(),
    callerId: input.principal.id,
    ...fields,
  };
}

export async function annotations(this: ServicePorts, { method, principal, b, p, owners }: ProjectCall) {
  const a = owners.need('annotations');
  if (method === 'annotation.read') {
    const before = principal.id.startsWith('agent:') ? (await a.state()).find((t: any) => t.annotationId === b.annotationId) : null;
    const result = await a.read(b.annotationId, principal.id);
    if (principal.id.startsWith('agent:') && before) {
      const prevRead = (before.reads ?? []).find((r: any) => r.principal === principal.id);
      if (!prevRead || prevRead.versionRead < before.version) await this.emit(p, 'annotation.changed', b.annotationId);
    }
    return result;
  }
  if (method === 'annotation.list') return a.list();
  if (method === 'annotation.decide')
    requireThat(principal.kind === 'browser', 'unauthorized', 'Only a browser person records a review decision.');
  const beforeThread =
    method === 'annotation.update' || method === 'annotation.reply'
      ? (await a.state().catch(() => [])).find((t: any) => t.annotationId === b.annotationId) ?? null
      : null;
  const result =
    method === 'annotation.decide'
      ? await a.decide(b, principal.id, true)
      : method === 'annotation.delete'
        ? await a.delete(b, principal.id, principal.kind === 'browser' || principal.id === 'operator')
        : method === 'annotation.create'
          ? await a.create(b, principal.id)
          : method === 'annotation.update'
            ? await a.update(b, principal.id, principal.id === localBrowserId || principal.id === 'operator')
            : await a.reply(b, principal.id);
  if (
    (method === 'annotation.update' || method === 'annotation.reply') &&
    (!beforeThread || typeof result?.version !== 'number' || result.version !== beforeThread.version)
  ) {
    const receipt = buildAnnotationHandoffReceipt({ method, b, before: beforeThread, result, principal });
    if (receipt) await appendCoordinationEvent(p.root, receipt).catch(() => {});
  }
  if (method === 'annotation.create' || method === 'annotation.update' || method === 'annotation.reply' || method === 'annotation.delete') {
    const hasExternalParticipant = Array.isArray(this.state?.principals) && this.state.principals.some((pr: any) =>
      pr.projectId === p.id
      && pr.kind !== 'browser'
      && pr.id !== 'operator'
      && !pr.conversationId
      && (!Array.isArray(pr.methods) || pr.methods.includes('annotation.read') || pr.methods.includes('graph.read')),
    );
    const [threads, resources, documents] = await Promise.all([
      a.state().catch(() => []),
      typeof owners.retainedResources === 'function'
        ? owners.retainedResources().then(rs => rs.map(r => ({
          id: r.id,
          version: r.version,
          path: (r.provenance as { originalPath?: string } | undefined)?.originalPath ?? r.path ?? null,
        }))).catch(() => [])
        : Promise.resolve([]),
      typeof owners.documentSummaries === 'function'
        ? owners.documentSummaries().catch(() => [])
        : Promise.resolve([]),
    ]);
    await syncWorkspaceReviewIndex({
      projectRoot: p.root,
      isManagedWorkspace: Boolean(p.workspace),
      hasExternalParticipant,
      threads,
      resources,
      documents,
    }).catch(() => {});
  }
  await this.emit(p, 'annotation.changed', b.annotationId);
  if (method === 'annotation.reply' && principal.id.startsWith('agent:') && result && typeof result === 'object') {
    const warnings = await collectWorkspaceReplyWarnings(p.root, typeof b.text === 'string' ? b.text : undefined).catch(() => []);
    if (warnings.length > 0) return { ...result, warnings };
  }
  return result;
}
