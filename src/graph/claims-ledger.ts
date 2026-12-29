import { notesMeaning, type SessionMeaning, type Statement } from '../notes-meaning.js';
import {
  anchorStem,
  computeAnchorHash,
  computeClaimId,
  computeLegacyAnchorHash,
  computeLegacyClaimId,
  computeLegacySubstantiveSig,
  computeSubstantiveSig,
  diceSimilarity,
  extractCheckRowKey,
  extractEntityLabelTokens,
  legacyAnchorStem,
  resolveClaimSelector,
  shortHash8,
  stripMarkdownLinkTargets,
  type ClaimSelector,
} from './hash.js';
import type { ClaimLedgerRow } from './sqlite-store.js';

export {
  CLAIMS_LEDGER_SCHEMA_VERSION,
  MAX_CLAIMS_LEDGER_ENTRIES,
  ClaimsLedgerStore,
  type ClaimLedgerBackend,
  type ClaimRecords,
  type LedgerLimits,
} from './claims-ledger-store.js';

export {
  computeAnchorHash,
  computeClaimId,
  computeLegacyAnchorHash,
  computeLegacyClaimId,
  computeLegacySubstantiveSig,
  resolveClaimSelector,
  type ClaimSelector,
};

export interface AlignClaimLedgerInput {
  meanings: readonly SessionMeaning[];
  existingRows: readonly ClaimLedgerRow[];
  projectId?: string;
  notesRevision?: string;
  /** Optional saved notes text when aligning an unsaved draft to detect quote divergence. */
  savedNotesText?: string;
  /** Current notes text being aligned (paired with `savedNotesText` for draft-divergence guards). */
  notesText?: string;
}

export interface AlignedClaimEntry {
  statement: Statement;
  lineKey: string;
  claimId: string;
  anchorHash: string;
  legacyAnchorHash: string;
  existing: ClaimLedgerRow | null;
  selector: ClaimSelector;
  ambiguous: boolean;
  migratedFromLegacy: boolean;
  substantiveUnchanged: boolean;
}

export interface AlignClaimLedgerResult {
  entries: Map<Statement, AlignedClaimEntry>;
  statementToRow: Map<Statement, ClaimLedgerRow>;
  claimIds: Map<Statement, string>;
  selectors: Map<Statement, ClaimSelector>;
  ambiguousStatements: Set<Statement>;
  migratedAnchors: Map<string, string>;
}

function parseBoundKeys(json: string): string[] {
  try {
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.keys(parsed) : [];
  } catch {
    return [];
  }
}

function hasIncompatibleEntityKeys(stmt: Statement, citedPaths: readonly string[], row: ClaimLedgerRow): boolean {
  const stmtRowKey = extractCheckRowKey(stmt.source);
  const rowRowKey = extractCheckRowKey(row.exactQuote);
  if (stmtRowKey && rowRowKey && stmtRowKey.toLowerCase() !== rowRowKey.toLowerCase()) return true;

  const stmtLabels = extractEntityLabelTokens(stmt.text, citedPaths);
  const rowLabels = extractEntityLabelTokens(row.exactQuote, parseBoundKeys(row.boundResourcesJson));
  if (stmtLabels.length > 0 && rowLabels.length > 0) {
    const rowSet = new Set(rowLabels);
    if (!stmtLabels.some(tok => rowSet.has(tok))) return true;
  }
  return false;
}

function legacySubstantiveCandidates(stmt: Statement): string[] {
  const cited = stmt.citedPaths ?? stmt.links;
  const allWithAlts = [...new Set([...cited, ...(stmt.alternatives ?? []).flatMap(o => o.links)])];
  const combinedText = stmt.text + ' ' + (stmt.alternatives ?? []).map(a => a.text).join(' ');
  const out = new Set<string>([
    computeLegacySubstantiveSig(stmt.kind, combinedText, cited),
    computeLegacySubstantiveSig(stmt.kind, combinedText, allWithAlts),
    computeSubstantiveSig(stmt.kind, combinedText, allWithAlts),
  ]);
  return [...out];
}

