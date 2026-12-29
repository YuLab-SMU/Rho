// Run after npm run build. All changes, including the version conflict, are
// confined to a fresh project. Each run keeps its own evidence under work/.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserClient } from '../../dist/browser.js';
import { launchCaptureBrowser } from '../../dist/capture/browser.js';
import { RhoClient } from '../../dist/client.js';
import { RhoService } from '../../dist/server.js';

const here = name => fileURLToPath(new URL(name, import.meta.url));
const record = process.argv.includes('--record');
const dark = process.argv.includes('--dark');
const count = process.argv.includes('--crowded') ? 15 : 2;
await fs.mkdir(here('../../work/'), { recursive: true });
const dir = await fs.mkdtemp(here('../../work/ozone-'));
console.log('Ozone review evidence', dir);
const root = path.join(dir, 'projects'), project = path.join(root, 'Ozone review');
const file = name => path.join(project, name);
const notes = 'project-notes.md', table = 'results/monthly_ozone.csv', chart = 'results/counts.png';
const initial = '# Ozone review\n\n## Monthly ozone summary\n\n### Finding\n'
  + 'With complete-cases filtering, **May has n = 24 observations (mean = 24.125 ppb) and August has n = 23 observations (mean = 60.000 ppb)** in [results/monthly_ozone.csv](results/monthly_ozone.csv).\n';
const runR = mode => execFileSync('Rscript', ['--vanilla', 'ozone.R', mode], { cwd: project, stdio: 'inherit' });
await fs.mkdir(project, { recursive: true });
await fs.copyFile(here('ozone.R'), file('ozone.R'));
runR('complete');
await fs.writeFile(file(notes), initial);
await fs.copyFile(file(table), file('results/baseline.csv'));
await fs.copyFile(file(chart), file('results/baseline.png'));

const peer = { command: { file: process.execPath, args: [here('peer.mjs')] } };
const stateDir = path.join(dir, 'state');
const service = await new RhoService({ root, stateDir, port: 0, example: false, keepSessions: false,
  coreBinary: path.join(dir, 'absent-core'), claudeAcp: peer, codexAcp: peer,
  conversations: { ...(count > 4 ? { maxRunning: count, maxConnections: count } : {}), stopGraceMs: 150 } }).start();
