export type RhoProcessRole = 'rho-service' | 'kernel-supervisor' | 'kernel-runner' | 'core-host';
export type RhoProcessHealth = 'healthy' | 'stale-build' | 'detached' | 'orphaned';

export interface StaleRecordEntry {
  kind: 'process' | 'running' | 'lease';
  path: string;
  pid: number | null;
  reason: 'exited' | 'pid-reused' | 'invalid';
}

export interface RhoProcessEntry {
  pid: number;
  ppid?: number | null;
  childPid?: number | null;
  role: RhoProcessRole;
  health: RhoProcessHealth;
  reason: string;
  source: Array<'registry' | 'running' | 'lease' | 'os'>;
  registered: boolean;
  osVerified: boolean;
  startedAt?: string;
  detachedAt?: string | null;
  uptimeMs?: number;
  profile?: string;
  stateDir?: string;
  url?: string;
  projectRoot?: string;
  sessionId?: string;
  language?: 'r' | 'python';
  notebook?: string;
  buildId?: string;
  currentBuildId?: string;
  staleBuild?: boolean;
  leaseFile?: string;
  socketPath?: string;
  ephemeral?: boolean;
  command?: string;
}

export interface RhoProcessReport {
  generatedAt: string;
  osScanAvailable: boolean;
  processes: RhoProcessEntry[];
  staleRecords: StaleRecordEntry[];
  orphanSockets: string[];
  summary: {
    total: number;
    healthy: number;
    staleBuild: number;
    detached: number;
    orphaned: number;
    staleRecords: number;
    orphanSockets: number;
  };
}

export interface PruneAction {
  kind: 'process' | 'stale-record' | 'orphan-socket';
  target: string;
  pid?: number;
  childPid?: number | null;
  role?: RhoProcessRole;
  health?: RhoProcessHealth;
  reason: string;
  result?: 'stopped' | 'removed' | 'failed' | 'skipped';
  method?: string;
  detail?: string;
}

export interface PruneReport {
  dryRun: boolean;
  generatedAt: string;
  candidates: PruneAction[];
  applied: PruneAction[];
  report: RhoProcessReport;
}

export const localAppIcons = [
  'grid', 'server', 'chart', 'prompt', 'globe', 'layers', 'spark', 'monitor', 'workflow',
] as const;
export type LocalAppIcon = typeof localAppIcons[number];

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

export interface BrowserRuntimeInfo {
  pid: number;
  url: string;
  stateDir: string;
  version: string;
  buildId: string;
  gitCommit: string | null;
  pluginsCommit: string | null;
  origin: 'desktop-app' | 'source-checkout' | 'global-npm' | 'local-package';
  packageRoot: string;
  startedAt: string | null;
  staleBuild: boolean;
  originMismatch: boolean;
  currentVersion: string;
  currentBuildId: string;
  currentGitCommit: string | null;
  plugins: Record<string, string>;
}

export interface BrowserProjectActivityState {
  state: 'working' | 'waiting' | 'connected' | null;
  runningConversations: number;
  waitingConversations: number;
  connectedExternal: number;
  workingExternal: number;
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
