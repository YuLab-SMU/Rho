import { now, requireThat } from '@rho-workspace/plugin-contracts';
import { redactText } from '../capture/manifest.js';
import {
  visualLimits,
  type VisualLimits,
  type VisualLiveStatus,
  type VisualSessionRecord,
  type VisualSessionSyncInput,
  type VisualSessionSyncOutput,
  type VisualTree,
  type VisualWindowRole,
  type VisualWindowSummary,
} from './types.js';

const secretLike = /("(?:token|secret|password|authorization)"\s*:\s*")[^"]{8,}(")|(Bearer\s+)[A-Za-z0-9._-]{16,}/gi;

export function sanitizeVisualString(value: string, extraPrefixes: string[] = [], maxChars = 400): string {
  let clean = redactText(value, extraPrefixes)
    .replace(secretLike, (_m, g1, g2, g3) => (g3 ? `${g3}<redacted>` : `${g1}<redacted>${g2}`))
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length > maxChars) clean = clean.slice(0, Math.max(0, maxChars - 1)).trimEnd() + '…';
  return clean;
}

export function sanitizeVisualValue(value: unknown, extraPrefixes: string[] = [], depth = 0): unknown {
  if (depth > 5) return undefined;
  if (typeof value === 'string') return sanitizeVisualString(value, extraPrefixes, 240);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 24).map(item => sanitizeVisualValue(item, extraPrefixes, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 24)) {
      const next = sanitizeVisualValue(v, extraPrefixes, depth + 1);
      if (next !== undefined) out[k] = next;
    }
    return out;
  }
  return undefined;
}

