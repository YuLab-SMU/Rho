import { uiText } from './i18n/messages.js';
import type { EpistemicStance } from '@rho-workspace/plugin-annotations/ui';
import type { NoteDelivery } from './studio-collab.js';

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

export interface StickyReceipt {
  tone: 'agent' | 'replied' | 'read' | 'handed' | 'open';
  shortText: string;
  title: string;
  who: { name: string; markName: string; isAgent: boolean } | null;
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
): StickyReceipt {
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
