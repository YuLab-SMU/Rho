import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, requireThat } from '@rho-workspace/plugin-contracts';
import { checkServiceBuildFreshness, processBuildStamp } from './build-stamp.js';
import { defaultProjectFolder, foundationPathsForState } from './foundation.js';
import type { LocalApps } from './local-apps.js';
import type { LocalMcpSourceId } from './local-mcp/types.js';
import { inspectRhoProcesses, pruneRhoProcesses, stopRhoProcessByPid } from './processes.js';

const routes = [
  { group: 'apps', limit: 16384, scope: 'Embedded local apps belong to the person at this machine.',
    invalid: 'Local app requests use a same-origin JSON POST without URL credentials.' },
  { group: 'mcp', limit: 65536, scope: 'Local MCP server management belongs to the person at this machine.',
    invalid: 'MCP management requests use a same-origin JSON POST without URL credentials.' },
  { group: 'processes', limit: 4096, scope: 'Process inspection and management belong to the person at this machine.',
    invalid: 'Process requests use a same-origin JSON POST without URL credentials.' },
  { group: 'projects', limit: 4096, scope: 'Default project folder settings belong to the person at this machine.',
    invalid: 'Project default requests use a same-origin JSON POST without URL credentials.' },
  { group: 'notes', limit: 65536, scope: 'Sticky note AI organization belongs to the person at this machine.',
    invalid: 'Sticky note requests use a same-origin JSON POST without URL credentials.' },
] as const;

export function managementRoute(pathname: string) {
  for (const route of routes) {
    const prefix = '/api/browser/' + route.group + '/';
    if (pathname.startsWith(prefix)) return { ...route, action: pathname.slice(prefix.length) };
  }
}

type Body = Record<string, unknown>;
type Timeout = (ms: number) => void;

export async function manageProjects(action: string, config: { root: string }) {
  if (action === 'defaults') {
    const info = await defaultProjectFolder(config.root);
    return { root: info.root, label: info.label };
  }
  requireThat(false, 'not_found', 'Unknown project management action.');
}

export async function manageApps(action: string, body: Body, apps: LocalApps, projectRoot: () => Promise<string | undefined>, timeout: Timeout) {
  if (action === 'list') return { apps: await apps.list() };
  if (action === 'open' || action === 'stop' || action === 'remove') {
    requireThat(typeof body.id === 'string' && body.id.trim().length > 0, 'invalid', 'App id is required.');
    if (action === 'stop') return apps.stop(body.id);
    if (action === 'remove') return apps.removeCustom(body.id);
    timeout(30000);
    return apps.open(body.id, { projectRoot: await projectRoot(), restart: Boolean(body.restart) });
  }
  if (action === 'save') {
    return apps.saveCustom({
      ...(typeof body.id === 'string' && body.id ? { id: body.id } : {}),
      name: String(body.name ?? ''),
      url: String(body.url ?? ''),
      ...(typeof body.command === 'string' ? { command: body.command } : {}),
      ...(typeof body.cwd === 'string' ? { cwd: body.cwd } : {}),
      ...(typeof body.icon === 'string' ? { icon: body.icon } : {}),
      ...(typeof body.description === 'string' ? { description: body.description } : {}),
    });
  }
  requireThat(false, 'not_found', 'Unknown local app action.');
}

export async function manageMcp(action: string, body: Body, projectRoot: string | undefined, write: <T>(fn: () => Promise<T>) => Promise<T>, timeout: Timeout) {
  const { localMcpLimits, listLocalMcpServers, saveLocalMcpServer, toggleLocalMcpServer,
    removeLocalMcpServer, syncLocalMcpServer, testLocalMcpServer } = await import('./local-mcp.js');
  const opts = { ...(projectRoot ? { projectRoot } : {}), limits: localMcpLimits };
  if (action === 'list') return listLocalMcpServers(opts);
  const version = typeof body.expectedVersion === 'string' ? { expectedVersion: body.expectedVersion } : {};
  const name = body.name, enabled = body.enabled;
  if (action === 'save') {
    const envMap = body.env && typeof body.env === 'object' && !Array.isArray(body.env) ? body.env as Record<string, string | null> : undefined;
    const headersMap = body.headers && typeof body.headers === 'object' && !Array.isArray(body.headers) ? body.headers as Record<string, string | null> : undefined;
    return write(() => saveLocalMcpServer({
      ...version,
      sourceId: String(body.sourceId ?? '') as LocalMcpSourceId,
      name: String(body.name ?? ''),
      ...(typeof body.previousName === 'string' && body.previousName ? { previousName: body.previousName } : {}),
      transport: (body.transport === 'http' || body.transport === 'sse' ? body.transport : 'stdio'),
      ...(typeof body.command === 'string' ? { command: body.command } : {}),
      ...(Array.isArray(body.args) ? { args: body.args.map((a: unknown) => String(a)) } : {}),
      ...(typeof body.url === 'string' ? { url: body.url } : {}),
      ...(typeof body.cwd === 'string' ? { cwd: body.cwd } : {}),
      ...(typeof enabled === 'boolean' ? { enabled } : {}),
      ...(envMap ? { env: envMap } : {}),
      ...(headersMap ? { headers: headersMap } : {}),
    }, opts));
  }
  if (action === 'toggle') {
    requireThat(typeof body.sourceId === 'string' && typeof name === 'string' && typeof enabled === 'boolean', 'invalid', 'sourceId, name and enabled are required.');
    return write(() => toggleLocalMcpServer({
      ...version,
      sourceId: body.sourceId as LocalMcpSourceId,
      name,
      enabled,
    }, opts));
  }
  if (action === 'remove') {
    requireThat(typeof body.sourceId === 'string' && typeof name === 'string', 'invalid', 'sourceId and name are required.');
    return write(() => removeLocalMcpServer({
      ...version,
      sourceId: body.sourceId as LocalMcpSourceId,
      name,
    }, opts));
  }
  if (action === 'sync') {
    requireThat(typeof body.fromSourceId === 'string' && typeof body.toSourceId === 'string' && typeof name === 'string', 'invalid', 'fromSourceId, toSourceId and name are required.');
    return write(() => syncLocalMcpServer({
      ...version,
      ...(typeof body.fromVersion === 'string' ? { fromVersion: body.fromVersion } : {}),
      fromSourceId: body.fromSourceId as LocalMcpSourceId,
      toSourceId: body.toSourceId as LocalMcpSourceId,
      name,
      ...(typeof body.targetName === 'string' && body.targetName ? { targetName: body.targetName } : {}),
    }, opts));
  }
  if (action === 'test') {
    requireThat(typeof body.sourceId === 'string' && typeof name === 'string', 'invalid', 'sourceId and name are required.');
    timeout(20000);
    return testLocalMcpServer({
      sourceId: body.sourceId as LocalMcpSourceId,
      name,
    }, opts);
  }
  requireThat(false, 'not_found', 'Unknown local MCP action.');
}

