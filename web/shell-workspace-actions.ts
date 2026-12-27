import { uiText } from './i18n/messages.js';
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { BrowserApiError, type BrowserClient, type ProjectSummary, type WorkspaceSnapshot } from '../src/browser.js';
import type { InstalledExtension } from '../src/extensions.js';
import type { FigureTableDataset } from '@rho-workspace/plugin-figures/ui';
import { askPlot, showNotebook as selectNotebook, type Prepared, type useLiveValues } from '@rho-workspace/plugin-kernel/ui-light';
import { compositionName, openExtensionInWorkspace, openInWorkspace, processConversation, type FilePlacement, type ResourceTarget, type ServerFileTarget } from './canvas.js';
import { addFigureTable, addNewNotebook, addNewTerminal, addNotebook, addObject, addProjectNotebook, addSessionView, addTool, createWorkspace, loadTable, scriptLanguage, scriptPrepared, sessionTitles, toolOn, type Language, type SessionView, type Tool } from './explore.js';
import { setPendingExtensionSource } from './extensions.js';
import type { SourceRow } from './project.js';
import { sourceNames } from './project-files.js';
import { address } from './shell-address.js';
import type { ShellNoticeSetter } from './shell-collab.js';
import type { shellServices } from './shell-services.js';
import { tablePath } from './sources.js';
import { comparisonSource, requestTableCompare, staleTable } from './table-compare-link.js';
import type { TextRequest } from './table-text.js';

export type ClosedWorkspaceState = {
  projectId: string;
  workspaces: Array<{ id: string; version: number }>;
  conversations: Array<{ id: string; title: string }>;
};

