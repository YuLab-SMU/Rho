import { walkProjectFiles } from './project-walk.js';
import { catalogDigest, changedParts, onlyReadActivity } from './snapshot-refresh.js';
import { recoverableProjects } from './project-format.js';
import { Shutdown } from './shutdown.js';
import { Extensions, extensionLimits } from './extensions.js';
import { extensionManagement } from './extension-contract.js';
import { EvidenceExporter, evidenceExportLimits } from './evidence-export.js';
import { CaptureError } from './capture/index.js';
import { VisualLensService } from './visual/index.js';
import { Discovery, applicationEffects, preseedProjectContracts } from './discovery.js';
import { readOpenAnnotationSummaries } from '@rho-workspace/plugin-annotations';
import * as http from 'node:http';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Ajv } from 'ajv';
import { atomicJson, canonical, confined, digest, Fault, now, publicResource, readJson, requireThat, stateDirectory } from '@rho-workspace/plugin-contracts';
import { Plugins, selectedPluginVersions, type PluginConfig } from './plugins.js';
import { protocol, operations } from './protocol.js';
import { describeProtocol } from './protocol-discovery.js';
import { CoreBridge } from './bridge.js';
import { State, type Principal, type Project } from './state.js';
import { Requests, publicOperation, requestLimits, type Operation } from './requests.js';
import { Workspace, workspaceLimits } from './workspace.js';
import { listRestoreJournals, type RestoreJournalRecord } from './restore-guard.js';
import { ProjectWriteBarrier } from './project-write-barrier.js';
import { handleProjectDoctor, handleProjectEntries, handleProjectOpenFile } from './routes/project-inspection.js';
import { handleNoteBranches, noteBranchLimits } from './routes/note-branches.js';
import { handleNotesAppend } from './routes/notes-append.js';
import { handleWorkspaceRestore } from './routes/workspace-restore.js';
import { handleCaptureExport } from './routes/capture-export.js';
import { agentAccess, isLegacyDefault } from './agent-access.js';
import { handleRuntimeDispatch } from './routes/runtime-dispatch.js';
import { Interactions, interactionLimits } from './interactions.js';
import { TaskMap, taskMapLimits } from './task-map.js';
import { analysisRunSkillDeclaration, Capabilities, workGraphSkill } from './capabilities.js';
import { captureSkill } from './capture-skill.js';
import { studioLayoutSkill } from './studio-layout-skill.js';
import { skillFileName } from './skill-registry.js';
import { BrowserAccess, browserLimits, localBrowserId, localBrowserPrincipal } from './browser-access.js';
import { addToAgent, connectionInstructions, connectLimits, mcpCommand, mcpName, outsideLabel, type OutsideAgent } from './agent-connect.js';
import { NativeFolderPicker, nativeFolderLimits } from './native-folders.js';
import { homedir } from 'node:os';
import { serveWeb, servePageFrame, pageFramePath, extensionFramePath, webRoot, installedWebEntries } from './web-assets.js';
import { Presentation, presentationWitnessLimits, visibilityLimits } from './presentation.js';
import { presentationSchemas } from './presentation-contracts.js';
import { isNativeTime } from './native-time.js';
import { readOperation, type OperationRequest } from './operation-request.js';
import { explainSchema, isRhoMethod } from './contract-runtime.js';
import type { RhoMethod, RhoOutput } from './contracts/contract.generated.js';
import { TaskRouting } from './task-routing.js';
import { seedExampleProject, type ExampleSeed } from './example-project.js';
import { exitWords, stopState } from './execution-facts.js';
import { exportRun } from './run-export.js';
import type { nativeActivityLimits, agentDeliveryLimits, RunContext } from '@rho-workspace/plugin-agent';
import { ownerContracts } from './contracts/owners.generated.js';
import { Conversations, conversationLimits, packExternalContinuation, type ConversationConfig } from './conversations.js';
import { captureUiContext } from './ui-context.js';
import { fileURLToPath } from 'node:url';
import { describeLimits } from './file-describer.js';
import { externalSessionId } from '@rho-workspace/plugin-agent/external-session';
import { sessionProducer } from './session-identity.js';
import { projectWork } from './project-work.js';
import { describeProjectPaths } from './project-paths.js';
import { WorkLayersService, readColdManagedOperations } from './graph/service.js';
import { createProjectGraphPorts } from './graph/ports.js';
import { RuntimeHosts } from './runtime-hosts.js';
import { checkServiceBuildFreshness, processBuildStamp } from './build-stamp.js';
import { foundationPathsForState, type FoundationProcessRecord } from './foundation.js';
import { inspectRhoProcesses, isEphemeralStatePath, pruneRhoProcesses, stopRhoProcessByPid } from './processes.js';
import { spawn } from 'node:child_process';
export interface ServiceProcessRegistry {
  register(record: Omit<FoundationProcessRecord, 'owner' | 'startedAt'> & Partial<Pick<FoundationProcessRecord, 'owner' | 'startedAt'>>): Promise<unknown>;
  unregister(pid: number): Promise<unknown>;
}
export interface FeedbackTransport { accept(envelope: any): Promise<any>; lookup(envelope: any): Promise<any> }
export interface NativeAdapterRegistration {
  projectId: string; taskId: string; registrationId: string; principal: string; adapterPrincipal: string;
  externalSessionId: string; transportCapabilities: Record<string, unknown>;
  proof: { kind: 'claude-code-init'; sessionId: string; clientVersion: string };
}
export const serviceLimits = { maxRequestBytes: 1024 * 1024, maxEventBytes: 65536, eventRetention: 256, maxSubscriptions: 8, maxQueue: 32, maxContexts: 128, maxBindings: 64, maxActivities: 256, maxContextBytes: 1024 * 1024, maxRetainedMetadataBytes: 32 * 1024 * 1024 };
// Removing a project: how long its stopped work may take to end before the removal is refused and
// the project stays listed (stopWaitMs), how many removed projects are remembered to be listed
// again as they were, the oldest forgotten first (kept), and how many of the person's newest
// commands are read to find the running ones (commandsRead).
export const projectRemovalLimits = { stopWaitMs: 15000, kept: 64, commandsRead: 200 };
export interface ServiceConfig extends Partial<typeof serviceLimits>, Partial<typeof requestLimits>, PluginConfig { keepSessions?: boolean; ephemeralState?: boolean; processRegistry?: ServiceProcessRegistry; projectRemoval?: Partial<typeof projectRemovalLimits>; root: string; stateDir: string; extensions?: Partial<typeof extensionLimits>; coreBinary?: string; rscript: string; python?: string; terminalShell?: string; ssh?: string; hoploom?: string; serverctl?: string; port?: number; nativeFolders?: Partial<typeof nativeFolderLimits>; workspace?: Partial<typeof workspaceLimits>; interactions?: Partial<typeof interactionLimits>; taskMap?: Partial<typeof taskMapLimits>; noteBranches?: Partial<typeof noteBranchLimits>; executionSupport?: Partial<typeof import('./graph/execution.js').executionLimits>; browser?: Partial<typeof browserLimits>; webRoot?: string; example?: boolean; agentNativeActivity?: Partial<typeof nativeActivityLimits>; presentationWitness?: Partial<typeof presentationWitnessLimits>; visibility?: Partial<typeof visibilityLimits>; agentDelivery?: Partial<typeof agentDeliveryLimits>; deliveryTransportTimeoutMs?: number; claude?: string; agentBackend?: ConversationConfig['backend']; claudeAcp?: ConversationConfig['claudeAcp']; acpCommand?: ConversationConfig['acpCommand']; codex?: string; codexAcp?: ConversationConfig['codexAcp']; conversations?: Partial<typeof conversationLimits>; describe?: Partial<typeof describeLimits>; modelsDev?: { url?: string; maxBytes?: number; timeoutMs?: number; refreshMs?: number; retryMs?: number }; evidence?: Partial<typeof evidenceExportLimits>; connect?: Partial<typeof connectLimits> }
const ajv = new Ajv({ allErrors: true, strict: false, allowUnionTypes: true });
// The same timestamp check every published contract uses; an unknown format would be skipped silently.
ajv.addFormat('date-time', { type: 'string', validate: isNativeTime });

