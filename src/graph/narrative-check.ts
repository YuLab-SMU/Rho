import fs from 'node:fs/promises';
import path from 'node:path';
import type { WorkLayers } from '../work-layers.js';

export interface NarrativeConflictReport {
  path: string;
  kind: 'gap-direction' | 'group-inversion';
  summary: string;
  excerpt: string;
}

export interface IrregularTableAlert {
  path: string;
  expectedColumns: number;
  irregularRowCount: number;
  sampleRows: Array<{ row: number; fields: number }>;
}

const narrativeConflictsByLayers = new WeakMap<WorkLayers, readonly NarrativeConflictReport[]>();
const irregularTablesByLayers = new WeakMap<WorkLayers, readonly IrregularTableAlert[]>();

export function attachNarrativeConflicts(
  layers: WorkLayers,
  conflicts: readonly NarrativeConflictReport[],
  irregularTables?: readonly IrregularTableAlert[],
): void {
  narrativeConflictsByLayers.set(layers, conflicts);
  if (irregularTables) irregularTablesByLayers.set(layers, irregularTables);
}

export function getNarrativeConflicts(layers: WorkLayers): readonly NarrativeConflictReport[] {
  return narrativeConflictsByLayers.get(layers) ?? [];
}

export function getIrregularTables(layers: WorkLayers): readonly IrregularTableAlert[] {
  return irregularTablesByLayers.get(layers) ?? [];
}

const NARRATIVE_MD_RE = /(?:^|\/)(?:project-notes|revision[^/]*|revised[^/]*|readme[^/]*|handover[^/]*|summary[^/]*|report[^/]*|.*(?:修订|交接|说明|复核)[^/]*)\.md$/i;
const SKIP_MD_RE = /(?:^|\/)(?:CLAUDE|AGENTS|LESSONS|LICENSE|CONTRIBUTING|SECURITY|PRIVACY|CODE_SIGNING_POLICY|REVIEW-INDEX|交接索引)\.md$/i;
const SKIP_DIRS = new Set(['.rho', '.git', 'node_modules', '__pycache__', '.venv', 'venv', '.cache', '.worktrees']);

const GAP_NARROWED_RE = /(?:差距|差值|差幅|幅度|百分点差|相差)(?:有所|略微|明显|进一步|显著)?(?:缩小|变小|收窄|减小)|\b(?:gap|difference|spread)\s+(?:narrowed|shrank|decreased|got\s+smaller)\b|\b(?:narrower|smaller)\s+(?:gap|difference|spread)\b/i;
const GAP_WIDENED_RE = /(?:差距|差值|差幅|幅度|百分点差|相差)(?:有所|略微|明显|进一步|显著)?(?:扩大|拉大|变大|增加|增大)|\b(?:gap|difference|spread)\s+(?:widened|grew|increased|got\s+larger)\b|\b(?:wider|larger)\s+(?:gap|difference|spread)\b/i;

// Note: "to" is intentionally excluded from intra-pair separators so "from +3.60% to -14.16%" is never misread as a single pair.
const INLINE_TRANSITION_PAIR_RE = /(?:从|由|from)\s*["'“‘]?(?:约|大约|about|around|~)?\s*([+-]?\d+(?:\.\d+)?)\s*%?\s*(?:对|比|与|和|vs\.?|versus)\s*(?:约|大约|about|around|~)?\s*([+-]?\d+(?:\.\d+)?)\s*%?["'”’]?[^。\n;；]{0,28}?(?:变为|变成|降至|升至|改为|到|调整为|to|into)\s*["'“‘]?(?:约|大约|about|around|~)?\s*([+-]?\d+(?:\.\d+)?)\s*%?\s*(?:对|比|与|和|vs\.?|versus)\s*(?:约|大约|about|around|~)?\s*([+-]?\d+(?:\.\d+)?)\s*%?/i;

