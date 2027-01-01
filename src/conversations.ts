import { createReadStream, readFileSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { appendCoordinationEvent, readCoordinationEvents, type HandoffReceipt } from './graph/coordination-store.js';
import { captureProjectTableBaselines } from './graph/table-baselines.js';
import { ProjectPaths } from '@rho-workspace/plugin-files';
import { peekDocument } from '@rho-workspace/plugin-documents';
import { index, load, summary, write, schedule, reconcileAfterProcessLoss, livingOrphans, liveTurn, view, reply, listed, list, relist, reviewEvidence, trash, restore, deleteConversation, read, sessionObservation, work } from './conversation/history.js';
import { start, owns, notHeld, send } from './conversation/send.js';
import { configure, choices, offers, readSettings, recordEffortConstraint, settingsView, commandOf, agents, acpBackendForProducer, harness, settings, updateSettings, check, inspect, offer, addAgent, addOnce, newName, removeAgent } from './conversation/settings.js';
import { jsonBytes, resolveConversationLimits, structural } from './conversation/retention.js';
import { launch, changedElsewhere, driver, capture, observe, run } from './conversation/driver.js';
import { describe, describeFile, madeContext } from './conversation/describe.js';
import { generateCode } from './conversation/code.js';
import { synthesizeStickyIntents } from './conversation/sticky-intent.js';
import { conversationLimits, type Live, type Conversation, type Permission, type Backend, type ConversationPorts, type ConversationConfig, type Turn, type Decision, type DecisionBasis, type LearnedEffortConstraint } from './conversation-types.js';
import { ProjectWriteBarrier } from './project-write-barrier.js';
import type { AgentConversation } from '@rho-workspace/plugin-agent/conversation';
import type { Project } from './state.js';
import { describeLimits } from './file-describer.js';
import { Fault, requireThat, now, digest, canonical } from '@rho-workspace/plugin-contracts';
export { isSameProcessAlive, hasNativeSessionChanged } from './conversation-files.js';
export { resolveClaudePreferred, type DescribePolicy, resolveDescribePolicy } from './agent-preferences.js';
export { conversationLimits, type ConversationConfig, type DecisionBasis, type Conversation, type Summary, type Index, type ConversationPorts, type ContinueSession, type DescribeRequest } from './conversation-types.js';
export { locateProducerAcpCommand } from './agent-commands.js';
export { earlierQuestions, packExternalContinuation } from './conversation-context.js';

const loggedHandoffErrors = new WeakSet<object>();
const RECENT_BLOCKED_TAKEOVER_MS = 5 * 60_000;

export function markHandoffReceiptLogged(err: unknown): void {
  if (err && typeof err === 'object') loggedHandoffErrors.add(err);
}

export function hasLoggedHandoffReceipt(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && loggedHandoffErrors.has(err));
}

