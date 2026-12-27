import { uiText } from '../i18n/messages.js';
import { lazy, Suspense, useContext, useEffect, useLayoutEffect, useState } from 'react';
import type { BrowserClient, ViewDescription, WorkspaceSnapshot } from '../../src/browser.js';
import type { ViewRenderState } from '../../src/ui-contract.js';
import { presentationText } from '@rho-workspace/plugin-contracts/ui-language';
import { pluginPresentation } from '../i18n/plugin-copy.js';
import { viewTitle } from '../i18n/view-title.js';
import { Icon, type IconName } from '../icons.js';
import { resourceIcon } from '../project.js';
import { registry } from '../registry.js';
import { ShellContext } from '../shell-services.js';
import { selectionScope } from '../../src/shell-layout.js';
import './owner.css';

export interface OwnerParams {
  view: ViewDescription; snapshot: WorkspaceSnapshot; client: BrowserClient; principalId?: string;
  compositionId: string; compositionVersion: number; contextTarget: HTMLElement | null; headerTarget: HTMLElement | null;
  renderAllowed: boolean; onAbout: (pluginId: string) => void; onRequestFeedback?: (viewId: string) => void;
  // Opens a view that can show this one's exact binding beside it; absent when the layout cannot be written.
  onOpenBeside?: (view: { component: string; version: string; props: Record<string, unknown>; bindings: Record<string, unknown> }) => void;
}
const clientEpoch = crypto.randomUUID();
type Binding = { documentId?: string; id?: string; version?: string | number };
function bindings(view: ViewDescription) { return Object.entries(view.bindings ?? {}) as [string, Binding][]; }
// A tab carries only the object: the run that produced its version is named once, on the
// view's source line.
export function title(view: ViewDescription) {
  return viewTitle(view);
}
// The tab icon follows what the view is bound to.
export function viewIcon(view: ViewDescription, snapshot: WorkspaceSnapshot): IconName {
  if (view.component === 'rho.console') return 'prompt';
  if (view.component === 'rho.files') return 'folder';
  if (view.component === 'rho.agent-activity') return 'spark';
  if (view.component === 'rho.sources') return ({ data: 'table', code: 'code', results: 'chart', notes: 'document', workflows: 'workflow', reports: 'report', references: 'book', environment: 'tool' } as Record<string, IconName>)[String(view.props.kind)] ?? 'folder';
  if (view.component === 'rho.notebook') return 'code';
  if (view.component === 'rho.object') return 'braces';
  if (view.component === 'rho.variables') return 'list';
  if (view.component === 'rho.sessions') return 'monitor';
  if (view.component === 'rho.plots') return 'chart';
  if (view.component === 'rho.flow') return 'workflow';
  if (view.component === 'rho.servers') return 'server';
  if (view.component === 'rho.execution' || view.component === 'rho.action') return 'layout';
  if (view.component === 'rho.media') return 'image';
  if (view.component === 'rho.figure-table') return 'table';
  const [, first] = bindings(view)[0] ?? [];
  if (first?.documentId) return 'document';
  const resource = first?.id ? snapshot.resources.find(r => r.id === first.id) : undefined;
  return resource ? resourceIcon(resource.kind) : 'layout';
}
export function availableEntry(view: ViewDescription, snapshot: WorkspaceSnapshot) {
  const entry = registry.entries.find(e => e.component === view.component && e.componentVersion === view.version);
  const owner = snapshot.catalog.components.find(c => c.id === view.component && c.version === view.version);
  const provider = snapshot.catalog.plugins.find(p => p.id === owner?.pluginId);
  const ok = entry && owner && provider?.projectEnabled && provider.dependenciesSatisfied && provider.state === 'available' && entry.requiredOperations.every(method => snapshot.catalog.operations.some(o => o.method === method && o.state === 'available' && o.authorized));
  return ok ? entry : undefined;
}
// Explains an unavailable view in the reader's terms; identifiers stay in the View reference.
function explain(view: ViewDescription, snapshot: WorkspaceSnapshot) {
  const { catalog } = snapshot;
  const component = catalog.components.find(c => c.id === view.component && c.version === view.version) ?? catalog.components.find(c => c.id === view.component);
  const plugin = component?.pluginId ? catalog.plugins.find(p => p.id === component.pluginId) : undefined;
  const viewName = component?.presentation?.displayName ? presentationText(component.presentation.displayName) : view.component, pluginName = plugin ? pluginPresentation(plugin).displayName : '';
  const shown = bindings(view).map(([, b]) => {
    if (b.documentId) {
      const doc = snapshot.documents.find(d => d.id === b.documentId);
      return doc ? { subject: doc.path + (" " + uiText("and its saved content are")), line: uiText("{0} · version {1} · {2}", doc.path, b.version, doc.dirty ? uiText("unsaved changes") : 'saved') } : { subject: uiText("Its document is"), line: uiText("A document that isn't open in this project") };
    }
    const resource = snapshot.resources.find(r => r.id === b.id);
    return resource ? { subject: resource.path + ' is', line: `${resource.path} · ${resource.kind}` } : { subject: uiText("Its file is"), line: uiText("A file that isn't registered in this project") };
  });
  const untouched = uiText("{0} untouched. Nothing was installed or rerun.", shown[0]?.subject ?? uiText("Its content is"));
  let lead: string, build: string;
  if (!plugin) { lead = uiText("No plugin in this build provides this view."); build = uiText("No installed plugin provides this view"); }
  else if (!plugin.selected || !plugin.packagePresent || plugin.state !== 'available') { lead = uiText("The {0} view comes from {1}, which isn't available in this build.", viewName, pluginName); build = uiText("{0} isn't available in this build", pluginName); }
  else if (!plugin.projectEnabled) { lead = uiText("{0} is off for this project, so its {1} view isn't shown.", pluginName, viewName); build = uiText("{0} is off for this project", pluginName); }
  else if (!plugin.dependenciesSatisfied) { lead = uiText("{0} is waiting for a plugin it needs, so its {1} view isn't shown.", pluginName, viewName); build = uiText("{0} is waiting for a plugin it needs", pluginName); }
  else { lead = uiText("This build doesn't include the {0} view yet.", viewName); build = uiText("{0} is on here; its view isn't in this build yet", pluginName); }
  return { lead: lead + ' ' + untouched, shows: shown.map(s => s.line).join('; '), needs: plugin ? uiText("The {0} view, from the {1} plugin", viewName, pluginName) : uiText("The {0} view", viewName), build, plugin, pluginName };
}
// A view this build can draw for an unavailable view's exact binding: the same table version
// in a table, the same document in the editor. The unavailable view and its reference stay.
function besideOf(view: ViewDescription, snapshot: WorkspaceSnapshot) {
  const named = String(view.props.title ?? view.component);
  for (const [, b] of bindings(view)) {
    const table = b.id ? snapshot.resources.find(r => r.id === b.id && r.version === b.version && r.kind === 'table') : undefined;
    const candidate = table ? { component: 'rho.table', version: '0.2.0', props: { title: named + ' · as a table' }, bindings: { data: { id: b.id, version: b.version } }, label: uiText("Open this version in a table") }
      : b.documentId ? { component: 'rho.editor', version: '0.2.0', props: { title: named + ' · in the editor' }, bindings: { document: { kind: 'live-document', documentId: b.documentId } }, label: uiText("Open this document in the editor") } : null;
    if (!candidate) continue;
    const probe = { id: "probe", component: candidate.component, version: candidate.version, props: candidate.props, bindings: candidate.bindings } as unknown as ViewDescription;
    if (availableEntry(probe, snapshot)) return { label: candidate.label, view: { component: candidate.component, version: candidate.version, props: candidate.props, bindings: candidate.bindings } };
  }
  return null;
}
function LazyViewFallback({ onPending }: { onPending: (pending: boolean) => void }) {
  useLayoutEffect(() => {
    onPending(true);
    return () => onPending(false);
  }, [onPending]);
  return <p className="loading-inline loading-state" role="status" data-rho-view-state="loading">{uiText("Loading view…")}</p>;
}

