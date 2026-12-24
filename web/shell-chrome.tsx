import { lazy, Suspense, type ReactNode, type RefObject } from 'react';
import { motion } from 'motion/react';
import type { BrowserClient, BrowserConnection, BrowserProcessReport, ProjectSummary, WorkspaceSnapshot } from '../src/browser.js';
import type { buildStudioAgents } from '../src/studio-agents.js';
import type { useAgentSessionsNow } from './agent-now.js';
import type { AgentTab } from './agent-tab.js';
import { ProviderMark } from './brand-marks.js';
import { processComposition, renameComposition, renameConversationTitle } from './canvas.js';
import { ConnectTrigger, ExternalAgentsSection, type useConnectSummary } from './connection-status.js';
import type { Language } from './explore.js';
import { Icon, type IconName } from './icons.js';
import { shortcut } from './platform.js';
import { ProjectNavigation, type PlaceRow, type Section, type SourceRow } from './project.js';
import { ProjectList } from './project-list.js';
import { clock, until, type Phase } from './shell-address.js';
import type { CaptureExportKind, CaptureExportState } from './shell-capture.js';
import type { ShellConversationItem } from './shell-commands.js';
import type { SourceItem } from './sources.js';
import { AnchoredPopover, RollingNumber, springs } from './ui/index.js';
import type { useLiveValues } from '@rho-workspace/plugin-kernel/ui-light';
import type { useServerSources } from './studio-tools-context.js';

