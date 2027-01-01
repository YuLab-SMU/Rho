import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { BrowserApiError, type BrowserClient } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import type { UiLocation } from '../src/ui-context.js';
import { agentTurnLimit } from '../src/conversation-presentation.js';
import { uiText } from './i18n/messages.js';
import { buildMessagePayload } from './composer-refs.js';
import type { ConversationDraft, Pending } from './use-conversation-draft.js';

type Read = RhoOutput<'conversation.read'>;
type Turn = Read['turns'][number];

interface Delivery {
  client: BrowserClient;
  projectId: string;
  openId: string | null;
  last: Turn | undefined;
  answering: boolean;
  blocked: boolean;
  session?: { backend?: Pending['backend']; continue: NonNullable<Pending['continue']> };
  uiContext?: UiLocation;
  location?: UiLocation;
  onDispatch: () => void;
  onAccepted: (message: Pending, conversationId: string, current: boolean) => void;
  onSent: () => void;
  setProblem: (problem: string) => void;
  setRead: Dispatch<SetStateAction<Read | null>>;
}

export function useConversationDelivery(composer: ConversationDraft, {
  client, projectId, openId, last, answering, blocked, session, uiContext, location,
  onDispatch, onAccepted, onSent, setProblem, setRead,
}: Delivery) {
  const { scope, draft, edit, queue, setQueue, restoreQueued, waiting, remember, refs, setRefs,
    replyQuote, setReplyQuote, setComposerExpanded, historyIdxRef } = composer;
  const [keepAnswer, keepNext] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const active = useRef(scope);
  const sessionOpen = !!session;

  // The request identity is chosen once, kept until the service answers, and reused by Retry,
  // so a lost reply never turns one message into two.
  async function deliver(next: Pending) {
    // Synchronous events can share the same render before the button is disabled.
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setProblem('');
    keepNext(false);
    remember(next);
    try {
      const request = { projectId, ...(next.keepAnswer ? { keepAnswer: true } : {}), changeId: next.changeId, text: next.text, ...(next.uiContext ? { uiContext: next.uiContext } : {}) };
      const reply = next.kind === 'start'
        ? await client.call('conversation.start', { ...request, ...(next.backend ? { backend: next.backend } : {}),
            ...(next.continue ? { continue: next.continue } : {}) })
        : await client.call('conversation.send', { ...request, conversationId: next.conversationId!,
            ...(next.continuationOf ? { continuationOf: next.continuationOf } : {}) });
      remember(null);
      if (!next.continuationOf && !next.queued) edit('');
      onAccepted(next, reply.conversation.conversationId, active.current === scope);
      if (next.kind === 'send') setRead(current => current?.conversation.conversationId === reply.conversation.conversationId
        ? { ...current, conversation: reply.conversation, turns: [...current.turns.filter(t => t.id !== reply.turn.id), reply.turn] }
        : current);
    } catch (error) {
      if (error instanceof BrowserApiError) {
        // A refusal returns the message to its original queue or draft.
        remember(null);
        if (next.queued) restoreQueued({ ...next.queued, text: next.text });
        else if (!next.continuationOf) edit(next.text);
        if (active.current === scope) setProblem(error.message);
      }
      // A transport error leaves the original request available for explicit Retry.
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function dispatchText(text: string, queued?: Pending['queued']) {
    if (!text.trim() || blocked || inFlight.current || waiting) return;
    if (queued) setQueue(prev => prev.filter(item => item.id !== queued.id));
    setComposerExpanded(false);
    historyIdxRef.current = null;
    onSent();
    const message = { keepAnswer, changeId: 'm-' + crypto.randomUUID(), text, uiContext: location };
    void deliver(openId && !sessionOpen
      ? { ...message, kind: 'send', conversationId: openId, queued }
      : { ...message, kind: 'start', ...session });
    onDispatch();
  }

  // Consume each rendered draft once, even when two clicks precede the next render.
  const submitted = useRef(false);
  useLayoutEffect(() => { submitted.current = false; }, [openId, draft, refs, replyQuote, waiting]);
  function send() {
    if (submitted.current || waiting || inFlight.current) return;
    const payload = buildMessagePayload(draft, refs, replyQuote);
    if (!payload || blocked) return;
    submitted.current = true;
    if (answering && openId && !sessionOpen) {
      const message = { id: 'q-' + crypto.randomUUID(), text: payload, refs: refs.length ? [...refs] : undefined, createdAt: Date.now() };
      setQueue(prev => [...prev, message]);
      edit('');
      setRefs([]);
      setReplyQuote(null);
      setComposerExpanded(false);
      historyIdxRef.current = null;
      return;
    }
    setRefs([]);
    setReplyQuote(null);
    dispatchText(payload);
  }

  // A Stop & send names the displayed turn and the queue item. A refused
  // stop, a plain Stop or a different thread cannot inherit that intent.
  const stopping = useRef<string | null>(null);
  const [confirmed, setConfirmed] = useState<{ turn: string; item: string } | null>(null);
  const prevAnswering = useRef(false);
  useLayoutEffect(() => {
    active.current = scope;
    keepNext(false);
    prevAnswering.current = false;
    setConfirmed(null);
  }, [scope]);

  async function stop(item?: string) {
    if (!openId || !last || stopping.current === last.id) return;
    stopping.current = last.id;
    try {
      const { turn } = await client.call('conversation.stop', { projectId, conversationId: openId, turnId: last.id });
      if (active.current !== scope || turn.id !== last.id) return;
      setRead(current => current?.conversation.conversationId === openId
        ? { ...current, turns: current.turns.map(t => t.id === turn.id && t.state === 'running' ? turn : t) } : current);
      if (item) setConfirmed({ turn: turn.id, item });
    } catch (error) {
      if (active.current === scope) setProblem(error instanceof Error ? error.message : uiText("Rho couldn't confirm the stop request — refresh to check whether the Agent stopped."));
    } finally {
      if (stopping.current === last.id) stopping.current = null;
    }
  }

  function sendNextQueued() {
    if (!queue.length || !openId || sessionOpen || busy || waiting || blocked) return;
    const { text, ...queued } = queue[0]!;
    if (answering) void stop(queued.id);
    else dispatchText(text, queued);
  }

  useEffect(() => {
    const wasAnswering = prevAnswering.current;
    prevAnswering.current = answering;
    if (answering) return;
    const forced = confirmed && confirmed.turn === last?.id && last.state === 'stopped' && confirmed.item === queue[0]?.id;
    if (confirmed) setConfirmed(null);
    if (forced || (wasAnswering && last?.state === 'completed')) sendNextQueued();
  }, [answering, last?.id, last?.state, confirmed, scope]);

  function continueWork(turn: Turn) {
    if (!openId || busy || waiting || answering || !agentTurnLimit(turn)) return;
    onSent();
    void deliver({ keepAnswer, kind: 'send', conversationId: openId, changeId: 'm-' + crypto.randomUUID(), continuationOf: turn.id, uiContext,
      text: 'Continue the unfinished work from the original task. First inspect the retained results and the state of any work that may still be running. Do not repeat completed actions merely to recover context. Finish what remains and report any uncertainty.' });
  }

  const canSend = !busy && !waiting && !blocked && Boolean(draft.trim() || refs.length);
  const canQueue = Boolean(answering && openId && !sessionOpen && canSend);
  return { keepAnswer, keepNext, busy, send, stop, sendNextQueued, canSend, canQueue, answering, continueWork,
    retry: () => { if (waiting) void deliver(waiting); } };
}

export type ConversationDelivery = ReturnType<typeof useConversationDelivery>;
