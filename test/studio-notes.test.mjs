import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { expect } from '@playwright/test';
import { dragRegion, pageRegion, resourceRegion } from '../dist/media-region.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';

test('backwards brushes, edge clicks and PDF page boundaries stay in their own image', () => {
  const a = { x: .75, y: .5 }, b = { x: 0, y: 0 };
  assert.deepEqual(dragRegion(a, b), dragRegion(b, a));
  for (const point of [b, a, { x: 1, y: 1 }]) {
    const r = dragRegion(point, point);
    assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= 1 && r.y + r.height <= 1);
    for (let n = 1; n <= 19; n++) {
      const { page, region } = pageRegion(resourceRegion(r, n, 19), 19);
      assert.equal(page, n);
      for (const key in r) assert.ok(Math.abs(region[key] - r[key]) < 1e-9);
    }
  }
});

function twoPages() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] /MediaBox [0 0 360 500] >>',
    ...[5, 6].map(i => '<< /Type /Page /Parent 2 0 R /Resources << >> /Contents ' + i + ' 0 R >>'),
    ...[60, 160].map(x => {
      const stream = '0 0 1 rg ' + x + ' 240 60 80 re f\n';
      return '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream';
    }),
  ];
  let pdf = '%PDF-1.4\n', xref = 'xref\n0 7\n0000000000 65535 f \n';
  objects.forEach((obj, i) => {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
    pdf += (i + 1) + ' 0 obj\n' + obj + '\nendobj\n';
  });
  return pdf + xref + 'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF';
}

