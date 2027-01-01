import type { Turn } from '../conversation-types.js';

// Some earlier clients validate every field. A full refresh for them
// still carries the old cut/omitted flags and the actual marked text.
// Only project after authorization and dispatch, never into saved rows.
function legacyTurn(t: Turn) {
  const { saveFailed, structureRevision, nextStepSeq, answerSeq, answerStatus,
    keepAnswer, answerArchive, answerRange, folded, activityFiles, referencesPartial,
    losses, descriptionsPartial, steps, permissions, ...original } = t;
  const notes: string[] = [];
  if (saveFailed) notes.push('The latest updates could not be saved.');
  if (answerStatus === 'missing') notes.push('Part of the reply was not received.');
  if (permissions?.some(p => p.delivery === 'unknown')) notes.push('Delivery of the saved choice is unconfirmed.');
  if (notes.length) original.problem = [original.problem, ...notes].filter(Boolean).join(' ');
  return { ...original,
    steps: steps.map(({ seq, gap, detailCut, outputOmitted, ...step }) => {
      if (gap || (step.kind === 'text' && seq !== undefined && seq === answerSeq && answerStatus === 'partial')) step.cut = true;
      if (detailCut) { delete step.detail; delete step.purpose; }
      return step;
    }),
    ...(permissions ? { permissions: permissions.map(({ delivery, ...p }) => p) } : {}) };
}

export function legacyConversationOutput(method: string, value: unknown) {
  if (method === 'conversation.read') {
    const { archivedAnswer, turns, ...page } = value as { archivedAnswer?: string; turns: Turn[] };
    return { ...page, turns: turns.map(legacyTurn) };
  }
  if (['conversation.start', 'conversation.send', 'conversation.decide', 'conversation.permission', 'conversation.stop'].includes(method)) {
    const reply = value as { turn: Turn };
    return { ...reply, turn: legacyTurn(reply.turn) };
  }
  return value;
}
