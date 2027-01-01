import { requireThat } from '@rho-workspace/plugin-contracts';
import { conversationLimits, type Conversation, type Turn, type Step, type Permission } from '../conversation-types.js';

type Limits = typeof conversationLimits;
export const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const keys = ['maxActivityBytes', 'maxAnswerBytes', 'maxPermissionBytes'] as const;
const weight = { maxActivityBytes: 6, maxAnswerBytes: 4, maxPermissionBytes: 1 };
export function resolveConversationLimits(overrides: Partial<Limits>): Limits {
  const limits = { ...conversationLimits, ...overrides };
  if (limits.maxOutputBytes === null) limits.maxOutputBytes = undefined;
  const valid = (n: number) => Number.isSafeInteger(n) && n > 0;
  for (const key of [...keys, 'maxTurnBytes', 'maxObservationBytes', 'maxLineBytes', 'maxProjectionLineBytes',
    'maxDrainBytes', 'partialFrameIdleMs', 'maxStderrBytes', 'maxMetadataBytes', 'maxPendingBytes', 'maxPendingRequests',
    'maxWriteBytes', 'maxRecordBytes', 'maxPermissions', 'maxTextBytes'] as const) {
    requireThat(valid(limits[key]), 'invalid', 'Expected a positive safe integer for ' + key + '.', { limit: key });
  }
  requireThat(limits.maxOutputBytes === undefined || valid(limits.maxOutputBytes), 'invalid', 'maxOutputBytes must be a positive safe integer or null.');
  requireThat(limits.maxLineBytes <= 4194304 && limits.maxLineBytes <= limits.maxProjectionLineBytes &&
    limits.maxProjectionLineBytes <= limits.maxDrainBytes && limits.partialFrameIdleMs <= 2147483647,
    'invalid', 'Keep maxLineBytes at or below 4 MiB and maxLineBytes ≤ maxProjectionLineBytes ≤ maxDrainBytes.');
  const unset = keys.filter(k => overrides[k] === undefined);
  if (overrides.maxTurnBytes !== undefined && unset.length) {
    const space = limits.maxTurnBytes - keys.reduce((sum, k) => sum + (overrides[k] ?? 0), 0);
    const total = unset.reduce((sum, k) => sum + weight[k], 0);
    for (const k of unset) limits[k] = Math.floor(space * weight[k] / total);
    limits[unset[0]!] += space - unset.reduce((sum, k) => sum + limits[k], 0);
  }
  const sum = keys.reduce((n, k) => n + limits[k], 0);
  if (overrides.maxTurnBytes === undefined) limits.maxTurnBytes = sum;
  requireThat(sum === limits.maxTurnBytes && keys.every(k => limits[k] >= 128) && sum <= limits.maxRecordBytes &&
    limits.maxMetadataBytes >= 16384 && limits.maxTurnBytes + limits.maxMetadataBytes < 16 * 1024 * 1024,
    'invalid', 'The activity, answer and permission budgets must fit maxTurnBytes and the record budget.');
  return limits;
}

// Run after the actual message, seed and UI context have been encoded. The
// three variable ledgers include their own array/field delimiters.
export function admit(c: Conversation, turn: Turn, limits: Limits) {
  const required = jsonBytes({ ...c, observation: undefined }) + jsonBytes(turn) + 32 +
    limits.maxObservationBytes + limits.maxTurnBytes + limits.maxMetadataBytes;
  requireThat(required <= limits.maxRecordBytes, 'limit', 'This conversation has reached the size Rho keeps. Nothing was sent.',
    { limit: 'maxRecordBytes', maximum: limits.maxRecordBytes, required });
}
export function permissionBytes(list: Permission[]) {
  let bytes = 18;
  for (const p of list) {
    let n = jsonBytes(p);
    if (p.state === 'pending') {
      n = Math.max(n, jsonBytes({ ...p, state: 'cancelled' }));
      for (const o of p.options) n = Math.max(n, jsonBytes({ ...p, state: 'selected', selected: o.id }));
    }
    bytes += n + 1;
  }
  return bytes;
}
export function structural(t: Turn) { t.structureRevision = (t.structureRevision ?? 0) + 1; }
type Loss = keyof NonNullable<Turn['losses']>;
export function omitted(t: Turn, kind: Loss) {
  const loss = t.losses ??= {};
  loss[kind] = (loss[kind] ?? 0) + 1;
  if (kind === 'answer') t.answerStatus = 'missing';
  structural(t);
}

