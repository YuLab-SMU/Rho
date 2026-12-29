import { uiText } from './i18n/messages.js';
import type { EpistemicStance } from '@rho-workspace/plugin-annotations/ui';
import type { RunningSessionNow } from '../src/studio-agents.js';
import type { NoteDelivery, StudioCollabValue } from './studio-collab.js';

export const stanceCopy: Record<EpistemicStance, { label: () => string; hint: () => string }> = {
  revise: {
    label: () => uiText("Revise"),
    hint: () => uiText("Confirm revision and propagate downstream"),
  },
  audit: {
    label: () => uiText("Audit"),
    hint: () => uiText("Verify prerequisites before changing"),
  },
  protect: {
    label: () => uiText("Protect"),
    hint: () => uiText("Keep baseline untouched"),
  },
  compare: {
    label: () => uiText("Compare"),
    hint: () => uiText("Compare versions without overwriting"),
  },
};

export function stanceLabel(stance: string | undefined): string {
  if (!stance) return '';
  const entry = stanceCopy[stance as EpistemicStance];
  return entry ? entry.label() : stance;
}

export function localizeAnchorLabel(raw: string): string {
  const singleCol = raw.match(/^Column\s+(.+)$/);
  if (singleCol) return uiText("Col {0}", singleCol[1]!);
  const multiCol = raw.match(/^Columns\s+(.+)$/);
  if (multiCol) return uiText("Cols {0}", multiCol[1]!);
  return raw;
}