const MarkdownWithNotes = lazy(() => import('../entries/documents.js').then(m => ({ default: m.Editor })));

// One owner view in the layout. The owner draws its content; the shell attaches the exact
// layout/build/client identity to the owner's own visibility evidence.
export function OwnerView({ params, active }: { params: OwnerParams; active: boolean }) {
  const { view, snapshot } = params, shell = useContext(ShellContext);
  const [viewState, setViewState] = useState<ViewRenderState | null>(null);
  const [suspending, setSuspending] = useState(false);
  useEffect(() => { setViewState(null); setSuspending(false); }, [view.id, view.component, view.version]);
  const entry = availableEntry(view, snapshot);
  if (entry && !params.renderAllowed) return <section className="unavailable" role="status" data-rho-view-id={view.id} data-rho-component={view.component} data-rho-view-state="error"><h2>{uiText("This layout has reached its view limit")}</h2><p>{uiText("Existing views and input are kept. Close another view before opening this one.")}</p></section>;
  if (entry) {
    const View = view.component === 'markdown.reader' ? MarkdownWithNotes : entry.View;
    const matchesOwner = snapshot.compositions.some(c => c.compositionId === params.compositionId && c.version === params.compositionVersion && c.views.some(v => v.id === view.id && JSON.stringify(v.bindings) === JSON.stringify(view.bindings)));
    const witness = matchesOwner && snapshot.presentation?.witnesses.find(w => w.compositionId === params.compositionId && w.compositionVersion === params.compositionVersion && w.views.some(v => v.viewId === view.id));
    const observation = witness && params.principalId && snapshot.catalog.operations.some(o => o.method === 'view.observe' && o.authorized && o.state === 'available') ? async (value: any) => {
      const input = { ...value, projectId: snapshot.project.id, taskId: snapshot.presentation!.taskId, compositionId: params.compositionId, compositionVersion: params.compositionVersion, witnessId: witness.witnessId, viewId: view.id, observationId: crypto.randomUUID(), clientId: params.principalId, clientEpoch, rendererBuild: import.meta.env.VITE_RHO_RENDERER_BUILD };
      // Retry an uncertain transport with exactly the same observation identity.
      try { await params.client.call('view.observe', input); }
      catch (error: any) { if (error?.error?.kind || error?.kind) throw error; await params.client.call('view.observe', input); }
    } : undefined;
    return <div className="shell-owner" data-owner-body="" data-rho-view-id={view.id} data-rho-component={view.component} data-rho-view-state={suspending ? 'loading' : (viewState ?? 'ready')}><Suspense fallback={<LazyViewFallback onPending={setSuspending} />}><View {...(view.component === 'markdown.reader' ? { Reader: entry.View } : {})} viewId={view.id} view={view} projectId={snapshot.project.id} snapshot={snapshot} client={params.client} active={active} contextTarget={params.contextTarget} principalId={params.principalId} selectionScope={selectionScope(view)} headerTarget={params.headerTarget} renderObservation={observation} onViewState={setViewState} requestFeedback={params.onRequestFeedback ? () => params.onRequestFeedback!(view.id) : undefined} onOpenBeside={params.onOpenBeside} shell={shell} /></Suspense></div>;
  }
  const why = explain(view, snapshot), fallback = besideOf(view, snapshot);
  return <section className="unavailable" aria-label={title(view)} data-rho-view-id={view.id} data-rho-component={view.component} data-rho-view-state="error">
    <span className="unavailable-icon"><Icon name={viewIcon(view, snapshot)} size={22} stroke={1.7} /></span>
    <h2>{uiText("This view can't be shown here yet")}</h2>
    <p>{why.lead}</p>
    <dl className="unavailable-facts">
      {why.shows && <div><dt>{uiText("Shows")}</dt><dd>{why.shows}</dd></div>}
      <div><dt>{uiText("Needs")}</dt><dd>{why.needs}</dd></div>
      <div><dt>{uiText("In this build")}</dt><dd>{why.build}</dd></div>
    </dl>
    <div className="unavailable-actions">
      {fallback && params.onOpenBeside && <button className="quiet-button" onClick={() => params.onOpenBeside!(fallback.view)}>{fallback.label}</button>}
      {why.plugin && <button className="quiet-button" onClick={() => params.onAbout(why.plugin!.id)}>{uiText("About")} {why.pluginName}</button>}
      <details className="view-reference"><summary>{uiText("View reference")}</summary>
        <dl>
          <div><dt>{uiText("View")}</dt><dd>{view.id}</dd></div>
          <div><dt>{uiText("Component")}</dt><dd>{view.component}@{view.version}</dd></div>
          {bindings(view).map(([key, b]) => <div key={key}><dt>{key}</dt><dd>{(b.documentId ?? b.id) + '@' + b.version}</dd></div>)}
          {view.protected && <div><dt>{uiText("Protected")}</dt><dd>{uiText("yes")}</dd></div>}
        </dl>
      </details>
    </div>
  </section>;
}
