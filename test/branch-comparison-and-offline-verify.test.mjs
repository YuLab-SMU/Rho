import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { digest } from '@rho-workspace/plugin-contracts';
import { Files } from '@rho-workspace/plugin-files';

const DIST_DIR = process.env.RHO_TEST_DIST_DIR
  ? path.resolve(process.env.RHO_TEST_DIST_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');

const distUrl = rel => pathToFileURL(path.join(DIST_DIR, rel)).href;
const {
  compareRuns,
  compareBranchResults,
  compareNoteBranchRound,
  compareVariableSnapshots,
  buildSharedWorkspaceBoundary,
} = await import(distUrl('graph/run-comparison.js'));
const {
  EvidenceExporter,
  verifyEvidence,
  verifyEvidenceBundleOffline,
} = await import(distUrl('evidence-export.js'));
const CLI_PATH = path.join(DIST_DIR, 'cli.js');

// --- Minimal deterministic pure-JS ZIP writer (no external zip binary required) ---

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries, { deflate = true } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, method: forcedMethod, externalAttr = 0 } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const method = forcedMethod ?? (deflate ? 8 : 0);
    const payload = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const sum = crc32(raw);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    locals.push(local, payload);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x031e, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(sum, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(externalAttr >>> 0, 38);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    centrals.push(cd);

    offset += local.length + payload.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

async function zipDirectoryToFile(dirPath, zipPath, prefix = '') {
  const entries = [];
  async function walk(cur, relBase) {
    const items = await fs.readdir(cur, { withFileTypes: true });
    for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(cur, item.name);
      const rel = relBase ? `${relBase}/${item.name}` : item.name;
      if (item.isDirectory()) await walk(full, rel);
      else if (item.isFile()) entries.push({ name: prefix + rel, data: await fs.readFile(full) });
    }
  }
  await walk(dirPath, '');
  await fs.writeFile(zipPath, buildZipBuffer(entries));
}

function runCliOffline(args) {
  const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '',
      HOME: os.tmpdir(),
      // Intentionally unset proxy / Rho service env vars so no daemon or network is contacted.
      RHO_PROJECTS_DIR: '',
      RHO_STATE_DIR: '',
    },
    timeout: 30_000,
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

async function listTreeSnapshot(dirPath) {
  const out = [];
  async function walk(cur, relBase) {
    const items = await fs.readdir(cur, { withFileTypes: true });
    for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(cur, item.name);
      const rel = relBase ? `${relBase}/${item.name}` : item.name;
      if (item.isDirectory()) await walk(full, rel);
      else {
        const bytes = await fs.readFile(full);
        out.push(`${rel}:${bytes.length}:${digest(bytes)}`);
      }
    }
  }
  await walk(dirPath, '');
  return out;
}

// --- Fixture builders for evidence.export, workspace.export, and run-export ---

async function buildEvidenceExportFixture(root, {
  exportId = 'ev-clean',
  filesMap,
  decisions = [],
  threadMessages,
  extraRefs = [],
}) {
  const files = new Files(root, 'proj-wp17');
  const captured = [];
  for (const [relPath, content] of Object.entries(filesMap)) {
    const full = path.join(root, relPath);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
    const res = await files.capture(relPath);
    captured.push({ relPath, resource: res });
  }
  const refs = [...captured.map(c => ({ id: c.resource.id, version: c.resource.version })), ...extraRefs];
  const thread = {
    annotationId: 'review-1',
    version: 1,
    anchor: { kind: 'resource', resource: refs[0] },
    messages: threadMessages ?? [
      { author: 'person:local', draft: { text: 'Please verify these findings offline.' }, resources: refs },
    ],
    decisions,
  };
  const exporter = new EvidenceExporter(root, {
    thread: async () => thread,
    resources: () => files.list(),
    bytes: r => files.bytes(r),
    observations: async () => ({ turns: [], omitted: 0 }),
  });
  const preview = await exporter.preview('review-1');
  const exported = await exporter.export({ annotationId: 'review-1', exportId, expectedDigest: preview.digest });
  return { target: path.join(root, exported.destination), captured, exported, preview };
}

