import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { currentPlanEntry } from '../src/conversation-presentation.js';
import { getLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import { platform, isImeComposing } from './platform.js';
import { useOutside } from './ui/index.js';
import { SelectedItems, type PanelDraft } from './studio-panel.js';
import type { AgentSettingsState } from './agent-settings.js';
import { Icon } from './icons.js';
import { money, tokens } from './agent-manage.js';
import { spendAmount, spendBasis, spendOf } from './holds.js';
import type { Spend } from '../src/file-describer.js';
import { clock } from './conversation-history.js';
import { readDroppedFilesToRefs, refIconName } from './composer-refs.js';
import { PromptStashBar, QueuedMessagesPanel } from './conversation-tools.js';
import { ConversationEnvPicker, detectHostFailure, EnvFailureBanner, type KernelEnvironmentsState } from './conversation-env.js';
import { ConversationInput } from './conversation-input.js';
import { useConversationCompletion, type CompletionSources } from './use-conversation-completion.js';
import type { ConversationDraft } from './use-conversation-draft.js';
import type { ConversationDelivery } from './use-conversation-delivery.js';

type Read = RhoOutput<'conversation.read'>;
type Observation = Read['observation'];
const gaugeTier = (pct: number | null) => pct === null ? 'low' : pct >= 90 ? 'crit' : pct >= 75 ? 'high' : pct >= 50 ? 'mid' : 'low';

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

function contextUsage(usage: NonNullable<Observation>['usage']) {
  const share = usage && usage.size > 0 ? Math.min(1, usage.used / usage.size) : null;
  const pct = share !== null ? Math.round(share * 100) : null;
  const left = usage && usage.size > 0 ? Math.max(0, usage.size - usage.used) : null;
  const tier = gaugeTier(pct);
  const spent = usage?.cost ? money(usage.cost.amount, usage.cost.currency) : null;
  return { usage, share, pct, left, tier, spent };
}

function ContextGaugePopover({ observation, agent, spend, describing, onDescribing, onClose }: {
  observation: NonNullable<Observation>; agent: string; spend: Spend | null; describing: boolean;
  onDescribing: (enabled: boolean) => void; onClose: () => void;
}) {
  const entries = observation.plan?.entries ?? [];
  const { usage, share, pct, left, tier, spent } = contextUsage(observation.usage);
  return <div className="session-popover" role="dialog" aria-label={uiText("Context usage and session details")}
    onKeyDown={event => { if (event.key === 'Escape' && !isImeComposing(event)) { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
    {usage && <section className="session-context">
      <p className="session-row"><span>{uiText("Context Usage")}</span><strong className={'session-pct tier-' + tier}>{pct !== null ? pct + '%' : '—'}</strong></p>
      {share !== null && <span className={'session-bar tier-' + tier} aria-hidden="true"><span style={{ width: Math.max(0.8, share * 100) + '%' }} /></span>}
      <p className="session-note">{left === null
        ? uiText("{0} tokens used · window size unknown", usage.used.toLocaleString())
        : uiText("{0} of {1} tokens used · {2} available", usage.used.toLocaleString(), usage.size.toLocaleString(), left.toLocaleString())}</p>
      <p className="session-note">{uiText("The Agent has not reported when it will compact this context.")}</p>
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

interface ComposerProps {
  composer: ConversationDraft;
  delivery: ConversationDelivery;
  sources: CompletionSources;
  read: Read | null;
  agentName: string;
  settings: Pick<AgentSettingsState, 'describing' | 'describeFiles'>;
  promptHistory: string[];
  placeholder: string;
  blocked: boolean;
  attachments: {
    panel: PanelDraft | null;
    removePanel?: (draft: PanelDraft) => void;
    attachment?: { label: string; count: number } | null;
    onDetach?: () => void;
    onPath?: (path: string) => void;
  };
  environment: {
    kernelPlaces?: KernelEnvironmentsState;
    hostFailure: ReturnType<typeof detectHostFailure>;
    selectedPlaceId: string;
    isManualEnv: boolean;
    chooseExecutionEnv: (place: string, manual: boolean) => void;
    onOpenServers?: () => void;
    setDismissedFailureKey: (key: string) => void;
  };
  children: ReactNode;
}

export function ConversationComposer({ composer, delivery, sources, read, agentName, settings, promptHistory,
  placeholder, blocked, attachments, environment, children }: ComposerProps) {
  const { attachment, onDetach, panel, removePanel, onPath } = attachments;
  const { kernelPlaces, hostFailure, selectedPlaceId, isManualEnv, chooseExecutionEnv, onOpenServers, setDismissedFailureKey } = environment;
  const { client, files, openId, snapshot, activeAgentDisplay } = sources;
  const projectId = snapshot.project.id;
  const last = read?.turns.at(-1);
  const { draft, edit, input, refs, setRefs, queue, setQueue, replyQuote, setReplyQuote, composerExpanded, waiting,
    stash, stashOpen, setStashOpen, stashCurrentOrToggle, restoreStash, deleteStash } = composer;
  const { busy, send, stop, canQueue, canSend, answering, sendNextQueued } = delivery;
  const [gaugeOpen, setGaugeOpen] = useState(false);
  const [envPickerOpen, setEnvPickerOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const active = useRef(composer.scope);
  useLayoutEffect(() => {
    active.current = composer.scope;
    dragDepthRef.current = 0;
    setDragOver(false);
    setGaugeOpen(false);
    setEnvPickerOpen(false);
  }, [composer.scope]);
  const composerBoxRef = useRef<HTMLDivElement>(null), gaugeBtnRef = useRef<HTMLButtonElement>(null);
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
  const completion = useConversationCompletion(composer, sources, read, blocked, composerBoxRef);
  const { refPickerOpen, pickerOpen, closePickers, totalAvailableSkills } = completion;
  async function attachFileList(fileList: FileList | null | undefined) {
    if (!fileList || !fileList.length) return;
    const added = await readDroppedFilesToRefs(fileList, files);
    if (active.current !== composer.scope || !added.length) return;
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

  const { usage: obsUsage, share: obsShare, pct: obsPct, left: obsLeft, tier: obsTier, spent: obsSpent }
    = contextUsage(read?.observation?.usage ?? null);
  const obsLabel = !obsUsage ? uiText("Session details")
    : obsPct === null ? uiText("{0} tokens used · window size unknown", obsUsage.used.toLocaleString())
    : uiText("Context usage {0}%, {1} of {2} tokens", obsPct, tokens(obsUsage.used), tokens(obsUsage.size));
  const obsTooltip = !obsUsage ? uiText("Session details & file descriptions")
    : [obsLabel, obsLeft !== null ? uiText("{0} tokens available", tokens(obsLeft)) : '', obsSpent].filter(Boolean).join(' · ');

  return <>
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
          closePickers();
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
      {completion.popovers}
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
      <ConversationInput composer={composer} completion={completion} blocked={blocked} placeholder={placeholder}
        promptHistory={promptHistory} attachFileList={attachFileList} submit={canQueue || (!answering && canSend) ? send : undefined} />
      <div className="composer-bar">
        {children}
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
                closePickers();
              }
              setEnvPickerOpen(next);
            }}
            onSelect={chooseExecutionEnv}
            onOpenServers={onOpenServers}
          />
        )}
        <span className="composer-bar-right">
          {composerExpanded && <span className="composer-expand-hint" aria-hidden="true">{platform !== 'other' ? '⌘↵' : 'Ctrl+↵'}</span>}
          {!waiting && !blocked && (
            <>
              <button
                type="button"
                className={'icon-button composer-tool-btn' + (refPickerOpen ? ' is-active' : '')}
                aria-haspopup="dialog"
                aria-expanded={refPickerOpen}
                aria-label={uiText("Reference files, variables, or servers")}
                title={uiText("Reference files, variables, servers, or chats (@)")}
                onClick={() => { setGaugeOpen(false); completion.toggleReferences(); }}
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
                  title={draft.trim() ? uiText("Stash current draft ({0})", platform !== 'other' ? '⌘⇧S' : 'Ctrl+Shift+S') : uiText("Restore stashed drafts ({0})", stash.length)}
                  onClick={stashCurrentOrToggle}
                >
                  <Icon name="bookmark" size={13} />
                </button>
              )}
            </>
          )}
          {completion.skillsAllowed && !waiting && !blocked && (
            <button
              type="button"
              className="composer-skills-btn"
              aria-haspopup="listbox"
              aria-expanded={pickerOpen}
              title={uiText("Insert a skill or command for {0} (/ or $)", activeAgentDisplay)}
              onClick={() => { setGaugeOpen(false); completion.toggleSkills(); }}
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
            aria-label={obsLabel}
            title={obsTooltip}
            onClick={() => { closePickers(); setGaugeOpen(v => !v); }}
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
            : <button type="button" className="composer-send" aria-label={busy ? uiText("Sending…") : openId ? uiText("Send") : uiText("Start")} title={(openId ? uiText("Send") : uiText("Start")) + (composerExpanded ? ` (${platform !== 'other' ? '⌘Enter' : 'Ctrl+Enter'})` : (" " + uiText("(Enter · Shift+Enter for new line)")))} disabled={!canSend} onClick={send}><Icon name="arrow-up" size={15} stroke={2.1} /></button>}
        </span>
      </div>
    </div>
  </>;
}
