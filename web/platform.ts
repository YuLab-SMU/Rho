// One reading of the reader's platform, shared by the shortcut label and the home
// copy. navigator.platform is deprecated; Chromium exposes the replacement on
// navigator.userAgentData, which Safari and Firefox still omit. Read the newer
// field first and keep the older one as the fallback, so both spellings of an
// Apple device ("macOS"/"iOS" and "MacIntel") produce the same interface.
// The typings for userAgentData are not in this TypeScript's DOM library.
import { platformKind, type Platform } from '../src/browser.js';

interface UserAgentData { platform?: string }
const reported = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData?.platform;
export const platform: Platform = platformKind(reported ?? navigator.platform);

// Apple keyboards carry Command; everything else pairs Control with K.
export const shortcut = platform === 'other' ? 'Ctrl K' : '⌘K';
// Name the machine only where the copy is accurate: the folder chooser opens on the
// machine Rho runs on, which a Mac reader can call this Mac.
export const onPlatform = platform === 'macos' ? 'this Mac' : 'this computer';

// Guard against CJK / dead-key IME composition Enter events (including legacy keyCode 229
// and Safari/WebKit firing compositionend right before keydown(Enter) in the same tick).
export function isImeComposing(
  event: { nativeEvent?: { isComposing?: boolean; keyCode?: number }; isComposing?: boolean; keyCode?: number },
  compositionEndAt = 0,
): boolean {
  const native = event.nativeEvent ?? event;
  if (native.isComposing || native.keyCode === 229) return true;
  return compositionEndAt > 0 && performance.now() - compositionEndAt < 50;
}

// Natural-language message submit shortcut: Enter sends (Shift+Enter inserts a newline),
// and Cmd/Ctrl+Enter also sends for familiarity. Never fires during IME composition.
export function isMessageSubmitKey(
  event: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; nativeEvent?: { isComposing?: boolean; keyCode?: number }; isComposing?: boolean; keyCode?: number },
  compositionEndAt = 0,
): boolean {
  if (event.key !== 'Enter') return false;
  if (isImeComposing(event, compositionEndAt)) return false;
  return !event.shiftKey || event.metaKey || event.ctrlKey;
}
