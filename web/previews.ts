import { uiText } from './i18n/messages.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { canCapture } from './canvas.js';
import { size } from './project-files.js';
import { capturable } from './sources.js';

// A file as it is now: its path in the project, and the size and time that tell a new version;
// or a registered result, read as exactly its version.
export type TableSort = { column: string; direction: 'asc' | 'desc' };
export interface TableFocusSpec { focusColumns?: readonly string[] | null; sort?: TableSort | null }
export interface PreviewFile extends TableFocusSpec { path: string; bytes?: number | null; modifiedAt?: string | null; resource?: { id: string; version: string; kind: string } }
export interface TablePreviewMeta { focusActive?: boolean; missingColumns?: string[]; fallbackToAll?: boolean; sort?: TableSort | null }
// Graph cards and the Overview preview a table's first rows and a figure's pixels. The protected resource is the
// service and the browser: at most this many previews per page, read one or two at a time,
// each figure within this many bytes; past a limit the card simply has no preview.
export const previewLimits = { files: 64, concurrent: 6, figureBytes: 4 * 1024 * 1024, rows: 6, columns: 4 };

// A table's first rows or a figure's pixels for a card, read once per file version.
// An image names the SHA-256 of its bytes (a Files version is that digest), so a page can ask
// whether a cell saved it as a figure.
export type Preview = ({ kind: 'table'; columns: string[]; rows: Array<Record<string, unknown>>; total: number; width: number } & TablePreviewMeta) | { kind: 'image'; url: string; sha256?: string } | { kind: 'none'; note: string };
const previews = new Map<string, Promise<Preview>>();
const tableFocus = new Map<string, TableFocusSpec>();
const refOf = (r: { id: string; version: string }) => ({ id: r.id, version: r.version });
const blobUrl = (b: Uint8Array, type: string) => URL.createObjectURL(new Blob([b as BlobPart], { type }));
export function setTableFocusView(projectId: string, target: { resourceId?: string; path?: string | null }, spec: TableFocusSpec | null) {
  for (const id of [target.resourceId, target.path]) if (id) {
    const k = projectId + ':' + id;
    tableFocus.delete(k);
    if (spec) tableFocus.set(k, spec);
    if (tableFocus.size > previewLimits.files) tableFocus.delete(tableFocus.keys().next().value!);
  }
}
export function getTableFocusView(snapshot: Pick<WorkspaceSnapshot, 'project' | 'compositions' | 'resources'>, file: PreviewFile): { focusColumns?: string[]; sort?: TableSort } {
  const pid = snapshot.project.id, rid = file.resource?.id;
  const src: Record<string, unknown> | TableFocusSpec | undefined = (rid && tableFocus.get(pid + ':' + rid)) || tableFocus.get(pid + ':' + file.path)
    || snapshot.compositions?.flatMap(c => c.views).find(v => {
      const id = v.component === 'rho.table' && (v.bindings?.data as { id?: string } | undefined)?.id;
      return id && (id === rid || snapshot.resources?.some(r => r.id === id && ((r.provenance as { originalPath?: string } | undefined)?.originalPath ?? r.path) === file.path));
    })?.props;
  const rawF = file.focusColumns === undefined ? src?.focusColumns : file.focusColumns;
  const rawS = (file.sort === undefined ? src?.sort : file.sort) as TableSort | null | undefined;
  const fc = Array.isArray(rawF) ? [...new Set(rawF.map(x => typeof x === 'string' ? x.trim() : '').filter(Boolean))] : [];
  const out: { focusColumns?: string[]; sort?: TableSort } = {};
  if (fc.length) out.focusColumns = fc;
  if (rawS?.column && (rawS.direction === 'asc' || rawS.direction === 'desc')) out.sort = rawS;
  return out;
}
async function fetchTable(client: BrowserClient, projectId: string, resource: { id: string; version: string }, limit: number, maxCols: number, focus: { focusColumns?: string[]; sort?: TableSort }): Promise<TablePage> {
  const run = (sort?: TableSort) => client.call('data.page', { projectId, resource, offset: 0, limit, ...(sort ? { sort } : {}) } as never) as Promise<{ columns: Array<{ name: string }>; rows: Array<Record<string, unknown>>; total: number }>;
  let page: { columns: Array<{ name: string }>; rows: Array<Record<string, unknown>>; total: number }, sort = focus.sort as TableSort | null | undefined;
  try { page = await run(focus.sort); } catch (e) { if (!focus.sort) throw e; sort = null; page = await run(); }
  const all = page.columns.map(c => c.name), hit: string[] = [], miss: string[] = [];
  for (const c of focus.focusColumns ?? []) (all.includes(c) ? hit : miss).push(c);
  const out: TablePage = { columns: (hit.length ? hit : all).slice(0, maxCols), rows: page.rows, total: page.total, width: all.length };
  if (focus.focusColumns?.length) { out.focusActive = !!hit.length; if (miss.length) out.missingColumns = miss; if (!hit.length) out.fallbackToAll = true; }
  if (sort !== undefined) out.sort = sort && all.includes(sort.column) ? sort : null;
  return out;
}
let active = 0;
const waiting: Array<() => void> = [];
async function slot<T>(run: () => Promise<T>) {
  if (active >= previewLimits.concurrent) await new Promise<void>(resolve => waiting.push(resolve));
  active++;
  try { return await run(); } finally { active--; waiting.shift()?.(); }
}
const imageTypes: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml' };
const imgType = (path: string) => imageTypes[path.split('.').at(-1)!.toLowerCase()];
// The note for a file that no preview can be read from: a script or a document, or one the capture refuses.
const unreadable = (): Preview => ({ kind: 'none', note: uiText("Rho couldn't render a preview") });
const readKey = (snapshot: WorkspaceSnapshot, file: PreviewFile, what: string, focus?: TableFocusSpec) =>
  what + ':' + snapshot.project.id + ':' + file.path + ':' + (file.resource ? file.resource.id + '@' + file.resource.version : file.bytes + ':' + file.modifiedAt)
  + (focus ? ':' + JSON.stringify(focus) : '');
