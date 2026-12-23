// Committed WAL bytes between explicit checkpoints. Does not include writes
// to the main file during checkpoint, filesystem amplification or child I/O.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { RhoService } from '../../dist/server.js';
import { tmpdir } from 'node:os';
import { BrowserClient } from '../../dist/browser.js';
import { RhoClient } from '../../dist/client.js';
import { digest } from '@rho-workspace/plugin-contracts';
import { Conversations } from '../../dist/conversations.js';
import { exportLegacy, openRecords, upgrade } from '../../dist/storage/migration.js';
import { standIn } from '../../test/support/stand-in.mjs';
import { measureWrites } from './foundation-metrics.mjs';
import { reply } from './reply-stream.mjs';

const old = process.argv[2];
const parent = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-activity-')));
const root = path.join(parent, 'project');
const project = { root, name: 'rehearsal', id: digest(root).slice(0, 32) };
const db = path.join(root, '.rho/db/records.sqlite');
const wal = async () => (await fs.stat(db + '-wal')).size;
const claude = await standIn(path.join(parent, 'agent.mjs'), reply, { exe: true });
async function finished(owner, id, target = project) {
  for (let n = 0; n < 300; n++) {
    const turn = (await owner.read(target, { conversationId: id, limit: 1 })).turns.at(-1);
    if (turn.state !== 'running') { assert.equal(turn.state, 'completed', turn.problem); return turn; }
    await sleep(100);
  }
  throw Error('Scripted answer timed out.');
}
const inputs = [];
async function prepare() {
  const dir = path.join(root, '.rho/rho/conversations');
  // Start from an actual exported legacy project. Production conversations
  // cannot be switched to a separate file writer just to generate fixtures.
  const source = { ...project, root: path.join(parent, 'source') };
  await fs.mkdir(path.join(source.root, '.rho/rho'), { recursive: true });
  await upgrade(source);
  const session = await openRecords(source);
  const seed = new Conversations({
    records: () => session.layout.conversations,
    grant: async () => ({ principal: 'agent:reader', file: path.join(parent, 'reader.json') }),
  }, claude, {}, { backend: 'claude-cli' });
  try {
    for (const count of [4, 48]) {
      const first = await seed.start(source, 'browser:local', { changeId: 'first-' + count, text: 'Start' });
      const id = first.conversation.conversationId;
      await finished(seed, id, source);
      inputs.push({ id, count });
    }
  } finally {
    try { await seed.close(); } finally { await session.close(); }
  }
  await exportLegacy(source, root);
  const read = async name => JSON.parse(await fs.readFile(path.join(dir, name + '.json'), 'utf8'));
  const index = await read('index');
  for (const input of inputs) {
    const { id, count } = input, record = await read(id);
    record.turns = Array.from({ length: count }, (_, i) => ({
      ...record.turns[0], id: 'old-' + i, changeId: 'previous-' + i, text: 'Earlier question ' + i,
      steps: [{ kind: 'text', at: record.createdAt, text: 'Prior result. '.repeat(3500) }],
    }));
    const body = JSON.stringify(record);
    input.historyBytes = Buffer.byteLength(body);
    await fs.writeFile(path.join(dir, id + '.json'), body);
    index.conversations.find(c => c.conversationId === id).turns = count;
  }
  await fs.writeFile(path.join(dir, 'index.json'), JSON.stringify(index));
}
async function cost() {
  const home = await fs.mkdtemp(path.join(path.dirname(root), 'rho-activity-'));
  const service = new RhoService({ root, example: false, stateDir: path.join(home, '.service'), claude, agentBackend: 'claude-cli',
    keepSessions: true, kernel: { outputBatchCells: 1 }, python: process.env.RHO_PYTHON,
    rscript: '/missing', coreBinary: '/missing' });
  try {
    await service.start();
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const { id: projectId } = await admin.call('project.open', { path: root });
    const browser = new BrowserClient({ url: service.url });
    const call = (name, body) => browser.call(name, { projectId, ...body });
    const chat = { read: (_, body) => call('conversation.read', body) };
    const layout = service.plugins.records.get(projectId), store = layout.store;
    const agent = new RhoClient(await service.agentConnection(projectId, 'reader', path.join(home, 'reader.json')));
    await fs.writeFile(path.join(root, 'sample.md'), 'keep');
    const { id: documentId } = await admin.call('document.open', { projectId, path: 'sample.md' });
    const reads = await measureWrites(root, async () => {
      for (let i = 0; i < 60; ++i) assert.equal((await agent.call('document.read', { projectId, documentId })).content, 'keep');
    }, { writerThread: true });
    assert.equal(reads.syncs, 0);
    assert.equal(layout.activity.read().entries.filter(row => row.documentId === documentId).length, 60);
    console.log('Activity', reads);
    for (const input of inputs) {
      const { id, count } = input;
      assert.equal((await chat.read(project, { conversationId: id })).turns.length, count);
      await store.checkpoint();
      await call('conversation.send', { conversationId: id, changeId: 'answer', text: 'Continue' });
      const last = await finished(chat, id);
      assert.equal(last.steps.map(s => s.text).join('').length, 1800);
      input.wal = await wal();
      console.log('Conversation', input.historyBytes, input.wal);
    }
    assert.ok(Math.max(...inputs.map(i => i.wal)) <= 1.25 * Math.min(...inputs.map(i => i.wal)));
    const run = i => call('kernel.run', { language: 'python', code: 'print(1)', changeId: 'cell-' + i, waitMs: 30000 });
    const large = await call('kernel.run', { language: 'python', code: 'print("x" * 8192)', changeId: 'paged', waitMs: 30000 });
    assert.equal(large.cell.state, 'done');
    assert.equal(layout.kernel.read().cells.format, 2);
    assert.equal((await run(0)).cell.state, 'done');
    const averages = [];
    for (let block = 0; block < 10; ++block) {
      await store.checkpoint();
      for (let i = 1; i <= 49; ++i) {
        const { cell } = await run(block * 49 + i);
        assert.equal(cell.state, 'done');
        assert.equal(cell.outputs[0].text, '1\n');
      }
      averages.push(Math.round(await wal() / 49));
    }
    console.log('WAL bytes per cell by block', averages);
    assert.ok(averages.at(-1) <= 1.4 * averages[0]);
  } finally {
    try { await service.close({ stopSessions: true }); }
    finally { await fs.rm(home, { recursive: true, force: true }); }
  }
}
async function oldReader(copy) {
  const load = file => import(pathToFileURL(path.resolve(old, 'dist', file + '.js')));
  const { RhoService } = await load('server'), { RhoClient } = await load('client'), { BrowserClient } = await load('browser');
  const container = await fs.mkdtemp(path.join(path.dirname(copy), 'rho-legacy-check-'));
  await fs.rename(copy, path.join(container, 'project'));
  try {
    const service = await new RhoService({ root: container, stateDir: path.join(container, '.service'), coreBinary: '/missing', rscript: '/missing', example: false }).start();
    try {
      const client = new RhoClient({ url: service.url, token: service.adminToken });
      const { id: projectId } = await client.call('project.open', { path: 'project' });
      const browser = new BrowserClient({ url: service.url });
      const state = JSON.parse(await fs.readFile(path.join(container, 'project/.rho/plugins/kernel/state.json'), 'utf8'));
      const page = state.cells.find(c => c.changeId === 'paged');
      const sealed = await browser.call('kernel.read', { projectId, cellId: page.cellId });
      assert.equal(sealed.cells.find(c => c.cellId === page.cellId).outputs.map(o => o.text).join(''), 'x'.repeat(8192) + '\n');
      const notebook = await browser.call('kernel.read', { projectId });
      assert.equal(notebook.cells.at(-1).outputs[0].text, '1\n');
      assert.equal(notebook.cells.at(-1).changeId, 'cell-490');
      for (const { id, count } of inputs) {
        const { turns } = await browser.call('conversation.read', { projectId, conversationId: id });
        assert.equal(turns.length, count + 1);
        assert.equal(turns.at(-1).steps.map(s => s.text).join('').length, 1800);
      }
      const draft = await client.call('document.open', { projectId, path: 'sample.md' });
      assert.equal(draft.content, 'keep');
      console.log('Legacy reader verified both conversations, a sealed output and cell-490.');
    } finally { await service.close({ stopSessions: true }); }
  } finally { await fs.rm(container, { recursive: true, force: true }); }
}
try {
  await prepare();
  await cost();
  const copy = await exportLegacy({ root });
  try { if (old) await oldReader(copy); }
  finally { await fs.rm(copy, { recursive: true, force: true }); }
} finally { await fs.rm(parent, { recursive: true, force: true }); }
