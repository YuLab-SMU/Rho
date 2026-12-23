import * as fs from 'node:fs/promises';
import path from 'node:path';
import { confined, digest } from '@rho-workspace/plugin-contracts';
import { type Principal, type Project } from '../state.js';
import { Requests, type Operation } from '../requests.js';
import { exitWords, stopState } from '../execution-facts.js';
import type { RunContext } from '@rho-workspace/plugin-agent';
import { runContextLimits } from './limits.js';

// One run's output reports three different facts, and they are never merged:
//   declared  the paths the request's own plan asked the producer to write;
//   present   whether that path holds a regular file right now (one bounded stat);
//   verified  what artifact.check recorded after comparing bytes with the
//             completion inventory the producer wrote.
// A failed run can leave every declared file on disk and still have produced
// nothing anyone verified, so a reader has to be able to see all three.
export const authorKind = (principal: string) => principal.startsWith('agent:') ? 'Agent' : principal === 'operator' ? 'Operator' : principal.startsWith('browser:') ? 'Person' : principal;
// A stop is a request until Core reports the process ended; acceptance is not a stop.
export function stopFacts(run: Operation) {
  if (!run.cancellation?.requestedAt) return null;
  const status = run.native?.status ?? {};
  return { requestedAt: String(run.cancellation.requestedAt), by: authorKind(String(run.cancellation.requestedBy ?? run.principal)), state: stopState(status, run.native?.cancel, run.execution !== 'unknown'), exit: exitWords(status.Finished?.exit) };
}
export async function runFacts(project: Project, run: Operation) {
  const declared = Array.isArray(run.plan?.source?.artifacts) ? run.plan.source.artifacts as Array<{ path: string }> : [];
  const output: string | undefined = (run.plan as any)?.output;
  const files: Array<{ path: string; present: boolean; bytes: number }> = [];
  for (const artifact of declared) {
    let present = false, bytes = 0;
    if (output && typeof artifact.path === 'string') {
      const file = await confined(project.root, path.join(output, artifact.path), true).catch(() => null);
      const stat = file ? await fs.lstat(file).catch(() => null) : null;
      if (stat?.isFile()) { present = true; bytes = stat.size; }
    }
    files.push({ path: artifact.path, present, bytes });
  }
  const inventory = (run.plan as any)?.completion;
  const completion = inventory ? await fs.lstat(path.join(project.root, inventory)).then(stat => stat.isFile(), () => false) : false;
  return {
    operationId: run.operationId,
    action: run.action,
    execution: run.execution,
    delivery: run.delivery,
    acceptedAt: run.acceptedAt,
    author: authorKind(run.principal),
    declared: files,
    missing: files.filter(file => !file.present).map(file => file.path),
    completion: completion ? 'present' as const : 'absent' as const,
    integrity: (run.integrity?.state ?? 'unchecked') as 'unchecked' | 'declared' | 'incomplete' | 'verified' | 'not-applicable',
    domain: (run.domain?.state ?? 'unchecked') as 'unchecked' | 'checked',
    script: typeof run.plan?.code === 'string' ? digest(run.plan.code) : null,
    // The path stays out of this summary on purpose; its digest is enough to group
    // the submissions of one file into a retry chain.
    sourceKey: typeof (run.plan?.source as { path?: unknown } | undefined)?.path === 'string' ? digest((run.plan.source as { path: string }).path).slice(0, 16) : null,
    hasStderr: Number(run.native?.stderr?.retained_bytes ?? 0) > 0,
    // When Core saw the process start and when it saw it exit, from its own record; never an estimate.
    ...lifetime(run),
    stop: stopFacts(run),
    repairOf: run.repairOf ?? null
  };
}
export function lifetime(run: { native?: unknown }) {
  const known = (run.native as { record?: { execution?: { Known?: { observed_at?: unknown; value?: Record<string, { spawned_at?: unknown } | undefined> } } } } | undefined)?.record?.execution?.Known;
  const [kind, fact] = Object.entries(known?.value ?? {})[0] ?? [];
  return {
    startedAt: typeof fact?.spawned_at === 'string' ? fact.spawned_at : null,
    endedAt: kind === 'ExitObserved' && typeof known?.observed_at === 'string' ? known.observed_at : null
  };
}
// One run as a context gives it to the Agent: the recorded
// facts and the end of the retained stderr, where R writes its error. `from` says where the
// excerpt starts, so a cut is never mistaken for the whole stream.
export async function runContext(project: Project, requests: Requests, principal: Principal, operationId: string): Promise<RunContext> {
  const run = await requests.lookup(principal, operationId, true), facts = await runFacts(project, run);
  // The stored count can trail what Core has retained since it was recorded. When Core's reply
  // reaches further, read the end again: the excerpt is the last bytes, where R writes its error.
  // A finished run is asked once even when nothing was recorded yet.
  const ended = !!run.native?.status?.Finished;
  let retained = Number(run.native?.stderr?.retained_bytes ?? 0), error: RunContext['error'] = null;
  for (let reads = 0; reads < 2 && (retained > 0 || (ended && reads === 0)); reads++) {
    const from = Math.max(0, retained - runContextLimits.errorExcerptBytes);
    const chunk = (await requests.output(principal, operationId, 'stderr', from, runContextLimits.errorExcerptBytes)).reply?.value;
    if (!chunk) break;
    const now = Number(chunk.info?.retained_bytes ?? retained);
    // A start inside a multi-byte character decodes as replacement characters; drop them.
    if (now > 0) error = { stream: 'stderr', text: from > 0 ? String(chunk.text).replace(/^\uFFFD+/, '') : String(chunk.text), from, retainedBytes: now, observedBytes: Number(chunk.info?.observed_bytes ?? now), truncated: !!chunk.info?.truncated };
    if (now <= retained) break;
    retained = now;
  }
  const script = run.request?.input?.script, stop = stopFacts(run);
  return {
    operationId: run.operationId, action: run.action, actionVersion: run.actionVersion, execution: run.execution, acceptedAt: run.acceptedAt,
    submittedBy: authorKind(run.principal), exit: exitWords(run.native?.status?.Finished?.exit), stop: stop ? { state: stop.state, by: stop.by } : null, repairOf: run.repairOf ?? null,
    error,
    script: script && typeof script.kind === 'string' ? { kind: script.kind, ...(typeof script.path === 'string' ? { path: script.path } : {}), ...(typeof script.digest === 'string' ? { digest: script.digest } : {}), ...(typeof script.documentId === 'string' ? { documentId: script.documentId, version: script.version } : {}) } : null,
    args: Array.isArray(run.request?.input?.args) ? run.request.input.args.map(String) : [], declared: facts.declared, output: typeof run.plan?.output === 'string' ? run.plan.output : null
  };
}
