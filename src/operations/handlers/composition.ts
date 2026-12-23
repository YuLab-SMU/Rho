import path from 'node:path';
import { readJson, requireThat } from '@rho-workspace/plugin-contracts';
import { webRoot } from '../../web-assets.js';
import { Presentation } from '../../presentation.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function observeView(this: ServicePorts, { method, principal, b, p, workspace, routing, capabilities }: ProjectCall) {
  requireThat(
    principal.id === 'operator' || principal.kind === 'browser',
    'unauthorized',
    'Only the scoped renderer may submit or inspect DOM receipts.',
  );
  if (method === 'view.observe')
    requireThat(
      principal.kind === 'browser',
      'unauthorized',
      'DOM observations require the authenticated browser tab; operator diagnostics are read-only.',
    );
  const route = await routing.read();
  requireThat(
    route?.taskId === b.taskId && route.compositionId === b.compositionId && (principal.id === 'operator' || b.clientId === principal.id),
    'scope',
    'Visibility request belongs to another task or renderer.',
  );
  const display = new Presentation(p, workspace, this.config.presentationWitness, this.config.visibility);
  if (method === 'view.observations.read') return display.read(b, principal.id);
  if (b.evidence === 'dom-visible')
    requireThat(await capabilities.isAvailable('data.page'), 'unavailable', 'Visible table evidence needs the currently enabled Tables owner.');
  const renderer = await readJson<any>(path.join(this.config.webRoot ?? webRoot, 'renderer.json'), null);
  requireThat(renderer?.rendererBuild === b.rendererBuild, 'condition', 'DOM receipt renderer differs from the selected browser build.');
  return display.observe(b, principal.id, route);
}

export async function changeComposition(this: ServicePorts, { method, principal, b, p, workspace, routing }: ProjectCall) {
  if (method === 'composition.delete' && (await routing.read())?.compositionId === b.compositionId) {
    const retained = await workspace.read(b.compositionId);
    requireThat(
      retained.receipts?.some((r: any) => r.changeId === b.changeId),
      'condition',
      'An active task uses this layout.',
    );
  }
  const result = await workspace.apply(
    b,
    principal.id,
    method === 'composition.undo' ? 'undo' : method === 'composition.delete' ? 'delete' : method === 'view.protection.set' ? 'protect' : 'apply',
  );
  const route = await routing.read();
  if (route) {
    try {
      result.witness = await new Presentation(p, workspace, this.config.presentationWitness, this.config.visibility).captureLayout(
        result,
        route,
      );
      result.witnessState = result.witness ? 'retained' : 'expired';
    } catch {
      result.witness = null;
      result.witnessState = 'pending';
    }
    result.commitVersion = result.receipt.version;
    result.currentVersion = result.version;
  }
  await this.emit(p, 'composition.changed', b.compositionId);
  return result;
}

export async function compositionPut(this: ServicePorts, { b, p, workspace }: ProjectCall) {
  const result = await workspace.put(b);
  await this.emit(p, 'composition.changed', b.compositionId);
  return result;
}

export async function compositionRead(this: ServicePorts, { b, workspace }: ProjectCall) {
  return workspace.read(b.compositionId);
}

export async function viewClose(this: ServicePorts, { principal, b, p, workspace }: ProjectCall) {
  const result = await workspace.closeView(b.compositionId, b.viewId, b.expectedVersion, b.changeId, principal.id);
  await this.emit(p, 'view.closed', b.viewId);
  return result;
}