test('Studio keeps notes beside their selected code, rendered Markdown, chart marks and PDF page', async t => {
  let launched;
  try { launched = await launchCaptureBrowser('auto'); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  const { browser } = launched;
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-notes-')));
  const project = path.join(root, 'Read');
  const service = new RhoService({ root, stateDir: path.join(root, 'state'), example: false, coreBinary: '/missing', rscript: '/missing' });
  try {
    await fs.mkdir(project);
    const page = await browser.newPage({ viewport: { width: 1300, height: 810 }, reducedMotion: 'reduce' });
    const png = await page.screenshot({ clip: { x: 0, y: 0, width: 320, height: 180 } });
    const files = { 'plot.png': png, 'script.py': 'first = 42\nsecond = first\n', 'notes.md': 'Repeated text\n\nRepeated text\n', 'handout.pdf': twoPages(), 'blank.png': await page.screenshot({ clip: { x: 0, y: 0, width: 360, height: 180 } }) };
    for (const [name, data] of Object.entries(files)) await fs.writeFile(path.join(project, name), data);
    await fs.writeFile(path.join(project, 'plot.png.rho.json'), JSON.stringify({
      schema: 'rho.figure-map/1', sha256: createHash('sha256').update(png).digest('hex'),
      source: 'scores', key: 'id', rows: [{ id: 'A' }], regions: [{ box: [80, 45, 40, 40], rows: [0] }],
    }));
    await service.start();
    const admin = new CheckedClient({ url: service.url, token: service.adminToken });
    const { id: projectId } = await admin.call('project.open', { path: 'Read' });
    const call = (method, input = {}) => admin.call(method, { projectId, ...input });
    const { catalog } = await call('observation.snapshot');
    const nodes = [];
    for (const name of Object.keys(files)) {
      const component = name.endsWith('.md') ? 'markdown.reader' : name.endsWith('.py') ? 'rho.editor' : 'rho.media';
      const ref = await call(component === 'rho.media' ? 'agent.activity.capture' : 'document.open', { path: name });
      const bindings = component === 'rho.media' ? { data: { id: ref.id, version: ref.version } } : { document: { kind: 'live-document', documentId: ref.id } };
      nodes.push({ kind: 'view', id: 'file' + nodes.length, component, version: catalog.components.find(c => c.id === component).version, props: { title: name }, bindings });
    }
    nodes.unshift({ id: 'holder', kind: 'group', children: nodes.map(n => n.id) });
    await call('composition.apply', { compositionId: 'workspace', expectedVersion: 0, changeId: 'views', operations: [{ op: 'replace', rootId: 'holder', nodes }] });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const tab = name => page.getByRole('tab', { name, exact: true }).click({ timeout: 6000 });
    const button = name => page.getByRole('button', { name, exact: typeof name === 'string' });
    const checkAndFold = async text => {
      // The project sidebar can already show the same text as a preview.
      const note = page.getByRole('article', { name: /^Sticky note on / });
      await expect(note.getByText(text, { exact: true })).toBeVisible();
      await note.getByRole('button', { name: 'Fold sticky note', exact: true }).click();
    };
    const save = async text => {
      const composer = page.getByRole('dialog').getByRole('textbox');
      await composer.fill(text, { timeout: 4000 });
      await composer.press('Enter');
      await checkAndFold(text);
    };
    const brush = async (x, y, w, h) => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + w, y + h, { steps: 6 });
      await page.mouse.up();
    };
    const nearby = async (x, y) => {
      const add = button(/^Add note/);
      await expect(add).toBeVisible();
      const b = await add.boundingBox();
      assert.ok(Math.abs(b.x - x) <= 25 && Math.abs(b.y - y) <= 48);
      await add.click();
    };
    const open = async (name, text) => {
      await button(name).click({ timeout: 5000 });
      await checkAndFold(text);
    };
    await page.goto(service.url + '/#project=' + projectId + '&page=studio&workspace=workspace&panel=none');
    const mark = page.locator('.fig-canvas [data-rho]').first();
    await expect(mark).toBeVisible({ timeout: 12000 });
    const m = await mark.boundingBox();
    await brush(m.x - 3, m.y - 3, m.width + 6, m.height + 6);
    await nearby(m.x + m.width + 3, m.y + m.height + 3);
    await save('Chart marks');
    const [note] = (await call('observation.snapshot')).annotations;
    assert.equal(note.anchor.kind, 'figure');
    assert.deepEqual(note.anchor.marks, ['0.0']);
    assert.ok(Math.abs(note.anchor.bbox.x - .25) < .01);
    await button('Stick note on area').click();
    const r = await page.locator('.rho-media-overlay.annotating').boundingBox();
    await brush(r.x + r.width / 2, r.y + 40, 50, 35);
    await save('Chart region');
    await page.reload();
    await open('#1', 'Chart marks');
    await open('#2', 'Chart region');
    // The saved region should not block inspecting underlying marks.
    await mark.click();
    await expect(button('Note on selection')).toBeVisible();

    await tab('script.py');
    const line = page.locator('.cm-line').filter({ hasText: 'second' });
    await line.click({ position: { x: 10, y: 7 } });
    await expect(button(/^Add note/)).toContainText('L2');
    await page.keyboard.press('Shift+ArrowRight');
    await expect(button(/^Add note/)).toContainText('L2');
    await page.keyboard.press('Escape');
    await expect(button(/^Add note/)).toHaveCount(0);
    // Dismiss before the next paint, while the caret measurement is still pending.
    await line.evaluate(async el => {
      el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'ArrowRight', shiftKey: true }));
      el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await expect(button(/^Add note/)).toHaveCount(0);
    await line.click({ position: { x: 12, y: 7 } });
    await button(/^Add note/).click();
    await save('Line two');
    await open('Open sticky note on L2', 'Line two');

    await tab('notes.md');
    const paragraph = page.locator('.rho-md-page p').nth(1);
    await expect(paragraph).toBeVisible();
    const p = await paragraph.boundingBox();
    await brush(p.x, p.y + 10, 68, 0);
    await nearby(p.x + 68, p.y + 10);
    await save('Second paragraph');
    await open('Open note · L3', 'Second paragraph');
    await button('Edit').click();
    await open('Open sticky note on L3', 'Second paragraph');

    await tab('handout.pdf');
    const pdf = page.locator('canvas[data-pdf-page]');
    await expect(pdf).toBeVisible();
    // Page controls are outside the drawing, even in explicit area mode.
    await button('Stick note').click();
    await button('Next').click();
    await expect(pdf).toHaveAttribute('data-pdf-page', '2');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await button(/Drag to mark an area/).click();
    const sheet = await pdf.boundingBox();
    await brush(sheet.x + 50, sheet.y + 100, 75, 48);
    await nearby(sheet.x + 125, sheet.y + 148);
    await save('Second page');
    await button('Previous').click();
    await expect(pdf).toHaveAttribute('data-pdf-page', '1');
    await expect(button('#1')).toHaveCount(0);
    await button('Next').click();
    await expect(pdf).toHaveAttribute('data-pdf-page', '2');
    await button('Fit width').click();
    // A brush can start before the overlay has followed the resized page.
    const wide = await pdf.boundingBox();
    const start = { x: wide.x + 30, y: wide.y + 60 };
    await brush(start.x, start.y, 92, 68);
    const draft = page.locator('.rho-media-draft-box');
    await expect(draft).toBeVisible();
    await expect.poll(async () => {
      const bounds = await draft.boundingBox();
      return bounds ? Math.max(Math.abs(bounds.x - start.x), Math.abs(bounds.y - start.y)) : Infinity;
    }, { message: 'the draft starts at the pointer on the resized page' }).toBeLessThan(2);
    await page.keyboard.press('Escape');
    await open('#1', 'Second page');

    await page.getByLabel('2 PNG files', { exact: true }).selectOption({ label: 'blank.png' });
    await expect(page.getByRole('tab', { name: 'blank.png' })).toHaveAttribute('aria-selected', 'true');
    const image = page.locator('.rho-media-stage img:visible');
    await expect(image).toBeVisible();
    await expect(page.locator('.rho-media-overlay:visible')).toBeVisible();
    const rect = await image.boundingBox();
    await brush(rect.x + 12, rect.y + 11, 52, 48);
    await nearby(rect.x + 64, rect.y + 59);
    await save('Static image');
    await open('#1', 'Static image');
    // The ordinary workspace has no conversation. Preserve ownership,
    // selection, draft text and undo across both projections.
    const before = await call('composition.read', { compositionId: 'workspace' });
    const setLayout = async name => {
      await button('Studio layout').click();
      await page.getByRole('menuitemradio', { name }).click();
    };
    await setLayout(/^Timeline/);
    const flow = page.getByRole('region', { name: 'Windows by first appearance' });
    await expect(flow.locator('.flow-window')).toHaveCount(4);
    await expect(flow.locator('[data-stack] .flow-title')).toContainText('blank.png');
    await flow.getByRole('button', { name: 'Previous file in stack' }).click();
    await expect(flow.locator('[data-stack] .flow-title')).toContainText('plot.png');
    await setLayout(/^Panels/);
    await expect(page.getByRole('tab', { name: 'plot.png' })).toHaveAttribute('aria-selected', 'true');
    await tab('script.py');
    await line.click();
    await page.keyboard.press('End');
    await page.keyboard.insertText(' # draft');
    await setLayout(/^Timeline/);
    await expect(flow.locator('.cm-content[aria-label="script.py"]')).toContainText('# draft');
    await setLayout(/^Panels/);
    await expect(line).toContainText('# draft');
    await line.click();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(line).not.toContainText('# draft');
    const after = await call('composition.read', { compositionId: 'workspace' });
    assert.equal(after.version, before.version);
    assert.deepEqual(after.nodes, before.nodes);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true });
  }
});
