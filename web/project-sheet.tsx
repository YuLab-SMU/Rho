import { useEffect, useRef, useState, type FormEvent } from 'react';
import { type BrowserClient, type FolderSelection, type ProjectSummary } from '../src/browser.js';
import { useLanguage } from './i18n/index.js';
import { Icon } from './icons.js';
import { ActionButton } from './ui/index.js';
import { SourceFolders, trapTab, type Folder } from './home.js';
import { ProjectAvatarPickerButton, setProjectAvatar, type ProjectAvatarConfig } from './project-avatar.js';

interface Problem { text: string; next?: { label: string; run: () => void }; blocks?: boolean }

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

const trimTrailingSlash = (value: string) => value.replace(/[\\/]+$/, '');
const cachedLocalDefaultFolder = new WeakMap<BrowserClient, Folder>();

export function ProjectSheet({ client, folder, projects, onClose, onOpened, onAccessEnded }: {
  client: BrowserClient; folder: Folder; projects?: ProjectSummary[]; onClose: () => void; onOpened: (project: ProjectSummary) => void; onAccessEnded: () => void;
}) {
  const { t } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null), input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [draftAvatar, setDraftAvatar] = useState<ProjectAvatarConfig | null>(null);
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [location, setLocation] = useState<FolderSelection | null>(null);
  const [localDefault, setLocalDefault] = useState<Folder | null>(() =>
    folder.root ? null : (cachedLocalDefaultFolder.get(client) ?? null),
  );
  const [folderMode, setFolderMode] = useState<'direct' | 'subfolder'>('direct');
  const [extraSources, setExtraSources] = useState<FolderSelection[]>([]);
  const creation = useRef<{ key: string; changeId: string } | null>(null);
  const [failure, setFailure] = useState<Problem | null>(null);
  const [picking, setPicking] = useState<'location' | 'source' | null>(null);
  const [creating, setCreating] = useState(false);
  const busy = creating || picking !== null;
  const refocus = useRefocus<HTMLButtonElement>(busy);
  useEffect(() => { dialog.current?.showModal(); input.current?.focus(); }, []);
  useEffect(() => {
    if (folder.root || localDefault) return;
    const abort = new AbortController();
    void client.projectDefaults(abort.signal)
      .then(value => {
        if (!value?.root) return;
        const next = { root: value.root, label: value.label || value.root };
        cachedLocalDefaultFolder.set(client, next);
        setLocalDefault(next);
      })
      .catch(() => {});
    return () => { abort.abort(); };
  }, [client, folder.root, localDefault]);
  const effectiveFolder = folder.root ? folder : (localDefault ?? folder);
  const typedName = value.trim();
  const nameOptional = !!location && folderMode === 'direct';
  const name = typedName || (nameOptional ? location.name : '');
  const invalidName = !!name && (/[\\/]/.test(name) || ['.', '..', '.rho', '.git'].includes(name));
  const check: Problem | null = name.length > 80
    ? { text: t.nameLength, blocks: true }
    : invalidName
      ? { text: t.invalidName, blocks: true }
      : null;
  const problem = check ?? failure;
  const hasLocation = !!location || !!effectiveFolder.root;
  const blocked = picking
    ? t.pickerHint
    : problem?.blocks || failure
      ? ''
      : !name
        ? (!location ? t.enterNameOrFolder : t.enterName)
        : !hasLocation
          ? t.chooseLocation
          : '';
  const sep = location?.root.includes('\\') && !location.root.includes('/') ? '\\' : '/';
  const existingProject = location && folderMode === 'direct'
    ? (projects?.find(p => trimTrailingSlash(p.root) === trimTrailingSlash(location.root)) ?? null)
    : null;
  const resolvedPath = location
    ? (folderMode === 'direct' ? location.root : (name ? location.root.replace(/[\\/]+$/, '') + sep + name : ''))
    : (effectiveFolder.label && name ? effectiveFolder.label.replace(/[\\/]+$/, '') + '/' + name : '');
  function finishProject(project: ProjectSummary) {
    if (draftAvatar) setProjectAvatar(project.id, draftAvatar);
    onOpened(project);
  }
  function change(text: string) { setValue(text); setFailure(null); }
  async function attempt(work: () => Promise<ProjectSummary>, explain: (kind: string, message: string) => Problem) {
    setCreating(true); setFailure(null);
    try { finishProject(await work()); }
    catch (e) {
      const error = (e as { error?: { kind?: string; message?: string } }).error;
      if (error?.kind === 'unauthorized') { onAccessEnded(); return; }
      setFailure(explain(error?.kind ?? '', error?.message ?? (e instanceof Error ? e.message : t.requestFailed)));
    } finally { setCreating(false); }
  }
  async function chooseLocation(from: HTMLButtonElement) {
    setPicking('location'); setFailure(null);
    try {
      const { selection } = await client.call('project.source.pick', { purpose: 'project' }, new AbortController().signal);
      if (selection) {
        setLocation(selection);
        setExtraSources(previous => previous.filter(f => f.root !== selection.root));
        setFolderMode('direct');
      }
    } catch (e) {
      const error = (e as { error?: { kind?: string; message?: string } }).error;
      if (error?.kind === 'unauthorized') onAccessEnded();
      else setFailure({ text: t.chooseFailed + (error?.message ? ' ' + error.message : '') });
    } finally { refocus.current = from; setPicking(null); }
  }
  async function addExtraSource(from: HTMLButtonElement) {
    setPicking('source'); setFailure(null);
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
    } finally { refocus.current = from; setPicking(null); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !name || !hasLocation || problem?.blocks) return;
    if (existingProject) {
      finishProject(existingProject);
      return;
    }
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
  return <dialog ref={dialog} className="sheet project-sheet" aria-labelledby="sheet-title" onKeyDown={e => { if (e.key === 'Escape' && !e.defaultPrevented && !busy && !avatarPickerOpen) { e.preventDefault(); dialog.current?.close(); return; } trapTab(e); }}
    onCancel={e => { if (busy || avatarPickerOpen) e.preventDefault(); }} onClose={onClose}
    onClick={e => { if (e.target === e.currentTarget && !busy && !avatarPickerOpen) e.currentTarget.close(); }}>
    <form onSubmit={submit}>
      <div className="sheet-head">
        <h2 id="sheet-title">{t.createProject}</h2>
        <button type="button" className="icon-button" aria-label={t.close} disabled={busy} onClick={() => dialog.current?.close()}><Icon name="close" size={18} /></button>
      </div>
      <div className="sheet-body">
        <div className={'field' + (problem ? ' invalid' : '')}>
          <label htmlFor="sheet-input">{t.projectName}{nameOptional ? t.optional : ''}</label>
          <div className={'project-name-group' + (check ? ' invalid' : '')}>
            <ProjectAvatarPickerButton value={draftAvatar} name={name} disabled={busy} onChange={setDraftAvatar} onOpenChange={setAvatarPickerOpen} />
            <input id="sheet-input" ref={input} placeholder={location ? location.name : t.nameExample} value={value} onChange={e => change(e.target.value)} autoComplete="off" spellCheck={false} aria-invalid={!!check} />
          </div>
        </div>
        <div className="field">
          <span id="project-location-label">{t.projectFolder}</span>
          <div className={'project-folder-card' + (location ? ' has-folder' : '')} role="group" aria-labelledby="project-location-label">
            {location ? (
              <div className="project-folder-picked">
                <div className="project-folder-row">
                  <Icon name="folder" size={18} />
                  <span className="source-folder-name"><strong>{location.name}</strong><small>{location.root}</small></span>
                  <ActionButton className="small-button" loading={picking === 'location'} disabled={busy} loadingLabel={t.choosingFolder} onClick={e => void chooseLocation(e.currentTarget)}>{t.changeFolder}</ActionButton>
                  <button type="button" className="icon-button" disabled={busy} aria-label={t.clearChosen} onClick={() => setLocation(null)}><Icon name="close" size={16} /></button>
                </div>
                <div className="project-location-modes" role="radiogroup" aria-label={t.placement}>
                  <label className={'project-mode-option' + (folderMode === 'direct' ? ' active' : '')}>
                    <input type="radio" name="folder-mode" checked={folderMode === 'direct'} onChange={() => setFolderMode('direct')} disabled={busy} />
                    <span>{t.direct}</span>
                  </label>
                  <label className={'project-mode-option' + (folderMode === 'subfolder' ? ' active' : '')}>
                    <input type="radio" name="folder-mode" checked={folderMode === 'subfolder'} onChange={() => setFolderMode('subfolder')} disabled={busy} />
                    <span>{t.subfolder}</span>
                  </label>
                </div>
              </div>
            ) : (
              <div className="project-folder-drop">
                {effectiveFolder.root ? (
                  <p className="project-folder-prompt is-default">
                    <span className="project-folder-prompt-label">{t.defaultLocation}</span>
                    <code title={effectiveFolder.root}>{effectiveFolder.label}</code>
                  </p>
                ) : (
                  <p className="project-folder-prompt">{t.whereToSave}</p>
                )}
                <div className="project-folder-actions">
                  <ActionButton className="source-add" loading={picking === 'location'} disabled={busy} loadingLabel={t.choosingFolder} onClick={e => void chooseLocation(e.currentTarget)}><Icon name="folder-plus" size={15} stroke={1.7} />{t.chooseFolder}</ActionButton>
                </div>
              </div>
            )}
          </div>
          {resolvedPath && <p className="project-path-preview" role="status">
            <span>{t.saveTo}</span>
            <code title={resolvedPath}>{resolvedPath}</code>
          </p>}
        </div>
        <details className="project-extra-sources">
          <summary>{t.extraSources}{extraSources.length ? ` (${extraSources.length})` : t.optional}</summary>
          <p className="field-hint">{t.attachHint}</p>
          <SourceFolders folders={extraSources} busy={picking === 'source'} disabled={busy} onAdd={from => void addExtraSource(from)} onRemove={id => setExtraSources(previous => previous.filter(f => f.id !== id))} />
        </details>
        {problem && <p className="field-hint project-problem" role="alert">{problem.text}</p>}
      </div>
      <div className="sheet-footer">
        <p className="sheet-hint" role="status">{blocked}</p>
        <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>{t.cancel}</button>
        <ActionButton type="submit" className="primary" loading={creating} loadingLabel={t.creatingProject} disabled={busy || !name || !hasLocation || !!problem?.blocks}>{existingProject ? t.openProjectTitle : t.createProject}</ActionButton>
      </div>
    </form>
  </dialog>;
}
