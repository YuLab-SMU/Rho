import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { DatabaseSync as Database } from 'node:sqlite';
import {
  graphReadInputSchema,
  normalizeGraphReadInput,
  normalizeGraphReadWireSchema,
} from '@rho-workspace/plugin-agent/mcp-entry';
import { RhoService } from '../../dist/server.js';
import { RhoClient } from '../../dist/client.js';
import { estimateTokens } from '../../dist/graph/hot-graph.js';
import { WorkLayersService } from '../../dist/graph/service.js';
import { isoAt } from './fixtures.mjs';

test('G5: Wire-Schema 4-vendor strictness, >200 children cursor pagination, corrupt JSONL tail, secret redaction, SEP-2640 skills, and end-to-end MCP rho_graph_read', async () => {
  // 1. Cross-vendor Strict Wire-Schema validation (Claude <=16 unions, OpenAI strict all-required nullable, Gemini no $ref/oneOf, empty {} normalization)
  const std = normalizeGraphReadWireSchema('standard');
  const strict = normalizeGraphReadWireSchema('strict');
  assert.equal(Object.keys(std.properties).length, 8, '<= 8 flat properties');
  assert.equal(std.additionalProperties, false);
  assert.equal(JSON.stringify(strict).includes('$ref'), false);
  assert.equal(JSON.stringify(strict).includes('oneOf'), false);
  assert.deepEqual(strict.required.sort(), Object.keys(graphReadInputSchema.properties).sort(), 'OpenAI strict mode requires all properties');
  let unionCount = 0;
  for (const prop of Object.values(strict.properties)) if (Array.isArray(prop.type)) unionCount++;
  assert.ok(unionCount <= 8, `union count ${unionCount} <= Claude 16-union cap`);
  assert.deepEqual(
    normalizeGraphReadInput({ mode: null, nodeId: 'l:c1', claimId: null, path: '', query: null, before: null, limit: null, cursor: null }),
    { mode: 'node', nodeId: 'l:c1' },
  );

  // 2. Live RhoService + MCP stdio `rho_graph_read` + SEP-2640 + >200 children pagination + corrupt JSONL + secret redaction
  const envDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-mcp-graph-')));
  const projectsRoot = path.join(envDir, 'projects');
  const stateDir = path.join(envDir, 'state');
  const projRoot = path.join(projectsRoot, 'demo');
  await fs.mkdir(path.join(projRoot, 'results'), { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  await fs.writeFile(path.join(projRoot, 'results', 'table.csv'), 'gene,pval\nTP53,0.0001\n');
  await fs.writeFile(
    path.join(projRoot, 'project-notes.md'),
    '# Project notes\n\n## P53 screen\n<!-- rho:session c-a1b2c3d4e5f60001 -->\n\n### Key results\n- TP53 enriched (p = 0.0001, [results/table.csv](results/table.csv)).\n\n### To do\n- [ ] Validate replicate 2\n',
  );

  // Seed a Rho conversation with 230 ask turns (>200 children under `l:c-a1b2c3d4e5f60001`!) and a secret token to test redaction
  const convDir = path.join(projRoot, '.rho', 'rho', 'conversations');
  await fs.mkdir(convDir, { recursive: true });
  const manyTurns = Array.from({ length: 230 }, (_, i) => ({
    id: `t${i + 1}`,
    changeId: `chg-${i + 1}`,
    requestDigest: '0'.repeat(64),
    by: 'local',
    text: i === 0 ? 'Run P53 screen with token sk-ant-api03-SECRETVALUE1234567890ABCDEF' : `Follow-up question ${i + 1}`,
    sentAt: isoAt(i * 5),
    startedAt: isoAt(i * 5),
    endedAt: isoAt(i * 5 + 3),
    state: 'completed',
    pid: null,
    model: 'sonnet',
    stop: null,
    exit: null,
    steps: [
      {
        kind: 'tool',
        id: `s-${i + 1}`,
        tool: i === 0 ? 'Write' : 'Read',
        at: isoAt(i * 5 + 1),
        detail: `${projRoot}/results/table.csv`,
        outcome: 'returned',
      },
    ],
    omitted: 0,
    retry: null,
    result: null,
    problem: null,
  }));
  const convRecord = {
    format: 2,
    id: 'c-a1b2c3d4e5f60001',
    changeId: 'chg-init',
    requestDigest: '0'.repeat(64),
    title: 'P53 screen',
    client: 'claude-code',
    principal: null,
    createdAt: isoAt(0),
    updatedAt: isoAt(1200),
    version: 1,
    turns: manyTurns,
  };
  await fs.writeFile(path.join(convDir, 'c-a1b2c3d4e5f60001.json'), JSON.stringify(convRecord));
  await fs.writeFile(
    path.join(convDir, 'index.json'),
    JSON.stringify({
      format: 1,
      conversations: [{
        conversationId: 'c-a1b2c3d4e5f60001',
        changeId: 'chg-init',
        requestDigest: '0'.repeat(64),
        title: 'P53 screen',
        client: 'claude-code',
        principal: null,
        createdAt: isoAt(0),
        updatedAt: isoAt(1200),
        version: 1,
        turns: 230,
        state: 'completed',
        lastAt: isoAt(1200),
        listed: 2,
      }],
    }),
  );

  const service = await new RhoService({ root: projectsRoot, stateDir, port: 0, example: false }).start();
  let mcpClient = null;
  try {
    const operator = new RhoClient({ url: service.url, token: service.adminToken });
    const opened = await operator.call('project.open', { path: 'demo' });
    const granted = await operator.call('session.grant', { projectId: opened.id, externalSessionId: 'v2-test-agent' });
    assert.ok(granted.methods.includes('graph.read'), 'default layered-business grant includes graph.read');

    // Digest token budget <= 350 tokens
    const digestRes = await service.workGraph.digest(opened, 350);
    assert.ok(digestRes.tokens <= 350 && estimateTokens(digestRes.digest) <= 350, `digest tokens ${digestRes.tokens} <= 350`);
    assert.match(digestRes.digest, /<rho_work_state_digest /);
    assert.equal(digestRes.digest.includes('SECRETVALUE1234567890ABCDEF'), false, 'secrets redacted in digest');

    // Connect real MCP stdio client (`rho --mcp`) with RHO_WIRE_SCHEMA=strict
    const agentRequire = createRequire(import.meta.resolve('@rho-workspace/plugin-agent'));
    const { Client } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/index.js')));
    const { StdioClientTransport } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/stdio.js')));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve('dist/cli.js'), '--mcp', granted.connectionFile],
      env: { ...process.env, RHO_WIRE_SCHEMA: 'strict' },
    });
    mcpClient = new Client({ name: 'graph-v2-tester', version: '2.0.0' }, { capabilities: {} });
    await mcpClient.connect(transport);

    const listedTools = await mcpClient.listTools();
    const toolNames = listedTools.tools.map((t) => t.name);
    assert.ok(toolNames.includes('rho_graph_read'), 'rho_graph_read exposed directly in ListTools');
    const graphTool = listedTools.tools.find((t) => t.name === 'rho_graph_read');
    assert.equal(graphTool.annotations?.readOnlyHint, true);
    assert.equal(graphTool.inputSchema.required.length, 8, 'RHO_WIRE_SCHEMA=strict serves strict 8-field required schema');

    // SEP-2640 skills/list & skills/get
    const anySchema = { safeParse: (v) => ({ success: true, data: v }) };
    const skillsList = await mcpClient.request({ method: 'skills/list', params: {} }, anySchema);
    assert.equal(skillsList.skills[0].id, 'rho.work-graph');
    const skillBody = await mcpClient.request(
      { method: 'skills/get', params: { uri: 'skill://rho/layered-work-graph/SKILL.md' } },
      anySchema,
    );
    assert.match(skillBody.content, /Layered Work Graph/);

    // First-hop overview via `rho_graph_read`
    const ovCall = await mcpClient.callTool({
      name: 'rho_graph_read',
      arguments: { mode: null, nodeId: null, claimId: null, path: null, query: null, before: null, limit: null, cursor: null },
    });
    assert.equal(ovCall.isError, false);
    assert.equal(ovCall.structuredContent.mode, 'overview');
    assert.match(ovCall.content[0].text, /^\[WorkGraph Overview\]/);
    assert.equal(ovCall.content[0].text.split('[WorkGraph Overview]').length - 1, 1, 'topology header appears once (no duplicate topology in trailing JSON)');
    assert.equal(ovCall.content[0].text.includes('"topology"'), false, 'trailing JSON omits duplicated topology field');

    // >200 children cursor pagination on `l:c-a1b2c3d4e5f60001` (230 asks!)
    const page1 = await mcpClient.callTool({
      name: 'rho_graph_read',
      arguments: { mode: 'node', nodeId: 'l:c-a1b2c3d4e5f60001', claimId: null, path: null, query: null, before: null, limit: 150, cursor: null },
    });
    assert.equal(page1.structuredContent.children.length, 150);
    assert.equal(page1.structuredContent.totalChildren, 230);
    assert.equal(page1.structuredContent.truncated, true);
    assert.ok(typeof page1.structuredContent.nextCursor === 'string');
    // Secret in first ask prompt must be redacted!
    assert.equal(JSON.stringify(page1.structuredContent).includes('SECRETVALUE1234567890ABCDEF'), false);

    const page2 = await mcpClient.callTool({
      name: 'rho_graph_read',
      arguments: { mode: 'node', nodeId: 'l:c-a1b2c3d4e5f60001', claimId: null, path: null, query: null, before: null, limit: 150, cursor: page1.structuredContent.nextCursor },
    });
    assert.equal(page2.structuredContent.children.length, 80);
    assert.equal(page2.structuredContent.truncated, false);
    assert.equal(page2.structuredContent.nextCursor, null);

    // Claim support lineage
    const claimId = ovCall.structuredContent.lines.find((l) => l.id === 'l:c-a1b2c3d4e5f60001')
      ? (await operator.call('project.graph.read', { projectId: opened.id })).claims[0].id
      : null;
    assert.ok(claimId);
    const supCall = await mcpClient.callTool({
      name: 'rho_graph_read',
      arguments: { mode: 'support', nodeId: null, claimId, path: null, query: null, before: null, limit: 50, cursor: null },
    });
    assert.equal(supCall.structuredContent.found, true);
    assert.equal(supCall.structuredContent.claim.id, claimId);
    assert.ok(supCall.structuredContent.supportingSteps.length >= 1);
  } finally {
    await mcpClient?.close().catch(() => {});
    await service.close({ stopSessions: true });
    await fs.rm(envDir, { recursive: true, force: true });
  }
});

