import { uiText } from '../i18n/messages.js';
/// <reference types="vite/client" />
import { useEffect, useRef, useState } from 'react';
import { mediaByteBudget, readWhole } from '@rho-workspace/plugin-media/ui';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&url';
import type { BrowserClient } from '../../src/browser.js';
import { canOpenInLocalSystemViewer, formatMiB, hasDesktopOpenPath, launchLocalPdfInspection } from './selection.js';
import './pdf-page.css';

GlobalWorkerOptions.workerSrc = worker;
const defaultPixels = 6_000_000;
const budgetErrorPattern = /display budget|byte limit|preview limit/i;

// One page at a time. Keep a stable local surface for pointer coordinates even
// in embedded browsers that do not supply a native PDF viewer.
export default function PdfPage({
  client, projectId, principalId, resource, active = true, page, requestedPage, onPage, onClampPage,
  onDismissOutOfRange, onCount, filename, filePath, resourceBytes, retainedVersion = false, maxReadBytes,
  maxPixels = defaultPixels,
}: {
  client: BrowserClient; projectId: string; principalId?: string; resource: { id: string; version: string };
  active?: boolean; page?: number; requestedPage?: number; onPage?: (page: number) => void;
  onClampPage?: (page: number) => void; onDismissOutOfRange?: () => void; onCount?: (count: number) => void;
  filename?: string; filePath?: string; resourceBytes?: number; retainedVersion?: boolean;
  maxReadBytes?: number; maxPixels?: number;
}) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [url, setUrl] = useState('');
  const [current, setCurrent] = useState(1), [zoom, setZoom] = useState(false);
  const [ready, setReady] = useState(0), [failure, setFailure] = useState('');
  const [overBudget, setOverBudget] = useState<{ bytes: number | null; budget: number } | null>(null);
  const [launchState, setLaunchState] = useState<{ busy: boolean; message: string; error: string }>({ busy: false, message: '', error: '' });
  const [jumpInput, setJumpInput] = useState('');
  const [attempt, setAttempt] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { id, version } = resource;
  const number = page ?? current, go = onPage ?? setCurrent;
  const clampGo = onClampPage ?? go;
  const clampRef = useRef(clampGo);
  clampRef.current = clampGo;
  const numberRef = useRef(number);
  numberRef.current = number;
  const knownOverBudget = typeof resourceBytes === 'number' && resourceBytes > mediaByteBudget;

  useEffect(() => {
    setReady(0); setPdf(null); setFailure(''); setUrl(''); setLaunchState({ busy: false, message: '', error: '' });
    if (page === undefined) setCurrent(1);
    if (!active) { setOverBudget(null); return; }
    if (knownOverBudget) {
      setOverBudget({ bytes: resourceBytes!, budget: mediaByteBudget });
      return;
    }
    setOverBudget(null);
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
        if (!controller.signal.aborted) {
          setPdf(doc);
          onCount?.(doc.numPages);
          if (numberRef.current > doc.numPages) clampRef.current(1);
        }
      })
      .catch(e => {
        if (controller.signal.aborted) return;
        const msg = e instanceof Error ? e.message : uiText("Could not read this PDF.");
        if (budgetErrorPattern.test(msg)) setOverBudget({ bytes: resourceBytes ?? null, budget: mediaByteBudget });
        else setFailure(msg);
      });
    return () => {
      controller.abort();
      if (original) URL.revokeObjectURL(original);
      void load?.destroy();
    };
  }, [active, client, projectId, id, version, filename, maxReadBytes, onCount, attempt, knownOverBudget, resourceBytes]);

  const safePage = pdf ? Math.max(1, Math.min(number, pdf.numPages)) : Math.max(1, number);
  useEffect(() => {
    if (!pdf || !active) return;
    let disposed = false, render: RenderTask | undefined;
    setReady(0); setFailure('');
    void pdf.getPage(safePage).then(async sheet => {
      const target = canvas.current;
      if (!target || disposed) return;
      const { width, height } = sheet.getViewport({ scale: 1 });
      const scale = Math.min(2.5, Math.sqrt(maxPixels / (width * height)), 8192 / Math.max(width, height));
      const viewport = sheet.getViewport({ scale });
      target.width = Math.max(1, Math.floor(viewport.width));
      target.height = Math.max(1, Math.floor(viewport.height));
      render = sheet.render({ canvas: target, viewport });
      await render.promise;
      if (!disposed) { setReady(safePage); sheet.cleanup(); }
    }).catch(e => { if (!disposed) setFailure(e instanceof Error ? e.message : uiText("Could not display this page.")); });
    return () => { disposed = true; render?.cancel(); };
  }, [pdf, active, safePage, maxPixels]);

  if (!active) return null;

  const displayName = filename || filePath || uiText("PDF document");
  const targetPageHint = requestedPage ?? (number > 1 ? number : undefined);
  const shortVersion = version.slice(0, 12);

  if (overBudget) {
    const localViewer = canOpenInLocalSystemViewer(principalId);
    const openTarget = filePath || displayName;
    const handleLocalOpen = () => {
      if (launchState.busy) return;
      setLaunchState({ busy: true, message: '', error: '' });
      void launchLocalPdfInspection({ client, projectId, path: openTarget, page: targetPageHint }).then(
        res => setLaunchState({ busy: false, message: res.message, error: '' }),
        err => setLaunchState({ busy: false, message: '', error: err instanceof Error ? err.message : uiText("Could not open this file on the local machine.") }),
      );
    };
    return <div className="rho-pdf" data-rho-view-state="ready" data-pdf-budget="exceeded">
      <div className="rho-pdf-scroll">
        <div role="status" style={{
          margin: 'auto', maxWidth: 520, width: '100%', padding: '18px 20px', borderRadius: 10,
          border: '1px solid var(--color-hairline, #e1e6e3)', background: 'var(--color-surface, #fff)',
          color: 'var(--color-ink, #202927)', display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, lineHeight: 1.5,
        }}>
          <strong style={{ fontSize: 14, overflowWrap: 'anywhere' }}>{displayName}</strong>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 10px', fontSize: 12, color: 'var(--color-muted, #596560)' }}>
            {filePath && filePath !== displayName && <span data-pdf-path={filePath}>{filePath}</span>}
            {overBudget.bytes !== null && <span>{uiText("Size {0} · in-app preview limit 8 MiB", formatMiB(overBudget.bytes))}</span>}
            {retainedVersion && <span data-pdf-version={shortVersion} title={version}>{uiText("Retained snapshot · version {0}", shortVersion)}</span>}
            {targetPageHint !== undefined && <span data-pdf-target-page={targetPageHint}>{uiText("Requested page {0}", targetPageHint)}</span>}
          </div>
          <p style={{ margin: 0, color: 'var(--color-muted, #596560)' }}>
            {uiText("This PDF exceeds the 8 MiB in-app preview byte budget, so Rho kept the memory limit instead of loading the full file into browser memory.")}
          </p>
          {localViewer ? <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <button type="button" data-pdf-local-open="true" disabled={launchState.busy} onClick={handleLocalOpen}
              style={{ border: '1px solid var(--color-control-border, #cbd3ce)', background: 'var(--color-surface, #fff)', padding: '5px 11px', borderRadius: 6, fontWeight: 550 }}>
              {launchState.busy ? uiText("Opening…") : hasDesktopOpenPath() ? uiText("Open in system PDF reader") : uiText("Reveal project folder")}
            </button>
          </div> : <p data-pdf-remote-limit="true" style={{ margin: 0, color: 'var(--color-muted, #596560)' }}>
            {uiText("This remote or paired browser session cannot open files in a local system PDF reader. Open {0} directly on the machine holding the project{1}.", openTarget, targetPageHint ? uiText(" and go to page {0}", targetPageHint) : '')}
          </p>}
          {launchState.message && <p role="status" style={{ margin: 0, fontSize: 12.5 }}>{launchState.message}</p>}
          {launchState.error && <p role="alert" style={{ margin: 0, fontSize: 12.5, color: 'var(--color-failed, #b42318)' }}>{launchState.error}</p>}
        </div>
      </div>
    </div>;
  }

  const outOfRange = Boolean(pdf && requestedPage && requestedPage > pdf.numPages);
  const submitJump = (event: React.FormEvent) => {
    event.preventDefault();
    if (!pdf) return;
    const parsed = Number(jumpInput.trim());
    if (!Number.isSafeInteger(parsed) || parsed < 1) return;
    go(Math.min(parsed, pdf.numPages));
    setJumpInput('');
  };

  return <div className="rho-pdf" data-rho-view-state={failure ? 'error' : ready === safePage ? 'ready' : 'loading'}>
    {(pdf || url) && <div className="rho-pdf-tools" role="group" aria-label={uiText("PDF page")}>
      {pdf && <>
        {pdf.numPages > 1 && <button disabled={safePage <= 1} onClick={() => go(safePage - 1)}>{uiText("Previous")}</button>}
        <span>{uiText("Page")} {safePage} {uiText("of")} {pdf.numPages}</span>
        {pdf.numPages > 1 && <button disabled={safePage >= pdf.numPages} onClick={() => go(safePage + 1)}>{uiText("Next")}</button>}
        {pdf.numPages > 1 && <form onSubmit={submitJump} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <input type="number" min={1} max={pdf.numPages} value={jumpInput} onChange={e => setJumpInput(e.target.value)}
            aria-label={uiText("Go to page")} placeholder={String(safePage)}
            style={{ width: 52, padding: '2px 5px', fontSize: 12, borderRadius: 4, border: '1px solid var(--color-control-border, #cbd3ce)', background: 'var(--color-surface, #fff)', color: 'var(--color-ink, #202927)' }} />
          <button type="submit">{uiText("Go")}</button>
        </form>}
        <button aria-pressed={zoom} onClick={() => setZoom(value => !value)}>{zoom ? uiText("Fit page") : uiText("Fit width")}</button>
      </>}
      {retainedVersion && <span data-pdf-version={shortVersion} title={version} style={{ color: 'var(--color-muted, #596560)' }}>
        {uiText("Retained version {0}", version.slice(0, 8))}
      </span>}
      {url && <>
        <a href={url} target="_blank" rel="noopener noreferrer">{uiText("Open in new tab")}</a>
        <a href={url} download={filename}>{uiText("Download")}</a>
      </>}
    </div>}
    {outOfRange && pdf && <div role="status" data-pdf-page-notice="out-of-range" style={{
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '6px 12px',
      borderBottom: '1px solid var(--color-divider, #edf0ee)', background: 'var(--color-well, #f3f5f5)',
      color: 'var(--color-ink, #202927)', fontSize: 12.5, lineHeight: 1.45,
    }}>
      <span>{uiText("Requested page {0} exceeds this PDF's {1} pages. Printed or journal page numbers may differ from the PDF's physical page order — use page navigation to inspect the full document.", requestedPage!, pdf.numPages)}</span>
      {onDismissOutOfRange && <button type="button" onClick={onDismissOutOfRange}>{uiText("Dismiss")}</button>}
    </div>}
    <div className={'rho-pdf-scroll' + (zoom ? ' zoom' : '')} key={safePage}>
      {failure ? <p role="alert">{failure} <button onClick={() => setAttempt(v => v + 1)}>{uiText("Try again")}</button></p> :
        ready !== safePage && <p role="status">{uiText("Opening page")} {safePage}…</p>}
      <canvas ref={canvas} hidden={ready !== safePage || !!failure} data-pdf-page={ready === safePage && !failure ? safePage : undefined}
        aria-label={(uiText("PDF page") + " ") + safePage}/>
    </div>
  </div>;
}
