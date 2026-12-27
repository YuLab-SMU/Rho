import { uiText } from './i18n/messages.js';
import './theme.css';
import './ui/ui.css';
import './themes.css';
import './plugins.css';
import './access.css';
import { lazy, useState, useMemo, useEffect, useRef, useCallback, Suspense } from 'react';
import { getLanguage, initLanguage, useLanguage } from './i18n/index.js';
import { initTheme, useTheme } from './theme.js';
import { initDesktop } from './desktop.js';
import { AnchoredPopover, easings, ActionButton } from './ui/index.js';
import { type BrowserConnection, BrowserClient, type BrowserProcessReport, type LocalAppSummary, type ProjectSummary, type SaveLocalAppInput, type WorkspaceSnapshot } from '../src/browser.js';
import { localConnection, readFailureText, type ReadFailure, type Phase, type Place, accessEnded, humanError, projectKey, address, type HashAddress, sessionKey, clock, validHashPages, restoreSession } from './shell-address.js';
import type { TextRequest } from './table-text.js';
import { type PanelDraft, PanelContext } from './studio-panel.js';
import type { FigureAsk, FigureTableDataset } from '@rho-workspace/plugin-figures/ui';
import { type AgentTab, storedAgentTab, storeAgentTab } from './agent-tab.js';
import { type FilePlacement, defaultWorkspace, draftAgentWorkspace, processComposition, processConversation, subscribeCustomNames, compositionName, customConversationTitle } from './canvas.js';
import type { Section, SourceRow, PlaceRow } from './project.js';
import { sourceLabels, fileIcon } from './project-files.js';
import { usePageNavigation, useShellWindows } from './shell-windows.js';
import type { RoutedAction } from './window-coordinator.js';
import type { CommandGroup, Command } from './commands.js';
import { type Prepared, askCell, savedForm, useLiveValues, saveForm } from '@rho-workspace/plugin-kernel/ui-light';
import { refreshKey } from '../src/observation.js';
import { reviewPath } from '../src/recorded-files.js';
import { projectName as name, Home, ProjectSheet } from './home.js';
import { isDocumentImeCancelBlocked } from './platform.js';
import { studioViewId } from './process-context.js';
import { type Language, addProjectNotebook, addNewNotebook, notebookNames, toolOn, canExplore, notebookOn, sessionViewOn } from './explore.js';
import { type SourceItem, useProjectFiles, sourceRowOrder, sourceItems } from './sources.js';
import { workSessions, workAgent } from '../src/external-work.js';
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
import { Loading, StudioEmpty, SidePanel, ResizableNav, Overlay } from './shell-layout.js';
import { useStudioCollab } from './shell-collab.js';
import { useCaptureExport, CaptureExportBar } from './shell-capture.js';
import { useProjectRemoval, RemoveProjectDialog, RemovedProjectBar } from './shell-project-remove.js';
import type { buildShellCommandGroups } from './shell-commands.js';
import { ConnectionContextSections, DisconnectConfirmDialog, SettingsToolsPopover, ShellNavigation, ShellTopbar } from './shell-chrome.js';
import { ClosedWorkspaceBar, CompanionWindowBar } from './shell-studio-bars.js';
import { useWorkspaceActions } from './shell-workspace-actions.js';
import { useProjectObservation, useShellChromeEffects } from './shell-observation.js';
import type { VisualPage } from '../src/visual/types.js';
import type { WorkspaceTemplateInput } from '../src/layout-template-model.js';
import type { LayoutGalleryTab } from './layout-gallery.js';
import { useVisualLensSync } from './visual-lens.js';
import { AnimatePresence, MotionConfig, LazyMotion } from 'motion/react';
import * as motion from 'motion/react-m';
import { createRoot } from 'react-dom/client';

const ReviewDrawer = lazy(() => import('./review-drawer.js').then(module => ({ default: module.ReviewDrawer })));
const TableText = lazy(() => import('./table-text.js').then(module => ({ default: module.TableText })));

initTheme();
initDesktop();
const languageReady = initLanguage();

