import { readFile, writeFile, mkdir, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Rho describes selected component contracts even when the component package is
// absent, so it has to keep a copy of them. A hand-maintained copy drifts: the
// earlier copies already differed from their owners in ways nobody chose. This
// script derives the copy from each owner's *pure* contract entry, records the
// package/version/entry digest it came from, and writes one generated module.
//
// Nothing here imports a component implementation: the entries below are the
// owners' schema modules. The generated snapshot is what the service reads at
// runtime, so an absent package is still describable without being installed,
// activated or imported.
const root = new URL('../../', import.meta.url);
const output = new URL('src/contracts/owners.generated.ts', root);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// Every owner contributes the same three things: the identity of the entry it was
// read from, the exported schemas Rho consumes, and the operations it declares.
const owners = [
  { id: 'documents', package: '@rho-workspace/plugin-documents', entry: './operations', take: ['operationContracts', 'documentSchema', 'documentSummarySchema', 'receiptSchema', 'pendingSaveSchema', 'historyEntrySchema'] },
  { id: 'files', package: '@rho-workspace/plugin-files', entry: './operations', take: ['operationContracts'] },
  { id: 'r', package: '@rho-workspace/plugin-r', entry: './operations', take: ['operationContracts'] },
  { id: 'requirements', package: '@rho-workspace/plugin-requirements', entry: './operations', take: ['operationContracts'] },
  { id: 'tables', package: '@rho-workspace/plugin-tables', entry: './operations', take: ['operationContracts'] },
  { id: 'media', package: '@rho-workspace/plugin-media', entry: './operations', take: ['operationContracts'] },
  { id: 'charts', package: '@rho-workspace/plugin-charts', entry: './operations', take: ['operationContracts'] },
  { id: 'agent', package: '@rho-workspace/plugin-agent', entry: './operations', take: ['operationContracts'] },
  { id: 'agent-feedback', package: '@rho-workspace/plugin-agent', entry: './feedback-contract', take: ['feedbackSchemas'] },
  { id: 'agent-native', package: '@rho-workspace/plugin-agent', entry: './contract', take: ['nativeSchemas'] },
  { id: 'agent-session', package: '@rho-workspace/plugin-agent', entry: './session-contract', take: ['sessionObservationSchema', 'configOptionSchema'] },
  { id: 'annotations', package: '@rho-workspace/plugin-annotations', entry: './contract', take: ['inputs', 'outputs'] },
  { id: 'console', package: '@rho-workspace/plugin-console', entry: './operations', take: ['operationContracts'] },
  { id: 'kernel', package: '@rho-workspace/plugin-kernel', entry: './operations', take: ['operationContracts'] },
  { id: 'figures', package: '@rho-workspace/plugin-figures', entry: './operations', take: ['operationContracts'] },
  { id: 'skills', package: '@rho-workspace/plugin-skills', entry: './operations', take: ['operationContracts'] },
  { id: 'entry-files', package: '@rho-workspace/plugin-files', entry: './contract', take: ['declarationSchema'] },
  { id: 'entry-tables', package: '@rho-workspace/plugin-tables', entry: './contract', take: ['declarationSchema', 'columnSchema', 'tableFormatSchema'] },
  { id: 'entry-media', package: '@rho-workspace/plugin-media', entry: './contract', take: ['declarationSchema', 'mimeTypeSchema'] },
  { id: 'entry-r', package: '@rho-workspace/plugin-r', entry: './contract', take: ['declarationSchema', 'scriptSchema'] },
  { id: 'entry-requirements', package: '@rho-workspace/plugin-requirements', entry: './contract', take: ['requirementSchema', 'requirementsSchema'] }
];

// `r.execute` composes the owner declarations into one input. The composition is
// Rho's application decision, but every part and the function itself are the
// owners'; the snapshot records the exact inputs so a changed composition is a
// visible diff rather than a silent second definition.
async function composeExecutionInput(selected) {
  const { createExecutionInputSchema } = await import('@rho-workspace/plugin-r/contract');
  const declarations = { oneOf: [selected['entry-files'].declarationSchema, selected['entry-tables'].declarationSchema, selected['entry-media'].declarationSchema, selected['entry-r'].declarationSchema] };
  const requirements = selected['entry-requirements'].requirementsSchema;
  return { schema: createExecutionInputSchema(declarations, requirements), by: '@rho-workspace/plugin-r/contract#createExecutionInputSchema', declarationsDigest: sha(JSON.stringify(declarations)), requirementsDigest: sha(JSON.stringify(requirements)) };
}

const sortKeys = value => Array.isArray(value) ? value.map(sortKeys) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, sortKeys(value[k])])) : value;

