import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RhoService } from '../dist/server.js';
import { BrowserClient } from '../dist/browser.js';
import { RhoClient } from '../dist/client.js';
import { projectNotesPath } from '../dist/project-notes.js';

async function relay(t, documents) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-relay-')));
  const root = path.join(base, 'projects'), dir = path.join(root, 'monthly');
  await fs.mkdir(dir, { recursive: true });
  let service;
  t.after(async () => {
    await service?.close({ stopSessions: true });
    await fs.rm(base, { recursive: true, force: true });
  });
  async function connect() {
    await service?.close({ stopSessions: true });
    service = await new RhoService({ root, stateDir: path.join(base, 'state'), coreBinary: '/missing', example: false, documents, port: 0 }).start();
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const { id: projectId } = await admin.call('project.open', { path: 'monthly' });
    const agent = async role => {
      const grant = path.join(base, role + '.json');
      await service.agentConnection(projectId, role, grant, ['notes.append']);
      const client = await RhoClient.fromFile(grant);
      return (changeId, body, extra = {}) => client.call('notes.append', { title: role, changeId, body, ...extra });
    };
    const person = new BrowserClient({ url: service.url });
    const call = (method, input) => person.call(method, { projectId, ...input });
    const doc = () => call('document.open', { path: projectNotesPath });
    const save = d => call('document.save', { documentId: d.id, expectedVersion: d.version,
      expectedRevision: d.revision, expectedDiskDigest: d.diskDigest, changeId: 'save-' + d.version });
    const edit = async (match, insert) => {
      const d = await doc(), from = d.content.indexOf(match);
      assert.ok(from >= 0);
      return call('document.edit', { documentId: d.id, expectedVersion: d.version, expectedRevision: d.revision,
        changeId: 'person-' + d.version, undoGroup: 'person', edits: [{ from, to: from + match.length, insert }] });
    };
    return { count: await agent('count'), mean: await agent('mean'), doc, edit, save, restart: connect, dir,
      disk: () => fs.readFile(path.join(dir, projectNotesPath), 'utf8') };
  }
  return connect();
}

test('each writer preserves saved and draft margins through concurrent updates, save and reconnect', async t => {
  const r = await relay(t);
  await Promise.all([r.count('c1', 'count one'), r.mean('m1', 'mean one')]);
  await r.save(await r.edit('count one\n', 'count one\n研究者手记 🌿\n'));
  const saved = await r.disk();
  await r.edit('mean one\n', 'mean one\n第二条补记\n');
  for (const receipt of await Promise.all([r.count('c2', 'count two'), r.mean('m2', 'mean two')])) {
    assert.equal(receipt.savedToDisk, false);
    assert.equal(receipt.bufferDirty, true);
  }
  assert.equal(await r.disk(), saved);
  const draft = await r.doc();
  assert.match(draft.content, /count two\n\n研究者手记 🌿/);
  assert.match(draft.content, /mean two\n\n第二条补记/);
  assert.equal(draft.content.match(/研究者手记/g).length, 1);
  await r.save(draft);
  const fresh = await r.restart();
  await Promise.all([fresh.count('c3', 'count three'), fresh.mean('m3', 'mean three')]);
  assert.equal(await fresh.disk(), draft.content.replaceAll(' two', ' three'));
});

test('saved changes inside the generated text are never silently overwritten', async t => {
  const r = await relay(t);
  await r.count('c1', 'needs review');
  await r.save(await r.edit('needs review', 'reviewed with a caveat'));
  const before = await r.disk();
  await assert.rejects(r.count('c2', 'complete'), e => e.error?.kind === 'conflict');
  assert.equal((await r.doc()).content, before);
  assert.equal(await r.disk(), before);
});

test('a notes-only connection cannot redirect an update to a peer section', async t => {
  const { count, mean, disk, doc } = await relay(t);
  const { sessionId } = await count('c1', 'mine');
  const before = await disk();
  await assert.rejects(mean('m1', 'theirs', { sessionId }), e => e.error?.kind === 'scope');
  assert.equal(await disk(), before);
  assert.equal((await doc()).content, before);
  assert.equal((await count('c2', 'new', { sessionId })).action, 'updated');
});

