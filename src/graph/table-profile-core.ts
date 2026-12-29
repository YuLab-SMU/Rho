import { decodeXML } from 'entities/decode';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as zlib from 'node:zlib';
import type {
  ColumnDistributionSummary,
  ProfileDiffLimits,
  TruncatedReason,
} from '@rho-workspace/plugin-tables/profile-diff';
import type {
  TableTransitionColumnHighlight,
  TableTransitionRowChange,
  TableTransitionStatus,
  TableTransitionSummary,
} from './graph-read-types.js';

export type {
  ColumnDistributionSummary,
  TableTransitionColumnHighlight,
  TableTransitionRowChange,
  TableTransitionStatus,
  TableTransitionSummary,
  TruncatedReason,
};

let tablesPluginPromise: Promise<typeof import('@rho-workspace/plugin-tables')> | undefined;
function loadTablesPlugin() {
  return (tablesPluginPromise ??= import('@rho-workspace/plugin-tables'));
}

let profileDiffPromise: Promise<typeof import('@rho-workspace/plugin-tables/profile-diff')> | undefined;
function loadProfileDiff() {
  return (profileDiffPromise ??= import('@rho-workspace/plugin-tables/profile-diff'));
}

// Pure cold, zero-wakeup quantitative table & Excel workbook profiler.
// Reads bounded bytes from disk without starting Python, R, or any Core Host.
// Produces orthogonal domain-scope facts (`rowCount`, `colCount`, `columns`, `distinctKeys`,
// bounded `columnStats`, two-version `TableTransitionSummary`, and `.xlsx` manifests)
// kept strictly separate from byte-freshness `stale`.

export const TABLE_PROFILE_LIMITS = {
  maxCsvScanBytes: 4 * 1024 * 1024,
  maxDistinctKeys: 50_000,
  maxColumns: 16,
  maxProfileColumns: 256,
  maxColumnHighlights: 12,
  maxTargetedRowChanges: 20,
  maxXlsxFileBytes: 32 * 1024 * 1024,
  maxSharedStringsBytes: 1024 * 1024,
  maxSharedStrings: 4000,
  maxSheetsPerWorkbook: 8,
  maxSheetHeadBytes: 32 * 1024,
} as const;

export interface TableProfile {
  path: string;
  kind: 'csv' | 'tsv';
  delimiter?: ',' | '\t' | ';';
  rowCount: number;
  colCount: number;
  columns: string[];
  exact: boolean;
  truncatedReason?: TruncatedReason;
  keyColumn?: string;
  distinctKeys?: number;
  candidateKeys?: string[];
  columnStats?: Record<string, ColumnDistributionSummary>;
}

// Only full, already-budgeted reads can identify an exact on-disk copy.
const completeHashes = new WeakMap<TableProfile, string>();
export const tableDigest = (profile: TableProfile) => completeHashes.get(profile);
// Only compare complete, unique, same-column key sets. Keep the actual values
// out of JSON, graph projections, model prompts and persisted claim records.
const completeKeys = new WeakMap<TableProfile, Set<string>>();
export function verifiedKeySubset(child: TableProfile, parent: TableProfile): boolean {
  const a = completeKeys.get(child), b = completeKeys.get(parent);
  if (!a || !b || a.size >= b.size || child.keyColumn !== parent.keyColumn) return false;
  for (const key of a) if (!b.has(key)) return false;
  return true;
}

export interface WorkbookSheetSummary {
  name: string;
  dimension?: string;
  headers: string[];
}

export interface WorkbookProfile {
  path: string;
  sheetCount: number;
  sheets: WorkbookSheetSummary[];
}

export interface TableTransitionTargetSpec {
  keyColumn?: string | readonly string[];
  rowKeys?: readonly (string | readonly string[])[];
  columns?: readonly string[];
}

