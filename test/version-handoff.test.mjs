import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RhoService } from '../dist/server.js';
import { BrowserClient } from '../dist/browser.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoClient } from '../dist/client.js';
import { CheckedClient } from './checked-client.mjs';

const table = 'monthly.csv', notes = 'project-notes.md';
const old = 'month_key,n,mean_ozone\nmonth-05,24,24.125\nmonth-08,23,60\n';
const current = 'month_key,n,mean_ozone\nmonth-05,26,23.615385\nmonth-08,26,59.961538\n';
const earlier = 'month_key,n,mean_ozone\nmonth-05,7,20\nmonth-08,9,50\n';
const hash = value => createHash('sha256').update(value).digest('hex');
const ref = ({ id, version }) => ({ id, version });
const text = '# Project notes\n\n## Ozone\n\n### Key results\n\n- Finding: May has n = 24. See [monthly table](monthly.csv).\n\n### Next steps\n\n- [ ] 复核五月和八月。\n';

async function handoff(t, mode = 'retained', original = text) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-handoff-')));
  const root = path.join(base, 'projects'), stateDir = path.join(base, 'state'), dir = path.join(root, 'Ozone');
  await fs.mkdir(dir, { recursive: true });
  const write = (name, data) => fs.writeFile(path.join(dir, name), data);
  const start = () => new RhoService({ root, stateDir, port: 0, example: false, coreBinary: '/missing' }).start();
  let service = await start();
  t.after(async () => {
    await service.close({ stopSessions: true });
    await fs.rm(base, { recursive: true, force: true });
  });
  const open = () => new CheckedClient({ url: service.url, token: service.adminToken }).call('project.open', { path: 'Ozone' });
  const projectId = (await open()).id;
  const call = (name, input = {}) => new BrowserClient({ url: service.url }).call(name, { projectId, ...input });
  await write('daily.csv', 'day,ozone\n1,9\n2,11\n');
  if (mode !== 'native') {
    await write(table, earlier);
    await call('agent.activity.capture', { path: table });
  }
  await write(table, old);
  const saved = mode === 'retained' ? await call('resource.capture', { path: table }) : null;
  await write(notes, original);
  await call('document.open', { path: notes });
  assert.equal((await call('project.graph.read')).claims[0].stale, false);
  await service.close({ stopSessions: true });
  await write(table, current);
  service = await start();
  assert.equal((await open()).id, projectId);
  if (mode !== 'native') await call('resource.capture', { path: table });
  const cold = claimId => JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL('../dist/cli.js', import.meta.url)), 'graph', 'read', dir, '--state-dir', stateDir,
    '--mode', 'support', '--claim', claimId, '--json',
  ], { encoding: 'utf8' }));
  const receiver = async () => {
    const grant = path.join(base, 'receiver.json');
    await service.agentConnection(projectId, 'check-june', grant, ['graph.read', 'notes.append']);
    return RhoClient.fromFile(grant);
  };
  return { call, write, saved, cold, receiver, dir, url: service.url + '/#project=' + projectId + '&page=overview&panel=none' };
}

test('a cold CLI and both graph readers identify the note bytes independently of turn captures', async t => {
  const { call, cold, write } = await handoff(t);
  const [claim] = (await call('project.graph.read')).claims;
  assert.equal(claim.stale, true);
  for (const c of [claim, (await call('graph.read', { mode: 'support', claimId: claim.id })).claim, cold(claim.id).claim]) {
    assert.deepEqual(c.fileVersions, [{ path: table, boundSha256: hash(old), currentSha256: hash(current) }]);
  }
  await write(table, earlier);
  const third = (await call('project.graph.read')).claims[0];
  assert.equal(third.fileVersions[0].boundSha256, hash(old));
  assert.equal(third.fileVersions[0].currentSha256, hash(earlier));
  await write(table, old);
  assert.equal((await call('project.graph.read')).claims[0].stale, false);
});

test('an archived CSV can be viewed as a lexical table without changing its identity or declaration', async t => {
  const { call, saved } = await handoff(t);
  const resource = ref(saved);
  assert.equal(saved.kind, 'file');
  const preview = await call('project.tableSnapshot', { resource });
  assert.equal(preview.version, saved.version);
  assert.notEqual(preview.id, saved.id);
  assert.equal(preview.kind, 'table');
  assert.deepEqual(preview.provenance.observation.resource, resource);
  const page = await call('data.page', { resource: ref(preview), offset: 0, limit: 10 });
  assert.deepEqual(page.rows.map(r => r.n), ['24', '23']);
  assert.equal(page.entityKey, null);
  assert.deepEqual(ref(await call('project.tableSnapshot', { resource })), ref(preview));
  await assert.rejects(call('data.page', { resource, offset: 0, limit: 10 }), /explicit table declaration/);
  await assert.rejects(call('project.tableSnapshot', { resource: { ...resource, version: hash(current) } }), e => e.error?.kind === 'stale');
  const other = await call('resource.capture', { path: notes });
  await assert.rejects(call('project.tableSnapshot', { resource: ref(other) }), e => e.error?.kind === 'invalid');
  const bytes = await call('resource.read', { resource, offset: 0, maxBytes: 2048 });
  assert.equal(Buffer.from(bytes.data, 'base64').toString(), old);
});

