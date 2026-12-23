import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout } from 'node:timers/promises';
import { canonical, digest } from '@rho-workspace/plugin-contracts';
import { rehearsal } from '../dist/storage/rehearsal.js';
import { createSandbox, upgrade, exportLegacy } from '../dist/storage/preview.js';
import { RhoService } from '../dist/server.js';
import { runtime } from '../dist/runtime.js';
import { readObservation } from '../dist/run-observation.js';
import { runEvidence, scriptThatRan } from '../dist/run-evidence.js';
import { compareRuns } from '../dist/graph/run-comparison.js';
import { executionLimits, executionSupport } from '../dist/graph/execution.js';
import { CheckedClient } from './checked-client.mjs';

const output = { path: 'result.csv', bytes: 1, sha256: digest('1') };
const ref = { id: digest('input'), version: digest('data') };
const source = 'mean(x)', code = '.libPaths(c())\n' + source;
function operation() {
  const core = { caller: 'caller', requestId: 'one' }, args = ['out', 'label', 'data'];
  return {
    action: 'r.execute', core, execution: 'completed', integrity: { state: 'verified' },
    plan: { code, args, source: { sha256: digest(source), inputs: [ref] } },
    request: { input: { args: ['label', { resource: ref }] } },
    native: { request_id: 'one', status: { Finished: { exit: { Code: 0 } } },
      record: { key: { caller_id: core.caller, request_id: 'one' }, script: { sha256: digest(code) },
        request: { executor: 'r', program: '/private/R', program_args: ['--vanilla'], code_sha256: digest(code), args } } },
  };
}
const runtimeInfo = { name: 'R', version: '4.5.2', platform: 'x86_64-w64-mingw32' };
const marker = (changes = {}) => 'RHO_EVIDENCE_V1 ' + JSON.stringify({
  runtime: { ...runtimeInfo, env: 'private' }, inputs: [{ argument: 2, sha256: ref.version }], outputs: [output], ...changes,
}) + '\r\n';
const page = (text = marker()) => ({ stream: 'stdout', offset: 0, lossy: false, more_retained: false, run_terminal: true,
  text, info: { retained_bytes: Buffer.byteLength(text), observed_bytes: Buffer.byteLength(text), eof: true, truncated: false } });
const parse = (p, run = operation()) => runEvidence(run, [output], p, []);

test('Core binds the original request, script body, executor and complete dispatched code', () => {
  const receipt = parse(page('private\n' + marker()));
  assert.equal(receipt.scriptSha256, digest(source));
  assert.equal(receipt.codeSha256, digest(code));
  assert.equal(receipt.inputs[0].argument, 2);
  assert.equal(receipt.report, 'matched');
  assert.deepEqual(receipt.runtime, runtimeInfo);
  assert.doesNotMatch(JSON.stringify(receipt), /private/);
  for (const mutate of [
    r => r.execution = 'failed', r => r.integrity.state = 'declared',
    r => r.native.record.key.caller_id = 'other',
    r => r.native.record.key.request_id = 'other', r => r.native.status.Finished.exit.Code = 1,
    r => r.plan.code += ' ', r => r.plan.source.sha256 = digest('different'),
    r => r.native.record.script.sha256 = digest('other'), r => r.native.record.request.args = ['other'],
    r => r.plan.source.inputs = [],
  ]) {
    const run = operation(); mutate(run);
    assert.equal(parse(page(), run), undefined);
  }
});

test('missing, ambiguous or partial stdout cannot establish runtime or a read', () => {
  for (const p of [null, page('plain text'), page(marker() + marker()), page('RHO_EVIDENCE_V1 {'),
    page(marker({ runtime: { ...runtimeInfo, version: '/data' } })), { ...page(), lossy: true },
    { ...page(), more_retained: true }, { ...page(), run_terminal: false },
    { ...page(), info: { ...page().info, truncated: true } }, { ...page(), offset: 1 }]) {
    const e = parse(p);
    assert.equal(e.report, 'unknown');
    assert.equal(e.runtime, null);
    assert.equal(e.inputs[0].reportedSha256, null);
  }
  const noRead = parse(page(marker({ inputs: [] })));
  assert.equal(noRead.report, 'unknown');
  assert.deepEqual(noRead.runtime, runtimeInfo);
  assert.equal(noRead.inputs[0].reportedSha256, null);
});

test('reported reads and outputs must agree at the declared position, path, size and version', () => {
  const item = { argument: 2, sha256: ref.version };
  for (const inputs of [[item, item], [{ ...item, argument: 1 }], [{ ...item, sha256: digest('wrong') }]])
    assert.equal(parse(page(marker({ inputs }))).report, 'conflict');
  for (const change of [{ bytes: 0 }, { sha256: digest('wrong') }, { path: 'same.csv' }]) {
    const e = parse(page(marker({ outputs: [{ ...output, ...change }] })));
    assert.equal(e.report, 'conflict');
    assert.equal(e.runtime, null);
  }
});

const dependencies = {
  files: [{ path: 'helpers/估计.R', sha256: digest('body') }],
  packages: [{ name: 'rhoEstimate', version: '1.0-1', sha256: digest('fn') }, { name: 'tools', version: '4.5.2' }],
  settings: [{ name: 'RHO_DEMO_DIGITS', sha256: digest('6') }],
};

