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
    'maxWriteBytes', 'maxWriteMessages', 'maxTransportBytes', 'maxRecordBytes', 'maxPermissions', 'maxTextBytes'] as const) {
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
export function omitted(t: Turn, kind: Loss, partial = false) {
  const loss = t.losses ??= {};
  loss[kind] = (loss[kind] ?? 0) + 1;
  if (kind === 'answer' && !partial) t.answerStatus = 'missing';
  structural(t);
}

const gap = '\n\n[… omitted …]\n\n';
// Measure encoded text including escapes. Split on scalar boundaries even when
// a surrogate pair arrives in separate notifications.
function splitExcerpt(text: string, budget: number) {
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
  const head = take(false), tail = take(true);
  return { head, tail, room, headBytes: jsonBytes(head + gap) - 2, tailBytes: jsonBytes(tail) - 2 };
}
function excerpt(text: string, budget: number) {
  const { head, tail } = splitExcerpt(text, budget);
  return head + gap + tail;
}
const windows = new WeakMap<Step, ReturnType<typeof splitExcerpt>>();
function clipAnswer(step: Step, text: string, delta: string, budget: number) {
  let window = windows.get(step);
  if (!window || delta.length > window.room || window.room !== Math.floor((budget - jsonBytes(gap)) / 2)) {
    window = splitExcerpt(text, budget);
    windows.set(step, window);
  } else {
    window.tailBytes += appendedBytes(window.tail, delta);
    window.tail += delta;
    let start = 0;
    while (window.tailBytes > window.room && start < window.tail.length) {
      const scalar = String.fromCodePoint(window.tail.codePointAt(start)!);
      window.tailBytes -= jsonBytes(scalar) - 2; start += scalar.length;
    }
    if (start) window.tail = window.tail.slice(start);
  }
  step.text = window.head + gap + window.tail;
  return window;
}
function sequence(t: Turn) {
  t.nextStepSeq ??= t.steps.length;
  return t.nextStepSeq++;
}
// Cache only live objects. A reopened turn, a structural rewrite or a commit
// checkpoint can always reconstruct the index from the retained rows.
interface Ledger {
  activity: number; sizes: Map<Step, number>; tools: Map<string, number>;
  answer?: Step; answerBytes: number;
}
const live = new WeakMap<Turn, Ledger>();
function ledger(t: Turn): Ledger {
  const existing = live.get(t);
  if (existing) return existing;
  const l: Ledger = { activity: 16, sizes: new Map(), tools: new Map(), answerBytes: 0 };
  for (const [index, s] of t.steps.entries()) {
    const bytes = jsonBytes(s) + 1;
    if (s.seq !== undefined && s.seq === t.answerSeq) { l.answer = s; l.answerBytes = bytes; continue; }
    l.sizes.set(s, bytes); l.activity += bytes;
    if (s.kind === 'tool' && s.id) l.tools.set(s.id, index);
  }
  live.set(t, l);
  return l;
}
export function checkpoint(t: Turn) {
  live.delete(t);
  const l = ledger(t);
  return { activity: l.activity, answer: l.answerBytes, permissions: permissionBytes(t.permissions ?? []) };
}
function reduceDetail(t: Turn, next: Step, available: number) {
  let size = jsonBytes(next) + 1;
  if (size > available && next.output) {
    delete next.output; omitted(t, 'output'); size = jsonBytes(next) + 1;
  }
  if (size > available && (next.detail || next.purpose)) {
    delete next.detail; delete next.purpose; omitted(t, 'tool'); size = jsonBytes(next) + 1;
  }
  return size;
}
function demote(t: Turn, limits: Limits, l: Ledger) {
  const old = l.answer;
  delete t.answerSeq; l.answer = undefined; l.answerBytes = 0;
  if (!old) return;
  const available = Math.min(limits.maxTextBytes, limits.maxActivityBytes - l.activity - jsonBytes({ ...old, text: '', cut: true, gap: true }) - 1);
  if (jsonBytes(old.text ?? '') > available) {
    if (available <= 32) {
      t.steps.splice(t.steps.indexOf(old), 1); t.omitted++;
      return checkpoint(t);
    }
    old.text = excerpt(old.text ?? '', available); old.cut = old.gap = true;
  }
  const bytes = jsonBytes(old) + 1;
  l.sizes.set(old, bytes); l.activity += bytes;
}

// JSON escapes isolated UTF-16 surrogates as six bytes each. If the next
// chunk completes the pair, four UTF-8 bytes replace those twelve bytes.
function appendedBytes(prefix: string, delta: string) {
  const pair = /^[\uDC00-\uDFFF]/.test(delta) && /[\uD800-\uDBFF]$/.test(prefix);
  return jsonBytes(delta) - 2 - (pair ? 8 : 0);
}
export function retain(t: Turn, incoming: Step, append: boolean, limits: Limits) {
  const last = t.steps.at(-1);
  let l = ledger(t);
  if (incoming.kind === 'text') {
    const contiguous = append && last?.kind === 'text' && last === l.answer && last.id === incoming.id &&
      t.answerStatus !== 'progress';
    const missing = t.answerStatus === 'missing';
    const pureAppend = contiguous || (t.answerSeq === undefined && !missing);
    if (!contiguous) { demote(t, limits, l); l = ledger(t); }
    const step: Step = contiguous ? last! : { ...incoming, text: '', seq: sequence(t) };
    const prefix = step.text ?? '', delta = (missing ? gap : '') + (incoming.text ?? '');
    const offset = prefix.length;
    const ordinary = contiguous && !missing && !incoming.cut;
    let bytes = ordinary ? l.answerBytes + appendedBytes(prefix, delta) + jsonBytes(incoming.at) - jsonBytes(step.at) : 0;
    step.text = prefix + delta; step.at = incoming.at;
    if (missing || incoming.cut) step.cut = step.gap = true;
    if (!ordinary) bytes = jsonBytes(step) + 1;
    if (bytes > limits.maxAnswerBytes || windows.has(step)) {
      step.cut = step.gap = true;
      const space = limits.maxAnswerBytes - jsonBytes({ ...step, text: '' }) - 1;
      if (space < 32) {
        if (contiguous) t.steps.pop();
        delete t.answerSeq; l.answer = undefined; l.answerBytes = 0; omitted(t, 'answer'); return;
      }
      const w = clipAnswer(step, step.text, delta, space);
      bytes = limits.maxAnswerBytes - space + w.headBytes + w.tailBytes;
    }
    if (!contiguous) t.steps.push(step);
    l.answer = step; l.answerBytes = bytes;
    t.answerSeq = step.seq; t.answerStatus = step.cut ? 'partial' : 'candidate';
    if (pureAppend && !step.cut && incoming.text) return { step, offset, text: incoming.text };
  } else {
    const index = incoming.kind === 'tool' && incoming.id ? l.tools.get(incoming.id) : undefined;
    const old = index === undefined ? undefined : t.steps[index];
    if (incoming.kind === 'tool' && !old && t.answerStatus !== 'missing') t.answerStatus = 'progress';
    const describing = (incoming.detail !== undefined || incoming.title !== undefined) && !incoming.output && !old?.output &&
      (incoming.outcome ?? 'requested') === 'requested' && (old?.outcome ?? 'requested') === 'requested';
    const startedAt = describing ? incoming.at : old?.startedAt ?? old?.at ?? incoming.at;
    const next: Step = { ...old, ...incoming, seq: old?.seq ?? sequence(t), ...(incoming.kind === 'tool' ? { startedAt } : {}) };
    const previous = old ? l.sizes.get(old)! : 0;
    const available = limits.maxActivityBytes - l.activity + previous;
    const size = reduceDetail(t, next, available);
    if (size <= available) {
      const pos = index ?? t.steps.length;
      if (old) l.sizes.delete(old);
      t.steps[pos] = next; l.activity += size - previous; l.sizes.set(next, size);
      if (next.kind === 'tool' && next.id) l.tools.set(next.id, pos);
    } else {
      t.omitted++;
      if (old?.outcome === 'requested') {
        old.outcome = 'unknown'; const actual = jsonBytes(old) + 1;
        l.activity += actual - previous; l.sizes.set(old, actual);
      }
    }
  }
  structural(t);
}
