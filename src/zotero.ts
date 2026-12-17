import { randomUUID } from 'node:crypto';
import { Fault, requireThat } from '@rho-workspace/plugin-contracts';

const defaultEndpoint = 'http://127.0.0.1:23120/mcp';
const responseLimit = 2 * 1024 * 1024;
const citationLimit = 32_000;

function endpoint() {
  const value = process.env.RHO_ZOTERO_MCP_URL || defaultEndpoint;
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Fault('invalid', 'RHO_ZOTERO_MCP_URL must be a valid loopback MCP URL.'); }
  requireThat(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname.toLowerCase()) && !url.username && !url.password, 'scope', 'Zotero MCP connections are limited to this machine.');
  requireThat(url.pathname === '/mcp' && !url.search && !url.hash, 'invalid', 'The Zotero MCP endpoint must use the /mcp path.');
  return url;
}

async function responseText(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > responseLimit) {
        await reader.cancel();
        throw new Fault('limit', 'The Zotero MCP response exceeded the 2 MiB limit.', { limit: 'zotero.responseBytes', maximum: responseLimit });
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const joined = new Uint8Array(bytes);
  let at = 0;
  for (const chunk of chunks) { joined.set(chunk, at); at += chunk.byteLength; }
  return new TextDecoder().decode(joined);
}

function parseFrame(raw: string, eventStream: boolean): any {
  if (!eventStream) {
    try { return JSON.parse(raw); }
    catch { throw new Fault('invalid', 'Zotero MCP returned invalid JSON.'); }
  }
  for (const block of raw.split(/\r?\n\r?\n/).reverse()) {
    const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') continue;
    try { return JSON.parse(data); } catch { /* try the previous event frame */ }
  }
  throw new Fault('invalid', 'Zotero MCP returned no JSON-RPC response frame.');
}

async function callTool(name: string, args: Record<string, unknown>) {
  const abort = AbortSignal.timeout(8_000);
  let response: Response;
  try {
    response = await fetch(endpoint(), {
      method: 'POST', redirect: 'error', signal: abort,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name, arguments: args } }),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new Fault('unavailable', timedOut ? 'Zotero MCP did not respond within 8 seconds.' : 'Zotero MCP is not reachable at its local endpoint.', { endpoint: endpoint().origin, timeoutMs: 8000 });
  }
  if (!response.ok) throw new Fault('unavailable', `Zotero MCP returned HTTP ${response.status}.`, { status: response.status });
  const raw = await responseText(response);
  const packet = parseFrame(raw, (response.headers.get('content-type') ?? '').includes('text/event-stream'));
  if (packet.error) throw new Fault('unavailable', String(packet.error.message ?? 'Zotero MCP returned an error.').slice(0, 1000), { code: packet.error.code });
  const result = packet.result;
  requireThat(result && typeof result === 'object', 'invalid', 'Zotero MCP returned an empty result.');
  if (result.isError) {
    const detail = Array.isArray(result.content) ? result.content.map((part: any) => typeof part?.text === 'string' ? part.text : '').filter(Boolean).join('\n') : '';
    throw new Fault('unavailable', detail.slice(0, 1000) || 'Zotero could not complete this request.');
  }
  if (result.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent;
  const content = Array.isArray(result.content) ? result.content : [];
  const texts = content.map((part: any) => typeof part?.text === 'string' ? part.text : '').filter(Boolean);
  if (!texts.length) return '';
  const text = texts.join('\n');
  try { return JSON.parse(text); } catch { return text; }
}

const cleanText = (value: unknown, maximum = 2000) => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, maximum) : '';

export async function zoteroSearch(q: string, limit: number, offset: number, libraryID?: number) {
  const raw = await callTool('search_library', { q: q.trim(), limit, offset, mode: 'minimal', ...(libraryID ? { libraryID } : {}) });
  const value = raw;
  requireThat(value && typeof value === 'object' && (Array.isArray(value.results) || Array.isArray(value.items)), 'invalid', 'Zotero returned an invalid search result.');
  const rows = Array.isArray(value?.results) ? value.results : Array.isArray(value?.items) ? value.items : [];
  return {
    results: rows.slice(0, limit).map((item: any) => ({
      key: cleanText(item?.key ?? item?.itemKey, 128), title: cleanText(item?.title, 1000),
      creators: cleanText(item?.creators ?? (Array.isArray(item?.authors) ? item.authors.map((author: any) => typeof author === 'string' ? author : [author?.firstName, author?.lastName].filter(Boolean).join(' ')).join(', ') : ''), 1500),
      date: cleanText(item?.date ?? item?.year, 80), publicationTitle: cleanText(item?.publicationTitle ?? item?.journal, 500), doi: cleanText(item?.DOI ?? item?.doi, 200), itemType: cleanText(item?.itemType, 100),
    })).filter((item: any) => /^[A-Z0-9]{8}$/.test(item.key) && item.title),
    pagination: {
      limit, offset,
      total: Number.isSafeInteger(value?.pagination?.total) ? Math.max(0, value.pagination.total) : rows.length,
      hasMore: typeof value?.pagination?.hasMore === 'boolean' ? value.pagination.hasMore : rows.length >= limit,
    },
  };
}

export async function zoteroStyles(filter = '') {
  const raw = await callTool('list_citation_styles', filter.trim() ? { filter: filter.trim() } : {});
  const value = raw;
  requireThat(value && typeof value === 'object' && Array.isArray(value.styles), 'invalid', 'Zotero returned an invalid citation style list.');
  const rows = Array.isArray(value?.styles) ? value.styles : [];
  return { styles: rows.slice(0, 200).map((style: any) => ({ id: cleanText(style?.id ?? style?.styleID, 500), title: cleanText(style?.title, 250) })).filter((style: any) => style.id && style.title) };
}

export async function zoteroCitation(itemKeys: string[], style: string, mode: 'citation' | 'bibliography') {
  const raw = await callTool('get_citation', { itemKeys, style, contentType: 'text', mode });
  let text = '';
  if (typeof raw === 'string') text = raw;
  else if (raw && typeof raw === 'object') text = [raw.content, raw.text, raw.citation, raw.bibliography, raw.formatted].find(value => typeof value === 'string') ?? '';
  requireThat(text.length <= citationLimit, 'limit', 'The formatted citation exceeds 32000 characters. Select fewer references.', { limit: 'zotero.citationCharacters', maximum: citationLimit });
  text = cleanText(text, citationLimit).trim();
  requireThat(text.length > 0, 'invalid', 'Zotero returned no formatted citation text.');
  return { text, itemKeys, style, mode };
}