export function useWorkspaceActions({
  client,
  project,
  snapshot,
  currentProjectRef,
  fileNavigationRef,
  shellNowRef,
  arrangeable,
  sessions,
  installedExtensions,
  values,
  studioOpen,
  shownId,
  shownProcess,
  side,
  composition,
  compositionId,
  sharedWorkspace,
  layout,
  openLinked,
  showOverview,
  setNotice,
  setPrepared,
  setTableText,
  showNotes,
}: {
  client: BrowserClient;
  project: ProjectSummary | null;
  snapshot: WorkspaceSnapshot | null;
  currentProjectRef: MutableRefObject<ProjectSummary | null>;
  fileNavigationRef: MutableRefObject<number>;
  shellNowRef: MutableRefObject<{ snapshot: WorkspaceSnapshot | null; files: Array<{ path: string }>; notes: string }>;
  arrangeable: boolean;
  sessions: boolean;
  installedExtensions: Array<{ id: string; title: string; enabled: boolean }>;
  values: ReturnType<typeof useLiveValues>;
  studioOpen: boolean;
  shownId: string;
  shownProcess: string | null;
  side: 'agent' | 'notes' | 'review' | null;
  composition: WorkspaceSnapshot['compositions'][number] | undefined;
  compositionId: string;
  sharedWorkspace: () => string;
  layout: (id: string, view?: string | FilePlacement) => void;
  openLinked: (path: string) => void;
  showOverview: () => void;
  setNotice: ShellNoticeSetter;
  setPrepared: (next: Prepared | null) => void;
  setTableText: (next: (TextRequest & { projectId: string }) | null) => void;
  showNotes: (open: boolean) => void;
}) {
  const [closedWorkspace, setClosedWorkspace] = useState<ClosedWorkspaceState | null>(null);
  const closingWorkspaces = useRef<Set<string>>(new Set());
  const seenLayouts = useRef<{ projectId: string; ids: Set<string> } | null>(null);
  const deletedLayoutNotice = useRef<{ projectId: string; id: string } | null>(null);
  useEffect(() => {
    if (!closedWorkspace) return;
    const timer = setTimeout(() => setClosedWorkspace(null), 15000);
    return () => clearTimeout(timer);
  }, [closedWorkspace]);

  // A layout removed by the Agent leaves this tab too; another tab has its own
  // location and independently observes the same composition change.
  useEffect(() => {
    if (!snapshot) return;
    const ids = new Set(snapshot.compositions.map(c => c.compositionId)), previous = seenLayouts.current;
    seenLayouts.current = { projectId: snapshot.project.id, ids };
    const removed = deletedLayoutNotice.current;
    if (removed?.projectId === snapshot.project.id && ids.has(removed.id)) {
      setNotice(text => text === compositionName(removed.id, snapshot.project.id) + (" " + uiText("was deleted.")) ? '' : text);
      deletedLayoutNotice.current = null;
    }
    if (studioOpen && !processConversation(compositionId) && previous?.projectId === snapshot.project.id && previous.ids.has(compositionId) && !ids.has(compositionId)) {
      const next = snapshot.compositions.find(c => !processConversation(c.compositionId) && !closingWorkspaces.current.has(c.compositionId))
        ?? snapshot.compositions.find(c => !processConversation(c.compositionId));
      if (next) layout(next.compositionId); else showOverview();
      // The person's own closing offers Undo instead.
      if (!closingWorkspaces.current.has(compositionId)) {
        deletedLayoutNotice.current = { projectId: snapshot.project.id, id: compositionId };
        setNotice(compositionName(compositionId, snapshot.project.id) + (" " + uiText("was deleted.")));
      }
    }
    if (previous?.projectId === snapshot.project.id) {
      for (const id of [...closingWorkspaces.current]) {
        if (!ids.has(id)) closingWorkspaces.current.delete(id);
      }
    } else if (previous && previous.projectId !== snapshot.project.id) {
      closingWorkspaces.current.clear();
    }
  }, [snapshot, compositionId, studioOpen]);

  // Opens a file in a workspace and shows it there, or says why it could not.
  async function openIn(workspace: string, target: string | ResourceTarget | ServerFileTarget, into?: string) {
    if (!snapshot) return;
    const path = typeof target === 'string' ? target : target.path;
    const request = ++fileNavigationRef.current;
    return openInWorkspace(client, snapshot, workspace, target, into).then(placed => {
      if (!placed) {
        const semFig = /\.rds$/i.test(path) ? installedExtensions.find(e => e.id === 'yulab.semantic-figures' && e.enabled) : undefined;
        const workbook = /\.(xlsx|xls|ods)$/i.test(path);
        if (semFig && arrangeable) {
          setNotice(path + (" " + uiText("· Open saved R figure/tree objects in Semantic figures.")), snapshot.project.id, {
            label: uiText("Open Semantic figures"),
            run: () => { setNotice(''); void openPluginInStudio(semFig.id, undefined, path); },
          });
        } else if (workbook && arrangeable && sessions) {
          const file = path.split('/').at(-1) ?? path;
          setNotice(path + (" " + uiText("· Spreadsheet workbook — load it in the Notebook to inspect its sheets and rows.")), snapshot.project.id, {
            label: uiText("Load in Python"),
            run: () => {
              setNotice('');
              setPrepared({
                key: crypto.randomUUID(),
                language: 'python',
                code: `import pandas as pd\ndf = pd.read_excel(${JSON.stringify(path)})\ndf.head()`,
                note: uiText("Prepared to read {0} with pandas. Check the sheet name if needed, then press Run.", file),
              });
              notebookOnPage(workspace, into);
            },
          });
        } else {
          setNotice(path + (" " + uiText("· Rho has no built-in viewer for this file type yet.")), snapshot.project.id);
        }
      } else if (request === fileNavigationRef.current && currentProjectRef.current?.id === snapshot.project.id) {
        setNotice('');
        layout(placed.compositionId, placed);
        return placed;
      }
    }, error => {
      if (request !== fileNavigationRef.current || currentProjectRef.current?.id !== snapshot.project.id) return;
      if (typeof target !== 'string' && 'server' in target) throw error;
      if (typeof target === 'string' && tablePath(path) && error instanceof BrowserApiError && ['invalid', 'limit'].includes(error.error.kind)) {
        setTableText({ projectId: snapshot.project.id, path, problem: error.message });
      } else {
        setNotice(path + ' · ' + (error instanceof Error ? error.message : uiText("Rho couldn't open this file.")), snapshot.project.id);
      }
    });
  }

  async function openPluginInStudio(pluginId: string, entryId?: string, initialSource?: string) {
    if (!snapshot || !client || !arrangeable) return;
    try {
      if (initialSource) setPendingExtensionSource(pluginId, initialSource);
      const plugin = await client.call('extension.describe', { projectId: snapshot.project.id, pluginId }) as unknown as InstalledExtension;
      const targetEntry = entryId || plugin.manifest.views[0]?.id;
      if (!targetEntry) { setNotice(uiText("{0} has no Studio view; use its operations from your Agent.", plugin.title)); return; }
      const opened = await openExtensionInWorkspace(client, snapshot, sharedWorkspace(), plugin, targetEntry);
      layout(opened.compositionId, opened.viewId);
    } catch (error) {
      setNotice(uiText("Rho couldn't open that plugin in Studio. ") + (error instanceof Error ? error.message : String(error)));
    }
  }

  // One of the project's own tools on a page of the person's: put there, or brought forward.
  function toolOnPage(page: string, tool: Tool, into?: string) {
    if (!snapshot) return;
    const title = tool === 'console' ? 'Terminal' : tool === 'files' ? 'Files' : tool === 'agents' ? 'Agent Activity' : sourceNames[tool.slice(5) as SourceRow];
    const files = tool === 'files' && toolOn(tool, snapshot.compositions.find(c => c.compositionId === page)?.views);
    addTool(client, snapshot.project.id, page, tool, title, into).then(id => {
      layout(page, tool === 'files' ? { compositionId: page, viewId: id, existing: files === id } : id);
    }, error => setNotice(uiText("Rho couldn't add {0}. ", uiText(title)) + (error instanceof Error ? error.message : '')));
  }

  // A Studio page of the person's own, empty until they add a view to it.
  function newWorkspace() {
    if (!snapshot) return;
    createWorkspace(client, snapshot.project.id, snapshot.compositions.map(c => c.compositionId))
      .then(id => layout(id), error => setNotice(uiText("Rho couldn't create a new workspace. ") + (error instanceof Error ? error.message : '')));
  }

  // Closing a workspace of the person's: its views go with it, as closing each would, so its
  // terminals hang up; its files, documents, sessions and conversations stay. Undo brings it back.
  function closeWorkspace(id: string) {
    void closeWorkspacesBatch({ workspaceIds: [id], conversations: [] });
  }

  async function closeWorkspacesBatch({
    workspaceIds,
    conversations = [],
  }: {
    workspaceIds: readonly string[];
    conversations?: ReadonlyArray<{ id: string; title: string }>;
  }) {
    if (!snapshot) return;
    const projectId = snapshot.project.id;
    const targets = workspaceIds
      .filter(id => !processConversation(id))
      .map(id => snapshot.compositions.find(c => c.compositionId === id))
      .filter((page): page is NonNullable<typeof page> => !!page);
    if (!targets.length && !conversations.length) return;

    const closedList: Array<{ id: string; version: number }> = [];
    const trashedList: Array<{ id: string; title: string }> = [];
    const problems: string[] = [];

    for (const page of targets) closingWorkspaces.current.add(page.compositionId);

    for (const page of targets) {
      for (const view of page.views) {
        const terminal = (view.props as { terminal?: unknown } | undefined)?.terminal;
        if (view.component === 'rho.console' && typeof terminal === 'string') {
          void client.call('console.terminal.close' as never, { projectId, terminalId: terminal } as never).catch(() => {});
        }
      }
      try {
        const result = await client.call('composition.delete', {
          projectId,
          compositionId: page.compositionId,
          expectedVersion: page.version,
          changeId: 'close-' + page.compositionId + '-' + crypto.randomUUID().slice(0, 8),
        });
        closedList.push({ id: page.compositionId, version: (result as { version: number }).version });
      } catch (error) {
        closingWorkspaces.current.delete(page.compositionId);
        problems.push(compositionName(page.compositionId, projectId) + ': ' + (error instanceof Error ? error.message : uiText("Rho couldn't close this workspace.")));
      }
    }

    for (const conv of conversations) {
      try {
        await client.call('conversation.trash', { projectId, conversationId: conv.id });
        trashedList.push(conv);
      } catch (error) {
        problems.push(conv.title + ': ' + (error instanceof Error ? error.message : uiText("Rho couldn't move this conversation to trash.")));
      }
    }

    if (studioOpen && shownProcess && trashedList.some(c => c.id === shownProcess)) {
      const closedIds = new Set(closedList.map(w => w.id));
      const fallback = snapshot.compositions.find(c => !processConversation(c.compositionId) && !closedIds.has(c.compositionId));
      if (fallback) layout(fallback.compositionId); else showOverview();
    }

    if (closedList.length || trashedList.length) {
      setClosedWorkspace({ projectId, workspaces: closedList, conversations: trashedList });
    }
    if (problems.length) {
      const summary = problems.length === 1 ? problems[0]! : uiText("Rho couldn't remove {0} items ({1})", problems.length, problems[0]);
      setNotice(summary, projectId);
    } else if (closedList.length || trashedList.length) {
      setNotice('');
    }
  }

  async function reopenWorkspace() {
    const closed = closedWorkspace;
    setClosedWorkspace(null);
    if (!closed) return;
    const problems: string[] = [];
    let firstRestoredWorkspace: string | null = null;
    for (const item of closed.workspaces) {
      try {
        await client.call('composition.undo', {
          projectId: closed.projectId,
          compositionId: item.id,
          expectedVersion: item.version,
          changeId: 'reopen-' + item.id + '-' + crypto.randomUUID().slice(0, 8),
        });
        if (!firstRestoredWorkspace) firstRestoredWorkspace = item.id;
      } catch (error) {
        problems.push(compositionName(item.id, closed.projectId) + ': ' + (error instanceof Error ? error.message : uiText("Rho couldn't restore this workspace.")));
      }
    }
    for (const conv of closed.conversations) {
      try {
        await client.call('conversation.restore', { projectId: closed.projectId, conversationId: conv.id });
      } catch (error) {
        problems.push(conv.title + ': ' + (error instanceof Error ? error.message : uiText("Rho couldn't restore this conversation.")));
      }
    }
    if (firstRestoredWorkspace && closed.workspaces.length === 1 && currentProjectRef.current?.id === closed.projectId) {
      layout(firstRestoredWorkspace);
    }
    if (problems.length) {
      setNotice(problems.length === 1 ? problems[0]! : uiText("Rho couldn't restore {0} items ({1})", problems.length, problems[0]), closed.projectId);
    }
  }

  // The Notebook on a page of the person's own: reuse the active Project notebook when the
  // project already has live or saved Project-notebook sessions/variables and no notebook is open
  // on this page yet; otherwise create or focus the page's notebook.
  function notebookOnPage(page: string, into?: string) {
    if (!snapshot) return;
    const comp = snapshot.compositions.find(c => c.compositionId === page);
    const hasNotebookOnPage = !!comp?.views.some(v => v.component === 'rho.notebook');
    const hasProjectSession = values.sessions.some(s => !s.notebook && (s.state !== 'ended' || s.variables.length > 0 || s.variablesOmitted > 0));
    if (!hasNotebookOnPage && hasProjectSession) {
      addProjectNotebook(client, snapshot.project.id, page).then(id => layout(page, id), error => setNotice(uiText("Rho couldn't add the Notebook. ") + (error instanceof Error ? error.message : '')));
      return;
    }
    addNotebook(client, snapshot.project.id, page, null, into).then(placed => layout(page, placed.id), error => setNotice(uiText("Rho couldn't add the Notebook. ") + (error instanceof Error ? error.message : '')));
  }

  function newNotebookOnPage(page: string, into?: string) {
    if (!snapshot) return;
    addNewNotebook(client, snapshot.project.id, page, into).then(id => layout(page, id), error => setNotice(uiText("Rho couldn't add a new Notebook. ") + (error instanceof Error ? error.message : '')));
  }

  function newTerminalOnPage(page: string, into?: string, target?: import('./studio-tools-context.js').TerminalTarget) {
    if (!snapshot) return;
    addNewTerminal(client, snapshot.project.id, page, into, target).then(id => layout(page, id), error => setNotice(uiText("Rho couldn't add a new Terminal. ") + (error instanceof Error ? error.message : '')));
  }

  function sessionViewOnPage(page: string, kind: SessionView, into?: string) {
    if (!snapshot) return;
    const request = ++fileNavigationRef.current, projectId = snapshot.project.id;
    addSessionView(client, projectId, page, kind, into).then(id => {
      if (request === fileNavigationRef.current && currentProjectRef.current?.id === projectId) layout(page, id);
    }, error => setNotice(uiText("Rho couldn't add the {0} view. ", sessionTitles[kind]) + (error instanceof Error ? error.message : ''), projectId));
  }

  // A table or a script explored from where it is shown: it opens on the person's workspace with
  // the Notebook beside it. A table loads into the session as a new value; a script waits in the
  // Notebook's line for the person to check and run.
  function exploreFile(path: string, language: Language) {
    if (!snapshot) return;
    const page = sharedWorkspace(), now = snapshot, projectId = now.project.id;
    openInWorkspace(client, now, page, path).then(async placed => {
      const notebook = await addNotebook(client, projectId, page, placed?.viewId ?? null);
      if (scriptLanguage(path)) setPrepared(scriptPrepared(path, language, !!now.documents.find(d => d.path === path)?.dirty));
      else await loadTable(client, projectId, path, language, notebook.notebook);
      layout(page, notebook.id);
    }).catch(error => setNotice(path + ' · ' + (error instanceof Error ? error.message : uiText("Rho couldn't open this file in Notebook."))));
  }

  // A value of a live session, looked at from the Notebook page or a conversation's Studio: it opens
  // on the person's workspace beside the Notebook.
  function openObject(language: Language, name: string, notebook?: string) {
    if (!snapshot) return;
    const page = sharedWorkspace(), projectId = snapshot.project.id;
    addNotebook(client, projectId, page, null)
      .then(() => addObject(client, projectId, page, language, name, document.getElementById('main')?.clientWidth, notebook))
      .then(id => layout(page, id), error => setNotice(name + ' · ' + (error instanceof Error ? error.message : uiText("Rho couldn't open this variable."))));
  }

  function openPlot(plot: { notebook: string | null; cellId: string; plot: number }) {
    if (!snapshot) return;
    const projectId = snapshot.project.id, shared = sharedWorkspace();
    const pages = snapshot.compositions.filter(c => !processConversation(c.compositionId));
    const targets = pages.flatMap(c => c.views.filter(v => v.component === 'rho.plots'
      && (!('notebook' in v.props) || v.props.notebook === plot.notebook))
      .map(v => ({ workspace: c.compositionId, view: v.id })));
    const existing = targets.find(t => t.workspace === shared) ?? targets[0];
    const open = (workspace: string, view: string) => {
      if (shellNowRef.current.snapshot?.project.id !== projectId) return;
      selectNotebook(plot.notebook);
      askPlot(plot.cellId, plot.plot, { projectId, viewId: view });
      layout(workspace, view);
      address(projectId, shownProcess, { workspace, view, panel: side === 'agent' || side === 'notes' ? side : 'none' });
    };
    if (existing) open(existing.workspace, existing.view);
    else if (arrangeable) {
      void addSessionView(client, projectId, shared, 'plots').then(
        view => open(shared, view),
        error => setNotice(uiText("Rho couldn't open Plots. ") + error.message),
      );
    } else setNotice(uiText("No Plots window is available in this workspace."));
  }

  function openFigureTable(dataset: FigureTableDataset) {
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
    }, error => setNotice(dataset.label + ' · ' + (error instanceof Error ? error.message : uiText("Rho couldn't open the linked table."))));
  }

  const compareStaleClaim: NonNullable<Parameters<typeof shellServices>[6]> = async claim => {
    const active = shellNowRef.current.snapshot;
    if (!active) return;
    const pair = staleTable(claim, active);
    if (!pair) {
      const first = claim.staleFiles[0];
      if (first) openLinked(first.path);
      return;
    }
    const projectId = active.project.id;
    if (!pair.source) { setNotice(pair.problem, projectId); return; }
    const { path, before, after, source } = pair;
    const here = studioOpen ? composition?.compositionId ?? compositionId : '';
    const workspace = here && !processConversation(here) ? here : sharedWorkspace();
    const navigation = ++fileNavigationRef.current;
    try {
      // Recheck disk bytes at capture, even if the project already has a view
      // of this path. A stale card must not open a different pair of versions.
      const right = await client.call('agent.activity.capture', { projectId, path, expectedDigest: after });
      const left = await comparisonSource(client, projectId, source, before);
      if (navigation !== fileNavigationRef.current || currentProjectRef.current?.id !== projectId) return;
      if (left.version !== before || right.version !== after || left.kind !== 'table' || right.kind !== 'table') {
        setNotice(uiText("The table versions changed. Refresh the notes and try again."), projectId);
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
      if (navigation === fileNavigationRef.current && currentProjectRef.current?.id === projectId) {
        setNotice((uiText("Comparison unavailable.") + " ") + (error instanceof Error ? error.message : uiText("Check the saved versions and try again.")), projectId);
      }
    }
  };

  return {
    closedWorkspace,
    setClosedWorkspace,
    openIn,
    openPluginInStudio,
    toolOnPage,
    newWorkspace,
    closeWorkspace,
    closeWorkspacesBatch,
    reopenWorkspace,
    notebookOnPage,
    newNotebookOnPage,
    newTerminalOnPage,
    sessionViewOnPage,
    exploreFile,
    openObject,
    openPlot,
    openFigureTable,
    compareStaleClaim,
  };
}
