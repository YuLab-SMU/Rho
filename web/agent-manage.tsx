import { uiLocale, uiText } from './i18n/messages.js';
import { storeAgentTab, storedAgentTab, type AgentTab } from './agent-tab.js';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { commandText, commandWords, effortSetting, isBackend, modelSetting, ModelPicker, ordered, otherAcp, refreshAgentSettings, SettingSelect, split, useAgentSettings, valueName, when, type AgentSettingsState, type Backend, type DetectedAgent, type InstalledAgent, type SettingOption, type SettingValue } from './agent-settings.js';
import { ConversationTurns, day } from './agent-work.js';
import { abilities } from './agents.js';
import { agentDisplayName, BrandMark, brandOf, ProviderMark } from './brand-marks.js';
import { Icon } from './icons.js';
import { AdvancedAcpActivity, OutsideAgents, rhoToolCommand } from './outside-agents.js';
import { ActionButton, HoldButton, listRowVariants, RollingNumber, springs } from './ui/index.js';
import './agent-manage.css';
import { SessionRow, useExternalConversations, type ExternalSummary } from './external-conversations.js';
import { conversationAgentName, workAgent } from '../src/external-work.js';

// The Agent page: every conversation with an Agent in this project, wherever it was started, to
// find, continue, export or clear away; and the Agents on this computer, with the model new
// conversations use and the setup that lets an Agent you run elsewhere use this project.
type Summary = NonNullable<WorkspaceSnapshot['conversations']>[number];
type Listed = RhoOutput<'conversation.list'>['conversations'][number];
type Tab = AgentTab;