export function readPreview(client: BrowserClient, snapshot: WorkspaceSnapshot, node: PreviewFile): Promise<Preview> {
  const focus = getTableFocusView(snapshot, node);
  const key = readKey(snapshot, node, 'p', focus);
  const known = previews.get(key);
  if (known) { previews.delete(key); previews.set(key, known); return known; }
  if (!node.resource) {
    if (!canCapture(snapshot)) return Promise.resolve({ kind: 'none', note: uiText("No preview in this build") });
    // Activity capture opens only the kinds `capturable` names; asking for any other file is a request the server refuses.
    if (!capturable(node.path)) return Promise.resolve(unreadable());
  }
  if (previews.size >= previewLimits.files) {
    const oldest = previews.keys().next().value!, dropped = previews.get(oldest);
    previews.delete(oldest);
    void dropped?.then(v => { if (v.kind === 'image') URL.revokeObjectURL(v.url); });
  }
  const made = slot(async (): Promise<Preview> => {
    const projectId = snapshot.project.id, resource = await exactRef(client, snapshot, node), ref = refOf(resource);
    if (resource.kind === 'table') {
      return { kind: 'table', ...await fetchTable(client, projectId, ref, previewLimits.rows, previewLimits.columns, focus) };
    }
    // File registrations (including managed CSV outputs) do not acquire
    // table semantics or an image MIME type by appearing on a result card.
    const type = imgType(node.path);
    if (!type) return { kind: 'none', note: uiText("File preview unavailable") };
    if ((node.bytes ?? 0) > previewLimits.figureBytes) return { kind: 'none', note: size(node.bytes ?? 0) + (" " + uiText("· select it to see it")) };
    return { kind: 'image', url: blobUrl(await readBytes(client, projectId, ref, previewLimits.figureBytes), type), ...(/^[a-f0-9]{64}$/.test(resource.version) ? { sha256: resource.version } : {}) };
  }).catch(unreadable);
  previews.set(key, made);
  return made;
}
// The answer board reads more of a table than a card does, and a script's text for its outline.
// Same protected resources as previews: at most this many rows, columns and bytes per item,
// each read once per exact version.
export const boardReadLimits = { rows: 12, columns: 8, textBytes: 256 * 1024 };
export type TablePage = { columns: string[]; rows: Array<Record<string, unknown>>; total: number; width: number } & TablePreviewMeta;
const reads = new Map<string, Promise<unknown>>();
async function exactRef(client: BrowserClient, snapshot: WorkspaceSnapshot, file: PreviewFile) {
  return file.resource ?? await client.call('agent.activity.capture', { projectId: snapshot.project.id, path: file.path });
}
function cachedRead<T>(key: string, run: () => Promise<T | null>): Promise<T | null> {
  if (!reads.has(key)) {
    if (reads.size >= previewLimits.files) reads.delete(reads.keys().next().value!);
    reads.set(key, slot(run).catch(() => null));
  }
  return reads.get(key) as Promise<T | null>;
}
export function readTable(client: BrowserClient, snapshot: WorkspaceSnapshot, file: PreviewFile, rows = boardReadLimits.rows): Promise<TablePage | null> {
  const focus = getTableFocusView(snapshot, file);
  return cachedRead(readKey(snapshot, file, 'table' + rows, focus), async () => {
    const resource = await exactRef(client, snapshot, file);
    return resource.kind !== 'table' ? null : fetchTable(client, snapshot.project.id, refOf(resource), Math.min(rows, boardReadLimits.rows), boardReadLimits.columns, focus);
  });
}
export function readText(client: BrowserClient, snapshot: WorkspaceSnapshot, file: PreviewFile): Promise<{ text: string; cut: boolean } | null> {
  return cachedRead(readKey(snapshot, file, 'text'), async () => {
    const resource = await exactRef(client, snapshot, file);
    const bytes = await readBytes(client, snapshot.project.id, refOf(resource), boardReadLimits.textBytes);
    const cut = bytes.length > boardReadLimits.textBytes;
    return { text: new TextDecoder().decode(cut ? bytes.slice(0, boardReadLimits.textBytes) : bytes), cut };
  });
}
// A resource's bytes, read page by page and stopped once past maxBytes.
export async function readBytes(client: BrowserClient, projectId: string, resource: { id: string; version: string }, maxBytes: number) {
  let offset = 0, data = '', snapshotCursor: string | undefined = 'start';
  for (;;) {
    const page: RhoOutput<'resource.read'> = await client.call('resource.read', { projectId, resource, offset, snapshotCursor });
    snapshotCursor = page.nextSnapshotCursor;
    data += atob(page.data);
    if (!page.more || data.length > maxBytes) break;
    offset = page.nextOffset;
  }
  return Uint8Array.from(data, c => c.charCodeAt(0));
}
function once<T>(map: Map<string, Promise<T | null>>, limit: number, key: string, run: () => Promise<T | null>): Promise<T | null> {
  const known = map.get(key);
  if (known) return known;
  if (map.size >= limit) return Promise.resolve(null);
  const made = slot(run);
  map.set(key, made);
  made.catch(() => map.delete(key));
  return made;
}

