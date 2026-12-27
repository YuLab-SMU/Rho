import { metadata } from '../../storage/metadata.js';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { confined, Fault, requireThat } from '@rho-workspace/plugin-contracts';
import { handleProjectDoctor, handleProjectEntries, handleProjectOpenFile } from '../../routes/project-inspection.js';
import { localBrowserId } from '../../browser-access.js';
import { nativeFolderLimits } from '../../native-folders.js';
import { homedir } from 'node:os';
import { projectWork } from '../../project-work.js';
import { describeProjectPaths } from '../../project-paths.js';
import { type ServicePorts, type ProjectCall, type ServiceCall } from '../context.js';
import { runFacts } from '../facts.js';
import { projectRemovalLimits } from '../limits.js';

export async function projectList(this: ServicePorts, { principal }: ServiceCall) {
  const visible = this.state.projects.filter((p) => this.state.visible(p, principal));
  return Promise.all(
    visible.map(async (p) =>
      (await fs.stat(p.root).then(
        (s) => s.isDirectory(),
        () => false,
      ))
        ? p
        : { ...p, missingRoot: true },
    ),
  );
}

export async function projectCreateWorkspace(this: ServicePorts, { principal, b }: ServiceCall) {
  return this.serial('projects', async () => {
    const project = await this.state.createWorkspace(
      b.name,
      b.selectionIds,
      b.changeId,
      principal,
      this.config.nativeFolders?.maxProjects ?? nativeFolderLimits.maxProjects,
      this.config.nativeFolders?.maxSources ?? nativeFolderLimits.maxSources,
    );
    this.plugins.sourceFolders.set(project.id, project.sources!);
    return project;
  });
}

export async function chooseFolder(this: ServicePorts, { method, principal, b }: ServiceCall) {
  requireThat(principal.kind === 'browser', 'unauthorized', 'Only an authenticated browser tab may ask the person to select a folder.');
  requireThat(!this.pickingFolder, 'conflict', 'A system folder window is already open. Finish or cancel it before opening another.');
  if (method === 'project.source.add') await this.state.project(b.projectId, principal);
  this.pickingFolder = true;
  try {
    const home = homedir(),
      root = principal.projectRoot ?? this.state.root;
    // Prefer the last picked folder, a visible projects root (~/Rho/projects or the parent of a
    // recent non-hidden project), before falling back to home (which may hold hundreds of items
    // or network mounts like OrbStack NFS that slow down the OS file panel).
    const recentParent = this.state.projects
      .filter((p) => this.state.visible(p, principal) && !p.root.split(path.sep).some((part) => part.startsWith('.')))
      .sort((a, b) => Date.parse(b.openedAt ?? '') - Date.parse(a.openedAt ?? ''))
      .map((p) => path.dirname(p.root))[0];
    const candidates = [
      this.folderPicker.lastFolder ? path.dirname(this.folderPicker.lastFolder) : null,
      root === home || root.startsWith(home + path.sep) ? (path.basename(root).startsWith('.') ? null : root) : null,
      path.join(home, 'Rho', 'projects'),
      recentParent ?? null,
      path.join(home, 'Projects'),
      home,
    ].filter((dir): dir is string => !!dir);
    let initial = home;
    for (const candidate of candidates) {
      if (await fs.stat(candidate).then((s) => s.isDirectory(), () => false)) {
        initial = candidate;
        break;
      }
    }
    const purpose =
      method === 'project.pick' ? 'open' : method === 'project.source.add' ? 'source' : b.purpose === 'project' ? 'project' : 'source';
    const chosen = await this.folderPicker.choose(initial, purpose);
    if (chosen === null) return method === 'project.source.pick' ? { cancelled: true, selection: null } : { cancelled: true, project: null };
    requireThat(!this.closing, 'unavailable', 'Rho is closing. No selected folder was opened.');
    if (method === 'project.source.pick')
      return {
        cancelled: false,
        selection: await this.state.selectFolder(
          chosen,
          principal,
          this.config.nativeFolders?.selectionTtlMs ?? nativeFolderLimits.selectionTtlMs,
          this.config.nativeFolders?.maxSelections ?? nativeFolderLimits.maxSelections,
        ),
      };
    if (method === 'project.source.add') {
      const target = await this.state.project(b.projectId, principal);
      const project = await this.serial(target.id, () =>
        this.serial('projects', () =>
          this.state.addSource(target, chosen, principal, this.config.nativeFolders?.maxSources ?? nativeFolderLimits.maxSources),
        ),
      );
      this.plugins.sourceFolders.set(project.id, project.sources!);
      await this.emit(project, 'project.sources.changed', project.id);
      return { cancelled: false, project };
    }
    const project = await this.serial('projects', () =>
      this.state.openSelected(chosen, principal, this.config.nativeFolders?.maxProjects ?? nativeFolderLimits.maxProjects),
    );
    return { cancelled: false, project };
  } finally {
    this.pickingFolder = false;
  }
}

