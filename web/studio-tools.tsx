import { lazy, Suspense, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { Icon, type IconName } from './icons.js';
import { fileIcon, size, sourceLabels, type Entry } from './project.js';
import { agentDisplayName } from './brand-marks.js';
import { folderName, kindOf, sourceRowOrder, type SourceItem, type SourceRow } from './sources.js';
import { StudioToolsContext, type StudioTools } from './studio-tools-context.js';
import './studio-tools.css';

export { StudioToolsContext, type StudioTools } from './studio-tools-context.js';

const ConsolePage = lazy(() => import('./console.js').then(m => ({ default: m.ConsolePage })));
const TerminalPane = lazy(() => import('./terminal.js').then(m => ({ default: m.TerminalPane })));
const outside = <p className="tool-note">This view shows in a Studio workspace.</p>;

// The Terminal view has two forms. Terminal is a shell in the project folder, which the person and
// the Agent can both use.
// Commands is the record: the Agent's commands by message, the person's single commands between
// them, and a line to run one. The view keeps its form and its terminal with the page.
export type TerminalForm = 'terminal' | 'commands';
export function ConsoleView({ client, snapshot, view, headerTarget, onProps, onNewTerminal }: {
  client: BrowserClient; snapshot: WorkspaceSnapshot; view: { id?: string; props: Record<string, unknown> };
  headerTarget?: HTMLElement | null; onProps?: (props: Record<string, unknown>) => void; onNewTerminal?: () => void;
}) {
  const tools = useContext(StudioToolsContext);
  // The person at this machine draws a terminal; another tab reads the commands.
  const typed = snapshot.catalog.operations.some(o => o.method === 'console.terminal.open' && o.authorized && o.state === 'available');
  const saved: TerminalForm = view.props.form === 'commands' || !typed ? 'commands' : 'terminal';
  const [form, setForm] = useState<TerminalForm>(saved);
  useEffect(() => setForm(saved), [saved]);
  // A message's commands, asked for from the board, show in the record.
  useEffect(() => { if (tools?.consoleTurn) setForm('commands'); }, [tools?.consoleTurn]);
  if (!tools) return outside;
  const choose = (next: TerminalForm) => { setForm(next); onProps?.({ form: next }); };
  const toolbar = headerTarget ? (controls: import('react').ReactNode) => createPortal(controls, headerTarget, 'term-bar-' + (view.id ?? 'console')) : undefined;
  return <>
    {headerTarget && typed && createPortal(<div className="tool-forms" role="group" aria-label="Show">
      <button type="button" aria-pressed={form === 'terminal'} title="A shell in the project folder, which you and the Agent can both use" onClick={() => choose('terminal')}>Terminal</button>
      <button type="button" aria-pressed={form === 'commands'} title="The commands the Agent ran, by message, and single commands of your own" onClick={() => choose('commands')}>Commands</button>
    </div>, headerTarget, 'term-form-' + (view.id ?? 'console'))}
    {form === 'commands' && headerTarget && onNewTerminal && createPortal(<button type="button" className="terminal-new-btn" onClick={onNewTerminal} title="Open another terminal tab">+ New</button>, headerTarget, 'term-new-' + (view.id ?? 'console'))}
    {form === 'terminal'
      ? <Suspense fallback={<p className="loading-inline loading-state" role="status" data-rho-view-state="loading">Opening terminal…</p>}><TerminalPane client={client} projectId={snapshot.project.id} terminalId={typeof view.props.terminal === 'string' ? view.props.terminal : null} onTerminal={terminal => onProps?.({ terminal })} onCommands={() => choose('commands')}
          toolbar={toolbar} onNewTerminal={onNewTerminal}
          cursor={snapshot.cursor} who={principal => agentDisplayName(snapshot.agents?.find(a => a.principal === principal)?.label ?? 'An Agent')} /></Suspense>
      : <div className="tool-pane tool-console"><Suspense fallback={<p className="loading-inline loading-state" role="status" data-rho-view-state="loading">Opening console…</p>}><ConsolePage client={client} snapshot={snapshot} files={tools.files} focusTurn={tools.consoleTurn} onPath={tools.open} onConversation={tools.conversation} /></Suspense></div>}
  </>;
}

const day = (iso?: string) => {
  if (!iso) return '';
  const at = new Date(iso), now = new Date();
  if (Number.isNaN(at.getTime())) return '';
  return at.toDateString() === now.toDateString() ? at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    : at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
};
const manuscriptExtensions = /\.(?:docx?|md|markdown|tex|qmd|rmd|html?|pdf|odt|rtf|rst|org)$/i;
function ManuscriptPanel({ tools }: { tools: StudioTools }) {
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const selected = tools.manuscript.path;
  const choices = useMemo(() => {
    const rows = tools.files.files.filter(file => manuscriptExtensions.test(file.path));
    if (selected && !rows.some(file => file.path === selected)) rows.push({ path: selected, name: selected.split('/').at(-1) ?? selected, bytes: 0, modifiedAt: '', kind: 'file', hidden: false, category: null });
    return rows.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));
  }, [tools.files.files, selected]);
  const save = async (next: string | null) => {
    setSaving(true); setProblem('');
    try { await tools.setManuscript(next); }
    catch (error) { setProblem(error instanceof Error ? error.message : 'The final manuscript could not be updated.'); }
    finally { setSaving(false); }
  };
  const refresh = async () => {
    setProblem('');
    try { await tools.refreshManuscript(); }
    catch (error) { setProblem(error instanceof Error ? error.message : 'The final manuscript status could not be refreshed.'); }
  };
  const fileState = tools.manuscript.file.status;
  const stateLabel = fileState === 'available' ? 'Available on disk' : fileState === 'missing' ? 'Missing from disk' : fileState === 'unavailable' ? 'Unavailable' : 'Not selected';
  const bufferLabel = !tools.manuscript.file.documentId ? 'Shared draft not opened yet' : tools.manuscript.file.dirty ? 'Unsaved changes in shared draft' : 'No unsaved changes in shared draft';
  return <section className="manuscript-card" role="region" aria-label="Final manuscript">
    <div className="manuscript-card-head"><div><strong>Final manuscript</strong><small>Choose the project file that represents the current final draft.</small></div>
      <button type="button" className="icon-button" aria-label="Refresh manuscript status" title="Refresh manuscript status" onClick={() => void refresh()}><Icon name="refresh" size={15} /></button>
    </div>
    <label className="manuscript-picker"><span>Select final manuscript</span><select value={selected ?? ''} disabled={saving || (!choices.length && !selected)} onChange={event => void save(event.target.value || null)}>
      <option value="">Choose a project file…</option>
      {choices.map(file => <option key={file.path} value={file.path}>{file.path}</option>)}
    </select></label>
    {!tools.files.readAt && tools.files.reading && <p className="tool-note" role="status">Reading project files…</p>}
    {selected && <div className="manuscript-status">
      <div className="manuscript-status-labels"><span className={'manuscript-state state-' + fileState}>{stateLabel}</span><span>{bufferLabel}</span></div>
      <span className="manuscript-path" title={selected}>{selected}</span>
      {fileState === 'available' && <span className="manuscript-meta">{size(tools.manuscript.file.bytes)} · Modified {day(tools.manuscript.file.modifiedAt ?? undefined)}</span>}
      {tools.manuscript.file.documentId && <span className="manuscript-meta"><span>Shared draft</span> v{tools.manuscript.file.documentVersion ?? '—'} · revision {tools.manuscript.file.revision ?? '—'}</span>}
      <div className="manuscript-actions"><button type="button" disabled={fileState !== 'available'} onClick={() => tools.open(selected)}>Open in workspace</button><button type="button" disabled={saving} onClick={() => void save(null)}>Clear selection</button></div>
    </div>}
    {tools.manuscript.problem && <p className="tool-note" role="status">{tools.manuscript.problem}</p>}
    {!!problem && <p className="tool-note" role="alert">{problem}</p>}
    {saving && <p className="tool-note" role="status">Saving manuscript selection…</p>}
    {!selected && !choices.length && tools.files.readAt > 0 && <p className="tool-note">No manuscript files found in the project folders read so far.</p>}
  </section>;
}

