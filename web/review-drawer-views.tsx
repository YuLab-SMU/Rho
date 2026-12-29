import { useState } from 'react';
import { getLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { Ref } from '../src/recorded-files.js';
import { Icon, type IconName } from './icons.js';
import { AgentMarkdown } from './markdown.js';
import { ProviderMark } from './brand-marks.js';
import { useImeGuard } from './platform.js';
import { deliveryReceipt, isLocalAuthor, shortClock, type NoteFailedDelivery, type NoteLiveActivity } from './sticky-meta.js';
import { StickyHandoffSplitButton } from './sticky-target-picker.js';
import type { StickyHandoffTarget } from './sticky-handoff.js';
import { StickyTargetThumb } from './sticky-thumb.js';

export interface AnchorSummary {
  title: string;
  subloc: string;
  location: string;
  path: string | null;
  icon: IconName;
}

export function ReviewNoteCard({
  thread,
  info,
  client,
  snapshot,
  compactFile,
  canReview,
  busy,
  agentInfo,
  liveActivity = null,
  failedDelivery = null,
  onSelect,
  onToggleStatus,
  onJump,
}: {
  thread: any;
  info: AnchorSummary;
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  compactFile: boolean;
  canReview: boolean;
  busy: boolean;
  agentInfo: (p: string) => { name: string; markName: string; isAgent: boolean };
  liveActivity?: NoteLiveActivity | null;
  failedDelivery?: NoteFailedDelivery | null;
  onSelect: () => void;
  onToggleStatus: () => void;
  onJump?: () => void;
}) {
  const first = thread.messages?.[0];
  const who = first ? agentInfo(first.author) : { name: uiText("You"), markName: uiText("You"), isAgent: false };
  const text = String(first?.draft?.text ?? '').replace(/\s+/g, ' ').trim();
  const replyCount = Math.max(0, (thread.messages?.length ?? 1) - 1);
  const resolved = thread.status === 'resolved';
  const receipt = deliveryReceipt(thread, agentInfo, null, liveActivity, failedDelivery);
  return (
    <li className={
      'review-card' +
      (who.isAgent ? ' is-agent' : ' is-human') +
      (resolved ? ' resolved' : '') +
      (liveActivity?.state === 'working' ? ' is-working' : liveActivity?.state === 'waiting-input' ? ' is-waiting' : '')
    }>
      <div className="review-card-head">
        <button type="button" className="review-card-loc-btn" onClick={onSelect}>
          <span className="review-card-loc">
            {who.isAgent ? <ProviderMark name={who.markName} size={12} /> : <span className="review-pin-tack" aria-hidden="true" />}
            {!compactFile && <Icon name={info.icon} size={11} />}
            {!compactFile && <strong>{info.title}</strong>}
            {info.subloc && <span className="review-card-subloc">{info.subloc}</span>}
            {compactFile && !info.subloc && <strong>{info.title}</strong>}
          </span>
        </button>
        {thread.stance === 'protect' && (
          <span
            className="review-ro-tag"
            title={uiText("Read-only discussion — remind Agent not to edit the anchored file")}
          >
            <Icon name="lock" size={10} />
            <span>{uiText("Read-only")}</span>
          </span>
        )}
        <span className="review-card-quick">
          {canReview && (
            <button
              type="button"
              className="icon-button review-card-act"
              disabled={busy}
              aria-label={resolved ? uiText("Reopen sticky note") : uiText("Resolve sticky note")}
              title={resolved ? uiText("Reopen") : uiText("Resolve")}
              onClick={e => { e.stopPropagation(); onToggleStatus(); }}
            >
              <Icon name={resolved ? 'restore' : 'check'} size={12} />
            </button>
          )}
          {onJump && (
            <button
              type="button"
              className="icon-button review-card-act"
              aria-label={uiText("Jump to note in Studio")}
              title={uiText("Open {0} in Studio", info.path ?? info.title)}
              onClick={e => { e.stopPropagation(); onJump(); }}
            >
              <Icon name="arrow-up-right" size={12} />
            </button>
          )}
        </span>
      </div>

      <StickyTargetThumb
        thread={thread}
        path={info.path}
        client={client}
        snapshot={snapshot}
        isAgent={who.isAgent}
        variant="card"
        onJump={onJump}
      />

      <button type="button" className="review-card-main" onClick={onSelect}>
        {thread.intent && (
          <div className="review-card-intent" title={thread.intent}>
            <Icon name="spark" size={10} />
            <span>{thread.intent}</span>
          </div>
        )}
        <p className="review-card-text">{text || '(Empty note)'}</p>
        <div className="review-card-foot">
          <span className="review-card-who">
            <span>{who.name}</span>
          </span>
          <span className={'review-card-state tone-' + (resolved ? 'resolved' : receipt.tone)} title={receipt.title}>
            {resolved
              ? uiText("Resolved")
              : liveActivity
                ? (
                  <span className="review-card-live-badge">
                    <span className={'rho-live-beacon sm' + (liveActivity.state === 'waiting-input' ? ' waiting' : '')} aria-hidden="true" />
                    <span>{receipt.shortText}</span>
                    {liveActivity.stepText && <span className="review-card-live-step">· {liveActivity.stepText}</span>}
                    <span className="rho-live-bars sm" aria-hidden="true"><i /><i /><i /></span>
                  </span>
                )
                : replyCount > 0
                  ? (replyCount === 1 ? uiText("1 reply") : uiText("{0} replies", replyCount))
                  : receipt.tone === 'failed' || receipt.tone === 'expired' || receipt.tone === 'read' || receipt.tone === 'handed'
                    ? receipt.shortText
                    : uiText("Pending")}
          </span>
          <time className="review-card-age">{shortClock(first?.at)}</time>
        </div>
      </button>
    </li>
  );
}

export function ReviewNoteDetail({
  thread,
  info,
  client,
  snapshot,
  principalId,
  canReview,
  busy,
  organizing,
  agentInfo,
  liveActivity = null,
  failedDelivery = null,
  onOpenConversation,
  onOpenWorkspace,
  replyText,
  setReplyText,
  editingMsgId,
  setEditingMsgId,
  editDraft,
  setEditDraft,
  replyIme,
  editIme,
  onJump,
  onOpenSnapshot,
  onToggleReadOnly,
  onUpdateIntent,
  onOrganizeIntent,
  onSaveEdit,
  onSubmitReply,
  onToggleStatus,
  onAskAgent,
  onExport,
  onDelete,
}: {
  thread: any;
  info: AnchorSummary;
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  principalId?: string;
  canReview: boolean;
  busy: boolean;
  organizing: boolean;
  agentInfo: (p: string) => { name: string; markName: string; isAgent: boolean };
  liveActivity?: NoteLiveActivity | null;
  failedDelivery?: NoteFailedDelivery | null;
  onOpenConversation?: (conversationId: string) => void;
  onOpenWorkspace?: (compositionId: string) => void;
  replyText: string;
  setReplyText: (next: string) => void;
  editingMsgId: string | null;
  setEditingMsgId: (id: string | null) => void;
  editDraft: string;
  setEditDraft: (next: string) => void;
  replyIme: ReturnType<typeof useImeGuard>;
  editIme: ReturnType<typeof useImeGuard>;
  onJump?: () => void;
  onOpenSnapshot: (ref: Ref) => void;
  onToggleReadOnly: () => void;
  onUpdateIntent: (next: string | null) => void;
  onOrganizeIntent: () => void;
  onSaveEdit: (messageId: string, originalText: string) => void;
  onSubmitReply: (resolveAfter: boolean) => void;
  onToggleStatus: () => void;
  onAskAgent: (target: StickyHandoffTarget) => void;
  onExport: () => void;
  onDelete: () => void;
}) {
  const [editingIntent, setEditingIntent] = useState(false);
  const [intentDraft, setIntentDraft] = useState('');
  const intentIme = useImeGuard();
  const threadRef: Ref | null = thread.anchor?.resource ?? null;
  const firstAuthor = thread.messages?.[0]?.author;
  const isAgentThread = typeof firstAuthor === 'string' && firstAuthor.startsWith('agent:');
  const isReadOnly = thread.stance === 'protect';
  const receipt = deliveryReceipt(thread, agentInfo, null, liveActivity, failedDelivery);
  const linkedWorkspaceId = liveActivity?.workspaceId
    || receipt.workspaceId
    || [...(thread.messages ?? [])].reverse().find((m: any) => typeof m?.workspaceId === 'string')?.workspaceId
    || null;
  return (
    <>
      <div className="review-drawer-body review-drawer-detail">
        <div className="review-anchor-bar">
          <div className="review-anchor-pill">
            <Icon name={info.icon} size={13} />
            <span title={info.path ?? info.location}>{info.path ?? info.title}</span>
            {info.subloc && <code className="review-anchor-subloc">{info.subloc}</code>}
          </div>
          <div className="review-anchor-links">
            {onJump && (
              <button type="button" className="text-button" onClick={onJump}>
                {getLanguage().t.openInStudio} <Icon name="arrow-up-right" size={12} />
              </button>
            )}
            {linkedWorkspaceId && onOpenWorkspace && (
              <button type="button" className="text-button" onClick={() => onOpenWorkspace(linkedWorkspaceId)}>
                {uiText("Open workspace")} <Icon name="layout" size={12} />
              </button>
            )}
            {threadRef && (
              <button type="button" className="text-button" onClick={() => onOpenSnapshot(threadRef)}>
                {uiText("Snapshot")}
              </button>
            )}
          </div>
        </div>

        <StickyTargetThumb
          thread={thread}
          path={info.path}
          client={client}
          snapshot={snapshot}
          isAgent={isAgentThread}
          variant="detail"
          onJump={onJump}
        />

        <div className="review-detail-meta">
          <span className={'review-status-pill ' + (thread.status === 'resolved' ? 'resolved' : 'open')}>
            {thread.status === 'resolved' ? uiText("Resolved") : uiText("Pending")}
          </span>
          {liveActivity ? (
            liveActivity.conversationId && onOpenConversation ? (
              <button
                type="button"
                className={'review-receipt-pill is-live clickable tone-' + receipt.tone}
                title={receipt.title}
                onClick={() => onOpenConversation(liveActivity.conversationId!)}
              >
                <span className={'rho-live-beacon sm' + (liveActivity.state === 'waiting-input' ? ' waiting' : '')} aria-hidden="true" />
                <span>{receipt.shortText}</span>
                {liveActivity.stepText && <span className="review-receipt-step">· {liveActivity.stepText}</span>}
                <span className="rho-live-bars sm" aria-hidden="true"><i /><i /><i /></span>
                <Icon name="arrow-up-right" size={11} />
              </button>
            ) : (
              <span className={'review-receipt-pill is-live tone-' + receipt.tone} title={receipt.title}>
                <span className={'rho-live-beacon sm' + (liveActivity.state === 'waiting-input' ? ' waiting' : '')} aria-hidden="true" />
                <span>{receipt.shortText}</span>
                {liveActivity.stepText && <span className="review-receipt-step">· {liveActivity.stepText}</span>}
                <span className="rho-live-bars sm" aria-hidden="true"><i /><i /><i /></span>
              </span>
            )
          ) : failedDelivery && onOpenConversation ? (
            <button
              type="button"
              className="review-receipt-pill is-failed clickable tone-failed"
              title={receipt.title}
              onClick={() => onOpenConversation(failedDelivery.conversationId)}
            >
              <span className="review-receipt-dot" aria-hidden="true" />
              {receipt.shortText}
              <Icon name="arrow-up-right" size={11} />
            </button>
          ) : (
            <span className={'review-receipt-pill tone-' + receipt.tone} title={receipt.title}>
              <span className="review-receipt-dot" aria-hidden="true" />
              {receipt.shortText}
            </span>
          )}
          {canReview && thread.status !== 'resolved' && !isAgentThread && (
            <button
              type="button"
              disabled={busy}
              className={'review-ro-chip' + (isReadOnly ? ' active' : '')}
              aria-pressed={isReadOnly}
              title={uiText("Read-only discussion — remind Agent not to edit the anchored file")}
              onClick={onToggleReadOnly}
            >
              <Icon name="lock" size={11} />
              <span>{uiText("Read-only")}</span>
            </button>
          )}
        </div>

        <div className="review-detail-intent">
          {editingIntent ? (
            <div className="review-detail-intent-edit">
              <Icon name="spark" size={12} />
              <input
                type="text"
                autoFocus
                maxLength={120}
                value={intentDraft}
                placeholder={uiText("Summarize concrete intent…")}
                disabled={busy}
                onChange={e => setIntentDraft(e.target.value)}
                {...intentIme.bind}
                onKeyDown={e => {
                  if (intentIme.isBlocked(e)) { if (e.key === 'Escape') e.stopPropagation(); return; }
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    onUpdateIntent(intentDraft);
                    setEditingIntent(false);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setEditingIntent(false);
                  }
                }}
              />
              <button
                type="button"
                className="small-button primary"
                disabled={busy}
                onClick={() => { onUpdateIntent(intentDraft); setEditingIntent(false); }}
              >
                {uiText("Save")}
              </button>
              <button type="button" className="icon-button" aria-label={getLanguage().t.cancel} onClick={() => setEditingIntent(false)}>
                <Icon name="close" size={12} />
              </button>
            </div>
          ) : thread.intent ? (
            <div className="review-detail-intent-pill">
              <Icon name="spark" size={12} />
              <span>{thread.intent}</span>
              {canReview && thread.status !== 'resolved' && (
                <span className="review-detail-intent-actions">
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={uiText("Edit intent")}
                    title={uiText("Edit intent")}
                    disabled={busy}
                    onClick={() => { setIntentDraft(thread.intent ?? ''); setEditingIntent(true); }}
                  >
                    <Icon name="pencil" size={11} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={uiText("Clear intent")}
                    title={uiText("Clear intent")}
                    disabled={busy}
                    onClick={() => onUpdateIntent(null)}
                  >
                    <Icon name="close" size={11} />
                  </button>
                </span>
              )}
            </div>
          ) : canReview && thread.status !== 'resolved' ? (
            <div className="review-detail-intent-empty">
              <button
                type="button"
                className="text-button"
                disabled={busy || organizing}
                onClick={onOrganizeIntent}
              >
                <Icon name="spark" size={11} />
                <span>{organizing ? uiText("Organizing…") : uiText("AI distill intent")}</span>
              </button>
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() => { setIntentDraft(''); setEditingIntent(true); }}
              >
                <Icon name="pencil" size={11} />
                <span>{uiText("Add intent")}</span>
              </button>
            </div>
          ) : null}
        </div>

        <ol className="review-thread-msgs">
          {(thread.messages ?? []).map((msg: any, idx: number) => {
            const who = agentInfo(msg.author);
            const rawText = String(msg.draft?.text ?? '');
            const canEditMsg = canReview && thread.status !== 'resolved' && !who.isAgent && isLocalAuthor(msg.author, principalId);
            const isEditing = editingMsgId === msg.id;
            return (
              <li key={msg.id ?? idx} className={'review-msg' + (who.isAgent ? ' agent' : ' human')}>
                <div className="review-msg-head">
                  {who.isAgent ? <ProviderMark name={who.markName} size={13} /> : <span className="review-msg-dot" aria-hidden="true" />}
                  <strong>{who.name}</strong>
                  {msg.editedAt && <span className="review-msg-edited">{uiText("· edited")}</span>}
                  <small>{shortClock(msg.at)}</small>
                  {canEditMsg && !isEditing && (
                    <button
                      type="button"
                      className="icon-button review-msg-edit-btn"
                      aria-label={uiText("Edit note")}
                      title={uiText("Edit note")}
                      onClick={() => { setEditingMsgId(msg.id); setEditDraft(rawText); }}
                    >
                      <Icon name="pencil" size={11} />
                    </button>
                  )}
                </div>
                {isEditing ? (
                  <div className="review-msg-editor">
                    <textarea
                      rows={Math.min(6, Math.max(2, editDraft.split('\n').length))}
                      autoFocus
                      value={editDraft}
                      disabled={busy}
                      onChange={e => setEditDraft(e.target.value)}
                      {...editIme.bind}
                      onKeyDown={e => {
                        if (editIme.isBlocked(e)) { if (e.key === 'Escape') e.stopPropagation(); return; }
                        if (editIme.isSubmitKey(e)) {
                          e.preventDefault();
                          onSaveEdit(msg.id, rawText);
                        } else if (editIme.isEscape(e)) {
                          e.preventDefault();
                          e.stopPropagation();
                          setEditingMsgId(null);
                        }
                      }}
                    />
                    <div className="review-reply-actions">
                      <button type="button" className="small-button" onClick={() => setEditingMsgId(null)}>{getLanguage().t.cancel}</button>
                      <button type="button" className="small-button primary" disabled={busy || !editDraft.trim()} onClick={() => onSaveEdit(msg.id, rawText)}>
                        {uiText("Save")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="review-msg-body">
                    <AgentMarkdown text={rawText} streaming={false} />
                  </div>
                )}
                {((Array.isArray(msg.resources) && msg.resources.length > 0) || (msg.workspaceId && onOpenWorkspace)) && (
                  <div className="review-msg-resources">
                    {msg.workspaceId && onOpenWorkspace && (
                      <button type="button" className="review-res-chip" onClick={() => onOpenWorkspace(msg.workspaceId)}>
                        <Icon name="layout" size={11} />
                        <span>{uiText("Open workspace")}</span>
                      </button>
                    )}
                    {(msg.resources ?? []).map((r: Ref) => (
                      <button key={r.id + r.version} type="button" className="review-res-chip" onClick={() => onOpenSnapshot(r)}>
                        <Icon name="file" size={11} />
                        <span>{uiText("Result ·")} {r.version.slice(0, 7)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ol>

        {(thread.decisions ?? []).length > 0 && (
          <div className="review-decisions">
            <h3>{uiText("Decisions")}</h3>
            <ul>
              {thread.decisions.map((d: any) => (
                <li key={d.id}>
                  <strong>{d.status}</strong>
                  {d.reason && <span>{d.reason}</span>}
                  <small>{shortClock(d.at)}</small>
                </li>
              ))}
            </ul>
          </div>
        )}

        {thread.status !== 'resolved' && canReview && (
          <div className="review-reply-box">
            <textarea
              rows={2}
              placeholder={uiText("Add a reply… (Enter to post, Shift+Enter for new line)")}
              value={replyText}
              disabled={busy}
              onChange={e => setReplyText(e.target.value)}
              {...replyIme.bind}
              onKeyDown={e => {
                if (replyIme.isBlocked(e)) { if (e.key === 'Escape') e.stopPropagation(); return; }
                if (replyIme.isSubmitKey(e) && replyText.trim()) {
                  e.preventDefault();
                  onSubmitReply(false);
                }
              }}
            />
            <div className="review-reply-actions">
              <button type="button" className="small-button" disabled={busy || !replyText.trim()} onClick={() => onSubmitReply(true)}>
                {uiText("Reply & Resolve")}
              </button>
              <button type="button" className="small-button primary" disabled={busy || !replyText.trim()} onClick={() => onSubmitReply(false)}>
                {uiText("Post")}
              </button>
            </div>
          </div>
        )}
      </div>

      <footer className="review-detail-foot">
        <button type="button" className="small-button" disabled={busy} onClick={onToggleStatus}>
          <Icon name={thread.status === 'resolved' ? 'restore' : 'check'} size={13} />
          <span>{thread.status === 'resolved' ? uiText("Reopen") : uiText("Resolve")}</span>
        </button>
        {thread.status !== 'resolved' && !isAgentThread && !liveActivity && (
          <StickyHandoffSplitButton
            client={client}
            projectId={snapshot.project.id}
            verb={thread.handoff ? 'nudge' : 'ask'}
            variant="subtle"
            busy={busy}
            onDispatch={onAskAgent}
          />
        )}
        <button type="button" className="small-button" disabled={busy} onClick={onExport} title={uiText("Preview and export offline read-only evidence bundle")}>
          <Icon name="download" size={13} />
          <span>{uiText("Evidence")}</span>
        </button>
        <button type="button" className="icon-button review-delete-btn" disabled={busy} aria-label={uiText("Delete sticky note")} title={uiText("Delete note")} onClick={onDelete}>
          <Icon name="trash" size={13} />
        </button>
      </footer>
    </>
  );
}
