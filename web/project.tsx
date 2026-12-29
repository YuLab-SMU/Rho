import { ProjectApps, type AppNavigation } from './project-apps.js';
import { uiText } from './i18n/messages.js';
import { Fragment, useEffect, useMemo, useState } from 'react';
import type { BrowserClient, ResourceSummary } from '../src/browser.js';
import { planSidebarFiles } from '../src/sidebar-files.js';
import { reviewPath } from '../src/recorded-files.js';
import type { ServerFileTarget } from './canvas.js';
import { Icon, type IconName } from './icons.js';
import { getLanguage, useLanguage } from './i18n/index.js';
import { sourceRowOrder, type SourceItem, type SourceRow } from './sources.js';
import { notebookName, type LiveSession, type LiveValues, type ValueLanguage } from '@rho-workspace/plugin-kernel/ui-light';
import { notebookNames } from './explore.js';
import { sourceLabels } from './project-files.js';
import { ProjectWorkspaces, type WorkspaceNavigation } from './project-workspaces.js';
import { SourceFiles, sidebarFiles } from './project-local-files.js';
import { ServerFilesRow, type ServerPlace } from './project-server-files.js';

export { fileIcon, size, sourceLabels, sourceNames } from './project-files.js';

export type Section = 'overview' | 'documents' | 'files' | 'agent' | 'settings' | 'sources' | 'file' | 'graph' | 'review' | 'console' | 'notebook' | 'skills' | 'rho-skills' | 'mcp' | 'app';
export interface Entry { path: string; name: string; kind: 'file' | 'folder'; bytes: number; hidden: boolean; modifiedAt?: string }
export function resourceIcon(kind: string): IconName { return kind === 'table' ? 'table' : ['image', 'media'].includes(kind) ? 'image' : 'file'; }
export function availability(resource: ResourceSummary) {
  return resource.availability === 'available' ? uiText("Available") : resource.availability === 'partial' ? uiText("Partly readable") : resource.availability === 'missing' ? uiText("Can't be read") : uiText("Not checked");
}

export type { SourceRow } from './sources.js';
// One of the project's places: a page of its own, shown as a tab above the work, or as a row
// in the drawer where the window has no room for tabs.
export interface PlaceRow { key: string; label: string; icon: IconName; current: boolean; run: () => void; count?: number }
export { sessionRows, shortWhen, views, type SessionRow } from './project-workspaces.js';
export type { ServerPlace } from './project-server-files.js';
export { sidebarFiles } from './project-local-files.js';

type FoldPrefs = { open: string[]; closed: string[] };
function readFoldPrefs(key: string): FoldPrefs {
  try {
    const raw = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (raw && typeof raw === 'object' && Array.isArray(raw.open) && Array.isArray(raw.closed)) {
      return { open: raw.open.filter((v: unknown): v is string => typeof v === 'string'), closed: raw.closed.filter((v: unknown): v is string => typeof v === 'string') };
    }
  } catch {}
  return { open: [], closed: [] };
}

