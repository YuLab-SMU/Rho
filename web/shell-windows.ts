import { useEffect, useRef, useState } from 'react';
import { parseAddress, type HashAddress, type Phase } from './shell-address.js';
import type { WindowCoordinator } from './window-coordinator.js';

export function useShellWindows() {
  const [chrome, setChrome] = useState<'full' | 'stage' | 'companion'>(() => parseAddress().chrome);
  const [companionWindowId, setCompanionWindowId] = useState<string | null>(() => parseAddress().win);
  const [companionViews, setCompanionViews] = useState<string[] | null>(() => parseAddress().views);
  const [windowLayoutKey, setWindowLayoutKey] = useState('');
  const windowCoordinatorRef = useRef<WindowCoordinator | null>(null);
  const [deepLinkFocus, setDeepLinkFocus] = useState<{ view: string | null; note: string | null; lines: string | null }>(() => {
    const parsed = parseAddress();
    return { view: parsed.view, note: parsed.note, lines: parsed.lines };
  });
  const companionChrome = chrome === 'companion';
  const stageChrome = chrome === 'stage' || companionChrome;
  const companionOpenBtnRef = useRef<HTMLButtonElement>(null);
  const [companionMenuOpen, setCompanionMenuOpen] = useState(false);
  function exitCompanionWindow() {
    windowCoordinatorRef.current?.releaseNow();
    if (typeof window !== 'undefined' && window.opener && !window.opener.closed) {
      try { window.opener.focus(); } catch {}
      try { window.close(); } catch {}
    }
    const url = new URL(location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    fragment.delete('chrome');
    fragment.delete('win');
    fragment.delete('views');
    url.hash = fragment.toString();
    history.replaceState(null, '', url.pathname + url.search + url.hash);
    setChrome('full');
    setCompanionWindowId(null);
    setCompanionViews(null);
  }
  function applyWindow(target: HashAddress) {
    setChrome(target.chrome);
    setCompanionWindowId(target.win);
    setCompanionViews(target.views);
  }
  return {
    chrome, companionChrome, stageChrome, companionWindowId, companionViews, windowCoordinatorRef,
    companionOpenBtnRef, companionMenuOpen, setCompanionMenuOpen, windowLayoutKey, setWindowLayoutKey,
    deepLinkFocus, setDeepLinkFocus, applyWindow, exitCompanionWindow,
  };
}

export function usePageNavigation(phase: Phase, appPage: string, shownId: string,
  version: number | undefined, deepLinkFocus: Pick<HashAddress, 'view' | 'note' | 'lines'>) {
  const placeOrder = ['home', 'overview', 'studio', 'graph', 'console', 'notebook', 'skills', 'mcp', 'review', 'plugins', 'processes'];
  const currentPlaceIdx = Math.max(0, placeOrder.indexOf(appPage));
  const prevPlaceIdx = useRef(currentPlaceIdx);
  const pageDir = currentPlaceIdx === prevPlaceIdx.current ? 0 : currentPlaceIdx > prevPlaceIdx.current ? 1 : -1;
  useEffect(() => { prevPlaceIdx.current = currentPlaceIdx; }, [currentPlaceIdx]);
  // Read-only visual deep-link focus: scroll a requested view, sticky note or editor line range into view
  // without mutating compositions or documents.
  useEffect(() => {
    if (phase !== 'live' || (!deepLinkFocus.view && !deepLinkFocus.note && !deepLinkFocus.lines)) return;
    const timer = window.setTimeout(() => {
      const scope = deepLinkFocus.view
        ? document.querySelector<HTMLElement>(`[data-rho-view-id="${deepLinkFocus.view.replace(/"/g, '\\"')}"]`)
        : document.getElementById('main');
      if (deepLinkFocus.view && scope) {
        scope.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      if (deepLinkFocus.note) {
        const escaped = deepLinkFocus.note.replace(/"/g, '\\"');
        const noteEl = document.querySelector<HTMLElement>(`[data-annotation-id="${escaped}"], [data-note-id="${escaped}"]`);
        if (noteEl) {
          noteEl.scrollIntoView({ block: 'center', inline: 'nearest' });
          if (noteEl.classList.contains('rho-sticky-pin') && !noteEl.classList.contains('is-open')) {
            noteEl.click();
          }
        }
      }
      if (deepLinkFocus.lines) {
        const startLine = Number(deepLinkFocus.lines.split('-')[0]);
        const editorRoot = (scope ?? document).querySelector<HTMLElement>('.cm-editor');
        const scroller = editorRoot?.querySelector<HTMLElement>('.cm-scroller');
        if (scroller && Number.isFinite(startLine) && startLine > 1) {
          const lineEl = editorRoot?.querySelector<HTMLElement>('.cm-line');
          const lineHeight = lineEl ? Math.max(16, lineEl.getBoundingClientRect().height) : 20;
          scroller.scrollTop = Math.max(0, (startLine - 2) * lineHeight);
        }
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [phase, appPage, shownId, version, deepLinkFocus]);
  return pageDir;
}
