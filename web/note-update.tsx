import { uiText } from './i18n/messages.js';
import { useState } from 'react';
import './note-update.css';
import type { BrowserClient } from '../src/browser.js';
import { projectNotesPath } from '../src/project-notes.js';
import { noteUpdateRows, proposeNoteUpdate } from '../src/note-update.js';
import type { TableCompareIntent } from './table-compare-link.js';
import type { ServerClaimSummary } from './use-graph-projection.js';

async function readFinding(client: BrowserClient, intent: TableCompareIntent) {
  const { projectId, targetPath, claimId, leftRef, rightRef } = intent;
  const doc = await client.call('document.open', { projectId, path: projectNotesPath });
  if (doc.dirty || doc.pendingSave) throw new Error(uiText("Project notes have unsaved changes. Finish saving them before reviewing this update."));
  const graph = await client.call('project.graph.read', { projectId });
  const claim = (graph.claims as ServerClaimSummary[]).find(c => c.id === claimId);
  const version = claim?.fileVersions?.find(f => f.path === targetPath);
  if (claim && (claim.kind !== 'finding' || claim.paths.length !== 1)) {
    throw new Error(uiText("Only findings linked to one table can be updated here. Edit this entry in Project notes."));
  }
  if (graph.notesText !== doc.content || !claim?.quote?.exact || !claim.stale
      || version?.boundSha256 !== leftRef.version || version.currentSha256 !== rightRef.version) {
    throw new Error(uiText("The table or finding changed. Reopen the comparison from Project notes to check the latest values."));
  }
  return { doc, quote: claim.quote.exact };
}

async function prepare(client: BrowserClient, intent: TableCompareIntent) {
  const page = (resource: TableCompareIntent['leftRef']) => client.call('data.page', {
    projectId: intent.projectId, resource, offset: 0, limit: noteUpdateRows,
  });
  const [{ doc, quote }, left, right] = await Promise.all([
    readFinding(client, intent), page(intent.leftRef), page(intent.rightRef),
  ]);
  return { doc, quote, ...proposeNoteUpdate(doc.content, quote, left, right) };
}

export function NoteUpdate({ client, intent }: { client: BrowserClient; intent: TableCompareIntent }) {
  const [proposal, setProposal] = useState<Awaited<ReturnType<typeof prepare>> | null>(null);
  const [busy, setBusy] = useState(false), [saved, setSaved] = useState(false), [error, setError] = useState('');
  const review = async () => {
    setBusy(true);
    setError('');
    try { setProposal(await prepare(client, intent)); }
    catch (e) { setError(e instanceof Error ? e.message : uiText("Open Project notes to review the finding.")); }
    finally { setBusy(false); }
  };
  const apply = async () => {
    if (!proposal) return;
    const { projectId } = intent;
    setBusy(true);
    setError('');
    let submitted = false;
    try {
      const { doc, quote } = await readFinding(client, intent);
      if (doc.id !== proposal.doc.id || doc.version !== proposal.doc.version || doc.revision !== proposal.doc.revision || quote !== proposal.quote) {
        throw new Error(uiText("Project notes changed. Review the update again."));
      }
      const changeId = 'note-update-' + crypto.randomUUID();
      submitted = true;
      const edited = await client.call('document.edit', {
        projectId, documentId: doc.id, expectedRevision: doc.revision, expectedVersion: doc.version, changeId, undoGroup: changeId,
        edits: proposal.changes.map(({ from, to, insert }) => ({ from, to, insert })),
      });
      await client.call('document.save', {
        projectId, documentId: doc.id, expectedRevision: edited.revision, expectedVersion: edited.version,
        expectedDiskDigest: edited.diskDigest, changeId: changeId + '-save',
      });
      setSaved(true);
    } catch (e) {
      setError(submitted ? uiText("Save not confirmed. Check the shared draft in Project notes before continuing.")
        : e instanceof Error ? e.message : uiText("Reopen the comparison to check this finding."));
    } finally { setBusy(false); setProposal(null); }
  };
  return <section className="note-update" aria-label={uiText("Update finding")}>
    {saved ? <p role="status">{uiText("Values saved to Project notes. Review the method and interpretation there.")}</p>
      : proposal ? <>
        <strong>{uiText("Proposed finding")}</strong> {uiText("· Matched by")} {proposal.key}
        <ul>{proposal.changes.map(c => <li key={c.from}>{c.row} · {c.column} <del>{c.original}</del> → <b>{c.insert}</b></li>)}</ul>
        <p>{proposal.preview}</p>
        <div>
          <button className="primary" disabled={busy} onClick={apply}>{uiText("Apply to notes")}</button>
          <button disabled={busy} onClick={() => setProposal(null)}>{uiText("Cancel")}</button>
          <span>{uiText("Check each match. Only the numbers will change.")}</span>
        </div>
      </> : <div>
        <button disabled={busy} onClick={review}>{uiText("Review note update")}</button>
        {error ? <span role="alert">{error}</span> : <span>{uiText("Preview matching values before editing Project notes.")}</span>}
      </div>}
  </section>;
}
