import { uiText } from '../i18n/messages.js';
import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { EditorView } from '@codemirror/view';
import { Icon } from '../icons.js';
import { spotFromPoint, useQuickNote, type StickyAnchorSpot } from '../sticky-notes.js';

export type TextNote = { from: number; to: number; lines: [number, number]; spot: StickyAnchorSpot };
function block(node: Node | null) {
  return (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>('[data-rho-lines]');
}
function bounds(el: HTMLElement) { return el.dataset.rhoLines!.split('-').map(Number); }

export function blockAt(page: HTMLElement, line: number) {
  return [...page.querySelectorAll<HTMLElement>('[data-rho-lines]')].reverse().find(el => {
    const [start, end] = bounds(el);
    return start <= line && line <= end;
  });
}

// Markdown punctuation and generated text do not have a 1:1 relationship to
// rendered glyphs. Restrict exact quotes to the mapped source block, otherwise
// offer its actual source lines (including multi-block and reverse selections).
function readRange(page: HTMLElement, content: string, node: Node | null) {
  const selection = getSelection();
  const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
  const first = block(range?.startContainer ?? node), last = block(range?.endContainer ?? node);
  if (!first || !last || !page.contains(first) || !page.contains(last)) return;
  const start = bounds(first)[0], end = bounds(last)[1];
  const starts = [0];
  for (let i = 0; i < content.length; i++) if (content[i] === '\n') starts.push(i + 1);
  let from = starts[start - 1], to = (starts[end] ?? content.length + 1) - 1;
  if (from === undefined || to <= from) return;
  const text = content.slice(from, to);
  const quote = range?.toString().trim();
  if (quote && text.includes(quote) && text.indexOf(quote) === text.lastIndexOf(quote)) {
    from += text.indexOf(quote);
    to = from + quote.length;
  }
  return { from, to, lines: [content.slice(0, from).split('\n').length, content.slice(0, to).split('\n').length] as [number, number] };
}

export function useTextNote(active: boolean, editor: EditorView | null, page: HTMLElement | null, content: string) {
  const quick = useQuickNote<TextNote>(active, content);
  const { setTarget, afterLayout, dismiss } = quick;
  useEffect(() => {
    const root = editor?.contentDOM ?? page;
    if (!active || !root) return;
    function offer(e: PointerEvent | KeyboardEvent) {
      const keyboard = e instanceof KeyboardEvent;
      if (keyboard ? e.isComposing || !e.shiftKey || !/^(Arrow|End|Home)/.test(e.key) : e.button !== 0) return;
      if (e.target instanceof Element && e.target.closest('a,button,input,[data-sticky-pin]')) return;
      const node = e.target instanceof Node ? e.target : null;
      afterLayout(() => {
        if (editor?.composing || !root?.isConnected) return;
        const head = editor?.state.selection.main;
        const caret = keyboard && head ? editor?.coordsAtPos(head.head) : getSelection()?.focusNode?.parentElement?.getBoundingClientRect();
        const spot = keyboard ? caret && spotFromPoint(caret.left, caret.bottom, 'below') : spotFromPoint(e.clientX, e.clientY, 'below');
        if (!spot) return;
        if (editor && head) {
          const doc = editor.state.doc;
          const first = doc.lineAt(head.from);
          const from = head.empty ? first.from : head.from, to = head.empty ? first.to : head.to;
          if (to > from || first.length === 0) setTarget({ from, to, lines: [first.number, doc.lineAt(Math.max(from, to - 1)).number], spot });
        } else if (page) {
          const range = readRange(page, content, node);
          if (range) setTarget({ ...range, spot });
        }
      });
    }
    root.addEventListener('pointerup', offer);
    root.addEventListener('keyup', offer);
    return () => {
      root.removeEventListener('pointerup', offer);
      root.removeEventListener('keyup', offer);
      dismiss();
    };
  }, [active, editor, page, content, setTarget, afterLayout, dismiss]);
  return quick;
}

export function MarkdownPins({ page, pins, toggle }: {
  page: HTMLElement;
  pins: { id: string; line: number; label: string; isAgent?: boolean; liveState?: 'working' | 'waiting-input' | null }[];
  toggle: (id: string, element: HTMLElement) => void;
}) {
  const [positions, setPositions] = useState<{ top: number; left: number }[]>([]);
  const reader = page.parentElement;
  useLayoutEffect(() => {
    if (!reader) return;
    const position = () => {
      const parent = reader.getBoundingClientRect();
      let last = -24;
      setPositions(pins.map(p => {
        const rect = blockAt(page, p.line)?.getBoundingClientRect();
        if (!rect) return { top: -100, left: 0 };
        last = Math.max(last + 22, rect.top - parent.top + reader.scrollTop);
        return { top: last, left: Math.max(2, page.getBoundingClientRect().left - parent.left + 3) };
      }));
    };
    const observer = new ResizeObserver(position);
    observer.observe(page); observer.observe(reader);
    position();
    return () => observer.disconnect();
  }, [page, reader, pins]);
  if (!reader) return null;
  return createPortal(pins.map((p, i) => positions[i]?.top >= 0 && <button key={p.id} type="button"
    className={
      'rho-sticky-pin' +
      (p.isAgent ? ' agent' : ' human') +
      (p.liveState === 'working' ? ' is-working' : p.liveState === 'waiting-input' ? ' is-waiting' : '')
    }
    data-sticky-pin="true" data-annotation-id={p.id} title={p.label} aria-label={(uiText("Open note ·") + " ") + p.label}
    style={{ position: 'absolute', ...positions[i] }} onClick={e => toggle(p.id, e.currentTarget)}>
    <Icon name="sticky" size={12}/>
    {p.liveState && <span className={'rho-sticky-pin-live ' + (p.liveState === 'waiting-input' ? 'waiting' : 'working')} aria-hidden="true" />}
  </button>), reader);
}
