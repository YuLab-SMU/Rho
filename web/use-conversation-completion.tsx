import { useEffect, useMemo, useState, type KeyboardEvent, type RefObject } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import type { LiveValues } from '@rho-workspace/plugin-kernel/ui-light';
import type { ProjectFile } from './sources.js';
import type { ConversationDraft } from './use-conversation-draft.js';
import { uiText } from './i18n/messages.js';
import { applyComposerInsert, detectComposerTrigger, formatSkillToken, type TargetAgentFamily, type ComposerSuggestion, type ComposerTrigger } from './composer-autocomplete.js';
import { ComposerSkillPopover, useComposerSuggestions, useLocalAgentSkills } from './composer-skills.js';
import { buildContextRefCandidates, ContextRefPopover, detectAtTrigger, stripAtTrigger, type AtTrigger, type ContextRefItem, type RemotePlaceRef, type ConversationRefSource } from './composer-refs.js';

export interface CompletionSources {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  files?: readonly ProjectFile[];
  values?: LiveValues | null;
  remotePlaces?: readonly RemotePlaceRef[];
  listed: readonly ConversationRefSource[];
  openId: string | null;
  targetAgent: TargetAgentFamily;
  activeAgentDisplay: string;
  selectedId?: string | null;
  question?: { message: string } | null;
  onInsertedQuestion?: () => void;
  insertSkill?: { name: string; seq: number } | null;
  onInsertedSkill?: () => void;
  setProblem: (problem: string) => void;
}

function triggerKeyDown<T>(event: KeyboardEvent<HTMLTextAreaElement>, items: readonly T[], index: number,
  move: (step: (current: number) => number) => void, select: (item: T) => void, dismiss: () => void) {
  const enter = event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;
  const item = items[index];
  if (items.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    const step = event.key === 'ArrowDown' ? 1 : -1;
    move(current => (current + step + items.length) % items.length);
  } else if ((event.key === 'Tab' || enter) && item) {
    select(item);
  } else if (event.key === 'Escape') {
    event.stopPropagation();
    dismiss();
  } else return false;
  event.preventDefault();
  return true;
}

