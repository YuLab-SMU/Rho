import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { RhoClient } from './client.js';
import { defaultProjectsDirectory, defaultStateDirectory } from './agent-connect.js';
import { connection, holds, lockRecord, openInBrowser, processAlive, rhoCommand, startInBackground, warnIfStaleService } from './background.js';
import { checkServiceBuildFreshness } from './build-stamp.js';
import { findProject, grantReply } from './connect-cli.js';
import { running } from './running.js';

// `rho open` is what a person means by "start this project with Rho": Rho running, this folder one
// of its projects, and the folder's page open in their browser. Agents asked to do that spent
// minutes finding the commands, restarted Rho on a parent folder that listed every sibling, or
// registered the folder through a grant; the person was rarely told that Rho is a browser page.

const startOptions = ['root', 'agent-backend', 'acp-command', 'rscript', 'python', 'claude', 'codex', 'core', 'port', 'example', 'plugins', 'limits', 'ssh', 'hoploom', 'serverctl'] as const;
export const openUsage = `Open a local folder or remote SSH folder in Rho, in the browser on this machine, and start Rho first when it is not running:
  rho open [FOLDER | ssh://[user@]host[:port]/path] [--state-dir SERVICE_STATE] [--no-browser] [--no-check] [--setup SCRIPT] [--json] [START_OPTIONS]
FOLDER is the local folder to work in (the current folder without it); it stays where it is.
An ssh:// URI mounts a local workspace bound to that remote server folder as its persistent compute Place (zero remote Node required; sessions survive SSH disconnects).
Rho uses the running Rho that already has it as a project, else the one for --state-dir (the platform default
without it), started in the background when it is not running: with ~/.rho as its projects folder
unless --root is given. A no-flag quick start silently adopts existing ~/Rho/projects entries.
START_OPTIONS such as --agent-backend codex-acp or --rscript PATH still apply.
The reply says what to tell the person and how an Agent works in the project.
`;
export const removeUsage = `Take one or more folders off Rho's list of projects. The folder, its files and the records Rho keeps in it
stay as they are, and rho open FOLDER lists it again as it was:
  rho remove [FOLDER ...] [--stop] [--state-dir SERVICE_STATE] [--json]
  rho remove --missing [--stop] [--state-dir SERVICE_STATE] [--json]
FOLDER is the project's own folder (the current folder without it); one that is no longer on disk
is named by the path it had. Pass multiple folders, or --missing to remove every registered project
whose folder no longer exists on disk. Work Rho runs in the project (an Agent answering, live sessions,
terminals, running commands) is counted first, and then nothing is stopped or removed; --stop
stops each as the person's and removes the project once all have ended. This is the person's
command: an Agent runs it only when the person asked for that project to be removed.
`;
export const toolUsage = `Call Rho's Agent tools from a shell, for an Agent whose client cannot load Rho's MCP server
in this session (most load MCP servers only when a session starts):
  rho tool index|resolve|call|read|graph_read|visual_read|kernel_run [INPUT_JSON | -] --as NAME [--project FOLDER] [--out IMAGE_FILE] [--state-dir SERVICE_STATE]
  rho tool skills [SKILL_ID] --as NAME [--project FOLDER] [--state-dir SERVICE_STATE]
                                             list or read canonical Rho & plugin operation Skills
  rho tool list --as NAME                    each tool's description and input schema
INPUT_JSON is the tool's input, exactly as the MCP tool rho_index, rho_resolve, rho_call, rho_read, rho_graph_read, rho_visual_read or rho_kernel_run
takes it ("-" reads it from standard input; none is {}). For "skills", pass an optional skill id, name or URI (e.g.
rho.visual-lens, rho.capture or rho.work-graph). Pass --out FILE with visual_read (or visual.read) to save the returned multimodal image to disk.
The reply is JSON, and the exit code is 1 when it is an error. NAME and FOLDER are
those of rho connect: the same NAME keeps the same grant, so a client that also loaded the MCP server keeps working.
The usual round:
  rho tool graph_read --as NAME                              orient on work lines, stale claims and lineage
  rho tool visual_read '{"mode":"tree"}' --as NAME           inspect the live browser tab or rendered WebUI visual tree
  rho tool kernel_run '{"language":"r","code":"summary(cars)"}' --as NAME
                                                             run a Notebook cell directly with compact inline output
  rho tool skills --as NAME                                  list canonical operation Skills (rho.visual-lens, rho.capture, etc.)
  rho tool index --as NAME                                   the operations, and a catalogRef
  rho tool resolve '{"catalogRef":"…","selected":["kernel.run"]}' --as NAME
                                                             each one's contract (its ref) and rules
  rho tool call - --as NAME < input.json                     {"operation":"kernel.run","input":{…}} (auto-resolves contractRef)
`;

