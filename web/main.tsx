const Reviews = lazy(() => import('./review.js'));
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { createRoot } from 'react-dom/client';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import { BrowserApiError, BrowserClient, type BrowserConnection, type BrowserProcessReport, type ProjectSummary, type WorkspaceSnapshot } from '../src/browser.js';
import { Home, projectName as name, trapTab } from './home.js';
import { storeAgentTab, storedAgentTab, type AgentTab } from './agent-tab.js';
import { TableText, type TextRequest } from './table-text.js';
import { PanelContext, type PanelDraft } from './studio-panel.js';
import type { UiLocation } from '../src/ui-context.js';
import { fileIcon, ProjectNavigation, sourceLabels, type PlaceRow, type Section, type SourceRow } from './project.js';
import { sourceItems, tablePath, sourceRowOrder, useProjectFiles, type SourceItem } from './sources.js';
import { savedForm, saveForm, useLiveValues, type Prepared } from '@rho-workspace/plugin-kernel/ui-light';
import { ExternalConversationsContext, useExternalConversations } from './external-conversations.js';
import { workAgent, workSessions } from '../src/external-work.js';
import { setPendingExtensionSource } from './extensions.js';
import type { InstalledExtension } from '../src/extensions.js';
import { agentDisplayName, brandOf, ProviderMark } from './brand-marks.js';
import { useAgentSessionsNow, type AgentNow } from './agent-now.js';
import { ConnectTrigger, ExternalAgentsSection, useConnectSummary } from './connection-status.js';
import { buildStudioAgents, collectLiveSubLoci, resolveWorkspacePresences, type RunningSessionNow } from '../src/studio-agents.js';
import { StudioCollabContext, type IntentPreviewItem, type StudioCollabValue } from './studio-collab.js';
import { studioViewId } from './process-context.js';
import { projectNotesPath } from '../src/project-notes.js';
import { useProjectNotes } from './use-project-notes.js';
import { compositionName, customConversationTitle, defaultWorkspace, fileKey, openExtensionInWorkspace, openInWorkspace, processComposition, processConversation, renameComposition, renameConversationTitle, subscribeCustomNames } from './canvas.js';
import { Icon, type IconName } from './icons.js';
import { pathIcon } from './agent-work.js';
import { boundResource } from './executions.js';
import { addFigureTable, addNewNotebook, addNewTerminal, addNotebook, addProjectNotebook, addObject, addSessionView, addTool, canExplore, createWorkspace, loadTable, notebookNames, notebookOn, scriptLanguage, scriptPrepared, sessionTitles, sessionViewOn, toolOn, type Language, type SessionView, type Tool } from './explore.js';
import { StudioToolsContext, useServerSources, type StudioTools } from './studio-tools-context.js';
import type { FilePlacement, ResourceTarget, ServerFileTarget } from './canvas.js';
import type { Command, CommandGroup } from './commands.js';
import { pluginPresentation } from '../src/plugin-presentation.js';
import { ProjectList, ProjectSwitcher, listedProjects, useProjectStates } from './project-list.js';
import { isDocumentImeCancelBlocked, isImeComposing, shortcut, useImeGuard } from './platform.js';
import { ShellContext, shellServices } from './shell-services.js';
import { comparisonSource, staleTable, requestTableCompare } from './table-compare-link.js';
import type { FigureAsk, FigureTableDataset } from '@rho-workspace/plugin-figures/ui';
import { ActionButton, AnchoredPopover, easings, HoldButton, RollingNumber, springs } from './ui/index.js';
import { initTheme, themeModes, themePresets, useTheme } from './theme.js';
import { useVisualLensSync } from './visual-lens.js';
import type { VisualPage } from '../src/visual/types.js';
import type { RoutedAction, WindowCoordinator } from './window-coordinator.js';
import './theme.css';
import './ui/ui.css';
import './themes.css';
import './plugins.css';
import './access.css';

initTheme();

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
const CommandPalette = lazy(() => import('./commands.js').then(module => ({ default: module.CommandPalette })));
const PluginCatalog = lazy(() => import('./plugins.js').then(module => ({ default: module.PluginCatalog })));
const PluginNavigation = lazy(() => import('./plugins.js').then(module => ({ default: module.PluginNavigation })));
const AgentRequest = lazy(() => import('./agents.js').then(module => ({ default: module.AgentRequest })));
const ProjectSkillsPage = lazy(() => import('./project-skills.js').then(module => ({ default: module.SkillsPage })));
const RhoSkillsPage = lazy(() => import('./skills.js').then(module => ({ default: module.RhoSkillsPage })));
const ProcessStudio = lazy(() => import('./studio-process.js').then(module => ({ default: module.ProcessStudio })));
const ProcessesPage = lazy(() => import('./processes.js').then(module => ({ default: module.ProcessesPage })));
const PageAdd = lazy(() => import('./page-add.js').then(module => ({ default: module.PageAdd })));
const StudioAgentsBar = lazy(() => import('./studio-agents-bar.js').then(module => ({ default: module.StudioAgentsBar })));
const ThemeSwitcher = lazy(() => import('./theme-switcher.js').then(module => ({ default: module.ThemeSwitcher })));

