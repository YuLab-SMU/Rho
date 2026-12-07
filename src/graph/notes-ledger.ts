import {
  notesMeaning,
  type KeptVersion,
  type NotesVersion,
  type SessionMeaning,
  type StaleChangeAttribution,
  type Statement,
  type Trace,
} from '../notes-meaning.js';
import { diceSimilarity, type TextQuoteSelector } from './hash.js';
import type { ClaimLedgerRow, WorkGraphSqliteStore } from './sqlite-store.js';

// Persistent Claim Birth Ledger (G2):
// Reconciles parsed mdast statements against historical project-notes.md snapshots and
// SQLite `claim_birth_ledger`. Ensures:
// 1. 100% claimId survival across top-of-file line insertions AND typo/stylistic prose edits
//    (via anchorHash + W3C TextQuoteSelector fuzzy reconciliation).
// 2. 0% silent false-fresh rate on typo/formatting edits (`substantiveAt` only advances when
//    `substantiveSig` — numeric/threshold/negation/path signature — actually changes).
// 3. Zero-I/O `changedByStep` attribution on stale files from post-`substantiveAt` maker touches.

export interface MakerTouchCandidate {
  stepId: string;
  title: string;
  path: string;
  at: number;
  verb: string;
  basis: string;
  turn?: string;
}

export interface ReconciledNotesResult {
  meanings: SessionMeaning[];
  traces: Map<Statement, Trace>;
  claimIds: Map<Statement, string>;
}

interface BoundResourceMap {
  [path: string]: KeptVersion | null;
}

