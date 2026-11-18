import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';

test('layered discovery delivers the application Skill for each operation family', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-skill-routing-'));
  const service = await new RhoService({ root, stateDir: path.join(root, 'state'), coreBinary: '/missing', rscript: '/missing' }).start();
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await admin.call('project.create', { name: 'skill-routing' });
    const file = path.join(root, 'agent.json');
    await service.agentConnection(project.id, 'skill-routing', file, undefined, undefined, 'layered-business');
    const agent = await RhoClient.fromFile(file);
    const families = [
      ['composition.apply', 'rho.studio-layout', 'rho'],
      ['project.entries', 'rho.person-files', 'rho'],
      ['task.map.declare', 'rho.task-map', 'rho'],
      ['kernel.run', 'rho.analysis-run', 'kernel'],
    ];
    for (const [method, expected, owner] of families) {
      const index = await agent.call('capability.index', { projectId: project.id, role: 'business', query: { owner, after: 0, cursor: null, limit: 100, maxBytes: 65536 } });
      assert.ok(index.entries.some(entry => entry.id === method), `${method} is indexed`);
      const resolved = await agent.call('capability.resolve', { projectId: project.id, catalogRef: index.catalogRef, selected: [method], knownRefs: [], cursor: null, maxBytes: 65536 });
      const skills = resolved.items.filter(item => item.kind === 'skill').map(item => item.content);
      const skill = skills.find(item => item.id === expected);
      assert.ok(skill, `${method} resolves ${expected}`);
      assert.equal(skill.owner, 'rho');
      assert.equal(skill.kind, 'operation');
      assert.equal(skill.mutable, false);
      if (owner === 'kernel') assert.equal(skills.find(item => item.id === 'kernel.session')?.owner, 'kernel');
    }
  } finally {
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
