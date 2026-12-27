import * as fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { atomicJson, Fault, readJson, requireThat } from '@rho-workspace/plugin-contracts';

export const localAppLimits = {
  maxCustomApps: 32,
  maxRunningApps: 8,
  startupTimeoutMs: 20_000,
  proxyRequestTimeoutMs: 60_000,
  maxProxyBodyBytes: 128 * 1024 * 1024,
  maxLogBytes: 32_768,
  maxNameChars: 64,
  maxDescriptionChars: 240,
  maxCommandChars: 1024,
};

export type LocalAppIcon =
  | 'grid'
  | 'server'
  | 'chart'
  | 'prompt'
  | 'globe'
  | 'layers'
  | 'spark'
  | 'monitor'
  | 'workflow';

const VALID_ICONS = new Set<LocalAppIcon>([
  'grid',
  'server',
  'chart',
  'prompt',
  'globe',
  'layers',
  'spark',
  'monitor',
  'workflow',
]);

export interface CustomLocalAppRecord {
  id: string;
  name: string;
  url: string;
  command?: string;
  cwd?: string;
  icon: LocalAppIcon;
  description?: string;
  createdAt: string;
  updatedAt: string;
}

interface PersistedAppsState {
  version: 1;
  apps: CustomLocalAppRecord[];
}

export interface LocalAppSummary {
  id: string;
  kind: 'builtin-hoploom' | 'custom';
  name: string;
  description: string;
  icon: LocalAppIcon;
  available: boolean;
  unavailableReason?: string;
  url?: string;
  command?: string;
  cwd?: string;
  status: 'stopped' | 'starting' | 'running' | 'error';
  managed: boolean;
  pid?: number;
  startedAt?: string;
  lastError?: string;
  logsTail?: string;
  embedUrl?: string;
}

export interface SaveLocalAppInput {
  id?: string;
  name: string;
  url: string;
  command?: string;
  cwd?: string;
  icon?: string;
  description?: string;
}

