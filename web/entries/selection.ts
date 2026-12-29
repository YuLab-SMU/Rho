import { uiText } from '../i18n/messages.js';
import type { BrowserClient, WorkspaceSnapshot } from '../../src/browser.js';
import type { UiViewProps } from '../../src/ui-contract.js';
import type { FilePlacement, ResourceTarget, ServerFileTarget } from '../canvas.js';
import type { SourceRow } from '../project.js';
import { isResult, sourceRowOrder, type SourceItem } from '../sources.js';

// The view's selection channel as the shell last read it. Views of one table version share
// that channel, so this is how a selection made in one of them reaches the others.
export function sharedSelection(props: Pick<UiViewProps, 'snapshot' | 'selectionScope'>) {
  const scope = props.selectionScope;
  if (!scope) return null;
  const channel = props.snapshot.interactions.find(c => c.scope.kind === 'shared' && 'id' in c.scope && c.scope.id === scope.id);
  if (!channel) return null;
  const selection = channel.selection as { resource?: { id: string; version: string }; entities?: string[] } | null;
  return { version: channel.version, resource: selection?.resource ?? null, entities: selection?.entities ?? [] };
}

// Protected resource: browser tab memory. Bounded LRU cache of declared UI reading state
// only (filter, sort, expanded items, scroll position, image zoom, PDF page) keyed by exact view and
// content versions. When maxEntries is exceeded, the least-recently-used entry is evicted.
// Recovery never stores or replays selections, clicks, draft edits or send actions.
export const readingStateLimits = {
  maxEntries: 64,
  maxFilterChars: 240,
  maxSortColumnChars: 120,
  maxExpanded: 128,
  maxExpandedItemChars: 160,
} as const;

export interface ReadingStateKey {
  projectId: string;
  viewId: string;
  docVersion: string | number;
  sourceVersion?: string | number | null;
}

export interface ReadingStateSort {
  column: string;
  direction: 'asc' | 'desc';
}

export interface ReadingStateSnapshot {
  filter?: string;
  sort?: ReadingStateSort | null;
  expanded?: string[];
  scrollTop?: number;
  scrollLeft?: number;
  page?: number;
  zoom?: 'fit' | number;
}

export function readingStateKey(key: ReadingStateKey): string {
  return JSON.stringify([
    key.projectId,
    key.viewId,
    String(key.docVersion),
    key.sourceVersion == null ? '' : String(key.sourceVersion),
  ]);
}

export function sanitizeReadingState(raw: unknown): ReadingStateSnapshot {
  if (!raw || typeof raw !== 'object') return {};
  const input = raw as Record<string, unknown>;
  const out: ReadingStateSnapshot = {};
  if (typeof input.filter === 'string' && input.filter.length <= readingStateLimits.maxFilterChars) {
    out.filter = input.filter;
  }
  if (input.sort === null) {
    out.sort = null;
  } else if (input.sort && typeof input.sort === 'object') {
    const s = input.sort as Record<string, unknown>;
    if (typeof s.column === 'string' && s.column.length > 0 && s.column.length <= readingStateLimits.maxSortColumnChars
      && (s.direction === 'asc' || s.direction === 'desc')) {
      out.sort = { column: s.column, direction: s.direction };
    }
  }
  if (Array.isArray(input.expanded)) {
    const items: string[] = [];
    for (const item of input.expanded) {
      if (items.length >= readingStateLimits.maxExpanded) break;
      if (typeof item === 'string' && item.length > 0 && item.length <= readingStateLimits.maxExpandedItemChars) {
        items.push(item);
      }
    }
    out.expanded = items;
  }
  if (typeof input.scrollTop === 'number' && Number.isFinite(input.scrollTop) && input.scrollTop >= 0) {
    out.scrollTop = input.scrollTop;
  }
  if (typeof input.scrollLeft === 'number' && Number.isFinite(input.scrollLeft) && input.scrollLeft >= 0) {
    out.scrollLeft = input.scrollLeft;
  }
  if (input.zoom === 'fit' || typeof input.zoom === 'number' && input.zoom >= .01 && input.zoom <= 8) out.zoom = input.zoom;
  if (typeof input.page === 'number' && Number.isSafeInteger(input.page) && input.page >= 1) {
    out.page = input.page;
  }
  return out;
}