const CN_MONTH_NAMES: Record<string, string[]> = {
  '1': ['一月', '1月'],
  '2': ['二月', '2月'],
  '3': ['三月', '3月'],
  '4': ['四月', '4月'],
  '5': ['五月', '5月'],
  '6': ['六月', '6月'],
  '7': ['七月', '7月'],
  '8': ['八月', '8月'],
  '9': ['九月', '9月'],
  '10': ['十月', '10月'],
  '11': ['十一月', '11月'],
  '12': ['十二月', '12月'],
};

interface SmallParsedTable {
  path: string;
  mtimeMs: number;
  headers: string[];
  rows: Array<{ key: string; nums: Array<number | null> }>;
}

function parseSimpleCsvLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = '', inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = false;
      } else cur += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      out.push(cur.trim()); cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseSmallTable(relPath: string, text: string, mtimeMs: number): SmallParsedTable | null {
  const clean = text.replace(/^\uFEFF/, '').trim();
  if (!clean) return null;
  const lines = clean.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length < 3 || lines.length > 60) return null;
  const delim = relPath.toLowerCase().endsWith('.tsv') || (!lines[0]!.includes(',') && lines[0]!.includes('\t')) ? '\t' : ',';
  const headers = parseSimpleCsvLine(lines[0]!, delim);
  if (headers.length < 2 || headers.length > 24) return null;
  const rows: Array<{ key: string; nums: Array<number | null> }> = [];
  for (let i = 1; i < lines.length; i++) {
    const fields = parseSimpleCsvLine(lines[i]!, delim);
    if (fields.length !== headers.length) continue;
    const key = fields[0] ?? '';
    if (!key) continue;
    const nums = fields.map(raw => {
      const stripped = raw.replace(/−/g, '-').replace(/[%$,]/g, '').replace(/\s+MPG$/i, '').trim();
      if (!stripped || !/^[+-]?\d+(?:\.\d+)?$/.test(stripped)) return null;
      const n = Number(stripped);
      return Number.isFinite(n) ? n : null;
    });
    rows.push({ key, nums });
  }
  return rows.length >= 2 ? { path: relPath, mtimeMs, headers, rows } : null;
}

function clipExcerpt(line: string, max = 160): string {
  const clean = line.replace(/\s+/g, ' ').replace(/^[-*+\d.)\s]+/, '').trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1).trimEnd() + '…';
}

function extractUnfencedLines(markdown: string): string[] {
  const out: string[] = [];
  let fenceChar: string | null = null;
  let fenceLen = 0;
  for (const rawLine of markdown.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (fenceChar === null) {
        fenceChar = marker[0]!;
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && !trimmed.slice(marker.length).includes(fenceChar)) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    if (fenceChar !== null) continue;
    if (trimmed.length >= 8) out.push(trimmed);
  }
  return out;
}

function mentionsRowKey(text: string, key: string): boolean {
  if (!key) return false;
  if (/^[A-Za-z]$/.test(key)) {
    return new RegExp(`(?<![A-Za-z])${key}(?![A-Za-z])`).test(text);
  }
  if (text.includes(key)) return true;
  const aliases = CN_MONTH_NAMES[key];
  return Boolean(aliases && aliases.some(a => text.includes(a)));
}

