import type { Basis } from '../work-graph.js';

// Three-Gate Work-Line Clustering & Concurrent Disk-Window Disambiguation (G1):
// Fixes single-linkage mega-line collapse across 16–24 multi-session projects by:
// - Gate 1: 2.5s `settleMs` concurrent disambiguation (downgrades unattributed disk-window
//   touches on session A to `concurrent_changed` with `makes: false` when concurrent session B
//   holds stronger explicit write evidence on the same path).
// - Gate 2: Primary-write weighted Szymkiewicz-Simpson overlap >= 0.45 (with meta/boilerplate
//   exclusion and utility/config penalty gamma(p) = 0.15, plus non-utility bridge guard).
// - Gate 3: Business-context Jaccard >= 0.25 (or dedicated non-utility follow-up containment),
//   evaluated at cluster level in greedy best-pair order so single-linkage chaining cannot occur.

export const CLUSTERING_THRESHOLDS = {
  settleMs: 2500,
  primaryWriteOverlap: 0.45,
  businessContextJaccard: 0.25,
  utilityPenalty: 0.15,
} as const;

const META_BASENAMES = new Set([
  'project-notes.md', 'readme.md', 'readme.txt', 'readme', 'changelog.md', 'license', 'license.md',
  'handoff.md', 'claude.md', 'agents.md', 'todo.md', 'notes.md',
  'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb',
  'renv.lock', 'description', 'namespace', '.rprofile', '.renviron', '.rhistory',
  'pyproject.toml', 'poetry.lock', 'uv.lock', 'requirements.txt', 'pipfile', 'pipfile.lock',
  'environment.yml', 'environment.yaml', 'conda.yml',
  'cargo.toml', 'cargo.lock', 'makefile', '.gitignore', '.gitattributes', '.editorconfig',
]);

const META_PREFIXES = ['.claude/', '.codex/', '.agents/', '.github/', '.vscode/', '.idea/'];

const UTILITY_STEM_RE = /^(?:utils?|helpers?|common|shared|theme|palette|style|styles|setup|init|__init__|config|settings|params|parameters|constants|globals|env|paths)$/i;
const CONFIG_EXT_RE = /\.(?:ya?ml|toml|ini|cfg|conf|env)$/i;

export function isClusteringExcludedPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return true;
  const lower = norm.toLowerCase();
  if (META_PREFIXES.some(p => lower.startsWith(p))) return true;
  const base = lower.split('/').at(-1) ?? lower;
  if (META_BASENAMES.has(base)) return true;
  if (base.startsWith('readme.') || base.startsWith('license.')) return true;
  return false;
}

