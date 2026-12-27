import * as fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { RhoClient } from './client.js';
import { foundationPaths } from './foundation.js';

const help = `Rho Studio workspace layout templates (rho.workspace-template/1)
  rho layout list [--connection FILE]
  rho layout show ID [--connection FILE]
  rho layout default [ID] [--auto on|off] [--connection FILE]
  rho layout clone SOURCE_ID [--as NEW_ID] [--name TITLE] [--connection FILE]
  rho layout export ID [--dir DIRECTORY] [--connection FILE]
  rho layout import FILE [--as NEW_ID] [--overwrite] [--connection FILE]
  rho layout delete ID [--connection FILE]
  rho layout market list [--connection FILE]
  rho layout market add URL [--connection FILE]
  rho layout market refresh|remove ID [--connection FILE]

Templates are purely declarative JSON (no executable code, no project paths or secrets).
export without --dir prints JSON (with --dir it writes layout.json and RECIPE.md).
Uses --connection FILE or, if omitted, connection.json in RHO_STATE_DIR / platform state.
`;

async function serviceClient(connection?: string) {
  const stateDir = process.env.RHO_STATE_DIR;
  if (connection !== undefined && !connection.trim()) {
    throw new Error('--connection requires a non-empty file path.');
  }
  if (connection === undefined && stateDir !== undefined && !stateDir.trim()) {
    throw new Error('RHO_STATE_DIR requires a non-empty directory path.');
  }
  const { state, home } = foundationPaths();
  const discover = connection === undefined && stateDir === undefined;
  const candidates = [connection === undefined ? path.join(state, 'connection.json') : path.resolve(connection)];
  if (discover) candidates.push(path.join(home, 'Rho', 'state', 'connection.json'));
  for (const file of candidates) {
    try { return await RhoClient.fromFile(file); }
    catch (error) {
      if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'ENOENT') throw error;
    }
  }
  const hint = discover
    ? 'Start Rho with "rho --open --background" or pass --connection <file>.'
    : 'Check the selected path or pass --connection <file>.';
  throw new Error(`No Rho service connection found (looked for ${candidates.join(' and ')}). ${hint}`);
}

export async function layoutCli(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      connection: { type: 'string' },
      as: { type: 'string' },
      name: { type: 'string' },
      dir: { type: 'string' },
      auto: { type: 'string' },
      overwrite: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, target, third] = positionals;
  if (values.help || !command) {
    process.stdout.write(help);
    return;
  }
  const client = await serviceClient(values.connection);

  if (command === 'list') {
    const result = await client.call('layout.template.list', {});
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  if (command === 'show') {
    if (!target) throw new Error('Name a layout template id to inspect.');
    const result = await client.call('layout.template.manage', { action: 'export', id: target });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  if (command === 'default') {
    if (!target && values.auto === undefined) {
      const list = await client.call('layout.template.list', { includeMarkets: false });
      process.stdout.write(JSON.stringify({ defaultTemplateId: list.defaultTemplateId, autoApplyDefault: list.autoApplyDefault }, null, 2) + '\n');
      return;
    }
    const list = await client.call('layout.template.list', { includeMarkets: false });
    const defaultTemplateId = target ?? list.defaultTemplateId;
    let autoApplyDefault: boolean | undefined;
    if (values.auto !== undefined) {
      if (values.auto !== 'on' && values.auto !== 'off') throw new Error('--auto accepts "on" or "off".');
      autoApplyDefault = values.auto === 'on';
    }
    const result = await client.call('layout.template.manage', {
      action: 'setDefault',
      defaultTemplateId,
      ...(autoApplyDefault !== undefined ? { autoApplyDefault } : {}),
    });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  if (command === 'clone') {
    if (!target) throw new Error('Name the source layout template id to clone.');
    const result = await client.call('layout.template.manage', {
      action: 'clone',
      sourceId: target,
      ...(values.as ? { newId: values.as } : {}),
      ...(values.name ? { name: values.name } : {}),
    });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  if (command === 'export') {
    if (!target) throw new Error('Name the layout template id to export.');
    const result = await client.call('layout.template.manage', { action: 'export', id: target });
    if (values.dir) {
      const outDir = path.resolve(values.dir);
      await fs.mkdir(outDir, { recursive: true });
      const layoutPath = path.join(outDir, 'layout.json');
      const recipePath = path.join(outDir, 'RECIPE.md');
      await fs.writeFile(layoutPath, result.json ?? '', 'utf8');
      await fs.writeFile(recipePath, result.recipe ?? '', 'utf8');
      process.stdout.write(JSON.stringify({ exported: target, directory: outDir, files: [layoutPath, recipePath] }, null, 2) + '\n');
    } else {
      process.stdout.write(result.json ?? '');
    }
    return;
  }
  if (command === 'import') {
    if (!target) throw new Error('Pass a .json layout template file to import.');
    const raw = await fs.readFile(path.resolve(target), 'utf8');
    const result = await client.call('layout.template.manage', {
      action: 'import',
      raw,
      ...(values.as ? { newId: values.as } : {}),
      ...(values.overwrite ? { overwrite: true } : {}),
    });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  if (command === 'delete') {
    if (!target) throw new Error('Name the personal layout template id to delete.');
    const result = await client.call('layout.template.manage', { action: 'delete', id: target });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  if (command === 'market') {
    if (target === 'list') {
      const list = await client.call('layout.template.list', { includeMarkets: true });
      process.stdout.write(JSON.stringify({ markets: list.markets }, null, 2) + '\n');
      return;
    }
    if (target === 'add' && third) {
      const result = await client.call('layout.template.market', { action: 'add', url: third });
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
      return;
    }
    if ((target === 'refresh' || target === 'remove') && third) {
      const list = await client.call('layout.template.list', { includeMarkets: true });
      const market = list.markets.find(m => m.id === third);
      if (!market) throw new Error(`Layout gallery "${third}" is not configured.`);
      const result = await client.call('layout.template.market', {
        action: target,
        id: market.id,
        expectedRevision: market.revision,
      });
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
      return;
    }
    throw new Error('Use: rho layout market list | add URL | refresh ID | remove ID');
  }
  throw new Error('Unknown rho layout command. Use rho layout --help.');
}
