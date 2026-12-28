import { Fault, requireThat } from '@rho-workspace/plugin-contracts';
import type { Project } from '../state.js';
import type { Backend } from '../conversation-types.js';
import { cutUtf8, runZeroToolOneShot, tryParseJsonObject, type OneShotPorts } from './one-shot.js';

export const stickyIntentLimits = {
  timeoutMs: 45_000,
  maxNotes: 24,
  maxNoteTextChars: 1200,
  maxExcerptChars: 240,
  maxPromptBytes: 16_000,
  maxOutputBytes: 65_536,
  maxConcurrent: 2,
  maxIntentChars: 80,
  stopGraceMs: 2_000,
};

export interface StickyIntentInputNote {
  annotationId: string;
  anchorSummary: string;
  text: string;
  excerpt?: string;
  isReadOnly?: boolean;
  existingIntent?: string;
}

export interface StickyIntentRequest {
  notes: StickyIntentInputNote[];
  locale?: string;
  backend?: Backend;
}

export interface StickyIntentItem {
  annotationId: string;
  intent: string;
}

export interface StickyIntentResult {
  items: StickyIntentItem[];
  backend: string;
  backendName: string;
  model: string | null;
  durationMs: number;
}

const activeStickyIntentRequests = new Set<symbol>();

const GENERIC_PLACEHOLDER_INTENTS = new Set([
  '修订', '核查', '保护', '比较', '便签', '问题', '备注', '待办',
  'revise', 'audit', 'protect', 'compare', 'note', 'question', 'todo', 'check',
]);

export function buildStickyIntentPrompts(req: StickyIntentRequest): { system: string; user: string } {
  const isZh = (req.locale ?? '').toLowerCase().startsWith('zh');
  const langReply = isZh ? 'Simplified Chinese' : 'English';
  const lengthRule = isZh
    ? '6 to 18 Chinese characters (concise verb + specific object, e.g. "核实单组最小样本过滤阈值", "检查火山图左上角基因标签间距", "锁定 MHC-II 基因主图标注")'
    : '3 to 8 English words (concrete verb + specific object, e.g. "Check per-group minimum count filter", "Verify volcano label spacing", "Keep MHC-II genes read-only")';

  const system = [
    'You organize human sticky notes attached to files, tables, figures, and scripts inside a scientific/engineering workspace.',
    'Do NOT call any tools, shell commands, or edit files. Answer directly from the provided note summaries.',
    'For each note, distill ONE concrete, specific action intent describing what the person wants checked, revised, compared, or kept untouched.',
    `- Language: ${langReply}.`,
    `- Length & style: ${lengthRule}.`,
    '- Ground every intent in the actual code, variable, gene, column, or visual region named in the note.',
    '- NEVER output vague single-word labels such as "核查", "修订", "保护", "比较", "audit", "revise", "protect", "compare", or "todo".',
    '- Return ONLY one valid JSON object with shape: {"items":[{"annotationId":"...","intent":"..."}]}.',
    '- Only use exact annotationId values present in the input.',
  ].join('\n');

  const lines: string[] = ['Open sticky notes to organize:'];
  for (const n of req.notes.slice(0, stickyIntentLimits.maxNotes)) {
    const cleanText = n.text.replace(/\s+/g, ' ').trim().slice(0, stickyIntentLimits.maxNoteTextChars);
    const cleanAnchor = n.anchorSummary.replace(/\s+/g, ' ').trim().slice(0, 140);
    const roFlag = n.isReadOnly ? ' [READ-ONLY / DO NOT EDIT FILE]' : '';
    lines.push(`\n- annotationId: ${n.annotationId}`);
    lines.push(`  target: ${cleanAnchor}${roFlag}`);
    if (n.excerpt?.trim()) {
      lines.push(`  excerpt: ${n.excerpt.replace(/\s+/g, ' ').trim().slice(0, stickyIntentLimits.maxExcerptChars)}`);
    }
    if (n.existingIntent?.trim()) {
      lines.push(`  current_intent: ${n.existingIntent.trim().slice(0, stickyIntentLimits.maxIntentChars)}`);
    }
    lines.push(`  note: ${cleanText}`);
  }

  return {
    system,
    user: cutUtf8(lines.join('\n'), stickyIntentLimits.maxPromptBytes),
  };
}

