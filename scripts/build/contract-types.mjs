import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { compile } from 'json-schema-to-typescript';

// The public method map is derived from the served contract, not restated. Each
// operation's input and output are compiled from the same JSON Schema the service
// validates with, so a client that names a method, a field or a return type the
// contract does not accept fails to compile instead of failing at runtime.
//
// Ajv remains the runtime authority; these types describe exactly the schemas it
// compiles (`protocol/operations/<method>.json` with `protocol/operations/shared.json`).
const root = new URL('../../', import.meta.url);
const index = JSON.parse(await readFile(new URL('protocol/index.json', root), 'utf8'));
const shared = JSON.parse(await readFile(new URL('protocol/' + index.shared.path, root), 'utf8'));

const pascal = method => method.split('.').map(part => part.replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1)).join('')).join('');
const sha10 = text => createHash('sha256').update(text).digest('hex').slice(0, 10);

// A schema that allows any additional field says "this payload is open". That is a
// runtime fact and Ajv enforces it; expressing it as a `[k: string]: unknown` index
// signature would also reject every ordinary application object, so the generated
// type lists the declared fields instead. Typed maps (`additionalProperties` with a
// schema, such as a vocabulary) keep their index signature: those are real maps.
const declaredFieldsOnly = value => {
  if (Array.isArray(value)) return value.map(declaredFieldsOnly);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, inner] of Object.entries(value)) {
    // A payload with declared fields keeps those fields; an open bag with none stays a
    // map of unknown values, which is what a caller actually needs to index.
    if (key === 'additionalProperties' && inner === true && value.properties && Object.keys(value.properties).length > 0) continue;
    out[key] = declaredFieldsOnly(inner);
  }
  return out;
};

const isStandaloneSchema = node =>
  node && typeof node === 'object' && !Array.isArray(node) && !('$ref' in node) && !('const' in node) &&
  ('type' in node || 'oneOf' in node || 'anyOf' in node || 'enum' in node);

// Collect every operation's input/output plus shared error/event into one root schema
// with deduplicated `definitions` so `json-schema-to-typescript` emits each shared
// domain type once in a single compilation pass.
const roots = {
  RhoOperationError: declaredFieldsOnly(shared.definitions.error),
  RhoEvent: declaredFieldsOnly({ type: 'object', additionalProperties: true, properties: shared.definitions.event.properties, required: shared.definitions.event.required }),
};
const entries = [];
const names = new Set(Object.keys(roots));
const methods = Object.keys(index.operations).sort();
for (const method of methods) {
  const file = JSON.parse(await readFile(new URL('protocol/' + index.operations[method].path, root), 'utf8'));
  if (!file.inputSchema) throw new Error('Missing inputSchema for ' + method);
  if (!file.outputSchema) throw new Error('Missing outputSchema for ' + method);
  const inputName = pascal(method) + 'Input', outputName = pascal(method) + 'Output';
  for (const name of [inputName, outputName]) {
    if (names.has(name)) throw new Error('Duplicate generated type name: ' + name);
    names.add(name);
  }
  roots[inputName] = declaredFieldsOnly(file.inputSchema);
  roots[outputName] = declaredFieldsOnly(file.outputSchema);
  entries.push(`  ${JSON.stringify(method)}: { input: ${inputName}; output: ${outputName} };`);
}

// Rewrite external `shared.json#/definitions/<Name>` references (when present) into
// local `#/definitions/<SharedTypeName>` references and bring referenced shared
// definitions into the single root definitions map.
const sharedDefNames = new Map();
const allocateSharedName = raw => {
  const stripped = String(raw || 'Shared').replace(/_[a-f0-9]{8,16}$/i, '');
  const clean = pascal(stripped).replace(/^[^A-Za-z_]/, '_$&').replace(/(\d)([a-z])/g, (_, d, c) => d + c.toUpperCase()) || 'Shared';
  const base = clean.startsWith('RhoShared') ? clean : 'RhoShared' + clean;
  let candidate = base, n = 2;
  while (names.has(candidate)) candidate = base + (n++);
  names.add(candidate);
  return candidate;
};

