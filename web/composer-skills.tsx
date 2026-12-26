import { uiText } from './i18n/messages.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { Icon } from './icons.js';
import { AnchoredPopover } from './ui/index.js';
import { useImeGuard } from './platform.js';
import {
  buildComposerSuggestions,
  skillSyntaxForAgent,
  type ComposerSuggestion,
  type LocalSkillItem,
  type ObservedAcpCommand,
  type TargetAgentFamily,
} from './composer-autocomplete.js';
import './composer-autocomplete.css';

export type LocalSkillList = RhoOutput<'agent.skills.list'>;

/** Cold-reads installed Agent-local & project SKILL.md metadata on this machine (zero daemon wakeup). */
export function useLocalAgentSkills(client: BrowserClient, snapshot: WorkspaceSnapshot, enabled = true) {
  const projectId = snapshot.project.id;
  const allowed = enabled && snapshot.catalog.operations.some(op => op.method === 'agent.skills.list' && op.state === 'available' && op.authorized);
  const [list, setList] = useState<LocalSkillList | null>(null);
  const [loading, setLoading] = useState(allowed);
  const [problem, setProblem] = useState('');
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!allowed) {
      setList(null);
      setLoading(false);
      setProblem('');
      return;
    }
    let alive = true;
    setLoading(prev => prev && !list);
    void client.call('agent.skills.list', { projectId }).then(
      value => { if (alive) { setList(value); setLoading(false); setProblem(''); } },
      error => { if (alive) { setLoading(false); setProblem(error instanceof Error ? error.message : uiText("Could not list installed skills.")); } },
    );
    return () => { alive = false; };
  }, [client, projectId, allowed, tick]);

  return {
    allowed,
    list,
    loading,
    problem,
    refresh: () => setTick(v => v + 1),
  };
}

