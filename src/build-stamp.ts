import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface BuildStamp {
  version: string;
  buildId: string;
  builtAtMs: number;
}

export interface ServiceBuildFreshness {
  staleBuild: boolean;
  runningVersion?: string;
  currentVersion: string;
  runningBuildId?: string;
  currentBuildId: string;
  startedAt?: string;
  warning?: string;
}

const packageRoot = () => path.resolve(fileURLToPath(new URL('..', import.meta.url)));

const stampFiles = [
  'package.json',
  'dist/server.js',
  'dist/cli.js',
  'dist/contracts/contract.generated.js',
  'dist/web/composition.json',
];

let cachedProcessStamp: BuildStamp | null = null;

// Computes a deterministic fingerprint of the Rho package files on disk right now.
// Hashing ~1 MB of JS/JSON takes <3 ms and detects rebuilt `dist/` or upgraded npm
// packages even when the semver string did not change.
export async function currentBuildStamp(root = packageRoot()): Promise<BuildStamp> {
  const pkgPath = path.join(root, 'package.json');
  const pkgRaw = await fs.readFile(pkgPath, 'utf8').catch(() => '{}');
  let version = '0.0.0';
  try {
    const parsed = JSON.parse(pkgRaw) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version) version = parsed.version;
  } catch { /* keep fallback */ }

  const hash = createHash('sha256');
  hash.update(version + '\0');
  let builtAtMs = 0;
  for (const rel of stampFiles) {
    const full = path.join(root, rel);
    const stat = await fs.stat(full).catch(() => null);
    if (!stat || !stat.isFile()) continue;
    if (rel !== 'package.json' && stat.mtimeMs > builtAtMs) builtAtMs = stat.mtimeMs;
    const bytes = await fs.readFile(full).catch(() => null);
    if (!bytes) continue;
    hash.update(rel + '\0');
    hash.update(bytes);
    hash.update('\0');
  }
  return { version, buildId: hash.digest('hex').slice(0, 16), builtAtMs };
}

// Captures the build stamp once per running service process so it reflects what was loaded in memory.
export async function processBuildStamp(): Promise<BuildStamp> {
  if (!cachedProcessStamp) cachedProcessStamp = await currentBuildStamp();
  return cachedProcessStamp;
}

export async function checkServiceBuildFreshness(
  stateDirectory: string,
  conn?: { pid?: unknown; version?: unknown; buildId?: unknown; startedAt?: unknown } | null,
  lock?: { pid?: number; startedAt?: string } | null,
  root = packageRoot(),
): Promise<ServiceBuildFreshness> {
  const current = await currentBuildStamp(root);
  const runningVersion = typeof conn?.version === 'string' ? conn.version : undefined;
  const runningBuildId = typeof conn?.buildId === 'string' ? conn.buildId : undefined;
  const startedAt = typeof conn?.startedAt === 'string'
    ? conn.startedAt
    : (typeof lock?.startedAt === 'string' ? lock.startedAt : undefined);

  let staleBuild = false;
  if (runningBuildId) {
    staleBuild = runningBuildId !== current.buildId;
  } else if (startedAt && current.builtAtMs > 0) {
    const startedMs = Date.parse(startedAt);
    if (Number.isFinite(startedMs) && startedMs + 1000 < current.builtAtMs) {
      staleBuild = true;
    }
  }

  const pid = typeof conn?.pid === 'number' ? conn.pid : (typeof lock?.pid === 'number' ? lock.pid : undefined);
  const cmd = process.platform === 'win32' ? 'rho.cmd' : 'rho';
  const state = path.resolve(stateDirectory);
  const warning = staleBuild
    ? `Running Rho service${pid ? ` (pid ${pid}` : ' ('}${startedAt ? `${pid ? ', ' : ''}started ${startedAt}` : ''}) is serving an older build (${runningBuildId ?? runningVersion ?? 'pre-stamp'} != disk ${current.buildId}). Restart Rho (${cmd} --stop --state-dir "${state}" && ${cmd} --background --state-dir "${state}") to load current code.`
    : undefined;

  return {
    staleBuild,
    ...(runningVersion ? { runningVersion } : {}),
    currentVersion: current.version,
    ...(runningBuildId ? { runningBuildId } : {}),
    currentBuildId: current.buildId,
    ...(startedAt ? { startedAt } : {}),
    ...(warning ? { warning } : {}),
  };
}
