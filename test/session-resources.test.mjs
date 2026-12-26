import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BrowserClient } from '../dist/browser.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoClient } from '../dist/client.js';
import { RhoService } from '../dist/server.js';

test('Sessions separates runner, Slurm node and job facts and retains the last sample on failure', { skip: process.platform === 'win32' }, async t => {
  const root = await fs.mkdtemp('/tmp/rho-resource-');
  const ssh = path.join(root, 'ssh'), probe = path.join(root, 'sample');
  const service = new RhoService({ root, stateDir: path.join(root, '.service'), example: false, ssh, keepSessions: false });
  let browser;
  t.after(async () => {
    await browser?.close();
    if (service.server.listening) await service.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(root, 'project'));
  // The command starts a real runner. Substitute the cluster response at the SSH boundary.
  await fs.writeFile(ssh, `#!/bin/sh
while [ "$1" != "--" ]; do shift; done
shift 2
case "$1" in
  "python3 -I - "*) cat >/dev/null; test -f "${probe}" || exit 3; cat "${probe}" ;;
  *) HOME="${root}" exec sh -c "$1" ;;
esac
`, { mode: 0o755 });
  await service.start();
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const person = new BrowserClient({ url: service.url });
  const { id: projectId } = await admin.call('project.open', { path: 'project' });
  const call = (method, args = {}) => person.call(method, { projectId, ...args });
  await assert.rejects(service.agentConnection(projectId, 'reader', path.join(root, 'reader.json'), ['kernel.session.resources']), /operator-only/);
  await assert.rejects(call('kernel.session.resources', { sessionId: 's-1111111111111111' }), /no live remote process/);
  assert.equal((await call('kernel.read')).sessions.length, 0);
  await call('kernel.place.set', { place: { placeId: 'lab', label: 'Research', via: 'ssh', destination: 'lab', folder: root } });
  const { session } = await call('kernel.run', { place: 'lab', language: 'python', code: 'v = 34', changeId: 'start', waitMs: 30000 });
  assert.equal(session.state, 'idle');
  const sample = details => fs.writeFile(probe, 'RHO_RESOURCES ' + JSON.stringify({ cpuPercent: 110, cpuSeconds: 31, rssBytes: 314572800, threads: 4,
    nodeState: 'MIXED', nodeCpuAlloc: '12', nodeCpuTotal: '64', nodeMemAlloc: '16384', nodeMemTotal: '131072', ...details }));
  await sample({ slurm: 'job', jobId: '423', jobState: 'RUNNING', partition: 'compute', nodes: 'compute-[01,02]', requested: 'cpu=2,mem=8G', allocated: 'cpu=4,mem=8G,gres/gpu=1',
    elapsed: '00:20:12', timeLimit: '02:00:00', steps: '423.0 · avg CPU 00:02 · max RSS 301M' });
  const nodes = [{ id: 'group', kind: 'group', children: ['sessions', 'servers', 'console'] },
    { id: 'console', kind: 'view', component: 'rho.notebook', version: '1', props: { title: 'Notebook', form: 'console' }, bindings: {} },
    { id: 'sessions', kind: 'view', component: 'rho.sessions', version: '1', props: { title: 'Sessions' }, bindings: {} },
    { id: 'servers', kind: 'view', component: 'rho.servers', version: '1', props: { title: 'Servers' }, bindings: {} }];
  await admin.call('composition.apply', { projectId, compositionId: 'workspace', expectedVersion: 0, changeId: 'open', operations: [{ op: 'replace', rootId: 'group', nodes }] });
  try { ({ browser } = await launchCaptureBrowser()); } catch { return t.skip('Local Chrome unavailable'); }
  const page = await browser.newPage({ viewport: { width: 390, height: 940 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  await page.goto(service.url + '/#project=' + projectId + '&page=studio&workspace=workspace&panel=none');
  await page.getByRole('tab', { name: 'Sessions' }).click();
  const panel = page.getByRole('region', { name: 'Remote resources' });
  await panel.getByText('Job 423').waitFor();
  const text = await panel.innerText();
  for (const fact of ['110%', '300.0 MiB', 'compute-[01,02]', 'cpu=2,mem=8G', 'cpu=4,mem=8G,gres/gpu=1', 'max RSS 301M', 'MIXED', '12 / 64']) assert.ok(text.includes(fact), fact);
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const clock = panel.locator('dt:has-text("Remaining") + dd strong');
  const remaining = await clock.innerText();
  assert.match(remaining, /^01:39:\d{2}$/);
  await page.waitForFunction(([el, initial]) => el.textContent < initial, [await clock.elementHandle(), remaining]);
  const refresh = panel.getByRole('button', { name: 'Refresh remote resources' });
  await fs.rm(probe);
  await refresh.click();
  await panel.getByText(/Could not verify/).waitFor();
  assert.match(await panel.innerText(), /Last sample/);
  await sample({ slurm: 'not-detected' });
  await refresh.click();
  await panel.getByText('No Slurm allocation detected').waitFor();
  assert.doesNotMatch(await panel.innerText(), /Job 423|Could not verify/);
  assert.equal((await call('kernel.read')).cells.length, 1);
  const agent = new RhoClient(await service.agentConnection(projectId, 'worker', path.join(root, 'worker.json'), ['kernel.place.set', 'kernel.run']));
  const place = { placeId: 'lab', destination: 'lab', folder: root, via: 'ssh' };
  await assert.rejects(agent.call('kernel.place.set', { projectId, place: { ...place, slurm: null } }), /chooses Slurm/);
  // The second caller's refusal inserts the activity bar above the narrow tabs.
  // Check the browser received it before pressing a tab that moves with the bar.
  const activity = page.getByRole('region', { name: 'Active Agents in Studio' });
  await activity.getByText('1 refused', { exact: true }).waitFor();
  const servers = page.getByRole('tab', { name: 'Servers' });
  await servers.click();
  await page.getByRole('tab', { name: 'Servers', selected: true }).waitFor();
  const research = page.locator('.sv-place').filter({ has: page.getByText('Research', { exact: true }) });
  await research.getByRole('button', { name: 'Edit', exact: true }).click();
  assert.equal(await servers.getAttribute('aria-selected'), 'true');
  await page.getByLabel('New R and Python sessions').selectOption('slurm');
  const partition = page.getByLabel('Partition');
  await partition.fill('bad input');
  await page.getByRole('button', { name: 'Save and check' }).click();
  assert.equal((await call('kernel.places')).places[0].slurm, undefined);
  await partition.fill('fast_cpu');
  await page.getByLabel('CPUs', { exact: true }).fill('2');
  await page.getByLabel('RAM (MiB)').fill('4096');
  await page.getByLabel('Time (min)').fill('60');
  await page.getByRole('button', { name: 'Save and check' }).click();
  await page.getByText(/fast_cpu · 2 CPUs · 4 GiB · 60 min/).first().waitFor();
  assert.deepEqual((await call('kernel.places')).places[0].slurm, { partition: 'fast_cpu', cpus: 2, memoryMiB: 4096, minutes: 60 });
  await page.getByRole('tab', { name: 'Sessions' }).click();
  await page.getByText(/New cells blocked/).waitFor();
  await assert.rejects(agent.call('kernel.run', { projectId, language: 'python', code: 'print(v)', changeId: 'unsafe' }), /login host/);
  assert.equal((await call('kernel.read')).cells.length, 1);
  // A Console toolbar lives in a clipped header in both Studio arrangements.
  await page.getByRole('tab', { name: 'Notebook' }).click();
  for (const width of [390, 1050]) {
    if (width === 1050) {
      await page.setViewportSize({ width, height: 720 });
      await page.getByRole('button', { name: 'Studio layout', exact: true }).click();
      await page.getByRole('menuitemradio', { name: /^Timeline/ }).click();
    }
    const trigger = page.locator('.nbc-bar-lead .sv-chip > button:visible');
    await trigger.click();
    const menu = page.getByRole('dialog', { name: 'Where Python runs' });
    const local = menu.getByRole('button', { name: 'This machine' });
    await local.waitFor();
    await local.click({ trial: true });
    await menu.getByRole('button', { name: 'Research', exact: true }).click({ trial: true });
    const rect = await menu.boundingBox();
    assert.ok(rect.x >= 0 && rect.x + rect.width <= width && rect.y >= 0 && rect.y + rect.height <= page.viewportSize().height);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert.ok(await trigger.evaluate(el => document.activeElement === el));
  }
  await call('kernel.stop', { sessionId: session.sessionId, save: false });
  await assert.rejects(call('kernel.session.resources', { sessionId: session.sessionId }), /no live remote process/);
});