const entryIcon = (entry: Pick<Entry, 'path' | 'kind'>): IconName => {
  if (entry.kind === 'folder') return 'folder';
  const kind = kindOf(entry.path);
  return kind === 'figures' ? 'image' : kind === 'code' ? 'code' : kind === 'notes' ? 'document' : kind ? 'table' : 'file';
};
type Listing = { entries: Entry[]; truncated: boolean; total: number } | { problem: string } | 'reading';

const shortGroupLabel: Record<SourceRow, string> = {
  data: 'Data', code: 'Code', results: 'Results', notes: 'Notes',
  workflows: 'Workflows', reports: 'Reports', references: 'References', environment: 'Env', manuscript: 'Manuscript',
};

function CopyPath({ path }: { path: string }) {
  const [result, setResult] = useState('');
  return <button className="file-copy" aria-label={'Copy path ' + path} title={result || 'Copy project path'}
    onClick={async () => {
      try { await navigator.clipboard.writeText(path); setResult('Path copied'); }
      catch { setResult('Could not copy the path'); }
    }} onBlur={() => setResult('')}>
    <Icon name={result === 'Path copied' ? 'check' : 'copy'} size={13} />
    <span className="visually-hidden" role="status">{result}</span>
  </button>;
}

// The project's folders as a file explorer with built-in auto-group filters (Data, Code, Results,
// Notes…), so browsing by folder or by type stays in one Files view instead of spawning separate tabs.
export function FilesView({ client, snapshot }: { client: BrowserClient; snapshot: WorkspaceSnapshot }) {
  const tools = useContext(StudioToolsContext);
  const projectId = snapshot.project.id;
  const [listings, setListings] = useState<Record<string, Listing>>({});
  const [unfolded, setUnfolded] = useState<string[]>([]);
  const [query, setQuery] = useState(''), [hidden, setHidden] = useState(false);
  const reads = useRef(0);
  const unfoldedRef = useRef<string[]>(unfolded);
  unfoldedRef.current = unfolded;
  const filter = tools?.filesFilter ?? 'all';
  async function read(path: string) {
    const mine = reads.current;
    setListings(now => now[path] && now[path] !== 'reading' ? now : { ...now, [path]: 'reading' });
    try {
      const result = await client.call('project.entries', { projectId, ...(path ? { path } : {}) });
      if (mine === reads.current) setListings(now => ({ ...now, [path]: { entries: result.entries as Entry[], truncated: !!result.truncated, total: Number((result as { total?: number }).total ?? result.entries.length) } }));
    } catch (error) { if (mine === reads.current) setListings(now => ({ ...now, [path]: { problem: error instanceof Error ? error.message : 'This folder could not be read.' } })); }
  }
  // Reset folder state when switching projects.
  useEffect(() => {
    reads.current++;
    setListings({});
    setUnfolded([]);
    unfoldedRef.current = [];
    void read('');
  }, [projectId]);
  // Refresh visible folders in place (stale-while-revalidate) when the background walk sees changes
  // or the person clicks Refresh, without flashing loaded rows back to "Reading…".
  const again = () => {
    reads.current++;
    void read('');
    for (const path of unfoldedRef.current) void read(path);
  };
  useEffect(() => {
    if (!tools?.files.readAt) return;
    again();
  }, [projectId, tools?.files.readAt]);
  function fold(path: string) {
    if (unfolded.includes(path)) { setUnfolded(unfolded.filter(p => p !== path && !p.startsWith(path + '/'))); return; }
    setUnfolded([...unfolded, path]);
    if (!listings[path]) void read(path);
  }
  const words = query.trim().toLocaleLowerCase();
  const found = useMemo(() => words ? (tools?.files.files ?? []).filter(f => f.path.toLocaleLowerCase().includes(words)).slice(0, filesLimits.matches) : [], [words, tools?.files.files]);
  const modified = useMemo(() => new Map((tools?.files.files ?? []).map(f => [f.path, f.modifiedAt] as const)), [tools?.files.files]);
  const filterChips = useMemo(() => {
    if (!tools?.sources) return [];
    return sourceRowOrder.map(kind => ({ kind, count: tools.sources![kind]?.length ?? 0 })).filter(item => item.kind === 'manuscript' || item.count > 0 || item.kind === filter);
  }, [tools?.sources, filter]);
  if (!tools) return outside;
  const rows = (path: string, depth: number, ancestors: ReadonlySet<string>): React.ReactNode[] => {
    const listing = listings[path];
    if (!listing || listing === 'reading') return [<li key=":reading" className="files-note" style={{ paddingLeft: 12 + depth * 16 }} role="status">Reading…</li>];
    if ('problem' in listing) return [<li key=":problem" className="files-note" style={{ paddingLeft: 12 + depth * 16 }} role="alert">{listing.problem} <button className="text-button" onClick={() => void read(path)}>Try again</button></li>];
    const seen = new Set<string>();
    const shown = listing.entries
      .filter(e => (hidden || !e.hidden) && !seen.has(e.path) && (seen.add(e.path), true))
      .sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || a.name.localeCompare(b.name, undefined, { numeric: true }));
    const out: React.ReactNode[] = [];
    for (const entry of shown) {
      const open = entry.kind === 'folder' && unfolded.includes(entry.path) && !ancestors.has(entry.path);
      out.push(<li key={entry.path}>
        <button className={'files-row' + (entry.hidden ? ' hidden-entry' : '')} style={{ paddingLeft: 8 + depth * 16 }} aria-expanded={entry.kind === 'folder' ? open : undefined} title={entry.path}
          onClick={() => entry.kind === 'folder' ? fold(entry.path) : tools.open(entry.path)}>
          <span className={'files-twisty' + (open ? ' open' : '')} aria-hidden="true">{entry.kind === 'folder' && <Icon name="chevron" size={11} stroke={2} />}</span>
          <Icon name={entryIcon(entry)} size={15} stroke={1.7} />
          <span className="files-name">{entry.name}</span>
          <span className="files-size">{entry.kind === 'file' ? size(entry.bytes) : ''}</span>
          <span className="files-when">{day(entry.modifiedAt)}</span>
        </button>
        {entry.kind === 'file' && <CopyPath path={entry.path} />}
        {open && <ul role="group">{rows(entry.path, depth + 1, new Set([...ancestors, entry.path]))}</ul>}
      </li>);
    }
    if (!shown.length) out.push(<li key=":empty" className="files-note" style={{ paddingLeft: 12 + depth * 16 }}>{listing.entries.length ? 'Only hidden files' : 'Empty'}</li>);
    if (listing.truncated) out.push(<li key=":more" className="files-note" style={{ paddingLeft: 12 + depth * 16 }}>Showing {listing.entries.length} of {listing.total} entries.</li>);
    return out;
  };
  const filteredBody = (() => {
    if (filter === 'all') return null;
    const items = tools.sources?.[filter] ?? null;
    const shown = (items ?? []).filter(item => !words || item.path.toLocaleLowerCase().includes(words));
    const made = filter === 'results' || filter === 'reports';
    const ordered = made ? [...shown].sort((a, b) => (modified.get(b.path) ?? '').localeCompare(modified.get(a.path) ?? '')) : shown;
    const groups = new Map<string, SourceItem[]>();
    for (const item of ordered) { const key = made ? '' : item.folder; groups.set(key, [...(groups.get(key) ?? []), item]); }
    if (!items) return <p className="tool-note" role="status">Reading the project folders…</p>;
    if (!items.length) return <p className="tool-note">{filter === 'manuscript' ? 'Choose a final manuscript above to keep it easy to find.' : tools.files.truncated ? 'None in the folders read.' : `No ${sourceLabels[filter].toLowerCase()} in this project yet.`}</p>;
    if (!shown.length) return <p className="tool-note">Nothing in {sourceLabels[filter]} matches “{query.trim()}”. <button className="text-button" onClick={() => setQuery('')}>Clear</button></p>;
    return <div className="files-list kind-list">{[...groups].map(([folder, list]) => <section key={folder} aria-label={folder || sourceLabels[filter]}>
      {folder && <h3 className="kind-folder"><Icon name="folder" size={13} stroke={1.7} />{folder}</h3>}
      <ul>{list.map(item => <li key={item.key}><button className="files-row" style={{ paddingLeft: folder ? 20 : 8 }} title={item.path} onClick={() => tools.open(item.resource ?? item.path)}>
        <Icon name={fileIcon(item)} size={15} stroke={1.7} />
        <span className="files-name">{item.name}{made && <small>{item.folder}</small>}</span>
        <span className="files-size">{item.resource ? 'Result' : item.bytes !== null ? size(item.bytes) : ''}</span>
        <span className="files-when">{day(modified.get(item.path))}</span>
      </button><CopyPath path={item.path} /></li>)}</ul>
    </section>)}</div>;
  })();
  return <div className="tool-pane tool-files">
    <div className="tool-bar">
      <label className="tool-search"><Icon name="search" size={14} /><input type="search" aria-label={filter === 'all' ? 'Find a file by name' : 'Filter ' + sourceLabels[filter].toLowerCase()} placeholder={filter === 'all' ? 'Find a file' : 'Filter'} value={query} spellCheck={false} onChange={event => setQuery(event.target.value)} /></label>
      {filterChips.length > 0 && <label className="files-type-select">
        <select aria-label="Filter files by type" value={filter} onChange={event => tools.setFilesFilter(filterChips.find(chip => chip.kind === event.target.value)?.kind ?? 'all')}>
          <option value="all">All files</option>
          {filterChips.map(({ kind, count }) => <option key={kind} value={kind}>{shortGroupLabel[kind]} ({count})</option>)}
        </select>
      </label>}
      {filter === 'all' && <button className={'icon-button' + (hidden ? ' on' : '')} aria-pressed={hidden} aria-label="Show hidden files" title={hidden ? 'Hide hidden files' : 'Show hidden files'} onClick={() => setHidden(!hidden)}><Icon name="eye" size={15} /></button>}
      <button className="icon-button" aria-label="Read the folders again" title="Read the folders again" onClick={() => { again(); tools.files.refresh(); }}><Icon name="refresh" size={15} /></button>
    </div>
    {filterChips.length > 0 && <div className="files-filters" role="group" aria-label="Filter files by type">
      <button type="button" className={'files-filter' + (filter === 'all' ? ' on' : '')} aria-pressed={filter === 'all'} onClick={() => tools.setFilesFilter('all')}>All</button>
      {filterChips.map(chip => <button key={chip.kind} type="button" className={'files-filter' + (filter === chip.kind ? ' on' : '')} aria-pressed={filter === chip.kind} title={sourceLabels[chip.kind]} onClick={() => tools.setFilesFilter(chip.kind)}>
        <span>{shortGroupLabel[chip.kind]}</span><small>{chip.count}</small>
      </button>)}
    </div>}
    {filter === 'manuscript' && <ManuscriptPanel tools={tools} />}
    {filter !== 'all' ? filteredBody : words ? <ul className="files-list" aria-label="Files found">
      {found.map(file => <li key={file.path}><button className="files-row" style={{ paddingLeft: 8 }} title={file.path} onClick={() => tools.open(file.path)}>
        <span className="files-twisty" aria-hidden="true" /><Icon name={entryIcon(file)} size={15} stroke={1.7} />
        <span className="files-name">{file.name}<small>{folderName(file.path, snapshot.project)}</small></span><span className="files-size">{size(file.bytes)}</span><span className="files-when">{day(file.modifiedAt)}</span>
      </button><CopyPath path={file.path} /></li>)}
      {!found.length && <li className="files-note">{tools.files.reading && !tools.files.readAt ? 'Reading the project folders…' : 'No file name has “' + query.trim() + '”.'}</li>}
      {found.length === filesLimits.matches && <li className="files-note">The first {filesLimits.matches} are shown.</li>}
      {tools.files.truncated && <li className="files-note">Deeper folders were not read; open them below to look inside.</li>}
    </ul> : <ul className="files-list" aria-label="Project files">{rows('', 0, new Set(['']))}</ul>}
  </div>;
}
// A search shows this many matching files.
export const filesLimits = { matches: 200 };

