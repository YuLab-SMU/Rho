import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { confined, requireThat } from '@rho-workspace/plugin-contracts';
import type { CoreBridge } from '../bridge.js';
import type { Plugins } from '../plugins.js';
import type { Principal, Project } from '../state.js';
import type { Requests } from '../requests.js';
import type { Workspace } from '../workspace.js';
import { Capabilities } from '../capabilities.js';
import { readRestoreJournal, type RestoreJournalRecord } from '../restore-guard.js';
import { currentBuildStamp, processBuildStamp } from '../build-stamp.js';
import { readCachedUpdate } from '../update-check.js';
import { foundationPaths } from '../foundation.js';
import { storageWarnings } from '../storage/warnings.js';
import { volume } from '../storage/volume.js';
import { externalProjectSources } from '../project-paths.js';

export interface ProjectDoctorContext {
  project: Project;
  principal: Principal;
  stateDir: string;
  bridge: CoreBridge;
  plugins: Plugins;
  requests: Requests;
  tornRestores: ReadonlyMap<string, RestoreJournalRecord>;
  config: {
    agentBackend?: string;
    acpCommand?: { file: string; args: string[] };
    claude?: string;
    codex?: string;
  };
}

export async function handleProjectDoctor(ctx: ProjectDoctorContext, b: any) {
  const { project: p, principal, stateDir, bridge, plugins, requests, tornRestores, config } = ctx;
  const checks: Array<{ id: string; state: 'ok' | 'warn' | 'fail'; detail: string; remedy: string }> = [];
  const add = (id: string, state: 'ok' | 'warn' | 'fail', detail: string, remedy = '') => checks.push({ id, state, detail, remedy });
  const storage = plugins.records.get(p.id)?.store;
  if (storage?.warning) add('project-records', 'warn', storage.warning, 'Finish long reads and check again.');
  const disk = await volume(p.root);
  if (disk !== 'local') add('project-volume', 'warn', disk === 'network' ? 'This project is on a network volume.' : 'Could not confirm a local project volume.',
    'Keep the project on a local volume and add network data as a source before upgrading its records.');
  for (const warning of await storageWarnings(p.root)) add(warning.id, 'warn', warning.detail, warning.remedy);
  // Write access is the check that a restricted sandbox fails, silently, at the
  // first picker instead of here.
  for (const [id, directory] of [['project-write', p.root], ['state-write', stateDir]] as const) {
    const probe = path.join(directory, '.rho-doctor-' + randomBytes(6).toString('hex'));
    try { await fs.writeFile(probe, 'probe', { mode: 0o600 }); await fs.unlink(probe); add(id, 'ok', `Rho can write in ${directory}.`); }
    catch (e: any) { add(id, 'fail', `Rho cannot write in ${directory} (${e.code ?? e.message}).`, 'Grant this process write access to that folder, or start Rho outside a restricting sandbox.'); }
  }
  const core = await bridge.capability(p.root);
  const socket = path.join(p.root, '.rho/host.sock');
  if (core.exitCode === 0) {
    const executors: any[] = core.reply.value.executors ?? [];
    const r = executors.find(x => x.name === 'r');
    add('core', 'ok', `A Core Host is serving this project (${r?.program ?? 'no R executor'}).`);
    if (!r || r.program !== bridge.rscript) add('core-executor', 'warn', `The running Host's R executor is ${r?.program ?? 'absent'}, not ${bridge.rscript}.`, 'Stop that Host or start Rho with the same --rscript it was given.');
  // A Windows Host serves a named pipe and leaves no socket behind.
  } else if (process.platform !== 'win32' && await fs.lstat(socket).then(() => true, () => false)) {
    add('core', 'warn', `A socket remains at ${socket} but no Host answers.`, 'Stop the service that owned it, or remove the stale socket after inspecting the original requests.');
  } else if (!bridge.binary) add('core', b.intent === 'run-r' ? 'fail' : 'ok', 'Core is not selected. Native Agent tools are available; managed runs and Host activity need Core.', 'Select --core or RHO_CORE_BINARY when those capabilities are needed.');
  else add('core', 'ok', 'No Host is running; an explicitly selected managed operation starts one.');
  const rscriptAvailable = await fs.access(bridge.rscript, fs.constants.X_OK).then(() => true, () => false);
  add('rscript', rscriptAvailable ? 'ok' : b.intent === 'run-r' ? 'fail' : 'warn', rscriptAvailable ? `R is available at ${bridge.rscript}.` : `The optional managed R entry is unavailable at ${bridge.rscript}. Native Agent tools remain available.`, rscriptAvailable ? '' : 'For managed R scripts, select an existing Rscript with --rscript or RHO_RSCRIPT.');
  // Conversations drive the person's installed Claude Code or Codex; the package carries none.
  const agentCommand = await import('@rho-workspace/plugin-agent/acp-command').catch(() => null);
  if (config.agentBackend === 'acp') {
    const cmd = config.acpCommand;
    add('agents', cmd?.file ? 'ok' : 'warn', cmd?.file ? `A generic ACP agent is configured (${cmd.file} ${cmd.args.join(' ')}).` : 'No ACP agent command is configured.',
      cmd?.file ? '' : 'Start Rho with --agent-backend acp --acp-command <argv> or RHO_ACP_COMMAND.');
  } else if (agentCommand) {
    const claude = config.claude ?? process.env.RHO_CLAUDE, codex = config.codex ?? process.env.RHO_CODEX;
    const env = { ...process.env, ...(claude ? { CLAUDE_CODE_EXECUTABLE: claude } : {}), ...(codex ? { CODEX_PATH: codex } : {}) };
    const preferred = config.agentBackend === 'codex-acp' ? 'codex' : 'claude', other = preferred === 'codex' ? 'claude' : 'codex';
    const [missing, otherMissing] = [agentCommand.missingClient(preferred, env), agentCommand.missingClient(other, env)];
    const name = { claude: 'Claude Code', codex: 'Codex' };
    add('agents', missing ? 'warn' : 'ok', missing ? [missing, otherMissing ?? `${name[other]} is installed.`].join(' ') : otherMissing ? `${name[preferred]} is installed. ${otherMissing}` : 'Claude Code and Codex are installed.',
      missing ? `Install ${name[preferred]}, or select its executable with --${preferred}.` : '');
  }
  const runs = await requests.list(principal).catch(() => []);
  const unfinished = runs.filter(run => ['active', 'unobserved', 'unknown'].includes(run.execution));
  add('runs', unfinished.length ? 'warn' : 'ok', unfinished.length ? `${unfinished.length} run(s) have no settled outcome: ${unfinished.slice(0, 3).map(run => run.operationId).join(', ')}.` : 'No run needs attention.', unfinished.length ? 'Read each run with action.lookup before submitting anything again.' : '');
  const tornRestore = await readRestoreJournal(stateDir, p.id).catch(() => tornRestores.get(p.id) ?? null);
  if (tornRestore) {
    add('restore-journal', 'fail', `An earlier workspace restore from "${tornRestore.archiveSource}" (started ${tornRestore.startedAt}) did not complete and may have left torn state.`, `Re-run workspace.restore with source "${tornRestore.archiveSource}" after verifying live runtimes are stopped to converge cleanly.`);
  } else {
    add('restore-journal', 'ok', 'No unfinished workspace restore journal is present.');
  }
  const catalog: any = await new Capabilities(plugins, p).catalog(principal).catch(() => null);
  const owners: any[] = catalog?.plugins ?? [];
  const absent = owners.filter(entry => entry.packagePresent === false).map(entry => entry.id);
  const disabled = owners.filter(entry => entry.projectEnabled === false).map(entry => entry.id);
  add('plugins', absent.length ? 'fail' : 'ok',
    absent.length ? `Selected owners are not installed: ${absent.join(', ')}.` : disabled.length ? `Installed owners are disabled for this project: ${disabled.join(', ')}.` : 'Every selected owner is installed and enabled.',
    absent.length ? 'Install the missing owner packages, or select fewer with --plugins.' : disabled.length ? 'Enable them with capability.configure if this project needs them.' : '');
  const [runningStamp, diskStamp] = await Promise.all([processBuildStamp(), currentBuildStamp()]);
  const cachedUpdate = await readCachedUpdate(foundationPaths(), runningStamp.version).catch(() => null);
  if (diskStamp.buildId !== runningStamp.buildId) {
    add('rho-version', 'warn',
      `This Rho service is running an older build (${runningStamp.version}/${runningStamp.buildId}) than disk (${diskStamp.version}/${diskStamp.buildId}).`,
      'Run `rho restart --if-stale` after checking with the person.');
  } else if (cachedUpdate?.updateAvailable) {
    add('rho-version', 'warn',
      `Rho ${cachedUpdate.latestVersion} is available (running ${runningStamp.version}).`,
      'Run `rho upgrade --check` or `rho upgrade --apply --restart` after checking with the person.');
  } else {
    add('rho-version', 'ok', `Rho ${runningStamp.version} matches the build on disk.`);
  }
  // An intent answers "what do I need to do this here", so a session grant is
  // chosen from the contract instead of assembled by trial and error.
  const needs: Record<string, string[]> = {
    'run-r': ['action.submit', 'action.lookup', 'artifact.check', 'document.open', 'document.save', 'resource.register'],
    'edit-documents': ['document.open', 'document.read', 'document.edit', 'document.save', 'document.undoOwn'],
    'inspect-tables': ['resource.register', 'data.page', 'data.plot'],
    'present': ['composition.apply', 'capability.list']
  };
  const intent = b.intent ? needs[b.intent] : undefined;
  const answer = !b.intent ? null : {
    id: b.intent,
    methods: intent ?? [],
    missing: (intent ?? []).filter(method => !(principal.methods ?? []).includes(method)),
    ready: checks.every(check => check.state !== 'fail')
  };
  return { ok: checks.every(check => check.state !== 'fail'), checks, intent: answer };
}

