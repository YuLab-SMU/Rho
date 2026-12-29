// Isomorphic hashing, W3C TextQuoteSelector extraction, cross-process ClaimSelector
// resolution, and similarity helpers shared by browser-safe graph projection modules
// and the Node SQLite/JSON graph service.

import { numericSignature } from '@rho-workspace/plugin-contracts/numeric';
import { decimal } from '../note-update.js';

export interface TextQuoteSelector {
  type: 'TextQuoteSelector';
  exact: string;
  prefix: string;
  suffix: string;
}

export interface ClaimSelector {
  projectId?: string;
  notesRevision?: string;
  lineKey: string;
  kind: 'finding' | 'choice' | 'open';
  exactQuote: string;
  prefixQuote: string;
  suffixQuote: string;
  occurrenceIndex: number;
  ambiguous?: boolean;
}

export interface ClaimSelectorResolution {
  matched: boolean;
  line: number | null;
  offset: number | null;
  ambiguous: boolean;
  reason: 'unique' | 'quote-not-found' | 'ambiguous-duplicate' | 'revision-mismatch' | 'selector-ambiguous';
}

// Pure TypeScript SHA-256 (FIPS 180-4) over UTF-8 bytes so browser-bundled modules
// (notes-meaning.ts, work-layers.ts) compute bit-identical signatures to Node without node:crypto.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const totalLen = (((bytes.length + 9 + 63) >> 6) << 6);
  const buf = new Uint8Array(totalLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map(v => v.toString(16).padStart(8, '0')).join('');
}

export function shortHash8(input: string): string {
  return sha256Hex(input).slice(0, 8);
}

export function buildTextQuoteSelector(fullText: string, startOffset: number, endOffset: number, contextChars = 32): TextQuoteSelector {
  const s = Math.max(0, Math.min(fullText.length, startOffset));
  const e = Math.max(s, Math.min(fullText.length, endOffset));
  return {
    type: 'TextQuoteSelector',
    exact: fullText.slice(s, e),
    prefix: fullText.slice(Math.max(0, s - contextChars), s),
    suffix: fullText.slice(e, Math.min(fullText.length, e + contextChars)),
  };
}

// Resolve a W3C TextQuoteSelector to a 0-based line number in `fullText` even after line insertions.
export function resolveQuoteLine(fullText: string, selector: TextQuoteSelector, fallbackLine = 0): number {
  if (!selector.exact) return fallbackLine;
  let idx = fullText.indexOf(selector.exact);
  if (idx >= 0) {
    let bestIdx = idx, bestScore = -1;
    while (idx >= 0) {
      const pre = fullText.slice(Math.max(0, idx - selector.prefix.length), idx);
      const suf = fullText.slice(idx + selector.exact.length, idx + selector.exact.length + selector.suffix.length);
      const score = (pre === selector.prefix ? 2 : diceSimilarity(pre, selector.prefix))
        + (suf === selector.suffix ? 2 : diceSimilarity(suf, selector.suffix));
      if (score > bestScore) { bestScore = score; bestIdx = idx; }
      idx = fullText.indexOf(selector.exact, idx + 1);
    }
    return countNewlinesBefore(fullText, bestIdx);
  }
  return fallbackLine;
}