export interface ComputeTableTransitionOptions {
  path: string;
  boundVersion?: string;
  currentVersion?: string;
  boundSha256?: string;
  currentSha256?: string;
  entityKey?: string | readonly string[];
  newEntityKey?: string | readonly string[];
  delimiter?: ',' | '\t' | ';';
  oldDelimiter?: ',' | '\t' | ';';
  newDelimiter?: ',' | '\t' | ';';
  oldBytesTruncated?: boolean;
  newBytesTruncated?: boolean;
  targets?: readonly TableTransitionTargetSpec[];
  limits?: Partial<ProfileDiffLimits>;
  maxColumnHighlights?: number;
  maxTargetedRowChanges?: number;
}

const KEY_COL_EXACT_RE = /^(?:usubjid|subjid|subject_?id|patient_?id|sample_?id|case_?id|donor_?id|specimen_?id|participant_?id|record_?id|individual_?id|id|sample|subject|patient)$/i;
const KEY_COL_SUFFIX_RE = /(?:_id|id)$/i;
const TABULAR_EXT_RE = /\.(?:csv|tsv|tab)$/i;

export function isSupportedTabularPath(relPath: string): boolean {
  return TABULAR_EXT_RE.test(relPath);
}

function chooseKeyColumnIndex(headers: string[]): number {
  const exact = headers.findIndex(h => KEY_COL_EXACT_RE.test(h));
  if (exact >= 0) return exact;
  const suffix = headers.findIndex(h => h.length >= 3 && KEY_COL_SUFFIX_RE.test(h));
  return suffix;
}

function markColumnStatsInexact(
  stats: Record<string, ColumnDistributionSummary>,
): Record<string, ColumnDistributionSummary> {
  const out: Record<string, ColumnDistributionSummary> = {};
  for (const [k, v] of Object.entries(stats)) out[k] = { ...v, exact: false };
  return out;
}

