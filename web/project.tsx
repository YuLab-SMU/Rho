import { uiText } from './i18n/messages.js';
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { BrowserClient, LocalAppSummary, ProjectSummary, ResourceSummary, WorkspaceSnapshot, CompositionSummary } from '../src/browser.js';
import type { KernelPlaceListOutput } from '../src/contracts/contract.generated.js';
import type { StudioAgentItem } from '../src/studio-agents.js';
import {
  classifyManualWorkspace,
  savedConversationViewCount,
  sortManualWorkspaces,
  type WorkspaceFilter,
} from '../src/workspace-kinds.js';
import {
  filterSidebarFiles,
  groupSidebarFilesByFolder,
  planSidebarFiles,
  sidebarFileLimits,
} from '../src/sidebar-files.js';
import { reviewPath } from '../src/recorded-files.js';
import { compositionName, draftAgentWorkspace, hasCustomCompositionName, processConversation, type ServerFileTarget } from './canvas.js';
import { Icon, type IconName } from './icons.js';
import { getLanguage, useLanguage } from './i18n/index.js';
import { when } from './home.js';
import { useImeGuard } from './platform.js';
import { agentDisplayName, brandOf, ProviderMark } from './brand-marks.js';
import { kindOf, sourceRowOrder, type SourceItem, type SourceRow } from './sources.js';
import { notebookName, type LiveSession, type LiveValues, type ValueLanguage } from '@rho-workspace/plugin-kernel/ui-light';
import { notebookNames } from './explore.js';
import { AnchoredPopover, stepFocus } from './ui/index.js';
import { fileIcon, sourceLabels } from './project-files.js';
export { fileIcon, size, sourceLabels, sourceNames } from './project-files.js';
import './project-workspaces.css';

export type Section = 'overview' | 'documents' | 'files' | 'agent' | 'settings' | 'sources' | 'file' | 'graph' | 'review' | 'console' | 'notebook' | 'skills' | 'rho-skills' | 'mcp' | 'app';
export interface Entry { path: string; name: string; kind: 'file' | 'folder'; bytes: number; hidden: boolean; modifiedAt?: string }
export function resourceIcon(kind: string): IconName { return kind === 'table' ? 'table' : ['image', 'media'].includes(kind) ? 'image' : 'file'; }
export function availability(resource: ResourceSummary) {
  return resource.availability === 'available' ? uiText("Available") : resource.availability === 'partial' ? uiText("Partly readable") : resource.availability === 'missing' ? uiText("Can't be read") : uiText("Not checked");
}
export function views(composition: CompositionSummary) { return getLanguage().t.viewCount(composition.views.length); }

export type { SourceRow } from './sources.js';
// One of the project's places: a page of its own, shown as a tab above the work, or as a row
// in the drawer where the window has no room for tabs.
export interface PlaceRow { key: string; label: string; icon: IconName; current: boolean; run: () => void; count?: number }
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

type FoldPrefs = { open: string[]; closed: string[] };
function readFoldPrefs(key: string): FoldPrefs {
  try {
    const raw = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (raw && typeof raw === 'object' && Array.isArray(raw.open) && Array.isArray(raw.closed)) {
      return { open: raw.open.filter((v: unknown): v is string => typeof v === 'string'), closed: raw.closed.filter((v: unknown): v is string => typeof v === 'string') };
    }
  } catch {}
  return { open: [], closed: [] };
}

export interface ServerPlace {
  placeId: string;
  label: string;
  folder: string;
  destination: string;
  via: 'ssh' | 'hoploom' | 'serverctl';
}

