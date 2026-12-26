// One reading of the reader's platform, shared by the shortcut label and the home
// copy. navigator.platform is deprecated; Chromium exposes the replacement on
// navigator.userAgentData, which Safari and Firefox still omit. Read the newer
// field first and keep the older one as the fallback, so both spellings of an
// Apple device ("macOS"/"iOS" and "MacIntel") produce the same interface.
// The typings for userAgentData are not in this TypeScript's DOM library.
import { useEffect, useMemo } from 'react';
import { platformKind, type Platform } from '../src/browser.js';

interface UserAgentData { platform?: string }
const reported = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData?.platform;
export const platform: Platform = platformKind(reported ?? navigator.platform);

// Apple keyboards carry Command; everything else pairs Control with K.
export const shortcut = platform === 'other' ? 'Ctrl K' : '⌘K';
// Name the machine only where the copy is accurate: the folder chooser opens on the
// machine Rho runs on, which a Mac reader can call this Mac.
export const onPlatform = platform === 'macos' ? 'this Mac' : 'this computer';
const rawPlatform = reported ?? (typeof navigator !== 'undefined' ? navigator.platform : '');
export const revealInFileManagerLabel = platform === 'macos'
  ? 'Reveal in Finder'
  : /Win/i.test(rawPlatform)
    ? 'Show in File Explorer'
    : 'Open in file manager';

export interface ImeKeyLike {
  key?: string;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}

export interface ImeSubmitKeyLike extends ImeKeyLike {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
}

export interface ImeGuard {
  /** Spread onto <input> or <textarea> elements to track composition deterministically. */
  bind: {
    onCompositionStart: () => void;
    onCompositionEnd: () => void;
    onBlur: () => void;
  };
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  onBlur: () => void;
  /** True while composing, keyCode 229, or on a same-frame post-compositionend Enter/Escape. */
  isBlocked: (event: ImeKeyLike) => boolean;
  /** True for an unblocked Enter submission (Enter without Shift, or Cmd/Ctrl+Enter). */
  isSubmitKey: (event: ImeSubmitKeyLike) => boolean;
  /** True for an unblocked Escape key (never fires while dismissing an IME candidate bar). */
  isEscape: (event: ImeKeyLike) => boolean;
  dispose: () => void;
}

type FrameHandle = { kind: 'raf' | 'timeout'; id: number };
function scheduleNextFrame(fn: () => void): FrameHandle {
  if (typeof requestAnimationFrame === 'function') {
    return { kind: 'raf', id: requestAnimationFrame(fn) };
  }
  return { kind: 'timeout', id: setTimeout(fn, 0) as unknown as number };
}
function cancelNextFrame(handle: FrameHandle | null) {
  if (!handle) return;
  if (handle.kind === 'raf' && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle.id);
  else clearTimeout(handle.id);
}

// Document-level capture tracker so global Escape listeners (panels, popovers, dialogs)
// also stay silent while any input on the page is composing or just confirmed a candidate.
let docInstalled = false;
let docComposing = false;
let docTarget: EventTarget | null = null;
let docEndedFrame = false;
let docCancelFrame = false;
let docFrameHandle: FrameHandle | null = null;
let docBlockedEvent: object | null = null;

function ensureDocumentImeTracker() {
  if (docInstalled || typeof document === 'undefined') return;
  docInstalled = true;
  document.addEventListener('compositionstart', event => {
    cancelNextFrame(docFrameHandle);
    docFrameHandle = null;
    docComposing = true;
    docTarget = event.target;
    docEndedFrame = false;
    docCancelFrame = false;
  }, true);
  document.addEventListener('compositionend', () => {
    docComposing = false;
    docTarget = null;
    docEndedFrame = true;
    docCancelFrame = true;
    cancelNextFrame(docFrameHandle);
    docFrameHandle = scheduleNextFrame(() => {
      docEndedFrame = false;
      docCancelFrame = false;
      docFrameHandle = null;
    });
  }, true);
  document.addEventListener('blur', event => {
    if (docTarget && event.target === docTarget) {
      docComposing = false;
      docTarget = null;
    }
  }, true);
}

