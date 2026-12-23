import { metadata } from '../storage/metadata.js';
import { canonical, confined, digest, now, requireThat } from '@rho-workspace/plugin-contracts';
import type { DocumentState } from '@rho-workspace/plugin-documents';
import type { NotesBranchesOutput, NotesMergeInput, NotesMergeOutput, NotesProposeInput, NotesProposeOutput } from '../contracts/contract.generated.js';
import type { ProjectPlugins } from '../plugins.js';
import type { Principal, Project } from '../state.js';
import { projectNotesPath } from '../project-notes.js';

type Review = NonNullable<NotesBranchesOutput['review']>;
type Round = Pick<Review, 'documentId' | 'baseVersion' | 'baseRevision' | 'baseDigest' | 'branches'>;
type Branch = Review['branches'][number];
type Decision = NotesMergeOutput;
function receipt(branch: Branch, decision?: Decision): NotesProposeOutput {
  return { ...branch, effect: 'proposal-only', status: !decision ? 'pending' : decision.status === 'unknown' ? 'unknown' : 'decided',
    decisionId: decision?.changeId ?? null };
}

type Journal = { format: 1; open: Round | null; history: NotesBranchesOutput['history'] };
type Located = Review['lines'][number] & { from: number };
export const noteBranchLimits = { maxBytes: 2 * 1024 * 1024, maxBranches: 16 };

const hash = (value: unknown) => digest(canonical(value));
const validText = (text: string) => text.trim() && !/[\r\n\0\uD800-\uDFFF]/u.test(text);
function identity(principal: Principal, b: NotesProposeInput | NotesMergeInput) {
  const author = principal.id;
  return { changeId: b.changeId, author, label: principal.label?.trim().slice(0, 160) || author,
    at: now(), requestDigest: hash({ author, body: b }) };
}

// A review is anchored to exact lines of a saved document. Carry their offsets through
// retained edits, never search for matching prose (which could occur in another section).
function locate(round: Round, doc: DocumentState): Located[] | null {
  const targets = new Map<number, Located>();
  for (const { changes } of round.branches) for (const { line, from, before } of changes)
    targets.set(line, { line, before, from, current: before, conflict: false });
  const lines = [...targets.values()].sort((a, b) => a.line - b.line);
  const head = digest(doc.content);
  if (round.baseDigest !== head) {
    let version = round.baseVersion, previous = round.baseDigest;
    for (const edit of doc.history) {
      if (edit.version <= round.baseVersion) continue;
      if (edit.beforeDigest !== previous || edit.version !== version + 1) return null;
      version = edit.version;
      previous = edit.afterDigest;
      for (const item of lines) {
        const start = item.from, end = start + item.current.length;
        // All ranges in a single edit refer to its before text.
        for (const delta of [...edit.edits].reverse()) {
          if (delta.to < start || (delta.to === start && (delta.from < start || delta.insert.endsWith('\n')))) {
            item.from += delta.insert.length - (delta.to - delta.from);
          } else if (delta.from > end || (delta.from === end && delta.insert.startsWith('\n'))) {
            continue;
          } else if (delta.from >= start && delta.to <= end && !/[\r\n]/.test(delta.insert)) {
            item.current = item.current.slice(0, delta.from - start) + delta.insert + item.current.slice(delta.to - start);
          } else return null;
        }
      }
    }
    if (previous !== head || version !== doc.version) return null;
  }
  for (const item of lines) {
    const { from, current, line } = item, end = from + current.length;
    if ((from && doc.content[from - 1] !== '\n') || doc.content.slice(from, end) !== current ||
        (end !== doc.content.length && !/^\r?\n/.test(doc.content.slice(end, end + 2)))) return null;
    const alternatives = new Set(round.branches.flatMap(b => b.changes.filter(c => c.line === line).map(c => c.text)));
    if (current !== item.before) alternatives.add(current);
    item.conflict = alternatives.size > 1;
  }
  return lines;
}

function preview(round: Round, doc: DocumentState) {
  requireThat(doc.id === round.documentId && doc.path === projectNotesPath, 'scope', 'The notes document changed identity.');
  const located = locate(round, doc);
  const { version, revision } = doc, dirty = Boolean(doc.dirty || doc.pendingSave);
  const review: Review = { ...round, version, revision, dirty,
    preview: hash({ round, version, revision, dirty, content: digest(doc.content), disk: doc.diskDigest }),
    lines: (located ?? []).map(({ from, ...line }) => line),
    blocked: located ? '' : 'The original lines can no longer be located safely. Review both originals and close this round before proposing again.' };
  return { review, located };
}

