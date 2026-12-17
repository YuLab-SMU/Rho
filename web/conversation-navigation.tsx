import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { processConversation } from './canvas.js';
import { conversationAncestors, conversationTree, type ConversationTreeNode } from './conversation-tree.js';
import { ProviderMark } from './brand-marks.js';
import { Icon } from './icons.js';
import { when } from './home.js';
import { useImeGuard } from './platform.js';
import type { SessionRow } from './project.js';
import './conversation-navigation.css';

// Limit main conversation groups; descendants stay with their parents.
export const sessionRows = 8;
// How long ago a task last moved, short enough to sit beside its title: 11m, 3h, 2d, then the
// date. The row's tooltip has the time whole.
export function shortWhen(iso: string, now = new Date()) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const minutes = Math.max(0, Math.round((now.getTime() - at.getTime()) / 60000));
  return minutes < 1 ? 'now' : minutes < 60 ? minutes + 'm' : minutes < 24 * 60 ? Math.round(minutes / 60) + 'h' : minutes < 7 * 24 * 60 ? Math.round(minutes / 1440) + 'd'
    : at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(at.getFullYear() === now.getFullYear() ? {} : { year: '2-digit' }) });
}

function readIds(key: string): string[] {
  try { const value = JSON.parse(sessionStorage.getItem(key) ?? '[]'); return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []; }
  catch { return []; }
}
function saveIds(key: string, ids: string[]) { try { sessionStorage.setItem(key, JSON.stringify(ids)); } catch {} }