export async function manageProcesses(action: string, body: Body, config: { stateDir: string; root: string }, url: string, reply: (value: unknown) => void) {
  const stateDir = path.resolve(config.stateDir);
  const paths = foundationPathsForState(config.stateDir, config.root);
  const options = typeof body.scanOs === 'boolean' ? { scanOs: body.scanOs } : {};
  const current = { currentPid: process.pid, currentStateDir: stateDir, currentUrl: url };
  if (action === 'runtime') {
    const running = await processBuildStamp();
    const conn = await readJson<{ pid?: unknown; version?: unknown; buildId?: unknown; gitCommit?: unknown; pluginsCommit?: unknown; origin?: unknown; packageRoot?: unknown; startedAt?: unknown } | null>(path.join(stateDir, 'connection.json'), null);
    const lock = await readJson<{ pid?: number; startedAt?: string; process?: string } | null>(path.join(stateDir, 'service.lock'), null);
    const freshness = await checkServiceBuildFreshness(stateDir, {
      ...conn,
      pid: process.pid,
      version: running.version,
      buildId: running.buildId,
      gitCommit: running.gitCommit,
      pluginsCommit: running.pluginsCommit,
      origin: running.origin,
      packageRoot: running.packageRoot,
    }, lock);
    reply({
      pid: process.pid,
      url,
      stateDir,
      version: running.version,
      buildId: running.buildId,
      gitCommit: running.gitCommit,
      pluginsCommit: running.pluginsCommit,
      origin: running.origin,
      packageRoot: running.packageRoot,
      startedAt: freshness.startedAt ?? null,
      staleBuild: freshness.staleBuild,
      originMismatch: freshness.originMismatch,
      currentVersion: freshness.currentVersion,
      currentBuildId: freshness.currentBuildId,
      currentGitCommit: freshness.currentGitCommit,
      plugins: running.plugins,
    });
    return;
  }
  if (action === 'list') {
    reply({ ...await inspectRhoProcesses(paths, options), ...current });
    return;
  }
  if (action === 'prune') {
    if (body.pid !== undefined) {
      requireThat(typeof body.pid === 'number' && Number.isInteger(body.pid) && body.pid > 1, 'invalid', 'pid must be a positive integer.');
      const result = await stopRhoProcessByPid(paths, body.pid, options);
      reply({
        dryRun: false, generatedAt: new Date().toISOString(),
        candidates: [result.action], applied: [result.action], stopped: result.stopped,
        report: { ...result.report, ...current },
      });
      return;
    }
    const result = await pruneRhoProcesses(paths, {
      apply: Boolean(body.apply), includeDetached: Boolean(body.includeDetached), ...options,
    });
    reply({ ...result, report: { ...result.report, ...current } });
    return;
  }
  requireThat(action === 'restart', 'not_found', 'Unknown process management action.');
  const ifStale = Boolean(body.ifStale);
  const stopSessions = Boolean(body.stopSessions);
  const conn = await readJson<{ pid?: unknown; version?: unknown; buildId?: unknown; startedAt?: unknown } | null>(path.join(stateDir, 'connection.json'), null);
  const lock = await readJson<{ pid?: number; startedAt?: string } | null>(path.join(stateDir, 'service.lock'), null);
  const freshness = await checkServiceBuildFreshness(stateDir, conn, lock);
  if (ifStale && !freshness.staleBuild) {
    reply({ restarting: false, reason: 'current', previousPid: process.pid, stateDir, url, buildId: freshness.currentBuildId });
    return;
  }
  const cliScript = fileURLToPath(new URL('./cli.js', import.meta.url));
  const hasCli = await fs.stat(cliScript).then(s => s.isFile(), () => false);
  requireThat(hasCli && !!conn, 'condition', 'This Rho service was not started with a managed state file and cannot self-restart here. Restart it from your terminal.');
  reply({ restarting: true, previousPid: process.pid, stateDir, url, buildId: freshness.currentBuildId });
  const restartArgs = [cliScript, 'restart', ...(ifStale ? ['--if-stale'] : []), ...(stopSessions ? ['--stop-sessions'] : []), '--state-dir', stateDir, '--root', path.resolve(config.root)];
  setTimeout(() => {
    const child = spawn(process.execPath, restartArgs, { stdio: 'ignore', detached: true, windowsHide: true });
    child.unref();
  }, 80).unref();
}
