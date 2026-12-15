import { createHash } from 'node:crypto';
import type { Browser, BrowserContext, CDPSession, Page } from 'playwright-core';
import { attachDiagnostics, buildHashFragment, buildTargetUrl, launchCaptureBrowser } from '../capture/browser.js';
import { redactText } from '../capture/manifest.js';
import { waitForRhoSettled } from '../capture/settled.js';
import { CaptureError, type SettleExpectation } from '../capture/types.js';
import { probeVisualPage } from './probe.js';
import {
  visualLimits,
  type VisualAddress,
  type VisualImageFormat,
  type VisualImagePayload,
  type VisualLimits,
  type VisualTheme,
  type VisualTree,
  type VisualViewport,
} from './types.js';

export interface RenderRequest {
  baseUrl: string;
  address: VisualAddress;
  cropView?: string;
  viewport: VisualViewport;
  theme?: VisualTheme;
  format: VisualImageFormat;
  maxWidth: number;
  captureImage: boolean;
  extractTree: boolean;
  settleTimeoutMs?: number;
  extraRedactPrefixes?: string[];
  browserChoice?: string;
}

export interface RenderResult {
  settled: boolean;
  settledMs: number;
  warmHit: boolean;
  browserName: string;
  tree?: VisualTree;
  image?: VisualImagePayload;
  imageOmittedReason?: string;
  partial: boolean;
  partialReason?: string;
  diagnostics: {
    browser: string;
    warmHit: boolean;
    pageErrors: string[];
    consoleErrors: string[];
    httpErrorsTotal: number;
  };
}

interface WarmSlot {
  browser: Browser;
  browserName: string;
  context: BrowserContext;
  page: Page;
  cdp: CDPSession;
  dpr: number;
  viewport: { width: number; height: number };
  loadedOrigin: string | null;
  getDiagnostics: () => ReturnType<ReturnType<typeof attachDiagnostics>>;
}

// Single-page warm headless Chromium pool with bounded concurrency and idle auto-eviction.
// Uses zero Chromium RAM until first visual render request, reuses the loaded SPA for ~200-350ms
// repeat renders, and closes automatically after idleTtlMs.
export class VisualRenderer {
  readonly limits: VisualLimits;
  private warm: WarmSlot | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private activeOrQueued = 0;
  private tail: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(limits: Partial<VisualLimits> = {}) {
    this.limits = { ...visualLimits, ...limits };
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleClose(): void {
    this.clearIdleTimer();
    if (!this.warm || this.closed) return;
    this.idleTimer = setTimeout(() => {
      void this.disposeWarm();
    }, this.limits.idleTtlMs);
    this.idleTimer.unref();
  }

  private async disposeWarm(): Promise<void> {
    this.clearIdleTimer();
    const slot = this.warm;
    this.warm = null;
    if (!slot) return;
    await slot.cdp.detach().catch(() => {});
    await slot.context.close().catch(() => {});
    await slot.browser.close().catch(() => {});
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.disposeWarm();
  }

  isWarm(): boolean {
    return Boolean(this.warm && this.warm.browser.isConnected() && !this.warm.page.isClosed());
  }

  private async ensureWarmSlot(viewport: VisualViewport, browserChoice?: string): Promise<{ slot: WarmSlot; warmHit: boolean }> {
    this.clearIdleTimer();
    if (this.warm && this.warm.browser.isConnected() && !this.warm.page.isClosed()) {
      // Reuse the live browser; only recreate the lightweight context if DPR changed.
      if (this.warm.dpr !== viewport.dpr) {
        const { browser, browserName } = this.warm;
        await this.warm.cdp.detach().catch(() => {});
        await this.warm.context.close().catch(() => {});
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.dpr,
        });
        await context.addInitScript(() => { (window as unknown as { __rhoVisualRenderer?: boolean }).__rhoVisualRenderer = true; });
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        const getDiagnostics = attachDiagnostics(page);
        this.warm = {
          browser,
          browserName,
          context,
          page,
          cdp,
          dpr: viewport.dpr,
          viewport: { width: viewport.width, height: viewport.height },
          loadedOrigin: null,
          getDiagnostics,
        };
        return { slot: this.warm, warmHit: true };
      }

      if (this.warm.viewport.width !== viewport.width || this.warm.viewport.height !== viewport.height) {
        await this.warm.page.setViewportSize({ width: viewport.width, height: viewport.height });
        this.warm.viewport = { width: viewport.width, height: viewport.height };
      }
      return { slot: this.warm, warmHit: true };
    }

