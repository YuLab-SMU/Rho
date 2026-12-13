import fs from 'node:fs/promises';
import { now, requireThat } from '@rho-workspace/plugin-contracts';
import { buildHashFragment } from '../capture/browser.js';
import { CaptureError } from '../capture/types.js';
import type { Project } from '../state.js';
import { VisualRenderer } from './renderer.js';
import { sanitizeAndBoundTree, VisualSessionStore } from './session-store.js';
import {
  visualLimits,
  type VisualAddress,
  type VisualImageFormat,
  type VisualLimits,
  type VisualLiveStatus,
  type VisualMode,
  type VisualReadInput,
  type VisualReadOutput,
  type VisualSessionRecord,
  type VisualSessionSyncInput,
  type VisualSessionSyncOutput,
  type VisualTarget,
  type VisualTree,
} from './types.js';

function hasExplicitNavigationOverride(input: VisualReadInput): boolean {
  return Boolean(
    input.page !== undefined ||
    input.workspace !== undefined ||
    input.conversationId !== undefined ||
    input.panel !== undefined ||
    input.replayAt !== undefined ||
    input.chrome !== undefined ||
    input.view !== undefined ||
    input.note !== undefined ||
    input.lines !== undefined,
  );
}

// Application-owned read-only visual perception service (Agent Visual Lens).
// Combines in-memory live browser tab synchronization with a lazy, idle-evicting
// warm headless Chromium renderer. Never starts Core Hosts, kernels or Agents.
export class VisualLensService {
  readonly limits: VisualLimits;
  readonly sessions: VisualSessionStore;
  readonly renderer: VisualRenderer;

  constructor(limits: Partial<VisualLimits> = {}) {
    this.limits = { ...visualLimits, ...limits };
    this.sessions = new VisualSessionStore(this.limits);
    this.renderer = new VisualRenderer(this.limits);
  }

  syncSession(project: Project, input: VisualSessionSyncInput): VisualSessionSyncOutput {
    return this.sessions.sync(input, [project.root]);
  }

  liveStatus(project: Project): VisualLiveStatus {
    return this.sessions.latest(project.id).status;
  }

  clearProject(projectId: string): void {
    this.sessions.clearProject(projectId);
  }

  async close(): Promise<void> {
    this.sessions.clearAll();
    await this.renderer.close();
  }

