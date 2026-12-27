import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { BrowserClient } from '../dist/browser.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

const python = process.env.RHO_PYTHON ?? 'python3';
const pySkip = spawnSync(python, ['-c', 'import matplotlib, numpy, pandas']).status === 0
  ? false : 'Python with matplotlib, numpy and pandas is not available';

test('Chrome pins the displayed figure revision so Ask after a byte-identical overwrite saves against the first run and survives restart', { skip: pySkip, timeout: 120000 }, async t => {
  const root = await fs.mkdtemp(path.join(process.platform === 'win32' ? tmpdir() : '/tmp', 'rho-fig-rev-app-'));
  await fs.mkdir(path.join(root, 'work'));
  const cfg = { root, stateDir: path.join(root, '.service'), rscript: '/missing', coreBinary: '/missing', python, example: false, keepSessions: false };
  let service = await new RhoService(cfg).start();
  let browser;
  t.after(async () => {
    await browser?.close();
    await service?.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true });
  });

  const operator = new RhoClient({ url: service.url, token: service.adminToken });
  const project = await operator.call('project.open', { path: 'work' });
  const projectId = project.id;
  const person = new BrowserClient({ url: service.url });
  const call = (method, input = {}) => person.call(method, { projectId, ...input });

  // Run 1: write chart.png backed by First-1 (T0001).
  const run1 = await call('kernel.run', {
    language: 'python', changeId: 'run-1', waitMs: 60000,
    code: `import pandas as pd, matplotlib.pyplot as plt
df = pd.DataFrame({'trip_id': ['First-1', 'First-2', 'First-3'], 'x': [1, 2, 3], 'y': [10, 20, 30]})
fig, ax = plt.subplots(figsize=(5, 3.5))
ax.scatter(df['x'], df['y'], s=120)
fig.savefig('chart.png', dpi=100)
plt.close(fig)`,
  });
  assert.equal(run1.cell.state, 'done', JSON.stringify(run1.cell.outputs));
  const saved1 = run1.cell.saved?.[0];
  assert.ok(saved1?.figure, JSON.stringify(run1.cell));

  const read1 = await call('figure.read', { path: 'chart.png' });
  const rev1 = read1.figure.revision;
  assert.match(rev1, /^fr-[a-f0-9]{32}$/);

  const resource = await operator.call('resource.register', {
    projectId,
    expectedDigest: saved1.sha256,
    declaration: { kind: 'media', path: 'chart.png', format: { mimeType: 'image/png' } },
  });
  const { catalog } = await call('observation.snapshot');
  const media = catalog.components.find(c => c.id === 'rho.media');
  await call('composition.apply', {
    compositionId: 'workspace', changeId: 'open-chart', expectedVersion: 0,
    operations: [{ op: 'replace', rootId: 'group', nodes: [
      { id: 'group', kind: 'group', children: ['v-chart'] },
      { id: 'v-chart', kind: 'view', component: media.id, version: media.version,
        props: { title: 'chart.png' }, bindings: { data: { id: resource.id, version: resource.version } } },
    ] }],
  });

  ({ browser } = await launchCaptureBrowser());
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  await page.goto(service.url + '/#project=' + projectId + '&page=studio&workspace=workspace&panel=none');
  await page.locator('[data-rho-figure-state="ready"]').waitFor({ timeout: 20000 });

  // Run 2 overwrites chart.png with byte-identical PNG pixels, backed by Second-1.
  const run2 = await call('kernel.run', {
    language: 'python', changeId: 'run-2', waitMs: 60000,
    code: `df = pd.DataFrame({'trip_id': ['Second-1', 'Second-2', 'Second-3'], 'x': [1, 2, 3], 'y': [10, 20, 30]})
fig, ax = plt.subplots(figsize=(5, 3.5))
ax.scatter(df['x'], df['y'], s=120)
fig.savefig('chart.png', dpi=100)
plt.close(fig)`,
  });
  assert.equal(run2.cell.state, 'done', JSON.stringify(run2.cell.outputs));
  assert.equal(run2.cell.saved?.[0]?.sha256, saved1.sha256, 'both PNGs are byte-identical');
  const read2 = await call('figure.read', { path: 'chart.png' });
  const rev2 = read2.figure.revision;
  assert.notEqual(rev2, rev1, 'second run receives a distinct figure revision');

  // Click the first plotted point in the still-open Run 1 Chrome view and click Ask the Agent.
  await page.locator('[data-rho]').first().click();
  await page.getByText('1 point selected', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Ask the Agent', exact: true }).click();
  // Wait for the selection to be persisted in SQLite metadata.
  let rev1Sels = [];
  for (let i = 0; i < 60 && !rev1Sels.length; i++) {
    rev1Sels = (await call('figure.read', { revision: rev1, form: 'selections' })).selections;
    if (!rev1Sels.length) await new Promise(r => setTimeout(r, 50));
  }
  const rev2Sels = (await call('figure.read', { revision: rev2, form: 'selections' })).selections;
  assert.equal(rev1Sels.length, 1, 'Ask saved the selection on the displayed Run 1 revision');
  assert.equal(rev2Sels.length, 0, 'Ask must NOT attach the stale view click to Run 2');
  assert.equal(rev1Sels[0].cellId, run1.cell.cellId);
  assert.equal(rev1Sels[0].revision, rev1);
  const picked = await call('figure.read', { revision: rev1, selection: rev1Sels[0].selectionId });
  assert.equal(picked.rows[0].key.value, 'First-1');

  await browser.close();
  browser = undefined;

  // Verify SQLite-backed revision descriptor and selection survive full service restart.
  await service.close({ stopSessions: true });
  service = await new RhoService(cfg).start();
  const grantFile = path.join(root, 'agent.json');
  await service.agentConnection(projectId, 'reader', grantFile, undefined, undefined, 'layered-business');
  const agent = new RhoClient(JSON.parse(await fs.readFile(grantFile, 'utf8')));
  const afterRestart = await agent.call('figure.read', { projectId, revision: rev1, selection: rev1Sels[0].selectionId });
  assert.equal(afterRestart.figure.cellId, run1.cell.cellId);
  assert.equal(afterRestart.rows[0].key.value, 'First-1');
});

