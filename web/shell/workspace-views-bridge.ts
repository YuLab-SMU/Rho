import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { uiText } from '../i18n/messages.js';
import type { BrowserClient, CompositionSummary, WorkspaceSnapshot } from '../../src/browser.js';
import { addBeside, groupOf, placeView, setViewProps, type Region } from '../../src/shell-layout.js';
import type { WindowRole } from '../window-coordinator.js';
import { askCell, askPlot, showNotebook, type Prepared, type SessionScope } from '@rho-workspace/plugin-kernel/ui-light';
import { addNewNotebook, addNotebook, addObject, addProjectNotebook, addSessionView, canExplore, freshNotebook, loadTable, nextNotebookTitle, notebookComponent, notebookNames, notebookOf, scriptPrepared, sessionComponents, type Language, type SessionView } from '../explore.js';
import { StudioToolsContext } from '../studio-tools.js';
import { ShellContext } from '../shell-services.js';
import type { WorkspaceViews } from './workspace-views.js';
import type { ShellServices } from '../../src/ui-contract.js';
import type { useProcess } from '../process-context.js';
import type { useWorkspaceWindows } from './workspace-windows.js';
import type { useLayoutEdits } from './layout-edits.js';

// File browsing never changes execution defaults. Verify the saved server binding
// against the owner, then pin this cell to that revision through queue admission.
async function scriptLocation(client: BrowserClient, projectId: string, place: string | undefined, documentId: string | undefined,
  language: Language, notebook: string | null, selectedAt?: string) {
  if (!place && !documentId) return {};
  if (place === 'local' && !documentId) return { place };
  const [places, doc, read] = await Promise.all([
    client.call('kernel.places', { projectId }),
    documentId ? client.call('document.read', { projectId, documentId }) : undefined,
    client.call('kernel.read', { projectId, limit: 1 }),
  ]);
  const current = places.places.find(p => p.placeId === place);
  const source = doc?.server;
  if (!current || (selectedAt && selectedAt !== current.at) || (documentId && (!source || source.placeId !== place || source.via !== current.via ||
      source.destination !== current.destination || source.folder !== current.folder))) {
    throw new Error(uiText("The server location changed. Reopen the script from Files before running."));
  }
  const active = read.sessions.find(s => s.language === language && (s.notebook ?? null) === notebook && s.state !== 'ended');
  if (active && active.place?.placeId !== place) {
    throw new Error(uiText("This notebook is running on {0}. Open a new notebook to run on {1}. No code ran.", active.place?.label ?? uiText("This machine"), current.label));
  }
  return { place: current.placeId, expectedPlaceAt: current.at };
}

type Tabs = Extract<Region, { kind: 'tabs' }>;

