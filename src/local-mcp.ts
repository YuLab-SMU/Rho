import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Fault, requireThat } from '@rho-workspace/plugin-contracts';
import { endProgram, spawnProgram } from './programs.js';

export const localMcpLimits = {
  maxConfigFileBytes: 2 * 1024 * 1024,
  maxServersPerSource: 200,
  maxNameLength: 96,
  maxArgsCount: 64,
  maxEnvEntries: 64,
  testTimeoutMs: 12_000,
  maxOutputBytes: 16_384,
} as const;

export type LocalMcpSourceId =
  | 'project-mcp'
  | 'claude-project'
  | 'claude-code'
  | 'codex'
  | 'antigravity'
  | 'cursor'
  | 'cursor-project'
  | 'opencode'
  | 'opencode-project'
  | 'gemini-cli'
  | 'workbuddy'
  | 'codebuddy'
  | 'claude-desktop'
  | 'deepseek-harness';

export type LocalMcpTransport = 'stdio' | 'http' | 'sse' | 'unknown';
export type LocalMcpConfigFormat =
  | 'mcpServers-json'
  | 'claude-project-json'
  | 'opencode-json'
  | 'codex-toml'
  | 'dsh-yaml';

export interface LocalMcpSource {
  id: LocalMcpSourceId;
  label: string;
  agent: string;
  scope: 'project' | 'user';
  path: string;
  exists: boolean;
  writable: boolean;
  format: LocalMcpConfigFormat;
  serverCount: number;
  problem?: string;
}

export interface LocalMcpServer {
  id: string;
  sourceId: LocalMcpSourceId;
  sourceLabel: string;
  agent: string;
  scope: 'project' | 'user';
  configPath: string;
  writable: boolean;
  name: string;
  transport: LocalMcpTransport;
  enabled: boolean;
  command?: string;
  args?: string[];
  url?: string;
  cwd?: string;
  envKeys: string[];
  headerKeys: string[];
  isRhoServer: boolean;
}

export interface LocalMcpInventory {
  sources: LocalMcpSource[];
  servers: LocalMcpServer[];
  scannedAt: string;
  limits: typeof localMcpLimits;
}

export interface SaveLocalMcpInput {
  sourceId: LocalMcpSourceId;
  name: string;
  previousName?: string;
  transport: 'stdio' | 'http' | 'sse';
  command?: string;
  args?: string[];
  url?: string;
  cwd?: string;
  enabled?: boolean;
  /** Key -> string sets/updates; key -> null deletes; omitted existing keys are preserved on disk. */
  env?: Record<string, string | null>;
  headers?: Record<string, string | null>;
}

export interface TestLocalMcpTool {
  name: string;
  description?: string;
}

export interface TestLocalMcpResult {
  ok: boolean;
  transport: LocalMcpTransport;
  latencyMs: number;
  status?: number;
  protocolVersion?: string;
  serverInfo?: { name: string; version?: string };
  toolCount?: number;
  tools?: TestLocalMcpTool[];
  note?: string;
  error?: string;
}

export interface LocalMcpOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  projectRoot?: string;
  limits?: Partial<typeof localMcpLimits>;
}

interface SourceSpec {
  id: LocalMcpSourceId;
  label: string;
  agent: string;
  scope: 'project' | 'user';
  filePath: string;
  writable: boolean;
  format: LocalMcpConfigFormat;
  projectRoot?: string;
}

interface RawServerRecord {
  name: string;
  transport: LocalMcpTransport;
  enabled: boolean;
  command?: string;
  args?: string[];
  url?: string;
  cwd?: string;
  env: Record<string, string>;
  headers: Record<string, string>;
}

const SERVER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,95}$/;
const SECRET_PARAM_RE = /(key|token|secret|auth|pass|sig|credential|bearer)/i;

function displayPath(filePath: string, home: string): string {
  const normHome = path.resolve(home);
  const normFile = path.resolve(filePath);
  if (normFile === normHome) return '~';
  if (normFile.startsWith(normHome + path.sep)) return '~' + normFile.slice(normHome.length);
  return normFile;
}

function sanitizeUrlForDisplay(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.password) parsed.password = '***';
    let changed = Boolean(parsed.password);
    for (const [k] of parsed.searchParams) {
      if (SECRET_PARAM_RE.test(k)) {
        parsed.searchParams.set(k, '***');
        changed = true;
      }
    }
    return changed ? parsed.toString() : rawUrl;
  } catch {
    return rawUrl;
  }
}

function isRhoManagedServer(name: string, command?: string, args?: string[]): boolean {
  if (/^rho([-_]|$)/i.test(name)) return true;
  const parts = [command ?? '', ...(args ?? [])].join(' ');
  return /--mcp\b/.test(parts) && /\brho\b/i.test(parts);
}

