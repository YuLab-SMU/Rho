import { getLanguage } from './i18n/index.js';
import { uiLocale, uiText } from './i18n/messages.js';
import { type Target, fileIcon, lineName, levelLabel, fileLabel, workIcon, askEnd, took, plural, stepIcon, grounds, talkId, dayOf, daysOf, outcomes, atEnd, touchBasisNote } from './graph-text.js';
import { type WorkLayers, ancestors, isNotes, type WorkNode, lineFiles, flows, talksOf, type Talk, type Claim, support } from '../src/work-layers.js';
import type { WorkGraph as Graph, GraphTurn, GraphNode } from '../src/work-graph.js';
import type { Holds } from '../src/file-describer.js';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { useContext, useState, type ReactNode, useMemo } from 'react';
import { ShellContext } from './shell-services.js';
import { NotePanel } from './graph-notes.js';
import { openInWorkspace } from './canvas.js';
import { kindOf } from './sources.js';
import { type IconName, Icon } from './icons.js';
import { Choice } from './graph-filters.js';
import { AgentMarkdown } from './markdown.js';
import { clock } from './timeline-kinds.js';
import { durationText } from '../src/conversation-presentation.js';
import { TerminalOutput } from '@rho-workspace/plugin-console/ui';
import { Snapshot } from './snapshot.js';
import { resolveQuoteLine } from '../src/graph/hash.js';
import { ChoiceOptions } from './choices.js';
import { size } from './project.js';

export interface InspectorReplayBanner {
  label: string;
  time: string;
  counter: string;
  failed?: boolean;
  isLiveReplay?: boolean;
  onBack?: () => void;
}

