import { uiText } from './i18n/messages.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectSummary, WorkspaceSnapshot, CompositionSummary } from '../src/browser.js';
import type { StudioAgentItem } from '../src/studio-agents.js';
import { classifyManualWorkspace, savedConversationViewCount, sortManualWorkspaces, type WorkspaceFilter } from '../src/workspace-kinds.js';
import { compositionName, draftAgentWorkspace, hasCustomCompositionName, processConversation } from './canvas.js';
import { Icon } from './icons.js';
import { getLanguage, useLanguage } from './i18n/index.js';
import { when } from './home.js';
import { useImeGuard } from './platform.js';
import { agentDisplayName, brandOf, ProviderMark } from './brand-marks.js';
import { AnchoredPopover, menuKeyDown } from './ui/index.js';
import './project-workspaces.css';

export function views(composition: CompositionSummary) { return getLanguage().t.viewCount(composition.views.length); }

// Each Agent session with its derived/saved Studio workspace.
export interface SessionRow { id: string; title: string; agent: string; originAgent?: string | null; running: boolean; waiting: boolean; when: string; canTrash?: boolean }
// How many conversation workspaces the sidebar lists before the rest are reached from the Agent page.
export const sessionRows = 8;
// How long ago a task last moved, short enough to sit beside its title: 11m, 3h, 2d, then the
// date. The row's tooltip has the time whole.
export function shortWhen(iso: string, now = new Date()) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const { t, locale } = getLanguage();
  const minutes = Math.max(0, Math.round((now.getTime() - at.getTime()) / 60000));
  return minutes < 1 ? t.now : minutes < 60 ? t.mins(minutes) : minutes < 24 * 60 ? t.hours(Math.round(minutes / 60)) : minutes < 7 * 24 * 60 ? t.days(Math.round(minutes / 1440))
    : at.toLocaleDateString(locale, { month: 'short', day: 'numeric', ...(at.getFullYear() === now.getFullYear() ? {} : { year: '2-digit' }) });
}

const filterKeyOf = (projectId: string) => 'rho.workspaces.filter.v1:' + projectId;
function readFilter(projectId: string): WorkspaceFilter {
  try {
    const raw = sessionStorage.getItem(filterKeyOf(projectId));
    return raw === 'agent' || raw === 'personal' ? raw : 'all';
  } catch {
    return 'all';
  }
}

const filterLabels: Record<WorkspaceFilter, string> = { get all() { return uiText("All"); }, agent: 'Agent', get personal() { return uiText("Personal"); } };

export interface WorkspaceNavigation {
  project: ProjectSummary;
  snapshot: WorkspaceSnapshot | null;
  current: string;
  sessions: SessionRow[];
  talking?: string | null;
  agentState?: string;
  studioAgents?: readonly StudioAgentItem[];
  onAgents: () => void;
  onLayout: (id: string) => void;
  onOpenChatOnly?: (conversationId: string) => void;
  onAskInWorkspace?: (compositionId: string) => void;
  onNewLayout?: () => void;
  onCloseLayout?: (id: string) => void;
  onBatchRemove?: (batch: { workspaceIds: string[]; conversations: Array<{ id: string; title: string }> }) => Promise<void> | void;
  onRenameLayout?: (id: string, title: string) => void;
  onRenameSession?: (conversationId: string, title: string) => void;
  onNewTask: () => void;
}