export function useConversationCompletion(composer: Pick<ConversationDraft,
  'input' | 'draft' | 'edit' | 'waiting' | 'refs' | 'setRefs' | 'scope'>, sources: CompletionSources,
  read: RhoOutput<'conversation.read'> | null, blocked: boolean, composerBoxRef: RefObject<HTMLDivElement | null>) {
  const { input, draft, edit, waiting, refs, setRefs } = composer;
  const { client, snapshot, files, values, remotePlaces, listed, openId, targetAgent, activeAgentDisplay,
    question, onInsertedQuestion, selectedId, insertSkill, onInsertedSkill, setProblem } = sources;
  const text = waiting ? waiting.text : draft;
  const localSkills = useLocalAgentSkills(client, snapshot, true);
  const [caret, setCaret] = useState(0);
  const [picker, setPicker] = useState<'skills' | 'references' | null>(null);
  const [pickerQuery, setPickerQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const pickerOpen = picker === 'skills', refPickerOpen = picker === 'references';

  function closePickers() {
    setPicker(null);
    setPickerQuery('');
  }
  useEffect(() => {
    closePickers();
    setCaret(0);
    setDismissed(null);
  }, [composer.scope]);

  const rawTrigger: ComposerTrigger | null = !waiting && !blocked && !pickerOpen && !refPickerOpen ? detectComposerTrigger(text, caret) : null;
  const triggerKey = rawTrigger ? `${rawTrigger.from}:${rawTrigger.sigil}:${rawTrigger.query}` : null;
  const activeTrigger = rawTrigger && dismissed !== triggerKey ? rawTrigger : null;
  const acMode: 'trigger' | 'picker' | null = pickerOpen ? 'picker' : activeTrigger ? 'trigger' : null;
  const { items: acItems, total: acTotal } = useComposerSuggestions({
    targetAgent,
    observedCommands: read?.observation?.commands?.items,
    localSkills: localSkills.list?.skills,
    snapshot,
    query: acMode === 'picker' ? pickerQuery : (activeTrigger?.query ?? ''),
    sigil: acMode === 'trigger' ? activeTrigger?.sigil ?? null : null,
  });
  const acOpen = Boolean(acMode && (acMode === 'picker' || acItems.length > 0 || localSkills.loading));
  const safeActiveIndex = acItems.length ? Math.min(highlight, acItems.length - 1) : 0;

  // An open skills menu takes precedence over a typed reference.
  const rawAtTrigger: AtTrigger | null = !waiting && !blocked && !acOpen && !refPickerOpen ? detectAtTrigger(text, caret) : null;
  const atKey = rawAtTrigger ? `${rawAtTrigger.from}:@:${rawAtTrigger.query}` : null;
  const activeAtTrigger = rawAtTrigger && dismissed !== atKey ? rawAtTrigger : null;
  const atMode: 'trigger' | 'picker' | null = refPickerOpen ? 'picker' : activeAtTrigger ? 'trigger' : null;
  const refCandidates = useMemo(() => (atMode ? buildContextRefCandidates({
    files,
    values,
    remotePlaces,
    conversations: listed,
    currentConversationId: openId,
    query: atMode === 'picker' ? pickerQuery : (activeAtTrigger?.query ?? ''),
  }) : []), [atMode, files, values, remotePlaces, listed, openId, pickerQuery, activeAtTrigger?.query]);
  const atOpen = Boolean(atMode && (atMode === 'picker' || refCandidates.length > 0));
  const safeRefIndex = refCandidates.length ? Math.min(highlight, refCandidates.length - 1) : 0;
  const selectedRefIds = useMemo(() => new Set(refs.map(r => r.id)), [refs]);

  useEffect(() => { setHighlight(0); }, [triggerKey, atKey, pickerQuery, picker]);
  useEffect(() => { if (!triggerKey && !atKey) setDismissed(null); }, [triggerKey, atKey]);

  function selectContextRef(item: ContextRefItem) {
    setRefs(prev => prev.some(r => r.id === item.id) ? prev : [...prev, item]);
    if (atMode === 'trigger' && activeAtTrigger) {
      const stripped = stripAtTrigger(text, activeAtTrigger);
      edit(stripped.nextValue);
      setCaret(stripped.nextCaret);
      requestAnimationFrame(() => {
        input.current?.focus({ preventScroll: true });
        input.current?.setSelectionRange(stripped.nextCaret, stripped.nextCaret);
      });
    } else {
      requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
    }
    closePickers();
    setDismissed(null);
  }
  useEffect(() => {
    if (!question || selectedId) return;
    if (waiting || blocked) {
      setProblem(uiText("This conversation cannot accept a draft right now. Open a new conversation and ask again."));
      onInsertedQuestion?.();
      return;
    }
    // Keep existing text intact and let a second click return to the same question.
    const start = draft.indexOf(question.message);
    const prefix = draft ? draft + '\n\n' : '';
    const pos = start < 0 ? prefix.length : start;
    if (start < 0) edit(prefix + question.message);
    setCaret(pos);
    closePickers();
    onInsertedQuestion?.();
    requestAnimationFrame(() => {
      const box = input.current;
      if (!box) return;
      box.focus();
      box.scrollTop = 0;
      box.setSelectionRange(pos, pos);
    });
  }, [question, selectedId]);
  useEffect(() => {
    if (!insertSkill?.name) return;
    const token = formatSkillToken(insertSkill.name, targetAgent, 'skill');
    if (!token) return;
    const box = input.current;
    const pos = box ? (box.selectionStart ?? draft.length) : draft.length;
    insert(applyComposerInsert(draft, pos, token, null));
    onInsertedSkill?.();
  }, [insertSkill?.seq]);

  function selectSuggestion(item: ComposerSuggestion) {
    const pos = input.current?.selectionStart ?? caret;
    insert(applyComposerInsert(text, pos, item.insertText, acMode === 'trigger' ? activeTrigger : null));
  }

  function insert({ nextValue, nextCaret }: ReturnType<typeof applyComposerInsert>) {
    edit(nextValue);
    setCaret(nextCaret);
    closePickers();
    setDismissed(null);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(nextCaret, nextCaret);
    });
  }

  const totalAvailableSkills = (localSkills.list?.skills.length ?? 0) + (read?.observation?.commands?.items.filter(c => c.kind === 'skill').length ?? 0);

  function keyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (acOpen && acMode === 'trigger') return triggerKeyDown(e, acItems, safeActiveIndex,
      setHighlight, selectSuggestion, () => setDismissed(triggerKey));
    if (atOpen && atMode === 'trigger') return triggerKeyDown(e, refCandidates, safeRefIndex,
      setHighlight, selectContextRef, () => setDismissed(atKey));
    return false;
  }
  function toggle(next: 'skills' | 'references') {
    setPicker(current => current === next ? null : next);
    setPickerQuery('');
    setDismissed(null);
  }
  function dismiss(key: string | null, refocus: boolean) {
    closePickers();
    setDismissed(key);
    if (refocus) input.current?.focus({ preventScroll: true });
  }

  const popovers = <>
    <ComposerSkillPopover
      open={acOpen}
      anchor={composerBoxRef.current}
      mode={acMode ?? 'trigger'}
      targetAgent={targetAgent}
      agentLabel={activeAgentDisplay}
      items={acItems}
      total={acTotal}
      activeIndex={safeActiveIndex}
      search={pickerQuery}
      loading={localSkills.loading}
      onSearch={setPickerQuery}
      onHover={setHighlight}
      onSelect={selectSuggestion}
      onClose={refocus => dismiss(triggerKey, refocus)}
    />
    <ContextRefPopover
      open={atOpen}
      anchor={composerBoxRef.current}
      mode={atMode ?? 'trigger'}
      items={refCandidates}
      activeIndex={safeRefIndex}
      search={pickerQuery}
      selectedIds={selectedRefIds}
      onSearch={setPickerQuery}
      onHover={setHighlight}
      onSelect={selectContextRef}
      onClose={refocus => dismiss(atKey, refocus)}
    />
  </>;
  return {
    popovers, keyDown, setCaret, active: acOpen || atOpen, closePickers,
    toggleReferences: () => toggle('references'), toggleSkills: () => toggle('skills'),
    refPickerOpen, pickerOpen, skillsAllowed: localSkills.allowed, totalAvailableSkills,
  };
}

export type ConversationCompletion = ReturnType<typeof useConversationCompletion>;
