import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ComputePool } from '../dist/compute/pool.js';

test('compute concurrency and waiters are bounded, failed reads are never replayed', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-pool-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'probe.mjs');
  await fs.writeFile(file, `
    import { parentPort as port, threadId } from 'node:worker_threads';
    port.on('message', input => {
      if (input.close) port.close();
      else if (input.invalidate) return;
      else if (input.crash) process.exit(7);
      else setTimeout(() => port.postMessage({ value: threadId }), input.wait);
    });
  `);
  const pool = new ComputePool({ maxComputeWorkers: 2, maxComputeQueue: 1 }, () => {}, pathToFileURL(file));
  t.after(() => pool.close());
  const a = pool.run('a', { wait: 35 }), b = pool.run('b', { wait: 35 }), next = pool.run('a', {});
  await assert.rejects(pool.run('c', {}), e => e.kind === 'limit' && e.details.limit === 'maxComputeQueue');
  assert.notEqual(await a, await b);
  assert.equal(await a, await next);
  const failed = pool.run('a', { crash: true }), queued = pool.run('a', {});
  await assert.rejects(failed, { kind: 'unavailable' });
  assert.notEqual(await a, await queued);
  const active = pool.run('b', { wait: 30 }), closing = pool.run('b', {});
  pool.invalidate('b', true);
  await assert.rejects(closing, { kind: 'unavailable' });
  await active;
  await pool.close();
  await assert.rejects(pool.run('b', {}), { kind: 'unavailable' });
  assert.throws(() => new ComputePool({ maxComputeWorkers: 0 }), { kind: 'invalid' });
  assert.throws(() => new ComputePool({ maxComputeQueue: -1 }), { kind: 'invalid' });
});
