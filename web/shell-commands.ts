import type { BrowserConnection, ProjectSummary, WorkspaceSnapshot } from '../src/browser.js';
import type { AgentTab } from './agent-tab.js';
import { pathIcon } from './agent-work.js';
import { compositionName, processComposition } from './canvas.js';
import type { Command, CommandGroup } from './commands.js';
import type { SessionView } from './explore.js';
import { projectName as name } from './home.js';
import type { IconName } from './icons.js';
import type { Section } from './project.js';
import type { Phase } from './shell-address.js';
import type { CaptureExportKind } from './shell-capture.js';
import { themeModes, themePresets, type ThemeMode, type ThemePreset } from './theme.js';

export type ShellConversationItem = {
  conversationId: string;
  title: string;
  agent: string;
  originAgent: string | null;
  lastAt: string;
  state: string;
};

export function buildShellCommandGroups(opts: {
  screen: 'home' | 'project' | 'plugins' | 'processes';
  project: ProjectSummary | null;
  projects: ProjectSummary[];
  projectVisible: boolean;
  snapshot: WorkspaceSnapshot | null;
  link: BrowserConnection | null;
  phase: Phase;
  narrow: boolean;
  navigation: boolean;
  sidebarName: string;
  context: boolean;
  feedbackContext: boolean;
  arrangeable: boolean;
  sessions: boolean;
  canReview: boolean;
  studioOpen: boolean;
  shownProcess: string | null;
  composition: WorkspaceSnapshot['compositions'][number] | undefined;
  installedExtensions: Array<{ id: string; title: string; enabled: boolean }>;
  conversations: ShellConversationItem[];
  files: Array<{ path: string }>;
  layoutCommands: CommandGroup | null;
  theme: { mode: ThemeMode; preset: ThemePreset; setMode: (m: ThemeMode) => void; setPreset: (p: ThemePreset) => void };
  sessionTitle: (c: { conversationId: string; agentTitle?: string | null; title: string }) => string;
  sharedWorkspace: () => string;
  setScreen: (screen: 'home' | 'project' | 'plugins' | 'processes') => void;
  showOverview: () => void;
  showSection: (section: Section) => void;
  showAgentPage: (tab: AgentTab) => void;
  openReviewDrawer: () => void;
  plugins: () => void;
  chooseProject: (next: ProjectSummary) => void;
  createProject: () => void;
  openProjectFolder?: () => void;
  openAnotherProject: () => void;
  setNavigation: (next: boolean | ((v: boolean) => boolean)) => void;
  toggleContext: () => void;
  showNotebook: () => void;
  showVariables: () => void;
  sessionViewOnPage: (page: string, kind: SessionView) => void;
  showConsole: () => void;
  newTerminalOnPage: (page: string) => void;
  showFiles: () => void;
  openPluginInStudio: (pluginId: string) => void;
  newWorkspace: () => void;
  closeWorkspace: (id: string) => void;
  runCaptureExport: (kind: CaptureExportKind) => void;
  switchProject: (next: ProjectSummary) => void;
  showProcess: (id: string) => void;
  showPath: (path: string) => void;
  reread: () => void;
  openProcesses: () => void;
  askDisconnect: () => void;
}): CommandGroup[] {
  const {
    screen, project, projects, projectVisible, snapshot, link, phase, narrow, navigation, sidebarName,
    context, feedbackContext, arrangeable, sessions, canReview, studioOpen, shownProcess, composition,
    installedExtensions, conversations, files, layoutCommands, theme, sessionTitle, sharedWorkspace,
  } = opts;
  return [
    {
      label: 'Go to',
      commands: [
        { id: 'home', label: 'Home', icon: 'home', run: () => opts.setScreen('home') },
        ...(project ? [
          { id: 'overview', label: 'Overview', icon: 'overview', meta: name(project), run: opts.showOverview },
          { id: 'settings', label: 'Project settings', icon: 'context', run: () => opts.showSection('settings') },
          { id: 'agents', label: 'Manage Agents', icon: 'spark', meta: 'Agents & connections', run: () => opts.showAgentPage('agents') },
          { id: 'conversations', label: 'Conversations', icon: 'chat', meta: name(project), run: () => opts.showAgentPage('conversations') },
          ...(canReview ? [{ id: 'review', label: 'Open review notes', icon: 'sticky', meta: 'Contextual drawer', run: () => opts.openReviewDrawer() }] satisfies Command[] : []),
          { id: 'plugins', label: 'Plugins', icon: 'plugins', run: opts.plugins },
          { id: 'rho-skills', label: 'Built-in Rho Skills', icon: 'tool', run: () => opts.showSection('rho-skills') },
        ] satisfies Command[] : projects.length > 0 ? [
          { id: 'plugins', label: 'Plugins', icon: 'plugins', meta: name(projects[0]!), run: () => { opts.chooseProject(projects[0]!); opts.plugins(); } },
          { id: 'rho-skills', label: 'Built-in Rho Skills', icon: 'tool', meta: name(projects[0]!), run: () => { opts.chooseProject(projects[0]!); opts.showSection('rho-skills'); } },
        ] satisfies Command[] : []),
        { id: 'create-project', label: 'New project…', icon: 'plus', run: opts.createProject },
        ...(opts.openProjectFolder ? [{ id: 'open-folder', label: 'Open folder…', icon: 'folder-plus', run: opts.openProjectFolder }] satisfies Command[] : []),
        { id: 'open', label: project ? 'All projects…' : 'Open a project…', icon: 'folder', run: opts.openAnotherProject },
      ],
    },
    {
      label: 'View',
      commands: [
        ...(narrow ? [{ id: 'navigation', label: 'Show navigation', icon: 'sidebar', run: () => opts.setNavigation(true) }] satisfies Command[]
          : projectVisible ? [{ id: 'navigation', label: (navigation ? 'Hide ' : 'Show ') + sidebarName.toLowerCase(), icon: 'sidebar', run: () => opts.setNavigation(v => !v) }] satisfies Command[] : []),
        { id: 'context', label: (context && !feedbackContext ? 'Hide' : 'Show') + ' Connection & access', icon: 'context', run: opts.toggleContext },
        ...(project && snapshot && arrangeable ? [
          ...(sessions ? [
            { id: 'notebook', label: 'Notebook', icon: 'code', meta: 'Studio', run: () => opts.showNotebook() },
            { id: 'variables', label: 'Variables', icon: 'list', meta: 'Studio', run: opts.showVariables },
            { id: 'plots', label: 'Plots', icon: 'chart', meta: 'Studio', run: () => opts.sessionViewOnPage(sharedWorkspace(), 'plots') },
            { id: 'flow', label: 'Data flow', icon: 'workflow', meta: 'Studio', run: () => opts.sessionViewOnPage(sharedWorkspace(), 'flow') },
            { id: 'sessions', label: 'Sessions', icon: 'monitor', meta: 'Studio', run: () => opts.sessionViewOnPage(sharedWorkspace(), 'sessions') },
            { id: 'servers', label: 'Servers', icon: 'server', meta: 'Studio', run: () => opts.sessionViewOnPage(sharedWorkspace(), 'servers') },
          ] satisfies Command[] : []),
          { id: 'console', label: 'Terminal', icon: 'prompt', meta: 'Studio', run: () => opts.showConsole() },
          { id: 'new-terminal', label: 'New terminal', icon: 'prompt', meta: 'Studio', run: () => opts.newTerminalOnPage(studioOpen && composition && !shownProcess ? composition.compositionId : sharedWorkspace()) },
          { id: 'files', label: 'Files', icon: 'folder', meta: 'Studio', run: opts.showFiles },
          ...installedExtensions.filter(e => e.enabled).map(ext => ({ id: 'ext-' + ext.id, label: ext.title, icon: 'plugins' as IconName, meta: 'Plugin · Studio', run: () => void opts.openPluginInStudio(ext.id) })),
          { id: 'new-workspace', label: 'New workspace', icon: 'plus', meta: 'Studio', run: opts.newWorkspace },
          ...(studioOpen && composition && !shownProcess ? [{ id: 'close-workspace', label: 'Close this workspace', icon: 'close', meta: compositionName(composition.compositionId, project.id), run: () => opts.closeWorkspace(composition.compositionId) }] satisfies Command[] : []),
        ] satisfies Command[] : []),
        ...(project && snapshot && !link && snapshot.catalog.operations.some(o => o.method === 'capture.export' && o.authorized && o.state === 'available') ? [
          { id: 'export-shot', label: 'Export snapshot (PNG)', icon: 'download', meta: 'Capture · Full window', run: () => void opts.runCaptureExport('shot') },
          { id: 'export-stage', label: 'Export clean stage (PNG)', icon: 'image', meta: 'Capture · Canvas only', run: () => void opts.runCaptureExport('stage') },
        ] satisfies Command[] : []),
      ],
    },
    ...(projects.length > 0 ? [{ label: 'Projects', commands: projects.map(p => ({ id: 'proj-' + p.id, label: name(p), icon: 'folder' as IconName, meta: p.id === project?.id && projectVisible ? 'Current' : 'Switch project', run: () => opts.switchProject(p) })) }] : []),
    ...(project && conversations.length > 0 ? [{ label: 'Conversations', commands: conversations.slice(0, 8).map(c => ({ id: 'conv-' + c.conversationId, label: sessionTitle(c), icon: 'chat' as IconName, meta: c.agent, run: () => opts.showProcess(processComposition(c.conversationId)) })) }] : []),
    ...(project && files.length > 0 ? [{ label: 'Project files', commands: files.slice(0, 40).map(f => ({ id: 'file-' + f.path, label: f.path.split('/').at(-1) ?? f.path, icon: pathIcon(f.path), meta: f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : undefined, run: () => opts.showPath(f.path) })) }] : []),
    // After navigation, so the default choice is never a change to the layout.
    ...(screen === 'project' && composition && layoutCommands ? [layoutCommands] : []),
    {
      label: 'Appearance',
      commands: [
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
      ],
    },
    {
      label: 'Connection',
      commands: [
        { id: 'read', label: phase === 'offline' ? 'Reconnect' : 'Refresh', icon: 'refresh', meta: 'Reads again · starts nothing', run: opts.reread },
        ...(!link ? [{ id: 'processes', label: 'Processes', icon: 'server' as IconName, meta: 'This machine · services & kernels', run: opts.openProcesses }] : []),
      ],
    },
    ...(link ? [{ label: 'This tab', commands: [{ id: 'disconnect', label: "Use this machine's access", icon: 'unlink', danger: true, run: opts.askDisconnect }] satisfies Command[] }] : []),
  ];
}
