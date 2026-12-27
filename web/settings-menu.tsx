import { uiText } from './i18n/messages.js';
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { AnimatePresence } from 'motion/react';
import * as motion from 'motion/react-m';
import { agentLabel, effortSetting, modelSetting, ModelList, NotAsked, split, valueName, type AgentSettingsState, type Backend, type SettingOption, type SettingValue } from './agent-settings.js';
import { agentDisplayName, ProviderMark } from './brand-marks.js';
import { Icon } from './icons.js';
import { isImeComposing } from './platform.js';
import { directionalSlideVariants, popoverVariants, stepFocus, useOutside } from './ui/index.js';
import './settings-menu.css';

const menuSlide = directionalSlideVariants(26);

// The settings of the next message, under the message box: one chip that names the model,
// effort and what is switched on, and a short menu with a row per setting. A row opens its
// list in place; a switch changes at once. The values and their names are the Agent's own.
type View = { kind: 'root' } | { kind: 'agent' } | { kind: 'option'; id: string };
const labelOf = (option: SettingOption) => option.category === 'thought_level' ? uiText("Effort") : option.category === 'model' ? uiText("Model") : option.name;
const switchOf = (option: SettingOption) => option.type === 'boolean'
  || (option.values?.length === 2 && option.values.map(v => v.value.toLowerCase()).sort().join() === 'off,on');

export interface InstallableMenuAgent {
  id: string;
  name: string;
  command: string[];
  adding: boolean;
  problem?: string;
}

export interface ExternalMenuAgent {
  id: string;
  name: string;
  kind: 'desktop' | 'cli' | 'both';
}

