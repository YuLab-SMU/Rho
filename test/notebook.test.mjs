import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RhoService, layeredGrantLimits } from '../dist/server.js';
import { BrowserClient } from '../dist/browser.js';
import { RhoClient } from '../dist/client.js';
// A Unix Host's socket lies under its project, within the socket path limit; Windows Hosts use pipes.
const shortTemp = process.platform === 'win32' ? tmpdir() : '/tmp';

async function setup(t) {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-notebook-'));
  await fs.mkdir(path.join(root, 'project'));
  const service = await new RhoService({ root, stateDir: path.join(root, '.service'), rscript: '/missing', python: process.env.RHO_PYTHON }).start();
  t.after(async () => { await service.close(); await fs.rm(root, { recursive: true, force: true }); });
  const admin = new RhoClient({ url: service.url, token: service.adminToken }), p = await admin.call('project.open', { path: 'project' }), person = new BrowserClient({ url: service.url });
  return { service, admin, p, root, call: (m, b = {}) => person.call(m, { projectId: p.id, ...b }) };
}

test('the person and their Agent share a live session; only the person ends it', async t => {
  const { service, admin, p, root, call } = await setup(t);
  assert.deepEqual((await call('kernel.read')).sessions, [], 'reading starts no session');
  const grant = path.join(root, 'agent.json');
  const connection = await service.agentConnection(p.id, 'notebook', grant, undefined, undefined, 'layered-business');
  assert.ok(connection.methods.length <= layeredGrantLimits.maxMethods);
  for (const method of ['kernel.run', 'kernel.read', 'kernel.inspect', 'kernel.plot', 'kernel.interrupt', 'kernel.checkpoint']) assert.ok(connection.methods.includes(method), method);
  assert.ok(!connection.methods.includes('kernel.stop') && !connection.methods.includes('kernel.start'));
  await assert.rejects(service.agentConnection(p.id, 'notebook-stop', path.join(root, 'stop.json'), ['kernel.stop']), /operator-only|Unknown/);
  await assert.rejects(service.agentConnection(p.id, 'notebook-start', path.join(root, 'start.json'), ['kernel.start']), /operator-only|Unknown/);

  const agent = new RhoClient(JSON.parse(await fs.readFile(grant, 'utf8')));
  const made = await agent.call('kernel.run', { projectId: p.id, language: 'python', code: 'shared = 41', purpose: 'Define a value', changeId: 'a1', waitMs: 30000 });
  assert.equal(made.cell.state, 'done');
  assert.match(made.cell.by, /^agent:/);
  const mine = await call('kernel.run', { language: 'python', code: 'shared + 1', changeId: 'p1', waitMs: 30000 });
  assert.equal(mine.cell.by, 'browser:local');
  // The timeline reads who ran each cell from the read the plugin names for it.
  const catalog = await call('capability.list');
  assert.equal(catalog.plugins.find(entry => entry.id === 'kernel').timeline, 'kernel.events');
  assert.deepEqual((await call('kernel.events')).events.map(e => [e.by, e.label, e.outcome]), [['browser:local', 'shared + 1', 'done'], [made.cell.by, 'Define a value', 'done']]);
  assert.equal(mine.cell.sessionId, made.cell.sessionId, 'the person runs in the Agent\'s session');
  assert.equal(mine.cell.outputs[0].text, '42\n');
  // Both read the same value as the session holds it.
  const seen = await call('kernel.inspect', { language: 'python', name: 'shared' });
  assert.equal(seen.state, 'shown'); assert.equal(seen.object.values.items[0].value, '41');
  assert.equal((await agent.call('kernel.inspect', { projectId: p.id, language: 'python', name: 'shared' })).object.kind, 'value');
  const again = await agent.call('kernel.run', { projectId: p.id, language: 'python', code: 'shared = 41', purpose: 'Define a value', changeId: 'a1' });
  assert.equal(again.cell.cellId, made.cell.cellId, 'a repeated request names the same cell');
  // The person writes a cell with the names its session offers, and runs it where an earlier one
  // stands: a new cell that names the one it took the place of.
  const offered = await call('kernel.complete', { language: 'python', line: 'x = sha' });
  assert.deepEqual([offered.state, offered.from, offered.items], ['shown', 4, [{ label: 'shared', type: 'variable' }]]);
  const inPlace = await call('kernel.run', { language: 'python', code: 'shared + 2', changeId: 'p1b', replaces: mine.cell.cellId, waitMs: 30000 });
  assert.deepEqual([inPlace.cell.replaces, inPlace.cell.outputs[0].text], [mine.cell.cellId, '43\n']);
  assert.equal((await call('kernel.read')).cells.length, 3, 'the earlier run stays in the record');

  // A run that waits for a long cell holds nothing else of the project: reads answer and the
  // person can interrupt it.
  const slow = agent.call('kernel.run', { projectId: p.id, language: 'python', code: 'import time\ntime.sleep(20)', purpose: 'Wait', changeId: 'slow', waitMs: 60000 });
  let running;
  for (let i = 0; i < 100 && !running; i++) { await new Promise(r => setTimeout(r, 50)); running = (await call('kernel.read')).cells.find(c => c.changeId === 'slow' && c.state === 'running'); }
  const asked = Date.now();
  assert.ok(running, 'the waiting run left reads free');
  await call('kernel.interrupt', { cellId: running.cellId });
  const interrupted = await slow;
  assert.equal(interrupted.cell.state, 'interrupted');
  assert.ok(Date.now() - asked < 5000, 'the interrupt was not queued behind the run');

  await assert.rejects(agent.call('kernel.stop', { projectId: p.id, sessionId: made.session.sessionId }), e => e.error?.kind === 'unauthorized');
  await assert.rejects(admin.call('kernel.stop', { projectId: p.id, sessionId: made.session.sessionId }), e => e.error?.kind === 'unauthorized');
  const stopped = await call('kernel.stop', { sessionId: made.session.sessionId });
  assert.equal(stopped.session.stop.by, 'browser:local');
  let read;
  for (let i = 0; i < 200; i++) { read = await call('kernel.read'); if (read.sessions[0].state === 'ended') break; await new Promise(r => setTimeout(r, 20)); }
  assert.equal(read.sessions[0].ending, 'stopped');
  assert.equal(read.cells.length, 4);
  // Only the person starts a session without a cell; an Agent's first cell starts one.
  await assert.rejects(agent.call('kernel.start', { projectId: p.id, language: 'python' }), e => e.error?.kind === 'unauthorized');
  await assert.rejects(admin.call('kernel.start', { projectId: p.id, language: 'python' }), e => e.error?.kind === 'unauthorized');
  const started = await call('kernel.start', { language: 'python' });
  assert.equal(started.session.startedBy, 'browser:local'); assert.equal(started.session.cells, 0);
  assert.notEqual(started.session.sessionId, made.session.sessionId);
  assert.equal((await call('kernel.start', { language: 'python' })).session.sessionId, started.session.sessionId);
  for (let i = 0; i < 100 && (await call('kernel.read')).sessions.find(s => s.sessionId === started.session.sessionId)?.state === 'starting'; i++) await new Promise(r => setTimeout(r, 30));
  const resumed = (await call('kernel.read')).sessions.find(s => s.sessionId === started.session.sessionId);
  assert.equal(resumed.restoredFrom?.count, 1, 'stopping an idle session saved shared = 41 and starting restored it');
});

