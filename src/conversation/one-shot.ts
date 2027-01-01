import { spawn } from 'node:child_process';
import { Fault, requireThat } from '@rho-workspace/plugin-contracts';
import type { ConversationsPorts } from '../conversations.js';
import type { Project } from '../state.js';
import { blankSettings, type AgentSettings, type Backend } from '../conversation-types.js';
import { generic } from '../agent-commands.js';
import { resolveClaudePreferred } from '../agent-preferences.js';
import {
  parseEffortValidationError,
  readClaudeCapabilityHints,
  resolveDriverEffortPlan,
  resolveEffectiveModelKey,
} from './effort-constraints.js';

export type OneShotPorts = Pick<ConversationsPorts,
  'agents' | 'binary' | 'closing' | 'commandOf' | 'config'
  | 'limits' | 'ports' | 'readSettings'> & Partial<Pick<ConversationsPorts, 'recordEffortConstraint'>>;

export interface OneShotRunOptions {
  system: string;
  user: string;
  backend?: Backend;
  timeoutMs: number;
  maxOutputBytes: number;
  stopGraceMs: number;
  noAgentError: string;
  timeoutError: string;
  outputLimitError: string;
  emptyError: (backendName: string) => string;
}

export interface OneShotRunResult {
  rawText: string;
  backend: Backend;
  backendName: string;
  model: string | null;
  durationMs: number;
}

export function cutUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  return Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8').replace(/\uFFFD+$/, '') + '\n[truncated]';
}

