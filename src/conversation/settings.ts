import path from 'node:path';
import type { ConversationsPorts } from '../conversations.js';
import type { Project } from '../state.js';
import { requireThat, Fault, readJson, now, atomicJson } from '@rho-workspace/plugin-contracts';
import { generic, type Command, locateProducerAcpCommand, sameCommand, harnessCommand, opencodeCommand, antigravityCommand, backendName, builtIn } from '../agent-commands.js';
import { acpDriver, type Choices, type AgentSettings, blankSettings, type Backend, type Offered, type AddedAgent, type LearnedEffortConstraint } from '../conversation-types.js';
import type { ConfigOption } from '@rho-workspace/plugin-agent/conversation';
import { installedAcpAgents, missingClient, acpEnvironment, knownAcpAgent, locate } from '@rho-workspace/plugin-agent/acp-command';
import { resolveClaudePreferred } from '../agent-preferences.js';
import { detectLocalAgents } from '../local-agents.js';
import {
  constraintKey,
  effortOptionId,
  filterEffortOptionsForModel,
  isEffortAllowed,
  mergeLearnedEffortConstraint,
  modelOptionId,
  parseEffortValidationError,
  resolveEffectiveModelKey,
  resolveEffortPolicy,
  sanitizeConfigForEffortOptions,
  type ParsedEffortError,
} from './effort-constraints.js';

function envForBackend(config: ConversationsPorts['config'], backend: string): NodeJS.ProcessEnv {
  return backend === 'claude-acp' ? { ...process.env, ...config.claudeAcp?.env } : process.env;
}

