import { getLanguage } from './i18n/index.js';
import { pluralSuffix, uiLocale, uiText } from './i18n/messages.js';
import { readWindow } from '../src/conversation-window.js';
import { useConversationDelta } from './use-conversation-delta.js';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { LiveValues } from '@rho-workspace/plugin-kernel/ui-light';
import { BrowserApiError, type BrowserClient, type WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import type { PanelDraft } from './studio-panel.js';
import { SelectedItems } from './studio-panel.js';
import type { UiLocation } from '../src/ui-context.js';
import { agentTurnLimit, activitySummary, conversationBlocks, currentPlanEntry, durationText, shortPath, stepDuration, type Activity, type AgentAction, type Block } from '../src/conversation-presentation.js';
import { projectName } from './home.js';
import { isImeComposing, useImeGuard } from './platform.js';
import { AgentMarkdown, CopyButton } from './markdown.js';
import { agentLabel, backendOf, otherAcp, modelSetting, split, useAgentSettings, valueName, type Backend, type SettingValue } from './agent-settings.js';
import { day } from './agent-work.js';
import { ComposerSettings, OpenSettings } from './settings-menu.js';
import { agentDisplayName, ProviderMark } from './brand-marks.js';
import './conversation.css';
import { money, tokens } from './agent-manage.js';
import { Icon, type IconName } from './icons.js';
import { spendAmount, spendBasis, spendOf } from './holds.js';
import type { Spend } from '../src/file-describer.js';
import { stepFocus, useOutside } from './ui/index.js';
import { turnAt } from '../src/replay.js';
import { commandDetail, conversationAgentName, externalTurnAt, workAgent } from '../src/external-work.js';
import { clock as clockAt } from './timeline-kinds.js';
import { sessionAgent, sessionWhere, type ExternalSummary, type SessionTurn } from './external-conversations.js';
import { customConversationTitle, processConversation, renameConversationTitle } from './canvas.js';
import type { ProjectFile } from './sources.js';
import { applyComposerInsert, detectComposerTrigger, formatSkillToken, targetAgentFromBackend, type ComposerSuggestion, type ComposerTrigger } from './composer-autocomplete.js';
import { ComposerSkillPopover, useComposerSuggestions, useLocalAgentSkills } from './composer-skills.js';
import {
  buildContextRefCandidates, buildMessagePayload, ContextRefPopover, detectAtTrigger, loadStash,
  readDroppedFilesToRefs, refIconName, saveStash, stripAtTrigger,
  type AtTrigger, type ContextRefItem, type RemotePlaceRef, type ReplyQuote, type StashEntry,
} from './composer-refs.js';
import {
  ConversationMoreMenu, ConversationTurnRail, extractTurnResources, FindInConversationBar,
  formatConversationMarkdown, PromptStashBar, QueuedMessagesPanel, SelectionQuoteButton,
  TurnResourceCards, type QueuedMessage, type TurnRailEntry,
} from './conversation-tools.js';
import {
  ConversationEnvPicker, defaultPlaceIdOf, detectHostFailure, EnvFailureBanner,
  loadConversationEnv, saveConversationEnv, type KernelEnvironmentsState,
} from './conversation-env.js';

// A conversation with an Agent in this project: the person's messages, the Agent's words as they
// arrive, the actions it takes and how each message ended. A session started in a terminal, an
// editor or the Agent's own app opens here too, with its history from the Agent's own record, and
// the next message continues that same session (or a copy, while another window holds it open).
type Read = RhoOutput<'conversation.read'>;
type Turn = Read['turns'][number];
type Observation = Read['observation'];
type Pending = { kind: 'start' | 'send'; changeId: string; text: string; uiContext?: UiLocation; conversationId?: string; continuationOf?: string; backend?: Backend; continue?: { session: string; copy: boolean; mode?: 'native' | 'context-fork' } };
const stored = (key: string) => { try { return sessionStorage.getItem(key); } catch { return null; } };
const store = (key: string, value: string | null) => { try { if (value === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, value); return true; } catch { return false; } };
const clock = (iso: string) => new Date(iso).toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const seconds = (ms: number) => ms < 60000 ? Math.max(1, Math.round(ms / 1000)) + ' s' : Math.round(ms / 60000) + ' min';
const compactDur = (ms: number) => {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60), s = totalSec % 60;
  return s === 0 ? `${m}m` : uiText("{0}m {1}s", m, s);
};
const dayDividerLabel = (ms: number) => {
  const d = new Date(ms), now = new Date();
  if (d.toDateString() === now.toDateString()) return uiText("Today");
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (d.toDateString() === yest.toDateString()) return getLanguage().t.yesterday;
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
};
const gaugeTier = (pct: number | null) => pct === null ? 'low' : pct >= 90 ? 'crit' : pct >= 75 ? 'high' : pct >= 50 ? 'mid' : 'low';
const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
const liveTime = (s: number) => s < 60 ? s + ' s' : Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
const foldFind = (s: string) => s.toLowerCase().replace(/[‘’‚‛′]/g, "'").replace(/[“”„‟″]/g, '"');
const loadQueue = (key: string): QueuedMessage[] => {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is QueuedMessage => Boolean(x && typeof x.id === 'string' && typeof x.text === 'string')) : [];
  } catch { return []; }
};
const saveQueue = (key: string, items: readonly QueuedMessage[]) => {
  try {
    if (!items.length) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(items));
  } catch { /* ignore */ }
};
const clientName = (client?: string | null) => client === 'codex' ? 'Codex' : client === 'claude-code' ? 'Claude Code' : '';
const actionIcon: Record<AgentAction, IconName> = { read: 'file', edit: 'pencil', write: 'pencil', delete: 'trash', move: 'move', search: 'search', execute: 'prompt', fetch: 'globe', project: 'spark', skill: 'book', agents: 'spark', plan: 'list', other: 'tool' };

/** Highlight `$skill-name` and leading `/command` tokens in user chat bubbles. */
function UserPromptText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const pattern = /(^|[\s([{\u3000-\u303F\uFF00-\uFFEF])(\$[A-Za-z][A-Za-z0-9._:/-]{0,80}|\/[A-Za-z][A-Za-z0-9._:-]{0,80})(?=$|[\s.,;:!?)\]}\u3000-\u303F\uFF00-\uFFEF])/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = pattern.exec(text)) !== null) {
    const lead = match[1] ?? '';
    const token = match[2] ?? '';
    const tokenStart = match.index + lead.length;
    // Highlight inline `$skill` anywhere; highlight `/skill` only at start of line or after whitespace when not a filesystem path.
    if (token.startsWith('/') && (token.includes('//') || token.slice(1).includes('/'))) continue;
    if (tokenStart > lastIndex) parts.push(text.slice(lastIndex, tokenStart));
    parts.push(<span key={idx++} className="user-skill-token">{token}</span>);
    lastIndex = tokenStart + token.length;
  }
  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return <>{parts.length ? parts : text}</>;
}

/** Detect macOS TCC protected-folder denials (`~/Downloads`, `~/Desktop`, `~/Documents`), which cannot be approved via ACP prompts. */
function hasMacOsTccDenial(turn: Turn): boolean {
  const haystacks: string[] = [];
  for (const step of turn.steps) {
    if (step.output?.text) haystacks.push(step.output.text);
    if (step.detail) haystacks.push(step.detail);
  }
  if (turn.problem) haystacks.push(turn.problem);
  const combined = haystacks.join('\n');
  return /operation not permitted/i.test(combined) && /(?:\/Users\/[^/\s]+\/|~\/)(?:Downloads|Desktop|Documents)\b/.test(combined);
}

/** Human-readable workspace label for a turn's sending Studio tab (never exposes raw `conversation-<hex>` IDs). */
function studioPlaceLabel(
  workspace: NonNullable<NonNullable<Turn['uiContext']>['workspace']>,
  currentConversationId: string | null,
  resolveTitle: (conversationId: string) => string | null,
): string {
  const cid = processConversation(workspace.compositionId);
  if (cid) {
    if (currentConversationId && cid === currentConversationId) return uiText("Studio");
    const resolved = resolveTitle(cid);
    return resolved ? uiText("Studio · {0}", resolved) : uiText("Studio");
  }
  if (/^conversation-[a-z0-9-]+$/i.test(workspace.title)) return uiText("Studio");
  return uiText("Studio · {0}", workspace.title);
}
// A failure the Agent already put in its own words above is not said a second time. Rho masks
// private values in its copy, so those parts match anything.
function repeats(message: string, turn: Turn) {
  const said = turn.steps.filter(step => step.kind === 'text').at(-1)?.text?.trim();
  const core = message.replace(/^Internal error:\s*/i, '').trim();
  if (!said || core.length < 24) return false;
  const pattern = core.split(/\[private(?: URL)?\]/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\s]*');
  return new RegExp(pattern).test(said);
}
function ending(turn: Turn) {
  if (turn.state === 'running') {
    if (turn.stop) return uiText("Stopping…");
    if (turn.permissions?.some(p => p.state === 'pending')) return uiText("The Agent is waiting for your choice.");
    if (turn.retry) return uiText("The model provider returned {0}; the Agent is retrying{1}.", turn.retry.status ?? uiText("an error"), turn.retry.attempt ? (" " + uiText("(attempt {0}{1})", turn.retry.attempt, turn.retry.of ? ' of ' + turn.retry.of : '')) : '');
    return uiText("Agent is working…");
  }
  if (turn.state === 'completed') return uiText("Agent finished this reply") + (turn.result?.durationMs ? ' in ' + seconds(turn.result.durationMs) : '') + '.';
  if (turn.state === 'stopped') {
    const reason = turn.stop?.reason;
    return reason === 'person' ? uiText("Stopped. Steps already taken stay done.") : reason === 'closing' ? uiText("Stopped when Rho closed. Steps already taken stay done.")
      : reason === 'wall-limit' ? uiText("Stopped: this message ran longer than Rho allows for one message.") : reason === 'identity' ? turn.problem ?? uiText("Stopped.")
      : reason === 'output-limit' || reason === 'line-limit' ? uiText("Stopped: the Agent wrote more than Rho keeps for one message.") : uiText("Turn cancelled. Steps already taken stay done; unfinished tools may still be running.");
  }
  if (turn.state === 'failed') {
    if (agentTurnLimit(turn)) return uiText("The Agent reached its turn limit. The analysis may be unfinished.");
    const message = turn.result?.message ?? turn.problem ?? '';
    return repeats(message, turn) ? uiText("Not answered.") : (uiText("Not answered.") + " ") + message;
  }
  return turn.problem ?? uiText("Outcome unknown.");
}
// During a replay the clock stands at the replayed moment.
function useElapsed(active: boolean, since: string | null | undefined, at?: number | null) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!active || at != null) return;
    const timer = setInterval(() => tick(value => value + 1), 1000);
    return () => clearInterval(timer);
  }, [active, since, at]);
  if (!active) return null;
  const started = Date.parse(since ?? '');
  return Number.isFinite(started) ? Math.max(0, Math.floor(((at ?? Date.now()) - started) / 1000)) : null;
}
// The panel follows new activity only while the person is at its end. Scrolling up to read
// keeps that position; new lines wait behind an explicit way back to the latest.
function scrollParent(node: HTMLElement | null) {
  for (let next = node?.parentElement; next; next = next.parentElement) {
    const style = getComputedStyle(next);
    if (/(auto|scroll)/.test(style.overflowY)) return next;
  }
  return document.scrollingElement as HTMLElement | null;
}
// What a command printed opens at its end, where a terminal leaves it: the last line is the result or the error.
const atEnd = (element: HTMLElement | null) => { if (element) element.scrollTop = element.scrollHeight; };
function ActivityRow({ activity }: { activity: Activity }) {
  const outcome = activity.outcome, step = activity.step, duration = stepDuration(step), printed = step.output;
  // A command that ran and exited with a failing code failed; it was not refused.
  const failed = outcome === 'failed' ? (step.exitCode ? 'exit ' + step.exitCode : 'failed') : outcome === 'rejected' ? 'refused' : null;
  const summary = <>
    <span className={'activity-icon ' + outcome} aria-hidden="true"><Icon name={actionIcon[activity.action]} size={13} /></span>
    <span className="activity-verb">{activity.verb}</span>
    {activity.target && <span className={'activity-target ' + (activity.targetKind ?? 'text')} title={activity.target}>{activity.target}</span>}
    {failed && <span className="activity-flag">{failed}</span>}
    {outcome === 'unknown' && <span className="activity-flag unknown">{uiText("unknown")}</span>}
    {activity.action === 'execute' && duration !== null && <span className="activity-duration">{durationText(duration)}</span>}
  </>;
  const details = activity.title || activity.location || activity.step.operation || activity.step.tool || activity.step.detail;
  if (!details) return <li className="activity-row" data-action={activity.action} data-outcome={outcome}><p>{summary}</p></li>;
  const isBash = activity.action === 'execute' && Boolean(activity.step.detail);
  return <li className="activity-row" data-action={activity.action} data-outcome={outcome}>
    <details>
      <summary>{summary}</summary>
      <dl className="activity-details">
        {isBash && <div className="activity-bash">
          <pre className="activity-bash-cmd">{activity.step.detail}</pre>
          {printed?.text && <pre className="activity-output" ref={atEnd}>{printed.text}</pre>}
        </div>}
        {isBash && printed?.cut && <dd className="activity-printed"><span className="activity-cut">{uiText("The last")} {printed.text.split('\n').length} {uiText("of")} {printed.lines} {uiText("lines.")}</span></dd>}
        {activity.step.tool && <><dt>{uiText("Tool")}</dt><dd>{activity.step.tool}</dd></>}
        {activity.step.toolKind && <><dt>{uiText("Category")}</dt><dd>{activity.step.toolKind}</dd></>}
        {activity.title && <><dt>{uiText("Agent said")}</dt><dd>{activity.title}</dd></>}
        {!isBash && activity.step.detail && <><dt>{uiText("Input")}</dt><dd><code>{activity.step.detail}</code></dd></>}
        {activity.step.operation && <><dt>{uiText("Operation")}</dt><dd><code>{activity.step.operation}</code></dd></>}
        {activity.location && <><dt>{uiText("Reported path")}</dt><dd><code>{activity.location}</code></dd></>}
        {step.exitCode !== undefined && <><dt>{uiText("Exit code")}</dt><dd>{step.exitCode}</dd></>}
        {duration !== null && <><dt>{uiText("Took")}</dt><dd title={uiText("From the Agent's call to its result, including any permission check")}>{durationText(duration)}</dd></>}
        {!isBash && printed && <><dt className="activity-printed">{uiText("Printed")}</dt><dd className="activity-printed">{printed.text ? <pre className="activity-output" ref={atEnd}>{printed.text}</pre> : uiText("Nothing")}
          {printed.cut && <span className="activity-cut">{uiText("The last")} {printed.text.split('\n').length} {uiText("of")} {printed.lines} {uiText("lines.")}</span>}</dd></>}
        <dt>{uiText("Tool status")}</dt><dd>{{ requested: uiText("still running"), returned: 'completed', failed: 'failed', rejected: 'refused', unknown: 'unknown' }[outcome]}</dd>
      </dl>
    </details>
  </li>;
}
function ActivityRun({ activities, running, summary }: { activities: Activity[]; running: boolean; summary: string }) {
  const list = <ul className="activity-list">{activities.map(activity => <ActivityRow key={activity.key} activity={activity} />)}</ul>;
  if (running) return <div className="activity-live">{list}</div>;
  // Short runs stay readable as individual actions; a long run folds into what it
  // accomplished, with every row one click away.
  if (activities.length <= 3) return list;
  return <details className="activity-group"><summary>{summary}</summary>{list}</details>;
}
function BlockView({ block }: { block: Block }) {
  if (block.kind === 'text') return <div className="turn-text-block">
    <AgentMarkdown text={block.step.text ?? ''} streaming={block.streaming} />
    {block.step.cut && <p className="turn-note">{uiText("… Rho truncated the rest of this message.")}</p>}
  </div>;
  if (block.kind === 'error') return <p className="turn-error">{block.step.text}</p>;
  return block.activities.length === 1
    ? <ul className="activity-list single"><ActivityRow activity={block.activities[0]} /></ul>
    : <ActivityRun activities={block.activities} running={block.running} summary={block.summary} />;
}

