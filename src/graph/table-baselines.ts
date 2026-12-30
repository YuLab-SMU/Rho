import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ProjectPaths } from '@rho-workspace/plugin-files';
import {
  isSupportedTabularPath,
  profileTabularFile,
  type TableProfile,
  type TableTransitionSummary,
} from './table-profile-core.js';

const BASELINE_DIR_REL = path.join('.rho', 'cache', 'table-baselines');
const IGNORED_DIRS = new Set(['.rho', '.git', 'node_modules', '.venv', 'venv', '__pycache__', '.cache', '.ipynb_checkpoints']);

export const TABLE_BASELINE_LIMITS = {
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 16 * 1024 * 1024,
  maxFiles: 32,
  maxScanEntries: 600,
  maxDepth: 4,
  maxVersionsPerPath: 4,
  maxBudgetMs: 250,
} as const;

interface BaselineVersionEntry {
  sha256: string;
  bytes: number;
  capturedAt: string;
}

interface BaselineIndex {
  schema: 1;
  files: Record<string, BaselineVersionEntry[]>;
}

export interface CitedTableFact {
  path: string;
  rows: number;
  cols: number;
  exact: boolean;
  anomalies: string[];
}

const GROUP_LIKE_COL_RE = /(?:^|_)(?:group|subtype|cluster|class|arm|condition|treatment|status|category|label|stratum|cell_?type|annotation|stage|response)(?:$|_)/i;
const BINARY_FLAG_COL_RE = /(?:^|_)(?:is_|has_|sig|significant|pass|passed|flag|rejected|outlier|filtered|kept|alert|error|warning|dropped)(?:$|_)/i;

