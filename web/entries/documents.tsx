import { uiText } from '../i18n/messages.js';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Prec, RangeSetBuilder, StateEffect, StateField, type EditorState, type Range } from '@codemirror/state';
import { Decoration, EditorView as CodeView, ViewPlugin, WidgetType, keymap, type DecorationSet, type EditorView } from '@codemirror/view';
import { DocumentCardBody, DocumentEditorView, documentForms, editorEntry } from '@rho-workspace/plugin-documents/ui';
import { describeAnchor, projectDocumentNote } from '@rho-workspace/plugin-annotations/ui';
import { graphMarks, graphNodeAt, languageNames, runPurpose, scriptFlow, scriptGraph, scriptLanguage, selectionCode, statementAt, type Making } from '@rho-workspace/plugin-kernel/code';
import { ScriptFlowView } from '@rho-workspace/plugin-kernel/ui';
import type { FrameBodyProps, UiContribution, UiViewProps } from '../../src/ui-contract.js';
import { blockAt, MarkdownPins, useTextNote } from './text-note.js';
import { Icon } from '../icons.js';
import { ProviderMark } from '../brand-marks.js';
import { languageExtensions, languageOf } from '../languages.js';
import { editorAutocompleteExtensions } from '../editor-autocomplete.js';
import { StudioToolsContext } from '../studio-tools-context.js';
import { WorkspaceViewsContext } from '../shell/workspace-views.js';
import { useStudioCollab } from '../studio-collab.js';
import {
  StickyNoteCard,
  StickyNoteComposer,
  ViewNotesHeaderPill,
  spotFromElement,
  useFloatingStickyNotes,
  type StickyAnchorSpot,
} from '../sticky-notes.js';
import { resolveNoteLiveActivity, subscribeStickyFocus } from '../sticky-meta.js';

// A session without edit grants still reads the document.
const editable = (props: UiViewProps) => ['document.edit', 'document.undoOwn', 'document.revert', 'document.change.read'].every(m => props.snapshot.catalog.operations.some(o => o.method === m && o.state === 'available' && o.authorized));

type Mark = { from: number; to: number; kind: 'here' | 'from' | 'into' };
type CollabLineMark = {
  from: number;
  to: number;
  kind: 'locus' | 'note' | 'note-agent';
  pin?: {
    annotationId: string;
    label: string;
    preview: string;
    isAgent: boolean;
    liveState?: 'working' | 'waiting-input' | null;
    onTrigger: (annotationId: string, el: HTMLElement) => void;
  };
};

class InlineStickyPinWidget extends WidgetType {
  constructor(
    readonly annotationId: string,
    readonly label: string,
    readonly preview: string,
    readonly isAgent: boolean,
    readonly liveState: 'working' | 'waiting-input' | null,
    readonly onTrigger: (annotationId: string, el: HTMLElement) => void,
  ) {
    super();
  }
  eq(other: InlineStickyPinWidget) {
    return this.annotationId === other.annotationId
      && this.preview === other.preview
      && this.isAgent === other.isAgent
      && this.liveState === other.liveState;
  }
  toDOM() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.stickyPin = 'true';
    btn.dataset.annotationId = this.annotationId;
    btn.className = 'rho-cm-sticky-pin'
      + (this.isAgent ? ' agent' : ' human')
      + (this.liveState === 'working' ? ' is-working' : this.liveState === 'waiting-input' ? ' is-waiting' : '');
    btn.title = this.preview || uiText("Open sticky note ({0})", this.label);
    btn.setAttribute('aria-label', uiText("Open sticky note on {0}", this.label));
    btn.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h14a1 1 0 0 1 1 1v10l-5 5H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM15 15h5M15 15v5"/></svg>'
      + (this.liveState ? '<span class="rho-sticky-pin-live ' + (this.liveState === 'waiting-input' ? 'waiting' : 'working') + '" aria-hidden="true"></span>' : '');
    btn.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); });
    btn.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      this.onTrigger(this.annotationId, btn);
    });
    return btn;
  }
  ignoreEvent() { return true; }
}

