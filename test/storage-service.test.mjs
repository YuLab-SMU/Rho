import { feedbackFixture } from './support/feedback.mjs';
import test from 'node:test';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { BrowserClient } from '../dist/browser.js';
import { RhoClient } from '../dist/client.js';
import { checkProjectFormat } from '../dist/project-format.js';
import { rehearsal } from '../dist/storage/rehearsal.js';
import { createSandbox, exportLegacy, rollback, upgrade } from '../dist/storage/preview.js';
import { standIn } from './support/stand-in.mjs';

async function fixture(t, format = 4) {
  const lab = await createSandbox();
  const home = await fs.mkdtemp(path.join(path.dirname(lab.root), 'rho-rehearsal-'));
  const remove = root => fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  t.after(() => Promise.all([remove(home), remove(lab.root)]));
  const claude = await standIn(path.join(home, 'agent.mjs'), `#!/usr/bin/env node
import fs from 'node:fs';
fs.appendFileSync(${JSON.stringify(path.join(home, 'starts'))}, '1');
const session_id = process.argv[process.argv.indexOf('--session-id') + 1];
const out = item => console.log(JSON.stringify({ session_id, ...item }));
process.stdin.resume().on('end', () => {
  out({ type: 'system', subtype: 'init', model: 'fixture' });
  out({ type: 'assistant', message: { content: [{ type: 'text', text: 'answer 你好' }] } });
  out({ type: 'result', subtype: 'success', result: 'answer 你好', is_error: false, num_turns: 1 });
});
`, { exe: true });
  const config = { root: lab.root, stateDir: path.join(home, '.service'), agentBackend: 'claude-cli', claude, rscript: '/missing', coreBinary: '/missing' };
  await fs.writeFile(path.join(lab.root, 'draft.md'), 'first');
  const { projectId } = await upgrade(lab, format);
  async function run(check) {
    const service = await rehearsal(lab, config).start();
    try {
      const admin = new RhoClient({ url: service.url, token: service.adminToken });
      assert.equal((await admin.call('project.open', { path: lab.root })).id, projectId);
      const person = new BrowserClient({ url: service.url });
      const call = (name, body = {}) => person.call(name, { projectId, ...body });
      await check({ call, admin, service, records: service.plugins.records.get(projectId) });
    } finally { await service.close(); }
    await assert.rejects(checkProjectFormat(lab.root), { kind: 'unavailable' });
  }
  return { lab, home, projectId, run, async export() {
    const root = await exportLegacy(lab);
    t.after(() => remove(root));
    await checkProjectFormat(root);
    return name => fs.readFile(path.join(root, '.rho', name), 'utf8').then(JSON.parse);
  } };
}

test('an acknowledged record-backed cell survives service exit without redelivery', { timeout: 70000 }, async t => {
  const { lab, home, projectId } = await fixture(t);
  const code = "with open('counter.txt', 'a') as f:\n    f.write('x')\nprint('kept')";
  const child = fork(new URL('./fixtures/kernel-exit.mjs', import.meta.url),
    [home, 'records', code, '', JSON.stringify(lab)], { timeout: 40000 });
  let acknowledged;
  child.once('message', reply => { acknowledged = reply; });
  const [exit] = await once(child, 'exit');
  const service = await rehearsal(lab, { root: lab.root, stateDir: path.join(home, '.service'),
    keepSessions: true, ephemeralState: false, python: process.env.RHO_PYTHON }).start();
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    assert.equal((await admin.call('project.open', { path: lab.root })).id, projectId);
    const person = new BrowserClient({ url: service.url });
    const call = (name, body) => person.call('kernel.' + name, { projectId, ...body });
    assert.equal(exit, 42);
    const state = await call('read');
    const original = state.cells.find(cell => cell.changeId === 'once');
    assert.equal(original.cellId, acknowledged.cellId);
    assert.equal(original.sessionId, acknowledged.sessionId);
    assert.equal(original.state, 'done');
    assert.ok(state.checkpoints.some(c => c.checkpointId === acknowledged.checkpoint.checkpointId));
    const input = { code, changeId: 'once', language: 'python', waitMs: 15000 };
    assert.equal((await call('run', input)).cell.cellId, original.cellId);
    await assert.rejects(call('run', { ...input, code: '0' }), /already names a different cell/);
    assert.equal(await fs.readFile(path.join(lab.root, 'counter.txt'), 'utf8'), 'x');
  } finally { await service.close({ stopSessions: true }); }
});