// The person's own place to read what is chosen: a level of the work with what it holds, a step's
// record as it was kept, a file with its kept version, or a statement with what it rests on.
export function Inspector({ target, layers, open, process, turns, notesText, holds, newest, waiting, client, snapshot, principalId, workspace, cursor, agentOf, replayBanner, onStudio, onAgent, onSelect, onToggleLine, onOpenAll, onClose }: {
  target: Target; layers: WorkLayers; open: ReadonlySet<string>; process: Graph; turns: GraphTurn[]; notesText: string; holds: (path: string) => Holds | undefined; newest: (path: string) => GraphNode | undefined; waiting?: NonNullable<GraphNode['waiting']>;
  client: BrowserClient; snapshot: WorkspaceSnapshot; principalId?: string; workspace: () => string; cursor: number | null; agentOf: (conversationId: string) => string | undefined; replayBanner?: InspectorReplayBanner | null;
  onStudio: (compositionId: string, viewId?: string) => void; onAgent: (conversationId?: string) => void; onSelect: (id: string) => void; onToggleLine: (id: string, wanted?: boolean) => void; onOpenAll: (id: string) => void; onClose: () => void;
}) {
  const shell = useContext(ShellContext);
  const [placing, setPlacing] = useState(false), [problem, setProblem] = useState('');
  void principalId;
  async function openFile(path: string) {
    setPlacing(true); setProblem('');
    try { const placed = await openInWorkspace(client, snapshot, workspace(), path); if (placed) onStudio(placed.compositionId, placed.viewId); else setProblem(uiText("Rho has no viewer for this kind of file yet.")); }
    catch (error) { setProblem(error instanceof Error ? error.message : uiText("Rho couldn't open this file in Studio — check Files or try again.")); }
    finally { setPlacing(false); }
  }
  const node = target.kind === 'work' ? target.node : null, claim = target.kind === 'claim' ? target.claim : null, talk = target.kind === 'talk' ? target.talk : null;
  const noteId = node?.id ?? talk?.nodeId;
  const artifact = target.kind === 'file' ? layers.artifacts.get(target.path) : undefined;
  const category = target.kind === 'file' ? artifact?.category ?? kindOf(target.path) : null;
  const lineId = target.kind === 'file' ? target.line : claim ? claim.line : talk ? talk.line : node ? ancestors(layers, node.id).find(id => layers.nodes.get(id)!.level === 'line') : undefined;
  const line = lineId ? layers.nodes.get(lineId) : undefined;
  const work = (id: string) => layers.nodes.get(id);
  const link = (id: string, icon: IconName, text: string, note?: string) => <li key={id}><button className="graph-link" onClick={() => onSelect(id)}><Icon name={icon} size={14} /><span>{text}</span></button>{note && <small>{note}</small>}</li>;
  const fileLink = (path: string, note?: string) => link((lineId ?? '') + '|' + path, fileIcon(layers.artifacts.get(path)?.category ?? kindOf(path)), path, note);
  // Where a node sits: the line, message and activity above it.
  const above = node ? ancestors(layers, node.id).slice(1).filter(id => id !== layers.root).reverse() : talk && line && (line.conversations?.length ?? 0) > 1 ? [line.id] : [];
  const title = node ? (node.level === 'step' && node.run ? uiText("Ran a command") : node.level === 'ask' ? (node.terminal ? node.title : uiText("You asked")) : lineName(node)) : talk ? talk.title : claim ? (line ? lineName(line) : uiText("In the notes")) : target.kind === 'file' ? target.path.split('/').at(-1)! : '';
  const kind = node ? (node.terminal ? (node.level === 'ask' ? uiText("Terminal") : uiText("Line of work · in a terminal")) : node.level === 'line' && node.quiet ? uiText("Conversation") : levelLabel[node.level]) : talk ? (talk.terminal ? uiText("Terminal") : uiText("Conversation")) : claim ? (claim.kind === 'finding' ? uiText("Finding") : uiText("Choice")) + (" " + uiText("· in the notes")) : fileLabel(category);
  const icon = node ? workIcon(node) : talk ? (talk.terminal ? 'monitor' : 'chat') : claim ? (claim.kind === 'finding' ? 'check' : 'updown') : fileIcon(category);

  return <aside className={'graph-inspector' + (replayBanner?.isLiveReplay ? ' replay-reader' : '')} aria-label={kind + ' ' + title}>
    {replayBanner && <div className={'gr-replay-strip' + (replayBanner.failed ? ' bad' : '')}>
      <span className="gr-replay-badge"><span>{replayBanner.label}</span></span>
      <time>{replayBanner.time}</time>
      <span className="gr-replay-count">{replayBanner.counter}</span>
      {replayBanner.onBack && <button type="button" className="gr-replay-back" onClick={replayBanner.onBack}>{uiText("Back to replay")}</button>}
    </div>}
    <header className="graph-inspector-head">
      <span className={'graph-node-icon tone-' + (target.kind === 'file' ? category ?? 'other' : node?.level === 'ask' ? 'question' : 'run')}><Icon name={icon} size={16} stroke={1.8} /></span>
      <div><small>{kind}</small><h2 title={title}>{title}</h2>{target.kind === 'file' && <p>{target.path}</p>}</div>
      <button className="icon-button" aria-label={uiText("Close")} onClick={onClose}><Icon name="close" size={17} /></button>
    </header>
    <div className="graph-inspector-body">
      {above.length > 0 && <nav className="lg-above" aria-label={uiText("Where this is")}>{above.map(id => <button key={id} className="graph-link" onClick={() => onSelect(id)}><span>{lineName(work(id)!)}</span></button>)}</nav>}
      {cursor === null && noteId && <NotePanel id={noteId} onAgent={onAgent} select={onSelect} />}
      {waiting && <Choice key={waiting.permission} waiting={waiting} client={client} projectId={snapshot.project.id} />}
      {talk && <TalkSaid talk={talk} layers={layers} onAgent={onAgent} link={link} fileLink={fileLink} />}
      {node?.level === 'line' && <LineSaid node={node} layers={layers} isOpen={open.has(node.id)} onToggle={() => onToggleLine(node.id)} onSelect={onSelect} onOpenAll={onOpenAll} onAgent={onAgent} link={link} />}
      {node?.level === 'ask' && <section className="graph-said"><p className="graph-question">{node.text}</p>
        <p className="graph-facts">{[node.agent, askEnd(node), took(node) && (uiText("took") + " ") + took(node), plural(node.steps, 'recorded step')].filter(Boolean).join(' · ')}</p>
        {node.answer && <div className="graph-answer"><AgentMarkdown text={node.answer} streaming={node.state === 'running'} /></div>}
        <div className="graph-actions">{!node.terminal && <button onClick={() => onAgent(node.conversationId)}><Icon name="prompt" size={15} />{uiText("Show the conversation")}</button>}{node.steps > 0 && <button onClick={() => onOpenAll(node.id)}><Icon name="list" size={15} />{uiText("Show every step")}</button>}</div>
        {node.children.length > 0 && <><h3 className="caption">{uiText("What it did")}</h3><ol className="graph-relations">{node.children.map(id => link(id, workIcon(work(id)!), work(id)!.title, plural(work(id)!.steps, 'step')))}</ol></>}</section>}
      {node?.level === 'activity' && <section className="graph-said">
        {node.said && <blockquote className="lg-quote">{node.said}<cite>{node.agent ?? uiText("The Agent")}{uiText(", before it began")}</cite></blockquote>}
        <p className="graph-facts">{[plural(node.steps, 'recorded step'), node.edits ? plural(node.edits, 'edit') : '', node.runs ? plural(node.runs, 'run') : '', node.cells ? plural(node.cells, 'cell') : '', node.failed ? node.failed + (" " + uiText("refused, failed or unknown")) : '', took(node), clock(node.start, true)].filter(Boolean).join(' · ')}</p>
        <Touched layers={layers} under={node.id} fileLink={fileLink} />
        <h3 className="caption">{uiText("Its steps, as recorded")}</h3><ol className="lg-steps">{node.children.map(id => { const s = work(id)!; return <li key={id} data-bad={s.failed > 0 || undefined}><time>{clock(s.end, true)}</time><button className="graph-link" onClick={() => onSelect(id)}><Icon name={stepIcon(s)} size={13} /><span>{s.title}</span></button></li>; })}</ol></section>}
      {node?.level === 'step' && <StepSaid node={node} turns={turns} layers={layers} client={client} snapshot={snapshot} cursor={cursor} fileLink={fileLink} />}
      {claim && <ClaimSaid claim={claim} notesText={notesText} layers={layers} client={client} snapshot={snapshot} agentOf={agentOf} onAgent={onAgent} onSelect={onSelect} fileLink={fileLink} openPath={path => shell?.openPath?.(path)} onOpenNotes={() => void openFile('project-notes.md')} />}
      {target.kind === 'file' && <FileSaid path={target.path} line={line} layers={layers} process={process} node={newest(target.path)} holds={holds(target.path)} client={client} snapshot={snapshot} cursor={cursor} placing={placing} onOpen={() => void openFile(target.path)} onSelect={onSelect} onReview={id => shell?.openReview?.(id)} />}
      {problem && <p className="canvas-note" role="alert">{problem}</p>}
    </div>
  </aside>;
}