export function utilityWeightFactor(relPath: string): number {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const base = norm.split('/').at(-1) ?? norm;
  const stem = base.replace(/\.[A-Za-z0-9]+$/, '');
  if (UTILITY_STEM_RE.test(stem) || CONFIG_EXT_RE.test(base)) return CLUSTERING_THRESHOLDS.utilityPenalty;
  if (/^(?:utils?|helpers?|common|config)\//i.test(norm)) return CLUSTERING_THRESHOLDS.utilityPenalty;
  return 1.0;
}

export interface ClusteringTouch {
  work: string;
  conversationId: string;
  path: string;
  verb: string;
  basis: Basis;
  at: number;
  makes: boolean;
  // True when observed directly inside a runtime kernel hook (`observedFiles`) rather than a blind disk mtime scan.
  runtimeHooked?: boolean;
}

export interface TurnWindow {
  conversationId: string;
  start: number;
  end: number;
}

export interface ScriptAstMapEntry {
  staticReads: readonly string[];
  staticWrites: readonly string[];
}

// Gate 1: Concurrent disk-window disambiguation.
// Returns the set of indices into `touches` that should be downgraded to `concurrent_changed` (`makes: false`).
export function disambiguateConcurrentTouches(
  touches: readonly ClusteringTouch[],
  turnWindows: readonly TurnWindow[],
  scriptAst?: ReadonlyMap<string, ScriptAstMapEntry>,
  settleMs = CLUSTERING_THRESHOLDS.settleMs,
): Set<number> {
  const downgraded = new Set<number>();
  // Collect strong write evidence per path: reported writes/edits, runtime-hooked kernel writes,
  // or scripts run by a conversation whose AST statically writes that path.
  const strongWritersByPath = new Map<string, Array<{ conversationId: string; at: number }>>();
  const addStrong = (path: string, conversationId: string, at: number) => {
    if (!conversationId) return;
    strongWritersByPath.set(path, [...(strongWritersByPath.get(path) ?? []), { conversationId, at }]);
  };

  for (const t of touches) {
    if (!t.conversationId) continue;
    if (t.makes && (t.basis === 'reported' || t.runtimeHooked)) {
      addStrong(t.path, t.conversationId, t.at);
    } else if (t.verb === 'ran' && scriptAst?.has(t.path)) {
      for (const outPath of scriptAst.get(t.path)!.staticWrites) {
        addStrong(outPath, t.conversationId, t.at);
      }
    }
  }

  if (!strongWritersByPath.size) return downgraded;

  touches.forEach((t, idx) => {
    // Only blind disk-window observations (`basis === 'observed'`, `verb === 'changed' | 'removed'`, not runtimeHooked)
    // are subject to concurrent cross-session contamination.
    if (!t.makes || t.basis !== 'observed' || t.runtimeHooked) return;
    if (t.verb !== 'changed' && t.verb !== 'removed') return;

    const strongList = strongWritersByPath.get(t.path);
    if (!strongList?.length) return;

    // Does THIS conversation itself have strong write evidence on `t.path` near `t.at`?
    const ownStrong = strongList.some(
      s => s.conversationId === t.conversationId && Math.abs(s.at - t.at) <= 15_000,
    );
    if (ownStrong) return;

    // Check if another conversation B was active concurrently and holds strong write evidence on `t.path`.
    const rivalStrong = strongList.some(s => {
      if (s.conversationId === t.conversationId) return false;
      const closeInTime = s.at >= t.at - 15_000 && s.at <= t.at + settleMs;
      if (closeInTime) return true;
      return turnWindows.some(
        w => w.conversationId === s.conversationId && t.at >= w.start - settleMs && t.at <= w.end + settleMs,
      );
    });

    if (rivalStrong) downgraded.add(idx);
  });

  return downgraded;
}

export interface ConversationFootprint {
  conversationId: string;
  firstAt: number;
  // Primary writes: path -> max weighted role score in {1.0 * gamma, 0.85 * gamma}
  writes: Map<string, number>;
  // Business context files (reads + runs + writes, excluding meta files): path -> gamma(path)
  context: Map<string, number>;
}

export function buildConversationFootprints(
  conversationIds: readonly string[],
  firstAtByConv: ReadonlyMap<string, number>,
  touches: readonly ClusteringTouch[],
  scriptAst?: ReadonlyMap<string, ScriptAstMapEntry>,
): Map<string, ConversationFootprint> {
  const footprints = new Map<string, ConversationFootprint>();
  for (const cid of conversationIds) {
    footprints.set(cid, {
      conversationId: cid,
      firstAt: firstAtByConv.get(cid) ?? Infinity,
      writes: new Map(),
      context: new Map(),
    });
  }

  const recordWrite = (fp: ConversationFootprint, path: string, baseWeight: number) => {
    if (isClusteringExcludedPath(path)) return;
    const gamma = utilityWeightFactor(path);
    const w = baseWeight * gamma;
    fp.writes.set(path, Math.max(fp.writes.get(path) ?? 0, w));
    fp.context.set(path, gamma);
  };

  const recordContext = (fp: ConversationFootprint, path: string) => {
    if (isClusteringExcludedPath(path)) return;
    const gamma = utilityWeightFactor(path);
    if (!fp.context.has(path)) fp.context.set(path, gamma);
  };

  for (const t of touches) {
    const fp = footprints.get(t.conversationId);
    if (!fp || t.verb === 'concurrent_changed') continue;
    if (t.makes) {
      const baseW = t.basis === 'reported' || t.runtimeHooked ? 1.0 : 0.85;
      recordWrite(fp, t.path, baseW);
    } else {
      recordContext(fp, t.path);
      if (t.verb === 'ran' && scriptAst?.has(t.path)) {
        const ast = scriptAst.get(t.path)!;
        for (const r of ast.staticReads) recordContext(fp, r);
        for (const w of ast.staticWrites) recordWrite(fp, w, 1.0);
      }
    }
  }

  return footprints;
}

export function pairCompatibilityScore(a: ConversationFootprint, b: ConversationFootprint): number | null {
  if (!a.writes.size || !b.writes.size) return null;

  // Most pairs share no outputs. Probe the smaller set before summing
  // weights, keeping the original summation order for candidate pairs.
  const [small, large] = a.writes.size <= b.writes.size ? [a, b] : [b, a];
  let shared = false;
  for (const path of small.writes.keys()) {
    if (large.writes.has(path)) { shared = true; break; }
  }
  if (!shared) return null;

  let sumA = 0, sumB = 0, interW = 0;
  let sharedNonUtilityWrite = false;
  let aHasNonUtilityWrite = false;
  let bHasNonUtilityWrite = false;

  for (const [p, wa] of a.writes) {
    sumA += wa;
    if (!aHasNonUtilityWrite && utilityWeightFactor(p) >= 1.0) aHasNonUtilityWrite = true;
    const wb = b.writes.get(p);
    if (wb !== undefined) {
      interW += Math.min(wa, wb);
      if (!sharedNonUtilityWrite && utilityWeightFactor(p) >= 1.0) sharedNonUtilityWrite = true;
    }
  }
  for (const [p, wb] of b.writes) {
    sumB += wb;
    if (!bHasNonUtilityWrite && utilityWeightFactor(p) >= 1.0) bHasNonUtilityWrite = true;
  }

  if (interW <= 0) return null;
  // Non-Utility Bridge Guard: utility/config files (R/utils.R, config.yaml) can never bridge
  // two conversations that otherwise write non-utility topic artifacts.
  if (!sharedNonUtilityWrite && (aHasNonUtilityWrite || bHasNonUtilityWrite)) return null;

  const denom = Math.min(sumA, sumB);
  if (denom <= 0) return null;
  const overlapW = interW / denom;
  if (overlapW < CLUSTERING_THRESHOLDS.primaryWriteOverlap) return null;

  // Gate 3: Business context compatibility (prefer non-utility business paths when present)
  const bizPaths = (fp: ConversationFootprint): Set<string> => {
    const nonUtil = [...fp.context.entries()].filter(([, g]) => g >= 1.0).map(([p]) => p);
    return new Set(nonUtil.length > 0 ? nonUtil : [...fp.context.keys()]);
  };
  const ctxA = bizPaths(a), ctxB = bizPaths(b);
  let interCtx = 0;
  for (const p of ctxA) if (ctxB.has(p)) interCtx++;
  const unionCtx = ctxA.size + ctxB.size - interCtx;
  const jaccard = unionCtx > 0 ? interCtx / unionCtx : 0;

  // Focused follow-up containment: e.g. a 1-2 file "Tidy plot.R" follow-up session whose entire
  // business footprint lies inside `plot.R`'s parent session and shares a dedicated non-utility write.
  const smallerSize = Math.min(ctxA.size, ctxB.size);
  const focusedSubset = sharedNonUtilityWrite && smallerSize > 0 && smallerSize <= 2 && interCtx === smallerSize;

  if (jaccard < CLUSTERING_THRESHOLDS.businessContextJaccard && !focusedSubset) return null;
  return 0.6 * overlapW + 0.4 * Math.max(jaccard, focusedSubset ? 0.5 : 0);
}

// Greedy complete-linkage agglomerative clustering over loose conversations:
// Merges two clusters G1 and G2 only when their combined footprints pass Gate 2 & Gate 3
// AND every member pair (or direct dedicated follow-up) remains mutually compatible,
// eliminating single-linkage transitive mega-line chaining.
export function clusterLooseConversations(
  footprints: ReadonlyMap<string, ConversationFootprint>,
): Map<string, string> {
  interface Cluster {
    leader: string;
    firstAt: number;
    members: string[];
    merged: ConversationFootprint;
  }

  const ordered = [...footprints.values()].sort((a, b) => a.firstAt - b.firstAt || a.conversationId.localeCompare(b.conversationId));
  const clusters: Cluster[] = ordered.map(fp => ({
    leader: fp.conversationId,
    firstAt: fp.firstAt,
    members: [fp.conversationId],
    merged: {
      conversationId: fp.conversationId,
      firstAt: fp.firstAt,
      writes: new Map(fp.writes),
      context: new Map(fp.context),
    },
  }));

  for (;;) {
    let bestI = -1, bestJ = -1, bestScore = -1;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const ci = clusters[i]!, cj = clusters[j]!;
        const clusterScore = pairCompatibilityScore(ci.merged, cj.merged);
        if (clusterScore === null) continue;

        // Anti-chaining check across individual members: every member in cj must be compatible
        // with at least the core of ci AND have non-zero non-utility write overlap (or all-utility match)
        // with every member of ci (complete-linkage on primary topic artifacts).
        let allCompatible = true;
        for (const ma of ci.members) {
          const fpa = footprints.get(ma)!;
          for (const mb of cj.members) {
            const fpb = footprints.get(mb)!;
            if (pairCompatibilityScore(fpa, fpb) === null) {
              allCompatible = false;
              break;
            }
          }
          if (!allCompatible) break;
        }
        if (!allCompatible) continue;

        if (clusterScore > bestScore) {
          bestScore = clusterScore;
          bestI = i;
          bestJ = j;
        }
      }
    }
    if (bestI < 0 || bestJ < 0) break;

    const target = clusters[bestI]!, absorbed = clusters[bestJ]!;
    if (absorbed.firstAt < target.firstAt) {
      target.firstAt = absorbed.firstAt;
      target.leader = absorbed.leader;
    }
    target.members.push(...absorbed.members);
    for (const [p, w] of absorbed.merged.writes) {
      target.merged.writes.set(p, Math.max(target.merged.writes.get(p) ?? 0, w));
    }
    for (const [p, g] of absorbed.merged.context) {
      target.merged.context.set(p, Math.max(target.merged.context.get(p) ?? 0, g));
    }
    clusters.splice(bestJ, 1);
  }

  const assignment = new Map<string, string>();
  for (const c of clusters) {
    for (const m of c.members) assignment.set(m, c.leader);
  }
  return assignment;
}

