import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { plan, evidence } from '../adapters/workbuddy-rho/connector/skills/rho/scripts/studio.mjs';

// The WorkBuddy connector (adapters/workbuddy-rho): its build passes its own checks, it carries the
// Skill with every reference of skills/rho, and the commands cli.json gives WorkBuddy work on this
// build of `rho` the way WorkBuddy reads them.
const root = fileURLToPath(new URL('..', import.meta.url));
const run = promisify(execFile);
const rho = (...args) => run(process.execPath, [path.join(root, 'dist/cli.js'), ...args], { cwd: os.tmpdir(), timeout: 60000 });

test('the WorkBuddy connector builds, with the Skill and its references', async () => {
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wb-'));
  try {
    const { stdout } = await run(process.execPath, [path.join(root, 'adapters/workbuddy-rho/build.mjs'), out], { timeout: 60000 });
    const built = JSON.parse(stdout);
    assert.equal(built.connector.source, 'rho-workspace');
    const references = (await fs.readdir(path.join(root, 'skills/rho/references'))).filter(f => f.endsWith('.md')).sort();
    assert.deepEqual(built.files.filter(f => f.startsWith('skills/rho/references/')).map(f => path.basename(f)).sort(), references);
    const opDirs = (await fs.readdir(path.join(root, 'skills/rho/operations'), { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort();
    assert.deepEqual(
      built.files.filter(f => /^skills\/rho\/operations\/[^/]+\/SKILL\.md$/.test(f)).map(f => f.split('/')[3]).sort(),
      opDirs,
    );
    for (const f of ['connector-meta.json', 'cli.json', 'icon.svg', 'skills/rho/SKILL.md', 'skills/rho/scripts/studio.mjs']) assert.ok(built.files.includes(f), f);
    const skill = await fs.readFile(path.join(built.local, 'SKILL.md'), 'utf8');
    assert.match(skill, /^name: rho-studio-local$/m);
    assert.match(skill, /If disabled, skip this Skill/);
    assert.match(skill, /present_files/);
    assert.deepEqual(await fs.readFile(path.join(built.local, 'scripts/studio.mjs')),
      await fs.readFile(path.join(built.folder, 'skills/rho/scripts/studio.mjs')));
  } finally { await fs.rm(out, { recursive: true, force: true }); }
});

test('cli.json commands answer as WorkBuddy expects on this build', async () => {
  const cli = JSON.parse(await fs.readFile(path.join(root, 'adapters/workbuddy-rho/connector/cli.json'), 'utf8'));
  const platform = process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';
  // WorkBuddy runs each command in a shell; here `rho` (or rho.cmd) is this checkout's dist/cli.js.
  for (const command of [cli.status[platform], cli.versionCheck.command[platform], cli.unAuth[platform]]) {
    assert.match(command, /^rho(\.cmd)? --version$/);
    const { stdout } = await rho('--version');
    assert.match(stdout, new RegExp(cli.statusMatch), 'statusMatch matches what the command prints');
    const [a, b] = [stdout.trim(), cli.versionCheck.minVersion].map(v => v.split('.').map(Number));
    assert.ok(a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] >= b[2]))), `${stdout.trim()} is at least minVersion ${cli.versionCheck.minVersion}`);
  }
  // The Skill's core commands exist in this build, including anti-drift `rho skills`.
  const skill = await fs.readFile(path.join(root, 'adapters/workbuddy-rho/connector/skills/rho/SKILL.md'), 'utf8');
  for (const sub of ['open', 'tool', 'skills', 'graph', 'visual']) {
    assert.ok(skill.includes(`rho ${sub} `), `the Skill uses rho ${sub}`);
    assert.equal((await rho(sub, '--help')).stdout.length > 0, true);
  }
});

