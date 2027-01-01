import { countTurns, firstPosition } from '../storage/conversation-prefix.js';
import { admit } from './retention.js';
import type { ConversationsPorts } from '../conversations.js';
import type { Project } from '../state.js';
import type { UiLocation } from '../ui-context.js';
import type { Backend, Choices, ContinueSession, Conversation } from '../conversation-types.js';
import { requireThat, digest, canonical, now } from '@rho-workspace/plugin-contracts';
import { backendName, generic } from '../agent-commands.js';
import { sessionProducer } from '../session-identity.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { titleOf } from '../conversation-context.js';
import { windowsAncestors, isSameProcessAlive } from '../conversation-files.js';
import { agentTurnLimit } from '../conversation-presentation.js';

// The caller holds the request identity: a repeat with the same words returns the original
// conversation or message and starts nothing; changed words under that identity are refused.
// Without an Agent or settings named in the request, the person's saved ones are used and
// recorded with the conversation.
export async function start(this: Pick<ConversationsPorts,
    'capacity' | 'choices' | 'commandOf' | 'config' | 'index'
    | 'launch' | 'limits' | 'load' | 'message' | 'notHeld'
    | 'ports' | 'readSettings' | 'reply' | 'serial' | 'turn'
    | 'write'>, project: Project, by: string, input: { changeId: string; text: string; keepAnswer?: boolean; contexts?: string[]; uiContext?: UiLocation; backend?: Backend; config?: Choices; continue?: ContinueSession }) {
  requireThat(!input.backend || backendName(input.backend), 'invalid', 'Choose an Agent Rho starts.');
  if (input.config) this.choices(input.config);
  const from = input.continue;
  const isContextFork = from?.mode === 'context-fork';
  const text = this.message(input.text), requestDigest = digest(canonical({ text, ...(input.keepAnswer ? { keepAnswer: true } : {}), ...(input.contexts?.length ? { contexts: input.contexts } : {}), ...(input.backend ? { backend: input.backend } : {}), ...(input.config ? { config: input.config } : {}),
    ...(input.uiContext ? { uiContext: input.uiContext } : {}), ...(from ? { continue: { producer: from.producer, sessionId: from.sessionId, copy: from.copy, ...(from.mode ? { mode: from.mode } : {}) } } : {}) }));
  return this.serial(project.id, async () => {
    const index = await this.index(project), existing = index.conversations.find(x => x.changeId === input.changeId);
    requireThat(!index.deleted?.some(x => x.changeId === input.changeId), 'conflict', 'That request started a conversation that was later deleted. It is not started again.');
    if (existing) {
      requireThat(existing.requestDigest === requestDigest, 'conflict', 'That request identity already started a different conversation.');
      const c = await this.load(project, existing.conversationId, true);
      const first = firstPosition(c) ? this.ports.records(project).lookup(c.id, input.changeId) : c.turns[0];
      requireThat(first && first.requestDigest === requestDigest, 'storage', 'The original message is unavailable. Nothing was sent.');
      return this.reply(project, c, first);
    }
    requireThat(index.conversations.filter(x => !x.trashedAt).length < this.limits.maxConversations, 'limit', `This project keeps at most ${this.limits.maxConversations} conversations started in Rho. Move one to the trash to start another.`, { limit: 'maxConversations', maximum: this.limits.maxConversations });
    if (from && !from.copy && !isContextFork) {
      const already = index.conversations.find(x => x.sessionId === from.sessionId && sessionProducer(x) === from.producer);
      requireThat(!already, 'conflict', already?.trashedAt ? 'This session is a conversation in the trash. Restore it to continue.' : 'This session already continues as a conversation here. Open it to send your message.');
      await this.notHeld(project, from.producer, from.sessionId, false);
    }
    this.capacity();
    const saved = await this.readSettings();
    // A saved Agent the person has since removed is not used; the service's own is.
    const savedBackend = saved.backend && (!saved.backend.startsWith('acp:') || this.commandOf(saved.backend, saved)) ? saved.backend : null;
    const backend = isContextFork
      ? (input.backend ?? from?.backend ?? savedBackend ?? this.config.backend ?? 'claude-acp')
      : (from?.backend ?? input.backend ?? savedBackend ?? this.config.backend ?? 'claude-acp');
    const command = generic(backend) ? (this.commandOf(backend, saved) ?? from?.command) : undefined;
    requireThat(!generic(backend) || command, 'unavailable', backend === 'acp' ? 'No ACP command was named when Rho started. Add the Agent under Agents in Rho. Nothing was sent.' : 'That Agent is not added in Rho. Add it under Agents first. Nothing was sent.');
    const config = backend === 'claude-cli' ? undefined : input.config ?? saved.choices[backend];
    const at = now(), c: Conversation = { format: 2, backend, id: 'c-' + randomBytes(8).toString('hex'), changeId: input.changeId, requestDigest, createdAt: at, createdBy: by, updatedAt: at, version: 0, client: backend === 'codex-acp' ? 'codex' : generic(backend) ? 'acp' : 'claude-code', nativeSessionId: backend === 'claude-cli' ? randomUUID() : null, confirmed: false, principal: null, title: titleOf(text), turns: [], ...(config && Object.keys(config).length ? { config } : {}), ...(command ? { acpCommand: command } : {}) };
    for (const id of input.contexts ?? []) await this.ports.context?.(project, id);
    if (from) {
      c.origin = { producer: from.producer, sessionId: from.sessionId, where: from.where, copy: isContextFork ? true : from.copy, ...(from.mode ? { mode: from.mode } : {}) };
      if (!isContextFork) {
        if (from.copy) c.forkFrom = from.sessionId; else c.acpSessionId = from.sessionId;
      }
      c.title = from.title;
    }
    const turn = this.turn(input.changeId, requestDigest, by, text, 1);
    if (isContextFork && from?.contextSeed) turn.contextSeed = from.contextSeed;
    if (input.contexts?.length) turn.contexts = [...input.contexts];
    if (input.uiContext) turn.uiContext = await this.ports.uiContext?.(project, input.uiContext, this.limits);
    if (input.keepAnswer) turn.keepAnswer = true;
    admit(c, turn, this.limits);
    c.turns.push(turn);
    // Recorded before the process starts, so a crash in between leaves an unknown message, never a resend.
    await this.write(project, c);
    this.launch(project, c, turn);
    return this.reply(project, c, turn);
  });
}
/** Whether a process holding a session open is Rho's own connection to this conversation: the
 * Agent its adapter started. Codex names no holding process, but it lets one writer open a
 * thread at a time; while this conversation's own connection is open, that writer is Rho's.
 * On Windows the holder's parents are read with their start times from Win32_Process in one
 * call of at most 5 s (Windows soon gives a process id to another process: a parent that started
 * after its child is not its parent, and ends the walk). */
