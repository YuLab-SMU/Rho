import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { digest } from '@rho-workspace/plugin-contracts';

export async function firstTablePage(client) {
  const project = await client.call('project.create', { name: 'csv' });
  const call = (op, input) => client.call(op, { projectId: project.id, ...input });
  const csv = 'label,value\n' + Array.from({ length: 100_000 }, (_, i) =>
    String(i).padStart(45, 'x') + ',' + String(i).padStart(5, '0') + '\n').join('');
  const columns = [{ name: 'label', type: 'string', nullValues: [] }, { name: 'value', type: 'number', nullValues: [] }];
  await fs.writeFile(path.join(project.root, 'first.csv'), csv);
  const { id, version } = await call('resource.register', {
    expectedDigest: digest(csv), declaration: { path: 'first.csv', kind: 'table', format: { encoding: 'csv', columns, key: null } },
  });
  const input = { resource: { id, version }, offset: 7, limit: 10 };
  let last = performance.now(), maxGapMs = 0;
  const measure = () => {
    const now = performance.now();
    maxGapMs = Math.max(maxGapMs, now - last);
    last = now;
  };
  const timer = setInterval(measure, 5);
  try {
    const page = await call('data.page', input);
    assert.equal(page.total, 100000);
    assert.equal(page.rows.length, 10);
    assert.equal(page.rows[0].value, 7);
    const sorted = await call('data.page', { ...input, sort: { column: 'value', direction: 'desc' } });
    assert.equal(sorted.rows[0].value, 99992);
    measure();
    return { bytes: Buffer.byteLength(csv), maxGapMs: Math.round(maxGapMs), pageRows: page.rows.length };
  } finally { clearInterval(timer); }
}
