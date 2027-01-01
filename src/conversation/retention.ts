import { clearCandidate, keepCandidate } from '../storage/answer-archive.js';
import { prefixOf } from '../storage/conversation-prefix.js';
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
    'maxWriteBytes', 'maxWriteMessages', 'maxTransportBytes', 'maxRecordBytes', 'maxTurns', 'maxArchivedAnswerBytes', 'maxProjectAnswerBytes', 'maxArchivedAnswers', 'maxPermissions', 'maxTextBytes'] as const) {
    requireThat(valid(limits[key]), 'invalid', 'Expected a positive safe integer for ' + key + '.', { limit: key });
  }
  requireThat(limits.maxOutputBytes === undefined || valid(limits.maxOutputBytes), 'invalid', 'maxOutputBytes must be a positive safe integer or null.');
  requireThat(limits.maxLineBytes <= 4194304 && limits.maxLineBytes <= limits.maxProjectionLineBytes &&
    limits.maxProjectionLineBytes <= limits.maxDrainBytes && limits.partialFrameIdleMs <= 2147483647,
    'invalid', 'Keep maxLineBytes at or below 4 MiB and maxLineBytes ≤ maxProjectionLineBytes ≤ maxDrainBytes.');
  requireThat(limits.maxTurns <= 200 && limits.maxArchivedAnswerBytes <= 8 * 1024 * 1024 &&
    limits.maxArchivedAnswers <= 4096, 'invalid', 'Select at most 200 messages and at most 4096 saved answers of up to 8 MiB each.');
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
  const required = (prefixOf(c)?.bytes ?? 0) + jsonBytes({ ...c, observation: undefined }) + jsonBytes(turn) + 32 +
    limits.maxObservationBytes + limits.maxTurnBytes + limits.maxMetadataBytes;
  requireThat(required <= limits.maxRecordBytes, 'limit', 'This conversation has reached the size Rho keeps. Nothing was sent.',
    { limit: 'maxRecordBytes', maximum: limits.maxRecordBytes, required });
}
// Reserve space for the final receipt, diagnostic and counters before
// selecting optional file metadata. Async captures keep their own objects.
// A subsequent checkpoint always starts from the original observations.
export function projectedTurn(t: Turn, limits: Limits): Turn {
  if (t.nextStepSeq === undefined || (!t.evidence && !t.files && !t.descriptions)) return t;
  let room = limits.maxMetadataBytes - 12 * 1024;
  const select = <T>(items: T[]) => {
    const retained: T[] = [];
    for (const item of items) {
      const bytes = jsonBytes(item) + 1;
      if (bytes <= room) { retained.push(item); room -= bytes; }
    }
    return retained;
  };
  let projected = t;
  if (t.evidence) {
    const records = select(t.evidence.records), missing = t.evidence.records.length - records.length;
    if (missing) projected = { ...projected, evidence: { ...t.evidence, records, omitted: t.evidence.omitted + missing } };
  }
  if (t.files) {
    const changed = select(t.files.changed), missing = t.files.changed.length - changed.length;
    if (missing) projected = { ...projected, files: { changed, partial: true, omitted: t.files.omitted + missing } };
  }
  if (t.descriptions) {
    const descriptions = select(t.descriptions), missing = t.descriptions.length - descriptions.length;
    if (missing) projected = { ...projected, descriptions, descriptionsPartial: true, descriptionsOmitted: (t.descriptionsOmitted ?? 0) + missing };
  }
  return projected;
}
export function permissionBytes(list: Permission[]) {
  let bytes = 18;
  for (const p of list) {
    let n = jsonBytes(p);
    if (p.state === 'pending') {
      n = Math.max(n, jsonBytes({ ...p, state: 'cancelled' }));
      for (const o of p.options) n = Math.max(n, jsonBytes({ ...p, state: 'selected', selected: o.id, delivery: 'unknown' }));
    }
    bytes += n + 1;
  }
  return bytes;
}
const committed = new WeakMap<Turn, number>();
export function markCommitted(t: Turn, revision: number) { committed.set(t, revision); }
export function canAppend(t: Turn) { return (t.structureRevision ?? 0) === (committed.get(t) ?? 0); }
export function structural(t: Turn) { t.structureRevision = (t.structureRevision ?? 0) + 1; }
type Loss = keyof NonNullable<Turn['losses']>;
export function omitted(t: Turn, kind: Loss, partial = false) {
  const loss = t.losses ??= {};
  loss[kind] = (loss[kind] ?? 0) + 1;
  if (kind === 'answer' && !partial) {
    t.answerStatus = 'missing';
    const prior = ledger(t).answer;
    t.answerRange = { headBytes: prior ? Buffer.byteLength(prior.text ?? '') : 0, tailBytes: 0, reason: 'transport' };
  }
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
  const l: Ledger = { activity: activityOverhead(t), sizes: new Map(), tools: new Map(), answerBytes: 0 };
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
const related = new WeakMap<Step, string[]>();
function activityOverhead(t: Turn) {
  return 16 + jsonBytes({ folded: t.folded, activityFiles: t.activityFiles, referencesPartial: t.referencesPartial });
}
function remember(t: Turn, s: Step, limit: number) {
  if (s.seq === undefined || s.outcome === 'rejected') return;
  for (const path of related.get(s) ?? []) {
    if (t.activityFiles?.some(f => f.path === path)) continue;
    const candidate = [...(t.activityFiles ?? []), { path, seq: s.seq }];
    if (candidate.length > 32 || jsonBytes(candidate) > Math.min(8192, limit / 10)) { t.referencesPartial = true; break; }
    t.activityFiles = candidate;
  }
}
function recordFold(t: Turn, s: Step) {
  t.omitted++;
  if (s.seq === undefined) return;
  const f = t.folded ??= { first: s.seq, last: s.seq, count: 0 };
  f.first = Math.min(f.first, s.seq); f.last = Math.max(f.last, s.seq); f.count++;
}
// Free space in batches. Never reuse a removed seq or move a live permission
// to another tool. Metadata describing the fold counts against activity.
function compact(t: Turn, l: Ledger, limit: number, keep: Step | undefined, required: number) {
  const protectedIds = new Set(t.permissions?.filter(p => p.state === 'pending').map(p => p.toolCallId));
  const eligible = t.steps.filter(s => s !== l.answer && s !== keep && s.outcome !== 'requested' &&
    (s.kind !== 'tool' || s.outcome !== undefined && !protectedIds.has(s.id ?? '')));
  let rows = l.activity - activityOverhead(t);
  const target = Math.min(Math.max(required, Math.floor(limit / 8)), Math.max(required, limit - 160));
  const enough = () => limit - rows - activityOverhead(t) >= target;
  const remove = new Set<Step>();
  for (const mode of ['output', 'detail', 'row'] as const) {
    for (const s of eligible) {
      if (enough()) break;
      const before = l.sizes.get(s)!;
      // An omission flag or the first range marker can cost more than
      // the original value. Check the net cost before mutating a row.
      if (mode === 'output' && !s.output || mode === 'detail' && !s.detail && !s.purpose ||
          mode === 'row' && s === t.steps[0]) continue;
      const trial = { ...t, folded: t.folded && { ...t.folded } };
      if (mode !== 'output') remember(trial, s, limit);
      if (mode === 'row') recordFold(trial, s);
      const after = mode === 'row' ? 0 : 1 + jsonBytes(mode === 'output'
        ? { ...s, output: undefined, outputOmitted: true }
        : { ...s, detail: undefined, purpose: undefined, detailCut: true });
      if (rows - before + after + activityOverhead(trial) > limit) continue;
      if (mode !== 'row' && after >= before) continue;
      if (trial.referencesPartial) t.referencesPartial = true;
      if (trial.activityFiles) t.activityFiles = trial.activityFiles;
      rows += after - before;
      if (mode === 'row') {
        remove.add(s); recordFold(t, s);
      } else {
        l.sizes.set(s, after);
        if (mode === 'output') { delete s.output; s.outputOmitted = true; omitted(t, 'output'); }
        else { delete s.detail; delete s.purpose; s.detailCut = true; omitted(t, 'tool'); }
      }
    }
    if (enough()) break;
  }
  if (remove.size) t.steps = t.steps.filter(s => !remove.has(s));
  structural(t); live.delete(t); return ledger(t);
}
function reduceDetail(t: Turn, next: Step, available: number) {
  let size = jsonBytes(next) + 1;
  if (size > available && next.output) {
    delete next.output; next.outputOmitted = true; omitted(t, 'output'); size = jsonBytes(next) + 1;
  }
  if (size > available && (next.detail || next.purpose)) {
    delete next.detail; delete next.purpose; next.detailCut = true; omitted(t, 'tool'); size = jsonBytes(next) + 1;
  }
  return size;
}
function demote(t: Turn, limits: Limits, l: Ledger) {
  clearCandidate(t);
  const old = l.answer;
  delete t.answerSeq; delete t.answerRange; l.answer = undefined; l.answerBytes = 0;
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
export function retain(t: Turn, incoming: Step, append: boolean, limits: Limits, updateOnly = false, paths: string[] = []) {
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
    if (missing || incoming.cut) {
      step.cut = step.gap = true;
      const i = step.text.indexOf(gap);
      t.answerRange = { headBytes: i < 0 ? Buffer.byteLength(step.text) : Buffer.byteLength(step.text.slice(0, i)),
        tailBytes: i < 0 ? 0 : Buffer.byteLength(step.text.slice(step.text.lastIndexOf(gap) + gap.length)), reason: 'transport' };
    } else if (t.answerRange?.reason === 'transport') t.answerRange.tailBytes += Buffer.byteLength(delta);
    if (!ordinary) bytes = jsonBytes(step) + 1;
    if (bytes > limits.maxAnswerBytes || windows.has(step)) {
      step.cut = step.gap = true;
      const space = limits.maxAnswerBytes - jsonBytes({ ...step, text: '' }) - 1;
      if (space < 32) {
        if (contiguous) t.steps.pop();
        delete t.answerSeq; l.answer = undefined; l.answerBytes = 0; omitted(t, 'answer'); return;
      }
      const prior = t.answerRange;
      const originalBytes = !prior ? Buffer.byteLength(step.text) : prior.originalBytes === undefined ? undefined
        : prior.originalBytes + Buffer.byteLength(delta) - (/^[\uDC00-\uDFFF]/.test(delta) && /[\uD800-\uDBFF]$/.test(prefix) ? 2 : 0);
      if (originalBytes !== undefined) keepCandidate(t, step.text, delta, appendedBytes(prefix, delta), limits);
      else clearCandidate(t);
      const w = clipAnswer(step, step.text, delta, space);
      t.answerRange = { headBytes: Buffer.byteLength(w.head), tailBytes: Buffer.byteLength(w.tail),
        ...(originalBytes === undefined ? { reason: 'both' } : { reason: 'capacity', originalBytes }) };
      bytes = limits.maxAnswerBytes - space + w.headBytes + w.tailBytes;
    }
    if (!contiguous) t.steps.push(step);
    l.answer = step; l.answerBytes = bytes;
    t.answerSeq = step.seq; t.answerStatus = step.cut ? 'partial' : 'candidate';
    if (pureAppend && !step.cut && incoming.text) return { step, offset, text: incoming.text };
  } else {
    let index = incoming.kind === 'tool' && incoming.id ? l.tools.get(incoming.id) : undefined;
    const old = index === undefined ? undefined : t.steps[index];
    if (!old && updateOnly && (t.omitted || t.folded)) { omitted(t, 'tool'); return; }
    if (incoming.kind === 'tool' && !old && t.answerStatus !== 'missing') t.answerStatus = 'progress';
    const describing = (incoming.detail !== undefined || incoming.title !== undefined) && !incoming.output && !old?.output &&
      (incoming.outcome ?? 'requested') === 'requested' && (old?.outcome ?? 'requested') === 'requested';
    const startedAt = describing ? incoming.at : old?.startedAt ?? old?.at ?? incoming.at;
    const next: Step = { ...old, ...incoming, seq: old?.seq ?? sequence(t), ...(incoming.kind === 'tool' ? { startedAt } : {}) };
    const previous = old ? l.sizes.get(old)! : 0;
    const refs = [...new Set([...(old ? related.get(old) ?? [] : []), ...paths])].slice(0, 4);
    if (refs.length) related.set(next, refs);
    const requested = jsonBytes(next) + 1;
    if (requested > limits.maxActivityBytes - l.activity + previous && requested <= limits.maxActivityBytes / 2) {
      l = compact(t, l, limits.maxActivityBytes, old, requested - previous);
      if (old && old.id) index = l.tools.get(old.id);
    }
    let available = limits.maxActivityBytes - l.activity + previous;
    const size = reduceDetail(t, next, available);
    if (size > available) {
      l = compact(t, l, limits.maxActivityBytes, old, size - previous);
      if (old && old.id) index = l.tools.get(old.id);
      available = limits.maxActivityBytes - l.activity + previous;
    }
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