function stripSelfContext(ctx: string, exactQuote: string): string {
  const cleaned = ctx
    .split(exactQuote).join('')
    .replace(/^#{1,6}\s+[^\n]*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned;
}

// Strict cross-process ClaimSelector resolution: never silently falls back to line 0
// when quotes diverge (e.g. "May" -> "Mayy") or duplicate lines lack unique context.
export function resolveClaimSelector(
  fullText: string,
  selector: ClaimSelector,
  options: { notesRevision?: string } = {},
): ClaimSelectorResolution {
  if (selector.ambiguous) {
    return { matched: false, line: null, offset: null, ambiguous: true, reason: 'selector-ambiguous' };
  }
  if (options.notesRevision && selector.notesRevision && options.notesRevision !== selector.notesRevision) {
    return { matched: false, line: null, offset: null, ambiguous: true, reason: 'revision-mismatch' };
  }
  if (!selector.exactQuote) {
    return { matched: false, line: null, offset: null, ambiguous: true, reason: 'quote-not-found' };
  }
  const positions: number[] = [];
  let idx = fullText.indexOf(selector.exactQuote);
  while (idx >= 0) {
    positions.push(idx);
    idx = fullText.indexOf(selector.exactQuote, idx + 1);
  }
  if (positions.length === 0) {
    return { matched: false, line: null, offset: null, ambiguous: true, reason: 'quote-not-found' };
  }
  if (positions.length === 1) {
    const pos = positions[0]!;
    return { matched: true, line: countNewlinesBefore(fullText, pos), offset: pos, ambiguous: false, reason: 'unique' };
  }

  const selPreClean = stripSelfContext(selector.prefixQuote, selector.exactQuote);
  const selSufClean = stripSelfContext(selector.suffixQuote, selector.exactQuote);
  if (!selPreClean && !selSufClean) {
    return { matched: false, line: null, offset: null, ambiguous: true, reason: 'ambiguous-duplicate' };
  }
  const preLen = Math.max(selector.prefixQuote.length, 32);
  const sufLen = Math.max(selector.suffixQuote.length, 32);
  const scored = positions.map(pos => {
    const pre = stripSelfContext(fullText.slice(Math.max(0, pos - preLen), pos), selector.exactQuote);
    const suf = stripSelfContext(
      fullText.slice(pos + selector.exactQuote.length, pos + selector.exactQuote.length + sufLen),
      selector.exactQuote,
    );
    const preScore = selPreClean && pre ? (pre === selPreClean ? 2 : diceSimilarity(pre, selPreClean)) : 0;
    const sufScore = selSufClean && suf ? (suf === selSufClean ? 2 : diceSimilarity(suf, selSufClean)) : 0;
    return { pos, score: preScore + sufScore };
  }).sort((a, b) => b.score - a.score);

  const top = scored[0]!;
  const second = scored[1]!;
  if (top.score <= 0 || top.score - second.score < 0.05) {
    return { matched: false, line: null, offset: null, ambiguous: true, reason: 'ambiguous-duplicate' };
  }
  return { matched: true, line: countNewlinesBefore(fullText, top.pos), offset: top.pos, ambiguous: false, reason: 'unique' };
}

function countNewlinesBefore(text: string, offset: number): number {
  let line = 0;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

export function diceSimilarity(a: string, b: string): number {
  const s1 = a.replace(/\s+/g, ' ').trim().toLowerCase();
  const s2 = b.replace(/\s+/g, ' ').trim().toLowerCase();
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) return 0;
  const bigrams = (s: string) => {
    const counts = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const bg = s.slice(i, i + 2);
      counts.set(bg, (counts.get(bg) ?? 0) + 1);
    }
    return counts;
  };
  const m1 = bigrams(s1), m2 = bigrams(s2);
  let overlap = 0;
  for (const [bg, c1] of m1) {
    const c2 = m2.get(bg);
    if (c2) overlap += Math.min(c1, c2);
  }
  return (2 * overlap) / ((s1.length - 1) + (s2.length - 1));
}

const NUMBER_WORDS: Record<string, string> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5',
  six: '6', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12',
  零: '0', 一: '1', 二: '2', 两: '2', 三: '3', 四: '4', 五: '5',
  六: '6', 七: '7', 八: '8', 九: '9', 十: '10',
};

const NEGATION_TOKENS = /\b(not|no|never|none|neither|without|nonsignificant|non-significant|insignificant)\b|(不显著|无显著|没有|未发现|并非)/giu;
const ENTITY_LABEL_NUM_RE = /\b(month|day|year|week|quarter|stage|phase|round|run|pass|step|cohort|group|arm|cluster|strain|sample|patient|subject|donor|replicate|rep|batch|plate|lane|site|station|model|case|trial|figure|fig|table|panel|gene|chr|chromosome|id|key|no|num|section|part|exp|experiment|study|visit|timepoint|hour|hr)\s+(\d+)\b/gi;
const CJK_ENTITY_LABEL_NUM_RE = /(第)\s*(\d+)|(患者|样本|组|阶段|轮|月|表|图)\s*(\d+)/gu;

