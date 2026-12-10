#!/usr/bin/env node
// Build the pinned isolated benchmark container image with @rho-workspace/rho@0.5.12
// and @anthropic-ai/claude-code.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const containerDir = path.resolve(here, '..', 'container');

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};

const rhoVersion = option('rho-version', '0.5.12');
const claudeVersion = option('claude-version', '2.1.337');
const imageTag = option('tag', `rho-bench:${rhoVersion}`);
const noCache = args.includes('--no-cache');

const buildArgs = [
  'build',
  '--build-arg', `RHO_VERSION=${rhoVersion}`,
  '--build-arg', `CLAUDE_CODE_VERSION=${claudeVersion}`,
  '-t', imageTag,
  ...(noCache ? ['--no-cache'] : []),
  containerDir
];

console.error(`Building ${imageTag} (rho=${rhoVersion}, claude-code=${claudeVersion})...`);
const built = spawnSync('docker', buildArgs, { stdio: 'inherit' });
if (built.status !== 0) {
  process.exit(built.status ?? 1);
}

const inspect = spawnSync(
  'docker',
  ['image', 'inspect', imageTag, '--format', '{{.Id}} {{.Architecture}} {{.Created}}'],
  { encoding: 'utf8' }
);
if (inspect.status !== 0) {
  process.stderr.write(inspect.stderr || 'Failed to inspect built image\n');
  process.exit(1);
}

const [id, architecture, created] = inspect.stdout.trim().split(/\s+/);
process.stdout.write(JSON.stringify({
  image: imageTag,
  id,
  architecture,
  created,
  rhoVersion,
  claudeCodeVersion: claudeVersion
}, null, 2) + '\n');