function resolveLines(round: Round, lines: Located[], b: NotesMergeInput) {
  const choices = new Map(b.choices?.map(c => [c.line, c]));
  requireThat(choices.size === (b.choices?.length ?? 0) && [...choices.keys()].every(n => lines.some(l => l.line === n)),
    'invalid', 'Choose at most once per proposed line.');
  return lines.map(({ line, current, conflict }): Decision['results'][number] => {
    const choice = choices.get(line);
    const options = round.branches.flatMap(branch => branch.changes.filter(c => c.line === line)
      .map(c => ({ id: branch.changeId, text: c.text })));
    if (!choice) {
      requireThat(!conflict, 'conflict', 'Choose a resolution for every conflicting line.', { line });
      return { line, current, text: options[0].text, source: 'automatic', branchIds: options.map(o => o.id) };
    }
    if ('current' in choice) return { line, current, text: current, source: 'current', branchIds: [] };
    if ('text' in choice) {
      requireThat(validText(choice.text), 'invalid', 'Use one non-empty line for a custom resolution.');
      return { line, current, text: choice.text, source: 'custom', branchIds: [] };
    }
    const picked = options.find(o => o.id === choice.branchId);
    requireThat(picked, 'invalid', 'The selected branch did not propose this line.');
    return { line, current, text: picked.text, source: 'branch', branchIds: [picked.id] };
  });
}

// An interruption can separate the decision, the shared edit and its conditional save.
// Infer only what Documents still attests to. Reading or retrying never starts a second edit.
function recover(journal: Journal, doc: DocumentState) {
  const last = journal.history.at(-1);
  if (!last || last.decision.status !== 'unknown') return;
  const { decision, ...round } = last;
  const change = doc.history.find(h => h.version === decision.version);
  if (change?.changeId === decision.editId && change.author === decision.author && change.kind === 'edit'
    && change.beforeDigest === decision.beforeDigest && change.afterDigest === decision.afterDigest) {
    decision.status = doc.receipts.some(r => r.kind === 'save' && r.changeId === 'save-' + decision.editId
      && r.author === decision.author && r.version === decision.version) ? 'saved' : 'applied';
  } else if ((doc.version === decision.beforeVersion && digest(doc.content) === decision.beforeDigest) ||
      (change && change.changeId !== decision.editId && change.beforeDigest === decision.beforeDigest)) {
    journal.history.pop();
    journal.open = round;
  }
}

async function propose(owners: ProjectPlugins, principal: Principal, journal: Journal, b: NotesProposeInput): Promise<Branch> {
  const docs = owners.need('documents');
  const doc = await docs.open(projectNotesPath, principal.id);
  const round = journal.open ??= { documentId: doc.id, baseVersion: b.expectedVersion, baseRevision: b.expectedRevision,
    baseDigest: b.baseDigest, branches: [] };
  requireThat(round.documentId === doc.id && round.baseVersion === b.expectedVersion && round.baseRevision === b.expectedRevision &&
    round.baseDigest === b.baseDigest, 'conflict', 'Finish the open review before starting from another notes version.');
  let base = doc.content;
  if (round.branches.length && doc.version > round.baseVersion) {
    const next = doc.history.find(h => h.version === round.baseVersion + 1);
    requireThat(next, 'stale', 'The original notes version is outside retained history.');
    base = (await docs.readChange(doc.id, next.changeId)).before.content;
  } else {
    requireThat(doc.version === b.expectedVersion && doc.revision === b.expectedRevision, 'stale', 'Reopen the current notes before proposing.');
    requireThat(!doc.dirty && !doc.pendingSave && doc.diskDigest === b.baseDigest, 'condition', 'Finish saving the notes before proposing.');
  }
  requireThat(digest(base) === b.baseDigest, 'stale', 'The notes no longer match this branch base.');
  // Locate only requested lines, even in a notes file with many short lines.
  const offsets = new Map<number, number>();
  let start = 0, n = 1;
  for (const line of b.changes.map(c => c.line).sort((a, b) => a - b)) {
    while (n < line) {
      const end = base.indexOf('\n', start);
      requireThat(end >= 0, 'invalid', 'The proposed line is outside the notes.');
      start = end + 1;
      n++;
    }
    offsets.set(line, start);
  }
  requireThat(offsets.size === b.changes.length, 'invalid', 'Propose each line only once.');
  const changes = b.changes.map(({ line, text }) => {
    const from = offsets.get(line)!, end = base.indexOf('\n', from);
    const before = base.slice(from, end < 0 ? undefined : end).replace(/\r$/, '');
    requireThat(before?.trim() && validText(text) && text !== before, 'invalid', 'Replace an existing nonblank line with one different line.');
    return { line, from, before, text };
  });
  const sources = b.sources ?? [];
  for (const ref of sources) await owners.need('files').read(ref, 0, 1);
  const branch = { ...identity(principal, b), changes, sources };
  round.branches.push(branch);
  return branch;
}