// A setting for the messages that follow. An open session changes now; otherwise the choice is
// recorded and applied when the session next opens. Never while a message is being answered.
export async function configure(this: Pick<ConversationsPorts,
    'choices' | 'config' | 'drivers' | 'listed' | 'liveTurn'
    | 'load' | 'offers' | 'readSettings' | 'recordEffortConstraint' | 'serial'
    | 'sessionObservation' | 'summary' | 'write'>, project: Project, by: string, input: { conversationId: string; configId: string; value: string | boolean }) {
  this.choices({ [input.configId]: input.value });
  return this.serial(project.id, async () => {
    const c = await this.load(project, input.conversationId, true), last = c.turns.at(-1);
    requireThat(c.backend === 'claude-acp' || c.backend === 'codex-acp' || generic(c.backend), 'unavailable', 'This conversation\'s Agent has no settings Rho can change.');
    requireThat(!c.trashedAt, 'conflict', 'This conversation is in the trash. Restore it to change its settings.');
    requireThat(!last || last.state !== 'running' || !this.liveTurn(project, c, last), 'conflict', 'The Agent is answering. Change its settings after this message.');
    const s = await this.readSettings();
    const rawOffered = c.observation?.config?.options ?? s.offered[c.backend]?.options;
    const modelId = modelOptionId(rawOffered), effortId = effortOptionId(rawOffered);
    const targetModel = input.configId === modelId && typeof input.value === 'string'
      ? input.value
      : (typeof c.config?.[modelId] === 'string' ? c.config[modelId] as string : undefined);
    const backendEnv = envForBackend(this.config, c.backend);
    const filteredOffered = rawOffered
      ? filterEffortOptionsForModel(rawOffered, { backend: c.backend, chosenModel: targetModel, cwd: project.root, env: backendEnv, learnedConstraints: s.effortConstraints })
      : undefined;
    if (filteredOffered && input.configId === effortId) {
      this.offers(filteredOffered, input.configId, input.value);
    }
    const driver = this.drivers.get(project.id + '/' + c.id)?.driver;
    if (acpDriver(driver) && driver.connected) {
      try { await driver.configure(input.configId, input.value); }
      catch (error) {
        const msg = error instanceof Error ? error.message : 'The Agent did not accept this setting.';
        const parsed = parseEffortValidationError(msg);
        if (parsed) {
          const modelKey = resolveEffectiveModelKey(rawOffered, targetModel);
          if (modelKey) await this.recordEffortConstraint(c.backend, modelKey, parsed, input.configId === effortId && typeof input.value === 'string' ? input.value : null).catch(() => {});
        }
        throw new Fault('invalid', msg);
      }
    } else {
      requireThat(filteredOffered, 'unavailable', 'The Agent has not reported its settings yet. Check what it offers first.');
      this.offers(filteredOffered, input.configId, input.value);
    }
    c.config = { ...c.config, [input.configId]: input.value };
    if (input.configId === modelId && typeof input.value === 'string') {
      const latestOptions = c.observation?.config?.options ?? rawOffered;
      const latestEffortOpt = latestOptions?.find(o => o.category === 'thought_level' && o.type === 'select');
      const policy = resolveEffortPolicy(latestOptions, { backend: c.backend, chosenModel: input.value, cwd: project.root, env: backendEnv, learnedConstraints: s.effortConstraints });
      const activeEffort = c.config[latestEffortOpt?.id ?? effortId] ?? latestEffortOpt?.current;
      if (latestEffortOpt && policy.safeFallback && typeof activeEffort === 'string' && !isEffortAllowed(activeEffort, policy)) {
        c.config = { ...c.config, [latestEffortOpt.id]: policy.safeFallback };
        if (acpDriver(driver) && driver.connected && (latestEffortOpt.values ?? []).some(v => v.value === policy.safeFallback)) {
          await driver.configure(latestEffortOpt.id, policy.safeFallback).catch(() => {});
        }
      }
    }
    await this.write(project, c);
    const observation = this.sessionObservation(project, c);
    return { conversation: this.listed(project, this.summary(c)), observation, config: sanitizeConfigForEffortOptions(c.config, observation?.config?.options) };
  });
}
export function choices(this: Pick<ConversationsPorts, 'limits'>, values: Choices) {
  requireThat(values && typeof values === 'object' && Object.keys(values).length <= this.limits.maxChoices, 'limit', `Choose at most ${this.limits.maxChoices} settings.`, { limit: 'maxChoices', maximum: this.limits.maxChoices });
  for (const [id, value] of Object.entries(values)) requireThat(id.length > 0 && id.length <= this.limits.maxChoiceChars && (typeof value === 'boolean' || (typeof value === 'string' && value.length > 0 && value.length <= this.limits.maxChoiceChars)), 'invalid', 'A setting is one offered value.', { limit: 'maxChoiceChars' });
  return values;
}
export function offers(options: ConfigOption[], id: string, value: string | boolean) {
  const option = options.find(o => o.id === id);
  requireThat(option, 'invalid', `The Agent does not offer the setting ${id}.`);
  requireThat(option.type === 'boolean' ? typeof value === 'boolean' : (option.values ?? []).some(v => v.value === value), 'invalid', `The Agent does not offer ${String(value)} for ${option.name}.`);
}
export async function readSettings(this: Pick<ConversationsPorts, 'config' | 'setEffortConstraints'>): Promise<AgentSettings> {
  if (!this.config.settingsFile) return blankSettings();
  const value = await readJson<AgentSettings>(this.config.settingsFile, blankSettings());
  requireThat(value?.format === 1 && value.choices && value.offered, 'storage', 'The Agent settings file is unreadable; it is kept as it is.');
  this.setEffortConstraints(value.effortConstraints ?? {});
  return value;
}
// Records server-learned effort constraints for one (backend, model) pair and evicts oldest
// entries past `maxEffortConstraints`. Never mutates external Agent config files.
export async function recordEffortConstraint(this: Pick<ConversationsPorts,
    'config' | 'effortConstraints' | 'limits' | 'readSettings' | 'serial'
    | 'setEffortConstraints'>, backend: Backend, modelKey: string, parsed: ParsedEffortError, activeEffort: string | null | undefined): Promise<Record<string, LearnedEffortConstraint>> {
  const key = constraintKey(backend, modelKey);
  const at = now();
  const mergeMap = (prev: Record<string, LearnedEffortConstraint>) => {
    const next: Record<string, LearnedEffortConstraint> = {
      ...prev,
      [key]: mergeLearnedEffortConstraint(prev[key], parsed, activeEffort, at),
    };
    const entries = Object.entries(next);
    if (entries.length > this.limits.maxEffortConstraints) {
      entries.sort((a, b) => a[1].updatedAt.localeCompare(b[1].updatedAt));
      for (const [evict] of entries.slice(0, entries.length - this.limits.maxEffortConstraints)) {
        delete next[evict];
      }
    }
    return next;
  };
  if (!this.config.settingsFile) {
    const merged = mergeMap(this.effortConstraints());
    this.setEffortConstraints(merged);
    return merged;
  }
  return this.serial('settings', async () => {
    const s = await this.readSettings();
    s.effortConstraints = mergeMap(s.effortConstraints ?? {});
    s.version++; s.updatedAt = at;
    await atomicJson(this.config.settingsFile!, s);
    this.setEffortConstraints(s.effortConstraints);
    return s.effortConstraints;
  });
}
export function settingsView(this: Pick<ConversationsPorts, 'agents' | 'binary' | 'checks' | 'config' | 'effortConstraints'>, s: AgentSettings) {
  const service = this.config.backend ?? 'claude-acp', added = s.added ?? [];
  const learnedConstraints = s.effortConstraints ?? this.effortConstraints();
  const filteredOffered: Partial<Record<Backend, Offered>> = {};
  const sanitizedChoices: Partial<Record<Backend, Choices>> = { ...s.choices };
  for (const [backend, off] of Object.entries(s.offered) as Array<[Backend, Offered | undefined]>) {
    if (!off) continue;
    const modelId = modelOptionId(off.options);
    const chosenModel = typeof s.choices[backend]?.[modelId] === 'string' ? s.choices[backend]![modelId] as string : undefined;
    const options = filterEffortOptionsForModel(off.options, {
      backend,
      chosenModel,
      env: envForBackend(this.config, backend),
      learnedConstraints,
    });
    filteredOffered[backend] = { ...off, options };
    if (s.choices[backend]) {
      sanitizedChoices[backend] = sanitizeConfigForEffortOptions(s.choices[backend], options);
    }
  }
  const installedBase = installedAcpAgents(process.env);
  const extraInstalled: Array<{ id: string; name: string; command: Command }> = [];
  for (const [id, name] of [['opencode', 'OpenCode'], ['antigravity', 'Antigravity']] as const) {
    if (installedBase.some(i => i.id === id)) continue;
    const cmd = locateProducerAcpCommand(id, process.env);
    if (cmd) extraInstalled.push({ id, name, command: cmd });
  }
  const allInstalled = [...installedBase, ...extraInstalled];
  return { version: s.version, updatedAt: s.updatedAt, backend: s.backend, serviceBackend: service, choices: sanitizedChoices, offered: filteredOffered, checking: [...this.checks.keys()], describe: { enabled: s.describe?.enabled !== false }, agents: this.agents(s),
    added: added.map(a => ({ backend: a.backend, name: a.name, command: [a.command.file, ...a.command.args], addedAt: a.addedAt })),
    // The ACP Agents Rho knows that are installed here and not yet added. Finding them reads PATH and user bin folders.
    installed: allInstalled.filter(i => !(this.config.acpCommand && sameCommand(i.command, this.config.acpCommand)) && !added.some(a => sameCommand(a.command, i.command)))
      .map(i => ({ id: i.id, name: i.name, command: [i.command.file, ...i.command.args] })),
    // Cold-read inventory of local Agents (desktop apps and CLIs) installed or configured on this machine.
    detected: detectLocalAgents({
      env: process.env,
      claudeExecutable: this.binary,
      codexExecutable: this.config.codex,
      acpCommand: this.config.acpCommand,
      added: added.map(a => ({ backend: a.backend, command: a.command })),
    }),
  };
}
// The command that starts an ACP Agent other than Claude Code or Codex: one the person added, or
// the one named when this service started.
export function commandOf(this: Pick<ConversationsPorts, 'config'>, backend: Backend, s: AgentSettings): Command | undefined {
  return backend === 'acp' ? this.config.acpCommand : s.added?.find(a => a.backend === backend)?.command;
}
// Which Agents this service can start: the person's installed clients, found as the adapters
// find them, the ACP command named when it started and the ACP Agents the person added. Looking
// starts nothing. The named command's Agent is named as Rho knows it, else as it named itself the
// last time it answered, else by its program.
export function agents(this: Pick<ConversationsPorts, 'binary' | 'config'>, s: AgentSettings) {
  const found = (problem: string | null) => problem ? { found: false, problem } : { found: true };
  const command = this.config.acpCommand, reported = s.offered.acp?.adapter?.name;
  return {
    // A command the embedding names is its own choice and is not looked for, as the adapters do.
    'claude-acp': found(this.config.claudeAcp?.command ? null : missingClient('claude', acpEnvironment('claude', { ...process.env }, this.binary))),
    'codex-acp': found(this.config.codexAcp?.command ? null : missingClient('codex', acpEnvironment('codex', { ...process.env }, this.config.codex))),
    acp: command ? { found: true, name: knownAcpAgent(command)?.name ?? (harnessCommand(command) ? 'DeepSeek Harness' : reported || path.basename(command.file).replace(/\.(exe|cmd)$/i, '')) } : { found: false, problem: 'No ACP command was named when Rho started.' },
    ...Object.fromEntries((s.added ?? []).map(a => [a.backend, locate(a.command.file, process.env) ? { found: true, name: a.name }
      : { found: false, name: a.name, problem: `${a.name} is no longer at ${a.command.file}. Install it again, or remove it and add it again.` }]))
  };
}
// Resolves the ACP backend & executable command for continuing external sessions of a known producer:
// checks `--acp-command`, then user-added ACP agents, and for OpenCode/Antigravity auto-detects
// locally installed CLIs (`opencode acp`, `agy acp`) so continuation works without manual setup.
export async function acpBackendForProducer(this: Pick<ConversationsPorts, 'config' | 'readSettings'>, producer: 'dsh' | 'opencode' | 'antigravity'): Promise<{ backend: Backend; command?: Command; autoDetected?: boolean; supportsFork: boolean } | null> {
  const matcher = producer === 'dsh' ? harnessCommand : producer === 'opencode' ? opencodeCommand : antigravityCommand;
  const supportsFork = producer !== 'dsh';
  if (matcher(this.config.acpCommand)) {
    return { backend: 'acp', command: this.config.acpCommand, supportsFork };
  }
  const added = (await this.readSettings()).added?.find(a => matcher(a.command));
  if (added) {
    return { backend: added.backend, command: added.command, supportsFork };
  }
  if (producer === 'opencode' || producer === 'antigravity') {
    const detected = locateProducerAcpCommand(producer, process.env);
    if (detected) {
      return { backend: `acp:${producer}`, command: detected, autoDetected: true, supportsFork };
    }
  }
  return null;
}
// The Agent that continues DeepSeek Harness's sessions: Harness's own ACP command, named when
// Rho started or added by the person.
export async function harness(this: Pick<ConversationsPorts, 'acpBackendForProducer'>): Promise<Backend | null> {
  return (await this.acpBackendForProducer('dsh'))?.backend ?? null;
}
export async function settings(this: Pick<ConversationsPorts, 'readSettings' | 'settingsView'>) { return this.settingsView(await this.readSettings()); }
// The person's Agent and settings for new conversations. Each Agent's choices are replaced as a
// whole and must be among the values it last offered; a stale version is refused.
export async function updateSettings(this: Pick<ConversationsPorts,
    'choices' | 'commandOf' | 'config' | 'offers' | 'readSettings'
    | 'serial' | 'settingsView'>, input: { expectedVersion: number; backend?: string | null; choices?: Partial<Record<string, Choices>>; describe?: { enabled: boolean } }) {
  requireThat(this.config.settingsFile, 'unavailable', 'This service keeps no Agent settings.');
  return this.serial('settings', async () => {
    const s = await this.readSettings();
    requireThat(s.version === input.expectedVersion, 'conflict', 'The Agent settings changed in another tab. Read them again.', { version: s.version });
    const startable = (backend: unknown) => backendName(backend) && (builtIn.includes(backend) || !!this.commandOf(backend, s));
    requireThat(input.backend == null || startable(input.backend), 'invalid', 'Choose an Agent Rho starts.');
    for (const [backend, values] of Object.entries(input.choices ?? {}) as Array<[Backend, Choices]>) {
      requireThat(startable(backend), 'invalid', 'Choose an Agent Rho starts.');
      this.choices(values);
      const offered = s.offered[backend]?.options;
      requireThat(offered || !Object.keys(values).length, 'unavailable', 'Check what this Agent offers first.');
      const modelId = modelOptionId(offered), effortId = effortOptionId(offered);
      const nextValues: Choices = { ...values };
      const filtered = offered
        ? filterEffortOptionsForModel(offered, {
            backend,
            chosenModel: typeof nextValues[modelId] === 'string' ? nextValues[modelId] as string : undefined,
            env: envForBackend(this.config, backend),
            learnedConstraints: s.effortConstraints,
          })
        : [];
      // When switching models, drop a carried-over effort choice that the newly chosen model
      // does not support so the model switch succeeds cleanly.
      const prevChoices = s.choices[backend];
      if (prevChoices && nextValues[modelId] !== prevChoices[modelId] && effortId in nextValues && nextValues[effortId] === prevChoices[effortId]) {
        const effOpt = filtered.find(o => o.id === effortId);
        if (!effOpt || (typeof nextValues[effortId] === 'string' && !(effOpt.values ?? []).some(v => v.value === nextValues[effortId]))) {
          delete nextValues[effortId];
        }
      }
      for (const [id, value] of Object.entries(nextValues)) this.offers(filtered, id, value);
      s.choices[backend] = nextValues;
    }
    if (input.backend !== undefined) s.backend = input.backend as Backend | null;
    if (input.describe) { requireThat(typeof input.describe.enabled === 'boolean', 'invalid', 'Say whether files are described.'); s.describe = { enabled: input.describe.enabled }; }
    s.version++; s.updatedAt = now();
    await atomicJson(this.config.settingsFile!, s);
    return this.settingsView(s);
  });
}
// Starts the Agent in this project to read the settings it offers, then removes that session and
// ends the process; no message is sent. The protected resource is local Agent processes: one
// check per Agent at a time (a second request waits for the same one), each bounded by connectTimeoutMs.
export async function check(this: Pick<ConversationsPorts, 'checks' | 'closing' | 'config' | 'inspect' | 'settings'>, project: Project, input: { backend: Backend }) {
  requireThat(backendName(input.backend), 'invalid', 'Choose an Agent Rho starts.');
  requireThat(this.config.settingsFile, 'unavailable', 'This service keeps no Agent settings.');
  requireThat(!this.closing, 'unavailable', 'Rho is closing. Nothing was started.');
  let pending = this.checks.get(input.backend);
  if (!pending) {
    pending = this.inspect(project, input.backend).finally(() => this.checks.delete(input.backend));
    this.checks.set(input.backend, pending);
  }
  await pending;
  return this.settings();
}
export async function inspect(this: Pick<ConversationsPorts,
    'binary' | 'commandOf' | 'config' | 'limits' | 'offer'
    | 'readSettings'>, project: Project, backend: Backend) {
  const { ClaudeAcpConversation, CodexAcpConversation, GenericAcpConversation } = await import('@rho-workspace/plugin-agent/conversation');
  const common = { cwd: project.root, mcpServers: [], limits: this.limits };
  const command = generic(backend) ? this.commandOf(backend, await this.readSettings()) : undefined;
  requireThat(!generic(backend) || command, 'unavailable', backend === 'acp' ? 'No ACP command was named when Rho started.' : 'That Agent is not added in Rho.');
  const claudePreferred = resolveClaudePreferred({ env: { ...process.env, ...this.config.claudeAcp?.env }, cwd: project.root });
  const driver = backend === 'codex-acp' ? new CodexAcpConversation({ ...this.config.codexAcp, ...common, codex: this.config.codex }) : command ? new GenericAcpConversation({ ...common, command }) : new ClaudeAcpConversation({ preferred: claudePreferred, ...this.config.claudeAcp, ...common, claude: this.binary });
  let found: Awaited<ReturnType<typeof driver.inspect>>;
  try { found = await driver.inspect(); }
  catch (error) { throw new Fault('unavailable', error instanceof Error ? error.message : 'The Agent could not be started.'); }
  await this.offer(backend, { at: now(), source: 'check', adapter: found.adapter, options: found.options, omitted: found.omitted });
}
export function offer(this: Pick<ConversationsPorts, 'config' | 'readSettings' | 'serial'>, backend: Backend, offered: Offered) {
  if (!this.config.settingsFile) return Promise.resolve();
  return this.serial('settings', async () => {
    const s = await this.readSettings();
    if (offered.source === 'conversation' && (s.offered[backend]?.at ?? '') > offered.at) return;
    s.offered[backend] = offered;
    await atomicJson(this.config.settingsFile!, s);
  });
}

