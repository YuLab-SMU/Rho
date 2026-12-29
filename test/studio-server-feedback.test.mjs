import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

async function studio(t, prepare) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-studio-')));
  const local = path.join(root, 'project');
  let browser, service;
  t.after(async () => {
    await browser?.close();
    await service?.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true, maxRetries: 4 });
  });
  await fs.mkdir(local);
  const options = await prepare(root, local);
  service = await new RhoService({ root, stateDir: path.join(root, 'state'), example: false,
    coreBinary: '/missing', keepSessions: false, ...options }).start();
  const client = new RhoClient({ url: service.url, token: service.adminToken });
  const { id: projectId } = await client.call('project.open', { path: 'project' });
  const call = (method, args = {}) => client.call(method, { projectId, ...args });
  const connection = path.join(root, 'agent.json');
  const agent = new RhoClient(await service.agentConnection(projectId, 'codex', connection,
    ['kernel.read', 'kernel.run'], undefined, undefined, { label: 'Codex' }));
  const nodes = [
    { id: 'layout', kind: 'group', children: ['vars'] },
    { id: 'vars', kind: 'view', component: 'rho.variables', version: '1', bindings: {}, props: { title: 'Variables' } },
  ];
  await call('composition.apply', { compositionId: 'workspace', expectedVersion: 0, changeId: 'open',
    operations: [{ op: 'replace', rootId: 'layout', nodes }] });
  ({ browser } = await launchCaptureBrowser());
  const page = await browser.newPage({ viewport: { width: 1420, height: 860 }, reducedMotion: 'reduce', locale: 'en-US' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(15000);
  const open = () => page.goto(service.url + '/#project=' + projectId + '&page=studio&workspace=workspace&panel=none');
  const button = name => page.getByRole('button', { name, exact: true });
  const capture = async name => {
    if (process.env.RHO_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.RHO_SCREENSHOT_DIR, name + '.png') });
  };
  return { call, agent, connection, projectId, page, open, button, capture, errors };
}

