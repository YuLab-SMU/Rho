import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { inspectKernelLeases, kernelLimits, stopDetachedKernelLease, type KernelLeaseSummary } from '@rho-workspace/plugin-kernel';
import { isTrustedCoreShortSocket, resolveCoreUnixSocket, trustedCoreRuntimeDirs } from './bridge.js';
import { checkServiceBuildFreshness } from './build-stamp.js';
import {
  foundationPaths,
  listFoundationProcesses,
  readFoundationJson,
  type FoundationPaths
} from './foundation.js';
import { running } from './running.js';

import type {
  PruneAction, PruneReport, RhoProcessEntry, RhoProcessReport, RhoProcessRole, StaleRecordEntry
} from './browser-management-types.js';
export type {
  PruneAction, PruneReport, RhoProcessEntry, RhoProcessHealth, RhoProcessReport, RhoProcessRole, StaleRecordEntry,
} from './browser-management-types.js';

export interface OsProcessInfo {
  pid: number;
  ppid: number;
  startedAtMs: number | null;
  command: string;
}

const DEFAULT_IDLE_DETACH_MS = kernelLimits.idleDetachMs;
const START_TIME_TOLERANCE_MS = 180_000;

export function isPidAlive(pid: number | null | undefined): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    if (process.platform === 'linux') {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      if (/\)\s+Z(?:\s|$)/.test(stat)) return false;
    }
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

export function isEphemeralStatePath(stateDir: string): boolean {
  const resolved = path.resolve(stateDir);
  const tmp = path.resolve(os.tmpdir());
  const normalized = resolved.split(path.sep).join('/');
  if (resolved === tmp || resolved.startsWith(tmp + path.sep)) return true;
  if (normalized.startsWith('/tmp/') || normalized.startsWith('/private/tmp/')) return true;
  if (/\/\.scratch(?:\/|$)/.test(normalized)) return true;
  return false;
}

function execText(file: string, args: string[], timeout = 3000, env?: NodeJS.ProcessEnv): Promise<{ ok: boolean; stdout: string }> {
  return new Promise(resolve => {
    execFile(file, args, { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env }, (error, stdout) => {
      if (error) resolve({ ok: false, stdout: '' });
      else resolve({ ok: true, stdout: String(stdout ?? '') });
    });
  });
}

function parseWindowsCreationDate(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value) return null;
  const msMatch = value.match(/\/Date\((\d+)/);
  if (msMatch) return Number(msMatch[1]);
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function readOsProcesses(): Promise<{ available: boolean; processes: OsProcessInfo[] }> {
  if (process.platform === 'win32') {
    const ps = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const cmd = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json -Compress';
    const res = await execText(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', cmd], 4500);
    if (!res.ok || !res.stdout.trim()) return { available: false, processes: [] };
    try {
      const parsed = JSON.parse(res.stdout.trim());
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      const processes: OsProcessInfo[] = [];
      for (const row of rows) {
        if (!row || !Number.isInteger(row.ProcessId)) continue;
        processes.push({
          pid: row.ProcessId,
          ppid: Number.isInteger(row.ParentProcessId) ? row.ParentProcessId : 0,
          startedAtMs: parseWindowsCreationDate(row.CreationDate),
          command: typeof row.CommandLine === 'string' ? row.CommandLine : '',
        });
      }
      return { available: true, processes };
    } catch {
      return { available: false, processes: [] };
    }
  }

  const cEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' };
  const primary = await execText('ps', ['-wwaxo', 'pid=,ppid=,lstart=,command='], 3000, cEnv);
  if (primary.ok && primary.stdout.trim()) {
    const processes: OsProcessInfo[] = [];
    for (const line of primary.stdout.split(/\r?\n/)) {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/);
      if (!m) continue;
      const parsed = Date.parse(m[3]!);
      processes.push({
        pid: Number(m[1]),
        ppid: Number(m[2]),
        startedAtMs: Number.isFinite(parsed) ? parsed : null,
        command: m[4] ?? '',
      });
    }
    if (processes.length > 0) return { available: true, processes };
  }

  const fallback = await execText('ps', ['-axo', 'pid=,ppid=,command='], 3000, cEnv);
  if (!fallback.ok || !fallback.stdout.trim()) return { available: false, processes: [] };
  const processes: OsProcessInfo[] = [];
  for (const line of fallback.stdout.split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (!m) continue;
    processes.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      startedAtMs: null,
      command: m[3] ?? '',
    });
  }
  return { available: processes.length > 0, processes };
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function extractFlagValue(command: string, flag: string): string | undefined {
  const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const quoted = command.match(new RegExp(`${escaped}(?:=|\\s+)(?:"([^"]+)"|'([^']+)')`));
  if (quoted) return quoted[1] ?? quoted[2];
  const untilFlag = command.match(new RegExp(`${escaped}(?:=|\\s+)(.+?)(?=\\s+--[a-zA-Z]|$)`));
  if (untilFlag) return untilFlag[1]!.trim();
  const bare = command.match(new RegExp(`${escaped}(?:=|\\s+)(\\S+)`));
  return bare?.[1];
}

const NON_SERVICE_SUBCOMMANDS = new Set([
  'ps', 'status', 'stop', 'restart', 'install', 'uninstall', 'versions', 'upgrade', 'migrate',
  'paths', 'doctor', 'profile', 'config', 'cache', 'logs', 'host', 'service', 'plugin',
  'connect', 'open', 'remove', 'tool', 'graph', 'capture',
]);

const NON_SERVICE_FLAGS = [
  '--mcp', '--acp', '--status', '--stop', '--version', '--help', '-h',
  '--verify-evidence', '--pair', '--grant', '--install-skill',
];

export interface ClassifiedOsProcess {
  role: RhoProcessRole;
  projectRoot?: string;
  stateDir?: string;
  leaseFile?: string;
  sessionId?: string;
  language?: 'r' | 'python';
}

