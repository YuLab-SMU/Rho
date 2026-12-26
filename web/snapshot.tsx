import { uiText } from './i18n/messages.js';
import { useEffect, useState } from 'react';
import { AgentMarkdown } from './markdown.js';
import type { BrowserClient } from '../src/browser.js';
export function Snapshot({
  client,
  projectId,
  resource,
  path = uiText("Snapshot")
}: {
  client: BrowserClient;
  projectId: string;
  resource: { id: string; version: string };
  path?: string;
}) {
  const [raw, setRaw] = useState(false);
  const [read, setRead] = useState<any>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true,
      url: string | undefined;
    setRaw(false);
    setRead(null);
    setError('');
    (async () => {
      const first = await client.call('resource.read', {
        projectId,
        resource,
        snapshotCursor: 'start',
        offset: 0
      });
      const metadata = first.resource;
      if (metadata.kind === 'table') {
        const p = await client.call('data.page', {
          projectId,
          resource,
          offset: 0,
          limit: 100
        });
        if (live) setRead({ table: p });
        return;
      }
      let data = atob(first.data),
        page = first;
      while (page.more && data.length < 8388608) {
        page = await client.call('resource.read', {
          projectId,
          resource,
          offset: page.nextOffset,
          snapshotCursor: page.nextSnapshotCursor
        });
        data += atob(page.data);
      }
      const bytes = Uint8Array.from(data, (c) => c.charCodeAt(0)),
        rawType =
          typeof metadata.format === 'object' && metadata.format
            ? String(metadata.format.mimeType ?? '')
            : '',
        extMime = /\.png$/i.test(path)
          ? 'image/png'
          : /\.jpe?g$/i.test(path)
            ? 'image/jpeg'
            : /\.svg$/i.test(path)
              ? 'image/svg+xml'
              : /\.gif$/i.test(path)
                ? 'image/gif'
                : /\.webp$/i.test(path)
                  ? 'image/webp'
                  : '',
        type = /^image\//.test(rawType) ? rawType : extMime || rawType || 'text/plain',
        isImage =
          /^image\/(png|jpeg|svg\+xml|gif|webp)$/.test(type) ||
          ((metadata.kind === 'media' || String(metadata.kind) === 'image') && !!extMime);
      if (isImage) {
        url = URL.createObjectURL(new Blob([bytes], { type }));
        if (live) setRead({ image: url });
      } else if (live && (metadata.kind === 'media' || String(metadata.kind) === 'image'))
        setRead({
          message:
            uiText("This version is retained. Export the evidence package to open its original bytes.")
        });
      else if (live)
        setRead({
          text: new TextDecoder().decode(bytes.slice(0, 65536), {
            stream: bytes.length > 65536
          }),
          cut: bytes.length > 65536
        });
    })().catch((e) => live && setError(e.message));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [projectId, path, resource.id, resource.version]);
  return (
    <section className="snapshot-view" aria-label={(uiText("Captured") + " ") + path}>
      <p>{uiText("Captured version")} {resource.version.slice(0, 12)} {uiText("· read only")}</p>
      {error ? (
        <p role="alert">{error}</p>
      ) : !read ? (
        <p>{uiText("Reading captured bytes…")}</p>
      ) : read.message ? (
        <p>{read.message}</p>
      ) : read.image ? (
        <img src={read.image} alt={path} />
      ) : read.table ? (
        <>
          <p>
            {read.table.rows.length === read.table.total ? read.table.total + (" " + uiText("rows")) :
              (uiText("First") + " ") + read.table.rows.length + (" " + uiText("of") + " ") + read.table.total + (" " + uiText("rows"))} · {read.table.columns.length} {uiText("columns")}
          </p>
          <div className="review-table-scroll">
            <table>
              <thead>
                <tr>
                  {read.table.columns.map((c: any) => (
                    <th key={c.name}>{c.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {read.table.rows.map((row: any, i: number) => (
                  <tr key={i}>
                    {read.table.columns.map((c: any) => (
                      <td key={c.name}>
                        {row[c.name] === null
                          ? uiText("Missing value")
                          : String(row[c.name])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <>
          {/\.md$/i.test(path) && !read.cut ? <>
            <button className="reader-raw" aria-pressed={raw} onClick={() => setRaw(!raw)}>
              {raw ? uiText("Show formatted text") : uiText("Show source")}
            </button>
            {raw ? <pre>{read.text}</pre> : <AgentMarkdown text={read.text} streaming={false} />}
          </> : <pre>{read.text}</pre>}
          {read.cut && (
            <p>
              {uiText("Preview limited to 64 KiB. The captured file is retained in full.")}
            </p>
          )}
        </>
      )}
    </section>
  );
}
