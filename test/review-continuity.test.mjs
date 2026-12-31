import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkLayersService } from '../dist/graph/service.js';
import { reviewSignals } from '../dist/graph/graph-digest.js';
import { listScratchAnalysisFiles } from '../dist/graph/table-baselines.js';
import { GraphSynthesizer, parseAndGroundSynthesis } from '../dist/graph/synthesizer.js';
import { State } from '../dist/state.js';

async function fixture(t) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-review-')));
  const root = path.join(base, 'study');
  await fs.mkdir(root);
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const svc = new WorkLayersService({ nativeSources: { claudeDir: path.join(base, 'claude'), codexDir: path.join(base, 'codex') } });
  t.after(() => svc.close());
  return { base, root, svc, project: { id: 'study', name: 'study', root } };
}

for (const [name, data] of [['panel.csv', 'id,score\n1,0\n2,0\n'], ['fit.py', 'print(1)\n']]) {
  test('one input is enough to orient a new session: ' + name, async t => {
    const { root, project, svc } = await fixture(t);
    assert.equal((await svc.digest(project)).hasPriorWork, false);
    await fs.writeFile(path.join(root, name), data);
    const dig = await svc.digest(project);
    assert.equal(dig.hasPriorWork, true);
    assert.match(dig.digest, /COLD_REPO/);
    assert.ok(dig.digest.includes(name));
  });
}

test('new and removed scratch controls invalidate a warm revision without admitting links', async t => {
  const { base, root, project, svc } = await fixture(t);
  const scratch = path.join(root, '.rho/scratch');
  const prior = await svc.projection(project);
  await fs.mkdir(scratch, { recursive: true });
  await fs.writeFile(path.join(scratch, 'control.csv'), 'x\n1\n');
  const next = await svc.projection(project);
  assert.notEqual(next.revision, prior.revision);
  assert.deepEqual(next.review.scratch, ['.rho/scratch/control.csv']);
  assert.match((await svc.digest(project)).digest, /EXPLORATION:.*control\.csv/);
  const ports = { permissionPolicy: { principalId: 'reader', grantFingerprint: 'narrow', allowedPaths: ['public.csv'] } };
  assert.deepEqual((await svc.projection(project, ports)).review.scratch, []);
  assert.doesNotMatch((await svc.digest(project, 350, ports)).digest, /control\.csv/);
  await fs.rename(scratch, path.join(base, 'elsewhere'));
  await fs.symlink(path.join(base, 'elsewhere'), scratch, 'junction');
  assert.deepEqual(await listScratchAnalysisFiles(root), []);
  assert.deepEqual((await svc.projection(project)).review.scratch, []);
});

test('review flags distinguish exact columns, binary flags, zero-defect QA counters, partial scans and untouched inputs', () => {
  const zero = { exact: true, validCount: 2, missingCount: 0, nonFiniteCount: 0, numericCount: 2, zeroCount: 2 };
  const stats = {
    score: zero,
    is_significant: zero,
    n_zero_denominator_donor_conditions: zero,
    n_missing_donor_cells_batch2: zero,
    n_zero_difference: zero,
    n_failed_donors: zero,
    duplicate_count: zero,
    partial: { ...zero, exact: false },
    sparse: { ...zero, validCount: 0, missingCount: 2, numericCount: 0, zeroCount: 0 },
  };
  const tableProfiles = new Map(['in', 'out', 'cut'].map(k => [k, { exact: k !== 'cut', rowCount: 2, columnStats: stats }]));
  const touches = [...tableProfiles.keys()].map(path => ({ path, makes: path !== 'in', at: 10 }));
  assert.deepEqual(reviewSignals({ layers: { touches }, tableProfiles, scratchFiles: [] }).columns, [
    { path: 'out', column: 'score', kind: 'zero', rows: 2 },
    { path: 'out', column: 'sparse', kind: 'missing', rows: 2 },
  ]);
});

test('synthesis rejects fragments, empty output and competing objects without echoing raw text', async () => {
  for (const response of ['', 'prefix {"nodes":[]} trailing', '{"privateValue":}', '{} {}', '[{}]']) {
    assert.throws(() => parseAndGroundSynthesis(response, {}, {}, []), e =>
      /empty synthesis|complete JSON/.test(e.message) && !e.message.includes('privateValue'));
  }
  const synthesizer = new GraphSynthesizer({ claude: 'installed' });
  synthesizer.scheduleAuto({ id: 'example' });
  assert.equal(synthesizer.projects.size, 0);
  await synthesizer.close();
});

test('shutdown drains pending connection identity writes before releasing state', async t => {
  const { root, base } = await fixture(t);
  const state = new State(root, path.join(base, 'state'));
  await state.init();
  const saving = state.addPrincipal({ id: 'test-client', methods: [], tokenHash: 'test' });
  await state.close();
  assert.equal(JSON.parse(await fs.readFile(path.join(base, 'state/principals.json'), 'utf8'))[0].id, 'test-client');
  await saving;
});

test('timed out synthesis cannot accept complete-looking late JSON or dispatch to a second Agent', async t => {
  const { base } = await fixture(t);
  const synthesizer = new GraphSynthesizer({ config: { limits: { timeoutMs: 10 } }, stateDir: base });
  let runs = 0;
  const candidate = { agentLabel: 'late', create: async () => ({ run: async () => {
    runs++;
    await new Promise(resolve => setTimeout(resolve, 20));
    return { text: '{"nodes":[{}]}', model: null };
  } }) };
  synthesizer.resolveDrivers = async () => [candidate, candidate];
  await assert.rejects(() => synthesizer.executeModel({ signal: new AbortController().signal }), /timed out/);
  assert.equal(runs, 1);
  await synthesizer.close();
});
