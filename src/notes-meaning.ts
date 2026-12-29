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
import { linksOf, notesPath, plainText } from './notes-links.js';
import {
  anchorStem,
  buildTextQuoteSelector,
  computeAnchorHash,
  computeLegacyAnchorHash,
  computeSubstantiveSig,
  legacyAnchorStem,
  type ClaimSelector,
  type TextQuoteSelector,
} from './graph/hash.js';

export { linksOf, notesPath, plainText };
export type { ClaimSelector, TextQuoteSelector };

export type StatementKind = 'question' | 'method' | 'finding' | 'figure' | 'choice' | 'file' | 'todo';
export type ChoiceLifecycleStatus = 'active' | 'superseded' | 'deferred';
export type ClaimChoiceStatus = 'active' | 'superseded' | 'deferred' | 'choice-superseded';

export interface CheckedAssertionRef {
  scope: 'row' | 'rows' | 'col' | 'param';
  target: string;
  operator: string;
  expected: string;
}

export interface CheckedTargetRef {
  path: string | null;
  declarationPaths?: string[];
  keyColumn?: string;
  keyValue?: string;
  fields: string[];
  assertions?: CheckedAssertionRef[];
  raw: string;
}

export interface Option {
  text: string;
  source: string;
  links: string[];
  /** Independent cited paths of this alternative (accessor aliasing `links`, never merged with primary or siblings). */
  citedPaths?: string[];
}
export type ChoiceAlternative = Option;

export interface NotesMeaningOptions {
  projectId?: string;
  notesRevision?: string;
}

export interface Statement {
  kind: StatementKind;
  text: string;
  source: string;
  /** For choices with nested alternatives, the primary decision's own markdown source without alternative lines. */
  ownSource?: string;
  line: number;
  endLine?: number;
  links: string[];
  /** Three-layer citation separation: */
  sectionContextPaths?: string[];
  citedPaths?: string[];
  checkedTargets?: CheckedTargetRef[];
  done?: boolean;
  // A choice: the options not taken, each with what it gives and the files that show it.
  alternatives?: Option[];
  // Choice lifecycle metadata parsed from notes (updated when supersession edges resolve).
  choiceStatus?: ChoiceLifecycleStatus;
  choiceSlot?: string;
  supersedesTargets?: string[];
  supersededPaths?: string[];
  // A figure on the line right after a finding: the index of that finding, which it shows.
  of?: number;
  // Stable content-addressed identity, legacy migration anchor, W3C TextQuoteSelector & ClaimSelector.
  anchorHash?: string;
  legacyAnchorHash?: string;
  quote?: TextQuoteSelector;
  selector?: ClaimSelector;
  ambiguous?: boolean;
  substantiveSig?: string;
}
export interface SessionMeaning { conversationId: string | null; title: string; line: number; endLine?: number; statements: Statement[] }

const TABLE_EXT_RE = /\.(?:csv|tsv|tab)$/i;
const DECLARATION_EXT_RE = /\.(?:md|r|py)$/i;
const GENERIC_CHOICE_TOPICS = new Set([
  'choice', 'choices', 'decision', 'decisions', 'analysis choice', 'option', 'note',
  'finding', 'result', '选择', '分析选择', '决定', '结论',
]);

export function attachAlternativeCitedPaths(option: Option): Option {
  if (!Object.prototype.hasOwnProperty.call(option, 'citedPaths')) {
    Object.defineProperty(option, 'citedPaths', {
      get() { return (this as Option).links; },
      set(v: string[]) { (this as Option).links = v; },
      enumerable: false,
      configurable: true,
    });
  }
  return option;
}

