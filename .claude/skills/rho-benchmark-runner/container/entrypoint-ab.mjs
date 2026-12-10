#!/usr/bin/env node
// In-container A/B benchmark driver comparing:
//   - BENCH_ARM=claude-only : standalone Claude Code CLI (`claude -p`), no Rho service
//   - BENCH_ARM=claude-rho  : Claude Code running inside @rho-workspace/rho@0.5.12
//
// Both arms run inside the exact same container image, with identical project inputs
// (/input/project:ro), identical pinned model (westlakehpc/deepseek-v4.1-flash[1m]),
// identical wall-time cap, identical prompt, and identical transcript instrumentation.

import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ARM = process.env.BENCH_ARM ?? 'claude-only';
const CAPSULE = process.env.BENCH_CAPSULE ?? 'bix-18';
const RUN_ID = process.env.BENCH_RUN_ID ?? '1';
const MODEL = process.env.BENCH_MODEL ?? 'westlakehpc/deepseek-v4.1-flash[1m]';
const MINUTES = Number(process.env.BENCH_MINUTES ?? '12');
const PROMPT = process.env.BENCH_PROMPT ??
  'Read questions.md in this project folder and inspect all data files. ' +
  'Answer every question carefully, save your analysis script(s) in this project folder, ' +
  'and write the final answers to answers.json in this project folder as a JSON object keyed by question id ' +
  '(as specified in questions.md). Verify that answers.json is valid JSON containing every question id before finishing.';

const GATEWAY_URL = process.env.BENCH_ANTHROPIC_BASE_URL ?? '';
const GATEWAY_TOKEN = process.env.BENCH_ANTHROPIC_AUTH_TOKEN ?? '';
const MODEL_CAPS = process.env.BENCH_CLAUDE_MODEL_CAPABILITIES ?? '';

const INPUT_PROJECT = '/input/project';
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
  let assistantMessages = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheCreationTokens = 0;
  let lastAssistantText = '';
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
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          lastAssistantText = block.text.trim();
        } else if (block?.type === 'tool_use' && !seenToolIds.has(block.id)) {
          seenToolIds.add(block.id);
          toolCallsTotal++;
          const name = String(block.name ?? 'unknown');
          toolBreakdown[name] = (toolBreakdown[name] ?? 0) + 1;
          const input = block.input ?? {};
          const inputJson = JSON.stringify(input);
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
    lastAssistantText: redactText(lastAssistantText),
    tokenUsage: {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheCreationTokens
    }
  };
}

async function createClaudeWrapper(wrapperPath) {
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
}

