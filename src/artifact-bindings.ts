import { fileMetadata } from '@rho-workspace/plugin-contracts';
import path from 'node:path';
import { canonical, confined, digest, requireThat, type Resource } from '@rho-workspace/plugin-contracts';
import type { VerifiedBatch } from '@rho-workspace/plugin-files';
import type { Operation } from './requests.js';
import { inventoryOf, type CheckedFile } from './run-evidence.js';

// Only the original operation publishes a verified set. Ordinary registrations,
// partial outputs and imported copies keep their existing catalog. Reconstruct
// the verified part from its commit even after a crash before notification.
type Binding = {
  schemaVersion: 1;
  projectId: string;
  requestId: string;
  manifestDigest: string;
  outputs: CheckedFile[];
  entries: Omit<Resource, 'provenance'>[];
  provenance: Resource['provenance'];
};
export type ArtifactBinding = Binding & { digest: string };
export function bindArtifacts(run: Operation, batch: VerifiedBatch): ArtifactBinding {
  const data: Binding = {
    schemaVersion: 1, projectId: run.projectId, requestId: run.core.requestId, manifestDigest: batch.manifestDigest,
    outputs: batch.outputs, provenance: batch.resources[0]?.provenance ?? {},
    entries: batch.resources.map(({ provenance, ...entry }) => entry),
  };
  return { ...data, digest: digest(JSON.stringify(data)) };
}

function matches(run: Operation, r: Resource, file: CheckedFile) {
  const declared = run.plan.source.artifacts?.find((d: { path: string }) => d.path === file.path);
  return !!declared && r.id === digest(canonical([run.operationId, r.path, { ...declared, path: r.path }])) &&
    r.kind === declared.kind && canonical(r.format) === canonical(declared.format) &&
    r.storage === '.rho/plugins/snapshots/' + file.sha256 && r.projectId === run.projectId && r.provenance.operationId === run.operationId &&
    r.provenance.core?.requestId === run.core.requestId && r.provenance.core?.caller === run.core.caller &&
    !!run.plan.output && r.path === path.posix.join(run.plan.output, file.path) &&
    r.version === file.sha256 && r.bytes === file.bytes;
}

// An optional R report is never needed to preserve a newly checked inventory.
export function committedOutputs(run: Operation): CheckedFile[] | undefined {
  if (run.integrity?.state !== 'verified') return;
  if (run.binding) {
    const { digest: saved, ...data } = run.binding;
    if (data.schemaVersion !== 1 || data.projectId !== run.projectId || !Array.isArray(data.entries) || !Array.isArray(data.outputs) || saved !== digest(JSON.stringify(data)) || data.requestId !== run.core.requestId ||
      data.manifestDigest !== run.integrity.manifestDigest || data.entries.length !== data.outputs.length ||
      data.outputs.length !== run.plan.source.artifacts?.length ||
      new Set(data.outputs.map(o => o.path)).size !== data.outputs.length ||
      !data.outputs.every(o => data.entries.some(r => matches(run, { ...r, provenance: data.provenance }, o)))) return;
    return data.outputs;
  }
  if (run.evidence?.manifestDigest && run.evidence.manifestDigest === run.integrity.manifestDigest && Array.isArray(run.evidence.outputs)) return run.evidence.outputs;
}

export async function checkedOutputs(root: string, run: Operation, maxReadBytes: number) {
  const retained = committedOutputs(run);
  if (retained || run.binding || !run.integrity?.manifestDigest) return retained;
  // Old records without a retained inventory can only use the exact manifest
  // previously checked. Never populate the missing facts from today's output.
  const original = await inventoryOf(root, run.plan, maxReadBytes);
  return original?.manifestDigest === run.integrity.manifestDigest ? original!.artifacts : undefined;
}

