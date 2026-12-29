import * as fs from 'node:fs/promises';
import path from 'node:path';
import * as zlib from 'node:zlib';
import { atomicBytes, atomicJson, confined, digest, now, requireThat } from '@rho-workspace/plugin-contracts';
import type { ProfileDiffLimits } from '@rho-workspace/plugin-tables/profile-diff';
import type { Operation } from './requests.js';
import { committedOutputs } from './artifact-bindings.js';
import { inventoryOf, scriptThatRan } from './run-evidence.js';
import type { Project } from './state.js';
import {
  isSupportedTabularPath,
  type TableTransitionSummary,
  type TableTransitionTargetSpec,
} from './graph/table-profile-core.js';

// One run, exported: the script that ran, the files it declared and
// a record of where they came from and what was checked, as ordinary files a person opens with
// their own tools. Nothing runs again and nothing is called checked that was not: a declared
// file that was not written, or no longer matches the inventory the run wrote, is named in the
// record and left out. Unsaved text of the script leaves only when the caller chooses it.
export const exportLimits = { maxExportBytes: 512 * 1024 * 1024, maxInventoryBytes: 65536 };
export type Unsaved = 'leave' | 'include';
type State = 'exported' | 'not-written' | 'changed' | 'not-retained' | 'left-out';
export interface ExportEntry {
  role: 'script' | 'unsaved-script' | 'output'; path: string; state: State;
  file?: string; bytes?: number; sha256?: string; check?: string; reason?: string; resource?: { id: string; version: string };
}
interface Documents { summaries(): Promise<Array<{ id: string; path: string; version: number; dirty: boolean }>>; read(id: string): Promise<{ content: string; version: number }> }
interface Resource { id: string; version: string; path: string; bytes?: number; provenance?: { operationId?: string; core?: { requestId?: string } } }
export interface ExportOptions {
  destination?: string; unsaved?: Unsaved; documents?: Documents; resources: Resource[]; maxFileBytes: number;
  // Where a project path is on disk, source folders included.
  sourceFile: (relative: string) => Promise<string>;
  // Facts the caller already words for people: who submitted the run and how it ended.
  submittedBy: string; exit: string | null; projectName: string;
}

const shown = (relative: string) => relative.split(path.sep).join('/');

export async function exportRun(project: Project, run: Operation, options: ExportOptions) {
  const plan = run.plan as any, source = plan?.source ?? {};
  requireThat(plan && typeof plan.code === 'string', 'condition', 'This run has no retained plan, so there is nothing to export.');
  const destination = options.destination ?? 'exports/' + run.operationId;
  requireThat(!destination.split('/').some(part => ['.rho', '.git', '..'].includes(part)), 'scope', 'Choose an export folder inside the project and outside its internal state.');
  const scriptPath = typeof source.path === 'string' ? source.path : null;
  const buffer = scriptPath && options.documents ? (await options.documents.summaries()).find(d => d.path === scriptPath && d.dirty) : undefined;
  requireThat(!buffer || options.unsaved !== undefined, 'condition', `${scriptPath} has unsaved changes. Say whether the export includes them (unsaved: "include") or leaves them out (unsaved: "leave").`, { unsaved: [{ path: scriptPath, version: buffer?.version }] });

  // An export writes only into a folder it creates; the record is written last, so a folder
  // without provenance.json is not a finished export.
  const target = await confined(project.root, destination, true);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await confined(project.root, path.relative(project.root, path.dirname(target)) || '.');
  try { await fs.mkdir(target, { mode: 0o700 }); }
  catch (error: any) { requireThat(error?.code !== 'EEXIST', 'conflict', `${destination} already exists. Choose another folder; an export never writes into an existing one.`, { destination }); throw error; }
  const entries: ExportEntry[] = [];
  let total = 0;
  const put = async (relative: string, bytes: Uint8Array | string) => {
    const data = typeof bytes === 'string' ? Buffer.from(bytes) : Buffer.from(bytes);
    total += data.length;
    requireThat(total <= exportLimits.maxExportBytes, 'limit', 'The export exceeds its byte budget; the files written so far are not a finished export.', { limit: 'maxExportBytes', maximum: exportLimits.maxExportBytes });
    const file = await confined(target, relative, true);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await atomicBytes(file, data);
    return { file: shown(relative), bytes: data.length, sha256: digest(data) };
  };

  // The script that ran, from the run's own record, and how the file on disk compares now.
  if (scriptPath) {
    const name = path.posix.basename(scriptPath.split(path.sep).join('/')), ran = scriptThatRan(plan);
    const onDisk = await options.sourceFile(scriptPath).then(file => fs.readFile(file, 'utf8')).then(text => digest(text) === source.sha256 ? 'the file on disk is the same' : 'the file on disk has changed since', () => 'the file is no longer on disk');
    entries.push(ran === null
      ? { role: 'script', path: scriptPath, state: 'not-retained', sha256: source.sha256, reason: 'The run did not retain the code that ran.' }
      : { role: 'script', path: scriptPath, state: 'exported', ...await put(path.join('script', name), ran), check: `the code this run recorded; ${onDisk}` });
    if (buffer) {
      const stem = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name, extension = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
      if (options.unsaved === 'include') {
        const text = (await options.documents!.read(buffer.id)).content;
        entries.push({ role: 'unsaved-script', path: scriptPath, state: 'exported', ...await put(path.join('script', `${stem}.unsaved${extension}`), text), check: `unsaved text at buffer version ${buffer.version}; it never ran` });
      } else entries.push({ role: 'unsaved-script', path: scriptPath, state: 'left-out', reason: `Unsaved text at buffer version ${buffer.version}, left out by choice.` });
    }
  }

  // Each declared file, as the run left it, checked against the inventory it wrote.
  const current = await inventoryOf(project.root, plan, exportLimits.maxInventoryBytes);
  const replaced = run.integrity?.state === 'verified' && run.integrity.manifestDigest && current?.manifestDigest !== run.integrity.manifestDigest;
  const verified = run.integrity?.state === 'verified';
  const retained = committedOutputs(run);
  const inventory = verified ? retained ?? (!run.binding && !replaced && run.integrity.manifestDigest ? current?.artifacts : undefined) : current?.artifacts;
  const declared: Array<{ path: string }> = Array.isArray(source.artifacts) ? source.artifacts : [];
  for (const d of declared) {
    const relative = typeof plan.output === 'string' ? path.join(plan.output, d.path) : null;
    const file = relative ? await confined(project.root, relative, true).catch(() => null) : null;
    const stat = file ? await fs.lstat(file).catch(() => null) : null;
    if (!stat?.isFile()) { entries.push({ role: 'output', path: d.path, state: 'not-written', reason: 'The run declared this file but did not write it.' }); continue; }
    if (stat.size > options.maxFileBytes) { entries.push({ role: 'output', path: d.path, state: 'left-out', bytes: stat.size, reason: 'Larger than the file byte limit.' }); continue; }
    const data = await fs.readFile(file!), sha256 = digest(data), listed = inventory?.find(x => x.path === d.path);
    if (verified && !listed) {
      entries.push({ role: 'output', path: d.path, state: 'changed', sha256, reason: 'The checked inventory is unavailable or has changed.' });
      continue;
    }
    if (listed && (listed.sha256 !== sha256 || listed.bytes !== data.length)) { entries.push({ role: 'output', path: d.path, state: 'changed', sha256, reason: 'It no longer matches the inventory the run wrote.' }); continue; }
    const registered = options.resources.find(r => r.provenance?.operationId === run.operationId &&
      r.provenance.core?.requestId === run.core?.requestId && r.path === shown(relative!) && r.version === sha256 && r.bytes === data.length);
    if (verified && !registered) {
      entries.push({ role: 'output', path: d.path, state: 'changed', sha256, reason: 'The verified catalog has no matching resource for this request.' });
      continue;
    }
    entries.push({ role: 'output', path: d.path, state: 'exported', ...await put(path.join('outputs', d.path), data),
      check: retained ? 'matches the retained verified version' : listed ? 'matches the inventory the run wrote' : inventory ? 'not listed in the inventory the run wrote; not checked' : 'the run wrote no inventory; not checked',
      ...(registered ? { resource: { id: registered.id, version: registered.version } } : {}) });
  }

  const outputs = entries.filter(e => e.role === 'output');
  const partial = run.execution !== 'completed' || outputs.some(e => e.state !== 'exported');
  const name = (ref: { id?: string; version?: string }) => options.resources.find(r => r.id === ref.id && r.version === ref.version)?.path ?? `${ref.id}@${ref.version}`;
  const args = (Array.isArray(run.request?.input?.args) ? run.request.input.args : []).map((arg: any) => typeof arg === 'string' ? arg : arg?.resource ? { resource: arg.resource, path: name(arg.resource) } : arg);
  const inputs = (Array.isArray(source.inputs) ? source.inputs : []).map((ref: any) => ({ ...ref, path: name(ref) }));
  const record = {
    schemaVersion: 1, complete: true, exportedAt: now(), project: { id: project.id, name: options.projectName },
    run: { operationId: run.operationId, action: run.action, actionVersion: run.actionVersion, submittedBy: options.submittedBy, acceptedAt: run.acceptedAt, execution: run.execution, exit: options.exit, repairOf: (run as any).repairOf ?? null },
    script: scriptPath ? { path: scriptPath, sha256: source.sha256 ?? null } : null, args, inputs, partial,
    files: entries, ...(run.evidence ? { evidence: run.evidence } : {}),
    checks: {
      bytes: 'Each exported file has its SHA-256 here, taken as it was written.',
      inventory: replaced ? 'The live inventory changed or is missing. Only retained checks apply.' : inventory ? 'The run wrote an inventory; each output says whether it matches.' : 'The run wrote no inventory, so no output was checked against one.',
      integrity: run.integrity?.state ?? 'unchecked', domain: run.domain?.state === 'checked' ? 'A domain check was recorded.' : 'No domain check was recorded.',
      scope: 'No run establishes that a statistical result is correct.'
    }
  };
  await atomicBytes(path.join(target, 'PROVENANCE.md'), provenanceText(record));
  await atomicJson(path.join(target, 'provenance.json'), record);
  return { destination: shown(destination), state: 'complete' as const, partial, exported: entries.filter(e => e.state === 'exported').length, files: entries, provenanceDigest: digest(await fs.readFile(path.join(target, 'provenance.json'))) };
}

