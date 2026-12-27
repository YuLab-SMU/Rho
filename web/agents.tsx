import { uiText } from './i18n/messages.js';
import { useState } from 'react';
import type { WorkspaceSnapshot } from '../src/browser.js';
import { projectName } from './home.js';

// The Agent sessions with access to this project, in a person's terms: which session, what
// it may do, what it last did and whether its access ended. Access is granted by whoever runs
// Rho on this machine; this page never grants it, so an ended session offers what carries on.
type Agent = NonNullable<WorkspaceSnapshot['agents']>[number];
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const runsCode = new Set(['action.submit', 'action.retry', 'requirements.prepare']);
export function abilities(agent: Agent, snapshot: WorkspaceSnapshot) {
  const presentation = new Map(snapshot.catalog.operations.map(o => [o.method, o.presentation as { readOnly?: boolean; runsCode?: boolean } | undefined]));
  let reads = false, changes = false, runs = false;
  for (const method of agent.methods) {
    const p = presentation.get(method);
    if (runsCode.has(method) || p?.runsCode) runs = true;
    else if (p?.readOnly === false || /\.(edit|save|revert|undoOwn|apply|undo|create|reply|declare|register|open|close|cancel)$/.test(method)) changes = true;
    else reads = true;
  }
  if (reads && changes && runs) return uiText("Can read, edit, and run code");
  if (reads && changes) return uiText("Can read and edit");
  if (reads && runs) return uiText("Can read and run code");
  if (changes && runs) return uiText("Can edit and run code");
  if (reads) return uiText("Can read");
  if (changes) return uiText("Can edit");
  if (runs) return uiText("Can run code");
  return uiText("No calls granted");
}
// The Agents with access to the project and what each may call, whichever window runs them.
export function AgentAccess({ snapshot }: { snapshot?: WorkspaceSnapshot | null }) {
  const agents = snapshot?.agents ?? [];
  const [copied, setCopied] = useState(''), [problem, setProblem] = useState('');
  async function copy(agent: Agent, request: string) {
    setProblem(''); setCopied('');
    try { await navigator.clipboard.writeText(request); setCopied(agent.principal); } catch { setProblem(uiText("Could not copy. Select and copy the request text instead.")); }
  }
  if (!snapshot) return <p className="context-agents">{uiText("Claude Code and other Agents get access from whoever runs Rho on this machine, not from this page.")}</p>;
  if (!agents.length) return <p className="context-agents">{uiText("No Agent has access to {0}. Access comes from whoever runs Rho on this machine, not from this page.", projectName(snapshot.project))}</p>;
  return <ul className="context-agent-list">{agents.map(agent => {
    const lastRun = agent.last?.operationId;
    const request = `Continue in the Rho project ${projectName(snapshot.project)} (${snapshot.project.id})${lastRun ? `; read run ${lastRun} by its operationId` : ''}.`;
    return <li key={agent.principal} data-rho-agent-session={agent.ended ? 'ended' : 'granted'}>
      <strong>{agent.label ?? uiText("Agent session")}</strong>
      <span>{agent.ended ? uiText("Access ended{0}", agent.expiresAt ? (" " + uiText("at") + " ") + clock(agent.expiresAt) : '') : abilities(agent, snapshot)}</span>
      <span className="context-agent-last">{agent.last ? uiText("Last active {0}{1}{2}", clock(agent.last.at), agent.last.outcome === 'rejected' ? (" " + uiText("· last call refused")) : '', lastRun ? ' · ' + lastRun : '') : uiText("No calls yet")}</span>
      {!agent.ended && <span className="context-agent-where">{agent.conversationId ? uiText("Started in Rho. Continue it in the Agent panel.") : uiText("Continue this session in the window where it was started. Rho shows its work here.")}</span>}
      {agent.ended && <button className="small-button" onClick={() => copy(agent, request)}>{copied === agent.principal ? uiText("Copied") : uiText("Copy request for a new session")}</button>}
    </li>;
  })}
    {problem && <li role="alert">{problem}</li>}
  </ul>;
}

// This installation uses an external Agent. Copying a request never claims delivery.
export function AgentRequest({ snapshot, principalId }: { snapshot: WorkspaceSnapshot; principalId: string }) {
  const key = `rho.request.v1:${principalId}:${snapshot.project.id}`;
  const [text, setText] = useState(() => { try { return sessionStorage.getItem(key) ?? ''; } catch { return ''; } });
  const [copied, setCopied] = useState(false), [problem, setProblem] = useState('');
  async function copy() {
    setProblem('');
    try {
      await navigator.clipboard.writeText(`In Rho project ${projectName(snapshot.project)} (${snapshot.project.id}):\n\n${text.trim()}\n\nUse the project's registered capabilities and keep results in this project.`);
      setCopied(true);
    } catch { setProblem(uiText("Clipboard unavailable. Select the request below and copy it.")); }
  }
  return <section className="agent-request">
    <label htmlFor="agent-request">{uiText("Work with your Agent")}</label>
    <textarea id="agent-request" rows={4} value={text} placeholder={uiText("Describe what you want to explore or change…")} onChange={e => { setText(e.target.value); setCopied(false);
      try { sessionStorage.setItem(key, e.target.value); setProblem(''); }
      catch { setProblem(uiText("This draft could not be stored. Copy it before closing this panel.")); } }} />
    <div className="agent-request-actions"><span>{uiText("Paste into your connected Agent.")}</span><button className="primary" disabled={!text.trim()} onClick={copy}>{copied ? uiText("Copied") : uiText("Copy request")}</button></div>
    {copied && <p role="status">{uiText("Copied. Paste it into your Agent to send.")}</p>}
    {problem && <p role="alert">{problem}</p>}
  </section>;
}
