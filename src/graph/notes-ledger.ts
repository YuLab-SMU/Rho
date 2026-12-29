import {
  attachAlternativeCitedPaths,
  notesMeaning,
  parseCheckedTargets,
  type CheckedTargetRef,
  type ChoiceLifecycleStatus,
  type ClaimChoiceStatus,
  type KeptVersion,
  type NotesVersion,
  type SessionMeaning,
  type StaleChangeAttribution,
  type Statement,
  type Trace,
} from '../notes-meaning.js';
import { type ClaimSelector, type TextQuoteSelector } from './hash.js';
import { alignClaimLedger, type ClaimLedgerBackend } from './claims-ledger.js';
import type { ClaimLedgerRow } from './sqlite-store.js';

export {
  alignClaimLedger,
  type CheckedTargetRef,
  type ChoiceLifecycleStatus,
  type ClaimChoiceStatus,
  type ClaimSelector,
};

// Persistent Claim Birth Ledger (G2 / WP-06):
// Reconciles parsed mdast statements against historical project-notes.md snapshots and
// durable `claims-ledger.json` / SQLite `claim_birth_ledger`. Ensures:
// 1. Project-scoped unique claimId & anchorHash survival across top-of-file line insertions
//    and typo/stylistic prose edits, with legacy migration guards preserving `substantiveAt`.
// 2. Three-layer citation separation (`sectionContextPaths`, `citedPaths`, `checkedTargets`)
//    and independent per-option Choice links (zero section `Files` or alternative link leakage).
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
  selectors: Map<Statement, ClaimSelector>;
  ambiguousStatements: Set<Statement>;
  migratedAnchors: Map<string, string>;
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

export interface NotesLedgerInput {
  projectId?: string;
  notesRevision?: string;
  /** Optional saved notes text for draft-divergence ambiguity detection against unsaved buffers. */
  savedNotesText?: string;
  /** When true, never inherit `Data & method` paths onto uncited findings in `trace.files`. */
  strictCitedPaths?: boolean;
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
  const meanings = notesMeaning(options.notesText, {
    projectId: options.projectId,
    notesRevision: options.notesRevision,
  });
  const resolveKnownPath = buildBasenameResolver(options.knownFiles);
  const sectionMethodPathsBySection = new Map<SessionMeaning, string[]>();

  // Separate three citation layers cleanly:
  // 1. `sectionContextPaths`: all `Data & method` and `Files` paths in the section (clustering only).
  // 2. `citedPaths` (and `stmt.links`): inline citations of THIS statement only (never polluted with `Files` or Choice alternatives).
  // 3. `checkedTargets`: structured `[check ...]` targets resolved to canonical paths.
  for (const section of meanings) {
    const sectionContextPaths: string[] = [];
    const sectionMethodPaths: string[] = [];
    for (const stmt of section.statements) {
      if (options.knownFiles && options.knownFiles.size > 0) {
        stmt.links = [...new Set(stmt.links.map(resolveKnownPath))];
        if (stmt.supersededPaths) {
          stmt.supersededPaths = [...new Set(stmt.supersededPaths.map(resolveKnownPath))];
        }
        for (const alt of stmt.alternatives ?? []) {
          alt.links = [...new Set(alt.links.map(resolveKnownPath))];
          if (alt.links.length === 0) {
            alt.links = extractBareKnownPaths(alt.source, options.knownFiles);
          }
          attachAlternativeCitedPaths(alt);
        }
        if (stmt.links.length === 0) {
          // For Choice statements, scan ONLY the primary's own source (never nested alternatives)
          // and exclude paths that belong strictly to a supersession clause.
          const scanSource = stmt.kind === 'choice' ? (stmt.ownSource ?? stmt.source) : stmt.source;
          const supersededSet = new Set(stmt.supersededPaths ?? []);
          const inline = extractBareKnownPaths(scanSource, options.knownFiles)
            .filter(p => !supersededSet.has(p));
          if (inline.length > 0) stmt.links = inline;
        }
      }
      stmt.citedPaths = [...stmt.links];
      stmt.checkedTargets = parseCheckedTargets(stmt.source, stmt.citedPaths);
      if (stmt.kind === 'method' || stmt.kind === 'file') {
        const candidates = stmt.citedPaths.length
          ? stmt.citedPaths
          : extractBareKnownPaths(stmt.source, options.knownFiles);
        for (const p of candidates) {
          if (p === 'project-notes.md') continue;
          if (!sectionContextPaths.includes(p)) sectionContextPaths.push(p);
          if (stmt.kind === 'method' && !sectionMethodPaths.includes(p)) sectionMethodPaths.push(p);
        }
      }
    }
    sectionMethodPathsBySection.set(section, sectionMethodPaths);
    for (const stmt of section.statements) {
      stmt.sectionContextPaths = [...sectionContextPaths];
    }
  }

