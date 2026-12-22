import { requireThat } from '@rho-workspace/plugin-contracts';
import { localBrowserId } from '../browser-access.js';
import type { Capabilities } from '../capabilities.js';
import type { Plugins } from '../plugins.js';
import type { RuntimeHosts } from '../runtime-hosts.js';
import type { Principal, Project } from '../state.js';

// A terminal's raw output and size are for the page that draws it; Agents read its screen as text.
export const personTerminal = ['console.terminal.read', 'console.terminal.resize'];

export interface RuntimeDispatchContext {
  project: Project;
  principal: Principal;
  capabilities: Capabilities;
  hosts: RuntimeHosts;
  owners: ReturnType<Plugins['project']>;
  emit: (p: Project, type: string, subject: string, principalId?: string) => Promise<void>;
  openAnnotationHints: (
    owners: ReturnType<Plugins['project']>,
    principalId: string,
    target: { documentId?: string; resource?: { id: string; version: string }; path?: string; figure?: { cellId?: string; plot?: number; path?: string; sha256?: string } },
  ) => Promise<Array<Record<string, unknown>>>;
}

export async function handleRuntimeDispatch(
  ctx: RuntimeDispatchContext,
  method: string,
  b: any,
): Promise<{ handled: true; value: unknown } | { handled: false }> {
  const { project: p, principal, capabilities, hosts, owners, emit, openAnnotationHints } = ctx;

  // The person runs and stops Console commands with their own shell; anyone holding the read
  // grant may read what ran.
  if (method.startsWith('console.terminal.')) {
    // The person and an Agent granted these may both open a terminal, read what it shows and
    // type in it; the raw output and the size are the page's that draws it. An Agent closes only
    // the terminals it opened. Each Agent call is recorded as its activity.
    const person = principal.id === localBrowserId;
    requireThat(person || !personTerminal.includes(method), 'unauthorized', 'The page that draws a terminal reads its raw output and sizes it. Read what it shows with console.terminal.screen.');
    await capabilities.assertAvailable(method, principal);
    const host = hosts.terminalsFor(p);
    if (method === 'console.terminal.open') return { handled: true, value: host.open({ cols: b.cols, rows: b.rows, cwd: b.cwd, by: principal.id }) };
    if (method === 'console.terminal.list') return { handled: true, value: host.list() };
    if (method === 'console.terminal.screen') return { handled: true, value: await host.screen(b.terminalId, { after: b.after, waitMs: b.waitMs, lines: b.lines }) };
    if (method === 'console.terminal.commands') return { handled: true, value: host.commandList(b.limit, b.offset) };
    if (method === 'console.terminal.output') return { handled: true, value: host.commandOutput(b.commandId, b.offset, b.maxChars) };
    if (method === 'console.terminal.read') return { handled: true, value: await host.read(b.terminalId, b.after, b.waitMs, b.maxBytes) };
    if (method === 'console.terminal.write') return { handled: true, value: host.write(b.terminalId, b.data, principal.id) };
    if (method === 'console.terminal.resize') return { handled: true, value: host.resize(b.terminalId, b.cols, b.rows) };
    if (method === 'console.terminal.close') {
      requireThat(person || host.list().terminals.find(t => t.terminalId === b.terminalId)?.by === principal.id, 'unauthorized', 'An Agent closes only the terminals it opened. Ask the person to close this one.');
      return { handled: true, value: host.close(b.terminalId) };
    }
  }
  if (method.startsWith('console.')) {
    if (method === 'console.run' || method === 'console.stop') requireThat(principal.id === localBrowserId, 'unauthorized', 'Console commands run with the shell of the person at this machine. Open Rho in a browser on this machine.');
    await capabilities.assertAvailable(method, principal);
    const runner = hosts.consoleFor(p);
    if (method === 'console.run') return { handled: true, value: { command: await runner.run({ command: b.command, cwd: b.cwd, changeId: b.changeId, by: principal.id }) } };
    if (method === 'console.list') return { handled: true, value: await runner.list(b.limit) };
    if (method === 'console.events') return { handled: true, value: await runner.events(b.limit) };
    if (method === 'console.output') return { handled: true, value: await runner.output(b.commandId, b.offset, b.maxBytes) };
    if (method === 'console.stop') return { handled: true, value: { command: await runner.stop(b.commandId, principal.id) } };
  }
  // The person and their Agent run and interrupt cells in the same sessions; only the person
  // ends a session, since its values are gone with it, and starts one without a cell, as they
  // manage the sessions' processes. An Agent's first cell starts its session.
  if (method.startsWith('kernel.')) {
    if (method === 'kernel.session.resources') {
      requireThat(principal.id === localBrowserId || principal.id === 'operator', 'unauthorized', 'Only the local browser or operator can sample remote session resources.');
      await capabilities.assertAvailable('kernel.read', principal);
    }
    if (method === 'kernel.place.connection') {
      requireThat(principal.id === localBrowserId || principal.id === 'operator', 'unauthorized', 'Only the local browser or operator manages file connections.');
      await capabilities.assertAvailable('kernel.place.list', principal);
    }
    if (method === 'kernel.place.set' && b.place?.slurm !== undefined) requireThat(principal.id === localBrowserId || principal.id === 'operator', 'unauthorized', 'Only the local browser or operator chooses Slurm resources.');
    if (method === 'kernel.stop') requireThat(principal.id === localBrowserId, 'unauthorized', 'Only the person at this machine ends a live session. Open Rho in a browser on this machine.');
    if (method === 'kernel.start') requireThat(principal.id === localBrowserId, 'unauthorized', 'Only the person at this machine starts a session without a cell. Run a cell to start one.');
    if (method === 'kernel.checkpoint' && b.discard) requireThat(principal.id === localBrowserId, 'unauthorized', 'Only the person at this machine discards a saved checkpoint.');
    if (method === 'kernel.run' && b.restore === false) requireThat(principal.id === localBrowserId, 'unauthorized', 'Only the person at this machine starts a clean session.');
    await capabilities.assertAvailable(method, principal);
    if (method === 'kernel.read') return { handled: true, value: await hosts.readKernel(p, b.limit, b.cellId) };
    if (method === 'kernel.events') return { handled: true, value: await hosts.readKernelEvents(p, b.limit) };
    if (method === 'kernel.places') return { handled: true, value: await hosts.readPlaces(p) };
    const host = hosts.kernelFor(p);
    if (method === 'kernel.run') return { handled: true, value: await host.run({ language: b.language, code: b.code, purpose: b.purpose, notebook: b.notebook, replaces: b.replaces, changeId: b.changeId, by: principal.id, waitMs: b.waitMs, place: b.place, interpreter: b.interpreter, restore: b.restore }) };
    if (method === 'kernel.inspect') return { handled: true, value: await host.inspect({ language: b.language, notebook: b.notebook, name: b.name, path: b.path, offset: b.offset, limit: b.limit, sort: b.sort, picture: b.picture, snapshot: b.snapshot }) };
    if (method === 'kernel.complete') return { handled: true, value: await host.complete({ language: b.language, notebook: b.notebook, line: b.line }) };
    if (method === 'kernel.plot') return { handled: true, value: await host.plot(b.cellId, b.plot) };
    if (method === 'kernel.interrupt') return { handled: true, value: await host.interrupt(b.cellId, principal.id) };
    if (method === 'kernel.checkpoint') return { handled: true, value: await host.checkpoint({ language: b.language, notebook: b.notebook, place: b.place, forkTo: b.forkTo, fromCheckpointId: b.fromCheckpointId, purpose: b.purpose, changeId: b.changeId, discard: b.discard }, principal.id) };
    if (method === 'kernel.start') return { handled: true, value: await host.start({ language: b.language, place: b.place, notebook: b.notebook, restore: b.restore }, principal.id) };
    if (method === 'kernel.stop') return { handled: true, value: await host.stop(b.sessionId, principal.id, { save: b.save }) };
    // Places on servers: the person and their Agent name, check and choose them, and list and
    // copy their files, each through Hoploom or with the person's own ssh setup. The servers
    // Hoploom manages, and the skills bound to each, are read from its registry.
    if (method === 'kernel.place.set') return { handled: true, value: await host.setPlace({ place: b.place, remove: b.remove, use: b.use }, principal.id) };
    if (method === 'kernel.session.resources') return { handled: true, value: await host.resources(b.sessionId) };
    if (method === 'kernel.place.check') return { handled: true, value: await host.check(b.placeId, principal.id) };
    if (method === 'kernel.place.connection') return { handled: true, value: await host.connectFiles(b.placeId, b.at, b.connected) };
    if (method === 'kernel.place.list') return { handled: true, value: await host.list(b.placeId, b.path ?? '') };
    if (method === 'kernel.place.copy') {
      const value = await host.copy(b.placeId, b.path, principal.id, async path => {
        const open = (await owners.documentSummaries()).find(doc => doc.path === path);
        requireThat(!open?.dirty, 'conflict', `${path} has unsaved changes. Resolve them before updating the local copy.`, { path });
      });
      return { handled: true, value };
    }
    if (method === 'kernel.servers') return { handled: true, value: await host.servers() };
    if (method === 'kernel.server.skill') return { handled: true, value: await host.serverSkill(b.server, b.name) };
  }
  // A plot the live R session drew, with its marks bound to their rows. The person and their
  // Agent read it and keep the marks they point to; a kept selection reaches open pages.
  if (method.startsWith('figure.')) {
    await capabilities.assertAvailable(method, principal);
    const figures = hosts.figuresFor(p);
    const ref = { cellId: b.cellId, plot: b.plot, path: b.path, sha256: b.sha256, page: b.page };
    if (method === 'figure.read') {
      const res = await figures.read({ ...ref, form: b.form, marks: b.marks, selection: b.selection, where: b.where, limit: b.limit });
      if (principal.id.startsWith('agent:')) {
        const hints = await openAnnotationHints(owners, principal.id, { figure: { cellId: b.cellId, plot: b.plot, path: b.path, sha256: b.sha256 } });
        if (hints.length) return { handled: true, value: { ...res, openAnnotations: hints } };
      }
      return { handled: true, value: res };
    }
    if (method === 'figure.select') {
      const result = await figures.select({ ...ref, marks: b.marks, note: b.note, changeId: b.changeId }, principal.id);
      const kept = result.selection;
      const subject = kept.sha256 ? 'file:' + kept.sha256 : kept.cellId + ':' + kept.plot;
      await emit(p, 'figure.changed', subject, principal.id);
      if (principal.id.startsWith('agent:')) await emit(p, 'figure.changed', subject, localBrowserId);
      return { handled: true, value: result };
    }
  }
  // How work is done in the project: the person and their Agent read its skills, and record and
  // undo changes to them, each kept with who made it, why and from what.
  if (method.startsWith('skills.')) {
    await capabilities.assertAvailable(method, principal);
    const host = hosts.skillsFor(p);
    if (method === 'skills.list') return { handled: true, value: await host.list() };
    if (method === 'skills.read') return { handled: true, value: await host.read(b.name, b.limit) };
    if (method === 'skills.change') return { handled: true, value: await host.change({ name: b.name, description: b.description, body: b.body, remove: b.remove, reason: b.reason, evidence: b.evidence, expectedVersion: b.expectedVersion, changeId: b.changeId }, principal.id) };
    if (method === 'skills.undo') return { handled: true, value: await host.undo({ name: b.name, change: b.change, changeId: b.changeId }, principal.id) };
    if (method === 'skills.review') {
      requireThat(principal.id === localBrowserId, 'unauthorized', 'Only the person at this machine can mark a project skill reviewed.');
      return { handled: true, value: await host.review({ name: b.name, expectedVersion: b.expectedVersion, changeId: b.changeId, reason: b.reason, evidence: b.evidence }, principal.id) };
    }
  }

  return { handled: false };
}