const Workspace = lazy(() => import('./shell/workspace.js').then(module => ({ default: module.Workspace })));
const ProjectOverview = lazy(() => import('./overview.js').then(module => ({ default: module.ProjectOverview })));
const FilePreview = lazy(() => import('./preview.js').then(module => ({ default: module.FilePreview })));
const WorkGraph = lazy(() => import('./graph.js').then(module => ({ default: module.WorkGraph })));
const ConsolePage = lazy(() => import('./console.js').then(module => ({ default: module.ConsolePage })));
const NotebookPage = lazy(() => import('@rho-workspace/plugin-kernel/ui').then(({ NotebookPage: Page, PlacePopoverProvider }) => ({
  default: (props: Parameters<typeof Page>[0]) => <PlacePopoverProvider value={AnchoredPopover}><Page {...props} /></PlacePopoverProvider>,
})));
const FormSwitch = lazy(() => import('@rho-workspace/plugin-kernel/ui').then(module => ({ default: module.FormSwitch })));
const AgentConversation = lazy(() => import('./conversation.js').then(module => ({ default: module.AgentConversation })));
const NotesPanel = lazy(() => import('./project-notes.js').then(module => ({ default: module.NotesPanel })));
const ShellCommandPalette = lazy(() => import('./shell-commands.js').then(module => ({ default: module.ShellCommandPalette })));
const PluginCatalog = lazy(() => import('./plugins.js').then(module => ({ default: module.PluginCatalog })));
const AgentRequest = lazy(() => import('./agents.js').then(module => ({ default: module.AgentRequest })));
const ProjectSkillsPage = lazy(() => import('./project-skills.js').then(module => ({ default: module.SkillsPage })));
const RhoSkillsPage = lazy(() => import('./skills.js').then(module => ({ default: module.RhoSkillsPage })));
const McpPage = lazy(() => import('./mcp-manage.js').then(module => ({ default: module.McpPage })));
const ThemeStudioDialog = lazy(() => import('./theme-studio.js').then(module => ({ default: module.ThemeStudioDialog })));
const ProcessStudio = lazy(() => import('./studio-process.js').then(module => ({ default: module.ProcessStudio })));
const ProcessesPage = lazy(() => import('./processes.js').then(module => ({ default: module.ProcessesPage })));
const PageAdd = lazy(() => import('./page-add.js').then(module => ({ default: module.PageAdd })));
const StudioAgentsBar = lazy(() => import('./studio-agents-bar.js').then(module => ({ default: module.StudioAgentsBar })));
const LayoutGalleryDialog = lazy(() => import('./layout-gallery.js').then(module => ({ default: module.LayoutGalleryDialog })));
const StudioStarterEmpty = lazy(() => import('./layout-starter.js').then(module => ({ default: module.StudioStarterEmpty })));
const StudioLayoutTemplateMenu = lazy(() => import('./layout-menu-section.js').then(module => ({ default: module.StudioLayoutTemplateMenu })));
const AppView = lazy(() => import('./app-view.js').then(module => ({ default: module.AppView })));
const LocalAppDialog = lazy(() => import('./app-dialog.js').then(module => ({ default: module.LocalAppDialog })));
// Opening this page on this machine is the access: the service answers a same-origin request as
// the local person, so there is no link, code or credential to carry. A narrower, expiring link
// stays available for a shared or subfolder-scoped tab; only then does the fragment hold a code,
// which no request or Referer carries.
const linked = new URLSearchParams(location.hash.slice(1)), linkCode = linked.get('pair');
if (linkCode !== null) { linked.delete('pair'); history.replaceState(null, '', location.pathname + location.search + (linked.size ? '#' + linked.toString() : '')); }
function App({ initialLink, linkNotice }: { initialLink: BrowserConnection | null; linkNotice?: string }) {
  const { t } = useLanguage();
  // The narrowed link this tab uses, if any. Without one the tab is simply the local person.
  const [link, setLink] = useState(initialLink);
  const connection = link ?? localConnection;
  const client = useMemo(() => new BrowserClient(connection), [link]);
  // A link that could not be used is said once, without taking this machine's access away.
  // Project-scoped notices bind to the project that triggered them so switching projects never leaks errors.
  const [noticeEntry, setNoticeEntry] = useState<{ projectId: string | null; text: string; action?: { label: string; run: () => void } } | null>(() =>
    linkNotice ? { projectId: null, text: linkNotice } : null,
  );
  const setNotice = (next: string | ((prev: string) => string), scope: 'project' | 'global' | string = 'project', action?: { label: string; run: () => void }) => {
    setNoticeEntry(prev => {
      const value = typeof next === 'function' ? next(prev?.text ?? '') : next;
      if (!value) return null;
      const projectId = scope === 'global' ? null : scope === 'project' ? (current.current?.id ?? null) : scope;
      return { projectId, text: value, action };
    });
  };
  const [screen, setScreen] = useState<'home' | 'project' | 'plugins' | 'processes'>('home');
  const [processSummary, setProcessSummary] = useState<BrowserProcessReport['summary'] | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  // The panel beside the work holds one thing at a time: Agent conversation, project notes,
  // or contextual review notes. Opening one puts the other away; closing never loses work.
  const [side, setSide] = useState<'agent' | 'notes' | 'review' | null>(null);
  const agentOpen = side === 'agent', notesOpen = side === 'notes', reviewOpen = side === 'review';
  const setAgentOpen = (next: boolean | ((open: boolean) => boolean)) => setSide(now => (typeof next === 'function' ? next(now === 'agent') : next) ? 'agent' : now === 'agent' ? null : now);
  const showNotes = (open: boolean) => setSide(now => open ? 'notes' : now === 'notes' ? null : now);
  const showReview = (open: boolean) => setSide(now => open ? 'review' : now === 'review' ? null : now);
  const [tableText, setTableText] = useState<(TextRequest & { projectId: string }) | null>(null);
  const [panelDraft, setPanelDraft] = useState<PanelDraft | null>(null);
  // Marks the person selected in a figure go with the next message.
  const [figureAsk, setFigureAsk] = useState<FigureAsk | null>(null);
  const [agentQuestion, setAgentQuestion] = useState<{ projectId: string; message: string } | null>(null);
  useEffect(() => { setFigureAsk(null); setPanelDraft(null); setTableText(null); setAgentQuestion(null); }, [project?.id]);
  const [selectedConversation, setSelectedConversation] = useState<string | null>(null);
  // The conversation the Agent panel shows, which the sidebar marks among the tasks; and which of
  // the Agent page's two lists shows, each of which has a row of its own in the sidebar.
  const [panelConversation, setPanelConversation] = useState<string | null>(null);
  const [agentTab, setAgentTab] = useState<AgentTab>(storedAgentTab);
  // An open workspace can contribute recorded activity to the optional inspector.
  const [agentSlot, setAgentSlot] = useState<HTMLElement | null>(null);
  const [phase, setPhase] = useState<Phase>('connecting');
  const [readAt, setReadAt] = useState<Date | null>(null), [offlineAt, setOfflineAt] = useState<Date | null>(null);
  const [error, setError] = useState<ReadFailure>(null), [projectLoadError, setProjectLoadError] = useState<ReadFailure>(null);
  const [homeFocus, setHomeFocus] = useState(false), [createProjectOpen, setCreateProjectOpen] = useState(false), [pickingProjectFolder, setPickingProjectFolder] = useState(false), [mainFocus, setMainFocus] = useState(false);
  const [themeStudioOpen, setThemeStudioOpen] = useState(false);
  const createProjectReturn = useRef<HTMLElement | null>(null);
  const { pinnedIds, togglePin } = usePinnedProjects();
  const [projectsCollapsed, toggleProjectsCollapsed] = useProjectsCollapsed();
  const [railExpanded, toggleRailExpanded] = useProjectRailExpanded();
  const [installedExtensions, setInstalledExtensions] = useState<Array<{ id: string; title: string; enabled: boolean }>>([]);
  const [localApps, setLocalApps] = useState<LocalAppSummary[]>([]);
  const [activeAppId, setActiveAppId] = useState<string | null>(null);
  const [openingAppId, setOpeningAppId] = useState<string | null>(null);
  const [stoppingAppId, setStoppingAppId] = useState<string | null>(null);
  const [appDialog, setAppDialog] = useState<{ open: boolean; editing: LocalAppSummary | null; saving: boolean; error: string }>({ open: false, editing: null, saving: false, error: '' });
  const prevAppRef = useRef<{ section: Section; appId: string | null }>({ section: 'overview', appId: null });
  const [compositionId, setCompositionId] = useState(''), [openView, setOpenView] = useState<string | FilePlacement>(''), [openFollowed, setOpenFollowed] = useState(false), [overview, setOverview] = useState(false), [section, setSection] = useState<Section>('overview');
  // About from a view opens that plugin and offers the way back to the project.
  const [pluginId, setPluginId] = useState(''), [pluginReturn, setPluginReturn] = useState(false);
  const [graphResource,setGraphResource]=useState<{id:string;version:string}|null>(null);
  const [graphPath, setGraphPath] = useState<{ path: string; seq: number } | null>(null);
  const [reviewId, setReviewId] = useState(''), [reviewAnchor,setReviewAnchor] = useState<any>(null);
  const [context, setContext] = useState(false), [navigation, setNavigation] = useState(true);
  const [feedbackContext, setFeedbackContext] = useState(false);
  const [category, setCategory] = useState<SourceRow>('data'), [filesFilter, setLocalFilter] = useState<'all' | SourceRow>('all'), [addingSource, setAddingSource] = useState(false);
  // The file shown in place from Sources, by its kind and its key in that kind's list.
  const [shownFile, setShownFile] = useState<{ row: SourceRow; key: string } | null>(null);
  const places = useRef(new Map<string, Place>());
  // Following: what the Agent reads and changes opens in the workspace the person shares with
  // it and is brought forward there. It starts when the person sends a message here or asks to
  // follow, and stops when they go somewhere else themselves. The Graph follows the same turn.
  const [following, setFollowing] = useState(false);
  const [consoleTurn, setConsoleTurn] = useState<string | null>(null);
  const followTarget = useRef(defaultWorkspace);
  // A conversation's Studio replays its work from one moment, which its conversation in the Agent
  // panel shows too; null is now. A moment is shown to the second, so it holds all of that second:
  // a write and the version kept from it land together. The steps of the work sit in the Studio bar.
  const [replay, setReplay] = useState<{ at: number | null; playing: boolean; speed: number }>({ at: null, playing: false, speed: 1 });
  const seekStudio = useCallback((at: number | null) => setReplay(r => ({ ...r, at: at === null ? null : Math.floor(at / 1000) * 1000 + 999 })), []);
  const stopFollowing = useCallback(() => setFollowing(false), []);
  const [replayTimeline, setReplayTimeline] = useState(false);
  const pendingReplayAt = useRef<{ process: string; at: number } | null>(null);
  const {
    chrome, companionChrome, stageChrome, companionWindowId, companionViews, windowCoordinatorRef,
    companionOpenBtnRef, companionMenuOpen, setCompanionMenuOpen, windowLayoutKey, setWindowLayoutKey,
    deepLinkFocus, setDeepLinkFocus, applyWindow, exitCompanionWindow,
  } = useShellWindows();
  const appContentRef = useRef<HTMLDivElement>(null);
  const [appContentWidth, setAppContentWidth] = useState(0);
  useEffect(() => {
    const el = appContentRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let published = 0;
    const measure = () => {
      const next = Math.round(el.clientWidth);
      if (next === published) return;
      published = next;
      setAppContentWidth(next);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);
  // The layout commands the workspace offers for its focused view.
  const [layoutCommands, setLayoutCommands] = useState<CommandGroup | null>(null);
  // Code waiting for a Notebook's line, kept while the person moves to the page it opens on.
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [notebookForm, setNotebookForm] = useState(savedForm);
  // A view may place its own section (for example Changes) at the top of the context panel.
  const [contextSlot, setContextSlot] = useState<HTMLDivElement | null>(null);
  const [reconnect, setReconnect] = useState(0), [commands, setCommands] = useState(false), [confirming, setConfirming] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null), commandTrigger = useRef<HTMLButtonElement>(null);
  const confirmDialog = useRef<HTMLDialogElement>(null), disconnectTrigger = useRef<HTMLButtonElement>(null), confirmReturn = useRef<HTMLElement | null>(null);
  const navigationTrigger = useRef<HTMLButtonElement>(null), contextTrigger = useRef<HTMLButtonElement>(null);
  const agentTrigger = useRef<HTMLButtonElement>(null), notesTrigger = useRef<HTMLButtonElement>(null), reviewTrigger = useRef<HTMLButtonElement>(null);
  // Closing the Agent panel returns focus to the button that shows it, at the end of the tabs' bar.
  const agentReturn = () => agentTrigger.current?.focus();

  // Elements behind the open palette are inert, so a command that moves focus waits for it to close.
  const afterCommands = useRef<(() => void) | null>(null);
  // A file or session view can finish opening after a later navigation. Keep its placement in
  // Studio without pulling the person back from the destination they chose.
  const fileNavigation = useRef(0);
  const current = useRef(project); current.current = project;
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 767px)').matches);
  function live() { setPhase('live'); setReadAt(new Date()); setOfflineAt(null); }
  function lost(e: unknown) {
    // A subscription can outlive the language chosen when it started.
    if (accessEnded(e)) { useLocalAccess(getLanguage().t.linkInvalid); return; }
    setPhase('offline'); setOfflineAt(at => at ?? new Date()); setError({ cause: e });
  }
  function chooseProject(next: ProjectSummary, restoreLayout = false, updateAddress = true) {
    fileNavigation.current++;
    if (next.id !== project?.id) {
      setSnapshot(null); setProjectLoadError(null); setFilesFilter('all'); setCompositionId(''); setPluginId(''); setFollowing(false);
      setNoticeEntry(n => (n && n.projectId === null ? n : null));
    }
    // The project opens on its own question, not on whichever layout was last open:
    // a person arriving should see what the work is and where it stands.
    if (!restoreLayout) sessionStorage.removeItem('rho.layout.v1:' + connection?.principalId + ':' + next.id);
    const retainedLayout = restoreLayout ? sessionStorage.getItem('rho.layout.v1:' + connection?.principalId + ':' + next.id) : null;
    setReviewId(''); setReviewAnchor(null); setSection('overview'); setOverview(!retainedLayout); if (retainedLayout) setCompositionId(retainedLayout); setPluginReturn(false);
    sessionStorage.setItem(projectKey, next.id); setProject(next); setScreen('project');
    if (updateAddress) address(next.id);
    if (matchMedia('(max-width: 767px)').matches) setNavigation(false);
  }
  function applyAddress(target: HashAddress, list: ProjectSummary[], initial: boolean) {
    fileNavigation.current++;
    applyWindow(target);
    if (target.page === 'processes' && !link) {
      setFollowing(false);
      setScreen('processes');
      if (initial) live();
      return;
    }
    const chosen = list.find(p => p.id === (target.project ?? (initial ? sessionStorage.getItem(projectKey) : current.current?.id)));
    if (!chosen) {
      if (initial && target.project && !current.current) { setNotice(getLanguage().t.noProjectAccess, 'global'); live(); }
      else if (initial && !current.current) live();
      return;
    }
    const explicit = !!(target.page || target.workspace || target.panel || target.replayAt !== null || target.view || target.note || target.lines);
    if (!current.current || current.current.id !== chosen.id) {
      chooseProject(chosen, !explicit, !target.project);
    }
    setDeepLinkFocus({ view: target.view, note: target.note, lines: target.lines });
    if (target.workspace) {
      setCompositionId(target.workspace); setOpenView(target.view ?? ''); setOpenFollowed(false); setOverview(false); setScreen('project');
    } else if (target.page === 'studio') {
      const nextComp = target.conversation ? processComposition(target.conversation) : defaultWorkspace;
      setCompositionId(nextComp); setOpenView(target.view ?? ''); setOpenFollowed(false); setOverview(false); setScreen('project');
    } else if (target.page === 'plugins') {
      setScreen('plugins');
    } else if (target.page === 'review') {
      // Review is a contextual side drawer over the workspace, never a separate room.
      setScreen('project');
      setSide('review');
    } else if (target.page) {
      setOverview(true); setScreen('project'); setSection(target.page as Section);
    } else if (target.view) {
      setOpenView(target.view);
    }
    if (target.conversation && !link) {
      setSelectedConversation(target.conversation);
      if (target.panel === null && !target.workspace && target.page !== 'studio') setAgentOpen(true);
    }
    if (target.panel === 'none') setSide(null);
    else if (target.panel === 'agent') setSide('agent');
    else if (target.panel === 'notes' && !link) setSide('notes');
    if (target.replayAt !== null) {
      setReplayTimeline(true);
      if (target.conversation && !target.workspace) pendingReplayAt.current = { process: target.conversation, at: target.replayAt };
      setReplay(r => ({ ...r, at: target.replayAt, playing: false }));
    } else if (!initial && target.page === 'studio') {
      pendingReplayAt.current = null;
      setReplay(r => ({ ...r, at: null, playing: false }));
    }
  }
  const projectsRef = useRef<ProjectSummary[]>(projects); projectsRef.current = projects;
  const layoutOpen = screen === 'project' && !overview;
  useShellChromeEffects({
    connection, confirming, commands, context, side, agentOpen, notesOpen, reviewOpen, narrow, navigation, layoutOpen,
    dialog, confirmDialog, contextTrigger, agentReturn, notesTrigger, reviewTrigger, navigationTrigger,
    setCommands, setPhase, setOfflineAt, setError, setNarrow, setNavigation, setContext, setAgentOpen, showNotes, showReview,
  });
  // The sheet leaves with the home page; once it is gone, focus moves to the project instead of the document body.
  useEffect(() => { if (mainFocus) { setMainFocus(false); document.getElementById('main')?.focus(); } }, [mainFocus]);
  function command(run: () => void) { setCommands(false); run(); }
  function runCommand(next: Command) { command(next.run); }
  // The Commands button is in the sidebar; with the sidebar away, the palette and its confirmations return to the navigation button.
  const commandReturn = () => (narrow || !navigation ? navigationTrigger : commandTrigger).current;
  function reread() { setError(null); setReconnect(v => v + 1); }
  // A browser can remain offline longer than the bounded stream retries.
  // The online event reopens observation only, using the current tab's grant.
  useEffect(() => {
    if (phase !== 'offline') return;
    window.addEventListener('online', reread, { once: true });
    return () => window.removeEventListener('online', reread);
  }, [phase]);
  // Disconnecting forgets this tab's credential only; server authorization, projects and work are unchanged.
  function askDisconnect(trigger: HTMLElement | null) { confirmReturn.current = trigger; setCommands(false); setConfirming(true); }
  function opened(next: ProjectSummary) {
    setCreateProjectOpen(false);
    setProjects(list => list.some(p => p.id === next.id) ? list : [...list, next]); chooseProject(next); setMainFocus(true);
  }
  function openCreateProject(from: HTMLElement | null = null) {
    createProjectReturn.current = from ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setCreateProjectOpen(true);
    if (narrow) setNavigation(false);
  }
  async function openProjectFolder() {
    if (pickingProjectFolder) return;
    setPickingProjectFolder(true);
    try {
      const result = await client.call('project.pick', {}, new AbortController().signal);
      if (result.project) opened(result.project);
    } catch (e) {
      const err = (e as { error?: { kind?: string; message?: string } }).error;
      if (err?.kind === 'unauthorized') useLocalAccess(getLanguage().t.accessEnded);
      else setNotice(err?.message ?? getLanguage().t.chooseFailed, 'global');
    } finally {
      setPickingProjectFolder(false);
    }
  }
  function openProjectSettings(target: ProjectSummary) {
    if (target.id !== project?.id || screen === 'home' || screen === 'processes') {
      remember();
      chooseProject(target);
    }
    showSection('settings');
  }
  function openProjectNewConversation(target: ProjectSummary) {
    if (target.id !== project?.id || screen === 'home' || screen === 'processes') {
      switchProject(target);
    }
    startNewAgentWorkspace();
  }
  async function revealProject(target: ProjectSummary) {
    if (link) return;
    try {
      await client.call('project.reveal', { projectId: target.id });
    } catch (e) {
      const err = (e as { error?: { kind?: string; message?: string } }).error;
      if (err?.kind === 'unauthorized') useLocalAccess(getLanguage().t.accessEnded);
      else setNotice(err?.message ?? uiText("Could not reveal this folder in the file manager."), 'global');
    }
  }
  // Opening a layout may name the view to bring forward: from the project page a
  // person picks an artifact, not a tab.
  // A view brought while following only changes what is shown; one the person opens is held.
  function place(id: string, view?: string | FilePlacement, followed = false) {
    fileNavigation.current++;
    if (project && id !== draftAgentWorkspace) {
      sessionStorage.removeItem('rho.review.open:' + connection?.principalId + ':' + project.id);
      sessionStorage.setItem('rho.layout.v1:' + connection?.principalId + ':' + project.id, id);
      sessionStorage.setItem(studioKey(project.id), id);
      if (!processConversation(id)) sessionStorage.setItem(workspaceKey(project.id), id);
    }
    setCompositionId(id); setOpenView(view ?? ''); setOpenFollowed(followed); setOverview(false); setScreen('project');
  }
  // A workspace the person opens is their choice; following goes on only in the one it follows into.
  function layout(id: string, view?: string | FilePlacement) { if (id !== followTarget.current) setFollowing(false); place(id, view); }
  // The workspace the person and the Agent share in this tab: the one on screen, the one last
  // open here, the first, or a new one.
  // A conversation's Studio is the work's, not a place files are opened into.
  const workspaceKey = (projectId: string) => 'rho.workspace.v1:' + connection?.principalId + ':' + projectId;
  const studioKey = (projectId: string) => 'rho.studio.v1:' + connection?.principalId + ':' + projectId;
  function sharedWorkspace() {
    const here = composition?.compositionId ?? compositionId;
    if (screen === 'project' && !overview && here && here !== draftAgentWorkspace && !processConversation(here)) return here;
    const list = (snapshot?.compositions ?? []).filter(c => !processConversation(c.compositionId)), kept = project ? sessionStorage.getItem(workspaceKey(project.id)) : null;
    return list.find(c => c.compositionId === kept)?.compositionId ?? list[0]?.compositionId ?? defaultWorkspace;
  }
  // Opening the workspace resumes the work on screen. Opening a loose file
  // still uses sharedWorkspace(), so it cannot alter a conversation's layout.
  function openWorkspace(inspection?: { conversationId: string; path?: string }) {
    const conversations = shownConversations();
    const selected = selectedConversation ?? (agentOpen ? panelConversation : null);
    const last = compositionId || (project && sessionStorage.getItem(studioKey(project.id)));
    const kept = last && processConversation(last);
    const conversation = [inspection?.conversationId, selected, kept].find(id => id && conversations.some(c => c.conversationId === id));
    const manual = snapshot?.compositions.filter(c => !processConversation(c.compositionId) && c.views.length);
    const page = manual?.find(c => c.compositionId === last) ?? manual?.[0];
    const target = conversation ?? (!page && conversations[0]?.conversationId);
    if (target && project) {
      address(project.id, target, {});
      const view = inspection?.conversationId === target && inspection.path ? studioViewId(inspection.path) : undefined;
      if (agentOpen && target !== selected) setSelectedConversation(target);
      layout(processComposition(target), view);
    } else layout(page?.compositionId ?? sharedWorkspace());
  }
  function showOverview() { fileNavigation.current++; if (project) sessionStorage.removeItem('rho.review.open:' + connection?.principalId + ':' + project.id); setFollowing(false); setSection('overview'); if (project) sessionStorage.removeItem('rho.layout.v1:' + connection?.principalId + ':' + project.id); setOverview(true); setScreen('project'); }
  // The Agent page on one of its lists: every conversation, or the Agents themselves.
  function showAgentPage(tab: AgentTab) { setAgentTab(tab); storeAgentTab(tab); showSection('agent'); }
  function showSection(next: Section) {
    if (next === 'review') { reviewNavigation.current(undefined, undefined); return; }
    showOverview();
    setScreen('project');
    setSection(next);
  }
  // The Graph keeps following the Agent's turn; the workspace keeps receiving its files.
  function showGraph() { setGraphResource(null); setGraphPath(null); const was = following; showSection('graph'); if (was) setFollowing(true); }
  function showFileHistory(path: string) { setGraphResource(null); setGraphPath(prev => ({ path, seq: (prev?.seq ?? 0) + 1 })); showSection('graph'); }
  // The Console, opened at one message's commands when a board asks for them.
  // The Console, the Notebook, the folders, a kind of file and a file itself are views of the
  // person's workspace in Studio, put there or brought forward. A tab that may not arrange a
  // workspace keeps the pages they had before.
  function showConsole(turn?: string) { setConsoleTurn(turn ?? null); if (arrangeable) toolOnPage(sharedWorkspace(), 'console'); else showSection('console'); }
  function showNotebook(notebook?: string | null, language?: Language, cellId?: string) {
    if (!arrangeable || !sessions || !snapshot) {
      if (cellId) askCell(cellId);
      showSection('notebook'); return;
    }
    const page = sharedWorkspace();
    if (notebook === undefined) { notebookOnPage(page); return; }
    // An Overview cell opens the notebook that actually ran it, including the Project notebook.
    const put = notebook === null ? addProjectNotebook(client!, snapshot.project.id, page)
      : addNewNotebook(client!, snapshot.project.id, page, undefined, { notebook, title: notebookNames(snapshot.compositions)[notebook] });
    put.then(id => {
      if (shellNow.current.snapshot?.project.id !== snapshot.project.id) return;
      if (cellId) askCell(cellId, { projectId: snapshot.project.id, viewId: id });
      const destination = { compositionId: page, viewId: id, existing: true, sessionNotebook: notebook, sessionLanguage: language };
      layout(page, destination);
      if (cellId) address(snapshot.project.id, shownProcess, { workspace: page, view: id, panel: side === 'agent' || side === 'notes' ? side : 'none' });
    }, error => setNotice((uiText("The Notebook could not be opened.") + " ") + (error instanceof Error ? error.message : '')));
  }
  function setFilesFilter(next: 'all' | SourceRow) { remote.select(); setLocalFilter(next); }
  function showRemoteFiles(placeId: string, file?: string) {
    setLocalFilter('all');
    remote.select(placeId, file);
    toolOnPage(sharedWorkspace(), 'files');
  }
  function showFiles() { setFilesFilter('all'); if (arrangeable) toolOnPage(sharedWorkspace(), 'files'); else showSection('files'); }
  function showVariables() { if (arrangeable && sessions) sessionViewOnPage(sharedWorkspace(), 'variables'); else showSection('notebook'); }
  function showSources(next: SourceRow) { if (arrangeable) { setFilesFilter(next); toolOnPage(sharedWorkspace(), 'files'); } else { setCategory(next); showSection('sources'); } }
  function showFile(row: SourceRow, item: SourceItem) { if (arrangeable) openIn(sharedWorkspace(), item.resource ?? item.path); else { setShownFile({ row, key: item.key }); setCategory(row); showSection('file'); } }
  // A place named by a page or the sidebar.
  function go(next: Section) { if (next === 'graph') showGraph(); else if (next === 'agent') showAgentPage('conversations'); else if (next === 'files') showFiles(); else if (next === 'notebook') showNotebook(); else if (next === 'console') showConsole(); else showSection(next); }
  // A file the Agent named: in the workspace, or for a tab that may not arrange one, in place among its kind.
  function showPath(path: string) {
    if (arrangeable) { openIn(sharedWorkspace(), path); return; }
    for (const row of ['results', 'data', 'code', 'notes'] as const) {
      const item = sources?.[row].find(entry => entry.path === path);
      if (item) { showFile(row, item); return; }
    }
    openIn(sharedWorkspace(), path);
  }
  useEffect(() => setPrepared(null), [project?.id]);
  // The person's own pages can be made and arranged when this tab may write layouts.
  const arrangeable = !!snapshot?.catalog.operations.some(o => o.method === 'composition.apply' && o.authorized && o.state === 'available');
  // The live sessions can be worked in from this tab.
  const sessions = !!snapshot && snapshot.catalog.plugins.some(p => p.id === 'kernel') && canExplore(snapshot);
  const [, bumpCustomNames] = useState(0);
  useEffect(() => subscribeCustomNames(project?.id, () => bumpCustomNames(n => n + 1)), [project?.id]);
  const [chatSkillInsert, setChatSkillInsert] = useState<{ name: string; seq: number } | null>(null);
  function useSkillInChat(skillName: string) {
    setChatSkillInsert(prev => ({ name: skillName, seq: (prev?.seq ?? 0) + 1 }));
    setAgentOpen(true);
    setContext(false);
  }
  const {
    removing, setRemoving, removedProject, setRemovedProject, removeDialog, removeProject, restoreProject,
  } = useProjectRemoval({ client, currentProjectRef: current, placesRef: places, setProjects, setNotice, leaveProject });
  // The project on screen is gone from the list: this tab returns to the projects.
  function leaveProject() { sessionStorage.removeItem(projectKey); setProject(null); setSnapshot(null); setFollowing(false); setSide(null); setScreen('home'); setHomeFocus(true); address(); }
  // A project file a view links to: in Studio it opens in the workspace on screen, elsewhere in place.
  function openLinked(path: string) {
    const here = studioOpen ? composition?.compositionId ?? compositionId : '';
    if (here && here !== draftAgentWorkspace && !processConversation(here)) openIn(here, path); else showPath(path);
  }
  // The Agent panel, ready for a new conversation or showing the one chosen.
  function talk(conversationId = 'new') { setSelectedConversation(conversationId); setAgentOpen(true); setContext(false); }
  // Starting a brand-new Agent workspace switches Studio immediately onto a fresh draft stage
  // beside the new conversation composer instead of leaving an older conversation's canvas on screen.
  function startNewAgentWorkspace() {
    layout(draftAgentWorkspace);
    talk('new');
  }
  // Studio opens on the work going on now, else the tab last open here, else the person's active
  // workspace if it has views, else the newest conversation's, else the person's own workspace.
  function studio() {
    const conversations = shownConversations(), kept = project ? sessionStorage.getItem(studioKey(project.id)) : null;
    if (agentNow?.running && conversations.some(c => c.conversationId === agentNow.conversationId)) { follow(agentNow.conversationId, true); return; }
    const keptConversation = kept && processConversation(kept);
    const keptHere = kept && (keptConversation ? conversations.some(c => c.conversationId === keptConversation) : snapshot?.compositions.some(c => c.compositionId === kept));
    const activeWs = snapshot?.compositions.find(c => !processConversation(c.compositionId) && c.views.length > 0);
    showProcess(keptHere ? kept! : activeWs ? activeWs.compositionId : conversations[0] ? processComposition(conversations[0].conversationId) : sharedWorkspace());
  }
  // A conversation's Studio, with that conversation beside it in the Agent panel. While the panel
  // shows the notes it keeps them, at this session's section, and the conversation waits behind Agent.
  function showProcess(id: string) {
    const conversationId = processConversation(id);
    layout(id);
    // Keep an explicit sidebar choice across reloads, even when a connector
    // originally opened a particular workspace with its side panel hidden.
    if (project) {
      const panel: HashAddress['panel'] = conversationId && !narrow && !notesOpen ? 'agent' : side === 'agent' || side === 'notes' ? side : 'none';
      address(project.id, conversationId ?? (agentOpen ? panelConversation : null), { workspace: conversationId ? undefined : id, panel });
    }
    if (conversationId && !narrow) { setSelectedConversation(conversationId); if (!notesOpen) setAgentOpen(true); setContext(false); }
  }
  // Following shows the work as it happens: in Studio, in that conversation's own Studio; from
  // the Overview the answer fills in on its board; from the Graph or the Console it stays there.
  function follow(conversationId = agentNow?.conversationId, toStudio = studioOpen) {
    if (toStudio && conversationId) {
      const id = processComposition(conversationId);
      followTarget.current = id; place(id, undefined, true); setFollowing(true);
      return;
    }
    followTarget.current = sharedWorkspace();
    if (!(screen === 'project' && overview && (section === 'graph' || section === 'console' || section === 'notebook'))) showOverview();
    setFollowing(true);
  }
  // The conversations shown as Studios, newest first; those moved to the trash are left out.
  function shownConversations() {
    return workSessions(snapshot?.conversations ?? [], externalConversations.sessions).map(s => ({ conversationId: s.id, title: s.title, agent: s.agent, originAgent: s.origin?.producer ? workAgent(s.origin.producer) : null, lastAt: s.lastAt, state: s.state }));
  }
  function plugins() { setFollowing(false); setPluginId(''); setPluginReturn(false); setScreen('plugins'); }
  function openProcesses() { remember(); setFollowing(false); setScreen('processes'); setMainFocus(true); }
  function about(id: string) { setPluginId(id); setPluginReturn(true); setScreen('plugins'); }
  function goHome() { remember(); setFollowing(false); setScreen('home'); setHomeFocus(true); address(); }
  function remember() { if (project && (screen === 'project' || screen === 'plugins')) places.current.set(project.id, { screen, overview, section, category, shownFile, compositionId, pluginId }); }
  // Switching between projects keeps each one where the person left it in this tab; choosing a
  // project from the list still opens it on its Overview.
  function switchProject(next: ProjectSummary) {
    if (next.id === project?.id && screen !== 'home' && screen !== 'processes') return;
    remember();
    const kept = places.current.get(next.id);
    chooseProject(next);
    if (!kept) return;
    setScreen(kept.screen); setOverview(kept.overview); setSection(kept.section); setCategory(kept.category); setShownFile(kept.shownFile); setPluginId(kept.pluginId);
    if (!kept.overview) setCompositionId(kept.compositionId);
  }
  async function addSource() {
    if (!project) return;
    setAddingSource(true);
    try { const result = await client.call('project.source.add', { projectId: project.id }, new AbortController().signal); if (result.project) { setProject(result.project); setProjects(list => list.map(p => p.id === result.project!.id ? result.project! : p)); files.refresh(); } }
    catch (e) { setNotice(e instanceof Error ? e.message : getLanguage().t.folderAddError); }
    finally { setAddingSource(false); }
  }
  // A choice in the drawer closes it; focus returns to the navigation button unless the choice moves it.
  const pick = (run: () => void) => () => { run(); if (narrow) setNavigation(false); };
  // Leaving a link keeps the page: the same person at the same machine keeps reading the same
  // folders. Only the tab's credential is forgotten, and nothing is resubmitted.
  function useLocalAccess(message = '') {
    sessionStorage.removeItem(sessionKey); confirmReturn.current = null;
    setLink(null); setNotice(message, 'global'); setConfirming(false); setError(null); setReconnect(v => v + 1);
  }
  // The workspace followed into may be asked for before its first view exists; Studio then shows it empty.
  const composition = overview || compositionId === draftAgentWorkspace ? undefined : snapshot?.compositions.find(c => c.compositionId === compositionId) ?? (compositionId === followTarget.current || compositionId === defaultWorkspace || processConversation(compositionId) ? undefined : snapshot?.compositions.find(c => !processConversation(c.compositionId)));
  const studioOpen = screen === 'project' && !overview;
  const isNewAgentWorkspace = studioOpen && compositionId === draftAgentWorkspace;
  const shownId = composition?.compositionId ?? compositionId, shownProcess = studioOpen ? processConversation(shownId) : null;
  // Another Studio starts at now unless an explicit replayAt hash parameter targeted it.
  useEffect(() => {
    const pending = pendingReplayAt.current;
    if (pending && shownProcess === pending.process) {
      pendingReplayAt.current = null;
      setReplay(r => ({ ...r, at: pending.at, playing: false }));
      return;
    }
    setReplay(r => ({ ...r, at: null, playing: false }));
  }, [shownProcess]);
  const files = useProjectFiles(client, project && screen !== 'home' ? project.id : undefined, refreshKey(snapshot, 'project.files.changed', 'project.sources.changed', 'external'),
    !!shownProcess && !!snapshot?.conversations?.some(c => c.conversationId === shownProcess && c.state === 'running'), snapshot?.activity.cursor);
  useProjectObservation({
    client, link, project, projectsRef, snapshot, screen, reconnect, filesReadAt: files.readAt, files: files.files,
    applyAddress, setProjects, setProject, setSnapshot, setPhase, setProjectLoadError, setInstalledExtensions,
    setNotice, live, lost, leaveProject,
  });
  // The live sessions' values have a place in Sources wherever this tab may read the sessions.
  const readsValues = !!snapshot?.catalog.operations.some(o => o.method === 'kernel.read' && o.state === 'available' && o.authorized);
  const values = useLiveValues(client, project && screen !== 'home' ? project.id : undefined, refreshKey(snapshot, 'kernel.changed'), readsValues);
  const externalConversations = useExternalConversations(client, !link && project && snapshot?.project.id === project.id ? project.id : null);
  const activeSnapshot = project && snapshot?.project.id === project.id ? snapshot : null;
  const remote = useServerSources(client, activeSnapshot, arrangeable && screen === 'project', connection.principalId === 'browser:local');
  const agentSessions = useAgentSessionsNow(client, activeSnapshot, externalConversations.sessions);
  const agentNow = agentSessions.primary;
  const connectSummary = useConnectSummary(activeSnapshot, externalConversations.sessions);
  const { studioAgents, studioCollab, presences } = useStudioCollab({
    client,
    link,
    connection,
    project,
    currentProjectRef: current,
    snapshot,
    activeSnapshot,
    composition,
    connectSummary,
    agentSessions,
    panelConversation,
    setNotice,
    setSelectedConversation,
    setAgentOpen,
    setContext,
    showPath,
  });
  // Existing notes also supply the handoff on Overview, even before the first conversation.
  const notesWanted = !!project && snapshot?.project.id === project.id && !link &&
    ((snapshot.conversations?.length ?? 0) > 0 || externalConversations.sessions.length > 0 ||
      notesOpen || files.files.some(f => f.path === projectNotesPath));
  const notes = useProjectNotes(client, notesWanted ? snapshot : null, files, connection.principalId);
  // A session is titled by a person's own rename, else its section of the notes, else its Agent, else its first message.
  const sessionTitle = (c: { conversationId: string; agentTitle?: string | null; title: string }) => customConversationTitle(project?.id, c.conversationId) || notes.titles.get(c.conversationId) || c.agentTitle || c.title || uiText("Conversation");
  const folder = { root: connection.root, label: connection.rootLabel ?? connection.root ?? '' };
  useEffect(() => {
    if (link || phase !== 'live' || chrome === 'stage') return;
    let cancelled = false;
    void client.processes().then(r => { if (!cancelled) setProcessSummary(r.summary); }, () => {});
    void client.localAppsList().then(r => { if (!cancelled) setLocalApps(r.apps); }, () => {});
    return () => { cancelled = true; };
  }, [client, link, phase, chrome]);

  // When leaving the embedded Hoploom app back to Rho views, refresh Hoploom hosts silently
  // so any newly added/edited server shows up right away in Servers & Agent environment picker.
  useEffect(() => {
    const prev = prevAppRef.current;
    if (prev.section === 'app' && prev.appId === 'hoploom' && (section !== 'app' || activeAppId !== 'hoploom')) {
      remote.refresh();
    }
    prevAppRef.current = { section, appId: activeAppId };
  }, [section, activeAppId]);

  async function openLocalApp(id: string, restart = false) {
    setFollowing(false);
    setActiveAppId(id);
    setOverview(true);
    setSection('app');
    setScreen('project');
    setMainFocus(true);
    setOpeningAppId(id);
    try {
      const result = await client.localAppOpen({ id, projectId: project?.id, restart });
      setLocalApps(prev => {
        const exists = prev.some(a => a.id === result.app.id);
        return exists ? prev.map(a => (a.id === result.app.id ? result.app : a)) : [...prev, result.app];
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : uiText("The local app did not respond.");
      setLocalApps(prev => prev.map(a => (a.id === id ? { ...a, status: 'error', lastError: message } : a)));
    } finally {
      setOpeningAppId(curr => (curr === id ? null : curr));
    }
  }

  async function stopLocalApp(id: string) {
    setStoppingAppId(id);
    try {
      const result = await client.localAppStop({ id });
      setLocalApps(result.apps);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : uiText("Could not stop the local app."), 'global');
    } finally {
      setStoppingAppId(curr => (curr === id ? null : curr));
    }
  }

  async function saveLocalApp(input: SaveLocalAppInput, openAfter: boolean) {
    setAppDialog(d => ({ ...d, saving: true, error: '' }));
    try {
      const result = await client.localAppSave(input);
      setLocalApps(result.apps);
      setAppDialog({ open: false, editing: null, saving: false, error: '' });
      if (openAfter) void openLocalApp(result.app.id, false);
    } catch (e) {
      setAppDialog(d => ({ ...d, saving: false, error: e instanceof Error ? e.message : String(e) }));
    }
  }

  async function removeLocalApp(id: string) {
    try {
      const result = await client.localAppRemove({ id });
      setLocalApps(result.apps);
      if (activeAppId === id) {
        setActiveAppId(null);
        if (section === 'app') showOverview();
      }
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e), 'global');
    }
  }
  const projectVisible = screen !== 'home' && screen !== 'processes' && project;
  // Plugins has its own sidebar; the plugin shown names the page.
  const sidebarName = screen === 'plugins' ? t.pluginNav : t.projectNav;
  const shownPlugin = screen === 'plugins' && pluginId ? snapshot?.catalog.plugins.find(p => p.id === pluginId) : undefined;
  const pluginTitle = shownPlugin ? pluginPresentation(shownPlugin).displayName : '';
  function choosePlugin(id: string) { setPluginId(id); if (!id) setPluginReturn(false); }
  const connectionNote = (readAt ? (phase === 'offline' ? t.showingAt : t.lastRead)(clock(readAt, true)) : t.notYet + ' ')
    + (phase === 'offline' ? t.readOnlyReconnect : t.noStart);
  // Reconnecting keeps the notice until a read succeeds; the last read stays on screen meanwhile.
  const reconnecting = phase === 'connecting' && offlineAt !== null;
  const seen = readAt ? t.seeingAt(clock(readAt)) : t.notYet;
  const theme = useTheme();
  const canReview = !!snapshot && ['annotation.create', 'document.open', 'document.edit'].every(method =>
    snapshot.catalog.operations.some(o => o.method === method && o.authorized && o.state === 'available')
  );
  const topbarOpenBtnRef = useRef<HTMLButtonElement>(null);
  const toolsBtnRef = useRef<HTMLButtonElement>(null);
  const [topbarMenuOpen, setTopbarMenuOpen] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [layoutGallery, setLayoutGallery] = useState<{ open: boolean; tab: LayoutGalleryTab }>({ open: false, tab: 'library' });
  const autoSeededProjects = useRef<Set<string>>(new Set());
  useEffect(() => {
    setToolsMenuOpen(false);
    setTopbarMenuOpen(false);
  }, [project?.id]);
  const { canExportCapture, captureExport, clearCaptureExport, runCaptureExport } = useCaptureExport({
    client,
    project,
    snapshot,
    link,
    screen,
    section,
    studioOpen,
    shownId,
    shownProcess,
    replayAt: replay.at,
    agentOpen,
    notesOpen,
    onStart: () => setToolsMenuOpen(false),
  });
  const shellNow = useRef({ snapshot, files: files.files, notes: '' });
  shellNow.current = { snapshot, files: files.files, notes: notesWanted && snapshot?.documents.some(d => d.id === notes.documentId && d.path === projectNotesPath) ? notes.text : '' };
  const {
    closedWorkspace, setClosedWorkspace,
    openIn, openPluginInStudio, toolOnPage, newWorkspace, closeWorkspace, closeWorkspacesBatch, reopenWorkspace,
    notebookOnPage, newNotebookOnPage, newTerminalOnPage, sessionViewOnPage,
    exploreFile, openObject, openPlot, openFigureTable: handleOpenFigureTable, compareStaleClaim,
  } = useWorkspaceActions({
    client, project, snapshot, currentProjectRef: current, fileNavigationRef: fileNavigation, shellNowRef: shellNow,
    arrangeable, sessions, installedExtensions, values, studioOpen, shownId, shownProcess, side,
    composition, compositionId, sharedWorkspace, layout, openLinked, showOverview, setNotice, setPrepared, setTableText, showNotes,
  });
  const conversationsList = shownConversations();
  const commandPaletteProps: Parameters<typeof buildShellCommandGroups>[0] = {
    screen, project, projects, projectVisible: !!projectVisible, snapshot, link, phase, narrow, navigation, sidebarName,
    context, feedbackContext, arrangeable, sessions, canReview, studioOpen, shownProcess, composition,
    installedExtensions, conversations: conversationsList, files: files.files, layoutCommands, theme,
    sessionTitle, sharedWorkspace, setScreen, showOverview, showSection, showAgentPage, openReviewDrawer: () => reviewNavigation.current(undefined, undefined), plugins,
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
  // Session grants decide the access copy; older read-only sessions keep theirs.
  const edits = link ? !!link.methods?.includes('document.edit') : true, runs = link ? !!link.methods?.includes('action.submit') : true;
  // What this tab may do, and what a narrower link leaves out.
  const can = edits ? [t.canWatch, t.canEdit, ...(runs ? [t.canRun] : []), t.canSave] : [t.canCreate];
  const cannot = edits ? (runs ? [] : [t.runActions]) : [t.editDocuments, t.runActions];
  const linkFolder = link?.root ? (link.rootLabel ?? link.root).split(/[\\/]/).filter(Boolean).at(-1) ?? link.root : '';
  const contextSections = (
    <ConnectionContextSections
      setContextSlot={setContextSlot} feedbackContext={feedbackContext} phase={phase} readAt={readAt} offlineAt={offlineAt}
      connectionNote={connectionNote} error={readFailureText(error)} reread={reread} link={link} openProcesses={openProcesses}
      activeSnapshot={activeSnapshot} client={client} connectSummary={connectSummary} disconnectTrigger={disconnectTrigger}
      can={can} cannot={cannot} linkFolder={linkFolder}
      onOpenSession={id => { setSelectedConversation(id); setAgentOpen(true); setContext(false); }}
      onOpenFile={path => { setContext(false); showPath(path); }}
      onOpenAgents={() => { setContext(false); showAgentPage('agents'); }}
      onOpenGraph={() => { setContext(false); go('graph'); }}
      onCloseContext={() => setContext(false)} onAskDisconnect={askDisconnect}
    />
  );
  // Each kind's files, from the last walk; results also list registered results.
  const sources = useMemo(() => project && files.readAt ? Object.fromEntries(sourceRowOrder.map(row => [row, sourceItems(row, files.files, snapshot?.resources ?? [], project, snapshot?.operations)])) as Record<SourceRow, SourceItem[]> : null,
    [files.files, files.readAt, snapshot?.resources, snapshot?.operations, project?.id, project?.root, project?.sources]);
  const linked = useRef(openLinked); linked.current = openLinked;
  const reviewNavigation=useRef<(id?:string,anchor?:any)=>void>(()=>{});
  reviewNavigation.current=(id,anchor)=>{
    setReviewId(id??'');
    setReviewAnchor(anchor??null);
    setContext(false);
    setSide('review');
  };
  const askFigure = useRef<(ask: FigureAsk) => void>(() => {});
  const draftAgent = useRef<(projectId: string, message: string) => void>(() => {});
  draftAgent.current = (projectId, message) => {
    if (link || snapshot?.project.id !== projectId) return;
    if (chrome === 'companion' && windowCoordinatorRef.current?.routeActionToPrimary({ type: 'draft-agent', projectId, message })) return;
    setAgentQuestion({ projectId, message }); setAgentOpen(true); setContext(false);
  };
  askFigure.current = ask => {
    if (chrome === 'companion' && windowCoordinatorRef.current?.routeActionToPrimary({ type: 'ask-agent', ask })) {
      return;
    }
    setFigureAsk(ask); setAgentOpen(true); setContext(false);
  };
  const openFigureTable = useRef<(dataset: FigureTableDataset) => void>(() => {});
  openFigureTable.current = handleOpenFigureTable;
  const compareStaleClaimRef = useRef<NonNullable<Parameters<typeof shellServices>[6]>>(() => undefined);
  compareStaleClaimRef.current = compareStaleClaim;
  const openFileHistoryRef = useRef<(path: string) => void>(() => undefined);
  openFileHistoryRef.current = showFileHistory;
  const shell = useMemo(() => shellServices(client, () => shellNow.current, path => linked.current(path), (id, anchor) => reviewNavigation.current(id, anchor), ask => askFigure.current(ask), dataset => openFigureTable.current(dataset), claim => compareStaleClaimRef.current(claim),
    link ? undefined : (id, message) => draftAgent.current(id, message), path => openFileHistoryRef.current(path)), [client, link]);
  const fileOnScreen = section === 'file' && shownFile ? sources?.[shownFile.row].find(item => item.key === shownFile.key) : undefined;
  const activeApp = activeAppId ? localApps.find(a => a.id === activeAppId) ?? null : null;
  const here = screen === 'plugins' ? 'plugins' : screen !== 'project' ? '' : studioOpen ? 'studio:' + (composition?.compositionId ?? compositionId) : section === 'app' && activeAppId ? 'app:' + activeAppId : section === 'sources' ? 'sources:' + category : section === 'file' && shownFile ? 'file:' + shownFile.row + ':' + shownFile.key : section === 'documents' ? 'files' : section === 'agent' ? 'agents' : section;
  const openConversation = (id: string) => { setSelectedConversation(id); setAgentOpen(true); setContext(false); };
  const showAgentActivity = () => {
    if (arrangeable) toolOnPage(sharedWorkspace(), 'agents');
    else showAgentPage('conversations');
  };
  const activeAgentsCount = useMemo(() => {
    const runningIds = new Set<string>();
    for (const c of snapshot?.conversations ?? []) {
      if (!c.trashedAt && (c.state === 'running' || c.waitingPermission)) runningIds.add('conv:' + c.conversationId);
    }
    for (const s of externalConversations.sessions) {
      if (!s.conversationId && (s.state === 'running' || s.open)) runningIds.add('conv:' + s.id);
    }
    for (const a of studioAgents.operatingItems) {
      runningIds.add(a.conversationId ? 'conv:' + a.conversationId : 'api:' + a.id);
    }
    return runningIds.size;
  }, [snapshot?.conversations, externalConversations.sessions, studioAgents.operatingItems]);
  // What can be put on the page: where Rho places it, or into the group the person chose.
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
  // The projects list has the application's own sidebar even while a project stays chosen.
  const inProject = !!project && screen !== 'home' && screen !== 'processes';
  // The project's places: one tab each above the work, on every page of the project. A file,
  // the settings or another page reached from the sidebar is named after them while it shows.
  const hasPlugin = (id: string) => !!snapshot?.catalog.plugins.some(p => p.id === id);
  const openAnnotations = (snapshot?.annotations ?? []).filter((a: any) => a.status !== 'resolved');
  const reviews = openAnnotations.length;
  const latestOpenReview = openAnnotations.at(-1) as any;
  const latestReviewLabel = latestOpenReview
    ? ((latestOpenReview.anchor?.path && String(latestOpenReview.anchor.path).split('/').at(-1)) || String(latestOpenReview.messages?.[0]?.draft?.text ?? '').replace(/\s+/g, ' ').trim() || uiText("Open review note"))
    : undefined;
  const totalReviews = (snapshot?.annotations ?? []).length;
  const showReviewToggle = !link && (totalReviews > 0 || reviewOpen);
  const placeTabs: PlaceRow[] = !inProject ? [] : [
    { key: 'overview', label: t.overview, icon: 'overview', current: here === 'overview', run: showOverview },
    { key: 'studio', label: t.studio, icon: 'layout', current: here.startsWith('studio:'), run: studio },
    { key: 'graph', label: t.graph, icon: 'graph', current: here === 'graph', run: showGraph },
    // The Console and the Notebook are views of a workspace in Studio; a tab that may not arrange one keeps their pages.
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
    : section === 'app' && activeApp ? { label: activeApp.name, icon: activeApp.icon }
    : section === 'settings' ? { label: t.projectSettings, icon: 'context' }
    : null;
  // Each listed project's Agent state; the open project's comes from its own live record.
  // Skip background polling when the sidebar is hidden (including clean `--chrome stage` captures).
  const projectList = listedProjects(projects, pinnedIds), projectStates = { ...useProjectStates(client, projectList, !link && chrome !== 'stage' && (navigation || screen === 'home')) };
  if (project && agentNow) { if (agentNow.running) projectStates[project.id] = agentNow.waiting ? 'waiting' : 'working'; else delete projectStates[project.id]; }
  const toggleConnect = () => { setFeedbackContext(false); setContext(v => feedbackContext || !v); setAgentOpen(false); };
  // The sidebar says where the person is and what is going on there: the projects, then the open
  // project's tasks and its files. The pages of the project are the tabs above the work.
  const processAttn = (processSummary?.staleBuild ?? 0) + (processSummary?.orphaned ?? 0) + (processSummary?.staleRecords ?? 0) + (processSummary?.orphanSockets ?? 0);
  const closeTools = (run: () => void) => () => { setToolsMenuOpen(false); pick(run)(); };
  const openSkillsSection = () => showSection(!snapshot || hasPlugin('skills') ? 'skills' : 'rho-skills');
  const openMcpSection = () => showSection('mcp');
  const toolsActive = screen === 'plugins' || screen === 'processes' || (screen === 'project' && (section === 'skills' || section === 'rho-skills' || section === 'mcp' || (overview && section === 'settings')));
  const projectSwitcher = inProject && project && (
    <ProjectSwitcher
      project={project}
      projects={projectList}
      total={projects.length}
      states={projectStates}
      pinnedIds={pinnedIds}
      onHome={pick(goHome)}
      onAdd={() => openCreateProject()}
      onOpenFolder={() => void openProjectFolder()}
      pickingFolder={pickingProjectFolder}
      onProject={next => pick(() => switchProject(next))()}
    />
  );
  const renderNavigationContents = (railBeside: boolean) => (
    <ShellNavigation
      railBeside={railBeside}
      client={client}
      inProject={inProject} project={project} projects={projects} projectList={projectList} projectStates={projectStates}
      pinnedProjectIds={pinnedIds} projectsCollapsed={projectsCollapsed} pickingProjectFolder={pickingProjectFolder}
      projectVisible={!!projectVisible} screen={screen} overview={overview} section={section}
      agentTab={agentTab} snapshot={snapshot} here={here} sources={sources} filesReadAt={files.readAt} files={files.files}
      filesTruncated={files.truncated} filesFilter={filesFilter} addingSource={addingSource} remote={remote} narrow={narrow}
      placeTabs={placeTabs} conversations={conversationsList} agentSessions={agentSessions} agentNow={agentNow}
      studioAgentItems={studioAgents.items}
      agentOpen={agentOpen} panelConversation={panelConversation} arrangeable={arrangeable} readsValues={readsValues}
      values={values} link={link} pluginId={pluginId} installedExtensions={installedExtensions} commandTrigger={commandTrigger}
      toolsBtnRef={toolsBtnRef} toolsMenuOpen={toolsMenuOpen} setToolsMenuOpen={setToolsMenuOpen} toolsActive={toolsActive}
      processAttn={processAttn} processSummary={processSummary} canExportCapture={canExportCapture} captureExport={captureExport}
      studioOpen={studioOpen} shownProcess={shownProcess} contextTrigger={contextTrigger} phase={phase}
      readAt={readAt} offlineAt={offlineAt} connectionNote={connectionNote} connectSummary={connectSummary} context={context} feedbackContext={feedbackContext} onReread={reread}
      sessionTitle={sessionTitle} pick={pick} closeTools={closeTools} onGoHome={goHome} onOpenCommands={() => setCommands(true)}
      onCreateProject={() => openCreateProject()} onOpenProjectFolder={() => void openProjectFolder()}
      onToggleProjectsCollapsed={toggleProjectsCollapsed} onTogglePinProject={target => togglePin(target.id)}
      onSwitchProject={switchProject}
      onProjectNewConversation={link ? undefined : openProjectNewConversation}
      onProjectSettings={openProjectSettings}
      onRevealProject={link ? undefined : target => void revealProject(target)}
      onCopyError={message => setNotice(message, 'global')}
      onRemoveProject={removeProject}
      onShowOverview={showOverview} onChoosePlugin={choosePlugin} onShowRemoteFiles={showRemoteFiles}
      onOpenServerFile={studioTools.openServerFile}
      onShowAgentPage={showAgentPage} onTalk={startNewAgentWorkspace}
      onOpenChatOnly={link ? undefined : openConversation}
      onAskInWorkspace={link ? undefined : id => { layout(id); setAgentOpen(true); setContext(false); }}
      onNewWorkspace={newWorkspace} onCloseWorkspace={closeWorkspace} onBatchRemoveWorkspaces={closeWorkspacesBatch}
      onShowProcess={showProcess} onGo={go} onShowSources={showSources} onShowFile={showFile} onShowVariables={showVariables}
      onOpenObject={openObject} onAddSource={() => void addSource()} onShowSection={showSection}
      onChooseProject={chooseProject} onPlugins={plugins} onOpenSkills={openSkillsSection} onOpenMcp={!link ? openMcpSection : undefined} onOpenThemeStudio={() => setThemeStudioOpen(true)} onOpenLayoutGallery={arrangeable ? () => setLayoutGallery({ open: true, tab: 'library' }) : undefined} onOpenProcesses={openProcesses}
      onRunCaptureExport={runCaptureExport} onToggleConnect={toggleConnect}
      localApps={!link ? localApps : undefined}
      onOpenApp={!link ? id => void openLocalApp(id, false) : undefined}
      onRestartApp={!link ? id => void openLocalApp(id, true) : undefined}
      onStopApp={!link ? id => void stopLocalApp(id) : undefined}
      onAddApp={!link ? () => setAppDialog({ open: true, editing: null, saving: false, error: '' }) : undefined}
      onEditApp={!link ? app => setAppDialog({ open: true, editing: app, saving: false, error: '' }) : undefined}
      onRemoveApp={!link ? id => void removeLocalApp(id) : undefined}
      onOpenExtensionApp={!link ? id => { if (arrangeable) void openPluginInStudio(id); else choosePlugin(id); } : undefined}
      openReviewCount={reviews}
      latestReviewLabel={latestReviewLabel}
      onOpenReviews={!link ? () => reviewNavigation.current(undefined, undefined) : undefined}
    />
  );
  const railToolsPopover = (
    <SettingsToolsPopover
      open={toolsMenuOpen}
      anchorRef={toolsBtnRef}
      placement="right-end"
      matchWidth={false}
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
      onReread={reread}
      onToggleConnect={toggleConnect}
      projectVisible={!!projectVisible}
      snapshot={snapshot}
      canExportCapture={canExportCapture}
      captureExport={captureExport}
      studioOpen={studioOpen}
      shownProcess={shownProcess}
      setToolsMenuOpen={setToolsMenuOpen}
      closeTools={closeTools}
      onShowSection={showSection}
      onShowAgentPage={showAgentPage}
      onChooseProject={chooseProject}
      onPlugins={plugins}
      onOpenSkills={openSkillsSection}
      onOpenMcp={!link ? openMcpSection : undefined}
      onOpenThemeStudio={() => setThemeStudioOpen(true)}
      onOpenLayoutGallery={arrangeable ? () => setLayoutGallery({ open: true, tab: 'library' }) : undefined}
      onOpenProcesses={openProcesses}
      onRunCaptureExport={runCaptureExport}
    />
  );
  const closeAgent = () => { setAgentOpen(false); agentReturn(); };
  // What the project's own tools in a workspace work with: its files, and opening one beside them.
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
    files, remote, openRemote: remote.enabled ? showRemoteFiles : undefined,
    openTerminal: arrangeable ? target => newTerminalOnPage(studioOpen && !processConversation(shownId) ? shownId : sharedWorkspace(), undefined, target) : undefined,
    openServerFile: remote.enabled && connection.principalId === 'browser:local' ? async target => { await openIn(sharedWorkspace(), target); } : undefined,
    manageServers: arrangeable && sessions ? () => sessionViewOnPage(sharedWorkspace(), 'servers') : undefined,
    sources, filesFilter, setFilesFilter, openText: request => project && setTableText({ ...request, projectId: project.id }), open: target => openIn(sharedWorkspace(), target), conversation: openConversation, consoleTurn, activePath: activeStudioPath,
    externalSessions: externalConversations.sessions,
    runningSessions: agentSessions.all,
    studioAgents,
    connectSummary,
    notesTitles: notes.titles,
    openConversationStudio: cid => showProcess(processComposition(cid)),
    openAgentsPage: tab => showAgentPage(tab ?? 'agents'),
    newConversation: !link ? () => talk('new') : undefined,
    openWorkspaceView: (compId, viewId) => layout(compId, viewId),
  };
  // The tasks are on screen beside the panel: the sidebar is, and it shows this project.
  const tasksListed = !narrow && navigation && !!inProject && screen !== 'plugins';
  // A conversation's own header holds its title, the recent conversations and Close.
  const figureContext = figureAsk ? { figure: { ...(figureAsk.revision ? { revision: figureAsk.revision } : {}), ...(figureAsk.occurrenceId ? { occurrenceId: figureAsk.occurrenceId } : {}), ...(figureAsk.file ? { ...(figureAsk.file.path ? { path: figureAsk.file.path } : {}), sha256: figureAsk.file.sha256, ...(figureAsk.file.page !== undefined ? { page: figureAsk.file.page } : {}) } : { cellId: figureAsk.cellId, plot: figureAsk.plot }), selectionId: figureAsk.selectionId } } : {};
  const uiContext: UiLocation = isNewAgentWorkspace
    ? { page: 'studio', ...figureContext }
    : studioOpen
      ? { page: 'studio', compositionId: shownId, ...(!shownProcess ? { compositionVersion: composition?.version ?? 0 } : composition ? { compositionVersion: composition.version } : {}), replayAt: replay.at, ...figureContext }
      : { page: screen === 'plugins' ? 'plugins' : section === 'sources' ? 'sources:' + category : section, ...(section === 'file' && fileOnScreen ? { path: fileOnScreen.path } : {}), ...figureContext };
  const agentContents = <>
    {(link || !snapshot) && <div className="drawer-heading"><h2>Agent</h2><button className="icon-button" aria-label={uiText("Close Agent")} onClick={closeAgent}><Icon name="close" size={18} /></button></div>}
    {snapshot && (link ? <Suspense fallback={<Loading text={t.openingAgent} />}><AgentRequest key={snapshot.project.id} snapshot={snapshot} principalId={connection.principalId ?? 'local'} /></Suspense>
      : <Suspense fallback={<Loading text={t.openingAgent} />}><AgentConversation key={snapshot.project.id} snapshot={snapshot} client={client} uiContext={uiContext}
        question={agentQuestion?.projectId === snapshot.project.id ? agentQuestion : null} onInsertedQuestion={() => setAgentQuestion(null)}
        panelDraft={shownProcess && replay.at === null && panelDraft?.projectId === snapshot.project.id && panelDraft.conversationId === shownProcess ? panelDraft : null}
        removePanel={sent => setPanelDraft(current => current === sent ? null : current)}
        notesTitles={notes.titles} attachment={figureAsk} onDetach={() => setFigureAsk(null)} selectedId={selectedConversation} onSelected={() => setSelectedConversation(null)} onOpen={id => address(snapshot.project.id, id)} onSent={() => { if (!studioOpen) follow(undefined, false); }} onStarted={id => {
          if (shownProcess || isNewAgentWorkspace || (studioOpen && !composition?.views.length)) {
            address(snapshot.project.id, id, {});
            follow(id, true);
          }
        }}
        replayOf={processConversation(shownId)} replayAt={studioOpen ? replay.at : null} onNow={() => setReplay(r => ({ ...r, at: null, playing: false }))}
        files={files.files} values={values} remotePlaces={remote.places}
        kernelPlaces={{
          enabled: remote.enabled,
          places: remote.places,
          use: remote.use,
          canManage: remote.canManage,
          canCheck: remote.canCheck,
          localBrowser: remote.localBrowser,
          refresh: remote.refresh,
        }}
        onOpenServers={studioTools.manageServers}
        onManageAgents={() => { showAgentPage('agents'); if (narrow) setAgentOpen(false); }}
        onOpenActivity={() => { showAgentActivity(); if (narrow) setAgentOpen(false); }}
        activeAgentsCount={activeAgentsCount}
        onReviewPath={canReview ? async targetPath => {
          showPath(targetPath);
          const existing = [...snapshot.resources].reverse().find(r => reviewPath(r) === targetPath);
          if (existing) {
            reviewNavigation.current(undefined, { kind: 'resource', resource: { id: existing.id, version: existing.version }, path: targetPath });
            return;
          }
          if (snapshot.catalog.operations.some(op => op.method === 'resource.capture' && op.authorized && op.state === 'available')) {
            try {
              const captured = await client!.call('resource.capture', { projectId: snapshot.project.id, path: targetPath });
              reviewNavigation.current(undefined, { kind: 'resource', resource: { id: captured.id, version: captured.version }, path: targetPath });
              return;
            } catch { /* fall through to open drawer */ }
          }
          reviewNavigation.current(undefined, undefined);
        } : undefined}
        onClose={closeAgent} onAll={() => { showAgentPage('conversations'); if (narrow) setAgentOpen(false); }} onShown={setPanelConversation} tasksBeside={tasksListed} sessions={externalConversations.sessions} onPath={showPath} insertSkill={chatSkillInsert} onInsertedSkill={() => setChatSkillInsert(null)} /></Suspense>)}
    <div ref={setAgentSlot} className="agent-slot" />
  </>;
  // The project's notes, one file shared by the person and every session, opening at the section of
  // the session whose Studio is on screen.
  const notesContents = snapshot && !link ? <Suspense fallback={<Loading text={t.openingNotes} />}><NotesPanel notes={notes} snapshot={snapshot} client={client!} principalId={connection.principalId} section={shownProcess ? notes.titles.get(shownProcess) ?? null : null} onClose={() => { showNotes(false); notesTrigger.current?.focus(); }} onAbout={about} /></Suspense> : null;
  const reviewContents = snapshot && !link ? <Suspense fallback={<Loading text={uiText("Opening review notes…")} />}><ReviewDrawer key={snapshot.project.id} client={client!} snapshot={snapshot} selectedId={reviewId} initialAnchor={reviewAnchor} activeFilePath={studioOpen ? activeStudioPath : null} canReview={canReview} onSelectId={setReviewId} onClearInitialAnchor={() => setReviewAnchor(null)} onOpenPath={showPath} onClose={() => { showReview(false); reviewTrigger.current?.focus(); }} /></Suspense> : null;
  // Below 768 px, and on the projects list, the bar names only where this tab is.
  const placeName = screen === 'processes' ? t.processes : !project || !inProject ? t.projects : elsewhere && (screen === 'plugins' || section === 'file') ? elsewhere.label
    : section === 'skills' ? t.skills : section === 'rho-skills' ? t.rhoSkills : section === 'mcp' ? t.mcpServers : isNewAgentWorkspace ? uiText("New Agent workspace") : studioOpen ? (shownProcess ? t.studio : compositionName(composition?.compositionId ?? compositionId, project.id)) : name(project);
  const followingHere = following && shownId === followTarget.current;
  function handleRoutedAction(action: RoutedAction) {
    if (action.type === 'draft-agent') draftAgent.current(action.projectId, action.message);
    if (action.type === 'ask-agent') {
      setFigureAsk(action.ask);
      setAgentOpen(true);
      setContext(false);
    }
  }
  const appPage = screen === 'processes' ? 'processes' : studioOpen ? 'studio' : screen === 'plugins' ? 'plugins' : screen === 'home' ? 'home' : section;
  const pageDir = usePageNavigation(phase, appPage, shownId, composition?.version, deepLinkFocus);
  const visualPage: VisualPage = validHashPages.has(appPage) ? (appPage as VisualPage) : 'overview';
  useVisualLensSync({
    enabled: !link && phase === 'live' && !!project && !project.missingRoot && screen !== 'home',
    client,
    projectId: project?.id ?? null,
    page: visualPage,
    workspace: studioOpen && !isNewAgentWorkspace ? shownId : null,
    conversationId: shownProcess || panelConversation || null,
    panel: side === 'agent' ? 'agent' : side === 'notes' ? 'notes' : 'none',
    replayAt: studioOpen ? replay.at : null,
    chrome,
    windowRole: companionChrome ? 'companion' : 'primary',
    tabIdOverride: companionChrome ? companionWindowId : null,
    note: deepLinkFocus.note,
    lines: deepLinkFocus.lines,
    revisionKey: `${appPage}:${shownId}:${studioOpen ? refreshKey(snapshot, 'kernel.changed') : ''}:${composition?.version ?? 0}:${side ?? 'none'}:${replay.at ?? 'now'}:${chrome}:${companionWindowId ?? ''}:${windowLayoutKey}:${deepLinkFocus.view ?? ''}:${deepLinkFocus.note ?? ''}:${deepLinkFocus.lines ?? ''}`,
  });
  const railThreshold = !navigation ? 1040 : 900;
  const railDocked = inProject && !stageChrome && !narrow && appContentWidth > 0 && appContentWidth < railThreshold;
  const toggleReplay = useCallback(() => {
    const hide = replayTimeline || replay.at !== null || replay.playing;
    if (hide) setReplay(r => ({ ...r, at: null, playing: false }));
    setReplayTimeline(!hide);
  }, [replayTimeline, replay.at, replay.playing]);

  const defaultsPorts = {
    link: !!link,
    openAgent: () => { setAgentOpen(true); setContext(false); },
    openNotes: () => { showNotes(true); setContext(false); },
    setTheme: theme.setTheme,
  };

  async function applyWorkspaceTemplate(template: WorkspaceTemplateInput, createNew = false) {
    if (!snapshot || !arrangeable) return;
    const projectId = snapshot.project.id;
    const mod = await import('./layout-templates-ui.js');
    await mod.runWorkspaceTemplateAction({
      client,
      snapshot,
      targetCompositionId: studioOpen && !isNewAgentWorkspace && !shownProcess ? shownId : sharedWorkspace(),
      template,
      createNew,
      installedExtensions,
      isStillCurrent: () => current.current?.id === projectId,
      onLayout: id => layout(id),
      onNotice: (text, pid, action) => setNotice(text, pid, action),
      onPlugins: plugins,
      defaultsPorts,
    });
  }

  // Auto-seed a brand-new project's first default workspace (`workspace`) when Studio opens
  // with no workspace yet, so first-time users immediately see a ready-to-use workbench.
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
          client={client}
          canSaveCurrent={!!(composition && !link && composition.views.length > 0)}
          onApplyTemplate={tpl => void applyWorkspaceTemplate(tpl, false)}
          onOpenGallery={tab => setLayoutGallery({ open: true, tab })}
          onClose={closeMenu}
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
    {tableText && client && tableText.projectId === snapshot?.project.id &&
      <Suspense fallback={null}><TableText client={client} projectId={tableText.projectId} request={tableText} close={() => setTableText(null)} /></Suspense>}
    {createProjectOpen && (
      <ProjectSheet
        client={client}
        folder={folder}
        onOpened={opened}
        onAccessEnded={() => { setCreateProjectOpen(false); useLocalAccess(getLanguage().t.accessEnded); }}
        onClose={() => { setCreateProjectOpen(false); createProjectReturn.current?.focus(); }}
      />
    )}
    {appDialog.open && !link && (
      <Suspense fallback={null}>
        <LocalAppDialog
          editing={appDialog.editing}
          saving={appDialog.saving}
          error={appDialog.error}
          onSave={saveLocalApp}
          onClose={() => setAppDialog({ open: false, editing: null, saving: false, error: '' })}
        />
      </Suspense>
    )}
    <a className="skip-link" href="#main">{t.skip}</a>
    <div className="app-body">
      {!stageChrome && !narrow && navigation && (
        <ProjectRail
          projects={projects}
          current={project?.id ?? null}
          inProject={inProject}
          expanded={railExpanded}
          onToggleExpanded={toggleRailExpanded}
          states={projectStates}
          pinnedIds={pinnedIds}
          onTogglePin={target => togglePin(target.id)}
          onGoHome={goHome}
          onProject={switchProject}
          onCreateProject={() => openCreateProject()}
          onNewConversation={link ? undefined : openProjectNewConversation}
          onSettings={openProjectSettings}
          onReveal={link ? undefined : target => void revealProject(target)}
          onCopyError={message => setNotice(message, 'global')}
          onRemove={link ? undefined : removeProject}
          showUtilityFooter
          resolvedScheme={theme.resolvedScheme}
          themeMode={theme.mode}
          onToggleTheme={() => theme.setMode(theme.resolvedScheme === 'dark' ? 'light' : 'dark')}
          commandTrigger={!inProject ? commandTrigger : undefined}
          onOpenCommands={!inProject ? () => setCommands(true) : undefined}
          toolsBtnRef={toolsBtnRef}
          toolsMenuOpen={toolsMenuOpen}
          onToggleTools={() => setToolsMenuOpen(v => !v)}
          toolsActive={toolsActive || (context && !feedbackContext)}
          processAttn={processAttn}
          orphanedCount={processSummary?.orphaned ?? 0}
          toolsPopover={railToolsPopover}
          phase={phase}
          connectionNote={connectionNote}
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
            onFollowAgent={cid => follow(cid, studioOpen)} onShowPath={showPath} onStudio={studio}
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
            {screen === 'processes' && !link ? <Suspense fallback={<Loading text={t.readingProcesses} />}><ProcessesPage client={client!} onReport={r => setProcessSummary(r.summary)} back={project ? { label: t.backTo(name(project)), run: () => { setScreen('project'); setMainFocus(true); } } : { label: t.backProjects, run: goHome }} /></Suspense>
              : screen === 'home' || !project ? (
                <Home
                  client={client!}
                  projects={projects}
                  folder={folder}
                  focusRequest={homeFocus}
                  onFocused={() => setHomeFocus(false)}
                  pinnedIds={pinnedIds}
                  onTogglePin={target => togglePin(target.id)}
                  onCreateProject={from => openCreateProject(from)}
                  onNewConversation={link ? undefined : openProjectNewConversation}
                  onProjectSettings={openProjectSettings}
                  onRevealProject={link ? undefined : target => void revealProject(target)}
                  onCopyError={message => setNotice(message, 'global')}
                  onChoose={chooseProject}
                  onOpened={opened}
                  onRemove={link ? undefined : removeProject}
                  onAccessEnded={() => useLocalAccess(getLanguage().t.accessEnded)}
                />
              )
              : !snapshot ? (projectLoadError || phase === 'offline' || project.missingRoot ? <div className="studio-empty project-error-state" role="alert">
                  <span className="empty-symbol"><Icon name="offline" size={24} stroke={1.6} /></span>
                  <h2>{t.openFailed(name(project))}</h2>
                  <p>{project.missingRoot ? t.notFound(project.root) : readFailureText(projectLoadError ?? error) || t.unavailable(project.root)}</p>
                  <div className="empty-actions">
                    <button className="primary" onClick={reread}><Icon name="refresh" size={15} /><span>{t.tryAgain}</span></button>
                    {!link && <button className="danger" onClick={() => removeProject(project)}>{t.removeFromRho}</button>}
                    <button onClick={goHome}>{t.backProjects}</button>
                  </div>
                </div> : <Loading text={t.openingProject} />)
              : screen === 'plugins' ? <Suspense fallback={<Loading text={t.openingPlugins} />}><PluginCatalog client={client} projectId={project.id} canManage={!link} catalog={snapshot.catalog} project={name(project)} pluginId={pluginId} onSelect={choosePlugin} live={{ client: client!, snapshot, files: files.files, values: values.sessions, principalId: connection.principalId, onAbout: about, onOpenInStudio: arrangeable ? (pluginId, entryId) => void openPluginInStudio(pluginId, entryId) : undefined }} back={pluginReturn ? { label: t.backProject, run: () => { setPluginReturn(false); setPluginId(''); setScreen('project'); setMainFocus(true); } } : undefined} /></Suspense>
              : studioOpen ?
                <div className="studio-main">
                {/* Studio controls (Find window, Layout, Replay, + Views) live uniformly in the
                    top-right toolbar (or narrow-screen right rail) so Agent and Personal workspaces
                    start flush below the topbar with no duplicate header strip. */}
                {companionChrome && project && (
                  <CompanionWindowBar
                    project={project}
                    composition={composition}
                    compositionId={compositionId}
                    studioAgents={studioAgents}
                    snapshot={snapshot}
                    arrangeable={arrangeable}
                    companionOpenBtnRef={companionOpenBtnRef}
                    companionMenuOpen={companionMenuOpen}
                    setCompanionMenuOpen={setCompanionMenuOpen}
                    addMenu={addMenu(undefined, sharedWorkspace())}
                    onExitCompanion={exitCompanionWindow}
                  />
                )}
                {!stageChrome && <Suspense fallback={null}><StudioAgentsBar
                  projectId={snapshot.project.id}
                  summary={studioAgents}
                  shownProcess={shownProcess}
                  arrangeable={arrangeable}
                  onOpenConversationStudio={cid => showProcess(processComposition(cid))}
                  onShowTranscript={cid => openConversation(cid)}
                  onOpenFile={path => showPath(path)}
                  onOpenNotebook={() => showNotebook()}
                  onOpenConsole={() => showConsole()}
                  onOpenGraph={showGraph}
                  onOpenSkills={() => go('skills')}
                  onOpenConnect={arrangeable ? showAgentActivity : toggleConnect}
                /></Suspense>}
                {isNewAgentWorkspace ? (
                  <div className="studio-empty studio-draft-empty">
                    <span className="empty-symbol"><Icon name="spark" size={26} stroke={1.5} /></span>
                    <h2>{uiText("New Agent workspace")}</h2>
                    <p>{uiText("Ask the Agent in the panel to explore data, run code, or inspect files. Scripts, tables, plots, and commands from this conversation will appear here live.")}</p>
                    {!agentOpen && (
                      <div className="empty-actions">
                        <button className="primary" onClick={() => talk('new')}>
                          <Icon name="chat" size={15} /><span>{uiText("Open Agent panel")}</span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : shownProcess ? <Suspense fallback={<Loading text={uiText("Opening the conversation's Studio…")} />}><ProcessStudio key={snapshot.project.id + shownProcess} client={client!} snapshot={snapshot} files={files} conversationId={shownProcess} initialView={typeof openView === 'string' ? openView : undefined} notesText={notes.text}
                    onWorkspaceView={(workspace, view) => {
                      layout(workspace, view);
                      address(snapshot.project.id, shownProcess, { workspace, view, panel: side === 'agent' || side === 'notes' ? side : 'none' });
                    }}
                    onCell={cell => showNotebook(cell.notebook ?? null, cell.language, cell.cellId)}
                    onPlot={openPlot}
                    showTimeline={replayTimeline || replay.at !== null || replay.playing}
                    onToggleReplay={toggleReplay}
                    at={replay.at} playing={replay.playing} speed={replay.speed} onAt={seekStudio} onPlaying={playing => setReplay(r => ({ ...r, playing }))} onSpeed={speed => setReplay(r => ({ ...r, speed }))}
                    agentNow={agentSessions.all.find(a => a.conversationId === shownProcess) ?? agentNow} studioAgents={studioAgents.items} following={followingHere}
                    workspace={{ onAbout: about, contextTarget: context ? contextSlot : null, principalId: connection.principalId, feedbackContextActive: feedbackContext, onShowContext: () => { setFeedbackContext(true); setContext(true); setAgentOpen(false); }, onCommands: setLayoutCommands, agentTarget: agentOpen ? agentSlot : null, onShowAgent: () => setAgentOpen(true), onPersonMoved: stopFollowing, onConversation: openConversation, onExplore: exploreFile, onObject: openObject, prepared, onPrepare: setPrepared }} /></Suspense>
                : composition ? <Suspense fallback={<Loading text={uiText("Opening workspace…")} />}><Workspace key={snapshot.project.id + composition.compositionId} composition={composition} snapshot={snapshot} client={client!} onAbout={about} contextTarget={context ? contextSlot : null} principalId={connection.principalId} feedbackContextActive={feedbackContext} onShowContext={() => { setFeedbackContext(true); setContext(true); setAgentOpen(false); }} openView={openView} onCommands={setLayoutCommands} agentTarget={agentOpen ? agentSlot : null} onShowAgent={() => setAgentOpen(true)}
                    presences={presences} onPersonMoved={() => setFollowing(false)} following={followingHere && openFollowed}
                    onConversation={openConversation} prepared={prepared} onPrepare={setPrepared} addView={arrangeable ? addMenu : undefined}
                    windowMode={companionChrome ? 'companion' : 'primary'}
                    windowId={companionChrome ? companionWindowId : null}
                    initialWindowViews={companionChrome ? companionViews : null}
                    onDockAllComplete={companionChrome ? exitCompanionWindow : undefined}
                    onWindowCoordinator={coord => { windowCoordinatorRef.current = coord; }}
                    onRoutedAction={!companionChrome ? handleRoutedAction : undefined}
                    onWindowLayoutChanged={setWindowLayoutKey}
                    empty={arrangeable ? <Suspense fallback={null}><StudioStarterEmpty client={client!} onApplyTemplate={tpl => applyWorkspaceTemplate(tpl, false)} onOpenGallery={(tab = 'library') => setLayoutGallery({ open: true, tab })} add={pageAdd} /></Suspense> : undefined} /></Suspense>
                  : arrangeable && !agentNow?.running && studioAgents.operatingItems.length === 0
                    ? <Suspense fallback={null}><StudioStarterEmpty client={client!} onApplyTemplate={tpl => applyWorkspaceTemplate(tpl, false)} onOpenGallery={(tab = 'library') => setLayoutGallery({ open: true, tab })} add={pageAdd} /></Suspense>
                    : <StudioEmpty root={project.root} agent={agentNow} operatingCount={studioAgents.operatingItems.length} operatingNames={studioAgents.operatingItems.map(a => a.name)} following={followingHere} onAgent={() => { setAgentOpen(true); setContext(false); }} onFiles={showFiles} add={arrangeable ? pageAdd : null} />}
                </div>
              : section === 'file' && shownFile ? (fileOnScreen ? <Suspense fallback={<Loading text={uiText("Opening file…")} />}><FilePreview client={client!} snapshot={snapshot} item={fileOnScreen} items={sources![shownFile.row]} kind={t[shownFile.row]} principalId={connection.principalId} workspace={sharedWorkspace} onExplore={canExplore(snapshot) ? exploreFile : undefined} onHistory={showFileHistory}
                  onMove={item => showFile(shownFile.row, item)} onStudio={layout} onList={() => showSources(shownFile.row)} onAbout={about} /></Suspense>
                : !sources ? <Loading text={uiText("Reading the project folders…")} />
                : <div className="studio-empty"><span className="empty-symbol"><Icon name="file" size={26} stroke={1.5} /></span><h2>{uiText("This file is no longer in the project")}</h2><p>{shownFile.key.replace(/^\w+:/, '')} {uiText("was not found when the folders were last read. It may have been moved or removed.")}</p><div className="empty-actions"><button onClick={() => showSources(shownFile.row)}>{uiText("All")} {sourceLabels[shownFile.row].toLowerCase()}</button></div></div>)
              : section === 'console' ? <section className="project-page console-section" aria-labelledby="console-title"><header className="page-heading"><div><h1 id="console-title">{uiText("Console")}</h1></div></header>
                  <Suspense fallback={<Loading text={uiText("Opening the Console…")} />}><ConsolePage client={client!} snapshot={snapshot} files={files} focusTurn={consoleTurn} onPath={showPath} onConversation={id => { setSelectedConversation(id); setAgentOpen(true); setContext(false); }} /></Suspense></section>
              : section === 'notebook' ? <section className="project-page notebook-section" aria-labelledby="notebook-title"><header className="page-heading"><div><h1 id="notebook-title">{uiText("Notebook")}</h1><p>{uiText("Live R and Python sessions you share with the Agent")}</p></div><Suspense fallback={null}><FormSwitch form={notebookForm} onForm={form => { setNotebookForm(form); saveForm(form); }} /></Suspense></header>
                  <Suspense fallback={<Loading text={uiText("Opening the Notebook…")} />}><NotebookPage client={client!} snapshot={snapshot} onConversation={openConversation} onObject={openObject} form={notebookForm} shell={shell}
                    notebooks={notebookNames(snapshot.compositions)} sessionLinks={arrangeable && sessions ? { openSession: showNotebook, sessions: () => sessionViewOnPage(sharedWorkspace(), 'sessions') } : undefined} /></Suspense></section>
              : section === 'skills' ? <Suspense fallback={<Loading text={uiText("Opening skills…")} />}><ProjectSkillsPage client={client!} snapshot={snapshot} onPath={showPath} onConversation={openConversation} onNotebook={showNotebook} onRhoSkills={() => showSection('rho-skills')} onAskAgent={() => talk()} onUseSkill={useSkillInChat} /></Suspense>
              : section === 'rho-skills' ? <Suspense fallback={<Loading text={uiText("Opening Rho Skills…")} />}><RhoSkillsPage client={client!} snapshot={snapshot} onProjectSkills={hasPlugin('skills') ? () => showSection('skills') : undefined} onPlugins={plugins} /></Suspense>
              : section === 'mcp' ? <Suspense fallback={<Loading text={uiText("Opening MCP servers…")} />}><McpPage client={client!} snapshot={snapshot} linked={!!link} onOpenAgents={() => showAgentPage('agents')} /></Suspense>
              : section === 'graph' ? <Suspense fallback={<Loading text={uiText("Opening the graph…")} />}><WorkGraph key={snapshot.project.id} onReview={id => reviewNavigation.current(id)} initialResource={graphResource} initialPath={graphPath?.path ?? null} initialPathSeq={graphPath?.seq ?? 0} client={client!} snapshot={snapshot} files={files} agentNow={agentSessions.all.find(a => a.conversationId === selectedConversation) ?? agentNow} following={following} principalId={connection.principalId} notesText={notes.text}
                  onFollow={() => follow()} onStopFollowing={() => setFollowing(false)} onStudio={layout} workspace={sharedWorkspace} onAbout={about} onAgent={id => { if (id) setSelectedConversation(id); setAgentOpen(true); setContext(false); }} /></Suspense>
              : section === 'app' && activeApp ? <Suspense fallback={<Loading text={uiText("Opening app…")} />}><AppView
                  app={activeApp}
                  opening={openingAppId === activeApp.id}
                  stopping={stoppingAppId === activeApp.id}
                  onOpen={restart => void openLocalApp(activeApp.id, Boolean(restart))}
                  onStop={() => void stopLocalApp(activeApp.id)}
                  onEdit={activeApp.kind === 'custom' ? () => setAppDialog({ open: true, editing: activeApp, saving: false, error: '' }) : undefined}
                  onSyncHosts={activeApp.kind === 'builtin-hoploom' ? () => { remote.refresh(); setNotice(uiText("Refreshed Hoploom hosts."), 'global'); } : undefined}
                  onBackToStudio={studio}
                /></Suspense>
              : <Suspense fallback={<Loading text={t.openingProject} />}><ProjectOverview onSources={showSources} key={project.id} section={section} onReview={id => reviewNavigation.current(id)} notesText={notes.text} notesTitles={notes.titles} onOpenWorkspace={openWorkspace} onOpenLayoutGallery={arrangeable ? () => setLayoutGallery({ open: true, tab: 'library' }) : undefined} workspace={sharedWorkspace} onExplore={exploreFile} onFileHistory={showFileHistory} category={category} files={files} sources={sources} onFile={showFile} linked={!!link} onPath={showPath} onNewConversation={() => talk()} agentTab={agentTab} onAgentTab={setAgentTab} onSection={go} onConsole={showConsole} onNotebook={showNotebook} onOpenNotes={!link ? () => showNotes(true) : undefined} onCompareStaleClaim={claim => compareStaleClaimRef.current(claim)} onAgent={id => { if (id) setSelectedConversation(id); setAgentOpen(true); setContext(false); }} client={client!} onProjectChanged={next => { setProject(next); setProjects(list => list.map(p => p.id === next.id ? next : p)); }} project={project} snapshot={snapshot} onLayout={layout} onOpened={(id, view) => { layout(id, view); reread(); }} /></Suspense>}
            </motion.div>
          </main>
          {/* At the breakpoint the sheet takes over immediately. An exiting desktop
              panel would briefly mount two composers and slide beyond the viewport. */}
          {!narrow && <AnimatePresence initial={false}>
            {projectVisible && agentOpen && <SidePanel key="side-agent" label={t.agentPanel}>{agentContents}</SidePanel>}
            {projectVisible && notesOpen && notesContents && <SidePanel key="side-notes" label={t.notesPanel}>{notesContents}</SidePanel>}
            {projectVisible && reviewOpen && reviewContents && <SidePanel key="side-review" label={uiText("Review notes panel")}>{reviewContents}</SidePanel>}
            {context && <motion.aside key="side-context" id="project-context" className="context-drawer inspector-pane" aria-label={feedbackContext ? t.question : t.context} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 20 }} transition={{ duration: 0.2, ease: easings.outExpo }}><div className="drawer-heading"><h2>{feedbackContext ? t.question : t.access}</h2><button className="icon-button" aria-label={t.closeContext} onClick={() => { setContext(false); contextTrigger.current?.focus(); }}><Icon name="close" size={18} /></button></div>{contextSections}</motion.aside>}
          </AnimatePresence>}
          {railDocked && projectVisible && (
            <StudioToolRail
              studioOpen={studioOpen}
              showViews={!!(studioOpen && snapshot && arrangeable)}
              topbarOpenBtnRef={topbarOpenBtnRef}
              topbarMenuOpen={topbarMenuOpen}
              setTopbarMenuOpen={setTopbarMenuOpen}
              studioAddMenu={addMenu(undefined, sharedWorkspace())}
              layoutTemplatesSection={layoutTemplatesSection}
              onNewWorkspace={newWorkspace}
              showNotes={!link}
              notesTrigger={notesTrigger}
              notesOpen={notesOpen}
              onToggleNotes={() => { showNotes(!notesOpen); setContext(false); }}
              showReview={showReviewToggle}
              reviewTrigger={reviewTrigger}
              reviewOpen={reviewOpen}
              reviewCount={reviews}
              onToggleReview={() => { showReview(!reviewOpen); setContext(false); }}
              showAgent
              agentTrigger={agentTrigger}
              agentOpen={agentOpen}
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
    {narrow && reviewOpen && reviewContents && <Overlay className="context-sheet" label={uiText("Review notes panel")} returnFocus={reviewTrigger} onClose={() => showReview(false)}>{reviewContents}</Overlay>}
    {narrow && context && <Overlay className="context-sheet" label={feedbackContext ? t.question : t.context} returnFocus={contextTrigger} onClose={() => setContext(false)}><div className="drawer-heading"><h2>{feedbackContext ? t.question : t.access}</h2><button className="done-button" onClick={() => setContext(false)}>{t.done}</button></div>{contextSections}</Overlay>}
    <dialog ref={dialog} className="commands" aria-label={t.commands} onCancel={e => { if (isDocumentImeCancelBlocked()) { e.preventDefault(); return; } setCommands(false); }} onClose={e => { if (e.currentTarget.open) return; setCommands(false); const next = afterCommands.current; afterCommands.current = null; if (next) next(); else commandReturn()?.focus(); }} onClick={e => { if (e.target === e.currentTarget) setCommands(false); }}>{commands && <Suspense fallback={null}><ShellCommandPalette {...commandPaletteProps} onRun={runCommand} /></Suspense>}</dialog>
    {layoutGallery.open && (
      <Suspense fallback={null}>
        <LayoutGalleryDialog
          open={layoutGallery.open}
          initialTab={layoutGallery.tab}
          client={client}
          snapshot={snapshot}
          activeCompositionId={studioOpen && !isNewAgentWorkspace && !shownProcess ? shownId : null}
          installedExtensions={installedExtensions}
          currentTheme={{ preset: theme.preset, mode: theme.mode }}
          canManage={!link}
          onApplyTemplate={tpl => applyWorkspaceTemplate(tpl, false)}
          onCreateFromTemplate={tpl => applyWorkspaceTemplate(tpl, true)}
          onClose={() => setLayoutGallery(prev => ({ ...prev, open: false }))}
        />
      </Suspense>
    )}
    {themeStudioOpen && (
      <Suspense fallback={null}>
        <ThemeStudioDialog open={themeStudioOpen} onClose={() => setThemeStudioOpen(false)} />
      </Suspense>
    )}
    <RemoveProjectDialog
      dialogRef={removeDialog}
      removing={removing}
      onCancel={() => setRemoving(null)}
      onConfirm={target => removeProject(target, true)}
    />
    <DisconnectConfirmDialog
      dialogRef={confirmDialog}
      onCancel={() => setConfirming(false)}
      onClose={() => { setConfirming(false); confirmReturn.current?.focus(); }}
      onConfirm={() => useLocalAccess(t.nowLocal)}
    />
  </div></StudioToolbarProvider></StudioCollabContext.Provider></StudioToolsContext.Provider></PanelContext.Provider></ShellContext.Provider></ExternalConversationsContext.Provider>;
}
// Resolve the tab's identity before mounting any project readers. A temporary
// local client could otherwise fetch a broader catalog while pairing is pending.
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
      catch {
        appRoot.render(<div className="empty-state compact" role="alert">
          <p>{getLanguage().t.storageFailed}</p>
        </div>);
        return;
      }
      mount(next);
    }, e => mount(null, getLanguage().t.linkFailed + (accessEnded(e) ? '' : ' ' + humanError(e))));
  }
});