function cloneReadingState(state: ReadingStateSnapshot): ReadingStateSnapshot {
  return {
    ...state,
    ...(state.sort ? { sort: { ...state.sort } } : {}),
    ...(state.expanded ? { expanded: [...state.expanded] } : {}),
  };
}

export interface ReadingStateCache {
  get(key: ReadingStateKey): ReadingStateSnapshot | null;
  set(key: ReadingStateKey, patch: ReadingStateSnapshot): ReadingStateSnapshot;
  delete(key: ReadingStateKey): void;
  clearProject(projectId: string): void;
  size(): number;
}

export function createReadingStateCache(maxEntries: number = readingStateLimits.maxEntries): ReadingStateCache {
  const limit = Number.isSafeInteger(maxEntries) && maxEntries > 0 ? maxEntries : readingStateLimits.maxEntries;
  const entries = new Map<string, { projectId: string; state: ReadingStateSnapshot }>();
  return {
    get(key) {
      const id = readingStateKey(key);
      const hit = entries.get(id);
      if (!hit) return null;
      entries.delete(id);
      entries.set(id, hit);
      return cloneReadingState(hit.state);
    },
    set(key, patch) {
      const id = readingStateKey(key);
      const clean = sanitizeReadingState(patch);
      const prev = entries.get(id)?.state ?? {};
      const next: ReadingStateSnapshot = { ...prev, ...clean };
      entries.delete(id);
      entries.set(id, { projectId: key.projectId, state: next });
      while (entries.size > limit) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      return cloneReadingState(next);
    },
    delete(key) {
      entries.delete(readingStateKey(key));
    },
    clearProject(projectId) {
      for (const [id, entry] of entries) {
        if (entry.projectId === projectId) entries.delete(id);
      }
    },
    size() {
      return entries.size;
    },
  };
}

export const readingStateCache = createReadingStateCache();

// Generation-scoped selection guard for interactive panels across split/remount cycles.
// Rejects late messages from retired generations and ensures clearing/reselecting replaces
// only the current panel's selection attachment without touching typed chat drafts.
export interface PanelSelectionSession {
  generation: number;
  source: symbol;
}

export interface PanelSelectionBridge {
  create(label: string): PanelSelectionSession;
  activate(session: PanelSelectionSession): void;
  revoke(session: PanelSelectionSession): boolean;
  isCurrent(generation: number): boolean;
  current(): PanelSelectionSession | null;
}

export function createPanelSelectionBridge(): PanelSelectionBridge {
  let seq = 0;
  let active: PanelSelectionSession | null = null;
  return {
    create(label) {
      return { generation: ++seq, source: Symbol(label) };
    },
    activate(session) {
      active = session;
    },
    revoke(session) {
      if (active?.generation !== session.generation) return false;
      active = null;
      return true;
    },
    isCurrent(generation) {
      return active !== null && active.generation === generation;
    },
    current() {
      return active;
    },
  };
}

// PDF preview byte budget & local/remote system-viewer inspection helpers.
// Kept in this lazy module so initial home chunk stays well under its size budget.
export const PDF_PREVIEW_BYTE_BUDGET = 8 * 1024 * 1024;
type DesktopOpenBridge = { openPath?: (path: string, options?: { page?: number }) => Promise<unknown> };

export function formatMiB(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1) + ' MiB';
}

export function hasDesktopOpenPath(): boolean {
  return typeof window !== 'undefined' && typeof (window as { rhoDesktop?: DesktopOpenBridge }).rhoDesktop?.openPath === 'function';
}

