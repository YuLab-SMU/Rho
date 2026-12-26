import { getLanguage, useLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { BrowserClient, ProjectSummary } from '../src/browser.js';
import { projectName } from './home.js';
import { Icon } from './icons.js';
import { ProjectAvatar } from './project-avatar.js';
import { revealInFileManagerLabel } from './platform.js';
import { AnchoredPopover, RollingNumber, stepFocus } from './ui/index.js';
import './project-list.css';

// The sidebar names at most this many unpinned projects (plus any pinned ones),
// so the tasks and files of the open project stay in sight under them.
export const listLimits = { maxProjects: 8, readEveryMs: 5000 };
export type ProjectState = 'working' | 'waiting';

const PINNED_STORAGE_KEY = 'rho.projects.pinned.v1';
const COLLAPSED_STORAGE_KEY = 'rho.sidebar.projects.collapsed.v1';
const pinListeners = new Set<() => void>();

function readPinnedIds(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(PINNED_STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
  } catch {
    return [];
  }
}

function writePinnedIds(ids: string[]) {
  try { localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(ids)); } catch { /* ignore private storage errors */ }
  for (const listener of pinListeners) listener();
}

export function usePinnedProjects() {
  const [pinnedIds, setPinnedIds] = useState<string[]>(readPinnedIds);
  useEffect(() => {
    const sync = () => setPinnedIds(readPinnedIds());
    pinListeners.add(sync);
    const onStorage = (event: StorageEvent) => {
      if (event.key === PINNED_STORAGE_KEY) sync();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      pinListeners.delete(sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  const togglePin = useCallback((projectId: string) => {
    const current = readPinnedIds();
    const next = current.includes(projectId)
      ? current.filter(id => id !== projectId)
      : [...current, projectId];
    writePinnedIds(next);
  }, []);
  return { pinnedIds, togglePin };
}

// Expanded by default so switching, creating and acting on projects stay one click away.
export function useProjectsCollapsed(): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem(COLLAPSED_STORAGE_KEY) === '1'; } catch { return false; }
  });
  const toggle = useCallback(() => {
    setCollapsed(prev => {
      const next = !prev;
      try {
        if (next) localStorage.setItem(COLLAPSED_STORAGE_KEY, '1');
        else localStorage.removeItem(COLLAPSED_STORAGE_KEY);
      } catch { /* ignore private storage errors */ }
      return next;
    });
  }, []);
  return [collapsed, toggle];
}

export function initials(project: ProjectSummary) {
  return projectName(project).split(/[\s_.-]+/).filter(Boolean).slice(0, 2).map(w => [...w][0]!.toUpperCase()).join('') || 'P';
}

// Each mark tells its project apart from the others shown: projects whose initials match
// are marked by where their names differ, "swarm-bix18" and "swarm-bix41" as 18 and 41.
export function projectMarks(projects: ProjectSummary[]) {
  const marks = new Map(projects.map(p => [p.id, initials(p)]));
  for (const project of projects) {
    const same = projects.filter(other => other.id !== project.id && initials(other) === initials(project));
    if (!same.length) continue;
    const name = [...projectName(project).toUpperCase()];
    const shared = Math.max(...same.map(other => { const o = [...projectName(other).toUpperCase()]; let i = 0; while (i < name.length && name[i] === o[i]) i++; return i; }));
    const rest = name.slice(shared).filter(c => /[\p{L}\p{N}]/u.test(c));
    if (rest.length) marks.set(project.id, /\p{N}/u.test(rest[0]) ? rest.slice(0, 2).join('') : name[0] + rest[0]);
  }
  return marks;
}

// Pinned projects keep a stable order at the top; unpinned projects follow by most recently opened.
export function sortProjects(projects: ProjectSummary[], pinnedIds: readonly string[] = []) {
  const pinIndex = new Map(pinnedIds.map((id, index) => [id, index]));
  return [...projects].sort((a, b) => {
    const pa = pinIndex.get(a.id), pb = pinIndex.get(b.id);
    if (pa !== undefined && pb !== undefined) return pa - pb;
    if (pa !== undefined) return -1;
    if (pb !== undefined) return 1;
    return b.openedAt.localeCompare(a.openedAt);
  });
}

// The projects the sidebar lists: pinned first, then most recently opened, keeping at least
// every pinned project plus recent entries up to maxProjects.
export function listedProjects(projects: ProjectSummary[], pinnedIds: readonly string[] = []) {
  const ordered = sortProjects(projects, pinnedIds);
  const pinnedCount = ordered.filter(p => pinnedIds.includes(p.id)).length;
  return ordered.slice(0, Math.max(listLimits.maxProjects, pinnedCount));
}

