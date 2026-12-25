import type { FigureAsk } from '@rho-workspace/plugin-figures/ui';
import type { Language } from './explore.js';

// Cross-browser-window coordinator for Studio tear-off, companion view leases,
// screen-space cross-window drag/dock, and Companion -> Primary action routing.
//
// Design invariants:
// - One canonical `compositionId` stays with the owner (`Compositions`); companion
//   windows lease subsets of view IDs at runtime without mutating `Compositions.protect()`.
// - A departing page releases on pagehide. A crash without that event falls
//   back to LEASE_TTL_MS. Both return views without changing their protection.
// - Never emits OS notifications, sounds, or unsolicited focus stealing; window focus only
//   occurs on explicit user clicks ("Focus Window 2" / "Dock back").

export type WindowRole = 'primary' | 'companion';

export interface WindowBounds {
  screenX: number;
  screenY: number;
  width: number;
  height: number;
}

export interface WindowLease {
  windowId: string;
  role: WindowRole;
  projectId: string;
  compositionId: string;
  viewIds: string[];
  // Explicitly reopened here as well. These do not take a tab away from its original window.
  sharedViewIds?: string[];
  visible: boolean;
  bounds: WindowBounds;
  viewportOffset: { x: number; y: number } | null;
  hasAgentPanel: boolean;
  hasNotebook: boolean;
  updatedAt: number;
}

// A heartbeat renews the lease even when nothing about its presentation changed.
function samePeer(a: WindowLease | undefined, b: WindowLease): boolean {
  if (!a || Date.now() - a.updatedAt > LEASE_TTL_MS) return false;
  const sameIds = (x: string[] = [], y: string[] = []) => x.length === y.length && x.every((id, i) => id === y[i]);
  return a.role === b.role && a.visible === b.visible && a.hasAgentPanel === b.hasAgentPanel && a.hasNotebook === b.hasNotebook
    && sameIds(a.viewIds, b.viewIds) && sameIds(a.sharedViewIds, b.sharedViewIds)
    && a.bounds?.screenX === b.bounds?.screenX && a.bounds?.screenY === b.bounds?.screenY
    && a.bounds?.width === b.bounds?.width && a.bounds?.height === b.bounds?.height
    && a.viewportOffset?.x === b.viewportOffset?.x && a.viewportOffset?.y === b.viewportOffset?.y;
}

export interface CrossWindowDragItem {
  kind: 'view' | 'group';
  id: string;
  viewIds: string[];
  label: string;
}

export type RoutedAction =
  | { type: 'draft-agent'; projectId: string; message: string }
  | { type: 'ask-agent'; ask: FigureAsk }
  | { type: 'explore'; path: string; language: Language; script: { dirty: boolean } | null }
  | { type: 'show-cell'; cellId: string; notebook: string | null }
  | { type: 'show-plot'; cellId: string; plot: number }
  | { type: 'open-object'; language: Language; name: string; notebook?: string }
  | { type: 'open-conversation'; conversationId: string };

export type WindowBusMessage =
  | { kind: 'lease.announce'; lease: WindowLease }
  | { kind: 'lease.release'; windowId: string; projectId: string; compositionId: string }
  | { kind: 'lease.ping'; fromWindowId: string; projectId: string; compositionId: string }
  | { kind: 'views.adopt'; fromWindowId: string; targetWindowId: string; projectId: string; compositionId: string; viewIds: string[]; focusViewId?: string }
  | { kind: 'views.dock-back'; fromWindowId: string; projectId: string; compositionId: string; viewIds: string[]; focusViewId?: string }
  | { kind: 'views.dock-all'; fromWindowId: string; targetWindowId?: string; projectId: string; compositionId: string }
  | { kind: 'window.focus'; fromWindowId: string; targetWindowId: string; projectId: string; compositionId: string; viewId?: string }
  | { kind: 'drag.start'; fromWindowId: string; projectId: string; compositionId: string; item: CrossWindowDragItem }
  | { kind: 'drag.move'; fromWindowId: string; projectId: string; compositionId: string; item: CrossWindowDragItem; screenX: number; screenY: number }
  | { kind: 'drag.hover'; fromWindowId: string; targetWindowId: string; projectId: string; compositionId: string; hit: boolean }
  | { kind: 'drag.drop'; fromWindowId: string; targetWindowId: string; projectId: string; compositionId: string; item: CrossWindowDragItem; screenX: number; screenY: number }
  | { kind: 'drag.cancel'; fromWindowId: string; projectId: string; compositionId: string }
  | { kind: 'action.route'; fromWindowId: string; projectId: string; compositionId: string; action: RoutedAction };

