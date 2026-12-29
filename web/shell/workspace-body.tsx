import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { pluralSuffix, uiText } from '../i18n/messages.js';
import type { BrowserClient, CompositionSummary, WorkspaceSnapshot } from '../../src/browser.js';
import { groupNode, groupOf, moveView, placeView, selectionScope, splitView, type LayoutTree, type Region } from '../../src/shell-layout.js';
import { readLastCompanionViews, type WindowRole } from '../window-coordinator.js';
import type { Command, CommandGroup } from '../commands.js';
import { registry } from '../registry.js';
import type { Live } from './live.js';
import { OwnerView, availableEntry, title } from './owner.js';
import { openRun, runFirstLine, RunView, SourceLine } from './facts.js';
import { ActionForm } from './action-form.js';
import { CommandPane } from '../console.js';
import { ConsoleView, FilesView, KindView } from '../studio-tools.js';
import { FigureTablePane } from '../figure-table.js';
import type { SourceRow } from '../sources.js';
import { addNewTerminal, explorableTable, languageNames, projectPath, scriptLanguage, type Language } from '../explore.js';
import { ExploreIn } from '../explore-in.js';
import type { useProcess } from '../process-context.js';
import { ProcessFrame } from './process-views.js';
import { RuntimeExtensionView } from '../extensions.js';
import { runtimeExtensionComponent } from '../../src/extension-view.js';
import { boundResource } from '../executions.js';
import type { TerminalTarget } from '../studio-tools-context.js';
import type { useLayoutEdits } from './layout-edits.js';
import type { useWorkspaceWindows } from './workspace-windows.js';

const AgentActivityHub = lazy(() => import('../agent-activity-hub.js').then(m => ({ default: m.AgentActivityHub })));

