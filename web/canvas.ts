import { uiText } from './i18n/messages.js';
import { BrowserApiError, type BrowserClient, type WorkspaceSnapshot } from '../src/browser.js';
import { addInto } from '../src/shell-layout.js';
import type { InstalledExtension } from '../src/extensions.js';
import { runtimeExtensionView } from '../src/extension-view.js';
import { capturable, mediaPath } from './sources.js';

// Opening a project file into a workspace: text becomes the one shared document buffer in
// its editor, a CSV or image becomes an immutable Files snapshot in its table or media
// view. Every placement is one conditional layout write; the owners keep the content.
// The person and the Agent share one workspace: what the Agent opens lands beside what the
// person has open, in the same saved layout either of them can arrange.
export const defaultWorkspace = 'workspace';
export const draftAgentWorkspace = '__new_agent_workspace__';
const names: Record<string, string> = { get workspace() { return uiText("Untitled workspace"); }, get 'agent-canvas'() { return uiText("Agent canvas"); }, get 'observed-outputs'() { return uiText("Observed outputs"); }, get 'external-results'() { return uiText("External results"); } };
const namesEvent = 'rho:names-changed';
const workspaceNames = (projectId: string) => 'rho.workspace.names.v1:' + projectId;
const conversationNames = (projectId: string) => 'rho.conversation.names.v1:' + projectId;
function readNameMap(key: string): Record<string, string> {
  if (typeof localStorage === 'undefined') return {};
  try { const parsed = JSON.parse(localStorage.getItem(key) ?? '{}'); return parsed && typeof parsed === 'object' ? parsed : {}; }
  catch { return {}; }
}
function writeNameMap(key: string, map: Record<string, string>) {
  if (typeof localStorage === 'undefined') return;
  try {
    if (Object.keys(map).length) localStorage.setItem(key, JSON.stringify(map));
    else localStorage.removeItem(key);
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(namesEvent));
  } catch {}
}
export function subscribeCustomNames(projectId: string | undefined, onChange: () => void) {
  if (!projectId || typeof window === 'undefined') return () => {};
  // Window leases also write to localStorage, even when a preview cannot paint.
  const workspaceKey = workspaceNames(projectId), conversationKey = conversationNames(projectId);
  const peer = (event: StorageEvent) => {
    if (event.key !== null && event.key !== workspaceKey && event.key !== conversationKey) return;
    if (event.storageArea === window.localStorage) onChange();
  };
  window.addEventListener(namesEvent, onChange);
  window.addEventListener('storage', peer);
  return () => { window.removeEventListener(namesEvent, onChange); window.removeEventListener('storage', peer); };
}
export function defaultCompositionName(id: string) {
  return names[id] ?? (/^workspace-(\d+)$/.exec(id) ? uiText("Untitled workspace ") + id.slice('workspace-'.length) : id);
}
export function hasCustomCompositionName(id: string, projectId?: string | null, serverTitle?: string | null) {
  return !!(serverTitle?.trim() || (projectId && readNameMap(workspaceNames(projectId))[id]));
}
// Server-persisted composition.title (set by an Agent or person) takes priority over generic default slugs,
// while local browser overrides remain supported for legacy/unsaved layouts.
export function compositionName(id: string, projectId?: string | null, serverTitle?: string | null) {
  const custom = projectId ? readNameMap(workspaceNames(projectId))[id] : undefined;
  return serverTitle?.trim() || custom || defaultCompositionName(id);
}
export function renameComposition(projectId: string, id: string, nextTitle: string, serverSync?: { client: BrowserClient; version: number }) {
  const trimmed = nextTitle.trim().slice(0, 60);
  if (!trimmed) return;
  const key = workspaceNames(projectId), map = { ...readNameMap(key) };
  if (trimmed === defaultCompositionName(id)) delete map[id];
  else map[id] = trimmed;
  writeNameMap(key, map);
  if (serverSync && serverSync.version > 0) {
    void serverSync.client.call('composition.apply', {
      projectId,
      compositionId: id,
      expectedVersion: serverSync.version,
      changeId: 'rename-' + crypto.randomUUID(),
      operations: [{ op: 'meta', title: trimmed }],
    } as never).catch(() => { /* local override stays intact if read-only or stale */ });
  }
}
export function customConversationTitle(projectId: string | null | undefined, conversationId: string): string | null {
  if (!projectId) return null;
  return readNameMap(conversationNames(projectId))[conversationId] ?? null;
}
export function renameConversationTitle(projectId: string, conversationId: string, nextTitle: string) {
  const trimmed = nextTitle.trim().slice(0, 80);
  if (!trimmed) return;
  const key = conversationNames(projectId), map = { ...readNameMap(key), [conversationId]: trimmed };
  writeNameMap(key, map);
}
// Each conversation started in Rho has its own Studio layout, derived from its work until the
// person arranges it; it is saved under this name only then.
export const processComposition = (conversationId: string) => 'conversation-' + conversationId;
export const processConversation = (compositionId: string) => compositionId.startsWith('conversation-') ? compositionId.slice('conversation-'.length) : null;