export async function profileTabularFile(absPath: string, relPath: string): Promise<TableProfile | null> {
  const lower = relPath.toLowerCase();
  const kind: 'csv' | 'tsv' | null = lower.endsWith('.csv') ? 'csv' : (lower.endsWith('.tsv') || lower.endsWith('.tab')) ? 'tsv' : null;
  if (!kind) return null;

  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(absPath, 'r');
    const st = await handle.stat();
    if (!st.isFile() || st.size === 0) return null;
    const readLen = Math.min(st.size, TABLE_PROFILE_LIMITS.maxCsvScanBytes);
    const buf = Buffer.allocUnsafe(readLen);
    let bytesRead = 0;
    while (bytesRead < readLen) {
      const r = await handle.read(buf, bytesRead, readLen - bytesRead, bytesRead);
      if (r.bytesRead <= 0) break;
      bytesRead += r.bytesRead;
    }
    if (bytesRead === 0) return null;

    const fileExact = bytesRead === st.size;
    let data = buf.subarray(0, bytesRead);
    if (!fileExact) {
      const lastBreak = data.lastIndexOf(10);
      if (lastBreak < 0) return null;
      data = data.subarray(0, lastBreak + 1);
    }
    const headerLine = data.subarray(0, Math.max(0, data.indexOf(10))).toString('utf8');
    let delim: ',' | '\t' | ';' = kind === 'tsv' ? '\t' : ',';
    if (kind === 'csv' && !headerLine.includes(',') && headerLine.includes('\t')) delim = '\t';
    else if (kind === 'csv' && !headerLine.includes(',') && headerLine.includes(';')) delim = ';';

    const { csvColumnNames, visitDelimitedRecords } = await loadTablesPlugin();
    let headers: string[] = [], keyIdx = -1, rowCount = 0, keysCapped = false;
    const keys = new Set<string>();
    visitDelimitedRecords(data, delim, fields => {
      if (!headers.length) {
        headers = csvColumnNames(fields);
        keyIdx = chooseKeyColumnIndex(headers);
        return;
      }
      rowCount++;
      const val = fields[keyIdx];
      if (val && !keysCapped && !['NA', 'NaN', 'null', 'NULL'].includes(val)) {
        keys.add(val);
        if (keys.size > TABLE_PROFILE_LIMITS.maxDistinctKeys) keysCapped = true;
      }
    });
    // A truncated quoted record, malformed row or invalid delimiter cannot
    // support an exact count. Parse errors follow the null-profile path below.
    if (!headers.length) return null;
    const colCount = headers.length;

    const estimatedRows = fileExact
      ? rowCount
      : Math.max(rowCount, Math.round(rowCount * (st.size / Math.max(1, bytesRead))));

    let exact = fileExact;
    let truncatedReason: TruncatedReason | undefined = fileExact ? undefined : 'bytes';
    let candidateKeys: string[] = [];
    let columnStats: Record<string, ColumnDistributionSummary> | undefined;
    try {
      const { profileTableColumns } = await loadProfileDiff();
      const colProf = profileTableColumns(data, {
        delimiter: delim,
        encoding: kind,
        limits: {
          maxBytes: TABLE_PROFILE_LIMITS.maxCsvScanBytes,
          maxRows: TABLE_PROFILE_LIMITS.maxDistinctKeys,
          maxColumns: TABLE_PROFILE_LIMITS.maxProfileColumns,
        },
      });
      if (!fileExact) {
        exact = false;
        truncatedReason = 'bytes';
        candidateKeys = [];
        columnStats = markColumnStatsInexact(colProf.columnStats);
      } else {
        exact = colProf.exact;
        truncatedReason = colProf.truncatedReason;
        candidateKeys = colProf.exact ? colProf.candidateKeys : [];
        columnStats = colProf.columnStats;
      }
    } catch {
      // Pure distribution profiling is best-effort enrichment; retain core counts.
    }

    const profile: TableProfile = {
      path: relPath,
      kind,
      delimiter: delim,
      rowCount: estimatedRows,
      colCount,
      columns: headers.slice(0, TABLE_PROFILE_LIMITS.maxColumns).map(h => h.slice(0, 48)),
      exact,
      ...(truncatedReason ? { truncatedReason } : {}),
      ...(keyIdx >= 0 && keys.size > 0 && fileExact && !keysCapped
        ? { keyColumn: headers[keyIdx]!.slice(0, 48), distinctKeys: keys.size }
        : {}),
      candidateKeys,
      ...(columnStats ? { columnStats } : {}),
    };
    if (fileExact) completeHashes.set(profile, createHash('sha256').update(data).digest('hex'));
    if (profile.keyColumn && headers[keyIdx] === profile.keyColumn && keys.size === rowCount &&
        headers.filter(h => h === profile.keyColumn).length === 1) completeKeys.set(profile, keys);
    return profile;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

async function readZipEntries(handle: fs.FileHandle, fileSize: number): Promise<Map<string, ZipEntry> | null> {
  if (fileSize < 22 || fileSize > TABLE_PROFILE_LIMITS.maxXlsxFileBytes) return null;
  const tailLen = Math.min(fileSize, 65557);
  const tail = Buffer.allocUnsafe(tailLen);
  const { bytesRead } = await handle.read(tail, 0, tailLen, fileSize - tailLen);
  if (bytesRead < 22) return null;

  let eocdPos = -1;
  for (let i = bytesRead - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) return null;
  const cdSize = tail.readUInt32LE(eocdPos + 12);
  const cdOffset = tail.readUInt32LE(eocdPos + 16);
  if (cdSize === 0 || cdSize > 4 * 1024 * 1024 || cdOffset + cdSize > fileSize) return null;

  const cd = Buffer.allocUnsafe(cdSize);
  const cdRead = await handle.read(cd, 0, cdSize, cdOffset);
  if (cdRead.bytesRead < cdSize) return null;

  const entries = new Map<string, ZipEntry>();
  let pos = 0;
  while (pos + 46 <= cdSize) {
    if (cd.readUInt32LE(pos) !== 0x02014b50) break;
    const method = cd.readUInt16LE(pos + 10);
    const compressedSize = cd.readUInt32LE(pos + 20);
    const uncompressedSize = cd.readUInt32LE(pos + 24);
    const nameLen = cd.readUInt16LE(pos + 28);
    const extraLen = cd.readUInt16LE(pos + 30);
    const commentLen = cd.readUInt16LE(pos + 32);
    const localHeaderOffset = cd.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen > cdSize) break;
    const name = cd.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    entries.set(name, { name, method, compressedSize, uncompressedSize, localHeaderOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function readZipEntryPrefix(handle: fs.FileHandle, entry: ZipEntry, maxOutputBytes: number): Promise<string | null> {
  if (entry.method !== 0 && entry.method !== 8) return null;
  const hdr = Buffer.allocUnsafe(30);
  const hRead = await handle.read(hdr, 0, 30, entry.localHeaderOffset);
  if (hRead.bytesRead < 30 || hdr.readUInt32LE(0) !== 0x04034b50) return null;
  const nameLen = hdr.readUInt16LE(26);
  const extraLen = hdr.readUInt16LE(28);
  const dataOffset = entry.localHeaderOffset + 30 + nameLen + extraLen;

  if (entry.method === 0) {
    const take = Math.min(entry.compressedSize, maxOutputBytes);
    const out = Buffer.allocUnsafe(take);
    const { bytesRead } = await handle.read(out, 0, take, dataOffset);
    return out.subarray(0, bytesRead).toString('utf8');
  }

  // Cap compressed read proportionally when streaming only the prefix of a huge sheet XML.
  const maxCompressedRead = Math.min(entry.compressedSize, Math.max(maxOutputBytes * 2, 128 * 1024));
  const comp = Buffer.allocUnsafe(maxCompressedRead);
  const { bytesRead } = await handle.read(comp, 0, maxCompressedRead, dataOffset);
  const slice = comp.subarray(0, bytesRead);

  return new Promise<string | null>(resolve => {
    const chunks: Buffer[] = [];
    let outLen = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(chunks.length ? Buffer.concat(chunks).subarray(0, maxOutputBytes).toString('utf8') : null);
    };
    const inf = zlib.createInflateRaw();
    inf.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      outLen += chunk.byteLength;
      if (outLen >= maxOutputBytes) {
        inf.removeAllListeners();
        inf.destroy();
        finish();
      }
    });
    inf.on('end', finish);
    inf.on('error', () => {
      // Truncated compressed stream for prefix extraction still yields valid XML prefix chunks.
      finish();
    });
    inf.end(slice);
  });
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml)) !== null && strings.length < TABLE_PROFILE_LIMITS.maxSharedStrings) {
    let text = '';
    tRe.lastIndex = 0;
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(m[1]!)) !== null) {
      text += decodeXML(tm[1]!);
    }
    strings.push(text.trim());
  }
  return strings;
}

