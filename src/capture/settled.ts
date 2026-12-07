import type { Page } from 'playwright-core';
import { captureLimits, type SettleExpectation, type SettleResult } from './types.js';

interface ProbeSnapshot {
  ready: boolean;
  phase: string | null;
  page: string | null;
  projectId: string | null;
  snapshotLoaded: boolean;
  compositionId: string | null;
  compositionVersion: number | null;
  replayAt: number | null;
  visibleViews: Array<{ id: string; component: string; state: string; rect: string; width: number; height: number; empty: boolean; hasText: boolean; hasSvgOrCanvas: boolean; hasImg: boolean }>;
  unsettledViews: string[];
  pendingImages: number;
  loadingNodes: number;
  reason?: string;
}

// Reads the application's explicit DOM readiness state without mutating anything on the page.
async function probePage(page: Page, expect: SettleExpectation): Promise<ProbeSnapshot> {
  return page.evaluate((exp: SettleExpectation) => {
    const app = document.querySelector<HTMLElement>('.application');
    if (!app) {
      return {
        ready: false,
        phase: null,
        page: null,
        projectId: null,
        snapshotLoaded: false,
        compositionId: null,
        compositionVersion: null,
        replayAt: null,
        visibleViews: [],
        unsettledViews: [],
        pendingImages: 0,
        loadingNodes: 1,
        reason: 'Application shell has not mounted yet.',
      };
    }

    const phase = app.dataset.rhoPhase ?? null;
    const currentPage = app.dataset.rhoPage ?? null;
    const projectId = app.dataset.rhoProjectId || null;
    const snapshotLoaded = app.dataset.rhoSnapshotLoaded === 'true';
    const compositionId = app.dataset.rhoCompositionId || null;
    const rawVersion = app.dataset.rhoCompositionVersion;
    const compositionVersion = rawVersion !== undefined && rawVersion !== '' ? Number(rawVersion) : null;
    const rawReplay = app.dataset.rhoReplayAt;
    const replayAt = rawReplay !== undefined && rawReplay !== '' ? Number(rawReplay) : null;

    const isVisible = (el: Element): boolean => {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && !el.closest('[inert]');
    };

    const scope = document.getElementById('main') ?? app;
    const ownerElements = [...scope.querySelectorAll<HTMLElement>('[data-rho-view-id]')].filter(isVisible);
    const visibleViews = ownerElements.map(el => {
      const r = el.getBoundingClientRect();
      // A nested plugin component may mark itself loading even when the outer OwnerView defaults to ready.
      const nestedLoading = [...el.querySelectorAll('[data-rho-view-state="loading"], [data-rho-figure-state="loading"], .nb-plot-wait, .loading-state')].some(isVisible);
      const outerState = el.dataset.rhoViewState ?? 'ready';
      const state = outerState === 'loading' || nestedLoading ? 'loading' : outerState;
      const textChars = (el.innerText ?? '').replace(/\s+/g, ' ').trim().length;
      const hasSvgOrCanvas = [...el.querySelectorAll('svg, canvas')].some(isVisible);
      const hasImg = [...el.querySelectorAll<HTMLImageElement>('img')].some(img => isVisible(img) && img.naturalWidth > 0);
      const empty = state === 'empty' || (textChars === 0 && !hasSvgOrCanvas && !hasImg);
      return {
        id: el.dataset.rhoViewId ?? '',
        component: el.dataset.rhoComponent ?? '',
        state,
        rect: `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`,
        width: Math.round(r.width),
        height: Math.round(r.height),
        empty,
        hasText: textChars > 0,
        hasSvgOrCanvas,
        hasImg,
      };
    });

    const unsettledSet = new Set<string>();
    for (const v of visibleViews) {
      if (v.state === 'loading') unsettledSet.add(v.id || v.component || 'view');
    }

    const loadingSelectors = '[data-rho-view-state="loading"], [data-rho-figure-state="loading"], .loading-state, .nb-plot-wait';
    const visibleLoading = [...scope.querySelectorAll(loadingSelectors)].filter(isVisible);

    // Check visible <img> decoding / loading state inside the captured workspace area.
    const pendingImages = [...scope.querySelectorAll<HTMLImageElement>('img')]
      .filter(img => isVisible(img) && (!img.complete || img.naturalWidth === 0))
      .length;

    let reason: string | undefined;
    if (phase !== 'live') reason = `Connection phase is ${phase ?? 'unknown'}.`;
    else if (exp.projectId && projectId !== exp.projectId) reason = `Waiting for project ${exp.projectId} (shown: ${projectId ?? 'none'}).`;
    else if (exp.projectId && !snapshotLoaded) reason = 'Waiting for project snapshot.';
    else if (exp.page && currentPage !== exp.page) reason = `Waiting for page ${exp.page} (shown: ${currentPage ?? 'none'}).`;
    else if (exp.compositionId && compositionId !== exp.compositionId) reason = `Waiting for layout ${exp.compositionId} (shown: ${compositionId ?? 'none'}).`;
    else if (exp.compositionVersion !== undefined && (compositionVersion === null || compositionVersion < exp.compositionVersion)) {
      reason = `Waiting for layout version >= ${exp.compositionVersion} (shown: ${compositionVersion ?? 'none'}).`;
    } else if (exp.replayAt !== undefined && exp.replayAt !== null && replayAt !== exp.replayAt) {
      reason = `Waiting for replayAt ${exp.replayAt} (shown: ${replayAt ?? 'now'}).`;
    } else if (exp.replayAt === null && replayAt !== null) {
      reason = `Waiting for replay to return to now (shown: ${replayAt}).`;
    } else if (exp.minViews !== undefined && visibleViews.length < exp.minViews) {
      reason = `Waiting for at least ${exp.minViews} visible view(s) (shown: ${visibleViews.length}).`;
    } else if (exp.viewIds?.length) {
      const present = new Set(visibleViews.map(v => v.id));
      const missing = exp.viewIds.filter(id => !present.has(id));
      if (missing.length) reason = `Waiting for view(s): ${missing.join(', ')}.`;
    }

    if (!reason && unsettledSet.size > 0) reason = `Views still loading: ${[...unsettledSet].join(', ')}.`;
    if (!reason && visibleLoading.length > 0) reason = `${visibleLoading.length} loading indicator(s) still visible.`;
    if (!reason && pendingImages > 0) reason = `${pendingImages} image(s) still decoding.`;

    return {
      ready: !reason,
      phase,
      page: currentPage,
      projectId,
      snapshotLoaded,
      compositionId,
      compositionVersion,
      replayAt,
      visibleViews,
      unsettledViews: [...unsettledSet],
      pendingImages,
      loadingNodes: visibleLoading.length,
      reason,
    };
  }, expect);
}

