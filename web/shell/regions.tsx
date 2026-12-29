import { uiText } from '../i18n/messages.js';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { motion } from 'motion/react';
import { resize, type Region, type Side } from '../../src/shell-layout.js';
import { Icon } from '../icons.js';
import { useImeGuard } from '../platform.js';
import { RollingNumber, springs } from '../ui/index.js';
import { leavePane } from './studio-motion.js';
import { FloatingMenu, MenuItems, under, type MenuItem, type MenuPoint } from './menu.js';

type Tabs = Extract<Region, { kind: 'tabs' }>;
// `name` is the tab's accessible name where its drawn title is laid out in parts.
export interface TabRender { picker?: (id: string) => ReactNode; focused?: string; title: (id: string) => ReactNode; icon?: (id: string) => ReactNode; label: (id: string) => string; name?: (id: string) => string; container: (id: string) => HTMLElement }
// What the person can do with a group's tabs besides choosing one: close a tab, open its menu,
// rename a tab in place, add a view into the group, maximize the group, and move the whole group by its empty strip.
export interface TabTools { close?: (id: string) => void; rename?: (id: string, nextTitle: string) => void; canRename?: (id: string) => boolean; menu?: (id: string) => MenuItem[]; add?: () => ReactNode; movable?: boolean; maximized?: boolean; onMaximize?: () => void; popOut?: (id: string) => void; popOutLabel?: string; dockBack?: (id: string) => void }
export interface GhostTabItem {
  previewId: string;
  title: string;
  statusText?: string;
  icon?: 'chart' | 'table' | 'file' | 'code';
  agentName: string;
  onDismiss?: () => void;
}
// Where a dragged tab or group would go: among a group's tabs (before one, or last), into the
// group, into a pane of its own on one side of it, or along one side of the whole page.
export type DropTarget = { group: string; zone: 'tab'; before: string | null } | { group: string; zone: 'center' | Side } | { edge: Side };
export type Dragged = { kind: 'view' | 'group'; id: string };
export interface TabDrag { dragging: Dragged | null; target: DropTarget | null }
export const groupOfTarget = (target: DropTarget | null) => target && 'group' in target ? target.group : null;

// Where an owner view's element is attached while it shows. The element itself lives for
// as long as the view is in the layout, so moving it between groups, splits and the narrow
// surface never remounts an editor or a grid; while hidden it is outside the document.
// When both old and new slots are connected in the same Document, atomic moveBefore moves
// the live host through a transient connected dock during the synchronous React commit so
// iframes, focus, IME composition, scroll and CodeMirror buffers stay intact without reload.
// Unclaimed parked containers (real tab switch, hide or close) detach on the next microtask.
const carried = new WeakMap<HTMLElement, HTMLElement>();
const docks = new WeakMap<Document, HTMLDivElement>();
const parked = new Set<HTMLElement>();
const savedScrolls = new WeakMap<HTMLElement, Array<{ el: HTMLElement; top: number; left: number }>>();
const SCROLL_SELECTOR = '[data-scroll-region], .rho-md, .ag-body-viewport, .cm-scroller, .rho-pdf-scroll';
let dockFlushScheduled = false;

