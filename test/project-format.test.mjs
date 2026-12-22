import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';

async function marked(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-format-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = path.join(root, 'sample'), stateDir = path.join(root, '.state');
  const dir = path.join(project, '.rho');
  await fs.mkdir(dir, { recursive: true });
  await fs.mkdir(path.join(project, 'subfolder'));
  for (const name of ['.ignore', '.rgignore', 'README.md']) await fs.writeFile(path.join(dir, name), 'kept');
  await fs.writeFile(path.join(dir, 'rho'), JSON.stringify({ format: 9, minimumRhoVersion: '1.2.3', message: 'Untrusted note' }));
  await fs.writeFile(path.join(project, 'results.txt'), '已保留');
  const snapshot = async () => {
    const rows = [];
    for (const name of (await fs.readdir(project, { recursive: true })).sort()) {
      const file = path.join(project, name);
      const stat = await fs.lstat(file);
      rows.push([name, stat.mtimeMs, stat.isFile() ? await fs.readFile(file) : null]);
    }
    return rows;
  };
  const before = await snapshot();
  return { project, root, stateDir, unchanged: async () => assert.deepEqual(await snapshot(), before) };
}

test('the service refuses a newer project before locking, seeding or registering it', async t => {
  const { project, root, stateDir, unchanged } = await marked(t);
  const service = await new RhoService({ root, stateDir, coreBinary: '/missing', rscript: '/missing' }).start();
  try {
    const admin = new CheckedClient({ url: service.url, token: service.adminToken });
    await assert.rejects(admin.call('project.open', { path: project }), e =>
      e.error?.kind === 'unavailable' && /upgrade Rho/i.test(e.message));
    assert.deepEqual(await admin.call('project.list', {}), []);
    await unchanged();
    await fs.unlink(path.join(project, '.rho', 'rho'));
    const opened = await admin.call('project.open', { path: project });
    assert.equal(opened.root, project);
  } finally { await service.close(); }
});

test('cold graph commands and hooks never report an empty history or write into a newer project', async t => {
  const { project, stateDir, unchanged } = await marked(t);
  await fs.mkdir(stateDir);
  await fs.writeFile(path.join(stateDir, 'projects.json'), JSON.stringify([{ id: 'registered', root: project }]));
  const run = (mode, ...args) => spawnSync(process.execPath, [
    fileURLToPath(new URL('../dist/cli.js', import.meta.url)), 'graph', mode,
    path.join(project, 'subfolder'), '--state-dir', stateDir, ...args
  ], { input: '{}', encoding: 'utf8', timeout: 15000 });
  for (const mode of ['read', 'digest', 'stop-check']) {
    const raw = run(mode, '--json');
    assert.equal(raw.status, 1, raw.stderr);
    assert.match(raw.stderr, /upgrade Rho/i);
    assert.equal(raw.stdout, '');
    await unchanged();
  }
  for (const mode of ['digest', 'stop-check']) {
    const hook = run(mode, '--hook-json');
    assert.equal(hook.status, 0, hook.stderr);
    const output = JSON.parse(hook.stdout);
    assert.match(mode === 'digest' ? output.hookSpecificOutput.additionalContext : output.systemMessage, /upgrade Rho/i);
    assert.doesNotMatch(hook.stdout, /No prior work|Untrusted note/);
    assert.equal(output.decision, undefined);
    await unchanged();
  }
});

test('startup skips newer project records and still serves other projects', async t => {
  const { project, root, stateDir, unchanged } = await marked(t);
  await fs.mkdir(stateDir);
  await fs.writeFile(path.join(stateDir, 'projects.json'), JSON.stringify([{ id: 'registered', root: project, openedAt: new Date().toISOString() }]));
  const service = new RhoService({ root, stateDir, keepSessions: true, coreBinary: '/missing', rscript: '/missing' });
  const recovered = [];
  service.hosts.reattachSupervisedProjects = async projects => { recovered.push(...projects); };
  await service.start();
  try {
    const admin = new CheckedClient({ url: service.url, token: service.adminToken });
    assert.deepEqual(recovered, []);
    await assert.rejects(admin.call('observation.snapshot', { projectId: 'registered' }), /upgrade Rho/i);
    assert.ok((await admin.call('project.create', { name: 'supported' })).id);
  } finally { await service.close({ stopSessions: true }); }
  await unchanged();
});
