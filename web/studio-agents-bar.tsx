import { uiLocale, uiText } from './i18n/messages.js';
import { useEffect, useRef, useState } from 'react';
import { shortFileName } from '../src/connection-activity.js';
import type { StudioAgentItem, StudioAgentsSummary } from '../src/studio-agents.js';
import { ProviderMark } from './brand-marks.js';
import { Icon } from './icons.js';
import { AnchoredPopover, RollingNumber, ScrollSnapRail } from './ui/index.js';
import './studio.css';

function relativeTime(iso: string | null, now: number): string {
  if (!iso) return '';
  const ms = Math.max(0, now - Date.parse(iso));
  if (!Number.isFinite(ms)) return '';
  if (ms < 5_000) return uiText("just now");
  if (ms < 60_000) return Math.floor(ms / 1000) + uiText("s ago");
  if (ms < 3_600_000) return Math.floor(ms / 60_000) + uiText("m ago");
  if (ms < 86_400_000) return Math.floor(ms / 3_600_000) + uiText("h ago");
  return new Date(iso).toLocaleDateString(uiLocale(), { month: 'short', day: 'numeric' });
}

function statusLabel(status: StudioAgentItem['status']): string {
  if (status === 'waiting-input') return uiText("Needs choice");
  if (status === 'operating') return uiText("Operating");
  if (status === 'rejected') return uiText("Call refused");
  if (status === 'open') return uiText("Open");
  if (status === 'connected') return uiText("Connected");
  return uiText("Waiting");
}

function sourceLabel(source: StudioAgentItem['source']): string {
  if (source === 'both') return uiText("Live session & MCP/CLI");
  if (source === 'session') return uiText("Observed session");
  return uiText("Connected via MCP/CLI");
}

export function shouldShowStudioAgentsBar(summary: StudioAgentsSummary, shownProcess: string | null): boolean {
  const active = summary.attentionItems;
  if (!active.length) return false;
  if (active.length >= 2) return true;
  if (!shownProcess) return true;
  return active.some(item => item.conversationId !== shownProcess);
}

