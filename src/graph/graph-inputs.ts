import { createHash } from 'node:crypto';
import path from 'node:path';
import { digest } from '@rho-workspace/plugin-contracts';
import { notebookWork } from '../kernel-work.js';
import { commandWork, type TerminalOwner } from '../terminal-work.js';
import type { GraphTurn } from '../work-graph.js';
import type { commandHistory } from './command-history.js';
import type { PendingManagedOperation } from './hot-graph.js';
import type { GraphProjectRef, LiveProjectPorts, ProjectWalkResult } from './service.js';
import type { WorkGraphSqliteStore } from './sqlite-store.js';

export type GraphConversation = {
  id: string;
  title: string;
  agent: string;
  principal: string | null;
  sessionId: string | null;
  // Only a confirmed native session of this producer can shadow a transcript.
  producer?: string | null;
  trashed: boolean;
  turns: any[];
  observation?: any;
};

type Read<K extends keyof LiveProjectPorts> = NonNullable<LiveProjectPorts[K]> extends (...args: never[]) => infer T ? Awaited<T> : never;
type TurnInputs = {
  ownedConvs: GraphConversation[];
  parentBySource: ReadonlyMap<string, string>;
  harnessTurns: GraphTurn[];
  mcpTurns: GraphTurn[];
  rawCells: Parameters<typeof notebookWork>[0];
  nbNames: Record<string, string>;
  history: Awaited<ReturnType<typeof commandHistory>>;
};

// Deltas and replacements can change the projection without changing counts.
export function contentSignature(items: readonly unknown[]) {
  const hash = createHash('sha256');
  for (const item of items) hash.update(JSON.stringify(item)).update('\0');
  return hash.digest('hex');
}

export function graphFingerprint(
  { ownedConvs, parentBySource, harnessTurns, mcpTurns, rawCells, nbNames, history }: TurnInputs,
  { project, notes, walk, agentLabels, openNotes, figureIndex, personPerspective, pendingOperations, cursors, ledgerToken }: {
    project: GraphProjectRef;
    notes: Read<'readNotesBuffer'> | undefined;
    walk: ProjectWalkResult;
    agentLabels: Record<string, string>;
    openNotes: Read<'readOpenNotes'>;
    figureIndex: Read<'readFigureIndex'>;
    personPerspective: Read<'readPersonPerspective'>;
    pendingOperations: PendingManagedOperation[];
    cursors: ReturnType<WorkGraphSqliteStore['listCursors']>;
    ledgerToken: string;
  },
) {
  return contentSignature([
    project.root, project.name ?? path.basename(project.root), notes ?? null, walk.filesTruncated, walk.truncatedDirs, walk.truncationDetails,
    cursors.map(c => `${c.sourceKey}:${c.inode}:${c.byteOffset}`).sort().join('|'),
    contentSignature([...ownedConvs.filter(c => !c.trashed), ...parentBySource]),
    contentSignature(walk.files), contentSignature([nbNames, agentLabels, ...rawCells]),
    contentSignature(history.terminal), contentSignature(history.commands),
    contentSignature(harnessTurns), contentSignature(mcpTurns),
    contentSignature([!!project.workspace, ...(project.sources ?? [])]), contentSignature(openNotes),
    contentSignature([figureIndex.changeMarker, figureIndex.entries]),
    contentSignature([personPerspective]), contentSignature(pendingOperations), ledgerToken,
  ]);
}

// Native rows are immutable between projections. Never infer equality from
// a turn ID, ordinal or byte offset. A rewrite can keep all three.
const nativeContent = new WeakMap<GraphTurn, string>();

export function mergeGraphTurns(
  { ownedConvs, parentBySource, harnessTurns, mcpTurns, rawCells, nbNames, history }: TurnInputs,
  cachedNativeRows: ReturnType<WorkGraphSqliteStore['normalizedTurnJson']>,
  principalName: (p: string) => string, nowMs: number, previous: readonly GraphTurn[] = [],
) {
  const ownedTurns: GraphTurn[] = [];
  const termOwners: TerminalOwner[] = [];
  for (const c of ownedConvs) {
    if (c.trashed) continue;
    termOwners.push({ conversationId: c.id, principal: c.principal });
    for (const t of c.turns) {
      ownedTurns.push({
        conversationId: c.id,
        conversationTitle: c.title,
        agent: c.agent,
        turn: t,
        observation: c.observation ?? null,
      });
    }
  }

  const nativeTurns: GraphTurn[] = [];
  const reusable = new Map<string, GraphTurn>();
  for (const turn of previous) {
    const key = nativeContent.get(turn);
    if (key) reusable.set(key, turn);
  }
  for (const row of cachedNativeRows) {
    const key = digest(row.turnJson);
    const prior = reusable.get(key);
    const parent = parentBySource.get(row.sourceKey);
    if (prior && (!prior.subagent || prior.parentConversationId === parent)) {
      nativeTurns.push(prior);
      continue;
    }
    try {
      // A parent can be continued or restored while the child's bytes
      // stay unchanged. Rebind even rows written by older cache versions.
      const bytes = row.turnJson;
      const text = typeof bytes === 'string' ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString();
      const turn = JSON.parse(text) as GraphTurn;
      if (turn.subagent) turn.parentConversationId = parent;
      nativeContent.set(turn, key);
      nativeTurns.push(turn);
    } catch { /* skip malformed cached row */ }
  }

  const baseTurns = [...ownedTurns, ...nativeTurns, ...harnessTurns, ...mcpTurns];
  const notebookTurns = notebookWork(rawCells, nbNames, {
    includeExternal: true,
    existingTurns: baseTurns,
    owners: termOwners,
    principalName,
  });
  return commandWork(
    commandWork([...baseTurns, ...notebookTurns], history.terminal, termOwners, nowMs),
    history.commands, termOwners, nowMs,
  );

}
