import { uiLocale, uiText } from './i18n/messages.js';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { BrowserApiError, type BrowserClient } from '../src/browser.js';
import { Icon } from './icons.js';
import { platform } from './platform.js';
import type { TerminalTarget } from './studio-tools-context.js';
import { getThemeState, subscribeTheme } from './theme.js';
import './terminal.css';

// A shell on a terminal, in the project folder: a real pseudo-terminal the Console plugin keeps
// while Rho runs, drawn here. The view keeps its terminal's identity with the page, so a reload,
// another tab or a view shown again comes back to the same shell and what it printed. Closing the
// view hangs the shell up. An Agent may type here too: the view says who last did and when, and
// names a terminal an Agent opened of its own, to show here.
//
// A read waits this long for output before asking again; keys typed within typeBatchMs go in one
// request; the page keeps this many lines of scrollback (the service keeps the last megabyte).
export const terminalViewLimits = { waitMs: 20000, typeBatchMs: 4, scrollbackLines: 10000, resizeMs: 80, retryMs: 1500 };

interface TerminalRemoteFacts {
  via: 'hoploom' | 'serverctl' | 'ssh';
  host: string;
  label: string;
  placeId?: string;
  folder?: string;
}
interface TerminalFacts { terminalId: string; by: string; typedBy?: { by: string; at: string } | null; shell: string; cwd: string; cols: number; rows: number; endedAt: string | null; exit: { code: number | null; signal: string | null } | null; bytes: number; kept: number; problem: string | null; remote?: TerminalRemoteFacts | null; windowsPty?: { backend: 'conpty'; buildNumber: number } | null }
type State = { kind: 'starting' } | { kind: 'live' } | { kind: 'ended'; how: string } | { kind: 'refused'; why: string; others: TerminalFacts[] } | { kind: 'lost' };

// The machine's own monospace face; a prompt drawn with a Nerd Font finds its symbols when one
// of the common ones is installed.
const terminalFont = '"MesloLGS NF", "MesloLGS Nerd Font Mono", "JetBrainsMono Nerd Font Mono", "FiraCode Nerd Font Mono", "Hack Nerd Font Mono", ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", "Symbols Nerd Font Mono", monospace';
const decode = (base64: string) => Uint8Array.from(atob(base64), c => c.charCodeAt(0));
const kindOf = (error: unknown) => error instanceof BrowserApiError ? error.error.kind : '';
const said = (error: unknown) => error instanceof Error ? error.message : uiText("Rho couldn't reach the terminal — refresh or reopen it.");
// The page's own colours, so the terminal reads as part of the workspace; ANSI 16-color
// palettes adapt automatically between light and dark schemes.
function theme(element: HTMLElement) {
  const style = getComputedStyle(element), token = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  const dark = getThemeState().resolvedScheme === 'dark';
  const ink = token('--color-ink', dark ? '#e6efe9' : '#1f2328');
  const surface = token('--color-surface', dark ? '#17211d' : '#ffffff');
  const selectionBackground = token('--color-accent-soft', dark ? '#1f4436' : '#cfe3d8');
  if (dark) {
    return {
      background: surface, foreground: ink, cursor: ink, cursorAccent: surface, selectionBackground,
      black: '#48525d', red: '#f47067', green: '#57ab5a', yellow: '#c69026', blue: '#539bf5', magenta: '#b083f0', cyan: '#39c5cf', white: '#cdd9e5',
      brightBlack: '#636e7b', brightRed: '#ff938a', brightGreen: '#6bc46d', brightYellow: '#daaa3f', brightBlue: '#6cb6ff', brightMagenta: '#dcbdfb', brightCyan: '#56d4dd', brightWhite: '#f0f6fc',
    };
  }
  return {
    background: surface, foreground: ink, cursor: ink, cursorAccent: surface, selectionBackground,
    black: '#24292f', red: '#cf222e', green: '#116329', yellow: '#7d4e00', blue: '#0969da', magenta: '#8250df', cyan: '#1b7c83', white: '#6e7781',
    brightBlack: '#57606a', brightRed: '#a40e26', brightGreen: '#1a7f37', brightYellow: '#633c01', brightBlue: '#218bff', brightMagenta: '#a475f9', brightCyan: '#3192aa', brightWhite: '#8c959f',
  };
}
const ending = (facts: TerminalFacts) => {
  if (facts.problem) return facts.problem;
  if (facts.remote) {
    return facts.exit?.signal
      ? uiText("The connection to {0} ended ({1}).", facts.remote.label, facts.exit.signal)
      : facts.exit?.code
        ? uiText("The connection to {0} ended with exit code {1}.", facts.remote.label, facts.exit.code)
        : uiText("The connection to {0} ended.", facts.remote.label);
  }
  return facts.exit?.signal ? uiText("The shell was ended ({0}).", facts.exit.signal) : facts.exit?.code ? uiText("The shell ended with exit code {0}.", facts.exit.code) : uiText("The shell ended.");
};
// A shell's name from its path, a Windows path too.
const shellName = (shell: string) => shell.split(/[\\/]/).at(-1) ?? '';
const remoteFromTarget = (target: TerminalTarget | null | undefined): TerminalRemoteFacts | null => {
  if (!target || target.kind === 'local') return null;
  if (target.kind === 'place') {
    return {
      via: target.via ?? 'hoploom',
      host: target.host ?? target.label,
      label: target.label,
      placeId: target.placeId,
      ...(target.folder ? { folder: target.folder } : {}),
    };
  }
  return { via: target.via, host: target.host, label: target.label ?? target.host };
};
const targetFromRemote = (remote: TerminalRemoteFacts | null | undefined): TerminalTarget => {
  if (!remote) return { kind: 'local' };
  if (remote.placeId) {
    return { kind: 'place', placeId: remote.placeId, label: remote.label, host: remote.host, via: remote.via, ...(remote.folder ? { folder: remote.folder } : {}) };
  }
  return { kind: 'host', host: remote.host, label: remote.label, via: remote.via };
};
const viaLabel = (via: TerminalRemoteFacts['via']) => via === 'ssh' ? 'SSH' : via === 'serverctl' ? 'serverctl' : 'Hoploom';

