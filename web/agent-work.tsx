import { uiLocale, uiText } from './i18n/messages.js';
import { readWindow, reconcile } from '../src/conversation-window.js';
import { useConversationDelta } from './use-conversation-delta.js';
import { useEffect, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { replyText, agentTurnLimit, conversationBlocks, type Activity } from '../src/conversation-presentation.js';
import { leadAnswerExcerpt } from '../src/answer-board.js';
import { commandFiles, projectPath } from './agent-now.js';
import { kindOf } from './sources.js';
import { AgentMarkdown } from './markdown.js';
import { Icon, type IconName } from './icons.js';
import { modelSetting, valueName } from './agent-settings.js';

// What the Agent did in this project, one conversation at a time: what the person asked,
// the files it changed and looked at, the commands it ran and what it answered. These are
// the Agent's own reports from the conversation record; a file is shown as it is now.
type Read = RhoOutput<'conversation.read'>;
type Turn = Read['turns'][number];
type Summary = NonNullable<WorkspaceSnapshot['conversations']>[number];
// An open conversation shows this many of its latest messages.
export const workLimits = { turns: 4 };

const clock = (iso: string) => new Date(iso).toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function day(iso: string) {
  const at = new Date(iso), today = new Date(), yesterday = new Date(); yesterday.setDate(today.getDate() - 1);
  return at.toDateString() === today.toDateString() ? (uiText("Today") + " ") + clock(iso) : at.toDateString() === yesterday.toDateString() ? (uiText("Yesterday") + " ") + clock(iso) : at.toLocaleDateString(uiLocale(), { month: 'short', day: 'numeric' }) + ' ' + clock(iso);
}
export const took = (from?: string | null, to?: string | null) => {
  if (!from || !to) return '';
  const ms = Date.parse(to) - Date.parse(from);
  return !(ms >= 0) ? '' : ms < 60000 ? Math.max(1, Math.round(ms / 1000)) + ' s' : Math.round(ms / 60000) + ' min';
};
const ended: Record<string, string> = { get completed() { return uiText("Answered"); }, get failed() { return uiText("Failed"); }, get stopped() { return uiText("Stopped"); }, get running() { return uiText("Answering now"); }, get unknown() { return uiText("Outcome unknown"); } };
export function pathIcon(path: string): IconName {
  const kind = kindOf(path);
  return kind === 'figures' ? 'image' : kind === 'code' ? 'code' : kind === 'notes' ? 'document' : kind === 'data' || kind === 'results' ? 'table' : 'file';
}

interface FileUse { path: string; wrote: number; edited: number; read: number }
interface Command { key: string; text: string; outcome: Activity['outcome'] }
// One message's work from its tool steps. Paths outside the project are counted, not named.
function work(turn: Turn, root: string, project: WorkspaceSnapshot['project'], exists: (path: string) => boolean) {
  const blocks = conversationBlocks(turn, null, root);
  const files = new Map<string, FileUse>(), commands: Command[] = [];
  let outside = 0;
  for (const block of blocks) if (block.kind === 'activity') for (const activity of block.activities) {
    if (activity.step.detailCut) continue;
    if (activity.action === 'execute') { commands.push({ key: activity.key, text: activity.step.detail ?? activity.target ?? uiText("a command"), outcome: activity.outcome }); continue; }
    if (activity.action !== 'read' && activity.action !== 'edit' && activity.action !== 'write') continue;
    if (activity.outcome === 'rejected') continue;
    const path = projectPath(activity.location ?? activity.step.detail ?? '', project);
    if (!path) { outside++; continue; }
    const use = files.get(path) ?? { path, wrote: 0, edited: 0, read: 0 };
    if (activity.action === 'write') use.wrote++; else if (activity.action === 'edit') use.edited++; else use.read++;
    files.set(path, use);
  }
  // A command names the script it ran; that file is part of the work even if no step read it.
  // Only names found in the project folders count: `Solar.R` in an R call is a column, not a file.
  for (const command of commands) for (const path of commandFiles(command.text, project)) if (!files.has(path) && exists(path)) files.set(path, { path, wrote: 0, edited: 0, read: 0 });
  const answer = replyText(turn, uiText('Partial reply'));
  const all = [...files.values()];
  return {
    changed: all.filter(f => f.wrote || f.edited), looked: all.filter(f => !f.wrote && !f.edited && f.read), named: all.filter(f => !f.wrote && !f.edited && !f.read),
    commands, outside, answer,
  };
}
function changeWords(use: FileUse) {
  return [use.wrote ? 'wrote' : '', use.edited ? 'edited' + (use.edited > 1 ? ' ' + use.edited + '×' : '') : ''].filter(Boolean).join(', ');
}

function FileChip({ path, note, onPath }: { path: string; note?: string; onPath: (path: string) => void }) {
  return <button className="work-file" title={path} onClick={() => onPath(path)}>
    <Icon name={pathIcon(path)} size={14} stroke={1.7} /><span>{path.split('/').at(-1)}</span>{note && <small>{note}</small>}
  </button>;
}
export function Answer({ text, streaming, skipOpener = false, partial }: { text: string; streaming: boolean; skipOpener?: boolean; partial?: boolean }) {
  const [open, setOpen] = useState(false);
  if (partial && text.startsWith('[Partial reply]')) text = '[' + uiText('Partial reply') + ']' + text.slice(15);
  const long = text.length > 420 || text.split('\n').length > 6;
  const lead = !open && !streaming && !partial && skipOpener ? leadAnswerExcerpt(text) : { excerpt: text, skippedLead: false };
  const skippedSubstantialLead = lead.skippedLead && (text.trim().length - lead.excerpt.trim().length >= 20);
  const expandable = long || skippedSubstantialLead;
  return <div className={'work-answer' + (long && !open ? ' clamped' : '')}>
    <AgentMarkdown text={open ? text : lead.excerpt} streaming={streaming} />
    {expandable && <button className="text-button work-more" aria-expanded={open} onClick={() => setOpen(v => !v)}>{open ? uiText("Show less") : partial ? uiText("Show retained text") : skippedSubstantialLead && !long ? uiText("Show full reply") : uiText("Show the whole answer")}</button>}
  </div>;
}
function TurnWork({ turn, snapshot, observation, exists, onPath }: { turn: Turn; snapshot: WorkspaceSnapshot; observation: Read['observation']; exists: (path: string) => boolean; onPath: (path: string) => void }) {
  const did = work(turn, snapshot.project.root, snapshot.project, exists);
  const refused = did.commands.filter(c => c.outcome === 'rejected').length;
  const failure = turn.state === 'failed' ? turn.result?.message ?? turn.problem ?? uiText("The Agent reported a failure.") : null;
  return <li className={'work-turn ' + turn.state}>
    <div className="work-ask"><p>{turn.text.trim()}</p><span>{day(turn.sentAt)}</span></div>
    <div className="work-did">
      {did.changed.length > 0 && <div className="work-line"><span className="work-label">{uiText("Changed")}</span><div className="work-files">{did.changed.map(f => <FileChip key={f.path} path={f.path} note={changeWords(f)} onPath={onPath} />)}</div></div>}
      {did.looked.length > 0 && <div className="work-line"><span className="work-label">{uiText("Looked at")}</span><div className="work-files">{did.looked.map(f => <FileChip key={f.path} path={f.path} onPath={onPath} />)}</div></div>}
      {did.commands.length > 0 && <details className="work-commands"><summary><span className="work-label">{uiText("Ran")}</span>{did.commands.length} {did.commands.length === 1 ? uiText("command") : uiText("commands")}{refused ? (" " + uiText("· {0} refused", refused)) : ''}</summary>
        <ul>{did.commands.map(c => <li key={c.key}><code>{c.text}</code>{c.outcome !== 'returned' && <span className={'work-outcome ' + c.outcome}>{c.outcome === 'rejected' ? uiText("Refused") : c.outcome === 'requested' ? uiText("Running") : uiText("Outcome unknown")}</span>}</li>)}</ul>
        {did.named.length > 0 && <div className="work-files">{did.named.map(f => <FileChip key={f.path} path={f.path} onPath={onPath} />)}</div>}
      </details>}
      {did.outside > 0 && <p className="work-outside">{did.outside} {did.outside === 1 ? uiText("file") : uiText("files")} {uiText("outside this project")}</p>}
    </div>
    {failure ? <p className="work-problem" role="note"><Icon name="info" size={15} />{failure}</p>
      : did.answer ? <Answer text={did.answer} partial={turn.answerStatus === 'partial'} streaming={turn.state === 'running'} /> : null}
    <p className="work-ending"><span className={'work-state ' + turn.state}>{agentTurnLimit(turn) ? uiText("Turn limit reached") : ended[turn.state] ?? turn.state}</span>{turn.state !== 'running' && took(turn.startedAt ?? turn.sentAt, turn.endedAt) && <> {uiText("· took")} {took(turn.startedAt ?? turn.sentAt, turn.endedAt)}</>}{turn.model && <span title={turn.model}> · {valueName(modelSetting(observation?.config?.options), turn.model)}</span>}</p>
  </li>;
}

// One conversation's latest messages, read when shown and again when its recorded version
// changes, at most every second while the Agent is answering.
export function ConversationTurns({ client, snapshot, summary, exists, onContinue, onPath }: { client: BrowserClient; snapshot: WorkspaceSnapshot; summary: Pick<Summary, 'conversationId' | 'state' | 'version'>; exists: (path: string) => boolean; onContinue?: (id: string) => void; onPath: (path: string) => void }) {
  const [read, setRead] = useState<Read | null>(null), [problem, setProblem] = useState('');
  useConversationDelta(client, snapshot.project.id, summary.conversationId, read, setRead);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => readWindow(client, snapshot.project.id, summary.conversationId, workLimits.turns, read)
      .then(value => { if (live) { setRead(previous => reconcile(previous, value)); setProblem(''); } }, error => { if (live) setProblem(error instanceof Error ? error.message : uiText("Rho couldn't load this conversation — refresh to retry.")); }),
      read && summary.state === 'running' ? 1000 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [client, snapshot.project.id, summary.conversationId, summary.version]);
  const earlier = read?.first ?? 0;
  if (problem) return <p className="inline-error" role="alert">{problem}</p>;
  if (!read) return <p className="muted" role="status">{uiText("Reading…")}</p>;
  return <ol className="work-turns">
    {earlier > 0 && <li className="work-earlier">{onContinue ? <button className="text-button" onClick={() => onContinue(summary.conversationId)}>{earlier} {uiText("earlier")} {earlier === 1 ? uiText("message") : uiText("messages")} {uiText("in the conversation")}</button> : <span>{earlier} {uiText("earlier")} {earlier === 1 ? uiText("message") : uiText("messages")}</span>}</li>}
    {read.turns.map(turn => <TurnWork key={turn.id} turn={turn} snapshot={snapshot} observation={read.observation} exists={exists} onPath={onPath} />)}
  </ol>;
}
