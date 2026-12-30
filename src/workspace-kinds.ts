import type { CompositionSummary, WorkspaceSnapshot } from './browser.js';
import { resolveWorkspacePresences, type StudioAgentItem } from './studio-agents.js';

export type WorkspaceOwnership = 'agent' | 'personal';
export type WorkspaceFilter = 'all' | 'agent' | 'personal';

export interface WorkspaceCollaborator {
  key: string;
  principal?: string;
  name: string;
  markName: string;
  isAgent: boolean;
  role: 'creator' | 'collaborator';
  live: boolean;
}

export interface ClassifiedManualWorkspace {
  kind: 'manual';
  ownership: WorkspaceOwnership;
  composition: CompositionSummary;
  /** Server-persisted workspace title when set (e.g. 'PCA 样本检查'). */
  title: string | null;
  /** Server-persisted task/goal summary when set. */
  purpose: string | null;
  linkedSessionId: string | null;
  linkedTaskId: string | null;
  /** Immutable creator of this workspace (kept distinct from later collaborators/operators). */
  creator: WorkspaceCollaborator | null;
  /** All Agent collaborators (creator if Agent, plus Agent co-editors and live operators). */
  collaborators: WorkspaceCollaborator[];
  /** All participants including human creator/collaborators. */
  participants: WorkspaceCollaborator[];
  /** Agents currently operating on views inside this workspace right now. */
  activeOperators: WorkspaceCollaborator[];
  live: boolean;
}

type CompositionWithReceipts = CompositionSummary & {
  receipts?: ReadonlyArray<{ author?: string; at?: string; kind?: string }>;
};

const agentCanvasIds = new Set(['agent-canvas', 'observed-outputs', 'external-results']);

export function isAgentAuthor(author: string | undefined | null): boolean {
  return typeof author === 'string' && author.startsWith('agent:');
}

function principalDisplay(
  principal: string,
  agentsByPrincipal: ReadonlyMap<string, { name: string; markName: string }>,
  resolveName: (raw: string) => string,
): { name: string; markName: string; isAgent: boolean } {
  if (!isAgentAuthor(principal)) {
    return { name: 'You', markName: 'You', isAgent: false };
  }
  const known = agentsByPrincipal.get(principal);
  if (known) return { ...known, isAgent: true };
  const raw = principal.slice('agent:'.length) || 'Agent';
  const name = resolveName(raw);
  return { name, markName: raw, isAgent: true };
}

/**
 * Honestly classify a non-conversation Studio workspace into 'agent' (created by an Agent,
 * Agent-coauthored, or currently active with an Agent) or 'personal' (human-only), while
 * preserving the immutable creator separately from collaborators and active operators across
 * all four collaboration scenarios:
 *   1. Personal workspace created by the person
 *   2. Workspace created by an external Agent (retains Agent creator even after human edits)
 *   3. Personal workspace where an external Agent was invited to collaborate
 *   4. Multi-Agent collaboration inside the same workspace
 */