export async function handleProjectEntries(p: Project, b: any, limit: number) {
  const sources = p.sources ?? [];
  const requested: string = b.path ?? '.';
  // A source folder is addressed as @<sourceId>/<path>, the same reference the file and
  // document owners resolve, so what this lists is what opening will accept. The project
  // directory keeps plain relative paths; nothing is unioned or copied into it.
  const alias = /^@([^/]+)(?:\/(.*))?$/.exec(requested);
  const source = alias ? sources.find(entry => entry.id === alias[1]) : undefined;
  requireThat(!alias || source, 'scope', 'This source folder is not part of the project.');
  if (source) {
    // A folder that moved is reported, never silently followed to whatever is there now.
    const current = await fs.realpath(source.root).catch(() => null);
    requireThat(current === source.root, 'scope', current
      ? 'A source folder changed location. Add its current location before listing it.'
      : 'A source folder is missing. Add its current location before listing it.');
  }
  const base = source?.root ?? p.root, within = source ? 'Only folders inside this source folder can be listed.' : 'Only folders inside this project can be listed.';
  const at = (relative: string) => source ? '@' + source.id + (relative ? '/' + relative : '') : relative;
  let directory: string;
  try { directory = await confined(base, alias ? (alias[2] ?? '.') || '.' : requested); }
  catch { requireThat(false, 'scope', within); }
  const canonical = await fs.realpath(directory);
  requireThat(canonical === base || canonical.startsWith(base + path.sep), 'scope', within);
  requireThat((await fs.lstat(canonical)).isDirectory(), 'invalid', 'That entry is a file, not a folder.');
  const relative = path.relative(base, canonical).split(path.sep).join('/');
  let dirents: import('node:fs').Dirent[] = [];
  try { dirents = await fs.readdir(canonical, { withFileTypes: true }); } catch (e: any) { if (e.code !== 'ENOENT') throw e; }
  type CandidateEntry = {
    path: string;
    name: string;
    kind: 'file' | 'folder';
    hidden: boolean;
    externalSource?: boolean;
    absPath?: string;
  };
  const candidates: CandidateEntry[] = [];
  for (const dirent of dirents) {
    const name = dirent.name;
    if (['.rho', '.git', '.DS_Store'].includes(name)) continue;
    if (dirent.isSymbolicLink()) continue;
    let kind: 'file' | 'folder' | null = dirent.isDirectory() ? 'folder' : dirent.isFile() ? 'file' : null;
    if (!kind) {
      // Filesystems with DT_UNKNOWN (e.g. XFS/NFS without d_type) fall back to lstat.
      const stat = await fs.lstat(path.join(canonical, name)).catch(() => null);
      if (!stat || stat.isSymbolicLink()) continue;
      kind = stat.isDirectory() ? 'folder' : stat.isFile() ? 'file' : null;
      if (!kind) continue;
    }
    const entryPath = at((relative ? relative + '/' : '') + name);
    candidates.push({ path: entryPath, name, kind, hidden: name.startsWith('.'), absPath: path.join(canonical, name) });
  }
  // The project's own folder opens with the folders it works in beside its contents, so a
  // project made from source folders does not read as empty. External source folders mount
  // at the project root only (never inside subfolders), and any legacy self-reference is skipped.
  if (!alias && !relative) for (const entry of sources) {
    if (entry.root === p.root) continue;
    candidates.push({ path: '@' + entry.id, name: entry.name, kind: 'folder', hidden: false, externalSource: true });
  }
  const collator = new Intl.Collator();
  candidates.sort((a, c) => collator.compare(a.name, c.name) || collator.compare(a.path, c.path));
  const total = candidates.length;
  const sliced = candidates.slice(0, limit);
  const entries: Array<{ path: string; name: string; kind: 'file' | 'folder'; bytes: number; hidden: boolean; modifiedAt?: string }> = [];
  // Slice BEFORE statting so 50k-file directories only pay <= `limit` bounded-parallel lstat calls.
  const STAT_CONCURRENCY = 16;
  const statted = new Array<(typeof entries)[number] | null>(sliced.length).fill(null);
  let nextIdx = 0;
  const statWorker = async () => {
    while (nextIdx < sliced.length) {
      const i = nextIdx++;
      const item = sliced[i]!;
      if (item.externalSource || !item.absPath) {
        statted[i] = { path: item.path, name: item.name, kind: item.kind, bytes: 0, hidden: item.hidden };
        continue;
      }
      const stat = await fs.lstat(item.absPath).catch(() => null);
      if (!stat || stat.isSymbolicLink()) continue;
      const kind = stat.isDirectory() ? 'folder' as const : stat.isFile() ? 'file' as const : null;
      if (!kind) continue;
      // When a file last changed on disk, so a view can say what changed while work ran.
      statted[i] = { path: item.path, name: item.name, kind, bytes: kind === 'file' ? stat.size : 0, hidden: item.hidden, modifiedAt: stat.mtime.toISOString() };
    }
  };
  await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, sliced.length) }, statWorker));
  for (const item of statted) if (item) entries.push(item);
  const externalSources = (!alias && !relative) ? externalProjectSources(p) : [];
  return {
    entries,
    total,
    truncated: total > limit,
    roots: [at(relative) || '.'],
    path: at(relative),
    ...(!alias && !relative ? { projectRoot: p.root, ...(externalSources.length ? { sources: externalSources } : {}) } : {}),
  };
}

