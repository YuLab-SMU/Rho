import { availableParallelism, tmpdir } from 'node:os';
// Keep test evidence with the builds that produced it. Local verification runs
// both complete suites. CI labels the selected plugin subset separately.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const plugins = path.resolve(root, '../Rho-plugins');

export function summarize(tap, exitCode) {
  const count = key => {
    const match = tap.match(new RegExp('^# ' + key + ' ([0-9]+)$', 'm'));
    return match ? Number(match[1]) : null;
  };
  const tests = count('tests'), passing = count('pass'), failed = count('fail');
  const skipped = count('skipped'), cancelled = count('cancelled'), todo = count('todo');
  const complete = [tests, passing, failed, skipped, cancelled, todo].every(Number.isSafeInteger)
    && tests > 0 && passing + failed + skipped + cancelled + todo === tests;
  const passed = exitCode === 0 && complete && passing > 0 && !failed && !cancelled && !todo;
  return { exitCode, tests, passing, failed, skipped, cancelled, todo, passed };
}

function source(cwd) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  return { commit: git('rev-parse', 'HEAD'), dirty: !!git('status', '--porcelain') };
}

async function check(cwd, args) {
  // Browser, R, live shells and compute threads share the same host. Bound
  // competing suites without lengthening any assertion or skipping tests.
  args = ['--test-concurrency=' + Math.max(1, Math.min(4, availableParallelism() - 1)), ...args];
  const scratch = await fs.mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'rv-'));
  try {
    const env = { ...process.env, TMPDIR: scratch, TEMP: scratch, TMP: scratch };
    const child = spawn(process.execPath, ['--test', '--test-reporter=tap', ...args], { cwd, env, stdio: ['ignore', 'pipe', 'inherit'] });
    let tail = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { process.stdout.write(chunk); tail = (tail + chunk).slice(-8192); });
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    return { command: 'node --test --test-reporter=tap ' + args.join(' '), checkedAt: new Date().toISOString(), ...summarize(tail, code) };
  } finally {
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function verify() {
  const ci = process.argv.includes('--ci');
  const ledger = {
    schemaVersion: 2, rho: source(root), plugins: source(plugins), node: process.version,
    platform: process.platform, arch: process.arch, checks: {},
  };
  const file = path.join(root, 'work', 'verification', ledger.rho.commit, 'verification-ledger.json');
  await fs.mkdir(path.dirname(file), { recursive: true });
  // Inform review without turning size changes into behavioral test results.
  try {
    const { report } = await import('./engineering.mjs');
    const trends = { rho: ledger.rho, plugins: ledger.plugins, ...report() };
    await fs.writeFile(path.join(path.dirname(file), 'engineering.json'), JSON.stringify(trends, null, 2) + '\n');
  } catch (error) {
    console.warn('Engineering trends unavailable', error.message);
  }
  const subset = ['console', 'agent-describe', 'request-durability', 'verified-artifacts', 'kernel-frames', 'kernel-output-store', 'record-index', 'remote-reattach'];
  for (const [id, cwd, args] of [
    ['rho-tests', root, ['test/*.test.mjs']],
    ci ? ['plugin-subset', plugins, ['--test-timeout=300000', ...subset.map(name => 'test/' + name + '.test.mjs')]]
       : ['plugin-tests', plugins, ['test/*.test.mjs']],
  ]) {
    const result = await check(cwd, args);
    ledger.checks[id] = result;
    await fs.writeFile(file + '.tmp', JSON.stringify(ledger, null, 2) + '\n');
    await fs.rename(file + '.tmp', file);
    if (!result.passed) process.exitCode = 1;
  }
  console.log('Wrote ' + path.relative(root, file));
}

if (path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await verify();