const sharedDefs = {};
const registerSharedDef = refName => {
  if (sharedDefNames.has(refName)) return sharedDefNames.get(refName);
  const raw = shared.definitions?.[refName];
  if (!raw) throw new Error('Unknown shared schema definition: ' + refName);
  const tsName = allocateSharedName(refName);
  sharedDefNames.set(refName, tsName);
  sharedDefs[tsName] = localizeRefs(declaredFieldsOnly(raw));
  return tsName;
};

function localizeRefs(node) {
  if (Array.isArray(node)) return node.map(localizeRefs);
  if (!node || typeof node !== 'object') return node;
  if (typeof node.$ref === 'string') {
    const match = /^(?:shared\.json)?#\/definitions\/([^/]+)$/.exec(node.$ref);
    if (match) return { $ref: '#/definitions/' + registerSharedDef(match[1]) };
  }
  const out = {};
  for (const [k, v] of Object.entries(node)) out[k] = localizeRefs(v);
  return out;
}

for (const name of Object.keys(roots)) roots[name] = localizeRefs(roots[name]);

// Deduplicate any remaining repeated inline sub-schemas (>= 120 bytes, >= 2 DAG uses).
const minBytes = 120;
const rawCounts = new Map();
const nodeByHash = new Map();
const canonByHash = new Map();
const hintByHash = new Map();
const hashOf = node => {
  const canon = JSON.stringify(node);
  if (canon.length < minBytes) return null;
  let id = sha10(canon);
  if (canonByHash.has(id) && canonByHash.get(id) !== canon) id = createHash('sha256').update(canon).digest('hex').slice(0, 16);
  canonByHash.set(id, canon);
  if (!nodeByHash.has(id)) nodeByHash.set(id, node);
  return id;
};

const walkSchema = (node, propHint, isRoot = false) => {
  if (Array.isArray(node)) { node.forEach(item => walkSchema(item, propHint)); return; }
  if (!node || typeof node !== 'object') return;
  for (const [k, v] of Object.entries(node)) {
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [pk, pv] of Object.entries(v)) walkSchema(pv, pk);
    } else if (k === 'items') {
      walkSchema(v, propHint ? propHint.replace(/s$/, '') + 'Item' : 'Item');
    } else {
      walkSchema(v, undefined);
    }
  }
  if (!isRoot && isStandaloneSchema(node)) {
    const id = hashOf(node);
    if (id) {
      rawCounts.set(id, (rawCounts.get(id) ?? 0) + 1);
      if (propHint && !hintByHash.has(id)) hintByHash.set(id, propHint);
    }
  }
};
for (const schema of Object.values(sharedDefs)) walkSchema(schema, undefined, true);
for (const schema of Object.values(roots)) walkSchema(schema, undefined, true);

let hoisted = new Set([...rawCounts.entries()].filter(([, c]) => c >= 2).map(([id]) => id));
while (true) {
  const dagRefs = new Map();
  const expanded = new Set();
  const countDag = (node, skipId = null, isRoot = false) => {
    if (Array.isArray(node)) { node.forEach(item => countDag(item)); return; }
    if (!node || typeof node !== 'object') return;
    if (!isRoot && isStandaloneSchema(node)) {
      const id = hashOf(node);
      if (id && id !== skipId && hoisted.has(id)) {
        dagRefs.set(id, (dagRefs.get(id) ?? 0) + 1);
        if (!expanded.has(id)) { expanded.add(id); countDag(nodeByHash.get(id), id, true); }
        return;
      }
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
        for (const pv of Object.values(v)) countDag(pv);
      } else countDag(v);
    }
  };
  for (const schema of Object.values(sharedDefs)) countDag(schema, null, true);
  for (const schema of Object.values(roots)) countDag(schema, null, true);
  const next = new Set([...hoisted].filter(id => (dagRefs.get(id) ?? 0) >= 2));
  if (next.size === hoisted.size) break;
  hoisted = next;
}

const hoistedNames = new Map();
for (const id of [...hoisted].sort()) hoistedNames.set(id, allocateSharedName(hintByHash.get(id) ?? 'Schema'));

