import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserClient, refreshKey } from '../dist/browser.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoClient } from '../dist/client.js';
import { RhoService } from '../dist/server.js';

test('a fresh subscription invalidates every previous read even at the same service cursor', async () => {
  const client = new BrowserClient({ url: 'http://127.0.0.1:12345' }, async () =>
    Response.json({ ok: true, value: { cursor: 9 } }));
  async function first() {
    const stream = client.observe('one').observe();
    try { return (await stream.next()).value; } finally { await stream.return(); }
  }
  const before = await first(), after = await first();
  assert.equal(before.cursor, after.cursor);
  for (const key of ['project.files.changed', 'kernel.changed', 'resource.changed'])
    assert.ok(refreshKey(after, key) > refreshKey(before, key), key);
});

test('a paired tab rereads files after offline and explicit reconnect without replay or navigation', { timeout: 55000 }, async t => {
  let browser;
  try { ({ browser } = await launchCaptureBrowser()); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  const root = await realpath(await mkdtemp(join(tmpdir(), 'rho-reconnect-')));
  const folder = join(root, 'shared', '研究 01');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'results.csv'), 'value\n1\n');
  const service = await new RhoService({ root, stateDir: join(root, '.state'), example: false,
    coreBinary: '/missing', rscript: '/missing' }).start();
  t.after(async () => {
    await browser.close();
    await service.close();
    await rm(root, { recursive: true, force: true });
  });
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const { id } = await admin.call('project.open', { path: 'shared/研究 01' });
  const { code } = await admin.call('session.browser.pair', { path: 'shared' });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(12000);
  const files = name => page.getByText(name, { exact: true }).first();
  const requests = [];
  let block = false;
  await page.route('**/api/v2/**', route => {
    const request = route.request(), method = new URL(request.url()).pathname.split('/').pop();
    requests.push({ method, scoped: !!request.headers().authorization });
    return block ? route.abort() : route.continue();
  });
  await page.goto(service.url + '/#project=' + id + '&pair=' + code);
  await files('results.csv').waitFor();
  const time = await page.evaluate(() => performance.timeOrigin);
  const reconnect = page.getByRole('button', { name: 'Reconnect', exact: true }).first();
  const live = page.locator('.connect-trigger.live').first();
  const check = async (filename, step) => {
    await live.waitFor();
    await files(filename).waitFor();
    assert.equal(await page.evaluate(() => performance.timeOrigin), time);
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('project'), id);
    assert.ok(requests.some(r => r.method === 'project.entries'));
    assert.deepEqual(requests.filter(r => !r.scoped || /^(action\.|kernel\.|project\.open|conversation\.send)/.test(r.method)), []);
    if (process.env.RHO_RECONNECT_CAPTURE) await page.screenshot({ path: join(process.env.RHO_RECONNECT_CAPTURE, step + '.png') });
  };
  // Hold down all requests until the bounded transport retries have expired.
  block = true;
  await page.context().setOffline(true);
  await reconnect.waitFor();
  await writeFile(join(folder, 'follow-up.csv'), 'value\n2\n');
  await page.waitForTimeout(6500);
  requests.length = 0;
  block = false;
  await page.context().setOffline(false);
  await check('follow-up.csv', 'online');
  // A failed re-read keeps the previous listing. Recover with the in-panel button.
  block = true;
  await page.context().setOffline(true);
  await reconnect.waitFor();
  await writeFile(join(folder, '手动.csv'), 'value\n3\n');
  await page.context().setOffline(false);
  await reconnect.waitFor();
  await files('follow-up.csv').waitFor();
  await page.waitForTimeout(6000);
  requests.length = 0;
  block = false;
  await reconnect.click();
  await check('手动.csv', 'manual');
});
