import { getLanguage, useLanguage } from './i18n/index.js';
import { pluralSuffix, uiText } from './i18n/messages.js';
import { refreshKey, operationEvents, graphEvents } from '../src/observation.js';
import { ProjectGuide } from './project-guide.js';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import type { Language } from './explore.js';
import type { BrowserClient, CompositionSummary, ProjectSummary, WorkspaceSnapshot } from '../src/browser.js';
import { regions, type Region } from '../src/shell-layout.js';
import { executionWord, integrityWord, results, shortPath, type RunFacts } from '../src/execution-facts.js';
import { useRuns } from './executions.js';
import { projectName, place, SourceFolders, when } from './home.js';
import { notebookNames } from './explore.js';
import { Icon, type IconName } from './icons.js';
import { availability, fileIcon, resourceIcon, size, type Entry, type Section, type SourceRow } from './project.js';
import { compositionName, openReportPair, processConversation } from './canvas.js';
import { classifyManualWorkspace, sortManualWorkspaces } from '../src/workspace-kinds.js';
import { agentDisplayName, brandOf, ProviderMark } from './brand-marks.js';
import { imageType, isResult, walkLimits, type ProjectFiles, type SourceItem } from './sources.js';
import { RunView } from './shell/facts.js';
import { AgentActivity } from './agent-activity.js';
import { AgentPage } from './agent-manage.js';
import type { AgentTab } from './agent-tab.js';
import { AgentAccess } from './agents.js';
import { SharedNotes, TouchedFiles, useProjectWork, WorkSessions } from './work-progress.js';
import { useExternalConversations } from './external-conversations.js';
import { NotebookWorkSection, useNotebookWork } from '@rho-workspace/plugin-kernel/ui-light';
import { SkillsWorkSection, useSkillList } from './skills-work.js';
import { AnswerBoard } from './answer-board.js';
import { readPreview, type Preview } from './previews.js';
import { staleTable } from './table-compare-link.js';
import type { ServerClaimSummary } from './use-graph-projection.js';
import { ActionButton, AnchoredPopover, easings, RollingNumber, staggerDelay } from './ui/index.js';
import { ProjectAppearanceEditor } from './project-avatar.js';
import './overview.css';

// The Graph's record, drawn small on the Overview; loaded with the Graph's own code.
const WorkStrip = lazy(() => import('./graph.js').then(module => ({ default: module.WorkStrip })));
// The newest result leads at twice the size; the rest fill whole rows beside and below it.
const figureCount = (total: number) => total >= 6 ? 6 : total >= 3 ? 3 : total;
const viewIcon = (component: string, title: string): IconName => /table/.test(component) ? 'table' : /media|image/.test(component) ? 'image'
  : /\.(R|r|py|sh|sql|js|ts)$/.test(title) ? 'code' : /document|editor|note/.test(component) ? 'document' : 'file';
// A figure or result as a picture of itself: an image's pixels, a table's first rows, or its kind.
function Thumb({ client, snapshot, item, modifiedAt }: { client: BrowserClient; snapshot: WorkspaceSnapshot; item: SourceItem; modifiedAt?: string }) {
  const previewable = !!imageType(item.path) || /\.csv$/i.test(item.path);
  const [preview, setPreview] = useState<Preview | null>(null);
  useEffect(() => {
    if (!previewable) return;
    let live = true;
    readPreview(client, snapshot, { path: item.path, bytes: item.bytes, modifiedAt, resource: item.resource }).then(value => { if (live) setPreview(value); });
    return () => { live = false; };
  }, [item.path, item.bytes, modifiedAt, item.resource?.version]);
  if (previewable && !preview) return <span className="figure-thumb loading" aria-hidden="true" />;
  if (preview?.kind === 'image') return <span className="figure-thumb image"><img src={preview.url} alt="" /></span>;
  if (preview?.kind === 'table') return <span className="figure-thumb table" aria-hidden="true">
    <span style={{ gridTemplateColumns: `repeat(${preview.columns.length}, minmax(0, 1fr))` }}>
      {preview.columns.map(c => <b key={'h' + c}>{c}</b>)}
      {preview.rows.map((row, i) => preview.columns.map(c => <i key={i + c}>{row[c] === null || row[c] === undefined ? '' : String(row[c])}</i>))}
    </span>
  </span>;
  if (/\.pdf$/i.test(item.path)) return <span className="figure-thumb kind pdf" aria-hidden="true"><Icon name="document" size={26} stroke={1.4} /><small>PDF</small></span>;
  return <span className="figure-thumb kind" aria-hidden="true"><Icon name={fileIcon(item)} size={26} stroke={1.4} /></span>;
}

// A workspace drawn as its own arrangement: each split at its weights, each tab group as a
// pane naming its first view and how many more it holds.
function MiniLayout({ composition }: { composition: CompositionSummary }) {
  const root = regions(composition), views = new Map(composition.views.map(v => [v.id, v]));
  if (!root) return <span className="mini-layout empty">{uiText("Empty workspace")}</span>;
  const draw = (region: Region): ReactNode => {
    if (region.kind === 'split') return <span className={'mini-split ' + region.axis}>{region.children.map((child, i) => <span key={child.id} style={{ flexGrow: region.weights[i] ?? 1 }}>{draw(child)}</span>)}</span>;
    const shown = region.views.flatMap(id => views.get(id) ?? []), first = shown[0];
    const title = first ? String(first.props.title ?? first.id) : '';
    return <span className="mini-pane">
      <span className="mini-tabs">{shown.slice(0, 5).map((v, i) => <i key={v.id} className={i === 0 ? 'on' : undefined} />)}</span>
      {first && <span className="mini-face"><Icon name={viewIcon(String(first.component), title)} size={13} /><span>{title}</span></span>}
      {shown.length > 1 && <small>+{shown.length - 1}</small>}
    </span>;
  };
  return <span className="mini-layout" aria-hidden="true">{draw(root)}</span>;
}

