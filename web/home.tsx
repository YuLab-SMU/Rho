import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { beneath, lastSegment, type BrowserClient, type FolderSelection, type ProjectSummary, type SourceFolder } from '../src/browser.js';
import { getLanguage, useLanguage } from './i18n/index.js';
import { Icon } from './icons.js';
import { ActionButton, listRowVariants, springs } from './ui/index.js';

export function projectName(project: ProjectSummary) { return project.name ?? (lastSegment(project.root) || getLanguage().t.project); }
// Today at 05:47 / Yesterday / Oct 9; the full date and time go in the tooltip.
export function when(iso: string, now = new Date()) {
  const { t, locale } = getLanguage();
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return { text: '', full: '' };
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86400000);
  const text = days === 0 ? t.todayAt(at.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }))
    : days === 1 ? t.yesterday
    : at.toLocaleDateString(locale, { month: 'short', day: 'numeric', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
  return { text, full: at.toLocaleString(locale, { dateStyle: 'full', timeStyle: 'short' }) };
}
// Shorten a filesystem path for compact labels while preserving full paths in tooltips.
export function shortFolder(full: string, dropTitle?: string) {
  const short = full.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
  const home = short.startsWith('~'), parts = short.split(/[\\/]/).filter(Boolean), rest = home ? parts.slice(1) : parts;
  if (dropTitle && rest.length > 1 && rest.at(-1)?.toLocaleLowerCase() === dropTitle.toLocaleLowerCase()) rest.pop();
  const tail = rest.length > 2 ? rest.slice(-2) : rest;
  const text = home ? (rest.length > 2 ? '~/…/' : '~/') + tail.join('/') : (short.startsWith('/') ? (rest.length > 2 ? '…/' : '/') : '') + tail.join('/');
  return text || short;
}
// The folder where a project's files and results live, honestly distinguishing managed workspaces
// from real project folders and attached external source folders. The complete paths stay in the tooltip.
export function place(project: ProjectSummary) {
  const { t } = getLanguage();
  const sources = (project.sources ?? []).filter(s => s.root !== project.root);
  if (project.workspace) {
    const srcText = sources.length > 1 ? t.sourceCount(sources.length) : sources[0] ? shortFolder(sources[0].root) : '';
    const text = srcText ? `${t.managedSpace} · ${srcText}` : t.managedSpace;
    const full = [
      t.workingPath(project.root),
      ...(sources.length ? [t.attachedSources, ...sources.map(s => s.root)] : []),
    ].join('\n');
    return { text, full };
  }
  const base = shortFolder(project.root);
  if (!sources.length) return { text: base, full: project.root };
  const extra = '+' + t.sourceCount(sources.length);
  const full = [
    t.projectPath(project.root),
    t.attachedSources,
    ...sources.map(s => s.root),
  ].join('\n');
  return { text: `${base} · ${extra}`, full };
}
// A project keeps one hue wherever it is listed, so the eye can follow it across screens.
const hues = ['moss', 'iris', 'sky', 'clay', 'rose'];
export function projectHue(seed: string) {
  let total = 0;
  for (let index = 0; index < seed.length; index++) total = (total * 33 + seed.charCodeAt(index)) % 9973;
  return hues[total % hues.length];
}
// Keyboard focus stays inside an open sheet; Escape and the backdrop close it.
export function trapTab(event: { key: string; shiftKey: boolean; preventDefault(): void; currentTarget: EventTarget | null }) {
  if (event.key !== 'Tab' || !(event.currentTarget instanceof HTMLElement)) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), summary, [href], [tabindex]:not([tabindex="-1"])')].filter(el => el.getClientRects().length > 0);
  const first = items[0], last = items.at(-1);
  if (!first || !last) return;
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
}
export interface Folder { root?: string; label: string }
export function located(project: ProjectSummary, folder: Folder) {
  if (project.sources) return getLanguage().t.sourceCount(project.sources.length);
  return folder.root && folder.label && beneath(project.root, folder.root) ? folder.label + project.root.slice(folder.root.length) : project.root;
}
interface Problem { text: string; next?: { label: string; run: () => void }; blocks?: boolean }
// A disabled control cannot take focus, and React commits the enabled state after the
// handler returns. Restore focus from an effect so it lands on a usable node: focusing
// the still-disabled button silently dropped focus to the page.
function useRefocus<T extends HTMLElement>(blocked: boolean) {
  const pending = useRef<T | null>(null);
  useEffect(() => {
    const target = pending.current;
    if (blocked || !target) return;
    pending.current = null;
    if (target.isConnected) target.focus();
  }, [blocked]);
  return pending;
}
export function Home({ client, projects, folder, focusRequest, onFocused, createRequest = 0, onOpened, onChoose, onRemove, onAccessEnded }: {
  client: BrowserClient; projects: ProjectSummary[]; folder: Folder; focusRequest: boolean; onFocused: () => void; createRequest?: number;
  onOpened: (project: ProjectSummary) => void; onChoose: (project: ProjectSummary) => void; onRemove?: (project: ProjectSummary) => void; onAccessEnded: () => void;
}) {
  const { t } = useLanguage();
  const [query, setQuery] = useState('');
  const [sheet, setSheet] = useState(false), [picking, setPicking] = useState(false), [failure, setFailure] = useState<string | null>(null);
  const trigger = useRef<HTMLElement | null>(null), openButton = useRef<HTMLButtonElement>(null), firstRow = useRef<HTMLButtonElement>(null);
  const sorted = [...projects].filter(p => !query || projectName(p).toLocaleLowerCase().includes(query.toLocaleLowerCase())).sort((a, b) => b.openedAt.localeCompare(a.openedAt));
  const refocus = useRefocus<HTMLElement>(picking);
  // "Open a project…" lands on the most recent project, or on Open folder when there is none.
  useEffect(() => { if (focusRequest) { (firstRow.current ?? openButton.current)?.focus(); onFocused(); } }, [focusRequest]);
  useEffect(() => { if (createRequest > 0) setSheet(true); }, [createRequest]);
  async function pickFolder(from: HTMLElement | null) {
    if (picking) return;
    trigger.current = from; setFailure(null); setPicking(true);
    try {
      // The OS dialog has its own bounded lifetime. Do not abort after the SDK's
      // ordinary 30-second read timeout or retry a still-open native window.
      const result = await client.call('project.pick', {}, new AbortController().signal);
      if (result.project) onOpened(result.project);
      else from?.focus();
    } catch (e) {
      const error = (e as { error?: { kind?: string; message?: string } }).error;
      if (error?.kind === 'unauthorized') onAccessEnded();
      else setFailure(error?.message ?? '');
      from?.focus();
    } finally { refocus.current = from; setPicking(false); }
  }
  const openFolder = <ActionButton ref={openButton} loading={picking} loadingLabel={t.choosingFolder} onClick={e => void pickFolder(e.currentTarget)}><Icon name="folder" size={16} stroke={1.6} />{t.openFolder}</ActionButton>;
  const newProject = <button className="primary" disabled={picking} onClick={e => { trigger.current = e.currentTarget; setSheet(true); }}><Icon name="plus" size={15} stroke={1.7} />{t.newProject}</button>;
  return <section className="home">
    <div className="home-column">
      <header className="home-header">
        <h1>{t.yourProjects}</h1>
        {projects.length > 0 && <div className="home-actions">{openFolder}{newProject}</div>}
      </header>
      {picking && <p className="home-note" role="status">{t.pickerHint}</p>}
      {failure !== null && <p className="home-note" role="alert">{t.chooseFailed}{failure && <> {failure}</>}</p>}
      {projects.length > 0 && <div className="home-toolbar">
        <div className="search-field project-search"><Icon name="search" size={17} stroke={1.7} /><input aria-label={t.findProject} placeholder={t.findPlaceholder} value={query} onChange={e => setQuery(e.target.value)} /></div>
      </div>}
      {projects.length ? <div className="project-list" role="group" aria-label={t.projects}>
        {!sorted.length && <div className="empty-state compact"><p>{t.noMatch(query)}</p><button onClick={() => setQuery('')}>{t.clearSearch}</button></div>}
        <AnimatePresence mode="popLayout" initial={false}>
          {sorted.map((project, index) => {
            const opened = when(project.openedAt), where = place(project);
            return <motion.div
              layout="position"
              custom={index}
              variants={listRowVariants}
              initial="initial"
              animate="animate"
              exit="exit"
              transition={{ layout: springs.snappy }}
              className={'project-row-line' + (onRemove ? ' removable' : '')}
              key={project.id}
            >
              <button ref={index === 0 ? firstRow : undefined} className="project-row" onClick={() => onChoose(project)}>
                <span className={'project-symbol ' + projectHue(project.id + projectName(project))}><Icon name="folder" size={20} stroke={1.6} /></span>
                <span className="project-row-name"><strong>{projectName(project)}</strong><small title={where.full}>{where.text}{project.missingRoot ? ' · ' + t.missingFolder : ''}</small></span>
                <span className="project-row-time" title={opened.full}>{opened.text && <span className="visually-hidden">{t.opened}</span>}{opened.text}</span>
                <span className="project-row-chevron"><Icon name="chevron" size={16} stroke={1.5} /></span>
              </button>
              {onRemove && <button className="icon-button project-row-remove" aria-label={t.removeProject(projectName(project))} title={t.removeHint} onClick={() => onRemove(project)}><Icon name="close" size={15} /></button>}
            </motion.div>;
          })}
        </AnimatePresence>
      </div> : <div className="home-empty rho-grid-crosshair">
        <span className="empty-symbol"><Icon name="folder-plus" size={26} stroke={1.5} /></span>
        <h2>{t.noProjects}</h2>
        <p>{t.projectIntro}</p>
        <div className="home-actions">{newProject}{openFolder}</div>
      </div>}
    </div>
    {sheet && <ProjectSheet client={client} folder={folder} onOpened={onOpened} onAccessEnded={onAccessEnded} onClose={() => { setSheet(false); trigger.current?.focus(); }} />}
  </section>;
}
const normalizeTitle = (value: string) => value.toLocaleLowerCase().replace(/[\s_-]+/g, '');
const sameFolderTitle = (a: string, b: string) => !!a && !!b && normalizeTitle(a) === normalizeTitle(b);

