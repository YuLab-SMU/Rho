import type { VisualTree } from './types.js';

export interface ProbeOptions {
  maxNodes?: number;
  maxFrames?: number;
  frameProbeTimeoutMs?: number;
  viewId?: string;
}

/**
 * Pure browser-runnable visual DOM + Shadow-DOM + Sandboxed-Iframe extractor.
 * Intentionally carries zero Node imports or outer-scope closures so it runs identically inside:
 * 1) the live human browser tab (`web/visual-lens.ts`), and
 * 2) Playwright `page.evaluate(...)` inside the warm headless renderer.
 */
export async function extractVisualTreeInBrowser(options: ProbeOptions = {}): Promise<VisualTree> {
  const maxNodes = typeof options.maxNodes === 'number' && options.maxNodes > 0 ? options.maxNodes : 160;
  const maxFrames = typeof options.maxFrames === 'number' && options.maxFrames > 0 ? options.maxFrames : 4;
  const frameProbeTimeoutMs = typeof options.frameProbeTimeoutMs === 'number' && options.frameProbeTimeoutMs > 0 ? options.frameProbeTimeoutMs : 150;

  const clean = (text: string | null | undefined, limit = 160): string => {
    const t = String(text ?? '').replace(/\s+/g, ' ').trim();
    return t.length > limit ? t.slice(0, Math.max(0, limit - 1)).trimEnd() + '…' : t;
  };

  const isVisible = (el: Element): boolean => {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    if (el.closest('[inert]')) return false;
    if (rect.bottom < 0 || rect.right < 0 || rect.top > window.innerHeight || rect.left > window.innerWidth) return false;
    return true;
  };

  let shadowRootCount = 0;
  let scannedNodes = 0;
  let truncated = false;
  let omittedNodes = 0;

  const walkShadowAndLight = (
    root: ParentNode,
    visitor: (el: Element, depth: number) => boolean | void,
    depth = 0,
  ): void => {
    if (depth > 18) return;
    const children = root.children;
    for (let i = 0; i < children.length; i++) {
      const el = children[i]!;
      scannedNodes += 1;
      if (scannedNodes > maxNodes * 16) {
        truncated = true;
        omittedNodes += children.length - i;
        return;
      }
      const descend = visitor(el, depth);
      if (descend === false) continue;
      if (el instanceof HTMLElement && el.shadowRoot) {
        shadowRootCount += 1;
        walkShadowAndLight(el.shadowRoot, visitor, depth + 1);
      }
      if (el.children.length > 0) {
        walkShadowAndLight(el, visitor, depth + 1);
      }
    }
  };

  const queryAllDeep = (root: ParentNode, selector: string, limit = 64): Element[] => {
    const found: Element[] = [];
    const seen = new Set<Element>();
    const visit = (node: ParentNode, depth: number): void => {
      if (depth > 16 || found.length >= limit) return;
      try {
        const direct = node.querySelectorAll(selector);
        for (let i = 0; i < direct.length && found.length < limit; i++) {
          const item = direct[i]!;
          if (!seen.has(item)) {
            seen.add(item);
            found.push(item);
          }
        }
      } catch { /* ignore invalid selector */ }
      const children = node.children;
      for (let i = 0; i < children.length && found.length < limit; i++) {
        const child = children[i]!;
        if (child instanceof HTMLElement && child.shadowRoot) {
          visit(child.shadowRoot, depth + 1);
        }
        if (child.children.length > 0) {
          visit(child, depth + 1);
        }
      }
    };
    visit(root, 0);
    return found;
  };

  type FrameProbeBridge = (iframe: HTMLIFrameElement, timeoutMs: number) => Promise<{
    title?: string;
    state: 'ok' | 'timeout' | 'unbridged';
    headings?: string[];
    alerts?: string[];
    controls?: string[];
    textExcerpt?: string;
    svgCanvasCount?: number;
    shadowRootCount?: number;
  }>;
  const globalBridge = (window as unknown as { __rhoProbeVisualFrame?: FrameProbeBridge }).__rhoProbeVisualFrame;

  const probeIframe = async (iframe: HTMLIFrameElement, frameIndex: number) => {
    const title = clean(iframe.title || iframe.getAttribute('aria-label') || '', 120) || undefined;
    if (typeof globalBridge === 'function') {
      try {
        const result = await globalBridge(iframe, frameProbeTimeoutMs);
        if (result && result.state !== 'unbridged') {
          return { frameIndex, title: result.title || title, ...result };
        }
      } catch {
        return { frameIndex, title, state: 'timeout' as const };
      }
    }
    try {
      const doc = iframe.contentDocument;
      if (doc && doc.body) {
        const headings = [...doc.querySelectorAll('h1,h2,h3')].slice(0, 6).map(h => clean(h.textContent, 80)).filter(Boolean);
        const alerts = [...doc.querySelectorAll('[role="alert"], .error')].slice(0, 4).map(a => clean(a.textContent, 120)).filter(Boolean);
        const controls = [...doc.querySelectorAll('button, [role="button"], a[href]')].slice(0, 8).map(c => clean(c.textContent || c.getAttribute('aria-label'), 50)).filter(Boolean);
        const svgCanvasCount = doc.querySelectorAll('svg, canvas').length;
        const textExcerpt = clean(doc.body.innerText, 260) || undefined;
        return {
          frameIndex,
          title: clean(doc.title, 120) || title,
          state: 'ok' as const,
          ...(headings.length ? { headings } : {}),
          ...(alerts.length ? { alerts } : {}),
          ...(controls.length ? { controls } : {}),
          ...(textExcerpt ? { textExcerpt } : {}),
          ...(svgCanvasCount > 0 ? { svgCanvasCount } : {}),
        };
      }
    } catch {
      // Cross-origin or sandboxed frame without bridge.
    }
    return { frameIndex, title, state: 'unbridged' as const };
  };

  const app = document.querySelector<HTMLElement>('.application');
  const rootEl = document.documentElement;
  const palette = rootEl.dataset.rhoTheme || undefined;
  const rawScheme = rootEl.dataset.rhoScheme;
  const scheme: 'light' | 'dark' | undefined = rawScheme === 'dark' ? 'dark' : rawScheme === 'light' ? 'light' : undefined;

  const phase = app?.dataset.rhoPhase ?? null;
  const page = app?.dataset.rhoPage ?? null;
  const screen = app?.dataset.rhoScreen ?? null;
  const compositionId = app?.dataset.rhoCompositionId || null;
  const rawVersion = app?.dataset.rhoCompositionVersion;
  const compositionVersion = rawVersion !== undefined && rawVersion !== '' ? Number(rawVersion) : null;
  const rawReplay = app?.dataset.rhoReplayAt;
  const replayAt = rawReplay !== undefined && rawReplay !== '' ? Number(rawReplay) : null;
  const chrome: 'full' | 'stage' | 'companion' = app?.dataset.rhoChrome === 'companion' ? 'companion' : app?.dataset.rhoChrome === 'stage' ? 'stage' : 'full';

  if (app) {
    walkShadowAndLight(app, () => {});
  }

  const alertSet = new Set<string>();
  for (const el of queryAllDeep(app ?? document.body, '[role="alert"], .shell-interruption.problem, .extension-error, .nb-error', 16)) {
    if (!isVisible(el)) continue;
    const text = clean((el as HTMLElement).innerText || el.textContent, 200);
    if (text) alertSet.add(text);
    if (alertSet.size >= 8) break;
  }

  const overlays: VisualTree['overlays'] = [];
  for (const el of queryAllDeep(document.body, 'dialog[open], [role="dialog"], .session-popover, .command-palette', 10)) {
    if (!isVisible(el)) continue;
    const heading = el.querySelector('h1,h2,h3,[role="heading"]');
    const kind: 'dialog' | 'popover' | 'palette' | 'sheet' = el.classList.contains('command-palette')
      ? 'palette'
      : el.classList.contains('session-popover')
        ? 'popover'
        : 'dialog';
    overlays.push({
      kind,
      ...(heading ? { title: clean(heading.textContent, 100) } : {}),
      textExcerpt: clean((el as HTMLElement).innerText || el.textContent, 180) || undefined,
    });
    if (overlays.length >= 4) break;
  }

  const stickyNotes: VisualTree['stickyNotes'] = [];
  for (const el of queryAllDeep(document.body, '.rho-postit, .rho-table-col-note-pop', 12)) {
    if (!isVisible(el)) continue;
    const id = (el as HTMLElement).dataset.annotationId || (el as HTMLElement).dataset.noteId || undefined;
    const authorEl = el.querySelector('.rho-postit-author, .rho-note-author');
    const bodyEl = el.querySelector('.rho-postit-body, .rho-postit-text, p') ?? el;
    const text = clean((bodyEl as HTMLElement).innerText || bodyEl.textContent, 180);
    if (text) {
      stickyNotes.push({
        ...(id ? { id } : {}),
        ...(authorEl ? { author: clean(authorEl.textContent, 40) } : {}),
        text,
      });
    }
    if (stickyNotes.length >= 6) break;
  }

  const mainScope = document.getElementById('main') ?? app ?? document.body;
  const viewNodes = queryAllDeep(mainScope, '[data-rho-view-id]', 32).filter(isVisible);

  let totalFrames = 0;
  let activeViewId: string | null = null;
  const panes: VisualTree['panes'] = [];

  const summarizePaneContent = (el: HTMLElement, component: string): { summary?: Record<string, unknown>; shadowRoots: number; alerts: string[] } => {
    let localShadows = 0;
    const shadowHeadings: string[] = [];
    const shadowButtons: string[] = [];
    const shadowTexts: string[] = [];

    walkShadowAndLight(el, (node) => {
      if (node instanceof HTMLElement && node.shadowRoot) {
        localShadows += 1;
        for (const h of node.shadowRoot.querySelectorAll('h1,h2,h3,h4,[role="heading"]')) {
          if (isVisible(h) && shadowHeadings.length < 4) {
            const txt = clean(h.textContent, 80);
            if (txt) shadowHeadings.push(txt);
          }
        }
        for (const b of node.shadowRoot.querySelectorAll('button,[role="button"]')) {
          if (isVisible(b) && shadowButtons.length < 6) {
            const txt = clean(b.textContent || b.getAttribute('aria-label'), 40);
            if (txt) shadowButtons.push(txt);
          }
        }
        if (shadowTexts.length < 2) {
          const txt = clean((node.shadowRoot as unknown as HTMLElement).textContent, 180);
          if (txt) shadowTexts.push(txt);
        }
      }
    });

    const paneAlerts = queryAllDeep(el, '[role="alert"], .error, .nb-error, .rho-table-none', 6)
      .filter(isVisible)
      .map(n => clean((n as HTMLElement).innerText || n.textContent, 160))
      .filter(Boolean);

    const summary: Record<string, unknown> = {};

    const agRoot = el.querySelector('.ag-root, .ag-root-wrapper');
    if (agRoot) {
      const headers = [...el.querySelectorAll('.ag-header-cell-text')].filter(isVisible).slice(0, 12).map(h => clean(h.textContent, 40)).filter(Boolean);
      const rows = [...el.querySelectorAll('.ag-center-cols-container .ag-row')].filter(isVisible);
      const sampleRows = rows.slice(0, 3).map(row =>
        [...row.querySelectorAll('.ag-cell')].slice(0, 6).map(c => clean(c.textContent, 30)).join(' | ')
      ).filter(Boolean);
      const filters = [...el.querySelectorAll('.rho-table-agent-filter, .rho-table-planned-chip')].filter(isVisible).slice(0, 6).map(f => clean(f.textContent, 60)).filter(Boolean);
      summary.kind = 'table';
      if (headers.length) summary.columns = headers;
      summary.visibleRows = rows.length;
      if (sampleRows.length) summary.sampleRows = sampleRows;
      if (filters.length) summary.filters = filters;
    } else if (el.querySelector('.cm-editor')) {
      const lineNums = [...el.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].filter(isVisible).map(n => Number(n.textContent?.trim())).filter(n => Number.isFinite(n) && n > 0);
      const lines = [...el.querySelectorAll('.cm-line')].filter(isVisible).slice(0, 5).map(l => clean(l.textContent, 80)).filter(Boolean);
      summary.kind = 'editor';
      if (lineNums.length) summary.visibleLines = `${lineNums[0]}-${lineNums[lineNums.length - 1]}`;
      if (lines.length) summary.excerpt = lines.join(' / ');
    } else if (component.includes('notebook') || el.querySelector('.nb-cell')) {
      const cells = [...el.querySelectorAll('.nb-cell, [data-cell-id]')].filter(isVisible);
      const lastCell = cells[cells.length - 1];
      summary.kind = 'notebook';
      summary.visibleCells = cells.length;
      if (lastCell) summary.latestCellExcerpt = clean((lastCell as HTMLElement).innerText, 200);
    } else if (el.querySelector('.xterm')) {
      summary.kind = 'terminal';
      const rows = [...el.querySelectorAll('.xterm-rows > div')].map(r => clean(r.textContent, 100)).filter(Boolean);
      if (rows.length) summary.tail = rows.slice(-4).join('\n');
    } else if (el.querySelector('svg, canvas, img')) {
      const svgs = [...el.querySelectorAll('svg')].filter(isVisible);
      const canvases = [...el.querySelectorAll('canvas')].filter(isVisible);
      const imgs = [...el.querySelectorAll<HTMLImageElement>('img')].filter(img => isVisible(img) && img.naturalWidth > 0);
      const labels = svgs.flatMap(svg => [...svg.querySelectorAll('text')].slice(0, 14).map(t => clean(t.textContent, 40))).filter(Boolean).slice(0, 14);
      const chips = [...el.querySelectorAll('.figure-chip, .rho-figure-chip, .fig-selection')].filter(isVisible).slice(0, 4).map(c => clean(c.textContent, 80)).filter(Boolean);
      summary.kind = 'figure-or-media';
      summary.counts = { svg: svgs.length, canvas: canvases.length, img: imgs.length };
      if (labels.length) summary.labels = labels;
      if (chips.length) summary.selections = chips;
      const text = clean(el.innerText, 180);
      if (text) summary.textExcerpt = text;
    } else {
      const headings = queryAllDeep(el, 'h1,h2,h3,[role="heading"]', 6).filter(isVisible).map(h => clean(h.textContent, 80)).filter(Boolean);
      if (headings.length) summary.headings = headings;
      const text = clean(el.innerText, 220);
      if (text) summary.textExcerpt = text;
    }

    if (localShadows > 0) {
      summary.shadow = {
        roots: localShadows,
        ...(shadowHeadings.length ? { headings: shadowHeadings } : {}),
        ...(shadowButtons.length ? { controls: shadowButtons } : {}),
        ...(shadowTexts.length ? { textExcerpt: shadowTexts.join(' | ').slice(0, 200) } : {}),
      };
    }

    return {
      summary: Object.keys(summary).length > 0 ? summary : undefined,
      shadowRoots: localShadows,
      alerts: paneAlerts,
    };
  };

  for (const node of viewNodes) {
    const el = node as HTMLElement;
    const id = el.dataset.rhoViewId ?? '';
    if (options.viewId && id !== options.viewId) continue;
    const component = el.dataset.rhoComponent ?? '';
    const r = el.getBoundingClientRect();
    const nestedLoading = queryAllDeep(el, '[data-rho-view-state="loading"], [data-rho-figure-state="loading"], .nb-plot-wait, .loading-state', 4).some(isVisible);
    const outerState = el.dataset.rhoViewState ?? 'ready';
    const state = outerState === 'loading' || nestedLoading ? 'loading' : outerState;
    const isFocused = Boolean(el.contains(document.activeElement) || el.closest('[data-active="true"], .is-active'));
    if (isFocused && !activeViewId) activeViewId = id;

    const tabBtn = document.querySelector<HTMLElement>(`[data-rho-tab-id="${id.replace(/"/g, '\\"')}"]`)
      ?? el.closest('.pane, .shell-pane, .studio-pane')?.querySelector<HTMLElement>('[aria-selected="true"], .pane-title, h2, h3');
    const title = clean(tabBtn?.textContent || el.getAttribute('aria-label') || '', 120) || undefined;

    const iframes = [...el.querySelectorAll<HTMLIFrameElement>('iframe')].filter(isVisible);
    const frames: VisualTree['panes'][number]['frames'] = [];
    for (const iframe of iframes) {
      if (totalFrames >= maxFrames) {
        truncated = true;
        omittedNodes += 1;
        break;
      }
      const probed = await probeIframe(iframe, totalFrames);
      frames.push(probed);
      totalFrames += 1;
    }

    const { summary, shadowRoots, alerts: paneAlerts } = summarizePaneContent(el, component);
    const textChars = clean(el.innerText, 40).length;
    const hasVisual = el.querySelectorAll('svg, canvas, img, iframe').length > 0 || shadowRoots > 0;
    const empty = state === 'empty' || (textChars === 0 && !hasVisual);

    panes.push({
      id,
      component,
      ...(title ? { title } : {}),
      state,
      ...(isFocused ? { active: true } : {}),
      rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
      empty,
      ...(shadowRoots > 0 ? { shadowRootCount: shadowRoots } : {}),
      ...(summary ? { summary } : {}),
      ...(paneAlerts.length ? { alerts: paneAlerts } : {}),
      ...(frames.length ? { frames } : {}),
    });
  }

  if (panes.length === 0 && mainScope) {
    const r = mainScope.getBoundingClientRect();
    const headings = queryAllDeep(mainScope, 'h1,h2,h3,[role="heading"]', 10).filter(isVisible).map(h => clean(h.textContent, 100)).filter(Boolean);
    const controls = queryAllDeep(mainScope, 'button,[role="tab"],a[href]', 16)
      .filter(isVisible)
      .map(c => clean(c.textContent || c.getAttribute('aria-label'), 48))
      .filter(Boolean);
    const svgs = queryAllDeep(mainScope, 'svg, canvas', 16).filter(isVisible).length;
    const imgs = queryAllDeep(mainScope, 'img', 16).filter(img => isVisible(img) && (img as HTMLImageElement).naturalWidth > 0).length;
    const iframes = [...mainScope.querySelectorAll<HTMLIFrameElement>('iframe')].filter(isVisible);
    const frames: VisualTree['panes'][number]['frames'] = [];
    for (const iframe of iframes) {
      if (totalFrames >= maxFrames) {
        truncated = true;
        omittedNodes += 1;
        break;
      }
      frames.push(await probeIframe(iframe, totalFrames));
      totalFrames += 1;
    }

    const shadowExcerpts: string[] = [];
    walkShadowAndLight(mainScope, node => {
      if (node instanceof HTMLElement && node.shadowRoot && shadowExcerpts.length < 3) {
        const txt = clean((node.shadowRoot as unknown as HTMLElement).textContent, 160);
        if (txt) shadowExcerpts.push(txt);
      }
    });

    const textExcerpt = clean((mainScope as HTMLElement).innerText, 320);
    panes.push({
      id: `page:${page ?? screen ?? 'main'}`,
      component: `rho.page.${page ?? screen ?? 'main'}`,
      title: headings[0] || clean(document.title, 100) || (page ?? 'Rho'),
      state: phase === 'live' ? 'ready' : (phase ?? 'loading'),
      active: true,
      rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
      empty: textExcerpt.length === 0 && svgs === 0 && imgs === 0 && shadowExcerpts.length === 0 && frames.length === 0,
      ...(shadowRootCount > 0 ? { shadowRootCount } : {}),
      summary: {
        kind: 'page',
        ...(headings.length ? { headings } : {}),
        ...(controls.length ? { controls: controls.slice(0, 10) } : {}),
        ...(svgs > 0 || imgs > 0 ? { media: { svgOrCanvas: svgs, img: imgs } } : {}),
        ...(textExcerpt ? { textExcerpt } : {}),
        ...(shadowExcerpts.length ? { shadowExcerpts } : {}),
      },
      ...(frames.length ? { frames } : {}),
    });
  }

  if (!activeViewId && panes.length > 0 && !panes[0]!.id.startsWith('page:')) {
    activeViewId = panes[0]!.id;
  }

  return {
    capturedAt: new Date().toISOString(),
    phase,
    page,
    ...(screen ? { screen } : {}),
    title: clean(document.title, 120) || undefined,
    compositionId,
    compositionVersion,
    replayAt,
    chrome,
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      dpr: Math.min(2, Math.max(1, window.devicePixelRatio || 1)),
    },
    ...(palette || scheme ? { theme: { ...(palette ? { palette } : {}), ...(scheme ? { scheme } : {}) } } : {}),
    activeViewId,
    alerts: [...alertSet],
    overlays,
    stickyNotes,
    panes,
    shadowRootCount,
    frameCount: totalFrames,
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    truncated,
    omittedNodes,
  };
}
