import { uiText } from './i18n/messages.js';
import { useEffect, useRef, useState } from 'react';
import type { BrowserClient } from '../src/browser.js';
import type { KernelPlaceListOutput } from '../src/contracts/contract.generated.js';
import { sidebarFileLimits } from '../src/sidebar-files.js';
import type { ServerFileTarget } from './canvas.js';
import { Icon } from './icons.js';
import { getLanguage } from './i18n/index.js';
import { kindOf } from './sources.js';
import { fileIcon } from './project-files.js';

export interface ServerPlace {
  placeId: string;
  label: string;
  folder: string;
  destination: string;
  via: 'ssh' | 'hoploom' | 'serverctl';
}

// A remote server location in Sources: stays collapsed when cold so opening a project never
// triggers unsolicited SSH calls, auto-expands when already active/connected, and lazily lists
// remote folders with adaptive filtering and pagination for large HPC directories.
type RemoteListing = { entries: KernelPlaceListOutput['entries']; cut: boolean; omitted: number } | { problem: string } | 'reading';
const remoteCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const binaryRemoteExt = /\.(a?png|jpe?g|jfif|gif|webp|avif|bmp|ico|tiff?|pdf|rds|rda|rdata|h5|h5ad|hdf5|bam|sam|gz|bz2|xz|zst|zip|tar|tgz|xlsx|xls|docx?|pptx?|parquet|feather|arrow|bin|so|dylib|o|pyc)$/i;