const setMarks = StateEffect.define<Mark[]>();
const setCollabMarks = StateEffect.define<CollabLineMark[]>();

const flowMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    marks = marks.map(tr.changes);
    for (const effect of tr.effects) if (effect.is(setMarks)) {
      const doc = tr.state.doc, lines = new Map<number, Mark['kind']>();
      for (const mark of effect.value) for (let n = mark.from; n <= Math.min(mark.to, doc.lines); n++) if (!lines.has(n) || mark.kind === 'here') lines.set(n, mark.kind);
      const built = new RangeSetBuilder<Decoration>();
      for (const [n, kind] of [...lines].sort((a, b) => a[0] - b[0])) built.add(doc.line(n).from, doc.line(n).from, Decoration.line({ class: 'cm-flow-' + kind }));
      marks = built.finish();
    }
    return marks;
  },
  provide: field => CodeView.decorations.from(field),
});

const collabMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    marks = marks.map(tr.changes);
    for (const effect of tr.effects) if (effect.is(setCollabMarks)) {
      const doc = tr.state.doc;
      const lineKind = new Map<number, CollabLineMark['kind']>();
      const items: Range<Decoration>[] = [];
      for (const mark of effect.value) {
        const start = Math.max(1, Math.min(mark.from, doc.lines));
        const end = Math.max(start, Math.min(mark.to, doc.lines));
        for (let n = start; n <= end; n++) {
          if (!lineKind.has(n) || mark.kind === 'locus') lineKind.set(n, mark.kind);
        }
        if (mark.pin) {
          const pinLine = doc.line(start);
          items.push(
            Decoration.widget({
              widget: new InlineStickyPinWidget(
                mark.pin.annotationId,
                mark.pin.label,
                mark.pin.preview,
                mark.pin.isAgent,
                mark.pin.liveState ?? null,
                mark.pin.onTrigger,
              ),
              side: 1,
            }).range(pinLine.to),
          );
        }
      }
      for (const [n, kind] of lineKind.entries()) {
        const cls = kind === 'locus' ? 'rho-locus-line' : kind === 'note-agent' ? 'rho-note-line-agent' : 'rho-note-line';
        items.push(Decoration.line({ class: cls }).range(doc.line(n).from));
      }
      marks = Decoration.set(items, true);
    }
    return marks;
  },
  provide: field => CodeView.decorations.from(field),
});

const bufferBytes = (props: UiViewProps) => Math.max(1, Math.min(1024 * 1024, (props.snapshot.limits.documents as { maxBufferBytes?: number } | undefined)?.maxBufferBytes ?? 1024 * 1024));

function spotAtLine(editor: EditorView | null, lineNum: number): StickyAnchorSpot | null {
  if (!editor) return null;
  const clamped = Math.max(1, Math.min(lineNum, editor.state.doc.lines));
  const line = editor.state.doc.line(clamped);
  const coords = editor.coordsAtPos(line.to) ?? editor.coordsAtPos(line.from);
  if (!coords) return null;
  return { left: coords.left, top: coords.top, right: coords.right + 16, bottom: coords.bottom, placement: 'right' };
}

// Scroll targets only, per connected client and exact document revision. Never
// retain the editor, its undo state or the text when navigating away.
const editorPlaces = new WeakMap<UiViewProps['client'], Map<string, StateEffect<unknown>>>();

