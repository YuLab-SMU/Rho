// Explicit offline maintenance. Reading needs no service, session or interpreter.
// Repair takes the normal project lease and never substitutes live output bytes.
import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { atomicJson, confined, readJson, requireThat, type Resource } from '@rho-workspace/plugin-contracts';
import { Files, type VerifiedBatch } from '@rho-workspace/plugin-files';
import { bindArtifacts, checkedOutputs, projectCatalog, verifiedOperations, type CatalogLimits } from './artifact-bindings.js';
import { lease } from './state.js';
import type { Operation } from './requests.js';

export async function auditArtifacts(root: string, projectId: string, repair = false, limits: CatalogLimits = {}) {
  root = await realpath(root);
  const release = repair ? await lease(await confined(root, '.rho')) : undefined;
  try {
    const files = new Files(root, projectId, limits.resources);
    const ordinary = await readJson<Resource[]>(await confined(root, '.rho/plugins/resources.json', true), []);
    const rows = await projectCatalog(root, projectId, ordinary, limits);
    const report = { consistent: [] as string[], conflict: [] as string[], unknown: [] as string[], repaired: [] as string[] };
    const ids = new Set(rows.map(r => r.id));
    for await (const { run, file } of verifiedOperations(root, projectId, limits)) {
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
      const current = await readJson<Operation>(file);
      requireThat(JSON.stringify(run) === JSON.stringify(current), 'condition', 'The operation changed during the audit.');
      current.binding = bindArtifacts(current, batch);
      await atomicJson(file, current);
      report.repaired.push(id);
    }
    return report;
  } finally { await release?.(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [root, projectId, flag] = process.argv.slice(2);
  requireThat(root && projectId && (!flag || flag === '--repair') && process.argv.length <= 5, 'invalid',
    'Usage: node dist/artifact-audit.js PROJECT_DIRECTORY PROJECT_ID [--repair]');
  const result = await auditArtifacts(root, projectId, flag === '--repair');
  console.log(JSON.stringify(Object.fromEntries(Object.entries(result).map(([key, ids]) => [key, { count: ids.length, requestIds: ids }])), null, 2));
}
