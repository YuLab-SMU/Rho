import { uiText } from './i18n/messages.js';
import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ProjectSummary, ResourceSummary, WorkspaceSnapshot, CompositionSummary } from '../src/browser.js';
import { compositionName, processConversation } from './canvas.js';
import { Icon, type IconName } from './icons.js';
import { getLanguage, useLanguage } from './i18n/index.js';
import { when } from './home.js';
import { useImeGuard } from './platform.js';
import { ProviderMark } from './brand-marks.js';

export type Section = 'overview' | 'documents' | 'files' | 'agent' | 'settings' | 'sources' | 'file' | 'graph' | 'review' | 'console' | 'notebook' | 'skills' | 'rho-skills';
export interface Entry { path: string; name: string; kind: 'file' | 'folder'; bytes: number; hidden: boolean; modifiedAt?: string }
export function size(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return (value < 10 ? value.toFixed(1).replace(/\.0$/, '') : Math.round(value)) + ' ' + units[unit];
}
export function resourceIcon(kind: string): IconName { return kind === 'table' ? 'table' : ['image', 'media'].includes(kind) ? 'image' : 'file'; }
export function availability(resource: ResourceSummary) {
  return resource.availability === 'available' ? uiText("Available") : resource.availability === 'partial' ? uiText("Partly readable") : resource.availability === 'missing' ? uiText("Can't be read") : uiText("Not checked");
}
export function views(composition: CompositionSummary) { return getLanguage().t.viewCount(composition.views.length); }