export async function handleProjectOpenFile(
  p: Project,
  principal: Principal,
  owners: ReturnType<Plugins['project']>,
  workspace: Workspace,
  emit: (p: Project, type: string, subject: string) => Promise<void>,
  b: any,
) {
  const document = await owners.need('documents').open(b.path, principal.id);
  const components: any[] = (owners as any).assembly?.catalog?.components ?? [];
  const editor = components.filter(component => component.id === 'rho.editor').sort((a, c) => c.version.localeCompare(a.version))[0];
  requireThat(editor, 'unavailable', 'This build selects no document editor, so the file was opened but cannot be shown.');
  // One editor per document: every view already bound to this document is folded into
  // a single one, so opening the same file twice never stacks duplicate tabs.
  // No layout yet is the first open, not a missing record: start one. A missing
  // layout arrives as a bare ENOENT, so the code is checked structurally rather
  // than by class or kind.
  const current = await workspace.read(b.compositionId).catch(error => {
    const { kind, code } = (error ?? {}) as any;
    if (kind === 'not_found' || code === 'ENOENT') return null;
    throw error;
  });
  const rootId: string = current?.rootId ?? 'root';
  const existing: any[] = current?.nodes ?? [];
  const sameDocument = existing.filter(node => node.kind === 'view' && node.bindings?.document?.documentId === document.id
    && (node.bindings.document.kind === 'live-document' || node.bindings.document.version === document.version));
  const viewId = sameDocument[0]?.id ?? 'doc-' + document.id.slice(0, 12);
  const folded = new Set(sameDocument.map(node => node.id as string));
  const group = existing.find(node => node.id === rootId && node.kind === 'group') ?? { id: rootId, kind: 'group', children: [] };
  const kept = existing.filter(node => node.id !== rootId && !folded.has(node.id));
  const children = [...(group.children as string[]).filter((id: string) => !folded.has(id) && id !== viewId), viewId];
  const view = { id: viewId, kind: 'view' as const, component: editor.id as string, version: editor.version as string, props: { title: path.basename(document.path) }, bindings: { document: { kind: 'live-document' as const, documentId: document.id } } };
  const composition = await workspace.apply({ compositionId: b.compositionId, expectedVersion: b.expectedVersion, changeId: b.changeId, operations: [{ op: 'replace', rootId, nodes: [{ ...group, children }, ...kept, view] }] }, principal.id);
  await emit(p, 'composition.changed', b.compositionId);
  return { document, viewId, composition };
}