export async function owns(this: Pick<ConversationsPorts, 'drivers' | 'holderLookups'>, project: Project, conversationId: string, pid: number | undefined, producer?: string) {
  const driver = this.drivers.get(project.id + '/' + conversationId)?.driver as { pid?: number | null; connected?: boolean } | undefined, adapter = driver?.pid;
  if (!adapter) return false;
  if (!pid && producer === 'codex') return !!driver.connected;
  if (!pid) return false;
  if (process.platform === 'win32') {
    let pending = this.holderLookups.get(pid);
    if (!pending) {
      pending = windowsAncestors(pid).finally(() => this.holderLookups.delete(pid));
      this.holderLookups.set(pid, pending);
    }
    const ancestors = await pending;
    return ancestors.includes(adapter) && driver.pid === adapter &&
      this.drivers.get(project.id + '/' + conversationId)?.driver === driver;
  }
  const { execFile } = await import('node:child_process');
  let current = pid;
  for (let depth = 0; depth < 4 && current > 1; depth++) {
    const parent = await new Promise<number>(resolve => execFile('ps', ['-o', 'ppid=', '-p', String(current)], { timeout: 2000 }, (error, out) => resolve(error ? 0 : Number(String(out).trim()))));
    if (parent === adapter) return true;
    current = parent;
  }
  return false;
}
export async function notHeld(this: Pick<ConversationsPorts, 'owns' | 'ports'>, project: Project, producer: string, sessionId: string, existing: boolean, conversationId?: string) {
  if (producer !== 'claude-code' && producer !== 'codex') return;
  const found = await this.ports.nativeSession?.(project, producer, sessionId) ?? null;
  const holder = found?.open && !(conversationId && await this.owns(project, conversationId, found.open.pid, producer)) ? found.open : null;
  requireThat(!holder, 'condition', `This session is open in ${holder?.where ?? 'another window'}. Close it there to continue here${existing ? '' : ', or continue a copy'}. Nothing was sent.`, { heldBy: holder?.where ?? null });
}
export async function send(this: Pick<ConversationsPorts,
    'capacity' | 'launch' | 'limits' | 'liveTurn' | 'load'
    | 'message' | 'notHeld' | 'ports' | 'reply' | 'serial'
    | 'turn' | 'view' | 'write' | 'unsaved'>, project: Project, by: string, input: { conversationId: string; changeId: string; text: string; keepAnswer?: boolean; contexts?: string[]; uiContext?: UiLocation; continuationOf?: string }) {
  const text = this.message(input.text), requestDigest = digest(canonical({ text, ...(input.keepAnswer ? { keepAnswer: true } : {}), ...(input.contexts?.length ? { contexts: input.contexts } : {}), ...(input.uiContext ? { uiContext: input.uiContext } : {}), ...(input.continuationOf ? { continuationOf: input.continuationOf } : {}) }));
  return this.serial(project.id, async () => {
    const c = await this.load(project, input.conversationId, true);
    const existing = c.turns.find(t => t.changeId === input.changeId) ??
      (firstPosition(c) ? this.ports.records(project).lookup(c.id, input.changeId) : undefined);
    if (existing) {
      requireThat(existing.requestDigest === requestDigest, 'conflict', 'That request identity already sent a different message.');
      return this.reply(project, c, existing);
    }
    requireThat(c.turns.every(t => t.changeId !== undefined && t.requestDigest !== undefined), 'storage',
      'Older messages lack request identities. Check the original conversation before continuing. Nothing was sent.');
    requireThat(!c.trashedAt, 'conflict', 'This conversation is in the trash. Restore it to continue.');
    const last = c.turns.at(-1);
    const failed = this.unsaved.get(project.id + '/' + c.id);
    if (failed) {
      requireThat(failed === last, 'storage', 'The previous message has unsaved changes. Check its original record before continuing.');
      await this.write(project, c);
    }
    if (input.continuationOf) requireThat(last?.id === input.continuationOf && agentTurnLimit(last), 'condition', 'That message is not the latest confirmed Agent turn-limit stop. Nothing was continued.');
    requireThat(!last || last.state !== 'running' || !this.liveTurn(project, c, last), 'conflict', 'The Agent is still answering the previous message. Wait for it, or stop it, before sending another.');
    if ((last?.state === 'running' || last?.state === 'unknown') && last.pid) {
      const alive = isSameProcessAlive(last.pid, last.startedAt);
      requireThat(!alive, 'conflict', `The Agent from before Rho restarted may still be answering (process ${last.pid}). End that process before sending another message.`, { pid: last.pid, turnId: last.id, reason: 'orphan_agent_alive' });
    }
    requireThat(countTurns(c) < this.limits.maxTurns, 'limit', `A conversation keeps at most ${this.limits.maxTurns} messages. Start a new conversation.`, { limit: 'maxTurns', maximum: this.limits.maxTurns });
    // A session continued in a terminal or another app may be open there now.
    if (c.acpSessionId && (c.client === 'claude-code' || c.client === 'codex')) await this.notHeld(project, c.client, c.acpSessionId, true, c.id);
    this.capacity();
    for (const old of c.turns) if (old.state === 'running') Object.assign(old, this.view(project, c, old));
    for (const id of input.contexts ?? []) await this.ports.context?.(project, id);
    const turn = this.turn(input.changeId, requestDigest, by, text, countTurns(c) + 1);
    if (input.continuationOf) turn.continuationOf = input.continuationOf;
    if (input.contexts?.length) turn.contexts = [...input.contexts];
    if (input.uiContext) turn.uiContext = await this.ports.uiContext?.(project, input.uiContext, this.limits);
    if (input.keepAnswer) turn.keepAnswer = true;
    admit(c, turn, this.limits);
    c.turns.push(turn);
    try { await this.write(project, c); } catch (error) { c.turns.pop(); throw error; }
    this.launch(project, c, turn);
    return this.reply(project, c, turn);
  });
}
