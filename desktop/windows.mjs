import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, copyFileSync, mkdirSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { read, root } from '../scripts/release/versions.mjs';
import { hash } from '../scripts/release/store.mjs';

// Inputs for native Windows builds and cross builds are identical. Never
// accidentally ship the build host's executable or its Electron distribution.
const version = 'v22.22.3';
const nodeZip = 'node-' + version + '-win-x64';
// https://nodejs.org/dist/v22.22.3/SHASUMS256.txt
const nodeArchiveSha256 = '6c8d54f635feff4df76c2ca80f45332eb2ff57d25226edce36592e51a177ee33';
const nodeExeSha256 = '780f44f2c53c108bae261ada21a525b4bfe733c020ac85e41bfe94479090ac9b';

export function checkExe(file) {
  const fd = openSync(file, 'r');
  try {
    const bytes = Buffer.alloc(64);
    assert.equal(readSync(fd, bytes, 0, bytes.length, 0), bytes.length);
    assert.equal(bytes.readUInt16LE(), 0x5a4d, file);
    assert.equal(readSync(fd, bytes, 0, 26, bytes.readUInt32LE(60)), 26);
    assert.equal(bytes.readUInt32LE(), 0x4550, file);
    assert.equal(bytes.readUInt16LE(4), 0x8664, 'Expected Windows x64: ' + file);
    assert.equal(bytes.readUInt16LE(24), 0x20b, 'Expected PE32+');
  } finally { closeSync(fd); }
}

export function windowsRuntime(input, work) {
  assert.ok(input, 'Supply --runtime with the pinned Windows Node and Electron ZIPs');
  const dist = join(work, 'electron');
  const deps = join(root, 'desktop/node_modules/electron');
  const exeZip = 'electron-v' + read(join(deps, 'package.json')).version + '-win32-x64.zip';
  const electronArchiveSha256 = read(join(deps, 'checksums.json'))[exeZip];
  const nodeFile = join(input, nodeZip + '.zip'), electronFile = join(input, exeZip);
  assert.equal(hash(nodeFile), nodeArchiveSha256, 'Unexpected Node ZIP');
  assert.equal(hash(electronFile), electronArchiveSha256, 'Unexpected Electron ZIP');
  mkdirSync(dist);
  // bsdtar is available on the supported build hosts (macOS and Windows).
  execFileSync('tar', ['-xf', electronFile, '-C', dist]);
  execFileSync('tar', ['-xf', nodeFile, '-C', work, nodeZip + '/node.exe', nodeZip + '/LICENSE']);
  const node = join(work, nodeZip, 'node.exe');
  assert.equal(hash(node), nodeExeSha256);
  checkExe(node);
  checkExe(join(dist, 'electron.exe'));
  return { version, node, license: join(work, nodeZip, 'LICENSE'), electronDist: dist, electronArchiveSha256 };
}

// Use the same pinned 7-Zip binary that the builder used for packaging.
// Inspect both user-facing archives, including the actual NSIS payload.
export async function unpackWindows(work, output, dir, name) {
  const { getPath7za } = await import('app-builder-lib/out/toolsets/7zip.js');
  const seven = await getPath7za();
  const installer = join(dir, name), zip = name.replace(/\.exe$/, '.zip');
  for (const f of [name, name + '.blockmap', zip]) {
    assert.ok(statSync(join(output, f)).size > 0, f);
    copyFileSync(join(output, f), join(dir, f));
  }
  const temp = join(work, 'payload'), portable = join(work, 'portable'), installed = join(work, 'installed');
  const extract = (archive, folder, ...extra) => execFileSync(seven, ['x', '-y', '-o' + folder, archive, ...extra], { stdio: 'pipe' });
  // The Windows 7za build reads the embedded 7z directly. The Mac build
  // exposes the outer NSIS directory instead.
  if (process.platform === 'win32') extract(installer, installed, '-t7z');
  else {
    extract(installer, temp, '$PLUGINSDIR/app-64.7z');
    extract(join(temp, '$PLUGINSDIR', 'app-64.7z'), installed);
  }
  extract(join(dir, zip), portable);
  const exe = hash(join(output, 'win-unpacked/Rho.exe'));
  for (const app of [installed, portable]) {
    for (const file of ['Rho.exe', 'resources/service/bin/node.exe',
      'resources/service/node_modules/@rho-workspace/core-win32-x64/rho-core.exe']) checkExe(join(app, file));
    assert.equal(hash(join(app, 'Rho.exe')), exe, 'Windows executable changed in packaging');
  }
  return [installed, portable];
}
