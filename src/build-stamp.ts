import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type ServiceOrigin = 'desktop-app' | 'source-checkout' | 'global-npm' | 'local-package';

export interface BuildStamp {
  version: string;
  buildId: string;
  builtAtMs: number;
  origin: ServiceOrigin;
  packageRoot: string;
  gitCommit: string | null;
  pluginsCommit: string | null;
  plugins: Record<string, string>;
}

export interface ServiceBuildFreshness {
  staleBuild: boolean;
  originMismatch: boolean;
  runningVersion?: string;
  currentVersion: string;
  runningBuildId?: string;
  currentBuildId: string;
  runningGitCommit?: string | null;
  currentGitCommit: string | null;
  runningPluginsCommit?: string | null;
  currentPluginsCommit: string | null;
  runningOrigin?: ServiceOrigin;
  currentOrigin: ServiceOrigin;
  runningPackageRoot?: string;
  currentPackageRoot: string;
  runningPid?: number;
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

async function detectOrigin(root: string): Promise<ServiceOrigin> {
  const normalized = root.replace(/\\/g, '/');
  if (/\.app\/Contents\/Resources\/service\b/i.test(normalized) || /\/resources\/service\/node_modules\/@rho-workspace\/rho\b/i.test(normalized)) {
    return 'desktop-app';
  }
  const hasSourceServer = await fs.stat(path.join(root, 'src', 'server.ts')).then(s => s.isFile(), () => false);
  const hasGit = await fs.stat(path.join(root, '.git')).then(() => true, () => false);
  if (hasSourceServer || hasGit) return 'source-checkout';
  if (/\/(?:lib\/node_modules|\.npm-global\/lib\/node_modules|npm\/node_modules)\/@rho-workspace\/rho\b/i.test(normalized)) {
    return 'global-npm';
  }
  return 'local-package';
}

async function readBuildInfo(root: string): Promise<{ gitCommit: string | null; pluginsCommit: string | null; plugins: Record<string, string>; serviceSha256?: string }> {
  const raw = await fs.readFile(path.join(root, 'dist', 'build-info.json'), 'utf8').catch(() => null);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { gitCommit?: unknown; pluginsCommit?: unknown; plugins?: unknown; serviceSha256?: unknown };
      const serviceSha256 = typeof parsed.serviceSha256 === 'string' && /^[a-f0-9]{64}$/.test(parsed.serviceSha256) ? parsed.serviceSha256 : undefined;
      const gitCommit = typeof parsed.gitCommit === 'string' && /^[a-f0-9]{7,40}$/.test(parsed.gitCommit) ? parsed.gitCommit : null;
      const pluginsCommit = typeof parsed.pluginsCommit === 'string' && /^[a-f0-9]{7,40}$/.test(parsed.pluginsCommit) ? parsed.pluginsCommit : null;
      const plugins: Record<string, string> = {};
      if (parsed.plugins && typeof parsed.plugins === 'object' && !Array.isArray(parsed.plugins)) {
        for (const [k, v] of Object.entries(parsed.plugins as Record<string, unknown>)) {
          if (typeof v === 'string' && v) plugins[k] = v;
        }
      }
      return { gitCommit, pluginsCommit, plugins, serviceSha256 };
    } catch { /* fall through */ }
  }
  const invRaw = await fs.readFile(path.join(root, 'dist', 'plugin-inventory.json'), 'utf8').catch(() => null);
  const plugins: Record<string, string> = {};
  if (invRaw) {
    try {
      const inv = JSON.parse(invRaw) as { plugins?: Array<{ id?: unknown; packageVersion?: unknown; version?: unknown }> };
      for (const p of inv.plugins ?? []) {
        if (typeof p?.id === 'string') {
          const v = typeof p.packageVersion === 'string' ? p.packageVersion : (typeof p.version === 'string' ? p.version : '');
          if (v) plugins[p.id] = v;
        }
      }
    } catch { /* ignore */ }
  }
  return { gitCommit: null, pluginsCommit: null, plugins };
}

function inferOriginFromProcess(processPath: unknown): ServiceOrigin | undefined {
  if (typeof processPath !== 'string' || !processPath) return undefined;
  const normalized = processPath.replace(/\\/g, '/');
  if (/\.app\/Contents\/Resources\/service\b/i.test(normalized) || /\/resources\/service\/bin\/node\b/i.test(normalized)) {
    return 'desktop-app';
  }
  return undefined;
}