function resolveSpecs(options: LocalMcpOptions = {}): { home: string; specs: SourceSpec[] } {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = path.resolve(options.home ?? env.HOME ?? os.homedir());
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const codexDir = env.CODEX_HOME || path.join(home, '.codex');
  const antigravityDir = env.ANTIGRAVITY_DATA_DIR || path.join(home, '.gemini', 'antigravity');
  const workbuddyDir = env.WORKBUDDY_HOME || path.join(home, '.workbuddy');
  const dshDir = env.DSH_HOME || path.join(home, '.dsh');
  const claudeDesktopFile = platform === 'darwin'
    ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
    : platform === 'win32'
      ? path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
      : path.join(xdgConfig, 'Claude', 'claude_desktop_config.json');

  const specs: SourceSpec[] = [];
  if (options.projectRoot) {
    const root = path.resolve(options.projectRoot);
    specs.push(
      {
        id: 'project-mcp',
        label: 'Project (.mcp.json)',
        agent: 'Project',
        scope: 'project',
        filePath: path.join(root, '.mcp.json'),
        writable: true,
        format: 'mcpServers-json',
        projectRoot: root,
      },
      {
        id: 'claude-project',
        label: 'Claude Code (Project)',
        agent: 'Claude Code',
        scope: 'project',
        filePath: path.join(home, '.claude.json'),
        writable: true,
        format: 'claude-project-json',
        projectRoot: root,
      },
      {
        id: 'cursor-project',
        label: 'Cursor (Project)',
        agent: 'Cursor',
        scope: 'project',
        filePath: path.join(root, '.cursor', 'mcp.json'),
        writable: true,
        format: 'mcpServers-json',
        projectRoot: root,
      },
      {
        id: 'opencode-project',
        label: 'OpenCode (Project)',
        agent: 'OpenCode',
        scope: 'project',
        filePath: path.join(root, '.opencode', 'opencode.json'),
        writable: true,
        format: 'opencode-json',
        projectRoot: root,
      },
    );
  }

  specs.push(
    {
      id: 'claude-code',
      label: 'Claude Code',
      agent: 'Claude Code',
      scope: 'user',
      filePath: path.join(home, '.claude.json'),
      writable: true,
      format: 'mcpServers-json',
    },
    {
      id: 'codex',
      label: 'Codex',
      agent: 'Codex',
      scope: 'user',
      filePath: path.join(codexDir, 'config.toml'),
      writable: true,
      format: 'codex-toml',
    },
    {
      id: 'antigravity',
      label: 'Antigravity',
      agent: 'Antigravity',
      scope: 'user',
      filePath: path.join(antigravityDir, 'mcp_config.json'),
      writable: true,
      format: 'mcpServers-json',
    },
    {
      id: 'cursor',
      label: 'Cursor',
      agent: 'Cursor',
      scope: 'user',
      filePath: path.join(home, '.cursor', 'mcp.json'),
      writable: true,
      format: 'mcpServers-json',
    },
    {
      id: 'opencode',
      label: 'OpenCode',
      agent: 'OpenCode',
      scope: 'user',
      filePath: path.join(xdgConfig, 'opencode', 'opencode.json'),
      writable: true,
      format: 'opencode-json',
    },
    {
      id: 'gemini-cli',
      label: 'Gemini CLI',
      agent: 'Gemini CLI',
      scope: 'user',
      filePath: path.join(home, '.gemini', 'settings.json'),
      writable: true,
      format: 'mcpServers-json',
    },
    {
      id: 'workbuddy',
      label: 'WorkBuddy',
      agent: 'WorkBuddy',
      scope: 'user',
      filePath: path.join(workbuddyDir, 'mcp.json'),
      writable: true,
      format: 'mcpServers-json',
    },
    {
      id: 'codebuddy',
      label: 'CodeBuddy',
      agent: 'CodeBuddy',
      scope: 'user',
      filePath: path.join(home, '.codebuddy', 'mcp.json'),
      writable: true,
      format: 'mcpServers-json',
    },
    {
      id: 'claude-desktop',
      label: 'Claude Desktop',
      agent: 'Claude Code',
      scope: 'user',
      filePath: claudeDesktopFile,
      writable: true,
      format: 'mcpServers-json',
    },
    {
      id: 'deepseek-harness',
      label: 'DeepSeek Harness',
      agent: 'DeepSeek Harness',
      scope: 'user',
      filePath: path.join(dshDir, 'profiles', 'desktop', 'cordis.patch.yml'),
      writable: false,
      format: 'dsh-yaml',
    },
  );
  return { home, specs };
}

async function readBoundedFile(filePath: string, maxBytes: number): Promise<{ exists: boolean; text: string }> {
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false, text: '' };
    throw error;
  }
  if (!stat.isFile()) return { exists: false, text: '' };
  if (stat.size > maxBytes) {
    throw new Fault('limit', `Configuration file exceeds ${Math.round(maxBytes / 1024)} KiB limit.`);
  }
  return { exists: true, text: await fs.readFile(filePath, 'utf8') };
}

async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.rho-tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  await fs.writeFile(tmp, content, 'utf8');
  await fs.rename(tmp, filePath);
}

function asStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
  }
  return out;
}

function parseMcpServersMap(rawMap: unknown, maxCount: number): RawServerRecord[] {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return [];
  const out: RawServerRecord[] = [];
  for (const [name, entry] of Object.entries(rawMap as Record<string, unknown>)) {
    if (out.length >= maxCount) break;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const command = typeof obj.command === 'string' && obj.command.trim() ? obj.command : undefined;
    const args = Array.isArray(obj.args) ? obj.args.map(v => String(v)) : undefined;
    const url = typeof obj.url === 'string' && obj.url.trim()
      ? obj.url
      : typeof obj.serverUrl === 'string' && obj.serverUrl.trim()
        ? obj.serverUrl
        : undefined;
    const cwd = typeof obj.cwd === 'string' && obj.cwd.trim() ? obj.cwd : undefined;
    const rawType = typeof obj.type === 'string' ? obj.type.toLowerCase() : '';
    const transport: LocalMcpTransport = rawType === 'sse'
      ? 'sse'
      : rawType === 'http' || rawType === 'streamable-http' || rawType === 'streamablehttp' || rawType === 'remote'
        ? 'http'
        : rawType === 'stdio' || rawType === 'local'
          ? 'stdio'
          : command
            ? 'stdio'
            : url
              ? 'http'
              : 'unknown';
    const disabled = obj.disabled === true || obj.enabled === false;
    out.push({
      name,
      transport,
      enabled: !disabled,
      ...(command ? { command } : {}),
      ...(args ? { args } : {}),
      ...(url ? { url } : {}),
      ...(cwd ? { cwd } : {}),
      env: asStringRecord(obj.env),
      headers: asStringRecord(obj.headers ?? obj.httpHeaders),
    });
  }
  return out;
}

