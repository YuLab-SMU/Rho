import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Fault, requireThat } from '@rho-workspace/plugin-contracts';
import type { SourceSpec } from '../local-mcp.js';

const key = crypto.randomBytes(32);
const changed = 'MCP configuration changed. Refresh the server list and retry.';
function version(spec: SourceSpec, text?: string) {
  // Avoid publishing a reusable digest of secrets in the browser inventory.
  return crypto.createHmac('sha256', key).update(JSON.stringify([spec.filePath, text])).digest('hex');
}

export async function readConfig(spec: SourceSpec, maxBytes: number) {
  const file = spec.filePath;
  try {
    if (spec.projectRoot && spec.format !== 'claude-project-json' && path.dirname(file) !== spec.projectRoot) {
      const parent = await fs.lstat(path.dirname(file));
      requireThat(parent.isDirectory(), 'invalid', 'The project configuration directory must not be a link.');
    }
    const stat = await fs.lstat(file);
    requireThat(stat.isFile(), 'invalid', 'The configuration must be a regular file, not a link.');
    requireThat(stat.size <= maxBytes, 'limit', 'The configuration file exceeds the byte limit.');
    const bytes = await fs.readFile(file);
    requireThat(bytes.length <= maxBytes, 'limit', 'The configuration file exceeds the byte limit.');
    const text = bytes.toString('utf8');
    requireThat(bytes.equals(Buffer.from(text)), 'invalid', 'The configuration must be valid UTF-8.');
    return { exists: true, text, version: version(spec, text), mode: stat.mode & 0o777 };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false, text: '', version: version(spec), mode: 0o600 };
    throw error;
  }
}

export type Config = Awaited<ReturnType<typeof readConfig>>;
export function checkVersion(current: Config, expected?: string) {
  requireThat(expected === undefined || expected === current.version, 'conflict', changed);
}

export async function commitConfig(spec: SourceSpec, current: Config, content: string, maxBytes: number) {
  requireThat(Buffer.byteLength(content) <= maxBytes, 'limit', 'The updated configuration would exceed the byte limit.');
  if (content === current.text) return;
  const file = spec.filePath;
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.rho-tmp-' + crypto.randomUUID();
  try {
    await fs.writeFile(tmp, content, { flag: 'wx', mode: current.mode & 0o600 });
    const latest = await readConfig(spec, maxBytes);
    checkVersion(latest, current.version);
    if (current.exists) await fs.rename(tmp, file);
    else await fs.link(tmp, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Fault('conflict', changed);
    throw error;
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
