import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { BrowserClient } from '../dist/browser.js';
import { RhoClient } from '../dist/client.js';
import { RhoService } from '../dist/server.js';
import { detectHoploomBinary } from '../dist/local-apps.js';

function startMockUpstreamApp() {
  let apiHits = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    // Simulate strict security headers like Hoploom / Grafana / Jupyter
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    );
    if (url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Mock Local Tool</title></head><body>
        <h1>Mock Local Dashboard</h1>
        <p id="status">loading</p>
        <script src="/assets/app.js"></script>
      </body></html>`);
      return;
    }
    if (url.pathname === '/assets/app.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      res.end(`fetch('/api/ping').then(r => r.json()).then(d => {
        document.getElementById('status').textContent = 'LIVE:' + d.ok + ':' + d.host;
      });`);
      return;
    }
    if (url.pathname === '/api/ping') {
      apiHits++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, hits: apiHits, host: req.headers.host ?? '' }));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise(r => server.close(() => r())),
      });
    });
  });
}

test('local apps enforce loopback-only URLs, local-browser scope, proxy gate auth, and managed command lifecycle', { timeout: 45000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'rho-local-apps-api-')));
  let service;
  let upstream;
  t.after(async () => {
    try { await service?.close(); } finally {
      await upstream?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  upstream = await startMockUpstreamApp();
  service = await new RhoService({
    root,
    stateDir: join(root, '.state'),
    example: false,
    coreBinary: '/missing',
    rscript: '/missing',
  }).start();

  const local = new BrowserClient({ url: service.url });

  // 1. Reject non-loopback URLs and URL credentials
  await assert.rejects(
    local.localAppSave({ name: 'Remote', url: 'http://example.com:8080' }),
    e => e.error?.kind === 'scope',
  );
  await assert.rejects(
    local.localAppSave({ name: 'Meta', url: 'http://169.254.169.254/latest' }),
    e => e.error?.kind === 'scope',
  );
  await assert.rejects(
    local.localAppSave({ name: 'Creds', url: 'http://user:pass@127.0.0.1:8080' }),
    e => e.error?.kind === 'invalid',
  );

  // 2. Paired browser links cannot list or manage local apps
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const { code } = await admin.call('session.browser.pair', {});
  const sameOriginFetch = (url, init = {}) =>
    fetch(url, { ...init, headers: { ...(init.headers ?? {}), origin: service.url } });
  const pairedConn = await BrowserClient.pair(service.url, code, sameOriginFetch);
  const paired = new BrowserClient(pairedConn, sameOriginFetch);
  await assert.rejects(paired.localAppsList(), e => e.error?.kind === 'scope');

  // 3. Save custom loopback app, open it through the reverse proxy, verify gate cookie & header rewriting
  const saved = await local.localAppSave({ name: 'Metrics Board', url: upstream.url, icon: 'chart' });
  assert.equal(saved.app.status, 'stopped');
  const opened = await local.localAppOpen({ id: saved.app.id });
  assert.equal(opened.app.status, 'running');
  assert.ok(opened.embedUrl?.startsWith('http://127.0.0.1:'));

  // Direct request to proxy without gate cookie is refused with 401
  const proxyOrigin = new URL(opened.embedUrl).origin;
  const unauth = await fetch(proxyOrigin + '/');
  assert.equal(unauth.status, 401);

  // Gate entry sets HttpOnly cookie and redirects; proxied HTML strips X-Frame-Options and rewrites frame-ancestors to Rho origin
  const enter = await fetch(opened.embedUrl, { redirect: 'manual' });
  assert.equal(enter.status, 302);
  const gateCookie = enter.headers.get('set-cookie')?.split(';')[0];
  assert.ok(gateCookie?.startsWith('rho_app_gate='));

  const proxiedHtml = await fetch(proxyOrigin + '/', { headers: { cookie: gateCookie } });
  assert.equal(proxiedHtml.status, 200);
  assert.equal(proxiedHtml.headers.get('x-frame-options'), null);
  assert.match(proxiedHtml.headers.get('content-security-policy') ?? '', new RegExp(`frame-ancestors ${service.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));

  // Stop closes the proxy cleanly
  const stopped = await local.localAppStop({ id: saved.app.id });
  assert.equal(stopped.app?.status, 'stopped');
  await assert.rejects(fetch(proxyOrigin + '/'));

  // Remove cleans up persisted list
  const afterRemove = await local.localAppRemove({ id: saved.app.id });
  assert.ok(!afterRemove.apps.some(a => a.id === saved.app.id));
});

