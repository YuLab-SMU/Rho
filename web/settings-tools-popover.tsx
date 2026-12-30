import { lazy, Suspense, type RefObject } from 'react';
import type { BrowserConnection, BrowserProcessReport, ProjectSummary, WorkspaceSnapshot } from '../src/browser.js';
import type { AgentTab } from './agent-tab.js';
import type { useConnectSummary } from './connection-status.js';
import { getLanguage, useLanguage } from './i18n/index.js';
import { LanguageSwitcher } from './i18n/language-switcher.js';
import { uiText } from './i18n/messages.js';
import { Icon } from './icons.js';
import type { Section } from './project.js';
import { clock, type Phase } from './shell-address.js';
import type { CaptureExportKind, CaptureExportState } from './shell-capture.js';
import { AnchoredPopover, RollingNumber } from './ui/index.js';

const ThemeSwitcher = lazy(() => import('./theme-switcher.js').then(module => ({ default: module.ThemeSwitcher })));

export function SettingsToolsPopover({
  open,
  anchorRef,
  placement = 'top-start',
  matchWidth = true,
  inProject,
  project,
  projects,
  screen,
  overview,
  section,
  agentTab,
  link,
  processAttn,
  processSummary,
  phase = 'connecting',
  readAt = null,
  offlineAt = null,
  connectionNote = '',
  connectSummary,
  onReread,
  onToggleConnect,
  projectVisible,
  snapshot,
  canExportCapture,
  captureExport,
  studioOpen,
  shownProcess,
  setToolsMenuOpen,
  closeTools,
  onShowSection,
  onShowAgentPage,
  onChooseProject,
  onPlugins,
  onOpenSkills,
  onOpenMcp,
  onOpenThemeStudio,
  onOpenLayoutGallery,
  onOpenProcesses,
  onRunCaptureExport,
}: {
  open: boolean;
  anchorRef: RefObject<HTMLButtonElement | null>;
  placement?: 'top-start' | 'right-end';
  matchWidth?: boolean;
  inProject: boolean;
  project: ProjectSummary | null;
  projects: ProjectSummary[];
  screen: 'home' | 'project' | 'plugins' | 'processes';
  overview: boolean;
  section: Section;
  agentTab: AgentTab;
  link: BrowserConnection | null;
  processAttn: number;
  processSummary: BrowserProcessReport['summary'] | null;
  phase?: Phase;
  readAt?: Date | null;
  offlineAt?: Date | null;
  connectionNote?: string;
  connectSummary?: ReturnType<typeof useConnectSummary>;
  onReread?: () => void;
  onToggleConnect?: () => void;
  projectVisible: boolean;
  snapshot: WorkspaceSnapshot | null;
  canExportCapture: boolean;
  captureExport: CaptureExportState | null;
  studioOpen: boolean;
  shownProcess: string | null;
  setToolsMenuOpen: (next: boolean | ((v: boolean) => boolean)) => void;
  closeTools: (run: () => void) => () => void;
  onShowSection: (section: Section) => void;
  onShowAgentPage: (tab: AgentTab) => void;
  onChooseProject: (next: ProjectSummary) => void;
  onPlugins: () => void;
  onOpenSkills?: () => void;
  onOpenMcp?: () => void;
  onOpenThemeStudio?: () => void;
  onOpenLayoutGallery?: () => void;
  onOpenProcesses: () => void;
  onRunCaptureExport: (kind: CaptureExportKind) => void;
}) {
  const { t } = useLanguage();
  const statusHeading = phase === 'live' ? t.connected : phase === 'offline' ? t.unreachable : t.connecting;
  const externalCount = phase === 'live' ? (connectSummary?.onlineCount ?? 0) : 0;
  const statusDetail = phase === 'live'
    ? (externalCount > 0
        ? t.connectedCount(externalCount)
        : readAt ? t.synced(clock(readAt)) : t.liveUpdates)
    : phase === 'offline'
      ? (offlineAt ? t.offlineSince(clock(offlineAt)) : t.notReached)
      : t.reading;
  return (
    <AnchoredPopover
      open={open}
      anchor={anchorRef.current}
      placement={placement}
      matchWidth={matchWidth}
      role="menu"
      label={getLanguage().t.settings}
      className="nav-tools-pop"
      onClose={refocus => { setToolsMenuOpen(false); if (refocus) anchorRef.current?.focus({ preventScroll: true }); }}
    >
      {onToggleConnect && (
        <>
          <div className={'nav-tools-conn ' + phase}>
            <button
              type="button"
              role="menuitem"
              className="nav-tools-conn-main"
              aria-description={connectionNote}
              title={t.access + (connectionNote ? ' · ' + connectionNote : '')}
              onClick={closeTools(onToggleConnect)}
            >
              <span className={'rail-status-dot ' + phase} aria-hidden="true" />
              <span className="nav-tools-conn-copy">
                <strong>{statusHeading}</strong>
                <small>{statusDetail}</small>
              </span>
              <span className="nav-tools-conn-caret" aria-hidden="true"><Icon name="chevron" size={12} /></span>
            </button>
            {onReread && (
              <button
                type="button"
                className={'icon-button nav-tools-conn-refresh' + (phase === 'offline' ? ' offline' : '')}
                aria-label={phase === 'offline' ? t.reconnect : t.refresh}
                title={phase === 'offline' ? t.reconnect : t.refresh}
                onClick={onReread}
              >
                <Icon name="refresh" size={13} />
              </button>
            )}
          </div>
          <div className="nav-tools-sep" role="separator" />
        </>
      )}
      {inProject && <button role="menuitem" className="nav-tools-item" aria-current={screen === 'project' && overview && section === 'settings' ? 'page' : undefined} onClick={closeTools(() => onShowSection('settings'))}><Icon name="context" size={15} /><span>{getLanguage().t.projectSettings}</span></button>}
      {inProject && <button role="menuitem" className="nav-tools-item" aria-current={screen === 'project' && overview && section === 'agent' && agentTab === 'agents' ? 'page' : undefined} onClick={closeTools(() => onShowAgentPage('agents'))}><Icon name="spark" size={15} /><span>{getLanguage().t.manageAgents}</span></button>}
      {(inProject || projects.length > 0) && (
        <>
          <button role="menuitem" className="nav-tools-item" aria-current={screen === 'plugins' ? 'page' : undefined} onClick={closeTools(() => { if (!project && projects[0]) onChooseProject(projects[0]); onPlugins(); })}><Icon name="plugins" size={15} /><span>{getLanguage().t.plugins}</span></button>
          <button role="menuitem" className="nav-tools-item" aria-current={screen === 'project' && (section === 'skills' || section === 'rho-skills') ? 'page' : undefined} onClick={closeTools(() => { if (!project && projects[0]) onChooseProject(projects[0]); if (onOpenSkills) onOpenSkills(); else onShowSection('skills'); })}><Icon name="book" size={15} /><span>{getLanguage().t.skills}</span></button>
          {!link && <button role="menuitem" className="nav-tools-item" aria-current={screen === 'project' && section === 'mcp' ? 'page' : undefined} onClick={closeTools(() => { if (!project && projects[0]) onChooseProject(projects[0]); if (onOpenMcp) onOpenMcp(); else onShowSection('mcp'); })}><Icon name="plug" size={15} /><span>{getLanguage().t.mcpServers}</span></button>}
          {onOpenLayoutGallery && <button role="menuitem" className="nav-tools-item" onClick={closeTools(onOpenLayoutGallery)}><Icon name="layout" size={15} /><span>{uiText("Workspace layouts")}</span></button>}
        </>
      )}
      {!link && (
        <button role="menuitem" className="nav-tools-item" aria-current={screen === 'processes' ? 'page' : undefined} onClick={closeTools(onOpenProcesses)}>
          <Icon name="server" size={15} /><span>{getLanguage().t.localProcesses}</span>
          {processAttn > 0 && <span className={'process-nav-badge ' + ((processSummary?.orphaned ?? 0) > 0 ? 'alert' : 'warn')}><RollingNumber value={processAttn} /></span>}
        </button>
      )}
      {(inProject || projects.length > 0 || !link) && <div className="nav-tools-sep" role="separator" />}
      <LanguageSwitcher />
      <div className="nav-tools-sep" role="separator" />
      <div className="nav-tools-label">{t.appearance}</div>
      <Suspense fallback={null}><ThemeSwitcher onOpenStudio={onOpenThemeStudio ? closeTools(onOpenThemeStudio) : undefined} /></Suspense>
      {projectVisible && snapshot && canExportCapture && (
        <>
          <div className="nav-tools-sep" role="separator" />
          <div className="nav-tools-label">{getLanguage().t.exportCapture}</div>
          <button role="menuitem" className="nav-tools-item" title={getLanguage().t.snapshotHint} disabled={!!captureExport?.busy} onClick={() => void onRunCaptureExport('shot')}><Icon name="image" size={15} /><span>{getLanguage().t.snapshot}</span></button>
          <button role="menuitem" className="nav-tools-item" title={getLanguage().t.stageHint} disabled={!!captureExport?.busy} onClick={() => void onRunCaptureExport('stage')}><Icon name="layout" size={15} /><span>{getLanguage().t.stage}</span></button>
          {studioOpen && shownProcess && (
            <>
              <button role="menuitem" className="nav-tools-item" disabled={!!captureExport?.busy} onClick={() => void onRunCaptureExport('replay-gif')}><Icon name="run" size={15} /><span>{getLanguage().t.gif}</span></button>
              <button role="menuitem" className="nav-tools-item" disabled={!!captureExport?.busy} onClick={() => void onRunCaptureExport('replay-mp4')}><Icon name="monitor" size={15} /><span>{getLanguage().t.mp4}</span></button>
            </>
          )}
        </>
      )}
    </AnchoredPopover>
  );
}