export const WINDOW_BUS_CHANNEL = 'rho.window-bus.v1';
export const LEASE_TTL_MS = 4_500;
export const LEASE_HEARTBEAT_MS = 1_200;

const WINDOW_ID_KEY = 'rho.window.id.v1';
const LEASE_STORAGE_PREFIX = 'rho.window.leases.v1:';
const LAST_COMPANION_PREFIX = 'rho.companion.last.v1:';

function leaseStorageKey(projectId: string, compositionId: string): string {
  return `${LEASE_STORAGE_PREFIX}${projectId}:${compositionId}`;
}

function lastCompanionKey(projectId: string, compositionId: string): string {
  return `${LAST_COMPANION_PREFIX}${projectId}:${compositionId}`;
}

export function getWindowId(override?: string | null): string {
  if (override && /^[A-Za-z0-9._-]{4,64}$/.test(override)) {
    try { sessionStorage.setItem(WINDOW_ID_KEY, override); } catch {}
    return override;
  }
  try {
    const existing = sessionStorage.getItem(WINDOW_ID_KEY);
    if (existing && /^[A-Za-z0-9._-]{4,64}$/.test(existing)) return existing;
    const created = 'win-' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    sessionStorage.setItem(WINDOW_ID_KEY, created);
    return created;
  } catch {
    return 'win-' + Math.random().toString(36).slice(2, 12);
  }
}

export function newCompanionWindowId(): string {
  return 'win-' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
}

// Track live viewport-to-screen offset on pointer events so screen coordinates
// map accurately into client coordinates across browsers and multi-monitor DPI scaling.
let calibratedOffset: { x: number; y: number } | null = null;
let screenCoordsUnavailable = false;
let calibrationInstalled = false;

export function installScreenCalibration(): void {
  if (calibrationInstalled || typeof window === 'undefined') return;
  calibrationInstalled = true;
  const onPointer = (ev: PointerEvent | MouseEvent) => {
    // Linux Wayland Chromium sometimes reports screenX === 0 && screenY === 0 for all events.
    if (ev.screenX === 0 && ev.screenY === 0 && (ev.clientX !== 0 || ev.clientY !== 0)) {
      screenCoordsUnavailable = true;
      return;
    }
    screenCoordsUnavailable = false;
    calibratedOffset = { x: ev.screenX - ev.clientX, y: ev.screenY - ev.clientY };
  };
  window.addEventListener('pointermove', onPointer, { passive: true, capture: true });
  window.addEventListener('pointerdown', onPointer, { passive: true, capture: true });
}

export function getViewportOffset(): { x: number; y: number } | null {
  if (typeof window === 'undefined' || screenCoordsUnavailable) return null;
  if (calibratedOffset) return calibratedOffset;
  const sx = typeof window.screenX === 'number' ? window.screenX : 0;
  const sy = typeof window.screenY === 'number' ? window.screenY : 0;
  const chromeTop = Math.max(0, (window.outerHeight || 0) - (window.innerHeight || 0));
  const chromeLeft = Math.max(0, Math.round(((window.outerWidth || 0) - (window.innerWidth || 0)) / 2));
  return { x: sx + chromeLeft, y: sy + chromeTop };
}