function parseOpenCodeMcpMap(rawMap: unknown, maxCount: number): RawServerRecord[] {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return [];
  const out: RawServerRecord[] = [];
  for (const [name, entry] of Object.entries(rawMap as Record<string, unknown>)) {
    if (out.length >= maxCount) break;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    let command: string | undefined;
    let args: string[] | undefined;
    if (Array.isArray(obj.command) && obj.command.length > 0) {
      command = String(obj.command[0]);
      args = obj.command.slice(1).map(v => String(v));
    } else if (typeof obj.command === 'string' && obj.command.trim()) {
      command = obj.command;
      if (Array.isArray(obj.args)) args = obj.args.map(v => String(v));
    }
    const url = typeof obj.url === 'string' && obj.url.trim() ? obj.url : undefined;
    const rawType = typeof obj.type === 'string' ? obj.type.toLowerCase() : '';
    const transport: LocalMcpTransport = rawType === 'remote' || (!command && url)
      ? 'http'
      : rawType === 'sse'
        ? 'sse'
        : command || rawType === 'local' || rawType === 'stdio'
          ? 'stdio'
          : 'unknown';
    out.push({
      name,
      transport,
      enabled: obj.enabled !== false && obj.disabled !== true,
      ...(command ? { command } : {}),
      ...(args ? { args } : {}),
      ...(url ? { url } : {}),
      env: asStringRecord(obj.environment ?? obj.env),
      headers: asStringRecord(obj.headers),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Surgical TOML helpers for Codex `~/.codex/config.toml`
// ---------------------------------------------------------------------------

function unquoteTomlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try { return JSON.parse(trimmed); } catch { return trimmed.slice(1, -1); }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function stripTomlInlineComment(raw: string): string {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (escaped) { escaped = false; continue; }
    if (inDouble) {
      if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === '#') return raw.slice(0, i).trim();
  }
  return raw.trim();
}

function parseTomlStringArray(raw: string): string[] {
  const inner = raw.trim();
  if (!inner.startsWith('[') || !inner.endsWith(']')) return [];
  const body = inner.slice(1, -1);
  const items: string[] = [];
  let token = '';
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (escaped) { token += ch; escaped = false; continue; }
    if (inDouble) {
      token += ch;
      if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      token += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') { inDouble = true; token += ch; }
    else if (ch === "'") { inSingle = true; token += ch; }
    else if (ch === ',') {
      if (token.trim()) items.push(unquoteTomlScalar(token));
      token = '';
    } else {
      token += ch;
    }
  }
  if (token.trim()) items.push(unquoteTomlScalar(token));
  return items;
}

function parseTomlHeaderPath(header: string): string[] {
  const parts: string[] = [];
  let token = '';
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < header.length; i++) {
    const ch = header[i]!;
    if (escaped) { token += ch; escaped = false; continue; }
    if (inDouble) {
      token += ch;
      if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      token += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') { inDouble = true; token += ch; }
    else if (ch === "'") { inSingle = true; token += ch; }
    else if (ch === '.') {
      if (token.trim()) parts.push(unquoteTomlScalar(token));
      token = '';
    } else {
      token += ch;
    }
  }
  if (token.trim()) parts.push(unquoteTomlScalar(token));
  return parts;
}

function parseTomlInlineTable(raw: string): Record<string, string> {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return {};
  const body = trimmed.slice(1, -1);
  const out: Record<string, string> = {};
  let entry = '';
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  const flush = () => {
    const eq = entry.indexOf('=');
    if (eq > 0) {
      const k = unquoteTomlScalar(entry.slice(0, eq));
      const v = unquoteTomlScalar(entry.slice(eq + 1));
      if (k) out[k] = v;
    }
    entry = '';
  };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (escaped) { entry += ch; escaped = false; continue; }
    if (inDouble) {
      entry += ch;
      if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      entry += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') { inDouble = true; entry += ch; }
    else if (ch === "'") { inSingle = true; entry += ch; }
    else if (ch === ',') flush();
    else entry += ch;
  }
  if (entry.trim()) flush();
  return out;
}

export function parseCodexTomlMcp(text: string, maxCount = localMcpLimits.maxServersPerSource): RawServerRecord[] {
  const lines = text.split(/\r?\n/);
  const map = new Map<string, RawServerRecord>();
  let currentServer: string | null = null;
  let currentSub: 'root' | 'env' | 'headers' | 'other' = 'other';

  const ensure = (name: string): RawServerRecord => {
    let rec = map.get(name);
    if (!rec) {
      rec = { name, transport: 'unknown', enabled: true, env: {}, headers: {} };
      map.set(name, rec);
    }
    return rec;
  };

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const headerMatch = trimmed.match(/^\[([^\]]+)\]$/);
    if (headerMatch) {
      const segments = parseTomlHeaderPath(headerMatch[1]!);
      if (segments[0] === 'mcp_servers' && segments[1]) {
        currentServer = segments[1];
        if (segments.length === 2) currentSub = 'root';
        else if (segments[2] === 'env') currentSub = 'env';
        else if (segments[2] === 'http_headers' || segments[2] === 'headers' || segments[2] === 'env_http_headers') currentSub = 'headers';
        else currentSub = 'other';
        if (map.size < maxCount || map.has(currentServer)) ensure(currentServer);
      } else {
        currentServer = null;
        currentSub = 'other';
      }
      continue;
    }
    if (!currentServer || currentSub === 'other') continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = unquoteTomlScalar(trimmed.slice(0, eq));
    let rawVal = stripTomlInlineComment(trimmed.slice(eq + 1));
    // Handle multi-line arrays like args = [\n  "...",\n]
    while (rawVal.startsWith('[') && !rawVal.endsWith(']') && i + 1 < lines.length) {
      i++;
      rawVal += ' ' + stripTomlInlineComment(lines[i]!);
    }
    const rec = map.get(currentServer);
    if (!rec) continue;
    if (currentSub === 'env') {
      rec.env[key] = unquoteTomlScalar(rawVal);
    } else if (currentSub === 'headers') {
      rec.headers[key] = unquoteTomlScalar(rawVal);
    } else {
      if (key === 'command') {
        rec.command = unquoteTomlScalar(rawVal);
        rec.transport = 'stdio';
      } else if (key === 'args') {
        rec.args = parseTomlStringArray(rawVal);
      } else if (key === 'url') {
        rec.url = unquoteTomlScalar(rawVal);
        if (rec.transport === 'unknown') rec.transport = 'http';
      } else if (key === 'cwd') {
        rec.cwd = unquoteTomlScalar(rawVal);
      } else if (key === 'enabled') {
        rec.enabled = rawVal !== 'false';
      } else if (key === 'disabled') {
        rec.enabled = rawVal !== 'true';
      } else if (key === 'env' && rawVal.startsWith('{')) {
        Object.assign(rec.env, parseTomlInlineTable(rawVal));
      } else if ((key === 'http_headers' || key === 'headers') && rawVal.startsWith('{')) {
        Object.assign(rec.headers, parseTomlInlineTable(rawVal));
      }
    }
  }
  return [...map.values()].map(rec => ({
    ...rec,
    transport: rec.transport !== 'unknown' ? rec.transport : rec.command ? 'stdio' : rec.url ? 'http' : 'unknown',
  }));
}

function formatTomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

function renderCodexServerBlock(rec: RawServerRecord): string {
  const seg = formatTomlKey(rec.name);
  const lines: string[] = [`[mcp_servers.${seg}]`];
  if (rec.transport === 'stdio' && rec.command) {
    lines.push(`command = ${JSON.stringify(rec.command)}`);
    if (rec.args && rec.args.length > 0) {
      lines.push(`args = [${rec.args.map(a => JSON.stringify(a)).join(', ')}]`);
    }
    if (rec.cwd) lines.push(`cwd = ${JSON.stringify(rec.cwd)}`);
  } else if (rec.url) {
    lines.push(`url = ${JSON.stringify(rec.url)}`);
  }
  if (!rec.enabled) lines.push('enabled = false');
  const envEntries = Object.entries(rec.env);
  if (envEntries.length > 0) {
    lines.push('');
    lines.push(`[mcp_servers.${seg}.env]`);
    for (const [k, v] of envEntries) lines.push(`${formatTomlKey(k)} = ${JSON.stringify(v)}`);
  }
  const headerEntries = Object.entries(rec.headers);
  if (headerEntries.length > 0) {
    lines.push('');
    lines.push(`[mcp_servers.${seg}.http_headers]`);
    for (const [k, v] of headerEntries) lines.push(`${formatTomlKey(k)} = ${JSON.stringify(v)}`);
  }
  return lines.join('\n');
}

export function patchCodexTomlMcp(text: string, targetName: string, replacement: RawServerRecord | null, removeOldName?: string): string {
  const lines = text.split(/\r?\n/);
  const removeNames = new Set<string>([targetName]);
  if (removeOldName) removeNames.add(removeOldName);

  const kept: string[] = [];
  let skipping = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    const headerMatch = trimmed.match(/^\[([^\]]+)\]$/);
    if (headerMatch) {
      const segments = parseTomlHeaderPath(headerMatch[1]!);
      if (segments[0] === 'mcp_servers' && segments[1] && removeNames.has(segments[1])) {
        skipping = true;
        // Drop a single preceding blank line so repeated edits don't accumulate blank gaps.
        if (kept.length > 0 && kept[kept.length - 1]!.trim() === '') kept.pop();
        continue;
      }
      skipping = false;
    }
    if (!skipping) kept.push(lines[i]!);
  }

  while (kept.length > 0 && kept[kept.length - 1]!.trim() === '') kept.pop();
  if (replacement) {
    if (kept.length > 0) kept.push('');
    kept.push(renderCodexServerBlock(replacement));
  }
  return kept.length > 0 ? kept.join('\n') + '\n' : '';
}

