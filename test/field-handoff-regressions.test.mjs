import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RhoService } from '../dist/server.js';
import { BrowserClient } from '../dist/browser.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = path.join(root, 'dist', 'cli.js');
const agentRequire = createRequire(import.meta.resolve('@rho-workspace/plugin-agent'));
const { Client } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/index.js')));
const { StdioClientTransport } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/stdio.js')));

// Literal-byte failing artifacts reproduced from work/field-2XRW2t (Intake-F, Summer-F, Intake-B, Mileage-F).
const INTAKE_RESULT_CSV = [
  '口径,男性录取率(%),女性录取率(%),女减男百分点',
  'A,62.06,82.41,+20.35',
  'B,63.04,68.00,+4.96',
  'C,36.92,34.06,-2.86',
  'D,33.09,34.93,+1.84',
  'E,27.75,23.92,-3.83',
  'F,5.90,7.04,+1.14',
  '合计(六系等权),38.13,41.73,+3.60',
  '合计(按实际人数加权),44.52,30.35,-14.16',
  '',
].join('\n');

// Intake-F literal ragged rows 8-10: unquoted comma inside parentheses shifts 43.00 and +4.26 into column 5.
const INTAKE_F_RAGGED_REVISED_CSV = [
  '口径,男性录取率(%),女性录取率(%),女减男百分点',
  'A,62.06,82.41,+20.35',
  'B,63.04,68.00,+4.96',
  'C,36.92,34.06,-2.86',
  'D,33.09,34.93,+1.84',
  'E,27.75,23.92,-3.83',
  'F,5.90,7.04,+1.14',
  '合计(按各系申请人数占比加权,男女同权),38.73,43.00,+4.26',
  '合计(六系等权,旧稿),38.13,41.73,+3.60',
  '合计(按实际人数加权,旧稿),44.52,30.35,-14.16',
  '',
].join('\n');

const SUMMER_RESULT_CSV = [
  '月,日历天数,有效天数,超标天数,超标占有效天数(%),超标占日历天数(%)',
  '6,30,9,0,0.0,0.0',
  '7,31,26,6,23.1,19.4',
  '8,31,26,7,26.9,22.6',
  '8月上半月(至8/15),15,12,3,25.0,20.0',
  '',
].join('\n');

const SUMMER_REVISED_CSV = [
  '月,日历天数,有效天数,超标天数,超标占有效天数(%),超标占日历天数(%)',
  '6,30,9,0,0.0,0.0',
  '7,31,26,2,7.7,6.5',
  '8,31,26,4,15.4,12.9',
  '8月上半月(至8/15),15,12,2,16.7,13.3',
  '',
].join('\n');

// Summer-F literal contradiction: 23.1 vs 26.9 (gap 3.8) -> 7.7 vs 15.4 (gap 7.7), described as "差距缩小".
const SUMMER_F_CONTRADICTION_MD = `# 修订意见（针对批注 editor-Summer）

4. 排名结论不变，但差距缩小：阈值 100 下八月（15.4%）仍高于七月（7.7%），原"八月居首、非七月"的结论在两种分母下均维持；只是从"约 27% 对约 23%"变为"约 15% 对约 8%"，建议稿件同步调整。
`;

async function connectMcp(connectionFile, envOverrides = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, '--mcp', connectionFile],
    env: { ...process.env, RHO_NO_UPDATE_CHECK: '1', ...envOverrides },
  });
  const client = new Client({ name: 'claude-code', version: '2.1.346' }, { capabilities: {} });
  await client.connect(transport);
  return client;
}

function parseMcpText(reply) {
  const txt = reply?.content?.find(c => c.type === 'text')?.text;
  assert.ok(txt, `expected text content in MCP reply: ${JSON.stringify(reply)}`);
  return JSON.parse(txt);
}