function parseSheetHeaderSummary(xml: string, sharedStrings: string[]): { dimension?: string; headers: string[] } {
  const dimMatch = /<dimension\b[^>]*\bref="([^"]+)"/.exec(xml);
  const dimension = dimMatch ? dimMatch[1] : undefined;
  const rowMatch = /<row\b[^>]*>([\s\S]*?)<\/row>/.exec(xml);
  const headers: string[] = [];
  if (rowMatch) {
    const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(rowMatch[1]!)) !== null && headers.length < TABLE_PROFILE_LIMITS.maxColumns) {
      const attrs = cm[1] ?? '';
      const body = cm[2] ?? '';
      const typeMatch = /\bt="([^"]+)"/.exec(attrs);
      const cellType = typeMatch ? typeMatch[1] : '';
      let val = '';
      if (cellType === 's') {
        const vm = /<v[^>]*>(\d+)<\/v>/.exec(body);
        if (vm) val = sharedStrings[Number(vm[1])] ?? '';
      } else if (cellType === 'inlineStr') {
        const tm = /<t[^>]*>([\s\S]*?)<\/t>/.exec(body);
        if (tm) val = decodeXML(tm[1]!).trim();
      } else {
        const vm = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body);
        if (vm) val = decodeXML(vm[1]!).trim();
      }
      if (val) headers.push(val.slice(0, 48));
    }
  }
  return { ...(dimension ? { dimension } : {}), headers };
}