export function ProjectNavigation({
  client,
  project,
  snapshot,
  current,
  talking = null,
  agentState = '',
  studioAgents = [],
  onAgents,
  sources,
  servers,
  activeServerPlaceId = null,
  readyServerPlaceId = null,
  onServer,
  onServerFile,
  filesCount = null,
  filesFilter = 'all',
  partial,
  sessions,
  places,
  values,
  onLayout,
  onOpenChatOnly,
  onAskInWorkspace,
  onNewLayout,
  onCloseLayout,
  onBatchRemove,
  onRenameLayout,
  onRenameSession,
  onNewTask,
  onSection,
  onSources,
  onFile,
  onValue,
  onVariables,
  onAddSource,
  adding,
  localApps,
  extensionApps,
  onOpenApp,
  onRestartApp,
  onStopApp,
  onAddApp,
  onEditApp,
  onRemoveApp,
  onOpenExtensionApp,
}: {
  client?: BrowserClient;
  project: ProjectSummary;
  snapshot: WorkspaceSnapshot | null;
  current: string;
  sessions: SessionRow[];
  talking?: string | null;
  agentState?: string;
  studioAgents?: readonly StudioAgentItem[];
  onAgents: () => void;
  places?: PlaceRow[];
  servers?: ReadonlyArray<ServerPlace>;
  activeServerPlaceId?: string | null;
  readyServerPlaceId?: string | null;
  onServer?: (placeId: string, file?: string) => void;
  onServerFile?: (target: ServerFileTarget) => Promise<void>;
  sources: Record<SourceRow, SourceItem[]> | null;
  filesCount?: number | null;
  filesFilter?: 'all' | SourceRow;
  partial: boolean;
  adding: boolean;
  values: LiveValues | null;
  onLayout: (id: string) => void;
  onOpenChatOnly?: (conversationId: string) => void;
  onAskInWorkspace?: (compositionId: string) => void;
  onNewLayout?: () => void;
  onCloseLayout?: (id: string) => void;
  onBatchRemove?: (batch: { workspaceIds: string[]; conversations: Array<{ id: string; title: string }> }) => Promise<void> | void;
  onRenameLayout?: (id: string, title: string) => void;
  onRenameSession?: (conversationId: string, title: string) => void;
  onNewTask: () => void;
  onSection: (section: Section) => void;
  onSources: (row: SourceRow) => void;
  onFile: (row: SourceRow, item: SourceItem) => void;
  onValue: (language: ValueLanguage, name: string, notebook?: string) => void;
  onVariables: () => void;
  onAddSource: () => void;
  localApps?: readonly LocalAppSummary[];
  extensionApps?: ReadonlyArray<{ id: string; title: string; enabled: boolean }>;
  onOpenApp?: (id: string) => void;
  onRestartApp?: (id: string) => void;
  onStopApp?: (id: string) => void;
  onAddApp?: () => void;
  onEditApp?: (app: LocalAppSummary) => void;
  onRemoveApp?: (id: string) => void;
  onOpenExtensionApp?: (pluginId: string) => void;
}) {
  const { t } = useLanguage();
  const openKey = 'rho.sources.fold.v2:' + project.id;
  const [foldPrefs, setFoldPrefs] = useState<FoldPrefs>(() => readFoldPrefs(openKey));
  const [wsFilter, setWsFilterState] = useState<WorkspaceFilter>(() => readFilter(project.id));
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [rowMenu, setRowMenu] = useState<{ kind: 'session' | 'manual'; id: string } | null>(null);
  const [appMenuId, setAppMenuId] = useState<string | null>(null);
  const appMenuAnchors = useRef(new Map<string, HTMLElement | null>());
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

  useEffect(() => { setFoldPrefs(readFoldPrefs(openKey)); }, [openKey]);
  useEffect(() => {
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

  const shownRow = current.startsWith('file:') ? current.split(':')[1] as SourceRow : current.startsWith('sources:') ? current.split(':')[1] as SourceRow : null;
  const sourceCounts = useMemo(() => {
    const counts: Partial<Record<SourceRow, number>> = {};
    for (const kind of sourceRowOrder) counts[kind] = sources?.[kind]?.length ?? 0;
    return counts;
  }, [sources]);
  const filePlan = useMemo(
    () => planSidebarFiles(sourceRowOrder, sourceCounts, { partial, activeKind: shownRow }),
    [sourceCounts, partial, shownRow],
  );
  // Kept version counts per project path for subtle `v2`/`v3` provenance badges in Sources -> Files.
  const versionCounts = useMemo(() => {
    const byPath = new Map<string, Set<string>>();
    for (const r of snapshot?.resources ?? []) {
      const p = reviewPath(r);
      if (!p) continue;
      let set = byPath.get(p);
      if (!set) { set = new Set(); byPath.set(p, set); }
      set.add(r.version);
    }
    const counts = new Map<string, number>();
    for (const [p, set] of byPath) if (set.size > 1) counts.set(p, set.size);
    return counts;
  }, [snapshot?.resources]);
  const hasAnyFiles = filePlan.totalGrouped > 0 || (filesCount !== null && filesCount > 0);
  function isRowOpen(row: string, defaultOpen: boolean) {
    if (foldPrefs.open.includes(row)) return true;
    if (foldPrefs.closed.includes(row)) return false;
    return defaultOpen;
  }
  function toggleRow(row: string, currentlyOpen: boolean) {
    const next: FoldPrefs = currentlyOpen
      ? { open: foldPrefs.open.filter(r => r !== row), closed: [...new Set([...foldPrefs.closed, row])] }
      : { open: [...new Set([...foldPrefs.open, row])], closed: foldPrefs.closed.filter(r => r !== row) };
    setFoldPrefs(next);
    try { sessionStorage.setItem(openKey, JSON.stringify(next)); } catch {}
  }
  const filesOpen = isRowOpen('files', hasAnyFiles) || !!shownRow;
  const variablesOpen = isRowOpen('variables', false);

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

  const count = (value: number | null | undefined) => value === null || value === undefined ? undefined
    : { title: partial ? t.atLeastFiles(value) : t.fileCount(value), node: <span className="nav-row-count" aria-hidden="true">{value}{partial ? '+' : ''}</span> };
  const filesExtra = count(filesCount);

  function menuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowDown') { event.preventDefault(); stepFocus(event.currentTarget, document.activeElement, 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); stepFocus(event.currentTarget, document.activeElement, -1); }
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
            <input
              ref={el => { if (el && editRef.current !== el) { editRef.current = el; el.focus(); el.select(); } }}
              className="nav-rename-input"
              value={editing.draft}
              maxLength={60}
              aria-label={uiText("Rename ") + wsName}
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
            />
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
          <input
            ref={el => { if (el && editRef.current !== el) { editRef.current = el; el.focus(); el.select(); } }}
            className="nav-rename-input"
            value={editing.draft}
            maxLength={80}
            aria-label={uiText("Rename ") + s.title}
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
          />
        </div>
      );
    }

    const crossOrigin = s.originAgent && s.originAgent !== s.agent ? s.originAgent : null;
    const canSelect = canTrashSession(s);
    const isSelected = selecting && selectedSet.has(menuKey);
    const hasMenu = !selecting;
    const actionCount = selecting ? 0 : (onRenameSession ? 1 : 0) + 1;
    const rowClass = 'nav-ws-row conversation'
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
    <nav aria-label={getLanguage().t.project} className="project-sections">
      {places && (
        <div className="nav-group nav-places">
          {places.map(p => (
            <button key={p.key} className="nav-row" aria-current={p.current ? 'page' : undefined} onClick={p.run}>
              <Icon name={p.icon} size={17} />
              <span className="nav-row-name">{p.label}</span>
              {p.count ? <span className="nav-row-count" aria-hidden="true">{p.count}</span> : null}
            </button>
          ))}
        </div>
      )}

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

      <div className="nav-section nav-sources">
        <div className="nav-heading">
          <span className="section-label" id="nav-sources">{getLanguage().t.sourceTitle}</span>
          <button className="icon-button nav-add" aria-label={getLanguage().t.addSource} title={getLanguage().t.addSource} disabled={adding} onClick={onAddSource}><Icon name="plus" size={15} /></button>
        </div>
        <div role="group" aria-labelledby="nav-sources" className="nav-group">
          <div className={'nav-source' + (filesOpen ? ' open' : '')}>
            <div className="nav-folding">
              <button className="nav-row" title={(filesExtra ? filesExtra.title + ' · ' : '') + getLanguage().t.filesInWorkspace} aria-current={current === 'files' ? 'page' : undefined} onClick={() => onSection('files')}>
                <Icon name="folder" size={17} /><span className="nav-row-name">{getLanguage().t.files}</span>{filesExtra?.node}
              </button>
              {(hasAnyFiles || sources === null || !!shownRow) && (
                <button className="icon-button nav-fold" aria-label={filesOpen ? getLanguage().t.hideGroups : getLanguage().t.showGroups} title={filesOpen ? uiText("Collapse files") : uiText("Expand files")} aria-expanded={filesOpen} aria-controls="nav-file-groups" onClick={() => toggleRow('files', filesOpen)}>
                  <span className="nav-twisty" aria-hidden="true"><Icon name="chevron" size={12} stroke={2} /></span>
                </button>
              )}
            </div>
            {filesOpen && (
              sources === null ? (
                <p id="nav-file-groups" className="nav-files-note" role="status">{uiText("Reading files…")}</p>
              ) : filePlan.flattenSingleGroup ? (
                <SourceFiles
                  id="nav-file-groups"
                  kind={filePlan.flattenSingleGroup}
                  label={sourceLabels[filePlan.flattenSingleGroup]}
                  items={sources[filePlan.flattenSingleGroup]}
                  versionCounts={versionCounts}
                  partial={partial}
                  current={current}
                  rootInline
                  onFile={item => onFile(filePlan.flattenSingleGroup!, item)}
                  onAll={() => onSources(filePlan.flattenSingleGroup!)}
                />
              ) : filePlan.visibleGroups.length > 0 ? (
                <div id="nav-file-groups" className="nav-subgroups" role="group" aria-label={getLanguage().t.groups}>
                  {filePlan.visibleGroups.map(kind => {
                    const icon = sourceIcons[kind], label = t[kind];
                    const items = sources?.[kind] ?? null;
                    const open = isRowOpen(kind, filePlan.autoExpandGroups) || shownRow === kind;
                    const extra = count(items?.length);
                    const toggleGroup = open ? t.hideCategory(label) : t.listCategory(label);
                    const active = current === 'sources:' + kind || (current === 'files' && filesFilter === kind);
                    return (
                      <div key={kind} className={'nav-source nav-subgroup' + (open ? ' open' : '')}>
                        <div className="nav-folding">
                          <button className="nav-row nav-subrow" title={(extra ? extra.title + ' · ' : '') + t.filterBy(label)} aria-current={active ? 'page' : undefined} onClick={() => onSources(kind)}>
                            <Icon name={icon} size={15} /><span className="nav-row-name">{label}</span>{extra?.node}
                          </button>
                          <button className="icon-button nav-fold" aria-label={toggleGroup} title={toggleGroup} aria-expanded={open} aria-controls={'nav-files-' + kind} onClick={() => toggleRow(kind, open)}>
                            <span className="nav-twisty" aria-hidden="true"><Icon name="chevron" size={11} stroke={2} /></span>
                          </button>
                        </div>
                        {open && <SourceFiles id={'nav-files-' + kind} kind={kind} label={label} items={items} versionCounts={versionCounts} partial={partial} current={current} onFile={item => onFile(kind, item)} onAll={() => onSources(kind)} />}
                      </div>
                    );
                  })}
                </div>
              ) : filesCount && filesCount > 0 ? (
                <div id="nav-file-groups" className="nav-files-note">
                  <button type="button" className="nav-more" onClick={() => onSection('files')}>{uiText("Browse all")} {filesCount} {uiText("files")}</button>
                </div>
              ) : (
                <p id="nav-file-groups" className="nav-files-note">{uiText("No files yet")}</p>
              )
            )}
          </div>
          {servers?.map(server => {
            const warm = server.placeId === activeServerPlaceId || server.placeId === readyServerPlaceId;
            const serverKey = 'server:' + server.placeId;
            const serverOpen = isRowOpen(serverKey, warm);
            return (
              <ServerFilesRow
                key={server.placeId}
                client={client}
                projectId={project.id}
                server={server}
                open={serverOpen}
                active={server.placeId === activeServerPlaceId}
                onToggle={() => toggleRow(serverKey, serverOpen)}
                onOpen={(file) => onServer?.(server.placeId, file)}
                onOpenFile={onServerFile}
              />
            );
          })}
          {values && <ValuesRow key="variables" values={values} names={snapshot ? notebookNames(snapshot.compositions) : {}} open={variablesOpen} onFold={() => toggleRow('variables', variablesOpen)} onValue={onValue} onOpen={onVariables} onNotebook={() => onSection('notebook')} />}
        </div>
      </div>

      {(onOpenApp || onAddApp) && (() => {
        const apps = localApps ?? [];
        const extApps = (extensionApps ?? []).filter(e => e.enabled);
        const menuApp = appMenuId ? apps.find(a => a.id === appMenuId) ?? null : null;
        return (
          <section className="nav-section nav-apps" aria-labelledby="nav-apps">
            <div className="nav-heading">
              <span className="section-label" id="nav-apps">{uiText("Apps")}</span>
              {onAddApp && (
                <button
                  type="button"
                  className="icon-button nav-add"
                  aria-label={uiText("Add local app")}
                  title={uiText("Add local app…")}
                  onClick={onAddApp}
                >
                  <Icon name="plus" size={15} />
                </button>
              )}
            </div>
            <div role="group" aria-labelledby="nav-apps" className="nav-group">
              {apps.map(app => {
                const active = current === 'app:' + app.id;
                const menuOpen = appMenuId === app.id;
                return (
                  <div
                    key={app.id}
                    className={'nav-app-row' + (menuOpen ? ' menu-open' : '')}
                    onContextMenu={event => {
                      event.preventDefault();
                      setAppMenuId(app.id);
                    }}
                  >
                    <button
                      type="button"
                      className="nav-row nav-app-btn"
                      aria-current={active ? 'page' : undefined}
                      title={app.description}
                      onClick={() => onOpenApp?.(app.id)}
                    >
                      <Icon name={app.icon} size={16} />
                      <span className="nav-row-name">{app.name}</span>
                      {app.status !== 'stopped' && (
                        <span className={'nav-app-dot ' + app.status} aria-hidden="true" />
                      )}
                    </button>
                    <button
                      ref={el => { appMenuAnchors.current.set(app.id, el); }}
                      type="button"
                      className="icon-button nav-app-more"
                      aria-haspopup="menu"
                      aria-expanded={menuOpen}
                      aria-label={uiText("App actions for ") + app.name}
                      title={uiText("App actions")}
                      onClick={event => {
                        event.stopPropagation();
                        setAppMenuId(prev => (prev === app.id ? null : app.id));
                      }}
                    >
                      <Icon name="more-vertical" size={14} />
                    </button>
                  </div>
                );
              })}
              {extApps.map(ext => (
                <button
                  key={'ext:' + ext.id}
                  type="button"
                  className="nav-row"
                  title={ext.title}
                  onClick={() => onOpenExtensionApp?.(ext.id)}
                >
                  <Icon name="plugins" size={16} />
                  <span className="nav-row-name">{ext.title}</span>
                </button>
              ))}
              {apps.length === 0 && extApps.length === 0 && onAddApp && (
                <button type="button" className="nav-row nav-app-empty" onClick={onAddApp}>
                  <Icon name="plus" size={15} />
                  <span className="nav-row-name">{uiText("Add local web app…")}</span>
                </button>
              )}
            </div>
            {menuApp && (
              <AnchoredPopover
                open
                anchor={appMenuAnchors.current.get(menuApp.id) ?? null}
                placement="bottom-start"
                role="menu"
                label={uiText("App actions for ") + menuApp.name}
                className="nav-ws-pop"
                autoFocusFirst
                onClose={refocus => {
                  const id = menuApp.id;
                  setAppMenuId(null);
                  if (refocus) appMenuAnchors.current.get(id)?.focus({ preventScroll: true });
                }}
                onKeyDown={menuKeyDown}
              >
                <button type="button" role="menuitem" data-item className="nav-ws-pop-item" onClick={() => { setAppMenuId(null); onOpenApp?.(menuApp.id); }}>
                  <Icon name={menuApp.icon} size={14} /><span>{uiText("Open")}</span>
                </button>
                {menuApp.status === 'running' && onRestartApp && (
                  <button type="button" role="menuitem" data-item className="nav-ws-pop-item" onClick={() => { setAppMenuId(null); onRestartApp(menuApp.id); }}>
                    <Icon name="retry" size={14} /><span>{uiText("Restart")}</span>
                  </button>
                )}
                {menuApp.status === 'running' && onStopApp && (
                  <button type="button" role="menuitem" data-item className="nav-ws-pop-item" onClick={() => { setAppMenuId(null); onStopApp(menuApp.id); }}>
                    <Icon name="pause" size={14} /><span>{menuApp.managed ? uiText("Stop") : uiText("Disconnect")}</span>
                  </button>
                )}
                {menuApp.kind === 'custom' && onEditApp && (
                  <button type="button" role="menuitem" data-item className="nav-ws-pop-item" onClick={() => { setAppMenuId(null); onEditApp(menuApp); }}>
                    <Icon name="pencil" size={14} /><span>{uiText("Edit…")}</span>
                  </button>
                )}
                {menuApp.kind === 'custom' && onRemoveApp && (
                  <>
                    <div className="nav-ws-pop-sep" role="separator" />
                    <button type="button" role="menuitem" data-item className="nav-ws-pop-item danger" onClick={() => { setAppMenuId(null); onRemoveApp(menuApp.id); }}>
                      <Icon name="trash" size={14} /><span>{uiText("Remove")}</span>
                    </button>
                  </>
                )}
              </AnchoredPopover>
            )}
          </section>
        );
      })()}
    </nav>
  );
}

