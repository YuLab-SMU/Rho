import { uiText } from './i18n/messages.js';
import { useEffect, useMemo, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { notesSections, projectNotesPath, sessionTitles, type NotesSection } from '../src/project-notes.js';
import type { ProjectFiles } from './sources.js';

// The person's own edits to the notes reach the file after this pause, so every session reads
// them with its own tools. An Agent's edits in the buffer are saved by the Agent.
export const notesTiming = { saveAfterMs: 1500 };
export type NotesSave = { state: 'saved' | 'saving' | 'unsaved' | 'failed'; at?: number; note?: string } | null;
export interface ProjectNotes {
  documentId: string | null;
  text: string;
  sections: NotesSection[];
  titles: Map<string, string>;
  save: NotesSave;
  problem: string;
}

// The project's notes, kept open in their one shared buffer for as long as the project is: the
// text, its sections and the session titles they give. The buffer follows the file when an Agent
// writes it with its own tools. Kept free of UI/Markdown imports so `main.tsx` stays lean.
export function useProjectNotes(client: BrowserClient, snapshot: WorkspaceSnapshot | null, files: ProjectFiles, principalId?: string): ProjectNotes {
  const projectId = snapshot?.project.id;
  const can = (method: string) => !!snapshot?.catalog.operations.some(o => o.method === method && o.state === 'available' && o.authorized);
  const readable = can('document.open') && can('document.read'), saveable = can('document.save');
  const [documentId, setDocumentId] = useState<string | null>(null), [text, setText] = useState(''), [problem, setProblem] = useState('');
  const [save, setSave] = useState<NotesSave>(null);
  useEffect(() => { setDocumentId(null); setText(''); setProblem(''); setSave(null); }, [projectId]);
  const file = files.files.find(f => f.path === projectNotesPath)?.modifiedAt ?? null;
  // Opening again when the file changes lets Documents take the new text into the buffer.
  useEffect(() => {
    if (!projectId || !readable) return;
    let live = true;
    client.call('document.open', { projectId, path: projectNotesPath }).then(d => { if (live) { setDocumentId(d.id); setProblem(''); } },
      error => { if (live) setProblem(error instanceof Error ? error.message : uiText("Rho couldn't open project-notes.md from this folder.")); });
    return () => { live = false; };
  }, [client, projectId, readable, file]);
  const doc = documentId ? snapshot?.documents.find(d => d.id === documentId) : undefined;
  useEffect(() => {
    if (!projectId || !documentId) return;
    let live = true;
    client.call('document.read', { projectId, documentId }).then(b => { if (live) setText(b.content); }, () => undefined);
    return () => { live = false; };
  }, [client, projectId, documentId, doc?.version]);
  // Saved after a pause in the person's own typing, with the conditions the buffer stood at;
  // a lost reply repeats the same request once.
  useEffect(() => {
    if (!projectId || !doc || !saveable) return;
    if (!doc.dirty) { setSave(s => s?.state === 'saving' || s?.state === 'unsaved' ? { state: 'saved', at: Date.now() } : s); return; }
    if (principalId && doc.author !== principalId) return;
    setSave({ state: 'unsaved' });
    const input = { projectId, documentId: doc.id, expectedVersion: doc.version, expectedRevision: doc.revision ?? 0, expectedDiskDigest: doc.diskDigest, changeId: 'notes-' + crypto.randomUUID() };
    const timer = setTimeout(() => {
      setSave({ state: 'saving' });
      const attempt = (again: boolean): Promise<unknown> => client.call('document.save', input).catch(error => {
        if (again && !(error as { error?: { kind?: string } })?.error?.kind) return attempt(false);
        throw error;
      });
      attempt(true).then(() => setSave({ state: 'saved', at: Date.now() }), error => setSave({ state: 'failed', note: error instanceof Error ? error.message : uiText("Rho couldn't save project-notes.md — check permissions or concurrent edits.") }));
    }, notesTiming.saveAfterMs);
    return () => clearTimeout(timer);
  }, [client, projectId, doc?.id, doc?.version, doc?.dirty, saveable, principalId]);
  const sections = useMemo(() => notesSections(text), [text]), titles = useMemo(() => sessionTitles(text), [text]);
  return { documentId, text, sections, titles, save, problem };
}
