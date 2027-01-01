import type { HotWorkGraphPorts } from './hot-graph.js';
import { clipText, isoOrNull } from './graph-format.js';
import { redactSecrets } from '@rho-workspace/plugin-agent/native-sessions';

export const CJK_RE = /\p{Script=Han}/u;

// MiniSearch scans sibling radix edges linearly. Group thousands of Han
// initials by high byte, disjoint from ASCII. Encode every UTF-16 unit in
// such a token at the same width so prefix length ratios (scores) survive.
export function graphIndexTerm(term: string): string {
  if (term.charCodeAt(0) < 128) return term;
  let key = '';
  for (let i = 0; i < term.length; i++) {
    const code = term.charCodeAt(i);
    key += String.fromCharCode(256 + (code >>> 8), 256 + (code & 255));
  }
  return key;
}

// Custom tokenizer supporting Chinese 1-gram + adjacent 2-gram tokens, camelCase, snake_case,
// file paths, extensions, and alphanumeric symbols (e.g. "表型", "聚类", "QC", "de_genes.csv").
export function tokenizeGraphText(text: string): string[] {
  if (!text) return [];
  const tokens: string[] = [];
  const seen = new Set<string>();
  const push = (tok: string) => {
    const clean = tok.toLowerCase().trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      tokens.push(clean);
    }
  };

  // Emit CJK unigrams and adjacent bigrams
  const chars = [...text];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (CJK_RE.test(ch)) {
      push(ch);
      if (i + 1 < chars.length && CJK_RE.test(chars[i + 1]!)) {
        push(ch + chars[i + 1]!);
      }
    }
  }

  // Emit path-like chunks and split camelCase / snake_case / dots / slashes
  for (const rawWord of text.split(/[\s,;:()[\]{}"'<>`]+/)) {
    if (!rawWord) continue;
    if (/[./_-]/.test(rawWord) && rawWord.length <= 120) push(rawWord);
    const expanded = rawWord.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
    for (const part of expanded.split(/[^A-Za-z0-9@]+/)) {
      if (part.length >= 1) push(part);
    }
  }

  return tokens;
}

export interface SearchDoc {
  id: string;
  docKind: 'line' | 'talk' | 'ask' | 'activity' | 'step' | 'file' | 'claim' | 'note';
  title: string;
  path: string;
  claim: string;
  said: string;
  body: string;
  lineId: string | null;
  at: number;
}

export function readSearch(this: Pick<HotWorkGraphPorts,
    'decodeCursor' | 'encodeCursor' | 'layers' | 'revision' | 'searchDocs'
    | 'searchIndex'>,
  query: string,
  limit: number,
  cursor: string | undefined,
  coldFallback?: (q: string, limit: number) => Array<{ turnPk: string; conversationId: string; conversationTitle: string }>,
): Record<string, unknown> {
  const q = query.trim();
  if (!q) {
    return {
      mode: 'search',
      revision: this.revision,
      query: '',
      hits: [],
      totalHits: 0,
      truncated: false,
      nextCursor: null,
      topology: '[WorkGraph Search] Empty query.',
    };
  }

  const rawHits = this.searchIndex.search(q);
  // Also perform exact substring scan for 1-2 char CJK or punctuation-exact code symbols if MiniSearch missed any
  const hitIds = new Set(rawHits.map(h => h.id));
  const lowerQ = q.toLowerCase();
  const substringExtras: Array<{ id: string; score: number }> = [];
  for (const doc of this.searchDocs.values()) {
    if (hitIds.has(doc.id)) continue;
    if (
      doc.title.toLowerCase().includes(lowerQ)
      || doc.path.toLowerCase().includes(lowerQ)
      || doc.claim.toLowerCase().includes(lowerQ)
      || doc.said.toLowerCase().includes(lowerQ)
      || doc.body.toLowerCase().includes(lowerQ)
    ) {
      substringExtras.push({ id: doc.id, score: 1.0 });
      hitIds.add(doc.id);
    }
  }

  if (coldFallback && rawHits.length + substringExtras.length < limit) {
    for (const cold of coldFallback(q, limit)) {
      const askId = 'a:' + cold.turnPk;
      if (!hitIds.has(askId) && this.layers.nodes.has(askId)) {
        substringExtras.push({ id: askId, score: 0.5 });
        hitIds.add(askId);
      }
    }
  }

  const combined = [
    ...rawHits.map(h => ({ id: h.id, score: Number(h.score.toFixed(3)) })),
    ...substringExtras,
  ];
  const offset = this.decodeCursor(cursor, `search:${q}`);
  const snippetAround = (raw: string, query: string, max = 200): string => {
    const clean = raw.replace(/\s+/g, ' ').trim();
    if (clean.length <= max) return clean;
    const lower = clean.toLowerCase();
    const needle = query.trim().toLowerCase();
    let idx = needle ? lower.indexOf(needle) : -1;
    if (idx < 0 && needle) {
      const firstTerm = needle.split(/\s+/).find(t => t.length >= 2);
      if (firstTerm) idx = lower.indexOf(firstTerm);
    }
    if (idx < 0 || idx < Math.floor(max * 0.45)) return clipText(clean, max);
    const start = Math.max(0, idx - Math.floor(max * 0.35));
    const end = Math.min(clean.length, start + max);
    return (start > 0 ? '…' : '') + clean.slice(start, end) + (end < clean.length ? '…' : '');
  };
  const SEARCH_MAX_BYTES = 12288;
  const allMatchingHits = combined.slice(offset, offset + limit).map(entry => {
    const doc = this.searchDocs.get(entry.id) ?? this.searchDocs.get('file:' + entry.id);
    const fullSnippet = [doc?.claim, doc?.said, doc?.body].filter(Boolean).join(' · ') || doc?.title || '';
    return {
      id: entry.id,
      kind: doc?.docKind ?? 'step',
      title: clipText(doc?.title ?? entry.id, 96),
      ...(doc?.path ? { path: doc.path } : {}),
      ...(doc?.lineId ? { lineId: doc.lineId } : {}),
      snippet: snippetAround(fullSnippet, q, 140),
      score: entry.score,
      at: isoOrNull(doc?.at),
    };
  });

  const buildSearchPayload = (hitsSlice: typeof allMatchingHits) => {
    const nextCursor = this.encodeCursor(offset + hitsSlice.length, combined.length, `search:${q}`);
    const topo: string[] = [
      `[WorkGraph Search] query="${redactSecrets(q)}" hits=${combined.length} showing=[${offset}..${offset + hitsSlice.length}]`,
    ];
    for (const h of hitsSlice.slice(0, 10)) {
      topo.push(`  ├─ [${h.kind}] ${h.id} "${clipText(h.title, 72)}"${h.lineId ? ` (in ${h.lineId})` : ''} score=${h.score}`);
    }
    if (hitsSlice.length > 10) topo.push(`  └─ ... +${hitsSlice.length - 10} more hits in page`);
    return {
      mode: 'search',
      revision: this.revision,
      query: redactSecrets(q),
      hits: hitsSlice,
      totalHits: combined.length,
      truncated: nextCursor !== null,
      nextCursor,
      topology: topo.join('\n'),
    };
  };

  let searchPayload = buildSearchPayload(allMatchingHits);
  if (Buffer.byteLength(JSON.stringify(searchPayload)) > SEARCH_MAX_BYTES && allMatchingHits.length > 1) {
    let lo = 1, hi = allMatchingHits.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const trial = buildSearchPayload(allMatchingHits.slice(0, mid));
      if (Buffer.byteLength(JSON.stringify(trial)) <= SEARCH_MAX_BYTES) lo = mid;
      else hi = mid - 1;
    }
    searchPayload = buildSearchPayload(allMatchingHits.slice(0, lo));
  }
  return searchPayload;
}
