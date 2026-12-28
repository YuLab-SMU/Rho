import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RhoService } from '../dist/server.js';
import { foundationPaths } from '../dist/foundation.js';
import { layoutCli } from '../dist/layout-cli.js';
import { pluginCli } from '../dist/plugin-cli.js';

async function isolatedHome(t) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-plugin-conn-'));
  const keys = ['RHO_HOME', 'RHO_STATE_DIR', 'LOCALAPPDATA', 'XDG_STATE_HOME'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.RHO_HOME = root;
  process.env.LOCALAPPDATA = path.join(root, 'local');
  process.env.XDG_STATE_HOME = path.join(root, 'xdg');
  delete process.env.RHO_STATE_DIR;
  const services = [];
  const start = async stateDir => {
    const service = new RhoService({ root, stateDir, example: false, coreBinary: '/missing', rscript: '/missing' });
    await service.start();
    services.push(service);
    return service;
  };
  t.after(async () => {
    for (const service of services) await service.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  return { root, start, platform: foundationPaths().state, legacy: path.join(root, 'Rho', 'state') };
}

test('plugin commands prefer the platform connection and respect explicit targets', async t => {
  const { root, start, platform, legacy } = await isolatedHome(t);
  const current = await start(platform), old = await start(legacy);
  const source = path.join(root, 'test-plugin');
  await pluginCli(['create', source, '--id', 'test-plugin']);
  await current.extensions.install(source);
  await old.extensions.install(source);
  const enabled = () => [current, old].map(service => service.extensions.list().plugins[0].enabled);
  const disable = ['disable', 'test-plugin'];
  await assert.rejects(layoutCli(['list', '--connection', '']), /--connection/);
  await assert.rejects(pluginCli([...disable, '--connection', '']), /--connection/);
  await assert.rejects(pluginCli([...disable, '--connection', path.join(root, 'absent')]), /absent/);
  process.env.RHO_STATE_DIR = '';
  await assert.rejects(pluginCli(disable), /RHO_STATE_DIR/);
  process.env.RHO_STATE_DIR = path.join(root, 'missing-state');
  await assert.rejects(pluginCli(disable), /missing-state/);
  await assert.rejects(layoutCli(['list']), /missing-state/);
  assert.deepEqual(enabled(), [true, true]);

  delete process.env.RHO_STATE_DIR;
  await pluginCli(disable);
  assert.deepEqual(enabled(), [false, true]);
  process.env.RHO_STATE_DIR = platform;
  await pluginCli([...disable, '--connection', path.join(legacy, 'connection.json')]);
  assert.deepEqual(enabled(), [false, false]);
  process.env.RHO_STATE_DIR = legacy;
  await pluginCli(['enable', 'test-plugin']);
  assert.deepEqual(enabled(), [false, true]);
});

test('plugin commands fall back to ~/Rho/state only when the default file is absent', async t => {
  const { start, platform, legacy } = await isolatedHome(t);
  await start(legacy);
  await assert.doesNotReject(() => pluginCli(['list']));
  await assert.doesNotReject(() => layoutCli(['list']));
  const file = path.join(platform, 'connection.json');
  await fs.mkdir(file, { recursive: true });
  await assert.rejects(pluginCli(['list']), { code: 'EISDIR' });
  await fs.rmdir(file);
  await fs.writeFile(file, 'malformed');
  await assert.rejects(pluginCli(['list']), SyntaxError);
  await assert.rejects(layoutCli(['list']), SyntaxError);
});

test('plugin commands explain a missing service connection', async t => {
  await isolatedHome(t);
  await assert.rejects(
    () => pluginCli(['list']),
    /No Rho service connection.*rho --open --background.*--connection/,
  );
});