const gap = '\n\n[… omitted …]\n\n';
// Measure encoded text including escapes. Split on scalar boundaries even when
// a surrogate pair arrives in separate notifications.
function excerpt(text: string, budget: number) {
  const room = Math.max(0, Math.floor((budget - jsonBytes(gap)) / 2));
  const take = (tail: boolean) => {
    let low = 0, high = Math.min(room, text.length);
    const part = (n: number) => tail ? text.slice(text.length - n) : text.slice(0, n);
    while (low < high) {
      const n = Math.ceil((low + high) / 2);
      if (jsonBytes(part(n)) - 2 <= room) low = n; else high = n - 1;
    }
    return tail ? part(low).replace(/^[\uDC00-\uDFFF]/, '') : part(low).replace(/[\uD800-\uDBFF]$/, '');
  };
  return take(false) + gap + take(true);
}
function sequence(t: Turn) {
  t.nextStepSeq ??= t.steps.length;
  return t.nextStepSeq++;
}
function room(t: Turn, limits: Limits, replacing?: Step) {
  let used = 16;
  for (const s of t.steps) if (s !== replacing && s.seq !== t.answerSeq) used += jsonBytes(s) + 1;
  return limits.maxActivityBytes - used;
}
function strip(t: Turn, next: Step, available: number) {
  if (jsonBytes(next) + 1 <= available) return true;
  if (next.output) { delete next.output; omitted(t, 'output'); }
  if (jsonBytes(next) + 1 <= available) return true;
  if (next.detail || next.purpose) { delete next.detail; delete next.purpose; omitted(t, 'tool'); }
  return jsonBytes(next) + 1 <= available;
}
function demote(t: Turn, limits: Limits) {
  const old = t.answerSeq === undefined ? undefined : t.steps.find(s => s.seq === t.answerSeq);
  delete t.answerSeq;
  if (!old) return;
  const available = Math.min(limits.maxTextBytes, room(t, limits, old) - jsonBytes({ ...old, text: '', cut: true, gap: true }) - 1);
  if (jsonBytes(old.text ?? '') <= available) return;
  if (available > 32) { old.text = excerpt(old.text ?? '', available); old.cut = old.gap = true; }
  else { t.steps.splice(t.steps.indexOf(old), 1); t.omitted++; }
}
export function retain(t: Turn, incoming: Step, append: boolean, limits: Limits) {
  const last = t.steps.at(-1);
  if (incoming.kind === 'text') {
    const contiguous = append && last?.kind === 'text' && last.seq === t.answerSeq && last.id === incoming.id &&
      t.answerStatus !== 'progress';
    const missing = t.answerStatus === 'missing';
    const pureAppend = contiguous || (t.answerSeq === undefined && !missing);
    if (!contiguous) demote(t, limits);
    const step: Step = contiguous ? last! : { ...incoming, text: '', seq: sequence(t) };
    const offset = step.text?.length ?? 0;
    const text = (step.text ?? '') + (missing ? gap : '') + (incoming.text ?? '');
    step.text = text; step.at = incoming.at;
    if (missing || incoming.cut) step.cut = step.gap = true;
    if (jsonBytes(step) + 1 > limits.maxAnswerBytes) {
      step.cut = step.gap = true;
      const space = limits.maxAnswerBytes - jsonBytes({ ...step, text: '' }) - 1;
      if (space < 32) {
        if (contiguous) t.steps.pop();
        delete t.answerSeq; omitted(t, 'answer'); return;
      }
      step.text = excerpt(text, space);
    }
    if (!contiguous) t.steps.push(step);
    t.answerSeq = step.seq; t.answerStatus = step.cut ? 'partial' : 'candidate';
    if (pureAppend && !step.cut && incoming.text) return { step, offset, text: incoming.text };
  } else {
    const old = incoming.kind === 'tool' && incoming.id ? t.steps.find(s => s.kind === 'tool' && s.id === incoming.id) : undefined;
    if (incoming.kind === 'tool' && !old && t.answerStatus !== 'missing') t.answerStatus = 'progress';
    const describing = (incoming.detail !== undefined || incoming.title !== undefined) && !incoming.output && !old?.output &&
      (incoming.outcome ?? 'requested') === 'requested' && (old?.outcome ?? 'requested') === 'requested';
    const startedAt = describing ? incoming.at : old?.startedAt ?? old?.at ?? incoming.at;
    const next: Step = { ...old, ...incoming, seq: old?.seq ?? sequence(t), ...(incoming.kind === 'tool' ? { startedAt } : {}) };
    if (strip(t, next, room(t, limits, old))) {
      if (old) t.steps[t.steps.indexOf(old)] = next; else t.steps.push(next);
    } else { t.omitted++; if (old) old.outcome = 'unknown'; }
  }
  structural(t);
}