test('sidebar Apps embeds custom local web apps and real Hoploom UI in dedicated full-width App view beside Agent panel', { timeout: 60000 }, async t => {
  let browser;
  try { ({ browser } = await launchCaptureBrowser()); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  t.after(() => browser.close());

  const root = await realpath(await mkdtemp(join(tmpdir(), 'rho-local-apps-e2e-')));
  let service;
  let upstream;
  t.after(async () => {
    try { await service?.close(); } finally {
      await upstream?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  upstream = await startMockUpstreamApp();
  service = await new RhoService({
    root,
    stateDir: join(root, '.state'),
    example: false,
    coreBinary: '/missing',
    rscript: '/missing',
  }).start();

  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  await mkdir(join(root, 'demo-study'), { recursive: true });
  const proj = await admin.call('project.open', { path: 'demo-study' });

  const ctx = await browser.newContext({
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    viewport: { width: 1400, height: 860 },
  });
  const errors = [];
  ctx.on('page', p => p.on('pageerror', e => errors.push(e.message)));
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);

  await page.goto(`${service.url}/#project=${proj.id}`);
  await page.locator('.nav-apps').waitFor();

  // 1. Add custom app via sidebar "+" button and verify strict-CSP app renders live inside iframe
  await page.locator('.nav-apps .nav-add').click();
  const dialog = page.locator('dialog.app-dialog');
  await dialog.waitFor();
  await dialog.locator('#local-app-name').fill('Metrics Board');
  await dialog.locator('#local-app-url').fill(upstream.url);
  await dialog.getByRole('button', { name: '添加并打开', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });

  await page.locator('.app-view-shell').waitFor();
  const frame = page.frameLocator('iframe.app-view-frame');
  await frame.getByText('Mock Local Dashboard').waitFor();
  await frame.locator('#status').getByText(/^LIVE:true:/).waitFor();

  // The sidebar keeps the open app mounted while its menu or editor is visible.
  const row = page.locator('.nav-app-row', { hasText: 'Metrics Board' });
  const more = row.locator('.nav-app-more');
  await row.hover();
  await more.click();
  const menu = page.locator('.nav-ws-pop', { has: page.getByRole('menuitem', { name: /编辑/ }) });
  await menu.waitFor();
  if (process.env.RHO_SCREENSHOT_DIR) {
    await mkdir(process.env.RHO_SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: join(process.env.RHO_SCREENSHOT_DIR, 'app-actions.png'), animations: 'disabled' });
  }
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.matches('.nav-app-more'));
  await more.click();
  await menu.getByRole('menuitem', { name: /编辑/ }).click();
  await dialog.waitFor();
  assert.equal(await dialog.locator('#local-app-name').inputValue(), 'Metrics Board');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await frame.locator('#status').getByText(/^LIVE:true:/).waitFor();

  // Opening the right Agent panel beside the embedded App keeps the iframe live
  await page.getByRole('button', { name: 'Agent 面板', exact: true }).click();
  await page.locator('#conversation-input').waitFor();
  await frame.locator('#status').getByText(/^LIVE:true:/).waitFor();

  // 2. If Hoploom CLI is installed locally, verify clicking Hoploom in sidebar launches & embeds real Hoploom React UI!
  const hoploomBin = await detectHoploomBinary();
  if (hoploomBin) {
    await page.locator('.nav-apps .nav-app-btn', { hasText: 'Hoploom' }).click();
    await page.locator('.app-view-title', { hasText: 'Hoploom' }).waitFor();
    await page.locator('.app-view-status.running').waitFor({ timeout: 20000 });
    const hlFrame = page.frameLocator('iframe.app-view-frame');
    // Real Hoploom React app boots via /api/bootstrap and renders its workspace (Hosts / Hoploom)
    await hlFrame.locator('body').waitFor();
    await page.waitForFunction(() => {
      const iframe = document.querySelector('iframe.app-view-frame');
      return Boolean(iframe && iframe.getAttribute('src')?.startsWith('http://127.0.0.1:'));
    });
    // Wait for Hoploom's actual UI heading or host table to hydrate inside the iframe
    await hlFrame.locator('#root').waitFor({ timeout: 15000 });
    await hlFrame.locator('#root > *').first().waitFor({ timeout: 15000 });
    // Stop Hoploom cleanly from the App header
    await page.locator('.app-view-actions').getByRole('button', { name: '停止', exact: true }).click();
    await page.locator('.app-view-status.stopped').waitFor();
  }

  assert.deepEqual(errors, []);
});