export function getWindowBounds(): WindowBounds {
  if (typeof window === 'undefined') return { screenX: 0, screenY: 0, width: 1200, height: 860 };
  return {
    screenX: typeof window.screenX === 'number' ? window.screenX : 0,
    screenY: typeof window.screenY === 'number' ? window.screenY : 0,
    width: window.outerWidth || window.innerWidth || 1200,
    height: window.outerHeight || window.innerHeight || 860,
  };
}

export function screenToClient(screenX: number, screenY: number): { clientX: number; clientY: number } | null {
  const offset = getViewportOffset();
  if (!offset) return null;
  return { clientX: screenX - offset.x, clientY: screenY - offset.y };
}

export function readStoredLeases(projectId: string, compositionId: string, nowMs = Date.now()): WindowLease[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(leaseStorageKey(projectId, compositionId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Record<string, WindowLease>;
    if (!parsed || typeof parsed !== 'object') return [];
    return Object.values(parsed).filter(
      lease => lease && typeof lease.windowId === 'string' && nowMs - lease.updatedAt <= LEASE_TTL_MS,
    );
  } catch {
    return [];
  }
}

function writeStoredLease(lease: WindowLease): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const key = leaseStorageKey(lease.projectId, lease.compositionId);
    const nowMs = Date.now();
    const raw = localStorage.getItem(key);
    const map: Record<string, WindowLease> = raw ? JSON.parse(raw) : {};
    for (const [id, item] of Object.entries(map)) {
      if (!item || nowMs - item.updatedAt > LEASE_TTL_MS) delete map[id];
    }
    map[lease.windowId] = lease;
    localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // Ignore private-mode / quota errors; BroadcastChannel still delivers live leases.
  }
}

function removeStoredLease(projectId: string, compositionId: string, windowId: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const key = leaseStorageKey(projectId, compositionId);
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const map: Record<string, WindowLease> = JSON.parse(raw);
    if (!(windowId in map)) return;
    delete map[windowId];
    if (Object.keys(map).length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(map));
  } catch {}
}

export function saveLastCompanionViews(projectId: string, compositionId: string, viewIds: readonly string[]): void {
  if (typeof localStorage === 'undefined') return;
  const clean = [...new Set(viewIds.filter(Boolean))];
  if (!clean.length) return;
  try {
    localStorage.setItem(lastCompanionKey(projectId, compositionId), JSON.stringify({ viewIds: clean, savedAt: Date.now() }));
  } catch {}
}

