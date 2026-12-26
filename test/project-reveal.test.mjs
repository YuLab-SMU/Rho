import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';

const kind = expected => error => error?.error?.kind === expected;

async function localCall(url, method, body) {
  const response = await fetch(`${url}/api/v2/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: url },
    body: JSON.stringify(body),
  });
  return response.json();
}

test('project.reveal reveals a listed project folder only for the local browser', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-reveal-'));
  const service = await new RhoService({ root, stateDir: path.join(root, 'state'), rscript: 'Rscript' }).start();
  try {
    const revealed = [];
    service.folderPicker.reveal = async folder => { revealed.push(folder); };

    const operator = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await operator.call('project.create', { name: 'alpha' });

    // Operator token and external Agent grants are refused.
    await assert.rejects(operator.call('project.reveal', { projectId: project.id }), kind('unauthorized'));
    const grant = await operator.call('session.grant', { projectId: project.id, externalSessionId: 'agent-reveal-test', methods: ['project.entries'] });
    const agent = new RhoClient({ url: service.url, token: grant.token });
    await assert.rejects(agent.call('project.reveal', { projectId: project.id }), e => ['unauthorized', 'scope'].includes(e?.error?.kind));

    // Paired browser links are refused because project.reveal is local-only.
    const pairing = await operator.call('session.browser.pair', { path: 'alpha' });
    const exchanged = await fetch(`${service.url}/api/browser/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: service.url },
      body: JSON.stringify({ code: pairing.code }),
    });
    const pairedSession = await exchanged.json();
    assert.equal(pairedSession.ok, true);
    const pairedResponse = await fetch(`${service.url}/api/v2/project.reveal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: service.url, authorization: `Bearer ${pairedSession.value.token}` },
      body: JSON.stringify({ projectId: project.id }),
    });
    const pairedJson = await pairedResponse.json();
    assert.equal(pairedJson.ok, false);
    assert.ok(['unauthorized', 'scope'].includes(pairedJson.error.kind));

    // The local browser reveals the canonical project root and nothing else.
    const ok = await localCall(service.url, 'project.reveal', { projectId: project.id });
    assert.equal(ok.ok, true);
    assert.equal(ok.value.revealed, true);
    assert.equal(ok.value.path, project.root);
    assert.deepEqual(revealed, [project.root]);

    // Missing project folders return a clean not_found refusal without calling the OS helper.
    await fs.rm(project.root, { recursive: true, force: true });
    const missing = await localCall(service.url, 'project.reveal', { projectId: project.id });
    assert.equal(missing.ok, false);
    assert.equal(missing.error.kind, 'not_found');
    assert.equal(revealed.length, 1);
  } finally {
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
