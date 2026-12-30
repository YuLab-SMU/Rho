import { useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { uiText } from './i18n/messages.js';
import { getLanguage } from './i18n/index.js';
import type { ProjectSummary, WorkspaceSnapshot } from '../src/browser.js';
import { address, projectKey, type HashAddress, type Place } from './shell-address.js';
import { defaultWorkspace, draftAgentWorkspace, processComposition, processConversation, type FilePlacement, type ResourceTarget, type ServerFileTarget } from './canvas.js';
import { type AgentTab, storeAgentTab } from './agent-tab.js';
import type { Section, SourceRow } from './project.js';
import { studioViewId } from './process-context.js';
import { type Language, addNewNotebook, addProjectNotebook, notebookNames, type SessionView, type Tool } from './explore.js';
import { sourceRowOrder, type SourceItem } from './sources.js';
import { askCell } from '@rho-workspace/plugin-kernel/ui-light';
import { workAgent, workSessions, MCP_SESSION_WHERE } from '../src/external-work.js';
import type { useProjectPanels, useShellConnection, useStudioPlayback } from './shell-state.js';
import type { useShellWindows } from './shell-windows.js';

export type ShellScreen = 'home' | 'project' | 'plugins' | 'processes';

export interface PdfPageRequest {
  projectId: string;
  path: string;
  page: number;
  seq: number;
  at: number;
}
let pdfPageSeq = 0;
const pendingPdfPages = new Map<string, PdfPageRequest>();
const pdfPageListeners = new Set<(req: PdfPageRequest) => void>();
const isPdfPath = (p: string) => /\.pdf$/i.test(p);
const positivePage = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 ? v : undefined;

export function parsePdfPathAndPage(rawPath: string, explicitPage?: number): { path: string; page?: number } {
  const hash = rawPath.indexOf('#');
  const base = hash >= 0 && isPdfPath(rawPath.slice(0, hash)) ? rawPath.slice(0, hash) : rawPath;
  const given = positivePage(explicitPage);
  if (given !== undefined) return { path: base, page: given };
  if (hash >= 0 && isPdfPath(base)) {
    for (const part of rawPath.slice(hash + 1).trim().split('&')) {
      const eq = part.indexOf('=');
      if (eq < 0 || part.slice(0, eq).trim().toLowerCase() !== 'page') continue;
      const val = part.slice(eq + 1).trim();
      const parsed = /^\d+$/.test(val) ? positivePage(Number(val)) : undefined;
      return parsed !== undefined ? { path: base, page: parsed } : { path: base };
    }
  }
  return { path: base };
}

export function rememberPdfPage(projectId: string | undefined, rawPath: string, explicitPage?: number) {
  if (!projectId) return;
  const { path, page } = parsePdfPathAndPage(rawPath, explicitPage);
  if (!isPdfPath(path)) return;
  const key = projectId + '\0' + path;
  if (page === undefined) { pendingPdfPages.delete(key); return; }
  const req: PdfPageRequest = { projectId, path, page, seq: ++pdfPageSeq, at: Date.now() };
  pendingPdfPages.delete(key);
  pendingPdfPages.set(key, req);
  if (pendingPdfPages.size > 32) pendingPdfPages.delete(pendingPdfPages.keys().next().value!);
  for (const listener of pdfPageListeners) listener(req);
}

export function peekPdfPage(projectId: string | undefined, path: string): PdfPageRequest | null {
  if (!projectId) return null;
  const key = projectId + '\0' + path, hit = pendingPdfPages.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > 30_000) { pendingPdfPages.delete(key); return null; }
  return hit;
}

export function consumePdfPage(projectId: string, path: string): PdfPageRequest | null {
  const hit = peekPdfPage(projectId, path);
  if (hit) pendingPdfPages.delete(projectId + '\0' + path);
  return hit;
}

export function subscribePdfPage(listener: (req: PdfPageRequest) => void): () => void {
  pdfPageListeners.add(listener);
  return () => { pdfPageListeners.delete(listener); };
}

