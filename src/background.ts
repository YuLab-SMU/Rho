import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { openSync, closeSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lease } from './state.js';
import { running } from './running.js';
import { defaultFoundationBudgets, foundationPaths } from './foundation.js';
import { checkServiceBuildFreshness } from './build-stamp.js';
import { readCachedUpdate } from './update-check.js';

// Starting Rho in the background used to be a script each Agent wrote for itself: on Windows a
// PowerShell file run past the execution policy, with a hidden `Start-Process`, a deleted log and a
// polling loop. Each Agent wrote it differently, and security software flagged that combination as
// a downloader. These commands do the same from Rho's own code, so an Agent runs one plain command.

const cli = fileURLToPath(new URL('./cli.js', import.meta.url));
const canonicalLogDirectory = (stateDirectory: string) => path.resolve(stateDirectory) === path.resolve(foundationPaths().state) ? foundationPaths().logs : stateDirectory;
export const logFile = (stateDirectory: string) => path.join(canonicalLogDirectory(stateDirectory), 'rho.log');
export const previousLogFile = (stateDirectory: string) => path.join(canonicalLogDirectory(stateDirectory), 'rho.previous.log');
const rotatedLogFile = (stateDirectory: string, index: number) => path.join(canonicalLogDirectory(stateDirectory), `rho.${index}.log`);
// --open says when it could not open a browser, so a start on a machine without a screen (a server,
// a container, an Agent's sandbox) does not look like one that opened a tab nobody sees. The opener
// is given 5 s to say it failed; one still running then is taken as opening.
export function openInBrowser(target: string): Promise<{ opened: boolean; note: string }> {
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && !process.env.WSL_DISTRO_NAME)
    return Promise.resolve({ opened: false, note: `No browser was opened: this machine has no display (DISPLAY and WAYLAND_DISPLAY are unset). Open ${target} in a browser on this machine, or forward its port to one that has a browser.` });
  const [command, args] = process.platform === 'darwin' ? ['open', [target]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', target]] : ['xdg-open', [target]];
  return new Promise(resolve => {
    const failed = (why: string) => resolve({ opened: false, note: `Could not open a browser (${why}). Open ${target} yourself.` });
    // Both stay referenced until the opener answers, or this process could end before it does.
    const child = spawn(command, args as string[], { stdio: 'ignore', detached: true, windowsHide: true });
    const timer = setTimeout(() => { child.unref(); resolve({ opened: true, note: 'Opened in the default browser.' }); }, 5000);
    child.on('error', error => { clearTimeout(timer); failed(error.message); });
    child.on('exit', code => { clearTimeout(timer); if (code) failed(`${command} exited with ${code}`); else resolve({ opened: true, note: 'Opened in the default browser.' }); });
  });
}
// The command a person or an Agent types on this system: in PowerShell plain `rho` is a script
// that Windows' default execution policy refuses, while `rho.cmd` runs everywhere.
export const rhoCommand = process.platform === 'win32' ? 'rho.cmd' : 'rho';

// The state's writer lock says whether a service runs there: a lock this command can take is free.
// A folder without a connection file was never a Rho state, and is not given a lock file.
export async function holds(stateDirectory: string) {
  return lease(stateDirectory).then(async release => { await release(); return false; }, (e: { kind?: string }) => { if (e?.kind === 'conflict') return true; throw e; });
}
export function processAlive(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error: unknown) { return (error as NodeJS.ErrnoException)?.code === 'EPERM'; }
}
export async function lockRecord(stateDirectory: string) {
  return fs.readFile(path.join(stateDirectory, 'service.lock'), 'utf8')
    .then(text => JSON.parse(text) as { pid?: number; startedAt?: string; process?: string }).catch(() => null);
}
export async function connection(stateDirectory: string) {
  return fs.readFile(path.join(stateDirectory, 'connection.json'), 'utf8')
    .then(text => JSON.parse(text) as {
      url?: unknown;
      pid?: unknown;
      version?: unknown;
      buildId?: unknown;
      gitCommit?: unknown;
      pluginsCommit?: unknown;
      origin?: unknown;
      packageRoot?: unknown;
      startedAt?: unknown;
    }).catch(() => null);
}

