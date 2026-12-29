import { uiText } from './i18n/messages.js';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import * as motion from 'motion/react-m';
import { beneath, lastSegment, type BrowserClient, type ProjectSummary, type SourceFolder } from '../src/browser.js';
import { getLanguage, useLanguage } from './i18n/index.js';
import { Icon } from './icons.js';
import { ActionButton, listRowVariants, springs } from './ui/index.js';
import { ProjectActionMenu, sortProjects } from './project-list.js';
import { ProjectAvatar } from './project-avatar.js';

const ProjectSheet = lazy(() => import('./project-sheet.js').then(m => ({ default: m.ProjectSheet })));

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
  const { t } = useLanguage();
  const [query, setQuery] = useState('');
  const [sheet, setSheet] = useState(false);
  const [menuProjectId, setMenuProjectId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const trigger = useRef<HTMLElement | null>(null), createButton = useRef<HTMLButtonElement>(null), firstRow = useRef<HTMLButtonElement>(null);
  const menuAnchors = useRef(new Map<string, HTMLButtonElement | null>());
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinnedSet = new Set(pinnedIds);
  const sorted = sortProjects(
    projects.filter(p => !query || projectName(p).toLocaleLowerCase().includes(query.toLocaleLowerCase())),
    pinnedIds,
  );
  useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current); }, []);
  // "Open a project…" lands on the most recent project, or on New project when there is none.
  useEffect(() => { if (focusRequest) { (firstRow.current ?? createButton.current)?.focus(); onFocused(); } }, [focusRequest]);
  useEffect(() => { if (createRequest > 0) setSheet(true); }, [createRequest]);
  function copyValue(project: ProjectSummary, value: string, label: string) {
    navigator.clipboard.writeText(value).then(() => {
      setCopiedId(project.id);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopiedId(prev => (prev === project.id ? null : prev)), 1400);
    }, () => {
      onCopyError?.(uiText("Could not copy {0}.", label));
    });
  }
  const newProject = <button ref={createButton} className="primary" onClick={e => {
    if (onCreateProject) onCreateProject(e.currentTarget);
    else { trigger.current = e.currentTarget; setSheet(true); }
  }}><Icon name="plus" size={15} stroke={1.7} />{t.newProject}</button>;
  const menuTarget = menuProjectId ? projects.find(p => p.id === menuProjectId) ?? null : null;
  return <section className="home">
    <div className="home-column">
      <header className="home-header">
        <h1>{t.yourProjects}</h1>
        {projects.length > 0 && <div className="home-actions">{newProject}</div>}
      </header>
      {projects.length > 0 && <div className="home-toolbar">
        <div className="search-field project-search"><Icon name="search" size={17} stroke={1.7} /><input aria-label={t.findProject} placeholder={t.findPlaceholder} value={query} onChange={e => setQuery(e.target.value)} /></div>
      </div>}
      {projects.length ? <div className="project-list" role="group" aria-label={t.projects}>
        {!sorted.length && <div className="empty-state compact"><p>{t.noMatch(query)}</p><button onClick={() => setQuery('')}>{t.clearSearch}</button></div>}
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
                    {pinned && <span className="project-row-pin" title={uiText("Pinned project")} aria-label={uiText("Pinned")}><Icon name="pin" size={13} /></span>}
                  </strong>
                  <small title={where.full}>{where.text}{project.missingRoot ? ' · ' + t.missingFolder : ''}</small>
                </span>
                <span className="project-row-time" title={opened.full}>{opened.text && <span className="visually-hidden">{t.opened}</span>}{opened.text}</span>
                <span className="project-row-chevron"><Icon name="chevron" size={16} stroke={1.5} /></span>
              </button>
              <button
                ref={el => { menuAnchors.current.set(project.id, el); }}
                type="button"
                className="icon-button project-row-remove project-row-more"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label={uiText("Project actions for ") + name}
                title={uiText("Project actions")}
                onClick={() => setMenuProjectId(prev => (prev === project.id ? null : project.id))}
              >
                <Icon name={isCopied ? 'check' : 'more-vertical'} size={15} />
              </button>
            </motion.div>;
          })}
        </AnimatePresence>
      </div> : <div className="home-empty rho-grid-crosshair">
        <span className="empty-symbol"><Icon name="folder-plus" size={26} stroke={1.5} /></span>
        <h2>{t.noProjects}</h2>
        <p>{t.projectIntro}</p>
        <div className="home-actions">{newProject}</div>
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
    {!onCreateProject && sheet && <Suspense fallback={null}><ProjectSheet client={client} folder={folder} projects={projects} onOpened={onOpened} onAccessEnded={onAccessEnded} onClose={() => { setSheet(false); trigger.current?.focus(); }} /></Suspense>}
  </section>;
}

export function SourceFolders({ folders, busy, disabled = busy, onAdd, onRemove }: { folders: SourceFolder[]; busy: boolean; disabled?: boolean; onAdd: (from: HTMLButtonElement) => void; onRemove?: (id: string) => void }) {
  const { t } = useLanguage();
  return <div className="source-folders" role="group" aria-label={t.sources}>
    {folders.length ? <ul>{folders.map(folder => <li key={folder.id}>
      <Icon name="folder" size={18} /><span className="source-folder-name"><strong>{folder.name}</strong><small>{folder.root}</small></span>
      {onRemove && <button type="button" className="icon-button" disabled={disabled} aria-label={t.removeItem(folder.name)} onClick={() => onRemove(folder.id)}><Icon name="close" size={16} /></button>}
    </li>)}</ul> : <p className="source-empty"><Icon name="folder" size={18} stroke={1.6} /><span>{t.noneChosen}</span></p>}
    <ActionButton className="source-add" loading={busy} disabled={disabled} loadingLabel={t.choosingFolder} onClick={e => onAdd(e.currentTarget)}><Icon name="folder-plus" size={16} stroke={1.6} />{t.addFolder}</ActionButton>
  </div>;
}
