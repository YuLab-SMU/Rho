import { uiText } from './i18n/messages.js';
import { useEffect, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { ReviewDialog } from './review-dialog.js';
import { Icon } from './icons.js';
import { readPreview } from './previews.js';

import { fileRef, reviewPath, type Entry, type Ref } from '../src/recorded-files.js';
type Source = { path?: string; namespace?: string; entityKey?: string; rows?: Record<string, unknown>[] };
type Props = {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  thread: RhoOutput<'annotation.read'>;
  open: (ref: Ref) => void;
};

// One preview per path. A second registration of the same bytes must not displace
// a retained copy. Nothing in this list supplies evidence to annotation.decide.
function projectFiles(entries: Entry[]) {
  const byPath = new Map<string, Entry>();
  for (const item of entries) {
    const path = reviewPath(item), previous = byPath.get(path);
    if (!path || previous?.version === item.version && previous.availability === 'available') continue;
    byPath.delete(path);
    byPath.set(path, item);
  }
  return [...byPath.values()].reverse();
}

type Row = Record<string, unknown>;
function Fields({ row, match, label }: { row: Row; match?: Row; label: string }) {
  const [open, setOpen] = useState(false);
  const fields = Object.keys(row), title = match ? uiText("Compare fields") : uiText("Original row");
  return <>
    <button className="row-open" onClick={() => setOpen(true)}>{title} <Icon name="chevron" size={12} /></button>
    {open && <ReviewDialog label={title} onClose={() => setOpen(false)}>
      <div className="reader-head">
        <h2>{label}</h2>
        <button onClick={() => setOpen(false)} aria-label={uiText("Close row")}><Icon name="close" /></button>
      </div>
      <div className="review-table-scroll row-fields">
        <table>
          <thead><tr><th>{uiText("Field")}</th><th>{uiText("Original")}</th>{match && <th>{uiText("Compared")}</th>}</tr></thead>
          <tbody>{fields.map(field => {
            const present = match && Object.hasOwn(match, field);
            return <tr key={field} data-changed={!!present && match[field] !== row[field]}>
              <th>{field}</th><td>{String(row[field] ?? uiText("Missing"))}</td>
              {match && <td>{present ? String(match[field] ?? uiText("Missing")) : uiText("No field")}</td>}
            </tr>;
          })}</tbody>
        </table>
      </div>
    </ReviewDialog>}
  </>;
}

// Ask the table owner for an exact key, including when it lies outside the first
// page. Absence is meaningful only for a successful read in the same namespace.
function RowCheck({ client, projectId, source, row, target }: {
  client: BrowserClient; projectId: string; source: Source; row: Row; target: Entry;
}) {
  const field = source.entityKey!, value = String(row[field]);
  const [answer, setAnswer] = useState<{ match?: Row; note: string; failed?: boolean }>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    setAnswer(undefined);
    client.call('data.page', {
      projectId, resource: fileRef(target), offset: 0, limit: 1,
      filter: { column: field, op: 'eq', value }
    }).then(page => {
      if (!live) return;
      const match = page.rows[0];
      if (page.entityKey !== field || page.namespace !== source.namespace ||
          (match ? match[field] !== value || page.filtered !== 1 : page.filtered !== 0)) {
        setAnswer({ note: uiText("Cannot compare these row keys.") });
      } else setAnswer({ match, note: match ? uiText("Row found") : uiText("No matching row") });
    }, () => live && setAnswer({ failed: true, note: uiText("Could not check this version.") }));
    return () => { live = false; };
  }, [projectId, target.id, target.version, field, value, source.namespace, attempt]);
  return <div className="row-check">
    <div><strong>{value}</strong><span role="status">{answer?.note ?? uiText("Checking…")}</span></div>
    {answer?.failed &&
      <button onClick={() => retry(attempt + 1)}>{uiText("Try again")}</button>}
    <Fields row={row} label={value} match={answer?.match} />
  </div>;
}

function Figure({ client, snapshot, item }: Pick<Props, 'client' | 'snapshot'> & { item: Entry }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let live = true;
    void readPreview(client, snapshot, { path: reviewPath(item), resource: item, bytes: item.bytes })
      .then(result => { if (live && result.kind === 'image') setUrl(result.url); });
    return () => { live = false; };
  }, [snapshot.project.id, item.id, item.version]);
  return url ? <img src={url} alt="" /> : null;
}