const quoted = (value: string) => /^[A-Za-z0-9_./:@=+,-]+$/.test(value) ? value : `"${value}"`;
const fail = (code: number, message: string) => { process.stderr.write(message.trimEnd() + '\n'); return code; };
const messageOf = (error: unknown) => { const e = error as { error?: { message?: string }; message?: string }; return e?.error?.message ?? e?.message ?? String(error); };

export interface ParsedSshTarget {
  uri: string;
  destination: string;
  host: string;
  user: string | null;
  port: number | null;
  folder: string;
  placeId: string;
  label: string;
  workspaceSlug: string;
}

const SSH_DEST_RE = /^[A-Za-z0-9_.%+@:\[\]\/][A-Za-z0-9_.%+@:\[\]\/-]{0,254}$/;
const SSH_FOLDER_RE = /^(~|~\/[^\n\0]*|\/[^\n\0]*)$/;

export function parseSshOpenTarget(raw: string): ParsedSshTarget | null {
  if (!/^ssh:\/\//i.test(raw)) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid ssh:// target: ${raw}. Expected ssh://[user@]host[:port]/path`);
  }
  if (parsed.protocol !== 'ssh:') return null;
  const host = decodeURIComponent(parsed.hostname || '');
  if (!host || host.startsWith('-') || /\s/.test(host)) {
    throw new Error(`Invalid SSH host in ${raw}.`);
  }
  const user = parsed.username ? decodeURIComponent(parsed.username) : null;
  if (user && (/[\s\0\n]/.test(user) || user.startsWith('-'))) {
    throw new Error(`Invalid SSH username in ${raw}.`);
  }
  const port = parsed.port ? Number(parsed.port) : null;
  if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new Error(`Invalid SSH port in ${raw}.`);
  }
  const rawPath = decodeURIComponent(parsed.pathname || '/');
  // Support both `ssh://host/data/proj` (/data/proj) and `ssh://host/~/proj` (~/proj).
  const folder = rawPath === '/' ? '~' : rawPath.startsWith('/~/') || rawPath === '/~' ? rawPath.slice(1) : rawPath;
  if (!SSH_FOLDER_RE.test(folder) || folder.length > 1024) {
    throw new Error(`Invalid remote folder path in ${raw}.`);
  }
  const hostPart = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const userHost = user ? `${user}@${hostPart}` : hostPart;
  const destination = port !== null ? `ssh://${userHost}:${port}` : userHost;
  if (!SSH_DEST_RE.test(destination)) {
    throw new Error(`Invalid SSH destination derived from ${raw}.`);
  }
  let placeSlug = host.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28);
  if (!placeSlug || !/^[a-z]/.test(placeSlug)) placeSlug = 'ssh-' + (placeSlug || 'host');
  if (placeSlug === 'local') placeSlug = 'ssh-local';
  const placeId = placeSlug.slice(0, 32);
  const leafRaw = folder === '~' ? 'home' : path.posix.basename(folder.replace(/\/+$/, '')) || 'root';
  const leaf = leafRaw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'remote';
  const shortHash = createHash('sha256').update(`${destination}\n${folder}`).digest('hex').slice(0, 8);
  return {
    uri: raw,
    destination,
    host,
    user,
    port,
    folder,
    placeId,
    label: user ? `${user}@${host}` : host,
    workspaceSlug: `${placeId}-${leaf}-${shortHash}`,
  };
}