const sessionKey = 'rho.browser.session.v1', projectKey = 'rho.browser.project.v1';
const validHashPages = new Set(['overview', 'studio', 'graph', 'skills', 'review', 'agent', 'settings', 'console', 'notebook', 'rho-skills', 'files', 'plugins', 'processes']);
interface HashAddress {
  project: string | null;
  page: string | null;
  workspace: string | null;
  conversation: string | null;
  panel: 'none' | 'agent' | 'notes' | null;
  replayAt: number | null;
  chrome: 'full' | 'stage' | 'companion';
  win: string | null;
  views: string[] | null;
  view: string | null;
  note: string | null;
  lines: string | null;
}
function parseAddress(hash = location.hash): HashAddress {
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const rawPage = params.get('page');
  const rawPanel = params.get('panel');
  const rawReplayAt = params.get('replayAt');
  const rawWorkspace = params.get('workspace');
  const rawChrome = params.get('chrome');
  const rawWin = params.get('win');
  const rawViews = params.get('views');
  const rawView = params.get('view');
  const rawNote = params.get('note');
  const rawLines = params.get('lines');
  const parsedViews = rawViews
    ? rawViews.split(',').map(s => s.trim()).filter(s => /^[A-Za-z0-9._:@-]{1,128}$/.test(s)).slice(0, 32)
    : null;
  return {
    project: params.get('project'),
    page: rawPage && validHashPages.has(rawPage) ? rawPage : null,
    workspace: rawWorkspace && /^[A-Za-z0-9._:@-]{1,128}$/.test(rawWorkspace) ? rawWorkspace : null,
    conversation: params.get('conversation'),
    panel: rawPanel === 'none' || rawPanel === 'agent' || rawPanel === 'notes' ? rawPanel : null,
    replayAt: rawReplayAt !== null && /^\d+$/.test(rawReplayAt) ? Number(rawReplayAt) : null,
    chrome: rawChrome === 'companion' ? 'companion' : rawChrome === 'stage' ? 'stage' : 'full',
    win: rawWin && /^[A-Za-z0-9._-]{4,64}$/.test(rawWin) ? rawWin : null,
    views: parsedViews && parsedViews.length ? parsedViews : null,
    view: rawView && /^[A-Za-z0-9._:@-]{1,128}$/.test(rawView) ? rawView : null,
    note: rawNote && /^[A-Za-z0-9._:@-]{1,128}$/.test(rawNote) ? rawNote : null,
    lines: rawLines && /^[1-9][0-9]{0,5}(?:-[1-9][0-9]{0,5})?$/.test(rawLines) ? rawLines : null,
  };
}
// Addresses identify retained records, never credentials or an instruction to run work.
function address(projectId?: string | null, conversationId?: string | null, conversationStudio = false) {
  const url = new URL(location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  if (projectId) fragment.set('project', projectId);
  else {
    fragment.delete('project'); fragment.delete('page'); fragment.delete('workspace');
    fragment.delete('panel'); fragment.delete('replayAt');
  }
  if (conversationStudio) {
    fragment.set('page', 'studio');
    for (const field of ['workspace', 'view', 'replayAt']) fragment.delete(field);
  }
  if (projectId && conversationId) fragment.set('conversation', conversationId); else fragment.delete('conversation');
  url.hash = fragment.toString();
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}
// Opening this page on this machine is the access: the service answers a same-origin request as
// the local person, so there is no link, code or credential to carry. A narrower, expiring link
// stays available for a shared or subfolder-scoped tab; only then does the fragment hold a code,
// which no request or Referer carries.
const linked = new URLSearchParams(location.hash.slice(1)), linkCode = linked.get('pair');
if (linkCode !== null) { linked.delete('pair'); history.replaceState(null, '', location.pathname + location.search + (linked.size ? '#' + linked.toString() : '')); }
// The service records that person as `browser:local`; naming it here lets owners tell their own
// changes and undo from another tab's.
const localConnection: BrowserConnection = { url: location.origin, principalId: 'browser:local' };
function restoreSession(): BrowserConnection | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(sessionKey) ?? 'null');
    return saved && saved.url === location.origin && /^[a-f0-9]{64}$/.test(saved.token) && Date.parse(saved.expiresAt) > Date.now() && Array.isArray(saved.methods) ? saved : null;
  } catch { return null; }
}
function humanError(error: unknown) {
  // A request that never reached the service says so, not in the browser's own words.
  if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) return 'Rho did not answer at this address.';
  return error instanceof Error ? error.message : 'The request could not be confirmed. Reconnect to inspect the owner state.';
}
// Only a rejected credential ends this tab's access; scope and network failures keep it.
function accessEnded(error: unknown) { const e = error as { kind?: string; error?: { kind?: string } } | null; return (e?.error?.kind ?? e?.kind) === 'unauthorized'; }
function clock(date: Date, seconds = false) { return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hourCycle: 'h23' }); }
function until(iso: string) {
  const at = new Date(iso), next = new Date(), today = next.toDateString(); next.setDate(next.getDate() + 1);
  return (at.toDateString() === today ? 'Today' : at.toDateString() === next.toDateString() ? 'Tomorrow' : at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(at.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })) + ' at ' + clock(at);
}
type Phase = 'connecting' | 'live' | 'offline';
// Where the person was in a project: switching back from the projects list returns there.
interface Place { screen: 'project' | 'plugins'; overview: boolean; section: Section; category: SourceRow; shownFile: { row: SourceRow; key: string } | null; compositionId: string; pluginId: string }
function App({ initialLink, linkNotice }: { initialLink: BrowserConnection | null; linkNotice?: string }) {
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
  // The panel beside the work holds one thing at a time: the Agent's conversation or the project's
  // notes. Opening one puts the other away; neither closing cancels or saves anything.
  const [side, setSide] = useState<'agent' | 'notes' | null>(null);
  const agentOpen = side === 'agent', notesOpen = side === 'notes';
  const setAgentOpen = (next: boolean | ((open: boolean) => boolean)) => setSide(now => (typeof next === 'function' ? next(now === 'agent') : next) ? 'agent' : now === 'agent' ? null : now);
  const showNotes = (open: boolean) => setSide(now => open ? 'notes' : now === 'notes' ? null : now);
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
  const [error, setError] = useState(''), [projectLoadError, setProjectLoadError] = useState('');
  const [homeFocus, setHomeFocus] = useState(false), [homeCreate, setHomeCreate] = useState(0), [mainFocus, setMainFocus] = useState(false);
  const [installedExtensions, setInstalledExtensions] = useState<Array<{ id: string; title: string; enabled: boolean }>>([]);
  const [compositionId, setCompositionId] = useState(''), [openView, setOpenView] = useState<string | FilePlacement>(''), [openFollowed, setOpenFollowed] = useState(false), [overview, setOverview] = useState(false), [section, setSection] = useState<Section>('overview');
  // About from a view opens that plugin and offers the way back to the project.
  const [pluginId, setPluginId] = useState(''), [pluginReturn, setPluginReturn] = useState(false);
  const [graphResource,setGraphResource]=useState<{id:string;version:string}|null>(null);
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
  const [chrome, setChrome] = useState<'full' | 'stage' | 'companion'>(() => parseAddress().chrome);
  const [companionWindowId, setCompanionWindowId] = useState<string | null>(() => parseAddress().win);
  const [companionViews, setCompanionViews] = useState<string[] | null>(() => parseAddress().views);
  const [windowLayoutKey, setWindowLayoutKey] = useState('');
  const windowCoordinatorRef = useRef<WindowCoordinator | null>(null);
  const [deepLinkFocus, setDeepLinkFocus] = useState<{ view: string | null; note: string | null; lines: string | null }>(() => {
    const parsed = parseAddress();
    return { view: parsed.view, note: parsed.note, lines: parsed.lines };
  });
  const [stepsSlot, setStepsSlot] = useState<HTMLDivElement | null>(null);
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
  const agentTrigger = useRef<HTMLButtonElement>(null), notesTrigger = useRef<HTMLButtonElement>(null);
  // Closing the Agent panel returns focus to the button that shows it, at the end of the tabs' bar.
  const agentReturn = () => agentTrigger.current?.focus();

  // Elements behind the open palette are inert, so a command that moves focus waits for it to close.
  const afterCommands = useRef<(() => void) | null>(null);
  // A file can finish opening after a later navigation. Keep its placement in
  // Studio without pulling the person back from the destination they chose.
  const fileNavigation = useRef(0);
  const current = useRef(project); current.current = project;
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 767px)').matches);
  function live() { setPhase('live'); setReadAt(new Date()); setOfflineAt(null); }
  function lost(e: unknown) {
    if (accessEnded(e)) { useLocalAccess('That link is no longer valid. This tab uses this machine. Reconnecting only reads again.'); return; }
    setPhase('offline'); setOfflineAt(at => at ?? new Date()); setError(humanError(e));
  }
  function chooseProject(next: ProjectSummary, restoreLayout = false, updateAddress = true) {
    fileNavigation.current++;
    if (next.id !== project?.id) {
      setSnapshot(null); setProjectLoadError(''); setFilesFilter('all'); setCompositionId(''); setPluginId(''); setFollowing(false);
      setNoticeEntry(n => (n && n.projectId === null ? n : null));
    }
    // The project opens on its own question, not on whichever layout was last open:
    // a person arriving should see what the work is and where it stands.
    if (!restoreLayout) sessionStorage.removeItem('rho.layout.v1:' + connection?.principalId + ':' + next.id);
    const retainedLayout = restoreLayout ? sessionStorage.getItem('rho.layout.v1:' + connection?.principalId + ':' + next.id) : null;
    const retainedReview = restoreLayout && sessionStorage.getItem('rho.review.open:' + connection?.principalId + ':' + next.id) === 'true';
    setReviewId(''); setReviewAnchor(null); setSection(retainedReview ? 'review' : 'overview'); setOverview(retainedReview || !retainedLayout); if (retainedLayout) setCompositionId(retainedLayout); setPluginReturn(false);
    sessionStorage.setItem(projectKey, next.id); setProject(next); setScreen('project');
    if (updateAddress) address(next.id);
    if (matchMedia('(max-width: 767px)').matches) setNavigation(false);
  }
  function applyAddress(target: HashAddress, list: ProjectSummary[], initial: boolean) {
    fileNavigation.current++;
    setChrome(target.chrome);
    setCompanionWindowId(target.win);
    setCompanionViews(target.views);
    if (target.page === 'processes' && !link) {
      setFollowing(false);
      setScreen('processes');
      if (initial) live();
      return;
    }
    const chosen = list.find(p => p.id === (target.project ?? (initial ? sessionStorage.getItem(projectKey) : current.current?.id)));
    if (!chosen) {
      if (initial && target.project && !current.current) { setNotice('This project is not available to this tab. No conversation was opened.', 'global'); live(); }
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
  useEffect(() => {
    if (!client) return;
    const abort = new AbortController();
    setPhase('connecting');
    client.call('project.list', {}, abort.signal).then(list => {
      setProjects(list);
      applyAddress(parseAddress(), list, true);
    }).catch(e => { if (!abort.signal.aborted) lost(e); });
    return () => abort.abort();
  }, [client, reconnect]);
  useEffect(() => {
    const onHash = () => applyAddress(parseAddress(), projectsRef.current, false);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [link]);
  useEffect(() => {
    if (!project || !client) return;
    setProjectLoadError('');
    if (project.missingRoot) {
      setProjectLoadError(`The project folder (${project.root}) could not be found on disk.`);
      live();
      return;
    }
    const abort = new AbortController(); setPhase('connecting');
    let observed = false;
    (async () => {
      try {
        for await (const value of client.observe(project.id).observe(abort.signal)) {
          if (abort.signal.aborted) return;
          observed = true;
          setProjectLoadError('');
          // Each Agent with access carries the name the page shows for it, so every view names it alike.
          const agents = value.agents?.map(a => ({ ...a, name: agentDisplayName(a.label ?? 'Agent') }));
          // Only the activity feed and, at a slower cadence, external
          // observations advance during a burst of document reads.
          if (value.workspaceCursor !== undefined) {
            setSnapshot({ ...value, agents, cursor: value.workspaceCursor });
          } else {
            setSnapshot({ ...value, agents });
            setProject(value.project);
            setProjects(list => list.map(p => p.id === value.project.id ? value.project : p));
          }
          live();
        }
      } catch (e) {
        if (abort.signal.aborted) return;
        const kind = (e as { error?: { kind?: string }; kind?: string })?.error?.kind ?? (e as { kind?: string })?.kind;
        if (kind === 'not_found') {
          if (observed) {
            // Removed from Rho in another tab or by a command: this tab returns to the projects.
            const gone = project; setProjects(list => list.filter(p => p.id !== gone.id)); leaveProject(); setNotice(name(gone) + ' is no longer listed in Rho. Its folder is as it was; open it again to list it.', 'global'); live();
          } else {
            setProjectLoadError(humanError(e));
            live();
          }
        } else {
          setProjectLoadError(humanError(e));
          lost(e);
        }
      }
    })();
    return () => abort.abort();
  }, [client, project?.id, project?.missingRoot, reconnect]);
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (!connection || confirming) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setCommands(value => !value); }
    }
    function openFromFrame() {
      if (!connection || confirming) return;
      setCommands(true);
    }
    function offline() { setPhase('offline'); setOfflineAt(at => at ?? new Date()); setError('This browser reports no network connection.'); }
    window.addEventListener('keydown', key); window.addEventListener('rho-open-commands', openFromFrame); window.addEventListener('offline', offline);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('rho-open-commands', openFromFrame); window.removeEventListener('offline', offline); };
  }, [connection, confirming]);
  const canListExtensions = !!snapshot?.catalog.operations.some(o => o.method === 'extension.list' && o.state === 'available' && o.authorized);
  useEffect(() => {
    if (!project || !client || !canListExtensions) { setInstalledExtensions([]); return; }
    let alive = true;
    client.call('extension.list', { projectId: project.id }).then(
      res => { if (alive) setInstalledExtensions(res.plugins.map(p => ({ id: p.id, title: p.title || p.id, enabled: p.enabled }))); },
      () => { if (alive) setInstalledExtensions([]); },
    );
    return () => { alive = false; };
  }, [client, project?.id, canListExtensions, screen]);
  useEffect(() => {
    const media = matchMedia('(max-width: 767px)');
    function change() { setNarrow(media.matches); setNavigation(!media.matches); }
    change(); media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  // Between 768 and 1023 a layout needs the width: the project navigation folds away while one
  // is open and comes back with the Overview. On medium widths (<= 1120px), opening the right
  // Agent or Notes panel also folds the left sidebar so main content stays unobstructed.
  const layoutOpen = screen === 'project' && !overview;
  useEffect(() => { if (!narrow && matchMedia('(max-width: 1023px)').matches) setNavigation(!layoutOpen); }, [layoutOpen, narrow]);
  // Preserve the reading pane when a docked conversation outgrows the window.
  // Opening navigation manually still works, and closes the dock at this width.
  useEffect(() => {
    if (narrow || !(agentOpen || notesOpen)) return;
    const width = matchMedia('(max-width: 1120px)');
    const fit = () => { if (width.matches) setNavigation(false); };
    fit();
    width.addEventListener('change', fit);
    return () => width.removeEventListener('change', fit);
  }, [agentOpen, notesOpen, narrow]);
  useEffect(() => {
    function close(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key !== 'Escape' || isImeComposing(event) || commands || confirming) return;
      if (context) { setContext(false); contextTrigger.current?.focus(); }
      else if (agentOpen) { setAgentOpen(false); agentReturn(); }
      else if (notesOpen) { showNotes(false); notesTrigger.current?.focus(); }
      else if (narrow && navigation) { setNavigation(false); navigationTrigger.current?.focus(); }
    }
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [context, side, narrow, navigation, commands, confirming]);
  useEffect(() => {
    if (commands && narrow) { setNavigation(false); setContext(false); }
    if (commands) dialog.current?.showModal(); else if (dialog.current?.open) dialog.current.close();
  }, [commands]);
  useEffect(() => { if (confirming) confirmDialog.current?.showModal(); else if (confirmDialog.current?.open) confirmDialog.current.close(); }, [confirming]);
  // The sheet leaves with the home page; once it is gone, focus moves to the project instead of the document body.
  useEffect(() => { if (mainFocus) { setMainFocus(false); document.getElementById('main')?.focus(); } }, [mainFocus]);
  function command(run: () => void) { setCommands(false); run(); }
  function runCommand(next: Command) { command(next.run); }
  // The Commands button is in the sidebar; with the sidebar away, the palette and its confirmations return to the navigation button.
  const commandReturn = () => (narrow || !navigation ? navigationTrigger : commandTrigger).current;
  function reread() { setError(''); setReconnect(v => v + 1); }
  // Disconnecting forgets this tab's credential only; server authorization, projects and work are unchanged.
  function askDisconnect(trigger: HTMLElement | null) { confirmReturn.current = trigger; setCommands(false); setConfirming(true); }
  function opened(next: ProjectSummary) {
    setProjects(list => list.some(p => p.id === next.id) ? list : [...list, next]); chooseProject(next); setMainFocus(true);
  }
  // Opening a layout may name the view to bring forward: from the project page a
  // person picks an artifact, not a tab.
  // A view brought while following only changes what is shown; one the person opens is held.
  function place(id: string, view?: string | FilePlacement, followed = false) { fileNavigation.current++; if (project) { sessionStorage.removeItem('rho.review.open:' + connection?.principalId + ':' + project.id); sessionStorage.setItem('rho.layout.v1:' + connection?.principalId + ':' + project.id, id); sessionStorage.setItem(studioKey(project.id), id); if (!processConversation(id)) sessionStorage.setItem(workspaceKey(project.id), id); } setCompositionId(id); setOpenView(view ?? ''); setOpenFollowed(followed); setOverview(false); setScreen('project'); }
  // A workspace the person opens is their choice; following goes on only in the one it follows into.
  function layout(id: string, view?: string | FilePlacement) { if (id !== followTarget.current) setFollowing(false); place(id, view); }
  // The workspace the person and the Agent share in this tab: the one on screen, the one last
  // open here, the first, or a new one.
  // A conversation's Studio is the work's, not a place files are opened into.
  const workspaceKey = (projectId: string) => 'rho.workspace.v1:' + connection?.principalId + ':' + projectId;
  const studioKey = (projectId: string) => 'rho.studio.v1:' + connection?.principalId + ':' + projectId;
  function sharedWorkspace() {
    const here = composition?.compositionId ?? compositionId;
    if (screen === 'project' && !overview && here && !processConversation(here)) return here;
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
      address(project.id, target, true);
      const view = inspection?.conversationId === target && inspection.path ? studioViewId(inspection.path) : undefined;
      if (agentOpen && target !== selected) setSelectedConversation(target);
      layout(processComposition(target), view);
    } else layout(page?.compositionId ?? sharedWorkspace());
  }
  function showOverview() { fileNavigation.current++; if (project) sessionStorage.removeItem('rho.review.open:' + connection?.principalId + ':' + project.id); setFollowing(false); setSection('overview'); if (project) sessionStorage.removeItem('rho.layout.v1:' + connection?.principalId + ':' + project.id); setOverview(true); setScreen('project'); }
  // The Agent page on one of its lists: every conversation, or the Agents themselves.
  function showAgentPage(tab: AgentTab) { setAgentTab(tab); storeAgentTab(tab); showSection('agent'); }
  function showSection(next: Section) { if(next==='review'){setReviewId('');setReviewAnchor(null);} showOverview(); if (project && next === 'review') sessionStorage.setItem('rho.review.open:' + connection?.principalId + ':' + project.id, 'true'); setScreen('project'); setSection(next); }
  // The Graph keeps following the Agent's turn; the workspace keeps receiving its files.
  function showGraph() { setGraphResource(null); const was = following; showSection('graph'); if (was) setFollowing(true); }
  // The Console, opened at one message's commands when a board asks for them.
  // The Console, the Notebook, the folders, a kind of file and a file itself are views of the
  // person's workspace in Studio, put there or brought forward. A tab that may not arrange a
  // workspace keeps the pages they had before.
  function showConsole(turn?: string) { setConsoleTurn(turn ?? null); if (arrangeable) toolOnPage(sharedWorkspace(), 'console'); else showSection('console'); }
  function showNotebook(notebook?: string | null, language?: Language) {
    if (!arrangeable || !sessions || !snapshot) { showSection('notebook'); return; }
    const page = sharedWorkspace();
    if (notebook === undefined) { notebookOnPage(page); return; }
    // An Overview cell opens the notebook that actually ran it, including the Project notebook.
    const put = notebook === null ? addProjectNotebook(client!, snapshot.project.id, page)
      : addNewNotebook(client!, snapshot.project.id, page, undefined, { notebook, title: notebookNames(snapshot.compositions)[notebook] });
    put.then(id => {
      const destination = { compositionId: page, viewId: id, existing: true, sessionNotebook: notebook, sessionLanguage: language };
      layout(page, destination);
    }, error => setNotice('The Notebook could not be opened. ' + (error instanceof Error ? error.message : '')));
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
  // Opens a file in a workspace and shows it there, or says why it could not.
  async function openIn(workspace: string, target: string | ResourceTarget | ServerFileTarget, into?: string) {
    if (!snapshot) return;
    const path = typeof target === 'string' ? target : target.path;
    const request = ++fileNavigation.current;
    return openInWorkspace(client, snapshot, workspace, target, into).then(placed => {
      if (!placed) {
        const semFig = /\.rds$/i.test(path) ? installedExtensions.find(e => e.id === 'yulab.semantic-figures' && e.enabled) : undefined;
        if (semFig && arrangeable) {
          setNotice(path + ' · Open saved R figure/tree objects in Semantic figures.', snapshot.project.id, {
            label: 'Open Semantic figures',
            run: () => { setNotice(''); void openPluginInStudio(semFig.id, undefined, path); },
          });
        } else {
          setNotice(path + ' · Rho has no built-in viewer for this file type yet.', snapshot.project.id);
        }
      } else if (request === fileNavigation.current && current.current?.id === snapshot.project.id) {
        setNotice('');
        layout(placed.compositionId, placed);
        return placed;
      }
    },
      error => {
        if (request !== fileNavigation.current || current.current?.id !== snapshot.project.id) return;
        if (typeof target !== 'string' && 'server' in target) throw error;
        if (typeof target === 'string' && tablePath(path) && error instanceof BrowserApiError && ['invalid', 'limit'].includes(error.error.kind)) {
          setTableText({ projectId: snapshot.project.id, path, problem: error.message });
        } else setNotice(path + ' · ' + (error instanceof Error ? error.message : 'It could not be opened.'), snapshot.project.id);
      });
  }
  async function openPluginInStudio(pluginId: string, entryId?: string, initialSource?: string) {
    if (!snapshot || !client || !arrangeable) return;
    try {
      if (initialSource) setPendingExtensionSource(pluginId, initialSource);
      const plugin = await client.call('extension.describe', { projectId: snapshot.project.id, pluginId }) as unknown as InstalledExtension;
      const targetEntry = entryId || plugin.manifest.views[0]?.id;
      if (!targetEntry) { setNotice(`${plugin.title} has no Studio view; use its operations from your Agent.`); return; }
      const opened = await openExtensionInWorkspace(client, snapshot, sharedWorkspace(), plugin, targetEntry);
      layout(opened.compositionId, opened.viewId);
    } catch (error) { setNotice('The plugin could not be opened in Studio. ' + (error instanceof Error ? error.message : String(error))); }
  }
  // One of the project's own tools on a page of the person's: put there, or brought forward.
  function toolOnPage(page: string, tool: Tool, into?: string) {
    if (!snapshot) return;
    const title = tool === 'console' ? 'Terminal' : tool === 'files' ? 'Files' : sourceLabels[tool.slice(5) as SourceRow];
    const files = tool === 'files' && toolOn(tool, snapshot.compositions.find(c => c.compositionId === page)?.views);
    addTool(client!, snapshot.project.id, page, tool, title, into).then(id => {
      layout(page, tool === 'files' ? { compositionId: page, viewId: id, existing: files === id } : id);
    }, error => setNotice(title + ' could not be added. ' + (error instanceof Error ? error.message : '')));
  }
  useEffect(() => setPrepared(null), [project?.id]);
  // The person's own pages can be made and arranged when this tab may write layouts.
  const arrangeable = !!snapshot?.catalog.operations.some(o => o.method === 'composition.apply' && o.authorized && o.state === 'available');
  // The live sessions can be worked in from this tab.
  const sessions = !!snapshot && snapshot.catalog.plugins.some(p => p.id === 'kernel') && canExplore(snapshot);
  // A Studio page of the person's own, empty until they add a view to it.
  function newWorkspace() {
    if (!snapshot) return;
    createWorkspace(client!, snapshot.project.id, snapshot.compositions.map(c => c.compositionId))
      .then(id => layout(id), error => setNotice('A new workspace could not be made. ' + (error instanceof Error ? error.message : '')));
  }
  // Closing a workspace of the person's: its views go with it, as closing each would, so its
  // terminals hang up; its files, documents, sessions and conversations stay. Undo brings it back.
  const [, bumpCustomNames] = useState(0);
  useEffect(() => subscribeCustomNames(() => bumpCustomNames(n => n + 1)), []);
  const [editingStudioTitle, setEditingStudioTitle] = useState<string | null>(null);
  const [chatSkillInsert, setChatSkillInsert] = useState<{ name: string; seq: number } | null>(null);
  function useSkillInChat(skillName: string) {
    setChatSkillInsert(prev => ({ name: skillName, seq: (prev?.seq ?? 0) + 1 }));
    setAgentOpen(true);
    setContext(false);
  }
  const studioTitleIme = useImeGuard();
  const studioTitleInput = useRef<HTMLInputElement | null>(null), studioTitleCancelled = useRef(false);
  useEffect(() => setEditingStudioTitle(null), [compositionId, project?.id]);
  const [closedWorkspace, setClosedWorkspace] = useState<{ projectId: string; id: string; version: number } | null>(null);
  const closingWorkspace = useRef<string | null>(null);
  useEffect(() => { if (!closedWorkspace) return; const timer = setTimeout(() => setClosedWorkspace(null), 15000); return () => clearTimeout(timer); }, [closedWorkspace]);
  function closeWorkspace(id: string) {
    const page = snapshot?.compositions.find(c => c.compositionId === id);
    if (!snapshot || !page || processConversation(id)) return;
    const projectId = snapshot.project.id;
    for (const view of page.views) { const terminal = (view.props as { terminal?: unknown } | undefined)?.terminal; if (view.component === 'rho.console' && typeof terminal === 'string') void client!.call('console.terminal.close' as never, { projectId, terminalId: terminal } as never).catch(() => {}); }
    closingWorkspace.current = id;
    client!.call('composition.delete', { projectId, compositionId: id, expectedVersion: page.version, changeId: 'close-' + id + '-' + crypto.randomUUID().slice(0, 8) })
      .then(result => { setNotice(''); setClosedWorkspace({ projectId, id, version: (result as { version: number }).version }); },
        error => { closingWorkspace.current = null; setNotice(compositionName(id, projectId) + ' could not be closed. ' + (error instanceof Error ? error.message : '')); });
  }
  function reopenWorkspace() {
    const closed = closedWorkspace;
    setClosedWorkspace(null);
    if (!closed) return;
    client!.call('composition.undo', { projectId: closed.projectId, compositionId: closed.id, expectedVersion: closed.version, changeId: 'reopen-' + closed.id + '-' + crypto.randomUUID().slice(0, 8) })
      .then(() => { if (current.current?.id === closed.projectId) layout(closed.id); }, error => setNotice(compositionName(closed.id, closed.projectId) + ' could not be brought back. ' + (error instanceof Error ? error.message : '')));
  }
  // Removing a project takes it off Rho's list: a project is a folder, and its folder and files are
  // not touched. What Rho runs in it (an Agent answering, live sessions, terminals, commands) is
  // counted by the service first; the person is asked before each is stopped. Undo lists it again.
  type Running = { conversations: number; sessions: number; terminals: number; commands: number };
  const [removing, setRemoving] = useState<{ project: ProjectSummary; running: Running; busy: boolean; problem: string } | null>(null);
  const [removedProject, setRemovedProject] = useState<{ project: ProjectSummary; stopped: Running } | null>(null);
  const removeDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (removing) { if (!removeDialog.current?.open) removeDialog.current?.showModal(); } else if (removeDialog.current?.open) removeDialog.current.close(); }, [!!removing]);
  useEffect(() => { if (!removedProject) return; const timer = setTimeout(() => setRemovedProject(null), 15000); return () => clearTimeout(timer); }, [removedProject]);
  const runningWords = (n: Running) => ([[n.conversations, 'Agent answering', 'Agents answering'], [n.sessions, 'live session', 'live sessions'], [n.terminals, 'terminal', 'terminals'], [n.commands, 'running command', 'running commands']] as const)
    .filter(([count]) => count).map(([count, one, many]) => `${count} ${count === 1 ? one : many}`).join(', ');
  function removeProject(target: ProjectSummary, stop = false) {
    if (stop) setRemoving(now => now && { ...now, busy: true, problem: '' });
    client!.call('project.remove', { projectId: target.id, ...(stop ? { stop: true } : {}) }).then(result => {
      setRemoving(null); setNotice('');
      places.current.delete(target.id);
      setProjects(list => list.filter(p => p.id !== target.id));
      if (current.current?.id === target.id) leaveProject();
      setRemovedProject({ project: result.project, stopped: result.stopped });
    }, e => {
      const error = (e as { error?: { kind?: string; message?: string; details?: { running?: Running } } }).error;
      if (error?.kind === 'conflict' && error.details?.running) setRemoving({ project: target, running: error.details.running, busy: false, problem: stop ? error.message ?? '' : '' });
      else {
        // A page newer than the service it is in front of asks for an operation the service lacks.
        setRemoving(null); setNotice(error?.message === 'Unknown API operation.' ? 'This Rho service is older than this page and does not remove projects yet. Restart Rho to use it.' : name(target) + ' was not removed. ' + (error?.message ?? humanError(e)), 'global');
        // What the service lists now, in case the project was already gone from it.
        void client!.call('project.list', {}).then(list => { setProjects(list); if (current.current && !list.some(p => p.id === current.current!.id)) leaveProject(); }, () => {});
      }
    });
  }
  // The project on screen is gone from the list: this tab returns to the projects.
  function leaveProject() { sessionStorage.removeItem(projectKey); setProject(null); setSnapshot(null); setFollowing(false); setSide(null); setScreen('home'); setHomeFocus(true); address(); }
  function restoreProject() {
    const removed = removedProject;
    setRemovedProject(null);
    if (!removed) return;
    client!.call('project.restore', { projectId: removed.project.id })
      .then(() => client!.call('project.list', {})).then(setProjects, e => setNotice(name(removed.project) + ' could not be listed again. ' + ((e as { error?: { message?: string } }).error?.message ?? humanError(e)), 'global'));
  }
  // The Notebook on a page of the person's own: beside what is there, or brought forward.
  function notebookOnPage(page: string, into?: string) {
    if (!snapshot) return;
    addNotebook(client!, snapshot.project.id, page, null, into).then(placed => layout(page, placed.id), error => setNotice('The Notebook could not be added. ' + (error instanceof Error ? error.message : '')));
  }
  // Another notebook on a page that has one: its own cells, in the same sessions.
  function newNotebookOnPage(page: string, into?: string) {
    if (!snapshot) return;
    addNewNotebook(client!, snapshot.project.id, page, into).then(id => layout(page, id), error => setNotice('The notebook could not be added. ' + (error instanceof Error ? error.message : '')));
  }
  // Another terminal on a page: its own shell tab in the project folder.
  function newTerminalOnPage(page: string, into?: string) {
    if (!snapshot) return;
    addNewTerminal(client!, snapshot.project.id, page, into).then(id => layout(page, id), error => setNotice('The terminal could not be added. ' + (error instanceof Error ? error.message : '')));
  }
  // The sessions' variables or plots on a page of the person's own, or brought forward.
  function sessionViewOnPage(page: string, kind: SessionView, into?: string) {
    if (!snapshot) return;
    addSessionView(client!, snapshot.project.id, page, kind, into).then(id => layout(page, id), error => setNotice(`The ${sessionTitles[kind]} view could not be added. ` + (error instanceof Error ? error.message : '')));
  }
  // A table or a script explored from where it is shown: it opens on the person's workspace with
  // the Notebook beside it. A table loads into the session as a new value; a script waits in the
  // Notebook's line for the person to check and run.
  function exploreFile(path: string, language: Language) {
    if (!snapshot) return;
    const page = sharedWorkspace(), now = snapshot, projectId = now.project.id;
    openInWorkspace(client!, now, page, path).then(async placed => {
      const notebook = await addNotebook(client!, projectId, page, placed?.viewId ?? null);
      if (scriptLanguage(path)) setPrepared(scriptPrepared(path, language, !!now.documents.find(d => d.path === path)?.dirty));
      else await loadTable(client!, projectId, path, language, notebook.notebook);
      layout(page, notebook.id);
    }).catch(error => setNotice(path + ' · ' + (error instanceof Error ? error.message : 'It could not be explored.')));
  }
  // A value of a live session, looked at from the Notebook page or a conversation's Studio: it opens
  // on the person's workspace beside the Notebook.
  function openObject(language: Language, name: string, notebook?: string) {
    if (!snapshot) return;
    const page = sharedWorkspace(), projectId = snapshot.project.id;
    addNotebook(client!, projectId, page, null).then(() => addObject(client!, projectId, page, language, name, document.getElementById('main')?.clientWidth, notebook)).then(id => layout(page, id),
      error => setNotice(name + ' · ' + (error instanceof Error ? error.message : 'It could not be opened.')));
  }
  // A project file a view links to: in Studio it opens in the workspace on screen, elsewhere in place.
  function openLinked(path: string) {
    const here = studioOpen ? composition?.compositionId ?? compositionId : '';
    if (here && !processConversation(here)) openIn(here, path); else showPath(path);
  }
  // The Agent panel, ready for a new conversation or showing the one chosen.
  function talk(conversationId = 'new') { setSelectedConversation(conversationId); setAgentOpen(true); setContext(false); }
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
    catch (e) { setNotice(e instanceof Error ? e.message : 'The folder could not be added.'); }
    finally { setAddingSource(false); }
  }
  // A choice in the drawer closes it; focus returns to the navigation button unless the choice moves it.
  const pick = (run: () => void) => () => { run(); if (narrow) setNavigation(false); };
  // Leaving a link keeps the page: the same person at the same machine keeps reading the same
  // folders. Only the tab's credential is forgotten, and nothing is resubmitted.
  function useLocalAccess(message = '') {
    sessionStorage.removeItem(sessionKey); confirmReturn.current = null;
    setLink(null); setNotice(message, 'global'); setConfirming(false); setError(''); setReconnect(v => v + 1);
  }
  // The workspace followed into may be asked for before its first view exists; Studio then shows it empty.
  const composition = overview ? undefined : snapshot?.compositions.find(c => c.compositionId === compositionId) ?? (compositionId === followTarget.current || compositionId === defaultWorkspace || processConversation(compositionId) ? undefined : snapshot?.compositions.find(c => !processConversation(c.compositionId)));
  const studioOpen = screen === 'project' && !overview;
  const shownId = composition?.compositionId ?? compositionId, shownProcess = studioOpen ? processConversation(shownId) : null;
  // A layout removed by the Agent leaves this tab too; another tab has its own
  // location and independently observes the same composition change.
  const seenLayouts = useRef<{ projectId: string; ids: Set<string> } | null>(null);
  const deletedLayoutNotice = useRef<{ projectId: string; id: string } | null>(null);
  useEffect(() => {
    if (!snapshot) return;
    const ids = new Set(snapshot.compositions.map(c => c.compositionId)), previous = seenLayouts.current;
    seenLayouts.current = { projectId: snapshot.project.id, ids };
    const removed = deletedLayoutNotice.current;
    if (removed?.projectId === snapshot.project.id && ids.has(removed.id)) {
      setNotice(text => text === compositionName(removed.id, snapshot.project.id) + ' was deleted.' ? '' : text);
      deletedLayoutNotice.current = null;
    }
    if (studioOpen && !processConversation(compositionId) && previous?.projectId === snapshot.project.id && previous.ids.has(compositionId) && !ids.has(compositionId)) {
      const next = snapshot.compositions.find(c => !processConversation(c.compositionId));
      if (next) layout(next.compositionId); else showOverview();
      // The person's own closing offers Undo instead.
      if (closingWorkspace.current !== compositionId) { deletedLayoutNotice.current = { projectId: snapshot.project.id, id: compositionId }; setNotice(compositionName(compositionId, snapshot.project.id) + ' was deleted.'); }
      closingWorkspace.current = null;
    }
  }, [snapshot, compositionId, studioOpen]);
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
  const files = useProjectFiles(client, project && screen !== 'home' ? project.id : undefined, snapshot?.cursor,
    !!shownProcess && !!snapshot?.conversations?.some(c => c.conversationId === shownProcess && c.state === 'running'), snapshot?.activity.cursor);
  // The live sessions' values have a place in Sources wherever this tab may read the sessions.
  const readsValues = !!snapshot?.catalog.operations.some(o => o.method === 'kernel.read' && o.state === 'available' && o.authorized);
  const values = useLiveValues(client, project && screen !== 'home' ? project.id : undefined, snapshot?.cursor, readsValues);
  const externalConversations = useExternalConversations(client, !link && project && snapshot?.project.id === project.id ? project.id : null);
  const activeSnapshot = project && snapshot?.project.id === project.id ? snapshot : null;
  const remote = useServerSources(client, activeSnapshot, arrangeable && screen === 'project', connection.principalId === 'browser:local');
  const agentSessions = useAgentSessionsNow(client, activeSnapshot, externalConversations.sessions);
  const agentNow = agentSessions.primary;
  const connectSummary = useConnectSummary(activeSnapshot, externalConversations.sessions);
  const runningSessions = useMemo((): RunningSessionNow[] => agentSessions.all
    .filter(s => s.running)
    .map(s => ({
      conversationId: s.conversationId,
      title: s.title,
      agent: s.agent,
      running: s.running,
      external: s.external,
      lastAt: s.lastAt ?? null,
      waiting: s.waiting,
      latestAction: s.latest ? {
        verb: s.latest.verb,
        target: s.latest.target ?? null,
        action: s.latest.action,
        operation: s.latest.step.operation ?? null,
        outcome: s.latest.outcome,
      } : null,
      files: s.files,
    })), [agentSessions.all]);
  const studioAgents = useMemo(() => buildStudioAgents({
    connectSummary,
    runningSessions,
    projectRoot: project?.root,
    resolveBrand: brandOf,
  }), [connectSummary, runningSessions, project?.root]);
  const liveSubLoci = useMemo(() => collectLiveSubLoci(connectSummary, runningSessions), [connectSummary, runningSessions]);
  const [previewTick, setPreviewTick] = useState(() => Date.now());
  const rawPreviews = (activeSnapshot as { previews?: IntentPreviewItem[] } | null)?.previews ?? [];
  const activePreviews = useMemo(
    () => rawPreviews.filter(p => Number.isFinite(Date.parse(p.expiresAt)) && Date.parse(p.expiresAt) > previewTick),
    [rawPreviews, previewTick],
  );
  useEffect(() => {
    if (!activePreviews.length) return;
    const soonest = Math.min(...activePreviews.map(p => Date.parse(p.expiresAt)));
    const wait = Math.max(500, soonest - Date.now() + 200);
    const timer = setTimeout(() => setPreviewTick(Date.now()), Math.min(wait, 60_000));
    return () => clearTimeout(timer);
  }, [activePreviews]);
  const studioCollab = useMemo((): StudioCollabValue => {
    const byPrincipal = new Map<string, { name: string; markName: string }>();
    for (const a of connectSummary.agents) {
      for (const p of a.principals) byPrincipal.set(p, { name: a.name, markName: a.markName });
    }
    for (const g of activeSnapshot?.agents ?? []) {
      if (!byPrincipal.has(g.principal)) {
        const raw = g.client?.name && !/^mcp$/i.test(g.client.name) ? g.client.name : g.label ?? 'Agent';
        const display = agentDisplayName(raw);
        byPrincipal.set(g.principal, { name: display, markName: display });
      }
    }
    return {
      loci: liveSubLoci,
      previews: activePreviews,
      agentInfo: (principal: string) => {
        if (!principal.startsWith('agent:')) {
          const isMe = !connection.principalId || principal === connection.principalId || principal === 'browser:local';
          return { name: isMe ? 'You' : principal, markName: isMe ? 'You' : principal, isAgent: false };
        }
        const hit = byPrincipal.get(principal);
        if (hit) return { ...hit, isAgent: true };
        const fallback = agentDisplayName(principal.slice('agent:'.length));
        return { name: fallback, markName: fallback, isAgent: true };
      },
      noteNotice: (projectId, message) => setNotice(message, projectId),
      handoffNote: async (thread, targetConversationId) => {
        const pid = activeSnapshot?.project.id;
        if (!pid || !client) throw new Error('Open the project to ask an Agent.');
        const inRhoConv = targetConversationId
          ?? (panelConversation && !panelConversation.startsWith('ext:') ? panelConversation : null)
          ?? (activeSnapshot.conversations ?? []).find(c => !c.trashedAt)?.conversationId
          ?? null;
        // A handoff request and its conversation message have separate receipts.
        const actionId = crypto.randomUUID();
        const updated = await client.call('annotation.update', {
          projectId: pid,
          annotationId: thread.annotationId,
          expectedVersion: thread.version,
          changeId: 'handoff-' + actionId,
          handoff: { targetConversationId: inRhoConv },
        });
        const { describeAnchor } = await import('@rho-workspace/plugin-annotations/ui');
        const anchorText = describeAnchor(updated);
        const firstText = (updated.messages[0]?.draft.text ?? '').replace(/\s+/g, ' ').trim();
        const prompt = `Please check sticky note ${thread.annotationId} (${anchorText}): "${firstText}". Use annotation.read to inspect its anchor and annotation.reply to respond.`;
        const canSend = !link && !!inRhoConv && activeSnapshot.catalog.operations.some(o => o.method === 'conversation.send' && o.authorized && o.state === 'available');
        if (canSend && inRhoConv) {
          try {
            await client.call('conversation.send', { projectId: pid, conversationId: inRhoConv, changeId: 'note-' + actionId, text: prompt });
          } catch (error) {
            if (error instanceof BrowserApiError) throw error;
            throw new Error('Delivery unconfirmed. Check the conversation before sending again.');
          }
          if (current.current?.id === pid) {
            setSelectedConversation(inRhoConv);
            setAgentOpen(true);
            setContext(false);
          }
          return { mode: 'dispatched', version: updated.version };
        }
        try { await navigator.clipboard.writeText(prompt); }
        catch { throw new Error('Could not copy the prompt. Allow clipboard access or share the note manually.'); }
        return { mode: 'copied', version: updated.version };
      },
      openPath: path => showPath(path),
      clearPreview: async previewId => {
        const pid = activeSnapshot?.project.id;
        if (!pid || !client) return;
        await client.call('workspace.preview.clear', { projectId: pid, previewId } as never);
      },
    };
  }, [connectSummary.agents, activeSnapshot, liveSubLoci, activePreviews, connection.principalId, client, link, panelConversation]);
  // Existing notes also supply the handoff on Overview, even before the first conversation.
  const notesWanted = !!project && snapshot?.project.id === project.id && !link &&
    ((snapshot.conversations?.length ?? 0) > 0 || externalConversations.sessions.length > 0 ||
      notesOpen || files.files.some(f => f.path === projectNotesPath));
  const notes = useProjectNotes(client, notesWanted ? snapshot : null, files, connection.principalId);
  // A session is titled by a person's own rename, else its section of the notes, else its Agent, else its first message.
  const sessionTitle = (c: { conversationId: string; agentTitle?: string | null; title: string }) => customConversationTitle(project?.id, c.conversationId) || notes.titles.get(c.conversationId) || c.agentTitle || c.title || 'Conversation';
  const shownSession = shownProcess ? shownConversations().find(c => c.conversationId === shownProcess) : undefined;
  const shownTitle = shownSession ? sessionTitle(shownSession) : 'Conversation';
  // When the file of an open document changes on disk (an Agent's own editor, another
  // program), opening it again lets its owner take the change into the buffer, merging it with
  // unsaved text where the two changed different lines. Only files seen before are followed.
  const documentFiles = useRef<{ projectId: string; modified: Map<string, string | undefined> } | null>(null);
  useEffect(() => {
    if (!snapshot || !files.readAt) return;
    const projectId = snapshot.project.id, modified = new Map(files.files.map(f => [f.path, f.modifiedAt] as const));
    const before = documentFiles.current?.projectId === projectId ? documentFiles.current.modified : null;
    documentFiles.current = { projectId, modified };
    if (!before) return;
    for (const d of snapshot.documents) {
      if (before.has(d.path) && modified.has(d.path) && before.get(d.path) !== modified.get(d.path))
        client.call('document.open', { projectId, path: d.path }).catch(() => undefined);
    }
  }, [files.readAt]);
  // Where active Agents are in the workspace now: every view touched by any running or recently active Agent.
  const presences = useMemo(() => {
    if (!snapshot || !composition || !studioAgents.items.length) return [];
    return resolveWorkspacePresences({
      agents: studioAgents.items,
      views: composition.views,
      documents: snapshot.documents,
      resources: snapshot.resources,
      viewKeysForPath: p => [fileKey(p), studioViewId(p)],
    });
  }, [studioAgents.items, snapshot?.documents, snapshot?.resources, composition]);
  const folder = { root: connection.root, label: connection.rootLabel ?? connection.root ?? '' };
  useEffect(() => {
    if (link || phase !== 'live' || chrome === 'stage') return;
    let cancelled = false;
    void client.processes().then(r => { if (!cancelled) setProcessSummary(r.summary); }, () => {});
    return () => { cancelled = true; };
  }, [client, link, phase, chrome]);
  const projectVisible = screen !== 'home' && screen !== 'processes' && project;
  // Plugins has its own sidebar; the plugin shown names the page.
  const sidebarName = screen === 'plugins' ? 'Plugin navigation' : 'Project navigation';
  const shownPlugin = screen === 'plugins' && pluginId ? snapshot?.catalog.plugins.find(p => p.id === pluginId) : undefined;
  const pluginTitle = shownPlugin ? pluginPresentation(shownPlugin).displayName : '';
  function choosePlugin(id: string) { setPluginId(id); if (!id) setPluginReturn(false); }
  const connectionNote = (readAt ? (phase === 'offline' ? 'Showing what was read at ' : 'Last read ') + clock(readAt, true) + '. ' : 'Nothing has been read yet. ')
    + (phase === 'offline' ? "Reconnecting only reads again; it doesn't restart Rho or any work." : 'Reading never starts work.');
  // Reconnecting keeps the notice until a read succeeds; the last read stays on screen meanwhile.
  const reconnecting = phase === 'connecting' && offlineAt !== null;
  const seen = readAt ? `You're seeing what was read at ${clock(readAt)}.` : 'Nothing has been read yet.';
  const theme = useTheme();
  const canReview = !!snapshot && ['annotation.create', 'document.open', 'document.edit'].every(method =>
    snapshot.catalog.operations.some(o => o.method === method && o.authorized && o.state === 'available')
  );
  const groups: CommandGroup[] = [
    { label: 'Go to', commands: [
      { id: 'home', label: 'Home', icon: 'home', run: () => setScreen('home') },
      ...(project ? [
        { id: 'overview', label: 'Overview', icon: 'overview', meta: name(project), run: showOverview },
        { id: 'settings', label: 'Project settings', icon: 'context', run: () => showSection('settings') },
        { id: 'agents', label: 'Manage Agents', icon: 'spark', meta: 'Agents & connections', run: () => showAgentPage('agents') },
        { id: 'conversations', label: 'Conversations', icon: 'chat', meta: name(project), run: () => showAgentPage('conversations') },
        ...(canReview ? [{ id: 'review', label: 'Review results', icon: 'question', run: () => showSection('review') }] satisfies Command[] : []),
        { id: 'plugins', label: 'Plugins', icon: 'plugins', run: plugins },
        { id: 'rho-skills', label: 'Built-in Rho Skills', icon: 'tool', run: () => showSection('rho-skills') },
      ] satisfies Command[] : projects.length > 0 ? [
        { id: 'plugins', label: 'Plugins', icon: 'plugins', meta: name(projects[0]!), run: () => { chooseProject(projects[0]!); plugins(); } },
        { id: 'rho-skills', label: 'Built-in Rho Skills', icon: 'tool', meta: name(projects[0]!), run: () => { chooseProject(projects[0]!); showSection('rho-skills'); } },
      ] satisfies Command[] : []),
      { id: 'open', label: project ? 'Open another project…' : 'Open a project…', icon: 'folder', run: () => { afterCommands.current = () => setHomeFocus(true); setScreen('home'); } },
    ] },
    { label: 'View', commands: [
      ...(narrow ? [{ id: 'navigation', label: 'Show navigation', icon: 'sidebar', run: () => setNavigation(true) }] satisfies Command[]
        : projectVisible ? [{ id: 'navigation', label: (navigation ? 'Hide ' : 'Show ') + sidebarName.toLowerCase(), icon: 'sidebar', run: () => setNavigation(v => !v) }] satisfies Command[] : []),
      { id: 'context', label: (context && !feedbackContext ? 'Hide' : 'Show') + ' Connection & access', icon: 'context', run: () => { setFeedbackContext(false); setContext(v => feedbackContext || !v); } },
      ...(project && snapshot && arrangeable ? [
        ...(sessions ? [
          { id: 'notebook', label: 'Notebook', icon: 'code', meta: 'Studio', run: () => showNotebook() },
          { id: 'variables', label: 'Variables', icon: 'list', meta: 'Studio', run: showVariables },
          { id: 'plots', label: 'Plots', icon: 'chart', meta: 'Studio', run: () => sessionViewOnPage(sharedWorkspace(), 'plots') },
          { id: 'flow', label: 'Data flow', icon: 'workflow', meta: 'Studio', run: () => sessionViewOnPage(sharedWorkspace(), 'flow') },
          { id: 'sessions', label: 'Sessions', icon: 'monitor', meta: 'Studio', run: () => sessionViewOnPage(sharedWorkspace(), 'sessions') },
          { id: 'servers', label: 'Servers', icon: 'server', meta: 'Studio', run: () => sessionViewOnPage(sharedWorkspace(), 'servers') },
        ] satisfies Command[] : []),
        { id: 'console', label: 'Terminal', icon: 'prompt', meta: 'Studio', run: () => showConsole() },
        { id: 'new-terminal', label: 'New terminal', icon: 'prompt', meta: 'Studio', run: () => newTerminalOnPage(studioOpen && composition && !shownProcess ? composition.compositionId : sharedWorkspace()) },
        { id: 'files', label: 'Files', icon: 'folder', meta: 'Studio', run: showFiles },
        ...installedExtensions.filter(e => e.enabled).map(ext => ({ id: 'ext-' + ext.id, label: ext.title, icon: 'plugins' as IconName, meta: 'Plugin · Studio', run: () => void openPluginInStudio(ext.id) })),
        { id: 'new-workspace', label: 'New workspace', icon: 'plus', meta: 'Studio', run: newWorkspace },
        ...(studioOpen && composition && !shownProcess ? [{ id: 'close-workspace', label: 'Close this workspace', icon: 'close', meta: compositionName(composition.compositionId, project.id), run: () => closeWorkspace(composition.compositionId) }] satisfies Command[] : []),
      ] satisfies Command[] : []),
      ...(project && snapshot && !link && snapshot.catalog.operations.some(o => o.method === 'capture.export' && o.authorized && o.state === 'available') ? [
        { id: 'export-shot', label: 'Export snapshot (PNG)', icon: 'download', meta: 'Capture · Full window', run: () => void runCaptureExport('shot') },
        { id: 'export-stage', label: 'Export clean stage (PNG)', icon: 'image', meta: 'Capture · Canvas only', run: () => void runCaptureExport('stage') },
      ] satisfies Command[] : []),
    ] },
    ...(projects.length > 0 ? [{ label: 'Projects', commands: projects.map(p => ({ id: 'proj-' + p.id, label: name(p), icon: 'folder' as IconName, meta: p.id === project?.id && projectVisible ? 'Current' : 'Switch project', run: () => switchProject(p) })) }] : []),
    ...(project && shownConversations().length > 0 ? [{ label: 'Conversations', commands: shownConversations().slice(0, 8).map(c => ({ id: 'conv-' + c.conversationId, label: sessionTitle(c), icon: 'chat' as IconName, meta: c.agent, run: () => showProcess(processComposition(c.conversationId)) })) }] : []),
    ...(project && files.files.length > 0 ? [{ label: 'Project files', commands: files.files.slice(0, 40).map(f => ({ id: 'file-' + f.path, label: f.path.split('/').at(-1) ?? f.path, icon: pathIcon(f.path), meta: f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : undefined, run: () => showPath(f.path) })) }] : []),
    // After navigation, so the default choice is never a change to the layout.
    ...(screen === 'project' && composition && layoutCommands ? [layoutCommands] : []),
    { label: 'Appearance', commands: [
      ...themeModes.map(m => ({
        id: 'theme-mode-' + m.id,
        label: m.id === 'system' ? 'Appearance: System (match OS)' : `Appearance: ${m.label} mode`,
        icon: (m.id === 'dark' ? 'moon' : m.id === 'light' ? 'sun' : 'monitor') as IconName,
        meta: theme.mode === m.id ? 'Active' : undefined,
        run: () => theme.setMode(m.id),
      })),
      ...themePresets.map(p => ({
        id: 'theme-preset-' + p.id,
        label: `Theme: ${p.label}`,
        icon: 'palette' as IconName,
        meta: theme.preset === p.id ? 'Active · ' + p.tagline : p.tagline,
        run: () => theme.setPreset(p.id),
      })),
    ] },
    { label: 'Connection', commands: [
      { id: 'read', label: phase === 'offline' ? 'Reconnect' : 'Refresh', icon: 'refresh', meta: 'Reads again · starts nothing', run: reread },
      ...(!link ? [{ id: 'processes', label: 'Processes', icon: 'server' as IconName, meta: 'This machine · services & kernels', run: openProcesses }] : []),
    ] },
    ...(link ? [{ label: 'This tab', commands: [{ id: 'disconnect', label: "Use this machine's access", icon: 'unlink', danger: true, run: () => askDisconnect(commandReturn()) }] satisfies Command[] }] : []),
  ];
  // Session grants decide the access copy; older read-only sessions keep theirs.
  const edits = link ? !!link.methods?.includes('document.edit') : true, runs = link ? !!link.methods?.includes('action.submit') : true;
  // What this tab may do, and what a narrower link leaves out.
  const can = edits ? ['Open and watch projects', 'Edit open documents and pick table rows', ...(runs ? ['Run an action an Agent proposed, and stop a run'] : []), 'Save documents in the editor'] : ['Open, create and watch projects'];
  const cannot = edits ? (runs ? [] : ['Run actions or stop runs']) : ['Edit documents', 'Run actions or stop runs'];
  const linkFolder = link?.root ? (link.rootLabel ?? link.root).split(/[\\/]/).filter(Boolean).at(-1) ?? link.root : '';
  const contextSections = <>
    <div ref={setContextSlot} className="context-slot" />
    {!feedbackContext && <>
    <section className="context-section connect-section" aria-labelledby="connection-heading">
      <h3 className="caption visually-hidden" id="connection-heading">Connection</h3>
      <div className={'connect-service-strip ' + phase}>
        <span className="connect-service-mark" aria-hidden="true"><Icon name={phase === 'offline' ? 'offline' : phase === 'live' ? 'signal' : 'refresh'} size={15} /></span>
        <div className="connect-service-title">
          <strong>{phase === 'live' ? 'Up to date' : phase === 'offline' ? "Can't reach Rho" : 'Connecting'}</strong>
          <small title={connectionNote}>{phase === 'live' ? (readAt ? 'Synced ' + clock(readAt) + ' · live' : 'Live updates on') : phase === 'offline' ? (offlineAt ? 'Offline since ' + clock(offlineAt) : 'Not reached yet') : 'Reading project…'}</small>
        </div>
        <div className="connect-service-actions">
          <button className={phase === 'offline' ? 'small-button primary' : 'icon-button'} aria-label={phase === 'offline' ? 'Reconnect' : 'Refresh'} title={phase === 'offline' ? 'Reconnect' : 'Refresh · ' + connectionNote} onClick={reread}>
            {phase === 'offline' ? 'Reconnect' : <Icon name="refresh" size={14} />}
          </button>
          {!link && <button className="icon-button" aria-label="Manage local processes" title="Manage local processes" onClick={() => { setContext(false); openProcesses(); }}><Icon name="server" size={14} /></button>}
        </div>
      </div>
      {phase === 'offline' && error && <p className="access-problem">{error}</p>}
    </section>
    {activeSnapshot && client && <ExternalAgentsSection client={client} snapshot={activeSnapshot} summary={connectSummary} linked={!!link}
      onOpenSession={id => { setSelectedConversation(id); setAgentOpen(true); setContext(false); }}
      onOpenFile={path => { setContext(false); showPath(path); }}
      onOpenAgents={() => { setContext(false); showAgentPage('agents'); }}
      onOpenGraph={() => { setContext(false); go('graph'); }} />}
    <section className="context-section connect-section" aria-labelledby="tab-access-heading">
      <h3 className="caption visually-hidden" id="tab-access-heading">This tab</h3>
      <details className="access-disclosure" open={!!link}>
        <summary>
          <span className="access-mark" aria-hidden="true"><Icon name={link ? 'link' : 'monitor'} size={14} /></span>
          <div className="access-title">
            <strong>{link ? 'Opened from a link' : 'This machine'}</strong>
            <small>{link ? (link.expiresAt ? 'Expires ' + until(link.expiresAt).replace(/^(Today|Tomorrow)/, word => word.toLowerCase()) : 'Scoped link') : 'Full local access · no link'}</small>
          </div>
          <span className="access-disclosure-caret" aria-hidden="true"><Icon name="chevron" size={13} /></span>
        </summary>
        <div className="access-disclosure-body">
          <p className="access-scope" title={link?.root}><Icon name="folder" size={14} /><span>{link ? (linkFolder ? <><strong>{linkFolder}</strong> and the folders in it</> : 'The folder whoever runs Rho chose') : 'Every project in the folder Rho serves'}</span></p>
          <ul className="access-can" aria-label="What this tab can do">
            {can.map(item => <li key={item}><Icon name="check" size={13} stroke={2.2} /><span>{item}</span></li>)}
            {cannot.map(item => <li key={item} className="not"><Icon name="minus" size={13} stroke={2.2} /><span>{item}<span className="visually-hidden">: not allowed</span></span></li>)}
          </ul>
          {link && <button ref={disconnectTrigger} className="access-leave" onClick={() => askDisconnect(disconnectTrigger.current)}><Icon name="unlink" size={14} />Use this machine's access instead</button>}
        </div>
      </details>
    </section>
    </>}
  </>;
  // Each kind's files, from the last walk; results also list registered results.
  const sources = useMemo(() => project && files.readAt ? Object.fromEntries(sourceRowOrder.map(row => [row, sourceItems(row, files.files, snapshot?.resources ?? [], project, snapshot?.operations)])) as Record<SourceRow, SourceItem[]> : null,
    [files.files, files.readAt, snapshot?.resources, snapshot?.operations, project?.id, project?.root, project?.sources]);
  const linked = useRef(openLinked); linked.current = openLinked;
  const shellNow = useRef({ snapshot, files: files.files, notes: '' });
  shellNow.current = { snapshot, files: files.files, notes: notesWanted && snapshot?.documents.some(d => d.id === notes.documentId && d.path === projectNotesPath) ? notes.text : '' };
  const reviewNavigation=useRef<(id?:string,anchor?:any)=>void>(()=>{});
  reviewNavigation.current=(id,anchor)=>{showSection('review');setReviewId(id??'');setReviewAnchor(anchor??null);};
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
  openFigureTable.current = dataset => {
    if (!snapshot || !client) return;
    const projectId = snapshot.project.id;
    const page = studioOpen && !processConversation(shownId) ? shownId : sharedWorkspace();
    const views = snapshot.compositions.find(c => c.compositionId === page)?.views ?? [];
    const mediaView = dataset.ref.sha256 ? views.find(v => v.component === 'rho.media' && (v.bindings?.data as { version?: string } | undefined)?.version === dataset.ref.sha256) : undefined;
    const objectView = !mediaView ? views.find(v => { const p = v.props as { name?: unknown; title?: unknown } | undefined; return v.component === 'rho.object' && (p?.name === dataset.label || p?.title === dataset.label); }) : undefined;
    const plotView = !mediaView && !objectView && dataset.ref.cellId ? (views.find(v => v.component === 'rho.plots') ?? views.find(v => v.component === 'rho.notebook')) : undefined;
    const ensureFigure = !mediaView && !objectView && dataset.ref.path
      ? openInWorkspace(client, snapshot, page, dataset.ref.path).then(res => res?.viewId ?? null).catch(() => null)
      : Promise.resolve(mediaView?.id ?? objectView?.id ?? plotView?.id ?? null);
    void ensureFigure.then(besideId => addFigureTable(client, projectId, page, {
      figureKey: dataset.figureKey,
      figureLabel: dataset.label,
      figureRef: dataset.ref,
    }, besideId)).then(tableViewId => {
      layout(page, tableViewId);
    }, error => setNotice(dataset.label + ' · ' + (error instanceof Error ? error.message : 'The linked table could not be opened.')));
  };
  const compareStaleClaimRef = useRef<NonNullable<Parameters<typeof shellServices>[6]>>(() => undefined);
  compareStaleClaimRef.current = async claim => {
    const active = shellNow.current.snapshot;
    if (!active) return;
    const pair = staleTable(claim, active);
    if (!pair) {
      const first = claim.staleFiles[0];
      if (first) linked.current(first.path);
      return;
    }
    const projectId = active.project.id;
    if (!pair.source) { setNotice(pair.problem, projectId); return; }
    const { path, before, after, source } = pair;
    const here = studioOpen ? composition?.compositionId ?? compositionId : '';
    const workspace = here && !processConversation(here) ? here : sharedWorkspace();
    const navigation = ++fileNavigation.current;
    try {
      // Recheck disk bytes at capture, even if the project already has a view
      // of this path. A stale card must not open a different pair of versions.
      const right = await client.call('agent.activity.capture', { projectId, path, expectedDigest: after });
      const left = await comparisonSource(client, projectId, source, before);
      if (navigation !== fileNavigation.current || current.current?.id !== projectId) return;
      if (left.version !== before || right.version !== after || left.kind !== 'table' || right.kind !== 'table') {
        setNotice('The table versions changed. Refresh the notes and try again.', projectId);
        return;
      }
      if (window.innerWidth < 1320) showNotes(false);
      const placed = await openIn(workspace, { id: right.id, version: right.version, kind: right.kind, path });
      if (placed) requestTableCompare({
        projectId, targetPath: path, claimId: claim.id, rightRef: { id: right.id, version: right.version },
        leftRef: { id: left.id, version: left.version },
        leftLabel: (typeof source === 'string' ? source : path).split('/').at(-1) + ' · ' + before.slice(0, 8),
      });
    } catch (error) {
      if (navigation === fileNavigation.current && current.current?.id === projectId) {
        setNotice('Comparison unavailable. ' + (error instanceof Error ? error.message : 'Check the saved versions and try again.'), projectId);
      }
    }
  };
  const shell = useMemo(() => shellServices(client, () => shellNow.current, path => linked.current(path), (id, anchor) => reviewNavigation.current(id, anchor), ask => askFigure.current(ask), dataset => openFigureTable.current(dataset), claim => compareStaleClaimRef.current(claim),
    link ? undefined : (id, message) => draftAgent.current(id, message)), [client, link]);
  const fileOnScreen = section === 'file' && shownFile ? sources?.[shownFile.row].find(item => item.key === shownFile.key) : undefined;
  const here = screen === 'plugins' ? 'plugins' : screen !== 'project' ? '' : studioOpen ? 'studio:' + (composition?.compositionId ?? compositionId) : section === 'sources' ? 'sources:' + category : section === 'file' && shownFile ? 'file:' + shownFile.row + ':' + shownFile.key : section === 'documents' ? 'files' : section === 'agent' ? 'agents' : section;
  const openConversation = (id: string) => { setSelectedConversation(id); setAgentOpen(true); setContext(false); };
  // What can be put on the page: where Rho places it, or into the group the person chose.
  const addMenu = (into?: string, pageId = shownId) => {
    if (!snapshot) return null;
    const targetViews = snapshot.compositions.find(c => c.compositionId === pageId)?.views;
    return <Suspense fallback={null}><PageAdd sources={sources} notebook={!sessions ? 'unavailable' : notebookOn(targetViews) ? 'present' : 'absent'}
      sessions={!sessions ? 'unavailable' : sessionViewOn('sessions', targetViews) ? 'present' : 'absent'} variables={!sessions ? 'unavailable' : sessionViewOn('variables', targetViews) ? 'present' : 'absent'} plots={!sessions ? 'unavailable' : sessionViewOn('plots', targetViews) ? 'present' : 'absent'} flow={!sessions ? 'unavailable' : sessionViewOn('flow', targetViews) ? 'present' : 'absent'}
      servers={!sessions ? 'unavailable' : sessionViewOn('servers', targetViews) ? 'present' : 'absent'}
      console={toolOn('console', targetViews) ? 'present' : 'absent'} files={toolOn('files', targetViews) ? 'present' : 'absent'} onTool={tool => { if (tool === 'files') { setFilesFilter('all'); toolOnPage(pageId, tool, into); } else if (tool === 'console' && toolOn('console', targetViews)) newTerminalOnPage(pageId, into); else toolOnPage(pageId, tool, into); }}
      onNotebook={() => notebookOn(targetViews) ? newNotebookOnPage(pageId, into) : notebookOnPage(pageId, into)} onSessionView={kind => sessionViewOnPage(pageId, kind, into)} onFile={path => openIn(pageId, path, into)} onAll={row => { setFilesFilter(row); toolOnPage(pageId, 'files', into); }} /></Suspense>;
  };
  const pageAdd = addMenu();
  const topbarOpenBtnRef = useRef<HTMLButtonElement>(null);
  const toolsBtnRef = useRef<HTMLButtonElement>(null);
  const [topbarMenuOpen, setTopbarMenuOpen] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [captureExport, setCaptureExport] = useState<{
    busy: boolean;
    label: string;
    destination?: string;
    primaryPath?: string;
    format?: string;
    partialReason?: string;
    error?: string;
  } | null>(null);
  useEffect(() => {
    setCaptureExport(null);
    setToolsMenuOpen(false);
    setTopbarMenuOpen(false);
  }, [project?.id]);
  const canExportCapture = !link && !!snapshot?.catalog.operations.some(o => o.method === 'capture.export' && o.authorized && o.state === 'available');
  async function runCaptureExport(kind: 'shot' | 'stage' | 'replay-gif' | 'replay-mp4') {
    if (!project || !snapshot || !client) return;
    setToolsMenuOpen(false);
    const labels = {
      shot: 'Snapshot (PNG)',
      stage: 'Clean stage (PNG)',
      'replay-gif': 'Replay GIF',
      'replay-mp4': 'Replay MP4',
    } as const;
    const label = labels[kind];
    setCaptureExport({ busy: true, label });
    const exportPages = new Set(['overview', 'studio', 'graph', 'skills', 'review', 'agent', 'settings', 'console', 'notebook', 'rho-skills', 'files', 'plugins']);
    const exportPage = (studioOpen ? 'studio' : screen === 'plugins' ? 'plugins' : exportPages.has(section) ? section : 'overview') as
      'overview' | 'studio' | 'graph' | 'skills' | 'review' | 'agent' | 'settings' | 'console' | 'notebook' | 'rho-skills' | 'files' | 'plugins';
    const currentPanel = (agentOpen ? 'agent' : notesOpen ? 'notes' : 'none') as 'none' | 'agent' | 'notes';
    const vw = Math.min(2560, Math.max(200, Math.round(innerWidth)));
    const vh = Math.min(1600, Math.max(200, Math.round(innerHeight)));
    try {
      const result = kind === 'shot' || kind === 'stage'
        ? await client.call('capture.export', {
            projectId: project.id,
            mode: 'shot',
            format: 'png',
            page: exportPage,
            ...(studioOpen && !shownProcess ? { workspace: shownId } : {}),
            ...(studioOpen && shownProcess ? { conversationId: shownProcess } : {}),
            ...(studioOpen && replay.at !== null ? { replayAt: replay.at } : {}),
            panel: kind === 'stage' ? 'none' : currentPanel,
            chrome: kind === 'stage' ? 'stage' : 'full',
            viewport: { width: vw, height: vh },
            dpr: 2,
          })
        : await client.call('capture.export', {
            projectId: project.id,
            mode: 'replay',
            format: kind === 'replay-gif' ? 'gif' : 'mp4',
            ...(shownProcess ? { conversationId: shownProcess } : {}),
            granularity: 'chapter',
            panel: agentOpen ? 'agent' : 'none',
            chrome: 'full',
            width: kind === 'replay-gif' ? 1000 : 1280,
            fps: 10,
          });
      setCaptureExport({
        busy: false,
        label,
        destination: result.destination,
        primaryPath: result.outputs[0]?.path,
        format: result.outputs[0]?.format,
        partialReason: result.partial ? result.partialReason : undefined,
      });
    } catch (error) {
      const errObj = (error as { error?: { message?: string; details?: { next?: string } } })?.error;
      const msg = [errObj?.message ?? humanError(error), errObj?.details?.next].filter(Boolean).join(' ');
      setCaptureExport({ busy: false, label, error: msg });
    }
  }
  // The projects list has the application's own sidebar even while a project stays chosen.
  const inProject = !!project && screen !== 'home' && screen !== 'processes';
  // The project's places: one tab each above the work, on every page of the project. A file,
  // the settings or another page reached from the sidebar is named after them while it shows.
  const hasPlugin = (id: string) => !!snapshot?.catalog.plugins.some(p => p.id === id);
  const reviews = (snapshot?.annotations ?? []).filter((a: any) => a.status !== 'resolved').length;
  const placeTabs: PlaceRow[] = !inProject ? [] : [
    { key: 'overview', label: 'Overview', icon: 'overview', current: here === 'overview', run: showOverview },
    { key: 'studio', label: 'Studio', icon: 'layout', current: here.startsWith('studio:'), run: studio },
    { key: 'graph', label: 'Graph', icon: 'graph', current: here === 'graph', run: showGraph },
    // The Console and the Notebook are views of a workspace in Studio; a tab that may not arrange one keeps their pages.
    ...(!arrangeable ? [{ key: 'console', label: 'Console', icon: 'prompt', current: here === 'console', run: () => showSection('console') }] satisfies PlaceRow[] : []),
    ...(!arrangeable && hasPlugin('kernel') ? [{ key: 'notebook', label: 'Notebook', icon: 'code', current: here === 'notebook', run: () => showSection('notebook') }] satisfies PlaceRow[] : []),
    ...(hasPlugin('skills') ? [{ key: 'skills', label: 'Skills', icon: 'book', current: here === 'skills', run: () => showSection('skills') }] satisfies PlaceRow[] : []),
    // Asking about an answer and deciding on it happen on the answer itself; the review records
    // made before keep their page while a project has them.
    ...(reviews > 0 || here === 'review' || (canReview && snapshot?.resources.length) ? [{ key: 'review', label: 'Review', icon: 'question', current: here === 'review', run: () => showSection('review'), count: reviews }] satisfies PlaceRow[] : []),
  ];
  const elsewhere: { label: string; icon: IconName } | null = !inProject || !project || placeTabs.some(p => p.current) ? null
    : screen === 'plugins' ? { label: pluginTitle || 'Plugins', icon: 'plugins' }
    : section === 'file' && shownFile ? { label: fileOnScreen?.name ?? shownFile.key.split('/').at(-1)!, icon: fileOnScreen ? fileIcon(fileOnScreen) : 'file' }
    : section === 'sources' ? { label: sourceLabels[category], icon: 'folder' }
    : section === 'files' || section === 'documents' ? { label: 'Files', icon: 'folder' }
    : section === 'agent' ? (agentTab === 'agents' || link ? { label: 'Agents', icon: 'spark' } : { label: 'Conversations', icon: 'chat' })
    : section === 'rho-skills' ? { label: 'Rho Skills', icon: 'tool' }
    : section === 'settings' ? { label: 'Project settings', icon: 'context' }
    : null;
  // Each listed project's Agent state; the open project's comes from its own live record.
  // Skip background polling when the sidebar is hidden (including clean `--chrome stage` captures).
  const projectList = listedProjects(projects), projectStates = { ...useProjectStates(client, projectList, !link && chrome !== 'stage' && (navigation || screen === 'home')) };
  if (project && agentNow) { if (agentNow.running) projectStates[project.id] = agentNow.waiting ? 'waiting' : 'working'; else delete projectStates[project.id]; }
  const toggleConnect = () => { setFeedbackContext(false); setContext(v => feedbackContext || !v); setAgentOpen(false); };
  // The sidebar says where the person is and what is going on there: the projects, then the open
  // project's tasks and its files. The pages of the project are the tabs above the work.
  const processAttn = (processSummary?.staleBuild ?? 0) + (processSummary?.orphaned ?? 0) + (processSummary?.staleRecords ?? 0) + (processSummary?.orphanSockets ?? 0);
  const closeTools = (run: () => void) => () => { setToolsMenuOpen(false); pick(run)(); };
  const toolsActive = screen === 'plugins' || screen === 'processes' || (screen === 'project' && (section === 'rho-skills' || (overview && section === 'settings')));
  const projectSwitcher = inProject && project && <ProjectSwitcher project={project} projects={projectList} total={projects.length} states={projectStates} onHome={pick(goHome)} onProject={next => pick(() => switchProject(next))()} />;
  const navigationContents = <>
    <div className="side-head">
      <button className="brand" onClick={pick(goHome)} aria-label="Rho · All projects" aria-current={!inProject ? 'page' : undefined}><span className="brand-mark" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M5 20.7 7.7 9a6.2 6.2 0 1 1 1.4 5.7" stroke="currentColor" strokeWidth="3.1" strokeLinecap="round" /></svg></span><strong>Rho</strong></button>
      <button ref={commandTrigger} className="command-search command-trigger" aria-label="Commands · Type a command" aria-keyshortcuts="Meta+K Control+K" title={'Commands · ' + shortcut} onClick={() => setCommands(true)}><Icon name="search" size={17} /><kbd>{shortcut}</kbd></button>
    </div>
    {projectSwitcher}
    <div className="side-scroll">
      {!inProject && <ProjectList projects={projectList} total={projects.length} current={project?.id ?? null} home={!inProject} states={projectStates} onHome={pick(goHome)} onAdd={screen === 'home' ? () => setHomeCreate(n => n + 1) : pick(goHome)} onProject={next => pick(() => switchProject(next))()} onRemove={link ? undefined : removeProject} />}
      {project && inProject && (screen === 'plugins' ? <div className="plugin-nav-sections"><button className="nav-row" onClick={pick(showOverview)}><Icon name="back" size={14} /><span>Back to project</span></button><Suspense fallback={null}><PluginNavigation catalog={snapshot?.catalog} pluginId={pluginId} thirdParty={installedExtensions} onSelect={id => pick(() => choosePlugin(id))()} /></Suspense></div>
      : <ProjectNavigation project={project} snapshot={snapshot} current={here} sources={sources} filesCount={files.readAt ? files.files.filter(f => !f.path.toLowerCase().startsWith('exports/captures/')).length : null} filesFilter={filesFilter} partial={files.truncated} adding={addingSource}
          servers={remote.places} onServer={placeId => pick(() => showRemoteFiles(placeId))()}
          places={narrow ? placeTabs.map(p => ({ ...p, run: pick(p.run) })) : undefined}
          sessions={shownConversations().map(c => {
            const live = agentSessions.all.find(a => a.conversationId === c.conversationId && a.running);
            const running = c.state === 'running' || !!live;
            return { id: processComposition(c.conversationId), title: sessionTitle(c), agent: c.agent, originAgent: c.originAgent, running, waiting: !!live?.waiting, when: c.lastAt };
          })}
          talking={agentOpen && !narrow && panelConversation ? processComposition(panelConversation) : null}
          agentState={agentNow?.waiting ? ', needs your choice' : agentNow?.running ? ', working' : ''} onAgents={pick(() => showAgentPage('conversations'))}
          onNewTask={pick(() => talk())} onNewLayout={arrangeable ? pick(newWorkspace) : undefined} onCloseLayout={arrangeable ? closeWorkspace : undefined}
          onRenameLayout={arrangeable ? (id, nextTitle) => renameComposition(project.id, id, nextTitle) : undefined}
          onRenameSession={!link ? (cid, nextTitle) => renameConversationTitle(project.id, cid, nextTitle) : undefined}
          onLayout={id => pick(() => processConversation(id) ? showProcess(id) : layout(id))()}
          onSection={next => pick(() => go(next))()} onSources={next => pick(() => showSources(next))()} onFile={(row, item) => pick(() => showFile(row, item))()} onVariables={pick(showVariables)} values={readsValues ? values : null} onValue={(language, valueName, notebook) => pick(() => openObject(language, valueName, notebook))()} onAddSource={() => void addSource()} />)}
    </div>
    <div className="navigation-footer">
      <div className="nav-tools">
        <button ref={toolsBtnRef} type="button" className={'nav-row nav-tools-trigger' + (toolsActive ? ' active' : '')} aria-haspopup="menu" aria-expanded={toolsMenuOpen} aria-label="Settings and tools" onClick={() => setToolsMenuOpen(v => !v)}>
          <Icon name="tool" size={16} />
          <span className="nav-row-name">Settings &amp; tools</span>
          {processAttn > 0 && <span className={'process-nav-badge ' + ((processSummary?.orphaned ?? 0) > 0 ? 'alert' : 'warn')} title={`${processAttn} process issue(s) need attention`}><RollingNumber value={processAttn} /></span>}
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
          {inProject && <button role="menuitem" className="nav-tools-item" aria-current={screen === 'project' && overview && section === 'settings' ? 'page' : undefined} onClick={closeTools(() => showSection('settings'))}><Icon name="context" size={15} /><span>Project settings</span></button>}
          {inProject && <button role="menuitem" className="nav-tools-item" aria-current={screen === 'project' && overview && section === 'agent' && agentTab === 'agents' ? 'page' : undefined} onClick={closeTools(() => showAgentPage('agents'))}><Icon name="spark" size={15} /><span>Manage Agents</span></button>}
          {(inProject || projects.length > 0) && <>
            <button role="menuitem" className="nav-tools-item" aria-current={screen === 'plugins' ? 'page' : undefined} onClick={closeTools(() => { if (!project && projects[0]) chooseProject(projects[0]); plugins(); })}><Icon name="plugins" size={15} /><span>Plugins</span></button>
            <button role="menuitem" className="nav-tools-item" aria-current={screen === 'project' && section === 'rho-skills' ? 'page' : undefined} onClick={closeTools(() => { if (!project && projects[0]) chooseProject(projects[0]); showSection('rho-skills'); })}><Icon name="book" size={15} /><span>Built-in Rho Skills</span></button>
          </>}
          {!link && <button role="menuitem" className="nav-tools-item" aria-current={screen === 'processes' ? 'page' : undefined} onClick={closeTools(openProcesses)}>
            <Icon name="server" size={15} /><span>Local processes</span>
            {processAttn > 0 && <span className={'process-nav-badge ' + ((processSummary?.orphaned ?? 0) > 0 ? 'alert' : 'warn')}><RollingNumber value={processAttn} /></span>}
          </button>}
          {(inProject || projects.length > 0 || !link) && <div className="nav-tools-sep" role="separator" />}
          <div className="nav-tools-label">Appearance</div>
          <Suspense fallback={null}><ThemeSwitcher /></Suspense>
          {projectVisible && snapshot && canExportCapture && <>
            <div className="nav-tools-sep" role="separator" />
            <div className="nav-tools-label">Export capture</div>
            <button role="menuitem" className="nav-tools-item" title="Full window screenshot including sidebar and open panels" disabled={!!captureExport?.busy} onClick={() => void runCaptureExport('shot')}><Icon name="image" size={15} /><span>Snapshot (PNG)</span></button>
            <button role="menuitem" className="nav-tools-item" title="Workspace canvas only, without navigation chrome or side panels" disabled={!!captureExport?.busy} onClick={() => void runCaptureExport('stage')}><Icon name="layout" size={15} /><span>Clean stage (PNG)</span></button>
            {studioOpen && shownProcess && <>
              <button role="menuitem" className="nav-tools-item" disabled={!!captureExport?.busy} onClick={() => void runCaptureExport('replay-gif')}><Icon name="run" size={15} /><span>Replay GIF</span></button>
              <button role="menuitem" className="nav-tools-item" disabled={!!captureExport?.busy} onClick={() => void runCaptureExport('replay-mp4')}><Icon name="monitor" size={15} /><span>Replay MP4</span></button>
            </>}
          </>}
        </AnchoredPopover>
      </div>
      <div className="nav-status"><ConnectTrigger buttonRef={contextTrigger} phase={phase} connectionNote={connectionNote} summary={connectSummary} open={context && !feedbackContext} onToggle={pick(toggleConnect)} /></div>
    </div>
  </>;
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
    openServerFile: remote.enabled && connection.principalId === 'browser:local' ? async target => { await openIn(sharedWorkspace(), target); } : undefined,
    manageServers: arrangeable && sessions ? () => sessionViewOnPage(sharedWorkspace(), 'servers') : undefined,
    sources, filesFilter, setFilesFilter, openText: request => project && setTableText({ ...request, projectId: project.id }), open: target => openIn(sharedWorkspace(), target), conversation: openConversation, consoleTurn, activePath: activeStudioPath };
  // The tasks are on screen beside the panel: the sidebar is, and it shows this project.
  const tasksListed = !narrow && navigation && !!inProject && screen !== 'plugins';
  // A conversation's own header holds its title, the recent conversations and Close.
  const figureContext = figureAsk ? { figure: { ...(figureAsk.file ? { ...(figureAsk.file.path ? { path: figureAsk.file.path } : {}), sha256: figureAsk.file.sha256, page: figureAsk.file.page } : { cellId: figureAsk.cellId, plot: figureAsk.plot }), selectionId: figureAsk.selectionId } } : {};
  const uiContext: UiLocation = studioOpen
    ? { page: 'studio', compositionId: shownId, ...(!shownProcess ? { compositionVersion: composition?.version ?? 0 } : composition ? { compositionVersion: composition.version } : {}), replayAt: replay.at, ...figureContext }
    : { page: screen === 'plugins' ? 'plugins' : section === 'sources' ? 'sources:' + category : section, ...(section === 'file' && fileOnScreen ? { path: fileOnScreen.path } : {}), ...figureContext };
  const agentContents = <>
    {(link || !snapshot) && <div className="drawer-heading"><h2>Agent</h2><button className="icon-button" aria-label="Close Agent" onClick={closeAgent}><Icon name="close" size={18} /></button></div>}
    {snapshot && (link ? <Suspense fallback={<Loading text="Opening Agent panel…" />}><AgentRequest key={snapshot.project.id} snapshot={snapshot} principalId={connection.principalId ?? 'local'} /></Suspense>
      : <Suspense fallback={<Loading text="Opening Agent panel…" />}><AgentConversation key={snapshot.project.id} snapshot={snapshot} client={client} uiContext={uiContext}
        question={agentQuestion?.projectId === snapshot.project.id ? agentQuestion : null} onInsertedQuestion={() => setAgentQuestion(null)}
        panelDraft={shownProcess && replay.at === null && panelDraft?.projectId === snapshot.project.id && panelDraft.conversationId === shownProcess ? panelDraft : null}
        removePanel={sent => setPanelDraft(current => current === sent ? null : current)}
        notesTitles={notes.titles} attachment={figureAsk} onDetach={() => setFigureAsk(null)} selectedId={selectedConversation} onSelected={() => setSelectedConversation(null)} onOpen={id => address(snapshot.project.id, id)} onSent={() => { if (!studioOpen) follow(undefined, false); }} onStarted={id => {
          if (shownProcess || (studioOpen && !composition?.views.length)) {
            address(snapshot.project.id, id, true);
            follow(id, true);
          }
        }}
        replayOf={processConversation(shownId)} replayAt={studioOpen ? replay.at : null} onNow={() => setReplay(r => ({ ...r, at: null, playing: false }))}
        onClose={closeAgent} onAll={() => { showAgentPage('conversations'); if (narrow) setAgentOpen(false); }} onShown={setPanelConversation} tasksBeside={tasksListed} sessions={externalConversations.sessions} onPath={showPath} insertSkill={chatSkillInsert} onInsertedSkill={() => setChatSkillInsert(null)} /></Suspense>)}
    <div ref={setAgentSlot} className="agent-slot" />
  </>;
  // The project's notes, one file shared by the person and every session, opening at the section of
  // the session whose Studio is on screen.
  const notesContents = snapshot && !link ? <Suspense fallback={<Loading text="Opening notes…" />}><NotesPanel notes={notes} snapshot={snapshot} client={client!} principalId={connection.principalId} section={shownProcess ? notes.titles.get(shownProcess) ?? null : null} onClose={() => { showNotes(false); notesTrigger.current?.focus(); }} onAbout={about} /></Suspense> : null;
  // Below 768 px, and on the projects list, the bar names only where this tab is.
  const placeName = screen === 'processes' ? 'Processes' : !project || !inProject ? 'Projects' : elsewhere && (screen === 'plugins' || section === 'file') ? elsewhere.label
    : section === 'rho-skills' ? 'Rho Skills' : studioOpen ? (shownProcess ? 'Studio' : compositionName(composition?.compositionId ?? compositionId, project.id)) : name(project);
  const followingHere = following && shownId === followTarget.current;
  const companionChrome = chrome === 'companion';
  const stageChrome = chrome === 'stage' || companionChrome;
  const companionOpenBtnRef = useRef<HTMLButtonElement>(null);
  const [companionMenuOpen, setCompanionMenuOpen] = useState(false);
  function exitCompanionWindow() {
    windowCoordinatorRef.current?.releaseNow();
    if (typeof window !== 'undefined' && window.opener && !window.opener.closed) {
      try { window.opener.focus(); } catch {}
      try { window.close(); } catch {}
    }
    const url = new URL(location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    fragment.delete('chrome');
    fragment.delete('win');
    fragment.delete('views');
    url.hash = fragment.toString();
    history.replaceState(null, '', url.pathname + url.search + url.hash);
    setChrome('full');
    setCompanionWindowId(null);
    setCompanionViews(null);
  }
  function handleRoutedAction(action: RoutedAction) {
    if (action.type === 'draft-agent') draftAgent.current(action.projectId, action.message);
    if (action.type === 'ask-agent') {
      setFigureAsk(action.ask);
      setAgentOpen(true);
      setContext(false);
    }
  }
  const appPage = screen === 'processes' ? 'processes' : studioOpen ? 'studio' : screen === 'plugins' ? 'plugins' : screen === 'home' ? 'home' : section;
  const placeOrder = ['home', 'overview', 'studio', 'graph', 'console', 'notebook', 'skills', 'review', 'plugins', 'processes'];
  const currentPlaceIdx = Math.max(0, placeOrder.indexOf(appPage));
  const prevPlaceIdx = useRef(currentPlaceIdx);
  const pageDir = currentPlaceIdx === prevPlaceIdx.current ? 0 : currentPlaceIdx > prevPlaceIdx.current ? 1 : -1;
  useEffect(() => { prevPlaceIdx.current = currentPlaceIdx; }, [currentPlaceIdx]);
  // Read-only visual deep-link focus: scroll a requested view, sticky note or editor line range into view
  // without mutating compositions or documents.
  useEffect(() => {
    if (phase !== 'live' || (!deepLinkFocus.view && !deepLinkFocus.note && !deepLinkFocus.lines)) return;
    const timer = window.setTimeout(() => {
      const scope = deepLinkFocus.view
        ? document.querySelector<HTMLElement>(`[data-rho-view-id="${deepLinkFocus.view.replace(/"/g, '\\"')}"]`)
        : document.getElementById('main');
      if (deepLinkFocus.view && scope) {
        scope.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      if (deepLinkFocus.note) {
        const escaped = deepLinkFocus.note.replace(/"/g, '\\"');
        const noteEl = document.querySelector<HTMLElement>(`[data-annotation-id="${escaped}"], [data-note-id="${escaped}"]`);
        if (noteEl) {
          noteEl.scrollIntoView({ block: 'center', inline: 'nearest' });
          if (noteEl.classList.contains('rho-sticky-pin') && !noteEl.classList.contains('is-open')) {
            noteEl.click();
          }
        }
      }
      if (deepLinkFocus.lines) {
        const startLine = Number(deepLinkFocus.lines.split('-')[0]);
        const editorRoot = (scope ?? document).querySelector<HTMLElement>('.cm-editor');
        const scroller = editorRoot?.querySelector<HTMLElement>('.cm-scroller');
        if (scroller && Number.isFinite(startLine) && startLine > 1) {
          const lineEl = editorRoot?.querySelector<HTMLElement>('.cm-line');
          const lineHeight = lineEl ? Math.max(16, lineEl.getBoundingClientRect().height) : 20;
          scroller.scrollTop = Math.max(0, (startLine - 2) * lineHeight);
        }
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [phase, appPage, shownId, composition?.version, deepLinkFocus]);
  const visualPage: VisualPage = validHashPages.has(appPage) ? (appPage as VisualPage) : 'overview';
  useVisualLensSync({
    enabled: !link && phase === 'live' && !!project && !project.missingRoot && screen !== 'home',
    client,
    projectId: project?.id ?? null,
    page: visualPage,
    workspace: studioOpen ? shownId : null,
    conversationId: shownProcess || panelConversation || null,
    panel: side === 'agent' ? 'agent' : side === 'notes' ? 'notes' : 'none',
    replayAt: studioOpen ? replay.at : null,
    chrome,
    windowRole: companionChrome ? 'companion' : 'primary',
    tabIdOverride: companionChrome ? companionWindowId : null,
    note: deepLinkFocus.note,
    lines: deepLinkFocus.lines,
    revisionKey: `${appPage}:${shownId}:${composition?.version ?? 0}:${side ?? 'none'}:${replay.at ?? 'now'}:${chrome}:${companionWindowId ?? ''}:${windowLayoutKey}:${deepLinkFocus.view ?? ''}:${deepLinkFocus.note ?? ''}:${deepLinkFocus.lines ?? ''}`,
  });
  return <ExternalConversationsContext.Provider value={snapshot && !link ? { projectId: snapshot.project.id, value: externalConversations } : null}><ShellContext.Provider value={shell}><PanelContext.Provider value={setPanelDraft}><StudioToolsContext.Provider value={studioTools}><StudioCollabContext.Provider value={studioCollab}><div className="application"
    data-rho-phase={phase} data-rho-screen={screen} data-rho-page={appPage} data-rho-project-id={project?.id ?? ''}
    data-rho-snapshot-loaded={snapshot && snapshot.project.id === project?.id ? 'true' : 'false'}
    data-rho-composition-id={studioOpen ? shownId : ''}
    data-rho-composition-version={studioOpen && composition ? String(composition.version) : ''}
    data-rho-replay-at={studioOpen && replay.at !== null ? String(replay.at) : ''}
    data-rho-chrome={chrome}>
    {tableText && client && tableText.projectId === snapshot?.project.id &&
      <TableText client={client} projectId={tableText.projectId} request={tableText} close={() => setTableText(null)} />}
    <a className="skip-link" href="#main">Skip to workspace</a>
    <div className="app-body">
      {!stageChrome && !narrow && navigation && <aside className="project-nav" aria-label={inProject ? sidebarName : 'Navigation'}>{navigationContents}</aside>}
      <div className={'app-content' + (!stageChrome && !narrow && navigation ? ' beside-nav' : '')}>
        {!stageChrome && <header className="topbar">
          <button ref={navigationTrigger} className="icon-button" aria-label={navigation ? 'Hide navigation' : 'Open navigation'} aria-expanded={navigation} onClick={() => setNavigation(v => { const next = !v; if (next && !narrow && matchMedia('(max-width: 1120px)').matches) setSide(null); return next; })}><Icon name="sidebar" size={18} /></button>
          {!navigation && !narrow && projectSwitcher}
          {!navigation && !narrow && <button className="icon-button command-trigger" aria-label="Commands · Type a command" aria-keyshortcuts="Meta+K Control+K" title={'Search & commands · ' + shortcut} onClick={() => setCommands(true)}><Icon name="search" size={17} /></button>}
          {inProject && !narrow ? <nav className="place-tabs" aria-label="Project places">
            {placeTabs.map(p => <button key={p.key} className="place-tab" aria-label={p.label} title={p.label} aria-current={p.current ? 'page' : undefined} onClick={p.run}>
              {p.current && <motion.span layoutId="rho-place-tab-pill" className="place-tab-pill" transition={springs.pill} aria-hidden="true" />}
              <Icon name={p.icon} size={16} /><span>{p.label}</span>{p.count ? <span className="place-count" aria-hidden="true"><RollingNumber value={p.count} /></span> : null}
            </button>)}
            {elsewhere && <span className="place-tab place-here" aria-current="page" title={elsewhere.label}><Icon name={elsewhere.icon} size={16} /><span className="location-name">{elsewhere.label}</span></span>}
          </nav>
          : <nav className="location" aria-label="Location"><span className="location-name" aria-current="page">{placeName}</span></nav>}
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
                return <button className="agent-chip waiting" title={waiting.detail}
                  onClick={() => { if (waiting.conversationId) setSelectedConversation(waiting.conversationId); setAgentOpen(true); setContext(false); }}>
                  <span className="agent-chip-stack" aria-hidden="true"><span className="agent-chip-avatar"><ProviderMark name={waiting.markName} size={13} /></span></span>
                  <span className="pulse-dot" aria-hidden="true" />
                  <strong>Needs your choice</strong>
                  <span className="agent-chip-what">{waiting.waitingPrompt ?? waiting.name}</span>
                </button>;
              }
              if (operating.length === 1) {
                const only = operating[0]!;
                return <button className="agent-chip working" title={`${only.name} · ${only.detail}`}
                  onClick={() => {
                    if (only.conversationId) follow(only.conversationId, studioOpen);
                    else if (only.files[0]) showPath(only.files[0].path);
                    else toggleConnect();
                  }}>
                  <span className="agent-chip-stack" aria-hidden="true"><span className="agent-chip-avatar"><ProviderMark name={only.markName} size={13} /></span></span>
                  <span className="pulse-dot" aria-hidden="true" />
                  <strong>{only.name}</strong>
                  <span className="agent-chip-what">{only.action}</span>
                </button>;
              }
              const shownMarks = operating.slice(0, 3);
              const tip = operating.map(a => `${a.name} · ${a.action}`).join('\n');
              return <button className="agent-chip working multi" title={tip}
                onClick={() => { if (!studioOpen) studio(); else toggleConnect(); }}>
                <span className="agent-chip-stack multi" aria-hidden="true">
                  {shownMarks.map((a, idx) => (
                    <span key={a.id} className="agent-chip-avatar" style={{ zIndex: shownMarks.length - idx }}>
                      <ProviderMark name={a.markName} size={13} />
                    </span>
                  ))}
                </span>
                <span className="pulse-dot" aria-hidden="true" />
                <strong><RollingNumber value={operating.length} /> active</strong>
              </button>;
            })()}
            {/* With the sidebar away, the connection and connected Agent marks are shown here. */}
            {!navigation && <ConnectTrigger compact buttonRef={contextTrigger} phase={phase} connectionNote={connectionNote} summary={connectSummary} open={context && !feedbackContext} onToggle={toggleConnect} />}
            {projectVisible && studioOpen && snapshot && arrangeable && <div className="topbar-open">
              <button ref={topbarOpenBtnRef} type="button" className="side-toggle topbar-open-trigger" aria-haspopup="menu" aria-expanded={topbarMenuOpen} aria-label="Open view" title="Open Notebook, Terminal, Plots, Variables or a file in Studio" onClick={() => setTopbarMenuOpen(v => !v)}><Icon name="plus" size={15} /><span>Views</span></button>
              <AnchoredPopover
                open={topbarMenuOpen}
                anchor={topbarOpenBtnRef.current}
                placement="bottom-end"
                role="menu"
                label="Open a view in Studio"
                className="topbar-open-pop"
                onClose={refocus => { setTopbarMenuOpen(false); if (refocus) topbarOpenBtnRef.current?.focus({ preventScroll: true }); }}
                onClick={e => { const btn = (e.target as HTMLElement).closest('button'); if (btn && !btn.classList.contains('page-add-more-toggle')) setTopbarMenuOpen(false); }}
              >
                <div className="topbar-open-head"><span>Open in Studio</span><button className="text-button" onClick={() => { setTopbarMenuOpen(false); newWorkspace(); }}><Icon name="plus" size={13} />New workspace</button></div>
                {addMenu(undefined, sharedWorkspace())}
              </AnchoredPopover>
            </div>}
            {/* The two things the panel beside the work can hold, above where it opens: the project's notes and the Agent. */}
            {projectVisible && !link && <button ref={notesTrigger} className="side-toggle" aria-expanded={notesOpen} aria-label="Project notes" title={notesOpen ? 'Hide the project notes' : 'Show the project notes'} onClick={() => { showNotes(!notesOpen); setContext(false); }}><Icon name="document" size={16} /><span>Notes</span></button>}
            {projectVisible && <button ref={agentTrigger} className="agent-toggle" aria-expanded={agentOpen} aria-label="Agent panel" title={agentOpen ? 'Hide the Agent panel' : 'Talk to the Agent beside this page'} onClick={() => { setAgentOpen(v => !v); setContext(false); }}><Icon name="chat" size={16} /><span>Agent</span></button>}
          </div>
        </header>}
        <div className="content-row">
          <main id="main" tabIndex={-1} className={(studioOpen || (screen === 'project' && (section === 'file' || section === 'graph'))) && snapshot ? 'main project-main workspace-main' : 'main'}>
            <AnimatePresence initial={false}>
              {noticeEntry && (noticeEntry.projectId === null || (screen === 'project' && noticeEntry.projectId === project?.id)) && <motion.div key="notice" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.16, ease: easings.outExpo }} className="offline-bar notice-bar" role="status"><Icon name="info" size={17} /><p>{noticeEntry.text}</p>{noticeEntry.action && <button className="primary" onClick={noticeEntry.action.run}>{noticeEntry.action.label}</button>}<button onClick={() => setNotice('')}>Dismiss</button></motion.div>}
              {captureExport && <motion.div key="capture" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.16, ease: easings.outExpo }} className={'offline-bar ' + (captureExport.error ? '' : 'notice-bar capture-export-bar')} role={captureExport.error ? 'alert' : 'status'}>
                <Icon name={captureExport.error ? 'offline' : captureExport.busy ? 'refresh' : 'check'} size={17} />
                <p>{captureExport.busy ? `Exporting ${captureExport.label}…`
                  : captureExport.error ? `${captureExport.label} failed: ${captureExport.error}`
                  : <>Exported {captureExport.label} to <code>{captureExport.primaryPath ?? captureExport.destination}</code>{captureExport.partialReason ? ` (${captureExport.partialReason})` : ''}</>}</p>
                {!captureExport.busy && captureExport.primaryPath && captureExport.format === 'png' && <button onClick={() => showPath(captureExport.primaryPath!)}>Open</button>}
                {!captureExport.busy && <button onClick={() => setCaptureExport(null)}>Dismiss</button>}
              </motion.div>}
              {closedWorkspace && closedWorkspace.projectId === project?.id && <motion.div key="closed-ws" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.16, ease: easings.outExpo }} className="offline-bar notice-bar" role="status"><Icon name="info" size={17} /><p>{compositionName(closedWorkspace.id, closedWorkspace.projectId)} is closed. Its files, sessions and conversations are unchanged.</p><button onClick={reopenWorkspace}>Undo</button><button className="shell-quiet" aria-label="Dismiss" onClick={() => setClosedWorkspace(null)}><Icon name="close" size={14} /></button></motion.div>}
              {removedProject && <motion.div key="removed-proj" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.16, ease: easings.outExpo }} className="offline-bar notice-bar" role="status"><Icon name="info" size={17} /><p>{name(removedProject.project)} is removed from Rho{runningWords(removedProject.stopped) ? ', with ' + runningWords(removedProject.stopped) + ' stopped' : ''}. Its folder and files are as they were.</p><button onClick={restoreProject}>Undo</button><button className="shell-quiet" aria-label="Dismiss" onClick={() => setRemovedProject(null)}><Icon name="close" size={14} /></button></motion.div>}
            </AnimatePresence>
            {screen === 'project' && snapshot?.presentation?.pending && <div className="offline-bar" role="status"><p>New output is ready. Your current views are kept.</p><button onClick={() => showSection('files')}>Show files</button></div>}
            {(phase === 'offline' || reconnecting) && <div className="offline-bar" role="alert"><Icon name="offline" size={17} /><p>{reconnecting ? 'Reconnecting. ' : "Can't reach Rho. "}{seen}</p><ActionButton loading={reconnecting} loadingLabel="Reconnecting…" onClick={reread}>Reconnect</ActionButton></div>}
            <motion.div
              key={appPage + ':' + (project?.id ?? '')}
              className="rho-view-stage"
              initial={pageDir !== 0 ? { opacity: 0.72, x: pageDir > 0 ? 18 : -18 } : false}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.18, ease: easings.outExpo }}
            >
            {screen === 'processes' && !link ? <Suspense fallback={<Loading text="Reading local processes…" />}><ProcessesPage client={client!} onReport={r => setProcessSummary(r.summary)} back={project ? { label: 'Back to ' + name(project), run: () => { setScreen('project'); setMainFocus(true); } } : { label: 'Back to projects', run: goHome }} /></Suspense>
              : screen === 'home' || !project ? <Home client={client!} projects={projects} folder={folder} focusRequest={homeFocus} onFocused={() => setHomeFocus(false)} createRequest={homeCreate} onChoose={chooseProject} onOpened={opened} onRemove={link ? undefined : removeProject} onAccessEnded={() => useLocalAccess('That access has ended. This tab uses this machine.')} />
              : !snapshot ? (projectLoadError || phase === 'offline' || project.missingRoot ? <div className="studio-empty project-error-state" role="alert">
                  <span className="empty-symbol"><Icon name="offline" size={24} stroke={1.6} /></span>
                  <h2>Could not open {name(project)}</h2>
                  <p>{projectLoadError || error || `The project folder (${project.root}) is currently unavailable.`}</p>
                  <div className="empty-actions">
                    <button className="primary" onClick={reread}><Icon name="refresh" size={15} /><span>Try again</span></button>
                    {!link && <button className="danger" onClick={() => removeProject(project)}>Remove from Rho</button>}
                    <button onClick={goHome}>Back to projects</button>
                  </div>
                </div> : <Loading text="Opening project…" />)
              : screen === 'plugins' ? <Suspense fallback={<Loading text="Opening plugins…" />}><PluginCatalog client={client} projectId={project.id} canManage={!link} catalog={snapshot.catalog} project={name(project)} pluginId={pluginId} onSelect={choosePlugin} live={{ client: client!, snapshot, files: files.files, values: values.sessions, principalId: connection.principalId, onAbout: about, onOpenInStudio: arrangeable ? (pluginId, entryId) => void openPluginInStudio(pluginId, entryId) : undefined }} back={pluginReturn ? { label: 'Back to project', run: () => { setPluginReturn(false); setPluginId(''); setScreen('project'); setMainFocus(true); } } : undefined} /></Suspense>
              : studioOpen ?
                <div className="studio-main">
                {/* A person's workspace is its views alone: each group of tabs adds a view with its
                    own +, views move by dragging their tabs, and the Agent's work is in the Graph.
                    A conversation's Studio names the conversation and the part of its work shown. */}
                {shownProcess && <div className="studio-bar">
                  <span className="studio-mode-badge" title="Read-only replay and files for this Agent conversation">Conversation</span>
                  <h2 className="studio-title" title={shownTitle + (!link ? ' · Double-click to rename' : '')}
                    onDoubleClick={!link ? () => { studioTitleCancelled.current = false; studioTitleInput.current = null; setEditingStudioTitle(shownTitle); } : undefined}>
                    {shownSession ? (
                      <span className="studio-title-mark" aria-hidden="true">
                        <ProviderMark name={shownSession.agent} size={16} />
                        {(shownSession.state === 'running' || agentSessions.all.some(a => a.running && a.conversationId === shownProcess)) && <span className="pulse-dot" />}
                      </span>
                    ) : <Icon name="chat" size={15} />}
                    {editingStudioTitle !== null ? <input ref={el => { if (el && studioTitleInput.current !== el) { studioTitleInput.current = el; el.focus(); el.select(); } }} className="studio-title-input" value={editingStudioTitle} maxLength={80} aria-label={'Rename ' + shownTitle}
                      onChange={e => setEditingStudioTitle(e.target.value)}
                      onCompositionStart={studioTitleIme.onCompositionStart}
                      onCompositionEnd={studioTitleIme.onCompositionEnd}
                      onBlur={() => { studioTitleIme.onBlur(); if (!studioTitleCancelled.current && editingStudioTitle.trim()) renameConversationTitle(project.id, shownProcess, editingStudioTitle); studioTitleCancelled.current = false; setEditingStudioTitle(null); studioTitleInput.current = null; }}
                      onKeyDown={e => {
                        e.stopPropagation();
                        if (studioTitleIme.isBlocked(e)) return;
                        if (e.key === 'Enter') { e.preventDefault(); if (editingStudioTitle.trim()) renameConversationTitle(project.id, shownProcess, editingStudioTitle); setEditingStudioTitle(null); studioTitleInput.current = null; }
                        else if (studioTitleIme.isEscape(e)) { e.preventDefault(); studioTitleCancelled.current = true; setEditingStudioTitle(null); studioTitleInput.current = null; }
                      }} /> : <span>{shownTitle}</span>}
                  </h2>
                  <div ref={setStepsSlot} className="steps-slot" />
                  <div className="studio-bar-actions">
                    <button className={'small-button studio-quick' + (replayTimeline || replay.at !== null || replay.playing ? ' active' : '')} aria-pressed={replayTimeline || replay.at !== null || replay.playing} title="Show or hide step-by-step replay timeline" onClick={() => {
                      const hide = replayTimeline || replay.at !== null || replay.playing;
                      if (hide) setReplay(r => ({ ...r, at: null, playing: false }));
                      setReplayTimeline(!hide);
                    }}><Icon name="restore" size={14} /><span>Replay</span></button>
                  </div>
                </div>}
                {companionChrome && project && <header className="companion-bar" data-rho-companion-bar="true" aria-label="Companion window">
                  <span className="companion-bar-brand">
                    <Icon name="monitor" size={14} stroke={1.9} />
                    <span>{name(project)}</span>
                    <span className="companion-bar-sep" aria-hidden="true">·</span>
                    <span className="companion-bar-place">{compositionName(composition?.compositionId ?? compositionId, project.id)}</span>
                    <span className="companion-bar-badge">Companion</span>
                  </span>
                  {studioAgents.operatingItems.length > 0 && (
                    <span className="companion-bar-status" title={studioAgents.operatingItems.map(a => `${a.name} · ${a.action}`).join('\n')}>
                      <span className="pulse-dot" aria-hidden="true" />
                      <span>{studioAgents.operatingItems.length === 1 ? studioAgents.operatingItems[0]!.name : `${studioAgents.operatingItems.length} Agents active`}</span>
                    </span>
                  )}
                  <div className="companion-bar-actions">
                    {snapshot && arrangeable && <>
                      <button ref={companionOpenBtnRef} type="button" className="shell-companion-btn" aria-haspopup="menu" aria-expanded={companionMenuOpen} onClick={() => setCompanionMenuOpen(v => !v)}><Icon name="plus" size={13} /><span>Views</span></button>
                      <AnchoredPopover
                        open={companionMenuOpen}
                        anchor={companionOpenBtnRef.current}
                        placement="bottom-end"
                        role="menu"
                        label="Open a view in this companion window"
                        className="topbar-open-pop"
                        onClose={refocus => { setCompanionMenuOpen(false); if (refocus) companionOpenBtnRef.current?.focus({ preventScroll: true }); }}
                        onClick={e => { const btn = (e.target as HTMLElement).closest('button'); if (btn && !btn.classList.contains('page-add-more-toggle')) setCompanionMenuOpen(false); }}
                      >
                        <div className="topbar-open-head"><span>Open in companion window</span></div>
                        {addMenu(undefined, sharedWorkspace())}
                      </AnchoredPopover>
                    </>}
                    <button type="button" className="shell-companion-btn primary" onClick={exitCompanionWindow}><Icon name="dock-back" size={13} /><span>Dock all back</span></button>
                  </div>
                </header>}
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
                  onOpenConnect={toggleConnect}
                /></Suspense>}
                {shownProcess ? <Suspense fallback={<Loading text="Opening the conversation's Studio…" />}><ProcessStudio key={snapshot.project.id + shownProcess} client={client!} snapshot={snapshot} files={files} conversationId={shownProcess} initialView={typeof openView === 'string' ? openView : undefined} notesText={notes.text}
                    showTimeline={replayTimeline || replay.at !== null || replay.playing}
                    at={replay.at} playing={replay.playing} speed={replay.speed} onAt={seekStudio} onPlaying={playing => setReplay(r => ({ ...r, playing }))} onSpeed={speed => setReplay(r => ({ ...r, speed }))}
                    stepsTarget={stepsSlot} agentNow={agentSessions.all.find(a => a.conversationId === shownProcess) ?? agentNow} studioAgents={studioAgents.items} following={followingHere}
                    workspace={{ onAbout: about, contextTarget: context ? contextSlot : null, principalId: connection.principalId, feedbackContextActive: feedbackContext, onShowContext: () => { setFeedbackContext(true); setContext(true); setAgentOpen(false); }, onCommands: setLayoutCommands, agentTarget: agentOpen ? agentSlot : null, onShowAgent: () => setAgentOpen(true), onPersonMoved: stopFollowing, onConversation: openConversation, onExplore: exploreFile, onObject: openObject, prepared, onPrepare: setPrepared }} /></Suspense>
                : composition ? <Suspense fallback={<Loading text="Opening workspace…" />}><Workspace key={snapshot.project.id + composition.compositionId} composition={composition} snapshot={snapshot} client={client!} onAbout={about} contextTarget={context ? contextSlot : null} principalId={connection.principalId} feedbackContextActive={feedbackContext} onShowContext={() => { setFeedbackContext(true); setContext(true); setAgentOpen(false); }} openView={openView} onCommands={setLayoutCommands} agentTarget={agentOpen ? agentSlot : null} onShowAgent={() => setAgentOpen(true)}
                    presences={presences} onPersonMoved={() => setFollowing(false)} following={followingHere && openFollowed}
                    onConversation={openConversation} prepared={prepared} onPrepare={setPrepared} addView={arrangeable ? addMenu : undefined}
                    windowMode={companionChrome ? 'companion' : 'primary'}
                    windowId={companionChrome ? companionWindowId : null}
                    initialWindowViews={companionChrome ? companionViews : null}
                    onDockAllComplete={companionChrome ? exitCompanionWindow : undefined}
                    onWindowCoordinator={coord => { windowCoordinatorRef.current = coord; }}
                    onRoutedAction={!companionChrome ? handleRoutedAction : undefined}
                    onWindowLayoutChanged={setWindowLayoutKey}
                    empty={arrangeable ? <div className="studio-empty page-empty"><span className="empty-symbol"><Icon name="layout" size={26} stroke={1.5} /></span><h2>This workspace is empty</h2><p>Put the Notebook here to work in the live R and Python sessions, or a project file to look at it beside them.</p>{pageAdd}</div> : undefined} /></Suspense>
                  : <StudioEmpty root={project.root} agent={agentNow} operatingCount={studioAgents.operatingItems.length} operatingNames={studioAgents.operatingItems.map(a => a.name)} following={followingHere} onAgent={() => { setAgentOpen(true); setContext(false); }} onFiles={showFiles} add={arrangeable ? pageAdd : null} />}
                </div>
              : section === 'file' && shownFile ? (fileOnScreen ? <Suspense fallback={<Loading text="Opening file…" />}><FilePreview client={client!} snapshot={snapshot} item={fileOnScreen} items={sources![shownFile.row]} kind={sourceLabels[shownFile.row]} principalId={connection.principalId} workspace={sharedWorkspace} onExplore={canExplore(snapshot) ? exploreFile : undefined}
                  onMove={item => showFile(shownFile.row, item)} onStudio={layout} onList={() => showSources(shownFile.row)} onAbout={about} /></Suspense>
                : !sources ? <Loading text="Reading the project folders…" />
                : <div className="studio-empty"><span className="empty-symbol"><Icon name="file" size={26} stroke={1.5} /></span><h2>This file is no longer in the project</h2><p>{shownFile.key.replace(/^\w+:/, '')} was not found when the folders were last read. It may have been moved or removed.</p><div className="empty-actions"><button onClick={() => showSources(shownFile.row)}>All {sourceLabels[shownFile.row].toLowerCase()}</button></div></div>)
              : section === 'review' ? <Suspense fallback={<Loading text="Opening review…" />}><Reviews key={snapshot.project.id+':'+connection.principalId} client={client!} snapshot={snapshot} principalId={connection.principalId} annotationId={reviewId} initialAnchor={reviewAnchor} notesTitles={notes.titles} canAsk={canReview} onBrowseFiles={arrangeable && canReview ? showFiles : undefined} onGraph={ref=>{showSection('graph');setGraphResource(ref);}} onSent={id => { setSelectedConversation(id); setAgentOpen(true); }} /></Suspense>
              : section === 'console' ? <section className="project-page console-section" aria-labelledby="console-title"><header className="page-heading"><div><h1 id="console-title">Console</h1></div></header>
                  <Suspense fallback={<Loading text="Opening the Console…" />}><ConsolePage client={client!} snapshot={snapshot} files={files} focusTurn={consoleTurn} onPath={showPath} onConversation={id => { setSelectedConversation(id); setAgentOpen(true); setContext(false); }} /></Suspense></section>
              : section === 'notebook' ? <section className="project-page notebook-section" aria-labelledby="notebook-title"><header className="page-heading"><div><h1 id="notebook-title">Notebook</h1><p>Live R and Python sessions you share with the Agent</p></div><Suspense fallback={null}><FormSwitch form={notebookForm} onForm={form => { setNotebookForm(form); saveForm(form); }} /></Suspense></header>
                  <Suspense fallback={<Loading text="Opening the Notebook…" />}><NotebookPage client={client!} snapshot={snapshot} onConversation={openConversation} onObject={openObject} form={notebookForm} shell={shell}
                    notebooks={notebookNames(snapshot.compositions)} sessionLinks={arrangeable && sessions ? { openSession: showNotebook, sessions: () => sessionViewOnPage(sharedWorkspace(), 'sessions') } : undefined} /></Suspense></section>
              : section === 'skills' ? <Suspense fallback={<Loading text="Opening skills…" />}><ProjectSkillsPage client={client!} snapshot={snapshot} onPath={showPath} onConversation={openConversation} onNotebook={showNotebook} onRhoSkills={() => showSection('rho-skills')} onAskAgent={() => talk()} onUseSkill={useSkillInChat} /></Suspense>
              : section === 'rho-skills' ? <Suspense fallback={<Loading text="Opening Rho Skills…" />}><RhoSkillsPage client={client!} snapshot={snapshot} onProjectSkills={hasPlugin('skills') ? () => showSection('skills') : undefined} onPlugins={plugins} /></Suspense>
              : section === 'graph' ? <Suspense fallback={<Loading text="Opening the graph…" />}><WorkGraph key={snapshot.project.id} onReview={id => reviewNavigation.current(id)} initialResource={graphResource} client={client!} snapshot={snapshot} files={files} agentNow={agentSessions.all.find(a => a.conversationId === selectedConversation) ?? agentNow} following={following} principalId={connection.principalId} notesText={notes.text}
                  onFollow={() => follow()} onStopFollowing={() => setFollowing(false)} onStudio={layout} workspace={sharedWorkspace} onAbout={about} onAgent={id => { if (id) setSelectedConversation(id); setAgentOpen(true); setContext(false); }} /></Suspense>
              : <Suspense fallback={<Loading text="Opening project…" />}><ProjectOverview onSources={showSources} key={project.id} section={section} onReview={id => reviewNavigation.current(id)} notesText={notes.text} notesTitles={notes.titles} onOpenWorkspace={openWorkspace} workspace={sharedWorkspace} onExplore={exploreFile} category={category} files={files} sources={sources} onFile={showFile} linked={!!link} onPath={showPath} onNewConversation={() => talk()} agentTab={agentTab} onAgentTab={setAgentTab} onSection={go} onConsole={showConsole} onNotebook={showNotebook} onOpenNotes={!link ? () => showNotes(true) : undefined} onCompareStaleClaim={claim => compareStaleClaimRef.current(claim)} onAgent={id => { if (id) setSelectedConversation(id); setAgentOpen(true); setContext(false); }} client={client!} onProjectChanged={next => { setProject(next); setProjects(list => list.map(p => p.id === next.id ? next : p)); }} project={project} snapshot={snapshot} onLayout={layout} onOpened={(id, view) => { layout(id, view); reread(); }} /></Suspense>}
            </motion.div>
          </main>
          {/* At the breakpoint the sheet takes over immediately. An exiting desktop
              panel would briefly mount two composers and slide beyond the viewport. */}
          {!narrow && <AnimatePresence initial={false}>
            {projectVisible && agentOpen && <SidePanel key="side-agent" label="Agent panel">{agentContents}</SidePanel>}
            {projectVisible && notesOpen && notesContents && <SidePanel key="side-notes" label="Notes panel">{notesContents}</SidePanel>}
            {context && <motion.aside key="side-context" id="project-context" className="context-drawer inspector-pane" aria-label={feedbackContext ? 'Your question' : 'Context and access'} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 20 }} transition={{ duration: 0.2, ease: easings.outExpo }}><div className="drawer-heading"><h2>{feedbackContext ? 'Your question' : 'Connection & access'}</h2><button className="icon-button" aria-label="Close context" onClick={() => { setContext(false); contextTrigger.current?.focus(); }}><Icon name="close" size={18} /></button></div>{contextSections}</motion.aside>}
          </AnimatePresence>}
        </div>
      </div>
    </div>
    {narrow && navigation && <Overlay className="drawer" label="Navigation" returnFocus={navigationTrigger} onClose={() => setNavigation(false)}><button className="icon-button drawer-close" aria-label="Close navigation" onClick={() => setNavigation(false)}><Icon name="close" size={18} /></button><div className="drawer-nav">{navigationContents}</div></Overlay>}
    {narrow && agentOpen && <Overlay className="context-sheet" label="Agent panel" returnFocus={agentTrigger} onClose={() => setAgentOpen(false)}>{agentContents}</Overlay>}
    {narrow && notesOpen && notesContents && <Overlay className="context-sheet" label="Notes panel" returnFocus={notesTrigger} onClose={() => showNotes(false)}>{notesContents}</Overlay>}
    {narrow && context && <Overlay className="context-sheet" label={feedbackContext ? 'Your question' : 'Context and access'} returnFocus={contextTrigger} onClose={() => setContext(false)}><div className="drawer-heading"><h2>{feedbackContext ? 'Your question' : 'Connection & access'}</h2><button className="done-button" onClick={() => setContext(false)}>Done</button></div>{contextSections}</Overlay>}
    <dialog ref={dialog} className="commands" aria-label="Commands" onCancel={e => { if (isDocumentImeCancelBlocked()) { e.preventDefault(); return; } setCommands(false); }} onClose={e => { if (e.currentTarget.open) return; setCommands(false); const next = afterCommands.current; afterCommands.current = null; if (next) next(); else commandReturn()?.focus(); }} onClick={e => { if (e.target === e.currentTarget) setCommands(false); }}>{commands && <Suspense fallback={null}><CommandPalette groups={groups} onRun={runCommand} /></Suspense>}</dialog>
    <dialog ref={removeDialog} className="confirm" aria-labelledby="remove-title" aria-describedby="remove-body" onCancel={event => { if (removing?.busy) event.preventDefault(); }} onClose={() => setRemoving(null)}>
      {removing && <><h2 id="remove-title">Remove {name(removing.project)} from Rho?</h2>
        <p id="remove-body">Rho is running work in it: {runningWords(removing.running)}. Removing the project stops {removing.running.conversations + removing.running.sessions + removing.running.terminals + removing.running.commands === 1 ? 'it' : 'each'}{removing.running.sessions ? ', and the values in a stopped session are gone' : ''}. The folder and its files are not touched.</p>
        {removing.problem && <p className="inline-error" role="alert">{removing.problem}</p>}
        <div className="dialog-actions"><button disabled={removing.busy} onClick={() => setRemoving(null)}>Cancel</button><HoldButton className="danger" durationMs={700} holdHint="Hold to stop & remove…" loading={removing.busy} loadingLabel="Stopping…" onConfirm={() => removeProject(removing.project, true)}>Hold to stop &amp; remove</HoldButton></div></>}
    </dialog>
    <dialog ref={confirmDialog} className="confirm" aria-labelledby="disconnect-title" aria-describedby="disconnect-body" onCancel={() => setConfirming(false)} onClose={() => { setConfirming(false); confirmReturn.current?.focus(); }}>
      <h2 id="disconnect-title">Use this machine's access?</h2><p id="disconnect-body">This tab stops using its link and keeps working as this machine. Open projects, unsaved edits and running work are unchanged.</p><div className="dialog-actions"><button onClick={() => setConfirming(false)}>Cancel</button><button className="danger" onClick={() => useLocalAccess('This tab now uses this machine.')}>Use this machine</button></div>
    </dialog>
  </div></StudioCollabContext.Provider></StudioToolsContext.Provider></PanelContext.Provider></ShellContext.Provider></ExternalConversationsContext.Provider>;
}
// The newest thing the Agent reported doing, in the words the Agent panel uses.
// Paths inside the project read as the project names them.
function doing(now: AgentNow, root?: string) {
  if (!now.latest) return 'Answering';
  let text = [now.latest.verb, now.latest.target].filter(Boolean).join(' ');
  if (root) text = text.split(root.replace(/\/+$/, '') + '/').join('').split(root.replace(/\/+$/, '')).join('.');
  return text;
}
// A workspace before anything is open in it says what will appear there.
function StudioEmpty({ root, agent, operatingCount = 0, operatingNames = [], following, onAgent, onFiles, add }: { root: string; agent: AgentNow | null; operatingCount?: number; operatingNames?: readonly string[]; following: boolean; onAgent: () => void; onFiles: () => void; add?: ReactNode }) {
  const working = !!agent?.running || operatingCount > 0;
  // A workspace the person may arrange offers its views, as an empty one does.
  if (add && !working) return <div className="studio-empty page-empty rho-grid-crosshair"><span className="empty-symbol"><Icon name="layout" size={26} stroke={1.5} /></span><h2>This workspace is empty</h2><p>Put the Notebook here to work in the live R and Python sessions, or a project file to look at it beside them.</p>{add}</div>;
  const heading = operatingCount > 1
    ? `${operatingCount} Agents are working`
    : agent?.running
      ? `${agent.agent} is working`
      : operatingCount === 1
        ? `${operatingNames[0]} is working`
        : 'Nothing open in this workspace yet';
  const body = operatingCount > 1
    ? `Active now: ${operatingNames.join(', ')}. Click any Agent above to open its files or conversation here.`
    : agent?.running
      ? (following ? `Files it reads or changes open here as it goes. Now: ${doing(agent, root)}.` : `Now: ${doing(agent, root)}.`)
      : operatingCount === 1
        ? 'Click the active Agent above to inspect its recent calls or open files here.'
        : 'Files the Agent reads or changes open here while you follow it. You can also open files from Sources.';
  return <div className="studio-empty rho-grid-crosshair">
    <span className="empty-symbol">{working ? <span className="pulse-dot large" aria-hidden="true" /> : <Icon name="layout" size={26} stroke={1.5} />}</span>
    <h2>{heading}</h2>
    <p>{body}</p>
    <div className="empty-actions"><button className={working ? undefined : 'primary'} onClick={onAgent}><Icon name="prompt" size={17} stroke={1.6} /><span>{working ? 'Show conversation' : 'Ask Agent'}</span></button><button onClick={onFiles}><Icon name="table" size={17} stroke={1.6} /><span>Browse data</span></button></div>
  </div>;
}
function Loading({ text }: { text: string }) { return <div className="loading-state" role="status"><span className="loading-dot" /><span>{text}</span></div>; }