test('a cell run in a named notebook keeps that notebook and runs in that notebook\'s own session', async t => {
  const { call } = await setup(t);
  const first = await call('kernel.run', { language: 'python', code: 'base = 6', changeId: 'n1', waitMs: 30000 });
  const second = await call('kernel.run', { language: 'python', code: 'print("base" in dir())', notebook: 'nb-1a2b3c4d', changeId: 'n2', waitMs: 30000 });
  assert.equal(second.cell.state, 'done');
  assert.notEqual(second.cell.sessionId, first.cell.sessionId);
  assert.equal(second.session.notebook, 'nb-1a2b3c4d');
  assert.equal(second.cell.outputs.map(o => o.text ?? '').join(''), 'False\n');
  assert.deepEqual((await call('kernel.read')).cells.map(c => c.notebook ?? null), [null, 'nb-1a2b3c4d']);
  // A value is read in the session of the notebook named; the person starts a notebook's session.
  assert.equal((await call('kernel.inspect', { language: 'python', name: 'base' })).state, 'shown');
  assert.equal((await call('kernel.inspect', { language: 'python', notebook: 'nb-1a2b3c4d', name: 'base' })).state, 'missing');
  assert.equal((await call('kernel.start', { language: 'python', notebook: 'nb-1a2b3c4d' })).session.sessionId, second.cell.sessionId);
  // The identity is a short token, not a name: the contract refuses anything else.
  await assert.rejects(call('kernel.run', { language: 'python', code: '1', notebook: 'my notebook', changeId: 'n3' }), error => error.error.kind === 'invalid');
});

