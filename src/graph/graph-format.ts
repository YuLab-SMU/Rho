import { redactSecrets } from '@rho-workspace/plugin-agent/native-sessions';
import { CJK_RE } from './graph-search.js';

export function resourceUri(resource?: { id: string; version: string } | null): string | null {
  if (!resource?.id || !resource?.version) return null;
  return `rho://resources/${resource.id}/versions/${resource.version}`;
}

export const isoOrNull = (ms?: number | null) =>
  typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;

export const clipText = (s: string, max = 220) => {
  const one = redactSecrets(s).replace(/\s+/g, ' ').trim();
  return one.length > max ? one.slice(0, max - 1).trimEnd() + '…' : one;
};

export function estimateTokens(text: string): number {
  let cjk = 0, asciiChars = 0;
  for (const ch of text) {
    if (CJK_RE.test(ch)) cjk++;
    else asciiChars++;
  }
  const byteEst = Buffer.byteLength(text, 'utf8') / 3.2;
  const charEst = cjk * 1.2 + asciiChars / 3.5;
  return Math.ceil(Math.max(byteEst, charEst));
}

export function summarizeInputDataList(paths: readonly string[], maxItems = 5): string[] {
  // Collapse directories containing >= 4 raw input files (e.g. 90 per-sample .xlsx files) into
  // a single folder entry while keeping standalone metadata/table files explicitly named.
  const byDir = new Map<string, string[]>();
  const topLevel: string[] = [];
  for (const p of paths) {
    const slash = p.lastIndexOf('/');
    if (slash <= 0) {
      topLevel.push(p);
    } else {
      const dir = p.slice(0, slash + 1);
      byDir.set(dir, [...(byDir.get(dir) ?? []), p]);
    }
  }
  const out: string[] = [...topLevel];
  for (const [dir, list] of [...byDir.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (list.length >= 4) out.push(`${dir} (${list.length} files)`);
    else out.push(...list);
  }
  return out.slice(0, maxItems);
}

export const DEFAULT_DIGEST_TOKENS = 350;