type MoveBeforeParent = HTMLElement & { moveBefore(node: Node, child: Node | null): void };
function canMoveBefore(target: HTMLElement, element: HTMLElement): target is MoveBeforeParent {
  return typeof (target as Partial<MoveBeforeParent>).moveBefore === 'function'
    && target.isConnected
    && element.isConnected
    && target.ownerDocument === element.ownerDocument
    && target.getRootNode() === element.getRootNode()
    && target !== element
    && !element.contains(target);
}
function getMoveDock(doc: Document): HTMLDivElement | null {
  if (!doc.body) return null;
  let dock = docks.get(doc);
  if (!dock) {
    dock = doc.createElement('div');
    dock.dataset.rhoMoveDock = '';
    dock.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;overflow:hidden;pointer-events:none;opacity:0;';
    docks.set(doc, dock);
  }
  if (!dock.isConnected) doc.body.appendChild(dock);
  return dock;
}
function tidyDock(doc: Document | null) {
  const dock = doc ? docks.get(doc) : undefined;
  if (dock && dock.isConnected && !dock.childElementCount) dock.remove();
}
function scheduleDockCleanup() {
  if (dockFlushScheduled) return;
  dockFlushScheduled = true;
  queueMicrotask(() => {
    dockFlushScheduled = false;
    for (const element of parked) {
      parked.delete(element);
      const doc = element.ownerDocument;
      const dock = doc ? docks.get(doc) : undefined;
      if (dock && element.parentElement === dock) dock.removeChild(element);
      tidyDock(doc);
    }
  });
}
function captureScrolls(root: HTMLElement) {
  const list: Array<{ el: HTMLElement; top: number; left: number }> = [];
  const record = (el: HTMLElement) => {
    if (el.scrollTop || el.scrollLeft) list.push({ el, top: el.scrollTop, left: el.scrollLeft });
  };
  record(root);
  for (const el of root.querySelectorAll<HTMLElement>(SCROLL_SELECTOR)) record(el);
  if (list.length) {
    savedScrolls.set(root, list);
    queueMicrotask(() => savedScrolls.delete(root));
  }
}
function restoreScrolls(root: HTMLElement) {
  const list = savedScrolls.get(root);
  savedScrolls.delete(root);
  if (!list) return;
  for (const { el, top, left } of list) {
    if (!root.contains(el)) continue;
    el.scrollTop = top;
    el.scrollLeft = left;
  }
}
function moveInto(target: HTMLElement, element: HTMLElement): boolean {
  if (canMoveBefore(target, element)) {
    try {
      target.moveBefore(element, null);
      return true;
    } catch {
      // Fall back to standard DOM append when preconditions fail at runtime.
    }
  }
  target.appendChild(element);
  return false;
}

export function place(element: HTMLElement, target: HTMLElement) {
  const active = document.activeElement, focused = active instanceof HTMLElement && element.contains(active) ? active : carried.get(element);
  carried.delete(element);
  parked.delete(element);
  let atomic = false;
  if (element.parentElement !== target) atomic = moveInto(target, element);
  tidyDock(target.ownerDocument);
  if (!atomic) restoreScrolls(element);
  else savedScrolls.delete(element);
  // A tab or another input may already own the next keystroke.
  if (focused && element.contains(focused) && document.activeElement === document.body) focused.focus({ preventScroll: true });
}
export function unplace(element: HTMLElement, from: HTMLElement, preserveAcrossCommit = false) {
  if (element.parentElement !== from) return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && element.contains(active)) {
    carried.set(element, active);
    // Carry focus through this move only, never through a later tab switch.
    queueMicrotask(() => carried.delete(element));
  }
  if (preserveAcrossCommit && element.isConnected && from.isConnected) {
    const doc = element.ownerDocument;
    if (typeof (doc.body as Partial<MoveBeforeParent> | null)?.moveBefore === 'function') {
      const dock = getMoveDock(doc);
      if (dock && canMoveBefore(dock, element)) {
        try {
          dock.moveBefore(element, null);
          parked.add(element);
          scheduleDockCleanup();
          return;
        } catch {
          tidyDock(doc);
        }
      }
    }
    captureScrolls(element);
  }
  from.removeChild(element);
}
export function Slot({ container, id, labelledBy, role = 'tabpanel' }: { container: HTMLElement; id: string; labelledBy: string; role?: 'group' | 'tabpanel' }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const slot = ref.current!; place(container, slot);
    return () => { leavePane(container, slot); unplace(container, slot, true); };
  }, [container]);
  return <div ref={ref} id={id} className="shell-panel" role={role} aria-labelledby={labelledBy} />;
}