export function renderWorkspaceViewBody(opts: {
  id: string;
  view: CompositionSummary['views'][number];
  isVisible: boolean;
  snapshot: WorkspaceSnapshot;
  client: BrowserClient;
  live: Live;
  layout: CompositionSummary;
  process: ReturnType<typeof useProcess>;
  root: Region | null;
  focused: string;
  principalId?: string;
  contextTarget: HTMLElement | null;
  feedbackContextActive: boolean;
  canArrange: boolean;
  edits: ReturnType<typeof useLayoutEdits>;
  ownHeader: (id: string) => HTMLDivElement;
  renderAllowed: boolean;
  onAbout: (pluginId: string) => void;
  requestFeedback?: (viewId: string) => void;
  openBeside: (viewId: string, beside: { component: string; version: string; props: Record<string, unknown>; bindings: Record<string, unknown> }) => Promise<void>;
  exploreOn: boolean;
  runPlace?: (language: Language) => string | undefined;
  exploring: boolean;
  explore: (viewId: string, path: string, language: Language, script: { dirty: boolean } | null) => Promise<void>;
  saveProps: (viewId: string, props: Record<string, unknown>) => void;
  openRef: (ref: { id: string; version: string }) => void;
  onNewTerminalOpened: (id: string) => void;
}): ReactNode {
  const { id, view, isVisible, snapshot, client, live, layout, process, root, focused, principalId, contextTarget, feedbackContextActive, canArrange, edits, ownHeader, renderAllowed, onAbout, requestFeedback, openBeside, exploreOn, exploring, explore, saveProps, openRef, onNewTerminalOpened } = opts;
  const { setLayoutProblem, allowed, tree, refusal } = edits;

  if (view.component === runtimeExtensionComponent) return <RuntimeExtensionView client={client} projectId={snapshot.project.id} view={view} />;
  if (view.component === 'rho.action') return <ActionForm view={view} snapshot={snapshot} client={client} live={live} />;
  if (view.component === 'rho.console') {
    const paneGroup = groupOf(root, id);
    const onNewTerminal = canArrange ? (target?: TerminalTarget) => {
      setLayoutProblem('');
      addNewTerminal(client, snapshot.project.id, layout.compositionId, paneGroup ? groupNode(paneGroup.id) : undefined, target)
        .then(onNewTerminalOpened, refusal);
    } : undefined;
    return process ? <CommandPane client={client} snapshot={snapshot} /> : <ConsoleView client={client} snapshot={snapshot} view={view} headerTarget={isVisible ? ownHeader(id) : null} onProps={props => saveProps(id, props)} onNewTerminal={onNewTerminal} />;
  }
  if (view.component === 'rho.files') return <FilesView client={client} snapshot={snapshot} />;
  if (view.component === 'rho.agent-activity') return <Suspense fallback={<p className="loading-inline loading-state" role="status" data-rho-view-state="loading">{uiText("Opening Agent Activity…")}</p>}><AgentActivityHub client={client} snapshot={snapshot} /></Suspense>;
  if (view.component === 'rho.sources') return <KindView kind={String(view.props.kind ?? 'data') as SourceRow} snapshot={snapshot} />;
  if (view.component === 'rho.figure-table') return <FigureTablePane viewId={id} view={view} client={client} projectId={snapshot.project.id} active={isVisible} headerTarget={isVisible ? ownHeader(id) : null} />;
  if (view.component === 'rho.execution') {
    const operationId = String(view.props.operationId ?? id);
    return <RunView snapshot={snapshot} client={client} operationId={operationId} runs={live.runs} readRuns={live.readRuns} firstLine={runFirstLine(live, operationId)} opener={ref => () => openRef(ref)} onOpenRun={other => openRun(live, other)} chain />;
  }
  const resource = boundResource(view, snapshot.resources);
  const document = (view.bindings as Record<string, { kind?: string; documentId?: string }> | undefined)?.document;
  const script = document?.kind === 'live-document' ? snapshot.documents.find(d => d.id === document.documentId) : undefined, scriptIn = scriptLanguage(script?.path);
  const table = resource?.kind === 'table' && explorableTable(projectPath(resource)) ? projectPath(resource) : null;
  // A path-based source() or open() command would resolve a local name against
  // the wrong filesystem in a server session. The editor can send its buffer.
  const runPlace = scriptIn && opts.runPlace?.(scriptIn);
  const sameDisk = !script?.path.startsWith('server://') && (!runPlace || runPlace === 'local');
  const explorer = exploreOn && isVisible && (table || (script && scriptIn && sameDisk)) ? createPortal(table
    ? <ExploreIn languages={['r', 'python']} busy={exploring} title={l => uiText("{0}{1} as it is on disk now into the {2} session as a new value{3}", process ? (uiText("Open it on your workspace with the Notebook beside it, and load") + " ") : (uiText("Load") + " "), table.split('/').at(-1), languageNames[l], process ? '' : uiText(", with the Notebook beside it"))} onExplore={l => void explore(id, table, l, null)} />
    : <ExploreIn languages={[scriptIn!]} busy={exploring} title={l => uiText("{0}a line that runs {1} into the {2} Notebook's line, for you to check and run", process ? (uiText("Open it on your workspace with the Notebook beside it, and put") + " ") : (uiText("Put") + " "), script!.path.split('/').at(-1), languageNames[l])} onExplore={l => void explore(id, script!.path, l, { dirty: script!.dirty })} />, ownHeader(id), 'explore-' + id) : null;
  const annotations = snapshot.catalog.plugins.find(p => p.id === 'annotations');
  const hasLegacyTableQuestion = !!resource && (
    !!requestFeedback
    || (snapshot.annotations ?? []).some((t: any) =>
      t.anchor?.kind === 'table' && t.anchor.resource?.id === resource.id && t.anchor.resource?.version === resource.version
      && Array.isArray(t.anchor.entities) && t.messages?.[0]?.draft?.source?.kind !== 'inline',
    )
  );
  const Question = resource?.kind === 'table' && hasLegacyTableQuestion && annotations?.projectEnabled && annotations.dependenciesSatisfied && annotations.state === 'available'
    ? registry.entries.find(e => e.component === 'rho.feedback')?.TableQuestion : undefined;
  const owner = <OwnerView active={isVisible} params={{
    view, snapshot, client, principalId, compositionId: layout.compositionId, compositionVersion: layout.version,
    contextTarget: id === focused && !feedbackContextActive ? contextTarget : null, headerTarget: isVisible ? ownHeader(id) : null,
    renderAllowed, onAbout, onRequestFeedback: requestFeedback,
    onOpenBeside: tree && allowed('composition.apply') && tree.nodes.some(n => n.id === id) ? beside => void openBeside(id, beside) : undefined,
  }} />;
  if (process) return <>{explorer}<ProcessFrame view={view} process={process} client={client} snapshot={snapshot}>{owner}</ProcessFrame></>;
  if (!resource) return <>{explorer}{owner}</>;
  return <>{explorer}<SourceLine live={live} snapshot={snapshot} resource={resource} viewId={id} onOpenRef={openRef}>
    {Question && <Suspense fallback={null}><Question key={resource.id + resource.version + id} projectId={snapshot.project.id} viewId={id} resource={resource} snapshot={snapshot} client={client} principalId={principalId} headerTarget={isVisible ? ownHeader(id) : null} selectionScope={selectionScope(view)} onOpenResource={openRef} requestFeedback={requestFeedback ? () => requestFeedback(id) : undefined} /></Suspense>}
  </SourceLine>{owner}</>;
}

