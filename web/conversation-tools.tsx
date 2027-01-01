import { uiText } from './i18n/messages.js';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { Activity } from '../src/conversation-presentation.js';
import type { ContextRefItem, StashEntry } from './composer-refs.js';
import { Icon, type IconName } from './icons.js';
import { isImeComposing, useImeGuard } from './platform.js';
import { useOutside } from './ui/index.js';

// ---------------------------------------------------------------------------
// 1. In-Conversation Search Bar (Alma ux12_find.go — ⌘F / header search)
// ---------------------------------------------------------------------------
export function FindInConversationBar({ open, query, matchCount, activeMatch, onQuery, onStep, onClose }: {
  open: boolean;
  query: string;
  matchCount: number;
  activeMatch: number;
  onQuery: (q: string) => void;
  onStep: (delta: 1 | -1) => void;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const ime = useImeGuard();

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
      inputRef.current?.select();
    });
  }, [open]);

  if (!open) return null;

  const hasQ = query.trim().length > 0;
  return (
    <div className="conv-find-bar" role="search" aria-label={uiText("Find in conversation")}>
      <Icon name="search" size={13} />
      <input
        ref={inputRef}
        type="text"
        value={query}
        placeholder={uiText("Find in conversation…")}
        aria-label={uiText("Find in conversation")}
        spellCheck={false}
        autoComplete="off"
        onChange={e => onQuery(e.target.value)}
        {...ime.bind}
        onKeyDown={e => {
          if (ime.isBlocked(e)) { if (e.key === 'Escape') e.stopPropagation(); return; }
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
            return;
          }
          if (e.key === 'Enter' && matchCount > 0) {
            e.preventDefault();
            onStep(e.shiftKey ? -1 : 1);
          }
        }}
      />
      {hasQ && (
        <span className={'conv-find-count' + (matchCount === 0 ? ' none' : '')}>
          {matchCount === 0 ? uiText("No matches") : `${activeMatch + 1} / ${matchCount}`}
        </span>
      )}
      <div className="conv-find-btns">
        <button type="button" className="icon-button" aria-label={uiText("Previous match")} title={uiText("Previous match (Shift+Enter)")} disabled={matchCount === 0} onClick={() => onStep(-1)}>
          <Icon name="arrow-up" size={13} />
        </button>
        <button type="button" className="icon-button" aria-label={uiText("Next match")} title={uiText("Next match (Enter)")} disabled={matchCount === 0} onClick={() => onStep(1)}>
          <Icon name="arrow-down" size={13} />
        </button>
        <button type="button" className="icon-button" aria-label={uiText("Close find")} title={uiText("Close (Esc)")} onClick={onClose}>
          <Icon name="close" size={13} />
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. Right-Edge Turn Navigator Rail (Alma chatview_list.go cvTimeline)
// ---------------------------------------------------------------------------
export interface TurnRailEntry {
  key: string;
  index: number;
  prompt: string;
  answer: string;
  timeLabel: string;
  toolCount: number;
  length: number;
}