test('a Console command keeps its one receipt through removal, reopening, restart and export', async t => {
  const f = await fixture(t);
  const command = { changeId: 'cmd-once', command: 'echo hit>> hits.txt' };
  let id;
  await f.run(async ({ call, admin, records }) => {
    id = (await call('console.run', command)).command.commandId;
    const until = Date.now() + 10000;
    while ((await call('console.list')).commands[0].state === 'running') {
      assert.ok(Date.now() < until);
      await wait(30);
    }
    assert.equal(records.value('plugins/console/commands.json')[0].commandId, id);
    await call('project.remove');
    await assert.rejects(call('console.list'), error => error.error?.kind === 'not_found');
    assert.equal((await admin.call('project.open', { path: f.lab.root })).id, f.projectId);
    assert.equal((await call('console.list')).commands[0].commandId, id);
    assert.ok((await call('document.open', { path: 'draft.md' })).id);
  });
  await f.run(async ({ call }) => {
    const retried = await Promise.all(Array.from({ length: 4 }, () => call('console.run', command)));
    assert.ok(retried.every(result => result.command.commandId === id));
    assert.equal((await call('console.list')).commands.length, 1);
    await assert.rejects(call('console.run', { ...command, command: 'echo different' }));
  });
  assert.equal((await fs.readFile(path.join(f.lab.root, 'hits.txt'), 'utf8')).trim(), 'hit');
  const read = await f.export();
  assert.equal((await read('plugins/console/commands.json'))[0].commandId, id);
  assert.equal((await read('plugins/console/receipts.json'))[0].commandId, id);
});

test('rehearsal serves original turns and Notebook cells over HTTP across restart', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  const message = { changeId: 'once', text: 'hello' };
  const code = { language: 'python', code: 'print(6 * 7)', changeId: 'run', waitMs: 10000 };
  let conversationId, cellId;
  await f.run(async ({ call, records }) => {
    const save = records.conversations.write.bind(records.conversations);
    let resume, finishing;
    const pause = new Promise(resolve => { resume = resolve; });
    const pending = new Promise(resolve => { finishing = resolve; });
    records.conversations.write = async (conversation, ...args) => {
      if (conversation.turns.at(-1)?.state === 'completed') {
        finishing();
        await pause;
      }
      return save(conversation, ...args);
    };
    try {
      conversationId = (await call('conversation.start', message)).conversation.conversationId;
      await Promise.race([pending, wait(12000, null, { ref: false }).then(() => assert.fail('missing final write'))]);
      const current = await call('conversation.read', { conversationId, limit: 1 });
      assert.equal(current.conversation.state, 'running');
      assert.equal(current.turns[0].state, 'running');
      assert.equal(current.conversation.version, records.conversations.load(conversationId).version);
    } finally { resume(); }
    for (let i = 0; i < 200; i++) {
      if ((await call('conversation.read', { conversationId })).turns[0]?.state !== 'running') break;
      await wait(40);
    }
    const conversation = records.conversations.load(conversationId);
    assert.equal(conversation.turns[0].state, 'completed', conversation.turns[0].problem);
    assert.equal(conversation.turns[0].steps.at(-1).text, 'answer 你好');
    const events = records.events().events.filter(e => e.type === 'conversation.changed');
    assert.equal(events.length, conversation.version);
    assert.ok(events.every(e => e.principal === 'browser:local'));
    const { cell } = await call('kernel.run', code);
    cellId = cell.cellId;
    assert.match(JSON.stringify(cell), /42/);
    assert.equal(records.kernel.read().cells.length, 1);
    assert.ok(records.events().events.filter(e => e.type === 'kernel.changed').every(e => e.principal === 'browser:local'));
  });
  await f.run(async ({ call }) => {
    assert.equal((await call('kernel.read')).cells[0].cellId, cellId);
    assert.equal((await call('kernel.run', code)).cell.cellId, cellId);
    assert.equal((await call('conversation.start', message)).conversation.conversationId, conversationId);
    assert.equal((await call('conversation.read', { conversationId })).turns.length, 1);
  });
  assert.equal(await fs.readFile(path.join(f.home, 'starts'), 'utf8'), '1');
  await assert.rejects(rollback(f.lab), { kind: 'conflict' });
  const read = await f.export();
  assert.equal((await read('rho/conversations/' + conversationId + '.json')).turns[0].state, 'completed');
  assert.equal((await read('plugins/kernel/state.json')).cells[0].cellId, cellId);
});

