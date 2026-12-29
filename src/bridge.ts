import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { Fault, confined, requireThat, stateDirectory } from '@rho-workspace/plugin-contracts';
import { endProgram, spawnProgram } from './programs.js';
export interface CliResult { exitCode: number; reply: any }
// Results of a CLI that could not be started at all, which trying again does not change.
const unstarted = new WeakSet<CliResult>();
export async function command(binary: string, args: string[], stdin?: string, timeoutMs = 20000, maxBytes = 2 * 1024 * 1024): Promise<CliResult> {
  return new Promise((resolve) => {
    const unavailable = () => { const result = { exitCode: 3, reply: { ok: false, error: { kind: 'host_unavailable', message: 'Selected executable is unavailable.' } } }; unstarted.add(result); resolve(result); };
    let child: ReturnType<typeof spawnProgram>;
    try { child = spawnProgram(binary, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); } catch { unavailable(); return; }
    let output = Buffer.alloc(0), overflow = false, timedOut = false;
    const timer = setTimeout(() => { timedOut = true; endProgram(child); }, timeoutMs);
    child.stdout!.on('data', (b: Buffer) => { if (output.length + b.length <= maxBytes) output = Buffer.concat([output, b]); else { overflow = true; endProgram(child); } });
    // Native diagnostics may contain private file names. Keep public structured
    // replies; the service does not log arguments, source, credentials or stderr.
    child.stderr!.resume();
    child.on('error', () => { clearTimeout(timer); unavailable(); });
    child.on('close', code => {
      clearTimeout(timer);
      try { resolve({ exitCode: timedOut || overflow ? 4 : code ?? 4, reply: JSON.parse(output.toString('utf8')) }); }
      catch { resolve({ exitCode: timedOut || overflow ? 4 : code === 2 ? 2 : 4, reply: { ok: false, error: { kind: 'reply_unknown', message: 'No complete public CLI reply was obtained.' } } }); }
    });
    child.stdin!.on('error', () => {}); child.stdin!.end(stdin);
  });
}
// On Windows a Host serves a named pipe, not a socket file in its state folder. Its name hashes
// that folder's path, so it is known from the ready line of a Host this service started. A Host
// started before (by this service before a restart, or by the person) is found among the pipes
// Core Hosts serve, by the project its capability names; at most maxPipes are asked.
const windows = process.platform === 'win32', pipeName = /^rho-core\.[0-9a-f]{16}\.host\.sock$/, maxPipes = 64;
// On POSIX/macOS, when `<state_dir>/host.sock` exceeds `sockaddr_un.sun_path` (103 B on macOS,
// 107 B on Linux), Core binds a short deterministic socket inside a `0700` user-private runtime
// directory and records `<state_dir>/host.endpoint.json` under the storage lock.
export const CORE_ENDPOINT_METADATA_NAME = 'host.endpoint.json';
const MAX_UNIX_SOCKET_BYTES = process.platform === 'darwin' ? 103 : 107;
const MAX_ENDPOINT_METADATA_BYTES = 8 * 1024;
const CORE_SHORT_SOCKET_RE = /^h-[0-9a-f]{32}\.sock$/;
const SAMPLE_SHORT_SOCKET_NAME = 'h-0123456789abcdef0123456789abcdef.sock';

export function shortCoreSocketFilename(canonicalStateDir: string): string {
  const hash = createHash('sha256').update(Buffer.from(canonicalStateDir, 'utf8')).digest('hex').slice(0, 32);
  return `h-${hash}.sock`;
}

async function isPrivateOwnedDir(dir: string, uid: number): Promise<boolean> {
  const stat = await fs.lstat(dir).catch(() => null);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return false;
  if (stat.uid !== uid) return false;
  return (stat.mode & 0o077) === 0 && (stat.mode & 0o700) === 0o700;
}

