import fs from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { Fault, requireThat, stateDirectory } from '@rho-workspace/plugin-contracts';
import { storageWarnings } from './warnings.js';
import { current, exists, preflight } from './format.js';
import { backupProject, exportLegacy, inspectRecords, planFor, rollback, upgrade } from './migration.js';

const help = [
  'rho storage plan PROJECT                   inspect source sizes and checksums without writing',
  'rho storage upgrade PROJECT                migrate now and retain originals (also automatic on open)',
  'rho storage check PROJECT                  check SQLite and report committed cursors without writing',
  'rho storage rollback PROJECT               restore unchanged originals in place',
  'rho storage backup PROJECT --to NEW_FOLDER make a checked copy of the stopped SQLite project',
  'rho storage export PROJECT --to NEW_FOLDER write a current legacy copy for Rho 0.5.33',
  'Stop the project service before upgrade, rollback, backup or export. A later change requires export.',
].join('\n') + '\n';

export async function storageCli(args: string[]) {
  if (!args.length || args.length === 1 && ['--help', '-h'].includes(args[0])) {
    process.stdout.write(help);
    return;
  }
  const [action, folder, flag, dest] = args;
  requireThat(folder && !folder.startsWith('-') && (['export', 'backup'].includes(action)
    ? args.length === 4 && flag === '--to' && dest && !dest.startsWith('-')
    : args.length === 2 && ['plan', 'upgrade', 'check', 'rollback'].includes(action)), 'invalid', help.trim());
  const root = await fs.realpath(folder);
  const home = path.join(homedir(), '.rho');
  const relative = root.startsWith(home + path.sep) ? path.relative(home, root) : root;
  requireThat(root !== path.parse(root).root && !relative.split(path.sep).some(part => ['.rho', '.git'].includes(part.toLowerCase())),
    'scope', 'Choose a project folder outside internal storage.');
  const target = { root };
  const { dir, db, signature } = await preflight(root, action === 'rollback');
  const stored = await exists(db);
  const done = stored && await exists(path.join(db, 'complete.json'));
  const output = (body: object) => process.stdout.write(JSON.stringify({ root, ...body }) + '\n');
  if (action === 'plan') {
    if (done) return output({ state: 'current', format: current, ...await inspectRecords(target) });
    if (stored && (await fs.readdir(db)).length) return output({ state: 'interrupted', resume: 'rho storage upgrade' });
    if (!await exists(dir)) return output({ state: 'new', format: current, files: [] });
    return output({ state: 'legacy', ...await planFor(target, dir, current) });
  }
  if (action === 'upgrade' && !done) {
    await stateDirectory(root, '.rho');
    const entry = await upgrade(target);
    for (const warning of await storageWarnings(root)) process.stderr.write(warning.detail + ' ' + warning.remedy + '\n');
    return output({ state: 'migrated', format: entry.format, version: entry.version, retained: entry.files.length });
  }
  requireThat(done && (signature || action === 'rollback'), 'storage', 'No completed SQLite migration. Check rho storage plan first.');
  if (action === 'check' || action === 'upgrade')
    return output({ state: 'current', format: current, ...await inspectRecords(target) });
  if (action === 'backup') return output({ state: 'copied', path: await backupProject(root, path.resolve(dest)) });
  if (action === 'export') return output({ state: 'exported', path: await exportLegacy(target, path.resolve(dest)) });
  if (action === 'rollback') {
    await rollback(target);
    return output({ state: 'rolled-back' });
  }
  throw new Fault('invalid', help);
}
