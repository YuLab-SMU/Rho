import { uiText } from './i18n/messages.js';
import { useState, type CSSProperties } from 'react';
import './note-update.css';
import type { BrowserClient } from '../src/browser.js';
import { plainText } from '../src/notes-links.js';
import { projectNotesPath } from '../src/project-notes.js';
import { NoteUpdateError, noteUpdateRows, proposeNoteUpdate, type NoteUpdateChange, type NoteUpdateMatch } from '../src/note-update.js';
import type { TableCompareIntent } from './table-compare-link.js';
import type { ServerClaimSummary } from './use-graph-projection.js';

type UiMessage = Parameters<typeof uiText>[0];

export interface NoteUpdateProposal {
  key: string;
  changes: NoteUpdateChange[];
  preview: string;
  matches: NoteUpdateMatch[];
}

const BADGE_CHECKED_STYLE: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 7px', borderRadius: 999,
  fontSize: 11.5, fontWeight: 540, color: 'var(--color-ink)', background: 'var(--color-well)',
  border: '1px solid var(--color-hairline-strong)',
};

const BADGE_AFFECTED_STYLE: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 7px', borderRadius: 999,
  fontSize: 11.5, fontWeight: 580, color: 'var(--color-amber-text)', background: 'var(--color-amber-soft)',
  border: '1px solid var(--color-amber-line)',
};

const ROUNDED_CAPSULE_STYLE: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', padding: '0 6px', borderRadius: 999,
  fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--color-muted)',
  background: 'var(--color-surface)', border: '1px solid var(--color-hairline)',
};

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

async function prepare(client: BrowserClient, intent: TableCompareIntent, rowKey: string) {
  const page = (resource: TableCompareIntent['leftRef']) => client.call('data.page', {
    projectId: intent.projectId, resource, offset: 0, limit: noteUpdateRows,
  });
  const [{ doc, quote }, left, right] = await Promise.all([
    readFinding(client, intent), page(intent.leftRef), page(intent.rightRef),
  ]);
  return { doc, quote, ...proposeNoteUpdate(doc.content, quote, left, right, rowKey) };
}

/** Pure proposal view handling exact (-0.0 === 0), rounded (actual preserved), and changed matches honestly. */
export function NoteUpdateProposalView({
  proposal,
  busy,
  onApply,
  onCancel,
}: {
  proposal: NoteUpdateProposal;
  busy?: boolean;
  onApply: () => void;
  onCancel: () => void;
}) {
  const hasChanges = proposal.changes.length > 0;
  const matches = proposal.matches.length > 0
    ? proposal.matches
    : proposal.changes.map(c => ({
        from: c.from, to: c.to, row: c.row, column: c.column,
        original: c.original, actual: c.insert, status: 'changed' as const,
      }));
  return (
    <div className="note-update-proposal" style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <strong>{uiText("Proposed finding")}</strong>
        <span>{uiText("· Matched by")} {proposal.key}</span>
        <span
          className="note-update-badge"
          data-badge-tone={hasChanges ? 'affected' : 'checked-scoped'}
          style={hasChanges ? BADGE_AFFECTED_STYLE : BADGE_CHECKED_STYLE}
        >
          {hasChanges ? uiText("Affected" as UiMessage) : uiText("Checked (scoped)" as UiMessage)}
        </span>
      </div>
      <ul aria-label={uiText("Matched values" as UiMessage)}>
        {matches.map(m => (
          <li key={m.from} data-match-status={m.status}>
            <span>{m.row} · {m.column}</span>{' '}
            {m.status === 'changed' ? (
              <>
                <del>{m.original}</del> → <b>{m.actual}</b>
              </>
            ) : m.status === 'rounded' ? (
              <>
                <code>{m.original}</code>{' '}
                <span className="note-update-rounded" data-match-kind="rounded" style={ROUNDED_CAPSULE_STYLE}>
                  {uiText("rounded (actual: {0})" as UiMessage, m.actual)}
                </span>
              </>
            ) : (
              <>
                <code>{m.original}</code>{' '}
                <span data-match-kind="exact" style={ROUNDED_CAPSULE_STYLE}>
                  {uiText("Exact match")}{m.original !== m.actual ? ` (${m.actual})` : ''}
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
      <p>{plainText(proposal.preview)}</p>
      {hasChanges ? (
        <div>
          <span className="note-update-scope">{uiText("Only numbers will change. Check the method and interpretation separately.")}</span>
          <button className="primary" disabled={busy} onClick={onApply}>{uiText("Apply to notes")}</button>
          <button disabled={busy} onClick={onCancel}>{uiText("Cancel")}</button>
        </div>
      ) : (
        <div role="status">
          <span>{uiText("No numeric edits needed — reported values match the updated table within checked scope." as UiMessage)}</span>
          <button disabled={busy} onClick={onCancel}>{uiText("Close")}</button>
        </div>
      )}
    </div>
  );
}

export function NoteUpdate({ client, intent, rowKey, canChoose }: {
  client: BrowserClient; intent: TableCompareIntent; rowKey: string | null; canChoose: boolean;
}) {
  const [proposal, setProposal] = useState<Awaited<ReturnType<typeof prepare>> | null>(null);
  const [busy, setBusy] = useState(false), [saved, setSaved] = useState(false), [error, setError] = useState('');
  if (!rowKey) return <section className="note-update" aria-label={uiText("Update finding")}>
    <p role="status">{canChoose
      ? uiText("Choose a match key above to review the numbers in Project notes.")
      : uiText("No common row key. Check the values in Project notes directly.")}</p>
  </section>;
  const review = async () => {
    setBusy(true);
    setError('');
    try { setProposal(await prepare(client, intent, rowKey)); }
    catch (e) {
      setError(e instanceof NoteUpdateError ? uiText(e.label, noteUpdateRows)
        : e instanceof Error ? e.message : uiText("Open Project notes to review the finding."));
    }
    finally { setBusy(false); }
  };
  const apply = async () => {
    if (!proposal || proposal.changes.length === 0) return;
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
      : proposal ? <NoteUpdateProposalView proposal={proposal} busy={busy} onApply={apply} onCancel={() => setProposal(null)} />
      : <div>
        <button disabled={busy} onClick={review}>{uiText("Review note update")}</button>
        {error ? <span role="alert">{error}</span> : <span>{uiText("Preview matching values before editing Project notes.")}</span>}
      </div>}
  </section>;
}