function TurnView({ turn, running, isLatest, turnIdx, agentName, foldAll, forceWorkOpen, isFindMatch, isFindActive, isJumpHit, observation, projectRoot, conversationId, resolveConversationTitle, choose, choosing, askAgain, onQuote, onPath, onReviewPath, continueWork, at }: {
  turn: Turn; running: boolean; isLatest: boolean; turnIdx: number; agentName: string;
  foldAll: { seq: number; open: boolean } | null; forceWorkOpen?: boolean;
  isFindMatch?: boolean; isFindActive?: boolean; isJumpHit?: boolean;
  observation?: Observation; projectRoot?: string; conversationId: string | null;
  resolveConversationTitle: (id: string) => string | null; at?: number | null;
  choose(turnId: string, permissionId: string, optionId: string): void; choosing: string | null;
  askAgain(text: string): void; onQuote: (author: string, excerpt: string, turnId?: string) => void;
  onPath?: (path: string) => void; onReviewPath?: (path: string) => void; continueWork?: () => void;
}) {
  const blocks = conversationBlocks(turn, observation, projectRoot);
  const elapsed = useElapsed(running, turn.startedAt ?? turn.sentAt, at);
  // The Agent's last words stay in the open. What it did before them, with the words it said
  // along the way and the choices made for it, folds into one line once the message ends;
  // while it works, that part stays open so the person can follow it.
  let cut = blocks.length;
  while (cut > 0 && blocks[cut - 1].kind === 'text') cut--;
  const work = blocks.slice(0, cut), answer = blocks.slice(cut);
  const choices = turn.permissions?.filter(p => p.state !== 'pending') ?? [];
  const activities = work.flatMap(block => block.kind === 'activity' ? block.activities : []);
  const errors = work.filter(block => block.kind === 'error').length;
  const [shown, setShown] = useState<boolean | null>(null);
  useEffect(() => { if (foldAll) setShown(foldAll.open); }, [foldAll?.seq]);
  const open = forceWorkOpen ? true : (shown ?? running);
  const said = [activitySummary(activities), choices.length ? choices.length + (choices.length === 1 ? ' choice' : ' choices') : '', errors ? errors + (errors === 1 ? ' error' : ' errors') : ''].filter(Boolean).join(' · ');
  const answerText = answer.map(block => block.kind === 'text' ? block.step.text ?? '' : '').join('\n\n').trim();
  const resources = !running ? extractTurnResources(activities) : [];
  const model = turn.model ? valueName(modelSetting(observation?.config?.options), turn.model) : '';
  const placeLabel = turn.uiContext?.workspace ? studioPlaceLabel(turn.uiContext.workspace, conversationId, resolveConversationTitle) : null;
  const turnEnv = turn.uiContext?.executionEnvironment;
  const showTurnEnv = Boolean(turnEnv && (turnEnv.explicit || turnEnv.placeId !== 'local'));
  const tccBlocked = !running && hasMacOsTccDenial(turn);
  const completedQuiet = !running && turn.state === 'completed';
  return <li className={'turn ' + turn.state + (isFindMatch ? ' is-find-match' : '') + (isFindActive ? ' is-find-active' : '') + (isJumpHit ? ' is-turn-jump' : '')} data-turn-idx={turnIdx}>
    <div className="turn-person">
      <p data-user-text=""><UserPromptText text={turn.text} /></p>
      <div className="turn-person-foot">
        <span className="turn-person-actions">
          <CopyButton text={turn.text} label={uiText("Copy message")} />
          <button type="button" className="icon-button copy-button" aria-label={uiText("Quote message")} title={uiText("Quote in reply")} onClick={() => onQuote('You', turn.text, turn.id)}><Icon name="quote" size={12} /></button>
          <button type="button" className="icon-button copy-button" aria-label={uiText("Reuse in composer")} title={uiText("Reuse in composer")} onClick={() => askAgain(turn.text)}><Icon name="retry" size={13} /></button>
        </span>
        {showTurnEnv && turnEnv && (
          <small
            className={'turn-env-badge is-' + turnEnv.status}
            title={turnEnv.placeId === 'local'
              ? uiText("Execution environment: This machine")
              : `${uiText("Execution environment")}: ${turnEnv.label}${turnEnv.destination ? ` (${turnEnv.destination})` : ''}`}
          >
            <Icon name={turnEnv.placeId === 'local' ? 'monitor' : 'server'} size={11} />
            <span>{turnEnv.placeId === 'local' ? uiText("This machine") : turnEnv.label}</span>
          </small>
        )}
        {placeLabel && <small className="turn-place" title={placeLabel}>{placeLabel}</small>}
      </div>
      {figureNote(turn.uiContext?.figureSelection)}
      {turn.uiContext?.panelSelection && <SelectedItems selection={turn.uiContext.panelSelection} />}
    </div>
    {(work.length > 0 || choices.length > 0) && <details className="turn-work" open={open} onToggle={event => { const next = event.currentTarget.open; if (next !== open) setShown(next); }}>
      <summary>
        <span className={'turn-work-icon' + (running ? ' running' : '')} aria-hidden="true">
          {running ? <span className="turn-spinner" /> : <Icon name="tool" size={12} />}
        </span>
        <span className="turn-work-label">{running ? uiText("Working") : uiText("Worked")}</span>
        {!running && turn.result?.durationMs ? <span className="turn-work-dur">{compactDur(turn.result.durationMs)}</span> : null}
        {said && <span className="turn-work-said">{said}</span>}
        <span className="turn-work-chev" aria-hidden="true"><Icon name="chevron" size={11} /></span>
      </summary>
      <div className="turn-work-body">
        {work.map(block => <BlockView key={block.key} block={block} />)}
        {choices.length > 0 && <ul className="turn-choices">{choices.map(permission => <li key={permission.id} className="turn-choice" title={permission.title}>
          <Icon name={permission.state === 'cancelled' ? 'close' : 'check'} size={12} />
          {permission.state === 'cancelled' ? <span>{uiText("The Agent request was cancelled.")}</span> : <><span className="turn-choice-option">{uiText("You chose “")}{permission.options.find(option => option.id === permission.selected)?.name ?? uiText("an option")}”</span><span className="turn-choice-what">{permission.title}</span></>}
        </li>)}</ul>}
      </div>
    </details>}
    {answer.map(block => <BlockView key={block.key} block={block} />)}
    <TurnResourceCards resources={resources} onPath={onPath} onReviewPath={onReviewPath} />
    {tccBlocked && <div className="turn-tcc-hint" role="note">
      <Icon name="lock" size={14} />
      <span>{uiText("macOS folder privacy (TCC) blocked background access to a protected folder such as")} <code>~/Downloads</code>{uiText(". Unlike Agent sandbox approvals (which prompt here in chat), macOS folder permissions must be granted in System Settings > Privacy & Security, or by moving the file into this project folder.")}</span>
    </div>}
    {turn.continued && <p className="turn-note">{uiText("The Agent session this conversation had been using had ended, so this message ran in a new one, told what was said here before.")}</p>}
    {turn.continuationOf && <p className="turn-note">{uiText("Continues")} {turn.continuationOf} {uiText("after the Agent reached its turn limit.")}</p>}
    {turn.omitted > 0 && <p className="turn-note">{turn.omitted} {uiText("later")} {turn.omitted === 1 ? uiText("step was") : uiText("steps were")} {uiText("not kept.")}</p>}
    {running && at == null && turn.permissions?.filter(p => p.state === 'pending').map(permission => <div key={permission.id} className="turn-permission" role="group" aria-label={uiText("Agent permission")}>
      <p className="permission-caption"><span aria-hidden="true" />{uiText("Needs your choice")}</p>
      <p className="permission-title">{permission.title}</p>
      {permission.details && <pre>{permission.details}</pre>}
      <div>{permission.options.map(option => <button key={option.id} className="small-button" disabled={choosing === permission.id} onClick={() => choose(turn.id, permission.id, option.id)}>{option.name}</button>)}</div>
    </div>)}
    <div className={'turn-foot' + (completedQuiet ? (isLatest ? ' is-latest-done' : ' is-quiet') : '')}>
      {!completedQuiet && <p className={'turn-ending ' + turn.state} role={turn.state === 'running' ? 'status' : undefined}>{running && <span className="turn-spinner" aria-hidden="true" />}{ending(turn)}{running && elapsed !== null && <span className="turn-elapsed" aria-hidden="true"> · {liveTime(elapsed)}</span>}</p>}
      {!running && answerText && <span className="turn-foot-actions">
        <CopyButton text={answerText} label={uiText("Copy answer")} />
        <button type="button" className="icon-button copy-button" aria-label={uiText("Quote reply")} title={uiText("Quote in reply")} onClick={() => onQuote(agentName, answerText, turn.id)}><Icon name="quote" size={12} /></button>
        <button type="button" className="icon-button copy-button" aria-label={uiText("Reuse prompt")} title={uiText("Ask again (load prompt)")} onClick={() => askAgain(turn.text)}><Icon name="retry" size={12} /></button>
      </span>}
      <span className="turn-meta">
        {model && <span className="turn-model" title={model}>{split(model).name}</span>}
        {completedQuiet && turn.result?.durationMs ? <span title={uiText("Answered in ") + seconds(turn.result.durationMs)}>{compactDur(turn.result.durationMs)}</span> : null}
        <span title={new Date(turn.sentAt).toLocaleString(uiLocale())}>{clock(turn.sentAt)}</span>
      </span>
      {continueWork && <button className="text-button" onClick={continueWork}>{uiText("Continue unfinished work")}</button>}
      {turn.state === 'failed' && !running && !agentTurnLimit(turn) && <button className="text-button" onClick={() => askAgain(turn.text)}>{uiText("Ask again")}</button>}
    </div>
  </li>;
}

