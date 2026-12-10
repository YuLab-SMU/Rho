#!/usr/bin/env node
// Host orchestrator for public BixBench A/B trials comparing:
//   - Arm A (`claude-only`): standalone Claude Code CLI in an isolated container
//   - Arm B (`claude-rho`) : Claude Code running inside @rho-workspace/rho@0.5.12 in an isolated container
//
// Keeps BixBench question text and gold answers strictly inside ignored `work/` (never in tracked files).
//
// Usage:
//   node .claude/skills/rho-benchmark-runner/scripts/run-bixbench-ab.mjs \
//     --capsules bix-18,bix-51,bix-41 \
//     [--runs 1] \
//     [--arms claude-only,claude-rho] \
//     [--model "westlakehpc/deepseek-v4.1-flash[1m]"] \
//     [--minutes 12] \
//     [--concurrency 2] \
//     [--eval-root ../rho-bio-eval] \
//     [--image rho-bench:0.5.12] \
//     [--out work/bixbench-ab-pilot]

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const skillRoot = path.resolve(here, '..');
const repoRoot = path.resolve(skillRoot, '..', '..', '..');

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};

if (args.includes('--help') || args.includes('-h')) {
  console.log(`Usage: node run-bixbench-ab.mjs --capsules bix-18,bix-51,bix-41 [options]
Options:
  --capsules IDS         Comma-separated BixBench short_ids (default: bix-18,bix-51,bix-41)
  --runs N               Runs per (capsule, arm) (default: 1)
  --arms LIST            Comma-separated arms: claude-only,claude-rho (default: claude-only,claude-rho)
  --model ROUTE          Pinned Claude Code model (default: westlakehpc/deepseek-v4.1-flash[1m])
  --minutes N            Wall-time cap per run in minutes (default: 12)
  --cpus N               CPU budget per container (default: 2)
  --memory SIZE          RAM budget per container (default: 4g)
  --pids N               PID limit per container (default: 256)
  --concurrency N        Max concurrent containers (default: 2)
  --eval-root DIR        Path to rho-bio-eval repository (default: ../rho-bio-eval)
  --image TAG            Docker image tag (default: rho-bench:0.5.12)
  --out DIR              Output directory under ignored work/`);
  process.exit(0);
}

const capsules = option('capsules', 'bix-18,bix-51,bix-41').split(',').map(s => s.trim()).filter(Boolean);
const runs = Number(option('runs', '1'));
const arms = option('arms', 'claude-only,claude-rho').split(',').map(s => s.trim()).filter(Boolean);
for (const a of arms) {
  if (!['claude-only', 'claude-rho'].includes(a)) {
    throw new Error(`Unsupported arm "${a}". Expected claude-only or claude-rho.`);
  }
}
const model = option('model', 'westlakehpc/deepseek-v4.1-flash[1m]');
const minutes = Number(option('minutes', '12'));
const cpus = option('cpus', '2');
const memory = option('memory', '4g');
const pids = option('pids', '256');
const concurrency = Math.max(1, Number(option('concurrency', '2')));
const evalRoot = path.resolve(option('eval-root', path.join(repoRoot, '..', 'rho-bio-eval')));
const imageTag = option('image', 'rho-bench:0.5.12');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outDir = path.resolve(repoRoot, option('out', path.join('work', `bixbench-ab-${stamp}`)));

const PROMPT =
  'Read questions.md in this project folder and inspect all data files. ' +
  'Answer every question carefully, save your analysis script(s) in this project folder, ' +
  'and write the final answers to answers.json in this project folder as a JSON object keyed by question id ' +
  '(as specified in questions.md). Verify that answers.json is valid JSON containing every question id before finishing.';

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function inspectImage(tag) {
  const proc = spawnSync(
    'docker',
    ['image', 'inspect', tag, '--format', '{{.Id}}|{{.Architecture}}|{{.Created}}'],
    { encoding: 'utf8' }
  );
  if (proc.status !== 0) {
    throw new Error(`Docker image "${tag}" unavailable: ${(proc.stderr || proc.stdout || '').trim()}`);
  }
  const [id, architecture, created] = proc.stdout.trim().split('|');
  return { tag, id, architecture, created };
}

