import { useEffect, useState } from 'react';
import type { BrowserClient } from '../src/browser.js';
import { changedFields } from '../src/graph-findings.js';
import { uiText } from './i18n/messages.js';

export interface DiffVersion {
  id: string;
  version: string;
  label: string;
}

type DiffRow = { kind: 'same' | 'add' | 'del' | 'gap'; text: string };

const IMAGE_EXT = /\.(png|jpe?g|svg|gif|webp)$/i;
const MAX_TEXT_BYTES = 65536;
const MAX_LCS_LINES = 450;

function mimeFor(path: string, rawType: string) {
  if (/^image\//.test(rawType)) return rawType;
  if (/\.png$/i.test(path)) return 'image/png';
  if (/\.jpe?g$/i.test(path)) return 'image/jpeg';
  if (/\.svg$/i.test(path)) return 'image/svg+xml';
  if (/\.gif$/i.test(path)) return 'image/gif';
  if (/\.webp$/i.test(path)) return 'image/webp';
  return rawType || 'text/plain';
}

async function readResourceBytes(client: BrowserClient, projectId: string, resource: { id: string; version: string }, maxBytes: number) {
  const ref = { id: resource.id, version: resource.version };
  const first = await client.call('resource.read', {
    projectId,
    resource: ref,
    snapshotCursor: 'start',
    offset: 0,
  });
  let data = atob(first.data);
  let page = first;
  while (page.more && data.length < maxBytes) {
    page = await client.call('resource.read', {
      projectId,
      resource: ref,
      offset: page.nextOffset,
      snapshotCursor: page.nextSnapshotCursor,
    });
    data += atob(page.data);
  }
  const bytes = Uint8Array.from(data, c => c.charCodeAt(0));
  const rawType = typeof first.resource.format === 'object' && first.resource.format
    ? String(first.resource.format.mimeType ?? '')
    : '';
  return { bytes, kind: String(first.resource.kind ?? ''), rawType, cut: !!page.more || bytes.length > maxBytes };
}

function computeLineDiff(beforeText: string, afterText: string): { rows: DiffRow[]; added: number; removed: number; truncated: boolean } {
  const a = beforeText.replace(/\r\n/g, '\n').split('\n');
  const b = afterText.replace(/\r\n/g, '\n').split('\n');
  if (a.length > MAX_LCS_LINES || b.length > MAX_LCS_LINES) {
    // Fast bounded prefix/suffix diff for larger text files so Inspector stays snappy.
    let start = 0;
    const minLen = Math.min(a.length, b.length);
    while (start < minLen && a[start] === b[start]) start++;
    let endA = a.length - 1, endB = b.length - 1;
    while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }
    const rows: DiffRow[] = [];
    if (start > 2) rows.push({ kind: 'gap', text: `… ${start - 2} unchanged lines …` });
    for (let i = Math.max(0, start - 2); i < start; i++) rows.push({ kind: 'same', text: a[i]! });
    const delCount = Math.max(0, endA - start + 1);
    const addCount = Math.max(0, endB - start + 1);
    for (let i = start; i <= Math.min(endA, start + 40); i++) rows.push({ kind: 'del', text: a[i]! });
    if (delCount > 41) rows.push({ kind: 'gap', text: `… ${delCount - 41} more removed lines …` });
    for (let i = start; i <= Math.min(endB, start + 40); i++) rows.push({ kind: 'add', text: b[i]! });
    if (addCount > 41) rows.push({ kind: 'gap', text: `… ${addCount - 41} more added lines …` });
    for (let i = endA + 1; i <= Math.min(a.length - 1, endA + 2); i++) rows.push({ kind: 'same', text: a[i]! });
    return { rows, added: addCount, removed: delCount, truncated: delCount > 41 || addCount > 41 };
  }

  const n = a.length, m = b.length;
  const dp = new Int32Array((n + 1) * (m + 1));
  const width = m + 1;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] = a[i] === b[j]
        ? dp[(i + 1) * width + (j + 1)]! + 1
        : Math.max(dp[(i + 1) * width + j]!, dp[i * width + (j + 1)]!);
    }
  }
  const full: DiffRow[] = [];
  let i = 0, j = 0, added = 0, removed = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { full.push({ kind: 'same', text: a[i]! }); i++; j++; }
    else if (dp[(i + 1) * width + j]! >= dp[i * width + (j + 1)]!) { full.push({ kind: 'del', text: a[i]! }); removed++; i++; }
    else { full.push({ kind: 'add', text: b[j]! }); added++; j++; }
  }
  while (i < n) { full.push({ kind: 'del', text: a[i]! }); removed++; i++; }
  while (j < m) { full.push({ kind: 'add', text: b[j]! }); added++; j++; }

  // Keep 2 lines of context around every change.
  const keep = new Uint8Array(full.length);
  for (let k = 0; k < full.length; k++) {
    if (full[k]!.kind !== 'same') {
      for (let c = Math.max(0, k - 2); c <= Math.min(full.length - 1, k + 2); c++) keep[c] = 1;
    }
  }
  const rows: DiffRow[] = [];
  let skipped = 0;
  for (let k = 0; k < full.length; k++) {
    if (keep[k]) {
      if (skipped > 0) { rows.push({ kind: 'gap', text: `… ${skipped} unchanged …` }); skipped = 0; }
      rows.push(full[k]!);
    } else {
      skipped++;
    }
  }
  if (skipped > 0 && rows.length > 0) rows.push({ kind: 'gap', text: `… ${skipped} unchanged …` });
  const MAX_SHOWN = 160;
  return {
    rows: rows.slice(0, MAX_SHOWN),
    added,
    removed,
    truncated: rows.length > MAX_SHOWN,
  };
}

