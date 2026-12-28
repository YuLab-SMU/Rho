import { getLanguage } from '../i18n/index.js';
import { pluralSuffix, uiText } from '../i18n/messages.js';
import { lazy, Suspense, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DndContext, DragOverlay, PointerSensor, useSensor, useSensors, type DragEndEvent, type DragMoveEvent, type DragStartEvent } from '@dnd-kit/core';
import { AnimatePresence, motion } from 'motion/react';
import type { BrowserClient, CompositionSummary, WorkspaceSnapshot } from '../../src/browser.js';
import { addBeside, closeView, dockView, groupNode, groupOf, moveGroup, moveTab, moveToEdge, moveView, placeView, readingColumns, regions, regionsForViews, resizeSplit, selectionScope, setViewProps, splitView, tabGroups, viewOrder, type LayoutNode, type LayoutTree, type Region, type Side } from '../../src/shell-layout.js';
import { getWindowId, openCompanionWindow, readLastCompanionViews, screenToClient, WindowCoordinator, type CrossWindowDragItem, type RoutedAction, type WindowRole } from '../window-coordinator.js';
import { isFileViewId, type FilePlacement } from '../canvas.js';
import type { Command, CommandGroup } from '../commands.js';
import { Icon } from '../icons.js';
import { useImeGuard } from '../platform.js';
import { ProviderMark } from '../brand-marks.js';
import type { ViewAgentPresence } from '../../src/studio-agents.js';
import { registry } from '../registry.js';
import { useWindowLayout } from './window-layout.js';
import { StudioFlow } from '../studio-flow.js';
import { useStudioMotion } from './studio-motion.js';
import { useLive } from './live.js';
import { OwnerView, availableEntry, title, viewIcon } from './owner.js';
import { AgentColumn, Digest, Evidence, Interruption, waiting } from './layer.js';
import { openRun, runFirstLine, RunView, SourceLine } from './facts.js';
import { ActionForm } from './action-form.js';
import { CommandPane } from '../console.js';
import { ConsoleView, FilesView, KindView, StudioToolsContext } from '../studio-tools.js';
import { FigureTablePane } from '../figure-table.js';
import type { SourceRow } from '../sources.js';
import { askCell, askPlot, type Prepared, type SessionScope } from '@rho-workspace/plugin-kernel/ui-light';
import { addNewNotebook, addNewTerminal, addNotebook, addObject, addProjectNotebook, addSessionView, canExplore, type SessionView, explorableTable, freshNotebook, languageNames, loadTable, nextNotebookTitle, notebookComponent, notebookNames, notebookOf, projectPath, scriptLanguage, scriptPrepared, sessionComponents, type Language } from '../explore.js';
import { ExploreIn } from '../explore-in.js';
import { useProcess } from '../process-context.js';
import { ProcessFrame } from './process-views.js';
import { RuntimeExtensionView } from '../extensions.js';
import { runtimeExtensionComponent } from '../../src/extension-view.js';
import { ShellContext } from '../shell-services.js';
import { WorkspaceViewsContext, type WorkspaceViews } from './workspace-views.js';
import type { ShellServices } from '../../src/ui-contract.js';
import { boundResource } from '../executions.js';
import { AddButton, Slot, Split, TabGroup, place, unplace, useTabOverflow, type Dragged, type DropTarget, type GhostTabItem, type TabDrag, type TabRender, type TabTools } from './regions.js';
import { useStudioCollab } from '../studio-collab.js';
import { FloatingMenu, MenuItems, under, type MenuItem, type MenuPoint } from './menu.js';
import { hudVariants, RollingNumber, springs } from '../ui/index.js';
import './shell.css';

const AgentActivityHub = lazy(() => import('../agent-activity-hub.js').then(m => ({ default: m.AgentActivityHub })));

