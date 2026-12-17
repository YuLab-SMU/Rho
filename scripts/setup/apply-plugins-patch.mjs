#!/usr/bin/env node
// Apply the repository's reviewed Zotero integration patch to the pinned native
// Rho-plugins Markdown owner. This changes source files; it adds no runtime adapter.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const manifestPath = path.join(repo, 'patches', 'rho-plugins-zotero.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const plugin = path.resolve(repo, '..', 'Rho-plugins');
if (!fs.existsSync(path.join(plugin, '.git'))) {
  throw new Error('Expected the sibling Rho-plugins checkout at ' + plugin);
}
const git = (args) => execFileSync('git', ['-C', plugin, ...args], { encoding: 'utf8' }).trim();
const head = git(['rev-parse', 'HEAD']);
const base = manifest.upstream.commit;
const patchPath = path.resolve(repo, 'patches', manifest.patch);
const patchRelative = path.relative(repo, patchPath);
if (patchRelative.startsWith('..') || path.isAbsolute(patchRelative)) {
  throw new Error('Patch path escapes the repository.');
}
const patch = fs.readFileSync(patchPath);
const digest = createHash('sha256').update(patch).digest('hex');
if (digest !== manifest.sha256) throw new Error('Patch SHA-256 does not match its manifest.');
const status = git(['status', '--porcelain', '--untracked-files=all']);
const indexTree = git(['write-tree']);
const unstaged = spawnSync('git', ['-C', plugin, 'diff', '--quiet'], { stdio: 'ignore' });
if ([base, manifest.localCommit].includes(head) && indexTree === manifest.resultTree && unstaged.status === 0) {
  console.log('Zotero integration patch is already applied and verified.');
  process.exit(0);
}
if (head !== base) {
  throw new Error('Rho-plugins HEAD must be pinned to ' + base + ' or the recorded integrated commit; found ' + head);
}
if (status) throw new Error('Rho-plugins has local changes. Commit or restore them before applying this patch.');
const baseTree = git(['rev-parse', 'HEAD^{tree}']);
if (indexTree !== baseTree) throw new Error('Rho-plugins index does not match the pinned base commit.');
execFileSync('git', ['-C', plugin, 'apply', '--unidiff-zero', '--check', '--index', patchPath], { stdio: 'inherit' });
execFileSync('git', ['-C', plugin, 'apply', '--unidiff-zero', '--index', patchPath], { stdio: 'inherit' });
const result = git(['write-tree']);
if (result !== manifest.resultTree) throw new Error('Patched tree mismatch: expected ' + manifest.resultTree + ', got ' + result);
console.log('Applied and verified the native Markdown Zotero patch (' + digest + ').');
