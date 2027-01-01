import { countTurns, firstPosition, prefixOf } from '../storage/conversation-prefix.js';
import { checkpoint, markCommitted } from './retention.js';
import type { ConversationsPorts } from '../conversations.js';
import type { Project } from '../state.js';
import { requireThat, now } from '@rho-workspace/plugin-contracts';
import type { Conversation, Summary, Turn } from '../conversation-types.js';
import { identity, agentTitleOf } from '../conversation-context.js';
import { agentTurnLimit } from '../conversation-presentation.js';
import { isSameProcessAlive } from '../conversation-files.js';
import { buildWorkGraph } from '../work-graph.js';
import type { SessionObservation } from '@rho-workspace/plugin-agent/conversation';
import { filterEffortOptionsForModel, modelOptionId, sanitizeConfigForEffortOptions } from './effort-constraints.js';

function savedRecords(owner: Pick<ConversationsPorts, 'ports'>, project: Project) {
  const records = owner.ports.records(project);
  requireThat(records, 'storage', 'Open the project with its conversation records.');
  return records;
}
export async function index(this: Pick<ConversationsPorts, 'ports'>, project: Project) {
  return savedRecords(this, project).index();
}
export async function load(this: Pick<ConversationsPorts, 'drivers' | 'live' | 'ports'>, project: Project, id: string, hot = false): Promise<Conversation> {
  requireThat(identity.test(id), 'not_found', 'No conversation has that identity in this project.');
  const records = savedRecords(this, project);
  for (const live of this.live.values()) if (live.project.id === project.id && live.conversation.id === id)
    return hot || !firstPosition(live.conversation) ? live.conversation : records.window(live.conversation, false);
  const retained = this.drivers.get(project.id + '/' + id);
  if (retained) return records.window(retained.conversation, hot);
  const saved = records.load(id, hot);
  requireThat(saved && saved.id === id, 'not_found', 'No conversation has that identity in this project.');
  return saved;
}
export function summary(c: Conversation): Summary {
  const last = c.turns.at(-1), usage = c.observation?.usage;
  const costs = c.turns.map(t => t.result?.costUsd).filter((v): v is number => typeof v === 'number');
  const earlier = prefixOf(c);
  if (earlier?.costUsd != null) costs.unshift(earlier.costUsd);
  return { conversationId: c.id, changeId: c.changeId, requestDigest: c.requestDigest, title: c.title, client: c.client, principal: c.principal, createdAt: c.createdAt, updatedAt: c.updatedAt, version: c.version, turns: countTurns(c), state: last?.state ?? 'idle', lastAt: last?.endedAt ?? last?.sentAt ?? c.createdAt,
    listed: 2, turnLimit: !!last && agentTurnLimit(last), waitingPermission: last?.state === 'running' && !!last.permissions?.some(p => p.state === 'pending'), backend: c.backend ?? 'claude-cli', agentTitle: agentTitleOf(c.observation?.info?.title), adapter: c.adapter ?? null, model: [...c.turns].reverse().find(t => t.model)?.model ?? earlier?.model ?? null, config: c.config ?? {},
    usage: usage ? { used: usage.used, size: usage.size, cost: usage.cost ?? null } : null, costUsd: costs.length ? costs.reduce((a, b) => a + b, 0) : null,
    sessionId: c.acpSessionId ?? c.nativeSessionId ?? null, trashedAt: c.trashedAt ?? null,
    origin: c.origin ? { producer: c.origin.producer, where: c.origin.where, ...(c.origin.copy ? { copyOf: c.origin.sessionId } : {}), ...(c.origin.mode === 'context-fork' ? { mode: 'context-fork' as const } : {}) } : null };
}
export async function write(this: Pick<ConversationsPorts, 'barrier' | 'limits' | 'ports' | 'recent' | 'summary' | 'live' | 'unsaved'>, project: Project, c: Conversation, indexChanged = c.turns.length - 1, textOnly = false) {
  this.barrier.assertWritable(project.id);
  const records = savedRecords(this, project);
  const current = indexChanged === c.turns.length - 1 ? c.turns.at(-1) : undefined;
  if (current?.state === 'running' && current.nextStepSeq !== undefined) checkpoint(current);
  const revision = current?.structureRevision ?? 0;
  const previous = { version: c.version, updatedAt: c.updatedAt };
  c.version++; c.updatedAt = now();
  // Readers of a live turn see its version before the asynchronous write finishes.
  // Register the suffix synchronously with that version. Notify only after durability.
  const key = project.id + '/' + c.id;
  const changes = this.recent.get(key) ?? [];
  if (changes.at(-1)?.version !== c.version - 1) changes.length = 0;
  changes.push({ version: c.version, index: firstPosition(c) + indexChanged });
  this.recent.delete(key);
  this.recent.set(key, changes.slice(-128));
  if (this.recent.size > this.limits.maxConversations) this.recent.delete(this.recent.keys().next().value!);
  try {
    await records.write(c, indexChanged, this.summary(c), textOnly && !this.unsaved.has(key), true, this.limits);
    if (current) markCommitted(current, revision);
    if (this.unsaved.get(key) === current) this.unsaved.delete(key);
  }
  catch (err) {
    if (current && this.live.has(key + '/' + current.id)) {
      // Volatile facts only. Bound the number of retained failed checkpoints.
      this.unsaved.set(key, current);
      if (this.unsaved.size > this.limits.maxConnections) this.unsaved.delete(this.unsaved.keys().next().value!);
    }
    // A failed write cannot advance the next expected version. Reset the
    // suffix cache so a reader that saw provisional text resynchronizes.
    this.recent.delete(key);
    if (c.version === previous.version + 1) Object.assign(c, previous);
    throw err;
  }
}
export function schedule(this: Pick<ConversationsPorts, 'flushes' | 'serial' | 'textOnly' | 'write'>, project: Project, c: Conversation, delta = false) {
  const key = project.id + '/' + c.id;
  if (!delta) this.textOnly.delete(key);
  if (this.flushes.has(key)) return;
  if (delta) this.textOnly.add(key);
  const timer = setTimeout(() => {
    void this.serial(project.id, async () => {
      if (this.flushes.get(key) !== timer) return;
      this.flushes.delete(key);
      const textOnly = this.textOnly.delete(key);
      try { await this.write(project, c, c.turns.length - 1, textOnly); }
      catch { /* The next checkpoint retries and read exposes the failure. */ }
    });
  }, 250);
  timer.unref(); this.flushes.set(key, timer);
}
// Explicit startup reconciliation (never invoked on cold reads): converge any PROCESS_BOUND
// `state === 'running'` turns, pending permissions, or unconfirmed captures/descriptions left on
// disk after a prior service SIGKILL/crash so cold CLIs (e.g. `stop-check`) never see ghost running turns.
export async function reconcileAfterProcessLoss(this: Pick<ConversationsPorts, 'live' | 'ports' | 'serial' | 'summary' | 'view'>, projects: ReadonlyArray<Project>): Promise<{ projectsChecked: number; conversationsConverged: number; turnsConverged: number }> {
  let projectsChecked = 0;
  let conversationsConverged = 0;
  let turnsConverged = 0;
  for (const project of projects) {
    const records = savedRecords(this, project);
    projectsChecked++;
    await this.serial(project.id, async () => {
      const idx = records.index();
      for (const s of idx.conversations) {
        const isLive = [...this.live.values()].some(l => l.project.id === project.id && l.conversation.id === s.conversationId);
        if (isLive) continue;
        const conv = records.recovery(s.conversationId, s.state === 'running' || !!s.waitingPermission);
        if (!conv || !Array.isArray(conv.turns)) continue;
        let convChanged = false;
        const nextTurns = conv.turns.map(t => {
          const hasGhostRunning = t.state === 'running';
          const hasPendingPerm = Boolean(t.permissions?.some(p => p.state === 'pending'));
          const hasPendingEvidence = Boolean(t.evidence?.records.some(r => r.state === 'pending'));
          const hasDescribing = Boolean(t.descriptions?.some(d => d.state === 'describing'));
          if (!hasGhostRunning && !hasPendingPerm && !hasPendingEvidence && !hasDescribing) return t;
          convChanged = true;
          turnsConverged++;
          const converged = this.view(project, conv, t);
          if (hasGhostRunning && typeof t.pid === 'number' && isSameProcessAlive(t.pid, t.startedAt)) {
            return {
              ...converged,
              pid: t.pid,
              problem: `The Agent from before Rho restarted may still be answering (process ${t.pid}). Wait for it or end that process before sending another message.`,
            };
          }
          return converged;
        });
        if (convChanged || s.state === 'running' || s.waitingPermission) {
          conv.turns = nextTurns;
          conv.version++;
          conv.updatedAt = now();
          await records.write(conv, 0, this.summary(conv));
          conversationsConverged++;
        }
      }
    }).catch(() => {});
  }
  return { projectsChecked, conversationsConverged, turnsConverged };
}
// Cold scan for orphaned Agent subprocesses that survived a prior service SIGKILL/restart
// (state converged to 'unknown' or left 'running' on disk with a still-alive matching PID).
export async function livingOrphans(this: Pick<ConversationsPorts, 'answering' | 'ports'>, project: Project): Promise<Array<{ conversationId: string; turnId: string; pid: number; startedAt: string | null }>> {
  const records = savedRecords(this, project);
  const idx = records.index();
  const activeIds = new Set(this.answering(project.id).map(a => a.conversationId));
  const found: Array<{ conversationId: string; turnId: string; pid: number; startedAt: string | null }> = [];
  for (const s of idx.conversations) {
    if (activeIds.has(s.conversationId)) continue;
    if (s.state !== 'running' && s.state !== 'unknown') continue;
    const conv = records.load(s.conversationId, true);
    const last = conv?.turns?.at(-1);
    if (last && (last.state === 'running' || last.state === 'unknown') && typeof last.pid === 'number' && isSameProcessAlive(last.pid, last.startedAt)) {
      found.push({ conversationId: s.conversationId, turnId: last.id, pid: last.pid, startedAt: last.startedAt });
    }
  }
  return found;
}
export function liveTurn(this: Pick<ConversationsPorts, 'live'>, project: Project, c: Conversation, turn: Turn) { const live = this.live.get(project.id + '/' + c.id + '/' + turn.id); return live?.turn === turn ? live : undefined; }
// A message recorded as running that this service is not answering was being answered when
// Rho last stopped. What Claude Code did after the last kept step is not known, and nothing
// is sent again on its behalf.
export function view(this: Pick<ConversationsPorts, 'live' | 'writing' | 'unsaved'>, project: Project, c: Conversation, turn: Turn) {
  const failed = this.unsaved.get(project.id + '/' + c.id);
  if (failed && failed.id === turn.id && failed.requestDigest === turn.requestDigest)
    turn = { ...failed, saveFailed: true };
  const lost = turn.descriptions?.some(d => d.state === 'describing' && !this.writing.has(project.id + '/' + c.id + '/' + turn.id + '/' + d.path));
  if (lost) turn = { ...turn, descriptions: turn.descriptions!.map(d => d.state === 'describing' && !this.writing.has(project.id + '/' + c.id + '/' + turn.id + '/' + d.path) ? { ...d, state: 'unknown' as const, reason: 'Rho stopped before the description arrived.' } : d) };
  // Read-only snapshots contain copies. Commands still require the exact
  // driver object through liveTurn before they can affect a running turn.
  const active = this.live.has(project.id + '/' + c.id + '/' + turn.id);
  if (active) return turn;
  const interrupted = turn.state === 'running';
  if (turn.permissions?.some(p => p.state === 'pending' || (interrupted && p.state === 'selected'))) {
    turn = { ...turn, permissions: turn.permissions.map(p => p.state === 'pending'
      ? { ...p, state: 'cancelled' as const }
      : interrupted && p.state === 'selected' ? { ...p, delivery: 'unknown' as const } : p) };
  }
  if (turn.evidence?.records.some(r => r.state === 'pending')) {
    turn = { ...turn, evidence: { ...turn.evidence, records: turn.evidence.records.map(r =>
      r.state === 'pending' ? { ...r, state: 'interrupted' as const, reason: 'Rho stopped before the capture was confirmed.' } : r) } };
  }
  if (!interrupted) return turn;
  return { ...turn, state: 'unknown' as const, problem: turn.problem ?? 'Rho stopped before this message was answered. Steps after the last one shown are not known, and the message was not sent again.' };
}
export function reply(this: Pick<ConversationsPorts, 'listed' | 'summary' | 'view'>, project: Project, c: Conversation, turn: Turn) { return { conversation: this.listed(project, this.summary(c)), turn: this.view(project, c, turn) }; }
export function listed(this: Pick<ConversationsPorts, 'live'>, project: Project, s: Summary) {
  const live = [...this.live.values()].some(x => x.project.id === project.id && x.conversation.id === s.conversationId);
  const { changeId, requestDigest, listed, ...shown } = s;
  return { ...shown, state: s.state === 'running' && !live ? 'unknown' : s.state, waitingPermission: live && !!s.waitingPermission };
}

