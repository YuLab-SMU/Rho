import { realpath, statfs } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

export type Volume = 'local' | 'network' | 'unknown';
export function mountedVolume(root: string, mounts: string): Volume {
  let selected = '', result: Volume = 'unknown';
  for (const line of mounts.split('\n')) {
    const match = /^.+ on (\/.*) \(([^)]+)\)$/.exec(line);
    if (!match) continue;
    const [, dir, flags] = match;
    if (dir.length <= selected.length || !(root === dir || root.startsWith(dir === '/' ? '/' : dir + '/'))) continue;
    selected = dir;
    const info = flags.split(', ');
    result = /^(nfs|smbfs|afpfs|webdav|cifs|sshfs)/.test(info[0]) ? 'network' :
      info.includes('local') ? 'local' : 'unknown';
  }
  return result;
}
const run = promisify(execFile);
export async function volume(root: string): Promise<Volume> {
  try {
    const location = await realpath(root);
    if (process.platform === 'darwin') {
      const { stdout } = await run('/sbin/mount', [], { timeout: 3000 });
      return mountedVolume(location, stdout);
    }
    if (process.platform === 'win32') {
      if (location.startsWith('\\\\')) return 'network';
      const drive = path.parse(location).root[0];
      if (!/^[A-Za-z]$/.test(drive)) return 'unknown';
      const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const { stdout } = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command',
        "([System.IO.DriveInfo]::new('" + drive + ":')).DriveType.ToString()"], { windowsHide: true, timeout: 5000 });
      return stdout.trim() === 'Network' ? 'network' : /^(Fixed|Removable)$/.test(stdout.trim()) ? 'local' : 'unknown';
    }
    const type = (await statfs(location)).type >>> 0;
    if ([0x6969, 0x517b, 0xff534d42, 0xfe534d42, 0x9fa0, 0x00c36400].includes(type)) return 'network';
    return [0xef53, 0x58465342, 0x9123683e, 0x01021994, 0x794c7630, 0x2fc12fc1, 0x2011bab0, 0x4d44].includes(type) ? 'local' : 'unknown';
  } catch { return 'unknown'; }
}
export const cloudPath = (root: string) => /(?:^|[\\/])(?:iCloud Drive|CloudStorage|Mobile Documents|Dropbox|OneDrive(?: - [^\\/]+)?|Google Drive)(?:[\\/]|$)/i.test(root);