export function useWorkspaceViewBridge(opts: {
  snapshot: WorkspaceSnapshot;
  client: BrowserClient;
  layout: CompositionSummary;
  process: ReturnType<typeof useProcess>;
  windows: ReturnType<typeof useWorkspaceWindows>;
  edits: ReturnType<typeof useLayoutEdits>;
  stage: RefObject<HTMLDivElement | null>;
  focused: string;
  narrow: boolean;
  groups: Tabs[];
  alone: Tabs | null;
  setMaximized: Dispatch<SetStateAction<string | null>>;
  setSelected: Dispatch<SetStateAction<Record<string, string>>>;
  show: (id: string) => void;
  canSplit: boolean;
  windowMode: WindowRole;
  onPersonMoved?: () => void;
  onConversation?: (id: string) => void;
  onExplore?: (path: string, language: Language) => void;
  onObject?: (language: Language, name: string, notebook?: string) => void;
  given?: Prepared | null;
  onPrepare?: (prepared: Prepared | null) => void;
}) {
  const { snapshot, client, layout, process, windows, edits, stage, focused, narrow, groups, alone, setMaximized, setSelected, show, canSplit, windowMode, onPersonMoved, onConversation, onExplore, onObject, given, onPrepare } = opts;
  const { setOwnedViews, setSharedViews, coordinatorRef, activeOwnedViews, leasedElsewhere, root, order, byId } = windows;
  const { setLayoutProblem, allowed, tree, latest, treeNow, remember, newId, refusal, writeLayout } = edits;

  const [sessionTarget, setSessionTarget] = useState<WorkspaceViews['sessionTarget']>(null);
  const [kept, setKept] = useState<Prepared | null>(null);
  const [exploring, setExploring] = useState(false);
  const notebooks = useMemo(() => layout.views.filter(v => v.component === notebookComponent), [layout.views]);
  const [lastNotebook, setLastNotebook] = useState<string | null>(null);
  useEffect(() => { if (notebooks.some(v => v.id === focused)) setLastNotebook(focused); }, [focused]);
  const target = notebooks.find(v => v.id === lastNotebook) ?? notebooks[0];
  const prepared = onPrepare ? given ?? null : kept, setPrepared = onPrepare ?? setKept;
  const exploreOn = canExplore(snapshot) && (process ? !!onExplore : !!tree);

  function selectSession(id: string, notebook: string | null, language?: Language) {
    const view = byId.get(id);
    if (view?.component !== notebookComponent || notebookOf(view) !== notebook) {
      setLayoutProblem(uiText("This view changed. Open the notebook again from Sessions."));
      return false;
    }
    if (!language) return true;
    const request = { viewId: id, notebook, language, taken: () => setSessionTarget(value => value === request ? null : value) };
    setSessionTarget(request);
    setLastNotebook(id);
    return true;
  }

  async function openBeside(viewId: string, beside: { component: string; version: string; props: Record<string, unknown>; bindings: Record<string, unknown> }) {
    const view = byId.get(viewId), now = treeNow();
    if (beside.component === 'rho.scatter' && canSplit && view && now) {
      const id = newId('view');
      const ready = placeView(now, view, newId);
      const next = ready && addBeside(ready, { id, kind: 'view', ...beside } as never, viewId, 'right', newId);
      if (next && await writeLayout(next)) { show(id); return; }
    }
    const parent = now?.nodes.find(n => n.kind === 'group' && n.children?.includes(viewId));
    if (!parent) return;
    setLayoutProblem('');
    const id = newId('view');
    try { await client.call('composition.apply', { projectId: snapshot.project.id, compositionId: latest.current.compositionId, expectedVersion: latest.current.version, changeId: 'layout-beside-' + crypto.randomUUID(), operations: [{ op: 'insert', parentId: parent.id, index: parent.children!.indexOf(viewId) + 1, node: { id, kind: 'view', ...beside } }] } as never, AbortSignal.timeout(30000)).then(result => remember(result as never)); show(id); }
    catch (error) { refusal(error); }
  }

  async function explore(viewId: string, path: string, language: Language, script: { dirty: boolean } | null) {
    if (process) { onExplore?.(path, language); return; }
    if (windowMode === 'companion' && !notebooks.some(n => activeOwnedViews.includes(n.id)) && coordinatorRef.current?.routeActionToPrimary({ type: 'explore', path, language, script })) return;
    setLayoutProblem(''); setExploring(true);
    try {
      let notebook = target?.id, own = notebookOf(target);
      if (!notebook) {
        const view = byId.get(viewId), now = treeNow(), fresh = freshNotebook();
        const ready = view && now && placeView(now, view, newId), next = ready && addBeside(ready, fresh as never, viewId, 'right', newId);
        if (!allowed('composition.apply') || !next) { setLayoutProblem(uiText("Rho couldn't place the Notebook beside this view.")); return; }
        if (!(await writeLayout(next))) return;
        notebook = fresh.id; own = fresh.props.notebook ?? null;
      }
      if (script) setPrepared(scriptPrepared(path, language, script.dirty));
      else await loadTable(client, snapshot.project.id, path, language, own);
      onPersonMoved?.(); show(notebook);
    } catch (error) { refusal(error); }
    finally { setExploring(false); }
  }

  const [opening, setOpening] = useState<string | { id: string; notebook: string | null; language?: Language } | null>(null);
  useLayoutEffect(() => {
    if (!opening) return;
    const id = typeof opening === 'string' ? opening : opening.id;
    if (!byId.has(id)) return;
    setOpening(null);
    if (typeof opening !== 'string') {
      if (!selectSession(id, opening.notebook, opening.language)) return;
      if (opening.language) {
        if (windowMode === 'companion' && !order.includes(id)) setOwnedViews(prev => [...new Set([...prev, id])]);
        if (leasedElsewhere.has(id)) setSharedViews(prev => [...new Set([...prev, id])]);
      }
    }
    show(id);
  }, [opening, byId]);

  function openObject(language: Language, name: string, notebook?: string) {
    if (process) { onObject?.(language, name, notebook); return; }
    if (windowMode === 'companion' && coordinatorRef.current?.routeActionToPrimary({ type: 'open-object', language, name, notebook })) return;
    setLayoutProblem('');
    addObject(client, snapshot.project.id, layout.compositionId, language, name, stage.current?.clientWidth, notebook).then(id => { onPersonMoved?.(); setOpening(id); }, refusal);
  }

  const tools = useContext(StudioToolsContext);
  function openRemote(placeId: string, path: string) {
    if (tools?.openRemote) { tools.openRemote(placeId, path); return; }
    void import('@rho-workspace/plugin-kernel/ui').then(m => m.showOnServer(placeId, path));
    const servers = layout.views.find(v => v.component === sessionComponents.servers)?.id;
    if (servers) { show(servers); return; }
    setLayoutProblem('');
    addSessionView(client, snapshot.project.id, layout.compositionId, 'servers').then(id => { onPersonMoved?.(); setOpening(id); }, refusal);
  }

  const linking = !process && !!tree && allowed('composition.apply');
  function showSessionView(kind: SessionView) {
    const there = layout.views.find(v => v.component === sessionComponents[kind])?.id;
    if (there) { onPersonMoved?.(); show(there); return; }
    setLayoutProblem('');
    addSessionView(client, snapshot.project.id, layout.compositionId, kind).then(id => { onPersonMoved?.(); setOpening(id); }, refusal);
  }

  const names = useMemo(() => notebookNames(snapshot.compositions), [snapshot.compositions]);
  function openNotebook(notebook: string | null, language?: Language) {
    const matches = notebooks.filter(v => notebookOf(v) === notebook);
    const view = matches.find(v => v.id === focused) ?? matches.find(v => order.includes(v.id)) ?? matches[0];
    const reveal = (id: string) => { onPersonMoved?.(); setOpening({ id, notebook, language }); };
    if (view) { reveal(view.id); return; }
    setLayoutProblem('');
    (notebook ? addNewNotebook(client, snapshot.project.id, layout.compositionId, undefined, { notebook, title: names[notebook] }) : addProjectNotebook(client, snapshot.project.id, layout.compositionId))
      .then(reveal, refusal);
  }

  function showCell(cellId: string, notebook: string | null) {
    if (windowMode === 'companion' && !notebooks.some(n => activeOwnedViews.includes(n.id)) && coordinatorRef.current?.routeActionToPrimary({ type: 'show-cell', cellId, notebook })) return;
    askCell(cellId);
    openNotebook(notebook);
  }

  const runs = useRef<Promise<unknown>>(Promise.resolve());
  const runFromScript = useRef<NonNullable<ShellServices['runCode']>>(async () => {});
  runFromScript.current = async ({ viewId, language, code, purpose, place, documentId }) => {
    setLayoutProblem('');
    const notebook = target?.id;
    let own = notebookOf(target);
    if (!notebook) {
      const view = byId.get(viewId), now = treeNow(), ready = view && now && placeView(now, view, newId), fresh = freshNotebook('console', nextNotebookTitle(now?.nodes));
      const next = ready && addBeside(ready, fresh as never, viewId, 'bottom', newId);
      if (!allowed('composition.apply') || !next) { setLayoutProblem(uiText("Rho couldn't place the Notebook beside this view.")); return; }
      if (!await writeLayout(next)) return;
      own = fresh.props.notebook ?? null;
    } else {
      const group = groupOf(root, notebook);
      if (group && group.id !== groupOf(root, viewId)?.id) setSelected(s => ({ ...s, [group.id]: notebook }));
    }
    const projectId = snapshot.project.id;
    const sent = runs.current.then(async () => {
      const selected = tools?.remote.places.find(p => p.placeId === place);
      const location = await scriptLocation(client, projectId, place, documentId, language, own, selected?.at);
      const result = await client.call('kernel.run', { projectId, language, code, purpose, changeId: 'script-' + crypto.randomUUID(), ...(own ? { notebook: own } : {}), ...location });
      showNotebook(own);
      if (notebook && byId.has(notebook)) selectSession(notebook, own, language);
      return result;
    });
    runs.current = sent.catch(() => {});
    await sent.catch(refusal);
  };

  function saveProps(viewId: string, props: Record<string, unknown>) {
    const now = treeNow(), next = now && setViewProps(now, viewId, props);
    if (next && allowed('composition.apply')) void writeLayout(next);
  }

  const shellAbove = useContext(ShellContext), runnable = !process && !!tree && canExplore(snapshot);
  const shellHere = useMemo<ShellServices | undefined>(() => runnable ? { ...shellAbove, runCode: run => runFromScript.current(run) } : shellAbove, [shellAbove, runnable]);

  function useInNotebook(language: Language, expression: string, name: string) {
    setPrepared({ key: crypto.randomUUID(), language, code: expression, note: uiText("From the {0} view. Build on it, then press Run.", name) });
    if (target) { show(target.id); return; }
    if (!process) addNotebook(client, snapshot.project.id, layout.compositionId, null).then(placed => show(placed.id), refusal);
  }

  const principal = process ? snapshot.conversations?.find(c => c.conversationId === process.conversationId)?.principal ?? null : null;
  const starts = process ? process.whole.turns.filter(t => t.conversationId === process.conversationId).map(t => t.start) : [];
  const scope: SessionScope | undefined = process ? { principal, since: starts.length ? Math.min(...starts) : null, at: process.at, cellIds: process.kernelCells } : undefined;
  const views: WorkspaceViews = {
    openValue: openObject, openRemote, toNotebook: (language, code, from) => useInNotebook(language, code, from),
    prepared, taken: () => setPrepared(null), setProps: saveProps, has: component => layout.views.some(v => v.component === component),
    notebookTarget: target?.id ?? null, notebookNames: names,
    runPlace(language) {
      const live = target && tools?.liveSessions?.find(s =>
        s.language === language && (s.notebook ?? null) === notebookOf(target) && s.state !== 'ended');
      if (live) return live.place?.placeId ?? 'local';
      return tools?.remote.loaded ? tools.remote.use[language] : undefined;
    },
    scope, openConversation: id => {
      if (windowMode === 'companion' && coordinatorRef.current?.routeActionToPrimary({ type: 'open-conversation', conversationId: id })) return;
      onConversation?.(id);
    },
    ...(linking ? {
      showPlot: (cellId: string, plot: number) => {
        if (windowMode === 'companion' && !layout.views.some(v => v.component === sessionComponents.plots && activeOwnedViews.includes(v.id)) && coordinatorRef.current?.routeActionToPrimary({ type: 'show-plot', cellId, plot })) return;
        askPlot(cellId, plot); showSessionView('plots');
      },
      showCell, openNotebook, sessionTarget, showSessions: () => showSessionView('sessions'),
    } : {}),
    canMaximizeView: (viewId: string) => !narrow && groups.length > 1 && !!groupOf(root, viewId),
    isViewMaximized: (viewId: string) => { const g = groupOf(root, viewId); return !!g && alone?.id === g.id; },
    toggleMaximizeView: (viewId: string) => {
      if (narrow || groups.length <= 1) return;
      const g = groupOf(root, viewId);
      if (!g) return;
      show(viewId); setMaximized(m => m === g.id ? null : g.id);
    },
  };

  return { views, shellHere, selectSession, openBeside, explore, exploring, exploreOn, openObject, showSessionView, showCell, saveProps, setOpening, notebooks };
}
