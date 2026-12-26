import { uiText } from './i18n/messages.js';
import { useEffect, useState } from 'react';
import type { countColumn } from '@rho-workspace/plugin-tables/column-count';
import type { BrowserClient } from '../src/browser.js';
import { readBytes } from './previews.js';
import { fileRef, observed, reviewPath, type Entry } from '../src/recorded-files.js';

type Count = Extract<ReturnType<typeof countColumn>, { state: 'counted' }>;
type Result = { item: Entry; count: Count };
const maxPaths = 4;

// Only a literal field=value in a note triggers a lookup. Check complete
// captures under the table owner's byte/row limits, never a displayed sample.
export function ColumnCheck({ client, projectId, entries, field, value, open }: {
  client: BrowserClient; projectId: string; entries: Entry[][]; field: string; value: string;
  open: (item: Entry) => void;
}) {
  const [read, setRead] = useState<{ results: Result[]; skipped: boolean }>();
  const files = entries.slice(0, maxPaths).flatMap(group => group.slice(0, 2));
  const key = JSON.stringify(files.map(fileRef));
  useEffect(() => {
    let live = true;
    setRead(undefined);
    async function check() {
      const { countColumn, countLimits } = await import('@rho-workspace/plugin-tables/column-count');
      const results: Result[] = [];
      let skipped = entries.length > maxPaths;
      for (const item of files) {
        if (!live) return;
        if (item.bytes > countLimits.bytes) { skipped = true; continue; }
        try {
          const bytes = await readBytes(client, projectId, fileRef(item), countLimits.bytes);
          if (bytes.length !== item.bytes) { skipped = true; continue; }
          const count = countColumn(bytes, /\.tsv$/i.test(reviewPath(item)) ? '\t' : ',', field, value);
          if (count.state === 'counted') results.push({ item, count });
          else if (count.state !== 'absent') skipped = true;
        } catch { skipped = true; }
      }
      if (live) setRead({ results, skipped });
    }
    void check().catch(() => { if (live) setRead({ results: [], skipped: true }); });
    return () => { live = false; };
  }, [key, client, projectId, field, value, entries.length]);
  return <div className="column-check">
    <h3>{uiText("Column check")}</h3>
    <p>{uiText("Exact text ·")} <code>{field} = {value}</code></p>
    {!read ? <p role="status">{uiText("Checking recorded files…")}</p> : <>
      {read.results.map(({ item, count }) => {
        const other = read.results.find(result => result.item.version !== item.version && reviewPath(result.item) === reviewPath(item));
        const when = other && observed(other.item) !== observed(item)
          ? observed(item) < observed(other.item) ? uiText("Earlier") : uiText("Later")
          : new Date(observed(item)).toLocaleString('en');
        return <div key={item.id + item.version}>
        <button onClick={() => open(item)} title={new Date(observed(item)).toLocaleString('en')}>
          {when} · {reviewPath(item)} · {item.version.slice(0, 8)}
        </button>
        <strong>{count.matching.toLocaleString('en')} {uiText("of")} {count.rows.toLocaleString('en')} {uiText("rows match")}</strong>
        {!!count.exceptions.length && <details><summary>{(count.rows - count.matching).toLocaleString('en')} {uiText("other rows")}</summary>
          {count.exceptions.map(example => <p key={example.record}>{uiText("Record")} {example.record} · {example.value || uiText("(empty)")}</p>)}
        </details>}
      </div>; })}
      {!read.results.length && !read.skipped && <p>{uiText("No matching header in the checked captures.")}</p>}
      {read.skipped && <p role="status">{uiText("Some captures could not be checked. Counts cover complete files only.")}</p>}
    </>}
  </div>;
}
