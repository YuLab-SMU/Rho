import { getLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import { readWindow, reconcile } from '../src/conversation-window.js';
import { useConversationDelta } from './use-conversation-delta.js';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { LiveValues } from '@rho-workspace/plugin-kernel/ui-light';
import { BrowserApiError, type BrowserClient, type WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import type { PanelDraft } from './studio-panel.js';
import type { UiLocation } from '../src/ui-context.js';
import { agentTurnLimit } from '../src/conversation-presentation.js';
import { projectName } from './home.js';
import { platform, isImeComposing, useImeGuard } from './platform.js';
import { backendOf, useAgentSettings, type SettingValue } from './agent-settings.js';
import { day } from './agent-work.js';
import { ComposerSettings, OpenSettings } from './settings-menu.js';
import { agentDisplayName, ProviderMark } from './brand-marks.js';
import { Icon, type IconName } from './icons.js';
import { stepFocus, useOutside } from './ui/index.js';
import { conversationAgentName, workAgent } from '../src/external-work.js';
import { clock as clockAt } from './timeline-kinds.js';
import { sessionAgent, sessionWhere, type ExternalSummary, type SessionTurn } from './external-conversations.js';
import { customConversationTitle, renameConversationTitle } from './canvas.js';
import type { ProjectFile } from './sources.js';
import { targetAgentFromBackend } from './composer-autocomplete.js';
import type { RemotePlaceRef } from './composer-refs.js';
import { ConversationMoreMenu, ConversationTurnRail, FindInConversationBar, SelectionQuoteButton } from './conversation-tools.js';
import { defaultPlaceIdOf, detectHostFailure, loadConversationEnv, saveConversationEnv, type KernelEnvironmentsState } from './conversation-env.js';
import { useConversationHistory } from './conversation-history.js';
import { OutsideTurn, parseStickyPromptMeta, TurnView } from './conversation-turns.js';
import { store, stored, useConversationDraft } from './use-conversation-draft.js';
import { ConversationComposer } from './conversation-composer.js';
import { useConversationDelivery } from './use-conversation-delivery.js';
import './conversation.css';

// A conversation with an Agent in this project: the person's messages, the Agent's words as they
// arrive, the actions it takes and how each message ended. A session started in a terminal, an
// editor or the Agent's own app opens here too, with its history from the Agent's own record, and
// the next message continues that same session (or a copy, while another window holds it open).
type Read = RhoOutput<'conversation.read'>;
const dayDividerLabel = (ms: number) => {
  const d = new Date(ms), now = new Date();
  if (d.toDateString() === now.toDateString()) return uiText("Today");
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (d.toDateString() === yest.toDateString()) return getLanguage().t.yesterday;
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
};
function CopyCommand({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return <button className="text-button session-command" title={text} onClick={() => navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {})}>
    <Icon name={copied ? 'check' : 'prompt'} size={13} />{copied ? uiText("Copied") : uiText("Copy terminal command")}</button>;
}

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
  const [loaded, setRead] = useState<Read | null>(null);
  const read = loaded?.conversation.conversationId === openId ? loaded : null;
  const [problem, setProblem] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const composer = useConversationDraft(projectId, openId, input, setProblem);
  const { edit, waiting, startQuote } = composer;
  const settings = useAgentSettings(client, projectId), [configuring, setConfiguring] = useState(false);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [manualPlaceId, setManualPlaceId] = useState<string | null>(() => loadConversationEnv(projectId, selectedId ? (selectedId === 'new' ? null : selectedId) : stored(openKey)));
  const [dismissedFailureKey, setDismissedFailureKey] = useState<string | null>(null);
  const [workFoldAll, setWorkFoldAll] = useState<{ seq: number; open: boolean } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const renameIme = useImeGuard();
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
  const [loadedSession, setOutside] = useState<{ id: string; turns: SessionTurn[]; earlier: boolean } | null>(null), [copy, setCopy] = useState(false), [handoff, setHandoff] = useState(false);
  const outside = loadedSession?.id === session?.id ? loadedSession : null;
  const openConv = summary ?? read?.conversation ?? null;
  const rawAgentName = sessionOpen
    ? (session ? sessionAgent(session) : 'Agent')
    : openId
      ? (openConv ? conversationAgentName(openConv) : 'Agent')
      : settings.name(settings.backend);
  const agentName = rawAgentName === 'Agent' ? 'Agent' : agentDisplayName(rawAgentName);
  const mark = sessionOpen ? (session ? sessionAgent(session) : null) : agentName === 'Agent' ? null : agentName;
  const activeOriginLabel = !sessionOpen && (summary || read?.conversation) ? originTagOf(summary ?? read!.conversation) : null;
  const rawTitle = (openId && (customConversationTitle(projectId, openId) || notesTitles?.get(openId))) || (sessionOpen ? session?.title ?? uiText("Agent session") : summary?.agentTitle || summary?.title || read?.conversation.title || uiText("Conversation"));
  const parsedStickyTitle = parseStickyPromptMeta(rawTitle);
  const title = parsedStickyTitle
    ? `${parsedStickyTitle.anchor} · ${parsedStickyTitle.noteText}`
    : rawTitle.replace(/^(?:preview-)?note-[a-z0-9-]+\s+(?:on\s+)?/i, '') || rawTitle;
  const where = session ? sessionWhere(session) : uiText("another window");
  const {
    items, turns, sectionRef, turnsRef, end, scrolled, following, unseen, followLatest,
    hasAnyWork, turnRailEntries, visibleTurnIdx, jumpToTurn, highlights,
    copyConversationMd, exportConversationMd, findOpen, setFindOpen, find,
  } = useConversationHistory(openId, read, outside?.turns, replayAt, title, agentName);
  useEffect(() => {
    setManualPlaceId(loadConversationEnv(projectId, openId));
    setDismissedFailureKey(null);
    setWorkFoldAll(null);
    setRenaming(false);
  }, [projectId, openId]);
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
    readWindow(client, projectId, openId, 50, read).then(value => { if (current) { setRead(previous => reconcile(previous, value)); setProblem(''); } }, error => {
      if (!current) return;
      if (error instanceof BrowserApiError && error.error.kind === 'not_found') { open(null); setProblem(uiText("This conversation is not available in this project. Nothing was started.")); return; }
      setProblem(uiText("Rho couldn't load this conversation — your history is safe on disk; refresh to retry."));
    });
    return () => { current = false; };
  }, [client, projectId, openId, summary?.version, snapshot.refreshBase]);
  function open(id: string | null) { setOpenId(id); store(openKey, id); onOpen?.(id); setProblem(''); followLatest(); }
  useEffect(() => { onShown?.(openId); return () => onShown?.(null); }, [openId]);
  function askAgain(text: string) { followLatest(); edit(text); input.current?.focus(); }
  const last = read?.turns.at(-1), answering = !!openId && (last?.state === 'running' || summary?.state === 'running');
  const refreshedFailureRef = useRef<string | null>(null);
  useEffect(() => {
    if (last?.state !== 'failed' || !openId) return;
    const key = `${openId}:${last.id}:${last.endedAt ?? ''}`;
    if (refreshedFailureRef.current === key) return;
    refreshedFailureRef.current = key;
    void settings.refresh();
  }, [openId, last?.id, last?.state, last?.endedAt]);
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
  const useContextFork = Boolean(sessionOpen && session && (!session.continueWith || handoff));
  const blocked = sessionOpen && (!session || (!useContextFork && !!session.open && !copy));

  const includeEnv = Boolean(kernelPlaces?.enabled && (isManualEnv || selectedPlaceId !== 'local'));
  const envCtx: UiLocation | undefined = uiContext
    ? { ...uiContext, ...(includeEnv ? { executionPlace: selectedPlaceId } : {}) }
    : (includeEnv ? { page: 'overview', executionPlace: selectedPlaceId } : undefined);
  const location = panel?.selection && envCtx ? { ...envCtx, panelSelection: panel.selection } : envCtx;
  const delivery = useConversationDelivery(composer, {
    client, projectId, openId, last, answering, blocked: blocked || !!panel?.problem, uiContext,
    location: sessionOpen ? envCtx : location,
    session: sessionOpen ? (useContextFork
      ? { backend: settings.backend, continue: { session: openId!, copy: true, mode: 'context-fork' } }
      : { continue: { session: openId!, copy, mode: 'native' } }) : undefined,
    setProblem, setRead,
    onSent() { followLatest(); onSent?.(); },
    onDispatch() { if (attachment) onDetach?.(); },
    onAccepted(next, conversationId, current) {
      if (panel && next.uiContext?.panelSelection === panel.selection) removePanel?.(panel);
      if (next.kind === 'start' && validManualPlace) {
        saveConversationEnv(projectId, conversationId, validManualPlace);
        saveConversationEnv(projectId, null, null);
      }
      if (!current) return;
      onStarted?.(conversationId);
      if (next.kind === 'start') open(conversationId);
    },
  });
  const { busy, retry, continueWork } = delivery;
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
  const targetAgent = targetAgentFromBackend(
    sessionOpen
      ? (useContextFork ? { backend: settings.backend } : { producer: session?.producer })
      : openId
        ? { backend: openBackend, client: openClient }
        : { backend: settings.backend },
  );
  const activeAgentDisplay = sessionOpen && useContextFork ? settings.name(settings.backend) : agentName;
  function commitRename() {
    if (!openId) { setRenaming(false); return; }
    const next = renameDraft.trim();
    if (next && next !== title) renameConversationTitle(projectId, openId, next);
    setRenaming(false);
  }
  const resolveConversationTitle = (cid: string) => {
    const found = listed.find(item => item.id === cid);
    return found?.title ?? notesTitles?.get(cid) ?? customConversationTitle(projectId, cid) ?? null;
  };
  const promptHistory = items.map(entry => entry.outside ? entry.outside.prompt : entry.rho?.text ?? '').filter(Boolean);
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
        {openId && items.length > 0 && <button type="button" className={'icon-button' + (findOpen ? ' is-active' : '')} aria-label={uiText("Find in conversation")} aria-pressed={findOpen} title={uiText("Find in conversation ({0})", platform !== 'other' ? '⌘F' : 'Ctrl+F')} onClick={() => setFindOpen(v => !v)}><Icon name="search" size={14} /></button>}
        {openId && <button type="button" className="icon-button" aria-label={uiText("New conversation")} title={uiText("New conversation")} onClick={() => { open(null); setTimeout(() => input.current?.focus()); }}><Icon name="plus" size={15} /></button>}
        <ConversationMoreMenu
          keepAnswer={delivery.keepAnswer} toggleKeep={() => delivery.keepNext(!delivery.keepAnswer)}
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
        />
        {onClose && <button type="button" className="icon-button" aria-label={uiText("Close Agent")} title={uiText("Close")} onClick={onClose}><Icon name="close" size={15} /></button>}
      </span>
    </header>
    <FindInConversationBar {...find} />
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
          const highlight = highlights(idx, itemKey);
          const { rho: turn, outside: other } = entry;
          const node = other
            ? <OutsideTurn key={'o-' + other.id} turn={other} where={where} isLatest={isLatest} turnIdx={idx} agentName={agentName} foldAll={workFoldAll} {...highlight} projectRoot={snapshot.project.root} onPath={onPath} onReviewPath={onReviewPath} askAgain={askAgain} onQuote={startQuote} />
            : read && turn
              ? <TurnView key={projectId + '/' + openId + '/' + turn.id} fetchAnswer={() => client.call('conversation.read', {
                  projectId, conversationId: openId!, turnId: turn.id, fullAnswer: true
                }).then(page => page.archivedAnswer)} turn={turn} at={replayAt} isLatest={isLatest} turnIdx={idx} agentName={agentName} foldAll={workFoldAll} {...highlight} running={turn.state === 'running' && turn.id === turns?.at(-1)?.id} observation={read.observation} projectRoot={snapshot.project.root} conversationId={openId} resolveConversationTitle={resolveConversationTitle} choosing={choosing} askAgain={askAgain} onQuote={startQuote} onPath={onPath} onReviewPath={onReviewPath} continueWork={replayAt === null && turn.id === last?.id && agentTurnLimit(turn) && !waiting && !busy ? () => continueWork(turn) : undefined} choose={(turnId, permissionId, optionId) => {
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
        <small>{uiText("Use")} <code>@</code> {uiText("to reference files, variables, or servers, and")} <code>/</code> {uiText("or")} <code>$</code> {uiText("for skills.")}</small>
      </div>
      <div className="intro-starters" role="group" aria-label={uiText("Suggested prompts")}>
        {introStarters.map(starter => <button key={starter.label} type="button" className="intro-starter" onClick={() => { edit(starter.prompt); setTimeout(() => input.current?.focus()); }}>
          <Icon name={starter.icon} size={14} /><span>{starter.label}</span>
        </button>)}
      </div>
    </div>}
    <div className="conversation-composer">
      {!following && <button type="button" className={'jump-latest' + (unseen ? ' unseen' : '')} aria-label={(unseen ? (uiText("New activity ·") + " ") : '') + uiText("Jump to latest")} title={unseen ? uiText("New activity below") : uiText("Jump to latest")} onClick={followLatest}>
        {unseen && <span className="jump-latest-dot" aria-hidden="true" />}
        <Icon name="arrow-down" size={14} />
        {unseen && <span>{uiText("New")}</span>}
      </button>}
      {waiting && !busy && <p role="alert">{uiText("Your message was not confirmed. Retry sends the same message once.")}<button className="small-button" onClick={retry}>{uiText("Retry")}</button></p>}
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
      <ConversationComposer composer={composer} delivery={delivery} read={read} agentName={agentName}
        settings={settings} blocked={blocked} promptHistory={promptHistory}
        placeholder={blocked ? uiText("Continue it where it is open, or continue a copy.") : attachment && !answering ? uiText("Ask about the selected marks…") : answering ? uiText("Queue follow-up for {0} — press Enter to queue…", agentName) : useContextFork ? uiText("Continue a copy with ") + settings.name(settings.backend) + '…' : sessionOpen ? (uiText("Continue this session with") + " ") + agentName + '…' : openId ? uiText("Reply to {0} — @ for context, / or $ for skills", agentName) : uiText("Ask {0} — @ for context, / or $ for skills", agentName)}
        sources={{ client, snapshot, listed, openId, files, values, remotePlaces, targetAgent, activeAgentDisplay,
          selectedId, question, onInsertedQuestion, insertSkill, onInsertedSkill, setProblem }}
        attachments={{ panel, removePanel, attachment, onDetach, onPath }}
        environment={{ kernelPlaces, hostFailure, selectedPlaceId, isManualEnv, chooseExecutionEnv, onOpenServers, setDismissedFailureKey }}>
        {sessionOpen ? (useContextFork && !waiting ? <ComposerSettings state={settings} onManageAgents={onManageAgents} /> : <span />) : openId ? (openClient && <OpenSettings options={read?.observation?.config?.options ?? settings.offered(openBackend)?.options ?? null} values={read?.config ?? {}} agent={agentName}
          disabled={answering || configuring || !read} checking={settings.checking.has(openBackend)} checkProblem={settings.checkProblem[openBackend]} onCheck={() => void settings.check(openBackend)}
          onChoose={(id, value) => void configure(id, value)} />)
          : !waiting && <ComposerSettings state={settings} onManageAgents={onManageAgents} />}
      </ConversationComposer>
    </div>
    {/* After the composer, so the newest lines end above it rather than behind it. */}
    <div ref={end} />
  </section>;
}