type DiffState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'images'; earlierUrl: string; laterUrl: string }
  | { kind: 'json'; fields: NonNullable<ReturnType<typeof changedFields>> }
  | { kind: 'lines'; rows: DiffRow[]; added: number; removed: number; truncated: boolean; cut: boolean }
  | { kind: 'binary' };

export function VersionDiff({
  client,
  projectId,
  path,
  earlier,
  later,
}: {
  client: BrowserClient;
  projectId: string;
  path: string;
  earlier: DiffVersion;
  later: DiffVersion;
}) {
  const [state, setState] = useState<DiffState>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    const urls: string[] = [];
    setState({ kind: 'loading' });
    const isImagePath = IMAGE_EXT.test(path);
    const maxBytes = isImagePath ? 8388608 : MAX_TEXT_BYTES;
    Promise.all([
      readResourceBytes(client, projectId, earlier, maxBytes),
      readResourceBytes(client, projectId, later, maxBytes),
    ]).then(([a, b]) => {
      if (!live) return;
      const typeA = mimeFor(path, a.rawType);
      const typeB = mimeFor(path, b.rawType);
      const isImage = /^image\/(png|jpeg|svg\+xml|gif|webp)$/.test(typeA) && /^image\/(png|jpeg|svg\+xml|gif|webp)$/.test(typeB);
      if (isImage) {
        const earlierUrl = URL.createObjectURL(new Blob([a.bytes], { type: typeA }));
        const laterUrl = URL.createObjectURL(new Blob([b.bytes], { type: typeB }));
        urls.push(earlierUrl, laterUrl);
        setState({ kind: 'images', earlierUrl, laterUrl });
        return;
      }
      if (a.kind === 'media' || b.kind === 'media' || /\.pdf$/i.test(path)) {
        setState({ kind: 'binary' });
        return;
      }
      const decoder = new TextDecoder();
      const textA = decoder.decode(a.bytes.slice(0, MAX_TEXT_BYTES));
      const textB = decoder.decode(b.bytes.slice(0, MAX_TEXT_BYTES));
      if (/\.json$/i.test(path) && !a.cut && !b.cut) {
        const fields = changedFields(textA, textB);
        if (fields && fields.length > 0) {
          setState({ kind: 'json', fields });
          return;
        }
      }
      const diff = computeLineDiff(textA, textB);
      setState({ kind: 'lines', ...diff, cut: a.cut || b.cut });
    }).catch(err => {
      if (live) setState({ kind: 'error', message: err instanceof Error ? err.message : uiText("Could not compare these versions.") });
    });
    return () => {
      live = false;
      for (const u of urls) URL.revokeObjectURL(u);
    };
  }, [client, projectId, path, earlier.id, earlier.version, later.id, later.version]);

  if (state.kind === 'loading') return <p className="graph-facts">{uiText("Comparing versions…")}</p>;
  if (state.kind === 'error') return <p className="canvas-note" role="alert">{state.message}</p>;
  if (state.kind === 'binary') return <p className="graph-facts">{uiText("Inline diff is unavailable for this binary format. Switch versions above to inspect each copy.")}</p>;
  if (state.kind === 'images') {
    return (
      <div className="gi-diff-images">
        <figure>
          <figcaption>{earlier.label} · <code>{earlier.version.slice(0, 8)}</code></figcaption>
          <img src={state.earlierUrl} alt={`${path} (${earlier.label})`} />
        </figure>
        <figure>
          <figcaption>{later.label} · <code>{later.version.slice(0, 8)}</code></figcaption>
          <img src={state.laterUrl} alt={`${path} (${later.label})`} />
        </figure>
      </div>
    );
  }
  if (state.kind === 'json') {
    return (
      <div className="gi-diff-table-wrap">
        <table className="gi-diff-table">
          <thead>
            <tr>
              <th>{uiText("Field")}</th>
              <th>{earlier.label}</th>
              <th>{later.label}</th>
            </tr>
          </thead>
          <tbody>
            {state.fields.slice(0, 40).map(row => (
              <tr key={row.field}>
                <th>{row.field}</th>
                <td>{row.earlier}</td>
                <td>{row.later}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <div className="gi-diff">
      <div className="gi-diff-summary">
        <span>{earlier.label} → {later.label}</span>
        <span className="gi-diff-counts">
          <ins>+{state.added}</ins>
          <del>−{state.removed}</del>
        </span>
      </div>
      {state.rows.length === 0 ? (
        <p className="graph-facts">{uiText("No text differences in the compared range.")}</p>
      ) : (
        <pre className="gi-diff-code">
          {state.rows.map((row, idx) => (
            <span key={idx} className={'gi-diff-line ' + row.kind}>
              {row.kind === 'add' ? '+ ' : row.kind === 'del' ? '− ' : row.kind === 'same' ? '  ' : ''}
              {row.text}
            </span>
          ))}
        </pre>
      )}
      {(state.truncated || state.cut) && (
        <p className="graph-facts">{uiText("Showing a bounded preview of changes. Open either version above to inspect it in full.")}</p>
      )}
    </div>
  );
}