async function buildWorkspaceExportFixture(dir, {
  documents = [],
  resources = [],
  annotations = [],
  boundSnapshots,
  omitArtifactPaths = [],
} = {}) {
  await fs.mkdir(path.join(dir, 'artifacts'), { recursive: true });
  const wsResources = [];
  const inventory = [];
  for (let i = 0; i < resources.length; i++) {
    const item = resources[i];
    const data = Buffer.from(item.content, 'utf8');
    const ver = item.version ?? digest(data);
    const id = item.id ?? digest(`${item.path}#${i}`);
    const relArtifact = `artifacts/${id}-${ver}`;
    wsResources.push({
      id,
      version: ver,
      path: item.path,
      bytes: data.length,
      kind: item.kind ?? (/\.(?:csv|tsv)$/i.test(item.path) ? 'table' : 'file'),
      provenance: {
        source: 'captured',
        originalPath: item.path,
        ...(item.provenanceInputs ? { inputs: item.provenanceInputs } : {}),
      },
      coverage: { observedAt: item.observedAt ?? `2026-12-2${i}T00:00:00.000Z` },
    });
    if (!omitArtifactPaths.includes(relArtifact) && !item.omitArtifact) {
      await fs.writeFile(path.join(dir, relArtifact), data);
    }
    inventory.push({ path: relArtifact, bytes: data.length, sha256: ver, resource: id });
  }
  const workspace = {
    schemaVersion: 3,
    sourceProjectId: 'proj-ws-wp17',
    acknowledgedAt: '2026-12-29T00:00:00.000Z',
    documents: documents.map((d, i) => ({
      id: d.id ?? digest(`doc:${d.path}:${i}`),
      path: d.path,
      content: d.content,
      version: d.version ?? 1,
      dirty: Boolean(d.dirty),
      diskDigest: digest(d.content),
    })),
    resources: wsResources,
    compositions: [],
    selection: null,
    capabilities: { schemaVersion: 1, version: 1, enabled: [], receipts: [] },
    interactions: [],
    annotations,
    contexts: [],
  };
  const wsBytes = Buffer.from(JSON.stringify(workspace, null, 2) + '\n', 'utf8');
  await fs.writeFile(path.join(dir, 'workspace.json'), wsBytes);
  inventory.unshift({ path: 'workspace.json', bytes: wsBytes.length, sha256: digest(wsBytes) });
  const manifest = {
    schemaVersion: 3,
    complete: true,
    exportedAt: '2026-12-29T00:00:00.000Z',
    sourceProjectId: 'proj-ws-wp17',
    inventory,
    ...(boundSnapshots ? { boundSnapshots } : {}),
    scope: 'Acknowledged drafts, resource bytes/provenance, selections and composition intent. No native execution is replayed.',
  };
  await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { dir, manifest, workspace, inventory };
}

async function buildRunExportFixture(dir, { scriptText, tableCsv, notesMd, partial = false }) {
  await fs.mkdir(path.join(dir, 'script'), { recursive: true });
  await fs.mkdir(path.join(dir, 'outputs'), { recursive: true });
  const scriptBuf = Buffer.from(scriptText, 'utf8');
  const csvBuf = Buffer.from(tableCsv, 'utf8');
  await fs.writeFile(path.join(dir, 'script/analysis.R'), scriptBuf);
  await fs.writeFile(path.join(dir, 'outputs/summary.csv'), csvBuf);
  const files = [
    { role: 'script', path: 'analysis.R', state: 'exported', file: 'script/analysis.R', bytes: scriptBuf.length, sha256: digest(scriptBuf), check: 'the code this run recorded' },
    { role: 'output', path: 'results/summary.csv', state: 'exported', file: 'outputs/summary.csv', bytes: csvBuf.length, sha256: digest(csvBuf), check: 'matches the inventory the run wrote' },
  ];
  if (notesMd) {
    const notesBuf = Buffer.from(notesMd, 'utf8');
    await fs.writeFile(path.join(dir, 'outputs/project-notes.md'), notesBuf);
    files.push({ role: 'output', path: 'project-notes.md', state: 'exported', file: 'outputs/project-notes.md', bytes: notesBuf.length, sha256: digest(notesBuf), check: 'matches the inventory the run wrote' });
  }
  if (partial) {
    files.push({ role: 'output', path: 'results/missing.csv', state: 'not-written', reason: 'The run declared this file but did not write it.' });
  }
  const provenance = {
    schemaVersion: 1,
    complete: true,
    exportedAt: '2026-12-29T00:00:00.000Z',
    project: { id: 'p1', name: 'wp17-run' },
    run: { operationId: 'op-1', action: 'r.execute', actionVersion: '0.2.0', submittedBy: 'Agent', acceptedAt: '2026-12-29T00:00:00.000Z', execution: 'completed', exit: 'code 0', repairOf: null },
    script: { path: 'analysis.R', sha256: digest(scriptBuf) },
    args: [],
    inputs: [],
    partial,
    files,
    checks: { scope: 'No run establishes that a statistical result is correct.' },
  };
  await fs.writeFile(path.join(dir, 'PROVENANCE.md'), '# op-1\n');
  await fs.writeFile(path.join(dir, 'provenance.json'), JSON.stringify(provenance, null, 2) + '\n');
  return { dir, provenance };
}

// ============================================================================
// 1. Honest Multi-Version / Branch Comparison with Shared-State Disclosure
// ============================================================================