interface RunningAppRuntime {
  id: string;
  status: 'starting' | 'running' | 'error';
  managed: boolean;
  child?: ChildProcess;
  pid?: number;
  runtimeDir?: string;
  upstreamHost: string;
  upstreamPort: number;
  upstreamHostHeader: string;
  upstreamInitialPath: string;
  upstreamCookie?: string;
  upstreamCookieName?: string;
  proxyServer?: http.Server;
  proxyPort?: number;
  gateToken: string;
  startedAt?: string;
  lastError?: string;
  logs: string;
  opening?: Promise<LocalAppSummary>;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const GATE_COOKIE = 'rho_app_gate';

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function appendBoundedLog(current: string, chunk: string | Buffer, maxBytes: number): string {
  const next = current + (typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
  if (Buffer.byteLength(next, 'utf8') <= maxBytes) return next;
  return next.slice(-maxBytes);
}

export function normalizeLoopbackAppUrl(raw: string): {
  normalized: string;
  hostname: string;
  connectHost: string;
  port: number;
  hostHeader: string;
  initialPath: string;
} {
  const trimmed = raw.trim();
  requireThat(trimmed.length > 0 && trimmed.length <= 1024, 'invalid', 'Enter a local http:// URL (for example http://127.0.0.1:6006).');
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : 'http://' + trimmed;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Fault('invalid', 'Enter a valid local URL (for example http://127.0.0.1:6006 or http://localhost:3000).');
  }
  requireThat(parsed.protocol === 'http:', 'invalid', 'Local apps must use loopback http:// URLs (for example http://127.0.0.1:6006).');
  requireThat(!parsed.username && !parsed.password, 'invalid', 'Do not include credentials in a local app URL.');
  const hostLower = parsed.hostname.toLowerCase();
  requireThat(
    LOOPBACK_HOSTS.has(hostLower),
    'scope',
    'Only local loopback URLs (127.0.0.1, localhost, or [::1]) can be embedded. Forward remote cluster ports over SSH or Hoploom tunnels first.',
  );
  const port = parsed.port ? Number(parsed.port) : 80;
  requireThat(Number.isInteger(port) && port >= 1 && port <= 65535, 'invalid', 'Specify a valid port between 1 and 65535.');
  const connectHost = hostLower === '::1' || hostLower === '[::1]' ? '::1' : '127.0.0.1';
  const hostHeader = parsed.host;
  const initialPath = (parsed.pathname || '/') + (parsed.search || '');
  const normalized = `http://${hostHeader}${initialPath === '/' ? '' : initialPath}`;
  return { normalized, hostname: hostLower, connectHost, port, hostHeader, initialPath };
}

function rewriteCspForFrame(csp: string, rhoOrigin: string): string {
  if (!rhoOrigin) return csp;
  const directives = csp
    .split(';')
    .map(d => d.trim())
    .filter(Boolean);
  let replaced = false;
  const updated = directives.map(dir => {
    if (/^frame-ancestors\b/i.test(dir)) {
      replaced = true;
      return `frame-ancestors ${rhoOrigin}`;
    }
    return dir;
  });
  if (!replaced) updated.push(`frame-ancestors ${rhoOrigin}`);
  return updated.join('; ');
}

function rewriteSetCookie(raw: string, stripName?: string): string | null {
  const first = raw.split(';', 1)[0] ?? '';
  const name = first.split('=', 1)[0]?.trim();
  if (stripName && name === stripName) return null;
  return raw
    .replace(/;\s*SameSite=Strict/gi, '; SameSite=Lax')
    .replace(/;\s*Secure\b/gi, '');
}

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    const st = await fs.stat(filePath);
    if (!st.isFile()) return false;
    await fs.access(filePath, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function detectHoploomBinary(configured?: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const candidates: string[] = [];
  if (configured?.trim()) candidates.push(configured.trim());
  const home = env.HOME || os.homedir();
  const isWin = process.platform === 'win32';
  const pathVar = env.PATH ?? '';
  const names = isWin ? ['hoploom.cmd', 'hoploom.exe', 'hoploom'] : ['hoploom'];
  for (const dir of pathVar.split(path.delimiter).filter(Boolean)) {
    for (const name of names) candidates.push(path.join(dir, name));
  }
  if (isWin) {
    if (env.LOCALAPPDATA) candidates.push(path.join(env.LOCALAPPDATA, 'hoploom', 'bin', 'hoploom.cmd'));
    candidates.push(path.join(home, '.agents', 'skills', 'hoploom', 'scripts', 'hoploom.cmd'));
  } else {
    candidates.push(
      path.join(home, '.local', 'bin', 'hoploom'),
      path.join(home, '.agents', 'skills', 'hoploom', 'scripts', 'hoploom'),
      '/opt/homebrew/bin/hoploom',
      '/usr/local/bin/hoploom',
    );
  }
  const seen = new Set<string>();
  for (const raw of candidates) {
    const resolved = path.resolve(raw);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    if (await isExecutable(resolved)) return resolved;
  }
  return null;
}

function probeTcp(host: string, port: number, timeoutMs = 600): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function exchangeHoploomLaunchToken(port: number, token: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: `/?token=${encodeURIComponent(token)}`,
        method: 'GET',
        headers: {
          host: `localhost:${port}`,
          accept: 'text/html',
        },
        timeout: 8000,
      },
      res => {
        res.resume();
        const cookies = res.headers['set-cookie'] ?? [];
        for (const entry of cookies) {
          const match = /(?:^|,\s*)(ssm_session=[^;\s]+)/.exec(entry);
          if (match) {
            resolve(match[1]!);
            return;
          }
        }
        reject(new Error(`Hoploom launch handshake returned HTTP ${res.statusCode ?? 0} without a session cookie.`));
      },
    );
    req.once('timeout', () => {
      req.destroy(new Error('Hoploom launch handshake timed out.'));
    });
    req.once('error', reject);
    req.end();
  });
}

async function stopChildProcess(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null || child.killed) return;
  const exited = new Promise<void>(resolve => {
    child.once('exit', () => resolve());
    child.once('close', () => resolve());
  });
  try {
    if (process.platform !== 'win32' && child.pid) {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
    } else {
      child.kill('SIGTERM');
    }
  } catch { /* ignore */ }
  await Promise.race([
    exited,
    new Promise<void>(resolve => setTimeout(resolve, 2500)),
  ]);
  if (child.exitCode === null) {
    try {
      if (process.platform !== 'win32' && child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      } else {
        child.kill('SIGKILL');
      }
    } catch { /* ignore */ }
  }
}

