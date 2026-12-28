import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { ProjectPaths } from '@rho-workspace/plugin-files';
import { declaredRFilter } from './ast-lineage.js';
import { linksOf } from '../notes-links.js';
import type { Statement } from '../notes-meaning.js';
import { decimal, noteUpdateRows } from '../note-update.js';
import type { Claim } from '../work-layers.js';
import type { PathScope, ScriptAstSummary } from '../work-graph.js';

export const findingLimits = {
  claims: 64, files: 32, fileBytes: 1024 * 1024, totalBytes: 4 * 1024 * 1024,
  rows: noteUpdateRows, columns: 64, fields: 8, inputs: 8,
};
type Status = 'conflict' | 'unknown' | 'match';
export interface FindingCheck {
  status: Status;
  notesSha256: string;
  table?: string;
  key?: string;
  inputs: string[];
  fields: Array<{ field: string; status: Status; reported?: string; actual?: string }>;
  declarations: Array<{ path: string; report: Status; table: Status; actual?: string }>;
  problems: string[];
}

// A graph reader can see disagreements without acquiring the contents of
// project files. Only the local projection carries the compared literals.
export function checkSummary(check: FindingCheck): FindingCheck {
  return { ...check,
    fields: check.fields.map(({ field, status }) => ({ field, status })),
    declarations: check.declarations.map(({ path, report, table }) => ({ path, report, table })),
  };
}

