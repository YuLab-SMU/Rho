import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BrowserClient,
  LocalMcpInventory,
  LocalMcpServerSummary,
  LocalMcpSourceId,
  LocalMcpSourceSummary,
  LocalMcpTransport,
  SaveLocalMcpInput,
  TestLocalMcpResult,
  WorkspaceSnapshot,
} from '../src/browser.js';
import { ProviderMark } from './brand-marks.js';
import { projectName } from './home.js';
import { Icon } from './icons.js';
import { uiText } from './i18n/messages.js';
import { ActionButton, AnchoredPopover, RollingNumber } from './ui/index.js';
import './mcp-manage.css';

function editError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  if (error.message === "MCP configuration changed. Refresh the server list and retry.") {
    return uiText("MCP configuration changed. Refresh the server list and retry.");
  }
  return error.message;
}

type ScopeFilter = 'all' | 'project' | LocalMcpSourceId;
type TransportFilter = 'all' | 'stdio' | 'http';

interface KvDraft {
  id: string;
  key: string;
  value: string;
  existing?: boolean;
  removed?: boolean;
}

interface EditorState {
  mode: 'create' | 'edit';
  sourceId: LocalMcpSourceId;
  previousName?: string;
  expectedVersion?: string;
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  command: string;
  argsText: string;
  cwd: string;
  url: string;
  enabled: boolean;
  envRows: KvDraft[];
  headerRows: KvDraft[];
  jsonSnippet: string;
  showJsonImport: boolean;
}

let kvSeq = 1;
const nextKvId = () => `kv-${kvSeq++}`;

function splitShellArgs(input: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let escape = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (escape) { cur += ch; escape = false; continue; }
    if (quote === '"') {
      if (ch === '\\') escape = true;
      else if (ch === '"') quote = null;
      else cur += ch;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ''; }
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function formatArgsText(args?: string[]): string {
  if (!args || !args.length) return '';
  return args.map(a => (/[\s"'\\]/.test(a) ? JSON.stringify(a) : a)).join(' ');
}

function parseJsonSnippetToDraft(raw: string): Partial<EditorState> | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: uiText("Could not parse JSON. Paste a valid mcpServers object or single server entry.") };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { error: uiText("JSON must be an object.") };
  }
  const obj = parsed as Record<string, unknown>;
  let name = '';
  let entry: Record<string, unknown> = obj;
  if (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)) {
    const first = Object.entries(obj.mcpServers as Record<string, unknown>)[0];
    if (first && first[1] && typeof first[1] === 'object') {
      name = first[0];
      entry = first[1] as Record<string, unknown>;
    }
  } else if (obj.mcp && typeof obj.mcp === 'object' && !Array.isArray(obj.mcp)) {
    const first = Object.entries(obj.mcp as Record<string, unknown>)[0];
    if (first && first[1] && typeof first[1] === 'object') {
      name = first[0];
      entry = first[1] as Record<string, unknown>;
    }
  } else if (!('command' in obj) && !('url' in obj) && !('serverUrl' in obj)) {
    const first = Object.entries(obj)[0];
    if (first && first[1] && typeof first[1] === 'object' && !Array.isArray(first[1])) {
      name = first[0];
      entry = first[1] as Record<string, unknown>;
    }
  }

  let command = '';
  let args: string[] = [];
  if (Array.isArray(entry.command) && entry.command.length > 0) {
    command = String(entry.command[0]);
    args = entry.command.slice(1).map(v => String(v));
  } else if (typeof entry.command === 'string') {
    command = entry.command;
    if (Array.isArray(entry.args)) args = entry.args.map(v => String(v));
  }
  const url = typeof entry.url === 'string' ? entry.url : typeof entry.serverUrl === 'string' ? entry.serverUrl : '';
  const rawType = typeof entry.type === 'string' ? entry.type.toLowerCase() : '';
  const transport: 'stdio' | 'http' | 'sse' = rawType === 'sse'
    ? 'sse'
    : (rawType === 'http' || rawType === 'remote' || rawType === 'streamable-http' || (!command && !!url))
      ? 'http'
      : 'stdio';
  const toRows = (map: unknown): KvDraft[] => {
    if (!map || typeof map !== 'object' || Array.isArray(map)) return [];
    return Object.entries(map as Record<string, unknown>).map(([k, v]) => ({
      id: nextKvId(),
      key: k,
      value: String(v ?? ''),
    }));
  };
  const envRows = toRows(entry.env ?? entry.environment);
  const headerRows = toRows(entry.headers ?? entry.httpHeaders);
  return {
    ...(name ? { name } : {}),
    transport,
    command,
    argsText: formatArgsText(args),
    cwd: typeof entry.cwd === 'string' ? entry.cwd : '',
    url,
    enabled: entry.disabled !== true && entry.enabled !== false,
    envRows,
    headerRows,
  };
}

function transportLabel(transport: LocalMcpTransport): string {
  if (transport === 'stdio') return 'Stdio';
  if (transport === 'sse') return 'SSE';
  if (transport === 'http') return 'HTTP';
  return uiText("Unknown");
}

function sourceBadgeMark(source: { id: string; agent: string }) {
  if (source.id === 'project-mcp') return <Icon name="folder" size={14} />;
  return <ProviderMark name={source.agent} size={14} />;
}