export function classifyManualWorkspace(
  composition: CompositionSummary,
  snapshot: WorkspaceSnapshot | null,
  studioAgents: readonly StudioAgentItem[] = [],
  resolve: { name?: (raw: string) => string; key?: (raw: string) => string | null | undefined } = {},
): ClassifiedManualWorkspace {
  const resolveName = resolve.name ?? ((raw: string) => raw);
  const resolveKey = resolve.key ?? ((raw: string) => raw.toLowerCase());
  const participantsMap = new Map<string, WorkspaceCollaborator>();

  const agentsByPrincipal = new Map<string, { name: string; markName: string }>();
  for (const a of snapshot?.agents ?? []) {
    const clientName = typeof a.client === 'string' ? a.client : a.client?.name;
    const isGeneric = !clientName || /^(?:mcp|rho tool|rho-tool|rho-mcp)$/i.test(clientName);
    const brandRaw = (!isGeneric ? clientName : null) || a.label || a.principal;
    const brand = resolveName(brandRaw);
    const labelClean = a.label?.trim();
    const sameAsBrand = !labelClean || labelClean.toLowerCase().replace(/[\s_]+/g, '-') === brand.toLowerCase().replace(/[\s_]+/g, '-');
    const name = sameAsBrand ? brand : `${brand} · ${labelClean}`;
    agentsByPrincipal.set(a.principal, { name, markName: brandRaw });
  }

  const full = composition as CompositionWithReceipts;
  const createdBy = full.createdBy
    ?? full.receipts?.[0]?.author
    ?? full.author
    ?? null;

  const upsertParticipant = (entry: WorkspaceCollaborator) => {
    const prev = participantsMap.get(entry.key);
    if (!prev) {
      participantsMap.set(entry.key, entry);
      return;
    }
    if (entry.role === 'creator') prev.role = 'creator';
    if (entry.live) prev.live = true;
    if (!prev.principal && entry.principal) prev.principal = entry.principal;
  };

  // 1. Immutable creator (human or Agent).
  let creator: WorkspaceCollaborator | null = null;
  if (createdBy) {
    const info = principalDisplay(createdBy, agentsByPrincipal, resolveName);
    const key = info.isAgent ? `principal:${createdBy}` : 'human:local';
    creator = {
      key,
      principal: createdBy,
      name: info.name,
      markName: info.markName,
      isAgent: info.isAgent,
      role: 'creator',
      live: false,
    };
    upsertParticipant(creator);
  }

  // 2. Server-recorded collaborators + retained transaction receipts (distinct per principal, never merged by brand).
  const recordedPrincipals = new Set<string>();
  for (const c of full.collaborators ?? []) {
    if (c?.principal) recordedPrincipals.add(c.principal);
  }
  if (full.author) recordedPrincipals.add(full.author);
  for (const r of full.receipts ?? []) {
    if (r?.author) recordedPrincipals.add(r.author);
  }
  for (const principal of recordedPrincipals) {
    const info = principalDisplay(principal, agentsByPrincipal, resolveName);
    const key = info.isAgent ? `principal:${principal}` : 'human:local';
    upsertParticipant({
      key,
      principal,
      name: info.name,
      markName: info.markName,
      isAgent: info.isAgent,
      role: principal === createdBy ? 'creator' : 'collaborator',
      live: false,
    });
  }

  // 3. Live presences of external/panel Agents operating on views inside this composition right now.
  const activeOperators: WorkspaceCollaborator[] = [];
  if (snapshot && studioAgents.length > 0) {
    const presences = resolveWorkspacePresences({
      agents: studioAgents.filter(a => !a.activeWorkspaceId || a.activeWorkspaceId === composition.compositionId),
      views: composition.views,
      documents: snapshot.documents,
      resources: snapshot.resources,
    });
    for (const p of presences) {
      const studioItem = studioAgents.find(a => a.id === p.agentKey || a.key === p.agentKey);
      const principal = studioItem?.principals?.[0];
      const key = principal ? `principal:${principal}` : (p.agentKey || (resolveKey(p.markName || p.agentName) ?? p.agentName.toLowerCase()));
      const opEntry: WorkspaceCollaborator = {
        key,
        ...(principal ? { principal } : {}),
        name: resolveName(p.agentName),
        markName: p.markName || p.agentName,
        isAgent: true,
        role: principal && principal === createdBy ? 'creator' : 'collaborator',
        live: p.live,
      };
      upsertParticipant(opEntry);
      if (p.live && !activeOperators.some(o => o.key === opEntry.key)) activeOperators.push(opEntry);
    }
  }

  // 4. Mark recorded Agent collaborators as live if their matching studioAgent is actively working on this workspace.
  for (const participant of participantsMap.values()) {
    if (!participant.isAgent || !participant.principal) continue;
    const match = studioAgents.find(a => a.live && a.principals?.includes(participant.principal!));
    if (match && (!match.activeWorkspaceId || match.activeWorkspaceId === composition.compositionId)) {
      participant.live = true;
      if (!activeOperators.some(o => o.key === participant.key)) activeOperators.push(participant);
    }
  }

  // 5. Agent-authored note views or legacy well-known Agent canvas identifiers.
  const hasAgentParticipant = [...participantsMap.values()].some(p => p.isAgent);
  const hasAgentNote = composition.views.some(v => v.component === 'rho.agent-note');
  const isNamedAgentCanvas = agentCanvasIds.has(composition.compositionId);
  if ((hasAgentNote || isNamedAgentCanvas) && !hasAgentParticipant) {
    upsertParticipant({
      key: 'agent:legacy',
      name: 'Agent',
      markName: 'Agent',
      isAgent: true,
      role: creator ? 'collaborator' : 'creator',
      live: false,
    });
  }

  if (creator) {
    creator = participantsMap.get(creator.key) ?? creator;
  }

  const participants = [...participantsMap.values()];
  const collaborators = participants.filter(p => p.isAgent);
  const live = collaborators.some(c => c.live);
  const ownership: WorkspaceOwnership = collaborators.length > 0 ? 'agent' : 'personal';
  return {
    kind: 'manual',
    ownership,
    composition,
    title: typeof full.title === 'string' && full.title.trim() ? full.title.trim() : null,
    purpose: typeof full.purpose === 'string' && full.purpose.trim() ? full.purpose.trim() : null,
    linkedSessionId: typeof full.linkedSessionId === 'string' ? full.linkedSessionId : null,
    linkedTaskId: typeof full.linkedTaskId === 'string' ? full.linkedTaskId : null,
    creator,
    collaborators,
    participants,
    activeOperators,
    live,
  };
}

/**
 * Look up saved view count for a conversation-bound Studio workspace, if the person
 * or an Agent has explicitly saved a layout under `conversation-<id>`.
 */
export function savedConversationViewCount(
  snapshot: WorkspaceSnapshot | null,
  conversationCompositionId: string,
): number | null {
  if (!snapshot || !conversationCompositionId.startsWith('conversation-')) return null;
  const saved = snapshot.compositions.find(c => c.compositionId === conversationCompositionId);
  return saved ? saved.views.length : null;
}

/**
 * Order manual workspaces consistently: default `workspace`, then `workspace-N` by number,
 * then other IDs alphabetically; within the same bucket, live shared workspaces bubble first.
 */
export function sortManualWorkspaces(items: readonly ClassifiedManualWorkspace[]): ClassifiedManualWorkspace[] {
  const made = (id: string) => (id === 'workspace' ? 1 : /^workspace-(\d+)$/.test(id) ? Number(id.slice('workspace-'.length)) : Infinity);
  return [...items].sort((a, b) => {
    if (a.live !== b.live) return a.live ? -1 : 1;
    return made(a.composition.compositionId) - made(b.composition.compositionId)
      || a.composition.compositionId.localeCompare(b.composition.compositionId);
  });
}
