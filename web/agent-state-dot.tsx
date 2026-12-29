import { uiText } from './i18n/messages.js';
import './agent-state-dot.css';

export type AgentGlyphState =
  | 'working'
  | 'waiting'
  | 'done'
  | 'idle'
  | 'connected'
  | 'unknown'
  | 'failed'
  | 'stopped'
  | 'disconnected';

export function agentGlyphLabel(state: AgentGlyphState): string {
  switch (state) {
    case 'working': return uiText("Working");
    case 'waiting': return uiText("Needs choice");
    case 'done': return uiText("Completed");
    case 'idle': return uiText("Idle");
    case 'connected': return uiText("Connected");
    case 'unknown': return uiText("Status unknown");
    case 'failed': return uiText("Failed");
    case 'stopped': return uiText("Stopped");
    case 'disconnected': return uiText("Disconnected");
  }
}

/**
 * Unified compact semantic status glyph shared across sidebar workspace sub-rows,
 * Agent Activity thread rows, Studio presence bar, and connection surfaces.
 *
 * Keeps the Agent brand icon separate from its live state so every surface stays
 * calm and scannable without oversized colored status pills.
 */
export function AgentStateDot({
  state,
  size = 'sm',
  title,
  className = '',
}: {
  state: AgentGlyphState;
  size?: 'sm' | 'md';
  title?: string | null;
  className?: string;
}) {
  const px = size === 'md' ? 13 : 11;
  const label = title === null ? undefined : (title ?? agentGlyphLabel(state));
  const cls = `agent-state-dot is-${size} is-${state}${className ? ' ' + className : ''}`;

  if (state === 'working') {
    return (
      <span className={cls} title={label} aria-label={label}>
        <span className="agent-state-spinner" aria-hidden="true" />
      </span>
    );
  }
  if (state === 'done') {
    return (
      <span className={cls} title={label} aria-label={label}>
        <svg width={px} height={px} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.5" />
          <path d="M5.2 8.2 7.2 10.1 10.9 6.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    );
  }
  if (state === 'waiting') {
    return (
      <span className={cls} title={label} aria-label={label}>
        <svg width={px} height={px} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.5" />
          <path d="M6.4 6.2a1.65 1.65 0 1 1 2.4 1.48c-.5.27-.8.6-.8 1.12v.3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="8" cy="11.4" r="0.85" fill="currentColor" />
        </svg>
      </span>
    );
  }
  if (state === 'unknown') {
    return (
      <span className={cls} title={label} aria-label={label}>
        <svg width={px} height={px} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.5 2.3" strokeLinecap="round" />
        </svg>
      </span>
    );
  }
  if (state === 'connected' || state === 'idle') {
    return (
      <span className={cls} title={label} aria-label={label}>
        <svg width={px} height={px} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.4" opacity="0.55" />
          <circle cx="8" cy="8" r="2.2" fill="currentColor" />
        </svg>
      </span>
    );
  }
  return (
    <span className={cls} title={label} aria-label={label}>
      <span className="agent-state-solid" aria-hidden="true" />
    </span>
  );
}
