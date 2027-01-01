import type { RhoOutput } from './contracts/contract.generated.js';
type Cell = RhoOutput<'kernel.read'>['cells'][number];

// A selected stream may start later than the first retained tail segment.
// Mark the source gap even when an intervening stream is hidden.
export function printedParts(cell: Pick<Cell, 'outputs' | 'cut' | 'outputRange'>, stdoutOnly = false) {
  const parts: string[] = [];
  let marked = false, stream: string | undefined;
  for (const item of cell.outputs) {
    if (item.kind === 'plot' || !item.text || stdoutOnly && item.kind !== 'stdout') continue;
    if (!marked && item.offset !== undefined && cell.outputRange && item.offset >= cell.outputRange.tailStart) {
      parts.push('[… omitted …]'); marked = true; stream = undefined;
    }
    if (stream === item.kind) parts[parts.length - 1] += item.text;
    else parts.push(item.text);
    stream = item.kind;
  }
  if (!marked && cell.cut && parts.length) parts.push('[… omitted …]');
  return parts;
}
