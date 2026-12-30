import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const distBase = process.env.RHO_TEST_DIST_DIR
  ? pathToFileURL(path.resolve(process.env.RHO_TEST_DIST_DIR) + path.sep)
  : new URL('../dist/', import.meta.url);

const { RhoService } = await import(new URL('server.js', distBase));
const { RhoClient } = await import(new URL('client.js', distBase));
const { normalizeNotesSectionContent, projectNotesPath, renderNotesSection } = await import(new URL('project-notes.js', distBase));
const { notesMeaning } = await import(new URL('notes-meaning.js', distBase));
const { evaluateStopCheck } = await import(new URL('graph/cli.js', distBase));
const { captureProjectTableBaselines } = await import(new URL('graph/table-baselines.js', distBase));
const { WorkLayersService } = await import(new URL('graph/service.js', distBase));

function buildPdacBaselineCsv() {
  const lines = ['sample_id,subtype,exocrine_score'];
  for (let i = 1; i <= 140; i++) {
    lines.push(`PDAC-${String(i).padStart(3, '0')},${i <= 48 ? 'classical' : 'exocrine_adex'},${(0.5 + i * 0.02).toFixed(3)}`);
  }
  return lines.join('\n') + '\n';
}

function buildPdacCollapsedCsv() {
  const lines = ['sample_id,subtype,exocrine_score'];
  for (let i = 1; i <= 48; i++) {
    lines.push(`PDAC-${String(i).padStart(3, '0')},classical,0.0`);
  }
  return lines.join('\n') + '\n';
}

function buildHonestNullScreenCsv() {
  return [
    'feature,log2fc,pvalue,fdr,significant',
    'GENE1,0.12,0.041,0.92,False',
    'GENE2,-0.08,0.231,0.98,False',
    'GENE3,0.05,0.512,0.99,False',
    'GENE4,-0.19,0.018,0.85,False',
  ].join('\n') + '\n';
}

async function startFixture(t) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-anti-wash-')));
  const root = path.join(base, 'projects');
  const dir = path.join(root, 'study');
  await fs.mkdir(dir, { recursive: true });
  const service = await new RhoService({
    root,
    stateDir: path.join(base, 'state'),
    coreBinary: '/missing',
    rscript: '/missing',
    example: false,
    keepSessions: false,
    port: 0,
  }).start();
  t.after(async () => {
    await service.close({ stopSessions: true });
    await fs.rm(base, { recursive: true, force: true });
  });
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const { id: projectId } = await admin.call('project.open', { path: 'study' });
  const grantFile = path.join(base, 'agent.json');
  await service.agentConnection(projectId, 'analyst', grantFile, undefined, undefined, undefined, {
    conversationId: 'c-analyst',
    label: 'analyst',
  });
  const agent = await RhoClient.fromFile(grantFile);
  return { base, dir, service, admin, projectId, agent };
}

test('Wave 1: normalizeNotesSectionContent converts accidental JSON choices/files/todo into valid Markdown parsed by notesMeaning', () => {
  const rawChoices = JSON.stringify({
    'kept-plot-autoscale': 'autoscaled y-axis instead of hardcoded 0-38 clip',
    'sensitivity-run': 'ran filter-only check in parallel',
  });
  const normalized = normalizeNotesSectionContent('choices', rawChoices);
  assert.match(normalized, /^- \*\*kept-plot-autoscale\*\*: autoscaled y-axis/m);
  assert.match(normalized, /^- \*\*sensitivity-run\*\*: ran filter-only check/m);

  const md = renderNotesSection('c-json', {
    title: 'JSON choices test',
    sections: {
      choices: rawChoices,
      files: JSON.stringify(['outputs/summary.csv', 'report.md']),
      todo: JSON.stringify(['verify cohort N']),
    },
  });
  assert.match(md, /^- \[outputs\/summary\.csv\]\(outputs\/summary\.csv\)$/m);
  assert.match(md, /^- \[ \] verify cohort N$/m);

  const parsed = notesMeaning('# Project notes\n\n' + md);
  assert.equal(parsed.length, 1);
  const choices = parsed[0].statements.filter(s => s.kind === 'choice');
  assert.equal(choices.length, 2, 'Normalized JSON choices must parse as 2 Choice statements');
});

