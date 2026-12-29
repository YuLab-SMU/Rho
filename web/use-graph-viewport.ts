import { uiText } from './i18n/messages.js';
import { useState, useEffect, useRef, useCallback, useLayoutEffect, type PointerEvent as ReactPointerEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { type WorkNode, ancestors, lineFiles, shownAs } from '../src/work-layers.js';
import { type View, zoomLimits, pageAt, frameReadable, readable, wholeAt } from './graph-text.js';
import { outputGroups } from '../src/layers-layout.js';
import type { GraphData, GraphScene } from './use-graph-data.js';
import type { useGraphReplay } from './use-graph-replay.js';
import type { WorkGraph } from './graph.js';

type Navigation = Pick<Parameters<typeof WorkGraph>[0], 'initialResource' | 'initialPath' | 'initialPathSeq' | 'following' | 'agentNow' | 'onStopFollowing'>;

export function useGraphViewport(data: GraphData, model: GraphScene, replay: ReturnType<typeof useGraphReplay>, navigation: Navigation) {
  const { initialResource, initialPath, initialPathSeq, following, agentNow, onStopFollowing } = navigation;
  const { loading, layers, lines, mapNotes } = data;
  const { stored, open, setOpen, setShowQuiet, showQuiet, followReplay, canvas, canvasWidth, cursor,
    selected, setSelected, scene, positions, items, touched, anchor } = model;
  const { lastReplayLineRef, stop, replayInfo, inspectorOpen, live, liveItem, liveUpdate, showLiveUpdate } = replay;
  // Pan and zoom: dragging the background or scrolling moves; pinching or ⌘/Ctrl-scrolling zooms.
  const [view, setView] = useState<View>({ x: 40, y: 40, k: 1 }), [gliding, setGliding] = useState(false);
  const viewNow = useRef(view); viewNow.current = view;
  const glide = (next: View) => { setGliding(true); setView(next); setTimeout(() => setGliding(false), 380); };
  const inspectorReserve = useCallback((boxWidth: number, openNow = inspectorOpen) => {
    if (!openNow || boxWidth < 860) return 0;
    const inspEl = canvas.current?.parentElement?.querySelector('.graph-inspector') as HTMLElement | null;
    const measured = inspEl ? Math.round(inspEl.getBoundingClientRect().width) : 0;
    const width = measured > 0 ? measured : (boxWidth >= 980 ? 480 : 380);
    return Math.min(width + 24, Math.round(boxWidth * 0.52));
  }, [inspectorOpen]);
  const fit = useCallback((animate = true) => {
    const box = canvas.current?.getBoundingClientRect();
    if (!box || !scene.width) return;
    // Leave generous top clearance (56px for focus/replay pills), bottom clearance (80px for Zoom/Legend),
    // and right clearance for the floating Inspector / live updates reader when open.
    const padX = 56, padTop = 56, padBottom = 80;
    const usableW = Math.max(260, box.width - inspectorReserve(box.width));
    const whole = Math.max(zoomLimits.min, Math.min(1, (usableW - padX) / scene.width, (box.height - padTop - padBottom) / scene.height));
    const across = Math.max(zoomLimits.min, Math.min(1, (usableW - padX) / scene.width));
    const next = whole < 0.48 && across >= pageAt
      ? { k: across, x: Math.max(24, (usableW - scene.width * across) / 2), y: padTop }
      : { k: whole, x: Math.max(24, (usableW - scene.width * whole) / 2), y: Math.max(padTop, padTop + (box.height - padTop - padBottom - scene.height * whole) / 2) };
    if (animate) glide(next); else setView(next);
  }, [scene, inspectorReserve]);
  // One thing brought into view: whole when it fits at a readable size, else from its top left.
  const bring = (id: string, animate = true) => {
    const p = items.get(id), box = canvas.current?.getBoundingClientRect();
    if (!p || !box) return;
    const isFrame = p.kind === 'frame';
    const minK = isFrame ? frameReadable : readable;
    const padX = isFrame ? 48 : 80, padTop = 56, padBottom = 84;
    const fitW = (box.width - padX) / p.width, fitH = (box.height - padTop - padBottom) / p.height;
    const k = isFrame
      ? Math.max(minK, Math.min(1, fitW, fitH))
      : Math.max(minK, Math.min(1, viewNow.current.k, fitW, fitH));
    const wide = p.width * k <= box.width - 36, tall = p.height * k <= box.height - padTop - padBottom;
    const next = {
      k,
      x: wide ? (box.width - p.width * k) / 2 - p.x * k : 24 - p.x * k,
      y: tall ? padTop + (box.height - padTop - padBottom - p.height * k) / 2 - p.y * k : padTop - p.y * k,
    };
    if (animate) glide(next); else setView(next);
  };
  // The page opens on the whole graph when that leaves it readable. A graph that is too tall for
  // that but fits across the page, or nearly, opens across it from the top instead, like a page:
  // its names can be read, and the rest is a scroll away. Only one too wide for that as well opens
  // small, as names. Until the person moves, opens or chooses something, sessions that are read
  // later bring it into view again.
  const shape = scene.items.filter(i => i.kind === 'line' || i.kind === 'frame').map(i => `${i.id}:${i.kind}`).join('|') + `@${Math.round(scene.width)}x${Math.round(scene.height)}`;
  useLayoutEffect(() => {
    if (touched.current || cursor !== null || !scene.items.length || loading) return;
    const box = canvas.current?.getBoundingClientRect();
    if (!box) return;
    const reserve = inspectorReserve(box.width);
    const readingPosition = reserve === 0 ? positions.get(uiText("Work")) : undefined;
    if (readingPosition) { setView(readingPosition); return; }
    const padX = 56, padTop = 56, padBottom = 80;
    const usableW = Math.max(260, box.width - reserve);
    const whole = Math.min(1, (usableW - padX) / scene.width, (box.height - padTop - padBottom) / scene.height);
    const across = Math.min(1, (usableW - padX) / scene.width);
    // A live reader can leave only a fraction of the canvas. Keep the current
    // work readable here until the first manual choice, pan or zoom.
    if (reserve && showLiveUpdate && liveUpdate && across < readable) {
      const work = items.get(shownAs(layers, liveUpdate.id, open)) ?? items.get(liveUpdate.line);
      if (work) {
        const k = Math.max(readable, Math.min(1, (usableW - padX) / work.width));
        setView({ k, x: usableW / 2 - (work.x + work.width / 2) * k, y: box.height / 2 - (work.y + work.height / 2) * k });
        return;
      }
    }
    if (whole < 0.85 && across >= pageAt) { setView({ k: across, x: Math.max(24, (usableW - scene.width * across) / 2), y: padTop }); return; }
    if (whole >= wholeAt) fit(false); else { const k = Math.max(wholeAt, Math.min(1, (usableW - padX) / scene.width)); setView({ k, x: Math.max(24, (usableW - scene.width * k) / 2), y: padTop }); }
  }, [shape, loading, canvasWidth, inspectorOpen, inspectorReserve, fit, showLiveUpdate, liveUpdate?.id]);
  // What is chosen stays on screen when its details float as a compact top-right HUD card over the canvas.
  useEffect(() => {
    if (!selected) return;
    touched.current = true;
    const p = items.get(selected), box = canvas.current?.getBoundingClientRect(), v = viewNow.current;
    if (!p || !box || seeking) return;
    const left = p.x * v.k + v.x, top = p.y * v.k + v.y, w = p.width * v.k, h = p.height * v.k;
    const inspEl = canvas.current?.parentElement?.querySelector('.graph-inspector') as HTMLElement | null;
    const inspWidth = inspEl ? Math.round(inspEl.getBoundingClientRect().width) : (box.width >= 980 ? 480 : 380);
    const inHudVerticalZone = top < Math.min(720, box.height * 0.84);
    const rightLimit = box.width >= 760 && inHudVerticalZone ? Math.max(240, box.width - inspWidth - 28) : box.width - 24;
    const dx = w > rightLimit - 24 || left < 24 ? 24 - left : left + w > rightLimit ? rightLimit - left - w : 0;
    const dy = h > box.height - 96 || top < 64 ? 64 - top : top + h > box.height - 32 ? box.height - 32 - top - h : 0;
    if ((dx || dy) && (p.kind !== 'frame' || left > box.width - 80 || top > box.height - 80)) glide({ ...v, x: v.x + dx, y: v.y + dy });
  }, [selected]);
  // Opening or closing a node keeps it where it was on screen; a line just opened comes into view.
  useLayoutEffect(() => {
    const kept = anchor.current, p = kept && items.get(kept.id);
    anchor.current = null;
    if (!kept || !p) return;
    if (kept.bring) { bring(kept.id); return; }
    const v = viewNow.current;
    setView({ ...v, x: kept.x - p.x * v.k, y: kept.y - p.y * v.k });
  }, [scene]);
  function toggle(id: string, wanted?: boolean) {
    const p = items.get(id), v = viewNow.current, opening = wanted ?? !open.has(id);
    if (opening === open.has(id)) return;
    stored.current = true; touched.current = true;
    const node = layers.nodes.get(id);
    if (p) anchor.current = { id, x: p.x * v.k + v.x, y: p.y * v.k + v.y, bring: opening && node?.level === 'line' };
    setOpen(prev => {
      const next = new Set(prev);
      if (opening) {
        next.add(id);
        // Opening a multi-conversation line with up to 4 talks expands its talk headers immediately so messages are visible in one click.
        if (node?.level === 'line' && node.children.length <= 4) {
          for (const cid of node.children) if (layers.nodes.get(cid)?.level === 'talk') next.add(cid);
        }
      } else {
        next.delete(id);
      }
      return next;
    });
  }
  // Shows a node however deep it is: everything above it opens, and it is chosen and brought into view.
  const [seeking, setSeeking] = useState<string | null>(null);
  function reveal(id: string) {
    if (id.startsWith('t:') && !layers.nodes.has(id)) { touched.current = true; setSelected(id); return; }
    const claim = layers.claims.find(c => c.id === id), cut = id.indexOf('|');
    const above = claim ? [claim.line] : layers.nodes.has(id) ? ancestors(layers, id).slice(1).filter(a => a !== layers.root) : cut > 0 ? [id.slice(0, cut)] : [];
    const targetLineId = above.find(a => layers.nodes.get(a)?.level === 'line') ?? (layers.nodes.get(id)?.level === 'line' ? id : undefined);
    if (targetLineId && layers.nodes.get(targetLineId)?.quiet) setShowQuiet(true);
    if (cut > 0 && targetLineId && !claim && !layers.nodes.has(id)) {
      const path = id.slice(cut + 1);
      const groups = outputGroups(layers, targetLineId, lineFiles(layers, targetLineId).made.map(f => f.path));
      for (const [group, paths] of groups) if (paths.includes(path)) above.push(group);
    }
    stored.current = true; touched.current = true;
    setOpen(prev => new Set([...prev, ...above]));
    setSelected(id); setSeeking(id);
  }
  useEffect(() => {
    if (!seeking || !items.has(seeking)) return;
    const p = items.get(seeking)!, box = canvas.current?.getBoundingClientRect();
    if (box) {
      const free = Math.max(260, box.width - inspectorReserve(box.width, true));
      const k = Math.max(viewNow.current.k, readable);
      glide({ k, x: free / 2 - (p.x + p.width / 2) * k, y: box.height / 2 - (p.y + p.height / 2) * k });
    }
    setSeeking(null);
  }, [seeking, items, inspectorReserve]);

  // Spotlight Replay camera: smoothly track the executing line or step so the person never loses visual focus.
  useEffect(() => {
    if (cursor === null || !replayInfo) return;
    const focusId = (followReplay && replayInfo.activeItemId && items.has(replayInfo.activeItemId))
      ? replayInfo.activeItemId
      : (replayInfo.lineId && items.has(replayInfo.lineId) ? replayInfo.lineId : null);
    if (!focusId) return;
    const p = items.get(focusId), lineItem = replayInfo.lineId ? items.get(replayInfo.lineId) : undefined;
    const box = canvas.current?.getBoundingClientRect();
    if (!p || !box) return;
    // Wait until auto-open promotes the line into a frame before locking lastReplayLineRef so bring() frames all 4 columns cleanly.
    const lineNode = replayInfo.lineId ? layers.nodes.get(replayInfo.lineId) : undefined;
    if (followReplay && lineNode && (!lineNode.quiet || lineNode.running || showQuiet) && lineItem?.kind !== 'frame') return;
    const lineChanged = lastReplayLineRef.current !== replayInfo.lineId;
    lastReplayLineRef.current = replayInfo.lineId;
    if (followReplay && !stop && lineChanged && lineItem?.kind === 'frame') {
      bring(lineItem.id, true);
      return;
    }
    const v = viewNow.current;
    // A previous file fan-out may have fitted dozens of rows into the
    // viewport. Keep the current message readable when it folds back up.
    const targetK = followReplay ? Math.max(v.k, stop ? 0.9 : frameReadable) : Math.max(v.k, 0.72);
    const left = p.x * v.k + v.x, top = p.y * v.k + v.y, w = p.width * v.k, h = p.height * v.k;
    const freeW = Math.max(260, box.width - inspectorReserve(box.width));
    const padX = Math.min(96, freeW * 0.16), padY = Math.min(84, box.height * 0.18);
    if (targetK > v.k || lineChanged || left < padX || top < padY || left + w > freeW - padX || top + h > box.height - padY) {
      glide({
        k: targetK,
        x: freeW / 2 - (p.x + p.width / 2) * targetK,
        y: box.height / 2 - (p.y + p.height / 2) * targetK,
      });
    }
  }, [cursor, followReplay, replayInfo?.activeItemId, replayInfo?.lineId, showQuiet, scene, stop?.id, inspectorOpen]);
  // Every node under one opens: its complete record, step by step.
  function openAll(id: string) {
    const all: string[] = [];
    const walk = (node?: WorkNode) => { if (!node || node.level === 'step') return; all.push(node.id); node.children.forEach(child => walk(layers.nodes.get(child))); };
    walk(layers.nodes.get(id));
    stored.current = true; anchor.current = null;
    setOpen(prev => new Set([...prev, ...ancestors(layers, id).filter(a => a !== layers.root), ...all]));
  }
  useEffect(() => { if (initialResource) { const hit = [...layers.artifacts.values()].find(a => a.nodes.some(n => (n.versions ?? (n.resource ? [{ resource: n.resource }] : [])).some(v => v.resource.id === initialResource.id && v.resource.version === initialResource.version))); const line = hit && lines.find(l => lineFiles(layers, l.id).made.some(f => f.path === hit.path)); if (hit && line) reveal(line.id + '|' + hit.path); } }, [initialResource?.id, initialResource?.version, layers.artifacts.size]);
  useEffect(() => {
    if (!initialPath || !lines.length) return;
    const madeLine = lines.find(l => lineFiles(layers, l.id).made.some(f => f.path === initialPath));
    const touchedLine = !madeLine ? lines.find(l => layers.touches.some(t => t.path === initialPath && ancestors(layers, t.work).includes(l.id))) : undefined;
    const claimedLine = !madeLine && !touchedLine ? lines.find(l => layers.claims.some(c => c.line === l.id && c.paths.includes(initialPath))) : undefined;
    const targetLine = madeLine ?? touchedLine ?? claimedLine ?? lines[0];
    if (targetLine) {
      reveal(targetLine.id + '|' + initialPath);
    }
  }, [initialPath, initialPathSeq, lines.length, layers.artifacts.size]);
  // Following keeps the Agent in view: its line and message open, and the node it is on stays on screen.
  useEffect(() => {
    // A note is about the selected work. Keep its anchor in sight while the side Agent answers.
    if (!following || !live?.work || cursor !== null) return;
    if (selected && agentNow?.conversationId && mapNotes.entries.get(selected)?.draft?.conversation === agentNow.conversationId) return;
    const above = ancestors(layers, live.work).filter(id => { const level = layers.nodes.get(id)!.level; return level === 'line' || level === 'talk' || level === 'ask'; });
    if (above.some(id => !open.has(id))) { setOpen(prev => new Set([...prev, ...above])); return; }
    const p = liveItem && items.get(liveItem), box = canvas.current?.getBoundingClientRect(), v = viewNow.current;
    if (!p || !box) return;
    const left = p.x * v.k + v.x, top = p.y * v.k + v.y;
    if (left < 24 || top < 64 || left + p.width * v.k > box.width - 24 || top + p.height * v.k > box.height - 24) glide({ ...v, x: box.width / 2 - (p.x + p.width / 2) * v.k, y: box.height / 2 - (p.y + p.height / 2) * v.k });
  }, [following, live?.work, liveItem, scene, selected, mapNotes.entries, agentNow?.conversationId]);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    function wheel(event: WheelEvent) {
      event.preventDefault(); touched.current = true; moved();
      const v = viewNow.current;
      if (event.ctrlKey || event.metaKey) {
        const box = element!.getBoundingClientRect(), px = event.clientX - box.left, py = event.clientY - box.top;
        const k = Math.min(zoomLimits.max, Math.max(zoomLimits.min, v.k * Math.exp(-event.deltaY * 0.01)));
        setView({ k, x: px - (px - v.x) * k / v.k, y: py - (py - v.y) * k / v.k });
      } else setView({ ...v, x: v.x - event.deltaX, y: v.y - event.deltaY });
      if (following) onStopFollowing();
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [following]);
  const [keyOpen, setKeyOpen] = useState(false);
  const [agentLensOpen, setAgentLensOpen] = useState(false);
  // Each move the person makes; the map comes up for those, not for moves the page makes itself.
  const [moves, setMoves] = useState(0), moved = () => setMoves(n => n + 1);
  const dragged = useRef(false);
  function pan(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || (event.target as HTMLElement).closest('.graph-node, .graph-note-label, .lg-frame-head, .graph-nav, .graph-overlay, .graph-legend')) return;
    const start = { x: event.clientX, y: event.clientY, view: viewNow.current }, element = event.currentTarget; touched.current = true;
    element.setPointerCapture(event.pointerId); dragged.current = false;
    const move = (e: PointerEvent) => {
      if (Math.abs(e.clientX - start.x) + Math.abs(e.clientY - start.y) > 3) { dragged.current = true; element.dataset.panning = ''; moved(); }
      setView({ ...start.view, x: start.view.x + e.clientX - start.x, y: start.view.y + e.clientY - start.y });
    };
    const stop = () => {
      element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', stop); element.removeEventListener('pointercancel', stop); delete element.dataset.panning;
      if (!dragged.current) setSelected(null); else if (following) onStopFollowing();
    };
    element.addEventListener('pointermove', move); element.addEventListener('pointerup', stop); element.addEventListener('pointercancel', stop);
  }
  const zoomBy = (factor: number) => {
    touched.current = true; moved();
    const box = canvas.current?.getBoundingClientRect(), v = viewNow.current;
    if (!box) return;
    const k = Math.min(zoomLimits.max, Math.max(zoomLimits.min, v.k * factor)), px = box.width / 2, py = box.height / 2;
    glide({ k, x: px - (px - v.x) * k / v.k, y: py - (py - v.y) * k / v.k });
  };
  // Keys: right opens the node in focus and left closes it, or goes to what holds it; up and down
  // move along its column.
  function keys(event: ReactKeyboardEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest('input, textarea, select')) return;
    const from = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-node]')?.dataset.node;
    if (event.key === 'Escape') { if (selected) { event.preventDefault(); setSelected(null); } return; }
    if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomBy(1.2); return; }
    if (event.key === '-') { event.preventDefault(); zoomBy(1 / 1.2); return; }
    if (event.key === '0') { event.preventDefault(); fit(); return; }
    const here = from ? items.get(from) : undefined;
    if (!here || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const node = layers.nodes.get(here.ref), focusOn = (id?: string) => { if (id) canvas.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"] button, button[data-node="${CSS.escape(id)}"]`)?.focus(); };
    if (event.key === 'ArrowRight' && node?.children.length && node.level !== 'activity' ? !open.has(node.id) : event.key === 'ArrowRight' && node?.level === 'activity' && !open.has(node.id)) { toggle(here.id, true); return; }
    if (event.key === 'ArrowLeft' && node) { if (open.has(node.id)) toggle(here.id, false); else focusOn(node.parent && items.has(node.parent) ? node.parent : undefined); return; }
    const column = scene.items.filter(i => i.kind !== 'label' && i.kind !== 'frame' && Math.abs(i.x - here.x) < 40 && i.line === here.line).sort((a, b) => a.y - b.y);
    focusOn(column[column.indexOf(here) + (event.key === 'ArrowDown' ? 1 : -1)]?.id);
  }
  return {
    view, setView, gliding, viewNow, glide, fit, toggle, reveal, openAll, keyOpen, setKeyOpen, agentLensOpen,
    setAgentLensOpen, moves, pan, zoomBy, keys,
  };
}
