import { detectScriptLanguage, type AstScriptLanguage } from './ast-lineage.js';
import graphologyPkg from 'graphology';
import MiniSearch from 'minisearch';
import { redactSecrets } from '@rho-workspace/plugin-agent/native-sessions';
import type { ColdAnnotationThread, OpenAnnotationSummary } from '@rho-workspace/plugin-annotations';
import type { Basis, FileKind, GraphNode, ScriptAstSummary } from '../work-graph.js';
import {
  ancestors,
  flows,
  isNotes,
  lineFiles,
  support,
  talksOf,
  type Artifact,
  type Claim,
  type Level,
  type Touch,
  type Verb,
  type WorkLayers,
  type WorkNode,
} from '../work-layers.js';
import type { ClaimFileVersion, StaleChangeAttribution, TextQuoteSelector } from '../notes-meaning.js';
import {
  externalProjectSources,
  formatCompactPathsLine,
  projectKindOf,
  type CompactProjectSource,
  type ProjectPathKind,
} from '../project-paths.js';
import { checkSummary, type FindingCheck } from './finding-check.js';
import { shortHash8 } from './hash.js';
import { tableDigest, verifiedKeySubset, type TableProfile, type WorkbookProfile } from './table-profile.js';
import {
  buildPerspectiveSummary,
  formatPerspectiveDigestLines,
  type PersonPerspectiveInput,
  type PerspectiveSummary,
  type RecordedDigestBaseline,
} from '../perspective.js';

// L2 In-Memory Property Graph (`graphology` MultiDirectedGraph) + CJK/Code BM25 Search (`MiniSearch`)
// + LocAgent Tree-Topology Renderer + `<rho_work_state_digest>` Token-Budgeted Formatter.

const MultiDirectedGraphCtor: any =
  (graphologyPkg as any).MultiDirectedGraph
  ?? (graphologyPkg as any).default?.MultiDirectedGraph
  ?? graphologyPkg;

const CJK_RE = /\p{Script=Han}/u;

