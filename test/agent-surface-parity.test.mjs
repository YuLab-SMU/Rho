import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { digest, parseSkillFile } from '@rho-workspace/plugin-contracts';
import { mcpToolsForConnection } from '@rho-workspace/plugin-agent/mcp-entry';
import { RhoService } from '../dist/server.js';
import { BrowserClient } from '../dist/browser.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { doctorFoundation, foundationPaths, refreshInstalledRhoSkills, repairFoundation } from '../dist/foundation.js';
import { installSkill, serviceStatus } from '../dist/background.js';
import { announce, withdraw } from '../dist/running.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = path.join(root, 'dist', 'cli.js');
const agentRequire = createRequire(import.meta.resolve('@rho-workspace/plugin-agent'));
const { Client } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/index.js')));
const { StdioClientTransport } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/stdio.js')));

const runRho = (args, env = process.env) => new Promise(resolve => {
  execFile(process.execPath, [cli, ...args], { env, timeout: 30000, windowsHide: true }, (error, stdout, stderr) => {
    resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr });
  });
});

test('Agent-surface parity: every operation Skill, MCP tool and Agent CLI verb stays documented without drift', async () => {
  const opDirs = (await fs.readdir(path.join(root, 'skills', 'rho', 'operations'), { withFileTypes: true }))
    .filter(d => d.isDirectory())
    .map(d => d.name)
    .sort();
  assert.ok(opDirs.length >= 8, `expected at least 8 Rho operation Skills, found ${opDirs.length}`);

  const mainSkill = await fs.readFile(path.join(root, 'skills', 'rho', 'SKILL.md'), 'utf8');
  const skillsMap = await fs.readFile(path.join(root, 'docs', 'SKILLS-MAP.md'), 'utf8');
  const refFiles = (await fs.readdir(path.join(root, 'skills', 'rho', 'references'))).filter(f => f.endsWith('.md'));
  const allSkillDocs = [mainSkill, ...(await Promise.all(refFiles.map(f => fs.readFile(path.join(root, 'skills', 'rho', 'references', f), 'utf8'))))].join('\n');
  const toolsRef = await fs.readFile(path.join(root, 'skills', 'rho', 'references', 'tools.md'), 'utf8');

  // 1. Every operation Skill folder appears in SKILLS-MAP.md and skills/rho/SKILL.md.
  for (const dir of opDirs) {
    const id = dir.replace('-', '.');
    const parsed = parseSkillFile(dir, await fs.readFile(path.join(root, 'skills', 'rho', 'operations', dir, 'SKILL.md'), 'utf8'));
    assert.equal(parsed.name, dir);
    assert.ok(skillsMap.includes(id), `docs/SKILLS-MAP.md must list ${id}`);
    assert.ok(mainSkill.includes(id), `skills/rho/SKILL.md must list ${id}`);
  }

  // No obsolete negative claims in rho-studio-layout/SKILL.md about Graph lacking Agent support.
  const layoutSkill = await fs.readFile(path.join(root, 'skills', 'rho', 'operations', 'rho-studio-layout', 'SKILL.md'), 'utf8');
  assert.doesNotMatch(layoutSkill, /has no Agent operation or Skill/i, 'rho-studio-layout must not deny graph.read / rho.work-graph');
  assert.match(layoutSkill, /rho_graph_read|graph\.read/);

  // 2. Every default-grant MCP tool appears in skills/rho/SKILL.md and references/tools.md.
  const defaultTools = mcpToolsForConnection({ profile: 'layered-business', methods: ['graph.read', 'visual.read', 'kernel.run', 'skill.list', 'skill.read'] });
  for (const tool of defaultTools) {
    assert.ok(mainSkill.includes(tool.name), `skills/rho/SKILL.md must name MCP tool ${tool.name}`);
    assert.ok(toolsRef.includes(tool.name), `skills/rho/references/tools.md must document MCP tool ${tool.name}`);
  }

  // 3. Every Agent-facing CLI subcommand and `rho tool` verb is documented.
  for (const cmd of ['rho open', 'rho remove', 'rho connect', 'rho tool', 'rho graph', 'rho file', 'rho visual', 'rho capture', 'rho skills', 'rho plugin', 'rho doctor', 'rho paths', 'rho upgrade']) {
    assert.ok(allSkillDocs.includes(cmd), `skills/rho must document "${cmd}"`);
  }
  for (const verb of ['index', 'resolve', 'call', 'read', 'graph_read', 'visual_read', 'kernel_run', 'skills', 'list']) {
    assert.ok(allSkillDocs.includes(verb), `skills/rho must document "rho tool ${verb}"`);
  }
});

