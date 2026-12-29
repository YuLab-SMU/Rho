import { uiText } from '../i18n/messages.js';
import { refreshKey } from '../../src/observation.js';
import { tablePath as isTablePath } from '../sources.js';
import { notesMeaning } from '../../src/notes-meaning.js';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { dragRegion, pageRegion, resourceRegion, type Region } from '../../src/media-region.js';
import { MediaView } from '@rho-workspace/plugin-media/ui';
import { describeAnchor, projectFigureNote, projectMediaNote } from '@rho-workspace/plugin-annotations/ui';
import type { UiContribution, UiViewProps } from '../../src/ui-contract.js';
import { Icon } from '../icons.js';
import { useStudioCollab } from '../studio-collab.js';
import {
  StickyNoteCard,
  StickyNoteComposer,
  ViewNotesHeaderPill,
  spotFromElement,
  spotFromPoint,
  useQuickNote,
  useFloatingStickyNotes,
  type StickyAnchorSpot,
  type StickyProvenance,
} from '../sticky-notes.js';
import { resolveNoteLiveActivity, subscribeStickyFocus } from '../sticky-meta.js';
import { consumePdfPage, subscribePdfPage } from '../shell-routes.js';
import { ImageZoom, type ImageScale } from './image-zoom.js';
import { readingStateCache } from './selection.js';

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

const PdfPage = lazy(() => import('./pdf-page.js'));
type MarkSurface = { svg: SVGSVGElement; elements: ReadonlyArray<{ el: Element; marks: string[] }> };

function paintedBounds(el: Element) {
  if (el instanceof SVGSVGElement) {
    const box = el.viewBox.baseVal, matrix = el.getScreenCTM();
    if (matrix && box.width && box.height) {
      const origin = new DOMPoint(box.x, box.y).matrixTransform(matrix);
      return new DOMRect(origin.x, origin.y, box.width * matrix.a, box.height * matrix.d);
    }
  }
  return el.getBoundingClientRect();
}

function markRegion(surface: MarkSurface | null, marks: string[]) {
  if (!surface || !marks.length) return;
  const box = paintedBounds(surface.svg);
  if (!box.width || !box.height) return;
  const ids = new Set(marks);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const item of surface.elements) {
    if (!item.marks.some(m => ids.has(m))) continue;
    const r = item.el.getBoundingClientRect();
    left = Math.min(left, r.left); top = Math.min(top, r.top);
    right = Math.max(right, r.right); bottom = Math.max(bottom, r.bottom);
  }
  if (!Number.isFinite(left)) return;
  const point = (x: number, y: number) => ({ x: clamp01((x - box.left) / box.width), y: clamp01((y - box.top) / box.height) });
  return dragRegion(point(left, top), point(right, bottom));
}

function Media(props: UiViewProps) {
  const ref = props.view.bindings.data as { id?: string; version?: string } | undefined;
  const resource = props.snapshot.resources.find(r => r.id === ref?.id && r.version === ref?.version);
  const mediaPath = (resource?.provenance as { originalPath?: string } | undefined)?.originalPath ?? resource?.path ?? null;
  const mimeType = typeof resource?.format === 'object' && typeof resource.format.mimeType === 'string' ? resource.format.mimeType : undefined;
  const [revealError, setRevealError] = useState('');
  if (mimeType?.startsWith('application/vnd.openxmlformats-officedocument.')) {
    const local = props.principalId === 'browser:local' && mediaPath && !mediaPath.startsWith('@')
      && props.snapshot.catalog.operations.some(o => o.method === 'project.reveal' && o.authorized && o.state === 'available');
    return <MediaView errorAction={local && <><button type="button" onClick={async () => {
      setRevealError('');
      try { await props.client.call('project.reveal', { projectId: props.projectId }); }
      catch (error) { setRevealError(error instanceof Error ? error.message : String(error)); }
    }}>{uiText("Reveal project folder")}</button> {revealError}</>} view={props.view} projectId={props.projectId} client={props.client} active={props.active}
      maxReadBytes={(props.snapshot.limits.resources as { maxReadBytes?: number } | undefined)?.maxReadBytes} mimeType={mimeType} />;
  }
  return <FigureMedia {...props} resource={resource} mediaPath={mediaPath} mimeType={mimeType} />;
}

