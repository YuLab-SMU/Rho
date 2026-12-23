import path from 'node:path';
import { readJson, requireThat } from '@rho-workspace/plugin-contracts';
import { handleWorkspaceRestore } from '../../routes/workspace-restore.js';
import { localBrowserId } from '../../browser-access.js';
import { Presentation } from '../../presentation.js';
import { type ServicePorts, type ProjectCall } from '../context.js';
import { projectRemovalLimits } from '../limits.js';
import { isReadOnlyApiMethod } from '../definitions.js';

export async function presentation(this: ServicePorts, { method, principal, b, p, workspace, routing, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const route = await routing.read(),
    binding = (await readJson<any[]>(path.join(await this.dataDir(p), 'bindings.json'), [])).find((x) => x.id === route?.presenter?.bindingId);
  requireThat(
    principal.profile === 'layered-presentation' &&
      binding?.principal === principal.id &&
      binding.attachment?.role === 'presentation' &&
      route.taskId === b.taskId &&
      route.compositionId === b.compositionId,
    'scope',
    'This principal is not the assigned presenter for this task/layout.',
  );
  const display = new Presentation(p, workspace, this.config.presentationWitness, this.config.visibility);
  if (method === 'workspace.observe') return display.projection(b, route, principal.id);
  requireThat(b.presenterBindingId === binding.id, 'scope', 'Enhancement names another presentation binding.');
  const result = await display.enhance(b, route, principal.id);
  await this.emit(p, 'composition.changed', b.compositionId);
  return result;
}

export async function workspacePreviewSet(this: ServicePorts, { principal, b, p, owners }: ProjectCall) {
  const result = await owners.need('agent').setPreview(principal.id, b);
  await this.emit(p, 'preview.changed', result.previewId);
  return result;
}

export async function workspacePreviewClear(this: ServicePorts, { principal, b, p, owners }: ProjectCall) {
  const result = await owners.need('agent').clearPreview(principal.id, b.previewId, principal.id === localBrowserId);
  if (result.cleared > 0) await this.emit(p, 'preview.changed', b.previewId ?? principal.id);
  return result;
}

export async function workspaceSave(this: ServicePorts, { b, workspace, routing }: ProjectCall) {
  requireThat(
    !(await routing.read()),
    'condition',
    'Existing workspace formats omit active native-task metadata/history; do not claim a complete checkpoint or restore over it.',
  );
  return workspace.save(b.format);
}

export async function workspaceExport(this: ServicePorts, { b, workspace, routing }: ProjectCall) {
  requireThat(
    !(await routing.read()),
    'condition',
    'Existing workspace formats omit active native-task metadata/history; do not claim a complete checkpoint or restore over it.',
  );
  return workspace.export(b.destination, b.format);
}

export async function workspaceRestore(this: ServicePorts, { principal, b, p, workspace, routing }: ProjectCall) {
  requireThat(
    !(await routing.read()),
    'condition',
    'Existing workspace formats omit active native-task metadata/history; do not claim a complete checkpoint or restore over it.',
  );
  return handleWorkspaceRestore(
    {
      project: p,
      principal,
      stateDir: this.state.directory,
      limits: { ...projectRemovalLimits, ...this.config.projectRemoval },
      workspace,
      conversations: this.conversations,
      hosts: this.hosts,
      barrier: this.barrier,
      workGraph: this.workGraph,
      visualLens: this.visualLens,
      tornRestores: this.tornRestores,
      isReadOnlyMethod: isReadOnlyApiMethod,
      runningIn: (proj, commandsRead) => this.runningIn(proj, commandsRead),
      agentSessions: (proj) => this.agentSessions(proj),
      projectActivity: (proj) => this.projectActivity(proj),
      readExternalAcp: (proj) => this.plugins.optional('agent')?.readExternalAcp(proj.root) ?? null,
      emit: (proj, type, subject) => this.emit(proj, type, subject),
    },
    b,
  );
}
