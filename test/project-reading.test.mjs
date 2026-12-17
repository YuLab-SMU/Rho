import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

test('Overview opens a large lesson alongside its source and a Studio return restores each reading position', async t => {
  let launched;
  try {
    launched = await launchCaptureBrowser('auto');
  } catch {
    t.skip('No local Chromium/Chrome binary available');
    return;
  }
  const { browser } = launched;
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-lesson-')));
  const service = new RhoService({
    root, stateDir: path.join(root, '.service'), example: false, port: 0,
    coreBinary: '/missing', rscript: '/missing'
  });
  try {
    const dir = path.join(root, 'workshop');
    await fs.mkdir(dir);
    const sections = Array.from({ length: 140 }, (_, i) => 'Section ' + i);
    await fs.writeFile(path.join(dir, 'lesson.html'), '<!doctype html><h1>Plot workshop</h1>' +
      sections.map(s => '<h2>' + s + '</h2>').join('') + '<!--' + 'x'.repeat(1024 * 1024) + '-->');
    await fs.writeFile(path.join(dir, 'lesson.qmd'), sections.map(s => '## ' + s).join('\n\n'));
    await service.start();
    const client = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await client.call('project.open', { path: 'workshop' });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(service.url + '/#project=' + project.id + '&page=overview');
    const click = label => page.getByText(label, { exact: true }).first().click();
    await click('Open together');
    const title = page.frameLocator('iframe.rho-html-frame').locator('h1');
    const source = page.locator('.cm-scroller:visible');
    await expect(title).toHaveText('Plot workshop');
    await expect(source).toBeVisible();
    const reading = () => Promise.all([
      title.evaluate(() => window.scrollY),
      source.evaluate(node => {
        const top = node.getBoundingClientRect().top;
        return [...node.querySelectorAll('.cm-line')].find(line => {
          const rect = line.getBoundingClientRect();
          return rect.top >= top && rect.top < top + 80 && line.textContent.startsWith('## Section ');
        })?.textContent;
      })
    ]);
    await title.evaluate(() => window.scrollTo(0, 2100));
    await source.evaluate(node => { node.scrollTop = 1450; });
    // The editor measures virtual lines after scrolling. Compare the actual reading anchor.
    await expect.poll(reading).toEqual([2100, expect.stringMatching(/^## Section [1-9]\d+$/)]);
    const before = await reading();
    await click('Overview');
    await expect(source).toHaveCount(0);
    await click('Open Workspace');
    await expect(title).toHaveText('Plot workshop');
    await expect.poll(reading).toEqual(before);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
