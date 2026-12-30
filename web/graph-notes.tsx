import { getLanguage } from './i18n/index.js';
import { uiLocale, uiText } from './i18n/messages.js';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import type { WorkLayers } from '../src/work-layers.js';
import type { GraphTurn } from '../src/work-graph.js';
import { noteSpace, type Item } from '../src/layers-layout.js';
import {
  autoNoteConversation,
  changeMapNote,
  mapNotesPath,
  noteProblem,
  noteProposals,
  noteQuestion,
  noteScope,
  projectWorkFingerprint,
  readInquiryWeb,
  readMapNotes,
  type InquiryNode,
  type MapNote,
} from '../src/graph/map-notes.js';
import { bindInquiryToLayers } from '../src/graph/inquiry-binding.js';
import type { ProjectFiles } from './sources.js';
import { Icon } from './icons.js';
import { ShellContext } from './shell-services.js';
import './graph-notes.css';

export type SynthStatus = RhoOutput<'project.graph.synthesize'>;

const autoSynthStorageKey = 'rho.graph.autoSynthesize.v1';

const defaultSynthStatus = (state: SynthStatus['state'] = 'idle'): SynthStatus => ({
  state,
  fingerprint: '',
  synthesizedFingerprint: null,
  synthesizedLanguage: null,
  agent: null,
  model: null,
  updatedAt: null,
  error: null,
});

