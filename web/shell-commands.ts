import { uiText } from './i18n/messages.js';
import type { BrowserConnection, ProjectSummary, WorkspaceSnapshot } from '../src/browser.js';
import type { AgentTab } from './agent-tab.js';
import { pathIcon } from './agent-work.js';
import { compositionName, processComposition } from './canvas.js';
import { createElement } from 'react';
import { CommandPalette, type Command, type CommandGroup } from './commands.js';
import type { SessionView } from './explore.js';
import { projectName as name } from './home.js';
import type { IconName } from './icons.js';
import type { Section } from './project.js';
import type { Phase } from './shell-address.js';
import type { CaptureExportKind } from './shell-capture.js';
import { getLanguage } from './i18n/index.js';
import { themeModes, themePresets, type ThemeMode, type ThemePreset } from './theme.js';

export type ShellConversationItem = {
  principal?: string;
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
  openNotes?: () => void;
  plugins: () => void;
  openSkills: () => void;
  openMcp?: () => void;
  openThemeStudio?: () => void;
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
  openLayoutGallery?: (tab?: 'library' | 'save' | 'import' | 'community') => void;
  closeWorkspace: (id: string) => void;
  runCaptureExport: (kind: CaptureExportKind) => void;
  switchProject: (next: ProjectSummary) => void;
  showProcess: (id: string) => void;
  showPath: (path: string) => void;
  reread: () => void;
  openProcesses: () => void;
  askDisconnect: () => void;
}): CommandGroup[] {
  const { t } = getLanguage();
  const {
    screen, project, projects, projectVisible, snapshot, link, phase, narrow, navigation, sidebarName,
    context, feedbackContext, arrangeable, sessions, canReview, studioOpen, shownProcess, composition,
    installedExtensions, conversations, files, layoutCommands, theme, sessionTitle, sharedWorkspace,
  } = opts;
  return [
    {
      label: t.goTo,
      commands: [
        { id: 'home', label: t.home, icon: 'home', run: () => opts.setScreen('home') },
        ...(project ? [
          { id: 'overview', label: t.overview, icon: 'overview', meta: name(project), run: opts.showOverview },
          { id: 'settings', label: t.projectSettings, icon: 'context', run: () => opts.showSection('settings') },
          { id: 'agents', label: t.manageAgents, icon: 'spark', meta: t.agentsConnections, run: () => opts.showAgentPage('agents') },
          { id: 'conversations', label: t.conversations, icon: 'chat', meta: name(project), run: () => opts.showAgentPage('conversations') },
          ...(opts.openNotes ? [{ id: 'project-notes', label: t.projectNotes, icon: 'document', meta: 'project-notes.md', run: () => opts.openNotes!() }] satisfies Command[] : []),
          ...(canReview ? [{ id: 'review', label: uiText("Open sticky notes"), icon: 'sticky', meta: uiText("Sticky board"), run: () => opts.openReviewDrawer() }] satisfies Command[] : []),
          { id: 'plugins', label: t.plugins, icon: 'plugins', run: opts.plugins },
          { id: 'skills', label: t.skills, icon: 'book', run: opts.openSkills },
          ...(opts.openMcp ? [{ id: 'mcp', label: t.mcpServers, icon: 'plug', run: opts.openMcp }] satisfies Command[] : []),
          { id: 'rho-skills', label: t.builtinSkills, icon: 'tool', run: () => opts.showSection('rho-skills') },
        ] satisfies Command[] : projects.length > 0 ? [
          { id: 'plugins', label: t.plugins, icon: 'plugins', meta: name(projects[0]!), run: () => { opts.chooseProject(projects[0]!); opts.plugins(); } },
          { id: 'skills', label: t.skills, icon: 'book', meta: name(projects[0]!), run: () => { opts.chooseProject(projects[0]!); opts.openSkills(); } },
          ...(opts.openMcp ? [{ id: 'mcp', label: t.mcpServers, icon: 'plug', meta: name(projects[0]!), run: () => { opts.chooseProject(projects[0]!); opts.openMcp!(); } }] satisfies Command[] : []),
          { id: 'rho-skills', label: t.builtinSkills, icon: 'tool', meta: name(projects[0]!), run: () => { opts.chooseProject(projects[0]!); opts.showSection('rho-skills'); } },
        ] satisfies Command[] : []),
        { id: 'create-project', label: uiText("New project…"), icon: 'plus', run: opts.createProject },
        ...(opts.openProjectFolder ? [{ id: 'open-folder', label: getLanguage().t.openFolder, icon: 'folder-plus', run: opts.openProjectFolder }] satisfies Command[] : []),
        { id: 'open', label: project ? uiText("All projects…") : t.openProject, icon: 'folder', run: opts.openAnotherProject },
      ],
    },
    {
      label: t.view,
      commands: [
        ...(narrow ? [{ id: 'navigation', label: t.showNav, icon: 'sidebar', run: () => opts.setNavigation(true) }] satisfies Command[]
          : projectVisible ? [{ id: 'navigation', label: (navigation ? t.hide : t.show)(sidebarName.toLowerCase()), icon: 'sidebar', run: () => opts.setNavigation(v => !v) }] satisfies Command[] : []),
        { id: 'context', label: (context && !feedbackContext ? t.hide : t.show)(t.access), icon: 'context', run: opts.toggleContext },
        ...(project && snapshot && arrangeable ? [
          ...(sessions ? [
            { id: 'notebook', label: t.notebook, icon: 'code', meta: t.studio, run: () => opts.showNotebook() },
            { id: 'variables', label: t.variables, icon: 'list', meta: t.studio, run: opts.showVariables },
            { id: 'plots', label: t.plots, icon: 'chart', meta: t.studio, run: () => opts.sessionViewOnPage(sharedWorkspace(), 'plots') },
            { id: 'flow', label: t.flow, icon: 'workflow', meta: t.studio, run: () => opts.sessionViewOnPage(sharedWorkspace(), 'flow') },
            { id: 'sessions', label: t.sessions, icon: 'monitor', meta: t.studio, run: () => opts.sessionViewOnPage(sharedWorkspace(), 'sessions') },
            { id: 'servers', label: t.servers, icon: 'server', meta: t.studio, run: () => opts.sessionViewOnPage(sharedWorkspace(), 'servers') },
          ] satisfies Command[] : []),
          { id: 'console', label: t.terminal, icon: 'prompt', meta: t.studio, run: () => opts.showConsole() },
          { id: 'new-terminal', label: t.newTerminal, icon: 'prompt', meta: t.studio, run: () => opts.newTerminalOnPage(studioOpen && composition && !shownProcess ? composition.compositionId : sharedWorkspace()) },
          { id: 'files', label: t.files, icon: 'folder', meta: t.studio, run: opts.showFiles },
          ...installedExtensions.filter(e => e.enabled).map(ext => ({ id: 'ext-' + ext.id, label: ext.title, icon: 'plugins' as IconName, meta: t.pluginStudio, run: () => void opts.openPluginInStudio(ext.id) })),
          { id: 'new-workspace', label: t.newWorkspace, icon: 'plus', meta: t.studio, run: opts.newWorkspace },
          ...(opts.openLayoutGallery ? [
            { id: 'layout-gallery', label: uiText("Workspace layouts…"), icon: 'layout' as IconName, meta: t.studio, run: () => opts.openLayoutGallery!('library') },
            ...(studioOpen && composition && !shownProcess && composition.views.length > 0
              ? [{ id: 'save-layout', label: uiText("Save current layout…"), icon: 'bookmark' as IconName, meta: t.studio, run: () => opts.openLayoutGallery!('save') }]
              : []),
          ] satisfies Command[] : []),
          ...(studioOpen && composition && !shownProcess ? [{ id: 'close-workspace', label: t.closeWorkspace, icon: 'close', meta: compositionName(composition.compositionId, project.id, composition.title), run: () => opts.closeWorkspace(composition.compositionId) }] satisfies Command[] : []),
        ] satisfies Command[] : []),
        ...(project && snapshot && !link && snapshot.catalog.operations.some(o => o.method === 'capture.export' && o.authorized && o.state === 'available') ? [
          { id: 'export-shot', label: t.exportSnapshot, icon: 'download', meta: t.captureWindow, run: () => void opts.runCaptureExport('shot') },
          { id: 'export-stage', label: t.exportStage, icon: 'image', meta: t.captureCanvas, run: () => void opts.runCaptureExport('stage') },
        ] satisfies Command[] : []),
      ],
    },
    ...(projects.length > 0 ? [{ label: t.projects, commands: projects.map(p => ({ id: 'proj-' + p.id, label: name(p), icon: 'folder' as IconName, meta: p.id === project?.id && projectVisible ? t.current : t.switchProject, run: () => opts.switchProject(p) })) }] : []),
    ...(project && conversations.length > 0 ? [{ label: t.conversations, commands: conversations.slice(0, 8).map(c => ({ id: 'conv-' + c.conversationId, label: sessionTitle(c), icon: 'chat' as IconName, meta: c.agent, run: () => opts.showProcess(processComposition(c.conversationId)) })) }] : []),
    ...(project && files.length > 0 ? [{ label: t.projectFiles, commands: files.slice(0, 40).map(f => ({ id: 'file-' + f.path, label: f.path.split('/').at(-1) ?? f.path, icon: pathIcon(f.path), meta: f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : undefined, run: () => opts.showPath(f.path) })) }] : []),
    // After navigation, so the default choice is never a change to the layout.
    ...(screen === 'project' && composition && layoutCommands ? [layoutCommands] : []),
    {
      label: t.appearance,
      commands: [
        ...(opts.openThemeStudio ? [{
          id: 'theme-studio',
          label: t.customizeTheme,
          icon: 'palette' as IconName,
          run: opts.openThemeStudio,
        }] satisfies Command[] : []),
        ...themeModes.map(m => ({
          id: 'theme-mode-' + m,
          label: m === 'system' ? t.systemAppearance : t.appearanceMode(t[m]),
          icon: (m === 'dark' ? 'moon' : m === 'light' ? 'sun' : 'monitor') as IconName,
          meta: theme.mode === m ? t.active : undefined,
          run: () => theme.setMode(m),
        })),
        ...themePresets.map(p => ({
          id: 'theme-preset-' + p.id,
          label: t.themeName(t[p.id]),
          icon: 'palette' as IconName,
          meta: theme.preset === p.id ? t.active + ' · ' + t[`${p.id}Hint`] : t[`${p.id}Hint`],
          run: () => theme.setPreset(p.id),
        })),
      ],
    },
    {
      label: t.connection,
      commands: [
        { id: 'read', label: phase === 'offline' ? t.reconnect : t.refresh, icon: 'refresh', meta: t.onlyReads, run: opts.reread },
        ...(!link ? [{ id: 'processes', label: t.processes, icon: 'server' as IconName, meta: t.services, run: opts.openProcesses }] : []),
      ],
    },
    ...(link ? [{ label: t.thisTab, commands: [{ id: 'disconnect', label: t.localRights, icon: 'unlink', danger: true, run: opts.askDisconnect }] satisfies Command[] }] : []),
  ];
}

export function ShellCommandPalette(props: Parameters<typeof buildShellCommandGroups>[0] & { onRun: (next: Command) => void }) {
  const { onRun, ...rest } = props;
  return createElement(CommandPalette, { groups: buildShellCommandGroups(rest), onRun });
}