// A tab list that scrolls says which side has more and keeps the selected tab in sight.
export function useTabOverflow(ref: RefObject<HTMLElement | null>, selected: string, shown = true) {
  const [overflowing, setOverflowing] = useState(false);
  useLayoutEffect(() => {
    const list = ref.current; if (!list) return;
    let raf = 0;
    const measure = () => {
      const start = list.scrollLeft > 2, end = list.scrollLeft + list.clientWidth < list.scrollWidth - 2;
      if (start || end) list.dataset.overflow = start && end ? 'both' : start ? 'start' : 'end'; else delete list.dataset.overflow;
      setOverflowing(start || end);
    };
    // Opening a side panel can push the current filename out of view without a tab
    // change. Only move this strip on selection or resize, never the parent page.
    const reveal = () => {
      const tab = list.querySelector('[aria-selected="true"]')?.closest('.shell-tab');
      if (!tab || !list.clientWidth) return;
      const item = tab.getBoundingClientRect(), area = list.getBoundingClientRect();
      if (item.left < area.left || item.width > area.width) list.scrollLeft += item.left - area.left;
      else if (item.right > area.right) list.scrollLeft += item.right - area.right;
    };
    const update = () => {
      reveal();
      measure();
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };
    update();
    const resized = new ResizeObserver(update), changed = new MutationObserver(update);
    resized.observe(list); changed.observe(list, { childList: true, subtree: true, characterData: true });
    list.addEventListener('scroll', measure, { passive: true });
    const settleTimer = setTimeout(measure, 240);
    return () => { cancelAnimationFrame(raf); clearTimeout(settleTimer); resized.disconnect(); changed.disconnect(); list.removeEventListener('scroll', measure); };
  }, [ref, shown, selected]);
  return overflowing;
}

function armLayoutDrag(event: PointerEvent<HTMLElement>) {
  if (event.button !== 0 || typeof document === 'undefined') return;
  if (document.body.dataset.draggingLayout !== 'active') {
    document.body.dataset.draggingLayout = 'arming';
  }
  const clear = () => {
    if (document.body.dataset.draggingLayout === 'arming') {
      delete document.body.dataset.draggingLayout;
    }
    window.removeEventListener('pointerup', clear, true);
    window.removeEventListener('pointercancel', clear, true);
    window.removeEventListener('blur', clear);
  };
  window.addEventListener('pointerup', clear, true);
  window.addEventListener('pointercancel', clear, true);
  window.addEventListener('blur', clear);
}

function DraggableTab({
  id,
  groupId,
  index,
  base,
  selected,
  editing,
  renamable,
  draft,
  setDraft,
  editInput,
  cancelled,
  list,
  dragging,
  dropBefore,
  makeRoom,
  canDrag,
  render,
  tools,
  onSelect,
  startRename,
  commitRename,
  tabKey,
  tabMenu,
}: {
  id: string;
  groupId: string;
  index: number;
  base: string;
  selected: boolean;
  editing: boolean;
  renamable: boolean;
  draft: string;
  setDraft: (v: string) => void;
  editInput: RefObject<HTMLInputElement | null>;
  cancelled: RefObject<boolean>;
  list: RefObject<HTMLDivElement | null>;
  dragging: boolean;
  dropBefore: boolean;
  makeRoom: boolean;
  canDrag: boolean;
  render: TabRender;
  tools?: TabTools;
  onSelect: (id: string) => void;
  startRename: (id: string) => void;
  commitRename: (id: string) => void;
  tabKey: (event: KeyboardEvent<HTMLButtonElement>, id: string) => void;
  tabMenu: (event: MouseEvent<HTMLButtonElement>, id: string) => void;
}) {
  const renameIme = useImeGuard();
  const draggable = canDrag && !editing;
  const { setNodeRef, listeners } = useDraggable({
    id: 'view:' + id,
    data: { kind: 'view', id } satisfies Dragged,
    disabled: !draggable,
  });
  const dragListeners = draggable && listeners ? {
    ...listeners,
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      armLayoutDrag(event);
      (listeners.onPointerDown as ((e: PointerEvent<HTMLButtonElement>) => void) | undefined)?.(event);
    },
  } : {};

  return (
    <div
      ref={setNodeRef}
      className={'shell-tab' + (makeRoom ? ' is-making-room' : '')}
      data-view-id={id}
      data-draggable={draggable ? '' : undefined}
      data-dragging={dragging ? '' : undefined}
      data-drop={dropBefore ? 'before' : undefined}
      data-closable={tools?.close && !editing ? '' : undefined}
    >
      {editing ? (
        <div className="shell-tab-editing" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
          {render.icon?.(id)}
          <input
            ref={el => { if (el && editInput.current !== el) { editInput.current = el; el.focus(); el.select(); } }}
            className="shell-tab-input"
            style={{ '--chars': Math.max(6, draft.length) } as CSSProperties}
            value={draft}
            maxLength={60}
            aria-label={(uiText("Rename") + " ") + render.label(id)}
            onChange={e => setDraft(e.target.value)}
            onCompositionStart={renameIme.onCompositionStart}
            onCompositionEnd={renameIme.onCompositionEnd}
            onBlur={() => { renameIme.onBlur(); if (!cancelled.current) commitRename(id); else cancelled.current = false; }}
            onKeyDown={e => {
              e.stopPropagation();
              if (renameIme.isBlocked(e)) return;
              if (e.key === 'Enter') { e.preventDefault(); commitRename(id); }
              else if (renameIme.isEscape(e)) { e.preventDefault(); cancelled.current = true; editInput.current = null; commitRename(''); requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()); }
            }}
          />
        </div>
      ) : (
        <>
          <button
            id={base + '-tab-' + index}
            role="tab"
            aria-selected={selected}
            aria-controls={base + '-panel'}
            tabIndex={selected ? 0 : -1}
            title={render.label(id) + (draggable ? ' · Drag to move or split' : '') + (renamable ? (" " + uiText("· Double-click to rename")) : '')}
            aria-label={render.name?.(id)}
            onClick={() => onSelect(id)}
            onDoubleClick={renamable ? event => { event.preventDefault(); event.stopPropagation(); onSelect(id); startRename(id); } : undefined}
            onKeyDown={event => tabKey(event, id)}
            onContextMenu={event => tabMenu(event, id)}
            aria-keyshortcuts={tools?.close ? uiText("Delete") : undefined}
            onMouseDown={event => { if (event.button === 1 && tools?.close) event.preventDefault(); }}
            onAuxClick={event => { if (event.button === 1 && tools?.close) { event.preventDefault(); tools.close(id); } }}
            {...dragListeners}
          >
            {render.title(id)}
          </button>
          {render.picker?.(id)}
          {tools?.close && selected && (
            <button
              className="shell-tab-close"
              tabIndex={-1}
              aria-hidden="true"
              title={(uiText("Close") + " ") + render.label(id)}
              onPointerDown={e => e.stopPropagation()}
              onClick={() => tools.close!(id)}
            >
              <Icon name="close" size={12} stroke={2} />
            </button>
          )}
          {selected && !dragging && (
            <motion.span
              layoutId={'rho-shell-tab-bar-' + groupId}
              className="shell-tab-indicator"
              transition={springs.pill}
              aria-hidden="true"
            />
          )}
        </>
      )}
    </div>
  );
}

