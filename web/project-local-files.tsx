import { uiText } from './i18n/messages.js';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { filterSidebarFiles, groupSidebarFilesByFolder, sidebarFileLimits } from '../src/sidebar-files.js';
import { Icon } from './icons.js';
import { useLanguage } from './i18n/index.js';
import type { SourceItem, SourceRow } from './sources.js';
import { fileIcon } from './project-files.js';

// The sidebar holds this many files of a kind; the rest are on the kind's own page.
export const sidebarFiles = 40;
// The files of one kind, adapting cleanly from tiny projects to hundreds of files:
// small lists open directly; large groups add an inline filter, collapsible folder
// buckets when multi-folder, and progressive slices with a link to the full Files view.
export function SourceFiles({ id, kind, label, items, versionCounts, touchedFiles, partial, current, rootInline = false, onFile, onAll }: {
  id: string; kind: SourceRow; label: string; items: SourceItem[] | null; versionCounts?: ReadonlyMap<string, number>; touchedFiles?: ReadonlyMap<string, { verb: string; live: boolean; agentName: string }>; partial: boolean; current: string; rootInline?: boolean; onFile: (item: SourceItem) => void; onAll: () => void;
}) {
  const { t } = useLanguage();
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState('');
  const [flatLimit, setFlatLimit] = useState<number>(sidebarFileLimits.initialFlatSlice);
  const [openFolders, setOpenFolders] = useState<string[]>([]);
  const [folderLimits, setFolderLimits] = useState<Record<string, number>>({});
  const [visibleFolders, setVisibleFolders] = useState<number>(sidebarFileLimits.initialFolderBuckets);

  useEffect(() => {
    setQuery('');
    setFlatLimit(sidebarFileLimits.initialFlatSlice);
    setVisibleFolders(sidebarFileLimits.initialFolderBuckets);
    setFolderLimits({});
  }, [kind]);

  // Moving with the arrow keys on the page keeps the shown file in sight here.
  useEffect(() => { list.current?.querySelector('[aria-current=page]')?.scrollIntoView({ block: 'nearest' }); }, [current]);

  const activeItem = useMemo(
    () => (items ?? []).find(item => current === 'file:' + kind + ':' + item.key) ?? null,
    [items, current, kind],
  );
  useEffect(() => {
    if (activeItem) setOpenFolders(prev => (prev.includes(activeItem.folder) ? prev : [...prev, activeItem.folder]));
  }, [activeItem]);

  const safeItems = items ?? [];
  const trimmed = query.trim();
  const filtered = useMemo(() => (trimmed ? filterSidebarFiles(safeItems, trimmed) : safeItems), [safeItems, trimmed]);
  const buckets = useMemo(() => groupSidebarFilesByFolder(filtered), [filtered]);

  if (!items) return <p id={id} className="nav-files-note" role="status">{t.folderReading}</p>;
  if (!items.length) return <p id={id} className="nav-files-note">{partial ? t.noneRead : t.noneYet}</p>;

  const isLarge = items.length > sidebarFileLimits.largeGroup;
  const useFolderBuckets = isLarge && !trimmed && buckets.length > 1;

  function move(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = [...event.currentTarget.closest('.nav-files')!.querySelectorAll<HTMLButtonElement>('.nav-file')];
    const at = buttons.indexOf(event.currentTarget), to = buttons[at + (event.key === 'ArrowDown' ? 1 : -1)];
    if (!to) return;
    event.preventDefault(); to.focus(); to.click();
  }

  function toggleFolder(folder: string) {
    setOpenFolders(prev => (prev.includes(folder) ? prev.filter(f => f !== folder) : [...prev, folder]));
  }

  const listClass = 'nav-files' + (rootInline ? ' nav-files-inline' : '') + (isLarge ? ' nav-files-bounded' : '');
  const cap = Math.min(flatLimit, sidebarFileLimits.maxSidebarSlice);
  function fileButton(item: SourceItem) {
    const vers = versionCounts?.get(item.path);
    const touched = touchedFiles?.get(item.path);
    const tipParts = [item.path];
    if (touched) tipParts.push(`${touched.agentName} · ${touched.verb}`);
    if (vers) tipParts.push(uiText("{0} kept versions", vers));
    return <button className="nav-file" title={tipParts.join(' · ')} aria-current={current === 'file:' + kind + ':' + item.key ? 'page' : undefined} onClick={() => onFile(item)} onKeyDown={move}>
      <Icon name={fileIcon(item)} size={14} stroke={1.7} /><span>{item.name}</span>
      {touched && <small className={'nav-file-touched' + (touched.live ? ' live' : '')}>{touched.verb}</small>}
      {vers && <small className="nav-file-ver">v{vers}</small>}
    </button>;
  }

  const shown = filtered.slice(0, isLarge ? cap : sidebarFiles);
  const showInlineFolders = !useFolderBuckets && new Set(shown.map(item => item.folder)).size > 1;

  return (
    <div id={id} className={'nav-files-wrap' + (rootInline ? ' inline' : '')}>
      {isLarge && (
        <div className="nav-files-filter">
          <Icon name="search" size={12} />
          <input
            type="search"
            value={query}
            placeholder={uiText("Filter {0} {1}…", items.length, label.toLowerCase())}
            aria-label={uiText("Filter {0}", label)}
            onChange={e => { setQuery(e.target.value); setFlatLimit(sidebarFileLimits.initialFlatSlice); }}
          />
          {trimmed && (
            <button type="button" className="nav-files-filter-clear" aria-label={uiText("Clear file filter")} onClick={() => setQuery('')}>
              <Icon name="close" size={11} />
            </button>
          )}
        </div>
      )}
      <ul ref={list} className={listClass} aria-label={label}>
        {useFolderBuckets ? (
          <>
            {buckets.slice(0, visibleFolders).map(bucket => {
              const folderOpen = openFolders.includes(bucket.folder);
              const limit = folderLimits[bucket.folder] ?? sidebarFileLimits.initialFolderFiles;
              const folderShown = bucket.items.slice(0, Math.min(limit, sidebarFileLimits.maxSidebarSlice));
              const remainingInFolder = bucket.items.length - folderShown.length;
              return (
                <li key={bucket.folder} className="nav-folder-bucket">
                  <button
                    type="button"
                    className="nav-folder-toggle"
                    aria-expanded={folderOpen}
                    title={`${bucket.folder} · ${bucket.items.length} ${bucket.items.length === 1 ? 'file' : 'files'}`}
                    onClick={() => toggleFolder(bucket.folder)}
                  >
                    <span className="nav-twisty" aria-hidden="true"><Icon name="chevron" size={10} stroke={2.1} /></span>
                    <Icon name="folder" size={13} stroke={1.7} />
                    <span className="nav-folder-name">{bucket.folder}</span>
                    <span className="nav-row-count" aria-hidden="true">{bucket.items.length}</span>
                  </button>
                  {folderOpen && (
                    <ul className="nav-folder-files">
                      {folderShown.map(item => <li key={item.key}>{fileButton(item)}</li>)}
                      {remainingInFolder > 0 && (
                        <li className="nav-files-more-row">
                          {folderShown.length < sidebarFileLimits.maxSidebarSlice && (
                            <button
                              type="button"
                              className="nav-more"
                              onClick={() => setFolderLimits(prev => ({ ...prev, [bucket.folder]: Math.min(limit + sidebarFileLimits.sliceStep, sidebarFileLimits.maxSidebarSlice) }))}
                            >
                              {uiText("Show")} {Math.min(remainingInFolder, sidebarFileLimits.sliceStep)} {uiText("more")}
                            </button>
                          )}
                          <button type="button" className="nav-more" onClick={onAll}>{uiText("Open in Files")}</button>
                        </li>
                      )}
                    </ul>
                  )}
                </li>
              );
            })}
            {buckets.length > visibleFolders && (
              <li className="nav-files-more-row">
                <button type="button" className="nav-more" onClick={() => setVisibleFolders(v => v + sidebarFileLimits.initialFolderBuckets)}>
                  {uiText("Show")} {Math.min(buckets.length - visibleFolders, sidebarFileLimits.initialFolderBuckets)} {uiText("more folders")}
                </button>
                <button type="button" className="nav-more" onClick={onAll}>{uiText("All")} {items.length} {uiText("in Files")}</button>
              </li>
            )}
          </>
        ) : shown.length > 0 ? (
          <>
            {shown.map((item, index) => (
              <li key={item.key}>
                {showInlineFolders && item.folder !== shown[index - 1]?.folder && <span className="nav-folder" title={item.folder}>{item.folder}</span>}
                {fileButton(item)}
              </li>
            ))}
            {filtered.length > shown.length && (
              <li className="nav-files-more-row">
                {isLarge && shown.length < sidebarFileLimits.maxSidebarSlice && (
                  <button type="button" className="nav-more" onClick={() => setFlatLimit(v => Math.min(v + sidebarFileLimits.sliceStep, sidebarFileLimits.maxSidebarSlice))}>
                    {uiText("Show")} {Math.min(filtered.length - shown.length, sidebarFileLimits.sliceStep)} {uiText("more")}
                  </button>
                )}
                <button type="button" className="nav-more" onClick={onAll}>{uiText("All")} {items.length} {uiText("in Files")}</button>
              </li>
            )}
          </>
        ) : (
          <li><span className="nav-files-note">{uiText("No files match “")}{trimmed}”.</span></li>
        )}
      </ul>
    </div>
  );
}