export function ServerFilesRow({
  client,
  projectId,
  server,
  open,
  active,
  onToggle,
  onOpen,
  onOpenFile,
}: {
  client?: BrowserClient;
  projectId: string;
  server: ServerPlace;
  open: boolean;
  active: boolean;
  onToggle: () => void;
  onOpen: (file?: string) => void;
  onOpenFile?: (target: ServerFileTarget) => Promise<void>;
}) {
  const [listings, setListings] = useState<Record<string, RemoteListing>>({});
  const [openDirs, setOpenDirs] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [sliceLimits, setSliceLimits] = useState<Record<string, number>>({});
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const reads = useRef(0);

  useEffect(() => {
    reads.current++;
    setListings({});
    setOpenDirs([]);
    setQuery('');
    setSliceLimits({});
    setOpeningPath(null);
  }, [projectId, server.placeId]);

  async function readDir(dirPath: string, force = false) {
    if (!client) return;
    if (!force && listings[dirPath] && listings[dirPath] !== 'reading') return;
    const token = reads.current;
    setListings(prev => ({ ...prev, [dirPath]: 'reading' }));
    try {
      const result = await client.call('kernel.place.list', { projectId, placeId: server.placeId, ...(dirPath ? { path: dirPath } : {}) });
      if (reads.current !== token) return;
      setListings(prev => ({
        ...prev,
        [dirPath]: { entries: result.entries, cut: !!result.cut, omitted: result.omitted ?? 0 },
      }));
    } catch (error) {
      if (reads.current !== token) return;
      setListings(prev => ({
        ...prev,
        [dirPath]: { problem: error instanceof Error ? error.message : uiText("Cannot read remote folder.") },
      }));
    }
  }

  useEffect(() => {
    if (open && client && !listings['']) void readDir('');
  }, [open, client, projectId, server.placeId]);

  function toggleDir(dirPath: string) {
    if (openDirs.includes(dirPath)) {
      setOpenDirs(prev => prev.filter(p => p !== dirPath && !p.startsWith(dirPath + '/')));
      return;
    }
    setOpenDirs(prev => [...prev, dirPath]);
    if (!listings[dirPath]) void readDir(dirPath);
  }

  async function openRemoteEntry(fullPath: string) {
    if (!onOpenFile || binaryRemoteExt.test(fullPath)) {
      onOpen(fullPath);
      return;
    }
    setOpeningPath(fullPath);
    try {
      await onOpenFile({
        path: fullPath,
        server: {
          placeId: server.placeId,
          destination: server.destination,
          via: server.via,
          folder: server.folder,
        },
      });
    } catch {
      onOpen(fullPath);
    } finally {
      setOpeningPath(curr => (curr === fullPath ? null : curr));
    }
  }

  const rootListing = listings[''];
  const rootEntries = rootListing && rootListing !== 'reading' && 'entries' in rootListing
    ? rootListing.entries.filter(e => !e.name.startsWith('.'))
    : null;
  const rootCut = !!(rootListing && rootListing !== 'reading' && 'cut' in rootListing && (rootListing.cut || rootListing.omitted > 0));
  const isLargeRoot = (rootEntries?.length ?? 0) > sidebarFileLimits.largeGroup;
  const trimmed = query.trim().toLocaleLowerCase();

  function renderDirEntries(dirPath: string, depth: number) {
    const listing = listings[dirPath];
    if (!listing || listing === 'reading') {
      return <li key=":reading"><span className="nav-files-note">{uiText("Reading remote folder…")}</span></li>;
    }
    if ('problem' in listing) {
      return (
        <li key=":problem">
          <div className="nav-files-note" role="alert">
            <span>{listing.problem}</span>
            <button type="button" className="nav-more" onClick={() => void readDir(dirPath, true)}>{getLanguage().t.tryAgain}</button>
          </div>
        </li>
      );
    }
    const visible = listing.entries
      .filter(e => !e.name.startsWith('.'))
      .filter(e => !trimmed || dirPath !== '' || e.name.toLocaleLowerCase().includes(trimmed))
      .sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || remoteCollator.compare(a.name, b.name));
    if (!visible.length) {
      return (
        <li key=":empty">
          <span className="nav-files-note">{trimmed && dirPath === '' ? uiText("No items match “{0}”.", query.trim()) : uiText("Empty folder")}</span>
        </li>
      );
    }
    const defaultCap = depth === 0 ? sidebarFileLimits.initialFlatSlice : sidebarFileLimits.initialFolderFiles;
    const limit = Math.min(sliceLimits[dirPath] ?? defaultCap, sidebarFileLimits.maxSidebarSlice);
    const shown = visible.slice(0, limit);
    const remaining = visible.length - shown.length;
    const moreOnServer = listing.cut || listing.omitted > 0;

    return (
      <>
        {shown.map(entry => {
          const fullPath = dirPath ? dirPath + '/' + entry.name : entry.name;
          if (entry.kind === 'folder') {
            const dirOpen = openDirs.includes(fullPath);
            const canNest = depth < 3;
            return (
              <li key={fullPath} className="nav-folder-bucket">
                <button
                  type="button"
                  className="nav-folder-toggle"
                  aria-expanded={canNest ? dirOpen : undefined}
                  title={fullPath}
                  onClick={() => (canNest ? toggleDir(fullPath) : onOpen(fullPath))}
                >
                  <span className="nav-twisty" aria-hidden="true"><Icon name="chevron" size={10} stroke={2.1} /></span>
                  <Icon name="folder" size={13} stroke={1.7} />
                  <span className="nav-folder-name">{entry.name}</span>
                </button>
                {canNest && dirOpen && (
                  <ul className="nav-folder-files">
                    {renderDirEntries(fullPath, depth + 1)}
                  </ul>
                )}
              </li>
            );
          }
          return (
            <li key={fullPath}>
              <button
                type="button"
                className="nav-file"
                disabled={openingPath === fullPath}
                title={`${server.label}:${fullPath}`}
                onClick={() => void openRemoteEntry(fullPath)}
              >
                <Icon name={fileIcon({ category: kindOf(entry.name) })} size={14} stroke={1.7} />
                <span>{entry.name}</span>
              </button>
            </li>
          );
        })}
        {(remaining > 0 || moreOnServer) && (
          <li className="nav-files-more-row">
            {remaining > 0 && shown.length < sidebarFileLimits.maxSidebarSlice && (
              <button
                type="button"
                className="nav-more"
                onClick={() => setSliceLimits(prev => ({ ...prev, [dirPath]: Math.min(limit + sidebarFileLimits.sliceStep, sidebarFileLimits.maxSidebarSlice) }))}
              >
                {uiText("Show")} {Math.min(remaining, sidebarFileLimits.sliceStep)} {uiText("more")}
              </button>
            )}
            <button type="button" className="nav-more" onClick={() => onOpen(dirPath || undefined)}>
              {moreOnServer ? uiText("All {0}+ in Files", visible.length) : uiText("Open in Files")}
            </button>
          </li>
        )}
      </>
    );
  }

  return (
    <div className={'nav-source' + (open ? ' open' : '')}>
      <div className="nav-folding">
        <button
          type="button"
          className="nav-row"
          title={uiText("Open in Files · ") + server.folder}
          aria-label={uiText("Files on ") + server.label}
          aria-current={active ? 'true' : undefined}
          onClick={() => onOpen()}
        >
          <Icon name="server" size={17} />
          <span className="nav-row-name">{server.label}</span>
          {rootEntries && <span className="nav-row-count" aria-hidden="true">{rootEntries.length}{rootCut ? '+' : ''}</span>}
        </button>
        {client && (
          <button
            type="button"
            className="icon-button nav-fold"
            aria-label={(open ? uiText("Hide files on ") : uiText("List files on ")) + server.label}
            title={(open ? uiText("Collapse ") : uiText("Browse files on ")) + server.label}
            aria-expanded={open}
            aria-controls={'nav-server-' + server.placeId}
            onClick={onToggle}
          >
            <span className="nav-twisty" aria-hidden="true"><Icon name="chevron" size={12} stroke={2} /></span>
          </button>
        )}
      </div>
      {open && client && (
        <div id={'nav-server-' + server.placeId} className="nav-files-wrap inline">
          {isLargeRoot && (
            <div className="nav-files-filter">
              <Icon name="search" size={12} />
              <input
                type="search"
                value={query}
                placeholder={uiText("Filter {0} items on {1}…", rootEntries!.length, server.label)}
                aria-label={uiText("Filter files on {0}", server.label)}
                onChange={e => { setQuery(e.target.value); setSliceLimits(prev => ({ ...prev, '': sidebarFileLimits.initialFlatSlice })); }}
              />
              {trimmed && (
                <button type="button" className="nav-files-filter-clear" aria-label={uiText("Clear filter")} onClick={() => setQuery('')}>
                  <Icon name="close" size={11} />
                </button>
              )}
            </div>
          )}
          <ul className={'nav-files nav-files-inline' + (isLargeRoot ? ' nav-files-bounded' : '')} aria-label={uiText("Files on ") + server.label}>
            {renderDirEntries('', 0)}
          </ul>
        </div>
      )}
    </div>
  );
}