    await this.disposeWarm();
    const { browser, name: browserName } = await launchCaptureBrowser(browserChoice ?? 'auto');
    browser.once('disconnected', () => {
      if (this.warm?.browser === browser) {
        this.warm = null;
        this.clearIdleTimer();
      }
    });
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: viewport.dpr,
    });
    await context.addInitScript(() => { (window as unknown as { __rhoVisualRenderer?: boolean }).__rhoVisualRenderer = true; });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const getDiagnostics = attachDiagnostics(page);
    this.warm = {
      browser,
      browserName,
      context,
      page,
      cdp,
      dpr: viewport.dpr,
      viewport: { width: viewport.width, height: viewport.height },
      loadedOrigin: null,
      getDiagnostics,
    };
    return { slot: this.warm, warmHit: false };
  }

  async render(request: RenderRequest): Promise<RenderResult> {
    if (this.closed) {
      throw new CaptureError('failed', 'Visual renderer is closed.', 'Restart the Rho service to re-enable visual rendering.');
    }
    if (this.activeOrQueued >= this.limits.maxConcurrentRenders) {
      throw new CaptureError(
        'busy',
        `Visual renderer concurrency limit reached (maxConcurrentRenders = ${this.limits.maxConcurrentRenders}).`,
        'Wait for the in-flight visual read to complete or request mode="tree" for cached live-session structure.',
      );
    }

    this.activeOrQueued += 1;
    const waitTicket = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(resolve => { release = resolve; });

    try {
      // Bound wait in the queue so callers never hang indefinitely behind a slow render.
      let timedOut = false;
      await Promise.race([
        waitTicket,
        new Promise<void>((_, reject) => {
          const t = setTimeout(() => {
            timedOut = true;
            reject(new CaptureError(
              'busy',
              `Visual render timed out waiting in queue (${this.limits.queueTimeoutMs} ms).`,
              'Retry shortly or call visual.read with mode="tree".',
            ));
          }, this.limits.queueTimeoutMs);
          t.unref();
        }),
      ]);
      if (timedOut) {
        throw new CaptureError('busy', 'Visual render queue wait exceeded.', 'Retry shortly.');
      }

      return await this.runSerialized(request);
    } finally {
      this.activeOrQueued = Math.max(0, this.activeOrQueued - 1);
      release();
      if (this.activeOrQueued === 0) {
        this.scheduleIdleClose();
      }
    }
  }

  /**
   * Renders a self-contained zero-chrome HTML contact sheet on a temporary page inside the warm
   * Chromium context so `slot.page` (the loaded Rho WebUI SPA) stays warm and untouched.
   */
  async renderHtml(options: {
    html: string;
    viewport: VisualViewport;
    format: VisualImageFormat;
    maxWidth: number;
    browserChoice?: string;
  }): Promise<{ image?: VisualImagePayload; imageOmittedReason?: string; warmHit: boolean; browserName: string }> {
    if (this.closed) {
      throw new CaptureError('failed', 'Visual renderer is closed.', 'Restart the Rho service to re-enable visual rendering.');
    }
    if (this.activeOrQueued >= this.limits.maxConcurrentRenders) {
      throw new CaptureError('busy', `Visual renderer concurrency limit reached (maxConcurrentRenders = ${this.limits.maxConcurrentRenders}).`, 'Retry shortly.');
    }
    this.activeOrQueued += 1;
    const waitTicket = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(resolve => { release = resolve; });
    try {
      await Promise.race([
        waitTicket,
        new Promise<void>((_, reject) => {
          const t = setTimeout(() => reject(new CaptureError('busy', 'Visual render queue wait exceeded.', 'Retry shortly.')), this.limits.queueTimeoutMs);
          t.unref();
        }),
      ]);
      const { slot, warmHit } = await this.ensureWarmSlot(options.viewport, options.browserChoice);
      const scanPage = await slot.context.newPage();
      const scanCdp = await slot.context.newCDPSession(scanPage);
      try {
        await scanPage.setViewportSize({ width: options.viewport.width, height: options.viewport.height });
        await scanPage.setContent(options.html, { waitUntil: 'load', timeout: 8000 });
        const captured = await this.captureBoundedImage(scanPage, scanCdp, {
          baseUrl: 'about:blank',
          address: { projectId: 'scan' },
          viewport: options.viewport,
          format: options.format,
          maxWidth: options.maxWidth,
          captureImage: true,
          extractTree: false,
        });
        return {
          ...(captured.image ? { image: captured.image } : {}),
          ...(captured.omittedReason ? { imageOmittedReason: captured.omittedReason } : {}),
          warmHit,
          browserName: slot.browserName,
        };
      } finally {
        await scanCdp.detach().catch(() => {});
        await scanPage.close().catch(() => {});
      }
    } finally {
      this.activeOrQueued = Math.max(0, this.activeOrQueued - 1);
      release();
      if (this.activeOrQueued === 0) this.scheduleIdleClose();
    }
  }

  private async runSerialized(request: RenderRequest): Promise<RenderResult> {
    const { slot, warmHit } = await this.ensureWarmSlot(request.viewport, request.browserChoice);
    const { page, cdp, browserName } = slot;
    const targetUrl = buildTargetUrl(request.baseUrl, request.address);
    const targetOrigin = new URL(targetUrl).origin;
    const targetHash = buildHashFragment(request.address);

    // Sync color-scheme emulation & Rho theme storage when provided by a live human tab.
    if (request.theme?.scheme) {
      await page.emulateMedia({ colorScheme: request.theme.scheme }).catch(() => {});
    }

    const canReuseLoadedApp = warmHit && slot.loadedOrigin === targetOrigin && await page.evaluate(() => Boolean(document.querySelector('.application'))).catch(() => false);

    if (canReuseLoadedApp) {
      if (request.theme?.palette || request.theme?.scheme) {
        await page.evaluate((theme: VisualTheme) => {
          if (theme.palette) document.documentElement.dataset.rhoTheme = theme.palette;
          if (theme.scheme) document.documentElement.dataset.rhoScheme = theme.scheme;
          try {
            const raw = localStorage.getItem('rho.theme.v1');
            const parsed = raw ? JSON.parse(raw) : {};
            const next = {
              ...parsed,
              ...(theme.palette ? { theme: theme.palette } : {}),
              ...(theme.scheme ? { mode: theme.scheme } : {}),
            };
            localStorage.setItem('rho.theme.v1', JSON.stringify(next));
          } catch { /* ignore storage errors */ }
        }, request.theme).catch(() => {});
      }
      await page.evaluate((h: string) => {
        if (location.hash === h) {
          window.dispatchEvent(new HashChangeEvent('hashchange'));
        } else {
          location.hash = h;
        }
      }, targetHash);
    } else {
      if (request.theme?.palette || request.theme?.scheme) {
        await page.addInitScript((theme: VisualTheme) => {
          try {
            localStorage.setItem('rho.theme.v1', JSON.stringify({
              ...(theme.palette ? { theme: theme.palette } : {}),
              ...(theme.scheme ? { mode: theme.scheme } : {}),
            }));
          } catch { /* ignore */ }
        }, request.theme).catch(() => {});
      }
      try {
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
        slot.loadedOrigin = targetOrigin;
      } catch (error) {
        slot.loadedOrigin = null;
        throw new CaptureError(
          'unreachable',
          `Could not open Rho WebUI at ${targetOrigin}: ${String((error as Error)?.message ?? error).split('\n')[0]}`,
          'Verify that the local Rho service is responding on loopback.',
        );
      }
    }

    const expect: SettleExpectation = {
      projectId: request.address.projectId,
      ...(request.address.page ? { page: request.address.page } : {}),
      ...(request.address.workspace ? { compositionId: request.address.workspace } : {}),
      ...(request.address.view ? { viewIds: [request.address.view] } : {}),
      ...(request.address.replayAt !== undefined ? { replayAt: request.address.replayAt } : {}),
    };
    const settle = await waitForRhoSettled(page, expect, request.settleTimeoutMs ?? this.limits.settleTimeoutMs);

    const extraPrefixes = request.extraRedactPrefixes ?? [];
    let tree: VisualTree | undefined;
    if (request.extractTree) {
      tree = await probeVisualPage(
        page,
        {
          maxNodes: this.limits.maxNodes,
          maxFrames: this.limits.maxFrames,
          frameProbeTimeoutMs: this.limits.frameProbeTimeoutMs,
          ...(request.cropView ? { viewId: request.cropView } : {}),
        },
        extraPrefixes,
        this.limits.maxTreeBytes,
      );
    }

    let image: VisualImagePayload | undefined;
    let imageOmittedReason: string | undefined;
    let partial = !settle.settled;
    let partialReason = settle.settled ? undefined : settle.reason;

    if (request.captureImage) {
      const captured = await this.captureBoundedImage(page, cdp, request);
      if (captured.image) {
        image = captured.image;
      } else if (captured.omittedReason) {
        imageOmittedReason = captured.omittedReason;
        partial = true;
        partialReason = partialReason ?? captured.omittedReason;
      }
    }

    const diag = slot.getDiagnostics();
    return {
      settled: settle.settled,
      settledMs: settle.settledMs,
      warmHit,
      browserName,
      ...(tree ? { tree } : {}),
      ...(image ? { image } : {}),
      ...(imageOmittedReason ? { imageOmittedReason } : {}),
      partial,
      ...(partialReason ? { partialReason } : {}),
      diagnostics: {
        browser: browserName,
        warmHit,
        pageErrors: diag.pageErrors.map(e => redactText(e, extraPrefixes)),
        consoleErrors: diag.consoleErrors.map(e => redactText(e, extraPrefixes)),
        httpErrorsTotal: diag.httpErrorsTotal,
      },
    };
  }

  private async captureBoundedImage(
    page: Page,
    cdp: CDPSession,
    request: RenderRequest,
  ): Promise<{ image?: VisualImagePayload; omittedReason?: string }> {
    let clipX = 0;
    let clipY = 0;
    let clipWidth = request.viewport.width;
    let clipHeight = request.viewport.height;

    if (request.cropView) {
      const escaped = request.cropView.replace(/"/g, '\\"');
      const locator = page.locator(`[data-rho-view-id="${escaped}"]`).first();
      const box = await locator.boundingBox().catch(() => null);
      if (!box || box.width <= 0 || box.height <= 0) {
        return {
          omittedReason: `Requested view "${request.cropView}" is not visible on screen.`,
        };
      }
      clipX = Math.max(0, box.x);
      clipY = Math.max(0, box.y);
      clipWidth = Math.max(1, Math.min(request.viewport.width - clipX, box.width));
      clipHeight = Math.max(1, Math.min(request.viewport.height - clipY, box.height));
    }

    const targetMaxWidth = Math.min(this.limits.maxWidth, Math.max(this.limits.minWidth, request.maxWidth));
    const effectiveScale = clipWidth * request.viewport.dpr > targetMaxWidth
      ? Math.max(0.25, targetMaxWidth / (clipWidth * request.viewport.dpr))
      : 1;

    const encode = async (
      format: 'webp' | 'png' | 'jpeg',
      quality: number | undefined,
      scale: number,
    ): Promise<{ dataBase64: string; bytes: number; width: number; height: number; mimeType: 'image/webp' | 'image/png' | 'image/jpeg' }> => {
      const res = await cdp.send('Page.captureScreenshot', {
        format,
        ...(format !== 'png' && quality !== undefined ? { quality } : {}),
        fromSurface: true,
        clip: {
          x: clipX,
          y: clipY,
          width: clipWidth,
          height: clipHeight,
          scale,
        },
      });
      const buf = Buffer.from(res.data, 'base64');
      const mimeType: 'image/webp' | 'image/png' | 'image/jpeg' =
        format === 'webp' ? 'image/webp' : format === 'jpeg' ? 'image/jpeg' : 'image/png';
      return {
        dataBase64: res.data,
        bytes: buf.byteLength,
        width: Math.max(1, Math.round(clipWidth * request.viewport.dpr * scale)),
        height: Math.max(1, Math.round(clipHeight * request.viewport.dpr * scale)),
        mimeType,
      };
    };

    let format: 'webp' | 'png' | 'jpeg' = request.format;
    let fallbackFrom: string | undefined;
    let shot: Awaited<ReturnType<typeof encode>>;

    try {
      shot = await encode(format, format === 'webp' ? this.limits.webpQuality : undefined, effectiveScale);
    } catch {
      // Fallback to PNG if a Chromium build rejects WebP encoding.
      fallbackFrom = format;
      format = 'png';
      shot = await encode('png', undefined, effectiveScale);
    }

    // Automatically degrade oversized PNG -> WebP -> downscaled WebP before ever giving up.
    if (shot.bytes > this.limits.maxImageBytes && format === 'png') {
      try {
        const degraded = await encode('webp', this.limits.webpFallbackQuality, effectiveScale);
        fallbackFrom = 'png';
        format = 'webp';
        shot = degraded;
      } catch { /* keep trying below */ }
    }
    if (shot.bytes > this.limits.maxImageBytes) {
      try {
        const smallerScale = Math.max(0.25, effectiveScale * 0.65);
        const degraded = await encode('webp', 68, smallerScale);
        fallbackFrom = fallbackFrom ?? request.format;
        format = 'webp';
        shot = degraded;
      } catch { /* ignore */ }
    }
    if (shot.bytes > this.limits.maxImageBytes) {
      return {
        omittedReason: `Rendered image (${shot.bytes} bytes) exceeded maxImageBytes (${this.limits.maxImageBytes}); structured visual tree preserved.`,
      };
    }

    const sha256 = createHash('sha256').update(Buffer.from(shot.dataBase64, 'base64')).digest('hex');
    return {
      image: {
        mimeType: shot.mimeType,
        format,
        width: shot.width,
        height: shot.height,
        bytes: shot.bytes,
        sha256,
        dataBase64: shot.dataBase64,
        ...(fallbackFrom && fallbackFrom !== format ? { fallbackFrom } : {}),
      },
    };
  }
}
