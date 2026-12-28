// Exercise the installed WebUI, MCP entry and cold CLI on disposable data.
// From a Rho checkout with Chrome installed, provide the unpacked package
// directory and a new screenshot directory under an existing parent.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { callOperation, connectMcp } from '../mcp-consumer.mjs';
const table = 'monthly.csv',
  notes = 'project-notes.md';
const old = 'month_key,n,mean_ozone\nmonth-05,24,24.125\nmonth-08,23,60\n';
const current = 'month_key,n,mean_ozone\nmonth-05,26,23.615385\nmonth-08,26,59.961538\n';
const hash = (value) => createHash('sha256').update(value).digest('hex');
const ref = ({ id, version }) => ({ id, version });
const text =
  '# Project notes\n\n## Ozone\n\n### Key results\n\n- Finding: May has n = 24. See [monthly table](monthly.csv).\n\n### Next steps\n\n- [ ] 复核五月和八月。\n';

const [installation, output] = process.argv.slice(2);
assert.ok(installation && output, 'usage: node scripts/ci/installed-handoff.mjs PACKAGE SCREENSHOT_DIRECTORY');
const dir = path.resolve(installation);
const pkg = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
assert.equal(pkg.name, '@rho-workspace/rho');
await fs.mkdir(output, { mode: 0o700 });
const load = (name) => import(pathToFileURL(path.join(dir, 'dist', name + '.js')));
const { RhoService } = await load('server'),
  { RhoClient } = await load('client'),
  { BrowserClient } = await load('browser');
const base = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-handoff-')));
const root = path.join(base, 'p'),
  stateDir = path.join(base, 's'),
  project = path.join(root, 'Ozone');
const write = (name, bytes) => fs.writeFile(path.join(project, name), bytes);
await fs.mkdir(project, { recursive: true });
const start = () => new RhoService({ root, stateDir, port: 0, example: false, coreBinary: '/missing' }).start();
let service = await start(),
  mcp,
  browser,
  page,
  pass = false;
const open = () =>
  new RhoClient({ url: service.url, token: service.adminToken }).call('project.open', { path: 'Ozone' });
