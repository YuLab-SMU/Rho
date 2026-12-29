import { uiText } from './i18n/messages.js';
import { BrowserApiError, type BrowserClient, type WorkspaceSnapshot } from '../src/browser.js';
import type { AnnotationUpdateOutput } from '../src/contracts/contract.generated.js';
import type { ConnectedExternalAgent, ExternalSessionItem } from '../src/connection-activity.js';
import { agentLabel, builtIn, isBackend, type AgentSettings, type Backend } from './agent-settings.js';
import { agentDisplayName } from './brand-marks.js';
import type { NoteDelivery, StickyHandoffContext } from './studio-collab.js';
import { markNoteConversationUnconfirmed, rememberNoteConversation } from './sticky-meta.js';

export type StickyHandoffChannel = 'rho-conversation' | 'new-conversation' | 'external-agent' | 'copy-prompt';

export type StickyHandoffTarget =
  | {
      id: string;
      channel: 'rho-conversation';
      conversationId: string;
      label: string;
      shortLabel: string;
      agentName: string;
      markName: string;
      running: boolean;
      subtitle?: string;
    }
  | {
      id: string;
      channel: 'new-conversation';
      backend: Backend;
      label: string;
      shortLabel: string;
      agentName: string;
      markName: string;
      subtitle?: string;
    }
  | {
      id: string;
      channel: 'external-agent';
      agentKey: string;
      principal?: string;
      sessionId?: string;
      label: string;
      shortLabel: string;
      agentName: string;
      markName: string;
      live: boolean;
      subtitle?: string;
    }
  | {
      id: 'copy-prompt';
      channel: 'copy-prompt';
      label: string;
      shortLabel: string;
      subtitle?: string;
    };

export interface SavedHandoffTarget {
  id: string;
  channel: StickyHandoffChannel;
  label: string;
}

export interface StickyHandoffCatalog {
  conversations: Extract<StickyHandoffTarget, { channel: 'rho-conversation' }>[];
  newSessions: Extract<StickyHandoffTarget, { channel: 'new-conversation' }>[];
  externalAgents: Extract<StickyHandoffTarget, { channel: 'external-agent' }>[];
  copyPrompt: Extract<StickyHandoffTarget, { channel: 'copy-prompt' }>;
  all: StickyHandoffTarget[];
}

export interface StickyHandoffResolution {
  selected: StickyHandoffTarget | null;
  staleSaved: SavedHandoffTarget | null;
  needsExplicitPick: boolean;
  inferred: boolean;
}

const STORAGE_PREFIX = 'rho.sticky.handoffTarget.v1:';
const CHANGE_EVENT = 'rho:sticky-handoff-target-changed';

function isExternalAgentOnline(a: ConnectedExternalAgent): boolean {
  // Only treat an external Agent as genuinely online when Rho observes either:
  // - a live OS process holding its session open (`state === 'open'`), or
  // - an actively running session / live MCP call within the active window (`operating`).
  return a.operating || a.state === 'open';
}

function cleanConversationTitle(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/^Context references:\s*/i, '')
    .replace(/:\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

function compactLabel(raw: string, maxChars = 16): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return clean.slice(0, maxChars - 1).trimEnd() + '…';
}

function conversationAgentName(c: NonNullable<WorkspaceSnapshot['conversations']>[number]): { agentName: string; markName: string } {
  const raw = c.adapter?.name || (c.backend === 'codex-acp' ? 'Codex' : c.backend === 'claude-acp' ? 'Claude Code' : c.client || 'Agent');
  const display = agentDisplayName(raw);
  return { agentName: display, markName: display };
}

function backendDisplayName(backend: Backend, settings: AgentSettings | null): string {
  if (!settings) return agentLabel(backend);
  const named = backend === 'acp'
    ? settings.agents?.acp?.name
    : backend.startsWith('acp:')
      ? settings.added?.find(a => a.backend === backend)?.name ?? settings.agents?.[backend]?.name
      : null;
  return named ? agentDisplayName(named) : agentLabel(backend);
}