// The Agent panel's width, set by dragging its edge or with the arrow keys on it. It is this
// viewer's own preference, kept in this browser only.
const panelWidths = { min: 280, max: 760, initial: 344, step: 24 };
const panelKey = 'rho.agentPanel.width.v1';
function readWidth() { try { const value = Number(localStorage.getItem(panelKey)); return value >= panelWidths.min ? value : panelWidths.initial; } catch { return panelWidths.initial; } }
function SidePanel({ label, children }: { label: string; children: ReactNode }) {
  const [width, setWidth] = useState(readWidth);
  const widest = () => Math.max(panelWidths.min, Math.min(panelWidths.max, Math.round(innerWidth * 0.6)));
  const set = (value: number) => { const next = Math.round(Math.min(widest(), Math.max(panelWidths.min, value))); setWidth(next); try { localStorage.setItem(panelKey, String(next)); } catch {} };
  function drag(event: ReactPointerEvent<HTMLDivElement>) {
    const handle = event.currentTarget, start = event.clientX, from = width;
    handle.setPointerCapture(event.pointerId); document.body.dataset.resizing = 'col';
    const move = (e: PointerEvent) => set(from + start - e.clientX);
    const stop = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', stop); handle.removeEventListener('pointercancel', stop); delete document.body.dataset.resizing; };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', stop); handle.addEventListener('pointercancel', stop);
  }
  const shown = Math.min(width, widest());
  return <motion.aside className="inspector-pane side-panel" aria-label={label} style={{ flexBasis: shown, width: shown }} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 20 }} transition={{ duration: 0.2, ease: easings.outExpo }}>
    <div className="panel-resizer" role="separator" aria-orientation="vertical" aria-label={'Resize ' + label} tabIndex={0} aria-valuemin={panelWidths.min} aria-valuemax={widest()} aria-valuenow={shown}
      onPointerDown={drag} onDoubleClick={() => set(panelWidths.initial)}
      onKeyDown={event => { const step = event.key === 'ArrowLeft' ? panelWidths.step : event.key === 'ArrowRight' ? -panelWidths.step : 0; if (step) { event.preventDefault(); set(shown + step); } }} />
    <div className="side-panel-body">{children}</div>
  </motion.aside>;
}