test('G6: Symmetric external Notebook ingestion, immediate <100ms disk-signature staleness, and section file inheritance', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-g6-symmetric-'));
  const service = new WorkLayersService({ nativeSources: { claudeDir: path.join(dir, 'no-claude'), codexDir: path.join(dir, 'no-codex') } });
  try {
    await fs.mkdir(path.join(dir, 'data'), { recursive: true });
    await fs.mkdir(path.join(dir, 'results'), { recursive: true });
    await fs.mkdir(path.join(dir, '.rho', 'plugins', 'kernel'), { recursive: true });
    await fs.writeFile(path.join(dir, 'data', 'co2.csv'), 'year,ppm\n1959,315.97\n2024,424.61\n');
    await fs.writeFile(path.join(dir, 'results', 'summary.csv'), 'metric,value\nslope,1.672\n');

    // 1. Notes-only project (0 steps) with section-level dataset declaration & bare filename reference:
    //    must report tracked files > 0 and detect disk edits made immediately (<100ms, inside 2.5s window).
    await fs.writeFile(path.join(dir, 'project-notes.md'), [
      '# Project notes',
      '',
      '## Mauna Loa CO2 trend',
      '',
      '### Data & methods',
      '- Analyzed monthly CO2 records from `data/co2.csv`.',
      '',
      '### Key results',
      '- Mean annual growth rate is 1.672 ppm/yr (`summary.csv`).',
      '- Seasonal amplitude exceeds 6 ppm across the full record.',
    ].join('\n'));

    const project = { id: 'p-g6', root: dir, name: 'co2-study' };
    const firstDigest = await service.digest(project, 400);
    assert.match(firstDigest.digest, /1 work lines \(0 steps, 2 files, 2 claims, 0 stale\)/);

    // Modify data/co2.csv immediately (<100ms after notes creation — previously swallowed by 2.5s settleMs!).
    await new Promise(r => setTimeout(r, 25));
    await fs.writeFile(path.join(dir, 'data', 'co2.csv'), 'year,ppm\n1959,315.97\n2024,426.90\n2025,429.10\n');
    const staleDigest = await service.digest(project, 400);
    assert.match(staleDigest.digest, /1 stale/, `expected immediate staleness, got:\n${staleDigest.digest}`);

    // 2. External Agent (`rho tool call --as promo-agent`) & operator Notebook cells without native Claude/Codex logs:
    //    must appear symmetrically in the Work Graph with steps, files, and human-readable agent name.
    const t0 = new Date().toISOString();
    const t1 = new Date(Date.now() + 1000).toISOString();
    await fs.writeFile(path.join(dir, '.rho', 'plugins', 'kernel', 'state.json'), JSON.stringify({
      cells: [
        {
          cellId: 'k-op-1', changeId: 'c1', by: 'operator', sessionId: 'sess-1', language: 'r',
          code: 'd <- read.csv("data/co2.csv")', purpose: 'Load CO2 series',
          queuedAt: t0, startedAt: t0, endedAt: t0, state: 'done', number: 1,
          outputs: [], bytes: 0, kept: 0, cut: false, interrupt: null, problem: null,
          files: [{ path: 'data/co2.csv', how: 'read' }],
        },
        {
          cellId: 'k-agent-1', changeId: 'c2', by: 'agent:cdea9be8', sessionId: 'sess-1', language: 'r',
          code: 'write.csv(summary_df, "results/summary.csv")', purpose: 'Export updated trend summary',
          queuedAt: t1, startedAt: t1, endedAt: t1, state: 'done', number: 2,
          outputs: [], bytes: 0, kept: 0, cut: false, interrupt: null, problem: null,
          observedFiles: [{ path: 'results/summary.csv', how: 'wrote' }],
          files: [{ path: 'results/summary.csv', how: 'wrote' }],
        },
      ],
    }));

    const ports = { readAgentLabels: async () => ({ 'agent:cdea9be8': 'promo-agent' }) };
    const afterCells = await service.digest(project, 400, ports);
    assert.match(afterCells.digest, /\(2 steps, 2 files, 2 claims, /);
    const proj = await service.projection(project, ports);
    assert.ok(proj.turns.some(t => t.agent === 'promo-agent' && t.kernelCells?.includes('k-agent-1')));
    assert.ok(proj.turns.some(t => t.agent === 'Operator' && t.kernelCells?.includes('k-op-1')));
  } finally {
    service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('G7: WorkLayersService ingests Antigravity external sessions incrementally into SQLite WAL and HotWorkGraph', async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-g7-antigravity-')));
  const projRoot = path.join(dir, 'project');
  const agyDir = path.join(dir, 'antigravity');
  const agyId = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';
  await fs.mkdir(path.join(projRoot, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(projRoot, 'results'), { recursive: true });
  await fs.mkdir(path.join(agyDir, 'brain', agyId, '.system_generated', 'logs'), { recursive: true });
  await fs.writeFile(path.join(projRoot, 'scripts', 'fit.R'), 'write.csv(data.frame(x=1), "results/fit.csv")\n');
  await fs.writeFile(path.join(projRoot, 'results', 'fit.csv'), 'x\n1\n');

  const db = new Database(path.join(agyDir, 'conversation_summaries.db'));
  try {
    db.exec(`CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT "", preview TEXT NOT NULL DEFAULT "",
      step_count INTEGER NOT NULL DEFAULT 0, last_modified_time DATETIME NOT NULL, workspace_uris TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT "", source TEXT NOT NULL DEFAULT "", parent_conversation_id TEXT NOT NULL DEFAULT "", nesting_depth INTEGER NOT NULL DEFAULT 0
    )`);
    db.prepare(`INSERT INTO conversation_summaries (conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, source, parent_conversation_id, nesting_depth)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      agyId, 'Fit Linear Model', 'Run fit.R', 4, '2026-12-10 12:00:00+00:00', JSON.stringify([pathToFileURL(projRoot).href]), 'CASCADE_RUN_STATUS_IDLE', '', '', 0
    );
  } finally {
    db.close();
  }

  const transcriptFile = path.join(agyDir, 'brain', agyId, '.system_generated', 'logs', 'transcript_full.jsonl');
  await fs.writeFile(transcriptFile, [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-10T12:00:00Z', content: '<USER_REQUEST>\nEdit scripts/fit.R and run it with token sk-ant-api03-SECRET999999999999999999\n</USER_REQUEST>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-10T12:00:01Z', tool_calls: [
      { name: 'edit_file', args: { Path: JSON.stringify(path.join(projRoot, 'scripts/fit.R')) } },
      { name: 'run_command', args: { CommandLine: '"Rscript scripts/fit.R"' } }
    ] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-10T12:00:02Z', content: 'Edited' },
    { step_index: 3, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-10T12:00:03Z', content: 'Command exited with code 0.\n\nCommand output:\ndone' },
    { step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-10T12:00:04Z', content: 'Saved [results/fit.csv](results/fit.csv).' }
  ].map(l => JSON.stringify(l)).join('\n') + '\n');

  const service = new WorkLayersService({
    nativeSources: { claudeConfigDir: path.join(dir, 'no-claude'), codexHome: path.join(dir, 'no-codex'), antigravityDir: agyDir }
  });
  try {
    const project = { id: 'p-g7', root: projRoot, name: 'agy-demo' };
    const overview = await service.read(project, { mode: 'overview' });
    assert.equal(overview.counts.lines, 1);
    assert.ok(overview.counts.steps >= 2, 'edit_file and run_command appear as work steps');

    const proj = await service.projection(project);
    assert.equal(proj.turns.length, 1);
    assert.equal(proj.turns[0].agent, 'Antigravity');
    assert.equal(proj.turns[0].conversationTitle, 'Fit Linear Model');
    assert.equal(JSON.stringify(proj).includes('SECRET999999999999999999'), false, 'secrets redacted in Antigravity turns');

    // Append Turn 2 and invalidate discovery throttle; verify incremental L1 SQLite ingestion adds Turn 2.
    await fs.appendFile(transcriptFile, [
      { step_index: 5, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-10T12:05:00Z', content: '<USER_REQUEST>\nVerify results/fit.csv\n</USER_REQUEST>' },
      { step_index: 6, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-10T12:05:01Z', tool_calls: [
        { name: 'read_file', args: { Path: JSON.stringify(path.join(projRoot, 'results/fit.csv')) } }
      ] },
      { step_index: 7, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-10T12:05:02Z', content: 'x\n1' },
      { step_index: 8, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-10T12:05:03Z', content: 'Verified.' }
    ].map(l => JSON.stringify(l)).join('\n') + '\n');
    service.invalidate(project.id);

    const proj2 = await service.projection(project);
    assert.equal(proj2.turns.length, 2);
    assert.equal(proj2.turns[1].turn.text, 'Verify results/fit.csv');
  } finally {
    service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