function uiContextRelPath(uiContext?: { path?: string } | null): string | undefined {
  const raw = typeof uiContext?.path === 'string' ? uiContext.path.trim().replace(/\\/g, '/').replace(/^\.\//, '') : '';
  return raw || undefined;
}

function busyOrHeldDetails(err: any): { heldBy: string | null } | null {
  if (!err || typeof err !== 'object') return null;
  if (typeof err.details?.heldBy === 'string' && err.details.heldBy) return { heldBy: err.details.heldBy };
  if (err.details?.reason === 'orphan_agent_alive') {
    return { heldBy: err.details.pid ? `pid:${err.details.pid}` : 'orphan-agent' };
  }
  if (err.kind === 'busy') return { heldBy: 'busy' };
  if ((err.kind === 'conflict' || err.kind === 'condition') && /still answering|open in|is active in/i.test(String(err.message ?? ''))) {
    return { heldBy: err.details?.heldBy ?? 'active-turn' };
  }
  return null;
}

function isBlockedHandoffReceipt(ev: HandoffReceipt): boolean {
  return ev.status === 'busy_held' || ev.status === 'offline' || ev.status === 'claim_expired' || ev.status === 'failed';
}

async function recordStartTakeover(
  projectRoot: string,
  callerId: string,
  input: Parameters<typeof start>[2] & { handoffFromId?: string; reroutedFrom?: string },
  started: { conversation: { conversationId: string; client?: string } },
): Promise<void> {
  const explicitFromId = typeof input.handoffFromId === 'string' && input.handoffFromId.trim() ? input.handoffFromId.trim() : null;
  const explicitRerouted = typeof input.reroutedFrom === 'string' && input.reroutedFrom.trim() ? input.reroutedFrom.trim() : null;
  const relPath = uiContextRelPath(input.uiContext);
  const { events } = await readCoordinationEvents(projectRoot, { limit: 64 });
  const handoffs = events.filter((e): e is HandoffReceipt => e.kind === 'handoff');
  const resolvedRefs = new Set<string>();
  const resolvedTargets = new Set<string>();
  for (const h of handoffs) {
    if (h.status === 'accepted' || h.reroutedToConversationId || h.reroutedToSessionId) {
      if (h.sourceRef) resolvedRefs.add(h.sourceRef);
      if (h.targetSessionId) resolvedTargets.add(h.targetSessionId);
      if (h.targetConversationId) resolvedTargets.add(h.targetConversationId);
    }
  }
  const nowMs = Date.now();
  let matched: HandoffReceipt | undefined;
  if (explicitFromId) {
    matched = [...handoffs].reverse().find(h => h.id === explicitFromId);
  } else if (explicitRerouted) {
    matched = [...handoffs].reverse().find(
      h => isBlockedHandoffReceipt(h) && (h.targetSessionId === explicitRerouted || h.targetConversationId === explicitRerouted),
    );
  } else {
    matched = [...handoffs].reverse().find(h => {
      if (!isBlockedHandoffReceipt(h)) return false;
      if (h.reroutedToConversationId || h.reroutedToSessionId) return false;
      if (resolvedRefs.has(h.id)) return false;
      if (h.targetSessionId && resolvedTargets.has(h.targetSessionId)) return false;
      if (h.targetConversationId && resolvedTargets.has(h.targetConversationId)) return false;
      const atMs = Date.parse(h.at);
      if (!Number.isFinite(atMs) || nowMs - atMs > RECENT_BLOCKED_TAKEOVER_MS) return false;
      if (relPath && h.path && h.path !== relPath) return false;
      return true;
    });
  }
  if (!matched && !explicitFromId && !explicitRerouted) return;
  const startedId = started.conversation.conversationId;
  const receipt: HandoffReceipt = {
    kind: 'handoff',
    id: 'ho_' + randomUUID().slice(0, 12),
    at: new Date().toISOString(),
    callerId,
    sourceKind: 'conversation-continue',
    sourceRef: matched?.id ?? explicitFromId ?? explicitRerouted ?? startedId,
    ...(relPath ?? matched?.path ? { path: relPath ?? matched?.path } : {}),
    ...(matched?.targetSessionId ?? explicitRerouted ? { targetSessionId: matched?.targetSessionId ?? explicitRerouted ?? undefined } : {}),
    ...(matched?.targetConversationId ? { targetConversationId: matched.targetConversationId } : {}),
    targetAgent: matched?.targetAgent ?? 'agent',
    status: 'accepted',
    heldBy: matched?.heldBy ?? null,
    reason: 'Takeover conversation started after blocked handoff.',
    reroutedToConversationId: startedId,
    reroutedToSessionId: startedId,
    reroutedToAgent: started.conversation.client ?? 'agent',
    noteText: input.text ? String(input.text).slice(0, 180) : null,
  };
  await appendCoordinationEvent(projectRoot, receipt);
}

export interface DriftedFile {
  path: string;
  capturedDigest: string;
  currentDigest: string | null;
  diskDigest?: string | null;
  bufferDigest?: string | null;
  bufferDirty: boolean;
  changedBeforeDecision?: boolean;
}
export interface DecisionDrift {
  hasCapturedSnapshot: boolean;
  driftedFiles: DriftedFile[];
  missingCurrentFiles: string[];
}
export interface DriftDocumentPort {
  summaries(): Promise<Array<{ id: string; path: string; version: number; dirty: boolean; diskDigest: string | null; acknowledgedAt?: string }>>;
  snapshot(id: string, expectedVersion: number): Promise<{ code: string; sha256: string; source: { dirty: boolean } }>;
}
export type DecisionWithDrift = Decision & { preDecisionDrift?: string[]; drift?: DecisionDrift };
export type TurnWithDrift = Omit<Turn, 'decisions'> & { decisions?: DecisionWithDrift[]; decisionDrift?: DecisionDrift };

interface ObservedFileState {
  diskMissing: boolean;
  diskDigest: string | null;
  diskMtimeMs: number | null;
  bufferDirty: boolean;
  bufferDigest: string | null;
  bufferAtMs: number | null;
}

async function hashFileBounded(file: string, maxBytes: number): Promise<{ missing: boolean; digest: string | null; mtimeMs: number | null }> {
  let st;
  try { st = await lstat(file); }
  catch (err: any) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return { missing: true, digest: null, mtimeMs: null };
    return { missing: false, digest: null, mtimeMs: null };
  }
  if (st.isSymbolicLink() || !st.isFile()) return { missing: false, digest: null, mtimeMs: st.mtimeMs };
  try {
    if ((await realpath(file)) !== file) return { missing: false, digest: null, mtimeMs: st.mtimeMs };
  } catch {
    return { missing: false, digest: null, mtimeMs: st.mtimeMs };
  }
  if (st.size > maxBytes) return { missing: false, digest: null, mtimeMs: st.mtimeMs };
  try {
    const hash = createHash('sha256');
    let seen = 0;
    for await (const chunk of createReadStream(file)) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      seen += buf.length;
      if (seen > maxBytes) return { missing: false, digest: null, mtimeMs: st.mtimeMs };
      hash.update(buf);
    }
    return { missing: false, digest: hash.digest('hex'), mtimeMs: st.mtimeMs };
  } catch (err: any) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return { missing: true, digest: null, mtimeMs: null };
    return { missing: false, digest: null, mtimeMs: st.mtimeMs };
  }
}