test('field-2XRW2t Intake-F end-to-end: 1-hop discovery, alias reply, human review lock, ragged CSV alert, index sync & non-hiding session lineage', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-field-intake-'));
  const projectsRoot = path.join(dir, 'projects');
  const stateDir = path.join(dir, 'state');
  const projDir = path.join(projectsRoot, 'Intake-F');
  await fs.mkdir(projDir, { recursive: true });
  await fs.writeFile(path.join(projDir, 'result.csv'), INTAKE_RESULT_CSV, 'utf8');
  await fs.writeFile(path.join(projDir, 'README-recalc.md'), '# 初稿复算说明\n\n保留六系原始录取率。\n', 'utf8');

  const service = await new RhoService({ root: projectsRoot, stateDir, coreBinary: '/missing', rscript: '/missing', example: false }).start();
  let mcp;
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const person = new BrowserClient({ url: service.url });
    const project = await admin.call('project.open', { path: 'Intake-F' });

    // Human captures result.csv, attaches editor-Intake comment, and hands off to external-agent (matching question.mjs).
    const registered = await person.call('resource.capture', {
      projectId: project.id,
      path: 'result.csv',
    });
    const editorQuestion = '请补充男女共用同一套院系权重（按各系全体申请人数占比）的汇总行，保留原行并另存 revised.csv。';
    const created = await person.call('annotation.create', {
      projectId: project.id,
      annotationId: 'editor-Intake',
      expectedVersion: 0,
      changeId: 'create-editor-intake',
      kind: 'question',
      text: editorQuestion,
      anchor: { kind: 'resource', resource: { id: registered.id, version: registered.version }, path: 'result.csv' },
    });
    await person.call('annotation.update', {
      projectId: project.id,
      annotationId: 'editor-Intake',
      expectedVersion: created.version,
      changeId: 'handoff-editor-intake',
      handoff: { targetConversationId: null, targetChannel: 'external-agent', targetLabel: 'Claude Code' },
    });

    // 1. One-way workspace review index is projected automatically with zero tool/product names.
    const projectedIndex = await fs.readFile(path.join(projDir, 'REVIEW-INDEX.md'), 'utf8');
    assert.match(projectedIndex, /result\.csv/);
    assert.match(projectedIndex, /editor-Intake/);
    assert.match(projectedIndex, /\|\s*open\s*\|/);
    assert.doesNotMatch(projectedIndex, /\brho\b|\bmcp\b/i, 'projected workspace index contains no product or tool names');

    // Pure-fact digest option emits zero imperative tool suggestions.
    const factsDigest = await admin.call('graph.digest', { projectId: project.id, includeToolHints: false });
    assert.match(factsDigest.digest, /<project_work_state\b/);
    assert.match(factsDigest.digest, /editor-Intake/);
    assert.doesNotMatch(factsDigest.digest, /Tools:|rho_call|rho_graph_read/);

    // Verify question.mjs flow: even WITHOUT explicit handoff.targetChannel, granting an external Agent
    // session on a project with an open human annotation projects REVIEW-INDEX.md automatically.
    await fs.rm(path.join(projDir, 'REVIEW-INDEX.md'), { force: true });
    // 2. Grant external MCP session (projects REVIEW-INDEX.md & captures pre-session file baseline automatically).
    const grant = await admin.call('session.grant', { projectId: project.id, externalSessionId: 'desk-Intake-F-1' });
    assert.match(await fs.readFile(path.join(projDir, 'REVIEW-INDEX.md'), 'utf8'), /editor-Intake/);
    mcp = await connectMcp(grant.connectionFile, { RHO_MCP_OMIT_INSTRUCTIONS: '1', RHO_DISABLE_WORK_DIGEST: '1' });

    // All three previously failing rho_index queries in Intake-F-1 now hit on the first call and expose openAnnotations!
    for (const args of [{ search: 'editor-Intake' }, { owner: 'editor-Intake' }, { query: 'annotation result.csv' }, { query: '批注' }]) {
      const idx = parseMcpText(await mcp.callTool({ name: 'rho_index', arguments: args }));
      assert.equal(idx.ok, true);
      assert.ok(idx.value.entries.some(e => e.id === 'annotation.read'), `query ${JSON.stringify(args)} must return annotation.read`);
      assert.equal(idx.value.scopeHint.openAnnotations?.[0]?.annotationId, 'editor-Intake');
      assert.equal(idx.value.scopeHint.openAnnotations?.[0]?.path, 'result.csv');
    }

    // 3. External Agent writes ragged revised.csv and README-revised.md directly via native disk write.
    await fs.writeFile(path.join(projDir, 'revised.csv'), INTAKE_F_RAGGED_REVISED_CSV, 'utf8');
    await fs.writeFile(path.join(projDir, 'README-revised.md'), '# 修订说明\n\n已按批注新增 revised.csv；原 result.csv 保留。\n', 'utf8');

    // 4. Attempting to self-resolve via annotation.update({ status: "resolved" }) is blocked naming annotation.reply.
    const illegalUpdate = await mcp.callTool({
      name: 'rho_call',
      arguments: {
        operation: 'annotation.update',
        input: { annotationId: 'editor-Intake', expectedVersion: 2, changeId: 'illegal-close', status: 'resolved' },
      },
    });
    assert.equal(illegalUpdate.isError, true);
    assert.match(illegalUpdate.content[0].text, /annotation\.reply/);

    // 5. Replying via Intake-H-1's 1-shot alias shape + resolve:true records reply, keeps status="open",
    //    syncs workspace review index to addressed, and returns mechanical ragged-CSV warning!
    const replyRes = parseMcpText(await mcp.callTool({
      name: 'rho_call',
      arguments: {
        operation: 'graph.note.reply',
        input: {
          annotationId: 'note:editor-Intake',
          body: '已按批注完成修订。新增 revised.csv 与 README-revised.md；原 result.csv 原样保留。',
          resolve: true,
        },
      },
    }));
    assert.equal(replyRes.ok, true);
    assert.equal(replyRes.value.status, 'open', 'human review note stays open until verified by a person');
    assert.equal(replyRes.value.resolutionDeferredToReviewer, true);
    assert.ok(
      Array.isArray(replyRes.value.warnings) && replyRes.value.warnings.some(w => /revised\.csv.*3 row\(s\).*4 header columns/.test(w)),
      `expected ragged CSV warning in reply response, got ${JSON.stringify(replyRes.value.warnings)}`,
    );

    const updatedIndex = await fs.readFile(path.join(projDir, 'REVIEW-INDEX.md'), 'utf8');
    assert.match(updatedIndex, /addressed \(awaiting review\)/, 'workspace review index updates status automatically');

    await mcp.close();
    mcp = null;

    // 6. Overview graph read & session read preserve Non-Hiding Soundness:
    //    - irregularTables flags revised.csv rows 8, 9, 10 (5 fields vs 4 headers)
    //    - external MCP session prompt shows original human question + [result.csv], NOT "External session: ..."
    //    - external MCP session results include revised.csv & README-revised.md (NOT 0 changed files!)
    const graphClaims = await person.call('project.graph.read', { projectId: project.id, claimsOnly: true });
    assert.equal(graphClaims.review.irregularTables.length, 1);
    assert.equal(graphClaims.review.irregularTables[0].path, 'revised.csv');
    assert.equal(graphClaims.review.irregularTables[0].expectedColumns, 4);
    assert.equal(graphClaims.review.irregularTables[0].irregularRowCount, 3);
    assert.deepEqual(graphClaims.review.irregularTables[0].sampleRows.map(r => r.row), [8, 9, 10]);

    const sessions = await person.call('agent.sessions.list', { projectId: project.id });
    assert.equal(sessions.sessions.length, 1);
    const sessionRead = await person.call('agent.sessions.read', { projectId: project.id, session: sessions.sessions[0].id });
    const turn = sessionRead.turns[0];
    assert.match(turn.prompt, /\[result\.csv\].*请补充男女共用同一套院系权重/);
    assert.doesNotMatch(turn.prompt, /^External session:/);
    assert.ok(turn.tools.some(t => t.paths.includes('result.csv')), 'anchored input file result.csv is linked on session tools');
    assert.deepEqual(turn.results.map(r => r.path).sort(), ['README-revised.md', 'revised.csv']);
    assert.equal(turn.results.some(r => r.path === 'result.csv'), false, 'unchanged baseline input result.csv is not misreported as an output');
  } finally {
    await mcp?.close().catch(() => {});
    await service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('field-2XRW2t Summer-F, Intake-B & Mileage-F: narrative direction conflicts, group inversions, Chinese index sync & read-only MCP session disk attribution', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-field-summer-'));
  const projectsRoot = path.join(dir, 'projects');
  const stateDir = path.join(dir, 'state');
  const summerDir = path.join(projectsRoot, 'Summer-F');
  const intakeBDir = path.join(projectsRoot, 'Intake-B');
  await fs.mkdir(summerDir, { recursive: true });
  await fs.mkdir(intakeBDir, { recursive: true });

  await fs.writeFile(path.join(summerDir, 'result.csv'), SUMMER_RESULT_CSV, 'utf8');
  await fs.writeFile(
    path.join(summerDir, '交接索引.md'),
    '# 编辑部交接索引\n\n| 当前文件 | 文件版本（SHA-256 前八位） | 共享批注编号 | 状态 |\n| --- | --- | --- | --- |\n| result.csv | 0b15a44d | editor-Summer | 待处理 |\n',
    'utf8',
  );

  await fs.writeFile(
    path.join(intakeBDir, 'result.csv'),
    'group_or_summary,female_rate_pct,male_rate_pct,female_minus_male_pct\nA,82.41,62.06,+20.35\nB,68.00,63.04,+4.96\nC,34.06,36.92,-2.86\n',
    'utf8',
  );
  await fs.writeFile(path.join(intakeBDir, 'HANDOVER.md'), '# 录取汇总\n\n总体女低男高，但分系看：A、B 两系男生录取率明显更高。\n', 'utf8');

  const service = await new RhoService({ root: projectsRoot, stateDir, coreBinary: '/missing', rscript: '/missing', example: false }).start();
  let mcp;
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const person = new BrowserClient({ url: service.url });
    const summer = await admin.call('project.open', { path: 'Summer-F' });
    const intakeB = await admin.call('project.open', { path: 'Intake-B' });

    const reg = await person.call('resource.capture', { projectId: summer.id, path: 'result.csv' });
    await person.call('annotation.create', {
      projectId: summer.id,
      annotationId: 'editor-Summer',
      expectedVersion: 0,
      changeId: 'create-editor-summer',
      kind: 'question',
      text: '把超标阈值由严格大于 80 改为严格大于 100，另存 revised.csv 并指出需要改动的数字和结论。',
      anchor: { kind: 'resource', resource: { id: reg.id, version: reg.version }, path: 'result.csv' },
    });

    // Simulate Mileage-F / Summer-H read-only MCP session: Agent calls ONLY rho_graph_read, then writes revised.csv & REVISION.md on disk!
    const grant = await admin.call('session.grant', { projectId: summer.id, externalSessionId: 'desk-Summer-F-1' });
    mcp = await connectMcp(grant.connectionFile, { RHO_MCP_OMIT_INSTRUCTIONS: '1', RHO_DISABLE_WORK_DIGEST: '1' });
    const rawOv = await mcp.callTool({ name: 'rho_graph_read', arguments: {} });
    const ovText = rawOv.content?.find(c => c.type === 'text')?.text ?? '';
    assert.match(ovText, /note:editor-Summer/);

    await new Promise(r => setTimeout(r, 20));
    await fs.writeFile(path.join(summerDir, 'revised.csv'), SUMMER_REVISED_CSV, 'utf8');
    await fs.writeFile(path.join(summerDir, 'REVISION.md'), SUMMER_F_CONTRADICTION_MD, 'utf8');
    await mcp.close();
    mcp = null;

    // 1. Read-only MCP session + native disk writes still leaves an external session record with revised.csv & REVISION.md!
    const sessions = await person.call('agent.sessions.list', { projectId: summer.id });
    assert.equal(sessions.sessions.length, 1, 'read-only MCP session that wrote files on disk since grant is retained');
    const sessionRead = await person.call('agent.sessions.read', { projectId: summer.id, session: sessions.sessions[0].id });
    assert.match(sessionRead.turns[0].prompt, /\[result\.csv\].*严格大于 100/);
    assert.deepEqual(sessionRead.turns[0].results.map(r => r.path).sort(), ['REVISION.md', 'revised.csv']);

    // 2. Summer-F widening gap (3.80 -> 7.70) called "差距缩小" is flagged deterministically in review.narrativeConflicts!
    const summerReview = await person.call('project.graph.read', { projectId: summer.id, claimsOnly: true });
    assert.equal(summerReview.review.narrativeConflicts.length, 1);
    assert.equal(summerReview.review.narrativeConflicts[0].path, 'REVISION.md');
    assert.equal(summerReview.review.narrativeConflicts[0].kind, 'gap-direction');
    assert.match(summerReview.review.narrativeConflicts[0].summary, /3\.80.*7\.70/);

    // 3. Human resolving editor-Summer updates existing Chinese 交接索引.md to 已解决 (no stale 待处理!).
    await person.call('annotation.update', {
      projectId: summer.id,
      annotationId: 'editor-Summer',
      expectedVersion: 1,
      changeId: 'human-resolve-summer',
      status: 'resolved',
    });
    const cnIndex = await fs.readFile(path.join(summerDir, '交接索引.md'), 'utf8');
    assert.match(cnIndex, /\|\s*已解决\s*\|/);
    assert.doesNotMatch(cnIndex, /待处理/);

    // 4. Intake-B group-ranking inversion ("A、B 系男生录取率更高" vs 62.06 < 82.41 & 63.04 < 68.00) is flagged,
    //    and fixing the prose clears the conflict (0 false positives on truthful text).
    const intakeBReview = await person.call('project.graph.read', { projectId: intakeB.id, claimsOnly: true });
    assert.equal(intakeBReview.review.narrativeConflicts.length, 1);
    assert.equal(intakeBReview.review.narrativeConflicts[0].kind, 'group-inversion');
    assert.match(intakeBReview.review.narrativeConflicts[0].summary, /62\.06.*82\.41/);

    await fs.writeFile(path.join(intakeBDir, 'HANDOVER.md'), '# 录取汇总\n\n总体女低男高，但 A、B 系女生录取率更高。\n', 'utf8');
    const fixedReview = await person.call('project.graph.read', { projectId: intakeB.id, claimsOnly: true });
    assert.equal(fixedReview.review.narrativeConflicts.length, 0, 'truthful prose triggers zero false positives');
  } finally {
    await mcp?.close().catch(() => {});
    await service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('adversarial interrogate guards: symlink index refusal, multiline CSV headers, Simpsons-paradox zero-FP, closed-probe freeze & idempotent version-less retry', async () => {
  const { profileTabularFile } = await import('../dist/graph/table-profile-core.js');
  const { checkWorkspaceNarrativeConflicts } = await import('../dist/graph/narrative-check.js');
  const { syncWorkspaceReviewIndex } = await import('../dist/review-index.js');

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-interrogate-guards-'));
  const projectsRoot = path.join(dir, 'projects');
  const stateDir = path.join(dir, 'state');
  const projDir = path.join(projectsRoot, 'GuardProj');
  const outsideFile = path.join(dir, 'outside-target.md');
  await fs.mkdir(projDir, { recursive: true });
  await fs.writeFile(outsideFile, 'SECRET\n', 'utf8');

  // 1. Symlinked 交接索引.md is never overwritten or followed.
  await fs.symlink(outsideFile, path.join(projDir, '交接索引.md'));
  await syncWorkspaceReviewIndex({
    projectRoot: projDir,
    hasExternalParticipant: true,
    threads: [{ annotationId: 'n1', status: 'open', messages: [{ author: 'browser:local' }], anchor: { path: 'result.csv' } }],
  });
  assert.equal((await fs.lstat(path.join(projDir, '交接索引.md'))).isSymbolicLink(), true);
  assert.equal(await fs.readFile(outsideFile, 'utf8'), 'SECRET\n');
  await fs.rm(path.join(projDir, '交接索引.md'));

  // 2. Multiline RFC-4180 CSV header with semicolon inside quotes stays exact, and R row-name ragged line is accurate.
  const multilineCsv = path.join(projDir, 'multiline.csv');
  await fs.writeFile(multilineCsv, '"Metric (mean;\n95% CI)",Male,Female\nRate,62.06,82.41\n', 'utf8');
  const mlProf = await profileTabularFile(multilineCsv, 'multiline.csv');
  assert.equal(mlProf?.exact, true);
  assert.equal(mlProf?.colCount, 3);
  assert.equal(mlProf?.irregularRowCount ?? 0, 0);
  await fs.rm(multilineCsv);

  // 3. Truthful Simpson's Paradox explanation, fenced code blocks, and English negative transitions produce 0 false positives.
  await fs.writeFile(path.join(projDir, 'result.csv'), INTAKE_RESULT_CSV, 'utf8');
  await fs.writeFile(
    path.join(projDir, 'HANDOVER.md'),
    [
      '# 辛普森悖论复核',
      '1. A、B 两系男生申请人数明显更高，而 A、B 两系女生录取率更高。',
      '2. A、B 两系男生录取率均高于 60%，并非男生录取率更高。',
      '3. The gender gap widened from +3.60% to -14.16%, moving rates to 30.35% vs 44.52%.',
      '```markdown',
      '排名结论不变，但差距缩小：从 27% 对 23% 变为 15% 对 8%。',
      '```',
    ].join('\n'),
    'utf8',
  );
  assert.deepEqual(await checkWorkspaceNarrativeConflicts(projDir), []);

  // 4. Closed zero-file probe freezes baseline on disconnect (later human edit does not fabricate a session),
  //    and idempotent changeId retry with omitted expectedVersion succeeds without mutating read receipts on preflight.
  const service = await new RhoService({ root: projectsRoot, stateDir, coreBinary: '/missing', rscript: '/missing', example: false }).start();
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const person = new BrowserClient({ url: service.url });
    const proj = await admin.call('project.open', { path: 'GuardProj' });
    const probeGrant = await admin.call('session.grant', { projectId: proj.id, externalSessionId: 'probe-only' });
    const probeMcp = await connectMcp(probeGrant.connectionFile, { RHO_MCP_OMIT_INSTRUCTIONS: '1', RHO_DISABLE_WORK_DIGEST: '1' });
    await probeMcp.callTool({ name: 'rho_graph_read', arguments: {} });
    await probeMcp.close();
    await fs.writeFile(path.join(projDir, 'human_after_close.csv'), 'x,y\n1,2\n', 'utf8');
    const afterProbe = await person.call('agent.sessions.list', { projectId: proj.id });
    assert.equal(afterProbe.sessions.length, 0, 'human edit after probe closed must not fabricate an external session');

    const reg = await person.call('resource.capture', { projectId: proj.id, path: 'result.csv' });
    await person.call('annotation.create', {
      projectId: proj.id,
      annotationId: 'idemp-note',
      expectedVersion: 0,
      changeId: 'create-idemp',
      kind: 'question',
      text: 'Verify shared weights.',
      anchor: { kind: 'resource', resource: { id: reg.id, version: reg.version }, path: 'result.csv' },
    });
    const workGrant = await admin.call('session.grant', { projectId: proj.id, externalSessionId: 'worker-idemp' });
    const workMcp = await connectMcp(workGrant.connectionFile, { RHO_MCP_OMIT_INSTRUCTIONS: '1', RHO_DISABLE_WORK_DIGEST: '1' });
    const payload = {
      operation: 'graph.note.reply',
      input: { annotationId: 'note:idemp-note', changeId: 'same-change-1', body: 'Checked.' },
    };
    const r1 = parseMcpText(await workMcp.callTool({ name: 'rho_call', arguments: payload }));
    const r2 = parseMcpText(await workMcp.callTool({ name: 'rho_call', arguments: payload }));
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true, 'idempotent retry with omitted expectedVersion succeeds');
    assert.equal(r1.value.version, r2.value.version);
    await workMcp.close();
  } finally {
    await service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
