import { getLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { Icon, type IconName } from './icons.js';
import { useImeGuard } from './platform.js';
import { AnchoredPopover, stepFocus } from './ui/index.js';
import './studio-toolbar.css';

export type StudioLayoutMode = 'time' | 'split';

export interface StudioWindowItem {
  id: string;
  label: string;
  open: () => void;
}

export interface StudioWindowGroup {
  label: string;
  items: StudioWindowItem[];
}

export interface StudioReplayStep {
  id: string;
  time: string;
  title: string;
  meta?: string;
  kind: 'look' | 'explore' | 'build' | 'work' | 'answer';
  current: boolean;
  later: boolean;
  jump: () => void;
}

export interface StudioReplayGroup {
  id: string;
  prompt: string;
  steps: StudioReplayStep[];
}

export interface StudioReplayState {
  active: boolean;
  atLabel?: string | null;
  toggle: () => void;
  groups: StudioReplayGroup[];
}

export interface StudioToolbarState {
  mode: StudioLayoutMode;
  canSwitchLayout: boolean;
  onChangeMode: (next: StudioLayoutMode) => void;
  timelineOrder?: { newest: boolean; toggle: () => void };
  windowGroups: StudioWindowGroup[];
  replay?: StudioReplayState;
}

type ToolbarContextValue = {
  state: StudioToolbarState | null;
  setState: (next: StudioToolbarState | null) => void;
};

const StudioToolbarContext = createContext<ToolbarContextValue>({
  state: null,
  setState: () => {},
});

export function StudioToolbarProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<StudioToolbarState | null>(null);
  const value = useMemo(() => ({ state, setState }), [state]);
  return <StudioToolbarContext.Provider value={value}>{children}</StudioToolbarContext.Provider>;
}

export function useStudioToolbarState(): StudioToolbarState | null {
  return useContext(StudioToolbarContext).state;
}

export function useRegisterStudioToolbar(state: StudioToolbarState | null) {
  const { setState } = useContext(StudioToolbarContext);
  const latest = useRef(state);
  latest.current = state;

  // Re-publish when observable metadata changes while reading latest callbacks through a ref-stable wrapper.
  const signature = state
    ? JSON.stringify({
        mode: state.mode,
        canSwitchLayout: state.canSwitchLayout,
        newest: state.timelineOrder?.newest ?? null,
        replayActive: state.replay?.active ?? null,
        replayAt: state.replay?.atLabel ?? null,
        replaySteps: state.replay?.groups.map(g => [
          g.id,
          g.prompt,
          g.steps.map(s => [s.id, s.time, s.title, s.meta ?? '', s.current, s.later]),
        ]) ?? null,
        groups: state.windowGroups.map(g => [g.label, g.items.map(i => [i.id, i.label])]),
      })
    : '';

  useEffect(() => {
    if (!latest.current) {
      setState(null);
      return;
    }
    setState({
      mode: latest.current.mode,
      canSwitchLayout: latest.current.canSwitchLayout,
      onChangeMode: next => latest.current?.onChangeMode(next),
      timelineOrder: latest.current.timelineOrder
        ? {
            newest: latest.current.timelineOrder.newest,
            toggle: () => latest.current?.timelineOrder?.toggle(),
          }
        : undefined,
      windowGroups: latest.current.windowGroups.map((group, gi) => ({
        label: group.label,
        items: group.items.map((item, ii) => ({
          id: item.id,
          label: item.label,
          open: () => latest.current?.windowGroups[gi]?.items[ii]?.open(),
        })),
      })),
      replay: latest.current.replay
        ? {
            active: latest.current.replay.active,
            atLabel: latest.current.replay.atLabel ?? null,
            toggle: () => latest.current?.replay?.toggle(),
            groups: latest.current.replay.groups.map((group, gi) => ({
              id: group.id,
              prompt: group.prompt,
              steps: group.steps.map((step, si) => ({
                ...step,
                jump: () => latest.current?.replay?.groups[gi]?.steps[si]?.jump(),
              })),
            })),
          }
        : undefined,
    });
  }, [signature, setState]);

  useEffect(() => () => setState(null), [setState]);
}

