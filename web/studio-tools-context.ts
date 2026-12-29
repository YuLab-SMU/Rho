import { uiText } from './i18n/messages.js';
import { refreshKey } from '../src/observation.js';
import { createContext, useEffect, useReducer, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { ConnectSummary } from '../src/connection-activity.js';
import type { KernelPlacesOutput } from '../src/contracts/contract.generated.js';
import type { StudioAgentsSummary } from '../src/studio-agents.js';
import type { AgentNow } from './agent-now.js';
import type { ExternalSummary } from './external-conversations.js';
import type { ProjectFiles, ResourceRef, SourceItem, SourceRow } from './sources.js';

export type TerminalTarget =
  | { kind: 'local' }
  | { kind: 'place'; placeId: string; label: string; host?: string; via?: 'hoploom' | 'serverctl' | 'ssh'; folder?: string }
  | { kind: 'host'; host: string; label?: string; via: 'hoploom' | 'serverctl' | 'ssh' };

export function parseTerminalTarget(raw: unknown): TerminalTarget | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.kind === 'local') return { kind: 'local' };
  const via = obj.via === 'hoploom' || obj.via === 'serverctl' || obj.via === 'ssh' ? obj.via : undefined;
  if (obj.kind === 'place' && typeof obj.placeId === 'string' && obj.placeId.trim()) {
    return {
      kind: 'place',
      placeId: obj.placeId.trim(),
      label: typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : obj.placeId.trim(),
      ...(typeof obj.host === 'string' && obj.host.trim() ? { host: obj.host.trim() } : {}),
      ...(via ? { via } : {}),
      ...(typeof obj.folder === 'string' && obj.folder.trim() ? { folder: obj.folder.trim() } : {}),
    };
  }
  if (obj.kind === 'host' && typeof obj.host === 'string' && obj.host.trim()) {
    return {
      kind: 'host',
      host: obj.host.trim(),
      label: typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : obj.host.trim(),
      via: via ?? 'hoploom',
    };
  }
  return null;
}

// Pure context & types for Studio project tools, separated from `studio-tools.tsx` so `main.tsx`
// never pulls ConsolePage or TerminalPane (`@xterm/xterm`) into the initial entry bundle.
export interface StudioTools {
  files: ProjectFiles;
  remote: ReturnType<typeof useServerSources>;
  liveSessions?: readonly import('@rho-workspace/plugin-kernel/ui-light').LiveSession[];
  openRemote?(placeId: string, file?: string): void;
  openTerminal?(target?: TerminalTarget): void;
  manageServers?(): void;
  openServerFile?(target: import('./canvas.js').ServerFileTarget): Promise<void>;
  sources: Record<SourceRow, SourceItem[]> | null;
  filesFilter: 'all' | SourceRow;
  setFilesFilter(next: 'all' | SourceRow): void;
  // A project file, or a registered result as exactly that version, as a view of this workspace.
  openText(request: import('./table-text.js').TextRequest): void;
  open(target: string | ResourceRef): void;
  conversation(id: string): void;
  // The message whose commands the Console opens at.
  consoleTurn: string | null;
  // The project path currently focused in Studio, if any, so Files highlights it.
  activePath?: string | null;
  // Live multi-Agent & multi-session observations for the unified Agent Activity view.
  externalSessions?: readonly ExternalSummary[];
  runningSessions?: readonly AgentNow[];
  studioAgents?: StudioAgentsSummary | null;
  connectSummary?: ConnectSummary | null;
  notesTitles?: ReadonlyMap<string, string>;
  openConversationStudio?(conversationId: string): void;
  openAgentsPage?(tab?: 'conversations' | 'agents'): void;
  newConversation?(): void;
  openWorkspaceView?(compositionId: string, viewId?: string): void;
}

export const StudioToolsContext = createContext<StudioTools | null>(null);

type Place = KernelPlacesOutput['places'][number];
const locationKey = (place: Place) => JSON.stringify([place.placeId, place.at]);