// Reconcile parsed statements against existing ledger rows with:
// 1. Project-scoped `anchorHash` & `claimId` derivation (eliminating cross-project collisions).
// 2. Legacy `anchorHash` / `legacyClaimId` / `legacySubstantiveSig` migration guard preserving `substantiveAt`.
// 3. Hard entity-key + duplicate-quote + draft-divergence + Pass-2 tie ambiguity guards (never forces 1-to-1 binding).
export function alignClaimLedger(input: AlignClaimLedgerInput): AlignClaimLedgerResult {
  const entries = new Map<Statement, AlignedClaimEntry>();
  const statementToRow = new Map<Statement, ClaimLedgerRow>();
  const claimIds = new Map<Statement, string>();
  const selectors = new Map<Statement, ClaimSelector>();
  const ambiguousStatements = new Set<Statement>();
  const migratedAnchors = new Map<string, string>();

  const byAnchor = new Map<string, ClaimLedgerRow>(input.existingRows.map(r => [r.anchorHash, r]));
  const byLineKey = new Map<string, ClaimLedgerRow[]>();
  for (const row of input.existingRows) {
    byLineKey.set(row.lineKey, [...(byLineKey.get(row.lineKey) ?? []), row]);
  }

  let savedQuotesByLine: Map<string, Set<string>> | null = null;
  if (input.savedNotesText !== undefined && input.notesText !== undefined && input.savedNotesText !== input.notesText) {
    savedQuotesByLine = new Map();
    for (const sec of notesMeaning(input.savedNotesText, { projectId: input.projectId })) {
      const lk = 'l:' + (sec.conversationId ?? 'notes:' + sec.title);
      for (const s of sec.statements) {
        if (s.kind !== 'finding' && s.kind !== 'choice') continue;
        const k = `${lk}\0${s.kind}`;
        const set = savedQuotesByLine.get(k) ?? new Set<string>();
        set.add(s.quote?.exact ?? s.source);
        savedQuotesByLine.set(k, set);
      }
    }
  }

  const matchedAnchors = new Set<string>();
  const usedOutputAnchors = new Set<string>();
  const projectPrefix = input.projectId ? `c:${shortHash8(`project:${input.projectId}`)}:` : '';
  let collisionCounter = 0;

  for (const section of input.meanings) {
    const sectionKey = section.conversationId ?? 'notes:' + section.title;
    const lineKey = 'l:' + sectionKey;
    const candidates = byLineKey.get(lineKey) ?? [];
    const seenAnchors = new Map<string, number>();
    const legacySeenAnchors = new Map<string, number>();

    interface StmtMeta {
      stmt: Statement;
      citedPaths: string[];
      projectAnchorHash: string;
      legacyAnchorHash: string;
      legacyClaimId: string;
      legacySubSigs: string[];
      exactQuote: string;
      selector: ClaimSelector;
      ambiguous: boolean;
      migratedFromLegacy: boolean;
      matchedRow: ClaimLedgerRow | null;
    }

    const metas: StmtMeta[] = [];
    const quoteOcc = new Map<string, number>();
    for (const stmt of section.statements) {
      if (stmt.kind !== 'finding' && stmt.kind !== 'choice') continue;
      const citedPaths = [...(stmt.citedPaths ?? stmt.links)];
      const stemSeed = `${stmt.kind}\0${[...citedPaths].sort()[0] ?? ''}\0${anchorStem(stmt.text, citedPaths)}`;
      const occ = seenAnchors.get(stemSeed) ?? 0;
      seenAnchors.set(stemSeed, occ + 1);
      const projectAnchorHash = computeAnchorHash(sectionKey, stmt.kind, stmt.text, citedPaths, occ, input.projectId);

      const legacyPaths = [...new Set([...citedPaths, ...(stmt.alternatives ?? []).flatMap(o => o.links)])];
      const legacySeed = `${stmt.kind}\0${[...legacyPaths].sort()[0] ?? ''}\0${legacyAnchorStem(stmt.text, legacyPaths)}`;
      const legacyOcc = legacySeenAnchors.get(legacySeed) ?? 0;
      legacySeenAnchors.set(legacySeed, legacyOcc + 1);
      const legacyAnchorHash = stmt.legacyAnchorHash
        ?? computeLegacyAnchorHash(sectionKey, stmt.kind, stmt.text, legacyPaths, legacyOcc);
      const legacyClaimId = computeLegacyClaimId(lineKey, legacyAnchorHash);

      const exactQuote = stmt.quote?.exact ?? stmt.source;
      const qKey = `${stmt.kind}\0${exactQuote}`;
      const qOcc = stmt.selector?.occurrenceIndex ?? (quoteOcc.get(qKey) ?? 0);
      quoteOcc.set(qKey, qOcc + 1);

      const draftDiverged = Boolean(
        savedQuotesByLine && !savedQuotesByLine.get(`${lineKey}\0${stmt.kind}`)?.has(exactQuote),
      );
      const ambiguous = Boolean(stmt.ambiguous || stmt.selector?.ambiguous || draftDiverged);
      const selector: ClaimSelector = {
        ...(input.projectId ? { projectId: input.projectId } : stmt.selector?.projectId ? { projectId: stmt.selector.projectId } : {}),
        ...(input.notesRevision ? { notesRevision: input.notesRevision } : stmt.selector?.notesRevision ? { notesRevision: stmt.selector.notesRevision } : {}),
        lineKey,
        kind: stmt.kind,
        exactQuote,
        prefixQuote: stmt.quote?.prefix ?? stmt.selector?.prefixQuote ?? '',
        suffixQuote: stmt.quote?.suffix ?? stmt.selector?.suffixQuote ?? '',
        occurrenceIndex: qOcc,
        ...(ambiguous ? { ambiguous: true } : {}),
      };

      metas.push({
        stmt,
        citedPaths,
        projectAnchorHash,
        legacyAnchorHash,
        legacyClaimId,
        legacySubSigs: legacySubstantiveCandidates(stmt),
        exactQuote,
        selector,
        ambiguous,
        migratedFromLegacy: false,
        matchedRow: null,
      });
    }

    // Pass 1: exact current anchorHash match (skipping ambiguous statements).
    const pending: StmtMeta[] = [];
    for (const meta of metas) {
      if (meta.ambiguous) continue;
      const exact = byAnchor.get(meta.projectAnchorHash);
      if (exact && exact.lineKey === lineKey && exact.kind === meta.stmt.kind
          && !matchedAnchors.has(exact.anchorHash)
          && !hasIncompatibleEntityKeys(meta.stmt, meta.citedPaths, exact)) {
        meta.matchedRow = exact;
        matchedAnchors.add(exact.anchorHash);
      } else {
        pending.push(meta);
      }
    }

    // Pass 1b (Migration Guard): match pre-WP-06 rows via legacyAnchorHash / legacyClaimId.
    const stillPending: StmtMeta[] = [];
    for (const meta of pending) {
      const byLegacyAnchor = byAnchor.get(meta.legacyAnchorHash);
      const legacyRow = (byLegacyAnchor && byLegacyAnchor.lineKey === lineKey && byLegacyAnchor.kind === meta.stmt.kind && !matchedAnchors.has(byLegacyAnchor.anchorHash))
        ? byLegacyAnchor
        : candidates.find(r => r.claimId === meta.legacyClaimId && r.kind === meta.stmt.kind && !matchedAnchors.has(r.anchorHash));
      if (legacyRow && !hasIncompatibleEntityKeys(meta.stmt, meta.citedPaths, legacyRow)) {
        meta.matchedRow = legacyRow;
        meta.migratedFromLegacy = true;
        matchedAnchors.add(legacyRow.anchorHash);
      } else {
        stillPending.push(meta);
      }
    }

    // Pass 2: W3C TextQuoteSelector + shared-path + bigram Dice fuzzy match with hard entity-key
    // and tie-rejection guards so ambiguous candidates are never force-bound 1-to-1.
    interface ScoredCandidate { meta: StmtMeta; row: ClaimLedgerRow; score: number }
    const candidatesByMeta = new Map<StmtMeta, ScoredCandidate[]>();
    for (const meta of stillPending) {
      const pathSet = new Set(meta.citedPaths);
      const scored: ScoredCandidate[] = [];
      for (const row of candidates) {
        if (matchedAnchors.has(row.anchorHash) || row.kind !== meta.stmt.kind) continue;
        if (hasIncompatibleEntityKeys(meta.stmt, meta.citedPaths, row)) continue;
        const exactSim = diceSimilarity(meta.exactQuote, row.exactQuote);
        const proseSim = diceSimilarity(stripMarkdownLinkTargets(meta.exactQuote), stripMarkdownLinkTargets(row.exactQuote));
        const rowBoundPaths = parseBoundKeys(row.boundResourcesJson);
        const sharedPath = rowBoundPaths.length > 0 && rowBoundPaths.some(p => pathSet.has(p));
        const sameSubSig = row.substantiveSig === meta.stmt.substantiveSig || meta.legacySubSigs.includes(row.substantiveSig);
        const ctxSim = meta.stmt.quote
          ? 0.5 * (diceSimilarity(meta.stmt.quote.prefix, row.prefixQuote) + diceSimilarity(meta.stmt.quote.suffix, row.suffixQuote))
          : 0;
        const eligible = (sameSubSig && exactSim >= 0.45) || (exactSim >= 0.65 && proseSim >= 0.55);
        if (!eligible) continue;
        const score = exactSim + (sameSubSig ? 0.25 : 0) + (sharedPath ? 0.15 : 0) + 0.1 * ctxSim;
        scored.push({ meta, row, score });
      }
      scored.sort((a, b) => b.score - a.score);
      if (scored.length >= 2 && scored[0]!.score - scored[1]!.score < 0.01) {
        meta.ambiguous = true;
        meta.selector.ambiguous = true;
      } else if (scored.length >= 1) {
        candidatesByMeta.set(meta, scored);
      }
    }

    // Detect competing pending statements tied for the exact same ledger row.
    const rowTopCompetitors = new Map<string, ScoredCandidate[]>();
    for (const scored of candidatesByMeta.values()) {
      const top = scored[0]!;
      rowTopCompetitors.set(top.row.anchorHash, [...(rowTopCompetitors.get(top.row.anchorHash) ?? []), top]);
    }
    const tiedMetas = new Set<StmtMeta>();
    for (const list of rowTopCompetitors.values()) {
      if (list.length < 2) continue;
      list.sort((a, b) => b.score - a.score);
      if (list[0]!.score - list[1]!.score < 0.01) {
        for (const item of list) {
          if (list[0]!.score - item.score < 0.01) {
            tiedMetas.add(item.meta);
            item.meta.ambiguous = true;
            item.meta.selector.ambiguous = true;
          }
        }
      }
    }

    const greedyPairs: ScoredCandidate[] = [];
    for (const [meta, scored] of candidatesByMeta) {
      if (tiedMetas.has(meta)) continue;
      greedyPairs.push(...scored);
    }
    greedyPairs.sort((a, b) => b.score - a.score);
    for (const pair of greedyPairs) {
      if (pair.meta.matchedRow || matchedAnchors.has(pair.row.anchorHash)) continue;
      pair.meta.matchedRow = pair.row;
      matchedAnchors.add(pair.row.anchorHash);
    }

    // Materialize final identities, migration upgrades, and substantiveUnchanged flags.
    for (const meta of metas) {
      const existing = meta.matchedRow;
      let anchorHash: string;
      let claimId: string;
      const needsProjectUpgrade = Boolean(existing && input.projectId && !existing.claimId.startsWith(projectPrefix));
      if (existing && !needsProjectUpgrade) {
        anchorHash = existing.anchorHash;
        claimId = existing.claimId;
      } else {
        anchorHash = meta.projectAnchorHash;
        if ((!existing && byAnchor.has(anchorHash)) || usedOutputAnchors.has(anchorHash)) {
          anchorHash = `${anchorHash}_${collisionCounter++}`;
        }
        claimId = computeClaimId(lineKey, anchorHash, input.projectId);
        if (existing && needsProjectUpgrade) {
          meta.migratedFromLegacy = true;
          migratedAnchors.set(existing.anchorHash, anchorHash);
        }
      }
      usedOutputAnchors.add(anchorHash);

      const sameCheck = /\[check\s/.test(meta.stmt.source) && existing?.exactQuote === meta.exactQuote;
      const substantiveUnchanged = Boolean(
        existing && (
          existing.substantiveSig === meta.stmt.substantiveSig
          || meta.legacySubSigs.includes(existing.substantiveSig)
          || sameCheck
        ),
      );

      meta.stmt.anchorHash = anchorHash;
      meta.stmt.selector = meta.selector;
      if (meta.ambiguous) {
        meta.stmt.ambiguous = true;
        ambiguousStatements.add(meta.stmt);
      }
      if (existing) statementToRow.set(meta.stmt, existing);
      claimIds.set(meta.stmt, claimId);
      selectors.set(meta.stmt, meta.selector);
      entries.set(meta.stmt, {
        statement: meta.stmt,
        lineKey,
        claimId,
        anchorHash,
        legacyAnchorHash: meta.legacyAnchorHash,
        existing,
        selector: meta.selector,
        ambiguous: meta.ambiguous,
        migratedFromLegacy: meta.migratedFromLegacy,
        substantiveUnchanged,
      });
    }
  }

  return { entries, statementToRow, claimIds, selectors, ambiguousStatements, migratedAnchors };
}
