import { uiText } from './i18n/messages.js';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ProjectSummary, WorkspaceSnapshot, CompositionSummary } from '../src/browser.js';
import type { StudioAgentItem } from '../src/studio-agents.js';
import { classifyManualWorkspace, savedConversationViewCount, sortManualWorkspaces, type WorkspaceFilter } from '../src/workspace-kinds.js';
import { compositionName, draftAgentWorkspace, hasCustomCompositionName, processConversation } from './canvas.js';
import { Icon } from './icons.js';
import { getLanguage, useLanguage } from './i18n/index.js';
import { when } from './home.js';
import { useImeGuard } from './platform.js';
import { AgentStateDot, type AgentGlyphState } from './agent-state-dot.js';
import { agentDisplayName, brandOf, ProviderMark } from './brand-marks.js';
import { AnchoredPopover, menuKeyDown } from './ui/index.js';
import './project-workspaces.css';

export function views(composition: CompositionSummary) { return getLanguage().t.viewCount(composition.views.length); }

// Each Agent session with its derived/saved Studio workspace.
export interface SessionRow { id: string; title: string; agent: string; originAgent?: string | null; running: boolean; waiting: boolean; state?: string; when: string; canTrash?: boolean }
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

type ClassifiedManualWorkspace = ReturnType<typeof classifyManualWorkspace>;

interface WorkspaceChildAgent {
  key: string;
  lead: string;
  trail: string | null;
  markName: string;
  glyph: AgentGlyphState;
  when: string | null;
  sessionId: string | null;
  conversationId: string | null;
  tooltip: string;
}

function studioStatusGlyph(status: StudioAgentItem['status']): AgentGlyphState {
  if (status === 'waiting-input' || status === 'rejected') return 'waiting';
  if (status === 'operating') return 'working';
  if (status === 'idle') return 'idle';
  if (status === 'connected') return 'connected';
  if (status === 'unknown') return 'unknown';
  return 'disconnected';
}

function sessionRowGlyph(s: SessionRow): AgentGlyphState {
  if (s.waiting) return 'waiting';
  if (s.running) return 'working';
  if (s.state === 'failed') return 'failed';
  if (s.state === 'stopped') return 'stopped';
  if (s.state === 'unknown') return 'unknown';
  return 'done';
}

function shortAgentLabel(raw: string): string {
  const cleaned = raw.replace(/\s*\(MCP\)$/i, '').trim();
  const parts = cleaned.split(/\s*·\s*/).filter(Boolean);
  return parts.length >= 2 ? parts.slice(1).join(' · ') : cleaned;
}

function cleanChildTrail(raw: string | null | undefined, lead: string, agentName: string): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/^Used\s+/i, '')
    .replace(/\s*\(MCP\)$/i, '')
    .replace(/\s*·\s*[a-z]+(?:\.[a-z0-9_-]+)+(?:\s*·\s*v\d+)?$/i, '')
    .trim();
  if (!cleaned) return null;
  const low = cleaned.toLowerCase();
  if (low === lead.toLowerCase() || low === agentName.toLowerCase() || low === 'working' || low === 'idle' || low === 'connected' || low === 'status unknown' || low === 'authorized') return null;
  return cleaned;
}

