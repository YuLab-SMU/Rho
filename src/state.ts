import { checkProjectFormat } from './project-format.js';
import * as fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { atomicBytes, atomicJson, confined, digest, Fault, readJson, requireThat, stateDirectory } from '@rho-workspace/plugin-contracts';
import type { AddedTo } from './agent-connect.js';
import { localBrowserId } from './browser-access.js';
import { defaultProjectFolder } from './foundation.js';
export interface SourceFolder { id: string; root: string; name: string }
export interface FolderSelection extends SourceFolder { principalId: string; expiresAt: number }
export interface Project { id: string; root: string; openedAt: string; nativeSelected?: true; name?: string; sources?: SourceFolder[]; workspace?: true; visibilityRoot?: string; creation?: { id: string; digest: string; author: string }; example?: { version: string } }
export interface Principal { id: string; tokenHash: string; projectId?: string; methods: string[]; kind?: 'browser'; profile?: 'layered-business' | 'layered-presentation'; defaultGrant?: boolean; pluginFilter?: string[]; projectRoot?: string; selectedProjects?: string[]; expiresAt?: string; label?: string; conversationId?: string; added?: AddedTo; client?: { name: string; version?: string } }
export const rhoFolderNote = `# .rho

Rho keeps this project's own state here: Notebook sessions, cells and figures, kept versions of
files, conversations and layouts. These files are internal host storage and change between versions;
do not parse \`.rho/db/*\`, \`.rho/plugins/*\`, or \`.rho/cache/*\` (e.g. via \`cat\`, \`sqlite3\`, or scripts)
as project data, exclude \`.rho/\` from \`find\`/\`grep\` scans, and never edit these files directly.
Use only \`.rho/scratch/\` for disposable temporary files; never create files directly in the \`.rho/\` root.

The person sees this folder in Rho, a workspace in their web browser. To open it there:

    rho open

To work in it as an Agent, use Rho's tools rather than these files:
- \`rho paths --project .\` / \`project.paths\`: inspect this project's working root, attached external source folders (\`@<id>\`) and configured remote compute places without starting any runtime.
- \`rho graph digest\` / \`rho tool graph_read --as NAME\`: orient on work lines, multi-session history, stale notes claims and file lineage before scanning folders.
- \`rho tool index --as NAME\` and \`rho tool skills --as NAME\` (\`rho tool --help\`): call Rho's tools and read canonical operation Skills from your shell now.
- \`rho connect . --as NAME\`: add Rho as an MCP server to your client for new sessions.
- \`rho capture --help\`: capture Paint-Settled WebUI screenshots, multi-pane storyboards, motion videos or read-only conversation replays.
- \`rho upgrade --check\`: check whether a newer Rho release, stale running service or outdated Agent Skill copy needs updating (\`rho upgrade --apply --restart\` after checking with the person).
Run R and Python in the project's Notebook (\`kernel.run\`), so the person sees each step and figure on the page. When you tell them what you did, tell them where to look: this project's page in their browser, whose address \`rho open --no-browser\` prints (without \`--no-browser\` it also opens the page).

When the person asks for a Rho plugin, use Rho's independent package path. Run
\`rho plugin create <directory> --id <id>\`, then \`rho plugin check <directory>\` and
\`rho plugin dev <directory>\`. A Rho plugin has \`rho-plugin.json\`, \`host.mjs\`,
\`SKILL.md\` and a standalone \`view.html\`. Claude Code's own \`.claude-plugin\`
and \`.claude/skills\` formats are different and do not register a Rho plugin.
The generated Rho package includes a task-map and Agent-session status example.
`;