// Whether each project's Agent is answering, from its conversations started in Rho: one bounded
// read per project while the page is visible. Reading starts nothing; a project whose list
// cannot be read (a narrower link, an owner that is absent) shows no state rather than a guess.
export function useProjectStates(client: BrowserClient, projects: ProjectSummary[], enabled: boolean) {
  const [states, setStates] = useState<Record<string, ProjectState>>({});
  const pollableIds = projects.filter(p => !p.missingRoot).map(p => p.id).join(',');
  useEffect(() => {
    if (!enabled || !pollableIds) { setStates({}); return; }
    let live = true;
    const controller = new AbortController();
    // Remember projects whose folder is gone or outside this tab's scope so we stop
    // polling them every 5 s instead of emitting repeated 404/403 console noise.
    const unreachable = new Set<string>();
    const read = async () => {
      if (document.hidden) return;
      const next: Record<string, ProjectState> = {};
      await Promise.all(pollableIds.split(',').filter(id => !unreachable.has(id)).map(projectId => client.call('conversation.list', { projectId }, controller.signal)
        .then(list => { if (list.conversations.some(c => c.state === 'running')) next[projectId] = 'working'; }, (err: unknown) => {
          const kind = (err as { error?: { kind?: string }; kind?: string })?.error?.kind ?? (err as { kind?: string })?.kind;
          if (kind === 'not_found' || kind === 'scope' || kind === 'unauthorized') unreachable.add(projectId);
        })));
      if (live) setStates(next);
    };
    void read();
    const timer = setInterval(() => void read(), listLimits.readEveryMs);
    return () => { live = false; controller.abort(); clearInterval(timer); };
  }, [client, pollableIds, enabled]);
  return states;
}

export function ProjectActionMenu({
  open,
  anchor,
  placement = 'bottom-start',
  project,
  pinned,
  onClose,
  onTogglePin,
  onNewConversation,
  onCopyName,
  onCopyPath,
  onSettings,
  onReveal,
  onRemove,
}: {
  open: boolean;
  anchor: HTMLElement | null;
  placement?: 'bottom-start' | 'bottom-end' | 'right-start';
  project: ProjectSummary;
  pinned: boolean;
  onClose: (refocus: boolean) => void;
  onTogglePin: () => void;
  onNewConversation?: () => void;
  onCopyName: () => void;
  onCopyPath: () => void;
  onSettings?: () => void;
  onReveal?: () => void;
  onRemove?: () => void;
}) {
  const { t } = useLanguage();
  const name = projectName(project);
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowDown') { event.preventDefault(); stepFocus(event.currentTarget, document.activeElement, 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); stepFocus(event.currentTarget, document.activeElement, -1); }
  }
  const run = (fn: () => void) => () => { onClose(false); fn(); };
  return (
    <AnchoredPopover
      open={open}
      anchor={anchor}
      placement={placement}
      role="menu"
      label={uiText("Project actions for ") + name}
      className="project-action-pop"
      autoFocusFirst
      onClose={onClose}
      onKeyDown={onKeyDown}
    >
      <button type="button" role="menuitem" data-item className="project-action-item" onClick={run(onTogglePin)}>
        <Icon name="pin" size={15} />
        <span>{pinned ? uiText("Unpin project") : uiText("Pin project")}</span>
      </button>
      {onNewConversation && !project.missingRoot && (
        <button type="button" role="menuitem" data-item className="project-action-item" onClick={run(onNewConversation)}>
          <Icon name="chat" size={15} />
          <span>{getLanguage().t.newChat}</span>
        </button>
      )}
      <button type="button" role="menuitem" data-item className="project-action-item" onClick={run(onCopyName)}>
        <Icon name="copy" size={15} />
        <span>{uiText("Copy project name")}</span>
      </button>
      <button type="button" role="menuitem" data-item className="project-action-item" onClick={run(onCopyPath)}>
        <Icon name="folder" size={15} />
        <span>{uiText("Copy folder path")}</span>
      </button>
      {onSettings && (
        <button type="button" role="menuitem" data-item className="project-action-item" onClick={run(onSettings)}>
          <Icon name="settings" size={15} />
          <span>{getLanguage().t.projectSettings}</span>
        </button>
      )}
      {onReveal && (
        <button
          type="button"
          role="menuitem"
          data-item
          className="project-action-item"
          disabled={!!project.missingRoot}
          title={project.missingRoot ? getLanguage().t.missingDisk : project.root}
          onClick={run(onReveal)}
        >
          <Icon name="pop-out" size={15} />
          <span>{uiText(revealInFileManagerLabel)}</span>
        </button>
      )}
      {onRemove && (
        <>
          <div className="project-action-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            data-item
            className="project-action-item danger"
            aria-label={t.removeProject(name)}
            title={t.removeHint}
            onClick={run(onRemove)}
          >
            <Icon name="trash" size={15} />
            <span>{getLanguage().t.removeFromRho}</span>
          </button>
        </>
      )}
    </AnchoredPopover>
  );
}