const sourceIcons: Record<SourceRow, IconName> = {
  data: 'table', code: 'code', workflows: 'workflow', results: 'chart', reports: 'report',
  notes: 'document', references: 'book', environment: 'tool',
};
// The sidebar holds this many files of a kind; the rest are on the kind's own page.
export const sidebarFiles = 40;
// The files of one kind, adapting cleanly from tiny projects to hundreds of files:
// small lists open directly; large groups add an inline filter, collapsible folder
// buckets when multi-folder, and progressive slices with a link to the full Files view.
function SourceFiles({ id, kind, label, items, versionCounts, partial, current, rootInline = false, onFile, onAll }: {
  id: string; kind: SourceRow; label: string; items: SourceItem[] | null; versionCounts?: ReadonlyMap<string, number>; partial: boolean; current: string; rootInline?: boolean; onFile: (item: SourceItem) => void; onAll: () => void;
}) {
  const { t } = useLanguage();
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState('');
  const [flatLimit, setFlatLimit] = useState<number>(sidebarFileLimits.initialFlatSlice);
  const [openFolders, setOpenFolders] = useState<string[]>([]);
  const [folderLimits, setFolderLimits] = useState<Record<string, number>>({});
  const [visibleFolders, setVisibleFolders] = useState<number>(sidebarFileLimits.initialFolderBuckets);

  useEffect(() => {
    setQuery('');
    setFlatLimit(sidebarFileLimits.initialFlatSlice);
    setVisibleFolders(sidebarFileLimits.initialFolderBuckets);
    setFolderLimits({});
  }, [kind]);

  // Moving with the arrow keys on the page keeps the shown file in sight here.
  useEffect(() => { list.current?.querySelector('[aria-current=page]')?.scrollIntoView({ block: 'nearest' }); }, [current]);

  const activeItem = useMemo(
    () => (items ?? []).find(item => current === 'file:' + kind + ':' + item.key) ?? null,
    [items, current, kind],
  );
  useEffect(() => {
    if (activeItem) setOpenFolders(prev => (prev.includes(activeItem.folder) ? prev : [...prev, activeItem.folder]));
  }, [activeItem]);

  const safeItems = items ?? [];
  const trimmed = query.trim();
  const filtered = useMemo(() => (trimmed ? filterSidebarFiles(safeItems, trimmed) : safeItems), [safeItems, trimmed]);
  const buckets = useMemo(() => groupSidebarFilesByFolder(filtered), [filtered]);

  if (!items) return <p id={id} className="nav-files-note" role="status">{t.folderReading}</p>;
  if (!items.length) return <p id={id} className="nav-files-note">{partial ? t.noneRead : t.noneYet}</p>;

  const isLarge = items.length > sidebarFileLimits.largeGroup;
  const useFolderBuckets = isLarge && !trimmed && buckets.length > 1;

  function move(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = [...event.currentTarget.closest('.nav-files')!.querySelectorAll<HTMLButtonElement>('.nav-file')];
    const at = buttons.indexOf(event.currentTarget), to = buttons[at + (event.key === 'ArrowDown' ? 1 : -1)];
    if (!to) return;
    event.preventDefault(); to.focus(); to.click();
  }

  function toggleFolder(folder: string) {
    setOpenFolders(prev => (prev.includes(folder) ? prev.filter(f => f !== folder) : [...prev, folder]));
  }

  const listClass = 'nav-files' + (rootInline ? ' nav-files-inline' : '') + (isLarge ? ' nav-files-bounded' : '');
  const cap = Math.min(flatLimit, sidebarFileLimits.maxSidebarSlice);
  const shown = filtered.slice(0, isLarge ? cap : sidebarFiles);
  const showInlineFolders = !useFolderBuckets && new Set(shown.map(item => item.folder)).size > 1;

  return (
    <div id={id} className={'nav-files-wrap' + (rootInline ? ' inline' : '')}>
      {isLarge && (
        <div className="nav-files-filter">
          <Icon name="search" size={12} />
          <input
            type="search"
            value={query}
            placeholder={uiText("Filter {0} {1}…", items.length, label.toLowerCase())}
            aria-label={uiText("Filter {0}", label)}
            onChange={e => { setQuery(e.target.value); setFlatLimit(sidebarFileLimits.initialFlatSlice); }}
          />
          {trimmed && (
            <button type="button" className="nav-files-filter-clear" aria-label={uiText("Clear file filter")} onClick={() => setQuery('')}>
              <Icon name="close" size={11} />
            </button>
          )}
        </div>
      )}
      <ul ref={list} className={listClass} aria-label={label}>
        {useFolderBuckets ? (
          <>
            {buckets.slice(0, visibleFolders).map(bucket => {
              const folderOpen = openFolders.includes(bucket.folder);
              const limit = folderLimits[bucket.folder] ?? sidebarFileLimits.initialFolderFiles;
              const folderShown = bucket.items.slice(0, Math.min(limit, sidebarFileLimits.maxSidebarSlice));
              const remainingInFolder = bucket.items.length - folderShown.length;
              return (
                <li key={bucket.folder} className="nav-folder-bucket">
                  <button
                    type="button"
                    className="nav-folder-toggle"
                    aria-expanded={folderOpen}
                    title={`${bucket.folder} · ${bucket.items.length} ${bucket.items.length === 1 ? 'file' : 'files'}`}
                    onClick={() => toggleFolder(bucket.folder)}
                  >
                    <span className="nav-twisty" aria-hidden="true"><Icon name="chevron" size={10} stroke={2.1} /></span>
                    <Icon name="folder" size={13} stroke={1.7} />
                    <span className="nav-folder-name">{bucket.folder}</span>
                    <span className="nav-row-count" aria-hidden="true">{bucket.items.length}</span>
                  </button>
                  {folderOpen && (
                    <ul className="nav-folder-files">
                      {folderShown.map(item => {
                        const vers = versionCounts?.get(item.path);
                        return (
                          <li key={item.key}>
                            <button className="nav-file" title={vers ? uiText("{0} · {1} kept versions", item.path, vers) : item.path} aria-current={current === 'file:' + kind + ':' + item.key ? 'page' : undefined} onClick={() => onFile(item)} onKeyDown={move}>
                              <Icon name={fileIcon(item)} size={14} stroke={1.7} /><span>{item.name}</span>
                              {vers && <small className="nav-file-ver">v{vers}</small>}
                            </button>
                          </li>
                        );
                      })}
                      {remainingInFolder > 0 && (
                        <li className="nav-files-more-row">
                          {folderShown.length < sidebarFileLimits.maxSidebarSlice && (
                            <button
                              type="button"
                              className="nav-more"
                              onClick={() => setFolderLimits(prev => ({ ...prev, [bucket.folder]: Math.min(limit + sidebarFileLimits.sliceStep, sidebarFileLimits.maxSidebarSlice) }))}
                            >
                              {uiText("Show")} {Math.min(remainingInFolder, sidebarFileLimits.sliceStep)} {uiText("more")}
                            </button>
                          )}
                          <button type="button" className="nav-more" onClick={onAll}>{uiText("Open in Files")}</button>
                        </li>
                      )}
                    </ul>
                  )}
                </li>
              );
            })}
            {buckets.length > visibleFolders && (
              <li className="nav-files-more-row">
                <button type="button" className="nav-more" onClick={() => setVisibleFolders(v => v + sidebarFileLimits.initialFolderBuckets)}>
                  {uiText("Show")} {Math.min(buckets.length - visibleFolders, sidebarFileLimits.initialFolderBuckets)} {uiText("more folders")}
                </button>
                <button type="button" className="nav-more" onClick={onAll}>{uiText("All")} {items.length} {uiText("in Files")}</button>
              </li>
            )}
          </>
        ) : shown.length > 0 ? (
          <>
            {shown.map((item, index) => {
              const vers = versionCounts?.get(item.path);
              return (
                <li key={item.key}>
                  {showInlineFolders && item.folder !== shown[index - 1]?.folder && <span className="nav-folder" title={item.folder}>{item.folder}</span>}
                  <button className="nav-file" title={vers ? uiText("{0} · {1} kept versions", item.path, vers) : item.path} aria-current={current === 'file:' + kind + ':' + item.key ? 'page' : undefined} onClick={() => onFile(item)} onKeyDown={move}>
                    <Icon name={fileIcon(item)} size={14} stroke={1.7} /><span>{item.name}</span>
                    {vers && <small className="nav-file-ver">v{vers}</small>}
                  </button>
                </li>
              );
            })}
            {filtered.length > shown.length && (
              <li className="nav-files-more-row">
                {isLarge && shown.length < sidebarFileLimits.maxSidebarSlice && (
                  <button type="button" className="nav-more" onClick={() => setFlatLimit(v => Math.min(v + sidebarFileLimits.sliceStep, sidebarFileLimits.maxSidebarSlice))}>
                    {uiText("Show")} {Math.min(filtered.length - shown.length, sidebarFileLimits.sliceStep)} {uiText("more")}
                  </button>
                )}
                <button type="button" className="nav-more" onClick={onAll}>{uiText("All")} {items.length} {uiText("in Files")}</button>
              </li>
            )}
          </>
        ) : (
          <li><span className="nav-files-note">{uiText("No files match “")}{trimmed}”.</span></li>
        )}
      </ul>
    </div>
  );
}

