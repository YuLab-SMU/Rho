import { inspect } from './support/records.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { RhoService, layeredGrantLimits } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { BrowserClient } from '../dist/browser.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { standIn } from './support/stand-in.mjs';

// A real R session draws a real ggplot; the figure it is kept as is what the person selects in
// and what the Agent reads. Without R and the describer's packages this is skipped, not passed.
const rscript = process.env.RHO_RSCRIPT ?? 'Rscript';
const probe = spawnSync(rscript, ['-e', 'cat(all(vapply(c("ggplot2","svglite","xml2","jsonlite"), requireNamespace, TRUE, quietly = TRUE)))'], { encoding: 'utf8' });
const skip = probe.stdout?.trim() === 'TRUE' ? false : 'R with ggplot2, svglite, xml2 and jsonlite is not available';
// A stand-in Claude Code CLI that keeps the message it was given and answers it.
const stub = log => `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2), at = name => args[args.indexOf(name) + 1];
const session = args.includes('--resume') ? at('--resume') : at('--session-id');
let text = ''; process.stdin.on('data', d => text += d);
process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ text }) + '\\n');
  const out = record => process.stdout.write(JSON.stringify({ session_id: session, ...record }) + '\\n');
  out({ type: 'system', subtype: 'init', model: 'fake-model' });
  out({ type: 'assistant', message: { content: [{ type: 'text', text: 'read' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'read', num_turns: 1, duration_ms: 5, total_cost_usd: 0 });
});
`;

