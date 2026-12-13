import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';
import { parseScriptAstLineage } from '../dist/graph/ast-lineage.js';
import { evaluateStopCheck } from '../dist/graph/cli.js';
import { WorkLayersService, walkProjectFiles } from '../dist/graph/service.js';
import { WorkGraphSqliteStore, workGraphCachePath } from '../dist/graph/sqlite-store.js';

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(import.meta.dirname, '..');
const cliPath = path.join(repoRoot, 'dist', 'cli.js');

async function createBatchFiles(dir, prefix, ext, count) {
  await fs.mkdir(dir, { recursive: true });
  const CHUNK = 250;
  for (let start = 0; start < count; start += CHUNK) {
    const end = Math.min(count, start + CHUNK);
    const ops = [];
    for (let i = start; i < end; i++) {
      ops.push(fs.writeFile(path.join(dir, `${prefix}_${String(i).padStart(5, '0')}.${ext}`), ''));
    }
    await Promise.all(ops);
  }
}

test('Episode 4: 50k-file BFS walk finds scripts/results, honors .rhoignore, slices project.entries before lstat, keeps SQLite off NFS with zero stderr, and bounds stop-check', async t => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-scale50k-'));
  const cacheBase = path.join(tmpBase, 'local-cache');
  const prevCacheDir = process.env.RHO_CACHE_DIR;
  process.env.RHO_CACHE_DIR = cacheBase;
  t.after(async () => {
    if (prevCacheDir === undefined) delete process.env.RHO_CACHE_DIR;
    else process.env.RHO_CACHE_DIR = prevCacheDir;
    await fs.rm(tmpBase, { recursive: true, force: true });
  });

  const projRoot = path.join(tmpBase, 'scale-proj');
  await fs.mkdir(path.join(projRoot, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(projRoot, 'results'), { recursive: true });

  // Populate 50,000 bulk files in alphabetically-first folders + real code/results/notes.
  await createBatchFiles(path.join(projRoot, 'aligned_bam'), 'sample', 'bam', 2500);
  await createBatchFiles(path.join(projRoot, 'raw_fastq'), 'read', 'fq', 47500);
  await fs.writeFile(path.join(projRoot, 'scripts', 'analysis.R'), 'df <- read.csv("results/deg.csv")\n');
  await fs.writeFile(path.join(projRoot, 'results', 'deg.csv'), 'gene,log2fc\nTP53,2.4\nMYC,-1.8\n');
  await fs.writeFile(path.join(projRoot, 'project-notes.md'), '# Bulk RNA-seq\n\n## Differential expression\n\n- Finding: TP53 upregulated in [deg.csv](results/deg.csv).\n');

  // 1. BFS walk must NOT starve scripts/analysis.R or results/deg.csv behind 2,500 BAM files,
  // and must honestly report filesTruncated + truncatedDirs.
  const tWalk0 = performance.now();
  const walk = await walkProjectFiles({ root: projRoot });
  const walkMs = performance.now() - tWalk0;
  const walkedPaths = new Set(walk.files.map(f => f.path));
  assert.ok(walkedPaths.has('scripts/analysis.R'), 'BFS walk must discover scripts/analysis.R');
  assert.ok(walkedPaths.has('results/deg.csv'), 'BFS walk must discover results/deg.csv');
  assert.ok(walkedPaths.has('project-notes.md'), 'BFS walk must discover project-notes.md');
  assert.equal(walk.filesTruncated, true, '50k walk must honestly flag filesTruncated=true');
  assert.ok(walk.truncatedDirs.includes('aligned_bam'), `truncatedDirs should include aligned_bam: ${JSON.stringify(walk.truncatedDirs)}`);
  assert.ok(walk.truncatedDirs.includes('raw_fastq'), `truncatedDirs should include raw_fastq: ${JSON.stringify(walk.truncatedDirs)}`);
  assert.ok(walkMs < 5000, `BFS 50k walk should finish quickly (took ${walkMs.toFixed(0)}ms)`);

  // 2. WorkLayersService surfaces truncation in overview + digest AND stores SQLite outside <projectRoot>/.rho/cache/.
  const svc = new WorkLayersService();
  try {
    const ref = { id: 'p-scale50k', name: 'scale-proj', root: projRoot };
    const overview = await svc.read(ref, { mode: 'overview' });
    assert.equal(overview.filesTruncated, true);
    assert.ok(Array.isArray(overview.truncatedDirs) && overview.truncatedDirs.includes('raw_fastq'));
    assert.match(String(overview.topology), /walk-truncated/);

    const dig = await svc.digest(ref, 400);
    assert.match(dig.digest, /FILES: Project walk capped/);
    assert.doesNotMatch(dig.digest, /SCOPE: Input data unused/, 'zero-step project must not emit false SCOPE: unused');

    // SQLite DB must live in local cache dir, NEVER inside <projectRoot>/.rho/cache/ (NFS-safe).
    await assert.rejects(() => fs.stat(path.join(projRoot, '.rho', 'cache', 'work-graph.sqlite')));
    const localDb = workGraphCachePath(projRoot);
    assert.ok(localDb.startsWith(cacheBase), `expected local cache path under ${cacheBase}, got ${localDb}`);
    await fs.stat(localDb);
  } finally {
    svc.close();
  }

  // 3. `rho graph digest` CLI from an external cwd must emit ZERO bytes on stderr (no ExperimentalWarning: SQLite).
  const cliRes = await execFileAsync(process.execPath, [cliPath, 'graph', 'digest', projRoot], {
    cwd: os.tmpdir(),
    env: { ...process.env, RHO_CACHE_DIR: cacheBase },
    timeout: 15000,
  });
  assert.equal(cliRes.stderr, '', `rho graph digest must emit zero stderr, got: ${JSON.stringify(cliRes.stderr)}`);
  assert.match(cliRes.stdout, /<rho_work_state_digest /);

  // 4. `stop-check` bounded scan finishes cleanly on a 50k-file project without hanging.
  const tStop0 = performance.now();
  await evaluateStopCheck(projRoot, { session_id: 'scale-50k-check' });
  const stopMs = performance.now() - tStop0;
  assert.ok(stopMs < 3000, `stop-check on 50k repo took too long (${stopMs.toFixed(0)}ms)`);

  // 5. `project.entries` slices BEFORE lstat on 47,500-file raw_fastq/ directory.
  const stateDir = path.join(tmpBase, 'service-state');
  const service = await new RhoService({ root: tmpBase, stateDir, coreBinary: '/missing', rscript: '/missing', python: '/missing' }).start();
  try {
    const client = new RhoClient({ url: service.url, token: service.adminToken });
    const proj = await client.call('project.open', { path: projRoot });
    const tEntries0 = performance.now();
    const listed = await client.call('project.entries', { projectId: proj.id, path: 'raw_fastq' });
    const entriesMs = performance.now() - tEntries0;
    assert.equal(listed.entries.length, 500, 'default maxEntries limit is 500');
    assert.equal(listed.total, 47500, 'total reflects full 47,500 directory count');
    assert.equal(listed.truncated, true, 'truncated=true when directory exceeds limit');
    assert.ok(entriesMs < 3000, `project.entries on 47.5k dir should be fast via slice-before-lstat (took ${entriesMs.toFixed(0)}ms)`);
  } finally {
    await service.close();
  }

  // 6. Adding bulk folders to `.rhoignore` eliminates truncation completely.
  await fs.writeFile(path.join(projRoot, '.rhoignore'), '# Bulk sequencing files\naligned_bam/\nraw_fastq/\n');
  const walkIgnored = await walkProjectFiles({ root: projRoot });
  assert.equal(walkIgnored.filesTruncated, false, '.rhoignore should prevent walk truncation');
  assert.deepEqual(walkIgnored.truncatedDirs, []);
  const ignoredPaths = new Set(walkIgnored.files.map(f => f.path));
  assert.ok(ignoredPaths.has('scripts/analysis.R'));
  assert.ok(ignoredPaths.has('results/deg.csv'));
  assert.ok(!walkIgnored.files.some(f => f.path.startsWith('raw_fastq/') || f.path.startsWith('aligned_bam/')));
});

