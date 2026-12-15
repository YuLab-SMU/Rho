import { mergeText, span } from '@rho-workspace/plugin-documents';
import { canonical, digest, Fault, requireThat } from '@rho-workspace/plugin-contracts';
import { readOpenAnnotationSummaries } from '@rho-workspace/plugin-annotations';
import type { Plugins } from '../plugins.js';
import type { Principal, Project } from '../state.js';
import { computeNotesSectionEdit, projectNotesPath, renderNotesSection } from '../project-notes.js';
import { readColdManagedOperations, type WorkLayersService } from '../graph/service.js';

export interface NotesAppendContext {
  project: Project;
  principal: Principal;
  owners: ReturnType<Plugins['project']>;
  workGraph: WorkLayersService;
  emit: (p: Project, type: string, subject: string) => Promise<void>;
}

export async function handleNotesAppend(ctx: NotesAppendContext, b: any) {
  const { project: p, principal, owners, workGraph, emit } = ctx;
  const docs = owners.need('documents');
  const sessionId = String(b.sessionId ?? principal.conversationId ?? principal.id);
  const rendered = renderNotesSection(sessionId, { title: b.title, sections: b.sections, body: b.body });
  const opened = await docs.open(projectNotesPath, principal.id);
  const existingReceipt = opened.receipts?.find((r: any) => r.changeId === b.changeId);
  const request = digest(canonical({ sessionId, rendered, replies: b.replies ?? [], by: principal.id }));
  // A subsequent update may arrive before the person saves the draft.
  // Retain the exact generated prefix boundary, never the human suffix.
  const group = ['notes', request, rendered.length, digest(rendered)].join(':');
  if (existingReceipt) {
    const original = opened.history.find(h => h.changeId === b.changeId);
    requireThat(existingReceipt.author === principal.id && original?.undoGroup === group, 'conflict',
      'This notes changeId belongs to another request or its original content can no longer be verified.');
  }
  const annotations = b.replies?.length ? owners.need('annotations') : null;
  const replies = annotations ? await annotations.prepareReplies(b.replies.map((item: any, i: number) => ({
    ...item, changeId: item.changeId ?? 'notes-reply:' + digest(canonical([principal.id, b.changeId, i])),
  })), principal.id) : [];
  let finalDoc = opened;
  let action: 'created' | 'updated' | 'appended' | 'idempotent' = 'idempotent';
  let savedToDisk = !opened.dirty;
  if (!existingReceipt) {
    const wasDirty = Boolean(opened.dirty);
    const patch = computeNotesSectionEdit(opened.content, sessionId, rendered);
    if (wasDirty && patch.action === 'updated') {
      const draft = opened.content.slice(patch.from, patch.to);
      let saved: string | null = null;
      for (const entry of [...opened.history].reverse()) {
        if (entry.author !== principal.id || entry.kind !== 'edit') continue;
        const match = /^notes:[a-f0-9]{64}:(\d+):([a-f0-9]{64})$/.exec(entry.undoGroup);
        if (!match || Number(match[1]) > draft.length) continue;
        const prefix = draft.slice(0, Number(match[1]));
        if (digest(prefix) === match[2]) { saved = prefix; break; }
      }
      if (!saved) {
        const base = await docs.editBase(opened.id, opened.version);
        const prior = base && computeNotesSectionEdit(base, sessionId, rendered);
        requireThat(base && prior && prior.action === 'updated', 'conflict',
          'This section has unsaved edits and no matching saved base. Reconcile the draft first.');
        saved = base.slice(prior.from, prior.to);
      }
      const merged = draft.startsWith(saved) ? rendered + draft.slice(saved.length)
        : mergeText(saved, draft, patch.insert);
      requireThat(merged !== null, 'conflict', 'This update overlaps unsaved notes. The shared draft is unchanged.');
      const delta = span(draft, merged);
      patch.to = patch.from + delta.to;
      patch.from += delta.from;
      patch.insert = delta.insert;
    }
    action = patch.action;
    const edited = await docs.edit(
      opened.id,
      opened.version,
      [{ from: patch.from, to: patch.to, insert: patch.insert }],
      group,
      principal.id,
      { changeId: b.changeId, expectedRevision: opened.revision },
    );
    finalDoc = edited;
    if (!wasDirty) {
      try {
        finalDoc = await docs.save(
          edited.id,
          edited.version,
          edited.diskDigest,
          principal.id,
          { changeId: 'notes-save:' + digest(canonical([principal.id, b.changeId])), expectedRevision: edited.revision },
        );
        savedToDisk = true;
      } catch {
        // Preserve live shared buffer honestly if concurrent external disk write occurred.
        savedToDisk = false;
      }
    } else {
      // Respect human unsaved edits in Studio: update shared buffer & undo stack without force-saving disk.
      savedToDisk = false;
    }
    await emit(p, 'document.changed', finalDoc.id);
  }
  const replyResults: Array<{ annotationId: string; version: number; messageId?: string }> = [];
  for (const item of replies) {
    try {
      const replied = await annotations!.reply(item, principal.id);
      const receipt = replied.receipt;
      const messageId = digest(canonical([item.annotationId, receipt.version, receipt.requestDigest]));
      replyResults.push({ annotationId: item.annotationId, version: receipt.version, messageId });
      await emit(p, 'annotation.changed', item.annotationId);
    } catch (error) {
      workGraph.invalidate(p.id);
      // A concurrent edit or I/O error can occur after successful preflight.
      // Report durable receipts rather than implying the body was rolled back.
      const cause = error instanceof Fault ? error : null;
      throw new Fault(cause?.kind ?? 'unavailable', 'Notes recorded. Reply batch interrupted. ' + (cause?.message ?? ''), {
        ...cause?.details, sessionNotesRecorded: true, savedToDisk, bufferDirty: finalDoc.dirty,
        version: finalDoc.version, completedReplies: replyResults, interruptedReply: item.changeId,
      });
    }
  }
  workGraph.invalidate(p.id);
  const [openNotes, pendingOps] = await Promise.all([
    readOpenAnnotationSummaries(p.root).catch(() => []),
    readColdManagedOperations(p.root).catch(() => []),
  ]);
  const lines = finalDoc.content ? finalDoc.content.replace(/\r\n/g, '\n').split('\n').length : 0;
  return {
    path: projectNotesPath,
    sessionId,
    action,
    version: finalDoc.version,
    revision: finalDoc.revision,
    lines,
    savedToDisk,
    bufferDirty: Boolean(finalDoc.dirty),
    ...(replyResults.length ? { replies: replyResults } : {}),
    continuity: {
      openStickyNotes: openNotes.length,
      pendingManagedOps: pendingOps.length,
      sessionNotesRecorded: true,
    },
  };
}