export function sanitizeAndBoundTree(
  raw: VisualTree,
  maxBytes: number = visualLimits.maxTreeBytes,
  extraPrefixes: string[] = [],
): VisualTree {
  const tree: VisualTree = {
    capturedAt: typeof raw.capturedAt === 'string' ? raw.capturedAt : now(),
    phase: raw.phase ?? null,
    page: raw.page ?? null,
    ...(raw.screen ? { screen: sanitizeVisualString(String(raw.screen), extraPrefixes, 64) } : {}),
    ...(raw.title ? { title: sanitizeVisualString(String(raw.title), extraPrefixes, 140) } : {}),
    compositionId: raw.compositionId ?? null,
    compositionVersion: typeof raw.compositionVersion === 'number' && Number.isFinite(raw.compositionVersion) ? raw.compositionVersion : null,
    replayAt: typeof raw.replayAt === 'number' && Number.isFinite(raw.replayAt) ? raw.replayAt : null,
    chrome: raw.chrome === 'companion' ? 'companion' : raw.chrome === 'stage' ? 'stage' : 'full',
    viewport: {
      width: Math.max(1, Math.round(Number(raw.viewport?.width) || visualLimits.defaultWidth)),
      height: Math.max(1, Math.round(Number(raw.viewport?.height) || visualLimits.defaultHeight)),
      dpr: Math.min(visualLimits.maxDpr, Math.max(1, Number(raw.viewport?.dpr) || 1)),
    },
    ...(raw.theme ? {
      theme: {
        ...(raw.theme.palette ? { palette: sanitizeVisualString(String(raw.theme.palette), [], 40) } : {}),
        ...(raw.theme.scheme === 'dark' || raw.theme.scheme === 'light' ? { scheme: raw.theme.scheme } : {}),
      },
    } : {}),
    ...(raw.activeViewId ? { activeViewId: sanitizeVisualString(String(raw.activeViewId), extraPrefixes, 128) } : {}),
    alerts: (Array.isArray(raw.alerts) ? raw.alerts : []).slice(0, 10).map(a => sanitizeVisualString(String(a), extraPrefixes, 240)).filter(Boolean),
    overlays: (Array.isArray(raw.overlays) ? raw.overlays : []).slice(0, 6).map(o => ({
      kind: (['dialog', 'popover', 'palette', 'sheet'].includes(o.kind) ? o.kind : 'dialog') as 'dialog' | 'popover' | 'palette' | 'sheet',
      ...(o.title ? { title: sanitizeVisualString(String(o.title), extraPrefixes, 120) } : {}),
      ...(o.textExcerpt ? { textExcerpt: sanitizeVisualString(String(o.textExcerpt), extraPrefixes, 200) } : {}),
    })),
    stickyNotes: (Array.isArray(raw.stickyNotes) ? raw.stickyNotes : []).slice(0, 8).map(n => ({
      ...(n.id ? { id: sanitizeVisualString(String(n.id), [], 80) } : {}),
      ...(n.author ? { author: sanitizeVisualString(String(n.author), [], 60) } : {}),
      text: sanitizeVisualString(String(n.text ?? ''), extraPrefixes, 220),
      ...(typeof n.resolved === 'boolean' ? { resolved: n.resolved } : {}),
    })).filter(n => n.text.length > 0),
    panes: (Array.isArray(raw.panes) ? raw.panes : []).slice(0, 24).map(p => ({
      id: sanitizeVisualString(String(p.id ?? ''), [], 128),
      component: sanitizeVisualString(String(p.component ?? ''), [], 80),
      ...(p.title ? { title: sanitizeVisualString(String(p.title), extraPrefixes, 140) } : {}),
      state: sanitizeVisualString(String(p.state ?? 'ready'), [], 32),
      ...(typeof p.active === 'boolean' ? { active: p.active } : {}),
      ...(p.windowId ? { windowId: sanitizeVisualString(String(p.windowId), [], 64) } : {}),
      ...(p.windowRole === 'primary' || p.windowRole === 'companion' ? { windowRole: p.windowRole } : {}),
      rect: [
        Math.round(Number(p.rect?.[0]) || 0),
        Math.round(Number(p.rect?.[1]) || 0),
        Math.round(Number(p.rect?.[2]) || 0),
        Math.round(Number(p.rect?.[3]) || 0),
      ],
      empty: Boolean(p.empty),
      ...(typeof p.shadowRootCount === 'number' && p.shadowRootCount > 0 ? { shadowRootCount: Math.round(p.shadowRootCount) } : {}),
      ...(p.summary && typeof p.summary === 'object' ? { summary: sanitizeVisualValue(p.summary, extraPrefixes) as Record<string, unknown> } : {}),
      ...(Array.isArray(p.alerts) && p.alerts.length ? { alerts: p.alerts.slice(0, 4).map(a => sanitizeVisualString(String(a), extraPrefixes, 180)).filter(Boolean) } : {}),
      ...(Array.isArray(p.frames) && p.frames.length ? {
        frames: p.frames.slice(0, visualLimits.maxFrames).map(f => ({
          frameIndex: Math.max(0, Math.round(Number(f.frameIndex) || 0)),
          ...(f.title ? { title: sanitizeVisualString(String(f.title), extraPrefixes, 120) } : {}),
          state: (['ok', 'timeout', 'unbridged'].includes(f.state) ? f.state : 'unbridged') as 'ok' | 'timeout' | 'unbridged',
          ...(Array.isArray(f.headings) && f.headings.length ? { headings: f.headings.slice(0, 6).map(h => sanitizeVisualString(String(h), extraPrefixes, 100)).filter(Boolean) } : {}),
          ...(Array.isArray(f.alerts) && f.alerts.length ? { alerts: f.alerts.slice(0, 4).map(a => sanitizeVisualString(String(a), extraPrefixes, 140)).filter(Boolean) } : {}),
          ...(Array.isArray(f.controls) && f.controls.length ? { controls: f.controls.slice(0, 8).map(c => sanitizeVisualString(String(c), extraPrefixes, 60)).filter(Boolean) } : {}),
          ...(f.textExcerpt ? { textExcerpt: sanitizeVisualString(String(f.textExcerpt), extraPrefixes, 320) } : {}),
          ...(typeof f.svgCanvasCount === 'number' && f.svgCanvasCount > 0 ? { svgCanvasCount: Math.round(f.svgCanvasCount) } : {}),
          ...(typeof f.shadowRootCount === 'number' && f.shadowRootCount > 0 ? { shadowRootCount: Math.round(f.shadowRootCount) } : {}),
        })),
      } : {}),
    })),
    shadowRootCount: Math.max(0, Math.round(Number(raw.shadowRootCount) || 0)),
    frameCount: Math.max(0, Math.round(Number(raw.frameCount) || 0)),
    overflowX: Boolean(raw.overflowX),
    truncated: Boolean(raw.truncated),
    omittedNodes: Math.max(0, Math.round(Number(raw.omittedNodes) || 0)),
  };

  // Enforce maxTreeBytes by progressively shedding lowest-priority leaves while preserving
  // shell phase, alerts, pane headers/rects, and honest truncation markers.
  const byteSize = () => Buffer.byteLength(JSON.stringify(tree));
  if (byteSize() > maxBytes) {
    tree.truncated = true;
    for (let i = tree.panes.length - 1; i >= 0 && byteSize() > maxBytes; i--) {
      const pane = tree.panes[i]!;
      if (pane.frames?.length) {
        for (const frame of pane.frames) {
          if (frame.textExcerpt && frame.textExcerpt.length > 100) {
            frame.textExcerpt = frame.textExcerpt.slice(0, 99) + '…';
          }
        }
      }
      if (byteSize() > maxBytes && pane.summary) {
        delete pane.summary;
        tree.omittedNodes += 1;
      }
    }
    while (tree.stickyNotes.length > 2 && byteSize() > maxBytes) {
      tree.stickyNotes.pop();
      tree.omittedNodes += 1;
    }
    while (tree.overlays.length > 1 && byteSize() > maxBytes) {
      tree.overlays.pop();
      tree.omittedNodes += 1;
    }
    while (tree.panes.length > 4 && byteSize() > maxBytes) {
      tree.panes.pop();
      tree.omittedNodes += 1;
    }
  }
  return tree;
}