// The same record for a person reading the folder without Rho.
function provenanceText(r: any) {
  const line = (e: ExportEntry) => `- ${e.file ?? e.path}: ${e.state === 'exported' ? `${e.bytes} bytes, SHA-256 ${e.sha256}; ${e.check}` : `${e.state.replace('-', ' ')}. ${e.reason}`}${e.resource ? ` (registered version ${e.resource.version.slice(0, 12)})` : ''}`;
  const by = (role: string) => r.files.filter((e: ExportEntry) => e.role === role);
  return [
    `# ${r.run.operationId}${r.partial ? ' (partial)' : ''}`, '',
    `Exported from the Rho project ${r.project.name} at ${r.exportedAt}.`,
    `${r.run.action} ${r.run.actionVersion}, submitted by ${r.run.submittedBy} at ${r.run.acceptedAt}: ${r.run.execution}${r.run.exit ? `, ${r.run.exit}` : ''}.${r.run.repairOf ? ` It repairs ${r.run.repairOf}.` : ''}`, '',
    '## Script', ...[...by('script'), ...by('unsaved-script')].map(line),
    ...(r.args.length ? ['', `Arguments: ${r.args.map((a: any) => typeof a === 'string' ? a : a.path).join(' ')}`] : []),
    ...(r.inputs.length ? ['', '## Inputs', ...r.inputs.map((i: any) => `- ${i.path} (version ${String(i.version).slice(0, 12)})`)] : []),
    '', '## Outputs', ...(by('output').length ? by('output').map(line) : ['- The run declared no output files.']),
    '', '## What was checked', `- ${r.checks.bytes}`, `- ${r.checks.inventory}`, `- ${r.checks.domain}`, `- ${r.checks.scope}`, ''
  ].join('\n');
}

// --- Pure Read-Only Offline Bundle Loader & Workspace/Run Export Adapters (WP-17) ---
// Protected resources: in-memory archive heap (`maxBundleBytes`, `maxFileBytes`),
// manifest JSON heap (`maxManifestBytes`), and entry count (`maxEntries`).
// Zero disk writes, zero network calls, zero service/Host/kernel wakeups.

export const OFFLINE_VERIFY_LIMITS = {
  maxBundleBytes: 512 * 1024 * 1024,
  maxManifestBytes: 4 * 1024 * 1024,
  maxEntries: 2048,
  maxFileBytes: 64 * 1024 * 1024,
} as const;

export type OfflineVerifyLimits = {
  maxBundleBytes: number;
  maxManifestBytes: number;
  maxEntries: number;
  maxFileBytes: number;
};

export type OfflineBundleKind = 'evidence-export' | 'workspace-export' | 'run-export' | 'unknown';

export interface BundleArtifactVerification {
  path: string;
  logicalPath?: string;
  status: 'ok' | 'tampered' | 'missing' | 'unsafe-path' | 'invalid';
  expectedBytes?: number;
  actualBytes?: number;
  expectedSha256?: string;
  actualSha256?: string;
  reason?: string;
}

export interface BundleLogicalFile {
  logicalPath: string;
  bundlePath: string;
  bytes: Buffer;
  sha256: string;
  resourceId?: string;
  version?: string;
  observedAt?: string;
  kind?: string;
  dirty?: boolean;
  provenanceInputs?: Array<{ id: string; version: string }>;
}