// A kept version is stored under a content address; it is named by the project file it was taken from.
function shownPathOf(resource: { path: string; provenance?: unknown }) {
  return (resource.provenance as { originalPath?: string } | undefined)?.originalPath ?? resource.path;
}
function shownPath(at: string, project: ProjectSummary) {
  if (!at) return projectName(project);
  const [head, ...rest] = at.split('/');
  const source = head.startsWith('@') ? project.sources?.find(entry => '@' + entry.id === head) : undefined;
  return [source ? source.name : head, ...rest].join('/');
}
interface Props {
  project: ProjectSummary; snapshot: WorkspaceSnapshot; client: BrowserClient; section: Section;
  // The project notes as they stand: what the board says each file holds and the choices taken.
  notesText?: string;
  // The workspace the person shares with the Agent, where an opened file goes.
  workspace: () => string;
  // A table or script on the board, opened in Studio with the Notebook beside it.
  onExplore?: (path: string, language: Language) => void;
  onSources?: (row: SourceRow) => void;
  onSection: (section: Section) => void; onAgent: (conversationId?: string) => void;
  onOpenWorkspace: (inspection?: { conversationId: string; path?: string }) => void; onLayout: (id: string, view?: string) => void; onProjectChanged: (project: ProjectSummary) => void; onOpened: (id: string, view?: string) => void;
  category?: SourceRow; files?: ProjectFiles; sources?: Record<SourceRow, SourceItem[]> | null; onFile?: (row: SourceRow, item: SourceItem) => void;
  // The Agent page: a tab opened from a narrower link has no conversations here, only its handoff.
  linked?: boolean; onPath?: (path: string) => void; onNewConversation?: () => void; agentTab?: AgentTab; onAgentTab?: (tab: AgentTab) => void;
  // The Console, at one message's commands.
  onConsole?: (turn?: string) => void;
  onNotebook?: (notebook?: string | null) => void;
  onOpenNotes?: () => void;
  onOpenLayoutGallery?: () => void;
  onReview?: (id: string) => void;
  onCompareStaleClaim?: (claim: ServerClaimSummary) => void;
  onFileHistory?: (path: string) => void;
  notesTitles?: ReadonlyMap<string, string>;
}
type Review = Extract<RhoOutput<'project.graph.read'>, { claimsOnly: true }>['review'];

function EvidenceReview({ claims, review, onPath, onOpenNotes, onCompareStaleClaim, snapshot }: {
  claims: ServerClaimSummary[]; review?: Review;
} & Pick<Props, 'snapshot' | 'onPath' | 'onOpenNotes' | 'onCompareStaleClaim'>) {
  const choices = claims.filter(c => c.kind === 'choice' && c.choiceStatus !== 'superseded');
  const findings = claims.filter(c => c.kind === 'finding' && c.choiceStatus !== 'choice-superseded');
  const conflicts = findings.filter(c => c.consistency?.status === 'conflict');
  const unchecked = findings.filter(c => c.consistency?.status !== 'conflict' && c.consistency?.verdict !== 'checked-scoped');
  const stale = claims.filter(c => c.stale);
  const columns = review?.columns ?? [], scratch = review?.scratch ?? [];
  const irregularTables = review?.irregularTables ?? [];
  const narrativeConflicts = review?.narrativeConflicts ?? [];
  const totalConflictCount = conflicts.length + narrativeConflicts.length;
  const entries = [...new Set([...conflicts, ...stale, ...choices, ...unchecked])];
  if (!columns.length && !irregularTables.length && !narrativeConflicts.length && !scratch.length && !entries.length) return null;
  const file = (path: string) => onPath
    ? <button key={path} type="button" className="text-button" onClick={() => onPath(path)}>{path}</button>
    : <code key={path}>{path}</code>;
  const warning = (c: NonNullable<Review>['columns'][number]) => <div className="review-line" key={JSON.stringify([c.path, c.column])}>
    <b>{c.column} · {c.kind === 'zero' ? uiText("All {0} values are zero", c.rows) : uiText("All {0} values are missing", c.rows)}</b>
    {file(c.path)}
  </div>;
  const irregularWarning = (it: NonNullable<NonNullable<Review>['irregularTables']>[number]) => {
    const sample = it.sampleRows.slice(0, 4).map(r => `${r.row} (${r.fields})`).join(', ');
    return <div className="review-line" key={`irreg:${it.path}`} role="alert">
      <b>{uiText("CSV column shift · {0} row(s) differ from {1} header columns (rows: {2})", it.irregularRowCount, it.expectedColumns, sample)}</b>
      {file(it.path)}
    </div>;
  };
  const localizeNarrativeSummary = (raw: string): string => {
    const m1 = /^Text claims the gap narrowed, but the difference between "([^"]+)" and "([^"]+)" \((.+?)\) widened from ([0-9.]+) \(([^)]+)\) to ([0-9.]+) \(([^)]+)\)\.$/.exec(raw);
    if (m1) return uiText('Claimed a narrower gap, but “{0}” vs “{1}” ({2}) widened from {3} ({4}) to {5} ({6}).', m1[1], m1[2], m1[3], m1[4], m1[5], m1[6], m1[7]);
    const m2 = /^Text claims the gap widened, but the difference between "([^"]+)" and "([^"]+)" \((.+?)\) narrowed from ([0-9.]+) \(([^)]+)\) to ([0-9.]+) \(([^)]+)\)\.$/.exec(raw);
    if (m2) return uiText('Claimed a wider gap, but “{0}” vs “{1}” ({2}) narrowed from {3} ({4}) to {5} ({6}).', m2[1], m2[2], m2[3], m2[4], m2[5], m2[6], m2[7]);
    const m3 = /^Text claims the gap narrowed, but the stated spread increased from ([0-9.]+) \(([^)]+)\) to ([0-9.]+) \(([^)]+)\)\.$/.exec(raw);
    if (m3) return uiText('Claimed a narrower gap, but the stated spread widened from {0} ({1}) to {2} ({3}).', m3[1], m3[2], m3[3], m3[4]);
    const m4 = /^Text claims the gap widened, but the stated spread decreased from ([0-9.]+) \(([^)]+)\) to ([0-9.]+) \(([^)]+)\)\.$/.exec(raw);
    if (m4) return uiText('Claimed a wider gap, but the stated spread narrowed from {0} ({1}) to {2} ({3}).', m4[1], m4[2], m4[3], m4[4]);
    const m5 = /^Text claims (male > female|female > male) for ([^,]+(?:, [^,]+)*), contradicting ([^\s]+) \((.+)\)\.$/.exec(raw);
    if (m5) {
      const dir = m5[1] === 'male > female' ? uiText('male > female') : uiText('female > male');
      return uiText('Claimed {0} for {1}, contradicting {2} ({3}).', dir, m5[2], m5[3], m5[4]);
    }
    return raw;
  };
  const narrativeWarning = (nc: NonNullable<NonNullable<Review>['narrativeConflicts']>[number], idx: number) => (
    <div className="review-line" key={`nar:${nc.path}:${idx}`} role="alert">
      <b>{uiText("Text contradicts table values")} · {localizeNarrativeSummary(nc.summary)}</b>
      {file(nc.path)}
    </div>
  );
  return <section className="overview-review" aria-label={uiText("Review evidence")}>
    <div className="review-line">
      <strong>{uiText("Review evidence")}</strong>
      {!!irregularTables.length && <b>{uiText("Malformed tables · {0}", irregularTables.length)}</b>}
      {!!totalConflictCount && <b>{uiText("Conflicting values · {0}", totalConflictCount)}</b>}
      {!!stale.length && <b>{uiText("Earlier evidence · {0}", stale.length)}</b>}
      {!!unchecked.length && <span>{uiText("Not fully checked · {0}", unchecked.length)}</span>}
      {!!choices.length && <span>{uiText("Choices to revisit · {0}", choices.length)}</span>}
      {!!scratch.length && <span>{uiText("Scratch files · {0}", scratch.length)}</span>}
      {entries.length > 0 && onOpenNotes && <button className="text-button" type="button" onClick={onOpenNotes}>{getLanguage().t.openNotes}</button>}
    </div>
    {irregularTables.map(irregularWarning)}
    {narrativeConflicts.map(narrativeWarning)}
    {columns.slice(0, 2).map(warning)}
    {(entries.length > 0 || scratch.length > 0 || columns.length > 2) && <details>
      <summary>{uiText("Inspect sources and alternatives")}</summary>
      <p>{uiText("Value checks cover cited data only. Check the assumptions and what would change the choice.")}</p>
      {columns.slice(2).map(warning)}
      {scratch.map(path => <div key={path}><code>{path}</code></div>)}
      {entries.map(c => {
        const table = c.stale && staleTable(c, snapshot);
        return <div className="review-entry" key={c.id}>
          <strong>{c.kind === 'choice' ? (c.choiceStatus === 'deferred' ? uiText("Deferred choice") : uiText("Choice"))
            : conflicts.includes(c) ? uiText("Conflicting values") : unchecked.includes(c) ? uiText("Not fully checked") : uiText("Finding")}</strong>
          {c.stale && <b> · {uiText("Earlier evidence")}</b>}
          <p>{c.text}</p>
          {!!c.alternatives?.length && <ul>{c.alternatives.map((a, i) => <li key={i}>{a.text} {a.citedPaths.map(file)}</li>)}</ul>}
          <div className="review-line">
            {c.paths.map(file)}
            {table && !table.problem && onCompareStaleClaim && <button type="button" className="text-button" onClick={() => onCompareStaleClaim(c)}>{uiText("Compare changes")}</button>}
          </div>
        </div>;
      })}
    </details>}
  </section>;
}

