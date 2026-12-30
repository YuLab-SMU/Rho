import { clearClosedView } from '../shell-address.js';
import { useWorkspaceWindows, useWorkspaceDrag } from './workspace-windows.js';
import { useLayoutEdits } from './layout-edits.js';
import { useWorkspaceViewBridge } from './workspace-views-bridge.js';
import { NarrowWorkspaceGroup } from './workspace-narrow.js';
import { renderWorkspaceViewBody, useWorkspaceCommands } from './workspace-body.js';
import { getLanguage } from '../i18n/index.js';
import { uiText } from '../i18n/messages.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DndContext, DragOverlay } from '@dnd-kit/core';
import { AnimatePresence, motion } from 'motion/react';
import type { BrowserClient, CompositionSummary, WorkspaceSnapshot } from '../../src/browser.js';
import { closeView, groupNode, groupOf, placeView, readingColumns, selectionScope, splitView, tabGroups, viewOrder, type Region, type Side } from '../../src/shell-layout.js';
import { getWindowId, WindowCoordinator, type RoutedAction, type WindowRole } from '../window-coordinator.js';
import { type FilePlacement } from '../canvas.js';
import type { CommandGroup } from '../commands.js';
import { Icon } from '../icons.js';
import { ProviderMark } from '../brand-marks.js';
import type { ViewAgentPresence } from '../../src/studio-agents.js';
import { registry } from '../registry.js';
import { useWindowLayout } from './window-layout.js';
import { StudioFlow } from '../studio-flow.js';
import { useStudioMotion } from './studio-motion.js';
import { useLive } from './live.js';
import { availableEntry, title, viewIcon } from './owner.js';
import { AgentColumn, Digest, Interruption, waiting } from './layer.js';
import type { Prepared } from '@rho-workspace/plugin-kernel/ui-light';
import type { Language } from '../explore.js';
import { useProcess } from '../process-context.js';
import { ShellContext } from '../shell-services.js';
import { WorkspaceViewsContext } from './workspace-views.js';
import { boundResource } from '../executions.js';
import { Split, TabGroup, place, unplace, type GhostTabItem, type TabRender, type TabTools } from './regions.js';
import { useStudioCollab } from '../studio-collab.js';
import type { MenuItem } from './menu.js';
import { hudVariants } from '../ui/index.js';
import './shell.css';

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
  const process = useProcess();
  const live = useLive(snapshot, recorded, client, principalId, !!process);
  const layout = process ? recorded : live.layout;
  const effectiveWindowId = useMemo(() => getWindowId(givenWindowId), [givenWindowId]);
  const windows = useWorkspaceWindows(initialWindowViews, snapshot, windowMode, process, live, layout);
  const {
    setOwnedViews, sharedViews, setSharedViews, stopSharing, peersVersion, popupFallback, setPopupFallback,
    coordinatorRef, companionPeers, companionViewCount, leasedElsewhere, root, order, byId,
  } = windows;

  async function prepareQuestion(annotationId: string) {
    const version = (snapshot.annotations as Array<{ annotationId: string; version: number }>).find(a => a.annotationId === annotationId)?.version ?? 1;
    return ((await client.call('context.create', { projectId: snapshot.project.id, changeId: version === 1 ? annotationId : annotationId + '@' + version, expectedVersion: 0, annotations: [{ annotationId, version }] } as never, AbortSignal.timeout(30000))) as { contextId: string }).contextId;
  }
  const [narrowWindow, setNarrowWindow] = useState(() => matchMedia('(max-width: 767px)').matches);
  useEffect(() => { const q = matchMedia('(max-width: 767px)'), change = () => setNarrowWindow(q.matches); q.addEventListener('change', change); return () => q.removeEventListener('change', change); }, []);
  const stage = useRef<HTMLDivElement>(null), [stageWidth, setStageWidth] = useState(0);
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    let raf = 0, publishedWidth = 0;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.floor(entry.contentRect.width);
      cancelAnimationFrame(raf);
      if (!next || next === publishedWidth) return;
      raf = requestAnimationFrame(() => { publishedWidth = next; setStageWidth(next); });
    });
    observer.observe(element);
    return () => { cancelAnimationFrame(raf); observer.disconnect(); };
  }, []);

  const [selected, setSelected] = useState<Record<string, string>>({});
  const [focus, setFocus] = useState(order[0] ?? '');
  const shown = (group: Tabs) => group.views.includes(focus) ? focus : group.views.includes(selected[group.id]) ? selected[group.id] : group.views[0];
  const bring = (id: string) => { const group = groupOf(root, id); if (group) setSelected(s => ({ ...s, [group.id]: id })); setFocus(id); };
  const show = (id: string) => { live.hold(id); bring(id); };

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
    return () => { element.removeEventListener('pointerdown', track, true); element.removeEventListener('focusin', track, true); };
  });

  const openRef = (ref: { id: string; version: string }) => {
    const existing = layout.views.find(v => Object.values(v.bindings ?? {}).some(b => 'id' in b && b.id === ref.id && b.version === ref.version));
    if (existing) show(existing.id); else live.openResource(ref);
  };
  const [evidence, setEvidence] = useState(false), [hidden, setHidden] = useState<string[]>([]);
  const items = waiting(live), unhidden = items.filter(i => !hidden.includes(i.key + ':' + i.text));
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

  useEffect(() => {
    if (process || !live.active || !byId.has(live.active)) return;
    const here = document.activeElement?.closest<HTMLElement>('[data-owner-view]')?.dataset.ownerView;
    const protectedView = (here && byId.has(here) ? here : undefined) ?? ((viewHasDirtyDocument(focus) || stageHasActiveSelection()) && byId.has(focus) ? focus : undefined);
    if (live.movedBy === 'owners' && protectedView && protectedView !== live.active && (narrow || groupOf(root, protectedView)?.id === groupOf(root, live.active)?.id)) { live.hold(protectedView); return; }
    bring(live.active);
  }, [live.active, root]);

  const focused = order.includes(focus) ? focus : order[0] ?? '';
  const groups = root ? tabGroups(root) : [];
  const columns = root ? readingColumns(root) : 1;
  const crowded = stageWidth > 0 && columns > 2 && stageWidth < columns * workspaceLimits.readingColumnPx;
  const canSplit = !narrowWindow && stageWidth >= workspaceLimits.minSplitPx;
  const [splitChoice, setSplitChoice] = useState('');
  const arrangement = layout.compositionId + '/' + columns;
  const narrow = narrowWindow || (stageWidth > 0 && !canSplit && groups.length > 1) || (crowded && splitChoice !== arrangement);
  const [maximized, setMaximized] = useState<string | null>(null);
  const alone = !narrow && groups.length > 1 ? groups.find(g => g.id === maximized) ?? null : null;
  useEffect(() => { if (alone && focused && !alone.views.includes(focused)) setMaximized(null); }, [focused]);
  const selectWindow = (id: string) => { if (id !== focused) onPersonMoved?.(); process?.holdView?.(id); show(id); };
  const { flow, tabGroup, toolbar } = useWindowLayout(layout, snapshot, order, focused, selectWindow, process, windowMode === 'primary');
  const visible = flow ? flow.rows.filter(r => r.near && !r.folded && byId.has(r.id)).map(r => r.id)
    : narrow ? (focused ? [focused] : []) : alone ? [shown(alone)] : groups.map(shown);

  const edits = useLayoutEdits(arrange, snapshot, recorded, client, layout);
  const { own, setLayoutProblem, layoutProblem, allowed, tree, latest, treeNow, newId, writeLayout, undoLayout, resized } = edits;
  const { views, shellHere, selectSession, openBeside, explore, exploring, exploreOn, openObject, showSessionView, showCell, saveProps, setOpening, notebooks } = useWorkspaceViewBridge({
    snapshot, client, layout, process, windows, edits, stage, focused, narrow, groups, alone, setMaximized,
    setSelected, show, canSplit, windowMode, onPersonMoved, onConversation, onExplore, onObject, given, onPrepare,
  });

  const brought = useRef<string | FilePlacement>('');
  useLayoutEffect(() => {
    if (!openView) { brought.current = ''; return; }
    if (brought.current === openView) return;
    const id = typeof openView === 'string' ? openView : openView.viewId;
    if (!byId.has(id)) return;
    if (typeof openView !== 'string') {
      if (openView.compositionId !== layout.compositionId || !peersVersion) return;
      if (openView.sessionNotebook !== undefined && !selectSession(id, openView.sessionNotebook, openView.sessionLanguage)) { brought.current = openView; return; }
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

  const {
    dragging, sensors, popOutViews, moveToCompanion, dockBackViews, dockAllBack, onDndStart, onDndMove,
    onDndEnd, onDndCancel, canArrange, drag,
  } = useWorkspaceDrag({
    windows, edits, snapshot, layout, process, windowMode, effectiveWindowId, stage, narrow, groups,
    focused, setMaximized, shown, show, notebooks, explore, openObject, showSessionView, showCell,
    agentTarget, onConversation, onDockAllComplete, onRoutedAction, onWindowCoordinator, onWindowLayoutChanged, onPersonMoved,
  });

  const [closed, setClosed] = useState<{ label: string; version: number; ids: string[] } | null>(null);
  useEffect(() => { if (closed && recorded.version > closed.version) setClosed(null); }, [recorded.version]);
  useEffect(() => { if (!closed) return; const timer = setTimeout(() => setClosed(null), 10000); return () => clearTimeout(timer); }, [closed]);
  async function closeViews(ids: string[], label: string) {
    const now = treeNow();
    let next = now;
    const coord = coordinatorRef.current;
    const localOnly: string[] = [];
    for (const id of ids) {
      const peer = coord?.getPeers().find(p => p.sharedViewIds?.includes(id));
      if (sharedViews.includes(id) || peer) {
        if (!sharedViews.includes(id) && peer?.role === 'companion') coord?.adoptInCompanion(peer.windowId, [id]);
        localOnly.push(id); live.release(id); continue;
      }
      const closing = byId.get(id);
      if (!process && closing?.component === 'rho.console' && typeof closing.props.terminal === 'string') void client.call('console.terminal.close' as never, { projectId: snapshot.project.id, terminalId: closing.props.terminal } as never).catch(() => {});
      live.release(id); next = next && (closeView(next, id) ?? next);
    }
    if (localOnly.length) {
      stopSharing(localOnly);
      clearClosedView(snapshot.project.id, layout.compositionId, localOnly);
      if (windowMode === 'companion') setOwnedViews(prev => prev.filter(id => !localOnly.includes(id)));
    }
    onPersonMoved?.();
    if (next && next !== now && await writeLayout(next)) {
      const removed = ids.filter(id => !localOnly.includes(id));
      if (windowMode === 'companion') setOwnedViews(prev => prev.filter(id => !removed.includes(id)));
      clearClosedView(snapshot.project.id, layout.compositionId, removed);
      setClosed({ label, version: latest.current.version, ids: removed });
    }
  }
  const closeTab = (id: string) => { const view = byId.get(id); if (view) void closeViews([id], title(view)); };
  async function undoClose() {
    const was = closed; setClosed(null);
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
      if (windowMode === 'companion') items.push({ id: 'dock-back', label: uiText("Dock back to main window"), icon: 'dock-back', run: () => dockBackViews([id]) });
      else {
        items.push({ id: 'pop-out', label: uiText("Pop out to new window"), icon: 'pop-out', run: () => popOutViews([id]) });
        if (companionPeers.length > 0) items.push({ id: 'move-companion', label: uiText("Move to companion window"), icon: 'monitor', run: () => moveToCompanion([id], companionPeers[0]!.windowId) });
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

  const containers = useRef(new Map<string, HTMLDivElement>());
  for (const id of containers.current.keys()) if (!byId.has(id)) containers.current.delete(id);
  const container = (id: string) => {
    let element = containers.current.get(id);
    if (!element) { element = document.createElement('div'); element.className = 'shell-view'; element.dataset.ownerView = id; containers.current.set(id, element); }
    return element;
  };
  const [headers, setHeaders] = useState<Record<string, HTMLElement | null>>({});
  const headerRefs = useRef(new Map<string, (element: HTMLDivElement | null) => void>());
  const headerRef = useCallback((group: string) => {
    let ref = headerRefs.current.get(group);
    if (!ref) { ref = element => setHeaders(h => h[group] === element ? h : { ...h, [group]: element }); headerRefs.current.set(group, ref); }
    return ref;
  }, []);
  const headerOf = (id: string) => flow ? headers['time:' + id] ?? null : narrow ? headers['narrow'] ?? null : headers[groupOf(root, id)?.id ?? ''] ?? null;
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
  useStudioMotion(stage, order, visible, narrow, !!drag?.dragging || !!flow);

  const presenceByView = useMemo(() => {
    const map = new Map<string, ViewAgentPresence[]>();
    const add = (item: ViewAgentPresence) => {
      const list = map.get(item.viewId) ?? [];
      if (!list.some(existing => existing.agentKey === item.agentKey)) { list.push(item); map.set(item.viewId, list); }
    };
    for (const item of presences ?? []) add(item);
    if (presence) add({ viewId: presence.viewId, agentKey: presence.agentName?.toLowerCase() ?? 'agent', agentName: presence.agentName ?? 'Agent', markName: presence.markName ?? presence.agentName ?? '', verb: presence.verb, label: presence.label, live: presence.live, warn: presence.warn });
    return map;
  }, [presences, presence]);
  const isViewDirty = (v: { bindings?: Record<string, unknown> }) => {
    const docBinding = (v.bindings as Record<string, { kind?: string; documentId?: string }> | undefined)?.document;
    return docBinding?.kind === 'live-document' && !!docBinding.documentId && !!snapshot.documents.find(d => d.id === docBinding.documentId)?.dirty;
  };
  const render: TabRender = {
    focused, label: id => title(byId.get(id)!), container,
    icon: id => <Icon name={viewIcon(byId.get(id)!, snapshot)} size={14} stroke={2} />,
    name: id => {
      const v = byId.get(id)!, dirty = isViewDirty(v), items = presenceByView.get(id);
      const base = title(v) + (dirty ? uiText(", unsaved changes") : '');
      if (!items?.length) return base;
      return base + ', ' + (items.length === 1 ? `${items[0]!.agentName} ${items[0]!.verb}` : uiText("{0} Agents active", items.length));
    },
    title: id => {
      const v = byId.get(id)!, dirty = isViewDirty(v), items = presenceByView.get(id);
      return <>
        <Icon name={viewIcon(v, snapshot)} size={14} stroke={2} />
        <TabName name={title(v)} />
        {dirty && <span className="shell-tab-dirty" title={uiText("Unsaved changes")} aria-hidden="true" />}
        {items && items.length === 1 && (
          <span className={'agent-presence' + (items[0]!.live ? ' live' : '') + (items[0]!.warn ? ' warn' : '')} title={items[0]!.label}>
            {items[0]!.markName ? <span className="agent-presence-avatar" aria-hidden="true"><ProviderMark name={items[0]!.markName} size={12} /></span> : <span className="pulse-dot" aria-hidden="true" />}
            <span>{items[0]!.verb}</span>
          </span>
        )}
        {items && items.length > 1 && (
          <span className={'agent-presence multi' + (items.some(p => p.live) ? ' live' : '') + (!items.some(p => p.live) && items.some(p => p.warn) ? ' warn' : '')} title={items.map(p => p.label).join('\n')}>
            <span className="agent-presence-stack" aria-hidden="true">
              {items.slice(0, 3).map((p, idx) => (
                <span key={p.agentKey} className={'agent-presence-avatar' + (p.live ? ' live' : p.warn ? ' warn' : '')} style={{ zIndex: 3 - idx }}><ProviderMark name={p.markName} size={12} /></span>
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
    const openPaths = new Set<string>(), openTitles = new Set<string>();
    for (const v of layout.views) {
      openTitles.add(title(v).trim().toLowerCase());
      const res = boundResource(v, snapshot.resources);
      if (res?.path) openPaths.add(res.path);
      const docBinding = (v.bindings as Record<string, { documentId?: string }> | undefined)?.document;
      if (docBinding?.documentId) { const d = snapshot.documents.find(x => x.id === docBinding.documentId); if (d?.path) openPaths.add(d.path); }
    }
    const out: GhostTabItem[] = [];
    for (const p of collab.previews) {
      if (p.kind !== 'upcoming-view' || !p.title) continue;
      if (p.compositionId && p.compositionId !== layout.compositionId) continue;
      if (p.expectedPath && openPaths.has(p.expectedPath)) continue;
      if (openTitles.has(p.title.trim().toLowerCase())) continue;
      out.push({ previewId: p.previewId, title: p.title, statusText: p.statusText, icon: p.icon, agentName: collab.agentInfo(p.principal).name, onDismiss: () => void collab.clearPreview(p.previewId) });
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

  useWorkspaceCommands({ onCommands, focused, recorded, snapshot, layout, windowMode, process, windows, edits, closeTab, dockBackViews, dockAllBack, popOutViews, moveToCompanion });

  const [agentLayoutUndo, setAgentLayoutUndo] = useState<{ version: number; author: string } | null>(null);
  const prevCompositionRef = useRef<{ id: string; version: number }>({ id: recorded.compositionId, version: recorded.version });
  useEffect(() => {
    const prev = prevCompositionRef.current;
    prevCompositionRef.current = { id: recorded.compositionId, version: recorded.version };
    if (prev.id !== recorded.compositionId) { setAgentLayoutUndo(null); return; }
    if (recorded.version <= prev.version) return;
    const author = recorded.author ?? '';
    const isAgentEdit = Boolean(author && author !== principalId && !author.startsWith('browser:'));
    if (isAgentEdit && allowed('composition.undo') && (recorded as { history?: unknown[] }).history?.length) setAgentLayoutUndo({ version: recorded.version, author });
    else if (agentLayoutUndo && recorded.version !== agentLayoutUndo.version) setAgentLayoutUndo(null);
  }, [recorded.compositionId, recorded.version, recorded.author, principalId]);
  async function undoAgentLayout() {
    const pending = agentLayoutUndo; setAgentLayoutUndo(null);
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
            <div className="unavailable-actions"><button type="button" className="primary" onClick={dockAllBack}>{uiText("Return to main window")}</button></div>
          </div>
        ) : empty ?? <div className="empty"><h2>{uiText("No views in this layout")}</h2><p>{uiText("The saved layout is empty. No view is created automatically.")}</p></div>
      ) : narrow ? (
        <NarrowWorkspaceGroup
          windows={windows} focused={focused} tabs={tabGroup(order, focused)} render={render} canArrange={canArrange}
          actions={{ canRenameTab, commitTabRename, closeTab, selectWindow, show, onPersonMoved, holdView: process?.holdView, addView }}
          onHeader={headerRef('narrow')} container={container}
        />
      ) : draw(alone ?? root)}
      {drag?.dragging && !narrow && <div className="shell-edges" aria-hidden="true">
        {(['left', 'right', 'top', 'bottom'] as Side[]).map(side => <div key={side} className="shell-edge" data-side={side} data-over={drag.target && 'edge' in drag.target && drag.target.edge === side ? '' : undefined} />)}
        {drag.target && 'edge' in drag.target && <div className="shell-edge-preview" data-side={drag.target.edge} />}
      </div>}
      <AnimatePresence>
        {closed && canArrange && <motion.div key={closed.version + closed.label} className="shell-closed" role="status" variants={hudVariants} initial="hidden" animate="visible" exit="exit"><span>{uiText("Closed")} {closed.label}</span><button className="shell-link" onClick={() => void undoClose()}>{uiText("Undo")}</button><button className="shell-quiet" aria-label={uiText("Dismiss")} onClick={() => setClosed(null)}><Icon name="close" size={13} /></button></motion.div>}
        {!closed && agentLayoutUndo && canArrange && <motion.div key={'agent-layout-' + agentLayoutUndo.version} className="shell-closed" role="status" variants={hudVariants} initial="hidden" animate="visible" exit="exit"><span>{uiText("Agent arranged layout")}</span><button className="shell-link" onClick={() => void undoAgentLayout()}>{getLanguage().t.undo}</button><button className="shell-quiet" aria-label={getLanguage().t.dismiss} onClick={() => setAgentLayoutUndo(null)}><Icon name="close" size={13} /></button></motion.div>}
      </AnimatePresence>
      {[...seen.current].filter(id => order.includes(id)).map(id => createPortal(renderWorkspaceViewBody({
        id, view: byId.get(id)!, isVisible: visible.includes(id), snapshot, client, live, layout, process, root,
        focused, principalId, contextTarget, feedbackContextActive, canArrange, edits, ownHeader,
        renderAllowed: rights.current.has(id), onAbout, requestFeedback, openBeside, exploreOn, exploring, runPlace: views.runPlace,
        explore, saveProps, openRef, onNewTerminalOpened: nextId => { onPersonMoved?.(); setOpening(nextId); },
      }), container(id), id))}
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