export function Editor(props: UiViewProps & { Reader?: React.ComponentType<UiViewProps> }) {
  const { Reader } = props;
  const [surface, setSurface] = useState<HTMLElement | null>(null);
  const binding = props.view.bindings.document as { documentId?: string } | undefined;
  const doc = props.snapshot.documents.find(d => d.id === binding?.documentId);
  const canType = editable(props) && (!doc?.path.startsWith('server://') || props.principalId === 'browser:local');
  const saveable = canType && props.snapshot.catalog.operations.some(o => o.method === 'document.save' && o.state === 'available' && o.authorized);
  const path = doc?.path, language = scriptLanguage(path), runCode = props.shell?.runCode, runnable = !!language && !!runCode;
  const [editor, setEditor] = useState<EditorView | null>(null);
  // The editor can already have its text before its mark fields are installed.
  // Reapply existing notes and flow marks when those extensions become ready.
  const [marksVersion, setMarksVersion] = useState(0);
  useEffect(() => { if (!Reader) props.onViewState?.(editor ? 'ready' : 'loading'); }, [editor, Reader, props.onViewState]);
  // Restore this exact document revision after the editor has received its text.
  // Restoring a viewport must never run a cell, focus the editor or dispatch an edit.
  const positionKey = JSON.stringify([props.projectId, props.principalId, props.viewId, doc?.id, doc?.revision, doc?.version]);
  useEffect(() => {
    if (!editor || !doc || !props.active) return;
    const positions = editorPlaces.get(props.client) ?? new Map<string, StateEffect<unknown>>();
    editorPlaces.set(props.client, positions);
    const scroll = editor.scrollDOM;
    const target = positions.get(positionKey);
    let restored = !target;
    const restore = () => {
      if (restored || !target || !scroll.clientHeight || !editor.state.doc.length) return;
      restored = true;
      editor.dispatch({ effects: target });
    };
    const record = () => {
      if (!restored || !scroll.clientHeight) return;
      positions.delete(positionKey);
      positions.set(positionKey, editor.scrollSnapshot());
      if (positions.size > 64) positions.delete(positions.keys().next().value!);
    };
    const resized = new ResizeObserver(restore);
    resized.observe(editor.contentDOM);
    scroll.addEventListener('scroll', record, { passive: true });
    restore();
    return () => { resized.disconnect(); scroll.removeEventListener('scroll', record); };
  }, [editor, props.active, props.client, positionKey]);
  const page = useContext(WorkspaceViewsContext);
  const tools = useContext(StudioToolsContext);
  const remote = tools?.remote;
  const serverFile = path?.startsWith('server://');
  const location = serverFile ? path?.split('/')[2] : language ? page?.runPlace?.(language) : undefined;
  const checking = remote?.enabled && !location;
  const destination = remote?.places.find(p => p.placeId === location);
  const label = location === 'local' ? uiText("This machine") : destination?.label ?? location;
  const showLocation = serverFile || !!remote?.places.length || (location && location !== 'local');
  const route = { ...(serverFile ? { documentId: doc?.id } : {}), ...(showLocation ? { place: location } : {}) };
  const runAt = useRef((_: EditorView) => {});
  runAt.current = view => {
    if (!language || !runCode || !path || checking) return;
    const state = view.state, main = state.selection.main;
    if (!main.empty) {
      const last = state.doc.lineAt(main.to).from === main.to ? main.to - 1 : main.to;
      void runCode({ ...route, viewId: props.viewId, language, code: selectionCode(state.sliceDoc(main.from, main.to), language), purpose: runPurpose(path, state.doc.lineAt(main.from).number, state.doc.lineAt(last).number) });
      return;
    }
    const { statement, next } = statementAt(state.doc.toString(), state.doc.lineAt(main.head).number, language);
    if (statement) void runCode({ ...route, viewId: props.viewId, language, code: statement.code, purpose: runPurpose(path, statement.from, statement.to) });
    if (next) view.dispatch({ selection: { anchor: state.doc.line(next).from }, scrollIntoView: true });
  };

  const collab = useStudioCollab();
  const canAnnotate = props.snapshot.catalog.operations.some(o => o.method === 'annotation.create' && o.state === 'available' && o.authorized);
  const [liveContent, setLiveContent] = useState('');
  const [selRange, setSelRange] = useState<{ from: number; to: number; lines: [number, number] } | null>(null);
  const [composingNote, setComposingNote] = useState<{ version: number; from: number; to: number; lines: [number, number]; spot: StickyAnchorSpot | null } | null>(null);
  const readSurface = useCallback((element: HTMLElement | null, content: string) => {
    setSurface(element);
    if (element) setLiveContent(content);
  }, []);
  const quick = useTextNote(!!doc && props.active && canAnnotate && !composingNote, editor, surface, liveContent);
  const sticky = useFloatingStickyNotes();
  const toggleNoteRef = useRef(sticky.toggleNote);
  toggleNoteRef.current = sticky.toggleNote;

  const docLoci = useMemo(() => collab.loci.filter(l =>
    l.locus.kind === 'document' && ((doc?.id && l.locus.documentId === doc.id) || (path && l.locus.path === path)),
  ), [collab.loci, doc?.id, path]);

  const docThreads = useMemo(() => {
    const all = props.snapshot.annotations ?? [];
    const out: Array<{ thread: any; projection: ReturnType<typeof projectDocumentNote>; label: string }> = [];
    for (const t of all) {
      const a = (t as any).anchor;
      if (a?.kind !== 'document') continue;
      if ((doc?.id && a.documentId === doc.id) || (path && (a.path === path || (t as any).source?.source?.path === path))) {
        const proj = projectDocumentNote(t as any, liveContent, doc?.version ?? 1);
        const lines = proj?.lines ?? a.lines;
        const label = Array.isArray(lines) ? (lines[0] === lines[1] ? `L${lines[0]}` : `L${lines[0]}–${lines[1]}`) : describeAnchor(t as any);
        out.push({ thread: t, projection: proj, label });
      }
    }
    return out;
  }, [props.snapshot.annotations, doc?.id, doc?.version, path, liveContent]);

  const pins = useMemo(() => docThreads.flatMap(d => {
    if (!d.projection || d.projection.state === 'outdated' || d.thread.status === 'resolved') return [];
    const live = resolveNoteLiveActivity(d.thread, collab);
    return [{
      id: d.thread.annotationId,
      line: d.projection.lines[0],
      label: live ? `${live.agentName} · ${live.stepText || uiText("Working")}` : d.label,
      isAgent: typeof d.thread.messages?.[0]?.author === 'string' && d.thread.messages[0].author.startsWith('agent:'),
      liveState: live?.state ?? null,
    }];
  }), [docThreads, collab]);
  const jumpToLine = useCallback((lineNum: number) => {
    if (surface) blockAt(surface, lineNum)?.scrollIntoView({ block: 'center' });
    if (!editor) return;
    const clamped = Math.max(1, Math.min(lineNum, editor.state.doc.lines));
    const pos = editor.state.doc.line(clamped).from;
    editor.dispatch({ selection: { anchor: pos }, effects: CodeView.scrollIntoView(pos, { y: 'center' }) });
  }, [editor, surface]);

  useEffect(() => {
    if (!props.active) return;
    return subscribeStickyFocus(req => {
      const hit = docThreads.find(d => d.thread.annotationId === req.annotationId);
      if (!hit) return false;
      setComposingNote(null);
      if (hit.projection) {
        jumpToLine(hit.projection.lines[0]);
        requestAnimationFrame(() => {
          sticky.openNoteAt(hit.thread.annotationId, spotAtLine(editor, hit.projection!.lines[0]));
        });
      } else {
        sticky.openNoteAt(hit.thread.annotationId, null);
      }
      return true;
    });
  }, [props.active, docThreads, jumpToLine, editor, sticky.openNoteAt]);

  useEffect(() => {
    if (!editor) return;
    setLiveContent(editor.state.doc.toString());
    const main = editor.state.selection.main;
    const startLine = editor.state.doc.lineAt(main.from).number;
    const endPos = main.to > main.from && editor.state.doc.lineAt(main.to).from === main.to ? main.to - 1 : main.to;
    const endLine = editor.state.doc.lineAt(endPos).number;
    setSelRange({ from: main.from, to: main.to, lines: [startLine, endLine] });
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    const list: CollabLineMark[] = [];
    for (const { thread, projection, label } of docThreads) {
      if (thread.status === 'resolved' || !projection) continue;
      const first = thread.messages?.[0];
      const firstAuthor = first?.author ?? '';
      const isAgent = firstAuthor.startsWith('agent:');
      const who = collab.agentInfo(firstAuthor).name;
      const rawText = String(first?.draft?.text ?? '').replace(/\s+/g, ' ').trim();
      const live = resolveNoteLiveActivity(thread, collab);
      const preview = live
        ? `${live.agentName} · ${live.stepText || uiText("Working")}`
        : (rawText ? `${who}: ${rawText.length > 80 ? rawText.slice(0, 78) + '…' : rawText}` : who);
      list.push({
        from: projection.lines[0],
        to: projection.lines[1],
        kind: isAgent ? 'note-agent' : 'note',
        pin: {
          annotationId: thread.annotationId,
          label,
          preview,
          isAgent,
          liveState: live?.state ?? null,
          onTrigger: (id, el) => {
            setComposingNote(null);
            toggleNoteRef.current(id, spotFromElement(el, 'right'));
          },
        },
      });
    }
    for (const l of docLoci) {
      if (l.locus.lines) list.push({ from: l.locus.lines[0], to: l.locus.lines[1], kind: 'locus' });
    }
    editor.dispatch({ effects: setCollabMarks.of(list) });
  }, [editor, marksVersion, docThreads, docLoci, collab]);

  const saved = props.view.props.flow === true;
  const [flowOpen, setFlowOpen] = useState(saved);
  useEffect(() => setFlowOpen(saved), [saved]);
  const [text, setText] = useState(''), [line, setLine] = useState<number | null>(null);
  const watched = useRef({ text: (_: EditorState) => {}, line: (_: EditorState) => {} });
  const typing = useRef<ReturnType<typeof setTimeout>>(undefined);
  watched.current = {
    text: state => { if (!flowOpen) return; clearTimeout(typing.current); typing.current = setTimeout(() => setText(state.doc.toString()), 250); },
    line: state => { if (flowOpen) setLine(state.doc.lineAt(state.selection.main.head).number); },
  };
  useEffect(() => { if (flowOpen && editor) { setText(editor.state.doc.toString()); setLine(editor.state.doc.lineAt(editor.state.selection.main.head).number); } }, [flowOpen, editor]);
  useEffect(() => () => clearTimeout(typing.current), []);
  const graph = useMemo(() => flowOpen && language ? scriptGraph(scriptFlow(text, language), language) : null, [flowOpen, language, text]);
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    if (!graph || line === null || graph.nodes.get(chosen ?? '')?.made.some(m => m.from <= line && line <= m.to)) return;
    const here = graphNodeAt(graph, line);
    if (here) setChosen(here.id);
  }, [graph, line]);
  const marked = useRef(false);
  useEffect(() => {
    if (!editor) return;
    const marks: Mark[] = graph && chosen ? graphMarks(graph, chosen) : [];
    if (!marks.length && !marked.current) return;
    marked.current = marks.length > 0;
    editor.dispatch({ effects: setMarks.of(marks) });
  }, [editor, marksVersion, graph, chosen]);
  const toggleFlow = (open: boolean) => { setFlowOpen(open); page?.setProps?.(props.viewId, { flow: open }); };
  const goTo = (making: Making) => {
    if (!editor) return;
    const at = editor.state.doc.line(Math.min(making.from, editor.state.doc.lines)).from;
    editor.dispatch({ selection: { anchor: at }, effects: CodeView.scrollIntoView(at, { y: 'start', yMargin: 48 }) });
  };
  const collabWatcher = useRef((state: EditorState, docChanged: boolean) => {});
  collabWatcher.current = (state, docChanged) => {
    if (docChanged) setLiveContent(state.doc.toString());
    const main = state.selection.main;
    const startLine = state.doc.lineAt(main.from).number;
    const endPos = main.to > main.from && state.doc.lineAt(main.to).from === main.to ? main.to - 1 : main.to;
    const endLine = state.doc.lineAt(endPos).number;
    setSelRange({ from: main.from, to: main.to, lines: [startLine, endLine] });
  };
  const canCompleteKernel = Boolean(
    language && props.snapshot.catalog.operations.some(o => o.method === 'kernel.complete' && o.state === 'available' && o.authorized),
  );
  const completionEnv = useRef({ client: props.client, projectId: props.projectId, shell: props.shell, canCompleteKernel, language });
  completionEnv.current = { client: props.client, projectId: props.projectId, shell: props.shell, canCompleteKernel, language };
  const extensionsFor = useMemo(() => async (file: string) => {
    const langKind = languageOf(file);
    const base = await languageExtensions(file);
    const ac = canType
      ? await editorAutocompleteExtensions({
        language: langKind,
        projectFiles: () => completionEnv.current.shell?.projectFiles?.() ?? [],
        completeKernel: langKind === 'r' || langKind === 'python'
          ? async (line: string) => {
            const env = completionEnv.current;
            if (!env.canCompleteKernel || !env.language) return null;
            const res = await env.client.call('kernel.complete', { projectId: env.projectId, language: env.language, line }).catch(() => null) as { state?: string; from?: number; items?: Array<{ label: string; type: string }> } | null;
            if (!res || res.state !== 'shown' || !Array.isArray(res.items) || !res.items.length) return null;
            return { from: res.from ?? line.length, items: res.items };
          }
          : undefined,
      }).catch(() => [])
      : [];
    return [
      ...base,
      ...ac,
      collabMarks,
    ViewPlugin.define(view => {
      setMarksVersion(n => n + 1);
      collabWatcher.current(view.state, true);
      return { update: update => { if (update.docChanged || update.selectionSet) collabWatcher.current(update.state, update.docChanged); } };
    }),
    ...(language ? [
      flowMarks,
      ViewPlugin.define(view => {
        watched.current.text(view.state); watched.current.line(view.state);
        return { update: update => { if (update.docChanged) watched.current.text(update.state); if (update.docChanged || update.selectionSet) watched.current.line(update.state); } };
      }),
      ...(runnable ? [Prec.highest(keymap.of([{ key: 'Mod-Enter', preventDefault: true, run: view => { if (view.composing) return false; runAt.current(view); return true; } }]))] : []),
    ] : []),
    ];
  }, [language, runnable, canType]);
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const openNoteForSelection = (btnEl?: HTMLElement | null) => {
    if (!editor || !doc) return;
    const main = editor.state.selection.main;
    const lineObj = editor.state.doc.lineAt(main.from);
    const from = main.empty ? lineObj.from : main.from;
    const to = main.empty ? lineObj.to : main.to;
    const endPos = to > from && editor.state.doc.lineAt(to).from === to ? to - 1 : to;
    const lines: [number, number] = [editor.state.doc.lineAt(from).number, editor.state.doc.lineAt(endPos).number];
    const spot = spotAtLine(editor, lines[0]) ?? (btnEl ? spotFromElement(btnEl, 'below') : null);
    setComposingNote({ version: doc.version, from, to, lines, spot });
  };

  const body = <div className="rho-sticky-layer">
    <div className="rho-sticky-main">
      {docLoci.length > 0 && (
        <div className="rho-editor-locus-bar" role="status">
          {docLoci.map(l => (
            <button
              key={l.agentKey}
              type="button"
              className="rho-locus-pill"
              onClick={() => { if (l.locus.lines) jumpToLine(l.locus.lines[0]); }}
            >
              <span className="rho-locus-pill-avatar"><ProviderMark name={l.markName} size={11} /></span>
              <span>
                {l.agentName} · {l.locus.action === 'edit' ? uiText("Editing") : uiText("Reading")}
                {l.locus.lines ? ` L${l.locus.lines[0]}${l.locus.lines[1] !== l.locus.lines[0] ? `–${l.locus.lines[1]}` : ''}` : ''}
              </span>
            </button>
          ))}
        </div>
      )}
      {Reader ? <Reader {...props} {...{ onReadSurface: readSurface, onSourceEditor: setEditor, sourceExtensions: extensionsFor }} /> :
      <DocumentEditorView view={props.view} extensionsFor={extensionsFor} onEditor={setEditor} projectId={props.projectId} client={props.client} active={props.active}
        documentVersion={doc?.version} documentRevision={doc?.revision} principalId={props.principalId} contextTarget={props.contextTarget} headerTarget={props.headerTarget} maxUnconfirmedBytes={bufferBytes(props)} editable={canType} saveable={saveable}
        reviewSelection={props.shell?.openReview ? anchor => props.shell!.openReview!(undefined, anchor) : undefined}
        askable={props.snapshot.catalog.operations.some(o => o.method === 'context.create' && o.state === 'available' && o.authorized)} />}
      {surface && pins.length > 0 && <MarkdownPins page={surface} pins={pins} toggle={(id, el) => sticky.toggleNote(id, spotFromElement(el))}/>}
    </div>
    {doc && quick.action(item => setComposingNote({ ...item, version: doc.version }),
      quick.target && quick.target.lines[0] !== quick.target.lines[1] ? 'L' + quick.target.lines.join('–') : 'L' + quick.target?.lines[0])}
    {props.active && composingNote && doc && (
      <StickyNoteComposer
        projectId={props.projectId}
        client={props.client}
        anchor={{
          kind: 'document',
          documentId: doc.id,
          version: composingNote.version,
          from: composingNote.from,
          to: composingNote.to,
          ...(path ? { path } : {}),
          lines: composingNote.lines,
        }}
        anchorLabel={`${(path ?? uiText("File")).split('/').at(-1)} · ${composingNote.lines[0] === composingNote.lines[1] ? `L${composingNote.lines[0]}` : `L${composingNote.lines[0]}–${composingNote.lines[1]}`}`}
        spot={composingNote.spot}
        onCreated={(created, handoff) => {
          const spot = composingNote.spot;
          setComposingNote(null);
          sticky.openNoteAt(created.annotationId, spot, handoff);
        }}
        onCancel={() => setComposingNote(null)}
      />
    )}
    {props.active && sticky.visibleEntries.map((entry, idx) => {
      const hit = docThreads.find(d => d.thread.annotationId === entry.id);
      if (!hit) return null;
      const { thread, projection, label } = hit;
      return (
        <StickyNoteCard
          initialHandoff={entry.initialHandoff}
          key={thread.annotationId}
          thread={thread}
          projectId={props.projectId}
          client={props.client}
          principalId={props.principalId}
          anchorLabel={label}
          currentPath={path}
          provenance={projection && projection.state !== 'exact' ? {
            state: projection.state,
            summary: projection.state === 'relocated'
              ? uiText("Relocated from L{0}–{1} (v{2})", projection.originalLines[0], projection.originalLines[1], projection.anchoredVersion)
              : uiText("Anchored lines changed since v{0}", projection.anchoredVersion),
          } : null}
          spot={entry.spot}
          pinnedOnScreen={entry.pinned}
          stackIndex={idx}
          onTogglePinOnScreen={force => sticky.togglePinOnScreen(thread.annotationId, entry.spot, force)}
          onFocusAnchor={() => { if (projection) jumpToLine(projection.lines[0]); }}
          onDeleted={id => sticky.foldNote(id)}
          onClose={() => sticky.foldNote(thread.annotationId)}
        />
      );
    })}
  </div>;

  return <>
    {canAnnotate && doc && editor && props.active && props.headerTarget && createPortal(
      <button
        type="button"
        data-sticky-pin="true"
        className="rho-view-notes-btn"
        title={uiText("Stick a note on the selected lines (or current cursor line)")}
        onClick={e => openNoteForSelection(e.currentTarget)}
      >
        <Icon name="sticky-plus" size={12} />
        <span>{uiText("Stick")}{selRange ? ` L${selRange.lines[0]}${selRange.lines[1] !== selRange.lines[0] ? `–${selRange.lines[1]}` : ''}` : ''}</span>
      </button>,
      props.headerTarget,
      'doc-add-note-' + props.viewId,
    )}
    <ViewNotesHeaderPill
      headerTarget={props.headerTarget}
      active={props.active}
      threads={docThreads.map(d => ({ thread: d.thread, label: d.label, state: d.projection?.state }))}
      hasOpenCards={sticky.visibleEntries.length > 0}
      onFoldAll={sticky.foldAll}
      onSelectThread={(id, fallbackSpot) => {
        setComposingNote(null);
        const hit = docThreads.find(d => d.thread.annotationId === id);
        if (hit?.projection) {
          jumpToLine(hit.projection.lines[0]);
          requestAnimationFrame(() => {
            sticky.openNoteAt(id, spotAtLine(editor, hit.projection!.lines[0]) ?? fallbackSpot);
          });
        } else {
          sticky.openNoteAt(id, fallbackSpot);
        }
      }}
    />
    {language && props.active && props.headerTarget && createPortal(<label title={uiText("Show how this script's values are made, read from its code")}><input type="checkbox" checked={flowOpen} onChange={event => toggleFlow(event.target.checked)} />{uiText("Data flow")}</label>, props.headerTarget, 'flow-' + props.viewId)}
    {runnable && props.active && props.headerTarget && createPortal(<>
      {checking ? <button disabled={!remote?.problem} title={remote?.problem} onClick={remote?.refresh}>{remote?.problem ? uiText("Retry") : uiText("Checking…")}</button>
      : <button className="run-line" disabled={!editor}
        title={showLocation && label
          ? uiText("Run the selection or current statement on {0} ({1}+Enter)", label, mac ? '⌘' : 'Ctrl')
          : uiText("Run the selected lines, or the statement at the cursor, in the {0} session you share with the Agent ({1}+Enter)", languageNames[language!], mac ? '⌘' : 'Ctrl')}
        onMouseDown={event => event.preventDefault()} onClick={() => { if (editor) { runAt.current(editor); editor.focus(); } }}><Icon name="run" size={12} />
        <span>{showLocation && label ? uiText("Run on {0}", label) : uiText("Run")}</span>
      </button>}
      {location && location !== 'local' && <button disabled={!editor} title={uiText("Select all lines for review before running on the server")} onClick={() => {
        if (!editor) return;
        editor.dispatch({ selection: { anchor: 0, head: editor.state.doc.length } });
        editor.focus();
      }}>{uiText("Select script")}</button>}
    </>, props.headerTarget, 'run-' + props.viewId)}
    {language ? <div className="script-flow"><div className={'script-flow-split' + (flowOpen ? ' open' : '')}>
      <div className="script-flow-editor">{body}</div>
      {flowOpen && graph && <aside className="script-flow-side" aria-label={uiText("Data flow of this script")}>
        <ScriptFlowView graph={graph} language={language} selected={chosen} onSelect={setChosen} onGo={goTo} onPath={props.shell?.openPath} shell={props.shell} />
      </aside>}
    </div></div> : body}</>;
}

