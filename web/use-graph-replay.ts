import { uiText } from './i18n/messages.js';
import type { AgentNow } from './agent-now.js';
import { useMemo, useState, useEffect, useRef, useCallback } from 'react';
import { type GraphUpdate } from '../src/graph-updates.js';
import { type GraphEvent, type GraphNode } from '../src/work-graph.js';
import { ancestors, shownAs } from '../src/work-layers.js';
import { targetOf } from './graph-text.js';
import { type Item } from '../src/layers-layout.js';
import { type TimelineMilestone, stepCaption } from './timeline.js';
import type { GraphData, GraphScene } from './use-graph-data.js';

export function useGraphReplay(data: GraphData, model: GraphScene, agentNow: AgentNow | null, target: ReturnType<typeof targetOf>) {
  const { marks, process, layers, mapNotes, updates } = data;
  const { open, setOpen, setShowQuiet, showQuiet, followReplay, cursor, setPlaying, setCursor, playing, speed, setSelected, touched, anchor } = model;
  // Replay: the graph as it stood at a moment of the work. Null is now.
  const [replayReaderHidden, setReplayReaderHidden] = useState(false);
  const [liveReaderHidden, setLiveReaderHidden] = useState(false);
  const preReplayOpenRef = useRef<Set<string> | null>(null);
  const lastReplayLineRef = useRef<string | null>(null);
  const [replayChoice, setReplayChoice] = useState<'pivots' | 'updates' | 'actions' | null>(null);
  const [jumpId, setJumpId] = useState<string | null>(null);
  const [jumpMilestoneId, setJumpMilestoneId] = useState<string | null>(null);

  const timelineMilestones = useMemo((): TimelineMilestone[] => {
    if (!mapNotes.visible) return [];
    const firstAt = process.events[0]?.at ?? marks[0]?.at ?? 0;
    const lastAt = process.events.at(-1)?.at ?? marks.at(-1)?.at ?? firstAt;
    const clampAt = (t: number) => (firstAt && lastAt ? Math.min(lastAt, Math.max(firstAt, t || lastAt)) : t);
    const out: TimelineMilestone[] = [];
    const seenIds = new Set<string>();
    for (const p of mapNotes.inquiry.pivots) {
      const tNode = layers.nodes.get(p.targetId);
      const rawAt = tNode?.end || tNode?.start || p.at || lastAt;
      out.push({
        id: p.inquiry.id,
        targetId: p.targetId,
        at: clampAt(rawAt),
        kind: p.inquiry.kind === 'anomaly' ? 'anomaly' : 'decision',
        kindLabel: p.inquiry.kind === 'anomaly' ? uiText("Discovery") : uiText("Decision"),
        title: p.inquiry.title,
        metrics: p.inquiry.metrics,
      });
      seenIds.add(p.inquiry.id);
    }
    const claimByInq = new Map<string, string>();
    for (const [cid, inq] of mapNotes.inquiry.byClaim.entries()) claimByInq.set(inq.id, cid);
    for (const n of mapNotes.web?.nodes ?? []) {
      if (n.kind !== 'finding' || seenIds.has(n.id)) continue;
      const cid = claimByInq.get(n.id);
      const claim = cid ? layers.claims.find(c => c.id === cid) : undefined;
      const srcWorkId = n.sources.find(s => layers.nodes.has(s));
      const targetId = claim?.id ?? srcWorkId;
      if (!targetId) continue;
      const fileTouchAt = n.files.reduce((mx, fp) => {
        const latest = layers.touches.filter(t => t.path === fp).reduce((m2, t) => Math.max(m2, t.at), 0);
        return Math.max(mx, latest);
      }, 0);
      const srcNode = srcWorkId ? layers.nodes.get(srcWorkId) : undefined;
      const rawAt = claim?.trace?.written?.at || claim?.substantiveAt || fileTouchAt || srcNode?.end || srcNode?.start || lastAt;
      out.push({
        id: n.id,
        targetId,
        at: clampAt(rawAt),
        kind: 'finding',
        kindLabel: uiText("Conclusion"),
        title: n.title,
        metrics: n.metrics,
      });
      seenIds.add(n.id);
    }
    return out.sort((a, b) => a.at - b.at);
  }, [mapNotes.visible, mapNotes.inquiry, mapNotes.web, layers, process.events, marks]);

  const hasUpdatesDefault = updates.length > 0 && updates.some(u => u.kind !== 'Question' && u.kind !== 'Reply');
  const effectiveReplayMode: 'pivots' | 'updates' | 'actions' = replayChoice === 'pivots' && timelineMilestones.length > 0
    ? 'pivots'
    : replayChoice === 'updates' && updates.length > 0
      ? 'updates'
      : replayChoice === 'actions'
        ? 'actions'
        : timelineMilestones.length > 0
          ? 'pivots'
          : hasUpdatesDefault
            ? 'updates'
            : 'actions';
  const usePivots = effectiveReplayMode === 'pivots' && timelineMilestones.length > 0;
  const useUpdates = effectiveReplayMode === 'updates' && updates.length > 0;
  const stops = useUpdates ? updates : process.events;
  const exactMilestoneIdx = cursor === null ? -1 : timelineMilestones.findIndex(m => m.id === jumpMilestoneId && m.at === cursor);
  const pivotReplayIdx = cursor === null
    ? timelineMilestones.length - 1
    : exactMilestoneIdx >= 0
      ? exactMilestoneIdx
      : timelineMilestones.findLastIndex(m => m.at <= cursor);
  const activePivotStop = (usePivots || exactMilestoneIdx >= 0) && pivotReplayIdx >= 0 && timelineMilestones[pivotReplayIdx]?.at === cursor
    ? timelineMilestones[pivotReplayIdx]!
    : null;
  const exact = cursor === null ? -1 : updates.findIndex(u => u.id === jumpId && u.at === cursor);
  const liveIndex = agentNow?.running ? updates.findLastIndex(u => layers.nodes.get(u.id)?.conversationId === agentNow.conversationId) : -1;
  const updateIndex = cursor === null ? (liveIndex >= 0 ? liveIndex : updates.length - 1) : exact >= 0 ? exact : updates.findLastIndex(u => u.at <= cursor);
  const update = updates[updateIndex];
  const stop = !activePivotStop && update && update.at === cursor && (useUpdates || exact >= 0) ? update : null;
  const updateTimes = useMemo(() => updates.map(u => u.at), [updates]);
  function jumpTo(u: GraphUpdate | null) {
    setPlaying(false); setSelected(null); setJumpMilestoneId(null); setJumpId(u?.id ?? null); setCursor(u?.at ?? null);
    if (u) setReplayReaderHidden(false);
    if (u && layers.nodes.get(u.line)?.quiet) setShowQuiet(true);
    touched.current = !!u;
  }
  function jumpToMilestone(m: TimelineMilestone | null) {
    setPlaying(false); setSelected(null); setJumpId(null); setJumpMilestoneId(m?.id ?? null); setCursor(m?.at ?? null);
    if (m) {
      setReplayReaderHidden(false);
      const claim = layers.claims.find(c => c.id === m.targetId);
      const lid = claim?.line ?? ancestors(layers, m.targetId).find(id => layers.nodes.get(id)?.level === 'line');
      if (lid && layers.nodes.get(lid)?.quiet) setShowQuiet(true);
    }
    touched.current = !!m;
  }
  const processNodes = useMemo(() => new Map(process.nodes.map(n => [n.id, n])), [process]);
  const eventWork = useCallback((e: GraphEvent) => { const id = 's:' + e.turn + ':' + e.key; return layers.nodes.has(id) ? id : layers.nodes.has('a:' + e.turn) ? 'a:' + e.turn : null; }, [layers]);
  const current = cursor === null ? null : [...process.events].reverse().find(e => e.at <= cursor) ?? null;

  // Map every event to its owning line so Replay can show live progress inside collapsed nodes too.
  const eventsByLine = useMemo(() => {
    const map = new Map<string, number[]>();
    for (const ev of process.events) {
      const w = eventWork(ev);
      if (!w) continue;
      const lid = ancestors(layers, w).find(id => layers.nodes.get(id)?.level === 'line');
      if (!lid) continue;
      const arr = map.get(lid);
      if (arr) arr.push(ev.at);
      else map.set(lid, [ev.at]);
    }
    return map;
  }, [process.events, eventWork, layers]);

  const replayInfo = useMemo(() => {
    if ((!current && !stop && !activePivotStop) || cursor === null) return null;
    const pivotClaim = activePivotStop ? layers.claims.find(c => c.id === activePivotStop.targetId) : undefined;
    const workId = activePivotStop
      ? (pivotClaim ? (pivotClaim.written ?? pivotClaim.line) : activePivotStop.targetId)
      : (stop?.id ?? eventWork(current!));
    const lineId = pivotClaim?.line ?? (workId ? ancestors(layers, workId).find(id => layers.nodes.get(id)?.level === 'line') ?? null : null);
    const activeItemId = activePivotStop
      ? (pivotClaim ? pivotClaim.id : (workId ? shownAs(layers, workId, open) : lineId))
      : (workId ? shownAs(layers, workId, open) : lineId);
    const touchedPath = activePivotStop || stop ? null : processNodes.get(current!.node)?.path ?? null;
    const isFailed = activePivotStop ? false : stop ? !!layers.nodes.get(stop.id)?.failed && stop.kind !== 'Question' : ['failed','rejected','unknown'].includes(current!.outcome ?? '');
    const caption = activePivotStop
      ? `${activePivotStop.kindLabel} · ${activePivotStop.title}`
      : stop ? stop.kind + ' · ' + stop.text.slice(0, 140) : stepCaption(current!, processNodes);
    const lineTimes = lineId ? eventsByLine.get(lineId) ?? [] : [];
    const lineDone = lineTimes.filter(t => t <= cursor).length;
    return {
      workId, lineId, activeItemId, touchedPath, isFailed, caption,
      inspectId: activePivotStop ? activePivotStop.targetId : workId,
      action: activePivotStop?.kindLabel ?? stop?.kind ?? current?.action ?? 'step',
      at: activePivotStop?.at ?? stop?.at ?? current!.at,
      lineDone, lineTotal: Math.max(1, lineTimes.length),
    };
  }, [current, cursor, eventWork, layers, open, processNodes, eventsByLine, stop, activePivotStop]);

  // A new stream snapshot should not keep postponing the playback timer.
  // Several messages can share a clock tick. Keep the record's order within it.
  const nextPivot = usePivots ? timelineMilestones[cursor === null ? 0 : pivotReplayIdx + 1] : undefined;
  const nextUpdate = useUpdates ? updates[cursor === null ? 0 : updateIndex + 1] : undefined;
  const nextAt = usePivots
    ? nextPivot?.at
    : useUpdates
      ? nextUpdate?.at
      : cursor === null ? stops[0]?.at : stops.find(e => e.at > cursor)?.at;
  const delay = usePivots
    ? 2800
    : useUpdates
      ? Math.min(7200, 2100 + (stop?.text.length ?? 0) * 20)
      : Math.min(820, Math.max(260, 15000 / Math.max(1, stops.length)));
  useEffect(() => {
    if (!playing) return;
    if (nextAt === undefined) { setPlaying(false); if (!useUpdates && !usePivots) setCursor(null); return; }
    const timer = setTimeout(() => {
      setJumpMilestoneId(nextPivot?.id ?? null);
      setJumpId(nextUpdate?.id ?? null);
      setCursor(nextAt);
    }, cursor === null ? 0 : (delay + (replayInfo?.isFailed ? 520 : 0)) / speed);
    return () => clearTimeout(timer);
  }, [playing, cursor, nextAt, nextPivot?.id, nextUpdate?.id, delay, usePivots, useUpdates, speed, replayInfo?.isFailed]);

  // Save pre-replay open state on enter; cleanly restore it when exiting Replay back to Now.
  useEffect(() => {
    if (cursor !== null) {
      setReplayReaderHidden(false);
      if (preReplayOpenRef.current === null) preReplayOpenRef.current = new Set(open);
    } else if (preReplayOpenRef.current !== null) {
      const restore = preReplayOpenRef.current;
      preReplayOpenRef.current = null;
      lastReplayLineRef.current = null;
      setReplayReaderHidden(false);
      setOpen(restore);
    }
  }, [cursor !== null]);
  useEffect(() => { setLiveReaderHidden(false); }, [!!agentNow?.running]);

  const replayTarget = useMemo(
    () => (cursor !== null && !stop && replayInfo?.inspectId ? targetOf(layers, replayInfo.inspectId, mapNotes.inquiry) : null),
    [cursor, stop, replayInfo?.inspectId, layers, mapNotes.inquiry],
  );
  const liveUpdate = cursor === null && !!agentNow?.running && !!update && !!layers.nodes.get('a:' + update.turn)?.running ? update : null;
  const showReplayUpdate = !target && cursor !== null && !!stop && !replayReaderHidden;
  const showReplayStep = !target && cursor !== null && !stop && !!replayTarget && !replayReaderHidden;
  const showLiveUpdate = !target && cursor === null && !!liveUpdate && !liveReaderHidden;
  const inspectorOpen = !!target || showReplayUpdate || showReplayStep || showLiveUpdate;
  const actionKindLabel = (action: string | undefined): string | null => {
    if (!action) return null;
    if (action === 'ask') return uiText("Question");
    if (action === 'answer' || action === 'say') return uiText("Reply");
    if (action === 'read') return uiText("Read");
    if (action === 'edit') return uiText("Edit");
    if (action === 'write') return uiText("Write");
    if (action === 'run' || action === 'execute') return uiText("Run");
    if (action === 'changed') return uiText("File changed");
    if (action === 'capture') return uiText("Snapshot");
    return action.charAt(0).toUpperCase() + action.slice(1);
  };
  const allTimelineTimes = useMemo(() => [...process.events.map(e => e.at), ...marks.map(m => m.at)], [process.events, marks]);
  const replayKindLabel = activePivotStop?.kindLabel ?? stop?.kind ?? actionKindLabel(current?.action);
  const replayCounterLabel = cursor === null ? ''
    : activePivotStop && usePivots ? `${pivotReplayIdx + 1} / ${timelineMilestones.length}`
    : stop && useUpdates ? `${updateIndex + 1} / ${updates.length}`
    : `${allTimelineTimes.filter(at => at <= cursor).length} / ${allTimelineTimes.length}`;

  // When Follow Steps is ON during Replay, auto-open the active Line/Activity so the person watches
  // each real step & edge fire in place instead of staring at frozen collapsed cards.
  useEffect(() => {
    if (cursor === null || !followReplay || !replayInfo?.workId || !replayInfo.lineId) return;
    const lineNode = layers.nodes.get(replayInfo.lineId);
    if (lineNode?.quiet && !lineNode.running && !showQuiet) setShowQuiet(true);
    const needed = ancestors(layers, replayInfo.workId).filter(id => {
      const lv = layers.nodes.get(id)?.level;
      return lv === 'line' || lv === 'talk' || lv === 'ask' || lv === 'activity';
    });
    const nextKey = needed.join('|');
    const curKey = [...open].filter(id => needed.includes(id)).join('|');
    const otherOpen = [...open].some(id => layers.nodes.get(id)?.level === 'line' && id !== replayInfo.lineId);
    if (nextKey !== curKey || otherOpen) {
      anchor.current = null;
      setOpen(new Set(needed));
    }
  }, [cursor, followReplay, replayInfo?.workId, replayInfo?.lineId, showQuiet, layers]);

  const stepReplay = (dir: -1 | 1) => {
    if (usePivots) {
      if (cursor === null && dir === 1) return;
      const prev = activePivotStop ? pivotReplayIdx - 1 : pivotReplayIdx;
      const index = cursor === null ? timelineMilestones.length - 1 : dir === 1 ? pivotReplayIdx + 1 : prev;
      if (index >= 0 && index < timelineMilestones.length) jumpToMilestone(timelineMilestones[index]!);
      else if (dir === 1 && index >= timelineMilestones.length) jumpToMilestone(null);
      return;
    }
    if (useUpdates) {
      if (cursor === null && dir === 1) return;
      const prev = update && cursor !== null && update.at < cursor ? updateIndex : updateIndex - 1;
      const index = cursor === null ? (liveUpdate ? updateIndex - 1 : updates.length - 1) : dir === 1 ? updateIndex + 1 : prev;
      if (index >= 0) jumpTo(updates[index] ?? null);
      return;
    }
    setPlaying(false);
    setSelected(null); setJumpId(null); setJumpMilestoneId(null);
    const events = stops;
    if (!events.length) return;
    if (dir === -1) {
      touched.current = true;
      if (cursor === null) { setCursor(events[events.length - 1]!.at); return; }
      const prev = [...events].reverse().find(e => e.at < cursor);
      if (prev) setCursor(prev.at);
    } else {
      if (cursor === null) return;
      const next = events.find(e => e.at > cursor);
      if (!next) touched.current = false;
      setCursor(next ? next.at : null);
    }
  };

  const firstTouch = useMemo(() => { const at = new Map<string, number>(); for (const t of layers.touches) at.set(t.path, Math.min(at.get(t.path) ?? Infinity, t.at)); return at; }, [layers]);
  const later = (item: Item) => {
    if (cursor === null) return false;
    if (replayInfo?.activeItemId === item.id || replayInfo?.lineId === item.id) return false;
    if (replayInfo?.workId && ancestors(layers, replayInfo.workId).includes(item.ref)) return false;
    if (replayInfo?.touchedPath && replayInfo.lineId === item.line && (item.ref === replayInfo.touchedPath || item.paths?.includes(replayInfo.touchedPath))) return false;
    return item.kind === 'bundle' ? Math.min(...item.paths!.map(p => firstTouch.get(p) ?? 0)) > cursor : item.kind === 'file' ? (firstTouch.get(item.ref) ?? 0) > cursor : item.kind === 'claim' ? (layers.claims.find(c => c.id === item.ref)?.trace?.written?.at ?? 0) > cursor : (layers.nodes.get(item.ref)?.start ?? 0) > cursor;
  };

  // Where the Agent is: the step of the record it is on, drawn on the deepest node open for it.
  const workOf = (node: GraphNode | undefined, turn?: string) => {
    if (!node) return null;
    if (node.kind === 'question') return 'a:' + node.turn;
    const mine = [...node.events].reverse().filter(e => !turn || e.turn === turn);
    const event = mine.find(e => e.action === 'read' || e.action === 'edit' || e.action === 'write' || e.action === 'run') ?? mine[0] ?? node.events.at(-1);
    return event ? eventWork(event) : null;
  };
  const liveTurn = process.turns.find(t => t.running)?.id;
  const live = cursor === null && agentNow?.running && process.live ? { ...process.live, work: workOf(processNodes.get(process.live.node), liveTurn) } : null;
  const liveItem = live?.work ? shownAs(layers, live.work, open) : null;
  const waiting = process.nodes.find(n => n.waiting);
  const waitingWork = waiting ? workOf(waiting, liveTurn) : null;
  return {
    setReplayReaderHidden, setLiveReaderHidden, lastReplayLineRef, setReplayChoice, setJumpId,
    setJumpMilestoneId, timelineMilestones, effectiveReplayMode, pivotReplayIdx, activePivotStop, updateIndex,
    update, stop, updateTimes, jumpTo, jumpToMilestone, replayInfo, nextAt, replayTarget, liveUpdate,
    showReplayUpdate, showReplayStep, showLiveUpdate, inspectorOpen, replayKindLabel, replayCounterLabel,
    stepReplay, later, live, liveItem, waiting, waitingWork,
  };
}
