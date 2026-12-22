import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';

const expected = JSON.parse(await fs.readFile(new URL('default-grants.json', import.meta.url), 'utf8'));

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-grants-')));
  const config = { root, stateDir: path.join(root, '.state'), coreBinary: '/missing', rscript: '/missing' };
  let service = await new RhoService(config).start();
  t.after(async () => { await service.close(); await fs.rm(root, { recursive: true, force: true }); });
  const admin = new CheckedClient({ url: service.url, token: service.adminToken });
  const { id: projectId } = await admin.call('project.create', { name: 'sample' });
  return {
    service, config, projectId,
    grant: (externalSessionId, methods) => admin.call('session.grant', { projectId, externalSessionId, methods }),
    async restart() { service = await new RhoService(config).start(); return service; }
  };
}

test('default Agent, local browser and paired browser keep their reviewed method sets', async t => {
  const { service, grant } = await fixture(t);
  const agent = await grant('reader');
  const local = service.state.principals.find(p => p.id === 'browser:local');
  const paired = await service.browser.pair((await service.browser.createPairing()).code);
  assert.deepEqual([...agent.methods].sort(), expected.agent);
  assert.deepEqual([...local.methods].sort(), expected.local);
  assert.deepEqual([...paired.methods].sort(), expected.paired);
});

test('a large explicit grant stays scoped across restart, including an older unmarked grant', async t => {
  const { grant, config, service, restart } = await fixture(t);
  const selected = [...expected.agent.slice(0, 62), 'observation.snapshot', 'project.entries'];
  const current = await grant('current', selected);
  const older = await grant('legacy', selected);
  await service.close();
  const file = path.join(config.stateDir, 'principals.json');
  const principals = JSON.parse(await fs.readFile(file, 'utf8'));
  delete principals.find(p => p.label === 'legacy').defaultGrant;
  await fs.writeFile(file, JSON.stringify(principals));
  const next = await restart();
  for (const original of [current, older]) {
    const connection = JSON.parse(await fs.readFile(original.connectionFile, 'utf8'));
    const principal = next.state.principals.find(p => p.label === original.externalSessionId);
    assert.deepEqual([...principal.methods].sort(), [...original.methods].sort());
    assert.deepEqual([...connection.methods].sort(), [...original.methods].sort());
  }
});

test('unclassified methods are closed and the grant schema matches issuance', async () => {
  const { agentAccess, isLegacyDefault } = await import('../dist/agent-access.js');
  const { operations } = await import('../dist/protocol.js');
  assert.equal(agentAccess('future.method'), 'never');
  assert.equal(agentAccess('constructor'), 'never');
  const allowed = Object.keys(operations).filter(m => agentAccess(m) !== 'never').sort();
  assert.deepEqual(operations['session.grant'].properties.methods.items.enum, allowed);
  assert.deepEqual(allowed.filter(m => agentAccess(m) === 'explicit'), [
    'agent.activity.capture', 'agent.activity.outputs', 'agent.activity.read', 'annotation.decide', 'binding.activity.append',
    'evidence.export', 'evidence.preview', 'feedback.submit', 'notes.merge', 'protocol.describe', 'requirements.prepare',
    'task.map.respond', 'view.observations.read', 'view.observe', 'workspace.enhance', 'workspace.observe', 'workspace.restore'
  ]);
  const old = expected.agent.filter(m => !['annotation.delete', 'annotation.update', 'graph.digest', 'notes.append', 'notes.branches',
    'notes.propose', 'project.paths', 'skill.list', 'skill.read', 'visual.read', 'workspace.preview.clear', 'workspace.preview.set'].includes(m));
  assert.equal(isLegacyDefault(old.reverse()), true);
  assert.equal(isLegacyDefault(old.filter(m => m !== 'kernel.run')), false);
  assert.equal(isLegacyDefault(expected.agent.filter(m => m !== 'document.save')), false);
});
