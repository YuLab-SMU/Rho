// Kill only this disposable service, without its normal close() or a final state flush.
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { setTimeout as pause } from 'node:timers/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [root, phase, code, installation, writer] = process.argv.slice(2);
const load = name => import(installation ? pathToFileURL(path.resolve(installation, 'dist', name + '.js'))
  : new URL('../../dist/' + name + '.js', import.meta.url));
const { RhoService } = await load('server');
const { BrowserClient } = await load('browser');
const { RhoClient } = await load('client');
const lab = phase === 'records' ? JSON.parse(writer) : undefined;
const config = { root: lab?.root ?? root, stateDir: path.join(root, '.service'), example: false,
  ...(phase.startsWith('page-') ? { kernel: { outputBatchCells: 1 } } : {}),
  keepSessions: true, ephemeralState: false, port: 0, python: process.env.RHO_PYTHON };
const service = await (lab ? (await load('storage/rehearsal')).rehearsal(lab, config) : new RhoService(config)).start();
const admin = new RhoClient({ url: service.url, token: service.adminToken });
const person = new BrowserClient({ url: service.url });
const p = await admin.call('project.open', { path: lab?.root ?? 'case' });
const run = (changeId, code) => person.call('kernel.run', { projectId: p.id, language: 'python', code, changeId, waitMs: 15000 });
await run('warm', 'v = 1');
const { checkpoint } = await person.call('kernel.checkpoint', { projectId: p.id, language: 'python', changeId: 'warm-save' });

if (lab) {
  const { cell } = await run('once', code);
  if (cell.state !== 'done') {
    await service.close({ stopSessions: true });
    process.exit(1);
  }
  await new Promise(resolve => process.send({ cellId: cell.cellId, sessionId: cell.sessionId, checkpoint }, resolve));
  process.exit(42);
}

// Cut the service immediately before or after the actual SQLite commit.
// The legacy injection below is still used by the previous installation.
const store = service.plugins.records?.get(p.id)?.store;
if (store) {
  const commit = store.run.bind(store);
  store.run = async job => {
    const receipt = job.batch?.changes.find(row => row.kind === 'notebook' &&
      row.id.startsWith('receipts/') && row.body?.changeId === 'once');
    if (phase === 'before-dispatch' && receipt?.body.state === 'running') process.exit(42);
    if (phase === 'before-result' && receipt?.body.state === 'done') process.exit(42);
    const result = await commit(job);
    if (result?.state === 'committed' && ((phase === 'dispatch-intent' && receipt?.body.state === 'running') ||
      (phase === 'page-published' && receipt?.body.state === 'done'))) process.exit(42);
    return result;
  };
}

const file = path.join(p.root, '.rho/plugins/kernel/state.json');
const rename = fs.rename;
fs.rename = async (from, to) => {
  if (phase === 'page-staged' && path.dirname(to) === path.join(path.dirname(file), 'outputs')) {
    await rename(from, to);
    process.exit(42);
  }
  if (to === file) {
    const state = JSON.parse(await fs.readFile(from, 'utf8')).receipts.find(r => r.changeId === 'once')?.state;
    if (phase === 'before-dispatch' && state === 'running') process.exit(42);
    if (phase === 'dispatch-intent' && state === 'running') { await rename(from, to); process.exit(42); }
    if (phase === 'page-published' && state === 'done') {
      const index = JSON.parse(await fs.readFile(from, 'utf8'));
      if (index.cells.format === 2) { await rename(from, to); process.exit(42); }
    }
    if (phase === 'before-result' && state === 'done') process.exit(42);
    // An older writer can reply before *any* index replacement. Keep the
    // first one pending to make that specific exit reproducible.
    if (phase === 'after-reply' && writer === 'early-reply') await new Promise(() => {});
    if (phase === 'after-reply') await pause(150);
  }
  return rename(from, to);
};
syncBuiltinESMExports();
const reply = await run('once', code);
if (phase === 'after-reply' && reply.cell.state === 'done') {
  process.send({ id: reply.cell.cellId, session: reply.cell.sessionId }, () => process.exit(42));
} else {
  await service.close({ stopSessions: true });
  process.exit(1);
}