function capturedSourceKind(turn: Turn, filePath: string): string | null {
  let kind: string | null = null;
  for (const record of turn.evidence?.records ?? []) {
    if (record.state === 'captured' && record.path === filePath && record.snapshots.length) {
      kind = record.snapshots.at(-1)!.source?.kind ?? null;
    }
  }
  return kind;
}

function createFileObserver(project: Project, maxBytes: number, documents?: DriftDocumentPort) {
  const paths = new ProjectPaths(project.root, project.sources ?? []);
  let docMapPromise: Promise<Map<string, { id: string; path: string; version: number; dirty: boolean; diskDigest: string | null; acknowledgedAt?: string }>> | null = null;
  const cache = new Map<string, Promise<ObservedFileState>>();
  const getDocMap = () => {
    if (!documents) return Promise.resolve(null);
    docMapPromise ??= documents.summaries()
      .then(list => new Map(list.map(d => [d.path, d])))
      .catch(() => new Map());
    return docMapPromise;
  };
  return (relPath: string): Promise<ObservedFileState> => {
    const hit = cache.get(relPath);
    if (hit) return hit;
    const job = (async (): Promise<ObservedFileState> => {
      let disk: { missing: boolean; digest: string | null; mtimeMs: number | null } = { missing: true, digest: null, mtimeMs: null };
      try {
        const resolved = await paths.resolve(relPath, true);
        disk = await hashFileBounded(resolved.file, maxBytes);
      } catch {
        disk = { missing: true, digest: null, mtimeMs: null };
      }
      let bufferDirty = false;
      let bufferDigest: string | null = null;
      let bufferAtMs: number | null = null;
      const docMap = await getDocMap();
      if (docMap && documents) {
        const doc = docMap.get(relPath);
        if (doc?.dirty) {
          const snap = await documents.snapshot(doc.id, doc.version).catch(() => null);
          if (snap?.source?.dirty) {
            bufferDirty = true;
            bufferDigest = snap.sha256;
            const parsed = doc.acknowledgedAt ? Date.parse(doc.acknowledgedAt) : NaN;
            bufferAtMs = Number.isFinite(parsed) ? parsed : null;
          }
        }
      } else {
        const peeked = await peekDocument(project.root, relPath, { paths }).catch(() => null);
        if (peeked?.dirty) {
          bufferDirty = true;
          bufferDigest = digest(Buffer.from(peeked.text, 'utf8'));
          bufferAtMs = peeked.modifiedAt;
        }
      }
      return { diskMissing: disk.missing, diskDigest: disk.digest, diskMtimeMs: disk.mtimeMs, bufferDirty, bufferDigest, bufferAtMs };
    })();
    cache.set(relPath, job);
    return job;
  };
}

async function evaluateDecisionDrift(
  results: Decision['results'],
  turn: Turn,
  observe: (relPath: string) => Promise<ObservedFileState>,
  decidedAt?: string | null,
  preDecisionDrift?: readonly string[],
): Promise<DecisionDrift> {
  if (!results.length) return { hasCapturedSnapshot: false, driftedFiles: [], missingCurrentFiles: [] };
  const decidedAtMs = decidedAt ? Date.parse(decidedAt) : NaN;
  const preSet = new Set(preDecisionDrift ?? []);
  const driftedFiles: DriftedFile[] = [];
  const missingCurrentFiles: string[] = [];
  const recordDrift = (
    filePath: string,
    capturedDigest: string,
    currentDigest: string | null,
    state: ObservedFileState,
    bufferDirty: boolean,
    editMs: number | null,
  ) => {
    const before = preSet.has(filePath) || (editMs !== null && Number.isFinite(decidedAtMs) && editMs <= decidedAtMs);
    driftedFiles.push({
      path: filePath,
      capturedDigest,
      currentDigest,
      diskDigest: state.diskDigest,
      ...(bufferDirty ? { bufferDigest: state.bufferDigest } : {}),
      bufferDirty,
      ...(decidedAt ? { changedBeforeDecision: before } : {}),
    });
  };
  for (const item of results) {
    const capturedDigest = item.resource.version;
    const state = await observe(item.path);
    const fromBuffer = capturedSourceKind(turn, item.path) === 'document';
    if (state.bufferDirty && state.bufferDigest !== null) {
      if (state.bufferDigest !== capturedDigest) {
        recordDrift(item.path, capturedDigest, state.bufferDigest, state, true, state.bufferAtMs ?? state.diskMtimeMs);
      }
      if (fromBuffer || state.bufferDigest !== capturedDigest) continue;
    }
    if (state.diskMissing) { missingCurrentFiles.push(item.path); continue; }
    if (state.diskDigest !== capturedDigest) {
      recordDrift(item.path, capturedDigest, state.diskDigest, state, false, state.diskMtimeMs);
    }
  }
  return { hasCapturedSnapshot: true, driftedFiles, missingCurrentFiles };
}