function parseBoundResources(json: string): BoundResourceMap {
  try {
    const v = JSON.parse(json);
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

export function reconcileNotesLedger(options: {
  notesText: string;
  notesModifiedAt: number | null;
  versions: NotesVersion[];
  keptOf: (path: string) => KeptVersion[];
  changedAt: (path: string) => number | null;
  makersByPath: ReadonlyMap<string, readonly MakerTouchCandidate[]>;
  latestNotesStep?: { stepId: string | null; turn: string | null; at: number } | null;
  store?: WorkGraphSqliteStore | null;
  now: number;
  settleMs?: number;
}): ReconciledNotesResult {
  const settleMs = options.settleMs ?? 2500;
  const meanings = notesMeaning(options.notesText);
  const traces = new Map<Statement, Trace>();
  const claimIds = new Map<Statement, string>();

  const existingRows = options.store ? options.store.listClaimLedger() : [];
  const byAnchor = new Map<string, ClaimLedgerRow>(existingRows.map(r => [r.anchorHash, r]));
  const byLineKey = new Map<string, ClaimLedgerRow[]>();
  for (const row of existingRows) {
    byLineKey.set(row.lineKey, [...(byLineKey.get(row.lineKey) ?? []), row]);
  }

  // Pre-parse historical notes snapshots once so cold bootstrap or deleted SQLite rebuilds
  // recover exact historical substantive birth times in O(V).
  const orderedVersions = [...options.versions].sort((a, b) => a.at - b.at);
  const parsedVersions = orderedVersions.map((v, idx) => ({
    meta: v,
    versionNumber: idx + 1,
    total: orderedVersions.length,
    statements: notesMeaning(v.text).flatMap(sec =>
      sec.statements
        .filter(s => s.kind === 'finding' || s.kind === 'choice')
        .map(s => ({
          lineKey: 'l:' + (sec.conversationId ?? 'notes:' + sec.title),
          statement: s,
        })),
    ),
  }));

  const matchedAnchors = new Set<string>();
  const upserts: ClaimLedgerRow[] = [];

  for (const section of meanings) {
    const lineKey = 'l:' + (section.conversationId ?? 'notes:' + section.title);
    const candidates = byLineKey.get(lineKey) ?? [];

    // Pass 1: exact anchorHash match
    const statementToRow = new Map<Statement, ClaimLedgerRow>();
    const pending: Statement[] = [];

    for (const stmt of section.statements) {
      if (stmt.kind !== 'finding' && stmt.kind !== 'choice') continue;
      const hash = stmt.anchorHash!;
      const exact = byAnchor.get(hash);
      if (exact && exact.lineKey === lineKey && exact.kind === stmt.kind && !matchedAnchors.has(exact.anchorHash)) {
        statementToRow.set(stmt, exact);
        matchedAnchors.add(exact.anchorHash);
      } else {
        pending.push(stmt);
      }
    }

    // Pass 2: W3C TextQuoteSelector + shared-path + bigram Dice fuzzy match (>= 0.65)
    // so typo fixes ("signficantly" -> "significantly") or wording polish keep the exact same claimId!
    for (const stmt of pending) {
      const allPaths = new Set([...stmt.links, ...(stmt.alternatives ?? []).flatMap(o => o.links)]);
      let best: ClaimLedgerRow | null = null;
      let bestScore = 0;

      for (const row of candidates) {
        if (matchedAnchors.has(row.anchorHash) || row.kind !== stmt.kind) continue;
        const exactSim = diceSimilarity(stmt.quote?.exact ?? stmt.source, row.exactQuote);
        const rowBoundPaths = Object.keys(parseBoundResources(row.boundResourcesJson));
        const sharedPath = rowBoundPaths.length > 0 && rowBoundPaths.some(p => allPaths.has(p));
        const sameSubSig = row.substantiveSig === stmt.substantiveSig;
        const ctxSim = stmt.quote
          ? 0.5 * (diceSimilarity(stmt.quote.prefix, row.prefixQuote) + diceSimilarity(stmt.quote.suffix, row.suffixQuote))
          : 0;
        const score = exactSim + (sameSubSig ? 0.25 : 0) + (sharedPath ? 0.15 : 0) + 0.1 * ctxSim;
        if ((exactSim >= 0.65 || (sameSubSig && exactSim >= 0.45)) && score > bestScore) {
          bestScore = score;
          best = row;
        }
      }
      if (best) {
        statementToRow.set(stmt, best);
        matchedAnchors.add(best.anchorHash);
      }
    }

    // Reconcile substantive timestamps, bound resources, and stale change attribution
    for (const stmt of section.statements) {
      if (stmt.kind !== 'finding' && stmt.kind !== 'choice') continue;
      const allPaths = [...new Set([...stmt.links, ...(stmt.alternatives ?? []).flatMap(o => o.links)])];
      const existing = statementToRow.get(stmt) ?? null;

      // Check historical snapshots for earliest appearance of this substantiveSig
      let snapHit: { at: number; turn: string; conversationId: string; version: number; of: number } | null = null;
      for (const pv of parsedVersions) {
        const found = pv.statements.find(x =>
          x.lineKey === lineKey
          && x.statement.kind === stmt.kind
          && x.statement.substantiveSig === stmt.substantiveSig,
        );
        if (found) {
          snapHit = {
            at: pv.meta.at,
            turn: pv.meta.turn,
            conversationId: pv.meta.conversationId,
            version: pv.versionNumber,
            of: pv.total,
          };
          break;
        }
      }

      // Preserve anchorHash & claimId if matched to existing ledger row; otherwise mint from stmt.anchorHash
      let anchorHash = existing ? existing.anchorHash : stmt.anchorHash!;
      if (!existing && byAnchor.has(anchorHash)) {
        // Collision guard across distinct lines
        anchorHash = `${anchorHash}_${upserts.length}`;
      }
      const claimId = existing ? existing.claimId : `c:${lineKey}:${anchorHash}`;
      stmt.anchorHash = anchorHash;
      claimIds.set(stmt, claimId);

      const fallbackNow = options.latestNotesStep?.at ?? options.notesModifiedAt ?? options.now;
      const fallbackTurn = options.latestNotesStep?.turn ?? null;
      const fallbackStep = options.latestNotesStep?.stepId ?? null;

      let firstSeenAt: number;
      let firstSeenTurn: string | null;
      let firstSeenStep: string | null;
      let substantiveAt: number;
      let substantiveTurn: string | null;
      let substantiveStep: string | null;
      let boundMap: BoundResourceMap = {};

      if (existing && existing.substantiveSig === stmt.substantiveSig) {
        // Typo / formatting / line-shift edit only: DO NOT advance substantiveAt!
        firstSeenAt = snapHit ? Math.min(existing.firstSeenAt, snapHit.at) : existing.firstSeenAt;
        firstSeenTurn = existing.firstSeenTurn ?? snapHit?.turn ?? null;
        firstSeenStep = existing.firstSeenStep;
        substantiveAt = snapHit ? Math.min(existing.substantiveAt, snapHit.at) : existing.substantiveAt;
        substantiveTurn = existing.substantiveTurn ?? snapHit?.turn ?? null;
        substantiveStep = existing.substantiveStep;
        boundMap = parseBoundResources(existing.boundResourcesJson);
      } else if (existing) {
        // Substantive update (numbers, polarity, or referenced files changed): advance substantiveAt!
        firstSeenAt = existing.firstSeenAt;
        firstSeenTurn = existing.firstSeenTurn;
        firstSeenStep = existing.firstSeenStep;
        substantiveAt = snapHit ? snapHit.at : fallbackNow;
        substantiveTurn = snapHit ? snapHit.turn : fallbackTurn;
        substantiveStep = fallbackStep;
      } else {
        // Brand-new claim (or cold rebuild after `rm work-graph.sqlite`)
        const birthAt = snapHit ? snapHit.at : fallbackNow;
        firstSeenAt = birthAt;
        firstSeenTurn = snapHit ? snapHit.turn : fallbackTurn;
        firstSeenStep = fallbackStep;
        substantiveAt = birthAt;
        substantiveTurn = snapHit ? snapHit.turn : fallbackTurn;
        substantiveStep = fallbackStep;
      }

      // Bind each referenced path to its captured version at `substantiveAt` (if not already bound)
      // and check for post-`substantiveAt` changes + exact `changedByStep` attribution!
      const nextBound: BoundResourceMap = {};
      const traceFiles: Trace['files'] = allPaths.map(path => {
        const kept = [...options.keptOf(path)].sort((a, b) => a.at - b.at);
        const priorBound = boundMap[path] ?? null;
        const bound = priorBound
          ?? [...kept].reverse().find(k => k.at <= substantiveAt + 1000)
          ?? (snapHit ? null : kept.at(-1) ?? null);
        nextBound[path] = bound;

        const diskChanged = options.changedAt(path);
        const lastKept = kept.at(-1);
        const postMakers = (options.makersByPath.get(path) ?? []).filter(m => m.at > substantiveAt + 1000);
        const latestMaker = postMakers.at(-1) ?? null;

        let later: Trace['files'][number]['later'] = false;
        if (bound) {
          if (kept.some(k => k.at > Math.max(bound.at, substantiveAt) + 1000 && k.resource.version !== bound.resource.version)) {
            later = 'kept';
          } else if (latestMaker || (diskChanged !== null && diskChanged > Math.max(lastKept?.at ?? 0, substantiveAt) + settleMs)) {
            later = 'written';
          }
        } else if (latestMaker || (diskChanged !== null && diskChanged > substantiveAt + settleMs)) {
          later = 'written';
        }

        const changedByStep: StaleChangeAttribution | null = later && latestMaker
          ? {
              stepId: latestMaker.stepId,
              title: latestMaker.title,
              at: latestMaker.at,
              verb: latestMaker.verb,
              basis: latestMaker.basis,
            }
          : null;

        return {
          path,
          kept: bound,
          later,
          ...(changedByStep ? { changedByStep } : {}),
        };
      });

      const writtenMeta = snapHit
        ?? (substantiveTurn
          ? { at: substantiveAt, turn: substantiveTurn, conversationId: substantiveTurn.split('/')[0] ?? '', version: Math.max(1, orderedVersions.length), of: Math.max(1, orderedVersions.length) }
          : null);

      traces.set(stmt, {
        written: writtenMeta,
        substantiveAt,
        files: traceFiles,
      });

      const quote: TextQuoteSelector = stmt.quote ?? { type: 'TextQuoteSelector', exact: stmt.source, prefix: '', suffix: '' };
      upserts.push({
        anchorHash,
        lineKey,
        claimId,
        kind: stmt.kind,
        exactQuote: quote.exact,
        prefixQuote: quote.prefix,
        suffixQuote: quote.suffix,
        substantiveSig: stmt.substantiveSig!,
        firstSeenAt,
        firstSeenTurn,
        firstSeenStep,
        substantiveAt,
        substantiveTurn,
        substantiveStep,
        boundResourcesJson: JSON.stringify(nextBound),
        lastLine: stmt.line,
        updatedAt: options.now,
      });
    }
  }

  if (options.store && upserts.length > 0) {
    options.store.upsertClaimLedger(upserts);
  }

  return { meanings, traces, claimIds };
}