// A message of the session sent from another window (or before Rho continued it), as the Agent's
// own record keeps it: what was asked, the steps taken and the answer.
function OutsideTurn({ turn, where, isLatest, turnIdx, agentName, foldAll, forceWorkOpen, isFindMatch, isFindActive, isJumpHit, projectRoot, onPath, onReviewPath, askAgain, onQuote }: {
  turn: SessionTurn; where: string; isLatest: boolean; turnIdx: number; agentName: string;
  foldAll: { seq: number; open: boolean } | null; forceWorkOpen?: boolean;
  isFindMatch?: boolean; isFindActive?: boolean; isJumpHit?: boolean;
  projectRoot?: string; onPath?: (path: string) => void; onReviewPath?: (path: string) => void; askAgain?: (text: string) => void;
  onQuote?: (author: string, excerpt: string, turnId?: string) => void;
}) {
  const tools = turn.tools, said = turn.messages.length;
  const failed = tools.filter(t => t.outcome === 'failed').length;
  const endingText = turn.state === 'running' ? uiText("Working") : turn.state === 'stopped' ? uiText("Stopped") : turn.state === 'failed' ? uiText("Failed") : turn.state === 'unknown' ? uiText("Outcome unknown") : uiText("Answered");
  const completedQuiet = turn.state === 'completed';
  const [shown, setShown] = useState<boolean | null>(null);
  useEffect(() => { if (foldAll) setShown(foldAll.open); }, [foldAll?.seq]);
  const workOpen = forceWorkOpen ? true : (shown ?? false);
  const showDetail = (detail: string) => {
    const first = detail.split('\n')[0] ?? '';
    return /^(?:\/|[A-Za-z]:[\\/])/.test(first) ? shortPath(first, projectRoot) : first;
  };
  return <li className={'turn outside ' + turn.state + (isFindMatch ? ' is-find-match' : '') + (isFindActive ? ' is-find-active' : '') + (isJumpHit ? ' is-turn-jump' : '')} data-turn-idx={turnIdx}>
    <div className="turn-person">
      <p data-user-text=""><UserPromptText text={turn.prompt} /></p>
      <div className="turn-person-foot">
        <span className="turn-person-actions">
          <CopyButton text={turn.prompt} label={uiText("Copy message")} />
          {onQuote && <button type="button" className="icon-button copy-button" aria-label={uiText("Quote message")} title={uiText("Quote in reply")} onClick={() => onQuote('You', turn.prompt, turn.id)}><Icon name="quote" size={12} /></button>}
          {askAgain && <button type="button" className="icon-button copy-button" aria-label={uiText("Reuse in composer")} title={uiText("Reuse in composer")} onClick={() => askAgain(turn.prompt)}><Icon name="retry" size={13} /></button>}
        </span>
      </div>
    </div>
    {(tools.length > 0 || said > 0) && <details className="turn-work" open={workOpen} onToggle={e => { const next = e.currentTarget.open; if (next !== workOpen) setShown(next); }}>
      <summary>
        <span className={'turn-work-icon' + (turn.state === 'running' ? ' running' : '')} aria-hidden="true">
          {turn.state === 'running' ? <span className="turn-spinner" /> : <Icon name="tool" size={12} />}
        </span>
        <span className="turn-work-label">{turn.state === 'running' ? uiText("Working") : uiText("Worked")}</span>
        <span className="turn-work-said">{[tools.length ? tools.length + (tools.length === 1 ? ' step' : ' steps') : '', failed ? failed + (" " + uiText("failed")) : '', turn.omittedTools ? turn.omittedTools + (" " + uiText("not shown")) : ''].filter(Boolean).join(' · ')}</span>
        <span className="turn-work-chev" aria-hidden="true"><Icon name="chevron" size={11} /></span>
      </summary>
      <div className="turn-work-body">
        {said > 0 && turn.messages.map((message, i) => <div key={'m' + i} className="turn-text-block"><AgentMarkdown text={message.text} streaming={false} /></div>)}
        {tools.length > 0 && <ul className="activity-list">{tools.map(tool => {
          const shell = commandDetail(tool), detail = shell?.command ?? tool.detail;
          return <li key={tool.id} className="activity-row" data-outcome={tool.outcome}>
          <details><summary><span className={'activity-icon ' + tool.outcome} aria-hidden="true"><Icon name={/^(Bash|Command|exec|run_command)/i.test(tool.name) ? 'prompt' : /Read|View/i.test(tool.name) ? 'file' : /Edit|Write|Replace/i.test(tool.name) ? 'pencil' : /Grep|Glob|Search|Find/i.test(tool.name) ? 'search' : 'tool'} size={13} /></span>
            <span className="activity-verb">{tool.name.replace(/^mcp__([^_]+)__/, '$1 · ')}</span>{detail && <span className="activity-target text" title={detail}>{shell?.purpose || showDetail(detail)}</span>}
            {tool.outcome === 'failed' && <span className="activity-flag">{tool.exitCode ? (uiText("exit") + " ") + tool.exitCode : uiText("failed")}</span>}{tool.outcome === 'unknown' && <span className="activity-flag unknown">{uiText("unknown")}</span>}</summary>
            <dl className="activity-details">{detail && <><dt>{uiText("Input")}</dt><dd><code>{detail}</code></dd></>}
              {tool.output && <><dt className="activity-printed">{uiText("Returned")}</dt><dd className="activity-printed"><pre className="activity-output">{tool.output}</pre></dd></>}</dl>
          </details></li>;
        })}</ul>}
      </div>
    </details>}
    {turn.results.length > 0 && <TurnResourceCards resources={turn.results.map(r => ({ path: r.path, action: 'write' as const }))} onPath={onPath} onReviewPath={onReviewPath} />}
    {turn.reply ? <div className="turn-text-block"><AgentMarkdown text={turn.reply} streaming={false} /></div> : null}
    <div className={'turn-foot' + (completedQuiet ? (isLatest ? ' is-latest-done' : ' is-quiet') : '')}>
      {!completedQuiet && <p className={'turn-ending ' + turn.state}>{turn.state === 'running' && <span className="turn-spinner" aria-hidden="true" />}{endingText}</p>}
      {turn.reply && <span className="turn-foot-actions">
        <CopyButton text={turn.reply} label={uiText("Copy answer")} />
        {onQuote && <button type="button" className="icon-button copy-button" aria-label={uiText("Quote reply")} title={uiText("Quote in reply")} onClick={() => onQuote(agentName, turn.reply, turn.id)}><Icon name="quote" size={12} /></button>}
      </span>}
      <span className="turn-meta"><span className="turn-where">{uiText("In")} {turn.where ?? where}</span><span title={new Date(turn.at).toLocaleString(uiLocale())}>{clock(turn.at)}</span></span>
    </div>
  </li>;
}
function CopyCommand({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return <button className="text-button session-command" title={text} onClick={() => navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {})}>
    <Icon name={copied ? 'check' : 'prompt'} size={13} />{copied ? uiText("Copied") : uiText("Copy terminal command")}</button>;
}

// Above the composer: Alma-style collapsible Plan checklist when the Agent reported plan entries.
function PlanStrip({ observation }: { observation: NonNullable<Observation> }) {
  const entries = observation.plan?.entries ?? [];
  if (!entries.length) return null;
  const plan = currentPlanEntry(observation);
  const done = entries.filter(e => e.status === 'completed').length;
  return <details className="composer-plan-card">
    <summary title={plan?.content ?? uiText("Plan complete")}>
      <span className={'plan-state ' + (plan?.status ?? 'completed')} aria-hidden="true" />
      <span className="composer-plan-text">{plan ? plan.content : uiText("Plan complete")}</span>
      <span className="composer-plan-count">{done}/{entries.length}</span>
      <span className="composer-plan-chev" aria-hidden="true"><Icon name="chevron" size={11} /></span>
    </summary>
    <ol className="composer-plan-list">
      {entries.map((entry, i) => <li key={i} data-status={entry.status}><span className={'plan-state ' + entry.status} aria-label={entry.status.replace('_', ' ')} /><span>{entry.content}</span></li>)}
    </ol>
    {(observation.plan?.omitted ?? 0) > 0 && <p className="composer-plan-omitted">{observation.plan!.omitted} {uiText("more entries were not kept.")}</p>}
  </details>;
}

