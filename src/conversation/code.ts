import { spawn } from 'node:child_process';
import { Fault, requireThat } from '@rho-workspace/plugin-contracts';
import type { ConversationsPorts } from '../conversations.js';
import type { Project } from '../state.js';
import { blankSettings, type AgentSettings, type Backend } from '../conversation-types.js';
import { generic } from '../agent-commands.js';
import { resolveClaudePreferred } from '../agent-preferences.js';

export const codeAssistLimits = {
  timeoutMs: 45_000,
  maxPromptBytes: 12_000,
  maxOutputBytes: 131_072,
  maxConcurrent: 2,
  maxIntentChars: 2_000,
  maxCurrentCodeChars: 16_000,
  maxCodeChars: 24_000,
  maxSuggestions: 4,
  stopGraceMs: 2_000,
};

export interface CodeAssistVariable {
  name: string;
  type: string;
  size?: string;
  summary?: string;
}

export interface CodeAssistCell {
  number: number;
  purpose?: string | null;
  code: string;
  state: string;
  output?: string;
  error?: string;
}

export interface CodeAssistContext {
  variables: CodeAssistVariable[];
  recentCells: CodeAssistCell[];
}

export interface CodeAssistRequest {
  mode: 'generate' | 'suggest';
  language: 'r' | 'python';
  intent?: string;
  currentCode?: string;
  notebook?: string;
  backend?: Backend;
  locale?: string;
  context?: CodeAssistContext;
}

export interface CodeSuggestionItem {
  label: string;
  intent: string;
  code: string;
}

export interface CodeAssistResult {
  mode: 'generate' | 'suggest';
  code?: string;
  explanation?: string;
  suggestions?: CodeSuggestionItem[];
  backend: string;
  backendName: string;
  model: string | null;
  durationMs: number;
}

const activeCodeRequests = new Set<symbol>();

function cutUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  return Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8').replace(/\uFFFD+$/, '') + '\n[truncated]';
}

export function buildCodeAssistPrompts(req: CodeAssistRequest): { system: string; user: string } {
  const langLabel = req.language === 'r' ? 'R' : 'Python';
  const langReply = req.locale?.toLowerCase().startsWith('zh') ? 'Simplified Chinese' : 'English';
  const system = req.mode === 'generate'
    ? [
        `You are an expert ${langLabel} scientific computing and data visualization assistant inside a live interactive notebook.`,
        'Do NOT call any tools, shell commands, or edit files. Answer directly from the provided live session context.',
        'Return ONLY one valid JSON object with keys "code" (string) and "explanation" (string).',
        `- "code": clean, idiomatic, directly runnable ${langLabel} code that uses the exact variable names and column names shown in the live session context. Do not wrap "code" in markdown fences.`,
        `- "explanation": one concise sentence (<= 28 words) in ${langReply} summarizing what the code does.`,
        'If the user asks to fix an error, fix the exact cause from the recent cell error and return the corrected runnable code.',
      ].join('\n')
    : [
        `You are an expert ${langLabel} scientific data analysis assistant inside a live interactive notebook.`,
        'Do NOT call any tools, shell commands, or edit files. Answer directly from the provided live session context.',
        'Suggest 3 to 4 high-value, concrete next analysis or visualization steps tailored to the live variables and recent cells.',
        'Return ONLY one valid JSON object with key "suggestions": an array of objects, each with:',
        `- "label": short actionable button title in ${langReply} (<= 14 Chinese characters or <= 28 English characters).`,
        `- "intent": one concise description in ${langReply} of what this step checks or plots.`,
        `- "code": clean, directly runnable ${langLabel} code using the exact live variable names and columns.`,
      ].join('\n');

  const lines: string[] = [`Target language: ${langLabel}`];
  const vars = req.context?.variables ?? [];
  if (vars.length > 0) {
    lines.push('Live session variables:');
    for (const v of vars.slice(0, 24)) {
      const meta = [v.type, v.size].filter(Boolean).join(', ');
      const sum = v.summary ? ` — ${v.summary.slice(0, 160)}` : '';
      lines.push(`- ${v.name}${meta ? ` (${meta})` : ''}${sum}`);
    }
  } else {
    lines.push('Live session variables: (none defined yet)');
  }

  const cells = req.context?.recentCells ?? [];
  if (cells.length > 0) {
    lines.push('\nRecent notebook cells (oldest to newest):');
    for (const c of cells.slice(-5)) {
      lines.push(`[Cell ${c.number} · ${c.state}${c.purpose ? ` · ${c.purpose}` : ''}]`);
      lines.push(c.code.slice(0, 1200));
      if (c.error) lines.push(`Error: ${c.error.slice(0, 400)}`);
      else if (c.output) lines.push(`Output: ${c.output.slice(0, 320)}`);
    }
  }

  if (req.currentCode?.trim()) {
    lines.push('\nCurrent draft code in the editor (refine or build on this if relevant):');
    lines.push(req.currentCode.slice(0, 4000));
  }

  if (req.mode === 'generate') {
    lines.push(`\nUser request: ${(req.intent ?? '').trim()}`);
  } else {
    lines.push('\nPropose 3 to 4 concrete, runnable next steps grounded in the live session above.');
  }

  return {
    system,
    user: cutUtf8(lines.join('\n'), codeAssistLimits.maxPromptBytes),
  };
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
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

export function parseCodeAssistOutput(raw: string, mode: 'generate' | 'suggest'): {
  code?: string;
  explanation?: string;
  suggestions?: CodeSuggestionItem[];
} {
  const cleaned = raw.trim();
  const parsed = tryParseJsonObject(cleaned);
  if (mode === 'generate') {
    if (parsed && typeof parsed.code === 'string' && parsed.code.trim()) {
      const code = parsed.code.replace(/^```[a-zA-Z0-9_-]*\n/, '').replace(/\n```$/, '').trim();
      const explanation = typeof parsed.explanation === 'string' ? parsed.explanation.trim().slice(0, 280) : '';
      return { code: code.slice(0, codeAssistLimits.maxCodeChars), explanation };
    }
    const fence = cleaned.match(/```(?:r|R|python|py)?\s*\n([\s\S]*?)```/);
    if (fence?.[1]?.trim()) {
      const before = cleaned.slice(0, fence.index).replace(/\s+/g, ' ').trim();
      return {
        code: fence[1].trim().slice(0, codeAssistLimits.maxCodeChars),
        explanation: before.slice(0, 280),
      };
    }
    if (cleaned) {
      return {
        code: cleaned.slice(0, codeAssistLimits.maxCodeChars),
        explanation: '',
      };
    }
    throw new Fault('unavailable', 'The AI model returned empty code.');
  }

  const rawList = Array.isArray(parsed?.suggestions) ? parsed.suggestions : [];
  const suggestions: CodeSuggestionItem[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, 80) : '';
    const intent = typeof rec.intent === 'string' ? rec.intent.trim().slice(0, 240) : label;
    const code = typeof rec.code === 'string'
      ? rec.code.replace(/^```[a-zA-Z0-9_-]*\n/, '').replace(/\n```$/, '').trim().slice(0, codeAssistLimits.maxCodeChars)
      : '';
    if (label && code) suggestions.push({ label, intent: intent || label, code });
    if (suggestions.length >= codeAssistLimits.maxSuggestions) break;
  }
  if (!suggestions.length) {
    throw new Fault('unavailable', 'The AI model returned no usable code suggestions.');
  }
  return { suggestions };
}