export function buildStickyHandoffCatalog(
  ctx: Pick<StickyHandoffContext, 'snapshot' | 'connectAgents' | 'externalSessions' | 'panelConversation' | 'isLink'> | null | undefined,
  agentSettings: AgentSettings | null,
): StickyHandoffCatalog {
  const snapshot = ctx?.snapshot ?? null;
  const isLink = Boolean(ctx?.isLink);
  const ops = snapshot?.catalog?.operations ?? [];
  const canSend = !isLink && ops.some(o => o.method === 'conversation.send' && o.authorized && o.state === 'available');
  const canStart = !isLink && ops.some(o => o.method === 'conversation.start' && o.authorized && o.state === 'available');

  const conversations: StickyHandoffCatalog['conversations'] = [];
  if (canSend && snapshot) {
    const rawConvs = (snapshot.conversations ?? []).filter(c => !c.trashedAt);
    rawConvs.sort((a, b) => {
      const aOpen = a.conversationId === ctx?.panelConversation ? 1 : 0;
      const bOpen = b.conversationId === ctx?.panelConversation ? 1 : 0;
      if (aOpen !== bOpen) return bOpen - aOpen;
      const aRun = a.state === 'running' ? 1 : 0;
      const bRun = b.state === 'running' ? 1 : 0;
      if (aRun !== bRun) return bRun - aRun;
      return String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''));
    });
    for (const c of rawConvs.slice(0, 12)) {
      const { agentName, markName } = conversationAgentName(c);
      const title = cleanConversationTitle(c.agentTitle || c.title || '', agentName);
      const running = c.state === 'running';
      conversations.push({
        id: `conv:${c.conversationId}`,
        channel: 'rho-conversation',
        conversationId: c.conversationId,
        label: title,
        shortLabel: compactLabel(title === agentName ? agentName : title, 14),
        agentName,
        markName,
        running,
        subtitle: running ? uiText("{0} · running", agentName) : agentName,
      });
    }
  }

  const newSessions: StickyHandoffCatalog['newSessions'] = [];
  if (canStart) {
    const candidates: Backend[] = [];
    if (agentSettings) {
      const preferred = isBackend(agentSettings.backend)
        ? agentSettings.backend
        : isBackend(agentSettings.serviceBackend)
          ? agentSettings.serviceBackend
          : null;
      if (preferred) candidates.push(preferred);
      for (const b of builtIn) {
        if ((b !== 'acp' || agentSettings.agents?.acp?.found) && !candidates.includes(b)) candidates.push(b);
      }
      for (const a of agentSettings.added ?? []) {
        if (isBackend(a.backend) && !candidates.includes(a.backend)) candidates.push(a.backend);
      }
      for (const b of candidates) {
        const info = agentSettings.agents?.[b];
        if (info && !info.found) continue;
        const name = backendDisplayName(b, agentSettings);
        newSessions.push({
          id: `new:${b}`,
          channel: 'new-conversation',
          backend: b,
          label: uiText("New {0}", name),
          shortLabel: uiText("New {0}", compactLabel(name, 11)),
          agentName: name,
          markName: name,
          subtitle: b === preferred ? uiText("Default Agent · starts new thread") : uiText("Starts new Rho thread"),
        });
      }
    } else {
      const fallback: Backend = 'claude-acp';
      newSessions.push({
        id: `new:${fallback}`,
        channel: 'new-conversation',
        backend: fallback,
        label: uiText("New Agent session"),
        shortLabel: uiText("New session"),
        agentName: 'Agent',
        markName: 'Claude Code',
        subtitle: uiText("Starts new Rho thread"),
      });
    }
  }

  const externalAgents: StickyHandoffCatalog['externalAgents'] = [];
  const seenExternalKeys = new Set<string>();
  const liveConnectAgents: readonly ConnectedExternalAgent[] = ctx?.connectAgents ?? [];
  for (const a of liveConnectAgents) {
    // Only offer external Agents that are genuinely online right now (live process or active MCP call).
    // Never mislead the person with stale/ended grants from past sessions.
    if (!isExternalAgentOnline(a)) continue;
    const key = a.key || a.name;
    if (seenExternalKeys.has(key)) continue;
    seenExternalKeys.add(key);
    const principal = a.principals[0];
    externalAgents.push({
      id: `ext:${key}`,
      channel: 'external-agent',
      agentKey: key,
      ...(principal ? { principal } : {}),
      ...(a.sessionId ? { sessionId: a.sessionId } : {}),
      label: uiText("{0} (External)", a.name),
      shortLabel: compactLabel(a.name, 12),
      agentName: a.name,
      markName: a.markName,
      live: true,
      subtitle: a.where
        ? uiText("Online in {0} · copy prompt to nudge", a.where)
        : a.operating
          ? uiText("Active via MCP · auto-reads & copies prompt")
          : uiText("Online via MCP · copy prompt to nudge"),
    });
  }

  const extraSessions: readonly ExternalSessionItem[] = ctx?.externalSessions ?? [];
  for (const s of extraSessions) {
    if (!s.open) continue;
    const name = agentDisplayName(s.producer);
    const key = `session:${s.id}`;
    if (externalAgents.some(e => e.sessionId === s.id || e.agentName === name)) continue;
    if (seenExternalKeys.has(key)) continue;
    seenExternalKeys.add(key);
    externalAgents.push({
      id: `ext:${key}`,
      channel: 'external-agent',
      agentKey: key,
      sessionId: s.id,
      label: uiText("{0} (External)", name),
      shortLabel: compactLabel(name, 12),
      agentName: name,
      markName: name,
      live: true,
      subtitle: s.open.where
        ? uiText("Online in {0} · copy prompt to nudge", s.open.where)
        : uiText("Online external window · copy prompt to nudge"),
    });
  }

  const copyPrompt: StickyHandoffCatalog['copyPrompt'] = {
    id: 'copy-prompt',
    channel: 'copy-prompt',
    label: uiText("Copy prompt only"),
    shortLabel: uiText("Copy prompt"),
    subtitle: uiText("Mark handed off & copy wakeup prompt for any window"),
  };

  return {
    conversations,
    newSessions,
    externalAgents,
    copyPrompt,
    all: [...conversations, ...newSessions, ...externalAgents, copyPrompt],
  };
}

