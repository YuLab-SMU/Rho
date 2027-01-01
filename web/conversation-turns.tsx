import { uiLocale, uiText } from './i18n/messages.js';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { SelectedItems } from './studio-panel.js';
import { answerStep, replyText, agentTurnLimit, activitySummary, conversationBlocks, durationText, shortPath, stepDuration, type Activity, type AgentAction, type Block } from '../src/conversation-presentation.js';
import { AgentMarkdown, CopyButton } from './markdown.js';
import { modelSetting, split, valueName } from './agent-settings.js';
import { Icon, type IconName } from './icons.js';
import { commandDetail } from '../src/external-work.js';
import type { SessionTurn } from './external-conversations.js';
import { processConversation } from './canvas.js';
import { extractTurnResources, TurnResourceCards } from './conversation-tools.js';
import { clock } from './conversation-history.js';

type Read = RhoOutput<'conversation.read'>;
type Turn = Read['turns'][number];
type Observation = Read['observation'];
const seconds = (ms: number) => ms < 60000 ? Math.max(1, Math.round(ms / 1000)) + ' s' : Math.round(ms / 60000) + ' min';
const compactDur = (ms: number) => {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60), s = totalSec % 60;
  return s === 0 ? `${m}m` : uiText("{0}m {1}s", m, s);
};
const liveTime = (s: number) => s < 60 ? s + ' s' : Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
const actionIcon: Record<AgentAction, IconName> = { read: 'file', edit: 'pencil', write: 'pencil', delete: 'trash', move: 'move', search: 'search', execute: 'prompt', fetch: 'globe', project: 'spark', skill: 'book', agents: 'spark', plan: 'list', other: 'tool' };

const STICKY_HANDOFF_RE = /^Please check sticky note ([^\s(]+)\s+\(([^)]+)\):\s*"([\s\S]*?)"\.\s*Use annotation\.read\b/;

export function parseStickyPromptMeta(text: string): { id: string; anchor: string; readOnly: boolean; intent: string | null; noteText: string } | null {
  const m = STICKY_HANDOFF_RE.exec(text.trim());
  if (!m) return null;
  const rawAnchor = m[2]!;
  const bracket = /^(.*?)\s*\[([^\]]+)\]\s*$/.exec(rawAnchor);
  const anchor = (bracket ? bracket[1]! : rawAnchor).trim();
  const tags = bracket ? bracket[2]!.split('·').map(s => s.trim()) : [];
  const readOnly = tags.some(t => /READ-ONLY/i.test(t));
  const intentTag = tags.find(t => /^Intent:/i.test(t));
  const intent = intentTag ? intentTag.replace(/^Intent:\s*/i, '').trim() : null;
  return { id: m[1]!, anchor, readOnly, intent, noteText: m[3]!.trim() };
}

