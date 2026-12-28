import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadProjectIgnoreMatcher } from '../dist/project-ignore-fs.js';
import { walkProjectFiles } from '../dist/graph/service.js';

test('root ignore files agree with Git and apply project overrides after Git patterns', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-ignore-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'core.ignorecase=false', '-c', 'core.excludesFile=/dev/null', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  git('init', '--quiet');
  const names = ['sample2.csv', 'sampleA.csv', '#cache.txt', '!test', 'x.log', 'keep.log', 'results/q/raw1.txt',
    'results/raw6.txt', 'scratch/keep.txt', 'other/scratch/keep.txt', 'Sample3.csv', 'foo.txt'];
  const patterns = ['sample[0-9].csv', '\\#cache.txt', '\\!test', '*.log', '!keep.log', 'results/**/raw?.txt',
    '/scratch/', '!scratch/keep.txt'];
  await fs.writeFile(path.join(root, '.gitignore'), patterns.join('\r\n'));
  for (const name of names) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), 'a\n1\n');
  }
  const expected = git('check-ignore', '--no-index', '--', ...names).trim().split(/\r?\n/).filter(Boolean);
  const walked = await walkProjectFiles({ root, sources: [] });
  assert.deepEqual(names.filter(n => !walked.files.some(f => f.path === n)), expected);
  await fs.writeFile(path.join(root, '.rhoignore'), '!sample2.csv\nfoo.txt\n');
  const ignore = await loadProjectIgnoreMatcher(root);
  assert.equal(ignore('sample2.csv', false), false);
  assert.equal(ignore('@data/foo.txt', false), true);
  assert.equal(ignore('.\\scratch', true), true);
  assert.equal(ignore('scratch', false), false);
  assert.equal(ignore('', true), false);
  assert.equal(ignore('../outside', false), false);
  await fs.writeFile(path.join(root, '.rhoignore'), 'foo.txt\n' + ' '.repeat(64 * 1024));
  assert.equal((await loadProjectIgnoreMatcher(root))('foo.txt', false), false);
});
