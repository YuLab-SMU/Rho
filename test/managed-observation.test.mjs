import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { digest } from '@rho-workspace/plugin-contracts';
import { runtime } from '../dist/runtime.js';
import { RhoService } from '../dist/server.js';
import { BrowserClient } from '../dist/browser.js';
import { CheckedClient } from './checked-client.mjs';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { operationRules } from '../dist/operations/definitions.js';

// Do not let the initial page read reconcile the run before we exercise
// action.observe. The script has a deadline even if the browser fails.
const code = `a <- commandArgs(TRUE)
for (i in 1:600) {
  if (file.exists("continue")) break
  Sys.sleep(0.05)
}
stopifnot(file.exists("continue"))
f <- file.path(a[1], "result.csv")
writeLines(c("value","1"), f)
item <- sprintf('{"path":"result.csv","sha256":"%s","bytes":%d}',unname(tools::sha256sum(f)),as.integer(file.size(f)))
writeLines(sprintf('{"schemaVersion":1,"complete":true,"artifacts":[%s]}',item), file.path(dirname(a[1]),"inventory.json"))
`;

test('Console follows another participant observing and checking the same run without a reload', { timeout: 90000 }, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-visible-run-')));
  let browser, service;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await service?.close({ stopSessions: true }); }
      finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 5 }); }
    }
  });
  service = await new RhoService({ root, stateDir: path.join(root, '.service'), example: false, ...await runtime() }).start();
  const admin = new CheckedClient({ url: service.url, token: service.adminToken });
  const project = await admin.call('project.create', { name: 'sample' });
  const projectId = project.id, operationId = 'example';
  const agent = new CheckedClient(await service.agentConnection(projectId, 'review', path.join(root, 'agent.json')));
  const local = new BrowserClient({ url: service.url });
  const snapshot = (options = {}) => local.call('observation.snapshot', { projectId, ...options });
  ({ browser } = await launchCaptureBrowser());
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
  const calls = [];
  page.on('request', r => { const op = new URL(r.url()).pathname.split('/api/v2/')[1]; if (op) calls.push(op); });
  const capture = async name => {
    if (process.env.RHO_COST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.RHO_COST_SCREENSHOTS, name + '.png') });
  };
  await fs.writeFile(path.join(project.root, 'analysis.R'), code);
  await page.goto(service.url + '/#project=' + projectId + '&page=console&panel=none');
  await page.locator('.console-page .empty-state').waitFor();
  const empty = await snapshot();
  const run = await local.call('action.submit', { projectId, operationId, action: 'r.execute', actionVersion: '0.2.0',
    input: { script: { kind: 'disk', path: 'analysis.R', digest: digest(code) }, requirements: [], args: [],
      completion: 'inventory.json', artifacts: [{ path: 'result.csv', kind: 'file', format: { mimeType: 'text/csv' } }] } });
  const row = page.locator('.console-managed .console-end');
  await page.locator('.console-managed .active').waitFor();
  await capture('running');
  const submitted = await snapshot({ after: empty.cursor, knownCatalogDigest: empty.catalogDigest });
  for (const type of ['operation.accepted', 'operation.delivery']) assert.ok(submitted.changes.includes(type));
  const before = await snapshot();
  assert.equal(before.operations[0].execution, 'active');
  calls.length = 0;
  await fs.writeFile(path.join(project.root, 'continue'), 'ok');
  // Wait at the public Core boundary without advancing Rho's own observation.
  for (let i = 0; ; i++) {
    const result = await service.bridge.call(project.root, 'lookup', run.core.caller, run.core.requestId, ['--record']);
    if (result.reply?.value?.terminal || result.reply?.value?.run?.terminal) break;
    assert.ok(i < 180, 'Core still holds the original request');
    await delay(75);
  }
  const compare = async (previous, method) => {
    const patch = await snapshot({ after: previous.cursor, knownCatalogDigest: previous.catalogDigest });
    const full = await snapshot();
    assert.equal(patch.refresh, 'parts');
    for (const type of operationRules[method].events) assert.ok(patch.changes.includes(type), method + ' missed ' + type);
    assert.deepEqual(patch.operations, full.operations);
    assert.equal(full.operations[0].core.requestId, run.core.requestId);
    assert.ok(calls.includes('project.runs'));
    for (const op of ['kernel.read', 'skills.list', 'task.map.read']) assert.ok(!calls.includes(op), op);
    return full;
  };
  assert.equal((await agent.call('action.observe', { operationId })).execution, 'completed');
  await page.locator('.console-managed .completed').waitFor({ timeout: 8000 });
  assert.match(await row.innerText(), /completed/);
  await capture('observed');
  const completed = await compare(before, 'action.observe');
  assert.equal(completed.operations[0].execution, 'completed');
  await page.locator('.console-managed').click();
  const checks = page.locator('.shell-run-checks');
  assert.match(await checks.innerText(), /not checked/);
  // A second tab has already read the old facts, but its response is still
  // in transit when the check completes. It must not miss the invalidation.
  const late = await browser.newPage();
  const held = Promise.withResolvers(), release = Promise.withResolvers();
  await late.route('**/api/v2/project.runs', async route => {
    const response = await route.fetch();
    held.resolve();
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  await late.goto(page.url());
  await held.promise;
  calls.length = 0;
  try {
    assert.equal((await agent.call('artifact.check', { operationId })).integrity.state, 'verified');
    await checks.filter({ hasText: 'bytes verified' }).waitFor({ timeout: 8000 });
    await late.locator('.console-managed .completed').waitFor({ timeout: 8000 });
  } finally { release.resolve(); }
  await late.locator('.console-managed').click();
  await late.locator('.shell-run-checks').filter({ hasText: 'bytes verified' }).waitFor({ timeout: 8000 });
  await capture('verified');
  const verified = await compare(completed, 'artifact.check');
  assert.equal(verified.operations[0].integrity.state, 'verified');
  assert.equal(verified.operations[0].domain.state, 'unchecked');
  assert.equal((await agent.call('action.observe', { operationId })).execution, 'completed');
  const repeat = await snapshot({ after: verified.cursor, knownCatalogDigest: verified.catalogDigest });
  assert.ok(!repeat.changes.includes('operation.observed'), 'identical observations must not keep waking the page');

  const files = page.waitForResponse(r => r.url().endsWith('/api/v2/project.entries'), { timeout: 8000 });
  await agent.call('action.export', { operationId, unsaved: 'leave' });
  const exported = await snapshot({ after: repeat.cursor, knownCatalogDigest: repeat.catalogDigest });
  assert.ok(exported.changes.includes('project.files.changed'));
  assert.ok((await files).ok());

  const slow = 'Sys.sleep(30)\n';
  await fs.writeFile(path.join(project.root, 'slow.R'), slow);
  const waiting = await local.call('action.submit', { projectId, operationId: 'cancel', action: 'r.execute', actionVersion: '0.2.0',
    input: { script: { kind: 'disk', path: 'slow.R', digest: digest(slow) }, requirements: [], args: [], completion: null, artifacts: [] } });
  await page.locator('.console-managed .active').waitFor({ timeout: 8000 });
  const active = await snapshot();
  const refreshed = page.waitForResponse(r => r.url().endsWith('/api/v2/project.runs'), { timeout: 8000 });
  const cancelled = await local.call('action.cancel', { projectId, operationId: 'cancel' });
  assert.equal(cancelled.core.requestId, waiting.core.requestId);
  const patch = await snapshot({ after: active.cursor, knownCatalogDigest: active.catalogDigest });
  assert.ok(patch.changes.includes('operation.cancel-requested'));
  assert.ok((await refreshed).ok());
  const current = await snapshot();
  assert.deepEqual(patch.operations.map(r => r.core), current.operations.map(r => r.core));
  assert.deepEqual(patch.operations[0].cancellation, current.operations[0].cancellation);
});