for (const [mode, description] of Object.entries({
  retained: 'uses only the bound CSV and observed revision',
  missing: 'stops when a different vintage and a sibling are all that remain',
  native: 'warns on a files-only project with no captured resources',
})) test('stale note comparison ' + description, async t => {
  let browser;
  try { ({ browser } = await launchCaptureBrowser()); }
  catch { t.skip('No local Chromium/Chrome binary available'); return; }
  t.after(() => browser.close());
  const { url, call } = await handoff(t, mode);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(10000);
  await page.goto(url);
  const trigger = page.locator('.overview-history-trigger');
  await trigger.waitFor();
  assert.equal(await page.locator('.overview-stale-card').count(), 0);
  await trigger.click();
  const pop = page.locator('.overview-history-pop');
  await pop.waitFor();
  if (mode === 'retained') {
    await pop.getByText('Compare changes').click();
    const diff = page.locator('.rho-comparison');
    await diff.locator('tbody tr').first().waitFor();
    const shown = await diff.innerText();
    assert.match(shown, /2\s*changed/);
    for (const value of [hash(old).slice(0, 8), hash(current).slice(0, 8), 'month-05', 'month-08', '+2', '+3']) {
      assert.ok(shown.includes(value), value + ' missing from ' + shown);
    }
    await diff.getByText('Back to table').click();
    await page.getByRole('button', { name: 'Graph', exact: true }).click();
    const claimOnMap = page.locator('.lg-claim').first();
    await claimOnMap.waitFor();
    await claimOnMap.click();
    await page.getByText('Open matching version', { exact: false }).first().waitFor();
  } else {
    assert.match(await pop.innerText(), /No matching earlier table/);
    await pop.getByText('Open notes').click();
    await page.locator('.rho-md-history-btn[data-rho-action="compare"]').click();
    await page.getByText(/No matching earlier table/).first().waitFor();
    assert.equal(await page.locator('.rho-comparison').count(), 0);
  }
  const { resources } = await call('resource.list');
  assert.equal(resources.some(r => r.provenance.originalPath === 'daily.csv'), false);
});

test('a fresh Graph tab can read, edit and reopen the handoff without visiting Studio', async t => {
  let browser;
  try { ({ browser } = await launchCaptureBrowser()); }
  catch { t.skip('No local Chromium/Chrome binary available'); return; }
  t.after(() => browser.close());
  const { url, call } = await handoff(t);
  const page = await browser.newPage({ viewport: { width: 1366, height: 840 } });
  page.setDefaultTimeout(10000);
  await page.goto(url.replace('page=overview', 'page=graph'));
  const button = name => page.getByRole('button', { name, exact: true });
  const openNotesDrawer = async () => {
    await page.locator('.command-trigger').first().click();
    await page.locator('#command-project-notes').click();
  };
  await assert.equal(await page.locator('header.topbar').getByRole('button', { name: 'Project notes' }).count(), 0, 'topbar must not show duplicate Project notes button');
  await openNotesDrawer();
  const panel = page.locator('.notes-body'), todo = panel.getByText('复核五月和八月。');
  await todo.waitFor();
  // Visible text nodes can still be clipped inside a zero-height scrolling container.
  assert.ok(await panel.locator('.rho-md').evaluate(element => element.clientHeight > 0));
  await todo.click({ trial: true });
  await button('Edit').click();
  const editor = panel.locator('.cm-content');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  const updated = text.replace('n = 24', 'n = 26').replace('复核五月和八月。', '保留两版，复核六月。');
  await page.keyboard.insertText(updated);
  await button('Read').click();
  await panel.getByText('保留两版，复核六月。').click({ trial: true });
  await page.locator('.notes-save.saved').waitFor();
  const saved = await call('document.open', { path: notes });
  assert.equal(saved.content.trim(), updated.trim());
  assert.equal(saved.dirty, false);
  await button('Hide notes').click();
  await page.reload();
  await openNotesDrawer();
  await panel.getByText('保留两版，复核六月。').click({ trial: true });
  const [claim] = (await call('project.graph.read')).claims;
  assert.equal(claim.stale, false);
  assert.equal(claim.fileVersions[0].boundSha256, hash(current));
});

