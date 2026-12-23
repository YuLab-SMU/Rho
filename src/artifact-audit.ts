// Explicit offline maintenance. Reading needs no service, session or interpreter.
// Repair takes the normal project lease and never substitutes live output bytes.
import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { atomicJson, confined, readJson, requireThat, type Resource } from '@rho-workspace/plugin-contracts';
import { Files, type VerifiedBatch } from '@rho-workspace/plugin-files';
import { bindArtifacts, checkedOutputs, projectCatalog, verifiedOperations, type CatalogLimits } from './artifact-bindings.js';
import { ownerMetadata } from './storage/metadata.js';
import { coldRecords, openRecords } from './storage/migration.js';
import { paths, exists } from './storage/format.js';
import { lease } from './state.js';
import type { Operation } from './requests.js';

export async function auditArtifacts(root: string, projectId: string, repair = false, limits: CatalogLimits = {}) {
  root = await realpath(root);
  const view = await coldRecords({ root, id: projectId });
  if (repair) await view?.store.close();
  const writer = view && repair ? await openRecords({ root, id: projectId }) : undefined;
  const layout = writer?.layout ?? view;
  const release = repair && !layout ? await lease(await confined(root, '.rho')) : undefined;
  try {
    if (release) {
      const { db, signature } = await paths({ root });
      requireThat(!signature && !await exists(db), 'conflict', 'Project storage changed. Run the audit again.');
    }
    const metadata = ownerMetadata(root, layout, 'rho');
    const registry = ownerMetadata(root, layout, 'files');
    const files = new Files(root, projectId, limits.resources, [], undefined, undefined, undefined, registry);
    const ordinary = await registry.readJson<Resource[]>(await confined(root, '.rho/plugins/resources.json', true), []);
    const rows = await projectCatalog(root, projectId, ordinary, limits, undefined, metadata);
    const report = { consistent: [] as string[], conflict: [] as string[], unknown: [] as string[], repaired: [] as string[] };
    const ids = new Set(rows.map(r => r.id));
    for await (const { run, file } of verifiedOperations(root, projectId, limits, undefined, metadata)) {
      const id = run.core.requestId;
      const outputs = await checkedOutputs(root, run, files.limits.maxReadBytes);
      let batch: VerifiedBatch | undefined;
      if (outputs) {
        try { batch = await files.inspectRetained(run, { outputs, manifestDigest: run.integrity.manifestDigest }); }
        catch (error: any) {
          if (error.code !== 'ENOENT' && !['condition', 'stale'].includes(error.kind)) throw error;
        }
      }
      if (!batch) { report.unknown.push(id); continue; }
      const matches = batch.resources.every(r => rows.some(row => row.id === r.id && row.version === r.version && row.bytes === r.bytes));
      report[matches ? 'consistent' : 'conflict'].push(id);
      if (!repair || run.binding) continue;
      for (const r of batch.resources) ids.add(r.id);
      requireThat(ids.size <= files.limits.maxResources, 'limit', 'No room for the full historical binding.', { limit: 'maxResources' });
      const current = layout ? layout.operations!.read(path.basename(file, '.json'))! : await readJson<Operation>(file);
      requireThat(JSON.stringify(run) === JSON.stringify(current), 'condition', 'The operation changed during the audit.');
      current.binding = bindArtifacts(current, batch);
      if (layout) await layout.operations!.save(current, 'operation.observed');
      else await atomicJson(file, current);
      report.repaired.push(id);
    }
    return report;
  } finally {
    if (writer) await writer.close();
    else await view?.store.close();
    await release?.();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [root, projectId, flag] = process.argv.slice(2);
  requireThat(root && projectId && (!flag || flag === '--repair') && process.argv.length <= 5, 'invalid',
    'Usage: node dist/artifact-audit.js PROJECT_DIRECTORY PROJECT_ID [--repair]');
  const result = await auditArtifacts(root, projectId, flag === '--repair');
  console.log(JSON.stringify(Object.fromEntries(Object.entries(result).map(([key, ids]) => [key, { count: ids.length, requestIds: ids }])), null, 2));
}
