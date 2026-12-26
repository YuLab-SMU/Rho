import { useEffect, useRef, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from 'react';
import type { BrowserClient, BrowserConnection, ProjectSummary, WorkspaceSnapshot } from '../src/browser.js';
import { refreshKey } from '../src/observation.js';
import { agentDisplayName } from './brand-marks.js';
import { projectName as name } from './home.js';
import { isImeComposing } from './platform.js';
import { humanError, parseAddress, type HashAddress, type Phase } from './shell-address.js';
import type { ShellNoticeSetter } from './shell-collab.js';

export function useProjectObservation({
  client,
  link,
  project,
  projectsRef,
  snapshot,
  screen,
  reconnect,
  filesReadAt,
  files,
  applyAddress,
  setProjects,
  setProject,
  setSnapshot,
  setPhase,
  setProjectLoadError,
  setInstalledExtensions,
  setNotice,
  live,
  lost,
  leaveProject,
}: {
  client: BrowserClient;
  link: BrowserConnection | null;
  project: ProjectSummary | null;
  projectsRef: MutableRefObject<ProjectSummary[]>;
  snapshot: WorkspaceSnapshot | null;
  screen: 'home' | 'project' | 'plugins' | 'processes';
  reconnect: number;
  filesReadAt: number | null;
  files: Array<{ path: string; modifiedAt?: string }>;
  applyAddress: (target: HashAddress, list: ProjectSummary[], initial: boolean) => void;
  setProjects: Dispatch<SetStateAction<ProjectSummary[]>>;
  setProject: Dispatch<SetStateAction<ProjectSummary | null>>;
  setSnapshot: Dispatch<SetStateAction<WorkspaceSnapshot | null>>;
  setPhase: Dispatch<SetStateAction<Phase>>;
  setProjectLoadError: Dispatch<SetStateAction<string>>;
  setInstalledExtensions: Dispatch<SetStateAction<Array<{ id: string; title: string; enabled: boolean }>>>;
  setNotice: ShellNoticeSetter;
  live: () => void;
  lost: (e: unknown) => void;
  leaveProject: () => void;
}) {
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
    const abort = new AbortController();
    setPhase('connecting');
    let observed = false;
    (async () => {
      try {
        for await (const value of client.observe(project.id).observe(abort.signal)) {
          if (abort.signal.aborted) return;
          observed = true;
          setProjectLoadError('');
          // Each Agent with access carries the name the page shows for it, so every view names it alike.
          const agents = value.agents?.map(a => ({ ...a, name: agentDisplayName(a.label ?? 'Agent') }));
          setSnapshot({ ...value, agents, kernelCursor: refreshKey(value, 'kernel.changed') });
          if (value.workspaceCursor === undefined) {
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
            const gone = project;
            setProjects(list => list.filter(p => p.id !== gone.id));
            leaveProject();
            setNotice(name(gone) + ' is no longer listed in Rho. Its folder is as it was; open it again to list it.', 'global');
            live();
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

  // When the file of an open document changes on disk (an Agent's own editor, another
  // program), opening it again lets its owner take the change into the buffer, merging it with
  // unsaved text where the two changed different lines. Only files seen before are followed.
  const documentFiles = useRef<{ projectId: string; modified: Map<string, string | undefined> } | null>(null);
  useEffect(() => {
    if (!snapshot || !filesReadAt) return;
    const projectId = snapshot.project.id;
    const modified = new Map(files.map(f => [f.path, f.modifiedAt] as const));
    const before = documentFiles.current?.projectId === projectId ? documentFiles.current.modified : null;
    documentFiles.current = { projectId, modified };
    if (!before) return;
    for (const d of snapshot.documents) {
      if (before.has(d.path) && modified.has(d.path) && before.get(d.path) !== modified.get(d.path)) {
        client.call('document.open', { projectId, path: d.path }).catch(() => undefined);
      }
    }
  }, [filesReadAt]);
}

export function useShellChromeEffects({
  connection,
  confirming,
  commands,
  context,
  side,
  agentOpen,
  notesOpen,
  reviewOpen,
  narrow,
  navigation,
  layoutOpen,
  dialog,
  confirmDialog,
  contextTrigger,
  agentReturn,
  notesTrigger,
  reviewTrigger,
  navigationTrigger,
  setCommands,
  setPhase,
  setOfflineAt,
  setError,
  setNarrow,
  setNavigation,
  setContext,
  setAgentOpen,
  showNotes,
  showReview,
}: {
  connection: BrowserConnection;
  confirming: boolean;
  commands: boolean;
  context: boolean;
  side: 'agent' | 'notes' | 'review' | null;
  agentOpen: boolean;
  notesOpen: boolean;
  reviewOpen: boolean;
  narrow: boolean;
  navigation: boolean;
  layoutOpen: boolean;
  dialog: RefObject<HTMLDialogElement | null>;
  confirmDialog: RefObject<HTMLDialogElement | null>;
  contextTrigger: RefObject<HTMLButtonElement | null>;
  agentReturn: () => void;
  notesTrigger: RefObject<HTMLButtonElement | null>;
  reviewTrigger: RefObject<HTMLButtonElement | null>;
  navigationTrigger: RefObject<HTMLButtonElement | null>;
  setCommands: Dispatch<SetStateAction<boolean>>;
  setPhase: Dispatch<SetStateAction<Phase>>;
  setOfflineAt: Dispatch<SetStateAction<Date | null>>;
  setError: Dispatch<SetStateAction<string>>;
  setNarrow: Dispatch<SetStateAction<boolean>>;
  setNavigation: Dispatch<SetStateAction<boolean>>;
  setContext: Dispatch<SetStateAction<boolean>>;
  setAgentOpen: (next: boolean | ((open: boolean) => boolean)) => void;
  showNotes: (open: boolean) => void;
  showReview: (open: boolean) => void;
}) {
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
    window.addEventListener('keydown', key);
    window.addEventListener('rho-open-commands', openFromFrame);
    window.addEventListener('offline', offline);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('rho-open-commands', openFromFrame);
      window.removeEventListener('offline', offline);
    };
  }, [connection, confirming]);

  useEffect(() => {
    const media = matchMedia('(max-width: 767px)');
    let prev: boolean | null = null;
    function change() {
      const isNarrow = media.matches || window.innerWidth <= 767;
      if (isNarrow === prev) return;
      prev = isNarrow;
      setNarrow(isNarrow);
      setNavigation(!isNarrow);
    }
    change();
    media.addEventListener('change', change);
    window.addEventListener('resize', change);
    return () => {
      media.removeEventListener('change', change);
      window.removeEventListener('resize', change);
    };
  }, []);

  // Between 768 and 1023 a layout needs the width: the project navigation folds away while one
  // is open and comes back with the Overview. On medium widths (<= 1120px), opening the right
  // Agent or Notes panel also folds the left sidebar so main content stays unobstructed.
  useEffect(() => { if (!narrow && matchMedia('(max-width: 1023px)').matches) setNavigation(!layoutOpen); }, [layoutOpen, narrow]);

  // Preserve the reading pane when a docked conversation outgrows the window.
  // Opening navigation manually still works, and closes the dock at this width.
  useEffect(() => {
    if (narrow || !(agentOpen || notesOpen || reviewOpen)) return;
    const width = matchMedia('(max-width: 1120px)');
    const fit = () => { if (width.matches) setNavigation(false); };
    fit();
    width.addEventListener('change', fit);
    return () => width.removeEventListener('change', fit);
  }, [agentOpen, notesOpen, reviewOpen, narrow]);

  useEffect(() => {
    function close(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key !== 'Escape' || isImeComposing(event) || commands || confirming) return;
      if (context) { setContext(false); contextTrigger.current?.focus(); }
      else if (agentOpen) { setAgentOpen(false); agentReturn(); }
      else if (notesOpen) { showNotes(false); notesTrigger.current?.focus(); }
      else if (reviewOpen) { showReview(false); reviewTrigger.current?.focus(); }
      else if (narrow && navigation) { setNavigation(false); navigationTrigger.current?.focus(); }
    }
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [context, side, narrow, navigation, commands, confirming]);

  useEffect(() => {
    if (commands && narrow) { setNavigation(false); setContext(false); }
    if (commands) dialog.current?.showModal(); else if (dialog.current?.open) dialog.current.close();
  }, [commands]);

  useEffect(() => {
    if (confirming) confirmDialog.current?.showModal();
    else if (confirmDialog.current?.open) confirmDialog.current.close();
  }, [confirming]);
}
