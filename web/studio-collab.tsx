import { uiText } from './i18n/messages.js';
import { createContext, useContext } from 'react';
import type { WorkspaceSnapshot } from '../src/browser.js';
import type { ConnectedExternalAgent, ExternalSessionItem } from '../src/connection-activity.js';
import type { AnnotationUpdateOutput } from '../src/contracts/contract.generated.js';
import type { LiveSubLocus, RunningSessionNow } from '../src/studio-agents.js';
import type { StickyHandoffChannel, StickyHandoffTarget } from './sticky-handoff.js';

export interface IntentPreviewItem {
  previewId: string;
  kind: 'upcoming-view' | 'table-column' | 'table-rows';
  principal: string;
  at: string;
  expiresAt: string;
  // upcoming-view
  title?: string;
  statusText?: string;
  expectedPath?: string;
  compositionId?: string;
  icon?: 'chart' | 'table' | 'file' | 'code';
  // table-column & table-rows
  resource?: { id: string; version: string };
  path?: string;
  afterColumn?: string;
  columnName?: string;
  headerLabel?: string;
  description?: string;
  mode?: 'exclude' | 'highlight';
  badgeLabel?: string;
  filter?: { column: string; op: string; value?: unknown };
  entities?: string[];
  summary?: string;
}

export interface NoteDelivery {
  version: number;
  mode: 'dispatched' | 'queued-copied' | 'queued' | 'copied';
  targetChannel?: StickyHandoffChannel;
  targetLabel?: string;
  conversationId?: string;
  at?: string;
}

export interface StickyHandoffContext {
  projectId: string | null;
  snapshot: WorkspaceSnapshot | null;
  connectAgents: readonly ConnectedExternalAgent[];
  externalSessions: readonly ExternalSessionItem[];
  panelConversation: string | null;
  isLink: boolean;
  openConversation: (conversationId: string) => void;
}

export interface StudioCollabValue {
  loci: readonly LiveSubLocus[];
  previews: readonly IntentPreviewItem[];
  runningSessions?: readonly RunningSessionNow[];
  handoffContext?: StickyHandoffContext;
  agentInfo: (principal: string) => { name: string; markName: string; isAgent: boolean };
  handoffNote: (thread: Pick<AnnotationUpdateOutput, 'annotationId' | 'version'>, target?: StickyHandoffTarget | string | null) => Promise<NoteDelivery>;
  noteNotice: (projectId: string, message: string) => void;
  openPath: (path: string) => void;
  clearPreview: (previewId: string) => Promise<void>;
}

const defaultCollab: StudioCollabValue = {
  loci: [],
  previews: [],
  agentInfo: (p) => ({ name: p.startsWith('agent:') ? 'Agent' : uiText("You"), markName: p.startsWith('agent:') ? 'Agent' : uiText("You"), isAgent: p.startsWith('agent:') }),
  handoffNote: async () => { throw new Error(uiText("Open the project to ask an Agent.")); },
  noteNotice: () => {},
  openPath: () => {},
  clearPreview: async () => {},
};

export const StudioCollabContext = createContext<StudioCollabValue>(defaultCollab);

export function useStudioCollab(): StudioCollabValue {
  return useContext(StudioCollabContext);
}
