import * as fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import type { TerminalRemoteLaunch } from '@rho-workspace/plugin-console';
import { requireThat } from '@rho-workspace/plugin-contracts';
import { localBrowserId } from '../../browser-access.js';
import { detectHoploomBinary } from '../../local-apps.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

const sshDestinationPattern = /^(?!-)[A-Za-z0-9._@:[\]-]{1,200}$/;
const hoploomAliasPattern = /^(?!-)[A-Za-z0-9._:@/-]{1,128}$/;

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    const st = await fs.stat(filePath);
    if (!st.isFile()) return false;
    await fs.access(filePath, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function resolveProgram(name: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const trimmed = name.trim();
  if (!trimmed) return null;
  if (path.isAbsolute(trimmed) || trimmed.includes(path.sep) || trimmed.includes('/')) {
    const resolved = path.resolve(trimmed);
    return (await isExecutableFile(resolved)) ? resolved : null;
  }
  const isWin = process.platform === 'win32';
  const names = isWin && !path.extname(trimmed) ? [trimmed + '.exe', trimmed + '.cmd', trimmed] : [trimmed];
  for (const dir of (env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    for (const candidate of names) {
      const full = path.join(dir, candidate);
      if (await isExecutableFile(full)) return full;
    }
  }
  return null;
}

const shellQuote = (text: string) => "'" + text.replace(/'/g, `'\\''`) + "'";

async function resolveRemoteTerminalLaunch(input: {
  via: 'hoploom' | 'serverctl' | 'ssh';
  host: string;
  label: string;
  placeId?: string;
  folder?: string;
  configuredHoploom?: string;
  configuredSsh?: string;
}): Promise<TerminalRemoteLaunch> {
  const host = input.host.trim();
  if (input.via === 'ssh') {
    requireThat(sshDestinationPattern.test(host), 'invalid', 'Enter a valid SSH host or destination (cannot start with "-").');
    const sshName = input.configuredSsh?.trim() || 'ssh';
    const program = await resolveProgram(sshName);
    requireThat(program, 'unavailable', `${sshName} was not found on this machine.`);
    const cleanFolder = input.folder?.trim() ?? '';
    let args: string[];
    if (cleanFolder && cleanFolder !== '~' && cleanFolder !== '~/') {
      requireThat(!/[\x00-\x1f\x7f]/.test(cleanFolder), 'invalid', 'Remote folder contains invalid control characters.');
      const folderExpr = cleanFolder.startsWith('~/')
        ? '"$HOME"/' + shellQuote(cleanFolder.slice(2))
        : shellQuote(cleanFolder);
      const remoteCmd = `cd -- ${folderExpr} 2>/dev/null || true; exec "\${SHELL:-/bin/sh}" -l`;
      args = ['-tt', '--', host, remoteCmd];
    } else {
      args = ['-tt', '--', host];
    }
    return {
      via: 'ssh',
      host,
      label: input.label.trim() || host,
      ...(input.placeId ? { placeId: input.placeId } : {}),
      ...(cleanFolder ? { folder: cleanFolder } : {}),
      program: program!,
      args,
    };
  }

  requireThat(hoploomAliasPattern.test(host), 'invalid', 'Enter a valid Hoploom host alias (cannot start with "-").');
  const configured = input.configuredHoploom?.trim();
  const program =
    (configured ? await resolveProgram(configured) : null)
    ?? (await detectHoploomBinary(configured))
    ?? (input.via === 'serverctl' ? await resolveProgram('serverctl') : null);
  requireThat(
    program,
    'unavailable',
    'Hoploom was not found on this machine. Install Hoploom or configure an SSH server.',
  );
  const cleanFolder = input.folder?.trim() ?? '';
  return {
    via: input.via,
    host,
    label: input.label.trim() || host,
    ...(input.placeId ? { placeId: input.placeId } : {}),
    ...(cleanFolder ? { folder: cleanFolder } : {}),
    program: program!,
    args: ['connect', host],
  };
}

export async function consoleEvents(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const runner = this.hosts.consoleFor(p);
  return await runner.events(b.limit);
}

export async function consoleList(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const runner = this.hosts.consoleFor(p);
  return await runner.list(b.limit);
}

export async function consoleOutput(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const runner = this.hosts.consoleFor(p);
  return await runner.output(b.commandId, b.offset, b.maxBytes);
}

export async function consoleRun(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Console commands run with the shell of the person at this machine. Open Rho in a browser on this machine.',
  );
  await capabilities.assertAvailable(method, principal);
  const runner = this.hosts.consoleFor(p);
  return { command: await runner.run({ command: b.command, cwd: b.cwd, changeId: b.changeId, by: principal.id }) };
}

export async function consoleStop(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Console commands run with the shell of the person at this machine. Open Rho in a browser on this machine.',
  );
  await capabilities.assertAvailable(method, principal);
  const runner = this.hosts.consoleFor(p);
  return { command: await runner.stop(b.commandId, principal.id) };
}

export async function consoleTerminalClose(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  const person = principal.id === localBrowserId;
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.terminalsFor(p);
  requireThat(
    person || host.list().terminals.find((t) => t.terminalId === b.terminalId)?.by === principal.id,
    'unauthorized',
    'An Agent closes only the terminals it opened. Ask the person to close this one.',
  );
  return host.close(b.terminalId);
}

export async function consoleTerminalCommands(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.terminalsFor(p);
  return host.commandList(b.limit, b.offset);
}

export async function consoleTerminalList(this: ServicePorts, { method, principal, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.terminalsFor(p);
  return host.list();
}

export async function consoleTerminalOpen(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.terminalsFor(p);
  const placeId = typeof b.placeId === 'string' && b.placeId.trim() ? b.placeId.trim() : undefined;
  const rawHost = typeof b.host === 'string' && b.host.trim() ? b.host.trim() : undefined;
  const requestedVia = b.via === 'hoploom' || b.via === 'serverctl' || b.via === 'ssh' ? b.via : undefined;
  const requestedLabel = typeof b.label === 'string' && b.label.trim() ? b.label.trim() : undefined;

  let remote: TerminalRemoteLaunch | undefined;
  if (placeId) {
    requireThat(!rawHost, 'invalid', 'Specify either placeId or host, not both.');
    const places = await this.hosts.readPlaces(p);
    const place = places.places.find((item) => item.placeId === placeId);
    requireThat(place, 'not_found', `Server ${placeId} is not registered in this project.`);
    remote = await resolveRemoteTerminalLaunch({
      via: place.via,
      host: place.destination,
      label: requestedLabel ?? place.label,
      placeId: place.placeId,
      folder: place.folder,
      configuredHoploom: this.config.hoploom ?? this.config.serverctl,
      configuredSsh: this.config.ssh,
    });
  } else if (rawHost) {
    requireThat(
      principal.id === localBrowserId,
      'unauthorized',
      'Only the person at this machine can open a terminal on an unregistered host. Register the server in this project first.',
    );
    remote = await resolveRemoteTerminalLaunch({
      via: requestedVia ?? 'hoploom',
      host: rawHost,
      label: requestedLabel ?? rawHost,
      configuredHoploom: this.config.hoploom ?? this.config.serverctl,
      configuredSsh: this.config.ssh,
    });
  }
  return host.open({ cols: b.cols, rows: b.rows, cwd: b.cwd, by: principal.id, ...(remote ? { remote } : {}) });
}

export async function consoleTerminalOutput(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.terminalsFor(p);
  return host.commandOutput(b.commandId, b.offset, b.maxChars);
}

export async function consoleTerminalRead(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'The page that draws a terminal reads its raw output and sizes it. Read what it shows with console.terminal.screen.',
  );
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.terminalsFor(p);
  return await host.read(b.terminalId, b.after, b.waitMs, b.maxBytes);
}

export async function consoleTerminalResize(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'The page that draws a terminal reads its raw output and sizes it. Read what it shows with console.terminal.screen.',
  );
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.terminalsFor(p);
  return host.resize(b.terminalId, b.cols, b.rows);
}

export async function consoleTerminalScreen(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.terminalsFor(p);
  return await host.screen(b.terminalId, { after: b.after, waitMs: b.waitMs, lines: b.lines });
}

export async function consoleTerminalWrite(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.terminalsFor(p);
  return host.write(b.terminalId, b.data, principal.id);
}