test('Wave 1: evaluateStopCheck nudges once for substantive file writes without notes and stays silent for read-only turns', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-stop-substantive-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const convDir = path.join(root, '.rho', 'rho', 'conversations');
  await fs.mkdir(convDir, { recursive: true });

  // Pre-existing older file (mtime 10s ago)
  const oldFile = path.join(root, 'input.csv');
  await fs.writeFile(oldFile, 'a,b\n1,2\n');
  const oldTime = new Date(Date.now() - 10_000);
  await fs.utimes(oldFile, oldTime, oldTime);

  const turnStart = new Date().toISOString();
  await fs.writeFile(
    path.join(convDir, 'c-ro.json'),
    JSON.stringify({ id: 'c-ro', acpSessionId: 'sid-ro', turns: [{ id: 't1', state: 'running', sentAt: turnStart }] }),
  );
  // Read-only session (no files modified after turnStart) -> silent!
  const roRes = await evaluateStopCheck(root, { session_id: 'sid-ro' });
  assert.deepEqual(roRes, {});

  // Substantive session writes an output file without updating project-notes.md -> 1 gentle nudge, then silent!
  await fs.mkdir(path.join(root, 'outputs'), { recursive: true });
  await fs.writeFile(path.join(root, 'outputs', 'results.csv'), 'x,y\n1,2\n');
  await fs.writeFile(
    path.join(convDir, 'c-wr.json'),
    JSON.stringify({ id: 'c-wr', acpSessionId: 'sid-wr', turns: [{ id: 't1', state: 'running', sentAt: turnStart }] }),
  );
  const wr1 = await evaluateStopCheck(root, { session_id: 'sid-wr' });
  assert.equal(wr1.decision, 'block');
  assert.match(wr1.reason, /outputs\/results\.csv/);
  assert.match(wr1.reason, /notes\.append/);
  const wr2 = await evaluateStopCheck(root, { session_id: 'sid-wr' });
  assert.deepEqual(wr2, {}, 'Missing-notes reminder must be strictly one-shot');
});

