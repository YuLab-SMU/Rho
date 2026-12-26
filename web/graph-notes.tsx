import { getLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { WorkLayers } from '../src/work-layers.js';
import type { GraphTurn } from '../src/work-graph.js';
import { noteSpace, type Item } from '../src/layers-layout.js';
import { changeMapNote, mapNotesPath, noteProblem, noteProposals, noteQuestion, noteScope, readMapNotes, type MapNote } from '../src/graph/map-notes.js';
import type { ProjectFiles } from './sources.js';
import { Icon } from './icons.js';
import { ShellContext } from './shell-services.js';
import './graph-notes.css';

export function useMapNotes(client: BrowserClient, snapshot: WorkspaceSnapshot, files: ProjectFiles, layers: WorkLayers, turns: GraphTurn[]) {
  const { id: projectId } = snapshot.project;
  const can = (name: string) => snapshot.catalog.operations.some(o => o.method === name && o.authorized && o.state === 'available');
  const readable = can('document.open'), writable = readable && can('document.edit') && can('document.save');
  const [visible, show] = useState(true), [busy, setBusy] = useState(false);
  const [content, setContent] = useState<string | null>(null), [problem, warn] = useState('');
  const [refresh, reload] = useState(0);
  const file = files.files.find(f => f.path === mapNotesPath);
  const shared = snapshot.documents.find(d => d.path === mapNotesPath);
  useEffect(() => {
    // Do not even open a missing document while exploring the graph.
    if (!readable || (!file && !shared)) { setContent(null); warn(''); return; }
    let live = true;
    client.call('document.open', { projectId, path: mapNotesPath }).then(d => {
      if (!live) return;
      if (d.dirty || d.pendingSave) throw new Error(uiText("Finish saving the shared graph-notes.json draft first."));
      const text = d.diskDigest === null ? null : d.content;
      if (text !== null) readMapNotes(text);
      setContent(text); warn('');
    }).catch(error => {
      if (live) { setContent(null); warn(error instanceof Error ? error.message : uiText("Cannot load graph notes.")); }
    });
    return () => { live = false; };
  }, [client, projectId, readable, file?.modifiedAt, shared?.version, shared?.dirty, shared?.diskDigest, refresh]);

  const saved = useMemo(() => new Map((content === null ? [] : readMapNotes(content)).map(n => [n.node, n])), [content]);
  const drafts = useMemo(() => noteProposals(turns), [turns]);
  const entries = useMemo(() => {
    const records = [];
    for (const id of new Set([...saved.keys(), ...drafts.keys()])) {
      const note = saved.get(id), proposal = drafts.get(id), node = layers.nodes.get(id);
      const draft = note && proposal && note.turn === proposal.note?.turn && note.conversation === proposal.conversation ? undefined : proposal;
      const scope = node ? noteScope(layers, node) : null;
      records.push({ id, node, note, draft, hasReply: note && proposal?.conversation === note.conversation, issue: note ? noteProblem(note, scope) : '',
        draftIssue: draft?.note ? noteProblem(draft.note, scope) : draft?.problem });
    }
    return new Map(records.map(e => [e.id, e]));
  }, [saved, drafts, layers]);
  const marked = useMemo(() => new Set(visible ? saved.keys() : []), [visible, saved]);
  async function save(id: string, note: MapNote | null) {
    if (!writable || busy) return;
    setBusy(true);
    let submitted = false;
    try {
      const doc = await client.call('document.open', { projectId, path: mapNotesPath });
      if (doc.dirty || doc.pendingSave || (doc.diskDigest === null ? null : doc.content) !== content) {
        throw new Error(uiText("The notes changed. Reload and review them before saving."));
      }
      const text = changeMapNote(content, id, note), changeId = 'graph-note-' + crypto.randomUUID();
      submitted = true;
      const edited = await client.call('document.edit', { projectId, documentId: doc.id,
        expectedRevision: doc.revision, expectedVersion: doc.version, changeId, undoGroup: changeId,
        edits: [{ from: 0, to: doc.content.length, insert: text }] });
      await client.call('document.save', { projectId, documentId: doc.id, expectedRevision: edited.revision,
        expectedVersion: edited.version, expectedDiskDigest: edited.diskDigest, changeId: changeId + '-save' });
      setContent(text); warn(''); show(true);
      files.refresh();
    } catch (e) {
      warn(submitted ? uiText("Save unconfirmed. Check the shared graph-notes.json draft before continuing.")
        : e instanceof Error ? e.message : uiText("Cannot change graph notes."));
    } finally { setBusy(false); }
  }
  return { layers, entries, marked, visible, show, writable, busy, problem, save, retry: () => reload(n => n + 1), projectId };
}
export const MapNotes = createContext<ReturnType<typeof useMapNotes> | null>(null);

export function MapNotesMenu({ open, toggle, select }: { open: boolean; toggle: () => void; select: (id: string) => void }) {
  const state = useContext(MapNotes)!;
  const { entries, visible, show, problem, retry } = state;
  return <div className="graph-pop-wrap">
    <button className={'small-button map-notes-button' + (open ? ' open' : '')} aria-expanded={open} onClick={toggle}>
      <Icon name="spark" size={14} />{uiText("Agent notes")}{entries.size > 0 && <span>{entries.size}</span>}{problem && ' !'}
    </button>
    {open && <div role="dialog" aria-label={uiText("Agent notes")} className="graph-popover">
      <div className="graph-popover-head"><strong>{uiText("Agent notes")}</strong><span />
        <label className="map-note-toggle"><input type="checkbox" checked={visible} onChange={() => show(!visible)} /> {uiText("Show on map")}</label></div>
      <p className="graph-popover-note">{uiText("Select work and ask the side Agent for a note. Check its interpretation against the sources before saving it to")} {mapNotesPath}.</p>
      {problem && <div role="alert">{problem} <button onClick={retry}>{uiText("Reload")}</button></div>}
      <ul className="graph-popover-list">{[...entries.values()].map(e => <li key={e.id}>
        <button className="graph-pop-row" disabled={!e.node} onClick={() => { show(true); toggle(); select(e.id); }}>
          <span>{e.draft?.note?.title ?? e.note?.title ?? e.node?.title ?? e.id}</span>
          <small>{!e.node ? uiText("Source unavailable") : e.draftIssue || (e.draft ? uiText("Review draft") : e.issue ? uiText("Review source") : uiText("On map"))}</small>
        </button>
      </li>)}</ul>
    </div>}
  </div>;
}

export function NoteLabels({ items, dim, select }: { items: Map<string, Item>; dim: (id: string) => boolean; select: (id: string) => void }) {
  const { marked, entries } = useContext(MapNotes)!;
  return <>{[...marked].map(id => {
    const item = items.get(id), entry = entries.get(id);
    if (!item || !entry?.note) return null;
    const frame = item.kind === 'frame';
    return <button key={id} className="graph-note-label" data-dimmed={dim(id) || undefined} data-stale={!!entry.issue || undefined}
      style={{ left: item.x + (frame ? 20 : 0), top: item.y + (frame ? 54 : item.kind === 'line' ? -noteSpace : item.height + 4), width: frame ? Math.min(520, item.width - 40) : item.width }}
      title={entry.issue || entry.note.meaning} onClick={() => select(id)}>
      <Icon name="spark" size={13} /><strong>{entry.issue ? getLanguage().t.review : 'Agent'}</strong><span>{entry.note.title}</span>
    </button>;
  })}</>;
}

export function NotePanel({ id, onAgent, select }: { id: string; onAgent: (conversation?: string) => void; select: (id: string) => void }) {
  const state = useContext(MapNotes), shell = useContext(ShellContext);
  if (!state?.visible) return null;
  const { entries, layers, projectId, busy, writable, save, problem, retry } = state;
  const node = layers.nodes.get(id);
  if (!node || node.level === 'workspace') return null;
  const { note, draft, issue, draftIssue, hasReply } = entries.get(id) ?? {};
  const scope = noteScope(layers, node);
  const ask = shell?.draftAgent;
  if (!note && !draft && (!ask || node.running)) return null;
  if (!note && !draft && !scope) return <small>{uiText("Select a smaller, completed part of this work to ask for a note.")}</small>;
  const body = (n: MapNote, alert?: string) => <>
    {alert && <p className="map-note-warning">{alert}</p>}
    <strong>{n.title}</strong>
    <p>{n.meaning}</p>
    {n.open && <p><b>{uiText("Still open")}</b><br />{n.open}</p>}
    <div className="map-note-sources">{n.sources.map(source => {
      const ref = scope?.ids.has(source) && layers.nodes.get(source);
      return <button className="graph-link" key={source} title={source} disabled={!ref || source === id} onClick={() => select(source)}>
        <Icon name="workflow" size={12} /><span>{ref ? (source === id ? uiText("This record") : ref.title) : uiText("Source unavailable")}</span>
      </button>;
    })}</div>
    <small>{n.agent}{n.model && ' · ' + n.model} · {new Date(n.at).toLocaleDateString()}</small>
  </>;
  return <div className="map-note-panel">
    {note && <div className="map-note-card">
      <div className="map-note-kind"><Icon name="spark" size={13} />{uiText("Agent note · On map")}</div>
      {body(note, issue)}
      <div className="map-note-actions">
        {hasReply && <button className="text-button" onClick={() => onAgent(note.conversation)}>{uiText("View reply")}</button>}
        {writable && <button className="text-button" disabled={busy || !!problem} onClick={() => void save(id, null)}>{uiText("Remove from map")}</button>}
      </div>
    </div>}
    {draft && <div className="map-note-card draft">
      <div className="map-note-kind"><Icon name="spark" size={13} />{uiText("Agent draft")}</div>
      {draft.note ? body(draft.note, draftIssue) : <p>{draftIssue}</p>}
      <div className="map-note-actions">
        {draft.note && !draftIssue && writable && <button className="primary" disabled={busy || !!problem} title={uiText("Save to ") + mapNotesPath}
          onClick={() => { if (draft.note) { select(id); void save(id, draft.note); } }}>{note ? uiText("Replace on map") : uiText("Add to map")}</button>}
        <button className="text-button" onClick={() => onAgent(draft.conversation)}>{uiText("View reply")}</button>
      </div>
    </div>}
    {problem && <div role="alert">{problem} <button onClick={retry}>{uiText("Reload")}</button></div>}
    {ask && scope && <button className="small-button" title={uiText("Open a new Agent draft. Review and send it in the side panel.")}
      onClick={() => { onAgent('new'); ask(projectId, noteQuestion(id, scope.version)); }}>
      <Icon name="spark" size={13} />{note || draft ? uiText("Ask for another note") : uiText("Ask Agent for a note")}
    </button>}
  </div>;
}
