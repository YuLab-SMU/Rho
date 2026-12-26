import { uiText } from './i18n/messages.js';
import { useEffect, useRef, useState } from 'react';
import type { BrowserClient } from '../src/browser.js';
import { Icon } from './icons.js';

type Version = { id: string; version: string };
export type TextRequest = { path: string; resource?: Version; problem?: string };
type Page = { text: string; start: number; end: number; more: boolean };

// Inspect one bounded resource page at a time, even if the table parser
// rejected the header or a later row. Never switch from a snapshot to disk.
export function TableText({ client, projectId, request, close }: {
  client: BrowserClient; projectId: string; request: TextRequest; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState('');
  const [offsets, setOffsets] = useState([0]);
  const [ref, setRef] = useState(request.resource);
  const offset = offsets.at(-1)!;
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    if (ref) return;
    let live = true;
    client.call('resource.capture', { projectId, path: request.path, declaration: {
      path: request.path, kind: 'file', format: { mimeType: 'text/plain' },
    } }).then(r => { if (live) setRef({ id: r.id, version: r.version }); }, e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [client, projectId, request.path, ref]);
  useEffect(() => {
    if (!ref) return;
    let live = true;
    setPage(undefined);
    setError('');
    client.call('resource.read', { projectId, resource: ref, offset }).then(r => {
      if (!live) return;
      const bytes = Uint8Array.from(atob(r.data), c => c.charCodeAt(0));
      // Carry a split UTF-8 sequence into the next page.
      const chunk = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, { stream: r.more });
      const newline = chunk.lastIndexOf('\n');
      const text = r.more && newline >= 0 ? chunk.slice(0, newline + 1) : chunk;
      const end = offset + new TextEncoder().encode(text).length;
      if (end === offset && r.more) throw new Error(uiText("The read limit is too small for one character."));
      setPage({ text, start: offset, end, more: r.more });
    }).catch(e => { if (live) setError(e instanceof TypeError ? uiText("This file is not valid UTF-8 text.") : e.message); });
    return () => { live = false; };
  }, [client, projectId, ref, offset]);
  return <dialog ref={dialog} className="table-text" aria-label={(uiText("Text of") + " ") + request.path} onCancel={close}>
    <header><strong title={request.path}>{request.path}</strong>
      <span>{uiText("Read only")}{ref && ' · ' + ref.version.slice(0, 10)}</span>
      <button type="button" className="icon-button" aria-label={uiText("Close text")} onClick={close}><Icon name="close" size={16}/></button>
    </header>
    {request.problem && <p>{request.problem}</p>}
    {error ? <p role="alert">{error}</p> : page ? page.end ? <pre key={offset} tabIndex={0}>{page.text}</pre> : <p>{uiText("This file is empty.")}</p> : <p>{uiText("Reading text…")}</p>}
    {(offset || page?.more) ? <footer>
      <button className="small-button" disabled={!offset} onClick={() => setOffsets(offsets.slice(0, -1))}>{uiText("Previous")}</button>
      <span>{page && (uiText("Bytes") + " ") + (page.start + 1).toLocaleString() + '–' + page.end.toLocaleString()}</span>
      <button className="small-button" disabled={!page?.more} onClick={() => page && setOffsets([...offsets, page.end])}>{uiText("Next")}</button>
    </footer> : null}
  </dialog>;
}
