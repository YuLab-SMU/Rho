import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { BrowserClient, type BrowserConnection, type ProjectSummary, type WorkspaceSnapshot } from '../src/browser.js';
import type { FigureAsk } from '@rho-workspace/plugin-figures/ui';
import { type AgentTab, storedAgentTab } from './agent-tab.js';
import { defaultWorkspace, draftAgentWorkspace, processConversation, type FilePlacement } from './canvas.js';
import { getLanguage } from './i18n/index.js';
import type { LayoutGalleryTab } from './layout-gallery.js';
import type { Section } from './project.js';
import { accessEnded, localConnection, sessionKey, type Phase, type ReadFailure } from './shell-address.js';
import type { PanelDraft } from './studio-panel.js';
import type { TextRequest } from './table-text.js';

export function useShellConnection(initialLink: BrowserConnection | null, linkNotice: string | undefined, current: RefObject<ProjectSummary | null>) {
  // The narrowed link this tab uses, if any. Without one the tab is simply the local person.
  const [link, setLink] = useState(initialLink);
  const connection = link ?? localConnection;
  const client = useMemo(() => new BrowserClient(connection), [link]);
  // A link that could not be used is said once, without taking this machine's access away.
  // Project-scoped notices bind to the project that triggered them so switching projects never leaks errors.
  const [noticeEntry, setNoticeEntry] = useState<{ projectId: string | null; text: string; action?: { label: string; run: () => void } } | null>(() =>
    linkNotice ? { projectId: null, text: linkNotice } : null,
  );
  const setNotice = (next: string | ((prev: string) => string), scope: 'project' | 'global' | string = 'project', action?: { label: string; run: () => void }) => {
    setNoticeEntry(prev => {
      const value = typeof next === 'function' ? next(prev?.text ?? '') : next;
      if (!value) return null;
      const projectId = scope === 'global' ? null : scope === 'project' ? (current.current?.id ?? null) : scope;
      return { projectId, text: value, action };
    });
  };
  const clearProjectNotice = () => setNoticeEntry(n => n?.projectId === null ? n : null);
  const [reconnect, setReconnect] = useState(0), [confirming, setConfirming] = useState(false);
  const confirmReturn = useRef<HTMLElement | null>(null);
  const [phase, setPhase] = useState<Phase>('connecting');
  const [readAt, setReadAt] = useState<Date | null>(null), [offlineAt, setOfflineAt] = useState<Date | null>(null);
  const [error, setError] = useState<ReadFailure>(null), [projectLoadError, setProjectLoadError] = useState<ReadFailure>(null);
  function live() { setPhase('live'); setReadAt(new Date()); setOfflineAt(null); }
  function lost(e: unknown) {
    // A subscription can outlive the language chosen when it started.
    if (accessEnded(e)) { useLocalAccess(getLanguage().t.linkInvalid); return; }
    setPhase('offline'); setOfflineAt(at => at ?? new Date()); setError({ cause: e });
  }
  function reread() { setError(null); setReconnect(v => v + 1); }
  // Restarting a local service never fires the browser's online event. After the
  // stream retries, reopen observation only. Keep the last snapshot and tab grant.
  const readRetries = useRef(0);
  useEffect(() => {
    if (phase === 'live') readRetries.current = 0;
    if (phase !== 'offline') return;
    const delay = [1000, 2000, 4000, 8000, 15000][readRetries.current];
    const timer = navigator.onLine && delay !== undefined ? window.setTimeout(() => {
      readRetries.current++;
      reread();
    }, delay) : undefined;
    window.addEventListener('online', reread, { once: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', reread);
    };
  }, [phase, reconnect, client]);
  function useLocalAccess(message = '') {
    sessionStorage.removeItem(sessionKey); confirmReturn.current = null;
    setLink(null); setNotice(message, 'global'); setConfirming(false); setError(null); setReconnect(v => v + 1);
  }
  return {
    link, connection, client, noticeEntry, setNotice, clearProjectNotice, reconnect, confirming,
    setConfirming, confirmReturn, phase, setPhase, readAt, offlineAt, setOfflineAt, error, setError,
    projectLoadError, setProjectLoadError, live, lost, reread, useLocalAccess,
  };
}

export function useProjectPanels(projectId?: string) {
  // The panel beside the work holds one thing at a time: Agent conversation, project notes,
  // or contextual review notes. Opening one puts the other away; closing never loses work.
  const [side, setSide] = useState<'agent' | 'notes' | 'review' | null>(null);
  const agentOpen = side === 'agent', notesOpen = side === 'notes', reviewOpen = side === 'review';
  const setAgentOpen = (next: boolean | ((open: boolean) => boolean)) => setSide(now => (typeof next === 'function' ? next(now === 'agent') : next) ? 'agent' : now === 'agent' ? null : now);
  const showNotes = (open: boolean) => setSide(now => open ? 'notes' : now === 'notes' ? null : now);
  const showReview = (open: boolean) => setSide(now => open ? 'review' : now === 'review' ? null : now);
  const [tableText, setTableText] = useState<(TextRequest & { projectId: string }) | null>(null);
  const [panelDraft, setPanelDraft] = useState<PanelDraft | null>(null);
  // Marks the person selected in a figure go with the next message.
  const [figureAsk, setFigureAsk] = useState<FigureAsk | null>(null);
  const [agentQuestion, setAgentQuestion] = useState<{ projectId: string; message: string } | null>(null);
  useEffect(() => { setFigureAsk(null); setPanelDraft(null); setTableText(null); setAgentQuestion(null); }, [projectId]);
  const [selectedConversation, setSelectedConversation] = useState<string | null>(null);
  // The conversation the Agent panel shows, which the sidebar marks among the tasks; and which of
  // the Agent page's two lists shows, each of which has a row of its own in the sidebar.
  const [panelConversation, setPanelConversation] = useState<string | null>(null);
  const [agentTab, setAgentTab] = useState<AgentTab>(storedAgentTab);
  // An open workspace can contribute recorded activity to the optional inspector.
  const [agentSlot, setAgentSlot] = useState<HTMLElement | null>(null);
  const [context, setContext] = useState(false), [navigation, setNavigation] = useState(true);
  const [feedbackContext, setFeedbackContext] = useState(false);
  const [contextSlot, setContextSlot] = useState<HTMLDivElement | null>(null);
  const agentTrigger = useRef<HTMLButtonElement>(null), notesTrigger = useRef<HTMLButtonElement>(null), reviewTrigger = useRef<HTMLButtonElement>(null);
  // Closing the Agent panel returns focus to the button that shows it, at the end of the tabs' bar.
  const agentReturn = () => agentTrigger.current?.focus();
  return {
    side, setSide, agentOpen, notesOpen, reviewOpen, setAgentOpen, showNotes, showReview, tableText,
    setTableText, panelDraft, setPanelDraft, figureAsk, setFigureAsk, agentQuestion, setAgentQuestion,
    selectedConversation, setSelectedConversation, panelConversation, setPanelConversation, agentTab,
    setAgentTab, agentSlot, setAgentSlot, context, setContext, navigation, setNavigation,
    feedbackContext, setFeedbackContext, contextSlot, setContextSlot, agentTrigger, notesTrigger,
    reviewTrigger, agentReturn,
  };
}

export function useStudioPlayback(snapshot: WorkspaceSnapshot | null, screen: string) {
  const [compositionId, setCompositionId] = useState(''), [openView, setOpenView] = useState<string | FilePlacement>(''), [openFollowed, setOpenFollowed] = useState(false), [overview, setOverview] = useState(false), [section, setSection] = useState<Section>('overview');
  // Following: what the Agent reads and changes opens in the workspace the person shares with
  // it and is brought forward there. It starts when the person sends a message here or asks to
  // follow, and stops when they go somewhere else themselves. The Graph follows the same turn.
  const [following, setFollowing] = useState(false);
  const [consoleTurn, setConsoleTurn] = useState<string | null>(null);
  const followTarget = useRef(defaultWorkspace);
  // A conversation's Studio replays its work from one moment, which its conversation in the Agent
  // panel shows too; null is now. A moment is shown to the second, so it holds all of that second:
  // a write and the version kept from it land together. The steps of the work sit in the Studio bar.
  const [replay, setReplay] = useState<{ at: number | null; playing: boolean; speed: number }>({ at: null, playing: false, speed: 1 });
  const seekStudio = useCallback((at: number | null) => setReplay(r => ({ ...r, at: at === null ? null : Math.floor(at / 1000) * 1000 + 999 })), []);
  const stopFollowing = useCallback(() => setFollowing(false), []);
  const [replayTimeline, setReplayTimeline] = useState(false);
  const pendingReplayAt = useRef<{ process: string; at: number } | null>(null);
  // The workspace followed into may be asked for before its first view exists; Studio then shows it empty.
  const composition = overview || compositionId === draftAgentWorkspace ? undefined : snapshot?.compositions.find(c => c.compositionId === compositionId) ?? (compositionId === followTarget.current || compositionId === defaultWorkspace || processConversation(compositionId) ? undefined : snapshot?.compositions.find(c => !processConversation(c.compositionId)));
  const studioOpen = screen === 'project' && !overview;
  const isNewAgentWorkspace = studioOpen && compositionId === draftAgentWorkspace;
  const shownId = composition?.compositionId ?? compositionId, shownProcess = studioOpen ? processConversation(shownId) : null;
  // Another Studio starts at now unless an explicit replayAt hash parameter targeted it.
  useEffect(() => {
    const pending = pendingReplayAt.current;
    if (pending && shownProcess === pending.process) {
      pendingReplayAt.current = null;
      setReplay(r => ({ ...r, at: pending.at, playing: false }));
      return;
    }
    setReplay(r => ({ ...r, at: null, playing: false }));
  }, [shownProcess]);
  const toggleReplay = useCallback(() => {
    const hide = replayTimeline || replay.at !== null || replay.playing;
    if (hide) setReplay(r => ({ ...r, at: null, playing: false }));
    setReplayTimeline(!hide);
  }, [replayTimeline, replay.at, replay.playing]);
  return {
    compositionId, setCompositionId, openView, setOpenView, openFollowed, setOpenFollowed, overview,
    setOverview, section, setSection, following, setFollowing, consoleTurn, setConsoleTurn, followTarget,
    replay, setReplay, seekStudio, stopFollowing, replayTimeline, setReplayTimeline, pendingReplayAt,
    composition, studioOpen, isNewAgentWorkspace, shownId, shownProcess, toggleReplay,
  };
}

export function useShellChrome(projectId?: string) {
  const appContentRef = useRef<HTMLDivElement>(null);
  const [appContentWidth, setAppContentWidth] = useState(0);
  useEffect(() => {
    const el = appContentRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let published = 0;
    const measure = () => {
      const next = Math.round(el.clientWidth);
      if (next === published) return;
      published = next;
      setAppContentWidth(next);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 767px)').matches);
  const topbarOpenBtnRef = useRef<HTMLButtonElement>(null);
  const toolsBtnRef = useRef<HTMLButtonElement>(null);
  const [topbarMenuOpen, setTopbarMenuOpen] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [layoutGallery, setLayoutGallery] = useState<{ open: boolean; tab: LayoutGalleryTab }>({ open: false, tab: 'library' });
  useEffect(() => {
    setToolsMenuOpen(false);
    setTopbarMenuOpen(false);
  }, [projectId]);
  return {
    appContentRef, appContentWidth, narrow, setNarrow, topbarOpenBtnRef, toolsBtnRef, topbarMenuOpen,
    setTopbarMenuOpen, toolsMenuOpen, setToolsMenuOpen, layoutGallery, setLayoutGallery,
  };
}
