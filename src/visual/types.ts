import type { CaptureAddress, CaptureChrome, CapturePage, CapturePanel } from '../capture/types.js';

// Resource budgets for Agent Visual Lens.
// Each protected resource has an explicit configurable limit and bounded degradation behavior
// that preserves already-obtained visual facts and reports uncertainty honestly.
export const visualLimits = {
  maxWarmPages: 1,
  idleTtlMs: 120_000,
  maxConcurrentRenders: 2,
  queueTimeoutMs: 10_000,
  settleTimeoutMs: 12_000,
  minWidth: 320,
  maxWidth: 1920,
  defaultWidth: 1280,
  minHeight: 240,
  maxHeight: 1600,
  defaultHeight: 800,
  maxDpr: 2,
  defaultDpr: 1,
  webpQuality: 82,
  webpFallbackQuality: 74,
  maxImageBytes: 1_572_864,
  maxTreeBytes: 8_192,
  maxNodes: 160,
  maxFrames: 4,
  maxFrameBytes: 2_048,
  frameProbeTimeoutMs: 150,
  maxTabsPerProject: 8,
  maxSyncBytes: 16_384,
  staleAfterMs: 30_000,
  evictAfterMs: 600_000,
} as const;

export type VisualLimits = typeof visualLimits;
export type VisualMode = 'both' | 'shot' | 'tree' | 'scan';
export type VisualScanPreset = 'delta' | 'integrity' | 'gallery' | 'empathy';
export type VisualTarget = 'live' | 'headless' | 'node';
export type VisualImageFormat = 'webp' | 'png';
export type VisualSource = 'live-session' | 'headless-render' | 'agent-scan-chromium' | 'agent-scan-node';
export type VisualPage = CapturePage;
export type VisualChrome = CaptureChrome;
export type VisualPanel = CapturePanel;
export type VisualWindowRole = 'primary' | 'companion';

export interface VisualViewport {
  width: number;
  height: number;
  dpr: number;
}

export interface VisualTheme {
  palette?: string;
  scheme?: 'light' | 'dark';
}

export interface VisualFrameSummary {
  frameIndex: number;
  title?: string;
  state: 'ok' | 'timeout' | 'unbridged';
  headings?: string[];
  alerts?: string[];
  controls?: string[];
  textExcerpt?: string;
  svgCanvasCount?: number;
  shadowRootCount?: number;
}

export interface VisualPaneSummary {
  id: string;
  component: string;
  title?: string;
  state: string;
  active?: boolean;
  windowId?: string;
  windowRole?: VisualWindowRole;
  rect: [number, number, number, number];
  empty: boolean;
  shadowRootCount?: number;
  summary?: Record<string, unknown>;
  alerts?: string[];
  frames?: VisualFrameSummary[];
}

export interface VisualOverlaySummary {
  kind: 'dialog' | 'popover' | 'palette' | 'sheet';
  title?: string;
  textExcerpt?: string;
}

export interface VisualStickyNoteSummary {
  id?: string;
  author?: string;
  text: string;
  resolved?: boolean;
}

export interface VisualTree {
  capturedAt: string;
  phase: string | null;
  page: string | null;
  screen?: string | null;
  title?: string;
  compositionId: string | null;
  compositionVersion: number | null;
  replayAt: number | null;
  chrome: VisualChrome;
  viewport: VisualViewport;
  theme?: VisualTheme;
  activeViewId?: string | null;
  alerts: string[];
  overlays: VisualOverlaySummary[];
  stickyNotes: VisualStickyNoteSummary[];
  panes: VisualPaneSummary[];
  shadowRootCount: number;
  frameCount: number;
  overflowX: boolean;
  truncated: boolean;
  omittedNodes: number;
}

export interface VisualAddress extends CaptureAddress {
  page?: VisualPage;
  chrome?: VisualChrome;
  panel?: VisualPanel;
}

export interface VisualSessionAddress {
  page?: VisualPage;
  workspace?: string;
  conversationId?: string;
  panel?: VisualPanel;
  replayAt?: number | null;
  chrome?: VisualChrome;
  activeViewId?: string;
  note?: string;
  lines?: string;
}

