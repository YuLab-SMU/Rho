import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkLayersService } from '../dist/graph/service.js';

const report = (filter = 'complete', may = '24', avg = '24.125') => [
  '# Project notes', '', '## Ozone', '', '### Key results', '',
  ...[['May', '05', may, avg], ['June', '06', '9', '29.444444'], ['August', '08', '23', '60.000']].map(
    ([label, key, n, mean]) => '- Finding: ' + label + ' [check month_key=month-' + key + ', n=' + n +
      ', mean_ozone=' + mean + ', unit=ppb, filter=' + filter + '] [table](result.csv) [method](method.md) [code](monthly.R).'),
  '',
].join('\n');
const head = 'month_key,n,mean_ozone,unit,filter\n';
const may = 'month-05,24,24.125,ppb,complete\n';
const table = head + may + 'month-06,9,29.444444,ppb,complete\nmonth-08,23,60,ppb,complete\n';
const code = (rule = '"complete"') => [
  'raw <- read.csv("daily.csv")', 'filter <- ' + rule,
  'write.csv(monthly, "result.csv")', 'stop("a graph read must never run this script")', '',
].join('\n');

async function setup(t, options = {}) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-check-')));
  const project = { id: 'checks', root: path.join(dir, 'project') };
  await fs.mkdir(project.root);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const put = (file, text) => fs.writeFile(path.join(project.root, file), text);
  await put('project-notes.md', report());
  await put('result.csv', table);
  await put('monthly.R', code());
  await put('method.md', 'filter = "complete"\n');
  await put('daily.csv', 'n\n111\n');
  const nativeSources = Object.fromEntries(['codexHome', 'claudeConfigDir', 'antigravityDir', 'opencodeDataDir']
    .map(key => [key, path.join(dir, key)]));
  const open = () => {
    const graph = new WorkLayersService({ nativeSources, ...options });
    t.after(() => graph.close());
    return graph;
  };
  const graph = open();
  const read = (g = graph) => g.syncProject(project, {});
  const claims = async () => (await read()).projection.claims;
  const first = async () => (await claims())[0].consistency;
  return { dir, put, read, project, open, graph, first, claims };
}

const statuses = list => list.map(c => c.consistency?.status);
const different = check => check.fields.filter(x => x.status === 'conflict').map(x => x.field);

test('Report, method, code and table can conflict at byte-current versions, including an equal-valued month', async t => {
  const { read, put, graph, open } = await setup(t);
  await put('monthly.R', code('"observed"'));
  await put('result.csv', table.replaceAll('complete', 'observed')
    .replace('24,24.125', '26,23.615385').replace('23,60', '26,59.961538'));
  const { hot, projection } = await read();
  const support = hot.read({ mode: 'support', path: 'result.csv' });
  const claims = support.relatedClaims;
  assert.deepEqual(claims.map(c => c.stale), [false, false, false]);
  assert.deepEqual(statuses(claims), ['conflict', 'conflict', 'conflict']);
  assert.deepEqual(claims.map(c => different(c.consistency)),
    [['n', 'mean_ozone', 'filter'], ['filter'], ['n', 'mean_ozone', 'filter']]);
  assert.deepEqual(claims[1].consistency.declarations.map(d => [d.path, d.report, d.table]), [
    ['method.md', 'match', 'conflict'], ['monthly.R', 'conflict', 'match'],
  ]);
  assert.equal(projection.claims[0].consistency.fields[0].actual, '26');
  assert.ok(!JSON.stringify(support).includes('23.615385'));
  assert.equal(hot.read().counts.conflictingClaims, 3);
  assert.match(projection.agentDigest, /3 conflicts/);
  assert.equal((await read()).l2Hit, true);
  graph.close();
  assert.deepEqual((await read(open())).hot.read({ claimId: claims[1].id }).claim.consistency, claims[1].consistency);
});