function FigureMedia(props: UiViewProps & {
  resource?: UiViewProps['snapshot']['resources'][number]; mediaPath: string | null; mimeType?: string;
}) {
  const collab = useStudioCollab();
  const ref = props.view.bindings.data as { id?: string; version?: string } | undefined;
  const { resource, mediaPath, mimeType } = props;
  const canAnnotate = props.snapshot.catalog.operations.some(o => o.method === 'annotation.create' && o.state === 'available' && o.authorized);

  const [scale, setScale] = useState<ImageScale>('fit');
  const [renderedScale, setRenderedScale] = useState(1);
  const fit = scale === 'fit';
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [annotating, setAnnotating] = useState(false);
  const [draftBox, setDraftBox] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [composer, setComposer] = useState<{ anchor: Record<string, unknown>; label: string; spot: StickyAnchorSpot | null } | null>(null);
  const sticky = useFloatingStickyNotes();
  const focusSeq = useRef(0);
  const [focusNote, setFocusNote] = useState<{ marks: string[]; seq: number } | null>(null);

  const [markSurface, setMarkSurface] = useState<MarkSurface | null>(null);
  const [pdfCount, setPdfCount] = useState(1);
  const [pdfLoaded, setPdfLoaded] = useState(false);
  const [page, setPage] = useState(1);
  const [requestedPage, setRequestedPage] = useState<number | null>(null);
  const [original, setOriginal] = useState(false);
  const title = String(props.view.props.title ?? 'figure');
  const isPdf = mimeType === 'application/pdf' || /\.pdf$/i.test(mediaPath ?? title);
  const resourceBytes = typeof resource?.bytes === 'number' && Number.isFinite(resource.bytes) ? resource.bytes : undefined;
  const provenanceSource = (resource?.provenance as { source?: string } | undefined)?.source;
  const retainedVersion = Boolean(resource && ref?.version && provenanceSource !== 'current-filesystem-observation');
  const readingKey = useMemo(() => ref?.version ? {
    projectId: props.projectId,
    viewId: props.viewId,
    docVersion: ref.version,
    sourceVersion: ref.id ?? '',
  } : null, [props.projectId, props.viewId, ref?.id, ref?.version]);
  const changeScale = useCallback((zoom: ImageScale) => {
    setScale(zoom);
    if (readingKey) readingStateCache.set(readingKey, { zoom });
  }, [readingKey]);
  const pdfLoadedRef = useRef(false);
  pdfLoadedRef.current = pdfLoaded;
  const pdfCountRef = useRef(1);
  pdfCountRef.current = pdfCount;
  const applyRequestedPdfPage = useCallback((nextPage: number) => {
    setRequestedPage(nextPage);
    if (pdfLoadedRef.current && nextPage > pdfCountRef.current) return;
    setPage(nextPage);
    if (readingKey && (!pdfLoadedRef.current || nextPage <= pdfCountRef.current)) {
      readingStateCache.set(readingKey, { page: nextPage });
    }
  }, [readingKey]);
  const handlePdfPage = useCallback((nextPage: number, manual = true) => {
    const max = pdfLoadedRef.current ? Math.max(1, pdfCountRef.current) : Math.max(1, nextPage);
    const clamped = Math.max(1, Math.min(nextPage, max));
    setPage(clamped);
    if (manual) setRequestedPage(null);
    if (readingKey) readingStateCache.set(readingKey, { page: clamped });
  }, [readingKey]);
  const handlePdfCount = useCallback((count: number) => {
    setPdfCount(count);
    setPdfLoaded(true);
  }, []);
  const quick = useQuickNote<{ spot: StickyAnchorSpot; region?: Region }>(
    props.active && canAnnotate && !composer && !annotating, [ref?.version, page, original, scale].join(':'));
  const stageRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  const [imgBox, setImgBox] = useState<{ left: number; top: number; width: number; height: number; clip: number } | null>(null);
  const paintedElement = useCallback(() => markSurface?.svg.isConnected
    ? markSurface.svg : stageRef.current?.querySelector('img,canvas[data-pdf-page]'), [markSurface]);

  // The common overlay follows the painted image, SVG viewBox or PDF page.
  // Observing the host alone misses an SVG that gets letterboxed after selection.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let raf = 0;
    const sync = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const img = paintedElement();
        if (!img) { setImgBox(null); return; }
        const sr = stage.getBoundingClientRect();
        const ir = paintedBounds(img);
        if (ir.width < 2 || ir.height < 2) { setImgBox(null); return; }
        setImgBox(prev => {
          const clip = img instanceof HTMLCanvasElement && img.parentElement
            ? Math.max(0, img.parentElement.getBoundingClientRect().top - ir.top) : 0;
          const next = { left: ir.left - sr.left, top: ir.top - sr.top, width: ir.width, height: ir.height, clip };
          if (prev && prev.clip === next.clip && Math.abs(prev.left - next.left) < 0.5 && Math.abs(prev.top - next.top) < 0.5 && Math.abs(prev.width - next.width) < 0.5 && Math.abs(prev.height - next.height) < 0.5) return prev;
          return next;
        });
      });
    };
    const ro = new ResizeObserver(sync);
    ro.observe(stage);
    const mo = new MutationObserver(() => {
      const img = paintedElement();
      if (img) { ro.observe(img); img.addEventListener('load', sync, { once: true }); }
      sync();
    });
    mo.observe(stage, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-pdf-page', 'viewBox', 'width', 'height', 'hidden'] });
    stage.addEventListener('scroll', sync, { capture: true, passive: true });
    const existingImg = paintedElement();
    if (existingImg) { ro.observe(existingImg); existingImg.addEventListener('load', sync, { once: true }); }
    sync();
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      stage.removeEventListener('scroll', sync, { capture: true });
    };
  }, [scale, size?.width, size?.height, props.active, paintedElement, page]);

  const sha256 = ref?.version;
  const [binding, setBinding] = useState<{ sha256: string; pages: number; bound: boolean; revision?: string } | null>(null);
  const isBoundFigure = Boolean(sha256 && binding?.sha256 === sha256 && binding.bound);
  const [resolvedMeta, setResolvedMeta] = useState<{ revision: string; page?: number; sha256?: string } | null>(null);
  const activeRevision = resolvedMeta && resolvedMeta.sha256 === sha256 && (resolvedMeta.page ?? 1) === page ? resolvedMeta.revision : undefined;

  const mediaLoci = useMemo(() => collab.loci.filter(l => {
    if (l.locus.kind === 'media') {
      if (ref?.id && l.locus.resource?.id === ref.id) return true;
      if (mediaPath && l.locus.path === mediaPath) return true;
    }
    if (l.locus.kind === 'figure') {
      if (sha256 && l.locus.sha256 === sha256) return true;
      if (mediaPath && l.locus.path === mediaPath) return true;
    }
    return false;
  }), [collab.loci, ref?.id, mediaPath, sha256]);

  const viewThreads = useMemo(() => {
    const all = props.snapshot.annotations ?? [];
    const out: Array<{
      thread: any;
      label: string;
      state: string;
      provenance: StickyProvenance | null;
      region?: { x: number; y: number; width: number; height: number };
      marks?: string[];
      page?: number;
    }> = [];
    for (const raw of all) {
      const t = raw as any;
      if (t.anchor?.kind === 'media' && ref?.id && ref?.version) {
        const proj = projectMediaNote(t, { resource: { id: ref.id, version: ref.version }, path: mediaPath });
        if (!proj?.applies) continue;
        out.push({
          thread: t,
          label: describeAnchor(t),
          state: proj.state,
          provenance: proj.state === 'projected'
            ? { state: 'projected', summary: isPdf ? uiText("Earlier PDF version · page position unverified") : uiText("This note is from an earlier image. Its position on this version is unverified.") }
            : null,
          ...(isPdf
            ? proj.state === 'exact' ? pageRegion(proj.region, pdfCount) : {}
            : { region: proj.region }),
        });
      } else if (t.anchor?.kind === 'figure') {
        const proj = projectFigureNote(t, { revision: activeRevision, page: isPdf ? page : undefined, sha256, path: mediaPath ?? undefined });
        if (!proj.applies) continue;
        out.push({
          thread: t,
          label: describeAnchor(t),
          state: proj.state,
          provenance: proj.state === 'projected'
            ? { state: 'projected', summary: uiText("Projected onto new render via entity keys") }
            : proj.state === 'outdated'
              ? { state: 'outdated', summary: uiText("Anchored on an earlier plot render; original marks may have changed") }
              : null,
          marks: proj.marks,
          page: t.anchor.figure?.page,
          region: proj.state === 'exact' ? t.anchor.bbox ?? markRegion(markSurface, proj.marks) : undefined,
        });
      }
    }
    return out;
  }, [props.snapshot.annotations, ref?.id, ref?.version, mediaPath, sha256, activeRevision, isPdf, page, pdfCount, markSurface]);

  const spotForRegion = useCallback((region?: { x: number; y: number; width: number; height: number }): StickyAnchorSpot | null => {
    const ov = overlayRef.current;
    if (!ov || !region) return null;
    const r = ov.getBoundingClientRect();
    return {
      left: r.left + region.x * r.width,
      top: r.top + region.y * r.height,
      right: r.left + (region.x + region.width) * r.width,
      bottom: r.top + (region.y + region.height) * r.height,
      placement: 'right',
    };
  }, []);

  const onPinFigureNote = (target: { figure: { revision?: string; occurrenceId?: string; cellId?: string; plot?: number; path?: string; sha256?: string; page?: number }; layer?: number; marks: string[]; entities?: { keyColumn: string; values: string[] }; label: string }) => {
    if (!canAnnotate) return;
    const bbox = markRegion(markSurface, target.marks);
    const anchoredPage = isPdf ? (target.figure.page ?? page) : target.figure.page;
    setComposer({
      anchor: {
        kind: 'figure',
        figure: {
          ...target.figure,
          ...(activeRevision && !target.figure.revision ? { revision: activeRevision } : {}),
          ...(mediaPath && !target.figure.path ? { path: mediaPath } : {}),
          ...(anchoredPage !== undefined ? { page: anchoredPage } : {}),
        },
        ...(target.layer !== undefined ? { layer: target.layer } : {}),
        marks: target.marks,
        ...(bbox ? { bbox } : {}),
        ...(target.entities ? { entities: target.entities } : {}),
        label: target.label.slice(0, 200),
      },
      label: target.entities?.values.length
        ? uiText("Plot · {0}{1}", target.entities.values.slice(0, 2).join(', '), target.entities.values.length > 2 ? ` +${target.entities.values.length - 2}` : '')
        : target.label,
      spot: quick.target?.spot ?? spotForRegion(bbox),
    });
  };

  const normalizedPoint = (e: React.PointerEvent) => {
    // The overlay can be a frame behind a zoom or scroll. Record against
    // the surface under the pointer, never an earlier overlay rectangle.
    const el = paintedElement();
    const rect = el && paintedBounds(el);
    if (!rect || rect.width < 2 || rect.height < 2) return null;
    return {
      x: clamp01((e.clientX - rect.left) / rect.width),
      y: clamp01((e.clientY - rect.top) / rect.height),
    };
  };

  const onOverlayDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary || !canAnnotate || composer) return;
    if (!(e.target instanceof Element) || e.target.closest('[data-sticky-pin]')) return;
    if (annotating ? !overlayRef.current?.contains(e.target) : !e.target.matches('img,canvas[data-pdf-page]')) return;
    const p = normalizedPoint(e);
    if (!p) return;
    e.preventDefault();
    dragStart.current = p;
    setDraftBox({ x: p.x, y: p.y, width: 0, height: 0 });
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onOverlayMove = (e: React.PointerEvent) => {
    if (!dragStart.current) return;
    const p = normalizedPoint(e);
    if (!p) return;
    const s = dragStart.current;
    setDraftBox({
      x: Math.min(s.x, p.x),
      y: Math.min(s.y, p.y),
      width: Math.abs(p.x - s.x),
      height: Math.abs(p.y - s.y),
    });
  };

  const onOverlayUp = (e: React.PointerEvent) => {
    const s = dragStart.current;
    dragStart.current = null;
    if (!s) {
      if (e.button === 0 && !annotating && markSurface && e.target instanceof Element && e.target.closest('.fig-canvas'))
        quick.setTarget({ spot: spotFromPoint(e.clientX, e.clientY, 'below') });
      return;
    }
    setDraftBox(null);
    const end = normalizedPoint(e);
    if (!end) return;
    const region = dragRegion(s, end);
    if (annotating) openRegion(region);
    else quick.setTarget({ region, spot: spotFromPoint(e.clientX, e.clientY, 'below') });
  };

  function openRegion(region: Region) {
    if (!ref?.id || !ref.version) return;
    setAnnotating(false);
    const location = isPdf ? (uiText("Page") + " ") + page + ' of ' + pdfCount : Math.round(region.x * 100) + '%, ' + Math.round(region.y * 100) + '%';
    const label = title.slice(0, 150) + ' · ' + location;
    setComposer({
      anchor: {
        kind: 'media', resource: { id: ref.id, version: ref.version },
        ...(mediaPath ? { path: mediaPath } : {}),
        region: isPdf ? resourceRegion(region, page, pdfCount) : region, label,
      },
      label, spot: spotForRegion(region),
    });
  }

  const activeIds = useMemo(() => new Set(sticky.visibleEntries.map(e => e.id)), [sticky.visibleEntries]);

  // Only exact, current-version regions have image coordinates.
  const inspected = !isBoundFigure && sticky.openId
    ? viewThreads.find(t => t.thread.annotationId === sticky.openId && t.state === 'exact')?.region : undefined;
  const media = (
    isPdf && ref?.id && ref.version ?
      <Suspense fallback={<p role="status">{uiText("Opening PDF…")}</p>}>
        <PdfPage active={props.active} client={props.client} projectId={props.projectId} principalId={props.principalId}
          filename={mediaPath?.split('/').pop() || title} filePath={mediaPath ?? undefined}
          resource={{ id: ref.id, version: ref.version }} resourceBytes={resourceBytes} retainedVersion={retainedVersion}
          page={page} requestedPage={requestedPage ?? undefined}
          onPage={next => handlePdfPage(next, true)} onClampPage={clamped => handlePdfPage(clamped, false)}
          onDismissOutOfRange={() => setRequestedPage(null)} onCount={handlePdfCount}
          maxReadBytes={(props.snapshot.limits.resources as { maxReadBytes?: number } | undefined)?.maxReadBytes}/>
      </Suspense> :
      <MediaView
        view={props.view}
        projectId={props.projectId}
        client={props.client}
        active={props.active}
        fit={fit}
        zoom={fit || isBoundFigure ? 1 : scale}
        zoomFocus={inspected && { x: inspected.x + inspected.width / 2, y: inspected.y + inspected.height / 2 }}
        onZoom={isBoundFigure ? undefined : changeScale}
        onScale={setRenderedScale}
        onSize={setSize}
        maxReadBytes={(props.snapshot.limits.resources as { maxReadBytes?: number } | undefined)?.maxReadBytes}
        mimeType={mimeType}
      />
  );
  const overlay = imgBox && (
      <div
        ref={overlayRef}
        className={'rho-media-overlay' + (annotating ? ' annotating' : '')}
        style={{ left: imgBox.left, top: imgBox.top, width: imgBox.width, height: imgBox.height, right: 'auto', bottom: 'auto',
          clipPath: imgBox.clip ? 'inset(' + imgBox.clip + 'px 0 0)' : undefined }}
      >
        {mediaLoci.filter(l => l.locus.region).map(l => {
          const r = l.locus.region!;
          return (
            <div
              key={'locus-' + l.agentKey}
              className="rho-media-pin-box locus"
              style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.width * 100}%`, height: `${r.height * 100}%` }}
            >
              <span className="rho-media-pin-tag">✦ {l.agentName}</span>
            </div>
          );
        })}
        {viewThreads.filter(t => t.region && (!t.page || t.page === page) && t.thread.status !== 'resolved').map(({ thread, label, region, state }, idx) => {
          const first = thread.messages?.[0];
          const isAgent = typeof first?.author === 'string' && first.author.startsWith('agent:');
          const who = first ? collab.agentInfo(first.author).name : uiText("Note");
          const body = String(first?.draft?.text ?? '').replace(/\s+/g, ' ').trim();
          const isOpen = activeIds.has(thread.annotationId);
          const live = resolveNoteLiveActivity(thread, collab);
          const tip = live
            ? `${live.agentName} · ${live.stepText || uiText("Working")}`
            : (body ? `${who}: ${body.slice(0, 88)}` : label);
          return (
            <div
              key={thread.annotationId}
              className={
                'rho-media-pin-box' +
                (isAgent ? ' agent' : '') +
                (isOpen ? ' active' : '') +
                (live?.state === 'working' ? ' is-working' : live?.state === 'waiting-input' ? ' is-waiting' : '')
              }
              style={{ left: `${region!.x * 100}%`, top: `${region!.y * 100}%`, width: `${region!.width * 100}%`, height: `${region!.height * 100}%` }}
            >
              <button type="button" data-sticky-pin="true" data-annotation-id={thread.annotationId} className="rho-media-pin-tag"
                style={{ ...(region!.y < .04 ? { top: 0 } : {}), ...(region!.x > .9 ? { left: 'auto', right: 0 } : {}) }}
                title={tip}
                onClick={e => {
                  e.stopPropagation();
                  setComposer(null);
                  if (thread.anchor?.marks?.length) setFocusNote({ marks: thread.anchor.marks, seq: ++focusSeq.current });
                  sticky.toggleNote(thread.annotationId, spotForRegion(region) ?? spotFromElement(e.currentTarget));
                }}>
                {live ? <span className={'rho-live-beacon sm' + (live.state === 'waiting-input' ? ' waiting' : '')} aria-hidden="true" /> : <Icon name="sticky" size={10} />}
                <span>{isAgent ? who : '#' + (idx + 1)}</span>
                {state === 'projected' && <span>· {uiText("Earlier image")}</span>}
              </button>
            </div>
          );
        })}
        {(() => {
          const anchor = composer?.anchor;
          const preview = anchor?.kind === 'media' ? pageRegion(anchor.region as Region, isPdf ? pdfCount : 1) : undefined;
          const previewBox = draftBox ?? quick.target?.region ?? (preview?.page === page ? preview.region : anchor?.bbox as Region | undefined);
          return previewBox ? (
            <div
              className="rho-media-draft-box"
              style={{ left: `${previewBox.x * 100}%`, top: `${previewBox.y * 100}%`, width: `${previewBox.width * 100}%`, height: `${previewBox.height * 100}%` }}
            />
          ) : null;
        })()}
      </div>
  );
  const canReadFigure = props.snapshot.catalog.operations.some(o => o.method === 'figure.read' && o.state === 'available' && o.authorized);
  const hasFigureSidecar = Boolean(
    mediaPath
    && /\.png$/i.test(mediaPath)
    && (props.shell?.projectFiles?.() ?? []).some(f => f.path === mediaPath + '.rho.json'),
  );
  useEffect(() => {
    setPdfCount(1); setPdfLoaded(false); setOriginal(false); setBinding(null); setResolvedMeta(null);
    setAnnotating(false); setComposer(null);
    const pending = isPdf && mediaPath ? consumePdfPage(props.projectId, mediaPath) : null;
    if (pending) {
      setPage(pending.page);
      setRequestedPage(pending.page);
      return;
    }
    const saved = readingKey ? readingStateCache.get(readingKey) : null;
    setScale(saved?.zoom ?? 'fit');
    setSize(null);
    setPage(saved?.page ?? 1);
    setRequestedPage(null);
  }, [sha256, mediaPath, isPdf, props.projectId, readingKey]);
  useEffect(() => {
    if (!isPdf || !mediaPath || !props.active) return;
    const pending = consumePdfPage(props.projectId, mediaPath);
    if (pending) applyRequestedPdfPage(pending.page);
  }, [isPdf, mediaPath, props.active, props.projectId, applyRequestedPdfPage]);
  useEffect(() => {
    if (!isPdf || !mediaPath) return;
    return subscribePdfPage(req => {
      if (req.projectId !== props.projectId || req.path !== mediaPath) return;
      consumePdfPage(req.projectId, req.path);
      applyRequestedPdfPage(req.page);
    });
  }, [isPdf, props.projectId, mediaPath, applyRequestedPdfPage]);
  useEffect(() => {
    if (!props.active) return;
    return subscribeStickyFocus(req => {
      const match = viewThreads.find(t => t.thread.annotationId === req.annotationId);
      if (!match) return false;
      setComposer(null);
      if (match.page) setPage(match.page);
      if (match.marks?.length) setFocusNote({ marks: match.marks, seq: ++focusSeq.current });
      sticky.openNoteAt(match.thread.annotationId, spotForRegion(match.region));
      return true;
    });
  }, [props.active, viewThreads, spotForRegion, sticky.openNoteAt]);
  useEffect(() => {
    if (annotating) {
      const cancel = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && !event.isComposing) {
          setAnnotating(false); setDraftBox(null); dragStart.current = null;
        }
      };
      window.addEventListener('keydown', cancel);
      return () => window.removeEventListener('keydown', cancel);
    }
  }, [annotating]);
  useEffect(() => {
    if (!props.active || !canReadFigure || !sha256 || !/^[a-f0-9]{64}$/.test(sha256)) return;
    let live = true;
    // Probe retained durable figure assets and sidecars directly without waking Kernel or triggering
    // 404 responses on ordinary static images.
    void props.client.call('figure.read', { projectId: props.projectId, sha256, ...(mediaPath ? { path: mediaPath } : {}), form: 'probe' }).then(
      res => {
        if (!live) return;
        const r = res as { found?: boolean; figure?: { pages?: number; revision?: string } };
        if (r.found && r.figure?.revision) {
          const pages = r.figure.pages ?? 1;
          // Resolve once per opened media view: preserve the originally opened revision so a newer
          // byte-identical write never silently rebinds an already-displayed figure.
          setBinding(prev => ({ sha256, pages, bound: true, revision: prev?.sha256 === sha256 && prev.revision ? prev.revision : r.figure!.revision }));
          if (isPdf) setPdfCount(pages);
        } else {
          setBinding(prev => prev?.sha256 === sha256 && prev.bound ? prev : { sha256, pages: 1, bound: false });
        }
      },
      () => { if (live) setBinding(prev => prev?.sha256 === sha256 && prev.bound ? prev : { sha256, pages: 1, bound: false }); },
    );
    return () => { live = false; };
  }, [props.client, props.projectId, refreshKey(props.snapshot, 'figure.changed', 'kernel.changed'), props.active, canReadFigure, hasFigureSidecar, sha256, mediaPath, isPdf]);

  const related = useRef<HTMLDialogElement>(null);
  const [choices, setChoices] = useState<{ path: string; basis: string }[]>([]);
  function showFiles() {
    if (!mediaPath || !props.shell?.openPath) return;
    const sections = notesMeaning(props.shell.projectNotes?.() ?? '').filter(section =>
      section.statements.some(s => s.links.includes(mediaPath)));
    const mentioned = new Set(sections.flatMap(section => section.statements.flatMap(s => s.links)));
    const folder = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);
    const files = (props.shell.projectFiles?.() ?? []).filter(f => /\.(csv|r|py|qmd|rmd)$/i.test(f.path));
    setChoices([
      ...files.filter(f => mentioned.has(f.path)).map(f => ({ path: f.path, basis: uiText("Same section in project notes") })),
      ...files.filter(f => !mentioned.has(f.path) && folder(f.path) === folder(mediaPath)).map(f => ({ path: f.path, basis: uiText("Same folder") })),
      ...files.filter(f => !mentioned.has(f.path) && folder(f.path) !== folder(mediaPath)).map(f => ({ path: f.path, basis: uiText("Elsewhere in the project") })),
    ]);
    related.current?.showModal();
  }

  const figure = props.active && props.shell?.figure && isBoundFigure && !original && sha256
    ? props.shell.figure({
      client: props.client,
      projectId: props.projectId,
      file: { ...(mediaPath ? { path: mediaPath } : {}), sha256, ...(isPdf ? { page } : {}), ...(!isPdf && binding?.revision ? { revision: binding.revision } : {}) },
      label: isPdf ? title + (" " + uiText("· Page") + " ") + page : title,
      name: isPdf ? title + (" " + uiText("· Page") + " ") + page : title,
      fit,
      cursor: refreshKey(props.snapshot, 'figure.changed', 'kernel.changed'),
      fallback: media,
      onPinNote: canAnnotate ? onPinFigureNote : undefined,
      onMarkSurface: setMarkSurface,
      onResolved: meta => setResolvedMeta({ revision: meta.revision, page: meta.page ?? (isPdf ? page : 1), sha256: meta.sha256 ?? sha256 }),
      renderPinAction: pin => !quick.target?.region && quick.action(pin, isPdf ? (uiText("Page") + " ") + page : undefined),
      focusNote,
    })
    : null;

  return (
    <div className="rho-sticky-layer">
      <dialog className="media-sources" ref={related} aria-label={uiText("Find tables and code")}>
        <div><h2>{uiText("Tables and code")}</h2><button onClick={() => related.current?.close()} aria-label={uiText("Close file choices")}><Icon name="close" size={16} /></button></div>
        <p>{uiText("These are places to check. No row link to")} {mediaPath} {uiText("has been verified.")}</p>
        {!choices.length && <p>{uiText("No CSV tables or scripts in the current project listing.")}</p>}
        {choices.map(({ path, basis }, index) => <div key={path} className="media-choice">
          {choices[index - 1]?.basis !== basis && <h3>{basis}</h3>}
          <button onClick={() => { related.current?.close(); props.shell?.openPath?.(path); }}>
            <Icon name={isTablePath(path) ? 'table' : 'code'} size={16} />{path}
          </button>
        </div>)}
      </dialog>
      {props.active && props.headerTarget && (size || canAnnotate || (!isBoundFigure && binding !== null)) && createPortal(
        <span className="media-controls">
          {!isPdf && !isBoundFigure && (
            <span className="media-static-badge" title={uiText("Static image · not row-bound. No matching figure data was found for this image")}>
              {uiText("Static image")}<span> {uiText("· not row-bound")}</span>
            </span>
          )}
          {!isPdf && !isBoundFigure && mediaPath && props.shell?.openPath &&
            <button type="button" className="rho-view-notes-btn media-find-sources" aria-haspopup="dialog"
              aria-label={uiText("Find tables & code")} title={uiText("Find tables & code")} onClick={showFiles}>
              <Icon name="table" size={12} /><span>{uiText("Find tables & code")}</span>
            </button>}
          {size && <span className="media-size">{size.width} × {size.height}</span>}
          {size && mimeType === 'image/tiff' && <span>{uiText("First TIFF page")}</span>}
          {size && !isPdf && !isBoundFigure && <ImageZoom scale={scale} rendered={renderedScale} onChange={changeScale} inspecting={!!inspected} />}
          {size && (isPdf || isBoundFigure) && (
            <span className="segmented" role="group" aria-label={uiText("Figure size")}>
              <button aria-pressed={fit} onClick={() => setScale('fit')}>{uiText("Fit")}</button>
              <button aria-pressed={scale === 1} aria-label={uiText("Actual size")} onClick={() => setScale(1)}>100%</button>
            </span>
          )}
          {canAnnotate && (
            <button
              type="button"
              data-sticky-pin="true"
              disabled={!imgBox || !!composer}
              className={'rho-view-notes-btn' + (annotating ? ' open has-open' : '')}
              aria-pressed={annotating}
              title={uiText("Click or drag to attach a note to any area")}
              onClick={() => setAnnotating(v => !v)}
            >
              <Icon name="sticky-plus" size={12} />
              <span>{annotating ? uiText("Drag to mark an area · Cancel") : isBoundFigure ? uiText("Stick note on area") : uiText("Stick note")}</span>
            </button>
          )}
        </span>,
        props.headerTarget,
      )}
      <ViewNotesHeaderPill
        headerTarget={props.headerTarget}
        active={props.active}
        threads={viewThreads.map(({ thread, label, state }) => ({ thread, label, state }))}
        hasOpenCards={sticky.visibleEntries.length > 0}
        onFoldAll={sticky.foldAll}
        onSelectThread={(annotationId, fallbackSpot) => {
          setComposer(null);
          const match = viewThreads.find(t => t.thread.annotationId === annotationId);
          if (match?.page) setPage(match.page);
          if (match?.marks?.length) {
            setFocusNote({ marks: match.marks, seq: ++focusSeq.current });
          }
          sticky.openNoteAt(annotationId, spotForRegion(match?.region) ?? fallbackSpot);
        }}
      />
      {isPdf && isBoundFigure && binding && <div className="pdf-figure-controls" role="group" aria-label={uiText("PDF figure pages")}>
        {binding.pages > 1 && !original && <>
          <button type="button" className="text-button" disabled={page <= 1} onClick={() => setPage(page - 1)}>{uiText("Previous")}</button>
          <span>{uiText("Page")} {page} {uiText("of")} {binding.pages}</span>
          <button type="button" className="text-button" disabled={page >= binding.pages} onClick={() => setPage(page + 1)}>{uiText("Next")}</button>
        </>}
        <button type="button" className="text-button" onClick={() => setOriginal(!original)}>{original ? uiText("Interactive figure") : uiText("Original PDF")}</button>
      </div>}
      <div className="rho-sticky-main rho-media-stage" ref={stageRef}
        onPointerDown={onOverlayDown} onPointerMove={onOverlayMove} onPointerUp={onOverlayUp}
        onPointerCancel={() => { dragStart.current = null; setDraftBox(null); }}>
        {figure ?? media}
        {overlay}
      </div>
      {quick.target?.region && quick.action(target => openRegion(target.region!))}
      {props.active && composer && (
        <StickyNoteComposer
          projectId={props.projectId}
          client={props.client}
          anchor={composer.anchor}
          anchorLabel={composer.label}
          spot={composer.spot}
          onCreated={(created, handoff) => {
            const spot = composer.spot;
            setComposer(null);
            sticky.openNoteAt(created.annotationId, spot, handoff);
          }}
          onCancel={() => setComposer(null)}
        />
      )}
      {props.active && sticky.visibleEntries.map((entry, idx) => {
        const hit = viewThreads.find(t => t.thread.annotationId === entry.id);
        if (!hit || (hit.page && hit.page !== page)) return null;
        const { thread, label, provenance, marks } = hit;
        return (
          <StickyNoteCard
            initialHandoff={entry.initialHandoff}
            key={thread.annotationId}
            thread={thread}
            projectId={props.projectId}
            client={props.client}
            principalId={props.principalId}
            anchorLabel={label}
            currentPath={mediaPath}
            provenance={provenance}
            spot={entry.spot}
            pinnedOnScreen={entry.pinned}
            stackIndex={idx}
            onTogglePinOnScreen={force => sticky.togglePinOnScreen(thread.annotationId, entry.spot, force)}
            onFocusAnchor={marks?.length ? () => setFocusNote({ marks, seq: ++focusSeq.current }) : undefined}
            onDeleted={id => sticky.foldNote(id)}
            onClose={() => sticky.foldNote(thread.annotationId)}
          />
        );
      })}
    </div>
  );
}

export const entry: UiContribution = {
  entryVersion: '0.1-draft',
  owner: 'rho-plugins.media',
  package: '@rho-workspace/plugin-media',
  packageVersion: '0.4.0',
  component: 'rho.media',
  componentVersion: '0.2.0',
  propsSchema: { type: 'object', properties: { title: { type: 'string' } } },
  bindings: { data: 'resource' },
  requiredOperations: ['resource.read'],
  commands: [],
  selection: [],
  View: Media
};