// Aggregate concrete file actions ("Wrote 1× · Read 2×") instead of vague "touches".
function summarizeTouches(touches: ReadonlyArray<{ verb: string }>) {
  const counts = new Map<string, number>();
  for (const t of touches) {
    const label = t.verb === 'concurrent_changed' ? uiText("Changed on disk") : t.verb.charAt(0).toUpperCase() + t.verb.slice(1);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, n]) => n > 1 ? `${label} ${n}×` : label).join(' · ');
}

function byteDeltaText(earlier?: number, later?: number): string {
  if (earlier === undefined || later === undefined || earlier === later) return '';
  const diff = later - earlier;
  return (diff > 0 ? '+' : '−') + size(Math.abs(diff));
}

// The files a piece of work used and made, each with what the record says was done to it.
function Touched({ layers, under, fileLink }: { layers: WorkLayers; under: string; fileLink: (path: string, note?: string) => ReactNode }) {
  const byPath = new Map<string, Map<string, number>>();
  let hasWrites = false, hasReads = false;
  for (const t of layers.touches) if (!isNotes(t.path) && ancestors(layers, t.work).includes(under)) {
    const verbs = byPath.get(t.path) ?? new Map<string, number>();
    verbs.set(t.verb, (verbs.get(t.verb) ?? 0) + 1);
    byPath.set(t.path, verbs);
    if (t.makes) hasWrites = true; else hasReads = true;
  }
  if (!byPath.size) return null;
  const heading = hasWrites && hasReads ? uiText("Files changed & read") : hasWrites ? uiText("Files changed") : uiText("Files read");
  return <><h3 className="caption">{heading}</h3><ul className="graph-relations">{[...byPath].map(([path, verbs]) => fileLink(path, [...verbs].map(([verb, n]) => (verb === 'concurrent_changed' ? uiText("changed on disk") : verb) + (n > 1 ? ' ' + n + '×' : '')).join(' · ')))}</ul></>;
}

