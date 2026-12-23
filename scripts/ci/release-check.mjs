// Checks that the candidate a release promotes is the one a CI run packed from this commit and
// installed on every platform it carries, then prints its tarball and npm dist-tag for
// $GITHUB_OUTPUT. Nothing is built or changed.
// Usage: node scripts/ci/release-check.mjs CANDIDATE_DIR INSTALL_REPORTS_DIR
// Environment: GITHUB_SHA, CANDIDATE_RUN (the run that packed it), RELEASE_TAG (empty in a rehearsal).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { checkPlatformRelease, platforms } from './platform-candidates.mjs';

const [dir, reports] = process.argv.slice(2);
const { GITHUB_SHA: commit, CANDIDATE_RUN: run, RELEASE_TAG: tag } = process.env;
assert.ok(dir && reports && commit && run, 'usage: release-check.mjs CANDIDATE_DIR INSTALL_REPORTS_DIR, with GITHUB_SHA and CANDIDATE_RUN');
const sha256 = file => createHash('sha256').update(fs.readFileSync(path.join(dir, file))).digest('hex');

for (const line of fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').trim().split('\n')) {
  const [, digest, file] = line.match(/^([0-9a-f]{64}) [ *](.+)$/) ?? [];
  assert.ok(digest, 'SHA256SUMS line: ' + line);
  assert.equal(sha256(file), digest, file + ' matches SHA256SUMS');
}
const c = JSON.parse(fs.readFileSync(path.join(dir, 'composition.json'), 'utf8'));
const digest = sha256(c.artifact.filename);
assert.equal(c.artifact.sha256, digest, 'the composition names this tarball');
assert.equal(c.application.commit, commit, 'the candidate was packed from this commit');
assert.ok(c.build?.run?.endsWith('/actions/runs/' + run), `the candidate was packed by run ${run}, not ${c.build?.run}`);
const tarball = path.join(dir, c.artifact.filename);
const readPacked = file => JSON.parse(execFileSync('tar', ['-xOzf', tarball, 'package/' + file], { encoding: 'utf8' }));
const m = readPacked('package.json');
const { artifact, ...packed } = c;
assert.equal(artifact.filename, 'rho-workspace-rho-' + m.version + '.tgz');
assert.deepEqual(readPacked('vendor/composition.json'), packed);
const paths = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
assert.doesNotMatch(paths, /^package\/(vendor\/core\/|.*node_modules\/@rho-workspace\/core-|.*\.tgz$)/m);
if (tag) assert.equal('v' + m.version, tag, 'the tag names this version');
const installs = Object.fromEntries(platforms.map(platform => [platform,
  JSON.parse(fs.readFileSync(path.join(reports, `install-${platform}.json`), 'utf8'))]));
checkPlatformRelease(m, c, installs);
// The package may have been withdrawn after CI. Check public availability
// again at promotion, before any publication credential is in scope.
for (const platform of platforms) {
  const core = installs[platform].core;
  const response = await fetch(core.resolved, { redirect: 'error', signal: AbortSignal.timeout(90000) });
  assert.equal(response.status, 200, core.name + ' must be downloadable');
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal('sha512-' + createHash('sha512').update(bytes).digest('base64'), core.integrity);
  const file = platform === 'win32-x64' ? 'rho-core.exe' : 'rho-core';
  const binary = execFileSync('tar', ['-xOzf', '-', 'package/' + file], { input: bytes, maxBuffer: 64 * 1024 * 1024 });
  assert.equal(createHash('sha256').update(binary).digest('hex'), core.sha256);
  console.error(core.name + '@' + core.version + ' verified');
}
console.error(`${c.artifact.filename} ${digest}: commit ${commit}, run ${run}, installed on ${c.platforms.join(', ')}`);
console.log('tarball=' + c.artifact.filename);
console.log('version=' + m.version);
console.log('dist-tag=' + (m.version.includes('-') ? 'next' : 'latest'));