// ---------------------------------------------------------------------------
// Read-only parser for DeepSeek Harness `cordis.patch.yml`
// ---------------------------------------------------------------------------

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    try { return JSON.parse(trimmed.replace(/^'|'$/g, '"')); } catch { return trimmed.slice(1, -1); }
  }
  return trimmed;
}

export function parseDshYamlMcp(text: string, maxCount = localMcpLimits.maxServersPerSource): RawServerRecord[] {
  const lines = text.split(/\r?\n/);
  const out: RawServerRecord[] = [];
  for (let i = 0; i < lines.length && out.length < maxCount; i++) {
    const m = lines[i]!.match(/^(\s*)serverName:\s*(.+)$/);
    if (!m) continue;
    const baseIndent = m[1]!.length;
    const name = unquoteYaml(m[2]!);
    if (!name) continue;
    let transport: LocalMcpTransport = 'stdio';
    let command: string | undefined;
    let args: string[] | undefined;
    let url: string | undefined;
    let enabled = true;
    const env: Record<string, string> = {};
    const headers: Record<string, string> = {};

    // Look slightly backward for disabled/enabled within the same plugin item
    for (let k = Math.max(0, i - 6); k < i; k++) {
      const prev = lines[k]!.trim();
      if (/^disabled:\s*true\b/i.test(prev) || /^enabled:\s*false\b/i.test(prev)) enabled = false;
    }

    let subSection: 'none' | 'args' | 'env' | 'headers' = 'none';
    let subIndent = baseIndent;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j]!;
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const indent = line.length - line.trimStart().length;
      if (indent < baseIndent) break;
      if (indent === baseIndent && trimmed.startsWith('- ')) break;
      if (indent === baseIndent) {
        subSection = 'none';
        const kv = trimmed.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
        if (!kv) continue;
        const k = kv[1]!;
        const v = kv[2]!.trim();
        if (k === 'transport') {
          const t = unquoteYaml(v).toLowerCase();
          transport = t === 'sse' ? 'sse' : t === 'http' || t === 'streamable-http' || t === 'remote' ? 'http' : 'stdio';
        } else if (k === 'command') {
          command = unquoteYaml(v);
        } else if (k === 'url' || k === 'endpoint') {
          url = unquoteYaml(v);
        } else if (k === 'enabled' && v === 'false') {
          enabled = false;
        } else if (k === 'disabled' && v === 'true') {
          enabled = false;
        } else if (k === 'args') {
          if (v.startsWith('[') && v.endsWith(']')) args = parseTomlStringArray(v);
          else { args = []; subSection = 'args'; subIndent = indent; }
        } else if (k === 'env') {
          subSection = 'env'; subIndent = indent;
        } else if (k === 'headers') {
          subSection = 'headers'; subIndent = indent;
        }
      } else if (indent > subIndent) {
        if (subSection === 'args' && trimmed.startsWith('- ')) {
          args = args ?? [];
          args.push(unquoteYaml(trimmed.slice(2)));
        } else if (subSection === 'env' || subSection === 'headers') {
          const kv = trimmed.match(/^([^:]+):\s*(.*)$/);
          if (kv) {
            const key = unquoteYaml(kv[1]!);
            const val = unquoteYaml(kv[2]!);
            if (subSection === 'env') env[key] = val;
            else headers[key] = val;
          }
        }
      }
    }
    if (transport === 'stdio' && !command && url) transport = 'http';
    out.push({
      name,
      transport,
      enabled,
      ...(command ? { command } : {}),
      ...(args ? { args } : {}),
      ...(url ? { url } : {}),
      env,
      headers,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Source read / write orchestration
// ---------------------------------------------------------------------------

async function readSourceRecords(
  spec: SourceSpec,
  limits: typeof localMcpLimits,
): Promise<{ exists: boolean; records: RawServerRecord[]; problem?: string }> {
  try {
    const { exists, text } = await readBoundedFile(spec.filePath, limits.maxConfigFileBytes);
    if (!exists || !text.trim()) return { exists, records: [] };
    if (spec.format === 'codex-toml') {
      return { exists: true, records: parseCodexTomlMcp(text, limits.maxServersPerSource) };
    }
    if (spec.format === 'dsh-yaml') {
      return { exists: true, records: parseDshYamlMcp(text, limits.maxServersPerSource) };
    }
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, records: [], problem: 'Configuration root is not a JSON object.' };
    }
    if (spec.format === 'claude-project-json') {
      const projects = parsed.projects as Record<string, { mcpServers?: unknown }> | undefined;
      const entry = spec.projectRoot ? projects?.[spec.projectRoot] : undefined;
      return { exists: Boolean(entry), records: parseMcpServersMap(entry?.mcpServers, limits.maxServersPerSource) };
    }
    if (spec.format === 'opencode-json') {
      return { exists: true, records: parseOpenCodeMcpMap(parsed.mcp, limits.maxServersPerSource) };
    }
    return { exists: true, records: parseMcpServersMap(parsed.mcpServers, limits.maxServersPerSource) };
  } catch (error) {
    return {
      exists: true,
      records: [],
      problem: error instanceof Error ? error.message : 'Could not read configuration file.',
    };
  }
}

