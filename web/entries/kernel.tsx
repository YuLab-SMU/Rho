import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnchoredPopover } from '../ui/popover.js';
import { PlacePopoverProvider, FlowPane, FormSwitch, ObjectView, PlotsPane, ServersPane, SessionPane, SessionsPane, VariablesPane, kernelEntries, type Linked, type NotebookForm } from '@rho-workspace/plugin-kernel/ui';
import { ObjectTableView } from '@rho-workspace/plugin-tables/ui';
import type { UiContribution, UiViewProps } from '../../src/ui-contract.js';
import { StudioToolsContext } from '../studio-tools-context.js';
import { WorkspaceViewsContext } from '../shell/workspace-views.js';

// The live sessions' views, from the Kernel plugin, on a page of views: the page hands each the
// way to open a value, a server's file or the Notebook's line as its own views, and in a
// conversation's Studio the share of the sessions that conversation shows.
const props = { type: 'object', properties: { title: { type: 'string' } } };
const contribution = (component: keyof typeof kernelEntries, View: UiContribution['View'], propsSchema: Record<string, unknown> = props): UiContribution =>
  ({ ...kernelEntries[component], entryVersion: '0.1-draft', packageVersion: '0.5.10', propsSchema, commands: [], View });

// `notebook: null` locks the Project shared notebook; a non-empty string locks that named
// notebook; omitting `notebook` (`undefined`) follows whichever notebook was last active.
const notebookProp = (raw: unknown): string | null | undefined => raw === null ? null : typeof raw === 'string' && raw ? raw : undefined;