  async read(
    baseUrl: string,
    project: Project,
    input: VisualReadInput,
  ): Promise<VisualReadOutput> {
    const started = Date.now();
    const rootExists = await fs.stat(project.root).then(s => s.isDirectory(), () => false);
    requireThat(
      rootExists,
      'not_found',
      `Registered project folder is missing on disk: ${project.root}.`,
      { projectId: project.id, missingRoot: true },
    );

    const mode: VisualMode = input.mode ?? 'both';
    const requestedTarget: VisualTarget = input.target ?? 'live';
    const format: VisualImageFormat = input.format ?? 'webp';
    const maxWidth = input.maxWidth ?? this.limits.defaultWidth;

    const { status: liveSession, record: liveRecord } = this.sessions.latest(project.id);
    const hasOverride = hasExplicitNavigationOverride(input);
    const useLiveHydration = requestedTarget !== 'headless' && liveRecord !== null;
    const mergeLiveWindows = (base: VisualTree): VisualTree => {
      if (!liveRecord) return base;
      const peers = this.sessions
        .visibleSessions(project.id)
        .filter(rec => rec.tabId !== liveRecord.tabId && rec.tree && (!liveRecord.address.workspace || !rec.address.workspace || rec.address.workspace === liveRecord.address.workspace));
      if (!peers.length) return base;
      const paneById = new Map(base.panes.map(p => [p.id, { ...p, windowId: p.windowId ?? liveRecord.tabId, windowRole: p.windowRole ?? liveRecord.windowRole }]));
      const alerts = [...base.alerts];
      let shadowRootCount = base.shadowRootCount;
      let frameCount = base.frameCount;
      for (const peer of peers) {
        for (const pane of peer.tree!.panes) {
          const existing = paneById.get(pane.id);
          if (existing && peer.updatedAtMs < liveRecord.updatedAtMs) continue;
          paneById.set(pane.id, { ...pane, windowId: peer.tabId, windowRole: peer.windowRole });
        }
        for (const alert of peer.tree!.alerts) {
          if (!alerts.includes(alert)) alerts.push(alert);
        }
        shadowRootCount += peer.tree!.shadowRootCount;
        frameCount += peer.tree!.frameCount;
      }
      const mergedPanes = [...paneById.values()];
      return sanitizeAndBoundTree({ ...base, panes: mergedPanes, alerts, shadowRootCount, frameCount }, this.limits.maxTreeBytes, [project.root]);
    };

    // Resolve effective address by layering explicit overrides atop the live human tab address.
    const liveAddr = useLiveHydration ? liveRecord.address : undefined;
    const effectiveAddress: VisualAddress = {
      projectId: project.id,
      page: input.page ?? liveAddr?.page ?? (input.workspace ? 'studio' : 'overview'),
      ...(input.workspace ?? liveAddr?.workspace ? { workspace: input.workspace ?? liveAddr?.workspace } : {}),
      ...(input.conversationId ?? liveAddr?.conversationId ? { conversation: input.conversationId ?? liveAddr?.conversationId } : {}),
      ...(input.panel ?? liveAddr?.panel ? { panel: input.panel ?? liveAddr?.panel } : {}),
      ...(input.replayAt !== undefined
        ? { replayAt: input.replayAt }
        : liveAddr?.replayAt !== undefined
          ? { replayAt: liveAddr.replayAt }
          : {}),
      chrome: input.chrome ?? liveAddr?.chrome ?? 'full',
      ...(input.view ?? liveAddr?.activeViewId ? { view: input.view ?? liveAddr?.activeViewId } : {}),
      ...(input.note ?? liveAddr?.note ? { note: input.note ?? liveAddr?.note } : {}),
      ...(input.lines ?? liveAddr?.lines ? { lines: input.lines ?? liveAddr?.lines } : {}),
    };

    const addressSummary = {
      page: effectiveAddress.page ?? null,
      workspace: effectiveAddress.workspace ?? null,
      conversationId: effectiveAddress.conversation ?? null,
      panel: effectiveAddress.panel ?? null,
      replayAt: effectiveAddress.replayAt ?? null,
      chrome: effectiveAddress.chrome ?? 'full',
      view: effectiveAddress.view ?? null,
      note: effectiveAddress.note ?? null,
      lines: effectiveAddress.lines ?? null,
      hash: buildHashFragment(effectiveAddress),
    };

    // Fast path: when mode="tree", no explicit navigation override was asked for, and a fresh live
    // browser tab already pushed its DOM/Shadow-DOM/Iframe visual tree, return in <5ms with 0 Chromium cost.
    if (mode === 'tree' && useLiveHydration && !hasOverride && liveRecord.tree && !liveSession.stale) {
      return {
        mode,
        source: 'live-session',
        pixelSource: 'none',
        capturedAt: liveRecord.updatedAt,
        renderMs: Date.now() - started,
        settled: true,
        partial: false,
        address: addressSummary,
        liveSession,
        tree: mergeLiveWindows(liveRecord.tree),
      };
    }

    const viewport = {
      width: Math.min(
        this.limits.maxWidth,
        Math.max(this.limits.minWidth, Math.round(input.viewport?.width ?? (useLiveHydration ? liveRecord.viewport.width : this.limits.defaultWidth))),
      ),
      height: Math.min(
        this.limits.maxHeight,
        Math.max(this.limits.minHeight, Math.round(input.viewport?.height ?? (useLiveHydration ? liveRecord.viewport.height : this.limits.defaultHeight))),
      ),
      dpr: Math.min(
        this.limits.maxDpr,
        Math.max(1, Number(input.dpr ?? this.limits.defaultDpr)),
      ),
    };

    // Keep activeViewId in the URL hash so a hydrated warm page activates the exact tab the
    // person is looking at, while only cropping the screenshot when `input.view` was requested.
    try {
      const rendered = await this.renderer.render({
        baseUrl,
        address: effectiveAddress,
        ...(input.view ? { cropView: input.view } : {}),
        viewport,
        ...(useLiveHydration && liveRecord.theme ? { theme: liveRecord.theme } : {}),
        format,
        maxWidth,
        captureImage: mode !== 'tree',
        extractTree: mode !== 'shot',
        extraRedactPrefixes: [project.root],
      });

      // Prefer the fresher real-tab visual tree when no explicit navigation override was given
      // (it captures transient client-only dialogs, AG Grid filters and scroll state).
      const preferLiveTree = Boolean(useLiveHydration && !hasOverride && liveRecord?.tree && !liveSession.stale);
      const tree = mode === 'shot' ? undefined : (preferLiveTree ? mergeLiveWindows(liveRecord!.tree!) : rendered.tree);
      const source = useLiveHydration && !hasOverride ? 'live-session' : 'headless-render';
      const pixelSource = rendered.image
        ? (source === 'live-session' ? 'headless-hydrated' : 'headless-render')
        : 'none';

      return {
        mode,
        source,
        pixelSource,
        capturedAt: now(),
        renderMs: Date.now() - started,
        settled: rendered.settled,
        settledMs: rendered.settledMs,
        partial: rendered.partial,
        ...(rendered.partialReason ? { partialReason: rendered.partialReason } : {}),
        ...(rendered.imageOmittedReason ? { imageOmittedReason: rendered.imageOmittedReason } : {}),
        address: addressSummary,
        liveSession,
        ...(tree ? { tree } : {}),
        ...(rendered.image ? { image: rendered.image } : {}),
        diagnostics: rendered.diagnostics,
      };
    } catch (error) {
      // Preserve obtained live-session visual tree if Chromium is missing or busy rather than discarding facts.
      if (error instanceof CaptureError && ['browser_missing', 'busy'].includes(error.kind) && useLiveHydration && !hasOverride && liveRecord.tree) {
        return {
          mode,
          source: 'live-session',
          pixelSource: 'none',
          capturedAt: liveRecord.updatedAt,
          renderMs: Date.now() - started,
          settled: true,
          partial: true,
          partialReason: error.message,
          imageOmittedReason: `${error.kind}: ${error.message}`,
          address: addressSummary,
          liveSession,
          tree: liveRecord.tree,
        };
      }
      throw error;
    }
  }
}
