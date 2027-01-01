import type { BrowserClient } from './browser.js';
import type { RhoOutput } from './contracts/contract.generated.js';
import type { ConversationDelta } from './observation.js';

export type ConversationPage = RhoOutput<'conversation.read'>;

// The server can return a complete page when the suffix is no longer known.
// Keep only the intersection of the old window and the new page's prefix.
export async function readWindow(client: BrowserClient, projectId: string, conversationId: string, limit: number, previous?: ConversationPage | null) {
  const old = previous?.conversation.conversationId === conversationId ? previous : undefined;
  const page = await client.call('conversation.read', { projectId, conversationId, limit, afterVersion: old?.conversation.version });
  if (!old || page.first <= old.first) return page;
  const first = Math.max(0, page.conversation.turns - limit);
  if (old.first > first || page.first > old.first + old.turns.length)
    return client.call('conversation.read', { projectId, conversationId, limit });
  return { ...page, first, turns: [...old.turns.slice(first - old.first, page.first - old.first), ...page.turns] };
}

// Offsets count UTF-16 code units within one text step. No concatenation
// across tools. A missing step or a mismatched prefix needs one turn read.
export function applyDelta(page: ConversationPage, event: ConversationDelta): ConversationPage | null {
  if (page.conversation.conversationId !== event.conversationId) return page;
  const turn = page.turns.at(-1);
  if (!turn || turn.id !== event.turnId || turn.state !== 'running') return page;
  const step = turn.steps[event.index];
  if (event.structureRevision !== turn.structureRevision || step?.cut ||
      (step ? event.seq !== step.seq : event.seq !== undefined && event.seq !== (turn.nextStepSeq ?? turn.steps.length))) return null;
  if (event.index !== (step ? turn.steps.length - 1 : turn.steps.length)
      || (step && (step.kind !== 'text' || step.id !== event.id)) || (step?.text?.length ?? 0) !== event.offset) return null;
  const steps = turn.steps.slice();
  steps[event.index] = { ...step, id: event.id, kind: 'text', at: event.at, text: (step?.text ?? '') + event.text };
  if (event.seq !== undefined) {
    steps[event.index]!.seq = event.seq;
    return { ...page, turns: [...page.turns.slice(0, -1), {
      ...turn, steps, nextStepSeq: event.seq + 1, answerSeq: event.seq, answerStatus: 'candidate'
    }] };
  }
  return { ...page, turns: [...page.turns.slice(0, -1), { ...turn, steps }] };
}