test('Episode 4: Python Path().open() AST lineage, declared static support, external pipeline SCOPE suppression, and in-memory SQLite fallback', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-pyast-'));
  const cacheBase = path.join(dir, 'local-cache');
  const prevCacheDir = process.env.RHO_CACHE_DIR;
  const prevForceMem = process.env.RHO_SQLITE_FORCE_MEMORY;
  process.env.RHO_CACHE_DIR = cacheBase;
  t.after(async () => {
    if (prevCacheDir === undefined) delete process.env.RHO_CACHE_DIR;
    else process.env.RHO_CACHE_DIR = prevCacheDir;
    if (prevForceMem === undefined) delete process.env.RHO_SQLITE_FORCE_MEMORY;
    else process.env.RHO_SQLITE_FORCE_MEMORY = prevForceMem;
    await fs.rm(dir, { recursive: true, force: true });
  });

  const projRoot = path.join(dir, 'multilang');
  await fs.mkdir(path.join(projRoot, 'data'), { recursive: true });
  await fs.mkdir(path.join(projRoot, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(projRoot, 'results'), { recursive: true });

  const pyCode = [
    'import gzip',
    'from pathlib import Path',
    'meta_path = Path("data") / "meta.tsv"',
    'with Path("data/counts.tsv").open("r") as f:',
    '    rows = f.readlines()',
    'with meta_path.open() as mf:',
    '    meta = mf.read()',
    'with gzip.open("data/reads.fq.gz", "rt") as gz:',
    '    hdr = gz.readline()',
    'out_path = Path("results") / "cluster_summary.tsv"',
    'with out_path.open("w") as out:',
    '    out.write("cluster\\tn\\n")',
  ].join('\n');

  await fs.writeFile(path.join(projRoot, 'data', 'counts.tsv'), 'gene\tc1\nA\t10\n');
  await fs.writeFile(path.join(projRoot, 'data', 'meta.tsv'), 'sample\tgroup\ns1\tA\n');
  await fs.writeFile(path.join(projRoot, 'data', 'reads.fq.gz'), 'fakegz');
  await fs.writeFile(path.join(projRoot, 'data', 'extra_raw.csv'), 'x\n1\n');
  await fs.writeFile(path.join(projRoot, 'scripts', 'cluster_shift.py'), pyCode);
  await fs.writeFile(path.join(projRoot, 'results', 'cluster_summary.tsv'), 'cluster\tn\n1\t42\n');
  await fs.writeFile(path.join(projRoot, 'pipeline.nf'), 'process QC { input: path x }\n');
  await fs.writeFile(path.join(projRoot, 'project-notes.md'), '# Multi-language QC\n\n## Clustering\n\n- Finding: Cluster 1 has 42 cells in [cluster_summary.tsv](results/cluster_summary.tsv).\n');

  // 1. Direct Tree-Sitter AST extraction covers Path().open("r"), var.open(), gzip.open(), and (Path/file).open("w").
  const ast = await parseScriptAstLineage(pyCode, 'python', { root: projRoot });
  assert.ok(ast.staticReads.includes('data/counts.tsv'), `expected data/counts.tsv in staticReads: ${JSON.stringify(ast.staticReads)}`);
  assert.ok(ast.staticReads.includes('data/meta.tsv'), `expected data/meta.tsv in staticReads: ${JSON.stringify(ast.staticReads)}`);
  assert.ok(ast.staticReads.includes('data/reads.fq.gz'), `expected data/reads.fq.gz in staticReads: ${JSON.stringify(ast.staticReads)}`);
  assert.ok(ast.staticWrites.includes('results/cluster_summary.tsv'), `expected results/cluster_summary.tsv in staticWrites: ${JSON.stringify(ast.staticWrites)}`);

  // 2. WorkLayersService surfaces declared static script lineage in `support` and suppresses false SCOPE on pipeline.nf projects.
  const svc = new WorkLayersService();
  try {
    const ref = { id: 'p-multilang', name: 'multilang', root: projRoot };
    const sup = await svc.read(ref, { mode: 'support', path: 'results/cluster_summary.tsv' });
    assert.equal(sup.found, true);
    assert.ok(Array.isArray(sup.staticLineage) && sup.staticLineage.length === 1, `expected staticLineage entry, got ${JSON.stringify(sup.staticLineage)}`);
    assert.equal(sup.staticLineage[0].script, 'scripts/cluster_shift.py');
    assert.equal(sup.staticLineage[0].basis, 'declared');
    assert.ok(sup.staticLineage[0].reads.includes('data/counts.tsv'));
    assert.ok(sup.staticLineage[0].writes.includes('results/cluster_summary.tsv'));
    assert.match(String(sup.topology), /static script scripts\/cluster_shift\.py/);

    const dig = await svc.digest(ref, 400);
    assert.doesNotMatch(dig.digest, /SCOPE: Input data unused/, 'Nextflow/unmonitored project must not emit false SCOPE: unused');
  } finally {
    svc.close();
  }

  // 3. In-memory fallback when native better-sqlite3 cannot load (e.g. old cluster glibc).
  process.env.RHO_SQLITE_FORCE_MEMORY = '1';
  const memStore = new WorkGraphSqliteStore(projRoot);
  assert.equal(memStore.degradedInMemory, true);
  assert.equal(memStore.sqliteVersion, 'in-memory-fallback');
  memStore.putScriptAst({
    contentSha256: 'abc123',
    language: 'python',
    staticReads: ['data/counts.tsv'],
    staticWrites: ['results/cluster_summary.tsv'],
    parsedAt: Date.now(),
  });
  assert.deepEqual(memStore.getScriptAst('abc123')?.staticReads, ['data/counts.tsv']);
  memStore.close();

  const svcMem = new WorkLayersService();
  try {
    const ovMem = await svcMem.read({ id: 'p-mem', name: 'multilang', root: projRoot }, { mode: 'overview' });
    assert.ok(ovMem.counts.files >= 4, 'WorkLayersService runs cleanly under in-memory SQLite fallback');
  } finally {
    svcMem.close();
  }
});
