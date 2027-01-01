import { uiText } from './i18n/messages.js';
import { useEffect, useRef, useState, type RefObject, type SetStateAction } from 'react';
import type { UiLocation } from '../src/ui-context.js';
import type { Backend } from './agent-settings.js';
import { loadStash, saveStash, type ContextRefItem, type ReplyQuote, type StashEntry } from './composer-refs.js';
import type { QueuedMessage } from './conversation-tools.js';

export type Pending = { keepAnswer?: boolean; kind: 'start' | 'send'; changeId: string; text: string; queued?: Omit<QueuedMessage, 'text'>; uiContext?: UiLocation; conversationId?: string; continuationOf?: string; backend?: Backend; continue?: { session: string; copy: boolean; mode?: 'native' | 'context-fork' } };
export const stored = (key: string) => { try { return sessionStorage.getItem(key); } catch { return null; } };
export const store = (key: string, value: string | null) => { try { if (value === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, value); return true; } catch { return false; } };
const loadQueue = (key: string): QueuedMessage[] => {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is QueuedMessage => Boolean(x && typeof x.id === 'string' && typeof x.text === 'string')) : [];
  } catch { return []; }
};
const saveQueue = (key: string, items: readonly QueuedMessage[]) => {
  try {
    if (!items.length) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(items));
  } catch { /* ignore */ }
};

function readPending(key: string, openId: string | null): Pending | null {
  try {
    const saved: Pending | null = JSON.parse(stored(key) ?? 'null');
    if (!saved || typeof saved.changeId !== 'string' || !saved.changeId || typeof saved.text !== 'string') return null;
    const target = saved.kind === 'start' ? saved.continue?.session ?? null : saved.conversationId;
    return target === openId && (saved.kind === 'start' || saved.kind === 'send') ? saved : null;
  } catch { return null; }
}

// Each acknowledgement belongs to the composer that submitted the request.
// A delayed reply may clear its stored draft while a different one is visible.
export function useConversationDraft(projectId: string, openId: string | null,
  input: RefObject<HTMLTextAreaElement | null>, setProblem: (message: string) => void) {
  const scope = projectId + ':' + (openId ?? 'new');
  const draftKey = 'rho.conversation.draft.v1:' + scope;
  const queueKey = 'rho.conversation.queue.v1:' + scope;
  const pendingKey = 'rho.conversation.pending.v1:' + scope;
  const legacyKey = 'rho.conversation.pending.v1:' + projectId;
  function load() {
    return {
      scope, draft: stored(draftKey) ?? '', queue: loadQueue(queueKey),
      waiting: readPending(pendingKey, openId) ?? readPending(legacyKey, openId),
    };
  }
  const [state, setState] = useState(load);
  if (state.scope !== scope) setState(load());
  const { draft, queue, waiting } = state;
  useEffect(() => { saveQueue(queueKey, queue); }, [queueKey, queue]);

  function setQueue(update: SetStateAction<QueuedMessage[]>) {
    setState(prev => prev.scope !== scope ? prev : {
      ...prev, queue: typeof update === 'function' ? update(prev.queue) : update,
    });
  }
  function restoreQueued(message: QueuedMessage) {
    const prepend = (items: QueuedMessage[]) => [message, ...items.filter(item => item.id !== message.id)];
    // The user may already have switched away from this conversation.
    saveQueue(queueKey, prepend(loadQueue(queueKey)));
    setQueue(prepend);
  }
  function remember(next: Pending | null) {
    store(pendingKey, next && JSON.stringify(next));
    if (!next && readPending(legacyKey, openId)) store(legacyKey, null);
    setState(prev => prev.scope === scope ? { ...prev, waiting: next } : prev);
  }
  function edit(text: string) {
    setState(prev => prev.scope === scope ? { ...prev, draft: text } : prev);
    if (!store(draftKey, text || null)) setProblem(uiText("Browser storage couldn't save this draft — send or copy it before closing this panel."));
  }

  const [stash, setStash] = useState<StashEntry[]>(() => loadStash());
  const [stashOpen, setStashOpen] = useState(false);
  const historyIdxRef = useRef<number | null>(null), historyStashRef = useRef('');
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [refs, setRefs] = useState<ContextRefItem[]>([]);
  const [replyQuote, setReplyQuote] = useState<ReplyQuote | null>(null);
  useEffect(() => {
    historyIdxRef.current = null;
    setComposerExpanded(false);
    setRefs([]);
    setReplyQuote(null);
  }, [scope]);

  function startQuote(author: string, excerpt: string, turnId?: string) {
    const clean = excerpt.trim().replace(/\n{3,}/g, '\n\n').slice(0, 500);
    if (!clean) return;
    setReplyQuote({ author, excerpt: clean, turnId });
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  }

  function stashCurrentOrToggle() {
    const trimmed = draft.trim();
    if (trimmed) {
      const entry: StashEntry = { id: 's-' + crypto.randomUUID(), text: trimmed, at: Date.now() };
      const next = [entry, ...stash].slice(0, 20);
      setStash(next);
      saveStash(next);
      edit('');
      setStashOpen(false);
      return;
    }
    if (stash.length === 1) {
      const only = stash[0]!;
      const next = stash.slice(1);
      setStash(next);
      saveStash(next);
      edit(only.text);
      setStashOpen(false);
      requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
      return;
    }
    if (stash.length > 1) setStashOpen(v => !v);
  }
  function restoreStash(id: string) {
    const target = stash.find(e => e.id === id);
    if (!target) return;
    const next = stash.filter(e => e.id !== id);
    setStash(next);
    saveStash(next);
    const merged = draft.trim() ? draft.trimEnd() + '\n\n' + target.text : target.text;
    edit(merged);
    setStashOpen(false);
    requestAnimationFrame(() => {
      input.current?.focus({ preventScroll: true });
      input.current?.setSelectionRange(merged.length, merged.length);
    });
  }
  function deleteStash(id: string) {
    const next = stash.filter(e => e.id !== id);
    setStash(next);
    saveStash(next);
    if (!next.length) setStashOpen(false);
  }

  return {
    input, scope, refs, setRefs, replyQuote, setReplyQuote, startQuote, composerExpanded, setComposerExpanded,
    draft, edit, queue, setQueue, restoreQueued, waiting, remember, historyIdxRef, historyStashRef,
    stash, stashOpen, setStashOpen, stashCurrentOrToggle, restoreStash, deleteStash,
  };
}

export type ConversationDraft = ReturnType<typeof useConversationDraft>;
