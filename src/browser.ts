import { ObservationClient, httpObservation, type observationLimits, type ConversationDelta, type FullSnapshot, type FullSnapshotInput, type WorkspaceSnapshot } from './observation.js';

// This entry deliberately imports neither Node, the DOM nor optional owners.
// A tab opened on this machine needs no credential: the service authorizes the same-origin
// request as the local person. `token` is present only for a deliberately narrowed link.
export interface BrowserConnection { url: string; token?: string; expiresAt?: string; methods?: string[]; principalId?: string; root?: string; rootLabel?: string }
export interface SourceFolder { id: string; root: string; name: string }
export interface FolderSelection extends SourceFolder { selectionId: string; empty?: boolean }
export type ProjectSummary = RhoOutput<'project.list'>[number];
import type { EntryPresentation, PluginPresentation } from '@rho-workspace/plugin-contracts';
import type { RhoInput, RhoMethod, RhoOperationError, RhoOutput } from './contracts/contract.generated.js';
import type { TaskMapState } from './task-frame.js';
import type { StickyIntentInputNote, StickyIntentItem, StickyIntentResult } from './conversation/sticky-intent.js';
export type { TaskMapState } from './task-frame.js';
export type { StickyIntentInputNote, StickyIntentItem, StickyIntentResult };
export type { EntryPresentation, PluginPresentation } from '@rho-workspace/plugin-contracts';
export interface NativeAvailability { state: 'present' | 'missing' | 'unknown'; tool: string; scope: string; checkedAt: string; methods: string[]; title?: string; body?: string }
export interface PluginSkill { id: string; version: string; digest: string; presentation?: EntryPresentation }
// These were hand-written copies of the wire contract. They are derived from the one
// generated contract (src/contracts/contract.generated.ts), so the shell cannot compile against
// a field the service does not return. Only genuinely local view-model shapes stay
// hand-written here (project bootstrap, folder selection, presentation hints).
type Catalog = RhoOutput<'capability.list'>;
export type CapabilityPlugin = Catalog['plugins'][number];
export type CapabilityOperation = Catalog['operations'][number];
export type CapabilityAction = Catalog['actions'][number];
export type ComponentDescriptor = Catalog['components'][number];
// `observation.snapshot.catalog` and `capability.list` carry the same catalog; only
// the direct operation adds the Core host report. The shell reads the snapshot form.
export type CapabilityCatalog = WorkspaceSnapshot['catalog'];
export type CapabilityList = Catalog;
export type DocumentSummary = WorkspaceSnapshot['documents'][number];
export type DocumentChange = { changeId: string; expectedRevision: number };
export type DocumentBuffer = RhoOutput<'document.read'>;
export type DocumentReceipt = NonNullable<DocumentBuffer['receipt']>;
export type DocumentHistoryEntry = NonNullable<DocumentBuffer['history']>[number];
export type DocumentHistory = RhoOutput<'document.history'>;
// A view binding names either a resource version or a document: a document at an
// exact version, or the live shared buffer of one.
export type DocumentBinding = { id: string; version: string } | { documentId: string; version: number } | { kind: 'live-document'; documentId: string };
export type ResourceSummary = RhoOutput<'resource.read'>['resource'];
// A view as the shell draws it: the contract's view fields, with bindings kept as the
// owner-facing union so both a resource and a live document binding are allowed.
export type ViewDescription = { id: string; component: string; version: string; props: Record<string, unknown>; bindings: Record<string, DocumentBinding>; selection?: string[]; protected?: boolean; presentation?: { emphasis: 'normal' | 'highlight' } };
export type GroupPresentation = NonNullable<Extract<RhoOutput<'composition.apply'>['nodes'][number], { kind: 'group' }>['presentation']>;
// A stored layout is either the legacy put record or the current structured one. The
// shell reads only the facts both carry, so this is a rendering projection of the
// contract value rather than a second definition of it.
export type CompositionSummary = {
  compositionId: string; version: number; availability?: Record<string, unknown>; author?: string; acknowledgedAt?: string;
  title?: string;
  purpose?: string;
  linkedSessionId?: string;
  linkedTaskId?: string;
  createdBy?: string;
  createdAt?: string;
  collaborators?: Array<{ principal: string; role: 'creator' | 'collaborator'; firstAt: string; lastAt: string }>;
  views: ViewDescription[];
  rootId?: string;
  nodes?: Extract<RhoOutput<'composition.apply'>['nodes'][number], { kind: 'group' | 'view' }>[];
};
export type StoredComposition = RhoOutput<'composition.read'>;
export type { WorkspaceSnapshot };
export type TablePage = RhoOutput<'data.page'>;
export type SelectionChannel = RhoOutput<'interaction.selection.read'>;
export type SelectionScope = RhoInput<'interaction.selection.read'>['scope'];
export type SelectionValue = SelectionChannel['selection'];
export type TaskMapResponse = RhoOutput<'task.map.read'>;
export type ProjectRuns = RhoOutput<'project.runs'>;
export type ProjectEntries = RhoOutput<'project.entries'>;
export type DoctorReport = RhoOutput<'project.doctor'>;

