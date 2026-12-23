import fs from 'node:fs/promises';
import path from 'node:path';
import { cloudPath } from './volume.js';

// Inspect npm metadata only. Never execute a command found on a project's PATH.
export async function unsafeReader(search = process.env.PATH ?? '') {
  const windows = process.platform === 'win32';
  for (const dir of search.split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const bin = path.join(dir, windows ? 'rho.cmd' : 'rho');
    if (!await fs.access(bin, fs.constants.X_OK).then(() => true, () => false)) continue;
    try {
      const file = windows ? path.join(dir, 'node_modules/@rho-workspace/rho/package.json')
        : path.resolve(await fs.realpath(bin), '../../package.json');
      const info = await fs.stat(file);
      if (!info.isFile() || info.size > 128 * 1024) return;
      const pkg = JSON.parse(await fs.readFile(file, 'utf8'));
      const version = /^(\d+)\.(\d+)\.(\d+)$/.exec(pkg.version);
      if (pkg.name === '@rho-workspace/rho' && version && +version[1] === 0 &&
        (+version[2] < 5 || (+version[2] === 5 && +version[3] < 33))) return version[0];
    } catch { /* A custom wrapper may have no installed package metadata. */ }
    return;
  }
}

// A Syncthing folder can have any name. Probe only its standard marker
// on the path to this project. Never follow a link or read sync settings.
async function synchronized(root: string) {
  if (cloudPath(root)) return true;
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    const marker = await fs.lstat(path.join(dir, '.stfolder')).catch(() => undefined);
    if (marker?.isDirectory() || marker?.isFile()) return true;
    if (dir === path.dirname(dir)) return false;
  }
}

export async function storageWarnings(root: string) {
  const warnings = [];
  if (await synchronized(root)) warnings.push({ id: 'project-sync', detail: 'This project may be synchronized while open.',
    remedy: 'Pause sync and use rho storage backup after stopping the service.' });
  const old = await unsafeReader();
  if (old) warnings.push({ id: 'project-reader', detail: 'Rho ' + old + ' on PATH can silently omit project records.',
    remedy: 'Update the rho command to 0.5.34 or later before reading this project.' });
  return warnings;
}