// In-memory live browser session store keyed by projectId -> tabId.
// Zero disk churn; bounded by maxTabsPerProject and automatic idle eviction.
export class VisualSessionStore {
  private readonly projects = new Map<string, Map<string, VisualSessionRecord>>();
  readonly limits: VisualLimits;

  constructor(limits: Partial<VisualLimits> = {}) {
    this.limits = { ...visualLimits, ...limits };
  }

  private pruneProject(projectId: string, nowMs: number): Map<string, VisualSessionRecord> | undefined {
    const tabs = this.projects.get(projectId);
    if (!tabs) return undefined;
    for (const [tabId, rec] of tabs.entries()) {
      if (nowMs - rec.updatedAtMs > this.limits.evictAfterMs) {
        tabs.delete(tabId);
      }
    }
    if (tabs.size === 0) {
      this.projects.delete(projectId);
      return undefined;
    }
    return tabs;
  }

  sync(input: VisualSessionSyncInput, extraPrefixes: string[] = [], nowMs: number = Date.now()): VisualSessionSyncOutput {
    const rawBytes = Buffer.byteLength(JSON.stringify(input));
    requireThat(
      rawBytes <= this.limits.maxSyncBytes,
      'limit',
      `Visual session sync payload exceeds maxSyncBytes (${this.limits.maxSyncBytes}).`,
      { limit: 'visual.maxSyncBytes', maximum: this.limits.maxSyncBytes, bytes: rawBytes },
    );

    let tabs = this.pruneProject(input.projectId, nowMs);
    if (!tabs) {
      tabs = new Map();
      this.projects.set(input.projectId, tabs);
    }

    if (!tabs.has(input.tabId) && tabs.size >= this.limits.maxTabsPerProject) {
      // Evict the oldest hidden tab first, else the oldest tab overall.
      let victim: string | null = null;
      let victimScore = Infinity;
      for (const [id, rec] of tabs.entries()) {
        const score = (rec.visible ? 1e15 : 0) + rec.updatedAtMs;
        if (score < victimScore) {
          victimScore = score;
          victim = id;
        }
      }
      if (victim) tabs.delete(victim);
    }

    const sanitizedTree = input.tree
      ? sanitizeAndBoundTree(input.tree, this.limits.maxTreeBytes, extraPrefixes)
      : undefined;

    const windowRole: VisualWindowRole = input.windowRole === 'companion'
      ? 'companion'
      : input.windowRole === 'primary'
        ? 'primary'
        : input.address.chrome === 'companion'
          ? 'companion'
          : 'primary';

    const record: VisualSessionRecord = {
      projectId: input.projectId,
      tabId: input.tabId,
      windowRole,
      visible: Boolean(input.visible),
      viewport: {
        width: Math.min(this.limits.maxWidth, Math.max(this.limits.minWidth, Math.round(input.viewport.width))),
        height: Math.min(this.limits.maxHeight, Math.max(this.limits.minHeight, Math.round(input.viewport.height))),
        dpr: Math.min(this.limits.maxDpr, Math.max(1, Number(input.viewport.dpr) || 1)),
      },
      ...(input.theme ? {
        theme: {
          ...(input.theme.palette ? { palette: sanitizeVisualString(input.theme.palette, [], 40) } : {}),
          ...(input.theme.scheme === 'dark' || input.theme.scheme === 'light' ? { scheme: input.theme.scheme } : {}),
        },
      } : {}),
      address: {
        ...(input.address.page ? { page: input.address.page } : {}),
        ...(input.address.workspace ? { workspace: input.address.workspace } : {}),
        ...(input.address.conversationId ? { conversationId: input.address.conversationId } : {}),
        ...(input.address.panel ? { panel: input.address.panel } : {}),
        ...(input.address.replayAt !== undefined ? { replayAt: input.address.replayAt } : {}),
        ...(input.address.chrome ? { chrome: input.address.chrome } : {}),
        ...(input.address.activeViewId ? { activeViewId: input.address.activeViewId } : {}),
        ...(input.address.note ? { note: input.address.note } : {}),
        ...(input.address.lines ? { lines: input.address.lines } : {}),
      },
      ...(sanitizedTree ? { tree: sanitizedTree } : {}),
      updatedAt: new Date(nowMs).toISOString(),
      updatedAtMs: nowMs,
    };

    tabs.set(input.tabId, record);

    return {
      synced: true,
      tabId: input.tabId,
      activeTabs: tabs.size,
      staleAfterMs: this.limits.staleAfterMs,
    };
  }

