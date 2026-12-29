import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { constants } from 'node:fs';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { Fault, requireThat } from '@rho-workspace/plugin-contracts';

async function platformBinary(platform: string, artifact: { package: string; version: string }) {
  const name = '@rho-workspace/core-' + platform;
  requireThat(artifact.package === name && typeof artifact.version === 'string', 'condition', 'Invalid Core package selection.');
  let manifest;
  try {
    const file = createRequire(import.meta.url).resolve(name + '/package.json');
    const metadata = JSON.parse(await fs.readFile(file, 'utf8'));
    manifest = { directory: path.dirname(file), metadata };
  }
  catch {
    throw new Fault('unavailable', 'Missing ' + name + '. Install with optional dependencies, use the offline package or select --core.');
  }
  const { metadata, directory } = manifest;
  const [os, cpu] = platform.split('-');
  requireThat(metadata.name === name && metadata.version === artifact.version &&
    metadata.os?.length === 1 && metadata.os[0] === os && metadata.cpu?.length === 1 && metadata.cpu[0] === cpu,
    'condition', 'Installed Core package identity does not match this application.');
  return path.join(directory, os === 'win32' ? 'rho-core.exe' : 'rho-core');
}
export async function executable(name: string, selected?: string) {
  // A Windows program is a file with its extension (Rscript.exe, rho-core.exe), and what the
  // person names may leave it out.
  const named = (file: string) => process.platform === 'win32' && !path.extname(file) ? [file + '.exe'] : [file];
  const candidates = selected ? named(path.resolve(selected)) : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).flatMap(p => named(path.join(p, name)));
  for (const file of candidates) {
    try { await fs.access(file, constants.X_OK); return await fs.realpath(file); } catch {}
  }
  requireThat(false, 'unavailable', 'Required executable is unavailable. Select its absolute path.', { executable: name });
}
// R's Windows installer records the selected installation without necessarily
// changing PATH. Ask only for those defaults, never scan projects or pick the
// newest version by directory name. A missing/blocked probe leaves R optional.
async function registeredRscript() {
  if (process.platform !== 'win32' || process.arch !== 'x64') return;
  const shell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = String.raw`
[Console]::OutputEncoding = [Text.Encoding]::UTF8
foreach ($hive in 'HKEY_CURRENT_USER','HKEY_LOCAL_MACHINE') {
  foreach ($key in 'R64','R') {
    [Microsoft.Win32.Registry]::GetValue("$hive\Software\R-core\$key", 'InstallPath', $null)
  }
}`;
  const roots = await new Promise<string>(resolve => {
    execFile(shell, ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 3000, maxBuffer: 16 * 1024 },
      (error, stdout) => resolve(error ? '' : stdout));
  });
  for (const root of roots.split(/\r?\n/)) {
    if (!/^[A-Za-z]:[\\/]/.test(root)) continue;
    const file = path.join(root, 'bin', 'Rscript.exe');
    if (await fs.stat(file).then(s => s.isFile(), () => false)) return file;
  }
}

export async function runtime(core?: string, rscript?: string) {
  let bundled: string | undefined;
  if (!core && !process.env.RHO_CORE_BINARY) {
    const source = await fs.readFile(new URL('../vendor/composition.json', import.meta.url), 'utf8')
      .catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (source !== undefined) {
      const manifest = JSON.parse(source);
      const platform = process.platform + '-' + process.arch, packed = manifest.core?.artifacts ?? {};
      const artifact = Object.hasOwn(packed, platform) ? packed[platform] : undefined;
      requireThat(artifact, 'condition', `This installation has no Core for ${platform}; it carries ${Object.keys(packed).join(', ') || 'none'}. Select a Core with --core ABSOLUTE_PATH or RHO_CORE_BINARY.`, { platform, packed: Object.keys(packed) });
      const split = manifest.distribution === 'platform-candidate' || manifest.distribution === 'npm-platform';
      requireThat(split ? !artifact.path : !artifact.package && artifact.path === 'vendor/core/' + platform + '/' + (process.platform === 'win32' ? 'rho-core.exe' : 'rho-core'), 'condition', 'Installed Core artifact path is invalid.');
      const p = split ? await platformBinary(platform, artifact) : fileURLToPath(new URL('../' + artifact.path, import.meta.url));
      const { digest } = await import('@rho-workspace/plugin-contracts');
      const bytes = await fs.readFile(p).catch(() => undefined);
      requireThat(bytes && digest(bytes) === artifact.sha256, 'condition', 'Installed Core artifact digest failed verification.');
      bundled = p;
    }
  }
  const selection = rscript ?? process.env.RHO_RSCRIPT;
  let selectedRscript: string;
  try { selectedRscript = await executable('Rscript', selection); }
  catch (e) {
    if (!(e instanceof Fault && e.kind === 'unavailable')) throw e;
    // The service and document APIs remain usable without scientific R. The
    // selected action probe reports unknown; it must not start a Host.
    selectedRscript = selection ? path.resolve(selection) : await registeredRscript() ?? 'Rscript';
  }
  // Core is optional for native Agent work. An explicitly selected or bundled
  // artifact must still be valid; absence from PATH does not block the workspace.
  const chosen = core ?? process.env.RHO_CORE_BINARY ?? bundled;
  let coreBinary: string | undefined;
  try { coreBinary = await executable('rho-core', chosen); }
  catch (e) {
    if (!(e instanceof Fault && e.kind === 'unavailable')) throw e;
    if (!chosen) return { coreBinary: undefined, rscript: selectedRscript };
    requireThat(false, 'unavailable', 'The Core binary is unavailable. Install Rho with optional dependencies or select it with --core ABSOLUTE_PATH or RHO_CORE_BINARY.', { executable: 'rho-core', remedy: '--core, RHO_CORE_BINARY or the matching platform package' });
  }
  return { coreBinary, rscript: selectedRscript };
}