async function loadGatewayConfig() {
  let rawUrl = process.env.BENCH_ANTHROPIC_BASE_URL ?? '';
  let rawToken = process.env.BENCH_ANTHROPIC_AUTH_TOKEN ?? '';
  let modelCaps = process.env.BENCH_CLAUDE_MODEL_CAPABILITIES ?? '';

  if (!rawUrl || !rawToken) {
    const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
    const settings = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
    rawUrl = rawUrl || settings.env?.ANTHROPIC_BASE_URL || '';
    rawToken = rawToken || settings.env?.ANTHROPIC_AUTH_TOKEN || '';
    modelCaps = modelCaps || settings.env?.CLAUDE_CODE_MODEL_CAPABILITIES || '';
  }

  if (!rawUrl || !rawToken) {
    throw new Error('Missing Claude gateway configuration (ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN).');
  }

  let containerUrl = rawUrl;
  let gatewayMode = 'remote';
  const parsed = new URL(rawUrl);
  if (['127.0.0.1', 'localhost', '::1', '0.0.0.0'].includes(parsed.hostname)) {
    parsed.hostname = 'host.docker.internal';
    containerUrl = parsed.toString().replace(/\/$/, '');
    gatewayMode = 'host-loopback-via-host.docker.internal';
  }
  return { containerUrl, token: rawToken, modelCaps, gatewayMode };
}

function runDocker(dockerArgs, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', dockerArgs, {
      env: { ...process.env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d.toString('utf8'); });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', code => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function prepareCapsules() {
  const makeScript = path.join(evalRoot, 'scripts', 'make_quickcheck.py');
  const snapshotsDir = path.join(outDir, 'snapshots');
  const goldDir = path.join(outDir, 'gold');
  await fs.mkdir(snapshotsDir, { recursive: true, mode: 0o700 });
  await fs.mkdir(goldDir, { recursive: true, mode: 0o700 });

  const prepared = [];
  for (const sid of capsules) {
    const projPath = path.join(snapshotsDir, sid);
    const goldPath = path.join(goldDir, `${sid}.gold.json`);
    await fs.rm(projPath, { recursive: true, force: true });
    await fs.rm(goldPath, { force: true });

    const proc = spawnSync('python3', [makeScript, '--short-id', sid, '--out', projPath, '--gold-out', goldPath], {
      encoding: 'utf8'
    });
    if (proc.status !== 0) {
      throw new Error(`make_quickcheck.py failed for ${sid}: ${(proc.stderr || proc.stdout || '').trim()}`);
    }
    const gold = JSON.parse(await fs.readFile(goldPath, 'utf8'));
    prepared.push({
      shortId: sid,
      projectDir: projPath,
      goldPath,
      questionIds: gold.question_ids ?? [],
      questionCount: (gold.questions ?? []).length
    });
  }
  return prepared;
}