// Use the real R and Python runners. Only the Hoploom transport is replaced.
test('server scripts, new session defaults and shared notebook variables have distinct targets', { skip: process.platform === 'win32' }, async t => {
  let folder;
  const { call, connection, page, open, button, capture, errors } = await studio(t, async (root, local) => {
    folder = path.join(root, 'Test Lab');
    const hoploom = path.join(root, 'hoploom');
    await fs.mkdir(folder);
    await fs.mkdir(path.join(local, 'wide'));
    await Promise.all(Array.from({ length: 251 }, (_, i) => fs.writeFile(path.join(local, 'wide', i + '.csv'), 'x\n1')));
    await fs.writeFile(path.join(local, 'local.R'), 'print("local")\n');
    await fs.writeFile(path.join(folder, 'run.py'), 'source_dir = __import__("os").getcwd()\n');
    await fs.writeFile(path.join(folder, 'run.R'), 'source_dir <- getwd()\n');
    await fs.writeFile(hoploom, `#!/bin/sh
case "$1" in
  --version) echo 'hoploom 0.12.1' ;;
  server) echo '[{"alias":"Lab"}]' ;;
  skill) echo '[]' ;;
  exec) while test "$#" -gt 0 && test "$1" != --; do shift; done; shift; exec "$@" ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 });
    return { hoploom, rscript: path.join(root, 'missing-Rscript') };
  });
  const place = { placeId: 'lab', label: 'Research', destination: 'Lab', folder };
  const { places } = await call('kernel.place.set', { place });
  const require = createRequire(import.meta.resolve('@rho-workspace/plugin-agent'));
  const { Client } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/index.js')));
  const { StdioClientTransport } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/stdio.js')));
  const mcp = new Client({ name: 'server-notebook', version: '1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(import.meta.resolve('@rho-workspace/plugin-agent/mcp'))],
    env: { PATH: process.env.PATH, RHO_AGENT_CONNECTION: connection }, stderr: 'pipe',
  });
  transport.stderr.resume();
  await mcp.connect(transport);
  t.after(() => mcp.close());
  await open();
  const code = page.locator('[aria-controls="nav-files-code"]');
  if (await code.getAttribute('aria-expanded') === 'false') await code.click();
  await page.getByText('local.R', { exact: true }).first().click();
  await button('Run on This machine').click();
  const warning = page.getByRole('alert').filter({ hasText: 'R could not start on this machine' });
  await warning.locator('summary').click();
  assert.match(await warning.innerText(), /missing-Rscript/);
  await capture('local-runtime');
  await button('List files on Research').click();
  const server = page.locator('#nav-server-lab');
  let notebook;
  for (const [language, file, value, code] of [
    ['python', 'run.py', 'agent_py', 'agent_py = source_dir\nprint(agent_py)'],
    ['r', 'run.R', 'agent_r', 'agent_r <- source_dir\ncat(agent_r)'],
  ]) {
    await server.getByRole('button', { name: file, exact: true }).click();
    await page.locator('.rho-doc-editor .cm-content:visible').filter({ hasText: language === 'r' ? 'getwd' : 'getcwd' }).waitFor();
    const run = button('Run on Research');
    await run.waitFor();
    if (language === 'python') await run.click();
    else {
      await button('Select script').click();
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
    }
    let cell;
    for (let i = 0; i < 200 && !cell; i++) {
      const { cells } = await call('kernel.read');
      cell = cells.find(c => c.language === language && c.placeId === 'lab' && c.state === 'done');
      if (!cell) await page.waitForTimeout(100);
    }
    assert.ok(cell?.notebook, file);
    notebook ??= cell.notebook;
    assert.equal(cell.notebook, notebook);
    const reply = await mcp.callTool({ name: 'rho_kernel_run', arguments: {
      language, place: 'lab', expectedPlaceAt: places[0].at, notebook, code, changeId: value, waitMs: 30000,
    } });
    const result = JSON.parse(reply.content[0].text);
    assert.ok(result.ok, JSON.stringify(result.error));
    assert.equal(result.value.place, 'lab');
    assert.equal(result.value.session.id, cell.sessionId);
    assert.equal(result.value.output.trim(), folder);
    await page.getByText(value, { exact: true }).first().waitFor();
    await capture('shared-' + language);
  }
  assert.deepEqual((await call('kernel.places')).use, { r: 'local', python: 'local' });
  await button('Files on Research').click();
  await button('Use Research for both').click();
  await page.getByText('New R and Python sessions · Research').waitFor();
  await capture('new-session-targets');
  assert.deepEqual((await call('kernel.places')).use, { r: 'lab', python: 'lab' });
  const moved = path.join(folder, 'moved');
  await fs.mkdir(moved);
  await call('kernel.place.set', { place: { ...place, folder: moved } });
  await button('Run on Research').click();
  await page.getByText(/server location changed/).first().waitFor();
  assert.equal((await call('kernel.read')).cells.length, 5, 'changing defaults and rejecting a stale file run no cells');
  const other = { ...place, placeId: 'other', label: 'Second server' };
  await call('kernel.place.set', { place: other });
  await button('List files on Second server').click();
  await page.locator('#nav-server-other').getByRole('button', { name: 'run.py', exact: true }).click();
  await button('Run on Second server').click();
  await page.getByText(/This notebook is running on Research/).first().waitFor();
  const after = await call('kernel.read');
  assert.equal(after.cells.length, 5, 'a different server cannot silently take over the open notebook');
  assert.deepEqual(after.sessions.filter(s => s.state !== 'ended').map(s => s.place?.placeId), ['lab', 'lab']);
  await capture('server-conflict');
  await button('Graph').first().click();
  await page.locator('.graph-coverage').filter({ hasText: 'wide exceeds the graph limit of 250 files per folder' }).waitFor();
  await page.getByText(/\[lab\] Python/).first().waitFor();
  await page.getByText(/\[lab\] R/).first().waitFor();
  await capture('server-graph');
  assert.deepEqual(errors, []);
});

test('Word guidance and image notes distinguish clipboard delivery from a sent message', async t => {
  const { agent, projectId, page, open, button, capture, errors } = await studio(t, async (_, local) => {
    await fs.writeFile(path.join(local, 'report.DOCX'), Buffer.from([0x50, 0x4b, 3, 4, 0xff]));
    await fs.copyFile('assets/example/bike-share-demand/results/summary.png', path.join(local, 'plot.png'));
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => {
      if (window.rejectCopy) throw new Error('Denied');
      window.copiedPrompt = text;
    } } });
  });
  const requests = [];
  page.on('request', request => requests.push(request.url().split('/').at(-1)));
  await open();
  const notes = page.locator('[aria-controls="nav-files-notes"]');
  if (await notes.getAttribute('aria-expanded') === 'false') await notes.click();
  await page.getByText('report.DOCX', { exact: true }).first().click();
  await page.getByText(/Word preview is unavailable/).waitFor();
  await button('Reveal project folder').waitFor();
  assert.ok(!requests.includes('document.open'));
  await capture('word-guidance');
  const results = page.locator('[aria-controls="nav-files-results"]');
  if (await results.getAttribute('aria-expanded') === 'false') await results.click();
  await page.getByText('plot.png', { exact: true }).first().click();
  await button('Actual size').click();
  const actual = await page.locator('figure[data-fit=actual] img').boundingBox();
  await button('Double size').click();
  const image = page.locator('figure[data-fit=double] img');
  assert.equal((await image.boundingBox()).width, actual.width * 2);
  // An unrelated active external Agent is not proof that it read the note.
  await agent.call('kernel.read', { projectId });
  await button('Stick note').click();
  const { x, y } = await image.boundingBox();
  await page.mouse.move(x + 80, y + 125);
  await page.mouse.down();
  await page.mouse.move(x + 250, y + 220, { steps: 6 });
  await page.mouse.up();
  const composer = page.locator('.rho-postit.composer');
  await composer.locator('textarea').fill('Explain the labels');
  await composer.getByRole('button', { name: 'Copy for Codex', exact: true }).click();
  const status = page.locator('.rho-postit-status');
  await status.filter({ hasText: 'Copied. Paste into Codex and send.' }).waitFor();
  assert.ok(await page.evaluate(() => !!window.copiedPrompt));
  await capture('external-copy');
  await page.evaluate(() => { window.rejectCopy = true; });
  await button('Copy again for Codex').click();
  await status.filter({ hasText: 'Copy failed' }).waitFor();
  await capture('external-copy-denied');
  assert.ok(!requests.some(method => ['conversation.start', 'conversation.send'].includes(method)));
  assert.deepEqual(errors, []);
});
