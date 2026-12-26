import { uiLocale, uiText } from './i18n/messages.js';
import { storeAgentTab, storedAgentTab, type AgentTab } from './agent-tab.js';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { commandText, commandWords, effortSetting, isBackend, modelSetting, ModelPicker, ordered, otherAcp, refreshAgentSettings, SettingSelect, split, useAgentSettings, valueName, when, type AgentSettingsState, type Backend, type InstalledAgent, type SettingOption, type SettingValue } from './agent-settings.js';
import { ConversationTurns, day } from './agent-work.js';
import { abilities } from './agents.js';
import { agentDisplayName, BrandMark, brandOf, ProviderMark } from './brand-marks.js';
import { Icon } from './icons.js';
import { OutsideAgents } from './outside-agents.js';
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

// Every Agent of this project in one list, shown the same way however it works here: the Agents
// Rho can start for new conversations, and the Agents running in their own windows that connected
// themselves. A window is listed under the Agent it belongs to, by the name its MCP client gave
// itself, else by the name the Agent chose for the connection. The setup prompt follows.
function AgentsTab({ state, client, snapshot, onOpened }: { state: AgentSettingsState; client: BrowserClient; snapshot: WorkspaceSnapshot; onOpened: (compositionId: string, viewId?: string) => void }) {
  return <div className="agents-tab">
    <section className="agents-section" aria-labelledby="agents-here">
      <header className="agents-section-head">
        <h2 id="agents-here">{uiText("Agents for this project")}</h2>
        <p>{uiText("Rho starts the Agents you can choose here for new conversations, each with its own sign-in and settings, and you talk to them in Rho's Agent panel. An Agent working in its own window, such as a terminal, an editor or its app, is listed once it connects itself to this project: it uses the project from that window, and you talk to it there. Use in Rho adds it, so Rho can start it too. Their sessions in this folder are under Conversations.")}</p>
      </header>
      <AgentsPanel state={state} snapshot={snapshot} />
    </section>
    <AddAgents state={state} snapshot={snapshot} />
    <OutsideAgents client={client} snapshot={snapshot} onOpened={onOpened} />
  </div>;
}

type Window = NonNullable<WorkspaceSnapshot['agents']>[number];
// A client that leaves its MCP library's default name says nothing about the Agent:
// Hermes sends the Python SDK's `mcp`. The session name the Agent chose names it then.
const ownClient = (window: Window) => window.client && !/^mcp$/i.test(window.client.name) ? window.client : null;
const windowName = (window: Window) => {
  const client = ownClient(window)?.name;
  return client && brandOf(client) ? client : window.label ?? client ?? uiText("Agent session");
};
const keyOfName = (name: string) => brandOf(name) ?? 'name:' + name.toLowerCase();
// The windows of each Agent, by Agent: those Rho starts, and the others, which connected from
// their own windows only.
function windowsByAgent(state: AgentSettingsState, snapshot?: WorkspaceSnapshot) {
  const keyOf = (which: Backend) => otherAcp(which) ? keyOfName(state.name(which)) : which === 'codex-acp' ? 'codex' : 'claude-code';
  const windows = (snapshot?.agents ?? []).filter(agent => !agent.conversationId);
  const startable = new Set(state.list.map(keyOf));
  const others = new Map<string, Window[]>();
  for (const window of windows) { const key = keyOfName(windowName(window)); if (!startable.has(key)) others.set(key, [...(others.get(key) ?? []), window]); }
  return { keyOf, windows, others };
}

export function AgentsPanel({ state, snapshot }: { state: AgentSettingsState; snapshot?: WorkspaceSnapshot }) {
  const [open, setOpen] = useState<Backend | null>(null);
  if (!state.settings) return <p className="muted" role={state.problem ? 'alert' : 'status'}>{state.problem || uiText("Reading…")}</p>;
  const shown = state.list, { keyOf, windows, others } = windowsByAgent(state, snapshot);
  return <>
    <ul className="agent-rows" role="radiogroup" aria-label={uiText("Agent for new conversations")}>
      {shown.map(which => <AgentRow key={which} which={which} state={state} snapshot={snapshot} windows={windows.filter(w => keyOfName(windowName(w)) === keyOf(which))} open={open === which} onToggle={() => setOpen(current => current === which ? null : which)} />)}
      {snapshot && [...others].map(([key, list]) => <WindowsRow key={list[0].principal} windows={list} snapshot={snapshot} state={state} installed={state.installed.find(agent => keyOfName(agent.name) === key) ?? null} />)}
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
  // An Agent connected from its own window is added from its row above.
  const above = windowsByAgent(state, snapshot).others;
  const installed = state.installed.filter(agent => !above.has(keyOfName(agent.name)));
  const typed = commandWords(line), key = typed?.length ? JSON.stringify(typed) : '';
  const typedAdding = !!key && state.adding.has(key), typedProblem = key ? state.addProblem[key] : undefined;
  async function addTyped() { if (typed?.length && await state.add(typed)) setLine(''); }
  return <section className="agents-section" aria-labelledby="agents-add">
    <header className="agents-section-head">
      <h2 id="agents-add">{uiText("Add an Agent")}</h2>
      <p>{uiText("Rho can start any Agent that speaks ACP, the Agent Client Protocol, so you talk to it in Rho as you do to Claude Code. Adding one starts it once in this project to check that it answers and to read the models it offers; no message is sent. It is then offered for new conversations in every project.")}</p>
    </header>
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
  </section>;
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
