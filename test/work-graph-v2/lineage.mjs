import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkLayersService } from '../../dist/graph/service.js';
import { isoAt } from './fixtures.mjs';

test('G8 (WP1 Gate G1): 7-stage project with 15 stale claims keeps graph.read(overview) <= 4096 B with bounded Top-5 stale pointers while preserving full support lineage', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-g8-overview-budget-'));
  const service = new WorkLayersService({ nativeSources: { claudeDir: path.join(dir, 'no-claude'), codexDir: path.join(dir, 'no-codex') } });
  try {
    await fs.mkdir(path.join(dir, 'results'), { recursive: true });
    await fs.mkdir(path.join(dir, 'scripts'), { recursive: true });
    const convDir = path.join(dir, '.rho', 'rho', 'conversations');
    await fs.mkdir(convDir, { recursive: true });

    const noteSections = ['# Project notes\n'];
    for (let stage = 1; stage <= 7; stage++) {
      const fA = `results/stage${stage}_table.csv`;
      const fB = `results/stage${stage}_summary.csv`;
      const fig = `results/stage${stage}_fig.png`;
      await fs.writeFile(path.join(dir, fA), `stage,val\n${stage},100\n`);
      await fs.writeFile(path.join(dir, fB), `stage,val\n${stage},200\n`);
      await fs.writeFile(path.join(dir, fig), 'PNGDATA');
      const cid = `c-stage-${stage}`;
      noteSections.push(
        `## Stage ${stage} quorum sensing analysis`,
        `<!-- rho:session ${cid} -->`,
        '',
        '### Key results',
        `- Stage ${stage} primary metric reached ${(stage * 12.34).toFixed(2)} with adjusted p-value < 0.001 across all replicates ([${fA}](${fA})).`,
        `- Stage ${stage} secondary validation confirmed 42 enriched pathways with fold enrichment 3.5x ([${fB}](${fB})).`,
        ...(stage === 7 ? [`- Stage 7 extra cross-check matched iron-limited contrast with 18 shared pathways ([${fA}](${fA})).`] : []),
        '',
        '### To do',
        `- [ ] Follow up stage ${stage} replicate check`,
        '',
      );
      await fs.writeFile(path.join(convDir, `${cid}.json`), JSON.stringify({
        format: 2, id: cid, title: `Stage ${stage} quorum sensing analysis`, client: 'claude-code',
        turns: [{
          id: 't1', text: `Run stage ${stage} analysis`, sentAt: isoAt(stage * 20), startedAt: isoAt(stage * 20), endedAt: isoAt(stage * 20 + 10), state: 'completed',
          steps: [
            { kind: 'tool', id: 's1', tool: 'Write', at: isoAt(stage * 20 + 2), detail: `${dir}/${fA}`, outcome: 'returned' },
            { kind: 'tool', id: 's2', tool: 'Write', at: isoAt(stage * 20 + 4), detail: `${dir}/${fB}`, outcome: 'returned' },
            { kind: 'tool', id: 's3', tool: 'Write', at: isoAt(stage * 20 + 6), detail: `${dir}/${fig}`, outcome: 'returned' },
          ],
        }],
      }));
    }
    await fs.writeFile(path.join(dir, 'project-notes.md'), noteSections.join('\n'));
    const project = { id: 'p-g8', root: dir, name: 'seven-stage' };
    // Prime claim birth ledger.
    const initial = await service.read(project, { mode: 'overview' });
    assert.equal(initial.counts.claims, 15);
    assert.equal(initial.counts.staleClaims, 0);

    // Mutate all 14 stage tables to make all 15 claims stale.
    await new Promise(r => setTimeout(r, 30));
    for (let stage = 1; stage <= 7; stage++) {
      await fs.writeFile(path.join(dir, `results/stage${stage}_table.csv`), `stage,val\n${stage},999\n`);
      await fs.writeFile(path.join(dir, `results/stage${stage}_summary.csv`), `stage,val\n${stage},888\n`);
    }
    service.invalidate(project.id);

    const ov = await service.read(project, { mode: 'overview' });
    const bytes = Buffer.byteLength(JSON.stringify(ov));
    assert.ok(bytes <= 4096, `7-stage 15-stale-claim overview (${bytes} B) must stay <= 4096 B`);
    assert.equal(ov.counts.staleClaims, 15);
    assert.equal(ov.staleClaims.total, 15);
    assert.equal(ov.staleClaims.shown, 5);
    assert.equal(ov.staleClaims.items.length, 5);
    assert.ok(ov.staleClaims.items.every(it => typeof it.preview === 'string' && it.preview.length <= 96 && Array.isArray(it.stalePaths)));
    // Full provenance remains intact via mode='support' for any stale claim pointer!
    const sup = await service.read(project, { mode: 'support', claimId: ov.staleClaims.items[0].id });
    assert.equal(sup.found, true);
    assert.equal(sup.claim.stale, true);
    assert.ok(sup.claim.staleFiles.length >= 1);
    assert.ok(typeof sup.claim.text === 'string' && sup.claim.text.length > 0);

    // Overview orders most-recent work lines first (Stage 7 ahead of Stage 1), and digest never starves active lines!
    assert.equal(ov.lines[0].id, 'l:c-stage-7', 'newest stage appears first in overview');
    const digest7 = await service.digest(project, 350);
    assert.ok(digest7.tokens <= 350);
    assert.match(digest7.digest, /Line l:c-stage-7:/, 'digest includes newest active work line even with 15 stale claims');
    assert.match(digest7.digest, /STALE /, 'digest also includes compact stale-claim alerts');
  } finally {
    service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('G9: Same-turn co-authored outputs & idempotent SHA-256 re-runs cause zero false staleness; unlinked disk files report exists:true; search stays <=12KB; empty project skips hook digest', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-g9-regressions-'));
  const service = new WorkLayersService({ nativeSources: { claudeDir: path.join(dir, 'no-claude'), codexDir: path.join(dir, 'no-codex') } });
  try {
    // 1. Empty fresh project (even with a newly spawned 0-step running conversation) reports hasPriorWork === false so SessionStart hook stays silent.
    const emptyProj = { id: 'p-empty', root: dir, name: 'fresh' };
    const convDir = path.join(dir, '.rho', 'rho', 'conversations');
    await fs.mkdir(convDir, { recursive: true });
    await fs.writeFile(path.join(convDir, 'c-init.json'), JSON.stringify({
      format: 2, id: 'c-init', title: 'Starting turn', client: 'claude-code',
      turns: [{ id: 't1', text: 'Stage 1 prompt', sentAt: isoAt(1), startedAt: isoAt(1), state: 'running', steps: [] }],
    }));
    const emptyDigest = await service.digest(emptyProj, 350);
    assert.equal(emptyDigest.hasPriorWork, false);
    await fs.rm(path.join(convDir, 'c-init.json'), { force: true });
    service.invalidate(emptyProj.id);

    // 2. Stage an unlinked external `.rds` file on disk and verify `mode: "support"` reports `found: true, exists: true`.
    await fs.writeFile(path.join(dir, 'res_1vs97.rds'), 'RDS_BINARY_BYTES');
    const rdsSupport = await service.read(emptyProj, { mode: 'support', path: 'res_1vs97.rds' });
    assert.equal(rdsSupport.found, true);
    assert.equal(rdsSupport.supportingFiles[0].exists, true);
    assert.equal(rdsSupport.supportingFiles[0].category, 'data');
    assert.deepEqual(rdsSupport.unrecordedInputs, ['res_1vs97.rds']);

    // 3. Same-turn co-authoring (notes edited at t+10s, final table snapshot written at t+25s in the SAME turn `c-s4/t1`)
    //    AND later idempotent re-run in `c-s5/t1` writing identical SHA-256 bytes -> 0 false stale claims!
    const { createHash } = await import('node:crypto');
    const finalCsv = 'gene,lfc\nmexG,-1.84\n';
    const finalSha = createHash('sha256').update(finalCsv).digest('hex');
    const draftSha = createHash('sha256').update('gene,lfc\nmexG,-1.80\n').digest('hex');
    await fs.writeFile(path.join(dir, 'stage4_summary.csv'), finalCsv);
    const notes = [
      '# Project notes',
      '',
      '## Stage 4 DESeq2',
      '<!-- rho:session c-s4 -->',
      '',
      '### Key results',
      '- mexG is downregulated with log2FC = -1.84 ([stage4_summary.csv](stage4_summary.csv)).',
    ].join('\n');
    await fs.writeFile(path.join(dir, 'project-notes.md'), notes);
    const notesSha = createHash('sha256').update(notes).digest('hex');

    await fs.writeFile(path.join(convDir, 'c-s4.json'), JSON.stringify({
      format: 2, id: 'c-s4', title: 'Stage 4 DESeq2', client: 'claude-code',
      turns: [{
        id: 't1', text: 'Run stage 4', sentAt: isoAt(100), startedAt: isoAt(100), endedAt: isoAt(130), state: 'completed',
        steps: [
          { kind: 'tool', id: 's1', tool: 'Write', at: isoAt(105), detail: `${dir}/stage4_summary.csv`, outcome: 'returned' },
          { kind: 'tool', id: 's2', tool: 'Edit', at: isoAt(110), detail: `${dir}/project-notes.md`, outcome: 'returned' },
          { kind: 'tool', id: 's3', tool: 'Write', at: isoAt(125), detail: `${dir}/stage4_summary.csv`, outcome: 'returned' },
        ],
        evidence: {
          records: [
            { path: 'stage4_summary.csv', phase: 'tool:s1:returned', state: 'captured', snapshots: [{ observedAt: isoAt(105), kind: 'table', bytes: 20, source: { kind: 'disk', path: 'stage4_summary.csv' }, resource: { id: 'r-draft', version: draftSha } }] },
            { path: 'project-notes.md', phase: 'tool:s2:returned', state: 'captured', snapshots: [{ observedAt: isoAt(110), kind: 'file', bytes: notes.length, source: { kind: 'disk', path: 'project-notes.md' }, resource: { id: 'r-notes', version: notesSha } }] },
            { path: 'stage4_summary.csv', phase: 'tool:s3:returned', state: 'captured', snapshots: [{ observedAt: isoAt(125), kind: 'table', bytes: finalCsv.length, source: { kind: 'disk', path: 'stage4_summary.csv' }, resource: { id: 'r-final', version: finalSha } }] },
          ],
        },
      }],
    }));
    // Subsequent turn `c-s5/t1` touches `stage4_summary.csv` with identical bytes (idempotent verification) + adds 40 search steps
    const extraSteps = Array.from({ length: 40 }, (_, i) => ({
      kind: 'tool', id: `v-${i}`, tool: 'Bash', at: isoAt(200 + i),
      detail: i === 0 ? `Rscript verify.R > ${dir}/stage4_summary.csv` : `echo "spline Frequency_rhlI curve check ${i} ${'x'.repeat(120)}"`,
      outcome: 'returned',
    }));
    await fs.writeFile(path.join(convDir, 'c-s5.json'), JSON.stringify({
      format: 2, id: 'c-s5', title: 'Stage 5 verify', client: 'claude-code',
      turns: [{
        id: 't1', text: 'Verify spline Frequency_rhlI curve', sentAt: isoAt(200), startedAt: isoAt(200), endedAt: isoAt(260), state: 'completed',
        steps: extraSteps,
      }],
    }));

    service.invalidate(emptyProj.id);
    const ov = await service.read(emptyProj, { mode: 'overview' });
    assert.equal(ov.counts.claims, 1);
    assert.equal(ov.counts.staleClaims, 0, 'co-authored same-turn output + byte-identical re-run must produce 0 false stale claims');

    // 4. Verbose 40-hit `mode: "search"` stays <= 12,288 B (never overflows 16 KB MCP inline delivery budget).
    const searchRes = await service.read(emptyProj, { mode: 'search', query: 'spline Frequency_rhlI curve', limit: 50 });
    const searchBytes = Buffer.byteLength(JSON.stringify(searchRes));
    assert.ok(searchBytes <= 12288, `search payload (${searchBytes} B) must stay <= 12288 B`);
    assert.ok(searchRes.hits.length > 0);
  } finally {
    service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('G10: Folder copy (cp -r / git clone) after final turn citing read-only external .rds inputs causes zero false staleness while catching real byte edits', async () => {
  const srcDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-g10-src-'));
  const dstDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-g10-dst-'));
  const service = new WorkLayersService({ nativeSources: { claudeDir: path.join(srcDir, 'no-claude'), codexDir: path.join(srcDir, 'no-codex') } });
  try {
    const { createHash } = await import('node:crypto');
    const convDir = path.join(srcDir, '.rho', 'rho', 'conversations');
    await fs.mkdir(convDir, { recursive: true });
    await fs.writeFile(path.join(srcDir, 'res_GluFevsGluFePlus.rds'), 'ORIGINAL_RDS_INPUT_DATASET');
    const outCsv = 'pathway,padj\npau02024,0.0012\n';
    const outSha = createHash('sha256').update(outCsv).digest('hex');
    await fs.writeFile(path.join(srcDir, 'step7_kegg.csv'), outCsv);
    const notes = [
      '# Project notes',
      '',
      '## Stage 7 KEGG enrichment',
      '<!-- rho:session c-s7 -->',
      '',
      '### Data & method',
      '- Input DESeq2 object [res_GluFevsGluFePlus.rds](res_GluFevsGluFePlus.rds).',
      '',
      '### Key results',
      '- 3 pathways are enriched under iron depletion ([res_GluFevsGluFePlus.rds](res_GluFevsGluFePlus.rds), [step7_kegg.csv](step7_kegg.csv)).',
    ].join('\n');
    const notesSha = createHash('sha256').update(notes).digest('hex');
    await fs.writeFile(path.join(srcDir, 'project-notes.md'), notes);
    await fs.writeFile(path.join(convDir, 'c-s7.json'), JSON.stringify({
      format: 2, id: 'c-s7', title: 'Stage 7 KEGG', client: 'claude-code',
      turns: [{
        id: 't1', text: 'Run stage 7', sentAt: isoAt(100), startedAt: isoAt(100), endedAt: isoAt(130), state: 'completed',
        steps: [
          { kind: 'tool', id: 's1', tool: 'Bash', at: isoAt(110), detail: 'Rscript analysis_step7.R res_GluFevsGluFePlus.rds', outcome: 'returned' },
          { kind: 'tool', id: 's2', tool: 'Edit', at: isoAt(125), detail: `${srcDir}/project-notes.md`, outcome: 'returned' },
        ],
        evidence: {
          records: [
            { path: 'step7_kegg.csv', phase: 'tool:s1:returned', state: 'captured', snapshots: [{ observedAt: isoAt(110), kind: 'table', bytes: outCsv.length, source: { kind: 'disk', path: 'step7_kegg.csv' }, resource: { id: 'r-csv', version: outSha } }] },
            { path: 'project-notes.md', phase: 'tool:s2:returned', state: 'captured', snapshots: [{ observedAt: isoAt(125), kind: 'file', bytes: notes.length, source: { kind: 'disk', path: 'project-notes.md' }, resource: { id: 'r-notes', version: notesSha } }] },
          ],
        },
      }],
    }));

    // Simulate copying the entire folder BEFORE any syncProject has materialized claims-ledger.json,
    // bumping mtime of all files (notes + external .rds) to the copy timestamp (> substantiveAt + settleMs).
    await fs.cp(srcDir, dstDir, { recursive: true });
    const copyTime = new Date(Date.parse(isoAt(500)));
    await fs.utimes(path.join(dstDir, 'res_GluFevsGluFePlus.rds'), copyTime, copyTime);
    await fs.utimes(path.join(dstDir, 'step7_kegg.csv'), copyTime, copyTime);
    await fs.utimes(path.join(dstDir, 'project-notes.md'), copyTime, copyTime);

    const copiedProj = { id: 'p-copied', root: dstDir, name: 'copied' };
    const ov1 = await service.read(copiedProj, { mode: 'overview' });
    assert.equal(ov1.counts.claims, 1);
    assert.equal(ov1.counts.staleClaims, 0, 'uniform folder copy must not trigger false staleness on read-only external .rds inputs');

    // Now genuinely mutate the external `.rds` input bytes after the claim was bound -> must become stale!
    await fs.writeFile(path.join(dstDir, 'res_GluFevsGluFePlus.rds'), 'MUTATED_RDS_INPUT_DATASET');
    service.invalidate(copiedProj.id);
    const ov2 = await service.read(copiedProj, { mode: 'overview' });
    assert.equal(ov2.counts.staleClaims, 1, 'real byte mutation of external .rds input must be caught via bound SHA-256');
  } finally {
    service.close();
    await fs.rm(srcDir, { recursive: true, force: true });
    await fs.rm(dstDir, { recursive: true, force: true });
  }
});

test('G11: Codex subagent rollouts collapse into their parent work line as drillable talks with provenance while Guardian rollouts stay excluded', async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wg-subagent-')));
  const projDir = path.join(dir, 'proj');
  const day = path.join(dir, 'codex/sessions/2026/12/15');
  for (const d of [projDir, day, path.join(dir, 'claude'), path.join(dir, 'agy'), path.join(dir, 'oc')]) {
    await fs.mkdir(d, { recursive: true });
  }
  await fs.writeFile(path.join(projDir, 'sub_output.csv'), 'gene,score\nA,1\n');
  const parentId = '019a0000-0000-7000-8000-000000000201';
  const subId = '019a0000-0000-7000-8000-000000000202';
  const guardianId = '019a0000-0000-7000-8000-000000000203';

  await fs.writeFile(path.join(day, `rollout-2026-12-15T09-00-00-${parentId}.jsonl`), [
    { timestamp: '2026-12-15T09:00:00Z', type: 'session_meta', payload: { id: parentId, cwd: projDir, originator: 'codex_cli_rs', thread_source: 'user' } },
    { timestamp: '2026-12-15T09:00:01Z', type: 'event_msg', payload: { type: 'user_message', message: 'Run cohort sensitivity check' } },
    { timestamp: '2026-12-15T09:00:10Z', type: 'event_msg', payload: { type: 'agent_message', message: 'Delegated summary check and verified sub_output.csv.' } },
    { timestamp: '2026-12-15T09:00:11Z', type: 'event_msg', payload: { type: 'task_complete' } },
  ].map(l => JSON.stringify(l)).join('\n') + '\n');

  await fs.writeFile(path.join(day, `rollout-2026-12-15T09-00-02-${subId}.jsonl`), [
    { timestamp: '2026-12-15T09:00:02Z', type: 'session_meta', payload: { id: subId, cwd: projDir, originator: 'Codex Desktop', thread_source: 'subagent', agent_role: 'researcher', source: { subagent: { thread_spawn: { parent_thread_id: parentId, depth: 1 } } } } },
    { timestamp: '2026-12-15T09:00:03Z', type: 'event_msg', payload: { type: 'item_completed', turn_id: 't1', item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'Compute sensitivity table' }] } } },
    { timestamp: '2026-12-15T09:00:04Z', type: 'event_msg', payload: { type: 'item_completed', turn_id: 't1', item: { type: 'FileChange', id: 'fc1', status: 'completed', changes: { [path.join(projDir, 'sub_output.csv')]: { kind: 'add' } } } } },
    { timestamp: '2026-12-15T09:00:05Z', type: 'event_msg', payload: { type: 'item_completed', turn_id: 't1', item: { type: 'AgentMessage', id: 'a1', content: [{ type: 'text', text: 'Wrote sub_output.csv.' }] } } },
    { timestamp: '2026-12-15T09:00:06Z', type: 'event_msg', payload: { type: 'task_complete' } },
  ].map(l => JSON.stringify(l)).join('\n') + '\n');

  await fs.writeFile(path.join(day, `rollout-2026-12-15T09-00-07-${guardianId}.jsonl`), [
    { timestamp: '2026-12-15T09:00:07Z', type: 'session_meta', payload: { id: guardianId, cwd: projDir, originator: 'codex_cli_rs', thread_source: 'guardian' } },
    { timestamp: '2026-12-15T09:00:08Z', type: 'event_msg', payload: { type: 'user_message', message: 'You are reviewing a Codex agent action for approval.' } },
    { timestamp: '2026-12-15T09:00:09Z', type: 'event_msg', payload: { type: 'agent_message', message: 'Approved.' } },
  ].map(l => JSON.stringify(l)).join('\n') + '\n');

  const service = new WorkLayersService({
    nativeSources: {
      codexHome: path.join(dir, 'codex'),
      claudeConfigDir: path.join(dir, 'claude'),
      antigravityDir: path.join(dir, 'agy'),
      opencodeDataDir: path.join(dir, 'oc'),
    },
  });
  try {
    const proj = { id: 'p-sub', root: projDir, name: 'proj' };
    const ov = await service.read(proj, { mode: 'overview' });
    assert.equal(ov.counts.lines, 1, 'subagent must collapse into its parent work line, not spawn an orphan line');
    assert.equal(ov.counts.quietLines, 0, 'Guardian rollout must stay excluded');
    const line = ov.lines[0];
    assert.equal(line.title, 'Run cohort sensitivity check', 'parent title must stay intact');
    assert.equal(line.talks, 2);
    assert.equal(line.subagentTalks, 1);

    const lineNode = await service.read(proj, { mode: 'node', nodeId: line.id });
    const subTalk = lineNode.children.find(c => c.subagent);
    assert.ok(subTalk, 'subagent talk node must be drillable under its parent line');
    assert.equal(subTalk.level, 'talk');
    assert.equal(subTalk.agentRole, 'researcher');
    assert.match(lineNode.topology, /\[subagent:researcher\]/);

    const subDetail = await service.read(proj, { mode: 'node', nodeId: subTalk.id });
    assert.equal(subDetail.node.subagent, true);
    assert.ok(subDetail.touches.some(t => t.path === 'sub_output.csv' && t.makes));
  } finally {
    service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