function LineSaid({ node, layers, isOpen, onToggle, onSelect, onOpenAll, onAgent, link }: { node: WorkNode; layers: WorkLayers; isOpen: boolean; onToggle: () => void; onSelect: (id: string) => void; onOpenAll: (id: string) => void; onAgent: (conversationId?: string) => void; link: (id: string, icon: IconName, text: string, note?: string) => ReactNode }) {
  const claims = layers.claims.filter(c => c.line === node.id), files = lineFiles(layers, node.id), todos = node.section?.statements.filter(s => s.kind === 'todo') ?? [];
  const into = flows(layers).filter(f => f.to === node.id), out = flows(layers).filter(f => f.from === node.id), talks = talksOf(layers, node.id);
  const staleCount = claims.filter(c => c.trace?.files.some(f => f.later)).length;
  const kpis: Array<{ label: string; value: string; tone?: 'warn' | 'bad' }> = [
    { label: uiText("Steps"), value: String(node.steps) },
  ];
  if (files.made.length > 0) kpis.push({ label: uiText("Files made"), value: String(files.made.length) });
  if (claims.length > 0) kpis.push({ label: uiText("Claims"), value: `${claims.length}${staleCount > 0 ? ` (${staleCount} stale)` : ''}`, tone: staleCount > 0 ? 'warn' : undefined });
  kpis.push({ label: node.failed > 0 ? uiText("Issues") : uiText("Span"), value: node.failed > 0 ? uiText("{0} failed", node.failed) : daysOf(node.start, node.end), tone: node.failed > 0 ? 'bad' : undefined });
  void onSelect;
  return <section className="graph-said">
    {node.said && <p className="graph-question">{node.said}</p>}
    <div className="gi-kpi-grid" data-count={kpis.length} aria-label={uiText("Line metrics")}>
      {kpis.map(k => <div key={k.label} className={'gi-kpi' + (k.tone ? ' ' + k.tone : '')}><span>{k.label}</span><strong title={k.value}>{k.value}</strong></div>)}
    </div>
    {(node.agents?.length || todos.length > 0) && (
      <p className="graph-facts">{[node.agents?.join(', '), todos.length ? uiText("{0} of {1} to-dos done", todos.filter(t => t.done).length, todos.length) : ''].filter(Boolean).join(' · ')}</p>
    )}
    <div className="graph-actions">
      <button onClick={onToggle}><Icon name="layout" size={14} />{isOpen ? uiText("Collapse on canvas") : uiText("Expand on canvas")}</button>
      {node.steps > 0 && <button onClick={() => onOpenAll(node.id)}><Icon name="list" size={14} />{uiText("Show every step")}</button>}
      {node.conversations?.find(c => !c.startsWith('terminal:') && !c.startsWith('console:') && !c.startsWith('notebook:')) && <button onClick={() => onAgent(node.conversations!.find(c => !c.startsWith('terminal:') && !c.startsWith('console:') && !c.startsWith('notebook:')))}><Icon name="prompt" size={14} />{uiText("Conversation")}</button>}
    </div>
    {!node.section && !node.quiet && <p className="muted">{uiText("The notes have no section for this work, so nothing says what was concluded from it.")}</p>}
    {claims.length > 0 && <><h3 className="caption">{uiText("Concluded in the notes")}</h3><ul className="graph-relations lg-claims">{claims.map(c => {
      const sf = c.trace?.files.find(f => f.later);
      const staleNote = sf?.changedByStep ? (uiText("Stale · changed by") + " ") + sf.changedByStep.title : sf?.later === 'unverified' ? uiText("Evidence unavailable · verify source") : sf ? uiText("Stale · underlying file changed") : '';
      return link(c.id, sf ? 'info' : c.kind === 'finding' ? 'check' : 'updown', c.text, staleNote || grounds[c.ground] || undefined);
    })}</ul></>}
    {files.made.length > 0 && <><h3 className="caption">{uiText("Made")}</h3><ul className="graph-relations">{files.made.map(f => link(node.id + '|' + f.path, fileIcon(layers.artifacts.get(f.path)?.category ?? null), f.path, f.existing ? uiText("was here before") : undefined))}</ul></>}
    {into.length > 0 && <><h3 className="caption">{uiText("Builds on")}</h3><ul className="graph-relations">{into.map(f => link(f.from, 'workflow', lineName(layers.nodes.get(f.from)!), plural(f.paths.length, 'file')))}</ul></>}
    {out.length > 0 && <><h3 className="caption">{uiText("Built on by")}</h3><ul className="graph-relations">{out.map(f => link(f.to, 'workflow', lineName(layers.nodes.get(f.to)!), plural(f.paths.length, 'file')))}</ul></>}
    {talks.length > 1 ? <><h3 className="caption">{uiText("Conversations")}</h3><ol className="graph-relations">{talks.map(t => link(talkId(t.id), t.terminal ? 'monitor' : 'chat', t.title, dayOf(t.start) + ' · ' + plural(t.asks.length, t.terminal ? "command" : "message")))}</ol></>
      : <><h3 className="caption">{node.terminal ? uiText("Commands") : uiText("Messages")}</h3><ol className="graph-relations">{node.children.map(id => { const ask = layers.nodes.get(id)!; return link(id, 'question', ask.terminal ? clock(ask.start, true) + ' · ' + ask.title : ask.title, [plural(ask.steps, 'step'), askEnd(ask)].filter(Boolean).join(' · ')); })}</ol></>}
  </section>;
}

