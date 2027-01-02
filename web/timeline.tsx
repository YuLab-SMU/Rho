import { uiLocale, uiText } from './i18n/messages.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { RollingNumber } from './ui/index.js';
import type { GraphEvent, GraphNode, WorkGraph as Graph } from '../src/work-graph.js';
import { personPrincipal } from '../src/terminal-work.js';
import { plainAsk } from '../src/asking.js';
import { markCaption, type EventMark, type Who } from '../src/timeline-events.js';
import { layoutTimeline, timelineSizes, type Piece, type PlacedBand, type TimelineMark, type TimelineTrack } from '../src/timeline-layout.js';
import { clock, failed, kindOfAction, span, timelineKinds, type TimelineKind } from './timeline-kinds.js';
import { BrandMark, brandOf } from './brand-marks.js';
import { Icon } from './icons.js';

// The work over time (src/timeline-layout.ts). Each conversation is a piece of the strip under
// its own name, and pieces that do not overlap share a row. A message is a band from when it was
// asked until its answer ended; the steps in it are columns, taller where more happened, in each
// kind's colour, with a dot under a column that holds a refused, failed or unknown step. Pauses
// fold to a gap and the axis says where each day begins. Pointing at a band names the message and
// the steps under the pointer; pressing it shows that message in the graph above. The ruler
// below moves the moment the graph is shown at, and Play runs through the work.

const outcomes: Record<string, string> = { get returned() { return uiText("Returned"); }, get requested() { return uiText("Running"); }, get failed() { return uiText("Failed"); }, get rejected() { return uiText("Refused"); }, get unknown() { return uiText("Outcome unknown"); } };
const markEnds: Partial<Record<EventMark['outcome'], string>> = { get failed() { return uiText("Failed"); }, get stopped() { return uiText("Stopped"); }, get unknown() { return uiText("Outcome unknown"); } };
const plural = (n: number, one: Parameters<typeof uiText>[0], many = one + 's') =>
  n.toLocaleString(uiLocale()) + ' ' + (uiLocale() === 'zh-CN' || n === 1 ? uiText(one) : many);
const day = (at: number, year = false) => new Date(at).toLocaleDateString(uiLocale(), { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) });
// A title as a person would say it: the markup a pasted passage arrives in is not part of it.
export const plainTitle = (text: string) => plainAsk(text).replace(/\s+/g, ' ').trim() || uiText("A conversation");

// One recorded event in words.
export function stepCaption(event: GraphEvent, byId: Map<string, GraphNode>) {
  const node = byId.get(event.node);
  if (!node) return event.label;
  if (event.action === 'ask') return (uiText("Asked:") + " ") + node.title;
  if (event.action === 'answer') return event.label;
  if (event.action === 'changed') return node.title + ' · ' + event.label.charAt(0).toLowerCase() + event.label.slice(1);
  return event.label + ' ' + (node.kind === 'run' ? node.title : node.path ?? node.title);
}

// What the graph above has chosen, as the timeline shows it: the messages it stands for, and
// the stretch of time when it is one activity or step.
export interface TimelineChosen { turns: ReadonlySet<string>; span?: { start: number; end: number } | null }
export interface TimelinePick { turn?: string; conversation?: string }
type Block = TimelineMark & { event?: GraphEvent; mark?: EventMark };
interface Hover { piece: Piece; band: PlacedBand | null; column: number; x: number }

export interface TimelineMilestone {
  id: string;
  targetId: string;
  at: number;
  kind: 'anomaly' | 'decision' | 'finding' | 'open';
  kindLabel: string;
  title: string;
  metrics?: string[];
}

export interface TimelineReplayMode {
  mode: 'pivots' | 'updates' | 'actions';
  onMode: (mode: 'pivots' | 'updates' | 'actions') => void;
  hasPivots?: boolean;
  hasUpdates?: boolean;
  pivotIndex?: number;
  pivotCount?: number;
  onPivotStop?: boolean;
  onJumpPivot?: (index: number) => void;
  updateIndex: number;
  updateCount: number;
  updateTimes: number[];
  onUpdateStop: boolean;
  onJumpUpdate?: (index: number) => void;
}

const sizes = { row: 36, name: 15, barTop: 17, bar: 14, axis: 24, zoom: 48, flags: 24 };

