import { uiText } from './i18n/messages.js';
import { refreshKey } from '../src/observation.js';
import { useEffect, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { AgentActivity } from './agent-activity.js';
import { projectName } from './home.js';
import { Icon } from './icons.js';
import './outside-agents.css';

function quoteArg(value: string) {
  return /^[A-Za-z0-9_./:@=+,-]+$/.test(value) ? value : `"${value.replace(/(["\\$`])/g, '\\$1')}"`;
}

export function rhoToolCommand(root: string, agentSlug = 'my-agent') {
  const safe = agentSlug.toLowerCase().replace(/[^a-z0-9._:@-]+/g, '-').replace(/^-+|-+$/g, '') || 'my-agent';
  return `rho tool graph_read --as ${safe} --project ${quoteArg(root)}`;
}

// Compact external-connection card: works with any Agent that supports MCP or shell tools,
// with zero ACP requirement. Switches cleanly between a one-click natural-language prompt and
// a direct `rho tool` CLI command.
export function OutsideAgents({ client, snapshot, focusAgent }: {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  focusAgent?: { id: string; name: string } | null;
}) {
  const [instructions, setInstructions] = useState<RhoOutput<'session.instructions'> | null>(null);
  const [problem, setProblem] = useState(''), [retry, setRetry] = useState(0);
  const [mode, setMode] = useState<'prompt' | 'cli'>('prompt');
  const [copiedMode, setCopiedMode] = useState<'prompt' | 'cli' | null>(null);
  const project = snapshot.project, name = projectName(project);
  const cliCommand = rhoToolCommand(project.root, focusAgent?.id ?? 'my-agent');

  useEffect(() => {
    let live = true; setInstructions(null); setProblem(''); setCopiedMode(null);
    client.call('session.instructions', { projectId: project.id }).then(
      value => { if (live) setInstructions(value); },
      error => { if (live) setProblem(error instanceof Error ? error.message : uiText("Could not load setup instructions.")); },
    );
    return () => { live = false; };
  }, [client, project.id, retry]);

  async function copy(which: 'prompt' | 'cli') {
    const text = which === 'prompt' ? instructions?.prompt : cliCommand;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMode(which);
      setProblem('');
      setTimeout(() => setCopiedMode(current => current === which ? null : current), 2200);
    } catch {
      setProblem(uiText("Could not copy. Open “Full setup prompt” below, then select and copy the text."));
    }
  }

  return <section className="outside-agents" aria-labelledby="agents-connect-heading">
    <div className="agents-kicker-row">
      <h3 id="agents-connect-heading" className="agents-kicker">{uiText("Connect from your own window")}</h3>
      <div className="connect-mode-switch" role="tablist" aria-label={uiText("Connection method")}>
        <button type="button" role="tab" aria-selected={mode === 'prompt'} className={mode === 'prompt' ? 'active' : ''} onClick={() => setMode('prompt')}>{uiText("Prompt")}</button>
        <button type="button" role="tab" aria-selected={mode === 'cli'} className={mode === 'cli' ? 'active' : ''} onClick={() => setMode('cli')}>{uiText("CLI · rho tool")}</button>
      </div>
    </div>

    <div className="connect-prompt-card">
      {mode === 'prompt' ? <>
        <div className="connect-card-top">
          <div className="connect-card-copy">
            <p className="connect-request">{uiText("Connect your Agent to “{0}”", name)}</p>
            <p className="connect-sub">{uiText("Paste into Antigravity, WorkBuddy, Cursor, Claude Code, Codex, or any MCP/CLI Agent. No ACP needed.")}</p>
          </div>
          <div className="connect-prompt-actions">
            <button type="button" className="primary" disabled={!instructions} onClick={() => void copy('prompt')}>
              <Icon name={copiedMode === 'prompt' ? 'check' : 'copy'} size={15} />
              {copiedMode === 'prompt' ? uiText("Copied") : uiText("Copy setup prompt")}
            </button>
          </div>
        </div>
        {copiedMode === 'prompt' && <p className="connect-copy-status" role="status">{uiText("Prompt copied. Your Agent appears in the list above once it calls Rho.")}</p>}
        {problem && <p className="inline-error" role="alert">{problem}{!instructions && <button type="button" className="text-button" onClick={() => setRetry(n => n + 1)}>{uiText("Try again")}</button>}</p>}
        {!instructions && !problem && <p role="status" className="muted connect-loading">{uiText("Loading setup instructions…")}</p>}
        {instructions && <details className="connect-full-prompt">
          <summary>{uiText("Full setup prompt")}</summary>
          <textarea aria-label={uiText("Full setup prompt")} readOnly rows={6} value={instructions.prompt} />
        </details>}
      </> : <>
        <div className="connect-card-top">
          <div className="connect-card-copy">
            <code className="connect-cli-code">{cliCommand}</code>
            <p className="connect-sub">{uiText("Call Rho directly from any terminal or Agent Skill — works immediately without restarting MCP.")}</p>
          </div>
          <div className="connect-prompt-actions">
            <button type="button" className="primary" onClick={() => void copy('cli')}>
              <Icon name={copiedMode === 'cli' ? 'check' : 'copy'} size={15} />
              {copiedMode === 'cli' ? uiText("Copied") : uiText("Copy command")}
            </button>
          </div>
        </div>
        {copiedMode === 'cli' && <p className="connect-copy-status" role="status">{uiText("Command copied. Replace the name after --as if you use multiple Agents.")}</p>}
      </>}
    </div>
  </section>;
}

// Advanced ACP relay and Project Host activity diagnostics, tucked inside the collapsible panel drawer.
export function AdvancedAcpActivity({ client, snapshot, onOpened }: {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  onOpened: (compositionId: string, viewId?: string) => void;
}) {
  const [hostOpen, setHostOpen] = useState(false);
  const [external, setExternal] = useState<RhoOutput<'project.work.read'>['sessions']>([]);
  const project = snapshot.project;
  useEffect(() => {
    let live = true;
    client.call('project.work.read', { projectId: project.id }).then(
      work => { if (live) setExternal(work.sessions.filter(s => s.source === 'external-acp')); },
      () => { if (live) setExternal([]); },
    );
    return () => { live = false; };
  }, [client, project.id, refreshKey(snapshot, 'external')]);

  return <details className="outside-advanced">
    <summary>{uiText("ACP clients and activity")}</summary>
    <p>{uiText("For an editor using the ACP relay, keep its existing Agent command. The MCP setup prompt above connects your own Agent's tools; it does not change who holds the conversation.")}</p>
    {external.length > 0 && <ul className="seen-sessions">{external.map(s => <li key={s.id}><strong>{s.title}</strong><span>{s.state === 'running' ? uiText("Working now") : uiText("Seen")}{s.observation?.connected ? (" " + uiText("· connected")) : ''}</span></li>)}</ul>}
    <details className="outside-host" open={hostOpen} onToggle={event => setHostOpen(event.currentTarget.open)}>
      <summary>{uiText("Activity from the project Host")}</summary>
      {hostOpen && <AgentActivity client={client} projectId={project.id} root={project.root} onOpened={onOpened} />}
    </details>
  </details>;
}
