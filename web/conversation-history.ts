import { answerStep, replyText } from '../src/conversation-presentation.js';
import { uiLocale, uiText } from './i18n/messages.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { turnAt } from '../src/replay.js';
import { externalTurnAt } from '../src/external-work.js';
import type { SessionTurn } from './external-conversations.js';
import { formatConversationMarkdown, type TurnRailEntry } from './conversation-tools.js';

type Read = RhoOutput<'conversation.read'>;
type Turn = Read['turns'][number];
export const clock = (iso: string) => new Date(iso).toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const foldFind = (s: string) => s.toLowerCase().replace(/[‘’‚‛′]/g, "'").replace(/[“”„‟″]/g, '"');
// The panel follows new activity only while the person is at its end. Scrolling up to read
// keeps that position; new lines wait behind an explicit way back to the latest.
function scrollParent(node: HTMLElement | null) {
  for (let next = node?.parentElement; next; next = next.parentElement) {
    const style = getComputedStyle(next);
    if (/(auto|scroll)/.test(style.overflowY)) return next;
  }
  return document.scrollingElement as HTMLElement | null;
}

function mergeTurns(read: Read | null, outside: SessionTurn[] | undefined, sessionOpen: boolean, replayAt: number | null) {
  const turns = replayAt === null ? read?.turns : read?.turns.flatMap(turn => { const then = turnAt(turn, replayAt); return then ? [then] : []; });
  // Messages of the session that Rho did not send: before Rho continued it, or from another window
  // between and after Rho's own, in the order they were sent.
  // Each of Rho's messages is the session's turn with the same words, sent after it.
  const covered = new Set<string>();
  for (const r of read?.turns ?? []) {
    const words = r.text.trim(), from = Date.parse(r.sentAt) - 5000;
    const match = outside?.find(t => !covered.has(t.id) && Date.parse(t.at) >= from && (t.prompt.trim() === words || t.prompt.includes(words)));
    if (match) covered.add(match.id);
  }
  const firstShown = read && read.first > 0 ? Date.parse(read.turns[0]?.sentAt ?? '') : -Infinity;
  const others = outside ? outside.filter(t => sessionOpen || (!covered.has(t.id) && Date.parse(t.at) > firstShown)).flatMap(t => { const shown = externalTurnAt(t, replayAt); return shown ? [shown] : []; }) : [];
  const items: Array<{ at: number; rho?: Turn; outside?: SessionTurn }> = [...(turns ?? []).map(t => ({ at: Date.parse(t.sentAt), rho: t })), ...others.map(t => ({ at: Date.parse(t.at), outside: t }))].sort((a, b) => a.at - b.at);
  return { items, turns };
}

