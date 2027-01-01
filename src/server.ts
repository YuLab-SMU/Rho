import { explainFailure } from './failure.js';
import { openProjectRecords } from './storage/migration.js';
import { paths as recordPaths, preflight } from './storage/format.js';
import { hasStagedChanges, metadata, stageEvent, transactMetadata } from './storage/metadata.js';
import { ComputeService } from './compute/service.js';
import { computeLimits } from './compute/pool.js';
import { ProjectRuntimes } from './project-runtime.js';
import { grantedMethods, operationRule, operationRules, recordAccess } from './operations/definitions.js';
import { executeOperation } from './operations/router.js';
import { serviceLimits, projectRemovalLimits, layeredGrantLimits } from './operations/limits.js';
export { serviceLimits, projectRemovalLimits, layeredGrantLimits, runContextLimits } from './operations/limits.js';
import { walkProjectFiles } from './project-walk.js';
import { recoverableProjects } from './project-format.js';
import { Shutdown } from './shutdown.js';
import { Extensions, extensionLimits } from './extensions.js';
import { LocalApps, localAppLimits } from './local-apps.js';
import { managementRoute, manageApps, manageMcp, manageProcesses, manageProjects } from './browser-management.js';
import { LayoutTemplates, layoutTemplateLimits } from './layout-templates.js';
import { evidenceExportLimits } from './evidence-export.js';
import { VisualLensService } from './visual/index.js';
import { Discovery, preseedProjectContracts } from './discovery.js';
import { readOpenAnnotationSummaries } from '@rho-workspace/plugin-annotations';
import * as http from 'node:http';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Ajv } from 'ajv';
import { atomicJson, canonical, digest, Fault, now, requireThat } from '@rho-workspace/plugin-contracts';
import { Plugins, selectedPluginVersions, type PluginConfig } from './plugins.js';
import { operations } from './protocol.js';
import { CoreBridge } from './bridge.js';
import { State, type Principal, type Project } from './state.js';
import { requestLimits } from './requests.js';
import { workspaceLimits } from './workspace.js';
import { listRestoreJournals, type RestoreJournalRecord } from './restore-guard.js';
import { ProjectWriteBarrier } from './project-write-barrier.js';
import { handleProjectEntries } from './routes/project-inspection.js';
import { noteBranchLimits } from './routes/note-branches.js';
import { agentAccess, isLegacyDefault } from './agent-access.js';
import { interactionLimits } from './interactions.js';
import { activeAssignments } from './external-progress.js';
import { taskMapLimits } from './task-map.js';
import { analysisRunSkillDeclaration, workGraphSkill } from './capabilities.js';
import { studioLayoutSkill } from './studio-layout-skill.js';
import { skillFileName } from './skill-registry.js';
import { BrowserAccess, browserLimits, localBrowserId, localBrowserPrincipal } from './browser-access.js';
import { connectLimits } from './agent-connect.js';
import { NativeFolderPicker, nativeFolderLimits } from './native-folders.js';
import { serveWeb, servePageFrame, pageFramePath, extensionFramePath, installedWebEntries } from './web-assets.js';
import { presentationWitnessLimits, visibilityLimits } from './presentation.js';
import { presentationSchemas } from './presentation-contracts.js';
import { isNativeTime } from './native-time.js';
import { readOperation, type OperationRequest } from './operation-request.js';
import { isRhoMethod } from './contract-runtime.js';
import { legacyConversationOutput } from './conversation/wire.js';
import { seedExampleProject, type ExampleSeed } from './example-project.js';
import type { nativeActivityLimits, agentDeliveryLimits } from '@rho-workspace/plugin-agent';
import { ownerContracts } from './contracts/owners.generated.js';
import { stickyIntentLimits, type StickyIntentInputNote } from './conversation/sticky-intent.js';
import type { Backend } from './conversation-types.js';
import { Conversations, conversationLimits, type ConversationConfig } from './conversations.js';
import { captureUiContext } from './ui-context.js';
import { fileURLToPath } from 'node:url';
import { describeLimits } from './file-describer.js';
import { externalSessionId, type ExternalSessionSummary } from '@rho-workspace/plugin-agent/external-session';
import { listMcpAgentSessions, MCP_SESSION_WHERE, readMcpAgentSession } from './mcp-agent-sessions.js';
import { freezeGrantBaseline, readGrantBaselineDiffs, unfreezeGrantBaseline } from './grant-baselines.js';
import { readKernelHistory } from '@rho-workspace/plugin-kernel';
import { peekDocument } from '@rho-workspace/plugin-documents';
import { ProjectPaths } from '@rho-workspace/plugin-files';
import { ownerMetadata } from './storage/metadata.js';
import { projectNotesPath } from './project-notes.js';
import { sessionProducer } from './session-identity.js';
import { readColdManagedOperations } from './graph/service.js';
import { createProjectGraphPorts } from './graph/ports.js';
import { GraphSynthesizer, type GraphSynthesisConfig } from './graph/synthesizer.js';
import { mapNotesPath } from './graph/map-notes.js';
import { RuntimeHosts } from './runtime-hosts.js';
import { processBuildStamp } from './build-stamp.js';
import { type FoundationProcessRecord } from './foundation.js';
import { isEphemeralStatePath } from './processes.js';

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
export interface ServiceConfig extends Partial<typeof computeLimits>, Partial<typeof serviceLimits>, Partial<typeof requestLimits>, PluginConfig { figures?: Partial<import('@rho-workspace/plugin-figures').FigureLimits>; storage?: Partial<import('./storage/policy.js').StoreLimits>; keepSessions?: boolean; ephemeralState?: boolean; processRegistry?: ServiceProcessRegistry; projectRemoval?: Partial<typeof projectRemovalLimits>; root: string; stateDir: string; extensions?: Partial<typeof extensionLimits>; localApps?: Partial<typeof localAppLimits>; layoutTemplates?: Partial<typeof layoutTemplateLimits>; coreBinary?: string; rscript: string; python?: string; terminalShell?: string; ssh?: string; hoploom?: string; serverctl?: string; port?: number; nativeFolders?: Partial<typeof nativeFolderLimits>; workspace?: Partial<typeof workspaceLimits>; interactions?: Partial<typeof interactionLimits>; taskMap?: Partial<typeof taskMapLimits>; noteBranches?: Partial<typeof noteBranchLimits>; executionSupport?: Partial<typeof import('./graph/execution.js').executionLimits>; browser?: Partial<typeof browserLimits>; webRoot?: string; example?: boolean; agentNativeActivity?: Partial<typeof nativeActivityLimits>; presentationWitness?: Partial<typeof presentationWitnessLimits>; visibility?: Partial<typeof visibilityLimits>; agentDelivery?: Partial<typeof agentDeliveryLimits>; deliveryTransportTimeoutMs?: number; claude?: string; agentBackend?: ConversationConfig['backend']; claudeAcp?: ConversationConfig['claudeAcp']; acpCommand?: ConversationConfig['acpCommand']; codex?: string; codexAcp?: ConversationConfig['codexAcp']; conversations?: Partial<typeof conversationLimits>; describe?: Partial<typeof describeLimits>; codeAssist?: import('./conversation-types.js').ConversationPorts['codeAssist']; stickyIntent?: import('./conversation-types.js').ConversationPorts['stickyIntent']; graphSynthesis?: GraphSynthesisConfig; modelsDev?: { url?: string; maxBytes?: number; timeoutMs?: number; refreshMs?: number; retryMs?: number }; evidence?: Partial<typeof evidenceExportLimits>; connect?: Partial<typeof connectLimits> }
const ajv = new Ajv({ allErrors: true, strict: false, allowUnionTypes: true });
// The same timestamp check every published contract uses; an unknown format would be skipped silently.
ajv.addFormat('date-time', { type: 'string', validate: isNativeTime });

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
const LIVE_MCP_TTL_MS = 55_000;
const MAX_LIVE_CONNECTIONS_PER_PROJECT = 64;
const CONNECTION_ID_RE = /^[A-Za-z0-9._:-]{4,64}$/;
type AgentTransport = 'mcp-stdio' | 'cli-oneshot';
interface LiveAgentConnection {
  connectionId: string;
  principal: string;
  projectId: string;
  transport: AgentTransport;
  client: { name: string; version?: string } | null;
  pid: number | null;
  connectedAt: string;
  lastSeenAt: string;
  lastCallAt: string | null;
  lastMethod?: string;
  disconnectedAt: string | null;
  explicitDisconnect: boolean;
}
function transportOf(header: string | string[] | undefined): AgentTransport | null {
  return header === 'cli-oneshot' ? 'cli-oneshot' : header === 'mcp-stdio' ? 'mcp-stdio' : null;
}
function connectionIdOf(header: string | string[] | undefined): string | null {
  return typeof header === 'string' && CONNECTION_ID_RE.test(header) ? header : null;
}
function connectionStatusOf(conn: LiveAgentConnection, nowMs: number): 'connected' | 'stale' | 'disconnected' | 'oneshot' {
  if (conn.transport === 'cli-oneshot') return 'oneshot';
  if (conn.explicitDisconnect) return 'disconnected';
  const seenMs = Date.parse(conn.lastSeenAt);
  return Number.isFinite(seenMs) && nowMs - seenMs <= LIVE_MCP_TTL_MS ? 'connected' : 'stale';
}
export class RhoService {
  extensions: Extensions; localApps: LocalApps; layoutTemplates: LayoutTemplates; plugins: Plugins; state: State; bridge: CoreBridge; url = ''; adminToken = ''; server: http.Server;
  // What the start did about the project Rho ships, if anything.
  example: ExampleSeed | null = null;
  private barrier = new ProjectWriteBarrier();
  private tornRestores = new Map<string, RestoreJournalRecord>();
  private subscribers = new Set<{ delta: boolean; projectId: string; principal: string; tokenHash: string; response: http.ServerResponse }>();
  browser: BrowserAccess;
  folderPicker: NativeFolderPicker;
  private pickingFolder = false;
  private nativeAdapters = new Map<string, NativeAdapterRegistration>();
  private liveConnections = new Map<string, LiveAgentConnection>();
  private closing = false;
  private closed = false;
  private feedbackTransports = new Map<string, FeedbackTransport>();
  // Conversations the local person starts here; Rho holds their input and runs Claude Code.
  conversations: Conversations;
  private hosts: RuntimeHosts;
  readonly workGraph: ComputeService;
  readonly graphSynthesizer: GraphSynthesizer;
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
    return new (this.plugins.need('agent').FeedbackDelivery)(project.root, project.id, { agent, annotations: owners.annotations, binding: async (id: string) => (await metadata(project).readJson<any[]>(path.join(await this.dataDir(project), 'bindings.json'), [])).find(b => b.id === id) }, this.config.agentDelivery, metadata(project, 'agent'));
  }
  async configureFeedback(projectId: string, options: { draftPath?: string; relatedDocumentId?: string | null } = {}) {
    const project = await this.state.project(projectId, this.state.principals.find(p => p.id === 'operator')!);
    return this.serial(projectId, () => transactMetadata(project, async () => {
      requireThat(await this.runtimes.get(project).capabilities.isAvailable('feedback.submit'), 'unavailable', 'Select the feedback owners before enabling this entry.');
      const routing = this.runtimes.get(project).routing, delivery = this.feedback(project), owners = this.plugins.project(project.root, project.id);
      const route = await routing.read();
      requireThat(route, 'condition', 'Assign the original task first.');
      const draftPath = options.draftPath ?? 'feedback.md';
      requireThat(!draftPath.split(/[\\/]/).some(part => ['.rho', '.git'].includes(part)), 'scope', 'Feedback drafts use an ordinary project document.');
      const draft = await owners.need('documents').open(draftPath, 'operator');
      const relatedDocumentId = options.relatedDocumentId ?? null;
      if (relatedDocumentId) await owners.need('documents').read(relatedDocumentId);
      const initialized = await routing.feedbackInitialized();
      if (initialized) await delivery.state();
      else await delivery.initialize();
      await routing.markFeedbackInitialized({ draftDocumentId: draft.id, relatedDocumentId });
      // Routing may already be visible to another client when its draft
      // and feedback configuration become available.
      if (!initialized || hasStagedChanges(project)) await this.emit(project, 'feedback.changed', route.taskId);
      return { taskId: route.taskId, profile: 'rho.feedback/1' };
    }));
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
    requireThat(await this.runtimes.get(project).routing.feedbackInitialized(), 'unavailable', 'This task has no selected feedback entry.');
    requireThat(await this.runtimes.get(project).capabilities.isAvailable('feedback.read'), 'unavailable', 'Original feedback owners are unavailable.');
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
    const prepared = await this.serial(projectId, async () => this.feedback(project).prepareAttempt(submissionId, await this.runtimes.get(project).routing.read()));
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
      const { capabilities } = this.runtimes.get(project);
      requireThat(await capabilities.isAvailable('data.page'), 'unavailable', 'Basic presentation needs the selected Tables owner.');
      const route = await this.runtimes.get(project).routing.read();
      const display = this.runtimes.get(project).base.presentation;
      if (!(await display.state()).policy) {
        const history = await new (this.plugins.need('agent').NativeActivity)(project.root, project.id, this.config.agentNativeActivity, metadata(project, 'agent')).read({ after: 0, cursor: null, limit: 1, maxBytes: 65536 });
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
      const route = await this.runtimes.get(project).routing.read();
      requireThat(route, 'condition', 'Choose a native task before consuming its output.');
      const capabilities = this.runtimes.get(project).capabilities, selected = await capabilities.state();
      requireThat(await capabilities.isAvailable('binding.activity', selected) && await capabilities.isAvailable('resource.register', selected) && await capabilities.isAvailable('data.page', selected), 'unavailable', 'Selected output owners are unavailable; activity remains retained.');
      const native = new (this.plugins.need('agent').NativeActivity)(project.root, project.id, this.config.agentNativeActivity, metadata(project, 'agent'));
      let cursor = null, record: any;
      do {
        const page = await native.read({ after: 0, cursor, limit: 100, maxBytes: 65536 });
        record = page.entries.find((x: any) => x.eventId === eventId); cursor = page.next;
      } while (!record && cursor);
      requireThat(record?.event.kind === 'artifact.ready' && route.participants.some((x: any) => x.bindingId === record.bindingId && x.role === 'business'), 'stale', 'Original artifact-ready observation is unavailable; do not rediscover or rerun its producer.');
      const output = record.event.output, facts: any = { source: { eventId, cursor: record.cursor, bindingId: record.bindingId, nativeToolUseId: record.event.nativeToolUseId }, registration: null, validation: { state: 'not-checked' }, resource: null };
      const display = this.runtimes.get(project).base.presentation;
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
            const current = await this.runtimes.get(project).base.workspace.read(route.compositionId).catch((e: any) => { if (e.code === 'ENOENT') return null; throw e; });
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
  private deferred = new Set<string>();
  protected async canRecover(root: string) { return !!(await recordPaths({ root })).signature; }
  protected async checkFormat(root: string) { await preflight(root); }
  protected openRecords(p: Project, nonce: string) {
    return openProjectRecords({ root: p.root, id: p.id }, nonce, {
      retainEvents: this.config.eventRetention ?? serviceLimits.eventRetention,
      retainActivity: this.config.maxActivities ?? serviceLimits.maxActivities,
      ...this.config.storage,
    });
  }

  constructor(public config: ServiceConfig) {
    for (const [key, value] of Object.entries({ ...serviceLimits, ...requestLimits, ...config.documents, ...config.resources, ...config.workspace, ...config.interactions, ...config.annotations, ...config.capabilityLimits, ...config.r, ...config.browser, ...config.nativeFolders, ...config.agentNativeActivity, ...config.agentDelivery, ...config.presentationWitness, ...config.visibility, ...config.conversations, ...config.describe, ...config.storage, ...config })) {
      if (typeof value === 'number') requireThat(Number.isSafeInteger(value) && (key === 'port' ? value >= 0 && value <= 65535 : value > 0), 'invalid', 'Invalid service budget.', { field: key });
    }
    this.extensions = new Extensions(path.join(config.stateDir, 'plugins'), config.extensions);
    this.localApps = new LocalApps(path.join(config.stateDir, 'local-apps.json'), {
      stateDir: config.stateDir,
      hoploom: config.hoploom ?? config.serverctl,
      rhoOrigin: () => this.url,
      limits: config.localApps,
    });
    this.layoutTemplates = new LayoutTemplates(path.join(config.stateDir, 'layouts'), config.layoutTemplates);
    this.plugins = new Plugins(config);
    this.workGraph = new ComputeService(config, projectId => this.filesChanged(projectId), id => this.plugins.records.get(id));
    this.state = new State(config.root, config.stateDir, async (p, nonce) => {
      const records = await this.openRecords(p, nonce);
      records.onEvent = (cursor, textOnly) => {
        try {
          const event = records.event(cursor);
          if (event.type === 'workspace.restored') this.runtimes.invalidate(p.id);
          this.deliver(p, event, textOnly);
        } catch { this.interruptObservers(p); }
      };
      this.plugins.records.set(p.id, records);
      try {
        this.runtimes.get(p);
        if (this.deferred.has(p.id)) {
          await this.reconcileAgentGrants([p]);
          if (records.store.format >= 3) await this.conversations.reconcileAfterProcessLoss([p]);
          await this.hosts.reattachSupervisedProjects([p]);
          this.deferred.delete(p.id);
        }
      }
      catch (error) {
        this.plugins.records.delete(p.id);
        await records.store.close();
        throw error;
      }
    }, this.checkFormat.bind(this));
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
      records: project => this.plugins.recordsFor(project.id, 3).conversations,
      barrier: this.barrier,
      // The same project grant `rho --grant` gives, under this conversation's own principal.
      grant: async (project, conversation) => {
        const session = 'rho:' + conversation.id, file = path.join(this.state.directory, 'agent-' + digest(project.id + ':' + session) + '.json');
        await this.agentConnection(project.id, session, file, undefined, undefined, 'layered-business', { label: (conversation.client === 'codex' ? 'Codex' : conversation.client === 'acp' ? 'ACP agent' : 'Claude Code') + ' in Rho', conversationId: conversation.id });
        return { file, principal: 'agent:' + digest(project.id + ':' + session).slice(0, 32) };
      },
      notebook: () => this.plugins.availableIds().includes('kernel'),
      ...(config.codeAssist ? { codeAssist: config.codeAssist } : {}),
      ...(config.stickyIntent ? { stickyIntent: config.stickyIntent } : {}),
      hasLiveBrowser: (projectId: string) => this.visualLens.sessions.latest(projectId).status.connected,
      // start/send already holds the service's project serializer while this
      // observation is frozen, before the conversation is recorded or launched.
      uiContext: (project, location, limits) => captureUiContext(project, location,
        id => this.runtimes.get(project).base.workspace.read(id), limits,
        this.plugins.optional('figures') ? (ref, selectionId, rows) => this.hosts.figuresFor(project).brief(ref, selectionId, rows) : undefined,
        this.plugins.optional('kernel') ? () => this.hosts.readPlaces(project) : undefined),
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
            const type = this.plugins.optional('agent')?.activityMediaType(relative);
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
        const openNotes = await readOpenAnnotationSummaries(project.root, metadata(project, 'annotations')).catch(() => []);
        const hasBoundTableNote = openNotes.some(n => n.resource && n.anchorKind === 'table');
        const pendingOps = await readColdManagedOperations(project.root, undefined, metadata(project)).catch(() => []);
        const hasAnyManagedOps = pendingOps.length > 0 || await metadata(project).names(path.join(project.root, metadata(project).rho, 'operations'))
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
        const routing = this.runtimes.get(project).routing;
        const route = await routing.read().catch(() => null);
        const bindings = await metadata(project).readJson<any[]>(path.join(await this.dataDir(project), 'bindings.json'), []).catch(() => []);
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
      turnSettled: async (project) => {
        await this.workGraph.syncProject(project, this.graphPorts(project)).catch(() => {});
        this.graphSynthesizer.scheduleAuto(project);
      },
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
    this.graphSynthesizer = new GraphSynthesizer({
      stateDir: path.resolve(config.stateDir),
      settingsFile: path.join(path.resolve(config.stateDir), 'agent-settings.json'),
      serviceBackend: config.agentBackend,
      acpCommand: config.acpCommand,
      claude: config.claude,
      codex: config.codex,
      claudeAcp: config.claudeAcp as Record<string, unknown> | undefined,
      codexAcp: config.codexAcp as Record<string, unknown> | undefined,
      config: config.graphSynthesis,
      hasLiveBrowser: projectId => [...this.subscribers].some(s => s.projectId === projectId),
      readProjection: async proj => {
        const target = this.state.projects.find(p => p.id === proj.id);
        if (!target) throw new Error('Project is not open.');
        const res = await this.workGraph.projection(target, this.graphPorts(target), {}) as Record<string, unknown>;
        if ('unchanged' in res || 'claimsOnly' in res) throw new Error('Expected full graph projection.');
        return res as unknown as import('./graph/service.js').ProjectGraphProjection;
      },
      readGraphNotesContent: async proj => {
        return fs.readFile(path.join(proj.root, mapNotesPath), 'utf8').catch(() => null);
      },
      saveGraphNotesContent: async (proj, buildNext) => {
        const target = this.state.projects.find(p => p.id === proj.id);
        if (!target || this.closing || this.tornRestores.has(proj.id)) return;
        await this.serial(target.id, () => transactMetadata(target, async () => {
          this.barrier.assertWritable(target.id);
          const docs = this.plugins.project(target.root, target.id).documents;
          if (!docs) throw new Error('Documents capability is unavailable.');
          const doc = await docs.open(mapNotesPath, 'operator');
          if (doc.dirty || doc.pendingSave) throw new Error('Finish saving the shared graph-notes.json draft first.');
          const previous = doc.diskDigest === null ? null : doc.content;
          const nextContent = buildNext(previous);
          const changeId = 'graph-synth-' + randomUUID();
          const edited = await docs.edit(
            doc.id,
            doc.version,
            [{ from: 0, to: doc.content.length, insert: nextContent }],
            changeId,
            'operator',
            { changeId, expectedRevision: doc.revision },
          );
          await docs.save(
            doc.id,
            edited.version,
            edited.diskDigest,
            'operator',
            { changeId: changeId + '-save', expectedRevision: edited.revision },
          );
          await this.emit(target, 'document.changed', doc.id);
        }));
      },
      onFailed: proj => {
        const target = this.state.projects.find(p => p.id === proj.id);
        if (target && !this.closing) void this.emit(target, 'document.changed', mapNotesPath).catch(() => {});
      },
    });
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
    for (const project of this.state.projects) this.deferred.add(project.id);
    await this.extensions.init();
    await this.localApps.init();
    await this.layoutTemplates.init();
    // A person who starts Rho on a fresh state sees one finished study beside their own work.
    // It is copied into the projects folder once and is otherwise an ordinary project.
    this.example = await seedExampleProject(this.state, { enabled: this.config.example === true }).catch(() => null);
    for (const project of this.state.projects) if (project.sources) this.plugins.sourceFolders.set(project.id, project.sources);
    this.adminToken = randomBytes(32).toString('hex');
    this.state.principals = this.state.principals.filter(p => p.id !== 'operator');
    await this.state.addPrincipal({ id: 'operator', tokenHash: digest(this.adminToken), methods: grantedMethods('operator') });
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
      gitCommit: buildStamp.gitCommit,
      pluginsCommit: buildStamp.pluginsCommit,
      origin: buildStamp.origin,
      packageRoot: buildStamp.packageRoot,
      startedAt: new Date().toISOString(),
    });
    // An Agent's connection holds the address it was given. When the address changed, each one
    // that named the earlier address follows, so the Agent's next session reaches this service
    // with the grant it already has. Default layered-business grants also inherit newly added
    // capabilities (such as graph.read and read-only skill.list/skill.read) without rotating tokens.
    if (earlierUrl && earlierUrl !== this.url) await this.followAddress(earlierUrl);
    // Listing a registered legacy project must not opt it into migration.
    // An explicit first acquisition also performs any deferred reconciliation.
    const compatible: Project[] = [];
    for (const project of this.state.projects) {
      try {
        if (!this.deferred.has(project.id) || !await this.canRecover(project.root)) continue;
        this.deferred.delete(project.id);
        await this.state.acquire(project);
        compatible.push(project);
      } catch { this.deferred.add(project.id); } // Explicit open reports the error.
    }
    await this.reconcileAgentGrants(compatible);
    await this.conversations.reconcileAfterProcessLoss(compatible.filter(p => this.plugins.recordsFor(p.id).store.format >= 3));
    await this.hosts.reattachSupervisedProjects(compatible);
    for (const journal of await listRestoreJournals(this.state.directory).catch(() => [] as RestoreJournalRecord[])) {
      this.tornRestores.set(journal.projectId, journal);
    }
    return this;
    } catch (e) {
      if (this.server.listening) await new Promise<void>(resolve => this.server.close(() => resolve()));
      await this.state.settleAcquisitions();
      for (const layout of this.plugins.records.values()) await layout.store.close().catch(() => {});
      this.plugins.records.clear();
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
        const desired = this.defaultLayeredBusinessMethods(await this.runtimes.get(project).capabilities.availableMethods());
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
    const available = await this.runtimes.get(project).capabilities.availableMethods();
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
  private authenticateExternalAgent(req: http.IncomingMessage): Principal {
    requireThat(req.headers.host === new URL(this.url).host, 'origin', 'Host header does not match the local service.');
    if (req.headers.origin) requireThat(req.headers.origin === this.url, 'origin', 'Origin is not authorized for this service.');
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') requireThat(false, 'origin', 'Cross-site requests are not authorized for this service.');
    const bearer = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const principal = bearer
      ? this.state.principals.find(p => p.tokenHash.length === 64 && timingSafeEqual(Buffer.from(p.tokenHash, 'hex'), Buffer.from(digest(bearer), 'hex')))
      : undefined;
    requireThat(principal && principal.projectId && principal.kind !== 'browser' && principal.id !== 'operator', 'unauthorized', 'A valid project-scoped Agent credential is required.');
    requireThat(!principal.expiresAt || Date.parse(principal.expiresAt) > Date.now(), 'unauthorized', 'Agent session credential expired.');
    return principal;
  }
  private pruneProjectConnections(projectId: string) {
    const mine = [...this.liveConnections.entries()].filter(([, c]) => c.projectId === projectId);
    if (mine.length <= MAX_LIVE_CONNECTIONS_PER_PROJECT) return;
    const nowMs = Date.now();
    mine.sort(([, a], [, b]) => {
      const aLive = connectionStatusOf(a, nowMs) === 'connected' ? 1 : 0;
      const bLive = connectionStatusOf(b, nowMs) === 'connected' ? 1 : 0;
      if (aLive !== bLive) return aLive - bLive;
      return a.lastSeenAt.localeCompare(b.lastSeenAt);
    });
    for (let i = 0; i < mine.length - MAX_LIVE_CONNECTIONS_PER_PROJECT; i++) {
      this.liveConnections.delete(mine[i]![0]);
    }
  }
  private observeAgentTransport(
    principal: Principal,
    connectionId: string | null,
    transport: AgentTransport | null,
    client: { name: string; version?: string } | null,
    opts: { method?: string; presenceState?: 'connected' | 'heartbeat' | 'disconnected'; pid?: number | null } = {},
  ): boolean {
    if (!principal.projectId || principal.kind === 'browser' || principal.id === 'operator') return false;
    const effectiveTransport: AgentTransport | null = transport ?? (connectionId ? 'mcp-stdio' : null);
    if (!connectionId || !effectiveTransport) return false;
    const key = `${principal.projectId}:${principal.id}:${connectionId}`;
    const existing = this.liveConnections.get(key);
    const nowIso = new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const prevStatus = existing ? connectionStatusOf(existing, nowMs) : null;
    const explicitDisconnect = opts.presenceState === 'disconnected'
      ? true
      : opts.presenceState === 'connected' || opts.presenceState === 'heartbeat' || opts.method
        ? false
        : existing?.explicitDisconnect ?? false;
    const next: LiveAgentConnection = {
      connectionId,
      principal: principal.id,
      projectId: principal.projectId,
      transport: effectiveTransport,
      client: client ?? existing?.client ?? principal.client ?? null,
      pid: opts.pid ?? existing?.pid ?? null,
      connectedAt: existing?.connectedAt ?? nowIso,
      lastSeenAt: nowIso,
      lastMethod: opts.method ?? existing?.lastMethod,
      lastCallAt: opts.method ? nowIso : (existing?.lastCallAt ?? null),
      disconnectedAt: explicitDisconnect ? nowIso : null,
      explicitDisconnect,
    };
    this.liveConnections.set(key, next);
    this.pruneProjectConnections(principal.projectId);
    const nextStatus = connectionStatusOf(next, nowMs);
    return prevStatus !== nextStatus;
  }
  private async projectsActivitySummary(filterIds?: unknown) {
    const allowed = Array.isArray(filterIds) ? new Set(filterIds.filter((x): x is string => typeof x === 'string')) : null;
    const nowMs = Date.now();
    const out: Record<string, { state: 'working' | 'waiting' | 'connected' | null; runningConversations: number; waitingConversations: number; connectedExternal: number; workingExternal: number }> = {};
    for (const p of this.state.projects) {
      if (allowed && !allowed.has(p.id)) continue;
      const convs = await this.conversations.list(p, {}).catch(() => []);
      let runningConversations = 0;
      let waitingConversations = 0;
      for (const c of convs) {
        if (c.trashedAt) continue;
        if (c.waitingPermission) waitingConversations++;
        if (c.state === 'running') runningConversations++;
      }
      const externalPrincipals = new Set(
        this.state.principals.filter(x => x.projectId === p.id && x.kind !== 'browser' && x.id !== 'operator' && !x.conversationId
          && (!x.expiresAt || Date.parse(x.expiresAt) > nowMs)).map(x => x.id),
      );
      const connectedPrincipals = new Set<string>();
      const workingPrincipals = new Set<string>();
      for (const conn of this.liveConnections.values()) {
        if (conn.projectId !== p.id || !externalPrincipals.has(conn.principal)) continue;
        const status = connectionStatusOf(conn, nowMs);
        if (status === 'connected') connectedPrincipals.add(conn.principal);
      }
      // Reuse resident owners only. A heartbeat or finished RPC is not a task.
      const runtime = this.runtimes.existing(p);
      if (runtime && externalPrincipals.size) {
        const [notes, tasks] = await Promise.all([
          runtime.base.owners.retainedAnnotations().catch(() => []),
          runtime.taskMap.read().catch(() => null),
        ]);
        const work = activeAssignments(notes, tasks, nowMs);
        for (const id of externalPrincipals) {
          if (work.claims.has(id) || work.declared.has(id)) workingPrincipals.add(id);
        }
      }
      const existingKernel = this.hosts.existingKernel(p.id);
      if (existingKernel) {
        for (const cell of existingKernel.activeCells()) {
          if (typeof cell.by === 'string' && externalPrincipals.has(cell.by)) workingPrincipals.add(cell.by);
        }
      }
      const connectedExternal = connectedPrincipals.size;
      const workingExternal = workingPrincipals.size;
      const state = waitingConversations > 0
        ? 'waiting'
        : (runningConversations > 0 || workingExternal > 0)
          ? 'working'
          : connectedExternal > 0
            ? 'connected'
            : null;
      out[p.id] = { state, runningConversations, waitingConversations, connectedExternal, workingExternal };
    }
    return { projects: out };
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
    res.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self' blob: http://127.0.0.1:*; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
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
      const route = managementRoute(url.pathname);
      if (route) {
        const principal = this.authenticate(req, 'project.list');
        requireThat(principal.id === localBrowserId || principal.id === 'operator', 'scope', route.scope);
        requireThat(!url.search && req.method === 'POST' && req.headers['content-type']?.split(';')[0] === 'application/json', 'invalid', route.invalid);
        const body = await this.readBody(req, route.limit);
        requireThat(body && typeof body === 'object' && !Array.isArray(body), 'invalid', 'Request body must be a JSON object.');
        const reply = (value: unknown) => this.json(res, 200, { apiVersion: '2.0', ok: true, value });
        if (route.group === 'processes') {
          return await manageProcesses(route.action, body, this.config, this.url, reply);
        }
        if (route.group === 'projects') {
          if (route.action === 'activity') return reply(await this.projectsActivitySummary(body.projectIds));
          return reply(await manageProjects(route.action, this.config));
        }
        if (route.group === 'notes') {
          requireThat(route.action === 'intent', 'not_found', 'Unknown sticky note management action.');
          requireThat(typeof body.projectId === 'string' && body.projectId.length > 0, 'invalid', 'projectId is required.');
          requireThat(Array.isArray(body.notes) && body.notes.length > 0, 'invalid', 'notes array is required.');
          const project = await this.state.project(body.projectId, principal);
          req.setTimeout(stickyIntentLimits.timeoutMs + 5000);
          res.setTimeout(stickyIntentLimits.timeoutMs + 5000);
          const backend = typeof body.backend === 'string' && /^(claude-acp|codex-acp|acp|acp:[a-z0-9][a-z0-9-]{0,39})$/.test(body.backend)
            ? body.backend as Backend : undefined;
          return reply(await this.conversations.stickyIntents(project, {
            notes: body.notes as StickyIntentInputNote[],
            ...(typeof body.locale === 'string' ? { locale: body.locale } : {}),
            ...(backend ? { backend } : {}),
          }));
        }
        const timeout = (ms: number) => { req.setTimeout(ms); res.setTimeout(ms); };
        const projectRoot = async () => typeof body.projectId === 'string' && body.projectId
          ? this.state.project(body.projectId, principal).then(p => p.root, () => undefined)
          : undefined;
        reply(route.group === 'apps'
          ? await manageApps(route.action, body, this.localApps, projectRoot, timeout)
          : await manageMcp(route.action, body, await projectRoot(), fn => this.serial('local-mcp', fn), timeout));
        return;
      }
      if (url.pathname === '/api/agent/presence') {
        const principal = this.authenticateExternalAgent(req);
        requireThat(!url.search && req.method === 'POST' && req.headers['content-type']?.split(';')[0] === 'application/json', 'invalid', 'Agent presence uses bounded JSON POST.');
        const body = await this.readBody(req, 4096);
        requireThat(body && typeof body === 'object' && !Array.isArray(body), 'invalid', 'Presence payload must be a JSON object.');
        requireThat(body.projectId === principal.projectId, 'scope', 'Presence projectId must match the authenticated project.');
        const connectionId = connectionIdOf(body.connectionId ?? req.headers['x-rho-connection']);
        const transport = transportOf(body.transport ?? req.headers['x-rho-transport']);
        const state = body.state === 'connected' || body.state === 'heartbeat' || body.state === 'disconnected' ? body.state : null;
        requireThat(!!connectionId && !!transport && !!state, 'invalid', 'Valid connectionId, transport and state are required.');
        const named = clientOf(req.headers['x-rho-client']);
        if (named) void this.state.markClient(principal.id, named).catch(() => {});
        const pid = typeof body.pid === 'number' && Number.isInteger(body.pid) && body.pid > 0 ? body.pid : null;
        const transitioned = this.observeAgentTransport(principal, connectionId, transport, named, { presenceState: state, pid });
        const project = this.state.projects.find(p => p.id === principal.projectId);
        if (project && state === 'disconnected') {
          const nowMs = Date.now();
          const stillConnected = [...this.liveConnections.values()].some(
            c => c.projectId === project.id && c.principal === principal.id && connectionStatusOf(c, nowMs) === 'connected',
          );
          if (!stillConnected) await freezeGrantBaseline(project.root, principal.id);
        } else if (project && state === 'connected') {
          await unfreezeGrantBaseline(project.root, principal.id);
        }
        if (transitioned && project) {
          void this.emit(project, 'activity.changed', 'agent.presence').catch(() => {});
        }
        this.json(res, 200, { apiVersion: '2.0', ok: true, value: { acknowledged: true, state, connectionId } });
        return;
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
          const bindings = await metadata(project).readJson<any[]>(path.join(await this.dataDir(project), 'bindings.json'), []);
          const binding = bindings.find(b => b.principal === adapter.principal && b.externalSessionId === adapter.externalSessionId && b.attachment?.adapterRegistrationId === adapter.registrationId);
          requireThat(binding, 'scope', 'Original feedback binding is unavailable.');
          const delivery = this.feedback(project);
          if (mode === 'feedback.emitted') return delivery.emitted(body.deliveryId, binding.id, body.externalSessionId, body.nativeToolUseId);
          const native = new (this.plugins.need('agent').NativeActivity)(project.root, project.id, this.config.agentNativeActivity, metadata(project, 'agent'));
          let cursor = null, known = false;
          do { const page = await native.read({ after: 0, cursor, limit: 100, maxBytes: 65536 }); known = page.entries.some((e: any) => e.bindingId === binding.id && e.event.kind === 'tool.requested' && e.event.nativeToolUseId === body.nativeToolUseId); cursor = page.next; } while (!known && cursor);
          requireThat(known, 'condition', 'Hook boundary has no retained original native tool request.');
          return delivery.next(binding.id, body.externalSessionId, body.nativeToolUseId, await this.runtimes.get(project).routing.read());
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
      if (principal.projectId && principal.kind !== 'browser' && principal.id !== 'operator') {
        const transitioned = this.observeAgentTransport(
          principal,
          connectionIdOf(req.headers['x-rho-connection']),
          transportOf(req.headers['x-rho-transport']),
          named,
          { method },
        );
        if (transitioned) {
          const proj = this.state.projects.find(item => item.id === principal.projectId);
          if (proj) void this.emit(proj, 'activity.changed', 'agent.presence').catch(() => {});
        }
      }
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
      const rule = operationRules[request.method];
      const readOnly = rule.effect === 'read';
      const isRestore = Boolean(projectId && method === 'workspace.restore');
      let arrivalEpoch = projectId ? this.barrier.epoch(projectId) : 0;
      if (isRestore) {
        arrivalEpoch = this.barrier.beginRestore(projectId);
        this.workGraph.invalidate(projectId);
      } else if (projectId && !readOnly) {
        this.barrier.assertWritable(projectId);
      }
      let value;
      try {
        if (request.method === 'project.entries' && request.body.overview && principal.kind === 'browser') {
          requireThat(!request.body.path, 'invalid', 'The file overview starts at the project root.');
          // One HTTP response, still one confined observation per folder. Let
          // edits interleave, recheck access each time and stop on disconnect.
          value = await walkProjectFiles(folder => this.observeRecords(projectId, async () => {
            requireThat(!res.destroyed, 'unavailable', 'The browser stopped reading the file list.');
            return await this.dispatch({ method: 'project.entries', body: { projectId, ...(folder ? { path: folder } : {}) } },
              principal, contractRef) as Awaited<ReturnType<typeof handleProjectEntries>>;
          }));
        } else if (projectId && rule.queue === 'direct') {
          // High-frequency local browser viewport heartbeat: bypass project lock and avoid activity noise.
          value = await this.dispatch(request, principal, contractRef);
        } else if (projectId && (rule.queue === 'owner' || rule.queue === 'compute')) {
          // A cell may run for minutes and a run may wait for it; visual.read / capture.export open
          // loopback reads on the same project. Keeping them outside the project lock avoids deadlock,
          // while tracking non-readonly dispatches in `barrier.trackInFlight` lets workspace.restore
          // drain or reject concurrent writers mechanically.
          const runOperation = () => this.dispatch(request, principal, contractRef);
          try { value = readOnly && rule.queue !== 'compute' ? await runOperation() : await this.barrier.trackInFlight(projectId, runOperation); }
          catch (e) { await this.observeRecords(projectId, () => this.recordActivity(principal, method, body, undefined, e instanceof Fault ? e.kind : 'storage')); throw e; }
          const result = value;
          await this.observeRecords(projectId, () => this.recordActivity(principal, method, body, result));
        } else if (projectId && rule.queue === 'project') {
          const { concurrent } = recordAccess(rule, request.body);
          const execute = async () => {
            if (!readOnly && !isRestore) this.barrier.assertWritable(projectId, arrivalEpoch);
            let result;
            try { result = await this.dispatch(request, principal, contractRef); }
            catch (e) {
              await this.recordActivity(principal, method, body, undefined, e instanceof Fault ? e.kind : 'storage'); throw e;
            }
            await this.recordActivity(principal, method, body, result);
            return result;
          };
          value = concurrent ? await this.observeRecords(projectId, execute) : await this.serial(projectId, execute);
        } else value = await this.dispatch(request, principal, contractRef);
      } finally {
        if (isRestore) this.barrier.endRestore(projectId);
      }
      if (method.startsWith('conversation.') && req.headers['x-rho-turn-version'] !== '2' &&
          body.fullAnswer === undefined && body.keepAnswer === undefined) {
        value = legacyConversationOutput(method, value);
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
  private observeRecords<T>(projectId: string, execute: () => Promise<T>) {
    // A restore drains active reads including their activity receipts. A
    // read arriving during restore waits for the new set of records.
    if (this.plugins.records.get(projectId)?.store.format !== 4 || this.barrier.isRestoring(projectId))
      return this.serial(projectId, execute);
    return this.barrier.trackInFlight(projectId, execute);
  }
  private serial<T>(key: string, execute: () => Promise<T>) {
    return this.barrier.serial(key, execute, { maxQueue: this.config.maxQueue ?? serviceLimits.maxQueue });
  }
  private async recordActivity(principal: Principal, method: string, body: any, result: any, errorKind?: string) {
    if (!principal.projectId || !operationRule(method)?.activity) return;
    const p = await this.state.project(body.projectId, principal), agent = this.plugins.project(p.root, p.id).agent;
    if (!agent) return;
    await agent.recordActivity(principal.id, method, body, result, errorKind);
    // For pure reads this is the only event a browser gets.
    // The same project-scoped metadata is public in observation.snapshot. A
    // principal-only invalidation would hide reads from every browser subscriber.
    if (!this.plugins.records.has(p.id)) await this.emit(p, 'activity.changed', method);
  }
  // What the project's Agents did, for the person's screen:
  // only principals whose grant names this project, only the fields the activity record
  // keeps. A grant is the scope; an Agent need not have opened a binding.
  // Every Agent session in the project folder, wherever it was started: Harness conversations Rho
  // observes and the sessions native clients keep in their own files. Each names
  // the Agent Rho continues it with (when supported) and the Rho conversation that already continues it. Reads files only.
  private async mcpSessionContext(
    p: Project,
    existingSessions: readonly Pick<ExternalSessionSummary, 'id' | 'producer' | 'sessionId'>[],
    conversations: readonly { principal?: string | null }[],
  ) {
    const activity = await this.projectActivity(p).catch(() => ({ cursor: 0, retainedFrom: 1, entries: [] }));
    const existingKernel = this.hosts.existingKernel(p.id);
    const layout = this.plugins.records.get(p.id);
    const kernelCells = existingKernel
      ? (await existingKernel.retainedCells().catch(() => ({ cells: [] }))).cells
      : (await readKernelHistory(p.root, layout?.notebookRecords).catch(() => ({ cells: [] }))).cells;
    let notesText: string | null = null;
    try {
      const owners = this.plugins.project(p.root, p.id);
      if (owners.documents) {
        notesText = (await owners.documents.peek(projectNotesPath))?.text ?? null;
      } else {
        const paths = p.sources?.length ? new ProjectPaths(p.root, p.sources.map(s => ({ id: s.id, root: s.root, name: s.id }))) : undefined;
        notesText = (await peekDocument(p.root, projectNotesPath, { paths, metadata: ownerMetadata(p.root, layout, 'documents') }))?.text ?? null;
      }
    } catch { notesText = null; }
    const ownedConversationPrincipals = new Set<string>(
      conversations.map(c => c.principal).filter((v): v is string => typeof v === 'string' && v.length > 0),
    );
    const nowMs = Date.now();
    const activeConnectionPrincipals = new Set<string>();
    const oneshotPrincipals = new Set<string>();
    const byPrincipalConns = new Map<string, LiveAgentConnection[]>();
    for (const conn of this.liveConnections.values()) {
      if (conn.projectId !== p.id) continue;
      const list = byPrincipalConns.get(conn.principal) ?? [];
      list.push(conn);
      byPrincipalConns.set(conn.principal, list);
    }
    for (const [pid, list] of byPrincipalConns) {
      const statuses = list.map(c => connectionStatusOf(c, nowMs));
      if (statuses.includes('connected')) activeConnectionPrincipals.add(pid);
      else if (list.every(c => c.transport === 'cli-oneshot')) oneshotPrincipals.add(pid);
    }
    const owners = this.plugins.project(p.root, p.id);
    const [documents, resources, compositions, annotations, taskMap, baselineDiffs] = await Promise.all([
      owners.documentSummaries().catch(() => []),
      owners.retainedResources().then(rs => rs.map(r => ({
        id: r.id,
        version: r.version,
        path: (r.provenance as { originalPath?: string } | undefined)?.originalPath ?? r.path ?? null,
      }))).catch(() => []),
      this.runtimes.get(p).base.workspace.compositions().catch(() => []),
      owners.retainedAnnotations().catch(() => []),
      this.runtimes.get(p).taskMap.read().catch(() => null),
      readGrantBaselineDiffs(p.root).catch(() => ({ existingFiles: new Set<string>(), changedByPrincipal: new Map<string, string[]>() })),
    ]);
    return {
      projectId: p.id,
      principals: this.state.principals,
      activityEntries: activity.entries,
      kernelCells,
      notesText,
      existingSessions,
      ownedConversationPrincipals,
      documents,
      resources,
      compositions,
      annotations,
      taskMap,
      activeConnectionPrincipals,
      oneshotPrincipals,
      existingProjectFiles: baselineDiffs.existingFiles,
      grantChangedFiles: baselineDiffs.changedByPrincipal,
      nowMs,
    };
  }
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
    const baseSessions = [...external.sessions, ...native.sessions];
    const mcpSessions = listMcpAgentSessions(await this.mcpSessionContext(p, baseSessions, conversations));
    const sessions = [...baseSessions, ...mcpSessions].flatMap(s => {
      const conversation = bySource.get(s.id);
      if (conversation?.trashedAt) return [];
      if (s.parentSessionId && bySource.get(externalSessionId(s.producer, s.parentSessionId))?.trashedAt) return [];
      const continueWith = s.where === MCP_SESSION_WHERE ? null
        : s.producer === 'claude-code' ? 'claude-acp' as const
        : s.producer === 'codex' ? 'codex-acp' as const
        : s.producer === 'dsh' ? harness
        : s.producer === 'opencode' ? (opencodeTarget?.backend ?? null)
        : s.producer === 'antigravity' ? (antigravityTarget?.backend ?? null)
        : null;
      // These clients report active runs without per-PID lock files;
      // a turn Rho itself is running is Rho's, otherwise mark as held elsewhere.
      const activeElsewhere = s.where !== MCP_SESSION_WHERE
        && (s.producer === 'dsh' || s.producer === 'opencode' || s.producer === 'antigravity' || s.producer === 'workbuddy')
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
  private async readAgentSession(
    p: Project,
    listed: ExternalSessionSummary,
    input: { session: string; before?: number; limit?: number },
  ) {
    if (listed.where === MCP_SESSION_WHERE) {
      const conversations = [...await this.conversations.list(p, {}), ...await this.conversations.list(p, { trashed: true })];
      const ctx = await this.mcpSessionContext(p, [], conversations);
      return readMcpAgentSession({ ...ctx, session: listed.id });
    }
    const nativeSessions = await import('@rho-workspace/plugin-agent/native-sessions');
    const read = nativeSessions.isNativeProducer(listed.producer)
      ? await nativeSessions.readNativeSession(p.root, input)
      : this.plugins.need('agent').readExternalSession(p.root, input);
    if (read) return read;
    const conversations = [...await this.conversations.list(p, {}), ...await this.conversations.list(p, { trashed: true })];
    const ctx = await this.mcpSessionContext(p, [], conversations);
    return readMcpAgentSession({ ...ctx, session: listed.id });
  }
  private async projectActivity(p: Project) {
    const agent = this.plugins.project(p.root, p.id).agent;
    if (!agent) return { cursor: 0, retainedFrom: 1, entries: [] };
    const granted = new Set(this.state.principals.filter(x => x.projectId === p.id && x.kind !== 'browser').map(x => x.id));
    const all = this.plugins.recordsFor(p.id).activity.read();
    return { cursor: all.cursor, retainedFrom: all.entries[0]?.cursor ?? all.cursor + 1, entries: all.entries.filter(e => granted.has(e.principal)) };
  }
  // The Agent sessions with access to this project, as a person needs them: which session,
  // what it may call, its latest recorded call, and whether its access has ended.
  private agentSummaries(p: Project, activity: Awaited<ReturnType<RhoService['projectActivity']>>, local: boolean) {
    const nowMs = Date.now();
    const cells = local ? this.hosts.existingKernel(p.id)?.activeCells() ?? [] : [];
    return this.state.principals.filter(x => x.projectId === p.id && x.kind !== 'browser' && x.id !== 'operator').map(x => {
      const last = activity.entries.filter(e => e.principal === x.id).at(-1);
      const cell = cells.find(c => c.by === x.id && c.state === 'running') ?? cells.find(c => c.by === x.id && c.state === 'queued');
      const currentCell = cell ? {
        cellId: cell.cellId, language: cell.language, state: cell.state,
        ...(cell.purpose?.trim() ? { purpose: cell.purpose.trim() } : {}),
      } : null;
      const rawConns = [...this.liveConnections.values()]
        .filter(c => c.projectId === p.id && c.principal === x.id)
        .sort((a, b) => Number(connectionStatusOf(b, nowMs) === 'connected') - Number(connectionStatusOf(a, nowMs) === 'connected')
          || b.lastSeenAt.localeCompare(a.lastSeenAt));
      const connections = rawConns.slice(0, 16).map(c => ({
        connectionId: c.connectionId,
        transport: c.transport,
        status: connectionStatusOf(c, nowMs),
        client: c.client ?? null,
        connectedAt: c.connectedAt,
        lastSeenAt: c.lastSeenAt,
        lastCallAt: c.lastCallAt,
        ...(c.lastMethod ? { lastMethod: c.lastMethod } : {}),
        disconnectedAt: c.disconnectedAt,
      }));
      const activeConnections = rawConns.filter(c => connectionStatusOf(c, nowMs) === 'connected').length;
      const transport: 'mcp-stdio' | 'cli-oneshot' | 'unknown' = connections[0]?.transport
        ?? (x.client?.name?.toLowerCase() === 'rho tool' ? 'cli-oneshot' : 'unknown');
      return {
        principal: x.id,
        label: x.label ?? null,
        profile: x.profile ?? null,
        methods: x.methods,
        expiresAt: x.expiresAt ?? null,
        ended: !!x.expiresAt && Date.parse(x.expiresAt) <= Date.now(),
        conversationId: x.conversationId ?? null,
        client: x.client ?? null,
        added: x.added ?? null,
        transport,
        activeConnections,
        ...(local ? { currentCell } : {}),
        connections,
        last: last ? { at: String(last.at), method: String(last.method), outcome: last.outcome === 'rejected' ? 'rejected' as const : 'returned' as const, ...(last.operationId ? { operationId: String(last.operationId) } : {}) } : null,
      };
    });
  }
  private async dataDir(p: Project) { return metadata(p).directory(p.root); }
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
    ports.lease = this.state.leaseIdentity(p.id);
    ports.agentEnabled = !!this.plugins.optional('agent');
    ports.liveTurns = () => this.conversations.graphTurns(p);
    ports.liveCells = async () => {
      const kernel = this.hosts.existingKernel(p.id);
      return kernel?.activeCells() ?? [];
    };
    ports.currentEpoch = () => !this.barrier.isRestoring(p.id) && this.barrier.epoch(p.id) === epoch;
    ports.ownsProject = () => ports.currentEpoch!() && this.state.hasProjectLease(p.id);
    ports.observeOnly = !!principal && principal.id !== 'operator' && principal.id !== localBrowserId &&
      !principal.methods.some(method => ['notes.append', 'document.edit'].includes(method));
    return ports;
  }
  // The router receives explicit ports. It rechecks the principal at the
  // point of use even when the operation has waited in a queue.
  private readonly ports = this.operationPorts();
  readonly runtimes: ProjectRuntimes = new ProjectRuntimes(this.ports);
  private operationPorts() {
    const host = this;
    return {
      get runtimes(): ProjectRuntimes { return host.runtimes; },
      agentConnection: this.agentConnection.bind(this),
      agentSessions: this.agentSessions.bind(this),
      readAgentSession: this.readAgentSession.bind(this),
      agentSummaries: this.agentSummaries.bind(this),
      get barrier() { return host.barrier; },
      get bridge() { return host.bridge; },
      get browser() { return host.browser; },
      get closing() { return host.closing; },
      get config() { return host.config; },
      get conversations() { return host.conversations; },
      dataDir: this.dataDir.bind(this),
      execute: (request: OperationRequest, principal: Principal) => this.dispatch(request, principal),
      emit: this.emit.bind(this),
      events: this.events.bind(this),
      get extensions() { return host.extensions; },
      get layoutTemplates() { return host.layoutTemplates; },
      feedback: this.feedback.bind(this),
      get folderPicker() { return host.folderPicker; },
      graphPorts: this.graphPorts.bind(this),
      get hosts() { return host.hosts; },
      get nativeAdapters() { return host.nativeAdapters; },
      observeNativeOutputLocked: this.observeNativeOutputLocked.bind(this),
      openAnnotationHints: this.openAnnotationHints.bind(this),
      get pickingFolder() { return host.pickingFolder; },
      set pickingFolder(value: boolean) { host.pickingFolder = value; },
      get plugins() { return host.plugins; },
      projectActivity: this.projectActivity.bind(this),
      runningIn: this.runningIn.bind(this),
      serial: this.serial.bind(this),
      get state() { return host.state; },
      get subscribers() { return host.subscribers; },
      get tornRestores() { return host.tornRestores; },
      get url() { return host.url; },
      get visualLens() { return host.visualLens; },
      get workGraph() { return host.workGraph; },
      get graphSynthesizer() { return host.graphSynthesizer; },
    };
  }
  async dispatch(request: OperationRequest, principal: Principal, contractRef?: string): Promise<unknown> {
    const body = request.body;
    const { order } = recordAccess(operationRules[request.method], body);
    if (order && 'projectId' in body && typeof body.projectId === 'string' && this.plugins.records.get(body.projectId)?.store.format === 4) {
      return this.serial(order + ':' + body.projectId, () => this.authorizedDispatch(request, principal, contractRef));
    }
    return this.authorizedDispatch(request, principal, contractRef);
  }
  private async authorizedDispatch(request: OperationRequest, principal: Principal, contractRef?: string): Promise<unknown> {
    const { method } = request;
    requireThat(this.state.principals.some(current => current.id === principal.id && current.tokenHash === principal.tokenHash && current.methods.includes(method) && (!current.expiresAt || Date.parse(current.expiresAt) > Date.now())), 'unauthorized', 'Session authorization expired or was revoked before this operation.');
    return executeOperation(this.ports, { method, b: request.body, principal, contractRef });
  }
  private async openAnnotationHints(
    owners: ReturnType<Plugins['project']>,
    principalId: string,
    target: { documentId?: string; resource?: { id: string; version: string }; path?: string; figure?: { revision?: string; cellId?: string; plot?: number; path?: string; sha256?: string; page?: number } },
  ) {
    if (!owners.annotations) return [];
    let all: any[];
    try { all = await owners.annotations.state(); } catch { return []; }
    const hits: Array<{ annotationId: string; version: number; kind: string; anchorSummary: string; author: string; preview: string; unread: boolean; handedOff: boolean }> = [];
    for (const t of all) {
      if (t.status === 'resolved') continue;
      const a = t.anchor ?? {};
      const aPath = a.path ?? t.source?.path ?? t.source?.source?.path ?? t.source?.metadata?.path;
      const pageMismatch = target.figure && a.kind === 'figure'
        && (target.figure.page !== undefined || a.figure?.page !== undefined)
        && (target.figure.page ?? 1) !== (a.figure?.page ?? 1);
      const matches = (target.documentId && a.kind === 'document' && a.documentId === target.documentId)
        || (target.resource && (a.kind === 'table' || a.kind === 'media' || a.kind === 'resource') && a.resource?.id === target.resource.id)
        || (target.path && aPath && aPath === target.path)
        || (target.figure && a.kind === 'figure' && !pageMismatch && (
          (target.figure.revision && a.figure?.revision === target.figure.revision)
          || (!target.figure.revision && target.figure.sha256 && a.figure?.sha256 === target.figure.sha256)
          || (!a.figure?.revision && target.figure.sha256 && a.figure?.sha256 === target.figure.sha256)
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
  private async events(p: Project) { return this.plugins.recordsFor(p.id).events(); }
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
    if (type === 'capability.changed' || type === 'project.sources.changed') this.workGraph.invalidate(p.id);
    if (type === 'capability.changed' || type === 'workspace.restored' || type === 'project.sources.changed')
      this.runtimes.invalidate(p.id);
    if (stageEvent(p, { type, subject, principal })) return;
    try {
      const event = await this.plugins.recordsFor(p.id).append({ type, subject, principal });
      this.deliver(p, event, textOnly);
    }
    catch {
      // Durable owner state is not rolled back by failure of its invalidation
      // channel. Interrupt all project observers so they must resnapshot.
      return this.interruptObservers(p);
    }
  }
  private interruptObservers(p: Project) {
    for (const s of this.subscribers) if (s.projectId === p.id) {
      this.subscribers.delete(s);
      try { s.response.end('event: gap\ndata: {"kind":"event_gap","continuation":"Read observation.snapshot"}\n\n'); }
      catch { s.response.destroy(); }
    }
  }
  private deliver(p: Project, event: any, textOnly = false) {
    const { principal, type } = event;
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
    const delta = url.searchParams.get('conversationDelta') === '2' && principal.id === localBrowserId && principal.methods.includes('conversation.read');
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
    // A first Windows start can still be importing the bundled example.
    // Let it finish registering its store before closing project resources.
    await this.state.settleAcquisitions();
    // A message being answered is stopped and recorded as stopped; the conversation continues
    // after the next start, and nothing is sent again on its behalf.
    const cleanup = new Shutdown();
    await cleanup.attempt(() => this.localApps.close());
    await cleanup.attempt(() => this.graphSynthesizer.close());
    await cleanup.attempt(() => this.conversations.close());
    // Commands the person started keep running; the next start records how each is found.
    // With keepSessions, local supervised sessions keep running across a service restart unless
    // stopSessions asks to save idle checkpoints and end them (for example on uninstall).
    const stopSessions = options.stopSessions ?? !this.config.keepSessions;
    const opened = this.state.projects.filter(p => this.plugins.records.has(p.id));
    const candidates = stopSessions && this.config.keepSessions ? await recoverableProjects(opened, this.checkFormat.bind(this)) : opened;
    await cleanup.attempt(() => this.hosts.closeAll(candidates, stopSessions));
    await cleanup.attempt(() => this.visualLens.close());
    await cleanup.attempt(() => this.workGraph.close());
    // What the projects' queues already hold is written before their state is released.
    await cleanup.attempt(() => this.barrier.drainAll());
    this.closed = true;
    let reports: Awaited<ReturnType<CoreBridge['close']>> = [];
    await cleanup.attempt(async () => { reports = await this.bridge.close(); });
    this.runtimes.clear();
    for (const records of this.plugins.records.values()) await cleanup.attempt(() => records.store.close());
    this.plugins.records.clear();
    await cleanup.attempt(() => this.state.close());
    cleanup.check();
    return reports;
  }
}