// A modal overlay below 768. Focus stays inside; Escape, the backdrop or its own button closes it,
// and focus returns to the button that opened it.
function Overlay({ className, label, returnFocus, onClose, children }: { className: string; label: string; returnFocus: RefObject<HTMLElement | null>; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!; dialog.showModal();
    // Portalled owner content follows a different React ancestor. Trap actual DOM keys
    // so its last focusable control stays inside this modal too.
    dialog.addEventListener('keydown', trapTab);
    return () => { dialog.removeEventListener('keydown', trapTab); if (dialog.open) dialog.close(); returnFocus.current?.focus(); };
  }, []);
  return <dialog ref={ref} className={className} aria-label={label} onClose={onClose}
    onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>{children}</dialog>;
}
// Resolve the tab's identity before mounting any project readers. A temporary
// local client could otherwise fetch a broader catalog while pairing is pending.
const appRoot = createRoot(document.getElementById('root')!);
function mount(initialLink: BrowserConnection | null, linkNotice?: string) {
  appRoot.render(<MotionConfig reducedMotion="user"><App initialLink={initialLink} linkNotice={linkNotice} /></MotionConfig>);
}
if (linkCode === null) mount(restoreSession());
else {
  appRoot.render(<Loading text="Using the link in this tab…" />);
  BrowserClient.pair(location.origin, linkCode).then(next => {
    try { sessionStorage.setItem(sessionKey, JSON.stringify(next)); }
    catch {
      appRoot.render(<div className="empty-state compact" role="alert">
        <p>This tab could not save the session. Enable tab storage and open a new link.</p>
      </div>);
      return;
    }
    mount(next);
  }, e => mount(null, 'That link could not be used. This tab uses this machine instead.' + (accessEnded(e) ? '' : ' ' + humanError(e))));
}
