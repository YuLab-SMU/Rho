import * as fs from 'node:fs/promises';
import path from 'node:path';
import { foundationPaths, packageIdentity, readFoundationJson, writeFoundationJson, type FoundationPaths } from './foundation.js';

export type InstallMode = 'global-npm' | 'local-prefix' | 'source-checkout';

export interface InstallTarget {
  mode: InstallMode;
  prefix: string | null;
  packageName: string;
  packageRoot: string | null;
}

export interface CachedUpdateRecord {
  schemaVersion: 1;
  checkedAt: string;
  packageName: string;
  latestVersion: string;
  registryUrl: string;
}

export interface CachedUpdateStatus {
  checkedAt: string;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  fresh: boolean;
  registryUrl: string;
  source: 'cache';
}

export interface UpdateCheckResult {
  status: 'checked' | 'cached' | 'disabled' | 'unknown';
  checkedAt: string;
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  install: InstallTarget;
  registryUrl: string;
  recommendedCommand: string | null;
  error?: string;
}

export const defaultUpdateCheckLimits = {
  ttlMs: 6 * 60 * 60 * 1000,
  timeoutMs: 2500,
  maxResponseBytes: 256 * 1024,
} as const;

const parseSemver = (raw: string): { major: number; minor: number; patch: number; pre: string[] } | null => {
  const clean = raw.trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(clean);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split('.') : [],
  };
};

// Returns 1 if a > b, -1 if a < b, 0 if equal (or unparseable fallback lexical compare).
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a === b ? 0 : a > b ? 1 : -1;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  if (!pa.pre.length && !pb.pre.length) return 0;
  if (!pa.pre.length) return 1;
  if (!pb.pre.length) return -1;
  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i++) {
    const x = pa.pre[i], y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x) ? Number(x) : null;
    const ny = /^\d+$/.test(y) ? Number(y) : null;
    if (nx !== null && ny !== null) return nx > ny ? 1 : -1;
    if (nx !== null) return -1;
    if (ny !== null) return 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

export function detectInstallTarget(
  packageRoot: string | null,
  packageName = '@rho-workspace/rho',
  platform: NodeJS.Platform = process.platform,
): InstallTarget {
  if (!packageRoot) {
    return { mode: 'source-checkout', prefix: null, packageName, packageRoot: null };
  }
  const p = platform === 'win32' ? path.win32 : path.posix;
  const resolved = p.resolve(packageRoot);
  const pkgSegments = packageName.split('/');
  const globalSuffix = p.join('lib', 'node_modules', ...pkgSegments);
  const directSuffix = p.join('node_modules', ...pkgSegments);
  const endsWithSegment = (full: string, suffix: string) =>
    full.endsWith(p.sep + suffix) ? full.slice(0, -(suffix.length + 1)) || p.sep : null;

  const globalPrefix = endsWithSegment(resolved, globalSuffix);
  if (globalPrefix) {
    return { mode: 'global-npm', prefix: globalPrefix, packageName, packageRoot: resolved };
  }
  const directPrefix = endsWithSegment(resolved, directSuffix);
  if (directPrefix) {
    const envPrefix = process.env.npm_config_prefix ? p.resolve(process.env.npm_config_prefix) : null;
    const isGlobal = platform === 'win32' || (envPrefix !== null && p.resolve(directPrefix) === envPrefix);
    return { mode: isGlobal ? 'global-npm' : 'local-prefix', prefix: directPrefix, packageName, packageRoot: resolved };
  }
  return { mode: 'source-checkout', prefix: null, packageName, packageRoot: resolved };
}

export function recommendedUpgradeCommand(install: InstallTarget, platform: NodeJS.Platform = process.platform): string {
  const cmd = platform === 'win32' ? 'rho.cmd' : 'rho';
  if (install.mode === 'source-checkout') {
    return `git pull && npm run build && ${cmd} doctor --refresh-skills && ${cmd} restart --if-stale`;
  }
  return `${cmd} upgrade --apply --restart`;
}

export function updateCheckCachePath(paths: Pick<FoundationPaths, 'cache'> = foundationPaths()): string {
  return path.join(paths.cache, 'update-check.json');
}

export function configuredRegistryUrl(override?: string): string {
  const raw = override
    ?? process.env.RHO_UPDATE_REGISTRY_URL
    ?? process.env.npm_config_registry
    ?? 'https://registry.npmjs.org';
  return raw.replace(/\/+$/, '');
}

function effectiveTtlMs(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) return override;
  const fromEnv = Number(process.env.RHO_UPDATE_CHECK_TTL_MS);
  if (Number.isFinite(fromEnv) && fromEnv >= 0) return fromEnv;
  return defaultUpdateCheckLimits.ttlMs;
}