export function useWorkspaceCommands(opts: {
  onCommands?: (group: CommandGroup | null) => void;
  focused: string;
  recorded: CompositionSummary;
  snapshot: WorkspaceSnapshot;
  layout: CompositionSummary;
  windowMode: WindowRole;
  process: ReturnType<typeof useProcess>;
  windows: ReturnType<typeof useWorkspaceWindows>;
  edits: ReturnType<typeof useLayoutEdits>;
  closeTab: (id: string) => void;
  dockBackViews: (ids: string[]) => void;
  dockAllBack: () => void;
  popOutViews: (ids: string[]) => void;
  moveToCompanion: (ids: string[], targetWindowId: string) => void;
}) {
  const { onCommands, focused, recorded, snapshot, layout, windowMode, process, windows, edits, closeTab, dockBackViews, dockAllBack, popOutViews, moveToCompanion } = opts;
  const { byId, companionPeers } = windows;
  const { allowed, tree, treeNow, newId, writeLayout, undoLayout } = edits;
  useEffect(() => {
    if (!onCommands) return;
    const commands: Command[] = [], view = byId.get(focused), name = view ? title(view) : '';
    if (tree && view && allowed('composition.apply') && (tree.nodes.some(n => n.id === focused) || availableEntry(view, snapshot))) {
      const viewId = focused;
      const offer = (id: string, label: string, change: (t: LayoutTree) => LayoutTree | null) => {
        const placed = placeView(tree, view, newId);
        if (placed && change(placed)) commands.push({ id, label, icon: 'layout', meta: name, run: () => {
          const now = treeNow(), ready = now && placeView(now, view, newId), next = ready && change(ready);
          if (next) void writeLayout(next);
        } });
      };
      offer('layout-split-right', uiText("Split right"), t => splitView(t, viewId, 'horizontal', newId));
      offer('layout-split-down', uiText("Split down"), t => splitView(t, viewId, 'vertical', newId));
      offer('layout-next', uiText("Move to the next group"), t => moveView(t, viewId, 1, newId));
      offer('layout-previous', uiText("Move to the previous group"), t => moveView(t, viewId, -1, newId));
      commands.push({ id: 'layout-close', label: uiText("Close view"), icon: 'close', meta: name, run: () => closeTab(viewId) });
    }
    if (!process && view) {
      if (windowMode === 'companion') {
        commands.push({ id: 'window-dock-back', label: uiText("Dock view back to main window"), icon: 'dock-back', meta: name, run: () => dockBackViews([view.id]) });
        commands.push({ id: 'window-dock-all', label: uiText("Dock all views back to main window"), icon: 'dock-back', run: () => dockAllBack() });
      } else {
        commands.push({ id: 'window-pop-out', label: uiText("Pop out view to new window"), icon: 'pop-out', meta: name, run: () => popOutViews([view.id]) });
        if (companionPeers.length > 0) {
          commands.push({ id: 'window-move-companion', label: uiText("Move view to companion window"), icon: 'monitor', meta: name, run: () => moveToCompanion([view.id], companionPeers[0]!.windowId) });
          commands.push({ id: 'window-dock-all', label: uiText("Dock all companion views back"), icon: 'dock-back', run: () => dockAllBack() });
        } else {
          const last = readLastCompanionViews(snapshot.project.id, layout.compositionId).filter(id => byId.has(id));
          if (last.length) {
            commands.push({ id: 'window-reopen-companion', label: uiText("Reopen last companion window"), icon: 'pop-out', meta: uiText("{0} view{1}", last.length, pluralSuffix(last.length)), run: () => popOutViews(last) });
          }
        }
      }
    }
    if (allowed('composition.undo') && (recorded as { history?: unknown[] }).history?.length) commands.push({ id: 'layout-undo', label: uiText("Undo layout change"), icon: 'refresh', run: () => void undoLayout() });
    onCommands(commands.length ? { label: uiText("Layout"), commands } : null);
  }, [focused, recorded, snapshot.catalog, layout.views, windowMode, companionPeers, !!process]);
  useEffect(() => () => onCommands?.(null), []);
}
