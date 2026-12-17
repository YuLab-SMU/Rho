import { useEffect, useRef, useState } from 'react';
import type { BrowserClient } from '../src/browser.js';
import type { Entry } from './project.js';

// What a project holds, by the kind of file a person looks for. Kinds come from the file
// name only; nothing is opened or parsed to decide them.
export type SourceKind = 'data' | 'code' | 'figures' | 'notes' | 'results';
const kinds: Record<Exclude<SourceKind, 'results'>, string[]> = {
  data: ['csv', 'tsv', 'tab', 'xlsx', 'xls', 'json', 'parquet', 'feather', 'arrow', 'rds', 'rda', 'rdata', 'h5', 'h5ad', 'hdf5', 'loom', 'mtx', 'sav', 'dta', 'sas7bdat', 'fasta', 'fa', 'fastq', 'fq', 'bam', 'sam', 'vcf', 'bed', 'gtf', 'gff', 'gff3', 'nwk', 'tre', 'newick'],
  code: ['r', 'rmd', 'qmd', 'py', 'ipynb', 'sh', 'bash', 'zsh', 'jl', 'sql', 'js', 'mjs', 'ts', 'stan', 'smk', 'nf', 'wdl', 'cpp', 'c', 'h', 'rs', 'go', 'java', 'pl', 'awk', 'sas', 'do', 'm'],
  figures: ['png', 'jpg', 'jpeg', 'svg', 'pdf', 'gif', 'tif', 'tiff', 'webp', 'eps'],
  notes: ['md', 'markdown', 'txt', 'rst', 'org', 'tex', 'bib', 'docx', 'html'],
};
const byExtension = new Map(Object.entries(kinds).flatMap(([kind, list]) => list.map(ext => [ext, kind as SourceKind])));
// Tables and figures kept in an output folder are results of the work, not its inputs.
const outputs = new Set(['results', 'result', 'output', 'outputs', 'out', 'figures', 'figs', 'plots', 'reports']);
export function kindOf(path: string): SourceKind | null {
  const segments = path.split('/'), parts = segments.at(-1)!.toLowerCase().split('.');
  if (parts.length > 2 && ['gz', 'bz2', 'xz', 'zst'].includes(parts.at(-1)!)) parts.pop();
  const kind = parts.length > 1 ? byExtension.get(parts.at(-1)!) ?? null : null;
  return kind === 'data' && segments.slice(0, -1).some(part => outputs.has(part.toLowerCase())) ? 'results' : kind;
}
// Files the canvas can show in their own owner view; anything else that is text opens as a document.
export const capturable = (path: string) => /\.(csv|png|jpe?g|svg|pdf)$/i.test(path);

export interface ProjectFile extends Entry { category: SourceKind | null }
export interface ProjectFiles { files: ProjectFile[]; truncated: boolean; reading: boolean; problem: string; readAt: number; refresh(): void }

// Folders that hold installed tools or caches rather than the work itself.
const skipped = new Set(['node_modules', 'renv', 'packrat', '__pycache__', 'venv', '.venv', 'site-library', '.ipynb_checkpoints', '.Rproj.user', '.snakemake', '.nextflow']);
// The protected resource is the local service: a walk reads at most this many folders,
// this deep, and keeps this many files. Past a limit the counts say they are partial.
export const walkLimits = { maxFolders: 48, maxDepth: 5, maxFiles: 4000 };

async function walk(client: BrowserClient, projectId: string, signal: AbortSignal) {
  const files: ProjectFile[] = [];
  const queue: Array<{ path: string; depth: number }> = [{ path: '', depth: 0 }];
  const visitedFolders = new Set<string>(['']);
  const seenFiles = new Set<string>();
  let folders = 0, truncated = false;
  while (queue.length) {
    if (signal.aborted) throw new DOMException('aborted', 'AbortError');
    if (folders >= walkLimits.maxFolders) { truncated = true; break; }
    const next = queue.shift()!;
    folders++;
    const listing = await client.call('project.entries', { projectId, ...(next.path ? { path: next.path } : {}) }, signal);
    if (listing.truncated) truncated = true;
    for (const entry of listing.entries) {
      if (entry.hidden) continue;
      if (entry.kind === 'folder') {
        if (skipped.has(entry.name)) continue;
        if (visitedFolders.has(entry.path)) continue;
        if (next.depth + 1 > walkLimits.maxDepth) { truncated = true; continue; }
        visitedFolders.add(entry.path);
        queue.push({ path: entry.path, depth: next.depth + 1 });
      } else {
        if (seenFiles.has(entry.path)) continue;
        if (files.length >= walkLimits.maxFiles) { truncated = true; break; }
        seenFiles.add(entry.path);
        files.push({ ...entry, category: kindOf(entry.path) });
      }
    }
  }
  return { files, truncated };
}