function windowIcon(label: string): IconName {
  const lower = label.toLowerCase();
  if (lower === 'commands' || lower === 'terminal' || lower.startsWith('terminal ')) return 'prompt';
  if (lower === 'notebook' || lower.startsWith('notebook')) return 'code';
  if (lower === 'files') return 'folder';
  if (lower === 'variables') return 'list';
  if (lower === 'plots' || /\.(png|jpe?g|svg|webp|pdf)$/i.test(lower)) return 'image';
  if (lower === 'sessions' || lower === 'servers') return 'server';
  if (/\.(csv|tsv|parquet|xlsx|xls)$/i.test(lower)) return 'table';
  if (/\.(md|markdown|txt)$/i.test(lower)) return 'document';
  return 'file';
}

export interface StudioToolsProps {
  vertical?: boolean;
  studioOpen: boolean;
  showViews: boolean;
  topbarOpenBtnRef: RefObject<HTMLButtonElement | null>;
  topbarMenuOpen: boolean;
  setTopbarMenuOpen: (next: boolean | ((v: boolean) => boolean)) => void;
  studioAddMenu: ReactNode;
  layoutTemplatesSection?: (close: () => void) => ReactNode;
  onNewWorkspace: () => void;
  showNotes: boolean;
  notesTrigger: RefObject<HTMLButtonElement | null>;
  notesOpen: boolean;
  onToggleNotes: () => void;
  showReview?: boolean;
  reviewTrigger?: RefObject<HTMLButtonElement | null>;
  reviewOpen?: boolean;
  reviewCount?: number;
  onToggleReview?: () => void;
  showAgent: boolean;
  agentTrigger: RefObject<HTMLButtonElement | null>;
  agentOpen: boolean;
  onToggleAgent: () => void;
  connectControl?: ReactNode;
}