/**
 * Create a deterministic per-input IME guard without wall-clock timeouts.
 * Handles Chromium/Firefox (`isComposing` / `keyCode === 229`) and Safari/WebKit
 * same-tick/same-frame `compositionend -> keydown(Enter|Escape)` ordering.
 */
export function createImeGuard(): ImeGuard {
  ensureDocumentImeTracker();
  let composing = false;
  let endedFrame = false;
  let handle: FrameHandle | null = null;
  let blockedEvent: object | null = null;

  const clearTimer = () => { cancelNextFrame(handle); handle = null; };
  const onCompositionStart = () => {
    clearTimer();
    composing = true;
    endedFrame = false;
  };
  const onCompositionEnd = () => {
    composing = false;
    endedFrame = true;
    clearTimer();
    handle = scheduleNextFrame(() => {
      endedFrame = false;
      handle = null;
    });
  };
  const onBlur = () => {
    clearTimer();
    composing = false;
    endedFrame = false;
  };
  const isBlocked = (event: ImeKeyLike): boolean => {
    const native = (event.nativeEvent ?? event) as { isComposing?: boolean; keyCode?: number };
    if (native === blockedEvent || native === docBlockedEvent) return true;
    if (composing || native.isComposing || native.keyCode === 229) return true;
    if (endedFrame && (event.key === 'Enter' || event.key === 'Escape')) {
      endedFrame = false;
      clearTimer();
      blockedEvent = native;
      docEndedFrame = false;
      docBlockedEvent = native;
      return true;
    }
    if (docComposing) return true;
    if (docEndedFrame && (event.key === 'Enter' || event.key === 'Escape')) {
      docEndedFrame = false;
      docBlockedEvent = native;
      return true;
    }
    return false;
  };
  const isSubmitKey = (event: ImeSubmitKeyLike): boolean => {
    if (event.key !== 'Enter') return false;
    if (isBlocked(event)) return false;
    return !event.shiftKey || event.metaKey || event.ctrlKey;
  };
  const isEscape = (event: ImeKeyLike): boolean => {
    if (event.key !== 'Escape') return false;
    return !isBlocked(event);
  };
  const dispose = () => {
    clearTimer();
    composing = false;
    endedFrame = false;
  };

  return {
    bind: { onCompositionStart, onCompositionEnd, onBlur },
    onCompositionStart,
    onCompositionEnd,
    onBlur,
    isBlocked,
    isSubmitKey,
    isEscape,
    dispose,
  };
}

/** Shared React hook for every editable text/search/rename control in Rho. */
export function useImeGuard(): ImeGuard {
  const guard = useMemo(() => createImeGuard(), []);
  useEffect(() => () => guard.dispose(), [guard]);
  return guard;
}

// Guard against CJK / dead-key IME composition Enter/Escape events (including legacy
// keyCode 229 and Safari/WebKit firing compositionend right before keydown in the same frame).
export function isImeComposing(event: ImeKeyLike, guard?: ImeGuard): boolean {
  ensureDocumentImeTracker();
  if (guard) return guard.isBlocked(event);
  const native = (event.nativeEvent ?? event) as { isComposing?: boolean; keyCode?: number };
  if (native === docBlockedEvent) return true;
  if (native.isComposing || native.keyCode === 229 || docComposing) return true;
  if (docEndedFrame && (event.key === 'Enter' || event.key === 'Escape')) {
    docEndedFrame = false;
    docBlockedEvent = native;
    return true;
  }
  return false;
}

/** True while an IME composition is active or just ended this frame (guards native <dialog onCancel>). */
export function isDocumentImeCancelBlocked(): boolean {
  ensureDocumentImeTracker();
  return docComposing || docCancelFrame;
}

// Natural-language message submit shortcut: Enter sends (Shift+Enter inserts a newline),
// and Cmd/Ctrl+Enter also sends for familiarity. Never fires during IME composition.
export function isMessageSubmitKey(event: ImeSubmitKeyLike, guard?: ImeGuard): boolean {
  if (event.key !== 'Enter') return false;
  if (isImeComposing(event, guard)) return false;
  return !event.shiftKey || event.metaKey || event.ctrlKey;
}