export function detectNarrativeConflictsInTexts(
  docs: ReadonlyArray<{ path: string; text: string }>,
  tables: ReadonlyArray<SmallParsedTable>,
  maxConflicts = 8,
): NarrativeConflictReport[] {
  const conflicts: NarrativeConflictReport[] = [];
  const seen = new Set<string>();
  const orderedTables = [...tables].sort((a, b) => a.mtimeMs - b.mtimeMs || a.path.localeCompare(b.path));

  const push = (item: NarrativeConflictReport) => {
    const sig = `${item.path}\0${item.kind}\0${item.summary}`;
    if (seen.has(sig) || conflicts.length >= maxConflicts) return;
    seen.add(sig);
    conflicts.push(item);
  };

  for (const doc of docs) {
    if (conflicts.length >= maxConflicts) break;
    const lines = extractUnfencedLines(doc.text);
    for (const fullLine of lines) {
      if (conflicts.length >= maxConflicts) break;
      const clauses = fullLine.split(/[；;]+/).map(c => c.trim()).filter(c => c.length >= 8);
      for (const clause of clauses) {
        if (conflicts.length >= maxConflicts) break;
        const narrowed = GAP_NARROWED_RE.test(clause);
        const widened = !narrowed && GAP_WIDENED_RE.test(clause);

        if (narrowed || widened) {
          const inlineMatch = INLINE_TRANSITION_PAIR_RE.exec(clause);
          let flaggedThisClause = false;
          const isCrossColumnGenderGap = /(?:男女|两性|男与女|\bmale\s*(?:and|vs\.?)\s*female\b|\bgender\s+gap\b)/i.test(clause);

          // Pairwise row-vs-row spread transition across two versions of the same table schema.
          if (!isCrossColumnGenderGap && orderedTables.length >= 2) {
            const citedNums = [...clause.matchAll(/([+-]?\d+(?:\.\d+)?)\s*%/g)]
              .map(m => Number(m[1]))
              .filter(n => Number.isFinite(n));
            for (let ti = orderedTables.length - 1; ti >= 1 && !flaggedThisClause; ti--) {
              const newer = orderedTables[ti]!;
              for (let oi = 0; oi < ti && !flaggedThisClause; oi++) {
                const older = orderedTables[oi]!;
                if (older.headers.length !== newer.headers.length) continue;
                if (!older.headers.every((h, idx) => h === newer.headers[idx])) continue;
                const oldByKey = new Map(older.rows.map(r => [r.key, r]));
                for (let col = 1; col < newer.headers.length && !flaggedThisClause; col++) {
                  const matchedRows = newer.rows.filter(r => {
                    const val = r.nums[col];
                    return (
                      val !== null
                      && oldByKey.has(r.key)
                      && mentionsRowKey(clause, r.key)
                      && citedNums.some(cn => Math.abs(cn - val) <= 0.2)
                    );
                  });
                  if (matchedRows.length === 2) {
                    const rA = matchedRows[0]!, rB = matchedRows[1]!;
                    const newA = rA.nums[col]!, newB = rB.nums[col]!;
                    const oldA = oldByKey.get(rA.key)!.nums[col], oldB = oldByKey.get(rB.key)!.nums[col];
                    if (oldA !== null && oldB !== null) {
                      const oldGap = Math.abs(oldA - oldB);
                      const newGap = Math.abs(newA - newB);
                      if (narrowed && newGap > oldGap + 0.5 && newGap > oldGap * 1.15) {
                        push({
                          path: doc.path,
                          kind: 'gap-direction',
                          summary: `Text claims the gap narrowed, but the difference between "${rA.key}" and "${rB.key}" (${newer.headers[col]}) widened from ${oldGap.toFixed(2)} (${older.path}) to ${newGap.toFixed(2)} (${newer.path}).`,
                          excerpt: clipExcerpt(fullLine),
                        });
                        flaggedThisClause = true;
                      } else if (widened && newGap + 0.5 < oldGap && oldGap > newGap * 1.15) {
                        push({
                          path: doc.path,
                          kind: 'gap-direction',
                          summary: `Text claims the gap widened, but the difference between "${rA.key}" and "${rB.key}" (${newer.headers[col]}) narrowed from ${oldGap.toFixed(2)} (${older.path}) to ${newGap.toFixed(2)} (${newer.path}).`,
                          excerpt: clipExcerpt(fullLine),
                        });
                        flaggedThisClause = true;
                      }
                    }
                  }
                }
              }
            }
          }

          if (!flaggedThisClause && inlineMatch) {
            const a1 = Number(inlineMatch[1]), b1 = Number(inlineMatch[2]);
            const a2 = Number(inlineMatch[3]), b2 = Number(inlineMatch[4]);
            const beforeGap = Math.abs(a1 - b1), afterGap = Math.abs(a2 - b2);
            if (narrowed && afterGap > beforeGap + 0.5) {
              push({
                path: doc.path,
                kind: 'gap-direction',
                summary: `Text claims the gap narrowed, but the stated spread increased from ${Number(beforeGap.toFixed(2))} (${a1} vs ${b1}) to ${Number(afterGap.toFixed(2))} (${a2} vs ${b2}).`,
                excerpt: clipExcerpt(fullLine),
              });
            } else if (widened && afterGap + 0.5 < beforeGap) {
              push({
                path: doc.path,
                kind: 'gap-direction',
                summary: `Text claims the gap widened, but the stated spread decreased from ${Number(beforeGap.toFixed(2))} (${a1} vs ${b1}) to ${Number(afterGap.toFixed(2))} (${a2} vs ${b2}).`,
                excerpt: clipExcerpt(fullLine),
              });
            }
          }
        }

        // Check explicit group ranking inversions within each comma-delimited sub-phrase
        // (e.g. "A、B 两系男生录取率明显更高" when Male < Female on A and B).
        const subPhrases = clause.split(/[，,。]+/).map(s => s.trim()).filter(Boolean);
        for (const phrase of subPhrases) {
          const groupClaim = /(?<![A-Za-z])([A-Z](?:\s*[、和与&/]\s*[A-Z])*)\s*(?:[两二三四五六各]\s*)?系([^，,。；;\n]{0,14}?)(男生|男性|女生|女性)([^，,。；;\n]{0,16}?)(更高|高于|领先|大于)(?!\s*(?:约|大约|~)?\s*[+-]?\d)/.exec(phrase);
          if (!groupClaim || !orderedTables.length) continue;
          const preGender = groupClaim[2] ?? '';
          const metricSpan = groupClaim[4] ?? '';
          if (/(?:并非|不是|不比|并未|没有|并不|未见|而非)/.test(preGender + metricSpan)) continue;
          const wantsCount = /(?:人数|申请数|样本量|频数|人头|count|applicant|freq)/i.test(metricSpan)
            && !/(?:率|比例|占比|rate|pct|%)/i.test(metricSpan);
          const wantsRate = /(?:率|比例|占比|rate|pct|%)/i.test(metricSpan);

          const keys = groupClaim[1]!.split(/[、和与&/\s]+/).map(s => s.trim()).filter(Boolean);
          const claimedMaleHigher = groupClaim[3]!.startsWith('男');
          const diffColRe = /(?:差|减|比(?![例率])|diff|gap|ratio|minus|vs)/i;
          const countColRe = /(?:人数|申请数|样本|频数|人头|count|applicant|freq|\bn\b)/i;
          const rateColRe = /(?:率|比例|占比|rate|pct|%)/i;
          const metricMatchesHeader = (h: string): boolean => {
            if (wantsCount) return countColRe.test(h) && !rateColRe.test(h);
            if (wantsRate) return rateColRe.test(h);
            return true;
          };

          let flaggedGroup = false;
          for (const tbl of [...orderedTables].reverse()) {
            const maleCol = tbl.headers.findIndex(h =>
              /(?:男|(?<![A-Za-z])male(?![A-Za-z]))/i.test(h) && !diffColRe.test(h) && metricMatchesHeader(h),
            );
            const femaleCol = tbl.headers.findIndex(h =>
              /(?:女|(?<![A-Za-z])female(?![A-Za-z]))/i.test(h) && !diffColRe.test(h) && metricMatchesHeader(h),
            );
            if (maleCol < 0 || femaleCol < 0) continue;
            const byKey = new Map(tbl.rows.map(r => [r.key, r]));
            const matched = keys.map(k => byKey.get(k)).filter((r): r is NonNullable<typeof r> => Boolean(r));
            if (matched.length === keys.length && matched.length > 0) {
              const allInverted = matched.every(r => {
                const m = r.nums[maleCol], f = r.nums[femaleCol];
                if (m === null || f === null) return false;
                return claimedMaleHigher ? m + 0.5 < f : f + 0.5 < m;
              });
              if (allInverted) {
                const detail = matched.map(r => `${r.key}: ${tbl.headers[maleCol]}=${r.nums[maleCol]} vs ${tbl.headers[femaleCol]}=${r.nums[femaleCol]}`).join('; ');
                push({
                  path: doc.path,
                  kind: 'group-inversion',
                  summary: `Text claims ${claimedMaleHigher ? 'male > female' : 'female > male'} for ${keys.join(', ')}, contradicting ${tbl.path} (${detail}).`,
                  excerpt: clipExcerpt(fullLine),
                });
                flaggedGroup = true;
                break;
              }
            }
          }
          if (flaggedGroup) break;
        }
      }
    }
  }

  return conflicts;
}