// The project's conversations, or those in its trash.
export async function list(this: Pick<ConversationsPorts, 'index' | 'listed' | 'relist' | 'serial'>, project: Project, input: { trashed?: boolean } = {}) {
  let index = await this.index(project);
  if (index.conversations.some(s => s.listed !== 2)) index = await this.serial(project.id, () => this.relist(project));
  return index.conversations.filter(s => !!s.trashedAt === !!input.trashed).map(s => this.listed(project, s)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
// Summaries written before lists carried their fields are rebuilt from the records once.
export async function relist(this: Pick<ConversationsPorts, 'index' | 'load' | 'ports' | 'summary'>, project: Project) {
  const index = await this.index(project);
  if (!index.conversations.some(s => s.listed !== 2)) return index;
  const conversations = await Promise.all(index.conversations.map(async s => s.listed === 2 ? s
    : await this.load(project, s.conversationId, true).then(c => this.summary(c), () => ({ ...s, listed: 2 as const }))));
  const next = { ...index, conversations };
  await savedRecords(this, project).replaceIndex(next);
  return next;
}
export async function reviewEvidence(this: Pick<ConversationsPorts, 'list' | 'load' | 'ports' | 'view'>, project: Project, annotationId: string) {
  const list = await this.list(project), turns: any[] = [], selected: any[] = []; let omitted = Math.max(0,list.length - 6);
  for (const summary of list.slice(0,6)) {
    const c = await this.load(project,summary.conversationId,true); omitted += Math.max(0,countTurns(c) - 8);
    for (const turn of c.turns.slice(-8)) for (const contextId of turn.contexts ?? []) {
      const context = await this.ports.context?.(project,contextId) as any;
      if (context?.annotations?.some((a:any)=>a.annotationId === annotationId)) { turns.push({ conversationId:c.id,turnId:turn.id,contexts:turn.contexts,evidence:this.view(project,c,turn).evidence ?? null }); selected.push({conversationId:c.id,conversationTitle:c.title,agent:c.backend,turn:this.view(project,c,turn)}); break; }
    }
  }
  const graph=buildWorkGraph({turns:selected,files:[],project,kindOf:()=>null,now:Date.now()});
  const model={nodes:graph.nodes.map(n=>({id:n.id,kind:n.kind,...(n.path?{path:n.path}:{}),...(n.resource?{resource:n.resource,capturedAt:n.capturedAt}:{}),...(n.gap?{gap:n.gap}:{})})),edges:graph.edges.map(e=>({from:e.from,to:e.to,label:e.label,basis:e.basis,at:e.at})),omittedTurns:0,omittedNodes:0};
  return {turns,omitted,model};
}
// Moving a conversation to the trash keeps it whole and frees its place among the project's
// conversations; it cannot be continued until restored. An idle connection to its Agent ends.
export async function trash(this: Pick<ConversationsPorts,
    'drivers' | 'index' | 'limits' | 'listed' | 'live'
    | 'load' | 'retire' | 'serial' | 'summary' | 'write'>, project: Project, by: string, input: { conversationId: string }) {
  const result = await this.serial(project.id, async () => {
    const c = await this.load(project, input.conversationId, true);
    if (c.trashedAt) return { conversation: this.listed(project, this.summary(c)) };
    requireThat(![...this.live.values()].some(x => x.project.id === project.id && x.conversation.id === c.id), 'conflict', 'The Agent is answering in this conversation. Stop it before moving the conversation to the trash.');
    const index = await this.index(project);
    requireThat(index.conversations.filter(s => s.trashedAt).length < this.limits.maxConversations, 'limit', `The trash keeps at most ${this.limits.maxConversations} conversations. Delete some there first.`, { limit: 'maxConversations', maximum: this.limits.maxConversations });
    c.trashedAt = now(); c.trashedBy = by;
    await this.write(project, c);
    return { conversation: this.listed(project, this.summary(c)) };
  });
  const key = project.id + '/' + input.conversationId;
  if (this.drivers.has(key)) await this.serial('driver-pool', () => this.retire(key)).catch(() => {});
  return result;
}
export async function restore(this: Pick<ConversationsPorts,
    'index' | 'limits' | 'listed' | 'load' | 'serial'
    | 'summary' | 'write'>, project: Project, input: { conversationId: string }) {
  return this.serial(project.id, async () => {
    const c = await this.load(project, input.conversationId, true);
    if (!c.trashedAt) return { conversation: this.listed(project, this.summary(c)) };
    const index = await this.index(project);
    requireThat(index.conversations.filter(s => !s.trashedAt).length < this.limits.maxConversations, 'limit', `This project keeps at most ${this.limits.maxConversations} conversations started in Rho. Move one to the trash first.`, { limit: 'maxConversations', maximum: this.limits.maxConversations });
    c.trashedAt = null; c.trashedBy = null;
    await this.write(project, c);
    return { conversation: this.listed(project, this.summary(c)) };
  });
}
// Deleting removes Rho's record of a conversation in the trash. The Agent's own copy of the
// session (Claude Code's or Codex's files) is theirs and stays. The request that started it is
// remembered, so repeating it is refused rather than starting the conversation again.
export async function deleteConversation(this: Pick<ConversationsPorts, 'drivers' | 'limits' | 'load' | 'ports' | 'serial'>, project: Project, by: string, input: { conversationId: string }) {
  return this.serial(project.id, async () => {
    const c = await this.load(project, input.conversationId, true);
    requireThat(c.trashedAt, 'conflict', 'Move the conversation to the trash before deleting it.');
    requireThat(!this.drivers.has(project.id + '/' + c.id), 'conflict', 'Rho is still closing this conversation\'s Agent. Try again in a moment.');
    const records = savedRecords(this, project), index = records.index();
    const deleted = [...(index.deleted ?? []), { conversationId: c.id, changeId: c.changeId, requestDigest: c.requestDigest, deletedAt: now(), deletedBy: by }].slice(-this.limits.maxDeleted);
    const next = { ...index, conversations: index.conversations.filter(x => x.conversationId !== c.id), deleted };
    await records.delete(c.id, next);
    return { conversationId: c.id, deleted: true as const };
  });
}
export async function read(this: Pick<ConversationsPorts,
    'listed' | 'ports' | 'recent' | 'sessionObservation' | 'summary'
    | 'view'>, project: Project, input: { conversationId: string; turnId?: string; fullAnswer?: boolean; afterVersion?: number; before?: number; limit?: number }) {
  const { conversationId: id, turnId, afterVersion: after, before, limit } = input;
  requireThat(identity.test(id), 'not_found', 'No conversation has that identity in this project.');
  requireThat(!input.fullAnswer || turnId !== undefined, 'invalid', 'Choose one turn to read its saved answer.');
  if (turnId !== undefined) requireThat(before === undefined && after === undefined && limit === undefined, 'invalid', 'Choose one turn or a page.');
  const range = (version: number, count: number): [number, number] => {
    const end = Math.min(before ?? count, count);
    let start = Math.max(0, end - (limit ?? 50));
    if (after !== undefined && before === undefined) {
      const changes = this.recent.get(project.id + '/' + id)?.filter(change => change.version > after && change.version <= version);
      if (changes?.length && changes[0].version === after + 1 && changes.at(-1)!.version === version)
        start = Math.max(start, Math.min(...changes.map(change => change.index)));
      else if (after === version) start = Math.max(start, end - 1);
    }
    return [start, end];
  };
  const { c, start, end, summary, fallback, archivedAnswer } = savedRecords(this, project).page(id, range, turnId, input.fullAnswer);
  const turns = c.turns;
  const observation = this.sessionObservation(project, c);
  const visible = turns.map(t => this.view(project, c, t));
  const conversation = this.listed(project, summary ?? this.summary(fallback!));
  const last = visible.at(-1);
  if (last?.saveFailed && end === conversation.turns) conversation.state = last.state;
  return { conversation, observation, ...(archivedAnswer !== undefined ? { archivedAnswer } : {}),
    config: sanitizeConfigForEffortOptions(c.config, observation?.config?.options), first: start, turns: visible };
}
export function sessionObservation(this: Pick<ConversationsPorts, 'config' | 'drivers' | 'effortConstraints'>, project: Project, c: Conversation): SessionObservation | null {
  if (!c.observation) return null;
  const connected = !!this.drivers.get(project.id + '/' + c.id)?.driver.connected;
  const rawConfig = c.observation.config;
  if (!rawConfig?.options?.length || !c.backend || c.backend === 'claude-cli') {
    return { ...c.observation, connected };
  }
  const modelId = modelOptionId(rawConfig.options);
  const chosenModel = typeof c.config?.[modelId] === 'string' ? c.config[modelId] as string : undefined;
  const env = c.backend === 'claude-acp' ? { ...process.env, ...this.config.claudeAcp?.env } : process.env;
  const options = filterEffortOptionsForModel(rawConfig.options, {
    backend: c.backend,
    chosenModel,
    cwd: project.root,
    env,
    learnedConstraints: this.effortConstraints(),
  });
  return {
    ...c.observation,
    connected,
    config: options === rawConfig.options ? rawConfig : { ...rawConfig, options },
  };
}
export async function work(this: Pick<ConversationsPorts, 'list' | 'listed' | 'load' | 'sessionObservation' | 'summary'>, project: Project, limit = 8) {
  const list = await this.list(project), sessions = [];
  for (const summary of list.slice(0, limit)) {
    const c = await this.load(project, summary.conversationId, true);
    sessions.push({ ...this.listed(project, this.summary(c)), backend: c.backend ?? 'claude-cli', sessionId: c.acpSessionId ?? c.nativeSessionId, observation: this.sessionObservation(project, c) });
  }
  return { sessions, omitted: Math.max(0, list.length - sessions.length) };
}
