// Run in its own Node process. Measure Rho's FileHandle writes under the
// disposable project, not filesystem amplification, SQLite or child-process I/O.
import fs from 'node:fs/promises';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';

export async function measureWrites(root, run, { writerThread = false } = {}) {
  const original = fs.open;
  const totals = { writtenBytes: 0, syncs: 0 };
  fs.open = async (file, ...args) => {
    const handle = await original(file, ...args);
    if (typeof file === 'string' && file.startsWith(root + path.sep)) {
      const writeFile = handle.writeFile.bind(handle), write = handle.write.bind(handle), sync = handle.sync.bind(handle);
      handle.writeFile = async (data, ...options) => {
        await writeFile(data, ...options);
        totals.writtenBytes += Buffer.byteLength(data);
      };
      handle.write = async (...args) => {
        const result = await write(...args);
        totals.writtenBytes += result.bytesWritten;
        return result;
      };
      handle.sync = async () => { await sync(); totals.syncs++; };
    }
    return handle;
  };
  syncBuiltinESMExports();
  try {
    await run(() => ({ ...totals }));
    if (writerThread) assert.deepEqual(totals, { writtenBytes: 0, syncs: 0 });
    else assert.ok(totals.writtenBytes > 0 && totals.syncs > 0, 'No durable writes observed');
    return totals;
  } finally {
    fs.open = original;
    syncBuiltinESMExports();
  }
}

// Count the page only, including data arriving on its already open event stream.
// Use decoded payload bytes so that optional HTTP compression cannot hide work.
export async function browserMeter(page) {
  const session = await page.context().newCDPSession(page);
  const methods = new Map();
  let active, lastRequest = performance.now();
  const pending = new Set();
  session.on('Network.requestWillBeSent', ({ requestId, request }) => {
    const pathname = new URL(request.url).pathname;
    if (!pathname.startsWith('/api/')) return;
    const method = pathname.split('/').at(-1);
    methods.set(requestId, method);
    if (method !== 'events') pending.add(requestId);
    lastRequest = performance.now();
    if (active) {
      active.requests++;
      active.calls[method] = (active.calls[method] ?? 0) + 1;
    }
  });
  session.on('Network.dataReceived', ({ requestId, dataLength }) => {
    if (active && methods.has(requestId)) {
      const method = methods.get(requestId);
      active.receivedBytes += dataLength;
      active.bytesByMethod[method] = (active.bytesByMethod[method] ?? 0) + dataLength;
    }
  });
  for (const event of ['Network.loadingFinished', 'Network.loadingFailed']) {
    session.on(event, ({ requestId }) => {
      methods.delete(requestId);
      if (pending.delete(requestId)) lastRequest = performance.now();
    });
  }
  await session.send('Network.enable');
  return async run => {
    // An SSE connection stays open throughout. Wait only for bootstrap reads.
    const start = performance.now();
    while (pending.size || performance.now() - lastRequest < 400) {
      assert.ok(performance.now() - start < 30000, 'Browser did not finish loading');
      await sleep(50);
    }
    const result = { requests: 0, receivedBytes: 0, calls: {}, bytesByMethod: {} };
    active = result;
    try {
      await run();
      assert.ok(result.receivedBytes > 0, 'No browser traffic observed');
      return result;
    } finally { active = undefined; }
  };
}

export function checkBudgets(results, limits) {
  const failures = [];
  for (const [scenario, dimensions] of Object.entries(limits)) {
    for (const [name, maximum] of Object.entries(dimensions)) {
      const measured = results[scenario]?.[name];
      if (!Number.isSafeInteger(measured) || measured < 0 || measured > maximum) {
        failures.push(`${scenario}.${name} = ${measured}, maximum ${maximum}`);
      }
    }
  }
  assert.equal(failures.length, 0, failures.join('\n'));
}