export function StudioAgentsBar({
  projectId,
  summary,
  runningSessions, detailedSessions, pendingSessions,
  shownProcess,
  arrangeable,
  onOpenConversationStudio,
  onShowTranscript,
  onOpenFile,
  onOpenNotebook,
  onOpenConsole,
  onOpenGraph,
  onOpenSkills,
  onOpenConnect,
}: {
  projectId: string;
  summary: StudioAgentsSummary;
  runningSessions: number;
  detailedSessions: number;
  pendingSessions: number;
  shownProcess: string | null;
  arrangeable: boolean;
  onOpenConversationStudio: (conversationId: string) => void;
  onShowTranscript: (conversationId: string) => void;
  onOpenFile: (path: string) => void;
  onOpenNotebook: () => void;
  onOpenConsole: () => void;
  onOpenGraph: () => void;
  onOpenSkills: () => void;
  onOpenConnect: () => void;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [anchorEl, setAnchorEl] = useState<HTMLButtonElement | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => { setSelectedId(null); setAnchorEl(null); }, [projectId]);

  const visibleAgents = summary.attentionItems;
  const selected = selectedId ? visibleAgents.find(a => a.id === selectedId) ?? null : null;

  useEffect(() => {
    if (selected) setNow(Date.now());
  }, [selected]);

  if (!shouldShowStudioAgentsBar(summary, shownProcess)) return null;

  const waitingCount = pendingSessions;
  const limited = runningSessions > detailedSessions;
  const operatingCount = visibleAgents.filter(a => a.status === 'operating').length;
  const rejectedCount = visibleAgents.filter(a => a.status === 'rejected').length;
  const totalOps = Object.values(summary.operationsByAgent).reduce((sum, list) => sum + list.length, 0);

  function toggleAgent(agent: StudioAgentItem, button: HTMLButtonElement) {
    if (selectedId === agent.id) {
      setSelectedId(null);
      setAnchorEl(null);
      return;
    }
    setAnchorEl(button);
    setNow(Date.now());
    setSelectedId(agent.id);
  }

  const selectedOps = selected ? (summary.operationsByAgent[selected.key] ?? []).slice(0, 4) : [];
  const viewingSelected = !!(selected?.conversationId && shownProcess === selected.conversationId);

  return (
    <div ref={barRef} className="studio-agents-bar" role="region" aria-label={uiText("Active Agents in Studio")}>
      <div className={'studio-agents-lead' + (waitingCount || !operatingCount ? ' warn' : ' operating')}>
        {waitingCount > 0 && <span className="status-dot warn" aria-hidden="true" />}
        {!waitingCount && operatingCount > 0 && <span className="pulse-dot" aria-hidden="true" />}
        <span>
          {waitingCount > 0 && uiText("{0} awaiting input", waitingCount)}
          {waitingCount > 0 && (operatingCount > 0 || limited) && ' · '}
          {limited ? uiText("Session details {0}/{1}", detailedSessions, runningSessions)
            : operatingCount > 0 ? <><RollingNumber value={operatingCount} /> {uiText("operating")}</>
            : !waitingCount && <><RollingNumber value={rejectedCount} /> {uiText("refused")}</>}
        </span>
      </div>

      <ScrollSnapRail className="studio-agents-rail" snap="proximity" align="center" role="list" aria-label={uiText("Agents operating on this project")}>
        {visibleAgents.map(agent => {
          const isCurrent = !!(shownProcess && agent.conversationId === shownProcess);
          const isSelected = selected?.id === agent.id;
          return (
            <button
              key={agent.id}
              type="button"
              role="listitem"
              className={
                'studio-agent-pill state-' + agent.status
                + (isCurrent ? ' current' : '')
                + (isSelected ? ' open' : '')
              }
              aria-expanded={isSelected}
              aria-current={isCurrent ? 'true' : undefined}
              title={`${agent.name} (${statusLabel(agent.status)}) · ${agent.detail}`}
              onClick={e => toggleAgent(agent, e.currentTarget)}
            >
              <span className={'studio-agent-avatar state-' + agent.status} aria-hidden="true">
                <ProviderMark name={agent.markName} size={14} />
              </span>
              <span className="studio-agent-name">{agent.name}</span>
              <span className="studio-agent-act">{agent.action}</span>
            </button>
          );
        })}
      </ScrollSnapRail>

      <button
        type="button"
        className="text-button studio-agents-more"
        title={uiText("Open unified Agent Activity window to monitor all Agents and parallel sessions")}
        onClick={() => { setSelectedId(null); setAnchorEl(null); onOpenConnect(); }}
      >
        <span>{uiText("Activity")}{totalOps > 0 ? <> (<RollingNumber value={totalOps} />)</> : ''}</span>
        <Icon name="chevron" size={12} />
      </button>

      <AnchoredPopover
        open={!!selected}
        anchor={anchorEl}
        placement="bottom-start"
        sideOffset={6}
        className="studio-agent-pop"
        role="dialog"
        label={selected ? uiText("{0} activity in Studio", selected.name) : uiText("Agent activity in Studio")}
        onClose={refocus => { setSelectedId(null); if (refocus) anchorEl?.focus({ preventScroll: true }); }}
      >
        {selected && (<>
          <div className="studio-agent-pop-head">
            <span className={'studio-agent-pop-icon state-' + selected.status} aria-hidden="true">
              <ProviderMark name={selected.markName} size={20} />
            </span>
            <div className="studio-agent-pop-title">
              <div className="studio-agent-pop-top">
                <strong>{selected.name}</strong>
                <span className={'studio-agent-pop-state state-' + selected.status}>
                  {selected.live ? <span className="pulse-dot" aria-hidden="true" /> : <span className="status-dot" aria-hidden="true" />}
                  {statusLabel(selected.status)}
                </span>
              </div>
              <small>
                {selected.conversationTitle ? selected.conversationTitle : sourceLabel(selected.source)}
                {selected.lastAt ? ` · ${relativeTime(selected.lastAt, now)}` : ''}
              </small>
            </div>
            <button type="button" className="icon-button studio-agent-pop-close" aria-label={uiText("Close")} onClick={() => setSelectedId(null)}>
              <Icon name="close" size={15} />
            </button>
          </div>

          {selected.waitingPrompt && (
            <p className="studio-agent-pop-note warn">{selected.waitingPrompt}</p>
          )}

          {selected.files.length > 0 && (
            <div className="studio-agent-pop-section">
              <div className="studio-agent-pop-label">{uiText("Files touched")}</div>
              <ul className="studio-agent-pop-list">
                {selected.files.slice(0, 4).map(file => (
                  <li key={file.path}>
                    <button
                      type="button"
                      className="studio-agent-pop-file"
                      onClick={() => { setSelectedId(null); onOpenFile(file.path); }}
                    >
                      <Icon name="file" size={13} />
                      <span className="studio-agent-pop-path" title={file.path}>{file.path}</span>
                      <span className={'studio-agent-pop-verb' + (file.outcome === 'failed' || file.outcome === 'rejected' ? ' warn' : file.live ? ' live' : '')}>
                        {file.outcome === 'rejected' ? uiText("Unsuccessful") : file.outcome === 'failed' ? uiText("Failed")
                          : file.outcome === 'unknown' ? uiText("Unknown") : file.verb === 'Read' ? uiText("Read") : file.verb}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {selectedOps.length > 0 && (
            <div className="studio-agent-pop-section">
              <div className="studio-agent-pop-label">{uiText("Recent Rho calls")}</div>
              <ul className="studio-agent-pop-ops">
                {selectedOps.map(op => {
                  const canOpenPath = !!op.target?.path;
                  return (
                    <li key={op.cursor} className={'studio-agent-pop-op ' + op.outcome}>
                      <div className="studio-agent-pop-op-text">
                        <span>
                          {canOpenPath ? (
                            <button
                              type="button"
                              className="text-button studio-agent-pop-op-link"
                              onClick={() => { setSelectedId(null); onOpenFile(op.target!.path!); }}
                            >
                              {op.label}
                            </button>
                          ) : (
                            <strong>{op.label}</strong>
                          )}
                          {op.outcome === 'rejected' && op.errorKind && <em> ({op.errorKind})</em>}
                        </span>
                        <code>{op.method}</code>
                      </div>
                      <time dateTime={op.at}>{relativeTime(op.at, now)}</time>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {selected.files.length === 0 && selectedOps.length === 0 && (
            <p className="studio-agent-pop-note">
              {selected.status === 'waiting'
                ? uiText("Connected to this project and waiting for its first Rho operation.")
                : selected.detail}
            </p>
          )}

          <div className="studio-agent-pop-actions">
            {selected.conversationId && !viewingSelected && (
              <button
                type="button"
                className="small-button primary"
                onClick={() => { setSelectedId(null); onOpenConversationStudio(selected.conversationId!); }}
              >
                <Icon name="layout" size={13} />
                {uiText("Open in Studio")}
              </button>
            )}
            {selected.conversationId && viewingSelected && (
              <button
                type="button"
                className="small-button"
                onClick={() => { setSelectedId(null); onShowTranscript(selected.conversationId!); }}
              >
                <Icon name="chat" size={13} />
                {uiText("Show conversation")}
              </button>
            )}
            {!selected.conversationId && selected.files[0] && arrangeable && (
              <button
                type="button"
                className="small-button primary"
                onClick={() => { setSelectedId(null); onOpenFile(selected.files[0]!.path); }}
              >
                <Icon name="file" size={13} />
                {uiText("Open")} {shortFileName(selected.files[0]!.path)}
              </button>
            )}
            {!selected.conversationId && !selected.files[0] && selected.target?.kind === 'notebook' && (
              <button type="button" className="small-button primary" onClick={() => { setSelectedId(null); onOpenNotebook(); }}>
                <Icon name="code" size={13} />
                {uiText("Open Notebook")}
              </button>
            )}
            {!selected.conversationId && !selected.files[0] && selected.target?.kind === 'console' && (
              <button type="button" className="small-button primary" onClick={() => { setSelectedId(null); onOpenConsole(); }}>
                <Icon name="prompt" size={13} />
                {uiText("Open Terminal")}
              </button>
            )}
            {!selected.conversationId && !selected.files[0] && selected.target?.kind === 'graph' && (
              <button type="button" className="small-button primary" onClick={() => { setSelectedId(null); onOpenGraph(); }}>
                <Icon name="graph" size={13} />
                {uiText("Open Graph")}
              </button>
            )}
            {!selected.conversationId && !selected.files[0] && selected.target?.kind === 'skills' && (
              <button type="button" className="small-button primary" onClick={() => { setSelectedId(null); onOpenSkills(); }}>
                <Icon name="book" size={13} />
                {uiText("Open Skills")}
              </button>
            )}
            <button
              type="button"
              className="text-button studio-agent-pop-all"
              onClick={() => { setSelectedId(null); onOpenConnect(); }}
            >
              {uiText("All connections")}
            </button>
          </div>
        </>)}
      </AnchoredPopover>
    </div>
  );
}