test('a matched script report keeps bounded dependency facts without log or setting values', () => {
  const data = structuredClone(dependencies);
  data.settings[0].value = 'private';
  data.packages[0].library = '/private/lib';
  data.files[0].text = 'private';
  const receipt = parse(page(marker({ dependencies: data })));
  assert.deepEqual(receipt.dependencies, dependencies);
  assert.doesNotMatch(JSON.stringify(receipt), /private/);
  assert.equal(parse(page()).dependencies, undefined);
  for (const delta of [{ inputs: [] }, { outputs: [] }, { inputs: [{ argument: 2, sha256: digest('other') }] }])
    assert.equal(parse(page(marker({ ...delta, dependencies }))).dependencies, undefined);
  assert.equal(parse({ ...page(marker({ dependencies })), lossy: true }).dependencies, undefined);
});

test('unsafe, ambiguous or oversized dependencies leave independent input and output checks intact', () => {
  const read = delta => parse(page(marker({ dependencies: { ...dependencies, ...delta } })));
  for (const delta of [
    ...['/lib/x.R', 'C:/x.R', '..\\x', '../x', 'a/../x', 'a//x', '.git/HEAD', '.Rho/x', './x', 'a\nx', 'x'.repeat(257)]
      .map(path => ({ files: [{ path, sha256: digest('a') }] })),
    { settings: [{ name: 'a=private', sha256: digest('a') }] }, { files: [null] },
    { settings: [{ name: 'X', value: 'private' }] }, { files: {} },
    { packages: [{ name: 'x', version: '/private' }] }, { packages: [{ name: 'pkg', version: '1.0', sha256: 'bad' }] },
    ...Object.entries(dependencies).map(([key, items]) => ({ [key]: [...items, items[0]] })),
  ]) {
    const e = read(delta);
    assert.equal(e.report, 'matched');
    assert.deepEqual(e.outputs, [output]);
    assert.equal(e.dependencyIssue, 'invalid');
    assert.equal(e.dependencies, undefined);
  }
  const files = Array.from({ length: 32 }, (_, i) => ({ path: 'a' + i, sha256: digest('x') }));
  assert.equal(read({ files, packages: [], settings: [] }).dependencies.files.length, 32);
  assert.equal(read({ files }).dependencyIssue, 'limit');
});

// Real R and Core, no extra packages. A string argument before the input matters.
const script = String.raw`a <- commandArgs(TRUE)
filter <- "observed"
x <- read.csv(a[3])$value
value <- mean(x)
cat("x",file="count.txt",append=TRUE)
f <- file.path(a[1],"result.csv")
write.csv(data.frame(id="row",value=value,filter=filter),f,row.names=FALSE)
item <- sprintf('{"path":"result.csv","sha256":"%s","bytes":%d}', unname(tools::sha256sum(f)),as.integer(file.size(f)))
writeLines(sprintf('{"schemaVersion":1,"complete":true,"artifacts":[%s]}',item),file.path(dirname(a[1]),"inventory.json"))
cat(sprintf('RHO_EVIDENCE_V1 {"runtime":{"name":"R","version":"%s","platform":"%s"},"inputs":[{"argument":2,"sha256":"%s"}],"outputs":[%s]}\n',as.character(getRversion()),R.version$platform,unname(tools::sha256sum(a[3])),item))
`;

async function fixture(t, lab) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-ev-')));
  const stateDir = path.join(root, 'state'), config = { root, stateDir, example: false, ...await runtime() };
  const start = options => (lab ? rehearsal(lab, { ...options, root: lab.root }) : new RhoService(options)).start();
  let service = await start(config);
  t.after(async () => {
    if (service.server.listening) await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true });
    if (lab) await fs.rm(lab.root, { recursive: true, force: true });
  });
  const admin = new CheckedClient({ url: service.url, token: service.adminToken });
  const project = lab ? await admin.call('project.open', { path: lab.root }) : await admin.call('project.create', { name: 'p' });
  const call = (method, input = {}) => admin.call(method, { projectId: project.id, ...input });
  const save = (file, data) => fs.writeFile(path.join(project.root, file), data);
  const read = file => fs.readFile(path.join(project.root, file), 'utf8');
  const original = 'value\n1\n2\n99\n';
  await save('data.csv', original);
  const { id, version } = await call('resource.capture', { path: 'data.csv', expectedDigest: digest(original) });
  async function submit(operationId, code, literal = 'literal', observeDependencies) {
    await save('analysis.R', code);
    const intent = { operationId, action: 'r.execute', actionVersion: '0.2.0', input: {
      script: { kind: 'disk', path: 'analysis.R', digest: digest(code) }, requirements: [],
      args: [literal, { resource: { id, version } }], completion: 'inventory.json',
      ...(observeDependencies ? { observeDependencies } : {}),
      artifacts: [{ path: 'result.csv', kind: 'file', format: { mimeType: 'text/csv' } }],
    } };
    const submitted = await call('action.submit', intent);
    let run;
    for (let i = 0; i < 300; i++) {
      run = await call('action.observe', { operationId });
      // Core reports the exit before the last output handles necessarily close.
      // Observe this same request until its evidence page can be terminal.
      if (run.execution === 'failed' || (run.execution === 'completed' && run.native?.terminal)) break;
      await setTimeout(75);
    }
    assert.equal(run.execution, 'completed');
    assert.equal(run.native?.terminal, true, 'Core still holds the original request');
    assert.equal(run.native.stdout.eof, true, 'Core did not retain a complete stdout stream');
    await call('artifact.check', { operationId });
    const result = await call('action.submit', intent);
    assert.equal(result.core.requestId, submitted.core.requestId);
    assert.equal(result.evidence.report, observeDependencies ? 'unknown' : 'matched');
    assert.equal(result.evidence.scriptSha256, digest(code));
    assert.equal(result.evidence.codeSha256, run.native.record.script.sha256);
    if (observeDependencies) {
      assert.equal(result.evidence.inputs[0].reportedSha256, null);
      assert.ok(result.evidence.observation, 'missing runner observation after stdout closed');
      assert.deepEqual(result.evidence.observation.inputs, [{ argument: 2, sha256: version }]);
    } else {
      assert.equal(result.evidence.inputs[0].reportedSha256, version);
      assert.match(result.evidence.runtime.version, /^\d+\.\d+\.\d+$/);
    }
    return result;
  }
  async function restart() {
    await service.close({ stopSessions: true });
    service = await start({ ...config, coreBinary: '/missing' });
    return service;
  }
  return { project, call, save, read, submit, original, restart };
}

