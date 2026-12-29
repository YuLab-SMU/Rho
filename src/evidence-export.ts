import fs from 'node:fs/promises';
import { privateEvidencePath } from './evidence-capture.js';
import path from 'node:path';
import {
  atomicBytes,
  atomicJson,
  canonical,
  confined,
  digest,
  requireThat,
  fileMetadata
} from '@rho-workspace/plugin-contracts';
import type { Resource } from '@rho-workspace/plugin-contracts';
import type { ProfileDiffLimits } from '@rho-workspace/plugin-tables/profile-diff';
import { linksOf } from './notes-links.js';
import {
  evaluateFindingOffline,
  parseFindingCheckSpec,
  uncheckedFindingCheck,
  type FigureInspectionTarget,
  type FindingCheck,
  type FindingLimits,
  type OfflineFindingDeclarationInput,
} from './graph/finding-check.js';
import {
  isSupportedTabularPath,
  type TableTransitionSummary,
  type TableTransitionTargetSpec,
} from './graph/table-profile-core.js';
import {
  addLogicalBundleFile, emptyParsedBundle, evaluateBundleTableTransitions, formatOfflineVerificationReport,
  isNotesCandidatePath, maybeRegisterFigureRecord, normalizeLogicalBundlePath, OFFLINE_VERIFY_LIMITS,
  openOfflineBundle, parseRunExportBundle, parseWorkspaceExportBundle, sortLogicalFileVersions,
  verifyDeclaredArtifact,
  type BundleArchiveReader, type BundleArtifactVerification, type BundleExpectedHistoryRef,
  type BundleLogicalFile, type BundleNotesSource, type OfflineBundleKind, type OfflineVerifyLimits,
  type ParsedOfflineBundle,
} from './run-export.js';
export { formatOfflineVerificationReport };
export const evidenceExportLimits = {
  maxBytes: 512 * 1024 * 1024,
  maxFiles: 128,
  maxMetadataBytes: 4 * 1024 * 1024
};
type Ref = { id: string; version: string };
interface Sources {
  thread(id: string): Promise<any>;
  resources(): Promise<Resource[]>;
  bytes(ref: Ref): Promise<{ r: Resource; data: Buffer }>;
  observations(
    id: string
  ): Promise<{ turns: any[]; omitted: number; model?: any }>;
  table?(ref: Ref): Promise<any>;
}
const escape = (v: unknown) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!
  );
const readableName = (file: any) =>
  file.provenance?.transform?.fields ? 'Table differences' : file.path;