  const aligned = alignClaimLedger({
    meanings,
    existingRows,
    projectId: options.projectId,
    notesRevision: options.notesRevision,
    savedNotesText: options.savedNotesText,
    notesText: options.notesText,
  });

  const traces = new Map<Statement, Trace>();
  const upserts: ClaimLedgerRow[] = [];

  // Pre-parse historical notes snapshots once so cold bootstrap or deleted SQLite rebuilds
  // recover exact historical substantive birth times in O(V).
  const orderedVersions = [...options.versions].sort((a, b) => a.at - b.at);
  const parsedVersions = orderedVersions.map((v, idx) => ({
    meta: v,
    versionNumber: idx + 1,
    total: orderedVersions.length,
    statements: notesMeaning(v.text, { projectId: options.projectId }).flatMap(sec =>
      sec.statements
        .filter(s => s.kind === 'finding' || s.kind === 'choice')
        .map(s => ({
          lineKey: 'l:' + (sec.conversationId ?? 'notes:' + sec.title),
          statement: s,
        })),
    ),
  }));

  for (const section of meanings) {
    const lineKey = 'l:' + (section.conversationId ?? 'notes:' + section.title);
    const sectionMethodPaths = sectionMethodPathsBySection.get(section) ?? [];

    for (const stmt of section.statements) {
      if (stmt.kind !== 'finding' && stmt.kind !== 'choice') continue;
      const entry = aligned.entries.get(stmt)!;
      const { existing, anchorHash, claimId, substantiveUnchanged } = entry;
      const citedPaths = [...(stmt.citedPaths ?? stmt.links)];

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

      if (existing && substantiveUnchanged) {
        // Typo / formatting / line-shift / WP-06 upgrade migration: NEVER advance substantiveAt!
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

      // Bind each cited path (never section `Files` background inventory and never Choice alternatives)
      // plus declared check inputs (and optional legacy `Data & method` fallback for uncited findings).
      const isHexSha256 = (v: string | null | undefined): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
      const nextBound: Record<string, BoundResourceEntry> = {};
      const trackedSources = new Map<string, 'cited' | 'declared-input' | 'section-method'>();
      for (const p of citedPaths) trackedSources.set(p, 'cited');
      for (const p of options.declaredInputs?.(stmt) ?? []) {
        if (!trackedSources.has(p)) trackedSources.set(p, 'declared-input');
      }
      if (!options.strictCitedPaths && stmt.kind === 'finding' && citedPaths.length === 0) {
        for (const p of sectionMethodPaths) {
          if (!trackedSources.has(p)) trackedSources.set(p, 'section-method');
        }
      }

      const traceFiles: Trace['files'] = [...trackedSources.entries()].map(([path, source]) => {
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
          source,
          ...(changedByStep ? { changedByStep } : {}),
        };
      });

      // Retain a bounded set of inactive input pins across partial script
      // saves. They are not evidence of reads by the current script.
      if (options.inputLimit && /\[check\s/.test(stmt.source)) {
        for (const p of Object.keys(boundMap).filter(p => !trackedSources.has(p)).slice(0, options.inputLimit)) {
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

  return {
    meanings,
    traces,
    claimIds: aligned.claimIds,
    selectors: aligned.selectors,
    ambiguousStatements: aligned.ambiguousStatements,
    migratedAnchors: aligned.migratedAnchors,
    upserts,
  };
}
