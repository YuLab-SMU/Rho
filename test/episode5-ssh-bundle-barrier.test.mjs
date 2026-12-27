import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { parseSshOpenTarget } from '../dist/open-cli.js';
import { ProjectWriteBarrier } from '../dist/project-write-barrier.js';
import { hasNativeSessionChanged } from '../dist/conversations.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const cliPath = path.join(repoRoot, 'dist', 'cli.js');
const rscript = process.env.RHO_RSCRIPT || '/usr/local/bin/Rscript';

test('parseSshOpenTarget parses valid ssh:// URIs and rejects flag-injection/malformed targets', () => {
  assert.equal(parseSshOpenTarget('/local/folder'), null);

  const a = parseSshOpenTarget('ssh://hpc.example.org/data/cohort');
  assert.ok(a);
  assert.equal(a.destination, 'hpc.example.org');
  assert.equal(a.folder, '/data/cohort');
  assert.equal(a.placeId, 'hpc-example-org');
  assert.equal(a.label, 'hpc.example.org');
  assert.match(a.workspaceSlug, /^hpc-example-org-cohort-[0-9a-f]{8}$/);

  const b = parseSshOpenTarget('ssh://alice@gpu01.lab:2222/~/rna-seq');
  assert.ok(b);
  assert.equal(b.destination, 'ssh://alice@gpu01.lab:2222');
  assert.equal(b.folder, '~/rna-seq');
  assert.equal(b.user, 'alice');
  assert.equal(b.port, 2222);
  assert.equal(b.label, 'alice@gpu01.lab');

  const c = parseSshOpenTarget('ssh://[::1]:2200/tmp/proj');
  assert.ok(c);
  assert.equal(c.destination, 'ssh://[::1]:2200');
  assert.equal(c.folder, '/tmp/proj');

  const d = parseSshOpenTarget('ssh://local/work');
  assert.ok(d);
  assert.equal(d.placeId, 'ssh-local');

  const e = parseSshOpenTarget('ssh://hpc.example.org/');
  assert.ok(e);
  assert.equal(e.folder, '~');

  // Same target yields deterministic workspaceSlug
  assert.equal(parseSshOpenTarget('ssh://hpc.example.org/data/cohort')?.workspaceSlug, a.workspaceSlug);

  // Flag injection and malformed URLs rejected
  assert.throws(() => parseSshOpenTarget('ssh://-oProxyCommand=id/tmp'), /Invalid SSH/i);
  assert.throws(() => parseSshOpenTarget('ssh://-baduser@hpc/tmp'), /Invalid SSH/i);
  assert.throws(() => parseSshOpenTarget('ssh://hpc:99999/tmp'), /Invalid/i);
  assert.throws(() => parseSshOpenTarget('ssh:///only-path'), /Invalid SSH/i);
});

