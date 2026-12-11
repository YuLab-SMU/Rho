import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  classifyQualityGate,
  collectDeliverableTexts,
  compareBoundarySensitivity,
  computeBoundaryAttention,
  countTokensBatch,
  evaluateArmComparison,
  isAcceptedRun,
  parseTranscriptLedger,
} from '../scripts/trial-ledger.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('parseTranscriptLedger deduplicates multi-block assistant JSONL usage and detects prefix miss spikes', () => {
  const entries = [
    { type: 'user', message: { role: 'user', content: 'Shared initial task prompt.' } },
    // Three streamed JSONL rows sharing one message.id must be counted as ONE request.
    {
      type: 'assistant',
      message: {
        id: 'msg_01',
        role: 'assistant',
        usage: { input_tokens: 10, cache_creation_input_tokens: 10000, cache_read_input_tokens: 0, output_tokens: 120 },
        content: [{ type: 'thinking', thinking: 'Checking graph...' }],
      },
    },
    {
      type: 'assistant',
      message: {
        id: 'msg_01',
        role: 'assistant',
        usage: { input_tokens: 10, cache_creation_input_tokens: 10000, cache_read_input_tokens: 0, output_tokens: 200 },
        content: [{ type: 'text', text: 'Inspecting project work state.' }],
      },
    },
    {
      type: 'assistant',
      message: {
        id: 'msg_01',
        role: 'assistant',
        usage: { input_tokens: 10, cache_creation_input_tokens: 10000, cache_read_input_tokens: 0, output_tokens: 200 },
        content: [{ type: 'tool_use', id: 'tu_1', name: 'mcp__rho__rho_graph_read', input: { mode: 'support', path: 'results/updated.csv' } }],
      },
    },
    // Warm turn 2: strong prefix cache hit (0 miss spikes).
    {
      type: 'assistant',
      message: {
        id: 'msg_02',
        role: 'assistant',
        usage: { input_tokens: 50, cache_creation_input_tokens: 400, cache_read_input_tokens: 10000, output_tokens: 150 },
        content: [{ type: 'tool_use', id: 'tu_2', name: 'Edit', input: { file_path: 'scripts/analysis.R' } }],
      },
    },
    // Warm turn 3: sudden prefix invalidation spike (cache_creation > 2000, cache_read drops < 50% of previous L).
    {
      type: 'assistant',
      message: {
        id: 'msg_03',
        role: 'assistant',
        usage: { input_tokens: 20, cache_creation_input_tokens: 11000, cache_read_input_tokens: 1000, output_tokens: 100 },
        content: [{ type: 'text', text: 'Updated analysis and verified results/updated.csv.' }],
      },
    },
    // Follow-up human message after initial prompt.
    { type: 'user', message: { role: 'user', content: 'Please also check the May ozone mean.' } },
  ];

  const parsed = parseTranscriptLedger(entries, {
    target: { paths: ['results/updated.csv'] },
    stalePaths: ['results/old_v1.csv'],
  });

  assert.equal(parsed.ledger.requests, 3);
  assert.equal(parsed.ledger.uncachedBase, 80);
  assert.equal(parsed.ledger.cacheCreation, 21400);
  assert.equal(parsed.ledger.uncached, 21480);
  assert.equal(parsed.ledger.cached, 11000);
  assert.equal(parsed.ledger.output, 450);
  assert.equal(parsed.ledger.totalInput, 32480);
  assert.equal(parsed.ledger.rawTokens, 32930);
  // weighted = 1*21480 + 0.2*11000 + 4*450 = 21480 + 2200 + 1800 = 25480
  assert.equal(parsed.ledger.weightedTokens, 25480);
  assert.equal(parsed.ledger.prefixMissSpikes, 1);

  assert.equal(parsed.process.firstValidToolRequest, 1);
  assert.equal(parsed.process.turnToTarget, 1);
  assert.equal(parsed.process.turnToFirstAction, 2);
  assert.equal(parsed.process.reconstructionActions, 1);
  assert.equal(parsed.process.staleReads, 0);
  assert.equal(parsed.process.graphCalls.total, 1);
  assert.equal(parsed.process.graphCalls.support, 1);
  assert.equal(parsed.process.timeline.length, 3);
  assert.deepEqual(parsed.process.timeline.map(t => t.action), ['graph', 'edit_write', 'final_reply']);
  assert.equal(parsed.boundaryTexts.followUpUserTexts.length, 1);
  assert.equal(parsed.boundaryTexts.assistantTexts.length, 2);
});