export function canOpenInLocalSystemViewer(principalId?: string, isLink = false): boolean {
  if (isLink) return false;
  if (hasDesktopOpenPath()) return true;
  return principalId === 'browser:local';
}

export async function launchLocalPdfInspection(opts: {
  client: BrowserClient;
  projectId: string;
  path: string;
  page?: number;
}): Promise<{ mode: 'viewer' | 'folder'; message: string }> {
  const desktop = typeof window !== 'undefined' ? (window as { rhoDesktop?: DesktopOpenBridge }).rhoDesktop : undefined;
  const targetLabel = opts.page ? `${opts.path} (#page=${opts.page})` : opts.path;
  if (typeof desktop?.openPath === 'function') {
    await desktop.openPath(opts.path, opts.page ? { page: opts.page } : undefined);
    return { mode: 'viewer', message: uiText("Opened {0} in your system PDF reader.", targetLabel) };
  }
  await opts.client.call('project.reveal', { projectId: opts.projectId });
  return {
    mode: 'folder',
    message: opts.page
      ? uiText("Opened the project folder in your system file manager. Open {0} in your system PDF reader and go to page {1}.", opts.path, opts.page)
      : uiText("Opened the project folder in your system file manager. Open {0} in your system PDF reader.", opts.path),
  };
}

export async function routePdfOpen(opts: {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot | null;
  projectId?: string;
  workspaceId: string;
  path: string;
  targetPage?: number;
  arrangeable: boolean;
  sources: Record<SourceRow, SourceItem[]> | null;
  principalId?: string;
  isLink: boolean;
  openIn: (workspace: string, target: string | ResourceTarget | ServerFileTarget, into?: string) => Promise<unknown>;
  showFile: (row: SourceRow, item: SourceItem) => void;
  layout: (id: string, view?: string | FilePlacement) => void;
  setNotice: (next: string, scope?: 'project' | 'global' | string, action?: { label: string; run: () => void }) => void;
  clearPendingPage: () => void;
}) {
  const { client, snapshot, projectId, workspaceId, path, targetPage, arrangeable, sources, principalId, isLink, openIn, showFile, layout, setNotice, clearPendingPage } = opts;
  const resourcePathOf = (r: WorkspaceSnapshot['resources'][number]) =>
    (r.provenance as { originalPath?: string } | undefined)?.originalPath ?? r.path;
  const matching = (snapshot?.resources ?? []).filter(r => {
    if (r.availability !== 'available') return false;
    const rPath = resourcePathOf(r);
    if (rPath !== path) return false;
    const mime = typeof r.format === 'object' && r.format ? String(r.format.mimeType ?? '') : '';
    return r.kind === 'media' || mime === 'application/pdf' || /\.pdf$/i.test(rPath);
  });
  const retained = matching.filter(isResult).at(-1) ?? matching.at(-1);
  if (arrangeable && snapshot) {
    const comp = snapshot.compositions.find(c => c.compositionId === workspaceId);
    const existingView = comp?.views.find(v => {
      if (v.component !== 'rho.media') return false;
      const b = v.bindings?.data as { id?: string; version?: string } | undefined;
      if (!b?.id || !b.version) return false;
      if (retained && b.id === retained.id && b.version === retained.version) return true;
      const res = snapshot.resources.find(r => r.id === b.id && r.version === b.version);
      return res ? resourcePathOf(res) === path : false;
    });
    if (existingView) {
      setNotice('');
      layout(workspaceId, { compositionId: workspaceId, viewId: existingView.id, existing: true });
      return;
    }
  }
  let matchedRow: SourceRow | null = null;
  let matchedItem: SourceItem | null = null;
  let diskBytes: number | null = null;
  for (const row of sourceRowOrder) {
    const found = sources?.[row]?.find(entry => entry.path === path);
    if (found) {
      matchedRow = row;
      matchedItem = found;
      if (typeof found.bytes === 'number') diskBytes = found.bytes;
      break;
    }
  }
  if (retained) {
    if (arrangeable) {
      void openIn(workspaceId, { id: retained.id, version: retained.version, kind: 'media', path });
      return;
    }
    if (matchedRow && matchedItem) { showFile(matchedRow, matchedItem); return; }
    void openIn(workspaceId, { id: retained.id, version: retained.version, kind: 'media', path });
    return;
  }
  if (diskBytes === null && snapshot) {
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.';
    const listing = await client.call('project.entries', { projectId: snapshot.project.id, path: dir }).catch(() => null);
    const entry = listing?.entries.find(e => e.path === path && e.kind === 'file');
    if (entry && typeof entry.bytes === 'number') diskBytes = entry.bytes;
  }
  if (diskBytes !== null && diskBytes > PDF_PREVIEW_BYTE_BUDGET) {
    clearPendingPage();
    const sizeText = formatMiB(diskBytes);
    const pageSuffix = targetPage ? uiText(" · requested page {0}", targetPage) : '';
    const pid = snapshot?.project.id ?? projectId ?? 'global';
    if (canOpenInLocalSystemViewer(principalId, isLink) && snapshot) {
      setNotice(
        uiText("{0} ({1}) exceeds the 8 MiB in-app preview budget{2}. Reveal the project folder to open it in your system PDF reader.", path, sizeText, pageSuffix),
        pid,
        {
          label: hasDesktopOpenPath() ? uiText("Open in system PDF reader") : uiText("Reveal project folder"),
          run: () => {
            void launchLocalPdfInspection({ client, projectId: snapshot.project.id, path, page: targetPage }).then(
              res => setNotice(res.message, pid),
              err => setNotice(err instanceof Error ? err.message : uiText("Could not open this file on the local machine."), pid),
            );
          },
        },
      );
    } else {
      setNotice(
        uiText("{0} ({1}) exceeds the 8 MiB in-app preview budget{2}. Remote or paired browser sessions cannot launch a local system PDF reader — open this file directly on the host machine.", path, sizeText, pageSuffix),
        pid,
      );
    }
    return;
  }
  if (arrangeable) { void openIn(workspaceId, path); return; }
  if (matchedRow && matchedItem) { showFile(matchedRow, matchedItem); return; }
  void openIn(workspaceId, path);
}

