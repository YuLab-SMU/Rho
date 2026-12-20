import fs from 'node:fs/promises';
import { canonical, confined, digest } from '@rho-workspace/plugin-contracts';
import type { Operation } from './requests.js';
import { dependencyReport, type DependencyReport } from './run-dependencies.js';

export type CheckedFile = { path: string; bytes: number; sha256: string };
type Runtime = { name: 'R'; version: string; platform: string };
type Input = { argument: number; id: string; version: string; path: string | null; reportedSha256: string | null };
export type RunEvidence = DependencyReport & {
  checkedAt: string; manifestDigest: string;
  scriptSha256: string; codeSha256: string; executorConfigSha256: string;
  inputs: Input[]; outputs: CheckedFile[];
  report: 'matched' | 'conflict' | 'unknown'; runtime: Runtime | null;
};

// The script R ran is the plan's code after the one library-path line Rho put in front of it;
// it is the script only when its digest is the one the run recorded.
export function scriptThatRan(plan: any): string | null {
  const recorded = plan?.source?.sha256, code = plan?.code;
  if (typeof code !== 'string' || typeof recorded !== 'string') return null;
  const body = code.startsWith('.libPaths(') ? code.slice(code.indexOf('\n') + 1) : code;
  return digest(body) === recorded ? body : digest(code) === recorded ? code : null;
}
export async function inventoryOf(root: string, plan: any, maximum: number) {
  if (typeof plan?.completion !== 'string') return null;
  try {
    const file = await confined(root, plan.completion, true), stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > maximum) return null;
    const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!Array.isArray(manifest?.artifacts)) return null;
    const artifacts: CheckedFile[] = manifest.artifacts
      .filter((x: any) => typeof x?.path === 'string' && typeof x?.sha256 === 'string')
      .map(({ path, bytes, sha256 }: CheckedFile) => ({ path, bytes, sha256 }));
    return { artifacts, manifestDigest: digest(JSON.stringify(manifest)) };
  } catch { return null; }
}

const sha = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const marker = 'RHO_EVIDENCE_V1 ';

// Only a complete, single producer report from the original request is eligible.
// Keep only selected facts, never log text, raw settings or host paths.
function report(page: any, outputs: CheckedFile[], inputs: Input[]): Pick<RunEvidence, 'report' | 'runtime'> & DependencyReport {
  const unknown = { report: 'unknown', runtime: null } as const;
  const conflict = { report: 'conflict', runtime: null } as const;
  if (page?.stream !== 'stdout' || page.offset !== 0 || page.run_terminal !== true ||
      page.lossy !== false || page.more_retained !== false || page.info?.eof !== true ||
      page.info.truncated !== false || page.info.retention_error != null ||
      typeof page.text !== 'string' || Buffer.byteLength(page.text) !== page.info.observed_bytes ||
      page.info.retained_bytes !== page.info.observed_bytes) return unknown;
  const lines = page.text.split(/\r?\n/).filter((s: string) => s.startsWith(marker));
  if (lines.length !== 1) return unknown;
  let data;
  try { data = JSON.parse(lines[0].slice(marker.length)); } catch { return unknown; }
  const runtime = data?.runtime;
  if (runtime?.name !== 'R' || typeof runtime.version !== 'string' || !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(runtime.version) ||
      typeof runtime.platform !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(runtime.platform) ||
      !Array.isArray(data.inputs) || !Array.isArray(data.outputs)) return unknown;
  if (outputs.length !== data.outputs.length || !outputs.every(o => data.outputs.some((x: any) =>
      x?.path === o.path && x.bytes === o.bytes && x.sha256 === o.sha256))) return conflict;
  const reads = new Map<number, string>();
  for (const item of data.inputs) {
    if (!sha(item?.sha256) || reads.has(item.argument) || !inputs.some(i => i.argument === item.argument)) return conflict;
    reads.set(item.argument, item.sha256);
  }
  for (const input of inputs) input.reportedSha256 = reads.get(input.argument) ?? null;
  const report = inputs.some(i => i.reportedSha256 && i.reportedSha256 !== i.version) ? 'conflict'
    : inputs.every(i => i.reportedSha256) ? 'matched' : 'unknown';
  return {
    report, ...(report === 'matched' ? dependencyReport(data.dependencies) : {}),
    runtime: { name: 'R', version: runtime.version, platform: runtime.platform },
  };
}

export function executionIdentity(run: Operation) {
  const native = run.native, record = native?.record, request = record?.request;
  if (run.action !== 'r.execute' || run.execution !== 'completed' || native?.status?.Finished?.exit?.Code !== 0 ||
      record?.key?.caller_id !== run.core.caller || record.key.request_id !== run.core.requestId ||
      native.request_id !== run.core.requestId || request?.executor !== 'r' ||
      typeof request.program !== 'string' || !Array.isArray(request.program_args) ||
      !Array.isArray(request.args) || canonical(request.args) !== canonical(run.plan.args) ||
      scriptThatRan(run.plan) === null) return null;
  const codeSha256 = digest(run.plan.code);
  if (record.script?.sha256 !== codeSha256 || request.code_sha256 !== codeSha256) return null;
  return { scriptSha256: String(run.plan.source.sha256), codeSha256,
    executorConfigSha256: digest(canonical([request.program, request.program_args])) };
}

// Argument positions count user arguments, including string literals, from one.
// The output directory supplied by the executor is outside that numbering.
export function runEvidence(run: Operation, outputs: CheckedFile[], page: unknown,
  resources: Array<{ id: string; version: string; path: string; provenance: any }>): RunEvidence | undefined {
  const identity = executionIdentity(run);
  if (!identity || run.integrity?.state !== 'verified' || !Array.isArray(run.request?.input?.args)) return;
  const inputs: Input[] = [];
  for (const [index, arg] of run.request.input.args.entries()) {
    if (typeof arg === 'string') continue;
    const { id, version } = arg.resource;
    const saved = resources.find(r => r.id === id && r.version === version);
    const path = saved?.provenance?.originalPath ?? saved?.path;
    inputs.push({ argument: index + 1, id, version, reportedSha256: null,
      path: typeof path === 'string' && !path.split(/[\\/]/).some(s => ['.rho', '.git', '..'].includes(s)) ? path : null });
  }
  if (canonical(inputs.map(({ id, version }) => ({ id, version }))) !== canonical(run.plan.source.inputs)) return;
  const { checkedAt, manifestDigest } = run.integrity;
  return { ...identity, checkedAt, manifestDigest, inputs, outputs, ...report(page, outputs, inputs) };
}
