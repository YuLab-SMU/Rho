import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { applyDelta, reconcile, type ConversationPage } from '../src/conversation-window.js';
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
          current.current = reconcile(old, { ...page, first: old.first, turns: [...old.turns.slice(0, -1), ...page.turns] });
          setRead(current.current);
        } while (pending);
      } catch { /* The next frame or durable change will reconcile the turn. */ }
      finally { repairing = false; }
    }
    // Retry after the 250 ms durable checkpoint. A failed final save cannot
    // publish a journal event, so recheck quiet running turns as well.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastActivity = Date.now();
    const quiet = setInterval(() => {
      const t = current.current?.turns.at(-1);
      if (!repairing && t?.state === 'running' && Date.now() - lastActivity > 4500) {
        lastActivity = Date.now(); void repair(conversationId!, t.id);
      }
    }, 5000);
    const stop = client.onConversationDelta(event => {
      if (event.projectId !== projectId || event.conversationId !== conversationId || !current.current) return;
      lastActivity = Date.now();
      if (repairing || timer) { pending = true; return; }
      const next = applyDelta(current.current, event);
      if (!next) {
        timer = setTimeout(() => { timer = undefined; void repair(conversationId, event.turnId); }, 300);
        return;
      }
      if (next === current.current) return;
      current.current = next;
      setRead(next);
    });
    return () => { stop(); abort.abort(); clearTimeout(timer); clearInterval(quiet); };
  }, [client, projectId, conversationId, setRead]);
}
