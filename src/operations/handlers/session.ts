import * as fs from 'node:fs/promises';
import path from 'node:path';
import { confined, digest, requireThat } from '@rho-workspace/plugin-contracts';
import { localBrowserId } from '../../browser-access.js';
import { addToAgent, connectionInstructions, connectLimits, mcpCommand, mcpName, outsideLabel, type OutsideAgent } from '../../agent-connect.js';
import { captureGrantBaseline } from '../../grant-baselines.js';
import { syncWorkspaceReviewIndex } from '../../review-index.js';
import { type ServicePorts, type ProjectCall, type ServiceCall } from '../context.js';

async function syncReviewIndexForExternalGrant(p: ProjectCall['p'], owners: ProjectCall['owners'], methods?: readonly string[]): Promise<void> {
  if (Array.isArray(methods) && !methods.includes('annotation.read') && !methods.includes('graph.read')) return;
  const annOwner = owners?.annotations ?? null;
  if (!annOwner || typeof annOwner.state !== 'function') return;
  const [threads, resources, documents] = await Promise.all([
    annOwner.state().catch(() => []),
    typeof owners.retainedResources === 'function'
      ? owners.retainedResources().then(rs => rs.map(r => ({
        id: r.id,
        version: r.version,
        path: (r.provenance as { originalPath?: string } | undefined)?.originalPath ?? r.path ?? null,
      }))).catch(() => [])
      : Promise.resolve([]),
    typeof owners.documentSummaries === 'function' ? owners.documentSummaries().catch(() => []) : Promise.resolve([]),
  ]);
  await syncWorkspaceReviewIndex({
    projectRoot: p.root,
    isManagedWorkspace: Boolean(p.workspace),
    hasExternalParticipant: true,
    threads,
    resources,
    documents,
  }).catch(() => {});
}

export async function pairBrowser(this: ServicePorts, { method, principal, b }: ServiceCall): Promise<unknown> {
  requireThat(principal.id === 'operator', 'unauthorized', 'Only the local operator may pair or revoke browser sessions.');
  if (method === 'session.browser.pair')
    return this.serial('browser:sessions', async () => this.browser.createPairing(await confined(this.state.root, b.path ?? '.')));
  const result = await this.serial('browser:sessions', () => this.state.revokeBrowser(b.sessionId));
  for (const s of this.subscribers) if (s.principal === b.sessionId) s.response.end('event: session.invalid\ndata: {}\n\n');
  return result;
}

export async function sessionInstructions(this: ServicePorts, { principal, p }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId || principal.id === 'operator',
    'unauthorized',
    'Only the person at this machine can read Agent setup instructions.',
  );
  return connectionInstructions(p, this.state.directory);
}

export async function sessionGrant(this: ServicePorts, { method, principal, b, p, owners }: ProjectCall): Promise<unknown> {
  requireThat(principal.id === 'operator', 'unauthorized', 'Only the local operator may provision a project-scoped session.');
  const file = path.join(this.state.directory, 'agent-' + digest(p.id + ':' + b.externalSessionId) + '.json');
  const principalId = 'agent:' + digest(p.id + ':' + b.externalSessionId).slice(0, 32);
  await syncReviewIndexForExternalGrant(p, owners, b.methods);
  await captureGrantBaseline(p.root, principalId);
  const connection = await this.agentConnection(p.id, b.externalSessionId, file, b.methods, undefined, b.profile);
  await this.emit(p, 'activity.changed', method);
  return {
    profile: connection.profile,
    connectionFile: file,
    projectId: p.id,
    methods: connection.methods,
    transport: 'stdio-mcp',
    externalSessionId: b.externalSessionId,
  };
}

export async function sessionConnect(this: ServicePorts, { method, principal, b, p, owners }: ProjectCall): Promise<unknown> {
  requireThat(
    principal.id === localBrowserId || principal.id === 'operator',
    'unauthorized',
    'Only the person at this machine can add Rho to their own Agent.',
  );
  const agent = b.agent as OutsideAgent,
    file = path.join(this.state.directory, 'agent-' + digest(p.id + ':' + agent) + '.json');
  const id = 'agent:' + digest(p.id + ':' + agent).slice(0, 32),
    existing = this.state.principals.find((x) => x.id === id);
  await syncReviewIndexForExternalGrant(p, owners);
  if (!existing) await captureGrantBaseline(p.root, id);
  // A grant is kept while its connection still reaches this service with its token; otherwise
  // it is replaced, and a replacement the Agent then refuses is removed again.
  const connection = await fs.readFile(file, 'utf8').then(
    (text) => JSON.parse(text),
    () => null,
  );
  const kept =
    !!existing &&
    !(existing.expiresAt && Date.parse(existing.expiresAt) <= Date.now()) &&
    connection?.url === this.url &&
    typeof connection?.token === 'string' &&
    digest(connection.token) === existing.tokenHash;
  // Refresh default methods in place (preserving the existing token when valid) so reconnecting
  // after a Rho upgrade immediately surfaces new capabilities such as graph.read and skill.list.
  const methods = (await this.agentConnection(p.id, agent, file, undefined, undefined, 'layered-business', { label: outsideLabel[agent] }))
    .methods.length;
  const binary =
    agent === 'codex' ? (this.config.codex ?? process.env.RHO_CODEX ?? 'codex') : (this.config.claude ?? process.env.RHO_CLAUDE ?? 'claude');
  const added = await addToAgent(agent, binary, p.root, mcpName(p.root), mcpCommand(file), { ...connectLimits, ...this.config.connect }).catch(
    async (error) => {
      if (!kept) {
        await this.state.removePrincipal(id);
        await fs.rm(file, { force: true });
        await this.emit(p, 'activity.changed', method);
      }
      throw error;
    },
  );
  await this.state.markAdded(id, added);
  await this.emit(p, 'activity.changed', method);
  return { principal: id, label: outsideLabel[agent], methods, granted: !kept, added };
}
