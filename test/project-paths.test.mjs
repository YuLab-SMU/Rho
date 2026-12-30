import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';
import { BrowserClient } from '../dist/browser.js';
import { CheckedClient } from './checked-client.mjs';
import { projectPathsInstructions, projectSourcesInstructions } from '../dist/project-notes.js';
import { WorkLayersService } from '../dist/graph/service.js';

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const runRho = (args, options = {}) =>
  execFileAsync(process.execPath, [cliPath, ...args], {
    env: { ...process.env, RHO_SKIP_STALE_WARN: '1', ...(options.env ?? {}) },
    cwd: options.cwd,
  }).then(
    ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
    err => ({ code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' }),
  );

test('project.paths, project.entries, capability.index scopeHint, and upgrade grant reconciliation', async () => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-paths-api-')));
  const root = path.join(base, 'projects');
  const stateDir = path.join(base, 'state');
  const sourceA = path.join(base, 'cohort-data');
  const sourceB = path.join(base, 'reference-db');
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(path.join(root, 'p1', 'analysis'), { recursive: true });
  await fs.mkdir(sourceA, { recursive: true });
  await fs.mkdir(sourceB, { recursive: true });
  await fs.writeFile(path.join(sourceA, 'counts.csv'), 'gene,a\nTP53,10\n');
  await fs.writeFile(path.join(sourceB, 'annot.tsv'), 'gene\tsymbol\nTP53\tTP53\n');

  // Seed a remote compute place in p1 without ever starting a kernel.
  const kernelDir = path.join(root, 'p1', '.rho', 'plugins', 'kernel');
  await fs.mkdir(kernelDir, { recursive: true });
  await fs.writeFile(path.join(kernelDir, 'places.json'), JSON.stringify({
    places: [
      { placeId: 'gpu01', label: 'YuLab GPU', via: 'ssh', destination: 'gnode01', folder: '/data/work/p1', addedAt: '2026-01-01T00:00:00.000Z' },
    ],
    use: { r: 'gpu01', python: 'local' },
    copies: [],
  }));

  const pickQueue = [sourceA, sourceB];
  const service = new RhoService({
    root,
    stateDir,
    coreBinary: '/missing',
    rscript: '/missing',
  });
  service.folderPicker.choose = async () => pickQueue.shift() ?? null;
  await service.start();
  try {
    const operator = new CheckedClient({ url: service.url, token: service.adminToken });
    const p1 = await operator.call('project.open', { path: 'p1' });
    const browser = new BrowserClient({ url: service.url });

    // Attach sourceA and sourceB via the native folder picker flow.
    await browser.call('project.source.add', { projectId: p1.id });
    await browser.call('project.source.add', { projectId: p1.id });

    // 1. project.paths returns canonical root, kind, sources, remotePlaces and conventions cold.
    const paths = await browser.call('project.paths', { projectId: p1.id });
    assert.equal(paths.projectId, p1.id);
    assert.equal(paths.kind, 'folder');
    assert.equal(paths.root, p1.root);
    assert.equal(paths.rootExists, true);
    assert.equal(paths.notesPath, 'project-notes.md');
    assert.equal(paths.conventions.outputsGoIn, 'root');
    assert.equal(paths.conventions.notesLinksBase, 'root');
    assert.equal(paths.sources.length, 2);
    assert.deepEqual(paths.sources.map(s => s.root).sort(), [sourceA, sourceB].sort());
    assert.ok(paths.sources.every(s => s.alias === '@' + s.id && s.status === 'available'));
    assert.deepEqual(paths.remotePlaces, [{
      placeId: 'gpu01',
      label: 'YuLab GPU',
      via: 'ssh',
      destination: 'gnode01',
      folder: '/data/work/p1',
      defaultFor: ['r'],
    }]);

    // 2. project.entries carries projectRoot and sources at root only (not inside subfolders).
    const rootEntries = await browser.call('project.entries', { projectId: p1.id });
    assert.equal(rootEntries.projectRoot, p1.root);
    assert.equal(rootEntries.sources.length, 2);
    const subEntries = await browser.call('project.entries', { projectId: p1.id, path: 'analysis' });
    assert.equal(subEntries.projectRoot, undefined);
    assert.equal(subEntries.sources, undefined);

    // 3. Default Agent grant includes project.paths, and capability.index scopeHint carries path map.
    const grant = await operator.call('session.grant', { projectId: p1.id, externalSessionId: 'paths-agent' });
    assert.ok(grant.methods.includes('project.paths'));
    const agent = await RhoClient.fromFile(grant.connectionFile);
    const agentPaths = await agent.call('project.paths', { projectId: p1.id });
    assert.equal(agentPaths.root, p1.root);
    assert.equal(agentPaths.sources.length, 2);
    const idx = await agent.call('capability.index', {
      projectId: p1.id,
      role: 'business',
      query: { after: 0, cursor: null, limit: 50, maxBytes: 16384 },
    });
    assert.equal(idx.scopeHint.projectId, p1.id);
    assert.equal(idx.scopeHint.projectRoot, p1.root);
    assert.equal(idx.scopeHint.projectKind, 'folder');
    assert.equal(idx.scopeHint.sources.length, 2);

    // 4. Removing a source folder on disk reports honest status: 'missing'.
    await fs.rm(sourceB, { recursive: true, force: true });
    const afterMissing = await agent.call('project.paths', { projectId: p1.id });
    const missingSrc = afterMissing.sources.find(s => s.root === sourceB);
    const okSrc = afterMissing.sources.find(s => s.root === sourceA);
    assert.equal(missingSrc?.status, 'missing');
    assert.equal(okSrc?.status, 'available');

    // 5. Managed workspace reports kind: 'managed-workspace' and preserves attached external source mapping.
    pickQueue.push(sourceA);
    const pickedForWs = await browser.call('project.source.pick', { purpose: 'source' });
    const ws = await browser.call('project.createWorkspace', { name: 'Legacy WS', selectionIds: [pickedForWs.selection.selectionId], changeId: 'ws-legacy-1' });
    const wsPaths = await browser.call('project.paths', { projectId: ws.id });
    assert.equal(wsPaths.kind, 'managed-workspace');
    assert.equal(wsPaths.root, ws.root);
    assert.equal(wsPaths.sources.length, 1);
    assert.equal(wsPaths.sources[0].root, sourceA);

    // 6. Upgrade reconciliation adds project.paths to older default layered-business grants without rotating token.
    const originalConn = JSON.parse(await fs.readFile(grant.connectionFile, 'utf8'));
    // data.diff was introduced after project.paths. A hybrid set would match
    // no historical default, and must be treated as a custom grant.
    const newerAdditions = new Set(['project.paths', 'layout.template.list', 'layout.template.manage', 'layout.template.market', 'resource.write', 'data.diff']);
    const strippedMethods = originalConn.methods.filter(m => !newerAdditions.has(m));
    const principalsPath = path.join(stateDir, 'principals.json');
    const principals = JSON.parse(await fs.readFile(principalsPath, 'utf8'));
    const targetPrincipal = principals.find(x => x.projectId === p1.id && x.profile === 'layered-business');
    assert.ok(targetPrincipal);
    targetPrincipal.methods = strippedMethods;
    delete targetPrincipal.defaultGrant;
    await fs.writeFile(principalsPath, JSON.stringify(principals, null, 2));
    await fs.writeFile(grant.connectionFile, JSON.stringify({ ...originalConn, methods: strippedMethods }, null, 2));

    await service.close();
    const restarted = new RhoService({
      root,
      stateDir,
      coreBinary: '/missing',
      rscript: '/missing',
    });
    await restarted.start();
    try {
      const reconciledConn = JSON.parse(await fs.readFile(grant.connectionFile, 'utf8'));
      assert.equal(reconciledConn.token, originalConn.token, 'upgrade reconciliation preserves token');
      assert.ok(reconciledConn.methods.includes('project.paths'), 'upgrade reconciliation grants project.paths');
      const reconciledAgent = new CheckedClient({ url: restarted.url, token: originalConn.token });
      const checked = await reconciledAgent.call('project.paths', { projectId: p1.id });
      assert.equal(checked.root, p1.root);
    } finally {
      await restarted.close();
    }
  } finally {
    await service.close().catch(() => {});
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('Work Graph overview, digest, --hook-json, rho connect, and rho paths --project are source-aware', async () => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-paths-cli-')));
  const root = path.join(base, 'projects');
  const stateDir = path.join(base, 'state');
  const externalData = path.join(base, 'shared-cohort');
  const emptyDir = path.join(base, 'plain-empty');
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(path.join(root, 'p1'), { recursive: true });
  await fs.mkdir(path.join(root, 'p2'), { recursive: true });
  await fs.mkdir(path.join(externalData, 'sub'), { recursive: true });
  await fs.mkdir(emptyDir, { recursive: true });
  await fs.writeFile(path.join(externalData, 'sub', 'meta.csv'), 'id\n1\n');

  // Seed remote place for p1.
  await fs.mkdir(path.join(root, 'p1', '.rho', 'plugins', 'kernel'), { recursive: true });
  await fs.writeFile(path.join(root, 'p1', '.rho', 'plugins', 'kernel', 'places.json'), JSON.stringify({
    places: [{ placeId: 'cluster', label: 'HPC', via: 'ssh', destination: 'hpc-login', folder: '~/runs/p1' }],
    use: { r: 'cluster', python: 'cluster' },
    copies: [],
  }));

  const picks = [externalData, externalData];
  const service = new RhoService({
    root,
    stateDir,
    coreBinary: '/missing',
    rscript: '/missing',
  });
  service.folderPicker.choose = async () => picks.shift() ?? null;
  await service.start();
  try {
    const operator = new CheckedClient({ url: service.url, token: service.adminToken });
    const p1 = await operator.call('project.open', { path: 'p1' });
    const browser = new BrowserClient({ url: service.url });
    await browser.call('project.source.add', { projectId: p1.id });

    // 1. WorkLayersService overview & digest expose paths compactly.
    const graphSvc = new WorkLayersService({ nativeSources: { claudeDir: path.join(base, 'no-claude'), codexDir: path.join(base, 'no-codex') } });
    try {
      const updatedList = await operator.call('project.list', {});
      const p1Full = updatedList.find(x => x.id === p1.id);
      const ov = await graphSvc.read(p1Full, { mode: 'overview' });
      assert.equal(ov.paths.kind, 'folder');
      assert.equal(ov.paths.root, p1.root);
      assert.equal(ov.paths.sources.length, 1);
      assert.equal(ov.paths.sources[0].root, externalData);
      assert.match(ov.topology, /Paths: root=.*sources=@/);

      const dig = await graphSvc.digest(p1Full, 350);
      assert.ok(dig.tokens <= 350);
      assert.match(dig.digest, new RegExp(`root="${p1.root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
      assert.match(dig.digest, /Paths: root=.*sources=@/);
    } finally {
      graphSvc.close();
    }

    // 2. `rho graph digest --hook-json` emits path orientation for multi-source project even with 0 prior turns,
    //    while staying silent (`{}`) for an empty single-folder project (G9 preservation).
    const hookFromSource = await runRho(['graph', 'digest', path.join(externalData, 'sub'), '--state-dir', stateDir, '--hook-json']);
    assert.equal(hookFromSource.code, 0, hookFromSource.stderr);
    const parsedHook = JSON.parse(hookFromSource.stdout);
    assert.equal(parsedHook.hookSpecificOutput?.hookEventName, 'SessionStart');
    assert.match(parsedHook.hookSpecificOutput?.additionalContext ?? '', /Paths: root=.*sources=@/);

    const hookEmpty = await runRho(['graph', 'digest', emptyDir, '--state-dir', stateDir, '--hook-json']);
    assert.equal(hookEmpty.code, 0, hookEmpty.stderr);
    assert.deepEqual(JSON.parse(hookEmpty.stdout), {});

    // 3. `rho connect` from inside an attached source folder resolves the owning project and reports matchedVia: 'source'.
    const connJson = await runRho(['connect', path.join(externalData, 'sub'), '--as', 'ext-agent', '--state-dir', stateDir, '--json']);
    assert.equal(connJson.code, 0, connJson.stderr);
    const conn = JSON.parse(connJson.stdout);
    assert.equal(conn.projectId, p1.id);
    assert.equal(conn.projectRoot, p1.root);
    assert.equal(conn.projectKind, 'folder');
    assert.equal(conn.matchedVia, 'source');
    assert.equal(conn.matchedSource.root, externalData);
    assert.equal(conn.sources.length, 1);

    const connTextRes = await runRho(['connect', externalData, '--as', 'ext-agent', '--state-dir', stateDir]);
    assert.equal(connTextRes.code, 0, connTextRes.stderr);
    assert.match(connTextRes.stdout, /is attached to this project as source @/);
    assert.match(connTextRes.stdout, /project\.paths/);

    // 4. `rho paths --project <folder>` works cold (including from inside an attached source folder),
    //    while bare `rho paths` preserves foundation JSON.
    const pathsJson = await runRho(['paths', '--project', path.join(externalData, 'sub'), '--state-dir', stateDir, '--json']);
    assert.equal(pathsJson.code, 0, pathsJson.stderr);
    const pathsOut = JSON.parse(pathsJson.stdout);
    assert.equal(pathsOut.registered, true);
    assert.equal(pathsOut.matchedVia, 'source');
    assert.equal(pathsOut.projectId, p1.id);
    assert.equal(pathsOut.root, p1.root);
    assert.equal(pathsOut.sources.length, 1);
    assert.equal(pathsOut.remotePlaces.length, 1);
    assert.deepEqual(pathsOut.remotePlaces[0].defaultFor, ['r', 'python']);

    const pathsText = await runRho(['paths', '--project', p1.root, '--state-dir', stateDir]);
    assert.equal(pathsText.code, 0, pathsText.stderr);
    assert.match(pathsText.stdout, /Root:\s+/);
    assert.match(pathsText.stdout, /Sources:/);
    assert.match(pathsText.stdout, /Remote places:/);

    const barePaths = await runRho(['paths']);
    assert.equal(barePaths.code, 0, barePaths.stderr);
    const foundationOut = JSON.parse(barePaths.stdout);
    assert.ok(foundationOut.paths && foundationOut.platform);

    // 5. When TWO projects attach the same source folder, `rho connect` refuses ambiguously and names both roots.
    const p2 = await operator.call('project.open', { path: 'p2' });
    await browser.call('project.source.add', { projectId: p2.id });
    const ambiguous = await runRho(['connect', externalData, '--as', 'ext-agent', '--state-dir', stateDir]);
    assert.equal(ambiguous.code, 1);
    assert.match(ambiguous.stderr, /multiple Rho projects/i);
    assert.ok(ambiguous.stderr.includes(p1.root));
    assert.ok(ambiguous.stderr.includes(p2.root));
  } finally {
    await service.close().catch(() => {});
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('projectPathsInstructions grounds folder, managed-workspace and external sources cleanly', () => {
  const folderPrompt = projectPathsInstructions({ root: '/data/projA', sources: [] });
  assert.match(folderPrompt, /Project working folder \(cwd\): \/data\/projA/);
  assert.match(folderPrompt, /project\.paths/);
  assert.doesNotMatch(folderPrompt, /Rho-managed workspace/);
  assert.equal(projectSourcesInstructions({ root: '/data/projA', sources: [] }), '');

  const wsPrompt = projectPathsInstructions({
    root: '/state/workspaces/ws-1',
    workspace: true,
    sources: [{ id: 'src-1', name: 'P1-bulkRNA-seq', root: '/Users/scorpio/Rho/projects/P1-bulkRNA-seq' }],
  });
  assert.match(wsPrompt, /Rho-managed workspace, NOT a user-chosen folder/);
  assert.match(wsPrompt, /@src-1 \(P1-bulkRNA-seq\): \/Users\/scorpio\/Rho\/projects\/P1-bulkRNA-seq/);
  assert.match(wsPrompt, /state clearly where outputs are written/i);
});