const replaceHoisted = (node, skipId = null, isRoot = false) => {
  if (Array.isArray(node)) return node.map(item => replaceHoisted(item));
  if (!node || typeof node !== 'object') return node;
  if (!isRoot && isStandaloneSchema(node)) {
    const id = hashOf(node);
    if (id && id !== skipId && hoistedNames.has(id)) return { $ref: '#/definitions/' + hoistedNames.get(id) };
  }
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const props = {};
      for (const [pk, pv] of Object.entries(v)) props[pk] = replaceHoisted(pv);
      out[k] = props;
    } else out[k] = replaceHoisted(v);
  }
  return out;
};

const definitions = {};
const rootAliases = [];
for (const [name, schema] of Object.entries(sharedDefs)) definitions[name] = replaceHoisted(schema, null, true);
for (const [id, name] of hoistedNames) definitions[name] = replaceHoisted(nodeByHash.get(id), id, true);
for (const [name, schema] of Object.entries(roots)) {
  if (schema && typeof schema === 'object' && Object.keys(schema).length === 1 && typeof schema.$ref === 'string' && schema.$ref.startsWith('#/definitions/')) {
    rootAliases.push(`export type ${name} = ${schema.$ref.slice('#/definitions/'.length)};`);
  } else {
    definitions[name] = replaceHoisted(schema, null, true);
  }
}

// `ignoreMinAndMaxItems` keeps arrays as arrays: the runtime enforces minItems and
// maxItems, while a generated tuple would make ordinary arrays unassignable for no
// safety gain. Everything else (required, enums, const, additionalProperties,
// oneOf/anyOf, dependencies) keeps its published meaning.
const compiled = await compile({ type: 'object', additionalProperties: false, definitions }, '_RhoContractRoot', {
  bannerComment: '',
  style: { singleQuote: true, semi: true, tabWidth: 2 },
  ignoreMinAndMaxItems: true,
  enableConstEnums: false,
  // Declared fields only. The published schemas allow additive fields in many
  // replies; enforcing that openness at compile time would make every ordinary
  // application object unassignable, so it stays where it belongs: Ajv validates
  // the real schema, including whether additional fields are allowed.
  additionalProperties: false,
  unknownAny: true,
  unreachableDefinitions: true,
  declareExternallyReferenced: true,
  strictIndexSignatures: false,
  format: true,
  cwd: new URL('protocol/', root).pathname
});
const body = compiled.replace(/^export interface _RhoContractRoot \{\}\n+/, '') + (rootAliases.length ? '\n' + rootAliases.join('\n') + '\n' : '');

const header = `// Generated by scripts/build/contract-types.mjs from the served contract in protocol/.
// Do not edit: run \`npm run build:contracts\` (or \`npm run check:contracts\` to verify).
//
// One entry per public operation: the method name, its accepted input, and the
// value an accepted response carries. The service, the Node client and the browser
// client are all written against these types; runtime validation stays with Ajv.
//
// Contract identity: apiVersion ${index.apiVersion}, schemaVersion ${index.schemaVersion}, ${methods.length} operations.
`;

const map = `
/** Every public operation, its accepted input and its response value. */
export interface RhoOperations {
${entries.join('\n')}
}

export type RhoMethod = keyof RhoOperations;
export type RhoInput<M extends RhoMethod> = RhoOperations[M]['input'];
export type RhoOutput<M extends RhoMethod> = RhoOperations[M]['output'];

/** The names a caller may pass to protocol.describe / protocol.validate. */
export const rhoMethods = ${JSON.stringify(methods)} as const satisfies readonly RhoMethod[];
export type RhoInputFor<M extends RhoMethod> = RhoOperations[M]['input'];
`;

const text = header + body + map;
if (process.argv.includes('--check')) {
  const current = await readFile(new URL('src/contracts/contract.generated.ts', root), 'utf8').catch(() => '');
  if (current !== text) {
    console.error('src/contracts/contract.generated.ts is out of date with the served contract. Run: npm run build:contracts');
    process.exitCode = 1;
  } else console.log('Generated contract types are current (' + methods.length + ' operations).');
} else {
  await mkdir(new URL('src/contracts/', root), { recursive: true });
  await writeFile(new URL('src/contracts/contract.generated.ts', root), text);
  console.log('Generated contract types: ' + methods.length + ' operations, ' + text.length + ' bytes');
}
