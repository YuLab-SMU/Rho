import { useEffect, useRef } from 'react';
import type { BrowserClient } from '../src/browser.js';
import { extractVisualTreeInBrowser } from '../src/visual/dom-probe.js';
import type { VisualChrome, VisualPage, VisualPanel, VisualSessionAddress, VisualWindowRole } from '../src/visual/types.js';
import { installVisualBridgeGlobals } from './visual-bridge.js';

const tabStorageKey = 'rho.visual.tab.v1';

function getVisualTabId(override?: string | null, role?: VisualWindowRole): string {
  if (override && /^[A-Za-z0-9._:@-]{4,64}$/.test(override)) return override;
  const key = role === 'companion' ? 'rho.visual.tab.companion.v1' : tabStorageKey;
  try {
    const existing = sessionStorage.getItem(key);
    if (existing && /^[A-Za-z0-9._:@-]{4,64}$/.test(existing)) return existing;
    const created = 'tab-' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    sessionStorage.setItem(key, created);
    return created;
  } catch {
    return 'tab-' + Math.random().toString(36).slice(2, 14);
  }
}

export interface VisualLensSyncOptions {
  enabled: boolean;
  client: BrowserClient | null;
  projectId: string | null;
  page: VisualPage;
  workspace?: string | null;
  conversationId?: string | null;
  panel?: VisualPanel;
  replayAt?: number | null;
  chrome: VisualChrome;
  windowRole?: VisualWindowRole;
  tabIdOverride?: string | null;
  note?: string | null;
  lines?: string | null;
  revisionKey: string;
}