test('compareBranchResults integrates WP-04/WP-10 table diffs, variable snapshots and mandatory shared-workspace disclosure without sandbox claims', () => {
  const v1Csv = [
    'gene,score,effect,bias',
    'KRAS,0.0581428,1.25,-0.0',
    'TP53,0.4120000,-0.80,0.10',
    'EGFR,0.1200000,0.40,0.00',
  ].join('\n') + '\n';
  const v2Csv = [
    'gene,score,effect,bias',
    'KRAS,0,1.25,0',
    'TP53,0,0.85,0.10',
    'EGFR,0,0.40,0.00',
  ].join('\n') + '\n';

  const result = compareBranchResults(
    {
      id: 'run-alpha-005',
      label: 'Baseline (alpha=0.05)',
      kind: 'run',
      tables: [{ path: 'results/summary.csv', version: 'v1', bytes: v1Csv, entityKey: 'gene' }],
      variables: { alpha: 0.05, score_kras: '0.058', bias: '-0.0', method: 'ols', legacy_only: 1 },
      inputFiles: ['data/cohort.csv', 'helpers/calc.R', 'data/left-only.csv'],
      mutableDirectories: ['results', 'scratch'],
    },
    {
      id: 'run-alpha-001',
      label: 'Strict (alpha=0.01)',
      kind: 'run',
      tables: [{ path: 'results/summary.csv', version: 'v2', bytes: v2Csv, entityKey: 'gene' }],
      variables: { alpha: 0.01, score_kras: '0.0581428', bias: '0', method: 'robust', strict_only: true },
      inputFiles: ['data/cohort.csv', 'helpers/calc.R', 'data/right-only.csv'],
      mutableDirectories: ['results', 'scratch'],
    },
    {
      includeRowChanges: true,
      targetsByPath: {
        'results/summary.csv': [{ keyColumn: 'gene', rowKeys: ['KRAS', 'TP53'], columns: ['score', 'effect'] }],
      },
    },
  );

  assert.equal(result.hasOutputChanges, true);
  assert.equal(result.tableComparisons.length, 1);
  const [tbl] = result.tableComparisons;
  assert.equal(tbl.presence, 'both');
  assert.equal(tbl.changed, true);
  assert.equal(tbl.transition.status, 'computed');
  assert.equal(tbl.transition.keyBasis, 'registered');
  assert.equal(tbl.diff?.rowsOld, 3);
  assert.equal(tbl.diff?.rowsNew, 3);
  assert.equal(tbl.diff?.changedRows, 3);
  // WP-04 / WP-10 catches both all-non-zero-to-zero collapse on `score` and sign flip on `effect`
  const scoreCol = tbl.transition.columnChanges.find(c => c.column === 'score');
  assert.equal(scoreCol?.allNonZeroCollapsedToZero, true);
  assert.equal(scoreCol?.nonZeroToZero, 3);
  const effectCol = tbl.transition.columnChanges.find(c => c.column === 'effect');
  assert.equal(effectCol?.strictSignFlip, 1);
  assert.ok(tbl.transition.targetedRowChanges?.some(r => r.rowKey === 'TP53' && r.column === 'effect' && r.changeKind === 'strict-sign-flip'));

  // WP-01 variable snapshot comparison
  const vars = result.variableComparison;
  assert.equal(vars.entries.find(e => e.name === 'bias')?.status, 'unchanged');
  assert.equal(vars.entries.find(e => e.name === 'score_kras')?.matchKind, 'rounded');
  assert.equal(vars.entries.find(e => e.name === 'score_kras')?.before, '0.058');
  assert.equal(vars.entries.find(e => e.name === 'score_kras')?.after, '0.0581428');
  assert.equal(vars.entries.find(e => e.name === 'alpha')?.status, 'changed');
  assert.equal(vars.entries.find(e => e.name === 'legacy_only')?.status, 'removed');
  assert.equal(vars.entries.find(e => e.name === 'strict_only')?.status, 'added');

  // Mandatory shared-workspace disclosure (NEVER claims sandbox / isolated trial / zero disk side effects)
  assert.equal(result.sharedWorkspaceBoundary.isolationStatus, 'unisolated-shared-workspace');
  assert.deepEqual(result.unisolatedState, result.sharedWorkspaceBoundary);
  assert.deepEqual(result.sharedWorkspaceBoundary.sharedInputFiles, ['data/cohort.csv', 'helpers/calc.R']);
  assert.ok(result.sharedWorkspaceBoundary.sharedMutableDirectories.includes('.'));
  assert.ok(result.sharedWorkspaceBoundary.sharedMutableDirectories.includes('results'));
  assert.ok(result.sharedWorkspaceBoundary.sharedMutableDirectories.includes('scratch'));
  assert.deepEqual(result.sharedWorkspaceBoundary.sharedMutableFiles, ['results/summary.csv']);
  assert.match(result.sharedWorkspaceBoundary.disclosure, /shared project directory/i);
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /\bsandbox(?:ed)?\b|\bisolated trial\b|\bzero disk side effects\b/i);
});