export async function projectCreate(this: ServicePorts, { principal, b }: ServiceCall) {
  return this.serial('projects', async () => {
    const p = await this.state.createProject(
      b,
      principal,
      this.config.nativeFolders?.maxProjects ?? nativeFolderLimits.maxProjects,
      this.config.nativeFolders?.maxSources ?? nativeFolderLimits.maxSources,
    );
    if (p.sources?.length) this.plugins.sourceFolders.set(p.id, p.sources);
    return p;
  });
}

export async function projectOpen(this: ServicePorts, { method, principal, b }: ServiceCall) {
  if (method === 'project.open' && principal.id === 'operator' && path.isAbsolute(b.path))
    return this.serial('projects', async () => {
      const folder = await fs.realpath(b.path).catch(() => {
        throw new Fault('not_found', `There is no folder ${b.path}.`, { path: b.path });
      });
      const root = await fs.realpath(this.state.root);
      const inside = folder === root || folder.startsWith(root + path.sep);
      const person = this.state.principals.find((x) => x.id === localBrowserId);
      requireThat(inside || person, 'unavailable', 'This service has no tab of the person at this machine to give the folder to.');
      const p = inside
        ? await this.state.open(path.relative(root, folder) || '.')
        : await this.state.openForPerson(folder, person!, this.config.nativeFolders?.maxProjects ?? nativeFolderLimits.maxProjects);
      return { ...p, host: await this.bridge.capability(p.root) };
    });
  return this.serial('projects', async () => {
    const root = principal.projectRoot ?? this.state.root;
    const relative = b.path;
    requireThat(
      !relative.split(/[\\/]/).some((part: string) => ['.rho', '.git'].includes(part)),
      'scope',
      'Internal owner state is not a project.',
    );
    const target = await confined(root, relative, false);
    const p = await this.state.open(path.relative(this.state.root, target) || '.');
    return { ...p, host: await this.bridge.capability(p.root) };
  });
}