// One run's output reports three different facts, and they are never merged:
//   declared  the paths the request's own plan asked the producer to write;
//   present   whether that path holds a regular file right now (one bounded stat);
//   verified  what artifact.check recorded after comparing bytes with the
//             completion inventory the producer wrote.
// A failed run can leave every declared file on disk and still have produced
// nothing anyone verified, so a reader has to be able to see all three.
const authorKind = (principal: string) => principal.startsWith('agent:') ? 'Agent' : principal === 'operator' ? 'Operator' : principal.startsWith('browser:') ? 'Person' : principal;
// A stop is a request until Core reports the process ended; acceptance is not a stop.
function stopFacts(run: Operation) {
  if (!run.cancellation?.requestedAt) return null;
  const status = run.native?.status ?? {};
  return { requestedAt: String(run.cancellation.requestedAt), by: authorKind(String(run.cancellation.requestedBy ?? run.principal)), state: stopState(status, run.native?.cancel, run.execution !== 'unknown'), exit: exitWords(status.Finished?.exit) };
}
async function runFacts(project: Project, run: Operation) {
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
function lifetime(run: { native?: unknown }) {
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
export const runContextLimits = { errorExcerptBytes: 8192 };
// The methods one layered Agent grant may hold. The Agent pages through them (20 a page, at
// most 64 KiB), so this bounds the grant rather than the Agent's context. A default business
// grant that would exceed it is refused, never silently cut.
export const layeredGrantLimits = { maxMethods: 128 };
async function runContext(project: Project, requests: Requests, principal: Principal, operationId: string): Promise<RunContext> {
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
const validators = Object.fromEntries(Object.entries(operations).map(([k, v]) => [k, ajv.compile<any>(v)]));
// Filesystem and platform refusals say what to change; anything else keeps the
// conservative "inspect its state" wording, because the effect is genuinely unknown.
function explainFailure(e: any): [string, string, Record<string, unknown>] {
  const code = e?.code as string | undefined, target = e?.path as string | undefined;
  const where = target ? ` ${target}` : '';
  switch (code) {
    case 'CSV_RECORD_INCONSISTENT_FIELDS_LENGTH':
    case 'CSV_RECORD_INCONSISTENT_COLUMNS':
      return ['invalid', 'Rows have different numbers of fields. Open Text to inspect the separators and quotes.', { code }];
    case 'CSV_QUOTE_NOT_CLOSED':
    case 'CSV_INVALID_CLOSING_QUOTE':
    case 'INVALID_OPENING_QUOTE':
      return ['invalid', 'The table has inconsistent quoting. Open Text to inspect the original lines.', { code }];
    case 'ENOENT': return ['not_found', `Nothing exists at${where || ' the requested path'}.`, { code, path: target }];
    case 'EACCES':
    case 'EPERM': return ['scope', `Rho may not write${where}. Check the folder's permissions, or run Rho outside a restricting sandbox.`, { code, path: target, remedy: 'Grant the process write access to that folder, or select a folder it already owns.' }];
    case 'ENOSPC': return ['limit', 'The disk has no space left for this write.', { code, limit: 'disk' }];
    case 'EROFS': return ['scope', `The volume holding${where} is read-only.`, { code, path: target }];
    case 'EMFILE':
    case 'ENFILE': return ['limit', 'Too many files are open for this process.', { code }];
    default: return ['storage', 'The operation could not be confirmed; retain the original identity and inspect its state.', { code }];
  }
}
// `x-rho-client: name/version`, each part URI-encoded: the MCP client's own name for itself.
// Printable text only, bounded; anything else is ignored rather than shown.
function clientOf(header: string | string[] | undefined) {
  if (typeof header !== 'string' || header.length > 300) return null;
  try {
    const [name, version] = header.split('/').map(decodeURIComponent);
    const ok = (value: string | undefined, max: number) => value !== undefined && value.length > 0 && value.length <= max && /^[\x20-\x7e]+$/.test(value);
    return ok(name, 128) ? { name, ...(ok(version, 64) ? { version } : {}) } : null;
  } catch { return null; }
}
const extraReadOnlyMethods = new Set([
  'project.list', 'project.doctor', 'project.runs', 'project.work.read', 'project.graph.read',
  'document.read', 'document.history', 'document.change.read',
  'resource.list', 'resource.read', 'data.page', 'data.plot',
  'media.describe', 'object.read', 'figure.read',
  'annotation.list', 'annotation.read', 'context.read',
  'agent.activity.read', 'agent.activity.outputs', 'agent.sessions.list', 'agent.sessions.read', 'agent.skills.list', 'agent.skills.read',
  'binding.list', 'binding.activity', 'feedback.read', 'feedback.status',
  'view.observations.read', 'visual.session.sync', 'capability.index', 'capability.resolve',
  'requirements.check', 'conversation.list', 'conversation.read', 'conversation.settings.read', 'conversation.settings.check',
  'console.list', 'console.events', 'console.output', 'console.terminal.list', 'console.terminal.read', 'console.terminal.screen',
  'kernel.read', 'kernel.events', 'kernel.inspect', 'kernel.complete', 'kernel.plot', 'kernel.places', 'kernel.place.check', 'kernel.session.resources', 'kernel.place.list', 'kernel.servers', 'kernel.server.skill',
  'skills.list', 'skills.read',
]);
const isReadOnlyApiMethod = (method: string) => applicationEffects[method] === 'read' || extraReadOnlyMethods.has(method);
export class RhoService {
  extensions: Extensions; plugins: Plugins; state: State; bridge: CoreBridge; url = ''; adminToken = ''; server: http.Server;
  // What the start did about the project Rho ships, if anything.
  example: ExampleSeed | null = null;
  private barrier = new ProjectWriteBarrier();
  private tornRestores = new Map<string, RestoreJournalRecord>();
  private subscribers = new Set<{ delta: boolean; projectId: string; principal: string; tokenHash: string; response: http.ServerResponse }>();
  browser: BrowserAccess;
  folderPicker: NativeFolderPicker;
  private pickingFolder = false;
  private nativeAdapters = new Map<string, NativeAdapterRegistration>();
  private closing = false;
  private closed = false;
  private feedbackTransports = new Map<string, FeedbackTransport>();
  // Conversations the local person starts here; Rho holds their input and runs Claude Code.
  conversations: Conversations;
  private hosts: RuntimeHosts;
  workGraph = new WorkLayersService({ onFilesChanged: projectId => this.filesChanged(projectId) });
  private filesChanged(projectId: string) {
    if (this.closing || ![...this.subscribers].some(s => s.projectId === projectId)) return;
    void this.serial(projectId, async () => {
      const project = this.state.projects.find(p => p.id === projectId);
      if (project && !this.closing && !this.tornRestores.has(projectId)) {
        this.barrier.assertWritable(projectId);
        await this.emit(project, 'project.files.changed', projectId);
      }
    }).catch(() => { /* Best effort invalidation. The next observation still reconciles. */ });
  }
  visualLens = new VisualLensService();
  private feedback(project: Project, owners = this.plugins.project(project.root, project.id)) {
    const agent = owners.need('agent');
    return new (this.plugins.need('agent').FeedbackDelivery)(project.root, project.id, { agent, annotations: owners.annotations, binding: async (id: string) => (await readJson<any[]>(path.join(await this.dataDir(project), 'bindings.json'), [])).find(b => b.id === id) }, this.config.agentDelivery);
  }
  async configureFeedback(projectId: string, options: { draftPath?: string; relatedDocumentId?: string | null } = {}) {
    const project = await this.state.project(projectId, this.state.principals.find(p => p.id === 'operator')!);
    return this.serial(projectId, async () => {
      requireThat(await new Capabilities(this.plugins, project).isAvailable('feedback.submit'), 'unavailable', 'Select the feedback owners before enabling this entry.');
      const routing = new TaskRouting(project), delivery = this.feedback(project), owners = this.plugins.project(project.root, project.id);
      requireThat(await routing.read(), 'condition', 'Assign the original task first.');
      const draftPath = options.draftPath ?? 'feedback.md';
      requireThat(!draftPath.split(/[\\/]/).some(part => ['.rho', '.git'].includes(part)), 'scope', 'Feedback drafts use an ordinary project document.');
      const draft = await owners.need('documents').open(draftPath, 'operator');
      const relatedDocumentId = options.relatedDocumentId ?? null;
      if (relatedDocumentId) await owners.need('documents').read(relatedDocumentId);
      if (await routing.feedbackInitialized()) await delivery.state();
      else await delivery.initialize();
      await routing.markFeedbackInitialized({ draftDocumentId: draft.id, relatedDocumentId });
      return { taskId: (await routing.read()).taskId, profile: 'rho.feedback/1' };
    });
  }
  // Trusted embedding port. It supplies transport effects only; the owner still
  // persists/checks the original intent before accept and only looks up retries.
  selectFeedbackTransport(projectId: string, registrationId: string, transport: FeedbackTransport) {
    const adapter = this.nativeAdapters.get(projectId + ':' + registrationId);
    requireThat(adapter?.transportCapabilities.inboxLookup === true, 'condition', 'Select a registered feedback-capable native adapter.');
    this.feedbackTransports.set(projectId + ':' + registrationId, transport);
  }
  private async feedbackProject(projectId: string) {
    const project = await this.state.project(projectId, this.state.principals.find(p => p.id === 'operator')!);
    requireThat(await new TaskRouting(project).feedbackInitialized(), 'unavailable', 'This task has no selected feedback entry.');
    requireThat(await new Capabilities(this.plugins, project).isAvailable('feedback.read'), 'unavailable', 'Original feedback owners are unavailable.');
    return project;
  }
  async acceptFeedback(envelope: any) {
    requireThat(ajv.validate<any>((ownerContracts.selected['agent-feedback'].feedbackSchemas as Record<string, any>).DeliveryEnvelope, envelope), 'invalid', 'Malformed original delivery envelope.');
    const project = await this.feedbackProject(envelope.projectId);
    return this.serial(project.id, async () => { const receipt = await this.feedback(project).accept(envelope); await this.emit(project, 'feedback.changed', envelope.deliveryId); return receipt; });
  }
  async lookupFeedback(envelope: any) {
    const input = Object.fromEntries(['projectId', 'taskId', 'deliveryId', 'requestDigest', 'targetBindingId', 'externalSessionId'].map(k => [k, envelope[k]]));
    requireThat(ajv.validate<any>((ownerContracts.selected['agent-feedback'].feedbackSchemas as Record<string, any>).InboxLookupInput, input), 'invalid', 'Malformed original inbox lookup.');
    const project = await this.feedbackProject(input.projectId);
    return this.serial(project.id, () => this.feedback(project).lookup(input));
  }
  async stepFeedback(projectId: string, submissionId: string) {
    const project = await this.feedbackProject(projectId);
    const retained = await this.feedback(project).state(), original = retained.records.find((r: any) => r.submission.submissionId === submissionId)?.submission.delivery;
    requireThat(original, 'condition', 'Original feedback has no complete delivery envelope.');
    const registered = this.nativeAdapters.get(projectId + ':' + original.adapterRegistrationId);
    if (!registered || registered.externalSessionId !== original.externalSessionId) return { action: 'blocked', state: 'unknown', reason: 'original-adapter-unavailable' };
    const prepared = await this.serial(projectId, async () => this.feedback(project).prepareAttempt(submissionId, await new TaskRouting(project).read()));
    const adapter = this.nativeAdapters.get(projectId + ':' + prepared.envelope.adapterRegistrationId);
    if (!adapter || adapter.externalSessionId !== prepared.envelope.externalSessionId) return { action: prepared.action, state: 'unknown', reason: 'original-adapter-unavailable' };
    const transport = this.feedbackTransports.get(projectId + ':' + adapter.registrationId) ?? { accept: (e: any) => this.acceptFeedback(e), lookup: (e: any) => this.lookupFeedback(e) };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const effect = prepared.action === 'accept' ? transport.accept(prepared.envelope) : transport.lookup(prepared.envelope);
      const value = await Promise.race([effect, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Delivery transport observation timed out.')), this.config.deliveryTransportTimeoutMs ?? 5000); })]);
      const receipt = prepared.action === 'accept' ? value : value.state === 'retained' ? value.receipt : null;
      if (!receipt) return { action: prepared.action, state: 'unknown', reason: 'original-inbox-unavailable', absenceAuthorizesReplay: false };
      await this.serial(projectId, async () => { await this.feedback(project).acknowledge(prepared.envelope, receipt); await this.emit(project, 'feedback.changed', prepared.envelope.deliveryId); });
      return { action: prepared.action, state: 'accepted', receipt };
    } catch { return { action: prepared.action, state: 'unknown', reason: 'original-acceptance-response-unavailable', absenceAuthorizesReplay: false }; }
    finally { clearTimeout(timer); }
  }
  // Trusted control-plane selection, not a model-callable configuration tool.
  async configurePresentation(projectId: string, policy: any) {
    requireThat(ajv.validate(presentationSchemas.BasicPolicy, policy), 'invalid', 'Choose the complete selected basic presentation policy.');
    const project = await this.state.project(projectId, this.state.principals.find(p => p.id === 'operator')!);
    return this.serial(projectId, async () => {
      const owners = this.plugins.project(project.root, project.id), capabilities = new Capabilities(this.plugins, project);
      requireThat(await capabilities.isAvailable('data.page'), 'unavailable', 'Basic presentation needs the selected Tables owner.');
      const route = await new TaskRouting(project).read();
      const display = new Presentation(project, new Workspace(project, owners, this.config.workspace, {}, this.extensions), this.config.presentationWitness, this.config.visibility);
      if (!(await display.state()).policy) {
        const history = await new (this.plugins.need('agent').NativeActivity)(project.root, project.id, this.config.agentNativeActivity).read({ after: 0, cursor: null, limit: 1, maxBytes: 65536 });
        requireThat(history.cursor === 0, 'condition', 'Initial presentation setup must precede native observations; missing prior display state requires reconciliation, never resetting first facts.');
      }
      return display.configure(policy, route);
    });
  }
  // Trusted native-client integration only; not an HTTP/MCP operation. The
  // adapter registers after observing the actual CLI init/session identity.
  registerNativeAdapter(registration: NativeAdapterRegistration) {
    requireThat(registration.proof.kind === 'claude-code-init' && registration.proof.sessionId === registration.externalSessionId && /^2\.\d+\.\d+(?: \(Claude Code\))?$/.test(registration.proof.clientVersion), 'condition', 'Native session evidence does not match the selected integration.');
    requireThat(registration.principal !== registration.adapterPrincipal && this.state.projects.some(p => p.id === registration.projectId) && this.state.principals.some(p => p.id === registration.principal && p.projectId === registration.projectId) && this.state.principals.some(p => p.id === registration.adapterPrincipal && p.projectId === registration.projectId), 'scope', 'Native adapter needs a separate, provisioned project principal.');
    const key = registration.projectId + ':' + registration.registrationId, old = this.nativeAdapters.get(key);
    requireThat(!old || canonical(old) === canonical(registration), 'conflict', 'Native adapter registration cannot change its session or authority.');
    requireThat(old || this.nativeAdapters.size < (this.config.maxBindings ?? 64), 'limit', 'Native adapter registrations exceed maxBindings.');
    const supported = ['pull-tool-result', 'post-tool-boundary', 'queued-turn'].map(inputMode => ({ inputMode, inboxLookup: inputMode !== 'pull-tool-result', inboxDeduplication: inputMode === 'pull-tool-result' ? 'none' : 'retained-original-delivery', hookEmissionDeduplication: inputMode === 'pull-tool-result' ? 'none' : 'no-reemit-after-attempt', modelConsumptionAck: false, nativeExecutionDeduplication: false }));
    requireThat(supported.some(capabilities => canonical(capabilities) === canonical(registration.transportCapabilities)), 'unavailable', 'Native capability claims do not match a selected observation/feedback integration.');
    this.nativeAdapters.set(key, structuredClone(registration));
  }
  // Internal artifact-policy consumer, not a new public publication API. The
  // caller retains returned facts; Files remains the only resource registry.
  // Re-observing the original event uses the same declaration/resource identity.
  async observeNativeOutput(projectId: string, eventId: string) {
    const project = await this.state.project(projectId, this.state.principals.find(p => p.id === 'operator')!);
    return this.serial(projectId, () => this.observeNativeOutputLocked(project, eventId));
  }
  private async observeNativeOutputLocked(project: Project, eventId: string) {
      const projectId = project.id;
      const owners = this.plugins.project(project.root, project.id);
      owners.need('agent');
      const route = await new TaskRouting(project, this.config.capabilityLimits?.maxReceipts, this.config.maxRetainedMetadataBytes).read();
      requireThat(route, 'condition', 'Choose a native task before consuming its output.');
      const capabilities = new Capabilities(this.plugins, project), selected = await capabilities.state();
      requireThat(await capabilities.isAvailable('binding.activity', selected) && await capabilities.isAvailable('resource.register', selected) && await capabilities.isAvailable('data.page', selected), 'unavailable', 'Selected output owners are unavailable; activity remains retained.');
      const native = new (this.plugins.need('agent').NativeActivity)(project.root, project.id, this.config.agentNativeActivity);
      let cursor = null, record: any;
      do {
        const page = await native.read({ after: 0, cursor, limit: 100, maxBytes: 65536 });
        record = page.entries.find((x: any) => x.eventId === eventId); cursor = page.next;
      } while (!record && cursor);
      requireThat(record?.event.kind === 'artifact.ready' && route.participants.some((x: any) => x.bindingId === record.bindingId && x.role === 'business'), 'stale', 'Original artifact-ready observation is unavailable; do not rediscover or rerun its producer.');
      const output = record.event.output, facts: any = { source: { eventId, cursor: record.cursor, bindingId: record.bindingId, nativeToolUseId: record.event.nativeToolUseId }, registration: null, validation: { state: 'not-checked' }, resource: null };
      const display = new Presentation(project, new Workspace(project, owners, this.config.workspace, {}, this.extensions), this.config.presentationWitness, this.config.visibility);
      const sourceEvent = { adapterId: record.adapterId, adapterEpoch: record.adapterEpoch, sourceSeq: record.event.sourceSeq };
      const historical = output.policyRef !== route.policyRef;
      try {
        requireThat((!historical || await display.retainedSource(output.policyRef, sourceEvent)) && output.declaration.kind === 'table', 'condition', 'This output needs the selected policy or its retained original presentation transaction.');
        requireThat(!output.declaration.path.split(/[\\/]/).some((part: string) => ['.rho', '.git'].includes(part)), 'scope', 'Outputs must be outside internal state.');
        const previous = (await owners.need('files').list()).filter(x => x.path === output.declaration.path);
        requireThat(previous.every(x => x.version === output.expectedDigest), 'conflict', 'Use a new versioned path; preserve the previously registered output.');
        const operationId = 'registration:' + digest(canonical(output.declaration));
        const existing = previous.find(x => x.provenance.operationId === operationId && x.kind === output.declaration.kind && canonical(x.format) === canonical(output.declaration.format) && x.version === output.expectedDigest);
        requireThat(!historical || existing, 'stale', 'Historical observation may only read its original registered artifact.');
        const resource = existing ?? await owners.need('files').register(output.declaration.path, { operationId, registeredBy: 'operator' }, 'available', {}, output.declaration, output.expectedDigest);
        facts.registration = { id: resource.id, version: resource.version };
        const page = await owners.need('tables').page(facts.registration, 0, 1);
        facts.validation = { state: 'typed-ready', totalRows: page.total, columns: page.columns, entityKey: page.entityKey, namespace: page.namespace };
        facts.resource = facts.registration;
      } catch (e) {
        facts.validation = { state: 'rejected', error: { kind: e instanceof Fault ? e.kind : 'storage', message: e instanceof Fault ? e.message : 'Output observation could not be confirmed; retain source and previous artifacts.' } };
      }
      if (facts.resource) {
        const selectedPolicy = await display.policyFor(output.policyRef);
        if (selectedPolicy) {
          try {
            requireThat(canonical(selectedPolicy.candidateDeclaration) === canonical(output.declaration), 'condition', 'Output differs from the selected basic presentation policy.');
            const current = await new Workspace(project, owners, this.config.workspace, {}, this.extensions).read(route.compositionId).catch((e: any) => { if (e.code === 'ENOENT') return null; throw e; });
            facts.presentation = await display.ensureBasic({ projectId, taskId: route.taskId, sourceEvent, configurationId: selectedPolicy.policyId, policyRef: output.policyRef, candidate: facts.resource, expectedVersion: current?.version ?? 0 }, route);
            await this.emit(project, 'composition.changed', route.compositionId);
          } catch (e) {
            facts.presentation = { state: 'pending', error: { kind: e instanceof Fault ? e.kind : 'storage', message: e instanceof Fault ? e.message : 'Artifact ready; presentation could not be confirmed.' } };
            try { await display.pending({ resource: facts.resource, eventId }, facts.presentation.error); } catch { /* Preserve source/owner facts if presentation storage is exhausted. */ }
          }
        }
      }
      return facts;
  }
  constructor(public config: ServiceConfig) {
    for (const [key, value] of Object.entries({ ...serviceLimits, ...requestLimits, ...config.documents, ...config.resources, ...config.workspace, ...config.interactions, ...config.annotations, ...config.capabilityLimits, ...config.r, ...config.browser, ...config.nativeFolders, ...config.agentNativeActivity, ...config.agentDelivery, ...config.presentationWitness, ...config.visibility, ...config.conversations, ...config.describe, ...config })) {
      if (typeof value === 'number') requireThat(Number.isSafeInteger(value) && (key === 'port' ? value >= 0 && value <= 65535 : value > 0), 'invalid', 'Invalid service budget.', { field: key });
    }
    this.extensions = new Extensions(path.join(config.stateDir, 'plugins'), config.extensions);
    this.plugins = new Plugins(config);
    this.state = new State(config.root, config.stateDir);
    this.bridge = new CoreBridge(config.coreBinary, config.rscript, event => {
      if (!this.config.processRegistry) return;
      if (event.action === 'unregister') return void this.config.processRegistry.unregister(event.pid).catch(() => {});
      return void this.config.processRegistry.register({
        pid: event.pid,
        kind: 'helper',
        role: 'core-host',
        state: path.resolve(this.config.stateDir),
        projectRoot: path.resolve(event.projectRoot),
        socketPath: event.socketPath,
        command: this.config.coreBinary ?? 'rho-core',
        parentPid: process.pid,
        ephemeral: this.config.ephemeralState ?? isEphemeralStatePath(this.config.stateDir),
        startedAt: event.startedAt,
      }).catch(() => {});
    });
    this.browser = new BrowserAccess(this.state, config.browser);
    this.hosts = new RuntimeHosts(config, this.plugins, this.bridge, {
      emit: (project, type, subject, principalId) => this.emit(project, type, subject, principalId),
      serial: (key, execute) => this.serial(key, execute),
      isClosing: () => this.closing,
    });
    this.conversations = new Conversations({
      barrier: this.barrier,
      // The same project grant `rho --grant` gives, under this conversation's own principal.
      grant: async (project, conversation) => {
        const session = 'rho:' + conversation.id, file = path.join(this.state.directory, 'agent-' + digest(project.id + ':' + session) + '.json');
        await this.agentConnection(project.id, session, file, undefined, undefined, 'layered-business', { label: (conversation.client === 'codex' ? 'Codex' : conversation.client === 'acp' ? 'ACP agent' : 'Claude Code') + ' in Rho', conversationId: conversation.id });
        return { file, principal: 'agent:' + digest(project.id + ':' + session).slice(0, 32) };
      },
      directory: project => this.dataDir(project),
      notebook: () => this.plugins.availableIds().includes('kernel'),
      hasLiveBrowser: (projectId: string) => this.visualLens.sessions.latest(projectId).status.connected,
      // start/send already holds the service's project serializer while this
      // observation is frozen, before the conversation is recorded or launched.
      uiContext: (project, location, limits) => captureUiContext(project, location,
        id => new Workspace(project, this.plugins.project(project.root, project.id), this.config.workspace, {}, this.extensions).read(id), limits,
        this.plugins.optional('figures') ? (ref, selectionId, rows) => this.hosts.figuresFor(project).brief(ref, selectionId, rows) : undefined),
      context: async (project, id) => {
        const context = await this.plugins.project(project.root, project.id).need('agent').peekContext(id);
        requireThat(context.projectId === project.id, 'scope', 'The context belongs to another project.');
        return context;
      },
      capture: (project, file, maximum, count) => this.serial(project.id, async () => {
        const owners = this.plugins.project(project.root, project.id), files = owners.need('files');
        const snapshots: import('./evidence-capture.js').EvidenceSnapshot[] = []; let reason: string | undefined;
        const add = (resource: any, source: any) => { snapshots.push({ resource: { id: resource.id, version: resource.version }, kind: resource.kind, bytes: resource.bytes, observedAt: now(), source }); maximum -= resource.bytes; };
        try {
          const registry = await files.list();
          const known = [...registry].reverse().find(r => (r.path === file || r.provenance.originalPath === file) && r.kind === 'table');
          const captured = await files.capture(file, { maxBytes: maximum, describe: (data, relative) => {
            // A later version keeps the table's declared columns only while its header still
            // names them; a version with other columns is declared from its own header.
            const lexical = /\.(csv|tsv|tab)$/i.test(relative) && owners.tables ? this.plugins.need('tables').lexicalCsvDeclaration(data, relative) : null;
            const names = (format: any) => JSON.stringify((format?.columns ?? []).map((c: any) => c.name));
            if (known && owners.tables && (!lexical || names(known.format) === names(lexical.format))) return { path: relative, kind: 'table', format: known.format as any };
            if (lexical) return lexical;
            const mime: Record<string,string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', pdf: 'application/pdf' };
            const type = mime[relative.split('.').at(-1)!.toLowerCase()];
            return { path: relative, kind: type && owners.media ? 'media' : 'file', format: { mimeType: type ?? 'text/plain' } };
          } });
          add(captured, { kind: 'disk', path: file });
        } catch (error) { reason = error instanceof Fault ? error.message : 'The disk version could not be captured.'; }
        if (snapshots.length < count && owners.documents) {
          const document = (await owners.documents.summaries()).find(d => d.path === file);
          if (document) try {
            const snapshot = await owners.documents.snapshot(document.id, document.version);
            requireThat(Buffer.byteLength(snapshot.code) <= maximum, 'limit', 'The remaining turn snapshot budget cannot hold this buffer.');
            const captured = await files.captureBytes(Buffer.from(snapshot.code), { path: file, kind: 'file', format: { mimeType: 'text/plain' } }, snapshot.source, snapshot.sha256);
            add(captured, snapshot.source);
          } catch { reason = [reason, 'The buffer version could not be captured.'].filter(Boolean).join(' '); }
        }
        if (snapshots.length) await this.emit(project, 'resource.changed', snapshots[0].resource.id);
        return { snapshots, ...(reason ? { reason } : {}) };
      }),
      // Queued behind the project's own writes; it never waits for them, so a write that
      // started a conversation is not held up by its own notification.
      claudePlugins: async (project, options = {}) => {
        const bareSession = process.env.RHO_DISABLE_NOTES_INSTRUCTIONS === '1';
        const graphEnabled = process.env.RHO_DISABLE_WORK_GRAPH !== '1';
        const declared = bareSession ? { skills: [], hooks: [] } : this.plugins.claudeCode();
        // Keep UI-only Skills (capture, studio-layout) on-demand via SEP-2640 skills/list unless the
        // session explicitly carries active Studio uiContext; in bare ablation mode omit workflow skills.
        const rhoClaudeSkills = bareSession
          ? []
          : [
              ...(graphEnabled ? [workGraphSkill] : []),
              ...(options.hasUiContext ? [studioLayoutSkill] : []),
              ...(this.plugins.availableIds().includes('kernel') ? [analysisRunSkillDeclaration] : []),
            ].map(s => ({
              name: skillFileName(s.id),
              description: (s.intent ?? s.id).replace(/\s+/g, ' ').trim(),
              content: s.content,
            }));
        const seenNames = new Set(declared.skills.map(s => s.name));
        const skills = [...declared.skills, ...rhoClaudeSkills.filter(s => !seenNames.has(s.name))];
        const hooks = [...declared.hooks];
        const cliScript = fileURLToPath(new URL('./cli.js', import.meta.url));
        // Claude-ACP receives `<rho_work_state_digest>` as a trailing Turn-1 `user` prompt block in
        // `conversations.ts` rather than a `SessionStart` hook, because Claude Code emits `SessionStart`
        // `additionalContext` inside a `role: "system"` message that prefix-cached gateways hoist ahead
        // of `# Environment` and `tools` (~11.4k tokens), busting Turn-1 KV cache on every new session.
        // External `rho connect` users may still invoke `rho graph digest --hook-json` directly, or opt
        // in here with `RHO_CLAUDE_SESSION_START_HOOK=1`.
        if (graphEnabled && process.env.RHO_DISABLE_WORK_DIGEST !== '1' && process.env.RHO_CLAUDE_SESSION_START_HOOK === '1') {
          hooks.push({
            event: 'SessionStart',
            command: { file: process.execPath, args: [cliScript, 'graph', 'digest', '--project', project.root, '--hook-json'] },
            timeoutSeconds: 10,
          });
        }
        if (!bareSession && graphEnabled && process.env.RHO_DISABLE_STOP_CHECK !== '1') {
          hooks.push({
            event: 'Stop',
            command: { file: process.execPath, args: [cliScript, 'graph', 'stop-check', '--project', project.root, '--hook-json'] },
            timeoutSeconds: 10,
          });
        }
        if (!skills.length && !hooks.length) return [];
        const { writeClaudePlugin } = await import('@rho-workspace/plugin-agent/conversation');
        return [await writeClaudePlugin(path.join(this.state.directory, 'claude-plugins', project.id), { name: 'rho', version: selectedPluginVersions.agent, description: 'Skills and hooks of Rho and its selected plugins.', skills, hooks })];
      },
      preseedContracts: async (project, principalId) => {
        const principal = this.state.principals.find(p => p.id === principalId);
        if (!principal) return {};
        const openNotes = await readOpenAnnotationSummaries(project.root).catch(() => []);
        const hasBoundTableNote = openNotes.some(n => n.resource && n.anchorKind === 'table');
        const pendingOps = await readColdManagedOperations(project.root).catch(() => []);
        const hasAnyManagedOps = pendingOps.length > 0 || await fs.readdir(path.join(project.root, '.rho', 'rho', 'operations'))
          .then(list => list.some(n => n.endsWith('.json'))).catch(() => false);
        const targetMethods = [
          'visual.read',
          'notes.append',
          ...(this.plugins.availableIds().includes('kernel') ? ['kernel.run', 'kernel.read'] : []),
          ...(openNotes.length > 0 ? ['annotation.read', 'annotation.reply'] : []),
          ...((hasBoundTableNote || hasAnyManagedOps) && this.plugins.availableIds().includes('tables') ? ['data.page'] : []),
          ...(hasAnyManagedOps ? ['action.lookup', 'action.observe', 'resource.list'] : []),
        ];
        if (!targetMethods.length) return {};
        const routing = new TaskRouting(project, this.config.capabilityLimits?.maxReceipts, this.config.maxRetainedMetadataBytes);
        const route = await routing.read().catch(() => null);
        const bindings = await readJson<any[]>(path.join(await this.dataDir(project), 'bindings.json'), []).catch(() => []);
        return preseedProjectContracts(
          new Discovery(this.plugins, project, principal, route, bindings),
          this.state.directory,
          targetMethods,
        );
      },
      workDigest: async (project, preseededContracts) => {
        const res = await this.workGraph.digest(project, undefined, this.graphPorts(project), preseededContracts);
        const hasPathContext = Boolean(project.workspace) || (project.sources ?? []).some(s => s.root !== project.root);
        return (res.hasPriorWork || hasPathContext || res.observationIssues?.length) ? res.digest : '';
      },
      delta: (project, change) => this.sendDelta(project, change),
      changed: async (project, conversationId, textOnly) => { void this.serial(project.id, () => this.emit(project, 'conversation.changed', conversationId, localBrowserId, textOnly)).catch(() => {}); },
      turnSettled: async (project) => { await this.workGraph.syncProject(project, this.graphPorts(project)).catch(() => {}); },
      nativeSession: async (project, producer, sessionId) => (await import('@rho-workspace/plugin-agent/native-sessions')).nativeSession(project.root, producer, sessionId),
      // The person's own Claude Code when one is named, with no tools and in an empty folder of
      // Rho's state, so it reads only what it is given and loads no project instructions. What
      // a call cost comes from Claude Code when it knows the model's price, else from models.dev.
      ...config.claude ? {
        modelFacts: (model: string) => this.modelFacts(model),
        describe: async (_project: unknown, request: import('./conversations.js').DescribeRequest) => {
          const { describeFile } = await import('@rho-workspace/plugin-agent/describe'), { callCost } = await import('@rho-workspace/plugin-agent/models');
          const cwd = path.join(this.state.directory, 'describer');
          await fs.mkdir(cwd, { recursive: true, mode: 0o700 });
          const said = await describeFile({ binary: config.claude!, cwd, ...request });
          const listed = said.model ?? request.model;
          return { text: said.text, model: said.model, cost: callCost(said, listed ? await this.modelFacts(listed).catch(() => null) : null) };
        }
      } : {}
    }, config.claude, config.conversations, { backend: config.agentBackend, claudeAcp: config.claudeAcp, acpCommand: config.acpCommand, codex: config.codex, codexAcp: config.codexAcp, settingsFile: path.join(this.state.directory, 'agent-settings.json') });
    this.conversations.describing = { ...describeLimits, ...config.describe };
    this.folderPicker = new NativeFolderPicker({ ...nativeFolderLimits, ...config.nativeFolders });
    this.server = http.createServer((req, res) => void this.handle(req, res));
    this.server.requestTimeout = 15000; this.server.headersTimeout = 10000;
  }
  // What models.dev lists about a model, from a catalog kept in Rho's state and read again
  // from the file at most every ten minutes (the Agent component's modelCatalogLimits).
  private catalog: { at: number; value: Promise<import('@rho-workspace/plugin-agent/models').ModelCatalog | null> } | null = null;
  private async modelFacts(model: string) {
    const { loadModelCatalog, findModel } = await import('@rho-workspace/plugin-agent/models');
    if (!this.catalog || Date.now() - this.catalog.at > 600000) this.catalog = { at: Date.now(), value: loadModelCatalog(path.join(this.state.directory, 'models-dev.json'), { limits: this.config.modelsDev ?? {} }).then(r => r.catalog) };
    const catalog = await this.catalog.value;
    return catalog ? findModel(catalog, model) : null;
  }
  async start() {
    try {
    await this.plugins.load();
    this.plugins.installUi(await installedWebEntries(this.config.webRoot), Object.keys(operations));
    await this.state.init();
    await this.extensions.init();
    // A person who starts Rho on a fresh state sees one finished study beside their own work.
    // It is copied into the projects folder once and is otherwise an ordinary project.
    this.example = await seedExampleProject(this.state, { enabled: this.config.example === true }).catch(() => null);
    for (const project of this.state.projects) if (project.sources) this.plugins.sourceFolders.set(project.id, project.sources);
    this.adminToken = randomBytes(32).toString('hex');
    this.state.principals = this.state.principals.filter(p => p.id !== 'operator');
    await this.state.addPrincipal({ id: 'operator', tokenHash: digest(this.adminToken), methods: Object.keys(operations) });
    // Opening this service in a browser on this machine is the local person: one principal,
    // no credential, no expiry. It is registered once per start, replacing any earlier copy.
    // The folders this person chose in the system dialog stay theirs across restarts: the earlier
    // copy's grants carry over, each naming exactly one project still registered, nothing wider.
    const earlier = this.state.principals.find(p => p.id === localBrowserId);
    const chosen = (earlier?.selectedProjects ?? []).filter(id => this.state.projects.some(p => p.id === id && (p.nativeSelected || p.workspace)));
    this.state.principals = this.state.principals.filter(p => p.id !== localBrowserId);
    await this.state.addPrincipal({ ...localBrowserPrincipal(await fs.realpath(this.config.root)), ...(chosen.length ? { selectedProjects: chosen } : {}) });
    // A person's bookmark and every Agent connection name this service's address. A start that
    // selects no port takes the one this state's last start had, and a new one only when that
    // port is taken now; a selected port is used or refused, never replaced.
    const connectionFile = path.join(this.state.directory, 'connection.json');
    const earlierUrl = await fs.readFile(connectionFile, 'utf8').then(text => String(JSON.parse(text).url), () => '');
    const earlierPort = /^http:\/\/127\.0\.0\.1:\d+$/.test(earlierUrl) ? Number(new URL(earlierUrl).port) : 0;
    const listen = (port: number) => new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', () => { this.server.off('error', reject); resolve(); });
    });
    try { await listen(this.config.port ?? earlierPort); }
    catch (error) {
      const taken = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
      requireThat(!taken || this.config.port === undefined, 'conflict', `Port ${this.config.port} on 127.0.0.1 is in use by another program. If that is Rho, open http://127.0.0.1:${this.config.port}; otherwise choose another --port, or leave it out.`, { port: this.config.port });
      if (!taken) throw error;
      await listen(0);
    }
    this.url = 'http://127.0.0.1:' + (this.server.address() as any).port;
    // The process that serves it, plus its loaded build stamp so --status, doctor and CLIs
    // warn when a running background service lags behind rebuilt dist/ or an upgraded install.
    const buildStamp = await processBuildStamp();
    await atomicJson(connectionFile, {
      url: this.url,
      token: this.adminToken,
      apiVersion: '2.0',
      pid: process.pid,
      version: buildStamp.version,
      buildId: buildStamp.buildId,
      startedAt: new Date().toISOString(),
    });
    // An Agent's connection holds the address it was given. When the address changed, each one
    // that named the earlier address follows, so the Agent's next session reaches this service
    // with the grant it already has. Default layered-business grants also inherit newly added
    // capabilities (such as graph.read and read-only skill.list/skill.read) without rotating tokens.
    if (earlierUrl && earlierUrl !== this.url) await this.followAddress(earlierUrl);
    const compatible = await recoverableProjects(this.state.projects);
    await this.reconcileAgentGrants(compatible);
    await this.conversations.reconcileAfterProcessLoss(compatible);
    await this.hosts.reattachSupervisedProjects(compatible);
    for (const journal of await listRestoreJournals(this.state.directory).catch(() => [] as RestoreJournalRecord[])) {
      this.tornRestores.set(journal.projectId, journal);
    }
    return this;
    } catch (e) {
      if (this.server.listening) await new Promise<void>(resolve => this.server.close(() => resolve()));
      await this.state.close(); throw e;
    }
  }
  // Only this state's own connection files, and only those that named the earlier address: a
  // file that cannot be read or rewritten keeps what it had, and the start goes on.
  private async followAddress(earlierUrl: string) {
    const names = await fs.readdir(this.state.directory).catch(() => [] as string[]);
    for (const name of names.filter(name => /^agent-[0-9a-f]+\.json$/.test(name))) {
      const file = path.join(this.state.directory, name);
      try {
        const connection = JSON.parse(await fs.readFile(file, 'utf8'));
        if (connection?.url === earlierUrl && typeof connection.token === 'string') await atomicJson(file, { ...connection, url: this.url });
      } catch { /* left as it was */ }
    }
  }
  private defaultLayeredBusinessMethods(available: ReadonlySet<string>) {
    return [...available].filter(m => agentAccess(m) === 'default');
  }
  // Existing default layered-business grants created by an earlier Rho version inherit newly
  // added default operations on upgrade without rotating tokens or widening narrow grants.
  private async reconcileAgentGrants(projects: Project[]) {
    if (!this.plugins.optional('agent')) return;
    const names = await fs.readdir(this.state.directory).catch(() => [] as string[]);
    for (const name of names.filter(n => /^agent-[0-9a-f]+\.json$/.test(n))) {
      const file = path.join(this.state.directory, name);
      try {
        const connection = JSON.parse(await fs.readFile(file, 'utf8'));
        if (typeof connection?.token !== 'string' || typeof connection?.projectId !== 'string') continue;
        const hash = digest(connection.token);
        const principal = this.state.principals.find(p => p.tokenHash === hash && p.projectId === connection.projectId && p.profile === 'layered-business' && !p.pluginFilter && !(p.expiresAt && Date.parse(p.expiresAt) <= Date.now()));
        if (!principal) continue;
        // Identify default grants explicitly marked or pre-0.5.14 full grants (narrow custom grants stay untouched).
        const isDefault = principal.defaultGrant === true || (principal.defaultGrant === undefined && isLegacyDefault(principal.methods)
          && Array.isArray(connection.methods) && canonical([...principal.methods].sort()) === canonical([...connection.methods].sort()));
        if (!isDefault) continue;
        const project = projects.find(p => p.id === principal.projectId);
        if (!project || !await fs.stat(project.root).then(s => s.isDirectory(), () => false)) continue;
        const desired = this.defaultLayeredBusinessMethods(await new Capabilities(this.plugins, project).availableMethods());
        const samePrincipal = canonical([...principal.methods].sort()) === canonical([...desired].sort()) && principal.defaultGrant === true;
        const sameFile = Array.isArray(connection.methods) && canonical([...connection.methods].sort()) === canonical([...desired].sort());
        if (!samePrincipal) await this.state.updatePrincipal(principal.id, { methods: desired, defaultGrant: true });
        if (!sameFile) await atomicJson(file, { ...connection, methods: desired });
      } catch { /* leave unrecognized or unreadable files untouched */ }
    }
  }
  async agentConnection(projectId: string, externalSessionId: string, file: string, methods?: string[], pluginFilter?: string[], profile: 'layered-business' | 'layered-presentation' = 'layered-business', who: { label?: string; conversationId?: string } = {}) {
    requireThat(profile === undefined || ['layered-business', 'layered-presentation'].includes(profile), 'invalid', 'Choose an explicitly supported layered profile.');
    const project = await this.state.project(projectId, this.state.principals.find(p => p.id === 'operator')!);
    this.plugins.need('agent');
    const available = await new Capabilities(this.plugins, project).availableMethods();
    const presentation = ['binding.open', 'capability.index', 'capability.resolve', 'workspace.observe', 'workspace.enhance'];
    const selected = methods ?? (profile === 'layered-presentation' ? presentation : this.defaultLayeredBusinessMethods(available));
    requireThat(profile !== 'layered-presentation' || selected.every(m => presentation.includes(m)), 'scope', 'The selected role cannot receive broader methods.');
    requireThat(selected.every(m => isRhoMethod(m) && agentAccess(m) !== 'never'), 'invalid', 'Unknown or operator-only Agent capability.');
    requireThat(selected.every(method => available.has(method)), 'unavailable', 'A requested Agent operation has no selected provider.');
    requireThat(!profile || new Set(['capability.index', 'capability.resolve', ...selected]).size <= layeredGrantLimits.maxMethods, 'limit', `Layered connection methods exceed the ${layeredGrantLimits.maxMethods}-method profile; choose an explicit narrower grant.`, { limit: 'maxMethods', maximum: layeredGrantLimits.maxMethods });
    const id = 'agent:' + digest(projectId + ':' + externalSessionId).slice(0, 32);
    const isDefaultGrant = methods === undefined && profile === 'layered-business' && !pluginFilter;
    const grantedMethods = [...new Set([...(profile ? ['capability.index', 'capability.resolve'] : ['protocol.describe', 'capability.list']), ...selected])];
    const connectionMethods = [...new Set([...(profile ? ['capability.index', 'capability.resolve'] : []), ...selected])];
    const existing = this.state.principals.find(p => p.id === id);
    const kept = await fs.readFile(file, 'utf8').then(text => JSON.parse(text), () => null);
    // Repeating the same setup must not disconnect a client already using its grant.
    // Changed scope, expired access or a stale address still requires a fresh credential;
    // when a default layered-business grant gains new Rho capabilities after an upgrade,
    // preserve the existing token and refresh its method list in place.
    const sameIdentity = !!existing && !(existing.expiresAt && Date.parse(existing.expiresAt) <= Date.now())
      && kept?.projectId === projectId && kept.externalSessionId === externalSessionId
      && typeof kept.token === 'string' && digest(kept.token) === existing.tokenHash
      && kept.profile === profile && canonical(existing.pluginFilter ?? []) === canonical(pluginFilter ?? []);
    if (sameIdentity && kept.url === this.url && canonical([...existing.methods].sort()) === canonical([...grantedMethods].sort())) {
      if (existing.defaultGrant !== isDefaultGrant) await this.state.updatePrincipal(id, { defaultGrant: isDefaultGrant });
      return kept;
    }
    if (sameIdentity && isDefaultGrant) {
      const upgraded = { ...kept, url: this.url, methods: connectionMethods };
      await this.state.updatePrincipal(id, { methods: grantedMethods, defaultGrant: true });
      await atomicJson(file, upgraded);
      return upgraded;
    }
    const token = randomBytes(32).toString('hex');
    this.state.principals = this.state.principals.filter(p => p.id !== id);
    requireThat(!pluginFilter || pluginFilter.every(id => this.plugins.isKnown(id)), 'invalid', 'Unknown MCP plugin filter.');
    await this.state.addPrincipal({ id, tokenHash: digest(token), projectId, label: who.label ?? externalSessionId, ...(who.conversationId ? { conversationId: who.conversationId } : {}), methods: grantedMethods, ...(profile ? { profile } : {}), defaultGrant: isDefaultGrant, ...(pluginFilter ? { pluginFilter } : {}) });
    const connection = { url: this.url, token, projectId, externalSessionId, methods: connectionMethods, ...(profile ? { profile } : {}), ...(pluginFilter ? { pluginFilter } : {}), apiVersion: '2.0' as const };
    await atomicJson(file, connection); return connection;
  }
  private authenticate(req: http.IncomingMessage, method: string) {
    requireThat(req.headers.host === new URL(this.url).host, 'origin', 'Host header does not match the local service.');
    if (req.headers.origin) requireThat(req.headers.origin === this.url, 'origin', 'Origin is not authorized for this service.');
    // Browsers label their own requests. A page from another site is refused here even when it
    // reaches the loopback port; anything else reaching this port is already the same user.
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') requireThat(false, 'origin', 'Cross-site requests are not authorized for this service.');
    const bearer = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    // No credential means the person at this machine opened this service. A credential that is
    // present must still be valid: an old or narrowed link never silently widens to local access.
    const principal = bearer
      ? this.state.principals.find(p => p.tokenHash.length === 64 && timingSafeEqual(Buffer.from(p.tokenHash, 'hex'), Buffer.from(digest(bearer), 'hex')))
      : this.state.principals.find(p => p.id === localBrowserId);
    requireThat(principal, 'unauthorized', bearer ? 'A valid local session credential is required.' : 'Open this service in a browser on this machine.');
    requireThat(!principal.expiresAt || Date.parse(principal.expiresAt) > Date.now(), 'unauthorized', 'Browser session expired. Open this service in a browser on this machine, or ask your Agent for a new link.');
    requireThat(principal.methods.includes(method === 'events' ? 'observation.snapshot' : method), 'unauthorized', 'Session does not authorize this operation.');
    return principal;
  }
  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    res.setHeader('cache-control', 'no-store'); res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self' blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    res.setHeader('cross-origin-opener-policy', 'same-origin');
    res.setHeader('cross-origin-resource-policy', 'same-origin');
    let apiVersion = '2.0';
    try {
      requireThat(!this.closing, 'unavailable', 'The service is closing; preserve original identities and reconnect to observe.');
      const url = new URL(req.url ?? '/', this.url);
      requireThat(req.headers.host === new URL(this.url).host && (!req.headers.origin || req.headers.origin === this.url), 'origin', 'Host or Origin is not authorized for this local service.');
      if (url.pathname === '/api/browser/pair') {
        requireThat(req.headers.origin === this.url, 'origin', 'Pair from the same-origin browser entry.');
        requireThat(!url.search && req.method === 'POST' && req.headers['content-type']?.split(';')[0] === 'application/json', 'invalid', 'Pairing uses a same-origin JSON POST without URL credentials.');
        const body = await this.readBody(req, 1024);
        requireThat(body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 1 && 'code' in body, 'invalid', 'Pairing accepts only the one-time code.');
        this.json(res, 200, { apiVersion: '2.0', ok: true, value: await this.serial('browser:sessions', () => this.browser.pair(body.code)) }); return;
      }
      if (url.pathname.startsWith('/api/browser/processes/')) {
        const principal = this.authenticate(req, 'project.list');
        requireThat(principal.id === localBrowserId || principal.id === 'operator', 'scope', 'Process inspection and management belong to the person at this machine.');
        requireThat(!url.search && req.method === 'POST' && req.headers['content-type']?.split(';')[0] === 'application/json', 'invalid', 'Process requests use a same-origin JSON POST without URL credentials.');
        const body = await this.readBody(req, 4096);
        requireThat(body && typeof body === 'object' && !Array.isArray(body), 'invalid', 'Request body must be a JSON object.');
        const action = url.pathname.slice('/api/browser/processes/'.length);
        const paths = foundationPathsForState(this.config.stateDir, this.config.root);
        const scanOs = typeof body.scanOs === 'boolean' ? body.scanOs : undefined;
        if (action === 'list') {
          const report = await inspectRhoProcesses(paths, { ...(scanOs !== undefined ? { scanOs } : {}) });
          this.json(res, 200, {
            apiVersion: '2.0',
            ok: true,
            value: { ...report, currentPid: process.pid, currentStateDir: path.resolve(this.config.stateDir), currentUrl: this.url },
          });
          return;
        }
        if (action === 'prune') {
          if (body.pid !== undefined) {
            requireThat(typeof body.pid === 'number' && Number.isInteger(body.pid) && body.pid > 1, 'invalid', 'pid must be a positive integer.');
            const result = await stopRhoProcessByPid(paths, body.pid, { ...(scanOs !== undefined ? { scanOs } : {}) });
            this.json(res, 200, {
              apiVersion: '2.0',
              ok: true,
              value: {
                dryRun: false,
                generatedAt: new Date().toISOString(),
                candidates: [result.action],
                applied: [result.action],
                stopped: result.stopped,
                report: { ...result.report, currentPid: process.pid, currentStateDir: path.resolve(this.config.stateDir), currentUrl: this.url },
              },
            });
            return;
          }
          const result = await pruneRhoProcesses(paths, {
            apply: Boolean(body.apply),
            includeDetached: Boolean(body.includeDetached),
            ...(scanOs !== undefined ? { scanOs } : {}),
          });
          this.json(res, 200, {
            apiVersion: '2.0',
            ok: true,
            value: {
              ...result,
              report: { ...result.report, currentPid: process.pid, currentStateDir: path.resolve(this.config.stateDir), currentUrl: this.url },
            },
          });
          return;
        }
        if (action === 'restart') {
          const ifStale = Boolean(body.ifStale);
          const stopSessions = Boolean(body.stopSessions);
          const stateDir = path.resolve(this.config.stateDir);
          const conn = await readJson<{ pid?: unknown; version?: unknown; buildId?: unknown; startedAt?: unknown } | null>(path.join(stateDir, 'connection.json'), null);
          const lock = await readJson<{ pid?: number; startedAt?: string } | null>(path.join(stateDir, 'service.lock'), null);
          const freshness = await checkServiceBuildFreshness(stateDir, conn, lock);
          if (ifStale && !freshness.staleBuild) {
            this.json(res, 200, {
              apiVersion: '2.0',
              ok: true,
              value: { restarting: false, reason: 'current', previousPid: process.pid, stateDir, url: this.url, buildId: freshness.currentBuildId },
            });
            return;
          }
          const cliScript = fileURLToPath(new URL('./cli.js', import.meta.url));
          const hasCli = await fs.stat(cliScript).then(s => s.isFile(), () => false);
          requireThat(hasCli && !!conn, 'condition', 'This Rho service was not started with a managed state file and cannot self-restart here. Restart it from your terminal.');
          this.json(res, 200, {
            apiVersion: '2.0',
            ok: true,
            value: { restarting: true, previousPid: process.pid, stateDir, url: this.url, buildId: freshness.currentBuildId },
          });
          const restartArgs = [cliScript, 'restart', ...(ifStale ? ['--if-stale'] : []), ...(stopSessions ? ['--stop-sessions'] : []), '--state-dir', stateDir, '--root', path.resolve(this.config.root)];
          setTimeout(() => {
            const child = spawn(process.execPath, restartArgs, { stdio: 'ignore', detached: true, windowsHide: true });
            child.unref();
          }, 80).unref();
          return;
        }
        requireThat(false, 'not_found', 'Unknown process management action.');
      }
      if (url.pathname.startsWith('/api/adapter/feedback.')) {
        const principal = this.authenticate(req, 'binding.activity.append');
        requireThat(!url.search && req.method === 'POST' && req.headers['content-type']?.split(';')[0] === 'application/json', 'invalid', 'Native adapter requests use bounded JSON POST without URL credentials.');
        const body = await this.readBody(req, 4096), mode = url.pathname.slice('/api/adapter/'.length);
        const fields = mode === 'feedback.pending' ? ['projectId', 'registrationId', 'externalSessionId'] : mode === 'feedback.step' ? ['projectId', 'registrationId', 'externalSessionId', 'submissionId'] : mode === 'feedback.next' ? ['projectId', 'registrationId', 'externalSessionId', 'nativeToolUseId'] : mode === 'feedback.emitted' ? ['projectId', 'registrationId', 'externalSessionId', 'nativeToolUseId', 'deliveryId'] : [];
        requireThat(fields.length && Object.keys(body).length === fields.length && fields.every(k => typeof body[k] === 'string' && /^[A-Za-z0-9._:@-]{1,128}$/.test(body[k])), 'invalid', 'Unknown or malformed native feedback entry.');
        const project = await this.state.project(body.projectId, principal), adapter = this.nativeAdapters.get(project.id + ':' + body.registrationId);
        requireThat(adapter && adapter.adapterPrincipal === principal.id && adapter.externalSessionId === body.externalSessionId && adapter.transportCapabilities.inboxLookup === true, 'scope', 'Feedback adapter does not match the original registered native session.');
        await this.feedbackProject(project.id);
        let value;
        if (mode === 'feedback.pending') value = await this.serial(project.id, () => this.feedback(project).pending(body.externalSessionId, body.registrationId));
        else if (mode === 'feedback.step') {
          const record = (await this.feedback(project).state()).records.find((r: any) => r.submission.submissionId === body.submissionId);
          requireThat(record?.submission.delivery?.adapterRegistrationId === body.registrationId && record.submission.delivery.externalSessionId === body.externalSessionId, 'scope', 'Worker step belongs to another original target.');
          value = await this.stepFeedback(project.id, body.submissionId);
        } else value = await this.serial(project.id, async () => {
          const bindings = await readJson<any[]>(path.join(await this.dataDir(project), 'bindings.json'), []);
          const binding = bindings.find(b => b.principal === adapter.principal && b.externalSessionId === adapter.externalSessionId && b.attachment?.adapterRegistrationId === adapter.registrationId);
          requireThat(binding, 'scope', 'Original feedback binding is unavailable.');
          const delivery = this.feedback(project);
          if (mode === 'feedback.emitted') return delivery.emitted(body.deliveryId, binding.id, body.externalSessionId, body.nativeToolUseId);
          const native = new (this.plugins.need('agent').NativeActivity)(project.root, project.id, this.config.agentNativeActivity);
          let cursor = null, known = false;
          do { const page = await native.read({ after: 0, cursor, limit: 100, maxBytes: 65536 }); known = page.entries.some((e: any) => e.bindingId === binding.id && e.event.kind === 'tool.requested' && e.event.nativeToolUseId === body.nativeToolUseId); cursor = page.next; } while (!known && cursor);
          requireThat(known, 'condition', 'Hook boundary has no retained original native tool request.');
          return delivery.next(binding.id, body.externalSessionId, body.nativeToolUseId, await new TaskRouting(project).read());
        });
        if (mode !== 'feedback.pending') await this.emit(project, 'feedback.changed', adapter.taskId);
        this.json(res, 200, { apiVersion: '2.0', ok: true, value }); return;
      }
      if (!url.pathname.startsWith('/api/')) {
        requireThat((req.method === 'GET' || req.method === 'HEAD') && !url.search, 'not_found', 'Use the same-origin browser entry without query credentials.');
        if (url.pathname === pageFramePath || url.pathname === extensionFramePath) { servePageFrame(res, req.method === 'HEAD', url.pathname === extensionFramePath); return; }
        await serveWeb(url.pathname, res, this.config.webRoot, req.method === 'HEAD'); return;
      }
      const method = url.pathname.startsWith('/api/v2/') ? url.pathname.slice(8) : '';
      requireThat(method === 'events' || !!operations[method], 'not_found', 'Unknown API operation.');
      const principal = this.authenticate(req, method);
      // An Agent's MCP bridge names the client that started it; the person's screen shows it.
      const named = principal.projectId && principal.kind !== 'browser' ? clientOf(req.headers['x-rho-client']) : null;
      if (named) void this.state.markClient(principal.id, named).catch(() => {});
      if (method === 'events') { requireThat(req.method === 'GET', 'invalid', 'Events use GET.'); await this.subscribe(url, principal, res); return; }
      requireThat(req.method === 'POST' && req.headers['content-type']?.split(';')[0] === 'application/json', 'invalid', 'Use POST with application/json.');
      requireThat(method === 'events' || isRhoMethod(method), 'not_found', 'Unknown API operation.');
      const body = await this.readBody(req, this.config.maxRequestBytes ?? 1024 * 1024);
      // The one place untrusted JSON becomes a typed operation request. The value is
      // not reserialized, defaulted or coerced: what the caller sent is what the
      // handler receives, so a request digest and a duplicate delivery keep meaning.
      const read = readOperation(method, body);
      // A refusal by schema is still the caller's activity, or the record misses every
      // malformed Agent call. Only the method and the refusal are kept, nothing from a
      // body that failed its schema.
      if (!read.ok && principal.projectId) { const projectId = principal.projectId; await this.serial(projectId, () => this.recordActivity(principal, method, { projectId }, undefined, read.kind)); }
      requireThat(read.ok, read.ok ? 'invalid' : read.kind, read.ok ? '' : (read.problems[0]?.fix ? `Request does not match the versioned schema: ${read.problems[0].fix}` : 'Request does not match the versioned schema.'), read.ok ? {} : { problems: read.problems, remedy: 'Fix the named fields and resend the same request identity.' });
      const request = read.request, contractRef = typeof req.headers['x-rho-contract-ref'] === 'string' ? req.headers['x-rho-contract-ref'] : undefined;
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      const readOnly = isReadOnlyApiMethod(method);
      const isRestore = Boolean(projectId && method === 'workspace.restore');
      let arrivalEpoch = projectId ? this.barrier.epoch(projectId) : 0;
      if (isRestore) {
        arrivalEpoch = this.barrier.beginRestore(projectId);
      } else if (projectId && !readOnly) {
        this.barrier.assertWritable(projectId);
      }
      let value;
      try {
        if (request.method === 'project.entries' && request.body.overview && principal.kind === 'browser') {
          requireThat(!request.body.path, 'invalid', 'The file overview starts at the project root.');
          // One HTTP response, still one confined observation per folder. Let
          // edits interleave, recheck access each time and stop on disconnect.
          value = await walkProjectFiles(folder => this.serial(projectId, async () => {
            requireThat(!res.destroyed, 'unavailable', 'The browser stopped reading the file list.');
            return await this.dispatch({ method: 'project.entries', body: { projectId, ...(folder ? { path: folder } : {}) } },
              principal, contractRef) as Awaited<ReturnType<typeof handleProjectEntries>>;
          }));
        } else if (projectId && method === 'visual.session.sync') {
          // High-frequency local browser viewport heartbeat: bypass project lock and avoid activity noise.
          value = await this.dispatch(request, principal, contractRef);
        } else if (projectId && (method.startsWith('kernel.') || method.startsWith('console.terminal.') || method === 'extension.call' || method === 'capture.export' || method === 'visual.read')) {
          // A cell may run for minutes and a run may wait for it; visual.read / capture.export open
          // loopback reads on the same project. Keeping them outside the project lock avoids deadlock,
          // while tracking non-readonly dispatches in `barrier.trackInFlight` lets workspace.restore
          // drain or reject concurrent writers mechanically.
          const runDispatch = () => this.dispatch(request, principal, contractRef);
          try { value = readOnly ? await runDispatch() : await this.barrier.trackInFlight(projectId, runDispatch); }
          catch (e) { await this.serial(projectId, () => this.recordActivity(principal, method, body, undefined, e instanceof Fault ? e.kind : 'storage')); throw e; }
          const result = value;
          await this.serial(projectId, () => this.recordActivity(principal, method, body, result));
        } else if (projectId && method !== 'project.source.add') {
          value = await this.serial(projectId, async () => {
            if (!readOnly && !isRestore) this.barrier.assertWritable(projectId, arrivalEpoch);
            try {
              const result = await this.dispatch(request, principal, contractRef);
              await this.recordActivity(principal, method, body, result); return result;
            } catch (e) {
              await this.recordActivity(principal, method, body, undefined, e instanceof Fault ? e.kind : 'storage'); throw e;
            }
          });
        } else value = await this.dispatch(request, principal, contractRef);
      } finally {
        if (isRestore) this.barrier.endRestore(projectId);
      }
      this.json(res, 200, { apiVersion, ok: true, value });
    } catch (e: any) {
      // A filesystem refusal used to arrive as "could not be confirmed" with no
      // details, which reads as a bug in the application rather than as a folder the
      // process may not write. Name the condition and the next action instead.
      const fault = e instanceof Fault ? e : new Fault(...explainFailure(e));
      const status = fault.kind === 'unauthorized' ? 401 : ['origin', 'scope'].includes(fault.kind) ? 403 : fault.kind === 'not_found' ? 404 : fault.kind === 'invalid' ? 400 : fault.kind === 'limit' ? 413 : fault.status;
      this.json(res, status, { apiVersion, ok: false, error: { kind: fault.kind, message: fault.message, details: fault.details, continuation: ['stale', 'conflict', 'event_gap'].includes(fault.kind) ? 'Read the current owner snapshot and reconcile before another write.' : 'Inspect the stated condition; observe original operations without replaying actions.' } });
    }
  }
  private async readBody(req: http.IncomingMessage, max: number): Promise<any> {
    let size = 0; const chunks: Buffer[] = [];
    for await (const b of req.iterator({ destroyOnReturn: false })) { size += b.length; if (size > max) { req.resume(); throw new Fault('limit', 'Request exceeds the configured byte limit.', { limit: 'maxRequestBytes', maximum: max }); } chunks.push(b); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Fault('invalid', 'Request is not valid JSON.'); }
  }
  private json(res: http.ServerResponse, status: number, data: unknown) { if (!res.destroyed) { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); } }
  private serial<T>(key: string, execute: () => Promise<T>) {
    return this.barrier.serial(key, execute, { maxQueue: this.config.maxQueue ?? serviceLimits.maxQueue });
  }
  private async recordActivity(principal: Principal, method: string, body: any, result: any, errorKind?: string) {
    if (!principal.projectId || method === 'binding.activity') return;
    const p = await this.state.project(body.projectId, principal), agent = this.plugins.project(p.root, p.id).agent;
    if (!agent) return;
    await agent.recordActivity(principal.id, method, body, result, errorKind);
    // Reads change no owner state, so this is the only event a browser gets for them.
    // The same project-scoped metadata is public in observation.snapshot. A
    // principal-only invalidation would hide reads from every browser subscriber.
    await this.emit(p, 'activity.changed', method);
  }
  // What the project's Agents did, for the person's screen:
  // only principals whose grant names this project, only the fields the activity record
  // keeps. A grant is the scope; an Agent need not have opened a binding.
  // Every Agent session in the project folder, wherever it was started: Harness conversations Rho
  // observes and the sessions Claude Code, Codex and Antigravity keep in their own files. Each names
  // the Agent Rho continues it with (when supported) and the Rho conversation that already continues it. Reads files only.
  private async agentSessions(p: Project, options: { includeSubagents?: boolean } = {}) {
    const agent = this.plugins.optional('agent');
    const external = agent ? agent.listExternalSessions(p.root) : { sessions: [], omitted: 0 };
    const native = (await import('@rho-workspace/plugin-agent/native-sessions')).listNativeSessions(p.root, {}, { includeSubagents: Boolean(options.includeSubagents) });
    const conversations = [...await this.conversations.list(p, {}), ...await this.conversations.list(p, { trashed: true })];
    const bySource = new Map(conversations.flatMap(c => {
      const producer = sessionProducer(c);
      return producer && c.sessionId ? [[externalSessionId(producer, c.sessionId), c] as const] : [];
    }));
    const [harness, opencodeTarget, antigravityTarget] = await Promise.all([
      this.conversations.harness(),
      this.conversations.acpBackendForProducer('opencode'),
      this.conversations.acpBackendForProducer('antigravity'),
    ]);
    const sessions = [...external.sessions, ...native.sessions].flatMap(s => {
      const conversation = bySource.get(s.id);
      if (conversation?.trashedAt) return [];
      if (s.parentSessionId && bySource.get(externalSessionId(s.producer, s.parentSessionId))?.trashedAt) return [];
      const continueWith = s.producer === 'claude-code' ? 'claude-acp' as const
        : s.producer === 'codex' ? 'codex-acp' as const
        : s.producer === 'dsh' ? harness
        : s.producer === 'opencode' ? (opencodeTarget?.backend ?? null)
        : s.producer === 'antigravity' ? (antigravityTarget?.backend ?? null)
        : null;
      // Harness, OpenCode and Antigravity report active runs without per-PID lock files;
      // a turn Rho itself is running is Rho's, otherwise mark as held elsewhere.
      const activeElsewhere = (s.producer === 'dsh' || s.producer === 'opencode' || s.producer === 'antigravity')
        && s.state === 'running' && conversation?.state !== 'running' && !s.open;
      const open = activeElsewhere
        ? { where: s.where ?? (s.producer === 'dsh' ? 'DeepSeek Harness' : s.producer === 'opencode' ? 'OpenCode' : 'Antigravity') }
        : s.open;
      return [{ ...s, continueWith, ...(open !== undefined ? { open } : {}), ...(conversation ? { conversationId: conversation.conversationId } : {}) }];
    });
    // A session held only by Rho's own connection is not open elsewhere.
    for (const s of sessions) if (s.open && s.conversationId && await this.conversations.owns(p, s.conversationId, s.open.pid, s.producer)) s.open = null;
    sessions.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
    return { sessions: sessions.slice(0, 128), omitted: external.omitted + native.omitted + Math.max(0, sessions.length - 128) };
  }
  private async projectActivity(p: Project) {
    const agent = this.plugins.project(p.root, p.id).agent;
    if (!agent) return { cursor: 0, retainedFrom: 1, entries: [] };
    const granted = new Set(this.state.principals.filter(x => x.projectId === p.id && x.kind !== 'browser').map(x => x.id));
    const all = await readJson<any>(path.join(await this.dataDir(p), 'activity.json'), { cursor: 0, entries: [] });
    return { cursor: all.cursor, retainedFrom: all.entries[0]?.cursor ?? all.cursor + 1, entries: all.entries.filter((e: any) => granted.has(e.principal)) };
  }
  // The Agent sessions with access to this project, as a person needs them: which session,
  // what it may call, its latest recorded call, and whether its access has ended.
  private agentSummaries(p: Project, activity: Awaited<ReturnType<RhoService['projectActivity']>>) {
    return this.state.principals.filter(x => x.projectId === p.id && x.kind !== 'browser' && x.id !== 'operator').map(x => {
      const last = activity.entries.filter((e: any) => e.principal === x.id).at(-1);
      return { principal: x.id, label: x.label ?? null, profile: x.profile ?? null, methods: x.methods, expiresAt: x.expiresAt ?? null, ended: !!x.expiresAt && Date.parse(x.expiresAt) <= Date.now(), conversationId: x.conversationId ?? null, client: x.client ?? null, added: x.added ?? null,
        last: last ? { at: String(last.at), method: String(last.method), outcome: last.outcome === 'rejected' ? 'rejected' as const : 'returned' as const, ...(last.operationId ? { operationId: String(last.operationId) } : {}) } : null };
    });
  }
  private async dataDir(p: Project) { return stateDirectory(p.root, '.rho/rho'); }
  private runningIn(p: Project, commandsRead = projectRemovalLimits.commandsRead) {
    return this.hosts.runningIn(p, this.conversations.answering(p.id), commandsRead);
  }
  private graphPorts(p: Project, principal?: Principal) {
    const epoch = this.barrier.epoch(p.id);
    const ports = createProjectGraphPorts(p, {
      plugins: this.plugins,
      hosts: this.hosts,
      conversations: this.conversations,
      principals: this.state.principals,
      visualLens: this.visualLens,
    });
    ports.currentEpoch = () => !this.barrier.isRestoring(p.id) && this.barrier.epoch(p.id) === epoch;
    ports.ownsProject = () => ports.currentEpoch!() && this.state.hasProjectLease(p.id);
    ports.observeOnly = !!principal && principal.id !== 'operator' && principal.id !== localBrowserId &&
      !principal.methods.some(method => ['notes.append', 'document.edit'].includes(method));
    return ports;
  }
  // The discriminated union is what gives every branch below a typed body: after the
  // `method` comparison TypeScript narrows `request`, so `b` is that operation's own
  // input type. `RhoOutput<RhoMethod>` is the published response union; the concrete
  // response type is checked by the contract test that validates real replies.
  // `request` is the discriminated union of every published operation, so each branch
  // below sees that operation's own input type. What a branch returns is validated
  // against the published response schema by the contract tests that drive real
  // traffic; the service does not restate the owner's value types as its own.
  async dispatch(request: OperationRequest, principal: Principal, contractRef?: string): Promise<unknown> {
    const { method } = request;
    // Narrowed per branch; see the comment above for why the response side is checked
    // by contract validation rather than by this signature.
    const b: any = request.body;
    requireThat(this.state.principals.some(current => current.id === principal.id && current.tokenHash === principal.tokenHash && current.methods.includes(method) && (!current.expiresAt || Date.parse(current.expiresAt) > Date.now())), 'unauthorized', 'Session authorization expired or was revoked before this operation.');
    if (method === 'protocol.describe') return describeProtocol(protocol, principal.methods, b);
    if (extensionManagement.includes(method)) {
      requireThat(principal.id === 'operator' || principal.id === localBrowserId, 'scope', 'Plugin installation and management belong to the person at this machine.');
      if (method === 'extension.market.change') return this.extensions.changeMarket(b);
      return method === 'extension.install' ? this.extensions.install(b.source, b.replace, b.expectedDigest, b.market) : this.extensions.manage(b.pluginId, b.expectedDigest, b.action);
    }
    if (method === 'extension.list' && !b.projectId) {
      requireThat(principal.id === 'operator' || principal.id === localBrowserId, 'scope', 'A project-scoped caller must supply its project.');
      return this.extensions.list();
    }

    // A dry run of any operation body: the same schema the server enforces, with the
    // edit each problem needs. Nothing is executed and no project is touched.
    if (method === 'protocol.validate') {
      const target = String(b.method ?? '');
      requireThat(target !== 'protocol.validate', 'invalid', 'Validate another operation, not this one.');
      const validator = validators[target];
      requireThat(validator, 'not_found', `Unknown API operation "${target}".`, { remedy: 'Call protocol.describe for the accepted method names.' });
      const problems = validator(b.body) ? [] : explainSchema(validator.errors);
      return { method: target, valid: problems.length === 0, problems, requires: operations[target].required ?? [] };
    }
    if (method.startsWith('session.browser.')) {
      requireThat(principal.id === 'operator', 'unauthorized', 'Only the local operator may pair or revoke browser sessions.');
      if (method === 'session.browser.pair') return this.serial('browser:sessions', async () => this.browser.createPairing(await confined(this.state.root, b.path ?? '.')));
      const result = await this.serial('browser:sessions', () => this.state.revokeBrowser(b.sessionId));
      for (const s of this.subscribers) if (s.principal === b.sessionId) s.response.end('event: session.invalid\ndata: {}\n\n');
      return result;
    }
    if (method === 'project.list') {
      const visible = this.state.projects.filter(p => this.state.visible(p, principal));
      return Promise.all(visible.map(async p => (await fs.stat(p.root).then(s => s.isDirectory(), () => false)) ? p : { ...p, missingRoot: true }));
    }
    if (method === 'project.createWorkspace') return this.serial('projects', async () => {
      const project = await this.state.createWorkspace(b.name, b.selectionIds, b.changeId, principal, this.config.nativeFolders?.maxProjects ?? nativeFolderLimits.maxProjects, this.config.nativeFolders?.maxSources ?? nativeFolderLimits.maxSources);
      this.plugins.sourceFolders.set(project.id, project.sources!); return project;
    });
    if (method === 'project.pick' || method === 'project.source.pick' || method === 'project.source.add') {
      requireThat(principal.kind === 'browser', 'unauthorized', 'Only an authenticated browser tab may ask the person to select a folder.');
      requireThat(!this.pickingFolder, 'conflict', 'A system folder window is already open. Finish or cancel it before opening another.');
      if (method === 'project.source.add') await this.state.project(b.projectId, principal);
      this.pickingFolder = true;
      try {
        const home = homedir(), root = principal.projectRoot ?? this.state.root;
        // Avoid starting the OS dialog inside a hidden dot-folder such as ~/.rho; prefer ~/Rho/projects when present.
        let initial = root === home || root.startsWith(home + path.sep) ? root : home;
        if (path.basename(initial).startsWith('.')) {
          const visibleDefault = path.join(home, 'Rho', 'projects');
          initial = await fs.stat(visibleDefault).then(s => s.isDirectory() ? visibleDefault : home, () => home);
        }
        const purpose = method === 'project.pick' ? 'open' : method === 'project.source.add' ? 'source' : (b.purpose === 'project' ? 'project' : 'source');
        const chosen = await this.folderPicker.choose(initial, purpose);
        if (chosen === null) return method === 'project.source.pick' ? { cancelled: true, selection: null } : { cancelled: true, project: null };
        requireThat(!this.closing, 'unavailable', 'Rho is closing. No selected folder was opened.');
        if (method === 'project.source.pick') return { cancelled: false, selection: await this.state.selectFolder(chosen, principal, this.config.nativeFolders?.selectionTtlMs ?? nativeFolderLimits.selectionTtlMs, this.config.nativeFolders?.maxSelections ?? nativeFolderLimits.maxSelections) };
        if (method === 'project.source.add') {
          const target = await this.state.project(b.projectId, principal);
          const project = await this.serial(target.id, () => this.serial('projects', () => this.state.addSource(target, chosen, principal, this.config.nativeFolders?.maxSources ?? nativeFolderLimits.maxSources)));
          this.plugins.sourceFolders.set(project.id, project.sources!);
          await this.emit(project, 'project.sources.changed', project.id);
          return { cancelled: false, project };
        }
        const project = await this.serial('projects', () => this.state.openSelected(chosen, principal, this.config.nativeFolders?.maxProjects ?? nativeFolderLimits.maxProjects));
        return { cancelled: false, project };
      } finally { this.pickingFolder = false; }
    }
    // The person's own state credential (`rho open`) may name any folder on this machine by its full
    // path, as the dialog lets them choose one: a folder outside the projects folder becomes theirs
    // in their own tab and nobody else's. A tab or an Agent names folders inside its root only.
    if (method === 'project.open' && principal.id === 'operator' && path.isAbsolute(b.path)) return this.serial('projects', async () => {
      const folder = await fs.realpath(b.path).catch(() => { throw new Fault('not_found', `There is no folder ${b.path}.`, { path: b.path }); });
      const root = await fs.realpath(this.state.root);
      const inside = folder === root || folder.startsWith(root + path.sep);
      const person = this.state.principals.find(x => x.id === localBrowserId);
      requireThat(inside || person, 'unavailable', 'This service has no tab of the person at this machine to give the folder to.');
      const p = inside ? await this.state.open(path.relative(root, folder) || '.') : await this.state.openForPerson(folder, person!, this.config.nativeFolders?.maxProjects ?? nativeFolderLimits.maxProjects);
      return { ...p, host: await this.bridge.capability(p.root) };
    });
    if (method === 'project.create') return this.serial('projects', async () => {
      const p = await this.state.createProject(b, principal, this.config.nativeFolders?.maxProjects ?? nativeFolderLimits.maxProjects, this.config.nativeFolders?.maxSources ?? nativeFolderLimits.maxSources);
      if (p.sources?.length) this.plugins.sourceFolders.set(p.id, p.sources);
      return p;
    });
    if (method === 'project.open') return this.serial('projects', async () => {
      const root = principal.projectRoot ?? this.state.root;
      const relative = b.path;
      requireThat(!relative.split(/[\\/]/).some((part: string) => ['.rho', '.git'].includes(part)), 'scope', 'Internal owner state is not a project.');
      const target = await confined(root, relative, false);
      const p = await this.state.open(path.relative(this.state.root, target) || '.');
      return { ...p, host: await this.bridge.capability(p.root) };
    });
    // Removing a project takes it off Rho's list and nothing else: its folder, its files and the
    // records Rho keeps in it stay, and opening the folder again lists it as it was. Rho leaves
    // nothing of its own running in a folder it no longer lists. What runs there is counted first
    // and the request refused; with stop each is stopped by its owner's own stop, as the person's,
    // and the project is removed once all have ended.
    if (method === 'project.remove' || method === 'project.restore') {
      requireThat(principal.id === 'operator' || principal.id === localBrowserId, 'scope', 'Only the person at this machine removes a project from Rho or lists one again.');
      const limits = { ...projectRemovalLimits, ...this.config.projectRemoval };
      if (method === 'project.restore') return this.serial('projects', async () => {
        const project = await this.state.restore(b.projectId);
        if (project.sources) this.plugins.sourceFolders.set(project.id, project.sources);
        return project;
      });
      const p = this.state.listed(b.projectId, principal);
      const found = await this.runningIn(p, limits.commandsRead), stopped = { conversations: found.conversations.length, sessions: found.sessions.length, terminals: found.terminals.length, commands: found.commands.length };
      const said = (n: typeof stopped) => [[n.conversations, 'Agent answering', 'Agents answering'], [n.sessions, 'live session', 'live sessions'], [n.terminals, 'terminal', 'terminals'], [n.commands, 'command', 'commands']]
        .filter(([count]) => count).map(([count, one, many]) => `${count} ${count === 1 ? one : many}`).join(', ');
      const name = p.name ?? path.basename(p.root);
      if (said(stopped)) {
        requireThat(b.stop === true, 'conflict', `${name} has work running in Rho: ${said(stopped)}. Stop it first, or remove the project with stop to stop each as yours.`, { running: stopped });
        for (const c of found.conversations) await this.conversations.stop(p, principal.id, c);
        for (const s of found.sessions) await this.hosts.existingKernel(p.id)!.stop(s.sessionId, principal.id);
        for (const t of found.terminals) this.hosts.existingTerminal(p.id)!.close(t.terminalId);
        for (const c of found.commands) await this.hosts.existingConsole(p.id)!.stop(c.commandId, principal.id);
        // Each stop is asked of a process; the project stays listed until all have ended.
        const until = Date.now() + limits.stopWaitMs;
        let left = await this.runningIn(p, limits.commandsRead);
        const count = (r: typeof left) => ({ conversations: r.conversations.length, sessions: r.sessions.length, terminals: r.terminals.length, commands: r.commands.length });
        while (said(count(left)) && Date.now() < until) { await new Promise(resolve => setTimeout(resolve, 100)); left = await this.runningIn(p, limits.commandsRead); }
        requireThat(!said(count(left)), 'conflict', `${name} was not removed: ${said(count(left))} had not ended ${Math.round(limits.stopWaitMs / 1000)} s after being stopped. It is still listed; remove it again once they have ended.`, { running: count(left) });
      }
      // An Agent that has answered keeps its connection for a while; it ends with the removal.
      await this.conversations.release(p.id);
      this.workGraph.closeProject(p.id);
      this.visualLens.clearProject(p.id);
      return this.serial('projects', async () => {
        await this.state.remove(p, limits.kept);
        this.plugins.sourceFolders.delete(p.id);
        // Pages showing it are told, so each returns to the list of projects.
        for (const s of this.subscribers) if (s.projectId === p.id) { s.response.end('event: project.removed\ndata: {}\n\n'); this.subscribers.delete(s); }
        return { project: p, stopped };
      });
    }
    const p = await this.state.project(b.projectId, principal);
    const owners = this.plugins.project(p.root, p.id);
    const requests = new Requests(p, this.bridge, (type, subject) => this.emit(p, type, subject), this.config, owners);
    const workspace = new Workspace(p, owners, this.config.workspace, this.config.interactions, this.extensions);
    const interactions = new Interactions(p, owners, this.config.interactions);
    const routing = new TaskRouting(p, this.config.capabilityLimits?.maxReceipts, this.config.maxRetainedMetadataBytes);
    if (method.startsWith('extension.')) {
      if (contractRef) {
        const reader = new Discovery(this.plugins, p, principal, await routing.read(), await readJson<any[]>(path.join(await this.dataDir(p), 'bindings.json'), []));
        await reader.assertContract(method, contractRef);
      }
      if (method === 'extension.list') return this.extensions.list();
      if (method === 'extension.describe') return this.extensions.describe(b.pluginId);
      if (method === 'extension.content') return this.extensions.content(b.pluginId, b.expectedDigest, b.kind, b.entryId);
      if (method === 'extension.read') return this.extensions.read(b.invocationId, principal.id, p.id);
      if (method === 'extension.call') return this.extensions.call(b, principal.id, p.root, async (target, body, effect) => {
        requireThat(principal.methods.includes(target), 'scope', 'The caller has not been granted this Rho method.');
        requireThat(!body?.projectId || body.projectId === p.id, 'scope', 'A plugin cannot delegate into another project.');
        const request = readOperation(target, { ...body, projectId: p.id });
        requireThat(request.ok, 'invalid', 'Plugin delegated an invalid Rho request.');
        const capabilities = new Capabilities(this.plugins, p);
        const status = (await capabilities.operationStatus(principal, await capabilities.state())).find(op => op.method === target);
        requireThat(effect !== 'read' || (status?.effect ?? applicationEffects[target]) === 'read', 'scope', 'A read operation cannot delegate a mutating Rho method.');
        const run = () => this.dispatch(request.request, principal);
        return target.startsWith('kernel.') ? run() : this.serial(p.id, run);
      }, () => this.serial(p.id, () => this.emit(p, 'project.files.changed', p.id)));
    }

    // A person's own view of the folder they selected. The tab is confined to this one
    // project, so it may list that folder and open a text file from it; registering
    // resources and execution stay Agent/operator work.
    // One call answers "why does nothing work here", before any work is attempted,
    // and it changes nothing: no Host is started and no run is resumed.
    // The person owns the project, so they may see what it is running. The summary is
    // deliberately narrow: no request body, no code, no output text.
    if (method === 'project.runs') {
      const limit = Number(b.limit ?? 20);
      const all = await requests.all();
      const runs = [...all].sort((l, r) => r.acceptedAt.localeCompare(l.acceptedAt));
      return {
        runs: await Promise.all(runs.slice(0, limit).map(run => runFacts(p, run))),
        total: runs.length,
        truncated: runs.length > limit
      };
    }
    if (method === 'project.doctor') {
      return handleProjectDoctor({
        project: p,
        principal,
        stateDir: this.state.directory,
        bridge: this.bridge,
        plugins: this.plugins,
        requests,
        tornRestores: this.tornRestores,
        config: this.config,
      }, b);
    }
    if (method === 'project.entries') {
      requireThat(!b.overview, 'scope', 'The file overview is a browser observation.');
      return handleProjectEntries(p, b, this.config.nativeFolders?.maxEntries ?? 500);
    }
    if (method === 'project.paths') {
      const kernel = this.plugins.optional('kernel');
      return describeProjectPaths(p, {
        readPlaces: kernel?.readKernelPlacesCold ? root => kernel.readKernelPlacesCold(root) : undefined,
      });
    }
    if (method === 'project.openFile') {
      return handleProjectOpenFile(p, principal, owners, workspace, (proj, type, subject) => this.emit(proj, type, subject), b);
    }
    if (method === 'session.instructions') {
      requireThat(principal.id === localBrowserId || principal.id === 'operator', 'unauthorized', 'Only the person at this machine can read Agent setup instructions.');
      return connectionInstructions(p, this.state.directory);
    }
    if (method === 'session.grant') {
      requireThat(principal.id === 'operator', 'unauthorized', 'Only the local operator may provision a project-scoped session.');
      const file = path.join(this.state.directory, 'agent-' + digest(p.id + ':' + b.externalSessionId) + '.json');
      const connection = await this.agentConnection(p.id, b.externalSessionId, file, b.methods, undefined, b.profile);
      await this.emit(p, 'activity.changed', method);
      return { profile: connection.profile, connectionFile: file, projectId: p.id, methods: connection.methods, transport: 'stdio-mcp', externalSessionId: b.externalSessionId };
    }
    // The person's own Claude Code or Codex, outside Rho: the same grant the operator gives, kept
    // when it already exists so a connected session keeps its token, then the Agent's own `mcp add`.
    // The person does it from the page; whoever started the service, with `rho --grant --agent`.
    if (method === 'session.connect') {
      requireThat(principal.id === localBrowserId || principal.id === 'operator', 'unauthorized', 'Only the person at this machine can add Rho to their own Agent.');
      const agent = b.agent as OutsideAgent, file = path.join(this.state.directory, 'agent-' + digest(p.id + ':' + agent) + '.json');
      const id = 'agent:' + digest(p.id + ':' + agent).slice(0, 32), existing = this.state.principals.find(x => x.id === id);
      // A grant is kept while its connection still reaches this service with its token; otherwise
      // it is replaced, and a replacement the Agent then refuses is removed again.
      const connection = await fs.readFile(file, 'utf8').then(text => JSON.parse(text), () => null);
      const kept = !!existing && !(existing.expiresAt && Date.parse(existing.expiresAt) <= Date.now()) && connection?.url === this.url && typeof connection?.token === 'string' && digest(connection.token) === existing.tokenHash;
      // Refresh default methods in place (preserving the existing token when valid) so reconnecting
      // after a Rho upgrade immediately surfaces new capabilities such as graph.read and skill.list.
      const methods = (await this.agentConnection(p.id, agent, file, undefined, undefined, 'layered-business', { label: outsideLabel[agent] })).methods.length;
      const binary = agent === 'codex' ? this.config.codex ?? process.env.RHO_CODEX ?? 'codex' : this.config.claude ?? process.env.RHO_CLAUDE ?? 'claude';
      const added = await addToAgent(agent, binary, p.root, mcpName(p.root), mcpCommand(file), { ...connectLimits, ...this.config.connect }).catch(async error => {
        if (!kept) { await this.state.removePrincipal(id); await fs.rm(file, { force: true }); await this.emit(p, 'activity.changed', method); }
        throw error;
      });
      await this.state.markAdded(id, added);
      await this.emit(p, 'activity.changed', method);
      return { principal: id, label: outsideLabel[agent], methods, granted: !kept, added };
    }
    // The person at this machine talks to a conversation Rho started; Agents and narrower links
    // cannot start one, and an Agent started this way cannot start another.
    if (method.startsWith('agent.sessions.')) {
      requireThat(principal.id === localBrowserId, 'unauthorized', 'Agent session history belongs to the person at this machine.');
      if (method === 'agent.sessions.list') return this.agentSessions(p, { includeSubagents: Boolean(b?.includeSubagents) });
      const listed = (await this.agentSessions(p, { includeSubagents: true })).sessions.find(s => s.id === b.session);
      requireThat(listed, 'not_found', 'That Agent session is not in this project.');
      const nativeSessions = await import('@rho-workspace/plugin-agent/native-sessions');
      const read = nativeSessions.isNativeProducer(listed.producer)
        ? await nativeSessions.readNativeSession(p.root, b)
        : this.plugins.need('agent').readExternalSession(p.root, b);
      requireThat(read, 'not_found', 'That Agent session is no longer in this project.');
      return { ...read, session: { ...read.session, ...listed } };
    }
    if (method.startsWith('agent.skills.')) {
      requireThat(principal.id === localBrowserId || principal.id === 'operator', 'unauthorized', 'Installed Agent Skills belong to the person at this machine.');
      const localSkills = await import('@rho-workspace/plugin-agent/local-skills');
      if (method === 'agent.skills.list') return localSkills.listLocalAgentSkills(p.root);
      const read = localSkills.readLocalAgentSkill(p.root, b.id);
      requireThat(read, 'not_found', 'That local Skill is not available.');
      return read;
    }
    if (method === 'graph.read') {
      const ports = this.graphPorts(p, principal);
      if (principal.id === localBrowserId || principal.id === 'operator' ||
          (principal.methods.includes('action.lookup') && principal.methods.includes('resource.list'))) {
        ports.execution = this.config.executionSupport ?? {};
      }
      const result = await this.workGraph.read(p, b, ports);
      if (principal.id.startsWith('agent:')) {
        const [openNotes, pendingOps] = await Promise.all([
          readOpenAnnotationSummaries(p.root).catch(() => []),
          readColdManagedOperations(p.root).catch(() => []),
        ]);
        if (openNotes.length || pendingOps.length) {
          return { ...result, continuity: { openStickyNotes: openNotes.length, pendingManagedOps: pendingOps.length } };
        }
      }
      return result;
    }
    if (method === 'graph.digest') {
      return this.workGraph.digest(p, b.maxTokens, this.graphPorts(p, principal));
    }
    if (method === 'notes.append') {
      return handleNotesAppend({
        project: p,
        principal,
        owners,
        workGraph: this.workGraph,
        emit: (proj, type, subject) => this.emit(proj, type, subject),
      }, b);
    }
    if (method === 'project.graph.read') {
      requireThat(principal.id === localBrowserId || principal.id === 'operator', 'scope', 'Project work graph projection is available to the person at this machine.');
      const projection = await this.workGraph.projection(p, this.graphPorts(p));
      const { revision, claims, observationIssues, filesTruncated, truncatedDirs } = projection;
      if (b.knownRevision === revision) return { revision, unchanged: true };
      if (b.claimsOnly) return { revision, claimsOnly: true, claims, observationIssues, filesTruncated, truncatedDirs };
      if (!b.knownTurns) return projection;
      // No per-client server cache. Order also covers removals and insertions
      // in the middle when another source joins the timeline.
      const known = new Set(b.knownTurns);
      const turnOrder = projection.turns.map(turn => digest(JSON.stringify(turn)));
      return { ...projection, turnOrder, turns: projection.turns.filter((_, i) => !known.has(turnOrder[i])) };
    }
    if (method === 'project.work.read') {
      requireThat(principal.id === localBrowserId, 'scope', 'Project work is available to the person at this machine.');
      const agent = (await new Capabilities(this.plugins, p).state()).enabled.includes('agent') ? this.plugins.optional('agent') : null;
      let native: Awaited<ReturnType<NonNullable<typeof agent>['readAgentActivity']>> | null = null;
      if (agent) {
        const capability = await this.bridge.capability(p.root);
        if (capability.exitCode === 0 && capability.reply.value?.limits?.activity) {
          native = await agent.readAgentActivity(async (command, args) => {
            const result = await this.bridge.call(p.root, command, 'rho-agent-observe', undefined, args);
            requireThat(result.exitCode === 0 && result.reply.ok, 'unavailable', 'Native activity is unavailable.');
            return result.reply.value;
          }).catch(() => null);
        }
      }
      return projectWork({ project: p, cursor: (await this.events(p)).cursor, conversations: await this.conversations.work(p, b.limit),
        documents: await owners.documentSummaries(), activity: (await this.projectActivity(p)).entries,
        native, external: agent?.readExternalAcp(p.root), observed: agent?.listExternalSessions(p.root), readObserved: agent?.readExternalSession, inspect: agent?.observeSessionFiles });
    }
    if (method.startsWith('conversation.')) {
      requireThat(principal.id === localBrowserId, 'unauthorized', 'Conversations started in Rho belong to the person at this machine. Open Rho in a browser on this machine.');
      if (method === 'conversation.read') return this.conversations.read(p, b);
      if (method === 'conversation.permission') return this.conversations.permission(p, principal.id, b);
      if (method === 'conversation.stop') return this.conversations.stop(p, principal.id, b);
      if (method === 'conversation.decide') return this.conversations.decide(p, principal.id, b);
      if (method === 'conversation.list') return { conversations: await this.conversations.list(p, b) };
      if (method === 'conversation.trash') return this.conversations.trash(p, principal.id, b);
      if (method === 'conversation.restore') return this.conversations.restore(p, b);
      if (method === 'conversation.delete') return this.conversations.delete(p, principal.id, b);
      if (method === 'conversation.settings.read') return this.conversations.settings();
      this.plugins.need('agent');
      if (method === 'conversation.start' && b.continue) {
        const listed = (await this.agentSessions(p)).sessions.find(s => s.id === b.continue.session);
        requireThat(listed, 'not_found', 'That Agent session is not in this project. Nothing was sent.');
        const mode: 'native' | 'context-fork' = b.continue.mode === 'context-fork' ? 'context-fork' : 'native';
        const fallbackWhere = listed.producer === 'dsh' ? 'DeepSeek Harness' : listed.producer === 'opencode' ? 'OpenCode' : listed.producer === 'antigravity' ? 'Antigravity' : 'another window';
        if (mode === 'context-fork') {
          const nativeSessions = await import('@rho-workspace/plugin-agent/native-sessions');
          const read = nativeSessions.isNativeProducer(listed.producer)
            ? await nativeSessions.readNativeSession(p.root, { session: listed.id, limit: 40 }).catch(() => null)
            : (() => { try { return this.plugins.need('agent').readExternalSession(p.root, { session: listed.id, limit: 40 }); } catch { return null; } })();
          const contextSeed = packExternalContinuation(
            read ? { session: { ...read.session, ...listed }, turns: read.turns } : { session: listed, turns: [] },
            this.conversations.limits,
          );
          const autoTarget = b.backend === 'acp:opencode'
            ? await this.conversations.acpBackendForProducer('opencode')
            : b.backend === 'acp:antigravity'
              ? await this.conversations.acpBackendForProducer('antigravity')
              : null;
          return this.conversations.start(p, principal.id, {
            ...b,
            continue: {
              producer: listed.producer as 'claude-code' | 'codex' | 'dsh' | 'opencode' | 'antigravity',
              sessionId: listed.sessionId,
              externalId: listed.id,
              title: listed.title,
              where: listed.where ?? fallbackWhere,
              copy: true,
              mode: 'context-fork',
              ...(b.backend ? { backend: b.backend } : {}),
              ...(autoTarget?.command ? { command: autoTarget.command } : {}),
              contextSeed,
            },
          });
        }
        requireThat(listed.continueWith, 'condition', listed.producer === 'dsh'
          ? 'Rho continues DeepSeek Harness sessions through Harness\'s ACP command. Add DeepSeek Harness under Agents in Rho, or continue a copy with mode: "context-fork". Nothing was sent.'
          : listed.producer === 'antigravity'
          ? 'Native Antigravity ACP continuation requires the `agy` CLI (`agy acp`). Install `agy`, or continue a copy in Rho with mode: "context-fork". Nothing was sent.'
          : listed.producer === 'opencode'
          ? 'Native OpenCode ACP continuation requires the `opencode` CLI (`opencode acp`). Install `opencode`, or continue a copy in Rho with mode: "context-fork". Nothing was sent.'
          : 'Rho cannot natively continue this Agent\'s sessions. Continue a copy with mode: "context-fork". Nothing was sent.');
        requireThat(!listed.conversationId || b.continue.copy, 'conflict', 'This session already continues as a conversation here. Open it to send your message.');
        requireThat(!b.continue.copy || listed.producer !== 'dsh', 'condition', 'DeepSeek Harness cannot natively fork a session. Continue it in place once it is not answering, or use mode: "context-fork". Nothing was sent.');
        requireThat(!listed.open || b.continue.copy || (listed.producer !== 'dsh' && listed.producer !== 'opencode' && listed.producer !== 'antigravity'), 'condition',
          `${listed.open?.where ?? fallbackWhere} is active in this session now. Wait until it finishes, or continue a copy. Nothing was sent.`,
          { heldBy: listed.open?.where ?? fallbackWhere });
        const producerTarget = listed.producer === 'dsh' || listed.producer === 'opencode' || listed.producer === 'antigravity'
          ? await this.conversations.acpBackendForProducer(listed.producer)
          : null;
        return this.conversations.start(p, principal.id, {
          ...b,
          continue: {
            producer: listed.producer as 'claude-code' | 'codex' | 'dsh' | 'opencode' | 'antigravity',
            sessionId: listed.sessionId,
            externalId: listed.id,
            title: listed.title,
            where: listed.where ?? fallbackWhere,
            copy: !!b.continue.copy,
            mode: 'native',
            backend: listed.continueWith as any,
            ...(producerTarget?.command ? { command: producerTarget.command } : {}),
          },
        });
      }
      if (method === 'conversation.start') return this.conversations.start(p, principal.id, b);
      if (method === 'conversation.send') {
        // Guard concurrent external activity on Harness, OpenCode and Antigravity sessions.
        const listed = (await this.agentSessions(p)).sessions.find(
          s => s.conversationId === b.conversationId && (s.producer === 'dsh' || s.producer === 'opencode' || s.producer === 'antigravity'),
        );
        requireThat(!listed?.open, 'condition', `${listed?.open?.where ?? 'Another window'} is answering in this session now. Send once that turn ends. Nothing was sent.`, { heldBy: listed?.open?.where ?? null });
        return this.conversations.send(p, principal.id, b);
      }
      if (method === 'conversation.configure') return this.conversations.configure(p, principal.id, b);
      if (method === 'conversation.settings.update') return this.conversations.updateSettings(b);
      if (method === 'conversation.settings.check') return this.conversations.check(p, b);
      if (method === 'conversation.agents.add') return this.conversations.addAgent(p, b);
      if (method === 'conversation.agents.remove') return this.conversations.removeAgent(b);
    }
    const capabilities = new Capabilities(this.plugins, p);
    const runtimeResult = await handleRuntimeDispatch({
      project: p,
      principal,
      capabilities,
      hosts: this.hosts,
      owners,
      emit: (proj, type, subject, principalId) => this.emit(proj, type, subject, principalId),
      openAnnotationHints: (projectOwners, principalId, target) => this.openAnnotationHints(projectOwners, principalId, target),
    }, method, b);
    if (runtimeResult.handled) return runtimeResult.value;
    if (method === 'capability.index' || method === 'capability.resolve' || contractRef) {
      const route = await routing.read(), bindings = await readJson<any[]>(path.join(await this.dataDir(p), 'bindings.json'), []);
      const reader = new Discovery(this.plugins, p, principal, route, bindings);
      if (contractRef) { requireThat(/^[a-f0-9]{64}$/.test(contractRef), 'invalid', 'Malformed selected contract reference.'); await reader.assertContract(method, contractRef); }
      if (method === 'capability.index') return reader.index(b);
      if (method === 'capability.resolve') return reader.resolve(b);
    }
    if (method === 'capability.list') return { ...await capabilities.catalog(principal), host: await this.bridge.capability(p.root) };
    if (method === 'capability.configure') { const result = await capabilities.configure(b, principal.id); await this.emit(p, 'capability.changed', p.id); return result; }
    if (method === 'skill.list') return capabilities.skills(principal);
    if (method === 'skill.read') return capabilities.readSkill(principal, b.skillId, b.expectedDigest);
    if (method === 'view.observe' || method === 'view.observations.read') {
      requireThat(principal.id === 'operator' || principal.kind === 'browser', 'unauthorized', 'Only the scoped renderer may submit or inspect DOM receipts.');
      if (method === 'view.observe') requireThat(principal.kind === 'browser', 'unauthorized', 'DOM observations require the authenticated browser tab; operator diagnostics are read-only.');
      const route = await routing.read();
      requireThat(route?.taskId === b.taskId && route.compositionId === b.compositionId && (principal.id === 'operator' || b.clientId === principal.id), 'scope', 'Visibility request belongs to another task or renderer.');
      const display = new Presentation(p, workspace, this.config.presentationWitness, this.config.visibility);
      if (method === 'view.observations.read') return display.read(b, principal.id);
      if (b.evidence === 'dom-visible') requireThat(await capabilities.isAvailable('data.page'), 'unavailable', 'Visible table evidence needs the currently enabled Tables owner.');
      const renderer = await readJson<any>(path.join(this.config.webRoot ?? webRoot, 'renderer.json'), null);
      requireThat(renderer?.rendererBuild === b.rendererBuild, 'condition', 'DOM receipt renderer differs from the selected browser build.');
      return display.observe(b, principal.id, route);
    }
    // Source ports see the same effective project selection as direct methods.
    // Thus a composition/context cannot use a disabled provider indirectly.
    // A byte page uses only Files. The same contract, caller and project
    // checks apply on every page without constructing six unrelated views.
    if (method === 'resource.read') {
      await capabilities.assertAvailable(method, principal);
      return owners.need('files').read(b.resource, b.offset, b.maxBytes, b.snapshotCursor, principal.id);
    }
    const selection = await capabilities.state();
    for (const [port, method] of Object.entries({ documents: 'document.read', files: 'resource.read', tables: 'data.page', charts: 'data.plot', media: 'media.describe', objects: 'object.read', annotations: 'annotation.read' })) {
      if (!await capabilities.isAvailable(method, selection)) (owners as any)[port] = undefined;
    }
    if (method === 'workspace.observe' || method === 'workspace.enhance') {
      await capabilities.assertAvailable(method, principal);
      const route = await routing.read(), binding = (await readJson<any[]>(path.join(await this.dataDir(p), 'bindings.json'), [])).find(x => x.id === route?.presenter?.bindingId);
      requireThat(principal.profile === 'layered-presentation' && binding?.principal === principal.id && binding.attachment?.role === 'presentation' && route.taskId === b.taskId && route.compositionId === b.compositionId, 'scope', 'This principal is not the assigned presenter for this task/layout.');
      const display = new Presentation(p, workspace, this.config.presentationWitness, this.config.visibility);
      if (method === 'workspace.observe') return display.projection(b, route, principal.id);
      requireThat(b.presenterBindingId === binding.id, 'scope', 'Enhancement names another presentation binding.');
      const result = await display.enhance(b, route, principal.id); await this.emit(p, 'composition.changed', b.compositionId); return result;
    }
    if (method === 'task.routing.put') {
      requireThat(principal.id === 'operator', 'unauthorized', 'Only the existing control plane assigns tasks.');
      requireThat(await capabilities.isAvailable('binding.open', selection), 'unavailable', 'Enable the selected Agent entry before assigning native task routing.');
      const bindings = await readJson<any[]>(path.join(await this.dataDir(p), 'bindings.json'), []);
      owners.need('agent');
      if (!await routing.read()) await new (this.plugins.need('agent').NativeActivity)(p.root, p.id, this.config.agentNativeActivity).initialize();
      const result = await routing.put(b, principal.id, bindings);
      await this.emit(p, 'task.routing.changed', b.taskId); return result;
    }
    // Redelivery of a retained native intent is an observation, even after its
    // provider is disabled. Requests verifies the complete original payload.
    const retainedSubmit = ['action.submit', 'requirements.prepare'].includes(method) && await requests.lookup(principal, b.operationId).then(() => true, e => { if (e.code === 'ENOENT') return false; throw e; });
    if (!retainedSubmit) await capabilities.assertAvailable(method, principal);
    if (method === 'notes.branches' || method === 'notes.propose' || method === 'notes.merge') {
      if (method === 'notes.propose' && b.sources?.length) await capabilities.assertAvailable('resource.read', principal);
      const result = await handleNoteBranches(p, principal, owners, method, b, this.config.noteBranches);
      if (method !== 'notes.branches') await this.emit(p, 'notes.changed', b.changeId);
      return result;
    }
    if (method === 'requirements.check') return this.plugins.need('requirements').checkRequirements(p.root, b.requirements, this.bridge.rscript);
    if (method === 'requirements.prepare') return publicOperation(await requests.submit(principal, b, true));
    if (method === 'action.submit') return publicOperation(await requests.submit(principal, b));
    if (method === 'action.lookup') return publicOperation(await requests.lookup(principal, b.operationId, true));
    if (method === 'action.observe') return publicOperation(await requests.observe(principal, b.operationId));
    if (method === 'action.retry') return publicOperation(await requests.retry(principal, b.operationId));
    if (method === 'action.cancel') return publicOperation(await requests.cancel(principal, b.operationId));
    if (method === 'action.output') return requests.output(principal, b.operationId, b.stream, b.offset, b.maxBytes);
    if (method === 'action.list') return (await requests.list(principal)).map(publicOperation);
    // Both register the run's declared outputs; a tab shows them once it reads the snapshot again.
    if (method === 'resource.list') {
      if (b.operationId) {
        const result = await requests.artifacts(principal, b.operationId);
        await this.emit(p, 'resource.changed', b.operationId);
        return result;
      }
      const { resources, observationIssues } = await owners.need('files').observeCatalog();
      return { resources: resources.map(publicResource), integrity: { state: 'not-applicable' }, domain: { state: 'unchecked' },
        ...(observationIssues ? { observationIssues } : {}) };
    }
    if (method === 'artifact.check') { const result = await requests.check(principal, b.operationId); await this.emit(p, 'resource.changed', b.operationId); return result; }
    if (method === 'action.export') {
      const run = await requests.lookup(principal, b.operationId, true), files = owners.need('files');
      const exported = await exportRun(p, run, { destination: b.destination, unsaved: b.unsaved, documents: owners.documents, resources: await files.list(), maxFileBytes: files.limits.maxFileBytes,
        sourceFile: async relative => (await files.sourceFile(relative)).file, submittedBy: authorKind(run.principal), exit: exitWords(run.native?.status?.Finished?.exit), projectName: p.name ?? path.basename(p.root) });
      await this.emit(p, 'project.files.changed', p.id);
      return exported;
    }
    if (method.startsWith('agent.activity.')) {
      owners.need('agent');
      const agent = this.plugins.need('agent');
      if (method === 'agent.activity.read') {
        const capability = await this.bridge.capability(p.root);
        requireThat(capability.exitCode === 0 && capability.reply.value?.limits?.activity, 'unavailable', 'The project activity Host is unavailable or lacks the selected activity capability. Reconnect observes it without starting or restarting it.');
        return agent.readAgentActivity(async (command, args) => {
          const result = await this.bridge.call(p.root, command, 'rho-agent-observe', undefined, args);
          requireThat(result.exitCode === 0 && result.reply.ok, 'unavailable', 'Activity could not be read. Preserve the original session and reconnect to its Host.');
          return result.reply.value;
        }, b.streamId, b.after);
      }
      if (method === 'agent.activity.outputs') return agent.activityOutputs(p.root, b.directory);
      if (method === 'agent.activity.capture') {
        const files = owners.need('files');
        const capture = { restore: files.restore.bind(files), captureBytes: files.captureBytes.bind(files), validateDeclaration: (declaration: Parameters<typeof files.validateDeclaration>[0]) => {
          requireThat(selection.enabled.includes(declaration.kind === 'table' ? 'tables' : 'media'), 'unavailable', 'Enable the output type owner before opening this file.');
          files.validateDeclaration(declaration);
        } };
        const maximum = Math.min(files.limits.maxFileBytes, files.limits.maxCsvSnapshotBytes);
        const result = await agent.captureActivityArtifact(p.root, p.id, b.path, b.expectedDigest, capture,
          owners.tables ? (data, relative) => this.plugins.need('tables').lexicalCsvDeclaration(data, relative, maximum) : undefined, maximum);
        await this.emit(p, 'resource.changed', result.id); return result;
      }
    }
    if (method === 'evidence.preview' || method === 'evidence.export') {
      requireThat(principal.id === localBrowserId, 'scope', 'Only the person at this machine selects an evidence export.');
      const exporter = new EvidenceExporter(p.root, { thread: id => owners.need('annotations').read(id), resources: () => owners.need('files').list(), bytes: ref => owners.need('files').bytes(ref), observations: id => this.conversations.reviewEvidence(p,id), ...(owners.tables?{table: (ref: any) => owners.need('tables').page(ref,0,200)}:{}) },this.config.evidence);
      return method === 'evidence.preview' ? exporter.preview(b.annotationId) : exporter.export(b);
    }
    if (method === 'visual.session.sync') {
      requireThat(principal.id === localBrowserId, 'scope', 'Only the local browser tab can sync live visual session state.');
      return this.visualLens.syncSession(p, b);
    }
    if (method === 'visual.read') {
      try {
        const isScan = b.mode === 'scan' || Boolean(b.preset) || Boolean(b.targets?.length);
        let scanContext: import('./visual/scan.js').AgentScanContext | undefined;
        if (isScan) {
          const [openNotes, synced] = await Promise.all([
            readOpenAnnotationSummaries(p.root).catch(() => []),
            this.workGraph.syncProject(p, this.graphPorts(p, principal)).catch(() => null),
          ]);
          scanContext = {
            openNotes,
            perspective: synced?.hot?.perspective ?? null,
          };
        }
        return await this.visualLens.read(this.url, p, b, scanContext);
      } catch (error) {
        if (error instanceof CaptureError) {
          const kind = error.kind === 'busy' ? 'conflict'
            : error.kind === 'usage' ? 'invalid'
            : error.kind === 'limit' ? 'limit'
            : ['browser_missing', 'encoder_missing', 'unreachable'].includes(error.kind) ? 'unavailable'
            : 'condition';
          throw new Fault(kind, error.message, { visualKind: error.kind, next: error.next });
        }
        throw error;
      }
    }
    if (method === 'capture.export') {
      return handleCaptureExport(this.url, p, principal, b);
    }
    if (method === 'project.tableSnapshot') {
      requireThat(principal.id === localBrowserId, 'scope', 'Only the local browser can open a saved file as a table.');
      const files = owners.need('files');
      owners.need('tables');
      const { r, data } = await files.bytes(b.resource);
      const relative = r.provenance.originalPath;
      requireThat(r.kind === 'file' && r.availability === 'available' && r.provenance.source === 'captured-observation'
        && typeof relative === 'string' && /\.(csv|tsv|tab)$/i.test(relative), 'invalid', 'Select an available CSV or TSV file capture.');
      const maximum = Math.min(files.limits.maxFileBytes, files.limits.maxCsvSnapshotBytes);
      const declaration = this.plugins.need('tables').lexicalCsvDeclaration(data, relative, maximum);
      const result = await files.captureBytes(data, declaration, { kind: 'resource', resource: b.resource }, r.version);
      await this.emit(p, 'resource.changed', result.id);
      return result;
    }
    if (method === 'resource.capture') {
      const files = owners.need('files');
      let result;
      if (b.document) {
        const snapshot = await owners.need('documents').snapshot(b.document.documentId, b.document.version);
        requireThat(!b.declaration, 'invalid', 'Buffer captures use their document path and text format.');
        result = await files.captureBytes(Buffer.from(snapshot.code), { path: String(snapshot.source.path), kind: 'file', format: { mimeType: 'text/plain' } }, snapshot.source, b.expectedDigest);
      } else result = await files.capture(b.path, { expectedDigest: b.expectedDigest, declaration: b.declaration });
      await this.emit(p, 'resource.changed', result.id); return result;
    }
    if (method === 'resource.register') {
      requireThat(!b.declaration.path.split('/').some((part: string) => ['.rho', '.git'].includes(part)), 'scope', 'Register a project file outside internal state.');
      const registered = publicResource(await owners.need('files').register(b.declaration.path, { operationId: 'registration:' + digest(canonical(b.declaration)), registeredBy: principal.id }, 'available', {}, b.declaration, b.expectedDigest));
      await this.emit(p, 'resource.changed', registered.id); return registered;
    }
    if (method === 'object.read') return owners.need('objects').read(b.resource);
    if (method === 'media.describe') return owners.need('media').describe(b.resource);
    if (method === 'data.page') {
      const page = await owners.need('tables').page(b.resource, b.offset, b.limit, b.sort, b.filter);
      if (principal.id.startsWith('agent:')) {
        const hints = await this.openAnnotationHints(owners, principal.id, { resource: b.resource, path: page.resource?.path });
        if (hints.length) return { ...page, openAnnotations: hints };
      }
      return page;
    }
    if (method === 'data.plot') return owners.need('charts').plot(b.resource, b.x, b.y, b.maxPoints, b.keyColumn);
    if (method === 'data.compare') {
      const compared = await owners.need('tables').compare(b.left, b.right, b.options);
      await this.emit(p, 'resource.changed', compared.id);
      return compared;
    }
    if (['composition.apply', 'composition.undo', 'composition.delete', 'view.protection.set'].includes(method)) {
      if (method === 'composition.delete' && (await routing.read())?.compositionId === b.compositionId) {
        const retained = await workspace.read(b.compositionId);
        requireThat(retained.receipts?.some((r: any) => r.changeId === b.changeId), 'condition', 'An active task uses this layout.');
      }
      const result = await workspace.apply(b, principal.id, method === 'composition.undo' ? 'undo' : method === 'composition.delete' ? 'delete' : method === 'view.protection.set' ? 'protect' : 'apply');
      const route = await routing.read();
      if (route) {
        try { result.witness = await new Presentation(p, workspace, this.config.presentationWitness, this.config.visibility).captureLayout(result, route); result.witnessState = result.witness ? 'retained' : 'expired'; }
        catch { result.witness = null; result.witnessState = 'pending'; }
        result.commitVersion = result.receipt.version; result.currentVersion = result.version;
      }
      await this.emit(p, 'composition.changed', b.compositionId); return result;
    }
    if (method.startsWith('task.map.')) {
      const map = new TaskMap(p, this.config.taskMap);
      if (method === 'task.map.read') return map.read();
      // The Agent declares what the task is; people answer for their own screen.
      if (method === 'task.map.declare') requireThat(principal.kind !== 'browser', 'unauthorized', 'Only the Agent declares task items and their words.');
      if (method === 'task.map.respond') requireThat(principal.kind === 'browser', 'unauthorized', 'Only a person in a browser tab pins, reverts or answers suggestions.');
      const result = method === 'task.map.declare' ? await map.declare(b, principal.id) : method === 'task.map.present' ? await map.present(b, principal.id, principal.kind === 'browser') : await map.respond(b, principal.id);
      await this.emit(p, 'task.map.changed', p.id); return result;
    }
    if (method === 'interaction.selection.read') return interactions.read(b.scope, principal.id);
    if (method === 'interaction.selection.set') {
      const result = await interactions.set(b, principal.id); await this.emit(p, 'interaction.selection.changed', result.key, b.scope.kind === 'shared' ? undefined : principal.id); return result;
    }
    if (method.startsWith('annotation.')) {
      const a = owners.need('annotations');
      if (method === 'annotation.read') {
        const before = principal.id.startsWith('agent:') ? (await a.state()).find((t: any) => t.annotationId === b.annotationId) : null;
        const result = await a.read(b.annotationId, principal.id);
        if (principal.id.startsWith('agent:') && before) {
          const prevRead = (before.reads ?? []).find((r: any) => r.principal === principal.id);
          if (!prevRead || prevRead.versionRead < before.version) await this.emit(p, 'annotation.changed', b.annotationId);
        }
        return result;
      }
      if (method === 'annotation.list') return a.list();
      if (method === 'annotation.decide') requireThat(principal.kind === 'browser', 'unauthorized', 'Only a browser person records a review decision.');
      const result = method === 'annotation.decide'
        ? await a.decide(b, principal.id, true)
        : method === 'annotation.delete'
          ? await a.delete(b, principal.id, principal.kind === 'browser' || principal.id === 'operator')
          : method === 'annotation.create'
            ? await a.create(b, principal.id)
            : method === 'annotation.update'
              ? await a.update(b, principal.id, principal.id === localBrowserId || principal.id === 'operator')
              : await a.reply(b, principal.id);
      await this.emit(p, 'annotation.changed', b.annotationId); return result;
    }
    if (method === 'workspace.preview.set') {
      const result = await owners.need('agent').setPreview(principal.id, b);
      await this.emit(p, 'preview.changed', result.previewId); return result;
    }
    if (method === 'workspace.preview.clear') {
      const result = await owners.need('agent').clearPreview(principal.id, b.previewId, principal.id === localBrowserId);
      if (result.cleared > 0) await this.emit(p, 'preview.changed', b.previewId ?? principal.id);
      return result;
    }
    if (method === 'composition.put') { const result = await workspace.put(b); await this.emit(p, 'composition.changed', b.compositionId); return result; }
    if (method === 'composition.read') return workspace.read(b.compositionId);
    if (method === 'view.close') { const result = await workspace.closeView(b.compositionId, b.viewId, b.expectedVersion, b.changeId, principal.id); await this.emit(p, 'view.closed', b.viewId); return result; }
    if (['workspace.save', 'workspace.export', 'workspace.restore'].includes(method)) requireThat(!await routing.read(), 'condition', 'Existing workspace formats omit active native-task metadata/history; do not claim a complete checkpoint or restore over it.');
    if (method === 'workspace.save') return workspace.save(b.format);
    if (method === 'workspace.export') return workspace.export(b.destination, b.format);
    if (method === 'workspace.restore') {
      return handleWorkspaceRestore({
        project: p,
        principal,
        stateDir: this.state.directory,
        limits: { ...projectRemovalLimits, ...this.config.projectRemoval },
        workspace,
        conversations: this.conversations,
        hosts: this.hosts,
        barrier: this.barrier,
        workGraph: this.workGraph,
        visualLens: this.visualLens,
        tornRestores: this.tornRestores,
        isReadOnlyMethod: isReadOnlyApiMethod,
        runningIn: (proj, commandsRead) => this.runningIn(proj, commandsRead),
        agentSessions: proj => this.agentSessions(proj),
        projectActivity: proj => this.projectActivity(proj),
        readExternalAcp: proj => this.plugins.optional('agent')?.readExternalAcp(proj.root) ?? null,
        emit: (proj, type, subject) => this.emit(proj, type, subject),
      }, b);
    }
    if (method === 'selection.set') {
      const data = await owners.need('tables').rows(b.resource);
      requireThat(data.entityKey, 'condition', 'Selection requires an explicit unique key and namespace.');
      requireThat(b.entities.every((id: string) => data.rows.some(r => r[data.entityKey!] === id)), 'stale', 'One or more selected entities are absent from this resource version.');
      const selection = { resource: b.resource, entities: [...new Set(b.entities)], namespace: data.namespace, at: now() };
      await atomicJson(path.join(await this.dataDir(p), 'selection.json'), selection); await this.emit(p, 'selection.changed', b.resource.id); return selection;
    }
    if (method.startsWith('document.')) {
      const d = owners.need('documents'); let result;
      // A local document grant alone must never confer access to a server.
      const serverIO: import('@rho-workspace/plugin-documents').ServerDocumentIO | undefined =
        principal.id === localBrowserId || principal.id === 'operator' ? async (server, file, maximum, write) => {
          await capabilities.assertAvailable('kernel.place.list', principal);
          return this.hosts.kernelFor(p).serverDocument(server, file, maximum, write);
        } : undefined;
      if (method === 'document.open') {
        result = await d.open(b.path, principal.id, b.server, serverIO);
        if (b.server || principal.id.startsWith('agent:')) await this.emit(p, 'document.changed', result.id);
      }
      if (method === 'document.read') {
        result = await d.read(b.documentId);
        if (principal.id.startsWith('agent:')) {
          const hints = await this.openAnnotationHints(owners, principal.id, { documentId: b.documentId, path: result?.path });
          if (hints.length) result = { ...result, openAnnotations: hints };
        }
      }
      const change = b.changeId === undefined ? undefined : { changeId: b.changeId, expectedRevision: b.expectedRevision };
      if (principal.kind === 'browser' && method === 'document.undo') requireThat(false, 'unavailable', 'Browser undo uses document.undoOwn; global undo is not a keyboard action.');
      if (principal.kind === 'browser' && ['document.edit', 'document.undoOwn', 'document.revert', 'document.save', 'document.abandonSave'].includes(method)) requireThat(change, 'invalid', 'Browser document writes require changeId and expectedRevision.');
      if (method === 'document.edit') result = await d.edit(b.documentId, b.expectedVersion, b.edits, b.undoGroup, principal.id, change);
      if (method === 'document.undo') result = await d.undo(b.documentId, b.expectedVersion, principal.id, change);
      if (method === 'document.undoOwn') result = await d.undoOwn(b.documentId, b.expectedVersion, principal.id, change!);
      if (method === 'document.revert') result = await d.revert(b.documentId, b.expectedVersion, b.targetChangeId, principal.id, change!);
      if (method === 'document.history') result = await d.history(b.documentId);
      if (method === 'document.change.read') result = await d.readChange(b.documentId, b.targetChangeId);
      if (method === 'document.save') result = await d.save(b.documentId, b.expectedVersion, b.expectedDiskDigest, principal.id, change, serverIO);
      if (method === 'document.abandonSave') result = await d.abandonSave(b.documentId, b.expectedVersion, b.pendingRequestDigest, principal.id, change!);
      if (!['document.read', 'document.open', 'document.history', 'document.change.read'].includes(method)) await this.emit(p, 'document.changed', b.documentId);
      return result;
    }
    if (method === 'binding.activity.append' || method === 'binding.activity' && b.source === 'native') {
      owners.need('agent');
      const route = await routing.read();
      requireThat(route?.taskId === b.taskId, 'scope', 'Native activity belongs to the configured task.');
      const native = new (this.plugins.need('agent').NativeActivity)(p.root, p.id, this.config.agentNativeActivity);
      if (method === 'binding.activity') {
        const participants = await readJson<any[]>(path.join(await this.dataDir(p), 'bindings.json'), []);
        requireThat(principal.id === 'operator' || route.participants.some((x: any) => participants.some(v => v.id === x.bindingId && v.principal === principal.id && v.attachment?.role === 'business')), 'scope', 'This principal cannot read the task native history.');
        return native.read(b.query);
      }
      const registration = this.nativeAdapters.get(p.id + ':' + b.adapterId);
      requireThat(registration && registration.adapterPrincipal === principal.id && registration.taskId === b.taskId, 'unauthorized', 'Only the registered native adapter may append these observations.');
      const binding = (await readJson<any[]>(path.join(await this.dataDir(p), 'bindings.json'), [])).find(x => x.id === b.bindingId);
      requireThat(binding?.principal === registration.principal && binding.externalSessionId === registration.externalSessionId && binding.attachment?.adapterRegistrationId === b.adapterId && route.participants.some((x: any) => x.bindingId === b.bindingId), 'scope', 'Native event binding/session/task association changed.');
      requireThat(b.events.every((e: any) => e.kind !== 'artifact.ready' || e.output.policyRef === route.policyRef), 'condition', 'Output policy does not match the configured task.');
      requireThat(binding.attachment.role === 'business' || b.events.every((e: any) => e.kind !== 'artifact.ready'), 'scope', 'Presentation observers cannot publish business artifacts.');
      const result = await native.append(b);
      if (await routing.feedbackInitialized()) for (const event of b.events) if (event.kind === 'tool.returned' && event.fetchId) await this.feedback(p, owners).returnedFetch(b.bindingId, event.fetchId, event.nativeToolUseId, event.at);
      // A real artifact hint is the trigger. No model, timer or later polling
      // call is required between owner validation and base composition.
      for (const accepted of result.accepted) if (b.events.some((e: any) => e.sourceSeq === accepted.sourceSeq && e.kind === 'artifact.ready')) {
        try { await this.observeNativeOutputLocked(p, accepted.eventId); }
        catch (e) { /* Source receipt remains authoritative; explicit re-observation can reconcile presentation. */ }
      }
      await this.emit(p, 'binding.native.changed', b.taskId); return result;
    }
    if (method === 'binding.activity') return owners.need('agent').activity(principal.id);
    if (method === 'binding.list') return owners.need('agent').bindings(principal.id);
    if (method.startsWith('binding.')) {
      if (b.attachment) {
        const registration = this.nativeAdapters.get(p.id + ':' + b.attachment.adapterRegistrationId);
        requireThat(registration?.principal === principal.id && registration.externalSessionId === b.externalSessionId && registration.taskId === b.attachment.taskId && b.attachment.role === (principal.profile === 'layered-presentation' ? 'presentation' : 'business') && canonical(registration.transportCapabilities) === canonical(b.attachment.transportCapabilities), 'scope', 'Attachment needs matching registered native evidence, role and capabilities.');
      }
      const result = await owners.need('agent').binding(method, principal.id, b.externalSessionId, b.attachment);
      await this.emit(p, 'binding.changed', result.id); return result;
    }
    if (method.startsWith('feedback.')) {
      requireThat(await routing.feedbackInitialized(), 'unavailable', 'Select feedback for this task before using it.');
      const delivery = this.feedback(p, owners), route = await routing.read();
      requireThat(route?.taskId === b.taskId, 'scope', 'Feedback belongs to another task.');
      if (method === 'feedback.submit') {
        requireThat(principal.kind === 'browser', 'unauthorized', 'Feedback submission uses the authenticated teacher tab.');
        if (b.relatedDocumentId) await owners.need('documents').read(b.relatedDocumentId);
        const result = await delivery.submit(b, principal.id, route); await this.emit(p, 'feedback.changed', b.submissionId); return result;
      }
      if (method === 'feedback.read') {
        const result = await delivery.read(b, principal.id); await this.emit(p, 'feedback.changed', b.deliveryId); return result;
      }
      return delivery.status(b, principal.id, principal.id === 'operator');
    }
    if (method === 'context.create') {
      const facts = b.run ? { run: await runContext(p, requests, principal, b.run.operationId) } : {};
      const result = await owners.need('agent').createContext(b, principal.id, facts); await this.emit(p, 'context.changed', result.contextId, principal.id); return result;
    }
    if (method === 'context.read') {
      if (await routing.feedbackInitialized()) {
        const targetId = await this.feedback(p, owners).contextTarget(b.contextId);
        if (targetId) {
          const binding = (await readJson<any[]>(path.join(await this.dataDir(p), 'bindings.json'), [])).find(x => x.id === targetId);
          requireThat(binding?.principal === principal.id, 'scope', 'This context belongs to the original business binding.');
          throw new Fault('condition', 'Use feedback.read with the original delivery and fetch ID to retain its exact receipt.');
        }
      }
      const result = await owners.need('agent').readContext(b.contextId, principal.id); await this.emit(p, 'context.changed', result.contextId, principal.id); if (result.principal !== principal.id) await this.emit(p, 'context.changed', result.contextId, result.principal); return result;
    }
    if (method === 'observation.snapshot') {
      // Pin the resume point before gathering facts. Concurrent changes stay
      // eligible for replay even when this request observes only part of them.
      const log = await this.events(p);
      const catalog = await capabilities.catalog(principal);
      const fingerprint = catalogDigest(catalog);
      const reuse = b.knownCatalogDigest === fingerprint;
      const base = { cursor: log.cursor, catalogDigest: fingerprint };
      if (reuse && b.activityAfter !== undefined && onlyReadActivity(log, b.activityAfter)) {
        const activity = await this.projectActivity(p);
        return { ...base, activity, agents: this.agentSummaries(p, activity), refresh: 'activity', ...(b.includeHost ? { host: await this.bridge.capability(p.root) } : {}) };
      }
      const interval = b.after === undefined ? null : changedParts(log, b.after, principal.id);
      const selective = b.after === undefined ? b.parts !== undefined : reuse && !!interval;
      const parts = new Set<string>([...b.parts ?? [], ...interval?.parts ?? []]);
      const wants = (part: string) => !selective || parts.has(part);
      const result: Record<string, unknown> = { ...base };
      if (selective) Object.assign(result, { refresh: 'parts', changes: interval?.changes ?? [] });
      else if (reuse && b.after === undefined) result.refresh = 'workspace';
      if (selective ? parts.has('catalog') : !reuse || b.after !== undefined) result.catalog = catalog;
      if (wants('project')) result.project = p;
      if (wants('agents') || wants('activity')) {
        const activity = await this.projectActivity(p);
        if (wants('activity')) result.activity = activity;
        if (wants('agents')) result.agents = this.agentSummaries(p, activity);
      }
      const issues: string[] = [];
      if (wants('operations') || wants('observationIssues')) {
        const runs = await requests.list(principal, issues);
        if (wants('operations')) result.operations = runs.map(publicOperation);
      }
      if (wants('resources') || wants('observationIssues')) {
        const resources = await owners.retainedResources(issues);
        if (wants('resources')) result.resources = resources.map(publicResource);
      }
      if (wants('observationIssues') && (selective || issues.length)) result.observationIssues = [...new Set(issues)];
      if (wants('documents')) result.documents = await owners.documentSummaries();
      if (wants('compositions')) result.compositions = await workspace.compositions();
      if (wants('feedback')) {
        const configuration = await routing.feedbackConfiguration(), route = await routing.read();
        result.feedback = configuration ? { taskId: route.taskId, compositionId: route.compositionId, taskVersion: route.version,
          targetBindingId: route.feedbackOwnerBindingId, draftDocumentId: configuration.draftDocumentId, relatedDocumentId: configuration.relatedDocumentId } : null;
      }
      if (wants('presentation')) {
        const route = await routing.read();
        const presentation = new Presentation(p, workspace, this.config.presentationWitness, this.config.visibility);
        result.presentation = route ? { taskId: route.taskId, pending: (await presentation.state()).pending ?? null, witnesses: await presentation.witnesses() } : null;
      }
      if (wants('interactions')) result.interactions = await interactions.list(principal.id);
      if (wants('taskMap')) result.taskMap = await new TaskMap(p, this.config.taskMap).read();
      if (wants('annotations')) result.annotations = await owners.retainedAnnotations();
      if (wants('previews')) result.previews = await owners.agent?.activePreviews() ?? [];
      if (wants('contexts')) result.contexts = await owners.agent?.contextStates(principal.id) ?? [];
      if (wants('conversations')) result.conversations = principal.id === localBrowserId ? await this.conversations.list(p) : [];
      if (wants('selection')) result.selection = await readJson(path.join(await this.dataDir(p), 'selection.json'), null);
      if (wants('bindings')) result.bindings = (await readJson<any[]>(path.join(await this.dataDir(p), 'bindings.json'), [])).filter(x => x.principal === principal.id);
      if (wants('host')) result.host = await this.bridge.capability(p.root);
      if (wants('limits')) result.limits = { ...serviceLimits, ...requestLimits, conversations:this.conversations.limits,evidence:{...evidenceExportLimits,...this.config.evidence}, documents: owners.documents?.limits ?? {}, r: this.plugins.optional('r') ? { ...this.plugins.need('r').executionLimits, ...this.config.r } : {}, resources: { ...owners.files?.limits, ...owners.tables?.limits, ...owners.charts?.limits }, ...Object.fromEntries(Object.entries(this.config).filter(([, v]) => typeof v === 'number')) };
      return result;
    }
    throw new Fault('unavailable', 'This catalog operation has not been installed.', { operation: method });
  }
  private async openAnnotationHints(
    owners: ReturnType<Plugins['project']>,
    principalId: string,
    target: { documentId?: string; resource?: { id: string; version: string }; path?: string; figure?: { cellId?: string; plot?: number; path?: string; sha256?: string } },
  ) {
    if (!owners.annotations) return [];
    let all: any[];
    try { all = await owners.annotations.state(); } catch { return []; }
    const hits: Array<{ annotationId: string; version: number; kind: string; anchorSummary: string; author: string; preview: string; unread: boolean; handedOff: boolean }> = [];
    for (const t of all) {
      if (t.status === 'resolved') continue;
      const a = t.anchor ?? {};
      const aPath = a.path ?? t.source?.path ?? t.source?.source?.path ?? t.source?.metadata?.path;
      const matches = (target.documentId && a.kind === 'document' && a.documentId === target.documentId)
        || (target.resource && (a.kind === 'table' || a.kind === 'media' || a.kind === 'resource') && a.resource?.id === target.resource.id)
        || (target.path && aPath && aPath === target.path)
        || (target.figure && a.kind === 'figure' && (
          (target.figure.sha256 && a.figure?.sha256 === target.figure.sha256)
          || (target.figure.path && a.figure?.path === target.figure.path)
          || (target.figure.cellId && a.figure?.cellId === target.figure.cellId && a.figure?.plot === target.figure.plot)
        ));
      if (!matches) continue;
      const latest = t.messages?.[t.messages.length - 1];
      const reads: Array<{ principal: string; versionRead: number }> = Array.isArray(t.reads) ? t.reads : [];
      const unread = !reads.some(r => r.principal === principalId && r.versionRead >= t.version);
      const rawText = String(latest?.draft?.text ?? '').replace(/\s+/g, ' ').trim();
      const preview = rawText.length > 140 ? rawText.slice(0, 139) + '…' : rawText;
      const anchorSummary = a.kind === 'document'
        ? (Array.isArray(a.lines) ? `L${a.lines[0]}–${a.lines[1]}` : `chars ${a.from}–${a.to}`)
        : a.kind === 'table'
          ? (a.columns?.length ? `column ${a.columns.join(', ')}` : a.entities?.length ? `rows ${a.entities.slice(0, 3).join(', ')}` : a.filter ? `filter ${a.filter.column}` : 'table')
          : a.kind === 'figure' ? (a.label || 'plot marks') : a.kind === 'media' ? (a.label || 'image region') : 'file';
      const activeClaim = t.claim && typeof t.claim.expiresAt === 'string' && Date.parse(t.claim.expiresAt) > Date.now() ? t.claim : undefined;
      hits.push({
        annotationId: t.annotationId,
        version: t.version,
        kind: t.kind ?? 'note',
        anchorSummary,
        author: latest?.author ?? 'unknown',
        preview,
        unread,
        handedOff: !!t.handoff,
        ...(t.handoff ? { handoffEpoch: typeof t.handoff.epoch === 'number' ? t.handoff.epoch : 1 } : {}),
        ...(activeClaim ? { claim: activeClaim } : {}),
      });
      if (hits.length >= 8) break;
    }
    return hits;
  }
  private async events(p: Project) { return readJson<any>(path.join(await this.dataDir(p), 'events.json'), { cursor: 0, events: [] }); }
  // Live text has no journal identity. Only opted-in local browser streams
  // can receive it. Other subscribers and catch-up reads use durable events.
  private sendDelta(p: Project, change: import('./observation.js').ConversationDelta) {
    const frame = 'event: conversation.delta\ndata: ' + JSON.stringify({ ...change, type: 'conversation.delta' }) + '\n\n';
    const size = Buffer.byteLength(frame), limit = this.config.maxEventBytes ?? 65536;
    if (this.closing || size > limit) return false;
    let sent = false;
    for (const s of this.subscribers) if (s.projectId === p.id && s.delta) {
      if (!this.observationAuthorized(s.principal, s.tokenHash)) {
        s.response.end('event: session.invalid\ndata: {}\n\n'); this.subscribers.delete(s);
      } else if (s.response.writableLength + size > limit) {
        s.response.end('event: gap\ndata: {"kind":"event_gap"}\n\n'); this.subscribers.delete(s);
      } else { s.response.write(frame); sent = true; }
    }
    return sent;
  }
  async emit(p: Project, type: string, subject: string, principal?: string, textOnly = false) {
    // Once closed the project's state is released; a change noted late (a page's debounce) is
    // not written after it, where it would race whoever removes or reopens the project next.
    if (this.closed) return;
    let event: any;
    try {
      const retained = await this.events(p); event = { cursor: ++retained.cursor, type, subject, projectId: p.id, at: now(), ...(principal ? { principal } : {}) };
      retained.events.push(event); retained.events = retained.events.slice(-(this.config.eventRetention ?? 256));
      await atomicJson(path.join(await this.dataDir(p), 'events.json'), retained);
    }
    catch {
      // Durable owner state is not rolled back by failure of its invalidation
      // channel. Interrupt all project observers so they must resnapshot.
      for (const s of this.subscribers) if (s.projectId === p.id) {
        s.response.end('event: gap\ndata: {"kind":"event_gap","continuation":"Read observation.snapshot"}\n\n'); this.subscribers.delete(s);
      }
      return;
    }
    for (const s of this.subscribers) if (s.projectId === p.id && (!principal || s.principal === principal)) {
      if (!this.observationAuthorized(s.principal, s.tokenHash)) { s.response.end('event: session.invalid\ndata: {}\n\n'); this.subscribers.delete(s); }
      else if (s.response.writableLength > (this.config.maxEventBytes ?? 65536)) { s.response.end('event: gap\ndata: {"kind":"event_gap","continuation":"Read observation.snapshot"}\n\n'); this.subscribers.delete(s); }
      else if (!(textOnly && s.delta)) s.response.write('id: ' + event.cursor + '\nevent: ' + type + '\ndata: ' + JSON.stringify(event) + '\n\n');
    }
  }
  private async subscribe(url: URL, principal: Principal, response: http.ServerResponse) {
    const project = await this.state.project(url.searchParams.get('projectId') ?? '', principal);
    return this.serial(project.id, () => this.openSubscription(project, url, principal, response));
  }
  private async openSubscription(project: Project, url: URL, principal: Principal, response: http.ServerResponse) {
    requireThat(!this.closing, 'unavailable', 'The service is closing; reconnect only observes the original project.');
    requireThat(this.observationAuthorized(principal.id, principal.tokenHash), 'unauthorized', 'Observation authorization expired or was revoked.');
    const after = Number(url.searchParams.get('after') ?? 0);
    requireThat(Number.isSafeInteger(after) && after >= 0, 'invalid', 'Invalid event cursor.');
    requireThat([...this.subscribers].filter(s => s.principal === principal.id).length < (this.config.maxSubscriptions ?? 8), 'limit', 'Subscription limit reached.', { limit: 'maxSubscriptions' });
    const retained = await this.events(project);
    // Native watchers can miss the first create, and a tab need not read
    // Graph. Check just the root directory while the subscription is live.
    const rootStamp = () => fs.lstat(project.root).then(s => [s.dev, s.ino, s.ctimeMs, s.mtimeMs].join(':'), () => '');
    let stamp = await rootStamp();
    requireThat(after <= retained.cursor && after >= (retained.events[0]?.cursor ?? 1) - 1, 'event_gap', 'Events are outside the retained window; read the owner snapshot.', { currentCursor: retained.cursor });
    response.writeHead(200, { 'content-type': 'text/event-stream', connection: 'keep-alive' });
    for (const e of retained.events.filter((e: any) => e.cursor > after && (!e.principal || e.principal === principal.id))) response.write('id: ' + e.cursor + '\nevent: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n');
    response.write(': observation only\n\n');
    const delta = url.searchParams.get('conversationDelta') === '1' && principal.id === localBrowserId && principal.methods.includes('conversation.read');
    const subscription = { delta, projectId: project.id, principal: principal.id, tokenHash: principal.tokenHash, response };
    this.subscribers.add(subscription); response.on('close', () => this.subscribers.delete(subscription));
    const reconcile = setInterval(async () => {
      const current = await rootStamp();
      if (current === stamp || !this.subscribers.has(subscription)) return;
      stamp = current;
      // Only the first observer for this project sends the shared notification.
      if ([...this.subscribers].find(s => s.projectId === project.id) === subscription) this.filesChanged(project.id);
    }, 3000);
    reconcile.unref();
    response.once('close', () => clearInterval(reconcile));
    const heartbeat = setInterval(() => {
      if (!this.observationAuthorized(principal.id, principal.tokenHash)) response.end('event: session.invalid\ndata: {}\n\n');
      else response.write(': observation heartbeat\n\n');
    }, 15000);
    heartbeat.unref(); response.once('close', () => clearInterval(heartbeat));
  }
  private observationAuthorized(id: string, tokenHash: string) {
    return this.state.principals.some(p => p.id === id && p.tokenHash === tokenHash && p.methods.includes('observation.snapshot') && (!p.expiresAt || Date.parse(p.expiresAt) > Date.now()));
  }
  async close(options: { stopSessions?: boolean } = {}) {
    this.closing = true;
    const workersClosed = this.extensions.close();
    this.folderPicker.close();
    for (const s of this.subscribers) s.response.end();
    // A tab's keep-alive connection whose request was in flight would hold close() open until
    // its keep-alive timeout, longer than the tab waits to reconnect; each closes once idle.
    const closed = new Promise<void>(resolve => this.server.close(() => resolve()));
    const idle = setInterval(() => this.server.closeIdleConnections(), 25);
    await closed; clearInterval(idle);
    await workersClosed;
    // A message being answered is stopped and recorded as stopped; the conversation continues
    // after the next start, and nothing is sent again on its behalf.
    const cleanup = new Shutdown();
    await cleanup.attempt(() => this.conversations.close());
    // Commands the person started keep running; the next start records how each is found.
    // With keepSessions, local supervised sessions keep running across a service restart unless
    // stopSessions asks to save idle checkpoints and end them (for example on uninstall).
    const stopSessions = options.stopSessions ?? !this.config.keepSessions;
    const candidates = stopSessions && this.config.keepSessions ? await recoverableProjects(this.state.projects) : this.state.projects;
    await cleanup.attempt(() => this.hosts.closeAll(candidates, stopSessions));
    await cleanup.attempt(() => this.visualLens.close());
    await cleanup.attempt(() => this.workGraph.close());
    // What the projects' queues already hold is written before their state is released.
    await cleanup.attempt(() => this.barrier.drainAll());
    this.closed = true;
    let reports: Awaited<ReturnType<CoreBridge['close']>> = [];
    await cleanup.attempt(async () => { reports = await this.bridge.close(); });
    await cleanup.attempt(() => this.state.close());
    cleanup.check();
    return reports;
  }
}