export interface ShellRoutesEnv {
  arrangeable: boolean;
  sessions: boolean;
  sources: Record<SourceRow, SourceItem[]> | null;
  agentNow: { conversationId: string; running: boolean } | null | undefined;
  externalSessions: Parameters<typeof workSessions>[1];
  remoteSelect: (placeId?: string, file?: string) => void;
  filesRefresh: () => void;
  openIn: (workspace: string, target: string | ResourceTarget | ServerFileTarget, into?: string) => Promise<unknown>;
  toolOnPage: (page: string, tool: Tool, into?: string) => void;
  notebookOnPage: (page: string, into?: string) => void;
  sessionViewOnPage: (page: string, kind: SessionView, into?: string) => void;
  openReview: (id?: string, anchor?: unknown) => void;
  shellSnapshot: WorkspaceSnapshot | null;
}

export function useShellRoutes(opts: {
  conn: ReturnType<typeof useShellConnection>;
  panels: ReturnType<typeof useProjectPanels>;
  playback: ReturnType<typeof useStudioPlayback>;
  windows: ReturnType<typeof useShellWindows>;
  narrow: boolean;
  screen: ShellScreen;
  setScreen: Dispatch<SetStateAction<ShellScreen>>;
  setProjects: Dispatch<SetStateAction<ProjectSummary[]>>;
  project: ProjectSummary | null;
  setProject: Dispatch<SetStateAction<ProjectSummary | null>>;
  current: RefObject<ProjectSummary | null>;
  snapshot: WorkspaceSnapshot | null;
  setSnapshot: Dispatch<SetStateAction<WorkspaceSnapshot | null>>;
  envRef: RefObject<ShellRoutesEnv>;
}) {
  const { conn, panels, playback, windows, narrow, screen, setScreen, setProjects, project, setProject, current, snapshot, setSnapshot, envRef } = opts;
  const { client, link, connection, setNotice, clearProjectNotice, setProjectLoadError, live, useLocalAccess } = conn;
  const { side, setSide, agentOpen, notesOpen, setAgentOpen, setContext, setNavigation, selectedConversation, setSelectedConversation, panelConversation, setAgentTab } = panels;
  const { compositionId, setCompositionId, setOpenView, setOpenFollowed, overview, setOverview, section, setSection, following, setFollowing, setConsoleTurn, followTarget, setReplay, setReplayTimeline, pendingReplayAt, composition, studioOpen, shownProcess } = playback;

  const [homeFocus, setHomeFocus] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [pickingProjectFolder, setPickingProjectFolder] = useState(false);
  const [mainFocus, setMainFocus] = useState(false);
  const [themeStudioOpen, setThemeStudioOpen] = useState(false);
  const createProjectReturn = useRef<HTMLElement | null>(null);
  // About from a view opens that plugin and offers the way back to the project.
  const [pluginId, setPluginId] = useState('');
  const [pluginReturn, setPluginReturn] = useState(false);
  const [graphResource, setGraphResource] = useState<{ id: string; version: string } | null>(null);
  const [graphPath, setGraphPath] = useState<{ path: string; seq: number } | null>(null);
  const [reviewId, setReviewId] = useState('');
  const [reviewAnchor, setReviewAnchor] = useState<any>(null);
  const [category, setCategory] = useState<SourceRow>('data');
  const [filesFilter, setLocalFilter] = useState<'all' | SourceRow>('all');
  const [addingSource, setAddingSource] = useState(false);
  // The file shown in place from Sources, by its kind and its key in that kind's list.
  const [shownFile, setShownFile] = useState<{ row: SourceRow; key: string } | null>(null);
  const places = useRef(new Map<string, Place>());
  // A file or session view can finish opening after a later navigation. Keep its placement in
  // Studio without pulling the person back from the destination they chose.
  const fileNavigation = useRef(0);

  const workspaceKey = (projectId: string) => 'rho.workspace.v1:' + connection?.principalId + ':' + projectId;
  const studioKey = (projectId: string) => 'rho.studio.v1:' + connection?.principalId + ':' + projectId;
  const setFilesFilter = (next: 'all' | SourceRow) => { envRef.current.remoteSelect(); setLocalFilter(next); };

  function chooseProject(next: ProjectSummary, restoreLayout = false, updateAddress = true) {
    fileNavigation.current++;
    if (next.id !== project?.id) {
      setSnapshot(null); setProjectLoadError(null); setFilesFilter('all'); setCompositionId(''); setPluginId(''); setFollowing(false);
      clearProjectNotice();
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
    windows.applyWindow(target);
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
    if (!current.current || current.current.id !== chosen.id) chooseProject(chosen, !explicit, !target.project);
    windows.setDeepLinkFocus({ view: target.view, note: target.note, lines: target.lines });
    if (target.workspace) {
      setCompositionId(target.workspace); setOpenView(target.view ?? ''); setOpenFollowed(false); setOverview(false); setScreen('project');
    } else if (target.page === 'studio') {
      const nextComp = target.conversation ? processComposition(target.conversation) : defaultWorkspace;
      setCompositionId(nextComp); setOpenView(target.view ?? ''); setOpenFollowed(false); setOverview(false); setScreen('project');
    } else if (target.page === 'plugins') {
      setScreen('plugins');
    } else if (target.page === 'review') {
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

  function remember() { if (project && (screen === 'project' || screen === 'plugins')) places.current.set(project.id, { screen, overview, section, category, shownFile, compositionId, pluginId }); }

  function switchProject(next: ProjectSummary) {
    if (next.id === project?.id && screen !== 'home' && screen !== 'processes') return;
    remember();
    const kept = places.current.get(next.id);
    chooseProject(next);
    if (!kept) return;
    setScreen(kept.screen); setOverview(kept.overview); setSection(kept.section); setCategory(kept.category); setShownFile(kept.shownFile); setPluginId(kept.pluginId);
    if (!kept.overview) setCompositionId(kept.compositionId);
  }

  function openProjectSettings(target: ProjectSummary) {
    if (target.id !== project?.id || screen === 'home' || screen === 'processes') { remember(); chooseProject(target); }
    showSection('settings');
  }

  function openProjectNewConversation(target: ProjectSummary) {
    if (target.id !== project?.id || screen === 'home' || screen === 'processes') switchProject(target);
    startNewAgentWorkspace();
  }

  async function revealProject(target: ProjectSummary) {
    if (link) return;
    try { await client.call('project.reveal', { projectId: target.id }); }
    catch (e) {
      const err = (e as { error?: { kind?: string; message?: string } }).error;
      if (err?.kind === 'unauthorized') useLocalAccess(getLanguage().t.accessEnded);
      else setNotice(err?.message ?? uiText("Could not reveal this folder in the file manager."), 'global');
    }
  }

  const currentPanel = (): HashAddress['panel'] => (side === 'agent' || side === 'notes' ? side : 'none');

  function place(id: string, view?: string | FilePlacement, followed = false) {
    fileNavigation.current++;
    if (project && id !== draftAgentWorkspace) {
      sessionStorage.removeItem('rho.review.open:' + connection?.principalId + ':' + project.id);
      sessionStorage.setItem('rho.layout.v1:' + connection?.principalId + ':' + project.id, id);
      sessionStorage.setItem(studioKey(project.id), id);
      const convId = processConversation(id);
      if (!convId) sessionStorage.setItem(workspaceKey(project.id), id);
      const viewId = typeof view === 'string' ? view : view?.viewId;
      address(project.id, convId ?? (agentOpen ? panelConversation : null), {
        page: 'studio',
        ...(convId ? {} : { workspace: id }),
        ...(viewId ? { view: viewId } : {}),
        panel: currentPanel(),
      });
    }
    setCompositionId(id); setOpenView(view ?? ''); setOpenFollowed(followed); setOverview(false); setScreen('project');
  }

  function layout(id: string, view?: string | FilePlacement) { if (id !== followTarget.current) setFollowing(false); place(id, view); }

  function sharedWorkspace() {
    const here = composition?.compositionId ?? compositionId;
    if (screen === 'project' && !overview && here && here !== draftAgentWorkspace && !processConversation(here)) return here;
    const list = (snapshot?.compositions ?? []).filter(c => !processConversation(c.compositionId)), kept = project ? sessionStorage.getItem(workspaceKey(project.id)) : null;
    return list.find(c => c.compositionId === kept)?.compositionId ?? list[0]?.compositionId ?? defaultWorkspace;
  }

  function shownConversations() {
    return workSessions(snapshot?.conversations ?? [], envRef.current.externalSessions).map(s => ({ conversationId: s.id,
      principal: s.external?.where === MCP_SESSION_WHERE ? s.external.sessionId : undefined,
      title: s.title, agent: s.agent, originAgent: s.origin?.producer ? workAgent(s.origin.producer) : null, lastAt: s.lastAt, state: s.state }));
  }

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

  function showOverview(syncAddress = true) {
    fileNavigation.current++;
    if (project) sessionStorage.removeItem('rho.review.open:' + connection?.principalId + ':' + project.id);
    setFollowing(false); setSection('overview');
    if (project) sessionStorage.removeItem('rho.layout.v1:' + connection?.principalId + ':' + project.id);
    setOverview(true); setScreen('project');
    if (syncAddress && project) address(project.id, agentOpen ? panelConversation : null, { page: 'overview', panel: currentPanel() });
  }
  function showAgentPage(tab: AgentTab) { setAgentTab(tab); storeAgentTab(tab); showSection('agent'); }
  function showSection(next: Section) {
    if (next === 'review') { envRef.current.openReview(undefined, undefined); return; }
    showOverview(false); setScreen('project'); setSection(next);
    if (project) {
      const hashPage = next === 'overview' || next === 'graph' || next === 'skills' || next === 'agent' || next === 'settings' || next === 'console' || next === 'notebook' || next === 'rho-skills' || next === 'files' || next === 'mcp' ? next : 'overview';
      address(project.id, agentOpen ? panelConversation : null, { page: hashPage, panel: currentPanel() });
    }
  }
  function showGraph() { setGraphResource(null); setGraphPath(null); const was = following; showSection('graph'); if (was) setFollowing(true); }
  function showFileHistory(path: string) { setGraphResource(null); setGraphPath(prev => ({ path, seq: (prev?.seq ?? 0) + 1 })); showSection('graph'); }
  function showConsole(turn?: string) { setConsoleTurn(turn ?? null); if (envRef.current.arrangeable) envRef.current.toolOnPage(sharedWorkspace(), 'console'); else showSection('console'); }

  function showNotebook(notebook?: string | null, language?: Language, cellId?: string) {
    if (!envRef.current.arrangeable || !envRef.current.sessions || !snapshot) {
      if (cellId) askCell(cellId);
      showSection('notebook'); return;
    }
    const page = sharedWorkspace();
    if (notebook === undefined) { envRef.current.notebookOnPage(page); return; }
    const put = notebook === null ? addProjectNotebook(client, snapshot.project.id, page)
      : addNewNotebook(client, snapshot.project.id, page, undefined, { notebook, title: notebookNames(snapshot.compositions)[notebook] });
    put.then(id => {
      if (envRef.current.shellSnapshot?.project.id !== snapshot.project.id) return;
      if (cellId) askCell(cellId, { projectId: snapshot.project.id, viewId: id });
      const destination = { compositionId: page, viewId: id, existing: true, sessionNotebook: notebook, sessionLanguage: language };
      layout(page, destination);
      if (cellId) address(snapshot.project.id, shownProcess, { workspace: page, view: id, panel: side === 'agent' || side === 'notes' ? side : 'none' });
    }, error => setNotice((uiText("The Notebook could not be opened.") + " ") + (error instanceof Error ? error.message : '')));
  }

  function showRemoteFiles(placeId: string, file?: string) { setLocalFilter('all'); envRef.current.remoteSelect(placeId, file); envRef.current.toolOnPage(sharedWorkspace(), 'files'); }
  function showFiles() { setFilesFilter('all'); if (envRef.current.arrangeable) envRef.current.toolOnPage(sharedWorkspace(), 'files'); else showSection('files'); }
  function showVariables() { if (envRef.current.arrangeable && envRef.current.sessions) envRef.current.sessionViewOnPage(sharedWorkspace(), 'variables'); else showSection('notebook'); }
  function showSources(next: SourceRow) { if (envRef.current.arrangeable) { setFilesFilter(next); envRef.current.toolOnPage(sharedWorkspace(), 'files'); } else { setCategory(next); showSection('sources'); } }
  function showFile(row: SourceRow, item: SourceItem) { if (envRef.current.arrangeable) void envRef.current.openIn(sharedWorkspace(), item.resource ?? item.path); else { setShownFile({ row, key: item.key }); setCategory(row); showSection('file'); } }
  function go(next: Section) { if (next === 'graph') showGraph(); else if (next === 'agent') showAgentPage('conversations'); else if (next === 'files') showFiles(); else if (next === 'notebook') showNotebook(); else if (next === 'console') showConsole(); else showSection(next); }
  function openPdfPath(workspaceId: string, path: string, explicitPage?: number) {
    const projectId = snapshot?.project.id ?? project?.id;
    let targetPage = positivePage(explicitPage);
    if (targetPage !== undefined) rememberPdfPage(projectId, path, targetPage);
    else {
      const pending = peekPdfPage(projectId, path);
      if (pending && Date.now() - pending.at < 2000) targetPage = pending.page;
    }
    void import('./entries/selection.js').then(m => m.routePdfOpen({
      client, snapshot, projectId, workspaceId, path, targetPage,
      arrangeable: envRef.current.arrangeable, sources: envRef.current.sources,
      principalId: connection?.principalId, isLink: !!link,
      openIn: envRef.current.openIn, showFile, layout, setNotice,
      clearPendingPage: () => { if (projectId) pendingPdfPages.delete(projectId + '\0' + path); },
    }));
  }

  function showPath(rawPath: string, options?: { page?: number }) {
    const { path, page } = parsePdfPathAndPage(rawPath, options?.page);
    if (isPdfPath(path)) { void openPdfPath(sharedWorkspace(), path, page); return; }
    if (envRef.current.arrangeable) { void envRef.current.openIn(sharedWorkspace(), path); return; }
    for (const row of sourceRowOrder) {
      const item = envRef.current.sources?.[row]?.find(entry => entry.path === path);
      if (item) { showFile(row, item); return; }
    }
    void envRef.current.openIn(sharedWorkspace(), path);
  }

  function leaveProject() { sessionStorage.removeItem(projectKey); setProject(null); setSnapshot(null); setFollowing(false); setSide(null); setScreen('home'); setHomeFocus(true); address(); }
  function openLinked(rawPath: string, options?: { page?: number }) {
    const here = studioOpen ? composition?.compositionId ?? compositionId : '';
    const { path, page } = parsePdfPathAndPage(rawPath, options?.page);
    if (isPdfPath(path)) {
      const workspaceId = here && here !== draftAgentWorkspace && !processConversation(here) ? here : sharedWorkspace();
      void openPdfPath(workspaceId, path, page);
      return;
    }
    if (here && here !== draftAgentWorkspace && !processConversation(here)) void envRef.current.openIn(here, path); else showPath(path);
  }
  function talk(conversationId = 'new') { setSelectedConversation(conversationId); setAgentOpen(true); setContext(false); }
  function startNewAgentWorkspace() { layout(draftAgentWorkspace); talk('new'); }

  function studio() {
    const conversations = shownConversations(), kept = project ? sessionStorage.getItem(studioKey(project.id)) : null;
    const agentNow = envRef.current.agentNow;
    if (agentNow?.running && conversations.some(c => c.conversationId === agentNow.conversationId)) { follow(agentNow.conversationId, true); return; }
    const keptConversation = kept && processConversation(kept);
    const keptHere = kept && (keptConversation ? conversations.some(c => c.conversationId === keptConversation) : snapshot?.compositions.some(c => c.compositionId === kept));
    const activeWs = snapshot?.compositions.find(c => !processConversation(c.compositionId) && c.views.length > 0);
    showProcess(keptHere ? kept! : activeWs ? activeWs.compositionId : conversations[0] ? processComposition(conversations[0].conversationId) : sharedWorkspace());
  }

  function showProcess(id: string) {
    const conversationId = processConversation(id);
    layout(id);
    if (project) {
      const panel: HashAddress['panel'] = conversationId && !narrow && !notesOpen ? 'agent' : side === 'agent' || side === 'notes' ? side : 'none';
      address(project.id, conversationId ?? (agentOpen ? panelConversation : null), { workspace: conversationId ? undefined : id, panel });
    }
    if (conversationId && !narrow) { setSelectedConversation(conversationId); if (!notesOpen) setAgentOpen(true); setContext(false); }
  }

  function follow(conversationId = envRef.current.agentNow?.conversationId, toStudio = studioOpen) {
    if (toStudio && conversationId) {
      const id = processComposition(conversationId);
      followTarget.current = id; place(id, undefined, true); setFollowing(true);
      return;
    }
    followTarget.current = sharedWorkspace();
    if (!(screen === 'project' && overview && (section === 'graph' || section === 'console' || section === 'notebook'))) showOverview();
    setFollowing(true);
  }

  function plugins() { setFollowing(false); setPluginId(''); setPluginReturn(false); setScreen('plugins'); if (project) address(project.id, null, { page: 'plugins' }); }
  function openProcesses() { remember(); setFollowing(false); setScreen('processes'); setMainFocus(true); address(null, null, { page: 'processes' }); }
  function about(id: string) { setPluginId(id); setPluginReturn(true); setScreen('plugins'); }
  function goHome() { remember(); setFollowing(false); setScreen('home'); setHomeFocus(true); address(); }
  function choosePlugin(id: string) { setPluginId(id); if (!id) setPluginReturn(false); }

  async function addSource() {
    if (!project) return;
    setAddingSource(true);
    try {
      const result = await client.call('project.source.add', { projectId: project.id }, new AbortController().signal);
      if (result.project) {
        setProject(result.project);
        setProjects(list => list.map(p => p.id === result.project!.id ? result.project! : p));
        envRef.current.filesRefresh();
      }
    } catch (e) { setNotice(e instanceof Error ? e.message : getLanguage().t.folderAddError); }
    finally { setAddingSource(false); }
  }

  return {
    homeFocus, setHomeFocus, createProjectOpen, setCreateProjectOpen, pickingProjectFolder,
    mainFocus, setMainFocus, themeStudioOpen, setThemeStudioOpen, createProjectReturn,
    pluginId, setPluginId, pluginReturn, setPluginReturn, graphResource, setGraphResource,
    graphPath, setGraphPath, reviewId, setReviewId, reviewAnchor, setReviewAnchor,
    category, filesFilter, setFilesFilter, addingSource, shownFile, places, fileNavigation,
    chooseProject, applyAddress, opened, openCreateProject, openProjectFolder, openProjectSettings,
    openProjectNewConversation, revealProject, place, layout, sharedWorkspace, shownConversations,
    openWorkspace, showOverview, showAgentPage, showSection, showGraph, showFileHistory,
    showConsole, showNotebook, showRemoteFiles, showFiles, showVariables, showSources, showFile,
    go, showPath, leaveProject, openLinked, talk, startNewAgentWorkspace, studio, showProcess,
    follow, plugins, openProcesses, about, goHome, remember, switchProject, choosePlugin, addSource,
  };
}