function backendLabel(backend: Backend, s: AgentSettings, agentsMap: Record<string, { found: boolean; name?: string }>): string {
  if (backend === 'claude-acp') return 'Claude Code';
  if (backend === 'codex-acp') return 'Codex';
  const added = s.added?.find(a => a.backend === backend);
  if (added?.name) return added.name;
  return agentsMap[backend]?.name ?? 'ACP Agent';
}

function chooseBackend(
  requested: Backend | undefined,
  s: AgentSettings,
  serviceBackend: Backend | undefined,
  agentsMap: Record<string, { found: boolean; name?: string; problem?: string }>,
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
  throw new Fault(
    'unavailable',
    'No local AI Agent is ready for code generation. Configure DeepSeek Harness, Claude Code, or Codex under Agents.',
  );
}

async function runClaudeOneShot(
  binary: string,
  cwd: string,
  systemPrompt: string,
  userPrompt: string,
  model: string | null,
): Promise<{ text: string; model: string | null }> {
  const args = [
    '-p',
    '--tools', '',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--system-prompt', systemPrompt,
    ...(model ? ['--model', model] : []),
  ];
  const child = spawn(binary, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
  let out = Buffer.alloc(0);
  let reason: string | null = null;
  const stop = (why: string) => {
    reason ??= why;
    try { child.kill('SIGTERM'); } catch {}
    setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, codeAssistLimits.stopGraceMs).unref();
  };
  const timer = setTimeout(() => stop(`Code generation timed out after ${Math.round(codeAssistLimits.timeoutMs / 1000)}s.`), codeAssistLimits.timeoutMs);
  child.stdout.on('data', (chunk: Buffer) => {
    if (out.length + chunk.length > codeAssistLimits.maxOutputBytes) stop('Code generation output exceeded maxOutputBytes.');
    else out = Buffer.concat([out, chunk]);
  });
  child.stderr.resume();
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: userPrompt }] } }) + '\n');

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
    throw new Fault('unavailable', typeof record?.result === 'string' ? record.result : `Claude Code exited (${end.code}) without generated code.`);
  }
  const usageModel = record.modelUsage && typeof record.modelUsage === 'object' ? Object.keys(record.modelUsage)[0] ?? null : null;
  return { text: record.result, model: usageModel ?? model };
}