for (const maxHistoryEntries of [8, 2]) test('a late retry uses retained ' + (maxHistoryEntries === 8 ? 'edits' : 'undo groups') + ' after receipts rotate', async t => {
  const r = await relay(t, { maxReceipts: 2, maxHistoryEntries });
  await r.count('first', 'first count');
  await r.mean('second', 'first mean');
  await r.count('third', 'next count');
  const { count, doc, disk, mean } = await r.restart();
  const before = await doc();
  assert.ok(!before.receipts.some(e => e.changeId === 'first'));
  assert.equal(before.history.some(e => e.changeId === 'first'), maxHistoryEntries === 8);
  assert.equal((await count('first', 'first count')).action, 'idempotent');
  await assert.rejects(count('first', 'other count'), e => e.error?.kind === 'conflict');
  await assert.rejects(mean('first', 'first count'), e => e.error?.kind === 'conflict');
  assert.equal((await doc()).revision, before.revision);
  assert.equal(await disk(), before.content);
});

test('extending a section adds only new evidence and keeps its prior text and adjacent margin', async t => {
  const r = await relay(t, { maxReceipts: 2, maxHistoryEntries: 2 });
  const extend = { mode: 'extend', title: 'June' };
  await assert.rejects(r.count('missing', 'early', extend), e => e.error?.kind === 'condition');
  await r.count('initial', 'May and August reviewed.');
  await assert.rejects(r.count('empty', '  ', extend), e => e.error?.kind === 'invalid');
  await assert.rejects(r.count('mixed', 'note', { ...extend, sections: { todo: 'one' } }), e => e.error?.kind === 'invalid');
  await r.save(await r.edit('reviewed.\n', 'reviewed.\n研究者补记\n'));
  const { count, mean, disk, doc } = await r.restart();
  await count('update', 'Check daily coverage.', extend);
  const after = await disk();
  assert.match(after, /May and August reviewed\.\n\n### June\nCheck daily coverage\.\n\n研究者补记/);
  await mean('peer', 'Another result.');
  await count('again', 'Coverage is partial.', { ...extend, title: 'July' });
  const latest = await disk();
  assert.ok(latest.includes('### June\nCheck daily coverage.\n\n### July\nCoverage is partial.\n\n研究者补记'));
  const rev = (await doc()).revision;
  assert.equal((await count('update', 'Check daily coverage.', extend)).action, 'idempotent');
  await assert.rejects(count('update', 'Check daily coverage.', { title: 'June' }), e => e.error?.kind === 'conflict');
  assert.equal((await doc()).revision, rev);
  assert.equal(await disk(), latest);
  await count('replace', 'Superseded.');
  assert.match(await disk(), /Superseded\.\n\n研究者补记\n\n## mean/);
});

test('updates cannot introduce peer sections or hide following work inside an open fence', async t => {
  const { count, mean, disk } = await relay(t);
  const { sessionId } = await count('count', 'sample size');
  const before = await disk();
  for (const body of ['## override\n<!-- rho:session ' + sessionId + ' -->\ntext', '~~~\nunfinished', '## peer\n~~~\nunfinished']) {
    await assert.rejects(mean('bad-body', body), e => e.error?.kind === 'invalid');
  }
  assert.equal(await disk(), before);
  await mean('fenced', '~~~\n## example\n~~~');
  assert.ok((await disk()).includes('## example'));
});

test('notes.append reports non-blocking mechanical warnings for missing links, chat filler and bloat', async t => {
  const r = await relay(t);
  await fs.writeFile(path.join(r.dir, 'summary.csv'), 'k,v\na,1\n');
  const clean = await r.count('clean-1', undefined, {
    sections: { keyResults: '- Ratio doubled in [summary.csv](summary.csv).' },
  });
  assert.equal(clean.warnings, undefined);

  const longLines = Array.from({ length: 38 }, (_, i) => `- point ${i + 1}`).join('\n');
  const noisy = await r.mean('noisy-1', undefined, {
    sections: {
      keyResults: `Great question! See [missing.png](missing.png) and [summary.csv](summary.csv).\n${longLines}`,
    },
  });
  assert.ok(Array.isArray(noisy.warnings) && noisy.warnings.length === 3, `expected 3 warnings, got ${JSON.stringify(noisy.warnings)}`);
  assert.ok(noisy.warnings.some(w => w.includes('missing.png')));
  assert.ok(noisy.warnings.some(w => w.includes('recommended <= 30')));
  assert.ok(noisy.warnings.some(w => w.includes('chat filler')));
});