export async function trustedCoreRuntimeDirs(): Promise<string[]> {
  if (windows || typeof process.getuid !== 'function') return [];
  const uid = process.getuid();
  const candidates: string[] = [];
  const xdg = process.env.XDG_RUNTIME_DIR;
  if (xdg && path.isAbsolute(xdg) && await isPrivateOwnedDir(xdg, uid)) {
    candidates.push(path.join(xdg, 'rho-core'));
  }
  const systemdBase = `/run/user/${uid}`;
  if (await isPrivateOwnedDir(systemdBase, uid)) {
    candidates.push(path.join(systemdBase, 'rho-core'));
  }
  candidates.push(`/tmp/rho-u${uid}`);

  const seen = new Set<string>();
  const verified: string[] = [];
  for (const dir of candidates) {
    if (Buffer.byteLength(path.join(dir, SAMPLE_SHORT_SOCKET_NAME), 'utf8') > MAX_UNIX_SOCKET_BYTES) continue;
    if (!(await isPrivateOwnedDir(dir, uid))) continue;
    const real = await fs.realpath(dir).catch(() => path.resolve(dir));
    if (seen.has(real)) continue;
    seen.add(real);
    verified.push(dir);
  }
  return verified;
}

export async function isTrustedCoreShortSocket(socketPath: string): Promise<boolean> {
  if (windows || !path.isAbsolute(socketPath)) return false;
  if (!CORE_SHORT_SOCKET_RE.test(path.basename(socketPath))) return false;
  if (Buffer.byteLength(socketPath, 'utf8') > MAX_UNIX_SOCKET_BYTES) return false;
  const parent = path.dirname(socketPath);
  const parentReal = await fs.realpath(parent).catch(() => null);
  if (!parentReal) return false;
  const trusted = await trustedCoreRuntimeDirs();
  for (const dir of trusted) {
    const dirReal = await fs.realpath(dir).catch(() => path.resolve(dir));
    if (dirReal === parentReal) return true;
  }
  return false;
}

export async function readCoreEndpointSocket(stateDir: string): Promise<string | undefined> {
  if (windows) return undefined;
  const canonicalStateDir = await fs.realpath(stateDir).catch(() => null);
  if (!canonicalStateDir) return undefined;
  const metaPath = path.join(canonicalStateDir, CORE_ENDPOINT_METADATA_NAME);
  const stat = await fs.lstat(metaPath).catch(() => null);
  if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_ENDPOINT_METADATA_BYTES) return undefined;
  let parsed: { socket_path?: unknown; state_dir?: unknown } | null = null;
  try {
    parsed = JSON.parse(await fs.readFile(metaPath, 'utf8'));
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed.socket_path !== 'string' || typeof parsed.state_dir !== 'string') return undefined;
  if (!path.isAbsolute(parsed.socket_path) || Buffer.byteLength(parsed.socket_path, 'utf8') > MAX_UNIX_SOCKET_BYTES) return undefined;
  const recordedState = await fs.realpath(parsed.state_dir).catch(() => null);
  if (recordedState !== canonicalStateDir) return undefined;
  const direct = path.join(canonicalStateDir, 'host.sock');
  if (parsed.socket_path === direct) return parsed.socket_path;
  if (path.basename(parsed.socket_path) !== shortCoreSocketFilename(canonicalStateDir)) return undefined;
  if (!(await isTrustedCoreShortSocket(parsed.socket_path))) return undefined;
  return parsed.socket_path;
}

export async function resolveCoreUnixSocket(stateDir: string): Promise<string | undefined> {
  if (windows) return undefined;
  const fromMeta = await readCoreEndpointSocket(stateDir);
  if (fromMeta && await fs.lstat(fromMeta).then(() => true, () => false)) return fromMeta;
  const canonicalStateDir = await fs.realpath(stateDir).catch(() => null);
  if (!canonicalStateDir) return undefined;
  const direct = path.join(canonicalStateDir, 'host.sock');
  if (Buffer.byteLength(direct, 'utf8') <= MAX_UNIX_SOCKET_BYTES) {
    return (await fs.lstat(direct).then(() => true, () => false)) ? direct : undefined;
  }
  const filename = shortCoreSocketFilename(canonicalStateDir);
  for (const dir of await trustedCoreRuntimeDirs()) {
    const candidate = path.join(dir, filename);
    if (await fs.lstat(candidate).then(() => true, () => false)) return candidate;
  }
  return fromMeta;
}

