import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { Ajv } from 'ajv';
import { protocol, operations, responses, errorEnvelope, responseEnvelope } from '../dist/protocol.js';
import { baseProtocol } from '../dist/protocol-base.js';
import { handlers } from '../dist/operations/handlers.js';
import { operationRules } from '../dist/operations/definitions.js';
import { publishedMethods, protocolArtifacts } from '../scripts/build/protocol-artifact.mjs';
test('the published artifact is exactly the one served contract, regenerated from source', async () => {
  // The artifact is derived, so the on-disk bytes are checked against its generator
  // instead of being kept as a second hand-maintained copy.
  for (const [name, content] of protocolArtifacts(protocol)) assert.equal(await fs.readFile(new URL('../protocol/' + name, import.meta.url), 'utf8'), content, name);
  const published = JSON.parse(await fs.readFile(new URL('../protocol/index.json', import.meta.url), 'utf8'));
  assert.deepEqual(publishedMethods(protocolArtifacts(protocol)), Object.keys(operations).sort());
  assert.equal(published.format, 'rho.protocol-index/1');
  assert.equal(published.apiVersion, protocol.apiVersion);
  assert.deepEqual(Object.keys(operations).sort(), Object.keys(responses).sort());
  // Exactly one contract is published: a baseline second dialect would reappear as
  // another artifact root or its own version constant.
  const roots = (await fs.readdir(new URL('../protocol/', import.meta.url))).filter(name => name.endsWith('.json'));
  assert.deepEqual(roots, ['index.json']);
  assert.equal(baseProtocol.apiVersion, undefined);
  assert.equal(baseProtocol.transport, undefined);
  assert.equal('errorEnvelope' in baseProtocol, false);
});

test('every published disk operation compiles standalone with Ajv once shared.json is added', async () => {
  const index = JSON.parse(await fs.readFile(new URL('../protocol/index.json', import.meta.url), 'utf8'));
  const shared = JSON.parse(await fs.readFile(new URL('../protocol/' + index.shared.path, import.meta.url), 'utf8'));
  assert.equal(shared.$id, 'shared.json');
  const ajv = new Ajv({ strict: false, allowUnionTypes: true, allErrors: true });
  ajv.addFormat('date-time', true);
  ajv.addSchema(shared);
  for (const [method, entry] of Object.entries(index.operations)) {
    const doc = JSON.parse(await fs.readFile(new URL('../protocol/' + entry.path, import.meta.url), 'utf8'));
    assert.equal(doc.method, method);
    assert.equal(typeof ajv.compile(doc.inputSchema), 'function', method + ' inputSchema');
    assert.equal(typeof ajv.compile(doc.outputSchema), 'function', method + ' outputSchema');
  }
  const fixtures = JSON.parse(await fs.readFile(new URL('../protocol/fixtures/states.json', import.meta.url), 'utf8'));
  for (const fixture of fixtures.cases) {
    if (!fixture.envelope.ok) {
      assert.ok(ajv.validate(shared.errorEnvelope, fixture.envelope), fixture.state);
      continue;
    }
    const opDoc = JSON.parse(await fs.readFile(new URL('../protocol/' + index.operations[fixture.operation].path, import.meta.url), 'utf8'));
    const envelopeSchema = { type: 'object', additionalProperties: false, required: ['apiVersion', 'ok', 'value'], properties: { apiVersion: { const: '2.0' }, ok: { const: true }, value: opDoc.outputSchema } };
    assert.ok(ajv.validate(envelopeSchema, fixture.envelope), fixture.state + ': ' + JSON.stringify(ajv.errors));
  }
});

test('generated contract artifacts remain deduplicated within size budgets', async () => {
  const ownersDist = (await fs.stat(new URL('../dist/contracts/owners.generated.js', import.meta.url))).size;
  assert.ok(ownersDist <= 600 * 1024, `dist/contracts/owners.generated.js exceeded 600 KiB (${ownersDist} bytes)`);
  const contractTypes = (await fs.stat(new URL('../src/contracts/contract.generated.ts', import.meta.url))).size;
  assert.ok(contractTypes <= 400 * 1024, `src/contracts/contract.generated.ts exceeded 400 KiB (${contractTypes} bytes)`);
  const opsDir = new URL('../protocol/operations/', import.meta.url);
  let opsBytes = 0;
  for (const name of await fs.readdir(opsDir)) {
    if (name.endsWith('.json')) opsBytes += (await fs.stat(new URL(name, opsDir))).size;
  }
  assert.ok(opsBytes <= 1200 * 1024, `protocol/operations/*.json exceeded 1200 KiB (${opsBytes} bytes)`);
});
test('inert response states conform to the served contract and retain real failure/unknown facts', async () => {
  const fixtures = JSON.parse(await fs.readFile(new URL('../protocol/fixtures/states.json', import.meta.url), 'utf8'));
  assert.equal(fixtures.apiVersion, '2.0'); assert.equal(fixtures.readOnly, true); assert.equal(fixtures.replay, 'forbidden');
  const ajv = new Ajv({ strict: false, allowUnionTypes: true, allErrors: true });
  for (const fixture of fixtures.cases) {
    const valid = ajv.compile(fixture.envelope.ok ? responseEnvelope(fixture.operation) : errorEnvelope);
    assert.ok(valid(fixture.envelope), fixture.state + ': ' + JSON.stringify(valid.errors));
  }
  assert.equal(new Set(fixtures.cases.map(c => c.state)).size, 11);
  assert.equal(fixtures.cases.find(c => c.state === 'partial').envelope.value.resources[0].coverage.observedRows, 4);
  assert.equal(fixtures.cases.find(c => c.state === 'unknown').envelope.value.execution, 'unknown');
  assert.equal(fixtures.cases.find(c => c.state === 'failed').envelope.value.execution, 'failed');
  // Retained evidence is re-read through the current contract rather than kept as
  // a second frozen dialect.
  const retained = fixtures.cases.find(c => c.state === 'partial-retained').envelope.value.resources[0];
  assert.equal(retained.coverage.observedRows, 16139);
  assert.equal(retained.availability, 'partial');
  assert.equal(fixtures.cases.find(c => c.state === 'unknown').envelope.value.domain.state, 'unchecked');
});