import type {
  BrowserProjectActivityState, BrowserRuntimeInfo,
  LocalAppIcon, LocalAppSummary, SaveLocalAppInput as AppInput, RhoProcessReport, PruneReport,
} from './browser-management-types.js';
export type {
  BrowserProjectActivityState, BrowserRuntimeInfo,
  LocalAppIcon, LocalAppSummary,
  RhoProcessRole as BrowserProcessRole, RhoProcessHealth as BrowserProcessHealth, RhoProcessEntry as BrowserProcessEntry,
  StaleRecordEntry as BrowserProcessStaleRecord, PruneAction as BrowserProcessAction,
} from './browser-management-types.js';

export interface BrowserProcessReport extends RhoProcessReport {
  currentPid: number;
  currentStateDir: string;
  currentUrl: string;
}
export interface BrowserProcessPruneReport extends PruneReport {
  stopped?: boolean;
  report: BrowserProcessReport;
}
export interface BrowserProcessRestartReply {
  restarting: boolean;
  reason?: string;
  previousPid: number;
  stateDir: string;
  url: string;
  buildId?: string;
}
export interface SaveLocalAppInput extends AppInput {
  icon?: LocalAppIcon;
}
import type { LocalMcpSourceId, LocalMcpInventory as ServerInventory, SaveLocalMcpInput as ServerInput,
  TestLocalMcpResult } from './local-mcp/types.js';
export type { LocalMcpSourceId, LocalMcpTransport, LocalMcpSource as LocalMcpSourceSummary,
  LocalMcpServer as LocalMcpServerSummary, TestLocalMcpResult } from './local-mcp/types.js';
export type LocalMcpInventory = Omit<ServerInventory, 'limits'>;
export type SaveLocalMcpInput = ServerInput & { projectId?: string };
// The error half of the envelope comes from the contract's published error object.

// Owner paths carry the host separator, so a Windows root arrives as C:\work\atlas.
// Display helpers accept either separator instead of assuming '/'.
const separator = /[\\/]/;
export function lastSegment(value: string) { return value.split(separator).filter(Boolean).at(-1) ?? ''; }
// True when child sits below parent. Compares whole segments, so /work/atlas is not
// read as a parent of /work/atlas-old.
export function beneath(child: string, parent: string) {
  if (!parent || child === parent) return false;
  const head = parent.endsWith('/') || parent.endsWith('\\') ? parent : parent + (parent.includes('\\') ? '\\' : '/');
  return child.startsWith(head);
}
// navigator.platform is deprecated; userAgentData.platform replaces it but Safari
// and Firefox still omit it, so callers pass whichever string they have. iPadOS
// reports MacIntel while userAgentData reports iOS, so both spellings have to
// resolve to an Apple keyboard carrying ⌘.
export type Platform = 'macos' | 'ios' | 'other';
export function platformKind(reported: string | undefined): Platform {
  const value = (reported ?? '').toLowerCase();
  if (/iphone|ipad|ipod|ios/.test(value)) return 'ios';
  if (/mac/.test(value)) return 'macos';
  return 'other';
}