export interface BundleNotesSource {
  path: string;
  source: 'document' | 'file' | 'thread';
  content: string;
  sha256: string;
  dirty?: boolean;
}

export interface BundleExpectedHistoryRef {
  logicalPath: string;
  boundVersion?: string;
  boundResourceId?: string;
  currentVersion?: string;
  reason?: string;
}

export interface ParsedOfflineBundle {
  bundleKind: OfflineBundleKind;
  manifestPath: string;
  manifestScope?: string;
  artifacts: BundleArtifactVerification[];
  totalVerifiedBytes: number;
  securityViolations: string[];
  manifestErrors: string[];
  incompleteReasons: string[];
  logicalFiles: Map<string, BundleLogicalFile[]>;
  filesByResourceKey: Map<string, BundleLogicalFile>;
  notesSources: BundleNotesSource[];
  expectedHistories: BundleExpectedHistoryRef[];
  figureRecords: Map<string, { path: string; revision?: string; record: any }>;
}

export interface BundleArchiveReader {
  sourceKind: 'directory' | 'zip';
  resolvedTarget: string;
  has(relPath: string): Promise<boolean>;
  readBytes(relPath: string, maxBytes?: number): Promise<{ ok: true; data: Buffer } | { ok: false; missing?: boolean; unsafe?: boolean; reason: string }>;
  securityViolations: string[];
}

const SHA256_RE = /^[a-f0-9]{64}$/;
const MANIFEST_NAMES = new Set(['evidence.json', 'manifest.json', 'provenance.json']);

/** Strict path safety validation for manifest entries and ZIP archive member names (blocks zip-slip/traversal/internal dirs). */
export function validateSafeBundlePath(rawPath: unknown): { ok: true; normalized: string } | { ok: false; reason: string } {
  if (typeof rawPath !== 'string' || !rawPath.length || rawPath.length > 512) {
    return { ok: false, reason: 'Bundle path must be a non-empty string up to 512 characters.' };
  }
  if (/[\x00-\x1f\x7f]/.test(rawPath)) {
    return { ok: false, reason: `Bundle path contains control characters: ${JSON.stringify(rawPath)}` };
  }
  if (rawPath.includes('\\')) {
    return { ok: false, reason: `Bundle path contains unsafe backslash separator: ${rawPath}` };
  }
  if (rawPath.startsWith('/') || /^[A-Za-z]:/.test(rawPath)) {
    return { ok: false, reason: `Bundle path must be relative, not absolute: ${rawPath}` };
  }
  if (rawPath.endsWith('/')) {
    return { ok: false, reason: `Bundle file path must not end with "/": ${rawPath}` };
  }
  const parts = rawPath.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      return { ok: false, reason: `Bundle path traversal or empty segment rejected: ${rawPath}` };
    }
    if (part === '.rho' || part === '.git') {
      return { ok: false, reason: `Bundle path references forbidden internal directory "${part}": ${rawPath}` };
    }
  }
  return { ok: true, normalized: parts.join('/') };
}

export function normalizeLogicalBundlePath(rawPath: unknown): string | null {
  if (typeof rawPath !== 'string') return null;
  const cleaned = rawPath.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const checked = validateSafeBundlePath(cleaned);
  return checked.ok ? checked.normalized : null;
}

interface ParsedZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function parseZipInMemory(
  archiveBytes: Buffer,
  limits: OfflineVerifyLimits,
): { entries: Map<string, ParsedZipEntry>; securityViolations: string[]; error?: string } {
  const securityViolations: string[] = [];
  if (archiveBytes.length < 22) return { entries: new Map(), securityViolations, error: 'Archive is too small to be a valid ZIP file.' };

  const tailStart = Math.max(0, archiveBytes.length - 65557);
  let eocdPos = -1;
  for (let i = archiveBytes.length - 22; i >= tailStart; i--) {
    if (archiveBytes.readUInt32LE(i) === 0x06054b50) { eocdPos = i; break; }
  }
  if (eocdPos < 0) return { entries: new Map(), securityViolations, error: 'ZIP end-of-central-directory record not found.' };

  const cdSize = archiveBytes.readUInt32LE(eocdPos + 12);
  const cdOffset = archiveBytes.readUInt32LE(eocdPos + 16);
  if (cdSize === 0 || cdOffset + cdSize > archiveBytes.length) {
    return { entries: new Map(), securityViolations, error: 'ZIP central directory bounds are invalid.' };
  }

  const rawEntries: ParsedZipEntry[] = [];
  const seenRaw = new Set<string>();
  let totalUncompressed = 0;
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  while (pos + 46 <= cdEnd) {
    if (archiveBytes.readUInt32LE(pos) !== 0x02014b50) {
      return { entries: new Map(), securityViolations, error: 'Corrupt ZIP central directory header.' };
    }
    const method = archiveBytes.readUInt16LE(pos + 10);
    const compressedSize = archiveBytes.readUInt32LE(pos + 20);
    const uncompressedSize = archiveBytes.readUInt32LE(pos + 24);
    const nameLen = archiveBytes.readUInt16LE(pos + 28);
    const extraLen = archiveBytes.readUInt16LE(pos + 30);
    const commentLen = archiveBytes.readUInt16LE(pos + 32);
    const externalAttr = archiveBytes.readUInt32LE(pos + 38);
    const localHeaderOffset = archiveBytes.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen > cdEnd) {
      return { entries: new Map(), securityViolations, error: 'Truncated ZIP entry header.' };
    }
    const rawName = archiveBytes.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    const isDir = rawName.endsWith('/');
    const unixMode = (externalAttr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      securityViolations.push(`ZIP symlink entry rejected: ${rawName}`);
      continue;
    }
    const probe = isDir ? rawName.slice(0, -1) : rawName;
    if (isDir && !probe) continue;
    const safe = validateSafeBundlePath(probe);
    if (!safe.ok) {
      securityViolations.push(`ZIP path violation (${rawName}): ${safe.reason}`);
      continue;
    }
    if (isDir) continue;
    if (seenRaw.has(safe.normalized)) {
      securityViolations.push(`Duplicate ZIP entry rejected: ${safe.normalized}`);
      continue;
    }
    seenRaw.add(safe.normalized);
    if (rawEntries.length >= limits.maxEntries) {
      return { entries: new Map(), securityViolations, error: `ZIP archive exceeds ${limits.maxEntries} entry limit.` };
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > limits.maxBundleBytes) {
      return { entries: new Map(), securityViolations, error: `ZIP uncompressed payload exceeds ${limits.maxBundleBytes} byte limit.` };
    }
    rawEntries.push({ name: safe.normalized, method, compressedSize, uncompressedSize, localHeaderOffset });
  }

  // If all entries sit inside a single top-level wrapper folder holding a manifest, strip that wrapper cleanly.
  let stripPrefix = '';
  const hasRootManifest = rawEntries.some(e => MANIFEST_NAMES.has(e.name));
  if (!hasRootManifest && rawEntries.length > 0) {
    const firstParts = rawEntries[0]!.name.split('/');
    if (firstParts.length >= 2) {
      const candidate = firstParts[0]! + '/';
      if (rawEntries.every(e => e.name.startsWith(candidate))
        && rawEntries.some(e => MANIFEST_NAMES.has(e.name.slice(candidate.length)))) {
        stripPrefix = candidate;
      }
    }
  }

  const entries = new Map<string, ParsedZipEntry>();
  for (const e of rawEntries) {
    const logical = stripPrefix ? e.name.slice(stripPrefix.length) : e.name;
    entries.set(logical, { ...e, name: logical });
  }
  return { entries, securityViolations };
}

