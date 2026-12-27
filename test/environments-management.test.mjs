import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { expect } from '@playwright/test';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';
import { BrowserClient } from '../dist/browser.js';
import { captureUiContext, uiContextPrompt } from '../dist/ui-context.js';
import { standIn } from './support/stand-in.mjs';

const stand = { skip: process.platform === 'win32' && 'remote SSH stand-ins run on macOS and Linux only' };

// Fake SSH stand-in: hostnames listed in HOME/offline-hosts fail with exit 255;
// all other destinations execute locally inside HOME.
const cleanFakeSsh = `#!/usr/bin/env node
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const sep = args.indexOf('--');
const dest = sep >= 0 ? args[sep + 1] : '';
const cmd = sep >= 0 ? args.slice(sep + 2).join(' ') : '';
const home = process.env.RHO_ENV_TEST_HOME;
const offlineFile = path.join(home, 'offline-hosts');
const offlineSet = new Set(
  fs.existsSync(offlineFile) ? fs.readFileSync(offlineFile, 'utf8').split(/\\r?\\n/).map(s => s.trim()).filter(Boolean) : []
);
if (offlineSet.has(dest)) {
  process.stderr.write('ssh: connect to host ' + dest + ' port 22: Operation timed out\\n');
  process.exit(255);
}
const child = spawn('/bin/sh', ['-c', cmd], {
  env: { ...process.env, HOME: home },
  stdio: ['pipe', 'pipe', 'pipe'],
});
process.stdin.pipe(child.stdin);
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
child.on('close', code => process.exit(code ?? 255));
`;

