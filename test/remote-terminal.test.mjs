import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { BrowserClient } from '../dist/browser.js';
import { RhoClient } from '../dist/client.js';
import { RhoService } from '../dist/server.js';

const windows = process.platform === 'win32';
const posixOnly = windows && 'uses POSIX mock hoploom/ssh shell scripts';

async function createMockCli(dir) {
  const hoploomPath = join(dir, 'mock-hoploom');
  await writeFile(hoploomPath, `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "hoploom 0.12.1"
  exit 0
fi
if [ "$1" = "server" ] && [ "$2" = "list" ]; then
  cat <<'EOF'
[
  {"alias":"115-volcano","tags":["火山引擎"],"facts":{"os":"Ubuntu 24.04 LTS"}},
  {"alias":"YuLabServer","tags":["lab"],"facts":{"os":"CentOS Linux 7 (Core)"}},
  {"alias":"bandwagon-alma9","tags":["proxy"],"facts":{"os":"AlmaLinux 9.7"}},
  {"alias":"edge-proxy","tags":["edge-nginx"],"facts":{"os":"Ubuntu 24.04.2 LTS"}},
  {"alias":"hermes","tags":[],"facts":{"os":"Ubuntu 24.04.4 LTS"}},
  {"alias":"orb","tags":[],"facts":{"os":"Ubuntu 25.04"}}
]
EOF
  exit 0
fi
if [ "$1" = "skill" ] && [ "$2" = "list" ]; then
  echo "[]"
  exit 0
fi
if [ "$1" = "connect" ]; then
  ALIAS="$2"
  TTY_FLAG=$(test -t 0 && echo yes || echo no)
  printf 'Connected to %s (hoploom, tty=%s)\\r\\n' "$ALIAS" "$TTY_FLAG"
  printf 'root@%s:~# ' "$ALIAS"
  while IFS= read -r line; do
    clean=$(printf '%s' "$line" | tr -d '\\r')
    if [ "$clean" = "exit" ]; then
      printf 'logout\\r\\n'
      exit 0
    fi
    if [ -n "$clean" ]; then
      printf 'remote-%s:%s\\r\\n' "$ALIAS" "$clean"
    fi
    printf 'root@%s:~# ' "$ALIAS"
  done
  exit 0
fi
echo "unsupported mock-hoploom command: $*" >&2
exit 1
`, 'utf8');
  await chmod(hoploomPath, 0o755);

  const sshPath = join(dir, 'mock-ssh');
  await writeFile(sshPath, `#!/bin/sh
printf 'MOCK_SSH_ARGS:'
for a in "$@"; do
  printf '[%s]' "$a"
done
printf '\\r\\n'
printf 'ssh-host$ '
while IFS= read -r line; do
  clean=$(printf '%s' "$line" | tr -d '\\r')
  if [ "$clean" = "exit" ]; then
    exit 0
  fi
  [ -n "$clean" ] && printf 'ssh-echo:%s\\r\\n' "$clean"
  printf 'ssh-host$ '
done
`, 'utf8');
  await chmod(sshPath, 0o755);

  return { hoploomPath, sshPath };
}