const columnName = (file: any, name: string) => {
  const fields = file.provenance?.transform?.fields,
    part = /^(before|after|delta)_(\d+)$/.exec(name);
  if (fields && part) {
    const field = fields[Number(part[2])];
    if (field)
      return part[1] === 'before'
        ? field.leftField + ' before'
        : part[1] === 'after'
          ? field.rightField + ' after'
          : 'Change in ' + field.leftField;
  }
  return name;
};
const same = (a: Ref, b: Ref) => a.id === b.id && a.version === b.version;
export class EvidenceExporter {
  private limits: typeof evidenceExportLimits;
  constructor(
    private root: string,
    private sources: Sources,
    limits: Partial<typeof evidenceExportLimits> = {}, private metadata = fileMetadata
  ) {
    this.limits = { ...evidenceExportLimits, ...limits };
    for (const [key, value] of Object.entries(this.limits))
      requireThat(
        Number.isSafeInteger(value) &&
          value > 0 &&
          value <=
            evidenceExportLimits[key as keyof typeof evidenceExportLimits],
        'invalid',
        'Evidence budgets must be positive integers no greater than the supported defaults.'
      );
  }
  async preview(annotationId: string) {
    const thread = await this.sources.thread(annotationId),
      resources = await this.sources.resources(),
      observations = await this.sources.observations(annotationId);
    const selected: Ref[] = [],
      gaps: string[] = [];
    const add = (r: Ref) => {
      const source = resources.find((f) => same(f, r));
      const sourcePath = source?.provenance.originalPath ?? source?.path;
      if (sourcePath && privateEvidencePath(sourcePath)) {
        gaps.push(
          sourcePath +
            ': known connection or credential file excluded from the default selection.'
        );
        return;
      }
      if (!selected.some((x) => same(x, r))) {
        if (selected.length >= this.limits.maxFiles) {
          gaps.push(
            'Further explicitly referenced resources exceed the 128 file limit.'
          );
          return;
        }
        selected.push({ id: r.id, version: r.version });
      }
    };
    if (thread.anchor.resource) add(thread.anchor.resource);
    for (const message of thread.messages)
      for (const ref of message.resources ?? []) add(ref);
    for (const turn of observations.turns)
      for (const record of turn.evidence?.records ?? []) {
        for (const s of record.snapshots) add(s.resource);
        if (record.state !== 'captured' || record.reason)
          gaps.push(record.path + ': ' + (record.reason ?? record.state));
      }
    if (observations.omitted)
      gaps.push(
        observations.omitted +
          ' older conversation records were outside the observation window.'
      );
    for (let i = 0; i < selected.length; i++) {
      const r = resources.find((r) => same(r, selected[i]));
      for (const input of r?.provenance.inputs ?? [])
        if (input?.id && input?.version) add(input);
    }
    // These transforms carry explicit owner-declared input references and field mappings.
    for (const r of resources)
      if (
        r.provenance.transform?.fields &&
        r.provenance.inputs?.length === 2 &&
        r.provenance.inputs.every((ref: Ref) =>
          selected.some((x) => same(x, ref))
        )
      )
        add(r);
    const files: Array<{
      resource: Ref;
      path: string;
      bytes: number;
      kind: string;
      provenance: any;
      coverage: any;
    }> = [];
    let bytes = 0;
    for (const ref of selected) {
      const r = resources.find((r) => same(r, ref));
      if (!r) {
        gaps.push(
          'Selected resource ' + ref.id + '@' + ref.version + ' is unavailable.'
        );
        continue;
      }
      bytes += r.bytes;
      requireThat(
        bytes <= this.limits.maxBytes,
        'limit',
        'Selected evidence exceeds the 512 MiB export budget.'
      );
      files.push({
        resource: ref,
        path:
          r.provenance.originalPath ??
          r.provenance.restoredFrom?.path ??
          r.path,
        bytes: r.bytes,
        kind: r.kind,
        provenance: {
          source: r.provenance.source,
          originalPath: r.provenance.originalPath,
          observation: r.provenance.observation,
          producerConfirmed: r.provenance.producerConfirmed,
          inputs: r.provenance.inputs,
          transform: r.provenance.transform,
          operationId: r.provenance.operationId,
          codeDigest: r.provenance.codeDigest
        },
        coverage: r.coverage
      });
    }
    if (!files.some((f) => /\.(R|r|py|qmd|Rmd|sh|sql)$/.test(f.path)))
      gaps.push(
        'No code version was explicitly retained or linked for this selection.'
      );
    if (!observations.turns.length)
      gaps.push(
        'No captured Rho conversation turn explicitly references this review. Historical native activity is not reconstructed.'
      );
    const selection = {
      format: 'rho.evidence-selection/1',
      analysisEvidenceCompleteness: 'not-established',
      annotationId,
      thread,
      files,
      observations,
      gaps: [...new Set(gaps)]
    };
    requireThat(
      Buffer.byteLength(JSON.stringify(selection)) <=
        this.limits.maxMetadataBytes,
      'limit',
      'Selected evidence metadata exceeds 4 MiB.'
    );
    return { ...selection, bytes, digest: digest(canonical(selection)) };
  }
  async export(input: {
    annotationId: string;
    exportId: string;
    expectedDigest: string;
  }) {
    requireThat(
      /^[A-Za-z0-9._:@-]{1,128}$/.test(input.exportId),
      'invalid',
      'Invalid export identity.'
    );
    const directory = await this.metadata.directory(this.root, 'evidence-exports'),
      receiptPath = path.join(directory, input.exportId + '.json');
    const original = await this.metadata.readJson<any>(receiptPath, null);
    const requestDigest = digest(canonical(input));
    if (original) {
      requireThat(
        original.requestDigest === requestDigest,
        'conflict',
        'This export identity names a different selection.'
      );
      if (original.result) return original.result;
      requireThat(
        original.manifestDigest,
        'condition',
        'The original export is incomplete. Its files are retained; a new export must be deliberately selected.'
      );
      const target = await confined(this.root, original.destination),
        manifestBytes = await fs.readFile(
          await confined(target, 'evidence.json')
        );
      requireThat(
        digest(manifestBytes) === original.manifestDigest,
        'condition',
        'The original export manifest differs from its retained identity.'
      );
      await verifyEvidence(target);
      const manifest = JSON.parse(manifestBytes.toString('utf8'));
      const result = {
        destination: original.destination,
        state: 'complete',
        files: manifest.inventory.length,
        manifestDigest: original.manifestDigest,
        gaps: manifest.selection.gaps
      };
      await this.metadata.atomicJson(receiptPath, { ...original, state: 'complete', result });
      return result;
    }
    const selection = await this.preview(input.annotationId);
    requireThat(
      selection.digest === input.expectedDigest,
      'stale',
      'The review or selected evidence changed. Preview it again before exporting.'
    );
    const destination = 'exports/' + input.exportId,
      target = await confined(this.root, destination, true);
    await this.metadata.atomicJson(receiptPath, {
      requestDigest,
      destination,
      selectionDigest: selection.digest,
      state: 'preparing'
    });
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.mkdir(target);
    await fs.mkdir(path.join(target, 'files'));
    const exportGaps: string[] = [],
      inventory: any[] = [],
      contents: Array<{ file: any; data: Buffer; href: string; table?: any }> =
        [];
    const put = async (relative: string, data: Buffer | string) => {
      const bytes = Buffer.from(data);
      const total = inventory.reduce((n, f) => n + f.bytes, 0) + bytes.length;
      requireThat(
        total <= this.limits.maxBytes,
        'limit',
        'Export exceeds 512 MiB; the unfinished directory is retained.'
      );
      await atomicBytes(path.join(target, relative), bytes);
      inventory.push({
        path: relative,
        bytes: bytes.length,
        sha256: digest(bytes)
      });
    };
    for (const f of selection.files) {
      const { data } = await this.sources.bytes(f.resource);
      requireThat(
        digest(data) === f.resource.version,
        'condition',
        'Selected evidence failed byte verification.'
      );
      const ext = /\.[A-Za-z0-9]{1,8}$/.exec(f.path)?.[0] ?? '.bin',
        href = 'files/' + f.resource.id + ext;
      await put(href, data);
      let table;
      if (f.kind === 'table') {
        if (this.sources.table) {
          try {
            table = await this.sources.table(f.resource);
          } catch {
            exportGaps.push(
              f.path +
                ': typed table preview was unavailable; original bytes are retained.'
            );
          }
        } else
          exportGaps.push(
            f.path +
              ': Tables is unavailable for a typed preview; original bytes are retained.'
          );
      }
      contents.push({ file: f, data, href, table });
    }
    const exportedSelection = {
      ...selection,
      gaps: [...selection.gaps, ...exportGaps]
    };
    await put('index.html', render(exportedSelection, contents));
    const manifest = {
      format: 'rho.evidence/1',
      complete: true,
      createdAt: new Date().toISOString(),
      selectionDigest: selection.digest,
      selection: exportedSelection,
      inventory,
      scope:
        'Read-only selected observations and human decisions. No scientific correctness, authorship signature, complete execution history or replay claim.'
    };
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    requireThat(
      manifestBytes.length <= this.limits.maxMetadataBytes,
      'limit',
      'Evidence manifest exceeds 4 MiB.'
    );
    requireThat(
      inventory.reduce((n, f) => n + f.bytes, 0) + manifestBytes.length <=
        this.limits.maxBytes,
      'limit',
      'Package including its manifest exceeds 512 MiB.'
    );
    await this.metadata.atomicJson(receiptPath, {
      requestDigest,
      destination,
      selectionDigest: selection.digest,
      state: 'writing-manifest',
      manifestDigest: digest(manifestBytes)
    });
    await atomicBytes(path.join(target, 'evidence.json'), manifestBytes);
    const result = {
      destination,
      state: 'complete',
      files: inventory.length,
      manifestDigest: digest(manifestBytes),
      gaps: exportedSelection.gaps
    };
    await this.metadata.atomicJson(receiptPath, {
      requestDigest,
      destination,
      selectionDigest: selection.digest,
      state: 'complete',
      result
    });
    return result;
  }
}
function render(
  selection: any,
  contents: Array<{ file: any; data: Buffer; href: string; table?: any }>
) {
  const body = contents
    .map(({ file, data, href, table }) => {
      let preview = '';
      if (table) {
        const columns = table.columns.slice(0, 20);
        preview =
          '<p>First ' +
          Math.min(table.rows.length, 200) +
          ' of ' +
          table.total +
          ' rows; ' +
          columns.length +
          ' of ' +
          table.columns.length +
          ' columns.</p><div class="scroll"><table><thead><tr>' +
          columns
            .map(
              (c: any) => '<th>' + escape(columnName(file, c.name)) + '</th>'
            )
            .join('') +
          '</tr></thead><tbody>' +
          table.rows
            .slice(0, 200)
            .map(
              (r: any) =>
                '<tr>' +
                columns
                  .map(
                    (c: any) =>
                      '<td>' +
                      escape(r[c.name] === null ? 'Missing value' : r[c.name]) +
                      '</td>'
                  )
                  .join('') +
                '</tr>'
            )
            .join('') +
          '</tbody></table></div>';
      } else if (/\.(png|jpe?g|svg)$/i.test(href))
        preview =
          '<img src="' + escape(href) + '" alt="' + escape(file.path) + '">';
      else if (/\.(R|r|py|md|txt|json|csv|tsv|qmd|Rmd|sh|sql)$/i.test(href))
        preview =
          '<pre>' +
          escape(
            new TextDecoder().decode(data.subarray(0, 65536), {
              stream: data.length > 65536
            })
          ) +
          '</pre>' +
          (data.length > 65536
            ? '<p>Text preview limited to 64 KiB; the linked file is complete.</p>'
            : '');
      return (
        '<section><h2>' +
        escape(readableName(file)) +
        '</h2><p><a href="' +
        escape(href) +
        '">Open original bytes</a> · ' +
        file.bytes +
        ' bytes · SHA-256 ' +
        escape(file.resource.version) +
        '</p><p>Captured: ' +
        escape(file.coverage?.observedAt ?? 'not recorded') +
        ' · ' +
        escape(file.provenance?.observation?.kind ?? 'owner resource') +
        '</p><details><summary>Version and source</summary><pre>' +
        escape(
          JSON.stringify(
            {
              resource: file.resource,
              path: file.path,
              provenance: file.provenance
            },
            null,
            2
          )
        ) +
        '</pre></details>' +
        preview +
        '</section>'
      );
    })
    .join('');
  return (
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src \'self\' data:; base-uri \'none\'"><title>Rho evidence</title><style>*{box-sizing:border-box}body{overflow-wrap:anywhere;min-width:0;font:16px/1.6 system-ui;margin:0 auto;padding:32px;max-width:1100px;color:#18342b;background:#fff}h1{font-size:28px}h2{font-size:20px}section{border-top:1px solid #dce4df;margin:28px 0;padding-top:16px}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;background:#f4f7f5;padding:16px}img{max-width:100%;height:auto}.scroll{overflow:auto}table{border-collapse:collapse;white-space:nowrap}th,td{border-bottom:1px solid #dce4df;padding:8px 12px;text-align:right}p,li{overflow-wrap:anywhere}a{color:#176448}@media(max-width:600px){body{padding:16px}}</style><h1>Selected research evidence</h1><p>Package generation is complete. Analysis evidence completeness is not established. This package contains selected recorded versions. An accepted human decision is not a scientific validity check.</p><h2>Question and replies</h2>' +
    selection.thread.messages
      .map(
        (m: any, i: number) =>
          '<article><h3>' +
          (i === 0
            ? 'Question'
            : m.author.startsWith('agent:')
              ? 'Agent reply'
              : 'Reply') +
          '</h3><pre>' +
          escape(m.draft.text) +
          '</pre></article>'
      )
      .join('') +
    '<h2>Human decisions</h2>' +
    ((selection.thread.decisions ?? [])
      .map(
        (d: any) =>
          '<article><strong>' +
          escape(d.status) +
          '</strong><p>' +
          escape(d.reason) +
          '</p><small>' +
          escape(d.at) +
          ' · ' +
          d.resources.map((r: Ref) => escape(r.version)).join(', ') +
          '</small></article>'
      )
      .join('') || '<p>No decision recorded.</p>') +
    '<h2>Recorded relationships</h2><p>Reported, named or observed links in the selected review window; no inferred producer relationship.</p><ul>' +
    (selection.observations.model?.edges ?? [])
      .map((e: any) => {
        const nodes = selection.observations.model.nodes;
        const name = (id: string) => {
          const n = nodes.find((n: any) => n.id === id);
          return (
            n?.path ??
            (n?.kind === 'question' ? 'Question' : 'Recorded command')
          );
        };
        return (
          '<li>' +
          escape(name(e.from)) +
          ' → ' +
          escape(name(e.to)) +
          ': ' +
          escape(e.label) +
          ' (' +
          escape(e.basis) +
          ')</li>'
        );
      })
      .join('') +
    '</ul><h2>Evidence gaps</h2><ul>' +
    selection.gaps.map((g: string) => '<li>' + escape(g) + '</li>').join('') +
    '</ul>' +
    body +
    '<p><a href="evidence.json">Machine-readable manifest</a> · Files can be checked with rho --verify-evidence PATH. This is not a workspace restore or executable analysis package.</p></html>'
  );
}
export async function verifyEvidence(directory: string) {
  const root = await fs.realpath(directory),
    manifestFile = await confined(root, 'evidence.json');
  requireThat(
    (await fs.stat(manifestFile)).size <= evidenceExportLimits.maxMetadataBytes,
    'limit',
    'Manifest exceeds 4 MiB.'
  );
  const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
  requireThat(
    manifest.format === 'rho.evidence/1' &&
      manifest.complete === true &&
      Array.isArray(manifest.inventory) &&
      manifest.inventory.length <= evidenceExportLimits.maxFiles + 1,
    'invalid',
    'Unsupported or incomplete evidence package.'
  );
  requireThat(
    new Set(manifest.inventory.map((f: any) => f.path)).size ===
      manifest.inventory.length,
    'invalid',
    'Duplicate evidence paths.'
  );
  requireThat(
    manifest.inventory.some((f: any) => f.path === 'index.html') &&
      Array.isArray(manifest.selection?.files),
    'invalid',
    'Evidence package lacks its reader or selection.'
  );
  for (const selected of manifest.selection.files) {
    const ext = /\.[A-Za-z0-9]{1,8}$/.exec(selected.path)?.[0] ?? '.bin';
    requireThat(
      manifest.inventory.some(
        (f: any) =>
          f.path === 'files/' + selected.resource.id + ext &&
          f.sha256 === selected.resource.version &&
          f.bytes === selected.bytes
      ),
      'invalid',
      'Selected resource is missing from the verified inventory.'
    );
  }
  let total = (await fs.stat(manifestFile)).size;
  for (const item of manifest.inventory) {
    requireThat(
      typeof item.path === 'string' &&
        !path.isAbsolute(item.path) &&
        !item.path
          .split(/[\\/]/)
          .some((p: string) => ['..', '.rho', '.git'].includes(p)) &&
        Number.isSafeInteger(item.bytes) &&
        item.bytes >= 0 &&
        /^[a-f0-9]{64}$/.test(item.sha256),
      'invalid',
      'Invalid evidence inventory.'
    );
    total += item.bytes;
    requireThat(
      total <= evidenceExportLimits.maxBytes,
      'limit',
      'Package exceeds 512 MiB.'
    );
    const file = await confined(root, item.path);
    requireThat(
      (await fs.realpath(file)) === file &&
        (await fs.lstat(file)).isFile() &&
        (await fs.stat(file)).size === item.bytes,
      'condition',
      'Evidence size or file type mismatch.'
    );
    requireThat(
      digest(await fs.readFile(file)) === item.sha256,
      'condition',
      'Evidence digest mismatch.',
      { file: item.path }
    );
  }
  return {
    verified: true,
    files: manifest.inventory.length,
    bytes: total,
    scope:
      'Inventory byte integrity only; no scientific validity or authorship claim.'
  };
}