type AgentKey = 'claude-code' | 'codex' | 'other';
const agentKeys: AgentKey[] = ['claude-code', 'codex', 'other'];
const agentNames: Record<AgentKey, string> = { 'claude-code': 'Claude Code', codex: 'Codex', get other() { return uiText("Other Agents"); } };
const backendOf = (summary: Pick<Summary, 'backend' | 'client'>): Backend | null => isBackend(summary.backend) ? summary.backend : summary.client === 'codex' ? 'codex-acp' : summary.client === 'acp' ? 'acp' : summary.backend === 'claude-cli' ? null : 'claude-acp';
// An ACP Agent is named as it named itself; its mark is its maker's when Rho has one, else its initial.
const agentOf = (s: { client: string; backend?: string; adapter?: { name: string } | null; origin?: { producer: string; where: string; mode?: 'native' | 'context-fork' } | null }) => conversationAgentName(s);
const AgentMark = ({ summary, size }: { summary: { client: string; backend?: string; adapter?: { name: string } | null; origin?: { producer: string; where: string; mode?: 'native' | 'context-fork' } | null }; size: number }) => <ProviderMark name={agentOf(summary)} size={size} />;
export function tokens(n: number) { return n < 1000 ? String(Math.round(n)) : n < 1e6 ? (n / 1000).toFixed(n < 1e4 ? 1 : 0).replace(/\.0$/, '') + 'K' : (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M'; }
export function money(amount: number, currency = 'USD') {
  const sign = currency === 'USD' ? '$' : currency + ' ';
  return amount > 0 && amount < 0.001 ? '<' + sign + '0.001' : sign + amount.toFixed(amount < 1 ? 3 : 2);
}
function ago(iso: string) {
  const ms = Date.now() - Date.parse(iso);
  if (!(ms >= 0)) return day(iso);
  if (ms < 60000) return uiText("just now");
  if (ms < 3600000) return Math.round(ms / 60000) + (" " + uiText("min ago"));
  if (ms < 6 * 3600000) return Math.round(ms / 3600000) + (" " + uiText("h ago"));
  return day(iso);
}
function dayGroup(iso: string) {
  const at = new Date(iso), today = new Date(), yesterday = new Date(); yesterday.setDate(today.getDate() - 1);
  return at.toDateString() === today.toDateString() ? uiText("Today") : at.toDateString() === yesterday.toDateString() ? uiText("Yesterday") : at.toLocaleDateString(uiLocale(), { weekday: 'short', month: 'short', day: 'numeric' });
}
const stateNames: Record<string, string> = { get running() { return uiText("Working"); }, get failed() { return uiText("Failed"); }, get stopped() { return uiText("Stopped"); }, get unknown() { return uiText("Outcome unknown"); }, get idle() { return uiText("Not started"); } };
const cost = (summary: Pick<Summary, 'usage' | 'costUsd'>) => summary.usage?.cost ? money(summary.usage.cost.amount, summary.usage.cost.currency) : typeof summary.costUsd === 'number' ? money(summary.costUsd) : null;

// What a row says about the model and effort, in the Agent's own names when it offered them.
function names(summary: Summary | Listed, settings: AgentSettingsState) {
  const backend = backendOf(summary), options = backend ? settings.offered(backend)?.options : null;
  const model = modelSetting(options), effort = effortSetting(options);
  const modelName = summary.model ? valueName(model, summary.model) : '';
  const effortValue = effort && summary.config && effort.id in summary.config ? summary.config[effort.id] : null;
  return { model: split(modelName).name, modelFull: modelName, effort: effort && effortValue !== null ? valueName(effort, effortValue) : '' };
}

export function AgentPage({ client, snapshot, notesTitles, exists, onContinue, onPath, onNew, onOpened, extra, tab: shownTab, onTab }: { tab?: AgentTab; onTab?: (tab: AgentTab) => void; notesTitles?: ReadonlyMap<string, string>; client: BrowserClient; snapshot: WorkspaceSnapshot; exists: (path: string) => boolean; onContinue: (id: string) => void; onPath: (path: string) => void; onNew: () => void; onOpened: (compositionId: string, viewId?: string) => void; extra?: ReactNode }) {
  const settings = useAgentSettings(client, snapshot.project.id);
  useEffect(() => refreshAgentSettings(client, snapshot.project.id), [client, snapshot.project.id]);
  // A conversation's first session tells Rho what its Agent offers: while a row's Agent has no
  // names here, they are read again each time that conversation changes.
  const unnamed = (snapshot.conversations ?? []).filter(c => { const backend = backendOf(c); return backend && !settings.offered(backend); }).map(c => c.conversationId + '@' + c.version).join();
  useEffect(() => { if (unnamed) refreshAgentSettings(client, snapshot.project.id); }, [client, snapshot.project.id, unnamed]);
  // The sidebar has a row for each tab, so the application holds which one shows; alone, the page holds it.
  const [ownTab, setOwnTab] = useState<Tab>(storedAgentTab);
  const tab = shownTab ?? ownTab;
  const choose = (next: Tab) => { setOwnTab(next); storeAgentTab(next); onTab?.(next); };
  const external = useExternalConversations(client, snapshot.project.id);
  const count = (snapshot.conversations?.length ?? 0) + external.sessions.filter(s => !s.conversationId).length;
  return <div className="agent-page">
    <div className="agent-tabs" role="tablist" aria-label={uiText("Agent page")}>
      <button role="tab" aria-selected={tab === 'conversations'} onClick={() => choose('conversations')}>
        {uiText("Conversations")}{count > 0 && <span className="tab-count"><RollingNumber value={count} /></span>}
        {tab === 'conversations' && <motion.span layoutId="rho-agent-tab-bar" className="agent-tab-indicator" transition={springs.pill} aria-hidden="true" />}
      </button>
      <button role="tab" aria-selected={tab === 'agents'} onClick={() => choose('agents')}>
        {uiText("Agents")}
        {tab === 'agents' && <motion.span layoutId="rho-agent-tab-bar" className="agent-tab-indicator" transition={springs.pill} aria-hidden="true" />}
      </button>
    </div>
    {tab === 'conversations' ? <>
      <Conversations client={client} snapshot={snapshot} notesTitles={notesTitles} settings={settings} exists={exists} onContinue={onContinue} onPath={onPath} onNew={onNew} external={external} />
      {extra}
    </> : <AgentsTab key={snapshot.project.id} state={settings} client={client} snapshot={snapshot} onOpened={onOpened} />}
  </div>;
}

// ——— Conversations ———

function Conversations({ client, snapshot, notesTitles, settings, exists, onContinue, onPath, onNew, external }: { notesTitles?: ReadonlyMap<string, string>; external: ReturnType<typeof useExternalConversations>; client: BrowserClient; snapshot: WorkspaceSnapshot; settings: AgentSettingsState; exists: (path: string) => boolean; onContinue: (id: string) => void; onPath: (path: string) => void; onNew: () => void }) {
  const projectId = snapshot.project.id;
  const [query, setQuery] = useState(''), [agent, setAgent] = useState<'all' | AgentKey>('all');
  const [open, setOpen] = useState<string | null>(null), [showTrash, setShowTrash] = useState(false);
  const [trash, setTrash] = useState<Listed[] | null>(null), [problem, setProblem] = useState(''), [notice, setNotice] = useState<{ text: string; undo?: () => void } | null>(null);
  const list = useMemo(() => [...(snapshot.conversations ?? [])].sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running') || b.lastAt.localeCompare(a.lastAt)), [snapshot.conversations]);
  const signature = list.map(c => c.conversationId + '@' + c.version).join('|');
  // The trash is read with the page and again whenever the project's conversations change.
  useEffect(() => {
    let live = true;
    client.call('conversation.list', { projectId, trashed: true }).then(value => { if (live) setTrash(value.conversations); }, () => { if (live) setTrash(null); });
    return () => { live = false; };
  }, [client, projectId, signature]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(null), 8000); return () => clearTimeout(timer); }, [notice]);
  // Sessions a Rho conversation already continues are listed as that conversation.
  const sessions = external.sessions.filter(c => !c.conversationId);
  const keyOf = (c: Summary | ExternalSummary): AgentKey => 'producer' in c ? (c.producer === 'claude-code' ? 'claude-code' : c.producer === 'codex' ? 'codex' : 'other') : c.client === 'codex' ? 'codex' : c.client === 'acp' ? 'other' : 'claude-code';
  const all: Array<Summary | ExternalSummary> = [...list, ...sessions];
  const counts = Object.fromEntries(agentKeys.map(key => [key, all.filter(c => keyOf(c) === key).length])) as Record<AgentKey, number>;
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = (c: Summary | ExternalSummary) => ('producer' in c ? [notesTitles?.get(c.id) ?? '', c.title, c.where ?? '', c.sessionId] : [notesTitles?.get(c.conversationId) ?? '', c.agentTitle, c.title, names(c, settings).modelFull, c.origin?.where ?? '']).concat(agentNames[keyOf(c)]).join(' ').toLowerCase();
  const combined = all.filter(c => (agent === 'all' || keyOf(c) === agent) && words.every(word => text(c).includes(word)));
  combined.sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running') || b.lastAt.localeCompare(a.lastAt));
  const groups = [...new Set(combined.map(c => dayGroup(c.lastAt)))].map(label => ({ label, rows: combined.filter(c => dayGroup(c.lastAt) === label) }));
  async function act(method: 'conversation.trash' | 'conversation.restore' | 'conversation.delete', summary: Summary | Listed) {
    setProblem('');
    try {
      await client.call(method, { projectId, conversationId: summary.conversationId });
      const title = '“' + (summary.agentTitle || summary.title) + '”';
      if (method === 'conversation.trash') { setNotice({ text: (uiText("Moved") + " ") + title + (" " + uiText("to the trash.")), undo: () => void act('conversation.restore', summary) }); if (open === summary.conversationId) setOpen(null); }
      else if (method === 'conversation.restore') setNotice({ text: (uiText("Restored") + " ") + title + '.' });
      else setNotice({ text: (uiText("Deleted") + " ") + title + '.' });
      const next = await client.call('conversation.list', { projectId, trashed: true });
      setTrash(next.conversations);
    } catch (error) { setProblem(error instanceof Error ? error.message : uiText("That did not work.")); }
  }
  if (!all.length && !external.problem && !external.omitted && !trash?.length) return <div className="empty-state agent-empty"><span className="empty-symbol"><Icon name="spark" size={26} stroke={1.5} /></span><h2>{uiText("No conversations yet")}</h2>
    <p>{uiText("Ask the Agent to explore or change this project. What it reads, changes and runs is kept here.")}</p><button className="primary" onClick={onNew}><Icon name="prompt" size={16} />{uiText("New conversation")}</button></div>;
  return <section className="conversations" aria-label={uiText("Conversations")}>
    <div className="conv-toolbar">
      <label className="conv-search"><Icon name="search" size={15} /><input type="search" placeholder={uiText("Search conversations")} aria-label={uiText("Search conversations")} value={query} onChange={event => setQuery(event.target.value)} /></label>
      {Object.values(counts).filter(n => n > 0).length > 1 && <div className="agent-choice conv-filter" role="radiogroup" aria-label="Agent">
        {(['all', ...agentKeys] as const).filter(which => which === 'all' || counts[which] > 0).map(which => <button key={which} role="radio" aria-checked={agent === which} className={agent === which ? 'selected' : ''} onClick={() => setAgent(which)}>
          {agent === which && <motion.span layoutId="rho-conv-filter-pill" className="agent-choice-pill" transition={springs.pill} aria-hidden="true" />}
          {which !== 'all' && <BrandMark brand={which === 'other' ? 'deepseek-harness' : which} size={14} />}{which === 'all' ? uiText("All") : agentNames[which]}<span className="tab-count"><RollingNumber value={which === 'all' ? all.length : counts[which]} /></span></button>)}
      </div>}
      <button className={'conv-trash-toggle' + (showTrash ? ' selected' : '')} aria-pressed={showTrash} onClick={() => setShowTrash(v => !v)}><Icon name="trash" size={15} />{uiText("Trash")}{trash && trash.length > 0 && <span className="tab-count"><RollingNumber value={trash.length} /></span>}</button>
    </div>
    {notice && <p className="conv-notice" role="status">{notice.text}{notice.undo && <button className="text-button" onClick={() => { notice.undo!(); setNotice(null); }}>{uiText("Undo")}</button>}</p>}
    {problem && <p className="inline-error" role="alert">{problem}</p>}
    {external.problem && <p className="inline-error" role="alert">{uiText("The sessions your Agents keep for this folder could not be read:")} {external.problem} {uiText("Retrying.")}</p>}
    {external.omitted > 0 && <p className="conv-notice" role="status">{external.omitted} {uiText("more")} {external.omitted === 1 ? uiText("session") : uiText("sessions")} {uiText("in this folder")} {external.omitted === 1 ? uiText("is") : uiText("are")} {uiText("not listed.")}</p>}
    {showTrash ? <TrashList trash={trash} settings={settings} onRestore={summary => void act('conversation.restore', summary)} onDelete={summary => void act('conversation.delete', summary)} />
      : groups.length ? groups.map(group => <div key={group.label} className="conv-day">
        <h3 className="conv-day-label">{group.label}</h3>
        <ul className="conv-rows"><AnimatePresence mode="popLayout" initial={false}>{group.rows.map((summary, idx) => 'producer' in summary ? <SessionRow key={summary.id} summary={summary} onOpen={() => onContinue(summary.id)} /> : <ConversationRow key={summary.conversationId} index={idx} client={client} snapshot={snapshot} summary={summary} noteTitle={notesTitles?.get(summary.conversationId)} settings={settings} expanded={open === summary.conversationId}
          onToggle={() => setOpen(id => id === summary.conversationId ? null : summary.conversationId)} exists={exists} onContinue={onContinue} onPath={onPath} onTrash={() => void act('conversation.trash', summary)} onProblem={setProblem} />)}</AnimatePresence></ul>
      </div>)
      : problem || external.problem ? null : <div className="empty-state compact"><p>{all.length ? uiText("No conversation matches “") + query.trim() + '”.' : uiText("Every conversation is in the trash.")}</p>{query && <button onClick={() => setQuery('')}>{uiText("Clear search")}</button>}</div>}
  </section>;
}

function Usage({ summary }: { summary: Summary | Listed }) {
  const usage = summary.usage, spent = cost(summary);
  if (!usage && !spent) return null;
  const share = usage && usage.size > 0 ? Math.min(1, usage.used / usage.size) : null;
  return <div className="conv-usage" title={usage ? uiText("{0} of {1} tokens of context in use", usage.used.toLocaleString(), usage.size.toLocaleString()) : undefined}>
    {usage && <span className="conv-context">{tokens(usage.used)}<small> / {tokens(usage.size)}</small>{share !== null && <span className="conv-meter" aria-hidden="true"><span style={{ width: Math.max(2, share * 100) + '%' }} /></span>}</span>}
    {spent && <span className="conv-cost">{spent}</span>}
  </div>;
}

function ConversationRow({ index, client, snapshot, summary, noteTitle, settings, expanded, onToggle, exists, onContinue, onPath, onTrash, onProblem }: {
  index: number; client: BrowserClient; snapshot: WorkspaceSnapshot; summary: Summary; noteTitle?: string; settings: AgentSettingsState; expanded: boolean; onToggle: () => void;
  exists: (path: string) => boolean; onContinue: (id: string) => void; onPath: (path: string) => void; onTrash: () => void; onProblem: (text: string) => void;
}) {
  const named = names(summary, settings), running = summary.state === 'running', title = noteTitle || summary.agentTitle || summary.title;
  const meta = [ago(summary.lastAt), named.model, named.effort && named.effort + ' effort', summary.turns + (summary.turns === 1 ? ' message' : ' messages'), summary.origin && (summary.origin.copyOf ? (uiText("Copy of a session from") + " ") : (uiText("Started in") + " ")) + summary.origin.where].filter(Boolean);
  const [exporting, setExporting] = useState(false);
  async function exportIt() {
    setExporting(true);
    try { await exportMarkdown(client, snapshot, summary, named.modelFull); } catch (error) { onProblem(error instanceof Error ? error.message : uiText("The conversation could not be exported.")); } finally { setExporting(false); }
  }
  const originFrom = summary.origin?.producer && workAgent(summary.origin.producer) !== agentOf(summary) ? workAgent(summary.origin.producer) : null;
  return <motion.li layout="position" custom={index} variants={listRowVariants} initial="initial" animate="animate" exit="exit" transition={{ layout: springs.snappy }} className={'conv-row' + (expanded ? ' open' : '') + (running ? ' running' : '')}>
    <div className="conv-line">
      <button className="conv-toggle" onClick={() => onContinue(summary.conversationId)}>
        <AgentMark summary={summary} size={20} />
        <span className="conv-text">
          <span className="conv-title">{title}</span>
          <span className="conv-meta">{meta.map((part, i) => <span key={i} title={i === 1 ? named.modelFull : undefined}>{part}</span>)}
            {originFrom && <span className="conv-origin-tag" title={uiText("Continued copy in {0} from {1}", agentOf(summary), originFrom)}>{uiText("From")} {originFrom}</span>}
            {(stateNames[summary.state] || summary.turnLimit) && <span className={'conv-state ' + summary.state}>{running && <span className="pulse-dot" aria-hidden="true" />}{summary.turnLimit ? uiText("Turn limit reached") : summary.waitingPermission ? uiText("Needs your choice") : stateNames[summary.state]}</span>}</span>
        </span>
      </button>
      <Usage summary={summary} />
      <div className="conv-actions">
        <button className="conv-continue" onClick={() => onContinue(summary.conversationId)}>{running ? uiText("Follow") : uiText("Open")}</button>
        <span className={'conv-actions-reveal' + (expanded || exporting ? ' pinned' : '')}>
          <ActionButton className="icon-button" aria-label={(uiText("Export") + " ") + title + (" " + uiText("as Markdown"))} title={uiText("Export as Markdown")} loading={exporting} loadingLabel={uiText("Exporting…")} onClick={() => void exportIt()}><Icon name="download" size={16} /></ActionButton>
          <button className="icon-button" aria-label={(uiText("Move") + " ") + title + (" " + uiText("to the trash"))} title={running ? uiText("Stop the Agent before moving this to the trash") : uiText("Move to the trash")} disabled={running} onClick={onTrash}><Icon name="trash" size={16} /></button>
        </span>
        <button className="icon-button conv-chevron" aria-label={(expanded ? uiText("Hide") : uiText("Show")) + (" " + uiText("details of") + " ") + title} aria-expanded={expanded} onClick={onToggle}><Icon name="chevron" size={15} /></button>
      </div>
    </div>
    {expanded && <div className="conv-details">
      <Facts summary={summary} modelFull={named.modelFull} settings={settings} />
      <div className="conv-work"><h4>{uiText("What it did")}</h4><ConversationTurns client={client} snapshot={snapshot} summary={summary} exists={exists} onContinue={onContinue} onPath={onPath} /></div>
    </div>}
  </motion.li>;
}

function Copyable({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return <span className="conv-copy"><code>{text}</code><button className="icon-button" aria-label={(uiText("Copy") + " ") + label} title={copied ? uiText("Copied") : uiText("Copy")} onClick={() => navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {})}><Icon name={copied ? 'check' : 'copy'} size={14} /></button></span>;
}
// The record's facts, in the order a person asks about them.
function Facts({ summary, modelFull, settings }: { summary: Summary | Listed; modelFull: string; settings: AgentSettingsState }) {
  const backend = backendOf(summary), options = backend ? settings.offered(backend)?.options ?? [] : [];
  // The person's choices besides the model, which has its own line.
  const chosen = Object.entries(summary.config ?? {}).map(([id, value]) => { const option = options.find(o => o.id === id); return option && option.category !== 'model' ? (option.category === 'thought_level' ? uiText("Effort") : option.name) + ' ' + valueName(option, value) : null; }).filter(Boolean);
  const usage = summary.usage, spent = cost(summary);
  const first = new Date(summary.createdAt), last = new Date(summary.lastAt);
  const span = day(summary.createdAt) + (Math.abs(last.getTime() - first.getTime()) > 60000 ? ' – ' + (first.toDateString() === last.toDateString() ? last.toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : day(summary.lastAt)) : '');
  return <dl className="conv-facts">
    {summary.agentTitle && summary.agentTitle !== summary.title && <><dt>{uiText("Asked")}</dt><dd>{summary.title}</dd></>}
    <dt>{uiText("Time")}</dt><dd>{span}</dd>
    <dt>Agent</dt><dd>{agentOf(summary)}{summary.adapter && summary.adapter.name !== agentOf(summary) ? ' · ' + summary.adapter.name.split('/').at(-1) : ''}{summary.adapter?.version ? ' ' + summary.adapter.version : ''}</dd>
    {summary.origin && <><dt>{uiText("Origin")}</dt><dd>{summary.origin.mode === 'context-fork' ? uiText("Continued copy from {0} ({1})", workAgent(summary.origin.producer), summary.origin.where) : uiText("Continued from {0} ({1})", workAgent(summary.origin.producer), summary.origin.where)}</dd></>}
    {summary.model && <><dt>{uiText("Model")}</dt><dd>{modelFull !== summary.model ? <>{modelFull} <code className="conv-value">{summary.model}</code></> : <code className="conv-value">{summary.model}</code>}</dd></>}
    {chosen.length > 0 && <><dt>{uiText("Settings")}</dt><dd>{chosen.join(' · ')}</dd></>}
    {usage && <><dt>{uiText("Context")}</dt><dd>{tokens(usage.used)} {uiText("of")} {tokens(usage.size)} {uiText("tokens ·")} {Math.round(usage.used / Math.max(1, usage.size) * 100)}%</dd></>}
    {spent && <><dt>{uiText("Cost")}</dt><dd>{spent}{uiText(", as")} {agentOf(summary)} {uiText("reported it")}</dd></>}
    {summary.sessionId && <><dt>{uiText("Session")}</dt><dd><Copyable text={summary.sessionId} label={uiText("session identity")} /></dd></>}
    {summary.sessionId && (summary.client === 'claude-code' || summary.client === 'codex') && <><dt>{uiText("In a terminal")}</dt><dd><Copyable text={(summary.client === 'codex' ? 'codex resume ' : 'claude --resume ') + summary.sessionId} label={uiText("command that continues this session in a terminal")} /></dd></>}
    <dt>{uiText("Record")}</dt><dd><Copyable text={'.rho/rho/conversations/' + summary.conversationId + '.json'} label={uiText("record path")} /></dd>
  </dl>;
}

function TrashList({ trash, settings, onRestore, onDelete }: { trash: Listed[] | null; settings: AgentSettingsState; onRestore: (summary: Listed) => void; onDelete: (summary: Listed) => void }) {
  const [confirm, setConfirm] = useState<string | null>(null);
  if (!trash) return <p className="muted" role="status">{uiText("Reading the trash…")}</p>;
  if (!trash.length) return <div className="empty-state compact"><p>{uiText("The trash is empty.")}</p></div>;
  return <div className="conv-trash">
    <p className="conv-trash-note">{uiText("Conversations here are kept whole and can be restored. Deleting removes Rho's record; the Agent keeps its own copy of the session.")}</p>
    <ul className="conv-rows"><AnimatePresence mode="popLayout" initial={false}>{trash.map((summary, idx) => {
      const named = names(summary, settings), title = summary.agentTitle || summary.title;
      return <motion.li layout="position" custom={idx} variants={listRowVariants} initial="initial" animate="animate" exit="exit" transition={{ layout: springs.snappy }} key={summary.conversationId} className="conv-row trashed">
        <div className="conv-line">
          <div className="conv-toggle static"><AgentMark summary={summary} size={20} /><span className="conv-text"><span className="conv-title">{title}</span>
            <span className="conv-meta">{[(uiText("Moved here") + " ") + (summary.trashedAt ? ago(summary.trashedAt) : ''), named.model, summary.turns + (summary.turns === 1 ? (" " + uiText("message")) : (" " + uiText("messages")))].filter(Boolean).map((part, i) => <span key={i}>{part}</span>)}</span></span></div>
          <Usage summary={summary} />
          <div className="conv-actions">
            {confirm === summary.conversationId ? <span className="conv-confirm" role="group" aria-label={(uiText("Delete") + " ") + title}>
              <span>{uiText("Delete for good?")}</span><HoldButton className="danger" durationMs={680} holdHint={uiText("Hold to delete…")} onConfirm={() => { setConfirm(null); onDelete(summary); }}>{uiText("Hold to delete")}</HoldButton><button onClick={() => setConfirm(null)}>{uiText("Cancel")}</button></span>
              : <><button onClick={() => onRestore(summary)}><Icon name="restore" size={15} />{uiText("Restore")}</button>
                <button className="icon-button" aria-label={(uiText("Delete") + " ") + title} title={uiText("Delete")} onClick={() => setConfirm(summary.conversationId)}><Icon name="close" size={15} /></button></>}
          </div>
        </div>
      </motion.li>;
    })}</AnimatePresence></ul>
  </div>;
}

// The whole conversation as Markdown: each message, what the Agent did step by step and what it
// answered. Paths inside the project are written relative to it.
async function exportMarkdown(client: BrowserClient, snapshot: WorkspaceSnapshot, summary: Summary, model: string) {
  const read = await client.call('conversation.read', { projectId: snapshot.project.id, conversationId: summary.conversationId, limit: 200 });
  const agent = agentOf(summary), root = snapshot.project.root.replace(/\/+$/, '') + '/';
  const local = (text: string) => text.split(root).join('');
  const stamp = (iso: string) => new Date(iso).toLocaleString(uiLocale(), { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const out = ['# ' + (summary.agentTitle || summary.title), '', [agent, model, read.turns.length + (read.turns.length === 1 ? ' message' : ' messages'), stamp(summary.createdAt)].filter(Boolean).join(' · '), ''];
  if (read.first > 0) out.push(`_${read.first} earlier ${read.first === 1 ? uiText("message is") : uiText("messages are")} not included._`, '');
  for (const turn of read.turns) {
    out.push('## You · ' + stamp(turn.sentAt), '', turn.text.trim(), '', '## ' + agent + (turn.endedAt ? ' · ' + stamp(turn.endedAt) : ''), '');
    let listing = false;
    for (const step of turn.steps) {
      if (step.kind === 'tool') {
        const detail = step.detail ? ' `' + local(step.detail).replace(/`/g, "'").replace(/\s+/g, ' ').slice(0, 300) + '`' : '';
        out.push('- ' + (step.title ? local(step.title) : step.tool ?? uiText("Step")) + (step.title && step.detail && local(step.title).includes(local(step.detail).slice(0, 40)) ? '' : detail) + (step.outcome && step.outcome !== 'returned' ? ' _(' + (step.outcome === 'rejected' ? 'refused' : step.outcome) + ')_' : ''));
        listing = true; continue;
      }
      if (listing) { out.push(''); listing = false; }
      if (step.kind === 'text' && step.text) out.push(step.text.trim() + (step.cut ? '\n\n_(cut)_' : ''), '');
      if (step.kind === 'error' && step.text) out.push('> ' + step.text.trim(), '');
    }
    if (listing) out.push('');
    if (turn.state !== 'completed') out.push('_' + (turn.state === 'running' ? uiText("Still answering when exported.") : (stateNames[turn.state] ?? turn.state) + '.') + (turn.problem ? ' ' + turn.problem : '') + '_', '');
  }
  const name = (summary.agentTitle || summary.title).replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'conversation';
  const url = URL.createObjectURL(new Blob([out.join('\n')], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = name + '.md'; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ——— Agents ———

const providerOf = (value: { name: string; group?: string }) => value.group ?? split(value.name).group;
const markOf = (which: Backend) => which === 'codex-acp' ? 'codex' as const : 'claude-code' as const;

type Window = NonNullable<WorkspaceSnapshot['agents']>[number];
// A client that leaves its MCP library's default name says nothing about the Agent:
// Hermes sends the Python SDK's `mcp`. The session name the Agent chose names it then.
const ownClient = (window: Window) => window.client && !/^mcp$/i.test(window.client.name) ? window.client : null;
const windowName = (window: Window) => {
  const client = ownClient(window)?.name;
  return client && brandOf(client) ? client : window.label ?? client ?? uiText("Agent session");
};
const keyOfName = (name: string) => brandOf(name) ?? 'name:' + name.toLowerCase();
const backendKey = (state: AgentSettingsState, which: Backend) =>
  otherAcp(which) ? keyOfName(state.name(which)) : which === 'codex-acp' ? 'codex' : 'claude-code';
const modelShortName = (state: AgentSettingsState, which: Backend): string => {
  const offered = state.offered(which), choices = state.choices(which);
  const { model } = ordered(offered?.options ?? []);
  if (!model) return '';
  const chosen = model.id in choices ? choices[model.id] as string : null;
  const current = model.values?.find(v => v.value === (chosen ?? model.current));
  return current ? split(current.name).name : '';
};

// The windows of each Agent, by Agent: those Rho starts, and the others, which connected from
// their own windows only.
function windowsByAgent(state: AgentSettingsState, snapshot?: WorkspaceSnapshot) {
  const keyOf = (which: Backend) => backendKey(state, which);
  const windows = (snapshot?.agents ?? []).filter(agent => !agent.conversationId);
  const startable = new Set(state.list.map(keyOf));
  const others = new Map<string, Window[]>();
  for (const window of windows) { const key = keyOfName(windowName(window)); if (!startable.has(key)) others.set(key, [...(others.get(key) ?? []), window]); }
  return { keyOf, windows, others };
}

interface UnifiedAgentCard {
  key: string;
  slug: string;
  name: string;
  windows: Window[];
  liveWindows: number;
  panelBackend: Backend | null;
  panelFound: boolean;
  isPanelDefault: boolean;
  modelName: string;
  configured: boolean;
  hasRhoSkill: boolean;
  kind: DetectedAgent['kind'] | null;
  directConnect: 'claude-code' | 'codex' | null;
  acpCommand: string[] | null;
}

function buildUnifiedCards(state: AgentSettingsState, snapshot: WorkspaceSnapshot): UnifiedAgentCard[] {
  const map = new Map<string, UnifiedAgentCard>();
  const ensure = (key: string, name: string, slug: string): UnifiedAgentCard => {
    let card = map.get(key);
    if (!card) {
      card = {
        key,
        slug,
        name: agentDisplayName(name),
        windows: [],
        liveWindows: 0,
        panelBackend: null,
        panelFound: false,
        isPanelDefault: false,
        modelName: '',
        configured: false,
        hasRhoSkill: false,
        kind: null,
        directConnect: null,
        acpCommand: null,
      };
      map.set(key, card);
    }
    return card;
  };

  // 1. Connected external windows (non-conversation principals such as Antigravity, WorkBuddy, terminal Claude/Codex).
  const externalWindows = (snapshot.agents ?? []).filter(agent => !agent.conversationId);
  for (const win of externalWindows) {
    const rawName = windowName(win);
    const key = keyOfName(rawName);
    const card = ensure(key, rawName, (brandOf(rawName) ?? win.label ?? rawName).toLowerCase().replace(/[^a-z0-9._-]+/g, '-'));
    card.windows.push(win);
    if (!win.ended) card.liveWindows++;
  }

  // 2. Panel-startable Agents that are actually found on this computer (or selected as default).
  for (const which of state.list) {
    const avail = state.available(which);
    const found = avail?.found !== false;
    const isDefault = which === state.backend;
    if (!found && !isDefault) continue;
    const name = state.name(which);
    const key = backendKey(state, which);
    const card = ensure(key, name, key.replace(/^name:/, ''));
    card.panelBackend = which;
    card.panelFound = found;
    card.isPanelDefault = isDefault;
    card.modelName = modelShortName(state, which);
  }

  // 3. Auto-detected locally installed & configured Agents (including non-ACP desktop apps and CLIs).
  for (const item of state.detected) {
    const key = keyOfName(item.name);
    const existing = map.get(key);
    // Keep the top grid calm: only surface newly discovered items if they are actually configured
    // locally (or already connected/panel-ready). Unconfigured CLI-only tools stay inside the drawer.
    if (!item.configured && !existing) continue;
    const card = ensure(key, item.name, item.id);
    card.slug = item.id;
    card.configured = card.configured || item.configured;
    card.hasRhoSkill = card.hasRhoSkill || Boolean(item.hasRhoSkill);
    card.kind = item.kind;
    if (item.directConnect) card.directConnect = item.directConnect;
    if (item.acpCommand?.length) card.acpCommand = item.acpCommand;
    if (!card.panelBackend && isBackend(item.panelBackend) && state.list.includes(item.panelBackend)) {
      card.panelBackend = item.panelBackend;
      card.panelFound = state.available(item.panelBackend)?.found !== false;
      card.isPanelDefault = item.panelBackend === state.backend;
      card.modelName = modelShortName(state, item.panelBackend);
    }
  }

  // Fill ACP commands for installed unadded ACP agents that matched a connected window.
  for (const inst of state.installed) {
    const card = map.get(keyOfName(inst.name));
    if (card && !card.acpCommand && !card.panelBackend) card.acpCommand = inst.command;
  }

  const rank = (c: UnifiedAgentCard) =>
    c.liveWindows > 0 ? 0
      : c.isPanelDefault ? 1
      : c.panelBackend && c.panelFound ? 2
      : c.configured ? 3
      : c.windows.length > 0 ? 4
      : 5;

  return [...map.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

// Visual Agents page: starts with an intuitive 2-mode schematic, surfaces auto-detected configured
// local Agents & connected windows, keeps external (no-ACP) connection right at hand, and tucks
// built-in panel & ACP configuration into a clean collapsible drawer.
function AgentsTab({ state, client, snapshot, onOpened }: { state: AgentSettingsState; client: BrowserClient; snapshot: WorkspaceSnapshot; onOpened: (compositionId: string, viewId?: string) => void }) {
  const [activeWay, setActiveWay] = useState<'external' | 'panel'>('external');
  const [panelOpen, setPanelOpen] = useState(false);
  const [openBackend, setOpenBackend] = useState<Backend | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [showAllDetected, setShowAllDetected] = useState(false);
  const connectRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  const cards = useMemo(() => buildUnifiedCards(state, snapshot), [state.settings, state.backend, snapshot.agents]);
  const liveExternalCards = cards.filter(c => c.liveWindows > 0);
  const totalLiveWindows = liveExternalCards.reduce((sum, c) => sum + c.liveWindows, 0);
  const primaryExternal = liveExternalCards[0] ?? null;

  const activePanelBackend = state.list.includes(state.backend) ? state.backend : (state.list.find(b => state.available(b)?.found !== false) ?? state.backend);
  const activePanelName = state.name(activePanelBackend);
  const activePanelModel = modelShortName(state, activePanelBackend);
  const readyPanelCount = state.list.filter(b => state.available(b)?.found !== false).length;

  const selectedCard = selectedKey ? cards.find(c => c.key === selectedKey) ?? null : null;
  const initialLimit = Math.max(6, liveExternalCards.length);
  const visibleCards = showAllDetected ? cards : cards.slice(0, initialLimit);
  const hiddenCount = Math.max(0, cards.length - visibleCards.length);

  function chooseExternalMode() {
    setActiveWay('external');
    connectRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function choosePanelMode(focusBackend?: Backend) {
    setActiveWay('panel');
    setPanelOpen(true);
    if (focusBackend) setOpenBackend(focusBackend);
    requestAnimationFrame(() => panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
  }

  return <div className="agents-tab">
    {/* 1. Visual Mental Model: 2 miniature schematic cards */}
    <section className="agents-block" aria-labelledby="agents-modes-heading">
      <div className="agents-kicker-row">
        <h3 id="agents-modes-heading" className="agents-kicker">{uiText("How Agents work with Rho")}</h3>
      </div>
      <div className="agent-mode-grid" role="group" aria-label={uiText("Ways to work with an Agent")}>
        <button type="button" className={'agent-mode-card' + (activeWay === 'external' ? ' selected' : '')} onClick={chooseExternalMode}>
          <div className={'mode-schematic mode-schematic-external' + (totalLiveWindows > 0 ? ' live' : '')} aria-hidden="true">
            <div className="mini-win mini-win-agent">
              <div className="mini-win-bar">
                <span className="mini-dots"><i /><i /><i /></span>
                <span className="mini-win-title">{primaryExternal ? primaryExternal.name : uiText("Your window")}</span>
              </div>
              <div className="mini-win-body">
                {primaryExternal
                  ? <div className="mini-agent-chip"><ProviderMark name={primaryExternal.name} size={13} /><span className="mini-line w70" /></div>
                  : <div className="mini-term-line"><span className="mini-caret">&gt;</span><span className="mini-line w65" /></div>}
                <span className="mini-line w85 muted" />
                <span className="mini-line w50 muted" />
              </div>
            </div>
            <div className="mini-bridge">
              <span className="mini-bridge-track" />
              <span className="mini-bridge-pill">
                <span className="mini-bridge-dot" />
                {uiText("MCP · CLI")}
              </span>
              <span className="mini-bridge-track" />
            </div>
            <div className="mini-win mini-win-rho">
              <div className="mini-win-bar">
                <span className="mini-dots"><i /><i /><i /></span>
                <span className="mini-win-title">Rho</span>
              </div>
              <div className="mini-win-rho-body">
                <div className="mini-rho-nav"><span /><span /><span /></div>
                <div className="mini-rho-stage">
                  <div className="mini-chart-bars"><i style={{ height: '42%' }} /><i style={{ height: '78%' }} /><i style={{ height: '62%' }} /><i style={{ height: '94%' }} /></div>
                  <span className="mini-line w80 muted" />
                </div>
              </div>
            </div>
          </div>
          <div className="mode-card-meta">
            <div className="mode-card-head">
              <strong>{uiText("External Window")}</strong>
              {totalLiveWindows > 0
                ? <span className="mode-pill verified"><span className="status-dot" aria-hidden="true" />{uiText("{0} connected", totalLiveWindows)}</span>
                : <span className="mode-pill">{uiText("No ACP needed")}</span>}
            </div>
            <p>{uiText("Work in Antigravity, WorkBuddy, Cursor, or your terminal — Rho shares Notebook, files & graph.")}</p>
          </div>
        </button>

        <button type="button" className={'agent-mode-card' + (activeWay === 'panel' ? ' selected' : '')} onClick={() => choosePanelMode()}>
          <div className="mode-schematic mode-schematic-panel" aria-hidden="true">
            <div className="mini-win mini-win-unified">
              <div className="mini-win-bar">
                <span className="mini-dots"><i /><i /><i /></span>
                <span className="mini-win-title">Rho · {uiText("Workspace")}</span>
              </div>
              <div className="mini-unified-body">
                <div className="mini-rho-nav"><span /><span /><span /></div>
                <div className="mini-rho-stage">
                  <div className="mini-chart-bars"><i style={{ height: '55%' }} /><i style={{ height: '86%' }} /><i style={{ height: '48%' }} /><i style={{ height: '72%' }} /></div>
                  <span className="mini-line w75 muted" />
                </div>
                <div className="mini-chat-pane">
                  <div className="mini-chat-head">
                    {otherAcp(activePanelBackend)
                      ? <ProviderMark name={activePanelName} size={12} />
                      : <BrandMark brand={markOf(activePanelBackend)} size={12} />}
                    <span className="mini-line w60" />
                  </div>
                  <div className="mini-bubble user" />
                  <div className="mini-bubble agent" />
                  <div className="mini-composer"><span className="mini-composer-send" /></div>
                </div>
              </div>
            </div>
          </div>
          <div className="mode-card-meta">
            <div className="mode-card-head">
              <strong>{uiText("Rho Panel")}</strong>
              <span className="mode-pill accent">
                {otherAcp(activePanelBackend)
                  ? <ProviderMark name={activePanelName} size={12} />
                  : <BrandMark brand={markOf(activePanelBackend)} size={12} />}
                <span>{activePanelName}</span>
              </span>
            </div>
            <p>{uiText("Start and chat with a local Agent right beside your Notebook and files.")}</p>
          </div>
        </button>
      </div>
    </section>

    {/* 2. Auto-detected locally configured & connected Agents */}
    <section className="agents-block" aria-labelledby="agents-detected-heading">
      <div className="agents-kicker-row">
        <div className="agents-kicker-group">
          <h3 id="agents-detected-heading" className="agents-kicker">{uiText("Detected on this computer")}</h3>
          {cards.length > 0 && <span className="tab-count">{cards.length}</span>}
        </div>
        {cards.length > initialLimit && <button type="button" className="agents-more-btn" onClick={() => setShowAllDetected(v => !v)}>
          {showAllDetected ? uiText("Show fewer") : uiText("Show all ({0})", cards.length)}
        </button>}
      </div>
      {!state.settings ? (
        <p className="muted" role={state.problem ? 'alert' : 'status'}>{state.problem || uiText("Reading…")}</p>
      ) : cards.length === 0 ? (
        <p className="agents-empty-note">{uiText("No locally configured Agents detected yet. Connect any external Agent below.")}</p>
      ) : <>
        <div className="detected-grid">
          {visibleCards.map(card => {
            const isSelected = selectedCard?.key === card.key;
            const tone = card.liveWindows > 0 ? 'verified' : card.isPanelDefault ? 'accent' : card.panelBackend && card.panelFound ? 'ready' : card.windows.length > 0 ? 'warn' : 'muted';
            const statusText = card.liveWindows > 0
              ? (card.windows[0]?.last ? uiText("Connected") + ' · ' + day(card.windows[0].last.at).toLowerCase() : uiText("Connected"))
              : card.isPanelDefault
                ? uiText("Panel default") + (card.modelName ? ' · ' + card.modelName : '')
                : card.panelBackend && card.panelFound
                  ? (card.modelName || uiText("Ready in panel"))
                  : card.windows.length > 0
                    ? uiText("Access ended")
                    : card.hasRhoSkill
                      ? uiText("Configured locally") + ' · ' + uiText("Rho Skill")
                      : uiText("Configured locally");
            return <button key={card.key} type="button" className={'detected-card' + (isSelected ? ' selected' : '') + (card.liveWindows > 0 ? ' live' : '')} aria-expanded={isSelected} onClick={() => setSelectedKey(current => current === card.key ? null : card.key)}>
              <span className="detected-card-mark"><ProviderMark name={card.name} size={22} /></span>
              <span className="detected-card-body">
                <span className="detected-card-top">
                  <strong>{card.name}</strong>
                  <span className={'detected-dot ' + tone} aria-hidden="true" />
                </span>
                <span className={'detected-card-sub ' + tone} title={statusText}>{statusText}</span>
              </span>
            </button>;
          })}
        </div>
        {selectedCard && <SelectedAgentInspector
          card={selectedCard}
          client={client}
          snapshot={snapshot}
          state={state}
          onClose={() => setSelectedKey(null)}
          onOpenPanelSettings={backend => choosePanelMode(backend)}
        />}
      </>}
      {state.problem && <p className="inline-error" role="alert">{state.problem}</p>}
    </section>

    {/* 3. Quick Connect for any external Agent (no ACP required) */}
    <div ref={connectRef}>
      <OutsideAgents client={client} snapshot={snapshot} focusAgent={selectedCard ? { id: selectedCard.slug, name: selectedCard.name } : null} />
    </div>

    {/* 4. Collapsible Drawer: Built-in Rho Panel & ACP Agents (collapsed by default) */}
    <section ref={panelRef} className={'panel-drawer' + (panelOpen ? ' open' : '')} aria-labelledby="agents-panel-drawer">
      <button type="button" id="agents-panel-drawer" className="panel-drawer-head" aria-expanded={panelOpen} onClick={() => setPanelOpen(v => !v)}>
        <span className="panel-drawer-left">
          <span className="panel-drawer-icon"><Icon name="chat" size={16} /></span>
          <span className="panel-drawer-title">
            <strong>{uiText("Rho Panel & ACP")}</strong>
            <span className="panel-drawer-counts">
              <span>{uiText("{0} ready", readyPanelCount)}</span>
              {state.installed.length > 0 && <span>{uiText("+{0} ACP", state.installed.length)}</span>}
            </span>
          </span>
        </span>
        <span className="panel-drawer-right">
          <span className="panel-drawer-active">
            {otherAcp(activePanelBackend)
              ? <ProviderMark name={activePanelName} size={15} />
              : <BrandMark brand={markOf(activePanelBackend)} size={15} />}
            <span>{activePanelName}{activePanelModel ? ' · ' + activePanelModel : ''}</span>
          </span>
          <span className="panel-drawer-chevron"><Icon name="chevron" size={15} /></span>
        </span>
      </button>

      {panelOpen && <div className="panel-drawer-body">
        <p className="panel-drawer-intro">{uiText("Choose which local Agent Rho starts inside the right-hand panel for new conversations.")}</p>
        <AgentsPanel state={state} snapshot={snapshot} controlledOpen={openBackend} onOpenChange={setOpenBackend} panelOnly />
        <details className="acp-add-disclosure">
          <summary>
            <span className="acp-add-chevron" aria-hidden="true"><Icon name="chevron" size={14} /></span>
            <span>{uiText("Add more ACP Agents")}</span>
            {state.installed.length > 0 && <span className="tab-count">{uiText("{0} found on PATH", state.installed.length)}</span>}
          </summary>
          <div className="acp-add-body">
            <AddAgents state={state} snapshot={snapshot} />
          </div>
        </details>
        <AdvancedAcpActivity client={client} snapshot={snapshot} onOpened={onOpened} />
      </div>}
    </section>
  </div>;
}

function SelectedAgentInspector({ card, client, snapshot, state, onClose, onOpenPanelSettings }: {
  card: UnifiedAgentCard;
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  state: AgentSettingsState;
  onClose: () => void;
  onOpenPanelSettings: (backend: Backend) => void;
}) {
  const [connecting, setConnecting] = useState(false);
  const [connectMessage, setConnectMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [copied, setCopied] = useState<'prompt' | 'cli' | null>(null);

  useEffect(() => { setConnectMessage(null); setCopied(null); }, [card.key]);

  const acpKey = card.acpCommand ? JSON.stringify(card.acpCommand) : '';
  const addingAcp = Boolean(acpKey && state.adding.has(acpKey));
  const addAcpProblem = acpKey ? state.addProblem[acpKey] : undefined;
  const alreadyAddedDirect = card.directConnect && card.windows.some(w => !w.ended && w.added?.agent === card.directConnect);

  async function directConnect() {
    if (!card.directConnect || connecting) return;
    setConnecting(true); setConnectMessage(null);
    try {
      await client.call('session.connect', { projectId: snapshot.project.id, agent: card.directConnect });
      setConnectMessage({ tone: 'ok', text: uiText("MCP connected to this project. Start a new session in {0} to use it.", card.name) });
    } catch (error) {
      setConnectMessage({ tone: 'error', text: error instanceof Error ? error.message : uiText("Could not connect {0}.", card.name) });
    } finally {
      setConnecting(false);
    }
  }

  async function copyPrompt() {
    try {
      const info = await client.call('session.instructions', { projectId: snapshot.project.id });
      await navigator.clipboard.writeText(info.prompt);
      setCopied('prompt');
      setTimeout(() => setCopied(c => c === 'prompt' ? null : c), 2000);
    } catch {
      setConnectMessage({ tone: 'error', text: uiText("Could not copy. Open “Full setup prompt” below, then select and copy the text.") });
    }
  }

  async function copyCli() {
    try {
      await navigator.clipboard.writeText(rhoToolCommand(snapshot.project.root, card.slug));
      setCopied('cli');
      setTimeout(() => setCopied(c => c === 'cli' ? null : c), 2000);
    } catch { /* ignore */ }
  }

  const kindLabel = card.kind === 'both' ? uiText("Desktop & CLI") : card.kind === 'desktop' ? uiText("Desktop app") : card.kind === 'cli' ? uiText("CLI") : null;

  return <div className="detected-inspector" role="region" aria-label={card.name}>
    <div className="detected-inspector-head">
      <div className="detected-inspector-title">
        <ProviderMark name={card.name} size={20} />
        <strong>{card.name}</strong>
        {kindLabel && <span className="detected-tag">{kindLabel}</span>}
        {card.hasRhoSkill && <span className="detected-tag verified">{uiText("Rho Skill")}</span>}
        {card.isPanelDefault && <span className="detected-tag accent">{uiText("Panel default")}</span>}
      </div>
      <button type="button" className="icon-button" aria-label={uiText("Close details")} title={uiText("Close details")} onClick={onClose}><Icon name="close" size={14} /></button>
    </div>

    {card.windows.length > 0 && <AgentWindows windows={card.windows} snapshot={snapshot} />}

    <div className="detected-inspector-actions">
      {card.directConnect && !alreadyAddedDirect && <button type="button" className="primary small-button" disabled={connecting} onClick={() => void directConnect()}>
        <Icon name="link" size={14} />
        {connecting ? uiText("Connecting…") : uiText("Connect MCP")}
      </button>}
      <button type="button" className="small-button" onClick={() => void copyPrompt()}>
        <Icon name={copied === 'prompt' ? 'check' : 'copy'} size={14} />
        {copied === 'prompt' ? uiText("Copied") : uiText("Copy setup prompt")}
      </button>
      <button type="button" className="small-button" onClick={() => void copyCli()}>
        <Icon name={copied === 'cli' ? 'check' : 'prompt'} size={14} />
        {copied === 'cli' ? uiText("Copied") : uiText("Copy rho tool")}
      </button>
      {card.panelBackend && card.panelFound && <>
        {!card.isPanelDefault && <button type="button" className="small-button" onClick={() => void state.chooseAgent(card.panelBackend!)}>
          {uiText("Use in Rho panel")}
        </button>}
        <button type="button" className="text-button" onClick={() => onOpenPanelSettings(card.panelBackend!)}>
          {uiText("Model & settings…")}
        </button>
      </>}
      {!card.panelBackend && card.acpCommand && <button type="button" className="text-button" disabled={addingAcp} onClick={() => void state.add(card.acpCommand!)}>
        {addingAcp ? uiText("Adding…") : uiText("Enable in Rho panel (ACP)")}
      </button>}
    </div>

    {connectMessage && <p className={connectMessage.tone === 'error' ? 'inline-error' : 'connect-copy-status'} role={connectMessage.tone === 'error' ? 'alert' : 'status'}>{connectMessage.text}</p>}
    {addAcpProblem && <p className="inline-error" role="alert">{addAcpProblem}</p>}
  </div>;
}

export function AgentsPanel({ state, snapshot, controlledOpen, onOpenChange, panelOnly }: {
  state: AgentSettingsState;
  snapshot?: WorkspaceSnapshot;
  controlledOpen?: Backend | null;
  onOpenChange?: (next: Backend | null) => void;
  panelOnly?: boolean;
}) {
  const [localOpen, setLocalOpen] = useState<Backend | null>(null);
  const open = controlledOpen !== undefined ? controlledOpen : localOpen;
  const setOpen = (next: Backend | null) => {
    if (onOpenChange) onOpenChange(next);
    else setLocalOpen(next);
  };
  if (!state.settings) return <p className="muted" role={state.problem ? 'alert' : 'status'}>{state.problem || uiText("Reading…")}</p>;
  const shown = state.list, { keyOf, windows, others } = windowsByAgent(state, snapshot);
  return <>
    <ul className="agent-rows" role="radiogroup" aria-label={uiText("Agent for new conversations")}>
      {shown.map(which => <AgentRow key={which} which={which} state={state} snapshot={snapshot} windows={panelOnly ? [] : windows.filter(w => keyOfName(windowName(w)) === keyOf(which))} open={open === which} onToggle={() => setOpen(open === which ? null : which)} />)}
      {!panelOnly && snapshot && [...others].map(([key, list]) => <WindowsRow key={list[0].principal} windows={list} snapshot={snapshot} state={state} installed={state.installed.find(agent => keyOfName(agent.name) === key) ?? null} />)}
    </ul>
    {state.problem && <p className="inline-error" role="alert">{state.problem}</p>}
  </>;
}

function AgentRow({ which, state, snapshot, windows, open, onToggle }: { which: Backend; state: AgentSettingsState; snapshot?: WorkspaceSnapshot; windows: Window[]; open: boolean; onToggle: () => void }) {
  const offered = state.offered(which), choices = state.choices(which), agent = state.name(which), available = state.available(which);
  const found = available?.found !== false, checking = state.checking.has(which), problem = state.checkProblem[which], isDefault = which === state.backend;
  const { model } = ordered(offered?.options ?? []);
  const chosen = model && model.id in choices ? choices[model.id] as string : null;
  const current = model?.values?.find(v => v.value === (chosen ?? model.current));
  const status = !found ? { tone: 'missing', text: uiText("Not found on this computer") }
    : checking ? { tone: 'busy', text: (uiText("Asking") + " ") + agent + (" " + uiText("what it offers…")) }
    : problem ? { tone: 'failed', text: problem }
    : { tone: 'ready', text: isDefault ? (uiText("New conversations use") + " ") + agent : uiText("Ready") };
  // An Agent that offers no model choice says so rather than showing an empty picker.
  const noModels = !!offered && !model;
  return <li className={'agent-row' + (open ? ' open' : '') + (isDefault ? ' default' : '') + (found ? '' : ' missing')}>
    <div className="agent-row-head">
      <button role="radio" aria-checked={isDefault} className="agent-radio" disabled={!found} title={found ? (uiText("Use") + " ") + agent + (" " + uiText("for new conversations")) : available?.problem} aria-label={(uiText("Use") + " ") + agent + (" " + uiText("for new conversations"))} onClick={() => void state.chooseAgent(which)}><span aria-hidden="true" /></button>
      <span className="agent-row-mark">{otherAcp(which) ? <ProviderMark name={agent} size={22} /> : <BrandMark brand={markOf(which)} size={22} />}</span>
      <div className="agent-row-name">
        <strong>{agent}</strong>
        <span className={'agent-row-status ' + status.tone} role={status.tone === 'failed' ? 'alert' : undefined} title={!found ? available?.problem : undefined}>{status.text}</span>
      </div>
      {(found || state.added(which)) && <div className="agent-row-actions">
        {found && (noModels ? <span className="agent-row-note">{uiText("Chooses its own model")}</span>
          : <ModelPicker option={model} value={chosen} agent={agent} allowDefault checking={checking} checkProblem={problem} className="agent-row-model"
          onChoose={next => model && void state.choose(which, model.id, next)} onCheck={() => void state.check(which)}
          summary={<span className="agent-model-value">{current ? <ProviderMark name={providerOf(current) || agent} size={15} /> : null}<span>{current ? split(current.name).name : agent + uiText("'s default model")}</span>{chosen === null && current && <small>{uiText("default")}</small>}</span>}
          summaryText={(uiText("Model for new") + " ") + agent + ' conversations: ' + (current?.name ?? 'default')} />)}
        <button className="icon-button agent-details-toggle" aria-expanded={open} aria-label={(open ? (uiText("Hide") + " ") : (uiText("Show") + " ")) + agent + (" " + uiText("settings"))} title={open ? uiText("Hide settings") : uiText("More settings")} onClick={onToggle}><Icon name="chevron" size={15} /></button>
      </div>}
    </div>
    {snapshot && windows.length > 0 && <AgentWindows windows={windows} snapshot={snapshot} />}
    {open && <AgentDetails which={which} state={state} />}
  </li>;
}

// An Agent Rho does not start, listed because it connected from its own window. When Rho knows
// its ACP command and finds it installed, one button adds it, so Rho can start it too.
function WindowsRow({ windows, snapshot, state, installed }: { windows: Window[]; snapshot: WorkspaceSnapshot; state: AgentSettingsState; installed: InstalledAgent | null }) {
  const name = agentDisplayName(windowName(windows[0]));
  const live = windows.filter(w => !w.ended).length;
  const key = installed ? JSON.stringify(installed.command) : '', adding = !!installed && state.adding.has(key), problem = installed ? state.addProblem[key] : undefined;
  return <li className="agent-row windows-only">
    <div className="agent-row-head">
      <span className="agent-radio-slot" aria-hidden="true" />
      <span className="agent-row-mark"><ProviderMark name={name} size={22} /></span>
      <div className="agent-row-name">
        <strong>{name}</strong>
        <span className={'agent-row-status' + (adding ? ' busy' : '')}>{adding ? (uiText("Starting") + " ") + name + (" " + uiText("in this project to check it…")) : (live === 0 ? uiText("Its access has ended") : live > 1 ? (uiText("Connected from") + " ") + live + (" " + uiText("windows of its own")) : uiText("Connected from its own window")) + (installed ? '' : (" " + uiText("· Rho does not start it")))}</span>
      </div>
      {installed && <div className="agent-row-actions">
        <button className="small-button" disabled={adding} title={(uiText("Add") + " ") + name + ' (' + commandText(installed.command) + uiText(") so Rho can start it and you can talk to it here")} onClick={() => void state.add(installed.command)}>{adding ? uiText("Adding…") : uiText("Use in Rho")}</button>
      </div>}
    </div>
    {problem && <p className="inline-error agent-add-problem" role="alert">{problem}</p>}
    <AgentWindows windows={windows} snapshot={snapshot} />
  </li>;
}

// Any Agent that speaks ACP can be added: one Rho found installed here, or a command the person
// types. Adding starts it once in this project to check that it answers; no message is sent.
function AddAgents({ state, snapshot }: { state: AgentSettingsState; snapshot: WorkspaceSnapshot }) {
  const [line, setLine] = useState('');
  if (!state.settings) return null;
  const installed = state.installed;
  const typed = commandWords(line), key = typed?.length ? JSON.stringify(typed) : '';
  const typedAdding = !!key && state.adding.has(key), typedProblem = key ? state.addProblem[key] : undefined;
  async function addTyped() { if (typed?.length && await state.add(typed)) setLine(''); }
  return <div className="acp-add-inner">
    <p className="acp-add-note">{uiText("Only needed if you want Rho itself to launch another ACP-compatible CLI inside the right-hand panel.")}</p>
    {installed.length > 0 && <ul className="agent-rows agent-install-rows" aria-label={uiText("Installed on this computer")}>{installed.map(agent => {
      const key = JSON.stringify(agent.command), adding = state.adding.has(key), problem = state.addProblem[key];
      return <li key={agent.id} className="agent-row installable">
        <div className="agent-row-head">
          <span className="agent-radio-slot" aria-hidden="true" />
          <span className="agent-row-mark"><ProviderMark name={agent.name} size={22} /></span>
          <div className="agent-row-name">
            <strong>{agentDisplayName(agent.name)}</strong>
            <span className={'agent-row-status' + (adding ? ' busy' : '')}>{adding ? uiText("Starting it in this project to check it…") : <>{uiText("Installed · starts as")} <code>{commandText(agent.command)}</code></>}</span>
          </div>
          <div className="agent-row-actions"><button className="small-button" disabled={adding} onClick={() => void state.add(agent.command)}>{adding ? uiText("Adding…") : uiText("Add")}</button></div>
        </div>
        {problem && <p className="inline-error agent-add-problem" role="alert">{problem}</p>}
      </li>;
    })}</ul>}
    <form className="agent-add-command" onSubmit={event => { event.preventDefault(); void addTyped(); }}>
      <label htmlFor="agent-add-command">{installed.length ? uiText("Another Agent: the command that starts it as an ACP Agent") : uiText("The command that starts an Agent as an ACP Agent")}</label>
      <div className="agent-add-line">
        <input id="agent-add-command" value={line} placeholder="goose acp" spellCheck={false} autoComplete="off" onChange={event => setLine(event.target.value)} disabled={typedAdding} />
        <button className="small-button" type="submit" disabled={!typed?.length || typedAdding}>{typedAdding ? uiText("Adding…") : uiText("Add")}</button>
      </div>
      {typed === null && <small>{uiText("Close the quote first.")}</small>}
      {typedProblem && <p className="inline-error" role="alert">{typedProblem}</p>}
      <small>{uiText("Its own documentation names the command, such as")} <code>goose acp</code> {uiText("or")} <code>gemini --acp</code>{uiText(". A program on PATH, or the path to one.")}</small>
    </form>
  </div>;
}

// Each window's own session name, what its grant allows and its latest call to Rho.
function AgentWindows({ windows, snapshot }: { windows: Window[]; snapshot: WorkspaceSnapshot }) {
  return <ul className="agent-windows" aria-label={uiText("Connected windows")}>{windows.map(agent => {
    const tone = agent.ended || agent.last?.outcome === 'rejected' ? 'warn' : agent.last?.outcome === 'returned' ? 'verified' : 'waiting';
    const state = agent.ended ? uiText("Access ended") : agent.last?.outcome === 'rejected' ? uiText("Last call refused") : agent.last?.outcome === 'returned' ? uiText("Call verified") : uiText("Waiting for first successful call");
    return <li key={agent.principal} className="agent-window" data-rho-agent-session={agent.ended ? 'ended' : 'granted'}>
      <div className="agent-window-line"><span className={'agent-window-state ' + tone}><span className="status-dot" aria-hidden="true" />{state}</span>
        <span>{uiText("Own window")} <strong>{agent.label ?? uiText("Agent session")}</strong>{ownClient(agent) ? <span className="agent-window-client"> · {agent.client!.name}{agent.client!.version ? ' ' + agent.client!.version : ''}</span> : null}</span></div>
      <small>{agent.ended ? uiText("Ask your Agent to connect again using the setup prompt below.") : abilities(agent, snapshot)}{agent.last ? <> {uiText("· last call")} {day(agent.last.at).toLowerCase()} · <code>{agent.last.method}</code></> : null}</small>
      {!agent.ended && !agent.last && <small>{uiText("Access is ready. Configuration has not been verified. Ask your Agent to call rho_index.")}</small>}
      {!agent.ended && agent.last?.outcome === 'rejected' && <small>{uiText("Ask your Agent to check the error and retry with the same connection.")}</small>}
    </li>;
  })}</ul>;
}

function AgentDetails({ which, state }: { which: Backend; state: AgentSettingsState }) {
  const added = state.added(which);
  if (state.available(which)?.found === false) return <div className="agent-details">{added && <AddedCommand which={which} state={state} />}</div>;
  return <FoundDetails which={which} state={state} />;
}
// How Rho starts an Agent the person added, and taking it out again. Its conversations stay.
function AddedCommand({ which, state }: { which: Backend; state: AgentSettingsState }) {
  const added = state.added(which), agent = state.name(which);
  if (!added) return null;
  return <div className="agent-detail-row"><span className="agent-detail-label">{uiText("Started as")}</span>
    <div className="agent-detail-body"><p className="agent-detail-note"><code title={added.command.join(' ')}>{commandText(added.command)}</code>{uiText(", added")} {when(added.addedAt)}.
      <button className="text-button" onClick={() => void state.remove(which)} title={(uiText("Stop offering") + " ") + agent + (" " + uiText("for new conversations. Its conversations stay."))}>{uiText("Remove from Rho")}</button></p></div></div>;
}
function FoundDetails({ which, state }: { which: Backend; state: AgentSettingsState }) {
  const offered = state.offered(which), choices = state.choices(which), agent = state.name(which);
  const checking = state.checking.has(which);
  const { model, effort, mode, rest } = ordered(offered?.options ?? []);
  const choose = (id: string) => (value: SettingValue | null) => void state.choose(which, id, value);
  const value = (option: SettingOption) => option.id in choices ? choices[option.id] : null;
  const chosen = model && model.id in choices ? choices[model.id] as string : null;
  const values = model?.values ?? [];
  const providers = [...new Set(values.map(providerOf).filter(Boolean))].map(name => ({ name, values: values.filter(v => providerOf(v) === name) }));
  // Values with no provider are the Agent's own names (Claude Code's opus, sonnet…) when others
  // carry one; otherwise they are simply its models.
  const own = values.filter(v => !providerOf(v));
  const [provider, setProvider] = useState<string | null>(null);
  const shown = providers.find(p => p.name === provider) ?? null;
  const settings = [effort, mode, ...rest].filter((o): o is SettingOption => !!o);
  if (!offered) return <div className="agent-details"><p className="agent-details-empty">{uiText("Rho has not asked")} {agent} {uiText("which models and settings it offers. Asking starts")} {agent} {uiText("in a project for a few seconds; no message is sent.")}
    <button className="small-button" disabled={checking} onClick={() => void state.check(which)}>{checking ? uiText("Asking…") : (uiText("Ask") + " ") + agent}</button></p><AddedCommand which={which} state={state} /></div>;
  const pick = (next: string) => model && void state.choose(which, model.id, next === chosen ? null : next);
  return <div className="agent-details">
    {settings.length > 0 && <div className="agent-detail-row"><span className="agent-detail-label">{uiText("Settings")}</span>
      <div className="agent-detail-body agent-settings-row">{settings.map(option => <SettingSelect key={option.id} option={option} value={value(option)} allowDefault onChoose={choose(option.id)} />)}</div></div>}
    {own.length > 0 && providers.length > 0 && <div className="agent-detail-row"><span className="agent-detail-label">{agent}{uiText("'s names")}</span>
      <div className="agent-detail-body">
        <p className="agent-detail-note">{agent} {uiText("decides what each of these runs, from its own settings.")}</p>
        <ul className="agent-tiers">{own.map(v => <li key={v.value} className={v.value === (chosen ?? model!.current) ? 'current' : ''}>
          <code>{v.value}</code><span className="agent-tier-name">{split(v.name).name}</span><span className="agent-tier-runs">{v.description ?? ''}</span>
          <button className={'small-button' + (v.value === chosen ? ' selected' : '')} aria-pressed={v.value === chosen} onClick={() => pick(v.value)}>{v.value === chosen ? uiText("Chosen") : uiText("Choose")}</button>
        </li>)}</ul>
      </div></div>}
    {values.length > 0 && <div className="agent-detail-row"><span className="agent-detail-label">{uiText("Models")}</span>
      <div className="agent-detail-body">
        {providers.length > 0 ? <div className="agent-providers" role="group" aria-label={uiText("Providers")}>{providers.map(p => <button key={p.name} className={'agent-provider' + (p.name === provider ? ' selected' : '') + (p.values.some(v => v.value === chosen) ? ' holds' : '')} aria-pressed={p.name === provider}
          onClick={() => setProvider(current => current === p.name ? null : p.name)}><ProviderMark name={p.name} size={16} /><span>{p.name}</span><small>{p.values.length}</small></button>)}</div> : null}
        {(shown ?? (providers.length ? null : { name: agent, values })) && <ul className="agent-model-list" aria-label={(shown?.name ?? agent) + (" " + uiText("models"))}>{(shown?.values ?? values).map(v => <li key={v.value}>
          <button className={v.value === chosen ? 'selected' : ''} aria-pressed={v.value === chosen} title={v.value + (v.description ? '\n' + v.description : '')} onClick={() => pick(v.value)}>
            <span>{split(v.name).name}</span>{v.value === model!.current && <small>{agent}{uiText("'s default")}</small>}{v.value === chosen && <Icon name="check" size={14} />}</button></li>)}</ul>}
      </div></div>}
    <div className="agent-detail-row"><span className="agent-detail-label">{uiText("Offered by")}</span>
      <div className="agent-detail-body"><p className="agent-detail-note">{offered.adapter ? offered.adapter.name.split('/').at(-1) + (offered.adapter.version ? ' ' + offered.adapter.version : '') : agent}, {offered.source === 'check' ? (uiText("checked") + " ") : (uiText("seen in a conversation") + " ")}{when(offered.at)}.{offered.omitted ? (" " + uiText("{0} more {1} not listed.", offered.omitted, offered.omitted === 1 ? uiText("value is") : uiText("values are"))) : ''}
        <button className="text-button" disabled={checking} onClick={() => void state.check(which)}>{checking ? uiText("Asking…") : uiText("Check again")}</button></p></div></div>
    {!values.length && !settings.length && <div className="agent-detail-row"><span className="agent-detail-label">{uiText("Models")}</span>
      <div className="agent-detail-body"><p className="agent-detail-note">{agent} {uiText("offers no model or setting to choose here; it uses its own.")}</p></div></div>}
    <AddedCommand which={which} state={state} />
  </div>;
}
