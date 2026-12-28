import { Fault, requireThat } from '@rho-workspace/plugin-contracts';
import type { Project } from '../state.js';
import type { Backend } from '../conversation-types.js';
import { cutUtf8, runZeroToolOneShot, tryParseJsonObject, type OneShotPorts } from './one-shot.js';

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

export async function generateCode(
  this: OneShotPorts,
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
    const { system, user } = buildCodeAssistPrompts(request);
    const run = await runZeroToolOneShot(this, project, {
      system,
      user,
      backend: request.backend,
      timeoutMs: codeAssistLimits.timeoutMs,
      maxOutputBytes: codeAssistLimits.maxOutputBytes,
      stopGraceMs: codeAssistLimits.stopGraceMs,
      noAgentError: 'No local AI Agent is ready for code generation. Configure DeepSeek Harness, Claude Code, or Codex under Agents.',
      timeoutError: `Code generation timed out after ${Math.round(codeAssistLimits.timeoutMs / 1000)}s.`,
      outputLimitError: 'Code generation output exceeded maxOutputBytes.',
      emptyError: name => `${name} finished without returning code.`,
    });
    const parsed = parseCodeAssistOutput(run.rawText, request.mode);
    return {
      mode: request.mode,
      ...(parsed.code !== undefined ? { code: parsed.code } : {}),
      ...(parsed.explanation !== undefined ? { explanation: parsed.explanation } : {}),
      ...(parsed.suggestions !== undefined ? { suggestions: parsed.suggestions } : {}),
      backend: run.backend,
      backendName: run.backendName,
      model: run.model,
      durationMs: run.durationMs,
    };
  } finally {
    activeCodeRequests.delete(token);
  }
}