function buildWorkspaceChildren(
  items: readonly ClassifiedManualWorkspace[],
  sessions: readonly SessionRow[],
  studioAgents: readonly StudioAgentItem[],
  projectId: string,
): { childrenByWorkspace: Map<string, WorkspaceChildAgent[]>; nestedSessionIds: Set<string> } {
  const childrenByWorkspace = new Map<string, WorkspaceChildAgent[]>();
  const nestedSessionIds = new Set<string>();
  const sessionByConvId = new Map<string, SessionRow>();
  for (const s of sessions) {
    const cid = processConversation(s.id);
    if (cid) sessionByConvId.set(cid, s);
  }

  for (const item of items) {
    const wsId = item.composition.compositionId;
    const wsTitle = compositionName(wsId, projectId, item.composition.title).trim().toLowerCase();
    const rows: WorkspaceChildAgent[] = [];
    const seenKeys = new Set<string>();
    const collabPrincipals = new Set(item.collaborators.map(c => c.principal).filter((p): p is string => !!p));
    const collabNames = new Set(item.collaborators.flatMap(c => [c.name.toLowerCase(), shortAgentLabel(c.name).toLowerCase()]));

    const pushRow = (row: WorkspaceChildAgent) => {
      if (seenKeys.has(row.key)) return;
      seenKeys.add(row.key);
      rows.push(row);
      if (row.sessionId) nestedSessionIds.add(row.sessionId);
    };

    // 1. Live / observed Studio Agents bound to this workspace or matching a recorded collaborator principal.
    for (const agent of studioAgents) {
      const principalHit = Boolean(agent.principals?.some(p => collabPrincipals.has(p)));
      const wsHit = agent.activeWorkspaceId === wsId || (item.linkedSessionId && agent.conversationId === item.linkedSessionId);
      if (!principalHit && !wsHit) continue;
      const linkedSession = agent.conversationId ? sessionByConvId.get(agent.conversationId) : undefined;
      const lead = linkedSession?.title && !linkedSession.title.toLowerCase().includes(wsTitle)
        ? shortAgentLabel(linkedSession.title)
        : shortAgentLabel(agent.name);
      const trail = cleanChildTrail(agent.action, lead, agent.name) ?? cleanChildTrail(agent.detail, lead, agent.name);
      const rawGlyph = studioStatusGlyph(agent.status);
      const glyph = rawGlyph === 'unknown' && linkedSession && !linkedSession.running && !linkedSession.waiting && linkedSession.state !== 'unknown' && linkedSession.state !== 'failed'
        ? sessionRowGlyph(linkedSession)
        : rawGlyph;
      pushRow({
        key: agent.principals?.[0] ? `p:${agent.principals[0]}` : `a:${agent.key}`,
        lead,
        trail,
        markName: agent.markName,
        glyph,
        when: agent.lastAt || linkedSession?.when || null,
        sessionId: linkedSession?.id ?? null,
        conversationId: agent.conversationId ?? null,
        tooltip: `${agent.name}${trail ? ` · ${trail}` : ''}`,
      });
    }

    // 2. External/linked sessions whose linkedSessionId, title, or MCP collaborator label belongs to this workspace.
    for (const s of sessions) {
      if (nestedSessionIds.has(s.id)) continue;
      const cid = processConversation(s.id);
      const sTitleLower = s.title.trim().toLowerCase();
      const sShortLower = shortAgentLabel(s.title).toLowerCase();
      const isLinked = Boolean(item.linkedSessionId && cid === item.linkedSessionId);
      const isTitleMatch = !s.canTrash && wsTitle.length >= 2 && (sTitleLower === wsTitle || sTitleLower.startsWith(wsTitle + ' |') || sTitleLower.startsWith(wsTitle + ' ·'));
      const isCollabSession = !s.canTrash && (collabNames.has(sTitleLower) || collabNames.has(sShortLower));
      if (!isLinked && !isTitleMatch && !isCollabSession) continue;
      const lead = isTitleMatch
        ? (s.title.slice(wsTitle.length).replace(/^[\s|·:—-]+/, '').trim() || s.agent)
        : shortAgentLabel(s.title);
      pushRow({
        key: `s:${s.id}`,
        lead,
        trail: null,
        markName: s.agent,
        glyph: sessionRowGlyph(s),
        when: s.when || null,
        sessionId: s.id,
        conversationId: cid,
        tooltip: `${s.agent} · ${s.title}`,
      });
    }

    // 3. Recorded Agent collaborators on the workspace that aren't currently matched by a live session.
    for (const collab of item.collaborators) {
      const pKey = collab.principal ? `p:${collab.principal}` : `c:${collab.key}`;
      if (seenKeys.has(pKey)) continue;
      const short = shortAgentLabel(collab.name);
      if (rows.some(r => r.lead.toLowerCase() === short.toLowerCase() || r.tooltip.toLowerCase().includes(short.toLowerCase()))) continue;
      pushRow({
        key: pKey,
        lead: short,
        trail: null,
        markName: collab.markName,
        glyph: collab.live ? 'working' : 'done',
        when: null,
        sessionId: null,
        conversationId: null,
        tooltip: collab.role === 'creator' ? uiText("Created by {0}", collab.name) : collab.name,
      });
    }

    const rank = (g: AgentGlyphState) => (g === 'waiting' ? 0 : g === 'working' ? 1 : g === 'idle' || g === 'connected' ? 2 : g === 'unknown' ? 3 : 4);
    rows.sort((a, b) => rank(a.glyph) - rank(b.glyph) || (b.when ?? '').localeCompare(a.when ?? ''));
    if (rows.length > 0) childrenByWorkspace.set(wsId, rows);
  }

  return { childrenByWorkspace, nestedSessionIds };
}