function toPublicServer(spec: SourceSpec, rec: RawServerRecord, home: string): LocalMcpServer {
  return {
    id: `${spec.id}:${rec.name}`,
    sourceId: spec.id,
    sourceLabel: spec.label,
    agent: spec.agent,
    scope: spec.scope,
    configPath: displayPath(spec.filePath, home),
    writable: spec.writable,
    name: rec.name,
    transport: rec.transport,
    enabled: rec.enabled,
    ...(rec.command ? { command: rec.command } : {}),
    ...(rec.args ? { args: rec.args } : {}),
    ...(rec.url ? { url: sanitizeUrlForDisplay(rec.url) } : {}),
    ...(rec.cwd ? { cwd: rec.cwd } : {}),
    envKeys: Object.keys(rec.env),
    headerKeys: Object.keys(rec.headers),
    isRhoServer: isRhoManagedServer(rec.name, rec.command, rec.args),
  };
}

export async function listLocalMcpServers(options: LocalMcpOptions = {}): Promise<LocalMcpInventory> {
  const limits = { ...localMcpLimits, ...options.limits };
  const { home, specs } = resolveSpecs(options);
  const sources: LocalMcpSource[] = [];
  const servers: LocalMcpServer[] = [];

  for (const spec of specs) {
    const read = await readSourceRecords(spec, limits);
    // Keep project-mcp always listed (so user can add shared project MCP servers easily),
    // and list every Agent source whose file or parent config directory exists on disk.
    let parentExists = false;
    if (!read.exists && spec.id !== 'project-mcp') {
      try {
        await fs.access(path.dirname(spec.filePath));
        parentExists = true;
      } catch {
        parentExists = false;
      }
    }
    if (!read.exists && !parentExists && spec.id !== 'project-mcp') continue;
    sources.push({
      id: spec.id,
      label: spec.label,
      agent: spec.agent,
      scope: spec.scope,
      path: displayPath(spec.filePath, home),
      exists: read.exists,
      writable: spec.writable,
      format: spec.format,
      serverCount: read.records.length,
      ...(read.problem ? { problem: read.problem } : {}),
    });
    for (const rec of read.records) {
      servers.push(toPublicServer(spec, rec, home));
    }
  }

  return {
    sources,
    servers,
    scannedAt: new Date().toISOString(),
    limits,
  };
}

function needSpec(sourceId: LocalMcpSourceId, options: LocalMcpOptions): { home: string; spec: SourceSpec } {
  const { home, specs } = resolveSpecs(options);
  const spec = specs.find(s => s.id === sourceId);
  requireThat(spec, 'not_found', `Unknown MCP configuration source "${sourceId}".`);
  return { home, spec };
}

function mergeKeyMap(
  existing: Record<string, string>,
  patch: Record<string, string | null> | undefined,
  maxEntries: number,
): Record<string, string> {
  const next = { ...existing };
  if (patch) {
    for (const [rawKey, val] of Object.entries(patch)) {
      const key = rawKey.trim();
      if (!key) continue;
      if (val === null) delete next[key];
      else next[key] = String(val);
    }
  }
  requireThat(Object.keys(next).length <= maxEntries, 'limit', `At most ${maxEntries} entries are allowed.`);
  return next;
}

