import fs from 'node:fs/promises';
import path from 'node:path';
import { canonical, confined, digest, fileMetadata } from '@rho-workspace/plugin-contracts';
import { ProjectPaths } from '@rho-workspace/plugin-files';
import type { Operation } from '../requests.js';
import { committedOutputs } from '../artifact-bindings.js';
import { executionIdentity, observationOptions } from '../run-evidence.js';
import { dependencyReport, type DependencyReport } from '../run-dependencies.js';
import { checkedObservation } from '../run-observation.js';
import { compareRuns, type CheckedRun } from './run-comparison.js';
import type { GraphProjectRef } from './service.js';

export const executionLimits = {
  operations: 256, operationBytes: 32 * 1024 * 1024, sourceBytes: 8 * 1024 * 1024,
  matches: 8, inputs: 8, comparisons: 8,
};
export type ExecutionSupport = NonNullable<import('../contracts/contract.generated.js').RhoOutput<'graph.read'>['execution']>;
type Match = ExecutionSupport['matches'][number];

// This join reads only retained application records and visible project files.
// It never contacts a Host. Identical bytes can come from several runs or a copy.
export async function executionSupport(project: GraphProjectRef, target: string, visible: Set<string>,
  limits = executionLimits, metadata = fileMetadata): Promise<ExecutionSupport> {
  const result: ExecutionSupport = { path: target, sha256: null, producer: 'unconfirmed', matches: [], truncated: false };
  const paths = new ProjectPaths(project.root, (project.sources ?? []).map(s => ({ ...s, name: s.id })));
  const remaining = { operationBytes: limits.operationBytes, sourceBytes: limits.sourceBytes };
  async function bounded(file: string, budget: keyof typeof remaining) {
    if (budget === 'operationBytes' && metadata.handles(file)) {
      const bytes = Buffer.from(JSON.stringify(await metadata.readJson(file)));
      if (bytes.length > remaining[budget]) { result.truncated = true; return null; }
      remaining[budget] -= bytes.length;
      return bytes;
    }
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > remaining[budget]) { result.truncated = true; return null; }
    remaining[budget] -= stat.size;
    const h = await fs.open(file, 'r');
    try {
      const bytes = Buffer.alloc(stat.size);
      const read = await h.read(bytes, 0, bytes.length, 0);
      const after = await h.stat();
      if (read.bytesRead !== bytes.length || after.size !== bytes.length || after.mtimeMs !== stat.mtimeMs ||
          after.ino !== stat.ino || after.dev !== stat.dev) { result.truncated = true; return null; }
      return bytes;
    } finally { await h.close(); }
  }
  const hashes = new Map<string, string | null>();
  async function current(name: string | null) {
    if (!name || !visible.has(name)) return null;
    if (hashes.has(name)) return hashes.get(name)!;
    try {
      const entry = await paths.resolve(name);
      if (entry.relative !== name) return null;
      const bytes = await bounded(entry.file, 'sourceBytes');
      const hash = bytes && digest(bytes);
      hashes.set(name, hash);
      return hash;
    } catch { return null; }
  }
  async function dependenciesWithVersions(report: DependencyReport): Promise<Match['dependencies']> {
    const deps = report.dependencies;
    if (!deps) return;
    const files: NonNullable<Match['dependencies']>['files'] = [];
    for (const file of deps.files) files.push({ ...file, currentSha256: await current(file.path) });
    return { ...deps, files };
  }
  result.sha256 = await current(target);
  if (!result.sha256) return result;

  let folder, names;
  try {
    folder = await confined(project.root, metadata.rho + '/operations', true);
    names = (await metadata.names(folder)).filter(n => /^[a-f0-9]{64}\.json$/.test(n)).sort();
  } catch (e: any) {
    result.truncated = e.code !== 'ENOENT';
    return result;
  }
  if (names.length > limits.operations) result.truncated = true;
  const runs: CheckedRun[] = [];
  for (const name of names.slice(0, limits.operations)) {
    try {
      const bytes = await bounded(path.join(folder, name), 'operationBytes');
      if (!bytes) continue;
      const run: Operation = JSON.parse(bytes.toString('utf8')), e = run.evidence;
      if (!e || run.projectId !== project.id || run.integrity?.state !== 'verified' ||
          run.integrity.manifestDigest !== e.manifestDigest || run.core.requestId + '.json' !== name ||
          digest(canonical([run.principal, project.id, run.operationId])) !== run.core.requestId) continue;
      if (run.binding && canonical(committedOutputs(run) ?? null) !== canonical(e.outputs)) { result.truncated = true; continue; }
      const outputs = e.outputs.filter(o => o.sha256 === result.sha256);
      if (!Array.isArray(run.request?.input?.args) || digest(canonical(run.request)) !== run.requestDigest ||
          typeof run.acceptedAt !== 'string') { result.truncated = true; continue; }
      const identity = executionIdentity(run);
      if (!identity || identity.codeSha256 !== e.codeSha256 || identity.scriptSha256 !== e.scriptSha256 ||
          identity.executorConfigSha256 !== e.executorConfigSha256) { result.truncated = true; continue; }
      const script = typeof run.plan.source.path === 'string' ? run.plan.source.path : null;
      // Include literal positions and resource identities in the comparison
      // key. Never disclose literal arguments, even in differences.
      const key = digest(canonical([run.actionVersion, script, e.scriptSha256, run.request.input.args]));
      const deps = dependencyReport(e.report === 'matched' ? e.dependencies : undefined);
      e.dependencies = deps.dependencies;
      const observation = checkedObservation(e.observation, observationOptions(run), e.inputs);
      e.observation = observation;
      runs.push({ key, operationId: run.operationId, requestId: run.core.requestId, acceptedAt: run.acceptedAt, evidence: e });
      for (const output of outputs) {
        if (result.matches.length >= limits.matches) { result.truncated = true; break; }
        if (e.inputs.length > limits.inputs) result.truncated = true;
        const inputs: Match['inputs'] = [];
        for (const { argument, id, version, path, reportedSha256 } of e.inputs.slice(0, limits.inputs)) {
          inputs.push({ argument, id, version, path, reportedSha256, currentSha256: await current(path) });
        }
        const dependencies = await dependenciesWithVersions(deps);
        const dependencyIssue = deps.dependencyIssue ?? e.dependencyIssue;
        result.matches.push({
          ...(observation ? { observation } : {}),
          ...(dependencies ? { dependencies } : {}), ...(dependencyIssue ? { dependencyIssue } : {}),
          operationId: run.operationId, requestId: run.core.requestId, checkedAt: e.checkedAt,
          output: output.path, script, ...identity, currentScriptSha256: await current(script), inputs,
          report: e.report, runtime: e.runtime && { name: e.runtime.name, version: e.runtime.version, platform: e.runtime.platform },
        });
      }
    } catch { result.truncated = true; }
  }
  compareRuns(runs, result, limits.comparisons);
  return result;
}