async function findStaleUnixSocket(root: string): Promise<string | undefined> {
  if (windows) return undefined;
  const stateDir = path.join(root, '.rho');
  const direct = path.join(stateDir, 'host.sock');
  const directStat = await fs.lstat(direct).catch((e: any) => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
  if (directStat) return direct;

  const canonicalStateDir = await fs.realpath(stateDir).catch(() => null);
  if (!canonicalStateDir) return undefined;
  const candidates: string[] = [];
  const fromMeta = await readCoreEndpointSocket(canonicalStateDir);
  if (fromMeta) candidates.push(fromMeta);
  if (Buffer.byteLength(path.join(canonicalStateDir, 'host.sock'), 'utf8') > MAX_UNIX_SOCKET_BYTES) {
    const filename = shortCoreSocketFilename(canonicalStateDir);
    for (const dir of await trustedCoreRuntimeDirs()) {
      const candidate = path.join(dir, filename);
      if (!candidates.includes(candidate)) candidates.push(candidate);
    }
  }
  for (const candidate of candidates) {
    const stat = await fs.lstat(candidate).catch((e: any) => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    if (stat) return candidate;
  }
  return undefined;
}
// A Windows Host serves one pipe instance at a time: until it makes the next one after taking a
// connection, another client finds the pipe busy, for longer when the machine is busy. Core then
// reports the call as not delivered (exit 3), with nothing done, and says to try again; a call
// on a pipe is tried up to five times, 20 to 80 ms apart, unless the CLI could not start.
async function delivered(run: () => Promise<CliResult>) {
  let result = await run();
  for (let attempt = 1; attempt < 5 && result.exitCode === 3 && !unstarted.has(result); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 20 * attempt));
    result = await run();
  }
  return result;
}
// Windows has no signal for a process on another console, and a Host takes Ctrl+Break as an end
// without its report. A Host started here stops in order, as on SIGTERM, when this file appears.
const stopFile = (root: string) => path.join(root, '.rho', 'host.stop');
// On Windows Node puts the processes it starts in a job that ends them when it ends, and a Host is
// to outlive this service there too. What those processes start is outside the job, so cmd.exe
// starts the Host and waits for it. cmd's console has no window, and the Host's runs share it.
// Each argument reaches cmd as a variable inside quotes, where neither its expansion nor & ^ ( )
// apply, and a Windows path holds no quote; a backslash that would end up before the closing
// quote (a drive root) is doubled, so it does not escape it.
// R on Windows sets these locale categories from the environment, and Windows has no C.UTF-8: given
// one, as an Agent's Git Bash gives LC_CTYPE, a run's R warned at startup and printed "3 × 2" as
// "3 <U+00D7> 2". The Host's runs take the system's own locale instead, UTF-8 there.
const posixUtf8 = /^(C|POSIX)\.UTF-?8$/i, rLocale = /^LC_(ALL|CTYPE|COLLATE|TIME|MONETARY)$/;
function startOnWindows(binary: string, args: string[], root: string) {
  const values = [binary, ...args].map(value => value.endsWith('\\') ? value + '\\' : value);
  const line = values.map((_, i) => `"%RHO_HOST_ARG${i}%"`).join(' ');
  const inherited = Object.entries(process.env).filter(([name, value]) => !(rLocale.test(name.toUpperCase()) && posixUtf8.test(value ?? '')));
  const env = { ...Object.fromEntries(inherited), RHO_CORE_STOP_FILE: stopFile(root), ...Object.fromEntries(values.map((value, i) => ['RHO_HOST_ARG' + i, value])) };
  return spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), ['/d', '/v:off', '/s', '/c', `"${line}"`], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: true, env });
}
export interface CoreHostProcessEvent {
  action: 'register' | 'unregister';
  pid: number;
  projectRoot: string;
  socketPath?: string;
  startedAt: string;
}

