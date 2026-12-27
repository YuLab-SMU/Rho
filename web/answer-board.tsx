import { uiLocale, uiText } from './i18n/messages.js';
import { refreshKey } from '../src/observation.js';
import { useContext, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { canExplore, explorableTable, languageNames, type Language } from './explore.js';
import { ExploreIn } from './explore-in.js';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { buildWorkGraph, foldVersions, type GraphNode, type KernelCellFiles, type WorkGraph } from '../src/work-graph.js';
import { StackPicker } from './file-stack.js';
import { fileStacks } from '../src/shell-layout.js';
import { answerBoard, boardLimits, boardRegister, boardThreads, commandGist, keyResultPaths, preferredPathsForTurn, type BoardItem } from '../src/answer-board.js';
import { MCP_SESSION_WHERE } from '../src/external-work.js';
import { withoutPaths } from '../src/notes-meaning.js';
import { askText, askedAbout, type Asking } from '../src/asking.js';
import { agentTurnLimit, durationText } from '../src/conversation-presentation.js';
import { useTurns } from './work-turns.js';
import { useNotebookRecords } from './kernel-turns.js';
import { kindOf, type ProjectFiles } from './sources.js';
import { readPreview, readTable, readText, type Preview, type TablePage } from './previews.js';
import { Answer, day, took, pathIcon } from './agent-work.js';
import { ProviderMark } from './brand-marks.js';
import { Icon } from './icons.js';
import { useImeGuard } from './platform.js';
import { HoldsText } from './holds.js';
import type { Holds } from '../src/file-describer.js';
import './board.css';
import { useMeaning } from './meaning.js';
import { ChoiceOptions } from './choices.js';
import { ShellContext } from './shell-services.js';
import { ActionButton, AnchoredPopover, RollingNumber, stepFocus } from './ui/index.js';

// The answer to one message, laid out by what each file is to it: the result that answers it
// largest, the results beside it, then the script and the command that made them and the data
// they started from. Each item says how it is connected, in the Graph's words. While the Agent
// works the board fills in as its files appear; the files are shown as the versions the message
// kept when it kept them, else as they are now.
const fileOf = (node: GraphNode) => ({ path: node.path!, bytes: node.bytes, modifiedAt: node.modifiedAt, resource: node.resource ? { ...node.resource, kind: /\.(csv|tsv)$/i.test(node.path!) ? 'table' : 'file' } : undefined });
const ended: Record<string, string> = { get completed() { return uiText("Answered"); }, get failed() { return uiText("Failed"); }, get stopped() { return uiText("Stopped"); }, get running() { return uiText("Working"); }, get unknown() { return uiText("Outcome unknown"); } };

// A number as a person reads it: whole numbers as they are, others to four significant digits.
export function cellText(value: unknown) {
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^-?\d+\.\d+(?:e[-+]?\d+)?$/i.test(value.trim()) ? Number(value) : NaN;
  if (!Number.isFinite(number)) return value === null || value === undefined ? '' : String(value);
  if (Number.isInteger(number)) return String(number);
  if (Math.abs(number) >= 1e5) return String(Math.round(number));
  return String(Number(number.toPrecision(4)));
}

// A figure a Notebook cell saved (ggsave) is drawn from its record, its marks selectable; any other
// picture stays as it is.
function Figure({ client, snapshot, node }: { client: BrowserClient; snapshot: WorkspaceSnapshot; node: GraphNode }) {
  const shell = useContext(ShellContext);
  const [preview, setPreview] = useState<Preview | null>(null);
  const key = node.path + '@' + (node.resource?.version ?? node.modifiedAt);
  useEffect(() => { setPreview(null); let live = true; readPreview(client, snapshot, fileOf(node)).then(p => { if (live) setPreview(p); }); return () => { live = false; }; }, [key]);
  if (!preview) return <span className="board-figure loading" aria-hidden="true" />;
  if (preview.kind !== 'image') return <span className="board-figure none">{preview.kind === 'none' ? preview.note : ''}</span>;
  const picture = <img className="board-figure" src={preview.url} alt={node.title} />;
  const hasSidecar = Boolean(node.path && /\.png$/i.test(node.path) && (shell?.projectFiles?.() ?? []).some(f => f.path === node.path + '.rho.json'));
  return preview.sha256 && hasSidecar && shell?.figure ? <>{shell.figure({ client, projectId: snapshot.project.id, file: { path: node.path!, sha256: preview.sha256 }, label: node.title, name: node.title, cursor: refreshKey(snapshot, 'figure.changed', 'kernel.changed'), fallback: picture })}</> : picture;
}
function isNumericBoardCol(col: string, rows: Record<string, unknown>[]) {
  let seen = 0;
  for (const row of rows) {
    const v = row[col];
    if (v === null || v === undefined || v === '') continue;
    if (typeof v === 'number') { if (!Number.isFinite(v)) return false; seen++; continue; }
    if (typeof v === 'string') {
      const s = v.trim();
      if (!s || /^(na|nan|null)$/i.test(s)) continue;
      if (/^0\d+$/.test(s)) return false;
      if (!Number.isFinite(Number(s))) return false;
      seen++;
      continue;
    }
    return false;
  }
  return seen > 0;
}
function Table({ client, snapshot, node, rows, onOpen }: { client: BrowserClient; snapshot: WorkspaceSnapshot; node: GraphNode; rows: number; onOpen?: () => void }) {
  const [page, setPage] = useState<TablePage | null | undefined>(undefined);
  const [overflowsX, setOverflowsX] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const key = node.path + '@' + (node.resource?.version ?? node.modifiedAt);
  useEffect(() => { setPage(undefined); let live = true; readTable(client, snapshot, fileOf(node), rows).then(p => { if (live) setPage(p); }); return () => { live = false; }; }, [key, rows]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let raf = 0;
    const check = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setOverflowsX(el.scrollWidth > el.clientWidth + 2));
    };
    check();
    if (typeof ResizeObserver === 'undefined') return () => cancelAnimationFrame(raf);
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [page]);
  if (page === undefined) return <span className="board-table loading" aria-hidden="true" />;
  if (!page) return <p className="board-note">{uiText("Rho couldn't load this table preview — open the file in Studio to inspect the raw text.")}</p>;
  const shown = page.rows.slice(0, rows), clipped = page.total > shown.length || page.width > page.columns.length;
  const numericCols = new Set(page.columns.filter(c => isNumericBoardCol(c, shown)));
  return <div className={'board-table-wrap' + (overflowsX ? ' overflows-x' : '')}>
    <div ref={scrollRef} className="board-table-scroll"><table className="board-table"><thead><tr>{page.columns.map(c => <th key={c} className={numericCols.has(c) ? 'num' : undefined} title={c}>{c}</th>)}</tr></thead>
      <tbody>{shown.map((row, i) => <tr key={i}>{page.columns.map(c => <td key={c} className={numericCols.has(c) ? 'num' : undefined} title={row[c] === null || row[c] === undefined ? '' : String(row[c])}>{cellText(row[c])}</td>)}</tr>)}</tbody></table></div>
    <div className="board-table-foot"><small>{page.total > shown.length ? uiText("First {0} of {1} rows", shown.length, page.total.toLocaleString(uiLocale())) : `${page.total.toLocaleString(uiLocale())} ${page.total === 1 ? uiText("row") : uiText("rows")}`}{page.width > page.columns.length ? (" " + uiText("· {0} of {1} columns loaded (scroll →)", page.columns.length, page.width)) : ` · ${page.width} ${page.width === 1 ? uiText("column") : uiText("columns")}${overflowsX ? (" " + uiText("(scroll →)")) : ''}`}</small>
      {clipped && onOpen && <button className="text-button board-table-open" onClick={onOpen}>{uiText("Open full table")} <Icon name="chevron" size={11} /></button>}</div>
  </div>;
}
// A script as the places a reader would look: its functions and the comments that head its sections.
export function outline(text: string, path: string) {
  const lines = text.split('\n'), marks: Array<{ line: number; text: string }> = [];
  const python = /\.py$/i.test(path), r = /\.[rR]$/.test(path);
  lines.forEach((line, i) => {
    const heading = /^#{1,3}\s*[-=#*]*\s*([A-Za-z0-9].{2,80}?)\s*[-=#*]*\s*$/.exec(line);
    if (python && /^(?:async\s+)?(?:def|class)\s+\w+/.test(line)) marks.push({ line: i + 1, text: line.replace(/\s*:\s*$/, '').replace(/^async\s+/, '') });
    else if (r && /^[\w.]+\s*(?:<-|=)\s*function\s*\(/.test(line)) marks.push({ line: i + 1, text: line.replace(/\s*\{\s*$/, '') });
    else if (heading && !/^#!/.test(line) && !/^#\s*(?:TODO|NOTE|FIXME)\b/i.test(line)) marks.push({ line: i + 1, text: heading[1] });
  });
  return { lines: lines.length - (lines.at(-1) === '' ? 1 : 0), marks };
}
function Method({ client, snapshot, node }: { client: BrowserClient; snapshot: WorkspaceSnapshot; node: GraphNode }) {
  const [text, setText] = useState<{ text: string; cut: boolean } | null | undefined>(undefined);
  const key = node.path + '@' + (node.resource?.version ?? node.modifiedAt);
  useEffect(() => { let live = true; readText(client, snapshot, fileOf(node)).then(t => { if (live) setText(t); }); return () => { live = false; }; }, [key]);
  if (text === undefined) return <span className="board-outline loading" aria-hidden="true" />;
  if (!text) return null;
  const { lines, marks } = outline(text.text, node.path!);
  return <div className="board-outline">
    {marks.length > 0 && <ol>{marks.slice(0, 12).map(m => <li key={m.line}><span>{m.line}</span><code>{m.text}</code></li>)}</ol>}
    <small>{lines.toLocaleString(uiLocale())} {uiText("lines")}{text.cut ? (" " + uiText("(more than Rho read)")) : ''}{marks.length > 12 ? (" " + uiText("· {0} more sections", marks.length - 12)) : ''}</small>
  </div>;
}
// A result written as text (JSON, plain text, a note) opens at its first lines; JSON on one line
// is laid out first, so its first fields read.
function Text({ client, snapshot, node, lines }: { client: BrowserClient; snapshot: WorkspaceSnapshot; node: GraphNode; lines: number }) {
  const [text, setText] = useState<{ text: string; cut: boolean } | null | undefined>(undefined);
  const key = node.path + '@' + (node.resource?.version ?? node.modifiedAt);
  useEffect(() => { let live = true; readText(client, snapshot, fileOf(node)).then(t => { if (live) setText(t); }); return () => { live = false; }; }, [key]);
  if (text === undefined) return <span className="board-text loading" aria-hidden="true" />;
  if (!text) return null;
  let shown = text.text;
  if (/\.json$/i.test(node.path!) && !text.cut) try { shown = JSON.stringify(JSON.parse(shown), null, 2); } catch { /* shown as written */ }
  const all = shown.replace(/\n$/, '').split('\n');
  return <div className="board-text"><pre>{all.slice(0, lines).join('\n')}</pre>
    {(all.length > lines || text.cut) && <small>{uiText("First")} {Math.min(lines, all.length)} {uiText("of")} {text.cut ? (uiText("more than") + " ") + all.length : all.length.toLocaleString(uiLocale())} {uiText("lines")}</small>}</div>;
}
function Run({ node }: { node: GraphNode }) {
  const clean = node.outcome === 'returned' && (!node.end || /^exit 0\b/i.test(node.end));
  const isKernel = node.operation === 'kernel.run';
  const rawCode = node.ran ?? node.command ?? '';
  const firstCode = rawCode.split('\n').map(l => l.trim()).find(l => l && !/^#/.test(l)) ?? rawCode.trim().split('\n')[0]?.trim() ?? '';
  const label = isKernel
    ? (node.purpose?.trim() || (firstCode.length > 72 ? firstCode.slice(0, 71).trimEnd() + '…' : firstCode) || uiText("Notebook cell"))
    : '$ ' + commandGist(rawCode);
  return <details className="board-run">
    <summary>{isKernel && <span className="board-run-icon" aria-hidden="true"><Icon name="code" size={12} /></span>}<code title={rawCode}>{label}</code>
      <span className={'board-run-end' + (clean ? '' : ' problem')}>{node.end ?? (node.outcome === 'requested' ? uiText("Running") : uiText("Returned"))}{node.durationMs ? ' · ' + durationText(node.durationMs) : ''}</span></summary>
    <pre className="board-run-full">{rawCode}</pre>
    {node.output?.text ? <pre ref={e => { if (e) e.scrollTop = e.scrollHeight; }}>{node.output.text}</pre> : <p className="board-note">{isKernel ? uiText("This Notebook cell printed no text output.") : uiText("The Agent reported no output for this command.")}</p>}
  </details>;
}

const clip = (text: string, max: number) => text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
const failure = (error: unknown) => error instanceof Error ? error.message : uiText("Rho couldn't reach the Agent session — check connection and retry.");

// The person's question, where they are looking. It goes to the conversation that gave this
// answer; a failed send keeps its identity, so sending the same words again never sends twice.
function AskBox({ about, onSend, onCancel }: { about: Asking | { kind: 'changes' }; onSend: (question: string) => Promise<void>; onCancel: () => void }) {
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const input = useRef<HTMLTextAreaElement>(null), ime = useImeGuard();
  useEffect(() => { input.current?.focus(); }, []);
  async function send() {
    if (!question.trim() || busy) return;
    setBusy(true); setProblem('');
    try { await onSend(question); } catch (error) { setProblem(failure(error)); } finally { setBusy(false); }
  }
  return <form className="board-ask-box" onSubmit={event => { event.preventDefault(); void send(); }} onKeyDown={event => { if (ime.isBlocked(event)) { if (event.key === 'Escape') event.stopPropagation(); return; } if (ime.isEscape(event)) { event.stopPropagation(); onCancel(); } }}>
    {about.kind === 'passage' ? <blockquote>{about.text}</blockquote> : about.kind === 'file' ? <p className="board-ask-about">{uiText("About")} <strong>{about.title}</strong>{about.resource ? (" " + uiText("as this message left it")) : ''}</p> : <p className="board-ask-about"><strong>{uiText("What needs to change?")}</strong> {uiText("The Agent receives your words.")}</p>}
    <textarea ref={input} rows={2} value={question} aria-label={about.kind === 'changes' ? uiText("What needs to change") : uiText("Your question")} placeholder={about.kind === 'changes' ? uiText("Say what is wrong or missing") : uiText("What do you want to know or change?")}
      onChange={event => setQuestion(event.target.value)} {...ime.bind}
      onKeyDown={event => {
        if (ime.isBlocked(event)) { if (event.key === 'Escape') event.stopPropagation(); return; }
        if (ime.isSubmitKey(event)) { event.preventDefault(); void send(); }
      }} />
    {problem && <p className="inline-error" role="alert">{problem}</p>}
    <div className="board-ask-actions"><button type="button" onClick={onCancel}>{uiText("Cancel")}</button><ActionButton type="submit" className="primary" loading={busy} loadingLabel={uiText("Sending…")} disabled={!question.trim()}>{about.kind === 'changes' ? uiText("Send to the Agent") : uiText("Ask the Agent")}</ActionButton></div>
  </form>;
}

// A reason names commands between backticks; localize standard provenance phrases while keeping code spans verbatim.
function localizeWhy(text: string): string {
  if (text === 'Written in Notebook') return uiText("Written in Notebook");
  if (text === 'Read in Notebook') return uiText("Read in Notebook");
  if (text === 'Reported in the Agent’s answer') return uiText("Reported in the Agent’s answer");
  if (text === 'Changed on disk during this message') return uiText("Changed on disk during this message");
  if (text === 'Edited by the Agent') return uiText("Edited by the Agent");
  if (text === 'Written by the Agent') return uiText("Written by the Agent");
  if (text === 'Read by the Agent') return uiText("Read by the Agent");
  const changedWhile = /^Changed while (`[^`]+`) ran$/.exec(text);
  if (changedWhile) return uiText("Changed while {0} ran", changedWhile[1]!);
  const runBy = /^Run by (`[^`]+`)$/.exec(text);
  if (runBy) return uiText("Run by {0}", runBy[1]!);
  const namedBy = /^Named by (`[^`]+`)$/.exec(text);
  if (namedBy) return uiText("Named by {0}", namedBy[1]!);
  const readBy = /^Read by (`[^`]+`)$/.exec(text);
  if (readBy) return uiText("Read while running {0}", readBy[1]!);
  return text;
}
function Said({ text }: { text: string }) {
  const localized = text.split(' · ').map(localizeWhy).join(' · ');
  return <>{localized.split('`').map((part, i) => i % 2 ? <code key={i}>{part}</code> : part)}</>;
}

function Item({ client, snapshot, item, onPath, onHistory, onExplore, said, span, ask, holds, stack }: { stack?: React.ReactNode; client: BrowserClient; snapshot: WorkspaceSnapshot; item: BoardItem; onPath: (path: string) => void; onHistory?: (path: string) => void; onExplore?: (path: string, language: Language) => void; said?: string; span?: number; ask?: { open: boolean; toggle: () => void; box: React.ReactNode };
  // What the file holds: the notes' words, else a model's sentence, else facts read from it.
  holds?: Holds }) {
  const { node, role } = item;
  const figure = node.category === 'figures', table = /\.(csv|tsv)$/i.test(node.path ?? '');
  const pdf = /\.pdf$/i.test(node.path ?? '');
  const body = role === 'run' || pdf ? null : figure ? <Figure client={client} snapshot={snapshot} node={node} />
    : table && (role === 'primary' || role === 'supporting') ? <Table client={client} snapshot={snapshot} node={node} rows={role === 'primary' ? 14 : 5} onOpen={node.path ? () => onPath(node.path!) : undefined} />
    : role === 'method' ? <Method client={client} snapshot={snapshot} node={node} />
    : (role === 'primary' || role === 'supporting') && /\.(json|txt|md|ya?ml|log)$/i.test(node.path ?? '') ? <Text client={client} snapshot={snapshot} node={node} lines={role === 'primary' ? 16 : 8} /> : null;
  if (role === 'run') return <div className="board-item role-run"><Run node={node} /><small className="board-why"><Said text={item.why} /></small></div>;
  return <article className={'board-item role-' + role + (span ? ' span-' + span : '') + (ask?.open ? ' asking' : '')}>
    <header><div className="board-item-title"><button className="board-name" title={(uiText("Show") + " ") + node.path} onClick={() => onPath(node.path!)}><Icon name={pdf ? 'document' : pathIcon(node.path!)} size={15} stroke={1.7} /><strong>{node.title}</strong></button>
      {stack}
      <span className="board-item-actions">{onHistory && node.path && <button className="text-button board-ask-button" title={uiText("View change history of ") + node.title} onClick={() => onHistory(node.path!)}>{(node.versions?.length ?? 0) > 1 ? uiText("History · v{0}", node.versions!.length) : uiText("History")}</button>}{ask && <button className="text-button board-ask-button" aria-expanded={ask.open} onClick={ask.toggle}>{uiText("Ask")}</button>}
      {onExplore && explorableTable(node.path) && canExplore(snapshot) && <ExploreIn languages={['r', 'python']} title={l => uiText("Open {0} in Studio with the Notebook beside it, loaded into the {1} session as a new value", node.title, languageNames[l])} onExplore={l => onExplore(node.path!, l)} />}</span></div>
      {holds && <HoldsText className="board-holds" holds={holds} />}
      {item.why !== said && <small className="board-why"><Said text={item.why} /></small>}</header>
    {ask?.open && ask.box}
    {body}
  </article>;
}

type Turn = RhoOutput<'conversation.read'>['turns'][number];
type DecisionBasis = 'verified' | 'understood';
type AcceptDetails = { basis?: DecisionBasis; note?: string; falsifier?: string };
const basisLabel: Record<DecisionBasis, string> = { get verified() { return uiText("Checks passed"); }, get understood() { return uiText("Understood"); } };
// The person's word on this answer, kept quiet in the board footer until asked for.
// A recorded decision stays visible as a calm inline status pill (with its note, falsifier,
// or changed-file warning when present); recording or changing a decision opens from a
// compact popover instead of occupying a permanent approval banner on Overview.
function Verdict({ record, graph, shown, boardPaths, opened, onPath, onDecide, onNeedsChanges, right }: {
  record: Turn | undefined;
  graph: WorkGraph;
  shown: string[];
  boardPaths: string[];
  opened: ReadonlySet<string>;
  onPath: (path: string) => void;
  onDecide: (details?: AcceptDetails) => Promise<void>;
  onNeedsChanges: (note: string) => Promise<void>;
  right: React.ReactNode;
}) {
  const last = record?.decisions?.at(-1);
  const [menuOpen, setMenuOpen] = useState(false);
  const [writing, setWriting] = useState(false);
  const [detailing, setDetailing] = useState(false);
  const [basis, setBasis] = useState<DecisionBasis | ''>('');
  const [rationale, setRationale] = useState('');
  const [falsifier, setFalsifier] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const ime = useImeGuard();
  useEffect(() => {
    setMenuOpen(false);
    setWriting(false);
    setDetailing(false);
    setBasis('');
    setRationale('');
    setFalsifier('');
    setProblem('');
  }, [record?.id, last?.changeId]);

  const canDecide = !!record && record.state !== 'running' && !(agentTurnLimit(record) && !last);
  const since = last ? last.results.filter(r => { const node = graph.nodes.find(n => n.kind === 'file' && n.path === r.path); return !!node?.modifiedAt && Date.parse(node.modifiedAt) > Date.parse(last.at) + 1000; }) : [];
  // Results on the board of which this message kept no version: the decision cannot name them.
  const uncovered = last ? shown.filter(path => !last.results.some(r => r.path === path)) : [];
  // Captured files this message kept that are not shown on the board or opened in this view yet.
  const capturedPaths = record ? [...new Set((record.evidence?.records ?? []).filter(r => r.state === 'captured' && r.snapshots.length).map(r => r.path))] : [];
  const boardSet = new Set(boardPaths);
  const unlisted = capturedPaths.filter(p => !boardSet.has(p) && !opened.has(p));

  async function accept(details?: AcceptDetails) {
    setBusy(true); setProblem(''); setMenuOpen(false);
    try { await onDecide(details); } catch (error) { setProblem(failure(error)); } finally { setBusy(false); }
  }
  function submitDetails(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const note = rationale.trim(), changeMind = falsifier.trim();
    void accept({ ...(basis ? { basis } : {}), ...(note ? { note } : {}), ...(changeMind ? { falsifier: changeMind } : {}) });
  }

  const recordedBasis = last?.basis === 'verified' || last?.basis === 'understood' ? last.basis : null;
  const hasDetailsCard = !!(last && (last.note || last.falsifier || uncovered.length > 0 || since.length > 0));

  return <div className="board-verdict-wrap">
    {writing && (
      <div className="board-verdict-inline">
        <AskBox about={{ kind: 'changes' }} onSend={async note => { await onNeedsChanges(note); setWriting(false); }} onCancel={() => setWriting(false)} />
      </div>
    )}

    {detailing && (
      <form className="board-verdict board-verdict-form" onSubmit={submitDetails} onKeyDown={event => { if (ime.isBlocked(event)) { if (event.key === 'Escape') event.stopPropagation(); if (event.key === 'Enter') event.preventDefault(); return; } if (ime.isEscape(event)) { event.stopPropagation(); setDetailing(false); } }}>
        <p className="board-verdict-form-head">
          <strong>{uiText("Accept with note")}</strong>
          {capturedPaths.length > 0 && <span className="board-meta"> {uiText("· covers")} {capturedPaths.length} {uiText("kept")} {capturedPaths.length === 1 ? uiText("file version") : uiText("file versions")}</span>}
        </p>
        {unlisted.length > 0 && <p className="board-verdict-unlisted">
          {uiText("Not shown on this board or opened here (")}{unlisted.length}):{' '}
          {unlisted.slice(0, 6).map((p, i) => <span key={p}>{i > 0 ? ', ' : ''}<button type="button" className="text-button" title={p} onClick={() => onPath(p)}>{p.split('/').at(-1)}</button></span>)}
          {unlisted.length > 6 ? uiText(", +{0} more", unlisted.length - 6) : ''}.
        </p>}
        <div className="board-verdict-basis-row" role="group" aria-label={uiText("Acceptance basis (optional)")}>
          <span className="board-meta">{uiText("Basis (optional):")}</span>
          {([['', uiText("Not specified")], ['verified', uiText("Checks passed")], ['understood', uiText("Understood")]] as const).map(([value, label]) => (
            <button key={label} type="button" aria-pressed={basis === value} className={'board-verdict-pill' + (basis === value ? ' selected' : '')} onClick={() => setBasis(value)}>{label}</button>
          ))}
        </div>
        <label className="board-verdict-field">
          <span>{uiText("Why the evidence supports this (optional)")}</span>
          <textarea rows={2} maxLength={4096} value={rationale} placeholder={uiText("Key check, plot, or table supporting this choice")} onChange={event => setRationale(event.target.value)} {...ime.bind} autoFocus />
        </label>
        <label className="board-verdict-field">
          <span>{uiText("What would change your mind? (optional)")}</span>
          <input type="text" maxLength={2048} value={falsifier} placeholder={uiText("e.g., if donor-paired analysis flips the direction")} onChange={event => setFalsifier(event.target.value)} {...ime.bind} />
        </label>
        <div className="board-verdict-actions">
          <button type="button" disabled={busy} onClick={() => setDetailing(false)}>{uiText("Cancel")}</button>
          <ActionButton type="submit" className="primary" loading={busy} loadingLabel={uiText("Saving…")}>{uiText("Save acceptance")}</ActionButton>
        </div>
      </form>
    )}

    {hasDetailsCard && !writing && !detailing && (
      <div className={'board-verdict-summary ' + last!.decision}>
        {last!.note && <blockquote>{last!.note}</blockquote>}
        {last!.falsifier && <p className="board-verdict-falsifier"><strong>{uiText("Would reconsider if:")}</strong> {last!.falsifier}</p>}
        {uncovered.length > 0 && <p className="board-meta">{uiText("Not covered: Rho has no saved snapshot of")} {uncovered.map(path => path.split('/').at(-1)).join(', ')}.</p>}
        {since.length > 0 && <p className="board-verdict-since">{uiText("Changed since:")} {since.map(r => r.path.split('/').at(-1)).join(', ')}{uiText(". The decision does not cover the new")} {since.length === 1 ? 'version' : 'versions'}.</p>}
      </div>
    )}

    {problem && <p className="inline-error" role="alert">{problem}</p>}

    <footer className="board-foot">
      {canDecide && !writing && !detailing && (
        <div className="board-decision-menu">
          <button
            ref={triggerRef}
            type="button"
            className={'board-decision-trigger' + (last ? ' decided ' + last.decision : '')}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            disabled={busy}
            title={last ? uiText("Recorded {0} for {1} kept {2} — click to update", day(last.at), last.results.length, last.results.length === 1 ? uiText("file version") : uiText("file versions")) : uiText("Record a decision or request changes on this answer")}
            onClick={() => setMenuOpen(v => !v)}
          >
            <Icon name={last?.decision === 'needs-changes' ? 'pencil' : 'check'} size={13} stroke={1.9} />
            {busy ? <span>{uiText("Saving…")}</span> : last ? (
              <>
                <strong>{last.decision === 'accepted' ? uiText("Accepted") : uiText("Needs changes")}</strong>
                {recordedBasis && <span className={'board-verdict-basis ' + recordedBasis}>{basisLabel[recordedBasis]}</span>}
                <span className="board-decision-meta">· {day(last.at)}</span>
              </>
            ) : (
              <span>{uiText("Record decision")}</span>
            )}
            <span className="board-decision-caret"><Icon name="chevron" size={11} /></span>
          </button>
          <AnchoredPopover
            open={menuOpen}
            anchor={triggerRef.current}
            placement="top-start"
            role="menu"
            label={uiText("Record answer decision")}
            className="board-decision-pop"
            onKeyDown={event => {
              if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && menuRef.current) {
                event.preventDefault();
                stepFocus(menuRef.current, document.activeElement, event.key === 'ArrowDown' ? 1 : -1);
              }
            }}
            onClose={refocus => { setMenuOpen(false); if (refocus) triggerRef.current?.focus({ preventScroll: true }); }}
          >
            <div className="board-decision-pop-head">
              <strong>{last ? uiText("Update decision") : uiText("Record decision")}</strong>
              {capturedPaths.length > 0 && <small>{uiText("Covers")} {capturedPaths.length} {uiText("kept")} {capturedPaths.length === 1 ? 'version' : 'versions'}</small>}
            </div>
            {unlisted.length > 0 && (
              <p className="board-decision-pop-note">
                {uiText("Not opened here (")}{unlisted.length}):{' '}
                {unlisted.slice(0, 5).map((p, i) => (
                  <span key={p}>
                    {i > 0 ? ', ' : ''}
                    <button type="button" className="text-button" title={p} onClick={() => { setMenuOpen(false); onPath(p); }}>{p.split('/').at(-1)}</button>
                  </span>
                ))}
                {unlisted.length > 5 ? uiText(", +{0} more", unlisted.length - 5) : ''}.
              </p>
            )}
            <div ref={menuRef} className="board-decision-pop-list">
              <button type="button" role="menuitem" data-item className="board-decision-item" onClick={() => void accept()}>
                <Icon name="check" size={14} />
                <span>
                  <strong>{uiText("Use this answer")}</strong>
                  <small>{uiText("Accept for the kept file versions")}</small>
                </span>
              </button>
              <button type="button" role="menuitem" data-item className="board-decision-item" onClick={() => { setMenuOpen(false); setDetailing(true); }}>
                <Icon name="document" size={14} />
                <span>
                  <strong>{uiText("Accept with note…")}</strong>
                  <small>{uiText("Add basis, rationale, or falsifier")}</small>
                </span>
              </button>
              <button type="button" role="menuitem" data-item className="board-decision-item warn" onClick={() => { setMenuOpen(false); setWriting(true); }}>
                <Icon name="pencil" size={14} />
                <span>
                  <strong>{uiText("Needs changes…")}</strong>
                  <small>{uiText("Mark &amp; send feedback to Agent")}</small>
                </span>
              </button>
            </div>
          </AnchoredPopover>
        </div>
      )}
      <div className="board-foot-right">{right}</div>
    </footer>
  </div>;
}

// A question asked about this answer since, with what it was about and the Agent's reply.
function FollowUp({ id, node, running, at, onOpen }: { id: string; node?: GraphNode; running: boolean; at: number; onOpen: () => void }) {
  if (!node) return null;
  const { about, quote, question } = askedAbout(node.text ?? '');
  return <li className="board-follow-up" id={'board-follow-' + id}>
    <div className="board-follow-ask">
      {(about || quote) && <span className="board-follow-about" title={quote ?? about ?? ''}>{about ? (uiText("About") + " ") + (about.split('/').at(-1) ?? about) : '“' + clip(quote!, 60) + '”'}</span>}
      <p>{question}</p>
      <button className="text-button" onClick={onOpen}>{running ? uiText("Answering…") : new Date(at).toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} <Icon name="chevron" size={12} /></button>
    </div>
    {node.answer ? <Answer text={node.answer} streaming={running} /> : running ? <p className="board-note" role="status">{uiText("The Agent is working on this.")}</p> : null}
  </li>;
}

function TurnSwitcher({ threads, shownId, graph, onChoose }: { threads: ReturnType<typeof boardThreads>; shownId: string; graph: WorkGraph; onChoose: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const index = Math.max(0, threads.findIndex(t => t.turn.id === shownId));
  const total = threads.length, number = total - index;
  const shownTurn = threads[index]?.turn;
  const timeOf = (ms: number) => new Date(ms).toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const dateOf = (ms: number) => new Date(ms).toLocaleDateString(uiLocale(), { month: 'short', day: 'numeric' });
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, shownId]);
  return <div className="board-turn-bar">
    <select className="visually-hidden" tabIndex={-1} aria-label={uiText("Answer to show")} value={shownId} onChange={event => onChoose(event.target.value)}>
      {threads.map(({ turn: t }) => <option key={t.id} value={t.id}>{timeOf(t.start)} · {graph.nodes.find(n => n.id === 'q:' + t.id)?.title ?? uiText("A message")}</option>)}
    </select>
    <button type="button" className="icon-button board-turn-step" aria-label={uiText("Earlier answer")} title={uiText("Earlier answer")} disabled={index >= total - 1} onClick={() => onChoose(threads[index + 1]!.turn.id)}><span className="flip"><Icon name="chevron" size={13} /></span></button>
    <div className="board-turn-picker">
      <button ref={triggerRef} type="button" className="board-turn-trigger" aria-haspopup="listbox" aria-expanded={open} aria-label={uiText("Choose answer turn")} title={uiText("Switch between answers")} onClick={() => setOpen(v => !v)}>
        <span className="board-turn-count">{uiText("Answer")} <RollingNumber value={number} /> {uiText("of")} <RollingNumber value={total} /></span>
        {shownTurn && <span className="board-turn-time">{timeOf(shownTurn.start)}</span>}
        <span className="board-turn-caret"><Icon name="chevron" size={11} /></span>
      </button>
      <AnchoredPopover
        open={open}
        anchor={triggerRef.current}
        placement="bottom-end"
        role="listbox"
        label={uiText("Recorded answers")}
        className="board-turn-pop"
        onKeyDown={event => {
          if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && listRef.current) {
            event.preventDefault();
            stepFocus(listRef.current, document.activeElement, event.key === 'ArrowDown' ? 1 : -1);
          }
        }}
        onClose={refocus => { setOpen(false); if (refocus) triggerRef.current?.focus({ preventScroll: true }); }}
      >
        <div className="board-turn-pop-head"><span>{uiText("Recorded answers")}</span><span><RollingNumber value={total} /></span></div>
        <div ref={listRef} className="board-turn-pop-list">
          {threads.map(({ turn: t }, i) => {
            const q = graph.nodes.find(n => n.id === 'q:' + t.id);
            const current = t.id === shownId;
            const stateLabel = ended[q?.state ?? ''] ?? q?.state ?? uiText("Answered");
            return <button type="button" role="option" data-item aria-selected={current} key={t.id} className={'board-turn-option' + (current ? ' current' : '')}
              onClick={() => { onChoose(t.id); setOpen(false); }}>
              <span className="board-turn-num">#{total - i}</span>
              <span className="board-turn-body">
                <strong>{q?.title ?? uiText("A message")}</strong>
                <small>{dateOf(t.start)} · {timeOf(t.start)} · {stateLabel}</small>
              </span>
              {current && <span className="board-turn-check"><Icon name="check" size={14} /></span>}
            </button>;
          })}
        </div>
      </AnchoredPopover>
    </div>
    <button type="button" className="icon-button board-turn-step" aria-label={uiText("Newer answer")} title={uiText("Newer answer")} disabled={index <= 0} onClick={() => onChoose(threads[index - 1]!.turn.id)}><Icon name="chevron" size={13} /></button>
  </div>;
}

