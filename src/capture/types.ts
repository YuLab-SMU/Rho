// Core contracts, resource budgets and structured error types for Rho's UI and action capture layer.
// Capture is a bounded observation: it never starts R/Python sessions, reruns cells or bypasses
// local-person vs Agent authorization boundaries.

export const captureLimits = {
  maxConcurrent: 1,
  minWidth: 200,
  maxWidth: 2560,
  minHeight: 200,
  maxHeight: 1600,
  maxDpr: 2,
  maxSteps: 240,
  maxMotionFrames: 1200,
  maxDurationMs: 120_000,
  settleTimeoutMs: 15_000,
  maxOutputBytes: 64 * 1024 * 1024,
  gifWarnBytes: 10 * 1024 * 1024,
  defaultFps: 10,
  maxFps: 30,
  defaultHoldMs: 900,
  defaultEndHoldMs: 2200,
} as const;

export type CaptureErrorKind =
  | 'usage'
  | 'browser_missing'
  | 'encoder_missing'
  | 'unreachable'
  | 'limit'
  | 'busy'
  | 'failed';

export class CaptureError extends Error {
  readonly kind: CaptureErrorKind;
  readonly next: string;
  constructor(kind: CaptureErrorKind, message: string, next: string) {
    super(message);
    this.name = 'CaptureError';
    this.kind = kind;
    this.next = next;
  }
}

export type CapturePage =
  | 'overview'
  | 'studio'
  | 'graph'
  | 'research'
  | 'skills'
  | 'review'
  | 'agent'
  | 'settings'
  | 'console'
  | 'notebook'
  | 'rho-skills'
  | 'files'
  | 'plugins'
  | 'processes';

export type CaptureChrome = 'full' | 'stage' | 'companion';
export type CapturePanel = 'none' | 'agent' | 'notes';
export type CaptureFormat = 'png' | 'gif' | 'mp4' | 'webm';
export type CaptureMode = 'shot' | 'script' | 'replay' | 'motion';
export type ReplayGranularity = 'chapter' | 'step';

export interface ReplayPoint {
  name: string;
  at: number | null;
  holdMs: number;
  kind: string;
}

export interface MotionMarker {
  name: string;
  atMs: number;
}

export interface CaptureAddress {
  projectId: string;
  page?: CapturePage;
  workspace?: string;
  conversation?: string;
  panel?: CapturePanel;
  replayAt?: number | null;
  chrome?: CaptureChrome;
  view?: string;
  note?: string;
  lines?: string;
}

export interface SettleExpectation {
  projectId?: string;
  page?: string;
  compositionId?: string;
  compositionVersion?: number;
  replayAt?: number | null;
  viewIds?: string[];
  minViews?: number;
}

export interface VisibleViewSummary {
  id: string;
  component: string;
  state: string;
  width?: number;
  height?: number;
  empty?: boolean;
  hasText?: boolean;
  hasSvgOrCanvas?: boolean;
  hasImg?: boolean;
}

export interface SettleResult {
  settled: boolean;
  settledMs: number;
  phase: string | null;
  page: string | null;
  compositionId: string | null;
  compositionVersion: number | null;
  replayAt: number | null;
  visibleViews: VisibleViewSummary[];
  unsettledViews: string[];
  pendingImages: number;
  loadingNodes: number;
  reason?: string;
}

export type StoryboardAction =
  | {
      kind: 'goto';
      page?: CapturePage;
      workspace?: string;
      conversation?: string;
      panel?: CapturePanel;
      replayAt?: number | null;
      chrome?: CaptureChrome;
    }
  | {
      kind: 'composition';
      compositionId?: string;
      rootId?: string;
      nodes?: Record<string, unknown>[];
      operations?: Record<string, unknown>[];
    }
  | {
      kind: 'api';
      method: string;
      input?: Record<string, unknown>;
    }
  | {
      kind: 'click';
      selector?: string;
      role?: string;
      name?: string;
    }
  | {
      kind: 'press';
      key: string;
      selector?: string;
    }
  | {
      kind: 'hover';
      selector: string;
    }
  | {
      kind: 'type';
      text: string;
      selector?: string;
      delayMs?: number;
    }
  | {
      kind: 'drag';
      from: string;
      to?: string;
      dx?: number;
      dy?: number;
      steps?: number;
    }
  | {
      kind: 'scroll';
      selector?: string;
      dx?: number;
      dy?: number;
    }
  | {
      kind: 'wait';
      ms: number;
    };

export interface StoryboardStep {
  name?: string;
  action?: StoryboardAction;
  expect?: SettleExpectation;
  holdMs?: number;
  view?: string;
  capture?: boolean;
}

export interface Storyboard {
  title?: string;
  mode?: 'script' | 'motion';
  viewport?: [number, number];
  dpr?: number;
  chrome?: CaptureChrome;
  page?: CapturePage;
  workspace?: string;
  conversation?: string;
  panel?: CapturePanel;
  maxDurationMs?: number;
  restoreComposition?: boolean;
  steps: StoryboardStep[];
}

export interface FrameEntry {
  index: number;
  name: string;
  file: string;
  holdMs: number;
  settle: SettleResult;
}

export interface OutputArtifact {
  path: string;
  format: CaptureFormat;
  bytes: number;
  sha256: string;
  width?: number;
  height?: number;
  frames?: number;
  durationSeconds?: number;
  warning?: string;
}

export interface BrowserDiagnostics {
  pageErrors: string[];
  consoleErrors: string[];
  httpErrors: Array<{ status: number; url: string }>;
  httpErrorsTotal: number;
  emptyViews?: Array<{ stage: string; viewId: string; component: string }>;
  unchangedStages?: string[];
}

export interface CaptureManifest {
  tool: 'rho-capture';
  schemaVersion: 1;
  mode: CaptureMode;
  capturedAt: string;
  browser: string;
  viewport: { width: number; height: number; dpr: number };
  chrome: CaptureChrome;
  project: { id: string; name?: string };
  replay?: { conversationId: string; granularity: ReplayGranularity; points: number; omittedPoints: number };
  markers?: MotionMarker[];
  partial: boolean;
  partialReason?: string;
  stages: Array<{
    index: number;
    name: string;
    holdMs: number;
    settled: boolean;
    settledMs: number;
    page: string | null;
    compositionId: string | null;
    compositionVersion: number | null;
    replayAt: number | null;
    unsettledViews: string[];
    visibleViews?: VisibleViewSummary[];
    frameSha256?: string;
    identicalToPreviousStage?: boolean;
  }>;
  outputs: OutputArtifact[];
  diagnostics: BrowserDiagnostics;
}
