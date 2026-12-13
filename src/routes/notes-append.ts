import { requireThat } from '@rho-workspace/plugin-contracts';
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
  let finalDoc = opened;
  let action: 'created' | 'updated' | 'appended' | 'idempotent' = 'idempotent';
  let savedToDisk = !opened.dirty;
  if (!existingReceipt) {
    const wasDirty = Boolean(opened.dirty);
    const patch = computeNotesSectionEdit(opened.content, sessionId, rendered);
    action = patch.action;
    const edited = await docs.edit(
      opened.id,
      opened.version,
      [{ from: patch.from, to: patch.to, insert: patch.insert }],
      principal.id,
      `notes-${sessionId}`,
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
          { changeId: `${b.changeId}:save`.slice(0, 128), expectedRevision: edited.revision },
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
  if (Array.isArray(b.replies) && b.replies.length > 0) {
    const annotations = owners.need('annotations');
    for (let i = 0; i < b.replies.length; i++) {
      const item = b.replies[i]!;
      const replyChangeId = item.changeId ?? `${b.changeId}:r${i + 1}`.slice(0, 128);
      const omittedVersion = !Number.isSafeInteger(item.expectedVersion);
      let expectedVersion = item.expectedVersion;
      if (omittedVersion) {
        const currentNote = await annotations.read(item.annotationId);
        const currentEpoch = Math.max(
          typeof currentNote.handoff?.epoch === 'number' ? currentNote.handoff.epoch : (currentNote.handoff ? 1 : 0),
          typeof currentNote.lastHandoffEpoch === 'number' ? currentNote.lastHandoffEpoch : 0,
        );
        if (currentEpoch > 0 && item.handoffEpoch === undefined) {
          requireThat(false, 'stale', 'Handed-off note requires handoffEpoch when expectedVersion is omitted; read the current note before replying.', {
            reason: 'stale_handoff_epoch',
            actualVersion: currentNote.version,
            currentHandoffEpoch: currentEpoch,
            latestText: currentNote.messages?.at(-1)?.draft?.text ?? '',
          });
        }
        expectedVersion = currentNote.version;
      }
      const replied = await annotations.reply(
        {
          annotationId: item.annotationId,
          expectedVersion,
          ...(item.handoffEpoch !== undefined ? { handoffEpoch: item.handoffEpoch } : {}),
          ...(omittedVersion ? { requireHandoffEpoch: true } : {}),
          ...(item.replyTo ? { replyTo: item.replyTo } : {}),
          changeId: replyChangeId,
          text: item.text,
        },
        principal.id,
      );
      await emit(p, 'annotation.changed', item.annotationId);
      replyResults.push({
        annotationId: item.annotationId,
        version: replied.version,
        ...(replied.messages?.at(-1)?.id ? { messageId: replied.messages.at(-1).id } : {}),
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
