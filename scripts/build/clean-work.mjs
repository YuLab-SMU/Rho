#!/usr/bin/env node
// Safely inspect or prune stale local scratch runs under work/.
// Default mode is dry-run (writes nothing). Pass --apply to remove stale entries.
//
//   npm run clean:work                # preview entries older than 7 days
//   npm run clean:work -- --apply     # remove previewed entries
//   npm run clean:work -- --days 14   # customize age threshold in days
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const workDir = path.join(repo, 'work');
const PROTECTED = new Set(['projects', 'dev', '.rho-app']);

const { values } = parseArgs({
  options: {
    apply: { type: 'boolean', default: false },
    days: { type: 'string', default: '7' },
  },
});
const days = Number(values.days);
if (!Number.isFinite(days) || days < 0) {
  console.error('Invalid --days value:', values.days);
  process.exit(1);
}
if (!fs.existsSync(workDir)) {
  console.log('work/ does not exist; nothing to clean.');
  process.exit(0);
}

const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;

function inspectPath(target) {
  let bytes = 0;
  let newestMs = 0;
  const stack = [target];
  while (stack.length) {
    const current = stack.pop();
    let stat;
    try { stat = fs.lstatSync(current); } catch { continue; }
    if (stat.mtimeMs > newestMs) newestMs = stat.mtimeMs;
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      for (const child of fs.readdirSync(current)) stack.push(path.join(current, child));
    } else {
      bytes += stat.size;
    }
  }
  return { bytes, newestMs };
}

const formatMb = bytes => `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
const stale = [];
const kept = [];

for (const name of fs.readdirSync(workDir).sort()) {
  const full = path.join(workDir, name);
  const info = inspectPath(full);
  if (PROTECTED.has(name) || info.newestMs >= cutoffMs) {
    kept.push({ name, ...info, reason: PROTECTED.has(name) ? 'protected' : 'recent' });
  } else {
    stale.push({ name, full, ...info });
  }
}

const staleBytes = stale.reduce((sum, item) => sum + item.bytes, 0);
const keptBytes = kept.reduce((sum, item) => sum + item.bytes, 0);

if (!stale.length) {
  console.log(`clean:work: nothing older than ${days} day(s) to remove (${kept.length} kept, ${formatMb(keptBytes)}).`);
  process.exit(0);
}

for (const item of stale) {
  const ageDays = Math.floor((Date.now() - item.newestMs) / (24 * 60 * 60 * 1000));
  if (values.apply) fs.rmSync(item.full, { recursive: true, force: true });
  console.log(`${values.apply ? 'removed' : 'would remove'}  work/${item.name}  (${formatMb(item.bytes)}, ${ageDays}d old)`);
}

console.log(
  `clean:work: ${values.apply ? 'removed' : 'found'} ${stale.length} stale entries (${formatMb(staleBytes)}); ` +
  `kept ${kept.length} entries (${formatMb(keptBytes)}).` +
  (values.apply ? '' : ' Re-run with -- --apply to delete.'),
);