// Hoist repeated canonical schema subtrees into local JS constants so the emitted
// TypeScript module and compiled JS bundle share object references instead of
// serializing identical schemas by value across operations. The exported runtime
// object stays deeply equal to the un-hoisted snapshot.
function emitSharedSelected(selected) {
  const minBytes = 120;
  const maxInline = 100;
  const hashCache = new WeakMap();
  const canonByHash = new Map();
  const valueByHash = new Map();
  const rawCounts = new Map();

  const nodeHash = value => {
    if (!value || typeof value !== 'object') return null;
    if (hashCache.has(value)) return hashCache.get(value);
    const canon = JSON.stringify(value);
    if (canon.length < minBytes) { hashCache.set(value, null); return null; }
    const full = sha(canon);
    let len = 10;
    let id = full.slice(0, len);
    while (canonByHash.has(id) && canonByHash.get(id) !== canon) { len += 2; id = full.slice(0, len); }
    canonByHash.set(id, canon);
    if (!valueByHash.has(id)) valueByHash.set(id, value);
    hashCache.set(value, id);
    return id;
  };

  const walkCount = value => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) for (const item of value) walkCount(item);
    else for (const item of Object.values(value)) walkCount(item);
    const id = nodeHash(value);
    if (id) rawCounts.set(id, (rawCounts.get(id) ?? 0) + 1);
  };
  for (const exports of Object.values(selected)) {
    for (const value of Object.values(exports)) walkCount(value);
  }

  // Prune candidates that are only referenced once after their enclosing subtree is hoisted.
  let hoisted = new Set([...rawCounts.entries()].filter(([, c]) => c >= 2).map(([id]) => id));
  while (true) {
    const dagRefs = new Map();
    const expanded = new Set();
    const countDag = (value, skipId = null) => {
      if (!value || typeof value !== 'object') return;
      const id = nodeHash(value);
      if (id && id !== skipId && hoisted.has(id)) {
        dagRefs.set(id, (dagRefs.get(id) ?? 0) + 1);
        if (!expanded.has(id)) {
          expanded.add(id);
          countDag(valueByHash.get(id), id);
        }
        return;
      }
      if (Array.isArray(value)) for (const item of value) countDag(item);
      else for (const item of Object.values(value)) countDag(item);
    };
    for (const exports of Object.values(selected)) {
      for (const value of Object.values(exports)) countDag(value);
    }
    const next = new Set([...hoisted].filter(id => (dagRefs.get(id) ?? 0) >= 2));
    if (next.size === hoisted.size) break;
    hoisted = next;
  }

  // Emit hoisted definitions in deterministic topological order (dependencies first).
  const ordered = [];
  const emitted = new Set();
  const visitDeps = (value, skipId = null) => {
    if (!value || typeof value !== 'object') return;
    const id = nodeHash(value);
    if (id && id !== skipId && hoisted.has(id)) {
      if (!emitted.has(id)) {
        emitted.add(id);
        visitDeps(valueByHash.get(id), id);
        ordered.push(id);
      }
      return;
    }
    if (Array.isArray(value)) for (const item of value) visitDeps(item);
    else for (const item of Object.values(value)) visitDeps(item);
  };
  for (const id of [...hoisted].sort()) {
    if (!emitted.has(id)) {
      emitted.add(id);
      visitDeps(valueByHash.get(id), id);
      ordered.push(id);
    }
  }

  const formatInline = (value, skipId = null) => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    const id = nodeHash(value);
    if (id && id !== skipId && hoisted.has(id)) return `_s_${id}`;
    if (Array.isArray(value)) {
      const parts = [];
      let total = 2;
      for (const item of value) {
        const s = formatInline(item);
        if (s === null) return null;
        parts.push(s);
        total += s.length + 2;
        if (total > maxInline) return null;
      }
      return '[' + parts.join(', ') + ']';
    }
    const entries = Object.entries(value);
    if (!entries.length) return '{}';
    const parts = [];
    let total = 4;
    for (const [k, v] of entries) {
      const s = formatInline(v);
      if (s === null) return null;
      const piece = `${JSON.stringify(k)}: ${s}`;
      parts.push(piece);
      total += piece.length + 2;
      if (total > maxInline) return null;
    }
    return '{ ' + parts.join(', ') + ' }';
  };

  const formatLiteral = (value, indent = 0, skipId = null, allowHoist = true) => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (allowHoist) {
      const id = nodeHash(value);
      if (id && id !== skipId && hoisted.has(id)) return `_s_${id}`;
      const inline = formatInline(value, skipId);
      if (inline !== null) return inline;
    }
    const pad = ' '.repeat(indent), inner = ' '.repeat(indent + 2);
    if (Array.isArray(value)) {
      if (!value.length) return '[]';
      return '[\n' + value.map(item => inner + formatLiteral(item, indent + 2)).join(',\n') + '\n' + pad + ']';
    }
    const entries = Object.entries(value);
    if (!entries.length) return '{}';
    return '{\n' + entries.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${formatLiteral(v, indent + 2)}`).join(',\n') + '\n' + pad + '}';
  };

  const decls = ordered.map(id => `const _s_${id}: unknown = ${formatLiteral(valueByHash.get(id), 0, id, true)};`).join('\n');
  const selectedBody = '{\n' + Object.entries(selected).map(([ownerId, exports]) => {
    const inner = Object.entries(exports).map(([name, value]) => `      ${JSON.stringify(name)}: ${formatLiteral(value, 6)}`).join(',\n');
    return `    ${JSON.stringify(ownerId)}: {\n${inner}\n    }`;
  }).join(',\n') + '\n  }';
  return { decls, selectedBody, hoistedCount: ordered.length };
}

async function build() {
  const selected = {}, provenance = {};
  for (const owner of owners) {
    const specifier = owner.package + ('./' === owner.entry ? '' : '/' + owner.entry.slice(2));
    const resolved = fileURLToPath(import.meta.resolve(specifier));
    const bytes = await readFile(resolved);
    const packageRoot=await realpath(new URL('node_modules/'+owner.package+'/',root));
    const relativeEntry=path.relative(packageRoot,resolved);
    if(path.isAbsolute(relativeEntry)||relativeEntry.startsWith('..'))throw new Error('Owner entry is outside its selected package.');
    const pkg = JSON.parse(await readFile(fileURLToPath(new URL('node_modules/' + owner.package + '/package.json', root)), 'utf8'));
    const module = await import(specifier);
    const missing = owner.take.filter(name => !(name in module));
    if (missing.length) throw new Error(`${owner.package}${owner.entry} does not export ${missing.join(', ')}`);
    const exports = Object.fromEntries(owner.take.map(name => [name, sortKeys(module[name])]));
    selected[owner.id] = exports;
    provenance[owner.id] = { package: owner.package, packageVersion: pkg.version, entry: owner.entry, entryPath: owner.package+'/'+relativeEntry.split(path.sep).join('/'), entrySha256: sha(bytes), exports: Object.fromEntries(owner.take.map(name => [name, sha(JSON.stringify(exports[name]))])) };
  }
  const execution = await composeExecutionInput(selected);
  selected.execution = { input: sortKeys(execution.schema) };
  provenance.execution = { by: execution.by, entry: './contract', package: '@rho-workspace/plugin-r', packageVersion: provenance['entry-r'].packageVersion, declarationsDigest: execution.declarationsDigest, requirementsDigest: execution.requirementsDigest, exports: { input: sha(JSON.stringify(selected.execution.input)) } };
  const banner = `// Generated by scripts/build/contract-owners.mjs from the selected owner contract entries.