function inflateZipEntry(archiveBytes: Buffer, entry: ParsedZipEntry, maxBytes: number): { ok: true; data: Buffer } | { ok: false; reason: string } {
  if (entry.uncompressedSize > maxBytes) {
    return { ok: false, reason: `ZIP entry ${entry.name} exceeds byte limit (${maxBytes}).` };
  }
  if (entry.localHeaderOffset + 30 > archiveBytes.length
    || archiveBytes.readUInt32LE(entry.localHeaderOffset) !== 0x04034b50) {
    return { ok: false, reason: `ZIP entry ${entry.name} has an invalid local header.` };
  }
  const nameLen = archiveBytes.readUInt16LE(entry.localHeaderOffset + 26);
  const extraLen = archiveBytes.readUInt16LE(entry.localHeaderOffset + 28);
  const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > archiveBytes.length) {
    return { ok: false, reason: `ZIP entry ${entry.name} is truncated.` };
  }
  const slice = archiveBytes.subarray(dataStart, dataEnd);
  if (entry.method === 0) {
    if (slice.length !== entry.uncompressedSize) {
      return { ok: false, reason: `ZIP stored entry ${entry.name} size mismatch.` };
    }
    return { ok: true, data: Buffer.from(slice) };
  }
  if (entry.method === 8) {
    try {
      const out = zlib.inflateRawSync(slice, { maxOutputLength: maxBytes });
      if (out.length !== entry.uncompressedSize) {
        return { ok: false, reason: `ZIP deflated entry ${entry.name} uncompressed size mismatch.` };
      }
      return { ok: true, data: out };
    } catch {
      return { ok: false, reason: `ZIP entry ${entry.name} failed deflate decompression or exceeded size limit.` };
    }
  }
  return { ok: false, reason: `Unsupported ZIP compression method ${entry.method} for ${entry.name}.` };
}

/** Open a directory, manifest JSON file, or in-memory ZIP archive strictly read-only. */
export async function openOfflineBundle(
  targetPath: string,
  partialLimits: Partial<OfflineVerifyLimits> = {},
): Promise<BundleArchiveReader | { error: string; securityViolations: string[] }> {
  const limits: OfflineVerifyLimits = { ...OFFLINE_VERIFY_LIMITS, ...partialLimits };
  let resolved: string;
  let stat;
  try {
    resolved = await fs.realpath(targetPath);
    stat = await fs.stat(resolved);
  } catch (err: any) {
    return { error: `Bundle target is unavailable: ${err?.message ?? targetPath}`, securityViolations: [] };
  }

  let dirRoot: string | null = null;
  if (stat.isDirectory()) {
    dirRoot = resolved;
  } else if (stat.isFile()) {
    const base = path.basename(resolved);
    if (MANIFEST_NAMES.has(base)) {
      dirRoot = path.dirname(resolved);
    } else {
      if (stat.size > limits.maxBundleBytes) {
        return { error: `Archive exceeds maximum byte budget (${limits.maxBundleBytes}).`, securityViolations: [] };
      }
      const bytes = await fs.readFile(resolved);
      const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05);
      if (!isZip) {
        return { error: `Unsupported bundle file: ${base}. Expected an export directory, manifest JSON, or ZIP archive.`, securityViolations: [] };
      }
      const parsed = parseZipInMemory(bytes, limits);
      if (parsed.error) return { error: parsed.error, securityViolations: parsed.securityViolations };
      return {
        sourceKind: 'zip',
        resolvedTarget: resolved,
        securityViolations: parsed.securityViolations,
        async has(relPath) {
          const safe = validateSafeBundlePath(relPath);
          return safe.ok && parsed.entries.has(safe.normalized);
        },
        async readBytes(relPath, maxBytes = limits.maxFileBytes) {
          const safe = validateSafeBundlePath(relPath);
          if (!safe.ok) return { ok: false, unsafe: true, reason: safe.reason };
          const entry = parsed.entries.get(safe.normalized);
          if (!entry) return { ok: false, missing: true, reason: `Missing archive entry: ${safe.normalized}` };
          return inflateZipEntry(bytes, entry, maxBytes);
        },
      };
    }
  } else {
    return { error: 'Bundle target must be a directory, manifest JSON, or ZIP archive.', securityViolations: [] };
  }

  const rootDir = dirRoot!;
  const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : rootDir + path.sep;
  return {
    sourceKind: 'directory',
    resolvedTarget: rootDir,
    securityViolations: [],
    async has(relPath) {
      const safe = validateSafeBundlePath(relPath);
      if (!safe.ok) return false;
      const full = path.resolve(rootDir, safe.normalized);
      if (!full.startsWith(rootPrefix)) return false;
      const st = await fs.lstat(full).catch(() => null);
      return Boolean(st && !st.isSymbolicLink() && st.isFile());
    },
    async readBytes(relPath, maxBytes = limits.maxFileBytes) {
      const safe = validateSafeBundlePath(relPath);
      if (!safe.ok) return { ok: false, unsafe: true, reason: safe.reason };
      const full = path.resolve(rootDir, safe.normalized);
      if (!full.startsWith(rootPrefix)) {
        return { ok: false, unsafe: true, reason: `Resolved path escapes bundle root: ${relPath}` };
      }
      const st = await fs.lstat(full).catch(() => null);
      if (!st) return { ok: false, missing: true, reason: `Missing file: ${safe.normalized}` };
      if (st.isSymbolicLink() || !st.isFile()) {
        return { ok: false, unsafe: true, reason: `Symlink or non-regular file rejected: ${safe.normalized}` };
      }
      const real = await fs.realpath(full).catch(() => '');
      if (real !== full) {
        return { ok: false, unsafe: true, reason: `Path resolves outside bundle root via symlink: ${safe.normalized}` };
      }
      if (st.size > maxBytes) {
        return { ok: false, reason: `File ${safe.normalized} exceeds byte limit (${maxBytes}).` };
      }
      const data = await fs.readFile(full);
      return { ok: true, data };
    },
  };
}