test('console.terminal.open supports registered Hoploom/SSH places, saved Hoploom hosts, and enforces principal/input boundaries', { skip: posixOnly, timeout: 45000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'rho-remote-term-api-')));
  const projectDir = join(root, 'projects');
  await mkdir(projectDir, { recursive: true });
  let service;
  t.after(async () => {
    try { await service?.close(); } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  const { hoploomPath, sshPath } = await createMockCli(root);
  service = await new RhoService({
    root: projectDir,
    stateDir: join(root, '.state'),
    example: false,
    coreBinary: '/missing',
    rscript: '/missing',
    hoploom: hoploomPath,
    ssh: sshPath,
    terminalShell: '/bin/sh',
  }).start();

  const local = new BrowserClient({ url: service.url });
  const created = await local.call('project.create', { name: 'RemoteTermAPI' });
  const projectId = created.id;

  // Register one Hoploom server place and one direct SSH place.
  await local.call('kernel.place.set', {
    projectId,
    place: {
      placeId: 'volcano',
      via: 'hoploom',
      label: '115-volcano',
      destination: '115-volcano',
      folder: '/root',
      setup: '',
    },
  });
  await local.call('kernel.place.set', {
    projectId,
    place: {
      placeId: 'hpc',
      via: 'ssh',
      label: 'Lab HPC',
      destination: 'me@hpc.example.org',
      folder: '~/work',
      setup: '',
    },
  });

  // 1. Registered Hoploom place
  const openedHoploom = await local.call('console.terminal.open', {
    projectId,
    cols: 96,
    rows: 26,
    placeId: 'volcano',
  });
  assert.deepEqual(openedHoploom.terminal.remote, {
    via: 'hoploom',
    host: '115-volcano',
    label: '115-volcano',
    placeId: 'volcano',
    folder: '/root',
  });
  const screen1 = await local.call('console.terminal.screen', {
    projectId,
    terminalId: openedHoploom.terminal.terminalId,
    after: 0,
    waitMs: 4000,
  });
  assert.match(screen1.lines.join('\n'), /Connected to 115-volcano \(hoploom, tty=yes\)/);
  const w1 = await local.call('console.terminal.write', {
    projectId,
    terminalId: openedHoploom.terminal.terminalId,
    data: 'hostname\n',
  });
  const screen2 = await local.call('console.terminal.screen', {
    projectId,
    terminalId: openedHoploom.terminal.terminalId,
    after: w1.offset,
    waitMs: 4000,
  });
  assert.match(screen2.lines.join('\n'), /remote-115-volcano:hostname/);

  // 2. Registered SSH place with remote folder cd + login shell
  const openedSsh = await local.call('console.terminal.open', {
    projectId,
    cols: 90,
    rows: 24,
    placeId: 'hpc',
  });
  assert.deepEqual(openedSsh.terminal.remote, {
    via: 'ssh',
    host: 'me@hpc.example.org',
    label: 'Lab HPC',
    placeId: 'hpc',
    folder: '~/work',
  });
  const sshScreen = await local.call('console.terminal.screen', {
    projectId,
    terminalId: openedSsh.terminal.terminalId,
    after: 0,
    waitMs: 4000,
  });
  assert.match(sshScreen.lines.join('\n'), /MOCK_SSH_ARGS:\[-tt\]\[--\]\[me@hpc\.example\.org\]\[cd -- "\$HOME"\/'work'/);

  // 3. Direct saved Hoploom host (unregistered in project places) by local person
  const openedSaved = await local.call('console.terminal.open', {
    projectId,
    cols: 80,
    rows: 24,
    host: 'YuLabServer',
    via: 'hoploom',
  });
  assert.deepEqual(openedSaved.terminal.remote, {
    via: 'hoploom',
    host: 'YuLabServer',
    label: 'YuLabServer',
  });
  const savedScreen = await local.call('console.terminal.screen', {
    projectId,
    terminalId: openedSaved.terminal.terminalId,
    after: 0,
    waitMs: 4000,
  });
  assert.match(savedScreen.lines.join('\n'), /Connected to YuLabServer \(hoploom, tty=yes\)/);

  // 4. Input validation boundaries
  await assert.rejects(
    local.call('console.terminal.open', { projectId, cols: 80, rows: 24, host: '-oProxyCommand=echo', via: 'ssh' }),
    e => e.error?.kind === 'invalid',
  );
  await assert.rejects(
    local.call('console.terminal.open', { projectId, cols: 80, rows: 24, placeId: 'missing-server' }),
    e => e.error?.kind === 'not_found',
  );
  await assert.rejects(
    local.call('console.terminal.open', { projectId, cols: 80, rows: 24, placeId: 'volcano', host: 'YuLabServer' }),
    e => e.error?.kind === 'invalid',
  );

  // 5. Agent boundary: cannot open arbitrary unregistered host, CAN open registered project placeId
  const grantFile = join(root, 'agent.json');
  await service.agentConnection(projectId, 'term-test', grantFile, ['console.terminal.open', 'console.terminal.close']);
  const agent = new RhoClient(JSON.parse(await readFile(grantFile, 'utf8')));
  await assert.rejects(
    agent.call('console.terminal.open', { projectId, cols: 80, rows: 24, host: 'YuLabServer', via: 'hoploom' }),
    e => e.error?.kind === 'unauthorized',
  );
  const agentOpened = await agent.call('console.terminal.open', { projectId, cols: 80, rows: 24, placeId: 'volcano' });
  assert.equal(agentOpened.terminal.remote?.placeId, 'volcano');

  // Clean up opened terminals
  for (const tid of [openedHoploom.terminal.terminalId, openedSsh.terminal.terminalId, openedSaved.terminal.terminalId, agentOpened.terminal.terminalId]) {
    await local.call('console.terminal.close', { projectId, terminalId: tid });
  }
});

test('Chrome E2E: open remote terminals from Servers and Terminal + New host menu, interact, reconnect, and mix local/remote tabs', { skip: posixOnly, timeout: 90000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'rho-remote-term-ui-')));
  const projectDir = join(root, 'projects');
  await mkdir(projectDir, { recursive: true });
  const shotDir = process.env.RHO_REMOTE_TERM_SHOT_DIR || '';
  let service;
  let browser;
  t.after(async () => {
    try { await browser?.close(); } finally {
      try { await service?.close(); } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  const { hoploomPath, sshPath } = await createMockCli(root);
  service = await new RhoService({
    root: projectDir,
    stateDir: join(root, '.state'),
    example: false,
    coreBinary: '/missing',
    rscript: '/missing',
    hoploom: hoploomPath,
    ssh: sshPath,
    terminalShell: '/bin/sh',
  }).start();

  const local = new BrowserClient({ url: service.url });
  const created = await local.call('project.create', { name: 'RemoteTerminalDemo' });
  const projectId = created.id;

  await local.call('kernel.place.set', {
    projectId,
    place: {
      placeId: 'volcano',
      via: 'hoploom',
      label: '115-volcano',
      destination: '115-volcano',
      folder: '/root',
      setup: '',
    },
  });
  await local.call('kernel.place.set', {
    projectId,
    place: {
      placeId: 'hpc',
      via: 'ssh',
      label: 'Lab HPC',
      destination: 'me@hpc.example.org',
      folder: '~/work',
      setup: '',
    },
  });

  // Seed a Studio workspace with Servers and a local Terminal view open.
  await local.call('composition.apply', {
    projectId,
    compositionId: 'main',
    expectedVersion: 0,
    changeId: 'seed-servers-term',
    operations: [{
      op: 'replace',
      rootId: 'root',
      nodes: [
        { id: 'root', kind: 'group', presentation: { mode: 'tabs' }, children: ['v-servers', 'v-term'] },
        { id: 'v-servers', kind: 'view', component: 'rho.servers', version: '1', props: { title: 'Servers' }, bindings: {} },
        { id: 'v-term', kind: 'view', component: 'rho.console', version: '1', props: { title: 'Terminal', form: 'terminal' }, bindings: {} },
      ],
    }],
  });

  const launched = await launchCaptureBrowser();
  browser = launched.browser;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`); });

  await page.addInitScript(() => {
    localStorage.setItem('rho.language.v1', 'zh-CN');
    localStorage.setItem('rho.theme.v1', JSON.stringify({ mode: 'dark', preset: 'graphite' }));
  });

  await page.goto(`${service.url}/#project=${encodeURIComponent(projectId)}&page=studio&workspace=main&view=v-servers&panel=none`, { waitUntil: 'domcontentloaded' });

  // 1. Servers view shows Terminal quick action on local card, registered remote server cards, and Hoploom saved hosts
  const volcanoCard = page.locator('.sv-place[data-place-id="volcano"]');
  await volcanoCard.waitFor({ state: 'visible', timeout: 15000 });
  const volcanoTermBtn = volcanoCard.locator('.sv-terminal-btn');
  await volcanoTermBtn.waitFor({ state: 'visible', timeout: 10000 });
  await page.locator('.sv-available-row').first().locator('button', { hasText: '终端' }).waitFor({ state: 'visible', timeout: 10000 });
  if (shotDir) await page.screenshot({ path: join(shotDir, '01-servers-terminal-action.png') });

  // 2. Click Terminal on 115-volcano -> opens new Studio tab titled 115-volcano with live remote PTY
  await volcanoTermBtn.click();
  await page.locator('.terminal-pane[data-remote="115-volcano"][data-state="live"]').waitFor({ state: 'visible', timeout: 15000 });
  await page.locator('.terminal-status[data-remote="true"] strong', { hasText: '115-volcano' }).waitFor({ state: 'visible', timeout: 10000 });
  await page.locator('.terminal-host-badge', { hasText: 'Hoploom' }).waitFor({ state: 'visible', timeout: 10000 });
  await page.locator('.terminal-restart-btn', { hasText: '重新连接' }).waitFor({ state: 'visible', timeout: 10000 });

  // Wait for mock hoploom banner and type a command into the remote terminal
  await page.waitForFunction(() => document.querySelector('.terminal-screen')?.textContent?.includes('Connected to 115-volcano'), null, { timeout: 10000 });
  await page.locator('.terminal-screen').click();
  await page.keyboard.type('whoami\n');
  await page.waitForFunction(() => document.querySelector('.terminal-screen')?.textContent?.includes('remote-115-volcano:whoami'), null, { timeout: 10000 });
  if (shotDir) await page.screenshot({ path: join(shotDir, '02-remote-terminal-live.png') });

  // 3. Click + New button -> host picker popover displays This machine, Project servers, and Hoploom hosts
  await page.locator('.terminal-new-btn').click();
  const menu = page.locator('.terminal-new-menu');
  await menu.waitFor({ state: 'visible', timeout: 10000 });
  await menu.locator('.terminal-menu-item', { hasText: '本机' }).waitFor({ state: 'visible', timeout: 5000 });
  await menu.locator('.terminal-menu-item', { hasText: 'Lab HPC' }).waitFor({ state: 'visible', timeout: 5000 });
  await menu.locator('.terminal-menu-item', { hasText: 'YuLabServer' }).waitFor({ state: 'visible', timeout: 10000 });
  if (shotDir) await page.screenshot({ path: join(shotDir, '03-terminal-host-menu-dark.png') });

  // 4. Open saved Hoploom host YuLabServer directly from the + New menu
  await menu.locator('.terminal-menu-item', { hasText: 'YuLabServer' }).click();
  await page.locator('.terminal-pane[data-remote="YuLabServer"][data-state="live"]').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('.terminal-screen')?.textContent?.includes('Connected to YuLabServer'), null, { timeout: 10000 });

  // Record current YuLabServer terminalId, click Reconnect, and verify a fresh YuLabServer terminal opens (never resets to local!)
  const beforeIds = (await local.call('console.terminal.list', { projectId })).terminals
    .filter(item => item.remote?.host === 'YuLabServer' && !item.endedAt)
    .map(item => item.terminalId);
  assert.equal(beforeIds.length, 1);

  await page.locator('.terminal-restart-btn').click();
  await page.waitForFunction(
    async () => !!document.querySelector('.terminal-pane[data-remote="YuLabServer"][data-state="live"]'),
    null,
    { timeout: 15000 },
  );
  await page.waitForTimeout(500);
  const afterIds = (await local.call('console.terminal.list', { projectId })).terminals
    .filter(item => item.remote?.host === 'YuLabServer' && !item.endedAt)
    .map(item => item.terminalId);
  assert.equal(afterIds.length, 1);
  assert.notEqual(afterIds[0], beforeIds[0], 'Reconnect must open a fresh remote terminal on the same host');

  // 5. Verify reload persistence + Light mode screenshot
  await page.evaluate(() => {
    localStorage.setItem('rho.theme.v1', JSON.stringify({ mode: 'light', preset: 'ink' }));
  });
  await page.addInitScript(() => {
    localStorage.setItem('rho.language.v1', 'zh-CN');
    localStorage.setItem('rho.theme.v1', JSON.stringify({ mode: 'light', preset: 'ink' }));
  });
  await page.goto(`${service.url}/#project=${encodeURIComponent(projectId)}&page=studio&workspace=main&panel=none`, { waitUntil: 'domcontentloaded' });
  await page.locator('[role="tab"]', { hasText: 'YuLabServer' }).click();
  await page.locator('.terminal-pane[data-remote="YuLabServer"][data-state="live"]').waitFor({ state: 'visible', timeout: 15000 });
  if (shotDir) {
    await page.locator('.terminal-new-btn').click();
    await page.locator('.terminal-new-menu').waitFor({ state: 'visible', timeout: 10000 });
    await page.screenshot({ path: join(shotDir, '04-terminal-remote-light.png') });
  }

  assert.deepEqual(errors, [], `Unexpected browser errors:\n${errors.join('\n')}`);
});