function DraggableGroupFill({
  groupId,
  movable,
  maximized,
  onMaximize,
}: {
  groupId: string;
  movable: boolean;
  maximized?: boolean;
  onMaximize?: () => void;
}) {
  const { setNodeRef, listeners } = useDraggable({
    id: 'group:' + groupId,
    data: { kind: 'group', id: groupId } satisfies Dragged,
    disabled: !movable,
  });
  const dragListeners = movable && listeners ? {
    ...listeners,
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      armLayoutDrag(event);
      (listeners.onPointerDown as ((e: PointerEvent<HTMLDivElement>) => void) | undefined)?.(event);
    },
  } : {};
  return (
    <div
      ref={setNodeRef}
      className="shell-tabs-fill"
      aria-hidden="true"
      data-movable={movable ? '' : undefined}
      title={movable ? uiText("Drag to move these views together. Double-click to maximize.") : maximized ? uiText("Double-click to show every group") : undefined}
      onDoubleClick={() => (movable || maximized) && onMaximize?.()}
      {...dragListeners}
    />
  );
}

// A tab group: arrows, Home and End move the selection and focus together (WAI-ARIA tabs);
// Delete closes the tab with focus, and the context menu key or Shift+F10 opens its menu. The
// tab shown has a close button; any tab closes from its menu or with a middle click, so a click
// meant to show a tab never lands on a close button.
export function TabGroup({ group, name, selected, onSelect, onHeader, render, drag, tools, ghostTabs }: { group: Tabs; name: string; selected: string; onSelect: (id: string) => void; onHeader: (element: HTMLDivElement | null) => void; render: TabRender; drag?: TabDrag; tools?: TabTools; ghostTabs?: readonly GhostTabItem[] }) {
  const list = useRef<HTMLDivElement>(null), moreButton = useRef<HTMLButtonElement>(null), paneMenuButton = useRef<HTMLButtonElement>(null), editInput = useRef<HTMLInputElement | null>(null), cancelled = useRef(false);
  const [menu, setMenu] = useState<{ id: string; at: MenuPoint; from: HTMLElement } | null>(null);
  const [moreAt, setMoreAt] = useState<MenuPoint | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const overflowing = useTabOverflow(list, selected);
  const base = 'shell-' + group.id.replace(/[^A-Za-z0-9_-]/g, '_'), index = Math.max(0, group.views.indexOf(selected));
  const tabElements = () => [...(list.current?.querySelectorAll<HTMLElement>('[role=tab]') ?? [])];
  const isRenamable = (id: string) => !!tools?.rename && (tools.canRename?.(id) ?? true);
  function startRename(id: string) {
    if (!isRenamable(id)) return;
    cancelled.current = false;
    editInput.current = null;
    setDraft(render.label(id));
    setEditingId(id);
  }
  function commitRename(id: string) {
    const value = draft.trim();
    setEditingId(null);
    editInput.current = null;
    if (id && value && value !== render.label(id)) tools?.rename?.(id, value);
  }
  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (editingId) return;
    const count = group.views.length;
    const next = { ArrowRight: (index + 1) % count, ArrowLeft: (index - 1 + count) % count, Home: 0, End: count - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault(); onSelect(group.views[next]);
    tabElements()[next]?.focus();
  }
  function tabKey(event: KeyboardEvent<HTMLButtonElement>, id: string) {
    if (event.key === 'F2' && isRenamable(id)) { event.preventDefault(); startRename(id); }
    else if (event.key === 'Delete' && tools?.close) { event.preventDefault(); tools.close(id); }
    else if ((event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) && tools?.menu) { event.preventDefault(); setMenu({ id, at: under(event.currentTarget), from: event.currentTarget }); }
  }
  function tabMenu(event: MouseEvent<HTMLButtonElement>, id: string) {
    if (!tools?.menu) return;
    event.preventDefault(); setMenu({ id, at: { x: event.clientX, y: event.clientY }, from: event.currentTarget });
  }
  const closeMenu = (refocus: boolean) => { const from = menu?.from; setMenu(null); if (refocus && from?.isConnected) from.focus(); };
  // A group cannot be dropped on itself.
  const self = drag?.dragging?.kind === 'group' && drag.dragging.id === group.id;
  const here = drag?.target && 'group' in drag.target && drag.target.group === group.id ? drag.target : null;
  const draggingView = drag?.dragging?.kind === 'view' ? drag.dragging.id : null;
  const dropBeforeIdx = here?.zone === 'tab' && here.before ? group.views.indexOf(here.before) : -1;
  // The strip beside the tabs carries the whole group: drag it to move the group, double-click
  // it to maximize the group or bring the others back.
  const movable = !!drag && !!tools?.movable;
  const tabDraggable = !!drag && (group.views.length > 1 || movable || !!tools?.popOut || !!tools?.dockBack);
  return <section className="shell-group" data-group={group.id} data-focused={render.focused === selected || undefined} data-dragging={self ? '' : undefined} data-maximized={tools?.maximized ? '' : undefined}>
    <div className="shell-tabbar">
      <div className="shell-tabstrip" data-tabstrip-group={group.id} style={{ '--tabs': group.views.length } as CSSProperties} data-drop={here?.zone === 'tab' && here.before === null ? 'end' : undefined}>
        <div
          ref={list}
          className="shell-tabs"
          role="tablist"
          aria-label={name}
          onKeyDown={move}
          onWheel={event => {
            const el = list.current;
            if (el && el.scrollWidth > el.clientWidth + 2 && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
              el.scrollLeft += event.deltaY;
            }
          }}
        >
          {group.views.map((id, i) => (
            <DraggableTab
              key={id}
              id={id}
              groupId={group.id}
              index={i}
              base={base}
              selected={id === selected}
              editing={editingId === id}
              renamable={isRenamable(id)}
              draft={draft}
              setDraft={setDraft}
              editInput={editInput}
              cancelled={cancelled}
              list={list}
              dragging={draggingView === id}
              dropBefore={here?.zone === 'tab' && here.before === id}
              makeRoom={dropBeforeIdx >= 0 && i >= dropBeforeIdx && draggingView !== id}
              canDrag={tabDraggable}
              render={render}
              tools={tools}
              onSelect={onSelect}
              startRename={startRename}
              commitRename={commitRename}
              tabKey={tabKey}
              tabMenu={tabMenu}
            />
          ))}
        </div>
        {group.views.length > 1 && (overflowing || group.views.length > 4) && <button ref={moreButton} className="shell-tab-more" aria-label={(uiText("All") + " ") + group.views.length + (" " + uiText("tabs in") + " ") + name} title={uiText("Switch tab (") + group.views.length + ')'} aria-haspopup="menu" aria-expanded={!!moreAt}
          onClick={event => setMoreAt(moreAt ? null : under(event.currentTarget))}><RollingNumber value={group.views.length} /><Icon name="chevron" size={11} /></button>}
        {ghostTabs && ghostTabs.map(g => (
          <div
            key={'ghost-' + g.previewId}
            className="shell-tab-ghost"
            title={uiText("{0} plans to open {1}{2}", g.agentName, g.title, g.statusText ? ` · ${g.statusText}` : '')}
          >
            <Icon name={g.icon === 'chart' ? 'chart' : g.icon === 'table' ? 'table' : g.icon === 'code' ? 'code' : 'spark'} size={13} stroke={1.9} />
            <span>{g.title}</span>
            {g.statusText && <small>{g.statusText}</small>}
            {g.onDismiss && (
              <button
                type="button"
                className="shell-tab-ghost-dismiss"
                aria-label={(uiText("Dismiss planned tab") + " ") + g.title}
                title={uiText("Dismiss preview")}
                onClick={g.onDismiss}
              >
                <Icon name="close" size={11} stroke={2} />
              </button>
            )}
          </div>
        ))}
        {tools?.add && <AddButton name={name} content={tools.add} />}
        <DraggableGroupFill groupId={group.id} movable={movable} maximized={tools?.maximized} onMaximize={tools?.onMaximize} />
      </div>
      <div className="shell-pane-actions">
        {tools?.dockBack && selected && <button className="shell-pane-action" aria-label={(uiText("Dock") + " ") + render.label(selected) + (" " + uiText("back to main window"))} title={uiText("Dock back to main window")} onClick={() => tools.dockBack!(selected)}><Icon name="dock-back" size={14} /></button>}
        {!tools?.dockBack && tools?.popOut && selected && <button className="shell-pane-action" aria-label={(uiText("Pop out") + " ") + render.label(selected) + (" " + uiText("to new window"))} title={tools.popOutLabel ?? uiText("Pop out to new window")} onClick={() => tools.popOut!(selected)}><Icon name="pop-out" size={14} /></button>}
        {tools?.menu && selected && <button ref={paneMenuButton} className="shell-pane-action" aria-label={(uiText("Split or arrange") + " ") + name} title={uiText("Split pane or manage tabs")} aria-haspopup="menu" aria-expanded={menu?.from === paneMenuButton.current}
          onClick={event => setMenu(menu?.from === event.currentTarget ? null : { id: selected, at: under(event.currentTarget), from: event.currentTarget })}><Icon name="layout" size={14} /></button>}
        {tools?.onMaximize && (tools.movable || tools.maximized) && (tools.maximized
          ? <button className="shell-restore" title={uiText("Show every group again")} onClick={tools.onMaximize}><Icon name="restore" size={14} />{uiText("Restore")}</button>
          : <button className="shell-pane-action" aria-label={(uiText("Maximize") + " ") + name} title={uiText("Maximize this pane")} onClick={tools.onMaximize}><Icon name="fit" size={14} /></button>)}
      </div>
    </div>
    <div className="shell-header-slot" ref={onHeader} />
    <div className="shell-body" data-body-group={group.id}>
      <Slot key={selected} container={render.container(selected)} id={base + '-panel'} labelledBy={base + '-tab-' + index} />
      {drag?.dragging && !self && <div className="shell-drop" data-zone={here && here.zone !== 'tab' ? here.zone : undefined} aria-hidden="true"><div className="shell-drop-preview" /></div>}
    </div>
    {menu && tools?.menu && <FloatingMenu at={menu.at} anchor={menu.from} label={render.label(menu.id)} onClose={closeMenu}><MenuItems items={[...(isRenamable(menu.id) ? [{ id: 'rename', label: uiText("Rename"), icon: 'pencil' as const, keys: 'F2', run: () => { onSelect(menu.id); startRename(menu.id); } }] : []), ...tools.menu(menu.id)]} /></FloatingMenu>}
    {moreAt && <FloatingMenu at={moreAt} anchor={moreButton.current} label={(uiText("Tabs in") + " ") + name} onClose={refocus => { setMoreAt(null); if (refocus) moreButton.current?.focus(); }}>
      <MenuItems items={group.views.map(id => ({ id: 'tab-' + id, label: render.label(id), icon: id === selected ? 'check' : 'file', run: () => onSelect(id) }))} />
    </FloatingMenu>}
  </section>;
}