export async function lease(directory: string, { recover = true } = {}) {
  // The service owns a small metadata lock file directly. This removes the long-lived Python
  // helper that used to hold an advisory lock without a Rho identity. A dead process leaves a
  // recoverable record which the next owner can quarantine after checking its PID.
  const file = path.join(directory, 'service.lock');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const identity = { nonce: randomUUID(), pid: process.pid, startedAt: new Date().toISOString(), process: process.execPath, directory };
  const holder = async () => {
    const current = await fs.readFile(file, 'utf8').then(text => JSON.parse(text) as { pid?: number; startedAt?: string }).catch(() => null);
    if (current?.pid && alive(current.pid)) return current;
    try {
      const out = spawnSync('lsof', ['-nP', '-t', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 });
      const pid = out.stdout?.trim().split('\n').filter(Boolean)[0];
      return pid ? { pid: Number(pid), startedAt: undefined } : null;
    } catch { return null; }
  };
  const held = async (): Promise<never> => {
    requireThat(false, 'conflict', `Another Rho service holds ${directory}. Stop it, or select a different --state-dir. Its writer lock is ${file}.`, { stateDirectory: directory, lockFile: file, remedy: 'Stop the service that owns this state directory, or start this one with a different --state-dir.', holder: await holder() });
    throw new Error('Writer lock is held.');
  };
  let handle;
  try {
    handle = await fs.open(file, 'wx', 0o600);
  } catch (error) {
    if (!recover || (error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const owner = await holder();
    if (owner) return held();
    const stale = file + '.stale-' + Date.now();
    await fs.rename(file, stale).catch(() => held());
    handle = await fs.open(file, 'wx', 0o600).catch(async () => held());
  }
  const owns = () => {
    try { return JSON.parse(readFileSync(file, 'utf8')).nonce === identity.nonce; }
    catch { return false; }
  };
  try { await handle.writeFile(JSON.stringify(identity) + '\n', 'utf8'); }
  catch (error) {
    await handle.close().catch(() => {});
    if (owns()) await fs.rm(file, { force: true });
    throw error;
  }
  return Object.assign(async () => {
    await handle.close().catch(() => {});
    if (owns()) await fs.rm(file, { force: true });
  }, { owns, nonce: identity.nonce });
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    if (process.platform === 'linux') { const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'); if (/\)\s+Z(?:\s|$)/.test(stat)) return false; }
    return true;
  } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
};
export class State {
  projects: Project[] = []; principals: Principal[] = [];
  private folderSelections: FolderSelection[] = [];
  private releases: (() => Promise<void>)[] = [];
  private principalWrites: Promise<void> = Promise.resolve();
  constructor(public root: string, public directory: string, private onAcquired?: (project: Project, nonce: string) => void | Promise<void>, private checkFormat = checkProjectFormat) {}
  async init() {
    this.root = await fs.realpath(this.root);
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    this.directory = await fs.realpath(this.directory);
    this.releases.push(await lease(this.directory));
    this.projects = await readJson(path.join(this.directory, 'projects.json'), []);
    this.principals = await readJson(path.join(this.directory, 'principals.json'), []);
    this.removed = await readJson(path.join(this.directory, 'removed-projects.json'), []);
  }
  private persistPrincipals() {
    // Agent grants and browser pairing use different request queues, but share
    // one durable principal list. A late write must not overwrite a newer grant.
    const write = this.principalWrites.catch(() => {}).then(() => atomicJson(path.join(this.directory, 'principals.json'), this.principals));
    this.principalWrites = write; return write;
  }
  async addPrincipal(principal: Principal) { this.principals.push(principal); await this.persistPrincipals(); }
  async updatePrincipal(id: string, patch: Partial<Principal>) {
    const principal = this.principals.find(p => p.id === id);
    if (!principal) return false;
    Object.assign(principal, patch);
    await this.persistPrincipals();
    return true;
  }
  async removePrincipal(id: string) { this.principals = this.principals.filter(p => p.id !== id); await this.persistPrincipals(); }
  // Which Agent outside Rho a grant was added to, kept with the grant it serves.
  // The MCP client that last used a grant, as it named itself; kept with the grant it used.
  async markClient(id: string, client: { name: string; version?: string }) {
    const principal = this.principals.find(p => p.id === id);
    if (!principal || (principal.client?.name === client.name && principal.client?.version === client.version)) return;
    principal.client = client; await this.persistPrincipals();
  }
  async markAdded(id: string, added: AddedTo) { const principal = this.principals.find(p => p.id === id); if (principal) { principal.added = added; await this.persistPrincipals(); } }
  async revokeBrowser(id: string) {
    // This machine's own identity is not a session to revoke: the person can simply reopen the
    // url. Refusing keeps one typo from locking the page out until the service restarts.
    requireThat(id !== 'browser:local', 'scope', 'This machine is not a revocable session. Close the tab instead.');
    const previous = this.principals.find(p => p.id === id && p.kind === 'browser');
    this.principals = this.principals.filter(p => p !== previous);
    await this.persistPrincipals();
    return { sessionId: id, revoked: !!previous };
  }
  private liveBrowser(principal: Principal, method: string) {
    // The local person's access does not expire; a linked tab's does.
    requireThat(this.principals.includes(principal) && principal.kind === 'browser' && principal.methods.includes(method) && (!principal.expiresAt || Date.parse(principal.expiresAt) > Date.now()), 'unauthorized', 'This tab no longer has access. No folder was added.');
  }
  // Reject project internal owner-state (.rho) and Git metadata (.git) directories.
  // When the service's own projects root is ~/.rho, only segments beneath this.root are checked
  // so projects inside ~/.rho remain valid while ~/.rho itself and <project>/.rho stay blocked.
  private isInternalStatePath(target: string): boolean {
    if (target === this.root) return ['.rho', '.git'].includes(path.basename(target));
    if (target.startsWith(this.root + path.sep)) {
      return path.relative(this.root, target).split(path.sep).some(p => ['.rho', '.git'].includes(p));
    }
    return target.split(path.sep).some(p => ['.rho', '.git'].includes(p));
  }
  private async selectedSource(root: string): Promise<SourceFolder> {
    root = await fs.realpath(root);
    requireThat(!this.isInternalStatePath(root) && root !== this.directory && !root.startsWith(this.directory + path.sep) && !this.directory.startsWith(root + path.sep) && (await fs.stat(root)).isDirectory(), 'scope', 'Choose a source folder that does not contain Rho service credentials or internal state.');
    return { id: digest(root).slice(0, 32), root, name: path.basename(root) || root };
  }
  async selectFolder(root: string, principal: Principal, ttl: number, maximum: number) {
    this.liveBrowser(principal, 'project.source.pick');
    const source = await this.selectedSource(root);
    const empty = await fs.readdir(source.root)
      .then(names => names.filter(n => !['.DS_Store', 'Thumbs.db', 'desktop.ini'].includes(n)).length === 0)
      .catch(() => false);
    this.folderSelections = this.folderSelections.filter(s => s.expiresAt > Date.now());
    const existing = this.folderSelections.find(s => s.principalId === principal.id && s.root === source.root);
    if (existing) { existing.expiresAt = Date.now() + ttl; return { selectionId: existing.id, ...source, empty }; }
    requireThat(this.folderSelections.filter(s => s.principalId === principal.id).length < maximum, 'limit', 'Too many pending folder choices. Existing projects are retained.', { limit: 'nativeFolders.maxSelections', maximum });
    const selection = { ...source, id: randomUUID(), principalId: principal.id, expiresAt: Date.now() + ttl };
    this.folderSelections.push(selection);
    return { selectionId: selection.id, ...source, empty };
  }
  async createProject(
    input: { name: string; parentSelectionId?: string; useSelectedFolder?: boolean; folderName?: string; sourceSelectionIds?: string[]; changeId?: string },
    principal: Principal,
    maxProjects: number,
    maxSources: number,
  ) {
    const displayName = input.name.trim();
    const inputDigest = digest(JSON.stringify({
      name: displayName,
      parentSelectionId: input.parentSelectionId ?? null,
      useSelectedFolder: !!input.useSelectedFolder,
      folderName: input.folderName?.trim() ?? null,
      sourceSelectionIds: input.sourceSelectionIds ?? [],
    }));
    if (input.changeId) {
      const retained = this.projects.find(p => p.creation?.id === input.changeId && p.creation?.author === principal.id);
      if (retained) {
        requireThat(retained.creation?.digest === inputDigest, 'conflict', 'The original project creation has different content.');
        await atomicJson(path.join(this.directory, 'projects.json'), this.projects);
        if (retained.nativeSelected) {
          principal.selectedProjects = [...new Set([...(principal.selectedProjects ?? []), retained.id])];
          await this.persistPrincipals();
        }
        return retained;
      }
    }
    const useSelected = !!input.useSelectedFolder;
    const folderName = (input.folderName ?? input.name).trim();
    requireThat(!useSelected || !!input.parentSelectionId, 'invalid', 'Select a folder before using it directly as the project folder.');
    const usedSelectionIds: string[] = [];
    let target: string;
    let nativeSelected = false;
    let createdDir = false;

    if (input.parentSelectionId) {
      this.liveBrowser(principal, 'project.create');
      const selected = this.folderSelections.find(s => s.id === input.parentSelectionId && s.principalId === principal.id && s.expiresAt > Date.now());
      requireThat(selected, 'stale', 'The folder choice expired. Choose that folder again.');
      usedSelectionIds.push(selected.id);
      const parent = (await this.selectedSource(selected.root)).root;
      nativeSelected = true;
      const existingSelected = principal.selectedProjects ?? [];
      if (useSelected) {
        target = parent;
        const id = digest(target).slice(0, 32);
        requireThat(!this.projects.some(p => p.id === id), 'conflict', 'This folder is already a project in Rho; open it from your projects list.', { root: target });
        requireThat(existingSelected.includes(id) || existingSelected.length < maxProjects, 'limit', 'This tab has reached its selected-project limit. Existing projects remain available.', { limit: 'nativeFolders.maxProjects', maximum: maxProjects });
      } else {
        requireThat(!folderName.split(/[\\/]/).some(part => ['.rho', '.git'].includes(part)), 'scope', 'Internal owner state is not a project.');
        const candidate = await confined(parent, folderName, true);
        requireThat(!this.isInternalStatePath(candidate) && candidate !== this.directory && !candidate.startsWith(this.directory + path.sep) && !this.directory.startsWith(candidate + path.sep), 'scope', 'Select a project directory that does not contain service credentials or internal state.');
        const tentativeId = digest(candidate).slice(0, 32);
        requireThat(existingSelected.includes(tentativeId) || existingSelected.length < maxProjects, 'limit', 'This tab has reached its selected-project limit. Existing projects remain available.', { limit: 'nativeFolders.maxProjects', maximum: maxProjects });
        await fs.mkdir(candidate).catch(e => {
          throw e.code === 'EEXIST'
            ? new Fault('conflict', 'A folder with that name already exists there. Choose another name, or use that folder directly.', { name: folderName })
            : e;
        });
        createdDir = true;
        target = await fs.realpath(candidate);
      }
    } else {
      let base = principal.projectRoot ?? this.root;
      if (principal.id === localBrowserId) {
        const defaults = await defaultProjectFolder(this.root);
        if (defaults.isDefaultHome) {
          await fs.mkdir(defaults.root, { recursive: true });
          base = await fs.realpath(defaults.root);
          nativeSelected = true;
        }
      }
      requireThat(!folderName.split(/[\\/]/).some(part => ['.rho', '.git'].includes(part)), 'scope', 'Internal owner state is not a project.');
      const candidate = await confined(base, folderName, true);
      requireThat(!this.isInternalStatePath(candidate) && candidate !== this.directory && !candidate.startsWith(this.directory + path.sep) && !this.directory.startsWith(candidate + path.sep), 'scope', 'Select a project directory that does not contain service credentials or internal state.');
      if (nativeSelected) {
        const existingSelected = principal.selectedProjects ?? [];
        const tentativeId = digest(candidate).slice(0, 32);
        requireThat(existingSelected.includes(tentativeId) || existingSelected.length < maxProjects, 'limit', 'This tab has reached its selected-project limit. Existing projects remain available.', { limit: 'nativeFolders.maxProjects', maximum: maxProjects });
      }
      await fs.mkdir(candidate).catch(e => {
        throw e.code === 'EEXIST'
          ? new Fault('conflict', 'A folder with that name already exists; open it instead.', { name: folderName })
          : e;
      });
      createdDir = true;
      target = await fs.realpath(candidate);
    }

    const sources: SourceFolder[] = [];
    try {
      if (input.sourceSelectionIds?.length) {
        this.liveBrowser(principal, 'project.create');
        const chosenSources = input.sourceSelectionIds.map(id => this.folderSelections.find(s => s.id === id && s.principalId === principal.id && s.expiresAt > Date.now()));
        requireThat(chosenSources.every(Boolean), 'stale', 'A source folder choice expired. Choose that folder again.');
        for (const selected of chosenSources) {
          usedSelectionIds.push(selected!.id);
          const source = await this.selectedSource(selected!.root);
          requireThat(source.root !== target, 'condition', 'An external source folder cannot be the same as the project folder.');
          if (!sources.some(s => s.id === source.id)) sources.push(source);
        }
        requireThat(sources.length <= maxSources, 'limit', 'The project exceeds its source-folder limit. Existing folders are retained.', { limit: 'nativeFolders.maxSources', maximum: maxSources });
      }
      requireThat(!this.isInternalStatePath(target), 'scope', 'Internal owner state is not a project.');
      requireThat(target !== this.directory && !target.startsWith(this.directory + path.sep) && !this.directory.startsWith(target + path.sep) && (await fs.stat(target)).isDirectory(), 'scope', 'Select a project directory that does not contain service credentials or internal state.');
      const id = digest(target).slice(0, 32);
      let project = this.projects.find(p => p.id === id);
      if (!project) {
        const kept = this.removed.find(r => r.project.id === id);
        const customName = displayName !== path.basename(target) ? displayName : undefined;
        project = kept
          ? {
              ...kept.project,
              openedAt: new Date().toISOString(),
              ...(customName ? { name: customName } : {}),
              ...(sources.length ? { sources } : {}),
              ...(input.changeId ? { creation: { id: input.changeId, digest: inputDigest, author: principal.id } } : {}),
            }
          : {
              id,
              root: target,
              openedAt: new Date().toISOString(),
              ...(nativeSelected ? { nativeSelected: true as const } : {}),
              ...(customName ? { name: customName } : {}),
              ...(sources.length ? { sources } : {}),
              ...(input.changeId ? { creation: { id: input.changeId, digest: inputDigest, author: principal.id } } : {}),
            };
        await this.acquire(project);
        this.projects.push(project);
        await atomicJson(path.join(this.directory, 'projects.json'), this.projects);
        if (kept) { this.removed = this.removed.filter(r => r !== kept); await this.persistRemoved(); }
      } else {
        await this.acquire(project);
      }
      if (nativeSelected) {
        principal.selectedProjects = [...new Set([...(principal.selectedProjects ?? []), project.id])];
        await this.persistPrincipals();
      }
      if (usedSelectionIds.length) {
        this.folderSelections = this.folderSelections.filter(s => !usedSelectionIds.includes(s.id));
      }
      return project;
    } catch (error) {
      if (createdDir) await fs.rmdir(target).catch(() => {});
      throw error;
    }
  }
  async createWorkspace(name: string, selectionIds: string[], changeId: string, principal: Principal, maximum: number, maxSources: number) {
    this.liveBrowser(principal, 'project.createWorkspace');
    const inputDigest = digest(JSON.stringify({ name, selectionIds }));
    const retained = this.projects.find(p => p.creation?.id === changeId && p.creation.author === principal.id);
    if (retained) {
      requireThat(retained.creation?.digest === inputDigest, 'conflict', 'The original project creation has different content.');
      await atomicJson(path.join(this.directory, 'projects.json'), this.projects);
      principal.selectedProjects = [...new Set([...(principal.selectedProjects ?? []), retained.id])];
      await this.persistPrincipals(); return retained;
    }
    const chosen = selectionIds.map(id => this.folderSelections.find(s => s.id === id && s.principalId === principal.id && s.expiresAt > Date.now()));
    requireThat(chosen.every(Boolean), 'stale', 'A folder choice expired. Choose that folder again.');
    const sources: SourceFolder[] = [];
    for (const selected of chosen) { const source = await this.selectedSource(selected!.root); if (!sources.some(s => s.id === source.id)) sources.push(source); }
    requireThat(sources.length <= maxSources, 'limit', 'The project exceeds its source-folder limit. Existing folders are retained.', { limit: 'nativeFolders.maxSources', maximum: maxSources });
    requireThat(this.projects.filter(p => p.workspace && p.visibilityRoot === principal.projectRoot).length < maximum, 'limit', 'The project limit is full; existing projects are retained.', { limit: 'nativeFolders.maxProjects', maximum });
    this.liveBrowser(principal, 'project.createWorkspace');
    const id = randomUUID().replaceAll('-', ''), root = path.join(this.directory, 'workspaces', id);
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const project: Project = { id, root, name: name.trim(), sources, workspace: true, visibilityRoot: principal.projectRoot, openedAt: new Date().toISOString(), creation: { id: changeId, digest: inputDigest, author: principal.id } };
    await this.acquire(project); this.projects.push(project);
    await atomicJson(path.join(this.directory, 'projects.json'), this.projects);
    principal.selectedProjects = [...new Set([...(principal.selectedProjects ?? []), project.id])];
    await this.persistPrincipals();
    this.folderSelections = this.folderSelections.filter(s => !selectionIds.includes(s.id));
    return project;
  }
  async addSource(project: Project, root: string, principal: Principal, maximum: number) {
    this.liveBrowser(principal, 'project.source.add');
    const source = await this.selectedSource(root);
    // The project's own directory is already its root; mounting it again as @<sourceId>
    // would duplicate its tree in listings and walks.
    requireThat(source.root !== project.root, 'condition', 'That folder is already this project’s own folder.');
    const sources = [...(project.sources ?? []).filter(s => s.root !== project.root)];
    if (!sources.some(s => s.id === source.id)) {
      requireThat(sources.length < maximum, 'limit', 'This project has reached its source-folder limit. Existing folders remain available.', { limit: 'nativeFolders.maxSources', maximum });
      sources.push(source);
    }
    this.liveBrowser(principal, 'project.source.add'); project.sources = sources;
    await atomicJson(path.join(this.directory, 'projects.json'), this.projects);
    return project;
  }
  async open(relative: string) {
    requireThat(!relative.split('/').some(p => ['.rho', '.git'].includes(p)), 'scope', 'Internal owner state is not a project.');
    const root = await confined(this.root, relative);
    return this.openRoot(root);
  }
  // The example Rho ships is registered like any project, with the name it is listed under and
  // the version of the copy this folder is. It is not a different kind of project: the person
  // reads, edits, continues and removes it as they do their own.
  async openExample(project: Project) {
    const root = await fs.realpath(project.root);
    requireThat(root !== this.directory && !root.startsWith(this.directory + path.sep) && !this.directory.startsWith(root + path.sep) && root.startsWith(this.root + path.sep) && (await fs.stat(root)).isDirectory(), 'scope', 'The example project is registered inside the projects folder only.');
    const id = digest(root).slice(0, 32);
    const registered: Project = { ...project, id, root };
    const earlier = this.projects.find(p => p.id === id);
    if (earlier) return earlier;
    if (process.platform === 'win32' && !this.acquired.has(id)) {
      // Only the newly copied example can overlap its first database import
      // with desktop startup. Validate the volume and take the project lease
      // before listing it. Project access still awaits the full acquisition.
      const claim = await this.claimProject(registered);
      const opening = this.initializeProject(registered, claim);
      this.acquired.set(id, opening);
      // Keep the original failure for project access, even if nobody has
      // selected the example yet. Do not silently restart a failed import.
      void opening.catch(() => {});
    } else await this.acquire(registered);
    this.projects.push(registered);
    await atomicJson(path.join(this.directory, 'projects.json'), this.projects);
    return registered;
  }
  // Trusted native-dialog result only; never called with an HTTP-supplied path.
  async openSelected(root: string, principal: Principal, maxProjects: number) {
    // The local person's access does not expire; a linked tab's does. Demanding an expiry here
    // refused every folder this machine's own tab picked, after the person had chosen it.
    requireThat(this.principals.includes(principal) && principal.kind === 'browser' && principal.methods.includes('project.pick') && (!principal.expiresAt || Date.parse(principal.expiresAt) > Date.now()), 'unauthorized', 'This tab no longer has access. No selected folder was opened.');
    return this.openFor(root, principal, maxProjects);
  }
  // A folder the person named with their own state credential (`rho open`), as if they had chosen
  // it in the dialog: their tab gets that folder alone, kept across restarts.
  async openForPerson(root: string, person: Principal, maxProjects: number) {
    requireThat(this.principals.includes(person) && person.kind === 'browser' && !person.expiresAt, 'unauthorized', 'Only the person at this machine is given a folder this way.');
    return this.openFor(root, person, maxProjects);
  }
  private async openFor(root: string, principal: Principal, maxProjects: number) {
    const selected = principal.selectedProjects ?? [];
    const canonical = await fs.realpath(root), id = digest(canonical).slice(0, 32);
    requireThat(selected.includes(id) || selected.length < maxProjects, 'limit', 'This tab has reached its selected-project limit. Existing projects remain available.', { limit: 'nativeFolders.maxProjects', maximum: maxProjects });
    const project = await this.openRoot(canonical, true);
    // Grant exactly this project, never its parent, siblings or descendants as projects.
    principal.selectedProjects = [...new Set([...selected, project.id])];
    await this.persistPrincipals();
    return project;
  }
  private async openRoot(root: string, nativeSelected = false) {
    requireThat(!this.isInternalStatePath(root), 'scope', 'Internal owner state is not a project.');
    requireThat(root !== this.directory && !root.startsWith(this.directory + path.sep) && !this.directory.startsWith(root + path.sep) && (await fs.stat(root)).isDirectory(), 'scope', 'Select a project directory that does not contain service credentials or internal state.');
    const id = digest(root).slice(0, 32);
    let project = this.projects.find(p => p.id === id);
    if (!project) {
      // A folder opened again after it was removed is the project it was: its name and source folders.
      const kept = this.removed.find(r => r.project.id === id);
      project = kept ? { ...kept.project, openedAt: new Date().toISOString() } : { id, root, openedAt: new Date().toISOString(), ...(nativeSelected ? { nativeSelected: true as const } : {}) };
      await this.acquire(project);
      this.projects.push(project);
      await atomicJson(path.join(this.directory, 'projects.json'), this.projects);
      if (kept) { this.removed = this.removed.filter(r => r !== kept); await this.persistRemoved(); }
    } else await this.acquire(project);
    return project;
  }
  // Projects the person removed, so each can be listed again as it was: its record, where it stood
  // in the list and which tabs had been given it. Only the list changes; a folder, its files and
  // the records Rho keeps in it are never touched, and this service keeps its hold on a folder it
  // opened until it closes. At most `kept` are remembered; the oldest is forgotten first, and its
  // folder is then opened as any folder is.
  private removed: { project: Project; index: number; selectedBy: string[]; at: string }[] = [];
  private persistRemoved() { return atomicJson(path.join(this.directory, 'removed-projects.json'), this.removed); }
  async remove(project: Project, kept: number) {
    const index = this.projects.indexOf(project);
    requireThat(index >= 0, 'not_found', 'Project is not registered.');
    const selectedBy = this.principals.filter(p => p.selectedProjects?.includes(project.id)).map(p => p.id);
    this.projects.splice(index, 1);
    for (const p of this.principals) if (p.selectedProjects?.includes(project.id)) p.selectedProjects = p.selectedProjects.filter(id => id !== project.id);
    this.removed = [...this.removed.filter(r => r.project.id !== project.id), { project, index, selectedBy, at: new Date().toISOString() }].slice(-Math.max(0, kept));
    await atomicJson(path.join(this.directory, 'projects.json'), this.projects);
    await this.persistPrincipals(); await this.persistRemoved();
    return project;
  }
  async restore(id: string) {
    const listed = this.projects.find(p => p.id === id);
    if (listed) return listed;
    const kept = this.removed.find(r => r.project.id === id);
    requireThat(kept, 'not_found', 'This project is no longer kept to bring back. Open its folder again to list it.');
    requireThat(await fs.stat(kept.project.root).then(s => s.isDirectory(), () => false), 'not_found', 'Its folder is no longer where it was, so the project was not listed again.', { root: kept.project.root });
    await this.acquire(kept.project);
    this.projects.splice(Math.min(kept.index, this.projects.length), 0, kept.project);
    for (const p of this.principals) if (kept.selectedBy.includes(p.id)) p.selectedProjects = [...new Set([...p.selectedProjects ?? [], id])];
    this.removed = this.removed.filter(r => r !== kept);
    await atomicJson(path.join(this.directory, 'projects.json'), this.projects);
    await this.persistPrincipals(); await this.persistRemoved();
    return kept.project;
  }
  visible(project: Project, principal: Principal) {
    return (!principal.projectId || principal.projectId === project.id) && (!principal.projectRoot || project.root === principal.projectRoot || project.root.startsWith(principal.projectRoot + path.sep) || !!principal.selectedProjects?.includes(project.id));
  }
  // Kernel calls can run outside the project queue. Share the first lease attempt
  // within this service, keeping the filesystem lock exclusive across services.
  private leaseIdentities = new Map<string, string>();
  leaseIdentity(id: string) { return this.hasProjectLease(id) ? this.leaseIdentities.get(id) : undefined; }
  private projectLeases = new Map<string, () => boolean>();
  hasProjectLease(id: string) { return this.projectLeases.get(id)?.() === true; }
  private acquired = new Map<string, Promise<void>>();
  acquire(project: Project) {
    const existing = this.acquired.get(project.id);
    if (existing) return existing;
    const pending = this.claimProject(project).then(claim => this.initializeProject(project, claim)).catch(error => {
      this.acquired.delete(project.id);
      throw error;
    });
    this.acquired.set(project.id, pending);
    return pending;
  }
  private async claimProject(project: Project) {
    await this.checkFormat(project.root);
    const directory = await stateDirectory(project.root, '.rho');
    const release = await lease(directory);
    return { directory, release };
  }
  private async initializeProject(project: Project, { directory, release }: Awaited<ReturnType<State['claimProject']>>) {
    this.projectLeases.set(project.id, release.owns);
    this.leaseIdentities.set(project.id, release.nonce);
    try {
      await this.onAcquired?.(project, release.nonce);
      // Write discovery hints only after successful validation. Never follow
      // a project-provided link to a file outside the project.
      for (const [name, content] of [['README.md', rhoFolderNote], ['.ignore', '*\n'], ['.rgignore', '*\n']]) {
        const file = path.join(directory, name);
        try {
          const info = await fs.lstat(file).catch(e => { if (e.code !== 'ENOENT') throw e; });
          if (!info || (info.isFile() && info.nlink === 1 && info.size < 65536 && await fs.readFile(file, 'utf8') !== content))
            await atomicBytes(file, Buffer.from(content));
        } catch { /* Hints are optional. */ }
      }
      this.releases.push(release);
    } catch (error) {
      this.projectLeases.delete(project.id);
      this.leaseIdentities.delete(project.id);
      await release();
      throw error;
    }
  }
  // A listed project's record, to take it off the list. Its folder is not read, so a project
  // whose folder is gone from disk can still be removed.
  listed(id: string, principal: Principal) {
    requireThat(!principal.projectId || principal.projectId === id, 'scope', 'Credential belongs to a different project.');
    const project = this.projects.find(p => p.id === id);
    requireThat(project, 'not_found', 'Project is not registered.');
    requireThat(this.visible(project, principal), 'scope', 'Project is outside this credential’s selected folders.');
    return project;
  }
  async project(id: string, principal: Principal) {
    requireThat(!principal.projectId || principal.projectId === id, 'scope', 'Credential belongs to a different project.');
    const project = this.projects.find(p => p.id === id);
    requireThat(project, 'not_found', 'Project is not registered.');
    requireThat(this.visible(project, principal), 'scope', 'Project is outside this credential’s selected folders.');
    const rootExists = await fs.stat(project.root).then(stat => stat.isDirectory(), () => false);
    requireThat(rootExists, 'not_found', `Registered project folder is missing on disk: ${project.root}. Recreate the folder or run "rho remove --missing" to clean stale entries.`, { projectId: project.id, path: project.root, missingRoot: true });
    if (principal.projectRoot && !principal.selectedProjects?.includes(project.id)) await confined(principal.projectRoot, path.relative(principal.projectRoot, project.root) || '.');
    if (project.nativeSelected || project.workspace) requireThat(await fs.realpath(project.root) === project.root, 'scope', 'The selected project folder changed. Select it again in the system dialog.');
    // A project opened at the service root has no relative path; '.' is that same place.
    else await confined(this.root, path.relative(this.root, project.root) || '.');
    await this.acquire(project); return project;
  }
  async settleAcquisitions() {
    await Promise.allSettled(this.acquired.values());
  }
  async close() {
    await this.settleAcquisitions();
    // Transport identity writes can outlive the request that scheduled them.
    // Finish those writes before handing the state directory to another service.
    await this.principalWrites.catch(() => {});
    for (const release of this.releases.splice(0).reverse()) await release();
    this.projectLeases.clear();
    this.leaseIdentities.clear();
    this.acquired.clear();
  }
}
