import { digest, requireThat, type ProjectRecords, type RecordChange } from '@rho-workspace/plugin-contracts';
import type { conversationLimits, Turn } from '../conversation-types.js';

type Limits = typeof conversationLimits;
const bucket = 'conversation-answer', usage = 'conversation-answer-index', index = 'all';
const name = (conversation: string, turn: Turn) => conversation + '/' + turn.id;
type Entry = { id: string; bytes: number; parent: string };
type Pending = { value: string; size: number };
const pending = new WeakMap<Turn, Pending | null>();

// Capture the original once, just before first clipping. Once shortened,
// neither a projected frame nor a retained window can recreate the source.
export function clearCandidate(t: Turn) { pending.delete(t); }
export function keepCandidate(t: Turn, full: string, delta: string, added: number, limits: Limits) {
  if (!t.keepAnswer) return;
  const old = pending.get(t);
  if (old === null) return;
  const size = old ? old.size + added : Buffer.byteLength(JSON.stringify(full));
  pending.set(t, size > limits.maxArchivedAnswerBytes ? null : { value: old ? old.value + delta : full, size });
}
function inventory(records: ProjectRecords) {
  const row = records.read(usage, index);
  const entries = (row?.body ?? []) as Entry[];
  requireThat(Array.isArray(entries) && entries.every(e => Number.isSafeInteger(e?.bytes) && e.bytes > 0),
    'storage', 'Answer storage is inconsistent. Keep the original conversation.');
  const update = (body: Entry[]): RecordChange => ({ kind: usage, id: index, expected: row?.version ?? null, body });
  return { entries, update };
}
// Changes are included in the same transaction as this exact turn.
export function archiveChanges(records: ProjectRecords, parent: string, t: Turn, limits: Limits): RecordChange[] {
  if (!t.keepAnswer || t.answerArchive || t.state === 'running') return [];
  const candidate = pending.get(t);
  if (t.state !== 'completed' || t.answerStatus !== 'partial' || t.answerRange?.reason !== 'capacity') {
    if (t.answerStatus === 'partial' || t.answerStatus === 'missing') t.answerArchive = { state: 'incomplete' };
    clearCandidate(t);
    return [];
  }
  if (!candidate) {
    t.answerArchive = { state: candidate === null ? 'capacity' : 'unavailable' };
    return [];
  }
  const { entries, update } = inventory(records);
  const id = name(parent, t), sha256 = digest(candidate.value);
  const body = { text: candidate.value, requestDigest: t.requestDigest, seq: t.answerSeq };
  const bytes = Buffer.byteLength(JSON.stringify(body));
  if (entries.length >= limits.maxArchivedAnswers ||
      entries.reduce((n, r) => n + r.bytes, bytes) > limits.maxProjectAnswerBytes) {
    t.answerArchive = { state: 'capacity' };
    clearCandidate(t);
    return [];
  }
  t.answerArchive = { state: 'saved', bytes: Buffer.byteLength(candidate.value), sha256 };
  return [{ kind: bucket, id, parent, expected: null, body }, update([...entries, { id, parent, bytes }])];
}
export function readArchive(records: ProjectRecords, parent: string, t: Turn) {
  requireThat(t.answerArchive?.state === 'saved', 'not_found', 'No complete answer was saved for this message.');
  const row = records.read(bucket, name(parent, t));
  const body = row?.body as { text: string; requestDigest: string; seq: number } | undefined;
  requireThat(row?.parent === parent && body && body.requestDigest === t.requestDigest && body.seq === t.answerSeq &&
    typeof body.text === 'string' && digest(body.text) === t.answerArchive.sha256,
    'storage', 'The saved answer could not be verified. The retained preview is still available.');
  return body.text;
}
export function removeArchives(records: ProjectRecords, parent: string): RecordChange[] {
  const { entries, update } = inventory(records);
  const doomed = entries.filter(e => e.parent === parent);
  if (!doomed.length) return [];
  return [update(entries.filter(e => e.parent !== parent)), ...doomed.map(({ id }) => {
    const row = records.read(bucket, id);
    requireThat(row?.parent === parent, 'storage', 'This answer could not be verified. The conversation was kept.');
    return { kind: bucket, id, expected: row.version, body: null };
  })];
}