export type ApiFailure = RhoOperationError;
export class BrowserApiError extends Error {
  readonly fatal: boolean;
  constructor(public error: ApiFailure) { super(error.message); this.fatal = ['unauthorized', 'scope', 'origin'].includes(error.kind); }
}
export class BrowserClient {
  constructor(private readonly connection: BrowserConnection, private readonly fetcher: typeof fetch = fetch) {}
  static async pair(url: string, code: string, fetcher: typeof fetch = fetch): Promise<BrowserConnection> {
    const response = await fetcher(new URL('/api/browser/pair', url), { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }), signal: AbortSignal.timeout(15000) });
    const result = await response.json();
    if (!result.ok) throw new BrowserApiError(result.error);
    return { url: new URL(url).origin, ...result.value };
  }
  call(method: 'project.graph.read', input: { projectId: string; knownRevision?: never; claimsOnly?: never; knownTurns?: never }): Promise<Extract<RhoOutput<'project.graph.read'>, { turns: unknown }>>;
  call(method: 'observation.snapshot', input: FullSnapshotInput, signal?: AbortSignal): Promise<FullSnapshot>;
  call<M extends RhoMethod>(method: M, input: RhoInput<M>, signal?: AbortSignal): Promise<RhoOutput<M>>;
  async call<M extends RhoMethod>(method: M, input: RhoInput<M>, signal?: AbortSignal): Promise<RhoOutput<M>> {
    // Native browser fetch must not receive this client as its receiver.
    const fetcher = this.fetcher;
    const response = await fetcher(new URL('/api/v2/' + method, this.connection.url), {
      method: 'POST', credentials: 'omit', headers: { ...(this.connection.token ? { authorization: 'Bearer ' + this.connection.token } : {}), 'content-type': 'application/json', 'x-rho-turn-version': '2' },
      body: JSON.stringify(input), signal: signal ?? AbortSignal.timeout(30000),
    });
    const result = await response.json();
    if (!result.ok) throw new BrowserApiError(result.error);
    return result.value as RhoOutput<M>;
  }
  async projectDefaults(signal?: AbortSignal): Promise<{ root: string; label: string }> {
    return this.browserPost('/api/browser/projects/defaults', {}, signal);
  }
  async processes(input: { scanOs?: boolean } = {}, signal?: AbortSignal): Promise<BrowserProcessReport> {
    return this.browserPost('/api/browser/processes/list', input, signal);
  }
  async pruneProcesses(input: { apply?: boolean; includeDetached?: boolean; pid?: number; scanOs?: boolean }, signal?: AbortSignal): Promise<BrowserProcessPruneReport> {
    return this.browserPost('/api/browser/processes/prune', input, signal);
  }
  async restartService(input: { ifStale?: boolean; stopSessions?: boolean } = {}, signal?: AbortSignal): Promise<BrowserProcessRestartReply> {
    return this.browserPost('/api/browser/processes/restart', input, signal);
  }
  async localAppsList(signal?: AbortSignal): Promise<{ apps: LocalAppSummary[] }> {
    return this.browserPost('/api/browser/apps/list', {}, signal);
  }
  async localAppOpen(input: { id: string; projectId?: string; restart?: boolean }, signal?: AbortSignal): Promise<{ app: LocalAppSummary; embedUrl?: string }> {
    return this.browserPost('/api/browser/apps/open', input, signal);
  }
  async localAppStop(input: { id: string }, signal?: AbortSignal): Promise<{ app: LocalAppSummary | null; apps: LocalAppSummary[] }> {
    return this.browserPost('/api/browser/apps/stop', input, signal);
  }
  async localAppSave(input: SaveLocalAppInput, signal?: AbortSignal): Promise<{ app: LocalAppSummary; apps: LocalAppSummary[] }> {
    return this.browserPost('/api/browser/apps/save', input as unknown as Record<string, unknown>, signal);
  }
  async localAppRemove(input: { id: string }, signal?: AbortSignal): Promise<{ apps: LocalAppSummary[] }> {
    return this.browserPost('/api/browser/apps/remove', input, signal);
  }
  async localMcpList(input: { projectId?: string } = {}, signal?: AbortSignal): Promise<LocalMcpInventory> {
    return this.browserPost('/api/browser/mcp/list', input, signal);
  }
  async localMcpSave(input: SaveLocalMcpInput, signal?: AbortSignal): Promise<LocalMcpInventory> {
    return this.browserPost('/api/browser/mcp/save', input as unknown as Record<string, unknown>, signal);
  }
  async localMcpToggle(input: { expectedVersion?: string; projectId?: string; sourceId: LocalMcpSourceId; name: string; enabled: boolean }, signal?: AbortSignal): Promise<LocalMcpInventory> {
    return this.browserPost('/api/browser/mcp/toggle', input, signal);
  }
  async localMcpRemove(input: { expectedVersion?: string; projectId?: string; sourceId: LocalMcpSourceId; name: string }, signal?: AbortSignal): Promise<LocalMcpInventory> {
    return this.browserPost('/api/browser/mcp/remove', input, signal);
  }
  async localMcpSync(input: { expectedVersion?: string; fromVersion?: string; projectId?: string; fromSourceId: LocalMcpSourceId; toSourceId: LocalMcpSourceId; name: string; targetName?: string }, signal?: AbortSignal): Promise<LocalMcpInventory> {
    return this.browserPost('/api/browser/mcp/sync', input, signal);
  }
  async localMcpTest(input: { projectId?: string; sourceId: LocalMcpSourceId; name: string }, signal?: AbortSignal): Promise<TestLocalMcpResult> {
    return this.browserPost('/api/browser/mcp/test', input, signal);
  }
  async runtimeInfo(signal?: AbortSignal): Promise<BrowserRuntimeInfo> {
    return this.browserPost('/api/browser/processes/runtime', {}, signal);
  }
  async projectsActivity(projectIds?: string[], signal?: AbortSignal): Promise<{ projects: Record<string, BrowserProjectActivityState> }> {
    return this.browserPost('/api/browser/projects/activity', projectIds ? { projectIds } : {}, signal);
  }
  async synthesizeStickyIntents(
    input: { projectId: string; notes: StickyIntentInputNote[]; locale?: string; backend?: string },
    signal?: AbortSignal,
  ): Promise<StickyIntentResult> {
    return this.browserPost('/api/browser/notes/intent', input as unknown as Record<string, unknown>, signal ?? AbortSignal.timeout(55_000));
  }
  private async browserPost<T>(pathname: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const fetcher = this.fetcher;
    const response = await fetcher(new URL(pathname, this.connection.url), {
      method: 'POST', credentials: 'omit',
      headers: { ...(this.connection.token ? { authorization: 'Bearer ' + this.connection.token } : {}), 'content-type': 'application/json' },
      body: JSON.stringify(input), signal: signal ?? AbortSignal.timeout(30000),
    });
    const result = await response.json();
    if (!result.ok) throw new BrowserApiError(result.error);
    return result.value as T;
  }
  private listeners = new Set<(event: ConversationDelta) => void>();
  // Cached panels survive replacement of their event stream. Keep their
  // invalidation counter on this client, separate from server cursors.
  private readonly refresh = { value: 0 };
  onConversationDelta(listener: (event: ConversationDelta) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  observe(projectId: string, limits: Partial<typeof observationLimits> = {}) {
    return new ObservationClient<WorkspaceSnapshot>(httpObservation(this.connection.url, this.connection.token, projectId, limits.maxBufferedEventBytes, this.fetcher,
      event => { for (const listener of this.listeners) listener(event); }, this.refresh), limits);
  }
}

export { refreshKey, operationEvents } from './observation.js';