export function ReviewMaterials({ client, snapshot, thread, open }: Props) {
  const source = thread.source as Source, original = 'resource' in thread.anchor ? thread.anchor.resource : undefined;
  const files = projectFiles(snapshot.resources);
  const exact = original && snapshot.resources.find(item =>
    item.id === original.id && item.version === original.version);
  const path = exact ? reviewPath(exact) : ('path' in thread.anchor && thread.anchor.path) || source?.path;
  // A byte-only disk check cannot declare or replace a keyed table.
  const table = projectFiles(snapshot.resources.filter(item => item.kind === 'table' &&
    reviewPath(item) === path))[0];
  const target = table && original && table.version !== original.version ? table : undefined;
  const rows = source?.entityKey ? source.rows?.filter(row => typeof row[source.entityKey!] === 'string') ?? [] : [];
  const questionedFile = exact ?? (path ? files.find(item => reviewPath(item) === path) : undefined);
  const others = files.filter(item => reviewPath(item) !== path);
  const figure = others.find(item => /\.(png|jpg|jpeg|svg)$/i.test(reviewPath(item)));
  const documents = others.filter(item => /\.(md|txt|json)$/i.test(reviewPath(item))).slice(0, 3);
  const rest = others.filter(item => item !== figure && !documents.includes(item));
  function file(item: Entry, showThumb = false, versionTag?: string) {
    const name = reviewPath(item);
    return <button className="review-file" key={item.id + item.version}
      title={name + (versionTag ? ' · ' + versionTag : '')} onClick={() => open(fileRef(item))}>
      {showThumb && <Figure client={client} snapshot={snapshot} item={item} />}
      <span><Icon name={/\.(png|jpg|jpeg|svg)$/i.test(name) ? 'image' : item.kind === 'table' ? 'table' : 'document'} size={16} />
        <span className="review-file-name">
          <span>{name.split('/').at(-1)}</span>
          {versionTag && <code className="review-file-ver">{versionTag}</code>}
        </span>
        <Icon name="chevron" size={13} /></span>
    </button>;
  }
  return <>
    {!!rows.length && <div className="row-checks">
      <h2>{target ? uiText("Row comparison") : uiText("Rows in the question")}</h2>
      {target && original && <p>{uiText("Matching")} <strong>{source.entityKey}</strong> {uiText("in another version of the same file ·")} {target.version.slice(0, 8)}</p>}
      {rows.slice(0, 3).map((row, i) => target && source.namespace ?
        <RowCheck key={target.id + target.version + i} client={client} projectId={snapshot.project.id}
          source={source} row={row} target={target} /> :
        <Fields key={i} row={row} label={String(row[source.entityKey!])} />)}
      {rows.length > 3 && <small>{uiText("Showing 3 of")} {rows.length} {uiText("referenced rows.")}</small>}
      {table && file(table)}
      {thread.sourceStatus?.state === 'source-unavailable' && (
        <small>{uiText("The original source is unavailable. The question retains its selected rows.")}</small>
      )}
    </div>}
    {!rows.length && questionedFile && <div className="review-sources review-subject-file">
      <h2>{uiText("File in this question")}</h2>
      <p>{uiText("Recorded version")} <code>{questionedFile.version.slice(0, 8)}</code>{target ? (" " + uiText("· newer version {0} also captured", target.version.slice(0, 8))) : ''}.</p>
      {file(questionedFile, /\.(png|jpg|jpeg|svg)$/i.test(reviewPath(questionedFile)), target ? uiText("Questioned · {0}", questionedFile.version.slice(0, 8)) : undefined)}
      {target && target.version !== questionedFile.version && file(target, false, uiText("Latest · {0}", target.version.slice(0, 8)))}
    </div>}
    {!!others.length && <div className="review-sources">
      <h2>{uiText("Other project files")}</h2>
      <p>{uiText("Open a recorded version to read it. The file on disk may differ.")}</p>
      {documents.map(item => file(item))}
      {figure && file(figure, false)}
      {!!rest.length && <details>
        <summary>{rest.length} {uiText("more")} {rest.length === 1 ? uiText("file") : uiText("files")}</summary>
        {rest.map(item => file(item))}
      </details>}
    </div>}
  </>;
}
