export const localMcpLimits = {
  maxConfigFileBytes: 2 * 1024 * 1024,
  maxServersPerSource: 200,
  maxNameLength: 96,
  maxArgsCount: 64,
  maxEnvEntries: 64,
  testTimeoutMs: 12_000,
  maxOutputBytes: 16_384,
};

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
