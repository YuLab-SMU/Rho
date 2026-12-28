import { uiText } from '../i18n/messages.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PointerSensor, useSensor, useSensors, type DragEndEvent, type DragMoveEvent, type DragStartEvent } from '@dnd-kit/core';
import type { CompositionSummary, WorkspaceSnapshot } from '../../src/browser.js';
import { dockView, groupNode, groupOf, moveGroup, moveTab, moveToEdge, placeView, regions, regionsForViews, viewOrder, type LayoutTree, type Region, type Side } from '../../src/shell-layout.js';
import { openCompanionWindow, screenToClient, WindowCoordinator, type CrossWindowDragItem, type WindowRole } from '../window-coordinator.js';
import { isFileViewId } from '../canvas.js';
import { type Live } from './live.js';
import { title } from './owner.js';
import { askPlot } from '@rho-workspace/plugin-kernel/ui-light';
import { type SessionView, type Language } from '../explore.js';
import { useProcess } from '../process-context.js';
import { type Dragged, type DropTarget, type TabDrag } from './regions.js';
import type { useLayoutEdits } from './layout-edits.js';
import type { Workspace } from './workspace.js';

type Props = Parameters<typeof Workspace>[0];
type Tabs = Extract<Region, { kind: 'tabs' }>;

export function useWorkspaceWindows(
  initialWindowViews: readonly string[] | null, snapshot: WorkspaceSnapshot, windowMode: WindowRole,
  process: ReturnType<typeof useProcess>, live: Live, layout: CompositionSummary,
) {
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
  return {
    setOwnedViews, ownedViewsRef, setSharedViews, sharedViews, stopSharing, movedOut, peersVersion,
    setPeersVersion, setPopupFallback, popupFallback, setRemoteDrag, remoteDrag, coordinatorRef,
    activeOwnedViews, companionPeers, companionViewCount, leasedElsewhere, root, order, byId,
  };
}

type DragOptions = Pick<Props, 'snapshot' | 'onConversation' | 'onDockAllComplete' | 'onRoutedAction'
  | 'onWindowCoordinator' | 'agentTarget' | 'onWindowLayoutChanged' | 'onPersonMoved'> & {
  windows: ReturnType<typeof useWorkspaceWindows>;
  edits: Pick<ReturnType<typeof useLayoutEdits>, 'allowed' | 'tree' | 'treeNow' | 'newId' | 'writeLayout'>;
  layout: CompositionSummary;
  process: ReturnType<typeof useProcess>;
  windowMode: WindowRole;
  effectiveWindowId: string;
  stage: React.RefObject<HTMLDivElement | null>;
  narrow: boolean;
  groups: Tabs[];
  focused: string;
  setMaximized: (id: string | null) => void;
  shown: (group: Tabs) => string;
  show: (id: string) => void;
  notebooks: readonly { id: string }[];
  explore: (viewId: string, path: string, language: Language, script: { dirty: boolean } | null) => void;
  openObject: (language: Language, name: string, notebook?: string) => void;
  showSessionView: (kind: SessionView) => void;
  showCell: (cellId: string, notebook: string | null) => void;
};

export function useWorkspaceDrag({
  windows, edits, snapshot, layout, process, windowMode, effectiveWindowId, stage, narrow, groups,
  focused, setMaximized, shown, show, notebooks, explore, openObject, showSessionView, showCell,
  agentTarget, onConversation, onDockAllComplete, onRoutedAction, onWindowCoordinator, onWindowLayoutChanged, onPersonMoved,
}: DragOptions) {
  const { setOwnedViews, ownedViewsRef, sharedViews, stopSharing, movedOut, setPeersVersion, setPopupFallback,
    setRemoteDrag, remoteDrag, coordinatorRef, activeOwnedViews, root, order, byId } = windows;
  const { allowed, tree, treeNow, newId, writeLayout } = edits;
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
  const actions = { explore, openObject, showCell, showSessionView, onConversation, onRoutedAction, onDockAllComplete, show, hitTestDropTarget, dropDragged };
  const latestWorkspaceOps = useRef(actions);
  latestWorkspaceOps.current = actions;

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
  return {
    dragging, sensors, popOutViews, moveToCompanion, dockBackViews, dockAllBack, onDndStart, onDndMove,
    onDndEnd, onDndCancel, canArrange, drag,
  };
}
