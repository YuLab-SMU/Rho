import { uiText } from './i18n/messages.js';
import { createContext, useContext, useEffect, useMemo, useRef, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import type { PanelSelection } from '../src/ui-context.js';
import { ShellContext } from './shell-services.js';
import type { PanelSelectionBridge, ReadingStateCache, ReadingStateKey } from './entries/selection.js';

export const isStudioPanel = (path: string) => /\.rho\.html$/i.test(path);
export interface PanelDraft {
  projectId: string;
  conversationId: string;
  source: symbol;
  selection?: PanelSelection;
  problem?: string;
}
export const PanelContext = createContext<Dispatch<SetStateAction<PanelDraft | null>> | null>(null);

// The selection must fit a single message. Never turn a large selection
// into a smaller one that the person didn't ask for.
export function panelData(path: string, data: unknown): Pick<PanelDraft, 'selection' | 'problem'> | null {
  const { items, filter } = (data ?? {}) as { items?: unknown; filter?: unknown };
  if (Array.isArray(items) && !items.length) return null;
  if (!Array.isArray(items) || items.length > 64 || items.some(value => typeof value !== 'string' || !value.trim() || value.length > 320)
      || (filter !== undefined && (typeof filter !== 'string' || filter.length > 240)) || path.length > 1024) {
    return { problem: uiText("Cannot attach these items. Select up to 64 short labels or remove the selection.") };
  }
  const selection: PanelSelection = { path, items, ...(filter ? { filter: filter as string } : {}) };
  if (new TextEncoder().encode(JSON.stringify(selection)).byteLength > 8192) {
    return { problem: uiText("Selection exceeds 8 KiB. Select fewer items or remove the selection.") };
  }
  return { selection };
}

// Only an interactive output in the current conversation gets the selection
// bridge. The host supplies the file and conversation, never the frame.
// Reading state recovery is strictly read-only: never simulates clicks,
// auto-attaches selections or touches the person's chat draft.
export function StudioPanel({ projectId, conversationId, path, viewId, docVersion = '', sourceVersion = '', enabled = true, readingState, selectionBridge, children }: {
  projectId: string; conversationId: string; path: string;
  viewId?: string; docVersion?: string | number; sourceVersion?: string | number;
  enabled?: boolean; readingState?: ReadingStateCache; selectionBridge?: PanelSelectionBridge; children: ReactNode;
}) {
  const setDraft = useContext(PanelContext), shell = useContext(ShellContext);
  const seqRef = useRef(0), activeGenRef = useRef(0);
  const stateKeyRef = useRef<ReadingStateKey>({ projectId, viewId: viewId ?? path, docVersion, sourceVersion });
  stateKeyRef.current = { projectId, viewId: viewId ?? path, docVersion, sourceVersion };
  const readingRef = useRef(readingState);
  readingRef.current = readingState;

  const { services, session } = useMemo(() => {
    if (!shell) return { services: shell, session: null };
    const readingPosition = shell.readingPosition
      ? (key: string, top?: number) => {
          const cache = readingRef.current, stateKey = stateKeyRef.current;
          if (top !== undefined && Number.isFinite(top) && top >= 0) {
            cache?.set(stateKey, { scrollTop: top });
            return shell.readingPosition!(key, top);
          }
          return cache?.get(stateKey)?.scrollTop ?? shell.readingPosition!(key);
        }
      : undefined;
    if (!enabled || !shell.pageFrame || !setDraft) {
      const { panelSelection: _dropped, ...rest } = shell;
      return { services: readingPosition ? { ...rest, readingPosition } : rest, session: null };
    }
    const nextSession = selectionBridge ? selectionBridge.create(path) : { generation: ++seqRef.current, source: Symbol(path) };
    if (selectionBridge) selectionBridge.activate(nextSession);
    else activeGenRef.current = nextSession.generation;
    return {
      session: nextSession,
      services: {
        ...shell,
        ...(readingPosition ? { readingPosition } : {}),
        panelSelection(value: unknown) {
          const current = selectionBridge ? selectionBridge.isCurrent(nextSession.generation) : activeGenRef.current === nextSession.generation;
          if (!current) return;
          const data = panelData(path, value);
          if (data) setDraft({ projectId, conversationId, source: nextSession.source, ...data });
          else setDraft(draft => draft?.source === nextSession.source ? null : draft);
        },
      },
    };
  }, [projectId, conversationId, path, enabled, shell, setDraft, selectionBridge]);

  useEffect(() => {
    if (!session) return;
    if (selectionBridge) selectionBridge.activate(session);
    else activeGenRef.current = session.generation;
    return () => {
      if (selectionBridge) selectionBridge.revoke(session);
      else if (activeGenRef.current === session.generation) activeGenRef.current = 0;
      if (setDraft) setDraft(draft => draft?.source === session.source ? null : draft);
    };
  }, [session, selectionBridge, setDraft]);

  return <div className="studio-panel"><ShellContext.Provider value={services}>{children}</ShellContext.Provider></div>;
}

export function SelectedItems({ selection }: { selection: PanelSelection }) {
  return <details className="panel-items">
    <summary title={selection.path}>{selection.items.length} {uiText("selected ·")} {selection.path.split('/').at(-1)}</summary>
    {selection.filter && <p>{selection.filter}</p>}
    <ul>{selection.items.map((item, i) => <li key={i}>{item}</li>)}</ul>
  </details>;
}