/** Shorten verbose absolute project/home paths in permission commands while keeping full text in tooltip. */
export function compactPermissionText(raw: string, projectRoot?: string): string {
  let out = raw;
  if (projectRoot) {
    const cleanRoot = projectRoot.replace(/[\\/]+$/, '');
    if (cleanRoot.length > 1) {
      out = out.split(cleanRoot + '/').join('./').split(cleanRoot + '\\').join('.\\').split(cleanRoot).join('.');
    }
  }
  out = out.replace(/\/(?:Users|home)\/[^/\s]+\//g, '~/');
  return out;
}

function classifyPermissionOption(option: { name: string; kind: string }): 'primary' | 'secondary' | 'reject' {
  const kind = (option.kind || '').toLowerCase();
  if (kind === 'allow_once') return 'primary';
  if (kind === 'allow_always') return 'secondary';
  if (kind === 'reject_once' || kind === 'reject_always') return 'reject';
  const name = option.name.trim();
  if (/^(?:no|deny|reject|cancel|decline)\b/i.test(name)) return 'reject';
  if (/(?:don['’]t ask|always|remember|all\b)/i.test(name)) return 'secondary';
  if (/^(?:yes|allow|approve|accept|ok)\b/i.test(name)) return 'primary';
  return 'secondary';
}

function PermissionCard({
  permission,
  projectRoot,
  disabled,
  onChoose,
}: {
  permission: NonNullable<Turn['permissions']>[number];
  projectRoot?: string;
  disabled: boolean;
  onChoose: (optionId: string) => void;
}) {
  const compactTitle = compactPermissionText(permission.title, projectRoot);
  const compactDetails = permission.details ? compactPermissionText(permission.details, projectRoot) : null;
  const primaryOpts: typeof permission.options = [];
  const rejectOpts: typeof permission.options = [];
  const extraOpts: typeof permission.options = [];
  for (const opt of permission.options) {
    const role = classifyPermissionOption(opt);
    if (role === 'primary' && primaryOpts.length === 0) primaryOpts.push(opt);
    else if (role === 'reject' && rejectOpts.length === 0) rejectOpts.push(opt);
    else extraOpts.push(opt);
  }
  const topRow = [...primaryOpts, ...rejectOpts];
  return (
    <div className="turn-permission" role="group" aria-label={uiText("Agent permission")}>
      <div className="permission-head">
        <span className="permission-beacon" aria-hidden="true" />
        <span className="permission-caption">{uiText("Needs your choice")}</span>
        <Icon name="lock" size={11} />
      </div>
      <div className="permission-cmd" title={permission.title}>
        <code>{compactTitle}</code>
      </div>
      {compactDetails && (compactDetails.length > 180 ? (
        <details className="permission-more">
          <summary>{uiText("Command details")}</summary>
          <pre title={permission.details}>{compactDetails}</pre>
        </details>
      ) : (
        <pre className="permission-details" title={permission.details}>{compactDetails}</pre>
      ))}
      <div className="permission-actions">
        {topRow.length > 0 && (
          <div className="permission-actions-row">
            {primaryOpts.map(option => (
              <button
                key={option.id}
                type="button"
                className="perm-btn is-primary"
                disabled={disabled}
                onClick={() => onChoose(option.id)}
              >
                <Icon name="check" size={12} />
                <span>{option.name}</span>
              </button>
            ))}
            {rejectOpts.map(option => (
              <button
                key={option.id}
                type="button"
                className="perm-btn is-reject"
                disabled={disabled}
                onClick={() => onChoose(option.id)}
              >
                <Icon name="close" size={12} />
                <span>{option.name}</span>
              </button>
            ))}
          </div>
        )}
        {extraOpts.length > 0 && (
          <div className="permission-actions-extra">
            {extraOpts.map(option => (
              <button
                key={option.id}
                type="button"
                className="perm-btn is-secondary"
                disabled={disabled}
                title={option.name}
                onClick={() => onChoose(option.id)}
              >
                <span>{option.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Highlight `$skill-name` and leading `/command` tokens in user chat bubbles, and cleanly format sticky-note handoff prompts. */
function UserPromptText({ text }: { text: string }) {
  const sticky = parseStickyPromptMeta(text);
  if (sticky) {
    return (
      <span className="turn-note-prompt">
        <span className="turn-note-prompt-head">
          <Icon name="sticky" size={11} />
          <span className="turn-note-prompt-tag">{uiText("Sticky")}</span>
          <span className="turn-note-prompt-anchor">{sticky.anchor}</span>
          {sticky.readOnly && (
            <span className="turn-note-prompt-ro">
              <Icon name="lock" size={9} />
              <span>{uiText("Read-only")}</span>
            </span>
          )}
        </span>
        <span className="turn-note-prompt-body">{sticky.noteText}</span>
      </span>
    );
  }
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
      : reason === 'output-limit' || reason === 'line-limit' ? turn.problem ?? uiText("Stopped at the configured output limit.") : uiText("Turn cancelled. Steps already taken stay done; unfinished tools may still be running.");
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
function BlockView({ block, saved }: { block: Block; saved?: boolean }) {
  if (block.kind === 'text') return <div className="turn-text-block">
    <AgentMarkdown text={block.step.text ?? ''} streaming={block.streaming} />
    {block.step.cut && <p className="turn-note">{saved ? uiText("The preview omits the middle of this reply.") : uiText("Some text is missing from this message.")}</p>}
  </div>;
  if (block.kind === 'error') return <p className="turn-error">{block.step.text}</p>;
  return block.activities.length === 1
    ? <ul className="activity-list single"><ActivityRow activity={block.activities[0]} /></ul>
    : <ActivityRun activities={block.activities} running={block.running} summary={block.summary} />;
}

function SavedAnswer({ fetchAnswer }: { fetchAnswer: () => Promise<string | undefined> }) {
  const [reply, setReply] = useState<string>(), [failed, fail] = useState(false);
  const ref = useRef<HTMLDetailsElement>(null), attempt = useRef(0);
  useEffect(() => {
    if (ref.current?.open && (reply || failed)) ref.current.scrollIntoView({ block: 'nearest' });
  }, [reply, failed]);
  return <details ref={ref} className="turn-note" onToggle={event => {
    const id = ++attempt.current;
    fail(false);
    if (!event.currentTarget.open) { setReply(undefined); return; }
    void fetchAnswer().then(value => {
      if (id === attempt.current) value ? setReply(value) : fail(true);
    }, () => { if (id === attempt.current) fail(true); });
  }}>
    <summary>{uiText("Read saved reply")}</summary>
    {reply ? <><CopyButton text={reply} label={uiText("Copy saved reply")} /><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'40vh',overflowY:'auto'}}>{reply}</p></>
      : failed ? uiText("Could not verify the saved reply. Reopen to retry.") : uiText("Loading…")}
  </details>;
}

export function TurnView({ fetchAnswer, turn, running, isLatest, turnIdx, agentName, foldAll, forceWorkOpen, isFindMatch, isFindActive, isJumpHit, observation, projectRoot, conversationId, resolveConversationTitle, choose, choosing, askAgain, onQuote, onPath, onReviewPath, continueWork, at }: {
  fetchAnswer: () => Promise<string | undefined>;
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
  const selected = answerStep(turn);
  const answer = blocks.filter(b => b.kind === 'text' && b.step === selected);
  const work = blocks.filter(b => b.kind !== 'text' || b.step !== selected);
  const choices = turn.permissions?.filter(p => p.state !== 'pending') ?? [];
  const activities = work.flatMap(block => block.kind === 'activity' ? block.activities : []);
  const errors = work.filter(block => block.kind === 'error').length;
  const [shown, setShown] = useState<boolean | null>(null);
  useEffect(() => { if (foldAll) setShown(foldAll.open); }, [foldAll?.seq]);
  const open = forceWorkOpen ? true : (shown ?? (running && !turn.permissions?.some(p => p.state === 'pending')));
  const said = [activitySummary(activities), choices.length ? choices.length + (choices.length === 1 ? ' choice' : ' choices') : '', errors ? errors + (errors === 1 ? ' error' : ' errors') : ''].filter(Boolean).join(' · ');
  const answerText = replyText(turn, uiText("Partial reply")).trim();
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
    {running && at == null && turn.permissions?.filter(p => p.state === 'pending').map(permission => (
      <PermissionCard
        key={permission.id}
        permission={permission}
        projectRoot={projectRoot}
        disabled={choosing === permission.id}
        onChoose={optionId => choose(turn.id, permission.id, optionId)}
      />
    ))}
    {turn.omitted > (turn.folded?.count ?? 0) && <p className="turn-note">{uiText("Activity records omitted · {0}", turn.omitted - (turn.folded?.count ?? 0))}</p>}
    {turn.state === 'unknown' && <p className="turn-note">{uiText("Check the original request and any file changes before continuing. Rho did not resend it.")}</p>}
    {(turn.stop?.reason === 'output-limit' || turn.stop?.reason === 'line-limit') &&
      <p className="turn-note">{uiText("An output limit was reached. Check the retained steps before continuing with a smaller result.")}</p>}
    {turn.saveFailed && <p className="turn-error">{uiText("The latest updates could not be saved. Reopening may show an earlier state.")}</p>}
    {turn.answerStatus === 'missing' && <p className="turn-note">{uiText("Part of the reply was not received. Earlier progress is shown separately.")}</p>}
    {turn.answerStatus === 'progress' && turn.state === 'completed' && <p className="turn-note">{uiText("Completed without a separate summary.")}</p>}
    {!!turn.losses?.permission && <p className="turn-error">{uiText("Permission requests cancelled before a choice could be recorded · {0}", turn.losses.permission)}</p>}
    {!!(turn.losses?.tool || turn.losses?.output || turn.losses?.observation) && <p className="turn-note">{uiText("Some tool details or session updates were omitted.")}</p>}

    {turn.folded && <p className="turn-note">{uiText("Folded {0} earlier steps between steps {1} and {2}.", turn.folded.count, turn.folded.first + 1, turn.folded.last + 1)}</p>}
    {turn.activityFiles?.length && onPath ? <details className="turn-note"><summary>{uiText("Files mentioned in earlier activity")}</summary>
      {turn.activityFiles.map(f => <button type="button" key={f.path} onClick={() => onPath(f.path)}>{f.path}</button>)}</details> : null}
    {turn.referencesPartial && <p className="turn-note">{uiText("Some earlier file references are missing.")}</p>}
    {turn.permissions?.some(p => p.delivery === 'unknown') && <p className="turn-note">{uiText("Your choice was saved. Delivery to the Agent is unconfirmed.")}</p>}
    {turn.answerStatus === 'absent' && <p className="turn-note">{uiText("Completed without a separate summary.")}</p>}
    {turn.answerStatus === 'empty' && <p className="turn-note">{uiText("The Agent returned an empty message.")}</p>}
    {turn.answerStatus === undefined && turn.state === 'completed' && selected && <p className="turn-note">{uiText("Reply completeness was not recorded.")}</p>}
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
    {answer.map(block => <BlockView key={block.key} block={block} saved={turn.answerArchive?.state === 'saved'} />)}
    {turn.answerArchive?.state === 'saved' && !turn.saveFailed && <SavedAnswer fetchAnswer={fetchAnswer} />}
    {turn.answerArchive?.state === 'capacity' && <p className="turn-note">{uiText("The reply exceeded the available storage. Only the preview was saved.")}</p>}
    {turn.answerArchive?.state === 'unavailable' && <p className="turn-note">{uiText("The full reply could not be saved.")}</p>}
    <TurnResourceCards resources={resources} onPath={onPath} onReviewPath={onReviewPath} />
    {tccBlocked && <div className="turn-tcc-hint" role="note">
      <Icon name="lock" size={14} />
      <span>{uiText("macOS folder privacy (TCC) blocked background access to a protected folder such as")} <code>~/Downloads</code>{uiText(". Unlike Agent sandbox approvals (which prompt here in chat), macOS folder permissions must be granted in System Settings > Privacy & Security, or by moving the file into this project folder.")}</span>
    </div>}
    {turn.continued && <p className="turn-note">{uiText("The Agent session this conversation had been using had ended, so this message ran in a new one, told what was said here before.")}</p>}
    {turn.continuationOf && <p className="turn-note">{uiText("Continues")} {turn.continuationOf} {uiText("after the Agent reached its turn limit.")}</p>}
    <div className={'turn-foot' + (completedQuiet ? (isLatest ? ' is-latest-done' : ' is-quiet') : '')}>
      {!completedQuiet && (
        <p
          className={
            'turn-ending ' +
            turn.state +
            (running && turn.permissions?.some(p => p.state === 'pending') ? ' is-waiting' : '')
          }
          role={turn.state === 'running' ? 'status' : undefined}
        >
          {running && ((work.length > 0 || choices.length > 0) && open
            ? <span className="turn-live-dot" aria-hidden="true" />
            : <span className="turn-spinner" aria-hidden="true" />)}
          {turn.state === 'failed' && <Icon name="info" size={14} />}
          <span>{ending(turn)}</span>
          {running && elapsed !== null && <span className="turn-elapsed" aria-hidden="true">· {liveTime(elapsed)}</span>}
        </p>
      )}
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
      {continueWork && <button className="turn-retry-btn" onClick={continueWork}>{uiText("Continue unfinished work")}</button>}
      {turn.state === 'failed' && !running && !agentTurnLimit(turn) && <button className="turn-retry-btn" onClick={() => askAgain(turn.text)}><Icon name="retry" size={12} /><span>{uiText("Ask again")}</span></button>}
    </div>
  </li>;
}

// A message of the session sent from another window (or before Rho continued it), as the Agent's
// own record keeps it: what was asked, the steps taken and the answer.
export function OutsideTurn({ turn, where, isLatest, turnIdx, agentName, foldAll, forceWorkOpen, isFindMatch, isFindActive, isJumpHit, projectRoot, onPath, onReviewPath, askAgain, onQuote }: {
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
// The selected marks a message carried, as its sender sees them under their words.
function figureNote(brief: any) {
  if (!brief) return null;
  // A cell's plot is named by its number; a saved figure by its file.
  const where = brief.plot !== undefined ? uiText("plot {0}{1}", brief.plot, brief.cell ? (" " + uiText("of cell") + " ") + brief.cell : '') : `${brief.path ?? uiText("a saved figure")}${brief.cell ? (uiText(", saved by cell") + " ") + brief.cell : ''}`;
  return <small className="turn-place">{brief.unavailable ? uiText("Rho couldn't read this figure selection") : uiText("{0} selected mark{1} · {2}", brief.count, brief.count === 1 ? '' : 's', where)}</small>;
}