const stateWords: Record<ProjectState, string> = { get working() { return getLanguage().t.working; }, get waiting() { return getLanguage().t.waiting; } };

// Collapsible project list at the top of the sidebar: expanded by default so projects can be
// switched, pinned, created and acted on in one click, and foldable down to the active project.
export function ProjectList({
  projects,
  total,
  current,
  activeProject = null,
  home,
  collapsed = false,
  onToggleCollapsed,
  states,
  pinnedIds = [],
  onTogglePin,
  onHome,
  onAdd,
  onOpenFolder,
  pickingFolder = false,
  onProject,
  onNewConversation,
  onSettings,
  onReveal,
  onCopyError,
  onRemove,
}: {
  projects: ProjectSummary[];
  total: number;
  current: string | null;
  activeProject?: ProjectSummary | null;
  home: boolean;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  states: Record<string, ProjectState>;
  pinnedIds?: readonly string[];
  onTogglePin?: (project: ProjectSummary) => void;
  onHome: () => void;
  onAdd?: () => void;
  onOpenFolder?: () => void;
  pickingFolder?: boolean;
  onProject: (project: ProjectSummary) => void;
  onNewConversation?: (project: ProjectSummary) => void;
  onSettings?: (project: ProjectSummary) => void;
  onReveal?: (project: ProjectSummary) => void;
  onCopyError?: (message: string) => void;
  onRemove?: (project: ProjectSummary) => void;
}) {
  const [menuProjectId, setMenuProjectId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const menuAnchors = useRef(new Map<string, HTMLButtonElement | null>());
  const collapsedMoreRef = useRef<HTMLButtonElement | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current); }, []);
  useEffect(() => { setMenuProjectId(null); }, [collapsed]);

  const displayed = activeProject && !projects.some(p => p.id === activeProject.id) ? [activeProject, ...projects] : projects;
  const marks = projectMarks(displayed);
  const pinnedSet = new Set(pinnedIds);

  function copyValue(project: ProjectSummary, value: string, label: string) {
    navigator.clipboard.writeText(value).then(() => {
      setCopiedId(project.id);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopiedId(prev => (prev === project.id ? null : prev)), 1400);
    }, () => {
      onCopyError?.(uiText("Could not copy {0}.", label));
    });
  }

  const menuTarget = menuProjectId ? displayed.find(p => p.id === menuProjectId) ?? null : null;
  const menuAnchor = menuTarget
    ? (collapsed && activeProject && menuTarget.id === activeProject.id
      ? collapsedMoreRef.current
      : menuAnchors.current.get(menuTarget.id) ?? null)
    : null;

  const canFold = !!onToggleCollapsed;
  const inProject = !home && !!activeProject;

  return (
    <nav className={'nav-section nav-projects' + (inProject ? ' in-project' : '') + (collapsed ? ' collapsed' : '')} aria-label={getLanguage().t.projects}>
      <div className="nav-heading nav-projects-head">
        {canFold ? (
          <button
            type="button"
            className="nav-projects-toggle"
            aria-expanded={!collapsed}
            aria-controls="nav-projects-body"
            title={collapsed ? uiText("Expand projects list") : uiText("Collapse projects list")}
            onClick={onToggleCollapsed}
          >
            <span className="nav-twisty" aria-hidden="true"><Icon name="chevron" size={11} stroke={2} /></span>
            <span className="section-label">{getLanguage().t.projects}</span>
            {collapsed && total > 0 && <span className="nav-row-count" aria-hidden="true">{total}</span>}
          </button>
        ) : (
          <span className="section-label">{getLanguage().t.projects}</span>
        )}
        <div className="nav-heading-actions">
          {onOpenFolder && (
            <button
              type="button"
              className="icon-button nav-add"
              disabled={pickingFolder}
              aria-label={uiText("Open folder as project")}
              title={uiText("Open existing folder…")}
              onClick={onOpenFolder}
            >
              <Icon name="folder-plus" size={14} />
            </button>
          )}
          <button
            type="button"
            className="icon-button nav-add"
            aria-label={onAdd ? getLanguage().t.createAProject : getLanguage().t.openOrCreate}
            title={onAdd ? getLanguage().t.newProject : getLanguage().t.openOrCreate}
            onClick={onAdd ?? onHome}
          >
            <Icon name="plus" size={15} />
          </button>
        </div>
      </div>

      <div id="nav-projects-body" className="nav-projects-body">
        {collapsed ? (
          inProject && activeProject ? (
            <div className={'nav-project-collapsed' + (menuProjectId === activeProject.id ? ' menu-open' : '')}>
              <ProjectSwitcher
                project={activeProject}
                projects={projects}
                total={total}
                states={states}
                pinnedIds={pinnedIds}
                onHome={onHome}
                onAdd={onAdd}
                onOpenFolder={onOpenFolder}
                pickingFolder={pickingFolder}
                onProject={onProject}
              />
              <button
                ref={collapsedMoreRef}
                type="button"
                className="icon-button nav-collapsed-more"
                aria-haspopup="menu"
                aria-expanded={menuProjectId === activeProject.id}
                aria-label={uiText("Project actions for ") + projectName(activeProject)}
                title={uiText("Project actions")}
                onClick={() => setMenuProjectId(prev => (prev === activeProject.id ? null : activeProject.id))}
              >
                <Icon name={copiedId === activeProject.id ? 'check' : 'more-vertical'} size={15} />
              </button>
            </div>
          ) : null
        ) : (
          <>
            <ul className="nav-group">
              {projects.map(project => {
                const state = states[project.id];
                const name = projectName(project);
                const pinned = pinnedSet.has(project.id);
                const menuOpen = menuProjectId === project.id;
                const isCopied = copiedId === project.id;
                return (
                  <li
                    key={project.id}
                    className={'nav-project-row' + (menuOpen ? ' menu-open' : '') + (pinned ? ' pinned' : '')}
                    onContextMenu={event => {
                      event.preventDefault();
                      setMenuProjectId(project.id);
                    }}
                  >
                    <button
                      type="button"
                      className={'nav-row nav-project' + (state ? ' ' + state : '') + (project.missingRoot ? ' missing' : '')}
                      aria-label={name + (pinned ? ' · Pinned' : '') + (project.missingRoot ? ' · Folder missing' : state ? ' · ' + stateWords[state] : '')}
                      title={name + (project.missingRoot ? ' · Folder not found on disk' : state ? ' · ' + stateWords[state] : '') + '\n' + project.root}
                      aria-current={!home && current === project.id ? 'page' : undefined}
                      onClick={() => onProject(project)}
                    >
                      <ProjectAvatar project={project} size="tiny" mark={marks.get(project.id)} />
                      <span className="nav-row-name">{name}</span>
                      {isCopied ? (
                        <span className="nav-copied-mark" role="status" aria-label={uiText("Copied")}><Icon name="check" size={13} stroke={2.2} /></span>
                      ) : project.missingRoot ? (
                        <span className="nav-missing-dot" title={getLanguage().t.missingFolder} aria-hidden="true">!</span>
                      ) : state ? (
                        <span className={state === 'waiting' ? 'state-dot waiting' : 'pulse-dot'} aria-hidden="true" />
                      ) : pinned ? (
                        <span className="nav-pin-mark" aria-hidden="true"><Icon name="pin" size={12} /></span>
                      ) : null}
                    </button>
                    <button
                      ref={el => { menuAnchors.current.set(project.id, el); }}
                      type="button"
                      className="icon-button nav-project-more"
                      aria-haspopup="menu"
                      aria-expanded={menuOpen}
                      aria-label={uiText("Project actions for ") + name}
                      title={uiText("Project actions")}
                      onClick={event => {
                        event.stopPropagation();
                        setMenuProjectId(prev => (prev === project.id ? null : project.id));
                      }}
                    >
                      <Icon name="more-vertical" size={14} />
                    </button>
                  </li>
                );
              })}
            </ul>
            {total > projects.length && <button type="button" className="nav-more" onClick={onHome}>{uiText("All")} {total} {uiText("projects")}</button>}
          </>
        )}
      </div>

      {menuTarget && (
        <ProjectActionMenu
          open={!!menuTarget}
          anchor={menuAnchor}
          project={menuTarget}
          pinned={pinnedSet.has(menuTarget.id)}
          onClose={refocus => {
            const targetId = menuTarget.id;
            setMenuProjectId(null);
            if (refocus) {
              const btn = collapsed && activeProject && targetId === activeProject.id
                ? collapsedMoreRef.current
                : menuAnchors.current.get(targetId);
              btn?.focus({ preventScroll: true });
            }
          }}
          onTogglePin={() => onTogglePin?.(menuTarget)}
          onNewConversation={onNewConversation ? () => onNewConversation(menuTarget) : undefined}
          onCopyName={() => copyValue(menuTarget, projectName(menuTarget), 'project name')}
          onCopyPath={() => copyValue(menuTarget, menuTarget.root, 'folder path')}
          onSettings={onSettings ? () => onSettings(menuTarget) : undefined}
          onReveal={onReveal ? () => onReveal(menuTarget) : undefined}
          onRemove={onRemove ? () => onRemove(menuTarget) : undefined}
        />
      )}
    </nav>
  );
}