export function addLogicalBundleFile(map: Map<string, BundleLogicalFile[]>, file: BundleLogicalFile): void {
  const list = map.get(file.logicalPath) ?? [];
  if (!list.some(existing => existing.sha256 === file.sha256 && existing.bundlePath === file.bundlePath)) {
    list.push(file);
    map.set(file.logicalPath, list);
  }
}

export function sortLogicalFileVersions(versions: BundleLogicalFile[]): BundleLogicalFile[] {
  if (versions.length <= 1) return versions;
  return [...versions].sort((a, b) => {
    const aIsInputOfB = b.provenanceInputs?.some(inp =>
      (a.resourceId && inp.id === a.resourceId && inp.version === a.version) || inp.version === a.sha256,
    );
    const bIsInputOfA = a.provenanceInputs?.some(inp =>
      (b.resourceId && inp.id === b.resourceId && inp.version === b.version) || inp.version === b.sha256,
    );
    if (aIsInputOfB && !bIsInputOfA) return -1;
    if (bIsInputOfA && !aIsInputOfB) return 1;
    if (a.observedAt && b.observedAt && a.observedAt !== b.observedAt) {
      return a.observedAt.localeCompare(b.observedAt);
    }
    return 0;
  });
}

export function maybeRegisterFigureRecord(
  figureRecords: Map<string, { path: string; revision?: string; record: any }>,
  logicalPath: string,
  bytes: Buffer,
): void {
  if (!/\.json$/i.test(logicalPath) || bytes.length > 2 * 1024 * 1024) return;
  try {
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (parsed?.schema === 'rho.figure/1' && parsed?.figure && Array.isArray(parsed.figure.layers)) {
      const targetPath = normalizeLogicalBundlePath(parsed.path ?? logicalPath.replace(/\.json$/i, '')) ?? logicalPath;
      figureRecords.set(targetPath, { path: targetPath, revision: typeof parsed.revision === 'string' ? parsed.revision : undefined, record: parsed });
    }
  } catch { /* non-figure JSON */ }
}