test('a plot drawn in the Notebook is a figure the person selects in, asks about, and the Agent reads and points back into', { skip, timeout: 240000 }, async t => {
  const root = await fs.mkdtemp(path.join(process.platform === 'win32' ? tmpdir() : '/tmp', 'rho-figures-'));
  const log = path.join(root, 'claude.jsonl');
  await fs.mkdir(path.join(root, 'work'));
  // The Claude CLI's system prompt is over several lines: on Windows an .exe stands in, not a batch file.
  const claude = await standIn(path.join(root, 'claude-stub.mjs'), stub(log), { exe: true });
  const service = await new RhoService({ root, stateDir: path.join(root, '.service'), rscript, claude, agentBackend: 'claude-cli' }).start();
  t.after(async () => { await service.close(); await fs.rm(root, { recursive: true, force: true }); });
  const operator = new RhoClient({ url: service.url, token: service.adminToken });
  const p = await operator.call('project.open', { path: 'work' });
  const person = new BrowserClient({ url: service.url });
  const call = (method, input = {}) => person.call(method, { projectId: p.id, ...input });

  const ran = await call('kernel.run', { language: 'r', changeId: 'volcano', waitMs: 180000, code: `library(ggplot2); set.seed(2)
res <- data.frame(log2FoldChange = rnorm(300, 0, 2), padj = 10^-runif(300, 0, 10), row.names = sprintf("gene%03d", 1:300))
ggplot(res, aes(log2FoldChange, -log10(padj))) + geom_point()` });
  assert.equal(ran.cell.state, 'done', JSON.stringify(ran.cell.outputs));
  const plot = ran.cell.outputs.find(o => o.kind === 'plot');
  assert.deepEqual([plot.figure.describer, plot.figure.marks, plot.figure.bound], ['ggplot', 300, 300], 'the cell\'s plot names what was described');
  const { cellId } = ran.cell;

  // The browser reads the whole record to draw it; the summary leaves the picture out.
  const view = await call('figure.read', { cellId, plot: 1, form: 'view' });
  assert.match(view.record.svg, /data-rho="/);
  const summary = await call('figure.read', { cellId, plot: 1 });
  assert.equal(summary.record, undefined);
  assert.equal(summary.summary.layers[0].marks, 300);
  assert.equal(summary.figure.cell.code.includes('geom_point'), true, 'the Agent reads the code that drew it');

  // The person brushes the strongest genes and asks about them.
  const strong = await call('figure.read', { cellId, plot: 1, where: [{ column: 'padj', op: 'lt', value: 1e-8 }], limit: 500 });
  assert.ok(strong.matched.total >= 15, 'enough marks to go past what a message carries');
  const kept = await call('figure.select', { cellId, plot: 1, marks: strong.matched.marks, changeId: 'ask-1' });
  assert.equal(kept.selection.by, 'browser:local');
  const sent = await call('conversation.start', { changeId: 'ask-these', text: 'What are these?', uiContext: { page: 'notebook', figure: { cellId, plot: 1, selectionId: kept.selection.selectionId } } });
  let turn;
  for (let i = 0; i < 400 && (!turn || turn.state === 'running'); i++) { await new Promise(r => setTimeout(r, 25)); turn = (await call('conversation.read', { conversationId: sent.conversation.conversationId })).turns[0]; }
  assert.equal(turn.text, 'What are these?', 'the person\'s words stay as they wrote them');
  const brief = turn.uiContext.figureSelection;
  assert.equal(brief.count, strong.matched.total);
  assert.equal(brief.rowsShown, 12, 'the message carries the first rows; the rest are read');
  assert.match(brief.rows[0].values ? Object.keys(brief.rows[0].values).join() : '', /padj/);
  const [given] = (await fs.readFile(log, 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  assert.match(given.text, /^What are these\?/);
  assert.match(given.text, /figureSelection is what "these"/);
  assert.ok(given.text.includes(kept.selection.selectionId));

  // A selection the figure no longer keeps is said to be unavailable; the message still goes.
  const gone = await call('conversation.start', { changeId: 'ask-gone', text: 'And these?', uiContext: { page: 'notebook', figure: { cellId, plot: 1, selectionId: 'f-0000000000000000' } } });
  assert.match(gone.turn.uiContext.figureSelection.unavailable, /no such selection/);

  // The Agent's grant reads figures and points into them, within the method budget.
  const grant = path.join(root, 'agent.json');
  const connection = await service.agentConnection(p.id, 'figures', grant, undefined, undefined, 'layered-business');
  assert.ok(connection.methods.includes('figure.read') && connection.methods.includes('figure.select'));
  assert.ok(connection.methods.length <= layeredGrantLimits.maxMethods, `${connection.methods.length} methods`);
  const agent = new RhoClient(JSON.parse(await fs.readFile(grant, 'utf8')));
  const rows = await agent.call('figure.read', { projectId: p.id, cellId, plot: 1, selection: kept.selection.selectionId, limit: 500 });
  assert.equal(rows.rows.length, strong.matched.total);
  const top = rows.rows.sort((a, b) => a.values.padj - b.values.padj).slice(0, 3).map(r => r.mark);
  const beforeSelection = await call('observation.snapshot');
  const pointed = await agent.call('figure.select', { projectId: p.id, cellId, plot: 1, marks: top, note: 'The three smallest padj', changeId: 'top-3' });
  const patch = await call('observation.snapshot', { after: beforeSelection.cursor, knownCatalogDigest: beforeSelection.catalogDigest });
  assert.equal(patch.refresh, 'parts');
  assert.ok(patch.changes.includes('figure.changed'));
  assert.ok(!('documents' in patch || 'catalog' in patch));
  assert.match(pointed.selection.by, /^agent:/);
  const notifications = (await inspect(p.root, records => records.events())).events;
  assert.deepEqual(notifications.filter(e => e.type === 'figure.changed').slice(-2).map(e => e.principal),
    [pointed.selection.by, 'browser:local']);
  const listed = await call('figure.read', { cellId, plot: 1, form: 'selections' });
  assert.deepEqual(listed.selections.map(s => s.note), ['The three smallest padj', ''], 'the person sees the Agent\'s marks, newest first');
  await assert.rejects(agent.call('figure.select', { projectId: p.id, cellId, plot: 1, marks: top.slice(1), note: 'The three smallest padj', changeId: 'top-3' }), e => e.error?.kind === 'conflict');
  await assert.rejects(call('figure.read', { cellId: 'k-0000000000000000', plot: 1 }), e => e.error?.kind === 'not_found');

  // A plot the cell saves with ggsave is a figure of the file: read by its path, selected by the
  // SHA-256 of the bytes a page shows, carried by a message and read by the Agent the same way.
  const saving = await call('kernel.run', { language: 'r', changeId: 'save', waitMs: 180000, code: `dir.create("results"); ggsave("results/volcano.png", ggplot(res, aes(log2FoldChange, -log10(padj))) + geom_point(), width = 6, height = 5, dpi = 120)` });
  const saved = saving.cell.saved?.[0];
  assert.ok(saved?.figure, JSON.stringify(saving.cell));
  assert.deepEqual([saved.path, saved.figure.marks], ['results/volcano.png', 300]);
  const byPath = await call('figure.read', { path: 'results/volcano.png' });
  assert.deepEqual([byPath.figure.sha256, byPath.figure.cellId, byPath.summary.layers[0].marks], [saved.sha256, saving.cell.cellId, 300]);
  const fileKept = await call('figure.select', { revision: byPath.figure.revision, path: 'results/volcano.png', sha256: saved.sha256, marks: ['0.0', '0.1', '0.2'], changeId: 'ask-file' });
  assert.equal(fileKept.selection.revision, byPath.figure.revision);
  const askedFile = await call('conversation.start', { changeId: 'ask-file', text: 'Which genes are these?', uiContext: { page: 'sources:results', figure: { revision: byPath.figure.revision, path: 'results/volcano.png', sha256: saved.sha256, selectionId: fileKept.selection.selectionId } } });
  assert.deepEqual([askedFile.turn.uiContext.figureSelection.path, askedFile.turn.uiContext.figureSelection.count], ['results/volcano.png', 3]);
  for (let i = 0; i < 400 && (await fs.readFile(log, 'utf8')).trim().split('\n').length < 3; i++) await new Promise(r => setTimeout(r, 25));
  const fileGiven = (await fs.readFile(log, 'utf8')).trim().split('\n').map(l => JSON.parse(l)).find(m => m.text.startsWith('Which genes are these?'));
  assert.match(fileGiven.text, /the figure saved as results\/volcano\.png/);
  assert.ok(fileGiven.text.includes(`figure.read {revision: "${byPath.figure.revision}", selection}`));
  assert.equal((await agent.call('figure.read', { projectId: p.id, revision: byPath.figure.revision, selection: fileKept.selection.selectionId })).rows.length, 3);
  await assert.rejects(call('figure.read', { path: 'results/nothing.png' }), e => e.error?.kind === 'not_found');

  // A ggplot assigned to a variable (without printing or ggsave) is described on kernel.inspect,
  // cached with a stable sha256 for the same cell state, and supports interactive figure.read/select.
  const assigned = await call('kernel.run', { language: 'r', changeId: 'assign-var', waitMs: 180000, code: 'p_var <- ggplot(res, aes(log2FoldChange, -log10(padj))) + geom_point()' });
  assert.equal(assigned.cell.state, 'done', JSON.stringify(assigned.cell.outputs));
  const inspected1 = await call('kernel.inspect', { language: 'r', name: 'p_var', picture: true });
  assert.equal(inspected1.state, 'shown', JSON.stringify(inspected1));
  assert.ok(inspected1.object?.picture?.data, 'inspected plot variable carries its PNG preview');
  assert.match(inspected1.object?.figure?.sha256 ?? '', /^[a-f0-9]{64}$/, 'inspected plot variable exposes a sha256 figure record');
  assert.equal(inspected1.object.figure.bound, 300);
  const inspected2 = await call('kernel.inspect', { language: 'r', name: 'p_var', picture: true });
  assert.equal(inspected2.object?.figure?.sha256, inspected1.object.figure.sha256, 'repeated inspect at the same cell reuses the exact sha256');
  const varView = await call('figure.read', { sha256: inspected1.object.figure.sha256, form: 'view' });
  assert.match(varView.record.svg, /data-rho="/);
  const varSel = await call('figure.select', { sha256: inspected1.object.figure.sha256, marks: ['0.0', '0.1'], changeId: 'var-sel' });
  const varAgentRows = await agent.call('figure.read', { projectId: p.id, sha256: inspected1.object.figure.sha256, selection: varSel.selection.selectionId });
  assert.equal(varAgentRows.rows.length, 2);
});

const pdfSkip = skip || (spawnSync(rscript, ['-e', 'stopifnot(requireNamespace("gridGraphics", quietly = TRUE))']).status !== 0 && 'gridGraphics is not available');
test('the centre of a hollow PDF point selects its row only on the displayed page', { skip: pdfSkip, timeout: 120000 }, async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-pdf-pages-'));
  const service = await new RhoService({ root, stateDir: path.join(root, '.service'), rscript, example: false, keepSessions: false }).start();
  let browser;
  t.after(async () => {
    await browser?.close();
    await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true });
  });
  const client = new RhoClient({ url: service.url, token: service.adminToken });
  const { id: projectId } = await client.call('project.create', { name: 'Pages' });
  const file = 'pages.pdf';
  const { cell } = await client.call('kernel.run', {
    projectId, changeId: 'draw', language: 'r', waitMs: 60000,
    code: 'pdf("pages.pdf"); plot(1:3, main="First page"); plot(4:6, main="Second page"); dev.off()',
  });
  assert.deepEqual(cell.saved?.map(item => item.page), [1, 2]);
  const resource = await client.call('resource.register', {
    projectId, expectedDigest: cell.saved[0].sha256,
    declaration: { kind: 'media', path: file, format: { mimeType: 'application/pdf' } },
  });
  const { catalog } = await client.call('observation.snapshot', { projectId });
  const media = catalog.components.find(c => c.id === 'rho.media');
  await client.call('composition.apply', {
    projectId, compositionId: 'workspace', changeId: 'show', expectedVersion: 0,
    operations: [{ op: 'replace', rootId: 'group', nodes: [
      { id: 'group', kind: 'group', children: ['v-doc'] },
      { id: 'v-doc', kind: 'view', component: media.id, version: media.version,
        props: { title: file }, bindings: { data: { id: resource.id, version: resource.version } } },
    ] }],
  });
  ({ browser } = await launchCaptureBrowser());
  const page = await browser.newPage({ viewport: { width: 1250, height: 820 } });
  await page.goto(service.url + '/#project=' + projectId + '&page=studio&workspace=workspace&panel=none');
  const point = page.locator('circle[data-rho]').first();
  await point.click();
  await page.getByText('1 point selected', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByText('Second page', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Clear', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Original PDF' }).click();
  await page.getByRole('button', { name: 'Interactive figure' }).waitFor();
});

test('Console offers an explicit R dependency repair and keeps the redrawn plot selectable after the session ends', { skip: pdfSkip, timeout: 90000 }, async t => {
  const root = await fs.mkdtemp(path.join(process.platform === 'win32' ? tmpdir() : '/tmp', 'rho-console-plot-'));
  const service = await new RhoService({ root, stateDir: path.join(root, '.service'), rscript, example: false, keepSessions: false }).start();
  let browser;
  t.after(async () => {
    await browser?.close();
    await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true });
  });
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const { id: projectId } = await admin.call('project.create', { name: 'Plot' });
  const person = new BrowserClient({ url: service.url });
  const call = (method, input = {}) => person.call(method, { projectId, ...input });
  const draw = 'plot(profile, type="b", pch=19)';
  const run = (changeId, code) => call('kernel.run', { language: 'r', code, changeId, waitMs: 30000 });
  // Shadow a package inside R's own temp directory. Neither attempt needs the network:
  // first the user library is blocked by a file, then the actual installed package is visible.
  const { cell, session } = await run('draw', `
lib <- tempfile()
dir.create(file.path(lib, "gridGraphics", "Meta"), recursive=TRUE)
writeLines(c("Package: gridGraphics", "Version: 0.0.0"), file.path(lib, "gridGraphics", "DESCRIPTION"))
.libPaths(c(lib, .libPaths()))
blocker <- tempfile()
file.create(blocker)
Sys.setenv(R_LIBS_USER=blocker)
profile <- data.frame(hour=1:6, rides=c(8,13,21,34,21,13))
${draw}`);
  assert.match(cell.outputs.find(o => o.kind === 'plot')?.figureProblem ?? '', /Install gridGraphics /);
  const { catalog } = await call('observation.snapshot');
  const component = 'rho.notebook';
  await call('composition.apply', { compositionId: 'workspace', changeId: 'show', expectedVersion: 0,
    operations: [{ op: 'replace', rootId: 'group', nodes: [
      { id: 'group', kind: 'group', children: ['console'] },
      { id: 'console', kind: 'view', component, version: catalog.components.find(v => v.id === component).version, props: { form: 'console' }, bindings: {} },
    ] }],
  });
  ({ browser } = await launchCaptureBrowser());
  const page = await browser.newPage({ viewport: { width: 390, height: 800 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(12000);
  await page.goto(service.url + '/#project=' + projectId + '&page=studio&workspace=workspace&panel=none');
  const log = page.getByRole('log', { name: 'Console' });
  const button = name => log.getByRole('button', { name, exact: true });
  await button('Install gridGraphics').waitFor();
  assert.equal((await call('kernel.read')).cells.length, 1);
  await button('Install gridGraphics').click();
  await button('Retry installation').waitFor();
  const failed = (await call('kernel.read')).cells.at(-1);
  assert.equal(failed.state, 'error');
  assert.match(JSON.stringify(failed.outputs), /Cannot write to the personal R library/);
  await run('restore-library', 'unlink(file.path(lib, "gridGraphics"), recursive=TRUE); Sys.setenv(R_LIBS_USER=lib); stopifnot(requireNamespace("gridGraphics", quietly=TRUE))');
  await button('Retry installation').click();
  await log.getByText(/gridGraphics ready/).waitFor();
  const installed = (await call('kernel.read')).cells;
  assert.equal(installed.length, 4, 'installing never replays the drawing cell');
  assert.equal(installed.at(-1).sessionId, session.sessionId);
  assert.equal(installed.at(-1).state, 'done');
  const redrawn = await run('redraw', draw);
  assert.equal(redrawn.cell.outputs.find(o => o.kind === 'plot')?.figure?.bound, 6, JSON.stringify(redrawn.cell.outputs));
  await log.locator('.nbc-plot').nth(1).scrollIntoViewIfNeeded();
  const points = log.locator('circle[data-rho]');
  await points.nth(3).hover();
  assert.match(await log.locator('.fig-tip').innerText(), /34/);
  await points.nth(3).click();
  await button('Ask the Agent').waitFor();
  await page.keyboard.press('Escape');
  await button('Ask the Agent').waitFor({ state: 'hidden' });
  await call('kernel.stop', { sessionId: session.sessionId, save: false });
  await log.locator('.nbc-plot-line').first().waitFor({ state: 'hidden' });
  await points.nth(0).click();
  await log.getByText('1 point selected', { exact: true }).waitFor();
  assert.equal((await call('kernel.read')).sessions.length, 1);
});
