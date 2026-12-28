import { uiText } from './i18n/messages.js';
import { useEffect, useMemo, useState, type MutableRefObject } from 'react';
import { type BrowserClient, type BrowserConnection, type ProjectSummary, type WorkspaceSnapshot, BrowserApiError } from '../src/browser.js';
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
  agentSessions: ReturnType<typeof useAgentSessionsNow>;
  panelConversation: string | null;
  setNotice: ShellNoticeSetter;
  setSelectedConversation: (id: string | null) => void;
  setAgentOpen: (next: boolean | ((open: boolean) => boolean)) => void;
  setContext: (next: boolean | ((open: boolean) => boolean)) => void;
  showPath: (path: string) => void;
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
    return {
      loci: liveSubLoci,
      previews: activePreviews,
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
      handoffNote: async (thread, targetConversationId) => {
        const pid = activeSnapshot?.project.id;
        if (!pid || !client) throw new Error(uiText("Open the project to ask an Agent."));
        const inRhoConv = targetConversationId
          ?? (panelConversation && !panelConversation.startsWith('ext:') ? panelConversation : null)
          ?? (activeSnapshot.conversations ?? []).find(c => !c.trashedAt)?.conversationId
          ?? null;
        // A handoff request and its conversation message have separate receipts.
        const actionId = crypto.randomUUID();
        const updated = await client.call('annotation.update', {
          projectId: pid,
          annotationId: thread.annotationId,
          expectedVersion: thread.version,
          changeId: 'handoff-' + actionId,
          handoff: { targetConversationId: inRhoConv },
        });
        const { describeAnchor } = await import('@rho-workspace/plugin-annotations/ui');
        const anchorText = describeAnchor(updated);
        const firstText = (updated.messages[0]?.draft.text ?? '').replace(/\s+/g, ' ').trim();
        const prompt = `Please check sticky note ${thread.annotationId} (${anchorText}): "${firstText}". Use annotation.read to inspect its anchor and annotation.reply to respond.`;
        const canSend = !link && !!inRhoConv && activeSnapshot.catalog.operations.some(o => o.method === 'conversation.send' && o.authorized && o.state === 'available');
        if (canSend && inRhoConv) {
          try {
            await client.call('conversation.send', { projectId: pid, conversationId: inRhoConv, changeId: 'note-' + actionId, text: prompt });
          } catch (error) {
            if (error instanceof BrowserApiError) throw error;
            throw new Error(uiText("Delivery unconfirmed. Check the conversation before sending again."));
          }
          if (currentProjectRef.current?.id === pid) {
            setSelectedConversation(inRhoConv);
            setAgentOpen(true);
            setContext(false);
          }
          return { mode: 'dispatched', version: updated.version };
        }
        try { await navigator.clipboard.writeText(prompt); }
        catch { throw new Error(uiText("Could not copy the prompt. Allow clipboard access or share the note manually.")); }
        return { mode: 'copied', version: updated.version };
      },
      openPath: path => showPath(path),
      clearPreview: async previewId => {
        const pid = activeSnapshot?.project.id;
        if (!pid || !client) return;
        await client.call('workspace.preview.clear', { projectId: pid, previewId } as never);
      },
    };
  }, [connectSummary.agents, activeSnapshot, liveSubLoci, activePreviews, connection.principalId, client, link, panelConversation]);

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
