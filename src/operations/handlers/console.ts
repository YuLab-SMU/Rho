import { requireThat } from '@rho-workspace/plugin-contracts';
import { localBrowserId } from '../../browser-access.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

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
  return host.open({ cols: b.cols, rows: b.rows, cwd: b.cwd, by: principal.id });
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
