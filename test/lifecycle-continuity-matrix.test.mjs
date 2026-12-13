import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';
import { runtime } from '../dist/runtime.js';
import { WorkLayersService } from '../dist/graph/service.js';
import { reconcileNotesLedger } from '../dist/graph/notes-ledger.js';
import { WorkGraphSqliteStore, workGraphCachePath } from '../dist/graph/sqlite-store.js';

const repoRoot = path.resolve(import.meta.dirname, '..');
const cliPath = path.join(repoRoot, 'dist', 'cli.js');
const { chromium } = createRequire(path.join(repoRoot, 'package.json'))('playwright-core');

async function until(check, ms = 15000) {
  const end = Date.now() + ms;
  do {
    const ok = await check();
    if (ok) return ok;
    await sleep(60);
  } while (Date.now() < end);
  throw new Error('Condition timed out');
}

async function withIsolatedProject(name, options, fn) {
  const native = await runtime();
  const base = await fs.realpath(await fs.mkdtemp(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', `rho-lcm-${name}-`)));
  const root = path.join(base, 'work');
  const stateDir = path.join(base, 'state');
  await fs.mkdir(root, { recursive: true });
  const config = { ...native, root, stateDir, example: false, ...options };
  let service = null;
  let client = null;
  let project = null;
  const start = async () => {
    service = await new RhoService(config).start();
    client = new RhoClient({ url: service.url, token: service.adminToken });
  };
  const restart = async (between) => {
    await service.close();
    service = null;
    try { await between?.(); } finally { await start(); }
  };
  const call = (method, args = {}) => client.call(method, { projectId: project.id, ...args });
  const runPy = (changeId, code, extra = {}) => call('kernel.run', { language: 'python', changeId, code, waitMs: 20000, ...extra });
  try {
    await start();
    project = await client.call('project.create', { name: 'p' });
    await fn({ native, base, root, stateDir, project, client, call, runPy, restart, url: () => service.url });
  } finally {
    await service?.close({ stopSessions: true }).catch(() => {});
    await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}

test('P1-1: completed managed runs survive restart + offline observe/cancel without downgrading or blocking concurrency budget', async (t) => {
  const native = await runtime();
  if (!native.coreBinary) { t.skip('requires RHO_CORE_BINARY or bundled rho-core'); return; }
  await withIsolatedProject('managed', {}, async ({ project, call, restart }) => {
    const code = 'cat("done\\n")\n';
    await fs.writeFile(path.join(project.root, 'run.R'), code);
    const script = { kind: 'disk', path: 'run.R', digest: createHash('sha256').update(code).digest('hex') };
    const submit = (operationId) => call('action.submit', {
      operationId,
      action: 'r.execute',
      actionVersion: '0.2.0',
      input: { script, args: [], requirements: [], artifacts: [], completion: null },
    });

    for (const opId of ['first', 'second']) {
      await submit(opId);
      await until(async () => (await call('action.lookup', { operationId: opId })).execution === 'completed');
    }

    // Normal restart leaves no Core Host running until an explicit submit starts one.
    await restart();

    for (const opId of ['first', 'second']) {
      const before = await call('action.lookup', { operationId: opId });
      assert.equal(before.execution, 'completed');
      const observed = await call('action.observe', { operationId: opId });
      assert.equal(observed.execution, 'completed', 'offline observe must not downgrade confirmed completed run');
      assert.equal(observed.native.status.Finished.exit.Code, 0);
      const cancelled = await call('action.cancel', { operationId: opId });
      assert.equal(cancelled.execution, 'completed', 'offline cancel must not downgrade confirmed completed run');
      const after = await call('action.lookup', { operationId: opId });
      assert.equal(after.execution, 'completed');
      assert.equal(after.native.status.Finished.exit.Code, 0);
    }

    // Third run must be accepted immediately without hitting maxConcurrentActions (2).
    await submit('third');
    const third = await until(async () => {
      const r = await call('action.lookup', { operationId: 'third' });
      return r.execution === 'completed' ? r : null;
    });
    assert.equal(third.native.status.Finished.exit.Code, 0);
  });
});

test('P1-2: Notebook changeId receipts survive maxCells eviction and reject cross-notebook reuse', async () => {
  await withIsolatedProject('id', { kernel: { maxCells: 2, maxEndedSessions: 1 } }, async ({ project, runPy }) => {
    const code = "with open('count.txt', 'a') as f:\n    f.write('x')\n";
    const original = await runPy('a', code);
    assert.equal(original.cell.state, 'done');
    const repeated = await runPy('a', code);
    assert.equal(repeated.cell.cellId, original.cell.cellId);

    // Same changeId + code in another notebook must conflict.
    await assert.rejects(
      runPy('a', code, { notebook: 'nb-other' }),
      err => err.error?.kind === 'conflict' || /conflict|different cell/i.test(err.message),
    );

    // Evict cell 'a' past maxCells = 2.
    await runPy('b', 'b = 2');
    await runPy('c', 'c = 3');

    // Re-submitting evicted changeId 'a' returns original cellId with zero re-execution.
    const afterEviction = await runPy('a', code);
    assert.equal(afterEviction.cell.cellId, original.cell.cellId);
    assert.equal(afterEviction.cell.state, 'done');
    assert.equal((await fs.readFile(path.join(project.root, 'count.txt'), 'utf8')).length, 1);
  });
});

test('P1-3: with keepSessions, passive kernel.read after restart never executes undispatched queued cells', async () => {
  await withIsolatedProject('queue', { keepSessions: true }, async ({ project, call, runPy, restart }) => {
    const readOpt = (name) => fs.readFile(path.join(project.root, name), 'utf8').catch(() => null);
    const initial = await runPy('init', 'x = 1');
    const first = await runPy('slow', "import time\ntime.sleep(1.5)\nwith open('done', 'w') as f:\n    f.write('finished')\n", { waitMs: 0 });
    const second = await runPy('queued', "with open('second', 'a') as f:\n    f.write('ran')\n", { waitMs: 0 });
    assert.equal(first.cell.state, 'running');
    assert.equal(second.cell.state, 'queued');

    await restart(() => until(() => readOpt('done')));
    await sleep(600);
    assert.equal(await readOpt('second'), null, 'queued cell must not run while detached or on startup');

    const snap = await call('kernel.read');
    assert.equal(snap.sessions.find(s => s.sessionId === initial.session.sessionId)?.pid, initial.session.pid);
    await sleep(600);
    assert.equal(await readOpt('second'), null, 'passive kernel.read must never trigger queued code execution');
    const secondCell = (await call('kernel.read', { cellId: second.cell.cellId })).cells[0];
    assert.equal(secondCell.state, 'not-run');
  });
});

test('P2-4: HTTP graph.read, project.graph.read, post-kernel.read and CLI rho graph read agree on unsaved notes, native disk edits and >200 cells', async () => {
  const noteText = '# Project notes\n\n## Analysis\n\n### Next steps\n- [ ] Check the sample size.\n\n### Key results\n- Recorded count = 1 (`data.csv`).\n';
  await withIsolatedProject('graph-parity', {}, async ({ project, stateDir, call, runPy, restart }) => {
    await fs.writeFile(path.join(project.root, 'data.csv'), 'v\n1\n');
    await fs.writeFile(path.join(project.root, 'project-notes.md'), noteText);

    const cliRead = () => JSON.parse(execFileSync(process.execPath, [
      cliPath, 'graph', 'read', project.root, '--state-dir', stateDir, '--mode', 'overview', '--json',
    ], { encoding: 'utf8' }));

    // 1. Open clean buffer, then edit project-notes.md directly on disk (native Agent edit):
    // clean buffer must NOT shadow newer disk text in either HTTP or CLI!
    const doc = await call('document.open', { path: 'project-notes.md' });
    const externalText = noteText.replace('Check the sample size.', 'Verify batch covariates.');
    await fs.writeFile(path.join(project.root, 'project-notes.md'), externalText);
    assert.equal((await call('graph.read', { mode: 'overview' })).openTodos[0].text, 'Verify batch covariates.');
    assert.equal(cliRead().openTodos[0].text, 'Verify batch covariates.');

    // 2. Sync buffer and make an unsaved in-app edit: BOTH HTTP and CLI must observe the shared unsaved buffer!
    const synced = await call('document.open', { path: 'project-notes.md' });
    await call('document.edit', {
      documentId: synced.id,
      expectedVersion: synced.version,
      undoGroup: 'hold',
      edits: [{ from: 0, to: synced.content.length, insert: externalText.replace('Verify batch covariates.', 'Hold the report.') }],
    });
    assert.equal((await call('graph.read', { mode: 'overview' })).openTodos[0].text, 'Hold the report.');
    assert.equal(cliRead().openTodos[0].text, 'Hold the report.');

    // 3. Run 203 cells: restart, read Graph before & after kernel.read, and compare with CLI.
    for (let i = 0; i < 203; i++) {
      assert.equal((await runPy(`p-${i}`, `x = ${i}`)).cell.state, 'done');
    }
    await restart();
    const beforeProj = await call('project.graph.read');
    assert.equal(beforeProj.cells.length, 203);
    const kRead = await call('kernel.read');
    assert.equal(kRead.omitted, 3);
    const afterProj = await call('project.graph.read');
    assert.equal(afterProj.cells.length, 203, 'calling kernel.read must not truncate Work Graph cells from 203 to 200');
    const apiOverview = await call('graph.read', { mode: 'overview' });
    const cliOverview = cliRead();
    assert.equal(apiOverview.counts.steps, 203);
    assert.equal(cliOverview.counts.steps, 203);
    assert.equal(apiOverview.revision, cliOverview.revision, 'HTTP and CLI Work Graph revisions must match');
  });
});

test('P2-5: claim staleness persists across disposable SQLite cache rebuild, ignores mtime-only touches, and migrates legacy SQLite ledgers', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-lcm-ledger-'));
  const noteText = '# Project notes\n\n## Analysis\n\n### Key results\n- Recorded count = 1 (`data.csv`).\n';
  const svc = new WorkLayersService();
  try {
    await fs.writeFile(path.join(root, 'data.csv'), 'v\n1\n');
    await fs.writeFile(path.join(root, 'project-notes.md'), noteText);

    const observe = async (service = svc) => {
      const p = await service.projection({ root, id: 'p' });
      return { revision: p.revision, stale: p.claims[0].stale };
    };

    const before = await observe();
    assert.equal(before.stale, false);

    // mtime-only touch (identical bytes) must NOT trigger false staleness.
    const future = new Date(Date.now() + 5000);
    await fs.utimes(path.join(root, 'data.csv'), future, future);
    const afterTouch = await observe();
    assert.equal(afterTouch.stale, false, 'mtime-only touch with identical SHA-256 must stay fresh');

    // Genuine content change 80ms later marks claim stale and advances revision.
    await sleep(80);
    await fs.writeFile(path.join(root, 'data.csv'), 'v\n1\n2\n');
    const edited = await observe();
    assert.equal(edited.stale, true);
    assert.notEqual(edited.revision, before.revision);

    // Delete disposable SQLite cache completely: durable `.rho/rho/claims-ledger.json` preserves staleness!
    // Also confirm SQLite cache lives off-project (outside <projectRoot>/.rho/cache/).
    svc.close();
    await assert.rejects(() => fs.stat(path.join(root, '.rho', 'cache', 'work-graph.sqlite')));
    const cacheDbPath = workGraphCachePath(root);
    for (const suffix of ['', '-wal', '-shm']) {
      await fs.rm(cacheDbPath + suffix, { force: true });
    }
    const svc2 = new WorkLayersService();
    try {
      const rebuilt = await observe(svc2);
      assert.equal(rebuilt.stale, true, 'deleting disposable SQLite cache must never erase claim staleness');
      assert.equal(rebuilt.revision, edited.revision);
    } finally {
      svc2.close();
    }

    // Legacy migration: if claims-ledger.json is absent while SQLite has legacy claim_birth_ledger rows, migrate cleanly.
    const legacyRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-lcm-legacy-'));
    try {
      await fs.writeFile(path.join(legacyRoot, 'data.csv'), 'v\n1\n');
      await fs.writeFile(path.join(legacyRoot, 'project-notes.md'), noteText);
      const legacySql = new WorkGraphSqliteStore(legacyRoot);
      reconcileNotesLedger({
        notesText: noteText,
        notesModifiedAt: Date.now() - 5000,
        versions: [],
        keptOf: () => [],
        changedAt: () => Date.now() - 5000,
        diskSigOf: () => '4:old',
        knownFiles: new Set(['data.csv', 'project-notes.md']),
        makersByPath: new Map(),
        store: legacySql,
        now: Date.now() - 5000,
      });
      legacySql.close();
      await fs.writeFile(path.join(legacyRoot, 'data.csv'), 'v\n1\n2\n');
      const migratedSvc = new WorkLayersService();
      try {
        const res = await migratedSvc.projection({ root: legacyRoot, id: 'legacy' });
        assert.equal(res.claims[0].stale, true, 'migrated legacy claim binding detects modified file');
        assert.equal(await fs.access(path.join(legacyRoot, '.rho', 'rho', 'claims-ledger.json')).then(() => true, () => false), true);
      } finally {
        migratedSvc.close();
      }
    } finally {
      await fs.rm(legacyRoot, { recursive: true, force: true });
    }
  } finally {
    svc.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('P2-6: browser Graph initial load does not hang when SSE cursor updates mid-flight', async () => {
  await withIsolatedProject('web-race', {}, async ({ project, call, runPy, url }) => {
    await fs.writeFile(path.join(project.root, 'data.csv'), 'v\n1\n');
    await fs.writeFile(path.join(project.root, 'project-notes.md'), '# Project notes\n\n## Analysis\n\n### Key results\n- Recorded count = 1 (`data.csv`).\n');
    const doc = await call('document.open', { path: 'analysis.py' });
    const edit = (expectedVersion, insert) => call('document.edit', {
      documentId: doc.id,
      expectedVersion,
      edits: [{ from: 0, to: 0, insert }],
      undoGroup: `edit-${expectedVersion}`,
    });
    await runPy('read-file', "data = open('data.csv').read(); print(len(data))");
    await sleep(400);

    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    const gate = Promise.withResolvers();
    const consoleErrors = [];
    const pageErrors = [];
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
      page.on('pageerror', err => pageErrors.push(err.message));
      const cursors = [];
      page.on('response', async res => {
        if (res.url().endsWith('/observation.snapshot')) {
          const cursor = await res.json().then(r => r.value.cursor).catch(() => null);
          if (cursor !== null) cursors.push(cursor);
        }
      });
      let replies = 0;
      await page.route('**/api/v2/project.graph.read', async route => {
        const res = await route.fetch();
        if (++replies === 1) await gate.promise;
        await route.fulfill({ response: res });
      });

      await page.goto(`${url()}/#project=${project.id}&page=graph&panel=none`);
      await until(() => replies > 0 && cursors.length > 0);
      await edit(doc.version, 'x = 1\n');
      await until(() => cursors.at(-1) > cursors[0]);
      await sleep(300);

      // Release delayed first HTTP response: UI must exit loading immediately and drain the pending refresh!
      gate.resolve();
      await until(async () => !(await page.locator('.graph-page .loading-state').isVisible()), 5000);
      await until(() => replies >= 2, 5000);
      assert.equal(await page.locator('.graph-page .loading-state').isVisible(), false);
      assert.deepEqual(consoleErrors, [], 'zero console errors');
      assert.deepEqual(pageErrors, [], 'zero page errors');
    } finally {
      gate.resolve();
      await browser.close();
    }
  });
});
