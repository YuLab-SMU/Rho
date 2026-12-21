import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';
import { BrowserClient } from '../dist/browser.js';

test('two real PTYs finish in reverse order across hot, rebuilt, cold CLI and restarted Graph', {
  skip: process.platform === 'win32' && 'Uses POSIX /bin/bash',
}, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-graph-pty-')));
  const home = path.join(root, 'home'), stateDir = path.join(root, '.service');
  await fs.mkdir(path.join(root, 'project'));
  await fs.mkdir(home);
  const saved = { HOME: process.env.HOME, SHELL: process.env.SHELL, HISTFILE: process.env.HISTFILE };
  Object.assign(process.env, { HOME: home, SHELL: '/bin/bash', HISTFILE: path.join(home, 'history') });
  const start = () => new RhoService({ root, stateDir, example: false, terminalShell: '/bin/bash' }).start();
  let service = await start();
  t.after(async () => {
    await service.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  const project = await new RhoClient({ url: service.url, token: service.adminToken }).call('project.open', { path: 'project' });
  let browser = new BrowserClient({ url: service.url });
  const call = (method, args = {}) => browser.call(method, { projectId: project.id, ...args });
  const launch = async command => {
    const { terminal: { terminalId } } = await call('console.terminal.open', { cols: 120, rows: 20 });
    await call('console.terminal.screen', { terminalId, after: 0, waitMs: 8000 });
    await call('console.terminal.write', { terminalId, data: command + '\r' });
    return terminalId;
  };
  const wait = async (terminalId, state) => {
    for (const end = Date.now() + 15000; Date.now() < end;) {
      const { commands } = await call('console.terminal.commands');
      const found = commands.find(c => c.terminalId === terminalId && c.state === state);
      if (found) return found;
      await pause(40);
    }
    assert.fail('No terminal record in ' + state);
  };
  const slow = await launch('while [ ! -e ../go ]; do sleep 0.05; done; (exit 7)');
  await wait(slow, 'running');
  const fast = await wait(await launch('echo ready'), 'exited');
  const graph = () => call('project.graph.read');
  const steps = g => g.turns.flatMap(t => t.turn.steps).filter(s => s.terminal)
    .map(s => [s.terminal.commandId, s.outcome, s.exitCode, !!s.failed]);
  assert.equal(steps(await graph())[0][1], 'requested');
  await graph();
  // A cold CLI can only see persisted terminal commands. Force a slow
  // final replace so the hot read cannot win the race by scheduler luck.
  const rename = fs.rename;
  let delayed = false;
  fs.rename = async (from, to) => {
    if (!delayed && to === path.join(project.root, '.rho/plugins/console/terminal-commands.json') &&
        JSON.parse(await fs.readFile(from, 'utf8')).some(c => c.exit === 7)) {
      delayed = true;
      await pause(450);
    }
    return rename(from, to);
  };
  syncBuiltinESMExports();
  t.after(() => { fs.rename = rename; syncBuiltinESMExports(); });
  await fs.writeFile(path.join(root, 'go'), '');
  const final = await wait(slow, 'exited');
  assert.equal(final.exit, 7);
  const hot = await graph();
  assert.deepEqual(steps(hot), [[final.commandId, 'returned', 7, true], [fast.commandId, 'returned', 0, false]]);
  service.workGraph.invalidate(project.id);
  assert.deepEqual(steps(await graph()), steps(hot));
  const cold = JSON.parse(execFileSync(process.execPath, [path.resolve(import.meta.dirname, '../dist/cli.js'),
    'graph', 'read', project.root, '--state-dir', stateDir, '--json'], { encoding: 'utf8' }));
  assert.ok(delayed);
  assert.equal(cold.counts.steps, 2);
  assert.equal(cold.revision, hot.revision, JSON.stringify({ cold: cold.observationIssues, hot: hot.observationIssues }));
  assert.equal(hot.turns.find(t => t.turn.steps.some(s => s.exitCode === 7)).turn.state, 'completed');
  await service.close();
  service = await start();
  browser = new BrowserClient({ url: service.url });
  assert.deepEqual(steps(await graph()), steps(hot));
  const unseen = await launch('sleep 5');
  const started = await wait(unseen, 'running');
  await call('console.terminal.close', { terminalId: unseen });
  await wait(unseen, 'unknown');
  const group = (await graph()).turns.find(t => t.turn.steps.some(s => s.terminal?.commandId === started.commandId));
  assert.equal(group.turn.state, 'unknown');
  assert.equal(group.turn.endedAt, null);
  assert.equal(group.turn.steps.find(s => s.terminal?.commandId === started.commandId).outcome, 'unknown');
});
