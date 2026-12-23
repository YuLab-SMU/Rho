import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { applyDelta, type ConversationPage } from '../src/conversation-window.js';
import type { BrowserClient } from '../src/browser.js';

// A single repair may cover several frames. If more arrive during it,
// read the turn once more before accepting offsets again.
export function useConversationDelta(client: BrowserClient, projectId: string, conversationId: string | null,
  read: ConversationPage | null, setRead: Dispatch<SetStateAction<ConversationPage | null>>) {
  const current = useRef(read);
  current.current = read;
  useEffect(() => {
    if (!conversationId || conversationId.startsWith('x-')) return;
    const abort = new AbortController();
    let repairing = false, pending = false;
    async function repair(id: string, turnId: string) {
      repairing = true;
      try {
        do {
          pending = false;
          const page = await client.call('conversation.read', { projectId, conversationId: id, turnId }, abort.signal);
          const old = current.current;
          if (abort.signal.aborted || !old || old.conversation.conversationId !== id ||
            old.turns.at(-1)?.id !== turnId || old.turns.at(-1)?.state !== 'running' ||
            old.conversation.version > page.conversation.version) return;
          current.current = { ...old, turns: [...old.turns.slice(0, -1), ...page.turns] };
          setRead(current.current);
        } while (pending);
      } catch { /* The next frame or durable change will reconcile the turn. */ }
      finally { repairing = false; }
    }
    const stop = client.onConversationDelta(event => {
      if (event.projectId !== projectId || event.conversationId !== conversationId || !current.current) return;
      if (repairing) { pending = true; return; }
      const next = applyDelta(current.current, event);
      if (!next) { void repair(conversationId, event.turnId); return; }
      if (next === current.current) return;
      current.current = next;
      setRead(next);
    });
    return () => { stop(); abort.abort(); };
  }, [client, projectId, conversationId, setRead]);
}
