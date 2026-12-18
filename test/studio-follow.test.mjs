import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { RhoService } from '../dist/server.js';
import { BrowserClient } from '../dist/browser.js';
import { CheckedClient } from './checked-client.mjs';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

// An ACP peer drives a real conversation. Each signal comes from the test
// directory outside the project and waits for an observable UI transition.
const peer = String.raw`import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
const until = async name => { while (!fs.existsSync('../' + name)) await wait(40); };
const send = data => console.log(JSON.stringify({ jsonrpc: '2.0', ...data }));
createInterface({ input: process.stdin }).on('line', async line => {
  const { id, method } = JSON.parse(line), reply = result => send({ id, result });
  const sessionId = 'orders';
  const update = update => send({ method: 'session/update', params: { sessionId, update } });
  const say = (messageId, text) => update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } });
  if (method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
  if (method === 'session/new') return reply({ sessionId });
  if (method !== 'session/prompt') return;
  say('plan', 'Checking');
  await until('more');
  say('plan', ' regional totals.');
  await until('exports');
  update({ sessionUpdate: 'tool_call', toolCallId: 'a', title: 'Terminal', kind: 'execute', status: 'pending', rawInput: { command: 'node export.js' } });
  fs.mkdirSync('results');
  for (let i = 0; i < 12; i++) fs.writeFileSync('results/export-' + i + '.tsv', 'region\titems\nnorth\t' + i + '\n');
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed' });
  say('found', 'See results/export-10.tsv.');
  await until('report');
  update({ sessionUpdate: 'tool_call', toolCallId: 'b', title: 'Terminal', kind: 'execute', status: 'pending', rawInput: { command: 'node report.js' } });
  fs.writeFileSync('report.md', '# Regional totals\n');
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'b', status: 'completed' });
  say('done', 'Wrote report.md.');
  await until('finish');
  reply({ stopReason: 'end_turn' });
});
`;

test('Graph follows text before files exist and Studio keeps a selected table as a report arrives', async t => {
  let launched;
  try { launched = await launchCaptureBrowser('auto'); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  const { browser } = launched;
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-follow-')));
  const file = path.join(root, 'peer.mjs'), command = { file: process.execPath, args: [file] };
  const signal = name => fs.writeFile(path.join(root, name), '');
  const service = new RhoService({
    root, stateDir: path.join(root, 'state'), example: false, coreBinary: '/missing', rscript: '/missing',
    codexAcp: { command }, claudeAcp: { command, env: { HOME: root, USERPROFILE: root } }, conversations: { stopGraceMs: 300 },
  });
  try {
    await fs.mkdir(path.join(root, 'Orders'));
    await fs.writeFile(file, peer);
    await service.start();
    const client = new CheckedClient({ url: service.url, token: service.adminToken });
    const person = new BrowserClient({ url: service.url });
    const project = await client.call('project.open', { path: 'Orders' });
    const { conversation } = await person.call('conversation.start', { projectId: project.id, changeId: 'orders', text: 'Check regional totals.' });
    const page = await browser.newPage({ viewport: { width: 1400, height: 860 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const url = service.url + '/#project=' + project.id + '&conversation=' + conversation.conversationId;
    await page.goto(url + '&page=graph&panel=none');
    const words = page.getByRole('region', { name: 'Conversation updates' });
    await expect(words).toContainText('Checking', { timeout: 15000 });
    await signal('more');
    await expect(words).toContainText('Checking regional totals.');
    await signal('exports');
    await expect(words).toContainText('See results/export-10.tsv.');
    const group = page.locator('.lg-bundle.output').first();
    await group.click({ timeout: 15000 });
    // On a fast filesystem some changes can predate the tool receipt.
    // They belong to the message and need not be in the command's stack.
    const member = (await group.getAttribute('title')).split('\n')[0].split('/').at(-1);
    await expect(page.locator('[data-kind=file]').filter({ hasText: member }).first()).toBeVisible();
    await group.click();
    await words.getByRole('button', { name: 'results/export-10.tsv', exact: true }).click();
    await expect(page.locator('.graph-body.inspecting')).toBeVisible();
    await expect(page.locator('[data-kind=file]').filter({ hasText: 'export-10.tsv' }).first()).toBeVisible();
    await words.getByRole('button', { name: 'Previous update' }).click();
    await expect(words).toContainText('Checking regional totals.');
    await expect(page.locator('.graph-body.inspecting')).toHaveCount(0);

    await page.goto(url + '&page=studio');
    await page.reload();
    const pick = page.getByLabel('Inspect an output');
    await pick.selectOption({ label: 'results/export-8.tsv' }, { timeout: 15000 });
    const row = page.locator('.ag-row:visible').first();
    await expect(row).toContainText('north', { timeout: 15000 });
    await expect(row).toContainText('8');
    await signal('report');
    await expect(pick.locator('option')).toContainText(['report.md'], { timeout: 15000 });
    await expect(page.getByRole('tab', { selected: true, name: /export-8\.tsv/ })).toBeVisible();
    await expect(row).toContainText('north');
    await signal('finish');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
