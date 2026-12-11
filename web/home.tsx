import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { beneath, lastSegment, type BrowserClient, type FolderSelection, type ProjectSummary, type SourceFolder } from '../src/browser.js';
import { onPlatform } from './platform.js';
import { Icon } from './icons.js';
import { ActionButton, listRowVariants, springs } from './ui/index.js';

export function projectName(project: ProjectSummary) { return project.name ?? (lastSegment(project.root) || 'Project'); }
// Today at 05:47 / Yesterday / Oct 9; the full date and time go in the tooltip.
export function when(iso: string, now = new Date()) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return { text: '', full: '' };
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86400000);
  const text = days === 0 ? 'Today at ' + at.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    : days === 1 ? 'Yesterday'
    : at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
  return { text, full: at.toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' }) };
}
// The folder a project's work comes from, said the way a person names it: the home
// directory as ~, the last segments only, and every source folder counted rather than
// listed. A final segment that only repeats the project's name is dropped. The complete
// paths stay in the tooltip.
export function place(project: ProjectSummary) {
  const sources = project.sources ?? [];
  if (sources.length > 1) return { text: sources.length + ' source folders', full: sources.map(s => s.root).join('\n') };
  const full = sources[0]?.root ?? project.root;
  const short = full.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
  const home = short.startsWith('~'), parts = short.split(/[\\/]/).filter(Boolean), rest = home ? parts.slice(1) : parts;
  // A folder named after its project says nothing beside the title, so it comes off.
  if (rest.length > 1 && rest.at(-1)?.toLocaleLowerCase() === projectName(project).toLocaleLowerCase()) rest.pop();
  const tail = rest.length > 2 ? rest.slice(-2) : rest;
  const text = home ? '~/' + tail.join('/') : (short.startsWith('/') ? (rest.length > 2 ? '…/' : '/') : '') + tail.join('/');
  return { text: text || short, full };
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
  if (project.sources) return project.sources.length + (project.sources.length === 1 ? ' source folder' : ' source folders');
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
export function Home({ client, projects, folder, focusRequest, onFocused, onOpened, onChoose, onRemove, onAccessEnded }: {
  client: BrowserClient; projects: ProjectSummary[]; folder: Folder; focusRequest: boolean; onFocused: () => void;
  onOpened: (project: ProjectSummary) => void; onChoose: (project: ProjectSummary) => void; onRemove?: (project: ProjectSummary) => void; onAccessEnded: () => void;
}) {
  const [query, setQuery] = useState('');
  const [sheet, setSheet] = useState(false), [picking, setPicking] = useState(false), [failure, setFailure] = useState('');
  const trigger = useRef<HTMLElement | null>(null), openButton = useRef<HTMLButtonElement>(null), firstRow = useRef<HTMLButtonElement>(null);
  const sorted = [...projects].filter(p => !query || projectName(p).toLocaleLowerCase().includes(query.toLocaleLowerCase())).sort((a, b) => b.openedAt.localeCompare(a.openedAt));
  const refocus = useRefocus<HTMLElement>(picking);
  // "Open a project…" lands on the most recent project, or on Open folder when there is none.
  useEffect(() => { if (focusRequest) { (firstRow.current ?? openButton.current)?.focus(); onFocused(); } }, [focusRequest]);
  async function pickFolder(from: HTMLElement | null) {
    if (picking) return;
    trigger.current = from; setFailure(''); setPicking(true);
    try {
      // The OS dialog has its own bounded lifetime. Do not abort after the SDK's
      // ordinary 30-second read timeout or retry a still-open native window.
      const result = await client.call('project.pick', {}, new AbortController().signal);
      if (result.project) onOpened(result.project);
      else from?.focus();
    } catch (e) {
      const error = (e as { error?: { kind?: string; message?: string } }).error;
      if (error?.kind === 'unauthorized') onAccessEnded();
      else setFailure(error?.message ?? 'The folder could not be confirmed. Check the system folder window, then try again.');
      from?.focus();
    } finally { refocus.current = from; setPicking(false); }
  }
  const openFolder = <ActionButton ref={openButton} loading={picking} loadingLabel="Choosing folder…" onClick={e => void pickFolder(e.currentTarget)}><Icon name="folder" size={16} stroke={1.6} />Open folder…</ActionButton>;
  const newProject = <button className="primary" disabled={picking} onClick={e => { trigger.current = e.currentTarget; setSheet(true); }}><Icon name="plus" size={15} stroke={1.7} />New project</button>;
  return <section className="home">
    <div className="home-column">
      <header className="home-header">
        <h1>Your projects</h1>
        {projects.length > 0 && <div className="home-actions">{openFolder}{newProject}</div>}
      </header>
      {projects.length > 0 && <div className="home-toolbar">
        <div className="search-field project-search"><Icon name="search" size={17} stroke={1.7} /><input aria-label="Find a project" placeholder="Find a project…" value={query} onChange={e => setQuery(e.target.value)} /></div>
      </div>}
      {projects.length ? <div className="project-list" role="group" aria-label="Projects">
        {!sorted.length && <div className="empty-state compact"><p>No projects match “{query}”.</p><button onClick={() => setQuery('')}>Clear search</button></div>}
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
                <span className="project-row-name"><strong>{projectName(project)}</strong><small title={where.full}>{where.text}{project.missingRoot ? ' · Folder not found' : ''}</small></span>
                <span className="project-row-time" title={opened.full}>{opened.text && <span className="visually-hidden">Opened </span>}{opened.text}</span>
                <span className="project-row-chevron"><Icon name="chevron" size={16} stroke={1.5} /></span>
              </button>
              {onRemove && <button className="icon-button project-row-remove" aria-label={'Remove ' + projectName(project) + ' from Rho'} title="Remove from Rho · its folder stays as it is" onClick={() => onRemove(project)}><Icon name="close" size={15} /></button>}
            </motion.div>;
          })}
        </AnimatePresence>
      </div> : <div className="home-empty rho-grid-crosshair">
        <span className="empty-symbol"><Icon name="folder-plus" size={26} stroke={1.5} /></span>
        <h2>No projects yet</h2>
        <p>A project gathers the folders you work in.</p>
        <div className="home-actions">{newProject}{openFolder}</div>
      </div>}
      {picking && <p className="home-note" role="status">Choose a folder in the system window. Cancel to return here.</p>}
      {failure && <p className="home-note" role="alert">{failure}</p>}
    </div>
    {sheet && <ProjectSheet client={client} folder={folder} onOpened={onOpened} onAccessEnded={onAccessEnded} onClose={() => { setSheet(false); trigger.current?.focus(); }} />}
  </section>;
}
function ProjectSheet({ client, onClose, onOpened, onAccessEnded }: {
  client: BrowserClient; folder: Folder; onClose: () => void; onOpened: (project: ProjectSummary) => void; onAccessEnded: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(''), [folders, setFolders] = useState<FolderSelection[]>([]);
  const creation = useRef<{ key: string; changeId: string } | null>(null);
  // A problem names the next step: an alternative action, or what to change before trying again.
  const [failure, setFailure] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const refocus = useRefocus<HTMLButtonElement>(busy);
  useEffect(() => { dialog.current?.showModal(); input.current?.focus(); }, []);
  const name = value.trim();
  const check: Problem | null = name.length > 80 ? { text: 'Use a name of 80 characters or fewer.', blocks: true } : null;
  const problem = check ?? failure;
  const blocked = problem?.blocks || failure ? '' : !name ? 'Name the project to continue.' : !folders.length ? 'Add a folder to continue.' : '';
  function change(text: string) { setValue(text); setFailure(null); }
  async function attempt(work: () => Promise<ProjectSummary>, explain: (kind: string, message: string) => Problem) {
    setBusy(true); setFailure(null);
    try { onOpened(await work()); }
    catch (e) {
      const error = (e as { error?: { kind?: string; message?: string } }).error;
      if (error?.kind === 'unauthorized') { onAccessEnded(); return; }
      setFailure(explain(error?.kind ?? '', error?.message ?? (e instanceof Error ? e.message : 'The request could not be confirmed.')));
    } finally { setBusy(false); }
  }
  async function addFolder(from: HTMLButtonElement) {
    setBusy(true); setFailure(null);
    try {
      const { selection } = await client.call('project.source.pick', {}, new AbortController().signal);
      if (selection) setFolders(previous => previous.some(f => f.root === selection.root) ? previous : [...previous, selection]);
    } catch (e) {
      const error = (e as { error?: { kind?: string; message?: string } }).error;
      if (error?.kind === 'unauthorized') onAccessEnded(); else setFailure({ text: error?.message ?? 'The folder could not be selected. Try Add folder again.' });
    } finally { refocus.current = from; setBusy(false); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !name || !folders.length || problem?.blocks) return;
    const selectionIds = folders.map(f => f.selectionId), key = JSON.stringify({ name, selectionIds });
    if (creation.current?.key !== key) creation.current = { key, changeId: crypto.randomUUID() };
    void attempt(() => client.call('project.createWorkspace', { name, selectionIds, changeId: creation.current!.changeId }), (_k, message) => ({ text: message }));
  }
  return <dialog ref={dialog} className="sheet project-sheet" aria-labelledby="sheet-title" onKeyDown={trapTab}
    onCancel={e => { if (busy) e.preventDefault(); }} onClose={onClose}
    onClick={e => { if (e.target === e.currentTarget && !busy) e.currentTarget.close(); }}>
    <form onSubmit={submit}>
      <div className="sheet-head">
        <h2 id="sheet-title">Create project</h2>
        <button type="button" className="icon-button" aria-label="Close" disabled={busy} onClick={() => dialog.current?.close()}><Icon name="close" size={18} /></button>
      </div>
      <div className="sheet-body">
        <div className={'field' + (problem ? ' invalid' : '')}>
          <label htmlFor="sheet-input">Project name</label>
          <input id="sheet-input" ref={input} placeholder="e.g. Airquality study" value={value} onChange={e => change(e.target.value)} autoComplete="off" spellCheck={false} aria-invalid={!!check} />
        </div>
        <div className="field"><span id="source-folders-label">Source folders</span>
          <SourceFolders folders={folders} busy={busy} onAdd={from => void addFolder(from)} onRemove={id => setFolders(previous => previous.filter(f => f.id !== id))} />
        </div>
        {problem && <p className="field-hint project-problem" role="alert">{problem.text}</p>}
      </div>
      <div className="sheet-footer">
        <p className="sheet-hint" role="status">{blocked}</p>
        <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
        <ActionButton type="submit" className="primary" loading={busy} loadingLabel="Creating project…" disabled={!name || !folders.length || !!problem?.blocks}>Create project</ActionButton>
      </div>
    </form>
  </dialog>;
}

export function SourceFolders({ folders, busy, onAdd, onRemove }: { folders: SourceFolder[]; busy: boolean; onAdd: (from: HTMLButtonElement) => void; onRemove?: (id: string) => void }) {
  return <div className="source-folders" role="group" aria-label="Source folders">
    {folders.length ? <ul>{folders.map(folder => <li key={folder.id}>
      <Icon name="folder" size={18} /><span className="source-folder-name"><strong>{folder.name}</strong><small>{folder.root}</small></span>
      {onRemove && <button type="button" className="icon-button" disabled={busy} aria-label={'Remove ' + folder.name} onClick={() => onRemove(folder.id)}><Icon name="close" size={16} /></button>}
    </li>)}</ul> : <p className="source-empty"><Icon name="folder" size={18} stroke={1.6} /><span>No folder chosen</span></p>}
    <ActionButton className="source-add" loading={busy} loadingLabel="Choosing folder…" onClick={e => onAdd(e.currentTarget)}><Icon name="folder-plus" size={16} stroke={1.6} />Add folder…</ActionButton>
  </div>;
}