// Emits a one-line warning to stderr (never stdout) when a local running Rho service is serving
// an older build or a different installation than the CLI on disk. Purely read-only: never creates locks or wakes a service.
export async function warnIfStaleService(stateDirectory: string): Promise<boolean> {
  const state = path.resolve(stateDirectory);
  const found = await connection(state);
  if (!found) return false;
  const lock = await lockRecord(state);
  const pid = typeof lock?.pid === 'number' ? lock.pid : (typeof found.pid === 'number' ? found.pid : null);
  if (!lock || pid === null || !processAlive(pid)) return false;
  const freshness = await checkServiceBuildFreshness(state, found, lock);
  let warned = false;
  if ((freshness.staleBuild || freshness.originMismatch) && freshness.warning) {
    process.stderr.write(`Warning: ${freshness.warning}\n`);
    warned = true;
  }
  if (process.env.RHO_SKIP_STALE_WARN !== '1') {
    const cached = await readCachedUpdate(foundationPaths(), freshness.currentVersion).catch(() => null);
    if (cached?.updateAvailable) {
      process.stderr.write(`Note: Rho ${cached.latestVersion} is available (installed ${cached.currentVersion}). Run \`${rhoCommand} upgrade --check\` or \`${rhoCommand} upgrade --apply --restart\`.\n`);
      warned = true;
    }
  }
  return warned;
}
async function lines(file: string) {
  return (await fs.readFile(file, 'utf8').catch(() => '')).split(/\r?\n/).filter(Boolean);
}

// What a later look at a state folder can say: whether its service runs and answers, where its log
// is, and, when it is not running, how the last one ended. A service that stopped in order wrote a
// {"shutdown":…} line; one ended from outside (killed, out of memory, its session or sandbox gone)
// could write nothing, and a crash leaves its error in the log.
export async function serviceStatus(stateDirectory: string) {
  const state = path.resolve(stateDirectory), real = (folder: string) => fs.realpath(folder).catch(() => path.resolve(folder));
  const found = await connection(state);
  const log = await fs.access(logFile(state)).then(() => logFile(state), () => undefined);
  const lock = await lockRecord(state);
  const here = await real(state), notes = await running();
  const others = (await Promise.all(notes.map(async note => await real(note.stateDirectory) === here ? null : { state: note.stateDirectory, url: note.url, pid: note.pid, ...(note.profile ? { profile: note.profile } : {}) }))).filter(note => note !== null);
  if (!found) return { status: { state, running: false, lock, note: 'No Rho has run with this state folder.' }, others };
  const url = typeof found.url === 'string' ? found.url : undefined, pid = Number.isInteger(found.pid) ? found.pid as number : undefined;
  const up = await holds(state);
  const recordedPid = typeof lock?.pid === 'number' ? lock.pid : pid;
  const pidAlive = recordedPid !== undefined ? processAlive(recordedPid) : null;
  let answers = 0;
  if (url) try { answers = (await fetch(url, { signal: AbortSignal.timeout(3000) })).status; } catch {}
  const freshness = up ? await checkServiceBuildFreshness(state, found, lock) : null;
  const cachedUpdate = await readCachedUpdate(foundationPaths(), freshness?.currentVersion).catch(() => null);
  let note: string;
  if (up) note = answers
    ? ((freshness?.staleBuild || freshness?.originMismatch) && freshness.warning ? freshness.warning : 'Running.')
    : pidAlive === false ? `Stale lock record for exited process ${recordedPid}. Run ${rhoCommand} doctor --repair to clean it up.`
    : `Its process holds the state folder, but the address does not answer. Check with ${rhoCommand} doctor --repair if the previous process exited unexpectedly.`;
  else {
    const last = log ? (await lines(log)).at(-1) ?? '' : '';
    let ended: { by?: unknown; at?: unknown } | null = null;
    try { const parsed = JSON.parse(last); if (parsed && 'shutdown' in parsed) ended = parsed; } catch {}
    note = ended ? `Not running. It stopped in order${typeof ended.by === 'string' ? ' on ' + ended.by : ''}${typeof ended.at === 'string' ? ' at ' + ended.at : ''}.`
      : log ? 'Not running. Its log ends without a {"shutdown":…} line: it crashed (its error is in the log) or was ended from outside, such as killed, out of memory, or the session, container or sandbox that held it ended.'
      : 'Not running.';
  }
  return {
    status: {
      state,
      running: up,
      url,
      pid,
      answers,
      lock,
      ...(freshness ? {
        ...(freshness.runningVersion ? { version: freshness.runningVersion } : {}),
        currentVersion: freshness.currentVersion,
        ...(freshness.startedAt ? { startedAt: freshness.startedAt } : {}),
        ...(freshness.runningBuildId ? { buildId: freshness.runningBuildId } : {}),
        currentBuildId: freshness.currentBuildId,
        ...(freshness.runningGitCommit ? { gitCommit: freshness.runningGitCommit } : {}),
        ...(freshness.currentGitCommit ? { currentGitCommit: freshness.currentGitCommit } : {}),
        ...(freshness.runningPluginsCommit ? { pluginsCommit: freshness.runningPluginsCommit } : {}),
        ...(freshness.currentPluginsCommit ? { currentPluginsCommit: freshness.currentPluginsCommit } : {}),
        ...(freshness.runningOrigin ? { origin: freshness.runningOrigin } : {}),
        currentOrigin: freshness.currentOrigin,
        ...(freshness.runningPackageRoot ? { packageRoot: freshness.runningPackageRoot } : {}),
        currentPackageRoot: freshness.currentPackageRoot,
        staleBuild: freshness.staleBuild,
        originMismatch: freshness.originMismatch,
      } : {}),
      ...(cachedUpdate?.updateAvailable ? { updateAvailable: true, latestVersion: cachedUpdate.latestVersion } : {}),
      ...(log ? { log } : {}),
      note,
    },
    others,
  };
}

