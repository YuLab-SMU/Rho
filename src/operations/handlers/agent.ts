import { requireThat } from '@rho-workspace/plugin-contracts';
import { localBrowserId } from '../../browser-access.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function agentSessions(this: ServicePorts, { method, principal, b, p }: ProjectCall): Promise<unknown> {
  requireThat(principal.id === localBrowserId, 'unauthorized', 'Agent session history belongs to the person at this machine.');
  if (method === 'agent.sessions.list') return this.agentSessions(p, { includeSubagents: Boolean(b?.includeSubagents) });
  const listed = (await this.agentSessions(p, { includeSubagents: true })).sessions.find((s) => s.id === b.session);
  requireThat(listed, 'not_found', 'That Agent session is not in this project.');
  const nativeSessions = await import('@rho-workspace/plugin-agent/native-sessions');
  const read = nativeSessions.isNativeProducer(listed.producer)
    ? await nativeSessions.readNativeSession(p.root, b)
    : this.plugins.need('agent').readExternalSession(p.root, b);
  requireThat(read, 'not_found', 'That Agent session is no longer in this project.');
  return { ...read, session: { ...read.session, ...listed } };
}

export async function agentSkills(this: ServicePorts, { method, principal, b, p }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId || principal.id === 'operator',
    'unauthorized',
    'Installed Agent Skills belong to the person at this machine.',
  );
  const localSkills = await import('@rho-workspace/plugin-agent/local-skills');
  if (method === 'agent.skills.list') return localSkills.listLocalAgentSkills(p.root);
  const read = localSkills.readLocalAgentSkill(p.root, b.id);
  requireThat(read, 'not_found', 'That local Skill is not available.');
  return read;
}

export async function agentActivity(this: ServicePorts, { method, b, p, owners, selection }: ProjectCall): Promise<unknown> {
  owners.need('agent');
  const agent = this.plugins.need('agent');
  if (method === 'agent.activity.read') {
    const capability = await this.bridge.capability(p.root);
    requireThat(
      capability.exitCode === 0 && capability.reply.value?.limits?.activity,
      'unavailable',
      'The project activity Host is unavailable or lacks the selected activity capability. Reconnect observes it without starting or restarting it.',
    );
    return agent.readAgentActivity(
      async (command, args) => {
        const result = await this.bridge.call(p.root, command, 'rho-agent-observe', undefined, args);
        requireThat(
          result.exitCode === 0 && result.reply.ok,
          'unavailable',
          'Activity could not be read. Preserve the original session and reconnect to its Host.',
        );
        return result.reply.value;
      },
      b.streamId,
      b.after,
    );
  }
  if (method === 'agent.activity.outputs') return agent.activityOutputs(p.root, b.directory);
  if (method === 'agent.activity.capture') {
    const files = owners.need('files');
    const capture = {
      restore: files.restore.bind(files),
      captureBytes: files.captureBytes.bind(files),
      validateDeclaration: (declaration: Parameters<typeof files.validateDeclaration>[0]) => {
        requireThat(
          selection!.enabled.includes(declaration.kind === 'table' ? 'tables' : 'media'),
          'unavailable',
          'Enable the output type owner before opening this file.',
        );
        files.validateDeclaration(declaration);
      },
    };
    const maximum = Math.min(files.limits.maxFileBytes, files.limits.maxCsvSnapshotBytes);
    const result = await agent.captureActivityArtifact(
      p.root,
      p.id,
      b.path,
      b.expectedDigest,
      capture,
      owners.tables ? (data, relative) => this.plugins.need('tables').lexicalCsvDeclaration(data, relative, maximum) : undefined,
      maximum,
    );
    await this.emit(p, 'resource.changed', result.id);
    return result;
  }
}