test('compareNoteBranchRound compares note-branches with table diffs and preserves legacy compareRuns backward compatibility', () => {
  const round = {
    branches: [
      {
        changeId: 'branch-a',
        label: 'Trim 0.1',
        author: 'agent:a',
        at: '2026-12-29T01:00:00Z',
        changes: [{ line: 12, before: '- Mean: 1.0', text: '- Mean: 1.2 in `results/out.csv`' }],
        sources: [{ id: 'src1', version: 'v1', path: 'data/input.csv' }],
      },
      {
        changeId: 'branch-b',
        label: 'Trim 0.2',
        author: 'agent:b',
        at: '2026-12-29T01:05:00Z',
        changes: [{ line: 12, before: '- Mean: 1.0', text: '- Mean: 1.5 in `results/out.csv`' }],
        sources: [{ id: 'src1', version: 'v1', path: 'data/input.csv' }],
      },
    ],
  };

  const compared = compareNoteBranchRound(round, {
    'branch-a': { tables: [{ path: 'results/out.csv', bytes: 'id,mean\ns1,1.2\n', entityKey: 'id' }], variables: { trim: 0.1 } },
    'branch-b': { tables: [{ path: 'results/out.csv', bytes: 'id,mean\ns1,1.5\n', entityKey: 'id' }], variables: { trim: 0.2 } },
  });

  assert.equal(compared.comparisons.length, 1);
  const pair = compared.comparisons[0];
  assert.equal(pair.noteLineDiffs.length, 1);
  assert.equal(pair.noteLineDiffs[0].status, 'conflict');
  assert.equal(pair.tableComparisons[0].transition.status, 'computed');
  assert.equal(pair.sharedWorkspaceBoundary.isolationStatus, 'unisolated-shared-workspace');
  assert.deepEqual(pair.sharedWorkspaceBoundary.sharedInputFiles, ['data/input.csv']);
  assert.equal(compared.sharedWorkspaceBoundary.isolationStatus, 'unisolated-shared-workspace');
  assert.doesNotMatch(JSON.stringify(compared), /\bsandbox(?:ed)?\b|\bisolated trial\b|\bzero disk side effects\b/i);

  // Existing compareRuns compatibility check
  const sha1 = digest('v1'), sha2 = digest('v2');
  const baseEv = {
    checkedAt: '2026-12-29T00:00:00Z', manifestDigest: digest('m'), scriptSha256: digest('s'),
    codeSha256: digest('c'), executorConfigSha256: digest('e'), inputs: [],
    outputs: [{ path: 'result.csv', bytes: 2, sha256: sha1 }], report: 'unknown', runtime: null,
  };
  const runA = { key: 'k', operationId: 'op-a', requestId: 'req-1', acceptedAt: '2026-12-29T00:00:00Z', evidence: baseEv };
  const runB = { key: 'k', operationId: 'op-b', requestId: 'req-2', acceptedAt: '2026-12-29T00:01:00Z', evidence: { ...baseEv, outputs: [{ path: 'result.csv', bytes: 2, sha256: sha2 }] } };
  const support = { path: 'result.csv', sha256: sha2, producer: 'unconfirmed', matches: [{ requestId: 'req-2', output: 'result.csv' }], truncated: false };
  compareRuns([runB, runA], support, 4);
  assert.equal(support.comparisons.length, 1);
  assert.equal(support.comparisons[0].outputChanged, true);
  assert.deepEqual(Object.keys(support.comparisons[0]).sort(), ['changes', 'coverage', 'from', 'output', 'outputChanged', 'to']);

  // Pure variable comparison + boundary builder direct sanity check
  const vdiff = compareVariableSnapshots({ x: '-0.0' }, { x: '0' });
  assert.equal(vdiff.unchangedCount, 1);
  const boundary = buildSharedWorkspaceBoundary({ id: 'a' }, { id: 'b' });
  assert.equal(boundary.isolationStatus, 'unisolated-shared-workspace');
  assert.deepEqual(boundary.sharedMutableDirectories, ['.']);
});

// ============================================================================
// 2. Offline CLI & Unified Verifier across evidence.export, workspace.export, run-export & ZIPs
// ============================================================================

