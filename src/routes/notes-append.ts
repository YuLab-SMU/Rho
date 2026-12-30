import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { metadata } from '../storage/metadata.js';
import { mergeText, span, type DocumentState } from '@rho-workspace/plugin-documents';
import { canonical, confined, digest, Fault, requireThat } from '@rho-workspace/plugin-contracts';
import { readOpenAnnotationSummaries } from '@rho-workspace/plugin-annotations';
import { ProjectPaths } from '@rho-workspace/plugin-files';
import type { Plugins } from '../plugins.js';
import type { Principal, Project } from '../state.js';
import { computeNotesSectionEdit, projectNotesPath, renderNotesAddition, renderNotesSection, singleSessionSection } from '../project-notes.js';
import { linksOf, plainText } from '../notes-links.js';
import { notesMeaning, type SessionMeaning, type Statement } from '../notes-meaning.js';
import { resolveChoiceSupersession, type Claim } from '../work-layers.js';
import type { PathScope, ScriptAstSummary } from '../work-graph.js';
import { detectScriptLanguage, parseScriptAstLineage } from '../graph/ast-lineage.js';
import { alignClaimLedger, ClaimsLedgerStore } from '../graph/claims-ledger.js';
import type { ClaimLedgerRow } from '../graph/sqlite-store.js';
import {
  buildClaimTableTransitionsCold,
  readColdManagedOperations,
  type ColdBoundResourceHint,
  type ColdClaimTransitionInput,
} from '../graph/cold-records.js';
import {
  findingChecks,
  findingLimits,
  summarizeFindingCheckForGrant,
  type FindingCheck,
  type FindingCoverage,
  type FindingDeclarationCheck,
  type FindingFieldCheck,
  type FindingLegacyStatus,
  type FindingMatchKind,
  type FindingVerdict,
} from '../graph/finding-check.js';
import { computeClaimId } from '../graph/hash.js';
import { isSupportedTabularPath } from '../graph/table-profile-core.js';
import {
  computeBaselineTableTransition,
  inspectCitedTableFacts,
  listScratchAnalysisFiles,
  type CitedTableFact,
} from '../graph/table-baselines.js';
import { collectWorkspaceReplyWarnings, syncWorkspaceReviewIndex } from '../review-index.js';
import type { WorkLayersService } from '../graph/service.js';

export type NotesCheckSource = 'disk' | 'buffer';

export interface NotesAppendSectionCheck {
  line: number;
  quote: string;
  verdict: FindingVerdict;
  status: FindingLegacyStatus;
  matchKind?: FindingMatchKind;
  coverage?: FindingCoverage;
  uncoveredClauses?: string[];
  fields: FindingFieldCheck[];
  declarations: FindingDeclarationCheck[];
  incompleteReasons?: string[];
  source: NotesCheckSource;
}

export interface NotesAppendAffectedDownstream {
  kind: 'table-transition' | 'choice-superseded' | 'stale-claim';
  path?: string;
  line?: number;
  quote?: string;
  summary: string;
  source: NotesCheckSource;
}

const MAX_AFFECTED_DOWNSTREAM = 32;
const HEX_SHA256_RE = /^[a-f0-9]{64}$/;
const chatFillerRe = /(?:^|\n)\s*(?:[-*]\s+)?(?:great question|good question|i['’]d be happy to help|i hope this helps|let me know if you['’]d like|certainly!|sure!|of course!)\b/i;

function clipSummary(text: string, max = 140): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean;
}

function aggregateMatchKind(check: FindingCheck): FindingMatchKind {
  if (
    check.verdict === 'conflict'
    || check.conflictFieldsCount > 0
    || check.fields.some(f => f.matchKind === 'conflict')
    || check.declarations.some(d => d.reportMatchKind === 'conflict' || d.tableMatchKind === 'conflict')
  ) {
    return 'conflict';
  }
  if (
    check.verdict === 'incomplete'
    || check.incompleteFieldsCount > 0
    || check.checkedFieldsCount === 0
    || check.fields.some(f => f.matchKind === 'unknown')
  ) {
    return 'unknown';
  }
  if (
    check.roundedFieldsCount > 0
    || check.fields.some(f => f.matchKind === 'rounded')
    || check.declarations.some(d => d.reportMatchKind === 'rounded' || d.tableMatchKind === 'rounded')
  ) {
    return 'rounded';
  }
  return 'exact';
}