import { baseRows, sourceRowOrder, type SourceItem, type SourceRow } from './sources.js';
import { notebookName, type LiveSession, type LiveValues, type ValueLanguage } from '@rho-workspace/plugin-kernel/ui-light';
import { notebookNames } from './explore.js';
export type { SourceRow } from './sources.js';
// One of the project's places: a page of its own, shown as a tab above the work, or as a row
// in the drawer where the window has no room for tabs.
export interface PlaceRow { key: string; label: string; icon: IconName; current: boolean; run: () => void; count?: number }
// The sidebar under the projects: the open project's tasks, each an Agent session with its
// own Studio, then the person's workspaces, then its contents by the kind of file a person
// looks for. Counts come from one bounded walk of the project folders; a partial walk says so
// instead of claiming totals.
export interface SessionRow { id: string; title: string; agent: string; originAgent?: string | null; running: boolean; waiting: boolean; when: string }
// How many sessions the sidebar lists before the rest are reached from the Agent's place.
export const sessionRows = 8;
// How long ago a task last moved, short enough to sit beside its title: 11m, 3h, 2d, then the
// date. The row's tooltip has the time whole.
export function shortWhen(iso: string, now = new Date()) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const { t, locale } = getLanguage();
  const minutes = Math.max(0, Math.round((now.getTime() - at.getTime()) / 60000));
  return minutes < 1 ? t.now : minutes < 60 ? t.mins(minutes) : minutes < 24 * 60 ? t.hours(Math.round(minutes / 60)) : minutes < 7 * 24 * 60 ? t.days(Math.round(minutes / 1440))
    : at.toLocaleDateString(locale, { month: 'short', day: 'numeric', ...(at.getFullYear() === now.getFullYear() ? {} : { year: '2-digit' }) });
}
export function ProjectNavigation({ project, snapshot, current, talking = null, agentState = '', onAgents, sources, servers, onServer, filesCount = null, filesFilter = 'all', partial, sessions, places, values, onLayout, onNewLayout, onCloseLayout, onRenameLayout, onRenameSession, onNewTask, onSection, onSources, onFile, onValue, onVariables, onAddSource, adding }: {
  project: ProjectSummary; snapshot: WorkspaceSnapshot | null; current: string; sessions: SessionRow[];
  // The task whose conversation the Agent panel shows beside the page, by its row's id.
  talking?: string | null;
  // The Agent's row: what it is doing now, for a screen reader, and its page.
  agentState?: string; onAgents: () => void;
  // The project's places as rows, where they are not tabs above the work.
  places?: PlaceRow[];
  servers?: ReadonlyArray<{ placeId: string; label: string; folder: string }>;
  onServer?: (placeId: string) => void;
  sources: Record<SourceRow, SourceItem[]> | null; filesCount?: number | null; filesFilter?: 'all' | SourceRow; partial: boolean; adding: boolean;
  // The live sessions' values, or null where this tab cannot read the sessions.
  values: LiveValues | null;
  // A workspace of the person's is closed from its row: its views go with it, and Undo brings it back.
  onLayout: (id: string) => void; onNewLayout?: () => void; onCloseLayout?: (id: string) => void; onRenameLayout?: (id: string, title: string) => void; onRenameSession?: (conversationId: string, title: string) => void; onNewTask: () => void; onSection: (section: Section) => void;
  onSources: (row: SourceRow) => void; onFile: (row: SourceRow, item: SourceItem) => void; onValue: (language: ValueLanguage, name: string, notebook?: string) => void; onVariables: () => void; onAddSource: () => void;
}) {
  // Which kinds are unfolded is remembered per project for this tab; the kind of the file on
  // screen is always unfolded, so the person sees where they are.
  const { t } = useLanguage();
  const openKey = 'rho.sources.open.v1:' + project.id;
  const [unfolded, setUnfolded] = useState<string[]>(() => { try { return JSON.parse(sessionStorage.getItem(openKey) ?? '[]'); } catch { return []; } });
  const [editing, setEditing] = useState<{ kind: 'workspace' | 'session'; id: string; draft: string } | null>(null);
  const editRef = useRef<HTMLInputElement | null>(null), editCancelled = useRef(false);
  const editIme = useImeGuard();
  useEffect(() => { try { setUnfolded(JSON.parse(sessionStorage.getItem(openKey) ?? '[]')); } catch { setUnfolded([]); } }, [openKey]);
  function startEdit(kind: 'workspace' | 'session', id: string, currentTitle: string) {
    editCancelled.current = false;
    editRef.current = null;
    setEditing({ kind, id, draft: currentTitle });
  }
  function commitEdit() {
    if (!editing) return;
    const { kind, id, draft } = editing;
    setEditing(null);
    editRef.current = null;
    const trimmed = draft.trim();
    if (!trimmed) return;
    if (kind === 'workspace') onRenameLayout?.(id, trimmed);
    else onRenameSession?.(id, trimmed);
  }
  const shownRow = current.startsWith('file:') ? current.split(':')[1] as SourceRow : current.startsWith('sources:') ? current.split(':')[1] as SourceRow : null;
  const filesOpen = unfolded.includes('files') || !!shownRow;
  const visibleGroups = sourceRowOrder.filter(kind => {
    const items = sources?.[kind] ?? null;
    return baseRows.includes(kind) || !!items?.length;
  });
  function fold(row: string) {
    const next = unfolded.includes(row) ? unfolded.filter(r => r !== row) : [...unfolded, row];
    setUnfolded(next);
    try { sessionStorage.setItem(openKey, JSON.stringify(next)); } catch { /* the choice lasts for this page only */ }
  }
  // Tasks: each session, newest first and named by its section of the notes, with its Agent's
  // mark and when it last moved. Then the workspaces the person arranged, in the order they
  // were made: the first, then by number.
  const made = (id: string) => id === 'workspace' ? 1 : /^workspace-(\d+)$/.test(id) ? Number(id.slice('workspace-'.length)) : Infinity;
  const layouts = (snapshot?.compositions ?? []).filter(c => !processConversation(c.compositionId)).sort((a, b) => made(a.compositionId) - made(b.compositionId) || a.compositionId.localeCompare(b.compositionId));
  const shownSessions = sessions.filter((s, i) => i < sessionRows || current === 'studio:' + s.id || talking === s.id);
  // A row is named by its place; the count beside it is a glance, repeated in its tooltip.
  const count = (value: number | null | undefined) => value == null ? undefined
    : { title: partial ? t.atLeastFiles(value) : t.fileCount(value), node: <span className="nav-row-count" aria-hidden="true">{value}{partial ? '+' : ''}</span> };
  const filesExtra = count(filesCount);
  return <nav aria-label={t.project} className="project-sections">
    {places && <div className="nav-group nav-places">
      {places.map(p => <button key={p.key} className="nav-row" aria-current={p.current ? 'page' : undefined} onClick={p.run}><Icon name={p.icon} size={17} /><span className="nav-row-name">{p.label}</span>{p.count ? <span className="nav-row-count" aria-hidden="true">{p.count}</span> : null}</button>)}
    </div>}
    <section className="nav-section nav-tasks" aria-label={t.conversations}>
      <div className="nav-heading">
        <button className="section-label-button" aria-label={t.chatsAgents + agentState} aria-current={current === 'agents' ? 'page' : undefined} title={t.manageChats} onClick={onAgents}>{t.conversations}</button>
        <button className="icon-button nav-add" aria-label={t.newChat} title={t.startChat} onClick={onNewTask}><Icon name="plus" size={15} /></button>
      </div>
      {sessions.length > 0 ? <div role="group" aria-label={t.conversations} className="nav-group">
        {shownSessions.map(s => {
          const at = when(s.when), cid = processConversation(s.id) ?? s.id, isEditing = editing?.kind === 'session' && editing.id === cid;
          if (isEditing) return <div key={s.id} className={'nav-row nav-session nav-editing' + (talking === s.id ? ' talking' : '')} aria-current={current === 'studio:' + s.id ? 'page' : talking === s.id ? 'true' : undefined}>
            <ProviderMark name={s.agent} size={15} />
            <input ref={el => { if (el && editRef.current !== el) { editRef.current = el; el.focus(); el.select(); } }} className="nav-rename-input" value={editing.draft} maxLength={80} aria-label={t.rename(s.title)}
              onChange={e => setEditing(now => now && { ...now, draft: e.target.value })}
              onCompositionStart={editIme.onCompositionStart}
              onCompositionEnd={editIme.onCompositionEnd}
              onBlur={() => { editIme.onBlur(); if (!editCancelled.current) commitEdit(); else editCancelled.current = false; }}
              onKeyDown={e => {
                e.stopPropagation();
                if (editIme.isBlocked(e)) return;
                if (e.key === 'Enter') { e.preventDefault(); commitEdit(); }
                else if (editIme.isEscape(e)) { e.preventDefault(); editCancelled.current = true; setEditing(null); editRef.current = null; }
              }} />
          </div>;
          const crossOrigin = s.originAgent && s.originAgent !== s.agent ? s.originAgent : null;
          return <button key={s.id} className={'nav-row nav-session' + (talking === s.id ? ' talking' : '')} title={s.title + '\n' + (crossOrigin ? t.continued(s.agent, crossOrigin) : s.agent) + (at.full ? ' · ' + at.full : '') + (talking === s.id ? '\n' + t.inPanel : '') + (onRenameSession ? '\n' + t.renameHint : '')} aria-current={current === 'studio:' + s.id ? 'page' : talking === s.id ? 'true' : undefined} onClick={() => onLayout(s.id)}
            onDoubleClick={onRenameSession ? e => { e.preventDefault(); e.stopPropagation(); startEdit('session', cid, s.title); } : undefined}
            onKeyDown={onRenameSession ? e => { if (e.key === 'F2') { e.preventDefault(); startEdit('session', cid, s.title); } } : undefined}>
            <span className="nav-session-mark" aria-hidden="true">
              <ProviderMark name={s.agent} size={15} />
              {crossOrigin && <span className="nav-session-origin"><ProviderMark name={crossOrigin} size={9} /></span>}
            </span>
            <span className="nav-row-name">{s.title}</span>
            {s.waiting ? <span className="nav-badge waiting">{t.needsYou}</span> : s.running ? <span className="pulse-dot" aria-label={t.workingNow} /> : <span className="nav-when" aria-hidden="true">{shortWhen(s.when)}</span>}
          </button>;
        })}
        {sessions.length > shownSessions.length && <button className="nav-more" aria-label={t.allChats(sessions.length)} title={t.allChatsHint} onClick={() => onSection('agent')}>{t.allCount(sessions.length)}<Icon name="chevron" size={11} stroke={2} /></button>}
      </div> : <p className="nav-files-note nav-none">{t.noChats}</p>}
    </section>
    {(layouts.length > 0 || onNewLayout) && <section className="nav-section nav-workspaces-section" aria-label={t.workspaces}>
      <div className="nav-heading">
        <span className="section-label">{t.workspaces}</span>
        {onNewLayout && <button className="icon-button nav-add" aria-label={t.newWorkspace} title={t.createWorkspace} onClick={onNewLayout}><Icon name="plus" size={15} /></button>}
      </div>
      <div role="group" aria-label={t.workspaces} className="nav-group">
        {layouts.map(c => {
          const wsName = compositionName(c.compositionId, project.id), isEditing = editing?.kind === 'workspace' && editing.id === c.compositionId;
          return <div key={c.compositionId} className={'nav-closing' + (onCloseLayout && !isEditing ? ' closable' : '')}>
            {isEditing ? <div className="nav-row nav-workspace nav-editing" aria-current={current === 'studio:' + c.compositionId ? 'page' : undefined}>
              <Icon name="layout" size={16} />
              <input ref={el => { if (el && editRef.current !== el) { editRef.current = el; el.focus(); el.select(); } }} className="nav-rename-input" value={editing.draft} maxLength={60} aria-label={t.rename(wsName)}
                onChange={e => setEditing(now => now && { ...now, draft: e.target.value })}
                onCompositionStart={editIme.onCompositionStart}
                onCompositionEnd={editIme.onCompositionEnd}
                onBlur={() => { editIme.onBlur(); if (!editCancelled.current) commitEdit(); else editCancelled.current = false; }}
                onKeyDown={e => {
                  e.stopPropagation();
                  if (editIme.isBlocked(e)) return;
                  if (e.key === 'Enter') { e.preventDefault(); commitEdit(); }
                  else if (editIme.isEscape(e)) { e.preventDefault(); editCancelled.current = true; setEditing(null); editRef.current = null; }
                }} />
            </div> : <button className="nav-row nav-workspace" title={wsName + ' · ' + views(c) + (onRenameLayout ? ' · ' + t.renameHint : '')} aria-current={current === 'studio:' + c.compositionId ? 'page' : undefined} onClick={() => onLayout(c.compositionId)}
              onDoubleClick={onRenameLayout ? e => { e.preventDefault(); e.stopPropagation(); startEdit('workspace', c.compositionId, wsName); } : undefined}
              onKeyDown={onRenameLayout ? e => { if (e.key === 'F2') { e.preventDefault(); startEdit('workspace', c.compositionId, wsName); } } : undefined}><Icon name="layout" size={16} /><span className="nav-row-name">{wsName}</span><span className="nav-row-count" aria-hidden="true">{c.views.length}</span></button>}
            {onCloseLayout && !isEditing && <button className="icon-button nav-close" aria-label={t.closeNamed(wsName)} title={t.keepFiles(wsName)} onClick={() => onCloseLayout(c.compositionId)}><Icon name="close" size={13} stroke={2} /></button>}
          </div>;
        })}
      </div>
    </section>}
    <div className="nav-section nav-sources">
      <div className="nav-heading"><span className="section-label" id="nav-sources">{t.sourceTitle}</span><button className="icon-button nav-add" aria-label={t.addSource} title={t.addSource} disabled={adding} onClick={onAddSource}><Icon name="plus" size={15} /></button></div>
      <div role="group" aria-labelledby="nav-sources" className="nav-group">
        <div className={'nav-source' + (filesOpen ? ' open' : '')}>
          <div className="nav-folding">
            <button className="nav-row" title={(filesExtra ? filesExtra.title + ' · ' : '') + t.filesInWorkspace} aria-current={current === 'files' ? 'page' : undefined} onClick={() => onSection('files')}>
              <Icon name="folder" size={17} /><span className="nav-row-name">{t.files}</span>{filesExtra?.node}
            </button>
            <button className="icon-button nav-fold" aria-label={filesOpen ? t.hideGroups : t.showGroups} title={filesOpen ? t.hideAuto : t.browseByType} aria-expanded={filesOpen} aria-controls="nav-file-groups" onClick={() => fold('files')}>
              <span className="nav-twisty" aria-hidden="true"><Icon name="chevron" size={12} stroke={2} /></span>
            </button>
          </div>
          {filesOpen && <div id="nav-file-groups" className="nav-subgroups" role="group" aria-label={t.groups}>
            {visibleGroups.map(kind => {
              const icon = sourceIcons[kind], label = t[kind];
              const items = sources?.[kind] ?? null, open = unfolded.includes(kind) || shownRow === kind, extra = count(items?.length);
              const toggleGroup = open ? t.hideCategory(label) : t.listCategory(label);
              const active = current === 'sources:' + kind || (current === 'files' && filesFilter === kind);
              return <div key={kind} className={'nav-source nav-subgroup' + (open ? ' open' : '')}>
                <div className="nav-folding">
                  <button className="nav-row nav-subrow" title={(extra ? extra.title + ' · ' : '') + t.filterBy(label)} aria-current={active ? 'page' : undefined} onClick={() => onSources(kind)}>
                    <Icon name={icon} size={15} /><span className="nav-row-name">{label}</span>{extra?.node}
                  </button>
                  <button className="icon-button nav-fold" aria-label={toggleGroup} title={toggleGroup} aria-expanded={open} aria-controls={'nav-files-' + kind} onClick={() => fold(kind)}><span className="nav-twisty" aria-hidden="true"><Icon name="chevron" size={11} stroke={2} /></span></button>
                </div>
                {open && <SourceFiles id={'nav-files-' + kind} kind={kind} label={label} items={items} partial={partial} current={current} onFile={item => onFile(kind, item)} onAll={() => onSources(kind)} />}
              </div>;
            })}
          </div>}
        </div>
        {servers?.map(server => <button className="nav-row" key={server.placeId} title={t.remoteFolder(server.folder)}
          aria-label={t.remoteFiles(server.label)} onClick={() => onServer?.(server.placeId)}>
          <Icon name="server" size={17} /><span className="nav-row-name">{server.label}</span>
        </button>)}
        {values && <ValuesRow key="variables" values={values} names={snapshot ? notebookNames(snapshot.compositions) : {}} open={unfolded.includes('variables')} onFold={() => fold('variables')} onValue={onValue} onOpen={onVariables} onNotebook={() => onSection('notebook')} />}
      </div>
    </div>
  </nav>;
}

