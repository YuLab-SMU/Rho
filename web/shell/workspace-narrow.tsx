import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { uiText } from '../i18n/messages.js';
import { groupNode, groupOf } from '../../src/shell-layout.js';
import { Icon } from '../icons.js';
import { useImeGuard } from '../platform.js';
import { title } from './owner.js';
import { AddButton, Slot, useTabOverflow, type TabRender } from './regions.js';
import { FloatingMenu, MenuItems, under, type MenuPoint } from './menu.js';
import { RollingNumber, springs } from '../ui/index.js';

import type { useWorkspaceWindows } from './workspace-windows.js';

export function NarrowWorkspaceGroup(props: {
  windows: ReturnType<typeof useWorkspaceWindows>;
  focused: string;
  tabs: { tabs: string[]; picker: (id: string) => ReactNode };
  render: TabRender;
  canArrange: boolean;
  actions: {
    canRenameTab: (id: string) => boolean;
    commitTabRename: (id: string, nextTitle: string) => void;
    closeTab: (id: string) => void;
    selectWindow: (id: string) => void;
    show: (id: string) => void;
    onPersonMoved?: () => void;
    holdView?: (id: string) => void;
    addView?: (into: string) => ReactNode;
  };
  onHeader: (el: HTMLDivElement | null) => void;
  container: (id: string) => HTMLDivElement;
}) {
  const { windows, focused, tabs, render, canArrange, actions, onHeader, container } = props;
  const { root, order, byId } = windows;
  const { canRenameTab, commitTabRename, closeTab, selectWindow, show, onPersonMoved, holdView, addView } = actions;
  if (!root) return null;
  const tabId = useId(), listRef = useRef<HTMLDivElement>(null), moreBtn = useRef<HTMLButtonElement>(null), editInput = useRef<HTMLInputElement | null>(null), cancelled = useRef(false);
  const [moreAt, setMoreAt] = useState<MenuPoint | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const renameIme = useImeGuard();
  const overflow = useTabOverflow(listRef, focused, true);

  function startRename(id: string) {
    if (!canArrange || !canRenameTab(id)) return;
    cancelled.current = false;
    editInput.current = null;
    setDraft(title(byId.get(id)!));
    setEditingId(id);
  }
  function commitRename(id: string) {
    const value = draft.trim();
    setEditingId(null);
    editInput.current = null;
    if (value) commitTabRename(id, value);
  }
  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (editingId) return;
    const index = tabs.tabs.indexOf(focused), count = tabs.tabs.length;
    const next = { ArrowRight: (index + 1) % count, ArrowLeft: (index - 1 + count) % count, Home: 0, End: count - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault(); selectWindow(tabs.tabs[next]); event.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus();
  }

  return (
    <section className="shell-group">
      <div className="shell-tabbar shell-tabbar-narrow"><div className="shell-tabstrip shell-tabstrip-narrow"><div ref={listRef} className="shell-tabs" role="tablist" aria-label={uiText("Views")} onKeyDown={move}>
        {tabs.tabs.map((id, i) => {
          const renamable = canArrange && canRenameTab(id), editing = editingId === id;
          return <div key={id} className="shell-tab" data-view-id={id} data-closable={canArrange && !editing ? '' : undefined}>
            {editing ? <div className="shell-tab-editing" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
              <input ref={el => { if (el && editInput.current !== el) { editInput.current = el; el.focus(); el.select(); } }} className="shell-tab-input" style={{ width: Math.min(176, Math.max(76, draft.length * 8 + 18)) }}
                value={draft} maxLength={60} aria-label={(uiText("Rename") + " ") + title(byId.get(id)!)}
                onChange={e => setDraft(e.target.value)}
                onCompositionStart={renameIme.onCompositionStart} onCompositionEnd={renameIme.onCompositionEnd}
                onBlur={() => { renameIme.onBlur(); if (!cancelled.current) commitRename(id); else cancelled.current = false; }}
                onKeyDown={e => {
                  e.stopPropagation();
                  if (renameIme.isBlocked(e)) return;
                  if (e.key === 'Enter') { e.preventDefault(); commitRename(id); }
                  else if (renameIme.isEscape(e)) { e.preventDefault(); cancelled.current = true; setEditingId(null); editInput.current = null; requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()); }
                }} />
            </div> : <>
              <button aria-label={render.name?.(id) ?? title(byId.get(id)!)} title={title(byId.get(id)!) + (renamable ? (" " + uiText("· Double-click to rename")) : '')} id={tabId + i} role="tab" aria-selected={id === focused} aria-controls={tabId + 'panel'} tabIndex={id === focused ? 0 : -1} aria-keyshortcuts={canArrange ? uiText("Delete") : undefined} onClick={() => { if (id !== focused) onPersonMoved?.(); holdView?.(id); show(id); }}
                onDoubleClick={renamable ? event => { event.preventDefault(); event.stopPropagation(); show(id); startRename(id); } : undefined}
                onKeyDown={event => { if (event.key === 'F2' && renamable) { event.preventDefault(); startRename(id); } else if (event.key === 'Delete' && canArrange) { event.preventDefault(); closeTab(id); } }}>{render.title(id)}</button>
              {tabs.picker(id)}
              {canArrange && id === focused && <button className="shell-tab-close" tabIndex={-1} aria-hidden="true" title={(uiText("Close") + " ") + title(byId.get(id)!)} onClick={() => closeTab(id)}><Icon name="close" size={12} stroke={2} /></button>}
              {id === focused && <motion.span layoutId="rho-shell-tab-bar-narrow" className="shell-tab-indicator" transition={springs.pill} aria-hidden="true" />}
            </>}
          </div>;
        })}
      </div>
      {order.length > 1 && (overflow || order.length > 4) && <button ref={moreBtn} className="shell-tab-more" aria-label={(uiText("All") + " ") + order.length + (" " + uiText("tabs"))} title={uiText("Switch tab (") + order.length + ')'} aria-haspopup="menu" aria-expanded={!!moreAt}
        onClick={event => setMoreAt(moreAt ? null : under(event.currentTarget))}><RollingNumber value={order.length} /><Icon name="chevron" size={11} /></button>}
      {canArrange && addView && <AddButton name={uiText("Views")} content={() => addView(groupNode(groupOf(root, focused)?.id ?? root.id))} />}</div></div>
      {moreAt && <FloatingMenu at={moreAt} anchor={moreBtn.current} label={uiText("All tabs")} onClose={refocus => { setMoreAt(null); if (refocus) moreBtn.current?.focus(); }}>
        <MenuItems items={order.map(id => ({ id: 'ntab-' + id, label: title(byId.get(id)!), icon: id === focused ? 'check' : 'file', run: () => { if (id !== focused) onPersonMoved?.(); holdView?.(id); show(id); } }))} />
      </FloatingMenu>}
      <div className="shell-header-slot shell-header-narrow" ref={onHeader} />
      {focused && <Slot key={focused} container={container(focused)} id={tabId + 'panel'} labelledBy={tabId + tabs.tabs.indexOf(focused)} />}
    </section>
  );
}