const clock = (iso: string) => new Date(iso).toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const shortCwd = (cwd?: string) => cwd ? cwd.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~') : '';
const OPTION_AS_META_KEY = 'rho.terminal.optionAsMeta';
const readOptionAsMeta = () => { try { return localStorage.getItem(OPTION_AS_META_KEY) === 'true'; } catch { return false; } };
export function TerminalPane({ client, projectId, terminalId, target, onTarget, onTerminal, onCommands, toolbar, onNewTerminal, cursor, who }: {
  client: BrowserClient; projectId: string;
  // The project's record position, read again when it moves (an Agent typed or opened a terminal),
  // and an Agent's name by its principal.
  cursor?: number; who?: (principal: string) => string;
  // The terminal this view keeps, and how it keeps another.
  terminalId: string | null; onTerminal: (terminalId: string) => void;
  // Optional remote target (project server place or saved Hoploom host) for this view.
  target?: TerminalTarget | null; onTarget?: (next: TerminalTarget) => void;
  // The record of commands, offered where a terminal cannot be opened.
  onCommands?: () => void;
  // Unified 36px view toolbar slot from the host shell, and action to open another Terminal tab.
  toolbar?: (controls: ReactNode) => ReactNode;
  onNewTerminal?: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const [optionAsMeta, setOptionAsMeta] = useState(readOptionAsMeta);
  const optionAsMetaRef = useRef(optionAsMeta);
  optionAsMetaRef.current = optionAsMeta;
  const [state, setState] = useState<State>({ kind: 'starting' });
  const [shell, setShell] = useState('');
  const [cwd, setCwd] = useState('');
  const [remoteInfo, setRemoteInfo] = useState<TerminalRemoteFacts | null>(() => remoteFromTarget(target));
  // Each start counts, so an older terminal's reads stop when a new shell is asked for.
  const [round, setRound] = useState(0);
  // The project's terminals as last listed, for who typed here and the Agents' own terminals.
  const [listed, setListed] = useState<TerminalFacts[]>([]);
  const [current, setCurrent] = useState<string | null>(terminalId);
  const wanted = useRef<string | null>(terminalId), seen = useRef(terminalId), fresh = useRef(false), saved = useRef(onTerminal);
  const activeTarget = useRef<TerminalTarget | null>(target ?? null);
  saved.current = onTerminal;
  // The page's word on which terminal this is, when it changes (another tab started a new shell).
  if (seen.current !== terminalId) { seen.current = terminalId; if (terminalId) wanted.current = terminalId; }
  useEffect(() => {
    if (target) activeTarget.current = target;
  }, [target]);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const stop = new AbortController(), call = <T,>(method: string, input: object) => client.call(method as never, { projectId, ...input } as never, stop.signal) as Promise<T>;
    const term = new Terminal({ fontFamily: terminalFont, fontSize: 13, lineHeight: 1.25, cursorBlink: true, scrollback: terminalViewLimits.scrollbackLines, macOptionIsMeta: optionAsMetaRef.current, theme: theme(element) });
    termRef.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit); term.open(element);
    const fitted = () => { if (element.clientWidth > 40 && element.clientHeight > 20) try { fit.fit(); } catch { /* Not on the page yet. */ } };
    fitted();
    let id: string | null = null, live = false, typed = '', sending: Promise<unknown> = Promise.resolve(), timer: ReturnType<typeof setTimeout> | undefined, sized: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      timer = undefined;
      if (!id || !live || !typed) return;
      const data = typed, to = id; typed = '';
      // In the order typed: each request follows the one before it.
      for (let at = 0; at < data.length; at += 16000) { const part = data.slice(at, at + 16000); sending = sending.then(() => call('console.terminal.write', { terminalId: to, data: part })).catch(() => {}); }
    };
    const keys = term.onData(data => { if (!live) return; typed += data; timer ??= setTimeout(flush, terminalViewLimits.typeBatchMs); });
    const resized = term.onResize(({ cols, rows }) => {
      clearTimeout(sized);
      sized = setTimeout(() => { if (id && live) void call('console.terminal.resize', { terminalId: id, cols, rows }).catch(() => {}); }, terminalViewLimits.resizeMs);
    });
    const observer = new ResizeObserver(fitted);
    observer.observe(element);
    const unsubTheme = subscribeTheme(() => {
      requestAnimationFrame(() => { term.options.theme = theme(element); });
    });
    const pause = (ms: number) => new Promise<void>(resolve => { const t = setTimeout(resolve, ms); stop.signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true }); });

    void (async () => {
      try {
        // The view's own terminal when the service still has it; otherwise a new shell (local or remote).
        const { terminals } = await call<{ terminals: TerminalFacts[] }>('console.terminal.list', {});
        let facts = !fresh.current ? terminals.find(t => t.terminalId === wanted.current) : undefined;
        if (!facts) {
          const openTarget = activeTarget.current;
          const openInput: Record<string, unknown> = { cols: Math.max(2, term.cols), rows: Math.max(1, term.rows) };
          if (openTarget?.kind === 'place') {
            openInput.placeId = openTarget.placeId;
            if (openTarget.label) openInput.label = openTarget.label;
          } else if (openTarget?.kind === 'host') {
            openInput.host = openTarget.host;
            openInput.via = openTarget.via;
            if (openTarget.label) openInput.label = openTarget.label;
          }
          setRemoteInfo(remoteFromTarget(openTarget));
          try { facts = (await call<{ terminal: TerminalFacts }>('console.terminal.open', openInput)).terminal; }
          catch (error) {
            if (stop.signal.aborted) return;
            setState({ kind: 'refused', why: said(error), others: kindOf(error) === 'limit' ? terminals : [] }); return;
          }
          fresh.current = false; wanted.current = facts.terminalId; saved.current(facts.terminalId);
        } else if (!facts.endedAt && (facts.cols !== term.cols || facts.rows !== term.rows)) void call('console.terminal.resize', { terminalId: facts.terminalId, cols: Math.max(2, term.cols), rows: Math.max(1, term.rows) }).catch(() => {});
        id = facts.terminalId; live = !facts.endedAt; setCurrent(id);
        setRemoteInfo(facts.remote ?? null);
        activeTarget.current = targetFromRemote(facts.remote);
        // On Windows the console host draws the screen and repaints it when the size changes.
        if (facts.windowsPty) term.options.windowsPty = facts.windowsPty;
        setShell(shellName(facts.shell)); setCwd(facts.cwd ?? ''); setState(live ? { kind: 'live' } : { kind: 'ended', how: ending(facts) });
        term.focus();
        // Everything it printed that is still kept, then what it prints from now on.
        for (let after = 0; !stop.signal.aborted;) {
          let read;
          try { read = await call<{ data: string; nextOffset: number; dropped: number; more: boolean; terminal: TerminalFacts }>('console.terminal.read', { terminalId: id, after, waitMs: terminalViewLimits.waitMs }); }
          catch (error) {
            if (stop.signal.aborted) return;
            if (kindOf(error) === 'not_found') { live = false; setState({ kind: 'lost' }); return; }
            await pause(terminalViewLimits.retryMs); continue;
          }
          if (stop.signal.aborted) return;
          if (read.dropped && !after) term.write(`\x1b[2m${uiText("… {0} earlier bytes are no longer kept …", read.dropped.toLocaleString())}\x1b[0m\r\n`);
          if (read.data) term.write(decode(read.data));
          after = read.nextOffset;
          if (read.terminal.endedAt && !read.more && after >= read.terminal.bytes) { live = false; setState({ kind: 'ended', how: ending(read.terminal) }); return; }
        }
      } catch (error) { if (!stop.signal.aborted) setState({ kind: 'refused', why: said(error), others: [] }); }
    })();
    return () => { stop.abort(); clearTimeout(timer); clearTimeout(sized); unsubTheme(); observer.disconnect(); keys.dispose(); resized.dispose(); termRef.current = null; term.dispose(); };
  }, [client, projectId, round]);

  useEffect(() => {
    let alive = true;
    client.call('console.terminal.list', { projectId }).then(read => { if (alive) setListed(read.terminals); }, () => {});
    return () => { alive = false; };
  }, [client, projectId, cursor, current]);
  const here = listed.find(t => t.terminalId === current);
  const activeRemote = here?.remote ?? remoteInfo;
  const agentTyped = here?.typedBy && here.typedBy.by.startsWith('agent:') ? here.typedBy : null;
  // An Agent's own terminals are offered here; showing one, the person's own are offered back.
  const agentOwn = listed.filter(t => t.terminalId !== current && !t.endedAt && (t.by.startsWith('agent:') || !!here?.by.startsWith('agent:')));
  const again = () => { fresh.current = true; setState({ kind: 'starting' }); setRound(n => n + 1); };
  const openLocal = () => {
    activeTarget.current = { kind: 'local' };
    setRemoteInfo(null);
    onTarget?.({ kind: 'local' });
    again();
  };
  const restart = () => {
    const old = current;
    if (old && state.kind === 'live') {
      void client.call('console.terminal.close' as never, { projectId, terminalId: old } as never).then(again, again);
    } else again();
  };
  const attach = (other: string) => { fresh.current = false; wanted.current = other; saved.current(other); setState({ kind: 'starting' }); setRound(n => n + 1); };
  const close = (other: string) => void client.call('console.terminal.close' as never, { projectId, terminalId: other } as never).then(again, again);
  const toggleOptionAsMeta = () => {
    setOptionAsMeta(prev => {
      const next = !prev;
      try { localStorage.setItem(OPTION_AS_META_KEY, String(next)); } catch { /* ignore storage restrictions */ }
      if (termRef.current) termRef.current.options.macOptionIsMeta = next;
      return next;
    });
  };
  const displayFolder = activeRemote?.folder ?? (here?.cwd || cwd);
  const barControls = <>
    <span className="terminal-status" data-toolbar-lead="" data-remote={activeRemote ? 'true' : 'false'}>
      <span className={'status-dot' + (state.kind === 'live' ? ' live' : '')} aria-hidden="true" />
      <Icon name={activeRemote ? 'server' : 'monitor'} size={13} stroke={1.8} />
      <strong>
        {activeRemote
          ? (state.kind === 'starting' ? uiText("Connecting to {0}…", activeRemote.label) : activeRemote.label)
          : (state.kind === 'starting' ? uiText("Starting…") : shell || uiText("Shell"))}
      </strong>
      {activeRemote && <span className="terminal-host-badge" title={uiText("Connected to {0} via {1}", activeRemote.host, viaLabel(activeRemote.via))}>{viaLabel(activeRemote.via)}</span>}
      {displayFolder && <code title={displayFolder}>{activeRemote ? displayFolder : shortCwd(displayFolder)}</code>}
    </span>
    <span className="terminal-bar-actions">
      {platform === 'macos' && <button type="button" className={'terminal-opt-btn' + (optionAsMeta ? ' active' : '')} aria-pressed={optionAsMeta} onClick={toggleOptionAsMeta} title={optionAsMeta ? uiText("Option key sends Meta (click to restore native Option characters & IME shortcuts)") : uiText("Option key uses native characters (click to send Option as Meta)")}>Opt=Meta</button>}
      {onNewTerminal && <button type="button" className="terminal-new-btn" aria-label={uiText("New terminal")} onClick={onNewTerminal} title={uiText("Open another terminal tab")}><Icon name="plus" size={13} stroke={2} /><span>{uiText("New")}</span></button>}
      <button type="button" className="terminal-restart-btn" aria-label={activeRemote ? uiText("Reconnect") : uiText("Restart shell")} onClick={restart} title={activeRemote ? uiText("Close this remote connection and reconnect to {0}", activeRemote.label) : uiText("Close this shell and start a fresh one")}><Icon name="refresh" size={13} stroke={1.9} /><span>{activeRemote ? uiText("Reconnect") : uiText("Restart")}</span></button>
    </span>
  </>;
  return <div className="terminal-pane" data-state={state.kind} data-remote={activeRemote ? activeRemote.host : 'local'}>
    {state.kind !== 'refused' && (toolbar ? toolbar(barControls) : <div className="terminal-bar">{barControls}</div>)}
    {(agentTyped || agentOwn.length > 0 || here?.by.startsWith('agent:')) && <p className="terminal-who" role="status">
      {agentTyped && <span>{who?.(agentTyped.by) ?? uiText("An Agent")} {uiText("typed here at")} {clock(agentTyped.at)}</span>}
      {here?.by.startsWith('agent:') && <span>{who?.(here.by) ?? uiText("An Agent")}{uiText("'s terminal")}</span>}
      {agentOwn.map(other => <span key={other.terminalId}>{other.by.startsWith('agent:') ? uiText("{0} opened a terminal", who?.(other.by) ?? uiText("An Agent")) : uiText("Your terminal")}{other.remote ? ` (${other.remote.label})` : other.cwd ? (" " + uiText("in") + " ") + other.cwd : ''} <button className="text-button" onClick={() => attach(other.terminalId)}>{uiText("Show it here")}</button></span>)}
    </p>}
    <div className="terminal-screen" ref={box} aria-label={activeRemote ? uiText("Remote terminal, {0}", activeRemote.label) : shell ? uiText("Terminal, {0}", shell) : uiText("Terminal")} hidden={state.kind === 'refused'} />
    {state.kind === 'ended' && <p className="terminal-note" role="status">{state.how} <button className="text-button" onClick={again}>{activeRemote ? uiText("Reconnect") : uiText("Start a new shell")}</button></p>}
    {state.kind === 'lost' && <p className="terminal-note" role="status">{uiText("This terminal was closed, or Rho was started again since.")} <button className="text-button" onClick={again}>{activeRemote ? uiText("Reconnect") : uiText("Start a new shell")}</button></p>}
    {state.kind === 'refused' && <div className="terminal-refused" role="alert">
      <p>{state.why}</p>
      {state.others.length > 0 && <ul>{state.others.map(other => <li key={other.terminalId}>
        <span>{other.remote ? `${other.remote.label} (${viaLabel(other.remote.via)})` : `${shellName(other.shell)}${other.cwd ? (" " + uiText("in") + " ") + other.cwd : ''}`} · {other.endedAt ? uiText("ended") : uiText("open")}</span>
        <button className="text-button" onClick={() => attach(other.terminalId)}>{uiText("Show it here")}</button>
        <button className="text-button" onClick={() => close(other.terminalId)}>{uiText("Close it")}</button>
      </li>)}</ul>}
      <p><button className="text-button" onClick={again}>{uiText("Try again")}</button>{activeRemote && <button className="text-button" onClick={openLocal}>{uiText("Open local shell")}</button>}{onCommands && <button className="text-button" onClick={onCommands}>{uiText("Show the commands instead")}</button>}</p>
    </div>}
  </div>;
}
