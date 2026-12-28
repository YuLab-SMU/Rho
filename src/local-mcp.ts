import { commitConfig, checkVersion, readConfig, type Config } from './local-mcp/file.js';
import { jsonRoot, patchJson } from './local-mcp/json.js';
import { parseCodexTomlMcp, patchCodexTomlMcp } from './local-mcp/toml.js';
import { parseDshYamlMcp } from './local-mcp/yaml.js';
export { parseCodexTomlMcp, patchCodexTomlMcp, parseDshYamlMcp };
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
  version?: string;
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
  expectedVersion?: string;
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

export interface SourceSpec {
  id: LocalMcpSourceId;
  label: string;
  agent: string;
  scope: 'project' | 'user';
  filePath: string;
  writable: boolean;
  format: LocalMcpConfigFormat;
  projectRoot?: string;
}

export interface RawServerRecord {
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

function asStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = Object.create(null);
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
  }
  return { ...out };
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

function readRecords(spec: SourceSpec, text: string, maxCount: number): RawServerRecord[] {
  if (!text.trim()) return [];
  if (spec.format === 'codex-toml') return parseCodexTomlMcp(text, maxCount);
  if (spec.format === 'dsh-yaml') return parseDshYamlMcp(text, maxCount);
  const parsed = jsonRoot(text);
  if (spec.format === 'opencode-json') return parseOpenCodeMcpMap(parsed.mcp, maxCount);
  const projects = parsed.projects as Record<string, { mcpServers?: unknown }> | undefined;
  const map = spec.format === 'claude-project-json' ? projects?.[spec.projectRoot!]?.mcpServers : parsed.mcpServers;
  return parseMcpServersMap(map, maxCount);
}

