import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BrowserClient,
  LocalMcpInventory,
  LocalMcpServerSummary,
  LocalMcpSourceId,
  LocalMcpSourceSummary,
  LocalMcpTransport,
  TestLocalMcpResult,
  WorkspaceSnapshot,
} from '../src/browser.js';
import { ProviderMark } from './brand-marks.js';
import { projectName } from './home.js';
import { Icon } from './icons.js';
import { uiText } from './i18n/messages.js';
import { ActionButton, AnchoredPopover, RollingNumber } from './ui/index.js';
import { editError, useMcpEditor, type ScopeFilter } from './mcp-editor.js';
import './mcp-manage.css';

type TransportFilter = 'all' | 'stdio' | 'http';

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

  const { openCreate, openEdit, dialog } = useMcpEditor({
    client, project, scopeFilter, writableSources, sourceVersion, setInventory, showNotice,
  });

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

        {dialog}
      </div>
    </section>
  );
}
