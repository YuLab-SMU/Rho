import { metadata } from './storage/metadata.js';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { OperationEvent, OperationRecords } from './storage/operations.js';
import { bindArtifacts, checkedOutputs, committedOutputs, type ArtifactBinding } from './artifact-bindings.js';
import { runEvidence, type RunEvidence } from './run-evidence.js';
import { publicResource, atomicJson, canonical, confined, digest, now, readJson, requireThat } from '@rho-workspace/plugin-contracts';
import type { ActionPlan } from '@rho-workspace/plugin-contracts';
import { Ajv } from 'ajv';
import { isNativeTime } from './native-time.js';
import type { ProjectPlugins } from './plugins.js';
import { CoreBridge, type CliResult } from './bridge.js';
import type { Principal, Project } from './state.js';
const ajv = new Ajv({ allErrors: true, strict: false });
// The same timestamp check every published contract uses; an unknown format would be skipped silently.
ajv.addFormat('date-time', { type: 'string', validate: isNativeTime });
export interface Operation {
  evidence?: RunEvidence;
  binding?: ArtifactBinding;
  operationId: string; principal: string; projectId: string; requestDigest: string; request: any; action: string; actionVersion: string; acceptedAt: string;
  core: { caller: string; requestId: string }; delivery: string; execution: string; native: any; integrity: any; domain: any; interpretation: any; plan: ActionPlan; lastCli?: CliResult; checks?: any; cancellation?: any; repairOf?: string;
}
export const publicOperation = ({ binding, ...run }: Operation) => ({ ...run, request: run.request, plan: { ...run.plan, code: undefined, codeDigest: digest(run.plan.code) } });
export const requestLimits = { maxConcurrentActions: 2, maxOperations: 256, maxLogPageBytes: 65536, maxCodeBytes: 1024 * 1024, maxReconciled: 8 };
export class Requests {
  limits: typeof requestLimits;
  constructor(public project: Project, public bridge: CoreBridge, public emit: (type: string, subject: string) => Promise<void>, limits: Partial<typeof requestLimits>, public owners: ProjectPlugins, private records?: OperationRecords) { this.limits = { ...requestLimits, ...Object.fromEntries(Object.entries(limits).filter(([k, v]) => k in requestLimits && v !== undefined)) }; }
  private async directory() { return this.records ? '' : metadata(this.project).directory(this.project.root, 'operations'); }
  private key(principal: Principal, operationId: string) { return digest(canonical([principal.id, this.project.id, operationId])); }
  private async file(principal: Principal, operationId: string) { return path.join(await this.directory(), this.key(principal, operationId) + '.json'); }
  private async names(directory: string) {
    return this.records ? this.records.names() : fs.readdir(directory);
  }
  private async read(file: string): Promise<Operation>;
  private async read(file: string, fallback: null | undefined): Promise<Operation | null>;
  private async read(file: string, fallback?: null) {
    return this.records ? this.records.read(file, fallback) : readJson<Operation | null>(file, fallback);
  }
  private async persist(run: Operation, event: OperationEvent | null) {
    if (this.records) return this.records.save(run, event);
    await atomicJson(await this.file({ id: run.principal } as Principal, run.operationId), run);
    if (event) await this.emit(event, run.operationId);
  }
  private isTerminal(run: Operation) {
    return ['completed', 'failed'].includes(run.execution) || Boolean(run.native?.terminal) || Boolean(run.native?.status?.Finished);
  }
  private needsReconciliation(run: Operation) {
    return !this.isTerminal(run) && ['answered', 'sending', 'unknown'].includes(run.delivery);
  }
  async list(principal: Principal, issues?: string[]) {
    const d = await this.directory();
    const runs: Operation[] = [];
    for (const name of (await this.names(d)).filter(f => /^[a-f0-9]{64}\.json$/.test(f))) {
      try {
        const run = await this.read(this.records ? name : await confined(d, name));
        requireThat(run?.projectId === this.project.id && name === digest(canonical([run.principal, this.project.id, run.operationId])) + '.json' &&
          typeof run.core?.requestId === 'string' && typeof run.operationId === 'string' &&
          typeof run.principal === 'string' && typeof run.plan?.code === 'string' &&
          typeof run.acceptedAt === 'string', 'condition', 'Damaged operation record.');
        runs.push(run);
      } catch (error) {
        if (!issues) throw error;
        issues.push('Some operation records could not be read.');
      }
    }
    const mine = runs.filter(r => r.principal === principal.id).sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt));
    // Only the runs that can still change are re-read, newest first and bounded, so a
    // long history never turns one observation into many Host round trips.
    let budget = this.limits.maxReconciled;
    return Promise.all(mine.map(run => {
      const pending = this.needsReconciliation(run);
      if (!pending || budget <= 0) return run;
      budget--;
      return this.reconcile(run);
    }));
  }
  // A read reports what the owner already knows, so a run that finished while nobody
  // asked must not be shown as still running. Observation never starts a Host: when
  // none answers, the stored facts stay exactly as they were.
  private async reconcile(run: Operation) {
    if (!this.needsReconciliation(run)) return run;
    let result: CliResult;
    try { result = await this.bridge.call(this.project.root, 'lookup', run.core.caller, run.core.requestId, ['--record']); }
    catch { return run; }
    // No Host answers (or none in time): the stored facts stay, but this reading cannot say
    // the run is still going, so it reports the outcome as unknown until a Host answers again.
    if ([3, 4].includes(result.exitCode)) return { ...run, execution: 'unknown' };
    // An owner error is not an answer either; nothing is guessed from it.
    if (result.exitCode !== 0 || !result.reply?.ok) return run;
    const before = run.execution, beforeTerminal = Boolean(run.native?.terminal), beforeDelivery = run.delivery;
    this.apply(run, result, false);
    if (run.delivery !== 'answered') run.delivery = 'answered';
    if (run.execution !== before || Boolean(run.native?.terminal) !== beforeTerminal || run.delivery !== beforeDelivery) {
      await this.persist(run, 'operation.observed');
    }
    return run;
  }
  // Every run in the project, whoever submitted it, reconciled the same way so a person
  // watching the project sees the same outcome the owner reports.
  async all() {
    const d = await this.directory();
    const runs = await Promise.all((await this.names(d)).filter(f => /^[a-f0-9]{64}\.json$/.test(f)).map(f => this.read(path.join(d, f))));
    let budget = this.limits.maxReconciled;
    return Promise.all(runs.sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt)).map(run => {
      const pending = this.needsReconciliation(run);
      if (!pending || budget <= 0) return run;
      budget--;
      return this.reconcile(run);
    }));
  }
  private async lookupRaw(principal: Principal, operationId: string, shared = false) {
    const own = await this.read(await this.file(principal, operationId), shared ? null : undefined);
    return own ?? this.findRaw(operationId);
  }
  private async findRaw(operationId: string) {
    const d = await this.directory();
    const runs = await Promise.all((await this.names(d)).filter(f => /^[a-f0-9]{64}\.json$/.test(f)).map(f => this.read(path.join(d, f))));
    const matches = runs.filter(r => r.operationId === operationId && r.projectId === this.project.id);
    requireThat(matches.length > 0, 'not_found', 'No run with this operation ID in this project.');
    requireThat(matches.length === 1, 'conflict', 'More than one submitter used this operation ID; ask the one that submitted the run you mean.');
    return matches[0]!;
  }
  // A single lookup reports the same reconciled facts as a listing: a caller that asks
  // about one run must not be told a different story than the one who lists them all.
  // A read may reach a run another principal of this project submitted (a person's run
  // from the Agent's proposal); changing a run stays with whoever submitted it.
  async lookup(principal: Principal, operationId: string, shared = false) {
    return this.reconcile(await this.lookupRaw(principal, operationId, shared));
  }
  // The project's run with this operation ID, whoever submitted it. Missing, guessed and
  // another project's IDs get the same answer: there is no such run here.
  async find(operationId: string) {
    return this.reconcile(await this.findRaw(operationId));
  }
  async submit(principal: Principal, body: any, preparationAction = false) {
    const file = await this.file(principal, body.operationId);
    const request = { kind: preparationAction ? 'requirements.prepare' : 'action.submit', ...body };
    const requestDigest = digest(canonical(request));
    const existing = await this.read(file, null);
    if (existing) {
      requireThat(existing.requestDigest === requestDigest, 'conflict', 'This operationId already names different immutable content.', { operationId: body.operationId, requestDigest: existing.requestDigest });
      return this.reconcile(existing); // Explicit action.retry can deliver an accepted not-sent intent.
    }
    // A repair is a new identity that names the run it repairs; it never reuses that run's ID.
    if (body.repairOf !== undefined) {
      requireThat(body.repairOf !== body.operationId, 'invalid', 'A repair is a new run: give it its own operationId and name the original in repairOf.');
      const original = await this.find(body.repairOf);
      requireThat(['failed', 'unknown'].includes(original.execution), 'condition', 'Only a failed run or one with an unknown outcome is repaired; read it with action.lookup first.', { operationId: body.repairOf, execution: original.execution });
    }
    const actions = this.owners.assembly.catalog.actions;
    const action = preparationAction ? { id: 'r.execute', version: '0.2.0', inputSchema: {} } : actions.find(a => a.id === body.action);
    requireThat(action, 'unavailable', 'Selected action is not registered.');
    if (!preparationAction) {
      const validate = ajv.compile(action.inputSchema);
      requireThat(validate(body.input), 'invalid', 'Action input does not match its component schema.', { fields: validate.errors ?? [] });
    }
    const all = (await this.names(await this.directory())).filter(n => n.endsWith('.json'));
    requireThat(all.length < this.limits.maxOperations, 'limit', 'Application operation retention is full; existing identities are retained.', { limit: 'maxOperations', maximum: this.limits.maxOperations });
    const directory = await this.directory();
    const runs = await Promise.all(all.map(f => this.read(path.join(directory, f))));
    const candidates = runs.filter(r => this.needsReconciliation(r));
    let active = 0;
    let ensuredHost = false;
    for (const run of candidates) {
      let observed = await this.bridge.call(this.project.root, 'lookup', run.core.caller, run.core.requestId, ['--record']);
      // After a clean service restart, no Host answers until an authorized submit starts one.
      // Start the owned Host to reconcile Core's durable terminal records before rejecting on budget.
      if (observed.exitCode === 3 && !ensuredHost && candidates.length >= this.limits.maxConcurrentActions) {
        ensuredHost = true;
        try {
          await this.bridge.ensureOwnedHost(this.project.root);
          observed = await this.bridge.call(this.project.root, 'lookup', run.core.caller, run.core.requestId, ['--record']);
        } catch { /* Stale crashed-Host socket or unavailable Core leaves candidate counted as active. */ }
      }
      if (observed.exitCode === 0 && observed.reply?.ok) {
        const before = run.execution, beforeTerminal = Boolean(run.native?.terminal), beforeDelivery = run.delivery;
        this.apply(run, observed, false);
        if (run.delivery !== 'answered') run.delivery = 'answered';
        if (run.execution !== before || Boolean(run.native?.terminal) !== beforeTerminal || run.delivery !== beforeDelivery)
          await this.persist(run, 'operation.observed');
        if (!run.native?.terminal) active++;
      } else {
        active++;
      }
    }
    requireThat(active < this.limits.maxConcurrentActions, 'limit', 'Concurrent action budget reached; no new operation was accepted.', { limit: 'maxConcurrentActions', maximum: this.limits.maxConcurrentActions });
    const provider = this.owners.assembly.need('requirements');
    const requirements = preparationAction ? body.requirements : body.input.requirements;
    const checks = await provider.checkRequirements(this.project.root, requirements, this.bridge.rscript);
    requireThat(preparationAction || checks.status === 'present', 'condition', 'Selected action dependencies are missing or unknown.', { check: checks, continuation: 'Check and explicitly prepare this action in this project.' });
    const core = { caller: 'rho:' + digest(principal.id + ':' + this.project.id).slice(0, 48), requestId: this.key(principal, body.operationId) };
    const plan = preparationAction ? await provider.preparation(this.project.root, requirements, this.bridge.rscript) : await this.owners.assembly.need('r').planExecution(this.project.root, body.input, core.requestId, checks.environment, this.owners.need('files'), this.owners.documents, this.owners.assembly.config.r);
    requireThat(Buffer.byteLength(plan.code) <= this.limits.maxCodeBytes, 'limit', 'Script snapshot exceeds the selected code byte limit.', { limit: 'maxCodeBytes', maximum: this.limits.maxCodeBytes });
    const run: Operation = { operationId: body.operationId, principal: principal.id, projectId: this.project.id, requestDigest, request, action: preparationAction ? 'requirements.prepare:' + action.id : action.id, actionVersion: action.version, acceptedAt: now(), core, delivery: 'not-sent', execution: 'unobserved', native: null, integrity: { state: 'unchecked' }, domain: { state: 'unchecked' }, interpretation: { state: 'absent' }, plan, checks, ...(body.repairOf ? { repairOf: body.repairOf } : {}) };
    await this.persist(run, 'operation.accepted'); // Durable service acknowledgement precedes ANY Core submit.
    return this.deliver(run, true);
  }
  private async deliver(run: Operation, mayStartHost: boolean) {
    if (mayStartHost) await this.bridge.ensureOwnedHost(this.project.root);
    else {
      const cap = await this.bridge.capability(this.project.root);
      requireThat(cap.exitCode === 0, 'condition', 'Original operation remains retained. Retry requires an available Host; observation cannot recover it.', { cli: cap });
    }
    // Persist uncertainty BEFORE sending. A crash at either side of the CLI
    // boundary can only lead to lookup/retry of these exact bytes and identity.
    // This is an internal write-ahead intent. Only the reply reports delivery.
    run.delivery = 'sending'; await this.persist(run, null);
    const result = await this.bridge.call(this.project.root, 'submit', run.core.caller, run.core.requestId, ['--executor', 'r', '--workdir', '.', '--code-file', '-', '--', ...run.plan.args], run.plan.code);
    this.apply(run, result, true); await this.persist(run, 'operation.delivery'); return run;
  }
  private apply(run: Operation, result: CliResult, submission: boolean) {
    const confirmedTerminal = ['completed', 'failed'].includes(run.execution) || Boolean(run.native?.status?.Finished);
    run.lastCli = result;
    if (submission) run.delivery = result.exitCode === 0 || result.exitCode === 1 ? 'answered' : result.exitCode === 3 || result.exitCode === 2 ? 'not-delivered' : 'unknown';
    if (result.exitCode === 0 && result.reply.ok) {
      const view = result.reply.value.run ?? result.reply.value;
      run.native = view;
      const status = view.status;
      if (status?.Finished) run.execution = status.Finished.exit?.Code === 0 ? 'completed' : 'failed';
      else if (status?.Detached || status?.Gone) run.execution = 'unknown';
      else run.execution = view.terminal ? 'unknown' : 'active';
    } else if ([3, 4].includes(result.exitCode) && !confirmedTerminal && submission) {
      run.execution = 'unknown';
    }
    // Native errors and offline Host reads never downgrade confirmed terminal facts or discard prior evidence.
  }
  async retry(principal: Principal, operationId: string) {
    const run = await this.lookup(principal, operationId);
    if (run.delivery === 'answered') return run;
    return this.deliver(run, run.delivery === 'not-sent');
  }
  async observe(principal: Principal, operationId: string) {
    const run = await this.lookupRaw(principal, operationId, true);
    const result = await this.bridge.call(this.project.root, 'lookup', run.core.caller, run.core.requestId, ['--record']);
    const confirmedTerminal = ['completed', 'failed'].includes(run.execution) || Boolean(run.native?.status?.Finished);
    // While no Host answers, stored facts remain untouched: confirmed terminal outcomes stay
    // completed/failed, and non-terminal runs report execution: "unknown" transiently.
    if ([3, 4].includes(result.exitCode)) {
      return confirmedTerminal ? { ...run, lastCli: result } : { ...run, lastCli: result, execution: 'unknown' };
    }
    const before = { ...run };
    this.apply(run, result, false);
    if (result.exitCode === 0 && result.reply?.ok && run.delivery !== 'answered') run.delivery = 'answered';
    if (run.action.startsWith('requirements.prepare:') && run.execution === 'completed' && run.plan.source.requirements && this.owners.assembly.optional('requirements')) run.checks = await this.owners.assembly.need('requirements').checkRequirements(this.project.root, run.plan.source.requirements, this.bridge.rscript);
    if (!isDeepStrictEqual(before, run)) await this.persist(run, 'operation.observed');
    return run;
  }
  // An Agent cancels what it submitted. A person's tab whose pairing includes this project
  // may stop any of its runs; the submitter stays the
  // submitter and the request names who asked.
  async cancel(principal: Principal, operationId: string) {
    const run = principal.kind === 'browser' ? await this.findRaw(operationId) : await this.lookupRaw(principal, operationId, false);
    const result = await this.bridge.call(this.project.root, 'cancel', run.core.caller, run.core.requestId);
    run.cancellation = { requestedAt: now(), requestedBy: principal.id, cli: result, confirmation: 'Observe the original native status; request acknowledgement is not confirmed stop.' };
    const confirmedTerminal = ['completed', 'failed'].includes(run.execution) || Boolean(run.native?.status?.Finished);
    if ([3, 4].includes(result.exitCode)) {
      await this.persist(run, 'operation.cancel-requested');
      return confirmedTerminal ? { ...run, lastCli: result } : { ...run, lastCli: result, execution: 'unknown' };
    }
    this.apply(run, result, false); await this.persist(run, 'operation.cancel-requested'); return run;
  }
  async output(principal: Principal, operationId: string, stream: string, offset: number, maxBytes = 65536) {
    requireThat(maxBytes <= this.limits.maxLogPageBytes, 'limit', 'Log page exceeds the retained read budget.', { limit: 'maxLogPageBytes', maximum: this.limits.maxLogPageBytes });
    const run = await this.lookup(principal, operationId, true);
    return this.bridge.call(this.project.root, 'read', run.core.caller, run.core.requestId, ['--stream', stream, '--offset', String(offset), '--max-bytes', String(maxBytes)]);
  }
  async artifacts(principal: Principal, operationId: string) {
    const original = await this.lookupRaw(principal, operationId, true);
    const run = await this.reconcile(original);
    // A listing must not register a replacement under the identity of checked bytes.
    if (run.integrity.state === 'verified' && Array.isArray(run.plan.source.artifacts)) {
      const files = this.owners.need('files');
      const checked = await checkedOutputs(this.project.root, run, files.limits.maxReadBytes);
      const { resources, observationIssues } = await files.observeCatalog(r => !r.provenance.restoredFrom &&
        r.provenance.operationId === run.operationId && r.provenance.core?.requestId === run.core.requestId);
      const missing = run.plan.source.artifacts.filter((d: { path: string }) =>
        !resources.some(r => r.path === path.posix.join(run.plan.output!, d.path))).map((d: { path: string }) => d.path);
      const integrity = !checked || missing.length
        ? { ...run.integrity, state: 'incomplete', historicalState: 'verified', binding: checked ? 'conflict' : 'unknown', missing }
        : run.integrity;
      return { resources: resources.map(publicResource), integrity, domain: run.domain,
        ...(observationIssues ? { observationIssues } : {}) };
    }
    const facts = await this.owners.assembly.need('files').collectArtifacts(this.project.root, this.project.id, run, this.owners.need('files'));
    // Reconciliation can project an unavailable Host as unknown. Keep the
    // original receipt and its version, and persist only changed artifact facts.
    const before = canonical([original.integrity, original.domain]);
    if (original.integrity.state !== 'verified') original.integrity = facts.integrity;
    if (original.domain.state === 'unchecked') original.domain = facts.domain;
    if (before !== canonical([original.integrity, original.domain])) await this.persist(original, 'operation.observed');
    return facts;
  }
  async check(principal: Principal, operationId: string) {
    const run = await this.lookup(principal, operationId, true);
    const files = this.owners.need('files');
    const observe = run.execution === 'completed' && (!run.evidence || run.evidence.report === 'unknown');
    let page: unknown;
    if (observe && principal.methods.includes('action.output') && run.native?.stdout?.retained_bytes > 0 &&
        run.native.stdout.observed_bytes <= this.limits.maxLogPageBytes) {
      const result = await this.bridge.call(this.project.root, 'read', run.core.caller, run.core.requestId,
        ['--stream', 'stdout', '--offset', '0', '--max-bytes', String(this.limits.maxLogPageBytes)]).catch(() => null);
      if (result?.exitCode === 0 && result.reply?.ok) page = result.reply.value;
    }
    const inputs = observe ? await files.list() : [];
    const file = await this.file({ id: run.principal } as Principal, run.operationId);
    // The service holds its project writer and restore barrier throughout this check.
    // Files serializes catalog changes until this single operation replacement returns.
    let committed = run;
    await this.owners.assembly.need('files').verifyArtifacts(this.project.root, run, files, async batch => {
      const latest = await this.read(file);
      const before = JSON.stringify(latest);
      const concurrentCheck = !run.binding && latest.binding && latest.integrity?.state === 'verified' &&
        latest.integrity.manifestDigest === batch.manifestDigest && committedOutputs(latest);
      requireThat(latest.projectId === this.project.id && latest.principal === run.principal &&
        latest.operationId === run.operationId && latest.requestDigest === run.requestDigest &&
        canonical(latest.core) === canonical(run.core) && canonical(latest.plan) === canonical(run.plan) &&
        (concurrentCheck || (latest.binding?.digest === run.binding?.digest && canonical(latest.integrity) === canonical(run.integrity))),
        'condition', 'The retained operation changed during verification.');
      const previous = committedOutputs(latest);
      requireThat((!latest.binding || previous) && (!previous || canonical(previous) === canonical(batch.outputs)),
        'condition', 'The inventory differs from the original output binding.');
      if (latest.integrity.state !== 'verified') latest.integrity = batch.integrity;
      latest.binding ??= bindArtifacts(latest, batch);
      if (latest.domain.state === 'unchecked') latest.domain = batch.domain;
      if (observe && (!latest.evidence || latest.evidence.report === 'unknown')) {
        const evidence = runEvidence(latest, batch.outputs, page, inputs);
        if (evidence && (!latest.evidence || evidence.report !== 'unknown' || evidence.observation)) latest.evidence = evidence;
      }
      if (JSON.stringify(latest) !== before) {
        try { await this.persist(latest, 'operation.observed'); }
        catch (error) {
          // A directory flush or reply can fail after rename. Check the exact record
          // under the same identity and retry the flush before acknowledging it.
          if (this.records) throw error;
          const saved = await this.read(file, null);
          if (JSON.stringify(saved) !== JSON.stringify(latest)) throw error;
          if (process.platform !== 'win32') {
            const dir = await fs.open(path.dirname(file), 'r');
            try { await dir.sync(); } finally { await dir.close(); }
          }
        }
      }
      committed = latest;
    });
    const binding = committed.binding!;
    return { resources: binding.entries.map(entry => publicResource({ ...entry, provenance: binding.provenance })),
      integrity: committed.integrity, domain: committed.domain };
  }
}
