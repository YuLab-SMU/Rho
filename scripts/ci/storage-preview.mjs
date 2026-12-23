// Rehearse on a disposable fixture only. No command accepts an existing
// project as an input. A preview path can only refer to a lab created here.
import path from 'node:path';
import fs from 'node:fs/promises';
import { createSandbox, plan, upgrade, rollback, exportLegacy, openRecords } from '../../dist/storage/preview.js';
const [command, directory, stage = '4'] = process.argv.slice(2);
const commands = ['plan', 'upgrade', 'rollback', 'export', 'check'];
if (command === 'create') console.log((await createSandbox()).root);
else {
  if (!commands.includes(command) || !directory) throw Error('Use create, or plan|upgrade|rollback|export|check <rehearsal> [stage].');
  const root = path.resolve(directory);
  const { token } = JSON.parse(await fs.readFile(path.join(root, '.preview'), 'utf8'));
  const lab = { root, token };
  if (command === 'plan') console.log(JSON.stringify(await plan(lab, Number(stage)), null, 2));
  if (command === 'upgrade') {
    await upgrade(lab, Number(stage));
    console.log('Rehearsal complete. Older readers may omit records. Use export for a legacy copy.');
  }
  if (command === 'rollback') await rollback(lab);
  if (command === 'export') console.log(await exportLegacy(lab));
  if (command === 'check') {
    const session = await openRecords(lab);
    try { console.log(JSON.stringify(session.store.revision())); } finally { await session.close(); }
  }
}
