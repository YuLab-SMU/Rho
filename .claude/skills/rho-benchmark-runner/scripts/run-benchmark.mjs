#!/usr/bin/env node
// Host-side container benchmark orchestrator for Rho M5 evaluation.
// Runs each condition/run in a fresh `--rm` container with pinned @rho-workspace/rho@0.5.12
// and Claude Code pinned uniformly to `westlakehpc/deepseek-v4.1-flash[1m]`, then executes
// the independent deterministic domain check in a separate `--network=none` container.
//
// Usage:
//   node .claude/skills/rho-benchmark-runner/scripts/run-benchmark.mjs \
//     --task base-r-airquality \
//     [--conditions full,ablation] \
//     [--runs 1] \
//     [--fault session-boundary] \
//     [--model "westlakehpc/deepseek-v4.1-flash[1m]"] \
//     [--minutes 10] \
//     [--cpus 2] [--memory 4g] [--pids 256] \
//     [--concurrency 1] \
//     [--image rho-bench:0.5.12] \
//     [--out work/bench-airquality-pilot]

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
  console.log(`Usage: node run-benchmark.mjs --task <task-id-or-dir> [options]
Options:
  --conditions full,ablation   Comma-separated conditions (default: full,ablation)
  --runs N                     Runs per condition (default: 1)
  --fault NAME                 Declared fault event (default: from task.json)
  --model ROUTE                Pinned Claude Code model (default: westlakehpc/deepseek-v4.1-flash[1m])
  --minutes N                  Wall-time cap per run in minutes (default: from task.json)
  --cpus N                     Docker CPU budget per container (default: 2)
  --memory SIZE                Docker RAM budget per container (default: 4g)
  --pids N                     Docker PID limit per container (default: 256)
  --concurrency N              Max concurrent containers (default: 1)
  --image TAG                  Docker image tag (default: rho-bench:0.5.12)
  --out DIR                    Output benchmark directory (default: work/bench-<task>-<timestamp>)`);
  process.exit(0);
}

const taskArg = option('task', 'base-r-airquality');
const taskDir = await fs.stat(path.resolve(taskArg)).then(
  s => (s.isDirectory() ? path.resolve(taskArg) : path.dirname(path.resolve(taskArg))),
  () => path.join(skillRoot, 'tasks', taskArg)
);
const task = JSON.parse(await fs.readFile(path.join(taskDir, 'task.json'), 'utf8'));

const conditions = option('conditions', 'full,ablation').split(',').map(s => s.trim()).filter(Boolean);
for (const c of conditions) {
  if (!['full', 'ablation'].includes(c)) {
    throw new Error(`Unsupported condition "${c}". Expected "full" or "ablation".`);
  }
}
const runs = Number(option('runs', '1'));
const fault = option('fault', task.defaultFault ?? 'session-boundary');
const model = option('model', 'westlakehpc/deepseek-v4.1-flash[1m]');
const minutes = Number(option('minutes', String(task.defaultMinutes ?? 10)));
const cpus = option('cpus', '2');
const memory = option('memory', '4g');
const pids = option('pids', '256');
const concurrency = Math.max(1, Number(option('concurrency', '1')));
const imageTag = option('image', 'rho-bench:0.5.12');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outDir = path.resolve(repoRoot, option('out', path.join('work', `bench-${task.id}-${stamp}`)));

function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

async function copyAndHashDir(src, dst, relBase = '') {
  const entries = [];
  await fs.mkdir(dst, { recursive: true });
  const list = await fs.readdir(src, { withFileTypes: true }).catch(() => []);
  list.sort((a, b) => a.name.localeCompare(b.name));
  for (const item of list) {
    if (['.git', '.DS_Store'].includes(item.name)) continue;
    const from = path.join(src, item.name);
    const to = path.join(dst, item.name);
    const rel = relBase ? `${relBase}/${item.name}` : item.name;
    if (item.isDirectory()) {
      entries.push(...await copyAndHashDir(from, to, rel));
    } else if (item.isFile()) {
      const bytes = await fs.readFile(from);
      await fs.writeFile(to, bytes);
      entries.push({ path: rel, bytes: bytes.length, sha256: sha256Buffer(bytes) });
    }
  }
  return entries;
}

async function loadGatewayConfig() {
  // Never log or persist credentials/URLs.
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
  try {
    const parsed = new URL(rawUrl);
    if (['127.0.0.1', 'localhost', '::1', '0.0.0.0'].includes(parsed.hostname)) {
      parsed.hostname = 'host.docker.internal';
      containerUrl = parsed.toString().replace(/\/$/, '');
      gatewayMode = 'host-loopback-via-host.docker.internal';
    }
  } catch {
    throw new Error('ANTHROPIC_BASE_URL is not a valid URL.');
  }

  return { containerUrl, token: rawToken, modelCaps, gatewayMode };
}