// A remote server location in Sources: stays collapsed when cold so opening a project never
// triggers unsolicited SSH calls, auto-expands when already active/connected, and lazily lists
// remote folders with adaptive filtering and pagination for large HPC directories.
type RemoteListing = { entries: KernelPlaceListOutput['entries']; cut: boolean; omitted: number } | { problem: string } | 'reading';
const remoteEntryIcon = (name: string): IconName => {
  const cat = kindOf(name);
  return cat === 'figures' ? 'image' : cat === 'code' ? 'code' : cat === 'notes' ? 'document' : cat ? 'table' : 'file';
};
const remoteCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const binaryRemoteExt = /\.(png|jpe?g|gif|webp|tiff?|pdf|rds|rda|rdata|h5|h5ad|hdf5|bam|sam|gz|bz2|xz|zst|zip|tar|tgz|xlsx|xls|docx|pptx|parquet|feather|arrow|bin|so|dylib|o|pyc)$/i;

function ServerFilesRow({
  client,
  projectId,
  server,
  open,
  active,
  onToggle,
  onOpen,
  onOpenFile,
}: {
  client?: BrowserClient;
  projectId: string;
  server: ServerPlace;
  open: boolean;
  active: boolean;
  onToggle: () => void;
  onOpen: (file?: string) => void;
  onOpenFile?: (target: ServerFileTarget) => Promise<void>;
}) {
  const [listings, setListings] = useState<Record<string, RemoteListing>>({});
  const [openDirs, setOpenDirs] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [sliceLimits, setSliceLimits] = useState<Record<string, number>>({});
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const reads = useRef(0);

  useEffect(() => {
    reads.current++;
    setListings({});
    setOpenDirs([]);
    setQuery('');
    setSliceLimits({});
    setOpeningPath(null);
  }, [projectId, server.placeId]);

  async function readDir(dirPath: string, force = false) {
    if (!client) return;
    if (!force && listings[dirPath] && listings[dirPath] !== 'reading') return;
    const token = reads.current;
    setListings(prev => ({ ...prev, [dirPath]: 'reading' }));
    try {
      const result = await client.call('kernel.place.list', { projectId, placeId: server.placeId, ...(dirPath ? { path: dirPath } : {}) });
      if (reads.current !== token) return;
      setListings(prev => ({
        ...prev,
        [dirPath]: { entries: result.entries, cut: !!result.cut, omitted: result.omitted ?? 0 },
      }));
    } catch (error) {
      if (reads.current !== token) return;
      setListings(prev => ({
        ...prev,
        [dirPath]: { problem: error instanceof Error ? error.message : uiText("Cannot read remote folder.") },
      }));
    }
  }

  useEffect(() => {
    if (open && client && !listings['']) void readDir('');
  }, [open, client, projectId, server.placeId]);

  function toggleDir(dirPath: string) {
    if (openDirs.includes(dirPath)) {
      setOpenDirs(prev => prev.filter(p => p !== dirPath && !p.startsWith(dirPath + '/')));
      return;
    }
    setOpenDirs(prev => [...prev, dirPath]);
    if (!listings[dirPath]) void readDir(dirPath);
  }

  async function openRemoteEntry(fullPath: string) {
    if (!onOpenFile || binaryRemoteExt.test(fullPath)) {
      onOpen(fullPath);
      return;
    }
    setOpeningPath(fullPath);
    try {
      await onOpenFile({
        path: fullPath,
        server: {
          placeId: server.placeId,
          destination: server.destination,
          via: server.via,
          folder: server.folder,
        },
      });
    } catch {
      onOpen(fullPath);
    } finally {
      setOpeningPath(curr => (curr === fullPath ? null : curr));
    }
  }

  const rootListing = listings[''];
  const rootEntries = rootListing && rootListing !== 'reading' && 'entries' in rootListing
    ? rootListing.entries.filter(e => !e.name.startsWith('.'))
    : null;
  const rootCut = !!(rootListing && rootListing !== 'reading' && 'cut' in rootListing && (rootListing.cut || rootListing.omitted > 0));
  const isLargeRoot = (rootEntries?.length ?? 0) > sidebarFileLimits.largeGroup;
  const trimmed = query.trim().toLocaleLowerCase();

  function renderDirEntries(dirPath: string, depth: number) {
    const listing = listings[dirPath];
    if (!listing || listing === 'reading') {
      return <li key=":reading"><span className="nav-files-note">{uiText("Reading remote folder…")}</span></li>;
    }
    if ('problem' in listing) {
      return (
        <li key=":problem">
          <div className="nav-files-note" role="alert">
            <span>{listing.problem}</span>
            <button type="button" className="nav-more" onClick={() => void readDir(dirPath, true)}>{getLanguage().t.tryAgain}</button>
          </div>
        </li>
      );
    }
    const visible = listing.entries
      .filter(e => !e.name.startsWith('.'))
      .filter(e => !trimmed || dirPath !== '' || e.name.toLocaleLowerCase().includes(trimmed))
      .sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || remoteCollator.compare(a.name, b.name));
    if (!visible.length) {
      return (
        <li key=":empty">
          <span className="nav-files-note">{trimmed && dirPath === '' ? uiText("No items match “{0}”.", query.trim()) : uiText("Empty folder")}</span>
        </li>
      );
    }
    const defaultCap = depth === 0 ? sidebarFileLimits.initialFlatSlice : sidebarFileLimits.initialFolderFiles;
    const limit = Math.min(sliceLimits[dirPath] ?? defaultCap, sidebarFileLimits.maxSidebarSlice);
    const shown = visible.slice(0, limit);
    const remaining = visible.length - shown.length;
    const moreOnServer = listing.cut || listing.omitted > 0;

    return (
      <>
        {shown.map(entry => {
          const fullPath = dirPath ? dirPath + '/' + entry.name : entry.name;
          if (entry.kind === 'folder') {
            const dirOpen = openDirs.includes(fullPath);
            const canNest = depth < 3;
            return (
              <li key={fullPath} className="nav-folder-bucket">
                <button
                  type="button"
                  className="nav-folder-toggle"
                  aria-expanded={canNest ? dirOpen : undefined}
                  title={fullPath}
                  onClick={() => (canNest ? toggleDir(fullPath) : onOpen(fullPath))}
                >
                  <span className="nav-twisty" aria-hidden="true"><Icon name="chevron" size={10} stroke={2.1} /></span>
                  <Icon name="folder" size={13} stroke={1.7} />
                  <span className="nav-folder-name">{entry.name}</span>
                </button>
                {canNest && dirOpen && (
                  <ul className="nav-folder-files">
                    {renderDirEntries(fullPath, depth + 1)}
                  </ul>
                )}
              </li>
            );
          }
          return (
            <li key={fullPath}>
              <button
                type="button"
                className="nav-file"
                disabled={openingPath === fullPath}
                title={`${server.label}:${fullPath}`}
                onClick={() => void openRemoteEntry(fullPath)}
              >
                <Icon name={remoteEntryIcon(entry.name)} size={14} stroke={1.7} />
                <span>{entry.name}</span>
              </button>
            </li>
          );
        })}
        {(remaining > 0 || moreOnServer) && (
          <li className="nav-files-more-row">
            {remaining > 0 && shown.length < sidebarFileLimits.maxSidebarSlice && (
              <button
                type="button"
                className="nav-more"
                onClick={() => setSliceLimits(prev => ({ ...prev, [dirPath]: Math.min(limit + sidebarFileLimits.sliceStep, sidebarFileLimits.maxSidebarSlice) }))}
              >
                {uiText("Show")} {Math.min(remaining, sidebarFileLimits.sliceStep)} {uiText("more")}
              </button>
            )}
            <button type="button" className="nav-more" onClick={() => onOpen(dirPath || undefined)}>
              {moreOnServer ? uiText("All {0}+ in Files", visible.length) : uiText("Open in Files")}
            </button>
          </li>
        )}
      </>
    );
  }

  return (
    <div className={'nav-source' + (open ? ' open' : '')}>
      <div className="nav-folding">
        <button
          type="button"
          className="nav-row"
          title={uiText("Open in Files · ") + server.folder}
          aria-label={uiText("Files on ") + server.label}
          aria-current={active ? 'true' : undefined}
          onClick={() => onOpen()}
        >
          <Icon name="server" size={17} />
          <span className="nav-row-name">{server.label}</span>
          {rootEntries && <span className="nav-row-count" aria-hidden="true">{rootEntries.length}{rootCut ? '+' : ''}</span>}
        </button>
        {client && (
          <button
            type="button"
            className="icon-button nav-fold"
            aria-label={(open ? uiText("Hide files on ") : uiText("List files on ")) + server.label}
            title={(open ? uiText("Collapse ") : uiText("Browse files on ")) + server.label}
            aria-expanded={open}
            aria-controls={'nav-server-' + server.placeId}
            onClick={onToggle}
          >
            <span className="nav-twisty" aria-hidden="true"><Icon name="chevron" size={12} stroke={2} /></span>
          </button>
        )}
      </div>
      {open && client && (
        <div id={'nav-server-' + server.placeId} className="nav-files-wrap inline">
          {isLargeRoot && (
            <div className="nav-files-filter">
              <Icon name="search" size={12} />
              <input
                type="search"
                value={query}
                placeholder={uiText("Filter {0} items on {1}…", rootEntries!.length, server.label)}
                aria-label={uiText("Filter files on {0}", server.label)}
                onChange={e => { setQuery(e.target.value); setSliceLimits(prev => ({ ...prev, '': sidebarFileLimits.initialFlatSlice })); }}
              />
              {trimmed && (
                <button type="button" className="nav-files-filter-clear" aria-label={uiText("Clear filter")} onClick={() => setQuery('')}>
                  <Icon name="close" size={11} />
                </button>
              )}
            </div>
          )}
          <ul className={'nav-files nav-files-inline' + (isLargeRoot ? ' nav-files-bounded' : '')} aria-label={uiText("Files on ") + server.label}>
            {renderDirEntries('', 0)}
          </ul>
        </div>
      )}
    </div>
  );
}

