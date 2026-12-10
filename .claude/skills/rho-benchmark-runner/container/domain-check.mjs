#!/usr/bin/env node
// Independent deterministic domain-check runner executed inside a SEPARATE
// clean container with --network=none and read-only project inputs.
// Mounts:
//   /task/                 (read-only task directory containing task.json & check script)
//   /target/               (read-only final project directory from the run)
//   /out/                  (writable run directory where domain-check.json is written)

import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const TASK_DIR = '/task';
const TARGET_DIR = '/target';
const OUT_DIR = '/out';
const SCRATCH_PROJECT = '/tmp/verify-project';

async function copyTree(src, dst) {
  await fs.mkdir(dst, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (['.venv', 'node_modules', '.git'].includes(entry.name)) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) await copyTree(from, to);
    else if (entry.isFile()) await fs.copyFile(from, to);
  }
}

async function main() {
  const task = JSON.parse(await fs.readFile(path.join(TASK_DIR, 'task.json'), 'utf8'));
  const checkCfg = task.domainCheck;
  if (!checkCfg?.script || !checkCfg?.runner) {
    throw new Error('task.json missing domainCheck.script or domainCheck.runner');
  }

  await fs.rm(SCRATCH_PROJECT, { recursive: true, force: true });
  await copyTree(TARGET_DIR, SCRATCH_PROJECT);

  const checkScript = path.join(TASK_DIR, checkCfg.script);
  const baselineCommon = path.join(TASK_DIR, 'snapshot', 'common');
  const outJson = path.join(OUT_DIR, 'domain-check.json');

  const proc = spawnSync(checkCfg.runner, [checkScript, SCRATCH_PROJECT, baselineCommon, outJson], {
    encoding: 'utf8',
    timeout: 120000
  });

  const wroteReport = await fs.stat(outJson).then(() => true, () => false);
  if (!wroteReport) {
    const fallback = {
      task: task.id,
      passed: false,
      error: `Domain check exited ${proc.status}: ${(proc.stderr || proc.stdout || 'no output').trim().slice(0, 1000)}`,
      checks: [],
      domainLimits: 'Domain check script failed before emitting a structured report.'
    };
    await fs.writeFile(outJson, JSON.stringify(fallback, null, 2) + '\n', 'utf8');
    process.stderr.write(fallback.error + '\n');
    process.exit(1);
  }

  const parsed = JSON.parse(await fs.readFile(outJson, 'utf8'));
  parsed.verifiedAt = new Date().toISOString();
  parsed.verifierIsolation = 'separate-clean-container-no-network';
  await fs.writeFile(outJson, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
  process.stdout.write(JSON.stringify({ task: parsed.task, passed: parsed.passed, checks: (parsed.checks ?? []).length }) + '\n');
}

main().catch(err => {
  process.stderr.write(String(err?.stack ?? err) + '\n');
  process.exit(1);
});
