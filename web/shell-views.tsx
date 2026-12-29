import { lazy, Suspense, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { uiText } from './i18n/messages.js';
import { getLanguage, useLanguage } from './i18n/index.js';
import { AnchoredPopover } from './ui/index.js';
import type { BrowserProcessReport, ProjectSummary, WorkspaceSnapshot } from '../src/browser.js';
import type { Prepared, savedForm, useLiveValues } from '@rho-workspace/plugin-kernel/ui-light';
import { saveForm } from '@rho-workspace/plugin-kernel/ui-light';
import type { WorkspaceTemplateInput } from '../src/layout-template-model.js';
import type { useExternalConversations } from './external-conversations.js';
import type { buildStudioAgents, ViewAgentPresence } from '../src/studio-agents.js';
import type { UiLocation } from '../src/ui-context.js';
import { reviewPath } from '../src/recorded-files.js';
import { address, readFailureText } from './shell-address.js';
import { processComposition, processConversation } from './canvas.js';
import { projectName as name, Home } from './home.js';
import { Icon } from './icons.js';
import { Loading, StudioEmpty } from './shell-layout.js';
import { CompanionWindowBar } from './shell-studio-bars.js';
import type { SourceRow } from './project.js';
import { sourceLabels } from './project-files.js';
import type { CommandGroup } from './commands.js';
import { canExplore, notebookNames } from './explore.js';
import type { SourceItem, useProjectFiles } from './sources.js';
import type { useServerSources } from './studio-tools-context.js';
import type { useAgentSessionsNow } from './agent-now.js';
import type { useProjectNotes } from './use-project-notes.js';
import type { ShellServices } from '../src/ui-contract.js';
import type { RoutedAction } from './window-coordinator.js';
import type { LayoutGalleryTab } from './layout-gallery.js';
import type { useProjectPanels, useShellConnection, useStudioPlayback } from './shell-state.js';
import type { useShellWindows } from './shell-windows.js';
import type { useLocalApps } from './shell-local-apps.js';
import type { useWorkspaceActions } from './shell-workspace-actions.js';
import type { ShellScreen, useShellRoutes } from './shell-routes.js';

const Workspace = lazy(() => import('./shell/workspace.js').then(m => ({ default: m.Workspace })));
const ProjectOverview = lazy(() => import('./overview.js').then(m => ({ default: m.ProjectOverview })));
const FilePreview = lazy(() => import('./preview.js').then(m => ({ default: m.FilePreview })));
const WorkGraph = lazy(() => import('./graph.js').then(m => ({ default: m.WorkGraph })));
const ConsolePage = lazy(() => import('./console.js').then(m => ({ default: m.ConsolePage })));
const NotebookPage = lazy(() => import('@rho-workspace/plugin-kernel/ui').then(({ NotebookPage: Page, PlacePopoverProvider }) => ({
  default: (props: Parameters<typeof Page>[0]) => <PlacePopoverProvider value={AnchoredPopover}><Page {...props} /></PlacePopoverProvider>,
})));
const FormSwitch = lazy(() => import('@rho-workspace/plugin-kernel/ui').then(m => ({ default: m.FormSwitch })));
const AgentConversation = lazy(() => import('./conversation.js').then(m => ({ default: m.AgentConversation })));
const PluginCatalog = lazy(() => import('./plugins.js').then(m => ({ default: m.PluginCatalog })));
const AgentRequest = lazy(() => import('./agents.js').then(m => ({ default: m.AgentRequest })));
const ProjectSkillsPage = lazy(() => import('./project-skills.js').then(m => ({ default: m.SkillsPage })));
const RhoSkillsPage = lazy(() => import('./skills.js').then(m => ({ default: m.RhoSkillsPage })));
const McpPage = lazy(() => import('./mcp-manage.js').then(m => ({ default: m.McpPage })));
const ProcessStudio = lazy(() => import('./studio-process.js').then(m => ({ default: m.ProcessStudio })));
const ProcessesPage = lazy(() => import('./processes.js').then(m => ({ default: m.ProcessesPage })));
const StudioAgentsBar = lazy(() => import('./studio-agents-bar.js').then(m => ({ default: m.StudioAgentsBar })));
const StudioStarterEmpty = lazy(() => import('./layout-starter.js').then(m => ({ default: m.StudioStarterEmpty })));
const AppView = lazy(() => import('./app-view.js').then(m => ({ default: m.AppView })));

export function AgentPanelBody(props: {
  conn: ReturnType<typeof useShellConnection>;
  panels: ReturnType<typeof useProjectPanels>;
  playback: ReturnType<typeof useStudioPlayback>;
  routes: ReturnType<typeof useShellRoutes>;
  snapshot: WorkspaceSnapshot | null;
  uiContext: UiLocation;
  notesTitles: ReadonlyMap<string, string>;
  files: ReturnType<typeof useProjectFiles>['files'];
  values: ReturnType<typeof useLiveValues>;
  remote: ReturnType<typeof useServerSources>;
  onOpenServers?: () => void;
  narrow: boolean;
  showAgentActivity: () => void;
  activeAgentsCount: number;
  canReview: boolean;
  openReview: (id?: string, anchor?: unknown) => void;
  closeAgent: () => void;
  tasksListed: boolean;
  externalSessions: ReturnType<typeof useExternalConversations>['sessions'];
  chatSkillInsert: { name: string; seq: number } | null;
  clearChatSkillInsert: () => void;
}) {
  const { t } = useLanguage();
  const { conn, panels, playback, routes, snapshot, uiContext, notesTitles, files, values, remote, onOpenServers, narrow, showAgentActivity, activeAgentsCount, canReview, openReview, closeAgent, tasksListed, externalSessions, chatSkillInsert, clearChatSkillInsert } = props;
  const { link, connection, client } = conn;
  const { agentQuestion, setAgentQuestion, panelDraft, setPanelDraft, figureAsk, setFigureAsk, selectedConversation, setSelectedConversation, setAgentOpen, setPanelConversation, setAgentSlot } = panels;
  const { shownProcess, shownId, studioOpen, isNewAgentWorkspace, composition, replay, setReplay } = playback;
  return <>
    {(link || !snapshot) && <div className="drawer-heading"><h2>Agent</h2><button className="icon-button" aria-label={uiText("Close Agent")} onClick={closeAgent}><Icon name="close" size={18} /></button></div>}
    {snapshot && (link ? <Suspense fallback={<Loading text={t.openingAgent} />}><AgentRequest key={snapshot.project.id} snapshot={snapshot} principalId={connection.principalId ?? 'local'} /></Suspense>
      : <Suspense fallback={<Loading text={t.openingAgent} />}><AgentConversation key={snapshot.project.id} snapshot={snapshot} client={client} uiContext={uiContext}
        question={agentQuestion?.projectId === snapshot.project.id ? agentQuestion : null} onInsertedQuestion={() => setAgentQuestion(null)}
        panelDraft={shownProcess && replay.at === null && panelDraft?.projectId === snapshot.project.id && panelDraft.conversationId === shownProcess ? panelDraft : null}
        removePanel={sent => setPanelDraft(current => current === sent ? null : current)}
        notesTitles={notesTitles} attachment={figureAsk} onDetach={() => setFigureAsk(null)} selectedId={selectedConversation} onSelected={() => setSelectedConversation(null)} onOpen={id => address(snapshot.project.id, id)} onSent={() => { if (!studioOpen) routes.follow(undefined, false); }} onStarted={id => {
          if (shownProcess || isNewAgentWorkspace || (studioOpen && !composition?.views.length)) {
            address(snapshot.project.id, id, {});
            routes.follow(id, true);
          }
        }}
        replayOf={processConversation(shownId)} replayAt={studioOpen ? replay.at : null} onNow={() => setReplay(r => ({ ...r, at: null, playing: false }))}
        files={files} values={values} remotePlaces={remote.places}
        kernelPlaces={{ enabled: remote.enabled, places: remote.places, use: remote.use, canManage: remote.canManage, canCheck: remote.canCheck, localBrowser: remote.localBrowser, refresh: remote.refresh }}
        onOpenServers={onOpenServers}
        onManageAgents={() => { routes.showAgentPage('agents'); if (narrow) setAgentOpen(false); }}
        onOpenActivity={() => { showAgentActivity(); if (narrow) setAgentOpen(false); }}
        activeAgentsCount={activeAgentsCount}
        onReviewPath={canReview ? async targetPath => {
          routes.showPath(targetPath);
          const existing = [...snapshot.resources].reverse().find(r => reviewPath(r) === targetPath);
          if (existing) { openReview(undefined, { kind: 'resource', resource: { id: existing.id, version: existing.version }, path: targetPath }); return; }
          if (snapshot.catalog.operations.some(op => op.method === 'resource.capture' && op.authorized && op.state === 'available')) {
            try {
              const captured = await client.call('resource.capture', { projectId: snapshot.project.id, path: targetPath });
              openReview(undefined, { kind: 'resource', resource: { id: captured.id, version: captured.version }, path: targetPath });
              return;
            } catch { /* fall through to open drawer */ }
          }
          openReview(undefined, undefined);
        } : undefined}
        onClose={closeAgent} onAll={() => { routes.showAgentPage('conversations'); if (narrow) setAgentOpen(false); }} onShown={setPanelConversation} tasksBeside={tasksListed} sessions={externalSessions} onPath={routes.showPath} insertSkill={chatSkillInsert} onInsertedSkill={clearChatSkillInsert} /></Suspense>)}
    <div ref={setAgentSlot} className="agent-slot" />
  </>;
}

export interface ShellMainStageProps {
  conn: ReturnType<typeof useShellConnection>;
  panels: ReturnType<typeof useProjectPanels>;
  playback: ReturnType<typeof useStudioPlayback>;
  windows: ReturnType<typeof useShellWindows>;
  routes: ReturnType<typeof useShellRoutes>;
  apps: ReturnType<typeof useLocalApps>;
  actions: ReturnType<typeof useWorkspaceActions>;
  screen: ShellScreen;
  setScreen: Dispatch<SetStateAction<ShellScreen>>;
  project: ProjectSummary | null;
  projects: ProjectSummary[];
  setProject: Dispatch<SetStateAction<ProjectSummary | null>>;
  setProjects: Dispatch<SetStateAction<ProjectSummary[]>>;
  snapshot: WorkspaceSnapshot | null;
  folder: { root?: string; label: string };
  pinnedIds: string[];
  togglePin: (id: string) => void;
  setProcessSummary: Dispatch<SetStateAction<BrowserProcessReport['summary'] | null>>;
  arrangeable: boolean;
  sessions: boolean;
  studioAgents: ReturnType<typeof buildStudioAgents>;
  agentSessions: ReturnType<typeof useAgentSessionsNow>;
  agentNow: ReturnType<typeof useAgentSessionsNow>['primary'];
  followingHere: boolean;
  presences: readonly ViewAgentPresence[];
  prepared: Prepared | null;
  setPrepared: Dispatch<SetStateAction<Prepared | null>>;
  setLayoutCommands: Dispatch<SetStateAction<CommandGroup | null>>;
  setLayoutGallery: Dispatch<SetStateAction<{ open: boolean; tab: LayoutGalleryTab }>>;
  addMenu: (into?: string, pageId?: string) => ReactNode;
  pageAdd: ReactNode;
  applyWorkspaceTemplate: (template: WorkspaceTemplateInput, createNew?: boolean) => Promise<void>;
  fileOnScreen: SourceItem | undefined;
  sources: Record<SourceRow, SourceItem[]> | null;
  files: ReturnType<typeof useProjectFiles>;
  values: ReturnType<typeof useLiveValues>;
  notes: ReturnType<typeof useProjectNotes>;
  notebookForm: ReturnType<typeof savedForm>;
  setNotebookForm: Dispatch<SetStateAction<ReturnType<typeof savedForm>>>;
  shell: ShellServices;
  hasPlugin: (id: string) => boolean;
  remoteRefresh: () => void;
  removeProject: (target: ProjectSummary) => void;
  openConversation: (id: string) => void;
  showAgentActivity: () => void;
  toggleConnect: () => void;
  useSkillInChat: (skillName: string) => void;
  openReview: (id?: string, anchor?: unknown) => void;
  handleRoutedAction: (action: RoutedAction) => void;
}

export function ShellMainStage(p: ShellMainStageProps) {
  const { t } = useLanguage();
  const { conn, panels, playback, windows, routes, apps, actions } = p;
  if (p.screen === 'processes' && !conn.link) {
    return <Suspense fallback={<Loading text={t.readingProcesses} />}><ProcessesPage client={conn.client} onReport={r => p.setProcessSummary(r.summary)} back={p.project ? { label: t.backTo(name(p.project)), run: () => { p.setScreen('project'); routes.setMainFocus(true); } } : { label: t.backProjects, run: routes.goHome }} /></Suspense>;
  }
  if (p.screen === 'home' || !p.project) {
    return (
      <Home
        client={conn.client} projects={p.projects} folder={p.folder}
        focusRequest={routes.homeFocus} onFocused={() => routes.setHomeFocus(false)}
        pinnedIds={p.pinnedIds} onTogglePin={target => p.togglePin(target.id)}
        onCreateProject={from => routes.openCreateProject(from)}
        onNewConversation={conn.link ? undefined : routes.openProjectNewConversation}
        onProjectSettings={routes.openProjectSettings}
        onRevealProject={conn.link ? undefined : target => void routes.revealProject(target)}
        onCopyError={message => conn.setNotice(message, 'global')}
        onChoose={routes.chooseProject} onOpened={routes.opened}
        onRemove={conn.link ? undefined : p.removeProject}
        onAccessEnded={() => conn.useLocalAccess(getLanguage().t.accessEnded)}
      />
    );
  }
  if (!p.snapshot) {
    return (conn.projectLoadError || conn.phase === 'offline' || p.project.missingRoot ? <div className="studio-empty project-error-state" role="alert">
      <span className="empty-symbol"><Icon name="offline" size={24} stroke={1.6} /></span>
      <h2>{t.openFailed(name(p.project))}</h2>
      <p>{p.project.missingRoot ? t.notFound(p.project.root) : readFailureText(conn.projectLoadError ?? conn.error) || t.unavailable(p.project.root)}</p>
      <div className="empty-actions">
        <button className="primary" onClick={conn.reread}><Icon name="refresh" size={15} /><span>{t.tryAgain}</span></button>
        {!conn.link && <button className="danger" onClick={() => p.removeProject(p.project!)}>{t.removeFromRho}</button>}
        <button onClick={routes.goHome}>{t.backProjects}</button>
      </div>
    </div> : <Loading text={t.openingProject} />);
  }
  if (p.screen === 'plugins') {
    return <Suspense fallback={<Loading text={t.openingPlugins} />}><PluginCatalog client={conn.client} projectId={p.project.id} canManage={!conn.link} catalog={p.snapshot.catalog} project={name(p.project)} pluginId={routes.pluginId} onSelect={routes.choosePlugin} live={{ client: conn.client, snapshot: p.snapshot, files: p.files.files, values: p.values.sessions, principalId: conn.connection.principalId, onAbout: routes.about, onOpenInStudio: p.arrangeable ? (pluginId, entryId) => void actions.openPluginInStudio(pluginId, entryId) : undefined }} back={routes.pluginReturn ? { label: t.backProject, run: () => { routes.setPluginReturn(false); routes.setPluginId(''); p.setScreen('project'); routes.setMainFocus(true); } } : undefined} /></Suspense>;
  }
  if (playback.studioOpen) {
    const starter = <Suspense fallback={null}><StudioStarterEmpty client={conn.client} onApplyTemplate={tpl => p.applyWorkspaceTemplate(tpl, false)} onOpenGallery={(tab = 'library') => p.setLayoutGallery({ open: true, tab })} add={p.pageAdd} /></Suspense>;
    return (
      <div className="studio-main">
        {windows.companionChrome && (
          <CompanionWindowBar
            project={p.project} composition={playback.composition} compositionId={playback.compositionId}
            studioAgents={p.studioAgents} snapshot={p.snapshot} arrangeable={p.arrangeable}
            companionOpenBtnRef={windows.companionOpenBtnRef} companionMenuOpen={windows.companionMenuOpen}
            setCompanionMenuOpen={windows.setCompanionMenuOpen}
            addMenu={p.addMenu(undefined, routes.sharedWorkspace())} onExitCompanion={windows.exitCompanionWindow}
          />
        )}
        {!windows.stageChrome && <Suspense fallback={null}><StudioAgentsBar
          projectId={p.snapshot.project.id} summary={p.studioAgents} shownProcess={playback.shownProcess} arrangeable={p.arrangeable}
          activityPaneOpen={Boolean(playback.composition?.views.some(v => v.component === 'rho.agent-activity'))}
          runningSessions={p.agentSessions.runningCount} detailedSessions={p.agentSessions.all.filter(s => s.running).length}
          pendingSessions={p.agentSessions.pendingCount}
          onOpenConversationStudio={cid => routes.showProcess(processComposition(cid))} onShowTranscript={cid => p.openConversation(cid)}
          onOpenWorkspace={routes.layout}
          onOpenFile={routes.showPath} onOpenNotebook={() => routes.showNotebook()} onOpenConsole={() => routes.showConsole()}
          onOpenGraph={routes.showGraph} onOpenSkills={() => routes.go('skills')}
          onOpenConnect={p.arrangeable ? p.showAgentActivity : p.toggleConnect}
        /></Suspense>}
        {playback.isNewAgentWorkspace ? (
          <div className="studio-empty studio-draft-empty">
            <span className="empty-symbol"><Icon name="spark" size={26} stroke={1.5} /></span>
            <h2>{uiText("New Agent workspace")}</h2>
            <p>{uiText("Ask the Agent in the panel to explore data, run code, or inspect files. Scripts, tables, plots, and commands from this conversation will appear here live.")}</p>
            {!panels.agentOpen && (
              <div className="empty-actions">
                <button className="primary" onClick={() => routes.talk('new')}><Icon name="chat" size={15} /><span>{uiText("Open Agent panel")}</span></button>
              </div>
            )}
          </div>
        ) : playback.shownProcess ? <Suspense fallback={<Loading text={uiText("Opening the conversation's Studio…")} />}><ProcessStudio key={p.snapshot.project.id + playback.shownProcess} client={conn.client} snapshot={p.snapshot} files={p.files} conversationId={playback.shownProcess} initialView={typeof playback.openView === 'string' ? playback.openView : undefined} notesText={p.notes.text}
            onWorkspaceView={(workspace, view) => {
              routes.layout(workspace, view);
              address(p.snapshot!.project.id, playback.shownProcess, { workspace, view, panel: panels.side === 'agent' || panels.side === 'notes' ? panels.side : 'none' });
            }}
            onCell={cell => routes.showNotebook(cell.notebook ?? null, cell.language, cell.cellId)} onPlot={actions.openPlot}
            showTimeline={playback.replayTimeline || playback.replay.at !== null || playback.replay.playing} onToggleReplay={playback.toggleReplay}
            at={playback.replay.at} playing={playback.replay.playing} speed={playback.replay.speed} onAt={playback.seekStudio}
            onPlaying={playing => playback.setReplay(r => ({ ...r, playing }))} onSpeed={speed => playback.setReplay(r => ({ ...r, speed }))}
            agentNow={p.agentSessions.all.find(a => a.conversationId === playback.shownProcess) ?? p.agentNow} studioAgents={p.studioAgents.items} following={p.followingHere}
            workspace={{ onAbout: routes.about, contextTarget: panels.context ? panels.contextSlot : null, principalId: conn.connection.principalId, feedbackContextActive: panels.feedbackContext, onShowContext: () => { panels.setFeedbackContext(true); panels.setContext(true); panels.setAgentOpen(false); }, onCommands: p.setLayoutCommands, agentTarget: panels.agentOpen ? panels.agentSlot : null, onShowAgent: () => panels.setAgentOpen(true), onPersonMoved: playback.stopFollowing, onConversation: p.openConversation, onExplore: actions.exploreFile, onObject: actions.openObject, prepared: p.prepared, onPrepare: p.setPrepared }} /></Suspense>
        : playback.composition ? <Suspense fallback={<Loading text={uiText("Opening workspace…")} />}><Workspace key={p.snapshot.project.id + playback.composition.compositionId} composition={playback.composition} snapshot={p.snapshot} client={conn.client} onAbout={routes.about} contextTarget={panels.context ? panels.contextSlot : null} principalId={conn.connection.principalId} feedbackContextActive={panels.feedbackContext} onShowContext={() => { panels.setFeedbackContext(true); panels.setContext(true); panels.setAgentOpen(false); }} openView={playback.openView} onCommands={p.setLayoutCommands} agentTarget={panels.agentOpen ? panels.agentSlot : null} onShowAgent={() => panels.setAgentOpen(true)}
            presences={p.presences} onPersonMoved={() => playback.setFollowing(false)} following={p.followingHere && playback.openFollowed}
            onConversation={p.openConversation} prepared={p.prepared} onPrepare={p.setPrepared} addView={p.arrangeable ? p.addMenu : undefined}
            windowMode={windows.companionChrome ? 'companion' : 'primary'} windowId={windows.companionChrome ? windows.companionWindowId : null}
            initialWindowViews={windows.companionChrome ? windows.companionViews : null} onDockAllComplete={windows.companionChrome ? windows.exitCompanionWindow : undefined}
            onWindowCoordinator={coord => { windows.windowCoordinatorRef.current = coord; }} onRoutedAction={!windows.companionChrome ? p.handleRoutedAction : undefined}
            onWindowLayoutChanged={windows.setWindowLayoutKey} empty={p.arrangeable ? starter : undefined} /></Suspense>
          : p.arrangeable && !p.agentNow?.running && p.studioAgents.operatingItems.length === 0 ? starter
            : <StudioEmpty root={p.project.root} agent={p.agentNow} operatingCount={p.studioAgents.operatingItems.length} operatingNames={p.studioAgents.operatingItems.map(a => a.name)} following={p.followingHere} onAgent={() => { panels.setAgentOpen(true); panels.setContext(false); }} onFiles={routes.showFiles} add={p.arrangeable ? p.pageAdd : null} />}
      </div>
    );
  }
  if (playback.section === 'file' && routes.shownFile) {
    return p.fileOnScreen ? <Suspense fallback={<Loading text={uiText("Opening file…")} />}><FilePreview client={conn.client} snapshot={p.snapshot} item={p.fileOnScreen} items={p.sources![routes.shownFile.row]} kind={t[routes.shownFile.row]} principalId={conn.connection.principalId} workspace={routes.sharedWorkspace} onExplore={canExplore(p.snapshot) ? actions.exploreFile : undefined} onHistory={routes.showFileHistory}
      onMove={item => routes.showFile(routes.shownFile!.row, item)} onStudio={routes.layout} onList={() => routes.showSources(routes.shownFile!.row)} onAbout={routes.about} /></Suspense>
      : !p.sources ? <Loading text={uiText("Reading the project folders…")} />
      : <div className="studio-empty"><span className="empty-symbol"><Icon name="file" size={26} stroke={1.5} /></span><h2>{uiText("This file is no longer in the project")}</h2><p>{routes.shownFile.key.replace(/^\w+:/, '')} {uiText("was not found when the folders were last read. It may have been moved or removed.")}</p><div className="empty-actions"><button onClick={() => routes.showSources(routes.shownFile!.row)}>{uiText("All")} {sourceLabels[routes.shownFile.row].toLowerCase()}</button></div></div>;
  }
  if (playback.section === 'console') {
    return <section className="project-page console-section" aria-labelledby="console-title"><header className="page-heading"><div><h1 id="console-title">{uiText("Console")}</h1></div></header>
      <Suspense fallback={<Loading text={uiText("Opening the Console…")} />}><ConsolePage client={conn.client} snapshot={p.snapshot} files={p.files} focusTurn={playback.consoleTurn} onPath={routes.showPath} onConversation={id => { panels.setSelectedConversation(id); panels.setAgentOpen(true); panels.setContext(false); }} /></Suspense></section>;
  }
  if (playback.section === 'notebook') {
    return <section className="project-page notebook-section" aria-labelledby="notebook-title"><header className="page-heading"><div><h1 id="notebook-title">{uiText("Notebook")}</h1><p>{uiText("Live R and Python sessions you share with the Agent")}</p></div><Suspense fallback={null}><FormSwitch form={p.notebookForm} onForm={form => { p.setNotebookForm(form); saveForm(form); }} /></Suspense></header>
      <Suspense fallback={<Loading text={uiText("Opening the Notebook…")} />}><NotebookPage client={conn.client} snapshot={p.snapshot} onConversation={p.openConversation} onObject={actions.openObject} form={p.notebookForm} shell={p.shell}
        notebooks={notebookNames(p.snapshot.compositions)} sessionLinks={p.arrangeable && p.sessions ? { openSession: routes.showNotebook, sessions: () => actions.sessionViewOnPage(routes.sharedWorkspace(), 'sessions') } : undefined} /></Suspense></section>;
  }
  if (playback.section === 'skills') {
    return <Suspense fallback={<Loading text={uiText("Opening skills…")} />}><ProjectSkillsPage client={conn.client} snapshot={p.snapshot} onPath={routes.showPath} onConversation={p.openConversation} onNotebook={routes.showNotebook} onRhoSkills={() => routes.showSection('rho-skills')} onAskAgent={() => routes.talk()} onUseSkill={p.useSkillInChat} /></Suspense>;
  }
  if (playback.section === 'rho-skills') {
    return <Suspense fallback={<Loading text={uiText("Opening Rho Skills…")} />}><RhoSkillsPage client={conn.client} snapshot={p.snapshot} onProjectSkills={p.hasPlugin('skills') ? () => routes.showSection('skills') : undefined} onPlugins={routes.plugins} /></Suspense>;
  }
  if (playback.section === 'mcp') {
    return <Suspense fallback={<Loading text={uiText("Opening MCP servers…")} />}><McpPage client={conn.client} snapshot={p.snapshot} linked={!!conn.link} onOpenAgents={() => routes.showAgentPage('agents')} /></Suspense>;
  }
  if (playback.section === 'graph') {
    return <Suspense fallback={<Loading text={uiText("Opening the graph…")} />}><WorkGraph key={p.snapshot.project.id} onReview={id => p.openReview(id)} initialResource={routes.graphResource} initialPath={routes.graphPath?.path ?? null} initialPathSeq={routes.graphPath?.seq ?? 0} client={conn.client} snapshot={p.snapshot} files={p.files} agentNow={p.agentSessions.all.find(a => a.conversationId === panels.selectedConversation) ?? p.agentNow} following={playback.following} principalId={conn.connection.principalId} notesText={p.notes.text}
      onFollow={() => routes.follow()} onStopFollowing={() => playback.setFollowing(false)} onStudio={routes.layout} workspace={routes.sharedWorkspace} onAbout={routes.about} onAgent={id => { if (id) panels.setSelectedConversation(id); panels.setAgentOpen(true); panels.setContext(false); }} /></Suspense>;
  }
  if (playback.section === 'app' && apps.activeApp) {
    return <Suspense fallback={<Loading text={uiText("Opening app…")} />}><AppView
      app={apps.activeApp} opening={apps.openingAppId === apps.activeApp.id} stopping={apps.stoppingAppId === apps.activeApp.id}
      onOpen={restart => void apps.openLocalApp(apps.activeApp!.id, Boolean(restart))} onStop={() => void apps.stopLocalApp(apps.activeApp!.id)}
      onEdit={apps.activeApp.kind === 'custom' ? () => apps.editApp(apps.activeApp!) : undefined}
      onSyncHosts={apps.activeApp.kind === 'builtin-hoploom' ? () => { p.remoteRefresh(); conn.setNotice(uiText("Refreshed Hoploom hosts."), 'global'); } : undefined}
      onBackToStudio={routes.studio}
    /></Suspense>;
  }
  return <Suspense fallback={<Loading text={t.openingProject} />}><ProjectOverview onSources={routes.showSources} key={p.project.id} section={playback.section} onReview={id => p.openReview(id)} notesText={p.notes.text} notesTitles={p.notes.titles} onOpenWorkspace={routes.openWorkspace} onOpenLayoutGallery={p.arrangeable ? () => p.setLayoutGallery({ open: true, tab: 'library' }) : undefined} workspace={routes.sharedWorkspace} onExplore={actions.exploreFile} onFileHistory={routes.showFileHistory} category={routes.category} files={p.files} sources={p.sources} onFile={routes.showFile} linked={!!conn.link} onPath={routes.showPath} onNewConversation={() => routes.talk()} agentTab={panels.agentTab} onAgentTab={panels.setAgentTab} onSection={routes.go} onConsole={routes.showConsole} onNotebook={routes.showNotebook} onOpenNotes={!conn.link ? () => panels.showNotes(true) : undefined} onCompareStaleClaim={actions.compareStaleClaim} onAgent={id => { if (id) panels.setSelectedConversation(id); panels.setAgentOpen(true); panels.setContext(false); }} client={conn.client} onProjectChanged={next => { p.setProject(next); p.setProjects(list => list.map(item => item.id === next.id ? next : item)); }} project={p.project} snapshot={p.snapshot} onLayout={routes.layout} onOpened={(id, view) => { routes.layout(id, view); conn.reread(); }} /></Suspense>;
}
