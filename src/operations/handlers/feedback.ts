import { requireThat } from '@rho-workspace/plugin-contracts';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function feedback(this: ServicePorts, { method, principal, b, p, owners, routing }: ProjectCall) {
  requireThat(await routing.feedbackInitialized(), 'unavailable', 'Select feedback for this task before using it.');
  const delivery = this.feedback(p, owners),
    route = await routing.read();
  requireThat(route?.taskId === b.taskId, 'scope', 'Feedback belongs to another task.');
  if (method === 'feedback.submit') {
    requireThat(principal.kind === 'browser', 'unauthorized', 'Feedback submission uses the authenticated teacher tab.');
    if (b.relatedDocumentId) await owners.need('documents').read(b.relatedDocumentId);
    const result = await delivery.submit(b, principal.id, route);
    await this.emit(p, 'feedback.changed', b.submissionId);
    return result;
  }
  if (method === 'feedback.read') {
    const result = await delivery.read(b, principal.id);
    await this.emit(p, 'feedback.changed', b.deliveryId);
    return result;
  }
  return delivery.status(b, principal.id, principal.id === 'operator');
}
