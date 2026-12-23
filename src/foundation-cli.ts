import * as fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  addFoundationStage,
  beginFoundationOperation,
  defaultFoundationBudgets,
  doctorFoundation,
  ensureFoundationPaths,
  ensureManifest,
  foundationConfigSchema,
  foundationPaths,
  hostCleanup,
  hostScan,
  inspectInstalledRhoSkills,
  jsonHostAdapter,
  migrateLegacy,
  packageIdentity,
  pathExists,
  foundationPathsForState,
  rollbackMigration,
  profileList,
  profileRemove,
  profileWrite,
  cacheReport,
  logsReport,
  pruneLogs,
  pruneCache,
  pruneTemporary,
  readFoundationJson,
  readFoundationOperation,
  refreshInstalledRhoSkills,
  reportFoundationPaths,
  temporaryReport,
  updateFoundationOperation,
  writeFoundationJson,
} from './foundation.js';
import { formatProcessTable, inspectRhoProcesses, pruneRhoProcesses } from './processes.js';
import { serviceStatus } from './background.js';
import { ownerMetadata } from './storage/metadata.js';
import { coldRecords } from './storage/migration.js';
import { readKernelPlacesCold } from '@rho-workspace/plugin-kernel';
import { describeProjectPaths } from './project-paths.js';
import { discoverProjectRecord } from './graph/cli.js';
import { checkForRhoUpdate, detectInstallTarget, normalizeUpgradeSpec, recommendedUpgradeCommand, writeCachedUpdate } from './update-check.js';

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const fail = (message: string, code = 1) => { process.stderr.write(message.trimEnd() + '\n'); return code; };
const json = (value: unknown) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');
const currentCli = fileURLToPath(new URL('./cli.js', import.meta.url));
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const processAlive = (pid: number) => { try { process.kill(pid, 0); if (process.platform === 'linux') { const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'); if (/\)\s+Z(?:\s|$)/.test(stat)) return false; } return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };

async function stopProfile(state: string) {
  const lock = path.join(state, 'service.lock');
  if (!await pathExists(lock)) return true;
  await fs.writeFile(path.join(state, 'service.stop'), 'rho uninstall\n', { mode: 0o600 });
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (!await pathExists(lock)) return true;
    const owner = await readFoundationJson<{ pid?: number } | null>(lock, null);
    if (owner?.pid && !processAlive(owner.pid)) return true;
    await sleep(250);
  }
  return false;
}

async function readPackage(file: string) {
  return readFoundationJson<{ name?: string; version?: string } | null>(file, null);
}

async function packageCandidates() {
  const paths = foundationPaths(), identity = await packageIdentity(), candidates = new Set<string>();
  if (identity) candidates.add(identity.root);
  const prefix = process.env.npm_config_prefix;
  if (prefix) {
    candidates.add(path.join(prefix, 'lib', 'node_modules', '@rho-workspace', 'rho'));
    candidates.add(path.join(prefix, 'node_modules', '@rho-workspace', 'rho'));
  }
  candidates.add(path.join(paths.app, 'node_modules', '@rho-workspace', 'rho'));
  candidates.add(path.join(paths.home, '.rho-app', 'node_modules', '@rho-workspace', 'rho'));
  candidates.add(path.join(paths.home, '.rho-app'));
  candidates.add(path.join(paths.home, 'Rho', 'rho-fixed-0.5.10'));
  const versions = [] as { root: string; package?: { name?: string; version?: string }; active: boolean }[];
  for (const root of candidates) {
    const packageInfo = await readPackage(path.join(root, 'package.json'));
    if (packageInfo) versions.push({ root, package: packageInfo, active: identity?.root === root });
  }
  return versions;
}

async function npmPrefixFor(packageRoot: string) {
  if (process.env.npm_config_prefix) {
    const prefix = path.resolve(process.env.npm_config_prefix);
    if (path.resolve(packageRoot).startsWith(path.join(prefix, 'lib', 'node_modules') + path.sep) || path.resolve(packageRoot).startsWith(path.join(prefix, 'node_modules') + path.sep)) return prefix;
  }
  const marker = `${path.sep}lib${path.sep}node_modules${path.sep}@rho-workspace${path.sep}rho`;
  const index = packageRoot.indexOf(marker);
  if (index >= 0) return packageRoot.slice(0, index);
  const windowsMarker = `${path.sep}node_modules${path.sep}@rho-workspace${path.sep}rho`;
  const windowsIndex = packageRoot.indexOf(windowsMarker);
  return windowsIndex >= 0 ? packageRoot.slice(0, windowsIndex) : null;
}

async function binEntries(packageRoot: string) {
  const packageInfo = await readFoundationJson<{ name?: string; bin?: Record<string, string> | string }>(path.join(packageRoot, 'package.json'), {});
  const bin = typeof packageInfo.bin === 'string' ? { [packageInfo.name?.split('/').at(-1) ?? 'rho']: packageInfo.bin } : packageInfo.bin ?? {};
  const prefix = await npmPrefixFor(packageRoot);
  if (!prefix) return [];
  const platform = foundationPaths().platform;
  const binRoot = platform === 'win32' ? path.join(prefix) : path.join(prefix, 'bin');
  return Object.entries(bin).map(([name, target]) => ({ name, path: path.join(binRoot, platform === 'win32' ? name + '.cmd' : name), target: path.resolve(packageRoot, target) }));
}

async function runNpm(args: string[], cwd: string) {
  return new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const child = spawn(npm, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: process.platform === 'win32' });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8000); });
    child.on('error', error => resolve({ code: 1, stdout, stderr: error.message }));
    child.on('close', code => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function runProgram(program: string, args: string[], cwd = process.cwd()) {
  return new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    const child = spawn(program, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8000); });
    child.on('error', error => resolve({ code: 1, stdout, stderr: error.message }));
    child.on('close', code => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function linkedSystemdUserUnit(registration: string, fallbackHome: string) {
  const environment = await runProgram('systemctl', ['--user', 'show-environment']);
  const values = Object.fromEntries(environment.stdout.split(/\r?\n/).filter(Boolean).map(line => {
    const index = line.indexOf('=');
    return index > 0 ? [line.slice(0, index), line.slice(index + 1)] : [line, ''];
  }));
  const configHome = values.XDG_CONFIG_HOME || path.join(values.HOME || fallbackHome, '.config');
  return path.join(configHome, 'systemd', 'user', path.basename(registration));
}

const xmlEscape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
const systemdEscape = (value: string) => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%');
const safeServiceName = (value: string) => value.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64) || 'default';

