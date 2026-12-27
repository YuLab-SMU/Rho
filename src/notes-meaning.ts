// What a session's section of the project notes says about its work: the question, the data
// and method, what was found and on which files it rests, the choices taken with what the other
// option gives, what each file holds, and what is left to do. Parsed with unified + remark-parse +
// remark-gfm into an mdast syntax tree so GFM tables, deep nested lists, multi-line blockquotes,
// fenced code blocks, and exact byte/line positions are preserved. Each statement also carries a
// content-addressed anchorHash, W3C TextQuoteSelector, and quantitative substantiveSig.

import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { Blockquote, Content, Heading, List, ListItem, Paragraph, Root, Table } from 'mdast';
import { notesLimits, type NotesSection } from './project-notes.js';
import {
  buildTextQuoteSelector,
  computeAnchorHash,
  computeSubstantiveSig,
  type TextQuoteSelector,
} from './graph/hash.js';

export type { TextQuoteSelector };

export type StatementKind = 'question' | 'method' | 'finding' | 'figure' | 'choice' | 'file' | 'todo';
export interface Option { text: string; source: string; links: string[] }
export interface Statement {
  kind: StatementKind;
  text: string;
  source: string;
  line: number;
  endLine?: number;
  links: string[];
  done?: boolean;
  // A choice: the options not taken, each with what it gives and the files that show it.
  alternatives?: Option[];
  // A figure on the line right after a finding: the index of that finding, which it shows.
  of?: number;
  // Stable content-addressed identity & W3C TextQuoteSelector independent of line shifts.
  anchorHash?: string;
  quote?: TextQuoteSelector;
  substantiveSig?: string;
}
export interface SessionMeaning { conversationId: string | null; title: string; line: number; endLine?: number; statements: Statement[] }

const mdParser = unified().use(remarkParse).use(remarkGfm);

