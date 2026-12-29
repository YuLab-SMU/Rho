import { uiLocale, uiText } from './i18n/messages.js';
import { refreshKey, graphEvents } from '../src/observation.js';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { OwnerView } from './shell/owner.js';
import { ShellContext } from './shell-services.js';
import { Icon } from './icons.js';
import { AnchoredPopover } from './ui/index.js';
import { staleTable } from './table-compare-link.js';
import type { ProjectNotes } from './use-project-notes.js';
import { NoteBranches } from './note-branches.js';
import type { ServerClaimSummary } from './use-graph-projection.js';
import {
  buildImpactTriage,
  formatTransitionHeadline,
  type ClaimBadgeInfo,
  type ClaimBadgeTone,
  type ImpactTriageItem,
  type ImpactTriageReport,
  type TriageClaimInput,
  type TriageOpenNoteInput,
} from '../src/graph/triage.js';
import './notes.css';

export { notesTiming, useProjectNotes, type NotesSave, type ProjectNotes } from './use-project-notes.js';
const clock = (ms: number) => new Date(ms).toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

type UiMessage = Parameters<typeof uiText>[0];

export type EnrichedServerClaim = ServerClaimSummary & Partial<TriageClaimInput>;

const normal = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

const TONE_STYLE: Record<ClaimBadgeTone, CSSProperties> = {
  conflict: {
    display: 'inline-flex', alignItems: 'center', padding: '0 6px', borderRadius: 999,
    fontSize: 10.5, fontWeight: 600, color: 'var(--color-failed)', background: 'var(--color-failed-soft)',
    border: '1px solid var(--color-failed-line)',
  },
  affected: {
    display: 'inline-flex', alignItems: 'center', padding: '0 6px', borderRadius: 999,
    fontSize: 10.5, fontWeight: 580, color: 'var(--color-amber-text)', background: 'var(--color-amber-soft)',
    border: '1px solid var(--color-amber-line)',
  },
  'checked-scoped': {
    display: 'inline-flex', alignItems: 'center', padding: '0 6px', borderRadius: 999,
    fontSize: 10.5, fontWeight: 540, color: 'var(--color-ink)', background: 'var(--color-well)',
    border: '1px solid var(--color-hairline-strong)',
  },
  incomplete: {
    display: 'inline-flex', alignItems: 'center', padding: '0 6px', borderRadius: 999,
    fontSize: 10.5, fontWeight: 540, color: 'var(--color-amber-text)', background: 'var(--color-well)',
    border: '1px solid var(--color-hairline)',
  },
  unchecked: {
    display: 'inline-flex', alignItems: 'center', padding: '0 6px', borderRadius: 999,
    fontSize: 10.5, fontWeight: 500, color: 'var(--color-muted)', background: 'var(--color-well)',
    border: '1px solid var(--color-hairline)',
  },
};

function badgeLabel(badge: ClaimBadgeInfo): string {
  if (badge.tone === 'conflict') return uiText("Conflict" as UiMessage);
  if (badge.tone === 'affected') return badge.choiceSuperseded ? uiText("Choice superseded" as UiMessage) : uiText("Affected" as UiMessage);
  if (badge.tone === 'checked-scoped') {
    const matched = badge.exactFieldsCount + badge.roundedFieldsCount;
    return badge.applicableFieldsCount > 0
      ? uiText("Checked (scoped) · {0}/{1} fields match" as UiMessage, matched, badge.applicableFieldsCount)
      : uiText("Checked (scoped)" as UiMessage);
  }
  if (badge.tone === 'incomplete') {
    return badge.coverage === 'partial' && badge.uncoveredClauses.length > 0 ? uiText("Partial coverage" as UiMessage) : uiText("Incomplete" as UiMessage);
  }
  return uiText("Unchecked" as UiMessage);
}