// --- Unified Pure Offline Verifier (WP-17: evidence.export + workspace.export + run-export) ---

export type OfflineVerificationVerdict = 'verified-scoped' | 'incomplete' | 'conflict';
export type OfflineIntegrityStatus = 'ok' | 'tampered' | 'incomplete';
export interface OfflineFindingVerification {
  sourcePath: string; sourceKind: 'document' | 'file' | 'thread'; sectionTitle?: string;
  line: number; text: string; hasCheckMarker: boolean; fromUnsavedBuffer?: boolean; check: FindingCheck;
}
export interface OfflineVerificationReport {
  ok: boolean; verdict: OfflineVerificationVerdict; exitCode: 0 | 1 | 2;
  bundleKind: OfflineBundleKind; sourceKind: 'directory' | 'zip' | 'unknown'; target: string; offline: true;
  integrityStatus: OfflineIntegrityStatus;
  integrity: {
    totalDeclared: number; verifiedCount: number; tamperedCount: number; missingCount: number;
    unsafePathCount: number; totalVerifiedBytes: number;
    tamperedFiles: string[]; missingFiles: string[]; unsafePaths: string[]; artifacts: BundleArtifactVerification[];
  };
  findings: {
    total: number; checkedScopedCount: number; conflictCount: number; incompleteCount: number; uncheckedCount: number;
    exactFieldsCount: number; roundedFieldsCount: number; conflictFieldsCount: number; incompleteFieldsCount: number;
    items: OfflineFindingVerification[];
  };
  tableTransitions: TableTransitionSummary[]; manifestGaps?: string[];
  securityViolations: string[]; errors: string[]; incompleteReasons: string[]; scope: string;
}
export interface VerifyEvidenceOfflineOptions {
  maxBundleBytes?: number; maxManifestBytes?: number; maxEntries?: number; maxFileBytes?: number;
  findingLimits?: Partial<FindingLimits>; profileLimits?: Partial<ProfileDiffLimits>;
  expectedHistoricalSnapshots?: ReadonlyArray<{ path: string; boundVersion?: string }>;
}

