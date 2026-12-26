import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { beneath, lastSegment, type BrowserClient, type FolderSelection, type ProjectSummary, type SourceFolder } from '../src/browser.js';
import { onPlatform } from './platform.js';
import { Icon } from './icons.js';
import { ActionButton, listRowVariants, springs } from './ui/index.js';
import { ProjectActionMenu, sortProjects } from './project-list.js';
import { ProjectAvatar } from './project-avatar.js';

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
  const sources = (project.sources ?? []).filter(s => s.root !== project.root);
  if (project.workspace) {
    const srcText = sources.length > 1 ? `${sources.length} source folders` : sources[0] ? shortFolder(sources[0].root) : '';
    const text = srcText ? `Managed workspace · ${srcText}` : 'Managed workspace';
    const full = [
      `Working folder (outputs & notes): ${project.root}`,
      ...(sources.length ? ['Attached source folders:', ...sources.map(s => s.root)] : []),
    ].join('\n');
    return { text, full };
  }
  const base = shortFolder(project.root);
  if (!sources.length) return { text: base, full: project.root };
  const extra = `+${sources.length} source ${sources.length === 1 ? 'folder' : 'folders'}`;
  const full = [
    `Project folder: ${project.root}`,
    'Attached source folders:',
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
export function Home({
  client,
  projects,
  folder,
  focusRequest,
  onFocused,
  createRequest = 0,
  pinnedIds = [],
  onTogglePin,
  onCreateProject,
  onNewConversation,
  onProjectSettings,
  onRevealProject,
  onCopyError,
  onOpened,
  onChoose,
  onRemove,
  onAccessEnded,
}: {
  client: BrowserClient;
  projects: ProjectSummary[];
  folder: Folder;
  focusRequest: boolean;
  onFocused: () => void;
  createRequest?: number;
  pinnedIds?: readonly string[];
  onTogglePin?: (project: ProjectSummary) => void;
  onCreateProject?: (trigger: HTMLElement | null) => void;
  onNewConversation?: (project: ProjectSummary) => void;
  onProjectSettings?: (project: ProjectSummary) => void;
  onRevealProject?: (project: ProjectSummary) => void;
  onCopyError?: (message: string) => void;
  onOpened: (project: ProjectSummary) => void;
  onChoose: (project: ProjectSummary) => void;
  onRemove?: (project: ProjectSummary) => void;
  onAccessEnded: () => void;
}) {
  const [query, setQuery] = useState('');
  const [sheet, setSheet] = useState(false), [picking, setPicking] = useState(false), [failure, setFailure] = useState('');
  const [menuProjectId, setMenuProjectId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const trigger = useRef<HTMLElement | null>(null), openButton = useRef<HTMLButtonElement>(null), firstRow = useRef<HTMLButtonElement>(null);
  const menuAnchors = useRef(new Map<string, HTMLButtonElement | null>());
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinnedSet = new Set(pinnedIds);
  const sorted = sortProjects(
    projects.filter(p => !query || projectName(p).toLocaleLowerCase().includes(query.toLocaleLowerCase())),
    pinnedIds,
  );
  const refocus = useRefocus<HTMLElement>(picking);
  useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current); }, []);
  // "Open a project…" lands on the most recent project, or on Open folder when there is none.
  useEffect(() => { if (focusRequest) { (firstRow.current ?? openButton.current)?.focus(); onFocused(); } }, [focusRequest]);
  useEffect(() => { if (createRequest > 0) setSheet(true); }, [createRequest]);
  function copyValue(project: ProjectSummary, value: string, label: string) {
    navigator.clipboard.writeText(value).then(() => {
      setCopiedId(project.id);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopiedId(prev => (prev === project.id ? null : prev)), 1400);
    }, () => {
      onCopyError?.(`Could not copy ${label}.`);
    });
  }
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
  const newProject = <button className="primary" disabled={picking} onClick={e => {
    if (onCreateProject) onCreateProject(e.currentTarget);
    else { trigger.current = e.currentTarget; setSheet(true); }
  }}><Icon name="plus" size={15} stroke={1.7} />New project</button>;
  const menuTarget = menuProjectId ? projects.find(p => p.id === menuProjectId) ?? null : null;
  return <section className="home">
    <div className="home-column">
      <header className="home-header">
        <h1>Your projects</h1>
        {projects.length > 0 && <div className="home-actions">{openFolder}{newProject}</div>}
      </header>
      {picking && <p className="home-note" role="status">Choose a folder in the system window. Cancel to return here.</p>}
      {failure && <p className="home-note" role="alert">{failure}</p>}
      {projects.length > 0 && <div className="home-toolbar">
        <div className="search-field project-search"><Icon name="search" size={17} stroke={1.7} /><input aria-label="Find a project" placeholder="Find a project…" value={query} onChange={e => setQuery(e.target.value)} /></div>
      </div>}
      {projects.length ? <div className="project-list" role="group" aria-label="Projects">
        {!sorted.length && <div className="empty-state compact"><p>No projects match “{query}”.</p><button onClick={() => setQuery('')}>Clear search</button></div>}
        <AnimatePresence mode="popLayout" initial={false}>
          {sorted.map((project, index) => {
            const opened = when(project.openedAt), where = place(project);
            const name = projectName(project);
            const pinned = pinnedSet.has(project.id);
            const menuOpen = menuProjectId === project.id;
            const isCopied = copiedId === project.id;
            return <motion.div
              layout="position"
              custom={index}
              variants={listRowVariants}
              initial="initial"
              animate="animate"
              exit="exit"
              transition={{ layout: springs.snappy }}
              className={'project-row-line removable' + (menuOpen ? ' menu-open' : '')}
              key={project.id}
              onContextMenu={event => { event.preventDefault(); setMenuProjectId(project.id); }}
            >
              <button ref={index === 0 ? firstRow : undefined} className="project-row" onClick={() => onChoose(project)}>
                <ProjectAvatar project={project} size="lg" />
                <span className="project-row-name">
                  <strong className="project-row-title">
                    <span>{name}</span>
                    {pinned && <span className="project-row-pin" title="Pinned project" aria-label="Pinned"><Icon name="pin" size={13} /></span>}
                  </strong>
                  <small title={where.full}>{where.text}{project.missingRoot ? ' · Folder not found' : ''}</small>
                </span>
                <span className="project-row-time" title={opened.full}>{opened.text && <span className="visually-hidden">Opened </span>}{opened.text}</span>
                <span className="project-row-chevron"><Icon name="chevron" size={16} stroke={1.5} /></span>
              </button>
              <button
                ref={el => { menuAnchors.current.set(project.id, el); }}
                type="button"
                className="icon-button project-row-remove project-row-more"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label={'Project actions for ' + name}
                title="Project actions"
                onClick={() => setMenuProjectId(prev => (prev === project.id ? null : project.id))}
              >
                <Icon name={isCopied ? 'check' : 'more-vertical'} size={15} />
              </button>
            </motion.div>;
          })}
        </AnimatePresence>
      </div> : <div className="home-empty rho-grid-crosshair">
        <span className="empty-symbol"><Icon name="folder-plus" size={26} stroke={1.5} /></span>
        <h2>No projects yet</h2>
        <p>A project gathers the folders you work in.</p>
        <div className="home-actions">{newProject}{openFolder}</div>
      </div>}
    </div>
    {menuTarget && (
      <ProjectActionMenu
        open={!!menuTarget}
        anchor={menuAnchors.current.get(menuTarget.id) ?? null}
        placement="bottom-end"
        project={menuTarget}
        pinned={pinnedSet.has(menuTarget.id)}
        onClose={refocus => {
          const targetId = menuTarget.id;
          setMenuProjectId(null);
          if (refocus) menuAnchors.current.get(targetId)?.focus({ preventScroll: true });
        }}
        onTogglePin={() => onTogglePin?.(menuTarget)}
        onNewConversation={onNewConversation ? () => onNewConversation(menuTarget) : undefined}
        onCopyName={() => copyValue(menuTarget, projectName(menuTarget), 'project name')}
        onCopyPath={() => copyValue(menuTarget, menuTarget.root, 'folder path')}
        onSettings={onProjectSettings ? () => onProjectSettings(menuTarget) : undefined}
        onReveal={onRevealProject ? () => onRevealProject(menuTarget) : undefined}
        onRemove={onRemove ? () => onRemove(menuTarget) : undefined}
      />
    )}
    {!onCreateProject && sheet && <ProjectSheet client={client} folder={folder} onOpened={onOpened} onAccessEnded={onAccessEnded} onClose={() => { setSheet(false); trigger.current?.focus(); }} />}
  </section>;
}
const normalizeTitle = (value: string) => value.toLocaleLowerCase().replace(/[\s_-]+/g, '');
const sameFolderTitle = (a: string, b: string) => !!a && !!b && normalizeTitle(a) === normalizeTitle(b);