function serviceDefinition(paths: ReturnType<typeof foundationPaths>, profile: string) {
  const safe = safeServiceName(profile), label = paths.platform === 'darwin' ? `com.rho.workspace.${safe}` : `rho-${safe}`;
  const descriptorDir = path.join(paths.config, 'services');
  const metadata = path.join(descriptorDir, safe + (paths.platform === 'darwin' ? '.plist.json' : paths.platform === 'win32' ? '.task.json' : '.service.json'));
  const native = path.join(descriptorDir, safe + (paths.platform === 'darwin' ? '.plist' : paths.platform === 'win32' ? '.xml' : '.service'));
  const registration = paths.platform === 'darwin'
    ? path.join(paths.home, 'Library', 'LaunchAgents', label + '.plist')
    : paths.platform === 'win32'
      ? path.join(paths.config, 'tasks', label + '.xml')
      // systemd --user only searches the XDG user unit directory.  Keep the Rho
      // application namespace under `$XDG_CONFIG_HOME/rho`, but register the
      // unit beside it at `$XDG_CONFIG_HOME/systemd/user` so a real user
      // manager can discover it.
      : path.join(process.env.XDG_CONFIG_HOME ? path.resolve(process.env.XDG_CONFIG_HOME) : path.join(paths.home, '.config'), 'systemd', 'user', label + '.service');
  const command = process.execPath, cliPath = currentCli;
  const args = [cliPath, 'start', '--profile', profile];
  const environment = { RHO_HOME: paths.home, RHO_CONFIG_DIR: paths.config, RHO_DATA_DIR: paths.data, RHO_STATE_DIR: paths.state, RHO_RUNTIME_DIR: paths.runtime, RHO_CACHE_DIR: paths.cache, RHO_LOG_DIR: paths.logs, RHO_PROJECTS_DIR: paths.projects, RHO_HOST_ROOT: paths.hosts };
  const content = paths.platform === 'darwin'
    ? `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${xmlEscape(label)}</string><key>ProgramArguments</key><array>${[command, ...args].map(value => `<string>${xmlEscape(value)}</string>`).join('')}</array><key>EnvironmentVariables</key><dict>${Object.entries(environment).map(([key, value]) => `<key>${xmlEscape(key)}</key><string>${xmlEscape(value)}</string>`).join('')}</dict><key>RunAtLoad</key><true/><key>KeepAlive</key><true/></dict></plist>\n`
    : paths.platform === 'win32'
      ? `<?xml version="1.0" encoding="UTF-16"?>\n<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"><RegistrationInfo><Description>Rho ${xmlEscape(profile)} workspace</Description></RegistrationInfo><Triggers><LogonTrigger><Enabled>true</Enabled></LogonTrigger></Triggers><Actions Context="Author"><Exec><Command>${xmlEscape(command)}</Command><Arguments>${xmlEscape(args.map(value => `"${value}"`).join(' '))}</Arguments></Exec></Actions></Task>\n`
      : `[Unit]\nDescription=Rho ${profile} workspace\nAfter=network.target\n[Service]\nType=simple\n${Object.entries(environment).map(([key, value]) => `Environment=${key}="${systemdEscape(value)}"`).join('\n')}\nExecStart=${[command, ...args].map(value => JSON.stringify(value)).join(' ')}\nRestart=on-failure\n[Install]\nWantedBy=default.target\n`;
  return { profile, label, metadata, native, registration, command, args, content, platform: paths.platform };
}

async function writeServiceText(file: string, content: string) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  const value = process.platform === 'win32' && path.extname(file).toLowerCase() === '.xml'
    ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(content, 'utf16le')])
    : content;
  await fs.writeFile(temporary, value, { mode: 0o600 });
  await fs.rename(temporary, file);
}

