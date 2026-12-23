import path from 'node:path';
import * as fs from 'node:fs/promises';
import type { ConversationsPorts } from './conversations.js';
import type { Project } from './state.js';
import { readJson, requireThat, Fault, now } from '@rho-workspace/plugin-contracts';
import type { Index, Conversation, Summary, Turn } from './conversation-types.js';
import { identity, agentTitleOf } from './conversation-context.js';
import { agentTurnLimit } from './conversation-presentation.js';
import { writeConversationJson, isSameProcessAlive } from './conversation-files.js';
import { buildWorkGraph } from './work-graph.js';
import type { SessionObservation } from '@rho-workspace/plugin-agent/conversation';

export async function folder(this: ConversationsPorts, project: Project) {
  const directory = path.join(await this.ports.directory(project), 'conversations');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 }); return directory;
}
export async function index(this: ConversationsPorts, project: Project) {
  return this.ports.records?.(project)?.index() ?? readJson<Index>(path.join(await this.folder(project), 'index.json'), { format: 1, conversations: [] });
}
export async function load(this: ConversationsPorts, project: Project, id: string): Promise<Conversation> {
  requireThat(identity.test(id), 'not_found', 'No conversation has that identity in this project.');
  for (const live of this.live.values()) if (live.project.id === project.id && live.conversation.id === id) return live.conversation;
  const retained = this.drivers.get(project.id + '/' + id);
  if (retained) return retained.conversation;
  const records = this.ports.records?.(project);
  if (records) {
    const saved = records.load(id);
    requireThat(saved && saved.id === id, 'not_found', 'No conversation has that identity in this project.');
    return saved;
  }
  const file = path.join(await this.folder(project), id + '.json');
  const stat = await fs.stat(file).catch((e: any) => { if (e.code === 'ENOENT') throw new Fault('not_found', 'No conversation has that identity in this project.'); throw e; });
  requireThat(stat.size <= this.limits.maxRecordBytes + 1048576, 'limit', 'This conversation record is larger than Rho reads; it is kept as it is.', { limit: 'maxRecordBytes' });
  const value = await readJson<Conversation>(file);
  requireThat([1, 2].includes(value?.format) && value.id === id && Array.isArray(value.turns), 'storage', 'This conversation record is unreadable; it is kept as it is.');
  return value;
}
export function summary(this: ConversationsPorts, c: Conversation): Summary {
  const last = c.turns.at(-1), usage = c.observation?.usage;
  const costs = c.turns.map(t => t.result?.costUsd).filter((v): v is number => typeof v === 'number');
  return { conversationId: c.id, changeId: c.changeId, requestDigest: c.requestDigest, title: c.title, client: c.client, principal: c.principal, createdAt: c.createdAt, updatedAt: c.updatedAt, version: c.version, turns: c.turns.length, state: last?.state ?? 'idle', lastAt: last?.endedAt ?? last?.sentAt ?? c.createdAt,
    listed: 2, turnLimit: !!last && agentTurnLimit(last), waitingPermission: last?.state === 'running' && !!last.permissions?.some(p => p.state === 'pending'), backend: c.backend ?? 'claude-cli', agentTitle: agentTitleOf(c.observation?.info?.title), adapter: c.adapter ?? null, model: [...c.turns].reverse().find(t => t.model)?.model ?? null, config: c.config ?? {},
    usage: usage ? { used: usage.used, size: usage.size, cost: usage.cost ?? null } : null, costUsd: costs.length ? costs.reduce((a, b) => a + b, 0) : null,
    sessionId: c.acpSessionId ?? c.nativeSessionId ?? null, trashedAt: c.trashedAt ?? null,
    origin: c.origin ? { producer: c.origin.producer, where: c.origin.where, ...(c.origin.copy ? { copyOf: c.origin.sessionId } : {}), ...(c.origin.mode === 'context-fork' ? { mode: 'context-fork' as const } : {}) } : null };
}
export async function write(this: ConversationsPorts, project: Project, c: Conversation, indexChanged = c.turns.length - 1, textOnly = false) {
  this.barrier.assertWritable(project.id);
  const records = this.ports.records?.(project);
  const directory = records ? null : await this.folder(project);
  const previous = { version: c.version, updatedAt: c.updatedAt };
  c.version++; c.updatedAt = now();
  // Readers of a live turn see its version before the asynchronous write finishes.
  // Register the suffix synchronously with that version. Notify only after durability.
  const key = project.id + '/' + c.id;
  const changes = this.recent.get(key) ?? [];
  if (changes.at(-1)?.version !== c.version - 1) changes.length = 0;
  changes.push({ version: c.version, index: indexChanged });
  this.recent.delete(key);
  this.recent.set(key, changes.slice(-128));
  if (this.recent.size > this.limits.maxConversations) this.recent.delete(this.recent.keys().next().value!);
  if (records) {
    try { await records.write(c, indexChanged, this.summary(c), textOnly); }
    catch (err) {
      // A failed write cannot advance the next expected version. Reset the
      // suffix cache so a reader that saw provisional text resynchronizes.
      this.recent.delete(key);
      if (c.version === previous.version + 1) Object.assign(c, previous);
      throw err;
    }
  } else {
    await writeConversationJson(path.join(directory!, c.id + '.json'), c);
    const index = await this.index(project);
    await writeConversationJson(path.join(directory!, 'index.json'), { ...index, conversations: [...index.conversations.filter(x => x.conversationId !== c.id), this.summary(c)] });
  }
  if (!records) await this.ports.changed(project, c.id, textOnly).catch(() => {});
}
export function schedule(this: ConversationsPorts, project: Project, c: Conversation, delta = false) {
  const key = project.id + '/' + c.id;
  if (!delta) this.textOnly.delete(key);
  if (this.flushes.has(key)) return;
  if (delta) this.textOnly.add(key);
  const timer = setTimeout(() => {
    this.flushes.delete(key);
    const textOnly = this.textOnly.delete(key);
    void this.serial(project.id, () => this.write(project, c, c.turns.length - 1, textOnly)).catch(() => {});
  }, 250);
  timer.unref(); this.flushes.set(key, timer);
}
// Explicit startup reconciliation (never invoked on cold reads): converge any PROCESS_BOUND
// `state === 'running'` turns, pending permissions, or unconfirmed captures/descriptions left on
// disk after a prior service SIGKILL/crash so cold CLIs (e.g. `stop-check`) never see ghost running turns.
export async function reconcileAfterProcessLoss(this: ConversationsPorts, projects: ReadonlyArray<Project>): Promise<{ projectsChecked: number; conversationsConverged: number; turnsConverged: number }> {
  let projectsChecked = 0;
  let conversationsConverged = 0;
  let turnsConverged = 0;
  for (const project of projects) {
    const records = this.ports.records?.(project);
    let dir = '';
    if (!records) try {
      const base = await this.ports.directory(project);
      dir = path.join(base, 'conversations');
      await fs.access(path.join(dir, 'index.json'));
    } catch {
      continue;
    }
    projectsChecked++;
    await this.serial(project.id, async () => {
      const idx = records?.index() ?? await readJson<Index>(path.join(dir, 'index.json'), { format: 1, conversations: [] });
      let indexDirty = false;
      const nextSummaries: Summary[] = [];
      for (const s of idx.conversations) {
        const isLive = [...this.live.values()].some(l => l.project.id === project.id && l.conversation.id === s.conversationId);
        if (isLive) { nextSummaries.push(s); continue; }
        const file = path.join(dir, s.conversationId + '.json');
        const conv = records ? records.load(s.conversationId) : await readJson<Conversation | null>(file, null).catch(() => null);
        if (!conv || !Array.isArray(conv.turns)) { nextSummaries.push(s); continue; }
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
          if (records) await records.write(conv, 0, this.summary(conv));
          else await writeConversationJson(file, conv);
          nextSummaries.push(this.summary(conv));
          conversationsConverged++;
          indexDirty = true;
        } else {
          nextSummaries.push(s);
        }
      }
      if (indexDirty && !records) {
        await writeConversationJson(path.join(dir, 'index.json'), { ...idx, conversations: nextSummaries });
      }
    }).catch(() => {});
  }
  return { projectsChecked, conversationsConverged, turnsConverged };
}
// Cold scan for orphaned Agent subprocesses that survived a prior service SIGKILL/restart
// (state converged to 'unknown' or left 'running' on disk with a still-alive matching PID).
export async function livingOrphans(this: ConversationsPorts, project: Project): Promise<Array<{ conversationId: string; turnId: string; pid: number; startedAt: string | null }>> {
  let dir = '';
  const records = this.ports.records?.(project);
  if (!records) try {
    dir = path.join(await this.ports.directory(project), 'conversations');
    await fs.access(path.join(dir, 'index.json'));
  } catch {
    return [];
  }
  const idx = records?.index() ?? await readJson<Index>(path.join(dir, 'index.json'), { format: 1, conversations: [] }).catch(() => ({ format: 1 as const, conversations: [] }));
  const activeIds = new Set(this.answering(project.id).map(a => a.conversationId));
  const found: Array<{ conversationId: string; turnId: string; pid: number; startedAt: string | null }> = [];
  for (const s of idx.conversations) {
    if (activeIds.has(s.conversationId)) continue;
    if (s.state !== 'running' && s.state !== 'unknown') continue;
    const conv = records ? records.load(s.conversationId) : await readJson<Conversation | null>(path.join(dir, s.conversationId + '.json'), null).catch(() => null);
    const last = conv?.turns?.at(-1);
    if (last && (last.state === 'running' || last.state === 'unknown') && typeof last.pid === 'number' && isSameProcessAlive(last.pid, last.startedAt)) {
      found.push({ conversationId: s.conversationId, turnId: last.id, pid: last.pid, startedAt: last.startedAt });
    }
  }
  return found;
}
export function liveTurn(this: ConversationsPorts, project: Project, c: Conversation, turn: Turn) { const live = this.live.get(project.id + '/' + c.id + '/' + turn.id); return live?.turn === turn ? live : undefined; }
// A message recorded as running that this service is not answering was being answered when
// Rho last stopped. What Claude Code did after the last kept step is not known, and nothing
// is sent again on its behalf.
export function view(this: ConversationsPorts, project: Project, c: Conversation, turn: Turn) {
  const lost = turn.descriptions?.some(d => d.state === 'describing' && !this.writing.has(project.id + '/' + c.id + '/' + turn.id + '/' + d.path));
  if (lost) turn = { ...turn, descriptions: turn.descriptions!.map(d => d.state === 'describing' && !this.writing.has(project.id + '/' + c.id + '/' + turn.id + '/' + d.path) ? { ...d, state: 'unknown' as const, reason: 'Rho stopped before the description arrived.' } : d) };
  // Read-only snapshots contain copies. Commands still require the exact
  // driver object through liveTurn before they can affect a running turn.
  const active = this.live.has(project.id + '/' + c.id + '/' + turn.id);
  if (turn.state !== 'running' || active) return !active && turn.evidence?.records.some(r => r.state === 'pending') ? { ...turn, evidence: { ...turn.evidence, records: turn.evidence.records.map(r => r.state === 'pending' ? { ...r, state: 'interrupted' as const, reason: 'Rho stopped before the capture was confirmed.' } : r) } } : turn;
  return { ...turn, permissions: turn.permissions?.map(p => p.state === 'pending' ? { ...p, state: 'cancelled' as const } : p), evidence: turn.evidence ? { ...turn.evidence, records: turn.evidence.records.map(r => r.state === 'pending' ? { ...r, state: 'interrupted' as const, reason: 'Rho stopped before this capture was confirmed.' } : r) } : undefined, state: 'unknown' as const, problem: turn.problem ?? 'Rho stopped before this message was answered. Steps after the last one shown are not known, and the message was not sent again.' };
}
export function reply(this: ConversationsPorts, project: Project, c: Conversation, turn: Turn) { return { conversation: this.listed(project, this.summary(c)), turn: this.view(project, c, turn) }; }
export function listed(this: ConversationsPorts, project: Project, s: Summary) {
  const live = [...this.live.values()].some(x => x.project.id === project.id && x.conversation.id === s.conversationId);
  const { changeId, requestDigest, listed, ...shown } = s;
  return { ...shown, state: s.state === 'running' && !live ? 'unknown' : s.state, waitingPermission: live && !!s.waitingPermission };
}