export async function projectMembership(this: ServicePorts, { method, principal, b }: ServiceCall) {
  requireThat(
    principal.id === 'operator' || principal.id === localBrowserId,
    'scope',
    'Only the person at this machine removes a project from Rho or lists one again.',
  );
  const limits = { ...projectRemovalLimits, ...this.config.projectRemoval };
  if (method === 'project.restore')
    return this.serial('projects', async () => {
      const project = await this.state.restore(b.projectId);
      if (project.sources) this.plugins.sourceFolders.set(project.id, project.sources);
      return project;
    });
  const p = this.state.listed(b.projectId, principal);
  const found = await this.runningIn(p, limits.commandsRead),
    stopped = {
      conversations: found.conversations.length,
      sessions: found.sessions.length,
      terminals: found.terminals.length,
      commands: found.commands.length,
    };
  const said = (n: typeof stopped) =>
    [
      [n.conversations, 'Agent answering', 'Agents answering'],
      [n.sessions, 'live session', 'live sessions'],
      [n.terminals, 'terminal', 'terminals'],
      [n.commands, 'command', 'commands'],
    ]
      .filter(([count]) => count)
      .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`)
      .join(', ');
  const name = p.name ?? path.basename(p.root);
  if (said(stopped)) {
    requireThat(
      b.stop === true,
      'conflict',
      `${name} has work running in Rho: ${said(stopped)}. Stop it first, or remove the project with stop to stop each as yours.`,
      { running: stopped },
    );
    for (const c of found.conversations) await this.conversations.stop(p, principal.id, c);
    for (const s of found.sessions) await this.hosts.existingKernel(p.id)!.stop(s.sessionId, principal.id);
    for (const t of found.terminals) this.hosts.existingTerminal(p.id)!.close(t.terminalId);
    for (const c of found.commands) await this.hosts.existingConsole(p.id)!.stop(c.commandId, principal.id);
    // Each stop is asked of a process; the project stays listed until all have ended.
    const until = Date.now() + limits.stopWaitMs;
    let left = await this.runningIn(p, limits.commandsRead);
    const count = (r: typeof left) => ({
      conversations: r.conversations.length,
      sessions: r.sessions.length,
      terminals: r.terminals.length,
      commands: r.commands.length,
    });
    while (said(count(left)) && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      left = await this.runningIn(p, limits.commandsRead);
    }
    requireThat(
      !said(count(left)),
      'conflict',
      `${name} was not removed: ${said(count(left))} had not ended ${Math.round(limits.stopWaitMs / 1000)} s after being stopped. It is still listed; remove it again once they have ended.`,
      { running: count(left) },
    );
  }
  // An Agent that has answered keeps its connection for a while; it ends with the removal.
  await this.conversations.release(p.id);
  this.workGraph.closeProject(p.id);
  this.visualLens.clearProject(p.id);
  return this.serial('projects', async () => {
    await this.state.remove(p, limits.kept);
    this.runtimes.invalidate(p.id);
    this.plugins.sourceFolders.delete(p.id);
    // Pages showing it are told, so each returns to the list of projects.
    for (const s of this.subscribers)
      if (s.projectId === p.id) {
        s.response.end('event: project.removed\ndata: {}\n\n');
        this.subscribers.delete(s);
      }
    return { project: p, stopped };
  });
}

export async function projectReveal(this: ServicePorts, { principal, b }: ServiceCall) {
  requireThat(principal.id === localBrowserId, 'unauthorized', 'Only the person at this machine may reveal a project folder.');
  const p = this.state.listed(b.projectId, principal);
  const exists = await fs.stat(p.root).then((s) => s.isDirectory(), () => false);
  requireThat(exists, 'not_found', `The project folder ${p.root} was not found on disk.`);
  await this.folderPicker.reveal(p.root);
  return { revealed: true, path: p.root };
}

export async function projectRuns(this: ServicePorts, { b, p, requests }: ProjectCall) {
  const limit = Number(b.limit ?? 20);
  const all = await requests.all();
  const runs = [...all].sort((l, r) => r.acceptedAt.localeCompare(l.acceptedAt));
  return {
    runs: await Promise.all(runs.slice(0, limit).map((run) => runFacts(p, run))),
    total: runs.length,
    truncated: runs.length > limit,
  };
}

export async function projectDoctor(this: ServicePorts, { principal, b, p, requests }: ProjectCall) {
  return handleProjectDoctor(
    {
      project: p,
      principal,
      stateDir: this.state.directory,
      bridge: this.bridge,
      plugins: this.plugins,
      requests,
      tornRestores: this.tornRestores,
      config: this.config,
    },
    b,
  );
}

export async function projectEntries(this: ServicePorts, { b, p }: ProjectCall) {
  requireThat(!b.overview, 'scope', 'The file overview is a browser observation.');
  return handleProjectEntries(p, b, this.config.nativeFolders?.maxEntries ?? 500);
}

export async function projectPaths(this: ServicePorts, { p }: ProjectCall) {
  const kernel = this.plugins.optional('kernel');
  return describeProjectPaths(p, {
    readPlaces: kernel?.readKernelPlacesCold ? (root) => kernel.readKernelPlacesCold(root, metadata(p, 'kernel')) : undefined,
  });
}

export async function projectOpenFile(this: ServicePorts, { principal, b, p, owners, workspace }: ProjectCall) {
  return handleProjectOpenFile(p, principal, owners, workspace, (proj, type, subject) => this.emit(proj, type, subject), b);
}

export async function projectGraphRead(this: ServicePorts, { principal, b, p }: ProjectCall) {
  requireThat(
    principal.id === localBrowserId || principal.id === 'operator',
    'scope',
    'Project work graph projection is available to the person at this machine.',
  );
  return this.workGraph.projection(p, this.graphPorts(p), b);
}

export async function projectGraphSynthesize(this: ServicePorts, { principal, b, p }: ProjectCall) {
  requireThat(
    principal.id === localBrowserId || principal.id === 'operator',
    'scope',
    'Background graph synthesis is available to the person at this machine.',
  );
  if (b.statusOnly) return this.graphSynthesizer.status(p);
  return this.graphSynthesizer.synthesize(p, {
    force: Boolean(b.force),
    language: b.language,
    wait: Boolean(b.wait),
  });
}

export async function projectWorkRead(this: ServicePorts, { principal, b, p, owners }: ProjectCall) {
  requireThat(principal.id === localBrowserId, 'scope', 'Project work is available to the person at this machine.');
  const agent = (await this.runtimes.get(p).capabilities.state()).enabled.includes('agent') ? this.plugins.optional('agent') : null;
  let native: Awaited<ReturnType<NonNullable<typeof agent>['readAgentActivity']>> | null = null;
  if (agent) {
    const capability = await this.bridge.capability(p.root);
    if (capability.exitCode === 0 && capability.reply.value?.limits?.activity) {
      native = await agent
        .readAgentActivity(async (command, args) => {
          const result = await this.bridge.call(p.root, command, 'rho-agent-observe', undefined, args);
          requireThat(result.exitCode === 0 && result.reply.ok, 'unavailable', 'Native activity is unavailable.');
          return result.reply.value;
        })
        .catch(() => null);
    }
  }
  return projectWork({
    project: p,
    cursor: (await this.events(p)).cursor,
    conversations: await this.conversations.work(p, b.limit),
    documents: await owners.documentSummaries(),
    activity: (await this.projectActivity(p)).entries,
    native,
    external: agent?.readExternalAcp(p.root),
    observed: agent?.listExternalSessions(p.root),
    readObserved: agent?.readExternalSession,
    inspect: agent?.observeSessionFiles,
  });
}

export async function projectTableSnapshot(this: ServicePorts, { principal, b, p, owners }: ProjectCall) {
  requireThat(principal.id === localBrowserId, 'scope', 'Only the local browser can open a saved file as a table.');
  const files = owners.need('files');
  owners.need('tables');
  const { r, data } = await files.bytes(b.resource);
  const relative = r.provenance.originalPath;
  requireThat(
    r.kind === 'file' &&
      r.availability === 'available' &&
      r.provenance.source === 'captured-observation' &&
      typeof relative === 'string' &&
      /\.(csv|tsv|tab)$/i.test(relative),
    'invalid',
    'Select an available CSV or TSV file capture.',
  );
  const maximum = Math.min(files.limits.maxFileBytes, files.limits.maxCsvSnapshotBytes);
  const declaration = await this.workGraph.table(p, 'declaration', { resource: b.resource, relative, maximum });
  const result = await files.captureBytes(data, declaration, { kind: 'resource', resource: b.resource }, r.version);
  await this.emit(p, 'resource.changed', result.id);
  return result;
}
