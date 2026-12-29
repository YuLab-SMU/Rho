import { uiText } from './i18n/messages.js';
import { useEffect, useMemo, useState, type MutableRefObject } from 'react';
import { type BrowserClient, type BrowserConnection, type ProjectSummary, type WorkspaceSnapshot } from '../src/browser.js';
import type { ExternalSessionItem } from '../src/connection-activity.js';
import { type RunningSessionNow, buildStudioAgents, collectLiveSubLoci, resolveWorkspacePresences } from '../src/studio-agents.js';
import type { useAgentSessionsNow } from './agent-now.js';
import { agentDisplayName, brandOf } from './brand-marks.js';
import { fileKey } from './canvas.js';
import type { useConnectSummary } from './connection-status.js';
import { studioViewId } from './process-context.js';
import type { IntentPreviewItem, StudioCollabValue } from './studio-collab.js';

export type ShellNoticeSetter = (
  next: string | ((prev: string) => string),
  scope?: 'project' | 'global' | string,
  action?: { label: string; run: () => void },
) => void;

export function useStudioCollab({
  client,
  link,
  connection,
  project,
  currentProjectRef,
  snapshot,
  activeSnapshot,
  composition,
  connectSummary,
  externalSessions = [],
  agentSessions,
  panelConversation,
  setNotice,
  setSelectedConversation,
  setAgentOpen,
  setContext,
  showPath,
}: {
  client: BrowserClient;
  link: BrowserConnection | null;
  connection: BrowserConnection;
  project: ProjectSummary | null;
  currentProjectRef: MutableRefObject<ProjectSummary | null>;
  snapshot: WorkspaceSnapshot | null;
  activeSnapshot: WorkspaceSnapshot | null;
  composition: WorkspaceSnapshot['compositions'][number] | undefined;
  connectSummary: ReturnType<typeof useConnectSummary>;
  externalSessions?: readonly ExternalSessionItem[];
  agentSessions: ReturnType<typeof useAgentSessionsNow>;
  panelConversation: string | null;
  setNotice: ShellNoticeSetter;
  setSelectedConversation: (id: string | null) => void;
  setAgentOpen: (next: boolean | ((open: boolean) => boolean)) => void;
  setContext: (next: boolean | ((open: boolean) => boolean)) => void;
  showPath: (path: string, options?: { page?: number }) => void;
}) {
  const runningSessions = useMemo((): RunningSessionNow[] => agentSessions.all
    .filter(s => s.running)
    .map(s => ({
      conversationId: s.conversationId,
      title: s.title,
      agent: s.agent,
      running: s.running,
      external: s.external,
      lastAt: s.lastAt ?? null,
      waiting: s.waiting,
      latestAction: s.latest ? {
        verb: s.latest.verb,
        target: s.latest.target ?? null,
        action: s.latest.action,
        operation: s.latest.step.operation ?? null,
        outcome: s.latest.outcome,
      } : null,
      files: s.files,
    })), [agentSessions.all]);

  const studioAgents = useMemo(() => buildStudioAgents({
    connectSummary,
    runningSessions,
    projectRoot: project?.root,
    resolveBrand: brandOf,
  }), [connectSummary, runningSessions, project?.root]);

  const liveSubLoci = useMemo(() => collectLiveSubLoci(connectSummary, runningSessions), [connectSummary, runningSessions]);

  const [previewTick, setPreviewTick] = useState(() => Date.now());
  const rawPreviews = (activeSnapshot as { previews?: IntentPreviewItem[] } | null)?.previews ?? [];
  const activePreviews = useMemo(
    () => rawPreviews.filter(p => Number.isFinite(Date.parse(p.expiresAt)) && Date.parse(p.expiresAt) > previewTick),
    [rawPreviews, previewTick],
  );
  useEffect(() => {
    if (!activePreviews.length) return;
    const soonest = Math.min(...activePreviews.map(p => Date.parse(p.expiresAt)));
    const wait = Math.max(500, soonest - Date.now() + 200);
    const timer = setTimeout(() => setPreviewTick(Date.now()), Math.min(wait, 60_000));
    return () => clearTimeout(timer);
  }, [activePreviews]);

  const studioCollab = useMemo((): StudioCollabValue => {
    const byPrincipal = new Map<string, { name: string; markName: string }>();
    for (const a of connectSummary.agents) {
      for (const p of a.principals) byPrincipal.set(p, { name: a.name, markName: a.markName });
    }
    for (const g of activeSnapshot?.agents ?? []) {
      if (!byPrincipal.has(g.principal)) {
        const raw = g.client?.name && !/^mcp$/i.test(g.client.name) ? g.client.name : g.label ?? 'Agent';
        const display = agentDisplayName(raw);
        byPrincipal.set(g.principal, { name: display, markName: display });
      }
    }
    const handoffContext = {
      projectId: activeSnapshot?.project.id ?? null,
      snapshot: activeSnapshot,
      connectAgents: connectSummary.agents,
      externalSessions,
      panelConversation,
      isLink: !!link,
      openConversation: (conversationId: string) => {
        if (currentProjectRef.current?.id === activeSnapshot?.project.id) {
          setSelectedConversation(conversationId);
          setAgentOpen(true);
          setContext(false);
        }
      },
    };
    return {
      loci: liveSubLoci,
      previews: activePreviews,
      runningSessions,
      handoffContext,
      agentInfo: (principal: string) => {
        if (!principal.startsWith('agent:')) {
          const isMe = !connection.principalId || principal === connection.principalId || principal === 'browser:local' || principal === 'operator';
          return { name: isMe ? uiText("You") : principal, markName: isMe ? uiText("You") : principal, isAgent: false };
        }
        const hit = byPrincipal.get(principal);
        if (hit) return { ...hit, isAgent: true };
        const fallback = agentDisplayName(principal.slice('agent:'.length));
        return { name: fallback, markName: fallback, isAgent: true };
      },
      noteNotice: (projectId, message) => setNotice(message, projectId),
      handoffNote: async (thread, targetOrConvId) => {
        if (!handoffContext.projectId || !client) throw new Error(uiText("Open the project to ask an Agent."));
        const mod = await import('./sticky-handoff.js');
        let resolved = typeof targetOrConvId === 'object' && targetOrConvId !== null ? targetOrConvId : null;
        if (!resolved && typeof targetOrConvId === 'string') {
          const catalog = mod.buildStickyHandoffCatalog(handoffContext, null);
          resolved = catalog.conversations.find(c => c.conversationId === targetOrConvId) ?? null;
          if (!resolved) throw new Error(uiText("Selected conversation is no longer available. Choose another Agent target."));
        }
        if (!resolved) {
          const catalog = mod.buildStickyHandoffCatalog(handoffContext, null);
          const saved = mod.readSavedHandoffTarget(handoffContext.projectId);
          const sel = mod.resolveStickyHandoffSelection(catalog, saved, panelConversation);
          if (sel.selected && !sel.needsExplicitPick) resolved = sel.selected;
          else if (sel.staleSaved) {
            throw new Error(uiText("Previous target \"{0}\" is no longer available. Choose a new Agent.", sel.staleSaved.label));
          } else {
            throw new Error(uiText("Multiple Agents are available. Choose a destination from the Agent menu."));
          }
        }
        return mod.dispatchStickyHandoff({ client, ctx: handoffContext, thread, target: resolved });
      },
      openPath: (path: string, options?: { page?: number }) => showPath(path, options),
      clearPreview: async previewId => {
        const pid = activeSnapshot?.project.id;
        if (!pid || !client) return;
        await client.call('workspace.preview.clear', { projectId: pid, previewId } as never);
      },
    };
  }, [connectSummary.agents, externalSessions, activeSnapshot, liveSubLoci, activePreviews, runningSessions, connection.principalId, client, link, panelConversation]);

  // Where active Agents are in the workspace now: every view touched by any running or recently active Agent.
  const presences = useMemo(() => {
    if (!snapshot || !composition || !studioAgents.items.length) return [];
    return resolveWorkspacePresences({
      agents: studioAgents.items,
      views: composition.views,
      documents: snapshot.documents,
      resources: snapshot.resources,
      viewKeysForPath: p => [fileKey(p), studioViewId(p)],
    });
  }, [studioAgents.items, snapshot?.documents, snapshot?.resources, composition]);

  return { runningSessions, studioAgents, liveSubLoci, activePreviews, studioCollab, presences };
}