export async function generateCode(
  this: Pick<ConversationsPorts,
    'agents' | 'binary' | 'closing' | 'commandOf' | 'config'
    | 'limits' | 'ports' | 'readSettings'>,
  project: Project,
  request: CodeAssistRequest,
): Promise<CodeAssistResult> {
  requireThat(!this.closing, 'unavailable', 'Rho is closing. Nothing was generated.');
  if (request.mode === 'generate') {
    requireThat(typeof request.intent === 'string' && request.intent.trim().length > 0, 'invalid', 'Describe what you want the code to do.');
    requireThat(request.intent.length <= codeAssistLimits.maxIntentChars, 'limit', `Intent is at most ${codeAssistLimits.maxIntentChars} characters.`, { limit: 'maxIntentChars', maximum: codeAssistLimits.maxIntentChars });
  }
  if (request.currentCode) {
    requireThat(request.currentCode.length <= codeAssistLimits.maxCurrentCodeChars, 'limit', `Current code draft is at most ${codeAssistLimits.maxCurrentCodeChars} characters.`, { limit: 'maxCurrentCodeChars', maximum: codeAssistLimits.maxCurrentCodeChars });
  }

  const startedAt = Date.now();
  if (this.ports.codeAssist) {
    return await this.ports.codeAssist(project, request);
  }

  requireThat(
    activeCodeRequests.size < codeAssistLimits.maxConcurrent,
    'limit',
    'Two AI code requests are already running. Wait a moment and try again.',
    { limit: 'maxConcurrent', maximum: codeAssistLimits.maxConcurrent },
  );

  const token = Symbol('code-assist');
  activeCodeRequests.add(token);
  try {
    const s: AgentSettings = await this.readSettings().catch(() => blankSettings());
    const agentsMap = this.agents(s);
    const serviceBackend = this.config.backend && this.config.backend !== 'claude-cli' ? this.config.backend : undefined;
    const backend = chooseBackend(request.backend, s, serviceBackend, agentsMap);
    const name = backendLabel(backend, s, agentsMap);
    const { system, user } = buildCodeAssistPrompts(request);
    const savedConfig = s.choices[backend];
    const savedModel = typeof savedConfig?.model === 'string' ? savedConfig.model : null;

    let rawText = '';
    let reportedModel: string | null = savedModel;

    if (backend === 'claude-acp' && !this.config.claudeAcp?.command) {
      const res = await runClaudeOneShot(this.binary, project.root, system, user, savedModel);
      rawText = res.text;
      reportedModel = res.model;
    } else {
      const { ClaudeAcpConversation, CodexAcpConversation, GenericAcpConversation } = await import('@rho-workspace/plugin-agent/conversation');
      const common = {
        cwd: project.root,
        mcpServers: [],
        limits: {
          ...this.limits,
          maxOutputBytes: codeAssistLimits.maxOutputBytes,
          connectTimeoutMs: Math.min(this.limits.connectTimeoutMs, 25_000),
          stopGraceMs: codeAssistLimits.stopGraceMs,
        },
        instructions: system,
        ...(savedConfig ? { config: savedConfig } : {}),
      };
      const command = generic(backend) ? this.commandOf(backend, s) : undefined;
      requireThat(!generic(backend) || command, 'unavailable', 'The selected ACP Agent command is not configured.');
      const claudePreferred = resolveClaudePreferred({ env: { ...process.env, ...this.config.claudeAcp?.env }, cwd: project.root });
      const driver = backend === 'codex-acp'
        ? new CodexAcpConversation({ ...this.config.codexAcp, ...common, codex: this.config.codex })
        : command
          ? new GenericAcpConversation({ ...common, command })
          : new ClaudeAcpConversation({ preferred: claudePreferred, ...this.config.claudeAcp, ...common, claude: this.binary });

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), codeAssistLimits.timeoutMs);
      const chunks: string[] = [];
      let bytes = 0;
      try {
        const completion = await driver.run({
          text: user,
          signal: controller.signal,
          session: async identity => {
            if (identity.model) reportedModel = identity.model;
          },
          event: ev => {
            if (ev.type === 'model' && ev.model) reportedModel = ev.model;
            if (ev.type === 'step' && ev.step.kind === 'text' && ev.step.text) {
              bytes += Buffer.byteLength(ev.step.text, 'utf8');
              if (bytes <= codeAssistLimits.maxOutputBytes) chunks.push(ev.step.text);
              else controller.abort();
            }
          },
          // Strictly read-only: refuse any tool permission request in inline code generation.
          permission: async () => null,
        });
        rawText = chunks.join('');
        if (!rawText.trim()) {
          if (controller.signal.aborted) {
            throw new Fault('unavailable', `Code generation timed out after ${Math.round(codeAssistLimits.timeoutMs / 1000)}s.`);
          }
          throw new Fault('unavailable', completion.problem ?? `${name} finished without returning code.`);
        }
      } finally {
        clearTimeout(timer);
        await driver.close().catch(() => {});
      }
    }

    const parsed = parseCodeAssistOutput(rawText, request.mode);
    return {
      mode: request.mode,
      ...(parsed.code !== undefined ? { code: parsed.code } : {}),
      ...(parsed.explanation !== undefined ? { explanation: parsed.explanation } : {}),
      ...(parsed.suggestions !== undefined ? { suggestions: parsed.suggestions } : {}),
      backend,
      backendName: name,
      model: reportedModel,
      durationMs: Math.max(1, Date.now() - startedAt),
    };
  } finally {
    activeCodeRequests.delete(token);
  }
}