// All writers run under the existing project lease and request serializer.
export async function handleNoteBranches(project: Project, principal: Principal, owners: ProjectPlugins,
  method: 'notes.branches' | 'notes.propose' | 'notes.merge', input: NotesProposeInput | NotesMergeInput,
  config: Partial<typeof noteBranchLimits> = {}) {
  const limits = { ...noteBranchLimits, ...config };
  const file = await confined(project.root, metadata(project).rho + '/notes-branches.json', true);
  const check = (size: number) => requireThat(size <= limits.maxBytes, 'limit',
    'The notes review history exceeds maxBytes. Existing proposals and decisions are retained.', { limit: 'maxBytes', maximum: limits.maxBytes });
  try { check((await metadata(project).stat(file)).size); } catch (e: any) { if (e.code !== 'ENOENT') throw e; }
  const journal = await metadata(project).readJson<Journal>(file, { format: 1, open: null, history: [] });
  requireThat(journal.format === 1 && Array.isArray(journal.history), 'storage', 'Cannot read the notes reviews.');
  const persist = async (reserve = 0) => {
    check(Buffer.byteLength(JSON.stringify(journal)) + 1 + reserve);
    await metadata(project).directory(project.root);
    await metadata(project).atomicJson(file, journal);
  };
  const docs = owners.need('documents');
  const existing = async () => {
    const doc = await docs.find(projectNotesPath);
    requireThat(doc, 'condition', 'Reopen the notes to check the original review.');
    return doc;
  };
  const interrupted = journal.history.at(-1)?.decision.status === 'unknown';
  if (interrupted) recover(journal, await existing());
  const { open, history } = journal;
  if (method === 'notes.branches') return { history, review: open ? preview(open, await existing()).review : null };

  const found = [...history.flatMap(r => [...r.branches, r.decision]), ...(open?.branches ?? [])].find(r => r.changeId === input.changeId);
  if (found) {
    requireThat(('changes' in found) === (method === 'notes.propose') && found.requestDigest === identity(principal, input).requestDigest,
      'conflict', 'This review changeId names a different request or author.');
    // Only an explicit write retry can make recovered evidence durable before history rotates.
    if (interrupted && history.at(-1)?.decision.status !== 'unknown') await persist();
    return 'changes' in found ? receipt(found, history.find(r => r.branches.includes(found))?.decision) : found;
  }
  requireThat(history.at(-1)?.decision.status !== 'unknown', 'condition', 'The previous decision could not be verified. Check the original notes history.');
  if (method === 'notes.propose') {
    requireThat((open?.branches.length ?? 0) < Math.min(16, limits.maxBranches), 'limit',
      'Finish the current review before adding more branches.', { limit: 'maxBranches', maximum: Math.min(16, limits.maxBranches) });
    const branch = await propose(owners, principal, journal, input as NotesProposeInput);
    // Leave room to dismiss even when a large branch reaches the storage bound.
    await persist(8192);
    return receipt(branch);
  }

  const b = input as NotesMergeInput;
  requireThat(open, 'stale', 'This review is already closed. Check the decision history.');
  requireThat(b.reason.trim() && (!b.dismiss || !b.choices?.length), 'invalid', 'Give a reason and omit choices when closing without changes.');
  const doc = await docs.open(projectNotesPath, principal.id);
  const { review, located } = preview(open, doc);
  requireThat(b.preview === review.preview, 'stale', 'Notes or proposals changed. Compare the latest review before deciding.');
  requireThat(b.dismiss || !review.dirty, 'condition', 'Finish saving the shared draft before merging.');
  requireThat(b.dismiss || located, 'conflict', review.blocked);
  const results = b.dismiss ? [] : resolveLines(open, located!, b);
  const edits = results.flatMap(({ text, current }, i) => {
    const { from } = located![i];
    return text === current ? [] : [{ from, to: from + current.length, insert: text }];
  });
  let after = doc.content;
  for (const edit of [...edits].reverse()) after = after.slice(0, edit.from) + edit.insert + after.slice(edit.to);
  const stamp = identity(principal, b);
  const editId = edits.length ? 'review-' + stamp.requestDigest : null;
  const decision: Decision = { ...stamp, preview: b.preview, reason: b.reason, results, beforeVersion: doc.version,
    version: doc.version + (editId ? 1 : 0), beforeDigest: digest(doc.content), afterDigest: digest(after), editId,
    status: editId ? 'unknown' : b.dismiss ? 'dismissed' : 'unchanged' };
  journal.open = null;
  history.push({ ...open, decision });
  await persist();
  if (editId) {
    const edited = await docs.edit(doc.id, doc.version, edits, editId, principal.id, { changeId: editId, expectedRevision: doc.revision });
    requireThat(edited.version === decision.version && digest(edited.content) === decision.afterDigest, 'conflict', 'Check the original edit before continuing.');
    decision.status = 'applied';
    try {
      const saved = await docs.save(doc.id, edited.version, doc.diskDigest, principal.id,
        { changeId: 'save-' + editId, expectedRevision: edited.revision });
      if (!saved.dirty && saved.diskDigest === decision.afterDigest) decision.status = 'saved';
    } catch {
      // The edit is already acknowledged. The disk write may have failed or lost its reply.
      // Retain the draft and expose the original edit rather than reapplying the review.
    }
    await persist();
  }
  return decision;
}