export function isNotesCandidatePath(logicalPath: string, content: string): boolean {
  const base = path.posix.basename(logicalPath).toLowerCase();
  if (base === 'project-notes.md' || base.endsWith('notes.md')) return true;
  return /\.md$/i.test(logicalPath) && /\[check\s/.test(content);
}

/** Shared single-artifact byte & SHA-256 verification helper for all bundle adapters. */
export async function verifyDeclaredArtifact(
  reader: BundleArchiveReader,
  spec: {
    rawPath: unknown; bytes: unknown; sha256: unknown; logicalPath?: string;
    maxFileBytes: number; maxBundleBytes: number; totalVerifiedBytes: number;
    required?: boolean; manifestLabel: string;
  },
  ctx: {
    seenPaths: Set<string>;
    artifacts: BundleArtifactVerification[];
    verifiedBytesByPath: Map<string, Buffer>;
    missingPaths: Set<string>;
    securityViolations: string[];
    manifestErrors: string[];
    incompleteReasons: string[];
  },
): Promise<{ normalizedPath: string | null; bytesAdded: number; limitExceeded?: boolean }> {
  const safe = validateSafeBundlePath(spec.rawPath);
  if (!safe.ok) {
    ctx.securityViolations.push(safe.reason);
    ctx.artifacts.push({ path: String(spec.rawPath ?? ''), status: 'unsafe-path', reason: safe.reason });
    return { normalizedPath: null, bytesAdded: 0 };
  }
  const rel = safe.normalized;
  if (ctx.seenPaths.has(rel)) {
    ctx.manifestErrors.push(`Duplicate entry path in ${spec.manifestLabel}: ${rel}`);
    ctx.artifacts.push({ path: rel, status: 'invalid', reason: `Duplicate entry in ${spec.manifestLabel}.` });
    return { normalizedPath: rel, bytesAdded: 0 };
  }
  ctx.seenPaths.add(rel);
  const logical = spec.logicalPath ? { logicalPath: spec.logicalPath } : {};
  if (!Number.isSafeInteger(spec.bytes) || (spec.bytes as number) < 0 || typeof spec.sha256 !== 'string' || !SHA256_RE.test(spec.sha256)) {
    ctx.manifestErrors.push(`Invalid bytes or SHA-256 metadata for ${rel}.`);
    ctx.artifacts.push({ path: rel, ...logical, status: 'invalid', reason: `Invalid bytes or sha256 field in ${spec.manifestLabel}.` });
    return { normalizedPath: rel, bytesAdded: 0 };
  }
  const expectedBytes = spec.bytes as number;
  const expectedSha256 = spec.sha256;
  if (spec.totalVerifiedBytes + expectedBytes > spec.maxBundleBytes) {
    ctx.manifestErrors.push(`Bundle exceeds ${spec.maxBundleBytes} byte limit.`);
    return { normalizedPath: rel, bytesAdded: 0, limitExceeded: true };
  }
  const read = await reader.readBytes(rel, spec.maxFileBytes);
  if (!read.ok) {
    if (read.unsafe) {
      ctx.securityViolations.push(read.reason);
      ctx.artifacts.push({ path: rel, ...logical, status: 'unsafe-path', expectedBytes, expectedSha256, reason: read.reason });
    } else if (read.missing) {
      ctx.missingPaths.add(rel);
      if (spec.required) {
        ctx.manifestErrors.push(`Required ${rel} is missing from bundle.`);
        ctx.artifacts.push({ path: rel, ...logical, status: 'tampered', expectedBytes, expectedSha256, reason: `Required ${rel} is missing.` });
      } else {
        ctx.incompleteReasons.push(`Declared artifact missing from bundle: ${rel}`);
        ctx.artifacts.push({ path: rel, ...logical, status: 'missing', expectedBytes, expectedSha256, reason: read.reason });
      }
    } else {
      ctx.manifestErrors.push(read.reason);
      ctx.artifacts.push({ path: rel, ...logical, status: 'invalid', expectedBytes, expectedSha256, reason: read.reason });
    }
    return { normalizedPath: rel, bytesAdded: 0 };
  }
  const actualSha = digest(read.data);
  if (read.data.length !== expectedBytes || actualSha !== expectedSha256) {
    ctx.artifacts.push({
      path: rel, ...logical, status: 'tampered',
      expectedBytes, actualBytes: read.data.length, expectedSha256, actualSha256: actualSha,
      reason: read.data.length !== expectedBytes
        ? `Byte length mismatch (expected ${expectedBytes}, actual ${read.data.length}).`
        : `SHA-256 digest mismatch (expected ${expectedSha256}, actual ${actualSha}).`,
    });
    return { normalizedPath: rel, bytesAdded: read.data.length };
  }
  ctx.verifiedBytesByPath.set(rel, read.data);
  ctx.artifacts.push({ path: rel, ...logical, status: 'ok', expectedBytes, actualBytes: read.data.length, expectedSha256, actualSha256: actualSha });
  return { normalizedPath: rel, bytesAdded: read.data.length };
}

export function emptyParsedBundle(
  bundleKind: OfflineBundleKind,
  manifestPath: string,
  securityViolations: string[],
  manifestErrors: string[] = [],
  totalVerifiedBytes = 0,
): ParsedOfflineBundle {
  return {
    bundleKind, manifestPath, artifacts: [], totalVerifiedBytes,
    securityViolations, manifestErrors, incompleteReasons: [],
    logicalFiles: new Map(), filesByResourceKey: new Map(),
    notesSources: [], expectedHistories: [], figureRecords: new Map(),
  };
}

/** Verify a `workspace.export` archive (`manifest.json` + `workspace.json` + `artifacts/`). */
export async function parseWorkspaceExportBundle(
  reader: BundleArchiveReader,
  limits: OfflineVerifyLimits,
): Promise<ParsedOfflineBundle> {
  const securityViolations = [...reader.securityViolations];
  const manifestRead = await reader.readBytes('manifest.json', limits.maxManifestBytes);
  if (!manifestRead.ok) return emptyParsedBundle('workspace-export', 'manifest.json', securityViolations, [manifestRead.reason]);
  let totalVerifiedBytes = manifestRead.data.length;

  let manifest: any;
  try { manifest = JSON.parse(manifestRead.data.toString('utf8')); }
  catch { return emptyParsedBundle('workspace-export', 'manifest.json', securityViolations, ['Workspace manifest.json is not valid JSON.'], totalVerifiedBytes); }

  const ctx = {
    seenPaths: new Set<string>(),
    artifacts: [] as BundleArtifactVerification[],
    verifiedBytesByPath: new Map<string, Buffer>(),
    missingPaths: new Set<string>(),
    securityViolations,
    manifestErrors: [] as string[],
    incompleteReasons: [] as string[],
  };
  const logicalFiles = new Map<string, BundleLogicalFile[]>();
  const filesByResourceKey = new Map<string, BundleLogicalFile>();
  const notesSources: BundleNotesSource[] = [];
  const expectedHistories: BundleExpectedHistoryRef[] = [];
  const figureRecords = new Map<string, { path: string; revision?: string; record: any }>();

  if (![1, 2, 3].includes(manifest?.schemaVersion) || manifest?.complete !== true || !Array.isArray(manifest?.inventory)) {
    ctx.manifestErrors.push('Unsupported or incomplete workspace export manifest.');
  } else if (manifest.inventory.length > limits.maxEntries) {
    ctx.manifestErrors.push(`Workspace export inventory exceeds ${limits.maxEntries} entry limit.`);
  }

  let workspaceEntries = 0;
  for (const item of Array.isArray(manifest?.inventory) ? manifest.inventory : []) {
    const isWs = item?.path === 'workspace.json' && !item?.resource;
    if (isWs) workspaceEntries++;
    const step = await verifyDeclaredArtifact(reader, {
      rawPath: item?.path, bytes: item?.bytes, sha256: item?.sha256,
      maxFileBytes: isWs ? limits.maxManifestBytes * 8 : limits.maxFileBytes,
      maxBundleBytes: limits.maxBundleBytes, totalVerifiedBytes,
      required: isWs, manifestLabel: 'manifest.json',
    }, ctx);
    totalVerifiedBytes += step.bytesAdded;
    if (step.limitExceeded) break;
  }
  if (workspaceEntries !== 1) ctx.manifestErrors.push('Workspace metadata (workspace.json) must appear exactly once in manifest.json inventory.');

  const wsBytes = ctx.verifiedBytesByPath.get('workspace.json');
  if (wsBytes) {
    let workspace: any;
    try { workspace = JSON.parse(wsBytes.toString('utf8')); }
    catch { ctx.manifestErrors.push('workspace.json is not valid JSON.'); }
    if (workspace) {
      if (workspace.schemaVersion !== manifest.schemaVersion || !Array.isArray(workspace.documents) || !Array.isArray(workspace.resources)) {
        ctx.manifestErrors.push('workspace.json does not match manifest schemaVersion or lacks documents/resources arrays.');
      } else {
        const missingByPath = new Map<string, Array<{ id: string; version: string }>>();
        for (const r of workspace.resources) {
          const logical = normalizeLogicalBundlePath(r?.provenance?.originalPath ?? r?.path);
          if (!logical) continue;
          const entryPath = `artifacts/${r.id}-${r.version}`;
          const data = ctx.verifiedBytesByPath.get(entryPath);
          const artRow = ctx.artifacts.find(a => a.path === entryPath);
          if (artRow) artRow.logicalPath = logical;
          if (!data) {
            if (ctx.missingPaths.has(entryPath) || !artRow) {
              const list = missingByPath.get(logical) ?? [];
              list.push({ id: String(r.id), version: String(r.version) });
              missingByPath.set(logical, list);
            }
            continue;
          }
          const fileEntry: BundleLogicalFile = {
            logicalPath: logical, bundlePath: entryPath, bytes: data, sha256: digest(data),
            resourceId: typeof r.id === 'string' ? r.id : undefined,
            version: typeof r.version === 'string' ? r.version : undefined,
            observedAt: typeof r.coverage?.observedAt === 'string' ? r.coverage.observedAt : undefined,
            kind: typeof r.kind === 'string' ? r.kind : undefined,
            provenanceInputs: Array.isArray(r.provenance?.inputs)
              ? r.provenance.inputs.filter((x: any) => typeof x?.id === 'string' && typeof x?.version === 'string') : undefined,
          };
          addLogicalBundleFile(logicalFiles, fileEntry);
          if (fileEntry.resourceId && fileEntry.version) filesByResourceKey.set(`${fileEntry.resourceId}@${fileEntry.version}`, fileEntry);
          maybeRegisterFigureRecord(figureRecords, logical, data);
        }
        for (const [logical, versions] of logicalFiles.entries()) logicalFiles.set(logical, sortLogicalFileVersions(versions));
        for (const [logical, missingList] of missingByPath.entries()) {
          const present = logicalFiles.get(logical);
          if (present?.length) {
            for (const m of missingList) {
              expectedHistories.push({
                logicalPath: logical, boundVersion: m.version, boundResourceId: m.id,
                currentVersion: present.at(-1)?.version,
                reason: `Historical resource snapshot ${m.id}@${m.version.slice(0, 12)} for ${logical} is missing from archive.`,
              });
            }
          }
        }
        for (const doc of workspace.documents) {
          if (typeof doc?.path !== 'string' || typeof doc?.content !== 'string') continue;
          const logical = normalizeLogicalBundlePath(doc.path);
          if (!logical) continue;
          const buf = Buffer.from(doc.content, 'utf8'), sha = digest(buf);
          if (isNotesCandidatePath(logical, doc.content)) {
            notesSources.push({ path: logical, source: 'document', content: doc.content, sha256: sha, dirty: Boolean(doc.dirty) });
          } else {
            addLogicalBundleFile(logicalFiles, { logicalPath: logical, bundlePath: `workspace.json#document:${doc.id ?? logical}`, bytes: buf, sha256: sha, dirty: Boolean(doc.dirty) });
          }
        }
        for (const [logical, versions] of logicalFiles.entries()) {
          const latest = versions.at(-1);
          if (!latest || !/\.md$/i.test(logical) || notesSources.some(n => n.path === logical)) continue;
          const text = latest.bytes.toString('utf8');
          if (isNotesCandidatePath(logical, text)) notesSources.push({ path: logical, source: 'file', content: text, sha256: latest.sha256 });
        }
        for (const thread of Array.isArray(workspace.annotations) ? workspace.annotations : []) {
          for (const msg of thread?.messages ?? []) {
            if (typeof msg?.draft?.text === 'string' && /\[check\s/.test(msg.draft.text)) {
              notesSources.push({ path: `annotation:${thread.annotationId ?? 'thread'}`, source: 'thread', content: msg.draft.text, sha256: digest(msg.draft.text) });
            }
          }
        }
        for (const bound of Array.isArray(manifest.boundSnapshots) ? manifest.boundSnapshots : []) {
          const logical = normalizeLogicalBundlePath(bound?.path);
          if (logical) expectedHistories.push({ logicalPath: logical, boundVersion: typeof bound.boundVersion === 'string' ? bound.boundVersion : undefined, reason: typeof bound.reason === 'string' ? bound.reason : undefined });
        }
      }
    }
  }

  return {
    bundleKind: 'workspace-export', manifestPath: 'manifest.json',
    manifestScope: typeof manifest?.scope === 'string' ? manifest.scope : undefined,
    artifacts: ctx.artifacts, totalVerifiedBytes, securityViolations: ctx.securityViolations,
    manifestErrors: ctx.manifestErrors, incompleteReasons: ctx.incompleteReasons,
    logicalFiles, filesByResourceKey, notesSources, expectedHistories, figureRecords,
  };
}

/** Verify a `run-export` folder or ZIP archive (`provenance.json` + `script/` + `outputs/`). */
export async function parseRunExportBundle(
  reader: BundleArchiveReader,
  limits: OfflineVerifyLimits,
): Promise<ParsedOfflineBundle> {
  const securityViolations = [...reader.securityViolations];
  const readManifest = await reader.readBytes('provenance.json', limits.maxManifestBytes);
  if (!readManifest.ok) return emptyParsedBundle('run-export', 'provenance.json', securityViolations, [readManifest.reason]);
  let totalVerifiedBytes = readManifest.data.length;

  let record: any;
  try { record = JSON.parse(readManifest.data.toString('utf8')); }
  catch { return emptyParsedBundle('run-export', 'provenance.json', securityViolations, ['Run export provenance.json is not valid JSON.'], totalVerifiedBytes); }

  const ctx = {
    seenPaths: new Set<string>(),
    artifacts: [] as BundleArtifactVerification[],
    verifiedBytesByPath: new Map<string, Buffer>(),
    missingPaths: new Set<string>(),
    securityViolations,
    manifestErrors: [] as string[],
    incompleteReasons: [] as string[],
  };
  const logicalFiles = new Map<string, BundleLogicalFile[]>();
  const filesByResourceKey = new Map<string, BundleLogicalFile>();
  const notesSources: BundleNotesSource[] = [];
  const figureRecords = new Map<string, { path: string; revision?: string; record: any }>();

  if (record?.schemaVersion !== 1 || record?.complete !== true || !Array.isArray(record?.files) || typeof record?.run?.operationId !== 'string') {
    ctx.manifestErrors.push('Unsupported or incomplete run export provenance.json.');
  }
  if (record?.partial === true) ctx.incompleteReasons.push('Run export is marked partial; one or more declared outputs were omitted or changed.');

  for (const entry of Array.isArray(record?.files) ? record.files : []) {
    if (entry?.state !== 'exported') {
      ctx.incompleteReasons.push(`${entry?.path ?? 'declared file'}: ${entry?.state ?? 'omitted'}${entry?.reason ? ` (${entry.reason})` : ''}`);
      continue;
    }
    const logical = normalizeLogicalBundlePath(entry.path) ?? undefined;
    const step = await verifyDeclaredArtifact(reader, {
      rawPath: entry.file, bytes: entry.bytes, sha256: entry.sha256, logicalPath: logical,
      maxFileBytes: limits.maxFileBytes, maxBundleBytes: limits.maxBundleBytes, totalVerifiedBytes,
      manifestLabel: 'provenance.json',
    }, ctx);
    totalVerifiedBytes += step.bytesAdded;
    if (step.limitExceeded) break;
    const data = step.normalizedPath ? ctx.verifiedBytesByPath.get(step.normalizedPath) : undefined;
    if (data && step.normalizedPath && entry.role !== 'unsaved-script') {
      const targetLogical = logical ?? step.normalizedPath;
      const sha = digest(data);
      const fileEntry: BundleLogicalFile = {
        logicalPath: targetLogical, bundlePath: step.normalizedPath, bytes: data, sha256: sha,
        resourceId: typeof entry.resource?.id === 'string' ? entry.resource.id : undefined,
        version: typeof entry.resource?.version === 'string' ? entry.resource.version : sha,
      };
      addLogicalBundleFile(logicalFiles, fileEntry);
      if (fileEntry.resourceId && fileEntry.version) filesByResourceKey.set(`${fileEntry.resourceId}@${fileEntry.version}`, fileEntry);
      maybeRegisterFigureRecord(figureRecords, targetLogical, data);
      if (/\.md$/i.test(targetLogical)) {
        const text = data.toString('utf8');
        if (isNotesCandidatePath(targetLogical, text)) notesSources.push({ path: targetLogical, source: 'file', content: text, sha256: sha });
      }
    }
  }

  return {
    bundleKind: 'run-export', manifestPath: 'provenance.json',
    manifestScope: typeof record?.checks?.scope === 'string' ? record.checks.scope : undefined,
    artifacts: ctx.artifacts, totalVerifiedBytes, securityViolations: ctx.securityViolations,
    manifestErrors: ctx.manifestErrors, incompleteReasons: ctx.incompleteReasons,
    logicalFiles, filesByResourceKey, notesSources, expectedHistories: [], figureRecords,
  };
}

/** Pure offline two-version table transition evaluator across verified bundle artifacts. */
export async function evaluateBundleTableTransitions(
  parsed: ParsedOfflineBundle,
  targetsByPath: ReadonlyMap<string, TableTransitionTargetSpec[]>,
  options: { profileLimits?: Partial<ProfileDiffLimits>; expectedHistoricalSnapshots?: ReadonlyArray<{ path: string; boundVersion?: string }> },
): Promise<TableTransitionSummary[]> {
  const { computeTableTransitionSummary } = await import('./graph/table-profile.js');
  const transitions: TableTransitionSummary[] = [];
  const computedByPath = new Map<string, TableTransitionSummary>();
  for (const [logicalPath, versions] of parsed.logicalFiles.entries()) {
    if (!isSupportedTabularPath(logicalPath) || versions.length === 0) continue;
    const targets = targetsByPath.get(logicalPath);
    if (versions.length >= 2) {
      const oldest = versions[0]!, latest = versions.at(-1)!;
      const summary = computeTableTransitionSummary(oldest.bytes, latest.bytes, {
        path: logicalPath, boundVersion: oldest.version ?? oldest.sha256, currentVersion: latest.version ?? latest.sha256,
        boundSha256: oldest.sha256, currentSha256: latest.sha256, targets, limits: options.profileLimits,
      });
      transitions.push(summary); computedByPath.set(logicalPath, summary); continue;
    }
    const only = versions[0]!;
    for (const inp of only.provenanceInputs ?? []) {
      const prior = parsed.filesByResourceKey.get(`${inp.id}@${inp.version}`);
      if (!prior || !isSupportedTabularPath(prior.logicalPath) || prior.sha256 === only.sha256) continue;
      const summary = computeTableTransitionSummary(prior.bytes, only.bytes, {
        path: logicalPath, boundVersion: prior.version ?? prior.sha256, currentVersion: only.version ?? only.sha256,
        boundSha256: prior.sha256, currentSha256: only.sha256, targets, limits: options.profileLimits,
      });
      transitions.push(summary); computedByPath.set(logicalPath, summary); break;
    }
  }
  const seenMissing = new Set<string>();
  const expectedList: BundleExpectedHistoryRef[] = [
    ...parsed.expectedHistories,
    ...(options.expectedHistoricalSnapshots ?? []).map(s => ({ logicalPath: s.path, boundVersion: s.boundVersion })),
  ];
  for (const hist of expectedList) {
    const logicalPath = normalizeLogicalBundlePath(hist.logicalPath);
    if (!logicalPath || !isSupportedTabularPath(logicalPath)) continue;
    const existing = computedByPath.get(logicalPath);
    if (existing && (!hist.boundVersion || existing.boundVersion === hist.boundVersion || existing.boundSha256 === hist.boundVersion)) continue;
    const dedupeKey = `${logicalPath}\0${hist.boundVersion ?? ''}`;
    if (seenMissing.has(dedupeKey)) continue;
    seenMissing.add(dedupeKey);
    const versions = parsed.logicalFiles.get(logicalPath) ?? [], current = versions.at(-1);
    const bound = hist.boundVersion
      ? (versions.find(v => v.version === hist.boundVersion || v.sha256 === hist.boundVersion)
        ?? (hist.boundResourceId ? parsed.filesByResourceKey.get(`${hist.boundResourceId}@${hist.boundVersion}`) : undefined))
      : (versions.length >= 2 ? versions[0] : undefined);
    const summary = computeTableTransitionSummary(bound?.bytes ?? null, current?.bytes ?? null, {
      path: logicalPath, boundVersion: hist.boundVersion ?? bound?.version, currentVersion: current?.version ?? hist.currentVersion,
      boundSha256: bound?.sha256, currentSha256: current?.sha256, targets: targetsByPath.get(logicalPath), limits: options.profileLimits,
    });
    if (hist.reason && summary.historicalSnapshotUnavailable) summary.unavailableReason = hist.reason;
    transitions.push(summary);
  }
  return transitions;
}

/** Human-readable plain-text summary for `rho --verify-evidence <path>`. */
export function formatOfflineVerificationReport(report: {
  verdict: string; exitCode: number; bundleKind: string; sourceKind: string; target: string;
  integrityStatus: string;
  integrity: { verifiedCount: number; totalDeclared: number; tamperedCount: number; missingCount: number; artifacts: BundleArtifactVerification[] };
  findings: {
    total: number; checkedScopedCount: number; conflictCount: number; incompleteCount: number; uncheckedCount: number;
    exactFieldsCount: number; roundedFieldsCount: number; conflictFieldsCount: number; incompleteFieldsCount: number;
    items: Array<{
      sourcePath: string; line: number;
      check: {
        verdict: string; coverage: string; uncoveredClauses: string[];
        fields: Array<{ field: string; matchKind: string; reported?: string; actual?: string; reason?: string }>;
      };
    }>;
  };
  tableTransitions: Array<{ path: string; status: string; summaryLine: string }>;
  securityViolations: string[]; errors: string[]; scope: string;
}): string {
  const lines: string[] = [
    'Rho Offline Evidence Verification',
    `  Verdict:     ${report.verdict} (exit ${report.exitCode})`,
    `  Bundle:      ${report.bundleKind} (${report.sourceKind}) -> ${report.target}`,
    `  Integrity:   ${report.integrityStatus} (${report.integrity.verifiedCount}/${report.integrity.totalDeclared} verified, ${report.integrity.tamperedCount} tampered, ${report.integrity.missingCount} missing)`,
  ];
  if (report.securityViolations.length) lines.push('  Security violations:', ...report.securityViolations.map(v => `    - ${v}`));
  if (report.errors.length) lines.push('  Errors:', ...report.errors.map(e => `    - ${e}`));
  for (const a of report.integrity.artifacts) if (a.status !== 'ok') lines.push(`    - [${a.status}] ${a.path}: ${a.reason ?? ''}`);
  lines.push(`  Findings:    ${report.findings.total} total (${report.findings.checkedScopedCount} checked-scoped, ${report.findings.conflictCount} conflict, ${report.findings.incompleteCount} incomplete, ${report.findings.uncheckedCount} unchecked; fields: ${report.findings.exactFieldsCount} exact, ${report.findings.roundedFieldsCount} rounded, ${report.findings.conflictFieldsCount} conflict, ${report.findings.incompleteFieldsCount} unknown)`);
  for (const item of report.findings.items) {
    lines.push(`    - ${item.sourcePath}:${item.line} [${item.check.verdict}, coverage=${item.check.coverage}]`);
    for (const f of item.check.fields) {
      const vals = [f.reported !== undefined ? `reported=${f.reported}` : null, f.actual !== undefined ? `actual=${f.actual}` : null].filter(Boolean).join(', ');
      lines.push(`        * ${f.field}: ${f.matchKind}${vals ? ` (${vals})` : ''}${f.reason ? ` — ${f.reason}` : ''}`);
    }
    if (item.check.uncoveredClauses.length) lines.push(`        * uncovered clauses: ${item.check.uncoveredClauses.join(', ')}`);
  }
  if (report.tableTransitions.length) {
    lines.push(`  Table transitions (${report.tableTransitions.length}):`, ...report.tableTransitions.map(t => `    - ${t.path} [${t.status}]: ${t.summaryLine}`));
  }
  lines.push(`  Scope:       ${report.scope}`);
  return lines.join('\n');
}