export class Conversations {
  // Keep one owner for all mutable state. Domain functions receive only the
  // fields and callbacks they use, with live access across reloads.
  private readonly operations: ConversationsPorts = this.operationPorts();
  private operationPorts() {
    const host = this;
    return {
      get acpBackendForProducer() { return host.acpBackendForProducer.bind(host); },
      get adding() { return host.adding; },
      get addOnce() { return host.addOnce.bind(host); },
      get agents() { return host.agents.bind(host); },
      get answering() { return host.answering.bind(host); },
      get barrier() { return host.barrier; },
      get binary() { return host.binary; },
      get cancelPermissions() { return host.cancelPermissions.bind(host); },
      get capacity() { return host.capacity.bind(host); },
      get capture() { return host.capture.bind(host); },
      get changedElsewhere() { return host.changedElsewhere.bind(host); },
      get checks() { return host.checks; },
      get choices() { return host.choices.bind(host); },
      get closing() { return host.closing; },
      get commandOf() { return host.commandOf.bind(host); },
      get config() { return host.config; },
      get describe() { return host.describe.bind(host); },
      get describeFile() { return host.describeFile.bind(host); },
      get describing() { return host.describing; },
      get driver() { return host.driver.bind(host); },
      get drivers() { return host.drivers; },
      get effortConstraints() { return host.effortConstraints.bind(host); },
      get flushes() { return host.flushes; },
      get holderLookups() { return host.holderLookups; },
      get index() { return host.index.bind(host); },
      get inspect() { return host.inspect.bind(host); },
      get launch() { return host.launch.bind(host); },
      get limits() { return host.limits; },
      get list() { return host.list.bind(host); },
      get listed() { return host.listed.bind(host); },
      get live() { return host.live; },
      get liveTurn() { return host.liveTurn.bind(host); },
      get load() { return host.load.bind(host); },
      get madeContext() { return host.madeContext.bind(host); },
      get message() { return host.message.bind(host); },
      get newName() { return host.newName.bind(host); },
      get notHeld() { return host.notHeld.bind(host); },
      get observe() { return host.observe.bind(host); },
      get offer() { return host.offer.bind(host); },
      get offers() { return host.offers.bind(host); },
      get owns() { return host.owns.bind(host); },
      get permissions() { return host.permissions; },
      get ports() { return host.ports; },
      get readSettings() { return host.readSettings.bind(host); },
      get recent() { return host.recent; },
      get recordEffortConstraint() { return host.recordEffortConstraint.bind(host); },
      get relist() { return host.relist.bind(host); },
      get reply() { return host.reply.bind(host); },
      get retire() { return host.retire.bind(host); },
      get run() { return host.run.bind(host); },
      get schedule() { return host.schedule.bind(host); },
      get serial() { return host.serial.bind(host); },
      get sessionObservation() { return host.sessionObservation.bind(host); },
      get setEffortConstraints() { return host.setEffortConstraints.bind(host); },
      get settings() { return host.settings.bind(host); },
      get settingsView() { return host.settingsView.bind(host); },
      get unsaved() { return host.unsaved; },
      get settling() { return host.settling; },
      get summary() { return host.summary.bind(host); },
      get textOnly() { return host.textOnly; },
      get turn() { return host.turn.bind(host); },
      get view() { return host.view.bind(host); },
      get write() { return host.write.bind(host); },
      get writing() { return host.writing; },
    };
  }
  limits: typeof conversationLimits;
  private live = new Map<string, Live>();
  private settling = new Set<Promise<void>>();
  private barrier: ProjectWriteBarrier;
  // Forgetting a suffix hint costs one ordinary page read. It never changes
  // what is retained or which request is considered acknowledged.
  private recent = new Map<string, { version: number; index: number }[]>();
  private textOnly = new Set<string>();
  private unsaved = new Map<string, Turn>();
  private flushes = new Map<string, ReturnType<typeof setTimeout>>();
  private closing = false;
  private drivers = new Map<string, { driver: AgentConversation; project: Project; conversation: Conversation; timer?: ReturnType<typeof setTimeout> }>();
  // Share only concurrent Windows lookups. A later request could see a reused PID.
  private holderLookups = new Map<number, Promise<number[]>>();
  private permissions = new Map<string, { permission: Permission; resolve(choice: string | null): void; signal?: AbortSignal }>();
  private checks = new Map<Backend, Promise<void>>();
  // Agents being added, by command: a second request for the same command waits for the first.
  private adding = new Map<string, Promise<ReturnType<Conversations['settingsView']>>>();
  // Descriptions being written by a model now, by project, conversation, message and file.
  private writing = new Set<string>();
  // Cached server-learned effort constraints loaded from agent-settings.json (cold-read safe).
  private effortConstraintsCache: Record<string, LearnedEffortConstraint> | null = null;
  describing = { ...describeLimits };
  constructor(private ports: ConversationPorts, public binary = 'claude', limits: Partial<typeof conversationLimits> = {}, private config: ConversationConfig = {}) {
    this.limits = resolveConversationLimits(limits);
    this.barrier = ports.barrier ?? new ProjectWriteBarrier();
    for (const key of ['maxCaptureFiles','maxCaptureBytes','maxSnapshotBytes','maxCaptureConcurrent'] as const) requireThat(Number.isSafeInteger(this.limits[key]) && this.limits[key]>0 && this.limits[key]<=conversationLimits[key], 'invalid', 'Capture budgets must be positive integers no greater than the supported defaults.', {limit:key,maximum:conversationLimits[key]});
    requireThat(!config.backend || ['claude-acp', 'codex-acp', 'claude-cli', 'acp'].includes(config.backend), 'invalid', 'Choose claude-acp, codex-acp, claude-cli or acp.');
  }

