import { prefixOf } from '../storage/conversation-prefix.js';
import path from 'node:path';
import * as fs from 'node:fs/promises';
import type { ConversationsPorts } from '../conversations.js';
import type { Project } from '../state.js';
import { acpDriver, blankSettings, type Conversation, type Turn, type Live, type Backend, type Step, type Permission } from '../conversation-types.js';
import { now, requireThat, Fault } from '@rho-workspace/plugin-contracts';
import { disk, compare, hasNativeSessionChanged } from '../conversation-files.js';
import { fileURLToPath } from 'node:url';
import type { SessionObservation, ConversationEvent, AgentConversation } from '@rho-workspace/plugin-agent/conversation';
import { generic } from '../agent-commands.js';
import { staticNotesInstructions, notesInstructions, projectPathsInstructions } from '../project-notes.js';
import { resolveClaudePreferred } from '../agent-preferences.js';
import { projectPath, commandFiles } from '../work-graph.js';
import { isIgnoredProjectPath } from '../project-ignore.js';
import { type TurnEvidence, privateEvidencePath } from '../evidence-capture.js';
import { canAppend, retain, omitted, permissionBytes, structural } from './retention.js';
import { lostSession, earlierQuestions } from '../conversation-context.js';
import { toolActivity, displayCommand } from '../conversation-presentation.js';
import { uiContextPrompt } from '../ui-context.js';
import {
  effortOptionId,
  modelOptionId,
  parseEffortValidationError,
  readClaudeCapabilityHints,
  resolveDriverEffortPlan,
  resolveEffectiveModelKey,
  resolveEffortPolicy,
} from './effort-constraints.js';

export interface SessionInstructionOptions {
  backend: Conversation['backend'];
  conversationId: string;
  project: Pick<Project, 'root' | 'workspace' | 'sources'>;
  notebook: boolean;
  workGraphEnabled: boolean;
  bareSession: boolean;
  workDigestDisabled: boolean;
  preseededContracts?: Record<string, string>;
  digestBlock?: string;
}

export function isClaudeInlineDigest(
  backend: Conversation['backend'],
  workGraphEnabled: boolean,
  workDigestDisabled: boolean,
): boolean {
  return backend === 'claude-acp' && workGraphEnabled && !workDigestDisabled;
}

// Assemble session system-prompt instructions across both static (prefix-cached Claude ACP)
// and dynamic (`claude-cli`, `codex-acp`, generic ACP, or digest/graph-disabled) paths.
export function buildSessionInstructions(options: SessionInstructionOptions): {
  claudeInlineDigest: boolean;
  notesBlock: string;
  pathsBlock: string;
  digestBlock: string;
  instructions: string;
} {
  const claudeInlineDigest = isClaudeInlineDigest(options.backend, options.workGraphEnabled, options.workDigestDisabled);
  const notesBlock = options.bareSession
    ? ''
    : claudeInlineDigest
      ? staticNotesInstructions({ notebook: options.notebook, workGraph: options.workGraphEnabled })
      : notesInstructions(options.conversationId, {
          notebook: options.notebook,
          workGraph: options.workGraphEnabled,
          preseededContracts: options.preseededContracts,
        });
  const pathsBlock = claudeInlineDigest
    ? ''
    : projectPathsInstructions(options.project, { workGraph: options.workGraphEnabled, bare: options.bareSession });
  const digestBlock = options.workDigestDisabled || !options.workGraphEnabled || options.backend === 'claude-acp'
    ? ''
    : (options.digestBlock ?? '');
  const instructions = [notesBlock, pathsBlock, digestBlock].filter(Boolean).join('\n\n');
  return { claudeInlineDigest, notesBlock, pathsBlock, digestBlock, instructions };
}

export function formatTurn1DigestSuffix(options: {
  conversationId: string;
  project: Pick<Project, 'name' | 'root'>;
  rawDigest?: string;
  bareSession?: boolean;
}): string {
  const rawDigest = (options.rawDigest ?? '').trim();
  const safeConv = options.conversationId.replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 128);
  if (rawDigest) {
    return '\n\n' + rawDigest.replace(/^<rho_work_state_digest\b/, `<rho_work_state_digest session="${safeConv}"`);
  }
  if (!options.bareSession) {
    const pName = options.project.name ?? path.basename(options.project.root);
    return `\n\n<rho_session_context session="${safeConv}" project="${pName}" root="${options.project.root}">\nNo prior work lines or open notes yet; treat .rho/ as private host state and do not inspect it (only .rho/scratch/ is writable for temp files).\n</rho_session_context>`;
  }
  return '';
}