export async function openCli(args: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { 'state-dir': { type: 'string' }, 'no-browser': { type: 'boolean' }, 'no-check': { type: 'boolean' }, setup: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' },
      ...Object.fromEntries(startOptions.map(name => [name, { type: 'string' as const }])) } });
  } catch (error) { return fail(2, messageOf(error) + '\n\n' + openUsage); }
  const { positionals } = parsed, values = parsed.values as Record<string, string | boolean | undefined>;
  if (values.help) { process.stdout.write(openUsage); return 0; }
  if (positionals.length > 1) return fail(2, 'Give one folder or ssh:// target; quote it if it has spaces.\n\n' + openUsage);

  let sshTarget: ParsedSshTarget | null = null;
  if (positionals[0] && /^ssh:\/\//i.test(positionals[0])) {
    try { sshTarget = parseSshOpenTarget(positionals[0]); }
    catch (error) { return fail(2, messageOf(error)); }
  }

  let folder: string | null = null;
  if (sshTarget) {
    const projectsRoot = path.resolve(typeof values.root === 'string' ? values.root : defaultProjectsDirectory());
    const localWorkspace = path.join(projectsRoot, 'remote', sshTarget.workspaceSlug);
    await fs.mkdir(localWorkspace, { recursive: true });
    const readmePath = path.join(localWorkspace, 'README.md');
    const hasReadme = await fs.stat(readmePath).then(() => true, () => false);
    if (!hasReadme) {
      await fs.writeFile(readmePath, [
        `# Remote workspace: ${sshTarget.label}`,
        '',
        `- Target URI: \`${sshTarget.uri}\``,
        `- SSH destination: \`${sshTarget.destination}\``,
        `- Remote folder: \`${sshTarget.folder}\``,
        `- Place ID: \`${sshTarget.placeId}\` (persistent zero-Node remote kernel shim enabled)`,
        '',
        'R and Python Notebook sessions run on the remote server and survive SSH disconnects.',
        'Use Servers in Studio (or `kernel.place.list` / `kernel.place.copy`) to inspect or copy remote files here.',
        '',
      ].join('\n'));
    }
    folder = await fs.realpath(localWorkspace);
  } else {
    const asked = path.resolve(positionals[0] ?? process.cwd());
    folder = await fs.realpath(asked).catch(() => null);
    if (!folder || !(await fs.stat(folder)).isDirectory()) return fail(1, `There is no folder ${asked}.`);
  }
  const given = typeof values['state-dir'] === 'string' ? path.resolve(values['state-dir']) : null;

  // The Rho that has the folder already, else the one for the state folder, started if need be.
  const search = await findProject(folder, given);
  let client: RhoClient, state: string, project: { id: string; root: string }, started = false;
  if (search.found) ({ client, state, project } = search.found);
  else {
    state = given ?? defaultStateDirectory();
    const up = search.running.find(r => path.resolve(r.state) === path.resolve(state));
    if (up) client = up.client;
    else {
      const foundConn = await connection(state);
      if (foundConn && await holds(state)) {
        const lock = await lockRecord(state);
        const recordedPid = typeof lock?.pid === 'number' ? lock.pid : typeof foundConn.pid === 'number' ? foundConn.pid : null;
        const stale = recordedPid !== null && !processAlive(recordedPid);
        return fail(1, stale
          ? `The Rho state at ${state} has a stale lock from exited process ${recordedPid}. Repair it with: ${rhoCommand} doctor --repair`
          : `The Rho for ${state} holds its state but does not answer. Inspect with: ${rhoCommand} --status --state-dir "${state}" (or repair a stale lock with: ${rhoCommand} doctor --repair)`);
      }
      const root = path.resolve(typeof values.root === 'string' ? values.root : defaultProjectsDirectory());
      await fs.mkdir(root, { recursive: true });
      const start = [] as string[];
      if (typeof values.root === 'string' || path.resolve(root) !== path.resolve(defaultProjectsDirectory())) start.push('--root', root);
      if (given || path.resolve(state) !== path.resolve(defaultStateDirectory())) start.push('--state-dir', state);
      for (const name of startOptions) { const value = values[name]; if (name !== 'root' && typeof value === 'string') start.push('--' + name, value); }
      const code = await startInBackground(start, state, { quiet: true });
      if (code) return code;
      started = true;
      client = await RhoClient.fromFile(path.join(state, 'connection.json'));
    }
    try { project = await client.call('project.open', { path: folder }); }
    catch (error) {
      // An earlier Rho opens folders inside its projects folder only.
      const text = messageOf(error);
      return fail(1, /project-relative path|outside|escape/i.test(text)
        ? `The Rho running for ${state} cannot open ${folder}: ${text}\nIt is an earlier version, which opens folders inside its projects folder only. The person can open the folder with "Open folder…" on Rho's home page, or stop that Rho (${rhoCommand} --stop --state-dir "${state}") and run this again to start this version.`
        : `Rho could not open ${folder}: ${text}`);
    }
  }
  if (!started) await warnIfStaleService(state);

  let remoteInfo: { uri: string; destination: string; folder: string; placeId: string; check: unknown } | undefined;
  if (sshTarget) {
    const setup = typeof values.setup === 'string' ? values.setup : undefined;
    await client.call('kernel.place.set', {
      projectId: project.id,
      place: {
        placeId: sshTarget.placeId,
        label: sshTarget.label,
        via: 'ssh',
        destination: sshTarget.destination,
        folder: sshTarget.folder,
        ...(setup ? { setup } : {}),
      },
      use: { r: sshTarget.placeId, python: sshTarget.placeId },
    });
    let check: unknown = null;
    if (!values['no-check']) {
      check = await client.call('kernel.place.check', { projectId: project.id, placeId: sshTarget.placeId })
        .then((res: any) => res?.check ?? res)
        .catch(error => ({ ok: false, problem: messageOf(error) }));
    }
    remoteInfo = {
      uri: sshTarget.uri,
      destination: sshTarget.destination,
      folder: sshTarget.folder,
      placeId: sshTarget.placeId,
      check,
    };
  }

  const url = `${client.connection.url}/#project=${project.id}`;
  const browser = values['no-browser'] ? { opened: false, note: 'No browser was opened (--no-browser).' } : await openInBrowser(url);
  const log = path.join(state, 'rho.log');
  const [connInfo, lockInfo] = await Promise.all([connection(state), lockRecord(state)]);
  const freshness = await checkServiceBuildFreshness(state, connInfo, lockInfo);
  const serviceInfo = {
    reused: !started,
    pid: freshness.runningPid ?? null,
    version: freshness.runningVersion ?? freshness.currentVersion,
    buildId: freshness.runningBuildId ?? null,
    gitCommit: freshness.runningGitCommit ?? null,
    pluginsCommit: freshness.runningPluginsCommit ?? null,
    origin: freshness.runningOrigin ?? null,
    packageRoot: freshness.runningPackageRoot ?? null,
    staleBuild: freshness.staleBuild,
    originMismatch: freshness.originMismatch,
    currentVersion: freshness.currentVersion,
    currentBuildId: freshness.currentBuildId,
    currentGitCommit: freshness.currentGitCommit,
    currentPluginsCommit: freshness.currentPluginsCommit,
    currentOrigin: freshness.currentOrigin,
    currentPackageRoot: freshness.currentPackageRoot,
  };
  if (values.json) {
    process.stdout.write(JSON.stringify({ open: { url, projectId: project.id, folder: project.root, ...(remoteInfo ? { remote: remoteInfo } : {}), state, started, service: serviceInfo, browser } }) + '\n');
    return 0;
  }
  const name = path.basename(project.root);
  const serviceLabel = [
    `v${serviceInfo.version}`,
    serviceInfo.origin ?? 'unknown-origin',
    serviceInfo.buildId ? `build ${serviceInfo.buildId}` : null,
    serviceInfo.gitCommit ? `commit ${serviceInfo.gitCommit}` : null,
    serviceInfo.pid ? `pid ${serviceInfo.pid}` : null,
  ].filter(Boolean).join(', ');
  const mismatchLines = !started && (serviceInfo.staleBuild || serviceInfo.originMismatch)
    ? [
        '',
        `NOTICE: Reused an existing Rho service (${serviceLabel}) rather than this CLI installation (${serviceInfo.currentOrigin}, build ${serviceInfo.currentBuildId}${serviceInfo.currentGitCommit ? `, commit ${serviceInfo.currentGitCommit}` : ''}).`,
        `To verify this build without disturbing the existing service, start an isolated test service with a separate --state-dir and RHO_RUNNING_DIR.`,
      ]
    : [];
  process.stdout.write([
    sshTarget
      ? `Rho is open on remote target ${sshTarget.uri} (place "${sshTarget.placeId}", local workspace ${project.root}).`
      : `Rho is open on ${JSON.stringify(name)} (${project.root}).`,
    started
      ? `Rho was not running, so it was started in the background (${serviceLabel}; state ${state}, log ${log}).`
      : `Rho was already running (${serviceLabel}; state ${state}).`,
    ...mismatchLines,
    '',
    'Its page for this folder, in the browser on this machine:',
    `  ${url}`,
    browser.note,
    '',
    'Tell the person, in their language:',
    '- Rho is a workspace in their web browser, not in this chat or a terminal: the page above shows this folder, with its files, figures and tables, a live R and Python Notebook, notes, and an Agent panel where they can ask Claude Code or Codex to work while they watch.',
    '- Opening the address in a browser on this machine is all the access needed: no account, link or code. The address stays the same when Rho restarts.',
    `- Rho keeps running in the background until it is stopped: ${rhoCommand} --stop --state-dir ${quoted(state)}.`,
    '',
    'To work in this project yourself, as an Agent:',
    `- ${rhoCommand} graph digest ${quoted(project.root)}: bounded work-graph overview (work lines, stale claims, files) without waking any runtime.`,
    `- ${rhoCommand} tool index --as NAME --project ${quoted(project.root)} (or \`${rhoCommand} tool skills --as NAME\`): Rho's tools and canonical Skills from your shell, now.`,
    `- ${rhoCommand} connect ${quoted(project.root)} --as NAME: adds them to your client as an MCP server, which a new session loads.`,
    `- ${rhoCommand} capture --help: capture Paint-Settled screenshots, storyboards, motion videos or read-only replays.`,
    'Do the analysis in Rho\'s Notebook (the tools\' kernel.run) rather than a separate Rscript or python, so the person sees each step, figure and value on the page.',
  ].join('\n') + '\n');
  return 0;
}

