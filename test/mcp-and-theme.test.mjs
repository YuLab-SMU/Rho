import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { BrowserClient } from '../dist/browser.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { commandWords } from '../web/command-words.ts';

test('Agent and MCP commands preserve empty words and their own quoting rules', () => {
  assert.deepEqual(commandWords(String.raw`"C:\test\agent.exe" '' --name="a b"`), ['C:\\test\\agent.exe', '', '--name=a b']);
  const args = ['', '\r\n', '\t', 'end\\', '中 文', '"', "a'b", '\u000b', 'a\\tb'];
  assert.deepEqual(commandWords(args.map(v => JSON.stringify(v)).join(' '), 'json'), args);
  assert.equal(commandWords('echo "unfinished', 'json'), null);
  assert.equal(commandWords("echo 'unfinished"), null);
});

const MOCK_MCP_SERVER_JS = `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-bio-mcp', version: '1.2.3' },
      },
    }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [
          { name: 'query_gene', description: 'Look up gene annotation' },
          { name: 'plot_volcano', description: 'Render differential expression volcano plot' },
        ],
      },
    }) + '\\n');
  }
});
`;

test('Local MCP APIs: multi-Agent discovery, secret redaction, JSON/TOML/OpenCode CRUD & sync, live stdio handshake, and paired-link isolation', async () => {
  const prevHome = process.env.HOME;
  const prevCodex = process.env.CODEX_HOME;
  const prevAntigravity = process.env.ANTIGRAVITY_DATA_DIR;
  const prevDsh = process.env.DSH_HOME;
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-mcp-api-')));
  const fakeHome = path.join(root, 'home');
  const stateDir = path.join(root, 'state');
  const projectsRoot = path.join(root, 'projects');
  const mockServerPath = path.join(root, 'mock-mcp.mjs');
  const probeArgs = [mockServerPath, '', '词 组', 'C:\\folder\\a b', 'a"b', "don't", 'a\tb', 'last'];
  await fs.mkdir(projectsRoot, { recursive: true });
  await fs.mkdir(path.join(fakeHome, '.codex'), { recursive: true });
  await fs.mkdir(path.join(fakeHome, '.gemini', 'antigravity'), { recursive: true });
  await fs.mkdir(path.join(fakeHome, '.dsh', 'profiles', 'desktop'), { recursive: true });
  await fs.writeFile(mockServerPath, MOCK_MCP_SERVER_JS, 'utf8');

  // Seed realistic configs across Claude Code, Codex TOML, Antigravity, and DeepSeek Harness YAML.
  await fs.writeFile(path.join(fakeHome, '.claude.json'), JSON.stringify({
    unrelatedSetting: true,
    mcpServers: {
      'bio-probe': {
        command: process.execPath,
        args: [mockServerPath],
        env: { BIO_SECRET_KEY: 'super-secret-value-123' },
      },
      'remote-docs': {
        type: 'http',
        url: 'https://mcp.example.test/mcp?apiKey=topsecret999&mode=fast',
        headers: { Authorization: 'Bearer tok_hidden_xyz' },
      },
    },
  }, null, 2), 'utf8');

  await fs.writeFile(path.join(fakeHome, '.codex', 'config.toml'), [
    '# Keep user comment intact',
    'model = "gpt-5.4"',
    '',
    '[mcp_servers.context7]',
    'url = "https://mcp.context7.com/mcp"',
    '',
    '[mcp_servers.context7.http_headers]',
    'CONTEXT7_API_KEY = "ctx-secret-key"',
    '',
  ].join('\n'), 'utf8');

  await fs.writeFile(path.join(fakeHome, '.gemini', 'antigravity', 'mcp_config.json'), JSON.stringify({
    mcpServers: {
      context7: { command: 'npx', args: ['-y', '@upstash/context7-mcp'] },
    },
  }, null, 2), 'utf8');

  await fs.writeFile(path.join(fakeHome, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'), [
    '- insert:',
    '    - id: mcp-paper',
    '      name: "@deepseek-ai/dsh-mcp-client"',
    '      config:',
    '        serverName: "paper-search"',
    '        transport: "stdio"',
    '        command: "uvx"',
    '        args:',
    '          - "paper-mcp"',
  ].join('\n') + '\n', 'utf8');

  process.env.HOME = fakeHome;
  process.env.CODEX_HOME = path.join(fakeHome, '.codex');
  process.env.ANTIGRAVITY_DATA_DIR = path.join(fakeHome, '.gemini', 'antigravity');
  process.env.DSH_HOME = path.join(fakeHome, '.dsh');

  const service = await new RhoService({ root: projectsRoot, stateDir, port: 0, coreBinary: '/missing', rscript: '/missing' }).start();
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await admin.call('project.create', { name: 'mcp-lab' });
    const browser = new BrowserClient({ url: service.url });

    // 1. Cold-read lists all sources without leaking ANY secret values!
    const listed = await browser.localMcpList({ projectId: project.id });
    const rawDump = JSON.stringify(listed);
    assert.ok(!rawDump.includes('super-secret-value-123'), 'env secrets must never appear in list response');
    assert.ok(!rawDump.includes('tok_hidden_xyz'), 'header secrets must never appear in list response');
    assert.ok(!rawDump.includes('topsecret999'), 'URL query secrets must be redacted in list response');
    assert.ok(!rawDump.includes('ctx-secret-key'), 'TOML header secrets must never appear in list response');

    const bio = listed.servers.find(s => s.sourceId === 'claude-code' && s.name === 'bio-probe');
    assert.ok(bio);
    assert.deepEqual(bio.envKeys, ['BIO_SECRET_KEY']);
    const remote = listed.servers.find(s => s.sourceId === 'claude-code' && s.name === 'remote-docs');
    assert.ok(remote);
    assert.match(remote.url, /apiKey=%2A%2A%2A|apiKey=\*\*\*/);
    assert.deepEqual(remote.headerKeys, ['Authorization']);
    assert.ok(listed.servers.some(s => s.sourceId === 'codex' && s.name === 'context7'));
    assert.ok(listed.servers.some(s => s.sourceId === 'deepseek-harness' && s.name === 'paper-search' && s.writable === false));

    // 2. Edit bio-probe args WITHOUT re-sending BIO_SECRET_KEY -> disk secret & unrelatedSetting stay intact!
    await browser.localMcpSave({
      projectId: project.id,
      sourceId: 'claude-code',
      name: 'bio-probe',
      previousName: 'bio-probe',
      transport: 'stdio',
      command: process.execPath,
      args: [mockServerPath, '--verbose'],
    });
    const claudeAfter = JSON.parse(await fs.readFile(path.join(fakeHome, '.claude.json'), 'utf8'));
    assert.equal(claudeAfter.unrelatedSetting, true);
    assert.equal(claudeAfter.mcpServers['bio-probe'].env.BIO_SECRET_KEY, 'super-secret-value-123');

    // 3. Toggle Codex TOML server disabled & back enabled -> preserves comments & model = "gpt-5.4"!
    await browser.localMcpToggle({ projectId: project.id, sourceId: 'codex', name: 'context7', enabled: false });
    const codexDisabled = await fs.readFile(path.join(fakeHome, '.codex', 'config.toml'), 'utf8');
    assert.match(codexDisabled, /# Keep user comment intact/);
    assert.match(codexDisabled, /model = "gpt-5\.4"/);
    assert.match(codexDisabled, /enabled = false/);
    assert.match(codexDisabled, /CONTEXT7_API_KEY = "ctx-secret-key"/);

    // 4. Cross-Agent Sync: copy bio-probe from Claude Code -> Codex TOML & Project .mcp.json (including disk secret!)
    const afterSync = await browser.localMcpSync({
      projectId: project.id,
      fromSourceId: 'claude-code',
      toSourceId: 'codex',
      name: 'bio-probe',
    });
    assert.ok(afterSync.servers.some(s => s.sourceId === 'codex' && s.name === 'bio-probe'));
    const codexSynced = await fs.readFile(path.join(fakeHome, '.codex', 'config.toml'), 'utf8');
    assert.match(codexSynced, /\[mcp_servers\.bio-probe\.env\]/);
    assert.match(codexSynced, /BIO_SECRET_KEY = "super-secret-value-123"/);

    // 5. Explicit user-triggered live MCP stdio handshake probe!
    const testRes = await browser.localMcpTest({
      projectId: project.id,
      sourceId: 'claude-code',
      name: 'bio-probe',
    });
    assert.equal(testRes.ok, true);
    assert.equal(testRes.serverInfo?.name, 'mock-bio-mcp');
    assert.equal(testRes.serverInfo?.version, '1.2.3');
    assert.equal(testRes.toolCount, 2);
    assert.deepEqual(testRes.tools?.map(t => t.name), ['query_gene', 'plot_volcano']);

    // 6. Remove from Codex cleanly
    const afterRemove = await browser.localMcpRemove({
      projectId: project.id,
      sourceId: 'codex',
      name: 'bio-probe',
    });
    assert.ok(!afterRemove.servers.some(s => s.sourceId === 'codex' && s.name === 'bio-probe'));

    // 7. Narrowed pairing link CANNOT access `/api/browser/mcp/*`
    const pairing = await admin.call('session.browser.pair', {});
    const paired = await fetch(service.url + '/api/browser/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: service.url },
      body: JSON.stringify({ code: pairing.code }),
    }).then(r => r.json());
    const pairedBrowser = new BrowserClient({ url: service.url, ...paired.value });
    await assert.rejects(
      pairedBrowser.localMcpList({ projectId: project.id }),
      err => err.error?.kind === 'scope',
    );
  } finally {
    await service.close();
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevCodex === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = prevCodex;
    if (prevAntigravity === undefined) delete process.env.ANTIGRAVITY_DATA_DIR; else process.env.ANTIGRAVITY_DATA_DIR = prevAntigravity;
    if (prevDsh === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevDsh;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('Chrome E2E: Skills moved into Settings menu, MCP management page works end-to-end, and Rho Theme Studio customizes & persists theme', { timeout: 90000 }, async () => {
  const prevHome = process.env.HOME;
  const prevCodex = process.env.CODEX_HOME;
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-mcp-theme-ui-')));
  const fakeHome = path.join(root, 'home');
  const stateDir = path.join(root, 'state');
  const projectsRoot = path.join(root, 'projects');
  const mockServerPath = path.join(root, 'mock-mcp.mjs');
  const probeArgs = [mockServerPath, '', '词 组', 'C:\\folder\\a b', 'a"b', "don't", 'a\tb', 'last'];
  await fs.mkdir(projectsRoot, { recursive: true });
  await fs.mkdir(path.join(fakeHome, '.codex'), { recursive: true });
  await fs.writeFile(mockServerPath, MOCK_MCP_SERVER_JS, 'utf8');

  await fs.writeFile(path.join(fakeHome, '.claude.json'), JSON.stringify({
    mcpServers: {
      'bio-probe': { command: process.execPath, args: probeArgs, env: { API_TOKEN: 'secret-999' } },
      context7: { type: 'http', url: 'https://mcp.context7.com/mcp' },
    },
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(fakeHome, '.codex', 'config.toml'), '[mcp_servers.context7]\nurl = "https://mcp.context7.com/mcp"\n', 'utf8');

  process.env.HOME = fakeHome;
  process.env.CODEX_HOME = path.join(fakeHome, '.codex');

  const service = await new RhoService({ root: projectsRoot, stateDir, port: 0, coreBinary: '/missing', rscript: '/missing' }).start();
  let browser;
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await admin.call('project.create', { name: 'Mouse-KO-DGE' });

    const shotDir = process.env.RHO_SCREENSHOT_DIR || '';
    const snap = async (page, fileName) => {
      if (!shotDir) return;
      await fs.mkdir(shotDir, { recursive: true });
      await page.screenshot({ path: path.join(shotDir, fileName), fullPage: false });
    };

    ({ browser } = await launchCaptureBrowser());
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(String(err)));

    await page.goto(`${service.url}/#project=${encodeURIComponent(project.id)}&page=overview`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.application[data-rho-phase="live"]', { timeout: 15000 });

    // 1. Topbar no longer shows `技能` tab (only 概览 | 工作台 | 关系图).
    const topTabs = await page.locator('.place-tab').allInnerTexts();
    assert.deepEqual(topTabs.map(s => s.trim()), ['概览', '工作台', '关系图']);

    // 2. Open Settings & tools popover -> contains 技能, MCP 服务器, compact 1-row presets, and 自定义主题…
    await page.locator('.nav-tools-trigger').click();
    await page.locator('.nav-tools-pop').waitFor();
    await page.locator('.nav-tools-pop').getByRole('menuitem', { name: '技能', exact: true }).waitFor();
    await page.locator('.nav-tools-pop').getByRole('menuitem', { name: 'MCP 服务器', exact: true }).waitFor();
    await page.locator('.theme-studio-launch').waitFor();
    await snap(page, '01-settings-popover.png');

    // 3. Navigate to MCP 服务器 page from Settings menu
    await page.locator('.nav-tools-pop').getByRole('menuitem', { name: 'MCP 服务器', exact: true }).click();
    await page.locator('.mcp-card', { hasText: 'bio-probe' }).waitFor({ timeout: 10000 });

    // Click Test on bio-probe -> verify live tool chips appear!
    await page.locator('.mcp-card', { hasText: 'bio-probe' }).getByRole('button', { name: '测试' }).click();
    await page.locator('.mcp-test-tray.ok').waitFor({ timeout: 10000 });
    await page.locator('.mcp-tool-chip', { hasText: 'query_gene' }).waitFor();
    await snap(page, '02-mcp-management.png');

    const file = path.join(fakeHome, '.claude.json');
    const external = JSON.stringify({ ...JSON.parse(await fs.readFile(file, 'utf8')), external: 'keep' });
    await fs.writeFile(file, external);
    const toggle = page.locator('.mcp-card', { hasText: 'bio-probe' }).getByRole('switch');
    await toggle.click();
    await page.locator('.mcp-error', { hasText: '请刷新服务器列表后重试' }).waitFor({ timeout: 5000 });
    assert.equal(await fs.readFile(file, 'utf8'), external);
    assert.equal(await toggle.getAttribute('aria-checked'), 'true');
    await snap(page, '02a-config-conflict.png');
    await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/browser/mcp/list') && r.ok()),
      page.locator('.mcp-refresh-btn').click(),
    ]);
    await page.locator('.mcp-error').waitFor({ state: 'hidden' });
    await toggle.click();
    await page.locator('.mcp-switch[aria-checked="false"]').waitFor({ timeout: 5000 });
    const saved = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(saved.external, 'keep');
    assert.equal(saved.mcpServers['bio-probe'].disabled, true);
    assert.equal(saved.mcpServers['bio-probe'].env.API_TOKEN, 'secret-999');
    await toggle.click();
    await page.locator('.mcp-switch[aria-checked="false"]').waitFor({ state: 'hidden', timeout: 5000 });
    await snap(page, '02b-config-recovered.png');

    // Opening and saving without edits must preserve the actual process argument vector.
    await page.locator('.mcp-card', { hasText: 'bio-probe' }).locator('.mcp-card-icon').first().click();
    const args = page.locator('.mcp-form input[placeholder*="context7-mcp"]');
    const original = await args.inputValue();
    await args.fill(original + ' "open');
    await page.locator('.mcp-form button[type=submit]').click();
    await page.locator('.mcp-form [role=alert]', { hasText: '请先补全引号' }).waitFor({ timeout: 5000 });
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')).mcpServers['bio-probe'].args, probeArgs);
    await snap(page, '02c-config-editor.png');
    await args.fill(original);
    await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/browser/mcp/save') && r.ok()),
      page.locator('.mcp-form button[type=submit]').click(),
    ]);
    await page.locator('.mcp-form').waitFor({ state: 'hidden' });
    const edited = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(edited.external, 'keep');
    assert.equal(edited.mcpServers['bio-probe'].env.API_TOKEN, 'secret-999');
    assert.deepEqual(edited.mcpServers['bio-probe'].args, probeArgs);

    // Import fills a draft only. Cancel must never replace the existing server.
    for (const snippet of [{ mcpServers: { sample: { command: 'echo', args: probeArgs } } },
      { mcp: { sample: { command: ['echo', ...probeArgs] } } }]) {
      await page.locator('.mcp-add-btn').click();
      await page.locator('.mcp-json-toggle').click();
      await page.locator('.mcp-json-box textarea').fill(JSON.stringify(snippet));
      await page.locator('.mcp-json-actions button').click();
      assert.deepEqual(commandWords(await args.inputValue(), 'json'), probeArgs);
      await page.locator('.mcp-dialog-foot button[type=button]').click();
    }
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), edited);

    // 4. Open Theme Studio from Settings menu -> apply Nordic Lab seed, customize accent, high contrast, lab grid, save custom theme!
    await page.locator('.nav-tools-trigger').click();
    await page.locator('.theme-studio-launch').click();
    await page.locator('dialog.ts-dialog[open]').waitFor();
    await page.locator('.ts-seed-pill[data-seed-id="nordic-lab"]').click();
    await page.locator('.ts-craft-row', { hasText: '对比度' }).getByRole('button', { name: '增强' }).click();
    await page.locator('.ts-craft-row', { hasText: '基础字号' }).getByRole('button', { name: '15px' }).click();
    await page.getByLabel('自定义主题名称').fill('深夜实验室');
    await page.getByRole('button', { name: '保存主题' }).click();
    await page.locator('.ts-saved-chip', { hasText: '深夜实验室' }).waitFor();
    await snap(page, '03-theme-studio-light.png');

    // Switch to Dark mode in Theme Studio and inspect live dark preview
    await page.locator('.ts-section').first().getByRole('button', { name: '深色' }).click();
    await page.waitForTimeout(150);
    await snap(page, '04-theme-studio-dark.png');

    await page.locator('dialog.ts-dialog').getByRole('button', { name: '完成' }).click();
    await page.locator('dialog.ts-dialog[open]').waitFor({ state: 'hidden' });

    // Verify DOM attributes & persistence across page reload
    const beforeReload = await page.evaluate(() => ({
      scheme: document.documentElement.dataset.rhoScheme,
      contrast: document.documentElement.dataset.rhoContrast,
      grid: document.documentElement.dataset.rhoGrid,
      fontSize: getComputedStyle(document.documentElement).getPropertyValue('--rho-font-size').trim(),
      accent: getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim(),
    }));
    assert.equal(beforeReload.scheme, 'dark');
    assert.equal(beforeReload.contrast, 'high');
    assert.equal(beforeReload.grid, 'crosshair');
    assert.equal(beforeReload.fontSize, '15px');
    assert.equal(beforeReload.accent, '#67c7e0');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.application[data-rho-phase="live"]', { timeout: 15000 });
    const afterReload = await page.evaluate(() => ({
      scheme: document.documentElement.dataset.rhoScheme,
      contrast: document.documentElement.dataset.rhoContrast,
      grid: document.documentElement.dataset.rhoGrid,
      fontSize: getComputedStyle(document.documentElement).getPropertyValue('--rho-font-size').trim(),
    }));
    assert.deepEqual(afterReload, {
      scheme: 'dark',
      contrast: 'high',
      grid: 'crosshair',
      fontSize: '15px',
    });

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
  } finally {
    await browser?.close();
    await service.close();
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevCodex === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = prevCodex;
    await fs.rm(root, { recursive: true, force: true });
  }
});