export function ProjectNavigation({
  client, project, snapshot, current, places, apps, values, sources, partial, adding,
  servers, activeServerPlaceId = null, readyServerPlaceId = null, onServer, onServerFile,
  filesCount = null, filesFilter = 'all', onSection, onSources, onFile, onValue, onVariables,
  onAddSource, ...workspaces
}: WorkspaceNavigation & {
  client?: BrowserClient;
  places?: PlaceRow[];
  servers?: ReadonlyArray<ServerPlace>;
  activeServerPlaceId?: string | null;
  readyServerPlaceId?: string | null;
  onServer?: (placeId: string, file?: string) => void;
  onServerFile?: (target: ServerFileTarget) => Promise<void>;
  sources: Record<SourceRow, SourceItem[]> | null;
  filesCount?: number | null;
  filesFilter?: 'all' | SourceRow;
  partial: boolean;
  adding: boolean;
  values: LiveValues | null;
  onSection: (section: Section) => void;
  onSources: (row: SourceRow) => void;
  onFile: (row: SourceRow, item: SourceItem) => void;
  onValue: (language: ValueLanguage, name: string, notebook?: string) => void;
  onVariables: () => void;
  onAddSource: () => void;
  apps?: AppNavigation;
}) {
  const { t } = useLanguage();
  const openKey = 'rho.sources.fold.v2:' + project.id;
  const [foldPrefs, setFoldPrefs] = useState<FoldPrefs>(() => readFoldPrefs(openKey));
  useEffect(() => { setFoldPrefs(readFoldPrefs(openKey)); }, [openKey]);

  const shownRow = current.startsWith('file:') ? current.split(':')[1] as SourceRow : current.startsWith('sources:') ? current.split(':')[1] as SourceRow : null;
  const sourceCounts = useMemo(() => {
    const counts: Partial<Record<SourceRow, number>> = {};
    for (const kind of sourceRowOrder) counts[kind] = sources?.[kind]?.length ?? 0;
    return counts;
  }, [sources]);
  const filePlan = useMemo(
    () => planSidebarFiles(sourceRowOrder, sourceCounts, { partial, activeKind: shownRow }),
    [sourceCounts, partial, shownRow],
  );
  // Kept version counts per project path for subtle `v2`/`v3` provenance badges in Sources -> Files.
  const versionCounts = useMemo(() => {
    const byPath = new Map<string, Set<string>>();
    for (const r of snapshot?.resources ?? []) {
      const p = reviewPath(r);
      if (!p) continue;
      let set = byPath.get(p);
      if (!set) { set = new Set(); byPath.set(p, set); }
      set.add(r.version);
    }
    const counts = new Map<string, number>();
    for (const [p, set] of byPath) if (set.size > 1) counts.set(p, set.size);
    return counts;
  }, [snapshot?.resources]);
  const touchedFiles = useMemo(() => {
    const map = new Map<string, { verb: string; live: boolean; agentName: string }>();
    for (const agent of workspaces.studioAgents ?? []) {
      for (const f of agent.files) {
        const prev = map.get(f.path);
        if (!prev || (f.live && !prev.live)) {
          map.set(f.path, { verb: f.verb, live: f.live, agentName: agent.name });
        }
      }
    }
    return map;
  }, [workspaces.studioAgents]);
  const hasAnyFiles = filePlan.totalGrouped > 0 || (filesCount !== null && filesCount > 0);
  function isRowOpen(row: string, defaultOpen: boolean) {
    if (foldPrefs.open.includes(row)) return true;
    if (foldPrefs.closed.includes(row)) return false;
    return defaultOpen;
  }
  function toggleRow(row: string, currentlyOpen: boolean) {
    const next: FoldPrefs = currentlyOpen
      ? { open: foldPrefs.open.filter(r => r !== row), closed: [...new Set([...foldPrefs.closed, row])] }
      : { open: [...new Set([...foldPrefs.open, row])], closed: foldPrefs.closed.filter(r => r !== row) };
    setFoldPrefs(next);
    try { sessionStorage.setItem(openKey, JSON.stringify(next)); } catch {}
  }
  const filesOpen = isRowOpen('files', hasAnyFiles) || !!shownRow;
  const variablesOpen = isRowOpen('variables', false);

  const count = (value: number | null | undefined) => value === null || value === undefined ? undefined
    : { title: partial ? t.atLeastFiles(value) : t.fileCount(value), node: <span className="nav-row-count" aria-hidden="true">{value}{partial ? '+' : ''}</span> };
  const filesExtra = count(filesCount);

  return (
    <nav aria-label={getLanguage().t.project} className="project-sections">
      {places && (
        <div className="nav-group nav-places">
          {places.map(p => (
            <button key={p.key} className="nav-row" aria-current={p.current ? 'page' : undefined} onClick={p.run}>
              <Icon name={p.icon} size={17} />
              <span className="nav-row-name">{p.label}</span>
              {p.count ? <span className="nav-row-count" aria-hidden="true">{p.count}</span> : null}
            </button>
          ))}
        </div>
      )}

      <ProjectWorkspaces {...workspaces} project={project} snapshot={snapshot} current={current} onSection={onSection} />

      <div className="nav-section nav-sources">
        <div className="nav-heading">
          <span className="section-label" id="nav-sources">{getLanguage().t.sourceTitle}</span>
          <button className="icon-button nav-add" aria-label={getLanguage().t.addSource} title={getLanguage().t.addSource} disabled={adding} onClick={onAddSource}><Icon name="plus" size={15} /></button>
        </div>
        <div role="group" aria-labelledby="nav-sources" className="nav-group">
          <div className={'nav-source' + (filesOpen ? ' open' : '')}>
            <div className="nav-folding">
              <button className="nav-row" title={(filesExtra ? filesExtra.title + ' · ' : '') + getLanguage().t.filesInWorkspace} aria-current={current === 'files' ? 'page' : undefined} onClick={() => onSection('files')}>
                <Icon name="folder" size={17} /><span className="nav-row-name">{getLanguage().t.files}</span>{filesExtra?.node}
              </button>
              {(hasAnyFiles || sources === null || !!shownRow) && (
                <button className="icon-button nav-fold" aria-label={filesOpen ? getLanguage().t.hideGroups : getLanguage().t.showGroups} title={filesOpen ? uiText("Collapse files") : uiText("Expand files")} aria-expanded={filesOpen} aria-controls="nav-file-groups" onClick={() => toggleRow('files', filesOpen)}>
                  <span className="nav-twisty" aria-hidden="true"><Icon name="chevron" size={12} stroke={2} /></span>
                </button>
              )}
            </div>
            {filesOpen && (
              sources === null ? (
                <p id="nav-file-groups" className="nav-files-note" role="status">{uiText("Reading files…")}</p>
              ) : filePlan.flattenSingleGroup ? (
                <SourceFiles
                  id="nav-file-groups"
                  kind={filePlan.flattenSingleGroup}
                  label={sourceLabels[filePlan.flattenSingleGroup]}
                  items={sources[filePlan.flattenSingleGroup]}
                  versionCounts={versionCounts}
                  touchedFiles={touchedFiles}
                  partial={partial}
                  current={current}
                  rootInline
                  onFile={item => onFile(filePlan.flattenSingleGroup!, item)}
                  onAll={() => onSources(filePlan.flattenSingleGroup!)}
                />
              ) : filePlan.visibleGroups.length > 0 ? (
                <div id="nav-file-groups" className="nav-subgroups" role="group" aria-label={getLanguage().t.groups}>
                  {filePlan.visibleGroups.map(kind => {
                    const icon = sourceIcons[kind], label = t[kind];
                    const items = sources?.[kind] ?? null;
                    const open = isRowOpen(kind, filePlan.autoExpandGroups) || shownRow === kind;
                    const extra = count(items?.length);
                    const toggleGroup = open ? t.hideCategory(label) : t.listCategory(label);
                    const active = current === 'sources:' + kind || (current === 'files' && filesFilter === kind);
                    return (
                      <div key={kind} className={'nav-source nav-subgroup' + (open ? ' open' : '')}>
                        <div className="nav-folding">
                          <button className="nav-row nav-subrow" title={(extra ? extra.title + ' · ' : '') + t.filterBy(label)} aria-current={active ? 'page' : undefined} onClick={() => onSources(kind)}>
                            <Icon name={icon} size={15} /><span className="nav-row-name">{label}</span>{extra?.node}
                          </button>
                          <button className="icon-button nav-fold" aria-label={toggleGroup} title={toggleGroup} aria-expanded={open} aria-controls={'nav-files-' + kind} onClick={() => toggleRow(kind, open)}>
                            <span className="nav-twisty" aria-hidden="true"><Icon name="chevron" size={11} stroke={2} /></span>
                          </button>
                        </div>
                        {open && <SourceFiles id={'nav-files-' + kind} kind={kind} label={label} items={items} versionCounts={versionCounts} touchedFiles={touchedFiles} partial={partial} current={current} onFile={item => onFile(kind, item)} onAll={() => onSources(kind)} />}
                      </div>
                    );
                  })}
                </div>
              ) : filesCount && filesCount > 0 ? (
                <div id="nav-file-groups" className="nav-files-note">
                  <button type="button" className="nav-more" onClick={() => onSection('files')}>{uiText("Browse all")} {filesCount} {uiText("files")}</button>
                </div>
              ) : (
                <p id="nav-file-groups" className="nav-files-note">{uiText("No files yet")}</p>
              )
            )}
          </div>
          {servers?.map(server => {
            const warm = server.placeId === activeServerPlaceId || server.placeId === readyServerPlaceId;
            const serverKey = 'server:' + server.placeId;
            const serverOpen = isRowOpen(serverKey, warm);
            return (
              <ServerFilesRow
                key={server.placeId}
                client={client}
                projectId={project.id}
                server={server}
                open={serverOpen}
                active={server.placeId === activeServerPlaceId}
                onToggle={() => toggleRow(serverKey, serverOpen)}
                onOpen={(file) => onServer?.(server.placeId, file)}
                onOpenFile={onServerFile}
              />
            );
          })}
          {values && <ValuesRow key="variables" values={values} names={snapshot ? notebookNames(snapshot.compositions) : {}} open={variablesOpen} onFold={() => toggleRow('variables', variablesOpen)} onValue={onValue} onOpen={onVariables} onNotebook={() => onSection('notebook')} />}
        </div>
      </div>

      {apps && <ProjectApps {...apps} current={current} />}
    </nav>
  );
}

