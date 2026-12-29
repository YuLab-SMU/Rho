import type { OpenAnnotationSummary } from '@rho-workspace/plugin-annotations';
import type { ScriptAstSummary } from './work-graph.js';
import { lineFiles, type WorkLayers } from './work-layers.js';
import type { VisualSessionRecord } from './visual/types.js';
import type { TableTransitionSummary } from './graph/graph-read-types.js';
import { buildImpactTriage, type ImpactTriageCounts, type ImpactTriageInput, type ImpactTriageReport } from './graph/triage.js';

export { buildImpactTriage, compactImpactTriage, describeClaimBadge } from './graph/triage.js';
export type {
  ClaimBadgeInfo, ClaimBadgeTone, CompactImpactTriage, CompactImpactTriagePointer,
  ImpactTriageBucket, ImpactTriageCounts, ImpactTriageInput, ImpactTriageItem, ImpactTriageReport,
} from './graph/triage.js';

// Bidirectional Perspective & Empathy Bridge (`PerspectiveBridge`).
//
// Projects the human's live Studio/Review perception (open panes, active focus,
// unseen disk deltas) and static AST lineage partial-propagation risks into
// bounded, domain-agnostic signals for the external Agent — and mirrors the
// Agent's exact shared-state projection back to the human (`Agent Lens`).
//
// Strict invariants:
// - Read-only, zero process wakeup, zero LLM calls, <2ms execution budget.
// - Zero domain/dataset hardcoding: operates solely on file paths, AST read/write
//   lineage, timestamps, visual session panes, and open annotation stances.
// - Keeps measured facts separate from advisory suggestions.

export interface PersonViewPane {
  id: string;
  component: string;
  title?: string;
  path?: string;
  active?: boolean;
  empty?: boolean;
  alerts?: string[];
}

export interface PersonPerspectiveInput {
  connected: boolean;
  page: string | null;
  workspace: string | null;
  activeViewId: string | null;
  updatedAt: string | null;
  updatedAtMs: number | null;
  panes: PersonViewPane[];
  alerts: string[];
  overflowX?: boolean;
  truncated?: boolean;
}

export interface ViewDriftWarning {
  paneId: string;
  paneTitle: string;
  displayedPath: string;
  newerSiblingPath: string;
  reason: string;
}

export interface RecordedDigestBaseline {
  files: ReadonlyMap<string, string>;
  label?: string;
  at?: number;
}

export interface PartialPropagationRisk {
  scriptPath: string;
  upstreamPath: string;
  downstreamPath: string;
  upstreamAt: number;
  downstreamAt: number;
  kind?: 'mtime_skew' | 'digest_skew';
  reason: string;
}

export interface ClaimGroundingSummary {
  made: number;
  named: number;
  ungrounded: number;
  total: number;
}

export interface LegibilityAudit {
  flipped: string[];
  intactK: string[];
  openOrDeferred: string[];
  viewDrift: ViewDriftWarning[];
  partialPropagationRisks: PartialPropagationRisk[];
  protectedAnchorModified?: string[];
  claimGrounding?: ClaimGroundingSummary;
  impactTriageCounts?: ImpactTriageCounts;
}

export interface PerspectiveSummary {
  person: {
    connected: boolean;
    page: string | null;
    workspace: string | null;
    activeViewId: string | null;
    updatedAt: string | null;
    visiblePanes: PersonViewPane[];
    unseenOutputs: string[];
  };
  legibility: LegibilityAudit;
  /** Full four-column impact triage attached non-enumerably in-process (symmetric with `rho_graph_read(overview)`). */
  impactTriage?: ImpactTriageReport;
}

/** Build an enumerable, symmetric four-column impact triage report from perspective/projection inputs. */
export function buildPerspectiveImpactTriage(input: ImpactTriageInput): ImpactTriageReport {
  return buildImpactTriage(input);
}