// Compact switcher shown when the sidebar project list is collapsed or in the topbar when
// the sidebar itself is hidden.
export function ProjectSwitcher({
  project,
  projects,
  total,
  states,
  pinnedIds = [],
  onHome,
  onAdd,
  onOpenFolder,
  pickingFolder = false,
  onProject,
}: {
  project: ProjectSummary;
  projects: ProjectSummary[];
  total: number;
  states: Record<string, ProjectState>;
  pinnedIds?: readonly string[];
  onHome: () => void;
  onAdd?: () => void;
  onOpenFolder?: () => void;
  pickingFolder?: boolean;
  onProject: (project: ProjectSummary) => void;
}) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const marks = projectMarks(projects.some(p => p.id === project.id) ? projects : [project, ...projects]);
  const pinnedSet = new Set(pinnedIds);
  const currentName = projectName(project);
  const currentState = states[project.id];
  const otherBusy = projects.some(p => p.id !== project.id && states[p.id]);
  return (
    <div className="project-switcher">
      <button ref={triggerRef} type="button" className="project-switcher-trigger" aria-haspopup="menu" aria-expanded={open} title={currentName + ' · Switch project'} onClick={() => setOpen(v => !v)}>
        <ProjectAvatar project={project} size="tiny" mark={marks.get(project.id)} />
        <span className="project-switcher-name">{currentName}</span>
        {currentState ? <span className={currentState === 'waiting' ? 'state-dot waiting' : 'pulse-dot'} aria-hidden="true" />
          : otherBusy ? <span className="state-dot other" title={t.otherActive} aria-hidden="true" /> : null}
        <span className="project-switcher-caret" aria-hidden="true"><Icon name="updown" size={14} /></span>
      </button>
      <AnchoredPopover
        open={open}
        anchor={triggerRef.current}
        placement="bottom-start"
        matchWidth
        role="menu"
        label={t.switchProject}
        className="project-switcher-pop"
        onClose={refocus => { setOpen(false); if (refocus) triggerRef.current?.focus({ preventScroll: true }); }}
      >
        <div className="project-switcher-head"><span>{t.projects}</span><small><RollingNumber value={total} /></small></div>
        <div className="project-switcher-list">
          {projects.map(item => {
            const itemName = projectName(item), state = states[item.id], active = item.id === project.id, pinned = pinnedSet.has(item.id);
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className={'project-switcher-item' + (active ? ' active' : '') + (item.missingRoot ? ' missing' : '')}
                title={item.missingRoot ? itemName + ' · Folder not found on disk' : itemName}
                onClick={() => { setOpen(false); onProject(item); }}
              >
                <ProjectAvatar project={item} size="tiny" mark={marks.get(item.id)} />
                <span className="project-switcher-item-name">
                  <span>{itemName}</span>
                  {item.missingRoot && <small>{t.folderMissing}</small>}
                </span>
                {pinned && !state && !active && <span className="nav-pin-mark" aria-hidden="true"><Icon name="pin" size={12} /></span>}
                {state && <span className={state === 'waiting' ? 'state-dot waiting' : 'pulse-dot'} aria-hidden="true" />}
                {active && <span className="project-switcher-check" aria-hidden="true"><Icon name="check" size={14} /></span>}
              </button>
            );
          })}
        </div>
        <div className="project-switcher-foot">
          {onAdd && (
            <button type="button" role="menuitem" className="project-switcher-action primary-action" onClick={() => { setOpen(false); onAdd(); }}>
              <Icon name="plus" size={14} /><span>{uiText("New project…")}</span>
            </button>
          )}
          {onOpenFolder && (
            <button type="button" role="menuitem" className="project-switcher-action" disabled={pickingFolder} onClick={() => { setOpen(false); onOpenFolder(); }}>
              <Icon name="folder-plus" size={14} /><span>{getLanguage().t.openFolder}</span>
            </button>
          )}
          <button type="button" role="menuitem" className="project-switcher-action" onClick={() => { setOpen(false); onHome(); }}>
            <Icon name="folder" size={14} /><span>{uiText("All projects")}</span>
          </button>
        </div>
      </AnchoredPopover>
    </div>
  );
}
