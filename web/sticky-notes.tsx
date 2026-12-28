import { getLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { describeAnchor, EPISTEMIC_STANCES, suggestEpistemicStance, type EpistemicStance } from '@rho-workspace/plugin-annotations/ui';
import type { BrowserClient } from '../src/browser.js';
import { ProviderMark } from './brand-marks.js';
import { Icon } from './icons.js';
import { isImeComposing, useImeGuard } from './platform.js';
import { ShellContext } from './shell-services.js';
import { useStudioCollab, type NoteDelivery } from './studio-collab.js';
import './sticky-notes.css';

function shortClock(iso: string | undefined): string {
  if (!iso) return '';
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  if (ms < 45_000) return uiText("just now");
  if (ms < 3_600_000) return `${Math.max(1, Math.floor(ms / 60_000))}m`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h`;
  return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export interface StickyProvenance {
  state: 'exact' | 'relocated' | 'projected' | 'outdated' | 'filtered-out' | 'missing';
  summary?: string;
  diffs?: ReadonlyArray<{ rowLabel: string; column: string; before: unknown; after: unknown }>;
}

export interface StickyAnchorSpot {
  /** Viewport coordinates of the anchor element (e.g. from element.getBoundingClientRect()). */
  left: number;
  top: number;
  right: number;
  bottom: number;
  placement?: 'right' | 'below' | 'left';
}

export function spotFromElement(el: Element | null | undefined, placement: 'right' | 'below' | 'left' = 'right'): StickyAnchorSpot {
  if (!el) {
    const w = typeof window !== 'undefined' ? window.innerWidth : 1280;
    return { left: w - 320, top: 112, right: w - 300, bottom: 132, placement: 'below' };
  }
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, placement };
}

export function spotFromPoint(x: number, y: number, placement: 'right' | 'below' | 'left' = 'right'): StickyAnchorSpot {
  return { left: x, top: y, right: x + 4, bottom: y + 4, placement };
}

// A pointer shortcut is transient. Keep the selection in its owner and only
// transfer focus once the person actually asks to write a note.
export function useQuickNote<T extends { spot: StickyAnchorSpot }>(active: boolean, revision: unknown) {
  const [target, setTarget] = useState<T | null>(null);
  // A selection can be dismissed before the editor has laid out its new
  // caret. Cancel that measurement too, or it will reopen the shortcut.
  const pending = useRef(0);
  const dismiss = useCallback(() => {
    cancelAnimationFrame(pending.current);
    pending.current = 0;
    setTarget(null);
  }, []);
  const afterLayout = useCallback((offer: () => void) => {
    cancelAnimationFrame(pending.current);
    pending.current = requestAnimationFrame(() => { pending.current = 0; offer(); });
  }, []);
  useLayoutEffect(() => {
    dismiss();
    if (!active) return;
    const hide = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('.rho-quick-note') &&
        !(e instanceof KeyboardEvent && e.key === 'Escape')) return;
      dismiss();
    };
    const events = ['pointerdown', 'keydown', 'beforeinput', 'compositionstart', 'scroll', 'resize', 'blur'];
    for (const event of events) window.addEventListener(event, hide, true);
    return () => {
      cancelAnimationFrame(pending.current);
      for (const event of events) window.removeEventListener(event, hide, true);
    };
  }, [active, revision, dismiss]);
  function action(open: (item: T) => void, detail?: string) {
    if (!active || !target) return null;
    const at = target.spot;
    return createPortal(<button type="button" className="rho-quick-note" data-sticky-pin="true"
      style={{ left: Math.max(8, Math.min(innerWidth - 158, at.left + 8)), top: at.bottom + 48 > innerHeight ? Math.max(8, at.top - 44) : at.bottom + 9 }}
      onPointerDown={e => { e.preventDefault(); e.stopPropagation(); }}
      onClick={e => { e.stopPropagation(); setTarget(null); open(target); }}>
      <Icon name="sticky-plus" size={14}/>{uiText("Add note")}{detail && <small>{detail}</small>}
    </button>, document.body);
  }
  return { target, setTarget, action, afterLayout, dismiss };
}

function computePopoverCoords(
  spot: StickyAnchorSpot | null | undefined,
  cardWidth: number,
  cardHeight: number,
  stackIndex = 0,
): { left: number; top: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const pad = 12;
  if (!spot) {
    return {
      left: Math.max(pad, vw - cardWidth - 28 - stackIndex * 18),
      top: Math.min(vh - cardHeight - pad, 118 + stackIndex * 24),
    };
  }
  const placement = spot.placement ?? 'right';
  let left = spot.right + 10;
  let top = spot.top - 6;

  if (placement === 'below') {
    left = spot.left - 8;
    top = spot.bottom + 8;
    if (top + cardHeight > vh - pad && spot.top - cardHeight - 8 >= pad) {
      top = spot.top - cardHeight - 8;
    }
  } else if (placement === 'left') {
    left = spot.left - cardWidth - 10;
    if (left < pad) left = spot.right + 10;
  } else {
    if (left + cardWidth > vw - pad) {
      const tryLeft = spot.left - cardWidth - 10;
      left = tryLeft >= pad ? tryLeft : vw - cardWidth - pad;
    }
  }

  left = Math.max(pad, Math.min(vw - cardWidth - pad, left));
  top = Math.max(52, Math.min(vh - Math.min(cardHeight, vh - 64) - pad, top));
  return { left, top };
}

type InitialHandoff = NoteDelivery | { mode: 'failed'; message: string };

const handoffReceipts = {
  dispatched: { get shortText() { return uiText("Sent to Agent"); }, get title() { return uiText("Message sent to the conversation"); } },
  copied: { get shortText() { return uiText("Prompt copied"); }, get title() { return uiText("Paste the prompt into your Agent conversation."); } },
  requested: { get shortText() { return uiText("Requested"); }, get title() { return uiText("Handoff requested. Check the conversation to confirm delivery."); } },
};

function deliveryReceipt(thread: any, agentInfo: (p: string) => { name: string; markName: string; isAgent: boolean }, delivery: NoteDelivery | null) {
  const messages: any[] = Array.isArray(thread.messages) ? thread.messages : [];
  const first = messages[0];
  const isAgentAuthored = typeof first?.author === 'string' && first.author.startsWith('agent:');
  if (isAgentAuthored) {
    return {
      tone: 'agent' as const,
      shortText: uiText("Note · not computed"),
      title: uiText("Agent explanation note — not a computed scientific result"),
      who: agentInfo(first.author),
    };
  }
  const agentReply = [...messages].reverse().find(m => typeof m.author === 'string' && m.author.startsWith('agent:'));
  if (agentReply) {
    const who = agentInfo(agentReply.author);
    return {
      tone: 'replied' as const,
      shortText: uiText("Replied · {0}", shortClock(agentReply.at)),
      title: uiText("Replied by {0}", who.name),
      who,
    };
  }
  const activeClaim = thread.claim && typeof thread.claim.expiresAt === 'string' && Date.parse(thread.claim.expiresAt) > Date.now()
    ? thread.claim
    : null;
  if (activeClaim) {
    const who = agentInfo(activeClaim.label || activeClaim.principal);
    return {
      tone: 'read' as const,
      shortText: uiText("Claimed by {0}", activeClaim.label || who.name),
      title: uiText("Claimed by {0} ({1}) · non-blocking advisory lease", activeClaim.label || who.name, shortClock(activeClaim.claimedAt)),
      who,
    };
  }
  const reads: Array<{ principal: string; at: string; versionRead: number }> = Array.isArray(thread.reads) ? thread.reads : [];
  const latestRead = [...reads].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  if (latestRead) {
    const who = agentInfo(latestRead.principal);
    return {
      tone: 'read' as const,
      shortText: uiText("Read by {0}", who.name),
      title: uiText("Read by {0} ({1})", who.name, shortClock(latestRead.at)),
      who,
    };
  }
  if (thread.handoff?.requestedAt) {
    // A saved request alone cannot establish whether a conversation accepted it.
    const mode = delivery && delivery.version === thread.version ? delivery.mode : 'requested';
    return { tone: 'handed' as const, ...handoffReceipts[mode], who: null };
  }
  return {
    tone: 'open' as const,
    shortText: uiText("Shared"),
    title: uiText("Visible to connected Agents in this workspace"),
    who: null,
  };
}

function fmtDiffVal(v: unknown): string {
  if (v === null || v === undefined) return 'NA';
  if (typeof v === 'number') return Math.abs(v) >= 1e4 || (v !== 0 && Math.abs(v) < 1e-3) ? v.toExponential(2) : String(Number(v.toPrecision(4)));
  return String(v);
}

/**
 * Small tactile Post-it pin rendered directly at an anchored column header, table row,
 * code line, or figure region. Hovering previews the note; clicking unfolds it in place.
 */
export function StickyPinButton({
  count = 1,
  isAgent = false,
  active = false,
  hasReply = false,
  preview,
  label,
  className = '',
  onClick,
}: {
  count?: number;
  isAgent?: boolean;
  active?: boolean;
  hasReply?: boolean;
  preview?: string;
  label?: string;
  className?: string;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      data-sticky-pin="true"
      className={
        'rho-sticky-pin' +
        (isAgent ? ' agent' : ' human') +
        (active ? ' active' : '') +
        (hasReply ? ' has-reply' : '') +
        (className ? ' ' + className : '')
      }
      title={preview || label || uiText("Open sticky note")}
      aria-label={label || uiText("Open sticky note")}
      onClick={e => {
        e.stopPropagation();
        onClick(e);
      }}
    >
      <Icon name="sticky" size={12} stroke={1.75} />
      {count > 1 && <span className="rho-sticky-pin-count">{count}</span>}
      {hasReply && count <= 1 && <span className="rho-sticky-pin-dot" aria-hidden="true" />}
    </button>
  );
}

/**
 * Tactile paper-like sticky note card.
 * - Warm yellow Post-it material for human notes; soft slate-lavender for Agent notes.
 * - No permanent gray <input> boxes: clean prose front and center; click own text to edit directly in place.
 * - Draggable top strip + 📌 Pin-on-screen toggle + ✓ Resolve + 🗑 Tear off (annotation.delete).
 */
export function StickyNoteCard({
  thread,
  initialHandoff,
  projectId,
  client,
  principalId,
  provenance,
  anchorLabel,
  currentPath,
  spot,
  pinnedOnScreen = false,
  stackIndex = 0,
  style,
  onTogglePinOnScreen,
  onClose,
  onDeleted,
  onFocusAnchor,
  onOpenResource,
}: {
  thread: any;
  initialHandoff?: InitialHandoff;
  projectId: string;
  client: BrowserClient;
  principalId?: string;
  provenance?: StickyProvenance | null;
  anchorLabel?: string;
  currentPath?: string | null;
  spot?: StickyAnchorSpot | null;
  pinnedOnScreen?: boolean;
  stackIndex?: number;
  style?: CSSProperties;
  onTogglePinOnScreen?: (forcePinned?: boolean) => void;
  onClose?: () => void;
  onDeleted?: (annotationId: string) => void;
  onFocusAnchor?: () => void;
  onOpenResource?: (ref: { id: string; version: string }) => void;
}) {
  const collab = useStudioCollab();
  const shell = useContext(ShellContext);
  const cardRef = useRef<HTMLElement>(null);
  const replyInputRef = useRef<HTMLTextAreaElement>(null);
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyText, setReplyText] = useState('');
  const editIme = useImeGuard();
  const replyIme = useImeGuard();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialHandoff?.mode === 'failed' ? initialHandoff.message : '');
  const [delivery, setDelivery] = useState<NoteDelivery | null>(initialHandoff?.mode === 'failed' ? null : initialHandoff ?? null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [dragOffset, setDragOffset] = useState<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const [dragging, setDragging] = useState(false);
  const [basePos, setBasePos] = useState<{ left: number; top: number } | null>(() =>
    spot !== undefined ? computePopoverCoords(spot, 276, 210, stackIndex) : null,
  );

  const isFloating = spot !== undefined;

  useLayoutEffect(() => {
    if (!isFloating) return;
    const h = cardRef.current?.offsetHeight || 210;
    const w = cardRef.current?.offsetWidth || 276;
    setBasePos(computePopoverCoords(spot, w, h, stackIndex));
  }, [isFloating, spot, stackIndex, thread.messages?.length, replyOpen, error]);

  useEffect(() => {
    if (replyOpen) replyInputRef.current?.focus();
  }, [replyOpen]);

  const messages: any[] = Array.isArray(thread.messages) ? thread.messages : [];
  const first = messages[0];
  const isAgentNote = typeof first?.author === 'string' && first.author.startsWith('agent:');
  const isResolved = thread.status === 'resolved';
  const receipt = deliveryReceipt(thread, collab.agentInfo, delivery);
  const label = anchorLabel ?? describeAnchor(thread);
  const firstAuthor = first ? collab.agentInfo(first.author) : { name: uiText("You"), markName: 'You', isAgent: false };

  function startDrag(e: React.PointerEvent<HTMLElement>) {
    if (!isFloating) return;
    if ((e.target as HTMLElement).closest('button, a, textarea, input')) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { ...dragOffset };
    let moved = false;
    setDragging(true);

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 4) {
        moved = true;
        if (!pinnedOnScreen) onTogglePinOnScreen?.(true);
      }
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const w = cardRef.current?.offsetWidth || 276;
      const h = cardRef.current?.offsetHeight || 180;
      const bx = basePos?.left ?? 0;
      const by = basePos?.top ?? 0;
      const clampedLeft = Math.max(10, Math.min(vw - w - 10, bx + orig.dx + dx));
      const clampedTop = Math.max(46, Math.min(vh - Math.min(h, vh - 58) - 10, by + orig.dy + dy));
      setDragOffset({ dx: clampedLeft - bx, dy: clampedTop - by });
    };
    const onUp = () => {
      setDragging(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  async function sendReply() {
    const trimmed = replyText.trim();
    if (!trimmed || !first || busy) return;
    setBusy(true); setError('');
    try {
      await client.call('annotation.reply', {
        projectId,
        annotationId: thread.annotationId,
        expectedVersion: thread.version,
        changeId: 'reply-' + crypto.randomUUID().slice(0, 12),
        replyTo: first.id,
        text: trimmed,
      } as never);
      setReplyText('');
      setReplyOpen(false);
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not post reply."));
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(messageId: string, originalText: string) {
    const trimmed = editDraft.trim();
    if (!trimmed || busy) return;
    if (trimmed === originalText.trim()) {
      setEditingId(null);
      return;
    }
    setBusy(true); setError('');
    try {
      await client.call('annotation.update', {
        projectId,
        annotationId: thread.annotationId,
        expectedVersion: thread.version,
        changeId: 'edit-' + crypto.randomUUID().slice(0, 12),
        editMessage: { messageId, text: trimmed },
      } as never);
      setEditingId(null);
      setEditDraft('');
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not edit note."));
    } finally {
      setBusy(false);
    }
  }

  async function toggleResolve() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await client.call('annotation.update', {
        projectId,
        annotationId: thread.annotationId,
        expectedVersion: thread.version,
        changeId: 'status-' + crypto.randomUUID().slice(0, 12),
        status: isResolved ? 'open' : 'resolved',
        pinned: isResolved,
      } as never);
      if (!isResolved) onClose?.();
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not update note."));
    } finally {
      setBusy(false);
    }
  }

  async function tearOffDelete() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await client.call('annotation.delete', {
        projectId,
        annotationId: thread.annotationId,
        expectedVersion: thread.version,
        changeId: 'del-' + crypto.randomUUID().slice(0, 12),
      } as never);
      onDeleted?.(thread.annotationId);
      onClose?.();
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not remove sticky note."));
      setBusy(false);
    }
  }

  async function handoff() {
    if (busy) return;
    setBusy(true); setError(''); setDelivery(null);
    try {
      setDelivery(await collab.handoffNote(thread));
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not hand note to Agent."));
    } finally {
      setBusy(false);
    }
  }

  const computedStyle: CSSProperties = isFloating && basePos
    ? (() => {
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
        const w = cardRef.current?.offsetWidth || 276;
        const h = cardRef.current?.offsetHeight || 180;
        const left = Math.max(10, Math.min(vw - w - 10, basePos.left + dragOffset.dx));
        const top = Math.max(46, Math.min(vh - Math.min(h, vh - 58) - 10, basePos.top + dragOffset.dy));
        const originX = spot ? Math.max(0, Math.min(w, Math.round((spot.left + spot.right) / 2 - left))) : 0;
        const originY = spot ? Math.max(0, Math.min(h, Math.round((spot.top + spot.bottom) / 2 - top))) : 0;
        return {
          position: 'fixed',
          left,
          top,
          transformOrigin: `${originX}px ${originY}px`,
          zIndex: dragging ? 72 : pinnedOnScreen ? 64 : 66,
          ...style,
        };
      })()
    : style ?? {};

  const card = (
    <article
      ref={cardRef}
      data-sticky-popover="true"
      className={
        'rho-postit' +
        (isAgentNote ? ' agent' : ' human') +
        (isResolved ? ' resolved' : '') +
        (isFloating ? ' floating' : '') +
        (pinnedOnScreen ? ' canvas-pinned' : '') +
        (dragging ? ' dragging' : '')
      }
      style={computedStyle}
      aria-label={uiText("Sticky note on {0}", label)}
    >
      <header className="rho-postit-top" onPointerDown={startDrag}>
        <span className="rho-postit-who">
          {firstAuthor.isAgent ? (
            <>
              <span className="rho-postit-mark"><ProviderMark name={firstAuthor.markName} size={13} /></span>
              <strong>{firstAuthor.name}</strong>
            </>
          ) : (
            <>
              <span className="rho-postit-dot" aria-hidden="true" />
              <strong>{uiText("You")}</strong>
            </>
          )}
        </span>
        {thread.stance && (
          <span className={`rho-postit-stance stance-${thread.stance}`} title={uiText("Human intent stance: {0}", thread.stance)}>
            {thread.stance}
          </span>
        )}
        <button
          type="button"
          className="rho-postit-anchor"
          title={uiText("Jump to {0}", label)}
          onClick={onFocusAnchor}
        >
          {label}
        </button>
        <div className="rho-postit-tools">
          {onTogglePinOnScreen && (
            <button
              type="button"
              className={'rho-postit-tool' + (pinnedOnScreen ? ' active' : '')}
              title={pinnedOnScreen ? uiText("Unpin from screen") : uiText("Keep pinned open on screen (drag bar to move)")}
              aria-label={pinnedOnScreen ? uiText("Unpin from screen") : uiText("Keep pinned open on screen")}
              aria-pressed={pinnedOnScreen}
              onClick={() => onTogglePinOnScreen()}
            >
              <Icon name="pin" size={12} />
            </button>
          )}
          <button
            type="button"
            className="rho-postit-tool"
            title={isResolved ? uiText("Reopen sticky note") : uiText("Resolve & archive sticky note")}
            aria-label={isResolved ? uiText("Reopen sticky note") : uiText("Resolve sticky note")}
            disabled={busy}
            onClick={() => void toggleResolve()}
          >
            <Icon name={isResolved ? 'restore' : 'check'} size={12} />
          </button>
          <button
            type="button"
            className="rho-postit-tool danger"
            title={uiText("Tear off (delete sticky note)")}
            aria-label={uiText("Delete sticky note")}
            disabled={busy}
            onClick={() => void tearOffDelete()}
          >
            <Icon name="trash" size={12} />
          </button>
          {onClose && (
            <button
              type="button"
              className="rho-postit-tool"
              title={uiText("Fold back into pin (Esc)")}
              aria-label={uiText("Fold sticky note")}
              onClick={onClose}
            >
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
      </header>

      {provenance && provenance.state !== 'exact' && (
        <div className={'rho-postit-prov state-' + provenance.state}>
          <span>
            {provenance.summary ?? (
              provenance.state === 'relocated' ? uiText("Relocated after file edit")
                : provenance.state === 'projected' ? uiText("Projected from prior version")
                : provenance.state === 'filtered-out' ? uiText("Anchored rows absent in current view")
                : uiText("Source changed since anchored version")
            )}
          </span>
          {provenance.diffs && provenance.diffs.length > 0 && (
            <span className="rho-postit-diffs">
              {provenance.diffs.slice(0, 3).map((d, i) => (
                <code key={i}>{d.rowLabel} {d.column}: {fmtDiffVal(d.before)} → {fmtDiffVal(d.after)}</code>
              ))}
            </span>
          )}
        </div>
      )}

      <div className="rho-postit-body">
        {messages.map((m, idx) => {
          const who = collab.agentInfo(m.author);
          const isMine = !who.isAgent && (!principalId || m.author === principalId || m.author === 'browser:local' || (principalId === 'browser:local' && m.author === 'operator'));
          const isEditing = editingId === m.id;
          const rawText = String(m.draft?.text ?? '');
          return (
            <div key={m.id} className={'rho-postit-msg' + (idx > 0 ? ' reply' : '') + (who.isAgent ? ' agent' : '')}>
              {idx > 0 && (
                <div className="rho-postit-reply-head">
                  {who.isAgent ? <ProviderMark name={who.markName} size={12} /> : <span className="rho-postit-dot" aria-hidden="true" />}
                  <strong>{who.name}</strong>
                  <time>{shortClock(m.at)}</time>
                </div>
              )}
              {isEditing ? (
                <div className="rho-postit-inline-edit">
                  <textarea
                    rows={Math.min(6, Math.max(2, editDraft.split('\n').length))}
                    autoFocus
                    value={editDraft}
                    onChange={e => setEditDraft(e.target.value)}
                    {...editIme.bind}
                    onKeyDown={e => {
                      if (editIme.isBlocked(e)) {
                        if (e.key === 'Escape') e.stopPropagation();
                        return;
                      }
                      if (editIme.isSubmitKey(e)) {
                        e.preventDefault();
                        void saveEdit(m.id, rawText);
                      } else if (editIme.isEscape(e)) {
                        e.preventDefault();
                        e.stopPropagation();
                        setEditingId(null);
                      }
                    }}
                  />
                  <div className="rho-postit-inline-actions">
                    <span className="rho-postit-micro-hint">{uiText("Enter to save · Esc")}</span>
                    <button type="button" className="rho-postit-link" onClick={() => setEditingId(null)}>{uiText("Cancel")}</button>
                    <button type="button" className="rho-postit-btn" disabled={busy || !editDraft.trim()} onClick={() => void saveEdit(m.id, rawText)}>{uiText("Save")}</button>
                  </div>
                </div>
              ) : (
                <p
                  className={'rho-postit-text' + (isMine && !isResolved ? ' editable' : '')}
                  title={isMine && !isResolved ? uiText("Click to edit note") : undefined}
                  onClick={() => {
                    if (isMine && !isResolved) {
                      setEditingId(m.id);
                      setEditDraft(rawText);
                    }
                  }}
                >
                  {rawText}
                  {m.editedAt && <span className="rho-postit-edited"> {uiText("· edited")}</span>}
                </p>
              )}
              {Array.isArray(m.resources) && m.resources.length > 0 && (
                <div className="rho-postit-links">
                  {m.resources.map((r: { id: string; version: string }) => (
                    <button
                      key={r.id + r.version}
                      type="button"
                      className="rho-postit-res"
                      onClick={() => onOpenResource?.(r)}
                    >
                      <Icon name="file" size={11} />
                      {uiText("Result ·")} {r.version.slice(0, 7)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {replyOpen && !isResolved && (
          <div className="rho-postit-reply-box">
            <textarea
              ref={replyInputRef}
              rows={2}
              placeholder={uiText("Add a note or reply… (Enter to post)")}
              value={replyText}
              disabled={busy}
              onChange={e => setReplyText(e.target.value)}
              {...replyIme.bind}
              onKeyDown={e => {
                if (replyIme.isBlocked(e)) {
                  if (e.key === 'Escape') e.stopPropagation();
                  return;
                }
                if (replyIme.isSubmitKey(e)) {
                  e.preventDefault();
                  void sendReply();
                } else if (replyIme.isEscape(e)) {
                  e.preventDefault();
                  e.stopPropagation();
                  setReplyOpen(false);
                  setReplyText('');
                }
              }}
            />
            <div className="rho-postit-inline-actions">
              <button type="button" className="rho-postit-link" onClick={() => { setReplyOpen(false); setReplyText(''); }}>{uiText("Cancel")}</button>
              <button type="button" className="rho-postit-btn" disabled={busy || !replyText.trim()} onClick={() => void sendReply()}>
                {uiText("Post")}
              </button>
            </div>
          </div>
        )}
      </div>

      {error && <p className="rho-postit-err" role="alert">{error}</p>}

      <footer className="rho-postit-foot">
        <div className="rho-postit-foot-left">
          {!isResolved && !replyOpen && (
            <button type="button" className="rho-postit-link" onClick={() => setReplyOpen(true)}>
              {uiText("Reply")}
            </button>
          )}
          {!isAgentNote && !isResolved && receipt.tone !== 'replied' && (
            <button
              type="button"
              className="rho-postit-link accent"
              disabled={busy}
              title={uiText("Send to active Agent or copy wakeup prompt")}
              onClick={() => void handoff()}
            >
              {thread.handoff ? uiText("Nudge Agent") : uiText("Ask Agent")}
            </button>
          )}
          {thread.anchor?.path && thread.anchor.path !== currentPath && thread.anchor?.kind !== 'document' && isAgentNote && (
            <button type="button" className="rho-postit-link" onClick={() => collab.openPath(thread.anchor.path)}>
              {uiText("Open file")}
            </button>
          )}
          {shell?.openReview && (
            <button
              type="button"
              className="rho-postit-link"
              title={uiText("Open in review drawer (decisions, snapshots & evidence export)")}
              onClick={() => shell.openReview!(thread.annotationId)}
            >
              {getLanguage().t.review}
            </button>
          )}
        </div>
        <span className={'rho-postit-receipt tone-' + receipt.tone} role="status" title={receipt.title}>
          <span className="rho-postit-receipt-dot" aria-hidden="true" />
          <span>{receipt.shortText}</span>
        </span>
      </footer>
    </article>
  );

  return isFloating && typeof document !== 'undefined' ? createPortal(card, document.body) : card;
}

/**
 * Blank warm sticky-note slip that pops directly next to the target cell/row/column/line/region.
 * - Enter sticks immediately; Esc cancels.
 * - Clicking outside discards when blank, or auto-sticks when text was already written.
 */
export function StickyNoteComposer({
  projectId,
  client,
  anchor,
  anchorLabel,
  defaultKind = 'note',
  spot,
  style,
  onCreated,
  onCancel,
}: {
  projectId: string;
  client: BrowserClient;
  anchor: Record<string, unknown>;
  anchorLabel: string;
  defaultKind?: 'question' | 'note';
  spot?: StickyAnchorSpot | null;
  style?: CSSProperties;
  onCreated: (thread: any, handoff?: InitialHandoff) => void;
  onCancel: () => void;
}) {
  const collab = useStudioCollab();
  const boxRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [explicitStance, setExplicitStance] = useState<EpistemicStance | null | undefined>(undefined);
  const suggestion = useMemo(() => suggestEpistemicStance(text), [text]);
  const activeStance: EpistemicStance | undefined = explicitStance === undefined ? suggestion?.stance : (explicitStance ?? undefined);
  const stanceRef = useRef<EpistemicStance | undefined>(undefined);
  stanceRef.current = activeStance;
  const ime = useImeGuard();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const textRef = useRef('');
  textRef.current = text;
  const busyRef = useRef(false);
  busyRef.current = busy;

  const isFloating = spot !== undefined;
  const [pos, setPos] = useState<{ left: number; top: number } | null>(() =>
    isFloating ? computePopoverCoords(spot, 268, 168) : null,
  );

  useLayoutEffect(() => {
    if (!isFloating) return;
    const h = boxRef.current?.offsetHeight || 168;
    setPos(computePopoverCoords(spot, 268, h));
  }, [isFloating, spot]);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  const submit = useCallback(async (alsoHandoff: boolean) => {
    const trimmed = textRef.current.trim();
    if (!trimmed || busyRef.current) return;
    setBusy(true); setError('');
    try {
      const annotationId = 'note-' + crypto.randomUUID().slice(0, 10);
      const inferredKind = alsoHandoff || /[?？]/.test(trimmed) ? 'question' : defaultKind;
      const created = await client.call('annotation.create', {
        projectId,
        annotationId,
        expectedVersion: 0,
        changeId: 'create-' + annotationId,
        kind: inferredKind,
        ...(stanceRef.current ? { stance: stanceRef.current } : {}),
        pinned: true,
        text: trimmed,
        anchor,
      } as never);
      // Creation succeeded. A failed handoff belongs on the saved card so
      // retrying cannot create a second note.
      const handoff = alsoHandoff ? await collab.handoffNote(created).catch((error): InitialHandoff => ({
        mode: 'failed', message: (uiText("Note saved.") + " ") + (error instanceof Error ? error.message : uiText("Could not hand the note to the Agent.")),
      })) : undefined;
      onCreated(created, handoff);
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not stick note."));
      setBusy(false);
    }
  }, [anchor, client, collab, defaultKind, onCreated, projectId]);

  useEffect(() => {
    if (!isFloating) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target || boxRef.current?.contains(target)) return;
      if (textRef.current.trim().length > 0) {
        void submit(false);
      } else {
        onCancel();
      }
    };
    const timer = window.setTimeout(() => document.addEventListener('mousedown', onDown), 30);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', onDown);
    };
  }, [isFloating, onCancel, submit]);

  const floatingStyle: CSSProperties = isFloating && pos
    ? { position: 'fixed', left: pos.left, top: pos.top, zIndex: 70, ...style }
    : style ?? {};

  const slip = (
    <div
      ref={boxRef}
      data-sticky-popover="true"
      className={'rho-postit human composer' + (isFloating ? ' floating' : '')}
      style={floatingStyle}
      role="dialog"
      aria-label={uiText("Stick a note on {0}", anchorLabel)}
    >
      <div className="rho-postit-top">
        <span className="rho-postit-who">
          <span className="rho-postit-dot" aria-hidden="true" />
          <strong>{uiText("Stick note")}</strong>
        </span>
        <span className="rho-postit-anchor static">{anchorLabel}</span>
        <div className="rho-postit-tools">
          <button type="button" className="rho-postit-tool" title={uiText("Discard (Esc)")} aria-label={uiText("Cancel")} onClick={onCancel}>
            <Icon name="close" size={12} />
          </button>
        </div>
      </div>
      <div className="rho-postit-body">
        <textarea
          ref={textareaRef}
          className="rho-postit-composer-input"
          rows={3}
          placeholder={uiText("Write a note… (Enter to stick, Shift+Enter for new line)")}
          value={text}
          disabled={busy}
          onChange={e => setText(e.target.value)}
          {...ime.bind}
          onKeyDown={e => {
            if (ime.isBlocked(e)) {
              if (e.key === 'Escape') e.stopPropagation();
              return;
            }
            if (ime.isSubmitKey(e)) {
              e.preventDefault();
              void submit(false);
            } else if (ime.isEscape(e)) {
              e.preventDefault();
              e.stopPropagation();
              onCancel();
            }
          }}
        />
      </div>
      <div className="rho-postit-stances" role="group" aria-label={uiText("Note intent stance")}>
        {EPISTEMIC_STANCES.map(st => {
          const isExplicit = explicitStance === st;
          const isSuggested = explicitStance === undefined && suggestion?.stance === st;
          const labelMap: Record<EpistemicStance, string> = {
            revise: uiText("Revise"),
            audit: uiText("Audit"),
            protect: uiText("Protect"),
            compare: uiText("Compare"),
          };
          const titleMap: Record<EpistemicStance, string> = {
            revise: uiText("Confirm revision and propagate downstream (Δ)"),
            audit: uiText("Verify / audit prerequisites first; defer cleanly if missing"),
            protect: uiText("Keep this branch / baseline untouched (K-set)"),
            compare: uiText("Compare versions or explain discrepancy without overwriting"),
          };
          return (
            <button
              key={st}
              type="button"
              className={'rho-postit-stance-chip' + (isExplicit ? ' active' : isSuggested ? ' suggested' : '')}
              aria-pressed={isExplicit || isSuggested}
              title={isSuggested && suggestion ? uiText("Suggested ({0}) — click to confirm or switch", suggestion.reason) : titleMap[st]}
              onClick={() => setExplicitStance(curr => (curr === st ? null : st))}
            >
              {labelMap[st]}
            </button>
          );
        })}
      </div>
      {error && <p className="rho-postit-err" role="alert">{error}</p>}
      <div className="rho-postit-foot">
        <span className="rho-postit-micro-hint">{uiText("Enter to stick · Esc")}</span>
        <div className="rho-postit-inline-actions">
          <button type="button" className="rho-postit-link accent" disabled={busy || !text.trim()} onClick={() => void submit(true)}>
            {uiText("Ask Agent")}
          </button>
          <button type="button" className="rho-postit-btn" disabled={busy || !text.trim()} onClick={() => void submit(false)}>
            {busy ? uiText("Sticking…") : uiText("Stick")}
          </button>
        </div>
      </div>
    </div>
  );

  return isFloating && typeof document !== 'undefined' ? createPortal(slip, document.body) : slip;
}

type OpenNote = { id: string; spot: StickyAnchorSpot | null; initialHandoff?: InitialHandoff };

/**
 * Coordinates the single active (unpinned) floating sticky note + any canvas-pinned (`📌`) sticky notes
 * for a Studio view, handling click-outside and Escape folding automatically.
 */
export function useFloatingStickyNotes() {
  const [openNote, setOpenNote] = useState<OpenNote | null>(null);
  const [pinnedNotes, setPinnedNotes] = useState<Record<string, StickyAnchorSpot | null>>({});

  const toggleNote = useCallback((id: string, spot: StickyAnchorSpot | null = null) => {
    setOpenNote(curr => {
      if (curr?.id === id) return null;
      return { id, spot };
    });
  }, []);

  const openNoteAt = useCallback((id: string, spot: StickyAnchorSpot | null = null, initialHandoff?: InitialHandoff) => {
    setOpenNote({ id, spot, initialHandoff });
  }, []);

  const foldNote = useCallback((id: string) => {
    setOpenNote(curr => (curr?.id === id ? null : curr));
    setPinnedNotes(curr => {
      if (!(id in curr)) return curr;
      const next = { ...curr };
      delete next[id];
      return next;
    });
  }, []);

  const togglePinOnScreen = useCallback((id: string, spot: StickyAnchorSpot | null, force?: boolean) => {
    setPinnedNotes(curr => {
      const isPinned = id in curr;
      const wantPinned = force !== undefined ? force : !isPinned;
      if (wantPinned) {
        return { ...curr, [id]: curr[id] ?? spot };
      }
      const next = { ...curr };
      delete next[id];
      return next;
    });
  }, []);

  const foldAll = useCallback(() => {
    setOpenNote(null);
    setPinnedNotes({});
  }, []);

  useEffect(() => {
    if (!openNote) return;
    if (openNote.id in pinnedNotes) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t) return;
      if (t.closest('[data-sticky-popover="true"]') || t.closest('[data-sticky-pin="true"]')) return;
      setOpenNote(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isImeComposing(e)) setOpenNote(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [openNote, pinnedNotes]);

  const visibleEntries = useMemo(() => {
    const entries: Array<OpenNote & { pinned: boolean }> = [];
    for (const [id, spot] of Object.entries(pinnedNotes)) {
      entries.push({ id, spot, pinned: true });
    }
    if (openNote && !(openNote.id in pinnedNotes)) {
      entries.push({ ...openNote, pinned: false });
    }
    return entries;
  }, [pinnedNotes, openNote]);

  return {
    openId: openNote?.id ?? null,
    pinnedNotes,
    visibleEntries,
    toggleNote,
    openNoteAt,
    foldNote,
    foldAll,
    togglePinOnScreen,
  };
}

/**
 * View-header Notes(N) dropdown pill portaled into `headerTarget`:
 * lists all notes on the current view (open + resolved/archived) so nothing is ever lost,
 * and lets the user unfold any note or fold all canvas-pinned notes.
 */
export function ViewNotesHeaderPill({
  headerTarget,
  active,
  threads,
  hasOpenCards = false,
  onFoldAll,
  onSelectThread,
}: {
  headerTarget?: HTMLElement | null;
  active: boolean;
  threads: ReadonlyArray<{ thread: any; label: string; state?: string }>;
  hasOpenCards?: boolean;
  onFoldAll?: () => void;
  onSelectThread: (annotationId: string, anchorSpot: StickyAnchorSpot | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [alignLeft, setAlignLeft] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const collab = useStudioCollab();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !isImeComposing(e)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!active || !headerTarget || threads.length === 0) return null;

  const openCount = threads.filter(t => t.thread.status !== 'resolved').length;

  return createPortal(
    <div ref={wrapRef} className="rho-view-notes-wrap">
      <button
        type="button"
        data-sticky-pin="true"
        className={'rho-view-notes-btn' + (openCount > 0 ? ' has-open' : '') + (open ? ' open' : '')}
        aria-expanded={open}
        title={uiText("Sticky notes on this view")}
        onClick={() => setOpen(v => {
          const next = !v;
          if (next && wrapRef.current) {
            const rect = wrapRef.current.getBoundingClientRect();
            setAlignLeft(rect.left < 340);
          }
          return next;
        })}
      >
        <Icon name="sticky" size={12} />
        <span>{openCount || threads.length}</span>
      </button>
      {open && (
        <div className={'rho-view-notes-pop' + (alignLeft ? ' align-left' : '')} data-sticky-popover="true" role="menu" aria-label={uiText("Sticky notes on this view")}>
          <div className="rho-view-notes-pop-head">
            <span>{openCount} {uiText("sticky")} {openCount === 1 ? uiText("note") : uiText("notes")}{threads.length > openCount ? (" " + uiText("· {0} resolved", threads.length - openCount)) : ''}</span>
            {hasOpenCards && onFoldAll && (
              <button type="button" className="text-button" onClick={() => { onFoldAll(); setOpen(false); }}>
                {uiText("Fold all")}
              </button>
            )}
          </div>
          <ul className="rho-view-notes-list">
            {threads.map(({ thread, label, state }) => {
              const first = thread.messages?.[0];
              const who = first ? collab.agentInfo(first.author) : { name: uiText("You"), markName: 'You', isAgent: false };
              const text = String(first?.draft?.text ?? '').replace(/\s+/g, ' ').trim();
              const resolved = thread.status === 'resolved';
              return (
                <li key={thread.annotationId}>
                  <button
                    type="button"
                    className={'rho-view-notes-item' + (resolved ? ' resolved' : '')}
                    onClick={() => {
                      const spot = wrapRef.current ? spotFromElement(wrapRef.current, 'below') : null;
                      setOpen(false);
                      onSelectThread(thread.annotationId, spot);
                    }}
                  >
                    <span className="rho-view-notes-item-top">
                      {who.isAgent ? <ProviderMark name={who.markName} size={13} /> : <span className="rho-postit-dot" aria-hidden="true" />}
                      <strong>{label}</strong>
                      {state && state !== 'exact' && <span className="rho-view-notes-tag">{state}</span>}
                      {resolved && <span className="rho-view-notes-tag">{uiText("resolved")}</span>}
                    </span>
                    <span className="rho-view-notes-item-text">{text}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>,
    headerTarget,
    'view-notes-pill',
  );
}
