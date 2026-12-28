import { uiText } from './i18n/messages.js';
import { useEffect, useMemo, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { readPreview, readText, type Preview } from './previews.js';

interface MiniTable {
  columns: string[];
  rows: string[][];
  highlightCols: Set<string>;
}

interface MiniCodeLine {
  num: number | null;
  text: string;
  active: boolean;
}

const IMAGE_RE = /\.(?:png|jpe?g|svg|webp|gif)$/i;
const TABLE_RE = /\.(?:csv|tsv|tab)$/i;

function splitDelimitedLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === delim && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function fmtCell(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return String(v);
    if (v !== 0 && (Math.abs(v) >= 1e4 || Math.abs(v) < 1e-2)) return v.toExponential(1);
    return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(3)));
  }
  const s = String(v).trim();
  const n = Number(s);
  if (s !== '' && Number.isFinite(n) && /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(s)) {
    return fmtCell(n);
  }
  return s.length > 14 ? s.slice(0, 13) + '…' : s;
}

function pickTableColumns(allCols: string[], focusCols: string[], maxCols: number): string[] {
  const clean = allCols.filter(Boolean);
  if (clean.length <= maxCols) return clean;
  const picked: string[] = [];
  // Prefer a short human-readable gene/name/symbol column before opaque IDs like ensembl_id.
  const idCol = clean.find(c => /^(?:symbol|gene_label|gene_name|gene|name|label|sample)$/i.test(c))
    ?? clean.find(c => /^(?:id|ensembl_id)$/i.test(c))
    ?? clean[0]!;
  picked.push(idCol);
  for (const fc of focusCols) {
    if (clean.includes(fc) && !picked.includes(fc) && picked.length < maxCols) picked.push(fc);
  }
  for (const c of clean) {
    if (!picked.includes(c) && picked.length < maxCols) picked.push(c);
  }
  return picked;
}

function buildTableFromRows(
  allCols: string[],
  rawRows: Array<Record<string, unknown>>,
  focusCols: string[],
  maxRows = 3,
  maxCols = 3,
): MiniTable | null {
  if (!allCols.length || !rawRows.length) return null;
  const cols = pickTableColumns(allCols, focusCols, maxCols);
  const rows = rawRows.slice(0, maxRows).map(r => cols.map(c => fmtCell(r[c])));
  return { columns: cols, rows, highlightCols: new Set(focusCols) };
}

function parseMiniCsv(text: string, path: string, focusCols: string[], maxRows = 3, maxCols = 3): MiniTable | null {
  const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0).slice(0, maxRows + 1);
  if (lines.length < 2) return null;
  const delim = /\.tsv$|\.tab$/i.test(path) || (lines[0]!.includes('\t') && !lines[0]!.includes(',')) ? '\t' : ',';
  const headers = splitDelimitedLine(lines[0]!, delim);
  if (!headers.length) return null;
  const rawRows: Array<Record<string, unknown>> = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = splitDelimitedLine(lines[i]!, delim);
    const obj: Record<string, unknown> = {};
    headers.forEach((h, idx) => { obj[h] = vals[idx] ?? ''; });
    rawRows.push(obj);
  }
  return buildTableFromRows(headers, rawRows, focusCols, maxRows, maxCols);
}

function buildCodeLinesFromAnchor(anchor: any): MiniCodeLine[] {
  const exact: string = typeof anchor?.quote?.exact === 'string' ? anchor.quote.exact : '';
  const prefix: string = typeof anchor?.quote?.prefix === 'string' ? anchor.quote.prefix : '';
  const suffix: string = typeof anchor?.quote?.suffix === 'string' ? anchor.quote.suffix : '';
  const startLine: number | null = Array.isArray(anchor?.lines) && typeof anchor.lines[0] === 'number' ? anchor.lines[0] : null;
  if (!exact.trim()) return [];
  const out: MiniCodeLine[] = [];
  const prevLines = prefix ? prefix.split('\n').filter(l => l.trim().length > 0) : [];
  const prevLine = prevLines.at(-1);
  if (prevLine && startLine && startLine > 1) {
    out.push({ num: startLine - 1, text: prevLine.trimEnd(), active: false });
  }
  const exactLines = exact.split('\n').slice(0, 2);
  exactLines.forEach((line, idx) => {
    out.push({ num: startLine !== null ? startLine + idx : null, text: line.trimEnd(), active: true });
  });
  const nextLines = suffix ? suffix.split('\n').filter(l => l.trim().length > 0) : [];
  const nextLine = nextLines[0];
  if (nextLine && out.length < 3) {
    out.push({ num: startLine !== null ? startLine + exactLines.length : null, text: nextLine.trimEnd(), active: false });
  }
  return out;
}