// Custom tokenizer supporting Chinese 1-gram + adjacent 2-gram tokens, camelCase, snake_case,
// file paths, extensions, and alphanumeric symbols (e.g. "表型", "聚类", "QC", "de_genes.csv").
export function tokenizeGraphText(text: string): string[] {
  if (!text) return [];
  const tokens: string[] = [];
  const seen = new Set<string>();
  const push = (tok: string) => {
    const clean = tok.toLowerCase().trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      tokens.push(clean);
    }
  };

  // Emit CJK unigrams and adjacent bigrams
  const chars = [...text];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (CJK_RE.test(ch)) {
      push(ch);
      if (i + 1 < chars.length && CJK_RE.test(chars[i + 1]!)) {
        push(ch + chars[i + 1]!);
      }
    }
  }

  // Emit path-like chunks and split camelCase / snake_case / dots / slashes
  for (const rawWord of text.split(/[\s,;:()[\]{}"'<>`]+/)) {
    if (!rawWord) continue;
    if (/[./_-]/.test(rawWord) && rawWord.length <= 120) push(rawWord);
    const expanded = rawWord.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
    for (const part of expanded.split(/[^A-Za-z0-9@]+/)) {
      if (part.length >= 1) push(part);
    }
  }

  return tokens;
}

export interface SearchDoc {
  id: string;
  docKind: 'line' | 'talk' | 'ask' | 'activity' | 'step' | 'file' | 'claim' | 'note';
  title: string;
  path: string;
  claim: string;
  said: string;
  body: string;
  lineId: string | null;
  at: number;
}

export interface StaleFileReport {
  path: string;
  reason: 'kept' | 'written' | 'unverified';
  boundResourceUri: string | null;
  latestResourceUri: string | null;
  changedByStep: StaleChangeAttribution | null;
}

export interface ClaimSummary {
  consistency?: FindingCheck;
  id: string;
  lineId: string;
  kind: 'finding' | 'choice';
  text: string;
  ground: 'made' | 'named' | 'none';
  paths: string[];
  writtenStepId: string | null;
  substantiveAt: string | null;
  stale: boolean;
  staleFiles: StaleFileReport[];
  fileVersions: ClaimFileVersion[];
  quote?: TextQuoteSelector;
}

export interface GraphReadInput {
  mode?: 'overview' | 'node' | 'support' | 'search';
  nodeId?: string;
  claimId?: string;
  path?: string;
  query?: string;
  before?: string;
  limit?: number;
  cursor?: string;
}

export function resourceUri(resource?: { id: string; version: string } | null): string | null {
  if (!resource?.id || !resource?.version) return null;
  return `rho://resources/${resource.id}/versions/${resource.version}`;
}

const isoOrNull = (ms?: number | null) =>
  typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;

const clipText = (s: string, max = 220) => {
  const one = redactSecrets(s).replace(/\s+/g, ' ').trim();
  return one.length > max ? one.slice(0, max - 1).trimEnd() + '…' : one;
};

export function estimateTokens(text: string): number {
  let cjk = 0, asciiChars = 0;
  for (const ch of text) {
    if (CJK_RE.test(ch)) cjk++;
    else asciiChars++;
  }
  const byteEst = Buffer.byteLength(text, 'utf8') / 3.2;
  const charEst = cjk * 1.2 + asciiChars / 3.5;
  return Math.ceil(Math.max(byteEst, charEst));
}

export interface GraphProjectPaths {
  kind: ProjectPathKind;
  root: string;
  sources?: CompactProjectSource[];
}

export interface GraphProjectPathInput {
  root: string;
  workspace?: boolean;
  sources?: ReadonlyArray<{ id: string; name?: string; root: string }> | null;
}

export interface PendingManagedOperation {
  operationId: string;
  action: string;
  execution: string;
  delivery: string;
  acceptedAt?: string;
}

export interface DerivedSubsetWarning {
  derivedPath: string;
  parentPath: string;
  derivedRows: number;
  parentRows: number;
  retentionPct: number;
  keyColumn?: string;
  derivedKeys?: number;
  parentKeys?: number;
}

export interface HotGraphExtras {
  openNotes?: ReadonlyArray<OpenAnnotationSummary>;
  notesTotalLines?: number;
  pendingOperations?: ReadonlyArray<PendingManagedOperation>;
  tableProfiles?: ReadonlyMap<string, TableProfile>;
  workbookProfiles?: ReadonlyMap<string, WorkbookProfile>;
  scriptAst?: ReadonlyMap<string, ScriptAstSummary>;
  diskModifiedMs?: ReadonlyMap<string, number>;
  artifactDigests?: ReadonlyMap<string, string>;
  recordedBaselines?: ReadonlyArray<RecordedDigestBaseline>;
  personPerspective?: PersonPerspectiveInput | null;
  filesTruncated?: boolean;
  truncatedDirs?: ReadonlyArray<string>;
}

function summarizeInputDataList(paths: readonly string[], maxItems = 5): string[] {
  // Collapse directories containing >= 4 raw input files (e.g. 90 per-sample .xlsx files) into
  // a single folder entry while keeping standalone metadata/table files explicitly named.
  const byDir = new Map<string, string[]>();
  const topLevel: string[] = [];
  for (const p of paths) {
    const slash = p.lastIndexOf('/');
    if (slash <= 0) {
      topLevel.push(p);
    } else {
      const dir = p.slice(0, slash + 1);
      byDir.set(dir, [...(byDir.get(dir) ?? []), p]);
    }
  }
  const out: string[] = [...topLevel];
  for (const [dir, list] of [...byDir.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (list.length >= 4) out.push(`${dir} (${list.length} files)`);
    else out.push(...list);
  }
  return out.slice(0, maxItems);
}

export const DEFAULT_DIGEST_TOKENS = 350;

export class HotWorkGraph {
  readonly graph: any;
  readonly searchIndex: MiniSearch<SearchDoc>;
  readonly searchDocs = new Map<string, SearchDoc>();
  readonly revision: string;
  readonly openNotes: ReadonlyArray<OpenAnnotationSummary>;
  readonly notesTotalLines: number;
  readonly pendingOperations: ReadonlyArray<PendingManagedOperation>;
  readonly tableProfiles: ReadonlyMap<string, TableProfile>;
  readonly workbookProfiles: ReadonlyMap<string, WorkbookProfile>;
  readonly scriptAst: ReadonlyMap<string, ScriptAstSummary>;
  readonly diskModifiedMs: ReadonlyMap<string, number>;
  readonly perspective: PerspectiveSummary;
  readonly filesTruncated: boolean;
  readonly truncatedDirs: ReadonlyArray<string>;
  lastAccessedAt: number;

  constructor(
    readonly projectId: string,
    readonly projectName: string,
    readonly layers: WorkLayers,
    revisionSeed: string,
    readonly projectPaths?: GraphProjectPathInput,
    extras: HotGraphExtras = {},
  ) {
    this.revision = shortHash8(revisionSeed);
    this.openNotes = extras.openNotes ?? [];
    this.notesTotalLines = extras.notesTotalLines ?? 0;
    this.pendingOperations = extras.pendingOperations ?? [];
    this.tableProfiles = extras.tableProfiles ?? new Map();
    this.workbookProfiles = extras.workbookProfiles ?? new Map();
    this.scriptAst = extras.scriptAst ?? new Map();
    this.diskModifiedMs = extras.diskModifiedMs ?? new Map();
    this.filesTruncated = Boolean(extras.filesTruncated);
    this.truncatedDirs = extras.truncatedDirs ? [...extras.truncatedDirs] : [];
    this.lastAccessedAt = Date.now();
    this.graph = new MultiDirectedGraphCtor({ multi: true, type: 'directed' });
    this.searchIndex = new MiniSearch<SearchDoc>({
      fields: ['title', 'path', 'claim', 'said', 'body'],
      storeFields: ['id', 'docKind', 'title', 'path', 'lineId', 'at'],
      tokenize: tokenizeGraphText,
      searchOptions: {
        tokenize: tokenizeGraphText,
        boost: { claim: 3.0, title: 3.0, path: 2.5, said: 2.0, body: 1.0 },
        prefix: true,
        combineWith: 'OR',
      },
    });
    this.populate();
    const unconsumed = this.hasExternalPipelineFiles() ? [] : this.unconsumedInputDataFiles();
    this.perspective = buildPerspectiveSummary({
      layers: this.layers,
      openNotes: this.openNotes,
      scriptAst: this.scriptAst,
      diskModifiedMs: this.diskModifiedMs,
      artifactDigests: extras.artifactDigests,
      recordedBaselines: extras.recordedBaselines,
      unconsumedInputs: unconsumed,
      pendingOperationsCount: this.pendingOperations.length,
      person: extras.personPerspective ?? null,
    });
  }

  private lineOfNode(id: string): string | null {
    for (const anc of ancestors(this.layers, id)) {
      if (this.layers.nodes.get(anc)?.level === 'line') return anc;
    }
    return null;
  }

  private latestArtifactNode(filePath: string, before = Infinity): GraphNode | null {
    const art = this.layers.artifacts.get(filePath);
    if (!art?.nodes.length) return null;
    const candidates = art.nodes.filter(n => (n.capturedAt ?? n.at) <= before);
    return candidates.at(-1) ?? art.nodes.at(-1) ?? null;
  }

  claimSummary(c: Claim): ClaimSummary {
    const staleFiles: StaleFileReport[] = [];
    const fileVersions: ClaimSummary['fileVersions'] = [];
    for (const tf of c.trace?.files ?? []) {
      // A content match does not establish who made the file. Keep it separate
      // from the turn's resource and only offer copies with the same encoding.
      const kind = /\.csv$/i.test(tf.path) ? 'csv' : /\.(tab|tsv)$/i.test(tf.path) ? 'tsv' : null;
      const matchingCopy = tf.later && kind && tf.boundSha256 && tf.currentSha256
        ? [...this.tableProfiles.values()].find(p => p.path !== tf.path && p.kind === kind && tableDigest(p) === tf.boundSha256)
        : undefined;
      fileVersions.push({ path: tf.path, boundSha256: tf.boundSha256 ?? null, currentSha256: tf.currentSha256 ?? null,
        ...(matchingCopy ? { matchingCopy: matchingCopy.path } : {}) });
      if (tf.later) {
        const latestNode = this.latestArtifactNode(tf.path);
        staleFiles.push({
          path: tf.path,
          reason: tf.later,
          boundResourceUri: resourceUri(tf.kept?.resource),
          latestResourceUri: resourceUri(latestNode?.resource),
          changedByStep: tf.changedByStep ?? null,
        });
      }
    }
    return {
      id: c.id,
      lineId: c.line,
      kind: c.kind,
      text: redactSecrets(c.text),
      ground: c.ground,
      paths: c.paths,
      writtenStepId: c.written,
      substantiveAt: isoOrNull(c.substantiveAt ?? c.trace?.written?.at),
      ...(c.consistency ? { consistency: checkSummary(c.consistency) } : {}),
      stale: staleFiles.length > 0,
      staleFiles,
      fileVersions,
      ...(c.quote ? { quote: c.quote } : {}),
    };
  }

  private populate(): void {
    const docs: SearchDoc[] = [];

    for (const node of this.layers.nodes.values()) {
      const lineId = this.lineOfNode(node.id);
      this.graph.mergeNode(node.id, { kind: 'work', level: node.level, title: node.title, start: node.start, end: node.end });
      if (node.parent && this.layers.nodes.has(node.parent)) {
        const p = this.layers.nodes.get(node.parent)!;
        this.graph.mergeNode(p.id, { kind: 'work', level: p.level, title: p.title, start: p.start, end: p.end });
        this.graph.addDirectedEdge(node.parent, node.id, { rel: 'contains' });
      }
      if (node.level !== 'workspace') {
        const bodyParts = [
          node.text ?? '',
          node.answer ?? '',
          node.record?.detail ?? '',
          node.run?.command ?? '',
          node.run?.output?.text?.slice(0, 600) ?? '',
        ].filter(Boolean).join(' ');
        const doc: SearchDoc = {
          id: node.id,
          docKind: node.level as Exclude<Level, 'workspace'>,
          title: redactSecrets(node.title),
          path: '',
          claim: '',
          said: redactSecrets(node.said ?? ''),
          body: redactSecrets(bodyParts),
          lineId,
          at: Number.isFinite(node.end) ? node.end : 0,
        };
        docs.push(doc);
        this.searchDocs.set(doc.id, doc);
      }
    }

    for (const art of this.layers.artifacts.values()) {
      const fid = 'file:' + art.path;
      this.graph.mergeNode(fid, { kind: 'artifact', path: art.path, category: art.category, exists: art.exists });
      const latest = art.nodes.at(-1);
      const doc: SearchDoc = {
        id: art.path,
        docKind: 'file',
        title: art.title,
        path: art.path,
        claim: '',
        said: art.category ?? '',
        body: art.path,
        lineId: null,
        at: latest?.capturedAt ?? latest?.at ?? 0,
      };
      docs.push(doc);
      this.searchDocs.set('file:' + art.path, doc);
    }

    for (const t of this.layers.touches) {
      const fid = 'file:' + t.path;
      if (!this.graph.hasNode(fid)) {
        this.graph.addNode(fid, { kind: 'artifact', path: t.path, category: null, exists: false });
      }
      if (this.graph.hasNode(t.work)) {
        if (t.makes) {
          this.graph.addDirectedEdge(t.work, fid, { rel: 'makes', verb: t.verb, basis: t.basis, at: t.at });
        } else {
          this.graph.addDirectedEdge(fid, t.work, { rel: 'uses', verb: t.verb, basis: t.basis, at: t.at });
        }
      }
    }

    for (const fl of flows(this.layers)) {
      if (this.graph.hasNode(fl.from) && this.graph.hasNode(fl.to)) {
        this.graph.addDirectedEdge(fl.from, fl.to, { rel: 'flow', paths: fl.paths });
      }
    }

    // Static script-AST lineage edges (clearly labeled `basis: 'declared'`, never conflated with
    // runtime execution) so external/unrecorded R and Python scripts still link inputs to outputs.
    for (const [scriptPath, ast] of this.scriptAst) {
      const sid = 'file:' + scriptPath;
      if (!this.graph.hasNode(sid)) {
        this.graph.addNode(sid, { kind: 'artifact', path: scriptPath, category: 'code', exists: true });
      }
      for (const readPath of ast.staticReads) {
        const rid = 'file:' + readPath;
        if (!this.graph.hasNode(rid)) this.graph.addNode(rid, { kind: 'artifact', path: readPath, category: null, exists: false });
        this.graph.addDirectedEdge(rid, sid, { rel: 'static_reads', basis: 'declared', source: 'script-ast' });
      }
      for (const writePath of ast.staticWrites) {
        const wid = 'file:' + writePath;
        if (!this.graph.hasNode(wid)) this.graph.addNode(wid, { kind: 'artifact', path: writePath, category: null, exists: false });
        this.graph.addDirectedEdge(sid, wid, { rel: 'static_writes', basis: 'declared', source: 'script-ast' });
      }
    }

    for (const c of this.layers.claims) {
      this.graph.mergeNode(c.id, { kind: 'claim', claimKind: c.kind, line: c.line, ground: c.ground });
      if (this.graph.hasNode(c.line)) {
        this.graph.addDirectedEdge(c.line, c.id, { rel: 'declares' });
      }
      if (c.written && this.graph.hasNode(c.written)) {
        this.graph.addDirectedEdge(c.written, c.id, { rel: 'wrote_claim' });
      }
      for (const p of c.paths) {
        const fid = 'file:' + p;
        if (!this.graph.hasNode(fid)) this.graph.addNode(fid, { kind: 'artifact', path: p, category: null, exists: false });
        this.graph.addDirectedEdge(fid, c.id, { rel: 'supports', basis: 'declared' });
      }
      const doc: SearchDoc = {
        id: c.id,
        docKind: 'claim',
        title: redactSecrets(c.text),
        path: c.paths.join(' '),
        claim: redactSecrets(c.text),
        said: (c.statement.alternatives ?? []).map(a => redactSecrets(a.text)).join(' '),
        body: c.paths.join(' '),
        lineId: c.line,
        at: c.substantiveAt ?? c.trace?.written?.at ?? 0,
      };
      docs.push(doc);
      this.searchDocs.set(c.id, doc);
    }

    for (const note of this.openNotes) {
      const nid = 'note:' + note.annotationId;
      const doc: SearchDoc = {
        id: nid,
        docKind: 'note',
        title: redactSecrets(note.anchorSummary),
        path: note.path ?? '',
        claim: redactSecrets(note.preview),
        said: note.handedOff ? 'handed-off open note' : 'open note',
        body: [note.annotationId, note.anchorSummary, note.path ?? '', note.locus ?? '', redactSecrets(note.preview)].filter(Boolean).join(' '),
        lineId: null,
        at: Date.now(),
      };
      docs.push(doc);
      this.searchDocs.set(nid, doc);
    }

    this.searchIndex.addAll(docs);
  }

  // Raw external/input data tables present on disk with zero `makes: true` touches by recorded work.
  private rawInputDataFiles(): string[] {
    const madePaths = new Set<string>();
    for (const t of this.layers.touches) {
      if (t.makes) madePaths.add(t.path);
    }
    const raw: string[] = [];
    for (const art of this.layers.artifacts.values()) {
      if (!art.exists || art.category !== 'data' || isNotes(art.path)) continue;
      if (madePaths.has(art.path)) continue;
      raw.push(art.path);
    }
    return raw.sort();
  }

  // Input data files present in the workspace that have not been read/used by any recorded work step.
  private unconsumedInputDataFiles(): string[] {
    const touchedPaths = new Set<string>();
    for (const t of this.layers.touches) touchedPaths.add(t.path);
    return this.rawInputDataFiles().filter(p => !touchedPaths.has(p));
  }

  // External workflow/shell runners (Nextflow, Snakemake, WDL, Bash, Make, targets, DVC) whose
  // internal file reads are not statically traced by Rho's R/Python AST extractor.
  private hasExternalPipelineFiles(): boolean {
    for (const art of this.layers.artifacts.values()) {
      if (!art.exists) continue;
      const base = art.path.split('/').at(-1)?.toLowerCase() ?? '';
      if (
        base === 'snakefile'
        || base === 'nextflow.config'
        || base === 'makefile'
        || base === 'gnumakefile'
        || base === '_targets.r'
        || base === 'dvc.yaml'
        || /\.(?:nf|smk|wdl|sh|bash)$/i.test(base)
      ) {
        return true;
      }
    }
    return false;
  }

  private compactPaths(maxSources = 8): GraphProjectPaths | null {
    if (!this.projectPaths?.root) return null;
    const kind = projectKindOf(this.projectPaths);
    const external = externalProjectSources({
      root: this.projectPaths.root,
      sources: (this.projectPaths.sources ?? []).map(s => ({ id: s.id, name: s.name ?? '', root: s.root })),
    }).slice(0, maxSources);
    return {
      kind,
      root: this.projectPaths.root,
      ...(external.length ? { sources: external } : {}),
    };
  }

  private decodeCursor(cursor: string | undefined, scopeKey: string): number {
    if (!cursor) return 0;
    const [offStr, scopeHash] = cursor.split(':');
    const offset = Number.parseInt(offStr ?? '', 10);
    const expected = shortHash8(`${this.revision}:${scopeKey}`);
    if (!Number.isSafeInteger(offset) || offset < 0 || (scopeHash && scopeHash !== expected)) {
      return Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
    }
    return offset;
  }

  private encodeCursor(nextOffset: number, total: number, scopeKey: string): string | null {
    if (nextOffset >= total) return null;
    return `${nextOffset}:${shortHash8(`${this.revision}:${scopeKey}`)}`;
  }

  read(
    rawInput: GraphReadInput = {},
    coldFallbackSearch?: (q: string, limit: number) => Array<{ turnPk: string; conversationId: string; conversationTitle: string }>,
    coldNoteThread?: ColdAnnotationThread | null,
  ): Record<string, unknown> {
    this.lastAccessedAt = Date.now();
    const inferredMode: NonNullable<GraphReadInput['mode']> = rawInput.mode
      ?? (rawInput.nodeId ? 'node' : rawInput.claimId || rawInput.path ? 'support' : rawInput.query ? 'search' : 'overview');
    const limit = Math.max(1, Math.min(200, rawInput.limit ?? 50));
    const beforeMs = rawInput.before ? Date.parse(rawInput.before) : Infinity;
    const cutoff = Number.isFinite(beforeMs) ? beforeMs : Infinity;

    if (inferredMode === 'node') return this.readNode(rawInput.nodeId ?? 'w', limit, rawInput.cursor, cutoff, coldNoteThread);
    if (inferredMode === 'support') return this.readSupport(rawInput.claimId, rawInput.path, limit, rawInput.cursor, cutoff);
    if (inferredMode === 'search') return this.readSearch(rawInput.query ?? '', limit, rawInput.cursor, coldFallbackSearch);
    return this.readOverview(limit, rawInput.cursor, cutoff, rawInput.limit !== undefined);
  }

  private readOverview(limit: number, cursor: string | undefined, cutoff: number, explicitLimit = false): Record<string, unknown> {
    const OVERVIEW_MAX_BYTES = 4096;
    const root = this.layers.nodes.get(this.layers.root)!;
    const allLines = root.children
      .map(id => this.layers.nodes.get(id)!)
      .filter(l => l && (cutoff === Infinity || l.start <= cutoff));
    // Order running & most-recent work lines first so bounded page-1 overviews never drop active/recent stages.
    const orderedLines = [...allLines].sort(
      (a, b) => Number(b.running) - Number(a.running) || b.end - a.end || b.start - a.start,
    );

    const claimSummaries = this.layers.claims
      .filter(c => cutoff === Infinity || (c.substantiveAt ?? c.trace?.written?.at ?? 0) <= cutoff)
      .map(c => this.claimSummary(c));
    const staleClaimsAll = claimSummaries.filter(c => c.stale);
    const conflicts = claimSummaries.filter(c => c.consistency?.status === 'conflict');
    const unknown = claimSummaries.filter(c => c.consistency?.status === 'unknown');

    const openTodosAll: Array<{ lineId: string; text: string }> = [];
    for (const l of allLines) {
      for (const s of l.section?.statements ?? []) {
        if (s.kind === 'todo' && !s.done) {
          openTodosAll.push({ lineId: l.id, text: clipText(s.text, 100) });
        }
      }
    }

    const offset = this.decodeCursor(cursor, 'overview');
    const buildLine = (l: WorkNode) => {
      const lf = lineFiles(this.layers, l.id);
      const lClaims = claimSummaries.filter(c => c.lineId === l.id);
      const talks = talksOf(this.layers, l.id);
      const recentMade = lf.made.slice(-4).map(f => f.path);
      const latestFigure = [...lf.made].reverse().find(f => /\.(png|jpe?g|svg|pdf)$/i.test(f.path))?.path ?? null;
      const notesLines = l.section
        ? [l.section.line + 1, (l.section.endLine ?? l.section.line) + 1] as const
        : null;
      const subagentTalks = l.children.filter(cid => this.layers.nodes.get(cid)?.subagent).length;
      return {
        id: l.id,
        title: clipText(l.title, 72),
        ...(l.quiet ? { quiet: true } : {}),
        ...(l.running ? { running: true } : {}),
        ...(l.person ? { person: true } : {}),
        ...(l.terminal ? { terminal: true } : {}),
        steps: l.steps,
        ...(l.failed > 0 ? { failed: l.failed } : {}),
        talks: talks.length,
        ...(subagentTalks > 0 ? { subagentTalks } : {}),
        usedCount: lf.used.length,
        madeCount: lf.made.length,
        ...(recentMade.length ? { madeFiles: recentMade } : {}),
        claimCount: lClaims.length,
        staleClaimCount: lClaims.filter(c => c.stale).length,
        ...(notesLines ? { notesLines } : {}),
        ...(latestFigure ? { latestFigure } : {}),
      };
    };

    const allFlows = flows(this.layers);
    const rankedOpenNotes = [...this.openNotes].sort(
      (a, b) => Number(b.handedOff) - Number(a.handedOff) || Number(b.unread) - Number(a.unread),
    );
    const counts = {
      lines: allLines.filter(l => !l.quiet).length,
      quietLines: allLines.filter(l => l.quiet).length,
      talks: new Set(allLines.flatMap(l => l.conversations ?? [])).size,
      asks: [...this.layers.nodes.values()].filter(n => n.level === 'ask').length,
      activities: [...this.layers.nodes.values()].filter(n => n.level === 'activity').length,
      steps: root.steps,
      files: this.layers.artifacts.size,
      claims: claimSummaries.length,
      staleClaims: staleClaimsAll.length,
      ...(conflicts.length ? { conflictingClaims: conflicts.length } : {}),
      ...(unknown.length ? { uncheckedClaims: unknown.length } : {}),
      ...(rankedOpenNotes.length ? { openNotes: rankedOpenNotes.length } : {}),
      ...(this.pendingOperations.length ? { pendingOperations: this.pendingOperations.length } : {}),
    };

    const makeStaleItems = (maxItems: number, previewChars: number) =>
      staleClaimsAll.slice(0, maxItems).map(sc => ({
        id: sc.id,
        lineId: sc.lineId,
        kind: sc.kind,
        preview: clipText(sc.text, previewChars),
        stalePaths: sc.staleFiles.slice(0, 3).map(sf => sf.path),
      }));

    const buildPayload = (
      linesSlice: ReturnType<typeof buildLine>[],
      maxFlows: number,
      maxTodos: number,
      maxStale: number,
      stalePreviewChars: number,
      includeMadeInTopo: boolean,
      maxOpenNotes = 3,
      notePreviewChars = 180,
    ) => {
      const paths = this.compactPaths();
      const staleItems = makeStaleItems(maxStale, stalePreviewChars);
      const compactNotes = rankedOpenNotes.slice(0, maxOpenNotes).map(n => ({
        annotationId: n.annotationId,
        handedOff: n.handedOff,
        ...(typeof n.handoffEpoch === 'number' ? { handoffEpoch: n.handoffEpoch } : {}),
        ...(n.stance ? { stance: n.stance } : {}),
        ...(n.suggestedStance ? { suggestedStance: n.suggestedStance } : {}),
        ...(n.claim ? { claim: { principal: n.claim.principal, ...(n.claim.label ? { label: n.claim.label } : {}), expiresAt: n.claim.expiresAt } } : {}),
        unread: n.unread,
        anchorSummary: clipText(n.anchorSummary, 96),
        ...(n.path ? { path: n.path } : {}),
        ...(n.locus ? { locus: n.locus } : {}),
        ...(n.resource ? { resource: n.resource } : {}),
        ...(typeof n.version === 'number' ? { version: n.version } : {}),
        ...(n.replyTo ? { replyTo: n.replyTo } : {}),
        preview: clipText(redactSecrets(n.preview), notePreviewChars),
      }));
      const compactFlows = allFlows.slice(0, maxFlows).map(fl => ({
        from: fl.from,
        to: fl.to,
        paths: fl.paths.slice(0, 3),
        ...(fl.paths.length > 3 ? { more: fl.paths.length - 3 } : {}),
      }));
      const openTodos = openTodosAll.slice(0, maxTodos);
      const notesIndex = this.notesTotalLines > 0
        ? {
            path: 'project-notes.md',
            totalLines: this.notesTotalLines,
            tailOffset: Math.max(1, this.notesTotalLines - 25),
          }
        : undefined;
      const topoLines: string[] = [
        `[WorkGraph Overview] project=${this.projectName} rev=${this.revision} lines=${counts.lines}${counts.quietLines ? `+${counts.quietLines}q` : ''} steps=${counts.steps} files=${counts.files}${this.filesTruncated ? '+' : ''} claims=${counts.claims} stale=${counts.staleClaims}${rankedOpenNotes.length ? ` notes=${rankedOpenNotes.length}` : ''}`,
      ];
      if (this.filesTruncated) {
        const dirsPart = this.truncatedDirs.length ? ` (${this.truncatedDirs.slice(0, 6).join(', ')})` : '';
        topoLines.push(`ℹ walk-truncated: file scan hit cap${dirsPart}; add bulk data folders to .rhoignore or .gitignore.`);
      }
      if (paths && (paths.kind === 'managed-workspace' || (paths.sources?.length ?? 0) > 0)) {
        topoLines.push(formatCompactPathsLine({
          root: paths.root,
          workspace: paths.kind === 'managed-workspace',
          sources: paths.sources,
        }));
      }
      if (notesIndex && notesIndex.totalLines > 0) {
        topoLines.push(`Notes: project-notes.md (${notesIndex.totalLines}L; tail Read offset=${notesIndex.tailOffset})`);
      }
      for (const op of this.pendingOperations.slice(0, 3)) {
        topoLines.push(`⚠ EXECUTION ${op.operationId} [status=${op.execution}, action=${op.action}]: inspect via action.lookup; preserve "${op.execution}", never replay.`);
      }
      for (const n of compactNotes) {
        const stanceTag = n.stance ? `,STANCE=${n.stance}` : n.suggestedStance ? `,HINT=${n.suggestedStance}` : '';
        const baseFlags = [
          ...(n.handedOff ? ['HANDED-OFF'] : []),
          ...(n.unread ? ['UNREAD'] : []),
        ].join(',');
        const tag = (baseFlags || stanceTag) ? `[${baseFlags}${baseFlags && stanceTag ? stanceTag : stanceTag.replace(/^,/, '')}] ` : '';
        topoLines.push(`★ note:${n.annotationId} ${tag}(${clipText(n.anchorSummary, 64)}): "${clipText(n.preview, 96)}"`);
      }
      for (const pLine of formatPerspectiveDigestLines(this.perspective, rankedOpenNotes)) {
        if (pLine.startsWith('VIEW_DRIFT:') || pLine.startsWith('PARTIAL_PROPAGATION:') || pLine.startsWith('PERSON_VIEW:')) {
          topoLines.push(`👁 ${clipText(pLine, 140)}`);
        }
      }
      for (const l of linesSlice.slice(0, 12)) {
        const status = l.running ? ' [RUNNING]' : l.staleClaimCount > 0 ? ` [STALE:${l.staleClaimCount}]` : l.quiet ? ' [quiet]' : '';
        const rangeSuffix = l.notesLines ? ` [L${l.notesLines[0]}-${l.notesLines[1]}]` : '';
        const madeSuffix = includeMadeInTopo && l.madeFiles?.length
          ? ` => ${l.madeFiles.slice(0, 2).join(', ')}${l.madeCount > 2 ? ` (+${l.madeCount - 2})` : ''}`
          : '';
        topoLines.push(`├─ ${l.id}${rangeSuffix} "${clipText(l.title, 48)}"${status} (${l.steps}s, m:${l.madeCount}, c:${l.claimCount})${madeSuffix}`);
      }
      if (linesSlice.length > 12) topoLines.push(`└─ ... +${linesSlice.length - 12} more in page`);
      for (const fl of compactFlows.slice(0, 4)) {
        topoLines.push(`⇢ ${fl.from} -> ${fl.to} [${fl.paths.slice(0, 2).join(', ')}]`);
      }
      const recentClaims = includeMadeInTopo && staleClaimsAll.length === 0 && claimSummaries.length > 0
        ? claimSummaries.slice(0, 3).map(cs => ({ id: cs.id, kind: cs.kind, preview: clipText(cs.text, 80) }))
        : undefined;
      for (const c of [...conflicts, ...unknown].slice(0, 2)) {
        topoLines.push('Finding ' + c.consistency!.status + ' · ' + clipText(c.id, 100));
      }
      for (const sc of staleItems.slice(0, maxStale)) {
        topoLines.push(`⚠ ${sc.id}: "${clipText(sc.preview, 64)}" <= ${sc.stalePaths.join(', ')}`);
      }
      const wbManifest = this.summarizeWorkbookManifest(6);
      if (wbManifest) {
        topoLines.push(`  📚 ${clipText(wbManifest.sampleLine, 180)}`);
      }
      const nextCursor = this.encodeCursor(offset + linesSlice.length, orderedLines.length, 'overview');
      const hasPerspectiveAlert = this.perspective.person.connected
        || this.perspective.legibility.viewDrift.length > 0
        || this.perspective.legibility.partialPropagationRisks.length > 0
        || (this.perspective.legibility.protectedAnchorModified?.length ?? 0) > 0;
      const compactPerspective = hasPerspectiveAlert && includeMadeInTopo
        ? {
            person: {
              connected: this.perspective.person.connected,
              page: this.perspective.person.page,
              visiblePanes: this.perspective.person.visiblePanes.slice(0, 4).map(p => ({ id: p.id, component: p.component, ...(p.path ? { path: p.path } : {}), ...(p.title ? { title: p.title } : {}) })),
              ...(this.perspective.person.unseenOutputs.length ? { unseenOutputs: this.perspective.person.unseenOutputs.slice(0, 4) } : {}),
            },
            ...(this.perspective.legibility.viewDrift.length ? { viewDrift: this.perspective.legibility.viewDrift.slice(0, 2) } : {}),
            ...(this.perspective.legibility.partialPropagationRisks.length ? { partialPropagationRisks: this.perspective.legibility.partialPropagationRisks.slice(0, 2) } : {}),
            ...(this.perspective.legibility.protectedAnchorModified?.length ? { protectedAnchorModified: this.perspective.legibility.protectedAnchorModified.slice(0, 4) } : {}),
          }
        : undefined;
      return {
        mode: 'overview',
        revision: this.revision,
        ...(paths ? { paths } : {}),
        ...(notesIndex ? { notesIndex } : {}),
        counts,
        ...(this.pendingOperations.length ? { pendingOperations: this.pendingOperations.slice(0, 4) } : {}),
        ...(compactNotes.length ? { openNotes: compactNotes } : {}),
        ...(compactPerspective ? { perspective: compactPerspective } : {}),
        ...(wbManifest ? { workbookManifest: wbManifest } : {}),
        lines: linesSlice,
        flows: compactFlows,
        staleClaims: {
          total: staleClaimsAll.length,
          shown: staleItems.length,
          items: staleItems,
        },
        ...(recentClaims?.length ? { recentClaims } : {}),
        openTodos,
        ...(openTodosAll.length > openTodos.length ? { totalOpenTodos: openTodosAll.length } : {}),
        totalLines: orderedLines.length,
        truncated: nextCursor !== null,
        ...(this.filesTruncated ? { filesTruncated: true, truncatedDirs: [...this.truncatedDirs] } : {}),
        nextCursor,
        topology: topoLines.join('\n'),
      };
    };

    const candidateLines = orderedLines.slice(offset, offset + limit).map(buildLine);
    let payload = buildPayload(candidateLines, 6, 8, 5, 96, true, 3, 180);
    if (!explicitLimit && Buffer.byteLength(JSON.stringify(payload)) > OVERVIEW_MAX_BYTES) {
      // Tighten secondary sections first so all active work lines still fit on page 1 when possible.
      payload = buildPayload(candidateLines, 4, 5, 5, 64, false, 2, 120);
      if (Buffer.byteLength(JSON.stringify(payload)) > OVERVIEW_MAX_BYTES) {
        payload = buildPayload(candidateLines, 2, 3, 5, 48, false, 1, 96);
      }
      if (Buffer.byteLength(JSON.stringify(payload)) > OVERVIEW_MAX_BYTES && candidateLines.length > 1) {
        let lo = 1, hi = candidateLines.length;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          const trial = buildPayload(candidateLines.slice(0, mid), 2, 3, 5, 48, false, 1, 96);
          if (Buffer.byteLength(JSON.stringify(trial)) <= OVERVIEW_MAX_BYTES) lo = mid;
          else hi = mid - 1;
        }
        payload = buildPayload(candidateLines.slice(0, lo), 2, 3, 5, 48, false, 1, 96);
      }
    }
    return payload;
  }

  private readNode(
    requestedId: string,
    limit: number,
    cursor: string | undefined,
    cutoff: number,
    coldNoteThread?: ColdAnnotationThread | null,
  ): Record<string, unknown> {
    // Support cold zero-wakeup inspection of sticky notes via `note:<annotationId>` (or direct annotationId).
    const noteId = requestedId.startsWith('note:') ? requestedId.slice(5) : requestedId;
    const matchedOpenNote = this.openNotes.find(n => n.annotationId === noteId);
    if (coldNoteThread || (requestedId.startsWith('note:') && matchedOpenNote)) {
      const note = coldNoteThread ?? {
        ...matchedOpenNote!,
        status: 'open',
        kind: 'note',
        messages: [{ id: matchedOpenNote!.replyTo ?? '', author: 'person', at: '', text: matchedOpenNote!.preview }],
      };
      const tag = note.handedOff ? (note.unread ? '[HANDED-OFF,UNREAD]' : '[HANDED-OFF]') : note.unread ? '[UNREAD]' : `[${note.status}]`;
      const resStr = note.resource ? `${note.resource.id}@${note.resource.version}` : 'none';
      const topo = [
        `[WorkGraph Note] note:${note.annotationId} ${tag} (${note.anchorSummary})`,
        `  path: ${note.path ?? '(none)'} | resource: ${resStr} | version: ${note.version ?? 1} | replyTo: ${note.replyTo ?? '(none)'}`,
        ...note.messages.map(m => `  [${m.author}] (${m.id.slice(0, 12)}): ${redactSecrets(m.text)}`),
        ...(note.rows?.length ? [`  anchoredRows (${note.rows.length}): ${JSON.stringify(note.rows.slice(0, 4)).slice(0, 1200)}`] : []),
      ];
      return {
        mode: 'node',
        revision: this.revision,
        found: true,
        nodeId: 'note:' + note.annotationId,
        node: {
          id: 'note:' + note.annotationId,
          level: 'note',
          title: redactSecrets(note.anchorSummary),
          annotationId: note.annotationId,
          status: note.status,
          handedOff: note.handedOff,
          unread: note.unread,
          ...(note.path ? { path: note.path } : {}),
          ...(note.locus ? { locus: note.locus } : {}),
          ...(note.resource ? { resource: note.resource } : {}),
          ...(typeof note.version === 'number' ? { expectedVersion: note.version } : {}),
          ...(note.replyTo ? { replyTo: note.replyTo } : {}),
        },
        note: {
          ...note,
          messages: note.messages.map(m => ({ ...m, text: redactSecrets(m.text) })),
        },
        breadcrumbs: [{ id: this.layers.root, level: 'workspace', title: 'Workspace' }],
        children: [],
        totalChildren: 0,
        touches: [],
        claims: [],
        truncated: false,
        nextCursor: null,
        topology: topo.join('\n'),
      };
    }

    // Allow addressing a talk by `t:<convId>` even on single-conversation lines!
    let node = this.layers.nodes.get(requestedId);
    if (!node && requestedId.startsWith('t:')) {
      const convId = requestedId.slice(2);
      const matchingAsks = [...this.layers.nodes.values()].filter(n => n.level === 'ask' && n.conversationId === convId);
      if (matchingAsks.length) {
        const parentLine = matchingAsks[0]!.parent ? this.layers.nodes.get(matchingAsks[0]!.parent) : undefined;
        node = {
          id: requestedId,
          level: 'talk',
          parent: parentLine?.id ?? this.layers.root,
          children: matchingAsks.map(a => a.id),
          title: matchingAsks[0]!.said || matchingAsks[0]!.title,
          start: Math.min(...matchingAsks.map(a => a.start)),
          end: Math.max(...matchingAsks.map(a => a.end)),
          running: matchingAsks.some(a => a.running),
          steps: matchingAsks.reduce((s, a) => s + a.steps, 0),
          failed: matchingAsks.reduce((s, a) => s + a.failed, 0),
          conversationId: convId,
          agent: matchingAsks[0]!.agent,
        };
      }
    }
    if (!node) {
      return {
        mode: 'node',
        revision: this.revision,
        found: false,
        nodeId: requestedId,
        node: null,
        breadcrumbs: [],
        children: [],
        totalChildren: 0,
        touches: [],
        claims: [],
        truncated: false,
        nextCursor: null,
        topology: `[WorkGraph Node] ${requestedId} not found in revision ${this.revision}. Call mode="overview" or mode="search" first.`,
      };
    }

    const validChildren = node.children
      .map(cid => this.layers.nodes.get(cid))
      .filter((c): c is WorkNode => !!c && (cutoff === Infinity || c.start <= cutoff));
    const offset = this.decodeCursor(cursor, `node:${node.id}`);
    const pageChildren = validChildren.slice(offset, offset + limit).map(ch => ({
      id: ch.id,
      level: ch.level,
      title: redactSecrets(ch.title),
      ...(ch.said ? { said: clipText(ch.said, 180) } : {}),
      ...(ch.kind ? { activityKind: ch.kind } : {}),
      ...(ch.action ? { action: ch.action } : {}),
      ...(ch.outcome ? { outcome: ch.outcome } : {}),
      ...(ch.subagent ? { subagent: true } : {}),
      ...(ch.parentConversationId ? { parentConversationId: ch.parentConversationId } : {}),
      ...(ch.agentRole ? { agentRole: ch.agentRole } : {}),
      steps: ch.steps,
      failed: ch.failed,
      running: ch.running,
      startAt: isoOrNull(ch.start),
      endAt: isoOrNull(ch.end),
      childCount: ch.children.length,
    }));

    const breadcrumbs = ancestors(this.layers, node.id)
      .reverse()
      .map(id => {
        const anc = this.layers.nodes.get(id);
        return anc ? { id: anc.id, level: anc.level, title: redactSecrets(anc.title) } : { id, level: 'talk', title: id };
      });

    // Collect direct or rolled-up file touches for this node
    const subtreeTouches = this.layers.touches.filter(t => {
      if (cutoff !== Infinity && t.at > cutoff) return false;
      if (t.work === node!.id) return true;
      return ancestors(this.layers, t.work).includes(node!.id) || (node!.level === 'talk' && node!.children.some(aid => ancestors(this.layers, t.work).includes(aid)));
    });
    const touchSummaryMap = new Map<string, { path: string; verbs: Set<Verb>; bases: Set<Basis>; makes: boolean; count: number; latestAt: number; resourceUri: string | null }>();
    for (const t of subtreeTouches) {
      const cur = touchSummaryMap.get(t.path) ?? {
        path: t.path,
        verbs: new Set<Verb>(),
        bases: new Set<Basis>(),
        makes: false,
        count: 0,
        latestAt: t.at,
        resourceUri: resourceUri(this.latestArtifactNode(t.path, cutoff)?.resource),
      };
      cur.verbs.add(t.verb);
      cur.bases.add(t.basis);
      if (t.makes) cur.makes = true;
      cur.count++;
      cur.latestAt = Math.max(cur.latestAt, t.at);
      touchSummaryMap.set(t.path, cur);
    }
    const touchList = [...touchSummaryMap.values()]
      .sort((a, b) => Number(b.makes) - Number(a.makes) || b.latestAt - a.latestAt)
      .slice(0, 64)
      .map(t => ({
        path: t.path,
        makes: t.makes,
        verbs: [...t.verbs],
        bases: [...t.bases],
        count: t.count,
        latestAt: isoOrNull(t.latestAt),
        resourceUri: t.resourceUri,
      }));

    const lineId = node.level === 'line' ? node.id : this.lineOfNode(node.id);
    const nodeClaims = node.level === 'line'
      ? this.layers.claims.filter(c => c.line === node!.id).map(c => this.claimSummary(c))
      : [];

    const stepDetail = node.level === 'step'
      ? (() => {
          const rawCmd = node.run?.command ?? node.record?.detail ?? null;
          const rawOut = node.run?.output ?? node.record?.output ?? null;
          const outText = rawOut?.text ? redactSecrets(rawOut.text) : null;
          return {
            action: node.action ?? null,
            outcome: node.outcome ?? null,
            command: rawCmd ? clipText(rawCmd, 4096) : null,
            durationMs: node.run?.durationMs ?? null,
            exit: node.run?.end ?? null,
            outputExcerpt: outText ? (outText.length > 2048 ? outText.slice(0, 2047) + '…' : outText) : null,
            ...(rawOut && typeof rawOut.cut === 'boolean' ? { outputCut: rawOut.cut, outputLines: rawOut.lines } : {}),
          };
        })()
      : undefined;

    // Support text-offset paging for long ask answers (`cursor="text:<offset>"`) without scraping `.rho/`.
    const ANSWER_PAGE_CHARS = 2400;
    const textOffsetMatch = /^text:(\d+)$/.exec(cursor ?? '');
    const answerOffset = textOffsetMatch ? Math.max(0, Number.parseInt(textOffsetMatch[1]!, 10)) : 0;
    const fullAnswer = node.answer ? redactSecrets(node.answer) : null;
    const answerSlice = fullAnswer ? fullAnswer.slice(answerOffset, answerOffset + ANSWER_PAGE_CHARS) : null;
    const answerNextCursor = fullAnswer && answerOffset + ANSWER_PAGE_CHARS < fullAnswer.length
      ? `text:${answerOffset + ANSWER_PAGE_CHARS}`
      : null;

    const childNextCursor = this.encodeCursor(offset + limit, validChildren.length, `node:${node.id}`);
    const nextCursor = textOffsetMatch ? answerNextCursor : (childNextCursor ?? answerNextCursor);
    const topo: string[] = [
      `[WorkGraph Node] ${node.id} (${node.level}) "${redactSecrets(node.title)}" steps=${node.steps} failed=${node.failed} children=${validChildren.length} [${offset}..${offset + pageChildren.length}]`,
      `  path: ${breadcrumbs.map(b => `${b.id}`).join(' > ')}`,
    ];
    for (const ch of pageChildren) {
      const subTag = ch.subagent ? ` [subagent${ch.agentRole ? ':' + ch.agentRole : ''}]` : '';
      topo.push(`  ├─ ${ch.id} (${ch.level})${subTag} "${ch.title}"${ch.outcome ? ` [${ch.outcome}]` : ''} (${ch.steps}s)`);
    }
    if (childNextCursor) topo.push(`  └─ ... ${validChildren.length - (offset + pageChildren.length)} more children (nextCursor="${childNextCursor}")`);
    if (stepDetail?.outputExcerpt) {
      topo.push(`  output: ${stepDetail.outputExcerpt.slice(0, 600)}${stepDetail.outputExcerpt.length > 600 ? '…' : ''}`);
    }
    if (touchList.length) {
      topo.push(`  files: ${touchList.slice(0, 8).map(t => `${t.path}[${t.verbs.join('/')}:${t.bases.join('/')}]`).join(', ')}`);
    }

    return {
      mode: 'node',
      revision: this.revision,
      found: true,
      nodeId: node.id,
      node: {
        id: node.id,
        level: node.level,
        title: redactSecrets(node.title),
        ...(node.said ? { said: redactSecrets(node.said) } : {}),
        ...(node.conversationId ? { conversationId: node.conversationId } : {}),
        ...(node.agent ? { agent: node.agent } : {}),
        ...(node.subagent ? { subagent: true } : {}),
        ...(node.parentConversationId ? { parentConversationId: node.parentConversationId } : {}),
        ...(node.agentRole ? { agentRole: node.agentRole } : {}),
        ...(node.text ? { prompt: clipText(node.text, 2400) } : {}),
        ...(answerSlice !== null ? { answer: answerSlice, ...(fullAnswer && fullAnswer.length > ANSWER_PAGE_CHARS ? { answerOffset, answerLength: fullAnswer.length } : {}) } : {}),
        steps: node.steps,
        failed: node.failed,
        running: node.running,
        startAt: isoOrNull(node.start),
        endAt: isoOrNull(node.end),
        ...(lineId ? { lineId } : {}),
        ...(stepDetail ? { stepDetail } : {}),
      },
      breadcrumbs,
      children: pageChildren,
      totalChildren: validChildren.length,
      touches: touchList,
      claims: nodeClaims,
      truncated: nextCursor !== null,
      nextCursor,
      topology: topo.join('\n'),
    };
  }

  // Orthogonal cohort-coverage check (separate from byte-freshness `stale`):
  // detects when a derived CSV/TSV table contains a strict row/entity subset (< 95%) of an upstream raw input table.
  private subsetWarningFor(derivedPath: string, cutoff = Infinity): DerivedSubsetWarning | null {
    const derived = this.tableProfiles.get(derivedPath);
    if (!derived || derived.rowCount <= 0) return null;
    const rawInputs = new Set(this.rawInputDataFiles());
    if (rawInputs.has(derivedPath)) return null;

    // Resolve lineage per output. Other seeds in a multi-file claim, matching
    // headers or the ratio of two table sizes cannot establish ancestry.
    const upstream = support(this.layers, [derivedPath], cutoff);
    const candidates = [...upstream.paths].filter(p => p !== derivedPath && rawInputs.has(p));

    let strongest: DerivedSubsetWarning | null = null;
    for (const parentPath of candidates) {
      const parent = this.tableProfiles.get(parentPath);
      if (!parent || !verifiedKeySubset(derived, parent)) continue;
      if (parent.rowCount < 10) continue;
      const ratio = derived.rowCount / parent.rowCount;
      if (ratio >= 0.95) continue;
      const retentionPct = Number((ratio * 100).toFixed(1));
      const sameKey = Boolean(derived.keyColumn && parent.keyColumn && derived.keyColumn.toLowerCase() === parent.keyColumn.toLowerCase());
      const warning: DerivedSubsetWarning = {
        derivedPath,
        parentPath,
        derivedRows: derived.rowCount,
        parentRows: parent.rowCount,
        retentionPct,
        ...(sameKey && derived.distinctKeys && parent.distinctKeys
          ? { keyColumn: derived.keyColumn, derivedKeys: derived.distinctKeys, parentKeys: parent.distinctKeys }
          : {}),
      };
      if (!strongest || warning.retentionPct < strongest.retentionPct) strongest = warning;
    }
    return strongest;
  }

  private summarizeWorkbookManifest(maxEntries = 3): {
    totalWorkbooks: number;
    sampleLine: string;
    entries: Array<{ path: string; sheetCount: number; sheets: WorkbookProfile['sheets'] }>;
  } | null {
    if (this.workbookProfiles.size < 2 && ![...this.workbookProfiles.values()].some(wb => wb.sheetCount >= 2)) return null;
    const all = [...this.workbookProfiles.values()].sort((a, b) => a.path.localeCompare(b.path));
    const entries = all.slice(0, maxEntries).map(wb => ({
      path: wb.path,
      sheetCount: wb.sheetCount,
      sheets: wb.sheets.slice(0, 4),
    }));
    const describeWb = (wb: { path: string; sheetCount: number; sheets: WorkbookProfile['sheets'] }, maxSheets: number): string => {
      const sheetDesc = wb.sheets.slice(0, maxSheets).map(s => {
        const hdr = s.headers.length ? ` [${s.headers.slice(0, 4).join(', ')}${s.headers.length > 4 ? ', …' : ''}]` : '';
        return `${s.name}${s.dimension ? `(${s.dimension})` : ''}${hdr}`;
      }).join('; ');
      return `${wb.path} (${wb.sheetCount}sh: ${sheetDesc})`;
    };
    const preview = clipText(entries.slice(0, 2).map(wb => describeWb(wb, entries.length === 1 ? 3 : 2)).join(' | '), 185);
    const sampleLine = `WORKBOOKS (${all.length} .xlsx): ${preview} — load once in rho_kernel_run (Python/R RAM).`;
    return { totalWorkbooks: all.length, sampleLine, entries };
  }

  private readSupport(
    claimId: string | undefined,
    targetPath: string | undefined,
    limit: number,
    cursor: string | undefined,
    cutoff: number,
  ): Record<string, unknown> {
    const claim = claimId ? this.layers.claims.find(c => c.id === claimId) ?? null : null;
    const seedPaths = [
      ...(claim ? claim.paths : []),
      ...(targetPath ? [targetPath.replace(/^\.\//, '')] : []),
    ];
    const uniqueSeeds = [...new Set(seedPaths)].filter(p => !isNotes(p));
    const sup = support(this.layers, uniqueSeeds, cutoff);

    const allWorkIds = [...sup.work].sort((a, b) => {
      const na = this.layers.nodes.get(a), nb = this.layers.nodes.get(b);
      return (na?.start ?? 0) - (nb?.start ?? 0);
    });
    const offset = this.decodeCursor(cursor, `support:${claimId ?? ''}:${targetPath ?? ''}`);
    const pagedSteps = allWorkIds.slice(offset, offset + limit).map(wid => {
      const wn = this.layers.nodes.get(wid);
      const stepTouches = this.layers.touches
        .filter(t => t.work === wid && (cutoff === Infinity || t.at <= cutoff))
        .map(t => ({ path: t.path, verb: t.verb, basis: t.basis, makes: t.makes }));
      return {
        id: wid,
        level: wn?.level ?? 'step',
        title: redactSecrets(wn?.title ?? wid),
        lineId: this.lineOfNode(wid),
        conversationId: wn?.conversationId ?? null,
        action: wn?.action ?? null,
        outcome: wn?.outcome ?? null,
        at: isoOrNull(wn?.end ?? wn?.start),
        command: wn?.run?.command ? clipText(wn.run.command, 260) : null,
        files: stepTouches,
      };
    });

    const subsetWarnings: DerivedSubsetWarning[] = [];
    const supportingFiles = [...sup.paths].map(p => {
      const art = this.layers.artifacts.get(p);
      const latest = this.latestArtifactNode(p, cutoff);
      const fileTouches = this.layers.touches.filter(t => t.path === p && (cutoff === Infinity || t.at <= cutoff));
      const makers = fileTouches.filter(t => t.makes).map(t => ({ stepId: t.work, verb: t.verb, basis: t.basis, at: isoOrNull(t.at) }));
      const readers = fileTouches.filter(t => !t.makes).map(t => ({ stepId: t.work, verb: t.verb, basis: t.basis, at: isoOrNull(t.at) }));
      const tableProfile = this.tableProfiles.get(p) ?? null;
      const workbookProfile = this.workbookProfiles.get(p) ?? null;
      const subsetWarning = makers.length > 0 ? this.subsetWarningFor(p, cutoff) : null;
      if (subsetWarning) subsetWarnings.push(subsetWarning);
      return {
        path: p,
        category: art?.category ?? null,
        exists: art?.exists ?? false,
        resourceUri: resourceUri(latest?.resource),
        ...(tableProfile ? { tableProfile } : {}),
        ...(workbookProfile ? { workbookProfile } : {}),
        ...(subsetWarning ? { subsetWarning } : {}),
        makers: makers.slice(-12),
        readers: readers.slice(-12),
      };
    });

    const relatedClaims = targetPath
      ? this.layers.claims.filter(c => c.paths.includes(targetPath.replace(/^\.\//, '')) ||
        c.consistency?.inputs.includes(targetPath.replace(/^\.\//, ''))).map(c => this.claimSummary(c))
      : claim
        ? [this.claimSummary(claim)]
        : [];

    const nextCursor = this.encodeCursor(offset + limit, allWorkIds.length, `support:${claimId ?? ''}:${targetPath ?? ''}`);
    const claimReport = claim ? this.claimSummary(claim) : null;
    // Collect declared static script-AST lineage upstream of seed paths (clearly marked `declared` /
    // unobserved so external Bash/Slurm/Nextflow runs still expose script-to-file provenance honestly).
    const staticLineage: Array<{ script: string; language: AstScriptLanguage; reads: string[]; writes: string[]; basis: 'declared'; source: 'script-ast' }> = [];
    if (this.scriptAst.size > 0 && uniqueSeeds.length > 0) {
      const frontier = [...uniqueSeeds];
      const visitedPaths = new Set<string>(uniqueSeeds);
      const addedScripts = new Set<string>();
      while (frontier.length > 0 && staticLineage.length < 16) {
        const current = frontier.shift()!;
        for (const [scriptPath, ast] of this.scriptAst) {
          if (addedScripts.has(scriptPath)) continue;
          if (ast.staticWrites.includes(current) || scriptPath === current) {
            addedScripts.add(scriptPath);
            staticLineage.push({
              script: scriptPath,
              language: detectScriptLanguage(scriptPath)!,
              reads: [...ast.staticReads],
              writes: [...ast.staticWrites],
              basis: 'declared',
              source: 'script-ast',
            });
            for (const r of ast.staticReads) {
              if (!visitedPaths.has(r)) {
                visitedPaths.add(r);
                frontier.push(r);
              }
            }
          }
        }
      }
    }
    const staticLinkedPaths = new Set<string>(staticLineage.flatMap(s => [s.script, ...s.reads, ...s.writes]));
    // Orthogonal scope coverage fact (separate from byte freshness `stale`): workspace raw input
    // data tables outside this claim/artifact's upstream `support()` closure.
    const unlinkedInputData = this.rawInputDataFiles().filter(p => !sup.paths.has(p) && !staticLinkedPaths.has(p));
    const summarizedUnlinked = summarizeInputDataList(unlinkedInputData, 6);

    const topo: string[] = [
      `[WorkGraph Support] target=${claimId ?? targetPath ?? '(none)'} seeds=[${uniqueSeeds.join(', ')}] steps=${allWorkIds.length} files=${supportingFiles.length} unrecorded=[${sup.open.join(', ')}]`,
    ];
    if (claimReport) {
      topo.push(`  claim ${claimReport.id} (${claimReport.kind}, ground=${claimReport.ground}, stale=${claimReport.stale}): "${clipText(claimReport.text, 120)}"`);
      for (const sf of claimReport.staleFiles) {
        topo.push(`  ⚠ stale file ${sf.path}: ${sf.reason}${sf.changedByStep ? ` by ${sf.changedByStep.stepId} ("${sf.changedByStep.title}")` : ''}`);
      }
    }
    for (const c of relatedClaims.filter(c => c.consistency).slice(0, 6)) {
      const check = c.consistency!;
      const fields = check.fields.filter(f => f.status === 'conflict').map(f => f.field);
      if (check.declarations.some(d => d.report === 'conflict' || d.table === 'conflict')) fields.push('filter declaration');
      topo.push('  Finding ' + check.status + ' · ' + clipText(c.id, 100) + (fields.length ? ' · ' + fields.join(', ') : ''));
    }
    for (const sl of staticLineage.slice(0, 6)) {
      topo.push(`  ◇ static script ${sl.script} (declared AST, unobserved): [${sl.reads.join(', ')}] -> [${sl.writes.join(', ')}]`);
    }
    for (const sw of subsetWarnings.slice(0, 3)) {
      const keyPart = sw.keyColumn && sw.derivedKeys && sw.parentKeys ? `, ${sw.keyColumn}: ${sw.derivedKeys}/${sw.parentKeys}` : '';
      topo.push(`  ⚠ scope-subset: ${sw.derivedPath} has ${sw.derivedRows} rows (${sw.retentionPct}% of upstream ${sw.parentPath} ${sw.parentRows} rows${keyPart}) — stale=false verifies byte integrity only, NOT full-cohort coverage.`);
    }
    if (summarizedUnlinked.length) {
      topo.push(`  ℹ scope: stale=false checks byte hashes only; workspace input data outside this lineage: [${summarizedUnlinked.join(', ')}]`);
    }
    for (const s of pagedSteps) {
      const made = s.files.filter(f => f.makes).map(f => `${f.path}(${f.verb}:${f.basis})`).join(', ');
      const used = s.files.filter(f => !f.makes).map(f => `${f.path}(${f.verb}:${f.basis})`).join(', ');
      topo.push(`  ├─ ${s.id} "${s.title}"${made ? ` => [${made}]` : ''}${used ? ` <= [${used}]` : ''}`);
    }

    return {
      mode: 'support',
      revision: this.revision,
      found: !!(claim || staticLineage.length > 0 || (targetPath && (this.layers.artifacts.has(targetPath.replace(/^\.\//, '')) || sup.work.size > 0 || relatedClaims.length > 0))),
      claim: claimReport,
      relatedClaims,
      seedPaths: uniqueSeeds,
      supportingFiles,
      supportingSteps: pagedSteps,
      totalSupportingSteps: allWorkIds.length,
      unrecordedInputs: sup.open,
      ...(staticLineage.length ? { staticLineage } : {}),
      ...(subsetWarnings.length ? { subsetWarnings } : {}),
      ...(unlinkedInputData.length ? { unlinkedInputData: unlinkedInputData.slice(0, 24), unlinkedInputSummary: summarizedUnlinked } : {}),
      truncated: nextCursor !== null,
      nextCursor,
      topology: topo.join('\n'),
    };
  }

  private readSearch(
    query: string,
    limit: number,
    cursor: string | undefined,
    coldFallback?: (q: string, limit: number) => Array<{ turnPk: string; conversationId: string; conversationTitle: string }>,
  ): Record<string, unknown> {
    const q = query.trim();
    if (!q) {
      return {
        mode: 'search',
        revision: this.revision,
        query: '',
        hits: [],
        totalHits: 0,
        truncated: false,
        nextCursor: null,
        topology: '[WorkGraph Search] Empty query.',
      };
    }

    const rawHits = this.searchIndex.search(q);
    // Also perform exact substring scan for 1-2 char CJK or punctuation-exact code symbols if MiniSearch missed any
    const hitIds = new Set(rawHits.map(h => h.id));
    const lowerQ = q.toLowerCase();
    const substringExtras: Array<{ id: string; score: number }> = [];
    for (const doc of this.searchDocs.values()) {
      if (hitIds.has(doc.id)) continue;
      if (
        doc.title.toLowerCase().includes(lowerQ)
        || doc.path.toLowerCase().includes(lowerQ)
        || doc.claim.toLowerCase().includes(lowerQ)
        || doc.said.toLowerCase().includes(lowerQ)
        || doc.body.toLowerCase().includes(lowerQ)
      ) {
        substringExtras.push({ id: doc.id, score: 1.0 });
        hitIds.add(doc.id);
      }
    }

    if (coldFallback && rawHits.length + substringExtras.length < limit) {
      for (const cold of coldFallback(q, limit)) {
        const askId = 'a:' + cold.turnPk;
        if (!hitIds.has(askId) && this.layers.nodes.has(askId)) {
          substringExtras.push({ id: askId, score: 0.5 });
          hitIds.add(askId);
        }
      }
    }

    const combined = [
      ...rawHits.map(h => ({ id: h.id, score: Number(h.score.toFixed(3)) })),
      ...substringExtras,
    ];
    const offset = this.decodeCursor(cursor, `search:${q}`);
    const snippetAround = (raw: string, query: string, max = 200): string => {
      const clean = raw.replace(/\s+/g, ' ').trim();
      if (clean.length <= max) return clean;
      const lower = clean.toLowerCase();
      const needle = query.trim().toLowerCase();
      let idx = needle ? lower.indexOf(needle) : -1;
      if (idx < 0 && needle) {
        const firstTerm = needle.split(/\s+/).find(t => t.length >= 2);
        if (firstTerm) idx = lower.indexOf(firstTerm);
      }
      if (idx < 0 || idx < Math.floor(max * 0.45)) return clipText(clean, max);
      const start = Math.max(0, idx - Math.floor(max * 0.35));
      const end = Math.min(clean.length, start + max);
      return (start > 0 ? '…' : '') + clean.slice(start, end) + (end < clean.length ? '…' : '');
    };
    const SEARCH_MAX_BYTES = 12288;
    const allMatchingHits = combined.slice(offset, offset + limit).map(entry => {
      const doc = this.searchDocs.get(entry.id) ?? this.searchDocs.get('file:' + entry.id);
      const fullSnippet = [doc?.claim, doc?.said, doc?.body].filter(Boolean).join(' · ') || doc?.title || '';
      return {
        id: entry.id,
        kind: doc?.docKind ?? 'step',
        title: clipText(doc?.title ?? entry.id, 96),
        ...(doc?.path ? { path: doc.path } : {}),
        ...(doc?.lineId ? { lineId: doc.lineId } : {}),
        snippet: snippetAround(fullSnippet, q, 140),
        score: entry.score,
        at: isoOrNull(doc?.at),
      };
    });

    const buildSearchPayload = (hitsSlice: typeof allMatchingHits) => {
      const nextCursor = this.encodeCursor(offset + hitsSlice.length, combined.length, `search:${q}`);
      const topo: string[] = [
        `[WorkGraph Search] query="${redactSecrets(q)}" hits=${combined.length} showing=[${offset}..${offset + hitsSlice.length}]`,
      ];
      for (const h of hitsSlice.slice(0, 10)) {
        topo.push(`  ├─ [${h.kind}] ${h.id} "${clipText(h.title, 72)}"${h.lineId ? ` (in ${h.lineId})` : ''} score=${h.score}`);
      }
      if (hitsSlice.length > 10) topo.push(`  └─ ... +${hitsSlice.length - 10} more hits in page`);
      return {
        mode: 'search',
        revision: this.revision,
        query: redactSecrets(q),
        hits: hitsSlice,
        totalHits: combined.length,
        truncated: nextCursor !== null,
        nextCursor,
        topology: topo.join('\n'),
      };
    };

    let searchPayload = buildSearchPayload(allMatchingHits);
    if (Buffer.byteLength(JSON.stringify(searchPayload)) > SEARCH_MAX_BYTES && allMatchingHits.length > 1) {
      let lo = 1, hi = allMatchingHits.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        const trial = buildSearchPayload(allMatchingHits.slice(0, mid));
        if (Buffer.byteLength(JSON.stringify(trial)) <= SEARCH_MAX_BYTES) lo = mid;
        else hi = mid - 1;
      }
      searchPayload = buildSearchPayload(allMatchingHits.slice(0, lo));
    }
    return searchPayload;
  }

  formatDigest(
    maxTokens = DEFAULT_DIGEST_TOKENS,
    openNotes: ReadonlyArray<OpenAnnotationSummary> = this.openNotes,
    preseededRefs?: Readonly<Record<string, string>>,
    issues: readonly string[] = [],
  ): string {
    this.lastAccessedAt = Date.now();
    const budget = Math.max(80, Math.min(1200, maxTokens));
    const root = this.layers.nodes.get(this.layers.root)!;
    const allLines = root.children.map(id => this.layers.nodes.get(id)!).filter(Boolean);
    const activeLines = allLines.filter(l => !l.quiet);
    const claimSummaries = this.layers.claims.map(c => this.claimSummary(c));
    const staleClaims = claimSummaries.filter(c => c.stale);

    const paths = this.compactPaths(6);
    const conflicts = claimSummaries.filter(c => c.consistency?.status === 'conflict').length;
    const unknown = claimSummaries.filter(c => c.consistency?.status === 'unknown').length;
    const checks = conflicts || unknown ? ', ' + conflicts + ' conflicts, ' + unknown + ' unchecked' : '';
    const rootAttr = paths ? ` root="${redactSecrets(paths.root)}"` : '';
    const kindAttr = paths?.kind === 'managed-workspace' ? ' kind="managed-workspace"' : '';
    const openTag = `<rho_work_state_digest project="${redactSecrets(this.projectName)}"${rootAttr}${kindAttr} revision="${this.revision}">`;
    const closeTag = '</rho_work_state_digest>';
    const pointer = openNotes.length > 0
      ? 'Tools: `rho_graph_read({ nodeId: "note:<id>" })` for full OPEN NOTES; `rho_call({ operation: "notes.append", ... })` (with `replies`) or `annotation.reply`.'
      : 'Tools: `rho_graph_read` (overview/node/support/search) before rerunning; `rho_call({ operation: "notes.append", ... })` for zero-read notes.';
    const notesPart = openNotes.length > 0 ? `, ${openNotes.length} open notes` : '';
    const opsPart = this.pendingOperations.length > 0 ? `, ${this.pendingOperations.length} pending ops` : '';
    const warnings = [...new Set(issues)];
    const partial = warnings.length ? 'Incomplete observation. ' +
      warnings.slice(0, 3).join(' ').slice(0, 320) + (warnings.length > 3 ? ' More sources unavailable.' : '') +
      ' Check the original records before rerunning work.\n' : '';
    const summaryHeader = partial + `Summary: ${activeLines.length} work lines (${root.steps} steps, ${this.layers.artifacts.size}${this.filesTruncated ? '+' : ''} files, ${claimSummaries.length} claims, ${staleClaims.length} stale${checks}${notesPart}${opsPart}).`;

    const selectedLines: string[] = [openTag, summaryHeader];
    const tryAppend = (line: string): boolean => {
      const candidate = [...selectedLines, line, pointer, closeTag].join('\n');
      if (estimateTokens(candidate) <= budget) {
        selectedLines.push(line);
        return true;
      }
      return false;
    };

    // Priority 0a0: Unconfirmed / unknown managed Core operations — surfaced cold from `.rho/rho/operations`
    // without waking any Host so Agents observe the original identity and never replay or override `unknown`.
    for (const op of this.pendingOperations.slice(0, 2)) {
      const stateTag = op.execution === 'unknown' ? 'status=unknown' : 'outcome=unconfirmed';
      const fullLine = `EXECUTION ${op.operationId} [${stateTag}, ${op.action}]: Call rho_call("action.lookup") & "resource.list" with { operationId: "${op.operationId}" }; report returned status (e.g. "unknown", never guess "active"/"failed") & NEVER replay.`;
      const compactLine = `EXECUTION ${op.operationId} [${stateTag}]: Call action.lookup & resource.list ({ operationId }); report returned status & NEVER replay.`;
      if (!tryAppend(fullLine)) tryAppend(compactLine);
    }

    // Priority 0a: Project path orientation whenever the project is a managed workspace or mounts external sources.
    if (paths && (paths.kind === 'managed-workspace' || (paths.sources?.length ?? 0) > 0)) {
      tryAppend(formatCompactPathsLine({
        root: paths.root,
        workspace: paths.kind === 'managed-workspace',
        sources: paths.sources,
      }));
    }

    // Priority 0a1: Honest file-walk truncation warning so large HPC projects never appear silently complete.
    if (this.filesTruncated) {
      const dirsPart = this.truncatedDirs.length ? `: ${this.truncatedDirs.slice(0, 4).join(', ')}` : '';
      tryAppend(`FILES: Project walk capped${dirsPart} — add bulk folders to .rhoignore/.gitignore.`);
    }

    // Priority 0b1: Bidirectional perspective & empathy signals (stance fast-path, live human focus,
    // Studio view drift, and AST partial-propagation risk) placed BEFORE greedy open-note expansion
    // so long note bodies never starve high-signal stance or partial-propagation alerts.
    for (const pLine of formatPerspectiveDigestLines(this.perspective, openNotes)) {
      tryAppend(pLine);
    }

    // Priority 0b: Open sticky notes (handed-off & unread first) with full relative path, bound
    // resource version, thread version, and adaptive preview length when token budget has room.
    const rankedNotes = [...openNotes].sort((a, b) => Number(b.handedOff) - Number(a.handedOff) || Number(b.unread) - Number(a.unread));
    const shownNotes = rankedNotes.slice(0, 3);
    const previewSteps = shownNotes.length === 1 ? [800, 600, 480, 380, 300, 260, 220, 140, 96] : [320, 240, 160, 110, 72];
    for (const note of shownNotes) {
      const stancePart = note.stance ? `,STANCE=${note.stance}` : note.suggestedStance ? `,HINT=${note.suggestedStance}` : '';
      const baseFlags = [
        ...(note.handedOff ? ['HANDED-OFF'] : []),
        ...(note.unread ? ['UNREAD'] : []),
      ].join(',');
      const tag = (baseFlags || stancePart) ? `[${baseFlags}${baseFlags && stancePart ? stancePart : stancePart.replace(/^,/, '')}] ` : '';
      const resTag = note.resource ? `, res=${note.resource.id.slice(0, 8)}@${note.resource.version.slice(0, 8)}` : '';
      const vTag = typeof note.version === 'number' ? `, v=${note.version}` : '';
      const epochTag = note.handedOff && typeof note.handoffEpoch === 'number' ? `, epoch=${note.handoffEpoch}` : '';
      const claimTag = note.claim ? `, claimed=${note.claim.label || note.claim.principal}` : '';
      const anchor = `${clipText(note.anchorSummary, 96)}${resTag}${vTag}${epochTag}${claimTag}`;
      const cleanPreview = redactSecrets(note.preview);
      let appended = false;
      for (const maxChars of previewSteps) {
        if (tryAppend(`NOTE ${note.annotationId} ${tag}(${anchor}): "${clipText(cleanPreview, maxChars)}"`)) {
          appended = true;
          break;
        }
      }
      if (!appended) break;
      if (note.rowPreview) {
        tryAppend(`  Row (${note.annotationId}): {${clipText(note.rowPreview, 160)}}`);
      }
    }

    // Priority 0c: Zero-read atomic notes handoff pointer whenever project-notes.md exists,
    // eliminating O(K^2) full-file re-reads after digest injection.
    if (this.notesTotalLines > 0) {
      const sectionCount = allLines.filter(l => l.section).length;
      tryAppend(`Notes: project-notes.md (${this.notesTotalLines}L${sectionCount ? `, ${sectionCount} sections` : ''}) — use 1-step zero-read \`notes.append\` (do not full-read from line 1).`);
    }

    // Priority 1: Top 3 most recent active work lines with compact CSV/TSV table dimensions.
    const sortedActive = [...activeLines].sort((a, b) => b.end - a.end);
    const derivedSubsetAlerts: DerivedSubsetWarning[] = [];
    const seenSubsets = new Set<string>();
    const appendWorkLine = (l: WorkNode): boolean => {
      const lf = lineFiles(this.layers, l.id);
      const outputs = lf.made.slice(-3).map(f => {
        const tp = this.tableProfiles.get(f.path);
        const sw = tp ? this.subsetWarningFor(f.path) : null;
        if (sw && !seenSubsets.has(sw.derivedPath)) {
          seenSubsets.add(sw.derivedPath);
          derivedSubsetAlerts.push(sw);
        }
        return tp ? `${f.path} (${tp.rowCount}x${tp.colCount})` : f.path;
      }).join(', ');
      const lineAsks = talksOf(this.layers, l.id).flatMap(t => t.asks);
      const latestAskState = lineAsks.at(-1)?.state;
      const terminalProblem = latestAskState && ['failed', 'stopped', 'unknown'].includes(latestAskState) ? latestAskState : null;
      const tag = l.running ? '[RUNNING] ' : terminalProblem ? `[${terminalProblem}] ` : '';
      const range = l.section && this.notesTotalLines > 0
        ? `[L${l.section.line + 1}-${(l.section.endLine ?? l.section.line) + 1}] `
        : '';
      return tryAppend(`Line ${l.id}: ${tag}${range}"${clipText(l.title, 54)}" (${l.steps}s${outputs ? ` -> ${outputs}` : ''})`);
    };
    for (const l of sortedActive.slice(0, 3)) {
      if (!appendWorkLine(l)) break;
    }

    // Priority 1.4: Quantitative derived-table subset alerts (separate from byte freshness `stale`).
    for (const sw of derivedSubsetAlerts.slice(0, 2)) {
      const keyStr = sw.keyColumn && sw.derivedKeys && sw.parentKeys ? `, ${sw.keyColumn} ${sw.derivedKeys}/${sw.parentKeys}` : '';
      tryAppend(`SUBSET: ${sw.derivedPath} (${sw.derivedRows}r vs raw ${sw.parentPath} ${sw.parentRows}r, ${sw.retentionPct}%${keyStr}) — filtered cohort; check raw denominator before reusing.`);
    }

    // Priority 1.5: Orthogonal cohort/input-scope warning when workspace contains unconsumed raw
    // input data files not referenced by prior work lines (distinct from byte-freshness `stale`).
    // Suppressed when no line has recorded execution steps or external pipeline scripts (.sh/.nf/Snakefile)
    // are present, preventing false "unused" claims on unmonitored workflows.
    if (activeLines.some(l => l.steps > 0) && !this.hasExternalPipelineFiles()) {
      const unconsumed = summarizeInputDataList(this.unconsumedInputDataFiles(), 4);
      if (unconsumed.length > 0) {
        tryAppend(`SCOPE: Input data unused by earlier lines: ${unconsumed.join(', ')} — verify sample N & filter scope before reusing stale=false summaries.`);
      }
    }

    // Priority 1.6: Cold multi-workbook / multi-sheet (.xlsx) schema manifest.
    const wbSummary = this.summarizeWorkbookManifest(3);
    if (wbSummary) {
      tryAppend(clipText(wbSummary.sampleLine, 280));
    }

    // Priority 2: Stale claims (compact path pointers; full step attribution is 1 call away via `{ claimId }`).
    for (const sc of staleClaims.slice(0, 3)) {
      const causes = sc.staleFiles.slice(0, 3).map(sf => sf.path).join(', ');
      if (!tryAppend(`STALE ${sc.id}: "${clipText(sc.text, 64)}" [${causes}]`)) break;
    }

    // Priority 2.5: Inline up to 2 compact finding/choice statements from the latest prior work line
    // (after stale-claim alerts so stale evidence is never starved) to cut post-digest full-reads.
    const latestWithSection = sortedActive.find(l => (l.section?.statements?.length ?? 0) > 0);
    if (latestWithSection) {
      let keyAdded = 0;
      for (const s of latestWithSection.section?.statements ?? []) {
        if ((s.kind === 'finding' || s.kind === 'choice') && keyAdded < 2) {
          if (tryAppend(`Key (${latestWithSection.id}): ${clipText(s.text, 78)}`)) keyAdded++;
        }
      }
    }

    // Priority 3: Additional recent active work lines & open To-dos from project-notes.md.
    for (const l of sortedActive.slice(3, 5)) {
      if (!appendWorkLine(l)) break;
    }
    for (const l of sortedActive) {
      for (const s of l.section?.statements ?? []) {
        if (s.kind === 'todo' && !s.done) {
          tryAppend(`Todo (${l.id}): ${clipText(s.text, 68)}`);
        }
      }
    }

    selectedLines.push(pointer, closeTag);
    let out = selectedLines.join('\n');
    // Hard safety cap if header alone approached tiny custom budget
    if (estimateTokens(out) > budget) {
      out = [openTag, summaryHeader, pointer, closeTag].join('\n');
      if (partial && estimateTokens(out) > budget) {
        const first = warnings[0]!.slice(0, 96);
        out = [openTag, 'Incomplete observation. ' + first + ' Verify before rerunning.', closeTag].join('\n');
      }
    }
    return out;
  }
}