export function readSavedHandoffTarget(projectId: string | null | undefined): SavedHandoffTarget | null {
  if (!projectId || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + projectId);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.id === 'string' && typeof parsed.channel === 'string' && typeof parsed.label === 'string') {
      return parsed as SavedHandoffTarget;
    }
  } catch { /* ignore storage parse failures */ }
  return null;
}

export function writeSavedHandoffTarget(projectId: string | null | undefined, target: StickyHandoffTarget | null): void {
  if (!projectId || typeof localStorage === 'undefined') return;
  try {
    if (!target) localStorage.removeItem(STORAGE_PREFIX + projectId);
    else {
      const saved: SavedHandoffTarget = { id: target.id, channel: target.channel, label: target.label };
      localStorage.setItem(STORAGE_PREFIX + projectId, JSON.stringify(saved));
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: { projectId } }));
    }
  } catch { /* ignore quota errors */ }
}

export function subscribeSavedHandoffTarget(projectId: string | null | undefined, listener: () => void): () => void {
  if (!projectId || typeof window === 'undefined') return () => {};
  const onEvent = (e: Event) => {
    const detail = (e as CustomEvent<{ projectId?: string }>).detail;
    if (!detail?.projectId || detail.projectId === projectId) listener();
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_PREFIX + projectId) listener();
  };
  window.addEventListener(CHANGE_EVENT, onEvent);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onEvent);
    window.removeEventListener('storage', onStorage);
  };
}

/**
 * Resolves the effective handoff target for a project WITHOUT silent fallback:
 * - If a saved target still exists in the live catalog -> use it.
 * - If a saved target was deleted/trashed/disconnected -> refuse silent fallback (`staleSaved` set).
 * - If no target was saved yet:
 *   - If the user has an open non-external Rho panel conversation AND no competing external Agents -> infer it.
 *   - Else if exactly one live destination channel exists (1 conversation, or 1 external Agent, or 1 new-session backend) -> infer it.
 *   - Else if multiple competing Agents/channels exist -> ask the person to choose explicitly.
 *   - Else (no live Agents available at all) -> fall back cleanly to `copy-prompt`.
 */
export function resolveStickyHandoffSelection(
  catalog: StickyHandoffCatalog,
  saved: SavedHandoffTarget | null,
  panelConversation: string | null | undefined,
): StickyHandoffResolution {
  if (saved) {
    const match = catalog.all.find(t => t.id === saved.id);
    if (match) {
      return { selected: match, staleSaved: null, needsExplicitPick: false, inferred: false };
    }
    return { selected: null, staleSaved: saved, needsExplicitPick: true, inferred: false };
  }

  const hasExternal = catalog.externalAgents.length > 0;
  const openPanelTarget = panelConversation && !panelConversation.startsWith('ext:')
    ? catalog.conversations.find(c => c.conversationId === panelConversation) ?? null
    : null;

  if (openPanelTarget && !hasExternal) {
    return { selected: openPanelTarget, staleSaved: null, needsExplicitPick: false, inferred: true };
  }

  const activeChoices: StickyHandoffTarget[] = [
    ...catalog.conversations,
    ...catalog.externalAgents,
  ];
  if (activeChoices.length === 1) {
    return { selected: activeChoices[0]!, staleSaved: null, needsExplicitPick: false, inferred: true };
  }
  if (activeChoices.length === 0) {
    // Never silently start a new Agent runtime when no live conversation or external Agent exists;
    // default safely to copying the wakeup prompt, while offering "Start new Rho session" in the menu.
    return { selected: catalog.copyPrompt, staleSaved: null, needsExplicitPick: false, inferred: true };
  }

  return { selected: null, staleSaved: null, needsExplicitPick: true, inferred: false };
}