type Side = 'code' | 'data';
// A short, stable name for a file path, so a newer snapshot of the same file is recognised.
export function fileKey(path: string) {
  let a = 0x811c9dc5, b = 0x01000193;
  for (const char of path) { const c = char.codePointAt(0)!; a = Math.imul(a ^ c, 0x01000193) >>> 0; b = Math.imul(b ^ c, 0x811c9dc5) >>> 0; }
  return 'file-' + (a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')).slice(0, 12) + '-';
}
interface Node { id: string; kind: 'group' | 'view'; children?: string[]; presentation?: { mode?: string; axis?: string; weights?: number[] }; props?: Record<string, unknown>; [key: string]: unknown }
// A group the Agent's work made keeps its newest views; older ones close from the left. Groups
// the person made are never trimmed.
export const canvasLimits = { maxViewsPerSide: 6 };
const agentGroup = 'canvas-';
const markdownReader = 'markdown.reader', htmlReader = 'html.reader';
// The explorer and the lists of files: what is opened from them goes beside them.
const isBrowser = (node: Node) => node.kind === 'view' && (node.component === 'rho.files' || node.component === 'rho.sources');
const sideOf = (node: Node): Side | null => node.kind !== 'view' ? null : node.component === 'rho.editor' || node.component === markdownReader || node.component === htmlReader ? 'code' : node.component === 'rho.table' || node.component === 'rho.media' ? 'data' : null;

// Files no Studio view reads; anything else that is text opens in the editor.
const binary = /\.(doc|ppt|xls|rds|rda|rdata|parquet|feather|h5|h5ad|bam|zip|gz)$/i;
export const studioViewable = (path: string) => !binary.test(path);
const allowed = (snapshot: WorkspaceSnapshot, method: string) => snapshot.catalog.operations.some(o => o.method === method && o.authorized && o.state === 'available');
const component = (snapshot: WorkspaceSnapshot, id: string) => snapshot.catalog.components.find(c => c.id === id);
export const canCapture = (snapshot: WorkspaceSnapshot) => allowed(snapshot, 'agent.activity.capture') && !!component(snapshot, 'rho.table') && !!component(snapshot, 'rho.media');

export interface ServerFileTarget {
  path: string;
  server: NonNullable<import('../src/contracts/contract.generated.js').DocumentOpenInput['server']>;
}
export interface ResourceTarget { id: string; version: string; kind: string; path: string }
// The view a file opens in, without placing it anywhere: a preview shows it as it is.
export async function viewFor(client: BrowserClient, snapshot: WorkspaceSnapshot, target: string | ResourceTarget | ServerFileTarget): Promise<{ node: Node; side: Side } | null> {
  // A server path always opens as text in the shared editor. Even CSV and Markdown
  // must bypass the local capture and preview paths to keep their write target.
  if (typeof target !== 'string' && 'server' in target) {
    if (binary.test(target.path) || (mediaPath(target.path) && !/\.svg$/i.test(target.path))) return null;
    const editor = component(snapshot, 'rho.editor');
    if (!editor) throw new Error(uiText("Enable the Documents editor to open a server file."));
    const doc = await client.call('document.open', { projectId: snapshot.project.id, ...target });
    const title = target.path.split('/').at(-1) + ' · ' + target.server.placeId;
    return { side: 'code', node: { id: 'doc-' + doc.id.slice(0, 12), kind: 'view', component: editor.id, version: editor.version, props: { title }, bindings: { document: { kind: 'live-document', documentId: doc.id } } } };
  }
  // A registered result opens as exactly that version, keeping its provenance.
  if (typeof target !== 'string') {
    const owner = component(snapshot, target.kind === 'table' ? 'rho.table' : 'rho.media');
    if (!owner || !['table', 'media'].includes(target.kind)) return null;
    const binding = Object.keys(owner.bindings)[0] ?? 'data';
    return { side: 'data', node: { id: 'result-' + target.id.slice(0, 12) + '-' + target.version.slice(0, 12), kind: 'view', component: owner.id, version: owner.version, props: { title: target.path.split('/').at(-1) ?? target.path }, bindings: { [binding]: { id: target.id, version: target.version } } } };
  }
  const path = target;
  const projectId = snapshot.project.id, title = path.split('/').at(-1) ?? path;
  if (capturable(path) && canCapture(snapshot)) {
    const resource = await client.call('agent.activity.capture', { projectId, path });
    const owner = component(snapshot, resource.kind === 'table' ? 'rho.table' : 'rho.media')!;
    const binding = Object.keys(owner.bindings)[0] ?? 'data';
    return { side: 'data', node: { id: fileKey(path) + resource.version.slice(0, 12), kind: 'view', component: owner.id, version: owner.version, props: { title }, bindings: { [binding]: { id: resource.id, version: resource.version } } } };
  }
  if (binary.test(path) || mediaPath(path)) return null;
  // Markdown reads as formatted text and HTML as its page, from the same buffer the editor shows
  // under Source.
  const editor = (/\.(md|markdown)$/i.test(path) ? component(snapshot, markdownReader) : /\.html?$/i.test(path) ? component(snapshot, htmlReader) : undefined) ?? component(snapshot, 'rho.editor');
  if (!editor) return null;
  // Opening an unchanged buffer adopts what is on disk now, so an Agent's own edit shows.
  const document = await client.call('document.open', { projectId, path });
  return { side: 'code', node: { id: 'doc-' + document.id.slice(0, 12), kind: 'view', component: editor.id, version: editor.version, props: { title }, bindings: { document: { kind: 'live-document', documentId: document.id } } } };
}

// These are the three stable IDs produced by viewFor. Their opener selects the destination
// window explicitly, even if another window has focus when the layout arrives.
export const isFileViewId = (id: string) => /^(doc|file|result)-/.test(id);

function placed(current: { rootId?: string; nodes?: unknown[] } | null, view: Node, side: Side, into?: string): { rootId: string; nodes: Node[] } | null {
  const original = (current?.nodes ?? []) as Node[];
  if (original.some(n => n.id === view.id)) return null;
  const nodes = structuredClone(original);
  let rootId = current?.rootId ?? 'root';
  const byId = (id: string) => nodes.find(n => n.id === id);
  const parentOf = (id: string) => nodes.find(n => n.kind === 'group' && n.children?.includes(id));
  const isTabs = (n: Node | undefined) => !!n && n.kind === 'group' && n.presentation?.mode !== 'split';
  // A newer snapshot of the same file takes the older one's place.
  const file = view.id.startsWith('file-') ? view.id.slice(0, 18) : '';
  const older = file ? nodes.find(n => n.kind === 'view' && n.id.startsWith(file)) : undefined;
  if (older) {
    const parent = parentOf(older.id);
    if (parent) {
      parent.children = parent.children!.map(id => id === older.id ? view.id : id);
      return { rootId, nodes: [...nodes.filter(n => n.id !== older.id), view] };
    }
  }
  // The person chose the group: it goes there as the last tab.
  if (into && current?.rootId && nodes.length) return addInto({ rootId, nodes: nodes as never }, view as never, into, id => `${id}-${crypto.randomUUID().slice(0, 8)}`) as never;
  let root = byId(rootId);
  if (!root) { root = { id: rootId, kind: 'group', children: [] }; nodes.push(root); }
  // Code joins code and data and figures join data: first the group the Agent's work made for
  // that side, wherever it now is; then a group of tabs already holding that side's views; an
  // empty workspace takes the view in its one group. Otherwise the side gets a group of its
  // own at its edge, code on the left and data on the right of what is there.
  const counts = new Map<Node, number>();
  for (const n of nodes) if (sideOf(n) === side) { const holder = parentOf(n.id); if (isTabs(holder)) counts.set(holder!, (counts.get(holder!) ?? 0) + 1); }
  let target = nodes.find(n => n.id === agentGroup + side && n.kind === 'group')
    ?? [...counts].sort((a, b) => b[1] - a[1])[0]?.[0]
    ?? (!root.children?.length ? root : undefined);
  if (!target) {
    target = { id: agentGroup + side, kind: 'group', children: [] };
    nodes.push(target);
    // What an explorer or a list of files opens goes beside it: the first script or note takes
    // the pane to its right, wherever the explorer's pane is on the page. When the explorer sits
    // inside a vertical sidebar column (e.g. Files stacked above Variables), climb out of that
    // vertical stack so the document opens as a full-height column beside the sidebar instead of
    // cramming a nested horizontal split into the narrow sidebar column.
    const browser = nodes.find(isBrowser), holder = browser && parentOf(browser.id);
    const browses = (n: Node | undefined) => !!n && isTabs(n) && !!n.children?.length && n.children.every(child => { const v = byId(child); return !!v && isBrowser(v); });
    const containsBrowser = (n: Node | undefined): boolean => !!n && (browses(n) || (n.kind === 'group' && !!n.children?.some(c => { const ch = byId(c); return !!ch && (ch.id === holder?.id || containsBrowser(ch)); })));
    const split = () => { let id = 'split', n = 1; while (byId(id)) id = 'split-' + ++n; return id; };
    if (side === 'code' && holder && isTabs(holder)) {
      let branch: Node = holder;
      let ancestor = parentOf(holder.id);
      while (ancestor?.presentation?.mode === 'split' && ancestor.presentation.axis !== 'horizontal') {
        branch = ancestor;
        ancestor = parentOf(ancestor.id);
      }
      if (ancestor?.presentation?.mode === 'split' && ancestor.presentation.axis === 'horizontal') {
        const weights = ancestor.presentation.weights?.length === ancestor.children!.length ? [...ancestor.presentation.weights] : ancestor.children!.map(() => 1);
        const index = ancestor.children!.indexOf(branch.id) + 1;
        const others = weights.filter((_, i) => i !== index - 1 && !containsBrowser(byId(ancestor.children![i]!)));
        ancestor.children!.splice(index, 0, target.id);
        weights.splice(index, 0, others.length ? others.reduce((x, y) => x + y, 0) / others.length : weights[index - 1]! * 2);
        ancestor.presentation = { ...ancestor.presentation, weights };
      } else {
        const id = split();
        nodes.push({ id, kind: 'group', children: [branch.id, target.id], presentation: { mode: 'split', axis: 'horizontal', weights: [0.24, 0.76] } });
        if (ancestor) ancestor.children = ancestor.children!.map(child => child === branch.id ? id : child); else rootId = id;
      }
    } else if (root.presentation?.mode === 'split' && root.presentation.axis === 'horizontal') {
      const weights = root.presentation.weights?.length === root.children!.length ? [...root.presentation.weights] : root.children!.map(() => 1);
      const index = side === 'code' ? 0 : root.children!.length;
      // The new pane takes the room of an average working pane, not of the narrow explorer.
      const working = weights.filter((_, i) => !browses(byId(root.children![i]!)));
      root.children!.splice(index, 0, target.id);
      weights.splice(index, 0, (working.length ? working : weights).reduce((x, y) => x + y, 0) / (working.length || weights.length));
      root.presentation = { ...root.presentation, weights };
    } else {
      const id = split(), beside = browses(root);
      const children = side === 'code' && !beside ? [target.id, rootId] : [rootId, target.id];
      nodes.push({ id, kind: 'group', children, presentation: { mode: 'split', axis: 'horizontal', weights: beside ? [0.24, 0.76] : [1, 1] } });
      rootId = id;
    }
  }
  target.children = [...(target.children ?? []), view.id];
  nodes.push(view);
  if (target.id.startsWith(agentGroup)) while (target.children.length > canvasLimits.maxViewsPerSide) {
    const dropped = target.children.shift()!;
    const index = nodes.findIndex(n => n.id === dropped);
    if (index >= 0) nodes.splice(index, 1);
  }
  return { rootId, nodes };
}

// Writes to one workspace go one at a time, each against the version the last one left.
const queues = new Map<string, Promise<unknown>>();
export interface FilePlacement { compositionId: string; viewId: string; existing: boolean }
// This explicit comparison starts in a new workspace. A concurrent first view
// wins the version check. Never replace someone's arrangement on a stale retry.
export async function openReportPair(client: BrowserClient, snapshot: WorkspaceSnapshot, compositionId: string, report: string, source: string) {
  const left = await viewFor(client, snapshot, report), right = await viewFor(client, snapshot, source);
  if (!left || !right || left.node.id === right.node.id) throw new Error(uiText("Open each file separately to inspect it."));
  const nodes: Node[] = [
    { kind: 'group', id: 'pair', children: ['report', 'source'], presentation: { mode: 'split', axis: 'horizontal', weights: [1, 1] } },
    { kind: 'group', id: 'report', children: [left.node.id] },
    { kind: 'group', id: 'source', children: [right.node.id] },
    left.node, right.node,
  ];
  await client.call('composition.apply', { projectId: snapshot.project.id, compositionId, expectedVersion: 0,
    changeId: 'read-' + crypto.randomUUID(), operations: [{ op: 'replace', rootId: 'pair', nodes }] } as never);
  return left.node.id;
}

export function openInWorkspace(client: BrowserClient, snapshot: WorkspaceSnapshot, compositionId: string, target: string | ResourceTarget | ServerFileTarget, into?: string): Promise<FilePlacement | null> {
  const key = snapshot.project.id + '/' + compositionId;
  const run = (queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const made = await viewFor(client, snapshot, target);
    if (!made) return null;
    const projectId = snapshot.project.id;
    for (let attempt = 0; ; attempt++) {
      const absent = attempt === 0 && !snapshot.compositions.some(c => c.compositionId === compositionId);
      const current = absent ? null : await client.call('composition.read', { projectId, compositionId }).catch(error => {
        if (error instanceof BrowserApiError && error.error.kind === 'not_found') return null;
        throw error;
      }) as { version: number; rootId?: string; nodes?: unknown[] } | null;
      const next = placed(current, made.node, made.side, into);
      if (!next) return { compositionId, viewId: made.node.id, existing: true };
      try {
        await client.call('composition.apply', { projectId, compositionId, expectedVersion: current?.version ?? 0, changeId: 'open-' + crypto.randomUUID(), operations: [{ op: 'replace', rootId: next.rootId, nodes: next.nodes }] } as never);
        return { compositionId, viewId: made.node.id, existing: false };
      } catch (error) {
        // Another tab moved the layout first: place the view again on what it wrote.
        if (attempt === 0 && error instanceof BrowserApiError && error.error.kind === 'stale') continue;
        throw error;
      }
    }
  });
  queues.set(key, run);
  return run;
}

