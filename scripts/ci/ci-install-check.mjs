// The installed check CI runs on each platform. The candidate tarball is checked against the
// SHA256SUMS and composition packed beside it, installed with an empty npm cache outside
// every checkout, and started from its own launcher, which must select the matching Core and copy
// in the project Rho ships. The packaged recovery and ordinary-project acceptances then run from
// the installation. Only the platform distribution fetches Core from the public registry.
//   node scripts/ci/ci-install-check.mjs CANDIDATE_DIRECTORY ORDINARY_PROJECT [REPORT_FILE]
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { registryTarball } from './platform-candidates.mjs';
const [candidate, ordinary, reportFile] = process.argv.slice(2).map(p => p && path.resolve(p));
assert.ok(candidate && ordinary, 'Select the candidate directory and the ordinary project directory.');
const windows = process.platform === 'win32';
// On Windows npm and the launcher are .cmd shims; npm's CLI runs under this node instead.
const npmCli = /npm-cli\.js$/.test(process.env.npm_execpath ?? '') ? process.env.npm_execpath : windows ? path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : null;
const env = { ...process.env }; delete env.RHO_CORE_BINARY; delete env.RHO_PACKAGE_ROOT;
const report = { schemaVersion: 1, passed: false, platform: process.platform + '-' + process.arch, node: process.version, checks: [] };
const check = (name, facts = {}) => { report.checks.push({ name, ...facts }); process.stdout.write(JSON.stringify({ passed: name, ...facts }) + '\n'); };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function run(command, args, options = {}) {
  if (command === 'npm' && npmCli) [command, args] = [process.execPath, [npmCli, ...args]];
  const p = spawnSync(command, args, { env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 900000, ...options });
  assert.equal(p.status, 0, [command, ...args].join(' ') + ' failed (' + (p.error?.message ?? p.status) + '): ' + (p.stderr ?? '').slice(-3000) + (p.stdout ?? '').slice(-3000));
  return p.stdout;
}
const passedLines = output => output.split('\n').filter(line => line.startsWith('{"passed"')).length;
// A Unix Host's socket lies under its project, within the system's socket path limit (104 bytes on
// macOS), which macOS's own temporary folder alone nearly fills. Windows Hosts use named pipes. On a
// Windows runner the system temporary folder is on C:, where npm took 30 ms per file against 4 ms in
// the runner's own on D: (Defender's real-time scanning is off on both), so the runner's is used.
const root = await fs.mkdtemp(path.join(await fs.realpath(windows ? process.env.RUNNER_TEMP ?? os.tmpdir() : '/tmp'), 'rho ci 中文 '));
let launcher;
try {
  const sums = (await fs.readFile(path.join(candidate, 'SHA256SUMS'), 'utf8')).trim().split('\n');
  assert.equal(sums.length, 1, 'The candidate carries one tarball.');
  const [digest, filename] = sums[0].split(/\s+\*?/), tarball = path.join(candidate, filename);
  const composition = JSON.parse(await fs.readFile(path.join(candidate, 'composition.json'), 'utf8'));
  assert.equal(sha(await fs.readFile(tarball)), digest); assert.equal(composition.artifact.sha256, digest);
  report.artifact = { filename, sha256: digest, platforms: composition.platforms };
  check('Tarball matches SHA256SUMS and its composition', { filename, sha256: digest });

  const install = path.join(root, 'installation'), cache = path.join(root, 'empty npm cache');
  await fs.mkdir(install); await fs.mkdir(cache);
  let started = Date.now();
  const split = composition.distribution === 'npm-platform';
  const config = path.join(root, 'npmrc');
  await fs.writeFile(config, '@rho-workspace:registry=https://registry.npmjs.org/\n');
  const source = split ? ['--registry=https://registry.npmjs.org/', '--include=optional'] : ['--offline'];
  run('npm', ['install', '--prefix', install, '--userconfig', config, '--omit=dev', '--ignore-scripts', ...source, '--cache', cache, '--no-audit', '--no-fund', tarball], { cwd: root });
  const installed = { ms: Date.now() - started, files: composition.artifact.files };

  const pkg = path.join(install, 'node_modules/@rho-workspace/rho');
  const packed = JSON.parse(await fs.readFile(path.join(pkg, 'vendor/composition.json'), 'utf8'));
  assert.equal(packed.distribution, composition.distribution);
  assert.deepEqual(packed.core, composition.core);
  const core = packed.core.artifacts[report.platform];
  assert.ok(core, 'The package carries no Core for ' + report.platform);
  const app = JSON.parse(await fs.readFile(path.join(pkg, 'package.json'), 'utf8'));
  let coreFile;
  if (split) {
    const name = '@rho-workspace/core-' + report.platform;
    assert.equal(core.package, name);
    assert.equal(core.version, app.version);
    assert.equal(app.optionalDependencies[name], core.version);
    // npm can exit successfully while omitting an unavailable optional package.
    const names = (await fs.readdir(path.dirname(pkg))).sort();
    assert.ok(names.includes('core-' + report.platform),
      'npm omitted ' + name + '@' + core.version + '. Check the matching platform publication before retrying the install.');
    assert.deepEqual(names, ['core-' + report.platform, 'rho']);
    await assert.rejects(fs.stat(path.join(pkg, 'vendor/core')), { code: 'ENOENT' });
    const dir = path.join(install, 'node_modules', name);
    const meta = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
    assert.deepEqual([meta.name, meta.version, meta.os, meta.cpu, meta.rhoCoreCommit],
      [name, app.version, [process.platform], [process.arch], packed.core.commit]);
    const lock = JSON.parse(await fs.readFile(path.join(install, 'package-lock.json'), 'utf8'));
    const entry = lock.packages['node_modules/' + name];
    assert.equal(entry?.resolved, registryTarball(name, core.version));
    assert.equal(entry.integrity, core.integrity);
    // npm can read metadata for every optional dependency. Check the actual
    // registry archives in this installation's initially empty cache.
    const keys = run('npm', ['cache', 'ls', '--cache', cache, '--userconfig', config, '--offline'], { cwd: root });
    report.registryTarballs = [...new Set(keys.match(/https?:\/\/[^\s]+?\.tgz(?=\s|$)/g) ?? [])];
    assert.deepEqual(report.registryTarballs, [entry.resolved]);
    coreFile = path.join(dir, windows ? 'rho-core.exe' : 'rho-core');
    report.core = { name, version: core.version, resolved: entry.resolved, integrity: entry.integrity, sha256: core.sha256 };
  } else {
    coreFile = path.join(pkg, core.path);
  }
  assert.equal(sha(await fs.readFile(coreFile)), core.sha256);
  check(split ? 'Installed with registry Core and an empty npm cache' : 'Installed offline with an empty npm cache', installed);
  for (const name of ['preview', 'restore', 'rehearsal']) {
    await assert.rejects(fs.stat(path.join(pkg, 'dist/storage', name + '.js')), { code: 'ENOENT' });
  }
  const vendor = await fs.readdir(path.join(pkg, 'vendor'));
  assert.ok(!vendor.some(name => name.endsWith('.tgz')), 'Duplicate plugin archive in vendor');
  for (const item of packed.plugins.packages) {
    const plugin = path.join(pkg, 'node_modules', item.package);
    assert.equal((await fs.lstat(plugin)).isSymbolicLink(), false, item.package + ' is linked, not installed');
    assert.equal(app.dependencies[item.package], item.version);
    assert.equal(JSON.parse(await fs.readFile(path.join(plugin, 'package.json'), 'utf8')).version, item.version);
  }
  check('This platform\'s Core and every plugin are installed', { core: core.package ?? core.path, plugins: packed.plugins.packages.length });

  const bin = path.join(install, 'node_modules/.bin', windows ? 'rho.cmd' : 'rho');
  const usage = windows ? run('"' + bin + '" --help', [], { cwd: root, shell: true }) : run(bin, ['--help'], { cwd: root });
  assert.match(usage, /--root PROJECTS_DIRECTORY/);
  check('The launcher shim prints its usage');

  // Started as the shim starts it on Windows, so the process ended below is Rho itself.
  const projects = path.join(root, 'projects'), state = path.join(root, 'state');
  await fs.mkdir(projects);
  started = Date.now();
  launcher = spawn(windows ? process.execPath : bin, [...(windows ? [path.join(pkg, 'dist/cli.js')] : []), '--root', projects, '--state-dir', state], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  launcher.stdout.on('data', b => { stdout += b; }); launcher.stderr.on('data', b => { stderr = (stderr + b).slice(-4000); });
  const exited = new Promise(resolve => launcher.once('exit', (code, signal) => resolve({ code, signal })));
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The launcher did not report ready: ' + stderr)), 60000);
    const look = () => { const line = stdout.split('\n').find(l => l.includes('"ready"')); if (line) { clearTimeout(timer); launcher.stdout.off('data', look); resolve(JSON.parse(line).ready); } };
    launcher.stdout.on('data', look);
    exited.then(({ code }) => { clearTimeout(timer); reject(new Error('The launcher exited ' + code + ': ' + stderr)); });
  });
  assert.equal(await fs.realpath(ready.startup.core), await fs.realpath(coreFile));
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(ready.url).hostname), 'The service binds loopback only');
  const example = JSON.parse(await fs.readFile(path.join(pkg, 'assets/example/example.json'), 'utf8'));
  const { RhoClient } = await import(pathToFileURL(path.join(pkg, 'dist/client.js')).href);
  const listed = await (await RhoClient.fromFile(ready.connectionFile)).call('project.list', {});
  assert.ok((await fs.stat(path.join(projects, example.name))).isDirectory(), 'The shipped project was not copied in');
  assert.equal(listed.length, 1);
  check('The launcher is ready with its own Core and the project Rho ships', { ms: Date.now() - started, project: example.name });
  if (windows) {
    // Another program can stop Rho in order only with Ctrl+Break on its console, which a CI step
    // cannot send. No project is open, so no Host runs; the process tree is ended instead.
    spawnSync('taskkill', ['/T', '/F', '/PID', String(launcher.pid)], { stdio: 'ignore' });
    await exited; launcher = null;
    check('The launcher was ended; an orderly Windows stop is not exercised here', { orderly: false });
  } else {
    launcher.kill('SIGTERM');
    const { code } = await exited; launcher = null;
    assert.equal(code, 0, 'The launcher did not stop in order: ' + stderr);
    assert.ok(stdout.includes('"shutdown"'), 'The launcher wrote no shutdown report');
    check('The launcher stopped in order on SIGTERM', { orderly: true });
  }

  // The setup page's commands, through the installed shim as an Agent's shell runs them: the Skill
  // from the package, then a background start that must return (spawnSync waits for its output to
  // close), its status from a separate command, and an orderly stop, on every platform. This root's
  // name has spaces and Chinese characters.
  const shim = (...args) => windows
    ? run(['"' + bin + '"', ...args.map(a => a.startsWith('--') ? a : '"' + a + '"')].join(' '), [], { cwd: root, shell: true, timeout: 120000 })
    : run(bin, args, { cwd: root, timeout: 120000 });
  assert.equal(shim('--version').trim(), JSON.parse(await fs.readFile(path.join(pkg, 'package.json'), 'utf8')).version);
  const { skill } = JSON.parse(shim('--install-skill', path.join(root, 'skills', 'rho')));
  assert.equal(skill.name, 'rho'); assert.ok(skill.files.includes('SKILL.md') && skill.files.length > 1);
  started = Date.now();
  const background = JSON.parse(shim('--root', projects, '--state-dir', state, '--background').split('\n')[0]).ready;
  const returned = Date.now() - started;
  const { status } = JSON.parse(shim('--status', '--state-dir', state));
  assert.deepEqual([status.running, status.answers, status.url], [true, 200, background.url]);
  assert.deepEqual(JSON.parse(shim('--stop', '--state-dir', state)), { stopped: { state } });
  assert.match(JSON.parse(shim('--status', '--state-dir', state)).status.note, /stopped in order on rho --stop/);
  check('The setup commands: Skill from the package, background start, status and stop', { skillFiles: skill.files.length, returnedMs: returned });

  // What an outside Agent runs for "start this project with Rho": a folder outside the projects
  // folder opened where it is, Rho started for it, then Rho's tools from the shell.
  const elsewhere = path.join(root, 'elsewhere 文件夹');
  await fs.mkdir(elsewhere);
  started = Date.now();
  const { open } = JSON.parse(shim('open', elsewhere, '--state-dir', state, '--root', projects, '--no-browser', '--json'));
  assert.deepEqual([open.started, open.folder, open.browser.opened], [true, await fs.realpath(elsewhere), false]);
  const index = JSON.parse(shim('tool', 'index', '--as', 'ci-check', '--project', elsewhere, '--state-dir', state));
  assert.equal(index.value.scopeHint.projectId, open.projectId);
  assert.deepEqual(JSON.parse(shim('--stop', '--state-dir', state)), { stopped: { state } });
  check('rho open starts Rho on a folder outside its projects folder, and rho tool reaches it', { ms: Date.now() - started });

  // The packaged acceptances find R on PATH and the Core through the installation, as a person's would.
  const recovery = run(process.execPath, ['scripts/recovery-acceptance.mjs', path.join(root, 'recovery')], { cwd: pkg });
  check('Packaged recovery acceptance', { checks: passedLines(recovery) });
  const accepted = run(process.execPath, ['scripts/acceptance.mjs', path.join(root, 'acceptance'), ordinary], { cwd: pkg });
  check('Packaged acceptance of the ordinary R project', { checks: passedLines(accepted) });
  report.passed = true;
} catch (error) {
  report.failure = { message: error.message }; process.exitCode = 1;
} finally {
  if (launcher) windows ? spawnSync('taskkill', ['/T', '/F', '/PID', String(launcher.pid)], { stdio: 'ignore' }) : launcher.kill('SIGKILL');
  if (reportFile) await fs.writeFile(reportFile, JSON.stringify(report, null, 2) + '\n');
  if (report.passed) await fs.rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  process.stdout.write(JSON.stringify({ passed: report.passed, failure: report.failure }) + '\n');
}
