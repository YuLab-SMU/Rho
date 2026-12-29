import { getLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import type { ReactNode, RefObject } from 'react';
import * as motion from 'motion/react-m';
import type { ProjectSummary, WorkspaceSnapshot } from '../src/browser.js';
import type { buildStudioAgents } from '../src/studio-agents.js';
import { compositionName } from './canvas.js';
import { projectName as name } from './home.js';
import { Icon } from './icons.js';
import type { ClosedWorkspaceState } from './shell-workspace-actions.js';
import { AnchoredPopover, easings } from './ui/index.js';

export function ClosedWorkspaceBar({
  closedWorkspace,
  onReopen,
  onDismiss,
}: {
  closedWorkspace: ClosedWorkspaceState;
  onReopen: () => void;
  onDismiss: () => void;
}) {
  const wsCount = closedWorkspace.workspaces.length;
  const convCount = closedWorkspace.conversations.length;
  const summary = wsCount === 1 && convCount === 0
    ? uiText("{0} is closed. Its files, sessions and conversations are unchanged.", compositionName(closedWorkspace.workspaces[0]!.id, closedWorkspace.projectId))
    : convCount === 1 && wsCount === 0
      ? uiText("Moved \"{0}\" to the trash.", closedWorkspace.conversations[0]!.title)
      : [
          wsCount > 0 ? uiText("Closed {0} {1}", wsCount, wsCount === 1 ? 'workspace' : 'workspaces') : '',
          convCount > 0 ? uiText("moved {0} {1} to the trash", convCount, convCount === 1 ? 'conversation' : 'conversations') : '',
        ].filter(Boolean).join(' and ') + '. Project files and sessions are unchanged.';
  return (
    <motion.div
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.16, ease: easings.outExpo }}
      className="offline-bar notice-bar"
      role="status"
    >
      <Icon name="info" size={17} />
      <p>{summary}</p>
      <button onClick={onReopen}>{uiText("Undo")}</button>
      <button className="shell-quiet" aria-label={getLanguage().t.dismiss} onClick={onDismiss}><Icon name="close" size={14} /></button>
    </motion.div>
  );
}

export function CompanionWindowBar({
  project,
  composition,
  compositionId,
  studioAgents,
  snapshot,
  arrangeable,
  companionOpenBtnRef,
  companionMenuOpen,
  setCompanionMenuOpen,
  addMenu,
  onExitCompanion,
}: {
  project: ProjectSummary;
  composition: WorkspaceSnapshot['compositions'][number] | undefined;
  compositionId: string;
  studioAgents: ReturnType<typeof buildStudioAgents>;
  snapshot: WorkspaceSnapshot | null;
  arrangeable: boolean;
  companionOpenBtnRef: RefObject<HTMLButtonElement | null>;
  companionMenuOpen: boolean;
  setCompanionMenuOpen: (next: boolean | ((v: boolean) => boolean)) => void;
  addMenu: ReactNode;
  onExitCompanion: () => void;
}) {
  return (
    <header className="companion-bar" data-rho-companion-bar="true" aria-label={uiText("Companion window")}>
      <span className="companion-bar-brand">
        <Icon name="monitor" size={14} stroke={1.9} />
        <span>{name(project)}</span>
        <span className="companion-bar-sep" aria-hidden="true">·</span>
        <span className="companion-bar-place">{compositionName(composition?.compositionId ?? compositionId, project.id, composition?.title)}</span>
        <span className="companion-bar-badge">{uiText("Companion")}</span>
      </span>
      {studioAgents.operatingItems.length > 0 && (
        <span className="companion-bar-status" title={studioAgents.operatingItems.map(a => `${a.name} · ${a.action}`).join('\n')}>
          <span className="pulse-dot" aria-hidden="true" />
          <span>{studioAgents.operatingItems.length === 1 ? studioAgents.operatingItems[0]!.name : uiText("{0} Agents active", studioAgents.operatingItems.length)}</span>
        </span>
      )}
      <div className="companion-bar-actions">
        {snapshot && arrangeable && (
          <>
            <button
              ref={companionOpenBtnRef}
              type="button"
              className="shell-companion-btn"
              aria-haspopup="menu"
              aria-expanded={companionMenuOpen}
              onClick={() => setCompanionMenuOpen(v => !v)}
            >
              <Icon name="plus" size={13} /><span>{uiText("Views")}</span>
            </button>
            <AnchoredPopover
              open={companionMenuOpen}
              anchor={companionOpenBtnRef.current}
              placement="bottom-end"
              role="menu"
              label={uiText("Open a view in this companion window")}
              className="topbar-open-pop"
              onClose={refocus => { setCompanionMenuOpen(false); if (refocus) companionOpenBtnRef.current?.focus({ preventScroll: true }); }}
              onClick={e => { if ((e.target as HTMLElement).closest('button')) setCompanionMenuOpen(false); }}
            >
              <div className="topbar-open-head"><span>{uiText("Open in companion window")}</span></div>
              {addMenu}
            </AnchoredPopover>
          </>
        )}
        <button type="button" className="shell-companion-btn primary" onClick={onExitCompanion}>
          <Icon name="dock-back" size={13} /><span>{uiText("Dock all back")}</span>
        </button>
      </div>
    </header>
  );
}
