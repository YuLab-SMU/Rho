import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { checkSizes, initialScripts } from '../scripts/ci/pack-budgets.mjs';
import { checkBudgets } from '../scripts/ci/foundation-metrics.mjs';

test('startup budgets cover the entire static import graph once per emitted script', async () => {
  const main = Buffer.from('export const answer = 42'), bytes = Buffer.alloc(2048, 8);
  const manifest = {
    'index.html': { file: 'assets/main.js', imports: ['shared', 'other'], dynamicImports: ['later'] },
    shared: { file: 'assets/shared.js', imports: ['index.html'] },
    other: { file: 'assets/other.js', imports: ['nested', 'shared'] },
    nested: { file: 'assets/nested.js', imports: ['alias'] },
    alias: { file: 'assets/shared.js' },
    later: { file: 'assets/later.js' },
  };
  const seen = [];
  const sizes = await initialScripts(manifest, file => {
    seen.push(file);
    return file === 'assets/main.js' ? main : bytes;
  });
  assert.deepEqual(seen.sort(), ['assets/main.js', 'assets/nested.js', 'assets/other.js', 'assets/shared.js']);
  assert.deepEqual(sizes, { entry: main.length, initial: main.length + bytes.length * 3, gzip: gzipSync(main).length + gzipSync(bytes).length * 3 });
  assert.throws(() => checkSizes(sizes, { entry: 1, initial: 5 }), /initial exceeds/);
  assert.throws(() => checkSizes(sizes, { gzip: 0.01 }), /gzip exceeds/);
  delete manifest.shared;
  await assert.rejects(initialScripts(manifest, () => bytes), /missing initial script/);
});

test('one duplicate browser request fails its budget, missing writes cannot pass, timings remain descriptive', () => {
  const limits = { reads: { requests: 50, receivedBytes: 2000000, syncs: 360, writtenBytes: 1250000 } };
  const results = { reads: { ...limits.reads }, coldGraph: { graphMs: 90000 } };
  checkBudgets(results, limits);
  results.reads.requests++;
  assert.throws(() => checkBudgets(results, limits), /reads.requests = 51, maximum 50/);
  results.reads.requests--;
  delete results.reads.writtenBytes;
  assert.throws(() => checkBudgets(results, limits), /reads.writtenBytes/);
});