  visibleSessions(projectId: string, nowMs: number = Date.now()): VisualSessionRecord[] {
    const tabs = this.pruneProject(projectId, nowMs);
    if (!tabs || tabs.size === 0) return [];
    return [...tabs.values()]
      .filter(rec => rec.visible && nowMs - rec.updatedAtMs <= this.limits.staleAfterMs)
      .sort((a, b) => {
        if (a.windowRole !== b.windowRole) return a.windowRole === 'primary' ? -1 : 1;
        return b.updatedAtMs - a.updatedAtMs;
      });
  }

  latest(projectId: string, nowMs: number = Date.now()): { status: VisualLiveStatus; record: VisualSessionRecord | null } {
    const tabs = this.pruneProject(projectId, nowMs);
    if (!tabs || tabs.size === 0) {
      return {
        status: { connected: false, activeTabs: 0 },
        record: null,
      };
    }

    // Prefer a visible primary window over a companion window so opening a companion
    // view on a second monitor never hijacks the primary window's live address.
    let best: VisualSessionRecord | null = null;
    for (const rec of tabs.values()) {
      if (!best) { best = rec; continue; }
      if (rec.visible !== best.visible) {
        if (rec.visible) best = rec;
      } else if (rec.windowRole !== best.windowRole) {
        if (rec.windowRole === 'primary') best = rec;
      } else if (rec.updatedAtMs > best.updatedAtMs) {
        best = rec;
      }
    }

    if (!best) {
      return { status: { connected: false, activeTabs: 0 }, record: null };
    }

    const ageMs = Math.max(0, nowMs - best.updatedAtMs);
    const stale = ageMs > this.limits.staleAfterMs || !best.visible;
    const windows: VisualWindowSummary[] = [...tabs.values()]
      .sort((a, b) => {
        if (a.windowRole !== b.windowRole) return a.windowRole === 'primary' ? -1 : 1;
        if (a.visible !== b.visible) return a.visible ? -1 : 1;
        return b.updatedAtMs - a.updatedAtMs;
      })
      .map(rec => ({
        tabId: rec.tabId,
        role: rec.windowRole,
        visible: rec.visible,
        chrome: rec.address.chrome ?? 'full',
        ...(rec.address.workspace ? { workspace: rec.address.workspace } : {}),
        ...(rec.address.activeViewId ? { activeViewId: rec.address.activeViewId } : {}),
        viewport: rec.viewport,
        observedAt: rec.updatedAt,
        paneIds: rec.tree?.panes.map(p => p.id) ?? [],
      }));

    return {
      status: {
        connected: true,
        activeTabs: tabs.size,
        tabId: best.tabId,
        visible: best.visible,
        observedAt: best.updatedAt,
        ageMs,
        stale,
        address: best.address,
        viewport: best.viewport,
        ...(best.theme ? { theme: best.theme } : {}),
        ...(windows.length ? { windows } : {}),
      },
      record: best,
    };
  }

  clearProject(projectId: string): void {
    this.projects.delete(projectId);
  }

  clearAll(): void {
    this.projects.clear();
  }
}
