import { uiText } from './i18n/messages.js';
import type { AgentNow } from './agent-now.js';
import { type ReactNode, useEffect, useState, type PointerEvent as ReactPointerEvent, type RefObject, useRef, useLayoutEffect } from 'react';
import { Icon } from './icons.js';
import * as motion from 'motion/react-m';
import { easings } from './ui/index.js';
import { trapTab } from './home.js';

// The newest thing the Agent reported doing, in the words the Agent panel uses.
// Paths inside the project read as the project names them.
function doing(now: AgentNow, root?: string) {
  if (!now.latest) return uiText("Answering");
  let text = [now.latest.verb, now.latest.target].filter(Boolean).join(' ');
  if (root) text = text.split(root.replace(/\/+$/, '') + '/').join('').split(root.replace(/\/+$/, '')).join('.');
  return text;
}
// A workspace before anything is open in it says what will appear there.
export function StudioEmpty({ root, agent, operatingCount = 0, operatingNames = [], following, onAgent, onFiles, add }: { root: string; agent: AgentNow | null; operatingCount?: number; operatingNames?: readonly string[]; following: boolean; onAgent: () => void; onFiles: () => void; add?: ReactNode }) {
  const working = !!agent?.running || operatingCount > 0;
  // A workspace the person may arrange offers its views, as an empty one does.
  if (add && !working) return <div className="studio-empty page-empty rho-grid-crosshair"><span className="empty-symbol"><Icon name="layout" size={26} stroke={1.5} /></span><h2>{uiText("This workspace is empty")}</h2><p>{uiText("Put the Notebook here to work in the live R and Python sessions, or a project file to look at it beside them.")}</p>{add}</div>;
  const heading = operatingCount > 1
    ? uiText("{0} Agents are working", operatingCount)
    : agent?.running
      ? uiText("{0} is working", agent.agent)
      : operatingCount === 1
        ? uiText("{0} is working", operatingNames[0])
        : uiText("Nothing open in this workspace yet");
  const body = operatingCount > 1
    ? uiText("Active now: {0}. Click any Agent above to open its files or conversation here.", operatingNames.join(', '))
    : agent?.running
      ? (following ? uiText("Files it reads or changes open here as it goes. Now: {0}.", doing(agent, root)) : uiText("Now: {0}.", doing(agent, root)))
      : operatingCount === 1
        ? uiText("Click the active Agent above to inspect its recent calls or open files here.")
        : uiText("Files the Agent reads or changes open here while you follow it. You can also open files from Sources.");
  return <div className="studio-empty rho-grid-crosshair">
    <span className="empty-symbol">{working ? <span className="pulse-dot large" aria-hidden="true" /> : <Icon name="layout" size={26} stroke={1.5} />}</span>
    <h2>{heading}</h2>
    <p>{body}</p>
    <div className="empty-actions"><button className={working ? undefined : 'primary'} onClick={onAgent}><Icon name="prompt" size={17} stroke={1.6} /><span>{working ? uiText("Show conversation") : uiText("Ask Agent")}</span></button><button onClick={onFiles}><Icon name="table" size={17} stroke={1.6} /><span>{uiText("Browse data")}</span></button></div>
  </div>;
}
export function Loading({ text }: { text: string }) { return <div className="loading-state" role="status"><span className="loading-dot" /><span>{text}</span></div>; }

