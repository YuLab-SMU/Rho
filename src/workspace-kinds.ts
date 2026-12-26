import type { CompositionSummary, WorkspaceSnapshot } from './browser.js';
import { resolveWorkspacePresences, type StudioAgentItem } from './studio-agents.js';

export type WorkspaceOwnership = 'agent' | 'personal';
export type WorkspaceFilter = 'all' | 'agent' | 'personal';

export interface WorkspaceCollaborator {
  key: string;
  name: string;
  markName: string;
  live: boolean;
}

export interface ClassifiedManualWorkspace {
  kind: 'manual';
  ownership: WorkspaceOwnership;
  composition: CompositionSummary;
  collaborators: WorkspaceCollaborator[];
  live: boolean;
}

type CompositionWithReceipts = CompositionSummary & {
  receipts?: ReadonlyArray<{ author?: string; at?: string; kind?: string }>;
};

const agentCanvasIds = new Set(['agent-canvas', 'observed-outputs', 'external-results']);

export function isAgentAuthor(author: string | undefined | null): boolean {
  return typeof author === 'string' && author.startsWith('agent:');
}

function addCollaborator(
  map: Map<string, WorkspaceCollaborator>,
  rawName: string,
  live: boolean,
  resolveName: (raw: string) => string,
  resolveKey: (raw: string) => string | null | undefined,
) {
  const name = resolveName(rawName);
  const key = resolveKey(rawName) || name.toLowerCase();
  const prev = map.get(key);
  if (prev) {
    if (live && !prev.live) prev.live = true;
    return;
  }
  map.set(key, { key, name, markName: rawName, live });
}

/**
 * Honestly classify a non-conversation Studio workspace into 'agent' (Agent-coauthored
 * or currently active with an Agent) or 'personal' (human-only) using retained composition
 * receipts, author metadata, Agent-authored note views, well-known Agent canvas IDs, and
 * live Agent view presences.
 */
export function classifyManualWorkspace(
  composition: CompositionSummary,
  snapshot: WorkspaceSnapshot | null,
  studioAgents: readonly StudioAgentItem[] = [],
  resolve: { name?: (raw: string) => string; key?: (raw: string) => string | null | undefined } = {},
): ClassifiedManualWorkspace {
  const resolveName = resolve.name ?? ((raw: string) => raw);
  const resolveKey = resolve.key ?? ((raw: string) => raw.toLowerCase());
  const collaborators = new Map<string, WorkspaceCollaborator>();
  const agentsByPrincipal = new Map(
    (snapshot?.agents ?? []).map(a => {
      const clientName = typeof a.client === 'string' ? a.client : a.client?.name;
      return [a.principal, clientName || a.label || a.principal];
    }),
  );

  // 1. Live presences of external Agents operating on views inside this composition.
  if (snapshot && studioAgents.length > 0) {
    const presences = resolveWorkspacePresences({
      agents: studioAgents,
      views: composition.views,
      documents: snapshot.documents,
      resources: snapshot.resources,
    });
    for (const p of presences) {
      addCollaborator(collaborators, p.markName || p.agentName, p.live, resolveName, resolveKey);
    }
  }

  // 2. Retained authorship on the composition and its transaction receipts.
  const full = composition as CompositionWithReceipts;
  const authors = new Set<string>();
  if (full.author) authors.add(full.author);
  for (const r of full.receipts ?? []) {
    if (r?.author) authors.add(r.author);
  }
  for (const author of authors) {
    if (!isAgentAuthor(author)) continue;
    const label = agentsByPrincipal.get(author) ?? author.slice('agent:'.length);
    addCollaborator(collaborators, label || 'Agent', false, resolveName, resolveKey);
  }

  // 3. Agent-authored note views embedded directly in the composition.
  const hasAgentNote = composition.views.some(v => v.component === 'rho.agent-note');
  if (hasAgentNote && collaborators.size === 0) {
    addCollaborator(collaborators, 'Agent', false, resolveName, resolveKey);
  }

  // 4. Legacy well-known Agent canvas identifiers.
  const isNamedAgentCanvas = agentCanvasIds.has(composition.compositionId);
  if (isNamedAgentCanvas && collaborators.size === 0) {
    addCollaborator(collaborators, 'Agent', false, resolveName, resolveKey);
  }

  const list = [...collaborators.values()];
  const live = list.some(c => c.live);
  const ownership: WorkspaceOwnership = list.length > 0 ? 'agent' : 'personal';
  return { kind: 'manual', ownership, composition, collaborators: list, live };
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