export function Timeline({ graph, marks = [], milestones = [], selectedMilestoneId = null, onSelectMilestone, headline = null, cursor, playing, running, speed, onSpeed, onCursor, onPlay, compact = false, chosen = null, onPick, collapsed = false, onToggleCollapsed, followSteps = true, onToggleFollowSteps, onStep, currentCaption, currentKind, currentFailed = false, replayMode, readerOpen, onToggleReader, liveReader }: {
  graph: Graph; marks?: EventMark[]; milestones?: TimelineMilestone[]; selectedMilestoneId?: string | null; onSelectMilestone?: (milestone: TimelineMilestone) => void; headline?: string | null;
  cursor: number | null; playing: boolean; running: boolean; speed: number; onSpeed: (speed: number) => void; onCursor: (at: number | null) => void; onPlay: () => void;
  compact?: boolean; chosen?: TimelineChosen | null; onPick?: (pick: TimelinePick) => void;
  collapsed?: boolean; onToggleCollapsed?: () => void; followSteps?: boolean; onToggleFollowSteps?: () => void; onStep?: (dir: -1 | 1) => void; currentCaption?: string; currentKind?: string | null; currentFailed?: boolean;
  replayMode?: TimelineReplayMode; readerOpen?: boolean; onToggleReader?: () => void; liveReader?: { open: boolean; onToggle: () => void } | null;
}) {
  const scroller = useRef<HTMLDivElement>(null), [width, setWidth] = useState(600), [zoom, setZoom] = useState(1);
  const [hover, setHover] = useState<Hover | null>(null), [only, setOnly] = useState<TimelineKind | 'failed' | null>(null);
  // Drawn wider than the page, the ruler keeps the day at its left edge in view.
  const [pinned, setPinned] = useState('');
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element); setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  // Advance live bands locally. A wall-clock tick carries no new file or tool evidence.
  const live = !collapsed && running && graph.turns.some(t => t.running);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1000);
    return () => clearInterval(timer);
  }, [live]);
  const liveAt = live ? now : 0;
  // One track per conversation, and one for each other doer the plugins name (the person's cells
  // and commands, a connected Agent's): its messages, or its events when it has none.
  const tracks = useMemo((): TimelineTrack[] => {
    const out = new Map<string, TimelineTrack>();
    for (const t of [...graph.turns].sort((a, b) => a.start - b.start)) {
      const who: Who = t.person || t.terminal && t.conversationId === 'terminal:' + personPrincipal ? 'person' : 'conversation';
      const track = out.get(t.conversationId) ?? { id: t.conversationId, title: plainTitle(t.title), agent: t.agent, who, bands: [] };
      track.bands.push({ id: t.id, start: t.start, end: t.running ? Math.max(t.end, liveAt) : t.end, running: t.running, message: !t.terminal && !t.person });
      out.set(t.conversationId, track);
    }
    for (const m of marks) {
      const track = out.get(m.lane) ?? { id: m.lane, title: plainTitle(m.laneTitle), agent: m.agent ?? '', who: m.who, bands: [] };
      track.bands.push({ id: m.key, start: m.at, end: m.end, running: m.outcome === 'running' });
      out.set(m.lane, track);
    }
    return [...out.values()];
  }, [graph.turns, marks, liveAt]);
  // Every step, oldest first: the conversations' and the plugins'.
  const blocks = useMemo((): Block[] => {
    const trackOf = new Map(graph.turns.map(t => [t.id, t.conversationId]));
    return [...graph.events.map(e => ({ key: e.key, at: e.at, track: trackOf.get(e.turn) ?? '', kind: kindOfAction(e.action) as string, failed: failed(e), event: e })),
      ...marks.map(m => ({ key: m.key, at: m.at, track: m.lane, kind: kindOfAction(m.action) as string, failed: m.failed, mark: m }))].sort((a, b) => a.at - b.at);
  }, [graph.events, graph.turns, marks]);

  // Names are measured as they are drawn, so a row holds exactly the pieces that fit.
  const measure = useMemo(() => {
    const context = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d'), known = new Map<string, number>();
    if (context) context.font = '500 12px ' + getComputedStyle(document.body).fontFamily;
    return (text: string) => { let w = known.get(text); if (w === undefined) { w = context ? context.measureText(text).width + 2 : text.length * 7; known.set(text, w); } return w; };
  }, []);
  // Whose conversation each is, by its Agent's mark, when they are not all one Agent's.
  const mixed = useMemo(() => new Set(tracks.filter(t => t.who === 'conversation').map(t => t.agent)).size > 1, [tracks]);
  const marked = (track: TimelineTrack) => track.who !== 'conversation' || (mixed && !!brandOf(track.agent));
  const inner = Math.max(120, Math.round(width * zoom));
  const layout = useMemo(() => layoutTimeline({ tracks, marks: blocks, width: inner, measure: track => measure(track.title) + (marked(track) ? 18 : 0), rows: compact ? 3 : timelineSizes.rows }), [tracks, blocks, inner, measure, compact, mixed]);
  const { scale, pieces } = layout, rows = Math.max(1, layout.rows), height = rows * sizes.row;
  // Drawn wider, the pieces may need fewer rows; the strip keeps the height it had.
  const held = useRef(0), fit = Math.min(rows, compact ? 3 : timelineSizes.rows);
  if (zoom === 1) held.current = fit;
  const shownRows = Math.max(fit, held.current);

  // Zooming keeps the moment under the pointer where it is.
  const anchor = useRef<{ at: number; offset: number } | null>(null);
  const pin = () => { const element = scroller.current, text = element && zoom > 1 && scale.stretches.length ? day(scale.fromX(element.scrollLeft + 1)) : ''; if (text !== pinned) setPinned(text); };
  useLayoutEffect(() => { const kept = anchor.current, element = scroller.current; anchor.current = null; if (kept && element) element.scrollLeft = scale.toX(kept.at) - kept.offset; pin(); }, [layout]);
  const zoomTo = (next: number, at?: { at: number; offset: number }) => {
    const element = scroller.current, k = Math.min(sizes.zoom, Math.max(1, next));
    if (!element || k === zoom) return;
    anchor.current = at ?? { at: scale.fromX(element.scrollLeft + element.clientWidth / 2), offset: element.clientWidth / 2 };
    setHover(null); setZoom(k);
  };
  const zoomNow = useRef({ zoom, scale }); zoomNow.current = { zoom, scale };
  useEffect(() => {
    const element = scroller.current;
    if (!element || compact) return;
    function wheel(event: WheelEvent) {
      const { zoom: k, scale: s } = zoomNow.current;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const offset = event.clientX - element!.getBoundingClientRect().left, next = Math.min(sizes.zoom, Math.max(1, k * Math.exp(-event.deltaY * 0.01)));
        if (next !== k) { anchor.current = { at: s.fromX(element!.scrollLeft + offset), offset }; setHover(null); setZoom(next); }
      // A wheel that only turns one way still moves along the time when the rows all fit.
      } else if (k > 1 && Math.abs(event.deltaY) > Math.abs(event.deltaX) && element!.scrollHeight <= element!.clientHeight + 1) { event.preventDefault(); element!.scrollLeft += event.deltaY; }
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [compact]);
  const zoomPiece = (piece: Piece) => zoomTo(zoom * Math.max(1, (width - 96) / Math.max(24, piece.width)), { at: piece.bands[0]!.start, offset: 40 });

  // The steps as columns, one path for each kind, and the dots under columns with a failed step.
  const drawn = useMemo(() => {
    const paths = new Map<string, string>(), peak = Math.log(1 + Math.max(1, layout.peak)), w = timelineSizes.column - 1;
    let dots = '';
    for (const piece of pieces) {
      const top = piece.row * sizes.row + sizes.barTop, foot = top + sizes.bar;
      for (const column of piece.columns) {
        if (!column.total) continue;
        const tall = Math.min(sizes.bar, 4 + (sizes.bar - 4) * Math.log(1 + column.total) / peak);
        let y = foot;
        for (const [kind, n] of column.parts) { const h = tall * n / column.total; y -= h; paths.set(kind, (paths.get(kind) ?? '') + `M${column.x.toFixed(1)} ${y.toFixed(1)}h${w}v${h.toFixed(1)}h${-w}z`); }
        if (column.failed) dots += `M${(column.x + w / 2).toFixed(1)} ${foot + 2.5}h0`;
      }
    }
    return { paths: [...paths], dots };
  }, [layout]);

  // What is under the pointer: the piece in that row nearest it, the message it is in, and the column.
  function point(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.buttons) return;
    const box = event.currentTarget.getBoundingClientRect(), x = event.clientX - box.left, y = event.clientY - box.top, row = Math.floor(y / sizes.row);
    if (y >= height || y < 0) { setHover(null); return; }
    const reach = (p: Piece) => x < p.x ? p.x - x : x > p.x + p.width ? x - p.x - p.width : 0;
    const piece = pieces.filter(p => p.row === row).reduce<Piece | null>((best, p) => !best || reach(p) < reach(best) ? p : best, null);
    if (!piece || reach(piece) > 6) { setHover(null); return; }
    const off = (b: PlacedBand) => x < b.x ? b.x - x : x > b.x + b.width ? x - b.x - b.width : 0, band = piece.bands.reduce((best, b) => off(b) < off(best) ? b : best);
    const column = Math.min(piece.columns.length - 1, Math.max(0, Math.floor((x - piece.x) / timelineSizes.column)));
    if (hover?.piece.id !== piece.id || hover.band?.id !== band.id || hover.column !== column) setHover({ piece, band: off(band) <= 6 ? band : null, column, x: Math.min(piece.x + piece.width, Math.max(piece.x, x)) });
  }
  const press = () => { if (hover?.band?.message && onPick) onPick({ turn: hover.band.id }); };

  // The ruler: dragging or the arrow keys move the moment shown, to the nearest step when one is close.
  function scrub(event: ReactPointerEvent<HTMLDivElement>) {
    if (!blocks.length) return;
    const element = event.currentTarget, box = element.getBoundingClientRect();
    element.setPointerCapture(event.pointerId); setHover(null);
    const set = (clientX: number) => { const px = clientX - box.left, at = scale.fromX(px), nearest = blocks.reduce((best, b) => Math.abs(b.at - at) < Math.abs(best.at - at) ? b : best, blocks[0]!); onCursor(Math.abs(scale.toX(nearest.at) - px) < 8 ? nearest.at : at); };
    set(event.clientX);
    const move = (e: PointerEvent) => set(e.clientX);
    const stop = () => { element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', stop); element.removeEventListener('pointercancel', stop); };
    element.addEventListener('pointermove', move); element.addEventListener('pointerup', stop); element.addEventListener('pointercancel', stop);
  }
  const last = blocks.at(-1)?.at ?? 0, index = cursor === null ? blocks.length : blocks.filter(b => b.at <= cursor).length;
  function keys(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!blocks.length) return;
    const at = cursor ?? last;
    const step = event.key === 'ArrowRight' ? blocks.find(b => b.at > at)?.at ?? null : event.key === 'ArrowLeft' ? [...blocks].reverse().find(b => b.at < at)?.at ?? blocks[0]!.at : event.key === 'Home' ? blocks[0]!.at : event.key === 'End' ? null : undefined;
    if (step === undefined) return;
    event.preventDefault(); onCursor(step);
  }
  const head = cursor === null ? inner : scale.toX(cursor);
  // The moment shown and what is chosen above stay in view when the strip is drawn wider than the page.
  const chosenBand = useMemo(() => { if (!chosen?.turns.size) return null; for (const p of pieces) for (const b of p.bands) if (chosen.turns.has(b.id)) return b; return null; }, [chosen, layout]);
  useEffect(() => { const element = scroller.current; if (!element || zoom === 1 || cursor === null) return; if (head < element.scrollLeft + 24 || head > element.scrollLeft + element.clientWidth - 24) element.scrollLeft = head - element.clientWidth / 2; }, [head]);
  useEffect(() => { const element = scroller.current; if (!element || zoom === 1 || !chosenBand) return; if (chosenBand.x + chosenBand.width < element.scrollLeft + 24 || chosenBand.x > element.scrollLeft + element.clientWidth - 24) element.scrollLeft = chosenBand.x - 80; }, [chosenBand?.id]);
  const chosenSpan = chosen?.span && chosenBand ? (() => { const piece = pieces.find(p => p.bands.includes(chosenBand))!, x = scale.toX(chosen.span!.start); return { x, width: Math.max(3, scale.toX(chosen.span!.end) - x), top: piece.row * sizes.row + sizes.barTop + sizes.bar + 2 }; })() : null;

  const nodes = useMemo(() => new Map(graph.nodes.map(n => [n.id, n])), [graph.nodes]);
  const duration = graph.turns.reduce((sum, t) => sum + (t.running ? Math.max(t.end, liveAt) : t.end) - t.start, 0);
  const counts = timelineKinds.map(k => ({ ...k, count: blocks.filter(b => b.kind === k.key).length })).filter(k => k.count > 0 && (compact || (k.key !== 'ask' && k.key !== 'answer')));
  const answered = blocks.filter(b => b.kind === 'answer').length;
  const refused = blocks.filter(b => b.failed).length, conversations = tracks.filter(t => t.who === 'conversation' && t.bands.some(b => b.message)).length;
  const personTracks = new Set([...graph.turns.filter(t => t.person).map(t => t.conversationId), ...marks.filter(m => m.who === 'person').map(m => m.lane)]);
  const yours = blocks.filter(b => personTracks.has(b.track)).length;
  const asked = graph.turns.filter(t => !t.terminal && !t.person).length, steps = blocks.filter(b => b.kind !== 'ask' && b.kind !== 'answer').length;
  const summary = [conversations > 0 && asked ? plural(asked, 'message') + (answered < asked ? ', ' + answered + ' answered' : '') : '', conversations > 0 ? plural(steps, 'action') : '', graph.turns.length ? span(duration) + (" " + uiText("of work")) : '', yours ? uiText("{0} by you", yours) : ''].filter(Boolean).join(' · ');
  const years = scale.stretches.length > 0 && new Date(scale.stretches[0]!.start).getFullYear() !== new Date(scale.stretches.at(-1)!.end).getFullYear();

  // The tip: whose work, which message, when, any synthesized turning points in this span, and the steps under the pointer.
  const tip = hover && (() => {
    const { piece, band } = hover, column = piece.columns[hover.column], here = (column?.marks ?? []).map(i => blocks[i]!).filter(Boolean);
    const question = band?.message ? nodes.get('q:' + band.id)?.title : undefined, own = band ? blocks.filter(b => b.track === piece.track.id && b.at >= band.start && b.at <= band.end && b.kind !== 'ask' && b.kind !== 'answer') : [];
    const bad = own.filter(b => b.failed).length, from = band?.start ?? piece.bands[0]!.start, to = band?.end ?? piece.bands.at(-1)!.end;
    const bandMilestones = milestones.filter(m => m.at >= from - 1000 && m.at <= to + 1000);
    const when = day(from) + ' ' + clock(from) + (to - from >= 60000 ? ' – ' + (new Date(from).toDateString() === new Date(to).toDateString() ? '' : day(to) + ' ') + clock(to) + ' · ' + span(to - from) : '');
    // Above the row it names, over the page when the row is the first: it is not cut by the strip.
    const flagOffset = !compact && milestones.length > 0 ? sizes.flags : 0;
    const view = scroller.current;
    if (!view) return null;
    const left = view.offsetLeft + Math.min(Math.max(hover.x - view.scrollLeft, Math.min(150, view.clientWidth / 2)), Math.max(view.clientWidth - 150, view.clientWidth / 2));
    return <div className={'tl-tip' + (piece.row === 0 && flagOffset === 0 ? ' below' : '')} style={{ left, top: view.offsetTop + flagOffset + (piece.row === 0 && flagOffset === 0 ? sizes.row : piece.row * sizes.row) - view.scrollTop }} role="tooltip">
      <strong>{piece.track.title}</strong>
      {question && <span className="tl-tip-said">{plainTitle(question)}</span>}
      <small>{when}{band?.message && own.length ? ' · ' + plural(own.length, 'action') + (bad ? ', ' + bad + (" " + uiText("failed, refused or unknown")) : '') : ''}{band?.running ? (" " + uiText("· working now")) : ''}</small>
      {bandMilestones.length > 0 && <div className="tl-tip-milestones">
        {bandMilestones.slice(0, 3).map(m => <div key={m.id} className={'tl-tip-milestone kind-' + m.kind}>
          <i className={'tl-chapter-dot kind-' + m.kind} aria-hidden="true" />
          <span><b>{m.kindLabel}</b> · {m.title}</span>
        </div>)}
      </div>}
      {here.length > 0 && <ul>{here.slice(0, 3).map(b => <li key={b.key} className={b.failed ? 'bad' : ''}><time>{clock(b.at, true)}</time><span>{b.event ? stepCaption(b.event, nodes) : b.mark ? markCaption(b.mark) : ''}</span>
        {b.failed && <em>{b.event ? outcomes[b.event.outcome!] : markEnds[b.mark!.outcome]}</em>}</li>)}{here.length > 3 && <li className="more">{uiText("and")} {(here.length - 3).toLocaleString()} {uiText("more here")}</li>}</ul>}
    </div>;
  })();

  const miniRef = useRef<HTMLDivElement>(null);
  function scrubMini(event: ReactPointerEvent<HTMLDivElement>) {
    if (!blocks.length) return;
    const element = event.currentTarget, box = element.getBoundingClientRect();
    element.setPointerCapture(event.pointerId);
    const set = (clientX: number) => {
      const frac = Math.min(1, Math.max(0, (clientX - box.left) / Math.max(1, box.width)));
      const idx = Math.min(blocks.length - 1, Math.max(0, Math.round(frac * (blocks.length - 1))));
      const targetAt = blocks[idx]!.at;
      if (replayMode?.mode === 'pivots' && milestones.length > 0 && replayMode.onJumpPivot) {
        let bestIdx = 0, bestDiff = Infinity;
        for (let i = 0; i < milestones.length; i++) {
          const d = Math.abs(milestones[i]!.at - targetAt);
          if (d < bestDiff) { bestDiff = d; bestIdx = i; }
        }
        replayMode.onJumpPivot(bestIdx);
        return;
      }
      if (replayMode?.mode === 'updates' && replayMode.updateTimes.length > 0 && replayMode.onJumpUpdate) {
        let bestIdx = 0, bestDiff = Infinity;
        for (let i = 0; i < replayMode.updateTimes.length; i++) {
          const d = Math.abs(replayMode.updateTimes[i]! - targetAt);
          if (d < bestDiff) { bestDiff = d; bestIdx = i; }
        }
        replayMode.onJumpUpdate(bestIdx);
        return;
      }
      onCursor(targetAt);
    };
    set(event.clientX);
    const move = (e: PointerEvent) => set(e.clientX);
    const stop = () => { element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', stop); element.removeEventListener('pointercancel', stop); };
    element.addEventListener('pointermove', move); element.addEventListener('pointerup', stop); element.addEventListener('pointercancel', stop);
  }
  const miniPins = useMemo(() => {
    if (!milestones.length || !blocks.length) return [];
    const used = new Map<number, number>();
    return milestones.map((m, idx) => {
      let blockIdx = 0;
      for (let i = 0; i < blocks.length; i++) {
        if (blocks[i]!.at <= m.at) blockIdx = i;
        else break;
      }
      const dupCount = used.get(blockIdx) ?? 0;
      used.set(blockIdx, dupCount + 1);
      const rawPct = blocks.length > 1 ? (blockIdx / (blocks.length - 1)) * 100 : 50;
      const pct = Math.min(96, Math.max(4, rawPct + dupCount * 4.5));
      return { milestone: m, idx, pct };
    });
  }, [milestones, blocks]);

  const progressPct = blocks.length > 0 ? Math.min(100, Math.max(0, (index / blocks.length) * 100)) : 100;
  const cycleSpeed = () => onSpeed(speed === 1 ? 2 : speed === 2 ? 4 : 1);
  const usingPivots = !!replayMode && replayMode.mode === 'pivots' && !!replayMode.onPivotStop && (replayMode.pivotCount ?? 0) > 0;
  const usingUpdates = !!replayMode && replayMode.mode === 'updates' && replayMode.onUpdateStop;
  const activeMilestone = cursor !== null
    ? (usingPivots && replayMode?.pivotIndex !== undefined ? milestones[replayMode.pivotIndex] : milestones.find(m => m.at === cursor)) ?? null
    : null;

  const placedFlags = useMemo(() => {
    if (compact || !milestones.length) return [];
    const activeId = (cursor !== null ? activeMilestone?.id : null)
      ?? milestones.find(m => m.targetId === selectedMilestoneId)?.id
      ?? null;
    const raw = milestones.map((m, idx) => {
      const stemX = Math.min(inner - 8, Math.max(8, scale.toX(m.at)));
      const estWidth = Math.min(156, Math.max(72, m.title.length * 11 + 22));
      const isActive = m.id === activeId;
      return { milestone: m, idx, stemX, estWidth, maxWidth: estWidth, isActive, flagX: Math.max(4, Math.min(stemX - 10, inner - estWidth - 4)), dotOnly: false };
    });
    const activeItem = raw.find(r => r.isActive) ?? null;
    // Leave room on the left of an active pill for any preceding clustered dot pins.
    const preActiveDots = activeItem ? raw.filter(r => !r.isActive && r.idx < activeItem.idx && r.stemX > activeItem.flagX - 24).length : 0;
    if (activeItem && preActiveDots > 0) {
      activeItem.flagX = Math.min(Math.max(4, inner - activeItem.estWidth - 4), Math.max(activeItem.flagX, 4 + preActiveDots * 21));
    }
    const activeSpan = activeItem ? { left: activeItem.flagX - 3, right: activeItem.flagX + activeItem.maxWidth + 3 } : null;
    let lastRight = 0;
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i]!;
      if (item.isActive) {
        lastRight = Math.max(lastRight, item.flagX + item.maxWidth);
        continue;
      }
      const wantedX = Math.max(4, lastRight > 0 ? Math.max(item.stemX - 10, lastRight + 5) : item.stemX - 10);
      // Reserve 21px per remaining non-active item before activeSpan (or right edge) so dots never collide.
      let futureBeforeLimit = 0;
      const limitX = activeSpan && item.idx < activeItem!.idx ? activeSpan.left : inner - 4;
      for (let j = i + 1; j < raw.length; j++) {
        if (raw[j]!.isActive) break;
        if (raw[j]!.stemX < limitX + 24) futureBeforeLimit++;
      }
      const availForPill = limitX - wantedX - futureBeforeLimit * 21;
      const nextDiff = raw.slice(i + 1).find(r => !r.isActive && r.stemX > item.stemX + 18);
      const naturalCap = nextDiff ? Math.max(96, nextDiff.stemX - wantedX - 8) : item.estWidth;
      const pillWidth = Math.min(item.estWidth, naturalCap, availForPill);
      const overlapsActive = activeSpan && !(wantedX + pillWidth <= activeSpan.left || wantedX >= activeSpan.right);
      if (pillWidth >= 88 && wantedX - item.stemX <= 28 && !overlapsActive && wantedX + pillWidth <= inner - 4) {
        item.flagX = wantedX;
        item.maxWidth = Math.round(pillWidth);
        lastRight = wantedX + item.maxWidth;
      } else {
        item.dotOnly = true;
        let dotX = Math.max(4, item.stemX - 9, lastRight > 0 ? lastRight + 3 : 4);
        if (activeSpan && dotX + 18 > activeSpan.left && dotX < activeSpan.right) {
          dotX = item.idx < activeItem!.idx && activeSpan.left - 19 >= lastRight + 3
            ? activeSpan.left - 19
            : activeSpan.right + 3;
        }
        item.flagX = Math.min(inner - 20, dotX);
        lastRight = Math.max(lastRight, item.flagX + 18);
      }
    }
    return raw;
  }, [compact, milestones, scale, inner, cursor, activeMilestone?.id, selectedMilestoneId]);
  const counterLabel = usingPivots
    ? `${(replayMode!.pivotIndex ?? 0) + 1} / ${replayMode!.pivotCount}`
    : usingUpdates
      ? `${replayMode.updateIndex + 1} / ${replayMode.updateCount}`
      : `${index} / ${blocks.length}`;
  const stepBackDisabled = cursor !== null && (usingPivots ? (replayMode?.pivotIndex ?? 0) <= 0 : usingUpdates ? replayMode.updateIndex <= 0 : index <= 1);
  const showPivotsBtn = Boolean(replayMode?.hasPivots && milestones.length > 0);
  const showUpdatesBtn = Boolean(replayMode && replayMode.hasUpdates !== false && replayMode.updateCount > 0);
  const modeSwitch = replayMode && (showPivotsBtn || showUpdatesBtn) && (
    <div className="tl-mode-seg" role="group" aria-label={uiText("Replay granularity")}>
      {showPivotsBtn && <button type="button" aria-pressed={replayMode.mode === 'pivots'} title={uiText("Step through synthesized turning points and findings")} onClick={() => replayMode.onMode('pivots')}>{uiText("Pivots")}</button>}
      {showUpdatesBtn && <button type="button" aria-pressed={replayMode.mode === 'updates'} title={uiText("Step through key conversation updates and replies")} onClick={() => replayMode.onMode('updates')}>{uiText("Updates")}</button>}
      <button type="button" aria-pressed={replayMode.mode === 'actions'} title={uiText("Step through every recorded tool, file and command action")} onClick={() => replayMode.onMode('actions')}>{uiText("All")}</button>
    </div>
  );

  const handlePinActivate = (m: TimelineMilestone, idx: number) => {
    if (cursor !== null && replayMode?.onJumpPivot) {
      replayMode.onJumpPivot(idx);
      return;
    }
    onSelectMilestone?.(m);
  };

  const Frame = compact ? 'div' : 'footer';
  if (!compact && collapsed) {
    return <Frame className={'graph-timeline dock' + (cursor !== null ? ' replaying' : '')} aria-label={uiText("Timeline")}>
      <div className="tl-dock">
        <button className={'graph-play' + (playing ? ' active' : '')} aria-label={playing ? uiText("Pause replay") : uiText("Play work replay")} title={playing ? uiText("Pause") : uiText("Play replay")} onClick={onPlay}><Icon name={playing ? 'pause' : 'run'} size={14} /></button>
        {onStep && <div className="tl-steppers" role="group" aria-label={uiText("Step through work")}>
          <button type="button" className="icon-button" aria-label={uiText("Previous step")} title={uiText("Previous step")} disabled={stepBackDisabled} onClick={() => onStep(-1)}><Icon name="back" size={12} /></button>
          <button type="button" className="icon-button" aria-label={uiText("Next step")} title={uiText("Next step")} disabled={cursor === null} onClick={() => onStep(1)}><Icon name="chevron" size={12} /></button>
        </div>}
        {modeSwitch}
        <div ref={miniRef} className={'tl-mini-scrub' + (milestones.length > 0 && cursor === null ? ' has-story' : '')} role="slider" tabIndex={0} aria-label={uiText("Replay progress")} aria-valuemin={0} aria-valuemax={usingPivots ? (replayMode?.pivotCount ?? milestones.length) : usingUpdates ? replayMode.updateCount : blocks.length} aria-valuenow={usingPivots ? ((replayMode?.pivotIndex ?? 0) + 1) : usingUpdates ? replayMode.updateIndex + 1 : index}
          aria-valuetext={cursor === null ? uiText("Now · everything") : `${clock(cursor, true)} · ${counterLabel}`} title={uiText("Click or drag to scrub through work")} onPointerDown={scrubMini} onKeyDown={keys}>
          <span className="tl-mini-track" />
          <span className="tl-mini-fill" style={{ width: progressPct + '%' }} />
          <span className="tl-mini-ticks" aria-hidden="true">
            {blocks.map((b, i) => {
              const pct = blocks.length > 1 ? (i / (blocks.length - 1)) * 100 : 50;
              return <i key={b.key} className={'tl-mini-tick ' + b.kind + (b.failed ? ' failed' : '')} style={{ left: pct + '%' }} />;
            })}
          </span>
          {miniPins.map(({ milestone: m, idx, pct }) => {
            const active = selectedMilestoneId === m.targetId || activeMilestone?.id === m.id;
            return <button key={m.id} type="button" className={'tl-mini-pin kind-' + m.kind + (active ? ' active' : '')} style={{ left: pct + '%' }}
              aria-label={`${m.kindLabel}: ${m.title}`} title={`${m.kindLabel} · ${m.title}`}
              onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); handlePinActivate(m, idx); }} />;
          })}
          <span className="tl-mini-thumb" style={{ left: progressPct + '%' }} />
        </div>
        <div className={'tl-dock-status' + (currentFailed ? ' bad' : '')}>
          {cursor !== null ? <>
            <time>{clock(cursor, true)}</time>
            {activeMilestone ? <span className={'tl-dock-milestone kind-' + activeMilestone.kind} title={activeMilestone.title}>
              <i className={'tl-chapter-dot kind-' + activeMilestone.kind} aria-hidden="true" />
              <b>{activeMilestone.kindLabel}</b>
              <span>{activeMilestone.title}</span>
            </span> : currentKind && <span className="tl-dock-kind" title={currentCaption}>{currentKind}</span>}
            <small className="tl-dock-idx">{counterLabel}</small>
          </> : milestones.length > 0 ? <>
            <div className="tl-chapters" role="group" aria-label={uiText("Key turning points")}>
              {milestones.map((m, idx) => {
                const active = selectedMilestoneId === m.targetId;
                return <button key={m.id} type="button" className={'tl-chapter-chip kind-' + m.kind + (active ? ' active' : '')}
                  aria-pressed={active} title={`${m.kindLabel} · ${m.title}${m.metrics?.length ? ' (' + m.metrics.join(' · ') + ')' : ''}`} onClick={() => handlePinActivate(m, idx)}>
                  <i className={'tl-chapter-dot kind-' + m.kind} aria-hidden="true" />
                  <b>{m.kindLabel}</b>
                  <span>{m.title}</span>
                </button>;
              })}
            </div>
            {refused > 0 && <button type="button" className="tl-dock-fail" onClick={() => { setOnly('failed'); onToggleCollapsed?.(); }}><i aria-hidden="true" />{refused} {uiText("failed")}</button>}
          </> : <>
            <span>{conversations > 0 ? plural(conversations, 'conversation') : plural(steps, 'action')}</span>
            {conversations > 0 && <small>{plural(steps, 'action')}</small>}
            {refused > 0 && <button type="button" className="tl-dock-fail" onClick={() => { setOnly('failed'); onToggleCollapsed?.(); }}><i aria-hidden="true" />{refused} {uiText("failed")}</button>}
          </>}
        </div>
        <div className="tl-dock-right">
          {cursor !== null && onToggleReader && <button type="button" className={'tl-reader-btn' + (readerOpen ? ' on' : '')} aria-pressed={!!readerOpen} title={readerOpen ? uiText("Hide side details panel") : uiText("Show full details beside the graph")} onClick={onToggleReader}>
            <Icon name="document" size={13} /><span>{uiText("Details")}</span>
          </button>}
          {cursor === null && liveReader && <button type="button" className={'tl-reader-btn live' + (liveReader.open ? ' on' : '')} aria-pressed={liveReader.open} title={uiText("Show live streaming Agent update beside the graph")} onClick={liveReader.onToggle}>
            <span className="pulse-dot" aria-hidden="true" /><span>{uiText("Live update")}</span>
          </button>}
          {onToggleFollowSteps && <button type="button" className={'tl-follow-btn' + (followSteps ? ' on' : '')} aria-pressed={followSteps} title={followSteps ? uiText("Auto-expand active lines during replay") : uiText("Keep lines collapsed during replay")} onClick={onToggleFollowSteps}>
            <Icon name="follow" size={13} /><span>{uiText("Follow steps")}</span>
          </button>}
          <button type="button" className="tl-speed-pill" title={uiText("Replay speed")} onClick={cycleSpeed}>{speed}×</button>
          {cursor !== null && <button className="graph-now" onClick={() => onCursor(null)}>{running ? <><span className="pulse-dot" aria-hidden="true" />{uiText("Live")}</> : uiText("Now")}</button>}
          {onToggleCollapsed && <button type="button" className="tl-toggle-btn" aria-expanded={false} title={uiText("Expand full timeline")} onClick={onToggleCollapsed}>
            <Icon name="updown" size={13} /><span>{uiText("Timeline")}</span>
          </button>}
        </div>
      </div>
    </Frame>;
  }

  return <Frame className={'graph-timeline' + (compact ? ' compact' : '') + (only ? ' only-' + only : '') + (cursor !== null ? ' replaying' : '')} aria-label={uiText("Timeline")}>
    <div className="tl-head">
      {!compact && <button className={'graph-play' + (playing ? ' active' : '')} aria-label={playing ? uiText("Pause") : uiText("Play the work from the start")} onClick={onPlay}><Icon name={playing ? 'pause' : 'run'} size={15} /></button>}
      {!compact && onStep && <div className="tl-steppers" role="group" aria-label={uiText("Step through work")}>
        <button type="button" className="icon-button" aria-label={uiText("Previous step")} title={uiText("Previous step")} disabled={stepBackDisabled} onClick={() => onStep(-1)}><Icon name="back" size={12} /></button>
        <button type="button" className="icon-button" aria-label={uiText("Next step")} title={uiText("Next step")} disabled={cursor === null} onClick={() => onStep(1)}><Icon name="chevron" size={12} /></button>
      </div>}
      {!compact && modeSwitch}
      <div className="graph-timeline-text">
        <strong title={cursor === null && headline ? headline : undefined}>{cursor !== null
          ? [clock(cursor, true), activeMilestone ? `${activeMilestone.kindLabel} · ${activeMilestone.title}` : currentKind, counterLabel].filter(Boolean).join(' · ')
          : headline || (conversations > 0 ? plural(conversations, 'conversation') : plural(steps, 'action'))}</strong>
        <span>{[cursor === null && headline && conversations > 0 ? plural(conversations, 'conversation') : '', summary].filter(Boolean).join(' · ')}</span>
      </div>
      <div className="tl-legend" role="group" aria-label={uiText("Show one kind of action")}>
        {counts.map(k => k.key === 'ask' || k.key === 'answer' ? <span key={k.key} className={'tl-kind static ' + k.key}><span>{k.label}</span><small><RollingNumber value={k.count} /></small></span>
          : <button key={k.key} className={'tl-kind filterable ' + k.key} title={only === k.key ? uiText("Clear {0} filter", k.label.toLowerCase()) : uiText("Filter timeline by {0}", k.label.toLowerCase())} aria-pressed={only === k.key} onClick={() => setOnly(only === k.key ? null : k.key)}><i aria-hidden="true" /><span>{k.label}</span><small><RollingNumber value={k.count} /></small></button>)}
        {refused > 0 && <button className="tl-kind filterable failed" title={only === 'failed' ? uiText("Clear failed filter") : uiText("Filter timeline by failed, refused or unknown steps")} aria-pressed={only === 'failed'} onClick={() => setOnly(only === 'failed' ? null : 'failed')}><i aria-hidden="true" /><span>{uiText("Failed, refused or unknown")}</span><small><RollingNumber value={refused} /></small></button>}
      </div>
      {!compact && <>
        {cursor !== null && onToggleReader && <button type="button" className={'tl-reader-btn' + (readerOpen ? ' on' : '')} aria-pressed={!!readerOpen} title={readerOpen ? uiText("Hide side details panel") : uiText("Show full details beside the graph")} onClick={onToggleReader}>
          <Icon name="document" size={13} /><span>{uiText("Details")}</span>
        </button>}
        {onToggleFollowSteps && <button type="button" className={'tl-follow-btn' + (followSteps ? ' on' : '')} aria-pressed={followSteps} title={followSteps ? uiText("Auto-expand active lines during replay") : uiText("Keep lines collapsed during replay")} onClick={onToggleFollowSteps}>
          <Icon name="follow" size={13} /><span>{uiText("Follow steps")}</span>
        </button>}
        <div className="tl-zoom" role="group" aria-label={uiText("How much time is shown")}>
          {zoom > 1 && <button className="tl-all" onClick={() => zoomTo(1)}>{uiText("Show all")}</button>}
          <button className="icon-button" aria-label={uiText("Zoom the timeline out")} title={uiText("Zoom out")} disabled={zoom <= 1} onClick={() => zoomTo(zoom / 1.6)}><Icon name="minus" size={15} /></button>
          <button className="icon-button" aria-label={uiText("Zoom the timeline in")} title={uiText("Zoom in (⌘ scroll, or double-click a conversation)")} disabled={zoom >= sizes.zoom} onClick={() => zoomTo(zoom * 1.6)}><Icon name="plus" size={15} /></button>
        </div>
        <div className="tl-speed" role="group" aria-label={uiText("Replay speed")}>
          {[1, 2, 4].map(value => <button key={value} aria-pressed={speed === value} onClick={() => onSpeed(value)}>{value}×</button>)}
        </div>
        <button className={'graph-now' + (cursor === null ? ' on' : '')} aria-pressed={cursor === null} onClick={() => onCursor(null)}>{running ? <><span className="pulse-dot" aria-hidden="true" />{uiText("Live")}</> : uiText("Now")}</button>
        {onToggleCollapsed && <button type="button" className="tl-toggle-btn" aria-expanded={true} title={uiText("Collapse timeline")} onClick={onToggleCollapsed}>
          <Icon name="updown" size={13} /><span>{uiText("Hide")}</span>
        </button>}
      </>}
    </div>
    {!compact && milestones.length > 0 && <div className="tl-story-rail" role="group" aria-label={uiText("Synthesized evolution")}>
      {milestones.map((m, idx) => {
        const active = selectedMilestoneId === m.targetId || activeMilestone?.id === m.id;
        return <div key={m.id} className="tl-story-step">
          {idx > 0 && <span className="tl-story-arrow" aria-hidden="true">→</span>}
          <button type="button" className={'tl-story-card kind-' + m.kind + (active ? ' active' : '')}
            aria-pressed={active} title={`${m.kindLabel} · ${m.title}`} onClick={() => handlePinActivate(m, idx)}>
            <span className="tl-story-head">
              <i className={'tl-chapter-dot kind-' + m.kind} aria-hidden="true" />
              <b>{idx + 1} · {m.kindLabel}</b>
              <time>{clock(m.at)}</time>
            </span>
            <strong className="tl-story-title">{m.title}</strong>
            {m.metrics && m.metrics.length > 0 && <small className="tl-story-metric">{m.metrics.slice(0, 2).join(' · ')}</small>}
          </button>
        </div>;
      })}
    </div>}
    <div ref={scroller} className={'tl-scroll' + (rows > shownRows ? ' tall' : '')} style={{ height: shownRows * sizes.row + (placedFlags.length > 0 ? sizes.flags : 0) + sizes.axis + 2 }} onScroll={() => { setHover(null); pin(); }}>
      <div className="tl-plot" style={{ width: inner, height: Math.max(height, shownRows * sizes.row) + (placedFlags.length > 0 ? sizes.flags : 0) + sizes.axis } as CSSProperties}>
        {placedFlags.length > 0 && <div className="tl-flag-strip" role="group" aria-label={uiText("Key turning points")}>
          {placedFlags.map(({ milestone: m, idx, flagX, maxWidth, dotOnly }) => {
            const active = selectedMilestoneId === m.targetId || activeMilestone?.id === m.id;
            return <button key={m.id} type="button" className={'tl-flag-pin kind-' + m.kind + (dotOnly && !active ? ' dot-only' : '') + (active ? ' active' : '')}
              style={{ left: flagX, ...(!dotOnly || active ? { maxWidth } : {}) }}
              aria-pressed={active} aria-label={`${m.kindLabel}: ${m.title}`} title={`${m.kindLabel} · ${m.title}`} onClick={() => handlePinActivate(m, idx)}>
              <i className={'tl-chapter-dot kind-' + m.kind} aria-hidden="true" />
              {(!dotOnly || active) && <span>{m.title}</span>}
            </button>;
          })}
        </div>}
        <div className={'tl-rows' + (onPick && hover?.band?.message ? ' can-pick' : '')} style={{ height: Math.max(height, shownRows * sizes.row) }} onPointerMove={point} onPointerLeave={() => setHover(null)} onClick={press}
          onDoubleClick={() => { if (!compact && hover) zoomPiece(hover.piece); }}>
          {layout.days.slice(1).map(d => <span key={d.at} className="tl-day" style={{ left: d.x }} aria-hidden="true" />)}
          {placedFlags.map(({ milestone: m, stemX }) => <span key={'stem:' + m.id} className={'tl-flag-stem kind-' + m.kind} style={{ left: stemX }} aria-hidden="true" />)}
          {pieces.map(piece => {
            const brand = piece.track.who === 'conversation' ? brandOf(piece.track.agent) : null, from = Math.min(piece.x, piece.labelX), on = !!chosen && piece.bands.some(b => chosen.turns.has(b.id));
            const title = piece.track.title + ' · ' + plural(piece.bands.filter(b => b.message).length || piece.bands.length, piece.bands.some(b => b.message) ? 'message' : 'event') + ' · ' + plural(piece.steps, 'action');
            const name = <>{marked(piece.track) && (brand ? <BrandMark brand={brand} size={12} /> : <Icon name={piece.track.who === 'person' ? 'person' : 'chat'} size={12} />)}<span>{piece.track.title}</span></>;
            return <div key={piece.id} className={'tl-piece' + (on ? ' chosen' : '') + (hover?.piece.id === piece.id ? ' hot' : '')} data-who={piece.track.who} style={{ left: from, top: piece.row * sizes.row, width: Math.max(piece.x + piece.width, piece.labelX + piece.labelWidth) - from }}>
              {onPick && piece.track.who === 'conversation' && piece.bands.some(b => b.message)
                ? <button className="tl-name" style={{ maxWidth: piece.labelWidth }} title={title} onClick={e => { e.stopPropagation(); onPick({ conversation: piece.track.id }); }} onDoubleClick={e => { e.stopPropagation(); zoomPiece(piece); }}>{name}</button>
                : <span className="tl-name" style={{ maxWidth: piece.labelWidth }} title={title}>{name}</span>}
              {piece.bands.map(band => <span key={band.id} className={'tl-band' + (band.message ? ' message' : '') + (band.running ? ' running' : '') + (chosen?.turns.has(band.id) ? ' chosen' : '') + (hover?.band?.id === band.id ? ' hot' : '')}
                style={{ left: band.x - from, width: Math.max(2, band.width - 1) }} />)}
            </div>;
          })}
          <svg className="tl-columns" width={inner} height={height} aria-hidden="true">
            {drawn.paths.map(([kind, d]) => <path key={kind} className={'tl-col ' + kind} d={d} />)}
            {drawn.dots && <path className="tl-fails" d={drawn.dots} />}
          </svg>
          {chosenSpan && <span className="tl-span" style={{ left: chosenSpan.x, width: chosenSpan.width, top: chosenSpan.top }} aria-hidden="true" />}
          {cursor !== null && <span className="tl-veil" style={{ left: head, width: Math.max(0, inner - head) }} aria-hidden="true" />}
        </div>
        <span className="graph-head-line" style={{ left: Math.min(head, inner - 1), height: Math.max(height, shownRows * sizes.row) + (placedFlags.length > 0 ? sizes.flags : 0) + 8 }}>{cursor !== null && <time className={head > inner - 80 ? 'left' : ''}>{clock(cursor, true)}</time>}</span>
        <div className="tl-axis" {...(compact ? { 'aria-hidden': true } : { role: 'slider', tabIndex: 0, 'aria-label': uiText("When"), 'aria-valuemin': 0, 'aria-valuemax': blocks.length, 'aria-valuenow': index,
          'aria-valuetext': cursor === null ? uiText("Now · everything") : uiText("{0} · {1} of {2}", clock(cursor, true), index, blocks.length), title: uiText("Drag to show the graph as it stood then"), onPointerDown: scrub, onKeyDown: keys })}>
          {pinned && <b className="tl-pinned">{pinned}</b>}
          {layout.ticks.map(t => <span key={(t.day ? 'd' : 't') + t.at} className={(t.day ? 'day' : 'time') + (t.start ? ' start' : '')} style={{ left: t.x }}>{t.day ? day(t.at, years) : clock(t.at, t.seconds)}</span>)}
        </div>
      </div>
    </div>
    {tip}
  </Frame>;
}