interface ManualWorkspaceRowProps {
  item: ClassifiedManualWorkspace;
  childAgents: readonly WorkspaceChildAgent[];
  expanded: boolean;
  onToggleExpand: () => void;
  projectId: string;
  current: string;
  talking: string | null;
  isEditing: boolean;
  menuOpen: boolean;
  selecting: boolean;
  canSelect: boolean;
  isSelected: boolean;
  canRename: boolean;
  hasMenu: boolean;
  renameInput: ReactNode;
  setMenuAnchor: (el: HTMLElement | null) => void;
  onLayout: (id: string) => void;
  onActivateChild: (child: WorkspaceChildAgent) => void;
  onToggleSelect: (shiftKey: boolean) => void;
  onStartEdit: (title: string) => void;
  onOpenMenu: () => void;
  onToggleMenu: () => void;
}

function ManualWorkspaceRow({
  item, childAgents, expanded, onToggleExpand, projectId, current, talking, isEditing, menuOpen, selecting, canSelect, isSelected,
  canRename, hasMenu, renameInput, setMenuAnchor, onLayout, onActivateChild, onToggleSelect,
  onStartEdit, onOpenMenu, onToggleMenu,
}: ManualWorkspaceRowProps) {
  const c = item.composition;
  const wsName = compositionName(c.compositionId, projectId, c.title);
  const unnamed = !hasCustomCompositionName(c.compositionId, projectId, c.title) && (c.compositionId === 'workspace' || /^workspace-\d+$/.test(c.compositionId));
  const isAgent = item.ownership === 'agent';
  const isActiveWs = !selecting && current === 'studio:' + c.compositionId;
  const hasChildren = !selecting && childAgents.length > 0;
  const folded = hasChildren && childAgents.length > 3 && !expanded;
  const shownChildren = folded ? childAgents.slice(0, 2) : childAgents;
  const hiddenCount = childAgents.length - shownChildren.length;
  const leadGlyph: AgentGlyphState | null = childAgents.some(a => a.glyph === 'waiting')
    ? 'waiting'
    : childAgents.some(a => a.glyph === 'working')
      ? 'working'
      : item.live
        ? 'working'
        : null;
  const collabNames = item.collaborators.map(x => x.name).join(', ');
  const creatorDesc = item.creator
    ? (item.creator.isAgent ? uiText("Created by {0}", item.creator.name) : uiText("Created by you"))
    : (isAgent ? uiText("Agent workspace") : uiText("Personal workspace"));
  const extraCollabs = item.collaborators.filter(x => !item.creator || x.key !== item.creator.key);
  const actionCount = selecting ? 0 : (canRename ? 1 : 0) + (hasMenu ? 1 : 0);
  const rowClass = 'nav-closing nav-ws-row ' + item.ownership
    + (menuOpen ? ' menu-open' : '')
    + (isSelected ? ' selected' : '')
    + (selecting && !canSelect ? ' unselectable' : '')
    + (!isEditing && actionCount === 1 ? ' has-one-action' : !isEditing && actionCount === 2 ? ' has-two-actions' : '');

  const headerRow = (
    <div
      className={rowClass}
      onContextMenu={!selecting && hasMenu && !isEditing ? event => { event.preventDefault(); onOpenMenu(); } : undefined}
    >
      {isEditing ? (
        <div className="nav-row nav-workspace nav-editing" aria-current={isActiveWs ? 'page' : undefined}>
          <Icon name="layout" size={16} />
          {renameInput}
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
                + ' · ' + creatorDesc
                + (extraCollabs.length > 0 ? ` · ${uiText("Collaborators: {0}", extraCollabs.map(x => x.name).join(', '))}` : (isAgent && collabNames && !item.creator ? ` (${collabNames})` : ''))
                + (item.purpose ? `\n${item.purpose}` : '')
                + (canRename ? uiText("\nClick pencil or double-click to rename") : '')
          }
          aria-current={isActiveWs ? 'page' : undefined}
          onClick={event => {
            if (selecting) { onToggleSelect(event.shiftKey); return; }
            onLayout(c.compositionId);
          }}
          onDoubleClick={!selecting && canRename ? e => { e.preventDefault(); e.stopPropagation(); onStartEdit(wsName); } : undefined}
          onKeyDown={!selecting && canRename ? e => { if (e.key === 'F2') { e.preventDefault(); onStartEdit(wsName); } } : undefined}
        >
          {selecting ? (
            <span className="nav-ws-check" aria-hidden="true">
              {isSelected && <Icon name="check" size={11} stroke={2.6} />}
            </span>
          ) : (
            <span className="nav-ws-mark" aria-hidden="true">
              {leadGlyph ? <AgentStateDot state={leadGlyph} size="sm" title={null} /> : <Icon name="layout" size={15} />}
            </span>
          )}
          <span className="nav-row-name">{wsName}</span>
          <span className="nav-row-count" aria-hidden="true">{c.views.length}</span>
        </button>
      )}
      {!isEditing && actionCount > 0 && (
        <div className="nav-ws-actions">
          {canRename && (
            <button
              type="button"
              className="icon-button nav-ws-action-btn"
              aria-label={uiText("Rename ") + wsName}
              title={uiText("Rename workspace")}
              onClick={event => {
                event.stopPropagation();
                onStartEdit(wsName);
              }}
            >
              <Icon name="pencil" size={13} />
            </button>
          )}
          {hasMenu && (
            <button
              ref={setMenuAnchor}
              type="button"
              className="icon-button nav-ws-action-btn"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={uiText("Actions for ") + wsName}
              title={uiText("Workspace actions")}
              onClick={event => {
                event.stopPropagation();
                onToggleMenu();
              }}
            >
              <Icon name="more-vertical" size={14} />
            </button>
          )}
        </div>
      )}
    </div>
  );

  if (!hasChildren) return headerRow;

  return (
    <div className={'nav-ws-card' + (isActiveWs ? ' is-current' : '') + (leadGlyph ? ' is-live' : '')}>
      {headerRow}
      <div className="nav-ws-agents" role="group" aria-label={uiText("Agents")}>
        {shownChildren.map(child => {
          const isChildCurrent = Boolean(child.sessionId && (current === 'studio:' + child.sessionId || talking === child.sessionId));
          return (
            <button
              key={child.key}
              type="button"
              className={'nav-ws-agent-row' + (isChildCurrent ? ' is-current' : '')}
              title={child.tooltip}
              onClick={() => onActivateChild(child)}
            >
              <AgentStateDot state={child.glyph} size="sm" title={null} />
              <span className="nav-ws-agent-mark" aria-hidden="true">
                <ProviderMark name={child.markName} size={13} />
              </span>
              <span className="nav-ws-agent-label">
                <span className="nav-ws-agent-name">{child.lead}</span>
                {child.trail && <span className="nav-ws-agent-trail"> · {child.trail}</span>}
              </span>
              {child.when && <span className="nav-ws-agent-time">{shortWhen(child.when)}</span>}
            </button>
          );
        })}
        {childAgents.length > 3 && (
          <button type="button" className="nav-ws-agents-toggle" onClick={onToggleExpand}>
            <span>{expanded ? uiText("Hide") : uiText("{0} Agents", childAgents.length)}</span>
            {hiddenCount > 0 && <span className="nav-ws-agents-more">+{hiddenCount}</span>}
          </button>
        )}
      </div>
    </div>
  );
}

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
  const [expandedWsIds, setExpandedWsIds] = useState<string[]>([]);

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

  const { childrenByWorkspace, nestedSessionIds } = useMemo(
    () => buildWorkspaceChildren(agentManual, sessions, studioAgents, project.id),
    [agentManual, sessions, studioAgents, project.id],
  );
  const dedupedSessions = sessions.filter(s => {
    if (current === 'studio:' + s.id || talking === s.id) return true;
    // External/MCP sessions already nested inside their owning Agent workspace card stay grouped there.
    if (nestedSessionIds.has(s.id)) return false;
    return true;
  });
  const shownSessions = dedupedSessions.filter((s, i) => i < sessionRows || current === 'studio:' + s.id || talking === s.id);
  const agentTotal = agentManual.length + dedupedSessions.length;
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
    const wsName = compositionName(c.compositionId, project.id, c.title);
    const isEditing = editing?.kind === 'workspace' && editing.id === c.compositionId;
    const menuKey = 'manual:' + c.compositionId;
    const childAgents = childrenByWorkspace.get(c.compositionId) ?? [];
    return (
      <ManualWorkspaceRow
        key={c.compositionId}
        item={item}
        childAgents={childAgents}
        expanded={expandedWsIds.includes(c.compositionId)}
        onToggleExpand={() => setExpandedWsIds(prev => prev.includes(c.compositionId) ? prev.filter(id => id !== c.compositionId) : [...prev, c.compositionId])}
        projectId={project.id}
        current={current}
        talking={talking}
        isEditing={isEditing}
        menuOpen={rowMenu?.kind === 'manual' && rowMenu.id === c.compositionId}
        selecting={selecting}
        canSelect={canCloseManual(c)}
        isSelected={selecting && selectedSet.has(menuKey)}
        canRename={!!onRenameLayout}
        hasMenu={!!(onRenameLayout || onAskInWorkspace || onCloseLayout)}
        renameInput={isEditing ? renameField(wsName) : null}
        setMenuAnchor={el => { rowMenuAnchors.current.set(menuKey, el); }}
        onLayout={onLayout}
        onActivateChild={child => {
          if (child.conversationId && onOpenChatOnly) onOpenChatOnly(child.conversationId);
          else onLayout(c.compositionId);
        }}
        onToggleSelect={shiftKey => toggleSelectKey(menuKey, shiftKey)}
        onStartEdit={title => startEdit('workspace', c.compositionId, title)}
        onOpenMenu={() => setRowMenu({ kind: 'manual', id: c.compositionId })}
        onToggleMenu={() => setRowMenu(prev => (prev?.kind === 'manual' && prev.id === c.compositionId ? null : { kind: 'manual', id: c.compositionId }))}
      />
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
            <>
              <AgentStateDot state={sessionRowGlyph(s)} size="sm" title={null} />
              <span className="nav-session-mark" aria-hidden="true">
                <ProviderMark name={s.agent} size={14} />
                {crossOrigin && <span className="nav-session-origin"><ProviderMark name={crossOrigin} size={9} /></span>}
              </span>
            </>
          )}
          <span className="nav-row-name">{shortAgentLabel(s.title)}</span>
          {s.waiting ? (
            <span className="nav-badge waiting">{t.needsYou}</span>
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
            {showAgent && dedupedSessions.length > shownSessions.length && (
              <button
                type="button"
                className="nav-more"
                aria-label={'All ' + dedupedSessions.length + ' conversations'}
                title={getLanguage().t.allChatsHint}
                onClick={() => onSection('agent')}
              >
                {uiText("All")} {dedupedSessions.length} {uiText("conversations")}<Icon name="chevron" size={11} stroke={2} />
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
        const wsName = compositionName(c.compositionId, project.id, c.title);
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
