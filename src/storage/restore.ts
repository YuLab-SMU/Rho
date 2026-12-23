// Rehearse a restore with the existing owner preflights on a disposable
// projection. Only verified resource bytes precede the single metadata swap.
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicBytes, atomicJson, canonical, confined, digest, now, requireThat, stateDirectory } from '@rho-workspace/plugin-contracts';
import { Plugins } from '../plugins.js';
import { Workspace } from '../workspace.js';
import { clearRestoreJournal, readRestoreJournal, writeRestoreJournal } from '../restore-guard.js';
import { ownerOf, stageOf } from './layout.js';
import { materialize, openRecords, sources, type Sandbox } from './preview.js';

export async function restorePreview(sandbox: Sandbox, source: string, changeId: string,
  reached: (step: 'files' | 'records') => void = () => {}) {
  requireThat(/^[a-zA-Z0-9_-]{1,128}$/.test(changeId) && source && !source.split(/[\\/]/).some(s => ['', '.', '..', '.rho', '.git'].includes(s)),
    'invalid', 'Select a local archive and a stable restore identity.');
  const session = await openRecords(sandbox);
  let copy: string | undefined;
  try {
    const { store, entry } = session;
    requireThat(entry.format === 4, 'unavailable', 'Use the metadata rehearsal format.');
    const id = entry.projectId;
    const journal = await confined(sandbox.root, '.rho/db');
    const manifest = await confined(sandbox.root, source + '/manifest.json');
    requireThat((await fs.stat(manifest)).size <= 1024 * 1024, 'limit', 'Export manifest exceeds the byte limit.');
    const identity = digest(canonical([source, digest(await fs.readFile(manifest)), changeId]));
    const pending = await readRestoreJournal(journal, id);
    requireThat(!pending || pending.archiveSource === identity, 'conflict', 'Finish the interrupted restore with the original archive and identity.');
    const receipt = store.receipt('rho', 'restore:' + changeId);
    const finish = async (report: unknown) => {
      await atomicJson(await confined(journal, 'state/restore-report.json', true), report);
      await clearRestoreJournal(journal, id);
      return report;
    };
    if (receipt) {
      requireThat(receipt.result.report?.identity === identity, 'conflict', 'Restore identity reused with another source.');
      return pending ? finish(receipt.result.report) : receipt.result.report;
    }
    copy = await materialize(sandbox, session);
    const assembly = await new Plugins({}).load();
    const project = { id, root: copy, openedAt: now() };
    const workspace = new Workspace(project, assembly.project(copy, id));
    const report = { ...await workspace.restore(source, 'browser:local'), identity };
    const directory = await confined(copy, '.rho');
    const updates = [];
    for (const { name } of await sources(directory, 4)) {
      if (stageOf(name) !== 4 || name.startsWith('rho/operations/')) continue;
      const owner = ownerOf(name);
      const before = store.owner(owner).read('metadata', name);
      const bytes = await fs.readFile(await confined(directory, name));
      const body = name.endsWith('.base') ? bytes.toString('base64') : JSON.parse(bytes.toString('utf8'));
      if (!before || canonical(before.body) !== canonical(body))
        updates.push({ owner, name, expected: before?.version ?? null, body });
    }
    await writeRestoreJournal(journal, {
      schemaVersion: 1, state: 'applying', phase: 'applying-snapshots', projectId: id, projectRoot: sandbox.root,
      archiveSource: identity, workspaceEpoch: store.revision().version, startedAt: now(), pid: process.pid,
    });
    for (const item of report.resources) {
      const { id, version } = item.resource;
      requireThat(/^[a-f0-9]{64}$/.test(id) && /^[a-f0-9]{64}$/.test(version), 'invalid', 'Invalid artifact identity.');
      const folder = '.rho/plugins/restored/' + id;
      const origin = await confined(copy, folder + '/' + version, true);
      const bytes = await fs.readFile(origin).catch(e => { if (e.code !== 'ENOENT') throw e; });
      if (!bytes) continue; // missing and conflicting resources retain the owner's report
      requireThat(digest(bytes) === version, 'storage', 'Restored bytes changed.');
      const target = await confined(await stateDirectory(sandbox.root, folder), version, true);
      const old = await fs.readFile(target).catch(e => { if (e.code !== 'ENOENT') throw e; });
      if (!old) await atomicBytes(target, bytes);
      else requireThat(digest(old) === version, 'conflict', 'Restored output changed.');
    }
    reached('files');
    const result = await store.commitMetadata(changeId, updates, report);
    requireThat(result.state === 'committed', 'conflict', 'Restore inputs changed. Keep the journal and inspect the current records.');
    reached('records');
    return await finish(report);
  } finally {
    try { await session.close(); } finally { if (copy) await fs.rm(copy, { recursive: true, force: true }); }
  }
}
