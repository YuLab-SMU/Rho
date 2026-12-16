import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { canonical, digest, requireThat } from '@rho-workspace/plugin-contracts';
import { isIgnoredProjectEntry } from './project-ignore.js';

// These records belong to conversations. No shared Agent session or mutable transcript is forked.
export interface BranchSnapshot {
  changeId: string; requestDigest: string; at: string; by: string;
  parentConversationId: string; parentTitle: string; parentVersion: number; parentTurnId: string;
  sourceDigest: string; context: string; hash: string;
}
export interface ConversationBranch {
  parentId: string; rootId: string; depth: number; rootGoal: string; goal: string;
  outputDirectory: string; snapshots: BranchSnapshot[];
}
export interface BranchEvidence { path: string; sha256: string; bytes: number }
export interface HandoffDecision {
  changeId: string; requestDigest: string; decision: 'accepted' | 'needs-changes';
  note: string | null; by: string; at: string; supersedes: string | null;
}
export interface ConversationHandoff {
  id: string; changeId: string; requestDigest: string; parentId: string;
  sourceConversationId: string; sourceTitle: string; sourceTurnId: string; sourceDigest: string;
  summary: string; evidence: BranchEvidence[]; submittedAt: string; submittedBy: string;
  decisions: HandoffDecision[];
}
export const branchLimits = { maxDepth: 32, maxSnapshots: 16, maxHandoffs: 64, maxEvidence: 8, maxEvidenceBytes: 8 * 1024 * 1024, maxContextBytes: 16_000, maxHandoffContextBytes: 12_000 };
export function utf8Clip(text: string, bytes: number) {
  if (Buffer.byteLength(text) <= bytes) return text;
  let kept = Buffer.from(text).subarray(0, Math.max(0, bytes - 32)).toString('utf8').replace(/\uFFFD$/, '');
  return kept + '\n[More retained in Rho]';
}
// Only visible text and stable completion facts define a source message. File descriptions and
// human reviews may arrive later; they must not change the original fork anchor's identity.
export function branchTurnDigest(turns: Array<{ id: string; text: string; state: string; steps: Array<{ kind: string; text?: string }>; endedAt: string | null }>) {
  return digest(canonical(turns.map(t => ({ id: t.id, text: t.text, state: t.state, endedAt: t.endedAt, answer: t.steps.filter(s => s.kind === 'text').map(s => s.text ?? '') }))));
}
export async function captureBranchEvidence(root: string, reported: string): Promise<BranchEvidence> {
  const relative = reported.replace(/\\/g, '/');
  const parts = relative.split('/');
  requireThat(relative.length <= 512 && parts.every(p => p && p !== '.' && p !== '..' && !/[:\x00-\x1f]/.test(p) && !isIgnoredProjectEntry(p, false)) && !path.isAbsolute(relative), 'invalid', 'Result files must be relative paths inside this project, outside Rho and Git state.');
  const base = await fs.realpath(root);
  let file = base;
  for (const part of parts) {
    file = path.join(file, part);
    const stat = await fs.lstat(file);
    requireThat(!stat.isSymbolicLink(), 'condition', 'Choose a result file inside the project rather than a symbolic link.');
  }
  const actual = await fs.realpath(file), within = path.relative(base, actual);
  requireThat(within && !within.startsWith('..' + path.sep) && within !== '..' && !path.isAbsolute(within), 'condition', 'The result file is outside this project.');
  const handle = await fs.open(actual, 'r');
  try {
    const before = await handle.stat();
    requireThat(before.isFile() && before.size <= branchLimits.maxEvidenceBytes, 'limit', 'A result evidence file must be a regular file of at most 8 MiB.', { limit: 'branch.maxEvidenceBytes', maximum: branchLimits.maxEvidenceBytes });
    const hash = createHash('sha256'), chunk = Buffer.alloc(128 * 1024); let bytes = 0;
    for (;;) {
      const read = await handle.read(chunk, 0, chunk.length, bytes);
      if (!read.bytesRead) break;
      bytes += read.bytesRead;
      requireThat(bytes <= branchLimits.maxEvidenceBytes, 'limit', 'The result evidence file grew past 8 MiB while being read.');
      hash.update(chunk.subarray(0, read.bytesRead));
    }
    const after = await handle.stat(), named = await fs.stat(file);
    requireThat(before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs && after.ino === named.ino && after.dev === named.dev && actual === await fs.realpath(file), 'conflict', 'The result file changed while its version was being recorded. Try again.');
    return { path: relative, sha256: hash.digest('hex'), bytes };
  } finally { await handle.close(); }
}
export async function branchEvidenceState(root: string, evidence: BranchEvidence) {
  try {
    const current = await captureBranchEvidence(root, evidence.path);
    return { ...evidence, state: current.sha256 === evidence.sha256 ? 'current' as const : 'changed' as const };
  } catch (error: any) {
    return { ...evidence, state: error?.code === 'ENOENT' ? 'missing' as const : 'unreadable' as const };
  }
}