export function shortClock(iso: string | undefined): string {
  if (!iso) return '';
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  if (ms < 45_000) return uiText("just now");
  if (ms < 3_600_000) return `${Math.max(1, Math.floor(ms / 60_000))}m`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h`;
  return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function isLocalAuthor(author: string | undefined, principalId?: string): boolean {
  if (!author || author.startsWith('agent:')) return false;
  return !principalId
    || author === principalId
    || author === 'browser:local'
    || author === 'operator';
}

export interface NoteLiveActivity {
  state: 'working' | 'waiting-input';
  agentName: string;
  markName: string;
  conversationId: string | null;
  stepText: string | null;
  hasRead: boolean;
  startedAt: string | null;
}

export interface NoteFailedDelivery {
  agentName: string;
  conversationId: string;
}

export interface StickyReceipt {
  tone: 'agent' | 'working' | 'waiting' | 'failed' | 'replied' | 'read' | 'handed' | 'open';
  shortText: string;
  title: string;
  who: { name: string; markName: string; isAgent: boolean } | null;
  live?: NoteLiveActivity | null;
  failed?: NoteFailedDelivery | null;
}

// Ephemeral in-tab memory mapping annotationId -> started/dispatched conversationId so newly
// created conversations sync immediately before snapshot/handoff persistence catches up.
const recentNoteConversations = new Map<string, { conversationId: string; at: number }>();
// Track handoff attempts where conversation.send was explicitly refused (e.g. still answering)
// or left unconfirmed, so the card does not falsely show the conversation's earlier turn as live work.
const unconfirmedNoteConversations = new Map<string, { version: number; conversationId: string; at: number }>();

export function rememberNoteConversation(annotationId: string, conversationId: string): void {
  if (!annotationId || !conversationId) return;
  unconfirmedNoteConversations.delete(annotationId);
  recentNoteConversations.set(annotationId, { conversationId, at: Date.now() });
  if (recentNoteConversations.size > 64) {
    const oldest = recentNoteConversations.keys().next().value;
    if (oldest) recentNoteConversations.delete(oldest);
  }
}

export function markNoteConversationUnconfirmed(annotationId: string, version: number, conversationId: string): void {
  if (!annotationId || !conversationId) return;
  unconfirmedNoteConversations.set(annotationId, { version, conversationId, at: Date.now() });
  if (unconfirmedNoteConversations.size > 64) {
    const oldest = unconfirmedNoteConversations.keys().next().value;
    if (oldest) unconfirmedNoteConversations.delete(oldest);
  }
}

function isUnconfirmedNoteConversation(annotationId: string, version: number | undefined, conversationId: string): boolean {
  const entry = unconfirmedNoteConversations.get(annotationId);
  if (!entry) return false;
  if (Date.now() - entry.at > 6 * 3_600_000) {
    unconfirmedNoteConversations.delete(annotationId);
    return false;
  }
  return entry.conversationId === conversationId && (version === undefined || entry.version === version);
}

export function readRememberedNoteConversation(annotationId: string): string | null {
  const entry = recentNoteConversations.get(annotationId);
  if (!entry) return null;
  if (Date.now() - entry.at > 6 * 3_600_000) {
    recentNoteConversations.delete(annotationId);
    return null;
  }
  return entry.conversationId;
}

function compactTarget(raw: string | null | undefined, maxChars = 22): string {
  if (!raw) return '';
  const tail = raw.includes('/') ? raw.split('/').at(-1)! : raw;
  const clean = tail.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return clean.slice(0, maxChars - 1).trimEnd() + '…';
}

function describeRunningSessionStep(session: RunningSessionNow | undefined, hasRead: boolean, hasConversation = false): string | null {
  if (session?.waiting) return hasConversation ? uiText("Click to review") : null;
  const latest = session?.latestAction;
  const op = (latest?.operation ?? '').toLowerCase();
  const rawJoined = `${latest?.verb ?? ''} ${latest?.target ?? ''}`;

  if (op === 'annotation.reply' || /\bannotation\.reply\b/i.test(rawJoined)) return uiText("Writing reply…");
  if (op === 'annotation.read' || /\bannotation\.read\b/i.test(rawJoined)) {
    return uiText("Read note · analyzing…");
  }
  if (op.startsWith('graph.') || /\brho_graph_read\b/i.test(rawJoined)) return uiText("Checking work graph");
  if (op.startsWith('figure.') || /\brho_visual_read\b/i.test(rawJoined)) return uiText("Inspecting figure");
  if (op.startsWith('table.')) return uiText("Inspecting table");
  if (op.startsWith('kernel.') || op.startsWith('object.') || /\brho_kernel_run\b/i.test(rawJoined)) {
    return uiText("Running code");
  }

  const latestFile = session?.files.at(-1);
  if (latestFile) {
    const name = compactTarget(latestFile.path);
    if (latestFile.action === 'edit' || latestFile.action === 'write') return uiText("Editing {0}", name);
    if (latestFile.action === 'run') return uiText("Running {0}", name);
    return uiText("Reading {0}", name);
  }

  if (latest?.action === 'execute') return uiText("Running command");
  if (latest?.action === 'search') return uiText("Searching workspace");
  if (latest?.verb && !/^mcp__/i.test(latest.verb) && !/mcp__/i.test(latest.target ?? '')) {
    const target = compactTarget(latest.target);
    const phrase = target ? `${latest.verb} ${target}` : latest.verb;
    if (phrase.length <= 28) return phrase;
  }
  return hasRead ? uiText("Analyzing note…") : null;
}

function parseIsoMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Resolves live, honest Agent execution activity tied specifically to this sticky note
 * (running Rho conversation, explicit claim, or active external MCP Agent).
 * Returns `null` as soon as the Agent replies or stops working so animations never stay stuck.
 */
export function resolveNoteLiveActivity(
  thread: any,
  collab: Pick<StudioCollabValue, 'runningSessions' | 'handoffContext' | 'agentInfo'> | null | undefined,
  delivery: NoteDelivery | null = null,
): NoteLiveActivity | null {
  if (!thread || thread.status === 'resolved' || !collab) return null;
  const messages: any[] = Array.isArray(thread.messages) ? thread.messages : [];
  const first = messages[0];
  const isAgentAuthored = typeof first?.author === 'string' && first.author.startsWith('agent:');

  let lastHumanMs = 0;
  let lastAgentReplyMs = 0;
  for (const m of messages) {
    const at = parseIsoMs(m?.at);
    if (typeof m?.author === 'string' && m.author.startsWith('agent:')) {
      if (at > lastAgentReplyMs) lastAgentReplyMs = at;
    } else if (at > lastHumanMs) {
      lastHumanMs = at;
    }
  }
  const handoffMs = parseIsoMs(thread.handoff?.requestedAt);
  const deliveryMs = delivery && delivery.version === thread.version ? parseIsoMs(delivery.at) : 0;
  const triggerMs = Math.max(lastHumanMs, handoffMs, deliveryMs);

  // If an Agent has already posted a reply after the latest human message or handoff, stop pulsing.
  if (isAgentAuthored && lastHumanMs === 0 && handoffMs === 0) return null;
  if (!isAgentAuthored && lastAgentReplyMs > 0 && lastAgentReplyMs >= triggerMs) return null;
  if (isAgentAuthored && lastAgentReplyMs > lastHumanMs && lastAgentReplyMs >= handoffMs) return null;

  const reads: Array<{ principal: string; at: string; versionRead: number }> = Array.isArray(thread.reads) ? thread.reads : [];
  const sortedReads = [...reads].sort((a, b) => parseIsoMs(b.at) - parseIsoMs(a.at));
  const latestRead = sortedReads[0] ?? null;
  const hasRead = Boolean(latestRead && (lastHumanMs === 0 || parseIsoMs(latestRead.at) >= lastHumanMs - 5_000));

  // 1. Live running Rho conversation directly linked to this sticky note.
  const runningSessions = (collab.runningSessions ?? []).filter(s => s.running);
  const snapshotConvs = (collab.handoffContext?.snapshot?.conversations ?? []).filter(c => !c.trashedAt && c.state === 'running');
  const sessionById = new Map<string, RunningSessionNow>();
  for (const s of runningSessions) sessionById.set(s.conversationId, s);
  const convById = new Map<string, (typeof snapshotConvs)[number]>();
  for (const c of snapshotConvs) convById.set(c.conversationId, c);

  const runningIds = new Set<string>([...sessionById.keys(), ...convById.keys()]);
  const annotationId: string = typeof thread.annotationId === 'string' ? thread.annotationId : '';
  const targetConvId = typeof thread.handoff?.targetConversationId === 'string'
    && !(annotationId && isUnconfirmedNoteConversation(annotationId, typeof thread.version === 'number' ? thread.version : undefined, thread.handoff.targetConversationId))
    ? thread.handoff.targetConversationId
    : null;
  const deliveryConvId = delivery?.conversationId ?? null;
  const rememberedConvId = annotationId ? readRememberedNoteConversation(annotationId) : null;

  let matchedConvId: string | null = null;
  for (const direct of [deliveryConvId, targetConvId, rememberedConvId]) {
    if (direct && runningIds.has(direct)) {
      matchedConvId = direct;
      break;
    }
  }
  if (!matchedConvId && annotationId) {
    for (const cid of runningIds) {
      const title = sessionById.get(cid)?.title ?? convById.get(cid)?.title ?? '';
      if (title.includes(annotationId)) {
        matchedConvId = cid;
        break;
      }
    }
  }
  if (!matchedConvId && sortedReads.length > 0) {
    for (const r of sortedReads) {
      if (lastHumanMs > 0 && parseIsoMs(r.at) < lastHumanMs - 5_000) continue;
      for (const c of snapshotConvs) {
        if (c.principal && c.principal === r.principal) {
          matchedConvId = c.conversationId;
          break;
        }
      }
      if (matchedConvId) break;
    }
  }

  if (matchedConvId) {
    const session = sessionById.get(matchedConvId);
    const conv = convById.get(matchedConvId);
    const waiting = Boolean(session?.waiting || conv?.waitingPermission);
    const rawAgent = session?.agent
      || (conv?.principal ? collab.agentInfo(conv.principal).name : '')
      || (conv?.backend === 'codex-acp' ? 'Codex' : conv?.backend === 'claude-acp' ? 'Claude Code' : 'Agent');
    const who = conv?.principal ? collab.agentInfo(conv.principal) : { name: rawAgent, markName: rawAgent, isAgent: true };
    const agentName = session?.agent || who.name || 'Agent';
    return {
      state: waiting ? 'waiting-input' : 'working',
      agentName,
      markName: who.markName || agentName,
      conversationId: matchedConvId,
      stepText: describeRunningSessionStep(session, hasRead, Boolean(matchedConvId)),
      hasRead,
      startedAt: session?.lastAt ?? conv?.lastAt ?? thread.handoff?.requestedAt ?? null,
    };
  }

  // 2. Explicit active claim on the note (`annotation.claim` with unexpired lease).
  const activeClaim = thread.claim && typeof thread.claim.expiresAt === 'string' && parseIsoMs(thread.claim.expiresAt) > Date.now()
    ? thread.claim
    : null;
  if (activeClaim) {
    const who = collab.agentInfo(activeClaim.label || activeClaim.principal);
    return {
      state: 'working',
      agentName: activeClaim.label || who.name,
      markName: who.markName,
      conversationId: null,
      stepText: hasRead ? uiText("Analyzing note…") : null,
      hasRead,
      startedAt: activeClaim.claimedAt ?? null,
    };
  }

  // 3. Live operating external MCP Agent that read or was specifically targeted for this note.
  const connectAgents = collab.handoffContext?.connectAgents ?? [];
  const operatingExternals = connectAgents.filter(a => a.operating);
  if (operatingExternals.length > 0) {
    if (latestRead && hasRead) {
      const matched = operatingExternals.find(a => a.principals.includes(latestRead.principal));
      if (matched) {
        return {
          state: 'working',
          agentName: matched.name,
          markName: matched.markName,
          conversationId: null,
          stepText: uiText("Active via MCP…"),
          hasRead: true,
          startedAt: latestRead.at ?? null,
        };
      }
    }
    const targetPrincipal = thread.handoff?.targetChannel === 'external-agent' ? thread.handoff.targetPrincipal : null;
    if (targetPrincipal) {
      const matched = operatingExternals.find(a => a.principals.includes(targetPrincipal));
      if (matched) {
        return {
          state: 'working',
          agentName: matched.name,
          markName: matched.markName,
          conversationId: null,
          stepText: uiText("Active via MCP…"),
          hasRead,
          startedAt: thread.handoff?.requestedAt ?? null,
        };
      }
    }
  }

  return null;
}

/**
 * Detects when the conversation a sticky note was just handed off to failed without replying,
 * so the sticky card reports the failure honestly instead of showing a misleading "Sent" pill.
 */
export function resolveNoteFailedDelivery(
  thread: any,
  collab: Pick<StudioCollabValue, 'handoffContext' | 'agentInfo'> | null | undefined,
  delivery: NoteDelivery | null = null,
): NoteFailedDelivery | null {
  if (!thread || thread.status === 'resolved' || !collab) return null;
  const messages: any[] = Array.isArray(thread.messages) ? thread.messages : [];
  let lastHumanMs = 0;
  let lastAgentReplyMs = 0;
  for (const m of messages) {
    const at = parseIsoMs(m?.at);
    if (typeof m?.author === 'string' && m.author.startsWith('agent:')) {
      if (at > lastAgentReplyMs) lastAgentReplyMs = at;
    } else if (at > lastHumanMs) {
      lastHumanMs = at;
    }
  }
  const handoffMs = parseIsoMs(thread.handoff?.requestedAt);
  const deliveryMs = delivery && delivery.version === thread.version ? parseIsoMs(delivery.at) : 0;
  const triggerMs = Math.max(lastHumanMs, handoffMs, deliveryMs);
  if (triggerMs === 0 || (lastAgentReplyMs > 0 && lastAgentReplyMs >= triggerMs)) return null;

  const convs = (collab.handoffContext?.snapshot?.conversations ?? []).filter(c => !c.trashedAt);
  const annotationId: string = typeof thread.annotationId === 'string' ? thread.annotationId : '';
  const candidates = [
    delivery?.conversationId ?? null,
    typeof thread.handoff?.targetConversationId === 'string' ? thread.handoff.targetConversationId : null,
    annotationId ? readRememberedNoteConversation(annotationId) : null,
  ].filter((x): x is string => Boolean(x));

  let matched = convs.find(c => candidates.includes(c.conversationId));
  if (!matched && annotationId) {
    matched = convs.find(c => (c.title ?? '').includes(annotationId));
  }
  if (!matched || matched.state !== 'failed') return null;
  if (parseIsoMs(matched.lastAt) < triggerMs - 5_000) return null;
  const agentName = matched.principal
    ? collab.agentInfo(matched.principal).name
    : (matched.adapter?.name || (matched.backend === 'codex-acp' ? 'Codex' : matched.backend === 'claude-acp' ? 'Claude Code' : 'Agent'));
  return { agentName, conversationId: matched.conversationId };
}

export function deliveryNoticeText(res: NoteDelivery): string {
  const who = res.targetLabel;
  if (res.mode === 'dispatched') return who ? uiText("Sent to {0}.", who) : uiText("Sent to active Agent.");
  if (res.mode === 'queued-copied') {
    return who
      ? uiText("Prompt copied — paste into {0} to wake it now, or wait for it to read via MCP.", who)
      : uiText("Prompt copied — paste into your external Agent window, or wait for it to read via MCP.");
  }
  if (res.mode === 'queued') {
    return who
      ? uiText("Shared for {0} to read on its next MCP call.", who)
      : uiText("Shared for your external Agent to read on its next MCP call.");
  }
  return uiText("Prompt copied to clipboard.");
}

export function deliveryReceipt(
  thread: any,
  agentInfo: (p: string) => { name: string; markName: string; isAgent: boolean },
  delivery: NoteDelivery | null = null,
  liveActivity: NoteLiveActivity | null = null,
  failedDelivery: NoteFailedDelivery | null = null,
): StickyReceipt {
  if (liveActivity) {
    const who = { name: liveActivity.agentName, markName: liveActivity.markName, isAgent: true };
    if (liveActivity.state === 'waiting-input') {
      return {
        tone: 'waiting',
        shortText: uiText("{0} · needs approval", liveActivity.agentName),
        title: uiText("{0} is waiting for your approval — click to open conversation", liveActivity.agentName),
        who,
        live: liveActivity,
      };
    }
    return {
      tone: 'working',
      shortText: uiText("Working · {0}", liveActivity.agentName),
      title: liveActivity.stepText
        ? `${liveActivity.agentName} · ${liveActivity.stepText}`
        : uiText("{0} is currently working on this note", liveActivity.agentName),
      who,
      live: liveActivity,
    };
  }
  if (failedDelivery) {
    return {
      tone: 'failed',
      shortText: uiText("Failed · {0}", failedDelivery.agentName),
      title: uiText("{0} failed to answer — click to inspect", failedDelivery.agentName),
      who: { name: failedDelivery.agentName, markName: failedDelivery.agentName, isAgent: true },
      failed: failedDelivery,
    };
  }
  const messages: any[] = Array.isArray(thread.messages) ? thread.messages : [];
  const first = messages[0];
  const isAgentAuthored = typeof first?.author === 'string' && first.author.startsWith('agent:');
  if (isAgentAuthored) {
    return {
      tone: 'agent',
      shortText: uiText("Note · not computed"),
      title: uiText("Agent explanation note — not a computed scientific result"),
      who: agentInfo(first.author),
    };
  }
  const agentReply = [...messages].reverse().find(m => typeof m.author === 'string' && m.author.startsWith('agent:'));
  if (agentReply) {
    const who = agentInfo(agentReply.author);
    return {
      tone: 'replied',
      shortText: uiText("Replied · {0}", shortClock(agentReply.at)),
      title: uiText("Replied by {0}", who.name),
      who,
    };
  }
  const activeClaim = thread.claim && typeof thread.claim.expiresAt === 'string' && Date.parse(thread.claim.expiresAt) > Date.now()
    ? thread.claim
    : null;
  if (activeClaim) {
    const who = agentInfo(activeClaim.label || activeClaim.principal);
    return {
      tone: 'read',
      shortText: uiText("Working · {0}", activeClaim.label || who.name),
      title: uiText("{0} is currently handling this note ({1})", activeClaim.label || who.name, shortClock(activeClaim.claimedAt)),
      who,
    };
  }
  const reads: Array<{ principal: string; at: string; versionRead: number }> = Array.isArray(thread.reads) ? thread.reads : [];
  const latestRead = [...reads].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  if (latestRead) {
    const who = agentInfo(latestRead.principal);
    return {
      tone: 'read',
      shortText: uiText("Read by {0}", who.name),
      title: uiText("Read by {0} ({1})", who.name, shortClock(latestRead.at)),
      who,
    };
  }
  if (thread.handoff?.requestedAt) {
    const targetLabel = (delivery && delivery.version === thread.version ? delivery.targetLabel : undefined)
      ?? (typeof thread.handoff.targetLabel === 'string' ? thread.handoff.targetLabel : undefined);
    const channel = (delivery && delivery.version === thread.version ? delivery.targetChannel : undefined)
      ?? thread.handoff.targetChannel;
    if (delivery && delivery.version === thread.version) {
      if (delivery.mode === 'dispatched') {
        return {
          tone: 'handed',
          shortText: targetLabel ? uiText("Sent · {0}", targetLabel) : uiText("Sent to Agent"),
          title: targetLabel ? uiText("Message sent to {0}", targetLabel) : uiText("Message sent to the conversation"),
          who: null,
        };
      }
      if (delivery.mode === 'queued-copied') {
        return {
          tone: 'handed',
          shortText: uiText("Copied · paste in external"),
          title: targetLabel
            ? uiText("Prompt copied — paste into {0} to wake it now, or wait for it to read via MCP.", targetLabel)
            : uiText("Prompt copied — paste into your external Agent window, or wait for it to read via MCP."),
          who: null,
        };
      }
      if (delivery.mode === 'queued') {
        return {
          tone: 'handed',
          shortText: targetLabel ? uiText("Waiting for {0}", targetLabel) : uiText("Waiting for external Agent"),
          title: targetLabel
            ? uiText("Shared for {0} to read on its next MCP call.", targetLabel)
            : uiText("Shared for your external Agent to read on its next MCP call."),
          who: null,
        };
      }
      return {
        tone: 'handed',
        shortText: uiText("Prompt copied"),
        title: uiText("Paste the prompt into your Agent conversation."),
        who: null,
      };
    }
    if (channel === 'external-agent' && targetLabel) {
      return {
        tone: 'handed',
        shortText: uiText("Waiting for {0}", targetLabel),
        title: uiText("Shared for {0} to read on its next MCP call — or nudge again to copy the prompt.", targetLabel),
        who: null,
      };
    }
    if (channel === 'copy-prompt') {
      return {
        tone: 'handed',
        shortText: uiText("Requested"),
        title: uiText("Handoff requested. Copy and paste the prompt into your Agent window if not sent yet."),
        who: null,
      };
    }
    if (targetLabel) {
      return {
        tone: 'handed',
        shortText: uiText("Requested · {0}", targetLabel),
        title: uiText("Handoff requested for {0}. Check the conversation to confirm delivery.", targetLabel),
        who: null,
      };
    }
    return {
      tone: 'handed',
      shortText: uiText("Requested"),
      title: uiText("Handoff requested. Check the conversation to confirm delivery."),
      who: null,
    };
  }
  return {
    tone: 'open',
    shortText: uiText("Shared"),
    title: uiText("Visible to connected Agents in this workspace"),
    who: null,
  };
}

// Lightweight ephemeral focus handoff so jumping from ReviewDrawer can open & focus
// the exact sticky note even if its Studio view mounts asynchronously right after.
export interface StickyFocusRequest {
  annotationId: string;
  path?: string | null;
  expiresAt: number;
}

const FOCUS_EVENT = 'rho:sticky-focus';
let pendingFocus: StickyFocusRequest | null = null;

export function requestStickyFocus(annotationId: string, path?: string | null): void {
  if (typeof window === 'undefined') return;
  const detail: StickyFocusRequest = { annotationId, path: path ?? null, expiresAt: Date.now() + 2500 };
  pendingFocus = detail;
  window.dispatchEvent(new CustomEvent(FOCUS_EVENT, { detail }));
}

export function subscribeStickyFocus(handler: (req: StickyFocusRequest) => boolean): () => void {
  if (typeof window === 'undefined') return () => {};
  const deliver = (req: StickyFocusRequest | null) => {
    if (!req || req.expiresAt < Date.now()) {
      if (pendingFocus === req) pendingFocus = null;
      return;
    }
    if (handler(req) && pendingFocus?.annotationId === req.annotationId) {
      pendingFocus = null;
    }
  };
  deliver(pendingFocus);
  const onEvent = (e: Event) => deliver((e as CustomEvent<StickyFocusRequest>).detail);
  window.addEventListener(FOCUS_EVENT, onEvent);
  return () => window.removeEventListener(FOCUS_EVENT, onEvent);
}