// The live sessions' values — or saved checkpoint values ready to restore — as one more place in Sources: each session (by its notebook's name
// when more than one notebook has one), then its values by name with their type. A value opens in Studio beside the Notebook.
const sessionName = (s: LiveSession) => s.version?.replace(/^R version (\S+).*$/, 'R $1').replace(/^Python (\S+).*$/, 'Python $1') ?? (s.language === 'r' ? 'R' : 'Python');
function ValuesRow({ values, names, open, onFold, onValue, onOpen, onNotebook }: { values: LiveValues; names: Readonly<Record<string, string>>; open: boolean; onFold: () => void; onValue: (language: ValueLanguage, name: string, notebook?: string) => void; onOpen: () => void; onNotebook: () => void }) {
  const { t } = useLanguage();
  const several = new Set(values.sessions.map(s => s.notebook ?? '')).size > 1;
  const total = values.sessions.reduce((n, s) => n + s.variables.length + (s.variablesOmitted ?? 0), 0);
  const busy = values.sessions.some(s => s.state === 'busy');
  const allSaved = values.sessions.length > 0 && values.sessions.every(s => s.state === 'ended');
  const languages = [...new Set(values.sessions.map(s => s.language === 'r' ? 'R' : 'Python'))].join(t.listSeparator);
  const title = !values.read ? undefined : values.sessions.length ? (allSaved ? t.savedValues : t.sessionValues)(languages, total) : t.noLive;
  return <div className={'nav-source' + (open ? ' open' : '')}>
    <div className="nav-folding">
      <button className="nav-row" title={(title ? title + ' · ' : '') + t.showInWorkspace} onClick={onOpen}>
        <Icon name="list" size={17} /><span className="nav-row-name">{t.variables}</span>
        {busy && <span className="pulse-dot" aria-label={t.running} />}
        {values.sessions.length > 0 && <span className="nav-row-count" aria-hidden="true">{total}</span>}
      </button>
      <button className="icon-button nav-fold" aria-label={(open ? t.hideValues : t.showValues)} title={(open ? t.hideValues : t.showValues)} aria-expanded={open} aria-controls="nav-values" onClick={onFold}><span className="nav-twisty" aria-hidden="true"><Icon name="chevron" size={12} stroke={2} /></span></button>
    </div>
    {open && (!values.read ? <p id="nav-values" className="nav-files-note" role="status">{t.readingSessions}</p>
      : values.problem && !values.sessions.length ? <p id="nav-values" className="nav-files-note" role="alert">{values.problem}</p>
      : !values.sessions.length ? <div id="nav-values" className="nav-files-note">{t.noValuesHint}<button className="nav-more" onClick={onNotebook}>{t.openNotebook}</button></div>
      : <ul id="nav-values" className="nav-files nav-values" aria-label={t.variables}>
        {values.sessions.map(s => <Fragment key={(s.notebook ?? '') + '|' + s.language}>
          <li><span className="nav-folder">{sessionName(s)}{several ? ' · ' + notebookName(s.notebook, names) : ''}{s.state === 'busy' ? t.runningSuffix : s.state === 'ended' ? t.savedSuffix : ''}</span></li>
          {s.variables.length ? s.variables.slice(0, sidebarFiles).map(v => <li key={(s.notebook ?? '') + '|' + s.language + ':' + v.name}>
            <button className="nav-file nav-value" title={`${v.name} · ${v.type}${v.size ? ' · ' + v.size : ''}${v.summary ? '\n' + v.summary : ''}`} onClick={() => onValue(s.language, v.name, s.notebook)}>
              <span>{v.name}</span><small>{v.type}</small>
            </button>
          </li>) : <li><span className="nav-files-note nav-values-none">{t.noValues}</span></li>}
          {s.variables.length > sidebarFiles || s.variablesOmitted ? <li><button className="nav-more" onClick={onNotebook}>{t.allValues(s.variables.length + (s.variablesOmitted ?? 0))}</button></li> : null}
        </Fragment>)}
      </ul>)}
  </div>;
}