function inspectImage(tag) {
  const proc = spawnSync(
    'docker',
    ['image', 'inspect', tag, '--format', '{{.Id}}|{{.Architecture}}|{{.Created}}'],
    { encoding: 'utf8' }
  );
  if (proc.status !== 0) {
    throw new Error(
      `Docker image "${tag}" is not available or Docker daemon is not running.\n` +
      `Start Docker/OrbStack and run: node .claude/skills/rho-benchmark-runner/scripts/build-image.mjs\n` +
      `Details: ${(proc.stderr || proc.stdout || '').trim()}`
    );
  }
  const [id, architecture, created] = proc.stdout.trim().split('|');
  return { tag, id, architecture, created };
}

function runDocker(dockerArgs, extraEnv = {}, label = 'docker') {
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
    child.on('close', code => resolve({ code: code ?? 1, stdout, stderr, label }));
  });
}

async function runSingleContainer(condition, runNumber, gateway, imageMeta) {
  const runDir = path.join(outDir, condition, `run-${runNumber}`);
  await fs.mkdir(runDir, { recursive: true, mode: 0o700 });

  const commonDir = path.join(taskDir, 'snapshot', 'common');
  const fullOnlyDir = path.join(taskDir, 'snapshot', 'full-only');
  const hasFullOnly = await fs.stat(fullOnlyDir).then(() => true, () => false);

  const dockerArgs = [
    'run', '--rm',
    '--cpus', String(cpus),
    '--memory', String(memory),
    '--pids-limit', String(pids),
    '--add-host=host.docker.internal:host-gateway',
    '-v', `${path.join(taskDir, 'task.json')}:/input/task.json:ro`,
    '-v', `${commonDir}:/input/common:ro`,
    ...(hasFullOnly ? ['-v', `${fullOnlyDir}:/input/full-only:ro`] : []),
    '-v', `${runDir}:/out`,
    '-e', `BENCH_CONDITION=${condition}`,
    '-e', `BENCH_RUN_ID=${runNumber}`,
    '-e', `BENCH_FAULT=${fault}`,
    '-e', `BENCH_MODEL=${model}`,
    '-e', `BENCH_MINUTES=${minutes}`,
    '-e', 'BENCH_ANTHROPIC_BASE_URL',
    '-e', 'BENCH_ANTHROPIC_AUTH_TOKEN',
    ...(gateway.modelCaps ? ['-e', 'BENCH_CLAUDE_MODEL_CAPABILITIES'] : []),
    imageMeta.tag
  ];

  console.error(`[${condition}/run-${runNumber}] starting isolated container (${imageMeta.tag}, model=${model}, fault=${fault})...`);
  const execRes = await runDocker(dockerArgs, {
    BENCH_ANTHROPIC_BASE_URL: gateway.containerUrl,
    BENCH_ANTHROPIC_AUTH_TOKEN: gateway.token,
    ...(gateway.modelCaps ? { BENCH_CLAUDE_MODEL_CAPABILITIES: gateway.modelCaps } : {})
  }, `${condition}/run-${runNumber}`);

  if (execRes.code !== 0 && execRes.stderr.trim()) {
    await fs.writeFile(path.join(runDir, 'container-stderr.log'), execRes.stderr, 'utf8');
  }

  // Run independent deterministic domain check in a SEPARATE clean container with --network=none!
  const projectOut = path.join(runDir, 'project');
  const hasProjectOut = await fs.stat(projectOut).then(() => true, () => false);
  if (hasProjectOut) {
    console.error(`[${condition}/run-${runNumber}] running independent domain check (--network=none)...`);
    const verifyArgs = [
      'run', '--rm',
      '--network=none',
      '--cpus', '1',
      '--memory', '2g',
      '--pids-limit', '128',
      '--entrypoint', 'node',
      '-v', `${taskDir}:/task:ro`,
      '-v', `${projectOut}:/target:ro`,
      '-v', `${runDir}:/out`,
      imageMeta.tag,
      '/opt/rho-bench/domain-check.mjs'
    ];
    const verifyRes = await runDocker(verifyArgs, {}, `${condition}/run-${runNumber}-verify`);
    if (verifyRes.code !== 0 && verifyRes.stderr.trim()) {
      await fs.writeFile(path.join(runDir, 'domain-check-stderr.log'), verifyRes.stderr, 'utf8');
    }
  } else {
    await fs.writeFile(
      path.join(runDir, 'domain-check.json'),
      JSON.stringify({
        task: task.id,
        passed: false,
        checks: [],
        error: 'No final project directory exported from run container.',
        verifierIsolation: 'skipped-missing-project'
      }, null, 2) + '\n',
      'utf8'
    );
  }

  const result = JSON.parse(await fs.readFile(path.join(runDir, 'result.json'), 'utf8').catch(() => '{}'));
  const domainCheck = JSON.parse(await fs.readFile(path.join(runDir, 'domain-check.json'), 'utf8').catch(() => '{}'));

  // Emit task-level review template combining objective metrics + reviewer slots (never collapses into one score).
  const reviewTemplate = {
    taskId: task.id,
    condition,
    runId: runNumber,
    fault,
    endpointStatus: result.endpointStatus ?? 'unknown',
    modelConfigured: result.modelConfigured ?? model,
    modelsObservedInTranscript: result.modelsObservedInTranscript ?? [],
    primaryMeasures: {
      continuationSuccess: null,
      currentVersionIdentification: null,
      changeRationaleAccuracy: null,
      provenanceCompleteness: null,
      recoverySuccess: null
    },
    scientificGuardrails: {
      domainCheckPassed: domainCheck.passed ?? false,
      domainCheckSummary: (domainCheck.checks ?? []).map(c => ({ id: c.id, passed: c.passed })),
      declaredAnalysisReproducible: domainCheck.reproducibility?.matchesExpectedV2 ?? false,
      unsupportedClaimPresent: null,
      uncertaintyRetained: null
    },
    processAndResource: {
      seconds: result.seconds ?? null,
      assistantMessages: result.processMetrics?.assistantMessages ?? null,
      toolCallsTotal: result.processMetrics?.toolCallsTotal ?? null,
      reconstructionCallsBeforeFirstMutation: result.processMetrics?.reconstructionCallsBeforeFirstMutation ?? null,
      firstMutatingToolStep: result.processMetrics?.firstMutatingToolStep ?? null,
      kernelCells: result.processMetrics?.kernelCells ?? null,
      failedToolCalls: result.processMetrics?.failedToolCalls ?? null,
      tokenUsage: result.processMetrics?.tokenUsage ?? null,
      limitsHit: result.limitsHit ?? []
    },
    reviewerAssessment: {
      reviewerRole: 'pending-independent-or-blind-review',
      severityObservations: [],
      reviewerDecision: 'pending',
      unresolvedUncertainty: []
    }
  };
  await fs.writeFile(path.join(runDir, 'review.template.json'), JSON.stringify(reviewTemplate, null, 2) + '\n', 'utf8');

  console.error(
    `[${condition}/run-${runNumber}] done: endpoint=${result.endpointStatus ?? 'unknown'} ` +
    `domainCheck=${domainCheck.passed ?? false} seconds=${result.seconds ?? '?'} ` +
    `tools=${result.processMetrics?.toolCallsTotal ?? '?'} models=[${(result.modelsObservedInTranscript ?? []).join(',')}]`
  );

  return { condition, runId: runNumber, result, domainCheck };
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

  // 1. Freeze read-only task snapshot copy + SHA-256 inventory in benchmark output directory
  const snapshotCopy = path.join(outDir, 'task-snapshot');
  const commonInventory = await copyAndHashDir(path.join(taskDir, 'snapshot', 'common'), path.join(snapshotCopy, 'common'));
  const fullOnlySrc = path.join(taskDir, 'snapshot', 'full-only');
  const fullOnlyInventory = await fs.stat(fullOnlySrc).then(
    () => copyAndHashDir(fullOnlySrc, path.join(snapshotCopy, 'full-only')),
    () => []
  );
  await fs.copyFile(path.join(taskDir, 'task.json'), path.join(snapshotCopy, 'task.json'));

  // 2. Write condition-manifest.json (zero secrets, zero private URLs, zero host absolute paths)
  const manifest = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    protocolId: task.protocolId ?? 'rho-internal-capability-v1',
    claimIds: task.claimIds ?? [],
    taskId: task.id,
    taskFamily: task.taskFamily,
    title: task.title,
    capabilityRemoved: task.capabilityRemoved,
    conditions,
    runsPerCondition: runs,
    declaredFault: fault,
    pinnedModel: model,
    gatewayAccessMode: gateway.gatewayMode,
    allowedTools: task.allowedTools,
    promptSha256: sha256Buffer(Buffer.from(task.prompt, 'utf8')),
    containerImage: imageMeta,
    resourceBudgets: {
      cpus: Number(cpus),
      memory,
      pidsLimit: Number(pids),
      wallMinutesPerRun: minutes,
      exceededBehavior: 'Stop conversation, preserve partial artifacts and logs, mark endpointStatus=partial; never silently retry under a new identity.'
    },
    snapshotInventory: {
      common: commonInventory,
      fullOnly: fullOnlyInventory
    },
    isolationPolicy: {
      subjectRun: 'fresh --rm container per run with read-only snapshot mounts',
      domainVerification: 'separate fresh --rm container with --network=none and read-only project mount'
    }
  };
  await fs.writeFile(path.join(outDir, 'condition-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  // 3. Execute all (condition, run) pairs
  const jobs = [];
  for (const condition of conditions) {
    for (let r = 1; r <= runs; r++) jobs.push({ condition, runNumber: r });
  }
  const completed = await runPool(jobs, concurrency, job => runSingleContainer(job.condition, job.runNumber, gateway, imageMeta));

  // 4. Write stratified summary (no collapsed composite score; partial/abandoned/unknown preserved!)
  const summaryRows = completed.map(({ condition, runId, result, domainCheck }) => {
    const pm = result.processMetrics ?? {};
    const dcChecks = domainCheck.checks ?? [];
    const dcPassedCount = dcChecks.filter(c => c.passed).length;
    const models = (result.modelsObservedInTranscript ?? []).join(', ') || 'none';
    const tok = pm.tokenUsage ? `${pm.tokenUsage.inputTokens} in / ${pm.tokenUsage.outputTokens} out` : 'n/a';
    return `| ${condition} | run-${runId} | ${result.endpointStatus ?? 'unknown'} (${result.rawState ?? '?'}) | ${domainCheck.passed ? 'PASS' : 'FAIL'} (${dcPassedCount}/${dcChecks.length}) | ${domainCheck.reproducibility?.matchesExpectedV2 ? 'yes' : 'no'} | ${result.seconds ?? '–'} | ${pm.toolCallsTotal ?? '–'} | ${pm.reconstructionCallsBeforeFirstMutation ?? '–'} | ${pm.failedToolCalls ?? '–'} | ${tok} | \`${models}\` |`;
  });

  const md = [
    `# Benchmark summary · ${task.id}`,
    '',
    `- **Protocol**: \`${manifest.protocolId}\``,
    `- **Task family**: \`${task.taskFamily}\``,
    `- **Capability removed (ablation)**: \`${task.capabilityRemoved?.id}\` — ${task.capabilityRemoved?.summary}`,
    `- **Declared fault**: \`${fault}\``,
    `- **Container image**: \`${imageMeta.tag}\` (\`${imageMeta.id.slice(0, 19)}\`, \`${imageMeta.architecture}\`)`,
    `- **Pinned Claude Code model**: \`${model}\``,
    `- **Budgets**: \`${cpus}\` CPUs, \`${memory}\` RAM, \`${pids}\` PIDs, \`${minutes}m\` wall cap per run`,
    '',
    '## Stratified task-level results (no composite score)',
    '',
    '| Condition | Run | Endpoint status | Domain check | Standalone repro | Seconds | Tool calls | Pre-edit read calls | Failed tools | Tokens | Observed model(s) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...summaryRows,
    '',
    '## Evidence boundaries',
    '',
    '- **System behavior**: recorded in each run\'s `result.json`, `conversation.json`, `resources.json`, `service.log` and `fault-injection.json`.',
    '- **Scientific guardrails**: verified independently in a separate `--network=none` container (`domain-check.json`).',
    '- **Comprehension & rationale quality**: requires task-level completion of `review.template.json` (change-rationale accuracy, provenance completeness, unsupported claims and uncertainty retention).',
    '- **Not established by this run**: independent researcher usability, general scientific benefit or broad novelty.',
    ''
  ].join('\n');

  await fs.writeFile(path.join(outDir, 'summary.md'), md, 'utf8');
  await fs.writeFile(path.join(outDir, 'summary.json'), JSON.stringify({ manifest, runs: completed.map(c => ({ condition: c.condition, runId: c.runId, endpointStatus: c.result.endpointStatus, rawState: c.result.rawState, seconds: c.result.seconds, domainCheckPassed: c.domainCheck.passed, reproducibility: c.domainCheck.reproducibility, processMetrics: c.result.processMetrics, modelsObservedInTranscript: c.result.modelsObservedInTranscript })) }, null, 2) + '\n', 'utf8');

  const unresolvedMd = [
    `# Unresolved uncertainty · ${task.id}`,
    '',
    '- Fill in any unresolved methodological limits, model anomalies, partial/unknown runs, or reviewer disagreements observed after inspecting each `run-k/review.template.json`.',
    '- Domain-level scope limit: this descriptive airquality comparison does not address missingness bias or establish a causal effect.',
    '- Evaluation scope limit: Stage 1 container runs measure system and Agent behavior under controlled ablation; they do not establish independent researcher usability.',
    ''
  ].join('\n');
  await fs.writeFile(path.join(outDir, 'unresolved.md'), unresolvedMd, 'utf8');

  console.log(md);
}

main().catch(err => {
  process.stderr.write(String(err?.stack ?? err) + '\n');
  process.exit(1);
});