test('Agent saves stage checkpoints while discarding or clean-restarting stays person-only, and keepSessions survives service restart', async t => {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-notebook-keep-'));
  await fs.mkdir(path.join(root, 'project'));
  let service = await new RhoService({ keepSessions: true, root, stateDir: path.join(root, '.service'), rscript: '/missing', python: process.env.RHO_PYTHON }).start();
  t.after(async () => { await service.close({ stopSessions: true }); await fs.rm(root, { recursive: true, force: true }); });

  let admin = new RhoClient({ url: service.url, token: service.adminToken });
  const p = await admin.call('project.open', { path: 'project' });
  let person = new BrowserClient({ url: service.url });
  const call = (m, b = {}) => person.call(m, { projectId: p.id, ...b });
  const grant = path.join(root, 'agent.json');
  await service.agentConnection(p.id, 'continuity', grant, undefined, undefined, 'layered-business');
  let agent = new RhoClient(JSON.parse(await fs.readFile(grant, 'utf8')));

  const seeded = await agent.call('kernel.run', { projectId: p.id, language: 'python', code: 'stage_val = [10, 20, 30]', purpose: 'Preprocess cohort', changeId: 'seed-1', waitMs: 30000 });
  const pidBefore = seeded.session.pid;
  const saved = await agent.call('kernel.checkpoint', { projectId: p.id, language: 'python', purpose: 'After cohort preprocessing', changeId: 'stage-cp-1' });
  assert.ok(saved.checkpoint);
  assert.equal((await agent.call('kernel.checkpoint', { projectId: p.id, language: 'python', purpose: 'After cohort preprocessing', changeId: 'stage-cp-1' })).checkpoint.checkpointId, saved.checkpoint.checkpointId);

  // Destructive resets stay with the person at this machine.
  await assert.rejects(agent.call('kernel.checkpoint', { projectId: p.id, language: 'python', discard: true }), e => e.error?.kind === 'unauthorized');
  await assert.rejects(agent.call('kernel.run', { projectId: p.id, language: 'python', code: '1', changeId: 'no-clean', restore: false }), e => e.error?.kind === 'unauthorized');

  // Restart RhoService with keepSessions: the supervised Python session stays alive with the same pid and values.
  await service.close();
  service = await new RhoService({ keepSessions: true, root, stateDir: path.join(root, '.service'), rscript: '/missing', python: process.env.RHO_PYTHON }).start();
  admin = new RhoClient({ url: service.url, token: service.adminToken });
  person = new BrowserClient({ url: service.url });
  agent = new RhoClient(JSON.parse(await fs.readFile(grant, 'utf8')));

  const afterRestart = await call('kernel.read');
  const live = afterRestart.sessions.find(s => s.sessionId === seeded.session.sessionId);
  assert.equal(live.state, 'idle');
  assert.equal(live.pid, pidBefore, 'live session survived RhoService restart with the same pid');
  const check = await agent.call('kernel.run', { projectId: p.id, language: 'python', code: 'sum(stage_val)', changeId: 'sum-1', waitMs: 30000 });
  assert.equal(check.cell.outputs[0].text, '60\n');

  // Removing the project with stop: true stops the supervised session and keeps its checkpoint for reopen.
  await call('project.remove', { stop: true });
  await call('project.restore');
  const reopened = await call('kernel.read');
  assert.ok(reopened.sessions.every(s => s.state === 'ended'));
  assert.equal(reopened.checkpoints.filter(c => c.autoRestore).length, 1);

  // Person can start clean without restoring, or discard.
  const clean = await call('kernel.run', { language: 'python', code: "'stage_val' in globals()", changeId: 'clean-1', restore: false, waitMs: 30000 });
  assert.equal(clean.cell.outputs[0].text, 'False\n');
});