async function runOne(cap, arm, runNumber, gateway, imageMeta) {
  const runDir = path.join(outDir, cap.shortId, arm, `run-${runNumber}`);
  await fs.mkdir(runDir, { recursive: true, mode: 0o700 });

  const dockerArgs = [
    'run', '--rm',
    '--cpus', String(cpus),
    '--memory', String(memory),
    '--pids-limit', String(pids),
    '--add-host=host.docker.internal:host-gateway',
    '--entrypoint', 'node',
    '-v', `${cap.projectDir}:/input/project:ro`,
    '-v', `${runDir}:/out`,
    '-e', `BENCH_ARM=${arm}`,
    '-e', `BENCH_CAPSULE=${cap.shortId}`,
    '-e', `BENCH_RUN_ID=${runNumber}`,
    '-e', `BENCH_MODEL=${model}`,
    '-e', `BENCH_MINUTES=${minutes}`,
    '-e', `BENCH_PROMPT=${PROMPT}`,
    '-e', 'BENCH_ANTHROPIC_BASE_URL',
    '-e', 'BENCH_ANTHROPIC_AUTH_TOKEN',
    ...(gateway.modelCaps ? ['-e', 'BENCH_CLAUDE_MODEL_CAPABILITIES'] : []),
    imageMeta.tag,
    '/opt/rho-bench/entrypoint-ab.mjs'
  ];

  console.error(`[${cap.shortId} / ${arm} / run-${runNumber}] starting isolated container...`);
  const execRes = await runDocker(dockerArgs, {
    BENCH_ANTHROPIC_BASE_URL: gateway.containerUrl,
    BENCH_ANTHROPIC_AUTH_TOKEN: gateway.token,
    ...(gateway.modelCaps ? { BENCH_CLAUDE_MODEL_CAPABILITIES: gateway.modelCaps } : {})
  });

  if (execRes.code !== 0 && execRes.stderr.trim()) {
    await fs.writeFile(path.join(runDir, 'container-stderr.log'), execRes.stderr, 'utf8');
  }

  // Independent deterministic grading in a SEPARATE --network=none container
  const exportedProject = path.join(runDir, 'project');
  const checkScript = path.join(evalRoot, 'scripts', 'check_quickcheck.py');
  console.error(`[${cap.shortId} / ${arm} / run-${runNumber}] grading in separate --network=none container...`);
  const gradeArgs = [
    'run', '--rm',
    '--network=none',
    '--cpus', '1',
    '--memory', '2g',
    '--pids-limit', '128',
    '--entrypoint', 'node',
    '-v', `${cap.goldPath}:/gold/gold.json:ro`,
    '-v', `${checkScript}:/grader/check_quickcheck.py:ro`,
    '-v', `${exportedProject}:/target:ro`,
    '-v', `${runDir}:/out`,
    imageMeta.tag,
    '/opt/rho-bench/bixbench-grade.mjs'
  ];
  const gradeRes = await runDocker(gradeArgs);
  if (gradeRes.code !== 0 && gradeRes.stderr.trim()) {
    await fs.writeFile(path.join(runDir, 'grade-stderr.log'), gradeRes.stderr, 'utf8');
  }

  const result = JSON.parse(await fs.readFile(path.join(runDir, 'result.json'), 'utf8').catch(() => '{}'));
  const grade = JSON.parse(await fs.readFile(path.join(runDir, 'grade.json'), 'utf8').catch(() => '{}'));

  console.error(
    `[${cap.shortId} / ${arm} / run-${runNumber}] done: ` +
    `score=${grade.passedCount ?? 0}/${grade.totalCount ?? cap.questionCount} ` +
    `endpoint=${result.endpointStatus ?? 'unknown'} seconds=${result.seconds ?? '?'} ` +
    `tools=${result.processMetrics?.toolCallsTotal ?? '?'} models=[${(result.modelsObservedInTranscript ?? []).join(',')}]`
  );

  return { capsule: cap.shortId, arm, runId: runNumber, result, grade };
}