function resolveResource(anchor: any, snapshot: WorkspaceSnapshot) {
  const ref = anchor?.resource;
  if (!ref?.id || !ref?.version) return undefined;
  const found = snapshot.resources.find(r => r.id === ref.id && r.version === ref.version)
    ?? snapshot.resources.find(r => r.id === ref.id);
  return {
    id: ref.id as string,
    version: ref.version as string,
    kind: (found?.kind as string | undefined) ?? (anchor.kind === 'table' ? 'table' : anchor.kind === 'media' || anchor.kind === 'figure' ? 'media' : 'file'),
  };
}

export function StickyTargetThumb({
  thread,
  path,
  client,
  snapshot,
  isAgent = false,
  variant = 'card',
  onJump,
}: {
  thread: any;
  path: string | null;
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  isAgent?: boolean;
  variant?: 'card' | 'detail';
  onJump?: () => void;
}) {
  const anchor = thread?.anchor;
  const isImage = Boolean(
    anchor?.kind === 'media'
    || anchor?.kind === 'figure'
    || (path && IMAGE_RE.test(path)),
  );
  const isTable = Boolean(
    !isImage && (anchor?.kind === 'table' || (path && TABLE_RE.test(path))),
  );
  const isDoc = anchor?.kind === 'document';
  const focusCols = useMemo<string[]>(() => {
    if (Array.isArray(anchor?.columns)) return anchor.columns.filter((c: unknown): c is string => typeof c === 'string');
    if (anchor?.filter?.column) return [String(anchor.filter.column)];
    return [];
  }, [anchor]);

  const inlineTable = useMemo<MiniTable | null>(() => {
    if (!isTable || !Array.isArray(anchor?.rowSnapshots) || !anchor.rowSnapshots.length) return null;
    const rows = anchor.rowSnapshots
      .map((s: any) => s?.values)
      .filter((v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object');
    if (!rows.length) return null;
    const cols = Object.keys(rows[0]!);
    return buildTableFromRows(cols, rows, focusCols, variant === 'detail' ? 4 : 3, variant === 'detail' ? 4 : 3);
  }, [isTable, anchor, focusCols, variant]);

  const inlineCode = useMemo(() => (isDoc ? buildCodeLinesFromAnchor(anchor) : []), [isDoc, anchor]);

  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [tableData, setTableData] = useState<MiniTable | null>(inlineTable);
  const [codeLines, setCodeLines] = useState<MiniCodeLine[]>(inlineCode);

  useEffect(() => { setTableData(inlineTable); }, [inlineTable]);
  useEffect(() => { setCodeLines(inlineCode); }, [inlineCode]);

  const resource = useMemo(() => resolveResource(anchor, snapshot), [anchor, snapshot.resources]);

  useEffect(() => {
    if (!isImage || !path) { setImgUrl(null); return; }
    let live = true;
    void readPreview(client, snapshot, { path, resource }).then((p: Preview) => {
      if (!live) return;
      setImgUrl(p.kind === 'image' ? p.url : null);
    });
    return () => { live = false; };
  }, [isImage, path, resource?.id, resource?.version, client, snapshot.project.id]);

  useEffect(() => {
    if (!isTable || inlineTable || !path) return;
    let live = true;
    const maxR = variant === 'detail' ? 4 : 3;
    const maxC = variant === 'detail' ? 4 : 3;
    void (async () => {
      if (resource?.kind === 'table') {
        const p = await readPreview(client, snapshot, { path, resource });
        if (live && p.kind === 'table') {
          setTableData(buildTableFromRows(p.columns, p.rows, focusCols, maxR, maxC));
          return;
        }
      }
      const txt = await readText(client, snapshot, { path, resource });
      if (live && txt?.text) {
        setTableData(parseMiniCsv(txt.text, path, focusCols, maxR, maxC));
      }
    })();
    return () => { live = false; };
  }, [isTable, inlineTable, path, resource?.id, resource?.version, resource?.kind, focusCols, variant, client, snapshot.project.id]);

  useEffect(() => {
    if (!isDoc || inlineCode.length > 0 || !path) return;
    let live = true;
    void readText(client, snapshot, { path }).then(res => {
      if (!live || !res?.text) return;
      const lines = res.text.split('\n');
      const target = Array.isArray(anchor?.lines) ? Math.max(1, Number(anchor.lines[0]) || 1) : 1;
      const from = Math.max(1, target - 1);
      const to = Math.min(lines.length, target + 1);
      const out: MiniCodeLine[] = [];
      for (let n = from; n <= to; n++) {
        out.push({ num: n, text: (lines[n - 1] ?? '').trimEnd(), active: n === target });
      }
      setCodeLines(out);
    });
    return () => { live = false; };
  }, [isDoc, inlineCode.length, path, anchor?.lines?.[0], client, snapshot.project.id]);

  const region = anchor?.region ?? anchor?.bbox ?? null;
  const wrapClass = `note-thumb note-thumb-${variant}` + (isAgent ? ' agent' : ' human') + (onJump ? ' clickable' : '');

  if (isImage && imgUrl) {
    return (
      <div
        className={wrapClass + ' is-image'}
        role={onJump ? 'button' : undefined}
        tabIndex={onJump ? 0 : undefined}
        title={onJump ? uiText("Open pinned target") : undefined}
        onClick={onJump ? e => { e.stopPropagation(); onJump(); } : undefined}
        onKeyDown={onJump ? e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onJump(); } } : undefined}
      >
        <div className="note-thumb-img-frame">
          <span className="note-thumb-img-inner">
            <img src={imgUrl} alt={path ?? uiText("Sticky note")} loading="lazy" />
            {region && typeof region.x === 'number' && (
              <span
                className="note-thumb-region"
                aria-hidden="true"
                style={{
                  left: `${Math.max(0, Math.min(96, region.x * 100))}%`,
                  top: `${Math.max(0, Math.min(96, region.y * 100))}%`,
                  width: `${Math.max(4, Math.min(100, region.width * 100))}%`,
                  height: `${Math.max(4, Math.min(100, region.height * 100))}%`,
                }}
              />
            )}
          </span>
        </div>
      </div>
    );
  }

  if (isTable && tableData) {
    return (
      <div
        className={wrapClass + ' is-table'}
        role={onJump ? 'button' : undefined}
        tabIndex={onJump ? 0 : undefined}
        title={onJump ? uiText("Open pinned target") : undefined}
        onClick={onJump ? e => { e.stopPropagation(); onJump(); } : undefined}
        onKeyDown={onJump ? e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onJump(); } } : undefined}
      >
        <table className="note-thumb-table" aria-hidden="true">
          <thead>
            <tr>
              {tableData.columns.map(col => (
                <th key={col} className={tableData.highlightCols.has(col) ? 'hl' : undefined}>{col}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tableData.rows.map((row, ri) => (
              <tr key={ri}>
                {row.map((cell, ci) => (
                  <td key={ci} className={tableData.highlightCols.has(tableData.columns[ci]!) ? 'hl' : undefined}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (codeLines.length > 0) {
    return (
      <div
        className={wrapClass + ' is-code'}
        role={onJump ? 'button' : undefined}
        tabIndex={onJump ? 0 : undefined}
        title={onJump ? uiText("Open pinned target") : undefined}
        onClick={onJump ? e => { e.stopPropagation(); onJump(); } : undefined}
        onKeyDown={onJump ? e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onJump(); } } : undefined}
      >
        <div className="note-thumb-code" aria-hidden="true">
          {codeLines.map((line, i) => (
            <div key={i} className={'note-thumb-code-line' + (line.active ? ' active' : '')}>
              <span className="note-thumb-ln">{line.num ?? ''}</span>
              <code>{line.text || ' '}</code>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return null;
}