const PluginNavigation = lazy(() => import('./plugins.js').then(module => ({ default: module.PluginNavigation })));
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
  return (
    <>
      <div ref={setContextSlot} className="context-slot" />
      {!feedbackContext && (
        <>
          <section className="context-section connect-section" aria-labelledby="connection-heading">
            <h3 className="caption visually-hidden" id="connection-heading">Connection</h3>
            <div className={'connect-service-strip ' + phase}>
              <span className="connect-service-mark" aria-hidden="true">
                <Icon name={phase === 'offline' ? 'offline' : phase === 'live' ? 'signal' : 'refresh'} size={15} />
              </span>
              <div className="connect-service-title">
                <strong>{phase === 'live' ? 'Up to date' : phase === 'offline' ? "Can't reach Rho" : 'Connecting'}</strong>
                <small title={connectionNote}>
                  {phase === 'live' ? (readAt ? 'Synced ' + clock(readAt) + ' · live' : 'Live updates on')
                    : phase === 'offline' ? (offlineAt ? 'Offline since ' + clock(offlineAt) : 'Not reached yet')
                    : 'Reading project…'}
                </small>
              </div>
              <div className="connect-service-actions">
                <button
                  className={phase === 'offline' ? 'small-button primary' : 'icon-button'}
                  aria-label={phase === 'offline' ? 'Reconnect' : 'Refresh'}
                  title={phase === 'offline' ? 'Reconnect' : 'Refresh · ' + connectionNote}
                  onClick={reread}
                >
                  {phase === 'offline' ? 'Reconnect' : <Icon name="refresh" size={14} />}
                </button>
                {!link && (
                  <button
                    className="icon-button"
                    aria-label="Manage local processes"
                    title="Manage local processes"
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
            <h3 className="caption visually-hidden" id="tab-access-heading">This tab</h3>
            <details className="access-disclosure" open={!!link}>
              <summary>
                <span className="access-mark" aria-hidden="true"><Icon name={link ? 'link' : 'monitor'} size={14} /></span>
                <div className="access-title">
                  <strong>{link ? 'Opened from a link' : 'This machine'}</strong>
                  <small>
                    {link
                      ? (link.expiresAt ? 'Expires ' + until(link.expiresAt).replace(/^(Today|Tomorrow)/, word => word.toLowerCase()) : 'Scoped link')
                      : 'Full local access · no link'}
                  </small>
                </div>
                <span className="access-disclosure-caret" aria-hidden="true"><Icon name="chevron" size={13} /></span>
              </summary>
              <div className="access-disclosure-body">
                <p className="access-scope" title={link?.root}>
                  <Icon name="folder" size={14} />
                  <span>
                    {link
                      ? (linkFolder ? <><strong>{linkFolder}</strong> and the folders in it</> : 'The folder whoever runs Rho chose')
                      : 'Every project in the folder Rho serves'}
                  </span>
                </p>
                <ul className="access-can" aria-label="What this tab can do">
                  {can.map(item => <li key={item}><Icon name="check" size={13} stroke={2.2} /><span>{item}</span></li>)}
                  {cannot.map(item => (
                    <li key={item} className="not">
                      <Icon name="minus" size={13} stroke={2.2} />
                      <span>{item}<span className="visually-hidden">: not allowed</span></span>
                    </li>
                  ))}
                </ul>
                {link && (
                  <button ref={disconnectTrigger} className="access-leave" onClick={() => onAskDisconnect(disconnectTrigger.current)}>
                    <Icon name="unlink" size={14} />Use this machine's access instead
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
  return (
    <dialog
      ref={dialogRef}
      className="confirm"
      aria-labelledby="disconnect-title"
      aria-describedby="disconnect-body"
      onCancel={onCancel}
      onClose={onClose}
    >
      <h2 id="disconnect-title">Use this machine's access?</h2>
      <p id="disconnect-body">
        This tab stops using its link and keeps working as this machine. Open projects, unsaved edits and running work are unchanged.
      </p>
      <div className="dialog-actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="danger" onClick={onConfirm}>Use this machine</button>
      </div>
    </dialog>
  );
}

export function ShellNavigation({
  inProject,
  project,
  projects,
  projectList,
  projectStates,
  projectVisible,
  projectSwitcher,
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
  agentOpen,
  panelConversation,
  arrangeable,
  readsValues,
  values,
  link,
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
  connectionNote,
  connectSummary,
  context,
  feedbackContext,
  sessionTitle,
  pick,
  closeTools,
  onGoHome,
  onOpenCommands,
  onHomeCreate,
  onSwitchProject,
  onRemoveProject,
  onShowOverview,
  onChoosePlugin,
  onShowRemoteFiles,
  onShowAgentPage,
  onTalk,
  onNewWorkspace,
  onCloseWorkspace,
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
  onOpenProcesses,
  onRunCaptureExport,
  onToggleConnect,
}: {
  inProject: boolean;
  project: ProjectSummary | null;
  projects: ProjectSummary[];
  projectList: ProjectSummary[];
  projectStates: Record<string, 'working' | 'waiting'>;
  projectVisible: boolean;
  projectSwitcher: ReactNode;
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
  connectionNote: string;
  connectSummary: ReturnType<typeof useConnectSummary>;
  context: boolean;
  feedbackContext: boolean;
  sessionTitle: (c: { conversationId: string; agentTitle?: string | null; title: string }) => string;
  pick: (run: () => void) => () => void;
  closeTools: (run: () => void) => () => void;
  onGoHome: () => void;
  onOpenCommands: () => void;
  onHomeCreate: () => void;
  onSwitchProject: (next: ProjectSummary) => void;
  onRemoveProject: (target: ProjectSummary) => void;
  onShowOverview: () => void;
  onChoosePlugin: (id: string) => void;
  onShowRemoteFiles: (placeId: string) => void;
  onShowAgentPage: (tab: AgentTab) => void;
  onTalk: () => void;
  onNewWorkspace: () => void;
  onCloseWorkspace: (id: string) => void;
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
  onOpenProcesses: () => void;
  onRunCaptureExport: (kind: CaptureExportKind) => void;
  onToggleConnect: () => void;
}) {
  return (
    <>
      <div className="side-head">
        <button className="brand" onClick={pick(onGoHome)} aria-label="Rho · All projects" aria-current={!inProject ? 'page' : undefined}>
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
          aria-label="Commands · Type a command"
          aria-keyshortcuts="Meta+K Control+K"
          title={'Commands · ' + shortcut}
          onClick={onOpenCommands}
        >
          <Icon name="search" size={17} /><kbd>{shortcut}</kbd>
        </button>
      </div>
      {projectSwitcher}
      <div className="side-scroll">
        {!inProject && (
          <ProjectList
            projects={projectList}
            total={projects.length}
            current={project?.id ?? null}
            home={!inProject}
            states={projectStates}
            onHome={pick(onGoHome)}
            onAdd={screen === 'home' ? onHomeCreate : pick(onGoHome)}
            onProject={next => pick(() => onSwitchProject(next))()}
            onRemove={link ? undefined : onRemoveProject}
          />
        )}
        {project && inProject && (screen === 'plugins' ? (
          <div className="plugin-nav-sections">
            <button className="nav-row" onClick={pick(onShowOverview)}><Icon name="back" size={14} /><span>Back to project</span></button>
            <Suspense fallback={null}>
              <PluginNavigation catalog={snapshot?.catalog} pluginId={pluginId} thirdParty={installedExtensions} onSelect={id => pick(() => onChoosePlugin(id))()} />
            </Suspense>
          </div>
        ) : (
          <ProjectNavigation
            project={project}
            snapshot={snapshot}
            current={here}
            sources={sources}
            filesCount={filesReadAt ? files.filter(f => !f.path.toLowerCase().startsWith('exports/captures/')).length : null}
            filesFilter={filesFilter}
            partial={filesTruncated}
            adding={addingSource}
            servers={remote.places}
            onServer={placeId => pick(() => onShowRemoteFiles(placeId))()}
            places={narrow ? placeTabs.map(p => ({ ...p, run: pick(p.run) })) : undefined}
            sessions={conversations.map(c => {
              const live = agentSessions.all.find(a => a.conversationId === c.conversationId && a.running);
              const running = c.state === 'running' || !!live;
              return { id: processComposition(c.conversationId), title: sessionTitle(c), agent: c.agent, originAgent: c.originAgent, running, waiting: !!live?.waiting, when: c.lastAt };
            })}
            talking={agentOpen && !narrow && panelConversation ? processComposition(panelConversation) : null}
            agentState={agentNow?.waiting ? ', needs your choice' : agentNow?.running ? ', working' : ''}
            onAgents={pick(() => onShowAgentPage('conversations'))}
            onNewTask={pick(onTalk)}
            onNewLayout={arrangeable ? pick(onNewWorkspace) : undefined}
            onCloseLayout={arrangeable ? onCloseWorkspace : undefined}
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
          />
        ))}
      </div>
      <div className="navigation-footer">
        <div className="nav-tools">
          <button
            ref={toolsBtnRef}
            type="button"
            className={'nav-row nav-tools-trigger' + (toolsActive ? ' active' : '')}
            aria-haspopup="menu"
            aria-expanded={toolsMenuOpen}
            aria-label="Settings and tools"
            onClick={() => setToolsMenuOpen(v => !v)}
          >
            <Icon name="tool" size={16} />
            <span className="nav-row-name">Settings &amp; tools</span>
            {processAttn > 0 && (
              <span className={'process-nav-badge ' + ((processSummary?.orphaned ?? 0) > 0 ? 'alert' : 'warn')} title={`${processAttn} process issue(s) need attention`}>
                <RollingNumber value={processAttn} />
              </span>
            )}
            <span className="nav-tools-caret" aria-hidden="true"><Icon name="chevron" size={12} /></span>
          </button>
          <AnchoredPopover
            open={toolsMenuOpen}
            anchor={toolsBtnRef.current}
            placement="top-start"
            matchWidth
            role="menu"
            label="Settings and tools"
            className="nav-tools-pop"
            onClose={refocus => { setToolsMenuOpen(false); if (refocus) toolsBtnRef.current?.focus({ preventScroll: true }); }}
          >
            {inProject && <button role="menuitem" className="nav-tools-item" aria-current={screen === 'project' && overview && section === 'settings' ? 'page' : undefined} onClick={closeTools(() => onShowSection('settings'))}><Icon name="context" size={15} /><span>Project settings</span></button>}
            {inProject && <button role="menuitem" className="nav-tools-item" aria-current={screen === 'project' && overview && section === 'agent' && agentTab === 'agents' ? 'page' : undefined} onClick={closeTools(() => onShowAgentPage('agents'))}><Icon name="spark" size={15} /><span>Manage Agents</span></button>}
            {(inProject || projects.length > 0) && (
              <>
                <button role="menuitem" className="nav-tools-item" aria-current={screen === 'plugins' ? 'page' : undefined} onClick={closeTools(() => { if (!project && projects[0]) onChooseProject(projects[0]); onPlugins(); })}><Icon name="plugins" size={15} /><span>Plugins</span></button>
                <button role="menuitem" className="nav-tools-item" aria-current={screen === 'project' && section === 'rho-skills' ? 'page' : undefined} onClick={closeTools(() => { if (!project && projects[0]) onChooseProject(projects[0]); onShowSection('rho-skills'); })}><Icon name="book" size={15} /><span>Built-in Rho Skills</span></button>
              </>
            )}
            {!link && (
              <button role="menuitem" className="nav-tools-item" aria-current={screen === 'processes' ? 'page' : undefined} onClick={closeTools(onOpenProcesses)}>
                <Icon name="server" size={15} /><span>Local processes</span>
                {processAttn > 0 && <span className={'process-nav-badge ' + ((processSummary?.orphaned ?? 0) > 0 ? 'alert' : 'warn')}><RollingNumber value={processAttn} /></span>}
              </button>
            )}
            {(inProject || projects.length > 0 || !link) && <div className="nav-tools-sep" role="separator" />}
            <div className="nav-tools-label">Appearance</div>
            <Suspense fallback={null}><ThemeSwitcher /></Suspense>
            {projectVisible && snapshot && canExportCapture && (
              <>
                <div className="nav-tools-sep" role="separator" />
                <div className="nav-tools-label">Export capture</div>
                <button role="menuitem" className="nav-tools-item" title="Full window screenshot including sidebar and open panels" disabled={!!captureExport?.busy} onClick={() => void onRunCaptureExport('shot')}><Icon name="image" size={15} /><span>Snapshot (PNG)</span></button>
                <button role="menuitem" className="nav-tools-item" title="Workspace canvas only, without navigation chrome or side panels" disabled={!!captureExport?.busy} onClick={() => void onRunCaptureExport('stage')}><Icon name="layout" size={15} /><span>Clean stage (PNG)</span></button>
                {studioOpen && shownProcess && (
                  <>
                    <button role="menuitem" className="nav-tools-item" disabled={!!captureExport?.busy} onClick={() => void onRunCaptureExport('replay-gif')}><Icon name="run" size={15} /><span>Replay GIF</span></button>
                    <button role="menuitem" className="nav-tools-item" disabled={!!captureExport?.busy} onClick={() => void onRunCaptureExport('replay-mp4')}><Icon name="monitor" size={15} /><span>Replay MP4</span></button>
                  </>
                )}
              </>
            )}
          </AnchoredPopover>
        </div>
        <div className="nav-status">
          <ConnectTrigger buttonRef={contextTrigger} phase={phase} connectionNote={connectionNote} summary={connectSummary} open={context && !feedbackContext} onToggle={pick(onToggleConnect)} />
        </div>
      </div>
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
  link,
  notesTrigger,
  notesOpen,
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
  link: BrowserConnection | null;
  notesTrigger: RefObject<HTMLButtonElement | null>;
  notesOpen: boolean;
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
  onToggleAgent: () => void;
}) {
  return (
    <header className="topbar">
      <button
        ref={navigationTrigger}
        className="icon-button"
        aria-label={navigation ? 'Hide navigation' : 'Open navigation'}
        aria-expanded={navigation}
        onClick={onToggleNavigation}
      >
        <Icon name="sidebar" size={18} />
      </button>
      {!navigation && !narrow && projectSwitcher}
      {!navigation && !narrow && (
        <button
          className="icon-button command-trigger"
          aria-label="Commands · Type a command"
          aria-keyshortcuts="Meta+K Control+K"
          title={'Search & commands · ' + shortcut}
          onClick={onOpenCommands}
        >
          <Icon name="search" size={17} />
        </button>
      )}
      {inProject && !narrow ? (
        <nav className="place-tabs" aria-label="Project places">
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
        <nav className="location" aria-label="Location"><span className="location-name" aria-current="page">{placeName}</span></nav>
      )}
      {!edits && <span className="read-only"><Icon name="lock" size={12} />Read-only</span>}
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
                <strong>Needs your choice</strong>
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
              <strong><RollingNumber value={operating.length} /> active</strong>
            </button>
          );
        })()}
        {/* With the sidebar away, the connection and connected Agent marks are shown here. */}
        {!navigation && <ConnectTrigger compact buttonRef={contextTrigger} phase={phase} connectionNote={connectionNote} summary={connectSummary} open={context && !feedbackContext} onToggle={onToggleConnect} />}
        {projectVisible && studioOpen && snapshot && arrangeable && (
          <div className="topbar-open">
            <button
              ref={topbarOpenBtnRef}
              type="button"
              className="side-toggle topbar-open-trigger"
              aria-haspopup="menu"
              aria-expanded={topbarMenuOpen}
              aria-label="Open view"
              title="Open Notebook, Terminal, Plots, Variables or a file in Studio"
              onClick={() => setTopbarMenuOpen(v => !v)}
            >
              <Icon name="plus" size={15} /><span>Views</span>
            </button>
            <AnchoredPopover
              open={topbarMenuOpen}
              anchor={topbarOpenBtnRef.current}
              placement="bottom-end"
              role="menu"
              label="Open a view in Studio"
              className="topbar-open-pop"
              onClose={refocus => { setTopbarMenuOpen(false); if (refocus) topbarOpenBtnRef.current?.focus({ preventScroll: true }); }}
              onClick={e => { if ((e.target as HTMLElement).closest('button')) setTopbarMenuOpen(false); }}
            >
              <div className="topbar-open-head">
                <span>Open in Studio</span>
                <button className="text-button" onClick={() => { setTopbarMenuOpen(false); onNewWorkspace(); }}>
                  <Icon name="plus" size={13} />New workspace
                </button>
              </div>
              {studioAddMenu}
            </AnchoredPopover>
          </div>
        )}
        {/* The two things the panel beside the work can hold, above where it opens: the project's notes and the Agent. */}
        {projectVisible && !link && (
          <button
            ref={notesTrigger}
            className="side-toggle"
            aria-expanded={notesOpen}
            aria-label="Project notes"
            title={notesOpen ? 'Hide the project notes' : 'Show the project notes'}
            onClick={onToggleNotes}
          >
            <Icon name="document" size={16} /><span>Notes</span>
          </button>
        )}
        {projectVisible && (
          <button
            ref={agentTrigger}
            className="agent-toggle"
            aria-expanded={agentOpen}
            aria-label="Agent panel"
            title={agentOpen ? 'Hide the Agent panel' : 'Talk to the Agent beside this page'}
            onClick={onToggleAgent}
          >
            <Icon name="chat" size={16} /><span>Agent</span>
          </button>
        )}
      </div>
    </header>
  );
}
