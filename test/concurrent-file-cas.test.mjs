import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  conditionalWriteProjectFile,
  readCoordinationEvents,
  sha256Bytes,
} from '../dist/graph/coordination-store.js';

const fileCliUrl = new URL('../dist/file-cli.js', import.meta.url).href;

async function makeTempProject(t, prefix = 'rho-file-cas-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const realDir = await fs.realpath(dir);
  t.after(() => fs.rm(realDir, { recursive: true, force: true }));
  return realDir;
}

function runCliChild(args, { cwd, stdin, env } = {}) {
  return new Promise((resolve, reject) => {
    const script =
      `import { runFileCli } from ${JSON.stringify(fileCliUrl)}; ` +
      `process.exitCode = await runFileCli(JSON.parse(process.env.RHO_FILE_CLI_ARGV));`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd,
      env: {
        ...process.env,
        RHO_CONVERSATION_ID: '',
        ...env,
        RHO_FILE_CLI_ARGV: JSON.stringify(args),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('error', reject);
    child.on('close', code => {
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    });
    if (stdin !== undefined) child.stdin.end(stdin);
    else child.stdin.end();
  });
}

test('1. create with expectedDigest none succeeds once; second none conflicts with reason exists and records receipt', async t => {
  const proj = await makeTempProject(t);

  const first = await conditionalWriteProjectFile(proj, {
    path: 'handoff.md',
    content: '# Initial Handoff\n',
    expectedDigest: 'none',
    principalId: 'cli:alice',
    agent: 'claude',
  });
  assert.equal(first.ok, true);
  assert.equal(first.status, 'written');
  assert.equal(first.previousDigest, null);
  assert.equal(first.digest, sha256Bytes('# Initial Handoff\n'));

  const second = await conditionalWriteProjectFile(proj, {
    path: 'handoff.md',
    content: '# Overwrite attempt\n',
    expectedDigest: 'none',
    principalId: 'cli:bob',
    agent: 'codex',
  });
  assert.equal(second.ok, false);
  assert.equal(second.status, 'conflict');
  assert.equal(second.reason, 'exists');
  assert.equal(second.actualDigest, first.digest);
  assert.equal(second.lastWriter, 'claude (cli:alice)');

  assert.equal(await fs.readFile(path.join(proj, 'handoff.md'), 'utf8'), '# Initial Handoff\n');

  const { events } = await readCoordinationEvents(proj);
  const forFile = events.filter(e => (e.kind === 'write-accepted' || e.kind === 'write-conflict') && e.path === 'handoff.md');
  assert.equal(forFile.length, 2);
  assert.equal(forFile[0].kind, 'write-accepted');
  assert.equal(forFile[1].kind, 'write-conflict');
  assert.equal(forFile[1].reason, 'exists');

  const statRes = await runCliChild(['stat', 'handoff.md', '--project', proj, '--json']);
  assert.equal(statRes.code, 0, statRes.stderr);
  const stat = JSON.parse(statRes.stdout);
  assert.equal(stat.exists, true);
  assert.equal(stat.digest, first.digest);
  assert.equal(stat.bytes, Buffer.byteLength('# Initial Handoff\n', 'utf8'));
  assert.equal(stat.writeCount, 1);
  assert.equal(stat.conflictCount, 1);
  assert.equal(stat.lastWriter, 'claude (cli:alice)');
});

test('2. Lamport 5-way race: 5 concurrent OS child processes racing on same expectedDigest yield exactly 1 winner and 4 stale_digest conflicts', async t => {
  const proj = await makeTempProject(t);
  const seed = await conditionalWriteProjectFile(proj, {
    path: 'handoff.md',
    content: '# Shared Handoff\n',
    expectedDigest: 'none',
    principalId: 'cli:seed',
  });
  assert.equal(seed.ok, true);
  const baseDigest = seed.digest;

  const runs = await Promise.all(
    [0, 1, 2, 3, 4].map(async i => {
      const proc = await runCliChild([
        'write',
        'handoff.md',
        '--expect-digest',
        baseDigest,
        '--mode',
        'append',
        '--content',
        `worker-entry-${i}`,
        '--as',
        `worker-${i}`,
        '--agent',
        `agent-${i}`,
        '--session-id',
        `sess-${i}`,
        '--project',
        proj,
        '--json',
      ]);
      return { i, code: proc.code, stderr: proc.stderr, json: JSON.parse(proc.stdout) };
    }),
  );

  const winners = runs.filter(r => r.code === 0);
  const conflicts = runs.filter(r => r.code === 3);
  assert.equal(winners.length, 1, `expected exactly 1 winner, got ${winners.length}`);
  assert.equal(conflicts.length, 4, `expected exactly 4 conflicts, got ${conflicts.length}`);

  const winner = winners[0];
  assert.equal(winner.json.ok, true);
  assert.equal(winner.json.status, 'written');

  const expectedText = `# Shared Handoff\nworker-entry-${winner.i}`;
  const diskText = await fs.readFile(path.join(proj, 'handoff.md'), 'utf8');
  assert.equal(diskText, expectedText);
  assert.equal(sha256Bytes(diskText), winner.json.digest);

  for (const loser of conflicts) {
    assert.equal(loser.json.ok, false);
    assert.equal(loser.json.status, 'conflict');
    assert.equal(loser.json.reason, 'stale_digest');
    assert.equal(loser.json.expectedDigest, baseDigest);
    assert.equal(loser.json.actualDigest, winner.json.digest);
    assert.equal(loser.json.lastWriter, `agent-${winner.i} (cli:worker-${winner.i})`);
  }

  // Verify events.jsonl integrity: zero torn lines, 1 seed + 1 race accept + 4 conflicts.
  const rawLog = await fs.readFile(path.join(proj, '.rho/coordination/events.jsonl'), 'utf8');
  const rawLines = rawLog.trim().split('\n');
  assert.equal(rawLines.length, 6);
  for (const line of rawLines) {
    assert.doesNotThrow(() => JSON.parse(line));
  }

  const { events } = await readCoordinationEvents(proj);
  const accepted = events.filter(e => e.kind === 'write-accepted' && e.path === 'handoff.md');
  const rejected = events.filter(e => e.kind === 'write-conflict' && e.path === 'handoff.md');
  assert.equal(accepted.length, 2);
  assert.equal(rejected.length, 4);
});

test('3. CAS retry loop: 5 concurrent writers re-read actualDigest and converge with all 5 lines intact and zero lost writes', async t => {
  const proj = await makeTempProject(t);
  const seed = await conditionalWriteProjectFile(proj, {
    path: 'handoff.md',
    content: '# Convergence Log\n',
    expectedDigest: 'none',
    principalId: 'cli:seed',
  });
  assert.equal(seed.ok, true);
  const baseDigest = seed.digest;

  async function runWriter(i) {
    let expectedDigest = baseDigest;
    let conflicts = 0;
    for (let attempt = 1; attempt <= 30; attempt++) {
      const res = await conditionalWriteProjectFile(proj, {
        path: 'handoff.md',
        mode: 'append',
        expectedDigest,
        content: `line-from-writer-${i}`,
        principalId: `cli:writer-${i}`,
        agent: `agent-${i}`,
        sessionId: `sess-${i}`,
      });
      if (res.ok) return { i, attempt, conflicts, res };
      assert.equal(res.status, 'conflict');
      assert.equal(res.reason, 'stale_digest');
      assert.ok(res.actualDigest, 'conflict response must include actualDigest for retry');
      conflicts++;
      expectedDigest = res.actualDigest;
    }
    throw new Error(`Writer ${i} did not converge within retry limit`);
  }

  const outcomes = await Promise.all([0, 1, 2, 3, 4].map(runWriter));
  assert.equal(outcomes.length, 5);
  const totalConflicts = outcomes.reduce((sum, o) => sum + o.conflicts, 0);
  assert.ok(totalConflicts >= 4, `expected at least 4 conflicts in 5-way race, saw ${totalConflicts}`);

  const lines = (await fs.readFile(path.join(proj, 'handoff.md'), 'utf8')).split('\n');
  assert.equal(lines[0], '# Convergence Log');
  const bodyLines = lines.slice(1);
  assert.equal(bodyLines.length, 5);
  assert.deepEqual([...bodyLines].sort(), [
    'line-from-writer-0',
    'line-from-writer-1',
    'line-from-writer-2',
    'line-from-writer-3',
    'line-from-writer-4',
  ]);

  const { events } = await readCoordinationEvents(proj);
  assert.equal(events.filter(e => e.kind === 'write-accepted' && e.path === 'handoff.md').length, 6);
  assert.equal(events.filter(e => e.kind === 'write-conflict' && e.path === 'handoff.md').length, totalConflicts);
});

test('4. changeId idempotency returns status idempotent and prevents double-append', async t => {
  const proj = await makeTempProject(t);
  const seed = await conditionalWriteProjectFile(proj, {
    path: 'log.md',
    content: 'header\n',
    expectedDigest: 'none',
    principalId: 'cli:seed',
  });
  assert.equal(seed.ok, true);

  const first = await conditionalWriteProjectFile(proj, {
    path: 'log.md',
    mode: 'append',
    expectedDigest: seed.digest,
    content: 'unique-entry',
    changeId: 'chg-append-001',
    principalId: 'cli:worker',
  });
  assert.equal(first.ok, true);
  assert.equal(first.status, 'written');

  const repeatApi = await conditionalWriteProjectFile(proj, {
    path: 'log.md',
    mode: 'append',
    expectedDigest: seed.digest,
    content: 'unique-entry',
    changeId: 'chg-append-001',
    principalId: 'cli:worker',
  });
  assert.equal(repeatApi.ok, true);
  assert.equal(repeatApi.status, 'idempotent');
  assert.equal(repeatApi.digest, first.digest);
  assert.equal(repeatApi.receiptId, first.receiptId);

  const repeatCli = await runCliChild([
    'write',
    'log.md',
    '--expect-digest',
    seed.digest,
    '--mode',
    'append',
    '--content',
    'unique-entry',
    '--change-id',
    'chg-append-001',
    '--project',
    proj,
    '--json',
  ]);
  assert.equal(repeatCli.code, 0, repeatCli.stderr);
  const cliJson = JSON.parse(repeatCli.stdout);
  assert.equal(cliJson.ok, true);
  assert.equal(cliJson.status, 'idempotent');
  assert.equal(cliJson.digest, first.digest);
  assert.equal(cliJson.receiptId, first.receiptId);

  assert.equal(await fs.readFile(path.join(proj, 'log.md'), 'utf8'), 'header\nunique-entry');
  const { events } = await readCoordinationEvents(proj);
  assert.equal(events.filter(e => e.kind === 'write-accepted' && e.path === 'log.md').length, 2);
});

test('5. dirty editor buffer blocks disk overwrite with unsaved_buffer conflict and records receipt', async t => {
  const proj = await makeTempProject(t);
  const seed = await conditionalWriteProjectFile(proj, {
    path: 'notes.md',
    content: 'original on disk\n',
    expectedDigest: 'none',
    principalId: 'cli:seed',
  });
  assert.equal(seed.ok, true);

  // (a) Direct API checkDirtyBuffer hook.
  const blocked = await conditionalWriteProjectFile(proj, {
    path: 'notes.md',
    content: 'external overwrite\n',
    expectedDigest: seed.digest,
    principalId: 'cli:agent',
    checkDirtyBuffer: async () => ({ dirty: true, holder: 'browser' }),
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 'conflict');
  assert.equal(blocked.reason, 'unsaved_buffer');
  assert.equal(blocked.lastWriter, 'browser');
  assert.equal(blocked.actualDigest, seed.digest);
  assert.equal(await fs.readFile(path.join(proj, 'notes.md'), 'utf8'), 'original on disk\n');

  // (b) Cold CLI check via persisted unsaved document buffer record (zero daemon).
  const docId = sha256Bytes('notes.md');
  const docsDir = path.join(proj, '.rho/plugins/documents');
  await fs.mkdir(docsDir, { recursive: true });
  await fs.writeFile(
    path.join(docsDir, `${docId}.json`),
    JSON.stringify({
      id: docId,
      path: 'notes.md',
      version: 2,
      content: 'unsaved browser draft\n',
      diskDigest: seed.digest,
      dirty: true,
      author: 'browser:local',
      acknowledgedAt: new Date().toISOString(),
      undo: [],
      revision: 1,
      receipts: [],
      retainedFromRevision: 2,
      history: [],
      historyRetainedFromVersion: 3,
    }),
    'utf8',
  );

  const statCli = await runCliChild(['stat', 'notes.md', '--project', proj, '--json']);
  assert.equal(statCli.code, 0, statCli.stderr);
  assert.equal(JSON.parse(statCli.stdout).dirtyBuffer, true);

  const writeCli = await runCliChild([
    'write',
    'notes.md',
    '--expect-digest',
    seed.digest,
    '--content',
    'cli overwrite\n',
    '--project',
    proj,
    '--json',
  ]);
  assert.equal(writeCli.code, 3);
  const cliConflict = JSON.parse(writeCli.stdout);
  assert.equal(cliConflict.ok, false);
  assert.equal(cliConflict.status, 'conflict');
  assert.equal(cliConflict.reason, 'unsaved_buffer');
  assert.equal(await fs.readFile(path.join(proj, 'notes.md'), 'utf8'), 'original on disk\n');

  const { events } = await readCoordinationEvents(proj);
  const unsavedConflicts = events.filter(
    e => e.kind === 'write-conflict' && e.path === 'notes.md' && e.reason === 'unsaved_buffer',
  );
  assert.equal(unsavedConflicts.length, 2);
});

test('6. symlink targets and path traversal (.rho, .git, ../) are rejected with scope error', async t => {
  const proj = await makeTempProject(t);
  const outside = await makeTempProject(t, 'rho-file-outside-');
  await fs.writeFile(path.join(outside, 'secret.txt'), 'outside secret\n', 'utf8');
  await fs.writeFile(path.join(proj, 'real.txt'), 'real file\n', 'utf8');
  await fs.symlink(path.join(proj, 'real.txt'), path.join(proj, 'link-inside.txt'));
  await fs.symlink(path.join(outside, 'secret.txt'), path.join(proj, 'link-outside.txt'));
  await fs.symlink(outside, path.join(proj, 'link-dir'));

  const badPaths = [
    '../escape.txt',
    '.rho/secret',
    '.git/HEAD',
    path.join(outside, 'secret.txt'),
    'link-inside.txt',
    'link-outside.txt',
    'link-dir/secret.txt',
  ];

  for (const badPath of badPaths) {
    await assert.rejects(
      () => conditionalWriteProjectFile(proj, { path: badPath, content: 'pwned', expectedDigest: 'any' }),
      err => err && err.kind === 'scope',
      `conditionalWriteProjectFile must reject ${badPath} with scope fault`,
    );

    const statRes = await runCliChild(['stat', badPath, '--project', proj]);
    assert.equal(statRes.code, 1, `rho file stat must reject ${badPath}`);

    const writeRes = await runCliChild([
      'write',
      badPath,
      '--expect-digest',
      'any',
      '--content',
      'pwned',
      '--project',
      proj,
    ]);
    assert.equal(writeRes.code, 1, `rho file write must reject ${badPath}`);
  }

  assert.equal(await fs.readFile(path.join(outside, 'secret.txt'), 'utf8'), 'outside secret\n');
  assert.equal(await fs.readFile(path.join(proj, 'real.txt'), 'utf8'), 'real file\n');
});

test('7. CLI supports --stdin, piped stdin, --from, rejects missing --expect-digest, and formats actionable human conflict output', async t => {
  const proj = await makeTempProject(t);
  const srcDir = await makeTempProject(t, 'rho-file-src-');
  const srcFile = path.join(srcDir, 'payload.txt');
  await fs.writeFile(srcFile, 'from-file-payload\n', 'utf8');

  const stdinRes = await runCliChild(
    ['write', 'stdin.txt', '--expect-digest', 'none', '--stdin', '--as', 'alice', '--project', proj, '--json'],
    { stdin: 'from-stdin\n' },
  );
  assert.equal(stdinRes.code, 0, stdinRes.stderr);
  assert.equal(await fs.readFile(path.join(proj, 'stdin.txt'), 'utf8'), 'from-stdin\n');

  const pipeRes = await runCliChild(
    ['write', 'pipe.txt', '--expect-digest', 'none', '--project', proj, '--json'],
    { stdin: 'from-pipe\n' },
  );
  assert.equal(pipeRes.code, 0, pipeRes.stderr);
  assert.equal(await fs.readFile(path.join(proj, 'pipe.txt'), 'utf8'), 'from-pipe\n');

  const fromRes = await runCliChild([
    'write',
    'copied.txt',
    '--expect-digest',
    'none',
    '--from',
    srcFile,
    '--project',
    proj,
    '--json',
  ]);
  assert.equal(fromRes.code, 0, fromRes.stderr);
  assert.equal(await fs.readFile(path.join(proj, 'copied.txt'), 'utf8'), 'from-file-payload\n');

  const missingFlag = await runCliChild(['write', 'oops.txt', '--content', 'hi', '--project', proj]);
  assert.equal(missingFlag.code, 1);

  const expectedActual = sha256Bytes('from-stdin\n');
  const humanConflict = await runCliChild([
    'write',
    'stdin.txt',
    '--expect-digest',
    '0'.repeat(64),
    '--content',
    'stale-update',
    '--project',
    proj,
  ]);
  assert.equal(humanConflict.code, 3);
  assert.match(humanConflict.stderr, new RegExp(expectedActual));
  assert.match(humanConflict.stderr, /cli:alice/);
});