const TABLE_FILE_RE = /\.(?:csv|tsv|tab)$/i;
const DECL_FILE_RE = /\.(?:R|r|py|md)$/i;
const FIGURE_FILE_RE = /\.(?:png|jpe?g|svg|pdf|webp)$/i;

async function parseEvidenceExportBundle(
  reader: BundleArchiveReader,
  limits: OfflineVerifyLimits,
): Promise<ParsedOfflineBundle & { manifestGaps: string[] }> {
  const securityViolations = [...reader.securityViolations];
  const manifestRead = await reader.readBytes('evidence.json', limits.maxManifestBytes);
  if (!manifestRead.ok) return { ...emptyParsedBundle('evidence-export', 'evidence.json', securityViolations, [manifestRead.reason]), manifestGaps: [] };
  let totalVerifiedBytes = manifestRead.data.length;

  let manifest: any;
  try { manifest = JSON.parse(manifestRead.data.toString('utf8')); }
  catch { return { ...emptyParsedBundle('evidence-export', 'evidence.json', securityViolations, ['Evidence manifest evidence.json is not valid JSON.'], totalVerifiedBytes), manifestGaps: [] }; }

  const ctx = {
    seenPaths: new Set<string>(), artifacts: [] as BundleArtifactVerification[],
    verifiedBytesByPath: new Map<string, Buffer>(), missingPaths: new Set<string>(),
    securityViolations, manifestErrors: [] as string[], incompleteReasons: [] as string[],
  };
  const logicalFiles = new Map<string, BundleLogicalFile[]>();
  const filesByResourceKey = new Map<string, BundleLogicalFile>();
  const notesSources: BundleNotesSource[] = [];
  const expectedHistories: BundleExpectedHistoryRef[] = [];
  const figureRecords = new Map<string, { path: string; revision?: string; record: any }>();
  const manifestGaps: string[] = Array.isArray(manifest?.selection?.gaps)
    ? manifest.selection.gaps.filter((g: unknown): g is string => typeof g === 'string') : [];

  if (manifest?.format !== 'rho.evidence/1' || manifest?.complete !== true
    || !Array.isArray(manifest?.inventory) || manifest.inventory.length > evidenceExportLimits.maxFiles + 1) {
    ctx.manifestErrors.push('Unsupported or incomplete evidence package manifest.');
  }
  if (!Array.isArray(manifest?.selection?.files)) ctx.manifestErrors.push('Evidence package lacks its selection.files array.');

  let hasIndexHtml = false;
  const inventoryItems = Array.isArray(manifest?.inventory) ? manifest.inventory : [];
  for (const item of inventoryItems) {
    const step = await verifyDeclaredArtifact(reader, {
      rawPath: item?.path, bytes: item?.bytes, sha256: item?.sha256,
      maxFileBytes: limits.maxFileBytes, maxBundleBytes: limits.maxBundleBytes, totalVerifiedBytes,
      manifestLabel: 'evidence.json',
    }, ctx);
    if (step.normalizedPath === 'index.html') hasIndexHtml = true;
    totalVerifiedBytes += step.bytesAdded;
    if (step.limitExceeded) break;
  }
  if (Array.isArray(manifest?.inventory) && !hasIndexHtml) ctx.manifestErrors.push('Evidence package lacks its index.html reader entry.');

  for (const selected of Array.isArray(manifest?.selection?.files) ? manifest.selection.files : []) {
    const ext = /\.[A-Za-z0-9]{1,8}$/.exec(String(selected?.path ?? ''))?.[0] ?? '.bin';
    const expectedPath = `files/${selected?.resource?.id}${ext}`;
    const listed = inventoryItems.find((f: any) => f?.path === expectedPath && f?.sha256 === selected?.resource?.version && f?.bytes === selected?.bytes);
    if (!listed) { ctx.manifestErrors.push(`Selected resource ${selected?.path ?? expectedPath} is missing from verified inventory.`); continue; }
    const logical = normalizeLogicalBundlePath(selected?.provenance?.originalPath ?? selected?.path);
    const artRow = ctx.artifacts.find(a => a.path === expectedPath);
    if (artRow && logical) artRow.logicalPath = logical;
    const data = ctx.verifiedBytesByPath.get(expectedPath);
    if (!data || !logical) continue;

    const entry: BundleLogicalFile = {
      logicalPath: logical, bundlePath: expectedPath, bytes: data, sha256: digest(data),
      resourceId: typeof selected.resource?.id === 'string' ? selected.resource.id : undefined,
      version: typeof selected.resource?.version === 'string' ? selected.resource.version : undefined,
      observedAt: typeof selected.coverage?.observedAt === 'string' ? selected.coverage.observedAt : undefined,
      kind: typeof selected.kind === 'string' ? selected.kind : undefined,
      provenanceInputs: Array.isArray(selected.provenance?.inputs)
        ? selected.provenance.inputs.filter((x: any) => typeof x?.id === 'string' && typeof x?.version === 'string') : undefined,
    };
    addLogicalBundleFile(logicalFiles, entry);
    if (entry.resourceId && entry.version) filesByResourceKey.set(`${entry.resourceId}@${entry.version}`, entry);
    maybeRegisterFigureRecord(figureRecords, logical, data);
  }

  for (const [logical, versions] of logicalFiles.entries()) {
    const sorted = sortLogicalFileVersions(versions);
    logicalFiles.set(logical, sorted);
    const latest = sorted.at(-1);
    if (!latest) continue;
    if (/\.md$/i.test(logical)) {
      const text = latest.bytes.toString('utf8');
      if (isNotesCandidatePath(logical, text)) notesSources.push({ path: logical, source: 'file', content: text, sha256: latest.sha256 });
    }
    if (isSupportedTabularPath(logical) && latest.resourceId) {
      for (const inp of latest.provenanceInputs ?? []) {
        if (inp.id === latest.resourceId && inp.version !== latest.version && !filesByResourceKey.has(`${inp.id}@${inp.version}`)) {
          expectedHistories.push({
            logicalPath: logical, boundVersion: inp.version, boundResourceId: inp.id, currentVersion: latest.version,
            reason: `Historical snapshot ${inp.id}@${inp.version.slice(0, 12)} for ${logical} was not retained in the evidence bundle.`,
          });
        }
      }
    }
  }

  const thread = manifest?.selection?.thread;
  for (const msg of Array.isArray(thread?.messages) ? thread.messages : []) {
    if (typeof msg?.draft?.text === 'string' && /\[check\s/.test(msg.draft.text)) {
      notesSources.push({ path: `thread:${manifest?.selection?.annotationId ?? 'review'}`, source: 'thread', content: msg.draft.text, sha256: digest(msg.draft.text) });
    }
  }
  const tabularPaths = [...logicalFiles.keys()].filter(isSupportedTabularPath);
  const attachMissingHistory = (refId: string, refVersion: string, reason: string) => {
    const matched = [...logicalFiles.entries()].find(([p, vs]) => isSupportedTabularPath(p) && vs.some(v => v.resourceId === refId))
      ?? (tabularPaths.length === 1 ? [tabularPaths[0]!, logicalFiles.get(tabularPaths[0]!)!] as const : undefined);
    if (matched) {
      expectedHistories.push({ logicalPath: matched[0], boundVersion: refVersion, boundResourceId: refId, currentVersion: matched[1].at(-1)?.version, reason });
    }
  };
  for (const decision of Array.isArray(thread?.decisions) ? thread.decisions : []) {
    for (const ref of Array.isArray(decision?.resources) ? decision.resources : []) {
      if (typeof ref?.id !== 'string' || typeof ref?.version !== 'string' || filesByResourceKey.has(`${ref.id}@${ref.version}`)) continue;
      attachMissingHistory(ref.id, ref.version, `Historical snapshot ${ref.id}@${ref.version.slice(0, 12)} referenced by review decision is absent from the evidence bundle.`);
    }
  }
  for (const gap of manifestGaps) {
    const m = /^Selected resource ([^@\s]+)@([a-f0-9]{64}) is unavailable\.$/.exec(gap);
    if (m && !filesByResourceKey.has(`${m[1]}@${m[2]}`)) {
      attachMissingHistory(m[1]!, m[2]!, gap);
    }
  }
  for (const bound of [...(Array.isArray(manifest?.boundSnapshots) ? manifest.boundSnapshots : []), ...(Array.isArray(manifest?.selection?.boundSnapshots) ? manifest.selection.boundSnapshots : [])]) {
    const logical = normalizeLogicalBundlePath(bound?.path);
    if (logical) expectedHistories.push({ logicalPath: logical, boundVersion: typeof bound.boundVersion === 'string' ? bound.boundVersion : undefined, reason: typeof bound.reason === 'string' ? bound.reason : undefined });
  }

  return {
    bundleKind: 'evidence-export', manifestPath: 'evidence.json',
    manifestScope: typeof manifest?.scope === 'string' ? manifest.scope : undefined,
    artifacts: ctx.artifacts, totalVerifiedBytes, securityViolations: ctx.securityViolations,
    manifestErrors: ctx.manifestErrors, incompleteReasons: ctx.incompleteReasons,
    logicalFiles, filesByResourceKey, notesSources, expectedHistories, figureRecords, manifestGaps,
  };
}

function resolveLogicalBundleFile(logicalFiles: ReadonlyMap<string, BundleLogicalFile[]>, citedPath: string) {
  const norm = normalizeLogicalBundlePath(citedPath);
  if (!norm) return null;
  const direct = logicalFiles.get(norm);
  if (direct?.length) return { logicalPath: norm, versions: direct };
  const suffixMatches = [...logicalFiles.entries()].filter(([k, v]) => v.length > 0 && k.endsWith('/' + norm));
  return suffixMatches.length === 1 ? { logicalPath: suffixMatches[0]![0], versions: suffixMatches[0]![1] } : null;
}

async function extractNoteFindings(note: BundleNotesSource) {
  const { notesMeaning } = await import('./notes-meaning.js');
  const extracted: Array<{ sectionTitle?: string; line: number; text: string; source: string; citedPaths: string[] }> = [];
  for (const session of notesMeaning(note.content)) {
    for (const stmt of session.statements) {
      if (stmt.kind === 'finding' || /\[check\s/.test(stmt.source)) {
        extracted.push({ sectionTitle: session.title, line: stmt.line + 1, text: stmt.text, source: stmt.source, citedPaths: [...(stmt.citedPaths ?? stmt.links)] });
      }
    }
  }
  if (!extracted.some(item => /\[check\s/.test(item.source)) && /\[check\s/.test(note.content)) {
    note.content.split(/\r?\n/).forEach((lineText, idx) => {
      const trimmed = lineText.trim();
      if (trimmed && /\[check\s/.test(trimmed)) extracted.push({ line: idx + 1, text: trimmed, source: trimmed, citedPaths: linksOf(trimmed) });
    });
  }
  return extracted;
}

async function evaluateBundleFindings(parsed: ParsedOfflineBundle, options: VerifyEvidenceOfflineOptions) {
  const items: OfflineFindingVerification[] = [];
  const targetsByPath = new Map<string, TableTransitionTargetSpec[]>();

  for (const note of parsed.notesSources) {
    for (const f of await extractNoteFindings(note)) {
      const hasCheckMarker = /\[check\s/.test(f.source);
      const cited = [...new Set([...f.citedPaths, ...linksOf(f.source)])];
      const citedTables = cited.filter(p => TABLE_FILE_RE.test(p));
      let tablePath: string | undefined, tableBytes: Buffer | undefined;
      if (citedTables.length === 1) {
        const resolved = resolveLogicalBundleFile(parsed.logicalFiles, citedTables[0]!);
        tablePath = citedTables[0]!;
        tableBytes = resolved?.versions.at(-1)?.bytes;
        if (hasCheckMarker && resolved) {
          const spec = parseFindingCheckSpec(f.source, options.findingLimits?.fields);
          if (spec?.key) {
            const list = targetsByPath.get(resolved.logicalPath) ?? [];
            list.push({ keyColumn: spec.key.field, rowKeys: [spec.key.value], columns: spec.rowFields.map(rf => rf.field) });
            targetsByPath.set(resolved.logicalPath, list);
          }
        }
      }
      const declarations: Record<string, OfflineFindingDeclarationInput> = {};
      for (const dp of cited.filter(p => DECL_FILE_RE.test(p))) {
        const latest = resolveLogicalBundleFile(parsed.logicalFiles, dp)?.versions.at(-1);
        if (latest) declarations[dp] = { text: latest.bytes.toString('utf8'), language: /\.r$/i.test(dp) ? 'r' : /\.py$/i.test(dp) ? 'python' : 'markdown' };
      }
      const figures: FigureInspectionTarget[] = [];
      for (const fp of cited.filter(p => FIGURE_FILE_RE.test(p))) {
        const fig = parsed.figureRecords.get(normalizeLogicalBundlePath(fp) ?? fp);
        if (fig) figures.push({ path: fp, revision: fig.revision, matchBasis: 'path-mention', record: fig.record });
      }
      const check = hasCheckMarker || figures.length > 0
        ? await evaluateFindingOffline({
          notesSha256: note.sha256, source: f.source, citedPaths: cited,
          ...(tablePath ? { tablePath } : {}), ...(tableBytes ? { tableBytes } : {}),
          ...(Object.keys(declarations).length ? { declarations } : {}), ...(figures.length ? { figures } : {}),
          limits: options.findingLimits, profileLimits: options.profileLimits,
        })
        : uncheckedFindingCheck(note.sha256, f.source);
      items.push({
        sourcePath: note.path, sourceKind: note.source, ...(f.sectionTitle ? { sectionTitle: f.sectionTitle } : {}),
        line: f.line, text: f.text, hasCheckMarker, ...(note.dirty ? { fromUnsavedBuffer: true } : {}), check,
      });
    }
  }
  return { items, targetsByPath };
}

function failedBundleReport(
  target: string, sourceKind: 'directory' | 'zip' | 'unknown', error: string, securityViolations: string[], scope: string,
): OfflineVerificationReport {
  return {
    ok: false, verdict: 'conflict', exitCode: 1, bundleKind: 'unknown', sourceKind, target, offline: true,
    integrityStatus: 'tampered',
    integrity: {
      totalDeclared: 0, verifiedCount: 0, tamperedCount: 0, missingCount: 0,
      unsafePathCount: securityViolations.length, totalVerifiedBytes: 0,
      tamperedFiles: [], missingFiles: [], unsafePaths: [...securityViolations], artifacts: [],
    },
    findings: {
      total: 0, checkedScopedCount: 0, conflictCount: 0, incompleteCount: 0, uncheckedCount: 0,
      exactFieldsCount: 0, roundedFieldsCount: 0, conflictFieldsCount: 0, incompleteFieldsCount: 0, items: [],
    },
    tableTransitions: [], securityViolations, errors: [error], incompleteReasons: [], scope,
  };
}

/** Pure, zero-I/O-write, zero-network, zero-service offline verifier shared across `evidence.export`, `workspace.export`, and `run-export`. */
export async function verifyEvidenceBundleOffline(
  targetPath: string,
  options: VerifyEvidenceOfflineOptions = {},
): Promise<OfflineVerificationReport> {
  const limits: OfflineVerifyLimits = {
    maxBundleBytes: options.maxBundleBytes ?? OFFLINE_VERIFY_LIMITS.maxBundleBytes,
    maxManifestBytes: options.maxManifestBytes ?? OFFLINE_VERIFY_LIMITS.maxManifestBytes,
    maxEntries: options.maxEntries ?? OFFLINE_VERIFY_LIMITS.maxEntries,
    maxFileBytes: options.maxFileBytes ?? OFFLINE_VERIFY_LIMITS.maxFileBytes,
  };
  const opened = await openOfflineBundle(targetPath, limits);
  if ('error' in opened) {
    return failedBundleReport(targetPath, 'unknown', opened.error, opened.securityViolations, 'Bundle could not be opened or validated offline.');
  }

  let parsed: ParsedOfflineBundle, manifestGaps: string[] | undefined;
  if (await opened.has('evidence.json')) {
    const res = await parseEvidenceExportBundle(opened, limits);
    parsed = res; manifestGaps = res.manifestGaps;
  } else if (await opened.has('manifest.json')) {
    parsed = await parseWorkspaceExportBundle(opened, limits);
  } else if (await opened.has('provenance.json')) {
    parsed = await parseRunExportBundle(opened, limits);
  } else {
    return failedBundleReport(
      opened.resolvedTarget, opened.sourceKind,
      'Target does not contain a recognized Rho export manifest (evidence.json, manifest.json, or provenance.json).',
      opened.securityViolations, 'Unrecognized bundle format; offline verification did not pass.',
    );
  }

  const tamperedFiles = parsed.artifacts.filter(a => a.status === 'tampered' || a.status === 'invalid').map(a => a.path);
  const missingFiles = parsed.artifacts.filter(a => a.status === 'missing').map(a => a.path);
  const unsafePaths = parsed.artifacts.filter(a => a.status === 'unsafe-path').map(a => a.path);
  const verifiedCount = parsed.artifacts.filter(a => a.status === 'ok').length;
  const integrityStatus: OfflineIntegrityStatus =
    tamperedFiles.length > 0 || unsafePaths.length > 0 || parsed.securityViolations.length > 0 || parsed.manifestErrors.length > 0
      ? 'tampered'
      : missingFiles.length > 0 || (parsed.bundleKind === 'run-export' && parsed.incompleteReasons.length > 0) ? 'incomplete' : 'ok';

  const { items: findingItems, targetsByPath } = await evaluateBundleFindings(parsed, options);
  const tableTransitions = await evaluateBundleTableTransitions(parsed, targetsByPath, options);
  const checkedScopedCount = findingItems.filter(f => f.check.verdict === 'checked-scoped').length;
  const conflictCount = findingItems.filter(f => f.check.verdict === 'conflict').length;
  const incompleteCount = findingItems.filter(f => f.check.verdict === 'incomplete').length;
  const uncheckedCount = findingItems.filter(f => f.check.verdict === 'unchecked').length;

  const incompleteReasons = [...parsed.incompleteReasons];
  for (const f of findingItems) {
    if (f.check.verdict === 'incomplete') {
      for (const r of f.check.incompleteReasons) if (!incompleteReasons.includes(r)) incompleteReasons.push(r);
      if (f.check.incompleteReasons.length === 0) incompleteReasons.push(`${f.sourcePath}:${f.line}: finding assertion is incomplete.`);
    }
  }
  for (const t of tableTransitions) {
    if (t.historicalSnapshotUnavailable) incompleteReasons.push(`${t.path}: ${t.unavailableReason ?? 'historical snapshot unavailable'}`);
    else if (t.status === 'current-unavailable') incompleteReasons.push(`${t.path}: ${t.unavailableReason ?? 'current table unavailable'}`);
    else if (t.status === 'computed' && !t.exact) incompleteReasons.push(`${t.path}: table transition scan was truncated (${t.oldTruncatedReason ?? t.newTruncatedReason ?? 'limit'}).`);
  }

  const hasConflict = integrityStatus === 'tampered' || conflictCount > 0;
  const hasIncomplete = !hasConflict && (integrityStatus === 'incomplete' || incompleteCount > 0 || incompleteReasons.length > 0);
  const verdict: OfflineVerificationVerdict = hasConflict ? 'conflict' : hasIncomplete ? 'incomplete' : 'verified-scoped';
  const exitCode: 0 | 1 | 2 = verdict === 'verified-scoped' ? 0 : verdict === 'incomplete' ? 2 : 1;

  return {
    ok: verdict === 'verified-scoped', verdict, exitCode,
    bundleKind: parsed.bundleKind, sourceKind: opened.sourceKind, target: opened.resolvedTarget, offline: true, integrityStatus,
    integrity: {
      totalDeclared: parsed.artifacts.length, verifiedCount, tamperedCount: tamperedFiles.length, missingCount: missingFiles.length,
      unsafePathCount: unsafePaths.length + parsed.securityViolations.length, totalVerifiedBytes: parsed.totalVerifiedBytes,
      tamperedFiles, missingFiles, unsafePaths: [...new Set([...unsafePaths, ...parsed.securityViolations])], artifacts: parsed.artifacts,
    },
    findings: {
      total: findingItems.length, checkedScopedCount, conflictCount, incompleteCount, uncheckedCount,
      exactFieldsCount: findingItems.reduce((n, f) => n + f.check.exactFieldsCount, 0),
      roundedFieldsCount: findingItems.reduce((n, f) => n + f.check.roundedFieldsCount, 0),
      conflictFieldsCount: findingItems.reduce((n, f) => n + f.check.conflictFieldsCount, 0),
      incompleteFieldsCount: findingItems.reduce((n, f) => n + f.check.incompleteFieldsCount, 0),
      items: findingItems,
    },
    tableTransitions, ...(manifestGaps ? { manifestGaps } : {}),
    securityViolations: parsed.securityViolations, errors: parsed.manifestErrors, incompleteReasons,
    scope: `Offline verification (${parsed.bundleKind}, ${opened.sourceKind}): checked SHA-256 integrity of ${parsed.artifacts.length} declared artifact(s), ${findingItems.filter(f => f.hasCheckMarker).length} declared [check] finding(s), and ${tableTransitions.length} table transition(s). Covers declared bundle scope only; does not establish unannotated prose, execution replay, or global scientific validity.`,
  };
}