export function ProjectSheet({ client, folder, onClose, onOpened, onAccessEnded }: {
  client: BrowserClient; folder: Folder; onClose: () => void; onOpened: (project: ProjectSummary) => void; onAccessEnded: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [location, setLocation] = useState<FolderSelection | null>(null);
  const [folderMode, setFolderMode] = useState<'direct' | 'subfolder'>('direct');
  const [extraSources, setExtraSources] = useState<FolderSelection[]>([]);
  const creation = useRef<{ key: string; changeId: string } | null>(null);
  // A problem names the next step: an alternative action, or what to change before trying again.
  const [failure, setFailure] = useState<Problem | null>(null);
  const [picking, setPicking] = useState<'location' | 'source' | null>(null);
  const [creating, setCreating] = useState(false);
  const busy = creating || picking !== null;
  const refocus = useRefocus<HTMLButtonElement>(busy);
  useEffect(() => { dialog.current?.showModal(); input.current?.focus(); }, []);
  const name = value.trim();
  const invalidName = !!name && (/[\\/]/.test(name) || ['.', '..', '.rho', '.git'].includes(name));
  const check: Problem | null = name.length > 80
    ? { text: 'Use a name of 80 characters or fewer.', blocks: true }
    : invalidName
      ? { text: 'Avoid / or \\ and reserved names (. , .. , .rho , .git) in the project name.', blocks: true }
      : null;
  const problem = check ?? failure;
  const hasLocation = !!location || !!folder.root;
  const blocked = picking
    ? 'Choose a folder in the system window…'
    : problem?.blocks || failure
      ? ''
      : !name
        ? 'Name the project to continue.'
        : !hasLocation
          ? 'Choose a project folder to continue.'
          : '';
  const sep = location?.root.includes('\\') && !location.root.includes('/') ? '\\' : '/';
  const resolvedPath = location
    ? (folderMode === 'direct' ? location.root : location.root.replace(/[\\/]+$/, '') + sep + (name || 'new-project'))
    : (folder.label && name ? folder.label.replace(/[\\/]+$/, '') + '/' + name : folder.label || '');
  function change(text: string) { setValue(text); setFailure(null); }
  async function attempt(work: () => Promise<ProjectSummary>, explain: (kind: string, message: string) => Problem) {
    setCreating(true); setFailure(null);
    try { onOpened(await work()); }
    catch (e) {
      const error = (e as { error?: { kind?: string; message?: string } }).error;
      if (error?.kind === 'unauthorized') { onAccessEnded(); return; }
      setFailure(explain(error?.kind ?? '', error?.message ?? (e instanceof Error ? e.message : 'The request could not be confirmed.')));
    } finally { setCreating(false); }
  }
  async function chooseLocation(from: HTMLButtonElement) {
    setPicking('location'); setFailure(null);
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
      if (error?.kind === 'unauthorized') onAccessEnded(); else setFailure({ text: error?.message ?? 'The folder could not be selected. Try Choose folder again.' });
    } finally { refocus.current = from; setPicking(null); }
  }
  async function addExtraSource(from: HTMLButtonElement) {
    setPicking('source'); setFailure(null);
    try {
      const { selection } = await client.call('project.source.pick', { purpose: 'source' }, new AbortController().signal);
      if (selection) {
        if (location && folderMode === 'direct' && selection.root === location.root) {
          setFailure({ text: 'That folder is already selected as the project folder.' });
        } else {
          setExtraSources(previous => previous.some(f => f.root === selection.root) ? previous : [...previous, selection]);
        }
      }
    } catch (e) {
      const error = (e as { error?: { kind?: string; message?: string } }).error;
      if (error?.kind === 'unauthorized') onAccessEnded(); else setFailure({ text: error?.message ?? 'The folder could not be selected. Try Add folder again.' });
    } finally { refocus.current = from; setPicking(null); }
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
        <h2 id="sheet-title">Create project</h2>
        <button type="button" className="icon-button" aria-label="Close" disabled={busy} onClick={() => dialog.current?.close()}><Icon name="close" size={18} /></button>
      </div>
      <div className="sheet-body">
        <div className={'field' + (problem ? ' invalid' : '')}>
          <label htmlFor="sheet-input">Project name</label>
          <input id="sheet-input" ref={input} placeholder="e.g. Airquality study" value={value} onChange={e => change(e.target.value)} autoComplete="off" spellCheck={false} aria-invalid={!!check} />
        </div>
        <div className="field">
          <span id="project-location-label">Project folder</span>
          <div className="source-folders" role="group" aria-labelledby="project-location-label">
            {location ? <ul><li>
              <Icon name="folder" size={18} /><span className="source-folder-name"><strong>{location.name}</strong><small>{location.root}</small></span>
              <button type="button" className="icon-button" disabled={busy} aria-label="Clear chosen folder" onClick={() => setLocation(null)}><Icon name="close" size={16} /></button>
            </li></ul>
              : folder.root ? <p className="source-empty"><Icon name="folder" size={18} stroke={1.6} /><span>Default: {folder.label}</span></p>
              : <p className="source-empty"><Icon name="folder" size={18} stroke={1.6} /><span>Choose where this project and its results are saved</span></p>}
            <ActionButton className="source-add" loading={picking === 'location'} disabled={busy} loadingLabel="Choosing folder…" onClick={e => void chooseLocation(e.currentTarget)}><Icon name="folder-plus" size={16} stroke={1.6} />{location ? 'Change folder…' : 'Choose folder…'}</ActionButton>
          </div>
          {location && <div className="project-location-modes" role="radiogroup" aria-label="Folder placement">
            <label className="project-mode-option">
              <input type="radio" name="folder-mode" checked={folderMode === 'direct'} onChange={() => setFolderMode('direct')} disabled={busy} />
              <span>Use this folder directly</span>
            </label>
            <label className="project-mode-option">
              <input type="radio" name="folder-mode" checked={folderMode === 'subfolder'} onChange={() => setFolderMode('subfolder')} disabled={busy} />
              <span>Create a subfolder inside it</span>
            </label>
          </div>}
          {resolvedPath && <p className="project-path-preview" role="status">
            <span>Files, scripts, results and notes save to:</span>
            <code title={resolvedPath}>{resolvedPath}</code>
          </p>}
        </div>
        <details className="project-extra-sources">
          <summary>Additional source folders{extraSources.length ? ` (${extraSources.length})` : ' (optional)'}</summary>
          <p className="field-hint">Attach external data folders to browse alongside this project without copying them. Scripts and results still save to the project folder above.</p>
          <SourceFolders folders={extraSources} busy={picking === 'source'} disabled={busy} onAdd={from => void addExtraSource(from)} onRemove={id => setExtraSources(previous => previous.filter(f => f.id !== id))} />
        </details>
        {problem && <p className="field-hint project-problem" role="alert">{problem.text}</p>}
      </div>
      <div className="sheet-footer">
        <p className="sheet-hint" role="status">{blocked}</p>
        <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
        <ActionButton type="submit" className="primary" loading={creating} loadingLabel="Creating project…" disabled={busy || !name || !hasLocation || !!problem?.blocks}>Create project</ActionButton>
      </div>
    </form>
  </dialog>;
}

export function SourceFolders({ folders, busy, disabled = busy, onAdd, onRemove }: { folders: SourceFolder[]; busy: boolean; disabled?: boolean; onAdd: (from: HTMLButtonElement) => void; onRemove?: (id: string) => void }) {
  return <div className="source-folders" role="group" aria-label="Source folders">
    {folders.length ? <ul>{folders.map(folder => <li key={folder.id}>
      <Icon name="folder" size={18} /><span className="source-folder-name"><strong>{folder.name}</strong><small>{folder.root}</small></span>
      {onRemove && <button type="button" className="icon-button" disabled={disabled} aria-label={'Remove ' + folder.name} onClick={() => onRemove(folder.id)}><Icon name="close" size={16} /></button>}
    </li>)}</ul> : <p className="source-empty"><Icon name="folder" size={18} stroke={1.6} /><span>No folder chosen</span></p>}
    <ActionButton className="source-add" loading={busy} disabled={disabled} loadingLabel="Choosing folder…" onClick={e => onAdd(e.currentTarget)}><Icon name="folder-plus" size={16} stroke={1.6} />Add folder…</ActionButton>
  </div>;
}