async function runPool(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function main() {
  const imageMeta = inspectImage(imageTag);
  const gateway = await loadGatewayConfig();
  await fs.mkdir(outDir, { recursive: true, mode: 0o700 });

  const prepared = await prepareCapsules();

  // Build alternating job order so arms are counterbalanced across capsules
  const jobs = [];
  for (let cIdx = 0; cIdx < prepared.length; cIdx++) {
    const cap = prepared[cIdx];
    const orderedArms = cIdx % 2 === 0 ? [...arms] : [...arms].reverse();
    for (let r = 1; r <= runs; r++) {
      for (const arm of orderedArms) {
        jobs.push({ cap, arm, runNumber: r });
      }
    }
  }

  const manifest = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    track: 'bixbench-ab-interference-and-artifacts',
    arms,
    capsules: prepared.map(c => ({ shortId: c.shortId, questionCount: c.questionCount, questionIds: c.questionIds })),
    runsPerCapsulePerArm: runs,
    pinnedModel: model,
    gatewayAccessMode: gateway.gatewayMode,
    promptSha256: sha256(Buffer.from(PROMPT, 'utf8')),
    containerImage: imageMeta,
    resourceBudgets: { cpus: Number(cpus), memory, pidsLimit: Number(pids), wallMinutesPerRun: minutes },
    isolationPolicy: {
      subject: 'fresh --rm container per (capsule, arm, run); gold never mounted',
      grader: 'separate --network=none container running rho-bio-eval/scripts/check_quickcheck.py'
    },
    canaryPolicy: 'Question text and gold remain inside ignored work/ only; never committed to tracked repo files.'
  };
  await fs.writeFile(path.join(outDir, 'condition-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  const completed = await runPool(jobs, concurrency, j => runOne(j.cap, j.arm, j.runNumber, gateway, imageMeta));

  // Aggregate by arm
  const byArm = {};
  for (const arm of arms) {
    const rows = completed.filter(x => x.arm === arm);
    const totalPassed = rows.reduce((s, x) => s + (x.grade.passedCount ?? 0), 0);
    const totalQuestions = rows.reduce((s, x) => s + (x.grade.totalCount ?? 0), 0);
    const totalSeconds = rows.reduce((s, x) => s + (x.result.seconds ?? 0), 0);
    const totalTools = rows.reduce((s, x) => s + (x.result.processMetrics?.toolCallsTotal ?? 0), 0);
    const totalFailedTools = rows.reduce((s, x) => s + (x.result.processMetrics?.failedToolCalls ?? 0), 0);
    const totalOutTokens = rows.reduce((s, x) => s + (x.result.processMetrics?.tokenUsage?.outputTokens ?? 0), 0);
    const totalCacheRead = rows.reduce((s, x) => s + (x.result.processMetrics?.tokenUsage?.cacheReadTokens ?? 0), 0);
    byArm[arm] = {
      runs: rows.length,
      totalPassed,
      totalQuestions,
      accuracyPct: totalQuestions ? Number(((totalPassed / totalQuestions) * 100).toFixed(1)) : 0,
      totalSeconds,
      meanSeconds: rows.length ? Math.round(totalSeconds / rows.length) : 0,
      totalTools,
      totalFailedTools,
      totalOutTokens,
      totalCacheRead
    };
  }

  // Build capsule-level table
  const detailRows = [];
  for (const cap of prepared) {
    for (let r = 1; r <= runs; r++) {
      for (const arm of arms) {
        const rec = completed.find(x => x.capsule === cap.shortId && x.arm === arm && x.runId === r);
        const pm = rec?.result?.processMetrics ?? {};
        const ra = rec?.grade?.reviewableArtifacts ?? {};
        const models = (rec?.result?.modelsObservedInTranscript ?? []).join(', ') || 'none';
        const artSummary = `scripts:${(ra.scriptFiles ?? []).length}, figs:${(ra.figureFiles ?? []).length}, notes:${ra.hasProjectNotesMd ? 'yes' : 'no'}, rhoCells:${ra.rhoKernelCells ?? 0}`;
        detailRows.push(
          `| ${cap.shortId} | ${arm} | run-${r} | **${rec?.grade?.passedCount ?? 0}/${rec?.grade?.totalCount ?? cap.questionCount}** | ${rec?.result?.endpointStatus ?? 'unknown'} | ${rec?.result?.seconds ?? '–'} | ${pm.toolCallsTotal ?? '–'} | ${pm.failedToolCalls ?? '–'} | ${pm.tokenUsage?.outputTokens ?? '–'} | ${artSummary} | \`${models}\` |`
        );
      }
    }
  }

  // Build per-question paired comparison (for run-1 when both arms ran)
  const pairedLines = [];
  const pairedCounts = { bothPass: 0, onlyRho: 0, onlyClaude: 0, bothFail: 0 };
  if (arms.includes('claude-only') && arms.includes('claude-rho')) {
    for (const cap of prepared) {
      for (let r = 1; r <= runs; r++) {
        const aRec = completed.find(x => x.capsule === cap.shortId && x.arm === 'claude-only' && x.runId === r);
        const bRec = completed.find(x => x.capsule === cap.shortId && x.arm === 'claude-rho' && x.runId === r);
        for (const qid of cap.questionIds) {
          const qa = (aRec?.grade?.perQuestion ?? []).find(q => q.questionId === qid);
          const qb = (bRec?.grade?.perQuestion ?? []).find(q => q.questionId === qid);
          const pa = qa?.status === 'PASS';
          const pb = qb?.status === 'PASS';
          if (pa && pb) pairedCounts.bothPass++;
          else if (!pa && pb) pairedCounts.onlyRho++;
          else if (pa && !pb) pairedCounts.onlyClaude++;
          else pairedCounts.bothFail++;
          const diff = pa === pb ? 'tie' : pb ? 'claude-rho +' : 'claude-only +';
          pairedLines.push(
            `| ${qid} | run-${r} | ${qa?.evalMode ?? qb?.evalMode ?? '?'} | ${qa?.status ?? 'MISSING'} (\`${String(qa?.answerObserved ?? 'null').slice(0, 32)}\`) | ${qb?.status ?? 'MISSING'} (\`${String(qb?.answerObserved ?? 'null').slice(0, 32)}\`) | ${diff} |`
          );
        }
      }
    }
  }

  const md = [
    `# BixBench A/B comparison · claude-only vs claude-rho`,
    '',
    `- **Capsules**: ${capsules.map(c => `\`${c}\``).join(', ')} (${prepared.reduce((s, c) => s + c.questionCount, 0)} deterministic questions × ${runs} run(s) per arm)`,
    `- **Container image**: \`${imageMeta.tag}\` (\`${imageMeta.id.slice(0, 19)}\`, \`${imageMeta.architecture}\`)`,
    `- **Pinned Claude Code model**: \`${model}\``,
    `- **Budgets**: \`${cpus}\` CPUs, \`${memory}\` RAM, \`${pids}\` PIDs, \`${minutes}m\` wall cap per run`,
    `- **Grader**: deterministic \`check_quickcheck.py\` in separate \`--network=none\` container`,
    '',
    '## Arm totals (stratified — no composite score)',
    '',
    '| Arm | Questions passed | Accuracy | Total seconds (mean/run) | Tool calls | Failed tools | Output tokens | Cache-read tokens |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...arms.map(arm => {
      const a = byArm[arm];
      return `| \`${arm}\` | **${a.totalPassed}/${a.totalQuestions}** | ${a.accuracyPct}% | ${a.totalSeconds}s (${a.meanSeconds}s) | ${a.totalTools} | ${a.totalFailedTools} | ${a.totalOutTokens} | ${a.totalCacheRead} |`;
    }),
    '',
    '## Per-capsule breakdown',
    '',
    '| Capsule | Arm | Run | Score | Endpoint | Seconds | Tools | Failed | Output tokens | Reviewable artifacts | Observed model |',
    '| --- | --- | --- | ---: | --- | ---: | ---: | ---: | ---: | --- | --- |',
    ...detailRows,
    '',
    ...(pairedLines.length ? [
      '## Per-question paired comparison',
      '',
      `Paired counts: **both pass = ${pairedCounts.bothPass}**, **only \`claude-rho\` pass = ${pairedCounts.onlyRho}**, **only \`claude-only\` pass = ${pairedCounts.onlyClaude}**, **both fail = ${pairedCounts.bothFail}**.`,
      '',
      '| Question | Run | Mode | `claude-only` | `claude-rho` | Paired delta |',
      '| --- | --- | --- | --- | --- | --- |',
      ...pairedLines,
      ''
    ] : []),
    '## Statistical & methodological limits',
    '',
    `- This run covers **${capsules.length} capsules × ${runs} run(s)** per arm. Per \`rho-bio-eval/docs/RHO-MEASUREMENT.md\` §7, do **not** claim statistical significance below 10 capsules × 3 runs; treat small runs as mechanism & overhead probes.`,
    '- Deterministic `check_quickcheck.py` checks published `str_verifier`/`range_verifier` targets; it is not BixBench\'s LLM `openanswer` grader.',
    '- Single-turn accuracy alone measures non-interference (Track 1); reviewability / false-acceptance reduction (Track 2) and multi-turn cross-session handoff (Track 3 / M5) require dedicated evaluation.',
    ''
  ].join('\n');

  await fs.writeFile(path.join(outDir, 'summary.md'), md, 'utf8');
  await fs.writeFile(path.join(outDir, 'summary.json'), JSON.stringify({ manifest, byArm, pairedCounts, completed: completed.map(x => ({ capsule: x.capsule, arm: x.arm, runId: x.runId, endpointStatus: x.result.endpointStatus, seconds: x.result.seconds, grade: x.grade, processMetrics: x.result.processMetrics, modelsObservedInTranscript: x.result.modelsObservedInTranscript })) }, null, 2) + '\n', 'utf8');

  console.log(md);
}

main().catch(err => {
  process.stderr.write(String(err?.stack ?? err) + '\n');
  process.exit(1);
});