export interface TurnUtteranceOptions {
  text: string;
  uiContext?: Turn['uiContext'];
  continuationOf?: string;
  originalTaskText?: string;
  contexts?: string[];
  contextSeed?: string;
  turn1DigestSuffix?: string;
}

// Keep a user's leading `/command` at byte offset 0 on Turn 1 while appending trailing
// session/digest context (and placing any continuation seed after a leading `/command`).
export function buildTurnUtterance(options: TurnUtteranceOptions): string {
  const baseUtterance = options.text
    + uiContextPrompt(options.uiContext)
    + (options.continuationOf && options.originalTaskText !== undefined ? '\n\nOriginal task:\n' + options.originalTaskText : '')
    + (options.contexts?.length ? '\n\nRead these exact frozen review contexts with context.read before responding: ' + options.contexts.join(', ') + '. Reply with annotation.reply and explicit result resource versions.' : '')
    + (options.turn1DigestSuffix ?? '');
  if (!options.contextSeed) return baseUtterance;
  return options.text.startsWith('/') ? baseUtterance + '\n\n' + options.contextSeed : options.contextSeed + '\n\n' + baseUtterance;
}

export function launch(this: Pick<ConversationsPorts,
    'cancelPermissions' | 'capture' | 'describe' | 'drivers' | 'flushes'
    | 'limits' | 'live' | 'ports' | 'retire' | 'run'
    | 'serial' | 'settling' | 'textOnly' | 'write'>, project: Project, c: Conversation, turn: Turn) {
  const key = project.id + '/' + c.id + '/' + turn.id, controller = new AbortController();
  const live: Live = { project, conversation: c, turn, controller, done: Promise.resolve(), stop: (reason, by) => {
    if (turn.stop || turn.state !== 'running') return;
    turn.stop = { requestedAt: now(), by, reason };
    controller.abort(); this.cancelPermissions(project, c);
  } };
  if (this.ports.capture) turn.evidence = { records: [], omitted: 0, bytes: 0, snapshots: 0 };
  this.live.set(key, live);
  live.done = this.run(live).catch(() => { turn.problem ??= 'Rho lost track of this message. Received steps were kept; it was not sent again.'; })
    .finally(async () => {
      if (turn.state === 'running') turn.state = 'unknown';
      turn.endedAt ??= now();
      if (live.before) {
        const after = await disk(project.root, this.limits.maxComparedFiles).catch(() => null);
        if (after) {
          turn.files = compare(live.before, after, this.limits.maxChangedFiles);
          for (const file of turn.files.changed) if (file.change !== 'removed') this.capture(live, file.path, 'turn-end');
          await live.describing; await this.describe(live, true);
        }
      }
      await Promise.all(live.captures ?? []);
      this.cancelPermissions(project, c);
      const pending = this.flushes.get(project.id + '/' + c.id); if (pending) { clearTimeout(pending); this.flushes.delete(project.id + '/' + c.id); this.textOnly.delete(project.id + '/' + c.id); }
      if (c.acpSessionId && (c.client === 'claude-code' || c.client === 'codex') && this.ports.nativeSession) {
        const snapped = await this.ports.nativeSession(project, c.client, c.acpSessionId).catch(() => null);
        if (snapped && typeof snapped.bytes === 'number') {
          c.nativeWatermark = {
            bytes: snapped.bytes,
            ...(typeof snapped.turns === 'number' ? { turns: snapped.turns } : {}),
            lastAt: snapped.lastAt,
          };
        }
      }
      try { await this.serial(project.id, () => this.write(project, c)); }
      catch { /* write exposes the uncommitted turn until a successful checkpoint */ }
      finally { this.live.delete(key); }
      const settle = Promise.resolve(this.ports.turnSettled?.(project, c.id)).catch(() => {});
      this.settling.add(settle);
      try { await settle; } finally { this.settling.delete(settle); }
      const entry = this.drivers.get(project.id + '/' + c.id);
      if (entry) { entry.timer = setTimeout(() => void this.serial('driver-pool', async () => {
        if ([...this.live.values()].some(x => x.project.id === project.id && x.conversation.id === c.id)) return;
        if (this.drivers.get(project.id + '/' + c.id) === entry) await this.retire(project.id + '/' + c.id);
      }).catch(() => {}), this.limits.idleMs); entry.timer.unref(); }
    });
}
export async function changedElsewhere(this: Pick<ConversationsPorts, 'ports'>, project: Project, c: Conversation) {
  if (!c.acpSessionId || (c.client !== 'claude-code' && c.client !== 'codex')) return false;
  const previous = c.turns.at(-2), found = await this.ports.nativeSession?.(project, c.client, c.acpSessionId).catch(() => null);
  return hasNativeSessionChanged(c.nativeWatermark, found, previous?.endedAt);
}
export async function driver(this: Pick<ConversationsPorts,
    'binary' | 'capture' | 'changedElsewhere' | 'config' | 'drivers'
    | 'limits' | 'live' | 'offer' | 'ports' | 'readSettings'
    | 'retire' | 'schedule' | 'serial'>, project: Project, c: Conversation) {
  return this.serial('driver-pool', async () => {
    const key = project.id + '/' + c.id, old = this.drivers.get(key);
    if (old?.timer) clearTimeout(old.timer);
    // An open connection keeps the session as it last saw it. When the session went on in
    // another window since, it is opened again from the Agent's own record.
    if (old?.driver.connected && !await this.changedElsewhere(project, c)) return old.driver;
    if (old) await this.retire(key);
    if (this.drivers.size >= this.limits.maxConnections) {
      const idle = [...this.drivers].find(([k]) => ![...this.live.values()].some(x => x.project.id + '/' + x.conversation.id === k));
      requireThat(idle, 'limit', 'All Agent connections are busy. Wait for one to finish.', { limit: 'maxConnections' });
      await this.retire(idle[0]);
    }
    const grant = await this.ports.grant(project, c); c.principal = grant.principal;
    const bareSession = process.env.RHO_DISABLE_NOTES_INSTRUCTIONS === '1';
    const workGraphEnabled = process.env.RHO_DISABLE_WORK_GRAPH !== '1';
    const workDigestDisabled = process.env.RHO_DISABLE_WORK_DIGEST === '1';
    const preseededContracts = (!bareSession && process.env.RHO_DISABLE_MCP_PRESEED !== '1')
      ? (await this.ports.preseedContracts?.(project, grant.principal).catch(() => ({})) ?? {})
      : {};
    const claudeInlineDigest = isClaudeInlineDigest(c.backend, workGraphEnabled, workDigestDisabled);
    const mcpEnv = [
      { name: 'RHO_AGENT_CONNECTION', value: grant.file },
      ...(!workGraphEnabled ? [{ name: 'RHO_DISABLE_WORK_GRAPH', value: '1' }] : []),
      ...(claudeInlineDigest ? [{ name: 'RHO_MCP_OMIT_INSTRUCTIONS', value: '1' }] : []),
    ];
    const mcpServers = [{ name: 'rho', command: process.execPath, args: [fileURLToPath(import.meta.resolve('@rho-workspace/plugin-agent/mcp'))], env: mcpEnv }];
    const { ClaudeAcpConversation, CodexAcpConversation, ClaudeCliConversation, GenericAcpConversation } = await import('@rho-workspace/plugin-agent/conversation');
    const observed = { observation: c.observation, observe: (observation: SessionObservation) => {
      requireThat(observation.sessionId === c.acpSessionId, 'conflict', 'The observed Agent session differs from the retained identity.');
      if (Buffer.byteLength(JSON.stringify(observation)) > this.limits.maxObservationBytes) {
        if (c.observation) {
          c.observation.omitted++;
          c.observation.connected = observation.connected;
          if (!observation.connected) for (const t of c.observation.tools) if (t.outcome === 'requested') t.outcome = 'unknown';
        }
        const current = c.turns.at(-1);
        if (current?.state === 'running') omitted(current, 'observation');
        this.schedule(project, c); return;
      }
      const config = observation.config, learned = config && config.at !== c.observation?.config?.at && config.origin === 'initial' && !c.config && (c.backend === 'claude-acp' || c.backend === 'codex-acp' || generic(c.backend));
      c.observation = observation; this.schedule(project, c);
      for (const live of this.live.values()) if (live.project.id === project.id && live.conversation.id === c.id) {
        for (const tool of observation.tools ?? []) if (tool.origin !== 'history' && Date.parse(tool.at) >= Date.parse(live.turn.sentAt)) for (const location of tool.locations ?? []) this.capture(live, location.path, 'tool:' + tool.id + ':' + tool.outcome);
      }
      // A first session opened without the person's choices shows what the Agent offers by default.
      if (learned) void this.offer(c.backend as Backend, { at: config.at, source: 'conversation', adapter: c.adapter ?? null, options: config.options, omitted: config.omitted }).catch(() => {});
    } };
    // Every session started here is told about the project's shared notes and its section.
    // Claude-ACP keeps `systemPrompt` byte-identical across sessions (`staticNotesInstructions`)
    // and receives its dynamic `<rho_work_state_digest>` as a trailing Turn-1 `user` block in `run()`
    // (avoiding `role: "system"` hoisting above `# Environment` and `tools` on prefix-cached gateways).
    const digestBlock = workDigestDisabled || !workGraphEnabled || c.backend === 'claude-acp'
      ? ''
      : (await this.ports.workDigest?.(project, preseededContracts).catch(() => '') ?? '');
    const { instructions } = buildSessionInstructions({
      backend: c.backend,
      conversationId: c.id,
      project,
      notebook: !!this.ports.notebook?.(),
      workGraphEnabled,
      bareSession,
      workDigestDisabled,
      preseededContracts,
      digestBlock,
    });
    const hasUiContext = Boolean(c.turns.at(-1)?.uiContext);
    const savedSettings = c.backend && c.backend !== 'claude-cli' ? await this.readSettings().catch(() => blankSettings()) : blankSettings();
    const backendEnv = c.backend === 'claude-acp' ? { ...process.env, ...this.config.claudeAcp?.env } : process.env;
    const knownOptions = c.observation?.config?.options ?? (c.backend && c.backend !== 'claude-cli' ? savedSettings.offered[c.backend]?.options : undefined);
    const effortPlan = c.backend && c.backend !== 'claude-cli'
      ? resolveDriverEffortPlan(knownOptions, {
          backend: c.backend,
          config: c.config,
          resumed: Boolean(c.acpSessionId),
          cwd: project.root,
          env: backendEnv,
          learnedConstraints: savedSettings.effortConstraints,
        })
      : { preferred: null, config: c.config, steppedConfig: false };
    if (effortPlan.steppedConfig && effortPlan.config) c.config = effortPlan.config;
    const common = { cwd: project.root, mcpServers, limits: this.limits, sessionId: c.acpSessionId, ...(!c.acpSessionId && c.forkFrom ? { forkFrom: c.forkFrom } : {}), config: effortPlan.config, instructions, ...observed };
    // A conversation started before Rho kept its ACP command uses the one named at this start.
    const command = generic(c.backend) ? c.acpCommand ?? (c.backend === 'acp' ? this.config.acpCommand : undefined) : undefined;
    requireThat(!generic(c.backend) || command, 'unavailable', 'This conversation\'s ACP Agent was named when Rho started, and this start names none. Start Rho with the same --acp-command to continue it.');
    const claudePreferred = {
      ...resolveClaudePreferred({ env: backendEnv, cwd: project.root }),
      ...(effortPlan.preferred ?? {}),
    };
    const driver = c.backend === 'codex-acp'
      ? new CodexAcpConversation({ ...(effortPlan.preferred ? { preferred: effortPlan.preferred } : {}), ...this.config.codexAcp, ...common, codex: this.config.codex })
      : c.backend === 'claude-acp'
        ? new ClaudeAcpConversation({
            preferred: claudePreferred,
            ...this.config.claudeAcp,
            env: { ...this.config.claudeAcp?.env, RHO_CONVERSATION_ID: c.id },
            ...common,
            claude: this.binary,
            plugins: [...this.config.claudeAcp?.plugins ?? [], ...await this.ports.claudePlugins?.(project, { hasUiContext }) ?? []],
          })
        : command
          ? new GenericAcpConversation({ ...(effortPlan.preferred ? { preferred: effortPlan.preferred } : {}), ...common, command })
          : new ClaudeCliConversation({ cwd: project.root, binary: this.binary, sessionId: c.nativeSessionId!, confirmed: c.confirmed, projectName: project.name ?? path.basename(project.root), mcpServers, limits: this.limits, instructions });
    this.drivers.set(key, { driver, project, conversation: c }); return driver;
  });
}
// A message keeps the versions of its files it saw. Seeing the same bytes again adds nothing:
// a step that finds a file exactly as an earlier capture of this message kept it leaves no
// record and spends no budget, and a write's file that does not exist yet is not looked for.
// A quarter of the record, snapshot and byte budget waits for the files the message changed,
// captured when it ends, so a script rewritten many times cannot crowd out its results.
// Looking is bounded too: at most four times the record budget of attempts per message.
export function capture(this: Pick<ConversationsPorts, 'limits' | 'ports' | 'schedule' | 'serial' | 'write'>, live: Live, reported: string, phase: string) {
  const file = projectPath(reported, live.project), evidence = live.turn.evidence;
  if (!file || isIgnoredProjectPath(file) || !evidence || !this.ports.capture || !/\.(?:R|r|Rmd|qmd|py|md|txt|json|csv|tsv|png|jpe?g|svg|pdf|sql|sh|js|mjs|cjs|ts|tsx|jsx|css|html|yaml|yml|toml)$/.test(file)) return;
  if (Buffer.byteLength(file) > 1024 || Buffer.byteLength(phase) > 1152) { evidence.omitted++; return; }
  const key = phase + ':' + file, tried = live.tried ??= new Set<string>();
  // A step is reported again with each update; once looked at, it is not looked at again.
  if (tried.has(key) || evidence.records.some(r => r.key === key)) return;
  const final = phase === 'turn-end', files = Math.min(this.limits.maxCaptureFiles, 64);
  // A capture of this file still waiting its turn will read it no earlier than now.
  if (!final && evidence.records.some(r => r.path === file && r.state === 'pending')) return;
  const reserve = final ? 0 : Math.floor(files / 4), reserveBytes = final ? 0 : Math.floor(this.limits.maxCaptureBytes / 4);
  if (evidence.records.length >= files - reserve || (!final && (live.attempts ?? 0) >= files * 4)) { evidence.omitted++; return; }
  if (!final) live.attempts = (live.attempts ?? 0) + 1;
  tried.add(key);
  const record: TurnEvidence['records'][number] = { key, path: file, phase, requestedAt: now(), state: 'pending', snapshots: [] };
  evidence.records.push(record);
  if(privateEvidencePath(file)){record.state='unavailable';record.reason='Known connection or credential location excluded from automatic evidence.';this.schedule(live.project,live.conversation);return;}
  // Persist the pending observation before acquiring bytes. Read/reconnect never runs this.
  const lanes = live.captures ??= [], lane = 0;
  lanes[lane] = (lanes[lane] ?? Promise.resolve()).then(async () => {
    await this.serial(live.project.id, () => this.write(live.project, live.conversation));
    const drop = () => { evidence.records.splice(evidence.records.indexOf(record), 1); };
    // The file as the last capture of this message saw it, by size and modification time.
    const seen = live.seen ??= new Map<string, string>();
    const stat = file.startsWith('@') ? null : await fs.stat(path.join(live.project.root, file)).catch(() => undefined);
    if (stat === undefined && phase.endsWith(':requested')) { drop(); this.schedule(live.project, live.conversation); return; }
    const shape = stat ? stat.size + ':' + stat.mtimeMs : '';
    if (shape && seen.get(file) === shape) { drop(); this.schedule(live.project, live.conversation); return; }
    if (evidence.bytes >= this.limits.maxCaptureBytes - reserveBytes || evidence.snapshots >= this.limits.maxCaptureFiles - reserve) { record.state = 'unavailable'; record.reason = 'The turn snapshot budget was reached.'; return; }
    try {
      const captured = await this.ports.capture!(live.project, file, Math.min(this.limits.maxSnapshotBytes, this.limits.maxCaptureBytes - reserveBytes - evidence.bytes), this.limits.maxCaptureFiles - reserve - evidence.snapshots);
      const kept = new Set(evidence.records.filter(r => r !== record).flatMap(r => r.snapshots.map(s => s.resource.id + '@' + s.resource.version)));
      const fresh = captured.snapshots.filter(s => !kept.has(s.resource.id + '@' + s.resource.version));
      // Only a file with no unsaved buffer beside it is known by its size and time alone.
      if (shape && captured.snapshots.length && captured.snapshots.every(s => s.source.kind === 'disk')) seen.set(file, shape);
      if (captured.snapshots.length && !fresh.length) { drop(); this.schedule(live.project, live.conversation); return; }
      record.snapshots = captured.snapshots; record.reason = captured.reason;
      record.state = captured.snapshots.length ? 'captured' : 'unavailable';
      evidence.bytes += fresh.reduce((n, r) => n + r.bytes, 0); evidence.snapshots += fresh.length;
    } catch (error) { record.state = 'unavailable'; record.reason = error instanceof Fault ? error.message : 'The file could not be captured; earlier snapshots are kept.'; }
    this.schedule(live.project, live.conversation);
  }).catch(() => { record.state = 'interrupted'; record.reason = 'The capture could not be confirmed.'; });
}
export function observe(this: Pick<ConversationsPorts, 'capture' | 'limits' | 'ports' | 'schedule'>, live: Live, event: ConversationEvent) {
  const { project, conversation: c, turn } = live;
  if (event.type === 'started') { turn.pid = event.pid; turn.startedAt ??= now(); }
  if (event.type === 'model') turn.model = event.model;
  if (event.type === 'retry') {
    if (!turn.retry && !event.retry) return;
    turn.retry = event.retry;
  }
  if (event.type === 'limit') live.stop(event.reason, 'rho');
  if (event.type === 'step') {
    const incoming = event.step;
    const refs: string[] = [];
    if (incoming.kind === 'tool' && !incoming.detailCut) {
      const action = toolActivity(incoming as any, null, project.root);
      if (action.targetKind === 'path' && (action.location || incoming.detail)) {
        const file = action.location ?? incoming.detail!;
        const ref = projectPath(file, project);
        if (ref && !privateEvidencePath(ref) && Buffer.byteLength(ref) <= 1024) refs.push(ref);
        this.capture(live, file, 'step:' + incoming.id + ':' + incoming.outcome);
      }
      // A command's files are captured however its row reads (an install names its packages).
      if (action.action === 'execute' && incoming.detail) for (const file of commandFiles(displayCommand(incoming.detail), project)) {
        if (!privateEvidencePath(file) && refs.length < 4 && Buffer.byteLength(file) <= 1024) refs.push(file);
        this.capture(live, file, 'command:' + incoming.id + ':' + incoming.outcome);
      }
    }
    // Consecutive CLI blocks can lack message IDs. Tools, gaps and explicit
    // identities still delimit segments inside retain.
    const append = event.append ?? (c.backend === 'claude-cli' && incoming.kind === 'text' && !incoming.id);
    const delta = retain(turn, incoming, append, this.limits, event.updateOnly, refs);
    if (delta && canAppend(turn) && this.ports.delta?.(project, {
      projectId: project.id, conversationId: c.id, turnId: turn.id, index: turn.steps.length - 1,
      at: delta.step.at, id: delta.step.id, offset: delta.offset, text: delta.text,
      baseVersion: c.version, structureRevision: turn.structureRevision, seq: delta.step.seq,
    })) {
      this.schedule(project, c, true);
      return;
    }
  }
  if (event.type === 'omission') omitted(turn, event.kind, event.partial);
  this.schedule(project, c);
}
async function learnEffortFailure(
  ports: Pick<ConversationsPorts, 'config' | 'effortConstraints' | 'recordEffortConstraint'>,
  project: Project,
  c: Conversation,
  turn: Turn,
  driver: AgentConversation,
): Promise<void> {
  if (turn.state !== 'failed' || !c.backend || c.backend === 'claude-cli') return;
  const lastText = [...turn.steps].reverse().find(s => s.kind === 'text' && s.text)?.text ?? '';
  const diagnostic = [turn.problem, turn.result?.message, lastText].filter(Boolean).join('\n');
  const parsed = parseEffortValidationError(diagnostic);
  if (!parsed) return;
  const env = c.backend === 'claude-acp' ? { ...process.env, ...ports.config.claudeAcp?.env } : process.env;
  const hints = c.backend === 'claude-acp' ? readClaudeCapabilityHints(project.root, env) : undefined;
  const options = c.observation?.config?.options;
  const modelId = modelOptionId(options);
  const effortOpt = options?.find(o => o.category === 'thought_level' && o.type === 'select');
  const effortId = effortOptionId(options);
  const chosenModel = typeof c.config?.[modelId] === 'string' ? c.config[modelId] as string : turn.model;
  const modelKey = resolveEffectiveModelKey(options, chosenModel, hints);
  if (!modelKey) return;
  const activeEffort = typeof c.config?.[effortId] === 'string'
    ? c.config[effortId] as string
    : (typeof effortOpt?.current === 'string' ? effortOpt.current : null);
  const learnedConstraints = await ports.recordEffortConstraint(c.backend, modelKey, parsed, activeEffort)
    .catch(() => ports.effortConstraints());
  const policy = resolveEffortPolicy(options, {
    backend: c.backend,
    chosenModel,
    cwd: project.root,
    env,
    claudeHints: hints,
    learnedConstraints,
  });
  if (!policy.safeFallback) return;
  c.config = { ...c.config, [effortId]: policy.safeFallback };
  if (acpDriver(driver) && driver.connected && effortOpt && (effortOpt.values ?? []).some(v => v.value === policy.safeFallback)) {
    await driver.configure(effortId, policy.safeFallback).catch(() => {});
  }
  const suffix = `Rho hid unsupported effort values for ${modelKey} and switched effort to ${policy.safeFallback}. Try sending again.`;
  turn.problem = lastText && parseEffortValidationError(lastText)
    ? suffix
    : (turn.problem ? `${turn.problem}\n${suffix}` : suffix);
}