export function McpPage({
  client,
  snapshot,
  linked = false,
  onOpenAgents,
}: {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  linked?: boolean;
  onOpenAgents?: () => void;
}) {
  const project = snapshot.project;
  const [inventory, setInventory] = useState<LocalMcpInventory | null>(null);
  const [loading, setLoading] = useState(!linked);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('all');
  const [transportFilter, setTransportFilter] = useState<TransportFilter>('all');
  const [bridgeOpen, setBridgeOpen] = useState(false);
  const [connectingAgent, setConnectingAgent] = useState<'claude-code' | 'codex' | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [toggling, setToggling] = useState<Set<string>>(() => new Set());
  const [removing, setRemoving] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [testing, setTesting] = useState<Set<string>>(() => new Set());
  const [testResults, setTestResults] = useState<Record<string, TestLocalMcpResult>>({});
  const [syncMenuServer, setSyncMenuServer] = useState<LocalMcpServerSummary | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const syncAnchorRef = useRef<HTMLButtonElement | null>(null);

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [editorError, setEditorError] = useState('');
  const dialogRef = useRef<HTMLDialogElement>(null);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4200);
    return () => clearTimeout(timer);
  }, [notice]);

  const load = useCallback(async () => {
    if (linked) return;
    setLoading(true);
    setProblem('');
    try {
      const next = await client.localMcpList({ projectId: project.id });
      setInventory(next);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : uiText("Could not read local MCP configurations."));
    } finally {
      setLoading(false);
    }
  }, [client, project.id, linked]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (editor && !dialog.open) dialog.showModal();
    else if (!editor && dialog.open) dialog.close();
  }, [editor]);

  const sources = inventory?.sources ?? [];
  const servers = inventory?.servers ?? [];
  const writableSources = useMemo(() => sources.filter(s => s.writable), [sources]);

  // Cross-Agent presence map: server name -> distinct source labels carrying the same server name
  const peersByName = useMemo(() => {
    const map = new Map<string, Array<{ sourceId: LocalMcpSourceId; label: string; enabled: boolean }>>();
    for (const s of servers) {
      const key = s.name.toLowerCase();
      let list = map.get(key);
      if (!list) { list = []; map.set(key, list); }
      list.push({ sourceId: s.sourceId, label: s.sourceLabel, enabled: s.enabled });
    }
    return map;
  }, [servers]);

  const projectCount = useMemo(() => servers.filter(s => s.scope === 'project').length, [servers]);
  const enabledCount = useMemo(() => servers.filter(s => s.enabled).length, [servers]);
  const activeSessions = useMemo(
    () => (snapshot.agents ?? []).filter(s => !s.conversationId && !s.ended),
    [snapshot.agents],
  );

  const visibleServers = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return servers.filter(s => {
      if (scopeFilter === 'project' && s.scope !== 'project') return false;
      if (scopeFilter !== 'all' && scopeFilter !== 'project' && s.sourceId !== scopeFilter) return false;
      if (transportFilter === 'stdio' && s.transport !== 'stdio') return false;
      if (transportFilter === 'http' && s.transport !== 'http' && s.transport !== 'sse') return false;
      if (!needle) return true;
      return [
        s.name,
        s.sourceLabel,
        s.agent,
        s.command ?? '',
        ...(s.args ?? []),
        s.url ?? '',
        s.configPath,
        ...s.envKeys,
        ...s.headerKeys,
      ].join(' ').toLowerCase().includes(needle);
    });
  }, [servers, scopeFilter, transportFilter, query]);

  const groupedServers = useMemo(() => {
    const bySource = new Map<LocalMcpSourceId, LocalMcpServerSummary[]>();
    for (const s of visibleServers) {
      let arr = bySource.get(s.sourceId);
      if (!arr) { arr = []; bySource.set(s.sourceId, arr); }
      arr.push(s);
    }
    return sources
      .filter(src => bySource.has(src.id))
      .map(src => ({ source: src, items: bySource.get(src.id)! }));
  }, [sources, visibleServers]);

  const sourceVersion = (id: LocalMcpSourceId) => inventory?.sources.find(source => source.id === id)?.version;

  function openCreate(defaultSourceId?: LocalMcpSourceId) {
    const pickSource: LocalMcpSourceId = defaultSourceId
      ?? (scopeFilter !== 'all' && scopeFilter !== 'project' && writableSources.some(s => s.id === scopeFilter)
        ? scopeFilter
        : writableSources[0]?.id ?? 'project-mcp');
    setEditorError('');
    setEditor({
      mode: 'create',
      sourceId: pickSource,
      name: '',
      transport: 'stdio',
      command: '',
      argsText: '',
      cwd: '',
      url: '',
      enabled: true,
      envRows: [],
      headerRows: [],
      jsonSnippet: '',
      showJsonImport: false,
    });
  }

  function openEdit(server: LocalMcpServerSummary) {
    setEditorError('');
    setEditor({
      mode: 'edit',
      expectedVersion: sourceVersion(server.sourceId),
      sourceId: server.sourceId,
      previousName: server.name,
      name: server.name,
      transport: server.transport === 'sse' ? 'sse' : server.transport === 'http' ? 'http' : 'stdio',
      command: server.command ?? '',
      argsText: formatArgsText(server.args),
      cwd: server.cwd ?? '',
      url: server.url ?? '',
      enabled: server.enabled,
      envRows: server.envKeys.map(k => ({ id: nextKvId(), key: k, value: '', existing: true })),
      headerRows: server.headerKeys.map(k => ({ id: nextKvId(), key: k, value: '', existing: true })),
      jsonSnippet: '',
      showJsonImport: false,
    });
  }

  async function submitEditor(event: React.FormEvent) {
    event.preventDefault();
    if (!editor || saving) return;
    setEditorError('');
    const envPatch: Record<string, string | null> = {};
    for (const row of editor.envRows) {
      const k = row.key.trim();
      if (!k) continue;
      if (row.removed) { envPatch[k] = null; continue; }
      if (row.existing && !row.value) continue; // preserve existing on-disk secret
      envPatch[k] = row.value;
    }
    const headerPatch: Record<string, string | null> = {};
    for (const row of editor.headerRows) {
      const k = row.key.trim();
      if (!k) continue;
      if (row.removed) { headerPatch[k] = null; continue; }
      if (row.existing && !row.value) continue;
      headerPatch[k] = row.value;
    }
    const payload: SaveLocalMcpInput = {
      projectId: project.id,
      sourceId: editor.sourceId,
      expectedVersion: editor.mode === 'edit' ? editor.expectedVersion : sourceVersion(editor.sourceId),
      name: editor.name.trim(),
      ...(editor.mode === 'edit' && editor.previousName ? { previousName: editor.previousName } : {}),
      transport: editor.transport,
      enabled: editor.enabled,
      ...(editor.transport === 'stdio'
        ? {
            command: editor.command.trim(),
            args: splitShellArgs(editor.argsText),
            ...(editor.cwd.trim() ? { cwd: editor.cwd.trim() } : {}),
            ...(Object.keys(envPatch).length ? { env: envPatch } : {}),
          }
        : {
            url: editor.url.trim(),
            ...(Object.keys(headerPatch).length ? { headers: headerPatch } : {}),
          }),
    };
    setSaving(true);
    try {
      const next = await client.localMcpSave(payload);
      setInventory(next);
      setEditor(null);
      showNotice(editor.mode === 'edit'
        ? uiText("Saved MCP server “{0}”.", payload.name)
        : uiText("Added MCP server “{0}”.", payload.name));
    } catch (error) {
      setEditorError(editError(error, uiText("Could not save MCP server.")));
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(server: LocalMcpServerSummary) {
    if (!server.writable || toggling.has(server.id)) return;
    setToggling(prev => new Set(prev).add(server.id));
    setProblem('');
    try {
      const next = await client.localMcpToggle({
        expectedVersion: sourceVersion(server.sourceId),
        projectId: project.id,
        sourceId: server.sourceId,
        name: server.name,
        enabled: !server.enabled,
      });
      setInventory(next);
      showNotice(!server.enabled
        ? uiText("Enabled “{0}” in {1}.", server.name, server.sourceLabel)
        : uiText("Disabled “{0}” in {1}.", server.name, server.sourceLabel));
    } catch (error) {
      setProblem(editError(error, uiText("Could not update MCP server.")));
    } finally {
      setToggling(prev => { const n = new Set(prev); n.delete(server.id); return n; });
    }
  }

  async function handleRemove(server: LocalMcpServerSummary) {
    if (!server.writable || removing) return;
    setRemoving(server.id);
    setProblem('');
    try {
      const next = await client.localMcpRemove({
        expectedVersion: sourceVersion(server.sourceId),
        projectId: project.id,
        sourceId: server.sourceId,
        name: server.name,
      });
      setInventory(next);
      setConfirmRemoveId(null);
      showNotice(uiText("Removed “{0}” from {1}.", server.name, server.sourceLabel));
    } catch (error) {
      setProblem(editError(error, uiText("Could not remove MCP server.")));
    } finally {
      setRemoving(null);
    }
  }

  async function handleTest(server: LocalMcpServerSummary) {
    if (testing.has(server.id)) return;
    setTesting(prev => new Set(prev).add(server.id));
    try {
      const result = await client.localMcpTest({
        projectId: project.id,
        sourceId: server.sourceId,
        name: server.name,
      });
      setTestResults(prev => ({ ...prev, [server.id]: result }));
    } catch (error) {
      setTestResults(prev => ({
        ...prev,
        [server.id]: {
          ok: false,
          transport: server.transport,
          latencyMs: 0,
          error: error instanceof Error ? error.message : uiText("Connection test failed."),
        },
      }));
    } finally {
      setTesting(prev => { const n = new Set(prev); n.delete(server.id); return n; });
    }
  }

  async function handleSync(server: LocalMcpServerSummary, target: LocalMcpSourceSummary) {
    if (syncBusy) return;
    setSyncBusy(true);
    setProblem('');
    try {
      const next = await client.localMcpSync({
        expectedVersion: target.version,
        fromVersion: sourceVersion(server.sourceId),
        projectId: project.id,
        fromSourceId: server.sourceId,
        toSourceId: target.id,
        name: server.name,
      });
      setInventory(next);
      setSyncMenuServer(null);
      showNotice(uiText("Synced “{0}” to {1}.", server.name, target.label));
    } catch (error) {
      setProblem(editError(error, uiText("Could not sync MCP server.")));
    } finally {
      setSyncBusy(false);
    }
  }

  async function connectRhoBridge(agent: 'claude-code' | 'codex') {
    if (connectingAgent) return;
    setConnectingAgent(agent);
    setProblem('');
    try {
      await client.call('session.connect', { projectId: project.id, agent });
      showNotice(uiText("Connected this project's Rho MCP server to {0}.", agent === 'claude-code' ? 'Claude Code' : 'Codex'));
      await load();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : uiText("Could not connect Rho MCP."));
    } finally {
      setConnectingAgent(null);
    }
  }

  async function copyBridgePrompt() {
    try {
      const info = await client.call('session.instructions', { projectId: project.id });
      await navigator.clipboard.writeText(info.prompt);
      setCopiedKey('prompt');
      setTimeout(() => setCopiedKey(k => (k === 'prompt' ? null : k)), 1800);
    } catch {
      setProblem(uiText("Could not copy setup prompt."));
    }
  }

  async function copyText(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(k => (k === key ? null : k)), 1800);
    } catch {
      setProblem(uiText("Could not copy to clipboard."));
    }
  }

  if (linked) {
    return (
      <section className="project-page mcp-page" aria-labelledby="mcp-title">
        <header className="mcp-head">
          <div className="mcp-head-title">
            <h1 id="mcp-title">{uiText("MCP servers")}</h1>
          </div>
        </header>
        <div className="mcp-empty">
          <Icon name="lock" size={24} />
          <h2>{uiText("Local machine only")}</h2>
          <p>{uiText("MCP server management reads and edits Agent configuration files on this computer and is not available through a narrowed pairing link.")}</p>
        </div>
      </section>
    );
  }

  const rhoConnectCmd = `rho connect ${/[\s"']/.test(project.root) ? JSON.stringify(project.root) : project.root} --as my-agent`;

  return (
    <section className="project-page mcp-page" aria-labelledby="mcp-title">
      <div className="mcp-shell">
        <header className="mcp-head">
          <div className="mcp-head-title">
            <h1 id="mcp-title">{uiText("MCP servers")}</h1>
            <span className="mcp-head-count"><RollingNumber value={servers.length} /></span>
            {servers.length > 0 && (
              <span className="mcp-head-sub">
                {uiText("{0} enabled across {1} sources", enabledCount, sources.filter(s => s.serverCount > 0).length)}
              </span>
            )}
          </div>
          <div className="mcp-head-actions">
            <label className="mcp-search">
              <Icon name="search" size={14} />
              <span className="visually-hidden">{uiText("Search MCP servers")}</span>
              <input
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder={uiText("Search MCP servers, commands, URLs…")}
              />
              {query && (
                <button type="button" className="icon-button mcp-search-clear" aria-label={uiText("Clear search")} onClick={() => setQuery('')}>
                  <Icon name="close" size={12} />
                </button>
              )}
            </label>
            <button type="button" className="primary mcp-add-btn" onClick={() => openCreate()}>
              <Icon name="plus" size={14} />
              <span>{uiText("Add MCP server")}</span>
            </button>
            <button
              type="button"
              className="icon-button mcp-refresh-btn"
              aria-label={uiText("Rescan MCP configurations")}
              title={uiText("Rescan MCP configurations")}
              disabled={loading}
              onClick={() => void load()}
            >
              <Icon name="refresh" size={14} />
            </button>
          </div>
        </header>

        {/* Rho's own MCP server bridge for this project */}
        <section className={'mcp-bridge-card' + (bridgeOpen ? ' open' : '')} aria-label={uiText("Rho project MCP bridge")}>
          <div className="mcp-bridge-row">
            <div className="mcp-bridge-lead">
              <span className="mcp-bridge-badge" aria-hidden="true">
                <Icon name="plug" size={15} />
              </span>
              <div className="mcp-bridge-copy">
                <div className="mcp-bridge-title-line">
                  <strong>{uiText("Rho MCP bridge for “{0}”", projectName(project))}</strong>
                  <span className={'mcp-bridge-pill' + (activeSessions.length > 0 ? ' live' : '')}>
                    {activeSessions.length > 0
                      ? uiText("{0} Agent window(s) connected", activeSessions.length)
                      : uiText("Ready for external Agents")}
                  </span>
                </div>
                <p>{uiText("Expose this project's files, notebooks, work graph, and R/Python sessions to Claude Code, Codex, Antigravity, Cursor, or any MCP client.")}</p>
              </div>
            </div>
            <div className="mcp-bridge-actions">
              <button
                type="button"
                className="small-button"
                disabled={connectingAgent !== null}
                onClick={() => void connectRhoBridge('claude-code')}
              >
                <ProviderMark name="Claude Code" size={13} />
                <span>{connectingAgent === 'claude-code' ? uiText("Connecting…") : uiText("Connect Claude Code")}</span>
              </button>
              <button
                type="button"
                className="small-button"
                disabled={connectingAgent !== null}
                onClick={() => void connectRhoBridge('codex')}
              >
                <ProviderMark name="Codex" size={13} />
                <span>{connectingAgent === 'codex' ? uiText("Connecting…") : uiText("Connect Codex")}</span>
              </button>
              <button type="button" className="small-button" onClick={() => void copyBridgePrompt()}>
                <Icon name={copiedKey === 'prompt' ? 'check' : 'copy'} size={13} />
                <span>{copiedKey === 'prompt' ? uiText("Copied") : uiText("Copy setup prompt")}</span>
              </button>
              <button
                type="button"
                className="icon-button"
                aria-expanded={bridgeOpen}
                aria-label={bridgeOpen ? uiText("Hide bridge details") : uiText("Show bridge details")}
                title={bridgeOpen ? uiText("Hide bridge details") : uiText("Show CLI command & sessions")}
                onClick={() => setBridgeOpen(v => !v)}
              >
                <Icon name="chevron" size={14} />
              </button>
            </div>
          </div>

          {bridgeOpen && (
            <div className="mcp-bridge-details">
              <div className="mcp-bridge-cmd-row">
                <span className="mcp-bridge-cmd-label">{uiText("Connect any MCP Agent")}</span>
                <code>{rhoConnectCmd}</code>
                <button type="button" className="small-button" onClick={() => void copyText('cli', rhoConnectCmd)}>
                  <Icon name={copiedKey === 'cli' ? 'check' : 'copy'} size={12} />
                  <span>{copiedKey === 'cli' ? uiText("Copied") : uiText("Copy")}</span>
                </button>
              </div>
              {activeSessions.length > 0 && (
                <div className="mcp-bridge-sessions">
                  {activeSessions.map(sess => (
                    <span key={sess.principal} className="mcp-session-chip">
                      <span className={'mcp-session-dot' + (sess.last?.outcome === 'returned' ? ' live' : '')} aria-hidden="true" />
                      <strong>{sess.label || sess.client?.name || 'Agent'}</strong>
                      {sess.last && <small>{sess.last.method}</small>}
                    </span>
                  ))}
                </div>
              )}
              {onOpenAgents && (
                <div className="mcp-bridge-foot">
                  <button type="button" className="text-button" onClick={onOpenAgents}>
                    <span>{uiText("Open full Agent connections & permissions →")}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {notice && (
          <div className="mcp-notice" role="status">
            <Icon name="check" size={14} />
            <span>{notice}</span>
          </div>
        )}
        {problem && (
          <div className="inline-error mcp-error" role="alert">
            <Icon name="info" size={14} />
            <span>{problem}</span>
          </div>
        )}

        {/* Filter bar: Sources + Transport */}
        <div className="mcp-subbar">
          <div className="mcp-source-tabs" role="tablist" aria-label={uiText("MCP configuration sources")}>
            <button
              type="button"
              role="tab"
              aria-selected={scopeFilter === 'all'}
              className={'mcp-tab' + (scopeFilter === 'all' ? ' active' : '')}
              onClick={() => setScopeFilter('all')}
            >
              <span>{uiText("All")}</span>
              <em>{servers.length}</em>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scopeFilter === 'project'}
              className={'mcp-tab' + (scopeFilter === 'project' ? ' active' : '')}
              onClick={() => setScopeFilter('project')}
            >
              <Icon name="folder" size={13} />
              <span>{uiText("Project")}</span>
              <em>{projectCount}</em>
            </button>
            {sources
              .filter(s => s.scope === 'user' && (s.serverCount > 0 || s.exists))
              .map(src => (
                <button
                  key={src.id}
                  type="button"
                  role="tab"
                  aria-selected={scopeFilter === src.id}
                  className={'mcp-tab' + (scopeFilter === src.id ? ' active' : '')}
                  title={src.path}
                  onClick={() => setScopeFilter(src.id)}
                >
                  {sourceBadgeMark(src)}
                  <span>{src.label}</span>
                  <em>{src.serverCount}</em>
                </button>
              ))}
          </div>
          <div className="mcp-transport-seg" role="group" aria-label={uiText("Filter by transport")}>
            {(['all', 'stdio', 'http'] as const).map(kind => (
              <button
                key={kind}
                type="button"
                className={transportFilter === kind ? 'active' : ''}
                aria-pressed={transportFilter === kind}
                onClick={() => setTransportFilter(kind)}
              >
                {kind === 'all' ? uiText("All") : kind === 'stdio' ? 'Stdio' : 'HTTP / SSE'}
              </button>
            ))}
          </div>
        </div>

        {/* Main server list */}
        {loading && !inventory ? (
          <div className="mcp-loading" role="status">
            <span>{uiText("Scanning local Agent MCP configurations…")}</span>
          </div>
        ) : groupedServers.length === 0 ? (
          <div className="mcp-empty">
            <Icon name="plug" size={26} />
            <h2>{query || scopeFilter !== 'all' || transportFilter !== 'all' ? uiText("No matching MCP servers") : uiText("No MCP servers configured yet")}</h2>
            <p>
              {query || scopeFilter !== 'all' || transportFilter !== 'all'
                ? uiText("Try clearing the search query or switching to All sources.")
                : uiText("Add a shared project server (.mcp.json) or register one for Claude Code, Codex, Antigravity, Cursor, or OpenCode.")}
            </p>
            <div className="mcp-empty-actions">
              {(query || scopeFilter !== 'all' || transportFilter !== 'all') && (
                <button type="button" onClick={() => { setQuery(''); setScopeFilter('all'); setTransportFilter('all'); }}>
                  {uiText("Reset filters")}
                </button>
              )}
              <button type="button" className="primary" onClick={() => openCreate()}>
                <Icon name="plus" size={14} />
                <span>{uiText("Add MCP server")}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="mcp-groups">
            {groupedServers.map(({ source, items }) => (
              <section key={source.id} className="mcp-group" aria-label={source.label}>
                <header className="mcp-group-head">
                  <div className="mcp-group-title">
                    {sourceBadgeMark(source)}
                    <h2>{source.label}</h2>
                    <span className="mcp-group-count">{items.length}</span>
                    {!source.writable && <span className="mcp-ro-pill">{uiText("Read-only")}</span>}
                  </div>
                  <div className="mcp-group-right">
                    <code className="mcp-group-path" title={source.path}>{source.path}</code>
                    {source.writable && (
                      <button
                        type="button"
                        className="small-button mcp-group-add"
                        onClick={() => openCreate(source.id)}
                      >
                        <Icon name="plus" size={12} />
                        <span>{uiText("Add")}</span>
                      </button>
                    )}
                  </div>
                </header>
                {source.problem && <p className="inline-error" role="alert">{source.problem}</p>}
                <div className="mcp-cards">
                  {items.map(server => {
                    const isBusyToggle = toggling.has(server.id);
                    const isTesting = testing.has(server.id);
                    const testResult = testResults[server.id];
                    const peers = (peersByName.get(server.name.toLowerCase()) ?? []).filter(p => p.sourceId !== server.sourceId);
                    const endpointText = server.transport === 'stdio'
                      ? [server.command, ...(server.args ?? [])].filter(Boolean).join(' ')
                      : server.url ?? '';
                    return (
                      <article key={server.id} className={'mcp-card' + (server.enabled ? '' : ' is-disabled')}>
                        <div className="mcp-card-top">
                          <div className="mcp-card-identity">
                            <span className={'mcp-status-dot' + (server.enabled ? ' on' : '')} aria-hidden="true" />
                            <h3 className="mcp-card-name">{server.name}</h3>
                            <span className={'mcp-transport-badge ' + server.transport}>{transportLabel(server.transport)}</span>
                            {server.isRhoServer && <span className="mcp-rho-badge">Rho</span>}
                            {!server.enabled && <span className="mcp-disabled-badge">{uiText("Disabled")}</span>}
                          </div>
                          <div className="mcp-card-controls">
                            <ActionButton
                              type="button"
                              className="small-button"
                              loading={isTesting}
                              loadingLabel={uiText("Testing…")}
                              title={uiText("Run an MCP initialize & tools/list handshake probe")}
                              onClick={() => void handleTest(server)}
                            >
                              <Icon name="signal" size={13} />
                              <span>{uiText("Test")}</span>
                            </ActionButton>
                            {writableSources.filter(s => s.id !== server.sourceId).length > 0 && (
                              <button
                                type="button"
                                className="small-button"
                                title={uiText("Copy this server configuration to another Agent")}
                                onClick={event => {
                                  syncAnchorRef.current = event.currentTarget;
                                  setSyncMenuServer(prev => (prev?.id === server.id ? null : server));
                                }}
                              >
                                <Icon name="copy" size={13} />
                                <span>{uiText("Sync")}</span>
                              </button>
                            )}
                            {server.writable && (
                              <>
                                <button
                                  type="button"
                                  className="icon-button mcp-card-icon"
                                  aria-label={uiText("Edit {0}", server.name)}
                                  title={uiText("Edit")}
                                  onClick={() => openEdit(server)}
                                >
                                  <Icon name="pencil" size={14} />
                                </button>
                                {confirmRemoveId === server.id ? (
                                  <span className="mcp-confirm-inline">
                                    <button
                                      type="button"
                                      className="small-button danger"
                                      disabled={removing === server.id}
                                      onClick={() => void handleRemove(server)}
                                    >
                                      {removing === server.id ? uiText("Removing…") : uiText("Remove")}
                                    </button>
                                    <button type="button" className="small-button" onClick={() => setConfirmRemoveId(null)}>
                                      {uiText("Cancel")}
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    className="icon-button mcp-card-icon"
                                    aria-label={uiText("Remove {0}", server.name)}
                                    title={uiText("Remove")}
                                    onClick={() => setConfirmRemoveId(server.id)}
                                  >
                                    <Icon name="trash" size={14} />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={server.enabled}
                                  aria-label={server.enabled ? uiText("Disable {0}", server.name) : uiText("Enable {0}", server.name)}
                                  title={server.enabled ? uiText("Disable") : uiText("Enable")}
                                  disabled={isBusyToggle}
                                  className={'mcp-switch' + (server.enabled ? ' on' : '')}
                                  onClick={() => void handleToggle(server)}
                                />
                              </>
                            )}
                          </div>
                        </div>

                        {endpointText && (
                          <div className="mcp-card-endpoint">
                            <code title={endpointText}>{endpointText}</code>
                          </div>
                        )}

                        <div className="mcp-card-meta">
                          {server.envKeys.length > 0 && (
                            <span className="mcp-meta-chip" title={server.envKeys.join(', ')}>
                              <Icon name="lock" size={11} />
                              <span>{uiText("Env")}: {server.envKeys.join(', ')}</span>
                            </span>
                          )}
                          {server.headerKeys.length > 0 && (
                            <span className="mcp-meta-chip" title={server.headerKeys.join(', ')}>
                              <Icon name="lock" size={11} />
                              <span>{uiText("Headers")}: {server.headerKeys.join(', ')}</span>
                            </span>
                          )}
                          {server.cwd && (
                            <span className="mcp-meta-chip" title={server.cwd}>
                              <Icon name="folder" size={11} />
                              <span>{server.cwd}</span>
                            </span>
                          )}
                          {peers.length > 0 && (
                            <span className="mcp-meta-peers">
                              {uiText("Also in")} {peers.map(p => p.label).join(' · ')}
                            </span>
                          )}
                        </div>

                        {testResult && (
                          <div className={'mcp-test-tray ' + (testResult.ok ? 'ok' : 'fail')} role="status">
                            <div className="mcp-test-head">
                              <Icon name={testResult.ok ? 'check' : 'info'} size={13} />
                              <strong>
                                {testResult.ok
                                  ? uiText("Connected · {0} ms", testResult.latencyMs)
                                  : uiText("Connection failed")}
                              </strong>
                              {testResult.serverInfo?.name && (
                                <span className="mcp-test-info">
                                  {testResult.serverInfo.name}{testResult.serverInfo.version ? ` v${testResult.serverInfo.version}` : ''}
                                </span>
                              )}
                              {typeof testResult.toolCount === 'number' && (
                                <span className="mcp-test-pill">{uiText("{0} tools", testResult.toolCount)}</span>
                              )}
                              <button
                                type="button"
                                className="icon-button mcp-test-close"
                                aria-label={uiText("Dismiss test result")}
                                onClick={() => setTestResults(prev => { const n = { ...prev }; delete n[server.id]; return n; })}
                              >
                                <Icon name="close" size={12} />
                              </button>
                            </div>
                            {testResult.note && <p className="mcp-test-msg">{testResult.note}</p>}
                            {testResult.error && <p className="mcp-test-msg">{testResult.error}</p>}
                            {testResult.tools && testResult.tools.length > 0 && (
                              <div className="mcp-test-tools">
                                {testResult.tools.slice(0, 18).map(tool => (
                                  <span key={tool.name} className="mcp-tool-chip" title={tool.description || tool.name}>
                                    {tool.name}
                                  </span>
                                ))}
                                {testResult.tools.length > 18 && (
                                  <span className="mcp-tool-chip more">+{testResult.tools.length - 18}</span>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}

        {/* Sync target popover */}
        <AnchoredPopover
          open={Boolean(syncMenuServer)}
          anchor={syncAnchorRef.current}
          placement="bottom-end"
          role="menu"
          label={uiText("Sync MCP server to another Agent")}
          className="mcp-sync-pop"
          onClose={() => setSyncMenuServer(null)}
        >
          {syncMenuServer && (
            <>
              <div className="mcp-sync-head">
                <strong>{uiText("Sync “{0}” to…", syncMenuServer.name)}</strong>
                <small>{uiText("Copies command/URL and on-disk secrets directly without exposing values.")}</small>
              </div>
              <div className="mcp-sync-list">
                {writableSources
                  .filter(src => src.id !== syncMenuServer.sourceId)
                  .map(target => {
                    const alreadyHas = servers.some(s => s.sourceId === target.id && s.name === syncMenuServer.name);
                    return (
                      <button
                        key={target.id}
                        type="button"
                        role="menuitem"
                        disabled={syncBusy}
                        className="mcp-sync-item"
                        onClick={() => void handleSync(syncMenuServer, target)}
                      >
                        {sourceBadgeMark(target)}
                        <span className="mcp-sync-label">{target.label}</span>
                        <span className="mcp-sync-tag">{alreadyHas ? uiText("Overwrite") : uiText("Copy")}</span>
                      </button>
                    );
                  })}
              </div>
            </>
          )}
        </AnchoredPopover>

        {/* Add / Edit MCP Server modal */}
        <dialog
          ref={dialogRef}
          className="mcp-dialog"
          aria-labelledby="mcp-dialog-title"
          onCancel={e => { e.preventDefault(); setEditor(null); }}
        >
          {editor && (
            <form className="mcp-form" onSubmit={e => void submitEditor(e)}>
              <header className="mcp-dialog-head">
                <h2 id="mcp-dialog-title">
                  {editor.mode === 'edit' ? uiText("Edit MCP server") : uiText("Add MCP server")}
                </h2>
                <button type="button" className="icon-button" aria-label={uiText("Close")} onClick={() => setEditor(null)}>
                  <Icon name="close" size={16} />
                </button>
              </header>

              <div className="mcp-dialog-body">
                {editor.mode === 'create' && (
                  <div className="mcp-json-import">
                    <button
                      type="button"
                      className="text-button mcp-json-toggle"
                      onClick={() => setEditor(cur => cur ? { ...cur, showJsonImport: !cur.showJsonImport } : null)}
                    >
                      <Icon name="braces" size={14} />
                      <span>{editor.showJsonImport ? uiText("Hide JSON snippet import") : uiText("Import from JSON snippet…")}</span>
                    </button>
                    {editor.showJsonImport && (
                      <div className="mcp-json-box">
                        <textarea
                          rows={5}
                          spellCheck={false}
                          value={editor.jsonSnippet}
                          onChange={e => setEditor(cur => cur ? { ...cur, jsonSnippet: e.target.value } : null)}
                          placeholder={'{\n  "mcpServers": {\n    "context7": { "command": "npx", "args": ["-y", "@upstash/context7-mcp"] }\n  }\n}'}
                        />
                        <div className="mcp-json-actions">
                          <button
                            type="button"
                            className="small-button"
                            onClick={() => {
                              const parsed = parseJsonSnippetToDraft(editor.jsonSnippet);
                              if ('error' in parsed) { setEditorError(parsed.error); return; }
                              setEditorError('');
                              setEditor(cur => cur ? { ...cur, ...parsed, showJsonImport: false } : null);
                            }}
                          >
                            {uiText("Parse & fill form")}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="mcp-field-grid">
                  <label className="mcp-field">
                    <span>{uiText("Target configuration")}</span>
                    <select
                      value={editor.sourceId}
                      disabled={editor.mode === 'edit'}
                      onChange={e => setEditor(cur => cur ? { ...cur, sourceId: e.target.value as LocalMcpSourceId } : null)}
                    >
                      {writableSources.map(src => (
                        <option key={src.id} value={src.id}>{src.label} — {src.path}</option>
                      ))}
                    </select>
                  </label>

                  <label className="mcp-field">
                    <span>{uiText("Server name")}</span>
                    <input
                      required
                      spellCheck={false}
                      value={editor.name}
                      onChange={e => setEditor(cur => cur ? { ...cur, name: e.target.value } : null)}
                      placeholder="e.g. context7, filesystem, github"
                    />
                  </label>
                </div>

                <div className="mcp-field">
                  <span className="mcp-field-label">{uiText("Transport")}</span>
                  <div className="mcp-transport-choice" role="group" aria-label={uiText("Transport")}>
                    {([
                      { id: 'stdio', label: uiText("Stdio (local command)") },
                      { id: 'http', label: uiText("HTTP (Streamable)") },
                      { id: 'sse', label: 'SSE' },
                    ] as const).map(opt => (
                      <button
                        key={opt.id}
                        type="button"
                        className={editor.transport === opt.id ? 'active' : ''}
                        aria-pressed={editor.transport === opt.id}
                        onClick={() => setEditor(cur => cur ? { ...cur, transport: opt.id } : null)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {editor.transport === 'stdio' ? (
                  <>
                    <div className="mcp-field-grid">
                      <label className="mcp-field">
                        <span>{uiText("Command")}</span>
                        <input
                          required
                          spellCheck={false}
                          value={editor.command}
                          onChange={e => setEditor(cur => cur ? { ...cur, command: e.target.value } : null)}
                          placeholder="npx / uvx / node / python"
                        />
                      </label>
                      <label className="mcp-field">
                        <span>{uiText("Arguments")}</span>
                        <input
                          spellCheck={false}
                          value={editor.argsText}
                          onChange={e => setEditor(cur => cur ? { ...cur, argsText: e.target.value } : null)}
                          placeholder="-y @upstash/context7-mcp"
                        />
                      </label>
                    </div>
                    <label className="mcp-field">
                      <span>{uiText("Working directory (optional)")}</span>
                      <input
                        spellCheck={false}
                        value={editor.cwd}
                        onChange={e => setEditor(cur => cur ? { ...cur, cwd: e.target.value } : null)}
                        placeholder={project.root}
                      />
                    </label>
                    <KvEditorSection
                      title={uiText("Environment variables")}
                      rows={editor.envRows}
                      keyPlaceholder="API_KEY"
                      valPlaceholder={uiText("Value")}
                      onChange={envRows => setEditor(cur => cur ? { ...cur, envRows } : null)}
                    />
                  </>
                ) : (
                  <>
                    <label className="mcp-field">
                      <span>{uiText("Server URL")}</span>
                      <input
                        required
                        type="url"
                        spellCheck={false}
                        value={editor.url}
                        onChange={e => setEditor(cur => cur ? { ...cur, url: e.target.value } : null)}
                        placeholder="https://mcp.example.com/mcp"
                      />
                    </label>
                    <KvEditorSection
                      title={uiText("HTTP headers")}
                      rows={editor.headerRows}
                      keyPlaceholder="Authorization"
                      valPlaceholder="Bearer ..."
                      onChange={headerRows => setEditor(cur => cur ? { ...cur, headerRows } : null)}
                    />
                  </>
                )}

                {editorError && <p className="inline-error" role="alert">{editorError}</p>}
              </div>

              <footer className="mcp-dialog-foot">
                <button type="button" onClick={() => setEditor(null)}>{uiText("Cancel")}</button>
                <button type="submit" className="primary" disabled={saving}>
                  {saving ? uiText("Saving…") : editor.mode === 'edit' ? uiText("Save changes") : uiText("Add server")}
                </button>
              </footer>
            </form>
          )}
        </dialog>
      </div>
    </section>
  );
}

function KvEditorSection({
  title,
  rows,
  keyPlaceholder,
  valPlaceholder,
  onChange,
}: {
  title: string;
  rows: KvDraft[];
  keyPlaceholder: string;
  valPlaceholder: string;
  onChange: (next: KvDraft[]) => void;
}) {
  return (
    <div className="mcp-kv-section">
      <div className="mcp-kv-head">
        <span className="mcp-field-label">{title}</span>
        <button
          type="button"
          className="small-button"
          onClick={() => onChange([...rows, { id: nextKvId(), key: '', value: '' }])}
        >
          <Icon name="plus" size={12} />
          <span>{uiText("Add")}</span>
        </button>
      </div>
      {rows.length > 0 && (
        <div className="mcp-kv-rows">
          {rows.map(row => (
            <div key={row.id} className={'mcp-kv-row' + (row.removed ? ' is-removed' : '')}>
              <input
                spellCheck={false}
                disabled={row.existing || row.removed}
                value={row.key}
                placeholder={keyPlaceholder}
                aria-label={keyPlaceholder}
                onChange={e => onChange(rows.map(r => (r.id === row.id ? { ...r, key: e.target.value } : r)))}
              />
              <input
                type="password"
                spellCheck={false}
                disabled={row.removed}
                value={row.value}
                placeholder={row.existing ? uiText("Saved on disk · leave blank to keep") : valPlaceholder}
                aria-label={valPlaceholder}
                onChange={e => onChange(rows.map(r => (r.id === row.id ? { ...r, value: e.target.value } : r)))}
              />
              <button
                type="button"
                className="icon-button"
                aria-label={row.removed ? uiText("Restore entry") : uiText("Remove entry")}
                title={row.removed ? uiText("Restore") : uiText("Remove")}
                onClick={() => {
                  if (row.existing) {
                    onChange(rows.map(r => (r.id === row.id ? { ...r, removed: !r.removed } : r)));
                  } else {
                    onChange(rows.filter(r => r.id !== row.id));
                  }
                }}
              >
                <Icon name={row.removed ? 'restore' : 'close'} size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