export const sourceNames = { data: 'Data', code: 'Code', results: 'Results & figures', notes: 'Notes', workflows: 'Workflows', reports: 'Reports', references: 'References', environment: 'Environment' } as const;
export const sourceLabels: Record<SourceRow, string> = { get data() { return uiText("Data"); }, get code() { return uiText("Code"); }, get results() { return uiText("Results & figures"); }, get notes() { return uiText("Notes"); }, get workflows() { return uiText("Workflows"); }, get reports() { return uiText("Reports"); }, get references() { return uiText("References"); }, get environment() { return uiText("Environment"); } };
const sourceIcons: Record<SourceRow, IconName> = {
  data: 'table', code: 'code', workflows: 'workflow', results: 'chart', reports: 'report',
  notes: 'document', references: 'book', environment: 'tool',
};
// The sidebar holds this many files of a kind; the rest are on the kind's own page.
export const sidebarFiles = 40;
export const fileIcon = (item: SourceItem): IconName => item.category === 'figures' ? 'image' : item.category === 'code' ? 'code' : item.category === 'notes' ? 'document' : item.category ? 'table' : 'file';
// The files of one kind, by folder. Choosing one shows it in place; Up and Down move along
// the list and show each file in turn.
function SourceFiles({ id, kind, label, items, partial, current, onFile, onAll }: {
  id: string; kind: SourceRow; label: string; items: SourceItem[] | null; partial: boolean; current: string; onFile: (item: SourceItem) => void; onAll: () => void;
}) {
  const { t } = useLanguage();
  const list = useRef<HTMLUListElement>(null);
  // Moving with the arrow keys on the page keeps the shown file in sight here.
  useEffect(() => { list.current?.querySelector('[aria-current=page]')?.scrollIntoView({ block: 'nearest' }); }, [current]);
  if (!items) return <p id={id} className="nav-files-note" role="status">{t.folderReading}</p>;
  if (!items.length) return <p id={id} className="nav-files-note">{partial ? t.noneRead : t.noneYet}</p>;
  const shown = items.slice(0, sidebarFiles);
  const folders = new Set(shown.map(item => item.folder)).size > 1;
  function move(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = [...event.currentTarget.closest('.nav-files')!.querySelectorAll<HTMLButtonElement>('.nav-file')];
    const at = buttons.indexOf(event.currentTarget), to = buttons[at + (event.key === 'ArrowDown' ? 1 : -1)];
    if (!to) return;
    event.preventDefault(); to.focus(); to.click();
  }
  return <ul ref={list} id={id} className="nav-files" aria-label={label}>
    {shown.map((item, index) => <li key={item.key}>
      {folders && item.folder !== shown[index - 1]?.folder && <span className="nav-folder" title={item.folder}>{item.folder}</span>}
      <button className="nav-file" title={item.path} aria-current={current === 'file:' + kind + ':' + item.key ? 'page' : undefined} onClick={() => onFile(item)} onKeyDown={move}>
        <Icon name={fileIcon(item)} size={14} stroke={1.7} /><span>{item.name}</span>
      </button>
    </li>)}
    {items.length > shown.length && <li><button className="nav-more" onClick={onAll}>{t.allFiles(items.length)}</button></li>}
  </ul>;
}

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
          <li><span className="nav-folder">{sessionName(s)}{several ? ' · ' + notebookName(s.notebook, names) : ''}{s.state === 'busy' ? t.runningSuffix : s.state === 'ended' ? t.savedSuffix : ''}</span></li>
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