function serializeMcpServersEntry(rec: RawServerRecord): Record<string, unknown> {
  const entry: Record<string, unknown> = {};
  if (rec.transport === 'stdio') {
    entry.command = rec.command ?? '';
    if (rec.args && rec.args.length > 0) entry.args = rec.args;
    if (rec.cwd) entry.cwd = rec.cwd;
    if (Object.keys(rec.env).length > 0) entry.env = rec.env;
  } else {
    entry.type = rec.transport === 'sse' ? 'sse' : 'http';
    entry.url = rec.url ?? '';
    if (Object.keys(rec.headers).length > 0) entry.headers = rec.headers;
  }
  if (!rec.enabled) entry.disabled = true;
  return entry;
}

function serializeOpenCodeEntry(rec: RawServerRecord): Record<string, unknown> {
  if (rec.transport === 'stdio') {
    return {
      type: 'local',
      command: [rec.command ?? '', ...(rec.args ?? [])],
      ...(Object.keys(rec.env).length > 0 ? { environment: rec.env } : {}),
      enabled: rec.enabled,
    };
  }
  return {
    type: 'remote',
    url: rec.url ?? '',
    ...(Object.keys(rec.headers).length > 0 ? { headers: rec.headers } : {}),
    enabled: rec.enabled,
  };
}

async function writeServerToSpec(
  spec: SourceSpec,
  rec: RawServerRecord | null,
  targetName: string,
  previousName: string | undefined,
  limits: typeof localMcpLimits,
): Promise<void> {
  requireThat(spec.writable, 'invalid', `${spec.label} configuration is read-only in Rho to preserve its custom YAML layout.`);
  const current = await readBoundedFile(spec.filePath, limits.maxConfigFileBytes);

  if (spec.format === 'codex-toml') {
    const nextText = patchCodexTomlMcp(current.text, targetName, rec, previousName);
    await atomicWriteFile(spec.filePath, nextText);
    return;
  }

  let rootObj: Record<string, unknown> = {};
  if (current.exists && current.text.trim()) {
    const parsed = JSON.parse(current.text);
    requireThat(parsed && typeof parsed === 'object' && !Array.isArray(parsed), 'invalid', `${spec.label} JSON root must be an object.`);
    rootObj = parsed as Record<string, unknown>;
  }

  const mutateMap = (mapObj: Record<string, unknown>, serializer: (r: RawServerRecord) => Record<string, unknown>) => {
    if (previousName && previousName !== targetName) delete mapObj[previousName];
    if (rec) {
      mapObj[targetName] = serializer(rec);
    } else {
      delete mapObj[targetName];
    }
  };

  if (spec.format === 'claude-project-json') {
    requireThat(spec.projectRoot, 'invalid', 'Project root is required for Claude Code project MCP configuration.');
    const projects = (rootObj.projects && typeof rootObj.projects === 'object' && !Array.isArray(rootObj.projects)
      ? rootObj.projects
      : {}) as Record<string, Record<string, unknown>>;
    rootObj.projects = projects;
    const projEntry = (projects[spec.projectRoot] && typeof projects[spec.projectRoot] === 'object'
      ? projects[spec.projectRoot]!
      : {}) as Record<string, unknown>;
    projects[spec.projectRoot] = projEntry;
    const mcpServers = (projEntry.mcpServers && typeof projEntry.mcpServers === 'object' && !Array.isArray(projEntry.mcpServers)
      ? projEntry.mcpServers
      : {}) as Record<string, unknown>;
    projEntry.mcpServers = mcpServers;
    mutateMap(mcpServers, serializeMcpServersEntry);
  } else if (spec.format === 'opencode-json') {
    const mcp = (rootObj.mcp && typeof rootObj.mcp === 'object' && !Array.isArray(rootObj.mcp)
      ? rootObj.mcp
      : {}) as Record<string, unknown>;
    rootObj.mcp = mcp;
    mutateMap(mcp, serializeOpenCodeEntry);
  } else {
    const mcpServers = (rootObj.mcpServers && typeof rootObj.mcpServers === 'object' && !Array.isArray(rootObj.mcpServers)
      ? rootObj.mcpServers
      : {}) as Record<string, unknown>;
    rootObj.mcpServers = mcpServers;
    mutateMap(mcpServers, serializeMcpServersEntry);
  }

  await atomicWriteFile(spec.filePath, JSON.stringify(rootObj, null, 2) + '\n');
}

