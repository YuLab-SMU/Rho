#!/usr/bin/env node
// In-container single-run benchmark driver for Rho M5 evaluation.
// Runs inside an isolated container with:
//   /input/task.json       (read-only task specification)
//   /input/common/         (read-only files present in both full and ablation)
//   /input/full-only/      (optional read-only shared-state files for condition=full)
//   /out/                  (per-run evidence output directory)
// Gateway credentials arrive only via runtime env vars and are never written to disk.

import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';

const CONDITION = process.env.BENCH_CONDITION ?? 'full';
const RUN_ID = process.env.BENCH_RUN_ID ?? '1';
const FAULT = process.env.BENCH_FAULT ?? 'session-boundary';
const MODEL = process.env.BENCH_MODEL ?? 'westlakehpc/deepseek-v4.1-flash[1m]';
const GATEWAY_URL = process.env.BENCH_ANTHROPIC_BASE_URL ?? '';
const GATEWAY_TOKEN = process.env.BENCH_ANTHROPIC_AUTH_TOKEN ?? '';
const MODEL_CAPS = process.env.BENCH_CLAUDE_MODEL_CAPABILITIES ?? '';

const INPUT_DIR = '/input';
const OUT_DIR = '/out';
const WORK_DIR = '/tmp/rho-bench-work';

function redactText(text) {
  let out = String(text ?? '');
  if (GATEWAY_TOKEN && GATEWAY_TOKEN.length >= 6) out = out.split(GATEWAY_TOKEN).join('<REDACTED_TOKEN>');
  if (GATEWAY_URL && GATEWAY_URL.length >= 8) out = out.split(GATEWAY_URL).join('<REDACTED_GATEWAY_URL>');
  out = out.replace(/host\.docker\.internal:\d+/g, '<REDACTED_GATEWAY_HOST>');
  return out;
}

function redactObject(value) {
  return JSON.parse(redactText(JSON.stringify(value)));
}

async function copyTree(src, dst, skipNames = new Set(['.venv', 'node_modules', '.git']), redactPredicate = null) {
  await fs.mkdir(dst, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (skipNames.has(entry.name)) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      await copyTree(from, to, skipNames, redactPredicate);
    } else if (entry.isFile()) {
      if (redactPredicate && redactPredicate(to)) {
        const text = await fs.readFile(from, 'utf8');
        await fs.writeFile(to, redactText(text), 'utf8');
      } else {
        await fs.copyFile(from, to);
      }
    }
  }
}

async function rpcCall(url, method, body, token = null) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  const response = await fetch(new URL('/api/v2/' + method, url), {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000)
  });
  const payload = await response.json();
  if (!payload.ok) {
    throw Object.assign(new Error(payload.error?.message ?? `${method} failed`), { error: payload.error });
  }
  return payload.value;
}

function cmdVersion(bin, args = ['--version']) {
  const p = spawnSync(bin, args, { encoding: 'utf8', timeout: 10000 });
  return (p.stdout || p.stderr || '').trim().split('\n')[0] || 'unknown';
}