// One conversation of a line of work: its messages in order and the files it changed.
function TalkSaid({ talk, layers, onAgent, link, fileLink }: { talk: Talk; layers: WorkLayers; onAgent: (conversationId?: string) => void; link: (id: string, icon: IconName, text: string, note?: string) => ReactNode; fileLink: (path: string, note?: string) => ReactNode }) {
  const mine = new Set(talk.asks.map(a => a.id)), changed = new Map<string, number>();
  for (const t of layers.touches) if (t.makes && !isNotes(t.path) && ancestors(layers, t.work).some(id => mine.has(id))) changed.set(t.path, (changed.get(t.path) ?? 0) + 1);
  const kpis: Array<{ label: string; value: string; tone?: 'bad' }> = [
    { label: talk.terminal ? getLanguage().t.commands : uiText("Messages"), value: String(talk.asks.length) },
    { label: uiText("Steps"), value: String(talk.steps) },
  ];
  if (changed.size > 0) kpis.push({ label: uiText("Files changed"), value: String(changed.size) });
  kpis.push({ label: talk.failed ? uiText("Issues") : uiText("When"), value: talk.failed ? uiText("{0} failed", talk.failed) : daysOf(talk.start, talk.end), tone: talk.failed ? 'bad' : undefined });
  return <section className="graph-said">
    <div className="gi-kpi-grid" data-count={kpis.length} aria-label={uiText("Conversation metrics")}>
      {kpis.map(k => <div key={k.label} className={'gi-kpi' + (k.tone ? ' ' + k.tone : '')}><span>{k.label}</span><strong title={k.value}>{k.value}</strong></div>)}
    </div>
    {(talk.agent || talk.running) && <p className="graph-facts">{[talk.agent, talk.running ? uiText("Working now") : ''].filter(Boolean).join(' · ')}</p>}
    {!talk.terminal && <div className="graph-actions"><button onClick={() => onAgent(talk.id)}><Icon name="prompt" size={14} />{uiText("Show the conversation")}</button></div>}
    <h3 className="caption">{talk.terminal ? uiText("Commands") : uiText("Messages")}</h3><ol className="graph-relations lg-asks">{talk.asks.map(ask => link(ask.id, 'question', ask.title, [clock(ask.start), plural(ask.steps, 'step'), askEnd(ask)].filter(Boolean).join(' · ')))}</ol>
    {changed.size > 0 && <><h3 className="caption">{uiText("Files it changed")}</h3><ul className="graph-relations">{[...changed].map(([path, n]) => fileLink(path, n > 1 ? n + '×' : undefined))}</ul></>}
  </section>;
}

// One step as the record kept it: what the Agent called, with what, how it ended and what it printed.
function StepSaid({ node, turns, layers, client, snapshot, cursor, fileLink }: { node: WorkNode; turns: GraphTurn[]; layers: WorkLayers; client: BrowserClient; snapshot: WorkspaceSnapshot; cursor: number | null; fileLink: (path: string, note?: string) => ReactNode }) {
  const step = node.record!, run = node.run, touched = layers.touches.filter(t => t.work === node.id);
  // The version of a file kept right after this step, when the record kept one.
  const evidence = turns.find(t => t.conversationId + '/' + t.turn.id === node.turn)?.turn.evidence;
  const kept = step.id ? evidence?.records.filter(r => r.phase.split(':')[1] === step.id).flatMap(r => r.snapshots.map(s => ({ path: r.path, ...s }))).filter(s => cursor === null || Date.parse(s.observedAt) <= cursor) ?? [] : [];
  const output = run?.output ?? (step.output ? { text: step.output.text, lines: step.output.lines, cut: step.output.cut } : undefined);
  const terminal = step.terminal;
  const facts = [node.action === 'say' ? node.agent ?? uiText("The Agent") : terminal ? uiText("Terminal") : step.tool, terminal ? (terminal.cwd ? 'in ' + terminal.cwd + '/' : uiText("in the project folder")) : '', step.operation, node.outcome && node.outcome !== 'said' ? (run?.end ?? outcomes[node.outcome] ?? node.outcome) : '', run?.durationMs ? 'took ' + durationText(run.durationMs) : '', clock(node.end, true)].filter(Boolean).join(' · ');
  return <section className="graph-said">
    {node.said && <p className="lg-purpose">{node.said}</p>}
    {node.action === 'say' || node.action === 'error' ? <div className="graph-answer full"><AgentMarkdown text={step.text ?? ''} streaming={false} /></div>
      : run ? <pre className="graph-command" title={run.ran}>{run.command}</pre>
      : step.detail ? <pre className="graph-command">{step.detail}</pre> : null}
    <p className="graph-facts">{facts}</p>
    {run?.ran && run.ran !== run.command && <p className="graph-facts">{uiText("As run:")} <code>{run.ran}</code></p>}
    {terminal ? <><h3 className="caption">{uiText("Printed")}</h3><div className="graph-terminal-output"><TerminalOutput client={client} projectId={snapshot.project.id}
        command={{ commandId: terminal.commandId, output: step.output?.text ?? '', outputBytes: step.output?.bytes ?? 0, stored: terminal.stored, screens: terminal.screens, state: node.outcome === 'requested' ? 'running' : 'exited', problem: terminal.problem }} /></div></>
      : output && <><h3 className="caption">{output.text ? output.cut ? uiText("Printed · last {0} of {1} lines", output.text.split('\n').length, output.lines) : uiText("Printed") : uiText("Printed nothing")}</h3>{output.text && <pre className="graph-output" ref={atEnd}>{output.text}</pre>}</>}
    {touched.length > 0 && <><h3 className="caption">{uiText("Files in this step")}</h3><ul className="graph-relations lg-file-list">{[...new Set(touched.map(t => t.path))].map(path => {
      const notes = touched.filter(t => t.path === path).map(t => {
        const b = touchBasisNote(t);
        return t.verb === 'concurrent_changed' ? uiText("concurrent change") : t.verb + (b ? ' · ' + b : '');
      });
      return fileLink(path, [...new Set(notes)].join(', '));
    })}</ul></>}
    {kept.map(s => <div key={s.path + s.resource.version} className="lg-kept"><h3 className="caption">{s.path} {uiText("as kept after this step")}</h3><Snapshot client={client} projectId={snapshot.project.id} resource={s.resource} path={s.path} /></div>)}
    {node.action !== 'say' && node.action !== 'error' && !run && !step.detail && !output && !kept.length && <p className="muted">{uiText("The record keeps no more of this step than that it happened and how it ended.")}</p>}
  </section>;
}

