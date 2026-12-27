import { getLanguage, useLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import { LanguageSwitcher } from './i18n/language-switcher.js';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import * as motion from 'motion/react-m';
import type { BrowserClient, BrowserConnection, BrowserProcessReport, LocalAppSummary, ProjectSummary, WorkspaceSnapshot } from '../src/browser.js';
import type { buildStudioAgents, StudioAgentItem } from '../src/studio-agents.js';
import type { useAgentSessionsNow } from './agent-now.js';
import type { AgentTab } from './agent-tab.js';
import { ProviderMark } from './brand-marks.js';
import { processComposition, renameComposition, renameConversationTitle, type ServerFileTarget } from './canvas.js';
import { ConnectTrigger, ExternalAgentsSection, type useConnectSummary } from './connection-status.js';
import type { Language } from './explore.js';
import { projectName } from './home.js';
import { Icon, type IconName } from './icons.js';
import { shortcut } from './platform.js';
import type { PlaceRow, Section, SourceRow } from './project.js';
import { ProjectActionMenu, ProjectList } from './project-list.js';
import { clock, until, type Phase } from './shell-address.js';
import type { CaptureExportKind, CaptureExportState } from './shell-capture.js';
import type { ShellConversationItem } from './shell-commands.js';
import type { SourceItem } from './sources.js';
import { AnchoredPopover, RollingNumber, springs } from './ui/index.js';
import { StudioToolbarButtons } from './studio-toolbar.js';
import type { useLiveValues } from '@rho-workspace/plugin-kernel/ui-light';
import type { useServerSources } from './studio-tools-context.js';

const PluginNavigation = lazy(() => import('./plugins.js').then(module => ({ default: module.PluginNavigation })));
const ProjectNavigation = lazy(() => import('./project.js').then(module => ({ default: module.ProjectNavigation })));
const ThemeSwitcher = lazy(() => import('./theme-switcher.js').then(module => ({ default: module.ThemeSwitcher })));

export function ConnectionContextSections({
  setContextSlot,
  feedbackContext,
  phase,
  readAt,
  offlineAt,
  connectionNote,
  error,
  reread,
  link,
  openProcesses,
  activeSnapshot,
  client,
  connectSummary,
  disconnectTrigger,
  can,
  cannot,
  linkFolder,
  onOpenSession,
  onOpenFile,
  onOpenAgents,
  onOpenGraph,
  onCloseContext,
  onAskDisconnect,
}: {
  setContextSlot: (el: HTMLDivElement | null) => void;
  feedbackContext: boolean;
  phase: Phase;
  readAt: Date | null;
  offlineAt: Date | null;
  connectionNote: string;
  error: string;
  reread: () => void;
  link: BrowserConnection | null;
  openProcesses: () => void;
  activeSnapshot: WorkspaceSnapshot | null;
  client: BrowserClient;
  connectSummary: ReturnType<typeof useConnectSummary>;
  disconnectTrigger: RefObject<HTMLButtonElement | null>;
  can: string[];
  cannot: string[];
  linkFolder: string;
  onOpenSession: (id: string) => void;
  onOpenFile: (path: string) => void;
  onOpenAgents: () => void;
  onOpenGraph: () => void;
  onCloseContext: () => void;
  onAskDisconnect: (trigger: HTMLElement | null) => void;
}) {
  const { t } = useLanguage();
  return (
    <>
      <div ref={setContextSlot} className="context-slot" />
      {!feedbackContext && (
        <>
          <section className="context-section connect-section" aria-labelledby="connection-heading">
            <h3 className="caption visually-hidden" id="connection-heading">{t.connection}</h3>
            <div className={'connect-service-strip ' + phase}>
              <span className="connect-service-mark" aria-hidden="true">
                <Icon name={phase === 'offline' ? 'offline' : phase === 'live' ? 'signal' : 'refresh'} size={15} />
              </span>
              <div className="connect-service-title">
                <strong>{phase === 'live' ? t.updated : phase === 'offline' ? t.unreachable : t.connecting}</strong>
                <small title={connectionNote}>
                  {phase === 'live' ? (readAt ? t.synced(clock(readAt)) : t.liveUpdates)
                    : phase === 'offline' ? (offlineAt ? t.offlineSince(clock(offlineAt)) : t.notReached)
                    : t.reading}
                </small>
              </div>
              <div className="connect-service-actions">
                <button
                  className={phase === 'offline' ? 'small-button primary' : 'icon-button'}
                  aria-label={phase === 'offline' ? t.reconnect : t.refresh}
                  title={phase === 'offline' ? t.reconnect : t.refresh + ' · ' + connectionNote}
                  onClick={reread}
                >
                  {phase === 'offline' ? t.reconnect : <Icon name="refresh" size={14} />}
                </button>
                {!link && (
                  <button
                    className="icon-button"
                    aria-label={t.manageProcesses}
                    title={t.manageProcesses}
                    onClick={() => { onCloseContext(); openProcesses(); }}
                  >
                    <Icon name="server" size={14} />
                  </button>
                )}
              </div>
            </div>
            {phase === 'offline' && error && <p className="access-problem">{error}</p>}
          </section>
          {activeSnapshot && client && (
            <ExternalAgentsSection
              client={client}
              snapshot={activeSnapshot}
              summary={connectSummary}
              linked={!!link}
              onOpenSession={onOpenSession}
              onOpenFile={onOpenFile}
              onOpenAgents={onOpenAgents}
              onOpenGraph={onOpenGraph}
            />
          )}
          <section className="context-section connect-section" aria-labelledby="tab-access-heading">
            <h3 className="caption visually-hidden" id="tab-access-heading">{t.thisTab}</h3>
            <details className="access-disclosure" open={!!link}>
              <summary>
                <span className="access-mark" aria-hidden="true"><Icon name={link ? 'link' : 'monitor'} size={14} /></span>
                <div className="access-title">
                  <strong>{link ? t.fromLink : t.machine}</strong>
                  <small>
                    {link
                      ? (link.expiresAt ? t.expires(until(link.expiresAt)) : t.scoped)
                      : t.fullAccess}
                  </small>
                </div>
                <span className="access-disclosure-caret" aria-hidden="true"><Icon name="chevron" size={13} /></span>
              </summary>
              <div className="access-disclosure-body">
                <p className="access-scope" title={link?.root}>
                  <Icon name="folder" size={14} />
                  <span>
                    {link
                      ? (linkFolder ? <><strong>{linkFolder}</strong>{t.subfolders}</> : t.chosenFolder)
                      : t.everyProject}
                  </span>
                </p>
                <ul className="access-can" aria-label={t.tabRights}>
                  {can.map(item => <li key={item}><Icon name="check" size={13} stroke={2.2} /><span>{item}</span></li>)}
                  {cannot.map(item => (
                    <li key={item} className="not">
                      <Icon name="minus" size={13} stroke={2.2} />
                      <span>{item}<span className="visually-hidden">{t.denied}</span></span>
                    </li>
                  ))}
                </ul>
                {link && (
                  <button ref={disconnectTrigger} className="access-leave" onClick={() => onAskDisconnect(disconnectTrigger.current)}>
                    <Icon name="unlink" size={14} />{t.useLocalInstead}
                  </button>
                )}
              </div>
            </details>
          </section>
        </>
      )}
    </>
  );
}

export function DisconnectConfirmDialog({
  dialogRef,
  onCancel,
  onClose,
  onConfirm,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  onCancel: () => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useLanguage();
  return (
    <dialog
      ref={dialogRef}
      className="confirm"
      aria-labelledby="disconnect-title"
      aria-describedby="disconnect-body"
      onCancel={onCancel}
      onClose={onClose}
    >
      <h2 id="disconnect-title">{t.useLocalQuestion}</h2>
      <p id="disconnect-body">
        {t.useLocalDetail}
      </p>
      <div className="dialog-actions">
        <button onClick={onCancel}>{t.cancel}</button>
        <button className="danger" onClick={onConfirm}>{t.useLocal}</button>
      </div>
    </dialog>
  );
}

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
  const externalCount = phase === 'live' ? (connectSummary?.badgeAgents.length ?? 0) : 0;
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

export function ShellNavigation({
  railBeside = false,
  inProject,
  project,
  projects,
  projectList,
  projectStates,
  pinnedProjectIds,
  projectsCollapsed,
  pickingProjectFolder,
  projectVisible,
  screen,
  overview,
  section,
  agentTab,
  snapshot,
  here,
  sources,
  filesReadAt,
  files,
  filesTruncated,
  filesFilter,
  addingSource,
  remote,
  narrow,
  placeTabs,
  conversations,
  agentSessions,
  agentNow,
  studioAgentItems,
  agentOpen,
  panelConversation,
  arrangeable,
  readsValues,
  values,
  link,
  client,
  pluginId,
  installedExtensions,
  commandTrigger,
  toolsBtnRef,
  toolsMenuOpen,
  setToolsMenuOpen,
  toolsActive,
  processAttn,
  processSummary,
  canExportCapture,
  captureExport,
  studioOpen,
  shownProcess,
  contextTrigger,
  phase,
  readAt,
  offlineAt,
  connectionNote,
  connectSummary,
  context,
  feedbackContext,
  onReread,
  sessionTitle,
  pick,
  closeTools,
  onGoHome,
  onOpenCommands,
  onCreateProject,
  onOpenProjectFolder,
  onToggleProjectsCollapsed,
  onTogglePinProject,
  onSwitchProject,
  onProjectNewConversation,
  onProjectSettings,
  onRevealProject,
  onCopyError,
  onRemoveProject,
  onShowOverview,
  onChoosePlugin,
  onShowRemoteFiles,
  onOpenServerFile,
  onShowAgentPage,
  onTalk,
  onOpenChatOnly,
  onAskInWorkspace,
  onNewWorkspace,
  onCloseWorkspace,
  onBatchRemoveWorkspaces,
  onShowProcess,
  onGo,
  onShowSources,
  onShowFile,
  onShowVariables,
  onOpenObject,
  onAddSource,
  onShowSection,
  onChooseProject,
  onPlugins,
  onOpenSkills,
  onOpenMcp,
  onOpenThemeStudio,
  onOpenLayoutGallery,
  onOpenProcesses,
  onRunCaptureExport,
  onToggleConnect,
  localApps,
  onOpenApp,
  onRestartApp,
  onStopApp,
  onAddApp,
  onEditApp,
  onRemoveApp,
  onOpenExtensionApp,
  openReviewCount = 0,
  latestReviewLabel,
  onOpenReviews,
}: {
  railBeside?: boolean;
  client?: BrowserClient;
  inProject: boolean;
  project: ProjectSummary | null;
  projects: ProjectSummary[];
  projectList: ProjectSummary[];
  projectStates: Record<string, 'working' | 'waiting'>;
  pinnedProjectIds: readonly string[];
  projectsCollapsed: boolean;
  pickingProjectFolder: boolean;
  projectVisible: boolean;
  screen: 'home' | 'project' | 'plugins' | 'processes';
  overview: boolean;
  section: Section;
  agentTab: AgentTab;
  snapshot: WorkspaceSnapshot | null;
  here: string;
  sources: Record<SourceRow, SourceItem[]> | null;
  filesReadAt: number | null;
  files: Array<{ path: string }>;
  filesTruncated: boolean;
  filesFilter: 'all' | SourceRow;
  addingSource: boolean;
  remote: ReturnType<typeof useServerSources>;
  narrow: boolean;
  placeTabs: PlaceRow[];
  conversations: ShellConversationItem[];
  agentSessions: ReturnType<typeof useAgentSessionsNow>;
  agentNow: ReturnType<typeof useAgentSessionsNow>['primary'];
  studioAgentItems?: readonly StudioAgentItem[];
  agentOpen: boolean;
  panelConversation: string | null;
  arrangeable: boolean;
  readsValues: boolean;
  values: ReturnType<typeof useLiveValues>;
  link: BrowserConnection | null;
  pluginId: string;
  installedExtensions: Array<{ id: string; title: string; enabled: boolean }>;
  commandTrigger: RefObject<HTMLButtonElement | null>;
  toolsBtnRef: RefObject<HTMLButtonElement | null>;
  toolsMenuOpen: boolean;
  setToolsMenuOpen: (next: boolean | ((v: boolean) => boolean)) => void;
  toolsActive: boolean;
  processAttn: number;
  processSummary: BrowserProcessReport['summary'] | null;
  canExportCapture: boolean;
  captureExport: CaptureExportState | null;
  studioOpen: boolean;
  shownProcess: string | null;
  contextTrigger: RefObject<HTMLButtonElement | null>;
  phase: Phase;
  readAt: Date | null;
  offlineAt: Date | null;
  connectionNote: string;
  connectSummary: ReturnType<typeof useConnectSummary>;
  context: boolean;
  feedbackContext: boolean;
  onReread: () => void;
  sessionTitle: (c: { conversationId: string; agentTitle?: string | null; title: string }) => string;
  pick: (run: () => void) => () => void;
  closeTools: (run: () => void) => () => void;
  onGoHome: () => void;
  onOpenCommands: () => void;
  onCreateProject: () => void;
  onOpenProjectFolder?: () => void;
  onToggleProjectsCollapsed: () => void;
  onTogglePinProject: (target: ProjectSummary) => void;
  onSwitchProject: (next: ProjectSummary) => void;
  onProjectNewConversation?: (target: ProjectSummary) => void;
  onProjectSettings: (target: ProjectSummary) => void;
  onRevealProject?: (target: ProjectSummary) => void;
  onCopyError: (message: string) => void;
  onRemoveProject: (target: ProjectSummary) => void;
  onShowOverview: () => void;
  onChoosePlugin: (id: string) => void;
  onShowRemoteFiles: (placeId: string, file?: string) => void;
  onOpenServerFile?: (target: ServerFileTarget) => Promise<void>;
  onShowAgentPage: (tab: AgentTab) => void;
  onTalk: () => void;
  onOpenChatOnly?: (conversationId: string) => void;
  onAskInWorkspace?: (compositionId: string) => void;
  onNewWorkspace: () => void;
  onCloseWorkspace: (id: string) => void;
  onBatchRemoveWorkspaces?: (batch: { workspaceIds: string[]; conversations: Array<{ id: string; title: string }> }) => Promise<void> | void;
  onShowProcess: (id: string) => void;
  onGo: (next: Section) => void;
  onShowSources: (next: SourceRow) => void;
  onShowFile: (row: SourceRow, item: SourceItem) => void;
  onShowVariables: () => void;
  onOpenObject: (language: Language, valueName: string, notebook?: string) => void;
  onAddSource: () => void;
  onShowSection: (section: Section) => void;
  onChooseProject: (next: ProjectSummary) => void;
  onPlugins: () => void;
  onOpenSkills?: () => void;
  onOpenMcp?: () => void;
  onOpenThemeStudio?: () => void;
  onOpenLayoutGallery?: () => void;
  onOpenProcesses: () => void;
  onRunCaptureExport: (kind: CaptureExportKind) => void;
  onToggleConnect: () => void;
  localApps?: readonly LocalAppSummary[];
  onOpenApp?: (id: string) => void;
  onRestartApp?: (id: string) => void;
  onStopApp?: (id: string) => void;
  onAddApp?: () => void;
  onEditApp?: (app: LocalAppSummary) => void;
  onRemoveApp?: (id: string) => void;
  onOpenExtensionApp?: (pluginId: string) => void;
  openReviewCount?: number;
  latestReviewLabel?: string;
  onOpenReviews?: () => void;
}) {
  const { t } = useLanguage();
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [projectCopied, setProjectCopied] = useState(false);
  const projectMenuRef = useRef<HTMLButtonElement>(null);
  const projectCopiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (projectCopiedTimer.current) clearTimeout(projectCopiedTimer.current); }, []);
  useEffect(() => { setProjectMenuOpen(false); }, [project?.id]);

  function copyActiveValue(value: string, label: string) {
    navigator.clipboard.writeText(value).then(() => {
      setProjectCopied(true);
      if (projectCopiedTimer.current) clearTimeout(projectCopiedTimer.current);
      projectCopiedTimer.current = setTimeout(() => setProjectCopied(false), 1400);
    }, () => onCopyError(uiText("Could not copy {0}.", label)));
  }

  return (
    <>
      {railBeside && inProject && project ? (
        <div className="project-panel-top">
          <div className="project-panel-head">
            <button
              type="button"
              className="project-panel-title"
              title={projectName(project) + '\n' + project.root}
              onClick={pick(onShowOverview)}
            >
              <span>{projectName(project)}</span>
            </button>
            <div className="project-panel-actions">
              <button
                ref={projectMenuRef}
                type="button"
                className="icon-button"
                aria-haspopup="menu"
                aria-expanded={projectMenuOpen}
                aria-label={uiText("Project actions for ") + projectName(project)}
                title={uiText("Project actions")}
                onClick={() => setProjectMenuOpen(v => !v)}
              >
                <Icon name={projectCopied ? 'check' : 'more-vertical'} size={15} />
              </button>
            </div>
            <ProjectActionMenu
              open={projectMenuOpen}
              anchor={projectMenuRef.current}
              placement="bottom-end"
              project={project}
              pinned={pinnedProjectIds.includes(project.id)}
              onClose={refocus => { setProjectMenuOpen(false); if (refocus) projectMenuRef.current?.focus({ preventScroll: true }); }}
              onTogglePin={() => onTogglePinProject(project)}
              onNewConversation={onProjectNewConversation ? pick(() => onProjectNewConversation(project)) : undefined}
              onCopyName={() => copyActiveValue(projectName(project), 'project name')}
              onCopyPath={() => copyActiveValue(project.root, 'folder path')}
              onSettings={pick(() => onProjectSettings(project))}
              onReveal={onRevealProject ? () => onRevealProject(project) : undefined}
              onRemove={link ? undefined : () => onRemoveProject(project)}
            />
          </div>
          <button
            ref={commandTrigger}
            type="button"
            className="project-command-pill command-trigger"
            aria-label={getLanguage().t.commandSearch}
            aria-keyshortcuts="Meta+K Control+K"
            title={uiText("Commands · ") + shortcut}
            onClick={onOpenCommands}
          >
            <Icon name="search" size={13} />
            <span>{getLanguage().t.command}</span>
            <kbd>{shortcut}</kbd>
          </button>
        </div>
      ) : (
        <div className="side-head">
          <button className="brand" onClick={pick(onGoHome)} aria-label={t.allProjectsTitle} aria-current={!inProject ? 'page' : undefined}>
            <span className="brand-mark" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                <path d="M5 20.7 7.7 9a6.2 6.2 0 1 1 1.4 5.7" stroke="currentColor" strokeWidth="3.1" strokeLinecap="round" />
              </svg>
            </span>
            <strong>Rho</strong>
          </button>
          <button
            ref={commandTrigger}
            className="command-search command-trigger"
            aria-label={t.commandSearch}
            aria-keyshortcuts="Meta+K Control+K"
            title={t.commands + ' · ' + shortcut}
            onClick={onOpenCommands}
          >
            <Icon name="search" size={17} /><kbd>{shortcut}</kbd>
          </button>
        </div>
      )}
      <div className="side-scroll">
        {!railBeside && screen !== 'plugins' && (
          <ProjectList
            projects={projectList}
            total={projects.length}
            current={project?.id ?? null}
            activeProject={inProject ? project : null}
            home={!inProject}
            collapsed={projectsCollapsed}
            onToggleCollapsed={onToggleProjectsCollapsed}
            states={projectStates}
            pinnedIds={pinnedProjectIds}
            onTogglePin={onTogglePinProject}
            onHome={pick(onGoHome)}
            onAdd={onCreateProject}
            onOpenFolder={onOpenProjectFolder}
            pickingFolder={pickingProjectFolder}
            onProject={next => pick(() => onSwitchProject(next))()}
            onNewConversation={onProjectNewConversation ? target => pick(() => onProjectNewConversation(target))() : undefined}
            onSettings={target => pick(() => onProjectSettings(target))()}
            onReveal={onRevealProject}
            onCopyError={onCopyError}
            onRemove={link ? undefined : onRemoveProject}
          />
        )}
        {project && inProject && (screen === 'plugins' ? (
          <div className="plugin-nav-sections">
            <button className="nav-row" onClick={pick(onShowOverview)}><Icon name="back" size={14} /><span>{t.backProject}</span></button>
            <Suspense fallback={null}>
              <PluginNavigation catalog={snapshot?.catalog} pluginId={pluginId} thirdParty={installedExtensions} onSelect={id => pick(() => onChoosePlugin(id))()} />
            </Suspense>
          </div>
        ) : (
          <Suspense fallback={null}>
            <ProjectNavigation
              client={client}
              project={project}
              snapshot={snapshot}
              current={here}
              sources={sources}
              filesCount={filesReadAt ? files.filter(f => !f.path.toLowerCase().startsWith('exports/captures/')).length : null}
              filesFilter={filesFilter}
              partial={filesTruncated}
              adding={addingSource}
              servers={remote.places}
              activeServerPlaceId={remote.target?.placeId ?? null}
              readyServerPlaceId={remote.connection?.status === 'Ready' ? remote.connection.placeId ?? null : null}
              onServer={(placeId, file) => pick(() => onShowRemoteFiles(placeId, file))()}
              onServerFile={onOpenServerFile}
              places={narrow ? placeTabs.map(p => ({ ...p, run: pick(p.run) })) : undefined}
              sessions={conversations.map(c => {
                const live = agentSessions.all.find(a => a.conversationId === c.conversationId && a.running);
                const running = c.state === 'running' || !!live;
                const owned = !link && !!snapshot?.conversations?.some(sc => sc.conversationId === c.conversationId);
                return { id: processComposition(c.conversationId), title: sessionTitle(c), agent: c.agent, originAgent: c.originAgent, running, waiting: !!live?.waiting, when: c.lastAt, canTrash: owned && !running };
              })}
              talking={agentOpen && !narrow && panelConversation ? processComposition(panelConversation) : null}
              agentState={agentNow?.waiting ? t.needsYourInput : agentNow?.running ? t.workingSuffix : ''}
              studioAgents={studioAgentItems}
              onAgents={pick(() => onShowAgentPage('conversations'))}
              onNewTask={pick(onTalk)}
              onOpenChatOnly={onOpenChatOnly ? cid => pick(() => onOpenChatOnly(cid))() : undefined}
              onAskInWorkspace={onAskInWorkspace ? id => pick(() => onAskInWorkspace(id))() : undefined}
              onNewLayout={arrangeable ? pick(onNewWorkspace) : undefined}
              onCloseLayout={arrangeable ? onCloseWorkspace : undefined}
              onBatchRemove={arrangeable || !link ? onBatchRemoveWorkspaces : undefined}
              onRenameLayout={arrangeable ? (id, nextTitle) => renameComposition(project.id, id, nextTitle) : undefined}
              onRenameSession={!link ? (cid, nextTitle) => renameConversationTitle(project.id, cid, nextTitle) : undefined}
              onLayout={id => pick(() => onShowProcess(id))()}
              onSection={next => pick(() => onGo(next))()}
              onSources={next => pick(() => onShowSources(next))()}
              onFile={(row, item) => pick(() => onShowFile(row, item))()}
              onVariables={pick(onShowVariables)}
              values={readsValues ? values : null}
              onValue={(language, valueName, notebook) => pick(() => onOpenObject(language, valueName, notebook))()}
              onAddSource={onAddSource}
              localApps={!link ? localApps : undefined}
              extensionApps={!link ? installedExtensions : undefined}
              onOpenApp={!link && onOpenApp ? id => pick(() => onOpenApp(id))() : undefined}
              onRestartApp={!link ? onRestartApp : undefined}
              onStopApp={!link ? onStopApp : undefined}
              onAddApp={!link ? onAddApp : undefined}
              onEditApp={!link ? onEditApp : undefined}
              onRemoveApp={!link ? onRemoveApp : undefined}
              onOpenExtensionApp={!link && onOpenExtensionApp ? id => pick(() => onOpenExtensionApp(id))() : undefined}
            />
          </Suspense>
        ))}
      </div>
      {railBeside ? (
        openReviewCount > 0 && onOpenReviews ? (
          <div className="nav-review-dock">
            <button type="button" className="nav-review-card" onClick={pick(onOpenReviews)}>
              <span className="nav-review-card-top">
                <span className="nav-review-dot" aria-hidden="true" />
                <strong>{uiText("In review")}</strong>
                <span>{openReviewCount} {openReviewCount === 1 ? 'note' : 'notes'}</span>
              </span>
              {latestReviewLabel && <span className="nav-review-card-sub">{latestReviewLabel}</span>}
            </button>
          </div>
        ) : null
      ) : (
        <div className="navigation-footer">
          <div className="nav-tools">
            <button
              ref={toolsBtnRef}
              type="button"
              className={'nav-row nav-tools-trigger rail-settings-btn ' + phase + (toolsActive ? ' active' : '')}
              data-rho-connection={phase}
              aria-haspopup="menu"
              aria-expanded={toolsMenuOpen}
              aria-description={connectionNote}
              aria-label={t.settings}
              onClick={() => setToolsMenuOpen(v => !v)}
            >
              <Icon name="tool" size={16} />
              <span className="nav-row-name">{uiText("Settings &amp; tools")}</span>
              {processAttn > 0 && (
                <span className={'process-nav-badge ' + ((processSummary?.orphaned ?? 0) > 0 ? 'alert' : 'warn')} title={uiText("{0} process issue(s) need attention", processAttn)}>
                  <RollingNumber value={processAttn} />
                </span>
              )}
              <span className={'rail-status-dot ' + phase} aria-hidden="true" />
              <span className="nav-tools-caret" aria-hidden="true"><Icon name="chevron" size={12} /></span>
            </button>
            <SettingsToolsPopover
              open={toolsMenuOpen}
              anchorRef={toolsBtnRef}
              placement="top-start"
              matchWidth
              inProject={inProject}
              project={project}
              projects={projects}
              screen={screen}
              overview={overview}
              section={section}
              agentTab={agentTab}
              link={link}
              processAttn={processAttn}
              processSummary={processSummary}
              phase={phase}
              readAt={readAt}
              offlineAt={offlineAt}
              connectionNote={connectionNote}
              connectSummary={connectSummary}
              onReread={onReread}
              onToggleConnect={pick(onToggleConnect)}
              projectVisible={projectVisible}
              snapshot={snapshot}
              canExportCapture={canExportCapture}
              captureExport={captureExport}
              studioOpen={studioOpen}
              shownProcess={shownProcess}
              setToolsMenuOpen={setToolsMenuOpen}
              closeTools={closeTools}
              onShowSection={onShowSection}
              onShowAgentPage={onShowAgentPage}
              onChooseProject={onChooseProject}
              onPlugins={onPlugins}
              onOpenSkills={onOpenSkills}
              onOpenMcp={onOpenMcp}
              onOpenThemeStudio={onOpenThemeStudio}
              onOpenLayoutGallery={onOpenLayoutGallery}
              onOpenProcesses={onOpenProcesses}
              onRunCaptureExport={onRunCaptureExport}
            />
          </div>
        </div>
      )}
    </>
  );
}

