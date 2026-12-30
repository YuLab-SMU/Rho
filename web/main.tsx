import { useShellConnection, useProjectPanels, useStudioPlayback, useShellChrome } from './shell-state.js';
import { useLocalApps } from './shell-local-apps.js';
import { useShellRoutes, type ShellRoutesEnv, type ShellScreen } from './shell-routes.js';
import { AgentPanelBody, ShellMainStage } from './shell-views.js';
import { uiText } from './i18n/messages.js';
import './theme.css';
import './ui/ui.css';
import './themes.css';
import './plugins.css';
import './access.css';
import { lazy, useState, useMemo, useEffect, useRef, Suspense } from 'react';
import { getLanguage, initLanguage, useLanguage } from './i18n/index.js';
import { initTheme, useTheme } from './theme.js';
import { initDesktop } from './desktop.js';
import { easings, ActionButton } from './ui/index.js';
import { type BrowserConnection, BrowserClient, type BrowserProcessReport, type ProjectSummary, type WorkspaceSnapshot } from '../src/browser.js';
import { readFailureText, accessEnded, humanError, sessionKey, clock, validHashPages, restoreSession } from './shell-address.js';
import { PanelContext } from './studio-panel.js';
import type { FigureAsk, FigureTableDataset } from '@rho-workspace/plugin-figures/ui';
import { defaultWorkspace, processComposition, processConversation, subscribeCustomNames, compositionName, customConversationTitle } from './canvas.js';
import type { SourceRow, PlaceRow } from './project.js';
import { fileIcon } from './project-files.js';
import { usePageNavigation, useShellWindows } from './shell-windows.js';
import type { RoutedAction } from './window-coordinator.js';
import type { CommandGroup, Command } from './commands.js';
import { type Prepared, savedForm, useLiveValues } from '@rho-workspace/plugin-kernel/ui-light';
import { refreshKey } from '../src/observation.js';
import { projectName as name } from './home.js';
import { isDocumentImeCancelBlocked } from './platform.js';
import { toolOn, canExplore, notebookOn, sessionViewOn } from './explore.js';
import { type SourceItem, useProjectFiles, sourceRowOrder, sourceItems } from './sources.js';
import { useExternalConversations, ExternalConversationsContext } from './external-conversations.js';
import { useServerSources, type StudioTools, StudioToolsContext } from './studio-tools-context.js';
import { useAgentSessionsNow } from './agent-now.js';
import { ConnectTrigger, useConnectSummary } from './connection-status.js';
import { StudioToolbarProvider, StudioToolRail } from './studio-toolbar.js';
import { StudioCollabContext } from './studio-collab.js';
import { projectNotesPath } from '../src/project-notes.js';
import { useProjectNotes } from './use-project-notes.js';
import { pluginPresentation } from './i18n/plugin-copy.js';
import { type IconName, Icon } from './icons.js';
import { shellServices, ShellContext } from './shell-services.js';
import { listedProjects, usePinnedProjects, useProjectsCollapsed, useProjectStates, ProjectSwitcher } from './project-list.js';
import { ProjectRail, useProjectRailExpanded } from './project-rail.js';
import './desktop.css';
import { boundResource } from './executions.js';
import type { UiLocation } from '../src/ui-context.js';
import { Loading, SidePanel, ResizableNav, Overlay } from './shell-layout.js';
import { useStudioCollab } from './shell-collab.js';
import { useCaptureExport, CaptureExportBar } from './shell-capture.js';
import { useProjectRemoval, RemoveProjectDialog, RemovedProjectBar } from './shell-project-remove.js';
import type { buildShellCommandGroups } from './shell-commands.js';
import { DisconnectConfirmDialog, ShellNavigation, ShellTopbar } from './shell-chrome.js';
import { ClosedWorkspaceBar } from './shell-studio-bars.js';
import { useWorkspaceActions } from './shell-workspace-actions.js';
import { useProjectObservation, useShellChromeEffects } from './shell-observation.js';
import type { VisualPage } from '../src/visual/types.js';
import type { WorkspaceTemplateInput } from '../src/layout-template-model.js';
import type { LayoutGalleryTab } from './layout-gallery.js';
import { useVisualLensSync } from './visual-lens.js';
import { AnimatePresence, MotionConfig, LazyMotion } from 'motion/react';
import * as motion from 'motion/react-m';
import { createRoot } from 'react-dom/client';

const SettingsToolsPopover = lazy(() => import('./settings-tools-popover.js').then(m => ({ default: m.SettingsToolsPopover })));
const ReviewDrawer = lazy(() => import('./review-drawer.js').then(m => ({ default: m.ReviewDrawer })));
const TableText = lazy(() => import('./table-text.js').then(m => ({ default: m.TableText })));
const NotesPanel = lazy(() => import('./project-notes.js').then(m => ({ default: m.NotesPanel })));
const ShellCommandPalette = lazy(() => import('./shell-commands.js').then(m => ({ default: m.ShellCommandPalette })));
const ThemeStudioDialog = lazy(() => import('./theme-studio.js').then(m => ({ default: m.ThemeStudioDialog })));
const PageAdd = lazy(() => import('./page-add.js').then(m => ({ default: m.PageAdd })));
const LayoutGalleryDialog = lazy(() => import('./layout-gallery.js').then(m => ({ default: m.LayoutGalleryDialog })));
const StudioLayoutTemplateMenu = lazy(() => import('./layout-menu-section.js').then(m => ({ default: m.StudioLayoutTemplateMenu })));
const LocalAppDialog = lazy(() => import('./app-dialog.js').then(m => ({ default: m.LocalAppDialog })));
const ProjectSheet = lazy(() => import('./project-sheet.js').then(m => ({ default: m.ProjectSheet })));
const ConnectionContextSections = lazy(() => import('./connection-context.js').then(m => ({ default: m.ConnectionContextSections })));

initTheme();
initDesktop();
const languageReady = initLanguage();

// Opening this page on this machine is the access: the service answers a same-origin request as
// the local person, so there is no link, code or credential to carry. A narrower, expiring link
// stays available for a shared or subfolder-scoped tab; only then does the fragment hold a code,
// which no request or Referer carries.
const linked = new URLSearchParams(location.hash.slice(1)), linkCode = linked.get('pair');
if (linkCode !== null) { linked.delete('pair'); history.replaceState(null, '', location.pathname + location.search + (linked.size ? '#' + linked.toString() : '')); }