// An ACP Agent the person adds for new conversations in every project. Rho starts its command once
// in this project, as a check does (it opens a session, reads what the Agent offers and removes
// the session; no message is sent), and keeps it only when the Agent answered. The command is
// the person's own: a program on PATH or a path to one, and its arguments. Adding the same
// command again checks it again; one start per command runs at a time.
export async function addAgent(this: Pick<ConversationsPorts, 'addOnce' | 'adding' | 'closing' | 'config'>, project: Project, input: { command: string[] }) {
  requireThat(this.config.settingsFile, 'unavailable', 'This service keeps no Agent settings.');
  requireThat(!this.closing, 'unavailable', 'Rho is closing. Nothing was started.');
  const [program, ...args] = input.command;
  const file = locate(program, process.env);
  requireThat(file, 'unavailable', `${program} was not found ${/[\\/]/.test(program) ? 'there' : 'on PATH'}. Install it, or give the path of its program.`);
  const command = { file: path.resolve(file), args }, key = JSON.stringify(command);
  let pending = this.adding.get(key);
  if (!pending) { pending = this.addOnce(project, command).finally(() => this.adding.delete(key)); this.adding.set(key, pending); }
  return pending;
}
export async function addOnce(this: Pick<ConversationsPorts,
    'config' | 'limits' | 'newName' | 'readSettings' | 'serial'
    | 'settingsView'>, project: Project, command: Command) {
  const known = knownAcpAgent(command), label = known?.name ?? path.basename(command.file);
  const room = (s: AgentSettings) => requireThat(s.added?.some(a => sameCommand(a.command, command)) || (s.added?.length ?? 0) < this.limits.maxAddedAgents, 'limit',
    `Rho keeps at most ${this.limits.maxAddedAgents} added Agents. Remove one first. Nothing was started.`, { limit: 'maxAddedAgents', maximum: this.limits.maxAddedAgents });
  room(await this.readSettings());
  const { GenericAcpConversation } = await import('@rho-workspace/plugin-agent/conversation');
  let found: Awaited<ReturnType<InstanceType<typeof GenericAcpConversation>['inspect']>>;
  try { found = await new GenericAcpConversation({ cwd: project.root, mcpServers: [], limits: this.limits, command }).inspect(); }
  catch (error) { throw new Fault('unavailable', `${label} did not start as an ACP Agent (${(error instanceof Error ? error.message : String(error)).replace(/\.$/, '')}). Nothing was added.`); }
  return this.serial('settings', async () => {
    const s = await this.readSettings(), added = s.added ?? [], existing = added.find(a => sameCommand(a.command, command));
    room(s);
    const name = existing?.name ?? known?.name ?? found.adapter?.name ?? label;
    const backend = existing?.backend ?? this.newName(known?.id ?? found.adapter?.name ?? label, added);
    if (!existing) s.added = [...added, { backend, name, command, addedAt: now() }];
    s.offered[backend] = { at: now(), source: 'check', adapter: found.adapter, options: found.options, omitted: found.omitted };
    s.version++; s.updatedAt = now();
    await atomicJson(this.config.settingsFile!, s);
    return this.settingsView(s);
  });
}
export function newName(seed: string, added: AddedAgent[]): `acp:${string}` {
  const base = seed.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'agent';
  for (let n = 1; ; n++) { const name = `acp:${base}${n > 1 ? '-' + n : ''}` as const; if (!added.some(a => a.backend === name)) return name; }
}
// Removing an added Agent takes it out of every Agent menu. Its conversations stay, each with
// the command it started with, so they can still be read and continued.
export async function removeAgent(this: Pick<ConversationsPorts, 'config' | 'readSettings' | 'serial' | 'settingsView'>, input: { backend: string }) {
  requireThat(this.config.settingsFile, 'unavailable', 'This service keeps no Agent settings.');
  return this.serial('settings', async () => {
    const s = await this.readSettings(), backend = input.backend as Backend;
    requireThat(s.added?.some(a => a.backend === backend), 'not_found', 'No Agent added in Rho has that name.');
    s.added = s.added!.filter(a => a.backend !== backend);
    delete s.choices[backend]; delete s.offered[backend];
    if (s.backend === backend) s.backend = null;
    s.version++; s.updatedAt = now();
    await atomicJson(this.config.settingsFile!, s);
    return this.settingsView(s);
  });
}
