import { uiText } from './i18n/messages.js';
import { createContext, useContext, useMemo, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import type { PanelSelection } from '../src/ui-context.js';
import { ShellContext } from './shell-services.js';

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
export function StudioPanel({ projectId, conversationId, path, children }: {
  projectId: string; conversationId: string; path: string; children: ReactNode;
}) {
  const setDraft = useContext(PanelContext), shell = useContext(ShellContext);
  const services = useMemo(() => {
    if (!shell?.pageFrame || !setDraft) return shell;
    const source = Symbol(path);
    return { ...shell, panelSelection(value: unknown) {
      const data = panelData(path, value);
      if (data) setDraft({ projectId, conversationId, source, ...data });
      else setDraft(draft => draft?.source === source ? null : draft);
    } };
  }, [projectId, conversationId, path, shell, setDraft]);
  return <div className="studio-panel"><ShellContext.Provider value={services}>{children}</ShellContext.Provider></div>;
}

export function SelectedItems({ selection }: { selection: PanelSelection }) {
  return <details className="panel-items">
    <summary title={selection.path}>{selection.items.length} {uiText("selected ·")} {selection.path.split('/').at(-1)}</summary>
    {selection.filter && <p>{selection.filter}</p>}
    <ul>{selection.items.map((item, i) => <li key={i}>{item}</li>)}</ul>
  </details>;
}