export function ShellTopbar({
  navigationTrigger,
  navigation,
  narrow,
  projectSwitcher,
  inProject,
  placeTabs,
  elsewhere,
  placeName,
  edits,
  projectVisible,
  studioAgents,
  studioOpen,
  contextTrigger,
  phase,
  connectionNote,
  connectSummary,
  context,
  feedbackContext,
  snapshot,
  arrangeable,
  topbarOpenBtnRef,
  topbarMenuOpen,
  setTopbarMenuOpen,
  studioAddMenu,
  layoutTemplatesSection,
  link,
  railDocked = false,
  notesTrigger,
  notesOpen,
  showReview,
  reviewTrigger,
  reviewOpen,
  reviewCount,
  agentTrigger,
  agentOpen,
  onToggleNavigation,
  onOpenCommands,
  onSelectWaitingAgent,
  onFollowAgent,
  onShowPath,
  onStudio,
  onToggleConnect,
  onNewWorkspace,
  onToggleNotes,
  onToggleReview,
  onToggleAgent,
}: {
  navigationTrigger: RefObject<HTMLButtonElement | null>;
  navigation: boolean;
  narrow: boolean;
  projectSwitcher: ReactNode;
  inProject: boolean;
  placeTabs: PlaceRow[];
  elsewhere: { label: string; icon: IconName } | null;
  placeName: string;
  edits: boolean;
  projectVisible: boolean;
  studioAgents: ReturnType<typeof buildStudioAgents>;
  studioOpen: boolean;
  contextTrigger: RefObject<HTMLButtonElement | null>;
  phase: Phase;
  connectionNote: string;
  connectSummary: ReturnType<typeof useConnectSummary>;
  context: boolean;
  feedbackContext: boolean;
  snapshot: WorkspaceSnapshot | null;
  arrangeable: boolean;
  topbarOpenBtnRef: RefObject<HTMLButtonElement | null>;
  topbarMenuOpen: boolean;
  setTopbarMenuOpen: (next: boolean | ((v: boolean) => boolean)) => void;
  studioAddMenu: ReactNode;
  layoutTemplatesSection?: (close: () => void) => ReactNode;
  link: BrowserConnection | null;
  railDocked?: boolean;
  notesTrigger: RefObject<HTMLButtonElement | null>;
  notesOpen: boolean;
  showReview?: boolean;
  reviewTrigger?: RefObject<HTMLButtonElement | null>;
  reviewOpen?: boolean;
  reviewCount?: number;
  agentTrigger: RefObject<HTMLButtonElement | null>;
  agentOpen: boolean;
  onToggleNavigation: () => void;
  onOpenCommands: () => void;
  onSelectWaitingAgent: (conversationId?: string) => void;
  onFollowAgent: (conversationId: string) => void;
  onShowPath: (path: string) => void;
  onStudio: () => void;
  onToggleConnect: () => void;
  onNewWorkspace: () => void;
  onToggleNotes: () => void;
  onToggleReview?: () => void;
  onToggleAgent: () => void;
}) {
  const { t } = useLanguage();
  return (
    <header className="topbar">
      <button
        ref={navigationTrigger}
        className="icon-button"
        aria-label={navigation ? t.hideNav : t.openNav}
        aria-expanded={navigation}
        onClick={onToggleNavigation}
      >
        <Icon name="sidebar" size={18} />
      </button>
      {!navigation && !narrow && projectSwitcher}
      {!navigation && !narrow && (
        <button
          className="icon-button command-trigger"
          aria-label={t.commandSearch}
          aria-keyshortcuts="Meta+K Control+K"
          title={t.searchCommands + ' · ' + shortcut}
          onClick={onOpenCommands}
        >
          <Icon name="search" size={17} />
        </button>
      )}
      {inProject && !narrow ? (
        <nav className="place-tabs" aria-label={t.projectPlaces}>
          {placeTabs.map(p => (
            <button key={p.key} className="place-tab" aria-label={p.label} title={p.label} aria-current={p.current ? 'page' : undefined} onClick={p.run}>
              {p.current && <motion.span layoutId="rho-place-tab-pill" className="place-tab-pill" transition={springs.pill} aria-hidden="true" />}
              <Icon name={p.icon} size={16} /><span>{p.label}</span>
              {p.count ? <span className="place-count" aria-hidden="true"><RollingNumber value={p.count} /></span> : null}
            </button>
          ))}
          {elsewhere && (
            <span className="place-tab place-here" aria-current="page" title={elsewhere.label}>
              <Icon name={elsewhere.icon} size={16} /><span className="location-name">{elsewhere.label}</span>
            </span>
          )}
        </nav>
      ) : (
        <nav className="location" aria-label={t.location}><span className="location-name" aria-current="page">{placeName}</span></nav>
      )}
      {!edits && <span className="read-only"><Icon name="lock" size={12} />{t.readOnly}</span>}
      <div className="topbar-actions">
        {projectVisible && (() => {
          const waiting = studioAgents.waitingItem;
          const operating = studioAgents.operatingItems;
          // When the sidebar is hidden, ConnectTrigger compact already displays operating external Agents in the topbar.
          // On Studio, StudioAgentsBar already renders full live external Agent status directly below the topbar,
          // so keep the topbar quiet (only surfacing urgent waiting-for-input alerts) to prevent narrow-screen collisions.
          if (!waiting && (!operating.length || !navigation || studioOpen)) return null;
          if (waiting) {
            return (
              <button className="agent-chip waiting" title={waiting.detail} onClick={() => onSelectWaitingAgent(waiting.conversationId ?? undefined)}>
                <span className="agent-chip-stack" aria-hidden="true"><span className="agent-chip-avatar"><ProviderMark name={waiting.markName} size={13} /></span></span>
                <span className="pulse-dot" aria-hidden="true" />
                <strong>{t.needsChoice}</strong>
                <span className="agent-chip-what">{waiting.waitingPrompt ?? waiting.name}</span>
              </button>
            );
          }
          if (operating.length === 1) {
            const only = operating[0]!;
            return (
              <button
                className="agent-chip working"
                title={`${only.name} · ${only.detail}`}
                onClick={() => {
                  if (only.conversationId) onFollowAgent(only.conversationId);
                  else if (only.files[0]) onShowPath(only.files[0].path);
                  else onToggleConnect();
                }}
              >
                <span className="agent-chip-stack" aria-hidden="true"><span className="agent-chip-avatar"><ProviderMark name={only.markName} size={13} /></span></span>
                <span className="pulse-dot" aria-hidden="true" />
                <strong>{only.name}</strong>
                <span className="agent-chip-what">{only.action}</span>
              </button>
            );
          }
          const shownMarks = operating.slice(0, 3);
          const tip = operating.map(a => `${a.name} · ${a.action}`).join('\n');
          return (
            <button
              className="agent-chip working multi"
              title={tip}
              onClick={() => { if (!studioOpen) onStudio(); else onToggleConnect(); }}
            >
              <span className="agent-chip-stack multi" aria-hidden="true">
                {shownMarks.map((a, idx) => (
                  <span key={a.id} className="agent-chip-avatar" style={{ zIndex: shownMarks.length - idx }}>
                    <ProviderMark name={a.markName} size={13} />
                  </span>
                ))}
              </span>
              <span className="pulse-dot" aria-hidden="true" />
              <strong><RollingNumber value={operating.length} />{t.activeSuffix}</strong>
            </button>
          );
        })()}
        {/* When wide (or mobile where place tabs collapse to a single title), Studio tools and side panel toggles live in the top-right toolbar. On narrower desktop widths they dock into the right-edge StudioToolRail. */}
        {!railDocked && !navigation && <ConnectTrigger compact buttonRef={contextTrigger} phase={phase} connectionNote={connectionNote} summary={connectSummary} open={context && !feedbackContext} onToggle={onToggleConnect} />}
        {!railDocked && projectVisible && (
          <StudioToolbarButtons
            studioOpen={studioOpen}
            showViews={!!(studioOpen && snapshot && arrangeable)}
            topbarOpenBtnRef={topbarOpenBtnRef}
            topbarMenuOpen={topbarMenuOpen}
            setTopbarMenuOpen={setTopbarMenuOpen}
            studioAddMenu={studioAddMenu}
            layoutTemplatesSection={layoutTemplatesSection}
            onNewWorkspace={onNewWorkspace}
            showNotes={!link}
            notesTrigger={notesTrigger}
            notesOpen={notesOpen}
            onToggleNotes={onToggleNotes}
            showReview={showReview}
            reviewTrigger={reviewTrigger}
            reviewOpen={reviewOpen}
            reviewCount={reviewCount}
            onToggleReview={onToggleReview}
            showAgent
            agentTrigger={agentTrigger}
            agentOpen={agentOpen}
            onToggleAgent={onToggleAgent}
          />
        )}
        {typeof window !== 'undefined' && window.rhoDesktop?.showMenu && (
          <button
            type="button"
            className="icon-button desktop-menu"
            aria-label={t.desktopMenu}
            aria-haspopup="menu"
            aria-keyshortcuts="F10"
            title={t.desktopMenu + ' (F10)'}
            onClick={() => window.rhoDesktop?.showMenu?.()}
          >
            <span>{t.desktopMenu}</span>
            <Icon name="more-horizontal" size={16} />
          </button>
        )}
      </div>
    </header>
  );
}