export function AnswerBoard({ client, snapshot, files, notesText = '', onConversation, onPath, onHistory, onExplore, onConsole, onGraph, onAsked, onInspect }: {
  onInspect?: (conversationId: string, path?: string) => void;
  client: BrowserClient; snapshot: WorkspaceSnapshot; files: ProjectFiles; notesText?: string; onExplore?: (path: string, language: Language) => void;
  onConversation: (conversationId: string) => void; onPath: (path: string) => void; onHistory?: (path: string) => void; onConsole: (turn?: string) => void; onGraph: () => void;
  // After a question is sent: show the conversation where the Agent answers it.
  onAsked?: (conversationId: string) => void;
}) {
  const { turns, sessions, loading } = useTurns(client, snapshot);
  const hasKernelTurns = useMemo(
    () => turns.some(t => (t.kernelCells?.length ?? 0) > 0 || t.turn.steps.some(s => s.kind === 'tool' && s.operation === 'kernel.run')),
    [turns],
  );
  const notebookRecords = useNotebookRecords(client, snapshot, hasKernelTurns);
  const kernelCells = useMemo<KernelCellFiles[] | undefined>(
    () => (hasKernelTurns && notebookRecords.cells.length > 0
      ? notebookRecords.cells.map(c => ({
          cellId: c.cellId,
          ...(c.placeId ? { placeId: c.placeId } : {}),
          files: c.files,
          observedFiles: (c as { observedFiles?: KernelCellFiles['observedFiles'] }).observedFiles,
          saved: c.saved,
        }))
      : undefined),
    [hasKernelTurns, notebookRecords.cells],
  );
  const graphFiles = useMemo(() => files.files.map(f => ({ path: f.path, bytes: f.bytes, modifiedAt: f.modifiedAt, category: f.category })), [files.files]);
  const graph = useMemo(() => foldVersions(buildWorkGraph({
    turns,
    files: graphFiles,
    project: snapshot.project,
    kindOf,
    ...(kernelCells ? { cells: kernelCells } : {}),
    now: Date.now(),
  })), [turns, graphFiles, snapshot.project, kernelCells]);
  // What the notes say each file holds, and the choices this conversation's section records.
  const meaning = useMeaning(client, snapshot, graph, graphFiles, notesText, turns);
  const preferredByConv = useMemo(() => keyResultPaths(meaning.meanings), [meaning.meanings]);
  const threads = useMemo(() => boardThreads(graph, preferredByConv), [graph, preferredByConv]);
  // The newest answer is shown, and a new one takes its place, unless the person chose another.
  const [chosen, setChosen] = useState<string | null>(null);
  const thread = (chosen && threads.find(t => t.turn.id === chosen)) || threads[0];
  const shown = thread?.turn, followUps = thread?.followUps ?? [];
  const [fronts, setFronts] = useState<Record<string, string>>({});
  // Apply the card limit after grouping. Only the front file reads a preview.
  const board = useMemo(() => thread?.board.omitted.supporting
    ? answerBoard(graph, thread.turn.id, { ...boardLimits, supporting: Infinity }, preferredPathsForTurn(preferredByConv, thread.turn)) : thread?.board, [thread, graph, preferredByConv]);
  // What the person is asking about: a key for where its box shows, and the request identity
  // for the words they are sending.
  const [asking, setAsking] = useState<{ key: string; about: Asking } | null>(null);
  const [selected, setSelected] = useState<{ text: string; top: number; left: number } | null>(null);
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const openPath = (path: string) => { setOpened(prev => prev.has(path) ? prev : new Set(prev).add(path)); onPath(path); };
  const explorePath = onExplore ? (path: string, language: Language) => { setOpened(prev => prev.has(path) ? prev : new Set(prev).add(path)); onExplore(path, language); } : undefined;
  const sending = useRef<{ text: string; changeId: string } | null>(null);
  // A decision keeps its request identity until it is recorded; the words sent with "needs
  // changes" keep theirs, so retrying either never records or sends twice.
  const deciding = useRef<{ key: string; changeId: string } | null>(null);
  const answerRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setAsking(null); setSelected(null); }, [shown?.id]);
  if (loading || !board || !shown) return null;
  const conversationId = shown.conversationId;
  const external = !!turns.find(t => t.conversationId + '/' + t.turn.id === shown.id)?.external;
  const busy = snapshot.conversations?.find(c => c.conversationId === conversationId)?.state === 'running';
  async function send(about: Asking, question: string) {
    const text = askText(about, question);
    if (sending.current?.text !== text) sending.current = { text, changeId: 'ask-' + crypto.randomUUID() };
    await client.call('conversation.send', { projectId: snapshot.project.id, conversationId, changeId: sending.current.changeId, text });
    sending.current = null; setAsking(null);
    (onAsked ?? onConversation)(conversationId);
  }
  async function decide(decision: 'accepted' | 'needs-changes', note?: string, details?: { basis?: DecisionBasis; falsifier?: string }) {
    const basis = details?.basis, falsifier = details?.falsifier;
    const key = shown!.id + ':' + decision + ':' + (basis ?? '') + ':' + (note ?? '') + ':' + (falsifier ?? '');
    if (deciding.current?.key !== key) deciding.current = { key, changeId: 'decide-' + crypto.randomUUID() };
    await client.call('conversation.decide', { projectId: snapshot.project.id, conversationId, turnId: record!.id, changeId: deciding.current.changeId, decision, ...(basis ? { basis } : {}), ...(note ? { note } : {}), ...(falsifier ? { falsifier } : {}) });
    deciding.current = null;
  }
  async function needsChanges(note: string) {
    await decide('needs-changes', note.trim());
    const text = (uiText("Needs changes:") + " ") + note.trim();
    if (sending.current?.text !== text) sending.current = { text, changeId: 'ask-' + crypto.randomUUID() };
    await client.call('conversation.send', { projectId: snapshot.project.id, conversationId, changeId: sending.current.changeId, text });
    sending.current = null;
    (onAsked ?? onConversation)(conversationId);
  }
  const box = (key: string, about: Asking) => asking?.key === key ? <AskBox about={asking.about} onSend={question => send(asking.about, question)} onCancel={() => setAsking(null)} /> : null;
  const askFor = (item: BoardItem) => {
    const key = 'file:' + item.node.path;
    return { open: asking?.key === key, toggle: () => setAsking(asking?.key === key ? null : { key, about: { kind: 'file', path: item.node.path!, title: item.node.title, resource: item.node.resource ?? null } }), box: box(key, { kind: 'file', path: item.node.path!, title: item.node.title }) };
  };
  // A passage of the answer the person selected, offered as something to ask about.
  function select() {
    const selection = getSelection(), text = selection?.toString().trim() ?? '';
    const holder = answerRef.current;
    if (!selection || !text || !holder || !selection.rangeCount || !holder.contains(selection.anchorNode) || !holder.contains(selection.focusNode)) { setSelected(null); return; }
    const rect = selection.getRangeAt(0).getBoundingClientRect(), base = holder.getBoundingClientRect();
    setSelected({ text: text.slice(0, 2000), top: rect.bottom - base.top + 6, left: Math.max(0, Math.min(rect.left - base.left, base.width - 140)) });
  }
  const { question } = board, record = turns.find(t => t.conversationId + '/' + t.turn.id === shown.id)?.turn;
  const roles = (role: BoardItem['role']) => board.items.filter(i => i.role === role);
  const primary = roles('primary')[0], supporting = roles('supporting'), method = roles('method'), runs = roles('run'), inputs = roles('input'), reports = roles('report');
  const more = (role: BoardItem['role']) => board.omitted[role] ? <small className="board-more">{board.omitted[role]} {uiText("more in Files")}</small> : null;
  // What the Agent is doing now, named by its target; the state already says it is working.
  const live = shown.running ? graph.live : null, liveNode = live && graph.nodes.find(n => n.id === live.node);
  const now = live && liveNode && liveNode.kind !== 'question' ? live.label + ' ' + (liveNode.kind === 'run' && liveNode.ran ? commandGist(liveNode.ran) : liveNode.title) : live?.waiting ? live.label : null;
  // A question asked since that the Agent is answering now, named where the eye starts.
  const running = followUps.find(t => t.running), askingNow = running ? { id: running.id, title: clip(askedAbout(graph.nodes.find(n => n.id === 'q:' + running.id)?.text ?? '').question.split('\n')[0]!, 60) } : null;
  const results = [primary, ...supporting].filter(Boolean) as BoardItem[];
  const grouped = fileStacks(results, i => i.node.path);
  const cards = grouped.slice(0, boardLimits.supporting + Number(!!primary));
  const omitted = results.length - cards.reduce((n, g) => n + g.items.length, 0);
  const beside = cards.length - Number(!!primary);
  const holds = (item: BoardItem) => item.node.path ? meaning.holds(item.node.path) : undefined;
  const sessionObj = sessions.find(s => s.id === conversationId);
  const sectionIds = new Set([conversationId, shown.sessionId, sessionObj?.external?.sessionId].filter((v): v is string => !!v));
  const section = meaning.meanings.find(m => !!m.conversationId && sectionIds.has(m.conversationId));
  const isMcpProjected = Boolean(external && (shown.where === MCP_SESSION_WHERE || sessionObj?.external?.where === MCP_SESSION_WHERE));
  const findings = (section?.statements ?? []).filter(s => s.kind === 'finding' || s.kind === 'figure');
  const choices = section?.statements.filter(s => s.kind === 'choice') ?? [];
  // An MCP/CLI projected session has no private chat prose of its own: its synthetic turn.reply
  // was assembled from project-notes.md (Key results + Files + To do). Once board-takeaways renders
  // Key results, show the concise Data & method note instead of duplicating those bullets verbatim.
  const methodSummary = isMcpProjected && findings.length > 0
    ? (section?.statements ?? []).filter(s => s.kind === 'method').map(s => s.source).join('\n\n').trim()
    : '';
  const answerMarkdown = isMcpProjected && findings.length > 0 ? methodSummary : (question.answer ?? '');
  const register = boardRegister(board);
  const said = results.length > 1 && results.every(i => i.why === results[0].why) ? results[0].why : undefined;
  // Results past the two beside the leading one go three to a row; a last row of one or two is shared out.
  const below = primary ? Math.max(0, beside - 2) : beside, tail = below % 3;
  const title = section?.title || snapshot.conversations?.find(c => c.conversationId === shown.conversationId)?.agentTitle || sessionObj?.title;
  const convThreadCount = threads.filter(t => t.turn.conversationId === shown.conversationId).length;
  const boardEyebrow = shown.running ? uiText("Working on answer") : chosen && chosen !== threads[0]?.turn.id ? uiText("Recorded answer") : uiText("Latest answer");
  return <section className="project-section answer-board" data-register={register} aria-labelledby="board-title">
    <header className="board-head">
      <div className="board-ask">
        <span className="board-eyebrow">{boardEyebrow}</span>
        <h2 id="board-title" title={question.text}>{title && convThreadCount === 1 ? title : question.title}</h2>
        <p className="board-meta"><span className={'work-state ' + (question.state ?? '')}>{record && agentTurnLimit(record) ? uiText("Turn limit reached") : ended[question.state ?? ''] ?? question.state}</span>
          {shown.agent && <> · <span className="board-agent"><ProviderMark name={shown.agent} size={13} /><span>{shown.agent}</span>{isMcpProjected && <span className="board-agent-via"> · {uiText("Rho CLI / MCP")}</span>}</span></>}
          {record && <> · {day(record.endedAt ?? record.sentAt)}{record.endedAt && took(record.startedAt ?? record.sentAt, record.endedAt) ? (" " + uiText("· took") + " ") + took(record.startedAt ?? record.sentAt, record.endedAt) : ''}</>}
          {now && <> · <span className={'board-live' + (live?.waiting ? ' waiting' : '')} title={now}>{now}</span></>}
          {askingNow && <> · <button className="text-button board-live" onClick={() => document.getElementById('board-follow-' + askingNow.id)?.scrollIntoView({ block: 'center', behavior: 'smooth' })}>{uiText("Answering “")}{askingNow.title}”</button></>}</p>
      </div>
      <div className="board-actions">
        {threads.length > 1 && <TurnSwitcher threads={threads} shownId={shown.id} graph={graph} onChoose={id => {
          setChosen(id);
          const turn = threads.find(t => t.turn.id === id)?.turn;
          if (turn) onInspect?.(turn.conversationId);
        }} />}
        <button className="small-button board-conv-btn" onClick={() => onConversation(shown.conversationId)}><Icon name="chat" size={13} /><span>{uiText("Conversation")}</span></button>
      </div>
    </header>
    {findings.length > 0 && <ul className="board-takeaways" aria-label={uiText("Key findings from project notes")}>
      {findings.slice(0, 3).map(finding => {
        const cleanText = withoutPaths(finding.text, finding.links).trim() || finding.text;
        return <li key={finding.line} className="board-takeaway">
          <Icon name="check" size={13} stroke={2} />
          <div className="board-takeaway-body">
            <span>{cleanText}</span>
            {finding.links.length > 0 && <span className="board-takeaway-meta">
              {finding.links.slice(0, 2).map(path => <button key={path} type="button" className="board-takeaway-file" title={path} onClick={() => openPath(path)}>{path.split('/').at(-1)}</button>)}
            </span>}
          </div>
        </li>;
      })}
    </ul>}
    {answerMarkdown ? <div className="board-answer" ref={answerRef} onMouseUp={select} onKeyUp={select}>
        <Answer text={answerMarkdown} streaming={!!shown.running} skipOpener />
        {selected && !shown.running && !external && <button className="board-select-ask" style={{ top: selected.top, left: selected.left }} onMouseDown={event => event.preventDefault()}
          onClick={() => { setAsking({ key: 'passage', about: { kind: 'passage', text: selected.text } }); setSelected(null); getSelection()?.removeAllRanges(); }}>{uiText("Ask about this")}</button>}
      </div> : shown.running ? <p className="board-note" role="status">{uiText("The Agent is working on this message.")}</p> : null}
    {asking?.key === 'passage' && box('passage', asking.about)}
    {busy && asking && <p className="board-note">{uiText("The Agent is still answering. Your question can be sent when it has finished.")}</p>}
    {(primary || supporting.length > 0) && <div className="board-results-block">
      {/* How the results came about, said once when it is the same for all of them. */}
      <p className="board-results-why"><strong>{uiText("Results")}</strong>{said && <> · <Said text={said} /></>}</p>
      <div className={'board-results beside-' + Math.min(beside, 2)}>
        {cards.map(({ items, suffix }, i) => {
          const first = items[0], key = shown.id + '/' + first.node.id;
          const item = items.find(x => x.node.id === fronts[key]) ?? first;
          const stack = items.length > 1 && <StackPicker suffix={suffix} value={item.node.id}
            files={items.map(x => ({ id: x.node.id, label: x.node.title }))}
            pick={id => {
              setFronts(prev => ({ ...prev, [key]: id }));
              onInspect?.(conversationId, items.find(x => x.node.id === id)?.node.path);
            }}/>;
          return <Item key={key} client={client} snapshot={snapshot} item={{ ...item, role: first.role }}
            stack={stack} onPath={openPath} onHistory={onHistory} onExplore={explorePath} said={said} holds={holds(item)}
            span={i >= cards.length - tail ? 6 / tail : undefined} ask={shown.running || external ? undefined : askFor(item)} />;
        })}
      </div>
      {omitted > 0 && <small className="board-more">{omitted} {uiText("more in Files")}</small>}
    </div>}
    {(method.length > 0 || runs.length > 0 || inputs.length > 0 || reports.length > 0 || board.otherCommands > 0) && <div className="board-how">
      {method.length > 0 && <div className="board-row"><span className="board-label">{uiText("Method")}</span><div className="board-cells">{method.map(item => <Item key={item.node.id} client={client} snapshot={snapshot} item={item} onPath={openPath} onHistory={onHistory} holds={holds(item)} ask={shown.running || external ? undefined : askFor(item)} />)}</div></div>}
      {(runs.length > 0 || board.otherCommands > 0) && <div className="board-row"><span className="board-label">{uiText("Ran")}</span><div className="board-cells">
        {runs.map(item => <Item key={item.node.id} client={client} snapshot={snapshot} item={item} onPath={openPath} />)}
        {board.otherCommands > 0 && <button className="text-button board-console" onClick={() => onConsole(shown.id)}>{runs.length ? board.otherCommands + (" " + uiText("other") + " ") + (board.otherCommands === 1 ? uiText("command") : uiText("commands")) : board.otherCommands + (board.otherCommands === 1 ? (" " + uiText("command")) : (" " + uiText("commands")))} {uiText("in the Console")} <Icon name="chevron" size={12} /></button>}
      </div></div>}
      {inputs.length > 0 && <div className="board-row"><span className="board-label">{uiText("From")}</span><div className="board-chips">{inputs.map(item => <button key={item.node.id} className="work-file" title={item.why.replaceAll('`', '') + ' · ' + item.node.path} onClick={() => openPath(item.node.path!)}><Icon name={pathIcon(item.node.path!)} size={14} stroke={1.7} /><span>{item.node.title}</span></button>)}{more('input')}</div></div>}
      {reports.length > 0 && <div className="board-row"><span className="board-label">{uiText("Report")}</span><div className="board-chips">{reports.map(item => <button key={item.node.id} className="work-file" title={item.why.replaceAll('`', '') + ' · ' + item.node.path} onClick={() => openPath(item.node.path!)}><Icon name="document" size={14} stroke={1.7} /><span>{item.node.title}</span></button>)}</div></div>}
    </div>}
    {/* Choices the Agent took and went on with, each beside what the other options give. Nothing
        here waits on the person; another option is theirs to ask for. */}
    {choices.length > 0 && <div className="board-choices">
      <p className="board-results-why"><strong>{uiText("Choices")}</strong> {uiText("· what the Agent went with")}{choices.some(c => c.alternatives?.length) ? uiText(", and the other option where the notes name one") : ''}</p>
      {choices.map(choice => <ChoiceOptions key={choice.line} statement={choice} trace={meaning.traces.get(choice)} conversationId={external ? null : conversationId} client={client} projectId={snapshot.project.id} onPath={openPath} onSent={id => (onAsked ?? onConversation)(id)} />)}
    </div>}
    {followUps.length > 0 && <div className="board-follow">
      <p className="board-results-why"><strong>{uiText("Asked since")}</strong></p>
      <ol>{followUps.map(t => <FollowUp key={t.id} id={t.id} node={graph.nodes.find(n => n.id === 'q:' + t.id)} running={!!t.running} at={t.start} onOpen={() => onConversation(t.conversationId)} />)}</ol>
    </div>}
    {external && <p className="board-note">{isMcpProjected
      ? uiText("Observed {0} work via Rho CLI / MCP and project notes.", shown.agent)
      : <>{uiText("From")} {shown.agent}{uiText("’s own record.")}</>} <button className="text-button" onClick={() => onConversation(conversationId)}>{isMcpProjected ? uiText("Continue in a new conversation") : uiText("Continue this conversation")}</button></p>}
    <Verdict
      record={external ? undefined : record}
      graph={graph}
      shown={[primary, ...supporting, ...reports].filter((i): i is BoardItem => !!i && !!i.node.path).map(i => i.node.path!)}
      boardPaths={board.items.map(i => i.node.path).filter((p): p is string => !!p)}
      opened={opened}
      onPath={openPath}
      onDecide={details => decide('accepted', details?.note, details)}
      onNeedsChanges={needsChanges}
      right={<button className="text-button" onClick={onGraph}>{uiText("How each file connects, in the Graph")} <Icon name="chevron" size={12} /></button>}
    />
  </section>;
}