export function ProjectWorkspaces({
  project, snapshot, current, sessions, talking = null, agentState = '', studioAgents = [],
  onAgents, onLayout, onOpenChatOnly, onAskInWorkspace, onNewLayout, onCloseLayout, onBatchRemove,
  onRenameLayout, onRenameSession, onNewTask, onSection,
}: WorkspaceNavigation & { onSection: (section: 'agent') => void }) {
  const { t } = useLanguage();
  const [wsFilter, setWsFilterState] = useState<WorkspaceFilter>(() => readFilter(project.id));
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [rowMenu, setRowMenu] = useState<{ kind: 'session' | 'manual'; id: string } | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const lastPickedKey = useRef<string | null>(null);
  const [editing, setEditing] = useState<{ kind: 'workspace' | 'session'; id: string; draft: string } | null>(null);

  const filterBtnRef = useRef<HTMLButtonElement>(null);
  const addBtnRef = useRef<HTMLButtonElement>(null);
  const rowMenuAnchors = useRef(new Map<string, HTMLElement | null>());
  const editRef = useRef<HTMLInputElement | null>(null), editCancelled = useRef(false);
  const editIme = useImeGuard();

  useEffect(() => {
    setEditing(null);
    setWsFilterState(readFilter(project.id));
    setFilterMenuOpen(false);
    setAddMenuOpen(false);
    setRowMenu(null);
    setSelecting(false);
    setSelectedKeys([]);
    lastPickedKey.current = null;
  }, [project.id]);
  useEffect(() => {
    if (!selecting) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        setSelecting(false);
        setSelectedKeys([]);
        lastPickedKey.current = null;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selecting]);

  function setWsFilter(next: WorkspaceFilter) {
    setWsFilterState(next);
    try { sessionStorage.setItem(filterKeyOf(project.id), next); } catch {}
  }

  function startEdit(kind: 'workspace' | 'session', id: string, currentTitle: string) {
    editCancelled.current = false;
    editRef.current = null;
    setRowMenu(null);
    setEditing({ kind, id, draft: currentTitle });
  }
  function commitEdit() {
    if (!editing) return;
    const { kind, id, draft } = editing;
    setEditing(null);
    editRef.current = null;
    const trimmed = draft.trim();
    if (!trimmed) return;
    if (kind === 'workspace') onRenameLayout?.(id, trimmed);
    else onRenameSession?.(id, trimmed);
  }

  function renameField(label: string) {
    if (!editing) return null;
    return <input
      ref={el => { if (el && editRef.current !== el) { editRef.current = el; el.focus(); el.select(); } }}
      className="nav-rename-input"
      value={editing.draft}
      maxLength={editing.kind === 'workspace' ? 60 : 80}
      aria-label={uiText("Rename ") + label}
      onChange={e => setEditing(now => now && { ...now, draft: e.target.value })}
      onCompositionStart={editIme.onCompositionStart}
      onCompositionEnd={editIme.onCompositionEnd}
      onBlur={() => { editIme.onBlur(); if (!editCancelled.current) commitEdit(); else editCancelled.current = false; }}
      onKeyDown={e => {
        e.stopPropagation();
        if (editIme.isBlocked(e)) return;
        if (e.key === 'Enter') { e.preventDefault(); commitEdit(); }
        else if (editIme.isEscape(e)) { e.preventDefault(); editCancelled.current = true; setEditing(null); editRef.current = null; }
      }}
    />;
  }

  const { agentManual, personalManual } = useMemo(() => {
    const resolver = { name: agentDisplayName, key: brandOf };
    const classified = (snapshot?.compositions ?? [])
      .filter(c => !processConversation(c.compositionId))
      .map(c => classifyManualWorkspace(c, snapshot, studioAgents, resolver));
    return {
      agentManual: sortManualWorkspaces(classified.filter(w => w.ownership === 'agent')),
      personalManual: sortManualWorkspaces(classified.filter(w => w.ownership === 'personal')),
    };
  }, [snapshot, studioAgents]);

  const shownSessions = sessions.filter((s, i) => i < sessionRows || current === 'studio:' + s.id || talking === s.id);
  const agentTotal = agentManual.length + sessions.length;
  const personalTotal = personalManual.length;
  const allTotal = agentTotal + personalTotal;

  const showAgent = wsFilter !== 'personal';
  const showPersonal = wsFilter !== 'agent';

  const hasProtectedView = (c: CompositionSummary) =>
    c.views.some(v => v.protected) || (c.nodes ?? []).some(n => n.kind === 'view' && (n as { protected?: boolean }).protected);
  const canCloseManual = (c: CompositionSummary) => !!onBatchRemove && !!onCloseLayout && !hasProtectedView(c);
  const canTrashSession = (s: SessionRow) => !!onBatchRemove && !!s.canTrash && !s.running;

  const visibleOrderKeys = [
    ...(showAgent ? agentManual.map(w => 'manual:' + w.composition.compositionId) : []),
    ...(showAgent ? shownSessions.map(s => 'session:' + s.id) : []),
    ...(showPersonal ? personalManual.map(w => 'manual:' + w.composition.compositionId) : []),
  ];
  const selectableSet = new Set<string>([
    ...(showAgent ? agentManual.filter(w => canCloseManual(w.composition)).map(w => 'manual:' + w.composition.compositionId) : []),
    ...(showAgent ? shownSessions.filter(canTrashSession).map(s => 'session:' + s.id) : []),
    ...(showPersonal ? personalManual.filter(w => canCloseManual(w.composition)).map(w => 'manual:' + w.composition.compositionId) : []),
  ]);
  const emptyCloseableManualIds = [...agentManual, ...personalManual]
    .filter(w => w.composition.views.length === 0 && canCloseManual(w.composition))
    .map(w => w.composition.compositionId);
  const visibleEmptyKeys = visibleOrderKeys.filter(key => {
    if (!key.startsWith('manual:') || !selectableSet.has(key)) return false;
    return emptyCloseableManualIds.includes(key.slice('manual:'.length));
  });

  const activeSelectedKeys = selectedKeys.filter(k => selectableSet.has(k));
  const selectedSet = new Set(activeSelectedKeys);
  const allSelectablePicked = selectableSet.size > 0 && activeSelectedKeys.length === selectableSet.size;

  function enterSelectMode(initialKey?: string) {
    setRowMenu(null);
    setFilterMenuOpen(false);
    setAddMenuOpen(false);
    setEditing(null);
    setSelecting(true);
    if (initialKey && selectableSet.has(initialKey)) {
      setSelectedKeys([initialKey]);
      lastPickedKey.current = initialKey;
    } else {
      setSelectedKeys([]);
      lastPickedKey.current = null;
    }
  }
  function exitSelectMode() {
    setSelecting(false);
    setSelectedKeys([]);
    lastPickedKey.current = null;
  }
  function toggleSelectKey(key: string, shiftKey: boolean) {
    if (!selectableSet.has(key)) return;
    if (shiftKey && lastPickedKey.current && visibleOrderKeys.includes(lastPickedKey.current)) {
      const from = visibleOrderKeys.indexOf(lastPickedKey.current);
      const to = visibleOrderKeys.indexOf(key);
      const range = visibleOrderKeys.slice(Math.min(from, to), Math.max(from, to) + 1).filter(k => selectableSet.has(k));
      setSelectedKeys(prev => [...new Set([...prev, ...range])]);
      lastPickedKey.current = key;
      return;
    }
    setSelectedKeys(prev => (prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]));
    lastPickedKey.current = key;
  }
  async function runBatchRemove(keys: readonly string[]) {
    if (!onBatchRemove || batchBusy || !keys.length) return;
    const workspaceIds: string[] = [];
    const conversations: Array<{ id: string; title: string }> = [];
    for (const key of keys) {
      if (key.startsWith('manual:')) {
        workspaceIds.push(key.slice('manual:'.length));
      } else if (key.startsWith('session:')) {
        const sid = key.slice('session:'.length);
        const session = shownSessions.find(s => s.id === sid);
        const cid = processConversation(sid) ?? sid;
        if (session && canTrashSession(session)) conversations.push({ id: cid, title: session.title });
      }
    }
    if (!workspaceIds.length && !conversations.length) return;
    setBatchBusy(true);
    try {
      await onBatchRemove({ workspaceIds, conversations });
      exitSelectMode();
    } finally {
      setBatchBusy(false);
    }
  }

  function renderManualRow(item: typeof agentManual[number]) {
    const c = item.composition;
    const wsName = compositionName(c.compositionId, project.id);
    const unnamed = !hasCustomCompositionName(c.compositionId, project.id) && (c.compositionId === 'workspace' || /^workspace-\d+$/.test(c.compositionId));
    const isEditing = editing?.kind === 'workspace' && editing.id === c.compositionId;
    const isAgent = item.ownership === 'agent';
    const leadCollab = item.collaborators[0];
    const collabNames = item.collaborators.map(x => x.name).join(', ');
    const menuKey = 'manual:' + c.compositionId;
    const menuOpen = rowMenu?.kind === 'manual' && rowMenu.id === c.compositionId;
    const canSelect = canCloseManual(c);
    const isSelected = selecting && selectedSet.has(menuKey);
    const hasMenu = !!(onRenameLayout || onAskInWorkspace || onCloseLayout);
    const actionCount = selecting ? 0 : (onRenameLayout ? 1 : 0) + (hasMenu ? 1 : 0);
    const rowClass = 'nav-closing nav-ws-row ' + item.ownership
      + (menuOpen ? ' menu-open' : '')
      + (isSelected ? ' selected' : '')
      + (selecting && !canSelect ? ' unselectable' : '')
      + (!isEditing && actionCount === 1 ? ' has-one-action' : !isEditing && actionCount === 2 ? ' has-two-actions' : '');

    return (
      <div
        key={c.compositionId}
        className={rowClass}
        onContextMenu={!selecting && hasMenu && !isEditing ? event => { event.preventDefault(); setRowMenu({ kind: 'manual', id: c.compositionId }); } : undefined}
      >
        {isEditing ? (
          <div className="nav-row nav-workspace nav-editing" aria-current={current === 'studio:' + c.compositionId ? 'page' : undefined}>
            <Icon name="layout" size={16} />
            {renameField(wsName)}
          </div>
        ) : (
          <button
            type="button"
            className={'nav-row nav-workspace ' + item.ownership + (unnamed ? ' unnamed' : '')}
            disabled={selecting && !canSelect}
            aria-pressed={selecting ? isSelected : undefined}
            title={
              selecting
                ? (canSelect ? uiText("Select {0} · Shift-click for range", wsName) : uiText("{0} holds a protected view and cannot be closed", wsName))
                : wsName + ' · ' + views(c)
                  + (isAgent ? ` · Agent (${collabNames || 'Agent'})` : ' · Personal workspace')
                  + (onRenameLayout ? uiText("\nClick pencil or double-click to rename") : '')
            }
            aria-current={!selecting && current === 'studio:' + c.compositionId ? 'page' : undefined}
            onClick={event => {
              if (selecting) { toggleSelectKey(menuKey, event.shiftKey); return; }
              onLayout(c.compositionId);
            }}
            onDoubleClick={!selecting && onRenameLayout ? e => { e.preventDefault(); e.stopPropagation(); startEdit('workspace', c.compositionId, wsName); } : undefined}
            onKeyDown={!selecting && onRenameLayout ? e => { if (e.key === 'F2') { e.preventDefault(); startEdit('workspace', c.compositionId, wsName); } } : undefined}
          >
            {selecting ? (
              <span className="nav-ws-check" aria-hidden="true">
                {isSelected && <Icon name="check" size={11} stroke={2.6} />}
              </span>
            ) : (
              <span className="nav-ws-mark" aria-hidden="true">
                <Icon name="layout" size={16} />
                {isAgent && leadCollab && (
                  <span className="nav-ws-collab">
                    <ProviderMark name={leadCollab.markName} size={10} />
                  </span>
                )}
              </span>
            )}
            <span className="nav-row-name">{wsName}</span>
            {!selecting && isAgent && !item.live && <span className="nav-ws-role-pill">Agent</span>}
            {!selecting && item.live ? (
              <span className="pulse-dot" aria-label={uiText("Agent active")} />
            ) : (
              <span className="nav-row-count" aria-hidden="true">{c.views.length}</span>
            )}
          </button>
        )}
        {!isEditing && actionCount > 0 && (
          <div className="nav-ws-actions">
            {onRenameLayout && (
              <button
                type="button"
                className="icon-button nav-ws-action-btn"
                aria-label={uiText("Rename ") + wsName}
                title={uiText("Rename workspace")}
                onClick={event => {
                  event.stopPropagation();
                  startEdit('workspace', c.compositionId, wsName);
                }}
              >
                <Icon name="pencil" size={13} />
              </button>
            )}
            {hasMenu && (
              <button
                ref={el => { rowMenuAnchors.current.set(menuKey, el); }}
                type="button"
                className="icon-button nav-ws-action-btn"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label={uiText("Actions for ") + wsName}
                title={uiText("Workspace actions")}
                onClick={event => {
                  event.stopPropagation();
                  setRowMenu(prev => (prev?.kind === 'manual' && prev.id === c.compositionId ? null : { kind: 'manual', id: c.compositionId }));
                }}
              >
                <Icon name="more-vertical" size={14} />
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  function renderSessionRow(s: SessionRow) {
    const at = when(s.when);
    const cid = processConversation(s.id) ?? s.id;
    const isEditing = editing?.kind === 'session' && editing.id === cid;
    const savedViews = savedConversationViewCount(snapshot, s.id);
    const menuKey = 'session:' + s.id;
    const menuOpen = rowMenu?.kind === 'session' && rowMenu.id === s.id;
    if (isEditing) {
      return (
        <div key={s.id} className={'nav-row nav-session nav-editing' + (talking === s.id ? ' talking' : '')} aria-current={current === 'studio:' + s.id ? 'page' : talking === s.id ? 'true' : undefined}>
          <ProviderMark name={s.agent} size={15} />
          {renameField(s.title)}
        </div>
      );
    }

    const crossOrigin = s.originAgent && s.originAgent !== s.agent ? s.originAgent : null;
    const canSelect = canTrashSession(s);
    const isSelected = selecting && selectedSet.has(menuKey);
    const hasMenu = !selecting;
    const actionCount = selecting ? 0 : (onRenameSession ? 1 : 0) + 1;
    const rowClass = 'nav-ws-row is-session'
      + (menuOpen ? ' menu-open' : '')
      + (isSelected ? ' selected' : '')
      + (selecting && !canSelect ? ' unselectable' : '')
      + (actionCount === 1 ? ' has-one-action' : actionCount === 2 ? ' has-two-actions' : '');

    return (
      <div
        key={s.id}
        className={rowClass}
        onContextMenu={!selecting ? event => { event.preventDefault(); setRowMenu({ kind: 'session', id: s.id }); } : undefined}
      >
        <button
          type="button"
          className={'nav-row nav-session' + (talking === s.id ? ' talking' : '')}
          disabled={selecting && !canSelect}
          aria-pressed={selecting ? isSelected : undefined}
          title={
            selecting
              ? (canSelect ? uiText("Select {0} to move to trash · Shift-click for range", s.title) : s.running ? uiText("Running conversations cannot be trashed") : uiText("External sessions are managed outside Rho"))
              : s.title
                + uiText("\nAgent workspace · ") + (crossOrigin ? uiText("Continued in {0} from {1}", s.agent, crossOrigin) : s.agent)
                + (savedViews !== null && savedViews > 0 ? ` · ${savedViews} saved ${savedViews === 1 ? 'view' : 'views'}` : '')
                + (at.full ? ' · ' + at.full : '')
                + (talking === s.id ? uiText("\nOpen in the Agent panel") : '')
                + (onRenameSession ? uiText("\nClick pencil or double-click to rename") : '')
          }
          aria-current={!selecting && current === 'studio:' + s.id ? 'page' : !selecting && talking === s.id ? 'true' : undefined}
          onClick={event => {
            if (selecting) { toggleSelectKey(menuKey, event.shiftKey); return; }
            onLayout(s.id);
          }}
          onDoubleClick={!selecting && onRenameSession ? e => { e.preventDefault(); e.stopPropagation(); startEdit('session', cid, s.title); } : undefined}
          onKeyDown={!selecting && onRenameSession ? e => { if (e.key === 'F2') { e.preventDefault(); startEdit('session', cid, s.title); } } : undefined}
        >
          {selecting ? (
            <span className="nav-ws-check" aria-hidden="true">
              {isSelected && <Icon name="check" size={11} stroke={2.6} />}
            </span>
          ) : (
            <span className="nav-session-mark" aria-hidden="true">
              <ProviderMark name={s.agent} size={15} />
              {crossOrigin && <span className="nav-session-origin"><ProviderMark name={crossOrigin} size={9} /></span>}
            </span>
          )}
          <span className="nav-row-name">{s.title}</span>
          {s.waiting ? (
            <span className="nav-badge waiting">{t.needsYou}</span>
          ) : s.running ? (
            <span className="pulse-dot" aria-label={t.workingNow} />
          ) : (
            <span className="nav-ws-meta" aria-hidden="true">
              {savedViews !== null && savedViews > 0 && <span className="nav-ws-views-pill">{savedViews}</span>}
              <span className="nav-when">{shortWhen(s.when)}</span>
            </span>
          )}
        </button>
        {hasMenu && (
          <div className="nav-ws-actions">
            {onRenameSession && (
              <button
                type="button"
                className="icon-button nav-ws-action-btn"
                aria-label={uiText("Rename ") + s.title}
                title={uiText("Rename workspace")}
                onClick={event => {
                  event.stopPropagation();
                  startEdit('session', cid, s.title);
                }}
              >
                <Icon name="pencil" size={13} />
              </button>
            )}
            <button
              ref={el => { rowMenuAnchors.current.set(menuKey, el); }}
              type="button"
              className="icon-button nav-ws-action-btn"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={uiText("Actions for ") + s.title}
              title={uiText("Workspace actions")}
              onClick={event => {
                event.stopPropagation();
                setRowMenu(prev => (prev?.kind === 'session' && prev.id === s.id ? null : { kind: 'session', id: s.id }));
              }}
            >
              <Icon name="more-vertical" size={14} />
            </button>
          </div>
        )}
      </div>
    );
  }

  const activeManualMenu = rowMenu?.kind === 'manual'
    ? [...agentManual, ...personalManual].find(w => w.composition.compositionId === rowMenu.id) ?? null
    : null;
  const activeSessionMenu = rowMenu?.kind === 'session'
    ? shownSessions.find(s => s.id === rowMenu.id) ?? null
    : null;

  const draftActive = current === 'studio:' + draftAgentWorkspace;
  const visibleCount = (draftActive ? 1 : 0) + (showAgent ? agentManual.length + shownSessions.length : 0) + (showPersonal ? personalManual.length : 0);

  return (
    <section className="nav-section nav-workspaces-unified" aria-label={getLanguage().t.workspaces}>
      {selecting ? (
        <div className="nav-ws-batch-bar" role="toolbar" aria-label={uiText("Batch workspace selection")}>
          <span className="nav-ws-batch-count">{activeSelectedKeys.length} {uiText("selected")}</span>
          <div className="nav-ws-batch-quick">
            {visibleEmptyKeys.length > 0 && (
              <button
                type="button"
                className="nav-ws-batch-link"
                title={uiText("Select {0} empty {1}", visibleEmptyKeys.length, visibleEmptyKeys.length === 1 ? 'workspace' : 'workspaces')}
                onClick={() => setSelectedKeys(visibleEmptyKeys)}
              >
                {uiText("Empty")}
              </button>
            )}
            <button
              type="button"
              className="nav-ws-batch-link"
              onClick={() => setSelectedKeys(allSelectablePicked ? [] : [...selectableSet])}
            >
              {allSelectablePicked ? getLanguage().t.none : uiText("All")}
            </button>
            <button type="button" className="nav-ws-batch-link done" onClick={exitSelectMode}>{getLanguage().t.done}</button>
          </div>
        </div>
      ) : (
        <div className="nav-heading nav-ws-head">
          <span className="section-label">{getLanguage().t.workspaces}</span>
          <div className="nav-heading-actions">
            {allTotal > 0 && (
              <button
                ref={filterBtnRef}
                type="button"
                className={'icon-button nav-add nav-ws-manage-btn' + (wsFilter !== 'all' && !(agentTotal > 0 && personalTotal > 0) ? ' filtered' : '')}
                aria-haspopup="menu"
                aria-expanded={filterMenuOpen}
                aria-label={uiText("Manage workspaces")}
                title={uiText("Manage & batch-select workspaces")}
                onClick={() => { setAddMenuOpen(false); setFilterMenuOpen(v => !v); }}
              >
                <Icon name="more-vertical" size={14} />
              </button>
            )}
            <button
              ref={addBtnRef}
              type="button"
              className="icon-button nav-add"
              aria-haspopup={onNewLayout ? 'menu' : undefined}
              aria-expanded={onNewLayout ? addMenuOpen : undefined}
              aria-label={onNewLayout ? uiText("New workspace or conversation") : getLanguage().t.newChat + agentState}
              title={onNewLayout ? uiText("New Agent or personal workspace") : uiText("New Agent workspace")}
              onClick={() => {
                if (!onNewLayout) { if (wsFilter === 'personal') setWsFilter('all'); onNewTask(); return; }
                setFilterMenuOpen(false);
                setAddMenuOpen(v => !v);
              }}
            >
              <Icon name="plus" size={15} />
            </button>
          </div>
        </div>
      )}
      {!selecting && agentTotal > 0 && personalTotal > 0 && (
        <div className="nav-ws-tabs" role="tablist" aria-label={uiText("Filter workspaces")}>
          {([
            ['all', uiText("All")],
            ['agent', 'Agent'],
            ['personal', uiText("Mine")],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={wsFilter === key}
              className={'nav-ws-tab' + (wsFilter === key ? ' active' : '')}
              onClick={() => setWsFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      <AnchoredPopover
        open={filterMenuOpen}
        anchor={filterBtnRef.current}
        placement="bottom-end"
        role="menu"
        label={uiText("Filter workspaces")}
        className="nav-ws-pop"
        autoFocusFirst
        onClose={refocus => { setFilterMenuOpen(false); if (refocus) filterBtnRef.current?.focus({ preventScroll: true }); }}
        onKeyDown={menuKeyDown}
      >
        {(['all', 'agent', 'personal'] as const).map(choice => {
          const c = choice === 'all' ? allTotal : choice === 'agent' ? agentTotal : personalTotal;
          return (
            <button
              key={choice}
              type="button"
              role="menuitemradio"
              aria-checked={wsFilter === choice}
              data-item
              className={'nav-ws-pop-item' + (wsFilter === choice ? ' active' : '')}
              onClick={() => { setWsFilter(choice); setFilterMenuOpen(false); }}
            >
              <Icon name={choice === 'agent' ? 'spark' : choice === 'personal' ? 'layout' : 'grid'} size={14} />
              <span>{filterLabels[choice]}</span>
              <span className="nav-ws-pop-count">{c}</span>
            </button>
          );
        })}
        {(selectableSet.size > 0 || emptyCloseableManualIds.length > 0) && (
          <>
            <div className="nav-ws-pop-sep" role="separator" />
            {selectableSet.size > 0 && (
              <button
                type="button"
                role="menuitem"
                data-item
                className="nav-ws-pop-item"
                onClick={() => enterSelectMode()}
              >
                <Icon name="check" size={14} />
                <span>{uiText("Select workspaces…")}</span>
              </button>
            )}
            {emptyCloseableManualIds.length > 0 && (
              <button
                type="button"
                role="menuitem"
                data-item
                className="nav-ws-pop-item danger"
                onClick={() => {
                  setFilterMenuOpen(false);
                  void runBatchRemove(emptyCloseableManualIds.map(id => 'manual:' + id));
                }}
              >
                <Icon name="trash" size={14} />
                <span>{uiText("Close empty workspaces")}</span>
                <span className="nav-ws-pop-count">{emptyCloseableManualIds.length}</span>
              </button>
            )}
          </>
        )}
        <div className="nav-ws-pop-sep" role="separator" />
        <button
          type="button"
          role="menuitem"
          data-item
          className="nav-ws-pop-item"
          aria-label={getLanguage().t.chatsAgents + agentState}
          onClick={() => { setFilterMenuOpen(false); onAgents(); }}
        >
          <Icon name="chat" size={14} />
          <span>{uiText("Agents &amp; history")}</span>
        </button>
      </AnchoredPopover>

      {onNewLayout && (
        <AnchoredPopover
          open={addMenuOpen}
          anchor={addBtnRef.current}
          placement="bottom-end"
          role="menu"
          label={uiText("Create workspace")}
          className="nav-ws-pop"
          autoFocusFirst
          onClose={refocus => { setAddMenuOpen(false); if (refocus) addBtnRef.current?.focus({ preventScroll: true }); }}
          onKeyDown={menuKeyDown}
        >
          <button
            type="button"
            role="menuitem"
            data-item
            className="nav-ws-pop-item"
            onClick={() => { setAddMenuOpen(false); if (wsFilter === 'personal') setWsFilter('all'); onNewTask(); }}
          >
            <Icon name="spark" size={14} />
            <span>{uiText("New Agent workspace")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-item
            className="nav-ws-pop-item"
            onClick={() => { setAddMenuOpen(false); if (wsFilter === 'agent') setWsFilter('all'); onNewLayout(); }}
          >
            <Icon name="layout" size={14} />
            <span>{uiText("New personal workspace")}</span>
          </button>
        </AnchoredPopover>
      )}

      <div className="nav-ws-list" role="group" aria-label={getLanguage().t.workspaces}>
        {visibleCount > 0 ? (
          <>
            {draftActive && (
              <div className="nav-ws-row draft">
                <button
                  type="button"
                  className="nav-row nav-session draft"
                  aria-current="page"
                  onClick={() => onLayout(draftAgentWorkspace)}
                >
                  <span className="nav-session-mark" aria-hidden="true"><Icon name="spark" size={15} /></span>
                  <span className="nav-row-name">{uiText("New Agent workspace")}</span>
                </button>
              </div>
            )}
            {showAgent && agentManual.map(renderManualRow)}
            {showAgent && shownSessions.map(renderSessionRow)}
            {showPersonal && personalManual.map(renderManualRow)}
            {showAgent && sessions.length > shownSessions.length && (
              <button
                type="button"
                className="nav-more"
                aria-label={'All ' + sessions.length + ' conversations'}
                title={getLanguage().t.allChatsHint}
                onClick={() => onSection('agent')}
              >
                {uiText("All")} {sessions.length} {uiText("conversations")}<Icon name="chevron" size={11} stroke={2} />
              </button>
            )}
          </>
        ) : (
          <div className="nav-ws-empty">
            <span>{wsFilter === 'personal' ? uiText("No personal workspaces yet.") : wsFilter === 'agent' ? uiText("No Agent workspaces yet.") : uiText("No workspaces yet.")}</span>
            {wsFilter === 'personal' && onNewLayout ? (
              <button type="button" className="nav-more" onClick={onNewLayout}>{uiText("New personal workspace")}</button>
            ) : (
              <button type="button" className="nav-more" onClick={onNewTask}>{uiText("Start an Agent conversation")}</button>
            )}
          </div>
        )}
      </div>

      {selecting && (() => {
        const wsPicked = activeSelectedKeys.filter(k => k.startsWith('manual:')).length;
        const convPicked = activeSelectedKeys.filter(k => k.startsWith('session:')).length;
        const actionLabel = batchBusy
          ? uiText("Removing…")
          : wsPicked > 0 && convPicked > 0
            ? uiText("Close {0} · Trash {1}", wsPicked, convPicked)
            : wsPicked > 0
              ? uiText("Close {0} {1}", wsPicked, wsPicked === 1 ? 'workspace' : 'workspaces')
              : convPicked > 0
                ? uiText("Trash {0} {1}", convPicked, convPicked === 1 ? 'conversation' : 'conversations')
                : uiText("Select items");
        return (
          <div className="nav-ws-batch-foot">
            <button
              type="button"
              className="nav-ws-batch-remove"
              disabled={activeSelectedKeys.length === 0 || batchBusy}
              onClick={() => void runBatchRemove(activeSelectedKeys)}
            >
              {actionLabel}
            </button>
            <button type="button" className="nav-ws-batch-cancel" disabled={batchBusy} onClick={exitSelectMode}>{getLanguage().t.cancel}</button>
          </div>
        );
      })()}

      {activeManualMenu && (() => {
        const c = activeManualMenu.composition;
        const wsName = compositionName(c.compositionId, project.id);
        const anchor = rowMenuAnchors.current.get('manual:' + c.compositionId) ?? null;
        return (
          <AnchoredPopover
            open
            anchor={anchor}
            placement="bottom-start"
            role="menu"
            label={uiText("Actions for ") + wsName}
            className="nav-ws-pop"
            autoFocusFirst
            onClose={refocus => { setRowMenu(null); if (refocus) anchor?.focus({ preventScroll: true }); }}
            onKeyDown={menuKeyDown}
          >
            {onRenameLayout && (
              <button type="button" role="menuitem" data-item className="nav-ws-pop-item" onClick={() => startEdit('workspace', c.compositionId, wsName)}>
                <Icon name="pencil" size={14} /><span>{uiText("Rename")}</span>
              </button>
            )}
            {onAskInWorkspace && (
              <button type="button" role="menuitem" data-item className="nav-ws-pop-item" onClick={() => { setRowMenu(null); onAskInWorkspace(c.compositionId); }}>
                <Icon name="chat" size={14} /><span>{uiText("Ask Agent here")}</span>
              </button>
            )}
            {selectableSet.size > 0 && (
              <button type="button" role="menuitem" data-item className="nav-ws-pop-item" onClick={() => enterSelectMode('manual:' + c.compositionId)}>
                <Icon name="check" size={14} /><span>{uiText("Select multiple…")}</span>
              </button>
            )}
            {onCloseLayout && (
              <>
                {(onRenameLayout || onAskInWorkspace) && <div className="nav-ws-pop-sep" role="separator" />}
                <button
                  type="button"
                  role="menuitem"
                  data-item
                  className="nav-ws-pop-item danger"
                  aria-label={uiText("Close ") + wsName}
                  onClick={() => { setRowMenu(null); onCloseLayout(c.compositionId); }}
                >
                  <Icon name="trash" size={14} /><span>{uiText("Close workspace")}</span>
                </button>
              </>
            )}
          </AnchoredPopover>
        );
      })()}

      {activeSessionMenu && (() => {
        const s = activeSessionMenu;
        const cid = processConversation(s.id) ?? s.id;
        const anchor = rowMenuAnchors.current.get('session:' + s.id) ?? null;
        return (
          <AnchoredPopover
            open
            anchor={anchor}
            placement="bottom-start"
            role="menu"
            label={uiText("Actions for ") + s.title}
            className="nav-ws-pop"
            autoFocusFirst
            onClose={refocus => { setRowMenu(null); if (refocus) anchor?.focus({ preventScroll: true }); }}
            onKeyDown={menuKeyDown}
          >
            {onOpenChatOnly && (
              <button type="button" role="menuitem" data-item className="nav-ws-pop-item" onClick={() => { setRowMenu(null); onOpenChatOnly(cid); }}>
                <Icon name="chat" size={14} /><span>{uiText("Open chat in panel")}</span>
              </button>
            )}
            {onRenameSession && (
              <button type="button" role="menuitem" data-item className="nav-ws-pop-item" onClick={() => startEdit('session', cid, s.title)}>
                <Icon name="pencil" size={14} /><span>{uiText("Rename")}</span>
              </button>
            )}
            {selectableSet.size > 0 && (
              <button type="button" role="menuitem" data-item className="nav-ws-pop-item" onClick={() => enterSelectMode('session:' + s.id)}>
                <Icon name="check" size={14} /><span>{uiText("Select multiple…")}</span>
              </button>
            )}
            <button type="button" role="menuitem" data-item className="nav-ws-pop-item" onClick={() => { setRowMenu(null); onAgents(); }}>
              <Icon name="spark" size={14} /><span>{uiText("Agents &amp; history")}</span>
            </button>
          </AnchoredPopover>
        );
      })()}
    </section>
  );
}
