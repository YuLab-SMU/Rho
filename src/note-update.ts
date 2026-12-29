import {
  compareNumericValues,
  formatCanonicalNumeric,
  normalizeNumericToken,
  parseExactNumeric,
  type NumericRoundingMode,
} from '@rho-workspace/plugin-contracts/numeric';
import type { DataPageOutput as Page } from './contracts/contract.generated.js';

// Only complete, small tables can establish uniqueness across both snapshots.
// Larger or ambiguous comparisons remain available for manual review.
export const noteUpdateRows = 500;

export interface NoteUpdateChange {
  from: number;
  to: number;
  insert: string;
  original: string;
  row: string;
  column: string;
}

export interface NoteUpdateMatch {
  from: number;
  to: number;
  row: string;
  column: string;
  original: string;
  actual: string;
  status: 'exact' | 'rounded' | 'changed';
  roundingMode?: NumericRoundingMode;
}

// Reject leading-zero integer codes (e.g. "024", "05") while accepting canonical
// decimals, signed zero ("-0.0"), and scientific notation ("1.23e-08", "1.5E+3").
const STRICT_NUMERIC_LITERAL_RE = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

type Cell = Page['rows'][number][string];
export function decimal(value: Cell): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) return null;
    return normalizeNumericToken(value);
  }
  if (!STRICT_NUMERIC_LITERAL_RE.test(value)) return null;
  const parsed = parseExactNumeric(value);
  return parsed.kind === 'number' ? formatCanonicalNumeric(parsed) : null;
}

export class NoteUpdateError extends Error {
  constructor(readonly label:
    | 'Review complete tables of up to {0} rows here. For larger or partial tables, edit the notes directly.'
    | 'The rows or columns changed. Review the finding in Project notes.'
    | 'No single stable row key. Check the matches and edit Project notes directly.'
    | 'Cannot locate one exact finding in Project notes.'
    | 'Some values cannot be matched uniquely. Check the table and edit Project notes directly.'
    | 'No numeric changes could be matched to this finding. Review the wording in Project notes.',
  ) { super(label.replace('{0}', String(noteUpdateRows))); }
}

function alignedRows(left: Page, right: Page, selectedKey?: string) {
  const columns = left.columns.map(c => c.name);
  if ([left, right].some(p => p.offset !== 0 || p.more || !p.rows.length || p.rows.length !== p.total || p.total > noteUpdateRows)) {
    throw new NoteUpdateError('Review complete tables of up to {0} rows here. For larger or partial tables, edit the notes directly.');
  }
  const names = new Set(columns);
  if (names.size !== columns.length || right.columns.length !== names.size || !right.columns.every(c => names.delete(c.name))
      || left.rows.length !== right.rows.length || left.entityKey !== right.entityKey) {
    throw new NoteUpdateError('The rows or columns changed. Review the finding in Project notes.');
  }
  const keys = columns.filter(name => {
    // An explicit match can resolve ambiguity, never override a declared key
    // or bypass a bijection check over both complete snapshots.
    if (selectedKey !== undefined && name !== selectedKey) return false;
    if (left.entityKey && name !== left.entityKey) return false;
    const values = new Set(left.rows.map(r => r[name]));
    return values.size === left.total && right.rows.every(r => String(r[name] ?? '').trim() && values.delete(r[name]));
  });
  if (keys.length !== 1) throw new NoteUpdateError('No single stable row key. Check the matches and edit Project notes directly.');
  const key = keys[0]!;
  return { key, columns, current: new Map(right.rows.map(row => [row[key], row])) };
}

export function proposeNoteUpdate(content: string, quote: string, left: Page, right: Page, selectedKey?: string) {
  const start = content.indexOf(quote);
  if (!quote || start < 0 || content.lastIndexOf(quote) !== start) throw new NoteUpdateError('Cannot locate one exact finding in Project notes.');
  const { key, columns, current } = alignedRows(left, right, selectedKey);
  type Match = { row: string; column: string; leftValue: string | number; value: Cell; canonical: string };
  const cells = new Map<string, Match | null>();
  const allNumericCells: Match[] = [];
  for (const row of left.rows) {
    const next = current.get(row[key])!;
    for (const column of columns) {
      const leftValue = row[column];
      const number = decimal(leftValue);
      if (number === null || (typeof leftValue !== 'string' && typeof leftValue !== 'number')) continue;
      const entry: Match = { row: String(row[key]), column, leftValue, value: next[column], canonical: number };
      allNumericCells.push(entry);
      cells.set(number, cells.has(number) ? null : entry);
    }
  }

  // Restrict replacement to standalone decimal/scientific literals in plain prose.
  // Keep Markdown links opaque and preserve UTF-16 offsets for the shared editor.
  const prose = quote.replace(/\[[^\[\]\n]*\]\([^()\n]+\)/g, link => ' '.repeat(link.length));
  const numbers = /(?<!\S)[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?(?=[.,;:!?]?(?:\s|$))/g;
  const ambiguous = 'Some values cannot be matched uniquely. Check the table and edit Project notes directly.';
  if (/[\d\x60<>\[\]\\\n]/.test(prose.replace(numbers, ''))) throw new NoteUpdateError(ambiguous);
  const seenNumbers = new Set<string>();
  const seenCells = new Set<string>();
  const changes: NoteUpdateChange[] = [];
  const matches: NoteUpdateMatch[] = [];
  for (const token of prose.matchAll(numbers)) {
    const original = token[0];
    const number = decimal(original);
    if (number === null) throw new NoteUpdateError(ambiguous);
    let cell: Match | null | undefined;
    if (cells.has(number)) {
      cell = cells.get(number);
    } else {
      // Allow a unique rounded prose literal (e.g. "0.058" -> "0.0581428") to bind
      // to its left-snapshot cell without false ambiguity.
      const roundedHits = allNumericCells.filter(candidate =>
        compareNumericValues(original, candidate.leftValue).status === 'rounded',
      );
      cell = roundedHits.length === 1 ? roundedHits[0] : null;
    }
    const cellKey = cell ? `${cell.row}\0${cell.column}` : '';
    const rightValue = cell?.value;
    if (!cell || seenNumbers.has(number) || seenCells.has(cellKey)
        || (typeof rightValue !== 'string' && typeof rightValue !== 'number')
        || decimal(rightValue) === null) {
      throw new NoteUpdateError(ambiguous);
    }
    seenNumbers.add(number);
    seenCells.add(cellKey);
    const from = start + token.index;
    const to = from + original.length;
    const cmp = compareNumericValues(original, rightValue);
    if (cmp.status === 'exact') {
      matches.push({ from, to, row: cell.row, column: cell.column, original, actual: String(rightValue), status: 'exact' });
      continue;
    }
    if (cmp.status === 'rounded') {
      matches.push({
        from,
        to,
        row: cell.row,
        column: cell.column,
        original,
        actual: String(rightValue),
        status: 'rounded',
        ...(cmp.roundingMode ? { roundingMode: cmp.roundingMode } : {}),
      });
      continue;
    }
    if (cmp.status !== 'conflict') throw new NoteUpdateError(ambiguous);
    const insert = String(rightValue);
    changes.push({ from, to, insert, original, row: cell.row, column: cell.column });
    matches.push({ from, to, row: cell.row, column: cell.column, original, actual: insert, status: 'changed' });
  }
  if (!matches.length) throw new NoteUpdateError('No numeric changes could be matched to this finding. Review the wording in Project notes.');
  let preview = quote;
  for (const change of [...changes].reverse()) {
    preview = preview.slice(0, change.from - start) + change.insert + preview.slice(change.to - start);
  }
  return { key, changes, preview, matches };
}
