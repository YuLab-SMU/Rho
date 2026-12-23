#!/usr/bin/env node
// Runs the platform-sensitive subset of test/*.test.mjs on macOS and Windows CI runners
// (native Core/R/Python execution, process/lock lifecycle, OS service/permission checks,
// path/drive/symlink normalization, PTY/shell integration, and native SQLite WAL handles).
// Linux CI runs the entire test/*.test.mjs suite, including pure-JS contract, fold, and
// headless-Chrome UI/capture checks whose behavior is platform-neutral.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const testDir = path.join(root, 'test');

// Explicit baseline of OS-, filesystem-, native-addon-, and runtime-sensitive suites.
const baseline = new Set([
  'acp-conversations.test.mjs',
  'agent-connect.test.mjs',
  'agent-observation.test.mjs',
  'agent-settings.test.mjs',
  'artifact-commit.test.mjs',
  'cancel-authority.test.mjs',
  'continuity.test.mjs',
  'dev.test.mjs',
  'doctor.test.mjs',
  'extensions.test.mjs',
  'feedback-delivery.test.mjs',
  'figures.test.mjs',
  'file-describer.test.mjs',
  'foundation.test.mjs',
  'launcher-background.test.mjs',
  'launcher-stop.test.mjs',
  'mcp.test.mjs',
  'native-collaboration.test.mjs',
  'native-tools.test.mjs',
  'notebook.test.mjs',
  'open-folder.test.mjs',
  'plugins.test.mjs',
  'project-entries.test.mjs',
  'project-remove.test.mjs',
  'project-runs.test.mjs',
  'reconcile.test.mjs',
  'retained-operations.test.mjs',
  'run-export.test.mjs',
  'service.test.mjs',
  'session-continuity.test.mjs',
  'terminal-work.test.mjs',
  'terminal.test.mjs',
  'unknown-outcome.test.mjs',
  'windows-locale.test.mjs',
  'work-graph-v2.test.mjs',
  'work-graph.test.mjs',
  'workbuddy-connector.test.mjs',
  'record-store.test.mjs',
  'storage-preview.test.mjs',
  'storage-production.test.mjs',
  'storage-service.test.mjs',
  'workspace.test.mjs',
]);

// conversations also exercises the Windows CLI launcher and interrupted replies.
// Its one browser case checks for a local Chrome installation separately.
if (process.platform === 'win32') baseline.add('conversations.test.mjs');

// Headless-Chrome and pure contract/UI suites that run on Linux CI only, even if they
// mention platform strings in fixtures.
const linuxOnly = new Set([
  'agent-surface-parity.test.mjs',
  'answer-readability.test.mjs',
  'browser.test.mjs',
  'capture-columns.test.mjs',
  'capture.test.mjs',
  'editor-autocomplete.test.mjs',
  'episode5-ssh-bundle-barrier.test.mjs',
  'ime-matrix.test.mjs',
  'lifecycle-continuity-matrix.test.mjs',
  'multi-window-studio.test.mjs',
  'screen-check-skill.test.mjs',
  'screen-check.test.mjs',
  'visual-lens.test.mjs',
]);

const browserSuiteMarker = /\blaunchCaptureBrowser\b|\bplaywright(?:-core)?\b/;
const platformMarker = /process\.platform|['"]win32['"]|['"]darwin['"]|\bicacls\b|cmd\.exe|\blaunchctl\b|\bschtasks\b|C\.UTF-8|Git Bash|RHO_CORE_BINARY|await runtime\(\)/;

const entries = (await fs.readdir(testDir)).filter(name => name.endsWith('.test.mjs')).sort();
const selected = [];
for (const name of entries) {
  if (linuxOnly.has(name)) continue;
  if (baseline.has(name)) {
    selected.push(path.join('test', name));
    continue;
  }
  const source = await fs.readFile(path.join(testDir, name), 'utf8');
  // Never leak headless-Chrome UI suites onto Windows/macOS just because a fixture checks process.platform.
  if (browserSuiteMarker.test(source)) continue;
  if (platformMarker.test(source)) selected.push(path.join('test', name));
}

if (process.argv.includes('--list')) {
  process.stdout.write(JSON.stringify({ total: entries.length, selected: selected.length, files: selected }, null, 2) + '\n');
  process.exit(0);
}

process.stdout.write(`Running ${selected.length}/${entries.length} platform-sensitive test files on ${process.platform}-${process.arch}...\n`);
const child = spawn(process.execPath, ['--test', ...selected], { cwd: root, stdio: 'inherit', env: process.env });
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