// One kind of the project's files as a list: by folder, with what each one is and when it last
// changed, newest first where the kind is what the work made. A file opens beside this list.
export function KindView({ kind, snapshot }: { kind: SourceRow; snapshot: WorkspaceSnapshot }) {
  const tools = useContext(StudioToolsContext);
  const [query, setQuery] = useState('');
  const items = tools?.sources?.[kind] ?? null;
  const modified = useMemo(() => new Map((tools?.files.files ?? []).map(f => [f.path, f.modifiedAt] as const)), [tools?.files.files]);
  if (!tools) return outside;
  const words = query.trim().toLocaleLowerCase();
  const shown = (items ?? []).filter(item => !words || item.path.toLocaleLowerCase().includes(words));
  // What the work made reads newest first; what it started from reads by folder.
  const made = kind === 'results' || kind === 'reports';
  const ordered = made ? [...shown].sort((a, b) => (modified.get(b.path) ?? '').localeCompare(modified.get(a.path) ?? '')) : shown;
  const groups = new Map<string, SourceItem[]>();
  for (const item of ordered) { const key = made ? '' : item.folder; groups.set(key, [...(groups.get(key) ?? []), item]); }
  return <div className="tool-pane tool-kind">
    {kind === 'manuscript' && <ManuscriptPanel tools={tools} />}
    <div className="tool-bar">
      <label className="tool-search"><Icon name="search" size={14} /><input type="search" aria-label={'Filter ' + sourceLabels[kind].toLowerCase()} placeholder={'Filter ' + sourceLabels[kind].toLowerCase()} value={query} spellCheck={false} onChange={event => setQuery(event.target.value)} /></label>
      <span className="tool-count" title={tools.files.truncated ? 'Deeper folders were not read' : undefined}>{items ? items.length + (tools.files.truncated ? '+' : '') : ''}</span>
      <button className="icon-button" aria-label="Read the folders again" title="Read the folders again" disabled={tools.files.reading} onClick={tools.files.refresh}><Icon name="refresh" size={15} /></button>
    </div>
    {!items ? <p className="tool-note" role="status">Reading the project folders…</p>
      : !items.length ? <p className="tool-note">{kind === 'manuscript' ? 'Choose a final manuscript above to keep it easy to find.' : tools.files.truncated ? 'None in the folders read.' : 'None in this project yet.'}</p>
      : !shown.length ? <p className="tool-note">Nothing here has “{query.trim()}”. <button className="text-button" onClick={() => setQuery('')}>Clear</button></p>
      : <div className="files-list kind-list">{[...groups].map(([folder, list]) => <section key={folder} aria-label={folder || sourceLabels[kind]}>
        {folder && <h3 className="kind-folder"><Icon name="folder" size={13} stroke={1.7} />{folder}</h3>}
        <ul>{list.map(item => <li key={item.key}><button className="files-row" style={{ paddingLeft: folder ? 20 : 8 }} title={item.path} onClick={() => tools.open(item.resource ?? item.path)}>
          <Icon name={fileIcon(item)} size={15} stroke={1.7} />
          <span className="files-name">{item.name}{made && <small>{item.folder}</small>}</span>
          <span className="files-size">{item.resource ? 'Result' : item.bytes !== null ? size(item.bytes) : ''}</span>
          <span className="files-when">{day(modified.get(item.path))}</span>
        </button></li>)}</ul>
      </section>)}</div>}
  </div>;
}
