import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { RhoService } from '../dist/server.js';
import { BrowserClient } from '../dist/browser.js';
import { CheckedClient } from './checked-client.mjs';
import { observeDshSession } from '@rho-workspace/plugin-agent/dsh-session';

test('WorkBuddy previews the input, script, observed table and original cell in Studio', async t => {
  const python = process.env.RHO_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  if (spawnSync(python, ['--version']).status !== 0) return t.skip('Needs Python');
  const { launchCaptureBrowser } = await import('../dist/capture/browser.js');
  const launched = await launchCaptureBrowser().catch(() => null);
  if (!launched) return t.skip('No local Chromium/Chrome binary available');
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-buddy-files-')));
  const previous = process.env.WORKBUDDY_HOME;
  process.env.WORKBUDDY_HOME = path.join(dir, 'buddy');
  let service;
  try {
    const root = path.join(dir, 'projects');
    await fs.mkdir(path.join(root, 'one'), { recursive: true });
    service = await new RhoService({ root, stateDir: path.join(dir, 'state'), python, coreBinary: '/missing', rscript: '/missing' }).start();
    const admin = new CheckedClient({ url: service.url, token: service.adminToken }), person = new BrowserClient({ url: service.url });
    const project = await admin.call('project.open', { path: 'one' }), projectId = project.id;
    await fs.writeFile(path.join(project.root, 'clinical.csv'), 'id,age\nA,51\nB,72\n');
    await fs.writeFile(path.join(project.root, 'analysis.py'), '# Group ages\nprint(42)\n');
    const grant = path.join(dir, 'agent.json');
    await service.agentConnection(projectId, 'workbuddy', grant, undefined, undefined, 'layered-business');
    const agent = new CheckedClient(JSON.parse(await fs.readFile(grant, 'utf8')));
    const sessionId = '10111213-abcd-4567-abcd-000000000003';
    const rows = [], add = row => rows.push(JSON.stringify({ cwd: project.root, sessionId, timestamp: Date.now(), ...row }));
    const call = (name, callId, args, output) => {
      add({ type: 'function_call', name, callId, arguments: args });
      add({ type: 'function_call_result', callId, status: 'completed', output });
    };
    add({ type: 'message', id: 'u', role: 'user', timestamp: Date.now() - 5000, content: [{ type: 'input_text', text: '<user_query>分组</user_query>' }] });
    call('Read', 'r', { file_path: path.join(project.root, 'clinical.csv') }, 'private');
    call('Write', 'w', { file_path: 'analysis.py', content: 'private' });
    call('Edit', 'e', { file_path: 'analysis.py', new_string: 'private' });
    const run = (changeId, code, extra) => agent.call('kernel.run', { projectId, changeId, language: 'python', waitMs: 15000, code, ...extra });
    const { cell } = await run('count', 'with open("clinical.csv") as f: n = len(f.readlines()) - 1\nwith open("counts.csv", "w") as f: f.write("band,total\\nall,%d\\n" % n)\nprint("Rows", n)');
    assert.equal(cell.state, 'done');
    call('Bash', 'rho', { command: 'rho tool kernel_run - --as workbuddy' },
      { type: 'text', text: 'Stdout: ' + JSON.stringify({ apiVersion: '2.0', ok: true, value: { cellId: cell.cellId, language: cell.language } }) });
    add({ type: 'acp-terminal-state', stopReason: 'end_turn' });
    const bucket = path.join(process.env.WORKBUDDY_HOME, 'projects', project.root.replace(/^[/\\]+/, '').replace(/[^\p{L}\p{N}_-]/gu, '-'));
    await fs.mkdir(bucket, { recursive: true });
    await fs.writeFile(path.join(bucket, sessionId + '.jsonl'), rows.join('\n') + '\n');
    const replacement = await run('other', 'with open("unrelated.csv", "w") as f: f.write("id\\n1\\n")', { replaces: cell.cellId });
    assert.equal(replacement.cell.state, 'done');
    const s = (await person.call('agent.sessions.list', { projectId })).sessions.find(item => item.sessionId === sessionId);
    assert.ok(s);
    const page = await launched.browser.newPage({ viewport: { width: 697, height: 820 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    await page.goto(service.url + '/#project=' + projectId + '&page=studio&panel=none&conversation=' + s.id);
    const flow = page.locator('.studio-flow'), preview = path => flow.locator('[data-row="' + path + '"] .flow-material button');
    await preview('clinical.csv').getByText('2 rows · 2 cols').waitFor();
    await preview('clinical.csv').click();
    await page.locator('.ag-row').filter({ hasText: '72' }).first().waitFor();
    const back = async () => {
      await page.getByRole('button', { name: 'Studio layout', exact: true }).click();
      await page.getByRole('menuitemradio', { name: /^Timeline/ }).click();
    };
    await back();
    await preview('analysis.py').scrollIntoViewIfNeeded();
    await preview('analysis.py').getByText('# Group ages').waitFor();
    await preview('analysis.py').press('Enter');
    await page.getByRole('tab', { name: /analysis.py/, selected: true }).waitFor();
    await back();
    await preview('counts.csv').scrollIntoViewIfNeeded();
    await preview('counts.csv').getByText('all', { exact: true }).waitFor();
    assert.equal(await preview('counts.csv').locator('.flow-table-preview').count(), 1);
    assert.equal(await flow.locator('.flow-material').count(), 4);
    assert.doesNotMatch(await flow.innerText(), /private|unrelated/);
    await preview('counts.csv').click();
    await page.locator('.ag-row').filter({ hasText: 'all' }).first().waitFor();
    await back();
    await page.getByRole('button', { name: 'Oldest first' }).click();
    const code = flow.getByRole('button', { name: /^Open cell in Studio/ });
    await code.getByText('Rows 2').waitFor();
    await code.click();
    await page.locator('.nb-cell#cell-' + cell.cellId).filter({ hasText: 'Rows 2' }).waitFor();
    assert.deepEqual((await person.call('kernel.read', { projectId })).cells.map(c => c.cellId), [cell.cellId, replacement.cell.cellId]);
  } finally {
    if (previous === undefined) delete process.env.WORKBUDDY_HOME;
    else process.env.WORKBUDDY_HOME = previous;
    await launched.browser.close();
    await service?.close({ stopSessions: true });
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('By time opens the exact WorkBuddy plot even after newer plots in the shared Notebook', async t => {
  const python = process.env.RHO_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  if (spawnSync(python, ['-c', 'import matplotlib']).status !== 0) return t.skip('Needs matplotlib');
  const { launchCaptureBrowser } = await import('../dist/capture/browser.js');
  const launched = await launchCaptureBrowser().catch(() => null);
  if (!launched) return t.skip('No local Chromium/Chrome binary available');
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-buddy-plot-')));
  const previous = process.env.WORKBUDDY_HOME;
  process.env.WORKBUDDY_HOME = path.join(dir, 'buddy');
  let service;
  try {
    const root = path.join(dir, 'projects');
    await fs.mkdir(path.join(root, 'one'), { recursive: true });
    service = await new RhoService({ root, stateDir: path.join(dir, 'state'), python, coreBinary: '/missing', rscript: '/missing' }).start();
    const admin = new CheckedClient({ url: service.url, token: service.adminToken }), reader = new BrowserClient({ url: service.url });
    const project = await admin.call('project.open', { path: 'one' }), projectId = project.id;
    const grant = path.join(dir, 'agent.json');
    await service.agentConnection(projectId, 'workbuddy', grant, undefined, undefined, 'layered-business');
    const agent = new CheckedClient(JSON.parse(await fs.readFile(grant, 'utf8')));
    const sessionId = '10111213-abcd-4567-abcd-000000000002';
    const rows = [], add = row => rows.push(JSON.stringify({ cwd: project.root, sessionId, timestamp: Date.now(), ...row }));
    add({ type: 'message', id: 'u', role: 'user', timestamp: Date.now() - 10000, content: [{ type: 'input_text', text: '<user_query>画两张图</user_query>' }] });
    const drawn = [];
    for (const [i, purpose] of ['First curve', 'Second curve', 'Other task'].entries()) {
      const callId = 'plot-' + i;
      if (i < 2) add({ type: 'function_call', name: 'Bash', callId, arguments: { command: 'rho tool kernel_run - --as workbuddy' } });
      const { cell } = await agent.call('kernel.run', { projectId, changeId: callId, language: 'python', purpose, waitMs: 30000,
        code: 'import matplotlib.pyplot as plt\nplt.figure()\nplt.plot([0, ' + (i + 1) + ', 0])\nplt.title("' + purpose + '")\nplt.show()' });
      assert.equal(cell.state, 'done');
      assert.equal(cell.outputs.filter(o => o.kind === 'plot').length, 1);
      drawn.push(cell.cellId);
      if (i < 2) add({ type: 'function_call_result', callId, status: 'completed', output: { type: 'text',
        text: 'Stdout: ' + JSON.stringify({ apiVersion: '2.0', ok: true, value: { cellId: cell.cellId, language: cell.language, state: cell.state } }) } });
    }
    add({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '两张图已画好。' }] });
    add({ type: 'acp-terminal-state', stopReason: 'end_turn' });
    const bucket = path.join(process.env.WORKBUDDY_HOME, 'projects', project.root.replace(/^[/\\]+/, '').replace(/[^\p{L}\p{N}_-]/gu, '-'));
    await fs.mkdir(bucket, { recursive: true });
    await fs.writeFile(path.join(bucket, sessionId + '.jsonl'), rows.join('\n') + '\n');
    const s = (await reader.call('agent.sessions.list', { projectId })).sessions.find(item => item.sessionId === sessionId);
    assert.ok(s);
    const page = await launched.browser.newPage({ viewport: { width: 697, height: 820 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    const timeline = service.url + '/#project=' + projectId + '&page=studio&panel=none&conversation=' + s.id;
    await page.goto(timeline);
    const plots = page.getByRole('button', { name: /^Open plot in Studio/ });
    await plots.first().scrollIntoViewIfNeeded();
    const preview = plots.first().getByRole('img', { name: 'First curve' });
    await preview.waitFor();
    assert.equal(await plots.count(), 2);
    const data = (await reader.call('kernel.plot', { projectId, cellId: drawn[0], plot: 1 })).data;
    assert.ok((await preview.getAttribute('src')).endsWith(',' + data));
    await page.getByRole('slider', { name: 'Range end' }).press('Home');
    assert.equal(await plots.count(), 0);
    await page.getByRole('button', { name: 'Reset time range' }).click();
    await page.getByRole('button', { name: 'Oldest first' }).click();
    await plots.first().getByRole('img', { name: 'Second curve' }).waitFor();
    await plots.last().scrollIntoViewIfNeeded();
    await plots.last().getByRole('img', { name: 'First curve' }).click();
    await page.getByRole('tab', { name: /^Plots/, selected: true }).waitFor();
    await page.locator('.nb-plots-from').filter({ hasText: 'First curve' }).waitFor();
    const notebook = await reader.call('kernel.read', { projectId });
    assert.deepEqual(notebook.cells.map(c => c.cellId), drawn);
    // Stop only this disposable interpreter. Its older plot remains selectable.
    await reader.call('kernel.stop', { projectId, sessionId: notebook.cells[0].sessionId });
    await page.goto(timeline);
    await page.reload();
    await plots.first().scrollIntoViewIfNeeded();
    await preview.click();
    const retained = page.getByRole('img', { name: 'Saved plot' });
    await retained.waitFor();
    assert.ok((await retained.getAttribute('src')).endsWith(',' + data));
    assert.ok((await reader.call('kernel.read', { projectId })).sessions.every(s => s.state === 'ended'));
  } finally {
    if (previous === undefined) delete process.env.WORKBUDDY_HOME;
    else process.env.WORKBUDDY_HOME = previous;
    await launched.browser.close();
    await service?.close({ stopSessions: true });
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('project conversation read links native calls and exact results without starting execution or granting Agent history access', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-outside-')));
  await fs.mkdir(path.join(root, 'project'));
  const service = await new RhoService({ root, stateDir: path.join(root, '.service'), coreBinary: '/missing', rscript: '/missing' }).start();
  try {
    const admin = new CheckedClient({ url: service.url, token: service.adminToken }), person = new BrowserClient({ url: service.url });
    const project = await admin.call('project.open', { path: 'project' });
    const call = (method, args = {}) => person.call(method, { projectId: project.id, ...args });
    assert.deepEqual(await call('agent.sessions.list'), { sessions: [], omitted: 0 });
    await fs.writeFile(path.join(project.root, 'plot.txt'), 'new colors');
    const captured = await admin.call('resource.register', { projectId: project.id, expectedDigest: createHash('sha256').update('new colors').digest('hex'), declaration: { kind: 'file', path: 'plot.txt', format: { mimeType: 'text/plain' } } });
    const events = [
      ['turn/start', { turn: 1 }], ['user/message', { source: { kind: 'user' }, content: 'Change colors' }],
      ['tool/call', { turn: 1, callId: 'native-call', name: 'mcp__rho__rho_call', arguments: JSON.stringify({ operation: 'resource.register', input: { path: 'plot.txt' } }) }],
      ['tool/result', { message: { toolCallId: 'native-call', content: JSON.stringify({ ok: true, value: captured }) } }],
      ['turn/end', { turn: 1, reason: { kind: 'completed' } }]
    ].map(([type, data], seq) => ({ seq, type, data, time: 1000 + seq }));
    const summary = observeDshSession(project.root, { version: 4, id: 'native-conversation', cwd: project.root, createdAt: 1000 }, events);
    assert.equal((await call('agent.sessions.list')).sessions[0].sessionId, 'native-conversation');
    const read = await call('agent.sessions.read', { session: summary.id });
    assert.equal(read.turns[0].results[0].version, captured.version);
    const work = await call('project.work.read');
    assert.equal(work.sessions[0].source, 'external-session'); assert.deepEqual(work.sessions[0].resourceRefs, [{ id: captured.id, version: captured.version }]);
    assert.equal(work.files[0].references[0].tool, 'native-call');
    assert.equal((await call('conversation.list')).conversations.length, 0);
    const connection = await service.agentConnection(project.id, 'outside', path.join(root, 'connection.json'));
    assert.ok(connection.methods.every(m => !m.startsWith('agent.sessions.')));
    const agent = new CheckedClient(JSON.parse(await fs.readFile(path.join(root, 'connection.json'), 'utf8')));
    await assert.rejects(agent.call('agent.sessions.list', { projectId: project.id }));
    await assert.rejects(fs.stat(path.join(project.root, '.rho/host.sock')), { code: 'ENOENT' });
    await assert.rejects(call('agent.sessions.read', { session: '../outside' }));
  } finally { await service.close(); await fs.rm(root, { recursive: true, force: true }); }
});

test('Conversations discovers a WorkBuddy prompt, follows the answer and reopens the same thread', async t => {
  const { launchCaptureBrowser } = await import('../dist/capture/browser.js');
  const launched = await launchCaptureBrowser().catch(() => null);
  if (!launched) return t.skip('No local Chromium/Chrome binary available');
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-buddy-ui-')));
  const previous = process.env.WORKBUDDY_HOME;
  process.env.WORKBUDDY_HOME = path.join(dir, 'buddy');
  let service;
  try {
    const root = path.join(dir, 'projects');
    for (const folder of ['one', 'two']) await fs.mkdir(path.join(root, folder), { recursive: true });
    service = await new RhoService({ root, stateDir: path.join(dir, 'service'), coreBinary: '/missing', rscript: '/missing' }).start();
    const admin = new CheckedClient({ url: service.url, token: service.adminToken }), person = new BrowserClient({ url: service.url });
    const project = await admin.call('project.open', { path: 'one' }), other = await admin.call('project.open', { path: 'two' });
    const projectId = project.id, sessionId = '10111213-abcd-4567-abcd-000000000001';
    await admin.call('composition.apply', { projectId, compositionId: 'workspace', expectedVersion: 0, changeId: 'initial-plots',
      operations: [{ op: 'replace', rootId: 'group', nodes: [{ kind: 'group', id: 'group', children: ['files', 'plots'] },
        { kind: 'view', id: 'files', component: 'rho.files', version: '1', props: { title: 'Files' }, bindings: {} },
        { kind: 'view', id: 'plots', component: 'rho.plots', version: '1', props: { title: 'Plots', notebook: null }, bindings: {} }] }] });
    const slug = project.root.replace(/^[/\\]+/, '').replace(/[^\p{L}\p{N}_-]/gu, '-');
    const bucket = path.join(process.env.WORKBUDDY_HOME, 'projects', slug);
    await fs.mkdir(bucket, { recursive: true });
    let eventAt = Date.now() - 60000;
    const append = (...rows) => fs.appendFile(path.join(bucket, sessionId + '.jsonl'), rows.map(row =>
      JSON.stringify({ cwd: project.root, sessionId, timestamp: eventAt += 2000, ...row }) + '\n').join(''));
    const page = await launched.browser.newPage({ viewport: { width: 1320, height: 860 }, reducedMotion: 'reduce' });
    await page.goto(service.url + '/#project=' + projectId + '&page=studio&workspace=workspace&panel=none');
    const sidebar = page.getByRole('region', { name: 'Workspaces', exact: true });
    await sidebar.getByRole('button', { name: 'Untitled workspace', exact: true }).waitFor({ timeout: 15000 });
    assert.equal(await sidebar.locator('.nav-session').count(), 0);
    const prompt = '画张分布图。', answer = '直方图已生成。';
    await append({ type: 'message', id: 'u1', role: 'user', content: [
      { type: 'input_text', text: '<system-reminder>private injection</system-reminder>' },
      { type: 'input_text', text: '<user_query>' + prompt + '</user_query>' }] });
    const link = sidebar.locator('.nav-row.nav-session', { hasText: prompt });
    const s = (await person.call('agent.sessions.list', { projectId })).sessions.find(item => item.sessionId === sessionId);
    assert.ok(s);
    assert.equal(s.producer, 'workbuddy');
    assert.equal(s.inputOwner, 'external');
    assert.equal(s.open?.where, 'WorkBuddy');
    assert.equal(s.continueWith, null);
    await link.click({ timeout: 15000 });
    const messages = page.getByRole('list', { name: 'Messages', exact: true });
    await messages.getByText(prompt, { exact: true }).waitFor({ timeout: 15000 });
    assert.deepEqual((await person.call('agent.sessions.list', { projectId: other.id })).sessions, []);
    await assert.rejects(person.call('agent.sessions.read', { projectId: other.id, session: s.id }));
    await append({ type: 'function_call', name: 'Bash', callId: 'local', arguments: 'private argument' },
      { type: 'function_call_result', callId: 'local', status: 'completed', output: 'private result' },
      { type: 'function_call', name: 'Bash', callId: 'first', arguments: JSON.stringify({ command: 'echo first', description: 'Check first' }) },
      { type: 'function_call_result', callId: 'first', status: 'completed', output: 'private result' },
      { type: 'function_call', name: 'Bash', callId: 'second', arguments: { command: 'echo second', description: 'Check second' } },
      { type: 'function_call_result', callId: 'second', status: 'completed', output: 'private result' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] },
      { type: 'acp-terminal-state', stopReason: 'end_turn' });
    const reply = page.getByRole('region', { name: 'WorkBuddy answer' }).getByText(answer);
    await messages.getByText(answer, { exact: true }).waitFor({ timeout: 15000 });
    await reply.waitFor({ timeout: 15000 });
    const flow = page.locator('.studio-flow'), commands = flow.locator('.console-command');
    await flow.getByText('Check first', { exact: true }).click({ timeout: 5000 });
    assert.equal(await commands.count(), 2);
    assert.equal(await commands.first().locator('.console-ran').innerText(), 'echo first');
    assert.doesNotMatch(await flow.innerText(), /private (argument|result)|No output was reported/);
    await page.getByRole('button', { name: 'Oldest first', exact: true }).click();
    assert.match(await flow.locator('.flow-message').first().innerText(), /直方图已生成/);
    assert.match(await commands.first().innerText(), /echo second/);
    const reset = page.getByRole('button', { name: 'Reset time range' });
    const draft = flow.locator('.console-prompt textarea');
    await draft.fill('keep this unsent draft');
    await page.getByRole('slider', { name: 'Range start' }).press('End');
    assert.equal(await flow.locator('.flow-window').count(), 0);
    assert.equal(await flow.locator('.flow-message').count(), 1);
    await reply.waitFor({ timeout: 5000 });
    await reset.click();
    assert.equal(await draft.inputValue({ timeout: 5000 }), 'keep this unsent draft');
    await draft.fill('');
    await page.getByRole('slider', { name: 'Range start' }).press('ArrowRight');
    await page.getByRole('slider', { name: 'Range start' }).press('ArrowRight');
    assert.equal(await commands.count(), 1);
    assert.match(await commands.first().innerText(), /echo second/);
    await reset.click();
    await page.getByRole('slider', { name: 'Range end' }).press('Home');
    assert.equal(await flow.locator('.flow-window').count(), 0);
    assert.equal(await flow.locator('.flow-message').count(), 1);
    await flow.getByText(prompt, { exact: true }).waitFor({ timeout: 5000 });
    await reset.click();
    await page.getByRole('button', { name: 'Open Commands in Studio' }).click({ timeout: 5000 });
    await page.getByRole('tab', { name: 'Commands', exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await flow.count(), 0);
    await page.getByRole('button', { name: 'Studio layout', exact: true }).click();
    await page.getByRole('menuitemradio', { name: /^Timeline/ }).click();
    await reply.waitFor({ timeout: 5000 });
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('conversation'), s.id);
    await page.reload();
    await reply.waitFor({ timeout: 15000 });
    assert.equal(await link.count(), 1);
    await page.getByRole('button', { name: 'Find window', exact: true }).click({ timeout: 5000 });
    await page.getByRole('option', { name: 'Plots', exact: true }).click({ timeout: 5000 });
    const address = new URLSearchParams(new URL(page.url()).hash.slice(1));
    assert.equal(address.get('workspace'), 'workspace');
    assert.equal(address.get('view'), 'plots');
    assert.equal(address.get('conversation'), s.id);
    assert.equal(address.get('panel'), 'agent');
    await page.reload();
    await messages.getByText(answer, { exact: true }).waitFor({ timeout: 15000 });
    await page.getByRole('tab', { name: 'Plots', exact: true, selected: true }).waitFor({ timeout: 5000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('dialog', { name: 'Agent panel' }).waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Studio layout', exact: true }).click({ timeout: 5000 });
    await page.getByRole('menuitemradio', { name: /^Timeline/ }).click({ timeout: 5000 });
    await page.getByRole('button', { name: 'Oldest first', exact: true }).click({ timeout: 5000 });
    assert.match(await flow.locator('.flow-title').first().innerText(), /Plots/);
    await page.getByRole('button', { name: 'Open Files in Studio' }).click({ timeout: 5000 });
    await page.getByRole('tab', { name: 'Files', exact: true, selected: true }).waitFor({ timeout: 5000 });
    await page.setViewportSize({ width: 1320, height: 860 });
    const read = await person.call('agent.sessions.read', { projectId, session: s.id });
    assert.equal(read.turns[0].prompt, prompt);
    assert.equal(read.turns[0].reply, answer);
    assert.equal(read.turns[0].state, 'completed');
    assert.doesNotMatch(JSON.stringify(read), /private (argument|result|injection)/);
    // A long session initially shows its last eight turns. The first question and commands
    // can still be read, even if the file version stays unchanged during the paged read.
    await append(...Array.from({ length: 9 }, (_, i) => [
      { type: 'message', role: 'user', id: 'later' + i, content: [{ type: 'input_text', text: '<user_query>后续 ' + i + '</user_query>' }] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '完成 ' + i }] },
      { type: 'acp-terminal-state', stopReason: 'end_turn' },
    ]).flat());
    await link.click({ timeout: 5000 });
    await flow.getByText('完成 8', { exact: true }).waitFor({ timeout: 15000 });
    assert.equal(await flow.getByText(prompt, { exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Load earlier' }).click({ timeout: 5000 });
    await flow.getByText(prompt, { exact: true }).waitFor({ timeout: 5000 });
    await flow.getByText('Check first', { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await flow.locator('.flow-message').count(), 20);
    assert.equal((await person.call('conversation.list', { projectId })).conversations.length, 0);
    await assert.rejects(fs.stat(path.join(project.root, '.rho/host.sock')), { code: 'ENOENT' });
  } finally {
    if (previous === undefined) delete process.env.WORKBUDDY_HOME;
    else process.env.WORKBUDDY_HOME = previous;
    await launched.browser.close();
    await service?.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