test('Chrome keeps an interactive figure readable after 2-cell kernel eviction and service restart', { skip: pySkip, timeout: 120000 }, async t => {
  const root = await fs.mkdtemp(path.join(process.platform === 'win32' ? tmpdir() : '/tmp', 'rho-fig-evict-app-'));
  await fs.mkdir(path.join(root, 'work'));
  const cfg = { root, stateDir: path.join(root, '.service'), rscript: '/missing', coreBinary: '/missing', python, example: false, keepSessions: false, kernel: { maxCells: 2 } };
  let service = await new RhoService(cfg).start();
  let browser;
  t.after(async () => {
    await browser?.close();
    await service?.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true });
  });

  const operator = new RhoClient({ url: service.url, token: service.adminToken });
  const project = await operator.call('project.open', { path: 'work' });
  const projectId = project.id;
  const person = new BrowserClient({ url: service.url });
  const call = (method, input = {}) => person.call(method, { projectId, ...input });

  const c1 = await call('kernel.run', {
    language: 'python', changeId: 'evict-1', waitMs: 60000,
    code: `import pandas as pd, matplotlib.pyplot as plt
df = pd.DataFrame({'trip_id': ['Keep-1', 'Keep-2', 'Keep-3'], 'x': [1, 2, 3], 'y': [10, 20, 30]})
fig, ax = plt.subplots(figsize=(5, 3.5))
ax.scatter(df['x'], df['y'], s=120)
fig.savefig('evict.png', dpi=100)
plt.close(fig)`,
  });
  assert.equal(c1.cell.state, 'done');
  const saved = c1.cell.saved?.[0];
  const r1 = await call('figure.read', { path: 'evict.png' });
  assert.equal(r1.figure.retained, true);
  const sel = await call('figure.select', { revision: r1.figure.revision, marks: ['0.0'], note: 'Before eviction', changeId: 'before-evict' });

  // Evict cell 1 from Kernel history (maxCells = 2).
  await call('kernel.run', { language: 'python', changeId: 'evict-2', waitMs: 60000, code: 'a = 1' });
  await call('kernel.run', { language: 'python', changeId: 'evict-3', waitMs: 60000, code: 'b = 2' });
  assert.equal((await call('kernel.read')).cells.some(c => c.cellId === c1.cell.cellId), false);

  const resource = await operator.call('resource.register', {
    projectId,
    expectedDigest: saved.sha256,
    declaration: { kind: 'media', path: 'evict.png', format: { mimeType: 'image/png' } },
  });
  const { catalog } = await call('observation.snapshot');
  const media = catalog.components.find(c => c.id === 'rho.media');
  await call('composition.apply', {
    compositionId: 'workspace', changeId: 'open-evict', expectedVersion: 0,
    operations: [{ op: 'replace', rootId: 'group', nodes: [
      { id: 'group', kind: 'group', children: ['v-evict'] },
      { id: 'v-evict', kind: 'view', component: media.id, version: media.version,
        props: { title: 'evict.png' }, bindings: { data: { id: resource.id, version: resource.version } } },
    ] }],
  });

  // Restart service so Kernel is completely cold and cell 1 is evicted.
  await service.close({ stopSessions: true });
  service = await new RhoService(cfg).start();
  const coldPerson = new BrowserClient({ url: service.url });
  const probe = await coldPerson.call('figure.read', { projectId, path: 'evict.png', form: 'probe' });
  assert.equal(probe.found, true);
  assert.equal(probe.figure.revision, r1.figure.revision);

  ({ browser } = await launchCaptureBrowser());
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  await page.goto(service.url + '/#project=' + projectId + '&page=studio&workspace=workspace&panel=none');
  await page.locator('[data-rho-figure-state="ready"]').waitFor({ timeout: 20000 });
  await page.locator('[data-rho]').first().click();
  await page.getByText('1 point selected', { exact: true }).waitFor();

  const checkSel = await coldPerson.call('figure.read', { projectId, revision: r1.figure.revision, selection: sel.selection.selectionId });
  assert.equal(checkSel.rows[0].key.value, 'Keep-1');
});
