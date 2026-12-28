import { useLayoutEffect, type KeyboardEvent } from 'react';
import { uiText } from './i18n/messages.js';
import { useImeGuard } from './platform.js';
import { Icon } from './icons.js';
import type { ConversationCompletion } from './use-conversation-completion.js';
import type { ConversationDraft } from './use-conversation-draft.js';

export function ConversationInput({ composer, completion, blocked, placeholder, promptHistory, attachFileList, submit }: {
  composer: Pick<ConversationDraft, 'draft' | 'waiting' | 'edit' | 'input' | 'historyIdxRef' | 'historyStashRef' |
    'stashCurrentOrToggle' | 'replyQuote' | 'setReplyQuote' | 'composerExpanded' | 'setComposerExpanded' | 'scope'>;
  completion: Pick<ConversationCompletion, 'active' | 'keyDown' | 'setCaret'>;
  blocked: boolean;
  placeholder: string;
  promptHistory: string[];
  attachFileList: (files: FileList) => void;
  submit?: () => void;
}) {
  const { draft, waiting, edit, input, historyIdxRef, historyStashRef, stashCurrentOrToggle, replyQuote,
    setReplyQuote, composerExpanded, setComposerExpanded } = composer;
  const { setCaret } = completion;
  const ime = useImeGuard();
  const text = waiting ? waiting.text : draft;
  // The box grows with what is written, up to about ten lines, then scrolls.
  useLayoutEffect(() => {
    const box = input.current;
    if (!box) return;
    if (composerExpanded) { box.style.height = ''; return; }
    // A sheet's children mount before showModal(). Measuring a closed
    // dialog would collapse a populated prompt to the two padding pixels.
    let measured = 0;
    const fit = () => {
      const width = box.offsetWidth;
      if (!width || width === measured) return;
      measured = width;
      box.style.height = 'auto';
      box.style.height = Math.min(box.scrollHeight + 2, 220) + 'px';
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [text, composer.scope, composerExpanded]);
  const showExpandHint = composerExpanded || text.split('\n').length >= 3 || text.length > 140;

  function recall(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (composerExpanded || completion.active || waiting || blocked || !promptHistory.length ||
      event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
    const box = event.currentTarget;
    const index = historyIdxRef.current;
    if (event.key === 'ArrowUp' && box.selectionStart === 0 && box.selectionEnd === 0 && (!text || index !== null)) {
      if (index === null) historyStashRef.current = text;
      historyIdxRef.current = index === null ? promptHistory.length - 1 : Math.max(0, index - 1);
    } else if (event.key === 'ArrowDown' && index !== null && box.selectionStart === text.length && box.selectionEnd === text.length) {
      historyIdxRef.current = index + 1 < promptHistory.length ? index + 1 : null;
    } else return false;
    const value = historyIdxRef.current === null ? historyStashRef.current : promptHistory[historyIdxRef.current] ?? text;
    edit(value);
    setCaret(value.length);
    requestAnimationFrame(() => box.setSelectionRange(value.length, value.length));
    return true;
  }

  function keyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (ime.isBlocked(e)) { if (e.key === 'Escape') e.stopPropagation(); return; }
    // ⌘⇧S / Ctrl+Shift+S stashes or pops the composer draft (Alma composer_stash.go).
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      stashCurrentOrToggle();
      return;
    }
    if (completion.keyDown(e)) return;
    if (replyQuote && !text && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setReplyQuote(null);
      return;
    }
    if (composerExpanded && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setComposerExpanded(false);
      return;
    }
    if (recall(e)) { e.preventDefault(); return; }
    const submitKey = composerExpanded ? (e.metaKey || e.ctrlKey) && e.key === 'Enter' : ime.isSubmitKey(e);
    if (submitKey && submit) { e.preventDefault(); submit(); }
  }

  return <div className="composer-input-wrap">
    <textarea id="conversation-input" ref={input} rows={2} value={text} readOnly={!!waiting} disabled={blocked && !waiting}
      placeholder={placeholder}
      onChange={e => {
        const nextVal = e.target.value;
        const nextPos = e.target.selectionStart ?? nextVal.length;
        historyIdxRef.current = null;
        edit(nextVal);
        setCaret(nextPos);
      }}
      onPaste={e => {
        if (e.clipboardData?.files?.length) {
          e.preventDefault();
          void attachFileList(e.clipboardData.files);
        }
      }}
      onSelect={e => setCaret(e.currentTarget.selectionStart ?? 0)}
      onClick={e => setCaret(e.currentTarget.selectionStart ?? 0)}
      {...ime.bind}
      onKeyDown={keyDown} />
    {!waiting && !blocked && <button type="button" className={'icon-button composer-expand-btn' + (showExpandHint ? ' is-visible' : '')}
      aria-label={composerExpanded ? uiText("Collapse composer") : uiText("Expand composer")}
      title={composerExpanded ? uiText("Collapse (Esc)") : uiText("Expand writing area")}
      onClick={() => { setComposerExpanded(v => !v); requestAnimationFrame(() => input.current?.focus({ preventScroll: true })); }}>
      <Icon name={composerExpanded ? 'collapse' : 'expand'} size={13} />
    </button>}
  </div>;
}
