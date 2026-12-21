import { createHash } from 'node:crypto';

const SHARED_ID = 'shared.json';
const MIN_SHARED_BYTES = 120;

const sortKeys = value =>
  Array.isArray(value)
    ? value.map(sortKeys)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map(k => [k, sortKeys(value[k])]))
      : value;

const isStandaloneSchema = node =>
  Boolean(node) && typeof node === 'object' && !Array.isArray(node) &&
  !('$ref' in node) && !('const' in node) &&
  ('type' in node || 'oneOf' in node || 'anyOf' in node || 'enum' in node);

const cleanHint = raw => {
  const spaced = String(raw || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[^A-Za-z0-9]+/g, ' ').trim();
  const parts = spaced.split(/\s+/).filter(Boolean);
  if (!parts.length) return 'schema';
  const joined = parts[0].toLowerCase() + parts.slice(1).map(w => w[0].toUpperCase() + w.slice(1).toLowerCase()).join('');
  return /^[A-Za-z]/.test(joined) ? joined.slice(0, 32) : 'schema' + joined.slice(0, 26);
};

// Each operation is independently readable and verifiable once `shared.json`
// (`$id: "shared.json"`) is loaded into the validator. Shared sub-schemas are
// extracted deterministically into `shared.json#/definitions/...` so identical
// domain objects are not serialized by value across 170+ operation files.
// Paths name roles rather than releases: there is one contract, and its version
// lives in the envelope and in this index, not in a second directory of files.
export function protocolArtifacts(protocol) {
  const files = new Map();
  const put = (path, value) => {
    const body = JSON.stringify(value, null, 2) + '\n';
    files.set(path, body);
    return { path, bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex') };
  };

  const { operations, responses, descriptions, ...rawShared } = protocol;
  const methods = Object.keys(operations).sort();
  if (methods.includes('shared')) throw new Error('The shared definition path is reserved.');
  if (JSON.stringify(methods) !== JSON.stringify(Object.keys(responses).sort())) throw new Error('Operation and response methods differ.');
  const baseDefinitions = sortKeys(rawShared.definitions ?? {});
  const errorEnvelope = sortKeys(rawShared.errorEnvelope);
  const opPayloads = Object.fromEntries(methods.map(method => [
    method,
    { inputSchema: sortKeys(operations[method]), outputSchema: sortKeys(responses[method]) }
  ]));

  const sha = text => createHash('sha256').update(text).digest('hex');
  const canonCache = new WeakMap();
  const nodeByHash = new Map();
  const canonByHash = new Map();
  const hintByHash = new Map();

  const nodeHash = node => {
    if (!isStandaloneSchema(node)) return null;
    if (canonCache.has(node)) return canonCache.get(node);
    const canon = JSON.stringify(node);
    const full = sha(canon);
    let len = 10;
    let id = full.slice(0, len);
    while (canonByHash.has(id) && canonByHash.get(id) !== canon) { len += 2; id = full.slice(0, len); }
    canonByHash.set(id, canon);
    if (!nodeByHash.has(id)) nodeByHash.set(id, node);
    canonCache.set(node, id);
    return id;
  };

  // Existing named definitions in `protocol.definitions` always keep their semantic names.
  const existingNameByHash = new Map();
  const usedNames = new Set(Object.keys(baseDefinitions));
  for (const name of Object.keys(baseDefinitions).sort()) {
    const h = nodeHash(baseDefinitions[name]);
    if (h && !existingNameByHash.has(h)) existingNameByHash.set(h, name);
  }

  // Pass 1: count candidate standalone schemas across all operations and shared definitions.
  const rawCounts = new Map();
  const walkCount = (node, propHint, skipSelf = false) => {
    if (Array.isArray(node)) { node.forEach(item => walkCount(item, propHint)); return; }
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node)) {
      if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [pk, pv] of Object.entries(v)) walkCount(pv, pk);
      } else if (k === 'items') {
        walkCount(v, propHint ? propHint.replace(/s$/, '') + 'Item' : 'item');
      } else if (k === 'additionalProperties' && v && typeof v === 'object') {
        walkCount(v, propHint ? propHint + 'Entry' : 'entry');
      } else {
        walkCount(v, undefined);
      }
    }
    if (!skipSelf && isStandaloneSchema(node)) {
      const h = nodeHash(node);
      if (h && (canonByHash.get(h).length >= MIN_SHARED_BYTES || existingNameByHash.has(h))) {
        rawCounts.set(h, (rawCounts.get(h) ?? 0) + 1);
        if (propHint && !hintByHash.has(h)) hintByHash.set(h, propHint);
      }
    }
  };

  for (const name of Object.keys(baseDefinitions).sort()) walkCount(baseDefinitions[name], name, true);
  walkCount(errorEnvelope, 'errorEnvelope', true);
  for (const method of methods) {
    const baseHint = method.split('.').at(-1);
    walkCount(opPayloads[method].inputSchema, baseHint + 'Input', false);
    walkCount(opPayloads[method].outputSchema, baseHint + 'Output', false);
  }

  // Pass 2: fixed-point DAG reference count so extracted defs are always used >= 2 times.
  let hoisted = new Set([...rawCounts.entries()].filter(([h, c]) => c >= 2 || (existingNameByHash.has(h) && c >= 1)).map(([h]) => h));
  while (true) {
    const dagRefs = new Map();
    const expanded = new Set();
    const countDag = (node, skipHash = null) => {
      if (Array.isArray(node)) { node.forEach(item => countDag(item)); return; }
      if (!node || typeof node !== 'object') return;
      if (isStandaloneSchema(node)) {
        const h = nodeHash(node);
        if (h && h !== skipHash && hoisted.has(h)) {
          dagRefs.set(h, (dagRefs.get(h) ?? 0) + 1);
          if (!expanded.has(h)) {
            expanded.add(h);
            countDag(nodeByHash.get(h), h);
          }
          return;
        }
      }
      for (const [k, v] of Object.entries(node)) {
        if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
          for (const pv of Object.values(v)) countDag(pv);
        } else countDag(v);
      }
    };
    for (const name of Object.keys(baseDefinitions).sort()) {
      const rootHash = nodeHash(baseDefinitions[name]);
      countDag(baseDefinitions[name], rootHash);
    }
    countDag(errorEnvelope, nodeHash(errorEnvelope));
    for (const method of methods) {
      countDag(opPayloads[method].inputSchema);
      countDag(opPayloads[method].outputSchema);
    }
    const next = new Set([...hoisted].filter(h => (dagRefs.get(h) ?? 0) >= 2 || (existingNameByHash.has(h) && (dagRefs.get(h) ?? 0) >= 1)));
    if (next.size === hoisted.size) break;
    hoisted = next;
  }

  // Allocate stable definition names: existing semantic names first, else `<hint>_<sha8>`.
  const nameByHash = new Map();
  for (const h of [...hoisted].sort()) {
    if (existingNameByHash.has(h)) {
      nameByHash.set(h, existingNameByHash.get(h));
      continue;
    }
    const base = `${cleanHint(hintByHash.get(h))}_${h.slice(0, 8)}`;
    let name = base, n = 2;
    while (usedNames.has(name)) name = `${base}_${n++}`;
    usedNames.add(name);
    nameByHash.set(h, name);
  }

  const rewrite = (node, refPrefix, skipHash = null) => {
    if (Array.isArray(node)) return node.map(item => rewrite(item, refPrefix));
    if (!node || typeof node !== 'object') return node;
    if (isStandaloneSchema(node)) {
      const h = nodeHash(node);
      if (h && h !== skipHash && nameByHash.has(h)) return { $ref: `${refPrefix}${nameByHash.get(h)}` };
    }
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
        const props = {};
        for (const [pk, pv] of Object.entries(v)) props[pk] = rewrite(pv, refPrefix);
        out[k] = props;
      } else out[k] = rewrite(v, refPrefix);
    }
    return out;
  };

  const mergedDefinitions = {};
  for (const name of Object.keys(baseDefinitions).sort()) {
    const def = baseDefinitions[name];
    mergedDefinitions[name] = rewrite(def, `${SHARED_ID}#/definitions/`, nodeHash(def));
  }
  for (const h of [...hoisted].sort()) {
    const name = nameByHash.get(h);
    if (!Object.hasOwn(mergedDefinitions, name)) {
      mergedDefinitions[name] = rewrite(nodeByHash.get(h), `${SHARED_ID}#/definitions/`, h);
    }
  }
  const sortedDefinitions = Object.fromEntries(Object.keys(mergedDefinitions).sort().map(k => [k, mergedDefinitions[k]]));

  const sharedDoc = {
    $id: SHARED_ID,
    ...rawShared,
    definitions: sortedDefinitions,
    errorEnvelope: rewrite(errorEnvelope, `${SHARED_ID}#/definitions/`, nodeHash(errorEnvelope)),
  };

  const index = {
    format: 'rho.protocol-index/1',
    apiVersion: protocol.apiVersion,
    schemaVersion: protocol.schemaVersion,
    shared: { $id: SHARED_ID, ...put('operations/shared.json', sharedDoc) },
    operations: {},
  };
  for (const method of methods) {
    index.operations[method] = {
      summary: descriptions[method] ?? method,
      ...put('operations/' + method + '.json', {
        method,
        inputSchema: rewrite(opPayloads[method].inputSchema, `${SHARED_ID}#/definitions/`),
        outputSchema: rewrite(opPayloads[method].outputSchema, `${SHARED_ID}#/definitions/`),
        description: descriptions[method] ?? null,
      })
    };
  }
  files.set('index.json', JSON.stringify(index, null, 2) + '\n');
  return files;
}

// Auxiliary definitions and the index have their own integrity checks.
export function publishedMethods(files) {
  const index = JSON.parse(files.get('index.json'));
  const methods = Object.keys(index.operations);
  for (const method of methods) {
    const entry = index.operations[method];
    if (entry.path !== 'operations/' + method + '.json' || !files.has(entry.path)) throw new Error('Missing definition for ' + method);
  }
  return methods;
}