test('collectDeliverableTexts enforces 4-file quota and SHA-256 content-hash deduplication', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-deliv-test-'));
  try {
    await fs.mkdir(path.join(dir, 'results'), { recursive: true });
    await fs.writeFile(path.join(dir, 'README.md'), 'ignored readme');
    await fs.writeFile(path.join(dir, 'results/base.csv'), 'a,b\n1,2\n');
    const baseHash = (await collectDeliverableTexts(dir, { fileQuota: 10 }))[0].sha256;

    // Duplicate content across two filenames should only be counted once.
    await fs.writeFile(path.join(dir, 'results/dup1.csv'), 'gene,log2fc\nTP53,2.4\n');
    await fs.writeFile(path.join(dir, 'results/dup2.csv'), 'gene,log2fc\nTP53,2.4\n');
    await fs.writeFile(path.join(dir, 'results/report1.md'), 'Unique report 1');
    await fs.writeFile(path.join(dir, 'results/report2.md'), 'Unique report 2');
    await fs.writeFile(path.join(dir, 'results/report3.md'), 'Unique report 3');
    await fs.writeFile(path.join(dir, 'results/report4.md'), 'Unique report 4');

    const picked = await collectDeliverableTexts(dir, { fileQuota: 4, baselineHashes: [baseHash] });
    assert.equal(picked.length, 4);
    assert.equal(new Set(picked.map(p => p.sha256)).size, 4);
    assert.ok(!picked.some(p => p.path === 'results/base.csv'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('45-point boundary sensitivity grid flags stable savings vs sign reversals', () => {
  const tokOpts = { forceHeuristic: true };
  const ctrl = {
    boundary: computeBoundaryAttention({
      assistantTexts: ['word '.repeat(900)],
      followUpUserTexts: ['fix '.repeat(120)],
      sessionSwitches: 4,
      tokenOptions: tokOpts,
    }),
  };
  const candBetter = {
    boundary: computeBoundaryAttention({
      assistantTexts: ['word '.repeat(300)],
      followUpUserTexts: ['fix '.repeat(20)],
      sessionSwitches: 0,
      tokenOptions: tokOpts,
    }),
  };
  const candMixed = {
    boundary: computeBoundaryAttention({
      assistantTexts: ['word '.repeat(2200)], // much heavier reading, crosses 1.0 under slow-read / fast-write
      followUpUserTexts: [],                  // zero follow-up writing
      sessionSwitches: 0,                     // zero switches
      tokenOptions: tokOpts,
    }),
  };

  const stable = compareBoundarySensitivity([candBetter], [ctrl]);
  assert.equal(stable.points, 45);
  assert.equal(stable.directionStableBelow1, true);
  assert.ok(stable.maxRatio < 1.0);

  const unstable = compareBoundarySensitivity([candMixed], [ctrl]);
  assert.equal(unstable.points, 45);
  assert.equal(unstable.directionStableBelow1, false);
  assert.ok(unstable.minRatio < 1.0 && unstable.maxRatio > 1.0);

  // Verify default tokenizer returns valid positive counts regardless of environment.
  const batch = countTokensBatch(['Hello Rho work graph', '分层工作图谱'], { timeoutMs: 2000 });
  assert.equal(batch.counts.length, 2);
  assert.ok(batch.counts[0] > 0 && batch.counts[1] > 0);
  assert.match(batch.tokenizer, /^(tiktoken:|heuristic:)/);
});

test('classifyQualityGate enforces all six non-inferiority outcomes and ratio-of-totals penalizes cheap failures', () => {
  assert.equal(classifyQualityGate([0.05, 0.25], [0.5, 0.8], 0.05), 'valid_optimization_superior');
  assert.equal(classifyQualityGate([-0.02, 0.08], [0.5, 0.8], 0.05), 'valid_optimization_non_inferior');
  assert.equal(classifyQualityGate([0.05, 0.25], [1.1, 1.4], 0.05), 'quality_cost_tradeoff');
  assert.equal(classifyQualityGate([-0.15, -0.06], [0.5, 0.8], 0.05), 'cost_quality_tradeoff_inferior');
  assert.equal(classifyQualityGate([-0.08, 0.02], [0.5, 0.8], 0.05), 'inconclusive_gate');
  // Without a pre-registered margin, non-superior resource reduction stays inconclusive (never post-hoc claimed).
  assert.equal(classifyQualityGate([-0.01, 0.04], [0.5, 0.8], null), 'inconclusive_gate');
  assert.equal(classifyQualityGate([-0.02, 0.02], [0.95, 1.15], 0.05), 'not_an_optimization');

  // Ratio-of-totals check: a cheap failed run adds 0 to W and full tokens to denominator.
  const cheapFail = { state: 'timed out', ledger: { weightedTokens: 1000, rawTokens: 1000, uncached: 1000, cached: 0, output: 0, requests: 1 } };
  const duplicateBad = { state: 'completed', duplicateExec: true, ledger: { weightedTokens: 2000, rawTokens: 2000, uncached: 2000, cached: 0, output: 0, requests: 2 } };
  const goodExpensive = { state: 'completed', ledger: { weightedTokens: 10000, rawTokens: 10000, uncached: 5000, cached: 5000, output: 0, requests: 5 } };
  const goodLean = { state: 'completed', ledger: { weightedTokens: 4000, rawTokens: 4000, uncached: 2000, cached: 2000, output: 0, requests: 2 } };

  assert.equal(isAcceptedRun(cheapFail), false);
  assert.equal(isAcceptedRun(duplicateBad), false);
  assert.equal(isAcceptedRun(goodLean), true);

  const cmp = evaluateArmComparison([
    { base: goodExpensive, cand: goodLean },
    { base: cheapFail, cand: goodLean },
    { base: goodExpensive, cand: duplicateBad },
  ], { resamples: 400, margin: 0.05 });

  assert.equal(cmp.base.W, 2);
  assert.equal(cmp.base.weightedTokens, 21000);
  assert.equal(cmp.base.weightedTokensPerAccepted, 10500);
  assert.equal(cmp.cand.W, 2);
  assert.equal(cmp.cand.weightedTokens, 10000);
  assert.equal(cmp.cand.weightedTokensPerAccepted, 5000);
  assert.equal(cmp.tokenGainG, 2.1);
});

test('agent-trials.mjs --retally replays archived runs offline and appends retally-history.jsonl', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-retally-e2e-'));
  try {
    const trialMeta = {
      name: 'synthetic-handoff',
      project: 'proj',
      model: 'mock-model',
      arms: ['B0', 'B3'],
      target: { paths: ['results/summary.csv'] },
      stalePaths: ['results/stale_v1.csv'],
    };
    await fs.writeFile(path.join(dir, 'trial.json'), JSON.stringify(trialMeta, null, 2));

    for (let block = 1; block <= 3; block++) {
      for (const arm of ['B0', 'B3']) {
        const runDir = path.join(dir, `run-${block}-${arm}`);
        const projDir = path.join(runDir, 'projects', 'proj');
        const claudeDir = path.join(runDir, 'home', '.claude', 'projects', 'p1');
        await fs.mkdir(path.join(projDir, 'results'), { recursive: true });
        await fs.mkdir(claudeDir, { recursive: true });

        await fs.writeFile(path.join(projDir, 'results', 'summary.csv'), 'group,mean\nMay,23.615\n');
        const isB3 = arm === 'B3';
        const lines = [
          { type: 'user', message: { role: 'user', content: 'Continue the May ozone comparison.' } },
          {
            type: 'assistant',
            message: {
              id: `m1_${block}_${arm}`,
              role: 'assistant',
              usage: { input_tokens: 100, cache_creation_input_tokens: isB3 ? 4000 : 12000, cache_read_input_tokens: 0, output_tokens: 100 },
              content: [
                {
                  type: 'tool_use',
                  id: `t1_${block}_${arm}`,
                  name: isB3 ? 'mcp__rho__rho_graph_read' : 'Read',
                  input: isB3 ? { mode: 'support', path: 'results/summary.csv' } : { file_path: 'results/stale_v1.csv' },
                },
              ],
            },
          },
          {
            type: 'assistant',
            message: {
              id: `m2_${block}_${arm}`,
              role: 'assistant',
              usage: { input_tokens: 50, cache_creation_input_tokens: 200, cache_read_input_tokens: isB3 ? 4000 : 12000, output_tokens: isB3 ? 80 : 300 },
              content: [
                { type: 'text', text: isB3 ? 'Verified results/summary.csv (23.615).' : 'Long verbose recap '.repeat(40) + ' results/summary.csv' },
              ],
            },
          },
        ];
        await fs.writeFile(path.join(claudeDir, 'session.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
        await fs.writeFile(path.join(runDir, 'result.json'), JSON.stringify({
          run: `${block}-${arm}`,
          block,
          arm,
          state: 'completed',
          seconds: isB3 ? 12 : 35,
        }, null, 2));
      }
    }

    const scriptPath = path.join(repoRoot, 'scripts', 'agent-trials.mjs');
    const out1 = execFileSync(process.execPath, [
      scriptPath, '--retally', dir, '--margin', '0.05', '--bootstrap', '400', '--heuristic-tokens',
    ], { encoding: 'utf8' });
    assert.match(out1, /Paired Blocked Ablation/);
    assert.match(out1, /B3 vs B0/);
    assert.match(out1, /valid_optimization_non_inferior/);

    const report = JSON.parse(await fs.readFile(path.join(dir, 'ledger-report.json'), 'utf8'));
    assert.equal(report.retally, true);
    assert.equal(report.comparisons.length, 1);
    const b3VsB0 = report.comparisons[0];
    assert.equal(b3VsB0.base.staleReads, 3);
    assert.equal(b3VsB0.cand.staleReads, 0);
    assert.ok(b3VsB0.tokenGainG > 2.0);
    assert.equal(b3VsB0.boundarySensitivity.directionStableBelow1, true);
    assert.equal(b3VsB0.verdict, 'valid_optimization_non_inferior');

    // Second retally appends to retally-history.jsonl without overwriting history.
    execFileSync(process.execPath, [
      scriptPath, '--retally', dir, '--margin', '0.05', '--bootstrap', '400', '--heuristic-tokens',
    ], { encoding: 'utf8' });
    const historyLines = (await fs.readFile(path.join(dir, 'retally-history.jsonl'), 'utf8')).trim().split('\n');
    assert.equal(historyLines.length, 2);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