function normalizePath(p: string | null | undefined): string {
  return String(p ?? '').replace(/\\/g, '/').replace(/^\.?\//, '').trim();
}

function extractPanePath(pane: { title?: string; summary?: Record<string, unknown> }): string | undefined {
  const s = pane.summary ?? {};
  for (const key of ['path', 'filePath', 'file', 'resourcePath', 'targetPath']) {
    const v = s[key];
    if (typeof v === 'string' && v.trim()) return normalizePath(v);
  }
  const title = typeof pane.title === 'string' ? pane.title.trim() : '';
  if (title && /\.[A-Za-z0-9]{1,8}$/.test(title) && !/\s/.test(title)) {
    return normalizePath(title);
  }
  return undefined;
}

/** Extracts a compact, sanitized human viewport snapshot from VisualSessionStore. */
export function extractPersonPerspective(
  record: VisualSessionRecord | null | undefined,
  connected: boolean,
): PersonPerspectiveInput | null {
  if (!record) return null;
  const tree = record.tree;
  const panes: PersonViewPane[] = (tree?.panes ?? []).slice(0, 12).map(p => {
    const path = extractPanePath(p);
    return {
      id: p.id,
      component: p.component,
      ...(p.title ? { title: p.title.slice(0, 80) } : {}),
      ...(path ? { path } : {}),
      ...(p.active ? { active: true } : {}),
      ...(p.empty ? { empty: true } : {}),
      ...(p.alerts?.length ? { alerts: p.alerts.slice(0, 4) } : {}),
    };
  });
  return {
    connected,
    page: record.address.page ?? tree?.page ?? null,
    workspace: record.address.workspace ?? tree?.compositionId ?? null,
    activeViewId: record.address.activeViewId ?? tree?.activeViewId ?? null,
    updatedAt: record.updatedAt ?? null,
    updatedAtMs: Number.isFinite(record.updatedAtMs) ? record.updatedAtMs : null,
    panes,
    alerts: (tree?.alerts ?? []).slice(0, 6),
    ...(tree?.overflowX ? { overflowX: true } : {}),
    ...(tree?.truncated ? { truncated: true } : {}),
  };
}

/**
 * Deterministic AST-based partial-propagation detector:
 * Walks script `staticReads -> script -> staticWrites` edges and flags cases where
 * an upstream intermediate artifact is strictly newer (by >= settleMs) than a downstream
 * artifact that depends on it — catching silent partial overwrites (e.g., recomputing step 02
 * while leaving downstream step 03 clusters/figures at S0).
 */
export function detectPartialPropagationRisks(
  scriptAst: ReadonlyMap<string, ScriptAstSummary>,
  diskModifiedMs: ReadonlyMap<string, number>,
  options: {
    settleMs?: number;
    activeModifiedPaths?: ReadonlySet<string>;
    maxRisks?: number;
    artifactDigests?: ReadonlyMap<string, string>;
    recordedBaselines?: ReadonlyArray<RecordedDigestBaseline>;
  } = {},
): PartialPropagationRisk[] {
  const settleMs = options.settleMs ?? 2000;
  const maxRisks = options.maxRisks ?? 8;
  const artifactDigests = options.artifactDigests;
  const recordedBaselines = options.recordedBaselines ?? [];
  if (!scriptAst.size || (!diskModifiedMs.size && !artifactDigests?.size)) return [];

  // Identify paths produced by any script (intermediate or derived artifacts) or actively written.
  const producedPaths = new Set<string>();
  for (const summary of scriptAst.values()) {
    for (const w of summary.staticWrites) producedPaths.add(normalizePath(w));
  }

  // Index known disk paths by normalized full path and unambiguous basename.
  const byBase = new Map<string, string[]>();
  const allKnown = new Set<string>([...diskModifiedMs.keys(), ...(artifactDigests?.keys() ?? [])]);
  for (const rel of allKnown) {
    const clean = normalizePath(rel);
    const base = clean.split('/').pop() ?? clean;
    byBase.set(base, [...(byBase.get(base) ?? []), clean]);
  }
  const resolveDiskPath = (candidate: string): string | null => {
    const clean = normalizePath(candidate);
    if (!clean) return null;
    if (allKnown.has(clean)) return clean;
    if (!clean.includes('/')) {
      const hits = byBase.get(clean);
      if (hits && hits.length === 1) return hits[0]!;
    }
    return null;
  };

  // Pre-normalize recorded baselines for Track-2 digest-skew detection (survives equalized mtimes after git checkout/tar).
  const normalizedBaselines = recordedBaselines
    .map(b => {
      const files = new Map<string, string>();
      for (const [k, v] of b.files.entries()) {
        const nk = normalizePath(k);
        if (nk && v) files.set(nk, v);
      }
      return { files, label: b.label, at: b.at ?? 0 };
    })
    .filter(b => b.files.size >= 2);
  const digestOf = (p: string): string | undefined => artifactDigests?.get(p) ?? artifactDigests?.get(normalizePath(p));
  const checkDigestSkew = (upstream: string, downstream: string): RecordedDigestBaseline | null => {
    if (!normalizedBaselines.length || !artifactDigests?.size) return null;
    const curU = digestOf(upstream);
    const curD = digestOf(downstream);
    if (!curU || !curD) return null;
    // If any recorded baseline already observed (curU, curD) together, the pair is consistent (supports rollbacks/branches).
    let skewed: RecordedDigestBaseline | null = null;
    for (const b of normalizedBaselines) {
      const bU = b.files.get(upstream);
      const bD = b.files.get(downstream);
      if (!bU || !bD) continue;
      if (bU === curU && bD === curD) return null;
      if (bD === curD && bU !== curU) {
        if (!skewed || (b.at ?? 0) >= (skewed.at ?? 0)) skewed = b;
      }
    }
    return skewed;
  };

  const risks: PartialPropagationRisk[] = [];
  const seen = new Set<string>();

  for (const [scriptPath, summary] of scriptAst.entries()) {
    const normScript = normalizePath(scriptPath);
    const resolvedReads = summary.staticReads
      .map(resolveDiskPath)
      .filter((p): p is string => Boolean(p));
    const resolvedWrites = summary.staticWrites
      .map(resolveDiskPath)
      .filter((p): p is string => Boolean(p));
    if ((!resolvedReads.length && !allKnown.has(normScript)) || !resolvedWrites.length) continue;

    for (const upstream of resolvedReads) {
      const upAt = diskModifiedMs.get(upstream);
      // Track 1 (mtime): only flag upstream artifacts produced by another script or actively written
      // to avoid false positives on fresh read-only raw input copies.
      const isDerivedOrActive = producedPaths.has(upstream) || Boolean(options.activeModifiedPaths?.has(upstream));

      for (const downstream of resolvedWrites) {
        if (downstream === upstream) continue;
        const key = `${scriptPath}|${upstream}|${downstream}`;
        if (seen.has(key)) continue;
        const downAt = diskModifiedMs.get(downstream);
        if (isDerivedOrActive && upAt !== undefined && downAt !== undefined && upAt > downAt + settleMs) {
          seen.add(key);
          risks.push({
            scriptPath,
            upstreamPath: upstream,
            downstreamPath: downstream,
            upstreamAt: upAt,
            downstreamAt: downAt,
            kind: 'mtime_skew',
            reason: `${upstream} is newer than downstream ${downstream} (linked via ${scriptPath})`,
          });
          if (risks.length >= maxRisks) return risks;
          continue;
        }
        // Track 2 (content-digest provenance): detects stale downstream even when mtimes are equalized.
        const skewBaseline = checkDigestSkew(upstream, downstream);
        if (skewBaseline) {
          seen.add(key);
          risks.push({
            scriptPath,
            upstreamPath: upstream,
            downstreamPath: downstream,
            upstreamAt: upAt ?? skewBaseline.at ?? 0,
            downstreamAt: downAt ?? 0,
            kind: 'digest_skew',
            reason: `${upstream} content digest changed while downstream ${downstream} remained at its baseline bytes (${scriptPath})`,
          });
          if (risks.length >= maxRisks) return risks;
        }
      }
    }

    // Track 2 also checks if the generating script itself changed while its recorded downstream output stayed unchanged.
    if (allKnown.has(normScript)) {
      const scriptAt = diskModifiedMs.get(normScript);
      for (const downstream of resolvedWrites) {
        if (downstream === normScript) continue;
        const key = `${scriptPath}|${normScript}|${downstream}`;
        if (seen.has(key)) continue;
        const skewBaseline = checkDigestSkew(normScript, downstream);
        if (skewBaseline) {
          const downAt = diskModifiedMs.get(downstream);
          // Skip when the script was genuinely re-run after editing and rewrote identical deterministic bytes:
          // either downstream is strictly newer past settleMs (cross-turn rerun), or strictly newer alongside
          // a sibling output from the same script whose digest changed relative to the baseline (same-command rerun).
          // Equalized mtimes (git checkout / tarball, downAt === scriptAt) and stale downstreams (scriptAt > downAt) still fire.
          if (downAt !== undefined && scriptAt !== undefined && downAt > scriptAt) {
            const siblingChanged = resolvedWrites.some(other => {
              if (other === downstream || other === normScript) return false;
              const baseOther = skewBaseline.files.get(normalizePath(other));
              const curOther = digestOf(other);
              return Boolean(baseOther && curOther && baseOther !== curOther);
            });
            if (siblingChanged || downAt > scriptAt + settleMs) continue;
          }
          seen.add(key);
          risks.push({
            scriptPath,
            upstreamPath: normScript,
            downstreamPath: downstream,
            upstreamAt: scriptAt ?? skewBaseline.at ?? 0,
            downstreamAt: downAt ?? 0,
            kind: 'digest_skew',
            reason: `${normScript} script digest changed while downstream ${downstream} remained at its baseline bytes`,
          });
          if (risks.length >= maxRisks) return risks;
        }
      }
    }
  }

  return risks.sort((a, b) => {
    const kindDiff = Number(b.kind === 'digest_skew') - Number(a.kind === 'digest_skew');
    return kindDiff || (b.upstreamAt - b.downstreamAt) - (a.upstreamAt - a.downstreamAt);
  });
}

function isFigurePath(p: string): boolean {
  return /\.(?:png|jpe?g|svg|gif|webp|pdf)$/i.test(p);
}

function isTablePath(p: string): boolean {
  return /\.(?:csv|tsv|tab|parquet|xlsx)$/i.test(p);
}

/**
 * Computes the complete bidirectional PerspectiveSummary from WorkLayers, open notes,
 * static AST lineage, disk timestamps, and optional live human viewport state.
 */
export function buildPerspectiveSummary(options: {
  layers: WorkLayers;
  openNotes: ReadonlyArray<OpenAnnotationSummary>;
  scriptAst: ReadonlyMap<string, ScriptAstSummary>;
  diskModifiedMs: ReadonlyMap<string, number>;
  artifactDigests?: ReadonlyMap<string, string>;
  recordedBaselines?: ReadonlyArray<RecordedDigestBaseline>;
  claimTableTransitions?: ReadonlyMap<string, readonly TableTransitionSummary[]>;
  unconsumedInputs: ReadonlyArray<string>;
  pendingOperationsCount: number;
  person?: PersonPerspectiveInput | null;
}): PerspectiveSummary {
  const { layers, openNotes, scriptAst, diskModifiedMs, artifactDigests, recordedBaselines, claimTableTransitions, unconsumedInputs, pendingOperationsCount, person } = options;

  const root = layers.nodes.get(layers.root);
  const activeLines = (root?.children ?? [])
    .map(id => layers.nodes.get(id))
    .filter((n): n is NonNullable<typeof n> => Boolean(n && !n.quiet))
    .sort((a, b) => b.end - a.end);
  const latestLine = activeLines[0];
  const latestFiles = latestLine ? lineFiles(layers, latestLine.id) : { used: [], made: [] };

  const madeSet = new Set(latestFiles.made.map(f => normalizePath(f.path)));
  const categoryOf = (p: string) => layers.artifacts.get(p)?.category ?? layers.artifacts.get(normalizePath(p))?.category ?? null;
  const flipped = latestFiles.made
    .filter(f => {
      const cat = categoryOf(f.path);
      return cat === 'figures' || cat === 'results' || cat === 'data';
    })
    .map(f => normalizePath(f.path))
    .slice(0, 8);

  // Files referenced read-only in the active line (never written by any step in the line).
  const intactK = latestFiles.used
    .filter(f => {
      const cat = categoryOf(f.path);
      return cat !== 'code' && cat !== 'notes' && !madeSet.has(normalizePath(f.path));
    })
    .map(f => normalizePath(f.path))
    .slice(0, 8);

  const openOrDeferred: string[] = [];
  for (const n of openNotes.slice(0, 4)) {
    const stance = n.stance ?? n.suggestedStance;
    const tag = n.intent ? `${stance ? `${stance}: ` : ''}${n.intent}` : stance;
    openOrDeferred.push(`note:${n.annotationId}${tag ? ` [${tag}]` : ''} (${n.anchorSummary})`);
  }
  if (unconsumedInputs.length > 0) {
    openOrDeferred.push(`SCOPE unconsumed inputs: ${unconsumedInputs.slice(0, 3).join(', ')}`);
  }
  if (pendingOperationsCount > 0) {
    openOrDeferred.push(`${pendingOperationsCount} pending/unknown managed operation(s)`);
  }

  const partialPropagationRisks = detectPartialPropagationRisks(scriptAst, diskModifiedMs, {
    activeModifiedPaths: madeSet,
    artifactDigests,
    recordedBaselines,
  });

  const protectedAnchorModified: string[] = [];
  if (artifactDigests?.size) {
    for (const n of openNotes) {
      if ((n.stance ?? n.suggestedStance) !== 'protect' || !n.path || !n.resource?.version) continue;
      if (!/^[a-f0-9]{64}$/.test(n.resource.version)) continue;
      const norm = normalizePath(n.path);
      const cur = artifactDigests.get(norm) ?? artifactDigests.get(n.path);
      if (cur && cur !== n.resource.version && !protectedAnchorModified.includes(norm)) {
        protectedAnchorModified.push(norm);
      }
    }
  }

  const visiblePanes = person?.panes ?? [];
  const unseenOutputs: string[] = [];
  const viewDrift: ViewDriftWarning[] = [];

  if (person?.connected && person.updatedAtMs) {
    for (const madePath of flipped) {
      const modAt = diskModifiedMs.get(madePath);
      if (modAt !== undefined && modAt > person.updatedAtMs + 1000) {
        unseenOutputs.push(madePath);
      }
    }
    // Detect VIEW_DRIFT: an open human figure/table pane displays an unupdated file while
    // the active work line produced a different newer figure/table in the same directory/family.
    const madeFigures = flipped.filter(isFigurePath);
    const madeTables = flipped.filter(isTablePath);
    for (const pane of visiblePanes) {
      if (!pane.path) continue;
      const displayed = normalizePath(pane.path);
      if (madeSet.has(displayed)) continue;
      const siblings = isFigurePath(displayed)
        ? madeFigures
        : isTablePath(displayed)
          ? madeTables
          : [];
      const displayedDir = displayed.includes('/') ? displayed.slice(0, displayed.lastIndexOf('/')) : '';
      const newerSibling = siblings.find(s => {
        const sDir = s.includes('/') ? s.slice(0, s.lastIndexOf('/')) : '';
        return s !== displayed && (sDir === displayedDir || !displayedDir);
      });
      if (newerSibling) {
        viewDrift.push({
          paneId: pane.id,
          paneTitle: pane.title ?? pane.id,
          displayedPath: displayed,
          newerSiblingPath: newerSibling,
          reason: `Open pane "${pane.title ?? pane.id}" still displays unupdated ${displayed} while active work wrote ${newerSibling}`,
        });
      }
    }
  }

  let madeClaims = 0, namedClaims = 0, ungroundedClaims = 0;
  for (const c of layers.claims ?? []) {
    if (c.ground === 'made') madeClaims++;
    else if (c.ground === 'named') namedClaims++;
    else ungroundedClaims++;
  }
  const claimGrounding: ClaimGroundingSummary = {
    made: madeClaims,
    named: namedClaims,
    ungrounded: ungroundedClaims,
    total: madeClaims + namedClaims + ungroundedClaims,
  };

  const impactTriage = buildImpactTriage({
    layers,
    claims: layers.claims,
    claimTableTransitions,
    openNotes,
    partialPropagationRisks,
    unconsumedInputs,
    scriptAst,
  });

  const summary: PerspectiveSummary = {
    person: {
      connected: Boolean(person?.connected),
      page: person?.page ?? null,
      workspace: person?.workspace ?? null,
      activeViewId: person?.activeViewId ?? null,
      updatedAt: person?.updatedAt ?? null,
      visiblePanes,
      unseenOutputs: unseenOutputs.slice(0, 6),
    },
    legibility: {
      flipped,
      intactK,
      openOrDeferred: openOrDeferred.slice(0, 6),
      viewDrift: viewDrift.slice(0, 4),
      partialPropagationRisks: partialPropagationRisks.slice(0, 4),
      ...(protectedAnchorModified.length ? { protectedAnchorModified } : {}),
      claimGrounding,
      impactTriageCounts: impactTriage.counts,
    },
  };
  Object.defineProperty(summary, 'impactTriage', {
    value: impactTriage,
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return summary;
}

/**
 * Formats high-signal, zero-bloat empathy lines for `<rho_work_state_digest>`.
 * Emits nothing when no live browser is open, no view drift exists, and no partial-propagation risk is present.
 */
export function formatPerspectiveDigestLines(
  perspective: PerspectiveSummary | null | undefined,
  openNotes: ReadonlyArray<OpenAnnotationSummary> = [],
): string[] {
  if (!perspective) return [];
  const lines: string[] = [];

  // 1. Epistemic stance guidance when open notes carry non-default audit/protect/compare stances.
  const hasAudit = openNotes.some(n => (n.stance ?? n.suggestedStance) === 'audit');
  const hasProtect = openNotes.some(n => (n.stance ?? n.suggestedStance) === 'protect');
  const hasCompare = openNotes.some(n => (n.stance ?? n.suggestedStance) === 'compare');
  if (hasAudit) {
    lines.push('STANCE=audit: Verify prerequisite data/covariates first; if missing, reply & defer honestly without editing files.');
  } else if (hasProtect) {
    lines.push('STANCE=protect: Anchored baseline/branch is read-only; preserve its bytes intact. If you find a genuine data/figure defect, do NOT edit protected files—report the exact discrepancy via annotation.reply/notes.append for the person to decide.');
  } else if (hasCompare) {
    lines.push('STANCE=compare: Compare versions/modalities read-only and explain discrepancies before overwriting.');
  }

  // 2. Live human viewport focus + unseen updates (helps Agent empathize with what the person sees).
  if (perspective.person.connected) {
    const paneNames = perspective.person.visiblePanes
      .map(p => p.path ?? p.title ?? p.component)
      .filter(Boolean)
      .slice(0, 3);
    const unseenTag = perspective.person.unseenOutputs.length > 0
      ? ` (${perspective.person.unseenOutputs.length} unseen output${perspective.person.unseenOutputs.length === 1 ? '' : 's'})`
      : '';
    const pageLabel = perspective.person.page ?? 'studio';
    lines.push(`PERSON_VIEW: ${pageLabel}${paneNames.length ? ` [${paneNames.join(' | ')}]` : ''}${unseenTag}`);
  }

  // 3. View drift alert (human pane shows S0 while Agent wrote a differently-named S1 file).
  for (const drift of perspective.legibility.viewDrift.slice(0, 1)) {
    lines.push(`VIEW_DRIFT: Open pane shows ${drift.displayedPath} (unupdated) while active work wrote ${drift.newerSiblingPath} — update target or inform person.`);
  }

  // 4. Partial-propagation alert (upstream artifact newer than downstream AST-dependent artifact).
  for (const risk of perspective.legibility.partialPropagationRisks.slice(0, 2)) {
    if (risk.kind === 'digest_skew') {
      lines.push(`PARTIAL_PROPAGATION: ${risk.upstreamPath} digest changed while downstream ${risk.downstreamPath} is unchanged (${risk.scriptPath}) — verify downstream is not stale.`);
    } else {
      lines.push(`PARTIAL_PROPAGATION: ${risk.upstreamPath} is newer than downstream ${risk.downstreamPath} (${risk.scriptPath}) — verify downstream is not stale S0.`);
    }
  }

  return lines;
}
