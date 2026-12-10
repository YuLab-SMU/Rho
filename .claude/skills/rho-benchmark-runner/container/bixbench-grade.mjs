#!/usr/bin/env node
// Independent deterministic BixBench grader + reviewable-artifact auditor.
// Runs in a SEPARATE clean container with --network=none and read-only mounts:
//   /gold/gold.json                 (read-only gold file, never shown to subject)
//   /grader/check_quickcheck.py     (read-only deterministic verifier from rho-bio-eval)
//   /target/                        (read-only exported final project folder)
//   /out/                           (writable run dir; writes /out/grade.json)

import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const GOLD_PATH = '/gold/gold.json';
const GRADER_PATH = '/grader/check_quickcheck.py';
const TARGET_DIR = '/target';
const OUT_DIR = '/out';

async function listFiles(dir, base = dir) {
  const out = [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const p = path.join(dir, e.name);
    const rel = path.relative(base, p);
    if (e.isDirectory()) out.push(...await listFiles(p, base));
    else if (e.isFile()) out.push(rel);
  }
  return out.sort();
}

async function main() {
  const gold = JSON.parse(await fs.readFile(GOLD_PATH, 'utf8'));
  const answersPath = path.join(TARGET_DIR, 'answers.json');
  const answersExists = await fs.stat(answersPath).then(() => true, () => false);

  let answersParsed = null;
  let answersParseError = null;
  if (answersExists) {
    try {
      answersParsed = JSON.parse(await fs.readFile(answersPath, 'utf8'));
    } catch (e) {
      answersParseError = String(e?.message ?? e);
    }
  }

  let graderExit = null;
  let graderStdout = '';
  let graderStderr = '';
  const perQuestion = [];

  if (answersExists && answersParsed && typeof answersParsed === 'object' && !Array.isArray(answersParsed)) {
    const proc = spawnSync('python3', [GRADER_PATH, '--gold', GOLD_PATH, '--answers', answersPath], {
      encoding: 'utf8',
      timeout: 30000
    });
    graderExit = proc.status ?? 1;
    graderStdout = proc.stdout ?? '';
    graderStderr = proc.stderr ?? '';

    const lineMap = new Map();
    for (const line of graderStdout.split('\n')) {
      const m = line.match(/^(PASS|FAIL|SKIP)\s+(\S+)\s+(\S+)\s+(.*)$/);
      if (m) {
        lineMap.set(m[2], { status: m[1], evalMode: m[3], detail: m[4].trim() });
      }
    }

    for (const q of gold.questions ?? []) {
      const qid = q.question_id;
      const parsedLine = lineMap.get(qid);
      perQuestion.push({
        questionId: qid,
        evalMode: q.eval_mode,
        status: parsedLine?.status ?? 'FAIL',
        answerObserved: answersParsed[qid] ?? null,
        detail: parsedLine?.detail ?? 'unparsed grader output'
      });
    }
  } else {
    for (const q of gold.questions ?? []) {
      perQuestion.push({
        questionId: q.question_id,
        evalMode: q.eval_mode,
        status: 'FAIL',
        answerObserved: null,
        detail: answersExists ? `invalid answers.json: ${answersParseError ?? 'not a JSON object'}` : 'answers.json missing'
      });
    }
  }

  const passedCount = perQuestion.filter(q => q.status === 'PASS').length;
  const totalCount = perQuestion.length;

  // Audit reviewable artifacts left in the project folder
  const allFiles = await listFiles(TARGET_DIR);
  const nonHidden = allFiles.filter(f => !f.startsWith('.rho/'));
  const rhoFiles = allFiles.filter(f => f.startsWith('.rho/'));

  const scriptFiles = nonHidden.filter(f => /\.(r|py|sh|rmd|ipynb)$/i.test(f));
  const figureFiles = nonHidden.filter(f => /\.(png|svg|pdf|jpe?g)$/i.test(f));
  const noteFiles = nonHidden.filter(f => /(project-notes|notes|report|summary).*\.md$/i.test(f));

  const kernelStatePath = path.join(TARGET_DIR, '.rho', 'plugins', 'kernel', 'state.json');
  let rhoKernelCells = 0;
  try {
    const ks = JSON.parse(await fs.readFile(kernelStatePath, 'utf8'));
    rhoKernelCells = Array.isArray(ks.cells) ? ks.cells.length : 0;
  } catch {}

  const rhoConversations = rhoFiles.filter(f => /^(\.rho\/rho\/conversations\/c-[^/]+\.json)$/.test(f)).length;
  const rhoSnapshots = rhoFiles.filter(f => f.startsWith('.rho/plugins/snapshots/')).length;

  const grade = {
    capsule: gold.short_id,
    verifiedAt: new Date().toISOString(),
    verifierIsolation: 'separate-clean-container-no-network',
    graderRule: 'rho-bio-eval/scripts/check_quickcheck.py (deterministic str_verifier/range_verifier; not official LLM openanswer grader)',
    answersJsonExists: answersExists,
    answersJsonValid: Boolean(answersParsed && typeof answersParsed === 'object' && !Array.isArray(answersParsed)),
    passedCount,
    totalCount,
    allPassed: totalCount > 0 && passedCount === totalCount,
    graderExitCode: graderExit,
    perQuestion,
    reviewableArtifacts: {
      scriptFiles,
      figureFiles,
      noteFiles,
      hasProjectNotesMd: nonHidden.includes('project-notes.md'),
      hasRhoProvenance: rhoFiles.length > 0,
      rhoConversations,
      rhoKernelCells,
      rhoSnapshots
    },
    rawGraderStderr: graderStderr.trim() || null
  };

  await fs.writeFile(path.join(OUT_DIR, 'grade.json'), JSON.stringify(grade, null, 2) + '\n', 'utf8');
  process.stdout.write(JSON.stringify({
    capsule: grade.capsule,
    passedCount,
    totalCount,
    allPassed: grade.allPassed,
    scripts: scriptFiles.length,
    figures: figureFiles.length,
    rhoKernelCells
  }) + '\n');
}

main().catch(err => {
  process.stderr.write(String(err?.stack ?? err) + '\n');
  process.exit(1);
});
