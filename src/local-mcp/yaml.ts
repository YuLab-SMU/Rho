import { parseDocument } from 'yaml';
import { Fault } from '@rho-workspace/plugin-contracts';
import type { RawServerRecord } from '../local-mcp.js';

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strings = (v: unknown) => Object.fromEntries(Object.entries(object(v) ? v : {})
  .filter(([, x]) => ['string', 'number', 'boolean'].includes(typeof x)).map(([k, x]) => [k, String(x)]));

// A flag belongs to the containing list item, independent of field order.
export function parseDshYamlMcp(text: string, maxCount = 200): RawServerRecord[] {
  const out: RawServerRecord[] = [];
  function visit(item: unknown) {
    if (out.length >= maxCount) return;
    if (Array.isArray(item)) { for (const child of item) visit(child); return; }
    if (!object(item)) return;
    const cfg = object(item.config) ? item.config : item;
    const name = cfg.serverName;
    if (typeof name !== 'string' || !name) {
      for (const child of Object.values(item)) visit(child);
      return;
    }
    const url = typeof cfg.url === 'string' ? cfg.url : typeof cfg.endpoint === 'string' ? cfg.endpoint : undefined;
    const command = typeof cfg.command === 'string' ? cfg.command : undefined;
    const kind = String(cfg.transport ?? '').toLowerCase();
    const transport = kind === 'sse' ? 'sse' : ['remote', 'http', 'streamable-http'].includes(kind) || (!command && url) ? 'http' : 'stdio';
    const enabled = [item, cfg].every(x => x.enabled !== false && x.disabled !== true);
    out.push({ name, transport, enabled, command, url, args: Array.isArray(cfg.args) ? cfg.args.map(String) : undefined,
      env: strings(cfg.env), headers: strings(cfg.headers) });
  }
  try {
    const doc = parseDocument(text, { prettyErrors: false, logLevel: 'error' });
    if (doc.errors.length) throw doc.errors[0];
    visit(doc.toJS({ maxAliasCount: 0 }));
    return out;
  } catch {
    throw new Fault('invalid', 'Cannot parse the YAML configuration. Check its syntax and aliases.');
  }
}