async function installCommand(args: string[]) {
  const parsed = parseArgs({ args, options: { json: { type: 'boolean' }, profile: { type: 'string' }, root: { type: 'string' }, 'state-dir': { type: 'string' }, port: { type: 'string' }, logs: { type: 'string' }, plugins: { type: 'string' } } });
  const paths = parsed.values.root || parsed.values['state-dir'] ? foundationPathsForState(String(parsed.values['state-dir'] ?? foundationPaths().state), String(parsed.values.root ?? foundationPaths().projects)) : foundationPaths();
  await ensureFoundationPaths(paths);
  const identity = await packageIdentity();
  const manifest = await ensureManifest(paths, identity);
  const preflight = { node: process.version, npmPrefix: process.env.npm_config_prefix ?? null, packageRoot: identity?.root ?? null, writable: await fs.access(paths.app, fsConstants.W_OK).then(() => true, () => false) };
  if (parsed.values.profile) {
    const profilePaths = foundationPaths();
    await profileWrite(profilePaths, String(parsed.values.profile), { root: paths.projects, state: paths.state, ...(parsed.values.port ? { port: Number(parsed.values.port) } : {}), ...(parsed.values.logs ? { logs: path.resolve(String(parsed.values.logs)) } : {}), ...(parsed.values.plugins ? { plugins: String(parsed.values.plugins).split(',').filter(Boolean) } : {}), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  }
  const result = { installed: { manifest: paths.manifest, paths, package: identity, preflight } };
  if (parsed.values.json) json(result); else process.stdout.write(`Rho installation recorded at ${paths.manifest}.\n`);
  return 0;
}

async function versionsCommand(args: string[]) {
  const parsed = parseArgs({ args, options: { json: { type: 'boolean' } } });
  const activeIdentity = await packageIdentity(), versions = await packageCandidates();
  const pluginsRoot = process.env.RHO_PLUGINS_ROOT ?? path.resolve(path.dirname(activeIdentity?.root ?? process.cwd()), '..', 'Rho-plugins');
  const pluginsPackage = await readPackage(path.join(pluginsRoot, 'package.json'));
  const core = process.env.RHO_CORE_BINARY ? { binary: path.resolve(process.env.RHO_CORE_BINARY), source: 'environment' } : null;
  const result = { active: versions.find(item => item.active) ?? null, versions, components: { core, plugins: pluginsPackage ? { root: pluginsRoot, package: pluginsPackage, source: 'checkout' } : null, adapters: [] }, schemaVersion: 1, generatedAt: new Date().toISOString() };
  if (parsed.values.json) json(result); else for (const item of versions) process.stdout.write(`${item.active ? '* ' : '  '}${item.package?.name ?? 'package'}@${item.package?.version ?? 'unknown'} ${item.root}\n`);
  return 0;
}

const upgradeUsage = `Check for or apply a Rho upgrade cleanly (package + installed Agent Skills + optional stale-service restart):
  rho upgrade --check [--force] [--json]
  rho upgrade --dry-run [--package SPEC] [--json]
  rho upgrade --apply [--restart] [--package SPEC] [--json]

--check queries the npm registry (6h cache, offline-safe) and also checks for stale running
services and outdated Agent-local Rho Skill folders without changing anything.
--apply installs @rho-workspace/rho@latest into the active npm prefix, refreshes installed
Agent-local Rho Skills, and with --restart reloads stale services via \`rho restart --if-stale\`
(preserving projects, notes, default Agent tokens, and local supervised R/Python sessions).
`;

async function upgradeCommand(args: string[]) {
  const parsed = parseArgs({
    args,
    options: {
      check: { type: 'boolean' },
      force: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      apply: { type: 'boolean' },
      restart: { type: 'boolean' },
      package: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (parsed.values.help) { process.stdout.write(upgradeUsage); return 0; }
  const paths = foundationPaths();
  const identity = await packageIdentity();
  const install = detectInstallTarget(identity?.root ?? null, identity?.name ?? '@rho-workspace/rho', paths.platform);
  const cmd = paths.platform === 'win32' ? 'rho.cmd' : 'rho';

  if (parsed.values.check) {
    const update = await checkForRhoUpdate({ paths, force: Boolean(parsed.values.force) });
    const manifest = await readFoundationJson<import('./foundation.js').FoundationManifest | null>(paths.manifest, null);
    const processReport = await inspectRhoProcesses(paths, { scanOs: false, scanOrphanSockets: false });
    const staleServices = processReport.processes
      .filter(svc => svc.role === 'rho-service' && svc.health === 'stale-build' && svc.stateDir)
      .map(svc => ({ pid: svc.pid, stateDir: svc.stateDir! }));
    const skills = await inspectInstalledRhoSkills(paths, manifest);
    const nextSteps: string[] = [];
    if (update.updateAvailable && update.recommendedCommand) {
      nextSteps.push(update.recommendedCommand);
    } else {
      if (skills.stale.length) nextSteps.push(`${cmd} doctor --refresh-skills`);
      if (staleServices.length) nextSteps.push(`${cmd} restart --if-stale`);
    }
    const payload = {
      upgrade: {
        check: true,
        ...update,
        staleServices,
        staleSkills: skills.stale,
        next: nextSteps,
      },
    };
    if (parsed.values.json) {
      json(payload);
      return 0;
    }
    const lines = [
      `Installed: ${update.currentVersion} (${update.install.mode}${update.install.packageRoot ? `, ${update.install.packageRoot}` : ''})`,
      `Latest:    ${update.latestVersion ?? 'unknown'} (${update.status}${update.error ? `: ${update.error}` : ''})`,
      `Status:    ${update.updateAvailable ? `Update available (${update.currentVersion} -> ${update.latestVersion})` : update.status === 'unknown' || update.status === 'disabled' ? `Could not verify latest release (${update.status})` : 'Up to date'}`,
    ];
    if (staleServices.length) {
      lines.push(`Services:  ${staleServices.length} running service(s) lag behind disk (${staleServices.map(s => `pid ${s.pid}`).join(', ')})`);
    }
    if (skills.stale.length) {
      lines.push(`Skills:    ${skills.stale.length} installed Agent Skill folder(s) lag behind disk (${skills.stale.join(', ')})`);
    }
    if (nextSteps.length) {
      lines.push(`Next:      ${nextSteps.join(' && ')}`);
      if (update.updateAvailable || staleServices.length) {
        lines.push('Note:      Normal restart keeps local supervised R/Python sessions, notes, projects and default Agent tokens intact; ask the person before restarting a Rho service they are using.');
      }
    }
    process.stdout.write(lines.join('\n') + '\n');
    return 0;
  }

  const prefix = install.prefix ?? (identity ? await npmPrefixFor(identity.root) : null);
  const spec = normalizeUpgradeSpec(parsed.values.package, identity?.name ?? '@rho-workspace/rho');
  const candidates = await packageCandidates();
  const plan = {
    current: identity,
    install,
    prefix,
    package: spec,
    candidates,
    preserve: ['profiles', 'state', 'projects', 'host registrations', 'default agent tokens', 'local supervised kernel sessions'],
  };
  if (!parsed.values.apply) {
    const value = { upgrade: { dryRun: true, plan } };
    if (parsed.values.json) json(value); else process.stdout.write(JSON.stringify(value, null, 2) + '\n');
    return 0;
  }
  if (!prefix) {
    return fail(`This Rho runs from a ${install.mode} (${identity?.root ?? 'unknown'}), not an npm installation. Update it with: ${recommendedUpgradeCommand(install, paths.platform)}`);
  }
  const operation = await beginFoundationOperation(paths, 'upgrade', plan);
  let journal = await addFoundationStage(paths, operation, 'discover', 'completed', plan);
  const npmArgs = [
    'install',
    ...(install.mode === 'global-npm' ? ['--global'] : []),
    '--prefix',
    prefix,
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    spec,
  ];
  const packageResult = await runNpm(npmArgs, path.dirname(identity?.root ?? process.cwd()));
  journal = await addFoundationStage(paths, journal, 'package', packageResult.code === 0 ? 'completed' : 'failed', { package: packageResult });
  let skillsRefresh: { code: number; stdout: string; stderr: string } | null = null;
  let installedVersion: string | null = null;
  const staleServices: Array<{ pid: number; stateDir: string; restarted?: boolean }> = [];
  if (packageResult.code === 0 && identity?.root) {
    const updatedPkg = await readPackage(path.join(identity.root, 'package.json'));
    installedVersion = updatedPkg?.version ?? null;
    if (installedVersion) {
      await writeCachedUpdate(paths, {
        schemaVersion: 1,
        checkedAt: new Date().toISOString(),
        packageName: identity.name,
        latestVersion: installedVersion,
        registryUrl: process.env.RHO_UPDATE_REGISTRY_URL ?? process.env.npm_config_registry ?? 'https://registry.npmjs.org',
      });
    }
    // Run the newly installed Rho binary's `--refresh-skills` so installed Agent-local Skills refresh without touching host registrations.
    const nextCli = path.join(identity.root, 'dist', 'cli.js');
    if (await pathExists(nextCli)) {
      skillsRefresh = await runProgram(process.execPath, [nextCli, 'doctor', '--refresh-skills', '--json']);
      journal = await addFoundationStage(paths, journal, 'refresh-skills', skillsRefresh.code === 0 ? 'completed' : 'failed', { code: skillsRefresh.code });
    }
    const processReport = await inspectRhoProcesses(paths, { scanOrphanSockets: false });
    for (const svc of processReport.processes) {
      if (svc.role !== 'rho-service' || svc.health !== 'stale-build' || !svc.stateDir) continue;
      if (parsed.values.restart && await pathExists(nextCli)) {
        const res = await runProgram(process.execPath, [nextCli, 'restart', '--if-stale', '--state-dir', svc.stateDir]);
        staleServices.push({ pid: svc.pid, stateDir: svc.stateDir, restarted: res.code === 0 });
      } else {
        staleServices.push({ pid: svc.pid, stateDir: svc.stateDir, restarted: false });
      }
    }
    if (staleServices.length) {
      journal = await addFoundationStage(paths, journal, 'stale-services', staleServices.every(s => !parsed.values.restart || s.restarted) ? 'completed' : 'failed', { staleServices });
    }
  }
  await updateFoundationOperation(paths, journal, { state: packageResult.code === 0 ? 'completed' : 'failed' });
  const value = {
    upgrade: {
      operationId: operation.operationId,
      package: packageResult,
      ...(installedVersion ? { installedVersion } : {}),
      ...(skillsRefresh ? { skillsRefresh: { code: skillsRefresh.code } } : {}),
      ...(staleServices.length ? { staleServices, ...(parsed.values.restart ? {} : { next: `Run \`${cmd} restart --if-stale\` to reload running services onto the upgraded build.` }) } : {}),
      plan,
    },
  };
  if (parsed.values.json) json(value);
  else {
    process.stdout.write(JSON.stringify(value, null, 2) + '\n');
    if (staleServices.some(s => !s.restarted)) {
      process.stderr.write(`Note: ${staleServices.filter(s => !s.restarted).length} running Rho service(s) are still serving the previous build. Run \`${cmd} restart --if-stale\` to reload.\n`);
    }
  }
  return packageResult.code === 0 ? 0 : 1;
}

async function uninstallCommand(args: string[]) {
  const parsed = parseArgs({ args, options: { 'dry-run': { type: 'boolean' }, purge: { type: 'boolean' }, resume: { type: 'string' }, 'skip-package': { type: 'boolean' }, json: { type: 'boolean' } } });
  const paths = foundationPaths(), identity = await packageIdentity(), bins = identity ? await binEntries(identity.root) : [];
  const receipt = path.join(path.dirname(paths.app), 'Rho-uninstall-receipt.json');
  const previousReceipt = await readFoundationJson<Record<string, unknown> | null>(receipt, null);
  if (previousReceipt && !parsed.values.resume) { const value = { uninstall: { alreadyCompleted: true, receipt, result: previousReceipt } }; if (parsed.values.json) json(value); else process.stdout.write(JSON.stringify(value, null, 2) + '\n'); return 0; }
  const manifest = await readFoundationJson<{ profiles?: Record<string, { state?: string }> } | null>(paths.manifest, null);
  const profileStates = Object.values(manifest?.profiles ?? {}).map(profile => profile.state).filter((state): state is string => !!state);
  const hosts = await hostScan(paths);
  const legacy = (await reportFoundationPaths(paths)).legacy;
  const staging = identity ? (await fs.readdir(path.dirname(identity.root), { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory() && /^\.rho-[A-Za-z0-9]+$/.test(entry.name)).map(entry => path.join(path.dirname(identity.root), entry.name)) : [];
  const plan = { package: identity, bins, hosts, legacy, staging, profiles: profileStates, state: paths.state, cache: paths.cache, logs: paths.logs, projects: paths.projects };
  if (parsed.values['dry-run']) { if (parsed.values.json) json({ uninstall: { dryRun: true, plan } }); else process.stdout.write(JSON.stringify(plan, null, 2) + '\n'); return 0; }
  const stopped = [] as string[], pending = [] as string[];
  for (const state of profileStates) (await stopProfile(state) ? stopped : pending).push(state);
  if (pending.length) { if (parsed.values.json) json({ uninstall: { pending, stopped } }); else process.stderr.write(`Rho profiles did not stop within 30 seconds: ${pending.join(', ')}\n`); return 1; }
  let resumeOperation = parsed.values.resume ? await readFoundationOperation(paths, String(parsed.values.resume)) : null;
  if (!resumeOperation && !parsed.values.resume) {
    const operationRoot = path.join(paths.data, 'operations');
    const candidates = [] as import('./foundation.js').FoundationOperation[];
    for (const entry of await fs.readdir(operationRoot, { withFileTypes: true }).catch(() => [])) {
      if (!entry.name.startsWith('uninstall-') || !entry.name.endsWith('.json')) continue;
      const candidate = await readFoundationJson<import('./foundation.js').FoundationOperation | null>(path.join(operationRoot, entry.name), null);
      if (candidate && ['failed', 'running', 'unknown'].includes(candidate.state)) candidates.push(candidate);
    }
    resumeOperation = candidates.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
  }
  if (parsed.values.resume && !resumeOperation) return fail(`Uninstall operation ${parsed.values.resume} was not found.`);
  const operation = resumeOperation ?? await beginFoundationOperation(paths, 'uninstall', { ...plan, resumedFrom: parsed.values.resume ?? undefined });
  let journal = await addFoundationStage(paths, operation, 'stop', 'completed', { stopped });
  const quarantined: string[] = [];
  for (const candidate of staging) {
    const target = path.join(paths.state, 'quarantine', 'npm', path.basename(candidate));
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await fs.rename(candidate, target).then(() => quarantined.push(target)).catch(() => {});
  }
  journal = await addFoundationStage(paths, journal, 'quarantine', 'completed', { quarantined });
  const removedBins: string[] = [];
  for (const bin of bins) {
    const target = await fs.realpath(bin.path).catch(async () => {
      const link = await fs.readlink(bin.path).catch(() => null);
      return link ? path.resolve(path.dirname(bin.path), link) : null;
    });
    if (target && path.resolve(target) === path.resolve(bin.target!)) { await fs.rm(bin.path, { force: true }); removedBins.push(bin.path); }
  }
  journal = await addFoundationStage(paths, journal, 'bins', 'completed', { removedBins });
  const host = await hostCleanup(paths);
  journal = await addFoundationStage(paths, journal, 'hosts', 'completed', { host });
  const removablePrefix = identity ? await npmPrefixFor(identity.root) : null;
  const packageResult = identity && removablePrefix && !parsed.values['skip-package'] ? await runNpm(['uninstall', '--global', '--prefix', removablePrefix, '--ignore-scripts', '--no-audit', '--no-fund', identity.name], path.dirname(identity.root)) : { code: 0, stdout: '', stderr: 'package step skipped' };
  journal = await addFoundationStage(paths, journal, 'package', packageResult.code === 0 ? 'completed' : 'failed', { package: packageResult });
  if (parsed.values.purge) {
    journal = await addFoundationStage(paths, journal, 'purge', 'running', { folders: [paths.cache, paths.logs, paths.runtime, paths.state] });
    for (const folder of [paths.cache, paths.logs, paths.runtime, paths.state]) await fs.rm(folder, { recursive: true, force: true });
    journal = await addFoundationStage(paths, journal, 'purge', 'completed', { folders: [paths.cache, paths.logs, paths.runtime, paths.state] });
  }
  journal = await updateFoundationOperation(paths, journal, { state: packageResult.code === 0 ? 'completed' : 'failed' });
  const result = { completedAt: new Date().toISOString(), operationId: operation.operationId, journal: path.join(paths.data, 'operations', operation.operationId + '.json'), receipt, package: packageResult, stopped, removedBins, quarantined, host, purged: !!parsed.values.purge, plan };
  await fs.mkdir(path.dirname(receipt), { recursive: true, mode: 0o700 }); await writeFoundationJson(receipt, result);
  if (parsed.values.json) json({ uninstall: result }); else process.stdout.write(`Rho uninstall completed. Receipt ${receipt}.\n`);
  return packageResult.code === 0 ? 0 : 1;
}

async function migrateCommand(args: string[]) {
  const parsed = parseArgs({ args, options: { 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' }, rollback: { type: 'string' }, purge: { type: 'boolean' }, json: { type: 'boolean' } } });
  if (parsed.values.rollback) {
    const result = await rollbackMigration(foundationPaths(), String(parsed.values.rollback));
    if (parsed.values.json) json({ migrate: result }); else process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return result.skipped.length ? 1 : 0;
  }
  if (!parsed.values['dry-run'] && !parsed.values.apply) return fail('Choose --dry-run, --apply or --rollback OPERATION_ID.');
  const result = await migrateLegacy(foundationPaths(), { dryRun: !!parsed.values['dry-run'], purge: !!parsed.values.purge });
  if (parsed.values.json) json({ migrate: result }); else process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  return 0;
}

async function profileCommand(args: string[]) {
  const action = args[0] ?? 'list', rest = args.slice(1), paths = foundationPaths();
  if (action === 'list') { json({ profiles: await profileList(paths) }); return 0; }
  const parsed = parseArgs({ args: rest, allowPositionals: true, options: { root: { type: 'string' }, 'state-dir': { type: 'string' }, port: { type: 'string' }, logs: { type: 'string' }, plugins: { type: 'string' }, limits: { type: 'string' } } });
  const name = parsed.positionals[0]; if (!name || !/^[A-Za-z0-9._-]{1,64}$/.test(name)) return fail('Give a profile name.');
  if (action === 'remove') { json({ profiles: await profileRemove(paths, name) }); return 0; }
  if (action !== 'create') return fail('Choose profile list, create or remove.');
  const now = new Date().toISOString();
  const limits = parsed.values.limits ? JSON.parse(await fs.readFile(String(parsed.values.limits), 'utf8')) : undefined;
  json({ profiles: await profileWrite(paths, name, { root: path.resolve(String(parsed.values.root ?? paths.projects)), state: path.resolve(String(parsed.values['state-dir'] ?? paths.state)), ...(parsed.values.port ? { port: Number(parsed.values.port) } : {}), ...(parsed.values.logs ? { logs: path.resolve(String(parsed.values.logs)) } : {}), ...(parsed.values.plugins ? { plugins: String(parsed.values.plugins).split(',').filter(Boolean) } : {}), ...(limits ? { limits } : {}), createdAt: now, updatedAt: now }) });
  return 0;
}

async function configCommand(args: string[]) {
  const action = args[0] ?? 'show', paths = foundationPaths();
  if (action === 'schema') { json(foundationConfigSchema()); return 0; }
  if (action === 'path') { json({ config: paths.config, file: paths.configFile }); return 0; }
  if (action !== 'show') return fail('Choose config show, path or schema.');
  const raw = await readFoundationJson<Record<string, unknown> | null>(paths.configFile, null);
  const redact = (value: unknown, key = ''): unknown => {
    if (/token|secret|password|credential|api.?key/i.test(key)) return '[redacted]';
    if (Array.isArray(value)) return value.map(item => redact(item));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, item]) => [name, redact(item, name)]));
    return value;
  };
  const value = redact(raw);
  json({ file: paths.configFile, value }); return 0;
}

async function cacheCommand(args: string[]) {
  const action = args[0] ?? 'list', paths = foundationPaths();
  if (action === 'list') { json({ temporary: await temporaryReport(paths), cache: await cacheReport(paths) }); return 0; }
  if (action === 'prune') { json({ temporary: await pruneTemporary(paths), cache: await pruneCache(paths), logs: await pruneLogs(paths) }); return 0; }
  return fail('Choose cache list or prune.');
}

async function logsCommand(args: string[]) {
  const parsed = parseArgs({ args, options: { json: { type: 'boolean' } } });
  const result = await logsReport(foundationPaths());
  if (parsed.values.json) json(result); else for (const file of result.files) process.stdout.write(`${file.bytes}\t${file.modifiedAt}\t${file.path}\n`);
  return 0;
}

async function hostCommand(args: string[]) {
  const action = args[0] ?? 'scan', parsed = parseArgs({ args: args.slice(1), options: { 'dry-run': { type: 'boolean' }, json: { type: 'boolean' } } });
  if (action === 'scan') { const paths = foundationPaths(), adapter = jsonHostAdapter(); json({ hosts: await hostScan(paths), adapters: [{ id: adapter.id, detected: await adapter.detect(paths), owned: await adapter.listOwned(paths) }] }); return 0; }
  if (action !== 'cleanup') return fail('Choose host scan or cleanup.');
  const result = await hostCleanup(foundationPaths(), { dryRun: !!parsed.values['dry-run'] }); json({ cleanup: result }); return 0;
}

async function serviceCommand(args: string[]) {
  const action = args[0] ?? 'status', paths = foundationPaths(), profile = args[1] ?? 'default';
  const parsed = parseArgs({ args: args.slice(2), options: { apply: { type: 'boolean' }, json: { type: 'boolean' }, 'dry-run': { type: 'boolean' } } });
  const definition = serviceDefinition(paths, profile);
  const metadata = await readFoundationJson<Record<string, unknown> | null>(definition.metadata, null);
  const result = async (value: unknown) => { json(value); return 0; };
  if (action === 'status') {
    return result({ service: { profile, platform: paths.platform, installed: !!metadata, file: definition.metadata, descriptor: definition.native, registration: definition.registration, registered: await pathExists(definition.registration), metadata: definition.metadata, ...(metadata ? { state: metadata.state } : {}) } });
  }
  await fs.mkdir(path.dirname(definition.metadata), { recursive: true, mode: 0o700 });
  if (action === 'uninstall') {
    const apply = !!parsed.values.apply && !process.env.RHO_SERVICE_NO_APPLY;
    let manager = { code: 0, stdout: '', stderr: '' };
    if (apply) {
      if (paths.platform === 'darwin') manager = await runProgram('launchctl', ['bootout', `gui/${process.getuid?.() ?? 0}/${definition.label}`]);
      else if (paths.platform === 'linux') {
        manager = await runProgram('systemctl', ['--user', 'disable', '--now', `${definition.label}.service`]);
        if (manager.code === 0) {
          // `systemctl link` has no matching `unlink` verb.  Disable removes
          // the target.wants entry; remove the manager's linked unit itself and
          // reload so a later status cannot observe a dangling registration.
          await fs.rm(await linkedSystemdUserUnit(definition.registration, paths.home), { force: true }).catch(() => {});
          await runProgram('systemctl', ['--user', 'daemon-reload']);
        }
      }
      else if (paths.platform === 'win32') manager = await runProgram('schtasks.exe', ['/Delete', '/TN', definition.label, '/F']);
    }
    await fs.rm(definition.registration, { force: true }).catch(() => {});
    await fs.rm(definition.native, { force: true });
    await fs.rm(definition.metadata, { force: true });
    const value = { service: { profile, platform: paths.platform, installed: false, file: definition.metadata, descriptor: definition.native, registration: definition.registration, applied: apply, manager } };
    return result(value);
  }
  if (action !== 'install') return fail('Choose service install, uninstall or status.');
  const apply = !!parsed.values.apply && !process.env.RHO_SERVICE_NO_APPLY;
  const unit = { schemaVersion: 1, profile, label: definition.label, command: definition.command, args: definition.args, descriptor: definition.native, registration: definition.registration, generatedAt: new Date().toISOString(), platform: definition.platform, applyRequested: apply, state: 'descriptor' as string };
  if (!parsed.values['dry-run']) {
    await writeServiceText(definition.native, definition.content);
    if (apply) {
      await fs.mkdir(path.dirname(definition.registration), { recursive: true, mode: 0o700 });
      await writeServiceText(definition.registration, definition.content);
      let manager;
      if (paths.platform === 'darwin') manager = await runProgram('launchctl', ['bootstrap', `gui/${process.getuid?.() ?? 0}`, definition.registration]);
      else if (paths.platform === 'linux') {
        // The disposable episode and a custom XDG_CONFIG_HOME can put the unit
        // outside the manager's own search path. `link` makes that absolute
        // unit path discoverable without copying it into a user directory.
        const linked = await runProgram('systemctl', ['--user', 'link', definition.registration]);
        if (linked.code) manager = linked;
        else {
          const reloaded = await runProgram('systemctl', ['--user', 'daemon-reload']);
          manager = reloaded.code ? reloaded : await runProgram('systemctl', ['--user', 'enable', '--now', `${definition.label}.service`]);
        }
      } else manager = await runProgram('schtasks.exe', ['/Create', '/TN', definition.label, '/XML', definition.registration, '/F']);
      unit.state = manager.code === 0 ? 'registered' : 'pending';
      (unit as Record<string, unknown>).manager = manager;
    }
    await writeFoundationJson(definition.metadata, unit);
  }
  return result({ service: { ...unit, file: definition.metadata } });
}

export async function restartCommand(args: string[]) {
  const ifStale = args.includes('--if-stale');
  const stopSessions = args.includes('--stop-sessions');
  const asJson = args.includes('--json');
  const stateIndex = args.indexOf('--state-dir'), profileIndex = args.indexOf('--profile');
  let state = stateIndex >= 0 && args[stateIndex + 1] ? path.resolve(args[stateIndex + 1]!) : foundationPaths().state;
  if (stateIndex < 0 && profileIndex >= 0) {
    const profile = args[profileIndex + 1];
    const profiles = await readFoundationJson<Record<string, { state?: string }>>(path.join(foundationPaths().config, 'profiles.json'), {});
    state = profiles[profile ?? '']?.state ? path.resolve(profiles[profile ?? '']!.state!) : state;
  }

  const currentStatus = (await serviceStatus(state)).status as {
    running: boolean;
    staleBuild?: boolean;
    pid?: number;
    url?: string;
    currentBuildId?: string;
  };
  if (ifStale) {
    if (!currentStatus.running) {
      if (asJson) json({ restarted: false, reason: 'not-running', state });
      else process.stdout.write(`Rho is not running for ${state}; nothing to restart.\n`);
      return 0;
    }
    if (!currentStatus.staleBuild) {
      if (asJson) json({ restarted: false, reason: 'current', state, pid: currentStatus.pid ?? null, buildId: currentStatus.currentBuildId ?? null });
      else process.stdout.write(`Rho for ${state}${currentStatus.pid ? ` (pid ${currentStatus.pid})` : ''} is already running the current build (${currentStatus.currentBuildId ?? 'current'}).\n`);
      return 0;
    }
  }

  const stopArgs = ['--stop', ...(stopSessions ? ['--stop-sessions'] : []), '--state-dir', state];
  const stopCode = await new Promise<number>(resolve => {
    const child = spawn(process.execPath, [currentCli, ...stopArgs], { stdio: asJson ? ['ignore', 'pipe', 'pipe'] : 'inherit', windowsHide: true });
    child.on('close', code => resolve(code ?? 1));
  });
  if (currentStatus.running && stopCode !== 0) {
    if (asJson) json({ restarted: false, reason: 'stop-failed', state, code: stopCode });
    return stopCode;
  }

  const startArgs: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (['--background', '--if-stale', '--stop-sessions', '--json'].includes(arg)) continue;
    if (arg === '--state-dir') { i += 1; continue; }
    startArgs.push(arg);
  }
  const startOut = await new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    const child = spawn(process.execPath, [currentCli, '--background', ...startArgs, '--state-dir', state], {
      stdio: asJson ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      windowsHide: true,
    });
    let stdout = '', stderr = '';
    child.stdout?.on('data', chunk => { stdout += chunk; });
    child.stderr?.on('data', chunk => { stderr += chunk; });
    child.on('close', code => resolve({ code: code ?? 1, stdout, stderr }));
  });
  if (asJson) {
    const after = (await serviceStatus(state)).status as { pid?: number; url?: string; currentBuildId?: string };
    json({
      restarted: startOut.code === 0,
      state,
      ...(currentStatus.pid ? { previousPid: currentStatus.pid } : {}),
      ...(after.pid ? { pid: after.pid } : {}),
      ...(after.url ? { url: after.url } : {}),
      ...(after.currentBuildId ? { buildId: after.currentBuildId } : {}),
      ...(startOut.code !== 0 && startOut.stderr.trim() ? { error: startOut.stderr.trim() } : {}),
    });
  }
  process.exitCode = startOut.code;
  return startOut.code;
}

const psUsage = `Inspect or prune running and historical Rho processes on this machine:
  rho ps [--json] [--no-os-scan] [--scope DIR]
  rho ps --prune [--dry-run | --apply] [--include-detached] [--json] [--no-os-scan] [--scope DIR]

Read-only by default: never wakes any Core Host, R/Python kernel, or Agent process.
--prune previews orphaned processes, stale registry/lease records, and dead kernel sockets;
pass --apply to stop orphaned processes and remove stale records/sockets.
`;

async function psCommand(args: string[]) {
  const parsed = parseArgs({
    args,
    allowPositionals: false,
    options: {
      json: { type: 'boolean' },
      prune: { type: 'boolean' },
      apply: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      'include-detached': { type: 'boolean' },
      'no-os-scan': { type: 'boolean' },
      scope: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (parsed.values.help) { process.stdout.write(psUsage); return 0; }
  const paths = foundationPaths();
  const options = {
    scanOs: !parsed.values['no-os-scan'],
    ...(parsed.values.scope ? { pathPrefix: path.resolve(parsed.values.scope) } : {}),
  };
  if (parsed.values.prune || parsed.values.apply || parsed.values['dry-run']) {
    const apply = Boolean(parsed.values.apply) && !parsed.values['dry-run'];
    const result = await pruneRhoProcesses(paths, {
      ...options,
      apply,
      includeDetached: Boolean(parsed.values['include-detached']),
    });
    if (parsed.values.json) {
      json(result);
    } else if (!result.candidates.length) {
      process.stdout.write('Nothing to prune: no orphaned Rho processes, stale records, or dead kernel sockets found.\n');
    } else if (result.dryRun) {
      process.stdout.write(`Dry run: ${result.candidates.length} item(s) eligible for pruning:\n`);
      for (const item of result.candidates) {
        process.stdout.write(`  [${item.kind}]${item.pid ? ` pid ${item.pid}${item.childPid ? ` (child ${item.childPid})` : ''}` : ''} ${item.target} — ${item.reason}\n`);
      }
      process.stdout.write('Run with --prune --apply to stop orphaned processes and remove stale records/sockets.\n');
    } else {
      for (const item of result.applied) {
        process.stdout.write(`  [${item.result ?? 'done'}] ${item.kind}${item.pid ? ` pid ${item.pid}` : ''} ${item.target}${item.method ? ` (${item.method})` : ''}${item.detail ? ` — ${item.detail}` : ''}\n`);
      }
      process.stdout.write(`Pruned ${result.applied.filter(i => i.result === 'stopped' || i.result === 'removed').length} of ${result.candidates.length} item(s).\n`);
    }
    return result.applied.some(i => i.result === 'failed') ? 1 : 0;
  }
  const report = await inspectRhoProcesses(paths, options);
  if (parsed.values.json) json(report);
  else process.stdout.write(formatProcessTable(report));
  return 0;
}

const pathsUsage = `Inspect Rho's foundation directories or a project's canonical path map (cold read; starts no service or kernel):
  rho paths
  rho paths --project [FOLDER] [--state-dir DIR] [--json]
  rho paths FOLDER [--state-dir DIR] [--json]
`;

async function pathsCommand(args: string[]) {
  if (!args.length) {
    json(await reportFoundationPaths(foundationPaths()));
    return 0;
  }
  const normalized: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    normalized.push(arg);
    if (arg === '--project' && (!args[i + 1] || args[i + 1]!.startsWith('-'))) {
      normalized.push('.');
    }
  }
  const parsed = parseArgs({
    args: normalized,
    allowPositionals: true,
    options: {
      project: { type: 'string' },
      'state-dir': { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (parsed.values.help) { process.stdout.write(pathsUsage); return 0; }
  const target = parsed.values.project ?? parsed.positionals[0];
  if (!target) {
    json(await reportFoundationPaths(foundationPaths()));
    return 0;
  }
  const asked = path.resolve(target);
  const folder = await fs.realpath(asked).catch(() => null);
  if (!folder) return fail(`Project folder does not exist: ${asked}`);
  const discovered = await discoverProjectRecord(folder, parsed.values['state-dir']);
  const record = discovered
    ? {
        id: discovered.id,
        root: discovered.root,
        name: discovered.name,
        ...(discovered.workspace ? { workspace: true } : {}),
        sources: (discovered.sources ?? []).map(s => ({ id: s.id, name: s.name || path.basename(s.root) || s.root, root: s.root })),
      }
    : { id: 'unregistered', root: folder, name: path.basename(folder) || 'Project', sources: [] };
  const layout = await coldRecords({ root: record.root });
  const summary = await describeProjectPaths(record, {
    readPlaces: root => readKernelPlacesCold(root, ownerMetadata(root, layout, 'kernel')),
  }).finally(() => layout?.store.close());
  const payload = {
    registered: Boolean(discovered),
    stateDir: discovered?.stateDir ?? null,
    matchedVia: discovered?.matchedVia ?? null,
    ...(discovered?.matchedSource ? { matchedSource: { ...discovered.matchedSource, alias: '@' + discovered.matchedSource.id } } : {}),
    ...summary,
  };
  if (parsed.values.json) {
    json(payload);
    return 0;
  }
  const lines: string[] = [
    `Project: ${summary.name} (${payload.registered ? summary.projectId : 'unregistered'})`,
    `Kind:    ${summary.kind}${summary.kind === 'managed-workspace' ? ' (Rho-managed workspace; not a user-chosen folder)' : ''}`,
    `Root:    ${summary.root}${summary.rootExists ? '' : ' [missing on disk]'}`,
    `Notes:   ${summary.notesPath} (relative to root)`,
  ];
  if (payload.matchedVia === 'source' && payload.matchedSource) {
    lines.push(`Matched: via attached source ${payload.matchedSource.alias} (${payload.matchedSource.root})`);
  }
  if (summary.sources.length) {
    lines.push('Sources:');
    for (const s of summary.sources) {
      lines.push(`  ${s.alias}  ${s.name} -> ${s.root} [${s.status}]`);
    }
  } else {
    lines.push('Sources: (none)');
  }
  if (summary.remotePlaces.length) {
    lines.push('Remote places:');
    for (const rp of summary.remotePlaces) {
      const def = rp.defaultFor.length ? ` [default: ${rp.defaultFor.join(', ')}]` : '';
      lines.push(`  ${rp.placeId}  ${rp.label} (${rp.via}: ${rp.destination}) -> ${rp.folder}${def}`);
    }
  } else {
    lines.push('Remote places: (none)');
  }
  lines.push(`Rule:    ${summary.conventions.sourceAddressing}`);
  process.stdout.write(lines.join('\n') + '\n');
  return 0;
}

export async function foundationCli(command: string, args: string[]) {
  try {
    if (command === 'ps') return psCommand(args);
    if (command === 'install') return installCommand(args);
    if (command === 'uninstall') return uninstallCommand(args);
    if (command === 'versions') return versionsCommand(args);
    if (command === 'upgrade') return upgradeCommand(args);
    if (command === 'migrate') return migrateCommand(args);
    if (command === 'profile') return profileCommand(args);
    if (command === 'config') return configCommand(args);
    if (command === 'cache') return cacheCommand(args);
    if (command === 'logs') return logsCommand(args);
    if (command === 'host') return hostCommand(args);
    if (command === 'service') return serviceCommand(args);
    if (command === 'paths') return pathsCommand(args);
    if (command === 'doctor') {
      const parsed = parseArgs({ args, options: { repair: { type: 'boolean' }, 'refresh-skills': { type: 'boolean' }, stub: { type: 'boolean' }, full: { type: 'boolean' }, 'check-update': { type: 'boolean' }, scan: { type: 'boolean' }, json: { type: 'boolean' }, bundle: { type: 'string' } } });
      if (parsed.values.stub && parsed.values.full) return fail('Choose either --stub or --full with --refresh-skills, not both.', 2);
      const refreshMode = parsed.values.full ? 'full' : parsed.values.stub ? 'stub' : undefined;
      const doctorOpts = { scan: !!parsed.values.scan, checkUpdate: !!parsed.values['check-update'] };
      const result = parsed.values.repair
        ? await (await import('./foundation.js')).repairFoundation(foundationPaths())
        : parsed.values['refresh-skills']
          ? { refreshed: (await refreshInstalledRhoSkills(foundationPaths(), refreshMode ? { mode: refreshMode } : {})).refreshed, report: await doctorFoundation(foundationPaths(), doctorOpts) }
          : await doctorFoundation(foundationPaths(), doctorOpts);
      const diagnosis = 'report' in result ? result.report : result;
      if (parsed.values.bundle) {
        const redact = (value: unknown, key = ''): unknown => {
          if (/token|secret|password|credential|api.?key|authorization/i.test(key)) return '[redacted]';
          if (Array.isArray(value)) return value.map(item => redact(item));
          if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, item]) => [name, redact(item, name)]));
          return value;
        };
        await writeFoundationJson(path.resolve(parsed.values.bundle), { schemaVersion: 1, product: 'Rho', generatedAt: new Date().toISOString(), doctor: redact(result) });
      }
      if (parsed.values.json) json(result);
      else for (const item of diagnosis.checks) process.stdout.write(`${item.state.padEnd(7)} ${item.id} ${item.detail}${item.remedy ? ` Remedy: ${item.remedy}` : ''}\n`);
      return diagnosis.ok ? 0 : 1;
    }
    return fail(`Unknown foundation command ${command}.`);
  } catch (error) { return fail(messageOf(error)); }
}
