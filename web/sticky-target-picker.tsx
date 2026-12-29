import { uiText } from './i18n/messages.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BrowserClient } from '../src/browser.js';
import { useAgentSettings } from './agent-settings.js';
import { ProviderMark } from './brand-marks.js';
import { Icon } from './icons.js';
import { isImeComposing } from './platform.js';
import { useStudioCollab } from './studio-collab.js';
import {
  buildStickyHandoffCatalog,
  readSavedHandoffTarget,
  resolveStickyHandoffSelection,
  subscribeSavedHandoffTarget,
  writeSavedHandoffTarget,
  type StickyHandoffTarget,
} from './sticky-handoff.js';
import './sticky-notes.css';

export function useStickyHandoffTargets(client: BrowserClient, projectId: string) {
  const collab = useStudioCollab();
  const ctx = collab.handoffContext;
  const { settings } = useAgentSettings(client, projectId);
  const [tick, setTick] = useState(0);

  useEffect(() => subscribeSavedHandoffTarget(projectId, () => setTick(v => v + 1)), [projectId]);

  const catalog = useMemo(
    () => buildStickyHandoffCatalog(ctx, settings),
    [ctx?.snapshot, ctx?.connectAgents, ctx?.externalSessions, ctx?.panelConversation, ctx?.isLink, settings],
  );
  const saved = useMemo(() => readSavedHandoffTarget(projectId), [projectId, tick]);
  const resolution = useMemo(
    () => resolveStickyHandoffSelection(catalog, saved, ctx?.panelConversation),
    [catalog, saved, ctx?.panelConversation],
  );

  const selectTarget = (target: StickyHandoffTarget) => {
    writeSavedHandoffTarget(projectId, target);
    setTick(v => v + 1);
  };

  return { catalog, saved, resolution, selectTarget };
}

function targetIcon(target: StickyHandoffTarget) {
  if (target.channel === 'copy-prompt') return <Icon name="copy" size={12} />;
  return <ProviderMark name={target.markName} size={13} />;
}

function primaryButtonText(
  verb: 'stick-and-ask' | 'ask' | 'nudge',
  selected: StickyHandoffTarget | null,
  staleSaved: { label: string } | null,
): string {
  if (!selected) {
    return staleSaved ? uiText("Target offline · Pick") : uiText("Choose Agent");
  }
  if (selected.channel === 'copy-prompt') {
    return verb === 'stick-and-ask' ? uiText("Stick & copy") : uiText("Copy prompt");
  }
  if (selected.channel === 'external-agent') {
    return verb === 'nudge' ? uiText("Copy again for {0}", selected.shortLabel) : uiText("Copy for {0}", selected.shortLabel);
  }
  if (verb === 'nudge') return uiText("Nudge {0}", selected.shortLabel);
  return uiText("Ask {0}", selected.shortLabel);
}