export function useConversationHistory(openId: string | null, read: Read | null, outside: SessionTurn[] | undefined,
  replayAt: number | null, title: string, agentName: string) {
  const sectionRef = useRef<HTMLElement>(null);
  const turnsRef = useRef<HTMLOListElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true), [unseen, setUnseen] = useState(false), [scrolled, setScrolled] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findCursor, setFindCursor] = useState(0);
  const [visibleTurnIdx, setVisibleTurnIdx] = useState(0);
  const [jumpHitIdx, setJumpHitIdx] = useState<number | null>(null);
  useEffect(() => {
    setFindOpen(false);
    setFindQuery('');
    setFindCursor(0);
    setJumpHitIdx(null);
  }, [openId]);

  // Follow only while the person is at the end of the panel. A scroll away keeps what they
  // are reading in place; unseen activity waits behind the composer's way back.
  useEffect(() => {
    const parent = scrollParent(end.current);
    if (!parent) return;
    const onScroll = () => {
      const near = parent.scrollHeight - parent.scrollTop - parent.clientHeight <= 64;
      setFollowing(near);
      setScrolled(parent.scrollTop > 10);
      if (near) setUnseen(false);
      // Track the turn currently in view for the right-edge outline rail.
      const listEl = turnsRef.current;
      if (listEl) {
        const parentRect = parent.getBoundingClientRect();
        const anchorY = parentRect.top + Math.min(180, parentRect.height * 0.28);
        const turnNodes = listEl.querySelectorAll<HTMLElement>('[data-turn-idx]');
        let chosenIdx = near ? Math.max(0, turnNodes.length - 1) : 0;
        if (!near) {
          for (const node of turnNodes) {
            const r = node.getBoundingClientRect();
            const idx = Number(node.dataset.turnIdx);
            if (r.top <= anchorY) chosenIdx = idx;
            else break;
          }
        }
        setVisibleTurnIdx(chosenIdx);
      }
    };
    onScroll();
    parent.addEventListener('scroll', onScroll, { passive: true });
    return () => parent.removeEventListener('scroll', onScroll);
  }, [openId]);
  const seen = useRef('');
  useLayoutEffect(() => {
    const version = [read?.conversation.version, read?.turns.at(-1)?.steps.length, read?.turns.at(-1)?.steps.at(-1)?.text?.length].join('/');
    const parent = scrollParent(end.current);
    // A replay keeps its moment in view.
    if (following || replayAt !== null) {
      if (parent) parent.scrollTop = parent.scrollHeight; else end.current?.scrollIntoView({ block: 'end' });
      seen.current = version; setUnseen(false);
    } else if (seen.current !== version) setUnseen(true);
  }, [read, openId, following, replayAt]);

  const { items, turns } = useMemo(() => mergeTurns(read, outside, !!openId?.startsWith('x-'), replayAt),
    [read, outside, openId, replayAt]);
  // Turn outline rail entries + in-conversation Find matches + Markdown export source.
  const turnSummaries = useMemo(() => items.map((entry, idx) => {
    if (entry.outside) {
      const t = entry.outside;
      const workHaystack = [
        ...t.messages.map(m => m.text),
        ...t.tools.map(tl => [tl.name, tl.detail, tl.output].filter(Boolean).join(' ')),
      ].join('\n');
      return {
        key: 'o-' + t.id,
        index: idx,
        prompt: t.prompt,
        answer: t.reply ?? '',
        workText: workHaystack,
        hasWork: t.tools.length > 0 || t.messages.length > 0,
        toolCount: t.tools.length,
        timeLabel: clock(t.at),
        length: t.prompt.length + (t.reply?.length ?? 0),
      };
    }
    const t = entry.rho!;
    const selected = answerStep(t);
    const textSteps = t.steps.filter(s => s.kind === 'text' && s !== selected).map(s => s.text ?? '');
    const answerText = replyText(t, uiText("Partial reply")) || (t.answerStatus === 'missing' ? uiText("Reply missing") : '');
    const toolSteps = t.steps.filter(s => s.kind === 'tool');
    const workHaystack = [
      ...textSteps,
      ...toolSteps.map(s => [s.tool, s.detail, s.operation, s.output?.text].filter(Boolean).join(' ')),
    ].join('\n');
    return {
      key: t.id,
      index: idx,
      prompt: t.text,
      answer: answerText,
      workText: workHaystack,
      hasWork: toolSteps.length > 0 || textSteps.length > 0 || (t.permissions?.length ?? 0) > 0,
      toolCount: toolSteps.length,
      timeLabel: clock(t.sentAt),
      length: t.text.length + answerText.length,
    };
  }), [items, uiLocale()]);

  const turnRailEntries: TurnRailEntry[] = useMemo(() => turnSummaries.map(s => ({
    key: s.key,
    index: s.index,
    prompt: s.prompt.replace(/\s+/g, ' ').slice(0, 120),
    answer: s.answer.replace(/[#`*_\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140),
    timeLabel: s.timeLabel,
    toolCount: s.toolCount,
    length: s.length,
  })), [turnSummaries]);

  const { findMatches, findWorkMatchKeys } = useMemo(() => {
    const q = foldFind(findQuery.trim());
    if (!findOpen || !q) return { findMatches: [] as number[], findWorkMatchKeys: new Set<string>() };
    const matched: number[] = [];
    const workKeys = new Set<string>();
    for (const s of turnSummaries) {
      const inMain = foldFind(s.prompt).includes(q) || foldFind(s.answer).includes(q);
      const inWork = foldFind(s.workText).includes(q);
      if (inMain || inWork) {
        matched.push(s.index);
        if (inWork && !inMain) workKeys.add(s.key);
      }
    }
    return { findMatches: matched, findWorkMatchKeys: workKeys };
  }, [findOpen, findQuery, turnSummaries]);

  const safeFindCursor = findMatches.length ? ((findCursor % findMatches.length) + findMatches.length) % findMatches.length : 0;
  const activeFindTurnIdx = findMatches.length ? findMatches[safeFindCursor]! : null;
  const findMatchSet = useMemo(() => new Set(findMatches), [findMatches]);
  const hasAnyWork = useMemo(() => turnSummaries.some(s => s.hasWork), [turnSummaries]);

  function jumpToTurn(idx: number) {
    setFollowing(false);
    const el = turnsRef.current?.querySelector<HTMLElement>(`[data-turn-idx="${idx}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setVisibleTurnIdx(idx);
      setJumpHitIdx(idx);
      setTimeout(() => setJumpHitIdx(cur => cur === idx ? null : cur), 850);
    }
  }
  useEffect(() => {
    if (activeFindTurnIdx === null) return;
    const el = turnsRef.current?.querySelector<HTMLElement>(`[data-turn-idx="${activeFindTurnIdx}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [activeFindTurnIdx, safeFindCursor]);

  // Keep browser Find outside the focused panel.
  useEffect(() => {
    if (!openId) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        const active = document.activeElement;
        if (active && sectionRef.current?.contains(active)) {
          e.preventDefault();
          setFindOpen(true);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openId]);

  function copyConversationMd() {
    const md = formatConversationMarkdown(title, agentName, turnSummaries);
    void navigator.clipboard?.writeText(md).catch(() => {});
  }
  function exportConversationMd() {
    const md = formatConversationMarkdown(title, agentName, turnSummaries);
    const slug = (title || 'conversation').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5_-]+/gi, '-').replace(/^-|-$/g, '').slice(0, 60) || 'conversation';
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return {
    items, turns, sectionRef, turnsRef, end, scrolled, following, unseen,
    followLatest() { setFollowing(true); setUnseen(false); },
    hasAnyWork, turnRailEntries, visibleTurnIdx, jumpToTurn,
    copyConversationMd, exportConversationMd, findOpen, setFindOpen,
    highlights(index: number, key: string) {
      const active = activeFindTurnIdx === index;
      return {
        isFindMatch: findMatchSet.has(index), isFindActive: active, isJumpHit: jumpHitIdx === index,
        forceWorkOpen: active && findWorkMatchKeys.has(key),
      };
    },
    find: {
      open: Boolean(openId && findOpen), query: findQuery, matchCount: findMatches.length, activeMatch: safeFindCursor,
      onQuery(q: string) { setFindQuery(q); setFindCursor(0); },
      onStep(delta: number) { setFindCursor(c => c + delta); },
      onClose() { setFindOpen(false); setFindQuery(''); },
    },
  };
}