async function readSourceRecords(spec: SourceSpec, limits: typeof localMcpLimits) {
  try {
    const current = await readConfig(spec, limits.maxConfigFileBytes);
    const records = readRecords(spec, current.text, limits.maxServersPerSource + 1);
    const problem = records.length > limits.maxServersPerSource ? 'Only the first configured servers are shown. The server limit was reached.' : undefined;
    const exists = spec.format === 'claude-project-json' && current.text.trim()
      ? Boolean((jsonRoot(current.text).projects as Record<string, unknown>)?.[spec.projectRoot!]) : current.exists;
    return { exists, version: current.version, records: records.slice(0, limits.maxServersPerSource), problem };
  } catch (error) {
    return { exists: true, version: undefined, records: [], problem: error instanceof Fault ? error.message : 'Could not read configuration file.' };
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
      version: read.version,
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
  const next: Record<string, string> = Object.assign(Object.create(null), existing);
  if (patch) {
    for (const [rawKey, val] of Object.entries(patch)) {
      const key = rawKey.trim();
      if (!key) continue;
      if (val === null) delete next[key];
      else next[key] = String(val);
    }
  }
  requireThat(Object.keys(next).length <= maxEntries, 'limit', `At most ${maxEntries} entries are allowed.`);
  return { ...next };
}

async function forEdit(spec: SourceSpec, limits: typeof localMcpLimits, expected?: string) {
  requireThat(spec.writable, 'invalid', spec.label + ' is read-only in Rho.');
  const current = await readConfig(spec, limits.maxConfigFileBytes);
  checkVersion(current, expected);
  const records = readRecords(spec, current.text, limits.maxServersPerSource + 1);
  requireThat(records.length <= limits.maxServersPerSource, 'limit', 'Cannot edit a partial server list.');
  return { current, records };
}

async function writeServerToSpec(spec: SourceSpec, current: Config, limits: typeof localMcpLimits,
  name: string, rec: RawServerRecord | null, previousName?: string, toggleOnly = false) {
  const result = spec.format === 'codex-toml'
    ? patchCodexTomlMcp(current.text, name, rec, previousName, toggleOnly)
    : patchJson(current.text, spec, name, rec, previousName, toggleOnly);
  const records = readRecords(spec, result, limits.maxServersPerSource + 1);
  requireThat(records.length <= limits.maxServersPerSource, 'limit', 'The update would exceed the server limit.');
  const written = records.find(r => r.name === name);
  requireThat(rec ? written?.enabled === rec.enabled : !written, 'invalid', 'Cannot verify the requested server change.');
  await commitConfig(spec, current, result, limits.maxConfigFileBytes);
}

export async function saveLocalMcpServer(input: SaveLocalMcpInput, options: LocalMcpOptions = {}): Promise<LocalMcpInventory> {
  const limits = { ...localMcpLimits, ...options.limits };
  const { spec } = needSpec(input.sourceId, options);
  requireThat(spec.writable, 'invalid', `${spec.label} is read-only in Rho.`);

  const name = input.name.trim();
  requireThat(SERVER_NAME_RE.test(name), 'invalid', 'Server name must start with a letter or digit and use only letters, digits, ., _, :, @, /, or - (max 96 characters).');
  requireThat(input.transport === 'stdio' || input.transport === 'http' || input.transport === 'sse', 'invalid', 'Transport must be stdio, http, or sse.');

  const prevKey = input.previousName?.trim() || name;
  const { current, records } = await forEdit(spec, limits, input.expectedVersion);
  const existing = records.find(r => r.name === prevKey);
  requireThat(!input.previousName || existing, 'conflict', 'The original MCP server is missing. Refresh the list.');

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

  await writeServerToSpec(spec, current, limits, name, nextRec, prevKey);
  return listLocalMcpServers(options);
}

export async function toggleLocalMcpServer(
  input: { sourceId: LocalMcpSourceId; name: string; enabled: boolean; expectedVersion?: string },
  options: LocalMcpOptions = {},
): Promise<LocalMcpInventory> {
  const limits = { ...localMcpLimits, ...options.limits };
  const { spec } = needSpec(input.sourceId, options);
  requireThat(spec.writable, 'invalid', `${spec.label} is read-only in Rho.`);
  const { current, records } = await forEdit(spec, limits, input.expectedVersion);
  const existing = records.find(r => r.name === input.name);
  requireThat(existing, 'not_found', `MCP server "${input.name}" was not found in ${spec.label}.`);
  await writeServerToSpec(spec, current, limits, existing.name, { ...existing, enabled: input.enabled }, existing.name, true);
  return listLocalMcpServers(options);
}

export async function removeLocalMcpServer(
  input: { sourceId: LocalMcpSourceId; name: string; expectedVersion?: string },
  options: LocalMcpOptions = {},
): Promise<LocalMcpInventory> {
  const limits = { ...localMcpLimits, ...options.limits };
  const { spec } = needSpec(input.sourceId, options);
  requireThat(spec.writable, 'invalid', `${spec.label} is read-only in Rho.`);
  const { current } = await forEdit(spec, limits, input.expectedVersion);
  await writeServerToSpec(spec, current, limits, input.name, null);
  return listLocalMcpServers(options);
}

export async function syncLocalMcpServer(
  input: { fromSourceId: LocalMcpSourceId; name: string; toSourceId: LocalMcpSourceId; targetName?: string; expectedVersion?: string; fromVersion?: string },
  options: LocalMcpOptions = {},
): Promise<LocalMcpInventory> {
  const limits = { ...localMcpLimits, ...options.limits };
  const from = needSpec(input.fromSourceId, options).spec;
  const to = needSpec(input.toSourceId, options).spec;
  requireThat(to.writable, 'invalid', `${to.label} is read-only in Rho.`);
  const source = await readConfig(from, limits.maxConfigFileBytes);
  checkVersion(source, input.fromVersion);
  const rec = readRecords(from, source.text, limits.maxServersPerSource).find(r => r.name === input.name);
  requireThat(rec, 'not_found', `MCP server "${input.name}" was not found in ${from.label}.`);
  const targetName = (input.targetName ?? rec.name).trim();
  requireThat(SERVER_NAME_RE.test(targetName), 'invalid', 'Invalid target server name.');
  const { current } = await forEdit(to, limits, input.expectedVersion);
  await writeServerToSpec(to, current, limits, targetName, { ...rec, name: targetName });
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