export function buildStickyWakeupPrompt(thread: {
  annotationId: string;
  stance?: string;
  intent?: string;
  messages?: Array<{ draft?: { text?: string } }>;
}, anchorText: string): string {
  const firstText = (thread.messages?.[0]?.draft?.text ?? '').replace(/\s+/g, ' ').trim();
  const tags: string[] = [];
  if (thread.stance === 'protect') tags.push('READ-ONLY / DO NOT EDIT ANCHORED FILE');
  if (thread.intent) tags.push(`Intent: ${thread.intent}`);
  const meta = tags.length ? ` [${tags.join(' · ')}]` : '';
  return `Please check sticky note ${thread.annotationId} (${anchorText}${meta}): "${firstText}". Use annotation.read to inspect its anchor and annotation.reply to respond (include a concise "intent" summarizing the concrete action if missing or refined).`;
}

export async function dispatchStickyHandoff({
  client,
  ctx,
  thread,
  target,
}: {
  client: BrowserClient;
  ctx: StickyHandoffContext;
  thread: Pick<AnnotationUpdateOutput, 'annotationId' | 'version'>;
  target: StickyHandoffTarget;
}): Promise<NoteDelivery> {
  const pid = ctx.projectId;
  if (!pid) throw new Error(uiText("Open the project to ask an Agent."));

  const actionId = crypto.randomUUID();
  const handoffMeta = {
    targetConversationId: target.channel === 'rho-conversation' ? target.conversationId : null,
    targetChannel: target.channel,
    targetLabel: target.label,
    ...(target.channel === 'external-agent' && target.principal ? { targetPrincipal: target.principal } : {}),
  };

  // Always record the targeted handoff receipt first so the workspace digest and
  // annotation epoch immediately reflect the handoff before any Agent turn reads it.
  const updated = await client.call('annotation.update', {
    projectId: pid,
    annotationId: thread.annotationId,
    expectedVersion: thread.version,
    changeId: 'handoff-' + actionId,
    handoff: handoffMeta,
  } as never);

  const { describeAnchor } = await import('@rho-workspace/plugin-annotations/ui');
  const anchorText = describeAnchor(updated);
  const prompt = buildStickyWakeupPrompt(updated as any, anchorText);

  if (target.channel === 'rho-conversation') {
    try {
      await client.call('conversation.send', {
        projectId: pid,
        conversationId: target.conversationId,
        changeId: 'note-' + actionId,
        text: prompt,
      });
    } catch (error) {
      markNoteConversationUnconfirmed(thread.annotationId, updated.version, target.conversationId);
      if (error instanceof BrowserApiError) throw error;
      throw new Error(uiText("Delivery unconfirmed. Check the conversation before sending again."));
    }
    rememberNoteConversation(thread.annotationId, target.conversationId);
    ctx.openConversation(target.conversationId);
    return {
      mode: 'dispatched',
      version: updated.version,
      targetChannel: 'rho-conversation',
      targetLabel: target.label,
      conversationId: target.conversationId,
      at: new Date().toISOString(),
    };
  }

  if (target.channel === 'new-conversation') {
    let started: { conversation: { conversationId: string } };
    try {
      started = await client.call('conversation.start', {
        projectId: pid,
        changeId: 'note-' + actionId,
        text: prompt,
        backend: target.backend,
      });
    } catch (error) {
      if (error instanceof BrowserApiError) throw error;
      throw new Error(uiText("Could not start a new Agent conversation. Check the Agent panel before retrying."));
    }
    const newConvId = started.conversation.conversationId;
    rememberNoteConversation(thread.annotationId, newConvId);
    ctx.openConversation(newConvId);
    return {
      mode: 'dispatched',
      version: updated.version,
      targetChannel: 'new-conversation',
      targetLabel: target.agentName,
      conversationId: newConvId,
      at: new Date().toISOString(),
    };
  }

  if (target.channel === 'external-agent') {
    let copied = false;
    try {
      await navigator.clipboard.writeText(prompt);
      copied = true;
    } catch {
      copied = false;
    }
    return {
      mode: copied ? 'queued-copied' : 'queued',
      version: updated.version,
      targetChannel: 'external-agent',
      targetLabel: target.agentName,
    };
  }

  try {
    await navigator.clipboard.writeText(prompt);
  } catch {
    throw new Error(uiText("Could not copy the prompt. Allow clipboard access or share the note manually."));
  }
  return {
    mode: 'copied',
    version: updated.version,
    targetChannel: 'copy-prompt',
    targetLabel: target.label,
  };
}