test('A script-only change disagrees with the method before a new result exists. A method-only mismatch survives a rewrite.', async t => {
  const { claims, put } = await setup(t);
  const clean = await claims();
  assert.deepEqual(statuses(clean), ['match', 'match', 'match']);
  await put('monthly.R', code('"observed"'));
  const changed = await claims();
  assert.deepEqual(changed[0].staleFiles.map(f => f.path), ['monthly.R']);
  assert.deepEqual(different(changed[0].consistency), []);
  assert.equal(changed[0].consistency.status, 'conflict');
  assert.equal(changed[0].consistency.declarations[1].table, 'conflict');
  await put('result.csv', table.replaceAll('complete', 'observed'));
  await put('project-notes.md', report('observed'));
  const revised = await claims();
  assert.equal(revised[1].stale, false);
  assert.equal(revised[1].consistency.declarations[0].report, 'conflict');
  assert.equal(revised[1].consistency.status, 'conflict');
  await put('method.md', 'filter = "observed"');
  const agreed = await claims();
  assert.equal(agreed[1].consistency.status, 'match');
  assert.deepEqual(agreed[1].staleFiles.map(f => f.path), ['method.md']);
});

test('A declared input retains its own digest when only the source changes', async t => {
  const { claims, put, read } = await setup(t);
  const raw = c => c.fileVersions.find(v => v.path === 'daily.csv');
  const first = (await claims())[0];
  assert.deepEqual(first.consistency.inputs, ['daily.csv']);
  assert.match(raw(first).boundSha256, /^[0-9a-f]{64}$/);
  await put('daily.csv', 'n\n116\n');
  const second = (await read()).hot.read({ path: 'daily.csv' }).relatedClaims[0];
  assert.equal(second.staleFiles[0].path, 'daily.csv');
  assert.equal(raw(second).boundSha256, raw(first).boundSha256);
  assert.notEqual(raw(second).currentSha256, raw(first).currentSha256);
  assert.equal(second.consistency.status, 'match');
  assert.equal(second.consistency.notesSha256, first.consistency.notesSha256);
});

test('An edited unit stays local to its keyed row. Duplicate keys, missing values and malformed files never pass.', async t => {
  const { put, claims, first, read } = await setup(t);
  await put('result.csv', table.replace('ppb', 'ppm'));
  const current = await claims();
  assert.deepEqual(current.map(c => different(c.consistency)), [['unit'], [], []]);
  await put('result.csv', table + may);
  assert.deepEqual(statuses(await claims()), ['unknown', 'match', 'match']);
  assert.match((await first()).problems.join(' '), /Multiple rows/);
  assert.equal((await read()).hot.read().counts.uncheckedClaims, 1);
  for (const bytes of [table.replace(may, ''), table.replace('24.125', 'NA'), table.replace('24.125', ''),
    table.replace('mean_ozone', 'n'), table.replace('mean_ozone', 'other'), table + 'a,b,c', table + '"open',
    Buffer.concat([Buffer.from(table), Buffer.from([255])]), table + 'other,0,0,ppb,complete\n'.repeat(498)]) {
    await put('result.csv', bytes);
    assert.equal((await first()).status, 'unknown');
  }
  await put('result.csv', table);
  assert.deepEqual(statuses(await claims()), ['match', 'match', 'match']);
});

test('Exact keys and decimal values survive order, quoting, BOM, Unicode and unsafe JS integers', async t => {
  const { put, first } = await setup(t);
  const statement = value => '## 分析\n\n### Key results\n\n- Finding: 甲 [check id=甲, value=' + value + ', unit=分钟] [t](out.tsv).\n';
  await put('project-notes.md', statement('9007199254740993'));
  await put('out.tsv', '\uFEFFunit\tvalue\tid\r\n分钟\t2\t乙\r\n分钟\t9007199254740993.000\t"甲"\r\n');
  assert.equal((await first()).status, 'match');
  await put('project-notes.md', statement('9007199254740992'));
  assert.deepEqual(different(await first()), ['value']);
  await put('project-notes.md', statement('2').replace('id=甲', 'id=02'));
  await put('out.tsv', 'id\tvalue\tunit\n2\t2\t分钟\n');
  assert.equal((await first()).status, 'unknown');
});

test('Dynamic, commented, nested, repeated and unrelated script declarations do not certify the method', async t => {
  const { put, first } = await setup(t);
  for (const source of [code('getOption("filter")'), code().replace('filter <-', '# filter <-'),
    code().replace('filter <-', 'if (TRUE) filter <-'), code() + '\nfilter <- "complete"',
    code().replace('result.csv', 'another.csv'), code() + '\nif (']) {
    await put('monthly.R', source);
    assert.equal((await first()).status, 'unknown', source);
  }
  await put('monthly.R', code());
  await put('method.md', 'filter = "complete"\nfilter = "observed"\n');
  assert.equal((await first()).status, 'unknown');
  await put('result.csv', table.replace('24.125', '12'));
  assert.equal((await first()).status, 'conflict');
  assert.ok((await first()).problems.length);
  assert.deepEqual(different(await first()), ['mean_ozone']);
});