export async function profileXlsxFile(absPath: string, relPath: string): Promise<WorkbookProfile | null> {
  if (!relPath.toLowerCase().endsWith('.xlsx')) return null;
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(absPath, 'r');
    const st = await handle.stat();
    if (!st.isFile()) return null;
    const entries = await readZipEntries(handle, st.size);
    if (!entries) return null;

    const wbEntry = entries.get('xl/workbook.xml');
    if (!wbEntry) return null;
    const wbXml = await readZipEntryPrefix(handle, wbEntry, 256 * 1024);
    if (!wbXml) return null;

    const relsMap = new Map<string, string>();
    const relsEntry = entries.get('xl/_rels/workbook.xml.rels');
    if (relsEntry) {
      const relsXml = await readZipEntryPrefix(handle, relsEntry, 256 * 1024);
      if (relsXml) {
        const relRe = /<Relationship\b([^>]+)\/?>/g;
        let rm: RegExpExecArray | null;
        while ((rm = relRe.exec(relsXml)) !== null) {
          const attrs = rm[1] ?? '';
          const id = /\bId="([^"]+)"/.exec(attrs)?.[1];
          const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1];
          if (id && target) {
            const cleanTarget = target.replace(/^\/+/, '');
            relsMap.set(id, cleanTarget.startsWith('xl/') ? cleanTarget : `xl/${cleanTarget}`);
          }
        }
      }
    }

    const sheetSpecs: Array<{ name: string; target?: string }> = [];
    const sheetRe = /<sheet\b([^>]+)\/?>/g;
    let sm: RegExpExecArray | null;
    while ((sm = sheetRe.exec(wbXml)) !== null) {
      const attrs = sm[1] ?? '';
      const name = /\bname="([^"]+)"/.exec(attrs)?.[1];
      const rid = /\b(?:r:id|id)="([^"]+)"/.exec(attrs)?.[1];
      if (name) sheetSpecs.push({ name: decodeXML(name).slice(0, 64), target: rid ? relsMap.get(rid) : undefined });
    }
    if (!sheetSpecs.length) return null;

    let sharedStrings: string[] = [];
    const ssEntry = entries.get('xl/sharedStrings.xml');
    if (ssEntry) {
      const ssXml = await readZipEntryPrefix(handle, ssEntry, TABLE_PROFILE_LIMITS.maxSharedStringsBytes);
      if (ssXml) sharedStrings = parseSharedStrings(ssXml);
    }

    const sheets: WorkbookSheetSummary[] = [];
    for (let i = 0; i < Math.min(sheetSpecs.length, TABLE_PROFILE_LIMITS.maxSheetsPerWorkbook); i++) {
      const spec = sheetSpecs[i]!;
      const targetPath = spec.target ?? `xl/worksheets/sheet${i + 1}.xml`;
      const sheetEntry = entries.get(targetPath);
      if (!sheetEntry) {
        sheets.push({ name: spec.name, headers: [] });
        continue;
      }
      const sheetXml = await readZipEntryPrefix(handle, sheetEntry, TABLE_PROFILE_LIMITS.maxSheetHeadBytes);
      const parsed = sheetXml ? parseSheetHeaderSummary(sheetXml, sharedStrings) : { headers: [] };
      sheets.push({ name: spec.name, ...parsed });
    }

    return {
      path: relPath,
      sheetCount: sheetSpecs.length,
      sheets,
    };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}