// Native nested lists and disclosure buttons keep keyboard access without imposing a custom ARIA tree.
export function ConversationNavigation({ projectId, sessions, current, talking, onOpen, onRename, onClose, onAll }: {
  projectId: string; sessions: SessionRow[]; current: string; talking: string | null;
  onOpen: (id: string) => void; onClose?: (id: string) => void; onRename?: (conversationId: string, title: string) => void; onAll: () => void;
}) {
  const storageKey = 'rho.conversations.collapsed.v1:' + projectId;
  const closedKey = 'rho.conversations.closed.v1:' + projectId;
  const [closed, setClosed] = useState(() => ({ key: closedKey, ids: readIds(closedKey) }));
  const closedIds = closed.key === closedKey ? closed.ids : readIds(closedKey);
  const [folded, setFolded] = useState(() => ({ key: storageKey, ids: readIds(storageKey) }));
  const [editing, setEditing] = useState<{ id: string; draft: string } | null>(null);
  const input = useRef<HTMLInputElement | null>(null), cancelled = useRef(false), finishing = useRef(false);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const ime = useImeGuard();
  const roots = useMemo(() => conversationTree(sessions, new Set(closedIds)), [sessions, closedIds]);
  const allButton = useRef<HTMLButtonElement | null>(null);
  const relationships = sessions.map(s => s.id + ':' + (s.parentId ?? '')).sort().join('|');
  const currentId = current.startsWith('studio:') ? current.slice('studio:'.length) : '';
  const containsCurrent = (node: ConversationTreeNode<SessionRow>): boolean => node.item.id === currentId || node.item.id === talking || node.children.some(containsCurrent);
  const shown = roots.filter((node, index) => index < sessionRows || containsCurrent(node));
  const collapsed = folded.key === storageKey ? folded.ids : readIds(storageKey);
  useEffect(() => {
    const activeAncestors = conversationAncestors(sessions, [currentId, talking ?? '']);
    // Reopening one conversation restores that entry; closed ancestors stay closed.
    const active = new Set([currentId, talking ?? '']);
    setClosed(previous => {
      const ids = (previous.key === closedKey ? previous.ids : readIds(closedKey)).filter(id => !active.has(id));
      saveIds(closedKey, ids);
      return { key: closedKey, ids };
    });
    setFolded(previous => {
      const ids = (previous.key === storageKey ? previous.ids : readIds(storageKey)).filter(id => !activeAncestors.has(id));
      saveIds(storageKey, ids);
      return { key: storageKey, ids };
    });
  }, [storageKey, closedKey, currentId, talking, relationships]);
  useEffect(() => { setEditing(null); input.current = null; }, [projectId]);
  function toggle(id: string) {
    const ids = collapsed.includes(id) ? collapsed.filter(item => item !== id) : [...collapsed, id];
    setFolded({ key: storageKey, ids }); saveIds(storageKey, ids);
  }
  function closeEntry(id: string) {
    const ids = [...closedIds.filter(item => item !== id), id];
    setClosed({ key: closedKey, ids }); saveIds(closedKey, ids);
    const visible = [...buttons.current.keys()], index = visible.indexOf(id);
    const next = visible[index + 1] ?? visible[index - 1];
    onClose?.(id);
    requestAnimationFrame(() => (buttons.current.get(next) ?? allButton.current)?.focus({ preventScroll: true }));
  }
  function startEdit(session: SessionRow) { cancelled.current = false; finishing.current = false; input.current = null; setEditing({ id: session.id, draft: session.title }); }
  function finishEdit(save: boolean, refocus = false) {
    if (!editing || finishing.current) return;
    finishing.current = true;
    const draft = editing.draft.trim();
    if (save && draft) onRename?.(processConversation(editing.id) ?? editing.id, draft);
    const id = editing.id;
    setEditing(null); input.current = null;
    if (refocus) requestAnimationFrame(() => buttons.current.get(id)?.focus({ preventScroll: true }));
  }
  function renderNode(node: ConversationTreeNode<SessionRow>, level = 0): ReactNode {
    const s = node.item, isBranch = !!s.parentId || (s.depth ?? 0) > 0;
    const depth = isBranch ? Math.max(1, s.depth ?? level) : 0, isEditing = editing?.id === s.id;
    const closed = collapsed.includes(s.id), childId = 'nav-conversation-children-' + s.id;
    const crossOrigin = s.originAgent && s.originAgent !== s.agent ? s.originAgent : null;
    const fullWhen = when(s.when).full;
    return <li key={s.id} className={'nav-conversation-node' + (isBranch ? ' is-branch' : ' is-main')} data-conversation-id={processConversation(s.id) ?? s.id} data-branch-depth={depth}>
      <div className={'nav-conversation-row nav-closing' + (isEditing ? ' is-editing' : onClose ? ' closable' : '')}>
        {node.children.length > 0 ? <button type="button" className="nav-conversation-fold" aria-label={(closed ? 'Expand branches: ' : 'Collapse branches: ') + s.title} title={(closed ? 'Expand branches: ' : 'Collapse branches: ') + s.title} aria-expanded={!closed} aria-controls={childId} onClick={() => toggle(s.id)}><Icon name="chevron" size={12} stroke={2} /></button> : <span className="nav-conversation-spacer" aria-hidden="true" />}
        {isEditing ? <div className="nav-row nav-session nav-editing">
          <input ref={el => { if (el && input.current !== el) { input.current = el; el.focus(); el.select(); } }} className="nav-rename-input" maxLength={80} aria-label="Conversation title" value={editing.draft}
            onChange={e => setEditing(value => value && { ...value, draft: e.target.value })}
            onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
            onBlur={() => { ime.onBlur(); finishEdit(!cancelled.current); cancelled.current = false; }}
            onKeyDown={e => {
              e.stopPropagation();
              if (ime.isBlocked(e)) return;
              if (e.key === 'Enter') { e.preventDefault(); if (editing.draft.trim()) finishEdit(true, true); }
              else if (ime.isEscape(e)) { e.preventDefault(); cancelled.current = true; finishEdit(false, true); }
            }} />
        </div> : <button type="button" ref={el => { if (el) buttons.current.set(s.id, el); else buttons.current.delete(s.id); }} className={'nav-row nav-session' + (talking === s.id ? ' talking' : '')} title={s.title + '\n' + (crossOrigin ? 'Continued in ' + s.agent + ' from ' + crossOrigin : s.agent) + (fullWhen ? ' · ' + fullWhen : '') + (onRename ? '\nDouble-click or F2 to rename' : '')} aria-current={current === 'studio:' + s.id ? 'page' : talking === s.id ? 'true' : undefined} onClick={() => onOpen(s.id)} onDoubleClick={onRename ? e => { e.preventDefault(); e.stopPropagation(); startEdit(s); } : undefined} onKeyDown={onRename ? e => { if (e.key === 'F2') { e.preventDefault(); startEdit(s); } } : undefined}>
          <span className="nav-session-mark" aria-hidden="true"><ProviderMark name={s.agent} size={15} />{crossOrigin && <span className="nav-session-origin"><ProviderMark name={crossOrigin} size={9} /></span>}</span>
          <span className="nav-conversation-text">
            <span className="nav-row-name" translate="no">{s.title}</span>
            <span className="nav-conversation-meta">
              <span className={'nav-conversation-lineage ' + (isBranch ? 'is-branch' : 'is-main')}>{isBranch ? <><span>Branch</span> <span>{depth}</span></> : 'Main'}</span>
              {node.parentUnavailable && <span className="nav-conversation-orphan">Parent unavailable</span>}
              {node.parentClosed && <span className="nav-conversation-parent-closed">Parent closed</span>}
              {closed && node.size > 1 && <span className="nav-conversation-count">{node.size - 1} <span>descendants</span></span>}
              <span className={'nav-conversation-state' + (s.waiting ? ' waiting' : '')}>{s.waiting ? 'Needs you' : s.running ? <><span className="pulse-dot" aria-hidden="true" /><span>Working</span></> : <time dateTime={s.when}>{shortWhen(s.when)}</time>}</span>
            </span>
          </span>
        </button>}
        {onClose && !isEditing && <button type="button" className="icon-button nav-close" aria-label={'Close conversation: ' + s.title} title="Close conversation. Reopen it from All conversations." onClick={e => { e.stopPropagation(); closeEntry(s.id); }}><Icon name="close" size={13} stroke={2} /></button>}
      </div>
      {node.children.length > 0 && <ul id={childId} className={'nav-conversation-children' + (level >= 5 ? ' compact' : '')} aria-label={'Branches under: ' + s.title} hidden={closed}>{!closed && node.children.map(child => renderNode(child, level + 1))}</ul>}
    </li>;
  }
  return <div className="nav-conversations">
    <ul className="nav-conversation-tree" aria-label="Research work tree">{shown.map(node => renderNode(node))}</ul>
    {(roots.length > shown.length || sessions.some(s => closedIds.includes(s.id))) && <button ref={allButton} className="nav-more" aria-label={'All ' + sessions.length + ' conversations'} title="Every conversation: search, usage and the trash" onClick={onAll}>All {sessions.length}<Icon name="chevron" size={11} stroke={2} /></button>}
  </div>;
}
