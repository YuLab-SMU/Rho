import { getLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { describeAnchor, EPISTEMIC_STANCES, suggestEpistemicStance, type EpistemicStance } from '@rho-workspace/plugin-annotations/ui';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { type Ref, reviewPath } from '../src/recorded-files.js';
import { Icon, type IconName } from './icons.js';
import { AgentMarkdown } from './markdown.js';
import { ProviderMark } from './brand-marks.js';
import { useImeGuard } from './platform.js';
import { useStudioCollab } from './studio-collab.js';
import { Reader } from './result-reader.js';
import { EvidenceExport } from './review.js';
import './review-drawer.css';

type FilterKind = 'open' | 'resolved' | 'all';

const stanceMeta: Record<EpistemicStance, { label: string; hint: string }> = {
  revise: { get label() { return uiText("Revise"); }, get hint() { return uiText("Confirm revision and propagate downstream"); } },
  audit: { get label() { return uiText("Audit"); }, get hint() { return uiText("Verify prerequisites before changing"); } },
  protect: { get label() { return uiText("Protect"); }, get hint() { return uiText("Keep baseline untouched"); } },
  compare: { get label() { return uiText("Compare"); }, get hint() { return uiText("Compare versions without overwriting"); } },
};

function shortAge(iso?: string): string {
  if (!iso) return '';
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  if (ms < 60_000) return uiText("just now");
  if (ms < 3_600_000) return `${Math.max(1, Math.floor(ms / 60_000))}m`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function anchorPathOf(anchor: any, source: any, resources: readonly any[]): string | null {
  if (anchor?.path && typeof anchor.path === 'string') return anchor.path;
  if (anchor?.figure?.path && typeof anchor.figure.path === 'string') return anchor.figure.path;
  if (source?.path && typeof source.path === 'string') return source.path;
  if (source?.source?.path && typeof source.source.path === 'string') return source.source.path;
  const ref = anchor?.resource;
  if (ref) {
    const found = resources.find(r => r.id === ref.id && r.version === ref.version) ?? resources.find(r => r.id === ref.id);
    const p = found ? reviewPath(found) : null;
    if (typeof p === 'string') return p;
  }
  return null;
}

function anchorIconOf(anchor: any, path: string | null): IconName {
  if (anchor?.kind === 'table') return 'table';
  if (anchor?.kind === 'figure' || anchor?.kind === 'media') return 'image';
  if (path) {
    const lower = path.toLowerCase();
    if (/\.(csv|tsv|xlsx|xls|parquet|rds|h5ad?)$/i.test(lower)) return 'table';
    if (/\.(png|jpe?g|svg|gif|webp|pdf)$/i.test(lower)) return 'image';
    if (/\.(r|rmd|qmd|py|ipynb|sh|ts|tsx|js|jsx|sql|rs|go|json|ya?ml)$/i.test(lower)) return 'code';
    if (/\.(md|markdown|txt|tex|docx)$/i.test(lower)) return 'document';
  }
  return 'sticky';
}

function anchorLabelOf(anchor: any, source: any, resources: readonly any[]): { title: string; location: string } {
  const path = anchorPathOf(anchor, source, resources);
  const file = path ? (path.split('/').at(-1) ?? path) : null;
  try {
    const desc = describeAnchor(anchor);
    if (typeof desc === 'string' && desc.trim()) {
      const generic = /^(project note|resource|file|result|document|note)$/i.test(desc.trim());
      if (file) {
        if (generic || desc.trim().toLowerCase() === file.toLowerCase()) return { title: file, location: file };
        if (!desc.includes(file)) return { title: file, location: `${file} · ${desc}` };
        return { title: file, location: desc };
      }
      return { title: desc, location: desc };
    }
  } catch { /* fallback below */ }
  if (anchor?.kind === 'document' && Array.isArray(anchor.lines)) {
    const [a, b] = anchor.lines;
    const loc = a === b ? `L${a}` : `L${a}–L${b}`;
    return { title: file ?? getLanguage().t.document, location: `${file ?? getLanguage().t.document} · ${loc}` };
  }
  if (anchor?.kind === 'table' && anchor.entities?.length) {
    return { title: file ?? uiText("Table"), location: `${file ?? uiText("Table")} · ${anchor.entities.slice(0, 2).join(', ')}` };
  }
  return { title: file ?? uiText("Result"), location: path ?? uiText("Project artifact") };
}

/**
 * Ubiquitous Contextual Review Drawer:
 * lives right beside Studio / Graph / Overview (never replaces the user's workspace).
 * Aggregates every in-place sticky note & formal review thread across documents, tables,
 * figures, and files — letting the user jump straight into Studio, reply, hand off to Agent,
 * record decisions, inspect versions, or export a read-only evidence bundle in context.
 */
export function ReviewDrawer({
  client,
  snapshot,
  selectedId,
  initialAnchor,
  activeFilePath,
  canReview,
  onSelectId,
  onClearInitialAnchor,
  onOpenPath,
  onClose,
}: {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  selectedId: string;
  initialAnchor?: any;
  activeFilePath?: string | null;
  canReview: boolean;
  onSelectId: (id: string) => void;
  onClearInitialAnchor: () => void;
  onOpenPath?: (path: string) => void;
  onClose: () => void;
}) {
  const collab = useStudioCollab();
  const projectId = snapshot.project.id;
  const threads = snapshot.annotations ?? [];
  const [filter, setFilter] = useState<FilterKind>('open');
  const [query, setQuery] = useState('');
  const [loaded, setLoaded] = useState<any>(null);
  const [replyText, setReplyText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [readerRef, setReaderRef] = useState<Ref | null>(null);
  const [exportId, setExportId] = useState('');
  // Contextual quick-compose (anchored either to initialAnchor or active Studio file)
  const [composingAnchor, setComposingAnchor] = useState<{ anchor: any; label: string; path?: string | null } | null>(null);
  const [composeText, setComposeText] = useState('');
  const [composeStance, setComposeStance] = useState<EpistemicStance | null | undefined>(undefined);
  const [capturing, setCapturing] = useState(false);
  const searchIme = useImeGuard();
  const replyIme = useImeGuard();
  const composeIme = useImeGuard();
  const composeInputRef = useRef<HTMLTextAreaElement>(null);

  // Sync incoming pre-anchored review request (e.g. from editor selection or Agent file card).
  useEffect(() => {
    if (!initialAnchor) return;
    const info = anchorLabelOf(initialAnchor, null, snapshot.resources);
    const p = anchorPathOf(initialAnchor, null, snapshot.resources);
    setComposingAnchor({ anchor: initialAnchor, label: info.location, path: p });
    setComposeText('');
    setComposeStance(undefined);
    onSelectId('');
    requestAnimationFrame(() => composeInputRef.current?.focus({ preventScroll: true }));
  }, [initialAnchor]);

  const activeThreadSummary = useMemo(
    () => (selectedId ? threads.find((t: any) => t.annotationId === selectedId) ?? null : null),
    [threads, selectedId],
  );

  // Fetch full annotation thread details whenever selectedId or its version changes.
  useEffect(() => {
    if (!selectedId) { setLoaded(null); return; }
    let live = true;
    setError('');
    void client.call('annotation.read', { projectId, annotationId: selectedId }).then(
      full => { if (live) setLoaded(full); },
      e => { if (live) setError(e instanceof Error ? e.message : uiText("Could not read review note.")); },
    );
    return () => { live = false; };
  }, [client, projectId, selectedId, activeThreadSummary?.version]);

  const thread = loaded?.annotationId === selectedId ? loaded : activeThreadSummary;

  const openCount = useMemo(() => threads.filter((t: any) => t.status !== 'resolved').length, [threads]);
  const resolvedCount = threads.length - openCount;

  const filteredThreads = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...threads]
      .reverse()
      .filter((t: any) => {
        if (filter === 'open' && t.status === 'resolved') return false;
        if (filter === 'resolved' && t.status !== 'resolved') return false;
        if (!q) return true;
        const info = anchorLabelOf(t.anchor, t.source, snapshot.resources);
        const body = (t.messages ?? []).map((m: any) => m.draft?.text ?? '').join(' ');
        return `${info.title} ${info.location} ${t.stance ?? ''} ${body}`.toLowerCase().includes(q);
      });
  }, [threads, filter, query, snapshot.resources]);

  const canCaptureResource = snapshot.catalog.operations.some(
    op => op.method === 'resource.capture' && op.authorized && op.state === 'available',
  );

  async function startReviewOnPath(targetPath: string) {
    if (!canReview || capturing) return;
    setCapturing(true);
    setError('');
    try {
      let ref: Ref | null = null;
      // Reuse the latest captured resource for this path if already present, else capture cleanly.
      const existing = [...snapshot.resources].reverse().find(r => reviewPath(r) === targetPath);
      if (existing) {
        ref = { id: existing.id, version: existing.version };
      } else if (canCaptureResource) {
        const captured = await client.call('resource.capture', { projectId, path: targetPath });
        ref = { id: captured.id, version: captured.version };
      }
      if (!ref) {
        setError(uiText("Could not anchor a review note to {0} yet. Open the file in Studio and select lines to stick a note.", targetPath));
        return;
      }
      const anchor = { kind: 'resource', resource: ref, path: targetPath };
      setComposingAnchor({ anchor, label: targetPath.split('/').at(-1) ?? targetPath, path: targetPath });
      setComposeText('');
      setComposeStance(undefined);
      onSelectId('');
      requestAnimationFrame(() => composeInputRef.current?.focus({ preventScroll: true }));
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not prepare review note for this file."));
    } finally {
      setCapturing(false);
    }
  }

  const suggestedStance = useMemo(() => suggestEpistemicStance(composeText), [composeText]);
  const effectiveComposeStance: EpistemicStance | undefined =
    composeStance === undefined ? suggestedStance?.stance : (composeStance ?? undefined);

  async function submitCompose(alsoHandoff: boolean) {
    if (!composingAnchor || !composeText.trim() || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const annotationId = 'note-' + crypto.randomUUID().slice(0, 10);
      const trimmed = composeText.trim();
      const created = await client.call('annotation.create', {
        projectId,
        annotationId,
        expectedVersion: 0,
        changeId: 'create-' + annotationId,
        kind: alsoHandoff || /[?？]/.test(trimmed) ? 'question' : 'note',
        ...(effectiveComposeStance ? { stance: effectiveComposeStance } : {}),
        pinned: true,
        text: trimmed,
        anchor: composingAnchor.anchor,
      } as never);
      if (alsoHandoff) {
        try {
          const res = await collab.handoffNote(created);
          if (res.mode === 'copied') setNotice(uiText("Note saved & prompt copied for Agent."));
          else if (res.mode === 'dispatched') setNotice(uiText("Note saved & sent to active Agent."));
        } catch {
          setNotice(uiText("Note saved. Open an Agent conversation to ask about it."));
        }
      }
      setComposingAnchor(null);
      setComposeText('');
      onClearInitialAnchor();
      onSelectId(created.annotationId);
      setLoaded(created);
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not save review note."));
    } finally {
      setBusy(false);
    }
  }

  async function submitReply(resolveAfter = false) {
    if (!thread || !replyText.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const replyTo = thread.messages?.[0]?.id;
      const updated = await client.call('annotation.reply', {
        projectId,
        annotationId: thread.annotationId,
        expectedVersion: thread.version,
        changeId: 'reply-' + crypto.randomUUID().slice(0, 12),
        ...(replyTo ? { replyTo } : {}),
        text: replyText.trim(),
        ...(resolveAfter ? { resolve: true } : {}),
      } as never);
      setLoaded(updated);
      setReplyText('');
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not post reply."));
    } finally {
      setBusy(false);
    }
  }

  async function toggleStatus(target: any) {
    if (!target || busy) return;
    setBusy(true);
    setError('');
    try {
      const resolved = target.status === 'resolved';
      const updated = await client.call('annotation.update', {
        projectId,
        annotationId: target.annotationId,
        expectedVersion: target.version,
        changeId: 'status-' + crypto.randomUUID().slice(0, 12),
        status: resolved ? 'open' : 'resolved',
        pinned: resolved,
      } as never);
      if (thread?.annotationId === target.annotationId) setLoaded(updated);
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not update status."));
    } finally {
      setBusy(false);
    }
  }

  async function updateStance(target: any, nextStance: EpistemicStance | null) {
    if (!target || busy) return;
    setBusy(true);
    setError('');
    try {
      const updated = await client.call('annotation.update', {
        projectId,
        annotationId: target.annotationId,
        expectedVersion: target.version,
        changeId: 'stance-' + crypto.randomUUID().slice(0, 12),
        stance: nextStance,
      } as never);
      if (thread?.annotationId === target.annotationId) setLoaded(updated);
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not update stance."));
    } finally {
      setBusy(false);
    }
  }

  async function askAgentOnThread(target: any) {
    if (!target || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await collab.handoffNote(target);
      if (res.mode === 'dispatched') setNotice(uiText("Sent to active Agent."));
      else if (res.mode === 'copied') setNotice(uiText("Prompt copied to clipboard."));
    } catch (e: any) {
      setError(e?.message ?? uiText("Could not send note to Agent."));
    } finally {
      setBusy(false);
    }
  }

  async function deleteThread(target: any) {
    if (!target || busy) return;
    setBusy(true);
    setError('');
    try {
      await client.call('annotation.delete', {
        projectId,
        annotationId: target.annotationId,
        expectedVersion: target.version,
        changeId: 'del-' + crypto.randomUUID().slice(0, 12),
      } as never);
      onSelectId('');
      setLoaded(null);
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not delete review note."));
    } finally {
      setBusy(false);
    }
  }

  const threadPath = thread ? anchorPathOf(thread.anchor, thread.source, snapshot.resources) : null;
  const threadInfo = thread ? anchorLabelOf(thread.anchor, thread.source, snapshot.resources) : null;
  const threadRef: Ref | null = thread?.anchor?.resource ?? null;

  return (
    <aside className="review-drawer" aria-label={uiText("Review notes")}>
      <header className="review-drawer-head">
        {thread || composingAnchor ? (
          <button
            type="button"
            className="icon-button"
            aria-label={uiText("Back to all review notes")}
            title={uiText("All review notes")}
            onClick={() => {
              onSelectId('');
              setComposingAnchor(null);
              onClearInitialAnchor();
              setError('');
              setNotice('');
            }}
          >
            <Icon name="back" size={15} />
          </button>
        ) : (
          <Icon name="sticky" size={15} />
        )}
        <div className="review-drawer-title">
          <strong>{composingAnchor ? uiText("New review note") : thread ? (threadInfo?.title ?? uiText("Review note")) : uiText("Review notes")}</strong>
          {!thread && !composingAnchor && (
            <small>{openCount} {getLanguage().t.openKey}{resolvedCount > 0 ? ` · ${resolvedCount} resolved` : ''}</small>
          )}
        </div>
        <span className="review-drawer-head-actions">
          {!thread && !composingAnchor && threads.length > 0 && canReview && activeFilePath && (
            <button
              type="button"
              className="review-drawer-quick-btn"
              disabled={capturing}
              title={uiText("Stick a review note on {0}", activeFilePath)}
              onClick={() => void startReviewOnPath(activeFilePath)}
            >
              <Icon name="sticky-plus" size={13} />
              <span>{uiText("Note file")}</span>
            </button>
          )}
          <button type="button" className="icon-button" aria-label={uiText("Close review drawer")} title={getLanguage().t.close} onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </span>
      </header>

      {error && <p className="review-drawer-alert" role="alert">{error}</p>}
      {notice && <p className="review-drawer-notice" role="status">{notice}</p>}

      {composingAnchor ? (
        <div className="review-drawer-body review-drawer-compose">
          <div className="review-anchor-pill">
            <Icon name={anchorIconOf(composingAnchor.anchor, composingAnchor.path ?? null)} size={13} />
            <span>{composingAnchor.label}</span>
            {composingAnchor.path && onOpenPath && (
              <button type="button" className="text-button" onClick={() => onOpenPath(composingAnchor.path!)}>
                {getLanguage().t.open} <Icon name="arrow-up-right" size={12} />
              </button>
            )}
          </div>
          <textarea
            ref={composeInputRef}
            className="review-drawer-textarea"
            rows={5}
            placeholder={uiText("Write what looks questionable, needs revision, or should be protected…")}
            value={composeText}
            disabled={busy}
            onChange={e => setComposeText(e.target.value)}
            {...composeIme.bind}
            onKeyDown={e => {
              if (composeIme.isBlocked(e)) { if (e.key === 'Escape') e.stopPropagation(); return; }
              if (composeIme.isSubmitKey(e) && composeText.trim()) {
                e.preventDefault();
                void submitCompose(false);
              } else if (composeIme.isEscape(e)) {
                e.preventDefault();
                e.stopPropagation();
                setComposingAnchor(null);
                onClearInitialAnchor();
              }
            }}
          />
          <div className="review-stance-row" role="group" aria-label={uiText("Review stance")}>
            {EPISTEMIC_STANCES.map(st => {
              const active = effectiveComposeStance === st;
              return (
                <button
                  key={st}
                  type="button"
                  className={'review-stance-chip stance-' + st + (active ? ' active' : '')}
                  aria-pressed={active}
                  title={stanceMeta[st].hint}
                  onClick={() => setComposeStance(curr => (curr === st ? null : st))}
                >
                  {stanceMeta[st].label}
                </button>
              );
            })}
          </div>
          <div className="review-compose-actions">
            <button type="button" className="small-button" disabled={busy} onClick={() => { setComposingAnchor(null); onClearInitialAnchor(); }}>
              {getLanguage().t.cancel}
            </button>
            <button type="button" className="small-button" disabled={busy || !composeText.trim()} onClick={() => void submitCompose(false)}>
              {uiText("Stick note")}
            </button>
            <button type="button" className="small-button primary" disabled={busy || !composeText.trim()} onClick={() => void submitCompose(true)}>
              {uiText("Stick &amp; Ask Agent")}
            </button>
          </div>
        </div>
      ) : thread ? (
        <div className="review-drawer-body review-drawer-detail">
          <div className="review-anchor-bar">
            <div className="review-anchor-pill">
              <Icon name={anchorIconOf(thread.anchor, threadPath)} size={13} />
              <span title={threadInfo?.location}>{threadInfo?.location}</span>
            </div>
            <div className="review-anchor-links">
              {threadPath && onOpenPath && (
                <button type="button" className="text-button" onClick={() => onOpenPath(threadPath)}>
                  {getLanguage().t.openInStudio} <Icon name="arrow-up-right" size={12} />
                </button>
              )}
              {threadRef && (
                <button type="button" className="text-button" onClick={() => setReaderRef(threadRef)}>
                  {uiText("Snapshot")}
                </button>
              )}
            </div>
          </div>

          <div className="review-detail-meta">
            <span className={'review-status-pill ' + (thread.status === 'resolved' ? 'resolved' : 'open')}>
              {thread.status === 'resolved' ? uiText("Resolved") : getLanguage().t.open}
            </span>
            <div className="review-stance-row compact" role="group" aria-label={uiText("Review stance")}>
              {EPISTEMIC_STANCES.map(st => {
                const active = thread.stance === st;
                return (
                  <button
                    key={st}
                    type="button"
                    disabled={busy}
                    className={'review-stance-chip stance-' + st + (active ? ' active' : '')}
                    aria-pressed={active}
                    title={stanceMeta[st].hint}
                    onClick={() => void updateStance(thread, active ? null : st)}
                  >
                    {stanceMeta[st].label}
                  </button>
                );
              })}
            </div>
          </div>

          <ol className="review-thread-msgs">
            {(thread.messages ?? []).map((msg: any, idx: number) => {
              const who = collab.agentInfo(msg.author);
              return (
                <li key={msg.id ?? idx} className={'review-msg' + (who.isAgent ? ' agent' : ' human')}>
                  <div className="review-msg-head">
                    {who.isAgent ? <ProviderMark name={who.markName} size={13} /> : <span className="review-msg-dot" aria-hidden="true" />}
                    <strong>{who.name}</strong>
                    <small>{shortAge(msg.at)}</small>
                  </div>
                  <div className="review-msg-body">
                    <AgentMarkdown text={msg.draft?.text ?? ''} streaming={false} />
                  </div>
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
                    <small>{shortAge(d.at)}</small>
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
                    void submitReply(false);
                  }
                }}
              />
              <div className="review-reply-actions">
                <button type="button" className="small-button" disabled={busy || !replyText.trim()} onClick={() => void submitReply(true)}>
                  {uiText("Reply &amp; Resolve")}
                </button>
                <button type="button" className="small-button primary" disabled={busy || !replyText.trim()} onClick={() => void submitReply(false)}>
                  {uiText("Post")}
                </button>
              </div>
            </div>
          )}

          <div className="review-detail-foot">
            <button type="button" className="small-button" disabled={busy} onClick={() => void toggleStatus(thread)}>
              <Icon name={thread.status === 'resolved' ? 'restore' : 'check'} size={13} />
              <span>{thread.status === 'resolved' ? uiText("Reopen") : uiText("Resolve")}</span>
            </button>
            {thread.status !== 'resolved' && (
              <button type="button" className="small-button" disabled={busy} onClick={() => void askAgentOnThread(thread)}>
                <Icon name="chat" size={13} />
                <span>{thread.handoff ? uiText("Nudge Agent") : uiText("Ask Agent")}</span>
              </button>
            )}
            <button type="button" className="small-button" disabled={busy} onClick={() => setExportId(thread.annotationId)} title={uiText("Preview and export offline read-only evidence bundle")}>
              <Icon name="download" size={13} />
              <span>{uiText("Evidence")}</span>
            </button>
            <button type="button" className="icon-button review-delete-btn" disabled={busy} aria-label={uiText("Delete review note")} title={uiText("Delete note")} onClick={() => void deleteThread(thread)}>
              <Icon name="trash" size={13} />
            </button>
          </div>
        </div>
      ) : (
        <div className="review-drawer-body">
          {threads.length > 0 && (
            <>
              <div className="review-filter-bar">
                <div className="review-filter-pills" role="tablist" aria-label={uiText("Filter review notes")}>
                  {([
                    ['open', uiText("Open ({0})", openCount)],
                    ['resolved', uiText("Resolved ({0})", resolvedCount)],
                    ['all', uiText("All ({0})", threads.length)],
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={filter === key}
                      className={'review-filter-pill' + (filter === key ? ' active' : '')}
                      onClick={() => setFilter(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {threads.length > 3 && (
                <div className="review-drawer-search">
                  <Icon name="search" size={13} />
                  <input
                    type="text"
                    value={query}
                    placeholder={uiText("Filter by file, stance, or note…")}
                    aria-label={uiText("Filter review notes")}
                    spellCheck={false}
                    onChange={e => setQuery(e.target.value)}
                    {...searchIme.bind}
                  />
                  {query && <button type="button" className="icon-button" aria-label={uiText("Clear filter")} onClick={() => setQuery('')}><Icon name="close" size={12} /></button>}
                </div>
              )}
            </>
          )}

          {filteredThreads.length > 0 ? (
            <ul className="review-drawer-list">
              {filteredThreads.map((t: any) => {
                const info = anchorLabelOf(t.anchor, t.source, snapshot.resources);
                const path = anchorPathOf(t.anchor, t.source, snapshot.resources);
                const first = t.messages?.[0];
                const who = first ? collab.agentInfo(first.author) : { name: uiText("You"), markName: uiText("You"), isAgent: false };
                const text = String(first?.draft?.text ?? '').replace(/\s+/g, ' ').trim();
                const replyCount = Math.max(0, (t.messages?.length ?? 1) - 1);
                const resolved = t.status === 'resolved';
                return (
                  <li key={t.annotationId} className={'review-card' + (resolved ? ' resolved' : '')}>
                    <button type="button" className="review-card-main" onClick={() => onSelectId(t.annotationId)}>
                      <div className="review-card-top">
                        <span className="review-card-loc">
                          <Icon name={anchorIconOf(t.anchor, path)} size={12} />
                          <strong>{info.location}</strong>
                        </span>
                        {t.stance && <span className={'review-stance-tag stance-' + t.stance}>{stanceMeta[t.stance as EpistemicStance]?.label ?? t.stance}</span>}
                      </div>
                      <p className="review-card-text">{text || '(Empty note)'}</p>
                      <div className="review-card-foot">
                        <span className="review-card-who">
                          {who.isAgent ? <ProviderMark name={who.markName} size={12} /> : <span className="review-msg-dot" aria-hidden="true" />}
                          <span>{who.name}</span>
                        </span>
                        <span>{replyCount > 0 ? `${replyCount} ${replyCount === 1 ? 'reply' : 'replies'}` : resolved ? uiText("Resolved") : getLanguage().t.open}</span>
                        <span>{shortAge(first?.at)}</span>
                      </div>
                    </button>
                    {path && onOpenPath && (
                      <button
                        type="button"
                        className="icon-button review-card-jump"
                        aria-label={uiText("Open {0} in Studio", info.title)}
                        title={uiText("Open {0} in Studio", path)}
                        onClick={() => onOpenPath(path)}
                      >
                        <Icon name="arrow-up-right" size={13} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="review-drawer-empty">
              <span className="review-empty-emblem" aria-hidden="true"><Icon name="sticky" size={20} /></span>
              <strong>{threads.length > 0 ? uiText("No matching review notes") : uiText("Review happens directly on your work")}</strong>
              <p>
                {threads.length > 0
                  ? uiText("Try switching filters or clearing the search query.")
                  : uiText("Select lines in a script or note, click cells in a table, or mark a region on a figure in Studio to stick a review note right where the question lives.")}
              </p>
              {threads.length === 0 && canReview && activeFilePath && (
                <button type="button" className="small-button primary" disabled={capturing} onClick={() => void startReviewOnPath(activeFilePath)}>
                  <Icon name="sticky-plus" size={13} />
                  <span>{uiText("Note")} {activeFilePath.split('/').at(-1)}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {readerRef && (
        <Reader selected={readerRef} snapshot={snapshot} client={client} close={() => setReaderRef(null)} />
      )}
      {exportId && (
        <EvidenceExport client={client} projectId={projectId} annotationId={exportId} onClose={() => setExportId('')} />
      )}
    </aside>
  );
}