// Do not edit: run \`npm run build:contracts\` (or \`npm run check:contracts\` to verify).
// The snapshot records each source package, version and entry digest, so an absent
// owner is still describable without importing or activating its implementation.
//
// The payload is opaque JSON Schema data; the typed public boundary is derived from
// the assembled protocol in src/contracts/contract.generated.ts, not inferred from this file.
export interface OwnerContractProvenance {
  readonly package?: string; readonly packageVersion?: string; readonly entry?: string;
  readonly entryPath?: string; readonly entrySha256?: string;
  readonly by?: string; readonly declarationsDigest?: string; readonly requirementsDigest?: string;
  readonly exports: Readonly<Record<string, string>>;
}
export interface OwnerContractSnapshot {
  readonly format: 'rho.owner-contracts/1';
  readonly selected: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly provenance: Readonly<Record<string, OwnerContractProvenance>>;
}
`;
  const { decls, selectedBody } = emitSharedSelected(selected);
  const provenanceBody = JSON.stringify(provenance, null, 2).replace(/\n/g, '\n  ');
  const body = `${decls ? decls + '\n' : ''}export const ownerContracts: OwnerContractSnapshot = {\n  "format": "rho.owner-contracts/1",\n  "selected": ${selectedBody},\n  "provenance": ${provenanceBody}\n};\n`;
  return { text: banner + body, count: Object.keys(selected).length };
}

const { text, count } = await build();
if (process.argv.includes('--check')) {
  const current = await readFile(output, 'utf8').catch(() => '');
  if (current !== text) {
    console.error('src/contracts/owners.generated.ts is out of date with the selected owner contracts. Run: npm run build:contracts');
    process.exitCode = 1;
  } else console.log('Owner contract snapshot is current.');
} else {
  await mkdir(new URL('src/contracts/', root), { recursive: true });
  await writeFile(output, text);
  console.log('Owner contract snapshot: ' + count + ' entries, ' + text.length + ' bytes');
}
