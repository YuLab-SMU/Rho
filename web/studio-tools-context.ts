import { createContext } from 'react';
import type { ProjectFiles, ResourceRef, SourceItem, SourceRow } from './sources.js';

// Pure context & types for Studio project tools, separated from `studio-tools.tsx` so `main.tsx`
// never pulls ConsolePage or TerminalPane (`@xterm/xterm`) into the initial entry bundle.
export interface StudioTools {
  files: ProjectFiles;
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