export function classifyOsCommand(command: string): ClassifiedOsProcess | null {
  if (!command) return null;

  // 1. Kernel supervisor: node .../plugins/kernel/runners/supervisor.mjs <cfgPath>
  const supMatch = command.match(/(?:^|[\\/"'\s])(?:plugins[\\/]kernel[\\/]runners[\\/])?supervisor\.mjs["']?\s+(.+)$/);
  if (supMatch && /plugins[\\/]kernel[\\/]runners[\\/]supervisor\.mjs/.test(command)) {
    const cfgPath = unquote(supMatch[1]!);
    const leaseFile = cfgPath.replace(/\.cfg\.json$/, '.json');
    const sessionId = path.basename(leaseFile, '.json');
    const marker = leaseFile.match(/^(.*)[\\/]\.rho[\\/]plugins[\\/]kernel[\\/]leases[\\/]/);
    const projectRoot = marker?.[1];
    return {
      role: 'kernel-supervisor',
      ...(projectRoot ? { projectRoot } : {}),
      leaseFile,
      sessionId,
    };
  }

  // 2. Kernel runner: R --file=.../plugins/kernel/runners/runner.R --args <root> or python .../runner.py <root>
  const rRunnerMatch = command.match(/plugins[\\/]kernel[\\/]runners[\\/]runner\.R["']?\s+--args\s+(.+)$/);
  if (rRunnerMatch) {
    return {
      role: 'kernel-runner',
      language: 'r',
      projectRoot: unquote(rRunnerMatch[1]!),
    };
  }
  const pyRunnerMatch = command.match(/plugins[\\/]kernel[\\/]runners[\\/]runner\.py["']?\s+(.+)$/);
  if (pyRunnerMatch) {
    return {
      role: 'kernel-runner',
      language: 'python',
      projectRoot: unquote(pyRunnerMatch[1]!),
    };
  }

  // 3. Core Host: rho-core serve --project <root> ...
  if (/(?:^|[\\/"'\s])rho-core(?:\.exe)?["']?\s+serve(?:\s|$)/.test(command)) {
    const projectRoot = extractFlagValue(command, '--project');
    const stateDir = extractFlagValue(command, '--state-dir');
    return {
      role: 'core-host',
      ...(projectRoot ? { projectRoot } : {}),
      ...(stateDir ? { stateDir } : {}),
    };
  }

  // 4. Rho main service: node .../dist/cli.js [start ...]
  const cliMatch = command.match(/(?:^|\s)["']?([^"'\s]*[\\/]dist[\\/]cli\.js)["']?(?:\s+(.*))?$/);
  if (cliMatch) {
    // Ignore node test runners or tools that merely pass cli.js inside a larger script string.
    if (/(?:^|\s)--test(?:\s|$)|(?:^|\s)vitest(?:\s|$)|(?:^|\s)tsc(?:\s|$)/.test(command)) return null;
    const rest = (cliMatch[2] ?? '').trim();
    const tokens = rest ? rest.split(/\s+/) : [];
    const first = tokens[0];
    if (first && NON_SERVICE_SUBCOMMANDS.has(first)) return null;
    if (tokens.some(token => NON_SERVICE_FLAGS.includes(token))) return null;
    const stateDir = extractFlagValue(rest, '--state-dir');
    return {
      role: 'rho-service',
      ...(stateDir ? { stateDir } : {}),
    };
  }

  return null;
}

export function verifyProcessIdentity(
  record: { pid: number; kind: 'service' | 'worker' | 'helper'; role?: RhoProcessRole; startedAt: string; command: string },
  osByPid: Map<number, OsProcessInfo>,
  osAvailable: boolean,
): { alive: boolean; reused: boolean; osVerified: boolean; osProc?: OsProcessInfo } {
  if (!isPidAlive(record.pid)) return { alive: false, reused: false, osVerified: osAvailable };
  if (!osAvailable) return { alive: true, reused: false, osVerified: false };
  const osProc = osByPid.get(record.pid);
  if (!osProc) return { alive: false, reused: false, osVerified: true };

  const expectedRole: RhoProcessRole = record.role
    ?? (record.kind === 'service' ? 'rho-service' : record.kind === 'worker' ? 'kernel-supervisor' : 'core-host');
  const classified = classifyOsCommand(osProc.command);
  let cmdMatch = classified?.role === expectedRole;
  if (!cmdMatch && expectedRole === 'rho-service') {
    cmdMatch = /(?:dist[\\/]cli\.js|[\\/]rho(?:\.cmd)?(?:\s|$))/.test(osProc.command);
  }
  if (!cmdMatch && expectedRole === 'core-host') {
    cmdMatch = /rho-core|serve\s+--project/.test(osProc.command);
  }
  if (!cmdMatch) return { alive: false, reused: true, osVerified: true, osProc };

  if (osProc.startedAtMs !== null && record.startedAt) {
    const expectedMs = Date.parse(record.startedAt);
    if (Number.isFinite(expectedMs) && Math.abs(osProc.startedAtMs - expectedMs) > START_TIME_TOLERANCE_MS) {
      return { alive: false, reused: true, osVerified: true, osProc };
    }
  }
  return { alive: true, reused: false, osVerified: true, osProc };
}

async function realOrResolve(target: string): Promise<string> {
  return fs.realpath(target).catch(() => path.resolve(target));
}

async function dirExists(target: string): Promise<boolean> {
  return fs.stat(target).then(s => s.isDirectory(), () => false);
}

async function fileExists(target: string): Promise<boolean> {
  return fs.stat(target).then(s => s.isFile() || s.isSocket(), () => false);
}

async function probeUnixSocketRefused(socketPath: string): Promise<boolean> {
  if (process.platform === 'win32') return false;
  return new Promise(resolve => {
    let settled = false;
    const done = (refused: boolean) => {
      if (!settled) { settled = true; clearTimeout(timer); try { sock.destroy(); } catch {} resolve(refused); }
    };
    const sock = net.createConnection(socketPath);
    const timer = setTimeout(() => done(false), 400);
    sock.once('connect', () => done(false));
    sock.once('error', (err: NodeJS.ErrnoException) => {
      done(err.code === 'ECONNREFUSED' || err.code === 'ENOENT');
    });
  });
}

async function findOrphanSockets(liveSockets: Set<string>): Promise<string[]> {
  if (process.platform === 'win32') return [];
  const kernelDirs = [...new Set(['/tmp', os.tmpdir()].map(d => path.resolve(d)))];
  const seen = new Set<string>();
  const orphans: string[] = [];
  const nowMs = Date.now();
  for (const dir of kernelDirs) {
    const realDir = await realOrResolve(dir);
    if (seen.has(realDir)) continue;
    seen.add(realDir);
    const entries = await fs.readdir(dir).catch(() => [] as string[]);
    for (const name of entries) {
      if (!name.startsWith('rho-ks-') || !name.endsWith('.sock')) continue;
      const full = path.join(dir, name);
      const realFull = await realOrResolve(full);
      if (liveSockets.has(full) || liveSockets.has(realFull)) continue;
      const stat = await fs.lstat(full).catch(() => null);
      if (!stat || !stat.isSocket()) continue;
      if (nowMs - stat.mtimeMs < 10_000) continue;
      if (await probeUnixSocketRefused(full)) {
        orphans.push(full);
      }
    }
  }
  const coreSeen = new Set<string>();
  for (const dir of await trustedCoreRuntimeDirs()) {
    const realDir = await realOrResolve(dir);
    if (coreSeen.has(realDir)) continue;
    coreSeen.add(realDir);
    const entries = await fs.readdir(dir).catch(() => [] as string[]);
    for (const name of entries) {
      if (!/^h-[0-9a-f]{32}\.sock$/.test(name)) continue;
      const full = path.join(dir, name);
      const realFull = await realOrResolve(full);
      if (liveSockets.has(full) || liveSockets.has(realFull)) continue;
      const stat = await fs.lstat(full).catch(() => null);
      if (!stat || !stat.isSocket()) continue;
      if (nowMs - stat.mtimeMs < 10_000) continue;
      if (await probeUnixSocketRefused(full)) {
        orphans.push(full);
      }
    }
  }
  return orphans.sort();
}

export interface InspectProcessesOptions {
  scanOs?: boolean;
  scanOrphanSockets?: boolean;
  pathPrefix?: string;
  idleDetachMs?: number;
}

function matchesPrefix(candidate: string | undefined, prefix: string | undefined): boolean {
  if (!prefix) return true;
  if (!candidate) return false;
  const resolved = path.resolve(candidate);
  return resolved === prefix || resolved.startsWith(prefix + path.sep);
}

export async function inspectRhoProcesses(
  paths: FoundationPaths = foundationPaths(),
  options: InspectProcessesOptions = {},
): Promise<RhoProcessReport> {
  const scanOs = options.scanOs ?? (process.env.RHO_PS_NO_OS_SCAN !== '1');
  const scanOrphanSockets = options.scanOrphanSockets ?? !options.pathPrefix;
  const pathPrefix = options.pathPrefix ? await realOrResolve(options.pathPrefix) : undefined;
  const idleDetachMs = options.idleDetachMs ?? DEFAULT_IDLE_DETACH_MS;
  const nowMs = Date.now();

  const osSnap = scanOs ? await readOsProcesses() : { available: false, processes: [] };
  const osByPid = new Map<number, OsProcessInfo>();
  for (const proc of osSnap.processes) osByPid.set(proc.pid, proc);

  const staleRecords: StaleRecordEntry[] = [];
  const entriesByPid = new Map<number, RhoProcessEntry>();

  const addSource = (entry: RhoProcessEntry, src: 'registry' | 'running' | 'lease' | 'os') => {
    if (!entry.source.includes(src)) entry.source.push(src);
  };

  // 1. Collect all known state directories (default state, profiles, running notes, registry records).
  const knownStateDirs = new Map<string, { stateDir: string; profile?: string }>();
  const addStateDir = async (dir: string | undefined, profile?: string) => {
    if (!dir) return;
    const real = await realOrResolve(dir);
    if (!knownStateDirs.has(real)) knownStateDirs.set(real, { stateDir: path.resolve(dir), ...(profile ? { profile } : {}) });
    else if (profile && !knownStateDirs.get(real)!.profile) knownStateDirs.get(real)!.profile = profile;
  };
  await addStateDir(paths.state, 'default');
  const profilesFile = await readFoundationJson<Record<string, { state?: string }>>(path.join(paths.config, 'profiles.json'), {});
  for (const [name, p] of Object.entries(profilesFile)) await addStateDir(p?.state, name);
  const manifest = await readFoundationJson<{ profiles?: Record<string, { state?: string }> } | null>(paths.manifest, null);
  for (const [name, p] of Object.entries(manifest?.profiles ?? {})) await addStateDir(p?.state, name);

  // Check running notes directory (including dead notes for staleRecords).
  const runningDir = path.join(paths.runtime, 'running');
  for (const name of (await fs.readdir(runningDir).catch(() => [] as string[])).filter(n => n.endsWith('.json'))) {
    const file = path.join(runningDir, name);
    const note = await readFoundationJson<{ stateDirectory?: unknown; url?: unknown; pid?: unknown; profile?: unknown } | null>(file, null);
    if (!note || typeof note.stateDirectory !== 'string' || !Number.isInteger(note.pid)) {
      staleRecords.push({ kind: 'running', path: file, pid: null, reason: 'invalid' });
      continue;
    }
    const pid = note.pid as number;
    const check = verifyProcessIdentity({ pid, kind: 'service', role: 'rho-service', startedAt: '', command: 'node' }, osByPid, osSnap.available);
    if (!check.alive) {
      staleRecords.push({ kind: 'running', path: file, pid, reason: check.reused ? 'pid-reused' : 'exited' });
      continue;
    }
    await addStateDir(note.stateDirectory, typeof note.profile === 'string' ? note.profile : undefined);
    const existing = entriesByPid.get(pid);
    if (existing) {
      addSource(existing, 'running');
      existing.stateDir ??= path.resolve(note.stateDirectory);
      if (typeof note.url === 'string') existing.url ??= note.url;
      if (typeof note.profile === 'string') existing.profile ??= note.profile;
    } else {
      entriesByPid.set(pid, {
        pid,
        ppid: check.osProc?.ppid ?? null,
        role: 'rho-service',
        health: 'healthy',
        reason: 'Running.',
        source: ['running'],
        registered: false,
        osVerified: check.osVerified,
        stateDir: path.resolve(note.stateDirectory),
        ...(typeof note.url === 'string' ? { url: note.url } : {}),
        ...(typeof note.profile === 'string' ? { profile: note.profile } : {}),
        ...(check.osProc ? { command: check.osProc.command } : {}),
      });
    }
  }
  for (const note of await running(runningDir)) {
    await addStateDir(note.stateDirectory, note.profile);
  }

  // 2. Inspect registered FoundationProcessRecord files in <runtime>/processes/*.json.
  const processRecords = await listFoundationProcesses(paths);
  for (const rec of processRecords) {
    const recordFile = path.join(paths.runtime, 'processes', `${rec.pid}.json`);
    const check = verifyProcessIdentity(rec, osByPid, osSnap.available);
    if (!check.alive) {
      staleRecords.push({ kind: 'process', path: recordFile, pid: rec.pid, reason: check.reused ? 'pid-reused' : 'exited' });
      continue;
    }
    await addStateDir(rec.state, rec.profile);
    const role: RhoProcessRole = rec.role
      ?? (rec.kind === 'service' ? 'rho-service' : rec.kind === 'worker' ? 'kernel-supervisor' : 'core-host');
    const startedAt = rec.startedAt || (check.osProc?.startedAtMs ? new Date(check.osProc.startedAtMs).toISOString() : undefined);
    const existing = entriesByPid.get(rec.pid);
    if (existing) {
      addSource(existing, 'registry');
      existing.registered = true;
      existing.role = role;
      existing.osVerified = existing.osVerified || check.osVerified;
      existing.startedAt ??= startedAt;
      existing.stateDir ??= rec.state;
      existing.url ??= rec.endpoint;
      existing.profile ??= rec.profile;
      existing.projectRoot ??= rec.projectRoot;
      existing.sessionId ??= rec.sessionId;
      existing.language ??= rec.language;
      existing.buildId ??= rec.buildId;
      existing.leaseFile ??= rec.leaseFile;
      existing.socketPath ??= rec.socketPath;
      existing.childPid ??= rec.childPid ?? null;
      if (rec.ephemeral) existing.ephemeral = true;
      if (rec.detached && existing.detachedAt === undefined) existing.detachedAt = rec.startedAt;
    } else {
      entriesByPid.set(rec.pid, {
        pid: rec.pid,
        ppid: check.osProc?.ppid ?? rec.parentPid ?? null,
        ...(rec.childPid !== undefined ? { childPid: rec.childPid } : {}),
        role,
        health: 'healthy',
        reason: 'Running.',
        source: ['registry'],
        registered: true,
        osVerified: check.osVerified,
        ...(startedAt ? { startedAt } : {}),
        ...(rec.profile ? { profile: rec.profile } : {}),
        ...(rec.state ? { stateDir: rec.state } : {}),
        ...(rec.endpoint ? { url: rec.endpoint } : {}),
        ...(rec.projectRoot ? { projectRoot: rec.projectRoot } : {}),
        ...(rec.sessionId ? { sessionId: rec.sessionId } : {}),
        ...(rec.language ? { language: rec.language } : {}),
        ...(rec.buildId ? { buildId: rec.buildId } : {}),
        ...(rec.leaseFile ? { leaseFile: rec.leaseFile } : {}),
        ...(rec.socketPath ? { socketPath: rec.socketPath } : {}),
        ...(rec.ephemeral ? { ephemeral: true } : {}),
        ...(check.osProc ? { command: check.osProc.command } : {}),
      });
    }
  }

  // 3. Reconcile live OS Rho processes (catches unregistered services, legacy supervisors, orphan runners, core hosts).
  const osRunners: Array<{ proc: OsProcessInfo; info: ClassifiedOsProcess }> = [];
  const coreStateDirByPid = new Map<number, string>();
  if (osSnap.available) {
    for (const proc of osSnap.processes) {
      if (proc.pid === process.pid) continue;
      const info = classifyOsCommand(proc.command);
      if (!info) continue;
      if (pathPrefix) {
        const matchAny = matchesPrefix(info.projectRoot, pathPrefix)
          || matchesPrefix(info.stateDir, pathPrefix)
          || matchesPrefix(info.leaseFile, pathPrefix);
        if (!matchAny && !entriesByPid.has(proc.pid)) continue;
      }
      if (info.role === 'kernel-runner') {
        osRunners.push({ proc, info });
        continue;
      }
      if (info.role === 'core-host') {
        if (info.stateDir) coreStateDirByPid.set(proc.pid, path.resolve(info.stateDir));
      } else if (info.stateDir) {
        await addStateDir(info.stateDir);
      }
      const existing = entriesByPid.get(proc.pid);
      const osStartedAt = proc.startedAtMs ? new Date(proc.startedAtMs).toISOString() : undefined;
      if (existing) {
        addSource(existing, 'os');
        existing.osVerified = true;
        existing.ppid = proc.ppid;
        existing.command = proc.command;
        existing.startedAt ??= osStartedAt;
        if (info.role !== 'core-host') {
          existing.stateDir ??= info.stateDir ? path.resolve(info.stateDir) : undefined;
        }
        existing.projectRoot ??= info.projectRoot ? path.resolve(info.projectRoot) : undefined;
        existing.leaseFile ??= info.leaseFile ? path.resolve(info.leaseFile) : undefined;
        existing.sessionId ??= info.sessionId;
      } else {
        entriesByPid.set(proc.pid, {
          pid: proc.pid,
          ppid: proc.ppid,
          role: info.role,
          health: 'healthy',
          reason: 'Running.',
          source: ['os'],
          registered: false,
          osVerified: true,
          ...(osStartedAt ? { startedAt: osStartedAt } : {}),
          ...(info.role !== 'core-host' && info.stateDir ? { stateDir: path.resolve(info.stateDir) } : {}),
          ...(info.projectRoot ? { projectRoot: path.resolve(info.projectRoot) } : {}),
          ...(info.leaseFile ? { leaseFile: path.resolve(info.leaseFile) } : {}),
          ...(info.sessionId ? { sessionId: info.sessionId } : {}),
          command: proc.command,
        });
      }
    }
  }

  // 4. Read state directories' connection.json, service.lock, and registered projects.
  //    Track which projects are registered overall and which are served by a currently live Rho service.
  const registeredProjectRoots = new Set<string>();
  const liveServiceByProject = new Map<string, RhoProcessEntry[]>();
  const liveServiceByState = new Map<string, RhoProcessEntry>();

  for (const [realState, meta] of knownStateDirs) {
    const conn = await readFoundationJson<{ url?: unknown; pid?: unknown; version?: unknown; buildId?: unknown; startedAt?: unknown } | null>(path.join(meta.stateDir, 'connection.json'), null);
    const lock = await readFoundationJson<{ pid?: number; startedAt?: string } | null>(path.join(meta.stateDir, 'service.lock'), null);
    const pid = typeof lock?.pid === 'number' ? lock.pid : (typeof conn?.pid === 'number' ? conn.pid : null);
    let liveService: RhoProcessEntry | undefined;
    if (pid !== null) {
      const check = verifyProcessIdentity({ pid, kind: 'service', role: 'rho-service', startedAt: lock?.startedAt ?? (typeof conn?.startedAt === 'string' ? conn.startedAt : ''), command: 'node' }, osByPid, osSnap.available);
      if (check.alive) {
        liveService = entriesByPid.get(pid);
        if (!liveService) {
          liveService = {
            pid,
            ppid: check.osProc?.ppid ?? null,
            role: 'rho-service',
            health: 'healthy',
            reason: 'Running.',
            source: ['running'],
            registered: false,
            osVerified: check.osVerified,
            stateDir: meta.stateDir,
            ...(meta.profile ? { profile: meta.profile } : {}),
            ...(check.osProc ? { command: check.osProc.command } : {}),
          };
          entriesByPid.set(pid, liveService);
        }
        liveService.stateDir ??= meta.stateDir;
        liveService.profile ??= meta.profile;
        if (typeof conn?.url === 'string') liveService.url ??= conn.url;
        if (typeof conn?.buildId === 'string') liveService.buildId ??= conn.buildId;
        if (typeof conn?.startedAt === 'string') liveService.startedAt ??= conn.startedAt;
        else if (typeof lock?.startedAt === 'string') liveService.startedAt ??= lock.startedAt;

        const freshness = await checkServiceBuildFreshness(meta.stateDir, conn, lock);
        liveService.currentBuildId = freshness.currentBuildId;
        liveService.staleBuild = freshness.staleBuild;
        if (freshness.runningBuildId) liveService.buildId = freshness.runningBuildId;
        if (freshness.staleBuild) {
          liveService.health = 'stale-build';
          liveService.reason = freshness.warning ?? `Serving older build (${freshness.runningBuildId ?? 'pre-stamp'} != ${freshness.currentBuildId}).`;
        }
        liveServiceByState.set(realState, liveService);
      }
    }

    const projects = await readFoundationJson<Array<{ root?: string }>>(path.join(meta.stateDir, 'projects.json'), []);
    for (const proj of projects) {
      if (typeof proj?.root !== 'string' || !proj.root) continue;
      const realProj = await realOrResolve(proj.root);
      registeredProjectRoots.add(realProj);
      if (liveService) {
        const list = liveServiceByProject.get(realProj) ?? [];
        if (!list.includes(liveService)) list.push(liveService);
        liveServiceByProject.set(realProj, list);
      }
    }
  }

  // Evaluate any OS-discovered rho-service that had no known stateDir yet (e.g., started with default or deleted stateDir).
  for (const entry of entriesByPid.values()) {
    if (entry.role !== 'rho-service') continue;
    if (entry.stateDir && !(await dirExists(entry.stateDir))) {
      entry.health = 'orphaned';
      entry.reason = `Service state directory no longer exists on disk (${entry.stateDir}).`;
    } else if (entry.stateDir && entry.staleBuild === undefined) {
      const conn = await readFoundationJson<{ url?: unknown; pid?: unknown; version?: unknown; buildId?: unknown; startedAt?: unknown } | null>(path.join(entry.stateDir, 'connection.json'), null);
      const lock = await readFoundationJson<{ pid?: number; startedAt?: string } | null>(path.join(entry.stateDir, 'service.lock'), null);
      if (typeof conn?.url === 'string') entry.url ??= conn.url;
      const freshness = await checkServiceBuildFreshness(entry.stateDir, conn, lock);
      entry.currentBuildId = freshness.currentBuildId;
      entry.staleBuild = freshness.staleBuild;
      if (freshness.staleBuild) {
        entry.health = 'stale-build';
        entry.reason = freshness.warning ?? `Serving older build (${freshness.runningBuildId ?? 'pre-stamp'} != ${freshness.currentBuildId}).`;
      }
    }
  }

  // 5. Cold read-only scan of kernel leases across all registered projects AND any OS-discovered supervisor projects.
  const leaseProjectRoots = new Set<string>(registeredProjectRoots);
  for (const entry of entriesByPid.values()) {
    if (entry.role === 'kernel-supervisor' && entry.projectRoot) {
      leaseProjectRoots.add(await realOrResolve(entry.projectRoot));
    }
  }
  const leasesBySupervisorPid = new Map<number, KernelLeaseSummary>();
  for (const root of leaseProjectRoots) {
    if (pathPrefix && !matchesPrefix(root, pathPrefix)) continue;
    if (!(await dirExists(root))) continue;
    const leases = await inspectKernelLeases(root).catch(() => [] as KernelLeaseSummary[]);
    for (const lease of leases) {
      const supCheck = verifyProcessIdentity(
        { pid: lease.supervisorPid, kind: 'worker', role: 'kernel-supervisor', startedAt: lease.startedAt, command: 'node' },
        osByPid,
        osSnap.available,
      );
      if (!supCheck.alive && !lease.runnerAlive) {
        staleRecords.push({ kind: 'lease', path: lease.leaseFile, pid: lease.supervisorPid, reason: supCheck.reused ? 'pid-reused' : 'exited' });
        continue;
      }
      if (!supCheck.alive) continue;
      leasesBySupervisorPid.set(lease.supervisorPid, lease);
      const existing = entriesByPid.get(lease.supervisorPid);
      if (existing) {
        addSource(existing, 'lease');
        existing.projectRoot = lease.projectRoot;
        existing.sessionId = lease.sessionId;
        existing.leaseFile = lease.leaseFile;
        existing.socketPath = lease.socketPath;
        existing.childPid = lease.pid;
        existing.startedAt = lease.startedAt || existing.startedAt;
        if (lease.language) existing.language = lease.language;
        if (lease.notebook) existing.notebook = lease.notebook;
        if (lease.ownerStateDir) existing.stateDir ??= lease.ownerStateDir;
        if (lease.ephemeralOwnerState) existing.ephemeral = true;
        if (lease.detachedAt !== undefined) existing.detachedAt = lease.detachedAt;
      } else {
        entriesByPid.set(lease.supervisorPid, {
          pid: lease.supervisorPid,
          ppid: supCheck.osProc?.ppid ?? null,
          childPid: lease.pid,
          role: 'kernel-supervisor',
          health: 'detached',
          reason: 'Detached kernel supervisor.',
          source: ['lease'],
          registered: false,
          osVerified: supCheck.osVerified,
          startedAt: lease.startedAt || undefined,
          ...(lease.detachedAt !== undefined ? { detachedAt: lease.detachedAt } : {}),
          ...(lease.ownerStateDir ? { stateDir: lease.ownerStateDir } : {}),
          projectRoot: lease.projectRoot,
          sessionId: lease.sessionId,
          ...(lease.language ? { language: lease.language } : {}),
          ...(lease.notebook ? { notebook: lease.notebook } : {}),
          leaseFile: lease.leaseFile,
          socketPath: lease.socketPath,
          ...(lease.ephemeralOwnerState ? { ephemeral: true } : {}),
          ...(supCheck.osProc ? { command: supCheck.osProc.command } : {}),
        });
      }
    }
  }

  // 6. Attach OS-discovered kernel runners onto their supervisor parent, or record parentless runners as orphaned.
  for (const { proc, info } of osRunners) {
    const parent = entriesByPid.get(proc.ppid);
    if (parent && parent.role === 'kernel-supervisor') {
      parent.childPid = proc.pid;
      parent.language ??= info.language;
      parent.projectRoot ??= info.projectRoot;
      continue;
    }
    // Direct child runner launched with `--no-keep-sessions` runs directly under an active Rho service.
    if (parent && parent.role === 'rho-service') {
      entriesByPid.set(proc.pid, {
        pid: proc.pid,
        ppid: proc.ppid,
        role: 'kernel-runner',
        health: 'healthy',
        reason: 'Running directly under active Rho service.',
        source: ['os'],
        registered: false,
        osVerified: true,
        ...(parent.stateDir ? { stateDir: parent.stateDir } : {}),
        ...(proc.startedAtMs ? { startedAt: new Date(proc.startedAtMs).toISOString() } : {}),
        ...(info.projectRoot ? { projectRoot: path.resolve(info.projectRoot) } : {}),
        ...(info.language ? { language: info.language } : {}),
        command: proc.command,
      });
      continue;
    }
    // Check if any supervisor already claims this runner pid via its lease.
    const owner = [...entriesByPid.values()].find(e => e.role === 'kernel-supervisor' && e.childPid === proc.pid);
    if (owner) {
      owner.language ??= info.language;
      continue;
    }
    entriesByPid.set(proc.pid, {
      pid: proc.pid,
      ppid: proc.ppid,
      role: 'kernel-runner',
      health: 'orphaned',
      reason: 'Kernel runner has no live supervisor parent.',
      source: ['os'],
      registered: false,
      osVerified: true,
      ...(proc.startedAtMs ? { startedAt: new Date(proc.startedAtMs).toISOString() } : {}),
      ...(info.projectRoot ? { projectRoot: path.resolve(info.projectRoot) } : {}),
      ...(info.language ? { language: info.language } : {}),
      command: proc.command,
    });
  }

  // 7. Classify health for kernel-supervisors and core-hosts, and compute uptimeMs.
  const liveSockets = new Set<string>();
  for (const entry of entriesByPid.values()) {
    if (entry.startedAt) {
      const ms = Date.parse(entry.startedAt);
      if (Number.isFinite(ms)) entry.uptimeMs = Math.max(0, nowMs - ms);
    }
    if (entry.role === 'core-host' && !entry.socketPath) {
      const coreStateDir = coreStateDirByPid.get(entry.pid)
        ?? (entry.projectRoot ? path.join(entry.projectRoot, '.rho') : undefined);
      if (coreStateDir) {
        const discovered = await resolveCoreUnixSocket(coreStateDir);
        if (discovered) entry.socketPath = discovered;
      }
    }
    if (entry.socketPath) {
      liveSockets.add(entry.socketPath);
      liveSockets.add(await realOrResolve(entry.socketPath));
    }

    if (entry.role === 'kernel-supervisor') {
      const projReal = entry.projectRoot ? await realOrResolve(entry.projectRoot) : null;
      const projExists = entry.projectRoot ? await dirExists(entry.projectRoot) : false;
      const leaseOnDisk = entry.leaseFile ? await fileExists(entry.leaseFile) : false;
      const ownerStateMissing = entry.stateDir ? !(await dirExists(entry.stateDir)) : false;
      const isRegisteredProject = projReal ? registeredProjectRoots.has(projReal) : false;
      const liveServicesForProj = projReal ? (liveServiceByProject.get(projReal) ?? []) : [];
      const ownerServiceLive = entry.stateDir ? liveServiceByState.has(await realOrResolve(entry.stateDir)) : false;
      const hasLiveService = liveServicesForProj.length > 0 || ownerServiceLive;
      const ephemeral = Boolean(entry.ephemeral || (entry.stateDir && isEphemeralStatePath(entry.stateDir)) || (entry.projectRoot && isEphemeralStatePath(entry.projectRoot)));
      if (ephemeral) entry.ephemeral = true;

      const leaseStartedMs = entry.startedAt ? Date.parse(entry.startedAt) : NaN;
      const latestServiceStartMs = liveServicesForProj
        .map(s => (s.startedAt ? Date.parse(s.startedAt) : NaN))
        .filter(Number.isFinite)
        .sort((a, b) => b - a)[0];

      // Determine attached vs detached state cleanly for both new leases (explicit detachedAt) and pre-upgrade leases.
      const explicitlyAttached = entry.detachedAt === null && hasLiveService;
      const explicitlyDetached = typeof entry.detachedAt === 'string' && entry.detachedAt.length > 0;
      const preUpgradeUnattached = entry.detachedAt === undefined && (
        !hasLiveService
        || (!entry.registered && Number.isFinite(leaseStartedMs) && Number.isFinite(latestServiceStartMs) && leaseStartedMs + 2000 < latestServiceStartMs)
      );
      const isDetached = explicitlyDetached || preUpgradeUnattached || (!explicitlyAttached && !hasLiveService);

      const detachedSinceMs = explicitlyDetached
        ? Date.parse(entry.detachedAt!)
        : (Number.isFinite(latestServiceStartMs) && Number.isFinite(leaseStartedMs) && leaseStartedMs < latestServiceStartMs
          ? latestServiceStartMs
          : leaseStartedMs);
      const detachedAgeMs = Number.isFinite(detachedSinceMs) ? Math.max(0, nowMs - detachedSinceMs) : 0;

      if (!projExists) {
        entry.health = 'orphaned';
        entry.reason = `Project directory no longer exists on disk (${entry.projectRoot ?? 'unknown'}).`;
      } else if (!leaseOnDisk) {
        entry.health = 'orphaned';
        entry.reason = 'Lease file is missing on disk; supervisor cannot be reattached.';
      } else if (ownerStateMissing) {
        entry.health = 'orphaned';
        entry.reason = `Owner state directory no longer exists (${entry.stateDir}).`;
      } else if (!isRegisteredProject) {
        entry.health = 'orphaned';
        entry.reason = 'Project is not registered in any known Rho state.';
      } else if (explicitlyAttached) {
        entry.health = 'healthy';
        entry.reason = 'Attached to active Rho service.';
      } else if (isDetached) {
        if (ephemeral && !ownerServiceLive && detachedAgeMs > 5000) {
          entry.health = 'orphaned';
          entry.reason = 'Detached kernel from an ephemeral or scratch workspace with no attached Rho service.';
        } else if (detachedAgeMs > idleDetachMs) {
          const hours = Math.round(detachedAgeMs / 3600_000);
          entry.health = 'orphaned';
          entry.reason = `Detached kernel exceeded idle budget (${hours}h > ${Math.round(idleDetachMs / 3600_000)}h).`;
        } else {
          entry.health = 'detached';
          entry.reason = hasLiveService
            ? 'Detached across a Rho restart; will reattach when the project notebook is opened.'
            : 'Detached while Rho service is stopped (kept alive for reconnect).';
        }
      } else {
        entry.health = 'healthy';
        entry.reason = 'Running under active Rho service.';
      }
    } else if (entry.role === 'core-host') {
      const projExists = entry.projectRoot ? await dirExists(entry.projectRoot) : true;
      const ownerServiceLive = entry.stateDir ? liveServiceByState.has(await realOrResolve(entry.stateDir)) : false;
      if (!projExists) {
        entry.health = 'orphaned';
        entry.reason = `Core Host project directory no longer exists (${entry.projectRoot}).`;
      } else if (entry.registered && ownerServiceLive) {
        entry.health = 'healthy';
        entry.reason = 'Owned by active Rho service.';
      } else {
        entry.health = 'detached';
        entry.reason = 'Independent or external Core Host (not owned by a currently registered service).';
      }
    }
  }

  const orphanSockets = scanOrphanSockets ? await findOrphanSockets(liveSockets) : [];

  const processes = [...entriesByPid.values()].sort((a, b) => {
    const order: Record<RhoProcessRole, number> = { 'rho-service': 0, 'kernel-supervisor': 1, 'kernel-runner': 2, 'core-host': 3 };
    return order[a.role] - order[b.role] || a.pid - b.pid;
  });

  return {
    generatedAt: new Date().toISOString(),
    osScanAvailable: osSnap.available,
    processes,
    staleRecords,
    orphanSockets,
    summary: {
      total: processes.length,
      healthy: processes.filter(p => p.health === 'healthy').length,
      staleBuild: processes.filter(p => p.health === 'stale-build').length,
      detached: processes.filter(p => p.health === 'detached').length,
      orphaned: processes.filter(p => p.health === 'orphaned').length,
      staleRecords: staleRecords.length,
      orphanSockets: orphanSockets.length,
    },
  };
}

async function stopPidGracefully(pid: number, group = false, waitMs = 3000): Promise<boolean> {
  if (!isPidAlive(pid)) return true;
  const send = (sig: NodeJS.Signals) => {
    try {
      if (group && process.platform !== 'win32') process.kill(-pid, sig);
      else process.kill(pid, sig);
    } catch {}
  };
  send('SIGTERM');
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    if (!isPidAlive(pid)) return true;
    await new Promise(r => setTimeout(r, 50));
  }
  send('SIGKILL');
  const killUntil = Date.now() + 800;
  while (Date.now() < killUntil) {
    if (!isPidAlive(pid)) return true;
    await new Promise(r => setTimeout(r, 50));
  }
  return !isPidAlive(pid);
}

export async function pruneRhoProcesses(
  paths: FoundationPaths = foundationPaths(),
  options: InspectProcessesOptions & { apply?: boolean; includeDetached?: boolean } = {},
): Promise<PruneReport> {
  const apply = Boolean(options.apply);
  const includeDetached = Boolean(options.includeDetached);
  const report = await inspectRhoProcesses(paths, options);
  const candidates: PruneAction[] = [];

  for (const proc of report.processes) {
    const eligible = proc.health === 'orphaned' || (includeDetached && proc.health === 'detached' && proc.role === 'kernel-supervisor');
    if (!eligible) continue;
    candidates.push({
      kind: 'process',
      target: proc.projectRoot ?? proc.stateDir ?? `pid:${proc.pid}`,
      pid: proc.pid,
      childPid: proc.childPid ?? null,
      role: proc.role,
      health: proc.health,
      reason: proc.reason,
    });
  }
  for (const rec of report.staleRecords) {
    candidates.push({
      kind: 'stale-record',
      target: rec.path,
      ...(rec.pid ? { pid: rec.pid } : {}),
      reason: `Stale ${rec.kind} record (${rec.reason}).`,
    });
  }
  for (const sock of report.orphanSockets) {
    const coreSock = await isTrustedCoreShortSocket(sock);
    candidates.push({
      kind: 'orphan-socket',
      target: sock,
      reason: coreSock
        ? 'Orphaned Core Host Unix socket (ECONNREFUSED).'
        : 'Orphaned kernel supervisor Unix socket (ECONNREFUSED).',
    });
  }

  const applied: PruneAction[] = [];
  if (!apply) {
    return { dryRun: true, generatedAt: new Date().toISOString(), candidates, applied, report };
  }

  for (const candidate of candidates) {
    if (candidate.kind === 'stale-record') {
      const removed = await fs.rm(candidate.target, { force: true }).then(() => true, () => false);
      applied.push({ ...candidate, result: removed ? 'removed' : 'failed' });
      continue;
    }
    if (candidate.kind === 'orphan-socket') {
      const removed = await fs.rm(candidate.target, { force: true }).then(() => true, () => false);
      applied.push({ ...candidate, result: removed ? 'removed' : 'failed' });
      continue;
    }
    const entry = report.processes.find(p => p.pid === candidate.pid);
    if (!entry) {
      applied.push({ ...candidate, result: 'skipped', detail: 'Process entry no longer present.' });
      continue;
    }
    if (entry.role === 'kernel-supervisor' && entry.leaseFile && await fileExists(entry.leaseFile)) {
      const stopped = await stopDetachedKernelLease(entry.leaseFile);
      await fs.rm(path.join(paths.runtime, 'processes', `${entry.pid}.json`), { force: true }).catch(() => {});
      applied.push({
        ...candidate,
        result: stopped.stopped ? 'stopped' : 'failed',
        method: stopped.method,
      });
      continue;
    }
    // Re-verify process identity right before signaling so we never signal a reused PID.
    const freshOs = await readOsProcesses();
    const freshMap = new Map(freshOs.processes.map(p => [p.pid, p]));
    const verified = verifyProcessIdentity(
      { pid: entry.pid, kind: entry.role === 'rho-service' ? 'service' : entry.role === 'core-host' ? 'helper' : 'worker', role: entry.role, startedAt: entry.startedAt ?? '', command: 'node' },
      freshMap,
      freshOs.available,
    );
    if (!verified.alive) {
      await fs.rm(path.join(paths.runtime, 'processes', `${entry.pid}.json`), { force: true }).catch(() => {});
      applied.push({ ...candidate, result: 'skipped', detail: verified.reused ? 'Skipped: PID was reused by another program.' : 'Already exited.' });
      continue;
    }
    if (entry.childPid && isPidAlive(entry.childPid)) {
      await stopPidGracefully(entry.childPid, true, 2500);
    }
    const stopped = await stopPidGracefully(entry.pid, entry.role === 'kernel-runner', 3000);
    if (stopped) {
      await fs.rm(path.join(paths.runtime, 'processes', `${entry.pid}.json`), { force: true }).catch(() => {});
      if (entry.leaseFile) await fs.rm(entry.leaseFile, { force: true }).catch(() => {});
      if (entry.socketPath && process.platform !== 'win32' && (
        path.basename(entry.socketPath).startsWith('rho-ks-')
        || (entry.role === 'core-host' && await isTrustedCoreShortSocket(entry.socketPath))
      )) {
        await fs.rm(entry.socketPath, { force: true }).catch(() => {});
      }
    }
    applied.push({ ...candidate, result: stopped ? 'stopped' : 'failed', method: 'signal' });
  }

  const after = await inspectRhoProcesses(paths, options);
  return { dryRun: false, generatedAt: new Date().toISOString(), candidates, applied, report: after };
}

export async function stopRhoProcessByPid(
  paths: FoundationPaths = foundationPaths(),
  pid: number,
  options: InspectProcessesOptions = {},
): Promise<{ stopped: boolean; action: PruneAction; report: RhoProcessReport }> {
  const report = await inspectRhoProcesses(paths, options);
  const entry = report.processes.find(p => p.pid === pid);
  if (!entry) {
    return {
      stopped: false,
      action: { kind: 'process', target: `pid:${pid}`, pid, reason: 'Process not found.', result: 'skipped', detail: 'No matching live Rho process found.' },
      report,
    };
  }
  if (pid === process.pid) {
    return {
      stopped: false,
      action: { kind: 'process', target: entry.stateDir ?? `pid:${pid}`, pid, role: entry.role, health: entry.health, reason: entry.reason, result: 'skipped', detail: 'Cannot stop the active Rho service directly; use restart instead.' },
      report,
    };
  }
  const allowed = entry.health === 'orphaned' || (entry.health === 'detached' && entry.role === 'kernel-supervisor');
  if (!allowed) {
    return {
      stopped: false,
      action: { kind: 'process', target: entry.projectRoot ?? entry.stateDir ?? `pid:${pid}`, pid, childPid: entry.childPid ?? null, role: entry.role, health: entry.health, reason: entry.reason, result: 'skipped', detail: `Refused to stop ${entry.health} ${entry.role}; only orphaned processes or detached local kernels can be stopped here.` },
      report,
    };
  }
  const baseAction: PruneAction = {
    kind: 'process',
    target: entry.projectRoot ?? entry.stateDir ?? `pid:${pid}`,
    pid: entry.pid,
    childPid: entry.childPid ?? null,
    role: entry.role,
    health: entry.health,
    reason: entry.reason,
  };
  if (entry.role === 'kernel-supervisor' && entry.leaseFile && await fileExists(entry.leaseFile)) {
    const res = await stopDetachedKernelLease(entry.leaseFile);
    await fs.rm(path.join(paths.runtime, 'processes', `${entry.pid}.json`), { force: true }).catch(() => {});
    const after = await inspectRhoProcesses(paths, options);
    return { stopped: res.stopped, action: { ...baseAction, result: res.stopped ? 'stopped' : 'failed', method: res.method }, report: after };
  }
  const freshOs = await readOsProcesses();
  const freshMap = new Map(freshOs.processes.map(p => [p.pid, p]));
  const verified = verifyProcessIdentity(
    { pid: entry.pid, kind: entry.role === 'rho-service' ? 'service' : entry.role === 'core-host' ? 'helper' : 'worker', role: entry.role, startedAt: entry.startedAt ?? '', command: 'node' },
    freshMap,
    freshOs.available,
  );
  if (!verified.alive) {
    await fs.rm(path.join(paths.runtime, 'processes', `${entry.pid}.json`), { force: true }).catch(() => {});
    const after = await inspectRhoProcesses(paths, options);
    return { stopped: !verified.reused, action: { ...baseAction, result: 'skipped', detail: verified.reused ? 'Skipped: PID was reused by another program.' : 'Already exited.' }, report: after };
  }
  if (entry.childPid && isPidAlive(entry.childPid)) {
    await stopPidGracefully(entry.childPid, true, 2500);
  }
  const stopped = await stopPidGracefully(entry.pid, entry.role === 'kernel-runner', 3000);
  if (stopped) {
    await fs.rm(path.join(paths.runtime, 'processes', `${entry.pid}.json`), { force: true }).catch(() => {});
    if (entry.leaseFile) await fs.rm(entry.leaseFile, { force: true }).catch(() => {});
    if (entry.socketPath && process.platform !== 'win32' && path.basename(entry.socketPath).startsWith('rho-ks-')) {
      await fs.rm(entry.socketPath, { force: true }).catch(() => {});
    }
  }
  const after = await inspectRhoProcesses(paths, options);
  return { stopped, action: { ...baseAction, result: stopped ? 'stopped' : 'failed', method: 'signal' }, report: after };
}

export function formatUptime(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '-';
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 48) return `${hr}h${min % 60 ? `${min % 60}m` : ''}`;
  const days = Math.floor(hr / 24);
  return `${days}d${hr % 24}h`;
}

export function formatProcessTable(report: RhoProcessReport): string {
  const lines: string[] = [];
  if (!report.processes.length) {
    lines.push('No running Rho processes found.');
  } else {
    lines.push('PID      CHILD    ROLE               HEALTH       UPTIME  TARGET');
    for (const p of report.processes) {
      const target = p.role === 'rho-service'
        ? [p.url, p.stateDir].filter(Boolean).join(' ')
        : [p.language ? `[${p.language}]` : '', p.projectRoot ?? p.stateDir ?? '-'].filter(Boolean).join(' ');
      lines.push(
        `${String(p.pid).padEnd(8)} ${String(p.childPid ?? '-').padEnd(8)} ${p.role.padEnd(18)} ${p.health.padEnd(12)} ${formatUptime(p.uptimeMs).padEnd(7)} ${target}`,
      );
      if (p.health !== 'healthy') {
        lines.push(`         note: ${p.reason}`);
      }
    }
  }
  if (report.staleRecords.length) {
    lines.push(`Stale records: ${report.staleRecords.length} (${report.staleRecords.map(r => `${r.kind}:${r.reason}`).slice(0, 5).join(', ')})`);
  }
  if (report.orphanSockets.length) {
    const allKernel = report.orphanSockets.every(sock => path.basename(sock).startsWith('rho-ks-'));
    const label = allKernel ? 'Orphan kernel sockets' : 'Orphan Unix sockets';
    lines.push(`${label}: ${report.orphanSockets.length} (${report.orphanSockets.slice(0, 3).join(', ')})`);
  }
  const hints: string[] = [];
  if (report.summary.staleBuild > 0) hints.push('rho restart --if-stale');
  if (report.summary.orphaned > 0 || report.staleRecords.length > 0 || report.orphanSockets.length > 0) {
    hints.push('rho ps --prune --apply');
  }
  if (hints.length) lines.push(`Next: ${hints.join('  |  ')}`);
  return lines.join('\n') + '\n';
}