test('rho open ssh:// mounts deterministic local workspace, configures remote Place, and reuses it', { skip: process.platform === 'win32' }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-ep5-ssh-'));
  const root = path.join(dir, 'projects');
  const stateDir = path.join(dir, 'state');
  const remoteDir = path.join(dir, 'remote-cohort');
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });
  await fs.mkdir(remoteDir, { recursive: true });

  // Fake local ssh executable that runs the remote sh -c command locally against remoteDir.
  const fakeSsh = path.join(dir, 'fake-ssh');
  await fs.writeFile(fakeSsh, `#!/bin/sh
while [ $# -gt 0 ]; do
  case "$1" in
    -o|-i|-p|-F|-J|-l) shift 2 ;;
    -*) shift ;;
    *) break ;;
  esac
done
# $1 is destination; remaining args form the remote command
shift
exec /bin/sh -c "$*"
`, { mode: 0o755 });

  const service = new RhoService({ root, stateDir, rscript, ssh: fakeSsh, keepSessions: false, example: false });
  await service.start();
  try {
    const uri = `ssh://fakehpc.test${remoteDir}`;
    const { stdout: out1 } = await execFileAsync(process.execPath, [
      cliPath, 'open', uri,
      '--state-dir', stateDir,
      '--root', root,
      '--no-browser',
      '--json',
    ], { timeout: 20_000 });
    const first = JSON.parse(out1).open;
    assert.equal(first.remote?.uri, uri);
    assert.equal(first.remote?.placeId, 'fakehpc-test');
    assert.equal(first.remote?.folder, remoteDir);
    assert.equal(first.remote?.check?.ok, true, `expected mock ssh place check to pass, got: ${JSON.stringify(first.remote?.check)}`);

    // README.md created inside deterministic workspace
    const readme = await fs.readFile(path.join(first.folder, 'README.md'), 'utf8');
    assert.ok(readme.includes('persistent zero-Node remote kernel shim'));

    // Verify kernel places were configured for both r and python
    const client = new RhoClient({ url: service.url, token: service.adminToken });
    const places = await client.call('kernel.places', { projectId: first.projectId });
    assert.equal(places.use?.r, 'fakehpc-test');
    assert.equal(places.use?.python, 'fakehpc-test');
    assert.ok(places.places.some(p => p.placeId === 'fakehpc-test' && p.folder === remoteDir));

    // Re-running with --no-check reuses the exact same projectId & local workspace
    const { stdout: out2 } = await execFileAsync(process.execPath, [
      cliPath, 'open', uri,
      '--state-dir', stateDir,
      '--root', root,
      '--no-browser',
      '--no-check',
      '--json',
    ], { timeout: 20_000 });
    const second = JSON.parse(out2).open;
    assert.equal(second.projectId, first.projectId);
    assert.equal(second.folder, first.folder);
    assert.equal(second.remote?.check, null);
  } finally {
    await service.close({ stopSessions: true });
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('web entry bundle stays strictly below 450 KiB raw and excludes heavy lazy-loaded plugins', async () => {
  const manifestPath = path.join(repoRoot, 'dist', 'web', '.vite', 'manifest.json');
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  const entry = manifest['index.html'];
  assert.ok(entry?.file, 'manifest must contain index.html entry');

  const entryPath = path.join(repoRoot, 'dist', 'web', entry.file);
  const stat = await fs.stat(entryPath);
  assert.ok(
    stat.size <= 450 * 1024,
    `entry bundle ${entry.file} is ${stat.size} bytes (${(stat.size / 1024).toFixed(2)} KiB), exceeding 450 KiB budget`,
  );

  const src = await fs.readFile(entryPath, 'utf8');
  assert.ok(!src.includes('ag-grid'), 'entry chunk must not eagerly bundle AG Grid');
  assert.ok(!src.includes('lobe-icons-'), 'entry chunk must not eagerly bundle agent-icons SVG catalog');
  assert.ok(!src.includes('.nb-ending'), 'entry chunk must not eagerly bundle full kernel Notebook CSS/panes');
});

test('ProjectWriteBarrier enforces serialization, restore fencing, epoch checks, and prefix draining', async () => {
  const barrier = new ProjectWriteBarrier();
  const order = [];

  // Same-key serialization
  await Promise.all([
    barrier.serial('p1', async () => {
      order.push('a-start');
      await new Promise(r => setTimeout(r, 25));
      order.push('a-end');
    }),
    barrier.serial('p1', async () => {
      order.push('b-start');
      order.push('b-end');
    }),
  ]);
  assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end']);

  // Restore exclusion and epoch fencing
  const arrivalEpoch = barrier.beginRestore('p1');
  assert.equal(arrivalEpoch, 0);
  assert.throws(() => barrier.beginRestore('p1'), /already in progress/i);
  assert.throws(() => barrier.assertWritable('p1'), /restore is in progress/i);
  barrier.commitRestoreEpoch('p1');
  barrier.endRestore('p1');
  assert.equal(barrier.epoch('p1'), 1);
  assert.throws(() => barrier.assertWritable('p1', arrivalEpoch), /restored while this write was queued/i);
  assert.doesNotThrow(() => barrier.assertWritable('p1', 1));

  // Prefix draining waits for matching conv:<projectId> without hanging on unrelated projects
  let convDone = false;
  let releaseOther;
  const otherBlocker = new Promise(r => { releaseOther = r; });
  const p1Task = barrier.serial('conv:p1', async () => {
    await new Promise(r => setTimeout(r, 30));
    convDone = true;
  });
  const p2Task = barrier.serial('conv:p2', () => otherBlocker);

  await barrier.drainPrefix('conv:p1');
  assert.equal(convDone, true, 'drainPrefix("conv:p1") must wait for conv:p1');

  releaseOther();
  await Promise.all([p1Task, p2Task]);
});

test('hasNativeSessionChanged uses deterministic byte/turn watermarks instead of 5s wall-clock heuristic', () => {
  const t0 = '2026-12-13T20:00:00.000Z';
  const t0Plus10ms = '2026-12-13T20:00:00.010Z';
  const t0Plus60s = '2026-12-13T20:01:00.000Z';

  // 1-byte growth 10ms after settlement -> immediately detected (old 5s clock missed this!)
  assert.equal(
    hasNativeSessionChanged({ bytes: 1024, turns: 2, lastAt: t0 }, { bytes: 1025, turns: 2, lastAt: t0Plus10ms }, t0),
    true,
  );
  // Turn count increment with same bytes -> immediately detected
  assert.equal(
    hasNativeSessionChanged({ bytes: 1024, turns: 2, lastAt: t0 }, { bytes: 1024, turns: 3, lastAt: t0Plus10ms }, t0),
    true,
  );
  // Pure mtime touch (+60s) with identical bytes & turns -> NOT falsely treated as changed elsewhere
  assert.equal(
    hasNativeSessionChanged({ bytes: 1024, turns: 2, lastAt: t0 }, { bytes: 1024, turns: 2, lastAt: t0Plus60s }, t0),
    false,
  );
  // Legacy fallback when bytes is unavailable
  assert.equal(
    hasNativeSessionChanged(undefined, { lastAt: t0Plus60s }, t0),
    true,
  );
  assert.equal(
    hasNativeSessionChanged(undefined, { lastAt: t0Plus10ms }, t0),
    false,
  );
});

test('real Chrome loads lazy Studio views (CodeMirror, AG Grid, Notes, Command Palette) with zero errors', async (t) => {
  let launched;
  try {
    launched = await launchCaptureBrowser('auto');
  } catch (error) {
    t.skip('No local Chromium/Chrome browser available: ' + (error instanceof Error ? error.message : String(error)));
    return;
  }
  const browser = launched.browser;

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-ep5-ui-'));
  const root = path.join(dir, 'projects');
  const stateDir = path.join(dir, 'state');
  const projDir = path.join(root, 'lazy-check');
  await fs.mkdir(projDir, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });
  await fs.writeFile(path.join(projDir, 'analysis.R'), 'x <- c(1, 2, 3)\nmean(x)\n');
  await fs.writeFile(path.join(projDir, 'results.csv'), 'group,n,mean_val\nMay,26,23.6\nAug,26,59.9\n');
  await fs.writeFile(path.join(projDir, 'project-notes.md'), '# Study Notes\n\nLazy split verification project.\n');

  const service = new RhoService({ root, stateDir, rscript, keepSessions: false, example: false });
  await service.start();
  const shotsDir = process.env.RHO_EP5_SHOTS_DIR || '';
  if (shotsDir) await fs.mkdir(shotsDir, { recursive: true });

  const consoleErrors = [];
  const pageErrors = [];
  const failedAssets = [];

  try {
    const client = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await client.call('project.open', { path: 'lazy-check' });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const failedApi404Urls = [];
    page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', err => pageErrors.push(err.message));
    page.on('response', res => {
      if (res.status() >= 400 && /\/assets\//.test(res.url())) {
        failedAssets.push(`${res.status()} ${res.url()}`);
      } else if (res.status() === 404) {
        failedApi404Urls.push(res.url());
      }
    });

    // 1. Initial Home load
    await page.goto(service.url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=lazy-check', { timeout: 15_000 });
    if (shotsDir) await page.screenshot({ path: path.join(shotsDir, '01-home.png') });

    // 2. Open project -> Overview
    await page.getByText('lazy-check').first().click();
    await page.waitForSelector('button:has-text("Studio")', { timeout: 15_000 });
    await page.waitForTimeout(400);
    if (shotsDir) await page.screenshot({ path: path.join(shotsDir, '02-overview.png') });

    // 3. Open Studio -> open analysis.R (lazy CodeMirror) and results.csv (lazy AG Grid)
    await page.locator('button:has-text("Studio")').first().click();
    await page.waitForTimeout(800);
    // Click `Files` chevron in the left sidebar so project files remain visible even as tabs open
    const filesRow = page.locator('.nav-row:has-text("Files") button, button[aria-controls^="nav-files-"]').first();
    if (await filesRow.count()) {
      const expanded = await filesRow.getAttribute('aria-expanded');
      if (expanded !== 'true') await filesRow.click();
      await page.waitForTimeout(500);
    }
    const openFile = async (name) => {
      // If a Files tab is in the workspace, switch back to it if the item isn't currently visible
      let btn = page.locator(`button:has-text("${name}"), [role="treeitem"]:has-text("${name}")`).first();
      if (!(await btn.isVisible().catch(() => false))) {
        const filesTab = page.locator('[role="tab"]:has-text("Files"), button:has-text("Files")').first();
        if (await filesTab.count()) { await filesTab.click(); await page.waitForTimeout(400); }
        btn = page.locator(`button:has-text("${name}"), [role="treeitem"]:has-text("${name}")`).first();
      }
      await btn.waitFor({ state: 'visible', timeout: 10_000 });
      await btn.click();
      await page.waitForTimeout(800);
    };
    await openFile('analysis.R');
    await page.waitForSelector('.cm-editor', { timeout: 15_000 });
    await openFile('results.csv');
    await page.waitForSelector('.ag-root-wrapper, .ag-header-cell, [data-rho-component="rho.table"]', { timeout: 15_000 });
    if (shotsDir) await page.screenshot({ path: path.join(shotsDir, '03-studio-editor-table.png') });

    // 4. Open Notes drawer (lazy NotesPanel)
    const notesBtn = page.getByRole('button', { name: 'Project notes' }).first();
    if (await notesBtn.count()) {
      await notesBtn.click();
      await page.waitForSelector('text=Lazy split verification project', { timeout: 10_000 });
    }
    if (shotsDir) await page.screenshot({ path: path.join(shotsDir, '04-studio-notes.png') });

    // 5. Open Command Palette (lazy CommandPalette)
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
    await page.waitForSelector('.command-palette, input[placeholder*="command" i], input[placeholder*="Search" i]', { timeout: 10_000 });
    if (shotsDir) await page.screenshot({ path: path.join(shotsDir, '05-command-palette.png') });

    assert.deepEqual(failedAssets, [], `Expected 0 failed asset loads, got: ${failedAssets.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Expected 0 page errors, got: ${pageErrors.join('; ')}`);
    // Only expected initial 404 is composition.read on a brand-new project without a saved layout yet.
    const unexpected404 = failedApi404Urls.filter(u => !u.endsWith('/api/v2/composition.read'));
    assert.deepEqual(unexpected404, [], `Unexpected 404 URLs: ${unexpected404.join('; ')}`);
    const unexpectedConsole = consoleErrors.filter(
      msg => !(msg.includes('status of 404') && failedApi404Urls.length > 0 && unexpected404.length === 0),
    );
    assert.deepEqual(unexpectedConsole, [], `Expected 0 unexpected console errors, got: ${unexpectedConsole.join('; ')}`);
    assert.ok(project.id);
    await page.close();
  } finally {
    await browser.close().catch(() => {});
    await service.close({ stopSessions: true });
    await fs.rm(dir, { recursive: true, force: true });
  }
});