export function SettingsMenu({ agent, options, values, allowDefault, disabled, disabledNote, agents, checking, checkProblem, onCheck, onChoose, describe, showMark }: {
  agent: string; options: SettingOption[] | null; values: Record<string, SettingValue>; allowDefault: boolean;
  disabled?: boolean; disabledNote?: string;
  agents?: {
    current: Backend;
    choose: (which: Backend) => void;
    offered: Backend[];
    name?: (which: Backend) => string;
    installable?: InstallableMenuAgent[];
    onEnableInstalled?: (command: string[]) => Promise<boolean>;
    externalOnly?: ExternalMenuAgent[];
    onManageAgents?: () => void;
    onRefreshAgents?: () => void;
  };
  checking?: boolean; checkProblem?: string; onCheck?: () => void;
  onChoose: (id: string, value: SettingValue | null) => void; describe: string; showMark?: boolean;
}) {
  const [open, setOpen] = useState(false), [view, setView] = useState<View>({ kind: 'root' }), [dir, setDir] = useState(0);
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null), from = useRef('');
  const model = modelSetting(options), effort = effortSetting(options);
  const rest = (options ?? []).filter(option => option !== model && option !== effort);
  // A setting the person has not chosen follows the Agent's own default.
  const chosen = (option: SettingOption) => option.id in values ? values[option.id] : null;
  const shown = (option: SettingOption) => valueName(option, chosen(option) ?? option.current);
  const mark = (agents || showMark) ? agent : null;
  useOutside(open, root, () => setOpen(false));
  // Focus goes where the person is: the first row, the row a list was opened from, or the
  // value already chosen in a list. The model list focuses its own search box.
  useLayoutEffect(() => {
    if (!open || !menu.current) return;
    if (view.kind === 'option' && view.id === model?.id && model.values?.length) return;
    const target = view.kind === 'root' && from.current ? menu.current.querySelector<HTMLElement>(`[data-row="${CSS.escape(from.current)}"]`)
      : menu.current.querySelector<HTMLElement>('[data-item][aria-checked="true"], [data-item][aria-selected="true"]');
    (target ?? menu.current.querySelector<HTMLElement>('[data-item]:not(.menu-back)') ?? menu.current.querySelector<HTMLElement>('[data-item]'))?.focus({ preventScroll: true });
  }, [open, view]);
  function show(next: boolean) { setOpen(next); setDir(0); setView({ kind: 'root' }); from.current = ''; if (!next) trigger.current?.focus({ preventScroll: true }); }
  function go(next: View, row: string) { from.current = row; setDir(1); setView(next); }
  function back() { setDir(-1); setView({ kind: 'root' }); }
  function pick(option: SettingOption, value: SettingValue | null) { if (value !== chosen(option)) onChoose(option.id, value); show(false); }
  // Escape and the arrows stay in the menu: Escape steps back, then closes, and never closes
  // the panel or sheet around it.
  function key(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || !menu.current) return;
    const typing = (event.target as HTMLElement).tagName === 'INPUT';
    if (event.key === 'Escape' && !isImeComposing(event)) { event.preventDefault(); event.stopPropagation(); if (view.kind === 'root') show(false); else back(); }
    else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !typing) { event.preventDefault(); stepFocus(menu.current, document.activeElement, event.key === 'ArrowDown' ? 1 : -1); }
    else if (event.key === 'ArrowLeft' && !typing && view.kind !== 'root') { event.preventDefault(); back(); }
    else if (event.key === 'ArrowRight' && !typing && (event.target as HTMLElement).dataset.opens) { event.preventDefault(); (event.target as HTMLElement).click(); }
  }
  // Before the Agent reports its models, the chip says the Agent will use its own default; an
  // Agent that reported none chooses its own.
  const offersNone = !!options && !options.length;
  const modelName = model ? split(shown(model)) : { name: offersNone ? uiText("Its own model") : uiText("Default model"), group: '' };
  const effortName = effort ? shown(effort) : '';
  const option = view.kind === 'option' ? (options ?? []).find(o => o.id === view.id) ?? null : null;
  // A setting that is only on or off, as a boolean or as a list of On and Off, is a switch.
  const isOn = (option: SettingOption) => { const value = chosen(option) ?? option.current; return value === true || (typeof value === 'string' && value.toLowerCase() === 'on'); };
  function flip(option: SettingOption) {
    const next = !isOn(option);
    onChoose(option.id, option.type === 'boolean' ? next : option.values!.find(v => (v.value.toLowerCase() === 'on') === next)!.value);
  }
  const on = rest.filter(option => switchOf(option) && isOn(option)).map(option => option.name);
  const row = (option: SettingOption) => switchOf(option)
    ? <button key={option.id} data-item data-row={option.id} role="switch" aria-checked={isOn(option)} className="menu-row" title={option.description ?? undefined} onClick={() => flip(option)}>
        <span className="menu-label">{labelOf(option)}</span><span className={'menu-switch' + (isOn(option) ? ' on' : '')} aria-hidden="true" />
      </button>
    : <button key={option.id} data-item data-row={option.id} data-opens="1" className="menu-row" title={option.description ?? undefined} onClick={() => go({ kind: 'option', id: option.id }, option.id)}>
        <span className="menu-label">{labelOf(option)}</span><span className="menu-value"><span>{shown(option)}</span></span><Icon name="chevron" size={12} />
      </button>;
  return <div ref={root} className="settings-menu composer-settings">
    <button ref={trigger} className="setting-chip" aria-haspopup="dialog" aria-expanded={open} disabled={disabled} title={disabled ? disabledNote : describe}
      aria-label={[describe, modelName.name, modelName.group, effortName && effortName + (" " + uiText("effort")), ...on].filter(Boolean).join(', ')} onClick={() => show(!open)}>
      <span className="setting-summary">
        {mark && <span className="summary-agent"><ProviderMark name={mark} size={13} /></span>}
        <span className="summary-model">{modelName.name}</span>{modelName.group && <span className="summary-group">{modelName.group}</span>}
        {effortName && <span className="summary-effort">{effortName}</span>}
        {on.map(name => <span key={name} className="summary-effort">{name}</span>)}
      </span>
      <Icon name="chevron" size={11} />
    </button>
    <AnimatePresence>
      {open && <motion.div
        ref={menu}
        className={'menu-pop' + (option === model && model ? ' wide' : '')}
        role="dialog"
        aria-label={describe}
        variants={popoverVariants}
        initial="hidden"
        animate="visible"
        exit="exit"
        style={{ transformOrigin: '24px 100%' }}
        onKeyDown={key}
      >
        <div className="menu-pop-viewport">
          <AnimatePresence mode="popLayout" initial={false} custom={dir}>
            <motion.div
              key={view.kind === 'option' ? 'opt:' + view.id : view.kind}
              className="menu-pop-pane"
              custom={dir}
              variants={menuSlide}
              initial="enter"
              animate="center"
              exit="exit"
            >
              {view.kind === 'root' ? <>
                {agents && <><button data-item data-row="agent" data-opens="1" className="menu-row" onClick={() => { agents.onRefreshAgents?.(); go({ kind: 'agent' }, 'agent'); }}>
                  <span className="menu-label">Agent</span>
                  <span className="menu-value">
                    {mark && <ProviderMark name={mark} size={13} />}
                    <span>{agent}</span>
                    {!!agents.installable?.length && <span className="menu-count-pill" title={uiText("{0} more local Agents ready to enable", agents.installable.length)}>+{agents.installable.length}</span>}
                  </span>
                  <Icon name="chevron" size={12} />
                </button><div className="menu-divider" role="separator" /></>}
                {options?.length ? <>
                  {model && row(model)}
                  {effort && row(effort)}
                  {rest.length > 0 && (model || effort) && <div className="menu-divider" role="separator" />}
                  {rest.map(row)}
                </> : offersNone ? <div className="model-unknown"><p>{agent} {uiText("offers no model or setting to choose here; it uses its own.")}</p></div>
                  : <NotAsked agent={agent} checking={checking} checkProblem={checkProblem} onCheck={onCheck} />}
              </> : <>
                <div className="menu-head">
                  <button data-item className="menu-back" aria-label={uiText("Back")} title={uiText("Back")} onClick={back}><Icon name="back" size={14} /></button>
                  <span className="menu-head-title">{view.kind === 'agent' ? 'Agent' : option ? labelOf(option) : ''}</span>
                  {view.kind === 'agent' && agents?.onRefreshAgents && (
                    <button type="button" className="menu-head-refresh" aria-label={uiText("Refresh detected Agents")} title={uiText("Refresh detected Agents")} onClick={() => agents.onRefreshAgents?.()}>
                      <Icon name="refresh" size={12} />
                    </button>
                  )}
                </div>
                {view.kind === 'agent' && agents ? <div className="menu-choices" role="radiogroup" aria-label="Agent">
                  {agents.offered.map(which => <button key={which} data-item role="radio" aria-checked={which === agents.current} className="menu-choice"
                    onClick={() => { if (which !== agents.current) agents.choose(which); back(); }}>
                    <ProviderMark name={agents.name?.(which) ?? agentLabel(which)} size={14} />
                    <span className="menu-choice-text">{agents.name?.(which) ?? agentLabel(which)}</span>
                    {which === agents.current && <Icon name="check" size={14} />}
                  </button>)}
                  {!!agents.installable?.length && <>
                    <div className="menu-divider" role="separator" />
                    <div className="menu-section-label">{uiText("Installed locally · click to enable")}</div>
                    {agents.installable.map(item => (
                      <div key={item.id + ':' + item.command.join(' ')} className="menu-install-wrap">
                        <button
                          type="button"
                          data-item
                          className="menu-choice menu-choice-install"
                          disabled={item.adding}
                          title={item.command.join(' ')}
                          onClick={async () => {
                            if (!agents.onEnableInstalled) return;
                            const ok = await agents.onEnableInstalled(item.command);
                            if (ok) back();
                          }}
                        >
                          <ProviderMark name={item.name} size={14} />
                          <span className="menu-choice-text">
                            {item.name}
                            <small>{item.adding ? uiText("Connecting via ACP…") : item.command.map((p, i) => i === 0 ? p.split(/[\\/]/).at(-1) : p).join(' ')}</small>
                          </span>
                          <span className="menu-choice-tag">{item.adding ? uiText("Enabling…") : uiText("Enable")}</span>
                        </button>
                        {item.problem && <p className="menu-choice-error" role="alert">{item.problem}</p>}
                      </div>
                    ))}
                  </>}
                  {!!agents.externalOnly?.length && <>
                    <div className="menu-divider" role="separator" />
                    <div className="menu-section-label">{uiText("External window · MCP / CLI")}</div>
                    {agents.externalOnly.map(item => (
                      <button
                        key={item.id}
                        type="button"
                        data-item
                        className="menu-choice menu-choice-external"
                        title={uiText("Connect {0} from its own window via MCP or rho tool", item.name)}
                        onClick={() => {
                          show(false);
                          agents.onManageAgents?.();
                        }}
                      >
                        <ProviderMark name={item.name} size={14} />
                        <span className="menu-choice-text">
                          {item.name}
                          <small>{uiText("Connect from its own window")}</small>
                        </span>
                        <span className="menu-choice-tag is-muted">{uiText("Connect")}</span>
                      </button>
                    ))}
                  </>}
                </div>
                  : option && option === model && model.values?.length ? <ModelList option={model} value={chosen(model) as string | null ?? (allowDefault ? null : model.current as string)} agent={agent} allowDefault={allowDefault}
                    onChoose={value => pick(model, value)} onEscape={back} />
                  : option ? <div className="menu-choices" role="radiogroup" aria-label={labelOf(option)}>
                    {allowDefault && <button data-item role="radio" aria-checked={chosen(option) === null} className="menu-choice" onClick={() => pick(option, null)}>
                      <span className="menu-choice-text">{uiText("Not chosen")}<small>{agent} {uiText("uses")} {valueName(option, option.current)}</small></span>{chosen(option) === null && <Icon name="check" size={14} />}
                    </button>}
                    {(option.values ?? []).map(v => {
                      const selected = (chosen(option) ?? (allowDefault ? null : option.current)) === v.value;
                      return <button key={v.value} data-item role="radio" aria-checked={selected} className="menu-choice" onClick={() => pick(option, v.value)}>
                        <span className="menu-choice-text">{split(v.name).name}{v.description && <small>{v.description}</small>}</span>{selected && <Icon name="check" size={14} />}
                      </button>;
                    })}
                  </div> : null}
                {view.kind === 'agent' && agents?.onManageAgents && <>
                  <div className="menu-divider" role="separator" />
                  <button
                    type="button"
                    data-item
                    className="menu-row menu-manage-link"
                    onClick={() => {
                      show(false);
                      agents.onManageAgents?.();
                    }}
                  >
                    <span className="menu-label">{uiText("All Agents & setup…")}</span>
                    <Icon name="arrow-up-right" size={12} />
                  </button>
                </>}
              </>}
            </motion.div>
          </AnimatePresence>
        </div>
      </motion.div>}
    </AnimatePresence>
  </div>;
}

