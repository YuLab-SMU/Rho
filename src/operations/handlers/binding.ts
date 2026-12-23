import { metadata } from '../../storage/metadata.js';
import path from 'node:path';
import { canonical, requireThat } from '@rho-workspace/plugin-contracts';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function bindingActivity(this: ServicePorts, { method, principal, b, p, owners, routing }: ProjectCall) {
  if (method === 'binding.activity.append' || (method === 'binding.activity' && b.source === 'native')) {
    owners.need('agent');
    const route = await routing.read();
    requireThat(route?.taskId === b.taskId, 'scope', 'Native activity belongs to the configured task.');
    const native = new (this.plugins.need('agent').NativeActivity)(p.root, p.id, this.config.agentNativeActivity, metadata(p, 'agent'));
    if (method === 'binding.activity') {
      const participants = await metadata(p).readJson<any[]>(path.join(await this.dataDir(p), 'bindings.json'), []);
      requireThat(
        principal.id === 'operator' ||
          route.participants.some((x: any) =>
            participants.some((v) => v.id === x.bindingId && v.principal === principal.id && v.attachment?.role === 'business'),
          ),
        'scope',
        'This principal cannot read the task native history.',
      );
      return native.read(b.query);
    }
    const registration = this.nativeAdapters.get(p.id + ':' + b.adapterId);
    requireThat(
      registration && registration.adapterPrincipal === principal.id && registration.taskId === b.taskId,
      'unauthorized',
      'Only the registered native adapter may append these observations.',
    );
    const binding = (await metadata(p).readJson<any[]>(path.join(await this.dataDir(p), 'bindings.json'), [])).find((x) => x.id === b.bindingId);
    requireThat(
      binding?.principal === registration.principal &&
        binding.externalSessionId === registration.externalSessionId &&
        binding.attachment?.adapterRegistrationId === b.adapterId &&
        route.participants.some((x: any) => x.bindingId === b.bindingId),
      'scope',
      'Native event binding/session/task association changed.',
    );
    requireThat(
      b.events.every((e: any) => e.kind !== 'artifact.ready' || e.output.policyRef === route.policyRef),
      'condition',
      'Output policy does not match the configured task.',
    );
    requireThat(
      binding.attachment.role === 'business' || b.events.every((e: any) => e.kind !== 'artifact.ready'),
      'scope',
      'Presentation observers cannot publish business artifacts.',
    );
    const result = await native.append(b);
    if (await routing.feedbackInitialized())
      for (const event of b.events)
        if (event.kind === 'tool.returned' && event.fetchId)
          await this.feedback(p, owners).returnedFetch(b.bindingId, event.fetchId, event.nativeToolUseId, event.at);
    // A real artifact hint is the trigger. No model, timer or later polling
    // call is required between owner validation and base composition.
    for (const accepted of result.accepted)
      if (b.events.some((e: any) => e.sourceSeq === accepted.sourceSeq && e.kind === 'artifact.ready')) {
        try {
          await this.observeNativeOutputLocked(p, accepted.eventId);
        } catch (e) {
          /* Source receipt remains authoritative; explicit re-observation can reconcile presentation. */
        }
      }
    await this.emit(p, 'binding.native.changed', b.taskId);
    return result;
  }
  if (method === 'binding.activity') return owners.need('agent').activity(principal.id);
}

export async function bindingList(this: ServicePorts, { principal, owners }: ProjectCall) {
  return owners.need('agent').bindings(principal.id);
}

export async function binding(this: ServicePorts, { method, principal, b, p, owners }: ProjectCall) {
  if (b.attachment) {
    const registration = this.nativeAdapters.get(p.id + ':' + b.attachment.adapterRegistrationId);
    requireThat(
      registration?.principal === principal.id &&
        registration.externalSessionId === b.externalSessionId &&
        registration.taskId === b.attachment.taskId &&
        b.attachment.role === (principal.profile === 'layered-presentation' ? 'presentation' : 'business') &&
        canonical(registration.transportCapabilities) === canonical(b.attachment.transportCapabilities),
      'scope',
      'Attachment needs matching registered native evidence, role and capabilities.',
    );
  }
  const result = await owners.need('agent').binding(method, principal.id, b.externalSessionId, b.attachment);
  await this.emit(p, 'binding.changed', result.id);
  return result;
}