function legacyDecimal(value: string): string | null {
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return null;
  return value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
}

// Quantitative + resource signature for substantive edits vs typo/stylistic edits:
// Uses WP-01 exact numeric normalization so `-0.0` === `0`, `1.23e-08` === `1.23e-8` === `0.0000000123`,
// and >2^53 integers never collide via IEEE-754 float rounding.
export function computeSubstantiveSig(kind: string, text: string, paths: readonly string[]): string {
  const sortedPaths = [...new Set(paths)].sort();
  let cleaned = text;
  for (const p of sortedPaths) cleaned = cleaned.split(p).join(' ');

  const numbers: string[] = [];
  for (const m of cleaned.matchAll(/(?:[<>]=?|[=≈~±])?\s*[+-]?\d+(?:,\d{3})*(?:\.\d+)?(?:[eE][+-]?\d+)?%?/g)) {
    const raw = m[0]!.replace(/\s+/g, '');
    const opMatch = /^([<>]=?|[=≈~±])?(.*)$/.exec(raw);
    const op = opMatch?.[1] ?? '';
    const pct = raw.endsWith('%') ? '%' : '';
    const numStr = (opMatch?.[2] ?? raw).replace(/%$/, '').replace(/,/g, '');
    const normalized = numericSignature(numStr);
    numbers.push(op + (normalized || numStr) + pct);
  }
  const wordRe = /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b|[零一二两三四五六七八九十]/giu;
  for (const m of cleaned.matchAll(wordRe)) {
    const key = m[0]!.toLowerCase();
    if (NUMBER_WORDS[key]) numbers.push('w:' + NUMBER_WORDS[key]);
  }
  const negations = [...cleaned.matchAll(NEGATION_TOKENS)].map(m => m[0]!.toLowerCase());

  return sha256Hex(JSON.stringify({
    kind,
    paths: sortedPaths,
    numbers,
    negations,
    // A changed key, unit or filter can change a finding with unchanged numbers.
    ...(/\[check\s/.test(text) ? { checks: [...text.matchAll(/\[check\s+([^\[\]]+)\]/g)]
      .map(m => m[1]!.replace(/\s+/g, '').split(',').map((item, i) => {
        const [field, value] = item.split('=');
        return i && value && field !== 'filter' ? [field, decimal(value) ?? value] : item;
      })) } : {}),
  }));
}

// Pre-WP-06 substantive signature preserved strictly for migration guards so upgrading
// an existing ledger never wipes historical `substantiveAt` timestamps.
export function computeLegacySubstantiveSig(kind: string, text: string, paths: readonly string[]): string {
  const sortedPaths = [...new Set(paths)].sort();
  let cleaned = text;
  for (const p of sortedPaths) cleaned = cleaned.split(p).join(' ');

  const numbers: string[] = [];
  for (const m of cleaned.matchAll(/(?:[<>]=?|[=≈~±])?\s*-?\d+(?:,\d{3})*(?:\.\d+)?(?:[eE][+-]?\d+)?%?/g)) {
    const raw = m[0]!.replace(/\s+/g, '');
    const opMatch = /^([<>]=?|[=≈~±])?(.*)$/.exec(raw);
    const op = opMatch?.[1] ?? '';
    const pct = raw.endsWith('%') ? '%' : '';
    const numStr = (opMatch?.[2] ?? raw).replace(/%$/, '').replace(/,/g, '');
    const parsed = Number(numStr);
    numbers.push(op + (Number.isFinite(parsed) ? String(parsed) : numStr) + pct);
  }
  const wordRe = /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b|[零一二两三四五六七八九十]/giu;
  for (const m of cleaned.matchAll(wordRe)) {
    const key = m[0]!.toLowerCase();
    if (NUMBER_WORDS[key]) numbers.push('w:' + NUMBER_WORDS[key]);
  }
  const negations = [...cleaned.matchAll(NEGATION_TOKENS)].map(m => m[0]!.toLowerCase());

  return sha256Hex(JSON.stringify({
    kind,
    paths: sortedPaths,
    numbers,
    negations,
    ...(/\[check\s/.test(text) ? { checks: [...text.matchAll(/\[check\s+([^\[\]]+)\]/g)]
      .map(m => m[1]!.replace(/\s+/g, '').split(',').map((item, i) => {
        const [field, value] = item.split('=');
        return i && value && field !== 'filter' ? [field, legacyDecimal(value) ?? value] : item;
      })) } : {}),
  }));
}

export function extractCheckRowKey(source: string): string | null {
  const m = /\[check\s+([^\[\]\r\n]{1,1024})\]/.exec(source);
  if (!m) return null;
  const first = m[1]!.split(',')[0]?.trim() ?? '';
  if (!first || first.startsWith('@')) return null;
  const pair = /^([a-zA-Z_]\w{0,63})\s*=\s*(\S+)$/.exec(first);
  return pair ? `${pair[1]}=${pair[2]}` : null;
}

export function extractEntityLabelTokens(text: string, paths: readonly string[] = []): string[] {
  let cleaned = text.toLowerCase();
  for (const p of paths) cleaned = cleaned.split(p.toLowerCase()).join(' ');
  const tokens = new Set<string>();
  const rowKey = extractCheckRowKey(text);
  if (rowKey) tokens.add(rowKey.toLowerCase());
  for (const m of cleaned.matchAll(ENTITY_LABEL_NUM_RE)) {
    tokens.add(`${m[1]!.toLowerCase()}_${m[2]!}`);
  }
  for (const m of cleaned.matchAll(CJK_ENTITY_LABEL_NUM_RE)) {
    const prefix = m[1] ?? m[3] ?? '';
    const num = m[2] ?? m[4] ?? '';
    if (prefix && num) tokens.add(`${prefix}${num}`);
  }
  // Alphanumeric/hyphen/underscore identifiers containing digits (e.g. pdac_120, month-05, q5)
  for (const m of cleaned.matchAll(/\b(?:[a-z]+[_-]\d+|\d+[_-][a-z]+|[a-z]+\d+[a-z0-9_-]*)\b/gi)) {
    const tok = m[0]!.toLowerCase();
    // Skip pure scientific-notation literals like 1e-8 or 2e5
    if (/^\d+(?:\.\d+)?e[+-]?\d+$/i.test(tok)) continue;
    tokens.add(tok);
  }
  return [...tokens].sort();
}

export function stripMarkdownLinkTargets(source: string): string {
  return source
    .replace(/(!?\[[^\[\]\n]*\])\([^()\n]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

// Stable semantic stem preserving entity/label digits (e.g. "Month 05", "PDAC_120", "month-05",
// "Stage 1", "[check month_key=month-05, ...]") while stripping quantitative measurements so
// numeric-label claims never collide or swap on reorder while value updates keep their stem.
export function anchorStem(text: string, paths: readonly string[]): string {
  let stem = text.toLowerCase();
  for (const p of paths) stem = stem.split(p.toLowerCase()).join(' ');
  // Inside `[check ...]`, retain the row-key identity pair (if non-`@`) plus asserted field names,
  // stripping asserted values so measurement edits keep the same semantic anchor.
  stem = stem.replace(/\[check\s+([^\[\]\r\n]+)\]/g, (_full, body: string) => {
    const parts = body.split(',').map(s => s.trim()).filter(Boolean);
    const kept: string[] = [];
    parts.forEach((part, idx) => {
      if (idx === 0 && !part.startsWith('@') && /^[a-z_]\w*\s*=\s*\S+$/.test(part)) {
        kept.push(part.replace(/\s*=\s*/, '_'));
      } else {
        const field = part.split(/[=<>!]/)[0]?.trim() ?? '';
        if (field) kept.push(field);
      }
    });
    return ' ' + kept.join(' ') + ' ';
  });
  // Strip operator-preceded quantitative values (e.g. n=24, mean=24.125, padj < 0.01, p = 1.23e-08).
  stem = stem.replace(/(?:[<>]=?|[=≈~±])\s*[+-]?\d+(?:,\d{3})*(?:\.\d+)?(?:[eE][+-]?\d+)?%?/g, ' ');
  // Protect entity-label numbers ("Month 05" -> "month_05", "Stage 1" -> "stage_1", "第 1" -> "第1")
  // and standalone leading-zero codes ("05" -> "code_05").
  stem = stem
    .replace(ENTITY_LABEL_NUM_RE, (_m, label: string, num: string) => `${label}_${num}`)
    .replace(CJK_ENTITY_LABEL_NUM_RE, (_m, p1?: string, n1?: string, p2?: string, n2?: string) => `${p1 ?? p2 ?? ''}${n1 ?? n2 ?? ''}`)
    .replace(/(?<![\p{L}\p{N}_.-])0\d+(?![\p{L}\p{N}_.-])/gu, m => `code_${m}`);
  // Strip quantitative ratios, percentages, scientific literals, decimals, comma numbers, and standalone cardinals.
  stem = stem
    .replace(/\b\d+\/\d+\b/g, ' ')
    .replace(/[+-]?\d+(?:,\d{3})*(?:\.\d+)?%/g, ' ')
    .replace(/(?<![\p{L}_-])[+-]?\d+(?:\.\d+)?[eE][+-]?\d+(?![\p{L}\p{N}_-])/gu, ' ')
    .replace(/(?<![\p{L}_-])[+-]?\d+(?:,\d{3})*\.\d+(?![\p{L}\p{N}_-])/gu, ' ')
    .replace(/(?<![\p{L}_-])[+-]?\d{1,3}(?:,\d{3})+(?![\p{L}\p{N}_-])/gu, ' ')
    .replace(/(?<![\p{L}\p{N}_-])[+-]?\d+(?![\p{L}\p{N}_-])/gu, ' ');
  return stem
    .replace(/[^\p{L}\p{N}_-]+/gu, ' ')
    .trim()
    .slice(0, 96);
}

export function legacyAnchorStem(text: string, paths: readonly string[]): string {
  let stem = text.toLowerCase();
  for (const p of paths) stem = stem.split(p.toLowerCase()).join(' ');
  return stem
    .replace(/-?\d+(?:,\d{3})*(?:\.\d+)?(?:[eE][+-]?\d+)?%?/g, '')
    .replace(/[^\p{L}]+/gu, ' ')
    .trim()
    .slice(0, 96);
}

// Stable semantic anchor seed independent of line numbers and quantitative tweaks,
// scoped by optional `projectId` to prevent cross-project ID collisions.
export function computeAnchorHash(
  sectionKey: string,
  kind: string,
  text: string,
  paths: readonly string[],
  occurrence = 0,
  projectId?: string,
): string {
  const primaryPath = [...paths].sort()[0] ?? '';
  const stem = anchorStem(text, paths);
  const scopePrefix = projectId ? `p:${projectId}\0` : '';
  return shortHash8(`${scopePrefix}${sectionKey}\0${kind}\0${primaryPath}\0${stem}\0${occurrence}`);
}

// Pre-WP-06 anchorHash preserved strictly for migration guards when reading existing ledgers.
export function computeLegacyAnchorHash(
  sectionKey: string,
  kind: string,
  text: string,
  paths: readonly string[],
  occurrence = 0,
): string {
  const primaryPath = [...paths].sort()[0] ?? '';
  const stem = legacyAnchorStem(text, paths);
  return shortHash8(`${sectionKey}\0${kind}\0${primaryPath}\0${stem}\0${occurrence}`);
}

export function computeClaimId(lineKey: string, anchorHash: string, projectId?: string): string {
  if (projectId) {
    return `c:${shortHash8(`project:${projectId}`)}:${lineKey}:${anchorHash}`;
  }
  return `c:${lineKey}:${anchorHash}`;
}

export function computeLegacyClaimId(lineKey: string, legacyAnchorHash: string): string {
  return `c:${lineKey}:${legacyAnchorHash}`;
}