test('a cold handoff follows checked bytes across expression edits, retries, replacements and duplicate outputs',
  { timeout: 90000 }, async t => {
  const { project, call, save, read, submit, original, restart } = await fixture(t);
  const a = await submit('a', script);
  const trimmed = script.replace('mean(x)', 'mean(x,trim=0.34)');
  const b = await submit('b', trimmed);
  assert.notEqual(a.evidence.outputs[0].sha256, b.evidence.outputs[0].sha256);
  const file = b.plan.output + '/result.csv', table = await read(file), inventory = await read(b.plan.completion);
  await save('result.csv', table);
  await save('data.csv', 'value\n20\n');
  await save('analysis.R', script);
  const query = { mode: 'support', path: 'result.csv' };
  const first = (await call('graph.read', query)).execution;
  assert.equal(first.producer, 'unconfirmed');
  assert.equal(first.sha256, digest(table));
  assert.equal(first.matches.length, 1);
  const [match] = first.matches;
  assert.equal(match.scriptSha256, digest(trimmed));
  assert.equal(match.currentScriptSha256, digest(script));
  assert.equal(match.inputs[0].currentSha256, digest('value\n20\n'));
  assert.equal(match.inputs[0].version, digest(original));
  assert.equal(match.report, 'matched');
  assert.equal(match.requestId, b.core.requestId);
  assert.doesNotMatch(JSON.stringify(first), /literal|\.rho|RHO_EVIDENCE|mean\(/);

  // Changing the file and replacing the inventory together used to pass and overwrite the check.
  const op = { operationId: 'b' };
  await save(file, await read(a.plan.output + '/result.csv'));
  await assert.rejects(call('artifact.check', op), e => e.error.kind === 'condition');
  await save(b.plan.completion, await read(a.plan.completion));
  await assert.rejects(call('artifact.check', op), e => e.error.kind === 'condition');
  assert.equal((await call('resource.list', op)).resources[0].version, digest(table));
  assert.deepEqual((await call('action.lookup', op)).evidence, b.evidence);
  const exported = await call('action.export', op);
  assert.equal(exported.files.find(f => f.role === 'output').state, 'changed');
  assert.equal(exported.partial, true);
  await save(file, table);
  await save(b.plan.completion, inventory);
  assert.equal((await call('artifact.check', op)).integrity.state, 'verified');
  assert.deepEqual((await call('action.lookup', op)).evidence, b.evidence);

  await submit('c', trimmed);
  // Explicitly declaring the same formula with the same report cannot replace the
  // original receipt. Duplicate matches must remain separate.
  const second = (await call('graph.read', query)).execution;
  assert.equal(new Set(second.matches.map(m => m.requestId)).size, 2);
  assert.equal(second.comparisons.length, 1);
  assert.equal(second.comparisons[0].coverage, 'unknown');
  const service = await restart();
  const root = path.dirname(project.root);
  const seat = async (role, methods) => {
    const file = path.join(root, role + '.json');
    await service.agentConnection(project.id, role, file, methods);
    const client = await CheckedClient.fromFile(file);
    return input => client.call('graph.read', { projectId: project.id, ...input });
  };
  const review = await seat('audit', ['graph.read', 'action.lookup', 'resource.list']);
  const limited = await seat('notes', ['graph.read']);
  const result = await review(query);
  assert.deepEqual(result.execution.matches.map(m => m.operationId).sort(), ['b', 'c']);
  assert.equal(result.execution.producer, 'unconfirmed');
  assert.equal((await limited(query)).execution, undefined, 'no cross-grant cache leak');
  assert.equal((await review({ ...query, before: b.acceptedAt })).execution, undefined);
  assert.equal((await review({ ...query, path: b.plan.completion })).execution, undefined);
  // Exercise the same operation source as graph.read. A filesystem probe
  // under the format marker can fail before reaching the budget on Unix.
  const records = service.plugins.project(project.root, project.id).metadata('rho');
  const support = limits => executionSupport(project, query.path, new Set(['result.csv', 'data.csv', 'analysis.R']), limits, records);
  const full = await support(executionLimits);
  assert.equal(full.truncated, false);
  assert.deepEqual(full.matches.map(m => m.operationId).sort(), ['b', 'c']);
  for (const limit of ['operations', 'sourceBytes', 'operationBytes', 'matches', 'inputs']) {
    const partial = await support({ ...executionLimits, [limit]: 0 });
    assert.equal(partial.truncated, true, limit);
    if (limit !== 'inputs') assert.deepEqual(partial.matches, []);
    else assert.deepEqual(partial.matches.map(m => m.operationId).sort(), ['b', 'c']);
  }
  await save('result.csv', table + 'changed');
  assert.deepEqual((await review(query)).execution.matches, []);
  assert.equal(await read('count.txt'), 'xxx');
});

test('same request inputs connect a dynamic helper to the prior checked output after restart', { timeout: 90000 }, async t => {
  const { project, save, submit, read, restart } = await fixture(t);
  const code = script.replace('value <- mean(x)', [
    'f0 <- paste0("cal", "c.R")', 'h <- unname(tools::sha256sum(f0))', 'source(f0)', 'value <- estimate(x)',
  ].join('\n')).replace('"outputs":[%s]', '"outputs":[%s],"dependencies":{"files":[{"path":"calc.R","sha256":"%s"}],"packages":[],"settings":[]}')
    .replace('a[3])),item))', 'a[3])),item,h))');
  const old = 'estimate <- function(x) mean(x)\n', current = 'estimate <- function(x) median(x)\n';
  await save('calc.R', old);
  const a = await submit('old', code);
  await submit('different-arguments', code, 'excluded-literal');
  await save('calc.R', current);
  const b = await submit('new', code);
  assert.equal(a.evidence.scriptSha256, b.evidence.scriptSha256);
  assert.notEqual(a.evidence.outputs[0].sha256, b.evidence.outputs[0].sha256);
  await save('result.csv', await read(b.plan.output + '/result.csv'));
  await save('calc.R', old);
  const service = await restart();
  const admin = new CheckedClient({ url: service.url, token: service.adminToken });
  const query = { projectId: project.id, mode: 'support', path: 'result.csv' };
  const graph = (await admin.call('graph.read', query)).execution;
  assert.equal(graph.matches.length, 1);
  assert.deepEqual(graph.matches[0].dependencies.files, [{ path: 'calc.R', sha256: digest(current), currentSha256: digest(old) }]);
  assert.equal(graph.comparisons.length, 1);
  const [pair] = graph.comparisons;
  assert.equal(pair.from.requestId, a.core.requestId);
  assert.equal(pair.to.requestId, b.core.requestId);
  assert.equal(pair.outputChanged, true);
  assert.deepEqual(pair.changes, [{ kind: 'file', name: 'calc.R',
    before: { sha256: digest(old), version: null }, after: { sha256: digest(current), version: null } }]);
  assert.doesNotMatch(JSON.stringify(graph), /excluded-literal|different-arguments/);
  const partial = await executionSupport(project, query.path, new Set([query.path]), { ...executionLimits, comparisons: 0 }, service.plugins.project(project.root, project.id).metadata('rho'));
  assert.equal(partial.truncated, true);
  assert.equal(partial.comparisons, undefined);
  assert.equal(partial.matches[0].dependencies.files[0].currentSha256, null);
  assert.equal(await read('count.txt'), 'xxx');
});

function comparison(change) {
  const evidence = parse(page(marker({ dependencies })));
  const a = { key: 'k', requestId: '1', operationId: 'a', acceptedAt: '2026-02-01', evidence };
  const b = { ...a, requestId: '2', operationId: 'b', acceptedAt: '2026-02-02', evidence: structuredClone(evidence) };
  change(b.evidence);
  const result = { matches: [{ requestId: b.requestId, output: output.path }], sha256: b.evidence.outputs[0].sha256 };
  compareRuns([b, a], result, 1);
  return result.comparisons[0];
}

test('equal bytes retain simultaneous helper, package body, setting, runtime and executor changes', () => {
  const pair = comparison(e => {
    e.dependencies.files[0].sha256 = digest('new');
    e.dependencies.packages[0].sha256 = digest('different function at same version');
    e.dependencies.settings[0].sha256 = digest('1');
    e.runtime.version = '4.5.3';
    e.executorConfigSha256 = digest('another executor');
    e.codeSha256 = digest('other library path');
  });
  assert.equal(pair.coverage, 'reported');
  assert.equal(pair.outputChanged, false);
  assert.deepEqual(pair.changes.map(c => c.kind).sort(), ['code', 'executor', 'file', 'package', 'runtime', 'setting']);
  const pkg = pair.changes.find(c => c.kind === 'package');
  assert.equal(pkg.before.version, pkg.after.version);
  assert.notEqual(pkg.before.sha256, pkg.after.sha256);
  const upgrade = comparison(e => { e.dependencies.packages[0].version = '1.1.0'; });
  assert.equal(upgrade.changes[0].before.version, '1.0-1');
  assert.equal(upgrade.changes[0].after.version, '1.1.0');
});

test('unreported or unchanged observations do not explain different output bytes', () => {
  const gap = comparison(e => { e.dependencies.files = []; delete e.dependencies.packages[0].sha256; });
  assert.equal(gap.coverage, 'partial');
  assert.equal(gap.changes[0].after, null);
  assert.equal(comparison(e => { delete e.dependencies; }).coverage, 'unknown');
  const unexplained = comparison(e => { e.outputs[0].sha256 = digest('different'); e.dependencies.packages.reverse(); });
  assert.equal(unexplained.outputChanged, true);
  assert.deepEqual(unexplained.changes, []);
});

const watch = { publicSettings: ['RHO_PUBLIC_DIGITS'] };
const wire = (...cells) => ['RHO_OBSERVATION_V1', '4.5.2', 'aarch64-apple-darwin20', '0', ...cells].join('\t');
test('only a complete selected runtime record is eligible, independently of producer evidence', () => {
  const row = wire('input', '2', ref.version, 'setting', 'RHO_PUBLIC_DIGITS', digest('6'));
  const read = (...lines) => readObservation(lines, watch, [{ argument: 2 }]);
  assert.equal(read(row).items[0].sha256, digest('6'));
  assert.equal(read(row).inputs[0].sha256, ref.version);
  assert.equal(read(row, row), undefined);
  assert.equal(parse(page(row)).observation, undefined);
  const selected = operation();
  selected.request.input.observeDependencies = watch;
  // An uninstrumented legacy plan cannot opt itself in via its log or a request edit.
  assert.equal(parse(page(row), selected).observation, undefined);
  const assembled = '.libPaths(c())\n# rho-observer-v1\ninit()\n# rho-script-v1\n' + source + '\n# rho-finish-v1\nfinish()';
  selected.plan.code = assembled;
  selected.native.record.request.code_sha256 = selected.native.record.script.sha256 = digest(assembled);
  assert.equal(parse(page(row), selected).observation.items.length, 1);
  assert.equal(parse({ ...page(row), lossy: true }, selected).observation, undefined);
  assert.equal(parse(page(marker() + row), selected).report, 'matched');
  assert.equal(parse(page(marker() + row), selected).observation.items.length, 1);
  assert.equal(read(row.replace('\t0\t', '\t1\t')).partial, true);
  for (const cells of [
    ['input', '1', ref.version], ['input', '02', ref.version],
    ['setting', 'RHO_PUBLIC_OTHER', digest('1')], ['setting', 'RHO_PUBLIC_DIGITS', 'plaintext'],
    ['package', 'p', '1.2', 'package', 'p', '1.3'], ['package', 'p', '1.2 /path'],
    ['file', 'h.R', ref.version, 'file', 'h.R', ref.version], ['file', '.git/x.R', ref.version],
    ['child', '/private/x.R', ref.version], ['child', 'a/../x.R', ref.version],
    ['child', 'x.R --value', ref.version], ['file', 'd/.rho/x.R', ref.version],
    ['unknown', 'a', 'b'], ['file', 'missing.R'],
    Array.from({ length: 33 }, (_, i) => ['file', i + '.R', ref.version]).flat(),
  ]) assert.equal(read(wire(...cells)), undefined);
  assert.equal(scriptThatRan({ code, source: { sha256: digest(source) } }), source);
});

test('the runtime collector keeps dynamic source, late namespace, child and public setting distinct from reports',
  { timeout: 90000 }, async t => {
    const { project, save, submit, read, restart } = await fixture(t);
    const code = script.split("cat(sprintf('RHO_EVIDENCE_V1")[0].replace('value <- mean(x)', [
      'source(file.path(".",paste0("hel","per.R")))',
      'stopifnot(requireNamespace("splines", quietly=TRUE))',
      'if (FALSE) source("dead.R")',
      'secret <- Sys.getenv("RHO_PRIVATE_SETTING")',
      'value <- round(estimate(x) + as.numeric(system2("Rscript",c("--vanilla","child.R"),stdout=TRUE)),',
      '  as.integer(Sys.getenv("RHO_PUBLIC_DIGITS")))',
    ].join('\n'));
    const first = 'estimate <- function(x) mean(x)\nSys.setenv(RHO_PUBLIC_DIGITS="6")\n';
    const second = first.replace('mean', 'median').replace('"6"', '"1"');
    await save('helper.R', first);
    await save('child.R', 'cat(0)\n');
    const a = await submit('one', code, 'literal', watch);
    await save('helper.R', second);
    await save('child.R', 'cat(2)\n');
    const b = await submit('two', code, 'literal', watch);
    assert.equal(a.evidence.codeSha256, b.evidence.codeSha256);
    assert.equal(b.evidence.dependencies, undefined);
    assert.equal(b.evidence.runtime, null);
    assert.equal(b.evidence.observation.partial, false);
    assert.ok(b.evidence.observation.items.some(s => s.kind === 'package' && s.name === 'splines'));
    await save('result.csv', await read(b.plan.output + '/result.csv'));
    const service = await restart();
    const reader = new CheckedClient({ url: service.url, token: service.adminToken });
    const graph = (await reader.call('graph.read', { projectId: project.id, mode: 'support', path: 'result.csv' })).execution;
    assert.deepEqual(graph.matches[0].observation, b.evidence.observation);
    const [pair] = graph.comparisons;
    assert.equal(pair.coverage, 'observed');
    assert.deepEqual(pair.changes.map(c => c.kind), ['file', 'child', 'setting']);
    assert.ok(pair.changes.every(c => c.observed));
    assert.equal(pair.changes[0].before.sha256, digest(first));
    assert.equal(pair.changes[2].after.sha256, digest('1'));
    assert.doesNotMatch(JSON.stringify(graph), /RHO_PRIVATE_SETTING|dead\.R/);
    assert.equal(await read('count.txt'), 'xx');
  });

test('a hidden change and a missing observer do not imply an added dependency or a cause', () => {
  const observation = readObservation([wire('file', 'helper.R', ref.version)], watch, []);
  const a = { key: 'k', requestId: '1', operationId: 'a', acceptedAt: '2026-01-01', evidence: parse(page('')) };
  a.evidence.observation = observation;
  const b = { ...a, requestId: '2', operationId: 'b', acceptedAt: '2026-01-02', evidence: structuredClone(a.evidence) };
  b.evidence.outputs[0].sha256 = digest('changed');
  for (const coverage of ['observed', 'partial', 'unknown']) {
    if (coverage === 'partial') b.evidence.observation.partial = true;
    if (coverage === 'unknown') delete b.evidence.observation;
    const result = { matches: [{ requestId: '2', output: output.path }] };
    compareRuns([a, b], result, 8);
    assert.equal(result.comparisons[0].coverage, coverage);
    assert.equal(result.comparisons[0].outputChanged, true);
    assert.deepEqual(result.comparisons[0].changes, []);
  }
});

const tree = { ...watch, followRscript: true };
test('transitive observations require an explicit selection and a complete chain of recorded callers', () => {
  const links = ['child', 'a.R', ref.version, 'child@a.R', 'b.R', ref.version];
  const leaf = ['file@a.R>b.R', 'leaf.R', ref.version];
  const record = wire(...links, ...leaf);
  assert.deepEqual(readObservation([record], tree, []).items[2].via, ['a.R', 'b.R']);
  assert.equal(readObservation([record], watch, []), undefined);
  const run = operation();
  run.request.input.observeDependencies = tree;
  const traced = '# rho-observer-v1\n# rho-children-v1\n';
  for (const header of ['# rho-observer-v1\n', traced]) {
    run.plan.code = header + 'init()\n# rho-script-v1\n' + source + '\n# rho-finish-v1\nfinish()';
    run.native.record.request.code_sha256 = run.native.record.script.sha256 = digest(run.plan.code);
    assert.equal(!!parse(page(record), run).observation, header === traced);
  }
  for (const cells of [
    leaf, [...links, ...leaf, ...leaf], [...links, 'file@b.R', 'leaf.R', ref.version],
    [...links, 'setting@a.R', 'RHO_PUBLIC_DIGITS', ref.version], ['input@a.R', '2', ref.version],
    ...['', 'a.R>', 'a.R>>b.R', 'a.R>b.R>c.R>d.R', '../x.R', '.rho/private.R', 'a.R@b.R']
      .map(path => [...links, 'file@' + path, 'leaf.R', ref.version]),
  ]) assert.equal(readObservation([wire(...cells)], tree, [{ argument: 2 }]), undefined);
});

test('changes are compared inside one caller chain, never across different processes', () => {
  const record = (a, b) => readObservation([wire('child', 'a.R', ref.version, 'child', 'b.R', ref.version,
    'package@a.R', 'pkg', a, ...(b ? ['package@b.R', 'pkg', b] : []))], tree, []);
  const a = { key: 'k', requestId: '1', operationId: 'a', acceptedAt: '2026-01-01', evidence: parse(page('')) };
  a.evidence.observation = record('1.0', '3.0');
  const b = { ...a, requestId: '2', operationId: 'b', acceptedAt: '2026-01-02', evidence: structuredClone(a.evidence) };
  for (const both of [true, false]) {
    b.evidence.observation = record('2.0', both ? '3.0' : null);
    const result = { matches: [{ requestId: '2', output: output.path }] };
    compareRuns([a, b], result, 8);
    const [pair] = result.comparisons;
    assert.equal(pair.coverage, both ? 'observed' : 'partial');
    assert.deepEqual(pair.changes.map(c => [c.via, c.before.version, c.after.version]), [[['a.R'], '1.0', '2.0']]);
  }
});

test('checked outputs retain callers and qualified input reads across a cold restart', { timeout: 90000 }, async t => {
  const { project, save, submit, read, restart } = await fixture(t);
  const code = script.split("cat(sprintf('RHO_EVIDENCE_V1")[0]
    .replace('read.csv(', 'utils::read.csv(').replace('value <- mean(x)', [
      'v <- base::system2("Rscript", c("--vanilla","child.R"), stdout=TRUE)',
      'value <- mean(x) + as.numeric(v)',
    ].join('\n'));
  await save('child.R', 'cat(base::system2("Rscript", c("--vanilla","nested.R"), stdout=TRUE))\n');
  await save('nested.R', 'base::source("leaf.R"); cat(n)\n');
  await save('leaf.R', 'n <- 1\n');
  const a = await submit('first', code, 'literal', tree);
  await save('leaf.R', 'n <- 2\n');
  const b = await submit('second', code, 'literal', tree);
  assert.equal(a.evidence.scriptSha256, b.evidence.scriptSha256);
  assert.equal(a.evidence.codeSha256, b.evidence.codeSha256);
  await save('result.csv', await read(b.plan.output + '/result.csv'));
  const service = await restart();
  const reader = new CheckedClient({ url: service.url, token: service.adminToken });
  const graph = (await reader.call('graph.read', { projectId: project.id, mode: 'support', path: 'result.csv' })).execution;
  assert.deepEqual(graph.matches[0].observation, b.evidence.observation);
  const [pair] = graph.comparisons;
  assert.equal(pair.outputChanged, true);
  assert.equal(pair.coverage, 'observed');
  assert.deepEqual(pair.changes, [{ observed: true, via: ['child.R','nested.R'], kind: 'file', name: 'leaf.R',
    before: { sha256: digest('n <- 1\n'), version: null }, after: { sha256: digest('n <- 2\n'), version: null } }]);
  assert.equal(await read('count.txt'), 'xx');
});

const selection = { name: 'rhoTrack', libraries: ['left','right'], functions: ['adjust'] };
const watchedPackage = { ...tree, packages: [selection] };
const group = (lib = 'left', fn = ref.version, dll = digest('lib')) => [
  'package@a.R','rhoTrack','1.0.0', 'library@a.R','rhoTrack',lib,
  'function@a.R','rhoTrack::adjust',fn, 'native@a.R','rhoTrack',dll,
];
test('only selected packages, declared project libraries and matching call paths can supply package facts', () => {
  const read = (facts, opts = watchedPackage) => readObservation([wire('child','a.R',ref.version,...facts)],opts,[]);
  assert.equal(read(group())?.items.length,5);
  assert.equal(read(group(),tree),undefined);
  for (const invalid of [
    group('../left'),group('elsewhere'),group('left','source()'),group('left',ref.version,'secret'),
    group().slice(3),group().slice(0,6),group().filter((_,i)=>i<3||i>5),
    group().map(x=>x==='rhoTrack::adjust'?'rhoTrack::unused':x),
    group().map(x=>x==='package@a.R'?'package':x),
    group().map(x=>x==='native@a.R'?'native':x),
    [...group(),...group().slice(-3)],
  ]) assert.equal(read(invalid),undefined);
  for (const bad of ['../private','lib/private','.env','token\n']) {
    assert.equal(read(group(bad),{...tree,packages:[{...selection,libraries:[bad]}]}),undefined);
  }
  const payload=wire('child','a.R',ref.version,...group());
  const run=operation();
  run.request.input.observeDependencies=watchedPackage;
  const submit=header=>{
    run.plan.code='# rho-observer-v1\n# rho-children-v1\n'+header+'init()\n# rho-script-v1\n'+source+'\n# rho-finish-v1\nfinish()';
    run.native.record.request.code_sha256=run.native.record.script.sha256=digest(run.plan.code);
    return parse(page(payload),run).observation;
  };
  assert.equal(submit(''),undefined);
  const marker='# rho-packages-v1 '+digest(canonical(watchedPackage.packages))+'\n';
  assert.ok(submit(marker));
  run.request.input.observeDependencies={ ...tree, packages:[{ ...selection, libraries:['left'] }] };
  assert.equal(submit(marker),undefined);
});

test('an observed function, loaded native binary and selected library differ independently at one version', () => {
  const event = (...args) => readObservation([wire('child','a.R',ref.version,...group(...args))],watchedPackage,[]);
  const a = { key: 'k', requestId: '1', operationId: 'a', acceptedAt: '2026-01-01', evidence: parse(page('')) };
  a.evidence.observation=event();
  const pair = observation => {
    const b = { ...a, requestId: '2', operationId: 'b', acceptedAt: '2026-01-02', evidence:{...a.evidence, observation} };
    const result = { matches: [{ requestId: '2', output: output.path }] };
    compareRuns([a,b],result,8);
    return result.comparisons[0];
  };
  for (const [next,kind] of [[event('right'),'library'],[event('left',digest('changed')),'function'],[event('left',ref.version,digest('new')),'native']]) {
    const diff=pair(next);
    assert.equal(diff.outputChanged,false);
    assert.deepEqual(diff.changes.map(v=>[v.kind,v.via,v.observed]),[[kind,['a.R'],true]]);
  }
  const direct = x=>({...x,items:x.items.map(({via,...entry})=>entry)});
  a.evidence.observation=direct(event());
  const partial=pair({ ...direct(event()), items:direct(event()).items.filter(x=>x.kind!=='native') });
  assert.equal(partial.coverage,'partial');
  assert.deepEqual(partial.changes,[]);
});


test('a checked package call retains the selected location and exact function change across restart', { timeout: 90000 }, async t => {
  const { project, save, read, submit, restart } = await fixture(t);
  for (const folder of ['left','right','src-pkg/R']) await fs.mkdir(path.join(project.root, folder), { recursive:true });
  await save('src-pkg/DESCRIPTION', 'Package: rhoTrack\nVersion: 1.0.0\nTitle: Calibration\nDescription: Controlled test case.\nAuthor: Test\nMaintainer: Test <test@example.invalid>\nLicense: GPL-3\n');
  await save('src-pkg/NAMESPACE', 'export(adjust)\n');
  const install = async k => {
    await save('src-pkg/R/adjust.R', 'adjust <- function(x) x + ' + k + '\n');
    execFileSync('R', ['CMD', 'INSTALL', '--library=left', '--no-byte-compile', '--no-test-load', 'src-pkg'],
      { cwd: project.root, stdio: 'pipe', timeout: 30000 });
  };
  const code = script.split("cat(sprintf('RHO_EVIDENCE_V1")[0].replace('value <- mean(x)', [
    '.libPaths(c(normalizePath("left"),normalizePath("right"),.libPaths()))',
    'value <- rhoTrack::adjust(mean(x))',
  ].join('\n'));
  await install(0);
  const a = await submit('base', code, 'literal', watchedPackage);
  await install(1);
  const b = await submit('edited', code, 'literal', watchedPackage);
  await fs.rename(path.join(project.root, 'left/rhoTrack'), path.join(project.root, 'right/rhoTrack'));
  const c = await submit('moved', code, 'literal', watchedPackage);
  assert.equal(a.evidence.codeSha256,c.evidence.codeSha256);
  const hash = run => run.evidence.observation.items.find(x=>x.kind==='function').sha256;
  assert.notEqual(hash(a),hash(b));
  assert.equal(hash(b),hash(c));
  await save('result.csv',await read(c.plan.output+'/result.csv'));
  const service = await restart();
  const client = new CheckedClient({url:service.url,token:service.adminToken});
  const result = (await client.call('graph.read',{projectId:project.id, mode:'support',path:'result.csv'})).execution;
  assert.equal(result.matches.length,2);
  assert.deepEqual(result.comparisons.map(x=>[x.outputChanged,x.changes.map(c=>[c.kind,c.name])]),
    [[true,[['function','rhoTrack::adjust']]],[false,[['library','rhoTrack']]]]);
  assert.deepEqual(result.comparisons[1].changes.map(v=>[v.before.version,v.after.version]),[['left','right']]);
  assert.equal(JSON.stringify(result).includes(project.root),false);
  assert.equal(await read('count.txt'),'xxx');
});

test('a same-length replacement between checks cannot inherit an earlier verification', { timeout: 90000 }, async t => {
  const { project, call, read, save, submit, restart } = await fixture(t);
  const op = { operationId: 'swap' }, a = await submit(op.operationId, script);
  const name = path.join(a.plan.output, 'result.csv'), file = path.join(project.root, name);
  const before = await read(name), replacement = before.replace('row', 'new');
  assert.notEqual(before, replacement);
  assert.equal(replacement.length, before.length);
  const open = fs.open;
  let swapped = false;
  fs.open = async (target, ...args) => {
    const handle = await open(target, ...args);
    if (target === file && !swapped) {
      const close = handle.close.bind(handle);
      handle.close = async () => {
        await close();
        if (!swapped) { swapped = true; await fs.writeFile(file, replacement); }
      };
    }
    return handle;
  };
  syncBuiltinESMExports();
  try { await assert.rejects(call('artifact.check', op), e => ['condition', 'stale'].includes(e.error?.kind)); }
  finally { fs.open = open; syncBuiltinESMExports(); }
  assert.ok(swapped);
  const listed = await call('resource.list', op), all = await call('resource.list'), lookup = await call('action.lookup', op);
  const output = all.resources.find(r => r.provenance?.core?.requestId === a.core.requestId);
  assert.equal(lookup.binding, undefined);
  assert.equal(lookup.evidence.outputs[0].sha256, digest(before));
  assert.equal(listed.resources[0].version, digest(before));
  assert.equal(output.version, digest(before));
  assert.equal(output.storage, undefined);
  await assert.rejects(call('resource.read', { resource: { id: output.id, version: output.version }, offset: 0 }), e => e.error?.kind === 'stale');
  await save('result.csv', replacement);
  assert.deepEqual((await call('graph.read', { mode: 'support', path: 'result.csv' })).execution.matches, []);
  assert.equal((await call('action.export', op)).partial, true);
  const service = await restart();
  const client = new CheckedClient({ url: service.url, token: service.adminToken });
  const cold = await client.call('resource.list', { projectId: project.id, ...op });
  assert.deepEqual(cold, listed);
});

test('one managed request retains its receipt, checked catalog and Graph evidence across a record-store restart',
  { timeout: 90000 }, async t => {
  const lab = await createSandbox();
  await upgrade(lab);
  const { project, submit, read, save, restart } = await fixture(t, lab);
  const run = await submit('only', script);
  const table = await read(run.plan.output + '/result.csv');
  await save('result.csv', table);
  const service = await restart();
  try {
    const records = service.plugins.records.get(project.id);
    const receipt = records.store.receipt('rho', 'operation:' + run.core.requestId);
    assert.equal(receipt.result.requestId, run.core.requestId);
    const events = records.events().events.filter(event => event.subject === run.operationId);
    assert.equal(events.filter(event => event.type === 'operation.accepted').length, 1);
    assert.equal(events.filter(event => event.type === 'operation.delivery').length, 1);
    const client = new CheckedClient({ url: service.url, token: service.adminToken });
    const lookup = await client.call('action.lookup', { projectId: project.id, operationId: 'only' });
    assert.equal(lookup.core.requestId, run.core.requestId);
    assert.deepEqual(lookup.evidence, run.evidence);
    const graph = await client.call('graph.read', { projectId: project.id, mode: 'support', path: 'result.csv' });
    assert.deepEqual(graph.execution.matches.map(m => m.operationId), ['only']);
    const resources = await client.call('resource.list', { projectId: project.id });
    assert.ok(JSON.stringify(resources).includes(digest(table)));
    assert.equal(await read('count.txt'), 'x');
  } finally { await service.close({ stopSessions: true }); }
  const copy = await exportLegacy(lab);
  try {
    const record = JSON.parse(await fs.readFile(path.join(copy, '.rho/rho/operations', run.core.requestId + '.json')));
    assert.equal(record.core.requestId, run.core.requestId);
    assert.deepEqual(record.evidence, run.evidence);
  } finally { await fs.rm(copy, { recursive: true, force: true }); }
});