// Computes a deterministic fingerprint of the Rho package files on disk right now.
// Hashing ~1 MB of JS/JSON takes <3 ms and detects rebuilt `dist/` or upgraded npm
// packages even when the semver string did not change.
export async function currentBuildStamp(root = packageRoot()): Promise<BuildStamp> {
  const resolvedRoot = path.resolve(root);
  const pkgPath = path.join(resolvedRoot, 'package.json');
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
    const full = path.join(resolvedRoot, rel);
    const stat = await fs.stat(full).catch(() => null);
    if (!stat || !stat.isFile()) continue;
    if (rel !== 'package.json' && stat.mtimeMs > builtAtMs) builtAtMs = stat.mtimeMs;
    const bytes = await fs.readFile(full).catch(() => null);
    if (!bytes) continue;
    hash.update(rel + '\0');
    hash.update(bytes);
    hash.update('\0');
  }
  const [origin, info] = await Promise.all([detectOrigin(resolvedRoot), readBuildInfo(resolvedRoot)]);
  if (info.serviceSha256) hash.update('service\0' + info.serviceSha256 + '\0');
  return {
    version,
    buildId: hash.digest('hex').slice(0, 16),
    builtAtMs,
    origin,
    packageRoot: resolvedRoot,
    gitCommit: info.gitCommit,
    pluginsCommit: info.pluginsCommit,
    plugins: info.plugins,
  };
}

// Captures the build stamp once per running service process so it reflects what was loaded in memory.
export async function processBuildStamp(): Promise<BuildStamp> {
  if (!cachedProcessStamp) cachedProcessStamp = await currentBuildStamp();
  return cachedProcessStamp;
}

export async function checkServiceBuildFreshness(
  stateDirectory: string,
  conn?: {
    pid?: unknown;
    version?: unknown;
    buildId?: unknown;
    gitCommit?: unknown;
    pluginsCommit?: unknown;
    origin?: unknown;
    packageRoot?: unknown;
    startedAt?: unknown;
  } | null,
  lock?: { pid?: number; startedAt?: string; process?: string } | null,
  root = packageRoot(),
): Promise<ServiceBuildFreshness> {
  const current = await currentBuildStamp(root);
  const runningVersion = typeof conn?.version === 'string' ? conn.version : undefined;
  const runningBuildId = typeof conn?.buildId === 'string' ? conn.buildId : undefined;
  const runningGitCommit = typeof conn?.gitCommit === 'string' ? conn.gitCommit : null;
  const runningPluginsCommit = typeof conn?.pluginsCommit === 'string' ? conn.pluginsCommit : null;
  const validOrigin = (v: unknown): ServiceOrigin | undefined =>
    v === 'desktop-app' || v === 'source-checkout' || v === 'global-npm' || v === 'local-package' ? v : undefined;
  const runningOrigin = validOrigin(conn?.origin) ?? inferOriginFromProcess(lock?.process);
  const runningPackageRoot = typeof conn?.packageRoot === 'string' ? conn.packageRoot : undefined;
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
  const originMismatch = Boolean(
    (runningOrigin && runningOrigin !== current.origin)
    || (runningPackageRoot && path.resolve(runningPackageRoot) !== path.resolve(current.packageRoot)),
  );

  const pid = typeof conn?.pid === 'number' ? conn.pid : (typeof lock?.pid === 'number' ? lock.pid : undefined);
  const cmd = process.platform === 'win32' ? 'rho.cmd' : 'rho';
  const state = path.resolve(stateDirectory);
  const runningTag = [
    runningOrigin,
    runningBuildId ?? runningVersion ?? 'pre-stamp',
    runningGitCommit ? `@${runningGitCommit}` : null,
  ].filter(Boolean).join(' ');
  const currentTag = [
    current.origin,
    current.buildId,
    current.gitCommit ? `@${current.gitCommit}` : null,
  ].filter(Boolean).join(' ');

  const warning = staleBuild || originMismatch
    ? `Running Rho service${pid ? ` (pid ${pid}` : ' ('}${startedAt ? `${pid ? ', ' : ''}started ${startedAt}` : ''}) is serving ${originMismatch ? 'a different installation' : 'an older build'} (${runningTag} != current ${currentTag}). Restart Rho (${cmd} restart --if-stale --state-dir "${state}") or start an isolated test service (--state-dir + RHO_RUNNING_DIR) to run current code.`
    : undefined;

  return {
    staleBuild,
    originMismatch,
    ...(runningVersion ? { runningVersion } : {}),
    currentVersion: current.version,
    ...(runningBuildId ? { runningBuildId } : {}),
    currentBuildId: current.buildId,
    ...(runningGitCommit ? { runningGitCommit } : {}),
    currentGitCommit: current.gitCommit,
    ...(runningPluginsCommit ? { runningPluginsCommit } : {}),
    currentPluginsCommit: current.pluginsCommit,
    ...(runningOrigin ? { runningOrigin } : {}),
    currentOrigin: current.origin,
    ...(runningPackageRoot ? { runningPackageRoot } : {}),
    currentPackageRoot: current.packageRoot,
    ...(pid !== undefined ? { runningPid: pid } : {}),
    ...(startedAt ? { startedAt } : {}),
    ...(warning ? { warning } : {}),
  };
}