// One bounded walk when the project opens, and again after its records change, no more
// often than every few seconds. A failed walk keeps the last result and says so.
export function useProjectFiles(client: BrowserClient, projectId: string | undefined, cursor: number | undefined): ProjectFiles {
  const [state, setState] = useState<Omit<ProjectFiles, 'refresh'>>({ files: [], truncated: false, reading: false, problem: '', readAt: 0 });
  const [request, setRequest] = useState(0);
  const last = useRef(0), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const truncatedRef = useRef(false);
  const [due, setDue] = useState(0);
  useEffect(() => {
    truncatedRef.current = false;
    setState({ files: [], truncated: false, reading: false, problem: '', readAt: 0 });
    last.current = 0;
  }, [projectId]);
  // Changes arrive several times a second while an Agent works; the walk follows at most every 5 s.
  // Once a large project hits walk limits (`truncated: true`), skip automatic cursor-driven re-walks
  // so 50k+ directories do not burn disk I/O every 5 s; explicit `refresh()` still re-walks on demand.
  useEffect(() => {
    if (!projectId) return;
    if (truncatedRef.current && last.current > 0) return;
    const wait = Math.max(0, last.current + 5000 - Date.now());
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setDue(d => d + 1), wait);
    return () => clearTimeout(timer.current);
  }, [projectId, cursor, request]);
  useEffect(() => {
    if (!projectId || !due) return;
    const abort = new AbortController();
    last.current = Date.now();
    setState(s => ({ ...s, reading: true }));
    walk(client, projectId, abort.signal).then(
      result => {
        truncatedRef.current = result.truncated;
        setState({ ...result, reading: false, problem: '', readAt: Date.now() });
      },
      error => { if (!abort.signal.aborted) setState(s => ({ ...s, reading: false, problem: error instanceof Error ? error.message : 'The project folder could not be read.' })); });
    return () => abort.abort();
  }, [client, projectId, due]);
  return { ...state, refresh: () => { last.current = 0; setRequest(r => r + 1); } };
}