export function ComposerSkillPopover({
  open,
  anchor,
  mode,
  targetAgent,
  agentLabel,
  items,
  total,
  activeIndex,
  search,
  loading,
  onSearch,
  onHover,
  onSelect,
  onClose,
}: {
  open: boolean;
  anchor: HTMLElement | null;
  mode: 'trigger' | 'picker';
  targetAgent: TargetAgentFamily;
  agentLabel: string;
  items: ComposerSuggestion[];
  total: number;
  activeIndex: number;
  search: string;
  loading: boolean;
  onSearch: (next: string) => void;
  onHover: (index: number) => void;
  onSelect: (item: ComposerSuggestion) => void;
  onClose: (refocus: boolean) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const pickerIme = useImeGuard();
  const syntax = skillSyntaxForAgent(targetAgent);
  const anchorWidth = open && anchor instanceof Element ? Math.min(460, Math.max(248, Math.round(anchor.getBoundingClientRect().width))) : undefined;

  useEffect(() => {
    if (!open) return;
    if (mode === 'picker') {
      const id = requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(id);
    }
    return undefined;
  }, [open, mode]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const row = listRef.current.querySelector<HTMLElement>(`[data-ac-idx="${activeIndex}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  return (
    <AnchoredPopover
      open={open}
      anchor={anchor}
      placement="top-start"
      sideOffset={8}
      matchWidth
      maxHeightCap={360}
      role="listbox"
      label={uiText("Skills and commands")}
      className="composer-ac-pop"
      style={anchorWidth ? { width: anchorWidth, maxWidth: 'calc(100vw - 24px)' } : undefined}
      onClose={onClose}
    >
      <div className="composer-ac-head">
        <span className="composer-ac-title">
          <Icon name="spark" size={12} />
          <span>{uiText("Skills & commands")}</span>
        </span>
        <span className="composer-ac-hint" title={uiText("Inserted as {0}skill for {1}", syntax, agentLabel)}>
          {agentLabel} · <code>{syntax}{uiText("skill")}</code>
        </span>
      </div>
      {mode === 'picker' && (
        <div className="composer-ac-search">
          <Icon name="search" size={14} />
          <input
            ref={searchRef}
            type="text"
            aria-label={uiText("Filter skills and commands")}
            placeholder={uiText("Search by skill name or topic…")}
            value={search}
            spellCheck={false}
            autoComplete="off"
            onChange={event => onSearch(event.target.value)}
            onCompositionStart={pickerIme.onCompositionStart}
            onCompositionEnd={pickerIme.onCompositionEnd}
            onKeyDown={event => {
              if (pickerIme.isBlocked(event)) {
                if (event.key === 'Escape') event.stopPropagation();
                return;
              }
              if (event.key === 'ArrowDown' && items.length > 0) {
                event.preventDefault();
                onHover((activeIndex + 1) % items.length);
              } else if (event.key === 'ArrowUp' && items.length > 0) {
                event.preventDefault();
                onHover((activeIndex - 1 + items.length) % items.length);
              } else if (event.key === 'Enter' && items[activeIndex]) {
                event.preventDefault();
                onSelect(items[activeIndex]!);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onClose(true);
              }
            }}
          />
          {search && (
            <button type="button" className="icon-button composer-ac-clear" aria-label={uiText("Clear search")} onClick={() => onSearch('')}>
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
      )}
      <div ref={listRef} className="composer-ac-list">
        {loading && items.length === 0 ? (
          <p className="composer-ac-empty">{uiText("Indexing installed skills…")}</p>
        ) : items.length === 0 ? (
          <p className="composer-ac-empty">{uiText("No matching skills or commands.")}</p>
        ) : (
          items.map((item, idx) => {
            const selected = idx === activeIndex;
            return (
              <button
                key={item.key}
                type="button"
                role="option"
                data-ac-idx={idx}
                aria-selected={selected}
                className={'composer-ac-item' + (selected ? ' active' : '') + (item.nativeToAgent ? '' : ' other-agent')}
                onMouseDown={event => {
                  // Preserve textarea focus/caret when picking inline from trigger mode.
                  if (mode === 'trigger') event.preventDefault();
                }}
                onMouseEnter={() => onHover(idx)}
                onClick={() => onSelect(item)}
              >
                <span className={'composer-ac-icon kind-' + item.kind} aria-hidden="true">
                  <Icon name={item.kind === 'skill' ? 'book' : 'prompt'} size={13} />
                </span>
                <span className="composer-ac-body">
                  <span className="composer-ac-row">
                    <strong className="composer-ac-token">{item.displayToken}</strong>
                    {item.hint && <span className="composer-ac-arg">{item.hint}</span>}
                    <span className={'composer-ac-badge scope-' + item.scope}>{item.sourceLabel}</span>
                  </span>
                  {item.description && <small className="composer-ac-desc">{item.description}</small>}
                </span>
              </button>
            );
          })
        )}
      </div>
      <div className="composer-ac-foot">
        <span>{total} {total === 1 ? uiText("match") : uiText("matches")}</span>
        <span>↑↓ · Enter/Tab · Esc</span>
      </div>
    </AnchoredPopover>
  );
}

/** Shared hook computing filtered, dialect-normalized skill & command candidates. */
export function useComposerSuggestions({
  targetAgent,
  observedCommands,
  localSkills,
  snapshot,
  query,
  sigil,
}: {
  targetAgent: TargetAgentFamily;
  observedCommands?: readonly ObservedAcpCommand[] | null;
  localSkills?: readonly LocalSkillItem[] | null;
  snapshot: WorkspaceSnapshot;
  query: string;
  sigil?: '/' | '$' | null;
}) {
  const opSkills = useMemo(
    () => (snapshot.catalog.skills ?? []).map(s => ({
      id: s.id,
      name: s.name || s.id,
      description: s.presentation?.description || s.intent || '',
      intent: s.intent,
      owner: s.owner,
    })),
    [snapshot.catalog.skills],
  );
  return useMemo(
    () => buildComposerSuggestions({ targetAgent, observedCommands, localSkills, operationSkills: opSkills, query, sigil }),
    [targetAgent, observedCommands, localSkills, opSkills, query, sigil],
  );
}