export function useMapNotes(client: BrowserClient, snapshot: WorkspaceSnapshot, files: ProjectFiles, layers: WorkLayers, turns: GraphTurn[]) {
  const { id: projectId } = snapshot.project;
  const can = (name: string) => snapshot.catalog.operations.some(o => o.method === name && o.authorized && o.state === 'available');
  const readable = can('document.open'), writable = readable && can('document.edit') && can('document.save');
  const synthAuthorized = writable && can('project.graph.synthesize');
  const [visible, show] = useState(true), [busy, setBusy] = useState(false);
  const [content, setContent] = useState<string | null>(null), [problem, warn] = useState('');
  const [contentLoaded, setContentLoaded] = useState(false);
  const [refresh, reload] = useState(0);
  const [autoSynthesize, setAutoSynthesizeState] = useState<boolean>(() => {
    try { return localStorage.getItem(autoSynthStorageKey) === '1'; } catch { return false; }
  });
  const setAutoSynthesize = useCallback((on: boolean) => {
    setAutoSynthesizeState(on);
    try { localStorage.setItem(autoSynthStorageKey, on ? '1' : '0'); } catch { /* ignore */ }
  }, []);

  const [synth, setSynth] = useState<SynthStatus>(() => defaultSynthStatus(synthAuthorized ? 'idle' : 'unavailable'));
  const lastAutoAttemptRef = useRef('');

  useEffect(() => {
    setContentLoaded(false);
    lastAutoAttemptRef.current = '';
    setSynth(defaultSynthStatus(synthAuthorized ? 'idle' : 'unavailable'));
  }, [projectId, synthAuthorized]);

  const file = files.files.find(f => f.path === mapNotesPath);
  const shared = snapshot.documents.find(d => d.path === mapNotesPath);
  useEffect(() => {
    // Do not even open a missing document while exploring the graph.
    if (!readable || (!file && !shared)) {
      setContent(null);
      warn('');
      setContentLoaded(true);
      return;
    }
    let live = true;
    client.call('document.open', { projectId, path: mapNotesPath }).then(d => {
      if (!live) return;
      if (d.dirty || d.pendingSave) throw new Error(uiText("Finish saving the shared graph-notes.json draft first."));
      const text = d.diskDigest === null ? null : d.content;
      if (text !== null) readMapNotes(text);
      setContent(text);
      warn('');
      setContentLoaded(true);
    }).catch(error => {
      if (live) {
        setContent(null);
        warn(error instanceof Error ? error.message : uiText("Cannot load graph notes."));
        setContentLoaded(true);
      }
    });
    return () => { live = false; };
  }, [client, projectId, readable, file?.modifiedAt, shared?.version, shared?.dirty, shared?.diskDigest, refresh]);

  const saved = useMemo(() => new Map((content === null ? [] : readMapNotes(content)).map(n => [n.node, n])), [content]);
  const web = useMemo(() => readInquiryWeb(content), [content]);
  const inquiry = useMemo(() => bindInquiryToLayers(layers, visible ? web : null), [layers, web, visible]);
  const fingerprint = useMemo(() => projectWorkFingerprint(layers), [layers]);

  const triggerSynthesize = useCallback((force = false) => {
    if (!synthAuthorized) return;
    const lang = uiLocale() === 'zh-CN' ? 'zh-CN' : 'en';
    client.call('project.graph.synthesize', { projectId, force, language: lang })
      .then(res => {
        setSynth(res);
        if (res.state === 'ready') {
          reload(n => n + 1);
          files.refresh();
        }
      })
      .catch(err => {
        setSynth(prev => ({
          ...prev,
          state: 'failed',
          error: err instanceof Error ? err.message : uiText("Synthesis request failed."),
        }));
      });
  }, [client, projectId, synthAuthorized, files]);

  // Query background synthesizer state and automatically distill key turning points when new
  // completed work is present (never runs on paired/read-only links or unconfigured services).
  useEffect(() => {
    if (!synthAuthorized || !contentLoaded) return;
    let live = true;
    client.call('project.graph.synthesize', { projectId, statusOnly: true })
      .then(statusRes => {
        if (!live) return;
        setSynth(statusRes);
        const serverFp = statusRes.fingerprint;
        const shouldAutoRun = autoSynthesize
          && statusRes.state !== 'failed'
          && statusRes.state !== 'unavailable'
          && statusRes.state !== 'empty'
          && statusRes.state !== 'running'
          && Boolean(serverFp)
          && (!web || web.version !== serverFp)
          && lastAutoAttemptRef.current !== `${projectId}:${serverFp}`;
        if (shouldAutoRun) {
          lastAutoAttemptRef.current = `${projectId}:${serverFp}`;
          const lang = uiLocale() === 'zh-CN' ? 'zh-CN' : 'en';
          return client.call('project.graph.synthesize', { projectId, force: false, language: lang })
            .then(runRes => { if (live) setSynth(runRes); });
        }
      })
      .catch(() => {});
    return () => { live = false; };
  }, [client, projectId, synthAuthorized, contentLoaded, autoSynthesize, fingerprint, web?.version]);

  // Lightweight status reconciliation only while a synthesis run is in flight.
  useEffect(() => {
    if (!synthAuthorized || synth.state !== 'running') return;
    let live = true;
    const timer = setInterval(() => {
      client.call('project.graph.synthesize', { projectId, statusOnly: true })
        .then(res => {
          if (!live) return;
          setSynth(res);
          if (res.state !== 'running') {
            reload(n => n + 1);
            files.refresh();
          }
        })
        .catch(() => {});
    }, 2400);
    return () => { live = false; clearInterval(timer); };
  }, [client, projectId, synthAuthorized, synth.state, files]);

  const canSynthesize = synthAuthorized && synth.state !== 'unavailable';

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
  const marked = useMemo(() => {
    if (!visible) return new Set<string>();
    // When an InquiryWeb is synthesized, turning points render natively inside Milestone rows & LineCards;
    // keep floating NoteLabels strictly for user-authored manual notes so banners never double up.
    if (web) {
      return new Set([...saved.values()].filter(n => n.conversation !== autoNoteConversation).map(n => n.node));
    }
    return new Set(saved.keys());
  }, [visible, saved, web]);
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
  return {
    layers,
    entries,
    marked,
    visible,
    show,
    writable,
    busy,
    problem,
    save,
    retry: () => reload(n => n + 1),
    projectId,
    web,
    inquiry,
    fingerprint,
    synth,
    canSynthesize,
    autoSynthesize,
    setAutoSynthesize,
    triggerSynthesize,
  };
}
export const MapNotes = createContext<ReturnType<typeof useMapNotes> | null>(null);