let browser, context, page;
try {
  const operator = new RhoClient({ url: service.url, token: service.adminToken });
  const person = new BrowserClient({ url: service.url });
  const { id: projectId } = await operator.call('project.open', { path: 'Ozone review' });
  const call = (method, input = {}) => operator.call(method, { projectId, ...input });
  const route = service.url + '/#project=' + projectId + '&page=';
  await call('graph.read', { mode: 'overview' });
  runR('ozone');
  const csv = await fs.readFile(file(table), 'utf8');
  assert.match(csv, /month-05,May,26,23\.615385/);
  assert.match(csv, /month-08,Aug,26,59\.961538/);
  assert.equal((await call('graph.read', { mode: 'overview' })).staleClaims.total, 1);
  await call('project.openFile', { path: 'ozone.R', compositionId: 'workspace', expectedVersion: 0, changeId: 'open' });

  ({ browser } = await launchCaptureBrowser());
  const viewport = { width: 1440, height: 900 };
  context = await browser.newContext({ viewport, reducedMotion: 'reduce', locale: 'en-US',
    ...(record ? { recordVideo: { dir, size: viewport } } : {}) });
  if (dark) await context.addInitScript(() => {
    localStorage.setItem('rho.theme.v1', JSON.stringify({ mode: 'dark', preset: 'obsidian' }));
  });
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [], report = { sessions: count, dark, errors, widths: [], deltas: [] };
  page.on('pageerror', e => errors.push(e.message));
  const first = selector => page.locator(selector).first();
  const button = name => page.getByRole('button', { name, exact: true }).first();
  const shot = async name => {
    await page.waitForTimeout(record ? 950 : 300);
    await page.screenshot({ path: path.join(dir, name + '.png') });
    console.log(name);
  };

  // A distribution alone cannot identify May. Recheck both tables on review,
  // then force a conflict while the proposal is on screen.
  await page.goto(route + 'overview');
  await first('.overview-history-trigger').click();
  await page.locator('.overview-history-pop button').last().click();
  await first('.rho-md-history-btn[data-rho-action="compare"]').click();
  const key = first('.rho-comparison select'), proposal = first('.note-update-proposal');
  await key.waitFor();
  await shot('01-distributions');
  assert.equal(await page.locator('.note-update button').count(), 0);
  await key.selectOption('month_key');
  for (const size of [viewport, { width: 1050, height: 720 }]) {
    await page.setViewportSize(size);
    await first('.rho-stacked-diff').waitFor();
    await shot('02-months-' + size.width);
    const widths = await first('.review-table-scroll').evaluate(el => [el.clientWidth, el.scrollWidth]);
    assert.equal(widths[0], widths[1]);
    report.widths.push(widths);
    // A fitting table can still put the last digit on a separate line.
    const deltas = await page.locator('.rho-stacked-diff td.rho-diff-delta').evaluateAll(cells =>
      cells.map(cell => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return { value: cell.textContent, lines: new Set([...range.getClientRects()].map(r => r.top)).size };
      }));
    assert.equal(deltas.length, 4);
    for (const delta of deltas) assert.equal(delta.lines, 1, delta.value);
    report.deltas.push(deltas);
  }
  await page.setViewportSize(viewport);
  await button('Review note update').click();
  await proposal.waitFor();
  assert.equal(await proposal.locator('li').count(), 4);
  await shot('03-numbers');
  await key.selectOption('month');
  await proposal.waitFor({ state: 'detached' });
  await button('Review note update').click();
  assert.match(await proposal.innerText(), /May · n/);
  await fs.writeFile(file(table), csv.replace('23.615385', '24.615385'));
  await button('Apply to notes').click();
  assert.match(await first('.note-update [role=alert]').innerText(), /table or finding changed/);
  assert.equal(await fs.readFile(file(notes), 'utf8'), initial);
  await shot('04-conflict');
  await fs.writeFile(file(table), csv);
  await button('Review note update').click();
  await proposal.getByText('Cancel').click();
  assert.equal(await fs.readFile(file(notes), 'utf8'), initial);

  await page.goto(route + 'graph');
  await first('.lg-claim').click();
  assert.match(await first('.gi-transition-gist').innerText(), /rows not matched/i);
  await shot('05-scope');
  const revised = initial.replace('complete-cases filtering', 'all observed ozone readings')
    .replace('24 observations', '26 observations').replace('23 observations', '26 observations')
    .replace('24.125', '23.615385').replace('60.000', '59.961538');
  await button('Edit').click();
  await first('.notes-body .cm-content').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(revised);
  await button('Read').click();
  await first('.notes-save.saved').waitFor();
  await page.reload();
  await page.getByText(/With all observed ozone readings/).first().waitFor();
  assert.equal((await fs.readFile(file(notes), 'utf8')).trim(), revised.trim());
  assert.equal((await call('graph.read', { mode: 'overview' })).staleClaims.total, 0);
  await shot('06-reopened');

  // The three 26s on the new chart are different months. Keep the first one.
  const workspace = route + 'studio&workspace=workspace&panel=none';
  await page.goto(workspace);
  const results = first('[aria-controls="nav-files-results"]');
  if (await results.getAttribute('aria-expanded') === 'false') await results.click();
  const openChart = () => first('#nav-files-results').getByText('counts.png', { exact: true }).click();
  await openChart();
  const zoom = page.getByRole('textbox', { name: 'Image zoom percentage' });
  await zoom.fill('37.5');
  await zoom.press('Enter');
  const image = first('figure[data-fit=custom] img');
  await image.waitFor();
  await button('Stick note').click();
  const box = await image.boundingBox();
  const point = (x, y) => page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 12 });
  await point(.132, .195);
  await page.mouse.down();
  await point(.285, .38);
  await page.mouse.up();
  const composer = first('.rho-postit.composer');
  await composer.locator('textarea').fill('May gained two observations. Check the caption.');
  await composer.getByRole('button', { name: 'Stick only', exact: true }).click();
  const pin = first('.rho-media-pin-box button');
  await pin.waitFor();
  await page.reload();
  await openChart();
  await pin.click();
  await button('Actual size').click();
  await shot('07-inspect');
  const view = await first('figure[data-fit=actual]').boundingBox();
  const mark = await first('.rho-media-pin-box.active').boundingBox();
  assert.ok(mark.x >= view.x && mark.x + mark.width <= view.x + view.width
    && mark.y >= view.y && mark.y + mark.height <= view.y + view.height);
  await fs.copyFile(file('results/baseline.png'), file(chart));
  await page.reload();
  await openChart();
  await pin.filter({ hasText: 'Earlier image' }).click();
  assert.match(await first('.rho-postit-prov').innerText(), /unverified/);
  await shot('08-earlier-image');
  runR('ozone');

  // First session waits. Later prompts must not displace it from the bounded live details.
  const start = async (text, changeId) => (await person.call('conversation.start', { projectId, text, changeId })).conversation.conversationId;
  const editor = first('.cm-content');
  await editor.click();
  await page.keyboard.press('ArrowRight');
  const id = await start('Check May and August', 'counts');
  const read = () => person.call('conversation.read', { projectId, conversationId: id });
  const waiting = first('.studio-agent-pill.state-waiting-input');
  await waiting.waitFor();
  for (let i = 1; i < count; i++) await start('Check the chart ' + i, 'chart-' + i);
  await page.waitForFunction(n => document.querySelectorAll('.studio-agent-pill').length === Math.min(n, 6), count);
  await waiting.waitFor();
  if (count > 6) await first('.studio-agents-lead').filter({ hasText: 'Session details 6/15' }).waitFor();
  await shot('09-queue');
  report.editorFocused = await editor.evaluate(el => el.contains(document.activeElement));
  assert.equal(report.editorFocused, true);
  assert.equal(await page.locator('.studio-agent-pill').count(), Math.min(count, 6));
  await waiting.press('Enter');
  await first('.studio-agent-pop').getByText('Open in Studio').click();
  const gauge = first('.composer-gauge-btn');
  await gauge.click();
  assert.match(await first('.session-context').innerText(), /190,000 available/);
  await shot('10-window');
  await page.keyboard.press('Escape');
  await button('Keep original').click();
  await page.getByText(/Original wording kept/).first().waitFor();
  await gauge.click();
  assert.match(await gauge.getAttribute('aria-label'), /window size unknown/);
  await shot('11-unknown');
  await page.keyboard.press('Escape');
  report.replayWrites = [];
  page.on('request', req => {
    const op = new URL(req.url()).pathname.split('/').at(-1);
    if (['conversation.start', 'conversation.send', 'conversation.permission', 'kernel.run', 'document.edit', 'document.save'].includes(op)) {
      report.replayWrites.push(op);
    }
  });
  await first('.studio-replay-btn').click();
  await first('.studio-replay-toggle').click();
  await first('.side-tl-issue').press('Enter');
  assert.match(await first('.side-tl-hover').innerText(), /may.csv/);
  await shot('12-receipt');
  const track = first('.side-tl-track');
  const receipt = (await read()).turns[0].steps.find(s => s.id === 'missing');
  report.receipt = Date.parse(receipt.outcomeAt ?? receipt.at);
  report.cursor = Number(await track.getAttribute('aria-valuenow'));
  assert.equal(report.cursor, Math.floor(report.receipt / 1000) * 1000 + 999);
  await track.press('End');
  await shot('13-now');
  const recordAfter = await read();
  assert.equal(recordAfter.turns.length, 1);
  assert.deepEqual(report.replayWrites, []);
  assert.deepEqual(recordAfter.observation.tools.map(t => t.outcome), ['rejected', 'returned']);
  assert.equal((await fs.readFile(file(notes), 'utf8')).trim(), revised.trim());
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(dir, 'checks.json'), JSON.stringify(report, null, 2) + '\n');
} catch (error) {
  await page?.screenshot({ path: path.join(dir, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await context?.close();
  await browser?.close();
  await service.close({ stopSessions: true });
  await fs.rm(stateDir, { recursive: true, force: true, maxRetries: 4 });
}