// The kinds the sidebar lists, and the files of one kind in the order every place shows
// them. Manuscript is an explicit project selection, not an extension-based guess.
export type SourceRow = 'data' | 'code' | 'results' | 'notes' | 'workflows' | 'reports' | 'references' | 'environment' | 'manuscript';
export const baseRows: SourceRow[] = ['data', 'code', 'results', 'notes', 'manuscript'];
export const sourceRowOrder: SourceRow[] = ['data', 'code', 'workflows', 'results', 'reports', 'manuscript', 'notes', 'references', 'environment'];
const environmentNames = new Set(['renv.lock', 'description', 'environment.yml', 'environment.yaml', 'pyproject.toml', 'setup.py', 'setup.cfg', 'pipfile', 'pipfile.lock', 'poetry.lock', 'uv.lock', 'conda-lock.yml', 'dockerfile', 'containerfile', 'apptainer.def', 'singularity.def', 'install.r', 'project.toml', 'manifest.toml']);
const workflowNames = new Set(['snakefile', 'makefile', 'gnumakefile', 'justfile', '_targets.r', 'nextflow.config', 'dvc.yaml']);
const referenceFolders = new Set(['refs', 'references', 'literature', 'papers', 'reading', 'bibliography']);
const stem = (path: string) => path.toLowerCase().replace(/\.[^./]+$/, '');
// A report's source, by its path without extension, so its rendered page joins it.
export const literateSources = (files: Array<{ path: string }>) => new Set(files.filter(f => /\.(rmd|qmd|rnw)$/i.test(f.path)).map(f => stem(f.path)));
// The folders that hold an HTML page, so the libraries a saved widget keeps beside it join it.
export const pageFolders = (files: Array<{ path: string }>) => new Set(files.filter(f => /\.html?$/i.test(f.path)).map(f => f.path.toLowerCase().split('/').slice(0, -1).join('/')));
const library = /^[a-z][\w.]*(-[a-z][\w.]*)*-\d+(\.\d+)+$/, libraries = /^(lib|libs|site_libs|.+_files)$/;
export function rowOf(file: { path: string; category: SourceKind | null }, literate: Set<string>, pages: Set<string> = new Set()): SourceRow | null {
  const segments = file.path.toLowerCase().split('/'), name = segments.at(-1)!, ext = name.includes('.') ? name.split('.').at(-1)! : '';
  // Capture exports written under exports/captures/ stay accessible in Files, without cluttering Data or Results.
  if (segments[0] === 'exports' && segments[1] === 'captures') return null;
  // What rendering a report wrote beside it (report_files/: its scripts, styles and figures) is
  // part of that report, not something a person looks for; so are the versioned libraries a
  // saved page keeps in a folder beside it (lib/jquery-3.5.1/).
  if (segments.slice(0, -1).some((folder, i) => folder.endsWith('_files') && literate.has([...segments.slice(0, i), folder.slice(0, -'_files'.length)].join('/')))) return null;
  if (segments.slice(0, -1).some((folder, i) => i > 0 && library.test(folder) && libraries.test(segments[i - 1]!) && pages.has(segments.slice(0, i - 1).join('/')))) return null;
  if (environmentNames.has(name) || /^requirements([-_.][^/]*)?\.txt$/.test(name) || ext === 'rproj') return 'environment';
  if (workflowNames.has(name) || ['smk', 'nf', 'wdl', 'cwl'].includes(ext)) return 'workflows';
  if (['rmd', 'qmd', 'rnw'].includes(ext) || (['html', 'pdf', 'docx'].includes(ext) && literate.has(stem(file.path)))) return 'reports';
  if (['bib', 'ris', 'nbib', 'enw'].includes(ext) || (ext === 'pdf' && segments.slice(0, -1).some(folder => referenceFolders.has(folder)))) return 'references';
  return file.category === 'figures' || file.category === 'results' ? 'results' : file.category;
}
export interface ResourceRef { id: string; version: string; kind: string; path: string }
export interface SourceItem { key: string; path: string; name: string; folder: string; bytes: number | null; category: SourceKind | null; resource?: ResourceRef }
interface ResourceLike { id: string; version: string; kind: string; path: string; bytes?: number; provenance?: unknown }
interface ProjectLike { root: string; name?: string; sources?: Array<{ id: string; name: string }> }
const lastSegment = (value: string) => value.split('/').filter(Boolean).at(-1) ?? value;
// A folder as the person named it: a source folder by its own name, the project root by the project's.
export function folderName(path: string, project: ProjectLike) {
  const parts = path.split('/'); parts.pop();
  if (!parts.length) return project.name ?? lastSegment(project.root);
  const source = parts[0].startsWith('@') ? project.sources?.find(entry => '@' + entry.id === parts[0]) : undefined;
  return [source ? source.name : parts[0], ...parts.slice(1)].join('/');
}
export const isResult = (resource: ResourceLike) => !['current-filesystem-observation','captured-observation'].includes((resource.provenance as { source?: string } | undefined)?.source ?? '');
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export interface ManuscriptStatus {
  version: number; path: string | null; updatedAt: string | null;
  file: { status: 'unselected' | 'available' | 'missing' | 'unavailable'; bytes: number; modifiedAt: string | null; documentId: string | null; dirty: boolean; documentVersion: number | null; revision: number | null };
  problem: string;
}
const emptyManuscript: ManuscriptStatus = { version: 0, path: null, updatedAt: null, file: { status: 'unselected', bytes: 0, modifiedAt: null, documentId: null, dirty: false, documentVersion: null, revision: null }, problem: '' };
export function useProjectManuscript(client: BrowserClient, projectId: string | undefined, active: boolean) {
  const [state, setState] = useState<ManuscriptStatus>(emptyManuscript);
  useEffect(() => { setState(emptyManuscript); }, [projectId]);
  useEffect(() => {
    let live = true, busy = false;
    if (!projectId) { setState(emptyManuscript); return; }
    const load = async () => {
      if (busy) return;
      busy = true;
      try {
        const next = await client.call('project.manuscript.read', { projectId });
        if (live) setState(previous => next.version < previous.version ? previous : { ...emptyManuscript, ...next, problem: '' });
      } catch (error) {
        if (live) setState(previous => ({ ...previous, problem: error instanceof Error ? error.message : 'The manuscript status could not be refreshed.' }));
      } finally { busy = false; }
    };
    void load();
    const timer = active ? setInterval(() => { void load(); }, 3000) : undefined;
    return () => { live = false; if (timer) clearInterval(timer); };
  }, [client, projectId, active]);
  const refresh = async () => {
    if (!projectId) return;
    const next = await client.call('project.manuscript.read', { projectId });
    setState({ ...emptyManuscript, ...next, problem: '' });
  };
  const setPath = async (path: string | null) => {
    if (!projectId) throw new Error('Open a project before selecting its final manuscript.');
    const key = 'rho.project.manuscript.pending:' + projectId;
    let request: { path: string | null; expectedVersion: number; changeId: string } | null = null;
    try { request = JSON.parse(sessionStorage.getItem(key) ?? 'null'); } catch { request = null; }
    if (!request || request.path !== path || request.expectedVersion !== state.version) {
      request = { path, expectedVersion: state.version, changeId: 'manuscript-' + crypto.randomUUID() };
      try { sessionStorage.setItem(key, JSON.stringify(request)); } catch {}
    }
    const result = await client.call('project.manuscript.set', { projectId, ...request });
    try { sessionStorage.removeItem(key); } catch {}
    setState(previous => ({ ...previous, version: result.version, path: result.path, updatedAt: new Date().toISOString(), problem: '' }));
    await refresh();
  };
  return { ...state, refresh, setPath };
}
// Of several versions of one result, the one its latest run made, as the Results list orders them.
export function sourceItems(row: SourceRow, files: ProjectFile[], resources: ResourceLike[], project: ProjectLike, runs: Array<{ operationId: string; acceptedAt: string }> = [], manuscriptPath: string | null = null): SourceItem[] {
  const items = new Map<string, SourceItem>();
  if (row === 'manuscript') {
    if (!manuscriptPath) return [];
    const file = files.find(item => item.path === manuscriptPath);
    const path = manuscriptPath;
    return [{ key: 'manuscript:' + path, path, name: file?.name ?? lastSegment(path), folder: folderName(path, project), bytes: file?.bytes ?? null, category: file?.category ?? null }];
  }
  const accepted = new Map(runs.map(run => [run.operationId, run.acceptedAt]));
  const at = (resource: ResourceLike) => accepted.get(String((resource.provenance as { operationId?: unknown } | undefined)?.operationId ?? '')) ?? '';
  const newest = new Map<string, ResourceLike>();
  if (row === 'results') for (const resource of resources) {
    const kept = newest.get(resource.path);
    if (isResult(resource) && (!kept || at(resource).localeCompare(at(kept)) > 0 || (at(resource) === at(kept) && resource.version.localeCompare(kept.version) > 0))) newest.set(resource.path, resource);
  }
  for (const resource of newest.values()) items.set(resource.path, {
    key: 'result:' + resource.path, path: resource.path, name: lastSegment(resource.path), folder: folderName(resource.path, project), bytes: resource.bytes ?? null,
    category: resource.kind === 'media' ? 'figures' : 'results', resource: { id: resource.id, version: resource.version, kind: resource.kind, path: resource.path } });
  const literate = literateSources(files), pages = pageFolders(files);
  for (const file of files) {
    const match = rowOf(file, literate, pages) === row;
    if (match && !items.has(file.path)) items.set(file.path, { key: 'file:' + file.path, path: file.path, name: file.name, folder: folderName(file.path, project), bytes: file.bytes, category: file.category });
  }
  // Files at the top of the project come first, then each folder by name.
  const nested = (item: SourceItem) => Number(item.path.includes('/'));
  return [...items.values()].sort((a, b) => nested(a) - nested(b) || collator.compare(a.folder, b.folder) || collator.compare(a.name, b.name));
}