export async function saveLocalMcpServer(input: SaveLocalMcpInput, options: LocalMcpOptions = {}): Promise<LocalMcpInventory> {
  const limits = { ...localMcpLimits, ...options.limits };
  const { spec } = needSpec(input.sourceId, options);
  requireThat(spec.writable, 'invalid', `${spec.label} is read-only in Rho.`);

  const name = input.name.trim();
  requireThat(SERVER_NAME_RE.test(name), 'invalid', 'Server name must start with a letter or digit and use only letters, digits, ., _, :, @, /, or - (max 96 characters).');
  requireThat(input.transport === 'stdio' || input.transport === 'http' || input.transport === 'sse', 'invalid', 'Transport must be stdio, http, or sse.');

  const prevKey = input.previousName?.trim() || name;
  const existing = (await readSourceRecords(spec, limits)).records.find(r => r.name === prevKey) ?? null;

  let command: string | undefined;
  let args: string[] | undefined;
  let url: string | undefined;
  let cwd: string | undefined;
  if (input.transport === 'stdio') {
    command = (input.command ?? '').trim();
    requireThat(command.length > 0, 'invalid', 'Command is required for a stdio MCP server.');
    args = (input.args ?? []).map(a => String(a)).filter(a => a.length > 0);
    requireThat(args.length <= limits.maxArgsCount, 'limit', `At most ${limits.maxArgsCount} command arguments are allowed.`);
    cwd = input.cwd?.trim() || undefined;
  } else {
    url = (input.url ?? '').trim();
    requireThat(/^https?:\/\//i.test(url), 'invalid', 'HTTP/SSE MCP servers require a valid http:// or https:// URL.');
    // If the user didn't change a redacted URL on edit, preserve the real on-disk URL!
    if (existing?.url && sanitizeUrlForDisplay(existing.url) === url) {
      url = existing.url;
    }
  }

  const nextRec: RawServerRecord = {
    name,
    transport: input.transport,
    enabled: input.enabled ?? existing?.enabled ?? true,
    ...(command ? { command } : {}),
    ...(args ? { args } : {}),
    ...(url ? { url } : {}),
    ...(cwd ? { cwd } : {}),
    env: mergeKeyMap(existing?.env ?? {}, input.env, limits.maxEnvEntries),
    headers: mergeKeyMap(existing?.headers ?? {}, input.headers, limits.maxEnvEntries),
  };

  await writeServerToSpec(spec, nextRec, name, input.previousName?.trim(), limits);
  return listLocalMcpServers(options);
}

export async function toggleLocalMcpServer(
  input: { sourceId: LocalMcpSourceId; name: string; enabled: boolean },
  options: LocalMcpOptions = {},
): Promise<LocalMcpInventory> {
  const limits = { ...localMcpLimits, ...options.limits };
  const { spec } = needSpec(input.sourceId, options);
  requireThat(spec.writable, 'invalid', `${spec.label} is read-only in Rho.`);
  const existing = (await readSourceRecords(spec, limits)).records.find(r => r.name === input.name);
  requireThat(existing, 'not_found', `MCP server "${input.name}" was not found in ${spec.label}.`);
  await writeServerToSpec(spec, { ...existing, enabled: Boolean(input.enabled) }, existing.name, undefined, limits);
  return listLocalMcpServers(options);
}

export async function removeLocalMcpServer(
  input: { sourceId: LocalMcpSourceId; name: string },
  options: LocalMcpOptions = {},
): Promise<LocalMcpInventory> {
  const limits = { ...localMcpLimits, ...options.limits };
  const { spec } = needSpec(input.sourceId, options);
  requireThat(spec.writable, 'invalid', `${spec.label} is read-only in Rho.`);
  await writeServerToSpec(spec, null, input.name, undefined, limits);
  return listLocalMcpServers(options);
}

export async function syncLocalMcpServer(
  input: { fromSourceId: LocalMcpSourceId; name: string; toSourceId: LocalMcpSourceId; targetName?: string },
  options: LocalMcpOptions = {},
): Promise<LocalMcpInventory> {
  const limits = { ...localMcpLimits, ...options.limits };
  const from = needSpec(input.fromSourceId, options).spec;
  const to = needSpec(input.toSourceId, options).spec;
  requireThat(to.writable, 'invalid', `${to.label} is read-only in Rho.`);
  const rec = (await readSourceRecords(from, limits)).records.find(r => r.name === input.name);
  requireThat(rec, 'not_found', `MCP server "${input.name}" was not found in ${from.label}.`);
  const targetName = (input.targetName ?? rec.name).trim();
  requireThat(SERVER_NAME_RE.test(targetName), 'invalid', 'Invalid target server name.');
  await writeServerToSpec(to, { ...rec, name: targetName }, targetName, undefined, limits);
  return listLocalMcpServers(options);
}

// ---------------------------------------------------------------------------
// Explicit user-triggered MCP handshake & tools/list test (never auto-run)
// ---------------------------------------------------------------------------

function extractTools(result: unknown): TestLocalMcpTool[] {
  const list = (result as { tools?: unknown[] } | null)?.tools;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 80).flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const obj = item as Record<string, unknown>;
    if (typeof obj.name !== 'string') return [];
    return [{
      name: obj.name,
      ...(typeof obj.description === 'string' && obj.description.trim()
        ? { description: obj.description.trim().slice(0, 180) }
        : {}),
    }];
  });
}

function testStdioMcp(rec: RawServerRecord, limits: typeof localMcpLimits): Promise<TestLocalMcpResult> {
  const started = Date.now();
  return new Promise(resolve => {
    if (!rec.command) {
      resolve({ ok: false, transport: 'stdio', latencyMs: 0, error: 'No command configured.' });
      return;
    }
    let settled = false;
    const child = spawnProgram(rec.command, rec.args ?? [], {
      cwd: rec.cwd || os.homedir(),
      env: { ...process.env, ...rec.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdoutBuf = '';
    let stderrBuf = '';
    let protocolVersion: string | undefined;
    let serverInfo: { name: string; version?: string } | undefined;
    let initDone = false;

    const finish = (result: TestLocalMcpResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      endProgram(child);
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({
        ok: initDone,
        transport: 'stdio',
        latencyMs: Date.now() - started,
        ...(protocolVersion ? { protocolVersion } : {}),
        ...(serverInfo ? { serverInfo } : {}),
        ...(initDone
          ? { note: 'Handshake succeeded, but tools/list timed out.' }
          : { error: `Timed out after ${Math.round(limits.testTimeoutMs / 1000)}s waiting for MCP initialize response.${stderrBuf.trim() ? ' ' + stderrBuf.trim().slice(0, 220) : ''}` }),
      });
    }, limits.testTimeoutMs);

    const handleMessage = (msg: Record<string, unknown>) => {
      if (msg.id === 1) {
        if (msg.error) {
          const errMsg = typeof (msg.error as { message?: string }).message === 'string'
            ? (msg.error as { message: string }).message
            : 'Initialize returned an error.';
          finish({ ok: false, transport: 'stdio', latencyMs: Date.now() - started, error: errMsg });
          return;
        }
        const res = (msg.result ?? {}) as { protocolVersion?: string; serverInfo?: { name?: string; version?: string } };
        protocolVersion = typeof res.protocolVersion === 'string' ? res.protocolVersion : undefined;
        if (res.serverInfo?.name) {
          serverInfo = {
            name: res.serverInfo.name,
            ...(res.serverInfo.version ? { version: res.serverInfo.version } : {}),
          };
        }
        initDone = true;
        try {
          child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
          child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
        } catch {
          finish({ ok: true, transport: 'stdio', latencyMs: Date.now() - started, protocolVersion, serverInfo });
        }
      } else if (msg.id === 2) {
        const tools = msg.error ? [] : extractTools(msg.result);
        finish({
          ok: true,
          transport: 'stdio',
          latencyMs: Date.now() - started,
          ...(protocolVersion ? { protocolVersion } : {}),
          ...(serverInfo ? { serverInfo } : {}),
          toolCount: tools.length,
          tools,
        });
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      if (stdoutBuf.length > limits.maxOutputBytes * 4) stdoutBuf = stdoutBuf.slice(-limits.maxOutputBytes * 2);
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          const msg = JSON.parse(trimmed) as Record<string, unknown>;
          if (msg && typeof msg === 'object') handleMessage(msg);
        } catch {
          /* ignore non-JSON log lines printed before JSON-RPC frames */
        }
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBuf.length < limits.maxOutputBytes) stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(0, limits.maxOutputBytes);
    });
    child.on('error', error => {
      finish({
        ok: false,
        transport: 'stdio',
        latencyMs: Date.now() - started,
        error: error.message,
      });
    });
    child.on('close', code => {
      if (!settled) {
        finish({
          ok: initDone,
          transport: 'stdio',
          latencyMs: Date.now() - started,
          ...(protocolVersion ? { protocolVersion } : {}),
          ...(serverInfo ? { serverInfo } : {}),
          ...(initDone
            ? {}
            : { error: `Process exited (code ${code ?? 'null'}) before completing MCP handshake.${stderrBuf.trim() ? ' ' + stderrBuf.trim().slice(0, 240) : ''}` }),
        });
      }
    });

    try {
      child.stdin?.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'rho-mcp-probe', version: '1.0.0' },
        },
      }) + '\n');
    } catch (error) {
      finish({
        ok: false,
        transport: 'stdio',
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : 'Failed to write initialize request.',
      });
    }
  });
}