async function consolePage(t, seed) {
  const { launchCaptureBrowser } = await import('../dist/capture/browser.js');
  let browser;
  try { ({ browser } = await launchCaptureBrowser()); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  t.after(() => browser.close());
  const { service, admin, p, call } = await setup(t);
  await seed(call);
  const { catalog } = await call('observation.snapshot');
  const component = 'rho.notebook';
  const nodes = [
    { id: 'group', kind: 'group', children: ['console'] },
    { id: 'console', kind: 'view', component, version: catalog.components.find(c => c.id === component).version, props: { form: 'console' }, bindings: {} },
  ];
  await admin.call('composition.apply', { projectId: p.id, compositionId: 'workspace', expectedVersion: 0, changeId: 'open', operations: [{ op: 'replace', rootId: 'group', nodes }] });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 }, reducedMotion: 'reduce' });
  await page.goto(service.url + '/#project=' + p.id + '&page=studio&workspace=workspace&panel=none');
  return { page, call };
}

test('narrow Console wraps source lines with their prompts and preserves wide printed columns', async t => {
  const code = `value = ("港口 ${'station_'.repeat(22)}"\n         " end")\nprint(value)`;
  const app = await consolePage(t, async call => {
    const { cell } = await call('kernel.run', { language: 'python', code, changeId: 'wrap', waitMs: 30000 });
    assert.equal(cell.state, 'done');
  });
  if (!app) return;
  const { page } = app;
  const input = page.locator('.nbc-input');
  await input.locator('code span:not(.nbc-prompt)').first().waitFor({ state: 'attached', timeout: 8000 });
  for (const width of [390, 1500]) {
    await page.setViewportSize({ width, height: 800 });
    const result = await input.evaluate(el => {
      const range = document.createRange(), selection = window.getSelection();
      range.selectNodeContents(el.querySelector('code'));
      selection.removeAllRanges();
      selection.addRange(range);
      const selected = selection.toString();
      selection.removeAllRanges();
      const prompts = [...el.querySelectorAll('[data-prompt]')];
      return {
        selected, overflow: el.scrollWidth - el.clientWidth, prompts: prompts.map(x => x.dataset.prompt),
        tops: prompts.map(x => x.getBoundingClientRect().top), lineHeight: parseFloat(getComputedStyle(el).lineHeight),
      };
    });
    assert.equal(result.selected, code);
    assert.ok(result.overflow <= 1, 'the command fits without a horizontal scrollbar');
    assert.deepEqual(result.prompts, ['>>>', '...', '>>>']);
    if (width === 390) assert.ok(result.tops[1] - result.tops[0] > 2 * result.lineHeight, 'continuation prompt follows the wrapped line');
  }
  await page.setViewportSize({ width: 390, height: 800 });
  assert.ok(await page.locator('.nbc-out').first().evaluate(el => { el.scrollLeft = 80; return el.scrollLeft > 0; }));
});

test('Console and Notebook draft questions for the failed cell without running or sending', async t => {
  const code = 'raise ValueError("missing hour")';
  const crash = 'import os\nprint("Error in preview: " + "X11 unavailable", flush=True)\nos._exit(1)';
  const cells = [];
  const app = await consolePage(t, async call => {
    for (const source of ['n = 6', code, crash]) {
      const { cell } = await call('kernel.run', { language: 'python', code: source, changeId: 'failure-' + cells.length, waitMs: 30000 });
      cells.push(cell.cellId);
    }
  });
  if (!app) return;
  const { page, call } = app;
  page.setDefaultTimeout(9000);
  const help = page.getByRole('button', { name: 'Ask Agent about this error', exact: true });
  await help.nth(1).waitFor();
  assert.equal(await help.count(), 2);
  assert.ok(await help.last().evaluate(el => el.getBoundingClientRect().right <= innerWidth));
  await help.last().click();
  const box = page.locator('#conversation-input');
  await page.waitForFunction(() => document.querySelector('#conversation-input')?.value.includes('X11 unavailable'));
  const message = await box.inputValue();
  assert.ok(message.includes(cells[2]) && message.includes(crash));
  assert.ok(!message.includes('missing hour'));
  await box.fill('保留这段草稿');
  await page.getByRole('button', { name: 'Close Agent', exact: true }).click();
  await page.setViewportSize({ width: 1320, height: 800 });
  await page.locator('.nb-form').getByRole('button', { name: 'Notebook', exact: true }).click();
  await page.locator('.nb-cell .nb-help').first().waitFor();
  await help.first().click();
  await page.waitForFunction(() => document.querySelector('#conversation-input')?.value.includes('ValueError: missing hour'));
  const edited = await box.inputValue();
  assert.ok(edited.startsWith('保留这段草稿') && edited.includes(code) && edited.includes(cells[1]));
  assert.ok(!edited.includes(cells[2]));
  await help.first().click();
  assert.equal(await box.inputValue(), edited);
  assert.deepEqual((await call('kernel.read')).cells.map(c => c.cellId), cells);
  assert.equal((await call('observation.snapshot')).conversations.length, 0);
});