function ProjectSheet({ client, folder, onClose, onOpened, onAccessEnded }: {
  client: BrowserClient; folder: Folder; onClose: () => void; onOpened: (project: ProjectSummary) => void; onAccessEnded: () => void;
}) {
  const { t } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null), input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [location, setLocation] = useState<FolderSelection | null>(null);
  const [folderMode, setFolderMode] = useState<'direct' | 'subfolder'>('direct');
  const [extraSources, setExtraSources] = useState<FolderSelection[]>([]);
  const creation = useRef<{ key: string; changeId: string } | null>(null);
  // A problem names the next step: an alternative action, or what to change before trying again.
  const [failure, setFailure] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const refocus = useRefocus<HTMLButtonElement>(busy);
  useEffect(() => { dialog.current?.showModal(); input.current?.focus(); }, []);
  const name = value.trim();
  const invalidName = !!name && (/[\\/]/.test(name) || ['.', '..', '.rho', '.git'].includes(name));
  const check: Problem | null = name.length > 80
    ? { text: t.nameLength, blocks: true }
    : invalidName
      ? { text: t.invalidName, blocks: true }
      : null;
  const problem = check ?? failure;
  const hasLocation = !!location || !!folder.root;
  const blocked = problem?.blocks || failure ? '' : !name ? t.enterName : !hasLocation ? t.chooseLocation : '';
  const sep = location?.root.includes('\\') && !location.root.includes('/') ? '\\' : '/';
  const resolvedPath = location
    ? (folderMode === 'direct' ? location.root : location.root.replace(/[\\/]+$/, '') + sep + (name || 'new-project'))
    : (folder.label && name ? folder.label.replace(/[\\/]+$/, '') + '/' + name : folder.label || '');
  function change(text: string) { setValue(text); setFailure(null); }
  async function attempt(work: () => Promise<ProjectSummary>, explain: (kind: string, message: string) => Problem) {
    setBusy(true); setFailure(null);
    try { onOpened(await work()); }
    catch (e) {
      const error = (e as { error?: { kind?: string; message?: string } }).error;
      if (error?.kind === 'unauthorized') { onAccessEnded(); return; }
      setFailure(explain(error?.kind ?? '', error?.message ?? (e instanceof Error ? e.message : t.requestFailed)));
    } finally { setBusy(false); }
  }
  async function chooseLocation(from: HTMLButtonElement) {
    setBusy(true); setFailure(null);
    try {
      const { selection } = await client.call('project.source.pick', { purpose: 'project' }, new AbortController().signal);
      if (selection) {
        setLocation(selection);
        setExtraSources(previous => previous.filter(f => f.root !== selection.root));
        const currentName = value.trim();
        if (!currentName && selection.empty) {
          setValue(selection.name);
          setFolderMode('direct');
        } else if (selection.empty || sameFolderTitle(selection.name, currentName)) {
          setFolderMode('direct');
        } else {
          setFolderMode('subfolder');
        }
      }
    } catch (e) {
      const error = (e as { error?: { kind?: string; message?: string } }).error;
      if (error?.kind === 'unauthorized') onAccessEnded(); else setFailure({ text: error?.message ?? t.selectFailed });
    } finally { refocus.current = from; setBusy(false); }
  }
  async function addExtraSource(from: HTMLButtonElement) {
    setBusy(true); setFailure(null);
    try {
      const { selection } = await client.call('project.source.pick', { purpose: 'source' }, new AbortController().signal);
      if (selection) {
        if (location && folderMode === 'direct' && selection.root === location.root) {
          setFailure({ text: t.alreadySelected });
        } else {
          setExtraSources(previous => previous.some(f => f.root === selection.root) ? previous : [...previous, selection]);
        }
      }
    } catch (e) {
      const error = (e as { error?: { kind?: string; message?: string } }).error;
      if (error?.kind === 'unauthorized') onAccessEnded(); else setFailure({ text: error?.message ?? t.addFailed });
    } finally { refocus.current = from; setBusy(false); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !name || !hasLocation || problem?.blocks) return;
    const sourceSelectionIds = extraSources.filter(f => f.root !== resolvedPath).map(f => f.selectionId);
    const payload = {
      name,
      ...(location ? { parentSelectionId: location.selectionId, useSelectedFolder: folderMode === 'direct' } : {}),
      ...(sourceSelectionIds.length ? { sourceSelectionIds } : {}),
    };
    const key = JSON.stringify(payload);
    if (creation.current?.key !== key) creation.current = { key, changeId: crypto.randomUUID() };
    void attempt(() => client.call('project.create', { ...payload, changeId: creation.current!.changeId }), (_k, message) => ({ text: message }));
  }
  return <dialog ref={dialog} className="sheet project-sheet" aria-labelledby="sheet-title" onKeyDown={e => { if (e.key === 'Escape' && !busy) { e.preventDefault(); dialog.current?.close(); return; } trapTab(e); }}
    onCancel={e => { if (busy) e.preventDefault(); }} onClose={onClose}
    onClick={e => { if (e.target === e.currentTarget && !busy) e.currentTarget.close(); }}>
    <form onSubmit={submit}>
      <div className="sheet-head">
        <h2 id="sheet-title">{t.createProject}</h2>
        <button type="button" className="icon-button" aria-label={t.close} disabled={busy} onClick={() => dialog.current?.close()}><Icon name="close" size={18} /></button>
      </div>
      <div className="sheet-body">
        <div className={'field' + (problem ? ' invalid' : '')}>
          <label htmlFor="sheet-input">{t.projectName}</label>
          <input id="sheet-input" ref={input} placeholder={t.nameExample} value={value} onChange={e => change(e.target.value)} autoComplete="off" spellCheck={false} aria-invalid={!!check} />
        </div>
        <div className="field">
          <span id="project-location-label">{t.projectFolder}</span>
          <div className="source-folders" role="group" aria-labelledby="project-location-label">
            {location ? <ul><li>
              <Icon name="folder" size={18} /><span className="source-folder-name"><strong>{location.name}</strong><small>{location.root}</small></span>
              <button type="button" className="icon-button" disabled={busy} aria-label={t.clearChosen} onClick={() => setLocation(null)}><Icon name="close" size={16} /></button>
            </li></ul>
              : folder.root ? <p className="source-empty"><Icon name="folder" size={18} stroke={1.6} /><span>{t.defaultFolder(folder.label)}</span></p>
              : <p className="source-empty"><Icon name="folder" size={18} stroke={1.6} /><span>{t.whereToSave}</span></p>}
            <ActionButton className="source-add" loading={busy} loadingLabel={t.choosingFolder} onClick={e => void chooseLocation(e.currentTarget)}><Icon name="folder-plus" size={16} stroke={1.6} />{location ? t.changeFolder : t.chooseFolder}</ActionButton>
          </div>
          {location && <div className="project-location-modes" role="radiogroup" aria-label={t.placement}>
            <label className="project-mode-option">
              <input type="radio" name="folder-mode" checked={folderMode === 'direct'} onChange={() => setFolderMode('direct')} disabled={busy} />
              <span>{t.direct}</span>
            </label>
            <label className="project-mode-option">
              <input type="radio" name="folder-mode" checked={folderMode === 'subfolder'} onChange={() => setFolderMode('subfolder')} disabled={busy} />
              <span>{t.subfolder}</span>
            </label>
          </div>}
          {resolvedPath && <p className="project-path-preview" role="status">
            <span>{t.saveTo}</span>
            <code title={resolvedPath}>{resolvedPath}</code>
          </p>}
        </div>
        <details className="project-extra-sources">
          <summary>{t.extraSources}{extraSources.length ? ` (${extraSources.length})` : t.optional}</summary>
          <p className="field-hint">{t.attachHint}</p>
          <SourceFolders folders={extraSources} busy={busy} onAdd={from => void addExtraSource(from)} onRemove={id => setExtraSources(previous => previous.filter(f => f.id !== id))} />
        </details>
        {problem && <p className="field-hint project-problem" role="alert">{problem.text}</p>}
      </div>
      <div className="sheet-footer">
        <p className="sheet-hint" role="status">{blocked}</p>
        <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>{t.cancel}</button>
        <ActionButton type="submit" className="primary" loading={busy} loadingLabel={t.creatingProject} disabled={!name || !hasLocation || !!problem?.blocks}>{t.createProject}</ActionButton>
      </div>
    </form>
  </dialog>;
}

export function SourceFolders({ folders, busy, onAdd, onRemove }: { folders: SourceFolder[]; busy: boolean; onAdd: (from: HTMLButtonElement) => void; onRemove?: (id: string) => void }) {
  const { t } = useLanguage();
  return <div className="source-folders" role="group" aria-label={t.sources}>
    {folders.length ? <ul>{folders.map(folder => <li key={folder.id}>
      <Icon name="folder" size={18} /><span className="source-folder-name"><strong>{folder.name}</strong><small>{folder.root}</small></span>
      {onRemove && <button type="button" className="icon-button" disabled={busy} aria-label={t.removeItem(folder.name)} onClick={() => onRemove(folder.id)}><Icon name="close" size={16} /></button>}
    </li>)}</ul> : <p className="source-empty"><Icon name="folder" size={18} stroke={1.6} /><span>{t.noneChosen}</span></p>}
    <ActionButton className="source-add" loading={busy} loadingLabel={t.choosingFolder} onClick={e => onAdd(e.currentTarget)}><Icon name="folder-plus" size={16} stroke={1.6} />{t.addFolder}</ActionButton>
  </div>;
}
