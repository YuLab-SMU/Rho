import { useEffect, useRef, useState } from 'react';
import type {
  BrowserClient,
  LocalMcpInventory,
  LocalMcpServerSummary,
  LocalMcpSourceId,
  LocalMcpSourceSummary,
  SaveLocalMcpInput,
  WorkspaceSnapshot,
} from '../src/browser.js';
import { Icon } from './icons.js';
import { uiText } from './i18n/messages.js';
import { commandWords } from './command-words.js';

export function editError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  if (error.message === "MCP configuration changed. Refresh the server list and retry.") {
    return uiText("MCP configuration changed. Refresh the server list and retry.");
  }
  return error.message;
}

export type ScopeFilter = 'all' | 'project' | LocalMcpSourceId;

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

function formatArgsText(args?: string[]): string {
  if (!args || !args.length) return '';
  return args.map(a => (!a || /[\s"'\\]/.test(a) ? JSON.stringify(a) : a)).join(' ');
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
  const isMap = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
  const servers = [obj.mcpServers, obj.mcp].find(isMap)
    ?? (('command' in obj || 'url' in obj || 'serverUrl' in obj) ? undefined : obj);
  if (servers) {
    const first = Object.entries(servers)[0];
    if (first && isMap(first[1])) {
      name = first[0];
      entry = first[1];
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
    if (!isMap(map)) return [];
    return Object.entries(map).map(([k, v]) => ({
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

function patch(rows: KvDraft[]) {
  const result: Record<string, string | null> = Object.create(null);
  for (const row of rows) {
    const key = row.key.trim();
    if (!key || (row.existing && !row.removed && !row.value)) continue; // Preserve stored secrets.
    result[key] = row.removed ? null : row.value;
  }
  return result;
}

export function useMcpEditor({
  client, project, scopeFilter, writableSources, sourceVersion, setInventory, showNotice,
}: {
  client: BrowserClient;
  project: WorkspaceSnapshot['project'];
  scopeFilter: ScopeFilter;
  writableSources: LocalMcpSourceSummary[];
  sourceVersion: (id: LocalMcpSourceId) => string | undefined;
  setInventory: (inventory: LocalMcpInventory) => void;
  showNotice: (message: string) => void;
}) {
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [editorError, setEditorError] = useState('');
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (editor && !dialog.open) dialog.showModal();
    else if (!editor && dialog.open) dialog.close();
  }, [editor]);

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
    const envPatch = patch(editor.envRows);
    const headerPatch = patch(editor.headerRows);
    const args = editor.transport === 'stdio' ? commandWords(editor.argsText, 'json') : [];
    if (!args) {
      setEditorError(uiText("Close the quote first."));
      return;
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
            args,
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

  const dialog = (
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
  );
  return { openCreate, openEdit, dialog };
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
