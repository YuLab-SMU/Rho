import { getLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { ProjectSummary } from '../src/browser.js';
import { projectName } from './home.js';
import { Icon } from './icons.js';
import { ProjectAvatar } from './project-avatar.js';
import { shortcut } from './platform.js';
import { ProjectActionMenu, projectMarks, sortProjects, type ProjectState } from './project-list.js';
import type { Phase } from './shell-address.js';
import { RollingNumber } from './ui/index.js';
import './project-rail.css';

const RAIL_EXPANDED_KEY = 'rho.sidebar.rail.expanded.v1';
export const railLimits = { maxProjects: 32 };

export function useProjectRailExpanded(): [boolean, () => void] {
  const [expanded, setExpanded] = useState<boolean>(() => {
    try { return localStorage.getItem(RAIL_EXPANDED_KEY) === '1'; } catch { return false; }
  });
  const toggle = useCallback(() => {
    setExpanded(prev => {
      const next = !prev;
      try {
        if (next) localStorage.setItem(RAIL_EXPANDED_KEY, '1');
        else localStorage.removeItem(RAIL_EXPANDED_KEY);
      } catch { /* ignore private storage errors */ }
      return next;
    });
  }, []);
  return [expanded, toggle];
}

interface RailTooltipState {
  title: string;
  subtitle?: string;
  top: number;
  left: number;
}

const stateWords: Record<ProjectState, string> = {
  get working() { return getLanguage().t.working; },
  get waiting() { return getLanguage().t.waiting; },
};

export function ProjectRail({
  projects,
  current,
  inProject,
  expanded,
  onToggleExpanded,
  states,
  pinnedIds,
  onTogglePin,
  onGoHome,
  onProject,
  onCreateProject,
  onOpenFolder,
  pickingFolder = false,
  onNewConversation,
  onSettings,
  onReveal,
  onCopyError,
  onRemove,
  showUtilityFooter = false,
  resolvedScheme,
  themeMode,
  onToggleTheme,
  commandTrigger,
  onOpenCommands,
  toolsBtnRef,
  toolsMenuOpen,
  onToggleTools,
  toolsActive,
  processAttn,
  orphanedCount = 0,
  toolsPopover,
  contextTrigger,
  phase,
  connectionNote,
  contextOpen,
  onToggleConnect,
}: {
  projects: ProjectSummary[];
  current: string | null;
  inProject: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
  states: Record<string, ProjectState>;
  pinnedIds: readonly string[];
  onTogglePin: (project: ProjectSummary) => void;
  onGoHome: () => void;
  onProject: (project: ProjectSummary) => void;
  onCreateProject: () => void;
  onOpenFolder?: () => void;
  pickingFolder?: boolean;
  onNewConversation?: (project: ProjectSummary) => void;
  onSettings: (project: ProjectSummary) => void;
  onReveal?: (project: ProjectSummary) => void;
  onCopyError: (message: string) => void;
  onRemove?: (project: ProjectSummary) => void;
  showUtilityFooter?: boolean;
  resolvedScheme?: 'light' | 'dark';
  themeMode?: 'system' | 'light' | 'dark';
  onToggleTheme?: () => void;
  commandTrigger?: RefObject<HTMLButtonElement | null>;
  onOpenCommands?: () => void;
  toolsBtnRef?: RefObject<HTMLButtonElement | null>;
  toolsMenuOpen?: boolean;
  onToggleTools?: () => void;
  toolsActive?: boolean;
  processAttn?: number;
  orphanedCount?: number;
  toolsPopover?: ReactNode;
  contextTrigger?: RefObject<HTMLButtonElement | null>;
  phase?: Phase;
  connectionNote?: string;
  contextOpen?: boolean;
  onToggleConnect?: () => void;
}) {
  const [menuProjectId, setMenuProjectId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [tooltip, setTooltip] = useState<RailTooltipState | null>(null);
  const rowAnchors = useRef(new Map<string, HTMLElement | null>());
  const moreAnchors = useRef(new Map<string, HTMLButtonElement | null>());
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current); }, []);
  useEffect(() => { setTooltip(null); setMenuProjectId(null); }, [expanded]);

  const ordered = sortProjects(projects, pinnedIds).slice(0, railLimits.maxProjects);
  const marks = projectMarks(ordered);
  const pinnedSet = new Set(pinnedIds);
  const pinnedProjects = ordered.filter(p => pinnedSet.has(p.id));
  const recentProjects = ordered.filter(p => !pinnedSet.has(p.id));

  function showTip(el: HTMLElement, title: string, subtitle?: string) {
    if (expanded || menuProjectId) return;
    const rect = el.getBoundingClientRect();
    setTooltip({ title, subtitle, top: rect.top + rect.height / 2, left: rect.right + 12 });
  }
  const hideTip = () => setTooltip(null);

  function copyValue(project: ProjectSummary, value: string, label: string) {
    navigator.clipboard.writeText(value).then(() => {
      setCopiedId(project.id);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopiedId(prev => (prev === project.id ? null : prev)), 1400);
    }, () => {
      onCopyError(uiText("Could not copy {0}.", label));
    });
  }

  const menuTarget = menuProjectId ? ordered.find(p => p.id === menuProjectId) ?? null : null;
  const menuAnchor = menuTarget
    ? ((expanded ? moreAnchors.current.get(menuTarget.id) : null) ?? rowAnchors.current.get(menuTarget.id) ?? null)
    : null;

  function renderProjectItem(project: ProjectSummary) {
    const name = projectName(project);
    const active = inProject && current === project.id;
    const state = states[project.id];
    const pinned = pinnedSet.has(project.id);
    const menuOpen = menuProjectId === project.id;
    const isCopied = copiedId === project.id;
    const subParts: string[] = [];
    if (pinned) subParts.push(uiText("Pinned"));
    if (project.missingRoot) subParts.push(getLanguage().t.missingFolder);
    else if (state) subParts.push(stateWords[state]);
    const subtitle = subParts.join(' · ') || undefined;

    return (
      <li
        key={project.id}
        className={'rail-project-row' + (active ? ' active' : '') + (menuOpen ? ' menu-open' : '') + (pinned ? ' pinned' : '')}
        onContextMenu={event => {
          event.preventDefault();
          hideTip();
          setMenuProjectId(project.id);
        }}
      >
        <button
          ref={el => { rowAnchors.current.set(project.id, el); }}
          type="button"
          className={'rail-project nav-project' + (active ? ' active' : '') + (state ? ' ' + state : '') + (project.missingRoot ? ' missing' : '')}
          aria-current={active ? 'page' : undefined}
          aria-label={name + (subtitle ? ' · ' + subtitle : '')}
          title={expanded ? name + '\n' + project.root : undefined}
          onClick={() => { hideTip(); onProject(project); }}
          onMouseEnter={e => showTip(e.currentTarget, name, subtitle)}
          onMouseLeave={hideTip}
          onFocus={e => showTip(e.currentTarget, name, subtitle)}
          onBlur={hideTip}
        >
          <ProjectAvatar project={project} size={expanded ? 'sm' : 'md'} mark={marks.get(project.id)} className="rail-avatar">
            {!expanded && (
              isCopied ? <span className="rail-badge copied"><Icon name="check" size={9} stroke={2.8} /></span>
                : project.missingRoot ? <span className="rail-badge missing">!</span>
                : state ? <span className={'rail-badge ' + state} />
                : pinned ? <span className="rail-badge pin" />
                : null
            )}
          </ProjectAvatar>
          <span className="rail-label">{name}</span>
          {expanded && (
            isCopied ? <span className="nav-copied-mark" role="status" aria-label={uiText("Copied")}><Icon name="check" size={13} stroke={2.2} /></span>
              : project.missingRoot ? <span className="nav-missing-dot" aria-hidden="true">!</span>
              : state ? <span className={state === 'waiting' ? 'state-dot waiting' : 'pulse-dot'} aria-hidden="true" />
              : pinned ? <span className="nav-pin-mark" aria-hidden="true"><Icon name="pin" size={12} /></span>
              : null
          )}
        </button>
        {expanded && (
          <button
            ref={el => { moreAnchors.current.set(project.id, el); }}
            type="button"
            className="icon-button rail-row-more"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={uiText("Project actions for ") + name}
            title={uiText("Project actions")}
            onClick={event => {
              event.stopPropagation();
              hideTip();
              setMenuProjectId(prev => (prev === project.id ? null : project.id));
            }}
          >
            <Icon name="more-vertical" size={14} />
          </button>
        )}
      </li>
    );
  }

  return (
    <nav className={'project-rail' + (expanded ? ' expanded' : '')} aria-label={getLanguage().t.projects}>
      <div className="rail-top">
        <button
          type="button"
          className={'rail-brand' + (!inProject ? ' active' : '')}
          aria-label={getLanguage().t.allProjectsTitle}
          aria-current={!inProject ? 'page' : undefined}
          onClick={() => { hideTip(); onGoHome(); }}
          onMouseEnter={e => showTip(e.currentTarget, uiText("All projects"), uiText("{0} project{1}", projects.length, projects.length === 1 ? '' : 's'))}
          onMouseLeave={hideTip}
          onFocus={e => showTip(e.currentTarget, uiText("All projects"), uiText("{0} project{1}", projects.length, projects.length === 1 ? '' : 's'))}
          onBlur={hideTip}
        >
          <span className="brand-mark" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <path d="M5 20.7 7.7 9a6.2 6.2 0 1 1 1.4 5.7" stroke="currentColor" strokeWidth="3.1" strokeLinecap="round" />
            </svg>
          </span>
          <span className="rail-brand-title">Rho</span>
        </button>
      </div>

      <div className="rail-sep" role="separator" />

      <div className="rail-projects-scroll">
        {pinnedProjects.length > 0 && (
          <ul className="rail-list" aria-label={uiText("Pinned projects")}>
            {pinnedProjects.map(renderProjectItem)}
          </ul>
        )}
        {pinnedProjects.length > 0 && recentProjects.length > 0 && (
          <div className="rail-sep inner" role="separator" />
        )}
        {recentProjects.length > 0 && (
          <ul className="rail-list" aria-label={uiText("Recent projects")}>
            {recentProjects.map(renderProjectItem)}
          </ul>
        )}
        {projects.length > ordered.length && (
          <button
            type="button"
            className="rail-more-projects"
            aria-label={uiText("All {0} projects", projects.length)}
            onClick={() => { hideTip(); onGoHome(); }}
            onMouseEnter={e => showTip(e.currentTarget, uiText("All {0} projects", projects.length))}
            onMouseLeave={hideTip}
            onFocus={e => showTip(e.currentTarget, uiText("All {0} projects", projects.length))}
            onBlur={hideTip}
          >
            {expanded ? uiText("All {0} projects", projects.length) : `+${projects.length - ordered.length}`}
          </button>
        )}
      </div>

      <div className="rail-create-actions">
        <button
          type="button"
          className="rail-action-btn rail-add-btn"
          aria-label={getLanguage().t.createAProject}
          onClick={() => { hideTip(); onCreateProject(); }}
          onMouseEnter={e => showTip(e.currentTarget, getLanguage().t.newProject)}
          onMouseLeave={hideTip}
          onFocus={e => showTip(e.currentTarget, getLanguage().t.newProject)}
          onBlur={hideTip}
        >
          <span className="rail-action-icon" aria-hidden="true"><Icon name="plus" size={16} stroke={1.9} /></span>
          <span className="rail-label">{getLanguage().t.newProject}</span>
        </button>
        {onOpenFolder && (
          <button
            type="button"
            className="rail-action-btn"
            disabled={pickingFolder}
            aria-label={uiText("Open folder as project")}
            onClick={() => { hideTip(); onOpenFolder(); }}
            onMouseEnter={e => showTip(e.currentTarget, getLanguage().t.openFolder)}
            onMouseLeave={hideTip}
            onFocus={e => showTip(e.currentTarget, getLanguage().t.openFolder)}
            onBlur={hideTip}
          >
            <span className="rail-action-icon" aria-hidden="true"><Icon name="folder-plus" size={15} /></span>
            <span className="rail-label">{getLanguage().t.openFolder}</span>
          </button>
        )}
      </div>

      <div className="rail-footer">
        <div className="rail-sep" role="separator" />
        {showUtilityFooter && (
          <>
            {onOpenCommands && (
              <button
                ref={commandTrigger}
                type="button"
                className="rail-action-btn command-trigger"
                aria-label={getLanguage().t.commandSearch}
                aria-keyshortcuts="Meta+K Control+K"
                onClick={() => { hideTip(); onOpenCommands(); }}
                onMouseEnter={e => showTip(e.currentTarget, getLanguage().t.commands, shortcut)}
                onMouseLeave={hideTip}
                onFocus={e => showTip(e.currentTarget, getLanguage().t.commands, shortcut)}
                onBlur={hideTip}
              >
                <span className="rail-action-icon" aria-hidden="true"><Icon name="search" size={16} /></span>
                <span className="rail-label">{getLanguage().t.commands}</span>
                {expanded && <kbd className="rail-kbd">{shortcut}</kbd>}
              </button>
            )}
            {onToggleTheme && (
              <button
                type="button"
                className="rail-action-btn"
                aria-label={resolvedScheme === 'dark' ? uiText("Switch to light theme") : uiText("Switch to dark theme")}
                onClick={() => { hideTip(); onToggleTheme(); }}
                onMouseEnter={e => showTip(e.currentTarget, resolvedScheme === 'dark' ? uiText("Light mode") : uiText("Dark mode"), themeMode === 'system' ? uiText("Currently following system") : undefined)}
                onMouseLeave={hideTip}
                onFocus={e => showTip(e.currentTarget, resolvedScheme === 'dark' ? uiText("Light mode") : uiText("Dark mode"), themeMode === 'system' ? uiText("Currently following system") : undefined)}
                onBlur={hideTip}
              >
                <span className="rail-action-icon" aria-hidden="true">
                  <Icon name={resolvedScheme === 'dark' ? 'sun' : 'moon'} size={15} />
                </span>
                <span className="rail-label">{resolvedScheme === 'dark' ? uiText("Light mode") : uiText("Dark mode")}</span>
              </button>
            )}
            {onToggleTools && (
              <div className="rail-tools-wrap">
                <button
                  ref={toolsBtnRef}
                  type="button"
                  className={'rail-action-btn nav-tools-trigger' + (toolsActive ? ' active' : '')}
                  aria-haspopup="menu"
                  aria-expanded={!!toolsMenuOpen}
                  aria-label={getLanguage().t.settings}
                  onClick={() => { hideTip(); onToggleTools(); }}
                  onMouseEnter={e => showTip(e.currentTarget, getLanguage().t.settingsCaption, processAttn ? uiText("{0} issue(s) need attention", processAttn) : undefined)}
                  onMouseLeave={hideTip}
                  onFocus={e => showTip(e.currentTarget, getLanguage().t.settingsCaption, processAttn ? uiText("{0} issue(s) need attention", processAttn) : undefined)}
                  onBlur={hideTip}
                >
                  <span className="rail-action-icon" aria-hidden="true">
                    <Icon name="tool" size={16} />
                    {!expanded && (processAttn ?? 0) > 0 && (
                      <span className={'rail-attn-dot ' + (orphanedCount > 0 ? 'alert' : 'warn')} />
                    )}
                  </span>
                  <span className="rail-label">{uiText("Settings &amp; tools")}</span>
                  {expanded && (processAttn ?? 0) > 0 && (
                    <span className={'process-nav-badge ' + (orphanedCount > 0 ? 'alert' : 'warn')}>
                      <RollingNumber value={processAttn!} />
                    </span>
                  )}
                </button>
                {toolsPopover}
              </div>
            )}
            {onToggleConnect && (
              <button
                ref={contextTrigger}
                type="button"
                className={'rail-action-btn rail-connect-btn ' + (phase ?? 'connecting')}
                aria-expanded={!!contextOpen}
                aria-description={connectionNote}
                aria-label={phase === 'live' ? uiText("Connected · Connection and access") : phase === 'offline' ? getLanguage().t.unreachable : getLanguage().t.connecting}
                onClick={() => { hideTip(); onToggleConnect(); }}
                onMouseEnter={e => showTip(e.currentTarget, phase === 'live' ? getLanguage().t.connected : phase === 'offline' ? getLanguage().t.unreachable : getLanguage().t.connecting, connectionNote)}
                onMouseLeave={hideTip}
                onFocus={e => showTip(e.currentTarget, phase === 'live' ? getLanguage().t.connected : phase === 'offline' ? getLanguage().t.unreachable : getLanguage().t.connecting, connectionNote)}
                onBlur={hideTip}
              >
                <span className="rail-action-icon" aria-hidden="true">
                  <span className={'rail-status-dot ' + (phase ?? 'connecting')} />
                </span>
                <span className="rail-label">{phase === 'live' ? getLanguage().t.connected : phase === 'offline' ? getLanguage().t.offline : getLanguage().t.connecting}</span>
              </button>
            )}
            <div className="rail-sep inner" role="separator" />
          </>
        )}
        <button
          type="button"
          className="rail-action-btn rail-expand-toggle"
          aria-expanded={expanded}
          aria-label={expanded ? uiText("Collapse projects rail") : uiText("Expand projects rail")}
          onClick={() => { hideTip(); onToggleExpanded(); }}
          onMouseEnter={e => showTip(e.currentTarget, uiText("Expand projects rail"))}
          onMouseLeave={hideTip}
          onFocus={e => showTip(e.currentTarget, uiText("Expand projects rail"))}
          onBlur={hideTip}
        >
          <span className="rail-action-icon rail-expand-chevron" aria-hidden="true">
            <Icon name={expanded ? 'back' : 'chevron'} size={15} stroke={1.9} />
          </span>
          <span className="rail-label">{uiText("Collapse rail")}</span>
        </button>
      </div>

      {tooltip && !expanded && typeof document !== 'undefined' && createPortal(
        <div
          className="rail-tooltip"
          role="tooltip"
          style={{ top: tooltip.top, left: tooltip.left }}
        >
          <strong>{tooltip.title}</strong>
          {tooltip.subtitle && <small>{tooltip.subtitle}</small>}
        </div>,
        document.body,
      )}

      {menuTarget && (
        <ProjectActionMenu
          open={!!menuTarget}
          anchor={menuAnchor}
          placement={expanded ? 'bottom-start' : 'right-start'}
          project={menuTarget}
          pinned={pinnedSet.has(menuTarget.id)}
          onClose={refocus => {
            const targetId = menuTarget.id;
            setMenuProjectId(null);
            if (refocus) {
              const btn = (expanded ? moreAnchors.current.get(targetId) : null) ?? rowAnchors.current.get(targetId);
              btn?.focus({ preventScroll: true });
            }
          }}
          onTogglePin={() => onTogglePin(menuTarget)}
          onNewConversation={onNewConversation ? () => onNewConversation(menuTarget) : undefined}
          onCopyName={() => copyValue(menuTarget, projectName(menuTarget), 'project name')}
          onCopyPath={() => copyValue(menuTarget, menuTarget.root, 'folder path')}
          onSettings={() => onSettings(menuTarget)}
          onReveal={onReveal ? () => onReveal(menuTarget) : undefined}
          onRemove={onRemove ? () => onRemove(menuTarget) : undefined}
        />
      )}
    </nav>
  );
}
