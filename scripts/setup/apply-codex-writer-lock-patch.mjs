#!/usr/bin/env node
// Apply the reviewed native Agent-owner fix, preserving unrelated plugin changes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const plugins = path.resolve(repo, '../Rho-plugins');
const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'patches/rho-plugins-codex-writer-lock.json'), 'utf8'));
const patch = path.join(repo, 'patches', manifest.patch);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
if (sha(fs.readFileSync(patch)) !== manifest.sha256) throw new Error('Agent patch hash mismatch.');
const hashes = () => manifest.files.map(entry => {
  const file = path.resolve(plugins, entry.path);
  if (!file.startsWith(plugins + path.sep)) throw new Error('Agent patch path leaves the selected owner.');
  return fs.existsSync(file) ? sha(fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n')) : null;
});
const current = hashes();
if (manifest.files.every((entry, i) => entry.afterSha256 === current[i])) {
  console.log('Codex writer ownership patch is already selected and verified.');
  process.exit(0);
}
if (!manifest.files.every((entry, i) => entry.beforeSha256 === current[i])) {
  throw new Error('Agent owner inputs differ from the reviewed patch base; preserve and review the targeted files before applying.');
}
execFileSync('git', ['-C', plugins, 'apply', '--check', patch], {stdio: 'inherit'});
execFileSync('git', ['-C', plugins, 'apply', patch], {stdio: 'inherit'});
const after = hashes();
if (!manifest.files.every((entry, i) => entry.afterSha256 === after[i])) throw new Error('Patched Agent source hash mismatch.');
console.log('Applied and verified the native Codex writer ownership patch. Build Rho-plugins before checking the application.');