// A statement of the notes with the record behind it: the files it names as the versions kept
// then, the steps that made them, and the step that wrote the statement.
function ClaimSaid({ claim, notesText, layers, client, snapshot, agentOf, onAgent, onSelect, fileLink, openPath, onOpenNotes }: { claim: Claim; notesText: string; layers: WorkLayers; client: BrowserClient; snapshot: WorkspaceSnapshot; agentOf: (conversationId: string) => string | undefined;
  onAgent: (conversationId?: string) => void; onSelect: (id: string) => void; fileLink: (path: string, note?: string) => ReactNode; openPath: (path: string) => void; onOpenNotes: () => void }) {
  const birthCutoff = claim.substantiveAt ?? claim.trace?.written?.at ?? Infinity;
  // Trace provenance up to the claim's substantive birth time so later overwrites don't masquerade
  // as the work that originally produced this claim; later overwrites appear under "Changed since".
  const behind = useMemo(() => support(layers, claim.paths, birthCutoff), [layers, claim, birthCutoff]);
  const steps = [...behind.work].map(id => layers.nodes.get(id)).filter((n): n is WorkNode => !!n).sort((a, b) => a.start - b.start);
  const parts = [...new Set(steps.map(s => s.level === 'step' ? s.parent! : s.id))].map(id => layers.nodes.get(id)!);
  const written = claim.trace?.written, line = layers.nodes.get(claim.line);
  const staleFiles = claim.trace?.files.filter(f => f.later) ?? [];
  const resolvedLine = useMemo(() => claim.quote && notesText ? resolveQuoteLine(notesText, claim.quote, claim.statement.line) + 1 : claim.statement.line + 1, [claim, notesText]);
  return <section className="graph-said meaning-said">
    {claim.kind === 'choice' ? <ChoiceOptions statement={claim.statement} trace={claim.trace} conversationId={line?.section?.conversationId ?? null} client={client} projectId={snapshot.project.id} onPath={openPath} onSent={id => onAgent(id)} />
      : <p className="meaning-statement">{claim.text}</p>}
    {staleFiles.length > 0 && <div className="claim-stale-box" role="status">
      <div className="claim-stale-head"><Icon name="info" size={14} stroke={2} /><strong>{staleFiles.some(f => f.later === 'unverified') ? uiText("Underlying evidence needs verification") : uiText("Underlying files changed since this was written")}</strong></div>
      <ul className="claim-stale-list">{staleFiles.map(sf => <li key={sf.path}>
        <span className="claim-stale-file"><code>{sf.path}</code><span>{sf.later === 'unverified' ? uiText("missing or unverified") : sf.later === 'kept' ? uiText("newer snapshot kept") : uiText("modified on disk")}</span></span>
        {sf.changedByStep && <button type="button" className="claim-stale-jump" onClick={() => onSelect(sf.changedByStep!.stepId)}>
          <Icon name="run" size={13} /><span>{uiText("Changed by:")} {sf.changedByStep.title}</span><Icon name="chevron" size={12} />
        </button>}
      </li>)}</ul>
    </div>}
    <div className="meaning-trace meaning-rests">
      <h3 className="caption">{uiText("Rests on")}</h3>
      {claim.paths.length ? <ul className="graph-relations lg-file-list">{claim.paths.map(path => { const f = claim.trace?.files.find(x => x.path === path); return fileLink(path, f ? (f.kept ? (uiText("Traced version ·") + " ") + clock(f.kept.at) : uiText("No version traced to this note")) + (f.changedByStep ? (" " + uiText("· changed since by") + " ") + f.changedByStep.title : f.later === 'unverified' ? (" " + uiText("· missing or unverified")) : f.later === 'kept' ? (" " + uiText("· newer version kept since")) : f.later === 'written' ? (" " + uiText("· written again since")) : '') : undefined); })}</ul>
        : <p className="graph-facts">{uiText("It names no file, so nothing in the record can be tied to it.")}</p>}
    </div>
    {claim.paths.length > 0 && <div className="meaning-trace">
      <h3 className="caption">{uiText("The recorded work behind it")}</h3>
      {steps.length ? <><p className="graph-facts">{plural(steps.length, 'recorded step')} {uiText("in")} {plural(parts.length, 'activity', 'activities')} {uiText("made")} {behind.paths.size === 1 ? uiText("this file") : uiText("these files and what they were made from")}{uiText(". The record says these steps made the files, not that the statement follows from them.")}</p>
        <ol className="graph-relations">{parts.map(p => <li key={p.id}><button className="graph-link" onClick={() => onSelect(p.id)}><Icon name={workIcon(p)} size={14} /><span>{p.title}</span></button><small>{plural(steps.filter(s => s.parent === p.id || s.id === p.id).length, 'step')}</small></li>)}</ol></>
        : <p className="graph-facts">{uiText("No recorded step made")} {claim.paths.length === 1 ? uiText("this file") : uiText("these files")}.</p>}
      {behind.open.filter(p => !claim.paths.includes(p) || steps.length > 0).length > 0 && <p className="graph-facts">{uiText("Upstream source files (not created in this record):")} {behind.open.map(p => p.split('/').at(-1)).join(', ')}.</p>}
    </div>}
    <div className="meaning-trace">
      <h3 className="caption">{uiText("Where the statement comes from")}</h3>
      <p className="graph-facts">{written ? <>{uiText("Written by")} {agentOf(written.conversationId) ?? uiText("the Agent")} {uiText("at")} {clock(written.at, true)}{uiText(", first in version")} {written.version} {uiText("of")} {written.of} {uiText("of the notes that the Agent's record kept (line")} {resolvedLine}).</>
        : claim.substantiveAt ? <>{uiText("Anchored in project-notes.md (line")} {resolvedLine}{uiText("), substantive content tracked since")} {dayOf(claim.substantiveAt)} {clock(claim.substantiveAt)}.</>
        : <>{uiText("In project-notes.md (line")} {resolvedLine}{uiText("). No version of the notes that the Agent's record kept holds this.")}</>}</p>
      <div className="graph-actions"><button onClick={onOpenNotes}><Icon name="document" size={15} />{uiText("Open project notes (line")} {resolvedLine})</button>{claim.written && <button onClick={() => onSelect(claim.written!)}><Icon name="graph" size={15} />{uiText("Show the step that wrote it")}</button>}
        {!claim.written && line?.section?.conversationId && <button onClick={() => onAgent(line.section!.conversationId!)}><Icon name="prompt" size={15} />{uiText("Show the conversation")}</button>}</div>
    </div>
  </section>;
}