function App({ initialLink, linkNotice }: { initialLink: BrowserConnection | null; linkNotice?: string }) {
  const { t } = useLanguage();
  const [screen, setScreen] = useState<ShellScreen>('home');
  const [processSummary, setProcessSummary] = useState<BrowserProcessReport['summary'] | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const current = useRef(project); current.current = project;
  const conn = useShellConnection(initialLink, linkNotice, current);
  const { link, connection, client, noticeEntry, setNotice, reconnect, confirming, setConfirming, confirmReturn, phase, setPhase, readAt, offlineAt, setOfflineAt, error, setError, setProjectLoadError, live, lost, reread, useLocalAccess } = conn;
  const panels = useProjectPanels(project?.id);
  const { side, setSide, agentOpen, notesOpen, reviewOpen, setAgentOpen, showNotes, showReview, tableText, setTableText, setPanelDraft, figureAsk, setFigureAsk, setAgentQuestion, selectedConversation, setSelectedConversation, panelConversation, agentTab, context, setContext, navigation, setNavigation, feedbackContext, setFeedbackContext, setContextSlot, agentTrigger, notesTrigger, reviewTrigger, agentReturn } = panels;
  const { pinnedIds, togglePin } = usePinnedProjects();
  const [projectsCollapsed, toggleProjectsCollapsed] = useProjectsCollapsed();
  const [railExpanded, toggleRailExpanded] = useProjectRailExpanded();
  const [installedExtensions, setInstalledExtensions] = useState<Array<{ id: string; title: string; enabled: boolean }>>([]);
  const playback = useStudioPlayback(snapshot, screen);
  const { compositionId, openView, overview, setOverview, section, setSection, following, setFollowing, consoleTurn, followTarget, replay, composition, studioOpen, isNewAgentWorkspace, shownId, shownProcess } = playback;
  const windows = useShellWindows();
  const { chrome, companionChrome, stageChrome, companionWindowId, windowCoordinatorRef, windowLayoutKey, deepLinkFocus } = windows;
  const { appContentRef, appContentWidth, narrow, setNarrow, topbarOpenBtnRef, toolsBtnRef, topbarMenuOpen, setTopbarMenuOpen, toolsMenuOpen, setToolsMenuOpen, layoutGallery, setLayoutGallery } = useShellChrome(project?.id);
  // The layout commands the workspace offers for its focused view.
  const [layoutCommands, setLayoutCommands] = useState<CommandGroup | null>(null);
  // Code waiting for a Notebook's line, kept while the person moves to the page it opens on.
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [notebookForm, setNotebookForm] = useState(savedForm);
  const [commands, setCommands] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null), commandTrigger = useRef<HTMLButtonElement>(null);
  const confirmDialog = useRef<HTMLDialogElement>(null), disconnectTrigger = useRef<HTMLButtonElement>(null);
  const navigationTrigger = useRef<HTMLButtonElement>(null), contextTrigger = useRef<HTMLButtonElement>(null);
  // Elements behind the open palette are inert, so a command that moves focus waits for it to close.
  const afterCommands = useRef<(() => void) | null>(null);

  const routeEnv = useRef<ShellRoutesEnv>({
    arrangeable: false, sessions: false, sources: null, agentNow: null, externalSessions: [],
    remoteSelect: () => {}, filesRefresh: () => {}, openIn: async () => {},
    toolOnPage: () => {}, notebookOnPage: () => {}, sessionViewOnPage: () => {},
    openReview: () => {}, shellSnapshot: null,
  });
  const routes = useShellRoutes({ conn, panels, playback, windows, narrow, screen, setScreen, setProjects, project, setProject, current, snapshot, setSnapshot, envRef: routeEnv });
  const {
    setHomeFocus, createProjectOpen, setCreateProjectOpen, pickingProjectFolder, mainFocus, setMainFocus,
    themeStudioOpen, setThemeStudioOpen, createProjectReturn, pluginId, reviewId, setReviewId,
    reviewAnchor, setReviewAnchor, category, filesFilter, setFilesFilter, addingSource, shownFile, places, fileNavigation,
    chooseProject, applyAddress, opened, openCreateProject, openProjectFolder, openProjectSettings, openProjectNewConversation,
    revealProject, layout, sharedWorkspace, showOverview, showAgentPage, showSection, showGraph, showFileHistory,
    showConsole, showNotebook, showRemoteFiles, showFiles, showVariables, showSources, showFile, go, showPath,
    leaveProject, openLinked, talk, startNewAgentWorkspace, studio, showProcess, follow, plugins, openProcesses,
    about, goHome, switchProject, choosePlugin, addSource,
  } = routes;

  const projectsRef = useRef<ProjectSummary[]>(projects); projectsRef.current = projects;
  const layoutOpen = screen === 'project' && !overview;
  useShellChromeEffects({
    connection, confirming, commands, context, side, agentOpen, notesOpen, reviewOpen, narrow, navigation, layoutOpen,
    dialog, confirmDialog, contextTrigger, agentReturn, notesTrigger, reviewTrigger, navigationTrigger,
    setCommands, setPhase, setOfflineAt, setError, setNarrow, setNavigation, setContext, setAgentOpen, showNotes, showReview,
  });
  useEffect(() => { if (mainFocus) { setMainFocus(false); document.getElementById('main')?.focus(); } }, [mainFocus]);
  const runCommand = (next: Command) => { setCommands(false); next.run(); };
  const commandReturn = () => (narrow || !navigation ? navigationTrigger : commandTrigger).current;
  function askDisconnect(trigger: HTMLElement | null) { confirmReturn.current = trigger; setCommands(false); setConfirming(true); }

  useEffect(() => setPrepared(null), [project?.id]);
  const arrangeable = !!snapshot?.catalog.operations.some(o => o.method === 'composition.apply' && o.authorized && o.state === 'available');
  const sessions = !!snapshot && snapshot.catalog.plugins.some(p => p.id === 'kernel') && canExplore(snapshot);
  const [, bumpCustomNames] = useState(0);
  useEffect(() => subscribeCustomNames(project?.id, () => bumpCustomNames(n => n + 1)), [project?.id]);
  const [chatSkillInsert, setChatSkillInsert] = useState<{ name: string; seq: number } | null>(null);
  function useSkillInChat(skillName: string) {
    setChatSkillInsert(prev => ({ name: skillName, seq: (prev?.seq ?? 0) + 1 }));
    setAgentOpen(true); setContext(false);
  }
  const { removing, setRemoving, removedProject, setRemovedProject, removeDialog, removeProject, restoreProject } = useProjectRemoval({
    client, currentProjectRef: current, placesRef: places, setProjects, setNotice, leaveProject,
  });
  const pick = (run: () => void) => () => { run(); if (narrow) setNavigation(false); };

  const files = useProjectFiles(client, project && screen !== 'home' ? project.id : undefined, refreshKey(snapshot, 'project.files.changed', 'project.sources.changed', 'external'),
    !!shownProcess && !!snapshot?.conversations?.some(c => c.conversationId === shownProcess && c.state === 'running'), snapshot?.activity.cursor);
  useProjectObservation({
    client, link, project, projectsRef, snapshot, screen, reconnect, filesReadAt: files.readAt, files: files.files,
    applyAddress, setProjects, setProject, setSnapshot, setPhase, setProjectLoadError, setInstalledExtensions,
    setNotice, live, lost, leaveProject,
  });
  const readsValues = !!snapshot?.catalog.operations.some(o => o.method === 'kernel.read' && o.state === 'available' && o.authorized);
  const values = useLiveValues(client, project && screen !== 'home' ? project.id : undefined, refreshKey(snapshot, 'kernel.changed'), readsValues);
  const externalConversations = useExternalConversations(client, !link && project && snapshot?.project.id === project.id ? project.id : null);
  const activeSnapshot = project && snapshot?.project.id === project.id ? snapshot : null;
  const remote = useServerSources(client, activeSnapshot, arrangeable && screen === 'project', connection.principalId === 'browser:local');
  const agentSessions = useAgentSessionsNow(client, activeSnapshot, externalConversations.sessions);
  const agentNow = agentSessions.primary;
  const connectSummary = useConnectSummary(activeSnapshot, externalConversations.sessions);
  const { studioAgents, studioCollab, presences } = useStudioCollab({
    client, link, connection, project, currentProjectRef: current, snapshot, activeSnapshot, composition,
    connectSummary, externalSessions: externalConversations.sessions, agentSessions, panelConversation,
    setNotice, setSelectedConversation, setAgentOpen, setContext, showPath,
  });
  const notesWanted = !!project && snapshot?.project.id === project.id && !link &&
    ((snapshot.conversations?.length ?? 0) > 0 || externalConversations.sessions.length > 0 || notesOpen || files.files.some(f => f.path === projectNotesPath));
  const notes = useProjectNotes(client, notesWanted ? snapshot : null, files, connection.principalId);
  const sessionTitle = (c: { conversationId: string; agentTitle?: string | null; title: string }) => customConversationTitle(project?.id, c.conversationId) || notes.titles.get(c.conversationId) || c.agentTitle || c.title || uiText("Conversation");
  const folder = { root: connection.root, label: connection.rootLabel ?? connection.root ?? '' };
  useEffect(() => {
    if (link || phase !== 'live' || chrome === 'stage') return;
    let cancelled = false;
    void client.processes().then(r => { if (!cancelled) setProcessSummary(r.summary); }, () => {});
    return () => { cancelled = true; };
  }, [client, link, phase, chrome]);

  const apps = useLocalApps({
    client, projectId: project?.id, enabled: !link && phase === 'live' && chrome !== 'stage',
    inApp: section === 'app', showOverview, refreshHosts: () => remote.refresh(), setNotice,
    showApp: () => { setFollowing(false); setOverview(true); setSection('app'); setScreen('project'); setMainFocus(true); },
  });
  const projectVisible = screen !== 'home' && screen !== 'processes' && project;
  const sidebarName = screen === 'plugins' ? t.pluginNav : t.projectNav;
  const shownPlugin = screen === 'plugins' && pluginId ? snapshot?.catalog.plugins.find(p => p.id === pluginId) : undefined;
  const pluginTitle = shownPlugin ? pluginPresentation(shownPlugin).displayName : '';
  const connectionNote = (readAt ? (phase === 'offline' ? t.showingAt : t.lastRead)(clock(readAt, true)) : t.notYet + ' ') + (phase === 'offline' ? t.readOnlyReconnect : t.noStart);
  const reconnecting = phase === 'connecting' && offlineAt !== null;
  const seen = readAt ? t.seeingAt(clock(readAt)) : t.notYet;
  const theme = useTheme();
  const canReview = !!snapshot && ['annotation.create', 'document.open', 'document.edit'].every(method =>
    snapshot.catalog.operations.some(o => o.method === method && o.authorized && o.state === 'available'),
  );
  const autoSeededProjects = useRef<Set<string>>(new Set());
  const { canExportCapture, captureExport, clearCaptureExport, runCaptureExport } = useCaptureExport({
    client, project, snapshot, link, screen, section, studioOpen, shownId, shownProcess,
    replayAt: replay.at, agentOpen, notesOpen, onStart: () => setToolsMenuOpen(false),
  });
  const shellNow = useRef({ snapshot, files: files.files, notes: '' });
  shellNow.current = { snapshot, files: files.files, notes: notesWanted && snapshot?.documents.some(d => d.id === notes.documentId && d.path === projectNotesPath) ? notes.text : '' };
  const actions = useWorkspaceActions({
    client, project, snapshot, currentProjectRef: current, fileNavigationRef: fileNavigation, shellNowRef: shellNow,
    arrangeable, sessions, installedExtensions, values, studioOpen, shownId, shownProcess, side,
    composition, compositionId, sharedWorkspace, layout, openLinked, showOverview, setNotice, setPrepared, setTableText, showNotes,
    revealProject: link ? undefined : revealProject,
  });
  const { closedWorkspace, setClosedWorkspace, openIn, openPluginInStudio, toolOnPage, newWorkspace, closeWorkspace, closeWorkspacesBatch, reopenWorkspace, notebookOnPage, newNotebookOnPage, newTerminalOnPage, sessionViewOnPage, openObject, openFigureTable: handleOpenFigureTable, compareStaleClaim } = actions;

  const sources = useMemo(() => project && files.readAt ? Object.fromEntries(sourceRowOrder.map(row => [row, sourceItems(row, files.files, snapshot?.resources ?? [], project, snapshot?.operations)])) as Record<SourceRow, SourceItem[]> : null,
    [files.files, files.readAt, snapshot?.resources, snapshot?.operations, project?.id, project?.root, project?.sources]);
  const linkedRef = useRef(openLinked); linkedRef.current = openLinked;
  const reviewNavigation = useRef<(id?: string, anchor?: any) => void>(() => {});
  reviewNavigation.current = (id, anchor) => { setReviewId(id ?? ''); setReviewAnchor(anchor ?? null); setContext(false); setSide('review'); };
  routeEnv.current = {
    arrangeable, sessions, sources, agentNow, externalSessions: externalConversations.sessions,
    remoteSelect: remote.select, filesRefresh: files.refresh, openIn, toolOnPage, notebookOnPage,
    sessionViewOnPage, openReview: (id, anchor) => reviewNavigation.current(id, anchor), shellSnapshot: shellNow.current.snapshot,
  };
  const conversationsList = routes.shownConversations();
  const commandPaletteProps: Parameters<typeof buildShellCommandGroups>[0] = {
    screen, project, projects, projectVisible: !!projectVisible, snapshot, link, phase, narrow, navigation, sidebarName,
    context, feedbackContext, arrangeable, sessions, canReview, studioOpen, shownProcess, composition,
    installedExtensions, conversations: conversationsList, files: files.files, layoutCommands, theme,
    sessionTitle, sharedWorkspace, setScreen, showOverview, showSection, showAgentPage,
    openReviewDrawer: () => reviewNavigation.current(undefined, undefined),
    openNotes: !link ? () => { showNotes(true); setContext(false); } : undefined,
    plugins,
    openSkills: () => showSection(!snapshot || snapshot.catalog.plugins.some(p => p.id === 'skills') ? 'skills' : 'rho-skills'),
    openMcp: !link ? () => showSection('mcp') : undefined,
    openThemeStudio: () => { afterCommands.current = () => setThemeStudioOpen(true); },
    chooseProject,
    createProject: () => { afterCommands.current = () => openCreateProject(commandReturn()); },
    openProjectFolder: () => { afterCommands.current = () => void openProjectFolder(); },
    openAnotherProject: () => { afterCommands.current = () => setHomeFocus(true); setScreen('home'); },
    setNavigation, toggleContext: () => { setFeedbackContext(false); setContext(v => feedbackContext || !v); },
    showNotebook: () => showNotebook(), showVariables, sessionViewOnPage, showConsole: () => showConsole(),
    newTerminalOnPage, showFiles, openPluginInStudio, newWorkspace, openLayoutGallery: (tab: LayoutGalleryTab = 'library') => setLayoutGallery({ open: true, tab }), closeWorkspace, runCaptureExport,
    switchProject, showProcess, showPath, reread, openProcesses, askDisconnect: () => askDisconnect(commandReturn()),
  };
  const edits = link ? !!link.methods?.includes('document.edit') : true, runs = link ? !!link.methods?.includes('action.submit') : true;
  const can = edits ? [t.canWatch, t.canEdit, ...(runs ? [t.canRun] : []), t.canSave] : [t.canCreate];
  const cannot = edits ? (runs ? [] : [t.runActions]) : [t.editDocuments, t.runActions];
  const linkFolder = link?.root ? (link.rootLabel ?? link.root).split(/[\\/]/).filter(Boolean).at(-1) ?? link.root : '';
  const contextSections = (
    <Suspense fallback={<p className="loading-inline loading-state" role="status">{t.connection}</p>}>
      <ConnectionContextSections
        setContextSlot={setContextSlot} feedbackContext={feedbackContext} phase={phase} readAt={readAt} offlineAt={offlineAt}
        connectionNote={connectionNote} error={readFailureText(error)} reread={reread} link={link} openProcesses={openProcesses}
        activeSnapshot={activeSnapshot} client={client} connectSummary={connectSummary} disconnectTrigger={disconnectTrigger}
        can={can} cannot={cannot} linkFolder={linkFolder}
        onOpenSession={id => { setSelectedConversation(id); setAgentOpen(true); setContext(false); }}
        onOpenWorkspace={id => { setContext(false); layout(id); }}
        onOpenFile={path => { setContext(false); showPath(path); }}
        onOpenAgents={() => { setContext(false); showAgentPage('agents'); }}
        onOpenGraph={() => { setContext(false); go('graph'); }}
        onCloseContext={() => setContext(false)} onAskDisconnect={askDisconnect}
      />
    </Suspense>
  );
  const askFigure = useRef<(ask: FigureAsk) => void>(() => {});
  const draftAgent = useRef<(projectId: string, message: string) => void>(() => {});
  draftAgent.current = (projectId, message) => {
    if (link || snapshot?.project.id !== projectId) return;
    if (chrome === 'companion' && windowCoordinatorRef.current?.routeActionToPrimary({ type: 'draft-agent', projectId, message })) return;
    setAgentQuestion({ projectId, message }); setAgentOpen(true); setContext(false);
  };
  askFigure.current = ask => {
    if (chrome === 'companion' && windowCoordinatorRef.current?.routeActionToPrimary({ type: 'ask-agent', ask })) return;
    setFigureAsk(ask); setAgentOpen(true); setContext(false);
  };
  const openFigureTable = useRef<(dataset: FigureTableDataset) => void>(() => {}); openFigureTable.current = handleOpenFigureTable;
  const compareStaleClaimRef = useRef<NonNullable<Parameters<typeof shellServices>[6]>>(() => undefined); compareStaleClaimRef.current = compareStaleClaim;
  const openFileHistoryRef = useRef<(path: string) => void>(() => undefined); openFileHistoryRef.current = showFileHistory;
  const shell = useMemo(() => shellServices(client, () => shellNow.current, path => linkedRef.current(path), (id, anchor) => reviewNavigation.current(id, anchor), ask => askFigure.current(ask), dataset => openFigureTable.current(dataset), claim => compareStaleClaimRef.current(claim),
    link ? undefined : (id, message) => draftAgent.current(id, message), path => openFileHistoryRef.current(path)), [client, link]);
  const fileOnScreen = section === 'file' && shownFile ? sources?.[shownFile.row].find(item => item.key === shownFile.key) : undefined;
  const here = screen === 'plugins' ? 'plugins' : screen !== 'project' ? '' : studioOpen ? 'studio:' + (composition?.compositionId ?? compositionId) : section === 'app' && apps.activeAppId ? 'app:' + apps.activeAppId : section === 'sources' ? 'sources:' + category : section === 'file' && shownFile ? 'file:' + shownFile.row + ':' + shownFile.key : section === 'documents' ? 'files' : section === 'agent' ? 'agents' : section;
  const openConversation = (id: string) => { setSelectedConversation(id); setAgentOpen(true); setContext(false); };
  const showAgentActivity = () => { if (arrangeable) toolOnPage(sharedWorkspace(), 'agents'); else showAgentPage('conversations'); };
  const activeAgentsCount = useMemo(() => {
    const runningIds = new Set<string>();
    for (const c of snapshot?.conversations ?? []) if (!c.trashedAt && (c.state === 'running' || c.waitingPermission)) runningIds.add('conv:' + c.conversationId);
    for (const s of externalConversations.sessions) if (!s.conversationId && (s.state === 'running' || s.open)) runningIds.add('conv:' + s.id);
    for (const a of studioAgents.operatingItems) runningIds.add(a.conversationId ? 'conv:' + a.conversationId : 'api:' + a.id);
    return runningIds.size;
  }, [snapshot?.conversations, externalConversations.sessions, studioAgents.operatingItems]);
  const addMenu = (into?: string, pageId = shownId) => {
    if (!snapshot) return null;
    const targetViews = snapshot.compositions.find(c => c.compositionId === pageId)?.views;
    return <Suspense fallback={null}><PageAdd sources={sources} notebook={!sessions ? 'unavailable' : notebookOn(targetViews) ? 'present' : 'absent'}
      sessions={!sessions ? 'unavailable' : sessionViewOn('sessions', targetViews) ? 'present' : 'absent'} variables={!sessions ? 'unavailable' : sessionViewOn('variables', targetViews) ? 'present' : 'absent'} plots={!sessions ? 'unavailable' : sessionViewOn('plots', targetViews) ? 'present' : 'absent'} flow={!sessions ? 'unavailable' : sessionViewOn('flow', targetViews) ? 'present' : 'absent'}
      servers={!sessions ? 'unavailable' : sessionViewOn('servers', targetViews) ? 'present' : 'absent'}
      console={toolOn('console', targetViews) ? 'present' : 'absent'} files={toolOn('files', targetViews) ? 'present' : 'absent'} agents={toolOn('agents', targetViews) ? 'present' : 'absent'} onTool={tool => { if (tool === 'files') { setFilesFilter('all'); toolOnPage(pageId, tool, into); } else if (tool === 'console' && toolOn('console', targetViews)) newTerminalOnPage(pageId, into); else toolOnPage(pageId, tool, into); }}
      onNotebook={() => notebookOn(targetViews) ? newNotebookOnPage(pageId, into) : notebookOnPage(pageId, into)} onSessionView={kind => sessionViewOnPage(pageId, kind, into)} onFile={path => openIn(pageId, path, into)} onAll={row => { setFilesFilter(row); toolOnPage(pageId, 'files', into); }} /></Suspense>;
  };
  const pageAdd = addMenu();
  const inProject = !!project && screen !== 'home' && screen !== 'processes';
  const hasPlugin = (id: string) => !!snapshot?.catalog.plugins.some(p => p.id === id);
  const openAnnotations = (snapshot?.annotations ?? []).filter((a: any) => a.status !== 'resolved');
  const reviews = openAnnotations.length;
  const latestOpenReview = openAnnotations.at(-1) as any;
  const latestReviewLabel = latestOpenReview ? ((latestOpenReview.anchor?.path && String(latestOpenReview.anchor.path).split('/').at(-1)) || String(latestOpenReview.messages?.[0]?.draft?.text ?? '').replace(/\s+/g, ' ').trim() || uiText("Open review note")) : undefined;
  const showReviewToggle = !link && ((snapshot?.annotations ?? []).length > 0 || reviewOpen);
  const placeTabs: PlaceRow[] = !inProject ? [] : [
    { key: 'overview', label: t.overview, icon: 'overview', current: here === 'overview', run: showOverview },
    { key: 'studio', label: t.studio, icon: 'layout', current: here.startsWith('studio:'), run: studio },
    { key: 'graph', label: t.graph, icon: 'graph', current: here === 'graph', run: showGraph },
    ...(!arrangeable ? [{ key: 'console', label: t.console, icon: 'prompt', current: here === 'console', run: () => showSection('console') }] satisfies PlaceRow[] : []),
    ...(!arrangeable && hasPlugin('kernel') ? [{ key: 'notebook', label: t.notebook, icon: 'code', current: here === 'notebook', run: () => showSection('notebook') }] satisfies PlaceRow[] : []),
  ];
  const elsewhere: { label: string; icon: IconName } | null = !inProject || !project || placeTabs.some(p => p.current) ? null
    : screen === 'plugins' ? { label: pluginTitle || t.plugins, icon: 'plugins' }
    : section === 'file' && shownFile ? { label: fileOnScreen?.name ?? shownFile.key.split('/').at(-1)!, icon: fileOnScreen ? fileIcon(fileOnScreen) : 'file' }
    : section === 'sources' ? { label: t[category], icon: 'folder' }
    : section === 'files' || section === 'documents' ? { label: t.files, icon: 'folder' }
    : section === 'agent' ? (agentTab === 'agents' || link ? { label: t.agents, icon: 'spark' } : { label: t.conversations, icon: 'chat' })
    : section === 'skills' ? { label: t.skills, icon: 'book' }
    : section === 'rho-skills' ? { label: t.rhoSkills, icon: 'tool' }
    : section === 'mcp' ? { label: t.mcpServers, icon: 'plug' }
    : section === 'app' && apps.activeApp ? { label: apps.activeApp.name, icon: apps.activeApp.icon }
    : section === 'settings' ? { label: t.projectSettings, icon: 'context' }
    : null;
  const projectList = listedProjects(projects, pinnedIds), projectStates = { ...useProjectStates(client, projectList, !link && chrome !== 'stage' && (navigation || screen === 'home')) };
  if (project) {
    if (studioAgents.waitingItem) projectStates[project.id] = 'waiting';
    else if (studioAgents.operatingItems.length > 0) projectStates[project.id] = 'working';
    else if (studioAgents.onlineItems.length > 0) projectStates[project.id] = 'connected';
    else delete projectStates[project.id];
  }
  const toggleConnect = () => { setFeedbackContext(false); setContext(v => feedbackContext || !v); setAgentOpen(false); };
  const processAttn = (processSummary?.staleBuild ?? 0) + (processSummary?.orphaned ?? 0) + (processSummary?.staleRecords ?? 0) + (processSummary?.orphanSockets ?? 0);
  const closeTools = (run: () => void) => () => { setToolsMenuOpen(false); pick(run)(); };
  const openSkillsSection = () => showSection(!snapshot || hasPlugin('skills') ? 'skills' : 'rho-skills');
  const toolsActive = screen === 'plugins' || screen === 'processes' || (screen === 'project' && (section === 'skills' || section === 'rho-skills' || section === 'mcp' || (overview && section === 'settings')));
  const projectSwitcher = inProject && project && (
    <ProjectSwitcher
      project={project} projects={projectList} total={projects.length} states={projectStates} pinnedIds={pinnedIds}
      onHome={pick(goHome)} onAdd={() => openCreateProject()} onOpenFolder={() => void openProjectFolder()}
      pickingFolder={pickingProjectFolder} onProject={next => pick(() => switchProject(next))()}
    />
  );
  const settingsPopover = (placement: 'right-end' | 'top-start') => toolsMenuOpen && (
    <Suspense fallback={null}><SettingsToolsPopover
      open={toolsMenuOpen} anchorRef={toolsBtnRef} placement={placement} matchWidth={placement === 'top-start'}
      inProject={inProject} project={project} projects={projects} screen={screen} overview={overview} section={section}
      agentTab={agentTab} link={link} processAttn={processAttn} processSummary={processSummary} phase={phase}
      readAt={readAt} offlineAt={offlineAt} connectionNote={connectionNote} connectSummary={connectSummary}
      onReread={reread} onToggleConnect={placement === 'top-start' ? pick(toggleConnect) : toggleConnect}
      projectVisible={!!projectVisible} snapshot={snapshot} canExportCapture={canExportCapture} captureExport={captureExport}
      studioOpen={studioOpen} shownProcess={shownProcess} setToolsMenuOpen={setToolsMenuOpen} closeTools={closeTools}
      onShowSection={showSection} onShowAgentPage={showAgentPage} onChooseProject={chooseProject} onPlugins={plugins}
      onOpenSkills={openSkillsSection} onOpenMcp={!link ? () => showSection('mcp') : undefined}
      onOpenThemeStudio={() => setThemeStudioOpen(true)}
      onOpenLayoutGallery={arrangeable ? () => setLayoutGallery({ open: true, tab: 'library' }) : undefined}
      onOpenProcesses={openProcesses} onRunCaptureExport={runCaptureExport}
    /></Suspense>
  );
  const renderNavigationContents = (railBeside: boolean) => (
    <ShellNavigation
      railBeside={railBeside} toolsPopover={railBeside ? null : settingsPopover('top-start')} client={client}
      inProject={inProject} project={project} projects={projects} projectList={projectList} projectStates={projectStates}
      pinnedProjectIds={pinnedIds} projectsCollapsed={projectsCollapsed} pickingProjectFolder={pickingProjectFolder}
      screen={screen} snapshot={snapshot} here={here} sources={sources} filesReadAt={files.readAt} files={files.files}
      filesTruncated={files.truncated} filesFilter={filesFilter} addingSource={addingSource} remote={remote} narrow={narrow}
      placeTabs={placeTabs} conversations={conversationsList} agentSessions={agentSessions} agentNow={agentNow}
      studioAgentItems={studioAgents.items} agentOpen={agentOpen} panelConversation={panelConversation}
      arrangeable={arrangeable} readsValues={readsValues} values={values} link={link} pluginId={pluginId}
      installedExtensions={installedExtensions} commandTrigger={commandTrigger} toolsBtnRef={toolsBtnRef}
      toolsMenuOpen={toolsMenuOpen} setToolsMenuOpen={setToolsMenuOpen} toolsActive={toolsActive} processAttn={processAttn}
      processSummary={processSummary} phase={phase} connectionNote={connectionNote} sessionTitle={sessionTitle} pick={pick}
      onGoHome={goHome} onOpenCommands={() => setCommands(true)} onCreateProject={() => openCreateProject()}
      onOpenProjectFolder={() => void openProjectFolder()} onToggleProjectsCollapsed={toggleProjectsCollapsed}
      onTogglePinProject={target => togglePin(target.id)} onSwitchProject={switchProject}
      onProjectNewConversation={link ? undefined : openProjectNewConversation} onProjectSettings={openProjectSettings}
      onRevealProject={link ? undefined : target => void revealProject(target)}
      onCopyError={message => setNotice(message, 'global')} onRemoveProject={removeProject} onShowOverview={showOverview}
      onChoosePlugin={choosePlugin} onShowRemoteFiles={showRemoteFiles} onOpenServerFile={studioTools.openServerFile}
      onShowAgentPage={showAgentPage} onTalk={startNewAgentWorkspace} onOpenChatOnly={link ? undefined : openConversation}
      onAskInWorkspace={link ? undefined : id => { layout(id); setAgentOpen(true); setContext(false); }}
      onNewWorkspace={newWorkspace} onCloseWorkspace={closeWorkspace} onBatchRemoveWorkspaces={closeWorkspacesBatch}
      onShowProcess={showProcess} onGo={go} onShowSources={showSources} onShowFile={showFile} onShowVariables={showVariables}
      onOpenObject={openObject} onAddSource={() => void addSource()}
      apps={!link ? {
        localApps: apps.localApps, extensionApps: installedExtensions,
        onOpenApp: id => pick(() => void apps.openLocalApp(id))(), onRestartApp: id => void apps.openLocalApp(id, true),
        onStopApp: id => void apps.stopLocalApp(id), onAddApp: () => apps.editApp(null), onEditApp: apps.editApp,
        onRemoveApp: id => void apps.removeLocalApp(id),
        onOpenExtensionApp: id => pick(() => { if (arrangeable) void openPluginInStudio(id); else choosePlugin(id); })(),
      } : undefined}
      openReviewCount={reviews} latestReviewLabel={latestReviewLabel}
      onOpenReviews={!link ? () => reviewNavigation.current(undefined, undefined) : undefined}
    />
  );
  const closeAgent = () => { setAgentOpen(false); agentReturn(); };
  const activeStudioPath = useMemo(() => {
    if (!studioOpen || !composition || !snapshot) return null;
    const targetId = typeof openView === 'string' ? openView : openView?.viewId;
    const view = (targetId ? composition.views.find(v => v.id === targetId) : undefined)
      ?? composition.views.find(v => v.component !== 'rho.files' && v.component !== 'rho.console');
    if (!view) return null;
    const docId = (view.bindings as Record<string, { documentId?: string }> | undefined)?.document?.documentId;
    if (docId) return snapshot.documents.find(d => d.id === docId)?.path ?? null;
    const res = boundResource(view, snapshot.resources);
    return (res?.provenance as { originalPath?: string } | undefined)?.originalPath ?? res?.path ?? null;
  }, [studioOpen, composition, snapshot, openView]);
  const studioTools: StudioTools = {
    files, remote, liveSessions: values.sessions, openRemote: remote.enabled ? showRemoteFiles : undefined,
    openTerminal: arrangeable ? target => newTerminalOnPage(studioOpen && !processConversation(shownId) ? shownId : sharedWorkspace(), undefined, target) : undefined,
    openServerFile: remote.enabled && connection.principalId === 'browser:local' ? async target => { await openIn(sharedWorkspace(), target); } : undefined,
    manageServers: arrangeable && sessions ? () => sessionViewOnPage(sharedWorkspace(), 'servers') : undefined,
    sources, filesFilter, setFilesFilter, openText: request => project && setTableText({ ...request, projectId: project.id }), open: target => openIn(sharedWorkspace(), target), conversation: openConversation, consoleTurn, activePath: activeStudioPath,
    externalSessions: externalConversations.sessions, runningSessions: agentSessions.all, studioAgents, connectSummary,
    notesTitles: notes.titles, openConversationStudio: cid => showProcess(processComposition(cid)),
    openAgentsPage: tab => showAgentPage(tab ?? 'agents'), newConversation: !link ? () => talk('new') : undefined,
    openWorkspaceView: (compId, viewId) => layout(compId, viewId),
  };
  const tasksListed = !narrow && navigation && !!inProject && screen !== 'plugins';
  const figureContext = figureAsk ? { figure: { ...(figureAsk.revision ? { revision: figureAsk.revision } : {}), ...(figureAsk.occurrenceId ? { occurrenceId: figureAsk.occurrenceId } : {}), ...(figureAsk.file ? { ...(figureAsk.file.path ? { path: figureAsk.file.path } : {}), sha256: figureAsk.file.sha256, ...(figureAsk.file.page !== undefined ? { page: figureAsk.file.page } : {}) } : { cellId: figureAsk.cellId, plot: figureAsk.plot }), selectionId: figureAsk.selectionId } } : {};
  const uiContext: UiLocation = isNewAgentWorkspace
    ? { page: 'studio', ...figureContext }
    : studioOpen
      ? { page: 'studio', compositionId: shownId, ...(!shownProcess ? { compositionVersion: composition?.version ?? 0 } : composition ? { compositionVersion: composition.version } : {}), replayAt: replay.at, ...figureContext }
      : { page: screen === 'plugins' ? 'plugins' : section === 'sources' ? 'sources:' + category : section, ...(section === 'file' && fileOnScreen ? { path: fileOnScreen.path } : {}), ...figureContext };
  const agentContents = (
    <AgentPanelBody
      conn={conn} panels={panels} playback={playback} routes={routes} snapshot={snapshot} uiContext={uiContext}
      notesTitles={notes.titles} files={files.files} values={values} remote={remote}
      onOpenServers={studioTools.manageServers} narrow={narrow} showAgentActivity={showAgentActivity}
      activeAgentsCount={activeAgentsCount} canReview={canReview} openReview={(id, anchor) => reviewNavigation.current(id, anchor)}
      closeAgent={closeAgent} tasksListed={tasksListed} externalSessions={externalConversations.sessions}
      chatSkillInsert={chatSkillInsert} clearChatSkillInsert={() => setChatSkillInsert(null)}
    />
  );
  const notesContents = snapshot && !link ? <Suspense fallback={<Loading text={t.openingNotes} />}><NotesPanel notes={notes} snapshot={snapshot} client={client} principalId={connection.principalId} section={shownProcess ? notes.titles.get(shownProcess) ?? null : null} onClose={() => { showNotes(false); notesTrigger.current?.focus(); }} onAbout={about} /></Suspense> : null;
  const reviewContents = snapshot && !link ? <Suspense fallback={<Loading text={uiText("Opening sticky notes…")} />}><ReviewDrawer key={snapshot.project.id} client={client} snapshot={snapshot} principalId={connection.principalId} selectedId={reviewId} initialAnchor={reviewAnchor} activeFilePath={studioOpen ? activeStudioPath : null} canReview={canReview} onSelectId={setReviewId} onClearInitialAnchor={() => setReviewAnchor(null)} onOpenPath={showPath} onOpenWorkspace={id => layout(id)} onClose={() => { showReview(false); reviewTrigger.current?.focus(); }} /></Suspense> : null;
  const placeName = screen === 'processes' ? t.processes : !project || !inProject ? t.projects : elsewhere && (screen === 'plugins' || section === 'file') ? elsewhere.label
    : section === 'skills' ? t.skills : section === 'rho-skills' ? t.rhoSkills : section === 'mcp' ? t.mcpServers : isNewAgentWorkspace ? uiText("New Agent workspace") : studioOpen ? (shownProcess ? t.studio : compositionName(composition?.compositionId ?? compositionId, project.id, composition?.title)) : name(project);
  const followingHere = following && shownId === followTarget.current;
  function handleRoutedAction(action: RoutedAction) {
    if (action.type === 'draft-agent') draftAgent.current(action.projectId, action.message);
    if (action.type === 'ask-agent') { setFigureAsk(action.ask); setAgentOpen(true); setContext(false); }
  }
  const appPage = screen === 'processes' ? 'processes' : studioOpen ? 'studio' : screen === 'plugins' ? 'plugins' : screen === 'home' ? 'home' : section;
  const pageDir = usePageNavigation(phase, appPage, shownId, composition?.version, deepLinkFocus);
  const visualPage: VisualPage = validHashPages.has(appPage) ? (appPage as VisualPage) : 'overview';
  useVisualLensSync({
    enabled: !link && phase === 'live' && !!project && !project.missingRoot && screen !== 'home',
    client, projectId: project?.id ?? null, page: visualPage, workspace: studioOpen && !isNewAgentWorkspace ? shownId : null,
    conversationId: shownProcess || panelConversation || null, panel: side === 'agent' ? 'agent' : side === 'notes' ? 'notes' : 'none',
    replayAt: studioOpen ? replay.at : null, chrome, windowRole: companionChrome ? 'companion' : 'primary',
    tabIdOverride: companionChrome ? companionWindowId : null, note: deepLinkFocus.note, lines: deepLinkFocus.lines,
    revisionKey: `${appPage}:${shownId}:${studioOpen ? refreshKey(snapshot, 'kernel.changed') : ''}:${composition?.version ?? 0}:${side ?? 'none'}:${replay.at ?? 'now'}:${chrome}:${companionWindowId ?? ''}:${windowLayoutKey}:${deepLinkFocus.view ?? ''}:${deepLinkFocus.note ?? ''}:${deepLinkFocus.lines ?? ''}`,
  });
  const railDocked = inProject && !stageChrome && !narrow && appContentWidth > 0 && appContentWidth < (!navigation ? 1040 : 900);
  const defaultsPorts = { link: !!link, openAgent: () => { setAgentOpen(true); setContext(false); }, openNotes: () => { showNotes(true); setContext(false); }, setTheme: theme.setTheme };
  async function applyWorkspaceTemplate(template: WorkspaceTemplateInput, createNew = false) {
    if (!snapshot || !arrangeable) return;
    const projectId = snapshot.project.id;
    const mod = await import('./layout-templates-ui.js');
    await mod.runWorkspaceTemplateAction({
      client, snapshot, targetCompositionId: studioOpen && !isNewAgentWorkspace && !shownProcess ? shownId : sharedWorkspace(),
      template, createNew, installedExtensions, isStillCurrent: () => current.current?.id === projectId,
      onLayout: id => layout(id), onNotice: (text, pid, action) => setNotice(text, pid, action), onPlugins: plugins, defaultsPorts,
    });
  }
  useEffect(() => {
    if (!studioOpen || isNewAgentWorkspace || shownProcess || shownId !== defaultWorkspace || composition) return;
    if (!snapshot || snapshot.project.id !== project?.id || !arrangeable || link || chrome === 'stage') return;
    if (agentNow?.running || studioAgents.operatingItems.length > 0) return;
    if (autoSeededProjects.current.has(snapshot.project.id)) return;
    autoSeededProjects.current.add(snapshot.project.id);
    const projectId = snapshot.project.id;
    void import('./layout-templates-ui.js').then(mod =>
      mod.autoSeedDefaultWorkspace(client, snapshot, installedExtensions).then(outcome => {
        if (!outcome || current.current?.id !== projectId) return;
        mod.applyTemplateUiDefaults(outcome.template, true, defaultsPorts);
      }),
    );
  }, [studioOpen, isNewAgentWorkspace, shownProcess, shownId, composition, snapshot, project?.id, arrangeable, link, chrome, agentNow?.running, studioAgents.operatingItems.length, client, installedExtensions]);

  const layoutTemplatesSection = arrangeable && !shownProcess && !isNewAgentWorkspace
    ? (closeMenu: () => void) => (
      <Suspense fallback={null}>
        <StudioLayoutTemplateMenu
          client={client} canSaveCurrent={!!(composition && !link && composition.views.length > 0)}
          onApplyTemplate={tpl => void applyWorkspaceTemplate(tpl, false)}
          onOpenGallery={tab => setLayoutGallery({ open: true, tab })} onClose={closeMenu}
        />
      </Suspense>
    )
    : undefined;
  return <ExternalConversationsContext.Provider value={snapshot && !link ? { projectId: snapshot.project.id, value: externalConversations } : null}><ShellContext.Provider value={shell}><PanelContext.Provider value={setPanelDraft}><StudioToolsContext.Provider value={studioTools}><StudioCollabContext.Provider value={studioCollab}><StudioToolbarProvider><div className="application"
    data-rho-phase={phase} data-rho-screen={screen} data-rho-page={appPage} data-rho-project-id={project?.id ?? ''}
    data-rho-snapshot-loaded={snapshot && snapshot.project.id === project?.id ? 'true' : 'false'}
    data-rho-composition-id={studioOpen && !isNewAgentWorkspace ? shownId : ''}
    data-rho-composition-version={studioOpen && composition ? String(composition.version) : ''}
    data-rho-replay-at={studioOpen && replay.at !== null ? String(replay.at) : ''}
    data-rho-chrome={chrome}>
    {tableText && tableText.projectId === snapshot?.project.id &&
      <Suspense fallback={null}><TableText client={client} projectId={tableText.projectId} request={tableText} close={() => setTableText(null)} /></Suspense>}
    {createProjectOpen && (
      <Suspense fallback={null}>
        <ProjectSheet client={client} folder={folder} projects={projects} onOpened={opened}
          onAccessEnded={() => { setCreateProjectOpen(false); useLocalAccess(getLanguage().t.accessEnded); }}
          onClose={() => { setCreateProjectOpen(false); createProjectReturn.current?.focus(); }} />
      </Suspense>
    )}
    {apps.appDialog.open && !link && (
      <Suspense fallback={null}>
        <LocalAppDialog editing={apps.appDialog.editing} saving={apps.appDialog.saving} error={apps.appDialog.error} onSave={apps.saveLocalApp} onClose={apps.closeDialog} />
      </Suspense>
    )}
    <a className="skip-link" href="#main">{t.skip}</a>
    <div className="app-body">
      {!stageChrome && !narrow && navigation && (
        <ProjectRail
          projects={projects} current={project?.id ?? null} inProject={inProject} expanded={railExpanded}
          onToggleExpanded={toggleRailExpanded} states={projectStates} pinnedIds={pinnedIds}
          onTogglePin={target => togglePin(target.id)} onGoHome={goHome} onProject={switchProject}
          onCreateProject={() => openCreateProject()} onNewConversation={link ? undefined : openProjectNewConversation}
          onSettings={openProjectSettings} onReveal={link ? undefined : target => void revealProject(target)}
          onCopyError={message => setNotice(message, 'global')} onRemove={link ? undefined : removeProject}
          showUtilityFooter resolvedScheme={theme.resolvedScheme} themeMode={theme.mode}
          onToggleTheme={() => theme.setMode(theme.resolvedScheme === 'dark' ? 'light' : 'dark')}
          commandTrigger={!inProject ? commandTrigger : undefined} onOpenCommands={!inProject ? () => setCommands(true) : undefined}
          toolsBtnRef={toolsBtnRef} toolsMenuOpen={toolsMenuOpen} onToggleTools={() => setToolsMenuOpen(v => !v)}
          toolsActive={toolsActive || (context && !feedbackContext)} processAttn={processAttn}
          orphanedCount={processSummary?.orphaned ?? 0} toolsPopover={settingsPopover('right-end')} phase={phase} connectionNote={connectionNote}
        />
      )}
      {!stageChrome && !narrow && navigation && inProject && (
        <ResizableNav label={sidebarName}>{renderNavigationContents(true)}</ResizableNav>
      )}
      <div ref={appContentRef} className={'app-content' + (!stageChrome && !narrow && navigation ? ' beside-nav' : '')}>
        {!stageChrome && (
          <ShellTopbar
            navigationTrigger={navigationTrigger} navigation={navigation} narrow={narrow} projectSwitcher={projectSwitcher}
            inProject={inProject} placeTabs={placeTabs} elsewhere={elsewhere} placeName={placeName} edits={edits}
            projectVisible={!!projectVisible} studioAgents={studioAgents} studioOpen={studioOpen}
            contextTrigger={contextTrigger} phase={phase} connectionNote={connectionNote} connectSummary={connectSummary}
            context={context} feedbackContext={feedbackContext} snapshot={snapshot} arrangeable={arrangeable}
            topbarOpenBtnRef={topbarOpenBtnRef} topbarMenuOpen={topbarMenuOpen} setTopbarMenuOpen={setTopbarMenuOpen}
            studioAddMenu={addMenu(undefined, sharedWorkspace())} layoutTemplatesSection={layoutTemplatesSection} link={link} railDocked={railDocked} notesTrigger={notesTrigger}
            notesOpen={notesOpen} showReview={showReviewToggle} reviewTrigger={reviewTrigger} reviewOpen={reviewOpen} reviewCount={reviews}
            agentTrigger={agentTrigger} agentOpen={agentOpen}
            onToggleNavigation={() => setNavigation(v => { const next = !v; if (next && !narrow && matchMedia('(max-width: 1120px)').matches) setSide(null); return next; })}
            onOpenCommands={() => setCommands(true)}
            onSelectWaitingAgent={cid => { if (cid) setSelectedConversation(cid); setAgentOpen(true); setContext(false); }}
            onFollowAgent={cid => follow(cid, studioOpen)} onOpenWorkspace={id => layout(id)} onShowPath={showPath} onStudio={studio}
            onToggleConnect={toggleConnect} onNewWorkspace={newWorkspace}
            onToggleNotes={() => { showNotes(!notesOpen); setContext(false); }}
            onToggleReview={() => { showReview(!reviewOpen); setContext(false); }}
            onToggleAgent={() => { setAgentOpen(v => !v); setContext(false); }}
          />
        )}
        <div className="content-row">
          <main id="main" tabIndex={-1} className={(studioOpen || (screen === 'project' && (section === 'file' || section === 'graph' || section === 'app'))) && snapshot ? 'main project-main workspace-main' : 'main'}>
            <AnimatePresence initial={false}>
              {noticeEntry && (noticeEntry.projectId === null || (screen === 'project' && noticeEntry.projectId === project?.id)) && <motion.div key="notice" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.16, ease: easings.outExpo }} className="offline-bar notice-bar" role="status"><Icon name="info" size={17} /><p>{noticeEntry.text}</p>{noticeEntry.action && <button className="primary" onClick={noticeEntry.action.run}>{noticeEntry.action.label}</button>}<button onClick={() => setNotice('')}>{t.dismiss}</button></motion.div>}
              {captureExport && <CaptureExportBar key="capture" captureExport={captureExport} onOpenPath={showPath} onDismiss={clearCaptureExport} />}
              {closedWorkspace && closedWorkspace.projectId === project?.id && <ClosedWorkspaceBar key="closed-ws" closedWorkspace={closedWorkspace} onReopen={reopenWorkspace} onDismiss={() => setClosedWorkspace(null)} />}
              {removedProject && <RemovedProjectBar key="removed-proj" removedProject={removedProject} onRestore={restoreProject} onDismiss={() => setRemovedProject(null)} />}
            </AnimatePresence>
            {screen === 'project' && snapshot?.presentation?.pending && <div className="offline-bar" role="status"><p>{uiText("New output is ready. Your current views are kept.")}</p><button onClick={() => showSection('files')}>{uiText("Show files")}</button></div>}
            {(phase === 'offline' || reconnecting) && <div className="offline-bar" role="alert"><Icon name="offline" size={17} /><p>{reconnecting ? t.reconnecting : t.cannotReach}{seen}</p><ActionButton loading={reconnecting} loadingLabel={t.reconnectingLabel} onClick={reread}>{t.reconnect}</ActionButton></div>}
            <motion.div
              key={appPage + ':' + (project?.id ?? '')}
              className="rho-view-stage"
              initial={pageDir !== 0 ? { opacity: 0.72, x: pageDir > 0 ? 18 : -18 } : false}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.18, ease: easings.outExpo }}
            >
              <ShellMainStage
                conn={conn} panels={panels} playback={playback} windows={windows} routes={routes} apps={apps} actions={actions}
                screen={screen} setScreen={setScreen} project={project} projects={projects} setProject={setProject} setProjects={setProjects}
                snapshot={snapshot} folder={folder} pinnedIds={pinnedIds} togglePin={togglePin} setProcessSummary={setProcessSummary}
                arrangeable={arrangeable} sessions={sessions} studioAgents={studioAgents} agentSessions={agentSessions} agentNow={agentNow}
                followingHere={followingHere} presences={presences} prepared={prepared} setPrepared={setPrepared}
                setLayoutCommands={setLayoutCommands} setLayoutGallery={setLayoutGallery} addMenu={addMenu} pageAdd={pageAdd}
                applyWorkspaceTemplate={applyWorkspaceTemplate} fileOnScreen={fileOnScreen} sources={sources} files={files}
                values={values} notes={notes} notebookForm={notebookForm} setNotebookForm={setNotebookForm} shell={shell}
                hasPlugin={hasPlugin} remoteRefresh={() => remote.refresh()} removeProject={removeProject}
                openConversation={openConversation} showAgentActivity={showAgentActivity} toggleConnect={toggleConnect}
                useSkillInChat={useSkillInChat} openReview={(id, anchor) => reviewNavigation.current(id, anchor)}
                handleRoutedAction={handleRoutedAction}
              />
            </motion.div>
          </main>
          {!narrow && <AnimatePresence initial={false}>
            {projectVisible && agentOpen && <SidePanel key="side-agent" label={t.agentPanel}>{agentContents}</SidePanel>}
            {projectVisible && notesOpen && notesContents && <SidePanel key="side-notes" label={t.notesPanel}>{notesContents}</SidePanel>}
            {projectVisible && reviewOpen && reviewContents && <SidePanel key="side-review" label={uiText("Sticky notes panel")}>{reviewContents}</SidePanel>}
            {context && <motion.aside key="side-context" id="project-context" className="context-drawer inspector-pane" aria-label={feedbackContext ? t.question : t.context} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 20 }} transition={{ duration: 0.2, ease: easings.outExpo }}><div className="drawer-heading"><h2>{feedbackContext ? t.question : t.access}</h2><button className="icon-button" aria-label={t.closeContext} onClick={() => { setContext(false); contextTrigger.current?.focus(); }}><Icon name="close" size={18} /></button></div>{contextSections}</motion.aside>}
          </AnimatePresence>}
          {railDocked && projectVisible && (
            <StudioToolRail
              studioOpen={studioOpen} showViews={!!(studioOpen && snapshot && arrangeable)}
              topbarOpenBtnRef={topbarOpenBtnRef} topbarMenuOpen={topbarMenuOpen} setTopbarMenuOpen={setTopbarMenuOpen}
              studioAddMenu={addMenu(undefined, sharedWorkspace())} layoutTemplatesSection={layoutTemplatesSection}
              onNewWorkspace={newWorkspace} showNotes={false} notesTrigger={notesTrigger} notesOpen={notesOpen}
              onToggleNotes={() => { showNotes(!notesOpen); setContext(false); }}
              showReview={showReviewToggle} reviewTrigger={reviewTrigger} reviewOpen={reviewOpen} reviewCount={reviews}
              onToggleReview={() => { showReview(!reviewOpen); setContext(false); }}
              showAgent agentTrigger={agentTrigger} agentOpen={agentOpen}
              onToggleAgent={() => { setAgentOpen(v => !v); setContext(false); }}
              connectControl={!navigation ? <ConnectTrigger compact buttonRef={contextTrigger} phase={phase} connectionNote={connectionNote} summary={connectSummary} open={context && !feedbackContext} onToggle={toggleConnect} /> : undefined}
            />
          )}
        </div>
      </div>
    </div>
    {narrow && navigation && <Overlay className="drawer" label={t.nav} returnFocus={navigationTrigger} onClose={() => setNavigation(false)}><button className="icon-button drawer-close" aria-label={t.closeNav} onClick={() => setNavigation(false)}><Icon name="close" size={18} /></button><div className="drawer-nav">{renderNavigationContents(false)}</div></Overlay>}
    {narrow && agentOpen && <Overlay className="context-sheet" label={t.agentPanel} returnFocus={agentTrigger} onClose={() => setAgentOpen(false)}>{agentContents}</Overlay>}
    {narrow && notesOpen && notesContents && <Overlay className="context-sheet" label={t.notesPanel} returnFocus={notesTrigger} onClose={() => showNotes(false)}>{notesContents}</Overlay>}
    {narrow && reviewOpen && reviewContents && <Overlay className="context-sheet" label={uiText("Sticky notes panel")} returnFocus={reviewTrigger} onClose={() => showReview(false)}>{reviewContents}</Overlay>}
    {narrow && context && <Overlay className="context-sheet" label={feedbackContext ? t.question : t.context} returnFocus={contextTrigger} onClose={() => setContext(false)}><div className="drawer-heading"><h2>{feedbackContext ? t.question : t.access}</h2><button className="done-button" onClick={() => setContext(false)}>{t.done}</button></div>{contextSections}</Overlay>}
    <dialog ref={dialog} className="commands" aria-label={t.commands} onCancel={e => { if (isDocumentImeCancelBlocked()) { e.preventDefault(); return; } setCommands(false); }} onClose={e => { if (e.currentTarget.open) return; setCommands(false); const next = afterCommands.current; afterCommands.current = null; if (next) next(); else commandReturn()?.focus(); }} onClick={e => { if (e.target === e.currentTarget) setCommands(false); }}>{commands && <Suspense fallback={null}><ShellCommandPalette {...commandPaletteProps} onRun={runCommand} /></Suspense>}</dialog>
    {layoutGallery.open && (
      <Suspense fallback={null}>
        <LayoutGalleryDialog
          open={layoutGallery.open} initialTab={layoutGallery.tab} client={client} snapshot={snapshot}
          activeCompositionId={studioOpen && !isNewAgentWorkspace && !shownProcess ? shownId : null}
          installedExtensions={installedExtensions} currentTheme={{ preset: theme.preset, mode: theme.mode }}
          canManage={!link} onApplyTemplate={tpl => applyWorkspaceTemplate(tpl, false)}
          onCreateFromTemplate={tpl => applyWorkspaceTemplate(tpl, true)}
          onClose={() => setLayoutGallery(prev => ({ ...prev, open: false }))}
        />
      </Suspense>
    )}
    {themeStudioOpen && (
      <Suspense fallback={null}><ThemeStudioDialog open={themeStudioOpen} onClose={() => setThemeStudioOpen(false)} /></Suspense>
    )}
    <RemoveProjectDialog dialogRef={removeDialog} removing={removing} onCancel={() => setRemoving(null)} onConfirm={target => removeProject(target, true)} />
    <DisconnectConfirmDialog dialogRef={confirmDialog} onCancel={() => setConfirming(false)} onClose={() => { setConfirming(false); confirmReturn.current?.focus(); }} onConfirm={() => useLocalAccess(t.nowLocal)} />
  </div></StudioToolbarProvider></StudioCollabContext.Provider></StudioToolsContext.Provider></PanelContext.Provider></ShellContext.Provider></ExternalConversationsContext.Provider>;
}

// Keep layout animations available without loading the animation engine on the first render.
const motionFeatures = () => import('./ui/animation-features.js').then(module => module.default);
const appRoot = createRoot(document.getElementById('root')!);
function mount(initialLink: BrowserConnection | null, linkNotice?: string) {
  appRoot.render(<MotionConfig reducedMotion="user"><LazyMotion features={motionFeatures}><App initialLink={initialLink} linkNotice={linkNotice} /></LazyMotion></MotionConfig>);
}
void languageReady.then(() => {
  if (linkCode === null) mount(restoreSession());
  else {
    appRoot.render(<Loading text={getLanguage().t.pairing} />);
    BrowserClient.pair(location.origin, linkCode).then(next => {
      try { sessionStorage.setItem(sessionKey, JSON.stringify(next)); }
      catch { appRoot.render(<div className="empty-state compact" role="alert"><p>{getLanguage().t.storageFailed}</p></div>); return; }
      mount(next);
    }, e => mount(null, getLanguage().t.linkFailed + (accessEnded(e) ? '' : ' ' + humanError(e))));
  }
});