  private serial<T>(key: string, run: () => Promise<T>) {
    // Namespace under `conv:` inside the shared ProjectWriteBarrier so foreground RhoService
    // operations that already hold `projectId` do not self-deadlock while workspace.restore can
    // still fence and drain `conv:<projectId>` before writing restored files.
    return this.barrier.serial('conv:' + key, run);
  }
  private index = index.bind(this.operations);
  private load = load.bind(this.operations);
  private summary = summary.bind(this.operations);
  private write = write.bind(this.operations);
  private schedule = schedule.bind(this.operations);
  reconcileAfterProcessLoss = reconcileAfterProcessLoss.bind(this.operations);
  // A project taken off Rho's list keeps no connection to an Agent: each idle one ends, as it
  // would by itself after idleMs. One still answering is stopped first, by its own stop.
  async release(projectId: string) {
    for (const key of [...this.drivers.keys()]) if (key.startsWith(projectId + '/')) await this.serial('driver-pool', () => this.retire(key)).catch(() => {});
  }
  // The messages being answered in a project now, by this service.
  graphTurns(project: Project) {
    return [...this.live.values()].filter(x => x.project.id === project.id).map(({ conversation, turn }) => ({
      conversationId: conversation.id, turn: this.view(project, conversation, turn),
    }));
  }
  answering(projectId: string) { return [...this.live.values()].filter(l => l.project.id === projectId).map(l => ({ conversationId: l.conversation.id, turnId: l.turn.id })); }
  livingOrphans = livingOrphans.bind(this.operations);
  private liveTurn = liveTurn.bind(this.operations);
  private view = view.bind(this.operations);
  private reply = reply.bind(this.operations);
  private listed = listed.bind(this.operations);
  private message(text: string) {
    requireThat(typeof text === 'string' && text.trim().length > 0, 'invalid', 'Write a message first.');
    requireThat(Buffer.byteLength(text) <= this.limits.maxMessageBytes, 'limit', `A message holds at most ${this.limits.maxMessageBytes} bytes.`, { limit: 'maxMessageBytes', maximum: this.limits.maxMessageBytes });
    return text;
  }
  private capacity() {
    requireThat(!this.closing, 'unavailable', 'Rho is closing. Nothing was sent.');
    requireThat(this.live.size < this.limits.maxRunning, 'limit', `Agents are already answering ${this.live.size} messages here. Wait for one to finish.`, { limit: 'maxRunning', maximum: this.limits.maxRunning });
  }
  private turn(changeId: string, requestDigest: string, by: string, text: string, index: number): Turn {
    return { id: 't' + index, changeId, requestDigest, by, text, sentAt: now(), state: 'running', startedAt: null, endedAt: null, pid: null, model: null, stop: null, exit: null, structureRevision: 0, nextStepSeq: 0, steps: [], omitted: 0, retry: null, result: null, problem: null };
  }
  list = list.bind(this.operations);
  private relist = relist.bind(this.operations);
  reviewEvidence = reviewEvidence.bind(this.operations);
  trash = trash.bind(this.operations);
  restore = restore.bind(this.operations);
  delete = deleteConversation.bind(this.operations);
  private readRaw = read.bind(this.operations);
  async read(project: Project, input: Parameters<typeof read>[1], documents?: DriftDocumentPort) {
    const result = await this.readRaw(project, input);
    const turns = await this.enrichTurnsDrift(project, result.turns, documents);
    return { ...result, turns };
  }
  private async enrichTurnsDrift(project: Project, turns: Turn[], documents?: DriftDocumentPort): Promise<TurnWithDrift[]> {
    if (!turns.some(t => (t.decisions?.length ?? 0) > 0)) return turns;
    const observe = createFileObserver(project, this.limits.maxCaptureBytes, documents);
    return Promise.all(turns.map(async (turn): Promise<TurnWithDrift> => {
      if (!turn.decisions?.length) return turn;
      const decisions: DecisionWithDrift[] = await Promise.all(
        turn.decisions.map(async (d): Promise<DecisionWithDrift> => {
          const withMeta = d as DecisionWithDrift;
          const drift = await evaluateDecisionDrift(d.results, turn, observe, d.at, withMeta.preDecisionDrift);
          return { ...withMeta, drift };
        }),
      );
      return { ...turn, decisions, decisionDrift: decisions.at(-1)!.drift };
    }));
  }
  private sessionObservation = sessionObservation.bind(this.operations);
  work = work.bind(this.operations);
  private startRaw = start.bind(this.operations);
  async start(
    project: Project,
    by: string,
    input: Parameters<typeof start>[2] & { handoffFromId?: string; reroutedFrom?: string },
  ) {
    await captureProjectTableBaselines(project.root).catch(() => {});
    try {
      const res = await this.startRaw(project, by, input);
      if (!input.continue || input.handoffFromId || input.reroutedFrom) {
        await recordStartTakeover(project.root, by, input, res).catch(() => {});
      }
      return res;
    } catch (err: any) {
      const busy = input.continue ? busyOrHeldDetails(err) : null;
      if (busy && input.continue && !hasLoggedHandoffReceipt(err)) {
        const relPath = uiContextRelPath(input.uiContext);
        await appendCoordinationEvent(project.root, {
          kind: 'handoff',
          id: 'ho_' + randomUUID().slice(0, 12),
          at: new Date().toISOString(),
          callerId: by,
          sourceKind: 'conversation-continue',
          sourceRef: input.changeId || input.continue.externalId || input.continue.sessionId,
          ...(relPath ? { path: relPath } : {}),
          targetSessionId: input.continue.externalId ?? input.continue.sessionId,
          targetAgent: input.continue.producer,
          status: 'busy_held',
          heldBy: busy.heldBy,
          reason: typeof err?.message === 'string' ? err.message : String(err),
          noteText: input.text ? String(input.text).slice(0, 180) : null,
        }).catch(() => {});
        markHandoffReceiptLogged(err);
      }
      throw err;
    }
  }
  owns = owns.bind(this.operations);
  private notHeld = notHeld.bind(this.operations);
  private sendRaw = send.bind(this.operations);
  async send(project: Project, by: string, input: Parameters<typeof send>[2]) {
    await captureProjectTableBaselines(project.root).catch(() => {});
    try {
      return await this.sendRaw(project, by, input);
    } catch (err: any) {
      const busy = busyOrHeldDetails(err);
      if (busy && !hasLoggedHandoffReceipt(err)) {
        const liveEntry = [...this.live.values()].find(
          l => l.project.id === project.id && l.conversation.id === input.conversationId,
        );
        const relPath = uiContextRelPath(input.uiContext);
        await appendCoordinationEvent(project.root, {
          kind: 'handoff',
          id: 'ho_' + randomUUID().slice(0, 12),
          at: new Date().toISOString(),
          callerId: by,
          sourceKind: 'conversation-send',
          sourceRef: input.changeId || input.conversationId,
          ...(relPath ? { path: relPath } : {}),
          targetConversationId: input.conversationId,
          ...(liveEntry?.conversation.acpSessionId ? { targetSessionId: liveEntry.conversation.acpSessionId } : {}),
          targetAgent: liveEntry?.conversation.client ?? 'agent',
          status: 'busy_held',
          heldBy: busy.heldBy,
          reason: typeof err?.message === 'string' ? err.message : String(err),
          noteText: input.text ? String(input.text).slice(0, 180) : null,
        }).catch(() => {});
        markHandoffReceiptLogged(err);
      }
      throw err;
    }
  }
  configure = configure.bind(this.operations);
  private choices = choices.bind(this.operations);
  private offers = offers.bind(this.operations);
  private readSettings = readSettings.bind(this.operations);
  private recordEffortConstraint = recordEffortConstraint.bind(this.operations);
  private effortConstraints(): Record<string, LearnedEffortConstraint> {
    if (this.effortConstraintsCache !== null) return this.effortConstraintsCache;
    if (this.config.settingsFile) {
      try {
        const parsed = JSON.parse(readFileSync(this.config.settingsFile, 'utf8'));
        if (parsed?.effortConstraints && typeof parsed.effortConstraints === 'object') {
          this.effortConstraintsCache = parsed.effortConstraints as Record<string, LearnedEffortConstraint>;
          return this.effortConstraintsCache;
        }
      } catch {
        // Settings file does not exist yet or is unreadable; treat as empty without mutating.
      }
    }
    this.effortConstraintsCache = {};
    return this.effortConstraintsCache;
  }
  private setEffortConstraints(next: Record<string, LearnedEffortConstraint>) {
    this.effortConstraintsCache = next;
  }
  private settingsView = settingsView.bind(this.operations);
  private commandOf = commandOf.bind(this.operations);
  private agents = agents.bind(this.operations);
  acpBackendForProducer = acpBackendForProducer.bind(this.operations);
  harness = harness.bind(this.operations);
  settings = settings.bind(this.operations);
  updateSettings = updateSettings.bind(this.operations);
  check = check.bind(this.operations);
  private inspect = inspect.bind(this.operations);
  private offer = offer.bind(this.operations);
  addAgent = addAgent.bind(this.operations);
  private addOnce = addOnce.bind(this.operations);
  private newName = newName.bind(this.operations);
  removeAgent = removeAgent.bind(this.operations);