export function ConversationTurnRail({ entries, activeIndex, onJump }: {
  entries: readonly TurnRailEntry[];
  activeIndex: number;
  onJump: (index: number) => void;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [hoverTop, setHoverTop] = useState<number>(0);
  const railRef = useRef<HTMLDivElement>(null);

  if (entries.length < 2) return null;

  const lengths = entries.map(e => e.length);
  const minL = Math.min(...lengths), maxL = Math.max(...lengths);
  const tickWidth = (len: number) => {
    if (maxL <= minL) return 14;
    return Math.round(9 + ((len - minL) / (maxL - minL)) * 11);
  };
  const hovered = hoveredIdx !== null ? entries[hoveredIdx] ?? null : null;

  return (
    <nav
      ref={railRef}
      className="conv-turn-rail"
      aria-label={uiText("Conversation outline")}
      onMouseLeave={() => setHoveredIdx(null)}
    >
      <div className="conv-turn-rail-track">
        {entries.map((entry, idx) => {
          const active = idx === activeIndex;
          const hot = idx === hoveredIdx;
          return (
            <button
              key={entry.key}
              type="button"
              className={'conv-turn-tick' + (active ? ' is-active' : '') + (hot ? ' is-hot' : '')}
              aria-label={uiText("Jump to turn {0}: {1}", idx + 1, entry.prompt.slice(0, 60))}
              onMouseEnter={e => {
                setHoveredIdx(idx);
                const railRect = railRef.current?.getBoundingClientRect();
                const btnRect = e.currentTarget.getBoundingClientRect();
                if (railRect) setHoverTop(btnRect.top - railRect.top + btnRect.height / 2);
              }}
              onFocus={() => setHoveredIdx(idx)}
              onClick={() => onJump(idx)}
            >
              <span className="conv-turn-bar" style={{ width: tickWidth(entry.length) + 'px' }} />
            </button>
          );
        })}
      </div>
      {hovered && (
        <div
          className="conv-turn-preview"
          style={{ top: `clamp(12px, ${hoverTop}px, calc(100% - 12px))` }}
          role="tooltip"
        >
          <div className="conv-turn-preview-head">
            <span className="conv-turn-preview-num">{uiText("Turn")} {hovered.index + 1}</span>
            <span className="conv-turn-preview-meta">
              {hovered.toolCount > 0 ? uiText("{0} tool{1} · ", hovered.toolCount, hovered.toolCount === 1 ? '' : 's') : ''}
              {hovered.timeLabel}
            </span>
          </div>
          <p className="conv-turn-preview-prompt">{hovered.prompt}</p>
          {hovered.answer && <p className="conv-turn-preview-answer">{hovered.answer}</p>}
        </div>
      )}
    </nav>
  );
}

// ---------------------------------------------------------------------------
// 3. Queued Follow-Up Messages Panel (Alma composer_queue.go)
// ---------------------------------------------------------------------------
export interface QueuedMessage {
  id: string;
  text: string;
  refs?: ContextRefItem[];
  createdAt: number;
}

export function QueuedMessagesPanel({ queue, answering, onEdit, onMove, onDelete, onSendNow, onClear }: {
  queue: readonly QueuedMessage[];
  answering: boolean;
  onEdit: (id: string, nextText: string) => void;
  onMove: (id: string, dir: -1 | 1) => void;
  onDelete: (id: string) => void;
  onSendNow: () => void;
  onClear: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const ime = useImeGuard();

  if (queue.length === 0) return null;

  function commitEdit(id: string) {
    const trimmed = editDraft.trim();
    if (trimmed) onEdit(id, trimmed);
    setEditingId(null);
  }

  return (
    <div className="composer-queue-card" role="region" aria-label={uiText("Queued follow-up messages")}>
      <div className="composer-queue-head">
        <span className="composer-queue-title">
          <Icon name="clock" size={12} />
          <span>{queue.length} {uiText("queued")} {queue.length === 1 ? 'message' : 'messages'}</span>
        </span>
        <span className="composer-queue-head-actions">
          <button
            type="button"
            className="text-button composer-queue-sendnow"
            title={answering ? uiText("Stop current reply and send the next queued message") : uiText("Send next queued message now")}
            onClick={onSendNow}
          >
            <Icon name="arrow-up" size={12} />
            <span>{answering ? uiText("Stop & send") : uiText("Send now")}</span>
          </button>
          <button type="button" className="icon-button" aria-label={uiText("Clear queue")} title={uiText("Clear queued messages")} onClick={onClear}>
            <Icon name="trash" size={12} />
          </button>
        </span>
      </div>
      <ul className="composer-queue-list">
        {queue.map((item, idx) => {
          const isEditing = editingId === item.id;
          return (
            <li key={item.id} className="composer-queue-row">
              <span className="composer-queue-idx">{idx + 1}</span>
              {isEditing ? (
                <textarea
                  className="composer-queue-edit"
                  rows={2}
                  autoFocus
                  value={editDraft}
                  onChange={e => setEditDraft(e.target.value)}
                  {...ime.bind}
                  onBlur={() => { ime.bind.onBlur(); commitEdit(item.id); }}
                  onKeyDown={e => {
                    if (ime.isBlocked(e)) { if (e.key === 'Escape') e.stopPropagation(); return; }
                    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditingId(null); }
                    else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitEdit(item.id); }
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="composer-queue-text"
                  title={uiText("Click to edit queued message")}
                  onClick={() => { setEditingId(item.id); setEditDraft(item.text); }}
                >
                  <span>{item.text}</span>
                  {item.refs && item.refs.length > 0 && (
                    <small className="composer-queue-refs">+{item.refs.length} {uiText("ref")}{item.refs.length === 1 ? '' : 's'}</small>
                  )}
                </button>
              )}
              {!isEditing && (
                <span className="composer-queue-row-actions">
                  {queue.length > 1 && idx > 0 && (
                    <button type="button" className="icon-button" aria-label={uiText("Move up")} title={uiText("Move up")} onClick={() => onMove(item.id, -1)}>
                      <Icon name="arrow-up" size={11} />
                    </button>
                  )}
                  {queue.length > 1 && idx < queue.length - 1 && (
                    <button type="button" className="icon-button" aria-label={uiText("Move down")} title={uiText("Move down")} onClick={() => onMove(item.id, 1)}>
                      <Icon name="arrow-down" size={11} />
                    </button>
                  )}
                  <button type="button" className="icon-button" aria-label={uiText("Edit queued message")} title={uiText("Edit")} onClick={() => { setEditingId(item.id); setEditDraft(item.text); }}>
                    <Icon name="pencil" size={11} />
                  </button>
                  <button type="button" className="icon-button" aria-label={uiText("Remove queued message")} title={uiText("Remove")} onClick={() => onDelete(item.id)}>
                    <Icon name="close" size={11} />
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 4. Prompt Stash Bar (Alma composer_stash.go)
// ---------------------------------------------------------------------------
function relativeAge(ms: number): string {
  const diff = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return uiText("just now");
  if (mins < 60) return uiText("{0}m ago", mins);
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return uiText("{0}h ago", hrs);
  return uiText("{0}d ago", Math.floor(hrs / 24));
}

export function PromptStashBar({ entries, open, onToggle, onRestore, onDelete }: {
  entries: readonly StashEntry[];
  open: boolean;
  onToggle: () => void;
  onRestore: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  if (entries.length === 0) return null;
  return (
    <div className="composer-stash-card" role="region" aria-label={uiText("Stashed drafts")}>
      <button type="button" className="composer-stash-head" aria-expanded={open} onClick={onToggle}>
        <Icon name="bookmark" size={12} />
        <span className="composer-stash-title">{entries.length} {uiText("stashed")} {entries.length === 1 ? 'draft' : 'drafts'}</span>
        <span className="composer-stash-preview">{!open ? entries[0]!.text.replace(/\s+/g, ' ').slice(0, 64) : ''}</span>
        <span className={'composer-stash-chev' + (open ? ' open' : '')} aria-hidden="true"><Icon name="chevron" size={11} /></span>
      </button>
      {open && (
        <ul className="composer-stash-list">
          {entries.map(entry => (
            <li key={entry.id} className="composer-stash-row">
              <button type="button" className="composer-stash-item" title={uiText("Restore draft into composer")} onClick={() => onRestore(entry.id)}>
                <span className="composer-stash-text">{entry.text.replace(/\s+/g, ' ')}</span>
                <small>{relativeAge(entry.at)}</small>
              </button>
              <button type="button" className="icon-button" aria-label={uiText("Delete stashed draft")} title={uiText("Delete")} onClick={() => onDelete(entry.id)}>
                <Icon name="close" size={11} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 5. Clickable File Resource Cards on Assistant Turns (Alma msgResourceCard)
// ---------------------------------------------------------------------------
export interface TurnFileResource {
  path: string;
  action: 'write' | 'edit' | 'move';
}

export function extractTurnResources(activities: readonly Activity[]): TurnFileResource[] {
  const byPath = new Map<string, TurnFileResource>();
  for (const act of activities) {
    if (act.outcome === 'failed' || act.outcome === 'rejected') continue;
    if (act.action !== 'write' && act.action !== 'edit' && act.action !== 'move') continue;
    const raw = (act.location || act.target || '').trim();
    if (!raw || raw.startsWith('-') || raw.includes('\n')) continue;
    // Only surface clean relative/project paths or file-like paths.
    if (!/[./\\]/.test(raw)) continue;
    const prev = byPath.get(raw);
    if (!prev || act.action === 'write') {
      byPath.set(raw, { path: raw, action: act.action });
    }
  }
  return [...byPath.values()].slice(0, 8);
}

function fileIconFor(path: string): IconName {
  const lower = path.toLowerCase();
  if (/\.(csv|tsv|xlsx|xls|parquet|rds|rda|rdata|h5ad?)$/i.test(lower)) return 'table';
  if (/\.(png|jpe?g|svg|gif|webp|pdf)$/i.test(lower)) return 'image';
  if (/\.(r|rmd|qmd|py|ipynb|sh|bash|ts|tsx|js|jsx|sql|rs|go|json|ya?ml|toml)$/i.test(lower)) return 'code';
  if (/\.(md|markdown|txt|rst|tex|bib|docx|html)$/i.test(lower)) return 'document';
  return 'file';
}

export function TurnResourceCards({ resources, onPath, onReviewPath }: {
  resources: readonly TurnFileResource[];
  onPath?: (path: string) => void;
  onReviewPath?: (path: string) => void;
}) {
  if (!resources.length) return null;
  return (
    <div className="turn-resources" role="group" aria-label={uiText("Files changed in this reply")}>
      {resources.map(res => {
        const name = res.path.split('/').at(-1) ?? res.path;
        const dir = res.path.includes('/') ? res.path.slice(0, res.path.lastIndexOf('/')) : '';
        const tag = res.action === 'write' ? uiText("Written") : res.action === 'move' ? uiText("Moved") : uiText("Edited");
        return (
          <div key={res.path} className="turn-resource-wrap">
            <button
              type="button"
              className="turn-resource-card"
              title={onPath ? uiText("Open {0} in Studio", res.path) : res.path}
              onClick={() => onPath?.(res.path)}
            >
              <span className="turn-resource-icon" aria-hidden="true">
                <Icon name={fileIconFor(res.path)} size={14} />
              </span>
              <span className="turn-resource-info">
                <span className="turn-resource-name">{name}</span>
                <span className="turn-resource-sub">
                  {dir ? `${dir} · ` : ''}{tag}
                </span>
              </span>
              {onPath && <span className="turn-resource-open" aria-hidden="true"><Icon name="arrow-up-right" size={13} /></span>}
            </button>
            {onReviewPath && (
              <button
                type="button"
                className="icon-button turn-resource-review"
                aria-label={uiText("Review {0}", name)}
                title={uiText("Open {0} & stick a review note", name)}
                onClick={() => onReviewPath(res.path)}
              >
                <Icon name="sticky-plus" size={13} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 6. Header More (`⋯`) Menu + Markdown Export (Alma ux37_copy_thread + turnfold)
// ---------------------------------------------------------------------------
export function formatConversationMarkdown(title: string, agentName: string, entries: ReadonlyArray<{ prompt: string; answer: string; at?: string }>): string {
  const lines: string[] = [];
  if (title.trim()) lines.push(`# ${title.trim()}`);
  for (const e of entries) {
    if (e.prompt.trim()) {
      lines.push('', '## You', '', e.prompt.trim());
    }
    if (e.answer.trim()) {
      lines.push('', `## ${agentName || 'Assistant'}`, '', e.answer.trim());
    }
  }
  return lines.join('\n').trim() + '\n';
}

export function ConversationMoreMenu({ keepAnswer, toggleKeep, openId, hasTurns, hasWork, allWorkExpanded, onFind, onToggleAllWork, onCopyMarkdown, onExportMarkdown, onRename, onAll }: {
  openId: string | null;
  hasTurns: boolean;
  hasWork: boolean;
  allWorkExpanded: boolean;
  onFind: () => void;
  onToggleAllWork: () => void;
  onCopyMarkdown: () => void;
  onExportMarkdown: () => void;
  keepAnswer: boolean;
  toggleKeep: () => void;
  onRename?: () => void;
  onAll?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  useOutside(open, rootRef, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !isImeComposing(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setOpen(false);
        btnRef.current?.focus({ preventScroll: true });
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  return (
    <div ref={rootRef} className="conv-more-wrap">
      <button
        ref={btnRef}
        type="button"
        className="icon-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={uiText("Conversation actions")}
        title={uiText("Conversation actions")}
        onClick={() => setOpen(v => !v)}
      >
        <Icon name="more-vertical" size={15} />
      </button>
      {open && (
        <div className="conv-more-pop" role="menu" aria-label={uiText("Conversation actions")}>
          <button type="button" role="menuitemcheckbox" aria-checked={keepAnswer} className="conv-more-item" onClick={() => { setOpen(false); toggleKeep(); }}>
            <Icon name={keepAnswer ? "check" : "file"} size={14} /><span>{uiText("Save the next long reply")}</span>
          </button>
          {openId && hasTurns && (
            <button type="button" role="menuitem" className="conv-more-item" onClick={() => { setOpen(false); onFind(); }}>
              <Icon name="search" size={14} /><span>{uiText("Find in conversation")}</span><kbd>⌘F</kbd>
            </button>
          )}
          {openId && hasWork && (
            <button type="button" role="menuitem" className="conv-more-item" onClick={() => { setOpen(false); onToggleAllWork(); }}>
              <Icon name="layers" size={14} /><span>{allWorkExpanded ? uiText("Collapse all tool steps") : uiText("Expand all tool steps")}</span>
            </button>
          )}
          {openId && onRename && (
            <button type="button" role="menuitem" className="conv-more-item" onClick={() => { setOpen(false); onRename(); }}>
              <Icon name="pencil" size={14} /><span>{uiText("Rename conversation")}</span>
            </button>
          )}
          {openId && hasTurns && (
            <>
              <div className="conv-more-divider" role="separator" />
              <button type="button" role="menuitem" className="conv-more-item" onClick={() => {
                onCopyMarkdown();
                setCopiedNotice(true);
                setTimeout(() => { setCopiedNotice(false); setOpen(false); }, 650);
              }}>
                <Icon name={copiedNotice ? 'check' : 'copy'} size={14} /><span>{copiedNotice ? uiText("Copied Markdown") : uiText("Copy as Markdown")}</span>
              </button>
              <button type="button" role="menuitem" className="conv-more-item" onClick={() => { setOpen(false); onExportMarkdown(); }}>
                <Icon name="download" size={14} /><span>{uiText("Export Markdown (.md)")}</span>
              </button>
            </>
          )}
          {onAll && (
            <>
              <div className="conv-more-divider" role="separator" />
              <button type="button" role="menuitem" className="conv-more-item" onClick={() => { setOpen(false); onAll(); }}>
                <Icon name="list" size={14} /><span>{uiText("All conversations")}</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 7. Floating Text-Selection Quote Pill (Alma messages_chrome_select.go)
// ---------------------------------------------------------------------------
export function SelectionQuoteButton({ containerRef, agentName, onQuote }: {
  containerRef: React.RefObject<HTMLElement | null>;
  agentName: string;
  onQuote: (author: string, excerpt: string) => void;
}) {
  const [sel, setSel] = useState<{ text: string; author: string; left: number; top: number } | null>(null);

  useEffect(() => {
    const update = () => {
      const root = containerRef.current;
      const selection = window.getSelection();
      if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) {
        setSel(null);
        return;
      }
      const text = selection.toString().trim();
      if (text.length < 2) { setSel(null); return; }
      const range = selection.getRangeAt(0);
      const common = range.commonAncestorContainer;
      if (!root.contains(common)) { setSel(null); return; }
      const el = common.nodeType === Node.ELEMENT_NODE ? (common as HTMLElement) : common.parentElement;
      if (el?.closest('input, textarea, .composer-box')) { setSel(null); return; }
      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) { setSel(null); return; }
      const inPerson = Boolean(el?.closest('.turn-person'));
      const left = Math.max(56, Math.min(rect.left + rect.width / 2, window.innerWidth - 56));
      const top = Math.max(44, rect.top - 8);
      setSel({ text: text.slice(0, 600), author: inPerson ? 'You' : agentName, left, top });
    };
    const onMouseUp = () => setTimeout(update, 10);
    const onScroll = () => setSel(null);
    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('keyup', onMouseUp);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('keyup', onMouseUp);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [containerRef, agentName]);

  if (!sel) return null;

  return createPortal(
    <button
      type="button"
      className="conv-sel-quote-pill"
      style={{ position: 'fixed', left: sel.left, top: sel.top }}
      onMouseDown={e => {
        e.preventDefault();
        onQuote(sel.author, sel.text);
        window.getSelection()?.removeAllRanges();
        setSel(null);
      }}
    >
      <Icon name="quote" size={12} />
      <span>{uiText("Quote in reply")}</span>
    </button>,
    document.body,
  );
}