function OverviewHistoryMenu({ claims, snapshot, onCompare, onFileHistory, onOpenNotes }: {
  claims: readonly ServerClaimSummary[];
  snapshot: WorkspaceSnapshot;
  onCompare?: (claim: ServerClaimSummary) => void;
  onFileHistory?: (path: string) => void;
  onOpenNotes?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  if (!claims.length) return null;
  return (
    <div className="overview-history-menu">
      <button
        ref={triggerRef}
        type="button"
        className="overview-history-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={uiText("File history ({0})", claims.length)}
        title={uiText("Inspect version history and compare file changes")}
        onClick={() => setOpen(v => !v)}
      >
        <Icon name="restore" size={14} />
        <span>{uiText("History")}</span>
        <span className="overview-history-count">{claims.length}</span>
      </button>
      <AnchoredPopover
        open={open}
        anchor={triggerRef.current}
        placement="bottom-end"
        sideOffset={6}
        onClose={() => setOpen(false)}
        className="overview-history-pop"
        role="dialog"
        label={uiText("File history")}
      >
        <div className="overview-history-head">
          <strong>{uiText("File history")}</strong>
          <span>{claims.length} {claims.length === 1 ? uiText("entry") : uiText("entries")}</span>
        </div>
        <ul className="overview-history-list">
          {claims.slice(0, 5).map(claim => {
            const changedNames = [...new Set(claim.staleFiles.map(f => f.path.split('/').at(-1) || f.path))];
            const firstPath = claim.staleFiles[0]?.path;
            const table = staleTable(claim, snapshot);
            return (
              <li key={claim.id} className="overview-history-item">
                <div className="overview-history-copy">
                  <small className="overview-history-files">{changedNames.join(', ')}</small>
                  <p>{claim.text}</p>
                  {table?.problem && <small className="overview-history-note">{table.problem}</small>}
                </div>
                <div className="overview-history-actions">
                  {table && !table.problem && onCompare ? (
                    <button type="button" className="text-button" onClick={() => { setOpen(false); onCompare(claim); }}>{uiText("Compare changes")}</button>
                  ) : !table?.problem && onCompare && !firstPath ? (
                    <button type="button" className="text-button" onClick={() => { setOpen(false); onCompare(claim); }}>{uiText("Open file")}</button>
                  ) : null}
                  {firstPath && onFileHistory && (
                    <button type="button" className="text-button" onClick={() => { setOpen(false); onFileHistory(firstPath); }}>{uiText("View history")}</button>
                  )}
                  {onOpenNotes && (
                    <button type="button" className="text-button" onClick={() => { setOpen(false); onOpenNotes(); }}>{getLanguage().t.openNotes}</button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </AnchoredPopover>
    </div>
  );
}
function ReviewEntry({ review, openCount, awaitingCount, onOpen }: { review: RhoOutput<'annotation.read'>; openCount: number; awaitingCount: number; onOpen: () => void }) {
  const { anchor, messages } = review;
  const subject = anchor.kind === 'table' && anchor.entities?.slice(0, 3).join(', ');
  const path = 'path' in anchor && anchor.path && !anchor.path.startsWith('.rho/') && anchor.path;
  const firstPrompt = messages[0]?.draft.text?.replace(/\s+/g, ' ').trim();
  const title = (path && firstPrompt ? `${path.split('/').at(-1)} · ${firstPrompt}` : null) || subject || (path ? path.split('/').at(-1) : null) || firstPrompt || uiText("Open review note");
  const heading = awaitingCount > 0
    ? uiText("{0} review note(s) awaiting human verification", awaitingCount)
    : openCount === 1
      ? uiText("1 open review note")
      : uiText("{0} open review notes", openCount);
  return <button className="resume-review" onClick={onOpen}>
    <span className="resume-symbol"><Icon name="sticky" size={14} /></span>
    <span className="resume-topic">
      <strong>{heading}</strong>
      <small>{title}</small>
    </span>
    <span className="resume-link">{uiText("View review note")} <Icon name="chevron" size={12} /></span>
  </button>;
}

export function ProjectOverview({ project, snapshot, client, section, notesText = '', notesTitles, workspace, onOpenWorkspace, onOpenLayoutGallery, onExplore, onSection, onSources, onAgent, onLayout, onProjectChanged, onOpened, category, files, sources, onFile, linked = false, onPath, onNewConversation, agentTab, onAgentTab, onConsole, onNotebook, onOpenNotes, onReview, onCompareStaleClaim, onFileHistory }: Props) {
  const { t } = useLanguage();
  const [inspection, setInspection] = useState<{ conversationId: string; path?: string }>();
  // A linked tab's Agent sessions with access are read only while their section is open.
  const [outsideOpen, setOutsideOpen] = useState(false);
  const { runs, problem: runsProblem, readAgain } = useRuns(client, project.id, refreshKey(snapshot, ...operationEvents));
  const [inspecting, setInspecting] = useState<string | null>(null);
  const [folder, setFolder] = useState<{ entries: Entry[]; total: number; truncated: boolean; path: string } | null>(null);
  const [reading, setReading] = useState(false), [opening, setOpening] = useState(''), [fileError, setFileError] = useState(''), [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false), [sourceError, setSourceError] = useState(''), [doctorError, setDoctorError] = useState('');
  const [doctor, setDoctor] = useState<Array<{ id: string; state: string; detail: string; remedy: string }> | null>(null), [diagnosing, setDiagnosing] = useState(false);
  // Whether the project's own folder holds anything: one bounded listing, read only while the
  // project has nothing recorded, so an empty project can lead with the step that has content.
  const [rootEntries, setRootEntries] = useState<number | null>(null);
  const [hasWork, setHasWork] = useState(false);
  const workAllowed = snapshot.catalog.operations.some(o => o.method === 'project.work.read' && o.authorized);
  const work = useProjectWork(client, snapshot, section === 'overview' && workAllowed, setHasWork);
  const externalAllowed = !linked && snapshot.catalog.operations.some(o => o.method === 'agent.sessions.list' && o.authorized);
  const externalConversations = useExternalConversations(client, section === 'overview' && externalAllowed ? project.id : null);
  const readsKernel = snapshot.catalog.operations.some(o => o.method === 'kernel.read' && o.state === 'available' && o.authorized);
  const notebook = useNotebookWork(client, project.id, refreshKey(snapshot, 'kernel.changed'), section === 'overview' && readsKernel);
  const graphRevision = useRef<{ id: string; revision: string } | null>(null);
  const graphSupported = snapshot.catalog.operations.some(o => o.method === 'project.graph.read' && o.state === 'available' && o.authorized);
  const [evidence, setEvidence] = useState<{ id: string; claims: ServerClaimSummary[]; review?: Review } | null>(null);
  const current = evidence?.id === snapshot.project.id ? evidence : null;
  const staleClaims = current?.claims.filter(c => c.stale) ?? [];
  const [graphIssues, setGraphIssues] = useState<string[]>([]);
  const issues = [...new Set([...(snapshot.observationIssues ?? []), ...graphIssues])];
  const [graphTruncatedDirs, setGraphTruncatedDirs] = useState<string[] | null>(null);
  useEffect(() => {
    if (section !== 'overview' || !graphSupported) { graphRevision.current = null; setGraphIssues([]); setEvidence(null); setGraphTruncatedDirs(null); return; }
    let live = true;
    client.call('project.graph.read', { projectId: snapshot.project.id, claimsOnly: true,
      knownRevision: graphRevision.current?.id === snapshot.project.id ? graphRevision.current.revision : undefined }).then(
      res => {
        if (!live || 'unchanged' in res) return;
        graphRevision.current = { id: snapshot.project.id, revision: res.revision };
        setGraphIssues(res.observationIssues ?? []);
        setEvidence('claimsOnly' in res ? { id: snapshot.project.id, claims: res.claims as unknown as ServerClaimSummary[], review: res.review } : null);
        setGraphTruncatedDirs(res.filesTruncated ? res.truncatedDirs ?? [] : null);
      },
      () => { if (live) { graphRevision.current = null; setGraphIssues([uiText("Work graph unavailable.")]); setEvidence(null); setGraphTruncatedDirs(null); } },
    );
    return () => { live = false; };
  }, [client, project.id, refreshKey(snapshot, ...graphEvents), notesText, section, graphSupported]);
  const names = notebookNames(snapshot.compositions);
  const notebookRead = !readsKernel || notebook.read !== null || !!notebook.problem;
  const readsSkills = snapshot.catalog.operations.some(o => o.method === 'skills.list' && o.state === 'available' && o.authorized);
  const skills = useSkillList(client, project.id, refreshKey(snapshot, 'skills.changed', 'external'), section === 'overview' && readsSkills);
  const skillsChanged = !!skills.problem || [...(skills.list?.skills ?? []), ...(skills.list?.removed ?? [])].some(s => s.last);
  const readSequence = useRef(0), runDialog = useRef<HTMLDialogElement>(null);
  const isFiles = section === 'files' || section === 'documents';
  const places = new Map<string, { compositionId: string; viewId: string }>();
  const documents = new Map<string, { compositionId: string; viewId: string }>();
  for (const composition of snapshot.compositions) for (const view of composition.views) for (const binding of Object.values(view.bindings ?? {})) {
    if ('id' in binding && 'version' in binding) places.set(binding.id + '@' + binding.version, { compositionId: composition.compositionId, viewId: view.id });
    if ('documentId' in binding && 'kind' in binding && binding.kind === 'live-document') documents.set(String(binding.documentId), { compositionId: composition.compositionId, viewId: view.id });
  }
  // A file snapshot taken to show or capture a file is an observation of that file, not a produced result.
  const artifacts = results(snapshot.resources.filter(isResult), runs ?? []);
  const orderedRuns = [...(runs ?? [])].sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt));
  // Results and figures, newest first, as the sidebar lists them.
  const modified = new Map((files?.files ?? []).map(f => [f.path, f.modifiedAt] as const));
  const figures = [...(sources?.results ?? [])].sort((a, b) => (modified.get(b.path) ?? '').localeCompare(modified.get(a.path) ?? ''));
  const where = place(project);
  // Nothing recorded yet: no workspaces, results, question, Agent notes or Notebook cells. Runs
  // and cells are read separately, so an unread list is not reported as an empty one, and
  // nothing is painted over an otherwise empty project until those reads settle.
  const openReviews = onReview && snapshot.catalog.operations.some(op =>
    op.method === 'annotation.read' && op.authorized && op.state === 'available')
    ? (snapshot.annotations as unknown as RhoOutput<'annotation.list'>).filter(a => a.status !== 'resolved') : [];
  const awaitingVerificationCount = openReviews.filter(a =>
    a.messages.slice(1).some(m => m.author.startsWith('agent:')),
  ).length;
  const review = openReviews.at(-1);
  const clean = !review && !snapshot.compositions.length && !artifacts.length && !snapshot.taskMap?.question && !snapshot.taskMap?.items.length && !snapshot.conversations?.length && !externalConversations.sessions.length && !hasWork && !notebook.cells && !notebook.problem;
  const settled = !clean || ((runs !== null || !!runsProblem) && rootEntries !== null && notebookRead);
  const emptyProject = section === 'overview' && clean && runs !== null && runs.length === 0 && rootEntries !== null && notebookRead;
  // The side column earns its place only when it has something to report.
  const recent = !!runsProblem || (runs?.length ?? 0) > 0;
  const touched = !!work.work && (work.work.files.length > 0 || work.work.omitted.fileReferences > 0);
  const side = recent || touched || workAllowed || snapshot.compositions.length > 0 || skillsChanged;
  const shownFigures = figureCount(figures.length);
  const boarded = !!files && (!!snapshot.conversations?.length || externalConversations.sessions.length > 0 || !!work.work?.sessions.some(s => s.source === 'external-session'));
  // An empty project leads with the step that has something behind it, and never with a claim
  // that could not be read: a failed listing keeps the Agent first.
  const guideFirst = !boarded && !review && !snapshot.compositions.length;
  const browseLeads = (rootEntries ?? 0) > 0;
  const nextSteps = ([
    { key: 'studio', label: uiText("Open Workspace"), icon: 'layout', run: () => onOpenWorkspace(), primary: !browseLeads },
    { key: 'files', label: t.browseFiles, icon: 'folder', run: () => onSection('files'), primary: browseLeads },
    { key: 'agent', label: t.workAgent, icon: 'prompt', run: () => onAgent(), primary: false },
  ] satisfies Array<{ key: string; label: string; icon: IconName; run: () => void; primary: boolean }>)
    .sort((left, right) => Number(right.primary) - Number(left.primary));
  async function listFolder(at = '') {
    const sequence = ++readSequence.current;
    setReading(true); setFileError('');
    try {
      const result = await client.call('project.entries', { projectId: project.id, ...(at ? { path: at } : {}) });
      if (sequence === readSequence.current) { setFolder(result); setQuery(''); }
    } catch (e) { if (sequence === readSequence.current) setFileError(e instanceof Error ? e.message : uiText("Could not read this folder. Try again.")); }
    finally { if (sequence === readSequence.current) setReading(false); }
  }
  useEffect(() => { if (isFiles && !folder && !reading) void listFolder(); }, [isFiles]);
  // A failed read is not an empty folder; -1 keeps the Agent as the first step either way.
  useEffect(() => {
    if (section !== 'overview' || !clean) return;
    let live = true;
    client.call('project.entries', { projectId: project.id })
      .then(list => { if (live) setRootEntries(list.entries.length); }, () => { if (live) setRootEntries(-1); });
    return () => { live = false; };
  }, [client, project.id, section, clean]);
  useEffect(() => () => { readSequence.current++; }, []);
  useEffect(() => { if (inspecting && !runDialog.current?.open) runDialog.current?.showModal(); }, [inspecting]);
  async function open(entry: Pick<Entry, 'path'>) {
    if (opening) return;
    setOpening(entry.path); setFileError('');
    try {
      const target = workspace(), current = snapshot.compositions.find(c => c.compositionId === target);
      const result = await client.call('project.openFile', { projectId: project.id, path: entry.path, compositionId: target, expectedVersion: current?.version ?? 0, changeId: 'open-' + crypto.randomUUID() });
      onOpened(result.composition.compositionId, result.viewId);
    } catch (e) { setFileError(e instanceof Error ? e.message : uiText("Could not open this file. Try again.")); }
    finally { setOpening(''); }
  }
  // Leaving the Overview while the two buffers open must not pull the person back.
  const comparing = useRef(0);
  useEffect(() => () => { comparing.current++; }, [section, project.id]);
  const openPair = !linked && !snapshot.compositions.length && snapshot.catalog.operations.some(op => op.method === 'composition.apply' && op.authorized && op.state === 'available')
    ? async (report: string, source: string) => {
        if (opening) return;
        const id = workspace(), request = ++comparing.current;
        setOpening(report); setFileError('');
        try {
          const first = await openReportPair(client, snapshot, id, report, source);
          if (comparing.current === request) onLayout(id, first);
        }
        catch (error) { setFileError(error instanceof Error ? error.message : uiText("Could not open both files. Try each file separately.")); }
        finally { setOpening(''); }
      } : undefined;
  async function add() {
    setAdding(true); setSourceError('');
    try { const result = await client.call('project.source.add', { projectId: project.id }, new AbortController().signal); if (result.project) onProjectChanged(result.project); }
    catch (e) { setSourceError(e instanceof Error ? e.message : uiText("Could not add the folder. Try again.")); }
    finally { setAdding(false); }
  }
  async function diagnose() {
    setDiagnosing(true); setDoctorError('');
    try { setDoctor((await client.call('project.doctor', { projectId: project.id }, new AbortController().signal)).checks); }
    catch (e) { setDoctorError(e instanceof Error ? e.message : uiText("Could not check this project. Try again.")); }
    finally { setDiagnosing(false); }
  }
  const runRow = (run: RunFacts) => <button className="activity-row" key={run.operationId} onClick={() => setInspecting(run.operationId)}>
    <span className={'activity-symbol ' + run.execution}><Icon name="run" size={16} /></span>
    <span className="activity-name"><strong>{run.operationId}</strong><small>{run.author} · {when(run.acceptedAt).text}</small></span>
    <span className={'state ' + run.execution}>{executionWord(run.execution)}</span><Icon name="chevron" size={13} />
  </button>;
  const error = (text: string, retry: () => void) => text && <div className="inline-error" role="alert"><p>{text}</p><button onClick={retry}>{uiText("Try again")}</button></div>;
  const resultList = <ul className="result-list">{artifacts.map(({ resource, run, earlier }) => {
    const spot = places.get(resource.id + '@' + resource.version);
    const content = <><span className="file-symbol"><Icon name={resourceIcon(resource.kind)} size={19} stroke={1.6} /></span><span className="result-name"><strong title={shownPathOf(resource)}>{shortPath(shownPathOf(resource))}</strong><small>{resource.kind}{earlier ? (" " + uiText("· {0} earlier version{1}", earlier, pluralSuffix(earlier))) : ''}{run ? ' · ' + run.operationId : ''}</small></span><span className="result-state">{run ? integrityWord(run.integrity) : availability(resource)}</span>{spot && <Icon name="chevron" size={14} />}</>;
    return <li key={resource.id + resource.version}>{spot ? <button className="result-row" onClick={() => onLayout(spot.compositionId, spot.viewId)}>{content}</button> : <div className="result-row">{content}<small>{uiText("No open view")}</small></div>}</li>;
  })}</ul>;
  const visible = folder?.entries.filter(e => !query || e.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())) ?? [];
  const sourceTitle = t[category ?? 'data'];
  const title = isFiles ? t.files : section === 'agent' ? (linked || agentTab === 'agents' ? t.agents : t.conversations) : section === 'settings' ? t.projectSettings : section === 'sources' ? sourceTitle : projectName(project);
  return <section className={'project-page overview' + (isFiles ? ' files-page' : '')} aria-labelledby="overview-title">
    <header className={'page-heading' + (section === 'agent' && !linked ? ' visually-hidden' : '')}>
      <div className={section === 'overview' ? 'overview-identity' : undefined}>
        <h1 id="overview-title" title={section === 'overview' ? where.full : undefined}>{title}</h1>
        {section === 'overview' && <p title={where.full}>{where.text}</p>}
      </div>
      {section === 'overview' && (staleClaims.length > 0 || (!emptyProject && settled)) && <div className="overview-head-actions">
        <OverviewHistoryMenu claims={staleClaims} snapshot={snapshot} onCompare={onCompareStaleClaim} onFileHistory={onFileHistory} onOpenNotes={onOpenNotes} />
        {!emptyProject && settled && <>
          <button className="primary" onClick={() => onOpenWorkspace(inspection)}><Icon name="layout" size={15} /><span>{uiText("Open Workspace")}</span></button>
          <button onClick={() => onNewConversation ? onNewConversation() : onAgent()}><Icon name="chat" size={15} /><span>{uiText("Ask Agent")}</span></button>
        </>}
      </div>}
      {isFiles && <ActionButton loading={reading} loadingLabel={uiText("Refreshing files…")} onClick={() => void listFolder(folder?.path)}><Icon name="refresh" size={15} />{uiText("Refresh")}</ActionButton>}
      {section === 'sources' && files && <ActionButton loading={files.reading} loadingLabel={uiText("Refreshing sources…")} onClick={files.refresh}><Icon name="refresh" size={15} />{uiText("Refresh")}</ActionButton>}
    </header>
    {section === 'sources' && files && onFile && <SourceList category={category ?? 'data'} files={files} items={sources?.[category ?? 'data'] ?? null} artifacts={artifacts} onFile={onFile} />}
    {section === 'overview' && issues.length > 0 && <div className="overview-truncated-note" role="status">
      <span><strong>{uiText("Partial work history.")} </strong>{issues[0]}</span>
      {issues.length > 1 && <details><summary>{uiText("Other observation limits")}</summary>
        {issues.slice(1).map(issue => <p key={issue}>{issue}</p>)}</details>}
    </div>}
    {section === 'overview' && current && <EvidenceReview key={current.id} snapshot={snapshot} claims={current.claims} review={current.review}
      onPath={onPath} onOpenNotes={onOpenNotes} onCompareStaleClaim={onCompareStaleClaim} />}
    {section === 'overview' && workAllowed && <WorkSessions state={work} boarded={boarded} openConversation={onAgent} openActivity={() => onSection('agent')} />}
    {section === 'overview' && (files?.truncated || graphTruncatedDirs !== null) && (
      <div className="overview-truncated-note" role="status">
        <span>
          <strong>{uiText("Large project index capped")}</strong>
          {graphTruncatedDirs && graphTruncatedDirs.length > 0 ? ` (${graphTruncatedDirs.slice(0, 4).join(', ')})` : ''}
          {(" " + uiText("— bulk folders are only partially listed. Add raw data folders to") + " ")}
          <code>.rhoignore</code>
          {(" " + uiText("or") + " ")}
          <code>.gitignore</code>
          {(" " + uiText("to keep indexing fast."))}
        </span>
        {files && <button type="button" onClick={files.refresh}>{uiText("Refresh")}</button>}
      </div>
    )}
    {section === 'overview' && opening && <p role="status">{uiText("Opening")} {opening}…</p>}
    {section === 'overview' && fileError && <p role="alert">{fileError}</p>}
    {emptyProject && browseLeads && files && files.files.length > 0 && sources ? <ProjectGuide files={files} sources={sources} text={notesText}
      onPair={openPair} onOpen={path => onPath ? onPath(path) : void open({ path })}
      preview={item => <Thumb client={client} snapshot={snapshot} item={item} modifiedAt={modified.get(item.path)} />}
      actions={<div className="empty-actions">{nextSteps.map(step => <button key={step.key} onClick={step.run}>
        <Icon name={step.icon} size={16} />{step.label}</button>)}</div>} /> : emptyProject && <div className="empty-project rho-grid-crosshair">
      <span className="empty-symbol"><Icon name="grid" size={26} stroke={1.5} /></span>
      <h2>{browseLeads ? t.exploreFiles : rootEntries === -1 ? t.openProjectTitle : t.noWork}</h2>
      <div className="empty-actions">{nextSteps.map(step => <button key={step.key} className={step.primary ? 'primary' : undefined} onClick={step.run}><Icon name={step.icon} size={17} stroke={1.6} /><span>{step.label}</span></button>)}</div>
    </div>}
    {section === 'overview' && !emptyProject && settled && <>
      {review && onReview && <ReviewEntry review={review} openCount={openReviews.length} awaitingCount={awaitingVerificationCount} onOpen={() => onReview(review.annotationId)} />}
      {snapshot.taskMap?.question && <div className="project-question"><Icon name="prompt" size={18} /><h2>{snapshot.taskMap.question}</h2></div>}
      {files && sources && (notesText || (!boarded && !figures.length)) && <ProjectGuide compact={boarded || !!figures.length} expanded={guideFirst} files={files} sources={sources} text={notesText}
        onPair={openPair} onOpen={path => onPath ? onPath(path) : void open({ path })}
        preview={item => <Thumb client={client} snapshot={snapshot} item={item} modifiedAt={modified.get(item.path)} />} />}
      {files && boarded && <AnswerBoard onInspect={(conversationId, path) => setInspection({ conversationId, path })} client={client} snapshot={snapshot} files={files} notesText={notesText} onConversation={id => onAgent(id)} onPath={path => onPath?.(path)} onHistory={onFileHistory} onExplore={onExplore} onConsole={turn => onConsole ? onConsole(turn) : onSection('console')} onGraph={() => onSection('graph')} />}
      <div className={'project-columns' + (side ? '' : ' single')}>
        <div className="project-primary">
          {/* What was done over time: the Agents' conversations and the person's cells and commands. */}
          {files && <Suspense fallback={null}><WorkStrip client={client} snapshot={snapshot} files={files} onOpen={() => onSection('graph')} onConversations={() => onSection('agent')} /></Suspense>}
          {/* With conversations, the board above shows each answer's results; Files keeps them all. */}
          {(!boarded ? !!figures.length || !!artifacts.length || !files?.files.length : !figures.length && artifacts.length > 0) && <section className="project-section figures-section"><div className="section-heading"><h2>{uiText("Results & figures")}{figures.length > 0 && <span className="section-count"><RollingNumber value={figures.length} /></span>}</h2><button className="text-button" onClick={() => onSection('files')}>{uiText("All files")} <Icon name="chevron" size={12} /></button></div>
            {figures.length ? <ul className={'figure-grid count-' + shownFigures + (shownFigures >= 3 ? ' featured' : '')}>{figures.slice(0, shownFigures).map((item, idx) => <motion.li
              key={item.key}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, ease: easings.outExpo, delay: staggerDelay(idx, 0.032) }}
            >
              <button className="figure-card" onClick={() => onFile?.('results', item)} title={item.path}>
                <Thumb client={client} snapshot={snapshot} item={item} modifiedAt={modified.get(item.path)} />
                <span className="figure-name"><strong>{item.name}</strong><small>{item.resource && item.path.startsWith('.rho/') ? uiText("Run output") : item.folder}{modified.get(item.path) ? ' · ' + when(modified.get(item.path)!).text : ''}</small></span>
              </button></motion.li>)}</ul>
              : artifacts.length ? resultList : <p className="quiet-empty">{uiText("No results or figures yet.")}</p>}
            {figures.length > shownFigures && <button className="text-button figures-more" onClick={() => onSources ? onSources('results') : onSection('files')}>{figures.length - shownFigures} {uiText("more in Files")} <Icon name="chevron" size={12} /></button>}
          </section>}
          <NotebookWorkSection work={notebook} snapshot={snapshot} names={names} onOpen={onNotebook ?? (() => onSection('notebook'))} />
          {snapshot.taskMap?.items.length ? <section className="project-section"><div className="section-heading"><h2>{uiText("From your Agent")}</h2></div><ul className="agent-notes">{snapshot.taskMap.items.map(item => <li key={item.id} data-fact="agent"><strong>{item.title}</strong>{item.summary && <p>{item.summary}</p>}<small>{snapshot.taskMap!.vocabulary.states[item.state]?.label ?? item.state}</small></li>)}</ul></section> : null}
        </div>
        {side && <aside className="project-side">
          {(snapshot.compositions.length > 0 || workAllowed) && <section className="project-section"><div className="section-heading"><h2>{uiText("Continue working")}</h2>{onOpenLayoutGallery && <button className="text-button" onClick={onOpenLayoutGallery}>{uiText("Layouts")}</button>}</div>
            <div className="workspace-grid">{sortManualWorkspaces(snapshot.compositions.filter(c => !processConversation(c.compositionId)).map(c => classifyManualWorkspace(c, snapshot, [], { name: agentDisplayName, key: brandOf }))).map(item => {
              const c = item.composition, lead = item.collaborators[0];
              const wsTitle = compositionName(c.compositionId, project.id, c.title);
              const badgeLabel = item.ownership === 'personal'
                ? uiText("Personal")
                : item.collaborators.length > 1
                  ? uiText("{0} Agents", item.collaborators.length)
                  : item.creator && !item.creator.isAgent
                    ? uiText("Shared")
                    : (lead?.name ?? 'Agent');
              return <button key={c.compositionId} className="workspace-card" title={item.purpose ?? undefined} onClick={() => onLayout(c.compositionId)}>
                <span className="workspace-card-head">
                  <strong>{wsTitle}</strong>
                  <span className={'workspace-card-kind ' + item.ownership} title={item.ownership === 'agent' ? uiText("Agent workspace · {0}", item.collaborators.map(x => x.name).join(', ')) : uiText("Personal workspace")}>
                    {lead && <ProviderMark name={lead.markName} size={11} />}
                    <span>{badgeLabel}</span>
                  </span>
                  <small>{c.views.length} {c.views.length === 1 ? uiText("view") : uiText("views")}</small>
                  <Icon name="chevron" size={14} />
                </span>
                <MiniLayout composition={c} />
              </button>;
            })}
            {workAllowed && <SharedNotes work={work.work} openFile={p => void open({ path: p })} />}</div>
          </section>}
          <SkillsWorkSection list={skills.list} problem={skills.problem} snapshot={snapshot} onOpen={() => onSection('skills')} />
          <TouchedFiles work={work.work} openFile={p => void open({ path: p })} openActivity={() => onSection('agent')} />
          {recent && <section className="project-section project-recent"><div className="section-heading"><h2>{uiText("Recent activity")}</h2><button className="text-button" onClick={() => onSection('agent')}>{uiText("View all")}</button></div>
            {error(runsProblem, readAgain)}{orderedRuns.length ? <div className="activity-list">{orderedRuns.slice(0, 5).map(runRow)}</div> : <p className="quiet-empty">{uiText("No runs yet.")}</p>}
          </section>}
        </aside>}
      </div>
    </>}
    {isFiles && <>
      {snapshot.documents.length > 0 && <section className="project-section"><div className="section-heading"><h2>{uiText("Open documents")}</h2></div><div className="document-list">{snapshot.documents.map(d => { const spot = documents.get(d.id); return <button key={d.id} className="document-link" disabled={!!opening} onClick={() => spot ? onLayout(spot.compositionId, spot.viewId) : void open(d)}><Icon name="document" size={18} /><span>{shortPath(d.path)}</span>{d.dirty && <span className="unsaved-dot" title={uiText("Unsaved changes")} aria-label={uiText("Unsaved changes")} />}</button>; })}</div></section>}
      <section className="project-section" aria-label={uiText("Project files")}>
        <div className="file-toolbar"><div className="folder-location">{folder?.path && <button className="icon-button" aria-label={uiText("Up one folder")} onClick={() => void listFolder(folder.path.split('/').slice(0, -1).join('/'))}><Icon name="chevron" size={16} /></button>}<strong>{shownPath(folder?.path ?? '', project)}</strong></div><div className="search-field"><Icon name="search" size={17} stroke={1.7} /><input aria-label={uiText("Filter files")} placeholder={uiText("Filter files…")} value={query} onChange={e => setQuery(e.target.value)} /></div></div>
        {error(fileError, () => void listFolder(folder?.path))}
        {reading && <p className="loading-inline" role="status">{uiText("Reading folder…")}</p>}
        {folder && (visible.length ? <div className="file-table-wrap" aria-busy={reading}><table className="file-table"><thead><tr><th>{uiText("Name")}</th><th>{uiText("Type")}</th><th>{uiText("Size")}</th></tr></thead><tbody>{visible.map(entry => <tr key={entry.path}><td><button className="file-open" disabled={!!opening || reading} onClick={() => void (entry.kind === 'folder' ? listFolder(entry.path) : open(entry))}><Icon name={entry.kind === 'folder' ? 'folder' : 'file'} size={19} stroke={1.6} />{entry.name}{opening === entry.path && <span role="status">{uiText("Opening…")}</span>}</button></td><td>{entry.kind === 'folder' ? uiText("Folder") : entry.name.split('.').at(-1)?.toUpperCase() || uiText("File")}</td><td>{entry.kind === 'folder' ? '—' : size(entry.bytes)}</td></tr>)}</tbody></table>
          {folder.truncated && <p className="muted">{uiText("Showing")} {folder.entries.length} {uiText("of")} {folder.total} {uiText("entries.")}</p>}
        </div> : <div className="empty-state compact"><p>{query ? uiText("No files match your search.") : uiText("This folder is empty.")}</p>{query && <button onClick={() => setQuery('')}>{uiText("Clear search")}</button>}</div>)}
      </section>
      {snapshot.resources.length > 0 && <section className="project-section"><div className="section-heading"><h2>{uiText("Registered results")}</h2></div>{resultList}</section>}
    </>}
    {section === 'agent' && (() => {
      const extra = <>
      {(orderedRuns.length > 0 || runsProblem) && <section className="project-section agent-runs"><div className="section-heading"><h2>{uiText("Runs")}</h2></div>{error(runsProblem, readAgain)}<div className="activity-list">{orderedRuns.map(runRow)}</div></section>}
      {/* A tab from a narrower link sees the sessions with access; this machine's tab has them on the Agent page. */}
      {linked && <details className="agent-outside" open={outsideOpen} onToggle={event => setOutsideOpen(event.currentTarget.open)}>
        <summary>{uiText("Agent sessions with access")}</summary>
        {outsideOpen && <><AgentAccess snapshot={snapshot} /><AgentActivity client={client} projectId={project.id} root={project.root} onOpened={onOpened} /></>}
      </details>}
      </>;
      return linked ? extra : <AgentPage client={client} snapshot={snapshot} notesTitles={notesTitles} exists={path => !!files?.files.some(file => file.path === path)} onContinue={id => onAgent(id)} onPath={path => onPath?.(path)} onNew={() => onNewConversation?.()} onOpened={onOpened} extra={extra} tab={agentTab} onTab={onAgentTab} />;
    })()}
    {section === 'settings' && (() => {
      const externalSources = (project.sources ?? []).filter(s => s.root !== project.root);
      return <div className="settings-sections">
        <section className="project-section">
          <h2>{uiText("Project icon &amp; color")}</h2>
          <p className="muted">{uiText("Choose an icon, color, initials, emoji or uploaded image to tell this project apart in the rail and switcher.")}</p>
          <ProjectAppearanceEditor project={project} />
        </section>
        <section className="project-section">
          <h2>{project.workspace ? uiText("Working folder (managed workspace)") : uiText("Project folder")}</h2>
          <p className="muted">{project.workspace
            ? uiText("This workspace stores generated scripts, results, Notebook sessions and project-notes.md in a Rho-managed folder separate from the attached source folders below.")
            : uiText("Scripts, generated results, Notebook sessions and project-notes.md are saved in this folder.")}</p>
          <div className="project-working-folder">
            <Icon name="folder" size={18} />
            <span className="source-folder-name"><strong>{projectName(project)}</strong><small title={project.root}>{project.root}</small></span>
          </div>
        </section>
        <section className="project-section">
          <h2>{uiText("Additional source folders")}</h2>
          <p className="muted">{uiText("External folders attached for browsing alongside this project without copying files.")}</p>
          <SourceFolders folders={externalSources} busy={adding} onAdd={() => void add()} />
          {error(sourceError, () => void add())}
        </section>
        <section className="project-section"><div className="section-heading"><h2>{uiText("Project health")}</h2><ActionButton loading={diagnosing} loadingLabel={uiText("Checking project…")} onClick={() => void diagnose()}>{uiText("Check project")}</ActionButton></div>{doctor ? <ul className="health-list">{doctor.map(c => { const optional = c.state === 'ok' && /\bnot selected\b/i.test(c.detail); return <li key={c.id}><span className={'state ' + (optional ? 'optional' : c.state)}>{optional ? uiText("Optional") : c.state === 'ok' ? uiText("Ready") : c.state === 'fail' ? uiText("Blocked") : uiText("Check")}</span><div><p>{c.detail}</p>{c.remedy && <small>{c.remedy}</small>}</div></li>; })}</ul> : <p className="muted">{uiText("Check the tools and capabilities available to this project.")}</p>}{error(doctorError, () => void diagnose())}</section>
      </div>;
    })()}
    {inspecting && <dialog ref={runDialog} className="run-dialog" aria-label={inspecting} onClose={() => setInspecting(null)} onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}><button className="icon-button run-dialog-close" aria-label={uiText("Close")} onClick={() => runDialog.current?.close()}><Icon name="close" size={18} /></button><RunView key={inspecting} snapshot={snapshot} client={client} operationId={inspecting} runs={runs} readRuns={readAgain} onOpenRun={setInspecting} opener={ref => { const spot = places.get(ref.id + '@' + ref.version); return spot ? () => onLayout(spot.compositionId, spot.viewId) : null; }} /></dialog>}
  </section>;
}

const sourceEmpty: Record<SourceRow, string> = { get data() { return uiText("No data files in this project yet."); }, get code() { return uiText("No scripts in this project yet."); }, get results() { return uiText("No results or figures yet."); }, get notes() { return uiText("No notes in this project yet."); },
  get workflows() { return uiText("No workflow files in this project now."); }, get reports() { return uiText("No reports in this project now."); }, get references() { return uiText("No references in this project now."); }, get environment() { return uiText("No environment files in this project now."); } };
// One kind of project file, wherever it sits, in the order the sidebar lists them. Choosing
// one shows it in place; a registered result is shown as its exact version.
function SourceList({ category, files, items, artifacts, onFile }: {
  category: SourceRow; files: ProjectFiles; items: SourceItem[] | null; artifacts: ReturnType<typeof results>; onFile: (row: SourceRow, item: SourceItem) => void;
}) {
  const [query, setQuery] = useState('');
  const made = new Map(artifacts.map(row => [row.resource.id + '@' + row.resource.version, row]));
  const all = items ?? [], total = all.length;
  const shown = all.filter(item => !query || item.path.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  return <section className="project-section source-list" aria-label={category}>
    <div className="file-toolbar"><p className="source-summary">{files.readAt === 0 && files.reading ? uiText("Reading the project folders…") : `${total}${files.truncated ? '+' : ''} ${total === 1 ? uiText("file") : uiText("files")}`}{files.truncated && <span title={uiText("Rho reads at most {0} folders, {1} levels deep.", walkLimits.maxFolders, walkLimits.maxDepth)}> {uiText("· deeper folders were not read")}</span>}</p>
      <div className="search-field"><Icon name="search" size={17} stroke={1.7} /><input aria-label={uiText("Filter these files")} placeholder={uiText("Filter…")} value={query} onChange={e => setQuery(e.target.value)} /></div></div>
    {files.problem && <div className="inline-error" role="alert"><p>{files.problem}</p><button onClick={files.refresh}>{uiText("Try again")}</button></div>}
    {total === 0 && files.readAt > 0 ? <div className="empty-state compact"><p>{sourceEmpty[category]}</p></div>
      : shown.length > 0 ? <ul className="source-rows">
        {shown.map(item => {
          const result = item.resource ? made.get(item.resource.id + '@' + item.resource.version) : undefined;
          return <li key={item.key}><button className="source-row" onClick={() => onFile(category, item)}>
            <span className="file-symbol"><Icon name={fileIcon(item)} size={18} stroke={1.6} /></span>
            <span className="source-name"><strong>{item.name}</strong><small>{item.folder}{result?.run ? (" " + uiText("· from") + " ") + result.run.operationId : ''}</small></span>
            <span className="source-meta">{item.resource ? (result?.run ? integrityWord(result.run.integrity) : uiText("Result")) : item.bytes !== null ? size(item.bytes) : ''}</span>
          </button></li>;
        })}
      </ul> : total > 0 ? <div className="empty-state compact"><p>{uiText("No files match your filter.")}</p><button onClick={() => setQuery('')}>{uiText("Clear filter")}</button></div> : null}
  </section>;
}
