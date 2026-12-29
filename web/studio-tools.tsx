import { uiLocale, uiText } from './i18n/messages.js';
import { refreshKey } from '../src/observation.js';
import { lazy, Suspense, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { Icon, type IconName } from './icons.js';
import { fileIcon, size, sourceLabels, type Entry } from './project.js';
import { agentDisplayName } from './brand-marks.js';
import { folderName, kindOf, sourceRowOrder, tablePath, type SourceItem, type SourceRow } from './sources.js';
import { parseTerminalTarget, StudioToolsContext, type StudioTools, type TerminalTarget } from './studio-tools-context.js';
import { readPreview } from './previews.js';
import { AnchoredPopover } from './ui/popover.js';
import './studio-tools.css';

export { StudioToolsContext, type StudioTools } from './studio-tools-context.js';

const ServerFiles = lazy(() => import('@rho-workspace/plugin-kernel/ui').then(m => ({ default: m.ServerFiles })));
const ConsolePage = lazy(() => import('./console.js').then(m => ({ default: m.ConsolePage })));
const TerminalPane = lazy(() => import('./terminal.js').then(m => ({ default: m.TerminalPane })));
const outside = () => <p className="tool-note">{uiText("This view shows in a Studio workspace.")}</p>;

type SavedServersResponse = {
  tool: { program: string; version?: string; ok: boolean; problem: string | null };
  servers: Array<{ server: string; system: string | null; tags: string[]; skills: Array<{ name: string }> }>;
};

function TerminalNewButton({
  client,
  snapshot,
  tools,
  onSelect,
}: {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  tools: StudioTools;
  onSelect: (target?: TerminalTarget) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [servers, setServers] = useState<SavedServersResponse | null>(null);
  const [loadingServers, setLoadingServers] = useState(false);
  const loadedForProject = useRef<string | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const projectId = snapshot.project.id;
  const canReadServers = tools.remote.localBrowser
    && snapshot.catalog.operations.some(o => o.method === 'kernel.servers' && o.authorized && o.state === 'available');

  useEffect(() => {
    setServers(null);
    loadedForProject.current = null;
    setQuery('');
  }, [projectId]);

  const fetchServers = () => {
    if (!canReadServers) return;
    setLoadingServers(true);
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(5000)
      : undefined;
    void client.call('kernel.servers', { projectId }, signal)
      .then(res => {
        setServers(res as unknown as SavedServersResponse);
        loadedForProject.current = projectId;
      }, () => {
        setServers({ tool: { program: 'hoploom', ok: false, problem: null }, servers: [] });
        loadedForProject.current = projectId;
      })
      .finally(() => setLoadingServers(false));
  };

  useEffect(() => {
    if (!open || !canReadServers || loadedForProject.current === projectId || loadingServers) return;
    fetchServers();
  }, [open, canReadServers, projectId]);

  const places = tools.remote.places;
  const legacyCli = /(?:^|[\\/])serverctl(?:\.exe)?$/i.test(servers?.tool.program ?? '');
  const savedHosts = useMemo(() => {
    if (!servers?.tool.ok) return [];
    const registered = new Set(places.filter(p => p.via !== 'ssh').map(p => p.destination.toLowerCase()));
    return servers.servers.filter(s => !registered.has(s.server.toLowerCase()));
  }, [servers, places]);
  const needle = query.trim().toLocaleLowerCase();
  const filteredPlaces = needle
    ? places.filter(p => [p.label, p.destination, p.folder].join(' ').toLocaleLowerCase().includes(needle))
    : places;
  const filteredHosts = needle
    ? savedHosts.filter(h => [h.server, h.system ?? '', ...h.tags].join(' ').toLocaleLowerCase().includes(needle))
    : savedHosts;
  const showSearch = places.length + savedHosts.length > 5;

  const choose = (target: TerminalTarget) => {
    setOpen(false);
    setQuery('');
    onSelect(target);
  };

  return <>
    <button
      ref={btnRef}
      type="button"
      className={'terminal-new-btn' + (open ? ' open' : '')}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-label={uiText("New terminal")}
      title={uiText("Open a local or remote terminal tab")}
      onClick={() => setOpen(v => !v)}
    >
      <Icon name="plus" size={13} stroke={2} />
      <span>{uiText("New")}</span>
      <span className="terminal-new-caret" aria-hidden="true"><Icon name="chevron" size={11} stroke={2} /></span>
    </button>
    <AnchoredPopover
      open={open}
      anchor={btnRef.current}
      placement="bottom-end"
      role="menu"
      label={uiText("New terminal")}
      className="terminal-new-menu"
      autoFocusFirst={!showSearch}
      onClose={refocus => {
        setOpen(false);
        if (refocus) btnRef.current?.focus({ preventScroll: true });
      }}
    >
      <div className="terminal-menu-section">
        <button type="button" role="menuitem" className="terminal-menu-item" onClick={() => choose({ kind: 'local' })}>
          <span className="terminal-menu-dot online" aria-hidden="true" />
          <Icon name="monitor" size={14} stroke={1.8} />
          <span className="terminal-menu-copy">
            <strong>{uiText("This machine")}</strong>
            <small>{uiText("Local shell")}</small>
          </span>
        </button>
      </div>

      {showSearch && (
        <div className="terminal-menu-search">
          <Icon name="search" size={13} />
          <input
            type="search"
            autoFocus
            value={query}
            placeholder={uiText("Filter hosts…")}
            aria-label={uiText("Filter hosts…")}
            spellCheck={false}
            onChange={e => setQuery(e.target.value)}
          />
        </div>
      )}

      {places.length > 0 && (
        <div className="terminal-menu-section">
          <div className="terminal-menu-head">
            <span>{uiText("Project servers")}</span>
          </div>
          {filteredPlaces.map(place => {
            const online = Boolean(place.check?.ok || place.lastHeartbeatAt);
            const offline = Boolean(place.check && !place.check.ok);
            return (
              <button
                key={place.placeId}
                type="button"
                role="menuitem"
                className="terminal-menu-item"
                onClick={() => choose({ kind: 'place', placeId: place.placeId, label: place.label, host: place.destination, via: place.via, folder: place.folder })}
              >
                <span className={'terminal-menu-dot ' + (offline ? 'offline' : online ? 'online' : 'idle')} aria-hidden="true" />
                <Icon name="server" size={14} stroke={1.8} />
                <span className="terminal-menu-copy">
                  <span className="terminal-menu-line">
                    <strong>{place.label}</strong>
                    <span className="terminal-menu-badge">{place.via === 'ssh' ? 'SSH' : place.via === 'serverctl' ? 'serverctl' : 'Hoploom'}</span>
                  </span>
                  <small>{place.destination}{place.folder ? ` · ${place.folder}` : ''}</small>
                </span>
              </button>
            );
          })}
        </div>
      )}

      {canReadServers && (loadingServers || savedHosts.length > 0) && (
        <div className="terminal-menu-section">
          <div className="terminal-menu-head">
            <span>{legacyCli ? 'serverctl' : uiText("Hoploom hosts")}</span>
            <button
              type="button"
              className="terminal-menu-refresh"
              aria-label={uiText("Refresh saved hosts")}
              title={uiText("Refresh saved hosts")}
              disabled={loadingServers}
              onClick={e => { e.stopPropagation(); fetchServers(); }}
            >
              <Icon name="refresh" size={11} stroke={1.9} />
            </button>
          </div>
          {loadingServers && !savedHosts.length ? (
            <p className="terminal-menu-note">{uiText("Reading hosts…")}</p>
          ) : (
            <div className="terminal-menu-scroll">
              {filteredHosts.map(host => (
                <button
                  key={host.server}
                  type="button"
                  role="menuitem"
                  className="terminal-menu-item"
                  onClick={() => choose({ kind: 'host', host: host.server, label: host.server, via: legacyCli ? 'serverctl' : 'hoploom' })}
                >
                  <span className="terminal-menu-dot idle" aria-hidden="true" />
                  <Icon name="server" size={14} stroke={1.8} />
                  <span className="terminal-menu-copy">
                    <span className="terminal-menu-line">
                      <strong>{host.server}</strong>
                      <span className="terminal-menu-badge">{legacyCli ? 'serverctl' : 'Hoploom'}</span>
                    </span>
                    <small>{[host.system, ...host.tags].filter(Boolean).join(' · ') || uiText("Saved host")}</small>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {needle && !filteredPlaces.length && !filteredHosts.length && (
        <p className="terminal-menu-note">{uiText("No matching hosts.")}</p>
      )}
      {!places.length && !savedHosts.length && !loadingServers && (
        <p className="terminal-menu-note">{uiText("Add a server to open remote terminals.")}</p>
      )}

      {tools.manageServers && (
        <div className="terminal-menu-foot-wrap">
          <button
            type="button"
            role="menuitem"
            className="terminal-menu-foot"
            onClick={() => { setOpen(false); tools.manageServers!(); }}
          >
            <Icon name="server" size={13} stroke={1.8} />
            <span>{uiText("Manage servers…")}</span>
          </button>
        </div>
      )}
    </AnchoredPopover>
  </>;
}

// The Terminal view has two forms. Terminal is a shell in the project folder or on a remote host,
// which the person and the Agent can both use.
// Commands is the record: the Agent's commands by message, the person's single commands between
// them, and a line to run one. The view keeps its form and its terminal with the page.
export type TerminalForm = 'terminal' | 'commands';
export function ConsoleView({ client, snapshot, view, headerTarget, onProps, onNewTerminal }: {
  client: BrowserClient; snapshot: WorkspaceSnapshot; view: { id?: string; props: Record<string, unknown> };
  headerTarget?: HTMLElement | null; onProps?: (props: Record<string, unknown>) => void; onNewTerminal?: (target?: TerminalTarget) => void;
}) {
  const tools = useContext(StudioToolsContext);
  // The person at this machine draws a terminal; another tab reads the commands.
  const typed = snapshot.catalog.operations.some(o => o.method === 'console.terminal.open' && o.authorized && o.state === 'available');
  const saved: TerminalForm = view.props.form === 'commands' || !typed ? 'commands' : 'terminal';
  const [form, setForm] = useState<TerminalForm>(saved);
  useEffect(() => setForm(saved), [saved]);
  // A message's commands, asked for from the board, show in the record.
  useEffect(() => { if (tools?.consoleTurn) setForm('commands'); }, [tools?.consoleTurn]);
  if (!tools) return outside();
  const target = parseTerminalTarget(view.props.target);
  const choose = (next: TerminalForm) => { setForm(next); onProps?.({ form: next }); };
  const toolbar = headerTarget ? (controls: import('react').ReactNode) => createPortal(controls, headerTarget, 'term-bar-' + (view.id ?? 'console')) : undefined;
  return <>
    {headerTarget && typed && createPortal(<div className="tool-forms" role="group" aria-label={uiText("Show")}>
      <button type="button" aria-pressed={form === 'terminal'} title={uiText("A shell in the project folder, which you and the Agent can both use")} onClick={() => choose('terminal')}>{uiText("Terminal")}</button>
      <button type="button" aria-pressed={form === 'commands'} title={uiText("The commands the Agent ran, by message, and single commands of your own")} onClick={() => choose('commands')}>{uiText("Commands")}</button>
    </div>, headerTarget, 'term-form-' + (view.id ?? 'console'))}
    {headerTarget && onNewTerminal && createPortal(<TerminalNewButton client={client} snapshot={snapshot} tools={tools} onSelect={onNewTerminal} />, headerTarget, 'term-new-' + (view.id ?? 'console'))}
    {form === 'terminal'
      ? <Suspense fallback={<p className="loading-inline loading-state" role="status" data-rho-view-state="loading">{uiText("Opening terminal…")}</p>}><TerminalPane client={client} projectId={snapshot.project.id} terminalId={typeof view.props.terminal === 'string' ? view.props.terminal : null} target={target} onTarget={next => onProps?.({ target: next, ...(next.kind === 'local' ? { title: 'Terminal' } : {}) })} onTerminal={terminal => onProps?.({ terminal })} onCommands={() => choose('commands')}
          toolbar={toolbar}
          cursor={refreshKey(snapshot, 'console.changed')} who={principal => agentDisplayName(snapshot.agents?.find(a => a.principal === principal)?.label ?? uiText("An Agent"))} /></Suspense>
      : <div className="tool-pane tool-console"><Suspense fallback={<p className="loading-inline loading-state" role="status" data-rho-view-state="loading">{uiText("Opening console…")}</p>}><ConsolePage client={client} snapshot={snapshot} files={tools.files} focusTurn={tools.consoleTurn} onPath={tools.open} onConversation={tools.conversation} /></Suspense></div>}
  </>;
}

const day = (iso?: string) => {
  if (!iso) return '';
  const at = new Date(iso), now = new Date();
  if (Number.isNaN(at.getTime())) return '';
  return at.toDateString() === now.toDateString() ? at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    : at.toLocaleDateString(uiLocale(), { month: 'short', day: 'numeric', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
};
const entryIcon = (entry: Pick<Entry, 'path' | 'kind'>): IconName => {
  if (entry.kind === 'folder') return 'folder';
  if (/\.(csv|tsv|xlsx?|parquet)$/i.test(entry.path)) return 'table';
  if (/\.(rds|rda|rdata|nwk|newick|tre|tree|nex|nexus|pdf|zip|gz|tar)$/i.test(entry.path)) return 'file';
  const kind = kindOf(entry.path);
  return kind === 'figures' ? 'image' : kind === 'code' ? 'code' : kind === 'notes' ? 'document' : 'file';
};
type Listing = { entries: Entry[]; truncated: boolean; total: number } | { problem: string } | 'reading';

function FileName({ name }: { name: string }) {
  const dot = name.lastIndexOf('.');
  const hasExt = dot > 0 && dot < name.length - 1 && name.length - dot <= 8;
  const stem = hasExt ? name.slice(0, dot) : name;
  const ext = hasExt ? name.slice(dot) : '';
  // Apple Finder-style middle truncation for long scientific filenames (e.g. cohort/SRR IDs)
  // keeps both the leading stage/prefix and trailing unique sample suffix visible in narrow panes.
  if (stem.length > 20) {
    const tailLen = Math.min(8, Math.floor(stem.length / 3));
    return (
      <span className="files-name">
        <span className="files-stem">{stem.slice(0, stem.length - tailLen)}</span>
        <span className="files-tail">{stem.slice(stem.length - tailLen)}</span>
        {ext && <span className="files-ext">{ext}</span>}
      </span>
    );
  }
  if (!hasExt) return <span className="files-name">{name}</span>;
  return <span className="files-name"><span className="files-stem">{stem}</span><span className="files-ext">{ext}</span></span>;
}

const shortGroupLabel: Record<SourceRow, string> = {
  get data() { return uiText("Data"); }, get code() { return uiText("Code"); }, get results() { return uiText("Results"); }, get notes() { return uiText("Notes"); },
  get workflows() { return uiText("Workflows"); }, get reports() { return uiText("Reports"); }, get references() { return uiText("References"); }, get environment() { return uiText("Env"); },
};

function OpenText({ path, resource }: { path: string; resource?: { id: string; version: string } }) {
  const tools = useContext(StudioToolsContext);
  if (!tools || !tablePath(path)) return null;
  return <button type="button" className="file-text" aria-label={(uiText("Open") + " ") + path + (" " + uiText("as text"))}
    title={uiText("Read as text")} onClick={() => tools.openText({ path, resource: resource && { id: resource.id, version: resource.version } })}>{uiText("Text")}</button>;
}

function CopyPath({ path, remote = false }: { path: string; remote?: boolean }) {
  const [result, setResult] = useState<'' | 'Path copied' | 'Could not copy the path'>('');
  return <button className="file-copy" aria-label={(uiText("Copy path") + " ") + path} title={result ? uiText(result) : (remote ? uiText("Copy server path") : uiText("Copy project path"))}
    onClick={async () => {
      try { await navigator.clipboard.writeText(path); setResult('Path copied'); }
      catch { setResult('Could not copy the path'); }
    }} onBlur={() => setResult('')}>
    <Icon name={result === 'Path copied' ? 'check' : 'copy'} size={13} />
    <span className="visually-hidden" role="status">{result && uiText(result)}</span>
  </button>;
}

function ThumbImage({ client, snapshot, item }: { client: BrowserClient; snapshot: WorkspaceSnapshot; item: SourceItem }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let live = true;
    void readPreview(client, snapshot, { path: item.path, resource: item.resource, bytes: item.bytes ?? undefined })
      .then(res => { if (live && res.kind === 'image') setUrl(res.url); });
    return () => { live = false; };
  }, [client, snapshot.project.id, item.path, item.resource?.version]);
  return url ? <img src={url} alt="" loading="lazy" /> : <Icon name="image" size={18} />;
}

function ExecutionLocation({ remote, client, projectId, placeId }: {
  remote: StudioTools['remote']; client: BrowserClient; projectId: string; placeId: string;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const name = (id: string) => id === 'local' ? uiText("This machine") : remote.places.find(p => p.placeId === id)?.label ?? id;
  const { r, python } = remote.use;
  async function select() {
    setBusy(true); setProblem('');
    try {
      await client.call('kernel.place.set', { projectId, use: { r: placeId, python: placeId } });
      remote.refresh();
    } catch (e) { setProblem(e instanceof Error ? e.message : uiText("Could not change the session location.")); }
    finally { setBusy(false); }
  }
  return <div className="files-execution">
    <span role="status">{r === python ? uiText("New R and Python sessions · {0}", name(r))
      : uiText("New sessions · R on {0}, Python on {1}", name(r), name(python))}</span>
    {remote.localBrowser && remote.canManage && (r !== placeId || python !== placeId) &&
      <button className="text-button" disabled={busy} onClick={() => void select()}>{uiText("Use {0} for both", name(placeId))}</button>}
    <small>{uiText("Running sessions stay where they are.")}</small>
    {problem && <span role="alert">{problem}</span>}
  </div>;
}

// The project's folders as a file explorer with built-in auto-group filters (Data, Code, Results,
// Notes…), so browsing by folder or by type stays in one Files view instead of spawning separate tabs.
export function FilesView({ client, snapshot }: { client: BrowserClient; snapshot: WorkspaceSnapshot }) {
  const tools = useContext(StudioToolsContext);
  const projectId = snapshot.project.id;
  if (!tools) return outside();
  const { remote } = tools;
  const target = remote.target;
  const place = remote.places.find(p => p.placeId === target?.placeId);
  const connection = remote.connection;
  const kept = !!place && connection?.placeId === place.placeId;
  const local = !target;
  return <div className="tool-pane tool-files">
    {(remote.places.length > 0 || target || remote.problem) && <div className="files-location">
      <Icon name={local ? 'folder' : 'server'} size={15} />
      <select aria-label={uiText("File location")} value={target?.placeId ?? ''} title={place?.folder ?? snapshot.project.root}
        onChange={e => remote.select(e.target.value)}>
        <option value="">{uiText("Project files")}</option>
        {target && !place && <option value={target.placeId} disabled>{target.placeId}</option>}
        {remote.places.map(p => <option key={p.placeId} value={p.placeId}>{p.label} · {p.folder}</option>)}
      </select>
      {tools.manageServers && <button className="text-button" title={uiText("Manage servers")} onClick={tools.manageServers}>{uiText("Servers")}</button>}
    </div>}
    {remote.places.length > 0 && (local || place) && <ExecutionLocation key={projectId + ':' + (place?.placeId ?? 'local')}
      remote={remote} client={client} projectId={projectId} placeId={place?.placeId ?? 'local'} />}
    {place && place.via !== 'ssh' && connection && <>
      <div className="files-connection">
        <label title={uiText("Connect through Hoploom when this project opens. Keeps one server ready for file browsing.")}>
          <input type="checkbox" checked={kept} onChange={e => connection.choose(e.target.checked ? place : undefined)} />
          {uiText("Keep connected")}
        </label>
        {kept && <span role="status" data-ready={connection.status === 'Ready'}>{uiText(connection.status)}</span>}
      </div>
      {kept && connection.problem && <p className="files-note" role="alert">{connection.problem} <button className="text-button" onClick={connection.retry}>{uiText("Reconnect")}</button></p>}
    </>}
    {remote.problem && <p className="files-note" role="alert">{remote.problem} <button className="text-button" onClick={remote.refresh}>{uiText("Try again")}</button></p>}
    {!local && !place && !remote.problem && <p className="files-note" role="status">{uiText("This server folder is unavailable.")} <button className="text-button" onClick={remote.refresh}>{uiText("Refresh")}</button></p>}
    {target && place && <Suspense fallback={<p className="files-note">{uiText("Opening server files…")}</p>}>
      <ServerFiles client={client} projectId={projectId} place={place} start={target.folder} focus={target.focus}
        copies={remote.copies} onFolder={remote.folder} canCopy={remote.canCopy} activePath={tools.activePath}
        documents={snapshot.documents} dirty={new Set(snapshot.documents.filter(d => d.dirty).map(d => d.path))}
        onOpen={tools.openServerFile && (path => tools.openServerFile!({ path, server: {
          placeId: place.placeId, destination: place.destination, via: place.via, folder: place.folder,
        } }))}
        pathAction={path => <CopyPath path={path} remote />}
        onCopied={() => { remote.refresh(); tools.files.refresh(); }} onPath={tools.open} />
    </Suspense>}
    <div className="files-local" hidden={!local}><ProjectFilesView client={client} snapshot={snapshot} /></div>
  </div>;
}

function ProjectFilesView({ client, snapshot }: { client: BrowserClient; snapshot: WorkspaceSnapshot }) {
  const tools = useContext(StudioToolsContext);
  const projectId = snapshot.project.id;
  const [listings, setListings] = useState<Record<string, Listing>>({});
  const [unfolded, setUnfolded] = useState<string[]>([]);
  const [query, setQuery] = useState(''), [hidden, setHidden] = useState(false);
  const [thumbGrid, setThumbGrid] = useState(false);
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
    } catch (error) { if (mine === reads.current) setListings(now => ({ ...now, [path]: { problem: error instanceof Error ? error.message : uiText("Rho couldn't read this folder.") } })); }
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
    return sourceRowOrder.map(kind => ({ kind, count: tools.sources![kind]?.length ?? 0 })).filter(item => item.count > 0 || item.kind === filter);
  }, [tools?.sources, filter]);
  if (!tools) return outside();
  const origins = new Map(tools.remote.copies.map(c => [c.to, c]));
  const rows = (path: string, depth: number, ancestors: ReadonlySet<string>): React.ReactNode[] => {
    const listing = listings[path];
    if (!listing || listing === 'reading') return [<li key=":reading" className="files-note" style={{ paddingLeft: 12 + depth * 16 }} role="status">{uiText("Reading…")}</li>];
    if ('problem' in listing) return [<li key=":problem" className="files-note" style={{ paddingLeft: 12 + depth * 16 }} role="alert">{listing.problem} <button className="text-button" onClick={() => void read(path)}>{uiText("Try again")}</button></li>];
    const seen = new Set<string>();
    const shown = listing.entries
      .filter(e => (hidden || !e.hidden) && !seen.has(e.path) && (seen.add(e.path), true))
      .sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || a.name.localeCompare(b.name, undefined, { numeric: true }));
    const out: React.ReactNode[] = [];
    for (const entry of shown) {
      const open = entry.kind === 'folder' && unfolded.includes(entry.path) && !ancestors.has(entry.path);
      const origin = origins.get(entry.path);
      const isActive = entry.kind === 'file' && tools.activePath === entry.path;
      out.push(<li key={entry.path}>
        <button className={'files-row' + (entry.hidden ? ' hidden-entry' : '') + (isActive ? ' active' : '')} style={{ paddingLeft: 8 + depth * 16 }} aria-expanded={entry.kind === 'folder' ? open : undefined} aria-current={isActive ? 'true' : undefined} title={entry.path}
          onClick={() => entry.kind === 'folder' ? fold(entry.path) : tools.open(entry.path)}>
          <span className={'files-twisty' + (open ? ' open' : '')} aria-hidden="true">{entry.kind === 'folder' && <Icon name="chevron" size={11} stroke={2} />}</span>
          <Icon name={entryIcon(entry)} size={15} stroke={1.7} />
          <FileName name={entry.name} />
          <span className="files-size">{entry.kind === 'file' ? size(entry.bytes) : ''}</span>
          <span className="files-when">{day(entry.modifiedAt)}</span>
        </button>
        {entry.kind === 'file' && <><OpenText path={entry.path} /><CopyPath path={entry.path} /></>}
        {origin && <button className="file-origin" title={(uiText("Show original ·") + " ") + origin.path}
          aria-label={(uiText("Show original of") + " ") + entry.name + (" " + uiText("on server"))} onClick={() => tools.remote.select(origin.placeId, origin.path)}><Icon name="server" size={13} /></button>}
        {open && <ul role="group">{rows(entry.path, depth + 1, new Set([...ancestors, entry.path]))}</ul>}
      </li>);
    }
    if (!shown.length) out.push(<li key=":empty" className="files-note" style={{ paddingLeft: 12 + depth * 16 }}>{listing.entries.length ? uiText("Only hidden files") : uiText("Empty")}</li>);
    if (listing.truncated) out.push(<li key=":more" className="files-note" style={{ paddingLeft: 12 + depth * 16 }}>{uiText("Showing")} {listing.entries.length} {uiText("of")} {listing.total} {uiText("entries.")}</li>);
    return out;
  };
  const resultsHaveImages = filter === 'results' && (tools.sources?.results ?? []).some(item => /\.(png|jpe?g|svg)$/i.test(item.path));
  const filteredBody = (() => {
    if (filter === 'all') return null;
    const items = tools.sources?.[filter] ?? null;
    const shown = (items ?? []).filter(item => !words || item.path.toLocaleLowerCase().includes(words));
    const made = filter === 'results' || filter === 'reports';
    const ordered = made
      ? [...shown].sort((a, b) => (modified.get(b.path) ?? '').localeCompare(modified.get(a.path) ?? '') || a.name.localeCompare(b.name, undefined, { numeric: true }))
      : [...shown].sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name, undefined, { numeric: true }));
    const groups = new Map<string, SourceItem[]>();
    for (const item of ordered) { const key = made ? '' : item.folder; groups.set(key, [...(groups.get(key) ?? []), item]); }
    if (!items) return <p className="tool-note" role="status">{uiText("Reading the project folders…")}</p>;
    if (!items.length) return <p className="tool-note">{tools.files.truncated ? uiText("None in the folders read.") : uiText("No {0} in this project yet.", sourceLabels[filter].toLowerCase())}</p>;
    if (!shown.length) return <p className="tool-note">{uiText("Nothing in")} {sourceLabels[filter]} {uiText("matches “")}{query.trim()}”. <button className="text-button" onClick={() => setQuery('')}>{uiText("Clear")}</button></p>;
    if (thumbGrid && resultsHaveImages) {
      return <div className="files-thumb-grid" role="list" aria-label={uiText("Result thumbnails")}>
        {ordered.map(item => {
          const isImg = /\.(png|jpe?g|svg)$/i.test(item.path);
          const isActive = tools.activePath === item.path;
          return <button key={item.key} type="button" className={'files-thumb-card' + (isActive ? ' active' : '')} title={item.path} onClick={() => tools.open(item.resource ?? item.path)}>
            <span className="files-thumb-img">{isImg ? <ThumbImage client={client} snapshot={snapshot} item={item} /> : <Icon name={fileIcon(item)} size={20} />}</span>
            <span className="files-thumb-name">{item.name}</span>
          </button>;
        })}
      </div>;
    }
    return <div className="files-list kind-list">{[...groups].map(([folder, list]) => <section key={folder} aria-label={folder || sourceLabels[filter]}>
      {folder && <h3 className="kind-folder"><Icon name="folder" size={13} stroke={1.7} />{folder}</h3>}
      <ul>{list.map(item => {
        const isActive = tools.activePath === item.path;
        return <li key={item.key}><button className={'files-row' + (isActive ? ' active' : '')} aria-current={isActive ? 'true' : undefined} style={{ paddingLeft: folder ? 20 : 8 }} title={item.path} onClick={() => tools.open(item.resource ?? item.path)}>
          <Icon name={fileIcon(item)} size={15} stroke={1.7} />
          <span className="files-name">{item.name}{made && <small>{item.folder}</small>}</span>
          <span className="files-size">{item.resource ? uiText("Result") : item.bytes !== null ? size(item.bytes) : ''}</span>
          <span className="files-when">{day(modified.get(item.path))}</span>
        </button><OpenText path={item.path} resource={item.resource} /><CopyPath path={item.path} /></li>;
      })}</ul>
    </section>)}</div>;
  })();
  return <>
    <div className="tool-bar">
      <label className="tool-search"><Icon name="search" size={14} /><input type="search" aria-label={filter === 'all' ? uiText("Find a file by name") : (uiText("Filter") + " ") + sourceLabels[filter].toLowerCase()} placeholder={filter === 'all' ? uiText("Find a file") : uiText("Filter")} value={query} spellCheck={false} onChange={event => setQuery(event.target.value)} /></label>
      {filterChips.length > 0 && <label className="files-type-select">
        <select aria-label={uiText("Filter files by type")} value={filter} onChange={event => tools.setFilesFilter(filterChips.find(chip => chip.kind === event.target.value)?.kind ?? 'all')}>
          <option value="all">{uiText("All files")}</option>
          {filterChips.map(({ kind, count }) => <option key={kind} value={kind}>{shortGroupLabel[kind]} ({count})</option>)}
        </select>
      </label>}
      {resultsHaveImages && <button className={'icon-button' + (thumbGrid ? ' on' : '')} aria-pressed={thumbGrid} aria-label={thumbGrid ? uiText("List view") : uiText("Thumbnail grid")} title={thumbGrid ? uiText("Show list view") : uiText("Show figure thumbnails")} onClick={() => setThumbGrid(v => !v)}><Icon name={thumbGrid ? 'list' : 'grid'} size={15} /></button>}
      {tools.remote.enabled && !tools.remote.places.length && tools.manageServers &&
        <button className="icon-button" aria-label={uiText("Manage servers")} title={uiText("Manage servers")} onClick={tools.manageServers}><Icon name="server" size={15} /></button>}
      {filter === 'all' && <button className={'icon-button' + (hidden ? ' on' : '')} aria-pressed={hidden} aria-label={uiText("Show hidden files")} title={hidden ? uiText("Hide hidden files") : uiText("Show hidden files")} onClick={() => setHidden(!hidden)}><Icon name="eye" size={15} /></button>}
      <button className="icon-button" aria-label={uiText("Read the folders again")} title={uiText("Read the folders again")} onClick={() => { again(); tools.files.refresh(); }}><Icon name="refresh" size={15} /></button>
    </div>
    {filterChips.length > 0 && <div className="files-filters" role="group" aria-label={uiText("Filter files by type")}>
      <button type="button" className={'files-filter' + (filter === 'all' ? ' on' : '')} aria-pressed={filter === 'all'} onClick={() => tools.setFilesFilter('all')}>{uiText("All")}</button>
      {filterChips.map(chip => <button key={chip.kind} type="button" className={'files-filter' + (filter === chip.kind ? ' on' : '')} aria-pressed={filter === chip.kind} title={sourceLabels[chip.kind]} onClick={() => tools.setFilesFilter(chip.kind)}>
        <span>{shortGroupLabel[chip.kind]}</span><small>{chip.count}</small>
      </button>)}
    </div>}
    {filter !== 'all' ? filteredBody : words ? <ul className="files-list" aria-label={uiText("Files found")}>
      {found.map(file => <li key={file.path}><button className="files-row" style={{ paddingLeft: 8 }} title={file.path} onClick={() => tools.open(file.path)}>
        <span className="files-twisty" aria-hidden="true" /><Icon name={entryIcon(file)} size={15} stroke={1.7} />
        <span className="files-name">{file.name}<small>{folderName(file.path, snapshot.project)}</small></span><span className="files-size">{size(file.bytes)}</span><span className="files-when">{day(file.modifiedAt)}</span>
      </button><OpenText path={file.path} /><CopyPath path={file.path} /></li>)}
      {!found.length && <li className="files-note">{tools.files.reading && !tools.files.readAt ? uiText("Reading the project folders…") : uiText("No file name has “") + query.trim() + '”.'}</li>}
      {found.length === filesLimits.matches && <li className="files-note">{uiText("The first")} {filesLimits.matches} {uiText("are shown.")}</li>}
      {tools.files.truncated && <li className="files-note">{uiText("Deeper folders were not read; open them below to look inside.")}</li>}
    </ul> : <ul className="files-list" aria-label={uiText("Project files")}>{rows('', 0, new Set(['']))}</ul>}
  </>;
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
  if (!tools) return outside();
  const words = query.trim().toLocaleLowerCase();
  const shown = (items ?? []).filter(item => !words || item.path.toLocaleLowerCase().includes(words));
  // What the work made reads newest first; what it started from reads by folder.
  const made = kind === 'results' || kind === 'reports';
  const ordered = made ? [...shown].sort((a, b) => (modified.get(b.path) ?? '').localeCompare(modified.get(a.path) ?? '')) : shown;
  const groups = new Map<string, SourceItem[]>();
  for (const item of ordered) { const key = made ? '' : item.folder; groups.set(key, [...(groups.get(key) ?? []), item]); }
  return <div className="tool-pane tool-kind">
    <div className="tool-bar">
      <label className="tool-search"><Icon name="search" size={14} /><input type="search" aria-label={(uiText("Filter") + " ") + sourceLabels[kind].toLowerCase()} placeholder={(uiText("Filter") + " ") + sourceLabels[kind].toLowerCase()} value={query} spellCheck={false} onChange={event => setQuery(event.target.value)} /></label>
      <span className="tool-count" title={tools.files.truncated ? uiText("Deeper folders were not read") : undefined}>{items ? items.length + (tools.files.truncated ? '+' : '') : ''}</span>
      <button className="icon-button" aria-label={uiText("Read the folders again")} title={uiText("Read the folders again")} disabled={tools.files.reading} onClick={tools.files.refresh}><Icon name="refresh" size={15} /></button>
    </div>
    {!items ? <p className="tool-note" role="status">{uiText("Reading the project folders…")}</p>
      : !items.length ? <p className="tool-note">{tools.files.truncated ? uiText("None in the folders read.") : uiText("None in this project yet.")}</p>
      : !shown.length ? <p className="tool-note">{uiText("Nothing here has “")}{query.trim()}”. <button className="text-button" onClick={() => setQuery('')}>{uiText("Clear")}</button></p>
      : <div className="files-list kind-list">{[...groups].map(([folder, list]) => <section key={folder} aria-label={folder || sourceLabels[kind]}>
        {folder && <h3 className="kind-folder"><Icon name="folder" size={13} stroke={1.7} />{folder}</h3>}
        <ul>{list.map(item => <li key={item.key}><button className="files-row" style={{ paddingLeft: folder ? 20 : 8 }} title={item.path} onClick={() => tools.open(item.resource ?? item.path)}>
          <Icon name={fileIcon(item)} size={15} stroke={1.7} />
          <span className="files-name">{item.name}{made && <small>{item.folder}</small>}</span>
          <span className="files-size">{item.resource ? uiText("Result") : item.bytes !== null ? size(item.bytes) : ''}</span>
          <span className="files-when">{day(modified.get(item.path))}</span>
        </button></li>)}</ul>
      </section>)}</div>}
  </div>;
}
