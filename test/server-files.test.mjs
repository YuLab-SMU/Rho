import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

// A real project, renderer and runner with only the remote boundary replaced.
// The shim runs the same bounded folder and file commands in a disposable local folder.
test('Servers, Sources and Files share one browser and protect local changes', { skip: process.platform === 'win32' }, async t => {
  const root = await fs.mkdtemp('/tmp/rho-files-');
  const folder = path.join(root, 'Lab project'), project = path.join(root, 'project');
  const executable = path.join(root, 'hoploom');
  const log = path.join(root, 'calls');
  const hold = path.join(root, 'hold'), offline = path.join(root, 'offline');
  const service = new RhoService({ root, stateDir: path.join(root, '.service'), example: false, rscript: '/missing', hoploom: executable, ssh: '/missing' });
  let browser;
  t.after(async () => {
    await fs.rm(hold, { force: true });
    await browser?.close();
    if (service.server.listening) await service.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(project);
  await fs.mkdir(path.join(folder, 'data'), { recursive: true });
  const name = '测量 results.csv', remote = path.join(folder, 'data', name);
  await fs.writeFile(remote, 'date,total\nMon,1\n');
  await fs.symlink(root, path.join(folder, 'outside'));
  await fs.writeFile(executable, `#!/bin/sh
case "$1" in
  --version) echo 'hoploom 0.12.1' ;;
  server) echo '[{"alias":"Lab","tags":["research"]},{"alias":"Other"}]' ;;
  skill) echo '[]' ;;
  exec)
    test "$2" = Lab || exit 2
    echo exec >> "${log}"
    while test -f "${hold}"; do sleep 0.05; done
    if test -f "${offline}"; then echo "Server unavailable" >&2; exit 1; fi
    while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done
    shift
    exec "$@" ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 });
  await service.start();
  const client = new RhoClient({ url: service.url, token: service.adminToken });
  const { id: projectId } = await client.call('project.open', { path: 'project' });
  const call = (method, args = {}) => client.call(method, { projectId, ...args });
  const place = { placeId: 'lab', label: 'Research', destination: 'Lab', folder };
  const data = await call('kernel.place.set', { place, use: { r: 'lab' } });
  assert.equal(data.places[0].via, 'hoploom');
  assert.equal((await call('kernel.servers')).tool.version, '0.12.1');
  assert.equal((await call('project.paths')).remotePlaces[0].via, 'hoploom');
  const nodes = [
    { id: 'layout', kind: 'group', children: ['servers'] },
    { id: 'servers', kind: 'view', component: 'rho.servers', version: '1', bindings: {}, props: { title: 'Servers' } },
  ];
  await call('composition.apply', { compositionId: 'workspace', expectedVersion: 0, changeId: 'open', operations: [{ op: 'replace', rootId: 'layout', nodes }] });
  try { ({ browser } = await launchCaptureBrowser()); } catch { return t.skip('Local Chrome unavailable'); }
  const page = await browser.newPage({ viewport: { width: 1320, height: 790 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(9000);
  await page.goto(service.url + '/#project=' + projectId + '&page=studio&workspace=workspace&panel=none');
  const button = name => page.getByRole('button', { name, exact: true });
  const row = text => page.locator('.sv-entry').filter({ hasText: text });
  const location = page.getByLabel('File location', { exact: true });
  const files = page.getByRole('region', { name: 'Files on Research' });
  await page.getByText('Hoploom 0.12.1').waitFor();
  await button('Add a server').click();
  await page.getByPlaceholder('Find a host or tag').fill('research');
  assert.equal(await page.locator('.sv-managed button').count(), 1);
  await page.locator('.sv-managed button').click();
  await button('Cancel').click();
  assert.deepEqual((await call('kernel.places')).use, { r: 'lab', python: 'local' });
  const agent = new RhoClient(await service.agentConnection(projectId, 'docs', path.join(root, 'docs.json'), ['document.open', 'document.save']));
  await assert.rejects(service.agentConnection(projectId, 'reader', path.join(root, 'reader.json'), ['kernel.place.connection']), /operator-only/);
  const server = { placeId: 'lab', via: 'hoploom', destination: 'Lab', folder };
  await assert.rejects(agent.call('document.open', { projectId, server, path: 'data/' + name }), /cannot open server files/);
  await assert.rejects(fs.stat(log), { code: 'ENOENT' });
  // Browsing the sidebar can recover from a failed read without importing the file.
  const tree = page.locator('#nav-server-lab');
  await fs.writeFile(offline, '');
  await button('List files on Research').press('Enter');
  const failure = tree.getByRole('alert');
  await failure.filter({ hasText: 'Server unavailable' }).waitFor();
  await fs.rm(offline);
  await failure.getByRole('button').click();
  await tree.locator('.nav-folder-toggle').filter({ hasText: 'data' }).press('Space');
  await tree.getByRole('button', { name, exact: true }).waitFor();
  if (process.env.RHO_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.RHO_SCREENSHOT_DIR, 'remote-tree.png') });
  await button('Hide files on Research').click();
  await assert.rejects(fs.stat(path.join(project, 'remote')), { code: 'ENOENT' });
  assert.equal(await fs.readFile(remote, 'utf8'), 'date,total\nMon,1\n');
  await button('Open in Files').click();
  await row('data').waitFor();
  assert.equal(await location.inputValue(), 'lab');
  await row('outside').click();
  await files.getByRole('alert').filter({ hasText: 'outside' }).waitFor();
  await files.locator('.sv-crumbs button').first().click();
  await files.locator('header button:enabled').waitFor();
  await row('data').click();
  const filter = page.getByLabel('Filter remote folder');
  await row(name).waitFor();
  // Hold the transport until we've actually seen both previous listings.
  // Returning to a pending parent must share the read, not restart it.
  const up = files.locator('.sv-crumbs button').first();
  const countCalls = async () => (await fs.readFile(log, 'utf8')).trim().split('\n').length;
  const before = await countCalls();
  await fs.writeFile(hold, '');
  await fs.writeFile(path.join(folder, 'new.R'), 'x <- 1');
  await up.click();
  await row('data').waitFor();
  assert.equal(await row('new.R').count(), 0);
  assert.equal(await files.getByText(/Reading Research/).count(), 0);
  await row('data').click();
  await row(name).waitFor();
  // Wait for both reads to reach the shim even on a busy CI machine.
  const until = Date.now() + 5000;
  while (await countCalls() < before + 2 && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(await countCalls() - before, 2);
  await up.click();
  await row('data').waitFor();
  await fs.rm(hold);
  await row('new.R').waitFor();
  assert.equal(await countCalls() - before, 2);
  await fs.writeFile(offline, '');
  await button('Refresh remote folder').click();
  await files.getByRole('alert').filter({ hasText: 'Server unavailable' }).waitFor();
  assert.equal(await row('new.R').count(), 0);
  await fs.rm(offline);
  await button('Try again').click();
  await row('new.R').waitFor();
  // Opt in explicitly. A browser reload renews the connection before Files
  // is selected, without reading the server's directory or starting a session.
  const keep = page.getByRole('checkbox', { name: 'Keep connected' });
  const ready = page.locator('.files-connection').getByText('Ready');
  await keep.check();
  await ready.waitFor();
  const connectedCalls = await countCalls();
  const renewed = page.waitForResponse(response => response.url().endsWith('/kernel.place.connection') && response.ok());
  await page.reload();
  await renewed;
  await button('Open in Files').click();
  await ready.waitFor();
  await row('new.R').waitFor();
  await row('data').click();
  await row(name).waitFor();
  await filter.fill('absent');
  await page.getByText('No matching names.').waitFor();
  await filter.fill('测量');
  const local = path.join(project, 'remote/lab/data', name);
  // The file name opens its remote text. Download remains an explicit, separate action.
  await row(name).click();
  const editor = page.locator('.rho-doc-editor .cm-content');
  await editor.waitFor();
  await page.locator('.rho-doc-server').getByText('On server').waitFor();
  assert.equal(await countCalls(), connectedCalls, 'root, child and document reused the same command');
  assert.equal(await editor.innerText().then(s => s.trim()), 'date,total\nMon,1');
  await assert.rejects(fs.stat(local), { code: 'ENOENT' });
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('date,total\n周一,10');
  await button('Save to server').waitFor();
  assert.equal(await fs.readFile(remote, 'utf8'), 'date,total\nMon,1\n');
  const draft = await call('document.open', { server, path: 'data/' + name });
  assert.equal(draft.dirty, true);
  await assert.rejects(agent.call('document.save', { projectId, documentId: draft.id, expectedVersion: draft.version,
    expectedDiskDigest: draft.diskDigest, expectedRevision: draft.revision, changeId: 'denied' }), /authorized editor/);
  await button('Save to server').click();
  await page.locator('.rho-doc-server').getByText('On server').waitFor();
  assert.equal(await countCalls(), connectedCalls + 1, 'the conditional write ran separately');
  assert.equal(await fs.readFile(remote, 'utf8'), 'date,total\n周一,10');
  await files.locator('.sv-size').filter({ hasText: Buffer.byteLength('date,total\n周一,10') + ' B' }).waitFor({ state: 'attached' });
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('date,total\nTue,42\n');
  await button('Save to server').waitFor();
  await page.keyboard.press('ControlOrMeta+s');
  await page.locator('.rho-doc-server').getByText('On server').waitFor();
  assert.equal(await fs.readFile(remote, 'utf8'), 'date,total\nTue,42\n');
  await row(name).click();
  await files.getByText('Opening…').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.rho-doc-editor').count(), 1);
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('my unsaved draft');
  await button('Save to server').waitFor();
  await fs.writeFile(remote, 'date,total\nWed,4\n');
  await button('Save to server').click();
  await page.getByText(/file changed on the server/).waitFor();
  assert.equal(await fs.readFile(remote, 'utf8'), 'date,total\nWed,4\n');
  assert.match(await editor.innerText(), /my unsaved draft/);
  await assert.rejects(fs.stat(path.join(project, 'remote')), { code: 'ENOENT' });
  // Keep Files and the table side by side when an older table version is held.
  await page.setViewportSize({ width: 1840, height: 850 });
  await button('Copy ' + name + ' to project').click();
  await button('Update local copy of ' + name).waitFor();
  assert.equal(await fs.readFile(local, 'utf8'), await fs.readFile(remote, 'utf8'));
  await page.locator('[role=tab]').filter({ hasText: '测量' }).first().waitFor();
  await fs.appendFile(remote, 'Tue,2\n');
  await button('Refresh remote folder').click();
  await files.getByText('Changed', { exact: true }).waitFor();
  await button('Update local copy of ' + name).click();
  await files.getByText('Copied', { exact: true }).waitFor();
  assert.equal(await fs.readFile(local, 'utf8'), await fs.readFile(remote, 'utf8'));
  await fs.appendFile(local, 'my edits\n');
  await button('Update local copy of ' + name).click();
  await files.getByRole('alert').filter({ hasText: 'locally' }).waitFor();
  assert.match(await fs.readFile(local, 'utf8'), /my edits/);
  await location.selectOption('');
  for (const folder of ['remote', 'lab', 'data']) await page.locator('.files-row').filter({ hasText: folder }).first().click();
  await button('Show original of ' + name + ' on server').click();
  await files.locator('li.focus').filter({ hasText: name }).waitFor();
  await keep.uncheck();
  await ready.waitFor({ state: 'hidden' });
  await button('Files on Research').click();
  await row('data').waitFor();
  await page.setViewportSize({ width: 390, height: 790 });
  await page.locator('.sv-files').waitFor();
  assert.ok(await page.locator('.sv-files').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const workspace = await call('composition.read', { compositionId: 'workspace' });
  assert.equal(workspace.nodes.filter(n => n.component === 'rho.files').length, 1);
  assert.equal(workspace.nodes.filter(n => n.component === 'rho.table').length, 1);
  assert.equal((await call('kernel.read')).sessions.length, 0);
  await fs.writeFile(path.join(folder, 'analysis.R'), 'x <- 1');
  const file = { placeId: 'lab', path: 'analysis.R' };
  const { copy } = await call('kernel.place.copy', file);
  const doc = await call('document.open', { path: copy.to });
  await call('document.edit', { documentId: doc.id, expectedVersion: doc.version, expectedRevision: doc.revision,
    changeId: 'draft', undoGroup: 'draft', edits: [{ from: 0, to: 0, insert: '# unsaved\n' }] });
  await fs.writeFile(path.join(folder, 'analysis.R'), 'x <- 2');
  await assert.rejects(call('kernel.place.copy', file), /unsaved changes/);
  assert.equal(await fs.readFile(path.join(project, copy.to), 'utf8'), 'x <- 1');
  assert.deepEqual(errors, []);
});
