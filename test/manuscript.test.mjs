import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';
import { BrowserClient } from '../dist/browser.js';
import { manuscriptFile, readManuscript } from '../dist/manuscript.js';

test('manuscript selection retains identity, observes disk and dirty drafts, and rejects stale writes', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-manuscript-'));
  const service = await new RhoService({ root, stateDir: path.join(root, 'state'), coreBinary: '/missing', rscript: '/missing', example: false }).start();
  try {
    const operator = new RhoClient({ url: service.url, token: service.adminToken });
    const person = new BrowserClient({ url: service.url });
    const project = await operator.call('project.create', { name: 'Manuscript checks' });
    await fs.mkdir(path.join(project.root, 'manuscript'));
    const file = path.join(project.root, 'manuscript', 'final.md');
    await fs.writeFile(file, "# Final draft\n\nOriginal text.\n");
    const read = () => person.call('project.manuscript.read', { projectId: project.id });
    assert.equal((await read()).file.status, 'unselected');
    const input = { projectId: project.id, path: 'manuscript\\final.md', expectedVersion: 0, changeId: 'choose-final' };
    const selected = await person.call('project.manuscript.set', input);
    assert.equal(selected.path, 'manuscript/final.md');
    assert.equal((await person.call('project.manuscript.set', input)).replayed, true);
    await assert.rejects(person.call('project.manuscript.set', { ...input, path: null, changeId: 'stale-clear' }), error => error.error?.kind === 'stale');
    const opened = await person.call('document.open', { projectId: project.id, path: selected.path });
    let doc = await person.call('document.read', { projectId: project.id, documentId: opened.id });
    await person.call('document.edit', { projectId: project.id, documentId: opened.id, expectedVersion: doc.version, expectedRevision: doc.revision, changeId: 'draft-citation', undoGroup: 'draft-citation', edits: [{ from: doc.content.length, to: doc.content.length, insert: '(Author, 2026)' }] });
    const draft = await read();
    assert.equal(draft.file.status, 'available');
    assert.equal(draft.file.dirty, true);
    assert.equal(draft.file.documentId, opened.id);
    assert.equal(await fs.readFile(file, 'utf8'), "# Final draft\n\nOriginal text.\n");
    await fs.writeFile(file, "# External final draft\n\nUpdated on disk.\n");
    assert.equal((await read()).file.bytes, Buffer.byteLength("# External final draft\n\nUpdated on disk.\n"));
    await fs.unlink(file);
    assert.equal((await read()).file.status, 'missing');
    assert.equal((await person.call('project.manuscript.set', input)).replayed, true, 'retry keeps its identity when the selected file later disappears');
    const cleared = await person.call('project.manuscript.set', { projectId: project.id, path: null, expectedVersion: selected.version, changeId: 'clear-final' });
    assert.equal(cleared.path, null);
    assert.equal((await read()).file.status, 'unselected');
  } finally { await service.close(); await fs.rm(root, { recursive: true, force: true }); }
});

test('manuscript paths stay inside the project and explicitly attached sources', async () => {
  const temp = await fs.mkdtemp(path.join(tmpdir(), 'rho-manuscript-paths-'));
  try {
    const root = path.join(temp, 'project'), source = path.join(temp, 'archive');
    await fs.mkdir(root); await fs.mkdir(source);
    await fs.writeFile(path.join(root, 'notes.md'), '# Notes');
    await fs.writeFile(path.join(source, 'final.md'), '# Attached final');
    const project = { id: 'fixture', root: await fs.realpath(root), openedAt: new Date().toISOString(), sources: [{ id: 'archive', root: await fs.realpath(source), name: 'Archive' }] };
    assert.equal((await manuscriptFile(project, '@archive/final.md')).path, '@archive/final.md');
    for (const reported of ['../archive/final.md', '.rho/state.json', '@other/final.md', 'C:/private/final.md', 'notes.md/../notes.md']) {
      await assert.rejects(manuscriptFile(project, reported), error => error.kind === 'scope');
    }
    project.manuscript = { path: 'notes.md', version: 1, updatedAt: new Date().toISOString(), changeId: 'fixture' };
    assert.equal((await readManuscript(project, [{ id: 'doc', path: 'notes.md', dirty: true, version: 3, revision: 2 }])).file.documentVersion, 3);
  } finally { await fs.rm(temp, { recursive: true, force: true }); }
});