// Decides whether a loose conversation (without `<!-- rho:session -->`) has strong enough
// non-utility primary-write overlap (>= 0.45) with a notes section's referenced paths to attach to it.
export function matchConversationToSection(
  fp: ConversationFootprint,
  sections: ReadonlyArray<{ lineId: string; paths: ReadonlySet<string> }>,
): string | null {
  if (!fp.writes.size) return null;
  let totalW = 0;
  let fpHasNonUtil = false;
  for (const [p, w] of fp.writes) {
    totalW += w;
    if (utilityWeightFactor(p) >= 1.0) fpHasNonUtil = true;
  }
  if (totalW <= 0) return null;

  let bestId: string | null = null;
  let bestScore = 0;
  for (const sec of sections) {
    let interW = 0;
    let sharedNonUtil = false;
    for (const [p, w] of fp.writes) {
      if (sec.paths.has(p)) {
        interW += w;
        if (utilityWeightFactor(p) >= 1.0) sharedNonUtil = true;
      }
    }
    if (interW <= 0) continue;
    if (fpHasNonUtil && !sharedNonUtil) continue;
    const overlap = interW / totalW;
    if (overlap >= CLUSTERING_THRESHOLDS.primaryWriteOverlap && overlap > bestScore) {
      bestScore = overlap;
      bestId = sec.lineId;
    }
  }
  return bestId;
}