// A project file a page names (a stylesheet, a script, a font), as its current bytes, read once
// per file version as a file snapshot. The protected resource is the service: at most this many
// files are kept per tab, each within the page's own limit; past either the page shows without it.
export const fileLimits = { files: 256 };
const fileReads = new Map<string, Promise<Uint8Array | null>>();
export function readFile(client: BrowserClient, snapshot: WorkspaceSnapshot, file: PreviewFile, maxBytes: number): Promise<Uint8Array | null> {
  const ok = (m: string) => snapshot.catalog.operations.some(o => o.method === m && o.authorized && o.state === 'available');
  if (!ok('resource.capture') || !ok('resource.read') || (file.bytes ?? 0) > maxBytes) return Promise.resolve(null);
  const projectId = snapshot.project.id;
  return once(fileReads, fileLimits.files, readKey(snapshot, file, 'f'), async () => {
    const r = await client.call('resource.capture', { projectId, path: file.path, declaration: { path: file.path, kind: 'file', format: { mimeType: 'application/octet-stream' } } } as never) as { id: string; version: string };
    const b = await readBytes(client, projectId, refOf(r), maxBytes);
    return b.length > maxBytes ? null : b;
  });
}

// Images a rendered document shows, each as its current bytes, read once per file version.
// The protected resources are the service and the tab: at most this many images per page,
// each within this many bytes; past either the document shows the image's description.
export const imageLimits = { images: 64, bytes: 8 * 1024 * 1024 };
const images = new Map<string, Promise<string | null>>();
export function readImage(client: BrowserClient, snapshot: WorkspaceSnapshot, file: PreviewFile): Promise<string | null> {
  const type = imgType(file.path);
  if (!type || !canCapture(snapshot) || (file.bytes ?? 0) > imageLimits.bytes) return Promise.resolve(null);
  const projectId = snapshot.project.id;
  return once(images, imageLimits.images, readKey(snapshot, file, 'i'), async () => {
    const r = await client.call('agent.activity.capture', { projectId, path: file.path });
    const b = await readBytes(client, projectId, refOf(r), imageLimits.bytes);
    return b.length > imageLimits.bytes ? null : blobUrl(b, type);
  });
}