test('Only an explicit, unambiguous check and exact project paths opt in', async t => {
  const { dir, project, put, first } = await setup(t);
  await put('project-notes.md', report().replace('[check ', '['));
  assert.equal(await first(), undefined);
  for (const text of [report().replace('n=24', 'n=24,n=24'), report().replace('n=24', 'n>=20'),
    report().replace('n=24', 'n=24] [check n=24'), report().replace('[code]', '[second](other.csv) [code]'),
    report().replace('result.csv', '../result.csv'), report().replace('result.csv', 'missing.csv')]) {
    await put('project-notes.md', text);
    assert.equal((await first()).status, 'unknown');
  }
  await fs.mkdir(path.join(dir, 'outside'));
  await fs.writeFile(path.join(dir, 'outside', 'result.csv'), table);
  await fs.symlink(path.join(dir, 'outside'), path.join(project.root, 'linked'), 'junction');
  await put('project-notes.md', report().replace('result.csv', 'linked/result.csv'));
  assert.equal((await first()).status, 'unknown');
});

test('Limits retain previous evidence and expose unchecked findings instead of checking a prefix', async t => {
  const { claims } = await setup(t, { findingLimits: { claims: 1 } });
  assert.deepEqual(statuses(await claims()), ['match', 'unknown', 'unknown']);
  const { first } = await setup(t, { findingLimits: { fileBytes: 16 } });
  assert.equal((await first()).status, 'unknown');
  const limited = await setup(t, { findingLimits: { totalBytes: 10 } });
  assert.equal((await limited.first()).status, 'unknown');
});

test('Only the current notes buffer participates. Prose outside the marker does not rebind a changed resource.', async t => {
  const { put, read, graph, project } = await setup(t);
  const clean = (await read()).projection.claims[0];
  await put('result.csv', table.replace('24.125', '24.225'));
  const { projection } = await graph.syncProject(project, { readNotesBuffer: async () => ({
    text: report().replace('May ', 'May estimate '), modifiedAt: Date.now(),
  }) });
  const edited = projection.claims[0];
  assert.equal(edited.id, clean.id);
  assert.notEqual(edited.consistency.notesSha256, clean.consistency.notesSha256);
  assert.equal(edited.stale, true);
  assert.equal(edited.consistency.status, 'conflict');
  assert.equal(edited.fileVersions[0].boundSha256, clean.fileVersions[0].boundSha256);
});

test('An incomplete script during editing cannot discard the original input digest', async t => {
  const { claims, put } = await setup(t);
  const raw = c => c.fileVersions.find(v => v.path === 'daily.csv');
  const original = raw((await claims())[0]);
  await put('monthly.R', '# work in progress');
  assert.equal((await claims())[0].consistency.status, 'unknown');
  await put('daily.csv', 'n\n116\n');
  await put('monthly.R', code());
  const restored = (await claims())[0];
  assert.equal(raw(restored).boundSha256, original.boundSha256);
  assert.equal(restored.stale, true);
});

test('A formatting-only decimal edit never clears a changed table, even when loading a pre-check ledger', async t => {
  const { read, project, open, graph, put } = await setup(t);
  const first = (await read()).projection.claims[0];
  graph.close();
  const file = path.join(project.root, '.rho/rho/claims-ledger.json');
  const ledger = JSON.parse(await fs.readFile(file, 'utf8'));
  for (const entry of ledger.entries) entry.substantiveSig = '0'.repeat(64);
  await fs.writeFile(file, JSON.stringify(ledger));
  await put('result.csv', table.replace('24.125', '24.225'));
  const newer = open();
  const same = (await read(newer)).projection.claims[0];
  assert.equal(same.stale, true);
  await put('project-notes.md', report('complete', '24', '24.1250'));
  const edited = (await read(newer)).projection.claims[0];
  assert.equal(edited.stale, true);
  assert.equal(edited.fileVersions[0].boundSha256, first.fileVersions[0].boundSha256);
});

test('An explicit check without any link is visibly incomplete', async t => {
  const { put, first } = await setup(t);
  await put('project-notes.md', '## Results\n\n### Key results\n\n- Finding: May [check id=05, n=24]\n');
  assert.equal((await first()).status, 'unknown');
});