// Strictly local, zero-network read of the last update check cache.
export async function readCachedUpdate(
  paths: Pick<FoundationPaths, 'cache'> = foundationPaths(),
  currentVersion?: string,
  ttlMs?: number,
): Promise<CachedUpdateStatus | null> {
  if (process.env.RHO_NO_UPDATE_CHECK === '1') return null;
  const record = await readFoundationJson<CachedUpdateRecord | null>(updateCheckCachePath(paths), null);
  if (!record || typeof record.latestVersion !== 'string' || !record.latestVersion || typeof record.checkedAt !== 'string') {
    return null;
  }
  const activeVersion = currentVersion ?? (await packageIdentity())?.version ?? '0.0.0';
  const checkedMs = Date.parse(record.checkedAt);
  const fresh = Number.isFinite(checkedMs) && Date.now() - checkedMs <= effectiveTtlMs(ttlMs);
  return {
    checkedAt: record.checkedAt,
    currentVersion: activeVersion,
    latestVersion: record.latestVersion,
    updateAvailable: compareSemver(record.latestVersion, activeVersion) > 0,
    fresh,
    registryUrl: typeof record.registryUrl === 'string' && record.registryUrl ? record.registryUrl : configuredRegistryUrl(),
    source: 'cache',
  };
}

export async function writeCachedUpdate(
  paths: Pick<FoundationPaths, 'cache'>,
  record: CachedUpdateRecord,
): Promise<void> {
  try {
    await fs.mkdir(paths.cache, { recursive: true, mode: 0o700 });
    await writeFoundationJson(updateCheckCachePath(paths), record);
  } catch { /* cache is best-effort and never fails a command */ }
}

export function normalizeUpgradeSpec(rawPackage: string | undefined, defaultName = '@rho-workspace/rho'): string {
  const chosen = (rawPackage?.trim() || defaultName);
  // Respect explicit version/tag/URL/tarball/path specs; append @latest to bare package names.
  if (/^(?:https?:|file:|git\+|github:|\/|\.\.?\/)/.test(chosen) || chosen.endsWith('.tgz')) return chosen;
  const slash = chosen.startsWith('@') ? chosen.indexOf('/') : -1;
  const at = chosen.indexOf('@', slash + 1);
  return at > 0 ? chosen : `${chosen}@latest`;
}

export async function checkForRhoUpdate(options: {
  paths?: FoundationPaths;
  force?: boolean;
  timeoutMs?: number;
  ttlMs?: number;
  registryUrl?: string;
  fetchImpl?: typeof fetch;
} = {}): Promise<UpdateCheckResult> {
  const paths = options.paths ?? foundationPaths();
  const identity = await packageIdentity();
  const currentVersion = identity?.version ?? '0.0.0';
  const packageName = identity?.name ?? '@rho-workspace/rho';
  const install = detectInstallTarget(identity?.root ?? null, packageName, paths.platform);
  const registryUrl = configuredRegistryUrl(options.registryUrl);
  const nowIso = new Date().toISOString();

  if (process.env.RHO_NO_UPDATE_CHECK === '1') {
    return {
      status: 'disabled',
      checkedAt: nowIso,
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      install,
      registryUrl,
      recommendedCommand: null,
    };
  }

  if (!options.force) {
    const cached = await readCachedUpdate(paths, currentVersion, options.ttlMs);
    if (cached && cached.fresh && cached.registryUrl === registryUrl) {
      return {
        status: 'cached',
        checkedAt: cached.checkedAt,
        currentVersion,
        latestVersion: cached.latestVersion,
        updateAvailable: cached.updateAvailable,
        install,
        registryUrl: cached.registryUrl,
        recommendedCommand: cached.updateAvailable ? recommendedUpgradeCommand(install, paths.platform) : null,
      };
    }
  }

  const encodedName = packageName.split('/').map(encodeURIComponent).join('/');
  const endpoint = `${registryUrl}/${encodedName}/latest`;
  const timeoutMs = options.timeoutMs ?? defaultUpdateCheckLimits.timeoutMs;
  const fetcher = options.fetchImpl ?? fetch;

  try {
    const res = await fetcher(endpoint, {
      headers: { accept: 'application/vnd.npm.install-v1+json, application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return {
        status: 'unknown',
        checkedAt: nowIso,
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        install,
        registryUrl,
        recommendedCommand: null,
        error: `Registry returned HTTP ${res.status}.`,
      };
    }
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > defaultUpdateCheckLimits.maxResponseBytes) {
      return {
        status: 'unknown',
        checkedAt: nowIso,
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        install,
        registryUrl,
        recommendedCommand: null,
        error: 'Registry reply exceeded response byte limit.',
      };
    }
    const parsed = JSON.parse(text) as { version?: unknown };
    if (typeof parsed?.version !== 'string' || !parsed.version.trim()) {
      return {
        status: 'unknown',
        checkedAt: nowIso,
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        install,
        registryUrl,
        recommendedCommand: null,
        error: 'Registry reply had no version field.',
      };
    }
    const latestVersion = parsed.version.trim();
    const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
    await writeCachedUpdate(paths, {
      schemaVersion: 1,
      checkedAt: nowIso,
      packageName,
      latestVersion,
      registryUrl,
    });
    return {
      status: 'checked',
      checkedAt: nowIso,
      currentVersion,
      latestVersion,
      updateAvailable,
      install,
      registryUrl,
      recommendedCommand: updateAvailable ? recommendedUpgradeCommand(install, paths.platform) : null,
    };
  } catch (error) {
    return {
      status: 'unknown',
      checkedAt: nowIso,
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      install,
      registryUrl,
      recommendedCommand: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