test('CLI --verify-evidence verifies clean evidence.export offline (exit 0) with exact, rounded (raw actual preserved), -0.0 === 0, @param, and zero disk writes', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp17-ev-clean-'));
  try {
    const csv = [
      'gene,score,bias,n',
      'KRAS,0.0581428,0,42',
      'TP53,0.4120000,0.0,18',
    ].join('\n') + '\n';
    const script = 'alpha <- 0.05\nwrite.csv(df, "results/summary.csv")\n';
    const notes = [
      '## Differential Analysis',
      '### Key Results',
      '- KRAS reached score=0.058, bias=-0.0, n=42 (alpha=0.05) in `results/summary.csv` and `analysis.R` [check gene=KRAS, score=0.058, bias=-0.0, n=42, @rows=2, @param(alpha)=0.05]',
    ].join('\n') + '\n';

    const { target } = await buildEvidenceExportFixture(root, {
      filesMap: {
        'results/summary.csv': csv,
        'analysis.R': script,
        'project-notes.md': notes,
      },
    });
    const beforeTree = await listTreeSnapshot(target);

    // 1. Legacy verifyEvidence remains 100% backward compatible
    assert.equal((await verifyEvidence(target)).verified, true);

    // 2. Subprocess CLI --verify-evidence --json (offline, no daemon, no R/Python)
    const cli = runCliOffline(['--verify-evidence', target, '--json']);
    assert.equal(cli.status, 0, `stderr=${cli.stderr}\nstdout=${cli.stdout}`);
    const report = JSON.parse(cli.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.offline, true);
    assert.equal(report.bundleKind, 'evidence-export');
    assert.equal(report.sourceKind, 'directory');
    assert.equal(report.verdict, 'verified-scoped');
    assert.equal(report.exitCode, 0);
    assert.equal(report.integrityStatus, 'ok');
    assert.equal(report.integrity.tamperedCount, 0);
    assert.equal(report.findings.checkedScopedCount, 1);
    assert.equal(report.findings.conflictCount, 0);
    assert.equal(report.findings.incompleteCount, 0);
    const fields = report.findings.items[0].check.fields;
    const scoreField = fields.find(f => f.field === 'score');
    assert.equal(scoreField.matchKind, 'rounded');
    assert.equal(scoreField.reported, '0.058');
    assert.equal(scoreField.actual, '0.0581428', 'raw actual value must be preserved');
    assert.equal(scoreField.reportedScale, 3);
    const biasField = fields.find(f => f.field === 'bias');
    assert.equal(biasField.matchKind, 'exact', '-0.0 must match 0 as exact');
    assert.equal(fields.find(f => f.field === 'n').matchKind, 'exact');
    assert.equal(fields.find(f => f.field === '@rows').matchKind, 'exact');
    assert.equal(fields.find(f => f.field === '@param(alpha)').matchKind, 'exact');

    // 3. Zero disk writes inside bundle directory
    const afterTree = await listTreeSnapshot(target);
    assert.deepEqual(afterTree, beforeTree);

    // 4. Human-readable output + verify-evidence subcommand alias + --help
    const human = runCliOffline(['verify-evidence', target]);
    assert.equal(human.status, 0);
    assert.match(human.stdout, /verified-scoped/);
    assert.match(human.stdout, /evidence-export/);
    assert.match(human.stdout, /score: rounded \(reported=0\.058, actual=0\.0581428\)/);
    const help = runCliOffline(['--help']);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /--verify-evidence/);

    // 5. Same evidence.export packaged into an in-memory-verified ZIP (with wrapper folder)
    const zipPath = path.join(root, 'evidence-bundle.zip');
    await zipDirectoryToFile(target, zipPath, 'exported-bundle/');
    const zipCli = runCliOffline(['--verify-evidence', zipPath, '--json']);
    assert.equal(zipCli.status, 0, zipCli.stderr);
    const zipReport = JSON.parse(zipCli.stdout);
    assert.equal(zipReport.bundleKind, 'evidence-export');
    assert.equal(zipReport.sourceKind, 'zip');
    assert.equal(zipReport.verdict, 'verified-scoped');
    assert.equal(zipReport.findings.roundedFieldsCount, 1);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('CLI --verify-evidence verifies workspace.export (directory + ZIP) and run-export offline with two-version table transitions', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp17-ws-clean-'));
  try {
    const wsDir = path.join(root, 'ws-export');
    const v1Csv = 'gene,score\nKRAS,0.1200000\nTP53,0.4120000\n';
    const v2Csv = 'gene,score\nKRAS,0.0581428\nTP53,0.4120000\n';
    const notes = [
      '## Cohort Review',
      '### Key Results',
      '- KRAS score is 0.058 in `results/summary.csv` with alpha 0.05 in `analysis.R` [check gene=KRAS, score=0.058, @param(alpha)=0.05]',
    ].join('\n') + '\n';

    await buildWorkspaceExportFixture(wsDir, {
      documents: [
        { path: 'project-notes.md', content: notes },
        { path: 'analysis.R', content: 'alpha <- 0.05\n' },
      ],
      resources: [
        { path: 'results/summary.csv', content: v1Csv, observedAt: '2026-12-28T10:00:00.000Z' },
        { path: 'results/summary.csv', content: v2Csv, observedAt: '2026-12-29T10:00:00.000Z' },
      ],
    });

    const cliDir = runCliOffline(['--verify-evidence', wsDir, '--json']);
    assert.equal(cliDir.status, 0, `${cliDir.stderr}\n${cliDir.stdout}`);
    const rep = JSON.parse(cliDir.stdout);
    assert.equal(rep.bundleKind, 'workspace-export');
    assert.equal(rep.verdict, 'verified-scoped');
    assert.equal(rep.integrityStatus, 'ok');
    assert.equal(rep.findings.checkedScopedCount, 1);
    assert.equal(rep.findings.items[0].check.fields.find(f => f.field === 'score').actual, '0.0581428');
    assert.equal(rep.tableTransitions.length, 1);
    assert.equal(rep.tableTransitions[0].status, 'computed');
    assert.equal(rep.tableTransitions[0].changedRows, 1);
    assert.ok(rep.tableTransitions[0].targetedRowChanges?.some(c => c.rowKey === 'KRAS' && c.column === 'score'));

    // Also verify workspace.export as a deflated ZIP archive (zero extraction to disk)
    const wsZip = path.join(root, 'workspace-export.zip');
    await zipDirectoryToFile(wsDir, wsZip);
    const cliZip = runCliOffline(['--verify-evidence', wsZip, '--json']);
    assert.equal(cliZip.status, 0, cliZip.stderr);
    const zipRep = JSON.parse(cliZip.stdout);
    assert.equal(zipRep.bundleKind, 'workspace-export');
    assert.equal(zipRep.sourceKind, 'zip');
    assert.equal(zipRep.verdict, 'verified-scoped');
    assert.equal(zipRep.tableTransitions[0].status, 'computed');

    // Also verify run-export (provenance.json), both directory and ZIP, plus partial run-export -> incomplete (exit 2)
    const runDir = path.join(root, 'run-export');
    await buildRunExportFixture(runDir, {
      scriptText: 'alpha <- 0.05\n',
      tableCsv: v2Csv,
      notesMd: notes,
    });
    const runCli = runCliOffline(['--verify-evidence', runDir, '--json']);
    assert.equal(runCli.status, 0, `${runCli.stderr}\n${runCli.stdout}`);
    const runRep = JSON.parse(runCli.stdout);
    assert.equal(runRep.bundleKind, 'run-export');
    assert.equal(runRep.verdict, 'verified-scoped');
    assert.equal(runRep.findings.checkedScopedCount, 1);

    const runZip = path.join(root, 'run-export.zip');
    await zipDirectoryToFile(runDir, runZip);
    const runZipCli = runCliOffline(['--verify-evidence', runZip, '--json']);
    assert.equal(runZipCli.status, 0, runZipCli.stderr);
    assert.equal(JSON.parse(runZipCli.stdout).bundleKind, 'run-export');

    const partialRunDir = path.join(root, 'run-export-partial');
    await buildRunExportFixture(partialRunDir, {
      scriptText: 'alpha <- 0.05\n',
      tableCsv: v2Csv,
      partial: true,
    });
    const partialRunCli = runCliOffline(['--verify-evidence', partialRunDir, '--json']);
    assert.equal(partialRunCli.status, 2);
    assert.equal(JSON.parse(partialRunCli.stdout).verdict, 'incomplete');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('1-byte tamper detection returns conflict/tampered (exit 1) naming the exact tampered file across both evidence.export and workspace.export', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp17-tamper-'));
  try {
    // A. evidence.export 1-byte same-length tamper
    const evRoot = path.join(root, 'ev');
    await fs.mkdir(evRoot, { recursive: true });
    const { target: evTarget } = await buildEvidenceExportFixture(evRoot, {
      filesMap: {
        'results/summary.csv': 'gene,score\nKRAS,0.058\n',
        'project-notes.md': '## R\n### Key Results\n- KRAS score 0.058 in `results/summary.csv` [check gene=KRAS, score=0.058]\n',
      },
    });
    const evManifest = JSON.parse(await fs.readFile(path.join(evTarget, 'evidence.json'), 'utf8'));
    const csvItem = evManifest.inventory.find(i => i.path.endsWith('.csv'));
    const evCsvPath = path.join(evTarget, csvItem.path);
    const origBytes = await fs.readFile(evCsvPath, 'utf8');
    const flipped = origBytes.replace('0.058', '0.059'); // exact 1-byte flip, identical file size!
    assert.equal(Buffer.byteLength(flipped), Buffer.byteLength(origBytes));
    await fs.writeFile(evCsvPath, flipped);

    const evCli = runCliOffline(['--verify-evidence', evTarget, '--json']);
    assert.equal(evCli.status, 1);
    const evRep = JSON.parse(evCli.stdout);
    assert.equal(evRep.verdict, 'conflict');
    assert.equal(evRep.integrityStatus, 'tampered');
    assert.deepEqual(evRep.integrity.tamperedFiles, [csvItem.path]);

    // B. workspace.export 1-byte tamper
    const wsDir = path.join(root, 'ws');
    const { inventory } = await buildWorkspaceExportFixture(wsDir, {
      documents: [{ path: 'project-notes.md', content: '## R\n### Key Results\n- KRAS score 0.058 in `results/summary.csv` [check gene=KRAS, score=0.058]\n' }],
      resources: [{ path: 'results/summary.csv', content: 'gene,score\nKRAS,0.058\n' }],
    });
    const art = inventory.find(i => i.path.startsWith('artifacts/'));
    const wsArtPath = path.join(wsDir, art.path);
    const wsOrig = await fs.readFile(wsArtPath, 'utf8');
    await fs.writeFile(wsArtPath, wsOrig.replace('8', '7'));

    const wsCli = runCliOffline(['--verify-evidence', wsDir, '--json']);
    assert.equal(wsCli.status, 1);
    const wsRep = JSON.parse(wsCli.stdout);
    assert.equal(wsRep.bundleKind, 'workspace-export');
    assert.equal(wsRep.verdict, 'conflict');
    assert.equal(wsRep.integrityStatus, 'tampered');
    assert.deepEqual(wsRep.integrity.tamperedFiles, [art.path]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('conflicting [check] field returns conflict (exit 1) naming exact field, reported value and actual value', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp17-conflict-'));
  try {
    const wsDir = path.join(root, 'ws-conflict');
    await buildWorkspaceExportFixture(wsDir, {
      documents: [{
        path: 'project-notes.md',
        content: '## Results\n### Key Results\n- TP53 score was 0.912 in `results/summary.csv` [check gene=TP53, score=0.912]\n',
      }],
      resources: [{ path: 'results/summary.csv', content: 'gene,score\nTP53,0.412\n' }],
    });

    const cli = runCliOffline(['--verify-evidence', wsDir, '--json']);
    assert.equal(cli.status, 1);
    const rep = JSON.parse(cli.stdout);
    assert.equal(rep.verdict, 'conflict');
    assert.equal(rep.integrityStatus, 'ok');
    assert.equal(rep.findings.conflictCount, 1);
    const field = rep.findings.items[0].check.fields.find(f => f.field === 'score');
    assert.equal(field.matchKind, 'conflict');
    assert.equal(field.reported, '0.912');
    assert.equal(field.actual, '0.412');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('partial coverage (Bike-style multi-clause finding), dynamic @param, and missing historical snapshot return incomplete (exit 2)', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp17-incomplete-'));
  try {
    // 1. Bike-style multi-clause partial coverage in evidence.export
    const evBikeRoot = path.join(root, 'ev-bike');
    await fs.mkdir(evBikeRoot, { recursive: true });
    const ridesCsv = 'ride_id,user_type\nr1,member\nr2,member\nr3,casual\n';
    const { target: bikeTarget } = await buildEvidenceExportFixture(evBikeRoot, {
      filesMap: {
        'rides.csv': ridesCsv,
        'project-notes.md': '## Bike\n### Key Results\n- Recorded 3 total rides (2 member, 1 casual) in `rides.csv` [check @rows=3]\n',
      },
    });
    const bikeCli = runCliOffline(['--verify-evidence', bikeTarget, '--json']);
    assert.equal(bikeCli.status, 2, `${bikeCli.stderr}\n${bikeCli.stdout}`);
    const bikeRep = JSON.parse(bikeCli.stdout);
    assert.equal(bikeRep.verdict, 'incomplete');
    assert.equal(bikeRep.integrityStatus, 'ok');
    assert.equal(bikeRep.findings.conflictCount, 0);
    assert.equal(bikeRep.findings.incompleteCount, 1);
    assert.equal(bikeRep.findings.items[0].check.coverage, 'partial');
    assert.ok(bikeRep.findings.items[0].check.uncoveredClauses.some(c => /member/i.test(c)));
    assert.ok(bikeRep.findings.items[0].check.uncoveredClauses.some(c => /casual/i.test(c)));

    // 2. Dynamic @param in workspace.export -> incomplete (exit 2)
    const wsDynDir = path.join(root, 'ws-dyn');
    await buildWorkspaceExportFixture(wsDynDir, {
      documents: [
        { path: 'project-notes.md', content: '## Run\n### Key Results\n- Cutoff set to 0.05 in `analysis.R` [check @param(cutoff)=0.05]\n' },
        { path: 'analysis.R', content: 'cutoff <- compute_dynamic_cutoff(x)\n' },
      ],
    });
    const dynCli = runCliOffline(['--verify-evidence', wsDynDir, '--json']);
    assert.equal(dynCli.status, 2);
    const dynRep = JSON.parse(dynCli.stdout);
    assert.equal(dynRep.verdict, 'incomplete');
    assert.equal(dynRep.findings.items[0].check.declarations[0].extractionStatus, 'dynamic');

    // 3. Missing historical snapshot in workspace.export -> incomplete (exit 2) with historicalSnapshotUnavailable: true
    const wsHistDir = path.join(root, 'ws-missing-hist');
    const v1 = 'gene,score\nKRAS,0.10\n';
    const v2 = 'gene,score\nKRAS,0.058\n';
    await buildWorkspaceExportFixture(wsHistDir, {
      documents: [{ path: 'project-notes.md', content: '## Run\n### Key Results\n- KRAS score 0.058 in `results/summary.csv` [check gene=KRAS, score=0.058]\n' }],
      resources: [
        { path: 'results/summary.csv', content: v1, observedAt: '2026-12-28T00:00:00.000Z', omitArtifact: true },
        { path: 'results/summary.csv', content: v2, observedAt: '2026-12-29T00:00:00.000Z' },
      ],
    });
    const histCli = runCliOffline(['--verify-evidence', wsHistDir, '--json']);
    assert.equal(histCli.status, 2);
    const histRep = JSON.parse(histCli.stdout);
    assert.equal(histRep.verdict, 'incomplete');
    assert.equal(histRep.integrityStatus, 'incomplete');
    assert.ok(histRep.tableTransitions.some(t => t.path === 'results/summary.csv' && t.historicalSnapshotUnavailable === true && t.status === 'historical-snapshot-unavailable'));

    // 4. Missing historical snapshot referenced by decision in evidence.export -> incomplete (exit 2)
    const evHistRoot = path.join(root, 'ev-missing-hist');
    await fs.mkdir(evHistRoot, { recursive: true });
    const oldVer = digest('old-table-bytes');
    const { target: evHistTarget } = await buildEvidenceExportFixture(evHistRoot, {
      filesMap: {
        'results/summary.csv': v2,
        'project-notes.md': '## Run\n### Key Results\n- KRAS score 0.058 in `results/summary.csv` [check gene=KRAS, score=0.058]\n',
      },
      decisions: [{ status: 'accepted', reason: 'Approved prior snapshot', at: '2026-12-28T00:00:00Z', resources: [{ id: 'prior-table-id', version: oldVer }] }],
    });
    const evHistCli = runCliOffline(['--verify-evidence', evHistTarget, '--json']);
    assert.equal(evHistCli.status, 2, `${evHistCli.stderr}\n${evHistCli.stdout}`);
    const evHistRep = JSON.parse(evHistCli.stdout);
    assert.equal(evHistRep.verdict, 'incomplete');
    assert.ok(evHistRep.tableTransitions.some(t => t.historicalSnapshotUnavailable === true));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('zip-slip, path-traversal manifest entries, and symlinks are rejected cleanly with exit 1', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp17-security-'));
  try {
    // 1. Untrusted evidence.json manifest with path traversal
    const badEvDir = path.join(root, 'bad-ev');
    await fs.mkdir(badEvDir, { recursive: true });
    await fs.writeFile(path.join(badEvDir, 'index.html'), '<!doctype html>');
    const badManifest = {
      format: 'rho.evidence/1',
      complete: true,
      selection: { files: [] },
      inventory: [
        { path: 'index.html', bytes: 15, sha256: digest('<!doctype html>') },
        { path: '../../etc/passwd', bytes: 10, sha256: digest('0123456789') },
      ],
    };
    await fs.writeFile(path.join(badEvDir, 'evidence.json'), JSON.stringify(badManifest));
    const evCli = runCliOffline(['--verify-evidence', badEvDir, '--json']);
    assert.equal(evCli.status, 1);
    const evRep = JSON.parse(evCli.stdout);
    assert.equal(evRep.verdict, 'conflict');
    assert.equal(evRep.integrityStatus, 'tampered');
    assert.ok(evRep.securityViolations.some(v => v.includes('../../etc/passwd')));

    // 2. Untrusted workspace.export manifest with path traversal
    const badWsDir = path.join(root, 'bad-ws');
    await fs.mkdir(badWsDir, { recursive: true });
    const wsJson = JSON.stringify({ schemaVersion: 3, sourceProjectId: 'p', acknowledgedAt: '2026-12-29T00:00:00Z', documents: [], resources: [], compositions: [], selection: null });
    await fs.writeFile(path.join(badWsDir, 'workspace.json'), wsJson);
    await fs.writeFile(path.join(badWsDir, 'manifest.json'), JSON.stringify({
      schemaVersion: 3,
      complete: true,
      inventory: [
        { path: 'workspace.json', bytes: Buffer.byteLength(wsJson), sha256: digest(wsJson) },
        { path: '../secret.csv', bytes: 5, sha256: digest('12345') },
      ],
    }));
    const wsRep = await verifyEvidenceBundleOffline(badWsDir);
    assert.equal(wsRep.verdict, 'conflict');
    assert.equal(wsRep.exitCode, 1);
    assert.ok(wsRep.securityViolations.some(v => v.includes('../secret.csv')));

    // 3. Zip-slip entry inside a ZIP archive
    const zipSlipPath = path.join(root, 'zip-slip.zip');
    const zipBytes = buildZipBuffer([
      { name: 'evidence.json', data: JSON.stringify({ format: 'rho.evidence/1', complete: true, selection: { files: [] }, inventory: [] }) },
      { name: '../evil.txt', data: 'pwned' },
    ]);
    await fs.writeFile(zipSlipPath, zipBytes);
    const zipCli = runCliOffline(['--verify-evidence', zipSlipPath, '--json']);
    assert.equal(zipCli.status, 1);
    const zipRep = JSON.parse(zipCli.stdout);
    assert.equal(zipRep.verdict, 'conflict');
    assert.ok(zipRep.securityViolations.some(v => v.includes('../evil.txt')));

    // 4. Symlink inside directory bundle pointing outside
    const symDir = path.join(root, 'sym-bundle');
    const outsideFile = path.join(root, 'outside-secret.txt');
    await fs.mkdir(path.join(symDir, 'files'), { recursive: true });
    await fs.writeFile(outsideFile, 'secret');
    await fs.symlink(outsideFile, path.join(symDir, 'files/link.txt'));
    const html = '<!doctype html>';
    await fs.writeFile(path.join(symDir, 'index.html'), html);
    await fs.writeFile(path.join(symDir, 'evidence.json'), JSON.stringify({
      format: 'rho.evidence/1',
      complete: true,
      selection: { files: [] },
      inventory: [
        { path: 'index.html', bytes: html.length, sha256: digest(html) },
        { path: 'files/link.txt', bytes: 6, sha256: digest('secret') },
      ],
    }));
    const symRep = await verifyEvidenceBundleOffline(symDir);
    assert.equal(symRep.verdict, 'conflict');
    assert.equal(symRep.exitCode, 1);
    assert.ok(symRep.securityViolations.some(v => /symlink/i.test(v)));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('evidence.export retains private credential exclusion boundary intact alongside offline verification', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp17-privacy-'));
  try {
    const files = new Files(root, 'p');
    await fs.writeFile(path.join(root, 'connection.json'), '{"credential":"do-not-export"}');
    const cred = await files.capture('connection.json');
    const thread = { annotationId: 'priv', anchor: { resource: cred }, messages: [] };
    const exporter = new EvidenceExporter(root, {
      thread: async () => thread,
      resources: () => files.list(),
      bytes: r => files.bytes(r),
      observations: async () => ({ turns: [], omitted: 0 }),
    });
    const preview = await exporter.preview('priv');
    assert.equal(preview.files.length, 0);
    assert.ok(preview.gaps.some(g => g.includes('credential file excluded')));
    const exported = await exporter.export({ annotationId: 'priv', exportId: 'priv-1', expectedDigest: preview.digest });
    const target = path.join(root, exported.destination);
    const rep = await verifyEvidenceBundleOffline(target);
    assert.equal(rep.verdict, 'verified-scoped');
    assert.equal(rep.exitCode, 0);
    assert.ok(rep.manifestGaps?.some(g => g.includes('credential file excluded')));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
