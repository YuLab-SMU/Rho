import { uiText } from './i18n/messages.js';
import { refreshKey, operationEvents } from '../src/observation.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { terminalName } from './terminal-turns.js';
import { CommandLine, CommandRecord, TerminalCommandRecord, useCommandLine, useCommands, useTerminalCommands, type ConsoleCommand, type TerminalCommand } from '@rho-workspace/plugin-console/ui';
import { buildWorkGraph, consoleRun, type GraphNode, type WorkGraph } from '../src/work-graph.js';
import { briefOf, durationText, inProject, several } from '../src/conversation-presentation.js';
import { executionWord, type RunFacts } from '../src/execution-facts.js';
import { useTurns } from './work-turns.js';
import { useRuns } from './executions.js';
import { kindOf, type ProjectFiles } from './sources.js';
import { day, pathIcon } from './agent-work.js';
import { projectName } from './home.js';
import { Icon } from './icons.js';
import { RunView } from './shell/facts.js';
import { useProcess } from './process-context.js';
import './console.css';

// Every command run in the project, in one place: what the Agent ran in each message, from its
// own reports, the commands the person ran here, the commands typed in the project's terminals by
// the person or an Agent, each named, and the runs Rho managed. A message's commands
// read in the order they ran, each led by the Agent's own words on what it was for when it gave
// them, with how it ended when that was not a clean exit, how long it took, the files that
// changed on disk while it ran (seen, not claimed) and what it printed. Commands in a row that
// changed no file fold into one line. The record keeps each file's last change, so a command
// that wrote a file changed again later shows none of its own.
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const clean = (node: GraphNode) => node.outcome === 'returned' && (!node.end || /^exit 0\b/i.test(node.end));
// A command that returned without an exit code is not a problem; one that failed or exited non-zero is.
const troubled = (node: GraphNode) => node.outcome === 'failed' || node.outcome === 'rejected' || node.outcome === 'unknown' || /^exit [1-9]/i.test(node.end ?? '');
// Earlier records kept only a command's first line; a here-document without its body cannot run again.
const whole = (command: string) => !/<<-?\s*['"]?\w+['"]?\s*$/.test(command.trim());
function commandPlaceholder(paths: Iterable<string>): string {
  let firstR: string | null = null;
  let firstPy: string | null = null;
  for (const raw of paths) {
    if (!firstR && /\.[rR]$/.test(raw)) firstR = raw;
    if (!firstPy && /\.py$/i.test(raw)) firstPy = raw;
    if (firstR && firstPy) break;
  }
  if (firstR && !firstPy) return 'Rscript ' + firstR;
  if (firstPy && !firstR) return 'python3 ' + firstPy;
  if (firstR) return 'Rscript ' + firstR;
  return 'python3 analysis.py';
}
function QuietRun({ runs, root, onPath, onRunAgain }: { runs: GraphNode[]; root: string; onPath: (path: string) => void; onRunAgain?: (command: string, from: string) => void }) {
  const named = runs.flatMap(run => run.tool ? [run.tool] : run.purpose ? [run.purpose] : briefOf(inProject(run.command!, root)).split(' → ')).filter((word, i, all) => all.indexOf(word) === i);
  const took = runs.reduce((sum, run) => sum + (run.durationMs ?? 0), 0);
  return <li className="console-command console-quiet-row"><details>
    <summary>
      <span className="console-time">{clock(runs[0]!.at)}</span>
      <span className="console-what"><span className="console-purpose">{named.join(' · ')}</span></span>
      <span className="console-end">{runs.length} {uiText("commands")}{took ? ' · ' + durationText(took) : ''}</span>
    </summary>
    <ol className="console-list">{runs.map(run => <Command key={run.id} node={run} changed={[]} root={root} onPath={onPath} onRunAgain={onRunAgain} />)}</ol>
  </details></li>;
}
type Item = { at: number; key: string; agent?: GraphNode; changed?: GraphNode[]; quiet?: GraphNode[]; mine?: ConsoleCommand; typed?: TerminalCommand };
// Who typed a terminal command: the person at this machine is You; an Agent goes by its name.
const typist = terminalName;
// What changed on disk between a command's start and end: seen, not claimed. A change within one
// command's start and end is that command's alone; one within a second around its start or end
// (a clock's or a file system's rounding) is its when no other command ran then.
type Ran = { startedAt: string; endedAt: string | null };
function heldBy(all: Ran[], r: Ran, at: number) {
  const within = (x: Ran, slack: number) => at >= Date.parse(x.startedAt) - slack && at <= (x.endedAt ? Date.parse(x.endedAt) : Date.now()) + slack;
  return within(r, 0) || (within(r, 1000) && !all.some(o => o !== r && within(o, 0)));
}
// A message's commands in the order they ran; those in a row that changed no file and ended
// cleanly go together.
function commandItems(graph: WorkGraph, runs: GraphNode[]): Item[] {
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const out: Item[] = [];
  for (const run of runs.filter(consoleRun).sort((a, b) => a.at - b.at)) {
    const changed = graph.edges.filter(e => e.from === run.id && e.label === 'changed while it ran').map(e => byId.get(e.to)).filter((n): n is GraphNode => !!n && !!n.category);
    if (!changed.length && run.outcome !== 'requested' && clean(run) && (!run.purpose || run.output)) {
      const last = out.at(-1);
      if (last?.quiet) { last.quiet.push(run); continue; }
      out.push({ at: run.at, key: 'quiet-' + run.id, quiet: [run] });
    } else out.push({ at: run.at, key: run.id, agent: run, changed });
  }
  return out;
}
function ItemRow({ item, root, onPath, onRunAgain }: { item: Item; root: string; onPath: (path: string) => void; onRunAgain?: (command: string, from: string) => void }) {
  if (item.quiet && item.quiet.length > 1) return <QuietRun runs={item.quiet} root={root} onPath={onPath} onRunAgain={onRunAgain} />;
  const run = item.quiet?.[0] ?? item.agent!;
  return <Command node={run} changed={item.changed ?? []} root={root} onPath={onPath} open={run.outcome === 'requested'} onRunAgain={onRunAgain} />;
}
function Changed({ files, onPath }: { files: Array<{ path: string; name: string }>; onPath: (path: string) => void }) {
  const flow = useProcess()?.flow;
  if (!files.length) return null;
  // Only collapse a whole stack when every member changed during this
  // command. A subset still lists the specific paths observed here.
  const links = new Map(files.map(file => [file.path, file.name]));
  if (flow && files.length > 1) for (const row of flow.rows) {
    if (row.files.length < 2 || !row.file || !row.files.every(f => links.has(f.path))) continue;
    for (const file of row.files) if (file !== row.file) links.delete(file.path);
    links.set(row.file.path, row.files.length + ' ' + row.suffix.toUpperCase() + ' files');
  }
  return <div className="console-changed"><span>{uiText("Changed while it ran")}</span>
    {[...links].map(([path, name]) => <button key={path} className="work-file" title={path} aria-label={flow && name !== path.split('/').at(-1) ? (uiText("Show") + " ") + name : undefined}
      onClick={() => onPath(path)}><Icon name={pathIcon(path)} size={13} stroke={1.7} /><span>{name}</span></button>)}
  </div>;
}

function Command({ node, changed, root, onPath, open, onRunAgain }: { node: GraphNode; changed: GraphNode[]; root: string; onPath: (path: string) => void; open?: boolean; onRunAgain?: (command: string, from: string) => void }) {
  const command = node.ran ?? node.command!, shown = node.tool ? node.tool + (" " + uiText("· Command text unavailable")) : inProject(node.command!, root);
  const running = node.outcome === 'requested', problem = troubled(node);
  // A clean exit is the usual ending and goes unsaid; anything else is said.
  const ending = running ? uiText("Running") : node.outcome === 'rejected' ? uiText("Refused") : node.outcome === 'unknown' ? uiText("Outcome unknown") : problem ? node.end ?? uiText("Failed") : null;
  const took = node.durationMs ? durationText(node.durationMs) : '';
  const again = onRunAgain && !node.tool && !running && (whole(command)
    ? <button className="text-button console-again" onClick={() => onRunAgain(command, (uiText("the Agent's command at") + " ") + clock(node.at))}>{uiText("Edit command")}</button>
    : <span className="console-note">{uiText("Only its first line was recorded, so it cannot run again from here.")}</span>);
  return <li className={'console-command' + (changed.length ? ' made' : '') + (problem ? ' problem' : '')}>
    <details open={open}>
      <summary>
        <span className="console-time">{clock(node.at)}</span>
        <span className="console-what" title={command}>
          {node.purpose ? <><span className="console-purpose">{node.purpose}</span><code>{shown}</code></>
            : several(shown) ? <><code className="alone">{briefOf(shown)}</code><code>{shown}</code></> : <code className="alone">{shown}</code>}
        </span>
        <span className={'console-end' + (running ? ' running' : problem ? ' problem' : '')}>{[ending, took].filter(Boolean).join(' · ')}<Icon name="chevron" size={12}/></span>
      </summary>
      <div className="console-detail">
        {!node.tool && <pre className="console-ran">{command}</pre>}
        {node.output?.text ? <pre className="console-output" ref={e => { if (e && running) e.scrollTop = e.scrollHeight; }}>{node.output.text}{node.output.cut ? '\n…' : ''}</pre> : running ? <p className="console-note">{uiText("Running…")}</p> : null}
        {again && <div className="console-actions">{again}</div>}
      </div>
    </details>
    <Changed files={changed.map(file => ({ path: file.path!, name: file.title }))} onPath={onPath} />
  </li>;
}

function Message({ graph, turn, root, onPath, onConversation, focused, onRunAgain }: { graph: WorkGraph; turn: WorkGraph['turns'][number]; root: string; onPath: (path: string) => void; onConversation: (id: string) => void; focused: boolean; onRunAgain?: (command: string, from: string) => void }) {
  const question = graph.nodes.find(n => n.id === 'q:' + turn.id);
  const runs = graph.nodes.filter(n => consoleRun(n) && n.turn === turn.id);
  const items = commandItems(graph, runs);
  const changed = new Set(items.flatMap(item => (item.changed ?? []).map(file => file.path)));
  const failed = runs.filter(troubled).length;
  const section = useRef<HTMLElement>(null);
  useEffect(() => { if (focused) section.current?.scrollIntoView({ block: 'start' }); }, [focused]);
  if (!runs.length) return null;
  return <section ref={section} className={'console-message' + (focused ? ' focused' : '')} aria-label={question?.title ?? uiText("A message")}>
    <header>
      <button className="text-button console-ask" title={question?.text} onClick={() => onConversation(turn.conversationId)}>{question?.title ?? uiText("A message")}</button>
      <small>{turn.agent} · {day(new Date(turn.start).toISOString())} · {runs.length} {runs.length === 1 ? uiText("command") : uiText("commands")}{changed.size ? (" " + uiText("· {0} {1} changed", changed.size, changed.size === 1 ? uiText("file") : uiText("files"))) : ''}{failed ? (" " + uiText("· {0} did not end cleanly", failed)) : ''}{turn.running ? (" " + uiText("· working")) : ''}</small>
    </header>
    <ol className="console-list">{items.map(item => <ItemRow key={item.key} item={item} root={root} onPath={onPath} onRunAgain={onRunAgain} />)}</ol>
  </section>;
}

export function ConsolePage({ client, snapshot, files, focusTurn, onPath, onConversation, children }: {
  client: BrowserClient; snapshot: WorkspaceSnapshot; files: ProjectFiles; focusTurn?: string | null;
  onPath: (path: string) => void; onConversation: (id: string) => void; children?: React.ReactNode;
}) {
  const projectId = snapshot.project.id;
  const { turns, loading, problem, omitted } = useTurns(client, snapshot);
  const graph = useMemo(() => buildWorkGraph({ turns, files: files.files.map(f => ({ path: f.path, bytes: f.bytes, modifiedAt: f.modifiedAt, category: f.category })), project: snapshot.project, kindOf, now: Date.now() }), [turns, files.files, snapshot.project]);
  const { runs, problem: runsProblem, readAgain } = useRuns(client, projectId, refreshKey(snapshot, ...operationEvents));
  // The person's commands and their line come from the Console plugin.
  const { commands: mine, off, problem: mineProblem, read } = useCommands(client, projectId, refreshKey(snapshot, 'console.changed'));
  const line = useCommandLine(client, projectId, { onRan: () => void read(), center: true });
  const { commands: typed, problem: typedProblem } = useTerminalCommands(client, projectId, refreshKey(snapshot, 'console.changed'));
  const who = typist(snapshot);
  const [inspecting, setInspecting] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (inspecting && !dialog.current?.open) dialog.current?.showModal(); }, [inspecting]);
  // A finished command may have changed files; read the folders again so its changes show.
  const finished = [...mine ?? [], ...typed ?? []].filter(r => r.state !== 'running').length;
  useEffect(() => { if (mine || typed) files.refresh(); }, [finished]);
  // What changed on disk between a command's start and end: seen, not claimed.
  const changedDuring = (r: Ran) => files.files.filter(f => f.category && f.modifiedAt && heldBy([...mine ?? [], ...typed ?? []], r, Date.parse(f.modifiedAt))).slice(0, 8);
  const messages = [...graph.turns].sort((a, b) => b.start - a.start).filter(t => graph.nodes.some(n => consoleRun(n) && n.turn === t.id));
  // One story, newest first: each message's commands, and the commands the person ran and the
  // commands typed in the terminals between them.
  type Block = { kind: 'message'; at: number; turn: WorkGraph['turns'][number] } | { kind: 'mine'; at: number; records: ConsoleCommand[] } | { kind: 'terminal'; at: number; typed: TerminalCommand[] };
  const blocks: Block[] = [];
  for (const item of [...messages.map(turn => ({ at: turn.start, turn })), ...(mine ?? []).map(record => ({ at: Date.parse(record.startedAt), record })), ...(typed ?? []).map(command => ({ at: Date.parse(command.startedAt), command }))].sort((a, b) => b.at - a.at)) {
    const last = blocks.at(-1);
    if ('turn' in item) blocks.push({ kind: 'message', at: item.at, turn: item.turn });
    else if ('record' in item) { if (last?.kind === 'mine') last.records.push(item.record); else blocks.push({ kind: 'mine', at: item.at, records: [item.record] }); }
    else if (last?.kind === 'terminal') last.typed.push(item.command); else blocks.push({ kind: 'terminal', at: item.at, typed: [item.command] });
  }
  const managed = [...(runs ?? [])].sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt));
  const nothing = !loading && !problem && !runsProblem && !mineProblem && !typedProblem && !blocks.length && !managed.length;
  return <div className="console-page">
    {children}
    {!off && <CommandLine folder={projectName(snapshot.project)} line={line} placeholder={commandPlaceholder(files.files.map(f => f.path))} />}
    {off && <p className="console-note">{uiText("Running commands here needs the Console plugin, which is off for this project.")}</p>}
    {mineProblem && !off && <p className="inline-error" role="alert">{mineProblem}</p>}
    {typedProblem && <p className="inline-error" role="alert">{typedProblem}</p>}
    {problem && <p className="inline-error" role="alert">{problem}</p>}
    {loading && <p className="muted" role="status">{uiText("Reading the conversations…")}</p>}
    {nothing && <div className="empty-state compact"><p>{uiText("No shell commands recorded. R and Python cells run through the shared sessions are kept in Notebook.")}</p></div>}
    {blocks.map(block => block.kind === 'message'
      ? <Message key={block.turn.id} graph={graph} turn={block.turn} root={snapshot.project.root} onPath={onPath} onConversation={onConversation} focused={focusTurn === block.turn.id} onRunAgain={off ? undefined : line.prepare} />
      : block.kind === 'terminal' ? <section key={block.typed[0]!.commandId} className="console-message terminal" aria-label={uiText("In the terminal")}>
          <header><strong>{uiText("In the terminal")}</strong><small>{day(block.typed.at(-1)!.startedAt)} · {block.typed.length} {block.typed.length === 1 ? uiText("command") : uiText("commands")}{typedBy(block.typed, who)}{block.typed.some(c => c.state === 'running') ? (" " + uiText("· running")) : ''}</small></header>
          <ol className="console-list">{block.typed.map(command => <Typed key={command.commandId} command={command} who={who} changed={changedDuring(command)} onPath={onPath} client={client} projectId={projectId} />)}</ol>
        </section>
      : <section key={block.records[0]!.commandId} className="console-message mine" aria-label={uiText("Your commands")}>
          <header><strong>{uiText("You ran")}</strong><small>{day(block.records.at(-1)!.startedAt)} · {block.records.length} {block.records.length === 1 ? uiText("command") : uiText("commands")}{block.records.some(r => r.state === 'running') ? (" " + uiText("· running")) : ''}</small></header>
          <ol className="console-list">{block.records.map(record => <Mine key={record.commandId} record={record} client={client} projectId={projectId} changed={changedDuring(record)} onPath={onPath} line={line} />)}</ol>
        </section>)}
    {omitted > 0 && <p className="console-note">{omitted} {uiText("earlier")} {omitted === 1 ? uiText("message is") : uiText("messages are")} {uiText("not read here.")}</p>}
    {(managed.length > 0 || runsProblem) && <section className="console-message" aria-label={uiText("Managed runs")}>
      <header><strong>{uiText("Managed runs")}</strong><small>{uiText("Runs Rho submitted to Core, with their retained request and output")}</small></header>
      {runsProblem && <p className="inline-error" role="alert">{runsProblem}</p>}
      <ol className="console-list">{managed.map((run: RunFacts) => <li key={run.operationId} className="console-command made">
        <button className="console-managed" onClick={() => setInspecting(run.operationId)}>
          <span className="console-time">{new Date(run.acceptedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}</span>
          <code>{run.script ?? run.action}</code>
          <span className={'console-end ' + run.execution}>{executionWord(run.execution)} · {run.operationId}</span>
        </button>
      </li>)}</ol>
    </section>}
    {inspecting && <dialog ref={dialog} className="run-dialog" aria-label={inspecting} onClose={() => setInspecting(null)} onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <button className="icon-button run-dialog-close" aria-label={uiText("Close")} onClick={() => dialog.current?.close()}><Icon name="close" size={18} /></button>
      <RunView key={inspecting} snapshot={snapshot} client={client} operationId={inspecting} runs={runs} readRuns={readAgain} onOpenRun={setInspecting} opener={() => null} />
    </dialog>}
  </div>;
}

