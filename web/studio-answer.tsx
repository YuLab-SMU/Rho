import { uiText } from './i18n/messages.js';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { markdownBlocks } from '../src/agent-markdown.js';
import { answerBlocks, answerFile, answerSections } from '../src/studio-answer.js';
import type { StudioMessage } from '../src/studio-chapters.js';
import type { StudioVersion } from '../src/studio-layout.js';
import { ProviderMark } from './brand-marks.js';
import { Icon } from './icons.js';
import { CopyButton, MarkdownBlocks, MarkdownFiles, type FileMention } from './markdown.js';
import { imageLimits } from './previews.js';
import { useProcess, type Process } from './process-context.js';
import { ReviewDialog } from './review-dialog.js';
import { Snapshot } from './snapshot.js';
import { tablePath } from './sources.js';
import { clock } from './timeline-kinds.js';
import './review.css';
import './studio-answer.css';

const PdfPage = lazy(() => import('./entries/pdf-page.js'));
const Media = lazy(() => import('@rho-workspace/plugin-media/ui').then(m => ({ default: m.MediaView })));
type Files = Process['answerFiles'];
type Resource = StudioVersion['resource'];
const imageTypes = new Map([['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
  ['svg', 'image/svg+xml'], ['gif', 'image/gif'], ['webp', 'image/webp']]);

// Download only on an explicit click. Protect tab memory with the service's
// configured file limit. The reader rejects oversize or incomplete results.
function Download({ files, path, resource, label }: { files: Files; path: string; resource?: Resource; label: string }) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => () => request.current?.abort(), []);
  async function save() {
    if (request.current) return;
    const { client, snapshot } = files, projectId = snapshot.project.id;
    const { signal } = request.current = new AbortController();
    setBusy(true); setError('');
    try {
      const { readWhole } = await import('@rho-workspace/plugin-media/ui');
      const limit = (snapshot.limits.resources as { maxFileBytes?: number })?.maxFileBytes ?? imageLimits.bytes;
      const kept = resource ?? await client.call('resource.capture', { projectId, path }, signal);
      const bytes = await readWhole(client, projectId, { id: kept.id, version: kept.version }, limit, undefined, signal);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
      link.download = path.split('/').at(-1)!;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (e) {
      if (!signal.aborted) setError(e instanceof Error ? e.message : uiText("Could not download this file."));
    } finally {
      request.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }
  return <>
    <button type="button" className="answer-file" disabled={busy} title={path} onClick={() => void save()}>
      <Icon name="download" size={15}/>{busy ? uiText("Preparing…") : label}
      {!resource && <small>{uiText("Current file")}</small>}
    </button>
    {error && <span role="alert">{error}</span>}
  </>;
}

function Illustration({ files, version, alt, type, show }: {
  files: Files; version: StudioVersion; alt: string; type: string; show: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const { client, snapshot: { project } } = files;
  const { id, version: digest } = version.resource;
  useEffect(() => {
    const controller = new AbortController();
    let blob: string | undefined;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void import('@rho-workspace/plugin-media/ui').then(async ({ readWhole }) => {
        const bytes = await readWhole(client, project.id, { id, version: digest }, imageLimits.bytes, undefined, controller.signal);
        if (!controller.signal.aborted) setUrl(blob = URL.createObjectURL(new Blob([bytes], { type })));
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    });
    observer.observe(ref.current!);
    return () => { observer.disconnect(); controller.abort(); if (blob) URL.revokeObjectURL(blob); };
  }, [client, project.id, id, digest, type]);
  return <button ref={ref} type="button" className="answer-figure" aria-label={(uiText("Enlarge") + " ") + alt} onClick={show}>
    {failed ? <span>{uiText("Preview unavailable ·")} {alt}</span> : url ?
      <img src={url} alt={alt} onError={() => setFailed(true)} /> : <span>{uiText("Loading image…")}</span>}
    <span className="answer-expand"><Icon name="fit" size={16}/></span>
  </button>;
}

// A directory listing is not historical evidence. Open today's file only
// after an explicit click and keep it labelled throughout the preview.
function AttachmentReader({ files, path, title, version, type, close }: {
  files: Files; path: string; title: string; version?: StudioVersion; type?: string; close: () => void;
}) {
  const { client, snapshot } = files, projectId = snapshot.project.id;
  const [resource, setResource] = useState<Resource | undefined>(version?.resource);
  const [error, setError] = useState('');
  useEffect(() => {
    if (version) return;
    const controller = new AbortController();
    const method = tablePath(path) ? 'agent.activity.capture' : 'resource.capture';
    void client.call(method, { projectId, path }, controller.signal)
      .then(ref => { if (!controller.signal.aborted) setResource({ id: ref.id, version: ref.version }); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message || uiText("Could not open the current file.")); });
    return () => controller.abort();
  }, [client, projectId, path, version]);
  return <ReviewDialog label={title} onClose={close}>
    <div className="reader-head answer-reader">
      <h2>{title}</h2><small>{version ? (uiText("Captured") + " ") + clock(version.at, true) : uiText("Current file · No copy from this step")}</small>
      {resource && <Download files={files} path={path} resource={resource} label={uiText("Download")}/>}
      <button type="button" aria-label={uiText("Close preview")} onClick={close}><Icon name="close"/></button>
    </div>
    {error ? <p role="alert">{error}</p> : !resource ? <p role="status">{uiText("Opening current file…")}</p> :
      type ? <div className="answer-media"><Suspense fallback={<span>{uiText("Opening…")}</span>}>
        {type === 'application/pdf' ? <PdfPage client={client} projectId={projectId} resource={resource}/> :
          <Media active client={client} projectId={projectId} fit mimeType={type}
            view={{ id: 'answer-' + resource.id, props: { title }, bindings: { data: resource } }}/>}
      </Suspense></div> : <MarkdownFiles.Provider value={null}>
        <Snapshot client={client} projectId={projectId} path={path} resource={resource}/>
      </MarkdownFiles.Provider>}
  </ReviewDialog>;
}

function Attachment({ files, path, version, label, image }: {
  files: Files; path: string; version?: StudioVersion; label: string; image: boolean;
}) {
  const [open, setOpen] = useState(false);
  const title = path.split('/').at(-1)!, ext = title.split('.').at(-1)!.toLowerCase();
  const type = ext === 'pdf' ? 'application/pdf' : imageTypes.get(ext);
  // The Files owner accepts up to 8 MiB per ordinary snapshot. Let the
  // person locate a larger local delivery without attempting that capture.
  if (!version && (files.current.get(path)?.bytes ?? 0) > imageLimits.bytes) {
    return <span className="answer-local" title={uiText("Current file exceeds the preview limit")}>
      {label}<small>{uiText("Current file")}</small><code>{path}</code><CopyButton text={path} label={uiText("Copy project path")}/>
    </span>;
  }
  if ((type && !image && ext !== 'pdf') || /^(zip|tar|gz|bz2|xz|7z)$/.test(ext))
    return <Download files={files} path={path} resource={version?.resource} label={label} />;
  const show = () => setOpen(true), close = () => setOpen(false);
  return <>
    {type && image && version && ext !== 'pdf' ? <Illustration files={files} version={version} type={type} alt={label} show={show}/> :
      <button type="button" className="answer-file" title={path} onClick={show}>
        <Icon name={tablePath(path) ? 'table' : 'document'} size={15}/>{label}
        {!version && <small>{uiText("Current file")}</small>}
      </button>}
    {open && createPortal(<AttachmentReader {...{ files, path, title, version, type, close }}/>, document.body)}
  </>;
}

export function StudioAnswer({ message }: { message: StudioMessage }) {
  const process = useProcess();
  const [folded, fold] = useState(false);
  const blocks = useMemo(() => answerBlocks(markdownBlocks(message.text)), [message.text]);
  const pair = answerSections(blocks);
  const files = process?.answerFiles;
  function reference(mention: FileMention, label: string) {
    if (!files || !process) return label;
    const file = answerFile(mention.path, files.snapshot.project, process.files, message.at);
    if (!file || (!file.version && !files.current.has(file.path)))
      return <span className="answer-missing">{label} <small>{uiText("Unavailable")}</small></span>;
    return <Attachment key={file.path + '/' + (file.version?.resource.version ?? 'disk')} files={files}
      path={file.path} version={file.version} label={label} image={mention.image}/>;
  }
  return <section className="studio-answer" aria-label={message.author + (" " + uiText("answer"))}>
    <header>
      <button type="button" className="answer-toggle" aria-expanded={!folded} onClick={() => fold(!folded)}>
        <ProviderMark name={message.author} size={18}/><strong>{message.author}</strong>
        <span>{uiText("Answer")}</span><Icon name="chevron" size={14}/>
      </button>
      <CopyButton text={message.text} label={uiText("Copy answer")}/>
    </header>
    <MarkdownFiles.Provider value={reference}>
      {folded ? <div className="answer-summary"><MarkdownBlocks blocks={blocks.slice(0, 1)}/></div> :
        pair ? <>
          {!!pair.lead.length && <MarkdownBlocks blocks={pair.lead}/>}
          <div className="answer-pair"><MarkdownBlocks blocks={pair.figure}/><MarkdownBlocks blocks={pair.body}/></div>
          {!!pair.rest.length && <MarkdownBlocks blocks={pair.rest}/>}
        </> : <MarkdownBlocks blocks={blocks}/>}
    </MarkdownFiles.Provider>
  </section>;
}