// A local choice for this project, independent of the R and Python defaults.
// Warm just the chosen connection, without scanning folders or fetching files.
function useFileConnection(client: BrowserClient, projectId: string | undefined, places?: Place[]) {
  const key = projectId && 'rho.files.connection.' + projectId;
  const [choice, setChoice] = useState<{ key: string; location: string }>();
  const [status, setStatus] = useState<'Connecting…' | 'Ready' | 'Offline'>('Connecting…');
  const [problem, setProblem] = useState('');
  const [attempt, retry] = useReducer(n => n + 1, 0);
  useEffect(() => {
    if (!key) { setChoice(undefined); return; }
    const restore = () => {
      try { setChoice({ key, location: localStorage.getItem(key) ?? '' }); }
      catch { /* The choice can still be made for this page. */ }
    };
    restore();
    const changed = (e: StorageEvent) => { if (e.key === key) restore(); };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [key]);
  const selected = key && key === choice?.key ? places?.find(p => p.via !== 'ssh' && locationKey(p) === choice.location) : undefined;
  const placeId = selected?.placeId, at = selected?.at;
  useEffect(() => {
    setProblem('');
    setStatus('Connecting…');
    if (!projectId || !placeId || !at) return;
    let live = true, pending = false;
    const ping = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        await client.call('kernel.place.connection', { projectId, placeId, at, connected: true }, AbortSignal.timeout(35000));
        if (live) { setStatus('Ready'); setProblem(''); }
      } catch (error) {
        if (live) { setStatus('Offline'); setProblem(error instanceof Error ? error.message : uiText("Cannot connect to the server.")); }
      } finally { pending = false; }
    };
    void ping();
    const timer = setInterval(ping, 120000);
    document.addEventListener('visibilitychange', ping);
    window.addEventListener('online', ping);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', ping);
      window.removeEventListener('online', ping);
    };
  }, [client, projectId, placeId, at, attempt]);
  function choose(place?: Place) {
    if (!projectId || !key) return;
    const location = place ? locationKey(place) : '';
    setChoice({ key, location });
    try { localStorage.setItem(key, location); } catch { /* page only */ }
    if (selected) void client.call('kernel.place.connection', { projectId, placeId: selected.placeId, at: selected.at, connected: false })
      .catch(() => { /* Unrenewed connections expire on the host. */ });
  }
  return projectId ? { placeId, status, problem, choose, retry } : undefined;
}

export function useServerSources(client: BrowserClient, snapshot: WorkspaceSnapshot | null, enabled: boolean, localBrowser: boolean) {
  const available = (method: string) => snapshot?.catalog.operations.some(o => o.method === method && o.authorized && o.state === 'available');
  const projectId = enabled && available('kernel.places') && available('kernel.place.list') ? snapshot?.project.id : undefined;
  const [known, setKnown] = useState<{ projectId: string; data: KernelPlacesOutput }>();
  const [target, setTarget] = useState<{ projectId: string; placeId: string; folder: string; focus?: string }>();
  const [problem, setProblem] = useState('');
  const [revision, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => { setKnown(undefined); setTarget(undefined); setProblem(''); }, [projectId]);
  useEffect(() => {
    if (!projectId) return;
    let active = true;
    client.call('kernel.places', { projectId }).then(data => {
      if (active) { setKnown({ projectId, data }); setProblem(''); }
    }, error => { if (active) setProblem(error instanceof Error ? error.message : uiText("Cannot read server locations.")); });
    return () => { active = false; };
  }, [client, projectId, refreshKey(snapshot, 'kernel.changed'), revision]);
  const data = known && known.projectId === projectId ? known.data : undefined;
  const connection = useFileConnection(client, localBrowser && available('kernel.place.connection') ? projectId : undefined, data?.places);
  const selected = target?.projectId === projectId ? target : undefined;
  function select(placeId?: string, file = '') {
    if (!placeId || !projectId) { setTarget(undefined); return; }
    const parts = file.split('/');
    const focus = parts.pop();
    setTarget({ projectId, placeId, folder: parts.join('/'), focus });
  }
  return {
    enabled: !!projectId, loaded: !!data, places: data?.places ?? [], use: data?.use ?? { r: 'local', python: 'local' },
    copies: data?.copies ?? [], target: selected, connection,
    problem, refresh, select, canCopy: !!available('kernel.place.copy'),
    canManage: !!available('kernel.place.set'), canCheck: !!available('kernel.place.check'), localBrowser,
    folder: (folder: string) => { if (selected) setTarget({ ...selected, folder, focus: undefined }); },
  };
}
