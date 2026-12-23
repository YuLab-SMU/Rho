import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { WorkLayersService, readColdManagedOperations } from '../dist/graph/service.js';
import { evaluateStopCheck } from '../dist/graph/cli.js';
import { Discovery, preseedProjectContracts } from '../dist/discovery.js';
import { notesInstructions } from '../dist/project-notes.js';

const agentRequire = createRequire(import.meta.resolve('@rho-workspace/plugin-agent'));
const { Client } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/index.js')));
const { StdioClientTransport } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/stdio.js')));

async function connectMcp(file, env = {}) {
  const client = new Client({ name: 'wp11-test', version: '1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(import.meta.resolve('@rho-workspace/plugin-agent/mcp'))],
    env: { PATH: process.env.PATH, RHO_AGENT_CONNECTION: file, ...env },
    stderr: 'pipe',
  });
  transport.stderr.resume();
  await client.connect(transport);
  return client;
}

async function mcpCall(client, name, args) {
  const reply = await client.callTool({ name, arguments: args });
  return JSON.parse(reply.content[0].text);
}

test('WP11 + WP14: 1-step operation-only preseeded rho_call, defaulted data.page, optional replyTo & rho_graph_read self-healing', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp11-mcp-'));
  const stateDir = path.join(root, 'state');
  const service = await new RhoService({ root, stateDir, coreBinary: '/missing', rscript: '/missing', example: false }).start();
  let client;
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const proj = await admin.call('project.create', { name: 'wp11-handoff' });
    const csvPath = path.join(proj.root, 'outputs', 'partial_fit.csv');
    await fs.mkdir(path.dirname(csvPath), { recursive: true });
    const csvBody = 'sample_id,value\ns1,1.25\ns2,2.50\n';
    await fs.writeFile(csvPath, csvBody);

    const reg = await admin.call('resource.register', {
      projectId: proj.id,
      expectedDigest: createHash('sha256').update(csvBody).digest('hex'),
      declaration: {
        path: 'outputs/partial_fit.csv',
        kind: 'table',
        format: {
          encoding: 'csv',
          key: { column: 'sample_id', namespace: 'samples' },
          columns: [
            { name: 'sample_id', type: 'string', nullValues: [] },
            { name: 'value', type: 'number', nullValues: [] },
          ],
        },
      },
    });
    const created = await admin.call('annotation.create', {
      projectId: proj.id,
      annotationId: 'handoff-1',
      expectedVersion: 0,
      changeId: 'create-1',
      text: 'Verify partial rows and reply cleanly.',
      anchor: {
        kind: 'table',
        resource: { id: reg.id, version: reg.version },
        path: 'outputs/partial_fit.csv',
        entities: ['s1'],
      },
    });
    await admin.call('annotation.update', {
      projectId: proj.id,
      annotationId: 'handoff-1',
      expectedVersion: created.version,
      changeId: 'handoff-flag-1',
      handoff: { targetConversationId: null },
    });

    const connFile = path.join(stateDir, 'agent-wp11.json');
    await service.agentConnection(proj.id, 'wp11-agent', connFile);
    const principal = service.state.principals.find(p => p.projectId === proj.id && p.profile === 'layered-business');
    const seeded = await preseedProjectContracts(
      new Discovery(service.plugins, service.state.projects.find(p => p.id === proj.id), principal, null, []),
      stateDir,
      ['data.page', 'annotation.reply', 'project.paths'],
    );
    assert.ok(seeded['data.page'] && seeded['annotation.reply'] && seeded['project.paths']);

    client = await connectMcp(connFile);

    // 1. data.page succeeds in 1 step using operation-only rho_call with omitted offset & limit!
    const paged = await mcpCall(client, 'rho_call', {
      operation: 'data.page',
      input: { resource: { id: reg.id, version: reg.version } },
    });
    assert.equal(paged.ok, true, JSON.stringify(paged));
    assert.equal(paged.value.offset, 0);
    assert.equal(paged.value.rows.length, 2);

    // 2. annotation.reply succeeds in 1 step without contractRef AND without replyTo!
    const replied = await mcpCall(client, 'rho_call', {
      operation: 'annotation.reply',
      input: {
        annotationId: 'handoff-1',
        expectedVersion: 2,
        changeId: 'reply-1-step',
        text: 'Verified 2 partial rows via data.page.',
      },
    });
    assert.equal(replied.ok, true, JSON.stringify(replied));
    assert.equal(replied.value.version, 3);
    assert.equal(replied.value.messages.length, 2);
    assert.equal(replied.value.messages[1].replyTo, created.messages[0].id);

    // 3. rho_graph_read unwraps accidental rho_call envelope `{ contractRef, input: {} }` without error.
    const unwrapped = await client.callTool({
      name: 'rho_graph_read',
      arguments: { contractRef: 'a'.repeat(64), input: {} },
    });
    assert.equal(unwrapped.isError, false, unwrapped.content?.[0]?.text);

    // 4. rho_graph_read invalid unknown field reports field-level Ajv diagnostic + allowedFields.
    const badGraph = await mcpCall(client, 'rho_graph_read', { bogusField: 123 });
    assert.equal(badGraph.ok, false);
    assert.equal(badGraph.error.kind, 'invalid');
    assert.match(badGraph.error.message, /unknown field "bogusField"/);
    assert.ok(Array.isArray(badGraph.error.details.allowedFields));

    // 5. notesInstructions shows valid offset: 0 on data.page, zero-read notes.append, 1st-class rho_kernel_run & action.lookup without raw 64-hex contractRefs.
    const instr = notesInstructions('c-1', {
      notebook: true,
      workGraph: true,
      preseededContracts: {
        'kernel.run': 'a'.repeat(64),
        'annotation.reply': 'b'.repeat(64),
        'data.page': 'c'.repeat(64),
        'action.lookup': 'd'.repeat(64),
      },
    });
    assert.match(instr, /operation: "data\.page".*offset: 0, limit: 50/);
    assert.match(instr, /rho_kernel_run/);
    assert.match(instr, /operation: "notes\.append"/);
    assert.match(instr, /operation: "action\.lookup"/);
    assert.match(instr, /preserve `"unknown"` honestly/);
    assert.ok(!/[a-f0-9]{64}/.test(instr), 'no raw 64-hex contractRef hashes in prompt prose');
  } finally {
    await client?.close().catch(() => {});
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('WP12 + WP13: cold pending operations digest, <60-line Notes tail map, completed-turn non-zero shell hygiene & one-shot Stop hook', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp12-wp13-'));
  const svc = new WorkLayersService({ nativeSources: { claudeDir: path.join(dir, 'no-c'), codexDir: path.join(dir, 'no-x') } });
  try {
    // 1. Persist a simulated unconfirmed Core operation in `.rho/rho/operations` (no host.sock present).
    const opsDir = path.join(dir, '.rho', 'rho', 'operations');
    await fs.mkdir(opsDir, { recursive: true });
    const opHash = 'e'.repeat(64);
    await fs.writeFile(
      path.join(opsDir, `${opHash}.json`),
      JSON.stringify({
        operationId: 'op-primary-fit-01',
        principal: 'operator',
        projectId: 'p-e3',
        action: 'r.execute',
        acceptedAt: '2026-12-12T23:00:00.000Z',
        delivery: 'unknown',
        execution: 'unknown',
        native: null,
      }),
    );

    const pending = await readColdManagedOperations(dir);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].operationId, 'op-primary-fit-01');
    assert.equal(pending[0].execution, 'unknown');

    // Digest surfaces EXECUTION Priority 0a even with 0 conversations and 0 open notes, and sets hasPriorWork=true.
    const digEmpty = await svc.digest({ id: 'p-e3', name: 'e3-demo', root: dir }, 350);
    assert.equal(digEmpty.hasPriorWork, true);
    assert.match(digEmpty.digest, /EXECUTION op-primary-fit-01 \[status=unknown/);
    assert.match(digEmpty.digest, /resource\.list/);
    assert.match(digEmpty.digest, /NEVER replay/);

    // Even when a stale `.rho/host.sock` remains on disk and persisted JSON says `execution: "active"`,
    // cold read MUST report `unconfirmed` (never `status=active`), preventing epistemic collapse.
    await fs.writeFile(path.join(dir, '.rho', 'host.sock'), '');
    await fs.writeFile(
      path.join(opsDir, `${opHash}.json`),
      JSON.stringify({
        operationId: 'op-primary-fit-01',
        principal: 'operator',
        projectId: 'p-e3',
        action: 'r.execute',
        acceptedAt: '2026-12-12T23:00:00.000Z',
        delivery: 'answered',
        execution: 'active',
        native: { pid: 53, terminal: false },
      }),
    );
    const pendingStaleSock = await readColdManagedOperations(dir);
    assert.equal(pendingStaleSock[0].execution, 'unconfirmed');
    const digStaleSock = await svc.digest({ id: 'p-e3', name: 'e3-demo', root: dir }, 350);
    assert.match(digStaleSock.digest, /EXECUTION op-primary-fit-01 \[outcome=unconfirmed/);
    assert.doesNotMatch(digStaleSock.digest, /status=active|preserve execution="active"/);

    // 2. Short 12-line project-notes.md still emits Notes tail-offset map, AND completed turn with exitCode=1 probe does NOT tag [failed].
    const shortNotes = [
      '## Stage 1 Baseline',
      '<!-- rho:session c-1 -->',
      '### Question',
      'Baseline analysis.',
      '### Key results',
      '- Finished clean summary ([results.csv](results.csv)).',
    ].join('\n');
    await fs.writeFile(path.join(dir, 'project-notes.md'), shortNotes);
    await fs.writeFile(path.join(dir, 'results.csv'), 'x\n1\n');
    const iso = (s) => new Date(Date.UTC(2026, 11, 12, 12, 0, s)).toISOString();
    const convCompletedWithBenignExit1 = {
      id: 'c-1',
      title: 'Stage 1 Baseline',
      agent: 'Claude Code',
      principal: 'agent:1',
      sessionId: null,
      trashed: false,
      turns: [{
        id: 't1',
        by: 'local',
        text: 'Run baseline check.',
        sentAt: iso(1),
        startedAt: iso(1),
        endedAt: iso(10),
        state: 'completed',
        model: 'test',
        steps: [
          { kind: 'tool', id: 's1', tool: 'Bash', at: iso(2), detail: 'tail -30 project-notes.md', outcome: 'failed', exitCode: 1 },
          { kind: 'text', id: 's2', at: iso(9), text: 'Done.' },
        ],
        files: { changed: [{ path: 'results.csv', change: 'added', modifiedAt: iso(5), bytes: 4 }], omitted: 0, partial: false },
      }],
    };
    const digShort = await svc.digest({ id: 'p-e3', name: 'e3-demo', root: dir }, 350, {
      readConversations: async () => [convCompletedWithBenignExit1],
    });
    assert.match(digShort.digest, /Notes: project-notes\.md \(6L.*notes\.append/);
    assert.doesNotMatch(digShort.digest, /\[failed(?::\d+)?\]/, `completed turn with benign exitCode=1 must not emit [failed]:\n${digShort.digest}`);

    // 3. One-shot Stop continuity check (`evaluateStopCheck`).
    const stopDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-stop-check-'));
    try {
      const convDir = path.join(stopDir, '.rho', 'rho', 'conversations');
      const annDir = path.join(stopDir, '.rho', 'plugins', 'annotations');
      await fs.mkdir(convDir, { recursive: true });
      await fs.mkdir(annDir, { recursive: true });
      const startedIso = new Date(Date.now() - 5000).toISOString();
      await fs.writeFile(
        path.join(convDir, 'c-run1.json'),
        JSON.stringify({
          id: 'c-run1',
          updatedAt: startedIso,
          turns: [{ id: 't1', state: 'running', sentAt: startedIso }],
        }),
      );
      await fs.writeFile(
        path.join(annDir, 'state.json'),
        JSON.stringify([{
          annotationId: 'handoff-note-1',
          version: 2,
          status: 'open',
          handoff: { requestedAt: startedIso, requestedBy: 'browser:local' },
          anchor: { kind: 'table', path: 'results/table.csv', entities: ['g1'] },
          messages: [{ id: 'a'.repeat(64), author: 'browser:local', at: startedIso, draft: { text: 'Adopt v4.' } }],
          reads: [],
        }]),
      );
      // Simulate Agent writing a deliverable without updating project-notes.md or replying to sticky note.
      await fs.writeFile(path.join(stopDir, 'answers_step1.json'), '{"q1": 1}\n');

      // Stop hook fires once for session s-1.
      const first = await evaluateStopCheck(stopDir, { session_id: 's-1', stop_hook_active: false });
      assert.equal(first.decision, 'block');
      assert.match(first.reason, /handoff-note-1/);
      assert.match(first.reason, /project-notes\.md/);

      // Second call for same session_id is unconditionally silent (one-shot marker).
      const second = await evaluateStopCheck(stopDir, { session_id: 's-1', stop_hook_active: false });
      assert.deepEqual(second, {});

      // stop_hook_active=true is unconditionally silent even for a fresh session_id.
      const reentrant = await evaluateStopCheck(stopDir, { session_id: 's-2', stop_hook_active: true });
      assert.deepEqual(reentrant, {});

      // Even if the agent read the sticky note (`reads` recorded, `unread: false`) without replying,
      // a fresh session still triggers once until an agent reply is posted.
      await fs.writeFile(
        path.join(annDir, 'state.json'),
        JSON.stringify([{
          annotationId: 'handoff-note-1',
          version: 2,
          status: 'open',
          handoff: { requestedAt: startedIso, requestedBy: 'browser:local' },
          anchor: { kind: 'table', path: 'results/table.csv', entities: ['g1'] },
          messages: [{ id: 'a'.repeat(64), author: 'browser:local', at: startedIso, draft: { text: 'Adopt v4.' } }],
          reads: [{ principal: 'agent:1', at: startedIso, versionRead: 2 }],
        }]),
      );
      const readWithoutReply = await evaluateStopCheck(stopDir, { session_id: 's-2b', stop_hook_active: false });
      assert.equal(readWithoutReply.decision, 'block');
      assert.match(readWithoutReply.reason, /handoff-note-1/);

      // Once replied and project-notes.md contains session marker, fresh session s-3 is completely silent.
      await fs.writeFile(
        path.join(stopDir, 'project-notes.md'),
        '## Analysis\n<!-- rho:session c-run1 -->\n### Key results\n- Done.\n',
      );
      await fs.writeFile(
        path.join(annDir, 'state.json'),
        JSON.stringify([{
          annotationId: 'handoff-note-1',
          version: 3,
          status: 'open',
          handoff: { requestedAt: startedIso, requestedBy: 'browser:local' },
          anchor: { kind: 'table', path: 'results/table.csv', entities: ['g1'] },
          messages: [
            { id: 'a'.repeat(64), author: 'browser:local', at: startedIso, draft: { text: 'Adopt v4.' } },
            { id: 'b'.repeat(64), author: 'agent:1', at: startedIso, replyTo: 'a'.repeat(64), draft: { text: 'Done.' } },
          ],
          reads: [],
        }]),
      );
      const clean = await evaluateStopCheck(stopDir, { session_id: 's-3', stop_hook_active: false });
      assert.deepEqual(clean, {});
    } finally {
      await fs.rm(stopDir, { recursive: true, force: true });
    }
  } finally {
    svc.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