export interface VisualSessionSyncInput {
  projectId: string;
  tabId: string;
  windowRole?: VisualWindowRole;
  visible: boolean;
  viewport: VisualViewport;
  theme?: VisualTheme;
  address: VisualSessionAddress;
  tree?: VisualTree;
}

export interface VisualSessionRecord {
  projectId: string;
  tabId: string;
  windowRole: VisualWindowRole;
  visible: boolean;
  viewport: VisualViewport;
  theme?: VisualTheme;
  address: VisualSessionAddress;
  tree?: VisualTree;
  updatedAt: string;
  updatedAtMs: number;
}

export interface VisualWindowSummary {
  tabId: string;
  role: VisualWindowRole;
  visible: boolean;
  chrome: VisualChrome;
  workspace?: string;
  activeViewId?: string;
  viewport: VisualViewport;
  observedAt: string;
  paneIds: string[];
}

export interface VisualSessionSyncOutput {
  synced: true;
  tabId: string;
  activeTabs: number;
  staleAfterMs: number;
}

export interface VisualLiveStatus {
  connected: boolean;
  activeTabs: number;
  tabId?: string;
  visible?: boolean;
  observedAt?: string;
  ageMs?: number;
  stale?: boolean;
  address?: VisualSessionAddress;
  viewport?: VisualViewport;
  theme?: VisualTheme;
  windows?: VisualWindowSummary[];
}

export interface VisualScanTile {
  badge: string;
  role: 's0-baseline' | 's1-current' | 'figure' | 'human-pane';
  path: string;
  kind: 'png' | 'jpeg' | 'webp' | 'gif' | 'svg';
  width: number | null;
  height: number | null;
  bytes: number;
  sha256: string;
  changedSinceBaseline?: boolean;
  baselineSha256?: string;
  integrityAlerts: string[];
  pinnedKeys?: string[];
}

export interface VisualScanTableStrip {
  path: string;
  totalRows: number;
  columns: string[];
  pinnedRows: Array<Record<string, string>>;
  headRows: Array<Record<string, string>>;
  tailRows: Array<Record<string, string>>;
}

export interface VisualScanPayload {
  preset: VisualScanPreset;
  renderer: 'chromium-sheet' | 'python-pil-sheet' | 'node-svg-sheet';
  summary: string;
  tiles: VisualScanTile[];
  integrityIssues: Array<{ path: string; kind: string; severity: string; message: string }>;
  tableStrips: VisualScanTableStrip[];
  legibilityAlerts: string[];
  kSetIntact: string[];
  svgSheetBytes?: number;
}

export interface VisualReadInput {
  projectId: string;
  mode?: VisualMode;
  preset?: VisualScanPreset;
  targets?: string[];
  target?: VisualTarget;
  page?: VisualPage;
  workspace?: string;
  conversationId?: string;
  panel?: VisualPanel;
  replayAt?: number | null;
  chrome?: VisualChrome;
  view?: string;
  note?: string;
  lines?: string;
  format?: VisualImageFormat;
  maxWidth?: number;
  viewport?: { width: number; height: number };
  dpr?: number;
}

export interface VisualImagePayload {
  mimeType: 'image/webp' | 'image/png' | 'image/jpeg';
  format: 'webp' | 'png' | 'jpeg';
  width: number;
  height: number;
  bytes: number;
  sha256: string;
  dataBase64: string;
  fallbackFrom?: string;
}

export interface VisualReadOutput {
  mode: VisualMode;
  source: VisualSource;
  pixelSource?: 'headless-hydrated' | 'headless-render' | 'agent-scan-chromium' | 'agent-scan-pil' | 'node-svg' | 'none';
  capturedAt: string;
  renderMs: number;
  settled: boolean;
  settledMs?: number;
  partial: boolean;
  partialReason?: string;
  imageOmittedReason?: string;
  address: {
    page: string | null;
    workspace: string | null;
    conversationId: string | null;
    panel: string | null;
    replayAt: number | null;
    chrome: VisualChrome;
    view: string | null;
    note: string | null;
    lines: string | null;
    hash: string;
  };
  liveSession: VisualLiveStatus;
  tree?: VisualTree;
  scan?: VisualScanPayload;
  image?: VisualImagePayload;
  diagnostics?: {
    browser?: string;
    warmHit?: boolean;
    pageErrors: string[];
    consoleErrors: string[];
    httpErrorsTotal: number;
  };
}