// The + after a group's tabs: what can be put into that group, in a menu over the page.
export function AddButton({ name, content }: { name: string; content: () => ReactNode }) {
  const button = useRef<HTMLButtonElement>(null), [at, setAt] = useState<MenuPoint | null>(null);
  return <>
    <button ref={button} className="shell-tab-add" aria-label={(uiText("Add a view to") + " ") + name} title={uiText("Add a view here")} aria-haspopup="dialog" aria-expanded={!!at}
      onClick={event => setAt(at ? null : under(event.currentTarget))}><Icon name="plus" size={15} stroke={1.8} /></button>
    {at && <FloatingMenu at={at} anchor={button.current} label={(uiText("Add a view to") + " ") + name} role="dialog" className="add-into" onClose={refocus => { setAt(null); if (refocus) button.current?.focus(); }}>{content()}</FloatingMenu>}
  </>;
}

// A split: children share the axis by weight; each divider is a focusable window splitter.
export function Split({ region, weights, onResize, label, children }: { region: Extract<Region, { kind: 'split' }>; weights: number[]; onResize: (weights: number[]) => void; label: (index: number) => string; children: ReactNode[] }) {
  const box = useRef<HTMLDivElement>(null), row = region.axis === 'horizontal';
  const raw = children.map((_, i) => { const w = weights[i]; return typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : 1; });
  const sum = raw.reduce((a, b) => a + b, 0) || children.length || 1;
  const normalized = raw.map(w => w / sum);
  const keys = row ? { less: 'ArrowLeft', more: 'ArrowRight' } : { less: 'ArrowUp', more: 'ArrowDown' };
  function key(i: number, event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === keys.less ? -0.05 : event.key === keys.more ? 0.05 : event.key === 'Home' ? -1 : event.key === 'End' ? 1 : 0;
    if (!step) return;
    event.preventDefault(); onResize(resize(normalized, i, step));
  }
  function drag(i: number, event: PointerEvent<HTMLDivElement>) {
    const element = box.current; if (!element) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.dataset.resizing = row ? 'col' : 'row';
    const size = row ? element.clientWidth : element.clientHeight, start = row ? event.clientX : event.clientY, from = normalized;
    const moveTo = (e: globalThis.PointerEvent) => onResize(resize(from, i, ((row ? e.clientX : e.clientY) - start) / size));
    const target = event.currentTarget;
    const stop = () => {
      target.removeEventListener('pointermove', moveTo);
      target.removeEventListener('pointerup', stop);
      target.removeEventListener('pointercancel', stop);
      window.removeEventListener('blur', stop);
      delete document.body.dataset.resizing;
    };
    target.addEventListener('pointermove', moveTo);
    target.addEventListener('pointerup', stop);
    target.addEventListener('pointercancel', stop);
    window.addEventListener('blur', stop);
  }
  const parts: ReactNode[] = [];
  children.forEach((child, i) => {
    if (i) {
      const before = normalized.slice(0, i).reduce((a, b) => a + b, 0);
      parts.push(<div key={'divider-' + i} className="shell-divider" role="separator" tabIndex={0} aria-orientation={row ? 'vertical' : 'horizontal'} aria-label={label(i)}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(before * 100)} onKeyDown={e => key(i - 1, e)} onPointerDown={e => drag(i - 1, e)} />);
    }
    parts.push(<div key={'pane-' + i} className="shell-pane" style={{ flex: `${normalized[i] * children.length} 1 0` }}>{child}</div>);
  });
  return <div ref={box} className="shell-split" data-axis={region.axis} data-split={region.id}>{parts}</div>;
}