// Windows runs the service under `cmd.exe`, which writes its output to the log. `cmd` gets a
// console with no window (all of its standard handles are its own), so R, the Agent clients and
// every other console program Rho starts share that console instead of each opening a window. The
// service is `cmd`'s child, so it is not in the job that ends `cmd` when this command returns.
function spawnWindows(args: string[], log: string): ChildProcess {
  const bad = args.find(arg => /["%\r\n]/.test(arg));
  if (bad) throw Object.assign(new Error(`--background cannot pass ${JSON.stringify(bad)} through cmd.exe on Windows. Give an --acp-command in RHO_ACP_COMMAND instead, or start Rho in a window you keep open.`), { kind: 'refused' });
  const quote = (arg: string) => '"' + arg.replace(/(\\+)$/, '$1$1') + '"';
  const line = [process.execPath, cli, ...args].map(quote).join(' ') + ' > ' + quote(log) + ' 2>&1';
  return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
}

// Starts the same command in the background with its output in the state's rho.log, keeps the
// last start's log as rho.previous.log, and returns once the service is ready or has failed.
export async function startInBackground(args: string[], stateDirectory: string, { waitMs = 60000, quiet = false } = {}) {
  const state = path.resolve(stateDirectory), log = logFile(state);
  await fs.mkdir(state, { recursive: true, mode: 0o700 });
  await fs.mkdir(path.dirname(log), { recursive: true, mode: 0o700 });
  const say = (text: string) => { if (!quiet) process.stdout.write(text + '\n'); }, fail = (text: string, code = 1) => { process.stderr.write(text.trimEnd() + '\n'); return code; };
  if (await connection(state) && await holds(state)) {
    const url = (await connection(state))?.url;
    return fail(`Rho is already running for ${state}${typeof url === 'string' ? ' at ' + url : ''}. Open that url, or stop that service before starting it again.`);
  }
  // A log that the last service still holds (Windows keeps it open until that process ends) is
  // left in place, and this start's output follows it.
  // Keep at most the configured number of log files including the current file and
  // `rho.previous.log`.  A failed restart can therefore never grow an unbounded stack.
  for (let index = Math.max(1, defaultFoundationBudgets.logFiles - 3); index >= 1; index -= 1) await fs.rename(rotatedLogFile(state, index), rotatedLogFile(state, index + 1)).catch(() => {});
  await fs.rename(previousLogFile(state), rotatedLogFile(state, 1)).catch(() => {});
  const moved = await fs.rename(log, previousLogFile(state)).then(() => true, (e: NodeJS.ErrnoException) => e.code === 'ENOENT');
  const before = moved ? 0 : (await lines(log)).length;
  let child: ChildProcess;
  if (process.platform === 'win32') {
    try { child = spawnWindows(args, log); } catch (error) { return fail((error as Error).message, 2); }
  } else {
    const out = openSync(log, 'a');
    child = spawn(process.execPath, [cli, ...args], { stdio: ['ignore', out, out], detached: true });
    closeSync(out);
  }
  let exited: number | null | undefined;
  child.on('exit', code => { exited = code ?? 1; });
  child.on('error', error => { exited = 1; process.stderr.write(error.message + '\n'); });
  const since = Date.now();
  let ready = '';
  while (Date.now() - since < waitMs) {
    ready = (await lines(log)).slice(before).find(line => line.startsWith('{"ready"')) ?? '';
    if (ready || exited !== undefined) break;
    // A Windows desktop waiting on a fresh service can otherwise spend
    // another quarter second on the connecting page after readiness.
    const interval = process.platform === 'win32' && quiet && !before && Date.now() - since < 5000 ? 50 : 250;
    await new Promise(resolve => setTimeout(resolve, interval));
  }
  if (!ready) {
    const tail = (await lines(log)).slice(before).slice(-30).join('\n');
    if (exited !== undefined) return fail(`Rho stopped before it was ready (exit ${exited}). Its output, from ${log}:\n${tail || '(nothing)'}`, exited || 1);
    child.unref();
    return fail(`Rho printed no ready line within ${waitMs / 1000} s and is still starting. Its output goes to ${log}${tail ? ':\n' + tail : '.'}\nLook again with: ${rhoCommand} --status --state-dir "${state}"`);
  }
  child.unref();
  const pid = (await connection(state))?.pid;
  say(ready);
  try { const url = JSON.parse(ready).ready.url; say(`Rho is a workspace in the browser: open ${url} in a browser on this machine.`); } catch {}
  say(`Rho runs in the background${Number.isInteger(pid) ? ` as process ${pid}` : ''}, with its output in ${log}.`);
  say(`Check it:  ${rhoCommand} --status --state-dir "${state}"`);
  say(`Stop it:   ${rhoCommand} --stop --state-dir "${state}"`);
  return 0;
}

// The Agent Skill that ships with this version, installed into the folder an Agent loads skills from.
// By default (`mode: 'stub'`) this writes a compact <=2.5 KB anti-drift stub plus `references/README.md`
// pointing to zero-daemon `rho skills get`, avoiding stale multi-file copies across Agent homes.
// Pass `{ mode: 'full' }` (CLI `--full`) to copy the complete static markdown tree for offline sandboxes.
export async function installSkill(directory: string, version: string, options: { mode?: 'stub' | 'full' } = {}) {
  const mode = options.mode ?? 'stub';
  const source = fileURLToPath(new URL('../skills/rho/', import.meta.url)), target = path.resolve(directory);
  const named = async (file: string) => (await fs.readFile(file, 'utf8').catch(() => '')).match(/^name:\s*(\S+)\s*$/m)?.[1];
  const existing = await named(path.join(target, 'SKILL.md'));
  if (existing !== undefined && existing !== 'rho') throw Object.assign(new Error(`${target} holds another skill, named ${existing}. Choose another folder, or ask the person what it is.`), { kind: 'refused' });
  let files: string[];
  if (mode === 'stub') {
    const { renderThinRhoSkillStub, renderThinRhoSkillReferencesIndex } = await import('./skills-cli.js');
    const stubText = renderThinRhoSkillStub(version);
    const refsIndexText = await renderThinRhoSkillReferencesIndex(version);
    await fs.mkdir(path.join(target, 'references'), { recursive: true });
    await fs.writeFile(path.join(target, 'SKILL.md'), stubText, 'utf8');
    await fs.writeFile(path.join(target, 'references', 'README.md'), refsIndexText, 'utf8');
    files = ['SKILL.md', 'references/README.md'];
  } else {
    files = (await fs.readdir(source, { recursive: true })).map(f => String(f).split(path.sep).join('/')).filter(f => f.endsWith('.md')).sort();
    if (!files.includes('SKILL.md')) throw new Error(`This installation has no Rho skill at ${source}.`);
    for (const file of files) {
      await fs.mkdir(path.dirname(path.join(target, file)), { recursive: true });
      await fs.copyFile(path.join(source, file), path.join(target, file));
    }
    // Remove a prior stub-only references/README.md marker file if switching from stub -> full.
    const stubReadme = path.join(target, 'references', 'README.md');
    const stubReadmeText = await fs.readFile(stubReadme, 'utf8').catch(() => '');
    const { isThinSkillStubText } = await import('./skills-cli.js');
    if (stubReadmeText && isThinSkillStubText(stubReadmeText)) await fs.rm(stubReadme, { force: true }).catch(() => {});
  }
  // Best-effort: record installed Agent-local Skill directories in an existing manifest so
  // `rho doctor [--repair]` can check and refresh them after future upgrades.
  try {
    const paths = foundationPaths();
    const manifestText = await fs.readFile(paths.manifest, 'utf8').catch(() => null);
    if (manifestText) {
      const { updateManifest } = await import('./foundation.js');
      await updateManifest(paths, manifest => {
        const list = Array.isArray(manifest.skills) ? manifest.skills : [];
        if (!list.includes(target)) manifest.skills = [...list, target];
      });
    }
  } catch { /* never fail skill installation over optional manifest tracking */ }
  return { skill: {
    kind: 'agent-local', owner: 'agent', name: await named(path.join(target, 'SKILL.md')), version, mode,
    mutable: true, source: 'skills/rho/SKILL.md',
    access: { list: ['agent.native'], read: ['agent.native'], write: ['rho --install-skill'] },
    dir: target, files,
  } };
}
