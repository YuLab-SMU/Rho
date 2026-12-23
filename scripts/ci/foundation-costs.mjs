// Reproduce the four workloads on owned data. The Agent caller uses a real
// project grant. Only the reply stream is scripted. Timings are observations.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchCaptureBrowser } from '../../dist/capture/browser.js';
import { RhoService } from '../../dist/server.js';
import { RhoClient } from '../../dist/client.js';
import { BrowserClient } from '../../dist/browser.js';
import { standIn } from '../../test/support/stand-in.mjs';
import { firstTablePage } from './table-cost.mjs';
import { measureWrites, browserMeter, checkBudgets } from './foundation-metrics.mjs';

const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const folder = path.join('work', 'verification', commit);
const dirty = !!execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-costs-')));
// Counts and decoded bytes cap the cost of each completed episode. The
// independent cold Graph latency samples stay descriptive across machines.
const limits = {
  reads: { requests: 50, receivedBytes: 2_000_000, writtenBytes: 0, syncs: 0, snapshots: 15, kernelReads: 0 },
  shortHistory: { requests: 100, receivedBytes: 1_000_000, writtenBytes: 0, syncs: 0, walBytes: 1_250_000 },
  longHistory: { requests: 100, receivedBytes: 1_000_000, writtenBytes: 0, syncs: 0, walBytes: 1_250_000 },
  notebook: { walBytes: 32_000_000, lastCellMean: 65_000 },
};
const results = {};
import { reply } from './reply-stream.mjs';

async function coldGraph(person, projectId, same, other) {
  let done = false;
  const start = performance.now();
  const graph = person.call('project.graph.read', { projectId }).then(result => {
    assert.ok(result.revision && result.files.length);
    return Math.round(performance.now() - start);
  }).finally(() => { done = true; });
  async function longest(input) {
    let maximum = 0;
    do {
      await sleep(10);
      const before = performance.now();
      await person.call('document.read', input);
      maximum = Math.max(maximum, performance.now() - before);
    } while (!done);
    return Math.round(maximum);
  }
  const [graphMs, sameProjectMs, otherProjectMs] = await Promise.all([graph, longest(same), longest(other)]);
  return { graphMs, sameProjectMs, otherProjectMs };
}