const parts: Array<[StatementKind, RegExp]> = [
  ['question', /^(questions?|aims?|问题|研究问题)$/i],
  ['method', /^(data\s*(&|and)\s*methods?|data|methods?|数据与方法|数据和方法|方法)$/i],
  ['finding', /^(key\s+results?|results?|findings?|关键结果|主要结果|结果)$/i],
  ['choice', /^((analysis\s+)?choices?|decisions?|选择|分析选择)$/i],
  ['file', /^(files?|outputs?|文件|输出)$/i],
  ['todo', /^(to\s*-?\s*dos?|next\s+steps?|待办(事项)?)$/i],
];
const partOf = (heading: string) => parts.find(([, name]) => name.test(heading.replace(/[*_`:：]/g, '').trim()))?.[0] ?? null;

export function notesPath(target: string): string | null {
  let value = target.trim().replace(/^<|>$/g, '');
  if (!value || value.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(value)) return null;
  value = value.replace(/[?#].*$/, '');
  if (value.endsWith('/')) return null;
  try { value = decodeURIComponent(value); } catch { /* kept as written */ }
  value = value.replace(/^\.?\//, '').replace(/\/+$/, '');
  if (!value || value.split('/').some(part => part === '..' || part === '.git' || part === '.rho')) return null;
  return value;
}

const linkPattern = /(!?)\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
const codePath = /`([\w@.\/-]+\.[A-Za-z0-9]{1,6})`/g;
const fileExtension = /\.(csv|tsv|txt|json|jsonl|ya?ml|toml|md|qmd|rmd|ipynb|html?|pdf|png|jpe?g|gif|svg|webp|tiff?|py|r|jl|sh|js|mjs|ts|sql|xlsx?|parquet|feather|rds|rdata|h5|h5ad|hdf5|npy|npz|pkl|log|gz|zip|bam|sam|vcf|bed|gtf|gff3?|fasta|fa|fastq|fq|mtx|nc)$/i;

export function linksOf(source: string): string[] {
  const found = new Set<string>();
  const add = (target: string) => { const path = notesPath(target); if (path) found.add(path); };
  for (const m of source.matchAll(linkPattern)) add(m[3]!);
  for (const m of source.replace(linkPattern, ' ').matchAll(codePath)) if (m[1]!.includes('/') || fileExtension.test(m[1]!)) add(m[1]!);
  return [...found];
}

export function plainText(source: string): string {
  const unmarked = source.replace(linkPattern, (_, _image, label) => label).replace(/^\s*(?:[-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/gm, '');
  const code: string[] = [];
  const held = unmarked.replace(/`([^`]*)`/g, (_, inner) => '\u0000' + (code.push(inner) - 1) + '\u0000');
  const plain = held.replace(/(\*{1,3})(?=\S)([^*]+?)(?<=\S)\1/g, '$2').replace(/(^|[^\w])(_{1,3})(?=\S)([^_]+?)(?<=\S)\2(?![\w])/g, '$1$3');
  return plain.replace(/\u0000(\d+)\u0000/g, (_, i) => code[Number(i)]!).replace(/\s+/g, ' ').trim();
}

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function topicOf(text: string): { topic: string | null; rest: string } {
  const m = /^(.{2,48}?)\s*(?:=|:)\s+(\S[\s\S]*)$/.exec(text);
  if (!m || m[1]!.split(/\s+/).length > 6 || /[.!?]\s/.test(m[1]!)) return { topic: null, rest: text };
  return { topic: m[1]!, rest: capital(m[2]!) };
}

export function withoutPaths(text: string, links: string[]) {
  let out = text.trim(), end = '';
  const quoted = (path: string) => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (let found = true; found;) {
    found = false;
    for (const path of links) {
      const hit = new RegExp('[\\s,;]*\\(?' + quoted(path) + '\\)?([.;]?)$').exec(out);
      if (hit) { out = out.slice(0, hit.index); end ||= hit[1]!; found = true; }
    }
  }
  out = out.replace(/[\s,;—–:：-]+$/, '');
  return end && !/[.!?;:]$/.test(out) ? out + end : out;
}

const sessionMarkerRe = /^\s*<!--\s*rho:session\s+([A-Za-z0-9_.:-]+)\s*-->\s*$/;
const imageOnly = /^\s*!\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)\s*$/;
const alternativeWord = /^(alternatives?|instead|other(wise)?|或者|备选|替代)\b\s*[:：-]?\s*/i;
const inlineAlternative = /(?<=[.;!?)\]—])\s+(?=(?:\*\*|__)?(?:alternatives?|instead|otherwise|备选|替代)(?:\*\*|__)?\s*[:：])/i;

function headingPlainText(node: Heading, rawText: string): string {
  const s = node.position?.start.offset ?? 0;
  const e = node.position?.end.offset ?? 0;
  const raw = rawText.slice(s, e).replace(/^#{1,6}\s+/, '').replace(/\s+#+\s*$/, '');
  return plainText(raw);
}

function lineOffsets(lines: string[]): number[] {
  const out: number[] = [];
  let offset = 0;
  for (const line of lines) {
    out.push(offset);
    offset += line.length + 1;
  }
  return out;
}

function trimmedSourceSlice(lines: string[], fromLine0: number, toLine0: number, stripBlockquote = false): string {
  const out: string[] = [];
  for (let i = fromLine0; i <= toLine0 && i < lines.length; i++) {
    let raw = lines[i]!;
    if (stripBlockquote) raw = raw.replace(/^\s*>\s?/, '');
    const t = raw.trim();
    if (t && !/^\s*<!--.*-->\s*$/.test(t)) out.push(t);
  }
  return out.join('\n');
}

export function notesMeaning(text: string): SessionMeaning[] {
  if (!text.trim()) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const starts = lineOffsets(lines);
  const tree = mdParser.parse(normalized) as Root;

  interface SectionWork {
    section: NotesSection;
    endLine: number;
    nodes: Content[];
  }
  const sections: SectionWork[] = [];
  const usedSessionIds = new Set<string>();
  let current: SectionWork | null = null;
  let lookingForMarker = false;

  const closeCurrent = (beforeLine0: number) => {
    if (!current) return;
    let end = Math.max(current.section.line, beforeLine0 - 1);
    while (end > current.section.line && !(lines[end] ?? '').trim()) end--;
    current.endLine = end;
  };

  for (const node of tree.children) {
    if (node.type === 'heading') {
      const nodeLine0 = (node.position?.start.line ?? 1) - 1;
      if (node.depth === 1) {
        closeCurrent(nodeLine0);
        current = null;
        lookingForMarker = false;
        continue;
      }
      if (node.depth === 2) {
        closeCurrent(nodeLine0);
        const title = headingPlainText(node, normalized).slice(0, notesLimits.titleChars);
        current = { section: { title, line: nodeLine0, conversationId: null }, endLine: nodeLine0, nodes: [] };
        sections.push(current);
        lookingForMarker = true;
        continue;
      }
    }
    if (!current) continue;
    if (lookingForMarker && node.type === 'html') {
      const m = sessionMarkerRe.exec(node.value);
      if (m && !usedSessionIds.has(m[1]!)) {
        current.section.conversationId = m[1]!;
        usedSessionIds.add(m[1]!);
        lookingForMarker = false;
        continue;
      }
    }
    if (node.type !== 'html') lookingForMarker = false;
    current.nodes.push(node);
  }
  closeCurrent(lines.length);

  return sections.map(({ section, endLine, nodes }) => {
    const statements: Statement[] = [];
    const sectionKey = section.conversationId ?? 'notes:' + section.title;
    const seenAnchors = new Map<string, number>();
    let part: StatementKind | null = null;

    const finalizeStatement = (stmt: Statement, startOff: number, endOff: number): number | undefined => {
      let own = stmt.source;
      if (stmt.kind === 'choice') {
        stmt.alternatives ??= [];
        if (!stmt.alternatives.length) {
          const [first, ...rest] = own.split(inlineAlternative);
          if (rest.length) {
            own = first!;
            stmt.alternatives = rest.map(src => ({ text: '', source: src, links: [] }));
          }
        }
      }
      const said = stmt.kind === 'choice' ? own : stmt.source;
      stmt.text = plainText(said);
      stmt.links = linksOf(said);
      for (const option of stmt.alternatives ?? []) {
        option.text = plainText(option.source.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')).replace(alternativeWord, '');
        option.links = linksOf(option.source);
      }
      if (!stmt.text && !stmt.links.length) return undefined;

      const allPaths = [...new Set([...stmt.links, ...(stmt.alternatives ?? []).flatMap(o => o.links)])];
      const baseSeed = `${stmt.kind}\0${[...allPaths].sort()[0] ?? ''}\0${stmt.text.toLowerCase().replace(/-?\d+(?:\.\d+)?/g, '').replace(/[^\p{L}]+/gu, ' ').trim().slice(0, 96)}`;
      const occ = seenAnchors.get(baseSeed) ?? 0;
      seenAnchors.set(baseSeed, occ + 1);

      stmt.anchorHash = computeAnchorHash(sectionKey, stmt.kind, stmt.text, allPaths, occ);
      stmt.substantiveSig = computeSubstantiveSig(stmt.kind, stmt.text + ' ' + (stmt.alternatives ?? []).map(a => a.text).join(' '), allPaths);
      stmt.quote = buildTextQuoteSelector(normalized, startOff, endOff, 32);

      statements.push(stmt);
      return statements.length - 1;
    };

    const emitLinesRange = (
      kind: StatementKind,
      fromLine0: number,
      toLine0: number,
      opts: { done?: boolean; alternatives?: Option[]; stripBq?: boolean; ownEndLine0?: number } = {},
    ) => {
      // Check if any line inside [fromLine0..toLine0] is a standalone `![alt](url)` line
      // (CommonMark lazy continuation attaches an unseparated image line to the preceding bullet/paragraph).
      const effectiveEnd = opts.ownEndLine0 ?? toLine0;
      const segStart = fromLine0;
      const imgLines: number[] = [];
      for (let ln = segStart; ln <= effectiveEnd; ln++) {
        const raw = opts.stripBq ? lines[ln]!.replace(/^\s*>\s?/, '') : lines[ln]!;
        if (imageOnly.test(raw)) imgLines.push(ln);
      }
      if (!imgLines.length) {
        const ownSource = trimmedSourceSlice(lines, fromLine0, effectiveEnd, opts.stripBq);
        const fullSource = opts.alternatives?.length
          ? [ownSource, ...opts.alternatives.map(a => a.source)].filter(Boolean).join('\n')
          : ownSource;
        const startOff = starts[fromLine0] ?? 0;
        const endOff = (starts[toLine0] ?? 0) + (lines[toLine0]?.length ?? 0);
        const stmt: Statement = {
          kind,
          text: '',
          source: kind === 'choice' ? ownSource : fullSource,
          line: fromLine0,
          endLine: toLine0,
          links: [],
          ...(opts.done !== undefined ? { done: opts.done } : {}),
          ...(kind === 'choice' ? { alternatives: opts.alternatives ?? [] } : {}),
        };
        if (kind === 'choice' && opts.alternatives?.length) {
          // Keep full multi-line source on choice statement while computing `text`/`links` from `ownSource`.
          const ownText = plainText(ownSource);
          const ownLinks = linksOf(ownSource);
          stmt.source = fullSource;
          for (const option of stmt.alternatives!) {
            option.text = plainText(option.source.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')).replace(alternativeWord, '');
            option.links = linksOf(option.source);
          }
          stmt.text = ownText;
          stmt.links = ownLinks;
          if (!stmt.text && !stmt.links.length) return;
          const allPaths = [...new Set([...stmt.links, ...stmt.alternatives!.flatMap(o => o.links)])];
          const baseSeed = `${stmt.kind}\0${[...allPaths].sort()[0] ?? ''}\0${stmt.text.toLowerCase().replace(/-?\d+(?:\.\d+)?/g, '').replace(/[^\p{L}]+/gu, ' ').trim().slice(0, 96)}`;
          const occ = seenAnchors.get(baseSeed) ?? 0;
          seenAnchors.set(baseSeed, occ + 1);
          stmt.anchorHash = computeAnchorHash(sectionKey, stmt.kind, stmt.text, allPaths, occ);
          stmt.substantiveSig = computeSubstantiveSig(stmt.kind, stmt.text + ' ' + stmt.alternatives!.map(a => a.text).join(' '), allPaths);
          stmt.quote = buildTextQuoteSelector(normalized, startOff, endOff, 32);
          statements.push(stmt);
          return;
        }
        finalizeStatement(stmt, startOff, endOff);
        return;
      }

      // Split around standalone image lines so each `![alt](path)` becomes a `figure` statement,
      // linking `of` to the immediately preceding `finding` when adjacent with no blank line.
      let cursor = fromLine0;
      let lastFindingIdx: number | undefined;
      let lastFindingEndLine = -2;
      for (const imgLn of imgLines) {
        if (imgLn > cursor) {
          const preSrc = trimmedSourceSlice(lines, cursor, imgLn - 1, opts.stripBq);
          if (preSrc) {
            const sOff = starts[cursor] ?? 0;
            const eOff = (starts[imgLn - 1] ?? 0) + (lines[imgLn - 1]?.length ?? 0);
            const idx = finalizeStatement({
              kind,
              text: '',
              source: preSrc,
              line: cursor,
              endLine: imgLn - 1,
              links: [],
              ...(opts.done !== undefined ? { done: opts.done } : {}),
            }, sOff, eOff);
            if (kind === 'finding' && idx !== undefined) {
              lastFindingIdx = idx;
              lastFindingEndLine = imgLn - 1;
            }
          }
        }
        const rawImg = opts.stripBq ? lines[imgLn]!.replace(/^\s*>\s?/, '') : lines[imgLn]!;
        const m = imageOnly.exec(rawImg);
        if (m) {
          const figPath = notesPath(m[2]!);
          if (figPath) {
            // Check if the previous statement in `statements` was a finding ending on `imgLn - 1`
            let attachedOf = lastFindingEndLine === imgLn - 1 ? lastFindingIdx : undefined;
            if (attachedOf === undefined && statements.length > 0) {
              const prevIdx = statements.length - 1;
              const prev = statements[prevIdx]!;
              if (prev.kind === 'finding' && (prev.endLine ?? prev.line) === imgLn - 1) attachedOf = prevIdx;
            }
            const sOff = starts[imgLn] ?? 0;
            const eOff = sOff + (lines[imgLn]?.length ?? 0);
            const figStmt: Statement = {
              kind: 'figure',
              text: m[1]!.trim(),
              source: rawImg.trim(),
              line: imgLn,
              endLine: imgLn,
              links: [figPath],
              ...(attachedOf !== undefined ? { of: attachedOf } : {}),
              anchorHash: computeAnchorHash(sectionKey, 'figure', m[1]!.trim(), [figPath], 0),
              substantiveSig: computeSubstantiveSig('figure', m[1]!.trim(), [figPath]),
              quote: buildTextQuoteSelector(normalized, sOff, eOff, 32),
            };
            statements.push(figStmt);
          }
        }
        cursor = imgLn + 1;
      }
      if (cursor <= effectiveEnd) {
        const postSrc = trimmedSourceSlice(lines, cursor, effectiveEnd, opts.stripBq);
        if (postSrc) {
          const sOff = starts[cursor] ?? 0;
          const eOff = (starts[effectiveEnd] ?? 0) + (lines[effectiveEnd]?.length ?? 0);
          finalizeStatement({
            kind,
            text: '',
            source: postSrc,
            line: cursor,
            endLine: effectiveEnd,
            links: [],
          }, sOff, eOff);
        }
      }
    };

    const visitListItem = (item: ListItem, currentPart: StatementKind) => {
      const fromLine0 = (item.position?.start.line ?? 1) - 1;
      const toLine0 = (item.position?.end.line ?? (fromLine0 + 1)) - 1;
      const hasTask = typeof item.checked === 'boolean';
      const itemKind: StatementKind = currentPart === 'todo' || (hasTask && currentPart !== 'choice') ? 'todo' : currentPart;

      const nestedLists = item.children.filter((c): c is List => c.type === 'list');
      if (itemKind === 'choice' && nestedLists.length > 0) {
        const firstNestedLine0 = (nestedLists[0]!.position?.start.line ?? (toLine0 + 2)) - 1;
        const ownEndLine0 = Math.max(fromLine0, firstNestedLine0 - 1);
        const alternatives: Option[] = [];
        for (const nl of nestedLists) {
          for (const subItem of nl.children) {
            const subFrom = (subItem.position?.start.line ?? 1) - 1;
            const subTo = (subItem.position?.end.line ?? (subFrom + 1)) - 1;
            const src = trimmedSourceSlice(lines, subFrom, subTo);
            if (src) alternatives.push({ text: '', source: src, links: [] });
          }
        }
        emitLinesRange('choice', fromLine0, toLine0, { alternatives, ownEndLine0 });
        return;
      }

      // Deep nested lists under findings/methods/todos: if the parent bullet has nested sub-bullets
      // and the parent bullet itself is only a short category label without links while sub-bullets
      // carry distinct findings/links, emit sub-bullets individually when parent has no links and >=2 sub-items,
      // OR keep combined when it's a single indented continuation.
      if (nestedLists.length > 0 && itemKind === 'finding') {
        const firstNestedLine0 = (nestedLists[0]!.position?.start.line ?? (toLine0 + 2)) - 1;
        const parentOwnSrc = trimmedSourceSlice(lines, fromLine0, Math.max(fromLine0, firstNestedLine0 - 1));
        const parentLinks = linksOf(parentOwnSrc);
        const subItems = nestedLists.flatMap(nl => nl.children);
        if (parentLinks.length === 0 && subItems.some(si => {
          const sf = (si.position?.start.line ?? 1) - 1, st = (si.position?.end.line ?? (sf + 1)) - 1;
          return linksOf(trimmedSourceSlice(lines, sf, st)).length > 0;
        })) {
          if (plainText(parentOwnSrc)) {
            emitLinesRange(itemKind, fromLine0, Math.max(fromLine0, firstNestedLine0 - 1));
          }
          for (const si of subItems) visitListItem(si, currentPart);
          return;
        }
      }

      emitLinesRange(itemKind, fromLine0, toLine0, hasTask ? { done: !!item.checked } : {});
    };

    const visitTable = (table: Table, currentPart: StatementKind) => {
      // Skip header row (row 0); each data row becomes a statement preserving links & metrics.
      for (let r = 1; r < table.children.length; r++) {
        const row = table.children[r]!;
        const fromLine0 = (row.position?.start.line ?? 1) - 1;
        const toLine0 = (row.position?.end.line ?? (fromLine0 + 1)) - 1;
        const cellSources = row.children.map(cell => {
          const cs = cell.position?.start.offset ?? 0;
          const ce = cell.position?.end.offset ?? 0;
          return normalized.slice(cs, ce).trim();
        }).filter(Boolean);
        if (!cellSources.length) continue;
        const joinedSource = cellSources.join(' — ');
        const sOff = row.position?.start.offset ?? (starts[fromLine0] ?? 0);
        const eOff = row.position?.end.offset ?? ((starts[toLine0] ?? 0) + (lines[toLine0]?.length ?? 0));
        finalizeStatement({
          kind: currentPart,
          text: '',
          source: joinedSource,
          line: fromLine0,
          endLine: toLine0,
          links: [],
        }, sOff, eOff);
      }
    };

    const visitBlock = (node: Content, currentPart: StatementKind | null, stripBq = false) => {
      if (node.type === 'heading' && node.depth >= 3) {
        part = partOf(headingPlainText(node, normalized));
        return;
      }
      const activePart = currentPart ?? part;
      if (!activePart) return;
      if (node.type === 'code' || node.type === 'html' || node.type === 'thematicBreak') return;
      if (node.type === 'list') {
        for (const item of node.children) visitListItem(item, activePart);
        return;
      }
      if (node.type === 'table') {
        visitTable(node, activePart);
        return;
      }
      if (node.type === 'blockquote') {
        for (const child of (node as Blockquote).children) visitBlock(child, activePart, true);
        return;
      }
      if (node.type === 'paragraph') {
        const p = node as Paragraph;
        const fromLine0 = (p.position?.start.line ?? 1) - 1;
        const toLine0 = (p.position?.end.line ?? (fromLine0 + 1)) - 1;
        emitLinesRange(activePart, fromLine0, toLine0, { stripBq });
      }
    };

    for (const node of nodes) visitBlock(node, null, false);
    return { conversationId: section.conversationId, title: section.title, line: section.line, endLine, statements };
  });
}

// What each file holds, in the words of the notes: a Files entry first, then a figure's
// description, then the data and method statement that names it.
export interface Described { text: string; statement: Statement; session: SessionMeaning }
export function fileDescriptions(meanings: SessionMeaning[]): Map<string, Described> {
  const out = new Map<string, Described>();
  const rank = (s: Statement) => s.kind === 'file' ? 0 : s.kind === 'figure' ? 1 : s.kind === 'method' ? 2 : 3;
  for (const session of meanings) for (const statement of session.statements) {
    if (rank(statement) > 2) continue;
    for (const path of statement.links) {
      const text = statement.kind === 'figure' ? statement.text : describedAs(statement, path);
      if (!text) continue;
      const known = out.get(path);
      if (!known || rank(statement) < rank(known.statement)) out.set(path, { text, statement, session });
    }
  }
  return out;
}

function describedAs(statement: Statement, path: string) {
  if (statement.links[0] !== path) return '';
  const whole = statement.source.replace(/\s*\n\s*/g, ' ');
  const after = /^(?:\s*(?:[-*+]|\d+[.)])\s+)?(?:\[[^\]]*\]\([^)]*\)|`[^`]+`)\s*(?:[—–:：-]+\s*)(.+)$/.exec(whole);
  if (after) return plainText(after[1]!);
  // A multi-file prose paragraph under Data & method describes the whole pipeline, not a single file.
  if (statement.kind === 'method' && statement.links.length > 1) return '';
  // A bare list of linked files (e.g., "[a.py](a.py), [b.json](b.json)") names files without describing the first one.
  if (statement.links.length > 1) {
    const remainder = withoutPaths(statement.text, statement.links).replace(/^[\s,;:—–-]+|[\s,;:—–-]+$/g, '');
    if (remainder.length < 3) return '';
  }
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const fullPattern = new RegExp(`(?<![\\w./-])${esc(path)}(?![\\w./-])`);
  const basePattern = new RegExp(`(?<![\\w./-])${esc(path.split('/').at(-1)!)}(?![\\w./-])`);
  const stripped = (fullPattern.test(statement.text)
    ? statement.text.replace(fullPattern, '')
    : statement.text.replace(basePattern, ''))
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;:—–-]+|[\s,;:—–-]+$/g, '');
  return stripped.length >= 3 ? stripped : '';
}

export interface NotesVersion { text: string; at: number; turn: string; conversationId: string; resource: { id: string; version: string } }
export interface KeptVersion { at: number; resource: { id: string; version: string }; turn?: string }
export interface StaleChangeAttribution {
  stepId: string;
  title: string;
  at: number;
  verb: string;
  basis: string;
}
export interface ClaimFileVersion {
  path: string;
  boundSha256: string | null;
  currentSha256: string | null;
  matchingCopy?: string;
}

export interface Trace {
  written: { at: number; turn: string; conversationId: string; version: number; of: number } | null;
  // Substantive birth/update time from dual-hash ledger (immutable across typo/formatting edits).
  substantiveAt?: number;
  files: Array<{
    path: string;
    kept: KeptVersion | null;
    boundSha256?: string | null;
    currentSha256?: string | null;
    later: false | 'kept' | 'written' | 'unverified';
    changedByStep?: StaleChangeAttribution | null;
  }>;
}

const norm = (line: string) => line.replace(/\s+/g, ' ').trim();
export function traceStatement(
  statement: Pick<Statement, 'source' | 'links' | 'substantiveSig' | 'anchorHash' | 'kind'>,
  versions: NotesVersion[],
  keptOf: (path: string) => KeptVersion[],
  changedAt: (path: string) => number | null,
  settleMs = 2500,
): Trace {
  const wanted = statement.source.split('\n').map(norm).filter(Boolean);
  const ordered = [...versions].sort((a, b) => a.at - b.at);

  // Dual-hash substantive matching across historical snapshots:
  // If `substantiveSig` is present, find the earliest snapshot containing a statement with the same
  // `substantiveSig` (so fixing a typo in a later snapshot does NOT advance `written.at` and cause
  // silent false-freshness!). Falls back to exact normalized lines when `substantiveSig` is absent.
  let index = -1;
  if (statement.substantiveSig) {
    index = ordered.findIndex(v => {
      const parsed = notesMeaning(v.text);
      return parsed.some(sec => sec.statements.some(s => s.substantiveSig === statement.substantiveSig));
    });
  }
  if (index < 0) {
    index = ordered.findIndex(v => {
      const have = new Set(v.text.split('\n').map(norm));
      return wanted.every(line => have.has(line));
    });
  }

  const first = index >= 0 ? ordered[index]! : null;
  const files = statement.links.map(path => {
    const kept = [...keptOf(path)].sort((a, b) => a.at - b.at);
    const bound = first ? [...kept].reverse().find(k => k.at <= first.at + 1000) ?? null : kept.at(-1) ?? null;
    const changed = changedAt(path);
    const last = kept.at(-1);
    const later: Trace['files'][number]['later'] = !bound
      ? false
      : kept.some(k => k.at > bound.at + 1000 && k.resource.version !== bound.resource.version)
        ? 'kept'
        : changed !== null && last && changed > last.at + settleMs
          ? 'written'
          : false;
    return { path, kept: bound, later };
  });
  return {
    written: first ? { at: first.at, turn: first.turn, conversationId: first.conversationId, version: index + 1, of: ordered.length } : null,
    ...(first ? { substantiveAt: first.at } : {}),
    files,
  };
}