export function MapNotesMenu({ open, toggle, select }: { open: boolean; toggle: () => void; select: (id: string) => void }) {
  const state = useContext(MapNotes)!;
  const { entries, visible, show, problem, retry, web, inquiry, synth, canSynthesize, autoSynthesize, setAutoSynthesize, triggerSynthesize } = state;
  const manualEntries = [...entries.values()].filter(e => e.note?.conversation !== autoNoteConversation || e.draft);
  const count = visible ? inquiry.pivots.length || manualEntries.length || (web ? web.nodes.length : 0) : 0;
  const running = synth.state === 'running';
  const failed = synth.state === 'failed';
  return <div className="graph-pop-wrap">
    <button className={'small-button map-notes-button' + (open ? ' open' : '') + (running ? ' synth-running' : '')} aria-expanded={open} onClick={toggle}>
      <Icon name="spark" size={14} />
      <span>{running ? uiText("Updating…") : failed ? uiText("Distillation failed") : uiText("Agent notes")}</span>
      {!running && count > 0 && <span>{count}</span>}
      {problem && ' !'}
    </button>
    {open && <div role="dialog" aria-label={uiText("Agent notes")} className="graph-popover">
      <div className="graph-popover-head"><strong>{uiText("Agent notes")}</strong><span />
        <label className="map-note-toggle"><input type="checkbox" checked={visible} onChange={() => show(!visible)} /> {uiText("Show on map")}</label></div>
      {canSynthesize && <div className="map-note-synth-row">
        <label className="map-note-toggle">
          <input type="checkbox" checked={autoSynthesize} onChange={() => setAutoSynthesize(!autoSynthesize)} />
          <span>{uiText("Auto-distill turning points")}</span>
        </label>
        <button type="button" className="small-button" disabled={running} onClick={() => triggerSynthesize(true)}>
          <Icon name="refresh" size={12} />
          <span>{running ? uiText("Updating…") : uiText("Refresh")}</span>
        </button>
      </div>}
      {failed && <div role="alert" className="graph-popover-note">
        <strong>{uiText("Distillation failed")}</strong> {synth.error}
        <p>{uiText("The previous notes were kept. Refresh to try again.")}</p>
      </div>}
      {web && <p className="graph-popover-note"><strong>{web.agent}{web.model ? ` · ${web.model}` : ''}</strong> — {web.headline}</p>}
      {!web && <p className="graph-popover-note">{uiText("Select work and ask the side Agent for a note. Check its interpretation against the sources before saving it to")} {mapNotesPath}.</p>}
      {problem && <div role="alert">{problem} <button onClick={retry}>{uiText("Reload")}</button></div>}
      {inquiry.pivots.length > 0 && <ul className="graph-popover-list">{inquiry.pivots.map(p => <li key={p.inquiry.id}>
        <button className="graph-pop-row" onClick={() => { show(true); toggle(); select(p.targetId); }}>
          <span>{p.inquiry.title}</span>
          <small>{p.inquiry.kind === 'decision' ? uiText("Decision") : uiText("Discovery")}</small>
        </button>
      </li>)}</ul>}
      {manualEntries.length > 0 && <ul className="graph-popover-list">{manualEntries.map(e => <li key={e.id}>
        <button className="graph-pop-row" disabled={!e.node} onClick={() => { show(true); toggle(); select(e.id); }}>
          <span>{e.draft?.note?.title ?? e.note?.title ?? e.node?.title ?? e.id}</span>
          <small>{!e.node ? uiText("Source unavailable") : e.draftIssue || (e.draft ? uiText("Review draft") : e.issue ? uiText("Review source") : uiText("On map"))}</small>
        </button>
      </li>)}</ul>}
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

export function NotePanel({ id, hideDirectMilestone = false, footerOnly = false, onAgent, select }: { id: string; hideDirectMilestone?: boolean; footerOnly?: boolean; onAgent: (conversation?: string) => void; select: (id: string) => void }) {
  const state = useContext(MapNotes), shell = useContext(ShellContext);
  if (!state?.visible) return null;
  const { entries, layers, projectId, busy, writable, save, problem, retry, web, inquiry } = state;
  const node = layers.nodes.get(id);
  if (!node || node.level === 'workspace') return null;
  const entry = entries.get(id);
  const manualNote = entry?.note && (!web || entry.note.conversation !== autoNoteConversation) ? entry.note : undefined;
  const draft = entry?.draft;
  const issue = manualNote ? entry?.issue : '';
  const draftIssue = entry?.draftIssue;
  const hasReply = manualNote ? entry?.hasReply : false;
  const scope = noteScope(layers, node);
  const ask = shell?.draftAgent;

  if (footerOnly) {
    if (!ask || !scope || node.running) return null;
    return <button type="button" className="text-button gi-note-link" title={uiText("Open a new Agent draft. Review and send it in the side panel.")}
      onClick={() => { onAgent('new'); ask(projectId, noteQuestion(id, scope.version)); }}>
      <Icon name="spark" size={12} /><span>{manualNote || draft ? uiText("Ask for another note") : uiText("Ask Agent for a note")}</span>
    </button>;
  }

  const directMilestone = inquiry.byActivity.get(id);
  const relatedInquiries: InquiryNode[] = hideDirectMilestone
    ? []
    : directMilestone
      ? [directMilestone]
      : (node.level === 'line'
          ? (inquiry.byLine.get(id)?.turningPoints ?? [])
          : []);
  const targetByInquiry = useMemo(
    () => new Map(inquiry.pivots.map(p => [p.inquiry.id, p.targetId] as const)),
    [inquiry.pivots],
  );

  if (!manualNote && !draft && !relatedInquiries.length) return null;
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
    {relatedInquiries.length > 1 && (
      <div className="gi-synth-section-head">
        <span>{uiText("Key turning points")} ({relatedInquiries.length})</span>
        {web && <small>{web.agent}</small>}
      </div>
    )}
    {relatedInquiries.map(inq => {
      const jumpId = targetByInquiry.get(inq.id);
      const canJump = !!jumpId && jumpId !== id;
      return <div key={inq.id} className={'gi-flat-synth kind-' + inq.kind}>
        <div className="map-note-kind">
          <span className={'synth-dot kind-' + inq.kind} aria-hidden="true" />
          <span>{inq.kind === 'decision' ? uiText("Decision") : inq.kind === 'anomaly' ? uiText("Discovery") : uiText("Conclusion")}</span>
          {relatedInquiries.length === 1 && web && <small style={{ marginLeft: 'auto', fontWeight: 400 }}>{web.agent}</small>}
          {canJump && (
            <button type="button" className="text-button gi-synth-jump" onClick={() => select(jumpId!)}>
              <span>{uiText("Inspect")}</span>
              <Icon name="chevron" size={11} />
            </button>
          )}
        </div>
        <strong>{inq.title}</strong>
        <p>{inq.summary}</p>
        {inq.metrics && inq.metrics.length > 0 && <p className="synth-metrics">{inq.metrics.join('  ·  ')}</p>}
        {inq.alternative && <div className="synth-alt">
          <b>{uiText("Alternative & trade-off")}</b>
          <span>{inq.alternative}</span>
        </div>}
      </div>;
    })}
    {manualNote && <div className="map-note-card">
      <div className="map-note-kind"><Icon name="spark" size={13} />{uiText("Agent note · On map")}</div>
      {body(manualNote, issue)}
      <div className="map-note-actions">
        {hasReply && <button className="text-button" onClick={() => onAgent(manualNote.conversation)}>{uiText("View reply")}</button>}
        {writable && <button className="text-button" disabled={busy || !!problem} onClick={() => void save(id, null)}>{uiText("Remove from map")}</button>}
      </div>
    </div>}
    {draft && <div className="map-note-card draft">
      <div className="map-note-kind"><Icon name="spark" size={13} />{uiText("Agent draft")}</div>
      {draft.note ? body(draft.note, draftIssue) : <p>{draftIssue}</p>}
      <div className="map-note-actions">
        {draft.note && !draftIssue && writable && <button className="primary" disabled={busy || !!problem} title={uiText("Save to ") + mapNotesPath}
          onClick={() => { if (draft.note) { select(id); void save(id, draft.note); } }}>{manualNote ? uiText("Replace on map") : uiText("Add to map")}</button>}
        <button className="text-button" onClick={() => onAgent(draft.conversation)}>{uiText("View reply")}</button>
      </div>
    </div>}
    {problem && <div role="alert">{problem} <button onClick={retry}>{uiText("Reload")}</button></div>}
  </div>;
}