  // A stop is a request until the driver confirms it; what was already done stays done.
  async stop(project: Project, by: string, input: { conversationId: string; turnId: string }) {
    return this.serial(project.id, async () => {
      const c = await this.load(project, input.conversationId), turn = c.turns.find(t => t.id === input.turnId);
      requireThat(turn, 'not_found', 'No message has that identity in this conversation.');
      const live = this.liveTurn(project, c, turn);
      if (live) { live.stop('person', by); await this.write(project, c); }
      return this.reply(project, c, turn);
    });
  }
  async decide(project: Project, by: string, input: { conversationId: string; turnId: string; changeId: string; decision: Decision['decision']; basis?: DecisionBasis; note?: string; falsifier?: string }, documents?: DriftDocumentPort) {
    const note = input.note?.trim() || null;
    const falsifier = input.falsifier?.trim() || null;
    const basis = input.basis ?? null;
    // Keep digest byte-identical to legacy calls when optional `basis` and `falsifier` are omitted.
    const requestDigest = digest(canonical({ turnId: input.turnId, decision: input.decision, note, ...(basis ? { basis } : {}), ...(falsifier ? { falsifier } : {}) }));
    const reply = await this.serial(project.id, async () => {
      const c = await this.load(project, input.conversationId), turn = c.turns.find(t => t.id === input.turnId);
      requireThat(turn, 'not_found', 'No message has that identity in this conversation.');
      const known = turn.decisions?.find(d => d.changeId === input.changeId);
      if (known) { requireThat(known.requestDigest === requestDigest, 'conflict', 'That request identity already recorded a different decision.'); return this.reply(project, c, turn); }
      requireThat(turn.state !== 'running', 'condition', 'The Agent is still answering this message. Decide when it has finished.');
      requireThat(input.decision !== 'needs-changes' || note, 'invalid', 'Say what needs to change.');
      requireThat(input.decision === 'accepted' || !basis, 'invalid', 'Basis (verified or understood) applies only when accepting an answer.');
      requireThat((turn.decisions?.length ?? 0) < this.limits.maxDecisions, 'limit', `An answer keeps at most ${this.limits.maxDecisions} decisions.`, { limit: 'maxDecisions', maximum: this.limits.maxDecisions });
      // The newest version this message kept of each file it captured.
      const kept = new Map<string, { id: string; version: string }>();
      for (const record of turn.evidence?.records ?? []) if (record.state === 'captured' && record.snapshots.length) kept.set(record.path, record.snapshots.at(-1)!.resource);
      const results = [...kept].map(([path, resource]) => ({ path, resource }));
      // Observe any pre-existing drift between captured snapshots and current disk/buffer at decision time.
      let preDecisionDrift: string[] = [];
      if (results.length) {
        const observe = createFileObserver(project, this.limits.maxCaptureBytes, documents);
        const preDrift = await evaluateDecisionDrift(results, turn, observe);
        preDecisionDrift = [...preDrift.driftedFiles.map(f => f.path), ...preDrift.missingCurrentFiles];
      }
      const previous = turn.decisions?.at(-1);
      const entry: DecisionWithDrift = {
        changeId: input.changeId,
        requestDigest,
        decision: input.decision,
        ...(basis ? { basis } : {}),
        note,
        ...(falsifier ? { falsifier } : {}),
        by,
        at: now(),
        supersedes: previous?.changeId ?? null,
        results,
        ...(preDecisionDrift.length ? { preDecisionDrift } : {}),
      };
      const prior = turn.decisions;
      // A decision on an older answer cannot consume the reservation for
      // another message which is still running.
      const active = c.turns.at(-1)?.state === 'running';
      const required = jsonBytes(c) + jsonBytes(entry) + 32 +
        (active ? this.limits.maxObservationBytes + this.limits.maxTurnBytes + this.limits.maxMetadataBytes : 0);
      requireThat(required <= this.limits.maxRecordBytes, 'limit', 'This conversation has no space left for another decision.',
        { limit: 'maxRecordBytes', maximum: this.limits.maxRecordBytes, required });
      turn.decisions = [...prior ?? [], entry];
      try { await this.write(project, c, c.turns.indexOf(turn)); }
      catch (error) {
        if (prior) turn.decisions = prior;
        else delete turn.decisions;
        throw error;
      }
      return this.reply(project, c, turn);
    });
    const [enriched] = await this.enrichTurnsDrift(project, [reply.turn], documents);
    return { ...reply, turn: enriched };
  }
  async permission(project: Project, by: string, input: { conversationId: string; turnId: string; permissionId: string; optionId: string }) {
    return this.serial(project.id, async () => {
      const c = await this.load(project, input.conversationId), turn = c.turns.find(t => t.id === input.turnId);
      const permission = turn?.permissions?.find(p => p.id === input.permissionId);
      requireThat(turn && permission, 'not_found', 'No Agent permission request has that identity.');
      if (permission.state === 'selected') {
        requireThat(permission.selected === input.optionId, 'conflict', 'That request already has a different choice.');
        return this.reply(project, c, turn);
      }
      const pending = this.permissions.get(project.id + '/' + c.id + '/' + permission.id);
      requireThat(permission.state === 'pending' && pending && this.liveTurn(project, c, turn), 'unavailable', 'This Agent request is no longer waiting for a choice.');
      requireThat(permission.options.some(x => x.id === input.optionId), 'invalid', 'Choose an option offered by this Agent request.');
      structural(turn);
      permission.state = 'selected'; permission.selected = input.optionId;
      try { await this.write(project, c); }
      catch (error) {
        permission.state = pending.signal?.aborted ? 'cancelled' : 'pending'; delete permission.selected;
        if (permission.state === 'cancelled') pending.resolve(null);
        throw error;
      }
      if (pending.signal?.aborted) {
        permission.delivery = 'unknown'; structural(turn);
        pending.resolve(null); await this.write(project, c);
        throw new Fault('unavailable', 'The Agent withdrew this permission request before the choice was delivered.');
      }
      pending.resolve(input.optionId);
      return this.reply(project, c, turn);
    });
  }
  async close() {
    this.closing = true;
    for (const live of this.live.values()) live.stop('closing', 'rho');
    await Promise.all([...this.live.values()].map(live => live.done));
    await Promise.all([...this.settling]);
    for (const key of [...this.drivers.keys()]) await this.retire(key);
    await this.barrier.drainPrefix('conv:');
  }
  private async retire(key: string) {
    const entry = this.drivers.get(key); if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    await entry.driver.close();
    const timer = this.flushes.get(key);
    if (timer) { clearTimeout(timer); this.flushes.delete(key); this.textOnly.delete(key); }
    // Keep the cached object through the final idle/disconnect write, so a next
    // turn cannot load an older object and later be overwritten by its flush.
    await this.serial(entry.project.id, () => this.write(entry.project, entry.conversation));
    if (this.drivers.get(key) === entry) this.drivers.delete(key);
  }
  private cancelPermissions(project: Project, c: Conversation) {
    const prefix = project.id + '/' + c.id + '/';
    for (const [key, pending] of this.permissions) if (key.startsWith(prefix)) {
      if (pending.permission.state === 'pending') pending.permission.state = 'cancelled';
      pending.resolve(null); this.permissions.delete(key);
    }
  }
  private launch = launch.bind(this.operations);
  private changedElsewhere = changedElsewhere.bind(this.operations);
  private driver = driver.bind(this.operations);
  private capture = capture.bind(this.operations);
  private observe = observe.bind(this.operations);
  private run = run.bind(this.operations);
  private describe = describe.bind(this.operations);
  private describeFile = describeFile.bind(this.operations);
  private madeContext = madeContext.bind(this.operations);
  code = generateCode.bind(this.operations);
  stickyIntents = synthesizeStickyIntents.bind(this.operations);
}

export type ConversationsPorts = ReturnType<Conversations['operationPorts']>;