async function runClaudeOnly(projectDir, homeDir, wrapperPath, mplDir, result) {
  const allowedTools = ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'Bash'];
  await fs.writeFile(
    path.join(homeDir, '.claude', 'settings.json'),
    JSON.stringify({
      model: 'sonnet[1m]',
      permissions: { defaultMode: 'dontAsk', allow: allowedTools }
    }, null, 2) + '\n',
    { mode: 0o600 }
  );

  const env = {
    PATH: process.env.PATH,
    HOME: homeDir,
    TMPDIR: '/tmp',
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    MPLCONFIGDIR: mplDir,
    BENCH_ANTHROPIC_BASE_URL: GATEWAY_URL,
    BENCH_ANTHROPIC_AUTH_TOKEN: GATEWAY_TOKEN,
    ...(MODEL_CAPS ? { BENCH_CLAUDE_MODEL_CAPABILITIES: MODEL_CAPS } : {})
  };

  const logHandle = await fs.open(path.join(OUT_DIR, 'claude-cli.log'), 'w');
  const startedMs = Date.now();
  let timedOut = false;
  let finalResultText = '';

  const child = spawn(
    wrapperPath,
    [
      '-p', PROMPT,
      '--output-format', 'stream-json',
      '--verbose',
      '--permission-mode', 'dontAsk',
      '--allowedTools', ...allowedTools
    ],
    { cwd: projectDir, env, stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let lineBuf = '';
  child.stdout.on('data', chunk => {
    const text = chunk.toString('utf8');
    logHandle.write(redactText(text)).catch(() => {});
    lineBuf += text;
    let idx;
    while ((idx = lineBuf.indexOf('\n')) >= 0) {
      const line = lineBuf.slice(0, idx).trim();
      lineBuf = lineBuf.slice(idx + 1);
      if (!line) continue;
      try {
        const evt = JSON.parse(line);
        if (evt.type === 'result' && typeof evt.result === 'string') {
          finalResultText = evt.result;
        }
      } catch {}
    }
  });
  child.stderr.on('data', chunk => {
    logHandle.write(redactText(chunk.toString('utf8'))).catch(() => {});
  });

  const timer = setTimeout(() => {
    timedOut = true;
    result.limitsHit.push(`wall_time_${MINUTES}m`);
    child.kill('SIGTERM');
    setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 3000);
  }, MINUTES * 60000);

  const exitCode = await new Promise(resolve => {
    child.on('exit', code => resolve(code ?? 1));
    child.on('error', err => {
      result.error = redactText(String(err?.message ?? err));
      resolve(1);
    });
  });
  clearTimeout(timer);
  await logHandle.close().catch(() => {});

  result.seconds = Math.round((Date.now() - startedMs) / 1000);
  if (timedOut) {
    result.rawState = 'timed_out';
    result.endpointStatus = 'partial';
  } else if (exitCode === 0) {
    result.rawState = 'completed';
    result.endpointStatus = 'completed';
  } else {
    result.rawState = `exit_${exitCode}`;
    result.endpointStatus = 'failed';
  }
  result.answer = redactText(finalResultText);
}