test('the shared draft, its base, feedback, references and table survive the service lease', async t => {
  const f = await fixture(t);
  let resource, annotationId, documentId, version, text;
  await f.run(async ({ service, records }) => {
    const episode = await feedbackFixture(f.home, service, 'store', { id: f.projectId, root: f.lab.root });
    const first = await episode.submit();
    assert.deepEqual(await episode.submit(), first);
    annotationId = first.annotation.annotationId;
    resource = episode.input.anchor.resource;
    documentId = episode.draft.id;
    version = episode.draft.version;
    text = episode.draft.content;
    const documents = records.store.owner('documents');
    const record = suffix => documents.read('metadata', 'plugins/documents/' + documentId + suffix);
    assert.equal(record('.base').version, record('.json').version);
    for (const key of ['rho/bindings.json', 'rho/task-routing.json', 'plugins/resources.json',
        'plugins/agent/delivery.json', 'plugins/annotations/state.json']) {
      assert.ok(records.value(key), key);
    }
    for (const key of records.names(4)) {
      const physical = key.replace(/^rho\//, 'db/state/');
      await assert.rejects(fs.stat(path.join(f.lab.root, '.rho', physical)), { code: 'ENOENT' }, key);
    }
  });
  await f.run(async ({ call }) => {
    const draft = await call('document.read', { documentId });
    assert.equal(draft.content, text);
    assert.equal(draft.version, version);
    assert.equal((await call('annotation.read', { annotationId })).annotationId, annotationId);
    const page = await call('data.page', { resource, offset: 0, limit: 10 });
    assert.equal(page.rows[0].score, 180);
    const graph = await call('project.graph.read');
    assert.ok(JSON.stringify(graph).includes(annotationId));
  });
  const read = await f.export();
  assert.equal((await read('plugins/documents/' + documentId + '.json')).content, text);
  assert.equal((await read('plugins/annotations/state.json'))[0].annotationId, annotationId);
});

test('record observations do not wait for an unrelated queued writer and see only committed drafts', async t => {
  const f = await fixture(t);
  await f.run(async ({ admin, call, records, service }) => {
    const projectId = f.projectId;
    const doc = await admin.call('document.open', { projectId, path: 'draft.md' });
    const agent = new RhoClient(await service.agentConnection(projectId, 'reader', path.join(f.home, 'reader.json')));
    const owners = service.plugins.project(f.lab.root, projectId);
    const documents = owners.documents;
    const write = documents.edit.bind(documents);
    let proceed, started;
    const gate = new Promise(resolve => { proceed = resolve; });
    const staged = new Promise(resolve => { started = resolve; });
    documents.edit = async (...args) => {
      const value = await write(...args);
      started();
      await gate;
      return value;
    };
    const input = { projectId, documentId: doc.id, expectedVersion: 1, edits: [{ from: 0, to: 0, insert: 'changed ' }], undoGroup: 'draft' };
    const update = admin.call('document.edit', input);
    try {
      await Promise.race([staged, update.then(() => assert.fail('no staged edit'))]);
      const before = records.store.revision();
      const read = await Promise.race([
        agent.call('document.read', { projectId, documentId: doc.id }),
        wait(2500, null, { ref: false }),
      ]);
      assert.equal(read?.content, 'first');
      assert.equal(records.store.revision().activity, before.activity + 1);
      assert.equal(records.store.revision().cursor, before.cursor + 1);
      const observations = await Promise.race([
        Promise.all([
          call('observation.snapshot', { parts: ['documents', 'operations'] }),
          call('project.runs'), call('conversation.list'), call('resource.list'),
          call('console.list'), call('console.events'), call('notes.branches'),
          call('project.entries', { overview: true }), call('extension.list'), call('project.graph.read', { claimsOnly: true }),
          admin.call('action.list', { projectId }),
        ]),
        wait(4000, null, { ref: false }),
      ]);
      assert.ok(observations, 'a read queued behind an unrelated draft edit');
      const [snapshot, runs] = observations;
      assert.equal(snapshot.documents.find(d => d.id === doc.id).version, 1);
      assert.deepEqual(snapshot.operations, []);
      assert.deepEqual(runs.runs, []);
    } finally { proceed(); }
    const changed = await update;
    assert.equal(changed.content, 'changed first');
    const saved = records.store.owner('documents').read('metadata', 'plugins/documents/' + doc.id + '.json');
    assert.equal(records.store.revision().version, saved.version);
    assert.equal(records.events().events.at(-1).type, 'document.changed');
    documents.edit = async (...args) => { await write(...args); throw Error('abort after staging'); };
    const prior = records.store.revision();
    await assert.rejects(admin.call('document.edit', { ...input, expectedVersion: 2 }));
    assert.deepEqual(records.store.revision(), prior);
    assert.equal((await documents.read(doc.id)).content, 'changed first');
  });
});

test('restore switches all owner metadata once after writing verified files', async t => {
  const source = await fixture(t);
  let id, resource;
  await source.run(async ({ admin, service }) => {
    const owners = service.plugins.project(source.lab.root, source.projectId);
    id = (await owners.documents.open('draft.md', 'operator')).id;
    await fs.writeFile(path.join(source.lab.root, 'data.csv'), 'value\n123\n');
    resource = await owners.files.register('data.csv', {}, 'available');
    await admin.call('workspace.export', { projectId: source.projectId, destination: 'snapshot', format: 3 });
  });
  const target = await fixture(t);
  await fs.cp(path.join(source.lab.root, 'snapshot'), path.join(target.lab.root, 'snapshot'), { recursive: true });
  await target.run(async ({ service, admin, records }) => {
    const project = service.state.projects.find(p => p.id === target.projectId);
    const { workspace } = service.runtimes.get(project).base;
    const revision = records.store.revision();
    for (const faultInjectAfter of ['documents', 'files', 'compositions']) {
      await assert.rejects(workspace.restore('snapshot', 'operator', { faultInjectAfter }), /Injected crash/);
      assert.deepEqual(records.store.revision(), revision);
      assert.equal(records.value('plugins/resources.json'), undefined);
      assert.equal(records.value('plugins/documents/' + id + '.json'), undefined);
    }
    assert.equal(await fs.readFile(path.join(target.lab.root, '.rho/plugins/restored', resource.id, resource.version), 'utf8'), 'value\n123\n');
    const report = await admin.call('workspace.restore', { projectId: target.projectId, source: 'snapshot' });
    assert.equal(report.execution, 'not-replayed');
    const event = records.events().events.at(-1);
    assert.equal(event.type, 'workspace.restored');
    const version = records.store.owner('files').read('metadata', 'plugins/resources.json').version;
    assert.equal(records.store.owner('documents').read('metadata', 'plugins/documents/' + id + '.json').version, version);
    assert.equal(records.store.owner('rho').read('metadata', 'rho/interactions.json').version, version);
    assert.equal(records.events().events.filter(row => row.type === 'workspace.restored').length, 1);
  });
  await target.run(async ({ call }) => assert.equal((await call('document.read', { documentId: id })).content, 'first'));
});

test('a missing or failing record store cannot split project history or acknowledge a partial change', async t => {
  const f = await fixture(t);
  const id = 'c-0123456789abcdef';
  await f.run(async ({ service, records }) => {
    const p = service.state.projects.find(project => project.id === f.projectId);
    const chat = service.conversations;
    const at = new Date().toISOString();
    const c = { format: 2, id, version: 0, createdAt: at, updatedAt: at, title: '回归',
      changeId: 'same', requestDigest: 'original', principal: 'browser:local', client: 'browser',
      turns: [{ id: 'one', sentAt: at, state: 'running', text: 'keep', steps: [] }] };
    const initial = structuredClone(c);
    const revision = records.store.revision();
    service.plugins.records.delete(p.id);
    try {
      for (const operation of [
        () => chat.write(p, c), () => chat.list(p), () => chat.read(p, { conversationId: id }),
        () => chat.livingOrphans(p), () => chat.reconcileAfterProcessLoss([p]),
        () => service.projectActivity(p), () => service.events(p),
      ]) await assert.rejects(operation(), { kind: 'storage' });
      assert.throws(() => service.hosts.kernelFor(p), { kind: 'storage' });
    } finally { service.plugins.records.set(p.id, records); }
    const write = records.conversations.write;
    records.conversations.write = async () => { throw Error('writer unavailable'); };
    try { await assert.rejects(chat.write(p, c), /writer unavailable/); }
    finally { records.conversations.write = write; }
    assert.deepEqual(c, initial);
    assert.deepEqual(records.store.revision(), revision);
    assert.equal(records.conversations.load(id), null);
    assert.deepEqual(records.conversations.index().conversations, []);
    await chat.write(p, c);
    assert.equal(c.version, 1);
    assert.equal(records.conversations.index().conversations[0].state, 'running');
    assert.equal(records.events().events.filter(e => e.subject === id).length, 1);
  });
  await f.run(async ({ records, call }) => {
    const page = await call('conversation.read', { conversationId: id, turnId: 'one' });
    assert.equal(page.turns[0].state, 'unknown');
    assert.equal(page.turns[0].text, 'keep');
    assert.equal(records.conversations.load(id).version, 2);
    assert.equal(records.conversations.index().conversations[0].state, 'unknown');
    assert.equal(records.events().events.filter(e => e.subject === id).length, 2);
    for (const name of ['conversations', 'activity.json', 'events.json', 'operations']) {
      await assert.rejects(fs.stat(path.join(f.lab.root, '.rho/db/state', name)), { code: 'ENOENT' });
    }
    await assert.rejects(fs.stat(path.join(f.home, 'starts')), { code: 'ENOENT' });
  });
});
