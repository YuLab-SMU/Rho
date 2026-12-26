import { uiText } from '../i18n/messages.js';
/// <reference types="vite/client" />
import { useEffect, useRef, useState } from 'react';
import { mediaByteBudget, readWhole } from '@rho-workspace/plugin-media/ui';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&url';
import type { BrowserClient } from '../../src/browser.js';
import './pdf-page.css';

GlobalWorkerOptions.workerSrc = worker;
const defaultPixels = 6_000_000;

// One page at a time. Keep a stable local surface for pointer coordinates even
// in embedded browsers that do not supply a native PDF viewer.
export default function PdfPage({ client, projectId, resource, active = true, page, onPage, onCount, filename, maxReadBytes, maxPixels = defaultPixels }: {
  client: BrowserClient; projectId: string; resource: { id: string; version: string };
  active?: boolean; page?: number; onPage?: (page: number) => void; onCount?: (count: number) => void;
  filename?: string; maxReadBytes?: number; maxPixels?: number;
}) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [url, setUrl] = useState('');
  const [current, setCurrent] = useState(1), [zoom, setZoom] = useState(false);
  const [ready, setReady] = useState(0), [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { id, version } = resource;
  const number = page ?? current, go = onPage ?? setCurrent;
  useEffect(() => {
    setReady(0); setPdf(null); setFailure(''); setCurrent(1); setUrl('');
    if (!active) return;
    const controller = new AbortController();
    let original: string | undefined;
    let load: ReturnType<typeof getDocument> | undefined;
    void readWhole(client, projectId, { id, version }, mediaByteBudget, maxReadBytes, controller.signal)
      .then(async data => {
        if (controller.signal.aborted) return;
        // Save the exact bound bytes before the PDF worker takes ownership.
        // Replay already supplies download controls outside this viewer.
        if (filename) {
          original = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }));
          setUrl(original);
        }
        load = getDocument({ data, useWasm: false });
        const doc = await load.promise;
        if (!controller.signal.aborted) { setPdf(doc); onCount?.(doc.numPages); }
      })
      .catch(e => { if (!controller.signal.aborted) setFailure(e instanceof Error ? e.message : uiText("Could not read this PDF.")); });
    return () => {
      controller.abort();
      if (original) URL.revokeObjectURL(original);
      void load?.destroy();
    };
  }, [active, client, projectId, id, version, filename, maxReadBytes, onCount, attempt]);
  useEffect(() => {
    if (!pdf || !active) return;
    let disposed = false, render: RenderTask | undefined;
    setReady(0); setFailure('');
    void pdf.getPage(number).then(async sheet => {
      const target = canvas.current;
      if (!target || disposed) return;
      const { width, height } = sheet.getViewport({ scale: 1 });
      const scale = Math.min(2.5, Math.sqrt(maxPixels / (width * height)), 8192 / Math.max(width, height));
      const viewport = sheet.getViewport({ scale });
      target.width = Math.max(1, Math.floor(viewport.width));
      target.height = Math.max(1, Math.floor(viewport.height));
      render = sheet.render({ canvas: target, viewport });
      await render.promise;
      if (!disposed) { setReady(number); sheet.cleanup(); }
    }).catch(e => { if (!disposed) setFailure(e instanceof Error ? e.message : uiText("Could not display this page.")); });
    return () => { disposed = true; render?.cancel(); };
  }, [pdf, active, number, maxPixels]);
  if (!active) return null;
  return <div className="rho-pdf" data-rho-view-state={failure ? 'error' : ready === number ? 'ready' : 'loading'}>
    {(pdf || url) && <div className="rho-pdf-tools" role="group" aria-label={uiText("PDF page")}>
      {pdf && <>
        {pdf.numPages > 1 && <button disabled={number === 1} onClick={() => go(number - 1)}>{uiText("Previous")}</button>}
        <span>{uiText("Page")} {number} {uiText("of")} {pdf.numPages}</span>
        {pdf.numPages > 1 && <button disabled={number === pdf.numPages} onClick={() => go(number + 1)}>{uiText("Next")}</button>}
        <button aria-pressed={zoom} onClick={() => setZoom(value => !value)}>{zoom ? uiText("Fit page") : uiText("Fit width")}</button>
      </>}
      {url && <>
        <a href={url} target="_blank" rel="noopener noreferrer">{uiText("Open in new tab")}</a>
        <a href={url} download={filename}>{uiText("Download")}</a>
      </>}
    </div>}
    <div className={'rho-pdf-scroll' + (zoom ? ' zoom' : '')} key={number}>
      {failure ? <p role="alert">{failure} <button onClick={() => setAttempt(v => v + 1)}>{uiText("Try again")}</button></p> :
        ready !== number && <p role="status">{uiText("Opening page")} {number}…</p>}
      <canvas ref={canvas} hidden={ready !== number || !!failure} data-pdf-page={ready === number && !failure ? number : undefined}
        aria-label={(uiText("PDF page") + " ") + number}/>
    </div>
  </div>;
}