test('the index counts only methods, while verification catches missing, stale and leftover files', async t => {
  const { spawnSync } = await import('node:child_process');
  const { tmpdir } = await import('node:os');
  const { pathToFileURL } = await import('node:url');
  const path = await import('node:path');
  const root = pathToFileURL(await fs.mkdtemp(path.join(tmpdir(), 'rho-contract-')) + path.sep);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const dir of ['scripts/build/', 'dist/']) await fs.mkdir(new URL(dir, root), { recursive: true });
  // The temporary dist/protocol.js is ESM even if an ancestor of TEMP declares CommonJS.
  await fs.writeFile(new URL('package.json', root), JSON.stringify({ type: 'module' }));
  for (const name of ['protocol.mjs', 'protocol-artifact.mjs']) {
    await fs.copyFile(new URL('../scripts/build/' + name, import.meta.url), new URL('scripts/build/' + name, root));
  }
  const set = (names, marker = 1) => {
    const ops = Object.fromEntries(names.map(id => [id, { type: 'object' }]));
    const fixture = { operations: ops, responses: ops, descriptions: {}, definitions: {}, errorEnvelope: {}, marker };
    return fs.writeFile(new URL('dist/protocol.js', root), 'export const protocol = ' + JSON.stringify(fixture));
  };
  const run = (...args) => {
    const result = spawnSync(process.execPath, ['scripts/build/protocol.mjs', ...args], { cwd: root, encoding: 'utf8' });
    return { status: result.status, output: result.stdout + result.stderr };
  };
  for (const methods of [['a', 'b'], ['a', 'b', 'c'], ['a']]) {
    await set(methods);
    const built = run(), checked = run('--check');
    for (const result of [built, checked]) {
      assert.equal(result.status, 0, result.output);
      assert.match(result.output, new RegExp(methods.length + ' operations'));
    }
  }
  await set(['a'], 2);
  const shared = run('--check');
  assert.equal(shared.status, 1);
  assert.match(shared.output, /shared.json is out of date/);
  assert.equal(run().status, 0);
  await fs.rename(new URL('protocol/operations/a.json', root), new URL('protocol/operations/leftover.json', root));
  const invalid = run('--check');
  assert.equal(invalid.status, 1);
  assert.match(invalid.output, /a.json is missing/);
  assert.match(invalid.output, /leftover.json is not part/);
});

test('the journal publishes every literal event name used by its producers', async () => {
  const routeFiles = [];
  for (const dir of ['routes', 'operations/handlers', 'storage']) {
    for (const name of await fs.readdir(new URL('../src/' + dir + '/', import.meta.url))) {
      if (name.endsWith('.ts')) routeFiles.push(dir + '/' + name);
    }
  }
  const emitted = new Set();
  for (const file of ['server.ts', 'runtime-hosts.ts', 'requests.ts', 'artifact-audit.ts', ...routeFiles]) {
    const source = await fs.readFile(new URL('../src/' + file, import.meta.url), 'utf8');
    // Requests can persist the event with the operation. Other writers
    // supply the literal directly in the list of pending invalidations.
    for (const match of source.matchAll(/\bemit\(\s*(?:\w+,\s*)?['"]([\w.-]+)['"]/g)) emitted.add(match[1]);
    if (file === 'requests.ts' || file === 'artifact-audit.ts') {
      for (const match of source.matchAll(/\b(?:this\.records|layout\.operations!)\.save\(\s*\w+\s*,\s*['"]([\w.-]+)['"]/g)) emitted.add(match[1]);
    }
    if (file.startsWith('storage/')) {
      for (const match of source.matchAll(/\bevents(?::\s*\[|\.push\()\s*\{\s*type:\s*['"]([\w.-]+)['"]/g)) emitted.add(match[1]);
    }
  }
  for (const event of ['operation.accepted', 'operation.delivery', 'operation.cancel-requested', 'operation.observed', 'activity.changed',
    'conversation.changed', 'workspace.restored']) assert.ok(emitted.has(event), event);
  assert.ok(emitted.has('operation.observed') && emitted.has('figure.changed') && emitted.has('document.changed'));
  assert.deepEqual([...emitted].filter(type => !protocol.eventTypes.includes(type)), []);
});

test('each handler declares its own direct notifications and every public event has a producer', () => {
  const rules = Object.values(operationRules);
  const declared = new Set(rules.flatMap(rule => rule.events));
  assert.deepEqual(protocol.eventTypes.filter(type => !declared.has(type)), []);
  for (const [name, handler] of Object.entries(handlers)) {
    // Some handlers serve a family of methods. Their individual branches
    // and events from downstream owners are exercised at the API boundary.
    const events = new Set(rules.filter(rule => rule.handler === name).flatMap(rule => rule.events));
    for (const [, type] of handler.toString().matchAll(/\bemit\(\s*\w+,\s*['"]([\w.-]+)['"]/g))
      assert.ok(events.has(type), name + ' emitted undeclared ' + type);
  }
});