test('starting and choosing sessions opens their own notebook and language without sending a cell', async t => {
  const { launchCaptureBrowser } = await import('../dist/capture/browser.js');
  let browser;
  try { ({ browser } = await launchCaptureBrowser()); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  t.after(() => browser.close());
  const { service, admin, p, call } = await setup(t);
  const notebook = 'nb-12345678';
  const nodes = [
    { id: 'group', kind: 'group', children: ['book', 'sessions'] },
    { id: 'book', kind: 'view', component: 'rho.notebook', version: '1', props: { title: 'Analysis', notebook, form: 'console' }, bindings: {} },
    { id: 'sessions', kind: 'view', component: 'rho.sessions', version: '1', props: { title: 'Sessions' }, bindings: {} },
  ];
  await admin.call('composition.apply', { projectId: p.id, compositionId: 'workspace', expectedVersion: 0, changeId: 'open',
    operations: [{ op: 'replace', rootId: 'group', nodes }] });
  const page = await browser.newPage({ viewport: { width: 400, height: 800 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(12000);
  const button = name => page.getByRole('button', { name, exact: true });
  const tab = name => page.getByRole('tab', { name, exact: true });
  const shown = name => page.getByRole('tab', { name, exact: true, selected: true }).waitFor();
  const picker = page.getByTitle('Choose a live session', { exact: true });
  const menu = page.getByRole('dialog', { name: 'Choose a live session' });
  const projectPython = page.getByRole('region', { name: 'Python session of Project notebook' });
  const rPrompt = page.getByRole('textbox', { name: 'R prompt' });
  const pyPrompt = page.getByRole('textbox', { name: 'Python prompt' });
  await page.goto(service.url + '/#project=' + p.id + '&page=studio&workspace=workspace&panel=none');
  await tab('Analysis').click();
  await rPrompt.fill('draft <- "保留"');
  await tab('Sessions').click();
  await projectPython.getByRole('button', { name: 'Start' }).click();
  await shown('Project notebook');
  const cell = page.getByRole('textbox', { name: /New Python cell/ });
  await cell.waitFor();
  await picker.filter({ hasText: /idle/ }).waitFor();
  const project = (await call('kernel.read')).sessions[0];
  assert.equal(project.notebook, undefined);
  assert.equal(project.cells, 0);
  await cell.fill('print(6 * 7)');
  await tab('Sessions').click();
  await button('Start Python').click();
  await shown('Analysis');
  await pyPrompt.waitFor();
  await picker.filter({ hasText: /idle/ }).waitFor();
  assert.equal(await pyPrompt.textContent(), '');
  await button('Python. Switch to R').click();
  assert.match(await rPrompt.textContent(), /保留/);
  await picker.click();
  await menu.getByRole('button', { name: /Python.*Project notebook/ }).click();
  await shown('Project notebook');
  assert.match(await cell.textContent(), /6 \* 7/);
  assert.equal((await call('kernel.read')).cells.length, 0);
  await page.locator('.nb-composer:visible').getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByText('42', { exact: true }).waitFor();
  await picker.click();
  await menu.getByRole('button', { name: /Python.*Analysis/ }).click();
  await shown('Analysis');
  await pyPrompt.waitFor();
  await tab('Sessions').click();
  await projectPython.getByRole('button', { name: 'Open notebook' }).click();
  await shown('Project notebook');
  await cell.waitFor();
  const read = await call('kernel.read');
  assert.equal(read.sessions.length, 2);
  assert.equal(read.cells.length, 1);
  assert.equal(read.cells[0].sessionId, project.sessionId);
  assert.equal(read.sessions.find(s => s.notebook === notebook).cells, 0);
  assert.equal((await call('composition.read', { compositionId: 'workspace' })).views.filter(v => v.component === 'rho.notebook').length, 2);
});

test('Sessions opens the original notebook even when another view owns the suggested ID', async t => {
  const { launchCaptureBrowser } = await import('../dist/capture/browser.js');
  let browser;
  try { ({ browser } = await launchCaptureBrowser()); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  t.after(() => browser.close());
  for (const [label, book, local] of [
    ['existing tab', 'study:a', true],
    ['other workspace', 'study:a', false],
    ['project notebook', null, false],
    ['occupied group', 'group', false],
    ['long name', 'n'.repeat(64), false],
  ]) await t.test(label, async t => {
    const { service, admin, p, call } = await setup(t);
    const first = book ? 'study.a' : 'project', firstId = 'notebook-' + first;
    const title = book ? 'Batch B' : 'Project notebook';
    const view = (id, notebook, name) => ({ id, kind: 'view', component: 'rho.notebook', version: '1',
      props: { title: name, ...(notebook ? { notebook } : {}), form: 'notebook' }, bindings: {} });
    const sessions = { id: 'sessions', kind: 'view', component: 'rho.sessions', version: '1', props: { title: 'Sessions' }, bindings: {} };
    const rootId = book === 'group' ? 'notebook-group' : 'group';
    const add = (compositionId, views) => admin.call('composition.apply', { projectId: p.id, compositionId, expectedVersion: 0,
      changeId: 'seed-' + compositionId, operations: [{ op: 'replace', rootId,
        nodes: [{ id: rootId, kind: 'group', children: views.map(v => v.id) }, ...views] }] });
    const second = view('second', book, title);
    await add('workspace', [view(firstId, first, 'Batch A'), ...(local ? [second] : []), sessions]);
    if (!local && book) await add('elsewhere', [second]);
    const start = (notebook, label) => call('kernel.run', { ...(notebook ? { notebook } : {}), language: 'python',
      code: 'session_label = "Batch ' + label + '"', changeId: 'start-' + label, waitMs: 15000 });
    const a = await start(first, 'A'), b = await start(book, 'B');
    assert.notEqual(a.session.sessionId, b.session.sessionId);
    const page = await browser.newPage({ viewport: { width: 1120, height: 760 }, reducedMotion: 'reduce' });
    t.after(() => page.close());
    page.setDefaultTimeout(9000);
    const tab = name => page.getByRole('tab', { name, exact: true });
    const input = page.getByRole('textbox', { name: /New Python cell/ });
    const choose = async name => {
      await tab('Sessions').click();
      await page.getByRole('region', { name: 'Python session of ' + name, exact: true })
        .getByRole('button', { name: 'Open notebook', exact: true }).click();
      await page.getByRole('tab', { name, exact: true, selected: true }).waitFor();
      await input.waitFor();
    };
    await page.goto(service.url + '/#project=' + p.id + '&page=studio&workspace=workspace&panel=none');
    await tab('Batch A').click();
    await input.fill('# 留给 A');
    await choose(title);
    await input.fill('print(session_label)');
    await choose('Batch A');
    assert.match(await input.textContent(), /留给 A/);
    await choose(title);
    assert.equal((await input.textContent()).trim(), 'print(session_label)');
    assert.equal((await call('kernel.read')).cells.length, 2, 'choosing a session runs no code');
    await page.locator('.nb-composer:visible').getByRole('button', { name: 'Run', exact: true }).click();
    await page.locator('.nb-out.stdout:visible').filter({ hasText: 'Batch B' }).waitFor();
    const { cells } = await call('kernel.read');
    assert.equal(cells.length, 3);
    const last = cells.at(-1);
    assert.equal(last.notebook ?? null, book);
    assert.equal(last.sessionId, b.session.sessionId);
    assert.equal(last.outputs[0].text.trim(), 'Batch B');
    const { views } = await call('composition.read', { compositionId: 'workspace' });
    const books = views.filter(v => v.component === 'rho.notebook');
    assert.equal(books.length, 2);
    assert.equal(books.find(v => v.id === firstId).props.notebook, first);
    const target = books.find(v => v.id !== firstId);
    assert.equal(target.props.notebook ?? null, book);
    if (local) assert.equal(target.id, second.id);
  });
});