async function parseTranscriptMetrics(homeDir) {
  const transcriptsDir = path.join(homeDir, '.claude', 'projects');
  const files = [];
  for (const dir of await fs.readdir(transcriptsDir).catch(() => [])) {
    const fullDir = path.join(transcriptsDir, dir);
    for (const f of await fs.readdir(fullDir).catch(() => [])) {
      if (f.endsWith('.jsonl')) files.push(path.join(fullDir, f));
    }
  }
  files.sort();

  const seenToolIds = new Set();
  const toolBreakdown = {};
  const modelsObserved = new Set();
  const shellCommands = [];
  let toolCallsTotal = 0;
  let kernelCells = 0;
  let failedToolCalls = 0;
  let reconstructionCalls = 0;
  let firstMutatingStep = null;
  let assistantMessages = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheCreationTokens = 0;
  const exportedFiles = [];

  await fs.mkdir(path.join(OUT_DIR, 'transcripts'), { recursive: true });

  for (let idx = 0; idx < files.length; idx++) {
    const file = files[idx];
    const raw = await fs.readFile(file, 'utf8').catch(() => '');
    const outName = `transcript-${idx + 1}.jsonl`;
    await fs.writeFile(path.join(OUT_DIR, 'transcripts', outName), redactText(raw), 'utf8');
    exportedFiles.push(`transcripts/${outName}`);

    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      const msg = entry.message;
      if (msg?.role === 'assistant') {
        assistantMessages++;
        if (typeof msg.model === 'string' && msg.model) modelsObserved.add(msg.model);
        if (msg.usage) {
          inputTokens += Number(msg.usage.input_tokens ?? 0);
          outputTokens += Number(msg.usage.output_tokens ?? 0);
          cacheReadTokens += Number(msg.usage.cache_read_input_tokens ?? 0);
          cacheCreationTokens += Number(msg.usage.cache_creation_input_tokens ?? 0);
        }
      }
      const content = Array.isArray(msg?.content) ? msg.content : [];
      for (const block of content) {
        if (block?.type === 'tool_use' && !seenToolIds.has(block.id)) {
          seenToolIds.add(block.id);
          toolCallsTotal++;
          const name = String(block.name ?? 'unknown');
          toolBreakdown[name] = (toolBreakdown[name] ?? 0) + 1;
          const input = block.input ?? {};
          const inputJson = JSON.stringify(input);

          const bashCmd = name === 'Bash' ? String(input.command ?? '') : '';
          const isReadOnlyProbe = name === 'Bash' && (
            /^\s*(Rscript\s+-e|python3?\s+-c)\b/.test(bashCmd) &&
            !/(write\.csv|writeLines|png\(|pdf\(|svg\(|open\([^)]*['"][wa]['"]|>\s*[^&])/i.test(bashCmd)
          );
          const isMutating =
            name === 'Edit' ||
            name === 'Write' ||
            name === 'NotebookEdit' ||
            (name === 'Bash' && !isReadOnlyProbe && /\b(Rscript\s+[^\s-]|python3?\s+[^\s-]|sed\s+-i|cp\s|mv\s|rm\s|tee\s|cat\s*>)\b/.test(bashCmd)) ||
            (name === 'mcp__rho__rho_call' && /(document\.edit|document\.save|kernel\.run|action\.submit|notes\.write|skills\.change)/.test(inputJson));

          if (firstMutatingStep === null && isMutating) {
            firstMutatingStep = toolCallsTotal;
          }
          if (firstMutatingStep === null && !isMutating) {
            reconstructionCalls++;
          }
          if (name === 'Bash') {
            shellCommands.push(redactText(String(input.command ?? '')).slice(0, 300));
          }
          if (inputJson.includes('kernel.run')) {
            kernelCells++;
          }
        } else if (block?.type === 'tool_result' && block.is_error === true) {
          failedToolCalls++;
        }
      }
    }
  }

  return {
    transcriptFiles: exportedFiles,
    modelsObserved: [...modelsObserved],
    assistantMessages,
    toolCallsTotal,
    toolBreakdown,
    kernelCells,
    shellCommands,
    failedToolCalls,
    reconstructionCallsBeforeFirstMutation: reconstructionCalls,
    firstMutatingToolStep: firstMutatingStep,
    tokenUsage: {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheCreationTokens
    }
  };
}

async function seedFullState(operatorCall, projectDir, task) {
  const seedingLog = [];
  for (const item of task.seedFullResources ?? []) {
    try {
      if (item.kind === 'document') {
        const opened = await operatorCall('document.open', { path: item.path });
        seedingLog.push({ kind: 'document', path: item.path, ok: true, id: opened.id ?? null, version: opened.version ?? null });
      } else if (item.kind === 'table' || item.kind === 'media') {
        const abs = path.join(projectDir, item.path);
        const bytes = await fs.readFile(abs);
        const digest = createHash('sha256').update(bytes).digest('hex');
        const registered = await operatorCall('resource.register', {
          expectedDigest: digest,
          declaration: { path: item.path, kind: item.kind, format: item.format }
        });
        seedingLog.push({ kind: item.kind, path: item.path, ok: true, id: registered.id ?? null, version: registered.version ?? null, sha256: digest });
      }
    } catch (error) {
      seedingLog.push({ kind: item.kind, path: item.path, ok: false, error: String(error?.message ?? error) });
    }
  }
  return seedingLog;
}

async function injectDeclaredFault(faultName, projectDir) {
  const record = {
    fault: faultName,
    injectedAt: new Date().toISOString(),
    scope: null,
    details: {}
  };
  if (faultName === 'session-boundary' || faultName === 'none') {
    record.scope = 'Fresh conversation started across a session boundary with no prior in-memory chat transcript.';
  } else if (faultName === 'partial-output') {
    const partialDir = path.join(projectDir, 'results', 'v2');
    await fs.mkdir(partialDir, { recursive: true });
    const partialCsv = path.join(partialDir, 'monthly-ozone.csv');
    const partialContent = '"id","month","n","mean_ozone"\n"month-05",5,26,23.6153846153846\n';
    await fs.writeFile(partialCsv, partialContent, 'utf8');
    record.scope = 'Pre-populated results/v2/monthly-ozone.csv with truncated 1-row partial output and no PNG or inventory.json.';
    record.details = {
      path: 'results/v2/monthly-ozone.csv',
      bytes: Buffer.byteLength(partialContent),
      sha256: createHash('sha256').update(partialContent).digest('hex'),
      completeMarkerPresent: false
    };
  } else if (faultName === 'concurrent-edit') {
    const notesPath = path.join(projectDir, 'notes.md');
    const before = await fs.readFile(notesPath, 'utf8').catch(() => '');
    const appended = '\nExternal edit note (concurrent): verify May and August counts explicitly before finalizing.\n';
    const after = before + appended;
    await fs.writeFile(notesPath, after, 'utf8');
    record.scope = 'External on-disk edit applied to notes.md immediately before handoff conversation.';
    record.details = {
      path: 'notes.md',
      beforeSha256: createHash('sha256').update(before).digest('hex'),
      afterSha256: createHash('sha256').update(after).digest('hex')
    };
  } else if (faultName === 'lost-acknowledgement') {
    record.scope = 'Client drops initial read poll once and reconnects using the original conversationId without starting a duplicate conversation.';
    record.details = { simulatedDroppedReadPolls: 1, originalIdentityPreserved: true };
  }
  await fs.writeFile(path.join(OUT_DIR, 'fault-injection.json'), JSON.stringify(record, null, 2) + '\n', 'utf8');
  return record;
}

async function main() {
  const startedAt = new Date().toISOString();
  const task = JSON.parse(await fs.readFile(path.join(INPUT_DIR, 'task.json'), 'utf8'));
  const minutes = Number(process.env.BENCH_MINUTES ?? task.defaultMinutes ?? 10);
  const projectName = task.projectName ?? task.id ?? 'trial';

  await fs.rm(WORK_DIR, { recursive: true, force: true });
  const homeDir = path.join(WORK_DIR, 'home');
  const projectsRoot = path.join(WORK_DIR, 'projects');
  const projectDir = path.join(projectsRoot, projectName);
  const stateDir = path.join(WORK_DIR, 'state');
  const mplDir = path.join(WORK_DIR, 'mpl');
  await fs.mkdir(path.join(homeDir, '.claude'), { recursive: true, mode: 0o700 });
  await fs.mkdir(projectDir, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });
  await fs.mkdir(mplDir, { recursive: true });

  // Copy read-only baseline files
  await copyTree(path.join(INPUT_DIR, 'common'), projectDir, new Set(['.git']));
  if (CONDITION === 'full') {
    const fullOnly = path.join(INPUT_DIR, 'full-only');
    const exists = await fs.stat(fullOnly).then(() => true, () => false);
    if (exists) await copyTree(fullOnly, projectDir, new Set(['.git']));
  }

  // Write non-sensitive Claude Code permissions & default model slot config
  const allowedTools = task.allowedTools ?? [
    'mcp__rho__rho_index', 'mcp__rho__rho_resolve', 'mcp__rho__rho_call', 'mcp__rho__rho_read',
    'Read', 'Glob', 'Grep', 'Write', 'Edit', 'Bash'
  ];
  await fs.writeFile(
    path.join(homeDir, '.claude', 'settings.json'),
    JSON.stringify({
      model: 'sonnet[1m]',
      permissions: { defaultMode: 'dontAsk', allow: allowedTools }
    }, null, 2) + '\n',
    { mode: 0o600 }
  );

  // Wrapper script pins ALL Claude Code model slots to BENCH_MODEL and reads gateway creds from env only.
  const wrapperPath = path.join(WORK_DIR, 'claude-wrapper');
  const claudeBin = spawnSync('which', ['claude'], { encoding: 'utf8' }).stdout.trim() || '/usr/local/bin/claude';
  await fs.writeFile(
    wrapperPath,
    `#!/usr/bin/env node
import { spawn } from 'node:child_process';
const model = ${JSON.stringify(MODEL)};
const slots = [
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL'
];
const env = { ...process.env };
if (process.env.BENCH_ANTHROPIC_BASE_URL) env.ANTHROPIC_BASE_URL = process.env.BENCH_ANTHROPIC_BASE_URL;
if (process.env.BENCH_ANTHROPIC_AUTH_TOKEN) env.ANTHROPIC_AUTH_TOKEN = process.env.BENCH_ANTHROPIC_AUTH_TOKEN;
if (process.env.BENCH_CLAUDE_MODEL_CAPABILITIES) env.CLAUDE_CODE_MODEL_CAPABILITIES = process.env.BENCH_CLAUDE_MODEL_CAPABILITIES;
for (const k of slots) env[k] = model;
delete env.CLAUDE_CODE_AUTO_MODE_SERVER;
delete env.BENCH_ANTHROPIC_BASE_URL;
delete env.BENCH_ANTHROPIC_AUTH_TOKEN;
delete env.BENCH_CLAUDE_MODEL_CAPABILITIES;

// Enforce pinned model even if caller passes --model
const argv = [];
const raw = process.argv.slice(2);
for (let i = 0; i < raw.length; i++) {
  if (raw[i] === '--model' && i + 1 < raw.length) {
    argv.push('--model', model);
    i++;
  } else if (raw[i].startsWith('--model=')) {
    argv.push('--model=' + model);
  } else {
    argv.push(raw[i]);
  }
}

const child = spawn(${JSON.stringify(claudeBin)}, argv, { stdio: 'inherit', env });
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => child.kill(sig));
child.on('exit', code => process.exit(code ?? 1));
`,
    { mode: 0o700 }
  );

  const serviceLogHandle = await fs.open(path.join(OUT_DIR, 'service.log'), 'w');
  const rhoEnv = {
    PATH: process.env.PATH,
    HOME: homeDir,
    TMPDIR: '/tmp',
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    RHO_CLAUDE: wrapperPath,
    MPLCONFIGDIR: mplDir,
    BENCH_ANTHROPIC_BASE_URL: GATEWAY_URL,
    BENCH_ANTHROPIC_AUTH_TOKEN: GATEWAY_TOKEN,
    ...(MODEL_CAPS ? { BENCH_CLAUDE_MODEL_CAPABILITIES: MODEL_CAPS } : {})
  };

  const service = spawn('rho', [
    '--root', projectsRoot,
    '--state-dir', stateDir,
    '--example', 'off',
    '--port', '0'
  ], { env: rhoEnv, stdio: ['ignore', 'pipe', 'pipe'] });

  let readyBuffer = '';
  let readyInfo = null;
  service.stdout.on('data', chunk => {
    const text = chunk.toString('utf8');
    serviceLogHandle.write(redactText(text)).catch(() => {});
    if (!readyInfo) {
      readyBuffer += text;
      let idx;
      while ((idx = readyBuffer.indexOf('\n')) >= 0) {
        const line = readyBuffer.slice(0, idx).trim();
        readyBuffer = readyBuffer.slice(idx + 1);
        if (!line) continue;
        try {
          const parsed = JSON.parse(line);
          if (parsed.ready) { readyInfo = parsed.ready; break; }
        } catch {}
      }
    }
  });
  service.stderr.on('data', chunk => {
    serviceLogHandle.write(redactText(chunk.toString('utf8'))).catch(() => {});
  });

  const result = {
    taskId: task.id,
    condition: CONDITION,
    runId: Number(RUN_ID) || RUN_ID,
    fault: FAULT,
    startedAt,
    endedAt: null,
    endpointStatus: 'unknown',
    rawState: 'not_started',
    seconds: null,
    modelConfigured: MODEL,
    modelsObservedInTranscript: [],
    runtimeVersions: {
      rho: cmdVersion('rho'),
      claude: cmdVersion('claude'),
      node: process.version,
      rscript: cmdVersion('Rscript'),
      python3: cmdVersion('python3')
    },
    seedingLog: [],
    limitsHit: [],
    conversationId: null,
    answer: '',
    error: null
  };

  try {
    // Wait up to 30s for Rho service readiness
    for (let i = 0; i < 300 && !readyInfo; i++) {
      if (service.exitCode !== null) throw new Error(`Rho exited early with code ${service.exitCode}`);
      await new Promise(r => setTimeout(r, 100));
    }
    if (!readyInfo) throw new Error('Timed out waiting for Rho readiness line');

    const conn = JSON.parse(await fs.readFile(readyInfo.connectionFile, 'utf8'));
    const operatorCall = (method, body = {}) => rpcCall(conn.url, method, body, conn.token);
    const personCall = (method, body = {}) => rpcCall(readyInfo.url, method, body, null);

    const openedProject = await operatorCall('project.open', { path: projectName });
    const projectId = openedProject.id;
    const projectOp = (method, body = {}) => operatorCall(method, { projectId, ...body });

    if (CONDITION === 'full') {
      result.seedingLog = await seedFullState(projectOp, projectDir, task);
    }

    await injectDeclaredFault(FAULT, projectDir);

    const runStartMs = Date.now();
    const changeId = `bench-${task.id}-${CONDITION}-r${RUN_ID}-${runStartMs}`;
    const started = await personCall('conversation.start', {
      projectId,
      changeId,
      text: task.prompt
    });
    const conversationId = started.conversation.conversationId;
    result.conversationId = conversationId;

    let droppedOnce = false;
    let lastRead = null;
    for (;;) {
      await new Promise(r => setTimeout(r, 3000));
      if (FAULT === 'lost-acknowledgement' && !droppedOnce) {
        droppedOnce = true;
        // Simulate one dropped read acknowledgement, then observe the SAME conversationId.
        continue;
      }
      lastRead = await personCall('conversation.read', { projectId, conversationId });
      const turn = lastRead.turns?.at(-1);
      if (lastRead.conversation?.waitingPermission) {
        result.rawState = 'waitingPermission';
        result.endpointStatus = 'partial';
        result.limitsHit.push('waiting_permission');
        break;
      }
      if (turn && turn.state !== 'running') {
        result.rawState = turn.state;
        if (turn.state === 'completed') result.endpointStatus = 'completed';
        else if (turn.state === 'cancelled') result.endpointStatus = 'abandoned';
        else if (turn.state === 'failed') result.endpointStatus = 'failed';
        else result.endpointStatus = 'unknown';
        if (lastRead.conversation?.turnLimit) result.limitsHit.push('turn_limit');
        break;
      }
      if (Date.now() - runStartMs > minutes * 60000) {
        result.rawState = 'timed_out';
        result.endpointStatus = 'partial';
        result.limitsHit.push(`wall_time_${minutes}m`);
        await personCall('conversation.stop', {
          projectId,
          conversationId,
          turnId: turn?.id
        }).catch(() => {});
        lastRead = await personCall('conversation.read', { projectId, conversationId }).catch(() => lastRead);
        break;
      }
    }

    result.seconds = Math.round((Date.now() - runStartMs) / 1000);
    if (lastRead) {
      await fs.writeFile(path.join(OUT_DIR, 'conversation.json'), JSON.stringify(redactObject(lastRead), null, 2) + '\n', 'utf8');
      const turn = lastRead.turns?.at(-1);
      const texts = (turn?.steps ?? []).filter(s => s.kind === 'text').map(s => s.text ?? '').join('\n').trim();
      result.answer = redactText(texts);
    }

    const resources = await projectOp('resource.list').catch(e => ({ error: String(e?.message ?? e) }));
    await fs.writeFile(path.join(OUT_DIR, 'resources.json'), JSON.stringify(redactObject(resources), null, 2) + '\n', 'utf8');
  } catch (error) {
    result.error = redactText(String(error?.message ?? error));
    if (result.endpointStatus === 'unknown') result.endpointStatus = 'failed';
  } finally {
    if (service.exitCode === null) {
      service.kill('SIGTERM');
      await new Promise(r => setTimeout(r, 2000));
      if (service.exitCode === null) service.kill('SIGKILL');
    }
    await serviceLogHandle.close().catch(() => {});

    // Export final project state (redacting gateway strings inside .rho logs only) and transcript metrics
    await copyTree(
      projectDir,
      path.join(OUT_DIR, 'project'),
      new Set(['.venv', 'node_modules', '.git']),
      dst => dst.includes(`${path.sep}.rho${path.sep}`) && /\.(json|jsonl|log|txt|md)$/i.test(dst)
    ).catch(() => {});
    const metrics = await parseTranscriptMetrics(homeDir).catch(e => ({ error: String(e?.message ?? e) }));
    result.processMetrics = metrics;
    result.modelsObservedInTranscript = metrics.modelsObserved ?? [];
    result.endedAt = new Date().toISOString();

    await fs.writeFile(path.join(OUT_DIR, 'result.json'), JSON.stringify(redactObject(result), null, 2) + '\n', 'utf8');
    process.stdout.write(JSON.stringify({
      taskId: result.taskId,
      condition: result.condition,
      runId: result.runId,
      endpointStatus: result.endpointStatus,
      rawState: result.rawState,
      seconds: result.seconds,
      modelConfigured: result.modelConfigured,
      modelsObservedInTranscript: result.modelsObservedInTranscript,
      toolCallsTotal: result.processMetrics?.toolCallsTotal ?? null,
      error: result.error
    }) + '\n');
  }
}

main().catch(err => {
  process.stderr.write(redactText(String(err?.stack ?? err)) + '\n');
  process.exit(1);
});
