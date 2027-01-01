import { printedParts } from '../src/cell-output.js';
import { uiText } from './i18n/messages.js';
import { useEffect, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { StudioCell, StudioFile } from '../src/studio-layout.js';
import { readPreview, type Preview } from './previews.js';
import { tablePath } from './sources.js';

// Bound the amount of code and printed output rendered in a scrolling card.
// The Notebook or file editor still owns the full text.
const limits = { code: 7, output: 4, chars: 240 };
function Excerpt({ text, output = false }: { text: string; output?: boolean }) {
  const count = output ? limits.output : limits.code;
  const lines = text.trimEnd().split(/\r?\n/);
  return <span className="flow-excerpt-lines" data-output={output || undefined}>
    {lines.slice(0, count).map((line, i) => <span key={i}>
      {!output && <span aria-hidden="true">{i + 1}</span>}
      <code>{line.length > limits.chars ? line.slice(0, limits.chars) + '…' : line || ' '}</code>
    </span>)}
    {lines.length > count && <small>+ {lines.length - count} {uiText("more")} {lines.length === count + 1 ? uiText("line") : uiText("lines")}</small>}
  </span>;
}

export function CellPreview({ cell }: { cell: StudioCell }) {
  const text = printedParts(cell, true).join('\n').trim();
  const error = cell.outputs.find(o => o.kind === 'error')?.text ?? cell.problem;
  return <>
    <span className="flow-material-meta"><strong>{cell.purpose || uiText("Notebook")}</strong><span>{cell.state}</span></span>
    <Excerpt text={cell.code}/>
    {text && <><span className="flow-print-label">{uiText("Output")}</span><Excerpt text={text} output/></>}
    {error && <span className="flow-print-error">{error.slice(0, limits.chars)}</span>}
    {cell.cut && <small>{uiText("Some output was not retained.")}</small>}
  </>;
}

type Material = Extract<Preview, { kind: 'table' }> | { kind: 'code'; text: string; dirty: boolean };
export function MaterialPreview({ client, snapshot, file, documentId, resource, loading }: {
  client: BrowserClient; snapshot: WorkspaceSnapshot; file: StudioFile; documentId?: string | null;
  resource?: { id: string; version: string } | null; loading: boolean;
}) {
  const [result, setResult] = useState<Material | null>();
  const projectId = snapshot.project.id;
  const version = documentId ? snapshot.documents.find(d => d.id === documentId)?.version : undefined;
  useEffect(() => {
    if (loading) return;
    let live = true;
    const read = async (): Promise<Material | null> => {
      if (tablePath(file.path) && resource) {
        const p = await readPreview(client, snapshot, { path: file.path, resource: { ...resource, kind: 'table' } });
        return p.kind === 'table' ? p : null;
      }
      if (!documentId) return null;
      const doc = await client.call('document.read', { projectId, documentId });
      return { kind: 'code', text: doc.content, dirty: doc.dirty };
    };
    read().then(value => { if (live) setResult(value); }, () => { if (live) setResult(null); });
    return () => { live = false; };
  }, [loading, client, projectId, file.path, documentId, version, resource?.id, resource?.version]);
  if (loading || result === undefined) return <span className="flow-status">{uiText("Reading preview…")}</span>;
  if (!result) return <span className="flow-status">{uiText("Preview unavailable. Check the file in Studio.")}</span>;
  const where = result.kind === 'code' && result.dirty ? uiText("Unsaved edits")
    : result.kind === 'table' && file.versions.some(v => v.resource.id === resource?.id && v.resource.version === resource?.version) ? uiText("Saved version") : uiText("Current file");
  const count = (shown: number, total: number) => shown < total ? shown + ' of ' + total : String(total);
  return <>
    <span className="flow-material-meta">
      <strong>{file.access} · {where}</strong>
      {result.kind === 'table' && <span>{count(result.rows.length, result.total)} {uiText("rows ·")} {count(result.columns.length, result.width)} {uiText("cols")}</span>}
    </span>
    {result.kind === 'code' ? <Excerpt text={result.text}/> :
      <span className="flow-table-preview" style={{ gridTemplateColumns: 'repeat(' + result.columns.length + ', minmax(0, 1fr))' }}>
        {result.columns.map(name => <strong key={name} title={name}>{name}</strong>)}
        {result.rows.map((row, i) => result.columns.map(name =>
          <span key={i + ':' + name}>{String(row[name] ?? '')}</span>))}
      </span>}
  </>;
}