type Tabs = Extract<Region, { kind: 'tabs' }>;
// A file's name shortens in its stem and keeps its extension, so a script, its figure and its
// table that share a name still read apart in narrow tabs.
function TabName({ name }: { name: string }) {
  const dot = name.lastIndexOf('.'), ext = dot > 0 && name.length - dot <= 6 && !/\s/.test(name.slice(dot)) ? name.slice(dot) : '';
  return <span className="shell-tab-name" title={name}><span className="shell-tab-stem">{ext ? name.slice(0, dot) : name}</span>{ext && <span className="shell-tab-ext">{ext}</span>}</span>;
}
export const workspaceLimits = { minSplitPx: 640, readingColumnPx: 280 };
// The workspace shell: the owner's composition tree drawn as
// splits and tab groups, owner views mounted within the rendering budget, and a slot for
// what Rho adds above the work. It decides nothing about attention; useLive does.
export function Workspace({ composition: recorded, snapshot, client, onAbout, contextTarget, principalId, onShowContext, feedbackContextActive, openView, onCommands, agentTarget, onShowAgent, presence, presences, onPersonMoved, onConversation, onExplore, onObject, empty, prepared: given, onPrepare, following = false, arrange = true, addView, windowMode = 'primary', windowId: givenWindowId = null, initialWindowViews = null, onDockAllComplete, onWindowCoordinator, onRoutedAction, onWindowLayoutChanged }: { addView?: (into: string) => ReactNode; onConversation?: (id: string) => void; onExplore?: (path: string, language: Language) => void; onObject?: (language: Language, name: string, notebook?: string) => void; empty?: ReactNode; prepared?: Prepared | null; onPrepare?: (prepared: Prepared | null) => void; following?: boolean; arrange?: boolean; presence?: { viewId: string; label: string; verb: string; live: boolean; markName?: string; agentName?: string; warn?: boolean } | null; presences?: readonly ViewAgentPresence[]; onPersonMoved?: () => void; onCommands?: (group: CommandGroup | null) => void; composition: CompositionSummary; snapshot: WorkspaceSnapshot; client: BrowserClient; onAbout: (pluginId: string) => void; contextTarget: HTMLElement | null; principalId?: string; onShowContext: () => void; feedbackContextActive: boolean; mapChipTarget?: HTMLElement | null; openView?: string | (FilePlacement & { sessionNotebook?: string | null; sessionLanguage?: Language }); agentTarget?: HTMLElement | null; onShowAgent?: () => void; windowMode?: WindowRole; windowId?: string | null; initialWindowViews?: readonly string[] | null; onDockAllComplete?: () => void; onWindowCoordinator?: (coordinator: WindowCoordinator | null) => void; onRoutedAction?: (action: RoutedAction) => void; onWindowLayoutChanged?: (key: string) => void }) {
  // A conversation's Studio: its files' views show their versions, and a replay arranges nothing.
  const process = useProcess();
  const live = useLive(snapshot, recorded, client, principalId, !!process);
  // Studio has already merged the saved split with the conversation's files.
  // Its controls and panes must use that same revision before effects run.
  const layout = process ? recorded : live.layout;
  const effectiveWindowId = useMemo(() => getWindowId(givenWindowId), [givenWindowId]);
  // Views owned by this companion window (empty/unused in primary mode).
  const [ownedViews, setOwnedViews] = useState<string[]>(() => initialWindowViews ? [...new Set(initialWindowViews.filter(Boolean))] : []);
  const ownedViewsRef = useRef(ownedViews);
  ownedViewsRef.current = ownedViews;
  // A second window may show the very same layout node without moving it or copying its buffer.
  const [sharedViews, setSharedViews] = useState<string[]>([]);
  const stopSharing = (ids: readonly string[]) => setSharedViews(prev => prev.some(id => ids.includes(id)) ? prev.filter(id => !ids.includes(id)) : prev);
  function movedOut(ids: readonly string[]) {
    // A hold left behind here would resurrect the tab after the recipient closes it.
    ids.forEach(live.release);
    stopSharing(ids);
  }
  const knownViewIdsRef = useRef<Set<string>>(new Set(layout.views.map(v => v.id)));
  const [peersVersion, setPeersVersion] = useState(0);
  const [popupFallback, setPopupFallback] = useState<{ url: string; count: number } | null>(null);
  const [remoteDrag, setRemoteDrag] = useState<{ fromWindowId: string; item: CrossWindowDragItem; target: DropTarget | null } | null>(null);
  const coordinatorRef = useRef<WindowCoordinator | null>(null);
  const lastCompanionKeyRef = useRef('');
  useEffect(() => {
    const key = snapshot.project.id + ':' + layout.compositionId + ':' + (initialWindowViews?.join(',') ?? '');
    if (windowMode === 'companion' && initialWindowViews?.length && lastCompanionKeyRef.current !== key) {
      lastCompanionKeyRef.current = key;
      setOwnedViews([...new Set(initialWindowViews.filter(Boolean))]);
    }
  }, [windowMode, snapshot.project.id, layout.compositionId, initialWindowViews]);
  // In a companion window, if a new view is added via the companion's "+" button while visible,
  // automatically claim it in ownedViews so it appears right in this companion window.
  useEffect(() => {
    const currentIds = new Set(layout.views.map(v => v.id));
    if (windowMode === 'companion' && document.visibilityState === 'visible') {
      // File placements have an explicit destination. A snapshot can also contain files opened
      // by another window while this one happens to have keyboard focus.
      const added = layout.views.filter(v => !knownViewIdsRef.current.has(v.id) && v.component !== 'rho.files' && !isFileViewId(v.id)).map(v => v.id);
      if (added.length && document.hasFocus()) {
        setOwnedViews(prev => [...new Set([...prev, ...added])]);
      }
    }
    knownViewIdsRef.current = currentIds;
  }, [layout.views, windowMode]);
  // Keep only views that still exist in layout when pruning companion lease, preserving initial
  // IDs briefly while the layout is hydrating.
  const activeOwnedViews = useMemo(() => {
    if (windowMode !== 'companion') return [];
    if (!layout.views.length) return ownedViews;
    const present = new Set(layout.views.map(v => v.id));
    return ownedViews.filter(id => present.has(id));
  }, [windowMode, ownedViews, layout.views]);
  const companionPeers = useMemo(() => {
    void peersVersion;
    return coordinatorRef.current?.getCompanionPeers() ?? [];
  }, [peersVersion]);
  const companionViewCount = new Set(companionPeers.flatMap(peer => peer.viewIds)).size;
  const leasedElsewhere = useMemo(() => {
    void peersVersion;
    if (windowMode !== 'primary' || process) return new Set<string>();
    return coordinatorRef.current?.getLeasedViewsElsewhere() ?? new Set<string>();
  }, [peersVersion, windowMode, process]);
  useEffect(() => {
    // A docked or closed peer ends the extra projection. A future pop-out is exclusive again.
    if (windowMode === 'primary' && sharedViews.some(id => !leasedElsewhere.has(id))) {
      setSharedViews(prev => prev.filter(id => leasedElsewhere.has(id)));
    }
  }, [sharedViews, leasedElsewhere, windowMode]);
  // A question sent from another browser session has no context in this one. Preparing it under
  // the question's own changeId (as the table's send does) keeps one context per question version.
  async function prepareQuestion(annotationId: string) {
    const version = (snapshot.annotations as Array<{ annotationId: string; version: number }>).find(a => a.annotationId === annotationId)?.version ?? 1;
    return ((await client.call('context.create', { projectId: snapshot.project.id, changeId: version === 1 ? annotationId : annotationId + '@' + version, expectedVersion: 0, annotations: [{ annotationId, version }] } as never, AbortSignal.timeout(30000))) as { contextId: string }).contextId;
  }
  const root = useMemo(() => {
    if (process) return regions(layout);
    if (windowMode === 'companion') {
      const allowedIds = new Set(activeOwnedViews);
      return regionsForViews(layout, id => allowedIds.has(id));
    }
    if (leasedElsewhere.size > 0) {
      return regionsForViews(layout, id => !leasedElsewhere.has(id) || sharedViews.includes(id));
    }
    return regions(layout);
  }, [layout, process, windowMode, activeOwnedViews, leasedElsewhere, sharedViews]);
  const order = useMemo(() => viewOrder(root), [root]);
  const byId = useMemo(() => new Map(layout.views.map(v => [v.id, v])), [layout]);
  const [narrowWindow, setNarrowWindow] = useState(() => matchMedia('(max-width: 767px)').matches);
  useEffect(() => { const q = matchMedia('(max-width: 767px)'), change = () => setNarrowWindow(q.matches); q.addEventListener('change', change); return () => q.removeEventListener('change', change); }, []);
  // Views side by side need room: on a stage narrower than this, as when the notes and the Agent
  // panel are open beside it, they show one at a time, as on a phone. The saved layout is kept.
  const stage = useRef<HTMLDivElement>(null), [stageWidth, setStageWidth] = useState(0);
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    let raf = 0, publishedWidth = 0;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.floor(entry.contentRect.width);
      cancelAnimationFrame(raf);
      // Height-only notifications must not enqueue an update for the same width.
      if (!next || next === publishedWidth) return;
      raf = requestAnimationFrame(() => {
        publishedWidth = next;
        setStageWidth(next);
      });
    });
    observer.observe(element);
    return () => { cancelAnimationFrame(raf); observer.disconnect(); };
  }, []);
  // Which view each tab group shows, and which view has the person's (or the Agent's) focus.
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [focus, setFocus] = useState(order[0] ?? '');
  const shown = (group: Tabs) => group.views.includes(focus) ? focus : group.views.includes(selected[group.id]) ? selected[group.id] : group.views[0];
  const bring = (id: string) => { const group = groupOf(root, id); if (group) setSelected(s => ({ ...s, [group.id]: id })); setFocus(id); };
  const show = (id: string) => { live.hold(id); bring(id); };
  // The pane controls are portals. Track their DOM owner even when React
  // delivers their events through a different branch from the pane body.
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const track = (event: Event) => {
      const owner = (event.target as Element).closest<HTMLElement>('[data-owner-header],[data-owner-view]')?.dataset;
      const id = owner?.ownerHeader ?? owner?.ownerView;
      if (id && id !== focused && byId.has(id)) bring(id);
      if (event.type === 'pointerdown') {
        live.hold(id ?? focused);
        if (id && byId.has(id)) process?.holdView?.(id);
      }
    };
    element.addEventListener('pointerdown', track, true);
    element.addEventListener('focusin', track, true);
    return () => {
      element.removeEventListener('pointerdown', track, true);
      element.removeEventListener('focusin', track, true);
    };
  });
  // An exact version opens where it already shows, or beside the person's views.
  const openRef = (ref: { id: string; version: string }) => {
    const existing = layout.views.find(v => Object.values(v.bindings ?? {}).some(b => 'id' in b && b.id === ref.id && b.version === ref.version));
    if (existing) show(existing.id); else live.openResource(ref);
  };
  // What Rho adds above the work: one interruption at a time, hidden until it changes.
  const [evidence, setEvidence] = useState(false), [hidden, setHidden] = useState<string[]>([]);
  const items = waiting(live), unhidden = items.filter(i => !hidden.includes(i.key + ':' + i.text));
  // Check whether the person has active focus, unsaved edits, or an active text selection inside
  // the currently focused view so background Agent updates never yank focus away from their work.
  const viewHasDirtyDocument = (viewId: string | undefined) => {
    if (!viewId) return false;
    const view = byId.get(viewId);
    if (!view?.bindings) return false;
    for (const binding of Object.values(view.bindings)) {
      const docId = binding && typeof binding === 'object' && 'documentId' in binding ? String((binding as { documentId?: unknown }).documentId ?? '') : '';
      if (docId && snapshot.documents.some(d => d.id === docId && d.dirty)) return true;
    }
    return false;
  };
  const stageHasActiveSelection = () => {
    const sel = typeof window !== 'undefined' ? window.getSelection() : null;
    return !!(sel && sel.toString().trim() && stage.current && sel.anchorNode && stage.current.contains(sel.anchorNode));
  };

  // In a conversation's Studio the step at the moment shown decides, through openView.
  useEffect(() => {
    if (process || !live.active || !byId.has(live.active)) return;
    // Keyboard focus, unsaved buffer edits, or an active reading selection inside a view are the
    // person's place: an owner-driven move that would hide them holds the view instead.
    const here = document.activeElement?.closest<HTMLElement>('[data-owner-view]')?.dataset.ownerView;
    const protectedView = (here && byId.has(here) ? here : undefined) ?? ((viewHasDirtyDocument(focus) || stageHasActiveSelection()) && byId.has(focus) ? focus : undefined);
    if (live.movedBy === 'owners' && protectedView && protectedView !== live.active && (narrow || groupOf(root, protectedView)?.id === groupOf(root, live.active)?.id)) { live.hold(protectedView); return; }
    bring(live.active);
  }, [live.active, root]);
  const [sessionTarget, setSessionTarget] = useState<WorkspaceViews['sessionTarget']>(null);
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
  const brought = useRef<string | FilePlacement>('');
  // Following the Agent only changes what is shown; a view the person opens is also held, so a
  // newer layout keeps it. A view merely followed past is not kept beside its replacement.
  useLayoutEffect(() => {
    if (!openView) { brought.current = ''; return; }
    if (brought.current === openView) return;
    const id = typeof openView === 'string' ? openView : openView.viewId;
    if (!byId.has(id)) return;
    if (typeof openView !== 'string') {
      if (openView.compositionId !== layout.compositionId || !peersVersion) return;
      if (openView.sessionNotebook !== undefined && !selectSession(id, openView.sessionNotebook, openView.sessionLanguage)) {
        brought.current = openView;
        return;
      }
      // Each click is a distinct request, including a repeat after switching tabs. Only the
      // window that actually placed a new file should acquire an exclusive companion lease.
      if (!order.includes(id)) {
        if (windowMode === 'companion') setOwnedViews(prev => [...new Set([...prev, id])]);
        if (openView.existing) setSharedViews(prev => [...new Set([...prev, id])]);
      }
    }
    if (process && following && process.at === null) {
      const here = document.activeElement?.closest<HTMLElement>('[data-owner-view]')?.dataset.ownerView;
      const protectedView = (here && byId.has(here) ? here : undefined) ?? ((viewHasDirtyDocument(focus) || stageHasActiveSelection()) && byId.has(focus) ? focus : undefined);
      if (protectedView && protectedView !== id) { onPersonMoved?.(); return; }
    }
    brought.current = openView;
    if (following) bring(id); else show(id);
  }, [openView, byId, order, windowMode, peersVersion, layout.compositionId]);
  const focused = order.includes(focus) ? focus : order[0] ?? '';
  const groups = root ? tabGroups(root) : [];
  const columns = root ? readingColumns(root) : 1;
  const crowded = stageWidth > 0 && columns > 2 && stageWidth < columns * workspaceLimits.readingColumnPx;
  const canSplit = !narrowWindow && stageWidth >= workspaceLimits.minSplitPx;
  const [splitChoice, setSplitChoice] = useState('');
  const arrangement = layout.compositionId + '/' + columns;
  const narrow = narrowWindow || (stageWidth > 0 && !canSplit && groups.length > 1) || (crowded && splitChoice !== arrangement);
  // One group shown alone over the stage, in this tab only, until the person restores the others
  // or a view outside it is brought forward. The saved layout is unchanged.
  const [maximized, setMaximized] = useState<string | null>(null);
  const alone = !narrow && groups.length > 1 ? groups.find(g => g.id === maximized) ?? null : null;
  useEffect(() => { if (alone && focused && !alone.views.includes(focused)) setMaximized(null); }, [focused]);
  const selectWindow = (id: string) => {
    if (id !== focused) onPersonMoved?.();
    process?.holdView?.(id);
    show(id);
  };
  const { flow, tabGroup, toolbar } = useWindowLayout(layout, snapshot, order, focused, selectWindow, process, windowMode === 'primary');
  const visible = flow ? flow.rows.filter(r => r.near && !r.folded && byId.has(r.id)).map(r => r.id)
    : narrow ? (focused ? [focused] : []) : alone ? [shown(alone)] : groups.map(shown);
  // Divider positions the person set in this tab, until the owner's layout changes.
  const [weights, setWeights] = useState<{ version: number; values: Record<string, number[]> }>({ version: layout.version, values: {} });
  const own = weights.version === layout.version ? weights.values : {};
  // Layout commands given without dragging: one conditional
  // replacement of the owner's tree, or the owner's own undo. The person's change is adopted
  // at once; a refusal (a protected view, a newer layout) is said, and nothing is retried.
  const [layoutProblem, setLayoutProblem] = useState('');
  const allowed = (method: string) => (arrange || !method.startsWith('composition.')) && snapshot.catalog.operations.some(o => o.method === method && o.state === 'available' && o.authorized);
  const tree: LayoutTree | null = recorded.rootId && recorded.nodes?.length ? { rootId: recorded.rootId, nodes: recorded.nodes as unknown as LayoutNode[] } : null;
  // A command runs against the newest layout this tab knows: the last read, or the owner's
  // reply to this tab's own last change when that is newer than the read.
  const replied = useRef<{ compositionId: string; version: number; rootId?: string; nodes?: unknown[] } | null>(null);
  const latest = useRef(recorded);
  latest.current = replied.current && replied.current.compositionId === recorded.compositionId && replied.current.version > recorded.version ? { ...recorded, ...replied.current } as typeof recorded : recorded;
  const treeNow = (): LayoutTree | null => latest.current.rootId && latest.current.nodes?.length ? { rootId: latest.current.rootId, nodes: latest.current.nodes as unknown as LayoutNode[] } : null;
  const remember = (result: { compositionId: string; version: number; rootId?: string; nodes?: unknown[] }) => { replied.current = { compositionId: result.compositionId, version: result.version, rootId: result.rootId, nodes: result.nodes }; latest.current = { ...latest.current, ...replied.current } as typeof recorded; };
  const newId = (kind: string) => `${kind}-${crypto.randomUUID().slice(0, 8)}`;
  const refusal = (error: unknown) => setLayoutProblem(error instanceof Error ? error.message : uiText("Rho couldn't apply that layout change."));
  async function writeLayout(next: LayoutTree | null) {
    if (!next) return false;
    setLayoutProblem('');
    try { remember(await client.call('composition.apply', { projectId: snapshot.project.id, compositionId: latest.current.compositionId, expectedVersion: latest.current.version, changeId: 'layout-' + crypto.randomUUID(), operations: [{ op: 'replace', rootId: next.rootId, nodes: next.nodes }] } as never, AbortSignal.timeout(30000)) as never); return true; }
    catch (error) { refusal(error); return false; }
  }
  async function undoLayout() {
    setLayoutProblem('');
    try { remember(await client.call('composition.undo', { projectId: snapshot.project.id, compositionId: latest.current.compositionId, expectedVersion: latest.current.version, changeId: 'layout-undo-' + crypto.randomUUID() }, AbortSignal.timeout(30000)) as never); return true; }
    catch (error) { refusal(error); return false; }
  }
  // The recovery for a view this build cannot draw: the same binding in a view it can, as a
  // new tab beside it (or split side-by-side for linked scatter plots on wide stages).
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
  // Exploring a file in the Notebook: the page's Notebook comes forward, or one opens in a pane
  // beside the file, in the same one conditional layout write as any arrangement. A table then
  // loads into a new value at once; a script waits in the Notebook's line for the person to run.
  // A conversation's Studio is the record of the Agent's work: what is explored from it opens on
  // the person's workspace instead, through onExplore, the way it does from the Overview.
  // Code waiting for the Notebook's line is the application's when it keeps it across pages.
  const [kept, setKept] = useState<Prepared | null>(null), [exploring, setExploring] = useState(false);
  // A page can hold several notebooks. What another view sends (a script's line, a table to load,
  // an expression to build on) goes to the one the person last had the keyboard in, else the first.
  // A width-only render must not publish the same window layout again.
  const notebooks = useMemo(() => layout.views.filter(v => v.component === notebookComponent), [layout.views]);
  const [lastNotebook, setLastNotebook] = useState<string | null>(null);
  useEffect(() => { if (notebooks.some(v => v.id === focused)) setLastNotebook(focused); }, [focused]);
  const target = notebooks.find(v => v.id === lastNotebook) ?? notebooks[0];
  const prepared = onPrepare ? given ?? null : kept, setPrepared = onPrepare ?? setKept;
  const exploreOn = canExplore(snapshot) && (process ? !!onExplore : !!tree);
  async function explore(viewId: string, path: string, language: Language, script: { dirty: boolean } | null) {
    if (process) { onExplore?.(path, language); return; }
    if (windowMode === 'companion' && !notebooks.some(n => activeOwnedViews.includes(n.id)) && coordinatorRef.current?.routeActionToPrimary({ type: 'explore', path, language, script })) {
      return;
    }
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
  // A value of a live session opens as a view of its own on the person's page, beside the
  // Notebook; from a conversation's Studio it opens on the person's workspace, through onObject.
  // A new view is shown once the page's layout has it.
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
  // Route session paths to the same Files pane as the server and sidebar shortcuts.
  const tools = useContext(StudioToolsContext);
  function openRemote(placeId: string, path: string) {
    if (tools?.openRemote) { tools.openRemote(placeId, path); return; }
    void import('@rho-workspace/plugin-kernel/ui').then(m => m.showOnServer(placeId, path));
    const servers = layout.views.find(v => v.component === sessionComponents.servers)?.id;
    if (servers) { show(servers); return; }
    setLayoutProblem('');
    addSessionView(client, snapshot.project.id, layout.compositionId, 'servers').then(id => { onPersonMoved?.(); setOpening(id); }, refusal);
  }
  // The sessions' views bring each other forward on the person's page: a view of the sessions is
  // shown where it is, or put on the page first. A cell goes to the notebook it ran in, which is put
  // on the page when it is not there.
  const linking = !process && !!tree && allowed('composition.apply');
  function showSessionView(kind: SessionView) {
    const there = layout.views.find(v => v.component === sessionComponents[kind])?.id;
    if (there) { onPersonMoved?.(); show(there); return; }
    setLayoutProblem('');
    addSessionView(client, snapshot.project.id, layout.compositionId, kind).then(id => { onPersonMoved?.(); setOpening(id); }, refusal);
  }
  function showCell(cellId: string, notebook: string | null) {
    if (windowMode === 'companion' && !notebooks.some(n => activeOwnedViews.includes(n.id)) && coordinatorRef.current?.routeActionToPrimary({ type: 'show-cell', cellId, notebook })) return;
    askCell(cellId);
    openNotebook(notebook);
  }
  // The destination can be an existing tab or a view that has yet to mount.
  // Pass the language to that view only, independently of any prepared code.
  function openNotebook(notebook: string | null, language?: Language) {
    const matches = notebooks.filter(v => notebookOf(v) === notebook);
    const view = matches.find(v => v.id === focused) ?? matches.find(v => order.includes(v.id)) ?? matches[0];
    function reveal(id: string) {
      onPersonMoved?.();
      setOpening({ id, notebook, language });
    }
    if (view) { reveal(view.id); return; }
    setLayoutProblem('');
    (notebook ? addNewNotebook(client, snapshot.project.id, layout.compositionId, undefined, { notebook, title: names[notebook] }) : addProjectNotebook(client, snapshot.project.id, layout.compositionId))
      .then(reveal, refusal);
  }
  // A script's line run from its editor: the person's cell in the shared session, in the order the
  // lines were run. A page without the Notebook gets one under the script, as a console sits under
  // an editor; one in another pane comes forward in it, and the script keeps the keyboard.
  const runs = useRef<Promise<unknown>>(Promise.resolve());
  const runFromScript = useRef<NonNullable<ShellServices['runCode']>>(async () => {});
  runFromScript.current = async ({ viewId, language, code, purpose }) => {
    setLayoutProblem('');
    const notebook = target?.id;
    let own = notebookOf(target);
    if (!notebook) {
      const view = byId.get(viewId), now = treeNow(), ready = view && now && placeView(now, view, newId), fresh = freshNotebook('console', nextNotebookTitle(now?.nodes));
      const next = ready && addBeside(ready, fresh as never, viewId, 'bottom', newId);
      if (allowed('composition.apply') && next && await writeLayout(next)) own = fresh.props.notebook ?? null;
    } else {
      const group = groupOf(root, notebook);
      if (group && group.id !== groupOf(root, viewId)?.id) setSelected(s => ({ ...s, [group.id]: notebook }));
    }
    const sent = runs.current.then(() => client.call('kernel.run', { projectId: snapshot.project.id, language, code, purpose, changeId: 'script-' + crypto.randomUUID(), ...(own ? { notebook: own } : {}) }));
    runs.current = sent.catch(() => {});
    await sent.catch(refusal);
  };
  // A view's own choice, such as the Notebook's form, saved with the page.
  function saveProps(viewId: string, props: Record<string, unknown>) {
    const now = treeNow(), next = now && setViewProps(now, viewId, props);
    if (next && allowed('composition.apply')) void writeLayout(next);
  }
  const shellAbove = useContext(ShellContext), runnable = !process && !!tree && canExplore(snapshot);
  const shellHere = useMemo<ShellServices | undefined>(() => runnable ? { ...shellAbove, runCode: run => runFromScript.current(run) } : shellAbove, [shellAbove, runnable]);
  // What reaches a value waits in the Notebook's line, for the person to build on and run.
  function useInNotebook(language: Language, expression: string, name: string) {
    setPrepared({ key: crypto.randomUUID(), language, code: expression, note: uiText("From the {0} view. Build on it, then press Run.", name) });
    if (target) { show(target.id); return; }
    if (!process) addNotebook(client, snapshot.project.id, layout.compositionId, null).then(placed => show(placed.id), refusal);
  }
  // In a conversation's Studio the live sessions show that conversation's share: the cells its
  // Agent and the person ran since it began, up to the moment shown.
  const principal = process ? snapshot.conversations?.find(c => c.conversationId === process.conversationId)?.principal ?? null : null;
  const starts = process ? process.whole.turns.filter(t => t.conversationId === process.conversationId).map(t => t.start) : [];
  const scope: SessionScope | undefined = process ? { principal, since: starts.length ? Math.min(...starts) : null, at: process.at, cellIds: process.kernelCells } : undefined;
  const names = useMemo(() => notebookNames(snapshot.compositions), [snapshot.compositions]);
  const views: WorkspaceViews = {
    openValue: openObject, openRemote, toNotebook: (language, code, from) => useInNotebook(language, code, from),
    prepared, taken: () => setPrepared(null), setProps: saveProps, has: component => layout.views.some(v => v.component === component),
    notebookTarget: target?.id ?? null, notebookNames: names,
    scope, openConversation: id => {
      if (windowMode === 'companion' && coordinatorRef.current?.routeActionToPrimary({ type: 'open-conversation', conversationId: id })) return;
      onConversation?.(id);
    },
    ...(linking ? {
      showPlot: (cellId: string, plot: number) => {
        if (windowMode === 'companion' && !layout.views.some(v => v.component === sessionComponents.plots && activeOwnedViews.includes(v.id)) && coordinatorRef.current?.routeActionToPrimary({ type: 'show-plot', cellId, plot })) return;
        askPlot(cellId, plot); showSessionView('plots');
      },
      showCell, openNotebook, sessionTarget,
      showSessions: () => showSessionView('sessions'),
    } : {}),
    canMaximizeView: (viewId: string) => !narrow && groups.length > 1 && !!groupOf(root, viewId),
    isViewMaximized: (viewId: string) => {
      const g = groupOf(root, viewId);
      return !!g && alone?.id === g.id;
    },
    toggleMaximizeView: (viewId: string) => {
      if (narrow || groups.length <= 1) return;
      const g = groupOf(root, viewId);
      if (!g) return;
      show(viewId);
      setMaximized(m => m === g.id ? null : g.id);
    },
  };
  // A divider is written back once the person stops moving it.
  const resizing = useRef<ReturnType<typeof setTimeout>>(undefined);
  function resized(splitId: string, values: number[]) {
    setWeights(w => ({ version: layout.version, values: { ...(w.version === layout.version ? w.values : {}), [splitId]: values } }));
    clearTimeout(resizing.current);
    if (tree && allowed('composition.apply')) resizing.current = setTimeout(() => { const now = treeNow(); void writeLayout(now && resizeSplit(now, splitId, values)); }, 600);
  }
  useEffect(() => () => clearTimeout(resizing.current), []);
  // A tab or a whole group dragged to another place via dnd-kit pointer sensor:
  // lifts a crisp floating ghost, leaves a dashed slot at the origin, lets sibling tabs
  // smoothly make room, and writes the same one conditional layout update on drop.
  // Dragging across windows broadcasts screen coordinates over BroadcastChannel so an open
  // companion/primary window highlights drop targets, and dropping past the viewport edge
  // pops the dragged view(s) out into a new companion window.
  const [dragging, setDragging] = useState<{ item: Dragged; target: DropTarget | null; tearOff: boolean; remoteWindowId: string | null } | null>(null);
  const pointerStart = useRef<{ x: number; y: number } | null>(null);
  const lastPointer = useRef<{ clientX: number; clientY: number; screenX: number; screenY: number } | null>(null);
  const remoteHoverWindowRef = useRef<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const hitTestDropTarget = useCallback((item: Dragged, clientX: number, clientY: number): DropTarget | null => {
    const stageEl = stage.current;
    if (!stageEl || narrow) return null;
    const stageRect = stageEl.getBoundingClientRect();
    if (clientX < stageRect.left || clientX > stageRect.right || clientY < stageRect.top || clientY > stageRect.bottom) {
      return null;
    }
    if (clientX - stageRect.left < 18) return { edge: 'left' };
    if (stageRect.right - clientX < 18) return { edge: 'right' };
    if (clientY - stageRect.top < 18) return { edge: 'top' };
    if (stageRect.bottom - clientY < 18) return { edge: 'bottom' };
    const strips = [...stageEl.querySelectorAll<HTMLElement>('[data-tabstrip-group]')];
    for (const strip of strips) {
      const groupId = strip.dataset.tabstripGroup;
      if (!groupId || (item.kind === 'group' && item.id === groupId)) continue;
      const box = strip.getBoundingClientRect();
      if (clientX >= box.left && clientX <= box.right && clientY >= box.top - 6 && clientY <= box.bottom + 6) {
        const tabs = [...strip.querySelectorAll<HTMLElement>('.shell-tab[data-view-id]')];
        const beforeEl = tabs.find(tab => {
          const r = tab.getBoundingClientRect();
          return clientX < r.left + r.width / 2;
        });
        return { group: groupId, zone: 'tab', before: beforeEl?.dataset.viewId ?? null };
      }
    }
    const bodies = [...stageEl.querySelectorAll<HTMLElement>('[data-body-group]')];
    for (const bodyEl of bodies) {
      const groupId = bodyEl.dataset.bodyGroup;
      if (!groupId || (item.kind === 'group' && item.id === groupId)) continue;
      const box = bodyEl.getBoundingClientRect();
      if (clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom) {
        const rx = (clientX - box.left) / Math.max(1, box.width);
        const ry = (clientY - box.top) / Math.max(1, box.height);
        const [side, dist] = ([['left', rx], ['right', 1 - rx], ['top', ry], ['bottom', 1 - ry]] as Array<[Side, number]>).sort((a, b) => a[1] - b[1])[0];
        return { group: groupId, zone: dist < 0.25 ? side : 'center' };
      }
    }
    return null;
  }, [narrow]);

  const draggedViewIdsOf = useCallback((item: Dragged): string[] => {
    if (item.kind === 'view') return [item.id];
    const region = groups.find(g => g.id === item.id);
    return region ? [...region.views] : [];
  }, [groups]);

  function popOutViews(ids: string[], screenPos?: { screenX: number; screenY: number } | null) {
    const clean = [...new Set(ids.filter(id => byId.has(id)))];
    if (!clean.length || process) return;
    const res = openCompanionWindow({
      projectId: snapshot.project.id,
      compositionId: layout.compositionId,
      viewIds: clean,
      screenPos: screenPos ?? null,
    });
    if (!res.opened) {
      setPopupFallback({ url: res.url, count: clean.length });
      return;
    }
    setPopupFallback(null);
    movedOut(clean);
    setPeersVersion(v => v + 1);
  }

  function moveToCompanion(ids: string[], targetWindowId: string) {
    const clean = [...new Set(ids.filter(id => byId.has(id)))];
    if (!clean.length || !coordinatorRef.current) return;
    coordinatorRef.current.adoptInCompanion(targetWindowId, clean, clean[0]);
    movedOut(clean);
    if (windowMode === 'companion') {
      const remaining = ownedViewsRef.current.filter(v => !clean.includes(v));
      setOwnedViews(remaining);
      if (!remaining.length) onDockAllComplete?.();
    }
  }

  function dockBackViews(ids: string[]) {
    const clean = [...new Set(ids.filter(Boolean))];
    if (!clean.length || windowMode !== 'companion') return;
    movedOut(clean);
    const remaining = ownedViewsRef.current.filter(v => !clean.includes(v));
    setOwnedViews(remaining);
    coordinatorRef.current?.updateSelf({ viewIds: remaining });
    coordinatorRef.current?.dockBackToPrimary(clean, clean[0]);
    if (!remaining.length) onDockAllComplete?.();
  }

  function dockAllBack() {
    if (windowMode === 'companion') {
      const all = [...ownedViewsRef.current];
      setOwnedViews([]);
      coordinatorRef.current?.releaseNow();
      if (all.length) coordinatorRef.current?.dockBackToPrimary(all, focused || all[0]);
      onDockAllComplete?.();
      return;
    }
    coordinatorRef.current?.requestDockAll();
  }

  // Keep latest handlers in refs so the WindowCoordinator subscription never misses updates.
  const latestWorkspaceOps = useRef({
    explore,
    openObject,
    showCell,
    showSessionView,
    onConversation,
    onRoutedAction,
    onDockAllComplete,
    show,
    hitTestDropTarget,
    dropDragged,
  });
  latestWorkspaceOps.current = {
    explore,
    openObject,
    showCell,
    showSessionView,
    onConversation,
    onRoutedAction,
    onDockAllComplete,
    show,
    hitTestDropTarget,
    dropDragged,
  };

  useEffect(() => {
    if (process) {
      coordinatorRef.current = null;
      onWindowCoordinator?.(null);
      return;
    }
    const coord = new WindowCoordinator({
      windowId: effectiveWindowId,
      role: windowMode,
      projectId: snapshot.project.id,
      compositionId: layout.compositionId,
      initialViewIds: windowMode === 'companion' ? ownedViewsRef.current : order,
      hasAgentPanel: !!agentTarget,
      hasNotebook: notebooks.some(n => order.includes(n.id)),
    });
    coordinatorRef.current = coord;
    onWindowCoordinator?.(coord);
    setPeersVersion(v => v + 1);
    const offPeers = coord.subscribePeers(() => setPeersVersion(v => v + 1));
    const offMessages = coord.subscribeMessages(msg => {
      if (msg.kind === 'views.adopt' && msg.targetWindowId === coord.windowId && windowMode === 'companion') {
        stopSharing(msg.viewIds);
        setOwnedViews(prev => [...new Set([...prev, ...msg.viewIds])]);
        if (msg.focusViewId) latestWorkspaceOps.current.show(msg.focusViewId);
        return;
      }
      if (msg.kind === 'views.dock-back' && windowMode === 'primary') {
        setPeersVersion(v => v + 1);
        if (msg.focusViewId) setTimeout(() => latestWorkspaceOps.current.show(msg.focusViewId!), 30);
        return;
      }
      if (msg.kind === 'views.dock-all' && windowMode === 'companion') {
        if (!msg.targetWindowId || msg.targetWindowId === coord.windowId) {
          const all = [...ownedViewsRef.current];
          setOwnedViews([]);
          coord.releaseNow();
          if (all.length) coord.dockBackToPrimary(all, all[0]);
          latestWorkspaceOps.current.onDockAllComplete?.();
        }
        return;
      }
      if (msg.kind === 'window.focus' && msg.targetWindowId === coord.windowId) {
        if (msg.viewId) latestWorkspaceOps.current.show(msg.viewId);
        return;
      }
      if (msg.kind === 'action.route' && windowMode === 'primary') {
        const action = msg.action;
        if (action.type === 'explore') void latestWorkspaceOps.current.explore('', action.path, action.language, action.script);
        else if (action.type === 'show-cell') latestWorkspaceOps.current.showCell(action.cellId, action.notebook);
        else if (action.type === 'show-plot') { askPlot(action.cellId, action.plot); latestWorkspaceOps.current.showSessionView('plots'); }
        else if (action.type === 'open-object') latestWorkspaceOps.current.openObject(action.language, action.name, action.notebook);
        else if (action.type === 'open-conversation') latestWorkspaceOps.current.onConversation?.(action.conversationId);
        latestWorkspaceOps.current.onRoutedAction?.(action);
        return;
      }
      if (msg.kind === 'drag.move') {
        const pt = screenToClient(msg.screenX, msg.screenY);
        const stageEl = stage.current;
        const inBounds = !!(pt && stageEl && (() => {
          const r = stageEl.getBoundingClientRect();
          return pt.clientX >= r.left && pt.clientX <= r.right && pt.clientY >= r.top && pt.clientY <= r.bottom;
        })());
        if (!inBounds || !pt) {
          setRemoteDrag(prev => (prev && prev.fromWindowId === msg.fromWindowId ? null : prev));
          coord.post({ kind: 'drag.hover', fromWindowId: coord.windowId, targetWindowId: msg.fromWindowId, projectId: coord.projectId, compositionId: coord.compositionId, hit: false });
          return;
        }
        const syntheticItem: Dragged = { kind: msg.item.kind, id: msg.item.id };
        const target = latestWorkspaceOps.current.hitTestDropTarget(syntheticItem, pt.clientX, pt.clientY);
        setRemoteDrag({ fromWindowId: msg.fromWindowId, item: msg.item, target });
        coord.post({ kind: 'drag.hover', fromWindowId: coord.windowId, targetWindowId: msg.fromWindowId, projectId: coord.projectId, compositionId: coord.compositionId, hit: true });
        return;
      }
      if (msg.kind === 'drag.hover' && msg.targetWindowId === coord.windowId) {
        if (msg.hit) {
          remoteHoverWindowRef.current = msg.fromWindowId;
          setDragging(prev => (prev ? { ...prev, remoteWindowId: msg.fromWindowId, tearOff: false } : prev));
        } else if (remoteHoverWindowRef.current === msg.fromWindowId) {
          remoteHoverWindowRef.current = null;
          setDragging(prev => (prev ? { ...prev, remoteWindowId: null } : prev));
        }
        return;
      }
      if (msg.kind === 'drag.drop' && msg.targetWindowId === coord.windowId) {
        setRemoteDrag(null);
        const ids = msg.item.viewIds;
        stopSharing(ids);
        if (windowMode === 'companion') {
          setOwnedViews(prev => [...new Set([...prev, ...ids])]);
        }
        const pt = screenToClient(msg.screenX, msg.screenY);
        if (pt) {
          const syntheticItem: Dragged = { kind: msg.item.kind, id: msg.item.id };
          const dropTarget = latestWorkspaceOps.current.hitTestDropTarget(syntheticItem, pt.clientX, pt.clientY);
          if (dropTarget) {
            setTimeout(() => latestWorkspaceOps.current.dropDragged(syntheticItem, dropTarget), 20);
          }
        }
        if (ids[0]) setTimeout(() => latestWorkspaceOps.current.show(ids[0]!), 30);
        return;
      }
      if (msg.kind === 'drag.cancel') {
        setRemoteDrag(prev => (prev && prev.fromWindowId === msg.fromWindowId ? null : prev));
      }
    });
    return () => {
      offPeers();
      offMessages();
      coord.dispose();
      if (coordinatorRef.current === coord) coordinatorRef.current = null;
      onWindowCoordinator?.(null);
    };
  }, [process, effectiveWindowId, windowMode, snapshot.project.id, layout.compositionId]);

  useEffect(() => {
    const viewIds = windowMode === 'companion' ? activeOwnedViews : order;
    coordinatorRef.current?.updateSelf({
      viewIds,
      sharedViewIds: sharedViews,
      hasAgentPanel: !!agentTarget,
      hasNotebook: notebooks.some(n => order.includes(n.id)),
    });
    onWindowLayoutChanged?.(viewIds.join(','));
  }, [windowMode, activeOwnedViews, sharedViews, order, agentTarget, notebooks, onWindowLayoutChanged]);

  // Track exact native pointer screen coordinates while dragging for cross-window drag & tear-off.
  // Also shield sandboxed HTML iframes from swallowing pointer events and show a grabbing cursor.
  const draggingItemRef = useRef<Dragged | null>(null);
  draggingItemRef.current = dragging?.item ?? null;
  useEffect(() => {
    if (!dragging) return;
    document.body.dataset.draggingLayout = 'active';
    const onLiveMove = (ev: globalThis.PointerEvent) => {
      lastPointer.current = { clientX: ev.clientX, clientY: ev.clientY, screenX: ev.screenX, screenY: ev.screenY };
      const item = draggingItemRef.current;
      const coord = coordinatorRef.current;
      if (!item || !coord) return;
      const viewIds = draggedViewIdsOf(item);
      if (!viewIds.length) return;
      const label = item.kind === 'view' ? (byId.get(item.id) ? title(byId.get(item.id)!) : item.id) : uiText("{0} views", viewIds.length);
      coord.post({
        kind: 'drag.move',
        fromWindowId: coord.windowId,
        projectId: coord.projectId,
        compositionId: coord.compositionId,
        item: { kind: item.kind, id: item.id, viewIds, label },
        screenX: ev.screenX,
        screenY: ev.screenY,
      });
      const outOfViewport = ev.clientX < -36 || ev.clientX > window.innerWidth + 36 || ev.clientY < -36 || ev.clientY > window.innerHeight + 36;
      const nextTearOff = windowMode === 'primary' && !process && !remoteHoverWindowRef.current && outOfViewport;
      setDragging(prev => (prev && prev.tearOff !== nextTearOff ? { ...prev, tearOff: nextTearOff } : prev));
    };
    window.addEventListener('pointermove', onLiveMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onLiveMove);
      delete document.body.dataset.draggingLayout;
    };
  }, [!!dragging, draggedViewIdsOf, byId, windowMode, process]);

  function dropDragged(item: Dragged, target: DropTarget) {
    const now = treeNow();
    if (!now) return;
    let next: LayoutTree | null = null, bringing: string | undefined;
    if (item.kind === 'group') {
      const region = groups.find(g => g.id === item.id), from = groupNode(item.id);
      if (!region) return;
      bringing = shown(region);
      next = 'edge' in target ? moveToEdge(now, from, target.edge, newId)
        : moveGroup(now, from, groupNode(target.group), target.zone === 'tab' ? 'center' : target.zone, target.zone === 'tab' ? target.before : null, newId);
    } else {
      const view = byId.get(item.id);
      if (!view || ('group' in target && target.zone === 'center' && groupOf(root, view.id)?.id === target.group)) return;
      const ready = placeView(now, view, newId);
      bringing = view.id;
      next = !ready ? null : 'edge' in target ? moveToEdge(ready, view.id, target.edge, newId)
        : target.zone === 'tab' ? moveTab(ready, view.id, groupNode(target.group), target.before, newId)
        : target.zone === 'center' ? moveTab(ready, view.id, groupNode(target.group), null, newId)
        : dockView(ready, view.id, groupNode(target.group), target.zone, newId);
    }
    if (!next) return;
    onPersonMoved?.(); if (bringing) show(bringing); void writeLayout(next);
  }

  function onDndStart(event: DragStartEvent) {
    const item = event.active.data.current as Dragged | undefined;
    if (!item) return;
    const ev = event.activatorEvent as MouseEvent | TouchEvent | null;
    if (ev && 'clientX' in ev) {
      pointerStart.current = { x: ev.clientX, y: ev.clientY };
      lastPointer.current = { clientX: ev.clientX, clientY: ev.clientY, screenX: ev.screenX, screenY: ev.screenY };
    } else if (ev && 'touches' in ev && ev.touches[0]) {
      pointerStart.current = { x: ev.touches[0].clientX, y: ev.touches[0].clientY };
      lastPointer.current = { clientX: ev.touches[0].clientX, clientY: ev.touches[0].clientY, screenX: ev.touches[0].screenX, screenY: ev.touches[0].screenY };
    } else {
      pointerStart.current = null;
      lastPointer.current = null;
    }
    remoteHoverWindowRef.current = null;
    setMaximized(null);
    setDragging({ item, target: null, tearOff: false, remoteWindowId: null });
    const coord = coordinatorRef.current;
    const viewIds = draggedViewIdsOf(item);
    if (coord && viewIds.length) {
      const label = item.kind === 'view' ? (byId.get(item.id) ? title(byId.get(item.id)!) : item.id) : uiText("{0} views", viewIds.length);
      coord.post({ kind: 'drag.start', fromWindowId: coord.windowId, projectId: coord.projectId, compositionId: coord.compositionId, item: { kind: item.kind, id: item.id, viewIds, label } });
    }
  }

  function onDndMove(event: DragMoveEvent) {
    const item = event.active.data.current as Dragged | undefined;
    const start = pointerStart.current;
    if (!item || !start) return;
    const cx = start.x + event.delta.x, cy = start.y + event.delta.y;
    const next = hitTestDropTarget(item, cx, cy);
    const outOfViewport = cx < -36 || cx > window.innerWidth + 36 || cy < -36 || cy > window.innerHeight + 36;
    const nextTearOff = windowMode === 'primary' && !process && !remoteHoverWindowRef.current && !next && outOfViewport;
    setDragging(prev => {
      if (!prev) return prev;
      if (JSON.stringify(prev.target) === JSON.stringify(next) && prev.tearOff === nextTearOff) return prev;
      return { ...prev, target: next, tearOff: nextTearOff };
    });
  }

  function onDndEnd(_event: DragEndEvent) {
    const currentDrag = dragging;
    const ptr = lastPointer.current;
    const targetRemote = remoteHoverWindowRef.current;
    setDragging(null);
    pointerStart.current = null;
    lastPointer.current = null;
    remoteHoverWindowRef.current = null;
    const coord = coordinatorRef.current;
    if (currentDrag?.item && targetRemote && coord) {
      const viewIds = draggedViewIdsOf(currentDrag.item);
      movedOut(viewIds);
      const label = currentDrag.item.kind === 'view' ? (byId.get(currentDrag.item.id) ? title(byId.get(currentDrag.item.id)!) : currentDrag.item.id) : uiText("{0} views", viewIds.length);
      coord.post({
        kind: 'drag.drop',
        fromWindowId: coord.windowId,
        targetWindowId: targetRemote,
        projectId: coord.projectId,
        compositionId: coord.compositionId,
        item: { kind: currentDrag.item.kind, id: currentDrag.item.id, viewIds, label },
        screenX: ptr?.screenX ?? 0,
        screenY: ptr?.screenY ?? 0,
      });
      if (windowMode === 'companion') {
        const remaining = ownedViewsRef.current.filter(v => !viewIds.includes(v));
        setOwnedViews(remaining);
        coord.updateSelf({ viewIds: remaining });
        if (!remaining.length) onDockAllComplete?.();
      }
      return;
    }
    if (coord) {
      coord.post({ kind: 'drag.cancel', fromWindowId: coord.windowId, projectId: coord.projectId, compositionId: coord.compositionId });
    }
    if (currentDrag?.item && currentDrag.tearOff && windowMode === 'primary' && !process) {
      const viewIds = draggedViewIdsOf(currentDrag.item);
      popOutViews(viewIds, ptr ? { screenX: ptr.screenX, screenY: ptr.screenY } : null);
      return;
    }
    if (currentDrag?.item && currentDrag.target) {
      dropDragged(currentDrag.item, currentDrag.target);
    }
  }

  function onDndCancel() {
    setDragging(null);
    pointerStart.current = null;
    lastPointer.current = null;
    remoteHoverWindowRef.current = null;
    const coord = coordinatorRef.current;
    if (coord) {
      coord.post({ kind: 'drag.cancel', fromWindowId: coord.windowId, projectId: coord.projectId, compositionId: coord.compositionId });
    }
  }

  const canArrange = !!tree && allowed('composition.apply');
  const drag: TabDrag | undefined = canArrange ? {
    dragging: dragging?.item ?? (remoteDrag ? { kind: remoteDrag.item.kind, id: remoteDrag.item.id } : null),
    target: dragging?.target ?? remoteDrag?.target ?? null,
  } : undefined;
  // Closing a view the person chose: its node leaves the saved layout and its records, input and
  // runs stay with their owners. Undo is offered until the layout changes again.
  const [closed, setClosed] = useState<{ label: string; version: number; ids: string[] } | null>(null);
  useEffect(() => { if (closed && recorded.version > closed.version) setClosed(null); }, [recorded.version]);
  useEffect(() => { if (!closed) return; const timer = setTimeout(() => setClosed(null), 10000); return () => clearTimeout(timer); }, [closed]);
  async function closeViews(ids: string[], label: string) {
    const now = treeNow();
    let next = now;
    const coord = coordinatorRef.current;
    const localOnly: string[] = [];
    for (const id of ids) {
      // Close just this window's copy. When the original closes first, a remaining companion
      // takes over its lease. Only closing the last tab edits the saved layout.
      const peer = coord?.getPeers().find(p => p.sharedViewIds?.includes(id));
      if (sharedViews.includes(id) || peer) {
        if (!sharedViews.includes(id) && peer?.role === 'companion') coord?.adoptInCompanion(peer.windowId, [id]);
        localOnly.push(id);
        live.release(id);
        continue;
      }
      const closing = byId.get(id);
      // A Terminal view closed hangs up its shell, as closing a terminal window does.
      if (!process && closing?.component === 'rho.console' && typeof closing.props.terminal === 'string') void client.call('console.terminal.close' as never, { projectId: snapshot.project.id, terminalId: closing.props.terminal } as never).catch(() => {});
      live.release(id); next = next && (closeView(next, id) ?? next);
    }
    if (localOnly.length) {
      stopSharing(localOnly);
      if (windowMode === 'companion') setOwnedViews(prev => prev.filter(id => !localOnly.includes(id)));
    }
    onPersonMoved?.();
    if (next && next !== now && await writeLayout(next)) {
      // File IDs are stable. A later open in another window must not revive this lease.
      const removed = ids.filter(id => !localOnly.includes(id));
      if (windowMode === 'companion') setOwnedViews(prev => prev.filter(id => !removed.includes(id)));
      setClosed({ label, version: latest.current.version, ids: removed });
    }
  }
  const closeTab = (id: string) => { const view = byId.get(id); if (view) void closeViews([id], title(view)); };
  async function undoClose() {
    const was = closed;
    setClosed(null);
    if (was && latest.current.version === was.version && await undoLayout() && windowMode === 'companion') {
      setOwnedViews(prev => [...new Set([...prev, ...was.ids])]);
    }
  }
  const canRenameTab = (id: string) => {
    const view = byId.get(id);
    return !!view && allowed('composition.apply') && !Object.keys(view.bindings ?? {}).length && !!tree?.nodes.some(n => n.id === id);
  };
  function commitTabRename(id: string, nextTitle: string) {
    const view = byId.get(id), name = nextTitle.trim().slice(0, 60);
    if (view && name && name !== title(view)) saveProps(id, { title: name });
  }
  // A tab's own menu: the commands of the Arrange menu for the tab it was opened on.
  function tabMenu(id: string): MenuItem[] {
    const view = byId.get(id), now = treeNow(), group = groupOf(root, id);
    if (!view || !now || !group) return [];
    const ready = placeView(now, view, newId), items: MenuItem[] = [{ id: 'close', label: uiText("Close"), icon: 'close', keys: 'Del', run: () => closeTab(id) }];
    const others = group.views.filter(other => other !== id);
    if (others.length) items.push({ id: 'close-others', label: others.length === 1 ? uiText("Close the other tab") : uiText("Close the {0} other tabs", others.length), icon: 'close', run: () => void closeViews(others, others.length === 1 ? title(byId.get(others[0])!) : uiText("{0} views", others.length)) });
    const split = (axis: 'horizontal' | 'vertical') => { const t = treeNow(), r = t && placeView(t, view, newId), next = r && splitView(r, id, axis, newId); if (next) { onPersonMoved?.(); show(id); void writeLayout(next); } };
    if (ready && splitView(ready, id, 'horizontal', newId)) items.push({ id: 'split-right', label: uiText("Split right"), icon: 'layout', run: () => split('horizontal') }, { id: 'split-down', label: uiText("Split down"), icon: 'layout', run: () => split('vertical') });
    if (groups.length > 1) items.push(alone ? { id: 'restore', label: uiText("Show every group"), icon: 'restore', run: () => setMaximized(null) } : { id: 'maximize', label: uiText("Maximize this group"), icon: 'fit', run: () => { show(id); setMaximized(group.id); } });
    if (!process) {
      if (windowMode === 'companion') {
        items.push({ id: 'dock-back', label: uiText("Dock back to main window"), icon: 'dock-back', run: () => dockBackViews([id]) });
      } else {
        items.push({ id: 'pop-out', label: uiText("Pop out to new window"), icon: 'pop-out', run: () => popOutViews([id]) });
        if (companionPeers.length > 0) {
          items.push({ id: 'move-companion', label: uiText("Move to companion window"), icon: 'monitor', run: () => moveToCompanion([id], companionPeers[0]!.windowId) });
        }
      }
    }
    return items;
  }
  const toolsFor = (region: Tabs): TabTools | undefined => canArrange ? {
    close: closeTab, rename: commitTabRename, canRename: canRenameTab, menu: tabMenu, add: addView ? () => addView(groupNode(region.id)) : undefined,
    movable: !alone && groups.length > 1, maximized: alone?.id === region.id, onMaximize: () => setMaximized(m => m === region.id ? null : region.id),
    ...(!process && windowMode === 'primary' ? { popOut: (id: string) => popOutViews([id]), popOutLabel: uiText("Pop out to new window") } : {}),
    ...(!process && windowMode === 'companion' ? { dockBack: (id: string) => dockBackViews([id]) } : {}),
  } : (!process ? {
    ...(windowMode === 'primary' ? { popOut: (id: string) => popOutViews([id]), popOutLabel: uiText("Pop out to new window") } : {}),
    ...(windowMode === 'companion' ? { dockBack: (id: string) => dockBackViews([id]) } : {}),
  } : undefined);
  // Eight mounted heavy entries is a rendering budget, never a buffer eviction: the views on
  // screen always render, then the most recently shown, then the rest in layout order. A view
  // mounts the first time it shows; a hidden one past the budget unmounts and mounts again from
  // its owner when shown, which keeps buffers and undo but not its scroll or selection.
  const feedbackEntry = registry.entries.find(e => e.component === 'rho.feedback');
  const feedbackAllowed = !!snapshot.feedback && feedbackEntry?.requiredOperations.every(method => snapshot.catalog.operations.some(o => o.method === method && o.authorized && o.state === 'available'));
  const [feedbackSource, setFeedbackSource] = useState<string | null>(null), [feedbackLimit, setFeedbackLimit] = useState(false);
  useEffect(() => { setFeedbackSource(null); setFeedbackLimit(false); }, [snapshot.project.id, layout.compositionId, snapshot.feedback?.taskId, principalId]);
  const maxMounted = Math.max(1, Math.min(8, Number(import.meta.env.VITE_RHO_MAX_HEAVY_VIEWS) || 8));
  const rights = useRef(new Set<string>()), seen = useRef(new Set<string>()), recent = useRef<string[]>([]);
  for (const id of seen.current) if (!byId.has(id)) seen.current.delete(id);
  const onScreen = visible.filter(id => id && byId.has(id));
  recent.current = [...onScreen, ...recent.current.filter(id => byId.has(id) && !onScreen.includes(id))];
  const reserve = contextTarget && feedbackContextActive && feedbackSource && !feedbackLimit ? 1 : 0;
  rights.current = new Set();
  for (const id of [...recent.current, ...order]) if (rights.current.size < maxMounted - reserve && !rights.current.has(id) && availableEntry(byId.get(id)!, snapshot)) rights.current.add(id);
  for (const id of visible) seen.current.add(id);
  const requestFeedback = feedbackAllowed ? (viewId: string) => { setFeedbackLimit(rights.current.size >= maxMounted); setFeedbackSource(viewId); onShowContext(); } : undefined;
  // One element per view for as long as it is in the layout.
  const containers = useRef(new Map<string, HTMLDivElement>());
  for (const id of containers.current.keys()) if (!byId.has(id)) containers.current.delete(id);
  const container = (id: string) => {
    let element = containers.current.get(id);
    if (!element) { element = document.createElement('div'); element.className = 'shell-view'; element.dataset.ownerView = id; containers.current.set(id, element); }
    return element;
  };
  // Owner controls go to the right of their group's tabs.
  const [headers, setHeaders] = useState<Record<string, HTMLElement | null>>({});
  const headerRefs = useRef(new Map<string, (element: HTMLDivElement | null) => void>());
  const headerRef = useCallback((group: string) => {
    let ref = headerRefs.current.get(group);
    if (!ref) { ref = element => setHeaders(h => h[group] === element ? h : { ...h, [group]: element }); headerRefs.current.set(group, ref); }
    return ref;
  }, []);
  const headerOf = (id: string) => flow ? headers['time:' + id] ?? null : narrow ? headers['narrow'] ?? null : headers[groupOf(root, id)?.id ?? ''] ?? null;
  // Each view's own controls live in one element of their own, moved into its group's header
  // while it shows, so two owners never share or reorder one slot.
  const ownHeaders = useRef(new Map<string, HTMLDivElement>());
  for (const id of ownHeaders.current.keys()) if (!byId.has(id)) ownHeaders.current.delete(id);
  const ownHeader = (id: string) => {
    let element = ownHeaders.current.get(id);
    if (!element) { element = document.createElement('div'); element.className = 'shell-view-header'; element.dataset.ownerHeader = id; ownHeaders.current.set(id, element); }
    return element;
  };
  useLayoutEffect(() => {
    for (const [id, element] of ownHeaders.current) {
      const target = visible.includes(id) ? headerOf(id) : null;
      if (target) place(element, target);
      else if (element.parentElement) unplace(element, element.parentElement);
    }
  });
  // Flow animates new windows in place. Scrolling past one isn't a tab switch.
  useStudioMotion(stage, order, visible, narrow, !!drag?.dragging || !!flow);
  const body = (id: string): ReactNode => {
    const view = byId.get(id)!, isVisible = visible.includes(id);
    if (view.component === runtimeExtensionComponent) return <RuntimeExtensionView client={client} projectId={snapshot.project.id} view={view} />;
    if (view.component === 'rho.action') return <ActionForm view={view} snapshot={snapshot} client={client} live={live} />;
    // A conversation's Studio shows that conversation's commands; a workspace shows the project's.
    if (view.component === 'rho.console') {
      const paneGroup = groupOf(root, id);
      const onNewTerminal = canArrange ? (target?: import('../studio-tools-context.js').TerminalTarget) => {
        setLayoutProblem('');
        addNewTerminal(client, snapshot.project.id, layout.compositionId, paneGroup ? groupNode(paneGroup.id) : undefined, target)
          .then(nextId => { onPersonMoved?.(); setOpening(nextId); }, refusal);
      } : undefined;
      return process ? <CommandPane client={client} snapshot={snapshot} /> : <ConsoleView client={client} snapshot={snapshot} view={view} headerTarget={isVisible ? ownHeader(id) : null} onProps={props => saveProps(id, props)} onNewTerminal={onNewTerminal} />;
    }
    if (view.component === 'rho.files') return <FilesView client={client} snapshot={snapshot} />;
    if (view.component === 'rho.agent-activity') return <Suspense fallback={<p className="loading-inline loading-state" role="status" data-rho-view-state="loading">{uiText("Opening Agent Activity…")}</p>}><AgentActivityHub client={client} snapshot={snapshot} /></Suspense>;
    if (view.component === 'rho.sources') return <KindView kind={String(view.props.kind ?? 'data') as SourceRow} snapshot={snapshot} />;
    if (view.component === 'rho.figure-table') return <FigureTablePane viewId={id} view={view} client={client} projectId={snapshot.project.id} active={isVisible} headerTarget={isVisible ? ownHeader(id) : null} />;
    if (view.component === 'rho.execution') {
      const operationId = String(view.props.operationId ?? id);
      return <RunView snapshot={snapshot} client={client} operationId={operationId} runs={live.runs} readRuns={live.readRuns} firstLine={runFirstLine(live, operationId)} opener={ref => () => openRef(ref)} onOpenRun={other => openRun(live, other)} chain />;
    }
    const resource = boundResource(view, snapshot.resources);
    // A table, or a script, is explored from its own header.
    const document = (view.bindings as Record<string, { kind?: string; documentId?: string }> | undefined)?.document;
    const script = document?.kind === 'live-document' ? snapshot.documents.find(d => d.id === document.documentId) : undefined, scriptIn = scriptLanguage(script?.path);
    const table = resource?.kind === 'table' && explorableTable(projectPath(resource)) ? projectPath(resource) : null;
    const explorer = exploreOn && isVisible && (table || (script && scriptIn)) ? createPortal(table
      ? <ExploreIn languages={['r', 'python']} busy={exploring} title={l => uiText("{0}{1} as it is on disk now into the {2} session as a new value{3}", process ? (uiText("Open it on your workspace with the Notebook beside it, and load") + " ") : (uiText("Load") + " "), table.split('/').at(-1), languageNames[l], process ? '' : uiText(", with the Notebook beside it"))} onExplore={l => void explore(id, table, l, null)} />
      : <ExploreIn languages={[scriptIn!]} busy={exploring} title={l => uiText("{0}a line that runs {1} into the {2} Notebook's line, for you to check and run", process ? (uiText("Open it on your workspace with the Notebook beside it, and put") + " ") : (uiText("Put") + " "), script!.path.split('/').at(-1), languageNames[l])} onExplore={l => void explore(id, script!.path, l, { dirty: script!.dirty })} />, ownHeader(id), 'explore-' + id) : null;
    const annotations = snapshot.catalog.plugins.find(p => p.id === 'annotations');
    const hasLegacyTableQuestion = !!resource && (
      !!requestFeedback
      || (snapshot.annotations ?? []).some((t: any) =>
        t.anchor?.kind === 'table'
        && t.anchor.resource?.id === resource.id
        && t.anchor.resource?.version === resource.version
        && Array.isArray(t.anchor.entities)
        && t.messages?.[0]?.draft?.source?.kind !== 'inline',
      )
    );
    const Question = resource?.kind === 'table' && hasLegacyTableQuestion && annotations?.projectEnabled && annotations.dependenciesSatisfied && annotations.state === 'available'
      ? registry.entries.find(e => e.component === 'rho.feedback')?.TableQuestion
      : undefined;
    const owner = <OwnerView active={isVisible} params={{
      view, snapshot, client, principalId, compositionId: layout.compositionId, compositionVersion: layout.version,
      // One view at a time owns the context panel: the one with focus.
      contextTarget: id === focused && !feedbackContextActive ? contextTarget : null, headerTarget: isVisible ? ownHeader(id) : null,
      renderAllowed: rights.current.has(id), onAbout, onRequestFeedback: requestFeedback,
      onOpenBeside: tree && allowed('composition.apply') && tree.nodes.some(n => n.id === id) ? beside => void openBeside(id, beside) : undefined,
    }} />;
    if (process) return <>{explorer}<ProcessFrame view={view} process={process} client={client} snapshot={snapshot}>{owner}</ProcessFrame></>;
    if (!resource) return <>{explorer}{owner}</>;
    return <>{explorer}<SourceLine live={live} snapshot={snapshot} resource={resource} viewId={id} onOpenRef={openRef}>
      {Question && <Suspense fallback={null}><Question key={resource.id + resource.version + id} projectId={snapshot.project.id} viewId={id} resource={resource} snapshot={snapshot} client={client} principalId={principalId} headerTarget={isVisible ? ownHeader(id) : null} selectionScope={selectionScope(view)} onOpenResource={openRef} requestFeedback={requestFeedback ? () => requestFeedback(id) : undefined} /></Suspense>}
    </SourceLine>{owner}</>;
  };
  const presenceByView = useMemo(() => {
    const map = new Map<string, ViewAgentPresence[]>();
    const add = (item: ViewAgentPresence) => {
      const list = map.get(item.viewId) ?? [];
      if (!list.some(existing => existing.agentKey === item.agentKey)) {
        list.push(item);
        map.set(item.viewId, list);
      }
    };
    for (const item of presences ?? []) add(item);
    if (presence) {
      add({
        viewId: presence.viewId,
        agentKey: presence.agentName?.toLowerCase() ?? 'agent',
        agentName: presence.agentName ?? 'Agent',
        markName: presence.markName ?? presence.agentName ?? '',
        verb: presence.verb,
        label: presence.label,
        live: presence.live,
        warn: presence.warn,
      });
    }
    return map;
  }, [presences, presence]);
  const isViewDirty = (v: { bindings?: Record<string, unknown> }) => {
    const docBinding = (v.bindings as Record<string, { kind?: string; documentId?: string }> | undefined)?.document;
    if (docBinding?.kind !== 'live-document' || !docBinding.documentId) return false;
    return !!snapshot.documents.find(d => d.id === docBinding.documentId)?.dirty;
  };
  const render: TabRender = {
    focused, label: id => title(byId.get(id)!), container,
    icon: id => <Icon name={viewIcon(byId.get(id)!, snapshot)} size={14} stroke={2} />,
    name: id => {
      const v = byId.get(id)!;
      const dirty = isViewDirty(v);
      const items = presenceByView.get(id);
      const base = title(v) + (dirty ? uiText(", unsaved changes") : '');
      if (!items?.length) return base;
      return base + ', ' + (items.length === 1 ? `${items[0]!.agentName} ${items[0]!.verb}` : uiText("{0} Agents active", items.length));
    },
    title: id => {
      const v = byId.get(id)!;
      const dirty = isViewDirty(v);
      const items = presenceByView.get(id);
      return <>
        <Icon name={viewIcon(v, snapshot)} size={14} stroke={2} />
        <TabName name={title(v)} />
        {dirty && <span className="shell-tab-dirty" title={uiText("Unsaved changes")} aria-hidden="true" />}
        {items && items.length === 1 && (
          <span className={'agent-presence' + (items[0]!.live ? ' live' : '') + (items[0]!.warn ? ' warn' : '')} title={items[0]!.label}>
            {items[0]!.markName
              ? <span className="agent-presence-avatar" aria-hidden="true"><ProviderMark name={items[0]!.markName} size={12} /></span>
              : <span className="pulse-dot" aria-hidden="true" />}
            <span>{items[0]!.verb}</span>
          </span>
        )}
        {items && items.length > 1 && (
          <span
            className={'agent-presence multi' + (items.some(p => p.live) ? ' live' : '') + (!items.some(p => p.live) && items.some(p => p.warn) ? ' warn' : '')}
            title={items.map(p => p.label).join('\n')}
          >
            <span className="agent-presence-stack" aria-hidden="true">
              {items.slice(0, 3).map((p, idx) => (
                <span key={p.agentKey} className={'agent-presence-avatar' + (p.live ? ' live' : p.warn ? ' warn' : '')} style={{ zIndex: 3 - idx }}>
                  <ProviderMark name={p.markName} size={12} />
                </span>
              ))}
            </span>
            <span>{items.length}</span>
          </span>
        )}
      </>;
    },
  };
  const collab = useStudioCollab();
  const upcomingGhostTabs = useMemo<GhostTabItem[]>(() => {
    const openPaths = new Set<string>();
    const openTitles = new Set<string>();
    for (const v of layout.views) {
      openTitles.add(title(v).trim().toLowerCase());
      const res = boundResource(v, snapshot.resources);
      if (res?.path) openPaths.add(res.path);
      const docBinding = (v.bindings as Record<string, { documentId?: string }> | undefined)?.document;
      if (docBinding?.documentId) {
        const d = snapshot.documents.find(x => x.id === docBinding.documentId);
        if (d?.path) openPaths.add(d.path);
      }
    }
    const out: GhostTabItem[] = [];
    for (const p of collab.previews) {
      if (p.kind !== 'upcoming-view' || !p.title) continue;
      if (p.compositionId && p.compositionId !== layout.compositionId) continue;
      if (p.expectedPath && openPaths.has(p.expectedPath)) continue;
      if (openTitles.has(p.title.trim().toLowerCase())) continue;
      out.push({
        previewId: p.previewId,
        title: p.title,
        statusText: p.statusText,
        icon: p.icon,
        agentName: collab.agentInfo(p.principal).name,
        onDismiss: () => void collab.clearPreview(p.previewId),
      });
    }
    return out;
  }, [collab.previews, collab.agentInfo, collab.clearPreview, layout.compositionId, layout.views, snapshot.resources, snapshot.documents]);
  const primaryGroupId = groups[0]?.id ?? null;
  const groupName = (id: string) => groups.length === 1 ? uiText("Views") : uiText("Views {0} of {1}", groups.findIndex(g => g.id === id) + 1, groups.length);
  const firstTitle = (region: Region): string => { const id = region.kind === 'tabs' ? shown(region) : viewOrder(region)[0]; return id ? title(byId.get(id)!) : 'view'; };
  const drawTabs = (region: Tabs) => {
    const selected = shown(region), { tabs, picker } = tabGroup(region.views, selected);
    return <TabGroup key={region.id} group={{ ...region, views: tabs }} name={groupName(region.id)} selected={selected}
      onSelect={selectWindow} onHeader={headerRef(region.id)} render={{ ...render, picker }}
      drag={drag} tools={toolsFor(region)} ghostTabs={region.id === primaryGroupId ? upcomingGhostTabs : undefined} />;
  };
  const draw = (region: Region): ReactNode => region.kind === 'tabs' ? drawTabs(region)
    : <Split key={region.id} region={region} weights={own[region.id] ?? region.weights} onResize={values => resized(region.id, values)}
      label={i => uiText("Resize {0} and {1}", firstTitle(region.children[i - 1]), firstTitle(region.children[i]))}>{region.children.map(draw)}</Split>;
  // The focused view's layout commands, offered in the command palette.
  useEffect(() => {
    if (!onCommands) return;
    const commands: Command[] = [], view = byId.get(focused), name = view ? title(view) : '';
    if (tree && view && allowed('composition.apply') && (tree.nodes.some(n => n.id === focused) || availableEntry(view, snapshot))) {
      // Offered when it applies now; computed again from the latest layout when it runs.
      // A person's command promotes only this linked view into the saved tree. It keeps
      // its exact binding, and uses the same owner conditions as every other layout edit.
      const viewId = focused;
      const offer = (id: string, label: string, change: (t: LayoutTree) => LayoutTree | null) => {
        const placed = placeView(tree, view, newId);
        if (placed && change(placed)) commands.push({ id, label, icon: 'layout', meta: name, run: () => {
          const now = treeNow(), ready = now && placeView(now, view, newId), next = ready && change(ready);
          if (next) void writeLayout(next);
        } });
      };
      offer('layout-split-right', uiText("Split right"), t => splitView(t, viewId, 'horizontal', newId));
      offer('layout-split-down', uiText("Split down"), t => splitView(t, viewId, 'vertical', newId));
      offer('layout-next', uiText("Move to the next group"), t => moveView(t, viewId, 1, newId));
      offer('layout-previous', uiText("Move to the previous group"), t => moveView(t, viewId, -1, newId));
      commands.push({ id: 'layout-close', label: uiText("Close view"), icon: 'close', meta: name, run: () => closeTab(viewId) });
    }
    if (!process && view) {
      if (windowMode === 'companion') {
        commands.push({ id: 'window-dock-back', label: uiText("Dock view back to main window"), icon: 'dock-back', meta: name, run: () => dockBackViews([view.id]) });
        commands.push({ id: 'window-dock-all', label: uiText("Dock all views back to main window"), icon: 'dock-back', run: () => dockAllBack() });
      } else {
        commands.push({ id: 'window-pop-out', label: uiText("Pop out view to new window"), icon: 'pop-out', meta: name, run: () => popOutViews([view.id]) });
        if (companionPeers.length > 0) {
          commands.push({ id: 'window-move-companion', label: uiText("Move view to companion window"), icon: 'monitor', meta: name, run: () => moveToCompanion([view.id], companionPeers[0]!.windowId) });
          commands.push({ id: 'window-dock-all', label: uiText("Dock all companion views back"), icon: 'dock-back', run: () => dockAllBack() });
        } else {
          const last = readLastCompanionViews(snapshot.project.id, layout.compositionId).filter(id => byId.has(id));
          if (last.length) {
            commands.push({ id: 'window-reopen-companion', label: uiText("Reopen last companion window"), icon: 'pop-out', meta: uiText("{0} view{1}", last.length, pluralSuffix(last.length)), run: () => popOutViews(last) });
          }
        }
      }
    }
    if (allowed('composition.undo') && (recorded as { history?: unknown[] }).history?.length) commands.push({ id: 'layout-undo', label: uiText("Undo layout change"), icon: 'refresh', run: () => void undoLayout() });
    onCommands(commands.length ? { label: uiText("Layout"), commands } : null);
  // Only the mode affects layout commands. Publishing commands renders the
  // parent again and must not subscribe this effect to its live callbacks.
  }, [focused, recorded, snapshot.catalog, layout.views, windowMode, companionPeers, !!process]);
  useEffect(() => () => onCommands?.(null), []);
  const tabId = useId(), narrowList = useRef<HTMLDivElement>(null), narrowMoreBtn = useRef<HTMLButtonElement>(null), narrowEditInput = useRef<HTMLInputElement | null>(null), narrowCancelled = useRef(false);
  const [narrowMoreAt, setNarrowMoreAt] = useState<MenuPoint | null>(null);
  const [narrowEditingId, setNarrowEditingId] = useState<string | null>(null);
  const [narrowDraft, setNarrowDraft] = useState('');
  const narrowRenameIme = useImeGuard();
  const narrowOverflow = useTabOverflow(narrowList, focused, narrow);
  function startNarrowRename(id: string) {
    if (!canArrange || !canRenameTab(id)) return;
    narrowCancelled.current = false;
    narrowEditInput.current = null;
    setNarrowDraft(title(byId.get(id)!));
    setNarrowEditingId(id);
  }
  function commitNarrowRename(id: string) {
    const value = narrowDraft.trim();
    setNarrowEditingId(null);
    narrowEditInput.current = null;
    if (value) commitTabRename(id, value);
  }
  const narrowTabs = tabGroup(narrow ? order : [], focused);
  function moveNarrow(event: KeyboardEvent<HTMLDivElement>) {
    if (narrowEditingId) return;
    const index = narrowTabs.tabs.indexOf(focused), count = narrowTabs.tabs.length;
    const next = { ArrowRight: (index + 1) % count, ArrowLeft: (index - 1 + count) % count, Home: 0, End: count - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault(); selectWindow(narrowTabs.tabs[next]); event.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus();
  }
  // Surface a quiet 1-click Undo pill whenever an Agent updates this workspace's saved layout.
  const [agentLayoutUndo, setAgentLayoutUndo] = useState<{ version: number; author: string } | null>(null);
  const prevCompositionRef = useRef<{ id: string; version: number }>({ id: recorded.compositionId, version: recorded.version });
  useEffect(() => {
    const prev = prevCompositionRef.current;
    prevCompositionRef.current = { id: recorded.compositionId, version: recorded.version };
    if (prev.id !== recorded.compositionId) { setAgentLayoutUndo(null); return; }
    if (recorded.version <= prev.version) return;
    const author = recorded.author ?? '';
    const isAgentEdit = Boolean(author && author !== principalId && !author.startsWith('browser:'));
    if (isAgentEdit && allowed('composition.undo') && (recorded as { history?: unknown[] }).history?.length) {
      setAgentLayoutUndo({ version: recorded.version, author });
    } else if (agentLayoutUndo && recorded.version !== agentLayoutUndo.version) {
      setAgentLayoutUndo(null);
    }
  }, [recorded.compositionId, recorded.version, recorded.author, principalId]);
  async function undoAgentLayout() {
    const pending = agentLayoutUndo;
    setAgentLayoutUndo(null);
    if (pending && latest.current.version === pending.version) await undoLayout();
  }
  const focusObject = live.screen?.views.find(v => v.id === focused)?.object ?? null;
  const toggleEvidence = () => { setEvidence(v => !v); onShowAgent?.(); live.act({ kind: 'reveal', target: evidence ? null : live.screen?.agent?.object ?? 'workspace' }); };
  return <ShellContext.Provider value={shellHere}><WorkspaceViewsContext.Provider value={views}><section className="workspace shell" aria-label={uiText("Layout")}>
    {agentTarget && createPortal(<AgentColumn live={live} agents={snapshot.agents} contexts={snapshot.contexts} prepare={prepareQuestion} principalId={principalId} evidence={evidence} onEvidence={toggleEvidence} focusObject={focusObject} />, agentTarget)}
    <Interruption live={live} items={unhidden} onHide={key => setHidden(h => [...h, key])} />
    {layoutProblem && <div className="shell-interruption problem" data-rho-layer="transient" data-rho-interruption="" role="alert"><span className="shell-interruption-text">{layoutProblem}</span><button className="shell-quiet" onClick={() => setLayoutProblem('')}>{uiText("Dismiss")}</button></div>}
    {popupFallback && <div className="shell-interruption" data-rho-layer="transient" role="status"><span className="shell-interruption-text">{uiText("The browser blocked opening the companion window (")}{popupFallback.count} {uiText(popupFallback.count === 1 ? "view" : "views")}).</span><a className="shell-link" href={popupFallback.url} target="_blank" rel="noopener" onClick={() => setPopupFallback(null)}>{uiText("Open in new tab")}</a><button className="shell-quiet" onClick={() => setPopupFallback(null)}>{uiText("Dismiss")}</button></div>}
    {!process && windowMode === 'primary' && companionViewCount > 0 && (
      <div className="shell-companion-strip" data-rho-companion-strip="true" role="status">
        <Icon name="monitor" size={14} stroke={1.9} />
        <span className="shell-companion-summary">{companionViewCount} {uiText(companionViewCount === 1 ? "view" : "views")} {uiText("in companion window")}</span>
        <div className="shell-companion-actions">
          {companionPeers[0] && <button type="button" className="shell-companion-btn" onClick={() => coordinatorRef.current?.focusPeer(companionPeers[0]!.windowId)}>{uiText("Focus")}</button>}
          <button type="button" className="shell-companion-btn primary" onClick={dockAllBack}>{uiText("Dock back")}</button>
        </div>
      </div>
    )}
    <Digest live={live} />
    {toolbar}
    {(!flow && crowded && canSplit && (windowMode !== 'primary' || !!process)) && <div className="shell-reading">
      <strong>{focused && title(byId.get(focused)!)}</strong>
      <div className="segmented" role="group" aria-label={uiText("Workspace layout")}>
        <button type="button" aria-pressed={narrow} onClick={() => setSplitChoice('')}>{uiText("Tabs")}</button>
        <button type="button" aria-pressed={!narrow} onClick={() => { setMaximized(null); setSplitChoice(arrangement); }}>{uiText("Split view")}</button>
      </div>
    </div>}
    <DndContext sensors={sensors} onDragStart={onDndStart} onDragMove={onDndMove} onDragEnd={onDndEnd} onDragCancel={onDndCancel}>
    <div ref={stage} className="shell-stage rho-grid-surface" onKeyDownCapture={event => { live.hold(focused); if (!event.metaKey && !event.ctrlKey && event.key.length === 1) onPersonMoved?.(); }} onCompositionStartCapture={() => live.hold(focused)}>
      {contextTarget && feedbackContextActive && feedbackSource && feedbackAllowed && feedbackEntry && snapshot.feedback?.draftDocumentId && createPortal(feedbackLimit ? <section className="unavailable" role="status"><h3>{uiText("Close a view before opening feedback")}</h3><p>{uiText("Existing views and input are kept within this layout's view limit.")}</p></section> : <feedbackEntry.View key={[snapshot.project.id, snapshot.feedback.taskId, feedbackSource, principalId].join(':')} viewId={'feedback:' + feedbackSource} view={{ id: 'feedback:' + feedbackSource, component: feedbackEntry.component, version: feedbackEntry.componentVersion, props: { title: uiText("Your question"), taskId: snapshot.feedback.taskId, sourceSelectionScope: byId.get(feedbackSource) ? selectionScope(byId.get(feedbackSource)!) : { kind: 'shared', id: feedbackSource } }, bindings: { draft: { kind: 'live-document', documentId: snapshot.feedback.draftDocumentId } } }} projectId={snapshot.project.id} snapshot={snapshot} client={client} active principalId={principalId} contextTarget={null} feedbackConfiguration={{ ...snapshot.feedback, draftDocumentId: snapshot.feedback.draftDocumentId }} />, contextTarget)}
      {flow ? <StudioFlow flow={flow} render={render} headerRef={headerRef} /> : !root ? (
        !process && windowMode === 'primary' && leasedElsewhere.size > 0 ? (
          <div className="empty shell-companion-empty">
            <h2>{uiText("Views are open in your companion window")}</h2>
            <p>{leasedElsewhere.size} {uiText(leasedElsewhere.size === 1 ? "view" : "views")} {uiText("from this workspace")} {leasedElsewhere.size === 1 ? uiText("is") : uiText("are")} {uiText("currently displayed in another window. Closing that window automatically returns them here.")}</p>
            <div className="unavailable-actions">
              {companionPeers[0] && <button type="button" onClick={() => coordinatorRef.current?.focusPeer(companionPeers[0]!.windowId)}>{uiText("Focus companion window")}</button>}
              <button type="button" className="primary" onClick={dockAllBack}>{uiText("Dock all views back")}</button>
            </div>
          </div>
        ) : !process && windowMode === 'companion' ? (
          <div className="empty shell-companion-empty">
            <h2>{uiText("No views in this companion window")}</h2>
            <p>{uiText("Drag a tab from your main Rho window onto this stage, or dock back to the main window.")}</p>
            <div className="unavailable-actions">
              <button type="button" className="primary" onClick={dockAllBack}>{uiText("Return to main window")}</button>
            </div>
          </div>
        ) : empty ?? <div className="empty"><h2>{uiText("No views in this layout")}</h2><p>{uiText("The saved layout is empty. No view is created automatically.")}</p></div>
      )
        : narrow ? <section className="shell-group">
          <div className="shell-tabbar shell-tabbar-narrow"><div className="shell-tabstrip shell-tabstrip-narrow"><div ref={narrowList} className="shell-tabs" role="tablist" aria-label={uiText("Views")} onKeyDown={moveNarrow}>
            {narrowTabs.tabs.map((id, i) => {
              const renamable = canArrange && canRenameTab(id), editing = narrowEditingId === id;
              return <div key={id} className="shell-tab" data-view-id={id} data-closable={canArrange && !editing ? '' : undefined}>
                {editing ? <div className="shell-tab-editing" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
                  <input ref={el => { if (el && narrowEditInput.current !== el) { narrowEditInput.current = el; el.focus(); el.select(); } }} className="shell-tab-input" style={{ width: Math.min(176, Math.max(76, narrowDraft.length * 8 + 18)) }}
                    value={narrowDraft} maxLength={60} aria-label={(uiText("Rename") + " ") + title(byId.get(id)!)}
                    onChange={e => setNarrowDraft(e.target.value)}
                    onCompositionStart={narrowRenameIme.onCompositionStart}
                    onCompositionEnd={narrowRenameIme.onCompositionEnd}
                    onBlur={() => { narrowRenameIme.onBlur(); if (!narrowCancelled.current) commitNarrowRename(id); else narrowCancelled.current = false; }}
                    onKeyDown={e => {
                      e.stopPropagation();
                      if (narrowRenameIme.isBlocked(e)) return;
                      if (e.key === 'Enter') { e.preventDefault(); commitNarrowRename(id); }
                      else if (narrowRenameIme.isEscape(e)) { e.preventDefault(); narrowCancelled.current = true; setNarrowEditingId(null); narrowEditInput.current = null; requestAnimationFrame(() => narrowList.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()); }
                    }} />
                </div> : <>
                  <button aria-label={render.name?.(id) ?? title(byId.get(id)!)} title={title(byId.get(id)!) + (renamable ? (" " + uiText("· Double-click to rename")) : '')} id={tabId + i} role="tab" aria-selected={id === focused} aria-controls={tabId + 'panel'} tabIndex={id === focused ? 0 : -1} aria-keyshortcuts={canArrange ? uiText("Delete") : undefined} onClick={() => { if (id !== focused) onPersonMoved?.(); process?.holdView?.(id); show(id); }}
                    onDoubleClick={renamable ? event => { event.preventDefault(); event.stopPropagation(); show(id); startNarrowRename(id); } : undefined}
                    onKeyDown={event => { if (event.key === 'F2' && renamable) { event.preventDefault(); startNarrowRename(id); } else if (event.key === 'Delete' && canArrange) { event.preventDefault(); closeTab(id); } }}>{render.title(id)}</button>
                  {narrowTabs.picker(id)}
                  {canArrange && id === focused && <button className="shell-tab-close" tabIndex={-1} aria-hidden="true" title={(uiText("Close") + " ") + title(byId.get(id)!)} onClick={() => closeTab(id)}><Icon name="close" size={12} stroke={2} /></button>}
                  {id === focused && <motion.span layoutId="rho-shell-tab-bar-narrow" className="shell-tab-indicator" transition={springs.pill} aria-hidden="true" />}
                </>}
              </div>;
            })}
          </div>
          {order.length > 1 && (narrowOverflow || order.length > 4) && <button ref={narrowMoreBtn} className="shell-tab-more" aria-label={(uiText("All") + " ") + order.length + (" " + uiText("tabs"))} title={uiText("Switch tab (") + order.length + ')'} aria-haspopup="menu" aria-expanded={!!narrowMoreAt}
            onClick={event => setNarrowMoreAt(narrowMoreAt ? null : under(event.currentTarget))}><RollingNumber value={order.length} /><Icon name="chevron" size={11} /></button>}
          {canArrange && addView && <AddButton name={uiText("Views")} content={() => addView(groupNode(groupOf(root, focused)?.id ?? root.id))} />}</div></div>
          {narrowMoreAt && <FloatingMenu at={narrowMoreAt} anchor={narrowMoreBtn.current} label={uiText("All tabs")} onClose={refocus => { setNarrowMoreAt(null); if (refocus) narrowMoreBtn.current?.focus(); }}>
            <MenuItems items={order.map(id => ({ id: 'ntab-' + id, label: title(byId.get(id)!), icon: id === focused ? 'check' : 'file', run: () => { if (id !== focused) onPersonMoved?.(); process?.holdView?.(id); show(id); } }))} />
          </FloatingMenu>}
          <div className="shell-header-slot shell-header-narrow" ref={headerRef('narrow')} />
          {focused && <Slot key={focused} container={container(focused)} id={tabId + 'panel'} labelledBy={tabId + narrowTabs.tabs.indexOf(focused)} />}
        </section>
        : draw(alone ?? root)}
      {/* While something is dragged, each side of the whole page takes it as a column or a row. */}
      {drag?.dragging && !narrow && <div className="shell-edges" aria-hidden="true">
        {(['left', 'right', 'top', 'bottom'] as Side[]).map(side => <div key={side} className="shell-edge" data-side={side} data-over={drag.target && 'edge' in drag.target && drag.target.edge === side ? '' : undefined} />)}
        {drag.target && 'edge' in drag.target && <div className="shell-edge-preview" data-side={drag.target.edge} />}
      </div>}
      <AnimatePresence>
        {closed && canArrange && <motion.div key={closed.version + closed.label} className="shell-closed" role="status" variants={hudVariants} initial="hidden" animate="visible" exit="exit"><span>{uiText("Closed")} {closed.label}</span><button className="shell-link" onClick={() => void undoClose()}>{uiText("Undo")}</button><button className="shell-quiet" aria-label={uiText("Dismiss")} onClick={() => setClosed(null)}><Icon name="close" size={13} /></button></motion.div>}
        {!closed && agentLayoutUndo && canArrange && <motion.div key={'agent-layout-' + agentLayoutUndo.version} className="shell-closed" role="status" variants={hudVariants} initial="hidden" animate="visible" exit="exit"><span>{uiText("Agent arranged layout")}</span><button className="shell-link" onClick={() => void undoAgentLayout()}>{getLanguage().t.undo}</button><button className="shell-quiet" aria-label={getLanguage().t.dismiss} onClick={() => setAgentLayoutUndo(null)}><Icon name="close" size={13} /></button></motion.div>}
      </AnimatePresence>
      {[...seen.current].filter(id => order.includes(id)).map(id => createPortal(body(id), container(id), id))}
    </div>
    <DragOverlay dropAnimation={{ duration: 190, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }}>
      {dragging?.item.kind === 'view' && byId.has(dragging.item.id) ? (
        <div className={'rho-drag-tab-ghost' + (dragging.tearOff ? ' is-tear-off' : '')}>
          {render.icon?.(dragging.item.id)}
          <span>{title(byId.get(dragging.item.id)!)}</span>
          {dragging.tearOff && <em className="rho-drag-hint">{uiText("Release to pop out ↗")}</em>}
          {dragging.remoteWindowId && <em className="rho-drag-hint">{windowMode === 'companion' ? uiText("Dock in main window") : uiText("Move to companion window")}</em>}
        </div>
      ) : dragging?.item.kind === 'group' ? (
        <div className={'rho-drag-tab-ghost' + (dragging.tearOff ? ' is-tear-off' : '')}>
          <Icon name="layout" size={14} stroke={2} />
          <span>{groups.find(g => g.id === dragging.item.id)?.views.length ?? 1} {uiText("views")}</span>
          {dragging.tearOff && <em className="rho-drag-hint">{uiText("Release to pop out ↗")}</em>}
          {dragging.remoteWindowId && <em className="rho-drag-hint">{windowMode === 'companion' ? uiText("Dock in main window") : uiText("Move to companion window")}</em>}
        </div>
      ) : null}
    </DragOverlay>
    </DndContext>
  </section></WorkspaceViewsContext.Provider></ShellContext.Provider>;
}