export function parseCheckedTargets(source: string, citedPaths: readonly string[]): CheckedTargetRef[] {
  const out: CheckedTargetRef[] = [];
  if (!/\[check\s/.test(source)) return out;
  const tables = citedPaths.filter(p => TABLE_EXT_RE.test(p));
  const declarations = citedPaths.filter(p => DECLARATION_EXT_RE.test(p));
  const targetPath = tables.length === 1 ? tables[0]! : (tables[0] ?? null);

  for (const match of source.matchAll(/\[check\s+([^\[\]\r\n]{1,1024})\]/g)) {
    const raw = match[1]!.trim();
    if (!raw) continue;
    const parts = raw.split(',').map(p => p.trim()).filter(Boolean);
    let keyColumn: string | undefined;
    let keyValue: string | undefined;
    const fields: string[] = [];
    const assertions: CheckedAssertionRef[] = [];
    let hasParamOrFilter = false;

    parts.forEach((part, idx) => {
      const rowsMatch = /^@rows\s*(<=|>=|!=|=|<|>)\s*(\S+)$/i.exec(part);
      if (rowsMatch) {
        fields.push('@rows');
        assertions.push({ scope: 'rows', target: '@rows', operator: rowsMatch[1]!, expected: rowsMatch[2]! });
        return;
      }
      const colMatch = /^@col\(\s*([^)]+?)\s*\)(?:\.([a-zA-Z_]\w*))?\s*(<=|>=|!=|=|<|>)\s*(\S+)$/i.exec(part);
      if (colMatch) {
        const colName = colMatch[1]!.trim();
        const metric = colMatch[2]?.trim();
        if (!fields.includes(colName)) fields.push(colName);
        assertions.push({
          scope: 'col',
          target: metric ? `${colName}.${metric}` : colName,
          operator: colMatch[3]!,
          expected: colMatch[4]!,
        });
        return;
      }
      const paramMatch = /^@param\(\s*([^)]+?)\s*\)\s*(<=|>=|!=|=|<|>)\s*(\S+)$/i.exec(part);
      if (paramMatch) {
        const paramName = paramMatch[1]!.trim();
        hasParamOrFilter = true;
        if (!fields.includes(paramName)) fields.push(paramName);
        assertions.push({ scope: 'param', target: paramName, operator: paramMatch[2]!, expected: paramMatch[3]! });
        return;
      }
      const pair = /^([a-zA-Z_]\w{0,63})\s*(<=|>=|!=|=|<|>)\s*(\S+)$/.exec(part);
      if (!pair) return;
      const [, field, op, val] = pair;
      if (idx === 0 && op === '=' && keyColumn === undefined) {
        keyColumn = field!;
        keyValue = val!;
      } else {
        if (field === 'filter') hasParamOrFilter = true;
        if (!fields.includes(field!)) fields.push(field!);
        assertions.push({ scope: 'row', target: field!, operator: op!, expected: val! });
      }
    });

    out.push({
      path: targetPath,
      ...(hasParamOrFilter && declarations.length ? { declarationPaths: [...declarations] } : {}),
      ...(keyColumn ? { keyColumn, keyValue } : {}),
      fields,
      ...(assertions.length ? { assertions } : {}),
      raw,
    });
  }
  return out;
}

interface ParsedChoiceMeta {
  choiceStatus: ChoiceLifecycleStatus;
  choiceSlot?: string;
  supersedesTargets: string[];
  supersededPaths: string[];
  chosenLinks: string[];
}

const DEFERRED_CHOICE_RE = /\[(?:deferred|status\s*[:=]\s*deferred)\]|^\s*(?:[-*+]\s+)?(?:\*\*|__)?(?:deferred|暂缓|待定)(?:\*\*|__)?\s*[:：]/i;
const SLOT_TAG_RE = /\[(?:slot|topic)\s*[:=]\s*([^\[\]\r\n]{1,120})\]/i;
const SUPERSEDES_BRACKET_RE = /\[(?:supersedes|replaces)\s*[:=]\s*([^\[\]\r\n]{1,240})\]/gi;
const SUPERSEDES_CLAUSE_RE = /(?:^|[.;,]\s+|\s+)(?:supersedes|superseding|replaces|replacing|overrides|overriding|取代|替代了?)\s*[:：]?\s*([^.;!\n]+)/gi;