export class LocalApps {
  private apps: CustomLocalAppRecord[] = [];
  private runtimes = new Map<string, RunningAppRuntime>();
  private initialized = false;
  private limits: typeof localAppLimits;

  constructor(
    private readonly filePath: string,
    private readonly options: {
      stateDir: string;
      hoploom?: string;
      rhoOrigin: () => string;
      limits?: Partial<typeof localAppLimits>;
    },
  ) {
    this.limits = { ...localAppLimits, ...options.limits };
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    const saved = await readJson<PersistedAppsState | null>(this.filePath, null);
    if (saved && saved.version === 1 && Array.isArray(saved.apps)) {
      this.apps = saved.apps
        .filter(a => a && typeof a.id === 'string' && typeof a.name === 'string' && typeof a.url === 'string')
        .slice(0, this.limits.maxCustomApps);
    }
    this.initialized = true;
  }

  private async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    await atomicJson(this.filePath, { version: 1, apps: this.apps } satisfies PersistedAppsState);
  }

  private embedUrlOf(rt: RunningAppRuntime | undefined): string | undefined {
    if (!rt || rt.status !== 'running' || !rt.proxyPort) return undefined;
    return `http://127.0.0.1:${rt.proxyPort}/__rho_app_enter?k=${encodeURIComponent(rt.gateToken)}`;
  }

  private toHoploomSummary(binary: string | null): LocalAppSummary {
    const rt = this.runtimes.get('hoploom');
    return {
      id: 'hoploom',
      kind: 'builtin-hoploom',
      name: 'Hoploom',
      description: 'SSH hosts, credentials vault, files, tags and host skills',
      icon: 'server',
      available: Boolean(binary),
      ...(!binary ? { unavailableReason: 'Install Hoploom (hoploom CLI) on this machine to launch its embedded UI.' } : {}),
      status: rt?.status ?? 'stopped',
      managed: Boolean(rt?.managed),
      ...(rt?.pid ? { pid: rt.pid } : {}),
      ...(rt?.startedAt ? { startedAt: rt.startedAt } : {}),
      ...(rt?.lastError ? { lastError: rt.lastError } : {}),
      ...(rt?.logs ? { logsTail: rt.logs } : {}),
      ...(this.embedUrlOf(rt) ? { embedUrl: this.embedUrlOf(rt) } : {}),
    };
  }

  private toCustomSummary(record: CustomLocalAppRecord): LocalAppSummary {
    const rt = this.runtimes.get(record.id);
    return {
      id: record.id,
      kind: 'custom',
      name: record.name,
      description: record.description || record.url,
      icon: record.icon,
      available: true,
      url: record.url,
      ...(record.command ? { command: record.command } : {}),
      ...(record.cwd ? { cwd: record.cwd } : {}),
      status: rt?.status ?? 'stopped',
      managed: Boolean(rt?.managed),
      ...(rt?.pid ? { pid: rt.pid } : {}),
      ...(rt?.startedAt ? { startedAt: rt.startedAt } : {}),
      ...(rt?.lastError ? { lastError: rt.lastError } : {}),
      ...(rt?.logs ? { logsTail: rt.logs } : {}),
      ...(this.embedUrlOf(rt) ? { embedUrl: this.embedUrlOf(rt) } : {}),
    };
  }

  /** Cold-read inventory of built-in discovered apps + saved custom apps. Starts nothing. */
  async list(): Promise<LocalAppSummary[]> {
    await this.init();
    const hoploomBin = await detectHoploomBinary(this.options.hoploom);
    const out: LocalAppSummary[] = [];
    // Always surface Hoploom when installed (or if a runtime exists); if not installed, omit clutter
    // unless explicitly requested or already running.
    if (hoploomBin || this.runtimes.has('hoploom')) {
      out.push(this.toHoploomSummary(hoploomBin));
    }
    for (const custom of this.apps) {
      out.push(this.toCustomSummary(custom));
    }
    return out;
  }

  async saveCustom(input: SaveLocalAppInput): Promise<{ app: LocalAppSummary; apps: LocalAppSummary[] }> {
    await this.init();
    const name = String(input.name ?? '').trim();
    requireThat(name.length >= 1 && name.length <= this.limits.maxNameChars, 'invalid', `App name must be 1–${this.limits.maxNameChars} characters.`);
    const { normalized } = normalizeLoopbackAppUrl(String(input.url ?? ''));
    const command = typeof input.command === 'string' && input.command.trim() ? input.command.trim() : undefined;
    if (command) requireThat(command.length <= this.limits.maxCommandChars, 'invalid', `Launch command must be ${this.limits.maxCommandChars} characters or fewer.`);
    const cwd = typeof input.cwd === 'string' && input.cwd.trim() ? input.cwd.trim() : undefined;
    const description = typeof input.description === 'string' && input.description.trim()
      ? input.description.trim().slice(0, this.limits.maxDescriptionChars)
      : undefined;
    const icon: LocalAppIcon = VALID_ICONS.has(input.icon as LocalAppIcon) ? (input.icon as LocalAppIcon) : 'grid';
    const stamp = new Date().toISOString();

    let record: CustomLocalAppRecord;
    if (input.id) {
      requireThat(input.id !== 'hoploom', 'invalid', 'Built-in Hoploom cannot be edited as a custom app.');
      const existing = this.apps.find(a => a.id === input.id);
      requireThat(existing, 'not_found', 'Custom app not found.');
      const changedTarget = existing.url !== normalized || existing.command !== command || existing.cwd !== cwd;
      record = {
        ...existing,
        name,
        url: normalized,
        icon,
        updatedAt: stamp,
        ...(command ? { command } : { command: undefined }),
        ...(cwd ? { cwd } : { cwd: undefined }),
        ...(description ? { description } : { description: undefined }),
      };
      if (!command) delete record.command;
      if (!cwd) delete record.cwd;
      if (!description) delete record.description;
      this.apps = this.apps.map(a => (a.id === record.id ? record : a));
      if (changedTarget && this.runtimes.has(record.id)) {
        await this.stop(record.id);
      }
    } else {
      requireThat(this.apps.length < this.limits.maxCustomApps, 'limit', `At most ${this.limits.maxCustomApps} custom local apps can be saved.`, { limit: 'localApps.maxCustomApps', maximum: this.limits.maxCustomApps });
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'app';
      const id = `app-${slug}-${randomBytes(4).toString('hex')}`;
      record = {
        id,
        name,
        url: normalized,
        icon,
        createdAt: stamp,
        updatedAt: stamp,
        ...(command ? { command } : {}),
        ...(cwd ? { cwd } : {}),
        ...(description ? { description } : {}),
      };
      this.apps.push(record);
    }

    await this.persist();
    return { app: this.toCustomSummary(record), apps: await this.list() };
  }

  async removeCustom(id: string): Promise<{ apps: LocalAppSummary[] }> {
    await this.init();
    requireThat(id !== 'hoploom', 'invalid', 'Built-in Hoploom cannot be deleted.');
    const exists = this.apps.some(a => a.id === id);
    requireThat(exists, 'not_found', 'Custom app not found.');
    await this.stop(id);
    this.apps = this.apps.filter(a => a.id !== id);
    await this.persist();
    return { apps: await this.list() };
  }

  private async startProxyServer(rt: RunningAppRuntime): Promise<number> {
    const rhoOrigin = () => this.options.rhoOrigin();
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${rt.proxyPort ?? 0}`);
      // Gate entry: sets HttpOnly SameSite=Lax cookie on this loopback proxy origin and redirects to initial path.
      if (reqUrl.pathname === '/__rho_app_enter' && req.method === 'GET') {
        const supplied = reqUrl.searchParams.get('k') ?? '';
        if (!safeEqual(supplied, rt.gateToken)) {
          res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
          res.end('Unauthorized');
          return;
        }
        res.writeHead(302, {
          location: rt.upstreamInitialPath || '/',
          'set-cookie': `${GATE_COOKIE}=${rt.gateToken}; HttpOnly; SameSite=Lax; Path=/`,
          'cache-control': 'no-store',
        });
        res.end();
        return;
      }

      const cookies = parseCookies(req.headers.cookie);
      if (!cookies[GATE_COOKIE] || !safeEqual(cookies[GATE_COOKIE], rt.gateToken)) {
        res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        res.end('Session gate required. Reload this app from Rho.');
        return;
      }

      const upstreamOrigin = `http://${rt.upstreamHostHeader}`;
      const proxyOrigin = `http://127.0.0.1:${rt.proxyPort}`;
      const outHeaders: http.OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        const lower = k.toLowerCase();
        if (lower === 'host' || lower === 'connection' || lower === 'keep-alive' || lower === 'proxy-connection' || lower === 'transfer-encoding') continue;
        if (lower === 'origin') {
          outHeaders[lower] = upstreamOrigin;
          continue;
        }
        if (lower === 'referer' && typeof v === 'string') {
          outHeaders[lower] = v.startsWith(proxyOrigin) ? upstreamOrigin + v.slice(proxyOrigin.length) : upstreamOrigin + '/';
          continue;
        }
        if (lower === 'cookie' && typeof v === 'string') {
          const kept = v
            .split(';')
            .map(s => s.trim())
            .filter(Boolean)
            .filter(s => {
              const name = s.split('=', 1)[0]?.trim();
              if (name === GATE_COOKIE) return false;
              if (rt.upstreamCookieName && name === rt.upstreamCookieName) return false;
              return true;
            });
          if (rt.upstreamCookie) kept.push(rt.upstreamCookie);
          if (kept.length) outHeaders.cookie = kept.join('; ');
          continue;
        }
        outHeaders[lower] = v;
      }
      outHeaders.host = rt.upstreamHostHeader;
      if (rt.upstreamCookie && !outHeaders.cookie) {
        outHeaders.cookie = rt.upstreamCookie;
      }

      let bodyBytes = 0;
      let aborted = false;
      const upstreamReq = http.request(
        {
          hostname: rt.upstreamHost,
          port: rt.upstreamPort,
          path: req.url ?? '/',
          method: req.method,
          headers: outHeaders,
          timeout: this.limits.proxyRequestTimeoutMs,
        },
        upstreamRes => {
          const respHeaders: http.OutgoingHttpHeaders = {};
          const allowOrigin = rhoOrigin();
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            if (v === undefined) continue;
            const lower = k.toLowerCase();
            if (lower === 'x-frame-options' || lower === 'transfer-encoding' || lower === 'connection') continue;
            if (lower === 'content-security-policy' && typeof v === 'string') {
              respHeaders[lower] = rewriteCspForFrame(v, allowOrigin);
              continue;
            }
            if (lower === 'location' && typeof v === 'string') {
              if (v.startsWith(upstreamOrigin)) {
                respHeaders[lower] = proxyOrigin + v.slice(upstreamOrigin.length);
              } else if (v.startsWith(`http://127.0.0.1:${rt.upstreamPort}`)) {
                respHeaders[lower] = proxyOrigin + v.slice(`http://127.0.0.1:${rt.upstreamPort}`.length);
              } else if (v.startsWith(`http://localhost:${rt.upstreamPort}`)) {
                respHeaders[lower] = proxyOrigin + v.slice(`http://localhost:${rt.upstreamPort}`.length);
              } else {
                respHeaders[lower] = v;
              }
              continue;
            }
            if (lower === 'set-cookie') {
              const arr = Array.isArray(v) ? v : [v];
              const cleaned = arr
                .map(c => rewriteSetCookie(c, rt.upstreamCookieName))
                .filter((c): c is string => Boolean(c));
              if (cleaned.length) respHeaders['set-cookie'] = cleaned;
              continue;
            }
            respHeaders[lower] = v;
          }
          if (!respHeaders['content-security-policy'] && allowOrigin) {
            respHeaders['content-security-policy'] = `frame-ancestors ${allowOrigin}`;
          }
          if (!res.headersSent) res.writeHead(upstreamRes.statusCode ?? 502, respHeaders);
          upstreamRes.pipe(res);
        },
      );

      upstreamReq.once('timeout', () => {
        upstreamReq.destroy(new Error('Local app request timed out.'));
      });
      upstreamReq.once('error', err => {
        if (!res.headersSent) {
          res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
          res.end(`Could not reach local app: ${err.message}`);
        } else {
          res.destroy();
        }
      });

      req.on('data', (chunk: Buffer) => {
        bodyBytes += chunk.length;
        if (bodyBytes > this.limits.maxProxyBodyBytes && !aborted) {
          aborted = true;
          req.unpipe(upstreamReq);
          upstreamReq.destroy();
          if (!res.headersSent) {
            res.writeHead(413, { 'content-type': 'text/plain; charset=utf-8' });
            res.end('Request exceeds local app proxy byte limit.');
          }
          req.resume();
        }
      });
      req.pipe(upstreamReq);
    });

    // Transparent WebSocket upgrade tunneling for local web apps (Jupyter, Marimo, Streamlit, Open WebUI, Vite, etc.)
    server.on('upgrade', (req, socket, head) => {
      const cookies = parseCookies(req.headers.cookie);
      if (!cookies[GATE_COOKIE] || !safeEqual(cookies[GATE_COOKIE], rt.gateToken)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const upstream = net.connect(rt.upstreamPort, rt.upstreamHost, () => {
        const upstreamOrigin = `http://${rt.upstreamHostHeader}`;
        const lines: string[] = [`${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/1.1`];
        let hasCookie = false;
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const k = req.rawHeaders[i]!;
          const v = req.rawHeaders[i + 1] ?? '';
          const lower = k.toLowerCase();
          if (lower === 'host') {
            lines.push(`Host: ${rt.upstreamHostHeader}`);
          } else if (lower === 'origin') {
            lines.push(`Origin: ${upstreamOrigin}`);
          } else if (lower === 'cookie') {
            hasCookie = true;
            const kept = v
              .split(';')
              .map(s => s.trim())
              .filter(Boolean)
              .filter(s => {
                const name = s.split('=', 1)[0]?.trim();
                return name !== GATE_COOKIE && (!rt.upstreamCookieName || name !== rt.upstreamCookieName);
              });
            if (rt.upstreamCookie) kept.push(rt.upstreamCookie);
            if (kept.length) lines.push(`Cookie: ${kept.join('; ')}`);
          } else {
            lines.push(`${k}: ${v}`);
          }
        }
        if (rt.upstreamCookie && !hasCookie) lines.push(`Cookie: ${rt.upstreamCookie}`);
        lines.push('', '');
        upstream.write(lines.join('\r\n'));
        if (head.length) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.once('error', () => socket.destroy());
      socket.once('error', () => upstream.destroy());
    });

    const port = await new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (!addr || typeof addr === 'string') return reject(new Error('Failed to bind loopback app proxy.'));
        resolve(addr.port);
      });
    });
    rt.proxyServer = server;
    rt.proxyPort = port;
    return port;
  }

  private async tearDownRuntime(id: string): Promise<void> {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    this.runtimes.delete(id);
    if (rt.proxyServer) {
      await new Promise<void>(resolve => {
        try {
          rt.proxyServer!.close(() => resolve());
          rt.proxyServer!.closeAllConnections?.();
        } catch {
          resolve();
        }
      });
    }
    if (rt.managed && rt.child) {
      await stopChildProcess(rt.child);
    }
    if (rt.runtimeDir) {
      await fs.rm(rt.runtimeDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async open(id: string, opts: { projectRoot?: string; restart?: boolean } = {}): Promise<{ app: LocalAppSummary; embedUrl?: string }> {
    await this.init();
    const existing = this.runtimes.get(id);
    if (existing?.opening && !opts.restart) {
      const app = await existing.opening;
      return { app, ...(app.embedUrl ? { embedUrl: app.embedUrl } : {}) };
    }
    if (opts.restart && existing) {
      await this.tearDownRuntime(id);
    } else if (existing && existing.status === 'running' && existing.proxyPort) {
      const alive = await probeTcp(existing.upstreamHost, existing.upstreamPort, 500);
      if (alive) {
        const summary = id === 'hoploom'
          ? this.toHoploomSummary(await detectHoploomBinary(this.options.hoploom))
          : this.toCustomSummary(this.apps.find(a => a.id === id)!);
        return { app: summary, ...(summary.embedUrl ? { embedUrl: summary.embedUrl } : {}) };
      }
      await this.tearDownRuntime(id);
    }

    const activeCount = [...this.runtimes.values()].filter(r => r.status === 'running' || r.status === 'starting').length;
    requireThat(activeCount < this.limits.maxRunningApps, 'limit', `At most ${this.limits.maxRunningApps} local apps can run simultaneously. Stop another app first.`, { limit: 'localApps.maxRunningApps', maximum: this.limits.maxRunningApps });

    if (id === 'hoploom') {
      return this.openHoploom();
    }
    const record = this.apps.find(a => a.id === id);
    requireThat(record, 'not_found', 'Local app not found.');
    return this.openCustom(record, opts.projectRoot);
  }

  private async openHoploom(): Promise<{ app: LocalAppSummary; embedUrl?: string }> {
    const binary = await detectHoploomBinary(this.options.hoploom);
    requireThat(binary, 'unavailable', 'Hoploom CLI was not found on this machine.');

    const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
    const shortHash = createHash('sha256').update(this.options.stateDir + ':' + process.pid + ':' + randomBytes(4).toString('hex')).digest('hex').slice(0, 8);
    const runtimeDir = path.join(os.tmpdir(), `rho-hl-${uid}-${shortHash}`);
    await fs.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
    const urlFile = path.join(runtimeDir, 'launch.url');

    const rt: RunningAppRuntime = {
      id: 'hoploom',
      status: 'starting',
      managed: true,
      runtimeDir,
      upstreamHost: '127.0.0.1',
      upstreamPort: 0,
      upstreamHostHeader: 'localhost',
      upstreamInitialPath: '/',
      upstreamCookieName: 'ssm_session',
      gateToken: randomBytes(24).toString('hex'),
      logs: '',
    };
    this.runtimes.set('hoploom', rt);

    const launchPromise = (async (): Promise<LocalAppSummary> => {
      try {
        const child = spawn(binary, ['ui', '--no-open', '--port', '0', '--url-file', urlFile], {
          env: { ...process.env, SSM_RUNTIME_DIR: runtimeDir },
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: process.platform !== 'win32',
          windowsHide: true,
        });
        rt.child = child;
        rt.pid = child.pid;
        let exitInfo: string | null = null;
        child.stdout?.on('data', chunk => { rt.logs = appendBoundedLog(rt.logs, chunk, this.limits.maxLogBytes); });
        child.stderr?.on('data', chunk => { rt.logs = appendBoundedLog(rt.logs, chunk, this.limits.maxLogBytes); });
        child.once('exit', (code, signal) => {
          exitInfo = `Hoploom UI exited (${signal ?? code ?? 'unknown'}).`;
          if (this.runtimes.get('hoploom') === rt && rt.status === 'running') {
            rt.status = 'error';
            rt.lastError = exitInfo;
          }
        });

        const deadline = Date.now() + this.limits.startupTimeoutMs;
        let launchUrlText = '';
        while (Date.now() < deadline) {
          if (exitInfo) throw new Error(exitInfo);
          try {
            const raw = (await fs.readFile(urlFile, 'utf8')).trim();
            if (raw.startsWith('http://')) {
              launchUrlText = raw;
              break;
            }
          } catch { /* waiting for file */ }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (!launchUrlText) {
          throw new Error('Timed out waiting for Hoploom UI to start.');
        }

        const parsed = new URL(launchUrlText);
        const token = parsed.searchParams.get('token');
        const port = Number(parsed.port);
        if (!token || !Number.isInteger(port) || port <= 0) {
          throw new Error('Hoploom UI did not emit a valid loopback launch URL.');
        }

        // Wait briefly if socket isn't accepting yet, then exchange the one-time token server-side.
        for (let attempt = 0; attempt < 20; attempt++) {
          if (await probeTcp('127.0.0.1', port, 300)) break;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        const sessionCookie = await exchangeHoploomLaunchToken(port, token);
        await fs.unlink(urlFile).catch(() => {});

        rt.upstreamHost = '127.0.0.1';
        rt.upstreamPort = port;
        rt.upstreamHostHeader = `localhost:${port}`;
        rt.upstreamCookie = sessionCookie;
        await this.startProxyServer(rt);
        rt.status = 'running';
        rt.startedAt = new Date().toISOString();
        rt.lastError = undefined;
        return this.toHoploomSummary(binary);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        rt.status = 'error';
        rt.lastError = msg;
        if (rt.child) await stopChildProcess(rt.child);
        if (rt.runtimeDir) await fs.rm(rt.runtimeDir, { recursive: true, force: true }).catch(() => {});
        return this.toHoploomSummary(binary);
      } finally {
        rt.opening = undefined;
      }
    })();

    rt.opening = launchPromise;
    const summary = await launchPromise;
    return { app: summary, ...(summary.embedUrl ? { embedUrl: summary.embedUrl } : {}) };
  }

  private async openCustom(record: CustomLocalAppRecord, projectRoot?: string): Promise<{ app: LocalAppSummary; embedUrl?: string }> {
    const parsed = normalizeLoopbackAppUrl(record.url);
    const rt: RunningAppRuntime = {
      id: record.id,
      status: 'starting',
      managed: false,
      upstreamHost: parsed.connectHost,
      upstreamPort: parsed.port,
      upstreamHostHeader: parsed.hostHeader,
      upstreamInitialPath: parsed.initialPath,
      gateToken: randomBytes(24).toString('hex'),
      logs: '',
    };
    this.runtimes.set(record.id, rt);

    const launchPromise = (async (): Promise<LocalAppSummary> => {
      try {
        let reachable = await probeTcp(parsed.connectHost, parsed.port, 500);
        if (!reachable && record.command) {
          const cwd = record.cwd || projectRoot || os.homedir();
          const child = spawn(record.command, {
            cwd,
            shell: true,
            env: process.env,
            stdio: ['ignore', 'pipe', 'pipe'],
            detached: process.platform !== 'win32',
            windowsHide: true,
          });
          rt.managed = true;
          rt.child = child;
          rt.pid = child.pid;
          let exitInfo: string | null = null;
          child.stdout?.on('data', chunk => { rt.logs = appendBoundedLog(rt.logs, chunk, this.limits.maxLogBytes); });
          child.stderr?.on('data', chunk => { rt.logs = appendBoundedLog(rt.logs, chunk, this.limits.maxLogBytes); });
          child.once('exit', (code, signal) => {
            exitInfo = `App process exited (${signal ?? code ?? 'unknown'}).`;
            if (this.runtimes.get(record.id) === rt && rt.status === 'running') {
              rt.status = 'error';
              rt.lastError = exitInfo;
            }
          });
          const deadline = Date.now() + this.limits.startupTimeoutMs;
          while (Date.now() < deadline) {
            if (exitInfo) throw new Error(exitInfo);
            if (await probeTcp(parsed.connectHost, parsed.port, 350)) {
              reachable = true;
              break;
            }
            await new Promise(resolve => setTimeout(resolve, 150));
          }
          if (!reachable) {
            throw new Error(`Started command, but nothing answered at ${record.url} within ${Math.round(this.limits.startupTimeoutMs / 1000)}s.`);
          }
        }
        if (!reachable) {
          throw new Error(`Nothing is listening at ${record.url}. Start the local server first or add a launch command in Edit.`);
        }
        await this.startProxyServer(rt);
        rt.status = 'running';
        rt.startedAt = new Date().toISOString();
        rt.lastError = undefined;
        return this.toCustomSummary(record);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        rt.status = 'error';
        rt.lastError = msg;
        if (rt.managed && rt.child) await stopChildProcess(rt.child);
        return this.toCustomSummary(record);
      } finally {
        rt.opening = undefined;
      }
    })();

    rt.opening = launchPromise;
    const summary = await launchPromise;
    return { app: summary, ...(summary.embedUrl ? { embedUrl: summary.embedUrl } : {}) };
  }

  async stop(id: string): Promise<{ app: LocalAppSummary | null; apps: LocalAppSummary[] }> {
    await this.init();
    await this.tearDownRuntime(id);
    const apps = await this.list();
    return { app: apps.find(a => a.id === id) ?? null, apps };
  }

  async close(): Promise<void> {
    const ids = [...this.runtimes.keys()];
    await Promise.all(ids.map(id => this.tearDownRuntime(id)));
  }
}
