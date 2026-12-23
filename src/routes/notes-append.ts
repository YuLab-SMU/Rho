import { metadata } from '../storage/metadata.js';
import { mergeText, span, type DocumentState } from '@rho-workspace/plugin-documents';
import { canonical, digest, Fault, requireThat } from '@rho-workspace/plugin-contracts';
import { readOpenAnnotationSummaries } from '@rho-workspace/plugin-annotations';
import type { Plugins } from '../plugins.js';
import type { Principal, Project } from '../state.js';
import { computeNotesSectionEdit, projectNotesPath, renderNotesAddition, renderNotesSection, singleSessionSection } from '../project-notes.js';
import { readColdManagedOperations, type WorkLayersService } from '../graph/service.js';

export interface NotesAppendContext {
  project: Project;
  principal: Principal;
  owners: ReturnType<Plugins['project']>;
  workGraph: Pick<WorkLayersService, 'invalidate'>;
  emit: (p: Project, type: string, subject: string) => Promise<void>;
}

// A saved edit consumes a second receipt. Its edit record, then its undo
// group, can still attest to the original author and exact notes request.
function recorded(doc: DocumentState, changeId: string, author: string, request: string) {
  const matches = (group: string) => group.startsWith('notes:' + request + ':') && generated.test(group);
  const receipt = doc.receipts.find(r => r.changeId === changeId);
  const edit = doc.history.find(e => e.changeId === changeId);
  const undo = doc.undo.find(u => u.changeIds?.includes(changeId));
  if (!receipt && !edit && !undo) return false;
  requireThat((!receipt || (receipt.author === author && receipt.kind === 'edit'))
    && (!edit || (edit.author === author && edit.kind === 'edit' && matches(edit.undoGroup)))
    && (!undo || (undo.author === author && matches(undo.group))) && (edit || undo),
    'conflict', 'This notes changeId belongs to another request or its original content can no longer be verified.');
  return true;
}

const generated = /^notes:[a-f0-9]{64}:(\d+):([a-f0-9]{64})$/;

function verifiedPrefix(section: string, proof: RegExpExecArray | null) {
  if (!proof || Number(proof[1]) > section.length) return null;
  const prefix = section.slice(0, Number(proof[1]));
  return digest(prefix) === proof[2] ? prefix : null;
}

export async function handleNotesAppend(ctx: NotesAppendContext, b: any) {
  const { project: p, principal, owners, workGraph, emit } = ctx;
  const docs = owners.need('documents');
  const sessionId = principal.conversationId ?? principal.id;
  requireThat(b.sessionId === undefined || b.sessionId === sessionId, 'scope',
    'Only your own notes section can be updated. Omit sessionId to use the connected session.');
  const extend = b.mode === 'extend';
  requireThat(!extend || (b.body?.trim() && !b.sections), 'invalid', 'To extend your notes, send a new title and body without sections.');
  const rendered = renderNotesSection(sessionId, { title: b.title, sections: b.sections, body: b.body });
  requireThat(singleSessionSection(rendered, sessionId), 'invalid',
    'Keep the update within a single notes section. Use level-three headings and close any code fences.');
  const opened = await docs.open(projectNotesPath, principal.id);
  // Bind a retry to the submitted addition, independently of later edits.
  // Keep the original request identity for the default replacement mode.
  const request = digest(canonical({ sessionId, rendered, replies: b.replies ?? [], by: principal.id, ...(extend && { mode: 'extend' }) }));
  const repeated = recorded(opened, b.changeId, principal.id, request);
  const annotations = b.replies?.length ? owners.need('annotations') : null;
  const replies = annotations ? await annotations.prepareReplies(b.replies.map((item: any, i: number) => ({
    ...item, changeId: item.changeId ?? 'notes-reply:' + digest(canonical([principal.id, b.changeId, i])),
  })), principal.id) : [];
  let finalDoc = opened;
  let action: 'created' | 'updated' | 'appended' | 'idempotent' = 'idempotent';
  let savedToDisk = !opened.dirty;
  if (!repeated) {
    const wasDirty = Boolean(opened.dirty);
    const patch = computeNotesSectionEdit(opened.content, sessionId, rendered);
    requireThat(!extend || patch.action === 'updated', 'condition', 'Write an initial section before extending your notes.');
    let next = rendered;
    if (patch.action === 'updated') {
      // The generated prefix ends before any margin added by a collaborator.
      // Saving that margin must never make it part of the next replacement.
      const last = opened.undo.findLast(u => u.author === principal.id && generated.test(u.group));
      const proof = last ? generated.exec(last.group) : null;
      const draft = opened.content.slice(patch.from, patch.to);
      const prior = verifiedPrefix(draft, proof);
      if (extend && prior) next = prior + renderNotesAddition(b.title, b.body);
      let merged: string | null = null;
      if (prior) {
        // A single newline renders as a space in Markdown. Keep any adjacent
        // margin in its own paragraph without rewriting or absorbing its text.
        const tail = draft.slice(prior.length);
        const gap = tail && !/^[\r\n]/.test(tail) ? '\n' : '';
        merged = next + gap + tail;
      } else if (wasDirty && !extend) {
        const base = await docs.editBase(opened.id, opened.version);
        const old = base && computeNotesSectionEdit(base, sessionId, rendered);
        const saved = base && old && old.action === 'updated' && verifiedPrefix(base.slice(old.from, old.to), proof);
        if (saved) merged = mergeText(saved, draft, rendered);
      }
      requireThat(merged !== null, 'conflict',
        'The generated section changed or cannot be verified. Reconcile it in Project notes before updating.');
      const delta = span(draft, merged);
      patch.to = patch.from + delta.to;
      patch.from += delta.from;
      patch.insert = delta.insert;
    }
    const group = ['notes', request, next.length, digest(next)].join(':');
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
    readOpenAnnotationSummaries(p.root, metadata(p, 'annotations')).catch(() => []),
    readColdManagedOperations(p.root, undefined, metadata(p)).catch(() => []),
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