async function overview(service, person, browser) {
  // Copy tracked application inputs only. Never open the checkout as a project.
  const project = await person.call('project.create', { name: 'sample' });
  const paths = execFileSync('git', ['ls-files', '-z', '--', 'README.md', 'src', 'web', 'scripts', 'test', 'docs'], { encoding: 'utf8' });
  for (const file of paths.split('\0').filter(Boolean)) {
    // A tracked file may be deleted in a local worktree before staging.
    const info = await fs.lstat(file).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!info?.isFile()) continue;
    const target = path.join(project.root, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(file, target);
  }
  async function open(p) {
    const { id } = await person.call('document.open', { projectId: p.id, path: 'README.md' });
    return { projectId: p.id, documentId: id };
  }
  const other = await person.call('project.create', { name: 'other' });
  await fs.writeFile(path.join(other.root, 'README.md'), 'Other project');
  const input = await open(project);
  results.coldGraph = await coldGraph(person, project.id, input, await open(other));
  const agent = new RhoClient(await service.agentConnection(project.id, 'reader', path.join(root, 'agent.json')));
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const measure = await browserMeter(page);
  await page.goto(service.url + '/#project=' + project.id + '&page=overview&panel=none');
  await page.locator('.overview-identity').waitFor();
  await page.getByRole('button', { name: 'Connection & access', exact: true }).click();
  const fileCount = page.locator('.nav-source .nav-row-count').first();
  const traffic = await measure(async () => {
    results.reads = await measureWrites(project.root, async () => {
      const start = performance.now();
      for (let i = 0; i < 60; i++) {
        await sleep(Math.max(0, start + i * 200 - performance.now()));
        assert.equal((await agent.call('document.read', input)).id, input.documentId);
      }
    }, { writerThread: true });
    const snapshot = await person.call('observation.snapshot', { projectId: project.id });
    assert.equal(snapshot.activity.entries.length, 60);
    const latest = snapshot.activity.entries.at(-1);
    await page.waitForFunction(at => document.querySelector('.connect-op-time')?.dateTime === at, latest.at);
    assert.equal(await page.locator('.connect-op-sub code').first().textContent(), 'document.read');
    await sleep(500);
  });
  assert.ok(traffic.calls['observation.snapshot'] && traffic.calls['project.entries']);
  Object.assign(results.reads, traffic, { snapshots: traffic.calls['observation.snapshot'], kernelReads: traffic.calls['kernel.read'] ?? 0 });
  if (process.env.RHO_COST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.RHO_COST_SCREENSHOTS, 'reads.png') });
  // A native write can also fire project.files.changed. Exercise that
  // mixed interval separately from the read-only request budget.
  const before = Number(await fileCount.textContent());
  assert.ok(before > 0);
  await fs.writeFile(path.join(project.root, 'src', 'external-note.md'), 'outside Rho');
  for (let i = 0; i < 16 && Number(await fileCount.textContent()) === before; i++) {
    await agent.call('document.read', input);
    await sleep(500);
  }
  assert.equal(Number(await fileCount.textContent()), before + 1);
  // Check refusal and recovery separately from the 60-call budget.
  await assert.rejects(agent.call('document.read', {}), e => e.error?.kind === 'invalid');
  await page.locator('.connect-op-item').first().locator('.connect-op-err').waitFor();
  assert.doesNotMatch(await page.locator('.connect-agent-row').first().innerText(), /README\.md/);
  if (process.env.RHO_COST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.RHO_COST_SCREENSHOTS, 'refusal.png') });
  await agent.call('document.read', input);
  const restored = await person.call('observation.snapshot', { projectId: project.id });
  const latest = restored.activity.entries.at(-1);
  assert.equal(latest.outcome, 'returned');
  await page.waitForFunction(at => document.querySelector('.connect-op-item.returned .connect-op-time')?.dateTime === at, latest.at);
  if (process.env.RHO_COST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.RHO_COST_SCREENSHOTS, 'recovery.png') });
  await page.close();
}

async function seed(person, name, count) {
  const project = await person.call('project.create', { name });
  const projectId = project.id;
  const first = await person.call('conversation.start', { projectId, changeId: 'first', text: 'Start' });
  const conversationId = first.conversation.conversationId;
  await finished(person, projectId, conversationId);
  return { project, conversationId, count, name };
}

async function finished(person, projectId, conversationId) {
  const read = () => person.call('conversation.read', { projectId, conversationId, limit: 1 });
  for (let i = 0; i < 300; i++) {
    const last = (await read()).turns.at(-1);
    if (last?.state !== 'running') {
      assert.equal(last?.state, 'completed', last?.problem);
      return last;
    }
    await sleep(100);
  }
  throw new Error('No final reply');
}

async function conversation(service, person, browser, { project, conversationId, count, name }) {
  const projectId = project.id;
  // Seed a fixed amount of old text outside the measured interval. Keep the
  // real session, file layout and message schema produced by this build.
  const { store, conversations } = service.plugins.records.get(projectId);
  const record = conversations.load(conversationId);
  record.turns = Array.from({ length: count }, (_, i) => ({
    ...record.turns[0], id: 'old-' + i, changeId: 'previous-' + i, text: 'Earlier question ' + i,
    steps: [{ kind: 'text', at: record.createdAt, text: 'Prior result. '.repeat(3500) }],
  }));
  const summary = conversations.index().conversations[0];
  ++record.version;
  await conversations.write(record, 0, { ...summary, turns: count, version: record.version });
  const loaded = await person.call('conversation.read', { projectId, conversationId });
  assert.equal(loaded.turns.length, count);
  assert.equal(loaded.turns.at(-1).text, 'Earlier question ' + (count - 1));
  const historyBytes = Buffer.byteLength(JSON.stringify(record));
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const measure = await browserMeter(page);
  await page.goto(service.url + '/#project=' + projectId + '&page=overview&panel=agent&conversation=' + conversationId);
  await page.locator('.conversation [data-user-text]').last().waitFor();
  let storage;
  const traffic = await measure(async () => {
    await store.checkpoint();
    storage = await measureWrites(project.root, async () => {
      await person.call('conversation.send', { projectId, conversationId, changeId: 'answer', text: 'Continue' });
      // Check progress before the durable completion, not just the final reload.
      await page.locator('.conversation').getByText('Part 9 ', { exact: false }).first().waitFor();
      assert.equal((await person.call('conversation.read', { projectId, conversationId, limit: 1 })).turns.at(-1).state, 'running');
      const last = await finished(person, projectId, conversationId);
      assert.equal(last.steps.map(step => step.text).join('').length, 1800);
    }, { writerThread: true });
    storage.walBytes = (await fs.stat(path.join(project.root, '.rho/db/records.sqlite-wal'))).size;
    assert.ok(storage.walBytes > 0);
    await page.locator('.conversation').getByText('Part 39', { exact: false }).first().waitFor();
    await page.locator('.overview-identity').waitFor();
    await page.getByText('Latest answer', { exact: true }).first().waitFor();
    await sleep(500);
  });
  results[name] = { historyBytes, ...storage, ...traffic };
  if (process.env.RHO_COST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.RHO_COST_SCREENSHOTS, name + '.png') });
  await page.close();
}

