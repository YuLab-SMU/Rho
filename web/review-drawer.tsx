import { getLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { describeAnchor, EPISTEMIC_STANCES, suggestEpistemicStance, type EpistemicStance } from '@rho-workspace/plugin-annotations/ui';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { type Ref, reviewPath } from '../src/recorded-files.js';
import { Icon, type IconName } from './icons.js';
import { useImeGuard } from './platform.js';
import { useStudioCollab } from './studio-collab.js';
import { localizeAnchorLabel, requestStickyFocus, stanceCopy, stanceLabel } from './sticky-meta.js';
import { ReviewNoteCard, ReviewNoteDetail, type AnchorSummary } from './review-drawer-views.js';
import { Reader } from './result-reader.js';
import { EvidenceExport } from './review.js';
import './review-drawer.css';

type FilterKind = 'open' | 'resolved' | 'all';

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

function anchorSummaryOf(anchor: any, source: any, resources: readonly any[]): AnchorSummary {
  const path = anchorPathOf(anchor, source, resources);
  const file = path ? (path.split('/').at(-1) ?? path) : null;
  const icon = anchorIconOf(anchor, path);
  let desc = '';
  try {
    const raw = describeAnchor({ anchor, source });
    if (typeof raw === 'string') desc = raw.trim();
  } catch { /* fallback below */ }

  const generic = !desc || /^(project note|resource|file|result|document|note|file note)$/i.test(desc);
  if (file) {
    if (generic || desc.toLowerCase() === file.toLowerCase()) {
      if (anchor?.kind === 'document' && Array.isArray(anchor.lines)) {
        const [a, b] = anchor.lines;
        const subloc = a === b ? `L${a}` : `L${a}–${b}`;
        return { title: file, subloc, location: `${file} · ${subloc}`, path, icon };
      }
      return { title: file, subloc: '', location: file, path, icon };
    }
    const prefix = `${file} · `;
    const subloc = localizeAnchorLabel(desc.startsWith(prefix) ? desc.slice(prefix.length) : desc);
    return { title: file, subloc, location: `${file} · ${subloc}`, path, icon };
  }
  if (!generic) {
    const clean = localizeAnchorLabel(desc);
    return { title: clean, subloc: '', location: clean, path, icon };
  }
  return { title: uiText("Result"), subloc: '', location: path ?? uiText("Project artifact"), path, icon };
}

function anchorExcerptOf(anchor: any): string | null {
  if (!anchor) return null;
  if (anchor.kind === 'document' && typeof anchor.quote?.exact === 'string') {
    const clean = anchor.quote.exact.trim();
    if (clean) return clean.length > 220 ? clean.slice(0, 218) + '…' : clean;
  }
  if (anchor.kind === 'table') {
    if (Array.isArray(anchor.rowSnapshots) && anchor.rowSnapshots.length > 0) {
      const labels = anchor.rowSnapshots.slice(0, 4).map((r: any) => r.label ?? `#${(r.index ?? 0) + 1}`);
      return labels.join(', ') + (anchor.rowSnapshots.length > 4 ? ` +${anchor.rowSnapshots.length - 4}` : '');
    }
    if (anchor.filter) return `${anchor.filter.column} ${anchor.filter.op} ${anchor.filter.value ?? ''}`.trim();
  }
  return null;
}

export function ReviewDrawer({
  client,
  snapshot,
  principalId,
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
  principalId?: string;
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
  const [stanceFilter, setStanceFilter] = useState<EpistemicStance | 'all'>('all');
  const [groupByFile, setGroupByFile] = useState(false);
  const [query, setQuery] = useState('');
  const [loaded, setLoaded] = useState<any>(null);
  const [replyText, setReplyText] = useState('');
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [readerRef, setReaderRef] = useState<Ref | null>(null);
  const [exportId, setExportId] = useState('');
  const [composingAnchor, setComposingAnchor] = useState<{ anchor: any; label: string; path?: string | null } | null>(null);
  const [composeText, setComposeText] = useState('');
  const [composeStance, setComposeStance] = useState<EpistemicStance | null | undefined>(undefined);
  const [capturing, setCapturing] = useState(false);
  const searchIme = useImeGuard();
  const replyIme = useImeGuard();
  const editIme = useImeGuard();
  const composeIme = useImeGuard();
  const composeInputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!initialAnchor) return;
    const info = anchorSummaryOf(initialAnchor, null, snapshot.resources);
    setComposingAnchor({ anchor: initialAnchor, label: info.location, path: info.path });
    setComposeText('');
    setComposeStance(undefined);
    onSelectId('');
    requestAnimationFrame(() => composeInputRef.current?.focus({ preventScroll: true }));
  }, [initialAnchor]);

  const activeThreadSummary = useMemo(
    () => (selectedId ? threads.find((t: any) => t.annotationId === selectedId) ?? null : null),
    [threads, selectedId],
  );

  useEffect(() => {
    setEditingMsgId(null);
    setEditDraft('');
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
  const availableStances = useMemo(() => {
    const used = new Set<EpistemicStance>();
    for (const t of threads as any[]) {
      if (t.stance && EPISTEMIC_STANCES.includes(t.stance)) used.add(t.stance);
    }
    return EPISTEMIC_STANCES.filter(st => used.has(st));
  }, [threads]);

  const filteredThreads = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...threads]
      .reverse()
      .filter((t: any) => {
        if (filter === 'open' && t.status === 'resolved') return false;
        if (filter === 'resolved' && t.status !== 'resolved') return false;
        if (stanceFilter !== 'all' && t.stance !== stanceFilter) return false;
        if (!q) return true;
        const info = anchorSummaryOf(t.anchor, t.source, snapshot.resources);
        const body = (t.messages ?? []).map((m: any) => m.draft?.text ?? '').join(' ');
        return `${info.title} ${info.location} ${t.stance ?? ''} ${stanceLabel(t.stance)} ${body}`.toLowerCase().includes(q);
      });
  }, [threads, filter, stanceFilter, query, snapshot.resources]);

  const groupedByFile = useMemo(() => {
    if (!groupByFile) return null;
    const map = new Map<string, { key: string; path: string | null; title: string; icon: IconName; items: any[] }>();
    for (const t of filteredThreads) {
      const info = anchorSummaryOf(t.anchor, t.source, snapshot.resources);
      const key = info.path ?? '__other__';
      const existing = map.get(key);
      if (existing) existing.items.push(t);
      else map.set(key, { key, path: info.path, title: info.path ? info.title : uiText("Other notes"), icon: info.icon, items: [t] });
    }
    return [...map.values()];
  }, [groupByFile, filteredThreads, snapshot.resources]);

  const canCaptureResource = snapshot.catalog.operations.some(
    op => op.method === 'resource.capture' && op.authorized && op.state === 'available',
  );

  function jumpToThread(t: any) {
    const p = anchorPathOf(t.anchor, t.source, snapshot.resources);
    if (!p || !onOpenPath) return;
    requestStickyFocus(t.annotationId, p);
    onOpenPath(p);
  }

  async function startReviewOnPath(targetPath: string) {
    if (!canReview || capturing) return;
    setCapturing(true);
    setError('');
    try {
      let ref: Ref | null = null;
      const existing = [...snapshot.resources].reverse().find(r => reviewPath(r) === targetPath);
      if (existing) ref = { id: existing.id, version: existing.version };
      else if (canCaptureResource) {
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
    setBusy(true); setError(''); setNotice('');
    try {
      const annotationId = 'note-' + crypto.randomUUID().slice(0, 10);
      const trimmed = composeText.trim();
      const created = await client.call('annotation.create', {
        projectId, annotationId, expectedVersion: 0, changeId: 'create-' + annotationId,
        kind: alsoHandoff || /[?？]/.test(trimmed) ? 'question' : 'note',
        ...(effectiveComposeStance ? { stance: effectiveComposeStance } : {}),
        pinned: true, text: trimmed, anchor: composingAnchor.anchor,
      } as never);
      if (alsoHandoff) {
        try {
          const res = await collab.handoffNote(created);
          setNotice(res.mode === 'copied' ? uiText("Note saved & prompt copied for Agent.") : uiText("Note saved & sent to active Agent."));
        } catch {
          setNotice(uiText("Note saved. Open an Agent conversation to ask about it."));
        }
      }
      setComposingAnchor(null); setComposeText(''); onClearInitialAnchor();
      onSelectId(created.annotationId); setLoaded(created);
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not save review note."));
    } finally { setBusy(false); }
  }

  async function submitReply(resolveAfter = false) {
    if (!thread || !replyText.trim() || busy) return;
    setBusy(true); setError('');
    try {
      const replyTo = thread.messages?.[0]?.id;
      const updated = await client.call('annotation.reply', {
        projectId, annotationId: thread.annotationId, expectedVersion: thread.version,
        changeId: 'reply-' + crypto.randomUUID().slice(0, 12),
        ...(replyTo ? { replyTo } : {}), text: replyText.trim(), ...(resolveAfter ? { resolve: true } : {}),
      } as never);
      setLoaded(updated); setReplyText('');
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not post reply."));
    } finally { setBusy(false); }
  }

  async function saveMessageEdit(messageId: string, originalText: string) {
    const trimmed = editDraft.trim();
    if (!thread || !trimmed || busy) return;
    if (trimmed === originalText.trim()) { setEditingMsgId(null); return; }
    setBusy(true); setError('');
    try {
      const updated = await client.call('annotation.update', {
        projectId, annotationId: thread.annotationId, expectedVersion: thread.version,
        changeId: 'edit-' + crypto.randomUUID().slice(0, 12), editMessage: { messageId, text: trimmed },
      } as never);
      setLoaded(updated); setEditingMsgId(null); setEditDraft('');
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not edit note."));
    } finally { setBusy(false); }
  }

  async function toggleStatus(target: any) {
    if (!target || busy) return;
    setBusy(true); setError('');
    try {
      const resolved = target.status === 'resolved';
      const updated = await client.call('annotation.update', {
        projectId, annotationId: target.annotationId, expectedVersion: target.version,
        changeId: 'status-' + crypto.randomUUID().slice(0, 12), status: resolved ? 'open' : 'resolved', pinned: resolved,
      } as never);
      if (thread?.annotationId === target.annotationId) setLoaded(updated);
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not update status."));
    } finally { setBusy(false); }
  }

  async function updateStance(target: any, nextStance: EpistemicStance | null) {
    if (!target || busy) return;
    setBusy(true); setError('');
    try {
      const updated = await client.call('annotation.update', {
        projectId, annotationId: target.annotationId, expectedVersion: target.version,
        changeId: 'stance-' + crypto.randomUUID().slice(0, 12), stance: nextStance,
      } as never);
      if (thread?.annotationId === target.annotationId) setLoaded(updated);
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not update stance."));
    } finally { setBusy(false); }
  }

  async function askAgentOnThread(target: any) {
    if (!target || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const res = await collab.handoffNote(target);
      setNotice(res.mode === 'dispatched' ? uiText("Sent to active Agent.") : uiText("Prompt copied to clipboard."));
    } catch (e: any) {
      setError(e?.message ?? uiText("Could not send note to Agent."));
    } finally { setBusy(false); }
  }

  async function deleteThread(target: any) {
    if (!target || busy) return;
    setBusy(true); setError('');
    try {
      await client.call('annotation.delete', {
        projectId, annotationId: target.annotationId, expectedVersion: target.version,
        changeId: 'del-' + crypto.randomUUID().slice(0, 12),
      } as never);
      onSelectId(''); setLoaded(null);
    } catch (e: any) {
      setError(e?.error?.message ?? e?.message ?? uiText("Could not delete review note."));
    } finally { setBusy(false); }
  }

  const threadInfo = thread ? anchorSummaryOf(thread.anchor, thread.source, snapshot.resources) : null;

  return (
    <aside className="review-drawer" aria-label={uiText("Review notes")}>
      <header className="review-drawer-head">
        {thread || composingAnchor ? (
          <button
            type="button"
            className="icon-button"
            aria-label={uiText("Back to all review notes")}
            title={uiText("All review notes")}
            onClick={() => { onSelectId(''); setComposingAnchor(null); onClearInitialAnchor(); setError(''); setNotice(''); }}
          >
            <Icon name="back" size={15} />
          </button>
        ) : (
          <Icon name="sticky" size={15} />
        )}
        <div className="review-drawer-title">
          <strong>
            {composingAnchor ? uiText("New review note") : thread ? (threadInfo?.title ?? uiText("Review note")) : uiText("Review notes")}
          </strong>
          {!thread && !composingAnchor && (
            <small>
              {openCount > 0 ? uiText("{0} open", openCount) : uiText("All resolved")}
              {openCount > 0 && resolvedCount > 0 ? (" " + uiText("· {0} resolved", resolvedCount)) : ''}
            </small>
          )}
          {thread && threadInfo?.subloc && <small>{threadInfo.subloc}</small>}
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
              <span>{uiText("Stick note")}</span>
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
              if (composeIme.isSubmitKey(e) && composeText.trim()) { e.preventDefault(); void submitCompose(false); }
              else if (composeIme.isEscape(e)) { e.preventDefault(); e.stopPropagation(); setComposingAnchor(null); onClearInitialAnchor(); }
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
                  title={stanceCopy[st].hint()}
                  onClick={() => setComposeStance(curr => (curr === st ? null : st))}
                >
                  {stanceCopy[st].label()}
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
              {uiText("Stick & Ask Agent")}
            </button>
          </div>
        </div>
      ) : thread && threadInfo ? (
        <ReviewNoteDetail
          thread={thread}
          info={threadInfo}
          excerpt={anchorExcerptOf(thread.anchor)}
          principalId={principalId}
          canReview={canReview}
          busy={busy}
          agentInfo={collab.agentInfo}
          replyText={replyText}
          setReplyText={setReplyText}
          editingMsgId={editingMsgId}
          setEditingMsgId={setEditingMsgId}
          editDraft={editDraft}
          setEditDraft={setEditDraft}
          replyIme={replyIme}
          editIme={editIme}
          onJump={threadInfo.path && onOpenPath ? () => jumpToThread(thread) : undefined}
          onOpenSnapshot={setReaderRef}
          onUpdateStance={next => void updateStance(thread, next)}
          onSaveEdit={(id, orig) => void saveMessageEdit(id, orig)}
          onSubmitReply={res => void submitReply(res)}
          onToggleStatus={() => void toggleStatus(thread)}
          onAskAgent={() => void askAgentOnThread(thread)}
          onExport={() => setExportId(thread.annotationId)}
          onDelete={() => void deleteThread(thread)}
        />
      ) : (
        <div className="review-drawer-body">
          {threads.length > 0 && (
            <div className="review-controls">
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
                {threads.length > 1 && (
                  <button
                    type="button"
                    className={'icon-button review-group-btn' + (groupByFile ? ' active' : '')}
                    aria-pressed={groupByFile}
                    aria-label={groupByFile ? uiText("List view") : uiText("Group by file")}
                    title={groupByFile ? uiText("List view") : uiText("Group by file")}
                    onClick={() => setGroupByFile(v => !v)}
                  >
                    <Icon name={groupByFile ? 'list' : 'folder'} size={14} />
                  </button>
                )}
              </div>

              {threads.length > 1 && (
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

              {availableStances.length > 1 && (
                <div className="review-stance-filter" role="group" aria-label={uiText("Review stance")}>
                  <button
                    type="button"
                    className={'review-stance-pill' + (stanceFilter === 'all' ? ' active' : '')}
                    aria-pressed={stanceFilter === 'all'}
                    onClick={() => setStanceFilter('all')}
                  >
                    {uiText("All stances")}
                  </button>
                  {availableStances.map(st => (
                    <button
                      key={st}
                      type="button"
                      className={'review-stance-pill stance-' + st + (stanceFilter === st ? ' active' : '')}
                      aria-pressed={stanceFilter === st}
                      onClick={() => setStanceFilter(curr => (curr === st ? 'all' : st))}
                    >
                      <span className={'review-stance-dot stance-' + st} aria-hidden="true" />
                      {stanceCopy[st].label()}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {filteredThreads.length > 0 ? (
            groupedByFile ? (
              <div className="review-groups">
                {groupedByFile.map(group => (
                  <section key={group.key} className="review-file-group">
                    <header className="review-file-group-head">
                      <Icon name={group.icon} size={12} />
                      <strong title={group.path ?? undefined}>{group.title}</strong>
                      <span className="review-file-group-count">{group.items.length}</span>
                      {group.path && onOpenPath && (
                        <button
                          type="button"
                          className="icon-button review-file-group-open"
                          aria-label={uiText("Open {0} in Studio", group.title)}
                          title={uiText("Open {0} in Studio", group.path)}
                          onClick={() => onOpenPath(group.path!)}
                        >
                          <Icon name="arrow-up-right" size={12} />
                        </button>
                      )}
                    </header>
                    <ul className="review-drawer-list">
                      {group.items.map(t => {
                        const info = anchorSummaryOf(t.anchor, t.source, snapshot.resources);
                        return (
                          <ReviewNoteCard
                            key={t.annotationId}
                            thread={t}
                            info={info}
                            compactFile
                            canReview={canReview}
                            busy={busy}
                            agentInfo={collab.agentInfo}
                            onSelect={() => onSelectId(t.annotationId)}
                            onToggleStatus={() => void toggleStatus(t)}
                            onJump={info.path && onOpenPath ? () => jumpToThread(t) : undefined}
                          />
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </div>
            ) : (
              <ul className="review-drawer-list">
                {filteredThreads.map((t: any) => {
                  const info = anchorSummaryOf(t.anchor, t.source, snapshot.resources);
                  return (
                    <ReviewNoteCard
                      key={t.annotationId}
                      thread={t}
                      info={info}
                      compactFile={false}
                      canReview={canReview}
                      busy={busy}
                      agentInfo={collab.agentInfo}
                      onSelect={() => onSelectId(t.annotationId)}
                      onToggleStatus={() => void toggleStatus(t)}
                      onJump={info.path && onOpenPath ? () => jumpToThread(t) : undefined}
                    />
                  );
                })}
              </ul>
            )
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

      {readerRef && <Reader selected={readerRef} snapshot={snapshot} client={client} close={() => setReaderRef(null)} />}
      {exportId && <EvidenceExport client={client} projectId={projectId} annotationId={exportId} onClose={() => setExportId('')} />}
    </aside>
  );
}