function parseChoiceMetadata(ownSource: string, ownText: string, ownLinks: string[]): ParsedChoiceMeta {
  const choiceStatus: ChoiceLifecycleStatus = DEFERRED_CHOICE_RE.test(ownSource) ? 'deferred' : 'active';
  const supersedesTargets: string[] = [];
  const supersededPaths: string[] = [];
  const addTarget = (raw: string) => {
    const clean = plainText(raw).replace(/^[\s"'`]+|[\s"'`.,;:]+$/g, '').trim();
    if (clean && !supersedesTargets.includes(clean)) supersedesTargets.push(clean);
  };
  const addSupersededPath = (p: string) => {
    if (p && !supersededPaths.includes(p)) supersededPaths.push(p);
  };

  for (const m of ownSource.matchAll(SUPERSEDES_BRACKET_RE)) {
    const body = m[1]!;
    for (const p of linksOf(body)) addSupersededPath(p);
    for (const part of body.split(/[;,]/)) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const maybePath = notesPath(trimmed.replace(/^`|`$/g, ''));
      if (maybePath && (maybePath.includes('/') || /\.[a-z0-9]{1,6}$/i.test(maybePath))) addSupersededPath(maybePath);
      addTarget(trimmed);
    }
  }

  let sourceWithoutSupersession = ownSource.replace(SUPERSEDES_BRACKET_RE, ' ');
  for (const m of sourceWithoutSupersession.matchAll(SUPERSEDES_CLAUSE_RE)) {
    const clause = m[1]!;
    for (const p of linksOf(clause)) addSupersededPath(p);
    addTarget(clause);
  }
  sourceWithoutSupersession = sourceWithoutSupersession.replace(SUPERSEDES_CLAUSE_RE, ' ');

  // Keep primary links clean of paths mentioned solely inside a supersession clause
  // whenever the primary decision explicitly names its own chosen artifact(s).
  const primaryOnlyLinks = linksOf(sourceWithoutSupersession);
  const chosenLinks = primaryOnlyLinks.length > 0 ? primaryOnlyLinks : ownLinks;

  const slotMatch = SLOT_TAG_RE.exec(ownSource);
  let choiceSlot: string | undefined;
  if (slotMatch) {
    choiceSlot = slotMatch[1]!.trim().toLowerCase();
  } else {
    const { topic } = topicOf(withoutPaths(ownText, chosenLinks));
    const normTopic = topic?.trim().toLowerCase();
    if (normTopic && !GENERIC_CHOICE_TOPICS.has(normTopic)) choiceSlot = normTopic;
  }

  return { choiceStatus, ...(choiceSlot ? { choiceSlot } : {}), supersedesTargets, supersededPaths, chosenLinks };
}

function stripDuplicateContext(ctx: string, exactQuote: string): string {
  return ctx
    .split(exactQuote).join('')
    .replace(/^#{1,6}\s+[^\n]*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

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

const nestedSupersedesRe = /^\s*(?:[-*+]|\d+[.)])\s+(?:\*\*|__)?(?:supersedes|replaces|取代)(?:\*\*|__)?\s*[:：]\s*(.+)$/is;

function annotateSectionStatements(
  statements: Statement[],
  sectionKey: string,
  options: NotesMeaningOptions,
): void {
  const sectionContextPaths: string[] = [];
  for (const s of statements) {
    if (s.kind !== 'method' && s.kind !== 'file') continue;
    for (const p of s.citedPaths ?? s.links) {
      if (p !== 'project-notes.md' && !sectionContextPaths.includes(p)) sectionContextPaths.push(p);
    }
  }
  for (const s of statements) {
    s.sectionContextPaths = [...sectionContextPaths];
  }

  const lineKey = 'l:' + sectionKey;
  interface SelectorGroupItem {
    stmt: Statement;
    idx: number;
    kind: 'finding' | 'choice' | 'open';
    exactQuote: string;
    prefixQuote: string;
    suffixQuote: string;
  }
  const groups = new Map<string, SelectorGroupItem[]>();
  statements.forEach((stmt, idx) => {
    const kind = stmt.kind === 'finding' ? 'finding'
      : stmt.kind === 'choice' ? 'choice'
      : (stmt.kind === 'todo' && !stmt.done) ? 'open'
      : null;
    if (!kind) return;
    const exactQuote = stmt.quote?.exact ?? stmt.source;
    const prefixQuote = stmt.quote?.prefix ?? '';
    const suffixQuote = stmt.quote?.suffix ?? '';
    const groupKey = `${kind}\0${exactQuote}`;
    const list = groups.get(groupKey) ?? [];
    list.push({ stmt, idx, kind, exactQuote, prefixQuote, suffixQuote });
    groups.set(groupKey, list);
  });

  for (const items of groups.values()) {
    const ambiguousSet = new Set<number>();
    if (items.length >= 2) {
      const cleaned = items.map(it => ({
        pre: stripDuplicateContext(it.prefixQuote, it.exactQuote),
        suf: stripDuplicateContext(it.suffixQuote, it.exactQuote),
      }));
      for (let i = 0; i < items.length; i++) {
        if (!cleaned[i]!.pre && !cleaned[i]!.suf) ambiguousSet.add(i);
        for (let j = i + 1; j < items.length; j++) {
          const adjacent = Math.abs(items[j]!.idx - items[i]!.idx) === 1;
          const sameCtx = cleaned[i]!.pre === cleaned[j]!.pre && cleaned[i]!.suf === cleaned[j]!.suf;
          if (adjacent || sameCtx) {
            ambiguousSet.add(i);
            ambiguousSet.add(j);
          }
        }
      }
    }
    items.forEach((it, occIdx) => {
      const ambiguous = ambiguousSet.has(occIdx);
      const selector: ClaimSelector = {
        ...(options.projectId ? { projectId: options.projectId } : {}),
        ...(options.notesRevision ? { notesRevision: options.notesRevision } : {}),
        lineKey,
        kind: it.kind,
        exactQuote: it.exactQuote,
        prefixQuote: it.prefixQuote,
        suffixQuote: it.suffixQuote,
        occurrenceIndex: occIdx,
        ...(ambiguous ? { ambiguous: true } : {}),
      };
      it.stmt.selector = selector;
      if (ambiguous) it.stmt.ambiguous = true;
    });
  }
}

export function notesMeaning(text: string, options: NotesMeaningOptions = {}): SessionMeaning[] {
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
    const legacySeenAnchors = new Map<string, number>();
    let part: StatementKind | null = null;

    const finalizeStatement = (
      stmt: Statement,
      startOff: number,
      endOff: number,
      explicitOwnSource?: string,
      extraSupersedes: string[] = [],
    ): number | undefined => {
      let own = explicitOwnSource ?? stmt.source;
      if (stmt.kind === 'choice') {
        stmt.alternatives ??= [];
        if (!stmt.alternatives.length) {
          const [first, ...rest] = own.split(inlineAlternative);
          if (rest.length) {
            own = first!;
            stmt.alternatives = rest.map(src => attachAlternativeCitedPaths({ text: '', source: src, links: [] }));
          }
        }
        stmt.ownSource = own;
      }
      const said = stmt.kind === 'choice' ? own : stmt.source;
      stmt.text = plainText(said);
      const rawLinks = linksOf(said);
      if (stmt.kind === 'choice') {
        const meta = parseChoiceMetadata(own, stmt.text, rawLinks);
        for (const extra of extraSupersedes) {
          for (const p of linksOf(extra)) if (!meta.supersededPaths.includes(p)) meta.supersededPaths.push(p);
          for (const part of extra.split(/[;,]/)) {
            const trimmed = part.trim();
            if (!trimmed) continue;
            const maybePath = notesPath(trimmed.replace(/^`|`$/g, ''));
            if (maybePath && (maybePath.includes('/') || /\.[a-z0-9]{1,6}$/i.test(maybePath)) && !meta.supersededPaths.includes(maybePath)) {
              meta.supersededPaths.push(maybePath);
            }
            const clean = plainText(trimmed).replace(/^[\s"'`]+|[\s"'`.,;:]+$/g, '').trim();
            if (clean && !meta.supersedesTargets.includes(clean)) meta.supersedesTargets.push(clean);
          }
        }
        stmt.links = meta.chosenLinks;
        stmt.choiceStatus = meta.choiceStatus;
        if (meta.choiceSlot) stmt.choiceSlot = meta.choiceSlot;
        if (meta.supersedesTargets.length) stmt.supersedesTargets = meta.supersedesTargets;
        if (meta.supersededPaths.length) stmt.supersededPaths = meta.supersededPaths;
      } else {
        stmt.links = rawLinks;
      }

      for (const option of stmt.alternatives ?? []) {
        option.text = plainText(option.source.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')).replace(alternativeWord, '');
        option.links = linksOf(option.source);
        attachAlternativeCitedPaths(option);
      }
      if (!stmt.text && !stmt.links.length) return undefined;

      stmt.citedPaths = [...stmt.links];
      stmt.checkedTargets = parseCheckedTargets(stmt.source, stmt.citedPaths);

      // Anchor identity uses numeric-label-aware `anchorStem` + primary `citedPaths` (+ optional `projectId`).
      const stemSeed = `${stmt.kind}\0${[...stmt.citedPaths].sort()[0] ?? ''}\0${anchorStem(stmt.text, stmt.citedPaths)}`;
      const occ = seenAnchors.get(stemSeed) ?? 0;
      seenAnchors.set(stemSeed, occ + 1);
      stmt.anchorHash = computeAnchorHash(sectionKey, stmt.kind, stmt.text, stmt.citedPaths, occ, options.projectId);

      // Preserve pre-WP-06 anchorHash for seamless migration of existing ledgers.
      const legacyPaths = [...new Set([...rawLinks, ...(stmt.alternatives ?? []).flatMap(o => o.links)])];
      const legacySeed = `${stmt.kind}\0${[...legacyPaths].sort()[0] ?? ''}\0${legacyAnchorStem(stmt.text, legacyPaths)}`;
      const legacyOcc = legacySeenAnchors.get(legacySeed) ?? 0;
      legacySeenAnchors.set(legacySeed, legacyOcc + 1);
      stmt.legacyAnchorHash = computeLegacyAnchorHash(sectionKey, stmt.kind, stmt.text, legacyPaths, legacyOcc);

      const sigPaths = stmt.kind === 'choice'
        ? [...new Set([...stmt.citedPaths, ...(stmt.alternatives ?? []).flatMap(o => o.links)])]
        : stmt.citedPaths;
      stmt.substantiveSig = computeSubstantiveSig(
        stmt.kind,
        stmt.text + ' ' + (stmt.alternatives ?? []).map(a => a.text).join(' '),
        sigPaths,
      );
      stmt.quote = buildTextQuoteSelector(normalized, startOff, endOff, 32);

      statements.push(stmt);
      return statements.length - 1;
    };

    const emitLinesRange = (
      kind: StatementKind,
      fromLine0: number,
      toLine0: number,
      opts: { done?: boolean; alternatives?: Option[]; extraSupersedes?: string[]; stripBq?: boolean; ownEndLine0?: number } = {},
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
          source: fullSource,
          line: fromLine0,
          endLine: toLine0,
          links: [],
          ...(opts.done !== undefined ? { done: opts.done } : {}),
          ...(kind === 'choice' ? { alternatives: opts.alternatives ?? [] } : {}),
        };
        finalizeStatement(stmt, startOff, endOff, kind === 'choice' ? ownSource : undefined, opts.extraSupersedes);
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
              citedPaths: [figPath],
              checkedTargets: [],
              ...(attachedOf !== undefined ? { of: attachedOf } : {}),
              anchorHash: computeAnchorHash(sectionKey, 'figure', m[1]!.trim(), [figPath], 0, options.projectId),
              legacyAnchorHash: computeLegacyAnchorHash(sectionKey, 'figure', m[1]!.trim(), [figPath], 0),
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
        const extraSupersedes: string[] = [];
        for (const nl of nestedLists) {
          for (const subItem of nl.children) {
            const subFrom = (subItem.position?.start.line ?? 1) - 1;
            const subTo = (subItem.position?.end.line ?? (subFrom + 1)) - 1;
            const src = trimmedSourceSlice(lines, subFrom, subTo);
            if (!src) continue;
            const supMatch = nestedSupersedesRe.exec(src);
            if (supMatch) {
              extraSupersedes.push(supMatch[1]!.trim());
            } else {
              alternatives.push(attachAlternativeCitedPaths({ text: '', source: src, links: [] }));
            }
          }
        }
        emitLinesRange('choice', fromLine0, toLine0, { alternatives, extraSupersedes, ownEndLine0 });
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
    annotateSectionStatements(statements, sectionKey, options);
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
    source?: 'cited' | 'declared-input' | 'section-method';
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
