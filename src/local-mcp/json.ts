import { isDeepStrictEqual } from 'node:util';
import { applyEdits, modify, findNodeAtLocation, parseTree, type Node } from 'jsonc-parser';
import { Fault, requireThat } from '@rho-workspace/plugin-contracts';
import type { RawServerRecord, SourceSpec } from '../local-mcp.js';

type Obj = Record<string, unknown>;
function object(input: unknown): Obj {
  requireThat(input && typeof input === 'object' && !Array.isArray(input), 'invalid', 'Expected an MCP configuration object.');
  return input as Obj;
}
function child(parent: Obj, k: string) {
  return Object.hasOwn(parent, k) ? object(parent[k]) : {};
}

export function jsonRoot(text: string): Obj {
  try { return object(JSON.parse(text)); }
  catch { throw new Fault('invalid', 'Cannot parse the JSON configuration object.'); }
}

// Only change fields owned by this request. The original document can contain
// unrelated large numbers or extension settings that JSON.stringify would alter.
export function patchJson(text: string, spec: SourceSpec, name: string, rec: RawServerRecord | null,
  previous = name, toggleOnly = false): string {
  const openCode = spec.format === 'opencode-json';
  const path = spec.format === 'claude-project-json' ? ['projects', spec.projectRoot!, 'mcpServers']
    : [openCode ? 'mcp' : 'mcpServers'];
  const source = text.trim() ? text : '{}\n';
  const map = path.reduce(child, jsonRoot(source));
  const tree = parseTree(source)!;
  function verify(node: Node) {
    if (node.type === 'object') {
      const keys = node.children?.map(p => p.children![0].value) ?? [];
      requireThat(keys.length === new Set(keys).size, 'invalid', 'Duplicate JSON keys prevent a safe update.');
    }
    for (const part of node.children ?? []) verify(part);
  }
  verify(tree);
  const exists = Object.hasOwn(map, previous);
  requireThat(previous === name || exists && !Object.hasOwn(map, name), 'conflict', 'The source or destination changed. Refresh the server list.');
  let result = source;
  const edit = (at: string[], next: unknown) => {
    result = applyEdits(result, modify(result, at, next, {}));
  };
  if (!rec) {
    if (!exists) return text;
    edit([...path, previous], undefined);
  } else {
    const old = child(map, previous);
    const fields: Obj = {};
    const has = (k: string) => Object.hasOwn(old, k);
    if (openCode || has('enabled')) fields.enabled = rec.enabled;
    if (has('disabled') || (!openCode && !has('enabled') && !rec.enabled)) fields.disabled = !rec.enabled;
    if (!toggleOnly) {
      const local = rec.transport === 'stdio';
      if (openCode || !local || has('type')) fields.type = openCode ? (local ? 'local' : 'remote') : rec.transport;
      fields.command = local ? openCode ? [rec.command, ...(rec.args ?? [])] : rec.command : undefined;
      fields.args = local && !openCode && (rec.args?.length || has('args')) ? rec.args ?? [] : undefined;
      if (!openCode) fields.cwd = local ? rec.cwd : undefined;
      const urlKey = !openCode && !has('url') && has('serverUrl') ? 'serverUrl' : 'url';
      fields[urlKey] = local ? undefined : rec.url;
      if (local && has('serverUrl')) fields.serverUrl = undefined;
      const envKey = openCode && (has('environment') || !has('env')) ? 'environment' : 'env';
      const headerKey = !openCode && has('httpHeaders') && !has('headers') ? 'httpHeaders' : 'headers';
      for (const [k, values] of [[envKey, rec.env], [headerKey, rec.headers]] as const) {
        if (!has(k) && !Object.keys(values).length) continue;
        const original = child(old, k);
        const merged = { ...original };
        for (const field of Object.keys(original)) {
          if (['string', 'number', 'boolean'].includes(typeof original[field]) && !Object.hasOwn(values, field)) delete merged[field];
        }
        for (const [field, v] of Object.entries(values)) {
          if (!Object.hasOwn(original, field) || String(original[field]) !== v) {
            Object.defineProperty(merged, field, { value: v, enumerable: true, configurable: true });
          }
        }
        fields[k] = merged;
      }
    }
    if (!exists) edit([...path, name], fields);
    else {
      for (const [field, v] of Object.entries(fields)) {
        if (!isDeepStrictEqual(old[field], v)) edit([...path, previous, field], v);
      }
      if (previous !== name) {
        const key = findNodeAtLocation(parseTree(result)!, [...path, previous])?.parent?.children?.[0];
        requireThat(key, 'invalid', 'Cannot rename this MCP server.');
        result = result.slice(0, key.offset) + JSON.stringify(name) + result.slice(key.offset + key.length);
      }
    }
  }
  const after = path.reduce(child, jsonRoot(result));
  requireThat(Object.hasOwn(after, name) === !!rec, 'invalid', 'Could not verify the requested MCP configuration change.');
  return result;
}