/** Calm pull-based inline evidence capsules for Project notes (old -> new, rounded, choice-superseded, partial coverage). */
export function NotesClaimCapsules({
  triage,
  claimsById,
  snapshot,
  onCompare,
  onFileHistory,
}: {
  triage: ImpactTriageReport;
  claimsById: ReadonlyMap<string, EnrichedServerClaim>;
  snapshot?: WorkspaceSnapshot;
  onCompare?: (claim: ServerClaimSummary) => void;
  onFileHistory?: (path: string) => void;
}) {
  const ordered: ImpactTriageItem[] = [
    ...triage.conflicts,
    ...triage.affected,
    ...triage.incomplete,
    ...triage.intact,
  ];
  return (
    <div className="notes-claim-capsules" aria-label={uiText("Claims & evidence" as UiMessage)}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8, fontSize: 11 }}>
        <span data-triage-bucket="conflicts" style={TONE_STYLE.conflict}>{uiText("Conflicts" as UiMessage)} · {triage.counts.conflicts}</span>
        <span data-triage-bucket="affected" style={TONE_STYLE.affected}>{uiText("Affected" as UiMessage)} · {triage.counts.affected}</span>
        <span data-triage-bucket="incomplete" style={TONE_STYLE.incomplete}>{uiText("Incomplete" as UiMessage)} · {triage.counts.incomplete}</span>
        <span data-triage-bucket="intact" style={TONE_STYLE['checked-scoped']}>{uiText("Intact" as UiMessage)} · {triage.counts.intact}</span>
      </div>
      <ul className="overview-history-list">
        {ordered.slice(0, 8).map(item => {
          const claim = item.entryKind === 'claim' ? claimsById.get(item.id) : undefined;
          const names = [...new Set(item.paths.map(p => p.split('/').at(-1) || p))];
          const firstPath = claim?.staleFiles?.[0]?.path ?? item.paths[0];
          const table = claim && snapshot ? staleTable(claim, snapshot) : null;
          const badge = item.badge;
          const transitions = item.tableTransitions ?? [];
          const rounded = item.roundedFields ?? [];
          const uncovered = item.uncoveredClauses ?? [];
          const supersededBy = item.choiceRef?.supersededByChoiceId;
          const hasCapsule = transitions.length > 0 || rounded.length > 0 || uncovered.length > 0
            || item.reasons.includes('choice-superseded') || (item.gapReasons?.length ?? 0) > 0;

          return (
            <li key={item.id} className="overview-history-item" data-triage-bucket={item.bucket}>
              <div className="overview-history-copy">
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, marginBottom: 3 }}>
                  {badge ? (
                    <span data-badge-tone={badge.tone} style={TONE_STYLE[badge.tone]}>{badgeLabel(badge)}</span>
                  ) : (
                    <span style={TONE_STYLE[item.bucket === 'affected' ? 'affected' : 'incomplete']}>
                      {item.entryKind === 'note' ? uiText("Open handoff" as UiMessage) : item.entryKind === 'risk' ? uiText("Partial propagation" as UiMessage) : uiText("Unlinked input" as UiMessage)}
                    </span>
                  )}
                  {item.reusable && <small style={{ color: 'var(--color-muted)' }}>{uiText("Intact — reusable as-is" as UiMessage)}</small>}
                  {names.length > 0 && <small className="overview-history-files">{names.join(', ')}</small>}
                </div>
                <p>{item.text}</p>
                {rounded.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 3 }}>
                    {rounded.map(rf => (
                      <span
                        key={rf.field}
                        data-match-kind="rounded"
                        style={{
                          fontSize: 11, fontFamily: 'var(--font-mono)', padding: '0 6px', borderRadius: 999,
                          background: 'var(--color-well)', border: '1px solid var(--color-hairline)', color: 'var(--color-muted)',
                        }}
                      >
                        {rf.field}: {rf.reported ?? '—'} · {uiText("rounded (actual: {0})" as UiMessage, rf.actual ?? '—')}
                      </span>
                    ))}
                  </div>
                )}
                {hasCapsule && (
                  <details className="notes-evidence-capsule" style={{ marginTop: 4, fontSize: 11.5 }}>
                    <summary style={{ cursor: 'pointer', color: 'var(--color-accent-strong)', fontWeight: 540 }}>
                      {transitions.length > 0
                        ? formatTransitionHeadline(transitions[0]!, 84)
                        : item.reasons.includes('choice-superseded') && supersededBy
                          ? uiText("Superseded by choice {0}" as UiMessage, supersededBy)
                          : uncovered.length > 0
                            ? uiText("Uncovered clauses ({0})" as UiMessage, uncovered.length)
                            : uiText("Evidence capsule" as UiMessage)}
                    </summary>
                    <div style={{ marginTop: 4, display: 'grid', gap: 4, color: 'var(--color-muted)' }}>
                      {item.reasons.includes('choice-superseded') && (
                        <div data-capsule-kind="choice-superseded" style={{ color: 'var(--color-amber-text)' }}>
                          {supersededBy ? uiText("Superseded by choice {0}" as UiMessage, supersededBy) : uiText("Choice superseded" as UiMessage)}
                        </div>
                      )}
                      {transitions.map(tr => (
                        <div key={tr.path} data-capsule-kind="table-transition">
                          <div>{formatTransitionHeadline(tr, 180)}</div>
                          {tr.targetedRowChanges?.slice(0, 3).map(rc => (
                            <div key={`${rc.rowKey}:${rc.column}`} style={{ fontFamily: 'var(--font-mono)' }}>
                              {rc.rowKey} · {rc.column}: {rc.oldValue || '∅'} → {rc.newValue || '∅'}
                            </div>
                          ))}
                        </div>
                      ))}
                      {uncovered.length > 0 && (
                        <div data-capsule-kind="partial-coverage" style={{ color: 'var(--color-amber-text)' }}>
                          {uiText("Uncovered clauses ({0})" as UiMessage, uncovered.length)}: {uncovered.join(' · ')}
                        </div>
                      )}
                      {(item.gapReasons ?? []).slice(0, 2).map(r => <div key={r}>{r}</div>)}
                    </div>
                  </details>
                )}
                {table?.problem && <small className="overview-history-note">{table.problem}</small>}
              </div>
              <div className="overview-history-actions">
                {claim && table && !table.problem && onCompare && (
                  <button type="button" className="text-button" onClick={() => onCompare(claim)}>{uiText("Compare changes")}</button>
                )}
                {firstPath && onFileHistory && (
                  <button type="button" className="text-button" onClick={() => onFileHistory(firstPath)}>{uiText("View history")}</button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// The notes beside every Studio layout: one view of the shared buffer, read formatted, ticked in
// place and edited as Markdown. In a session's Studio it opens at that session's section.
export function NotesPanel({ notes, snapshot, client, principalId, section, onClose, onAbout }: {
  notes: ProjectNotes; snapshot: WorkspaceSnapshot; client: BrowserClient; principalId?: string;
  section: string | null; onClose: () => void; onAbout: (pluginId: string) => void;
}) {
  const shell = useContext(ShellContext);
  const [header, setHeader] = useState<HTMLElement | null>(null), body = useRef<HTMLDivElement>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyBtnRef = useRef<HTMLButtonElement>(null);
  const [allClaims, setAllClaims] = useState<EnrichedServerClaim[]>([]);
  const graphRevision = useRef<{ id: string; revision: string } | null>(null);
  const graphSupported = snapshot.catalog.operations.some(o => o.method === 'project.graph.read' && o.state === 'available' && o.authorized);
  useEffect(() => {
    if (!graphSupported) { graphRevision.current = null; setAllClaims([]); return; }
    let live = true;
    client.call('project.graph.read', {
      projectId: snapshot.project.id, claimsOnly: true,
      knownRevision: graphRevision.current?.id === snapshot.project.id ? graphRevision.current.revision : undefined,
    }).then(
      res => {
        if (!live || 'unchanged' in res) return;
        graphRevision.current = { id: snapshot.project.id, revision: res.revision };
        const rawClaims = (res as unknown as { claims?: EnrichedServerClaim[] })?.claims;
        setAllClaims(Array.isArray(rawClaims) ? rawClaims : []);
      },
      () => { if (live) { graphRevision.current = null; setAllClaims([]); } },
    );
    return () => { live = false; };
  }, [client, snapshot.project.id, refreshKey(snapshot, ...graphEvents), notes.text, graphSupported]);

  const staleClaims = useMemo(() => allClaims.filter(c => c.stale), [allClaims]);
  const claimsById = useMemo(() => new Map(allClaims.map(c => [c.id, c])), [allClaims]);
  const openAnnotations = useMemo(() => {
    const raw = (snapshot.annotations ?? []) as unknown as RhoOutput<'annotation.list'>;
    return raw.filter(a => a.status !== 'resolved') as unknown as TriageOpenNoteInput[];
  }, [snapshot.annotations]);
  const triage = useMemo(
    () => buildImpactTriage({ claims: allClaims as TriageClaimInput[], openNotes: openAnnotations }),
    [allClaims, openAnnotations],
  );

  const reader = snapshot.catalog.components.find(c => c.id === 'markdown.reader') ?? snapshot.catalog.components.find(c => c.id === 'rho.editor');
  const view = useMemo(
    () => notes.documentId && reader
      ? {
          id: 'project-notes',
          component: reader.id,
          version: reader.version,
          props: { title: uiText("Project notes"), ...(staleClaims.length ? { staleClaims } : {}) },
          bindings: { document: { kind: 'live-document' as const, documentId: notes.documentId } },
        }
      : null,
    [notes.documentId, reader?.id, reader?.version, staleClaims],
  );
  // The session's own section comes to the top of the panel when its Studio opens.
  useLayoutEffect(() => {
    const root = body.current;
    if (!root || !section) return;
    const find = () => [...root.querySelectorAll<HTMLElement>('[data-rho-heading]')].find(h => normal(h.textContent ?? '') === normal(section));
    let tries = 0;
    const timer = setInterval(() => {
      const heading = find();
      if (heading || ++tries > 20) {
        clearInterval(timer);
        root.querySelectorAll('.notes-current').forEach(h => h.classList.remove('notes-current'));
        if (heading) { heading.classList.add('notes-current'); heading.scrollIntoView({ block: 'start' }); }
      }
    }, 100);
    return () => clearInterval(timer);
  }, [section, notes.documentId]);
  const save = notes.save;
  const attentionCount = triage.counts.conflicts + triage.counts.affected + triage.counts.incomplete;
  const totalTriage = attentionCount + triage.counts.intact;
  const changedFileNames = [...new Set(staleClaims.flatMap(c => c.staleFiles.map(f => f.path.split('/').at(-1) || f.path)))];
  return <aside className="notes-panel" aria-label={uiText("Project notes")}>
    <header className="notes-head">
      <Icon name="document" size={15} />
      <span className="notes-title"><strong>{uiText("Project notes")}</strong>
        <span className="notes-subtitle">
          {save && <small className={'notes-save ' + save.state} role="status" title={save.note}>{save.state === 'saved' ? (uiText("Saved") + " ") + clock(save.at!) : save.state === 'saving' ? uiText("Saving…") : save.state === 'unsaved' ? uiText("Unsaved") : uiText("Not saved")}</small>}
          {totalTriage > 0 && (
            <>
              <button
                ref={historyBtnRef}
                type="button"
                className="notes-history-pill"
                aria-haspopup="dialog"
                aria-expanded={historyOpen}
                title={changedFileNames.length ? uiText("Inspect version history for: {0}", changedFileNames.join(', ')) : uiText("Impact triage" as UiMessage)}
                onClick={() => setHistoryOpen(v => !v)}
              >
                <Icon name="restore" size={11} />
                <span>
                  {attentionCount > 0
                    ? uiText("Triage · {0} to review" as UiMessage, attentionCount)
                    : uiText("Triage · all intact" as UiMessage)}
                </span>
              </button>
              <AnchoredPopover
                open={historyOpen}
                anchor={historyBtnRef.current}
                placement="bottom-start"
                sideOffset={6}
                onClose={() => setHistoryOpen(false)}
                className="overview-history-pop"
                role="dialog"
                label={uiText("Claims & evidence" as UiMessage)}
              >
                <div className="overview-history-head">
                  <strong>{uiText("Impact triage" as UiMessage)}</strong>
                  <span>{totalTriage} {totalTriage === 1 ? uiText("entry") : uiText("entries")}</span>
                </div>
                <NotesClaimCapsules
                  triage={triage}
                  claimsById={claimsById}
                  snapshot={snapshot}
                  onCompare={shell?.compareStaleClaim ? claim => { setHistoryOpen(false); shell.compareStaleClaim!(claim); } : undefined}
                  onFileHistory={shell?.openFileHistory ? filePath => { setHistoryOpen(false); shell.openFileHistory!(filePath); } : undefined}
                />
              </AnchoredPopover>
            </>
          )}
        </span>
      </span>
      <span ref={setHeader} className="notes-modes" />
      <button className="icon-button" aria-label={uiText("Hide notes")} title={uiText("Hide notes")} onClick={onClose}><Icon name="close" size={15} /></button>
    </header>
    <NoteBranches key={snapshot.project.id} snapshot={snapshot} client={client} />
    <div ref={body} className="notes-body">
      {notes.problem ? <p className="notes-note" role="alert">{notes.problem}</p>
        : !view ? <p className="notes-note">{uiText("Opening the notes…")}</p>
        : <>
          {!notes.text.trim() && <p className="notes-note">{uiText("Each session started in Rho keeps a section here: its question, data and method, key results and what is left to do. You can write here too.")}</p>}
          <OwnerView active params={{ view, snapshot, client, principalId, compositionId: 'project-notes', compositionVersion: 0, contextTarget: null, headerTarget: header, renderAllowed: true, onAbout }} />
        </>}
    </div>
  </aside>;
}