test('a second write between reading a note and opening the comparison fails closed', async t => {
  let browser;
  try { ({ browser } = await launchCaptureBrowser()); }
  catch { t.skip('No local Chromium/Chrome binary available'); return; }
  t.after(() => browser.close());
  const { url, write, call } = await handoff(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(url);
  await page.locator('.overview-history-trigger').click();
  const compare = page.locator('.overview-history-pop').getByRole('button', { name: 'Compare changes' });
  await compare.waitFor();
  const third = current.replace('26,23.', '27,23.');
  await page.route('**/api/v2/agent.activity.capture', async route => {
    await write(table, third);
    await route.continue();
  }, { times: 1 });
  await compare.click();
  await page.getByText(/Comparison unavailable.*changed/).waitFor();
  assert.equal(await page.locator('.rho-comparison').count(), 0);
  assert.equal((await call('resource.list')).resources.some(r => r.version === hash(third)), false);
  await page.reload();
  await page.locator('.overview-history-trigger').click();
  await compare.click();
  await page.locator('.rho-comparison').getByText(new RegExp(hash(third).slice(0, 8))).waitFor();
});

test('a scoped receiver can add one check to a dirty handoff without overwriting the draft', async t => {
  const { call, receiver, dir, cold } = await handoff(t);
  const agent = await receiver();
  const doc = await call('document.open', { path: notes });
  const patch = { documentId: doc.id, expectedVersion: doc.version, expectedRevision: doc.revision,
    undoGroup: 'draft', edits: [{ from: doc.content.length, to: doc.content.length, insert: '\n- [ ] 保留原表。\n' }] };
  await call('document.edit', { ...patch, changeId: 'person' });
  await assert.rejects(call('document.edit', { ...patch, changeId: 'outdated' }), e => e.error?.kind === 'stale');
  const receipt = { changeId: 'submit-check', title: 'Independent check', sections: { keyResults: '- Reviewed the two May counts.' } };
  const first = await agent.call('notes.append', receipt);
  assert.equal(first.savedToDisk, false);
  assert.equal(first.bufferDirty, true);
  assert.equal((await agent.call('notes.append', receipt)).action, 'idempotent');
  assert.equal(await fs.readFile(path.join(dir, notes), 'utf8'), text);
  const merged = await call('document.open', { path: notes });
  assert.match(merged.content, /保留原表/);
  assert.equal(merged.content.split('Reviewed the two May counts.').length, 2);
  const support = await agent.call('graph.read', { mode: 'support', path: table });
  const [claim] = support.relatedClaims;
  assert.equal(claim.stale, true);
  assert.equal(claim.fileVersions[0].boundSha256, hash(old));
  assert.deepEqual(cold(claim.id).claim.fileVersions, claim.fileVersions);
});

test('a confirmed finding update only changes matched numbers and refuses stale previews', async t => {
  let browser;
  try { ({ browser } = await launchCaptureBrowser()); }
  catch { t.skip('No local Chromium/Chrome binary available'); return; }
  t.after(() => browser.close());
  const initial = text.replace('May has n = 24.', 'May 24 and 24.125 ppb. August 23 and 60.000 ppb.');
  const revised = text.replace('May has n = 24.', 'May 26 and 23.615385 ppb. August 26 and 59.961538 ppb.');
  const { url, call, dir, write, receiver } = await handoff(t, 'retained', initial);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(10000);
  await page.goto(url);
  const disk = () => fs.readFile(path.join(dir, notes), 'utf8');
  const button = name => page.getByRole('button', { name, exact: true });
  const review = () => button('Review note update').click();
  const apply = () => button('Apply to notes').click();
  const panel = page.locator('.note-update');
  await page.locator('.overview-history-trigger').click();
  await page.locator('.overview-history-pop').getByRole('button', { name: 'Compare changes', exact: true }).click();
  await review();
  await panel.getByText(/August 26 and 59.961538/).waitFor();
  assert.equal(await panel.locator('li').count(), 4);
  await button('Cancel').click();
  assert.equal(await disk(), initial);

  await review();
  await button('Apply to notes').waitFor();
  await write(table, current.replace('23.615385', '24.615385'));
  await apply();
  await panel.getByRole('alert').filter({ hasText: 'table or finding changed' }).waitFor();
  assert.equal(await disk(), initial);
  await write(table, current);
  await review();
  await button('Apply to notes').waitFor();
  const agent = await receiver();
  await agent.call('notes.append', { changeId: 'june', title: 'June', body: '保留我的补记。' });
  const withPeer = await disk();
  await apply();
  await panel.getByRole('alert').waitFor();
  assert.equal(await disk(), withPeer);

  await review();
  await apply();
  await panel.getByText(/Values saved/).waitFor();
  assert.equal(await disk(), withPeer.replace(initial.trim(), revised.trim()));
  const doc = await call('document.open', { path: notes });
  assert.equal(doc.dirty, false);
  assert.equal(doc.history.at(-1).edits.length, 4);
  const [claim] = (await call('project.graph.read')).claims;
  assert.equal(claim.stale, false);
  assert.equal(claim.fileVersions[0].boundSha256, hash(current));
  const undone = await call('document.undoOwn', { documentId: doc.id, expectedRevision: doc.revision, expectedVersion: doc.version, changeId: 'undo-numbers' });
  assert.equal(undone.content, withPeer);
});
