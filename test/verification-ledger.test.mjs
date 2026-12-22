import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { summarize } from '../scripts/ci/verification.mjs';

const report = '# tests 5\n# suites 0\n# pass 4\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n# duration_ms 90.12\n';

test('test summaries separate skips, incomplete runs and failures', () => {
  assert.deepEqual(summarize(report, 0), {
    tests: 5, passing: 4, skipped: 1, failed: 0, cancelled: 0, todo: 0, exitCode: 0, passed: true
  });
  for (const key of ['fail', 'cancelled', 'todo']) {
    assert.equal(summarize(report.replace('pass 4', 'pass 3').replace(key + ' 0', key + ' 1'), 0).passed, false);
  }
  assert.equal(summarize(report, 1).passed, false);
  assert.equal(summarize(report, null).passed, false);
  assert.equal(summarize(report.replace('tests 5', 'tests 6'), 0).passed, false);
  assert.equal(summarize(report.replace('# skipped 1', ''), 0).passed, false);
  assert.equal(summarize('', 0).passed, false);
});

test('Status points to per-commit evidence instead of a frozen checkout count', async () => {
  const status = await fs.readFile(new URL('../docs/STATUS.md', import.meta.url), 'utf8');
  assert.match(status, /\]\(\.\.\/scripts\/ci\/verification\.mjs\)/);
  assert.doesNotMatch(status, /test\/verification-ledger\.json/);
});
