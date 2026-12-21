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
import type { ClaimLedgerBackend } from './claims-ledger.js';
import type { ClaimLedgerRow } from './sqlite-store.js';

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

interface BoundResourceEntry {
  kept?: KeptVersion | null;
  diskSig?: string | null;
  sha256?: string | null;
}

interface BoundResourceMap {
  [path: string]: BoundResourceEntry | KeptVersion | null;
}

function normalizeBoundEntry(raw: BoundResourceEntry | KeptVersion | null | undefined): BoundResourceEntry {
  if (!raw || typeof raw !== 'object') return { kept: null, diskSig: null, sha256: null };
  if ('resource' in raw && 'at' in raw) return { kept: raw as KeptVersion, diskSig: null, sha256: null };
  return {
    kept: (raw as BoundResourceEntry).kept ?? null,
    diskSig: typeof (raw as BoundResourceEntry).diskSig === 'string' ? (raw as BoundResourceEntry).diskSig : null,
    sha256: typeof (raw as BoundResourceEntry).sha256 === 'string' ? (raw as BoundResourceEntry).sha256 : null,
  };
}

function parseBoundResources(json: string): Record<string, BoundResourceEntry> {
  try {
    const v = JSON.parse(json);
    if (!v || typeof v !== 'object') return {};
    const out: Record<string, BoundResourceEntry> = {};
    for (const [k, entry] of Object.entries(v as BoundResourceMap)) {
      out[k] = normalizeBoundEntry(entry);
    }
    return out;
  } catch {
    return {};
  }
}

function buildBasenameResolver(knownFiles?: ReadonlySet<string>): (candidate: string) => string {
  if (!knownFiles || knownFiles.size === 0) return p => p;
  const byBase = new Map<string, string[]>();
  for (const rel of knownFiles) {
    const base = rel.split('/').pop() ?? rel;
    byBase.set(base, [...(byBase.get(base) ?? []), rel]);
  }
  return candidate => {
    if (knownFiles.has(candidate)) return candidate;
    if (!candidate.includes('/')) {
      const hits = byBase.get(candidate);
      if (hits && hits.length === 1) return hits[0]!;
    }
    return candidate;
  };
}

function extractBareKnownPaths(source: string, knownFiles?: ReadonlySet<string>): string[] {
  if (!knownFiles || knownFiles.size === 0) return [];
  const found: string[] = [];
  for (const rel of knownFiles) {
    if (rel === 'project-notes.md') continue;
    const base = rel.split('/').pop() ?? rel;
    if (base.length < 4 || !base.includes('.')) continue;
    const escapedRel = rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedBase = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const reRel = new RegExp(`(?<![\\w./-])${escapedRel}(?![\\w./-])`);
    const reBase = new RegExp(`(?<![\\w./-])${escapedBase}(?![\\w./-])`);
    if (reRel.test(source)) {
      if (!found.includes(rel)) found.push(rel);
    } else if (reBase.test(source)) {
      // Only match bare basename if unambiguous across project files.
      let count = 0;
      for (const other of knownFiles) if ((other.split('/').pop() ?? other) === base) count += 1;
      if (count === 1 && !found.includes(rel)) found.push(rel);
    }
  }
  return found;
}

interface NotesLedgerInput {
  notesText: string;
  notesModifiedAt: number | null;
  versions: NotesVersion[];
  keptOf: (path: string) => KeptVersion[];
  changedAt: (path: string) => number | null;
  diskSigOf?: (path: string) => string | null;
  contentHashOf?: (path: string) => string | null;
  knownFiles?: ReadonlySet<string>;
  declaredInputs?: (stmt: Statement) => string[];
  inputLimit?: number;
  makersByPath: ReadonlyMap<string, readonly MakerTouchCandidate[]>;
  latestNotesStep?: { stepId: string | null; turn: string | null; at: number } | null;
  now: number;
  settleMs?: number;
}

// Compatibility adapter for callers populating the old SQLite ledger.
export function reconcileNotesLedger(options: NotesLedgerInput & { store?: ClaimLedgerBackend | null }): ReconciledNotesResult {
  const result = deriveNotesLedger(options, options.store?.listClaimLedger() ?? []);
  if (result.upserts.length) options.store?.upsertClaimLedger(result.upserts, new Set(result.upserts.map(u => u.anchorHash)));
  return result;
}