// For a new conversation: the saved Agent and its choices, kept for every project.
// Surfaces ready panel Agents alongside locally installed ACP CLIs (1-click enable) and
// locally detected external-window desktop Agents so installed Agents are never hidden.
export function ComposerSettings({ state, onManageAgents }: { state: AgentSettingsState; onManageAgents?: () => void }) {
  const { backend } = state, agent = state.name(backend);
  if (!state.settings) return null;
  // Only the Agents this service can start, and the one already chosen.
  const offered = state.list.filter(which => which === backend || state.available(which)?.found !== false);
  if (!offered.includes(backend)) offered.unshift(backend);

  const readyNames = new Set(offered.map(which => state.name(which).toLowerCase()));
  const addedCommands = new Set((state.settings.added ?? []).map(a => JSON.stringify(a.command)));

  // Combine `state.installed` (known ACP CLIs found on this computer) and any `state.detected`
  // local Agents carrying an ACP command that are not yet added to the panel.
  const installableMap = new Map<string, InstallableMenuAgent>();
  const addInstallable = (id: string, rawName: string, command: string[]) => {
    const cmdKey = JSON.stringify(command);
    if (addedCommands.has(cmdKey)) return;
    const display = agentDisplayName(rawName);
    const dedupKey = display.toLowerCase();
    if (readyNames.has(dedupKey) || installableMap.has(dedupKey)) return;
    installableMap.set(dedupKey, {
      id,
      name: display,
      command,
      adding: state.adding.has(cmdKey),
      problem: state.addProblem[cmdKey],
    });
  };
  for (const inst of state.installed) addInstallable(inst.id, inst.name, inst.command);
  for (const det of state.detected) {
    if (!det.panelBackend && det.acpCommand?.length) addInstallable(det.id, det.name, det.acpCommand);
  }
  const installable = [...installableMap.values()];

  // Locally installed desktop/non-ACP Agents (e.g. Antigravity, WorkBuddy, CodeBuddy) that work
  // from their own window via MCP / `rho tool`.
  const externalOnly: ExternalMenuAgent[] = [];
  const seenExt = new Set<string>();
  for (const det of state.detected) {
    const display = agentDisplayName(det.name);
    const key = display.toLowerCase();
    if (det.panelBackend || det.acpCommand?.length || readyNames.has(key) || installableMap.has(key) || seenExt.has(key)) continue;
    if (!det.configured && det.kind !== 'desktop') continue;
    seenExt.add(key);
    externalOnly.push({ id: det.id, name: display, kind: det.kind });
  }

  return <SettingsMenu agent={agent} options={state.offered(backend)?.options ?? null} values={state.choices(backend)} allowDefault
    agents={{
      current: backend,
      choose: which => void state.chooseAgent(which),
      offered,
      name: state.name,
      installable,
      onEnableInstalled: async command => Boolean(await state.addAndChoose(command)),
      externalOnly,
      onManageAgents,
      onRefreshAgents: state.refresh,
    }}
    checking={state.checking.has(backend)} checkProblem={state.checkProblem[backend]}
    onCheck={() => void state.check(backend)} onChoose={(id, value) => void state.choose(backend, id, value)} describe={uiText("Settings for a new conversation")} />;
}

// For an open conversation: its own settings, changed between messages.
export function OpenSettings({ options, values, agent, disabled, onChoose, checking, checkProblem, onCheck }: {
  options: SettingOption[] | null; values: Record<string, SettingValue>; agent: string; disabled: boolean;
  onChoose: (id: string, value: SettingValue) => void; checking?: boolean; checkProblem?: string; onCheck?: () => void;
}) {
  return <SettingsMenu agent={agent} options={options} values={values} allowDefault={false} showMark disabled={disabled} disabledNote={uiText("Change after this message")}
    checking={checking} checkProblem={checkProblem} onCheck={onCheck} onChoose={(id, value) => value !== null && onChoose(id, value)} describe={uiText("Settings for the next message")} />;
}