async function scanNarrativeProjectEntries(
  projectRoot: string,
  maxEntries = 192,
  maxDepth = 3,
): Promise<Array<{ path: string; absPath: string; mtimeMs: number }>> {
  const entries: Array<{ path: string; absPath: string; mtimeMs: number }> = [];
  let visited = 0;
  const walk = async (dir: string, prefix: string, depth: number): Promise<void> => {
    if (depth > maxDepth || entries.length >= maxEntries || visited >= 512) return;
    const list = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    list.sort((a, b) => a.name.localeCompare(b.name));
    for (const d of list) {
      if (entries.length >= maxEntries || visited >= 512) return;
      visited++;
      if (d.name.startsWith('.') || SKIP_DIRS.has(d.name) || d.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${d.name}` : d.name;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        await walk(full, rel, depth + 1);
      } else if (d.isFile()) {
        const st = await fs.stat(full).catch(() => null);
        if (st && st.size > 0 && st.size <= 256 * 1024) {
          entries.push({ path: rel, absPath: full, mtimeMs: st.mtimeMs });
        }
      }
    }
  };
  await walk(projectRoot, '', 0);
  return entries;
}

export async function checkWorkspaceNarrativeConflicts(
  projectRoot: string,
  candidates?: ReadonlyArray<{ path: string; absPath?: string; modifiedAt?: string }>,
  extraTexts?: ReadonlyArray<{ path: string; text: string }>,
): Promise<NarrativeConflictReport[]> {
  let entries: Array<{ path: string; absPath: string; mtimeMs: number }> = [];
  if (candidates) {
    entries = candidates
      .filter(c => !c.path.startsWith('@') && !c.path.startsWith('.'))
      .map(c => ({
        path: c.path,
        absPath: c.absPath ?? path.join(projectRoot, c.path),
        mtimeMs: c.modifiedAt ? (Date.parse(c.modifiedAt) || 0) : 0,
      }));
  } else {
    entries = await scanNarrativeProjectEntries(projectRoot);
  }

  const tables: SmallParsedTable[] = [];
  const docs: Array<{ path: string; text: string }> = [...(extraTexts ?? [])];

  for (const e of entries) {
    if (/\.(?:csv|tsv)$/i.test(e.path) && tables.length < 12) {
      const st = await fs.stat(e.absPath).catch(() => null);
      if (!st || st.size === 0 || st.size > 128 * 1024) continue;
      const raw = await fs.readFile(e.absPath, 'utf8').catch(() => '');
      const parsed = parseSmallTable(e.path, raw, e.mtimeMs || st.mtimeMs);
      if (parsed) tables.push(parsed);
    } else if (NARRATIVE_MD_RE.test(e.path) && !SKIP_MD_RE.test(e.path) && docs.length < 12) {
      const st = await fs.stat(e.absPath).catch(() => null);
      if (!st || st.size === 0 || st.size > 256 * 1024) continue;
      const raw = await fs.readFile(e.absPath, 'utf8').catch(() => '');
      if (raw) docs.push({ path: e.path, text: raw });
    }
  }

  if (!docs.length) return [];
  return detectNarrativeConflictsInTexts(docs, tables);
}