// One conversation's commands in its Studio, read as a terminal reads: oldest first, the newest
// at the bottom and open while it runs, the person's own commands where they ran, and a line to
// run one. Commands with no recorded file change fold where they happened. During a replay it
// shows what had run by then, and the line to run waits for now.
// Who typed a block's terminal commands, when more than the person did.
function typedBy(commands: TerminalCommand[], who: (principal: string) => string) {
  const names = [...new Set(commands.flatMap(c => c.by))].map(who).filter((name, i, all) => all.indexOf(name) === i);
  return names.length === 1 && names[0] === 'You' ? '' : ' · ' + (names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : 'by ' + names[0]);
}
// A command typed in a terminal, from the Console plugin, with the files that changed while it ran.
function Typed({ command, who, changed, onPath, client, projectId }: { command: TerminalCommand; who: (principal: string) => string; changed: Array<{ path: string; name: string }>; onPath: (path: string) => void; client: BrowserClient; projectId: string }) {
  return <TerminalCommandRecord command={command} who={who} made={changed.length > 0} after={<Changed files={changed} onPath={onPath} />} client={client} projectId={projectId} />;
}
// A command the person ran, from the Console plugin, with the files that changed while it ran.
function Mine({ record, client, projectId, changed, onPath, line }: { record: ConsoleCommand; client: BrowserClient; projectId: string; changed: Array<{ path: string; name: string }>; onPath: (path: string) => void; line: ReturnType<typeof useCommandLine> }) {
  return <CommandRecord record={record} client={client} projectId={projectId} made={changed.length > 0} after={<Changed files={changed} onPath={onPath} />} onEdit={r => line.prepare(r.command, (uiText("your command at") + " ") + clock(Date.parse(r.startedAt)))} onRunAgain={r => void line.start(r.command, true)} onStop={r => void line.stop(r)} />;
}
export function CommandPane({ client, snapshot }: { client: BrowserClient; snapshot: WorkspaceSnapshot }) {
  const process = useProcess();
  const projectId = snapshot.project.id;
  const { commands: mine, off, problem, read } = useCommands(client, projectId, refreshKey(snapshot, 'console.changed'));
  const { commands: typed } = useTerminalCommands(client, projectId, refreshKey(snapshot, 'console.changed'));
  const who = typist(snapshot);
  const list = useRef<HTMLOListElement>(null), atEnd = useRef(true);
  const line = useCommandLine(client, projectId, { onRan: () => { atEnd.current = true; void read(); } });
  const graph = process?.graph, at = process?.at ?? null;
  const { from = -Infinity, to = Infinity, newest = false } = process?.flow ?? {};
  const items = useMemo(() => {
    if (!graph || !process) return [];
    const turns = graph.turns.filter(t => t.conversationId === process.conversationId);
    const since = Math.min(...turns.map(t => t.start));
    const out = commandItems(graph, graph.nodes.filter(n => n.kind === 'run' && n.at >= from && n.at <= to && turns.some(t => t.id === n.turn)));
    for (const record of mine ?? []) {
      const started = Date.parse(record.startedAt);
      if (started >= since && (at === null || started <= at)) out.push({ at: started, key: record.commandId, mine: record });
    }
    for (const command of typed ?? []) {
      const started = Date.parse(command.startedAt);
      if (started >= since && (at === null || started <= at)) out.push({ at: started, key: command.commandId, typed: command });
    }
    const ordered = out.filter(item => item.at >= from && item.at <= to).sort((a, b) => a.at - b.at);
    if (newest) for (const item of ordered) item.quiet?.reverse();
    return newest ? ordered.reverse() : ordered;
  }, [graph, mine, typed, at, process?.conversationId, from, to, newest]);
  const startAtTop = newest || (!!process?.flow && !process.flow.working);
  useEffect(() => { atEnd.current = true; }, [newest, from, to]);
  useEffect(() => { const element = list.current; if (element && atEnd.current) element.scrollTop = startAtTop ? 0 : element.scrollHeight; }, [items, startAtTop]);
  const finished = (mine ?? []).filter(r => r.state !== 'running').length;
  useEffect(() => { if (mine) void read(); }, [finished]);
  const showPath = (path: string) => process?.showPath(path);
  const changedDuring = (r: Ran) => (process?.files ?? []).filter(f => f.versions.some(v => heldBy([...mine ?? [], ...typed ?? []], r, v.at))).map(f => ({ path: f.path, name: f.title }));
  if (!process) return <p className="console-note">{uiText("Commands show in a conversation's Studio.")}</p>;
  return <div className="command-pane">
    <ol ref={list} className="console-list command-pane-list" onScroll={event => { const e = event.currentTarget; atEnd.current = startAtTop ? e.scrollTop < 24 : e.scrollHeight - e.scrollTop - e.clientHeight < 24; }}>
      {!items.length && <li className="console-note">{uiText("No commands yet. The commands the Agent runs in this conversation appear here, and you can run your own below.")}</li>}
      {items.map(item => item.typed ? <Typed key={item.key} command={item.typed} who={who} changed={changedDuring(item.typed)} onPath={showPath} client={client} projectId={projectId} />
        : !item.mine ? <ItemRow key={item.key} item={item} root={snapshot.project.root} onPath={showPath} onRunAgain={at === null && !off ? line.prepare : undefined} />
        : <Mine key={item.key} record={item.mine!} client={client} projectId={projectId} changed={changedDuring(item.mine!)} onPath={showPath} line={line} />)}
    </ol>
    {at !== null ? <p className="console-note command-pane-replay">{uiText("Replaying · commands run from here use the project as it is now.")}</p>
      : off ? <p className="console-note">{uiText("Running commands here needs the Console plugin, which is off for this project.")}</p>
      : <CommandLine folder={projectName(snapshot.project)} line={line} problem={problem} placeholder={commandPlaceholder((process?.files ?? []).map(f => f.path))} />}
  </div>;
}
