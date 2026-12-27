import { uiLocale, uiText } from './i18n/messages.js';
import { refreshKey, graphEvents } from '../src/observation.js';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { OwnerView } from './shell/owner.js';
import { ShellContext } from './shell-services.js';
import { Icon } from './icons.js';
import { AnchoredPopover } from './ui/index.js';
import { staleTable } from './table-compare-link.js';
import type { ProjectNotes } from './use-project-notes.js';
import { NoteBranches } from './note-branches.js';
import './notes.css';

export { notesTiming, useProjectNotes, type NotesSave, type ProjectNotes } from './use-project-notes.js';
const clock = (ms: number) => new Date(ms).toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

import type { ServerClaimSummary } from './use-graph-projection.js';

const normal = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
// The notes beside every Studio layout: one view of the shared buffer, read formatted, ticked in
// place and edited as Markdown. In a session's Studio it opens at that session's section.
export function NotesPanel({ notes, snapshot, client, principalId, section, onClose, onAbout }: {
  notes: ProjectNotes; snapshot: WorkspaceSnapshot; client: BrowserClient; principalId?: string;
  section: string | null; onClose: () => void; onAbout: (pluginId: string) => void;
}) {
  const shell = useContext(ShellContext);
  const [header, setHeader] = useState<HTMLElement | null>(null), body = useRef<HTMLDivElement>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyBtnRef = useRef<HTMLButtonElement>(null);
  const [staleClaims, setStaleClaims] = useState<ServerClaimSummary[]>([]);
  const graphRevision = useRef<{ id: string; revision: string } | null>(null);
  const graphSupported = snapshot.catalog.operations.some(o => o.method === 'project.graph.read' && o.state === 'available' && o.authorized);
  useEffect(() => {
    if (!graphSupported) { graphRevision.current = null; setStaleClaims([]); return; }
    let live = true;
    client.call('project.graph.read', { projectId: snapshot.project.id, claimsOnly: true,
      knownRevision: graphRevision.current?.id === snapshot.project.id ? graphRevision.current.revision : undefined }).then(
      res => {
        if (!live || 'unchanged' in res) return;
        graphRevision.current = { id: snapshot.project.id, revision: res.revision };
        const rawClaims = (res as unknown as { claims?: ServerClaimSummary[] })?.claims;
        const claims = Array.isArray(rawClaims) ? rawClaims.filter(c => c.stale) : [];
        setStaleClaims(claims);
      },
      () => { if (live) { graphRevision.current = null; setStaleClaims([]); } },
    );
    return () => { live = false; };
  }, [client, snapshot.project.id, refreshKey(snapshot, ...graphEvents), notes.text, graphSupported]);
  const reader = snapshot.catalog.components.find(c => c.id === 'markdown.reader') ?? snapshot.catalog.components.find(c => c.id === 'rho.editor');
  const view = useMemo(
    () => notes.documentId && reader
      ? {
          id: 'project-notes',
          component: reader.id,
          version: reader.version,
          props: { title: uiText("Project notes"), ...(staleClaims.length ? { staleClaims } : {}) },
          bindings: { document: { kind: 'live-document' as const, documentId: notes.documentId } },
        }
      : null,
    [notes.documentId, reader?.id, reader?.version, staleClaims],
  );
  // The session's own section comes to the top of the panel when its Studio opens.
  useLayoutEffect(() => {
    const root = body.current;
    if (!root || !section) return;
    const find = () => [...root.querySelectorAll<HTMLElement>('[data-rho-heading]')].find(h => normal(h.textContent ?? '') === normal(section));
    let tries = 0;
    const timer = setInterval(() => {
      const heading = find();
      if (heading || ++tries > 20) { clearInterval(timer); root.querySelectorAll('.notes-current').forEach(h => h.classList.remove('notes-current')); if (heading) { heading.classList.add('notes-current'); heading.scrollIntoView({ block: 'start' }); } }
    }, 100);
    return () => clearInterval(timer);
  }, [section, notes.documentId]);
  const save = notes.save;
  const changedFileNames = [...new Set(staleClaims.flatMap(c => c.staleFiles.map(f => f.path.split('/').at(-1) || f.path)))];
  return <aside className="notes-panel" aria-label={uiText("Project notes")}>
    <header className="notes-head">
      <Icon name="document" size={15} />
      <span className="notes-title"><strong>{uiText("Project notes")}</strong>
        <span className="notes-subtitle">
          {save && <small className={'notes-save ' + save.state} role="status" title={save.note}>{save.state === 'saved' ? (uiText("Saved") + " ") + clock(save.at!) : save.state === 'saving' ? uiText("Saving…") : save.state === 'unsaved' ? uiText("Unsaved") : uiText("Not saved")}</small>}
          {staleClaims.length > 0 && (
            <>
              <button
                ref={historyBtnRef}
                type="button"
                className="notes-history-pill"
                aria-haspopup="dialog"
                aria-expanded={historyOpen}
                title={changedFileNames.length ? uiText("Inspect version history for: {0}", changedFileNames.join(', ')) : uiText("Inspect file version history")}
                onClick={() => setHistoryOpen(v => !v)}
              >
                <Icon name="restore" size={11} />
                <span>{uiText("History")} · {staleClaims.length}</span>
              </button>
              <AnchoredPopover
                open={historyOpen}
                anchor={historyBtnRef.current}
                placement="bottom-start"
                sideOffset={6}
                onClose={() => setHistoryOpen(false)}
                className="overview-history-pop"
                role="dialog"
                label={uiText("File history")}
              >
                <div className="overview-history-head">
                  <strong>{uiText("File history")}</strong>
                  <span>{staleClaims.length} {staleClaims.length === 1 ? uiText("entry") : uiText("entries")}</span>
                </div>
                <ul className="overview-history-list">
                  {staleClaims.slice(0, 6).map(claim => {
                    const names = [...new Set(claim.staleFiles.map(f => f.path.split('/').at(-1) || f.path))];
                    const firstPath = claim.staleFiles[0]?.path;
                    const table = staleTable(claim, snapshot);
                    return (
                      <li key={claim.id} className="overview-history-item">
                        <div className="overview-history-copy">
                          <small className="overview-history-files">{names.join(', ')}</small>
                          <p>{claim.text}</p>
                          {table?.problem && <small className="overview-history-note">{table.problem}</small>}
                        </div>
                        <div className="overview-history-actions">
                          {table && !table.problem && shell?.compareStaleClaim && (
                            <button type="button" className="text-button" onClick={() => { setHistoryOpen(false); shell.compareStaleClaim!(claim); }}>{uiText("Compare changes")}</button>
                          )}
                          {firstPath && shell?.openFileHistory && (
                            <button type="button" className="text-button" onClick={() => { setHistoryOpen(false); shell.openFileHistory!(firstPath); }}>{uiText("View history")}</button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </AnchoredPopover>
            </>
          )}
        </span>
      </span>
      <span ref={setHeader} className="notes-modes" />
      <button className="icon-button" aria-label={uiText("Hide notes")} title={uiText("Hide notes")} onClick={onClose}><Icon name="close" size={15} /></button>
    </header>
    <NoteBranches key={snapshot.project.id} snapshot={snapshot} client={client} />
    <div ref={body} className="notes-body">
      {notes.problem ? <p className="notes-note" role="alert">{notes.problem}</p>
        : !view ? <p className="notes-note">{uiText("Opening the notes…")}</p>
        : <>
          {!notes.text.trim() && <p className="notes-note">{uiText("Each session started in Rho keeps a section here: its question, data and method, key results and what is left to do. You can write here too.")}</p>}
          <OwnerView active params={{ view, snapshot, client, principalId, compositionId: 'project-notes', compositionVersion: 0, contextTarget: null, headerTarget: header, renderAllowed: true, onAbout }} />
        </>}
    </div>
  </aside>;
}