export async function run(this: Pick<ConversationsPorts,
    'config' | 'describe' | 'describing' | 'driver' | 'effortConstraints'
    | 'limits' | 'observe' | 'permissions' | 'ports' | 'recordEffortConstraint'
    | 'retire' | 'schedule' | 'serial' | 'write'>, live: Live) {
  const { project, conversation: c, turn, controller } = live;
  if (turn.stop) { turn.state = 'stopped'; return; }
  live.before = await disk(project.root, this.limits.maxComparedFiles).catch(() => null);
  let driver: AgentConversation;
  try { driver = await this.driver(project, c); }
  catch (e) { turn.state = 'failed'; turn.problem = e instanceof Fault ? e.message : 'Rho could not connect this conversation to the project.'; return; }
  const wall = this.limits.turnWallMs === undefined ? undefined : setTimeout(() => live.stop('wall-limit', 'rho'), this.limits.turnWallMs); wall?.unref();
  const ticking = setInterval(() => void this.describe(live), this.describing.everyMs); ticking.unref();
  try {
    let attached = false;
    const send = (utterance: string) => driver.run({ text: utterance, signal: controller.signal,
      session: identity => this.serial(project.id, async () => {
        requireThat(!identity.acpSessionId || !c.acpSessionId || identity.acpSessionId === c.acpSessionId, 'conflict', 'The original ACP session identity changed.');
        requireThat(!identity.nativeSessionId || !c.nativeSessionId || identity.nativeSessionId === c.nativeSessionId, 'conflict', 'The original native session identity changed.');
        Object.assign(c, identity); c.confirmed = true; await this.write(project, c); attached = true;
      }),
      event: event => this.observe(live, event),
      permission: async (request, signal) => {
        let resolve!: (choice: string | null) => void;
        const answer = new Promise<string | null>(r => { resolve = r; }), key = project.id + '/' + c.id + '/' + request.id;
        const permission: Permission = { ...request, state: 'pending' };
        const cancelled = () => {
          if (permission.state !== 'pending') return;
          permission.state = 'cancelled'; structural(turn);
          this.permissions.delete(key); resolve(null); this.schedule(project, c);
        };
        try {
          await this.serial(project.id, async () => {
            if (controller.signal.aborted || signal?.aborted || turn.state !== 'running') { resolve(null); return; }
            const list = turn.permissions ??= [];
            requireThat(list.length < this.limits.maxPermissions &&
              permissionBytes([...list, permission]) <= this.limits.maxPermissionBytes, 'limit',
              'This message has reached its permission budget.');
            list.push(permission); structural(turn);
            try { await this.write(project, c); }
            catch (error) { list.splice(list.indexOf(permission), 1); resolve(null); throw error; }
            if (controller.signal.aborted || signal?.aborted || turn.state !== 'running') { cancelled(); return; }
            this.permissions.set(key, { permission, resolve, signal });
            signal?.addEventListener('abort', cancelled, { once: true });
          });
          return await answer;
        } finally { signal?.removeEventListener('abort', cancelled); this.permissions.delete(key); }
      }
    });
    const isFreshClaudeSession = c.backend === 'claude-acp'
      && !c.acpSessionId
      && process.env.RHO_CLAUDE_SESSION_START_HOOK !== '1'
      && process.env.RHO_DISABLE_WORK_GRAPH !== '1'
      && process.env.RHO_DISABLE_WORK_DIGEST !== '1';
    const turn1DigestSuffix = isFreshClaudeSession
      ? formatTurn1DigestSuffix({
          conversationId: c.id,
          project,
          rawDigest: await this.ports.workDigest?.(project).catch(() => '') ?? '',
          bareSession: process.env.RHO_DISABLE_NOTES_INSTRUCTIONS === '1',
        })
      : '';
    const utterance = buildTurnUtterance({
      text: turn.text,
      uiContext: turn.uiContext,
      continuationOf: turn.continuationOf,
      originalTaskText: prefixOf(c)?.goal ?? c.turns[0]?.text,
      contexts: turn.contexts,
      contextSeed: turn.contextSeed,
      turn1DigestSuffix,
    });
    // The Agent's session ended with its process: after Rho restarts, and on a machine that
    // never ran the session a project was copied from. The messages Rho kept are the record, so
    // the message runs in a new session told what was said before. Nothing is resent as a new
    // request, and the turn names the session it replaced. An Agent reports a session it no
    // longer has in a correlated restore rejection. A transport failure cannot prove this.
    const stale = (completion: { state?: string | null; sessionUnavailable?: boolean }) =>
      !!c.acpSessionId && !attached && !controller.signal.aborted && completion.state === 'failed' && completion.sessionUnavailable === true;
    const again = async () => {
      const earlier = c.acpSessionId!;
      await this.retire(project.id + '/' + c.id);
      c.acpSessionId = undefined; delete c.observation;
      turn.continued = { at: now(), earlier }; turn.problem = null; this.schedule(project, c);
      driver = await this.driver(project, c);
      // Only explicit recovery of a lost session needs the earlier exchanges.
      const history = prefixOf(c) ? this.ports.records(project).load(c.id)?.turns ?? c.turns : c.turns;
      return send(earlierQuestions(history.filter(t => t.id !== turn.id), this.limits, this.limits.maxContinuationBytes, { conversationId: c.id }) + '\n\n' + utterance);
    };
    let completion = await send(utterance);
    if (stale(completion)) completion = await again();
    else if (attached && completion.state === 'failed' && lostSession(completion.problem ?? '')) {
      completion = { ...completion, state: 'unknown', problem: 'The Agent reported that its session was unavailable after this message was sent. The outcome is unknown. The message was not sent again.' };
    }
    delete completion.sessionUnavailable;
    if (completion.state === 'completed') {
      if (turn.answerStatus === 'candidate') {
        const answer = turn.steps.find(s => s.seq === turn.answerSeq);
        turn.answerStatus = answer?.text?.length ? 'complete' : 'empty';
      } else turn.answerStatus ??= 'absent';
    }
    if (completion.state === 'unknown') for (const p of turn.permissions ?? []) if (p.state === 'selected') p.delivery = 'unknown';
    // Checkpoints can run during policy learning. Publish the failure,
    // its explanation and the corrected effort together, before a new
    // message may be accepted against that session.
    if (completion.state === 'failed') {
      const final = { ...turn, ...completion };
      try { await learnEffortFailure(this, project, c, final, driver); }
      finally { Object.assign(turn, completion, { problem: final.problem, retry: null, endedAt: now() }); }
    } else Object.assign(turn, completion, { retry: null, endedAt: now() });
  } finally {
    clearTimeout(wall); clearInterval(ticking);
    // Readers can see the driver's final state while file snapshots are still pending.
    for (const step of turn.steps) if (step.kind === 'tool' && step.outcome === 'requested') step.outcome = 'unknown';
  }
}