function collectSectionCheckStatements(section: SessionMeaning, normalizedLines: readonly string[]): Statement[] {
  const collected: Statement[] = [];
  const coveredLines = new Set<number>();
  for (const stmt of section.statements) {
    if (stmt.kind === 'finding' && /\[check\s/.test(stmt.source)) {
      collected.push(stmt);
      const end = stmt.endLine ?? stmt.line;
      for (let ln = stmt.line; ln <= end; ln++) coveredLines.add(ln);
    }
  }
  const endLine = Math.min(normalizedLines.length - 1, section.endLine ?? section.line);
  let fence: string | null = null;
  for (let ln = section.line; ln <= endLine; ln++) {
    const raw = normalizedLines[ln] ?? '';
    const fenced = /^\s*(`{3,}|~{3,})/.exec(raw);
    if (fenced) {
      fence = fence === null ? fenced[1]![0]! : fence === fenced[1]![0] ? null : fence;
      continue;
    }
    if (fence !== null || coveredLines.has(ln) || !/\[check\s/.test(raw)) continue;
    const trimmed = raw.trim();
    const links = linksOf(trimmed).filter(rel => rel !== projectNotesPath);
    collected.push({
      kind: 'finding',
      text: plainText(trimmed),
      source: trimmed,
      line: ln,
      endLine: ln,
      links,
      citedPaths: links,
      quote: { type: 'TextQuoteSelector', exact: trimmed, prefix: '', suffix: '' },
    });
  }
  return collected.sort((a, b) => a.line - b.line);
}

async function hashProjectFileBounded(
  projectPaths: ProjectPaths,
  relPath: string,
  maxBytes: number,
): Promise<{ bytes: Buffer; sha256: string } | null> {
  try {
    const resolved = await projectPaths.resolve(relPath, true);
    if (resolved.relative !== relPath) return null;
    const handle = await fs.open(resolved.file, 'r');
    try {
      const st = await handle.stat();
      if (!st.isFile() || st.size > maxBytes) return null;
      const bytes = Buffer.alloc(st.size);
      const { bytesRead } = await handle.read(bytes, 0, st.size, 0);
      if (bytesRead !== st.size) return null;
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      return { bytes, sha256 };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

async function runSectionFindingChecksInMemory(
  project: Project,
  principal: Principal,
  normalizedNotes: string,
  ownSection: SessionMeaning,
  sessionId: string,
  checkSource: NotesCheckSource,
): Promise<NotesAppendSectionCheck[]> {
  const normalizedLines = normalizedNotes.split('\n');
  const candidates = collectSectionCheckStatements(ownSection, normalizedLines);
  if (!candidates.length) return [];

  const projectScope: PathScope = { root: project.root, sources: project.sources };
  const projectPaths = new ProjectPaths(
    project.root,
    (project.sources ?? []).map(s => ({ id: s.id, root: s.root, name: s.name ?? s.id })),
  );
  const hashes = new Map<string, string>();
  const scripts = new Map<string, ScriptAstSummary & { contentSha256: string }>();
  const extraInputs = new Set<string>();
  let bytesLeft = findingLimits.totalBytes;

  const citedFiles = new Set<string>();
  for (const stmt of candidates) {
    for (const rel of linksOf(stmt.source)) {
      if (rel !== projectNotesPath) citedFiles.add(rel);
    }
  }

  for (const rel of [...citedFiles].slice(0, findingLimits.files)) {
    const cap = Math.min(findingLimits.fileBytes, bytesLeft);
    if (cap <= 0) break;
    const loaded = await hashProjectFileBounded(projectPaths, rel, cap);
    if (!loaded) continue;
    bytesLeft -= loaded.bytes.byteLength;
    hashes.set(rel, loaded.sha256);
    if (/\.(?:R|r|py)$/i.test(rel)) {
      const lang = detectScriptLanguage(rel);
      if (lang === 'r' || lang === 'python') {
        try {
          const text = new TextDecoder('utf-8', { fatal: true }).decode(loaded.bytes);
          const parsed = await parseScriptAstLineage(text, lang, projectScope);
          scripts.set(rel, {
            staticReads: parsed.staticReads,
            staticWrites: parsed.staticWrites,
            contentSha256: loaded.sha256,
          });
          for (const inp of parsed.staticReads.slice(0, findingLimits.inputs)) extraInputs.add(inp);
        } catch { /* non-UTF8 or unparseable script falls back to unknown */ }
      }
    }
  }

  for (const inp of extraInputs) {
    if (hashes.has(inp) || hashes.size >= findingLimits.files) continue;
    const cap = Math.min(findingLimits.fileBytes, bytesLeft);
    if (cap <= 0) break;
    const loaded = await hashProjectFileBounded(projectPaths, inp, cap);
    if (!loaded) continue;
    bytesLeft -= loaded.bytes.byteLength;
    hashes.set(inp, loaded.sha256);
  }

  const lineId = 'l:' + sessionId;
  const checkClaims: Claim[] = candidates.map((stmt, idx) => {
    const cited = [...new Set(linksOf(stmt.source).filter(rel => rel !== projectNotesPath))];
    return {
      id: computeClaimId(lineId, stmt.anchorHash ?? `check-${stmt.line}-${idx}`, project.id),
      line: lineId,
      kind: 'finding',
      text: stmt.text,
      statement: stmt,
      paths: cited,
      citedPaths: cited,
      written: null,
      ground: cited.length ? 'named' : 'none',
      ...(stmt.quote ? { quote: stmt.quote } : {}),
    };
  });

  const checker = findingChecks(projectScope, normalizedNotes, scripts, hashes);
  await checker.apply(checkClaims);

  const isOperator = principal.id === 'operator' || principal.methods.includes('*');
  const allowTableLiterals = isOperator
    || principal.methods.includes('data.page')
    || principal.methods.includes('resource.read');
  const allowDeclarationLiterals = isOperator
    || principal.methods.includes('document.read')
    || principal.methods.includes('resource.read');

  const out: NotesAppendSectionCheck[] = [];
  for (const claim of checkClaims) {
    if (!claim.consistency) continue;
    const safe = summarizeFindingCheckForGrant(claim.consistency, {
      allowTableLiterals,
      allowDeclarationLiterals,
      allowNotesClauses: true,
    });
    out.push({
      line: claim.statement.line + 1,
      quote: claim.statement.quote?.exact ?? claim.statement.source,
      verdict: safe.verdict,
      status: safe.status,
      matchKind: aggregateMatchKind(safe),
      coverage: safe.coverage,
      uncoveredClauses: safe.uncoveredClauses,
      fields: safe.fields,
      declarations: safe.declarations,
      incompleteReasons: safe.incompleteReasons,
      source: checkSource,
    });
  }
  return out;
}

interface ResourceCatalogEntry {
  id?: string;
  version?: string;
  path?: string;
  storage?: string;
  registeredAt?: string;
}

async function readColdClaimsLedgerRows(project: Project): Promise<ClaimLedgerRow[]> {
  const rhoMeta = metadata(project, 'rho');
  const ledgerFile = path.join(project.root, rhoMeta.rho, 'claims-ledger.json');
  const body = await rhoMeta.readJson<unknown>(ledgerFile, null).catch(() => null);
  const store = new ClaimsLedgerStore(project.root, {}, rhoMeta.rho, project.id);
  if (body !== null) {
    const snap = store.snapshot(() => [], { read: () => ({ version: 1, body }), publish: async () => false });
    return [...snap.rows];
  }
  const snap = store.snapshot(() => []);
  return [...snap.rows];
}

async function readColdResourceCatalogEntries(project: Project): Promise<ResourceCatalogEntry[]> {
  try {
    const filesMeta = metadata(project, 'files');
    const resolvedRoot = await fs.realpath(project.root).catch(() => path.resolve(project.root));
    const metaFile = path.join(resolvedRoot, '.rho', 'plugins', 'resources.json');
    const fromMeta = await filesMeta.readJson<unknown>(metaFile, null).catch(() => null);
    if (Array.isArray(fromMeta) && fromMeta.length > 0) return fromMeta as ResourceCatalogEntry[];
    const file = await confined(resolvedRoot, '.rho/plugins/resources.json');
    const st = await fs.lstat(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 2 * 1024 * 1024) return [];
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    return Array.isArray(parsed) ? (parsed as ResourceCatalogEntry[]) : [];
  } catch {
    return [];
  }
}

function extractBoundSha(hint: ColdBoundResourceHint | null | undefined): string | null {
  if (!hint) return null;
  const candidate = hint.sha256 ?? hint.kept?.resource?.version ?? hint.resource?.version ?? hint.version;
  return typeof candidate === 'string' && HEX_SHA256_RE.test(candidate) ? candidate : null;
}

async function computeAffectedDownstreamInMemory(
  project: Project,
  principal: Principal,
  meanings: readonly SessionMeaning[],
  ownSection: SessionMeaning,
  sessionId: string,
  draftChecked: string,
  checkSource: NotesCheckSource,
  repeated: boolean,
): Promise<NotesAppendAffectedDownstream[]> {
  const out: NotesAppendAffectedDownstream[] = [];
  const pushItem = (item: NotesAppendAffectedDownstream) => {
    if (out.length < MAX_AFFECTED_DOWNSTREAM) out.push(item);
  };

  const isOperator = principal.id === 'operator' || principal.methods.includes('*');
  const allowTableLiterals = isOperator
    || principal.methods.includes('data.page')
    || principal.methods.includes('resource.read');

  const ledgerRows = await readColdClaimsLedgerRows(project);
  const aligned = alignClaimLedger({
    meanings,
    existingRows: ledgerRows,
    projectId: project.id,
  });

  const nowMs = Date.now();
  const allClaims: Claim[] = [];
  const claimById = new Map<string, Claim>();
  const rowByClaim = new Map<Claim, ReturnType<typeof aligned.statementToRow.get>>();

  for (const section of meanings) {
    const lineId = 'l:' + (section.conversationId ?? 'notes:' + section.title);
    for (const stmt of section.statements) {
      if (stmt.kind !== 'finding' && stmt.kind !== 'choice') continue;
      const entry = aligned.entries.get(stmt);
      const existing = aligned.statementToRow.get(stmt);
      const citedPaths = [...new Set(stmt.citedPaths ?? stmt.links)].filter(rel => rel !== projectNotesPath);
      const claimId = entry?.claimId ?? computeClaimId(lineId, stmt.anchorHash ?? String(stmt.line), project.id);
      const substantiveAt = existing && entry?.substantiveUnchanged
        ? existing.substantiveAt
        : (section.conversationId === sessionId && !repeated && ledgerRows.length > 0
            ? nowMs
            : existing?.substantiveAt);
      const alternatives = stmt.kind === 'choice'
        ? (stmt.alternatives ?? []).map(o => {
            const optLinks = [...new Set(o.citedPaths ?? o.links)].filter(rel => rel !== projectNotesPath);
            return { text: o.text, source: o.source, links: optLinks, citedPaths: [...optLinks] };
          })
        : undefined;
      const claim: Claim = {
        id: claimId,
        line: lineId,
        kind: stmt.kind,
        text: stmt.text,
        statement: stmt,
        paths: citedPaths,
        citedPaths,
        checkedTargets: stmt.checkedTargets ? [...stmt.checkedTargets] : [],
        ...(alternatives ? { alternatives } : {}),
        ...(stmt.kind === 'choice' ? { choiceStatus: stmt.choiceStatus ?? 'active' } : {}),
        ...(stmt.choiceSlot ? { choiceSlot: stmt.choiceSlot } : {}),
        written: null,
        ground: citedPaths.length ? 'named' : 'none',
        ...(stmt.quote ? { quote: stmt.quote } : {}),
        ...(substantiveAt !== undefined ? { substantiveAt } : {}),
      };
      allClaims.push(claim);
      claimById.set(claim.id, claim);
      rowByClaim.set(claim, existing);
    }
  }

  // 1. Choice supersession impact across the merged in-memory document.
  resolveChoiceSupersession(allClaims);
  const ownLineId = 'l:' + sessionId;
  const ownActiveChoiceIds = new Set(
    allClaims
      .filter(c => c.line === ownLineId && c.kind === 'choice' && c.choiceStatus === 'active')
      .map(c => c.id),
  );
  if (ownActiveChoiceIds.size > 0) {
    for (const c of allClaims) {
      if (ownActiveChoiceIds.has(c.id)) continue;
      if (c.kind === 'choice' && c.choiceStatus === 'superseded' && c.supersededBy && ownActiveChoiceIds.has(c.supersededBy)) {
        pushItem({
          kind: 'choice-superseded',
          ...(c.paths[0] ? { path: c.paths[0] } : {}),
          line: c.statement.line + 1,
          quote: c.statement.quote?.exact ?? c.statement.source,
          summary: `Superseded earlier Choice at L${c.statement.line + 1}: ${clipSummary(c.text)}`,
          source: checkSource,
        });
      } else if (c.kind === 'finding' && c.choiceStatus === 'choice-superseded' && c.supersededByChoiceId && ownActiveChoiceIds.has(c.supersededByChoiceId)) {
        const refPath = c.paths[0];
        pushItem({
          kind: 'choice-superseded',
          ...(refPath ? { path: refPath } : {}),
          line: c.statement.line + 1,
          quote: c.statement.quote?.exact ?? c.statement.source,
          summary: `Downstream Finding at L${c.statement.line + 1} relied on superseded choice${refPath ? ` (${refPath})` : ''}: ${clipSummary(c.text)}`,
          source: checkSource,
        });
      }
    }
  }

  // 2. WP-10 zero-write table transitions & stale claims for paths touched by this section.
  const ownCitedPaths = new Set<string>();
  for (const rel of linksOf(draftChecked)) {
    if (rel !== projectNotesPath) ownCitedPaths.add(rel);
  }
  for (const stmt of ownSection.statements) {
    for (const rel of [...(stmt.citedPaths ?? stmt.links), ...(stmt.alternatives ?? []).flatMap(a => a.citedPaths ?? a.links)]) {
      if (rel !== projectNotesPath) ownCitedPaths.add(rel);
    }
  }
  if (!ownCitedPaths.size) return out;

  const projectPaths = new ProjectPaths(
    project.root,
    (project.sources ?? []).map(s => ({ id: s.id, root: s.root, name: s.name ?? s.id })),
  );
  const currentShaCache = new Map<string, string | null>();
  const getCurrentSha = async (rel: string): Promise<string | null> => {
    if (currentShaCache.has(rel)) return currentShaCache.get(rel)!;
    const loaded = await hashProjectFileBounded(projectPaths, rel, findingLimits.totalBytes);
    const sha = loaded?.sha256 ?? null;
    currentShaCache.set(rel, sha);
    return sha;
  };

  const transitionInputs: ColdClaimTransitionInput[] = [];
  const ledgerCoveredTables = new Set<string>();

  for (const c of allClaims) {
    const existing = rowByClaim.get(c);
    if (!existing) continue;
    let parsedBounds: Record<string, ColdBoundResourceHint | null | undefined>;
    try {
      parsedBounds = JSON.parse(existing.boundResourcesJson);
    } catch {
      continue;
    }
    if (!parsedBounds || typeof parsedBounds !== 'object' || Array.isArray(parsedBounds)) continue;
    const relevantTables: Record<string, ColdBoundResourceHint> = {};
    for (const [bp, hint] of Object.entries(parsedBounds)) {
      if (!hint || !ownCitedPaths.has(bp)) continue;
      if (isSupportedTabularPath(bp)) {
        relevantTables[bp] = hint;
        ledgerCoveredTables.add(bp);
      } else {
        const boundSha = extractBoundSha(hint);
        const curSha = await getCurrentSha(bp);
        if (boundSha && curSha && boundSha !== curSha) {
          pushItem({
            kind: 'stale-claim',
            path: bp,
            line: c.statement.line + 1,
            quote: c.statement.quote?.exact ?? c.statement.source,
            summary: `Claim at L${c.statement.line + 1} cites ${bp} at an older digest.`,
            source: checkSource,
          });
        }
      }
    }
    const tableList = Object.keys(relevantTables);
    if (tableList.length > 0) {
      transitionInputs.push({
        id: c.id,
        citedPaths: tableList,
        checkedTargets: c.checkedTargets,
        boundResources: relevantTables,
      });
    }
  }

  // Fallback 1: detect historical table transitions from retained `.rho/plugins/resources.json` snapshots
  // even before any `claims-ledger.json` row exists for the table.
  // Fallback 2: detect pre-overwrite transitions from `.rho/cache/table-baselines/` captured at turn start
  // when external scripts (Bash/Python/R) overwrite disk CSV/TSV outputs directly without `resource.register`.
  const ownTabularPaths = [...ownCitedPaths].filter(isSupportedTabularPath);
  const unledgeredTables = ownTabularPaths.filter(tp => !ledgerCoveredTables.has(tp));
  if (unledgeredTables.length > 0) {
    const catalog = await readColdResourceCatalogEntries(project);
    for (const tp of unledgeredTables) {
      const curSha = await getCurrentSha(tp);
      if (!curSha) continue;
      const prior = catalog
        .filter(row => {
          const rp = typeof row?.path === 'string' ? row.path.replace(/^\.?\//, '') : '';
          return rp === tp && typeof row.version === 'string' && HEX_SHA256_RE.test(row.version) && row.version !== curSha;
        })
        .sort((a, b) => String(b.registeredAt ?? '').localeCompare(String(a.registeredAt ?? '')))[0];
      if (prior?.version) {
        const ownTargets = allClaims
          .filter(c => c.line === ownLineId && c.paths.includes(tp))
          .flatMap(c => c.checkedTargets ?? []);
        transitionInputs.push({
          id: 'section-table:' + tp,
          citedPaths: [tp],
          ...(ownTargets.length ? { checkedTargets: ownTargets } : {}),
          boundResources: {
            [tp]: {
              resource: { id: prior.id ?? null, version: prior.version },
              sha256: prior.version,
              storage: prior.storage ?? null,
            },
          },
        });
        continue;
      }
      const resolved = await projectPaths.resolve(tp, true).catch(() => null);
      if (!resolved || resolved.relative !== tp) continue;
      const baseTr = await computeBaselineTableTransition(project.root, tp, resolved.file, curSha).catch(() => null);
      if (baseTr && baseTr.status === 'computed') {
        const summaryText = allowTableLiterals
          ? baseTr.summaryLine
          : (baseTr.rowsOld !== undefined && baseTr.rowsNew !== undefined
              ? `${baseTr.rowsOld} -> ${baseTr.rowsNew} rows (column details redacted for caller grant).`
              : 'Table changed since turn-start baseline (details redacted for caller grant).');
        const ownStmt = ownSection.statements.find(s => (s.citedPaths ?? s.links).includes(tp));
        pushItem({
          kind: 'table-transition',
          path: tp,
          ...(ownStmt ? { line: ownStmt.line + 1, quote: ownStmt.quote?.exact ?? ownStmt.source } : {}),
          summary: summaryText,
          source: checkSource,
        });
      }
    }
  }

  if (transitionInputs.length > 0) {
    const transitions = await buildClaimTableTransitionsCold({
      projectRoot: project.root,
      claims: transitionInputs,
      resolveCurrentPath: async rel => (await projectPaths.resolve(rel, true).catch(() => null))?.file ?? null,
      maxTargetedRowChanges: allowTableLiterals ? undefined : 0,
    });
    const emittedTransitions = new Set<string>();
    const emittedStaleClaims = new Set<string>();
    for (const [id, summaries] of transitions) {
      const claim = claimById.get(id);
      for (const tr of summaries) {
        if (tr.status === 'unchanged') continue;
        const summaryText = allowTableLiterals
          ? tr.summaryLine
          : (tr.rowsOld !== undefined && tr.rowsNew !== undefined
              ? `${tr.rowsOld} -> ${tr.rowsNew} rows (column details redacted for caller grant).`
              : 'Table changed since bound version (details redacted for caller grant).');
        const trKey = `${tr.path}\0${tr.boundSha256 ?? ''}\0${tr.currentSha256 ?? ''}`;
        if (!emittedTransitions.has(trKey)) {
          emittedTransitions.add(trKey);
          const ownStmt = claim && claim.line === ownLineId
            ? claim.statement
            : ownSection.statements.find(s => (s.citedPaths ?? s.links).includes(tr.path));
          pushItem({
            kind: 'table-transition',
            path: tr.path,
            ...(ownStmt ? { line: ownStmt.line + 1, quote: ownStmt.quote?.exact ?? ownStmt.source } : {}),
            summary: summaryText,
            source: checkSource,
          });
        }
        if (claim && claim.line !== ownLineId) {
          const staleKey = `${claim.id}\0${tr.path}`;
          if (!emittedStaleClaims.has(staleKey)) {
            emittedStaleClaims.add(staleKey);
            pushItem({
              kind: 'stale-claim',
              path: tr.path,
              line: claim.statement.line + 1,
              quote: claim.statement.quote?.exact ?? claim.statement.source,
              summary: `Claim at L${claim.statement.line + 1} cites ${tr.path} at an older version: ${summaryText}`,
              source: checkSource,
            });
          }
        }
      }
    }
  }

  return out;
}

function withinRoot(root: string, rel: string): string | null {
  const base = path.resolve(root);
  const abs = path.resolve(base, rel);
  return abs === base || abs.startsWith(base + path.sep) ? abs : null;
}

async function inspectNotesDraft(project: Project, text: string): Promise<string[]> {
  const warnings: string[] = [];
  const unfenced = text.replace(/```[\s\S]*?```/g, '');
  const linked = linksOf(unfenced).filter(rel => rel !== projectNotesPath);
  const missing: string[] = [];
  for (const rel of linked.slice(0, 32)) {
    let abs: string | null = null;
    if (rel.startsWith('@')) {
      const cut = rel.indexOf('/');
      const src = cut > 1 ? project.sources?.find(s => s.id === rel.slice(1, cut)) : undefined;
      if (src) abs = withinRoot(src.root, rel.slice(cut + 1));
    } else {
      abs = withinRoot(project.root, rel);
    }
    if (!abs || !(await fs.stat(abs).then(() => true, () => false))) missing.push(rel);
  }
  if (missing.length) {
    const shown = missing.slice(0, 5).join(', ') + (missing.length > 5 ? ` (+${missing.length - 5} more)` : '');
    warnings.push(`Linked file not found in project: ${shown} — verify paths or write files before citing them.`);
  }
  const nonEmptyLines = text.replace(/\r\n/g, '\n').split('\n').filter(l => l.trim() && !/^\s*<!--\s*rho:session\b/.test(l)).length;
  if (nonEmptyLines > 35) {
    warnings.push(`Section has ${nonEmptyLines} content lines (recommended <= 30) — keep project-notes.md concise and lead with key results.`);
  }
  if (chatFillerRe.test(unfenced)) {
    warnings.push('Notes contain chat filler (e.g. greetings or sign-offs) — keep only project facts, numbers and decisions.');
  }
  return warnings;
}

export interface NotesAppendContext {
  project: Project;
  principal: Principal;
  owners: ReturnType<Plugins['project']>;
  workGraph: Pick<WorkLayersService, 'invalidate'>;
  emit: (p: Project, type: string, subject: string) => Promise<void>;
}

// A saved edit consumes a second receipt. Its edit record, then its undo
// group, can still attest to the original author and exact notes request.
function recorded(doc: DocumentState, changeId: string, author: string, request: string) {
  const matches = (group: string) => group.startsWith('notes:' + request + ':') && generated.test(group);
  const receipt = doc.receipts.find(r => r.changeId === changeId);
  const edit = doc.history.find(e => e.changeId === changeId);
  const undo = doc.undo.find(u => u.changeIds?.includes(changeId));
  if (!receipt && !edit && !undo) return false;
  requireThat((!receipt || (receipt.author === author && receipt.kind === 'edit'))
    && (!edit || (edit.author === author && edit.kind === 'edit' && matches(edit.undoGroup)))
    && (!undo || (undo.author === author && matches(undo.group))) && (edit || undo),
    'conflict', 'This notes changeId belongs to another request or its original content can no longer be verified.');
  return true;
}

const generated = /^notes:[a-f0-9]{64}:(\d+):([a-f0-9]{64})$/;

function verifiedPrefix(section: string, proof: RegExpExecArray | null) {
  if (!proof || Number(proof[1]) > section.length) return null;
  const prefix = section.slice(0, Number(proof[1]));
  return digest(prefix) === proof[2] ? prefix : null;
}

export async function handleNotesAppend(ctx: NotesAppendContext, b: any) {
  const { project: p, principal, owners, workGraph, emit } = ctx;
  const docs = owners.need('documents');
  const sessionId = principal.conversationId ?? principal.id;
  requireThat(b.sessionId === undefined || b.sessionId === sessionId, 'scope',
    'Only your own notes section can be updated. Omit sessionId to use the connected session.');
  const extend = b.mode === 'extend';
  requireThat(!extend || (b.body?.trim() && !b.sections), 'invalid', 'To extend your notes, send a new title and body without sections.');
  const rendered = renderNotesSection(sessionId, { title: b.title, sections: b.sections, body: b.body, checks: b.checks });
  requireThat(singleSessionSection(rendered, sessionId), 'invalid',
    'Keep the update within a single notes section. Use level-three headings and close any code fences.');
  const opened = await docs.open(projectNotesPath, principal.id);
  // Bind a retry to the submitted addition, independently of later edits.
  // Keep the original request identity for the default replacement mode.
  const request = digest(canonical({ sessionId, rendered, replies: b.replies ?? [], by: principal.id, ...(extend && { mode: 'extend' }) }));
  const repeated = recorded(opened, b.changeId, principal.id, request);
  const annotations = b.replies?.length ? owners.need('annotations') : null;
  const replies = annotations ? await annotations.prepareReplies(b.replies.map((item: any, i: number) => ({
    ...item, changeId: item.changeId ?? 'notes-reply:' + digest(canonical([principal.id, b.changeId, i])),
  })), principal.id) : [];
  let finalDoc = opened;
  let action: 'created' | 'updated' | 'appended' | 'idempotent' = 'idempotent';
  let savedToDisk = !opened.dirty;
  if (!repeated) {
    const wasDirty = Boolean(opened.dirty);
    const patch = computeNotesSectionEdit(opened.content, sessionId, rendered);
    requireThat(!extend || patch.action === 'updated', 'condition', 'Write an initial section before extending your notes.');
    let next = rendered;
    if (patch.action === 'updated') {
      // The generated prefix ends before any margin added by a collaborator.
      // Saving that margin must never make it part of the next replacement.
      const last = opened.undo.findLast(u => u.author === principal.id && generated.test(u.group));
      const proof = last ? generated.exec(last.group) : null;
      const draft = opened.content.slice(patch.from, patch.to);
      const prior = verifiedPrefix(draft, proof);
      if (extend && prior) next = prior + renderNotesAddition(b.title, b.body);
      let merged: string | null = null;
      if (prior) {
        // A single newline renders as a space in Markdown. Keep any adjacent
        // margin in its own paragraph without rewriting or absorbing its text.
        const tail = draft.slice(prior.length);
        const gap = tail && !/^[\r\n]/.test(tail) ? '\n' : '';
        merged = next + gap + tail;
      } else if (wasDirty && !extend) {
        const base = await docs.editBase(opened.id, opened.version);
        const old = base && computeNotesSectionEdit(base, sessionId, rendered);
        const saved = base && old && old.action === 'updated' && verifiedPrefix(base.slice(old.from, old.to), proof);
        if (saved) merged = mergeText(saved, draft, rendered);
      }
      requireThat(merged !== null, 'conflict',
        'The generated section changed or cannot be verified. Reconcile it in Project notes before updating.');
      const delta = span(draft, merged);
      patch.to = patch.from + delta.to;
      patch.from += delta.from;
      patch.insert = delta.insert;
    }
    const group = ['notes', request, next.length, digest(next)].join(':');
    action = patch.action;
    const edited = await docs.edit(
      opened.id,
      opened.version,
      [{ from: patch.from, to: patch.to, insert: patch.insert }],
      group,
      principal.id,
      { changeId: b.changeId, expectedRevision: opened.revision },
    );
    finalDoc = edited;
    if (!wasDirty) {
      try {
        finalDoc = await docs.save(
          edited.id,
          edited.version,
          edited.diskDigest,
          principal.id,
          { changeId: 'notes-save:' + digest(canonical([principal.id, b.changeId])), expectedRevision: edited.revision },
        );
        savedToDisk = true;
      } catch {
        // Preserve live shared buffer honestly if concurrent external disk write occurred.
        savedToDisk = false;
      }
    } else {
      // Respect human unsaved edits in Studio: update shared buffer & undo stack without force-saving disk.
      savedToDisk = false;
    }
    await emit(p, 'document.changed', finalDoc.id);
  }
  const replyResults: Array<{ annotationId: string; version: number; messageId?: string }> = [];
  const syncReviewIndex = async () => {
    if (replyResults.length === 0 || !annotations) return;
    const [threads, resources, documents] = await Promise.all([
      annotations.state().catch(() => []),
      owners.retainedResources().then(rs => rs.map(r => ({
        id: r.id,
        version: r.version,
        path: (r.provenance as { originalPath?: string } | undefined)?.originalPath ?? r.path ?? null,
      }))).catch(() => []),
      owners.documentSummaries().catch(() => []),
    ]);
    await syncWorkspaceReviewIndex({ projectRoot: p.root, isManagedWorkspace: Boolean(p.workspace), threads, resources, documents }).catch(() => {});
  };
  for (const item of replies) {
    try {
      const replied = await annotations!.reply(item, principal.id);
      const receipt = replied.receipt;
      const messageId = digest(canonical([item.annotationId, receipt.version, receipt.requestDigest]));
      replyResults.push({ annotationId: item.annotationId, version: receipt.version, messageId });
      await emit(p, 'annotation.changed', item.annotationId);
    } catch (error) {
      await syncReviewIndex();
      workGraph.invalidate(p.id);
      // A concurrent edit or I/O error can occur after successful preflight.
      // Report durable receipts rather than implying the body was rolled back.
      const cause = error instanceof Fault ? error : null;
      throw new Fault(cause?.kind ?? 'unavailable', 'Notes recorded. Reply batch interrupted. ' + (cause?.message ?? ''), {
        ...cause?.details, sessionNotesRecorded: true, savedToDisk, bufferDirty: finalDoc.dirty,
        version: finalDoc.version, completedReplies: replyResults, interruptedReply: item.changeId,
      });
    }
  }
  await syncReviewIndex();
  workGraph.invalidate(p.id);
  const bufferDirty = Boolean(finalDoc.dirty);
  const checkSource: NotesCheckSource = bufferDirty || !savedToDisk ? 'buffer' : 'disk';
  const normalizedContent = finalDoc.content ? finalDoc.content.replace(/\r\n/g, '\n') : '';
  const meanings = normalizedContent ? notesMeaning(normalizedContent, { projectId: p.id }) : [];
  const ownSection = meanings.find(s => s.conversationId === sessionId) ?? null;
  const draftChecked = extend ? renderNotesAddition(b.title, b.body) : rendered;
  const isOperator = principal.id === 'operator' || principal.methods.includes('*');
  const allowTableLiterals = isOperator
    || principal.methods.includes('data.page')
    || principal.methods.includes('resource.read');
  const citedTabularPaths = [...new Set(
    [
      ...linksOf(draftChecked),
      ...(ownSection ? ownSection.statements.flatMap(s => [...(s.citedPaths ?? s.links)]) : []),
    ].filter(rel => rel !== projectNotesPath && isSupportedTabularPath(rel)),
  )];
  const notesProjectPaths = new ProjectPaths(
    p.root,
    (p.sources ?? []).map(s => ({ id: s.id, root: s.root, name: s.name ?? s.id })),
  );
  const [openNotes, pendingOps, baseWarnings, sectionChecks, affectedDownstream, citedTableFacts, scratchFiles] = await Promise.all([
    readOpenAnnotationSummaries(p.root, metadata(p, 'annotations')).catch(() => []),
    readColdManagedOperations(p.root, undefined, metadata(p)).catch(() => []),
    inspectNotesDraft(p, draftChecked).catch(() => []),
    ownSection
      ? runSectionFindingChecksInMemory(p, principal, normalizedContent, ownSection, sessionId, checkSource).catch(() => [])
      : Promise.resolve<NotesAppendSectionCheck[]>([]),
    ownSection
      ? computeAffectedDownstreamInMemory(p, principal, meanings, ownSection, sessionId, draftChecked, checkSource, repeated).catch(() => [])
      : Promise.resolve<NotesAppendAffectedDownstream[]>([]),
    citedTabularPaths.length
      ? inspectCitedTableFacts(notesProjectPaths, citedTabularPaths, draftChecked, allowTableLiterals).catch(() => [])
      : Promise.resolve<CitedTableFact[]>([]),
    listScratchAnalysisFiles(p.root, 8).catch(() => []),
  ]);
  const warnings = [...baseWarnings];
  for (const tf of citedTableFacts) {
    if (tf.anomalies.length > 0) {
      warnings.push(
        `Table fact (${tf.path}, ${tf.rows}x${tf.cols}): ${tf.anomalies.slice(0, 3).join('; ')} — verify whether this reflects biology or preprocessing before finalizing conclusions.`,
      );
    }
  }
  for (const item of affectedDownstream) {
    if (item.kind === 'table-transition' && /collapsed to 0|non-zero -> 0|sign flip/i.test(item.summary)) {
      warnings.push(
        `Table transition (${item.path ?? 'table'}): ${item.summary} — inspect prior vs updated outputs before finalizing conclusions.`,
      );
    }
  }
  const scratchTablesOrScripts = scratchFiles.filter(f => /\.(?:csv|tsv|tab|py|r)$/i.test(f));
  if (scratchTablesOrScripts.length > 0 && !/(?:scratch|sensitivit|alternative|counterexample|对照|敏感性)/i.test(draftChecked)) {
    const sample = scratchTablesOrScripts.slice(0, 3).join(', ');
    const more = scratchTablesOrScripts.length > 3 ? ` (+${scratchTablesOrScripts.length - 3} more)` : '';
    warnings.push(
      `Unarchived .rho/scratch/ files detected (${sample}${more}): if these hold sensitivity runs or alternative analyses, record their outcome in ### Choices or save key comparison tables under outputs/.`,
    );
  }
  const replyMechanicalWarnings = await collectWorkspaceReplyWarnings(p.root, draftChecked).catch(() => []);
  for (const mw of replyMechanicalWarnings) {
    if (!warnings.includes(mw)) warnings.push(mw);
  }
  const lines = normalizedContent ? normalizedContent.split('\n').length : 0;
  return {
    path: projectNotesPath,
    sessionId,
    action,
    version: finalDoc.version,
    revision: finalDoc.revision,
    lines,
    savedToDisk,
    bufferDirty,
    checkSource,
    sectionChecks,
    affectedDownstream,
    ...(citedTableFacts.length ? { citedTableFacts } : {}),
    ...(replyResults.length ? { replies: replyResults } : {}),
    ...(warnings.length ? { warnings } : {}),
    continuity: {
      openStickyNotes: openNotes.length,
      pendingManagedOps: pendingOps.length,
      sessionNotesRecorded: true,
    },
  };
}
