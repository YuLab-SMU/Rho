import { isDeepStrictEqual } from 'node:util';
import { parseTOML, getStaticTOMLValue as value, type AST } from 'toml-eslint-parser';
import { Fault, requireThat } from '@rho-workspace/plugin-contracts';
import type { RawServerRecord } from '../local-mcp.js';

const unsupported = 'Cannot safely edit this MCP table layout. Edit the configuration file directly.';
const key = (name: string) => /^[\w-]+$/.test(name) ? name : JSON.stringify(name);
type Entry = { record: RawServerRecord; tables: AST.TOMLTable[] };
const asKey = (pair: AST.TOMLKeyValue) => value(pair.key);

function document(text: string) {
  let root: AST.TOMLProgram;
  try { root = parseTOML(text); }
  catch { throw new Fault('invalid', 'Cannot parse the TOML configuration. Check its syntax and duplicate keys.'); }
  const entries = new Map<string, Entry>();
  for (const table of root.body[0].body) {
    if (table.type !== 'TOMLTable') {
      requireThat(asKey(table)[0] !== 'mcp_servers', 'invalid', unsupported);
      continue;
    }
    const [section, name, group] = table.resolvedKey;
    if (section !== 'mcp_servers') continue;
    if (!name && !table.body.length) continue;
    requireThat(typeof name === 'string' && name.length > 0 && table.kind === 'standard', 'invalid', unsupported);
    let entry = entries.get(name);
    if (!entry) {
      entry = { record: { name, enabled: true, transport: 'unknown', env: {}, headers: {} }, tables: [] };
      entries.set(name, entry);
    }
    entry.tables.push(table);
    const rec = entry.record;
    const strings = (pairs: AST.TOMLKeyValue[]) => Object.fromEntries(pairs.map(pair => {
      const keys = asKey(pair);
      requireThat(keys.length === 1 && pair.value.type === 'TOMLValue' && typeof pair.value.value === 'string', 'invalid', unsupported);
      return [keys[0], pair.value.value];
    }));
    if (group) {
      if (group === 'env') rec.env = strings(table.body);
      if (group === 'http_headers' || group === 'headers') rec.headers = strings(table.body);
      continue;
    }
    for (const pair of table.body) {
      const keys = asKey(pair), field = keys[0], node = pair.value;
      if (keys.length !== 1) {
        requireThat(!['env', 'headers', 'http_headers'].includes(field), 'invalid', unsupported);
        continue;
      }
      if (field === 'env' || field === 'headers' || field === 'http_headers') {
        requireThat(node.type === 'TOMLInlineTable', 'invalid', unsupported);
        rec[field === 'env' ? 'env' : 'headers'] = strings(node.body);
      } else if (field === 'args') {
        requireThat(node.type === 'TOMLArray', 'invalid', unsupported);
        rec.args = node.elements.map(arg => {
          requireThat(arg.type === 'TOMLValue' && typeof arg.value === 'string', 'invalid', unsupported);
          return arg.value;
        });
      } else if (field === 'command' || field === 'url' || field === 'cwd') {
        requireThat(node.type === 'TOMLValue' && typeof node.value === 'string', 'invalid', unsupported);
        rec[field] = node.value;
      } else if (field === 'enabled' || field === 'disabled') {
        requireThat(node.type === 'TOMLValue' && typeof node.value === 'boolean', 'invalid', unsupported);
        rec.enabled &&= field === 'enabled' ? node.value : !node.value;
      }
    }
    rec.transport = rec.command ? 'stdio' : rec.url ? 'http' : 'unknown';
  }
  return entries;
}

export function parseCodexTomlMcp(text: string, maxCount = 200): RawServerRecord[] {
  return [...document(text).values()].slice(0, maxCount).map(e => e.record);
}

