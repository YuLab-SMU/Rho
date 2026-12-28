import { uiText } from '../i18n/messages.js';
import { useEffect, useRef, useState } from 'react';
import type { BrowserClient, CompositionSummary, WorkspaceSnapshot } from '../../src/browser.js';
import { resizeSplit, type LayoutNode, type LayoutTree } from '../../src/shell-layout.js';

export function useLayoutEdits(arrange: boolean, snapshot: WorkspaceSnapshot, recorded: CompositionSummary, client: BrowserClient, layout: CompositionSummary) {
  // Divider positions the person set in this tab, until the owner's layout changes.
  const [weights, setWeights] = useState<{ version: number; values: Record<string, number[]> }>({ version: layout.version, values: {} });
  const own = weights.version === layout.version ? weights.values : {};
  // Layout commands given without dragging: one conditional
  // replacement of the owner's tree, or the owner's own undo. The person's change is adopted
  // at once; a refusal (a protected view, a newer layout) is said, and nothing is retried.
  const [layoutProblem, setLayoutProblem] = useState('');
  const allowed = (method: string) => (arrange || !method.startsWith('composition.')) && snapshot.catalog.operations.some(o => o.method === method && o.state === 'available' && o.authorized);
  const tree: LayoutTree | null = recorded.rootId && recorded.nodes?.length ? { rootId: recorded.rootId, nodes: recorded.nodes as unknown as LayoutNode[] } : null;
  // A command runs against the newest layout this tab knows: the last read, or the owner's
  // reply to this tab's own last change when that is newer than the read.
  const replied = useRef<{ compositionId: string; version: number; rootId?: string; nodes?: unknown[] } | null>(null);
  const latest = useRef(recorded);
  latest.current = replied.current && replied.current.compositionId === recorded.compositionId && replied.current.version > recorded.version ? { ...recorded, ...replied.current } as typeof recorded : recorded;
  const treeNow = (): LayoutTree | null => latest.current.rootId && latest.current.nodes?.length ? { rootId: latest.current.rootId, nodes: latest.current.nodes as unknown as LayoutNode[] } : null;
  const remember = (result: { compositionId: string; version: number; rootId?: string; nodes?: unknown[] }) => { replied.current = { compositionId: result.compositionId, version: result.version, rootId: result.rootId, nodes: result.nodes }; latest.current = { ...latest.current, ...replied.current } as typeof recorded; };
  const newId = (kind: string) => `${kind}-${crypto.randomUUID().slice(0, 8)}`;
  const refusal = (error: unknown) => setLayoutProblem(error instanceof Error ? error.message : uiText("Rho couldn't apply that layout change."));
  async function writeLayout(next: LayoutTree | null) {
    if (!next) return false;
    setLayoutProblem('');
    try { remember(await client.call('composition.apply', { projectId: snapshot.project.id, compositionId: latest.current.compositionId, expectedVersion: latest.current.version, changeId: 'layout-' + crypto.randomUUID(), operations: [{ op: 'replace', rootId: next.rootId, nodes: next.nodes }] } as never, AbortSignal.timeout(30000)) as never); return true; }
    catch (error) { refusal(error); return false; }
  }
  async function undoLayout() {
    setLayoutProblem('');
    try { remember(await client.call('composition.undo', { projectId: snapshot.project.id, compositionId: latest.current.compositionId, expectedVersion: latest.current.version, changeId: 'layout-undo-' + crypto.randomUUID() }, AbortSignal.timeout(30000)) as never); return true; }
    catch (error) { refusal(error); return false; }
  }
  // The recovery for a view this build cannot draw: the same binding in a view it can, as a
  // new tab beside it (or split side-by-side for linked scatter plots on wide stages).
  // A divider is written back once the person stops moving it.
  const resizing = useRef<ReturnType<typeof setTimeout>>(undefined);
  function resized(splitId: string, values: number[]) {
    setWeights(w => ({ version: layout.version, values: { ...(w.version === layout.version ? w.values : {}), [splitId]: values } }));
    clearTimeout(resizing.current);
    if (tree && allowed('composition.apply')) resizing.current = setTimeout(() => { const now = treeNow(); void writeLayout(now && resizeSplit(now, splitId, values)); }, 600);
  }
  useEffect(() => () => clearTimeout(resizing.current), []);
  return {
    own, setLayoutProblem, layoutProblem, allowed, tree, latest, treeNow, remember, newId, refusal,
    writeLayout, undoLayout, resized,
  };
}