test('Upgrade continuity: existing default grants reconcile new methods without rotating tokens, narrow grants stay narrow, and SEP-2640 + rho tool skills serve canonical Skills', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-grant-upgrade-'));
  const projectsRoot = path.join(dir, 'projects');
  const stateDir = path.join(dir, 'state');
  await fs.mkdir(path.join(projectsRoot, 'demo'), { recursive: true });

  // Phase A: create project + one default grant + one explicit narrow grant.
  let service = await new RhoService({ root: projectsRoot, stateDir, coreBinary: '/missing', rscript: '/missing', example: false }).start();
  let project;
  let defaultFile;
  let defaultToken;
  let narrowFile;
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    project = await admin.call('project.open', { path: 'demo' });
    const granted = await admin.call('session.grant', { projectId: project.id, externalSessionId: 'legacy-agent' });
    defaultFile = granted.connectionFile;
    assert.ok(granted.methods.includes('graph.read'), 'new default grant includes graph.read');
    assert.ok(granted.methods.includes('skill.list') && granted.methods.includes('skill.read'), 'new default grant includes read-only skill.list/skill.read');

    narrowFile = path.join(stateDir, 'agent-' + digest(project.id + ':narrow-agent') + '.json');
    await service.agentConnection(project.id, 'narrow-agent', narrowFile, ['document.read']);

    // Simulate a pre-0.5.13 grant on disk (missing post-0.5.13 default methods and without defaultGrant flag).
    const conn = JSON.parse(await fs.readFile(defaultFile, 'utf8'));
    defaultToken = conn.token;
    const oldMethods = conn.methods.filter(m => !['graph.read', 'skill.list', 'skill.read', 'layout.template.list', 'layout.template.manage', 'resource.write', 'data.diff'].includes(m));
    await fs.writeFile(defaultFile, JSON.stringify({ ...conn, methods: oldMethods }, null, 2));
    const principalsPath = path.join(stateDir, 'principals.json');
    const principals = JSON.parse(await fs.readFile(principalsPath, 'utf8'));
    const updatedPrincipals = principals.map(p => {
      if (p.tokenHash !== digest(defaultToken)) return p;
      const copy = { ...p, methods: oldMethods };
      delete copy.defaultGrant;
      return copy;
    });
    await fs.writeFile(principalsPath, JSON.stringify(updatedPrincipals, null, 2));
  } finally {
    await service.close();
  }

  // Phase B: restart Rho (simulating an upgrade) and verify reconciliation without token rotation.
  service = await new RhoService({ root: projectsRoot, stateDir, coreBinary: '/missing', rscript: '/missing', example: false }).start();
  let mcpClient;
  try {
    const afterConn = JSON.parse(await fs.readFile(defaultFile, 'utf8'));
    assert.equal(afterConn.token, defaultToken, 'existing bearer token must be preserved on upgrade reconciliation');
    assert.ok(afterConn.methods.includes('graph.read'), 'reconciled default grant gains graph.read');
    assert.ok(afterConn.methods.includes('skill.list') && afterConn.methods.includes('skill.read'), 'reconciled default grant gains skill.list/skill.read');
    assert.ok(afterConn.methods.includes('layout.template.list') && afterConn.methods.includes('layout.template.manage'), 'reconciled default grant gains layout template operations');
    assert.ok(afterConn.methods.includes('resource.write'), 'reconciled default grant gains resource.write');
    assert.ok(afterConn.methods.includes('data.diff'), 'reconciled default grant gains data.diff');

    const afterNarrow = JSON.parse(await fs.readFile(narrowFile, 'utf8'));
    assert.deepEqual(afterNarrow.methods.filter(m => !['capability.index', 'capability.resolve'].includes(m)), ['document.read'], 'narrow explicit grant must never be widened on upgrade');

    // Connect via real MCP stdio server and verify all 5 tools + dynamic canonical SEP-2640 Skills.
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cli, '--mcp', defaultFile],
      env: process.env,
    });
    mcpClient = new Client({ name: 'parity-tester', version: '1.0.0' }, { capabilities: {} });
    await mcpClient.connect(transport);

    const tools = (await mcpClient.listTools()).tools.map(t => t.name);
    assert.ok(tools.includes('rho_graph_read'), 'reconciled grant exposes rho_graph_read');
    assert.ok(tools.includes('rho_visual_read'), 'reconciled grant exposes rho_visual_read');

    const anySchema = { safeParse: v => ({ success: true, data: v }) };
    const listed = await mcpClient.request({ method: 'skills/list', params: {} }, anySchema);
    assert.equal(listed.skills[0].id, 'rho.work-graph', 'rho.work-graph sorts first in SEP-2640 skills/list');
    const listedIds = new Set(listed.skills.map(s => s.id));
    for (const requiredSkill of ['rho.work-graph', 'rho.visual-lens', 'rho.workspace', 'rho.capture', 'rho.studio-layout', 'rho.screen-check', 'rho.analysis-run']) {
      assert.ok(listedIds.has(requiredSkill), `SEP-2640 skills/list must expose canonical ${requiredSkill}`);
    }

    const captureSkillBody = await mcpClient.request({ method: 'skills/get', params: { id: 'rho.capture' } }, anySchema);
    const canonicalCapture = parseSkillFile('rho-capture', await fs.readFile(path.join(root, 'skills', 'rho', 'operations', 'rho-capture', 'SKILL.md'), 'utf8'));
    assert.equal(captureSkillBody.content, canonicalCapture.body, 'SEP-2640 skills/get serves exact canonical SKILL.md body');
    assert.equal(captureSkillBody.digest, 'sha256:' + digest(canonicalCapture.body));

    // Shell `rho tool skills` works over the same MCP bridge.
    const shellList = await runRho(['tool', 'skills', '--as', 'legacy-agent', '--project', path.join(projectsRoot, 'demo'), '--state-dir', stateDir]);
    assert.equal(shellList.code, 0, shellList.stderr);
    assert.ok(JSON.parse(shellList.stdout).skills.some(s => s.id === 'rho.capture'));

    const shellGet = await runRho(['tool', 'skills', 'rho.capture', '--as', 'legacy-agent', '--project', path.join(projectsRoot, 'demo'), '--state-dir', stateDir]);
    assert.equal(shellGet.code, 0, shellGet.stderr);
    assert.equal(JSON.parse(shellGet.stdout).content, canonicalCapture.body);
  } finally {
    await mcpClient?.close().catch(() => {});
    await service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Runtime regressions: oneOf split error ranking, nullable props.notebook, missing-root project detection & doctor skill refresh', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-regressions-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const projectsRoot = path.join(dir, 'projects');
  // Inherited AppData, XDG or Rho overrides can point doctor and remove --missing at the user's registry.
  const paths = foundationPaths({ RHO_HOME: home, RHO_PROJECTS_DIR: projectsRoot });
  for (const folder of [paths.state, paths.config, paths.hosts]) assert.ok(folder.startsWith(home + path.sep));
  await fs.mkdir(path.join(projectsRoot, 'live-proj'), { recursive: true });
  await fs.mkdir(paths.state, { recursive: true });

  // 1. Installed Agent-local Skill staleness detection & repair via doctorFoundation / repairFoundation.
  const claudeSkillDir = path.join(home, '.claude', 'skills', 'rho');
  const pkgVersion = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version;
  await installSkill(claudeSkillDir, pkgVersion);
  let docReport = await doctorFoundation(paths);
  assert.equal(docReport.checks.find(c => c.id === 'agent-skills')?.state, 'ok');

  // Corrupt/age one installed file to simulate lagging behind an upgrade, and verify
  // refreshInstalledRhoSkills refreshes it WITHOUT touching host registrations.
  await fs.mkdir(path.join(paths.hosts, 'cursor'), { recursive: true });
  const hostMcpFile = path.join(paths.hosts, 'cursor', 'mcp.json');
  await fs.writeFile(hostMcpFile, JSON.stringify({ servers: [{ name: 'rho-workspace', owner: 'rho' }] }) + '\n');
  await fs.writeFile(path.join(claudeSkillDir, 'SKILL.md'), '---\nname: rho\ndescription: old copy\n---\n# Old Rho\n');
  docReport = await doctorFoundation(paths);
  assert.equal(docReport.checks.find(c => c.id === 'agent-skills')?.state, 'warn');

  const refreshed = await refreshInstalledRhoSkills(paths);
  assert.deepEqual(refreshed.refreshed, [claudeSkillDir]);
  assert.equal(
    await fs.readFile(path.join(claudeSkillDir, 'SKILL.md'), 'utf8'),
    await fs.readFile(path.join(root, 'skills', 'rho', 'SKILL.md'), 'utf8'),
  );
  // Host registrations must remain intact after skill-only refresh (used by rho upgrade --apply).
  const hostAfterRefresh = JSON.parse(await fs.readFile(hostMcpFile, 'utf8'));
  assert.equal(hostAfterRefresh.servers.length, 1);

  // Full doctor --repair still refreshes stale skills as well.
  await fs.writeFile(path.join(claudeSkillDir, 'SKILL.md'), '---\nname: rho\ndescription: old copy\n---\n# Old Rho\n');
  const repaired = await repairFoundation(paths);
  assert.ok(repaired.repaired.some(item => item.startsWith('skill:')));
  assert.equal(repaired.report.checks.find(c => c.id === 'agent-skills')?.state, 'ok');

  // 2. Service regressions: oneOf error ranking, nullable props.notebook, and missing-root projects.
  const start = () => new RhoService({ root: projectsRoot, stateDir: paths.state, coreBinary: '/missing', rscript: '/missing', example: false }).start();
  // Windows keeps SQLite files locked until the owning service closes. Register both
  // folders first, then move them offline while preserving the registry and databases.
  const folders = ['doomed-proj', 'doomed-proj-2'];
  const registered = [];
  const initial = await start();
  try {
    const admin = new RhoClient({ url: initial.url, token: initial.adminToken });
    for (const name of folders) {
      await fs.mkdir(path.join(projectsRoot, name));
      registered.push(await admin.call('project.open', { path: name }));
    }
  } finally {
    await initial.close();
  }
  for (const name of folders) await fs.rename(path.join(projectsRoot, name), path.join(dir, name));
  const [doomed] = registered;

  const service = await start();
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const live = await admin.call('project.open', { path: 'live-proj' });

    // Fix 1: single-child split presentation must NOT report misleading `Remove "axis"` from `tabs` branch.
    const invalidSplit = {
      projectId: live.id,
      compositionId: 'workspace',
      expectedVersion: 0,
      changeId: 'bad-split-1',
      operations: [{
        op: 'replace',
        rootId: 'root',
        nodes: [
          { id: 'root', kind: 'group', children: ['v1'], presentation: { mode: 'split', axis: 'vertical', weights: [1] } },
          { id: 'v1', kind: 'view', component: 'rho.variables', version: '1', props: { title: 'Variables' }, bindings: {} },
        ],
      }],
    };
    const validated = await admin.call('protocol.validate', { method: 'composition.apply', body: invalidSplit });
    assert.equal(validated.valid, false);
    assert.equal(validated.problems[0].keyword, 'minItems', `expected minItems first, got ${JSON.stringify(validated.problems)}`);
    assert.doesNotMatch(validated.problems[0].fix, /Remove "axis"/);
    assert.match(validated.problems[0].fix, /at least 2/);

    // Conversely, `mode: "tabs"` with extra `"axis"` must still point out `Remove "axis"`.
    const invalidTabs = structuredClone(invalidSplit);
    invalidTabs.operations[0].nodes[0].presentation = { mode: 'tabs', axis: 'vertical' };
    const validatedTabs = await admin.call('protocol.validate', { method: 'composition.apply', body: invalidTabs });
    assert.equal(validatedTabs.valid, false);
    assert.match(validatedTabs.problems[0].fix, /Remove "axis"/);

    // Fix 4: `props.notebook: null` (explicitly lock Project shared notebook) and named string both validate & apply.
    const applied = await admin.call('composition.apply', {
      projectId: live.id,
      compositionId: 'workspace',
      expectedVersion: 0,
      changeId: 'nullable-notebook-1',
      operations: [{
        op: 'replace',
        rootId: 'root',
        nodes: [
          { id: 'root', kind: 'group', children: ['vars-proj', 'plots-named'], presentation: { mode: 'split', axis: 'horizontal', weights: [1, 1] } },
          { id: 'vars-proj', kind: 'view', component: 'rho.variables', version: '1', props: { title: 'Project Variables', notebook: null }, bindings: {} },
          { id: 'plots-named', kind: 'view', component: 'rho.plots', version: '1', props: { title: 'Scratch Plots', notebook: 'scratch-1' }, bindings: {} },
        ],
      }],
    });
    const varsNode = applied.nodes.find(n => n.id === 'vars-proj');
    const plotsNode = applied.nodes.find(n => n.id === 'plots-named');
    assert.equal(varsNode.props.notebook, null);
    assert.equal(plotsNode.props.notebook, 'scratch-1');

    // Both missing folders stay listed until explicit removal. Reads must not recreate them.
    const listed = await admin.call('project.list', {});
    assert.equal(listed.find(p => p.id === live.id)?.missingRoot, undefined);
    for (const project of registered) assert.equal(listed.find(p => p.id === project.id)?.missingRoot, true);
    await assert.rejects(
      admin.call('conversation.list', { projectId: doomed.id }),
      err => err?.error?.kind === 'not_found' && err?.error?.details?.missingRoot === true,
    );

    const doctorAfterDelete = await doctorFoundation(paths);
    const projectsCheck = doctorAfterDelete.checks.find(c => c.id === 'projects');
    assert.equal(projectsCheck?.state, 'warn');
    assert.ok(projectsCheck?.detail?.includes(doomed.root), 'doctor projects check should list the missing root path');
    assert.match(projectsCheck?.remedy ?? '', /rho remove --missing/);

    // `capture.export` also rejects a missing-root project cleanly before launching a browser.
    const person = new BrowserClient({ url: service.url });
    await assert.rejects(
      person.call('capture.export', { projectId: doomed.id, mode: 'shot', format: 'png', page: 'overview' }),
      err => err?.error?.kind === 'not_found' && err?.error?.details?.missingRoot === true,
    );

    const shotDeleted = await runRho(['capture', 'shot', doomed.root, '--state-dir', paths.state, '--out', path.join(dir, 'nope.png')]);
    assert.notEqual(shotDeleted.code, 0);
    assert.match(shotDeleted.stderr, /does not exist on disk/i);

    const shotById = await runRho(['capture', 'shot', '--project-id', doomed.id, '--state-dir', paths.state, '--out', path.join(dir, 'nope2.png')]);
    assert.notEqual(shotById.code, 0);
    assert.match(shotById.stderr, /missing folder on disk/i);

    // `--url` + `--project-id` without `--state-dir` still matches local running service and rejects missing root upfront.
    const runningDir = path.join(dir, 'running');
    await announce({ stateDirectory: paths.state, url: service.url, pid: process.pid }, runningDir);
    try {
      const shotByUrlOnly = await runRho(
        ['capture', 'shot', '--url', service.url, '--project-id', doomed.id, '--out', path.join(dir, 'nope3.png')],
        { ...process.env, RHO_RUNNING_DIR: runningDir, RHO_STATE_DIR: path.join(dir, 'unused-default') },
      );
      assert.notEqual(shotByUrlOnly.code, 0);
      assert.match(shotByUrlOnly.stderr, /missing folder on disk/i);
    } finally {
      await withdraw(paths.state, process.pid, runningDir);
    }

    // Batch 2 (P0): Build stamp in connection.json, `serviceStatus`, `doctorFoundation`, and CLI stderr warning on stale build.
    const connPath = path.join(paths.state, 'connection.json');
    const originalConn = JSON.parse(await fs.readFile(connPath, 'utf8'));
    assert.match(originalConn.buildId ?? '', /^[a-f0-9]{16}$/, 'connection.json records 16-char buildId');
    assert.equal(originalConn.version, pkgVersion);
    assert.ok(typeof originalConn.startedAt === 'string' && !Number.isNaN(Date.parse(originalConn.startedAt)));

    const freshStatus = await serviceStatus(paths.state);
    assert.equal(freshStatus.status.staleBuild, false);
    assert.equal(freshStatus.status.buildId, freshStatus.status.currentBuildId);
    assert.equal(doctorAfterDelete.checks.find(c => c.id === 'service-build')?.state, 'ok');

    // Simulate a running service whose buildId lags behind disk.
    await fs.writeFile(connPath, JSON.stringify({ ...originalConn, buildId: '0000000000000000' }, null, 2));
    try {
      const staleStatus = await serviceStatus(paths.state);
      assert.equal(staleStatus.status.staleBuild, true);
      assert.match(staleStatus.status.note, /older build/i);
      const staleDoctor = await doctorFoundation(paths);
      const buildCheck = staleDoctor.checks.find(c => c.id === 'service-build');
      assert.equal(buildCheck?.state, 'warn');
      assert.match(buildCheck?.remedy ?? '', /--stop/);

      // `rho open --json` must keep stdout pure JSON and put the stale-build warning on stderr.
      const openStale = await runRho(['open', live.root, '--state-dir', paths.state, '--no-browser', '--json']);
      assert.equal(openStale.code, 0, openStale.stderr);
      const openParsed = JSON.parse(openStale.stdout);
      assert.equal(openParsed.open.projectId, live.id);
      assert.match(openStale.stderr, /Warning: Running Rho service.*older build/i);

      // Legacy pre-stamp connection.json (no buildId, old startedAt) also flags staleBuild via mtime fallback.
      const legacyConn = { ...originalConn, startedAt: '2020-01-01T00:00:00.000Z' };
      delete legacyConn.buildId;
      await fs.writeFile(connPath, JSON.stringify(legacyConn, null, 2));
      const legacyStatus = await serviceStatus(paths.state);
      assert.equal(legacyStatus.status.staleBuild, true);
    } finally {
      await fs.writeFile(connPath, JSON.stringify(originalConn, null, 2));
    }

    // Batch 2 (P1): `rho tool resolve` auto-drains paginated contracts in a single CLI call by default,
    // while honoring explicit `maxBytes` when the caller asks for smaller pages.
    const indexRes = await runRho(['tool', 'index', '--as', 'resolve-tester', '--project', live.root, '--state-dir', paths.state]);
    assert.equal(indexRes.code, 0, indexRes.stderr);
    const catalogRef = JSON.parse(indexRes.stdout).value.catalogRef;
    assert.ok(typeof catalogRef === 'string' && catalogRef.length === 64);

    const resolvedAll = await runRho([
      'tool', 'resolve',
      JSON.stringify({ catalogRef, selected: ['kernel.run', 'composition.apply', 'document.read'] }),
      '--as', 'resolve-tester', '--project', live.root, '--state-dir', paths.state,
    ]);
    assert.equal(resolvedAll.code, 0, resolvedAll.stderr);
    const resolvedPayload = JSON.parse(resolvedAll.stdout);
    assert.equal(resolvedPayload.ok, true);
    assert.equal(resolvedPayload.value.complete, true, 'default rho tool resolve auto-drains to complete=true');
    assert.equal(resolvedPayload.value.next, null);
    const resolvedContractMethods = new Set(
      resolvedPayload.value.items.filter(i => i.kind === 'contract').map(i => i.content.method),
    );
    for (const m of ['kernel.run', 'composition.apply', 'document.read']) {
      assert.ok(resolvedContractMethods.has(m), `resolved bundle must include complete contract for ${m}`);
    }
    assert.ok(resolvedPayload.value.items.some(i => i.kind === 'skill'), 'resolved bundle includes prerequisite skills');

    // Explicit maxBytes disables auto-drain so manual pagination stays intact.
    const resolvedSmall = await runRho([
      'tool', 'resolve',
      JSON.stringify({ catalogRef, selected: ['kernel.run', 'composition.apply', 'document.read'], maxBytes: 4096 }),
      '--as', 'resolve-tester', '--project', live.root, '--state-dir', paths.state,
    ]);
    assert.equal(resolvedSmall.code, 0, resolvedSmall.stderr);
    const smallPayload = JSON.parse(resolvedSmall.stdout);
    assert.equal(smallPayload.value.complete, false, 'explicit small maxBytes preserves manual pagination');
    assert.ok(typeof smallPayload.value.next === 'string' && smallPayload.value.next.length > 0);

    // Batch 2 (P2): `rho remove --missing` cleans all missing-root projects in one pass, and multi-folder remove works.
    const removeMissing = await runRho(['remove', '--missing', '--state-dir', paths.state, '--json']);
    assert.equal(removeMissing.code, 0, removeMissing.stderr);
    const removedMissingJson = JSON.parse(removeMissing.stdout);
    assert.deepEqual(removedMissingJson.removed.map(r => r.projectId).sort(), registered.map(p => p.id).sort());

    // Re-running `--missing` when none are missing succeeds with empty list.
    const removeMissingAgain = await runRho(['remove', '--missing', '--state-dir', paths.state, '--json']);
    assert.equal(removeMissingAgain.code, 0, removeMissingAgain.stderr);
    assert.deepEqual(JSON.parse(removeMissingAgain.stdout), { removed: [] });

    // Multi-folder `rho remove dir1 dir2` removes multiple projects in one command.
    await fs.mkdir(path.join(projectsRoot, 'multi-a'), { recursive: true });
    await fs.mkdir(path.join(projectsRoot, 'multi-b'), { recursive: true });
    const multiA = await admin.call('project.open', { path: 'multi-a' });
    const multiB = await admin.call('project.open', { path: 'multi-b' });
    const removeMulti = await runRho(['remove', multiA.root, multiB.root, '--state-dir', paths.state, '--json']);
    assert.equal(removeMulti.code, 0, removeMulti.stderr);
    const multiJson = JSON.parse(removeMulti.stdout);
    assert.equal(multiJson.removed.length, 2);
    const remaining = await admin.call('project.list', {});
    assert.deepEqual(remaining.map(p => p.id), [live.id]);
  } finally {
    await service.close();
  }
});