function normalizeRel(rel: string): string {
  return rel.replace(/\\/g, '/').replace(/^\.\//, '');
}

async function readIndex(indexPath: string): Promise<BaselineIndex> {
  try {
    const raw = JSON.parse(await fs.readFile(indexPath, 'utf8'));
    if (raw && raw.schema === 1 && raw.files && typeof raw.files === 'object') {
      return raw as BaselineIndex;
    }
  } catch {}
  return { schema: 1, files: {} };
}

/**
 * Capture bounded content-addressed snapshots of existing small tabular files (`.csv/.tsv/.tab`)
 * before a conversation turn executes. Enables zero-config diffing in `notes.append` even when
 * external Python/R scripts overwrite disk outputs directly without calling `resource.register`.
 */
export async function captureProjectTableBaselines(projectRoot: string): Promise<number> {
  const startedAt = Date.now();
  const baseDir = path.join(projectRoot, BASELINE_DIR_REL);
  const blobsDir = path.join(baseDir, 'blobs');
  const indexPath = path.join(baseDir, 'index.json');

  const candidates: Array<{ rel: string; abs: string; size: number; priority: number }> = [];
  let visited = 0;
  const walk = async (dir: string, prefix: string, depth: number): Promise<void> => {
    if (depth > TABLE_BASELINE_LIMITS.maxDepth || visited >= TABLE_BASELINE_LIMITS.maxScanEntries) return;
    if (Date.now() - startedAt > TABLE_BASELINE_LIMITS.maxBudgetMs) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (visited >= TABLE_BASELINE_LIMITS.maxScanEntries) return;
      visited++;
      if (IGNORED_DIRS.has(entry.name)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, rel, depth + 1);
      } else if (entry.isFile() && isSupportedTabularPath(rel)) {
        const st = await fs.stat(full).catch(() => null);
        if (!st || st.size === 0 || st.size > TABLE_BASELINE_LIMITS.maxFileBytes) continue;
        // Prioritize likely output/result tables over raw data tables when hitting file count caps.
        const priority = /^(?:outputs?|results?|tables?|reports?)\//i.test(rel) ? 0 : /^data\//i.test(rel) ? 2 : 1;
        candidates.push({ rel: normalizeRel(rel), abs: full, size: st.size, priority });
      }
    }
  };
  await walk(projectRoot, '', 0);
  if (!candidates.length) return 0;

  candidates.sort((a, b) => a.priority - b.priority || a.size - b.size || a.rel.localeCompare(b.rel));
  const selected = candidates.slice(0, TABLE_BASELINE_LIMITS.maxFiles);

  await fs.mkdir(blobsDir, { recursive: true, mode: 0o700 });
  const index = await readIndex(indexPath);
  let totalBytes = 0;
  let captured = 0;
  const nowIso = new Date().toISOString();

  for (const item of selected) {
    if (Date.now() - startedAt > TABLE_BASELINE_LIMITS.maxBudgetMs) break;
    if (totalBytes + item.size > TABLE_BASELINE_LIMITS.maxTotalBytes) continue;
    const bytes = await fs.readFile(item.abs).catch(() => null);
    if (!bytes || bytes.byteLength > TABLE_BASELINE_LIMITS.maxFileBytes) continue;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const history = index.files[item.rel] ?? [];
    if (history.at(-1)?.sha256 === sha256) continue;

    const blobPath = path.join(blobsDir, `${sha256}.bin`);
    const exists = await fs.stat(blobPath).then(() => true, () => false);
    if (!exists) {
      await fs.writeFile(blobPath, bytes, { mode: 0o600 }).catch(() => {});
    }
    const nextHistory = [...history.filter(h => h.sha256 !== sha256), { sha256, bytes: bytes.byteLength, capturedAt: nowIso }]
      .slice(-TABLE_BASELINE_LIMITS.maxVersionsPerPath);
    index.files[item.rel] = nextHistory;
    totalBytes += bytes.byteLength;
    captured++;
  }

  if (captured > 0) {
    const tmp = `${indexPath}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(index, null, 2) + '\n', { mode: 0o600 });
    await fs.rename(tmp, indexPath).catch(() => {});
  }
  return captured;
}

/**
 * Compute a two-version table transition against the latest distinct cached baseline blob
 * captured before the current on-disk overwrite.
 */
export async function computeBaselineTableTransition(
  projectRoot: string,
  relPath: string,
  currentAbsPath: string,
  currentSha256: string,
): Promise<TableTransitionSummary | null> {
  const norm = normalizeRel(relPath);
  if (!isSupportedTabularPath(norm)) return null;
  const baseDir = path.join(projectRoot, BASELINE_DIR_REL);
  const index = await readIndex(path.join(baseDir, 'index.json'));
  const versions = index.files[norm];
  if (!versions?.length) return null;
  const prior = [...versions].reverse().find(v => v.sha256 !== currentSha256);
  if (!prior) return null;
  const oldBytes = await fs.readFile(path.join(baseDir, 'blobs', `${prior.sha256}.bin`)).catch(() => null);
  const newBytes = await fs.readFile(currentAbsPath).catch(() => null);
  if (!oldBytes || !newBytes) return null;
  const { computeTableTransitionSummary } = await import('./table-profile.js');
  const summary = computeTableTransitionSummary(oldBytes, newBytes, {
    path: norm,
    boundSha256: prior.sha256,
    currentSha256,
  });
  return summary.status === 'computed' ? summary : null;
}

function extractNotedNValues(sectionText: string, relPath: string, totalCitedTables: number): number[] {
  const found = new Set<number>();
  const base = path.basename(relPath);
  for (const line of sectionText.split('\n')) {
    const clauses = line.split(/[;；]/);
    for (const clause of clauses) {
      const mentionsFile = clause.includes(relPath) || clause.includes(base);
      if (!mentionsFile && totalCitedTables > 1) continue;
      // Avoid attributing [N=...] to a different table cited in the same clause.
      const otherTableMentioned = [...clause.matchAll(/\[[^\]]+\]\(([^)]+\.(?:csv|tsv|tab))\)/gi)]
        .some(m => normalizeRel(m[1]!) !== relPath && path.basename(m[1]!) !== base);
      if (otherTableMentioned && !mentionsFile) continue;
      if (otherTableMentioned) {
        // Bind only [N=...] immediately adjacent to this table's markdown link.
        for (const m of clause.matchAll(/\[[^\]]*\bN\s*=\s*(\d{1,7})\b[^\]]*\]/gi)) {
          const idx = m.index ?? 0;
          const fileIdx = clause.indexOf(relPath) >= 0 ? clause.indexOf(relPath) : clause.indexOf(base);
          if (Math.abs(idx - fileIdx) <= 48) {
            const n = Number.parseInt(m[1]!, 10);
            if (Number.isFinite(n)) found.add(n);
          }
        }
        continue;
      }
      for (const m of clause.matchAll(/\[[^\]]*\bN\s*=\s*(\d{1,7})\b[^\]]*\]/gi)) {
        const n = Number.parseInt(m[1]!, 10);
        if (Number.isFinite(n)) found.add(n);
      }
    }
  }
  return [...found];
}

function inspectProfileAnomalies(profile: TableProfile, notedNs: readonly number[]): string[] {
  const anomalies: string[] = [];
  if ((profile.irregularRowCount ?? 0) > 0) {
    const sample = (profile.irregularRows ?? []).slice(0, 4).map(r => `row ${r.row} (${r.fields} fields)`).join(', ');
    anomalies.push(`column count mismatch: ${profile.irregularRowCount} row(s) differ from ${profile.colCount} header columns${sample ? ` [${sample}]` : ''}`);
  }
  if (profile.exact && notedNs.length > 0 && !notedNs.includes(profile.rowCount)) {
    anomalies.push(`rowCount=${profile.rowCount} differs from noted [N=${notedNs[0]}]`);
  }
  if (profile.rowCount < 2 || !profile.columnStats) return anomalies;

  const keyCols = new Set<string>([
    ...(profile.keyColumn ? [profile.keyColumn] : []),
    ...(profile.candidateKeys ?? []),
  ]);

  for (const [col, st] of Object.entries(profile.columnStats)) {
    if (anomalies.length >= 6) break;
    if (keyCols.has(col)) continue;
    const total = st.validCount + st.missingCount + st.nonFiniteCount;
    if (total < 2) continue;

    if (st.missingCount === total) {
      anomalies.push(`column "${col}": all ${total}/${total} values are missing`);
      continue;
    }
    if (st.nonFiniteCount > 0) {
      anomalies.push(`column "${col}": ${st.nonFiniteCount}/${total} non-finite values`);
    }
    if (st.numericCount === total && st.zeroCount === total && !BINARY_FLAG_COL_RE.test(col)) {
      anomalies.push(`column "${col}": all ${total}/${total} numeric values are 0 (zero variance)`);
      continue;
    }
    if (
      total >= 3
      && st.numericCount === 0
      && st.validCount === total
      && st.constantValue !== null
      && GROUP_LIKE_COL_RE.test(col)
    ) {
      anomalies.push(`column "${col}": collapsed to single category "${st.constantValue}" across all ${total}/${total} rows`);
    }
  }
  return anomalies;
}

/**
 * Inspect cited tabular outputs for objective single-table health facts (degenerate all-zero
 * columns, 100% missing columns, collapsed group labels, or `[N=...]` row count mismatches).
 */
export async function inspectCitedTableFacts(
  projectPaths: ProjectPaths,
  citedTables: readonly string[],
  sectionText: string,
  allowTableLiterals: boolean,
): Promise<CitedTableFact[]> {
  const unique = [...new Set(citedTables.map(normalizeRel).filter(isSupportedTabularPath))].slice(0, 8);
  if (!unique.length) return [];

  const facts: CitedTableFact[] = [];
  for (const rel of unique) {
    const resolved = await projectPaths.resolve(rel, true).catch(() => null);
    if (!resolved || resolved.relative !== rel) continue;
    const profile = await profileTabularFile(resolved.file, rel).catch(() => null);
    if (!profile) continue;
    const notedNs = extractNotedNValues(sectionText, rel, unique.length);
    const rawAnomalies = inspectProfileAnomalies(profile, notedNs);
    const anomalies = allowTableLiterals
      ? rawAnomalies
      : rawAnomalies.map(a => a.replace(/"[^"]*"/g, '"<redacted>"'));
    facts.push({
      path: rel,
      rows: profile.rowCount,
      cols: profile.colCount,
      exact: profile.exact,
      anomalies,
    });
  }
  return facts;
}

const SCRATCH_ANALYSIS_EXT_RE = /\.(?:csv|tsv|tab|py|r|md|json|png|jpe?g|pdf|rds|parquet)$/i;
const SCRATCH_SKIP_DIR_RE = /^(?:__pycache__|node_modules|\.venv|venv|\.git)$|\.dist-info$|\.egg-info$/i;

/**
 * List analysis-relevant files (tables, scripts, figures, notes) left inside `.rho/scratch/`
 * so Agents and reviewers can see hidden sensitivity branches across sessions.
 */
export async function listScratchAnalysisFiles(projectRoot: string, maxFiles = 24): Promise<string[]> {
  const scratchRoot = path.join(projectRoot, '.rho', 'scratch');
  for (const dir of [path.dirname(scratchRoot), scratchRoot]) {
    if (!(await fs.lstat(dir).catch(() => null))?.isDirectory()) return [];
  }
  const found: string[] = [];
  let visited = 0;
  const maxEntries = 160;
  const walk = async (dir: string, relPrefix: string, depth: number): Promise<void> => {
    if (depth > 3 || visited >= maxEntries || found.length >= maxFiles) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (visited >= maxEntries || found.length >= maxFiles) return;
      visited++;
      if (entry.isDirectory()) {
        if (SCRATCH_SKIP_DIR_RE.test(entry.name)) continue;
        await walk(path.join(dir, entry.name), relPrefix ? `${relPrefix}/${entry.name}` : entry.name, depth + 1);
      } else if (entry.isFile() && SCRATCH_ANALYSIS_EXT_RE.test(entry.name)) {
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        found.push(`.rho/scratch/${rel}`);
      }
    }
  };
  await walk(scratchRoot, '', 0);
  return found.sort();
}

export interface SessionTableCollapseAlert {
  path: string;
  summary: string;
}

/**
 * Cold-read helper for `evaluateStopCheck`: checks cached turn-start baselines against current
 * on-disk outputs to detect complete numeric zero-collapse (`allNonZeroCollapsedToZero`).
 */
export async function detectSessionTableCollapses(
  projectRoot: string,
  candidatePaths: readonly string[],
): Promise<SessionTableCollapseAlert[]> {
  const baseDir = path.join(projectRoot, BASELINE_DIR_REL);
  const index = await readIndex(path.join(baseDir, 'index.json'));
  const indexedPaths = Object.keys(index.files);
  if (!indexedPaths.length) return [];

  const targetSet = new Set<string>(candidatePaths.map(normalizeRel).filter(isSupportedTabularPath));
  // Also include indexed output/result tables so an unlinked overwritten table is still audited.
  for (const p of indexedPaths) {
    if (/^(?:outputs?|results?|tables?)\//i.test(p)) targetSet.add(p);
  }
  const alerts: SessionTableCollapseAlert[] = [];
  for (const rel of [...targetSet].slice(0, 8)) {
    const abs = path.resolve(projectRoot, rel);
    if (!abs.startsWith(path.resolve(projectRoot) + path.sep)) continue;
    const bytes = await fs.readFile(abs).catch(() => null);
    if (!bytes || bytes.byteLength > TABLE_BASELINE_LIMITS.maxFileBytes) continue;
    const curSha = createHash('sha256').update(bytes).digest('hex');
    const tr = await computeBaselineTableTransition(projectRoot, rel, abs, curSha).catch(() => null);
    if (!tr || tr.status !== 'computed') continue;
    const collapsed = tr.columnChanges.filter(c => c.allNonZeroCollapsedToZero);
    if (collapsed.length > 0) {
      alerts.push({ path: rel, summary: tr.summaryLine });
    }
  }
  return alerts;
}