export class CoreBridge {
  private owned = new Map<string, { child: ChildProcess; lines: string[]; hostPid?: number; socketPath?: string; startedAt: string; unregistered?: boolean }>();
  private pipes = new Map<string, string>();
  constructor(
    public binary: string | undefined,
    public rscript: string,
    private onProcessChange?: (event: CoreHostProcessEvent) => void | Promise<void>,
  ) {}
  private notifyProcess(event: CoreHostProcessEvent) {
    try {
      const pending = this.onProcessChange?.(event);
      if (pending && typeof (pending as Promise<void>).catch === 'function') void (pending as Promise<void>).catch(() => {});
    } catch {}
  }
  async call(root: string, method: string, caller?: string, requestId?: string, args: string[] = [], code?: string) {
    if (!this.binary) return { exitCode: 3, reply: { ok: false, error: { kind: 'core_unavailable', message: 'Core is not installed or selected. Native Agent tools remain available; select Core for managed runs or Host activity.' } } };
    await confined(root, '.rho', true);
    const cached = this.pipes.get(root);
    const endpoint = cached ?? (windows ? await this.findPipe(root) : await resolveCoreUnixSocket(path.join(root, '.rho')));
    const runWith = (socket: string) => {
      const flags = [method, '--socket', socket];
      if (caller) flags.push('--caller', caller);
      if (requestId) flags.push('--id', requestId);
      const run = () => command(this.binary!, [...flags, ...args], code);
      return windows && endpoint ? delivered(run) : run();
    };
    let result = await runWith(endpoint ?? path.join(root, '.rho/host.sock'));
    // If a cached Unix endpoint went stale (for example, an external Host restarted under a
    // different runtime dir), re-resolve once before reporting host_unavailable. Never retry
    // after delivery (exit 4) or any non-unavailable outcome.
    if (!windows && cached && result.exitCode === 3 && result.reply?.error?.kind === 'host_unavailable' && !unstarted.has(result)) {
      const refreshed = await resolveCoreUnixSocket(path.join(root, '.rho'));
      if (refreshed && refreshed !== cached) {
        this.pipes.set(root, refreshed);
        result = await runWith(refreshed);
      } else if (!this.owned.has(root)) {
        this.pipes.delete(root);
      }
    }
    return result;
  }
  private async findPipe(root: string) {
    const names = await fs.readdir('\\\\.\\pipe\\').then(all => all.filter(name => pipeName.test(name)).slice(0, maxPipes), () => []);
    const project = await fs.realpath(root);
    for (const name of names) {
      const pipe = '\\\\.\\pipe\\' + name, found = await delivered(() => command(this.binary!, ['capability', '--socket', pipe]));
      const named = found.exitCode === 0 ? found.reply.value?.project_root : undefined;
      if (typeof named === 'string' && await fs.realpath(named).catch(() => null) === project) { this.pipes.set(root, pipe); return pipe; }
    }
    return undefined;
  }
  async capability(root: string) {
    const result = await this.call(root, 'capability');
    if (result.exitCode === 0) {
      requireThat(result.reply.ok && await fs.realpath(result.reply.value.project_root) === await fs.realpath(root), 'scope', 'Existing Core Host belongs to a different project.');
      const boundSocket = result.reply.value?.socket;
      if (typeof boundSocket === 'string' && boundSocket.length > 0) this.pipes.set(root, boundSocket);
    }
    return result;
  }
  async ensureOwnedHost(root: string) {
    requireThat(this.binary, 'unavailable', 'This managed operation needs Core. Select it with --core or RHO_CORE_BINARY. Native Agent work does not need a Host.');
    const before = await this.capability(root);
    if (before.exitCode === 0) {
      const r = before.reply.value.executors.find((x: any) => x.name === 'r');
      requireThat(r && r.program === this.rscript && JSON.stringify(r.args) === '["--vanilla"]', 'condition', 'Existing Host lacks the selected R executor. Its owner must configure it; it will not be replaced.');
      return { ownership: this.owned.has(root) ? 'service' : 'existing-owner', capability: before.reply.value };
    }
    requireThat(before.exitCode === 3 && before.reply.error.kind === 'host_unavailable', 'native', 'Host observation did not establish an available execution boundary.', { cli: before });
    // A stale socket (direct or relocated short runtime socket) is evidence of an earlier Host.
    // Recovery is an explicit operator lifecycle action, never a side effect of reading or
    // resubmission. A named pipe leaves nothing behind.
    if (!windows) {
      const stale = await findStaleUnixSocket(root);
      if (stale) throw new Fault('condition', 'A prior Host socket remains. Inspect the original requests before explicit Host recovery.');
    }
    await stateDirectory(root, '.rho');
    const args = ['serve', '--project', root, '--state-dir', path.join(root, '.rho'), '--executor', 'r=' + this.rscript, '--executor-arg', 'r=--vanilla'];
    // A stop file left from an earlier Host would stop this one at once.
    if (windows) await fs.rm(stopFile(root), { force: true });
    const child = windows ? startOnWindows(this.binary, args, root) : spawn(this.binary, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const lines: string[] = []; let pending = '';
    const startedAt = new Date().toISOString();
    child.stdout!.on('data', b => { pending += b.toString(); const chunks = pending.split('\n'); pending = chunks.pop()!; lines.push(...chunks); });
    child.stderr!.resume();
    const record = { child, lines, startedAt } as { child: ChildProcess; lines: string[]; hostPid?: number; socketPath?: string; startedAt: string; unregistered?: boolean };
    this.owned.set(root, record);
    let readyPid: number | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          child.stdout!.off('data', onData);
          child.off('error', onError);
          child.off('exit', onExit);
        };
        const timer = setTimeout(() => { cleanup(); reject(new Fault('native', 'Core Host startup timed out.')); }, 5000);
        const onError = () => { cleanup(); reject(new Fault('unavailable', 'Core binary could not start.')); };
        const onExit = () => { cleanup(); reject(new Fault('native', 'Core Host exited during startup. Existing Hosts were preserved.')); };
        const onData = () => {
          const ready = lines.map(s => { try { return JSON.parse(s).ready; } catch { return undefined; } }).find(Boolean);
          if (!ready) return;
          if (typeof ready.socket === 'string' && ready.socket.length > 0) {
            this.pipes.set(root, ready.socket);
            record.socketPath = ready.socket;
          }
          if (Number.isInteger(ready.pid)) readyPid = ready.pid as number;
          cleanup(); resolve();
        };
        child.stdout!.on('data', onData);
        child.once('error', onError);
        child.once('exit', onExit);
      });
      const after = await this.capability(root);
      requireThat(after.exitCode === 0, 'native', 'Core Host did not become available.');
      const hostPid = Number.isInteger(after.reply.value?.host?.pid)
        ? after.reply.value.host.pid as number
        : (readyPid ?? child.pid);
      const resolvedSocket = record.socketPath
        ?? (typeof after.reply.value?.socket === 'string' ? after.reply.value.socket : undefined)
        ?? (windows ? this.pipes.get(root) : path.join(root, '.rho/host.sock'));
      if (resolvedSocket) record.socketPath = resolvedSocket;
      if (typeof hostPid === 'number' && hostPid > 1) {
        record.hostPid = hostPid;
        this.notifyProcess({
          action: 'register',
          pid: hostPid,
          projectRoot: root,
          socketPath: resolvedSocket,
          startedAt,
        });
      }
      child.once('exit', () => {
        if (this.owned.get(root) === record) this.owned.delete(root);
        if (record.socketPath && this.pipes.get(root) === record.socketPath) this.pipes.delete(root);
        if (typeof hostPid === 'number' && hostPid > 1 && !record.unregistered) {
          record.unregistered = true;
          this.notifyProcess({ action: 'unregister', pid: hostPid, projectRoot: root, startedAt });
        }
      });
      return { ownership: 'service', capability: after.reply.value };
    } catch (error) {
      if (this.owned.get(root) === record) this.owned.delete(root);
      if (record.socketPath && this.pipes.get(root) === record.socketPath) this.pipes.delete(root);
      if (child.exitCode === null && child.signalCode === null) {
        if (windows) await fs.writeFile(stopFile(root), '', { flag: 'wx' }).catch(() => {});
        else try { child.kill('SIGTERM'); } catch {}
      }
      throw error;
    }
  }
  // A Host stops in order on SIGTERM, or on Windows on its stop file, and reports how its runs
  // ended. There the child is cmd.exe, which ends when the Host does.
  async close() {
    const reports = [];
    for (const [root, record] of this.owned) {
      const { child, lines, hostPid, startedAt } = record;
      if (child.exitCode === null && child.signalCode === null) {
        if (windows) await fs.writeFile(stopFile(root), '', { flag: 'wx' }).catch(() => {});
        else child.kill('SIGTERM');
        await Promise.race([once(child, 'exit'), new Promise<void>(resolve => { const t = setTimeout(resolve, 8000); t.unref(); })]);
      }
      if (windows) await fs.rm(stopFile(root), { force: true }).catch(() => {});
      if (typeof hostPid === 'number' && hostPid > 1 && !record.unregistered) {
        record.unregistered = true;
        this.notifyProcess({ action: 'unregister', pid: hostPid, projectRoot: root, startedAt });
      }
      const report = lines.flatMap(s => { try { const j = JSON.parse(s); return j.shutdown ? [j.shutdown] : []; } catch { return []; } }).at(-1);
      reports.push({ project: path.basename(root), ownership: 'service', shutdown: report ?? null, confirmed: report !== undefined });
    }
    this.owned.clear(); this.pipes.clear(); return reports;
  }
}