export function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const candidates: string[] = [trimmed];
  const fenced = trimmed.match(/```(?:json)?\s*\n([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.unshift(fenced[1].trim());
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  for (const cand of candidates) {
    try {
      const parsed = JSON.parse(cand);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch { /* try next candidate */ }
  }
  return null;
}

export function oneShotBackendLabel(
  backend: Backend,
  s: AgentSettings,
  agentsMap: Record<string, { found: boolean; name?: string }>,
): string {
  if (backend === 'claude-acp') return 'Claude Code';
  if (backend === 'codex-acp') return 'Codex';
  const added = s.added?.find(a => a.backend === backend);
  if (added?.name) return added.name;
  return agentsMap[backend]?.name ?? 'ACP Agent';
}

export function chooseOneShotBackend(
  requested: Backend | undefined,
  s: AgentSettings,
  serviceBackend: Backend | undefined,
  agentsMap: Record<string, { found: boolean; name?: string; problem?: string }>,
  noAgentError: string,
): Backend {
  if (requested) {
    const info = agentsMap[requested];
    requireThat(info?.found, 'unavailable', info?.problem ?? 'The requested AI Agent is not installed or configured.');
    return requested;
  }
  const preferred: Backend[] = [];
  if (s.backend) preferred.push(s.backend);
  if (serviceBackend && !preferred.includes(serviceBackend)) preferred.push(serviceBackend);
  for (const a of s.added ?? []) if (!preferred.includes(a.backend)) preferred.push(a.backend);
  for (const b of ['acp', 'claude-acp', 'codex-acp'] as Backend[]) if (!preferred.includes(b)) preferred.push(b);
  for (const candidate of preferred) {
    if (agentsMap[candidate]?.found) return candidate;
  }
  throw new Fault('unavailable', noAgentError);
}

async function runClaudeZeroToolOneShot(
  binary: string,
  cwd: string,
  opts: Pick<OneShotRunOptions, 'system' | 'user' | 'timeoutMs' | 'maxOutputBytes' | 'stopGraceMs' | 'timeoutError' | 'outputLimitError'>,
  model: string | null,
  effortOverride?: string | null,
): Promise<{ text: string; model: string | null }> {
  const args = [
    '-p',
    '--tools', '',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--system-prompt', opts.system,
    ...(model ? ['--model', model] : []),
  ];
  const childEnv = effortOverride ? { ...process.env, CLAUDE_CODE_EFFORT_LEVEL: effortOverride } : process.env;
  const child = spawn(binary, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: childEnv });
  let out = Buffer.alloc(0);
  let reason: string | null = null;
  const stop = (why: string) => {
    reason ??= why;
    try { child.kill('SIGTERM'); } catch {}
    setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, opts.stopGraceMs).unref();
  };
  const timer = setTimeout(() => stop(opts.timeoutError), opts.timeoutMs);
  child.stdout.on('data', (chunk: Buffer) => {
    if (out.length + chunk.length > opts.maxOutputBytes) stop(opts.outputLimitError);
    else out = Buffer.concat([out, chunk]);
  });
  child.stderr.resume();
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: opts.user }] } }) + '\n');

  const end = await new Promise<{ code: number | null; error?: Error }>(resolve => {
    child.once('error', error => resolve({ code: null, error }));
    child.once('close', code => resolve({ code }));
  });
  clearTimeout(timer);
  if (reason) throw new Fault('unavailable', reason);
  if (end.error) throw new Fault('unavailable', end.error.message);

  let record: any = null;
  for (const line of out.toString('utf8').split('\n')) {
    try {
      const value = JSON.parse(line);
      if (value?.type === 'result') record = value;
    } catch { /* ignore partial lines */ }
  }
  if (!record || record.is_error || typeof record.result !== 'string') {
    throw new Fault('unavailable', typeof record?.result === 'string' ? record.result : `Claude Code exited (${end.code}) without output.`);
  }
  const usageModel = record.modelUsage && typeof record.modelUsage === 'object' ? Object.keys(record.modelUsage)[0] ?? null : null;
  return { text: record.result, model: usageModel ?? model };
}

/**
 * Runs a bounded, strictly read-only, zero-tool local Agent prompt without creating a persisted
 * conversation session. Refuses every tool permission request automatically.
 */
export async function runZeroToolOneShot(
  ports: OneShotPorts,
  project: Project,
  opts: OneShotRunOptions,
): Promise<OneShotRunResult> {
  const startedAt = Date.now();
  const s: AgentSettings = await ports.readSettings().catch(() => blankSettings());
  const agentsMap = ports.agents(s);
  const serviceBackend = ports.config.backend && ports.config.backend !== 'claude-cli' ? ports.config.backend : undefined;
  const backend = chooseOneShotBackend(opts.backend, s, serviceBackend, agentsMap, opts.noAgentError);
  const name = oneShotBackendLabel(backend, s, agentsMap);
  const savedConfig = s.choices[backend];
  const savedModel = typeof savedConfig?.model === 'string' ? savedConfig.model : null;
  const backendEnv = backend === 'claude-acp' ? { ...process.env, ...ports.config.claudeAcp?.env } : process.env;
  const effortPlan = resolveDriverEffortPlan(s.offered[backend]?.options, {
    backend,
    config: savedConfig,
    resumed: false,
    cwd: project.root,
    env: backendEnv,
    learnedConstraints: s.effortConstraints,
  });

  let rawText = '';
  let reportedModel: string | null = savedModel;

  if (backend === 'claude-acp' && !ports.config.claudeAcp?.command) {
    const safeEffort = typeof effortPlan.config?.[effortPlan.effortId] === 'string'
      ? effortPlan.config[effortPlan.effortId] as string
      : effortPlan.preferred?.[effortPlan.effortId]?.value ?? null;
    try {
      const res = await runClaudeZeroToolOneShot(ports.binary, project.root, opts, savedModel, safeEffort);
      rawText = res.text;
      reportedModel = res.model;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const parsed = parseEffortValidationError(msg);
      if (parsed && ports.recordEffortConstraint) {
        const hints = readClaudeCapabilityHints(project.root, backendEnv);
        const modelKey = resolveEffectiveModelKey(s.offered[backend]?.options, savedModel, hints);
        if (modelKey) await ports.recordEffortConstraint(backend, modelKey, parsed, safeEffort ?? hints.defaultEffort).catch(() => {});
      }
      throw error;
    }
  } else {
    const { ClaudeAcpConversation, CodexAcpConversation, GenericAcpConversation } = await import('@rho-workspace/plugin-agent/conversation');
    const common = {
      cwd: project.root,
      mcpServers: [],
      limits: {
        ...ports.limits,
        maxOutputBytes: opts.maxOutputBytes,
        connectTimeoutMs: Math.min(ports.limits.connectTimeoutMs, 25_000),
        stopGraceMs: opts.stopGraceMs,
      },
      instructions: opts.system,
      ...(effortPlan.config ? { config: effortPlan.config } : {}),
    };
    const command = generic(backend) ? ports.commandOf(backend, s) : undefined;
    requireThat(!generic(backend) || command, 'unavailable', 'The selected ACP Agent command is not configured.');
    const claudePreferred = {
      ...resolveClaudePreferred({ env: backendEnv, cwd: project.root }),
      ...(effortPlan.preferred ?? {}),
    };
    const driver = backend === 'codex-acp'
      ? new CodexAcpConversation({ ...(effortPlan.preferred ? { preferred: effortPlan.preferred } : {}), ...ports.config.codexAcp, ...common, codex: ports.config.codex })
      : command
        ? new GenericAcpConversation({ ...(effortPlan.preferred ? { preferred: effortPlan.preferred } : {}), ...common, command })
        : new ClaudeAcpConversation({ preferred: claudePreferred, ...ports.config.claudeAcp, ...common, claude: ports.binary });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
    const chunks: string[] = [];
    let bytes = 0, incomplete = false;
    try {
      const completion = await driver.run({
        text: opts.user,
        signal: controller.signal,
        session: async identity => {
          if (identity.model) reportedModel = identity.model;
        },
        event: ev => {
          if (ev.type === 'limit' || ev.type === 'omission' && ev.kind === 'answer') incomplete = true;
          if (ev.type === 'model' && ev.model) reportedModel = ev.model;
          if (ev.type === 'step' && ev.step.kind === 'text' && ev.step.text) {
            bytes += Buffer.byteLength(ev.step.text, 'utf8');
            if (bytes <= opts.maxOutputBytes) chunks.push(ev.step.text);
            else controller.abort();
          }
        },
        permission: async () => null,
      });
      if (incomplete || bytes > opts.maxOutputBytes) throw new Fault('limit', opts.outputLimitError);
      rawText = chunks.join('');
      if (!rawText.trim()) {
        if (controller.signal.aborted) throw new Fault('unavailable', opts.timeoutError);
        throw new Fault('unavailable', completion.problem ?? opts.emptyError(name));
      }
    } finally {
      clearTimeout(timer);
      await driver.close().catch(() => {});
    }
  }

  return {
    rawText,
    backend,
    backendName: name,
    model: reportedModel,
    durationMs: Math.max(1, Date.now() - startedAt),
  };
}