// Debounced live browser session sync for Agent Visual Lens.
// Only runs for `browser:local` tabs on loopback; never runs for narrowed `--pair` links
// and never runs inside headless capture/visual render tabs (`navigator.webdriver` guard
// prevents the server's own warm headless renderer from overwriting the human's live tab!).
export function useVisualLensSync(opts: VisualLensSyncOptions): void {
  const { enabled, client, projectId, page, workspace, conversationId, panel, replayAt, chrome, windowRole, tabIdOverride, note, lines, revisionKey } = opts;
  const tabIdRef = useRef<string>('');
  if (typeof window !== 'undefined') {
    const desired = tabIdOverride && /^[A-Za-z0-9._:@-]{4,64}$/.test(tabIdOverride) ? tabIdOverride : null;
    if (desired) tabIdRef.current = desired;
    else if (!tabIdRef.current) tabIdRef.current = getVisualTabId(null, windowRole);
  }

  const latestRef = useRef(opts);
  latestRef.current = opts;
  const inflightRef = useRef(false);
  const triggerRef = useRef<((delayMs?: number) => void) | null>(null);

  useEffect(() => {
    installVisualBridgeGlobals();
    // Critical guard: the server's own headless visual renderer marks `window.__rhoVisualRenderer = true`
    // so it never overwrites the person's interactive browser session in VisualSessionStore.
    const isServerRenderer = Boolean((window as unknown as { __rhoVisualRenderer?: boolean }).__rhoVisualRenderer);
    if (!enabled || !client || !projectId || typeof window === 'undefined' || isServerRenderer) {
      triggerRef.current = null;
      return;
    }

    let disposed = false;
    let debounceTimer: number | null = null;
    let maxWaitTimer: number | null = null;
    let lastSignature = '';
    let lastSentAt = 0;

    const push = async (visibleOverride?: boolean, force = false) => {
      if (disposed || inflightRef.current) return;
      const cur = latestRef.current;
      if (!cur.enabled || !cur.client || !cur.projectId) return;
      if (debounceTimer !== null) { window.clearTimeout(debounceTimer); debounceTimer = null; }
      if (maxWaitTimer !== null) { window.clearTimeout(maxWaitTimer); maxWaitTimer = null; }
      const visible = visibleOverride ?? (document.visibilityState === 'visible');
      inflightRef.current = true;
      try {
        const tree = visible ? await extractVisualTreeInBrowser({ maxNodes: 160, maxFrames: 4, frameProbeTimeoutMs: 150 }) : undefined;
        if (disposed) return;

        const address: VisualSessionAddress = {
          page: cur.page,
          ...(cur.workspace ? { workspace: cur.workspace } : {}),
          ...(cur.conversationId ? { conversationId: cur.conversationId } : {}),
          ...(cur.panel ? { panel: cur.panel } : {}),
          ...(cur.replayAt !== undefined && cur.replayAt !== null ? { replayAt: cur.replayAt } : {}),
          chrome: cur.chrome,
          ...(tree?.activeViewId ? { activeViewId: tree.activeViewId } : {}),
          ...(cur.note ? { note: cur.note } : {}),
          ...(cur.lines ? { lines: cur.lines } : {}),
        };

        const viewport = {
          width: Math.min(1920, Math.max(320, Math.round(window.innerWidth || 1280))),
          height: Math.min(1600, Math.max(240, Math.round(window.innerHeight || 800))),
          dpr: Math.min(2, Math.max(1, Number(window.devicePixelRatio) || 1)),
        };

        const rootEl = document.documentElement;
        const palette = rootEl.dataset.rhoTheme || undefined;
        const rawScheme = rootEl.dataset.rhoScheme;
        const scheme: 'light' | 'dark' | undefined = rawScheme === 'dark' ? 'dark' : rawScheme === 'light' ? 'light' : undefined;
        const theme = palette || scheme ? { ...(palette ? { palette } : {}), ...(scheme ? { scheme } : {}) } : undefined;

        const payload = {
          projectId: cur.projectId,
          tabId: tabIdRef.current,
          ...(cur.windowRole ? { windowRole: cur.windowRole } : {}),
          visible,
          viewport,
          ...(theme ? { theme } : {}),
          address,
          ...(tree ? { tree } : {}),
        };

        // Deduplicate identical consecutive payloads unless a keepalive refresh is due.
        const signature = JSON.stringify({ visible, viewport, theme, address, shadows: tree?.shadowRootCount, frames: tree?.frameCount, panes: tree?.panes.map(p => [p.id, p.state, p.rect, p.alerts, p.summary]), alerts: tree?.alerts, overlays: tree?.overlays, stickyNotes: tree?.stickyNotes });
        const nowMs = Date.now();
        if (!force && signature === lastSignature && nowMs - lastSentAt < 12_000) return;

        await cur.client.call('visual.session.sync', payload);
        lastSignature = signature;
        lastSentAt = nowMs;
      } catch {
        // Silent best-effort observation: never surface sync errors to the user UI.
      } finally {
        inflightRef.current = false;
      }
    };

    const schedule = (delayMs = 300) => {
      if (disposed) return;
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        void push(undefined, false);
      }, delayMs);
      // Guarantee bounded flush under continuous interaction/scroll streams.
      if (maxWaitTimer === null) {
        maxWaitTimer = window.setTimeout(() => {
          maxWaitTimer = null;
          void push(undefined, false);
        }, Math.max(delayMs, 800));
      }
    };
    triggerRef.current = schedule;

    // Initial sync quickly after the page settles.
    schedule(120);

    const onVisibility = () => { void push(document.visibilityState === 'visible', true); };
    const onResize = () => schedule(300);
    const onFocusIn = () => schedule(200);
    const onClick = () => schedule(200);
    const onScroll = () => schedule(400);

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('resize', onResize);
    window.addEventListener('focusin', onFocusIn, true);
    window.addEventListener('click', onClick, true);
    window.addEventListener('scroll', onScroll, true);

    const heartbeat = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void push(true, true);
      }
    }, 15_000);

    return () => {
      disposed = true;
      triggerRef.current = null;
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      if (maxWaitTimer !== null) window.clearTimeout(maxWaitTimer);
      window.clearInterval(heartbeat);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('focusin', onFocusIn, true);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [enabled, client, projectId]);

  useEffect(() => {
    triggerRef.current?.(160);
  }, [revisionKey]);
}