async function runningServices(given: string | null): Promise<{ up: { client: RhoClient; state: string }[]; error?: string }> {
  const real = (place: string) => fs.realpath(place).catch(() => path.resolve(place));
  const listed = given ? [given] : [...(await running()).map(note => note.stateDirectory), defaultStateDirectory()];
  const states = [...new Map(await Promise.all(listed.map(async state => [await real(state), state] as const))).values()];
  const up: { client: RhoClient; state: string }[] = [];
  for (const state of states) {
    let client: RhoClient;
    try { client = await RhoClient.fromFile(path.join(state, 'connection.json')); }
    catch { if (given) return { up: [], error: `No Rho has run with the state folder ${state}.` }; continue; }
    try {
      await client.call('project.list', {});
      up.push({ client, state });
    } catch (error) {
      const e = error as { cause?: { code?: string }; error?: { message?: string }; message?: string };
      if (e?.cause?.code === 'ECONNREFUSED') continue;
      return { up, error: e?.error?.message ?? e?.message ?? String(error) };
    }
  }
  return { up };
}

// `rho remove` is the cross on a project's row, from a shell: the same operation, as the person
// at this machine. Only the project whose own folder is named is removed, never the one a folder
// lies in, and a folder that is gone from disk still names its project.
export async function removeCli(args: string[]): Promise<number> {
  let parsed;
  try { parsed = parseArgs({ args, allowPositionals: true, options: { 'state-dir': { type: 'string' }, stop: { type: 'boolean' }, missing: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean' } } }); }
  catch (error) { return fail(2, messageOf(error) + '\n\n' + removeUsage); }
  const { values, positionals } = parsed;
  if (values.help) { process.stdout.write(removeUsage); return 0; }
  if (values.missing && positionals.length) return fail(2, 'Do not pass folder arguments together with --missing.\n\n' + removeUsage);
  const given = values['state-dir'] ? path.resolve(values['state-dir']) : null;
  // A folder that is gone is named by the path it had, under the folder that still holds its place.
  const real = (place: string): Promise<string> => fs.realpath(place).catch(async () => { const parent = path.dirname(path.resolve(place)); return parent === path.resolve(place) ? parent : path.join(await real(parent), path.basename(place)); });
  const words = (n: Record<string, number>) => [[n.conversations, 'Agent answering', 'Agents answering'], [n.sessions, 'live session', 'live sessions'], [n.terminals, 'terminal', 'terminals'], [n.commands, 'running command', 'running commands']]
    .filter(([count]) => count).map(([count, one, many]) => `${count} ${count === 1 ? one : many}`).join(', ');

  // --missing: remove every registered project whose folder no longer exists on disk.
  if (values.missing) {
    const services = await runningServices(given);
    if (services.error) return fail(1, services.error);
    if (!services.up.length) return fail(1, `Rho is not running, and its list of projects changes only while it runs. Start it (${rhoCommand}), then run this again.`);
    const targets: { client: RhoClient; state: string; project: { id: string; root: string; name?: string } }[] = [];
    for (const up of services.up) {
      const projects = await up.client.call('project.list', {}).catch(() => []);
      for (const project of projects) {
        const exists = !project.missingRoot && await fs.stat(project.root).then(stat => stat.isDirectory(), () => false);
        if (!exists) targets.push({ ...up, project });
      }
    }
    if (!targets.length) {
      if (values.json) process.stdout.write(JSON.stringify({ removed: [] }) + '\n');
      else process.stdout.write('No registered project points to a missing folder on disk.\n');
      return 0;
    }
    const removed: { projectId: string; folder: string; state: string; stopped: Record<string, number> }[] = [];
    const refused: { projectId: string; folder: string; state: string; kind: string; message: string; running?: Record<string, number> }[] = [];
    for (const target of targets) {
      try {
        const reply = await target.client.call('project.remove', { projectId: target.project.id, ...(values.stop ? { stop: true } : {}) });
        removed.push({ projectId: reply.project.id, folder: reply.project.root, state: target.state, stopped: reply.stopped });
      } catch (error) {
        const e = (error as { error?: { kind?: string; message?: string; details?: { running?: Record<string, number> } } }).error;
        refused.push({ projectId: target.project.id, folder: target.project.root, state: target.state, kind: e?.kind ?? 'failed', message: messageOf(error), ...(e?.details?.running ? { running: e.details.running } : {}) });
      }
    }
    if (values.json) {
      process.stdout.write(JSON.stringify({ removed, ...(refused.length ? { refused } : {}) }) + '\n');
      return refused.length ? 1 : 0;
    }
    for (const item of removed) {
      process.stdout.write(`Removed missing project ${JSON.stringify(path.basename(item.folder))} (${item.folder})${words(item.stopped) ? ` (stopped ${words(item.stopped)})` : ''}.\n`);
    }
    for (const item of refused) {
      process.stderr.write(`Could not remove ${item.folder}: ${item.message}${item.running && !values.stop ? ` (re-run with --stop)` : ''}\n`);
    }
    return refused.length ? 1 : 0;
  }

  const resolveTarget = async (folderPath: string) => {
    const folder = await real(path.resolve(folderPath));
    const search = await findProject(folder, given);
    if (search.found) {
      if (await real(search.found.project.root) !== folder) {
        return { error: `${folder} lies in the project ${search.found.project.root}. Name that folder to take the project off Rho's list.` };
      }
      return { hit: search.found };
    }
    if (!search.running.length) {
      return { error: /^No Rho has run/.test(search.message) ? search.message : `Rho is not running, and its list of projects changes only while it runs. Start it (${rhoCommand}), then run this again.` };
    }
    for (const up of search.running) {
      const projects = await up.client.call('project.list', {}).catch(() => []);
      for (const project of projects) if (await real(project.root) === folder) return { hit: { ...up, project } };
    }
    return { error: `${folder} is not one of Rho's projects.` };
  };

  // Multi-folder mode: remove each listed project and report per-folder results.
  if (positionals.length > 1) {
    const removed: { projectId: string; folder: string; state: string; stopped: Record<string, number> }[] = [];
    const refused: { folder: string; kind: string; message: string; running?: Record<string, number> }[] = [];
    for (const rawFolder of positionals) {
      const resolved = await resolveTarget(rawFolder);
      if (!resolved.hit) {
        refused.push({ folder: path.resolve(rawFolder), kind: 'not_found', message: resolved.error! });
        continue;
      }
      try {
        const reply = await resolved.hit.client.call('project.remove', { projectId: resolved.hit.project.id, ...(values.stop ? { stop: true } : {}) });
        removed.push({ projectId: reply.project.id, folder: reply.project.root, state: resolved.hit.state, stopped: reply.stopped });
      } catch (error) {
        const e = (error as { error?: { kind?: string; message?: string; details?: { running?: Record<string, number> } } }).error;
        refused.push({ folder: resolved.hit.project.root, kind: e?.kind ?? 'failed', message: messageOf(error), ...(e?.details?.running ? { running: e.details.running } : {}) });
      }
    }
    if (values.json) {
      process.stdout.write(JSON.stringify({ removed, ...(refused.length ? { refused } : {}) }) + '\n');
      return refused.length ? 1 : 0;
    }
    for (const item of removed) {
      process.stdout.write(`Removed ${JSON.stringify(path.basename(item.folder))} (${item.folder})${words(item.stopped) ? ` (stopped ${words(item.stopped)})` : ''}.\n`);
    }
    for (const item of refused) {
      process.stderr.write(`Could not remove ${item.folder}: ${item.message}\n`);
    }
    return refused.length ? 1 : 0;
  }

  // Single-folder mode (preserves exact existing JSON and text contracts).
  const resolved = await resolveTarget(positionals[0] ?? process.cwd());
  if (!resolved.hit) return fail(1, resolved.error!);
  const hit = resolved.hit;
  let reply;
  try { reply = await hit.client.call('project.remove', { projectId: hit.project.id, ...(values.stop ? { stop: true } : {}) }); }
  catch (error) {
    const e = (error as { error?: { kind?: string; message?: string; details?: { running?: Record<string, number> } } }).error;
    if (values.json) { process.stdout.write(JSON.stringify({ refused: { kind: e?.kind ?? 'failed', message: messageOf(error), ...(e?.details?.running ? { running: e.details.running } : {}) } }) + '\n'); return 1; }
    if (e?.message === 'Unknown API operation.') return fail(1, `The Rho running for ${hit.state} is an earlier version, which does not remove projects. Stop it (${rhoCommand} --stop --state-dir ${quoted(hit.state)}), start this version, then run this again.`);
    if (e?.kind === 'conflict' && e.details?.running && !values.stop) return fail(1, `Rho is running work in ${hit.project.root}: ${words(e.details.running)}.\nNothing was stopped or removed. To stop each as the person's and remove the project: ${rhoCommand} remove ${quoted(hit.project.root)} --stop`);
    return fail(1, messageOf(error));
  }
  if (values.json) { process.stdout.write(JSON.stringify({ removed: { projectId: reply.project.id, folder: reply.project.root, state: hit.state, stopped: reply.stopped } }) + '\n'); return 0; }
  process.stdout.write([
    `${JSON.stringify(reply.project.name ?? path.basename(reply.project.root))} is off Rho's list of projects${words(reply.stopped) ? `, with ${words(reply.stopped)} stopped first` : ''}.`,
    `Its folder and files are as they were: ${reply.project.root}`,
    `List it again as it was: ${rhoCommand} open ${quoted(reply.project.root)}`,
  ].join('\n') + '\n');
  return 0;
}

// The tools come from Rho's own MCP server for this grant, started for one call: the same
// validation, contracts, result pages and session identity as in a client that loaded it.
export async function toolCli(args: string[]): Promise<number> {
  let parsed;
  try { parsed = parseArgs({ args, allowPositionals: true, options: { as: { type: 'string' }, project: { type: 'string' }, out: { type: 'string' }, 'state-dir': { type: 'string' }, help: { type: 'boolean' } } }); }
  catch (error) { return fail(2, messageOf(error) + '\n\n' + toolUsage); }
  const { values, positionals } = parsed;
  if (values.help || !positionals.length) { process.stdout.write(toolUsage); return values.help ? 0 : 2; }
  const tool = positionals[0]!.replace(/^rho_/, '');
  if (!['index', 'resolve', 'call', 'read', 'graph_read', 'visual_read', 'kernel_run', 'skills', 'list'].includes(tool)) return fail(2, `There is no tool ${positionals[0]}: choose index, resolve, call, read, graph_read, visual_read, kernel_run, skills or list.\n\n${toolUsage}`);
  if (positionals.length > 2) return fail(2, 'Give the input as one JSON argument, quoted, or "-" to read it from standard input.');
  const session = values.as;
  if (!session || session === 'NAME' || !/^[A-Za-z0-9._:@-]{1,128}$/.test(session)) return fail(2, 'Add --as and a short, stable name for yourself (1–128 characters from A–Z, a–z, 0–9, dot, underscore, colon, @ or hyphen), the same each time.');
  let input: unknown = {};
  const skillTarget = tool === 'skills' ? positionals[1]?.trim() : undefined;
  if (tool !== 'skills') {
    const raw = positionals[1] === '-' ? await new Promise<string>(resolve => { let text = ''; process.stdin.setEncoding('utf8').on('data', c => { text += c; }).on('end', () => resolve(text)); }) : positionals[1];
    if (raw !== undefined && raw.trim()) {
      try { input = JSON.parse(raw); } catch { return fail(2, 'The input is not JSON. Quote it for your shell, or pass "-" and write it to standard input.'); }
    }
  }
  const asked = path.resolve(values.project ?? process.cwd());
  const folder = await fs.realpath(asked).catch(() => null);
  if (!folder) return fail(1, `There is no folder ${asked}.`);
  const search = await findProject(folder, values['state-dir'] ? path.resolve(values['state-dir']) : null, { includeSources: true });
  if (!search.found) return fail(search.code, search.message);
  await warnIfStaleService(search.found.state);
  let file: string;
  try { file = (await grantReply(search.found.client, search.found.project, session)).connectionFile; }
  catch (error) { return fail(1, messageOf(error)); }

  const inputObj = input && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown>
    : null;
  // For `rho tool resolve`, default to 64 KiB pages and drain `next` cursors on the same MCP
  // subprocess (bounded to 8 pages / 256 KiB) when the caller did not pass explicit pagination.
  const autoDrainResolve = tool === 'resolve'
    && inputObj !== null
    && (inputObj.cursor === undefined || inputObj.cursor === null)
    && inputObj.maxBytes === undefined;
  const resolvePageLimit = 8;
  const resolveTotalBytesBudget = 256 * 1024;

  const version = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8')).version as string;
  const child = spawn(process.execPath, [fileURLToPath(new URL('./cli.js', import.meta.url)), '--mcp', file], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, RHO_MCP_TRANSPORT: 'cli-oneshot' },
  });
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { errors = (errors + chunk).slice(-4000); });
  const send = (message: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const reply = await new Promise<{ code: number; text: string; image?: { data: string; mimeType: string } }>(resolve => {
    let buffered = '';
    let expectedId = 2;
    let resolvePages = 0;
    let resolveTotalBytes = 0;
    const seenRefs = new Set<string>();
    const mergedItems: unknown[] = [];

    child.stdout.setEncoding('utf8').on('data', chunk => {
      buffered += chunk;
      let end;
      while ((end = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, end); buffered = buffered.slice(end + 1);
        let message: { id?: number; result?: any; error?: { message?: string } };
        try { message = JSON.parse(line); } catch { continue; }
        if (message.id === 1) {
          if (message.error) return resolve({ code: 1, text: `Rho's MCP server refused to start: ${message.error.message}` });
          send({ method: 'notifications/initialized' });
          const firstArgs = autoDrainResolve ? { ...inputObj, maxBytes: 65536 } : input;
          send(tool === 'list' ? { id: expectedId, method: 'tools/list' }
            : tool === 'skills' ? (skillTarget ? { id: expectedId, method: 'skills/get', params: { id: skillTarget, uri: skillTarget } } : { id: expectedId, method: 'skills/list', params: {} })
            : { id: expectedId, method: 'tools/call', params: { name: 'rho_' + tool, arguments: firstArgs } });
        } else if (message.id === expectedId) {
          if (message.error) return resolve({ code: 1, text: `rho_${tool} failed: ${message.error.message}` });
          if (tool === 'list') return resolve({ code: 0, text: JSON.stringify({ tools: (message.result?.tools ?? []).map((t: { name: string; description?: string; inputSchema?: unknown }) => ({ tool: t.name.replace(/^rho_/, ''), description: t.description, input: t.inputSchema })) }, null, 1) });
          if (tool === 'skills') return resolve({ code: 0, text: JSON.stringify(message.result ?? {}, null, 2) });
          const parts = Array.isArray(message.result?.content) ? message.result.content as Array<{ type?: string; text?: string; data?: string; mimeType?: string }> : [];
          const imagePart = parts.find(part => part?.type === 'image' && typeof part.data === 'string' && typeof part.mimeType === 'string');
          const text = message.result?.structuredContent && typeof message.result.structuredContent === 'object'
            ? JSON.stringify({ apiVersion: '2.0', ok: !message.result?.isError, value: message.result.structuredContent })
            : parts.map(part => part.text ?? '').join('');
          if (autoDrainResolve && !message.result?.isError) {
            try {
              const parsedReply = JSON.parse(text) as { ok?: boolean; value?: { items?: Array<{ ref?: string }>; complete?: boolean; next?: string | null; [k: string]: unknown }; [k: string]: unknown };
              if (parsedReply?.ok && parsedReply.value && Array.isArray(parsedReply.value.items)) {
                resolvePages += 1;
                resolveTotalBytes += Buffer.byteLength(text, 'utf8');
                for (const item of parsedReply.value.items) {
                  const ref = typeof item?.ref === 'string' ? item.ref : null;
                  if (ref && seenRefs.has(ref)) continue;
                  if (ref) seenRefs.add(ref);
                  mergedItems.push(item);
                }
                const nextCursor = typeof parsedReply.value.next === 'string' && parsedReply.value.next ? parsedReply.value.next : null;
                if (!parsedReply.value.complete && nextCursor && resolvePages < resolvePageLimit && resolveTotalBytes < resolveTotalBytesBudget) {
                  expectedId += 1;
                  send({ id: expectedId, method: 'tools/call', params: { name: 'rho_resolve', arguments: { ...inputObj, maxBytes: 65536, cursor: nextCursor } } });
                  continue;
                }
                if (resolvePages > 1) {
                  const mergedEnvelope = { ...parsedReply, value: { ...parsedReply.value, items: mergedItems } };
                  return resolve({ code: 0, text: JSON.stringify(mergedEnvelope) });
                }
              }
            } catch { /* fall back to raw page text */ }
          }
          return resolve({ code: message.result?.isError ? 1 : 0, text, ...(imagePart ? { image: { data: imagePart.data!, mimeType: imagePart.mimeType! } } : {}) });
        }
      }
    });
    child.on('exit', code => resolve({ code: 1, text: `Rho's MCP server ended (exit ${code}) before it replied.${errors ? '\n' + errors.trim() : ''}` }));
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'rho tool', version } } });
  });
  child.kill();
  if (reply.code && !reply.text.startsWith('{')) return fail(1, reply.text);
  let outputText = reply.text;
  if (values.out && reply.image && !reply.code) {
    const dest = path.resolve(values.out);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, Buffer.from(reply.image.data, 'base64'));
    try {
      const parsedOut = JSON.parse(outputText);
      if (parsedOut && typeof parsedOut === 'object' && parsedOut.value && typeof parsedOut.value === 'object') {
        parsedOut.value.savedImagePath = dest;
        outputText = JSON.stringify(parsedOut);
      }
    } catch { /* keep raw reply text */ }
  }
  process.stdout.write(outputText + '\n');
  if (reply.code && /"kind":"invalid"/.test(reply.text) && /(?:discovery, call or result-page schema|Invalid arguments for rho_)/.test(reply.text)) process.stderr.write(`The input does not match rho_${tool}'s schema: rho tool list --as ${session} shows it.\n`);
  return reply.code;
}
