import { uiText } from './i18n/messages.js';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { motion } from 'motion/react';
import type { ProjectSummary, WorkspaceSnapshot } from '../src/browser.js';
import type { buildStudioAgents } from '../src/studio-agents.js';
import { ProviderMark } from './brand-marks.js';
import { compositionName, renameConversationTitle } from './canvas.js';
import { projectName as name } from './home.js';
import { Icon } from './icons.js';
import { useImeGuard } from './platform.js';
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
      <p>{compositionName(closedWorkspace.id, closedWorkspace.projectId)} {uiText("is closed. Its files, sessions and conversations are unchanged.")}</p>
      <button onClick={onReopen}>{uiText("Undo")}</button>
      <button className="shell-quiet" aria-label={uiText("Dismiss")} onClick={onDismiss}><Icon name="close" size={14} /></button>
    </motion.div>
  );
}

export function StudioConversationBar({
  projectId,
  compositionId,
  shownProcess,
  shownTitle,
  shownSession,
  running,
  linked,
  replayActive,
  onToggleReplay,
  setOutputsSlot,
  setStepsSlot,
  setModesSlot,
}: {
  projectId: string;
  compositionId: string;
  shownProcess: string;
  shownTitle: string;
  shownSession: { agent: string; state: string } | undefined;
  running: boolean;
  linked: boolean;
  replayActive: boolean;
  onToggleReplay: () => void;
  setOutputsSlot: (el: HTMLDivElement | null) => void;
  setStepsSlot: (el: HTMLDivElement | null) => void;
  setModesSlot: (el: HTMLDivElement | null) => void;
}) {
  const [editingStudioTitle, setEditingStudioTitle] = useState<string | null>(null);
  const studioTitleIme = useImeGuard();
  const studioTitleInput = useRef<HTMLInputElement | null>(null);
  const studioTitleCancelled = useRef(false);
  useEffect(() => setEditingStudioTitle(null), [compositionId, projectId]);

  return (
    <div className="studio-bar">
      <h2
        className="studio-title"
        title={(uiText("Conversation ·") + " ") + shownTitle + (!linked ? (" " + uiText("· Double-click to rename")) : '')}
        onDoubleClick={!linked ? () => { studioTitleCancelled.current = false; studioTitleInput.current = null; setEditingStudioTitle(shownTitle); } : undefined}
      >
        {shownSession ? (
          <span className="studio-title-mark" aria-hidden="true">
            <ProviderMark name={shownSession.agent} size={15} />
            {running && <span className="pulse-dot" />}
          </span>
        ) : <Icon name="chat" size={14} />}
        {editingStudioTitle !== null ? (
          <input
            ref={el => { if (el && studioTitleInput.current !== el) { studioTitleInput.current = el; el.focus(); el.select(); } }}
            className="studio-title-input"
            value={editingStudioTitle}
            maxLength={80}
            aria-label={(uiText("Rename") + " ") + shownTitle}
            onChange={e => setEditingStudioTitle(e.target.value)}
            onCompositionStart={studioTitleIme.onCompositionStart}
            onCompositionEnd={studioTitleIme.onCompositionEnd}
            onBlur={() => {
              studioTitleIme.onBlur();
              if (!studioTitleCancelled.current && editingStudioTitle.trim()) renameConversationTitle(projectId, shownProcess, editingStudioTitle);
              studioTitleCancelled.current = false;
              setEditingStudioTitle(null);
              studioTitleInput.current = null;
            }}
            onKeyDown={e => {
              e.stopPropagation();
              if (studioTitleIme.isBlocked(e)) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                if (editingStudioTitle.trim()) renameConversationTitle(projectId, shownProcess, editingStudioTitle);
                setEditingStudioTitle(null);
                studioTitleInput.current = null;
              } else if (studioTitleIme.isEscape(e)) {
                e.preventDefault();
                studioTitleCancelled.current = true;
                setEditingStudioTitle(null);
                studioTitleInput.current = null;
              }
            }}
          />
        ) : <span>{shownTitle}</span>}
      </h2>
      <div ref={setOutputsSlot} className="studio-bar-slot" />
      <div ref={setStepsSlot} className="steps-slot" />
      <div className="studio-bar-actions">
        <button
          className={'small-button studio-quick' + (replayActive ? ' active' : '')}
          aria-pressed={replayActive}
          title={uiText("Show or hide step-by-step replay timeline")}
          onClick={onToggleReplay}
        >
          <Icon name="restore" size={13} /><span>{uiText("Replay")}</span>
        </button>
        <div ref={setModesSlot} className="studio-bar-slot" />
      </div>
    </div>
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
        <span className="companion-bar-place">{compositionName(composition?.compositionId ?? compositionId, project.id)}</span>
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
