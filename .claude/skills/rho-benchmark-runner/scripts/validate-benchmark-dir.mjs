#!/usr/bin/env node
// Validate a completed benchmark evidence directory for:
// 1. All 8 required M5 evidence parts (snapshot, manifest, logs, fault, outputs, domain-check, review, unresolved)
// 2. Model pinning verification (observed transcript models match configured pinned model)
// 3. Hygiene: zero leaked tokens, credentials, private URLs, or host absolute home paths

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const target = process.argv[2];
if (!target) {
  console.error('Usage: node validate-benchmark-dir.mjs <benchmark-output-dir>');
  process.exit(2);
}

const root = path.resolve(target);
const errors = [];
const warnings = [];
const hostHome = os.homedir();

async function exists(p) {
  return fs.stat(p).then(() => true, () => false);
}

async function scanTextFiles(dir) {
  const files = [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files.push(...await scanTextFiles(p));
    else if (e.isFile() && /\.(json|jsonl|md|log|txt|r|py|csv)$/i.test(e.name)) files.push(p);
  }
  return files;
}

const requiredTop = ['task-snapshot', 'condition-manifest.json', 'summary.md', 'summary.json', 'unresolved.md'];
for (const rel of requiredTop) {
  if (!await exists(path.join(root, rel))) errors.push(`missing top-level evidence: ${rel}`);
}

let manifest = null;
if (await exists(path.join(root, 'condition-manifest.json'))) {
  manifest = JSON.parse(await fs.readFile(path.join(root, 'condition-manifest.json'), 'utf8'));
  const conditions = manifest.conditions ?? [];
  const runsPerCondition = Number(manifest.runsPerCondition ?? 0);
  const pinnedModel = manifest.pinnedModel;

  for (const cond of conditions) {
    for (let i = 1; i <= runsPerCondition; i++) {
      const runRel = `${cond}/run-${i}`;
      const runDir = path.join(root, runRel);
      for (const f of ['service.log', 'fault-injection.json', 'result.json', 'domain-check.json', 'review.template.json', 'project']) {
        if (!await exists(path.join(runDir, f))) errors.push(`${runRel}: missing ${f}`);
      }
      const resPath = path.join(runDir, 'result.json');
      if (await exists(resPath)) {
        const res = JSON.parse(await fs.readFile(resPath, 'utf8'));
        const observed = res.modelsObservedInTranscript ?? [];
        if (!observed.length) {
          warnings.push(`${runRel}: no model string recorded in transcript`);
        } else if (pinnedModel) {
          const basePinned = pinnedModel.replace(/\[[^\]]+\]$/, '');
          const mismatched = observed.filter(m => m !== pinnedModel && m !== basePinned && !m.startsWith(basePinned));
          if (mismatched.length) {
            errors.push(`${runRel}: model pinning mismatch — configured "${pinnedModel}", observed [${observed.join(', ')}]`);
          }
        }
      }
    }
  }
}

// Secret & host-path leak check
const tokenFromEnv = process.env.BENCH_ANTHROPIC_AUTH_TOKEN || '';
let tokenFromSettings = '';
let urlFromSettings = '';
try {
  const s = JSON.parse(await fs.readFile(path.join(hostHome, '.claude', 'settings.json'), 'utf8'));
  tokenFromSettings = s.env?.ANTHROPIC_AUTH_TOKEN || '';
  urlFromSettings = s.env?.ANTHROPIC_BASE_URL || '';
} catch {}

const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const forbiddenChecks = [
  ...[tokenFromEnv, tokenFromSettings].filter(s => s && s.length >= 6).map(s => ({ label: 'gateway credential', re: new RegExp(escapeRegex(s)) })),
  ...(urlFromSettings && urlFromSettings.length >= 8 ? [{ label: 'gateway URL', re: new RegExp(escapeRegex(urlFromSettings.replace(/\/$/, '')) + '(?![0-9])') }] : []),
  ...(hostHome && hostHome.length >= 6 ? [{ label: 'host home absolute path', re: new RegExp(escapeRegex(hostHome)) }] : [])
];
const textFiles = await scanTextFiles(root);
for (const file of textFiles) {
  const content = await fs.readFile(file, 'utf8').catch(() => '');
  const rel = path.relative(root, file);
  for (const check of forbiddenChecks) {
    if (check.re.test(content)) {
      errors.push(`leak detected in ${rel}: contains ${check.label}`);
    }
  }
  if (/Bearer\s+[A-Za-z0-9._-]{16,}/.test(content)) {
    errors.push(`leak detected in ${rel}: contains raw Bearer token`);
  }
  if (/host\.docker\.internal:\d+/.test(content)) {
    errors.push(`leak detected in ${rel}: contains unredacted container gateway host:port`);
  }
}

const report = {
  directory: path.basename(root),
  passed: errors.length === 0,
  filesScanned: textFiles.length,
  errors,
  warnings
};
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
if (!report.passed) process.exit(1);