function parseJsonOrSse(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    try { return JSON.parse(trimmed) as Record<string, unknown>; } catch { return null; }
  }
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload.startsWith('{')) continue;
    try { return JSON.parse(payload) as Record<string, unknown>; } catch { /* continue */ }
  }
  return null;
}

async function testHttpMcp(rec: RawServerRecord, limits: typeof localMcpLimits): Promise<TestLocalMcpResult> {
  const started = Date.now();
  if (!rec.url) return { ok: false, transport: rec.transport, latencyMs: 0, error: 'No URL configured.' };
  const baseHeaders: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...rec.headers,
  };
  try {
    const res = await fetch(rec.url, {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'rho-mcp-probe', version: '1.0.0' },
        },
      }),
      signal: AbortSignal.timeout(limits.testTimeoutMs),
    });
    const text = (await res.text()).slice(0, limits.maxOutputBytes * 2);
    const parsed = parseJsonOrSse(text);
    if (res.ok && parsed && 'result' in parsed) {
      const initResult = parsed.result as { protocolVersion?: string; serverInfo?: { name?: string; version?: string } };
      const sessionId = res.headers.get('mcp-session-id');
      let tools: TestLocalMcpTool[] | undefined;
      try {
        const listRes = await fetch(rec.url, {
          method: 'POST',
          headers: { ...baseHeaders, ...(sessionId ? { 'mcp-session-id': sessionId } : {}) },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
          signal: AbortSignal.timeout(Math.min(6000, limits.testTimeoutMs)),
        });
        if (listRes.ok) {
          const listParsed = parseJsonOrSse((await listRes.text()).slice(0, limits.maxOutputBytes * 4));
          if (listParsed && 'result' in listParsed) tools = extractTools(listParsed.result);
        }
      } catch {
        /* handshake already succeeded */
      }
      return {
        ok: true,
        transport: rec.transport,
        latencyMs: Date.now() - started,
        status: res.status,
        ...(typeof initResult?.protocolVersion === 'string' ? { protocolVersion: initResult.protocolVersion } : {}),
        ...(initResult?.serverInfo?.name ? { serverInfo: { name: initResult.serverInfo.name, ...(initResult.serverInfo.version ? { version: initResult.serverInfo.version } : {}) } } : {}),
        ...(tools ? { toolCount: tools.length, tools } : {}),
      };
    }
    // Legacy SSE-only servers often reject POST with 405 or 404 on the SSE stream URL; probe reachability cleanly.
    if (res.status === 405 || rec.transport === 'sse') {
      const sseRes = await fetch(rec.url, {
        method: 'GET',
        headers: { accept: 'text/event-stream', ...rec.headers },
        signal: AbortSignal.timeout(Math.min(5000, limits.testTimeoutMs)),
      });
      await sseRes.body?.cancel().catch(() => {});
      if (sseRes.ok) {
        return {
          ok: true,
          transport: 'sse',
          latencyMs: Date.now() - started,
          status: sseRes.status,
          note: 'SSE endpoint reachable (legacy SSE transport).',
        };
      }
    }
    return {
      ok: false,
      transport: rec.transport,
      latencyMs: Date.now() - started,
      status: res.status,
      error: `HTTP ${res.status}${res.statusText ? ' ' + res.statusText : ''}`,
    };
  } catch (error) {
    return {
      ok: false,
      transport: rec.transport,
      latencyMs: Date.now() - started,
      error: error instanceof Error ? error.message : 'Request failed.',
    };
  }
}

export async function testLocalMcpServer(
  input: { sourceId: LocalMcpSourceId; name: string },
  options: LocalMcpOptions = {},
): Promise<TestLocalMcpResult> {
  const limits = { ...localMcpLimits, ...options.limits };
  const { spec } = needSpec(input.sourceId, options);
  const rec = (await readSourceRecords(spec, limits)).records.find(r => r.name === input.name);
  requireThat(rec, 'not_found', `MCP server "${input.name}" was not found in ${spec.label}.`);
  if (rec.transport === 'stdio') return testStdioMcp(rec, limits);
  if (rec.transport === 'http' || rec.transport === 'sse') return testHttpMcp(rec, limits);
  return { ok: false, transport: rec.transport, latencyMs: 0, error: 'Unsupported MCP server transport.' };
}