export function readLastCompanionViews(projectId: string, compositionId: string): string[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(lastCompanionKey(projectId, compositionId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { viewIds?: unknown };
    return Array.isArray(parsed?.viewIds) ? parsed.viewIds.filter((v): v is string => typeof v === 'string' && v.length > 0) : [];
  } catch {
    return [];
  }
}

export function buildCompanionUrl(opts: {
  projectId: string;
  compositionId: string;
  viewIds: readonly string[];
  windowId: string;
}): string {
  const url = new URL(location.href);
  const params = new URLSearchParams();
  params.set('project', opts.projectId);
  params.set('page', 'studio');
  params.set('workspace', opts.compositionId);
  params.set('chrome', 'companion');
  params.set('panel', 'none');
  params.set('win', opts.windowId);
  if (opts.viewIds.length) params.set('views', opts.viewIds.join(','));
  url.hash = params.toString();
  return url.toString();
}

// Optional cached secondary display geometry from Window Management API when already granted.
// Never prompts or awaits inside a user click gesture so synchronous window.open() is never blocked.
let cachedSecondaryBounds: { left: number; top: number; width: number; height: number } | null = null;
let screenProbeStarted = false;

export function probeSecondaryScreenSilently(): void {
  if (screenProbeStarted || typeof window === 'undefined') return;
  screenProbeStarted = true;
  const nav = navigator as Navigator & { permissions?: { query(desc: { name: string }): Promise<{ state: string }> } };
  const win = window as Window & { getScreenDetails?: () => Promise<{ currentScreen?: { label?: string; availLeft?: number; availTop?: number }; screens: Array<{ isPrimary?: boolean; availLeft: number; availTop: number; availWidth: number; availHeight: number }> }> };
  if (!win.getScreenDetails || !nav.permissions?.query) return;
  void nav.permissions.query({ name: 'window-management' }).then(async status => {
    if (status.state !== 'granted') return;
    const details = await win.getScreenDetails!();
    const other = details.screens.find(s => s !== details.currentScreen && (s.availLeft !== details.currentScreen?.availLeft || s.availTop !== details.currentScreen?.availTop));
    if (other) {
      cachedSecondaryBounds = {
        left: Math.round(other.availLeft + Math.max(24, (other.availWidth - Math.min(1280, other.availWidth - 64)) / 2)),
        top: Math.round(other.availTop + Math.max(24, (other.availHeight - Math.min(880, other.availHeight - 64)) / 2)),
        width: Math.min(1280, Math.max(760, other.availWidth - 64)),
        height: Math.min(880, Math.max(560, other.availHeight - 64)),
      };
    }
  }).catch(() => {});
}

// Keep weak/live handles to companion popups opened by this window so explicit user clicks
// ("Focus Window 2") can focus the companion window directly within the user gesture.
const openedPopups = new Map<string, Window>();

export function focusOpenedCompanion(windowId: string): boolean {
  const ref = openedPopups.get(windowId);
  if (!ref || ref.closed) {
    openedPopups.delete(windowId);
    return false;
  }
  try { ref.focus(); return true; } catch { return false; }
}

export function openCompanionWindow(opts: {
  projectId: string;
  compositionId: string;
  viewIds: readonly string[];
  screenPos?: { screenX: number; screenY: number } | null;
}): { opened: boolean; windowId: string; url: string; popup: Window | null } {
  const windowId = newCompanionWindowId();
  const url = buildCompanionUrl({
    projectId: opts.projectId,
    compositionId: opts.compositionId,
    viewIds: opts.viewIds,
    windowId,
  });
  const width = cachedSecondaryBounds?.width ?? Math.min(1240, Math.max(820, Math.round((window.screen?.availWidth || 1280) * 0.72)));
  const height = cachedSecondaryBounds?.height ?? Math.min(860, Math.max(600, Math.round((window.screen?.availHeight || 900) * 0.8)));
  const left = opts.screenPos
    ? Math.round(opts.screenPos.screenX - width / 2)
    : cachedSecondaryBounds?.left ?? Math.round((window.screenX || 0) + 56);
  const top = opts.screenPos
    ? Math.round(Math.max(0, opts.screenPos.screenY - 40))
    : cachedSecondaryBounds?.top ?? Math.round((window.screenY || 0) + 48);
  const features = `popup=yes,resizable=yes,scrollbars=yes,width=${width},height=${height},left=${left},top=${top}`;
  const popup = window.open(url, 'rho_companion_' + windowId, features);
  if (popup) {
    openedPopups.set(windowId, popup);
    saveLastCompanionViews(opts.projectId, opts.compositionId, opts.viewIds);
    // Pre-write an optimistic short-lived lease so the primary folds the popped-out views smoothly
    // while the companion window hydrates; if the companion never boots it auto-expires in LEASE_TTL_MS.
    const optimistic: WindowLease = {
      windowId,
      role: 'companion',
      projectId: opts.projectId,
      compositionId: opts.compositionId,
      viewIds: [...opts.viewIds],
      visible: true,
      bounds: { screenX: left, screenY: top, width, height },
      viewportOffset: null,
      hasAgentPanel: false,
      hasNotebook: false,
      updatedAt: Date.now(),
    };
    writeStoredLease(optimistic);
    return { opened: true, windowId, url, popup };
  }
  return { opened: false, windowId, url, popup: null };
}

export class WindowCoordinator {
  readonly windowId: string;
  readonly role: WindowRole;
  readonly projectId: string;
  readonly compositionId: string;
  private channel: BroadcastChannel | null = null;
  private peers = new Map<string, WindowLease>();
  private ownViewIds: string[];
  private sharedViewIds: string[] = [];
  private hasAgentPanel = false;
  private hasNotebook = false;
  private heartbeatTimer: number | null = null;
  private pruneTimer: number | null = null;
  private disposed = false;
  private readonly leaseListeners = new Set<() => void>();
  private readonly messageListeners = new Set<(msg: WindowBusMessage) => void>();
  private readonly onStorageBound: (ev: StorageEvent) => void;
  private suspended = false;
  private readonly onPageHideBound: () => void;
  private readonly onPageShowBound: () => void;
  private readonly onVisibilityBound: () => void;

  constructor(opts: {
    windowId: string;
    role: WindowRole;
    projectId: string;
    compositionId: string;
    initialViewIds?: readonly string[];
    hasAgentPanel?: boolean;
    hasNotebook?: boolean;
  }) {
    this.windowId = opts.windowId;
    this.role = opts.role;
    this.projectId = opts.projectId;
    this.compositionId = opts.compositionId;
    this.ownViewIds = [...new Set((opts.initialViewIds ?? []).filter(Boolean))];
    this.hasAgentPanel = !!opts.hasAgentPanel;
    this.hasNotebook = !!opts.hasNotebook;

    installScreenCalibration();
    probeSecondaryScreenSilently();

    // Hydrate existing fresh leases from localStorage before first render.
    for (const lease of readStoredLeases(this.projectId, this.compositionId)) {
      if (lease.windowId !== this.windowId) this.peers.set(lease.windowId, lease);
    }

    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(WINDOW_BUS_CHANNEL);
      this.channel.onmessage = ev => this.handleMessage(ev.data as WindowBusMessage);
    }

    this.onStorageBound = (ev: StorageEvent) => {
      if (ev.key !== leaseStorageKey(this.projectId, this.compositionId)) return;
      const wasAlone = !this.peers.size;
      this.syncPeersFromStorage();
      // With storage alone there is no lease.ping to answer when a peer joins.
      if (!this.channel && wasAlone && this.peers.size) this.announce();
    };
    // pagehide can be followed by visibilitychange before destruction.
    // A release must survive that event, late pings and pending heartbeats.
    // beforeunload can be cancelled, so keep the lease until pagehide.
    this.onPageHideBound = () => {
      this.suspended = true;
      this.updateLeaseTimers();
      this.releaseNow();
    };
    this.onPageShowBound = () => {
      if (!this.suspended) return;
      this.suspended = false;
      this.syncPeersFromStorage();
      this.updateLeaseTimers();
      this.announce();
    };
    this.onVisibilityBound = () => this.announce();

    if (typeof window !== 'undefined') {
      window.addEventListener('storage', this.onStorageBound);
      window.addEventListener('pagehide', this.onPageHideBound);
      window.addEventListener('pageshow', this.onPageShowBound);
      document.addEventListener('visibilitychange', this.onVisibilityBound);
    }

    this.updateLeaseTimers();
    this.announce();
    this.post({ kind: 'lease.ping', fromWindowId: this.windowId, projectId: this.projectId, compositionId: this.compositionId });
  }

  // A solitary primary has no views on loan. Its initial announcement, the
  // storage listener and lease.ping still discover peers after that lease
  // expires. Rewriting it every tick wakes all projects on this origin.
  // A companion must keep advertising its views even if the owner reloads.
  private updateLeaseTimers() {
    if (typeof window === 'undefined') return;
    if (!this.disposed && !this.suspended && (this.role === 'companion' || this.peers.size)) {
      this.heartbeatTimer ??= window.setInterval(() => this.announce(), LEASE_HEARTBEAT_MS);
      this.pruneTimer ??= window.setInterval(() => this.pruneExpired(), 1_500);
    } else {
      if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
      if (this.pruneTimer !== null) window.clearInterval(this.pruneTimer);
      this.heartbeatTimer = this.pruneTimer = null;
    }
  }

  private emitPeers() {
    this.updateLeaseTimers();
    for (const fn of this.leaseListeners) fn();
  }

  private syncPeersFromStorage() {
    const fresh = readStoredLeases(this.projectId, this.compositionId);
    const next = new Map<string, WindowLease>();
    for (const lease of fresh) {
      if (lease.windowId !== this.windowId) next.set(lease.windowId, lease);
    }
    const changed = next.size !== this.peers.size || [...next].some(([id, lease]) => !samePeer(this.peers.get(id), lease));
    this.peers = next;
    if (changed) this.emitPeers();
  }

  private pruneExpired() {
    const nowMs = Date.now();
    let changed = false;
    for (const [id, lease] of this.peers.entries()) {
      if (nowMs - lease.updatedAt > LEASE_TTL_MS) {
        this.peers.delete(id);
        changed = true;
      }
    }
    if (changed) this.emitPeers();
  }

  private handleMessage(msg: WindowBusMessage) {
    if (this.disposed || !msg || typeof msg !== 'object') return;
    if (msg.kind === 'lease.announce') {
      if (msg.lease.projectId !== this.projectId || msg.lease.compositionId !== this.compositionId) return;
      if (msg.lease.windowId === this.windowId) return;
      const previous = this.peers.get(msg.lease.windowId);
      this.peers.set(msg.lease.windowId, msg.lease);
      if (!samePeer(previous, msg.lease)) this.emitPeers();
      return;
    }
    if (msg.projectId !== this.projectId || msg.compositionId !== this.compositionId) return;
    if ('fromWindowId' in msg && msg.fromWindowId === this.windowId) return;
    if (msg.kind === 'lease.release') {
      if (this.peers.delete(msg.windowId)) this.emitPeers();
      return;
    }
    if (msg.kind === 'lease.ping') {
      this.announce();
      return;
    }
    if (msg.kind === 'window.focus' && msg.targetWindowId === this.windowId) {
      try { window.focus(); } catch {}
    }
    for (const fn of this.messageListeners) fn(msg);
  }

  post(msg: WindowBusMessage): void {
    if (this.disposed) return;
    try { this.channel?.postMessage(msg); } catch {}
  }

  updateSelf(patch: { viewIds?: readonly string[]; sharedViewIds?: readonly string[]; hasAgentPanel?: boolean; hasNotebook?: boolean }): void {
    const ids = patch.viewIds ? [...new Set(patch.viewIds.filter(Boolean))] : this.ownViewIds;
    const shared = (patch.sharedViewIds ?? this.sharedViewIds).filter(id => ids.includes(id));
    const viewsChanged = ids.join(',') !== this.ownViewIds.join(',') || shared.join(',') !== this.sharedViewIds.join(',');
    // Rendering a peer's heartbeat should not send it another heartbeat in response.
    if (!viewsChanged && (patch.hasAgentPanel ?? this.hasAgentPanel) === this.hasAgentPanel
        && (patch.hasNotebook ?? this.hasNotebook) === this.hasNotebook) return;
    if (viewsChanged) {
      this.ownViewIds = ids;
      this.sharedViewIds = shared;
      if (this.role === 'companion' && this.ownViewIds.length) {
        saveLastCompanionViews(this.projectId, this.compositionId, this.ownViewIds);
      }
    }
    if (patch.hasAgentPanel !== undefined) this.hasAgentPanel = patch.hasAgentPanel;
    if (patch.hasNotebook !== undefined) this.hasNotebook = patch.hasNotebook;
    this.announce();
  }

  announce(): void {
    if (this.disposed || this.suspended) return;
    const lease: WindowLease = {
      windowId: this.windowId,
      role: this.role,
      projectId: this.projectId,
      compositionId: this.compositionId,
      viewIds: [...this.ownViewIds],
      ...(this.sharedViewIds.length ? { sharedViewIds: [...this.sharedViewIds] } : {}),
      visible: typeof document === 'undefined' ? true : document.visibilityState === 'visible',
      bounds: getWindowBounds(),
      viewportOffset: getViewportOffset(),
      hasAgentPanel: this.hasAgentPanel,
      hasNotebook: this.hasNotebook,
      updatedAt: Date.now(),
    };
    writeStoredLease(lease);
    this.post({ kind: 'lease.announce', lease });
  }

  getPeers(): WindowLease[] {
    const nowMs = Date.now();
    return [...this.peers.values()].filter(p => nowMs - p.updatedAt <= LEASE_TTL_MS);
  }

  getCompanionPeers(): WindowLease[] {
    return this.getPeers().filter(p => p.role === 'companion');
  }

  getPrimaryPeer(): WindowLease | null {
    return this.getPeers().find(p => p.role === 'primary') ?? null;
  }

  getLeasedViewsElsewhere(): Set<string> {
    const out = new Set<string>();
    for (const peer of this.getCompanionPeers()) {
      for (const id of peer.viewIds) if (!peer.sharedViewIds?.includes(id)) out.add(id);
    }
    return out;
  }

  adoptInCompanion(targetWindowId: string, viewIds: readonly string[], focusViewId?: string): void {
    this.post({
      kind: 'views.adopt',
      fromWindowId: this.windowId,
      targetWindowId,
      projectId: this.projectId,
      compositionId: this.compositionId,
      viewIds: [...viewIds],
      ...(focusViewId ? { focusViewId } : {}),
    });
  }

  dockBackToPrimary(viewIds: readonly string[], focusViewId?: string): void {
    this.post({
      kind: 'views.dock-back',
      fromWindowId: this.windowId,
      projectId: this.projectId,
      compositionId: this.compositionId,
      viewIds: [...viewIds],
      ...(focusViewId ? { focusViewId } : {}),
    });
  }

  requestDockAll(targetWindowId?: string): void {
    this.post({
      kind: 'views.dock-all',
      fromWindowId: this.windowId,
      ...(targetWindowId ? { targetWindowId } : {}),
      projectId: this.projectId,
      compositionId: this.compositionId,
    });
  }

  focusPeer(targetWindowId: string, viewId?: string): void {
    focusOpenedCompanion(targetWindowId);
    this.post({
      kind: 'window.focus',
      fromWindowId: this.windowId,
      targetWindowId,
      projectId: this.projectId,
      compositionId: this.compositionId,
      ...(viewId ? { viewId } : {}),
    });
  }

  routeActionToPrimary(action: RoutedAction): boolean {
    if (!this.getPrimaryPeer()) return false;
    this.post({
      kind: 'action.route',
      fromWindowId: this.windowId,
      projectId: this.projectId,
      compositionId: this.compositionId,
      action,
    });
    return true;
  }

  subscribePeers(listener: () => void): () => void {
    this.leaseListeners.add(listener);
    return () => { this.leaseListeners.delete(listener); };
  }

  subscribeMessages(listener: (msg: WindowBusMessage) => void): () => void {
    this.messageListeners.add(listener);
    return () => { this.messageListeners.delete(listener); };
  }

  releaseNow(): void {
    removeStoredLease(this.projectId, this.compositionId, this.windowId);
    try {
      this.channel?.postMessage({
        kind: 'lease.release',
        windowId: this.windowId,
        projectId: this.projectId,
        compositionId: this.compositionId,
      } satisfies WindowBusMessage);
    } catch {}
  }

  dispose(): void {
    if (this.disposed) return;
    this.releaseNow();
    this.disposed = true;
    this.updateLeaseTimers();
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', this.onStorageBound);
      window.removeEventListener('pagehide', this.onPageHideBound);
      window.removeEventListener('pageshow', this.onPageShowBound);
      document.removeEventListener('visibilitychange', this.onVisibilityBound);
    }
    this.leaseListeners.clear();
    this.messageListeners.clear();
    try { this.channel?.close(); } catch {}
    this.channel = null;
  }
}