test('Studio keeps the old tree, reuses the project plot and respects protected or named views', () => {
  const plot = { kind: 'view', id: 'result', component: 'rho.plots', version: '1', props: { notebook: null }, bindings: {} };
  const empty = plan(null, plot, 940).operation;
  assert.deepEqual(empty.nodes.slice(1).map(n => n.component), ['rho.notebook', 'rho.plots']);
  assert.equal(empty.nodes[0].presentation.axis, 'vertical');
  const named = { ...plot, id: 'named', props: { notebook: 'another' } };
  const original = { format: 'rho.composition/1', rootId: 'existing', nodes: [
    { kind: 'group', id: 'existing', children: ['named'] }, named,
  ] };
  const saved = structuredClone(original);
  const split = plan(original, plot, 1360).operation;
  assert.deepEqual(original, saved);
  assert.deepEqual(split.nodes.slice(1, -1), saved.nodes);
  assert.deepEqual(split.nodes[0].children, ['existing', 'result']);
  assert.equal(split.nodes[0].presentation.axis, 'horizontal');
  const next = { ...original, ...split };
  assert.deepEqual(plan(next, { ...plot, id: 'again' }, 1360), { viewId: 'result' });
  assert.equal(plan(next, { ...plot, id: 'vars', component: 'rho.variables' }, 1360).operation.nodes[0].presentation.axis, 'vertical');
  named.protected = true;
  assert.throws(() => plan(original, plot, 1360), /protected/);
  assert.throws(() => plan({ ...original, deleted: true }, plot, 1360), /deleted/);
});

test('a saved or stale layout is never proof that a chart is visible in the live tab', () => {
  const layout = { compositionId: 'workspace', version: 2 };
  const pane = { id: 'result', state: 'ready', rect: [100, 40, 420, 550], summary: { kind: 'figure-or-media', counts: { img: 1 } } };
  const liveSession = { connected: true, visible: true, stale: false };
  const tree = { page: 'studio', compositionId: 'workspace', compositionVersion: 2, panes: [pane] };
  const check = (extra = {}) => evidence({ tree, liveSession, source: 'live-session', ...extra }, layout, 'result');
  assert.equal(check().source, 'live');
  assert.equal(check().figure, true);
  assert.equal(check({ source: 'headless-render' }).source, 'headless');
  assert.equal(check({ liveSession: { ...liveSession, stale: true } }).source, 'unconfirmed');
  for (const patch of [{ panes: [] }, { compositionVersion: 1 }, { replayAt: 9 }, { compositionId: 'other' },
    { panes: [{ ...pane, state: 'loading' }] }, { panes: [{ ...pane, rect: [1, 1, 0, 0] }] },
    { panes: [{ ...pane, summary: { kind: 'figure-or-media', counts: { img: 0 } } }] },
  ]) assert.equal(check({ tree: { ...tree, ...patch } }).figure, false);
});

test('the development connector speaks stdio and accepts only the Studio tool and scoped arguments', () => {
  const requests = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'anything' } },
    { id: 4, method: 'tools/call', params: { name: 'rho_studio', arguments: { project: root, code: 'print(42)' } } },
    { id: 5, method: 'tools/call', params: { name: 'rho_studio', arguments: { project: '.', kind: 'plots' } } },
    { id: 6, method: 'ping' },
  ];
  const replies = execFileSync(process.execPath, [path.join(root, 'adapters/workbuddy-rho/dev.mjs')], {
    input: requests.map(req => JSON.stringify({ jsonrpc: '2.0', ...req })).join('\n') + '\n', encoding: 'utf8', timeout: 10000,
  }).trim().split('\n').map(s => JSON.parse(s));
  assert.deepEqual(replies.map(r => r.id), [1, 2, 3, 4, 5, 6]);
  assert.equal(replies[0].result.protocolVersion, '2025-06-18');
  assert.deepEqual(replies[1].result.tools.map(t => t.name), ['rho_studio']);
  assert.equal(replies[2].error.code, -32602);
  assert.equal(replies[3].result.isError, true);
  assert.equal(replies[4].result.isError, true);
  assert.deepEqual(replies[5].result, {});
});