// The Notebook's form is the person's choice, saved with the page; this tab shows it at once.
function Notebook({ viewId, view, client, snapshot, headerTarget, shell }: UiViewProps) {
  const page = useContext(WorkspaceViewsContext);
  const saved: NotebookForm = view.props.form === 'console' ? 'console' : 'notebook';
  const [form, setForm] = useState<NotebookForm>(saved);
  useEffect(() => setForm(saved), [saved]);
  const choose = (next: NotebookForm) => { setForm(next); page?.setProps?.(viewId, { form: next }); };
  // On the person's own page the Notebook leaves plots and the sessions to their views.
  const linked: Linked | undefined = page?.showPlot && page.showSessions ? {
    viewId, plot: page.showPlot, sessions: page.showSessions, openSession: page.openNotebook,
    selection: page.sessionTarget?.viewId === viewId && page.sessionTarget.notebook === (notebookProp(view.props.notebook) ?? null)
      ? page.sessionTarget : undefined,
  } : undefined;
  // The session the next cell runs in is said once, in the view's own bar beside the form.
  const toolbar = headerTarget && linked ? (controls: ReactNode) => createPortal(controls, headerTarget, 'kernel-' + viewId) : undefined;
  const canMaximize = !!page?.canMaximizeView?.(viewId);
  const paneMaximized = !!page?.isViewMaximized?.(viewId);
  const notebookShell = useMemo(() => ({
    ...shell,
    ...(canMaximize ? { maximizePane: () => page?.toggleMaximizeView?.(viewId), paneMaximized } : {}),
  }), [shell, canMaximize, paneMaximized, page, viewId]);
  return <PlacePopoverProvider value={AnchoredPopover}>
    {headerTarget && createPortal(<FormSwitch form={form} onForm={choose} />, headerTarget, 'form-' + viewId)}
    <SessionPane client={client} snapshot={snapshot} form={form} shell={notebookShell} scope={page?.scope} toolbar={toolbar}
      notebook={notebookProp(view.props.notebook)} notebooks={page?.notebookNames}
      beside={{ variables: !!page?.has('rho.variables'), plots: !!page?.has('rho.plots') }} linked={linked}
      prepared={!page || page.notebookTarget == null || page.notebookTarget === viewId ? page?.prepared : null} onTaken={page?.taken} onConversation={page?.openConversation} onObject={page?.openValue} />
  </PlacePopoverProvider>;
}
function Variables({ viewId, view, client, snapshot, headerTarget }: UiViewProps) {
  const page = useContext(WorkspaceViewsContext);
  const toolbar = headerTarget ? (controls: ReactNode) => createPortal(controls, headerTarget, 'vars-' + viewId) : undefined;
  return <VariablesPane client={client} snapshot={snapshot} notebooks={page?.notebookNames} notebook={notebookProp(view.props.notebook)} toolbar={toolbar} onObject={page?.openValue} onCell={page?.showCell && ((cellId, book) => page.showCell!(cellId, book ?? null))} onSessions={page?.showSessions} />;
}
function Plots({ viewId, view, client, snapshot, shell }: UiViewProps) {
  const page = useContext(WorkspaceViewsContext);
  return <PlotsPane viewId={viewId} client={client} snapshot={snapshot} shell={shell} notebooks={page?.notebookNames} notebook={notebookProp(view.props.notebook)} onCell={page?.showCell && ((cellId, book) => page.showCell!(cellId, book ?? null))} />;
}
function Sessions({ client, snapshot }: UiViewProps) {
  const page = useContext(WorkspaceViewsContext);
  return <PlacePopoverProvider value={AnchoredPopover}><SessionsPane canSample={snapshot.catalog.operations.some(o => o.method === 'kernel.session.resources' && o.authorized && o.state === 'available')}
    onOpenSession={page?.openNotebook} onFork={page?.openNotebook} client={client} snapshot={snapshot} notebooks={page?.notebookNames}
    onCell={page?.showCell && ((cellId, notebook) => page.showCell!(cellId, notebook ?? null))} /></PlacePopoverProvider>;
}
function Flow({ view, client, snapshot, shell }: UiViewProps) {
  const page = useContext(WorkspaceViewsContext);
  return <FlowPane client={client} snapshot={snapshot} shell={shell} notebooks={page?.notebookNames} notebook={notebookProp(view.props.notebook)} onObject={page?.openValue} onPath={shell?.openPath} onRemote={page?.openRemote} />;
}
function Servers({ client, snapshot, shell }: UiViewProps) {
  const tools = useContext(StudioToolsContext);
  return <ServersPane client={client} snapshot={snapshot} shell={shell} onPath={shell?.openPath} onBrowse={tools?.openRemote} onOpenTerminal={tools?.openTerminal} />;
}
// One value of a live session; what reaches into it waits in the Notebook's line.
function Value({ viewId, view, active, client, snapshot, headerTarget, shell }: UiViewProps) {
  const page = useContext(WorkspaceViewsContext);
  const language = view.props.language === 'python' ? 'python' : 'r', name = String(view.props.name ?? view.props.title ?? '');
  const toolbar = headerTarget ? (controls: ReactNode) => (active ? createPortal(controls, headerTarget, 'obj-' + viewId) : null) : undefined;
  const objectShell = useMemo(() => ({
    ...shell,
    objectTable: (slot: Parameters<typeof ObjectTableView>[0]) => <ObjectTableView {...slot} />,
  }), [shell]);
  return <ObjectView viewId={viewId} active={active} client={client} snapshot={snapshot} language={language} name={name} notebook={notebookProp(view.props.notebook)} shell={objectShell} toolbar={toolbar} onUse={expression => page?.toNotebook?.(language, expression, name)} />;
}

const nullableNotebook = { anyOf: [{ type: 'string' }, { type: 'null' }] };
const notebookProps = { type: 'object', properties: { title: { type: 'string' }, notebook: nullableNotebook } };
export const notebook = contribution('rho.notebook', Notebook, { type: 'object', properties: { title: { type: 'string' }, form: { enum: ['notebook', 'console'] }, notebook: nullableNotebook } });
export const sessions = contribution('rho.sessions', Sessions);
export const variables = contribution('rho.variables', Variables, notebookProps);
export const plots = contribution('rho.plots', Plots, notebookProps);
export const flow = contribution('rho.flow', Flow, notebookProps);
export const servers = contribution('rho.servers', Servers);
export const object = contribution('rho.object', Value, { type: 'object', properties: { title: { type: 'string' }, language: { enum: ['r', 'python'] }, name: { type: 'string', minLength: 1 }, notebook: nullableNotebook } });