// The Agent panel's width, set by dragging its edge or with the arrow keys on it. It is this
// viewer's own preference, kept in this browser only.
const panelWidths = { min: 280, max: 760, initial: 344, step: 24 };
const panelKey = 'rho.agentPanel.width.v1';
function readWidth(key: string, min: number, initial: number) {
  try { const value = Number(localStorage.getItem(key)); return value >= min ? value : initial; } catch { return initial; }
}
export function SidePanel({ label, children }: { label: string; children: ReactNode }) {
  const [width, setWidth] = useState(() => readWidth(panelKey, panelWidths.min, panelWidths.initial));
  const [dragging, setDragging] = useState(false);
  const widest = () => Math.max(panelWidths.min, Math.min(panelWidths.max, Math.round(innerWidth * 0.6)));
  const set = (value: number) => { const next = Math.round(Math.min(widest(), Math.max(panelWidths.min, value))); setWidth(next); try { localStorage.setItem(panelKey, String(next)); } catch {} };
  function drag(event: ReactPointerEvent<HTMLDivElement>) {
    const handle = event.currentTarget, start = event.clientX, from = width;
    handle.setPointerCapture(event.pointerId); document.body.dataset.resizing = 'col'; setDragging(true);
    const move = (e: PointerEvent) => set(from + start - e.clientX);
    const stop = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', stop); handle.removeEventListener('pointercancel', stop); delete document.body.dataset.resizing; setDragging(false); };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', stop); handle.addEventListener('pointercancel', stop);
  }
  const shown = Math.min(width, widest());
  return <motion.aside className="inspector-pane side-panel" aria-label={label} style={{ flexBasis: shown, width: shown }} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 20 }} transition={{ duration: 0.2, ease: easings.outExpo }}>
    <div className="panel-resizer" data-dragging={dragging ? 'true' : undefined} role="separator" aria-orientation="vertical" aria-label={(uiText("Resize") + " ") + label} tabIndex={0} aria-valuemin={panelWidths.min} aria-valuemax={widest()} aria-valuenow={shown}
      onPointerDown={drag} onDoubleClick={() => set(panelWidths.initial)}
      onKeyDown={event => { const step = event.key === 'ArrowLeft' ? panelWidths.step : event.key === 'ArrowRight' ? -panelWidths.step : 0; if (step) { event.preventDefault(); set(shown + step); } }} />
    <div className="side-panel-body">{children}</div>
  </motion.aside>;
}

// The project sidebar's width, dragged from its right border or adjusted with arrow keys.
const navWidths = { min: 196, max: 460, initial: 236, step: 20 };
const navKey = 'rho.projectNav.width.v1';
export function ResizableNav({ label, children }: { label: string; children: ReactNode }) {
  const [width, setWidth] = useState(() => readWidth(navKey, navWidths.min, navWidths.initial));
  const [dragging, setDragging] = useState(false);
  const [, setViewportTick] = useState(0);
  useEffect(() => {
    let lastWidth = innerWidth;
    const onResize = () => {
      if (innerWidth === lastWidth) return;
      lastWidth = innerWidth;
      setViewportTick(v => v + 1);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const widest = () => Math.max(navWidths.min, Math.min(navWidths.max, Math.round(innerWidth * 0.42)));
  const set = (value: number) => {
    const next = Math.round(Math.min(widest(), Math.max(navWidths.min, value)));
    setWidth(next);
    try { localStorage.setItem(navKey, String(next)); } catch {}
  };
  function drag(event: ReactPointerEvent<HTMLDivElement>) {
    const handle = event.currentTarget, start = event.clientX, from = Math.min(width, widest());
    handle.setPointerCapture(event.pointerId);
    document.body.dataset.resizing = 'col';
    setDragging(true);
    const move = (e: PointerEvent) => set(from + e.clientX - start);
    const stop = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
      delete document.body.dataset.resizing;
      setDragging(false);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  }
  const shown = Math.min(width, widest());
  return (
    <aside className="project-nav" aria-label={label} style={{ flexBasis: shown, width: shown }}>
      {children}
      <div
        className="nav-resizer"
        data-dragging={dragging ? 'true' : undefined}
        role="separator"
        aria-orientation="vertical"
        aria-label={uiText("Resize ") + label}
        title={uiText("Drag to resize · Double-click to reset")}
        tabIndex={0}
        aria-valuemin={navWidths.min}
        aria-valuemax={widest()}
        aria-valuenow={shown}
        onPointerDown={drag}
        onDoubleClick={() => set(navWidths.initial)}
        onKeyDown={event => {
          if (event.key === 'Home') { event.preventDefault(); set(navWidths.initial); return; }
          const step = event.key === 'ArrowRight' ? navWidths.step : event.key === 'ArrowLeft' ? -navWidths.step : 0;
          if (step) { event.preventDefault(); set(shown + step); }
        }}
      />
    </aside>
  );
}

// A modal overlay below 768. Focus stays inside; Escape, the backdrop or its own button closes it,
// and focus returns to the button that opened it.
export function Overlay({ className, label, returnFocus, onClose, children }: { className: string; label: string; returnFocus: RefObject<HTMLElement | null>; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!; dialog.showModal();
    // Portalled owner content follows a different React ancestor. Trap actual DOM keys
    // so its last focusable control stays inside this modal too.
    dialog.addEventListener('keydown', trapTab);
    return () => { dialog.removeEventListener('keydown', trapTab); if (dialog.open) dialog.close(); returnFocus.current?.focus(); };
  }, []);
  return <dialog ref={ref} className={className} aria-label={label} onClose={onClose}
    onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>{children}</dialog>;
}