// Count WAL frames between checkpoints. Database merges and filesystem
// overhead are measured independently from these reproducible CI budgets.
async function notebook(service, person) {
  const project = await person.call('project.create', { name: 'notebook' });
  const run = i => person.call('kernel.run', { projectId: project.id,
    language: 'python', code: 'print(1)', changeId: 'cell-' + i, waitMs: 30000 });
  const store = service.plugins.records.get(project.id).store;
  assert.equal((await run(0)).cell.state, 'done');
  const blocks = [];
  for (let i = 0; i < 10; ++i) {
    await store.checkpoint();
    for (let j = 1; j <= 49; ++j) {
      const { cell } = await run(i * 49 + j);
      assert.equal(cell.state, 'done');
      assert.equal(cell.outputs[0].text, '1\n');
    }
    blocks.push((await fs.stat(path.join(project.root, '.rho/db/records.sqlite-wal'))).size);
  }
  assert.ok(Math.min(...blocks) > 0 && blocks.at(-1) <= 1.4 * blocks[0]);
  results.notebook = { walBytes: blocks.reduce((a, b) => a + b), firstCellMean: Math.round(blocks[0] / 49),
    lastCellMean: Math.round(blocks.at(-1) / 49), blocks };
}

try {
  const claude = await standIn(path.join(root, 'agent.mjs'), reply, { exe: true });
  const config = { root, storage: { checkpointPages: 8192, walBytes: 64 * 1024 * 1024 }, stateDir: path.join(root, '.service'), coreBinary: '/missing', rscript: '/missing', claude, agentBackend: 'claude-cli' };
  const initial = await new RhoService(config).start();
  const histories = [];
  try {
    const person = new BrowserClient({ url: initial.url });
    histories.push(await seed(person, 'shortHistory', 4), await seed(person, 'longHistory', 48));
  } finally { await initial.close(); }
  const service = await new RhoService(config).start();
  try {
    const { browser } = await launchCaptureBrowser();
    try {
      const person = new BrowserClient({ url: service.url });
      await overview(service, person, browser);
      results.table = await firstTablePage(new RhoClient({ url: service.url, token: service.adminToken }));
      for (const history of histories) await conversation(service, person, browser, history);
    } finally { await browser.close(); }
    assert.ok(results.longHistory.walBytes <= 1.25 * results.shortHistory.walBytes);
    await notebook(service, new BrowserClient({ url: service.url }));
  } finally { await service.close({ stopSessions: true }); }
} finally {
  console.log(JSON.stringify(results, null, 2));
  await fs.rm(root, { recursive: true, force: true });
}
await fs.mkdir(folder, { recursive: true });
await fs.writeFile(path.join(folder, 'foundation-costs.json'), JSON.stringify({
  commit, dirty, node: process.version, platform: process.platform, arch: process.arch, limits, results,
}, null, 2) + '\n');
checkBudgets(results, limits);