// Inside the composer toolbar: Alma-style Context Usage ring button + rich Session Details popover
// anchored cleanly to .composer-box so it never overflows narrow panels.
function ContextGaugePopover({ observation, agent, spend, describing, onDescribing, onClose }: {
  observation: NonNullable<Observation>; agent: string; spend: Spend | null; describing: boolean;
  onDescribing: (enabled: boolean) => void; onClose: () => void;
}) {
  const entries = observation.plan?.entries ?? [];
  const usage = observation.usage, share = usage && usage.size > 0 ? Math.min(1, usage.used / usage.size) : null;
  const pct = share !== null ? Math.round(share * 100) : null;
  const left = usage && usage.size > 0 ? Math.max(0, usage.size - usage.used) : null;
  const tier = gaugeTier(pct);
  const spent = usage?.cost ? money(usage.cost.amount, usage.cost.currency) : null;
  return <div className="session-popover" role="dialog" aria-label={uiText("Context usage and session details")}
    onKeyDown={event => { if (event.key === 'Escape' && !isImeComposing(event)) { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
    {usage && <section className="session-context">
      <p className="session-row"><span>{uiText("Context Usage")}</span><strong className={'session-pct tier-' + tier}>{pct !== null ? pct + '%' : '—'}</strong></p>
      {share !== null && <span className={'session-bar tier-' + tier} aria-hidden="true"><span style={{ width: Math.max(0.8, share * 100) + '%' }} /></span>}
      <p className="session-note">{usage.used.toLocaleString()} / {usage.size.toLocaleString()} {uiText("tokens")}{left !== null ? ` · ${tokens(left)} left` : ''}</p>
      {pct !== null && pct >= 75 && left !== null && <p className="session-note">{uiText("About")} {tokens(left)} {uiText("left before context compacts.")}</p>}
      {spent && <p className="session-row"><span>{uiText("Cost")}</span><strong>{spent}</strong></p>}
    </section>}
    {entries.length > 0 && <section className="session-plan-list">
      <p className="session-row"><span>{uiText("Plan")}</span><strong>{entries.filter(e => e.status === 'completed').length} {uiText("of")} {entries.length} {uiText("done")}</strong></p>
      <ol>{entries.map((entry, i) => <li key={i} data-status={entry.status}><span className={'plan-state ' + entry.status} aria-label={entry.status.replace('_', ' ')} /><span>{entry.content}</span></li>)}</ol>
      {(observation.plan?.omitted ?? 0) > 0 && <p className="session-note">{observation.plan!.omitted} {uiText("more entries were not kept.")}</p>}
    </section>}
    {!usage && !entries.length && <p className="session-note">{agent} {uiText("has not reported its context, cost or a plan for this session.")}</p>}
    {(usage || entries.length > 0) && <p className="session-source">{uiText("As")} {agent} {uiText("reported them at")} {clock(usage?.at ?? observation.plan?.at ?? observation.at)}{uiText(". Rho does not measure these.")}</p>}
    <section className="session-describe">
      <button type="button" className="session-switch" role="switch" aria-checked={describing} onClick={() => onDescribing(!describing)}>
        <span>{uiText("Describe new files")}</span><span className={'menu-switch' + (describing ? ' on' : '')} aria-hidden="true" />
      </button>
      <p className="session-note">{describing
        ? uiText("One sentence on each file the Agent writes, from this conversation's model through your Claude Code. Figures go as images when models.dev lists the model as reading them, else as the code that made them.")
        : uiText("No model is asked; each file shows the facts read from it.")} {uiText("For all conversations.")}</p>
      {spend && spend.calls > 0 && <>
        <p className="session-row"><span>{uiText("Descriptions")}</span><strong>{spendAmount(spend)}</strong></p>
        <p className="session-note">{spendBasis(spend)} {uiText("Not in the cost above; your provider's bill may differ.")}</p>
      </>}
    </section>
  </div>;
}

type Summary = NonNullable<WorkspaceSnapshot['conversations']>[number];

// One conversation as the panel's title lists it: its Agent's mark, its name and when it last moved.
type Listed = { id: string; title: string; mark: string; originLabel?: string | null; lastAt: string; meta: string };
// The panel's title opens the project's conversations, the same ones the sidebar lists as tasks:
// the way to another one without leaving the page beside it. The whole list, with its search,
// usage and trash, is the Agent page's.
function ConversationSwitcher({ list, openId, title, mark, originLabel, onOpen, onAll }: {
  list: Listed[]; openId: string | null; title: string; mark: string | null; originLabel?: string | null; onOpen: (id: string) => void; onAll?: () => void;
}) {
  const [open, setOpen] = useState(false), [query, setQuery] = useState('');
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  useOutside(open, root, () => setOpen(false));
  const recent = [...list].sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  const words = query.trim().toLocaleLowerCase();
  const shown = recent.filter(c => !words || c.title.toLocaleLowerCase().includes(words));
  useLayoutEffect(() => {
    const box = menu.current;
    if (open && box) (box.querySelector<HTMLElement>('input') ?? box.querySelector<HTMLElement>('[data-item][aria-current="true"]') ?? box.querySelector<HTMLElement>('[data-item]'))?.focus({ preventScroll: true });
  }, [open]);
  function show(next: boolean) { setOpen(next); setQuery(''); if (!next) trigger.current?.focus({ preventScroll: true }); }
  function key(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && !isImeComposing(event)) { event.preventDefault(); event.stopPropagation(); show(false); }
    else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && menu.current) { event.preventDefault(); stepFocus(menu.current, document.activeElement, event.key === 'ArrowDown' ? 1 : -1); }
  }
  return <div ref={root} className="conversation-switch">
    <button ref={trigger} className="conversation-title" aria-haspopup="dialog" aria-expanded={open} disabled={!list.length}
      aria-label={title + (originLabel ? ', ' + originLabel : '') + (list.length ? uiText(", recent conversations") : '')} title={list.length ? (originLabel ? uiText("{0} · Recent conversations", originLabel) : uiText("Recent conversations")) : undefined} onClick={() => show(!open)}>
      {mark && <ProviderMark name={mark} size={15} />}<strong>{title}</strong>{originLabel && <span className="conv-origin-tag">{originLabel}</span>}{list.length > 0 && <span className="conversation-title-chevron"><Icon name="chevron" size={11} /></span>}
    </button>
    {open && <div ref={menu} className="menu-pop history-pop" role="dialog" aria-label={uiText("Recent conversations")} onKeyDown={key}>
      {recent.length > 6 && <div className="model-search"><Icon name="search" size={14} /><input aria-label={uiText("Search conversations")} placeholder={uiText("Search conversations")} value={query} spellCheck={false} autoComplete="off" onChange={event => setQuery(event.target.value)} /></div>}
      <div className="history-list">
        {shown.map(c => <button key={c.id} data-item className="history-row" aria-current={c.id === openId ? 'true' : undefined} onClick={() => { show(false); onOpen(c.id); }}>
          {c.mark ? <ProviderMark name={c.mark} size={14} /> : <span className="history-mark" aria-hidden="true" />}
          <span className="history-text"><strong>{c.title}</strong><span>{c.meta}{c.originLabel ? ' · ' + c.originLabel : ''}</span></span>
          {c.id === openId && <span className="history-check"><Icon name="check" size={14} /></span>}
        </button>)}
        {!shown.length && <p className="model-none">{uiText("No conversation matches “")}{query.trim()}”.</p>}
      </div>
      {onAll && <><div className="menu-divider" role="separator" />
        <button data-item className="menu-row" onClick={() => { setOpen(false); onAll(); }}><span className="menu-label">{uiText("All conversations")}</span><span className="menu-value"><span>{list.length}</span></span><Icon name="chevron" size={12} /></button></>}
    </div>}
  </div>;
}

// replayAt shows the open conversation as it stood at that moment, in step with its Studio;
// onStarted names the conversation a message went to once the service has it.
// The selected marks a message carried, as its sender sees them under their words.
function figureNote(brief: any) {
  if (!brief) return null;
  // A cell's plot is named by its number; a saved figure by its file.
  const where = brief.plot !== undefined ? uiText("plot {0}{1}", brief.plot, brief.cell ? (" " + uiText("of cell") + " ") + brief.cell : '') : `${brief.path ?? uiText("a saved figure")}${brief.cell ? (uiText(", saved by cell") + " ") + brief.cell : ''}`;
  return <small className="turn-place">{brief.unavailable ? uiText("Rho couldn't read this figure selection") : uiText("{0} selected mark{1} · {2}", brief.count, brief.count === 1 ? '' : 's', where)}</small>;
}
export function AgentConversation({ snapshot, client, uiContext, panelDraft, removePanel, notesTitles, attachment, onDetach, selectedId, onSelected, onOpen, onSent, onStarted, onClose, onAll, onShown, tasksBeside = false, replayOf, replayAt: replaying = null, onNow, sessions, files, values, remotePlaces, kernelPlaces, onOpenServers, onManageAgents, onOpenActivity, activeAgentsCount = 0, onPath, onReviewPath, insertSkill, onInsertedSkill, question, onInsertedQuestion }: {
  snapshot: WorkspaceSnapshot; client: BrowserClient; selectedId?: string | null; onSelected?: () => void; onOpen?: (id: string | null) => void;
  notesTitles?: ReadonlyMap<string, string>;
  // The conversation on show, said whenever it changes and null when the panel goes; and whether the
  // conversations are listed beside this panel with their own New, which the header then leaves out.
  onShown?: (id: string | null) => void; tasksBeside?: boolean; onSent?: () => void; onStarted?: (conversationId: string) => void; onClose?: () => void; onAll?: () => void;
  replayOf?: string | null; replayAt?: number | null; onNow?: () => void;
  // Every Agent session in the project folder (agent.sessions.list), and opening a file it names.
  sessions?: ExternalSummary[];
  files?: readonly ProjectFile[];
  values?: LiveValues | null;
  remotePlaces?: readonly RemotePlaceRef[];
  kernelPlaces?: KernelEnvironmentsState;
  onOpenServers?: () => void;
  onManageAgents?: () => void;
  onOpenActivity?: () => void;
  activeAgentsCount?: number;
  onPath?: (path: string) => void;
  onReviewPath?: (path: string) => void;
  uiContext?: UiLocation;
  panelDraft?: PanelDraft | null;
  removePanel?: (draft: PanelDraft) => void;
  // Marks selected in a figure that go with the next message (uiContext names them), and dropping them.
  attachment?: { label: string; count: number } | null; onDetach?: () => void;
  // A skill chosen on the Skills page ("Use in chat") to insert into the composer.
  insertSkill?: { name: string; seq: number } | null; onInsertedSkill?: () => void;
  question?: { message: string } | null; onInsertedQuestion?: () => void;
}) {
  const projectId = snapshot.project.id, openKey = 'rho.conversation.open.v1:' + projectId;
  const [openId, setOpenId] = useState<string | null>(() => selectedId ? (selectedId === 'new' ? null : selectedId) : stored(openKey));
  const panel = openId && openId === panelDraft?.conversationId ? panelDraft : null;
  const draftKey = 'rho.conversation.draft.v1:' + projectId + ':' + (openId ?? 'new'), pendingKey = 'rho.conversation.pending.v1:' + projectId;
  const queueKey = 'rho.conversation.queue.v1:' + projectId + ':' + (openId ?? 'new');
  const [draft, setDraft] = useState(() => stored(draftKey) ?? '');
  const [pending, setPending] = useState<Pending | null>(() => { try { return JSON.parse(stored(pendingKey) ?? 'null'); } catch { return null; } });
  const [read, setRead] = useState<Read | null>(null), [busy, setBusy] = useState(false), [problem, setProblem] = useState(''), [unconfirmed, setUnconfirmed] = useState(false);
  const settings = useAgentSettings(client, projectId), [configuring, setConfiguring] = useState(false);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [following, setFollowing] = useState(true), [unseen, setUnseen] = useState(false), [scrolled, setScrolled] = useState(false);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [gaugeOpen, setGaugeOpen] = useState(false);
  const [envPickerOpen, setEnvPickerOpen] = useState(false);
  const [manualPlaceId, setManualPlaceId] = useState<string | null>(() => loadConversationEnv(projectId, selectedId ? (selectedId === 'new' ? null : selectedId) : stored(openKey)));
  const [dismissedFailureKey, setDismissedFailureKey] = useState<string | null>(null);
  // Alma-grade interactive features: @ context references, quote-reply, queue, stash, in-chat find, turn rail, fold-all, inline rename.
  const [refs, setRefs] = useState<ContextRefItem[]>([]);
  const [refPickerOpen, setRefPickerOpen] = useState(false);
  const [refPickerQuery, setRefPickerQuery] = useState('');
  const [dismissedAtKey, setDismissedAtKey] = useState<string | null>(null);
  const [activeRefIdx, setActiveRefIdx] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [replyQuote, setReplyQuote] = useState<ReplyQuote | null>(null);
  const [queue, setQueue] = useState<QueuedMessage[]>(() => loadQueue(queueKey));
  const [stash, setStash] = useState<StashEntry[]>(() => loadStash());
  const [stashOpen, setStashOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findCursor, setFindCursor] = useState(0);
  const [visibleTurnIdx, setVisibleTurnIdx] = useState(0);
  const [jumpHitIdx, setJumpHitIdx] = useState<number | null>(null);
  const [workFoldAll, setWorkFoldAll] = useState<{ seq: number; open: boolean } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const historyIdxRef = useRef<number | null>(null), historyStashRef = useRef('');
  const sectionRef = useRef<HTMLElement>(null), turnsRef = useRef<HTMLOListElement>(null), fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0), prevAnsweringRef = useRef(false), sendNextAfterStopRef = useRef(false), renameIme = useImeGuard();
  const replayAt = replaying !== null && openId === replayOf ? replaying : null;
  const list = snapshot.conversations ?? [];
  // Every conversation here, whichever window its session began in: Rho's own, then the sessions
  // of the project folder that no conversation here continues yet.
  const when = (state: string, lastAt: string) => state === 'running' ? uiText("Answering now") : state === 'unknown' ? uiText("Outcome unknown") : day(lastAt);
  const originTagOf = (c: { client: string; backend?: string; adapter?: { name: string } | null; origin?: { producer: string; mode?: string } | null }) => {
    if (!c.origin?.producer) return null;
    const fromAgent = workAgent(c.origin.producer);
    const runAgent = conversationAgentName(c);
    if (fromAgent === runAgent) return null;
    return uiText("From {0}", fromAgent);
  };
  const listed: Listed[] = [
    ...list.filter(c => !c.trashedAt).map(c => ({ id: c.conversationId, title: customConversationTitle(projectId, c.conversationId) || notesTitles?.get(c.conversationId) || c.agentTitle || c.title, mark: conversationAgentName(c), originLabel: originTagOf(c), lastAt: c.lastAt, meta: when(c.state, c.lastAt) + ' · ' + c.turns + ' ' + (c.turns === 1 ? 'message' : 'messages') })),
    ...(sessions ?? []).filter(s => !s.conversationId).map(s => ({ id: s.id, title: customConversationTitle(projectId, s.id) || notesTitles?.get(s.id) || s.title, mark: sessionAgent(s), originLabel: null, lastAt: s.lastAt, meta: when(s.state, s.lastAt) })),
  ];
  const summary = list.find(c => c.conversationId === openId);
  const openClient = summary?.client ?? read?.conversation.client;
  const openBackend = backendOf(openClient, summary?.backend ?? read?.conversation.backend);
  // An Agent session opened before Rho continues it, or the session a Rho conversation uses.
  const sessionOpen = !!openId && openId.startsWith('x-');
  const session = (sessionOpen ? sessions?.find(s => s.id === openId) : openId ? sessions?.find(s => s.conversationId === openId) : null) ?? null;
  const [outside, setOutside] = useState<{ id: string; turns: SessionTurn[]; earlier: boolean } | null>(null), [copy, setCopy] = useState(false), [handoff, setHandoff] = useState(false);
  const openConv = summary ?? read?.conversation ?? null;
  const rawAgentName = sessionOpen
    ? (session ? sessionAgent(session) : 'Agent')
    : openId
      ? (openConv ? conversationAgentName(openConv) : 'Agent')
      : settings.name(settings.backend);
  const agentName = rawAgentName === 'Agent' ? 'Agent' : agentDisplayName(rawAgentName);
  const mark = sessionOpen ? (session ? sessionAgent(session) : null) : agentName === 'Agent' ? null : agentName;
  const activeOriginLabel = !sessionOpen && (summary || read?.conversation) ? originTagOf(summary ?? read!.conversation) : null;
  const end = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null), composerBoxRef = useRef<HTMLDivElement>(null), gaugeBtnRef = useRef<HTMLButtonElement>(null), ime = useImeGuard();
  useOutside(gaugeOpen, composerBoxRef, () => setGaugeOpen(false));
  useEffect(() => {
    if (!gaugeOpen) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !isImeComposing(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setGaugeOpen(false);
        gaugeBtnRef.current?.focus({ preventScroll: true });
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [gaugeOpen]);
  const localSkills = useLocalAgentSkills(client, snapshot, true);
  const [caret, setCaret] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(null);
  const [activeSuggestion, setActiveSuggestion] = useState(0);
  useEffect(() => {
    setDraft(stored(draftKey) ?? '');
    setQueue(loadQueue(queueKey));
    historyIdxRef.current = null;
    setComposerExpanded(false);
    setGaugeOpen(false);
    setEnvPickerOpen(false);
    setManualPlaceId(loadConversationEnv(projectId, openId));
    setDismissedFailureKey(null);
    setRefs([]);
    setReplyQuote(null);
    setRefPickerOpen(false);
    setFindOpen(false);
    setFindQuery('');
    setFindCursor(0);
    setWorkFoldAll(null);
    setRenaming(false);
    sendNextAfterStopRef.current = false;
  }, [draftKey, queueKey, projectId, openId]);
  useEffect(() => { saveQueue(queueKey, queue); }, [queueKey, queue]);
  // 'new' asks for the composer of a new conversation.
  useEffect(() => { if (selectedId) { open(selectedId === 'new' ? null : selectedId); onSelected?.(); if (selectedId === 'new') setTimeout(() => input.current?.focus()); } }, [selectedId]);
  // The session's own record, read again whenever it grows.
  useEffect(() => {
    const target = session?.id;
    if (!target) { setOutside(null); return; }
    let current = true;
    client.call('agent.sessions.read', { projectId, session: target, limit: 50 }).then(value => { if (current) setOutside({ id: target, turns: value.turns, earlier: value.first > 0 || value.session.omittedTurns > 0 }); },
      () => { if (current) setOutside(kept => kept?.id === target ? kept : null); });
    return () => { current = false; };
  }, [session?.id, session?.sourceCursor, session?.lastAt, session?.state]);
  useEffect(() => { setCopy(false); setHandoff(false); }, [openId]);
  useConversationDelta(client, projectId, openId, read, setRead);
  // The open conversation is read again whenever its recorded version changes.
  useEffect(() => {
    if (!openId || openId.startsWith('x-')) { setRead(null); return; }
    let current = true;
    readWindow(client, projectId, openId, 50, read).then(value => { if (current) { setRead(value); setProblem(''); } }, error => {
      if (!current) return;
      if (error instanceof BrowserApiError && error.error.kind === 'not_found') { open(null); setProblem(uiText("This conversation is not available in this project. Nothing was started.")); return; }
      setProblem(uiText("Rho couldn't load this conversation — your history is safe on disk; refresh to retry."));
    });
    return () => { current = false; };
  }, [client, projectId, openId, summary?.version, snapshot.refreshBase]);
  // Follow only while the person is at the end of the panel. A scroll away keeps what they
  // are reading in place; unseen activity waits behind the composer's way back.
  useEffect(() => {
    const parent = scrollParent(end.current);
    if (!parent) return;
    const onScroll = () => {
      const near = parent.scrollHeight - parent.scrollTop - parent.clientHeight <= 64;
      setFollowing(near);
      setScrolled(parent.scrollTop > 10);
      if (near) setUnseen(false);
      // Track the turn currently in view for the right-edge outline rail.
      const listEl = turnsRef.current;
      if (listEl) {
        const parentRect = parent.getBoundingClientRect();
        const anchorY = parentRect.top + Math.min(180, parentRect.height * 0.28);
        const turnNodes = listEl.querySelectorAll<HTMLElement>('[data-turn-idx]');
        let chosenIdx = near ? Math.max(0, turnNodes.length - 1) : 0;
        if (!near) {
          for (const node of turnNodes) {
            const r = node.getBoundingClientRect();
            const idx = Number(node.dataset.turnIdx);
            if (r.top <= anchorY) chosenIdx = idx;
            else break;
          }
        }
        setVisibleTurnIdx(chosenIdx);
      }
    };
    onScroll();
    parent.addEventListener('scroll', onScroll, { passive: true });
    return () => parent.removeEventListener('scroll', onScroll);
  }, [openId]);
  const seen = useRef('');
  useLayoutEffect(() => {
    const version = [read?.conversation.version, read?.turns.at(-1)?.steps.length, read?.turns.at(-1)?.steps.at(-1)?.text?.length].join('/');
    const parent = scrollParent(end.current);
    // A replay keeps its moment in view.
    if (following || replayAt !== null) {
      if (parent) parent.scrollTop = parent.scrollHeight; else end.current?.scrollIntoView({ block: 'end' });
      seen.current = version; setUnseen(false);
    } else if (seen.current !== version) setUnseen(true);
  }, [read, openId, following, replayAt]);
  function open(id: string | null) { setOpenId(id); store(openKey, id); onOpen?.(id); setProblem(''); setFollowing(true); setUnseen(false); }
  useEffect(() => { onShown?.(openId); return () => onShown?.(null); }, [openId]);
  function edit(text: string) { setDraft(text); if (!store(draftKey, text)) setProblem(uiText("Browser storage couldn't save this draft — send or copy it before closing this panel.")); }
  function askAgain(text: string) { setFollowing(true); edit(text); input.current?.focus(); }
  const last = read?.turns.at(-1), answering = !!openId && (last?.state === 'running' || summary?.state === 'running');
  const defaultPlaceId = kernelPlaces ? defaultPlaceIdOf(kernelPlaces.use) : 'local';
  const validManualPlace = manualPlaceId && (manualPlaceId === 'local' || kernelPlaces?.places.some(p => p.placeId === manualPlaceId)) ? manualPlaceId : null;
  const selectedPlaceId = validManualPlace ?? defaultPlaceId;
  const isManualEnv = Boolean(validManualPlace);
  function chooseExecutionEnv(placeId: string, manual: boolean) {
    const next = manual ? placeId : null;
    setManualPlaceId(next);
    saveConversationEnv(projectId, openId, next);
    setDismissedFailureKey(null);
  }
  const detectedHostFailure = useMemo(
    () => (kernelPlaces?.enabled ? detectHostFailure(selectedPlaceId, kernelPlaces.places, last) : null),
    [kernelPlaces?.enabled, kernelPlaces?.places, selectedPlaceId, last],
  );
  const hostFailure = detectedHostFailure && detectedHostFailure.key !== dismissedFailureKey ? detectedHostFailure : null;
  // The request identity is chosen once, kept until the service answers, and reused by Retry,
  // so a lost reply never turns one message into two.
  async function deliver(next: Pending) {
    setBusy(true); setProblem(''); setUnconfirmed(false);
    setPending(next); store(pendingKey, JSON.stringify(next));
    try {
      const reply = next.kind === 'start'
        ? await client.call('conversation.start', { projectId, changeId: next.changeId, text: next.text, ...(next.uiContext ? { uiContext: next.uiContext } : {}), ...(next.backend ? { backend: next.backend } : {}), ...(next.continue ? { continue: next.continue } : {}) })
        : await client.call('conversation.send', { projectId, conversationId: next.conversationId!, changeId: next.changeId, text: next.text, ...(next.uiContext ? { uiContext: next.uiContext } : {}), ...(next.continuationOf ? { continuationOf: next.continuationOf } : {}) });
      setPending(null); store(pendingKey, null);
      if (!next.continuationOf) { store(draftKey, null); setDraft(''); }
      if (panel && next.uiContext?.panelSelection === panel.selection) removePanel?.(panel);
      if (next.kind === 'start' && validManualPlace) {
        saveConversationEnv(projectId, reply.conversation.conversationId, validManualPlace);
        saveConversationEnv(projectId, null, null);
      }
      onStarted?.(reply.conversation.conversationId);
      if (next.kind === 'start') { if (next.continue) store('rho.conversation.draft.v1:' + projectId + ':' + next.continue.session, null); open(reply.conversation.conversationId); }
      else setRead(current => current && current.conversation.conversationId === reply.conversation.conversationId ? { ...current, conversation: reply.conversation, turns: [...current.turns.filter(t => t.id !== reply.turn.id), reply.turn] } : current);
    } catch (error) {
      if (error instanceof BrowserApiError) {
        // Refused: nothing was started. The words go back into the box.
        setPending(null); store(pendingKey, null); if (!next.continuationOf) { setDraft(next.text); store(draftKey, next.text); } setProblem(error.message);
      } else setUnconfirmed(true);
    } finally { setBusy(false); }
  }
  const useContextFork = Boolean(sessionOpen && session && (!session.continueWith || handoff));
  const waiting = pending && (pending.kind === 'start' ? (pending.continue ? pending.continue.session === openId : !openId) : pending.conversationId === openId) ? pending : null;
  const blocked = sessionOpen && (!session || (!useContextFork && !!session.open && !copy));
  function dispatchText(payload: string) {
    const clean = payload.trim() ? payload : '';
    if (!clean || panel?.problem) return;
    const includeEnv = Boolean(kernelPlaces?.enabled && (isManualEnv || selectedPlaceId !== 'local'));
    const envCtx: UiLocation | undefined = uiContext
      ? { ...uiContext, ...(includeEnv ? { executionPlace: selectedPlaceId } : {}) }
      : (includeEnv ? { page: 'overview', executionPlace: selectedPlaceId } : undefined);
    const location = panel?.selection && envCtx ? { ...envCtx, panelSelection: panel.selection } : envCtx;
    setFollowing(true); setUnseen(false); setComposerExpanded(false); historyIdxRef.current = null; onSent?.();
    void deliver(sessionOpen
      ? {
          kind: 'start',
          changeId: 'm-' + crypto.randomUUID(),
          text: clean,
          uiContext: envCtx,
          ...(useContextFork ? { backend: settings.backend } : {}),
          continue: useContextFork
            ? { session: openId!, copy: true, mode: 'context-fork' }
            : { session: openId!, copy, mode: 'native' },
        }
      : openId ? { kind: 'send', conversationId: openId, changeId: 'm-' + crypto.randomUUID(), text: clean, uiContext: location } : { kind: 'start', changeId: 'm-' + crypto.randomUUID(), text: clean, uiContext: envCtx });
    if (attachment) onDetach?.();
  }
  function send() {
    const payload = buildMessagePayload(draft, refs, replyQuote);
    if (!payload || panel?.problem) return;
    if (answering && openId && !sessionOpen) {
      // Alma composer_queue.go: queue follow-up while Agent is answering!
      setQueue(prev => [...prev, { id: 'q-' + crypto.randomUUID(), text: payload, refs: refs.length ? [...refs] : undefined, createdAt: Date.now() }]);
      store(draftKey, null);
      setDraft('');
      setRefs([]);
      setReplyQuote(null);
      setComposerExpanded(false);
      historyIdxRef.current = null;
      return;
    }
    setRefs([]);
    setReplyQuote(null);
    dispatchText(payload);
  }
  function sendNextQueued() {
    if (!queue.length || !openId || busy || waiting || blocked) return;
    if (answering) {
      sendNextAfterStopRef.current = true;
      void stop();
      return;
    }
    const [head, ...rest] = queue;
    setQueue(rest);
    dispatchText(head!.text);
  }
  // Auto-dispatch the next queued follow-up once the active turn finishes (or after explicit Stop & send).
  useEffect(() => {
    const wasAnswering = prevAnsweringRef.current;
    prevAnsweringRef.current = answering;
    if (!wasAnswering || answering) return;
    if (!openId || sessionOpen || busy || waiting || blocked || !queue.length) {
      sendNextAfterStopRef.current = false;
      return;
    }
    const forced = sendNextAfterStopRef.current;
    sendNextAfterStopRef.current = false;
    if (forced || last?.state === 'completed') {
      const [head, ...rest] = queue;
      setQueue(rest);
      dispatchText(head!.text);
    }
  }, [answering, last?.state, openId, sessionOpen, busy, waiting, blocked, queue.length]);
  function stashCurrentOrToggle() {
    const trimmed = draft.trim();
    if (trimmed) {
      const entry: StashEntry = { id: 's-' + crypto.randomUUID(), text: trimmed, at: Date.now() };
      const next = [entry, ...stash].slice(0, 20);
      setStash(next);
      saveStash(next);
      edit('');
      setStashOpen(false);
      return;
    }
    if (stash.length === 1) {
      const only = stash[0]!;
      const next = stash.slice(1);
      setStash(next);
      saveStash(next);
      edit(only.text);
      setStashOpen(false);
      requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
      return;
    }
    if (stash.length > 1) setStashOpen(v => !v);
  }
  function restoreStash(id: string) {
    const target = stash.find(e => e.id === id);
    if (!target) return;
    const next = stash.filter(e => e.id !== id);
    setStash(next);
    saveStash(next);
    const merged = draft.trim() ? draft.trimEnd() + '\n\n' + target.text : target.text;
    edit(merged);
    setStashOpen(false);
    requestAnimationFrame(() => {
      input.current?.focus({ preventScroll: true });
      input.current?.setSelectionRange(merged.length, merged.length);
    });
  }
  function deleteStash(id: string) {
    const next = stash.filter(e => e.id !== id);
    setStash(next);
    saveStash(next);
    if (!next.length) setStashOpen(false);
  }
  function startQuote(author: string, excerpt: string, turnId?: string) {
    const clean = excerpt.trim().replace(/\n{3,}/g, '\n\n').slice(0, 500);
    if (!clean) return;
    setReplyQuote({ author, excerpt: clean, turnId });
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  }
  function continueWork(turn: Turn) {
    if (!openId || busy || pending || answering || !agentTurnLimit(turn)) return;
    setFollowing(true); setUnseen(false); onSent?.();
    void deliver({ kind: 'send', conversationId: openId, changeId: 'm-' + crypto.randomUUID(), continuationOf: turn.id, uiContext,
      text: 'Continue the unfinished work from the original task. First inspect the retained results and the state of any work that may still be running. Do not repeat completed actions merely to recover context. Finish what remains and report any uncertainty.' });
  }
  // A setting of the open conversation, for its next messages.
  async function configure(configId: string, value: SettingValue) {
    if (!openId) return;
    setConfiguring(true); setProblem('');
    try {
      const reply = await client.call('conversation.configure', { projectId, conversationId: openId, configId, value });
      setRead(current => current && current.conversation.conversationId === reply.conversation.conversationId ? { ...current, conversation: reply.conversation, observation: reply.observation, config: reply.config } : current);
    } catch (error) { setProblem(error instanceof Error ? error.message : uiText("Rho couldn't update that Agent setting — try again.")); }
    finally { setConfiguring(false); }
  }
  async function stop() {
    if (!openId || !last) return;
    try { const reply = await client.call('conversation.stop', { projectId, conversationId: openId, turnId: last.id }); setRead(current => current ? { ...current, turns: current.turns.map(t => t.id === reply.turn.id ? reply.turn : t) } : current); }
    catch (error) { setProblem(error instanceof Error ? error.message : uiText("Rho couldn't confirm the stop request — refresh to check whether the Agent stopped.")); }
  }
  const text = waiting ? waiting.text : draft;
  // The box grows with what is written, up to about ten lines, then scrolls.
  useLayoutEffect(() => {
    const box = input.current;
    if (!box) return;
    if (composerExpanded) { box.style.height = ''; return; }
    // A sheet's children mount before showModal(). Measuring a closed
    // dialog would collapse a populated prompt to the two padding pixels.
    let measured = 0;
    const fit = () => {
      const width = box.offsetWidth;
      if (!width || width === measured) return;
      measured = width;
      box.style.height = 'auto';
      box.style.height = Math.min(box.scrollHeight + 2, 220) + 'px';
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [text, openId, composerExpanded]);
  const title = (openId && (customConversationTitle(projectId, openId) || notesTitles?.get(openId))) || (sessionOpen ? session?.title ?? uiText("Agent session") : summary?.agentTitle || summary?.title || read?.conversation.title || uiText("Conversation"));
  const turns = replayAt === null ? read?.turns : read?.turns.flatMap(turn => { const then = turnAt(turn, replayAt); return then ? [then] : []; });
  // Messages of the session that Rho did not send: before Rho continued it, or from another window
  // between and after Rho's own, in the order they were sent.
  const where = session ? sessionWhere(session) : uiText("another window");
  // Each of Rho's messages is the session's turn with the same words, sent after it.
  const covered = new Set<string>();
  for (const r of read?.turns ?? []) {
    const words = r.text.trim(), from = Date.parse(r.sentAt) - 5000;
    const match = outside?.turns.find(t => !covered.has(t.id) && Date.parse(t.at) >= from && (t.prompt.trim() === words || t.prompt.includes(words)));
    if (match) covered.add(match.id);
  }
  const firstShown = read && read.first > 0 ? Date.parse(read.turns[0]?.sentAt ?? '') : -Infinity;
  const others = outside ? outside.turns.filter(t => sessionOpen || (!covered.has(t.id) && Date.parse(t.at) > firstShown)).flatMap(t => { const shown = externalTurnAt(t, replayAt); return shown ? [shown] : []; }) : [];
  const items: Array<{ at: number; rho?: Turn; outside?: SessionTurn }> = [...(turns ?? []).map(t => ({ at: Date.parse(t.sentAt), rho: t })), ...others.map(t => ({ at: Date.parse(t.at), outside: t }))].sort((a, b) => a.at - b.at);
  const hasPayload = Boolean(draft.trim() || refs.length > 0);
  const canSend = !panel?.problem && !busy && !waiting && hasPayload && !blocked;
  const canQueue = Boolean(answering && openId && !sessionOpen && hasPayload && !panel?.problem && !waiting && !blocked);
  const targetAgent = targetAgentFromBackend(
    sessionOpen
      ? (useContextFork ? { backend: settings.backend } : { producer: session?.producer })
      : openId
        ? { backend: openBackend, client: openClient }
        : { backend: settings.backend },
  );
  const activeAgentDisplay = sessionOpen && useContextFork ? settings.name(settings.backend) : agentName;
  const rawTrigger: ComposerTrigger | null = !waiting && !blocked && !pickerOpen && !refPickerOpen ? detectComposerTrigger(text, caret) : null;
  const triggerKey = rawTrigger ? `${rawTrigger.from}:${rawTrigger.sigil}:${rawTrigger.query}` : null;
  const activeTrigger = rawTrigger && dismissedTriggerKey !== triggerKey ? rawTrigger : null;
  const acMode: 'trigger' | 'picker' | null = pickerOpen ? 'picker' : activeTrigger ? 'trigger' : null;
  const { items: acItems, total: acTotal } = useComposerSuggestions({
    targetAgent,
    observedCommands: read?.observation?.commands?.items,
    localSkills: localSkills.list?.skills,
    snapshot,
    query: acMode === 'picker' ? pickerQuery : (activeTrigger?.query ?? ''),
    sigil: acMode === 'trigger' ? activeTrigger?.sigil ?? null : null,
  });
  const acOpen = Boolean(acMode && (acMode === 'picker' || acItems.length > 0 || localSkills.loading));
  const safeActiveIndex = acItems.length ? Math.min(activeSuggestion, acItems.length - 1) : 0;

  // Alma `@` context reference picker (files, live variables, remote servers, conversations).
  const rawAtTrigger: AtTrigger | null = !waiting && !blocked && !acOpen && !refPickerOpen ? detectAtTrigger(text, caret) : null;
  const atKey = rawAtTrigger ? `${rawAtTrigger.from}:${rawAtTrigger.query}` : null;
  const activeAtTrigger = rawAtTrigger && dismissedAtKey !== atKey ? rawAtTrigger : null;
  const atMode: 'trigger' | 'picker' | null = refPickerOpen ? 'picker' : activeAtTrigger ? 'trigger' : null;
  const refCandidates = useMemo(() => (atMode ? buildContextRefCandidates({
    files,
    values,
    remotePlaces,
    conversations: listed,
    currentConversationId: openId,
    query: atMode === 'picker' ? refPickerQuery : (activeAtTrigger?.query ?? ''),
  }) : []), [atMode, files, values, remotePlaces, listed, openId, refPickerQuery, activeAtTrigger?.query]);
  const atOpen = Boolean(atMode && (atMode === 'picker' || refCandidates.length > 0));
  const safeRefIndex = refCandidates.length ? Math.min(activeRefIdx, refCandidates.length - 1) : 0;
  const selectedRefIds = useMemo(() => new Set(refs.map(r => r.id)), [refs]);

  useEffect(() => { setActiveSuggestion(0); }, [triggerKey, pickerQuery, acMode]);
  useEffect(() => { if (!rawTrigger && dismissedTriggerKey) setDismissedTriggerKey(null); }, [rawTrigger, dismissedTriggerKey]);
  useEffect(() => { setActiveRefIdx(0); }, [atKey, refPickerQuery, atMode]);
  useEffect(() => { if (!rawAtTrigger && dismissedAtKey) setDismissedAtKey(null); }, [rawAtTrigger, dismissedAtKey]);

  function selectContextRef(item: ContextRefItem) {
    setRefs(prev => prev.some(r => r.id === item.id) ? prev : [...prev, item]);
    if (atMode === 'trigger' && activeAtTrigger) {
      const stripped = stripAtTrigger(text, activeAtTrigger);
      edit(stripped.nextValue);
      setCaret(stripped.nextCaret);
      requestAnimationFrame(() => {
        input.current?.focus({ preventScroll: true });
        input.current?.setSelectionRange(stripped.nextCaret, stripped.nextCaret);
      });
    } else {
      requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
    }
    setRefPickerOpen(false);
    setRefPickerQuery('');
    setDismissedAtKey(null);
  }
  async function attachFileList(fileList: FileList | null | undefined) {
    if (!fileList || !fileList.length) return;
    const added = await readDroppedFilesToRefs(fileList, files);
    if (!added.length) return;
    setRefs(prev => {
      const seenIds = new Set(prev.map(r => r.id));
      const merged = [...prev];
      for (const item of added) {
        if (!seenIds.has(item.id)) { seenIds.add(item.id); merged.push(item); }
      }
      return merged;
    });
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  }

  // Turn outline rail entries + in-conversation Find matches + Markdown export source.
  const turnSummaries = useMemo(() => items.map((entry, idx) => {
    if (entry.outside) {
      const t = entry.outside;
      const workHaystack = [
        ...t.messages.map(m => m.text),
        ...t.tools.map(tl => [tl.name, tl.detail, tl.output].filter(Boolean).join(' ')),
      ].join('\n');
      return {
        key: 'o-' + t.id,
        index: idx,
        prompt: t.prompt,
        answer: t.reply ?? '',
        workText: workHaystack,
        hasWork: t.tools.length > 0 || t.messages.length > 0,
        toolCount: t.tools.length,
        timeLabel: clock(t.at),
        length: t.prompt.length + (t.reply?.length ?? 0),
      };
    }
    const t = entry.rho!;
    const textSteps = t.steps.filter(s => s.kind === 'text').map(s => s.text ?? '');
    const answerText = textSteps.at(-1) ?? '';
    const toolSteps = t.steps.filter(s => s.kind === 'tool');
    const workHaystack = [
      ...textSteps.slice(0, -1),
      ...toolSteps.map(s => [s.tool, s.detail, s.operation, s.output?.text].filter(Boolean).join(' ')),
    ].join('\n');
    return {
      key: t.id,
      index: idx,
      prompt: t.text,
      answer: answerText,
      workText: workHaystack,
      hasWork: toolSteps.length > 0 || textSteps.length > 1 || (t.permissions?.length ?? 0) > 0,
      toolCount: toolSteps.length,
      timeLabel: clock(t.sentAt),
      length: t.text.length + answerText.length,
    };
  }), [items]);

  const turnRailEntries: TurnRailEntry[] = useMemo(() => turnSummaries.map(s => ({
    key: s.key,
    index: s.index,
    prompt: s.prompt.replace(/\s+/g, ' ').slice(0, 120),
    answer: s.answer.replace(/[#`*_\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140),
    timeLabel: s.timeLabel,
    toolCount: s.toolCount,
    length: s.length,
  })), [turnSummaries]);

  const { findMatches, findWorkMatchKeys } = useMemo(() => {
    const q = foldFind(findQuery.trim());
    if (!findOpen || !q) return { findMatches: [] as number[], findWorkMatchKeys: new Set<string>() };
    const matched: number[] = [];
    const workKeys = new Set<string>();
    for (const s of turnSummaries) {
      const inMain = foldFind(s.prompt).includes(q) || foldFind(s.answer).includes(q);
      const inWork = foldFind(s.workText).includes(q);
      if (inMain || inWork) {
        matched.push(s.index);
        if (inWork && !inMain) workKeys.add(s.key);
      }
    }
    return { findMatches: matched, findWorkMatchKeys: workKeys };
  }, [findOpen, findQuery, turnSummaries]);

  const safeFindCursor = findMatches.length ? ((findCursor % findMatches.length) + findMatches.length) % findMatches.length : 0;
  const activeFindTurnIdx = findMatches.length ? findMatches[safeFindCursor]! : null;
  const findMatchSet = useMemo(() => new Set(findMatches), [findMatches]);
  const hasAnyWork = useMemo(() => turnSummaries.some(s => s.hasWork), [turnSummaries]);

  function jumpToTurn(idx: number) {
    setFollowing(false);
    const el = turnsRef.current?.querySelector<HTMLElement>(`[data-turn-idx="${idx}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setVisibleTurnIdx(idx);
      setJumpHitIdx(idx);
      setTimeout(() => setJumpHitIdx(cur => cur === idx ? null : cur), 850);
    }
  }
  useEffect(() => {
    if (activeFindTurnIdx === null) return;
    const el = turnsRef.current?.querySelector<HTMLElement>(`[data-turn-idx="${activeFindTurnIdx}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [activeFindTurnIdx, safeFindCursor]);

  // ⌘F / Ctrl+F inside the Agent panel opens Find in conversation (Alma ux12_find.go).
  useEffect(() => {
    if (!openId) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        const active = document.activeElement;
        if (active && sectionRef.current?.contains(active)) {
          e.preventDefault();
          setFindOpen(true);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openId]);

  function copyConversationMd() {
    const md = formatConversationMarkdown(title, agentName, turnSummaries);
    void navigator.clipboard?.writeText(md).catch(() => {});
  }
  function exportConversationMd() {
    const md = formatConversationMarkdown(title, agentName, turnSummaries);
    const slug = (title || 'conversation').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5_-]+/gi, '-').replace(/^-|-$/g, '').slice(0, 60) || 'conversation';
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function commitRename() {
    if (!openId) { setRenaming(false); return; }
    const next = renameDraft.trim();
    if (next && next !== title) renameConversationTitle(projectId, openId, next);
    setRenaming(false);
  }
  useEffect(() => {
    if (!question || selectedId) return;
    if (waiting || blocked) {
      setProblem(uiText("This conversation cannot accept a draft right now. Open a new conversation and ask again."));
      onInsertedQuestion?.();
      return;
    }
    // Keep existing text intact and let a second click return to the same question.
    const start = draft.indexOf(question.message);
    const prefix = draft ? draft + '\n\n' : '';
    const pos = start < 0 ? prefix.length : start;
    if (start < 0) edit(prefix + question.message);
    setCaret(pos);
    setPickerOpen(false);
    onInsertedQuestion?.();
    requestAnimationFrame(() => {
      const box = input.current;
      if (!box) return;
      box.focus();
      box.scrollTop = 0;
      box.setSelectionRange(pos, pos);
    });
  }, [question, selectedId]);
  useEffect(() => {
    if (!insertSkill?.name) return;
    const token = formatSkillToken(insertSkill.name, targetAgent, 'skill');
    if (!token) return;
    const box = input.current;
    const pos = box ? (box.selectionStart ?? draft.length) : draft.length;
    const applied = applyComposerInsert(draft, pos, token, null);
    edit(applied.nextValue);
    setCaret(applied.nextCaret);
    setPickerOpen(false);
    setDismissedTriggerKey(null);
    onInsertedSkill?.();
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(applied.nextCaret, applied.nextCaret);
    });
  }, [insertSkill?.seq]);

  function selectSuggestion(item: ComposerSuggestion) {
    const box = input.current;
    const pos = box ? (box.selectionStart ?? caret) : caret;
    const triggerForApply = acMode === 'trigger' ? activeTrigger : null;
    const applied = applyComposerInsert(text, pos, item.insertText, triggerForApply);
    edit(applied.nextValue);
    setCaret(applied.nextCaret);
    setPickerOpen(false);
    setPickerQuery('');
    setDismissedTriggerKey(null);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(applied.nextCaret, applied.nextCaret);
    });
  }

  const resolveConversationTitle = (cid: string) => {
    const found = listed.find(item => item.id === cid);
    return found?.title ?? notesTitles?.get(cid) ?? customConversationTitle(projectId, cid) ?? null;
  };
  const totalAvailableSkills = (localSkills.list?.skills.length ?? 0) + (read?.observation?.commands?.items.filter(c => c.kind === 'skill').length ?? 0);
  const promptHistory = items.map(entry => entry.outside ? entry.outside.prompt : entry.rho?.text ?? '').filter(Boolean);
  const obsUsage = read?.observation?.usage ?? null;
  const obsShare = obsUsage && obsUsage.size > 0 ? Math.min(1, obsUsage.used / obsUsage.size) : null;
  const obsPct = obsShare !== null ? Math.round(obsShare * 100) : null;
  const obsLeft = obsUsage && obsUsage.size > 0 ? Math.max(0, obsUsage.size - obsUsage.used) : null;
  const obsTier = gaugeTier(obsPct);
  const obsSpent = obsUsage?.cost ? money(obsUsage.cost.amount, obsUsage.cost.currency) : null;
  const obsTooltip = obsUsage
    ? uiText("Context: {0} / {1} ({2}%{3}){4} — click for details", tokens(obsUsage.used), tokens(obsUsage.size), obsPct ?? 0, obsLeft !== null ? ` · ${tokens(obsLeft)} left` : '', obsSpent ? ' · ' + obsSpent : '')
    : uiText("Session details & file descriptions");
  const showExpandHint = composerExpanded || text.split('\n').length >= 3 || text.length > 140;
  const introStarters = [
    { icon: 'search' as IconName, label: uiText("Explore this project and summarize its structure and files"), prompt: `Explore ${projectName(snapshot.project)} and summarize its folder structure, key files, and current state.` },
    { icon: 'code' as IconName, label: uiText("Inspect scripts, data, or active notebook work"), prompt: 'Inspect the main scripts, data files, and any active notebook sessions in this project.' },
    { icon: 'spark' as IconName, label: uiText("Review recent work and suggest next steps"), prompt: 'Review recent analysis progress in this project and suggest concrete next steps.' },
  ];

  return <section ref={sectionRef} className="conversation" aria-label={openId ? uiText("Conversation") : uiText("New conversation")}>
    <header className="conversation-head" data-scrolled={scrolled ? 'true' : undefined}>
      {renaming && openId ? (
        <input
          className="conv-rename-input"
          autoFocus
          value={renameDraft}
          aria-label={uiText("Rename conversation")}
          onChange={e => setRenameDraft(e.target.value)}
          {...renameIme.bind}
          onBlur={() => { renameIme.bind.onBlur(); commitRename(); }}
          onKeyDown={e => {
            if (renameIme.isBlocked(e)) { if (e.key === 'Escape') e.stopPropagation(); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setRenaming(false); }
            else if (e.key === 'Enter') { e.preventDefault(); commitRename(); }
          }}
        />
      ) : (
        <ConversationSwitcher list={listed} openId={openId} title={openId ? title : uiText("New conversation")} mark={openId ? mark : null} originLabel={openId ? activeOriginLabel : null} onOpen={open} onAll={onAll} />
      )}
      {answering && <span className="conversation-head-live" aria-label={uiText("Agent is working")} title={uiText("Agent is working")} />}
      <span className="conversation-head-actions">
        {onOpenActivity && (
          <button
            type="button"
            className={'icon-button conv-activity-btn' + (activeAgentsCount > 0 ? ' has-live' : '')}
            aria-label={activeAgentsCount > 0 ? uiText("Agent Activity ({0} active)", activeAgentsCount) : uiText("Agent Activity")}
            title={uiText("Open unified Agent Activity window (all Agents & sessions)")}
            onClick={onOpenActivity}
          >
            <Icon name="spark" size={14} />
            {activeAgentsCount > 0 && <span className="conv-activity-badge">{activeAgentsCount}</span>}
          </button>
        )}
        {openId && items.length > 0 && <button type="button" className={'icon-button' + (findOpen ? ' is-active' : '')} aria-label={uiText("Find in conversation")} aria-pressed={findOpen} title={uiText("Find in conversation ({0})", isMac ? '⌘F' : 'Ctrl+F')} onClick={() => setFindOpen(v => !v)}><Icon name="search" size={14} /></button>}
        {openId && <button type="button" className="icon-button" aria-label={uiText("New conversation")} title={uiText("New conversation")} onClick={() => { open(null); setTimeout(() => input.current?.focus()); }}><Icon name="plus" size={15} /></button>}
        {(openId || onAll) && <ConversationMoreMenu
          openId={openId}
          hasTurns={items.length > 0}
          hasWork={hasAnyWork}
          allWorkExpanded={workFoldAll?.open ?? false}
          onFind={() => setFindOpen(true)}
          onToggleAllWork={() => setWorkFoldAll(prev => ({ seq: (prev?.seq ?? 0) + 1, open: !(prev?.open ?? false) }))}
          onCopyMarkdown={copyConversationMd}
          onExportMarkdown={exportConversationMd}
          onRename={openId ? () => { setRenameDraft(title); setRenaming(true); } : undefined}
          onAll={onAll}
        />}
        {onClose && <button type="button" className="icon-button" aria-label={uiText("Close Agent")} title={uiText("Close")} onClick={onClose}><Icon name="close" size={15} /></button>}
      </span>
    </header>
    <FindInConversationBar
      open={Boolean(openId && findOpen)}
      query={findQuery}
      matchCount={findMatches.length}
      activeMatch={safeFindCursor}
      onQuery={q => { setFindQuery(q); setFindCursor(0); }}
      onStep={delta => setFindCursor(c => c + delta)}
      onClose={() => { setFindOpen(false); setFindQuery(''); }}
    />
    {openId && replayAt !== null && <p className="conversation-replay" role="status"><Icon name="restore" size={13} />{uiText("Replaying ·")} <strong>{clockAt(replayAt, true)}</strong>{onNow && <button className="small-button" onClick={onNow}>{uiText("Back to now")}</button>}</p>}
    {openId ? <div className="conversation-feed-wrap">
      <ol ref={turnsRef} className={'conversation-turns' + (turnRailEntries.length >= 2 ? ' has-rail' : '')} aria-label={uiText("Messages")}>
        {(read?.first ?? 0) > 0 && <li className="turn-note">{read!.first} {uiText("earlier")} {read!.first === 1 ? uiText("message is") : uiText("messages are")} {uiText("kept but not shown.")}</li>}
        {sessionOpen && outside?.earlier && <li className="turn-note">{uiText("Earlier messages of this session are not shown.")} {agentName} {uiText("keeps them.")}</li>}
        {sessionOpen && !outside && <li className="turn-note">{session ? uiText("Reading this session…") : uiText("Looking for this session in the project folder…")}</li>}
        {items.map((entry, idx) => {
          const prev = idx > 0 ? items[idx - 1] : null;
          const showDay = Boolean(prev && Number.isFinite(entry.at) && Number.isFinite(prev.at) && new Date(entry.at).toDateString() !== new Date(prev.at).toDateString());
          const isLatest = idx === items.length - 1;
          const itemKey = entry.outside ? 'o-' + entry.outside.id : entry.rho?.id ?? String(idx);
          const isMatch = findMatchSet.has(idx);
          const isActiveMatch = activeFindTurnIdx === idx;
          const isJump = jumpHitIdx === idx;
          const forceWork = isActiveMatch && findWorkMatchKeys.has(itemKey);
          const { rho: turn, outside: other } = entry;
          const node = other
            ? <OutsideTurn key={'o-' + other.id} turn={other} where={where} isLatest={isLatest} turnIdx={idx} agentName={agentName} foldAll={workFoldAll} forceWorkOpen={forceWork} isFindMatch={isMatch} isFindActive={isActiveMatch} isJumpHit={isJump} projectRoot={snapshot.project.root} onPath={onPath} onReviewPath={onReviewPath} askAgain={askAgain} onQuote={startQuote} />
            : read && turn
              ? <TurnView key={turn.id} turn={turn} at={replayAt} isLatest={isLatest} turnIdx={idx} agentName={agentName} foldAll={workFoldAll} forceWorkOpen={forceWork} isFindMatch={isMatch} isFindActive={isActiveMatch} isJumpHit={isJump} running={turn.state === 'running' && turn.id === turns?.at(-1)?.id} observation={read.observation} projectRoot={snapshot.project.root} conversationId={openId} resolveConversationTitle={resolveConversationTitle} choosing={choosing} askAgain={askAgain} onQuote={startQuote} onPath={onPath} onReviewPath={onReviewPath} continueWork={replayAt === null && turn.id === last?.id && agentTurnLimit(turn) && !waiting && !busy ? () => continueWork(turn) : undefined} choose={(turnId, permissionId, optionId) => {
                setChoosing(permissionId); setProblem('');
                void client.call('conversation.permission', { projectId, conversationId: openId!, turnId, permissionId, optionId }).then(reply => {
                  setRead(current => current ? { ...current, conversation: reply.conversation, turns: current.turns.map(t => t.id === reply.turn.id ? reply.turn : t) } : current);
                }, error => setProblem(error instanceof Error ? error.message : uiText("Rho couldn't send that permission choice — try again."))).finally(() => setChoosing(null));
              }} />
              : null;
          if (!node) return null;
          return showDay
            ? <Fragment key={'day-' + idx}><li className="turn-day-divider" aria-hidden="true"><span>{dayDividerLabel(entry.at)}</span></li>{node}</Fragment>
            : node;
        })}
      </ol>
      <ConversationTurnRail entries={turnRailEntries} activeIndex={Math.min(visibleTurnIdx, Math.max(0, turnRailEntries.length - 1))} onJump={jumpToTurn} />
      <SelectionQuoteButton containerRef={turnsRef} agentName={agentName} onQuote={startQuote} />
    </div> : <div className="conversation-intro">
      <div className="intro-lead">
        {mark && <span className="intro-emblem"><ProviderMark name={mark} size={22} /></span>}
        <p>{uiText("Ask")} {agentName} {uiText("about")} {projectName(snapshot.project)}</p>
        <small>{uiText("Type")} <code>@</code> {uiText("to reference files, variables, or servers, and")} <code>/</code> {uiText("or")} <code>$</code> {uiText("for skills.")}</small>
      </div>
      <div className="intro-starters" role="group" aria-label={uiText("Suggested prompts")}>
        {introStarters.map(starter => <button key={starter.label} type="button" className="intro-starter" onClick={() => { edit(starter.prompt); setTimeout(() => input.current?.focus()); }}>
          <Icon name={starter.icon} size={14} /><span>{starter.label}</span>
        </button>)}
      </div>
    </div>}
    <div className="conversation-composer">
      {!following && <button type="button" className={'jump-latest' + (unseen ? ' unseen' : '')} aria-label={(unseen ? (uiText("New activity ·") + " ") : '') + uiText("Jump to latest")} title={unseen ? uiText("New activity below") : uiText("Jump to latest")} onClick={() => setFollowing(true)}>
        {unseen && <span className="jump-latest-dot" aria-hidden="true" />}
        <Icon name="arrow-down" size={14} />
        {unseen && <span>{uiText("New")}</span>}
      </button>}
      {waiting && unconfirmed && <p role="alert">{uiText("Your message was not confirmed. Retry sends the same message once.")}<button className="small-button" disabled={busy} onClick={() => void deliver(waiting)}>{uiText("Retry")}</button></p>}
      {problem && <p role="alert">{problem}</p>}
      {sessionOpen && session && <div className="session-notice" role="status">
        {useContextFork ? <p>{session.where === 'Rho CLI / MCP'
          ? <>{uiText("Observed")} {agentName} {uiText("work in this project via Rho CLI / MCP. Your message continues here with")} <strong>{settings.name(settings.backend)}</strong>{uiText("; the original external session stays untouched.")}</>
          : <>{uiText("Matched this project folder in local")} {agentName} {uiText("history (started in")} {where}{uiText("). Your message continues a copy here with")} <strong>{settings.name(settings.backend)}</strong>{uiText("; the original")} {agentName} {uiText("session stays untouched.")}</>}{session.continueWith && <> <button className="text-button" onClick={() => setHandoff(false)}>{uiText("Continue natively in")} {agentName}</button></>}</p>
          : session.open && !copy ? session.producer === 'dsh' ? <p><strong>{session.open.where} {uiText("is answering in this session now.")}</strong> {uiText("Continue it once that turn ends, or")} <button className="text-button" onClick={() => setHandoff(true)}>{uiText("hand off a copy")}</button>.</p>
            : <p><strong>{uiText("Open in")} {session.open.where} {uiText("now.")}</strong> {uiText("Close it there to continue it here, or")} <button className="text-button" onClick={() => setCopy(true)}>{uiText("continue a copy")}</button>.</p>
          : copy ? <p>{uiText("Your message starts a copy of this session; the original stays as it is.")}{!session.open && <> <button className="text-button" onClick={() => setCopy(false)}>{uiText("Continue the original")}</button></>}</p>
          : <p>{uiText("Matched this project folder in local")} {agentName} {uiText("history (started in")} {where}{uiText("). Your message continues this same")} {agentName} {uiText("session.")} <button className="text-button" onClick={() => setHandoff(true)}>{uiText("Hand off to another Agent")}</button></p>}
        {session.resume && !session.open && <CopyCommand text={session.resume} />}
      </div>}
      <QueuedMessagesPanel
        queue={queue}
        answering={answering}
        onEdit={(id, nextText) => setQueue(prev => prev.map(q => q.id === id ? { ...q, text: nextText } : q))}
        onMove={(id, dir) => setQueue(prev => {
          const i = prev.findIndex(q => q.id === id);
          const j = i + dir;
          if (i < 0 || j < 0 || j >= prev.length) return prev;
          const next = [...prev];
          [next[i], next[j]] = [next[j]!, next[i]!];
          return next;
        })}
        onDelete={id => setQueue(prev => prev.filter(q => q.id !== id))}
        onSendNow={sendNextQueued}
        onClear={() => setQueue([])}
      />
      <PromptStashBar
        entries={stash}
        open={stashOpen}
        onToggle={() => setStashOpen(v => !v)}
        onRestore={restoreStash}
        onDelete={deleteStash}
      />
      {hostFailure && kernelPlaces && (
        <EnvFailureBanner
          client={client}
          projectId={projectId}
          failure={hostFailure}
          environments={kernelPlaces}
          onSwitchHost={chooseExecutionEnv}
          onOpenPicker={() => {
            setGaugeOpen(false);
            setPickerOpen(false);
            setRefPickerOpen(false);
            setEnvPickerOpen(true);
          }}
          onRetryPrompt={prompt => { if (!draft.trim()) edit(prompt); requestAnimationFrame(() => input.current?.focus()); }}
          onDismiss={() => setDismissedFailureKey(hostFailure.key)}
        />
      )}
      {read?.observation && <PlanStrip observation={read.observation} />}
      <div
        ref={composerBoxRef}
        className={'composer-box' + (answering ? ' is-streaming' : '') + (composerExpanded ? ' is-expanded' : '') + (dragOver ? ' is-drag-over' : '')}
        onMouseDown={event => { if (event.target === event.currentTarget) { event.preventDefault(); input.current?.focus(); } }}
        onDragEnter={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); dragDepthRef.current++; setDragOver(true); } }}
        onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }}
        onDragLeave={() => { dragDepthRef.current = Math.max(0, dragDepthRef.current - 1); if (dragDepthRef.current === 0) setDragOver(false); }}
        onDrop={e => {
          if (!e.dataTransfer.files?.length) return;
          e.preventDefault();
          dragDepthRef.current = 0;
          setDragOver(false);
          void attachFileList(e.dataTransfer.files);
        }}
      >
        {dragOver && (
          <div className="composer-drop-overlay" aria-hidden="true">
            <Icon name="paperclip" size={20} />
            <span>{uiText("Drop files to reference in prompt")}</span>
          </div>
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="visually-hidden"
          aria-hidden="true"
          tabIndex={-1}
          onChange={e => { void attachFileList(e.target.files); e.currentTarget.value = ''; }}
        />
        <ComposerSkillPopover
          open={acOpen}
          anchor={composerBoxRef.current}
          mode={acMode ?? 'trigger'}
          targetAgent={targetAgent}
          agentLabel={activeAgentDisplay}
          items={acItems}
          total={acTotal}
          activeIndex={safeActiveIndex}
          search={pickerQuery}
          loading={localSkills.loading}
          onSearch={setPickerQuery}
          onHover={setActiveSuggestion}
          onSelect={selectSuggestion}
          onClose={refocus => {
            setPickerOpen(false);
            setPickerQuery('');
            if (triggerKey) setDismissedTriggerKey(triggerKey);
            if (refocus) input.current?.focus({ preventScroll: true });
          }}
        />
        <ContextRefPopover
          open={atOpen}
          anchor={composerBoxRef.current}
          mode={atMode ?? 'trigger'}
          items={refCandidates}
          activeIndex={safeRefIndex}
          search={refPickerQuery}
          selectedIds={selectedRefIds}
          onSearch={setRefPickerQuery}
          onHover={setActiveRefIdx}
          onSelect={selectContextRef}
          onClose={refocus => {
            setRefPickerOpen(false);
            setRefPickerQuery('');
            if (atKey) setDismissedAtKey(atKey);
            if (refocus) input.current?.focus({ preventScroll: true });
          }}
        />
        {gaugeOpen && read?.observation && <ContextGaugePopover observation={read.observation} agent={agentName} spend={spendOf(read.turns.map(t => t.descriptionSpend))} describing={settings.describing} onDescribing={enabled => void settings.describeFiles(enabled)} onClose={() => setGaugeOpen(false)} />}
        {replyQuote && (
          <div className="composer-reply-bar" role="status" aria-label={uiText("Replying to {0}", replyQuote.author)}>
            <span className="composer-reply-accent" aria-hidden="true" />
            <span className="composer-reply-body">
              <strong className="composer-reply-author">{uiText("Replying to")} {replyQuote.author}</strong>
              <span className="composer-reply-excerpt">{replyQuote.excerpt.replace(/\s+/g, ' ')}</span>
            </span>
            <button type="button" className="icon-button" aria-label={uiText("Clear reply quote")} title={uiText("Clear quote")} onClick={() => setReplyQuote(null)}>
              <Icon name="close" size={12} />
            </button>
          </div>
        )}
        {refs.length > 0 && (
          <div className="composer-refs-strip" role="list" aria-label={uiText("Referenced context")}>
            {refs.map(ref => (
              <span key={ref.id} className={'composer-ref-chip kind-' + ref.kind} role="listitem" title={ref.sublabel ? `${ref.label} — ${ref.sublabel}` : ref.label}>
                <button
                  type="button"
                  className="composer-ref-chip-main"
                  disabled={ref.kind !== 'file' || !ref.path || !onPath}
                  onClick={() => { if (ref.kind === 'file' && ref.path) onPath?.(ref.path); }}
                >
                  <Icon name={refIconName(ref)} size={12} />
                  <span>{ref.label}</span>
                  {ref.kind === 'variable' && ref.badge && <small>{ref.badge.replace(' var', '')}</small>}
                </button>
                <button type="button" className="composer-ref-chip-rm" aria-label={uiText("Remove {0}", ref.label)} onClick={() => setRefs(prev => prev.filter(r => r.id !== ref.id))}>
                  <Icon name="close" size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        {panel && <div className="panel-attachment">
          {panel.selection ? <SelectedItems selection={panel.selection} /> : <span role="alert">{panel.problem}</span>}
          <button className="icon-button" type="button" aria-label={uiText("Remove panel selection")} title={uiText("Remove panel selection")} onClick={() => removePanel?.(panel)}><Icon name="close" size={13} /></button>
        </div>}
        {attachment && <div className="composer-attachment" role="status" title={uiText("These marks and their rows go with your next message")}><Icon name="chart" size={14} /><span>{attachment.label}</span>
          <button type="button" className="icon-button" aria-label={uiText("Don't send the selected marks")} title={uiText("Don't send the selected marks")} onClick={onDetach}><Icon name="close" size={13} /></button></div>}
        <label htmlFor="conversation-input" className="visually-hidden">{openId ? (uiText("Message") + " ") + agentName : uiText("Start a conversation")}</label>
        <div className="composer-input-wrap">
          <textarea id="conversation-input" ref={input} rows={2} value={text} readOnly={!!waiting} disabled={blocked && !waiting}
            placeholder={blocked ? uiText("Continue it where it is open, or continue a copy.") : attachment && !answering ? uiText("Ask about the selected marks…") : answering ? uiText("Queue follow-up for {0} — press Enter to queue…", agentName) : useContextFork ? uiText("Continue a copy with ") + settings.name(settings.backend) + '…' : sessionOpen ? (uiText("Continue this session with") + " ") + agentName + '…' : openId ? uiText("Reply to {0} — @ for context, / or $ for skills", agentName) : uiText("Ask {0} — @ for context, / or $ for skills", agentName)}
            onChange={e => {
              const nextVal = e.target.value;
              const nextPos = e.target.selectionStart ?? nextVal.length;
              historyIdxRef.current = null;
              edit(nextVal);
              setCaret(nextPos);
            }}
            onPaste={e => {
              if (e.clipboardData?.files?.length) {
                e.preventDefault();
                void attachFileList(e.clipboardData.files);
              }
            }}
            onSelect={e => setCaret(e.currentTarget.selectionStart ?? 0)}
            onClick={e => setCaret(e.currentTarget.selectionStart ?? 0)}
            {...ime.bind}
            onKeyDown={e => {
              if (ime.isBlocked(e)) { if (e.key === 'Escape') e.stopPropagation(); return; }
              // ⌘⇧S / Ctrl+Shift+S stashes or pops the composer draft (Alma composer_stash.go).
              if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
                e.preventDefault();
                stashCurrentOrToggle();
                return;
              }
              if (acOpen && acMode === 'trigger') {
                if (e.key === 'ArrowDown' && acItems.length > 0) {
                  e.preventDefault();
                  setActiveSuggestion(prev => (prev + 1) % acItems.length);
                  return;
                }
                if (e.key === 'ArrowUp' && acItems.length > 0) {
                  e.preventDefault();
                  setActiveSuggestion(prev => (prev - 1 + acItems.length) % acItems.length);
                  return;
                }
                if ((e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey)) && acItems[safeActiveIndex]) {
                  e.preventDefault();
                  selectSuggestion(acItems[safeActiveIndex]!);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  if (triggerKey) setDismissedTriggerKey(triggerKey);
                  return;
                }
              }
              if (atOpen && atMode === 'trigger') {
                if (e.key === 'ArrowDown' && refCandidates.length > 0) {
                  e.preventDefault();
                  setActiveRefIdx(prev => (prev + 1) % refCandidates.length);
                  return;
                }
                if (e.key === 'ArrowUp' && refCandidates.length > 0) {
                  e.preventDefault();
                  setActiveRefIdx(prev => (prev - 1 + refCandidates.length) % refCandidates.length);
                  return;
                }
                if ((e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey)) && refCandidates[safeRefIndex]) {
                  e.preventDefault();
                  selectContextRef(refCandidates[safeRefIndex]!);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  if (atKey) setDismissedAtKey(atKey);
                  return;
                }
              }
              if (replyQuote && !text && e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setReplyQuote(null);
                return;
              }
              if (composerExpanded && e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setComposerExpanded(false);
                return;
              }
              // Alma-style prompt history cycling with ArrowUp / ArrowDown at draft edges.
              if (!composerExpanded && !acOpen && !atOpen && !waiting && !blocked && promptHistory.length > 0 && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
                const ta = e.currentTarget;
                if (e.key === 'ArrowUp' && ta.selectionStart === 0 && ta.selectionEnd === 0 && (!text || historyIdxRef.current !== null)) {
                  e.preventDefault();
                  const nextIdx = historyIdxRef.current === null ? promptHistory.length - 1 : Math.max(0, historyIdxRef.current - 1);
                  if (historyIdxRef.current === null) historyStashRef.current = text;
                  historyIdxRef.current = nextIdx;
                  const recalled = promptHistory[nextIdx]!;
                  edit(recalled);
                  setCaret(recalled.length);
                  requestAnimationFrame(() => ta.setSelectionRange(recalled.length, recalled.length));
                  return;
                }
                if (e.key === 'ArrowDown' && historyIdxRef.current !== null && ta.selectionStart === text.length && ta.selectionEnd === text.length) {
                  e.preventDefault();
                  const nextIdx = historyIdxRef.current + 1;
                  if (nextIdx >= promptHistory.length) {
                    historyIdxRef.current = null;
                    const restored = historyStashRef.current;
                    edit(restored);
                    setCaret(restored.length);
                    requestAnimationFrame(() => ta.setSelectionRange(restored.length, restored.length));
                  } else {
                    historyIdxRef.current = nextIdx;
                    const recalled = promptHistory[nextIdx]!;
                    edit(recalled);
                    setCaret(recalled.length);
                    requestAnimationFrame(() => ta.setSelectionRange(recalled.length, recalled.length));
                  }
                  return;
                }
              }
              if (composerExpanded) {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && (canQueue || (!answering && canSend))) { e.preventDefault(); send(); }
                return;
              }
              if (ime.isSubmitKey(e) && (canQueue || (!answering && canSend))) { e.preventDefault(); send(); }
            }} />
          {!waiting && !blocked && <button type="button" className={'icon-button composer-expand-btn' + (showExpandHint ? ' is-visible' : '')}
            aria-label={composerExpanded ? uiText("Collapse composer") : uiText("Expand composer")}
            title={composerExpanded ? uiText("Collapse (Esc)") : uiText("Expand writing area")}
            onClick={() => { setComposerExpanded(v => !v); requestAnimationFrame(() => input.current?.focus({ preventScroll: true })); }}>
            <Icon name={composerExpanded ? 'collapse' : 'expand'} size={13} />
          </button>}
        </div>
        <div className="composer-bar">
          {sessionOpen ? (useContextFork && !waiting ? <ComposerSettings state={settings} onManageAgents={onManageAgents} /> : <span />) : openId ? (openClient && <OpenSettings options={read?.observation?.config?.options ?? settings.offered(openBackend)?.options ?? null} values={read?.config ?? {}} agent={agentName}
            disabled={answering || configuring || !read} checking={settings.checking.has(openBackend)} checkProblem={settings.checkProblem[openBackend]} onCheck={() => void settings.check(openBackend)}
            onChoose={(id, value) => void configure(id, value)} />)
            : !waiting && <ComposerSettings state={settings} onManageAgents={onManageAgents} />}
          {kernelPlaces?.enabled && !waiting && !blocked && (
            <ConversationEnvPicker
              client={client}
              projectId={projectId}
              environments={kernelPlaces}
              selectedPlaceId={selectedPlaceId}
              isManualOverride={isManualEnv}
              disabled={busy}
              open={envPickerOpen}
              onOpenChange={next => {
                if (next) {
                  setGaugeOpen(false);
                  setPickerOpen(false);
                  setRefPickerOpen(false);
                }
                setEnvPickerOpen(next);
              }}
              onSelect={chooseExecutionEnv}
              onOpenServers={onOpenServers}
            />
          )}
          <span className="composer-bar-right">
            {composerExpanded && <span className="composer-expand-hint" aria-hidden="true">{isMac ? '⌘↵' : 'Ctrl+↵'}</span>}
            {!waiting && !blocked && (
              <>
                <button
                  type="button"
                  className={'icon-button composer-tool-btn' + (refPickerOpen ? ' is-active' : '')}
                  aria-haspopup="dialog"
                  aria-expanded={refPickerOpen}
                  aria-label={uiText("Reference files, variables, or servers")}
                  title={uiText("Reference files, variables, servers, or chats (@)")}
                  onClick={() => {
                    setGaugeOpen(false);
                    setPickerOpen(false);
                    setRefPickerOpen(v => !v);
                    setRefPickerQuery('');
                    setDismissedAtKey(null);
                  }}
                >
                  <Icon name="at" size={14} />
                </button>
                <button
                  type="button"
                  className="icon-button composer-tool-btn"
                  aria-label={uiText("Attach local files")}
                  title={uiText("Attach local files (or drag & drop onto box)")}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Icon name="paperclip" size={14} />
                </button>
                {(draft.trim().length > 0 || stash.length > 0) && (
                  <button
                    type="button"
                    className={'icon-button composer-tool-btn' + (stashOpen ? ' is-active' : '')}
                    aria-label={draft.trim() ? uiText("Stash draft") : uiText("Stashed drafts ({0})", stash.length)}
                    title={draft.trim() ? uiText("Stash current draft ({0})", isMac ? '⌘⇧S' : 'Ctrl+Shift+S') : uiText("Restore stashed drafts ({0})", stash.length)}
                    onClick={stashCurrentOrToggle}
                  >
                    <Icon name="bookmark" size={13} />
                  </button>
                )}
              </>
            )}
            {localSkills.allowed && !waiting && !blocked && (
              <button
                type="button"
                className="composer-skills-btn"
                aria-haspopup="listbox"
                aria-expanded={pickerOpen}
                title={uiText("Insert a skill or command for {0} (/ or $)", activeAgentDisplay)}
                onClick={() => {
                  setGaugeOpen(false);
                  setRefPickerOpen(false);
                  setPickerOpen(v => !v);
                  setPickerQuery('');
                  setDismissedTriggerKey(null);
                }}
              >
                <Icon name="book" size={13} />
                <span className="composer-skills-label">{getLanguage().t.skills}</span>
                {totalAvailableSkills > 0 && <span className="composer-skills-btn-count">{totalAvailableSkills}</span>}
              </button>
            )}
            {read?.observation && <button
              ref={gaugeBtnRef}
              type="button"
              className={'composer-gauge-btn tier-' + obsTier + ((obsPct ?? 0) >= 70 ? ' show-pct' : '')}
              aria-haspopup="dialog"
              aria-expanded={gaugeOpen}
              aria-label={obsUsage ? uiText("Context usage {0}%, {1} of {2} tokens", obsPct ?? 0, tokens(obsUsage.used), tokens(obsUsage.size)) : uiText("Session details")}
              title={obsTooltip}
              onClick={() => { setPickerOpen(false); setRefPickerOpen(false); setGaugeOpen(v => !v); }}
            >
              <svg className="composer-gauge-ring" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                <circle className="gauge-track" cx="8" cy="8" r="5.5" />
                {obsShare !== null && <circle className="gauge-fill" cx="8" cy="8" r="5.5" strokeDasharray={`${Math.max(1.2, obsShare * 34.56)} 34.56`} transform="rotate(-90 8 8)" />}
              </svg>
              {obsPct !== null && <span className="composer-gauge-pct">{obsPct >= 75 && obsLeft !== null ? uiText("{0}% · {1} left", obsPct, tokens(obsLeft)) : `${obsPct}%`}</span>}
            </button>}
            {answering ? <>
              <button type="button" className="composer-send stop" aria-label={last?.stop ? uiText("Stopping…") : uiText("Stop")} title={last?.stop ? uiText("Stopping…") : uiText("Stop generation")} onClick={() => void stop()} disabled={!!last?.stop}><span className="stop-square" aria-hidden="true" /></button>
              {canQueue && <button type="button" className="composer-send" aria-label={uiText("Queue message")} title={uiText("Queue follow-up message (Enter)")} onClick={send}><Icon name="arrow-up" size={15} stroke={2.1} /></button>}
            </>
              : <button type="button" className="composer-send" aria-label={busy ? uiText("Sending…") : openId ? uiText("Send") : uiText("Start")} title={(openId ? uiText("Send") : uiText("Start")) + (composerExpanded ? ` (${isMac ? '⌘Enter' : 'Ctrl+Enter'})` : (" " + uiText("(Enter · Shift+Enter for new line)")))} disabled={!canSend} onClick={send}><Icon name="arrow-up" size={15} stroke={2.1} /></button>}
          </span>
        </div>
      </div>
    </div>
    {/* After the composer, so the newest lines end above it rather than behind it. */}
    <div ref={end} />
  </section>;
}