export function StudioToolbarButtons({
  vertical = false,
  studioOpen,
  showViews,
  topbarOpenBtnRef,
  topbarMenuOpen,
  setTopbarMenuOpen,
  studioAddMenu,
  layoutTemplatesSection,
  onNewWorkspace,
  showNotes,
  notesTrigger,
  notesOpen,
  onToggleNotes,
  showReview = false,
  reviewTrigger,
  reviewOpen = false,
  reviewCount = 0,
  onToggleReview,
  showAgent,
  agentTrigger,
  agentOpen,
  onToggleAgent,
  connectControl,
}: StudioToolsProps) {
  const toolbar = useStudioToolbarState();
  const [finderOpen, setFinderOpen] = useState(false);
  const [layoutOpen, setLayoutOpen] = useState(false);
  const [replayOpen, setReplayOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const finderBtnRef = useRef<HTMLButtonElement>(null);
  const layoutBtnRef = useRef<HTMLButtonElement>(null);
  const replayBtnRef = useRef<HTMLButtonElement>(null);
  const finderInputRef = useRef<HTMLInputElement>(null);
  const finderIme = useImeGuard();

  const nonEmptyGroups = useMemo(
    () => (studioOpen && toolbar ? toolbar.windowGroups.filter(g => g.items.length > 0) : []),
    [studioOpen, toolbar],
  );
  const totalWindows = useMemo(
    () => nonEmptyGroups.reduce((sum, g) => sum + g.items.length, 0),
    [nonEmptyGroups],
  );
  const hasFinder = totalWindows > 0;
  const hasModeSwitch = studioOpen && !!toolbar?.canSwitchLayout;
  const hasLayout = hasModeSwitch || (studioOpen && !!layoutTemplatesSection);
  const hasReplay = studioOpen && !!toolbar?.replay;
  const hasAnyStudioTool = hasFinder || hasLayout || hasReplay || showViews;

  useEffect(() => {
    if (!studioOpen) {
      setFinderOpen(false);
      setLayoutOpen(false);
      setReplayOpen(false);
    }
  }, [studioOpen]);

  useEffect(() => {
    if (finderOpen) {
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => finderInputRef.current?.focus());
    }
  }, [finderOpen]);

  const filteredGroups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return nonEmptyGroups;
    return nonEmptyGroups
      .map(group => ({
        ...group,
        items: group.items.filter(
          item => item.label.toLowerCase().includes(needle) || group.label.toLowerCase().includes(needle),
        ),
      }))
      .filter(group => group.items.length > 0);
  }, [nonEmptyGroups, query]);

  const flatMatches = useMemo(
    () => filteredGroups.flatMap(g => g.items),
    [filteredGroups],
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const placement = vertical ? 'left-start' : 'bottom-end';

  function menuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      stepFocus(event.currentTarget, document.activeElement, 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      stepFocus(event.currentTarget, document.activeElement, -1);
    }
  }

  function handleFinderKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (finderIme.isBlocked(event)) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (flatMatches.length) setActiveIndex(i => (i + 1) % flatMatches.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (flatMatches.length) setActiveIndex(i => (i - 1 + flatMatches.length) % flatMatches.length);
    } else if (event.key === 'Enter') {
      const target = flatMatches[activeIndex] ?? flatMatches[0];
      if (target) {
        event.preventDefault();
        setFinderOpen(false);
        target.open();
      }
    }
  }

  const effectiveMode: StudioLayoutMode = toolbar?.mode ?? 'split';
  const modeIcon: IconName = effectiveMode === 'time' ? 'list' : 'layout';
  const modeDisplay = effectiveMode === 'time' ? uiText("Timeline") : uiText("Panels");

  return (
    <>
      {hasFinder && (
        <div className="studio-tool-anchor">
          <button
            ref={finderBtnRef}
            type="button"
            className={vertical ? 'rail-tool-btn' : 'side-toggle studio-tool-icon-btn'}
            aria-haspopup="dialog"
            aria-expanded={finderOpen}
            aria-label={uiText("Find window")}
            title={uiText("Find window ({0})", totalWindows)}
            onClick={() => {
              setLayoutOpen(false);
              setReplayOpen(false);
              setTopbarMenuOpen(false);
              setFinderOpen(v => !v);
            }}
          >
            <Icon name="windows" size={16} />
          </button>
          <AnchoredPopover
            open={finderOpen}
            anchor={finderBtnRef.current}
            placement={placement}
            role="dialog"
            label={uiText("Find window")}
            className="studio-finder-pop"
            onClose={refocus => {
              setFinderOpen(false);
              if (refocus) finderBtnRef.current?.focus({ preventScroll: true });
            }}
          >
            <div className="studio-finder-search">
              <Icon name="search" size={14} />
              <input
                ref={finderInputRef}
                type="search"
                value={query}
                placeholder={uiText("Find window or output…")}
                aria-label={uiText("Filter windows")}
                onChange={e => setQuery(e.target.value)}
                onCompositionStart={finderIme.onCompositionStart}
                onCompositionEnd={finderIme.onCompositionEnd}
                onBlur={finderIme.onBlur}
                onKeyDown={handleFinderKeyDown}
              />
            </div>
            <div className="studio-finder-list" role="listbox" aria-label={uiText("Windows")}>
              {filteredGroups.length > 0 ? (
                (() => {
                  let flatIdx = 0;
                  return filteredGroups.map(group => (
                    <div key={group.label} className="studio-finder-group">
                      <div className="studio-finder-group-label">{group.label}</div>
                      {group.items.map(item => {
                        const idx = flatIdx++;
                        const highlighted = idx === activeIndex;
                        return (
                          <button
                            key={group.label + ':' + item.id}
                            type="button"
                            role="option"
                            aria-selected={highlighted}
                            className={'studio-finder-item' + (highlighted ? ' highlighted' : '')}
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => {
                              setFinderOpen(false);
                              item.open();
                            }}
                          >
                            <Icon name={windowIcon(item.label)} size={14} />
                            <span>{item.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  ));
                })()
              ) : (
                <p className="studio-finder-empty">{uiText("No matching windows.")}</p>
              )}
            </div>
          </AnchoredPopover>
        </div>
      )}

      {hasLayout && (
        <div className="studio-tool-anchor">
          <button
            ref={layoutBtnRef}
            type="button"
            className={vertical ? 'rail-tool-btn' : 'side-toggle studio-layout-btn'}
            aria-haspopup="menu"
            aria-expanded={layoutOpen}
            aria-label={uiText("Studio layout")}
            title={hasModeSwitch ? uiText("Studio layout · {0}", modeDisplay) : uiText("Workspace layouts")}
            onClick={() => {
              setFinderOpen(false);
              setReplayOpen(false);
              setTopbarMenuOpen(false);
              setLayoutOpen(v => !v);
            }}
          >
            <Icon name={hasModeSwitch ? modeIcon : 'layout'} size={15} />
            {!vertical && (
              <>
                <span>{uiText("Layout")}</span>
                <span className="studio-layout-caret" aria-hidden="true">
                  <Icon name="chevron" size={10} stroke={2.1} />
                </span>
              </>
            )}
          </button>
          <AnchoredPopover
            open={layoutOpen}
            anchor={layoutBtnRef.current}
            placement={placement}
            role="menu"
            label={uiText("Studio layout")}
            className="studio-layout-pop"
            autoFocusFirst
            onClose={refocus => {
              setLayoutOpen(false);
              if (refocus) layoutBtnRef.current?.focus({ preventScroll: true });
            }}
            onKeyDown={menuKeyDown}
          >
            {hasModeSwitch && toolbar && (
              <>
                <div className="studio-layout-head">{uiText("Studio layout")}</div>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={effectiveMode === 'split'}
                  data-item
                  className={'studio-layout-option' + (effectiveMode === 'split' ? ' active' : '')}
                  onClick={() => {
                    setLayoutOpen(false);
                    toolbar.onChangeMode('split');
                  }}
                >
                  <Icon name="layout" size={15} />
                  <span className="studio-layout-copy">
                    <strong>{uiText("Panels")}</strong>
                    <small>{uiText("Arrange views side by side")}</small>
                  </span>
                  {effectiveMode === 'split' && <Icon name="check" size={14} stroke={2.2} />}
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={effectiveMode === 'time'}
                  data-item
                  className={'studio-layout-option' + (effectiveMode === 'time' ? ' active' : '')}
                  onClick={() => {
                    setLayoutOpen(false);
                    toolbar.onChangeMode('time');
                  }}
                >
                  <Icon name="list" size={15} />
                  <span className="studio-layout-copy">
                    <strong>{uiText("Timeline")}</strong>
                    <small>{uiText("Follow work in time order")}</small>
                  </span>
                  {effectiveMode === 'time' && <Icon name="check" size={14} stroke={2.2} />}
                </button>
                {effectiveMode === 'time' && toolbar.timelineOrder && (
                  <>
                    <div className="studio-layout-sep" role="separator" />
                    <button
                      type="button"
                      role="menuitem"
                      data-item
                      className="studio-layout-order"
                      onClick={() => {
                        toolbar.timelineOrder?.toggle();
                        setLayoutOpen(false);
                      }}
                    >
                      <Icon name={toolbar.timelineOrder.newest ? 'arrow-up' : 'arrow-down'} size={14} />
                      <span>{toolbar.timelineOrder.newest ? uiText("Order: Newest first") : uiText("Order: Oldest first")}</span>
                    </button>
                  </>
                )}
              </>
            )}
            {layoutOpen && layoutTemplatesSection && (
              <>
                {hasModeSwitch && <div className="studio-layout-sep" role="separator" />}
                {layoutTemplatesSection(() => setLayoutOpen(false))}
              </>
            )}
          </AnchoredPopover>
        </div>
      )}

      {hasReplay && toolbar?.replay && (
        <div className="studio-tool-anchor">
          <button
            ref={replayBtnRef}
            type="button"
            className={(vertical ? 'rail-tool-btn' : 'side-toggle studio-replay-btn') + (toolbar.replay.active ? ' active' : '')}
            aria-haspopup="dialog"
            aria-expanded={replayOpen}
            aria-label={uiText("Replay")}
            title={toolbar.replay.atLabel ? uiText("Replaying at {0} · Click for checkpoints", toolbar.replay.atLabel) : uiText("Replay activity timeline & checkpoints")}
            onClick={() => {
              setFinderOpen(false);
              setLayoutOpen(false);
              setTopbarMenuOpen(false);
              setReplayOpen(v => !v);
            }}
          >
            <Icon name="restore" size={15} />
            {!vertical && (
              <>
                <span>{toolbar.replay.atLabel ? uiText("Replay · {0}", toolbar.replay.atLabel) : uiText("Replay")}</span>
                <span className="studio-layout-caret" aria-hidden="true">
                  <Icon name="chevron" size={10} stroke={2.1} />
                </span>
              </>
            )}
          </button>
          <AnchoredPopover
            open={replayOpen}
            anchor={replayBtnRef.current}
            placement={placement}
            role="dialog"
            label={uiText("Activity replay")}
            className="studio-replay-pop"
            autoFocusFirst
            onClose={refocus => {
              setReplayOpen(false);
              if (refocus) replayBtnRef.current?.focus({ preventScroll: true });
            }}
          >
            <button
              type="button"
              className={'studio-replay-toggle' + (toolbar.replay.active ? ' active' : '')}
              onClick={() => {
                setReplayOpen(false);
                toolbar.replay?.toggle();
              }}
            >
              <Icon name={toolbar.replay.active ? 'close' : 'run'} size={14} />
              <span className="studio-layout-copy">
                <strong>{toolbar.replay.active ? uiText("Exit replay") : uiText("Open replay timeline")}</strong>
                <small>{toolbar.replay.active ? uiText("Return to live workspace") : uiText("Scrub step by step over time")}</small>
              </span>
            </button>
            {toolbar.replay.groups.length > 0 && (
              <>
                <div className="studio-layout-sep" role="separator" />
                <div className="studio-layout-head">{uiText("Checkpoints")}</div>
                <div className="studio-replay-list" role="list" aria-label={uiText("Replay checkpoints")}>
                  {toolbar.replay.groups.map(group => (
                    <section key={group.id} className="studio-replay-group">
                      {group.prompt && (
                        <p className="studio-replay-prompt" title={group.prompt}>
                          {group.prompt.length > 68 ? group.prompt.slice(0, 67).trimEnd() + '…' : group.prompt}
                        </p>
                      )}
                      {group.steps.map(step => (
                        <button
                          key={step.id}
                          type="button"
                          role="listitem"
                          className={'studio-replay-step ' + step.kind + (step.current ? ' current' : step.later ? ' later' : '')}
                          onClick={() => {
                            setReplayOpen(false);
                            step.jump();
                          }}
                        >
                          <span className="studio-replay-time">{step.time}</span>
                          <span className="studio-replay-body">
                            <span className="studio-replay-title">{step.title}</span>
                            {step.meta && <small className="studio-replay-meta">{step.meta}</small>}
                          </span>
                        </button>
                      ))}
                    </section>
                  ))}
                </div>
              </>
            )}
          </AnchoredPopover>
        </div>
      )}

      {showViews && (
        <div className="topbar-open">
          <button
            ref={topbarOpenBtnRef}
            type="button"
            className={vertical ? 'rail-tool-btn' : 'side-toggle topbar-open-trigger'}
            aria-haspopup="menu"
            aria-expanded={topbarMenuOpen}
            aria-label={getLanguage().t.openView}
            title={getLanguage().t.openViewHint}
            onClick={() => {
              setFinderOpen(false);
              setLayoutOpen(false);
              setReplayOpen(false);
              setTopbarMenuOpen(v => !v);
            }}
          >
            <Icon name="plus" size={vertical ? 16 : 15} />
            {!vertical && <span>{getLanguage().t.views}</span>}
          </button>
          <AnchoredPopover
            open={topbarMenuOpen}
            anchor={topbarOpenBtnRef.current}
            placement={placement}
            role="menu"
            label={getLanguage().t.openViewStudio}
            className="topbar-open-pop"
            onClose={refocus => {
              setTopbarMenuOpen(false);
              if (refocus) topbarOpenBtnRef.current?.focus({ preventScroll: true });
            }}
            onClick={e => {
              if ((e.target as HTMLElement).closest('button')) setTopbarMenuOpen(false);
            }}
          >
            <div className="topbar-open-head">
              <span>{getLanguage().t.openInStudio}</span>
              <button
                className="text-button"
                onClick={() => {
                  setTopbarMenuOpen(false);
                  onNewWorkspace();
                }}
              >
                <Icon name="plus" size={13} />{getLanguage().t.newWorkspace}
              </button>
            </div>
            {studioAddMenu}
          </AnchoredPopover>
        </div>
      )}

      {vertical && hasAnyStudioTool && (showNotes || showAgent) && (
        <div className="rail-tool-sep" role="separator" />
      )}
      {!vertical && hasAnyStudioTool && (showNotes || showAgent) && (
        <span className="topbar-tools-sep" aria-hidden="true" />
      )}

      {showNotes && (
        <button
          ref={notesTrigger}
          type="button"
          className={vertical ? 'rail-tool-btn' : 'side-toggle'}
          aria-expanded={notesOpen}
          aria-label={getLanguage().t.projectNotes}
          title={notesOpen ? getLanguage().t.hideNotes : getLanguage().t.showNotes}
          onClick={onToggleNotes}
        >
          <Icon name="document" size={16} />
          {!vertical && <span>{getLanguage().t.notes}</span>}
        </button>
      )}

      {showReview && onToggleReview && (
        <button
          ref={reviewTrigger}
          type="button"
          className={vertical ? 'rail-tool-btn' : 'side-toggle'}
          aria-expanded={reviewOpen}
          aria-label={reviewCount > 0 ? uiText("Sticky notes ({0} open)", reviewCount) : uiText("Sticky notes")}
          title={reviewOpen ? uiText("Hide sticky notes board") : uiText("Show sticky notes board")}
          onClick={onToggleReview}
        >
          <Icon name="sticky" size={16} />
          {!vertical && <span>{uiText("Sticky notes")}</span>}
          {!vertical && reviewCount > 0 && <span className="review-toggle-count">{reviewCount}</span>}
          {vertical && reviewCount > 0 && <span className="review-rail-dot" aria-hidden="true" />}
        </button>
      )}

      {showAgent && (
        <button
          ref={agentTrigger}
          type="button"
          className={vertical ? 'rail-tool-btn rail-agent-btn' : 'agent-toggle'}
          aria-expanded={agentOpen}
          aria-label={getLanguage().t.agentPanel}
          title={agentOpen ? getLanguage().t.hideAgent : getLanguage().t.talkToAgent}
          onClick={onToggleAgent}
        >
          <Icon name="chat" size={16} />
          {!vertical && <span>Agent</span>}
        </button>
      )}

      {vertical && connectControl && (
        <div className="rail-tool-foot">{connectControl}</div>
      )}
    </>
  );
}

export function StudioToolRail(props: Omit<StudioToolsProps, 'vertical'>) {
  return (
    <aside className="studio-tool-rail" aria-label={uiText("Workspace tools")}>
      <StudioToolbarButtons {...props} vertical />
    </aside>
  );
}