// Fake Hoploom CLI stand-in matching real `hoploom server list --json`, `skill list --json`, and `--version`.
const fakeHoploom = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('hoploom 0.4.0\\n');
  process.exit(0);
}
if (args[0] === 'server' && args[1] === 'list') {
  process.stdout.write(JSON.stringify([
    { alias: 'lab-cluster', facts: { os: 'Linux x86_64' }, tags: ['gpu', 'slurm'] },
  ]));
  process.exit(0);
}
if (args[0] === 'skill' && args[1] === 'list') {
  process.stdout.write('[]');
  process.exit(0);
}
process.exit(0);
`;

const fakeClaude = log => `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2), at = name => args[args.indexOf(name) + 1];
const session = args.includes('--resume') ? at('--resume') : at('--session-id');
let text = ''; process.stdin.on('data', d => text += d);
process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ session, text }) + '\\n');
  const out = record => process.stdout.write(JSON.stringify({ session_id: session, ...record }) + '\\n');
  out({ type: 'system', subtype: 'init', model: 'fake-model' });
  out({ type: 'assistant', message: { content: [{ type: 'text', text: 'acknowledged environment' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'acknowledged environment', num_turns: 1, duration_ms: 8 });
});
`;

test('kernel.place.set({ force: true }) is restricted to local browser / operator and uiContext resolves executionPlace cleanly', stand, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-env-svc-')));
  const home = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-env-home-')));
  const prevHome = process.env.RHO_ENV_TEST_HOME;
  process.env.RHO_ENV_TEST_HOME = home;
  await fs.mkdir(path.join(root, 'work'), { recursive: true });
  await fs.mkdir(path.join(home, 'work'), { recursive: true });
  const ssh = path.join(home, 'ssh');
  await fs.writeFile(ssh, cleanFakeSsh, { mode: 0o755 });
  const log = path.join(root, 'claude.jsonl');
  const claude = await standIn(path.join(root, 'claude-stub.mjs'), fakeClaude(log), { exe: true });

  const service = await new RhoService({
    root,
    stateDir: path.join(root, '.state'),
    example: false,
    ssh,
    rscript: '/missing',
    python: process.env.RHO_PYTHON,
    claude,
    agentBackend: 'claude-cli',
  }).start();

  t.after(async () => {
    await service.close().catch(() => {});
    if (prevHome === undefined) delete process.env.RHO_ENV_TEST_HOME;
    else process.env.RHO_ENV_TEST_HOME = prevHome;
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(home, { recursive: true, force: true });
  });

  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const project = await admin.call('project.open', { path: 'work' });
  const person = new BrowserClient({ url: service.url });

  // Register a remote environment and check it online.
  await person.call('kernel.place.set', {
    projectId: project.id,
    place: { placeId: 'gpu-1', label: 'GPU Server 1', destination: 'gpu-1', folder: '~/work' },
    use: { r: 'gpu-1', python: 'gpu-1' },
  });
  const chk = await person.call('kernel.place.check', { projectId: project.id, placeId: 'gpu-1' });
  assert.equal(chk.check.ok, true);

  // Grant an Agent connection — Agent must NOT be allowed to force-remove an environment.
  const grantFile = path.join(root, 'agent.json');
  await service.agentConnection(project.id, 'env-test', grantFile, ['kernel.places', 'kernel.place.set']);
  const agent = new RhoClient(JSON.parse(await fs.readFile(grantFile, 'utf8')));
  await assert.rejects(
    () => agent.call('kernel.place.set', { projectId: project.id, remove: 'gpu-1', force: true }),
    err => err?.error?.kind === 'unauthorized',
  );

  // Verify uiContextPrompt carries executionEnvironment when explicitly selected in conversation.start.
  const started = await person.call('conversation.start', {
    projectId: project.id,
    changeId: 'env-msg-1',
    text: 'Run training on GPU 1',
    uiContext: { page: 'overview', executionPlace: 'gpu-1' },
  });
  assert.equal(started.turn.uiContext?.executionEnvironment?.placeId, 'gpu-1');
  assert.equal(started.turn.uiContext?.executionEnvironment?.status, 'online');
  assert.equal(started.turn.uiContext?.executionEnvironment?.explicit, true);
  assert.ok(started.turn.uiContext?.executionEnvironment?.lastHeartbeatAt);

  // Wait for stub completion and inspect exact prompt sent to Agent.
  for (let i = 0; i < 120; i++) {
    const read = await person.call('conversation.read', { projectId: project.id, conversationId: started.conversation.conversationId });
    if (read.turns.at(-1)?.state !== 'running') break;
    await new Promise(r => setTimeout(r, 30));
  }
  const prompts = (await fs.readFile(log, 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  assert.match(prompts[0].text, /place: "gpu-1"/);
  assert.match(prompts[0].text, /do not silently switch hosts/i);

  // Explicit local override even while project default is gpu-1.
  const localCtx = await captureUiContext(
    project,
    { page: 'overview', executionPlace: 'local' },
    async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
    { maxUiContextBytes: 16384, maxUiContextViews: 16 },
    undefined,
    async () => person.call('kernel.places', { projectId: project.id }),
  );
  assert.equal(localCtx.executionEnvironment?.placeId, 'local');
  assert.equal(localCtx.executionEnvironment?.explicit, true);
  assert.match(uiContextPrompt(localCtx), /place: "local"/);

  // Operator / local browser CAN force-remove cleanly and default falls back to local.
  const afterRemove = await person.call('kernel.place.set', { projectId: project.id, remove: 'gpu-1', force: true });
  assert.deepEqual(afterRemove.places, []);
  assert.equal(afterRemove.use.r, 'local');
  assert.equal(afterRemove.use.python, 'local');
});

test('all 6 multi-device environment management workflows work end-to-end in Chrome', { ...stand, timeout: 90_000 }, async t => {
  let launched;
  try { launched = await launchCaptureBrowser(); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  const { browser } = launched;
  t.after(() => browser.close());

  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-env-e2e-')));
  const home = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-env-e2e-home-')));
  const prevHome = process.env.RHO_ENV_TEST_HOME;
  process.env.RHO_ENV_TEST_HOME = home;
  await fs.mkdir(path.join(root, 'study'), { recursive: true });
  await fs.mkdir(path.join(home, 'work'), { recursive: true });
  const ssh = path.join(home, 'ssh');
  const hoploom = path.join(home, 'hoploom');
  await fs.writeFile(ssh, cleanFakeSsh, { mode: 0o755 });
  await fs.writeFile(hoploom, fakeHoploom, { mode: 0o755 });
  const log = path.join(root, 'claude.jsonl');
  const claude = await standIn(path.join(root, 'claude-stub.mjs'), fakeClaude(log), { exe: true });

  const service = await new RhoService({
    root,
    stateDir: path.join(root, '.state'),
    example: false,
    ssh,
    hoploom,
    rscript: '/missing',
    python: process.env.RHO_PYTHON,
    claude,
    agentBackend: 'claude-cli',
  }).start();

  t.after(async () => {
    await service.close().catch(() => {});
    if (prevHome === undefined) delete process.env.RHO_ENV_TEST_HOME;
    else process.env.RHO_ENV_TEST_HOME = prevHome;
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(home, { recursive: true, force: true });
  });

  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const project = await admin.call('project.open', { path: 'study' });
  const person = new BrowserClient({ url: service.url });

  // Register two remote environments: gpu-online and gpu-dead.
  // First check both while online so gpu-dead records a real prior heartbeat, then mark gpu-dead offline.
  await person.call('kernel.place.set', {
    projectId: project.id,
    place: { placeId: 'gpu-online', label: 'GPU Online', destination: 'gpu-online', folder: '~/work' },
  });
  await person.call('kernel.place.set', {
    projectId: project.id,
    place: { placeId: 'gpu-dead', label: 'GPU Dead', destination: 'gpu-dead', folder: '~/work' },
  });
  await person.call('kernel.place.check', { projectId: project.id, placeId: 'gpu-online' });
  await person.call('kernel.place.check', { projectId: project.id, placeId: 'gpu-dead' });
  await fs.writeFile(path.join(home, 'offline-hosts'), 'gpu-dead\n');
  const deadCheck = await person.call('kernel.place.check', { projectId: project.id, placeId: 'gpu-dead' });
  assert.equal(deadCheck.check.ok, false);

  // Open a Studio workspace showing the Servers panel beside the Agent conversation panel.
  const { catalog } = await admin.call('observation.snapshot', { projectId: project.id });
  const serversComp = catalog.components.find(c => c.id === 'rho.servers');
  assert.ok(serversComp, 'rho.servers component must be registered');
  await admin.call('composition.apply', {
    projectId: project.id,
    compositionId: 'workspace',
    expectedVersion: 0,
    changeId: 'open-servers',
    operations: [{
      op: 'replace',
      rootId: 'root',
      nodes: [
        { kind: 'group', id: 'root', children: ['servers'] },
        { kind: 'view', id: 'servers', component: 'rho.servers', version: serversComp.version, props: { title: 'Servers' }, bindings: {} },
      ],
    }],
  });

  const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));

  await page.goto(`${service.url}/#project=${project.id}&page=studio&workspace=workspace&panel=agent`);

  // 1. View all registered execution environments (Local + GPU Online + GPU Dead + Saved Hoploom host).
  const serversPane = page.locator('.sv-pane');
  const envList = serversPane.getByRole('list', { name: 'Registered environments' });
  await expect(envList.getByText('This machine', { exact: true }).first()).toBeVisible();
  await expect(envList.getByText('GPU Online', { exact: true }).first()).toBeVisible();
  await expect(envList.getByText('GPU Dead', { exact: true }).first()).toBeVisible();
  await expect(serversPane.getByText('lab-cluster', { exact: true }).first()).toBeVisible();

  // 2. Online status & last heartbeat time visible, plus offline host keeps its prior heartbeat.
  const gpuOnlineCard = serversPane.locator('[data-place-id="gpu-online"]');
  const gpuDeadCard = serversPane.locator('[data-place-id="gpu-dead"]');
  const localCard = serversPane.locator('[data-place-id="local"]');
  await expect(gpuOnlineCard.locator('.sv-state-pill.online')).toBeVisible();
  await expect(gpuDeadCard.locator('.sv-state-pill.offline')).toBeVisible();
  await expect(gpuOnlineCard.locator('.sv-heartbeat')).toContainText(/Heartbeat|just now/i);
  await expect(gpuDeadCard.locator('.sv-heartbeat')).toContainText(/Heartbeat|just now/i);

  // 4. Set default execution environment (1-click Set as default on GPU Online).
  await gpuOnlineCard.getByRole('button', { name: 'Set as default', exact: true }).click();
  await expect(gpuOnlineCard.getByText('Default', { exact: true })).toBeVisible();
  const afterDefault = await person.call('kernel.places', { projectId: project.id });
  assert.equal(afterDefault.use.r, 'gpu-online');
  assert.equal(afterDefault.use.python, 'gpu-online');

  // 6 (part A). Offline host in ServersPane shows inline HostRecoveryBar.
  await expect(gpuDeadCard.locator('.sv-recovery')).toBeVisible();

  // 5. Manually switch execution environment inside Conversation composer!
  const envBtn = page.locator('.composer-env-btn');
  await expect(envBtn).toBeVisible();
  await expect(envBtn).toContainText('GPU Online');
  await envBtn.click();

  const envPop = page.locator('.env-pop');
  await expect(envPop).toBeVisible();
  await expect(envPop.getByText('This machine', { exact: true }).first()).toBeVisible();
  await expect(envPop.getByText('GPU Online', { exact: true }).first()).toBeVisible();
  await expect(envPop.getByText('GPU Dead', { exact: true }).first()).toBeVisible();

  // 6 (part B). Select offline host in Conversation -> inline EnvFailureBanner appears -> re-select healthy host!
  await envPop.locator('.env-pop-main').filter({ hasText: 'GPU Dead' }).click();
  const failureBanner = page.locator('.conv-env-recovery');
  await expect(failureBanner).toBeVisible();
  await expect(failureBanner).toContainText('GPU Dead');
  // Re-select GPU Online right from the recovery bar!
  await failureBanner.getByRole('button', { name: 'Switch to GPU Online', exact: true }).click();
  await expect(failureBanner).toBeHidden();
  await expect(envBtn).toContainText('GPU Online');

  // Send a message in Conversation with manually selected GPU Online and verify badge + prompt!
  const composer = page.locator('#conversation-input');
  await composer.fill('Verify execution environment routing');
  await page.locator('.composer-send').click();
  await expect(page.locator('.turn-env-badge').first()).toContainText('GPU Online');
  await expect(page.getByText('acknowledged environment').first()).toBeVisible();

  // 3. Remove stale/unreachable environment via ServersPane stale banner (inline 2-step force removal).
  const staleBanner = serversPane.locator('.sv-stale-banner');
  await expect(staleBanner).toBeVisible();
  await staleBanner.getByRole('button', { name: 'Remove unavailable', exact: true }).click();
  await staleBanner.getByRole('button', { name: 'Confirm remove (1)', exact: true }).click();
  await expect(gpuDeadCard).toHaveCount(0);
  const afterClean = await person.call('kernel.places', { projectId: project.id });
  assert.deepEqual(afterClean.places.map(p => p.placeId), ['gpu-online']);

  // Also test setting default back to This machine from ServersPane.
  await localCard.getByRole('button', { name: 'Set as default', exact: true }).click();
  await expect(localCard.getByText('Default', { exact: true })).toBeVisible();

  assert.deepEqual(errors, []);
});