export function StickyHandoffSplitButton({
  client,
  projectId,
  verb = 'ask',
  variant = 'primary',
  disabled = false,
  busy = false,
  onDispatch,
}: {
  client: BrowserClient;
  projectId: string;
  verb?: 'stick-and-ask' | 'ask' | 'nudge';
  variant?: 'primary' | 'subtle' | 'inline';
  disabled?: boolean;
  busy?: boolean;
  onDispatch: (target: StickyHandoffTarget) => void;
}) {
  const { catalog, resolution, selectTarget } = useStickyHandoffTargets(client, projectId);
  const [open, setOpen] = useState(false);
  const [openIntent, setOpenIntent] = useState<'switch' | 'pick-and-send'>('switch');
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !wrapRef.current) return;
    const rect = wrapRef.current.getBoundingClientRect();
    const menuW = 280;
    const menuH = menuRef.current?.offsetHeight || 280;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = rect.right - menuW;
    if (left < 10) left = Math.max(10, Math.min(vw - menuW - 10, rect.left));
    const spaceBelow = vh - rect.bottom - 14;
    const spaceAbove = rect.top - 14;
    // Prefer opening below so the picker never covers the note composer above it;
    // only flip upward when the button sits near the bottom edge of the viewport.
    if (spaceBelow >= Math.min(menuH, 240) || spaceBelow >= spaceAbove) {
      setPos({ left, top: rect.bottom + 6, maxHeight: Math.max(180, Math.min(448, spaceBelow)) });
    } else {
      const h = Math.min(menuH, spaceAbove, 448);
      setPos({ left, top: Math.max(10, rect.top - h - 6), maxHeight: Math.max(180, Math.min(448, spaceAbove)) });
    }
  }, [open, catalog.all.length]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (wrapRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isImeComposing(e)) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const { selected, staleSaved, needsExplicitPick } = resolution;
  const label = primaryButtonText(verb, selected, staleSaved);
  const isWarn = Boolean(staleSaved);

  function handlePrimaryClick() {
    if (busy) return;
    if (selected && !needsExplicitPick) {
      if (disabled) return;
      onDispatch(selected);
      return;
    }
    setOpenIntent(disabled ? 'switch' : 'pick-and-send');
    setOpen(true);
  }

  function handleChoose(target: StickyHandoffTarget) {
    selectTarget(target);
    const shouldSend = openIntent === 'pick-and-send';
    setOpen(false);
    if (shouldSend && !disabled && !busy) {
      onDispatch(target);
    }
  }

  const tooltip = staleSaved
    ? uiText("Previous target \"{0}\" is no longer available. Choose a new Agent.", staleSaved.label)
    : !selected ? uiText("Choose which Agent or session should receive this sticky note")
    : selected.channel === 'copy-prompt' ? uiText("Paste the prompt into your Agent conversation.")
    : selected.channel === 'external-agent' ? uiText("Share this note and copy the prompt. Paste it into {0} to send.", selected.label)
    : uiText("Send sticky note to {0} (click arrow to switch Agent)", selected.label);

  return (
    <div
      ref={wrapRef}
      className={
        'rho-target-split variant-' + variant +
        (isWarn ? ' is-warn' : '') +
        (open ? ' open' : '')
      }
    >
      <button
        type="button"
        className="rho-target-split-main"
        disabled={busy || (disabled && !needsExplicitPick)}
        title={tooltip}
        onClick={handlePrimaryClick}
      >
        {selected && selected.channel !== 'copy-prompt' ? (
          <span className="rho-target-split-mark" aria-hidden="true">
            <ProviderMark name={selected.markName} size={variant === 'inline' ? 11 : 12} />
          </span>
        ) : (
          <Icon name={selected?.channel === 'copy-prompt' ? 'copy' : 'chat'} size={variant === 'inline' ? 11 : 12} />
        )}
        <span className="rho-target-split-label">{label}</span>
      </button>
      <button
        type="button"
        className="rho-target-split-caret"
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={uiText("Choose Agent destination")}
        title={uiText("Switch Agent destination")}
        onClick={e => {
          e.stopPropagation();
          setOpenIntent('switch');
          setOpen(v => !v);
        }}
      >
        <Icon name="chevron" size={10} />
      </button>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={menuRef}
          data-sticky-popover="true"
          className="rho-target-menu"
          role="menu"
          aria-label={uiText("Choose Agent destination")}
          style={pos ? { position: 'fixed', left: pos.left, top: pos.top, maxHeight: pos.maxHeight, zIndex: 92 } : { position: 'fixed', visibility: 'hidden' }}
        >
          <div className="rho-target-menu-head">
            <span>{uiText("Choose Agent destination")}</span>
            <small>{uiText("Remembered for this project")}</small>
          </div>

          {staleSaved && (
            <div className="rho-target-menu-warn" role="status">
              {uiText("Previous target \"{0}\" is offline or deleted. Pick a new destination:", staleSaved.label)}
            </div>
          )}

          {catalog.conversations.length > 0 && (
            <div className="rho-target-menu-group">
              <div className="rho-target-menu-label">{uiText("Rho conversations")}</div>
              {catalog.conversations.map(item => {
                const active = selected?.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    className={'rho-target-menu-item' + (active ? ' active' : '')}
                    onClick={() => handleChoose(item)}
                  >
                    <span className="rho-target-menu-icon">{targetIcon(item)}</span>
                    <span className="rho-target-menu-body">
                      <strong>
                        {item.running && <span className="rho-target-live-dot" aria-hidden="true" />}
                        <span className="rho-target-menu-title">{item.label}</span>
                      </strong>
                      {item.subtitle && <small>{item.subtitle}</small>}
                    </span>
                    {active && <Icon name="check" size={12} />}
                  </button>
                );
              })}
            </div>
          )}

          {catalog.newSessions.length > 0 && (
            <div className="rho-target-menu-group">
              <div className="rho-target-menu-label">{uiText("Start new Rho session")}</div>
              {catalog.newSessions.map(item => {
                const active = selected?.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    className={'rho-target-menu-item' + (active ? ' active' : '')}
                    onClick={() => handleChoose(item)}
                  >
                    <span className="rho-target-menu-icon">{targetIcon(item)}</span>
                    <span className="rho-target-menu-body">
                      <strong>{item.label}</strong>
                      {item.subtitle && <small>{item.subtitle}</small>}
                    </span>
                    {active && <Icon name="check" size={12} />}
                  </button>
                );
              })}
            </div>
          )}

          {catalog.externalAgents.length > 0 && (
            <div className="rho-target-menu-group">
              <div className="rho-target-menu-label">{uiText("Online external Agents")}</div>
              {catalog.externalAgents.map(item => {
                const active = selected?.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    className={'rho-target-menu-item' + (active ? ' active' : '')}
                    onClick={() => handleChoose(item)}
                  >
                    <span className="rho-target-menu-icon">{targetIcon(item)}</span>
                    <span className="rho-target-menu-body">
                      <strong>
                        {item.live && <span className="rho-target-live-dot ext" aria-hidden="true" />}
                        <span className="rho-target-menu-title">{item.label}</span>
                      </strong>
                      {item.subtitle && <small>{item.subtitle}</small>}
                    </span>
                    {active && <Icon name="check" size={12} />}
                  </button>
                );
              })}
            </div>
          )}

          <div className="rho-target-menu-group">
            <div className="rho-target-menu-label">{uiText("Manual handoff")}</div>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={selected?.id === catalog.copyPrompt.id}
              className={'rho-target-menu-item' + (selected?.id === catalog.copyPrompt.id ? ' active' : '')}
              onClick={() => handleChoose(catalog.copyPrompt)}
            >
              <span className="rho-target-menu-icon"><Icon name="copy" size={12} /></span>
              <span className="rho-target-menu-body">
                <strong>{catalog.copyPrompt.label}</strong>
                {catalog.copyPrompt.subtitle && <small>{catalog.copyPrompt.subtitle}</small>}
              </span>
              {selected?.id === catalog.copyPrompt.id && <Icon name="check" size={12} />}
            </button>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