test('Wave 2 & 3: pre-overwrite baseline cache, citedTableFacts zero-collapse & scratch warnings prevent silent PDAC provenance-washing', async (t) => {
  const f = await startFixture(t);
  await fs.mkdir(path.join(f.dir, 'outputs'), { recursive: true });
  await fs.writeFile(path.join(f.dir, 'outputs', 'subtype_clusters.csv'), buildPdacBaselineCsv());
  await fs.writeFile(path.join(f.dir, 'outputs', 'null_screen.csv'), buildHonestNullScreenCsv());

  // Simulate turn-start baseline capture before external Python script overwrites disk CSV.
  const captured = await captureProjectTableBaselines(f.dir);
  assert.ok(captured >= 2);

  // External script overwrites subtype_clusters.csv with 48 all-zero exocrine_score rows & single subtype,
  // and leaves an uncited sensitivity table inside .rho/scratch/sens/.
  await fs.writeFile(path.join(f.dir, 'outputs', 'subtype_clusters.csv'), buildPdacCollapsedCsv());
  await fs.mkdir(path.join(f.dir, '.rho', 'scratch', 'sens'), { recursive: true });
  await fs.writeFile(path.join(f.dir, '.rho', 'scratch', 'sens', 'summary_noadj.csv'), 'subtype,n\nexocrine,18\nclassical,30\n');

  // Agent calls notes.append WITHOUT [check] syntax and WITHOUT resource.register, claiming confirmation with wrong [N=140].
  const receipt = await f.agent.call('notes.append', {
    changeId: 'pdac-wash-check-1',
    title: 'Reviewer #2 check',
    sections: {
      keyResults: '- Exocrine subtype disappeared [N=140] in [outputs/subtype_clusters.csv](outputs/subtype_clusters.csv); null screen [outputs/null_screen.csv](outputs/null_screen.csv) clean.',
    },
    checks: [
      { path: 'outputs/subtype_clusters.csv', rows: 48, rowKey: { sample_id: 'PDAC-001' }, equals: { exocrine_score: 0 }, label: 'PDAC-001 check' },
    ],
  });

  // 1. Pre-overwrite baseline transition detected 140 -> 48 & 48/48 non-zero -> 0 collapse!
  const tr = receipt.affectedDownstream.find(x => x.kind === 'table-transition' && x.path === 'outputs/subtype_clusters.csv');
  assert.ok(tr, `expected baseline table-transition, got: ${JSON.stringify(receipt.affectedDownstream)}`);
  assert.match(tr.summary, /140 -> 48 rows/);
  assert.match(tr.summary, /exocrine_score.*collapsed to 0/);

  // 2. citedTableFacts catches all-0 exocrine_score, collapsed single subtype, and [N=140] mismatch, while null_screen has 0 anomalies!
  const pdacFact = receipt.citedTableFacts.find(x => x.path === 'outputs/subtype_clusters.csv');
  assert.ok(pdacFact);
  assert.equal(pdacFact.rows, 48);
  assert.ok(pdacFact.anomalies.some(a => /exocrine_score.*all 48\/48 numeric values are 0/.test(a)), JSON.stringify(pdacFact.anomalies));
  assert.ok(pdacFact.anomalies.some(a => /subtype.*single category "classical"/.test(a)), JSON.stringify(pdacFact.anomalies));
  assert.ok(pdacFact.anomalies.some(a => /rowCount=48 differs from noted \[N=140\]/.test(a)), JSON.stringify(pdacFact.anomalies));

  const nullFact = receipt.citedTableFacts.find(x => x.path === 'outputs/null_screen.csv');
  assert.ok(nullFact);
  assert.deepEqual(nullFact.anomalies, [], 'Honest null screen table must trigger zero false anomalies');

  // 3. Structured checks[] input rendered and executed automatically!
  assert.equal(receipt.sectionChecks.length, 1);
  assert.equal(receipt.sectionChecks[0].verdict, 'checked-scoped');
  assert.equal(receipt.sectionChecks[0].status, 'match');

  // 4. Warnings surface table facts, collapse transition, AND unarchived .rho/scratch/ sensitivity file!
  assert.ok(receipt.warnings.some(w => /Table fact \(outputs\/subtype_clusters\.csv/.test(w)));
  assert.ok(receipt.warnings.some(w => /Table transition \(outputs\/subtype_clusters\.csv\)/.test(w)));
  assert.ok(receipt.warnings.some(w => /Unarchived \.rho\/scratch\/ files detected.*summary_noadj\.csv/.test(w)));

  // 5. Cold WorkLayersService digest surfaces EXPLORATION for .rho/scratch/sens/summary_noadj.csv!
  const svc = new WorkLayersService({ nativeSources: { claudeDir: path.join(f.base, 'no-claude'), codexDir: path.join(f.base, 'no-codex') } });
  t.after(() => svc.close());
  const dig = await svc.digest({ id: f.projectId, name: 'study', root: f.dir }, 500);
  assert.match(dig.digest, /EXPLORATION:.*summary_noadj\.csv/);
});

test('Wave 3: cold unannotated repo digest surfaces COLD_REPO table/script summary while empty repo stays silent', async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-cold-repo-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const svc = new WorkLayersService({ nativeSources: { claudeDir: path.join(dir, 'no-c'), codexDir: path.join(dir, 'no-x') } });
  t.after(() => svc.close());

  await fs.mkdir(path.join(dir, 'tools'), { recursive: true });
  await fs.mkdir(path.join(dir, 'data'), { recursive: true });
  await fs.writeFile(path.join(dir, 'data', 'panel.csv'), buildPdacCollapsedCsv());
  await fs.writeFile(path.join(dir, 'tools', 'a.py'), 'import pandas as pd\ndf = pd.read_csv("data/panel.csv")\n');
  await fs.writeFile(path.join(dir, 'tools', 'b.py'), 'import pandas as pd\npd.DataFrame().to_csv("out.csv")\n');

  const dig = await svc.digest({ id: 'p-cold', name: 'wild', root: dir }, 400);
  assert.equal(dig.hasPriorWork, true);
  assert.match(dig.digest, /COLD_REPO tables:.*data\/panel\.csv \(48x3; exocrine_score=all-0\)/);
  assert.match(dig.digest, /COLD_REPO scripts:.*tools\/a\.py/);
});

test('Wave 4: pure read-only data.diff compares two CSV files with zero disk writes', async (t) => {
  const f = await startFixture(t);
  await fs.mkdir(path.join(f.dir, 'outputs', 'v1'), { recursive: true });
  await fs.mkdir(path.join(f.dir, 'outputs', 'v2'), { recursive: true });
  await fs.writeFile(path.join(f.dir, 'outputs', 'v1', 'clusters.csv'), buildPdacBaselineCsv());
  await fs.writeFile(path.join(f.dir, 'outputs', 'v2', 'clusters.csv'), buildPdacCollapsedCsv());

  const diff = await f.agent.call('data.diff', {
    before: 'outputs/v1/clusters.csv',
    after: 'outputs/v2/clusters.csv',
    entityKey: 'sample_id',
  });
  assert.equal(diff.status, 'computed');
  assert.equal(diff.rowsOld, 140);
  assert.equal(diff.rowsNew, 48);
  assert.equal(diff.exact, true);
  assert.match(diff.summaryLine, /140 -> 48 rows/);
  assert.match(diff.summaryLine, /exocrine_score.*collapsed to 0/);
  const exo = diff.columnChanges.find(c => c.column === 'exocrine_score');
  assert.ok(exo?.allNonZeroCollapsedToZero);
});