// Patch AST ranges in the original text. In particular, unrelated options, table
// comments and env_http_headers (names of environment variables) stay opaque.
export function patchCodexTomlMcp(text: string, targetName: string, replacement: RawServerRecord | null,
  previousName = targetName, toggleOnly = false): string {
  const entries = document(text);
  const entry = entries.get(previousName);
  const tables = entry?.tables ?? [];
  const root = tables.find(t => t.resolvedKey.length === 2);
  requireThat(previousName === targetName || !entries.has(targetName), 'conflict', 'An MCP server already uses that name.');
  requireThat(previousName === targetName || entry, 'conflict', 'The original server is missing. Refresh the server list.');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const edits: { start: number; end: number; next: string }[] = [];
  const replace = (node: AST.HasLocs, next: string) => edits.push({ start: node.range[0], end: node.range[1], next });
  const append: string[] = [];
  const segment = key(targetName);
  for (const table of tables) {
    if (!replacement) replace(table, '');
    else if (previousName !== targetName) replace(table.key.keys[1], segment);
  }

  function update(table: AST.TOMLTable | undefined, suffix: string, changes: Record<string, unknown>) {
    const extra: string[] = [];
    for (const [field, next] of Object.entries(changes)) {
      const pair = table?.body.find(p => asKey(p).length === 1 && asKey(p)[0] === field);
      if (next === undefined) {
        if (pair) replace(pair, '');
      } else if (!pair) {
        extra.push(key(field) + ' = ' + JSON.stringify(next));
      } else if (typeof next === 'object' && !Array.isArray(next) && next !== null) {
        requireThat(pair.value.type === 'TOMLInlineTable', 'invalid', unsupported);
        replace(pair.value, '{ ' + Object.entries(next).map(([k, v]) => key(k) + ' = ' + JSON.stringify(v)).join(', ') + ' }');
      } else if (!isDeepStrictEqual(value(pair.value), next)) {
        replace(pair.value, JSON.stringify(next));
      }
    }
    if (!extra.length) return;
    if (!table) {
      append.push(['[mcp_servers.' + segment + suffix + ']', ...extra].join(eol));
      return;
    }
    const end = text.indexOf('\n', table.key.range[1]);
    const pos = end < 0 ? text.length : end + 1;
    edits.push({ start: pos, end: pos, next: (end < 0 ? eol : '') + extra.join(eol) + eol });
  }

  if (replacement) {
    const fields: Record<string, unknown> = {};
    const has = (field: string) => root?.body.some(p => asKey(p).length === 1 && asKey(p)[0] === field);
    if (has('disabled')) fields.disabled = !replacement.enabled;
    if (has('enabled') || (!has('disabled') && !replacement.enabled)) fields.enabled = replacement.enabled;
    if (!toggleOnly) {
      const stdio = replacement.transport === 'stdio';
      fields.command = stdio ? replacement.command : undefined;
      fields.args = stdio && (replacement.args?.length || has('args')) ? replacement.args ?? [] : undefined;
      fields.cwd = stdio ? replacement.cwd : undefined;
      fields.url = stdio ? undefined : replacement.url;
    }
    update(root, '', fields);
    if (!toggleOnly) {
      for (const field of ['env', 'headers'] as const) {
        const old = entry?.record[field] ?? {};
        const next = replacement[field];
        if (isDeepStrictEqual(old, next)) continue;
        const aliases = field === 'env' ? ['env'] : ['http_headers', 'headers'];
        const sub = tables.filter(t => t.resolvedKey.length === 3 && aliases.includes(String(t.resolvedKey[2])));
        const inline = aliases.filter(has);
        requireThat(sub.length + inline.length <= 1, 'invalid', unsupported);
        if (inline.length) update(root, '', { [inline[0]]: next });
        else {
          const removed = Object.keys(old).filter(k => !Object.hasOwn(next, k));
          update(sub[0], '.' + aliases[0], { ...Object.fromEntries(removed.map(k => [k, undefined])), ...next });
        }
      }
    }
  }
  let result = text;
  for (const edit of edits.sort((a, b) => b.start - a.start || b.end - a.end)) {
    result = result.slice(0, edit.start) + edit.next + result.slice(edit.end);
  }
  if (append.length) result += (result && !result.endsWith('\n') ? eol : '') + append.join(eol + eol) + eol;
  const check = document(result);
  requireThat(replacement ? check.get(targetName)?.record.enabled === replacement.enabled : !check.has(targetName),
    'invalid', 'Could not verify the requested MCP configuration change.');
  return result;
}