export type CatalogLimits = { maxRetainedMetadataBytes?: number; maxOperations?: number; resources?: { maxResources?: number; maxReadBytes?: number } };
// A diagnostic sink selects a partial observation. Audit, repair, allocation
// and snapshot reclamation omit the sink and must see the complete catalog.
export async function* verifiedOperations(root: string, projectId: string, limits: CatalogLimits,
    damaged?: (requestId: string) => void, metadata = fileMetadata) {
  const folder = await confined(root, metadata.rho + '/operations', true);
  const names = (await metadata.names(folder).catch(e => {
    if (e.code === 'ENOENT') return [] as string[];
    throw e;
  })).filter(name => /^[a-f0-9]{64}\.json$/.test(name));
  const maxOperations = limits.maxOperations ?? 256;
  const maxMetadata = limits.maxRetainedMetadataBytes ?? 32 * 1024 * 1024;
  requireThat(names.length <= maxOperations, 'limit', 'Too many operation records to reconstruct the verified catalog.', { limit: 'maxOperations', maximum: maxOperations });
  for (const name of names) {
    let file: string, run: Operation;
    try {
      file = await confined(root, metadata.rho + '/operations/' + name, true);
      const stat = await metadata.stat(file);
      requireThat((!('isFile' in stat) || stat.isFile()) && stat.size <= maxMetadata, 'limit', 'Operation metadata exceeds the catalog read limit.', { limit: 'maxRetainedMetadataBytes', maximum: maxMetadata });
      run = await metadata.readJson<Operation>(file);
      requireThat(run?.projectId === projectId && typeof run.operationId === 'string',
        'condition', 'Damaged operation record.');
      if (run.integrity?.state !== 'verified') continue;
      if (!run.binding && !Array.isArray(run.plan?.source?.artifacts)) continue;
      requireThat(name === run.core?.requestId + '.json' &&
        run.core.requestId === digest(canonical([run.principal, projectId, run.operationId])),
        'condition', 'The retained verification belongs to a different operation.');
      requireThat(Array.isArray(run.plan?.source?.artifacts), 'condition', 'The verified operation lacks its declarations.');
    } catch (error) {
      if (!damaged) throw error;
      damaged(name.slice(0, -5));
      continue;
    }
    yield { run, file };
  }
}

export async function projectCatalog(root: string, projectId: string, ordinary: Resource[], limits: CatalogLimits, issues?: string[], metadata = fileMetadata) {
  const rows = new Map(ordinary.map(r => [r.id, r]));
  const maxResources = limits.resources?.maxResources ?? 1024;
  const hide = (id: string) => {
    const prior = ordinary.filter(r => r.provenance.core?.requestId === id && !r.provenance.restoredFrom);
    for (const r of prior) rows.delete(r.id);
    return prior;
  };
  const damaged = (id: string) => {
    hide(id);
    // Do not disclose unrelated caller or request identities.
    issues!.push('Some managed output records are unavailable. Unconfirmed bindings were withheld.');
  };
  for await (const { run } of verifiedOperations(root, projectId, limits, issues ? damaged : undefined, metadata)) {
    const prior = hide(run.core.requestId);
    try {
      const outputs = await checkedOutputs(root, run, limits.resources?.maxReadBytes ?? 65536);
      if (!outputs) {
        issues?.push('The original inventory could not be confirmed.');
        continue;
      }
      if (run.binding) {
        for (const entry of run.binding.entries) rows.set(entry.id, { ...entry, provenance: run.binding.provenance });
      } else {
        const valid = prior.filter(r => outputs.some(o => matches(run, r, o)));
        if (valid.length === outputs.length && outputs.length === run.plan.source.artifacts.length) {
          for (const r of valid) rows.set(r.id, { ...r, coverage: { ...r.coverage, verifiedManifest: run.integrity.manifestDigest } });
        } else issues?.push('A retained output set does not match its original inventory.');
      }
    } catch (error) {
      if (!issues) throw error;
      damaged(run.core.requestId);
    }
  }
  requireThat(rows.size <= maxResources, 'limit', 'The retained resource catalog exceeds its observation limit.', { limit: 'maxResources', maximum: maxResources });
  return [...rows.values()];
}