// Deterministic Paint-Settled Barrier: waits until Rho reports live state, expected layout/views
// are mounted and non-loading, webfonts and images have decoded, and view rectangles stay stable
// across two consecutive animation frames.
export async function waitForRhoSettled(
  page: Page,
  expect: SettleExpectation = {},
  timeoutMs: number = captureLimits.settleTimeoutMs,
): Promise<SettleResult> {
  const started = Date.now();
  const deadline = started + Math.max(250, timeoutMs);
  let last: ProbeSnapshot | null = null;
  let lastGeometry = '';

  while (Date.now() <= deadline) {
    last = await probePage(page, expect);
    if (last.ready) {
      // Confirm webfonts, image decode and geometry stability across two animation frames.
      await page.evaluate(async () => {
        await document.fonts.ready;
        const imgs = [...document.querySelectorAll<HTMLImageElement>('#main img')];
        await Promise.all(imgs.map(img => (img.complete && typeof img.decode === 'function' ? img.decode().catch(() => {}) : Promise.resolve())));
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      });
      const after = await probePage(page, expect);
      const geometry = after.visibleViews.map(v => `${v.id}:${v.rect}`).join('|');
      const beforeGeometry = last.visibleViews.map(v => `${v.id}:${v.rect}`).join('|');
      last = after;
      if (after.ready && geometry === beforeGeometry && (lastGeometry === '' || geometry === lastGeometry)) {
        return {
          settled: true,
          settledMs: Date.now() - started,
          phase: after.phase,
          page: after.page,
          compositionId: after.compositionId,
          compositionVersion: after.compositionVersion,
          replayAt: after.replayAt,
          visibleViews: after.visibleViews.map(({ id, component, state, width, height, empty, hasText, hasSvgOrCanvas, hasImg }) => ({ id, component, state, width, height, empty, hasText, hasSvgOrCanvas, hasImg })),
          unsettledViews: [],
          pendingImages: 0,
          loadingNodes: 0,
        };
      }
      lastGeometry = geometry;
    } else {
      lastGeometry = '';
    }
    await new Promise(resolve => setTimeout(resolve, 60));
  }

  const final = last ?? await probePage(page, expect);
  return {
    settled: false,
    settledMs: Date.now() - started,
    phase: final.phase,
    page: final.page,
    compositionId: final.compositionId,
    compositionVersion: final.compositionVersion,
    replayAt: final.replayAt,
    visibleViews: final.visibleViews.map(({ id, component, state, width, height, empty, hasText, hasSvgOrCanvas, hasImg }) => ({ id, component, state, width, height, empty, hasText, hasSvgOrCanvas, hasImg })),
    unsettledViews: final.unsettledViews,
    pendingImages: final.pendingImages,
    loadingNodes: final.loadingNodes,
    reason: final.reason ?? `Timed out after ${timeoutMs} ms waiting for views to settle.`,
  };
}