const sourceIcons: Record<SourceRow, IconName> = {
  data: 'table', code: 'code', workflows: 'workflow', results: 'chart', reports: 'report',
  notes: 'document', references: 'book', environment: 'tool',
};

// The live sessions' values — or saved checkpoint values ready to restore — as one more place in Sources: each session (by its notebook's name
// when more than one notebook has one), then its values by name with their type. A value opens in Studio beside the Notebook.
const sessionName = (s: LiveSession) => s.version?.replace(/^R version (\S+).*$/, 'R $1').replace(/^Python (\S+).*$/, 'Python $1') ?? (s.language === 'r' ? 'R' : 'Python');
function ValuesRow({ values, names, open, onFold, onValue, onOpen, onNotebook }: { values: LiveValues; names: Readonly<Record<string, string>>; open: boolean; onFold: () => void; onValue: (language: ValueLanguage, name: string, notebook?: string) => void; onOpen: () => void; onNotebook: () => void }) {
  const { t } = useLanguage();
  const several = new Set(values.sessions.map(s => s.notebook ?? '')).size > 1;
  const total = values.sessions.reduce((n, s) => n + s.variables.length + (s.variablesOmitted ?? 0), 0);
  const busy = values.sessions.some(s => s.state === 'busy');
  const allSaved = values.sessions.length > 0 && values.sessions.every(s => s.state === 'ended');
  const languages = [...new Set(values.sessions.map(s => s.language === 'r' ? 'R' : 'Python'))].join(t.listSeparator);
  const title = !values.read ? undefined : values.sessions.length ? (allSaved ? t.savedValues : t.sessionValues)(languages, total) : t.noLive;
  return <div className={'nav-source' + (open ? ' open' : '')}>
    <div className="nav-folding">
      <button className="nav-row" title={(title ? title + ' · ' : '') + t.showInWorkspace} onClick={onOpen}>
        <Icon name="list" size={17} /><span className="nav-row-name">{t.variables}</span>
        {busy && <span className="pulse-dot" aria-label={t.running} />}
        {values.sessions.length > 0 && <span className="nav-row-count" aria-hidden="true">{total}</span>}
      </button>
      <button className="icon-button nav-fold" aria-label={(open ? t.hideValues : t.showValues)} title={(open ? t.hideValues : t.showValues)} aria-expanded={open} aria-controls="nav-values" onClick={onFold}><span className="nav-twisty" aria-hidden="true"><Icon name="chevron" size={12} stroke={2} /></span></button>
    </div>
    {open && (!values.read ? <p id="nav-values" className="nav-files-note" role="status">{t.readingSessions}</p>
      : values.problem && !values.sessions.length ? <p id="nav-values" className="nav-files-note" role="alert">{values.problem}</p>
      : !values.sessions.length ? <div id="nav-values" className="nav-files-note">{t.noValuesHint}<button className="nav-more" onClick={onNotebook}>{t.openNotebook}</button></div>
      : <ul id="nav-values" className="nav-files nav-values" aria-label={t.variables}>
        {values.sessions.map(s => <Fragment key={(s.notebook ?? '') + '|' + s.language}>
          <li><span className="nav-folder">{sessionName(s)}{s.place ? ' · ' + s.place.label : ''}{several ? ' · ' + notebookName(s.notebook, names) : ''}{s.state === 'busy' ? t.runningSuffix : s.state === 'ended' ? t.savedSuffix : ''}</span></li>
          {s.variables.length ? s.variables.slice(0, sidebarFiles).map(v => <li key={(s.notebook ?? '') + '|' + s.language + ':' + v.name}>
            <button className="nav-file nav-value" title={`${v.name} · ${v.type}${v.size ? ' · ' + v.size : ''}${v.summary ? '\n' + v.summary : ''}`} onClick={() => onValue(s.language, v.name, s.notebook)}>
              <span>{v.name}</span><small>{v.type}</small>
            </button>
          </li>) : <li><span className="nav-files-note nav-values-none">{t.noValues}</span></li>}
          {s.variables.length > sidebarFiles || s.variablesOmitted ? <li><button className="nav-more" onClick={onNotebook}>{t.allValues(s.variables.length + (s.variablesOmitted ?? 0))}</button></li> : null}
        </Fragment>)}
      </ul>)}
  </div>;
}