// The project's conversations, or those in its trash.
export async function list(this: ConversationsPorts, project: Project, input: { trashed?: boolean } = {}) {
  let index = await this.index(project);
  if (index.conversations.some(s => s.listed !== 2)) index = await this.serial(project.id, () => this.relist(project));
  return index.conversations.filter(s => !!s.trashedAt === !!input.trashed).map(s => this.listed(project, s)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
// Summaries written before lists carried their fields are rebuilt from the records once.
export async function relist(this: ConversationsPorts, project: Project) {
  const index = await this.index(project);
  if (!index.conversations.some(s => s.listed !== 2)) return index;
  const conversations = await Promise.all(index.conversations.map(async s => s.listed === 2 ? s
    : await this.load(project, s.conversationId).then(c => this.summary(c), () => ({ ...s, listed: 2 as const }))));
  const next = { ...index, conversations };
  const records = this.ports.records?.(project);
  if (records) await records.replaceIndex(next);
  else await writeConversationJson(path.join(await this.folder(project), 'index.json'), next);
  return next;
}
export async function reviewEvidence(this: ConversationsPorts, project: Project, annotationId: string) {
  const list = await this.list(project), turns: any[] = [], selected: any[] = []; let omitted = Math.max(0,list.length - 6);
  for (const summary of list.slice(0,6)) {
    const c = await this.load(project,summary.conversationId); omitted += Math.max(0,c.turns.length - 8);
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
export async function trash(this: ConversationsPorts, project: Project, by: string, input: { conversationId: string }) {
  const result = await this.serial(project.id, async () => {
    const c = await this.load(project, input.conversationId);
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
export async function restore(this: ConversationsPorts, project: Project, input: { conversationId: string }) {
  return this.serial(project.id, async () => {
    const c = await this.load(project, input.conversationId);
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
export async function deleteConversation(this: ConversationsPorts, project: Project, by: string, input: { conversationId: string }) {
  return this.serial(project.id, async () => {
    const c = await this.load(project, input.conversationId);
    requireThat(c.trashedAt, 'conflict', 'Move the conversation to the trash before deleting it.');
    requireThat(!this.drivers.has(project.id + '/' + c.id), 'conflict', 'Rho is still closing this conversation\'s Agent. Try again in a moment.');
    const records = this.ports.records?.(project), index = await this.index(project);
    const deleted = [...(index.deleted ?? []), { conversationId: c.id, changeId: c.changeId, requestDigest: c.requestDigest, deletedAt: now(), deletedBy: by }].slice(-this.limits.maxDeleted);
    const next = { ...index, conversations: index.conversations.filter(x => x.conversationId !== c.id), deleted };
    if (records) await records.delete(c.id, next);
    else {
      const directory = await this.folder(project);
      await writeConversationJson(path.join(directory, 'index.json'), next);
      await fs.rm(path.join(directory, c.id + '.json'), { force: true });
    }
    if (!records) await this.ports.changed(project, c.id).catch(() => {});
    return { conversationId: c.id, deleted: true as const };
  });
}
export async function read(this: ConversationsPorts, project: Project, input: { conversationId: string; turnId?: string; afterVersion?: number; before?: number; limit?: number }) {
  const { conversationId: id, turnId, afterVersion: after, before, limit } = input;
  requireThat(identity.test(id), 'not_found', 'No conversation has that identity in this project.');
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
  const page = this.ports.records?.(project)?.page(id, range, turnId);
  const c = page?.c ?? await this.load(project, id);
  let [start, end] = page ? [page.start, page.end] : range(c.version, c.turns.length);
  if (!page && turnId !== undefined) {
    start = c.turns.findIndex(t => t.id === turnId);
    requireThat(start >= 0, 'not_found', 'No message has that identity in this conversation.');
    end = start + 1;
  }
  const turns = page?.summary ? c.turns : c.turns.slice(start, end);
  return { conversation: this.listed(project, page?.summary ?? this.summary(c)), observation: this.sessionObservation(project, c),
    config: c.config ?? {}, first: start, turns: turns.map(t => this.view(project, c, t)) };
}
export function sessionObservation(this: ConversationsPorts, project: Project, c: Conversation): SessionObservation | null {
  return c.observation ? { ...c.observation, connected: !!this.drivers.get(project.id + '/' + c.id)?.driver.connected } : null;
}
export async function work(this: ConversationsPorts, project: Project, limit = 8) {
  const list = await this.list(project), sessions = [];
  for (const summary of list.slice(0, limit)) {
    const c = await this.load(project, summary.conversationId);
    sessions.push({ ...this.listed(project, this.summary(c)), backend: c.backend ?? 'claude-cli', sessionId: c.acpSessionId ?? c.nativeSessionId, observation: this.sessionObservation(project, c) });
  }
  return { sessions, omitted: Math.max(0, list.length - sessions.length) };
}
