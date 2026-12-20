import type { RunEvidence } from '../run-evidence.js';
import type { ExecutionSupport } from './execution.js';

type Comparison = NonNullable<ExecutionSupport['comparisons']>[number];
type Change = Comparison['changes'][number];
export type CheckedRun = {
  key: string; operationId: string; requestId: string; acceptedAt: string; evidence: RunEvidence;
};

function observations(e: RunEvidence) {
  const items = new Map<string, Pick<Change, 'kind' | 'name' | 'observed' | 'via'> & { fact: Change['before'] }>();
  function add(kind: Change['kind'], name: string, sha256: string | null, version: string | null = null, observed = false, via?: string[]) {
    items.set(JSON.stringify([observed, via, kind, name]),
      { kind, name, ...(via ? { via } : {}), ...(observed ? { observed: true } : {}), fact: { version, sha256 } });
  }
  add('code', 'Submitted code', e.codeSha256);
  add('executor', 'Executor configuration', e.executorConfigSha256);
  if (e.runtime) add('runtime', 'R', null, e.runtime.version + ' · ' + e.runtime.platform);
  for (const f of e.dependencies?.files ?? []) add('file', f.path, f.sha256);
  for (const p of e.dependencies?.packages ?? []) add('package', p.name, p.sha256 ?? null, p.version);
  for (const s of e.dependencies?.settings ?? []) add('setting', s.name, s.sha256);
  if (e.observation) {
    const { runtime, items } = e.observation;
    add('runtime', 'R', null, runtime.version + ' · ' + runtime.platform, true);
    for (const item of items) add(item.kind, item.name, item.sha256, item.version, true, item.via);
  }
  return items;
}

function compare(a: CheckedRun, b: CheckedRun, output: string): Comparison {
  const endpoint = ({ operationId, requestId, acceptedAt, evidence }: CheckedRun) => ({
    operationId, requestId, acceptedAt, outputSha256: evidence.outputs.find(o => o.path === output)!.sha256,
  });
  const from = endpoint(a), to = endpoint(b);
  const left = observations(a.evidence), right = observations(b.evidence);
  const changes: Change[] = [];
  const reports = a.evidence.dependencies && b.evidence.dependencies;
  const observedPair = a.evidence.observation && b.evidence.observation;
  let coverage: Comparison['coverage'] = reports ? 'reported' : 'unknown';
  if (observedPair) coverage = a.evidence.observation?.partial || b.evidence.observation?.partial ? 'partial' : 'observed';
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const old = left.get(key), next = right.get(key);
    const before = old?.fact ?? null, after = next?.fact ?? null;
    if (before?.version === after?.version && before?.sha256 === after?.sha256) continue;
    const { kind, name, observed, via } = (old ?? next)!;
    // A newly reported item may always have been present. Absent evidence
    // cannot establish that a package was added or a setting was removed.
    if (observed ? !observedPair : !reports && ['file', 'package', 'setting'].includes(kind)) continue;
    if (coverage !== 'unknown' && (!before || !after || !!before.sha256 !== !!after.sha256)) coverage = 'partial';
    // The other caller may not have been visible. Its absence alone
    // cannot establish an addition, deletion or move between processes.
    if ((via || kind === 'function' || kind === 'library' || kind === 'native') && (!before || !after)) continue;
    changes.push({ kind, name, before, after, ...(observed ? { observed } : {}), ...(via ? { via } : {}) });
  }
  return { from, to, output, outputChanged: from.outputSha256 !== to.outputSha256, coverage, changes };
}

// Anchor each series to its latest byte match. Compare in acceptance order,
// without inferring finish order, a parent relationship or a unique cause.
export function compareRuns(runs: CheckedRun[], result: ExecutionSupport, maximum: number) {
  const seen = new Set<string>();
  const ordered = [...runs].sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt) || b.requestId.localeCompare(a.requestId));
  const comparisons: Comparison[] = [];
  for (const [start, anchor] of ordered.entries()) {
    for (const match of result.matches.filter(m => m.requestId === anchor.requestId)) {
      const series = anchor.key + '/' + match.output;
      if (seen.has(series)) continue;
      seen.add(series);
      let next = anchor;
      for (const previous of ordered.slice(start + 1)) {
        if (previous.key !== anchor.key || !previous.evidence.outputs.some(o => o.path === match.output)) continue;
        if (comparisons.length >= maximum) { result.truncated = true; break; }
        comparisons.push(compare(previous, next, match.output));
        next = previous;
      }
    }
  }
  if (comparisons.length) result.comparisons = comparisons.reverse().sort((a, b) => a.to.acceptedAt.localeCompare(b.to.acceptedAt));
}