// A standalone HTML plugin has no scientific resource binding. It still joins the same saved
// composition tree, with its package digest in props so an update cannot silently change a view.
export function openExtensionInWorkspace(client: BrowserClient, snapshot: WorkspaceSnapshot, compositionId: string, plugin: InstalledExtension, entryId: string, into?: string): Promise<{ compositionId: string; viewId: string }> {
  const key = snapshot.project.id + '/' + compositionId + '/extension/' + plugin.id + '/' + entryId;
  const run = (queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const entry = plugin.manifest.views.find(view => view.id === entryId);
    if (!entry) throw new Error(uiText("The plugin view entry is no longer installed."));
    const node = runtimeExtensionView({ pluginId: plugin.id, expectedDigest: plugin.digest, entryId, title: entry.title }, `extension-${plugin.id}-${entryId}`) as unknown as Node;
    for (let attempt = 0; ; attempt++) {
      const current = await client.call('composition.read', { projectId: snapshot.project.id, compositionId }).catch(error => {
        if (error instanceof BrowserApiError && error.error.kind === 'not_found') return null;
        throw error;
      }) as { version: number; rootId?: string; nodes?: unknown[]; deleted?: boolean } | null;
      const existing = (current?.nodes as Node[] | undefined)?.find(value => value.id === node.id
        || value.kind === 'view' && value.component === node.component && (value.props as Record<string, unknown> | undefined)?.pluginId === plugin.id && (value.props as Record<string, unknown> | undefined)?.entryId === entryId);
      if (existing) {
        const existingProps = existing.props as Record<string, unknown> | undefined, nextProps = node.props as Record<string, unknown>;
        const same = existing.component === node.component && existing.version === node.version
          && existingProps?.pluginId === nextProps.pluginId && existingProps?.entryId === nextProps.entryId
          && existingProps?.expectedDigest === nextProps.expectedDigest && JSON.stringify(existing.bindings) === JSON.stringify(node.bindings);
        if (same) return { compositionId, viewId: existing.id };
        try {
          await client.call('composition.apply', { projectId: snapshot.project.id, compositionId, expectedVersion: current?.version ?? 0, changeId: 'reopen-extension-' + crypto.randomUUID(), operations: [{ op: 'props', id: existing.id, props: node.props }] } as never);
          return { compositionId, viewId: existing.id };
        } catch (error) {
          if (attempt === 0 && error instanceof BrowserApiError && error.error.kind === 'stale') continue;
          throw error;
        }
      }
      const next = placed(current?.rootId && current.nodes?.length ? { rootId: current.rootId, nodes: current.nodes as Node[] } : null, node, 'data', into);
      if (!next) return { compositionId, viewId: node.id };
      try {
        await client.call('composition.apply', { projectId: snapshot.project.id, compositionId, expectedVersion: current?.version ?? 0, changeId: 'open-extension-' + crypto.randomUUID(), operations: [{ op: 'replace', rootId: next.rootId, nodes: next.nodes }] } as never);
        return { compositionId, viewId: node.id };
      } catch (error) {
        if (attempt === 0 && error instanceof BrowserApiError && error.error.kind === 'stale') continue;
        throw error;
      }
    }
  });
  queues.set(key, run);
  return run;
}