export function parseStickyIntentOutput(raw: string, validIds: ReadonlySet<string>): StickyIntentItem[] {
  const parsed = tryParseJsonObject(raw);
  const rawList = Array.isArray(parsed?.items) ? parsed.items : [];
  const items: StickyIntentItem[] = [];
  const seen = new Set<string>();
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const annotationId = typeof rec.annotationId === 'string' ? rec.annotationId.trim() : '';
    if (!annotationId || !validIds.has(annotationId) || seen.has(annotationId)) continue;
    const cleaned = typeof rec.intent === 'string'
      ? rec.intent
          .replace(/^["'“”‘’「」『』\s]+|["'“”‘’「」『』\s。；;.]+$/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, stickyIntentLimits.maxIntentChars)
      : '';
    if (!cleaned || GENERIC_PLACEHOLDER_INTENTS.has(cleaned.toLowerCase())) continue;
    seen.add(annotationId);
    items.push({ annotationId, intent: cleaned });
  }
  if (!items.length) {
    throw new Fault('unavailable', 'The local AI Agent returned no usable sticky note intents.');
  }
  return items;
}

export async function synthesizeStickyIntents(
  this: OneShotPorts,
  project: Project,
  request: StickyIntentRequest,
): Promise<StickyIntentResult> {
  requireThat(!this.closing, 'unavailable', 'Rho is closing. Sticky note intents were not organized.');
  requireThat(Array.isArray(request.notes) && request.notes.length > 0, 'invalid', 'Provide at least one sticky note to organize.');
  requireThat(
    request.notes.length <= stickyIntentLimits.maxNotes,
    'limit',
    `At most ${stickyIntentLimits.maxNotes} sticky notes can be organized in one request.`,
    { limit: 'maxNotes', maximum: stickyIntentLimits.maxNotes },
  );

  const normalizedNotes: StickyIntentInputNote[] = [];
  const validIds = new Set<string>();
  for (const n of request.notes) {
    const id = typeof n?.annotationId === 'string' ? n.annotationId.trim() : '';
    const text = typeof n?.text === 'string' ? n.text.trim() : '';
    const anchorSummary = typeof n?.anchorSummary === 'string' ? n.anchorSummary.trim() : '';
    requireThat(/^[A-Za-z0-9._:@-]{1,128}$/.test(id) && text.length > 0, 'invalid', 'Each sticky note needs an annotationId and non-empty text.');
    if (validIds.has(id)) continue;
    validIds.add(id);
    normalizedNotes.push({
      annotationId: id,
      anchorSummary: anchorSummary || 'workspace',
      text: text.slice(0, stickyIntentLimits.maxNoteTextChars),
      ...(typeof n.excerpt === 'string' && n.excerpt.trim() ? { excerpt: n.excerpt.slice(0, stickyIntentLimits.maxExcerptChars) } : {}),
      ...(n.isReadOnly ? { isReadOnly: true } : {}),
      ...(typeof n.existingIntent === 'string' && n.existingIntent.trim() ? { existingIntent: n.existingIntent.slice(0, stickyIntentLimits.maxIntentChars) } : {}),
    });
  }

  if (this.ports.stickyIntent) {
    return await this.ports.stickyIntent(project, { ...request, notes: normalizedNotes });
  }

  requireThat(
    activeStickyIntentRequests.size < stickyIntentLimits.maxConcurrent,
    'limit',
    'Two sticky note AI organization requests are already running. Wait a moment and try again.',
    { limit: 'maxConcurrent', maximum: stickyIntentLimits.maxConcurrent },
  );

  const token = Symbol('sticky-intent');
  activeStickyIntentRequests.add(token);
  try {
    const { system, user } = buildStickyIntentPrompts({ ...request, notes: normalizedNotes });
    const run = await runZeroToolOneShot(this, project, {
      system,
      user,
      backend: request.backend,
      timeoutMs: stickyIntentLimits.timeoutMs,
      maxOutputBytes: stickyIntentLimits.maxOutputBytes,
      stopGraceMs: stickyIntentLimits.stopGraceMs,
      noAgentError: 'No local AI Agent is ready to organize sticky note intents. Configure Claude Code, Codex, or an ACP Agent under Agents.',
      timeoutError: `Intent organization timed out after ${Math.round(stickyIntentLimits.timeoutMs / 1000)}s.`,
      outputLimitError: 'Intent organization output exceeded maxOutputBytes.',
      emptyError: name => `${name} finished without returning sticky note intents.`,
    });
    const items = parseStickyIntentOutput(run.rawText, validIds);
    return {
      items,
      backend: run.backend,
      backendName: run.backendName,
      model: run.model,
      durationMs: run.durationMs,
    };
  } finally {
    activeStickyIntentRequests.delete(token);
  }
}