// Only offer actions the current browser and project can actually perform.
export function explainUnsupportedFile(path: string, projectId: string, setNotice: import('../shell-collab.js').ShellNoticeSetter, actions: {
  reveal?: () => void;
  figures?: () => void;
  prepare?: (prepared: import('@rho-workspace/plugin-kernel/ui-light').Prepared) => void;
}) {
  const { reveal, figures, prepare } = actions;
  if (/\.docx?$/i.test(path)) {
    setNotice(uiText("Word preview is unavailable. Open {0} in Word or another reader.", path), projectId,
      reveal ? { label: uiText("Reveal project folder"), run: reveal } : undefined);
  } else if (/\.rds$/i.test(path) && figures) {
    setNotice(path + ' ' + uiText("· Open saved R figure/tree objects in Semantic figures."), projectId, {
      label: uiText("Open Semantic figures"),
      run: () => { setNotice(''); figures(); },
    });
  } else if (/\.(xlsx|xls|ods)$/i.test(path) && prepare) {
    const file = path.split('/').at(-1) ?? path;
    setNotice(path + ' ' + uiText("· Spreadsheet workbook — load it in the Notebook to inspect its sheets and rows."), projectId, {
      label: uiText("Load in Python"),
      run: () => {
        setNotice('');
        prepare({
          key: crypto.randomUUID(),
          language: 'python',
          code: `import pandas as pd\ndf = pd.read_excel(${JSON.stringify(path)})\ndf.head()`,
          note: uiText("Prepared to read {0} with pandas. Check the sheet name if needed, then press Run.", file),
        });
      },
    });
  } else {
    setNotice(path + ' ' + uiText("· Rho has no built-in viewer for this file type yet."), projectId);
  }
}