export function deriveNotesLedger(options: NotesLedgerInput, existingRows: readonly ClaimLedgerRow[]): ReconciledNotesResult & { upserts: ClaimLedgerRow[] } {
  const settleMs = options.settleMs ?? 2500;
  const meanings = notesMeaning(options.notesText);
  const resolveKnownPath = buildBasenameResolver(options.knownFiles);
  // Enrich links with unambiguous project filenames and section-level Data/Files fallback
  // when a finding omits repeating the section's declared dataset/result path.
  if (options.knownFiles && options.knownFiles.size > 0) {
    for (const section of meanings) {
      const sectionFallbackPaths: string[] = [];
      for (const stmt of section.statements) {
        stmt.links = [...new Set(stmt.links.map(resolveKnownPath))];
        for (const alt of stmt.alternatives ?? []) {
          alt.links = [...new Set(alt.links.map(resolveKnownPath))];
        }
        if (stmt.kind === 'method' || stmt.kind === 'file') {
          const candidates = stmt.links.length ? stmt.links : extractBareKnownPaths(stmt.source, options.knownFiles);
          for (const p of candidates) {
            if (p !== 'project-notes.md' && !sectionFallbackPaths.includes(p)) sectionFallbackPaths.push(p);
          }
        }
      }
      for (const stmt of section.statements) {
        if (stmt.kind !== 'finding' && stmt.kind !== 'choice') continue;
        if (stmt.links.length === 0) {
          const inline = extractBareKnownPaths(stmt.source, options.knownFiles);
          if (inline.length > 0) {
            stmt.links = inline;
          } else if (sectionFallbackPaths.length > 0) {
            stmt.links = [...sectionFallbackPaths];
          }
        }
      }
    }
  }
  const traces = new Map<Statement, Trace>();
  const claimIds = new Map<Statement, string>();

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
      let boundMap: Record<string, BoundResourceEntry> = {};

      // An upgrade that adds check literals to the signature must not
      // rebind an unchanged line to whatever bytes happen to exist today.
      const sameCheck = /\[check\s/.test(stmt.source) && existing?.exactQuote === (stmt.quote?.exact ?? stmt.source);
      if (existing && (existing.substantiveSig === stmt.substantiveSig || sameCheck)) {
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

      // Bind each referenced path to its captured version, content SHA-256 and disk signature
      // at `substantiveAt`, and check for post-`substantiveAt` changes + exact `changedByStep` attribution.
      const isHexSha256 = (v: string | null | undefined): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
      const nextBound: Record<string, BoundResourceEntry> = {};
      // Keep script inputs distinct from links actually named by the author.
      const tracked = new Set([...allPaths, ...(options.declaredInputs?.(stmt) ?? [])]);
      const traceFiles: Trace['files'] = [...tracked].map(path => {
        const kept = [...options.keptOf(path)].sort((a, b) => a.at - b.at);
        const priorEntry = boundMap[path];
        const priorBound = priorEntry?.kept ?? null;
        // Co-authored outputs finalized later inside the exact same `substantiveTurn` (after an earlier
        // in-turn notes edit) belong to the turn's own substantiation, not a post-hoc invalidation.
        const latestInSubstantiveTurn = substantiveTurn
          ? [...kept].reverse().find(k => k.turn === substantiveTurn) ?? null
          : null;
        const bound = (latestInSubstantiveTurn && (!priorBound || priorBound.turn === substantiveTurn || priorBound.at <= latestInSubstantiveTurn.at))
          ? latestInSubstantiveTurn
          : (priorBound
            ?? [...kept].reverse().find(k => k.at <= substantiveAt + 1000)
            ?? (snapHit ? null : kept.at(-1) ?? null));
        const currentDiskSig = options.diskSigOf?.(path) ?? null;
        const currentSha256 = options.contentHashOf?.(path) ?? null;

        const diskChanged = options.changedAt(path);
        const lastKept = kept.at(-1);
        const baselineAt = Math.max(bound?.at ?? 0, substantiveAt);
        const postKept = bound
          ? kept.filter(k => (!substantiveTurn || !k.turn || k.turn !== substantiveTurn) && k.at > baselineAt + 1000 && k.resource.version !== bound.resource.version)
          : [];
        const postMakers = (options.makersByPath.get(path) ?? []).filter(m =>
          (!substantiveTurn || !m.turn || m.turn !== substantiveTurn) && m.at > baselineAt + 1000,
        );
        const latestMaker = postMakers.at(-1) ?? null;

        // Prefer deterministic content SHA-256 (including 64-hex `bound.resource.version`) when available
        // so mtime-only touches or idempotent verification re-runs that produce identical bytes never trigger
        // false staleness, while any real byte change (<100ms or external) is caught immediately.
        const boundVersionSha = isHexSha256(bound?.resource?.version) ? bound!.resource.version : null;
        const promotedSameTurn = Boolean(bound && latestInSubstantiveTurn && bound.resource.version === latestInSubstantiveTurn.resource.version && boundVersionSha);
        const effectiveBirthSha = promotedSameTurn ? boundVersionSha : (priorEntry?.sha256 ?? boundVersionSha);
        const hasShaPair = Boolean(effectiveBirthSha && currentSha256);
        const contentHashChanged = hasShaPair && currentSha256 !== effectiveBirthSha;
        const diskSigChanged = !hasShaPair
          && priorEntry?.diskSig !== undefined
          && priorEntry.diskSig !== null
          && currentDiskSig !== null
          && currentDiskSig !== priorEntry.diskSig;

        let later: Trace['files'][number]['later'] = false;
        // Missing, excluded and out-of-budget files have no current evidence.
        // Keep the original binding until the bytes can actually be compared.
        if ((priorEntry?.sha256 && options.contentHashOf && !currentSha256)
            || (priorEntry?.diskSig && options.diskSigOf && !currentDiskSig)) {
          later = 'unverified';
        } else if (hasShaPair) {
          if (contentHashChanged) {
            later = postKept.length > 0 ? 'kept' : 'written';
          } else {
            later = false;
          }
        } else if (bound) {
          if (postKept.length > 0) {
            later = 'kept';
          } else if (latestMaker || diskSigChanged || (diskChanged !== null && diskChanged > Math.max(lastKept?.at ?? 0, baselineAt) + settleMs)) {
            later = 'written';
          }
        } else {
          // When a project directory is copied/cloned (`cp -r`, `git clone`, `docker cp`) before the final
          // turn's claims have ever been materialized in `claims-ledger.json`, both `project-notes.md` and
          // untouched external input datasets receive the uniform copy mtime (`<= notesModifiedAt + settleMs`).
          const coldCopyBaseline = (
            !existing
            && !bound
            && !latestMaker
            && options.notesModifiedAt !== null
            && (!options.latestNotesStep?.turn || substantiveTurn === options.latestNotesStep.turn)
          )
            ? Math.max(baselineAt, options.notesModifiedAt)
            : baselineAt;
          if (latestMaker || diskSigChanged || (diskChanged !== null && diskChanged > coldCopyBaseline + settleMs)) {
            later = 'written';
          }
        }

        // Preserve original birth binding; never bless an already-stale cold file as the birth baseline.
        const birthDiskSig = later
          ? (priorEntry?.diskSig ?? null)
          : (promotedSameTurn ? currentDiskSig : (priorEntry?.diskSig ?? currentDiskSig));
        const birthSha256 = effectiveBirthSha ?? (later ? null : currentSha256);
        nextBound[path] = {
          kept: bound,
          ...(birthDiskSig !== null ? { diskSig: birthDiskSig } : {}),
          ...(birthSha256 !== null ? { sha256: birthSha256 } : {}),
        };

        const changedByStep: StaleChangeAttribution | null = later && later !== 'unverified' && latestMaker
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
          boundSha256: isHexSha256(birthSha256) ? birthSha256 : null,
          currentSha256: isHexSha256(currentSha256) ? currentSha256 : null,
          later,
          ...(changedByStep ? { changedByStep } : {}),
        };
      });

      // Retain a bounded set of inactive input pins across partial script
      // saves. They are not evidence of reads by the current script.
      if (options.inputLimit && /\[check\s/.test(stmt.source)) {
        for (const p of Object.keys(boundMap).filter(p => !tracked.has(p)).slice(0, options.inputLimit)) {
          nextBound[p] = boundMap[p]!;
        }
      }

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

  return { meanings, traces, claimIds, upserts };
}
