import { createContext, useEffect, useReducer, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { KernelPlacesOutput } from '../src/contracts/contract.generated.js';
import type { ProjectFiles, ResourceRef, SourceItem, SourceRow } from './sources.js';

// Pure context & types for Studio project tools, separated from `studio-tools.tsx` so `main.tsx`
// never pulls ConsolePage or TerminalPane (`@xterm/xterm`) into the initial entry bundle.
export interface StudioTools {
  files: ProjectFiles;
  remote: ReturnType<typeof useServerSources>;
  openRemote?(placeId: string, file?: string): void;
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
}

export const StudioToolsContext = createContext<StudioTools | null>(null);

// Only the local project metadata is observed here. A remote directory is read on demand.
export function useServerSources(client: BrowserClient, snapshot: WorkspaceSnapshot | null, enabled: boolean) {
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
    }, error => { if (active) setProblem(error instanceof Error ? error.message : 'Cannot read server locations.'); });
    return () => { active = false; };
  }, [client, projectId, snapshot?.cursor, revision]);
  const data = known && known.projectId === projectId ? known.data : undefined;
  const selected = target?.projectId === projectId ? target : undefined;
  function select(placeId?: string, file = '') {
    if (!placeId || !projectId) { setTarget(undefined); return; }
    const parts = file.split('/');
    const focus = parts.pop();
    setTarget({ projectId, placeId, folder: parts.join('/'), focus });
  }
  return {
    enabled: !!projectId, places: data?.places ?? [], copies: data?.copies ?? [], target: selected,
    problem, refresh, select, canCopy: !!available('kernel.place.copy'),
    folder: (folder: string) => { if (selected) setTarget({ ...selected, folder, focus: undefined }); },
  };
}
