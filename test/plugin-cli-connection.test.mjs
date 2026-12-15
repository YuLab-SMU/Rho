import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RhoService } from '../dist/server.js';
import { pluginCli } from '../dist/plugin-cli.js';

function useEnv(t, values) {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
}

async function serviceFixture(t) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-plugin-conn-'));
  const service = await new RhoService({ root, stateDir: path.join(root, 'service'), example: false, coreBinary: '/missing', rscript: '/missing' }).start();
  t.after(async () => { await service.close(); await fs.rm(root, { recursive: true, force: true }); });
  return { root, service };
}

test('plugin commands use the platform state connection by default', async t => {
  const { root } = await serviceFixture(t);
  useEnv(t, { RHO_STATE_DIR: path.join(root, 'service'), RHO_HOME: path.join(root, 'home') });
  await assert.doesNotReject(() => pluginCli(['list']));
});

test('plugin commands fall back to a legacy ~/Rho/state connection', async t => {
  const { root } = await serviceFixture(t);
  const legacy = path.join(root, 'home', 'Rho', 'state', 'connection.json');
  await fs.mkdir(path.dirname(legacy), { recursive: true });
  await fs.copyFile(path.join(root, 'service', 'connection.json'), legacy);
  useEnv(t, { RHO_STATE_DIR: path.join(root, 'empty-state'), RHO_HOME: path.join(root, 'home') });
  await assert.doesNotReject(() => pluginCli(['list']));
});

test('plugin commands explain a missing service connection', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-plugin-missing-'));
  useEnv(t, { RHO_STATE_DIR: path.join(root, 'empty-state'), RHO_HOME: path.join(root, 'home') });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await assert.rejects(
    () => pluginCli(['list']),
    /No Rho service connection.*rho --open --background.*--connection/,
  );
});
