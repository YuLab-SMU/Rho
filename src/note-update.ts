import type { DataPageOutput as Page } from './contracts/contract.generated.js';

// Only complete, small tables can establish uniqueness across both snapshots.
// Larger or ambiguous comparisons remain available for manual review.
export const noteUpdateRows = 500;

type Cell = Page['rows'][number][string];
export function decimal(value: Cell) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER) return null;
  const text = String(value);
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return null;
  // Never round through a JS number. "60.000" and "60" denote the same value.
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

function alignedRows(left: Page, right: Page) {
  const columns = left.columns.map(c => c.name);
  if ([left, right].some(p => p.offset !== 0 || p.more || !p.rows.length || p.rows.length !== p.total || p.total > noteUpdateRows)) {
    throw new Error('Review complete tables of up to ' + noteUpdateRows + ' rows here. For larger or partial tables, edit the notes directly.');
  }
  const names = new Set(columns);
  if (names.size !== columns.length || right.columns.length !== names.size || !right.columns.every(c => names.delete(c.name))
      || left.rows.length !== right.rows.length || left.entityKey !== right.entityKey) {
    throw new Error('The rows or columns changed. Review the finding in Project notes.');
  }
  const keys = columns.filter(name => {
    if (left.entityKey && name !== left.entityKey) return false;
    const values = new Set(left.rows.map(r => r[name]));
    return values.size === left.total && right.rows.every(r => String(r[name] ?? '').trim() && values.delete(r[name]));
  });
  if (keys.length !== 1) throw new Error('No single stable row key. Check the matches and edit Project notes directly.');
  const key = keys[0]!;
  return { key, columns, current: new Map(right.rows.map(row => [row[key], row])) };
}

export function proposeNoteUpdate(content: string, quote: string, left: Page, right: Page) {
  const start = content.indexOf(quote);
  if (!quote || start < 0 || content.lastIndexOf(quote) !== start) throw new Error('Cannot locate one exact finding in Project notes.');
  const { key, columns, current } = alignedRows(left, right);
  type Match = { row: string; column: string; value: Cell };
  const cells = new Map<string, Match | null>();
  for (const row of left.rows) {
    const next = current.get(row[key])!;
    for (const column of columns) {
      const number = decimal(row[column]);
      if (number === null) continue;
      cells.set(number, cells.has(number) ? null : { row: String(row[key]), column, value: next[column] });
    }
  }

  // Restrict replacement to standalone decimal literals in plain prose. Keep
  // Markdown links opaque and preserve UTF-16 offsets for the shared editor.
  const prose = quote.replace(/\[[^\[\]\n]*\]\([^()\n]+\)/g, link => ' '.repeat(link.length));
  const numbers = /(?<!\S)-?(?:0|[1-9]\d*)(?:\.\d+)?(?=[.,;:!?]?(?:\s|$))/g;
  const ambiguous = 'Some values cannot be matched uniquely. Check the table and edit Project notes directly.';
  if (/[\d\x60<>\[\]\\\n]/.test(prose.replace(numbers, ''))) throw new Error(ambiguous);
  const seen = new Set<string>();
  const changes = [];
  for (const token of prose.matchAll(numbers)) {
    const original = token[0], number = decimal(original)!;
    const cell = cells.get(number);
    if (!cell || seen.has(number) || decimal(cell.value) === null) throw new Error(ambiguous);
    seen.add(number);
    if (decimal(cell.value) === number) continue;
    const from = start + token.index;
    changes.push({ from, to: from + original.length, insert: String(cell.value), original, row: cell.row, column: cell.column });
  }
  if (!changes.length) throw new Error('No numeric changes could be matched to this finding. Review the wording in Project notes.');
  let preview = quote;
  for (const change of [...changes].reverse()) {
    preview = preview.slice(0, change.from - start) + change.insert + preview.slice(change.to - start);
  }
  return { key, changes, preview };
}