async function runClaudeRho(projectsRoot, projectDir, stateDir, homeDir, wrapperPath, mplDir, result) {
  const allowedTools = [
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

  try {
    for (let i = 0; i < 300 && !readyInfo; i++) {
      if (service.exitCode !== null) throw new Error(`Rho exited early with code ${service.exitCode}`);
      await new Promise(r => setTimeout(r, 100));
    }
    if (!readyInfo) throw new Error('Timed out waiting for Rho readiness line');

    const conn = JSON.parse(await fs.readFile(readyInfo.connectionFile, 'utf8'));
    const operatorCall = (method, body = {}) => rpcCall(conn.url, method, body, conn.token);
    const personCall = (method, body = {}) => rpcCall(readyInfo.url, method, body, null);

    const openedProject = await operatorCall('project.open', { path: path.basename(projectDir) });
    const projectId = openedProject.id;

    const startedMs = Date.now();
    const changeId = `ab-${CAPSULE}-rho-r${RUN_ID}-${startedMs}`;
    const started = await personCall('conversation.start', {
      projectId,
      changeId,
      text: PROMPT
    });
    const conversationId = started.conversation.conversationId;
    result.conversationId = conversationId;

    let lastRead = null;
    for (;;) {
      await new Promise(r => setTimeout(r, 3000));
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
      if (Date.now() - startedMs > MINUTES * 60000) {
        result.rawState = 'timed_out';
        result.endpointStatus = 'partial';
        result.limitsHit.push(`wall_time_${MINUTES}m`);
        await personCall('conversation.stop', {
          projectId,
          conversationId,
          turnId: turn?.id
        }).catch(() => {});
        lastRead = await personCall('conversation.read', { projectId, conversationId }).catch(() => lastRead);
        break;
      }
    }

    result.seconds = Math.round((Date.now() - startedMs) / 1000);
    if (lastRead) {
      await fs.writeFile(path.join(OUT_DIR, 'conversation.json'), JSON.stringify(redactObject(lastRead), null, 2) + '\n', 'utf8');
      const turn = lastRead.turns?.at(-1);
      const texts = (turn?.steps ?? []).filter(s => s.kind === 'text').map(s => s.text ?? '').join('\n').trim();
      result.answer = redactText(texts);
    }

    const resources = await operatorCall('resource.list', { projectId }).catch(e => ({ error: String(e?.message ?? e) }));
    await fs.writeFile(path.join(OUT_DIR, 'resources.json'), JSON.stringify(redactObject(resources), null, 2) + '\n', 'utf8');
  } finally {
    if (service.exitCode === null) {
      service.kill('SIGTERM');
      await new Promise(r => setTimeout(r, 2000));
      if (service.exitCode === null) service.kill('SIGKILL');
    }
    await serviceLogHandle.close().catch(() => {});
  }
}

async function main() {
  if (!['claude-only', 'claude-rho'].includes(ARM)) {
    throw new Error(`Unsupported BENCH_ARM "${ARM}". Choose claude-only or claude-rho.`);
  }

  const startedAt = new Date().toISOString();
  await fs.rm(WORK_DIR, { recursive: true, force: true });
  const homeDir = path.join(WORK_DIR, 'home');
  const projectsRoot = path.join(WORK_DIR, 'projects');
  const projectDir = path.join(projectsRoot, CAPSULE);
  const stateDir = path.join(WORK_DIR, 'state');
  const mplDir = path.join(WORK_DIR, 'mpl');
  const wrapperPath = path.join(WORK_DIR, 'claude-wrapper');

  await fs.mkdir(path.join(homeDir, '.claude'), { recursive: true, mode: 0o700 });
  await fs.mkdir(projectDir, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });
  await fs.mkdir(mplDir, { recursive: true });

  await copyTree(INPUT_PROJECT, projectDir, new Set(['.git']));
  await createClaudeWrapper(wrapperPath);

  const result = {
    benchmark: 'bixbench',
    capsule: CAPSULE,
    arm: ARM,
    runId: Number(RUN_ID) || RUN_ID,
    startedAt,
    endedAt: null,
    endpointStatus: 'unknown',
    rawState: 'not_started',
    seconds: null,
    modelConfigured: MODEL,
    modelsObservedInTranscript: [],
    runtimeVersions: {
      rho: ARM === 'claude-rho' ? cmdVersion('rho') : null,
      claude: cmdVersion('claude'),
      node: process.version,
      rscript: cmdVersion('Rscript'),
      python3: cmdVersion('python3')
    },
    limitsHit: [],
    conversationId: null,
    answer: '',
    error: null
  };

  try {
    if (ARM === 'claude-only') {
      await runClaudeOnly(projectDir, homeDir, wrapperPath, mplDir, result);
    } else {
      await runClaudeRho(projectsRoot, projectDir, stateDir, homeDir, wrapperPath, mplDir, result);
    }
  } catch (error) {
    result.error = redactText(String(error?.message ?? error));
    if (result.endpointStatus === 'unknown') result.endpointStatus = 'failed';
  } finally {
    await copyTree(
      projectDir,
      path.join(OUT_DIR, 'project'),
      new Set(['.venv', 'node_modules', '.git']),
      dst => dst.includes(`${path.sep}.rho${path.sep}`) && /\.(json|jsonl|log|txt|md)$/i.test(dst)
    ).catch(() => {});

    const metrics = await parseTranscriptMetrics(homeDir).catch(e => ({ error: String(e?.message ?? e) }));
    if (!result.answer && metrics.lastAssistantText) {
      result.answer = metrics.lastAssistantText;
    }
    delete metrics.lastAssistantText;
    result.processMetrics = metrics;
    result.modelsObservedInTranscript = metrics.modelsObserved ?? [];
    result.endedAt = new Date().toISOString();

    await fs.writeFile(path.join(OUT_DIR, 'result.json'), JSON.stringify(redactObject(result), null, 2) + '\n', 'utf8');
    process.stdout.write(JSON.stringify({
      capsule: result.capsule,
      arm: result.arm,
      runId: result.runId,
      endpointStatus: result.endpointStatus,
      seconds: result.seconds,
      toolCallsTotal: result.processMetrics?.toolCallsTotal ?? null,
      modelsObservedInTranscript: result.modelsObservedInTranscript,
      error: result.error
    }) + '\n');
  }
}

main().catch(err => {
  process.stderr.write(redactText(String(err?.stack ?? err)) + '\n');
  process.exit(1);
});