function Body({ form, params, view, present, reportHidden, Card }: FrameBodyProps) {
  const Reference = useMemo(() => ({ itemId }: { itemId: string }) => <Card itemId={itemId} form="inline" />, [Card]);
  if (!view) return null;
  const binding = view.view.bindings.document as { documentId?: string; version?: number; kind?: string } | undefined;
  if (binding?.kind !== 'live-document' && typeof binding?.version === 'number') return form === 'inline' ? <span>{uiText("Version")} {binding.version}</span> : <p className="rho-generic-summary">{uiText("This view is pinned to version")} {binding.version}{uiText(". Open it to read that version.")}</p>;
  const doc = view.snapshot.documents.find(d => d.id === binding?.documentId);
  return <DocumentCardBody form={form} params={params} projectId={view.projectId} client={view.client} documentId={binding?.documentId} documentVersion={doc?.version} principalId={view.principalId}
    editable={editable(view)} maxUnconfirmedBytes={bufferBytes(view)} onParams={present} reportHidden={reportHidden} Reference={Reference} />;
}

export const entry: UiContribution = { ...editorEntry, entryVersion: '0.1-draft', packageVersion: '0.4.7', propsSchema: { type: 'object', properties: { title: { type: 'string' }, flow: { type: 'boolean' } } }, commands: [], requiredOperations: ['document.read'], View: Editor, forms: documentForms, Body };
