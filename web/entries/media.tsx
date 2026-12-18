import { tablePath as isTablePath } from '../sources.js';
import { notesMeaning } from '../../src/notes-meaning.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
  useFloatingStickyNotes,
  type StickyAnchorSpot,
  type StickyProvenance,
} from '../sticky-notes.js';

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function Media(props: UiViewProps) {
  const collab = useStudioCollab();
  const ref = props.view.bindings.data as { id?: string; version?: string } | undefined;
  const resource = props.snapshot.resources.find(r => r.id === ref?.id && r.version === ref?.version);
  const mediaPath = (resource?.provenance as { originalPath?: string } | undefined)?.originalPath ?? resource?.path ?? null;
  const mimeType = typeof resource?.format === 'object' && typeof resource.format.mimeType === 'string' ? resource.format.mimeType : undefined;
  const canAnnotate = props.snapshot.catalog.operations.some(o => o.method === 'annotation.create' && o.state === 'available' && o.authorized);

  const [fit, setFit] = useState(true);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [annotating, setAnnotating] = useState(false);
  const [draftBox, setDraftBox] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [composer, setComposer] = useState<{ anchor: Record<string, unknown>; label: string; spot: StickyAnchorSpot | null } | null>(null);
  const sticky = useFloatingStickyNotes();
  const focusSeq = useRef(0);
  const [focusNote, setFocusNote] = useState<{ marks: string[]; seq: number } | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  const [imgBox, setImgBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);

  // Pixel-lock the normalized [0..1] annotation overlay to the exact rendered <img> bounds
  // inside .rho-media-stage so pins never drift into letterbox whitespace when resizing or toggling Fit/100%.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let raf = 0;
    const sync = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const img = stage.querySelector('img');
        if (!img) { setImgBox(null); return; }
        const sr = stage.getBoundingClientRect();
        const ir = img.getBoundingClientRect();
        if (ir.width < 2 || ir.height < 2) { setImgBox(null); return; }
        setImgBox(prev => {
          const next = { left: ir.left - sr.left, top: ir.top - sr.top, width: ir.width, height: ir.height };
          if (prev && Math.abs(prev.left - next.left) < 0.5 && Math.abs(prev.top - next.top) < 0.5 && Math.abs(prev.width - next.width) < 0.5 && Math.abs(prev.height - next.height) < 0.5) return prev;
          return next;
        });
      });
    };
    const ro = new ResizeObserver(sync);
    ro.observe(stage);
    const mo = new MutationObserver(() => {
      const img = stage.querySelector('img');
      if (img) { ro.observe(img); img.addEventListener('load', sync, { once: true }); }
      sync();
    });
    mo.observe(stage, { childList: true, subtree: true, attributes: true });
    stage.addEventListener('scroll', sync, { capture: true, passive: true });
    const existingImg = stage.querySelector('img');
    if (existingImg) { ro.observe(existingImg); existingImg.addEventListener('load', sync, { once: true }); }
    sync();
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      stage.removeEventListener('scroll', sync, { capture: true });
    };
  }, [fit, size?.width, size?.height, props.active]);

  const sha256 = ref?.version;
  const title = String(props.view.props.title ?? 'figure');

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
            ? { state: 'projected', summary: 'Anchored on an earlier image version · normalized coordinates preserved' }
            : null,
          region: proj.region,
        });
      } else if (t.anchor?.kind === 'figure') {
        const proj = projectFigureNote(t, { sha256, path: mediaPath ?? undefined });
        if (!proj.applies) continue;
        out.push({
          thread: t,
          label: describeAnchor(t),
          state: proj.state,
          provenance: proj.state === 'projected'
            ? { state: 'projected', summary: 'Projected onto new render via entity keys' }
            : proj.state === 'outdated'
              ? { state: 'outdated', summary: 'Anchored on an earlier plot render; original marks may have changed' }
              : null,
          marks: proj.marks,
        });
      }
    }
    return out;
  }, [props.snapshot.annotations, ref?.id, ref?.version, mediaPath, sha256]);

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

  const onPinFigureNote = useCallback((target: { figure: { cellId?: string; plot?: number; path?: string; sha256?: string }; layer?: number; marks: string[]; entities?: { keyColumn: string; values: string[] }; label: string }) => {
    if (!canAnnotate) return;
    const sr = stageRef.current?.getBoundingClientRect();
    setComposer({
      anchor: {
        kind: 'figure',
        figure: { ...target.figure, ...(mediaPath && !target.figure.path ? { path: mediaPath } : {}) },
        ...(target.layer !== undefined ? { layer: target.layer } : {}),
        marks: target.marks,
        ...(target.entities ? { entities: target.entities } : {}),
        label: target.label,
      },
      label: target.entities?.values.length
        ? `Plot · ${target.entities.values.slice(0, 2).join(', ')}${target.entities.values.length > 2 ? ` +${target.entities.values.length - 2}` : ''}`
        : target.label,
      spot: sr ? { left: sr.right - 310, top: sr.top + 36, right: sr.right - 290, bottom: sr.top + 56, placement: 'below' } : null,
    });
  }, [canAnnotate, mediaPath]);

  const normalizedPoint = (e: React.PointerEvent) => {
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0.5, y: 0.5 };
    return {
      x: clamp01((e.clientX - rect.left) / rect.width),
      y: clamp01((e.clientY - rect.top) / rect.height),
    };
  };

  const onOverlayDown = (e: React.PointerEvent) => {
    if (!annotating || e.button !== 0) return;
    e.preventDefault();
    const p = normalizedPoint(e);
    dragStart.current = p;
    setDraftBox({ x: p.x, y: p.y, width: 0, height: 0 });
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onOverlayMove = (e: React.PointerEvent) => {
    if (!dragStart.current) return;
    const p = normalizedPoint(e);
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
    if (!s || !ref?.id || !ref?.version) { setDraftBox(null); return; }
    const p = normalizedPoint(e);
    const w = Math.abs(p.x - s.x);
    const h = Math.abs(p.y - s.y);
    const region = (w < 0.025 && h < 0.025)
      ? { x: clamp01(p.x - 0.07), y: clamp01(p.y - 0.06), width: 0.14, height: 0.12 }
      : { x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), width: Math.max(0.03, w), height: Math.max(0.03, h) };
    setDraftBox(null);
    setAnnotating(false);
    const regionLabel = `${title} · (${Math.round(region.x * 100)}%, ${Math.round(region.y * 100)}%)`;
    setComposer({
      anchor: {
        kind: 'media',
        resource: { id: ref.id, version: ref.version },
        ...(mediaPath ? { path: mediaPath } : {}),
        region,
        label: regionLabel,
      },
      label: regionLabel,
      spot: spotForRegion(region),
    });
  };

  const activeIds = useMemo(() => new Set(sticky.visibleEntries.map(e => e.id)), [sticky.visibleEntries]);

  const media = (
    <div ref={stageRef} className="rho-media-stage">
      <MediaView
        view={props.view}
        projectId={props.projectId}
        client={props.client}
        active={props.active}
        fit={fit}
        onSize={setSize}
        maxReadBytes={(props.snapshot.limits.resources as { maxReadBytes?: number } | undefined)?.maxReadBytes}
        mimeType={mimeType}
      />
      <div
        ref={overlayRef}
        className={'rho-media-overlay' + (annotating ? ' annotating' : '')}
        style={imgBox ? { left: imgBox.left, top: imgBox.top, width: imgBox.width, height: imgBox.height, right: 'auto', bottom: 'auto' } : undefined}
        onPointerDown={onOverlayDown}
        onPointerMove={onOverlayMove}
        onPointerUp={onOverlayUp}
        onPointerCancel={() => { dragStart.current = null; setDraftBox(null); }}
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
        {viewThreads.filter(t => t.region && t.thread.status !== 'resolved').map(({ thread, label, region }, idx) => {
          const first = thread.messages?.[0];
          const isAgent = typeof first?.author === 'string' && first.author.startsWith('agent:');
          const who = first ? collab.agentInfo(first.author).name : 'Note';
          const body = String(first?.draft?.text ?? '').replace(/\s+/g, ' ').trim();
          const isOpen = activeIds.has(thread.annotationId);
          return (
            <button
              key={thread.annotationId}
              type="button"
              data-sticky-pin="true"
              className={'rho-media-pin-box' + (isAgent ? ' agent' : '') + (isOpen ? ' active' : '')}
              style={{ left: `${region!.x * 100}%`, top: `${region!.y * 100}%`, width: `${region!.width * 100}%`, height: `${region!.height * 100}%` }}
              title={body ? `${who}: ${body.slice(0, 88)}` : label}
              onClick={e => {
                e.stopPropagation();
                setComposer(null);
                sticky.toggleNote(thread.annotationId, spotFromElement(e.currentTarget, 'right'));
              }}
            >
              <span className="rho-media-pin-tag">
                <Icon name="sticky" size={10} />
                <span>{isAgent ? who : `#${idx + 1}`}</span>
              </span>
            </button>
          );
        })}
        {(() => {
          const previewBox = draftBox ?? (composer?.anchor?.kind === 'media'
            ? (composer.anchor.region as { x: number; y: number; width: number; height: number } | undefined) ?? null
            : null);
          return previewBox ? (
            <div
              className="rho-media-draft-box"
              style={{ left: `${previewBox.x * 100}%`, top: `${previewBox.y * 100}%`, width: `${previewBox.width * 100}%`, height: `${previewBox.height * 100}%` }}
            />
          ) : null;
        })()}
      </div>
    </div>
  );

  const isPdf = mimeType === 'application/pdf' || /\.pdf$/i.test(title);
  const canReadFigure = props.snapshot.catalog.operations.some(o => o.method === 'figure.read' && o.state === 'available' && o.authorized);
  const canReadKernel = props.snapshot.catalog.operations.some(o => o.method === 'kernel.read' && o.state === 'available' && o.authorized);
  const hasFigureSidecar = Boolean(
    mediaPath
    && /\.png$/i.test(mediaPath)
    && (props.shell?.projectFiles?.() ?? []).some(f => f.path === mediaPath + '.rho.json'),
  );
  const [binding, setBinding] = useState<{ sha256: string; pages: number; bound: boolean } | null>(null);
  const [page, setPage] = useState(1);
  const [original, setOriginal] = useState(false);
  useEffect(() => {
    setPage(1); setOriginal(false); setBinding(null);
    if (!props.active || !canReadFigure || !sha256 || !/^[a-f0-9]{64}$/.test(sha256)) return;
    let live = true;
    const probeFigure = () => props.client.call('figure.read', { projectId: props.projectId, sha256, ...(mediaPath ? { path: mediaPath } : {}), form: 'selections' }).then(
      res => {
        const pages = (res as { figure: { pages?: number } }).figure.pages ?? 1;
        if (live) setBinding({ sha256, pages, bound: true });
      },
      () => { if (live) setBinding({ sha256, pages: 1, bound: false }); },
    );
    if (hasFigureSidecar || !canReadKernel) {
      void probeFigure();
      return () => { live = false; };
    }
    // Check cold kernel metadata first so static PNGs and PDFs without a saved figure record or
    // `.rho.json` sidecar do not trigger blind `figure.read` 404 responses.
    void props.client.call('kernel.read', { projectId: props.projectId, limit: 200 }).then(
      res => {
        if (!live) return;
        const cells = (res as { cells?: Array<{ saved?: Array<{ sha256?: string; figure?: unknown; page?: number }> }> })?.cells ?? [];
        const matched = cells.some(cell => (cell.saved ?? []).some(saved => saved?.sha256 === sha256 && (saved.figure || saved.page)));
        const truncated = Boolean((res as { truncated?: boolean; hasMore?: boolean })?.truncated || (res as { hasMore?: boolean })?.hasMore);
        if (matched || truncated) void probeFigure();
        else setBinding({ sha256, pages: 1, bound: false });
      },
      () => { if (live) setBinding({ sha256, pages: 1, bound: false }); },
    );
    return () => { live = false; };
  }, [props.client, props.projectId, props.snapshot.cursor, props.active, canReadFigure, canReadKernel, hasFigureSidecar, sha256, mediaPath]);

  const isBoundFigure = Boolean(sha256 && binding?.sha256 === sha256 && binding.bound);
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
      ...files.filter(f => mentioned.has(f.path)).map(f => ({ path: f.path, basis: 'Same section in project notes' })),
      ...files.filter(f => !mentioned.has(f.path) && folder(f.path) === folder(mediaPath)).map(f => ({ path: f.path, basis: 'Same folder' })),
      ...files.filter(f => !mentioned.has(f.path) && folder(f.path) !== folder(mediaPath)).map(f => ({ path: f.path, basis: 'Elsewhere in the project' })),
    ]);
    related.current?.showModal();
  }

  const figure = props.active && props.shell?.figure && isBoundFigure && !original && sha256
    ? props.shell.figure({
      client: props.client,
      projectId: props.projectId,
      file: { ...(mediaPath ? { path: mediaPath } : {}), sha256, ...(isPdf ? { page } : {}) },
      label: isPdf ? title + ' · Page ' + page : title,
      name: isPdf ? title + ' · Page ' + page : title,
      fit,
      cursor: props.snapshot.cursor,
      fallback: media,
      onPinNote: canAnnotate ? onPinFigureNote : undefined,
      focusNote,
    })
    : null;

  return (
    <div className="rho-sticky-layer">
      <dialog className="media-sources" ref={related} aria-label="Find tables and code">
        <div><h2>Tables and code</h2><button onClick={() => related.current?.close()} aria-label="Close file choices"><Icon name="close" size={16} /></button></div>
        <p>These are places to check. No row link to {mediaPath} has been verified.</p>
        {!choices.length && <p>No CSV tables or scripts in the current project listing.</p>}
        {choices.map(({ path, basis }, index) => <div key={path} className="media-choice">
          {choices[index - 1]?.basis !== basis && <h3>{basis}</h3>}
          <button onClick={() => { related.current?.close(); props.shell?.openPath?.(path); }}>
            <Icon name={isTablePath(path) ? 'table' : 'code'} size={16} />{path}
          </button>
        </div>)}
      </dialog>
      {props.headerTarget && !isPdf && (size || canAnnotate || (!isBoundFigure && binding !== null)) && createPortal(
        <span className="media-controls">
          {!isBoundFigure && (
            <span className="media-static-badge" title="No matching figure data was found for this image">
              Static image · not row-bound
            </span>
          )}
          {!isBoundFigure && mediaPath && props.shell?.openPath &&
            <button type="button" className="rho-view-notes-btn" aria-haspopup="dialog" onClick={showFiles}>
              <Icon name="table" size={12} />Find tables &amp; code
            </button>}
          {size && <span className="media-size">{size.width} × {size.height}</span>}
          {size && (
            <span className="segmented" role="group" aria-label="Figure size">
              <button aria-pressed={fit} onClick={() => setFit(true)}>Fit</button>
              <button aria-pressed={!fit} aria-label="Actual size" onClick={() => setFit(false)}>100%</button>
            </span>
          )}
          {canAnnotate && (
            <button
              type="button"
              data-sticky-pin="true"
              className={'rho-view-notes-btn' + (annotating ? ' open has-open' : '')}
              aria-pressed={annotating}
              title="Click or drag a spot on the image to stick a note"
              onClick={() => setAnnotating(v => !v)}
            >
              <Icon name="sticky-plus" size={12} />
              <span>{annotating ? 'Cancel' : 'Stick note'}</span>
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
          if (match?.marks?.length) {
            setFocusNote({ marks: match.marks, seq: ++focusSeq.current });
          }
          sticky.openNoteAt(annotationId, spotForRegion(match?.region) ?? fallbackSpot);
        }}
      />
      {isPdf && isBoundFigure && binding && <div className="pdf-figure-controls" role="group" aria-label="PDF figure pages">
        {binding.pages > 1 && !original && <>
          <button type="button" className="text-button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {page} of {binding.pages}</span>
          <button type="button" className="text-button" disabled={page >= binding.pages} onClick={() => setPage(page + 1)}>Next</button>
        </>}
        <button type="button" className="text-button" onClick={() => setOriginal(!original)}>{original ? 'Interactive figure' : 'Original PDF'}</button>
      </div>}
      <div className="rho-sticky-main" key={page}>{figure ?? media}</div>
      {composer && (
        <StickyNoteComposer
          projectId={props.projectId}
          client={props.client}
          anchor={composer.anchor}
          anchorLabel={composer.label}
          spot={composer.spot}
          onCreated={created => {
            const spot = composer.spot;
            setComposer(null);
            sticky.openNoteAt(created.annotationId, spot);
          }}
          onCancel={() => setComposer(null)}
        />
      )}
      {sticky.visibleEntries.map((entry, idx) => {
        const hit = viewThreads.find(t => t.thread.annotationId === entry.id);
        if (!hit) return null;
        const { thread, label, provenance, marks } = hit;
        return (
          <StickyNoteCard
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