const tablePath = (p: string) => /\.(csv|tsv)$/i.test(p);
const token = /^[\p{L}\p{N}_.+-]{1,64}$/u;
const marked = (stmt: Statement) => stmt.kind === 'finding' && /\[check\s/.test(stmt.source);
type Field = { field: string; value: string };

function parseFields(source: string, maximum: number): Field[] | null {
  const body = /\[check\s+([^\[\]\r\n]{1,1024})\]/.exec(source)?.[1];
  if (!body || source.split(/\[check\s/).length !== 2) return null;
  const fields: Field[] = [];
  for (const part of body.split(',')) {
    const pair = /^\s*([a-zA-Z_]\w{0,63})\s*=\s*(\S+)\s*$/.exec(part);
    if (!pair || !token.test(pair[2]!) || fields.some(f => f.field === pair[1])) return null;
    fields.push({ field: pair[1]!, value: pair[2]! });
  }
  return fields.length >= 2 && fields.length <= maximum + 1 ? fields : null;
}

function compare(actual: string | undefined, expected: string | undefined, numeric = false): Status {
  if (!actual || !expected) return 'unknown';
  if (!numeric) return actual === expected ? 'match' : 'conflict';
  return (decimal(actual) ?? actual) === (decimal(expected) ?? expected) ? 'match' : 'conflict';
}

function methodFilter(text: string) {
  const lines = text.split(/\r?\n/).filter(line => /^\s*filter\s*=/.test(line));
  return lines.length === 1 ? /^\s*filter\s*=\s*(['"])([\w.-]{1,64})\1\s*$/.exec(lines[0]!)?.[2] : undefined;
}

async function parseTable(bytes: Buffer, path: string, limits: typeof findingLimits) {
  const { visitDelimitedRecords } = await import('@rho-workspace/plugin-tables');
  const rows: string[][] = [];
  visitDelimitedRecords(bytes, /\.tsv$/i.test(path) ? '\t' : ',', row => {
    if (rows.length > limits.rows || row.length > limits.columns) throw Error('Table limit');
    rows.push(row);
  });
  const header = rows.shift();
  if (!header?.length || new Set(header).size !== header.length || header.some(x => !x)) throw Error('Ambiguous columns');
  return { header, rows };
}

type Source = { table?: Awaited<ReturnType<typeof parseTable>>; filter?: string };
type Script = ScriptAstSummary & { contentSha256: string };

// One short-lived cache per graph build. Open only explicit project paths
// already hashed by the walk. A changed read cannot inherit that version.
export function findingChecks(project: PathScope, notes: string, scripts: ReadonlyMap<string, Script>,
  hashes: ReadonlyMap<string, string>, limits = findingLimits) {
  const paths = new ProjectPaths(project.root, (project.sources ?? []).map(s => ({ ...s, name: s.id })));
  const cache = new Map<string, Source | null>();
  const notesSha256 = createHash('sha256').update(notes).digest('hex');
  let bytesLeft = limits.totalBytes, checked = 0;

  async function source(path: string) {
    if (cache.has(path)) return cache.get(path);
    if (!hashes.has(path) || cache.size >= limits.files) return null;
    cache.set(path, null);
    try {
      const resolved = await paths.resolve(path);
      if (resolved.relative !== path) return null;
      const handle = await fs.open(resolved.file, 'r');
      let bytes: Buffer;
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > Math.min(limits.fileBytes, bytesLeft)) return null;
        bytesLeft -= stat.size;
        bytes = Buffer.alloc(stat.size);
        if ((await handle.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length ||
            (await handle.stat()).size !== bytes.length ||
            createHash('sha256').update(bytes).digest('hex') !== hashes.get(path)) return null;
      } finally { await handle.close(); }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const result: Source = tablePath(path) ? { table: await parseTable(bytes, path, limits) }
        : { filter: /\.R$/i.test(path) ? await declaredRFilter(text) ?? undefined : methodFilter(text) };
      cache.set(path, result);
      return result;
    } catch { return null; }
  }

  function inputs(stmt: Statement) {
    if (!marked(stmt)) return [];
    const links = linksOf(stmt.source), tables = links.filter(tablePath), code = links.filter(p => /\.R$/i.test(p));
    if (tables.length !== 1 || code.length !== 1) return [];
    const table = tables[0]!, script = scripts.get(code[0]!);
    return script?.staticWrites.includes(table)
      ? script.staticReads.slice(0, limits.inputs).filter(p => p !== table) : [];
  }

  async function inspect(claim: Claim): Promise<FindingCheck> {
    const stmt = claim.statement;
    const check: FindingCheck = { status: 'unknown', notesSha256, inputs: inputs(stmt), fields: [], declarations: [], problems: [] };
    const stop = (reason: string) => { check.problems.push(reason); return check; };
    if (++checked > limits.claims) return stop('Finding limit reached.');
    const fields = parseFields(stmt.source, limits.fields);
    if (!fields) return stop('Use one check with a row key and up to ' + limits.fields + ' distinct fields.');
    const links = linksOf(stmt.source), tables = links.filter(tablePath);
    if (tables.length !== 1 || !claim.paths.includes(tables[0]!)) return stop('Link one exact CSV or TSV path.');
    const table = tables[0]!;
    check.table = table;
    const key = fields[0]!;
    check.key = key.field;
    const data = (await source(table))?.table;
    let row: string[] | undefined;
    if (!data) check.problems.push('Table unavailable, invalid or over the check limit.');
    else {
      const index = data.header.indexOf(key.field);
      const matches = data.rows.filter(r => r[index] === key.value);
      if (index < 0) check.problems.push('Key column unavailable.');
      else if (matches.length !== 1) check.problems.push(matches.length ? 'Multiple rows have this key.' : 'Row key not found.');
      else row = matches[0];
    }
    for (const { field, value } of fields.slice(1)) {
      const cell = data && row?.[data.header.indexOf(field)];
      const actual = cell && token.test(cell) && !/^(?:NA|NaN|null)$/i.test(cell) ? cell : undefined;
      check.fields.push({ field, reported: value, actual, status: compare(actual, value, field !== 'filter') });
      if (row && !actual) check.problems.push('Missing or unsupported value for ' + field + '.');
    }

    const filter = check.fields.find(f => f.field === 'filter');
    if (filter) {
      const methods = links.filter(p => /\.md$/i.test(p)), code = links.filter(p => /\.R$/i.test(p));
      if (methods.length !== 1 || code.length !== 1) check.problems.push('Link one method Markdown file and one R script to check filter.');
      for (const path of [methods, code].flatMap(group => group.length === 1 ? group : [])) {
        const script = scripts.get(path);
        if (/\.R$/i.test(path)) {
          if (!script?.staticWrites.includes(table) || script.contentSha256 !== hashes.get(path)) {
            check.problems.push('The saved script does not declare this output at the checked version.');
            continue;
          }
          if (script.staticReads.length > limits.inputs || check.inputs.some(p => !hashes.has(p)))
            check.problems.push('Some declared input versions are unavailable.');
        }
        const actual = claim.paths.includes(path) ? (await source(path))?.filter : undefined;
        if (!actual) check.problems.push('No single literal filter declaration in ' + path + '.');
        check.declarations.push({ path, actual, report: compare(actual, filter.reported), table: compare(actual, filter.actual) });
      }
    }
    const outcomes = [...check.fields.map(f => f.status), ...check.declarations.flatMap(d => [d.report, d.table])];
    check.status = outcomes.includes('conflict') ? 'conflict' : check.problems.length || outcomes.includes('unknown') ? 'unknown' : 'match';
    return check;
  }

  return { inputs, async apply(claims: Claim[]) {
    for (const claim of claims) if (marked(claim.statement)) claim.consistency = await inspect(claim);
  } };
}