const shot = async (name) => page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
try {
  const projectId = (await open()).id;
  const call = (name, body = {}) => new BrowserClient({ url: service.url }).call(name, { projectId, ...body });
  await write(table, old);
  await call('resource.capture', { path: table });
  await write(notes, text);
  await call('document.open', { path: notes });
  const [claim] = (await call('project.graph.read')).claims;
  assert.equal(claim.stale, false);
  await service.close({ stopSessions: true });
  await write(table, current);
  service = await start();
  assert.equal((await open()).id, projectId);
  await call('resource.capture', { path: table });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 1366, height: 840 } });
  page.setDefaultTimeout(12000);
  const url = service.url + '/#project=' + projectId + '&page=overview&panel=none';
  await page.goto(url);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const compare = button('Compare changes');
  await compare.waitFor();
  await shot('before');
  // An independent writer replaces the live file after the stale warning renders.
  const third = current.replace('26,23.', '27,23.');
  await page.route(
    '**/api/v2/agent.activity.capture',
    async (route) => {
      await write(table, third);
      await route.continue();
    },
    { times: 1 },
  );
  await compare.click();
  await page.getByText(/Comparison unavailable.*changed/).waitFor();
  assert.equal(await page.locator('.rho-comparison').count(), 0);
  assert.equal(
    (await call('resource.list')).resources.some((r) => r.version === hash(third)),
    false,
  );
  await shot('conflict');
  await page.reload();
  await compare.click();
  const diff = page.locator('.rho-comparison');
  await diff.getByText(new RegExp(hash(third).slice(0, 8))).waitFor();
  await diff.locator('tbody tr').first().waitFor();
  for (const item of [hash(old).slice(0, 8), 'month-05', 'month-08', '+3'])
    assert.ok((await diff.innerText()).includes(item), item);
  await shot('recover');
  await diff.getByText('Back to table').click();
  await button('Graph').click();
  await page.locator('.command-trigger').first().click();
  await page.locator('#command-project-notes').click();
  const panel = page.locator('.notes-body'),
    todo = '请独立核对五月，保留两版。';
  await button('Edit').click();
  await panel.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(text.replace('复核五月和八月。', todo));
  await button('Read').click();
  await panel.getByText(todo).click({ trial: true });
  await page.locator('.notes-save.saved').waitFor();
  await shot('request');
  // Grant only the four operations used for the independent check.
  const grant = path.join(base, 'review.json');
  await service.agentConnection(projectId, 'review', grant, [
    'graph.read',
    'resource.list',
    'resource.read',
    'notes.append',
  ]);
  mcp = await connectMcp(dir, grant);
  const operation = async (name, body) => {
    const res = await callOperation(mcp, name, body);
    assert.ok(res.ok, res.error?.message);
    return res.value;
  };
  const checked = (c) => {
    assert.equal(c.id, claim.id);
    assert.equal(c.stale, true);
    assert.deepEqual(c.fileVersions, [{ path: table, boundSha256: hash(old), currentSha256: hash(third) }]);
  };
  checked((await operation('graph.read', { mode: 'support', claimId: claim.id })).claim);
  const catalog = (await operation('resource.list', {})).resources;
  const readMay = async (version) => {
    const found = catalog.find((r) => r.version === version);
    assert.ok(found, version);
    const { data } = await operation('resource.read', { resource: ref(found), offset: 0, maxBytes: 2048 });
    const csv = Buffer.from(data, 'base64').toString();
    assert.equal(hash(csv), version);
    return Number(
      csv
        .split('\n')
        .find((line) => line.startsWith('month-05,'))
        .split(',')[1],
    );
  };
  const initial = await readMay(hash(old)),
    latest = await readMay(hash(third));
  assert.deepEqual([initial, latest], [24, 27]);
  const response = 'May changed from ' + initial + ' to ' + latest + '. Both versions retained.';
  const record = { changeId: 'review-once', title: 'Independent check', sections: { keyResults: '- ' + response } };
  const receipt = await operation('notes.append', record);
  assert.equal(receipt.savedToDisk, true);
  assert.equal((await operation('notes.append', record)).action, 'idempotent');
  await mcp.close();
  mcp = null;
  // A separate process must agree on the claim while the service owns the writer lease.
  const cli = JSON.parse(
    execFileSync(
      process.execPath,
      [
        path.join(dir, 'dist/cli.js'),
        'graph',
        'read',
        project,
        '--state-dir',
        stateDir,
        '--read-only',
        '--mode',
        'support',
        '--claim',
        claim.id,
        '--json',
      ],
      { encoding: 'utf8', timeout: 30000 },
    ),
  );
  checked(cli.claim);
  await button('Hide notes').click();
  await page.reload();
  await page.locator('.command-trigger').first().click();
  await page.locator('#command-project-notes').click();
  for (const item of [todo, response]) {
    await panel.getByText(item).click({ trial: true });
    assert.equal((await fs.readFile(path.join(project, notes), 'utf8')).split(item).length, 2);
  }
  await shot('return');
  // A registered CSV can be an ordinary file. Reading it as an image loses
  // the distinction between a file and a declared table.
  const raw = 'values.csv';
  await write(raw, old);
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  await admin.call('resource.register', {
    projectId,
    declaration: { path: raw, kind: 'file', format: { mimeType: 'text/csv' } },
    expectedDigest: hash(old),
  });
  await page.goto(url);
  const card = page.locator('.figure-card').filter({ hasText: raw });
  await card.locator('.figure-thumb:not(.loading)').waitFor();
  assert.equal(await card.locator('img').count(), 0);
  await shot('file-preview');
  console.log(
    JSON.stringify({
      version: pkg.version,
      refusedChangedFile: true,
      afterReload: true,
      ordinaryCsvFile: true,
      scopedMcp: true,
      cliMatches: true,
      notesCopies: 1,
      initial,
      latest,
      oldSha256: hash(old),
      newSha256: hash(third),
    }),
  );
  pass = true;
} finally {
  if (!pass && page) await shot('failure').catch(() => {});
  await mcp?.close();
  await browser?.close();
  await service.close({ stopSessions: true });
  if (pass) await fs.rm(base, { recursive: true, force: true, maxRetries: 5 });
  else console.error('Preserved isolated failure at ' + base);
}