// A file: what it holds, the version kept, what happened to it step by step, and what rests on it.
function FileSaid({ path, line, layers, process, node, holds, client, snapshot, cursor, placing, onOpen, onSelect, onReview }: { path: string; line?: WorkNode; layers: WorkLayers; process: Graph; node?: GraphNode; holds?: Holds; client: BrowserClient; snapshot: WorkspaceSnapshot; cursor: number | null; placing: boolean;
  onOpen: () => void; onSelect: (id: string) => void; onReview: (id: string) => void }) {
  void process;
  const shown = node && cursor !== null && (node.capturedAt ?? 0) > cursor ? undefined : node;
  // A review is bound to one kept version of the file; every kept version's reviews are listed.
  const keptVersions = shown?.versions?.map(v => v.resource) ?? (shown?.resource ? [shown.resource] : []), isKept = (r: any) => !!r && keptVersions.some(v => v.id === r.id && v.version === r.version);
  const related = snapshot.annotations.filter((t: any) => isKept(t.anchor?.resource) || t.messages?.some((m: any) => m.resources?.some(isKept)));
  const touches = layers.touches.filter(t => t.path === path), claims = layers.claims.filter(c => c.paths.includes(path));
  const lineOf = (work: string) => ancestors(layers, work).find(id => layers.nodes.get(id)!.level === 'line');
  const versionCount = shown?.versions?.length ?? (shown?.resource ? 1 : 0);
  const bytes = shown?.bytes !== undefined ? shown.bytes : node?.bytes;
  const firstBytes = shown?.versions && shown.versions.length > 1 ? shown.versions[0]?.bytes : undefined;
  const lastBytes = shown?.versions && shown.versions.length > 1 ? shown.versions.at(-1)?.bytes : undefined;
  const sizeDelta = byteDeltaText(firstBytes, lastBytes);
  const actionSummary = touches.length > 0 ? summarizeTouches(touches) : '';
  const kpis: Array<{ label: string; value: string; wide?: boolean }> = [];
  if (versionCount > 0) kpis.push({ label: versionCount > 1 ? uiText("Snapshots") : uiText("Snapshot"), value: `v${versionCount}` });
  if (bytes !== undefined) kpis.push({ label: uiText("Size"), value: sizeDelta ? `${size(bytes)} (${sizeDelta})` : size(bytes) });
  if (actionSummary) kpis.push({ label: uiText("Actions"), value: actionSummary, wide: actionSummary.length > 18 });
  if (claims.length > 0) kpis.push({ label: uiText("Claims"), value: String(claims.length) });
  return <>
    {holds?.text && <p className="meaning-statement">{holds.text}</p>}
    {kpis.length > 0 && <div className="gi-kpi-grid" data-count={kpis.length} aria-label={uiText("File metrics")}>
      {kpis.map(k => <div key={k.label} className={'gi-kpi' + (k.wide ? ' wide' : '')}><span>{k.label}</span><strong title={k.value}>{k.value}</strong></div>)}
    </div>}
    <p className="graph-facts">{shown?.resource ? (shown.versions ? uiText("Newest of {0} snapshots · ", shown.versions.length) : uiText("Snapshot ")) + new Date(shown.capturedAt!).toLocaleString(uiLocale(), { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : node ? node.gap ?? uiText("Rho did not capture a snapshot of this file.") : uiText("Named in project-notes.md; no recorded step read or modified it.")}</p>
    {shown?.resource && <div className="gi-preview-card"><Snapshot client={client} projectId={snapshot.project.id} resource={shown.resource} path={path} /></div>}
    <div className="graph-actions">
      {node?.exists && <button className="primary" disabled={placing} onClick={onOpen}><Icon name="layout" size={14} />{placing ? uiText("Opening…") : uiText("Open current file in workspace")}</button>}
      {related.length > 0 && <button onClick={() => onReview(String(related[0].annotationId))}><Icon name="sticky" size={14} />{uiText("Review (")}{related.length})</button>}
    </div>
    {related.slice(1).map((t: any) => <button key={t.annotationId} onClick={() => onReview(t.annotationId)}>{uiText("Review:")} {t.messages[0].draft.text.slice(0, 70)}</button>)}
    {node && !node.exists && <p className="muted">{uiText("This file was not in the project folders when they were last read. It may have been moved or removed.")}</p>}
    {claims.length > 0 && <section><h3 className="caption">{uiText("Concluded from it")}</h3><ul className="graph-relations lg-claims">{claims.map(c => <li key={c.id}><button className="graph-link" onClick={() => onSelect(c.id)}><Icon name={c.kind === 'finding' ? 'check' : 'updown'} size={14} /><span>{c.text}</span></button></li>)}</ul></section>}
    {touches.length > 0 && <section><h3 className="caption">{uiText("What happened to it")}</h3><ol className="graph-history">{touches.map((t, i) => { const w = layers.nodes.get(t.work), other = lineOf(t.work), basisNote = touchBasisNote(t); return <li key={i} className={t.verb === 'concurrent_changed' ? 'concurrent' : undefined}><time>{clock(t.at)}</time><span>{t.verb === 'concurrent_changed' ? uiText("concurrent change") : t.verb}{basisNote ? ' · ' + basisNote : ''}{other && line && other !== line.id ? (" " + uiText("· in") + " ") + layers.nodes.get(other)!.title : ''}</span>{w && <button className="graph-link" onClick={() => onSelect(w.id)}>{w.title}</button>}</li>; })}</ol></section>}
  </>;
}

export function ObservationWarning({ issues }: { issues: string[] }) {
  if (!issues.length) return null;
  const messages = [...new Set(issues)];
  return <div className="graph-coverage" role="status">
    <strong>{uiText("Partial work history.")} </strong>{messages[0]}
    {messages.length > 1 && <details><summary>{uiText("Other observation limits")}</summary>
      {messages.slice(1).map(text => <div key={text}>{text}</div>)}</details>}
  </div>;
}
