import { paths } from '../storage/format.js';
import { coldRecords } from '../storage/migration.js';
import { ownerMetadata } from '../storage/metadata.js';
import type { RecordLayout } from '../storage/layout.js';
import { upgradeProjectReader } from '../project-format.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readAnnotationThreadCold, readOpenAnnotationSummaries } from '@rho-workspace/plugin-annotations';
import { WorkLayersService } from './service.js';
import { createProjectGraphPorts } from './ports.js';
import { foundationPaths } from '../foundation.js';
import { running } from '../running.js';
import { warnIfStaleService } from '../background.js';
import { isIgnoredProjectEntry } from '../project-ignore.js';
import { loadProjectIgnoreMatcher } from '../project-ignore-fs.js';
import { projectNotesPath } from '../project-notes.js';
import { externalProjectSources } from '../project-paths.js';

export interface DiscoveredProject {
  id: string;
  name: string;
  root: string;
  workspace?: boolean;
  sources?: Array<{ id: string; name?: string; root: string }>;
  stateDir: string;
  matchedVia: 'root' | 'source';
  matchedSource?: { id: string; name?: string; root: string };
}

const isWithinFolder = (candidate: string, base: string) =>
  candidate === base || candidate.startsWith(base.endsWith(path.sep) ? base : base + path.sep);

export async function discoverProjectRecord(folder: string, explicitStateDir?: string): Promise<DiscoveredProject | null> {
  const candidates = new Set<string>();
  if (explicitStateDir) candidates.add(path.resolve(explicitStateDir));
  for (const note of await running()) candidates.add(path.resolve(note.stateDirectory));
  candidates.add(path.resolve(foundationPaths().state));

  const parseSources = (raw: unknown): Array<{ id: string; name?: string; root: string }> =>
    Array.isArray(raw)
      ? raw.filter((s): s is { id: string; name?: string; root: string } => Boolean(s && typeof (s as any).id === 'string' && typeof (s as any).root === 'string'))
          .map(s => ({ id: s.id, ...(typeof s.name === 'string' && s.name ? { name: s.name } : {}), root: s.root }))
      : [];

  for (const stateDir of candidates) {
    const projects = await fs.readFile(path.join(stateDir, 'projects.json'), 'utf8')
      .then(text => JSON.parse(text) as Array<{ id?: unknown; name?: unknown; root?: unknown; workspace?: unknown; sources?: unknown }>)
      .catch(() => null);
    if (!Array.isArray(projects)) continue;
    let bestRoot: DiscoveredProject | null = null;
    let bestSource: { matchLen: number; project: DiscoveredProject } | null = null;
    for (const item of projects) {
      if (typeof item?.root !== 'string' || typeof item?.id !== 'string') continue;
      const itemRoot = item.root;
      const root = await fs.realpath(itemRoot).catch(() => path.resolve(itemRoot));
      const sources = parseSources(item.sources);
      const baseRecord = {
        id: item.id,
        name: typeof item.name === 'string' && item.name ? item.name : path.basename(root),
        root,
        ...(item.workspace === true ? { workspace: true } : {}),
        ...(sources.length ? { sources } : {}),
        stateDir,
      };
      if (isWithinFolder(folder, root)) {
        if (!bestRoot || root.length > bestRoot.root.length) {
          bestRoot = { ...baseRecord, matchedVia: 'root' };
        }
        continue;
      }
      for (const src of sources) {
        const srcRoot = await fs.realpath(src.root).catch(() => path.resolve(src.root));
        if (!isWithinFolder(folder, srcRoot)) continue;
        if (!bestSource || srcRoot.length > bestSource.matchLen) {
          bestSource = {
            matchLen: srcRoot.length,
            project: { ...baseRecord, matchedVia: 'source', matchedSource: { ...src, root: srcRoot } },
          };
        }
      }
    }
    if (bestRoot) return bestRoot;
    if (bestSource) return bestSource.project;
  }
  return null;
}

async function readColdAgentLabels(stateDir?: string, projectId?: string): Promise<Record<string, string>> {
  const file = path.join(stateDir ? path.resolve(stateDir) : foundationPaths().state, 'principals.json');
  try {
    const principals = JSON.parse(await fs.readFile(file, 'utf8')) as Array<{ id?: string; label?: string; projectId?: string }>;
    const labels: Record<string, string> = {};
    for (const p of Array.isArray(principals) ? principals : []) {
      if (typeof p?.id === 'string' && typeof p?.label === 'string' && p.label) {
        if (!projectId || !p.projectId || p.projectId === projectId) {
          labels[p.id] = p.label;
        }
      }
    }
    return labels;
  } catch {
    return {};
  }
}

export const graphCliUsage = `Inspect a project's layered work graph, emit a bounded SessionStart digest, or run a one-shot Stop handoff check without starting any runtime:
  rho graph digest [PROJECT_FOLDER] [--project FOLDER] [--state-dir DIR] [--max-tokens 350] [--json] [--hook-json] [--read-only]
  rho graph stop-check [PROJECT_FOLDER] [--project FOLDER] [--hook-json]
  rho graph read [PROJECT_FOLDER] [--project FOLDER] [--state-dir DIR] [--mode overview|node|support|search] [--node ID] [--claim ID] [--path FILE] [--query TEXT] [--before ISO] [--limit 50] [--cursor TOKEN] [--json] [--read-only]
  --read-only observes claim history without recording a baseline. Hooks always use this mode.
`;

async function readStdinJsonBounded(maxBytes = 65536, timeoutMs = 250): Promise<Record<string, unknown>> {
  if (process.stdin.isTTY) return {};
  return new Promise(resolve => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.removeListener('data', onData);
      process.stdin.removeListener('end', onEnd);
      process.stdin.removeListener('error', onEnd);
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        const parsed = raw ? JSON.parse(raw) : {};
        resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {});
      } catch {
        resolve({});
      }
    };
    const onData = (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (total < maxBytes) {
        chunks.push(buf.subarray(0, maxBytes - total));
        total += buf.byteLength;
      }
      if (total >= maxBytes) finish();
    };
    const onEnd = () => finish();
    const timer = setTimeout(finish, timeoutMs);
    timer.unref();
    process.stdin.on('data', onData);
    process.stdin.once('end', onEnd);
    process.stdin.once('error', onEnd);
    process.stdin.resume();
  });
}

const MAX_STOP_CHECK_FILES = 1000;
const MAX_STOP_CHECK_PER_DIR = 200;

async function hasRecentProjectFileWrite(projectRoot: string, sinceMs: number): Promise<boolean> {
  if (!Number.isFinite(sinceMs) || sinceMs <= 0) return false;
  const ignore = await loadProjectIgnoreMatcher(projectRoot);
  const queue: Array<{ dir: string; prefix: string; depth: number }> = [{ dir: projectRoot, prefix: '', depth: 0 }];
  let scanned = 0;

  while (queue.length > 0 && scanned < MAX_STOP_CHECK_FILES) {
    const { dir, prefix, depth } = queue.shift()!;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    let dirFiles = 0;
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const isDir = ent.isDirectory();
      if (isIgnoredProjectEntry(ent.name, isDir)) continue;
      if (depth === 0 && ent.name === projectNotesPath) continue;
      const relPath = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ignore(relPath, isDir)) continue;
      const full = path.join(dir, ent.name);
      if (isDir) {
        if (depth < 3) queue.push({ dir: full, prefix: relPath, depth: depth + 1 });
      } else if (ent.isFile()) {
        if (dirFiles >= MAX_STOP_CHECK_PER_DIR || scanned >= MAX_STOP_CHECK_FILES) break;
        dirFiles++;
        scanned++;
        const st = await fs.stat(full).catch(() => null);
        if (st && st.mtimeMs >= sinceMs - 1000) return true;
      }
    }
  }
  return false;
}

export async function evaluateStopCheck(
  projectRoot: string,
  payload: Record<string, unknown> = {},
  layout?: RecordLayout,
): Promise<{ decision?: 'block'; reason?: string }> {
  if (
    process.env.RHO_DISABLE_NOTES_INSTRUCTIONS === '1'
    || process.env.RHO_DISABLE_STOP_CHECK === '1'
    || payload.stop_hook_active === true
  ) {
    return {};
  }
  const rawSid = typeof payload.session_id === 'string' && payload.session_id.trim()
    ? payload.session_id.trim()
    : '';
  const safeSid = rawSid ? rawSid.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 96) : '';
  const markerDir = path.join(projectRoot, '.rho', 'cache', 'stop-check');
  const markerFile = safeSid ? path.join(markerDir, `${safeSid}.done`) : '';
  if (markerFile && await fs.stat(markerFile).then(() => true, () => false)) {
    return {};
  }

  // 1. Check for unanswered handed-off sticky notes (even if read via annotation.read without replying).
  const annotations = ownerMetadata(projectRoot, layout, 'annotations');
  const openNotes = await readOpenAnnotationSummaries(projectRoot, annotations).catch(() => []);
  const pendingHandoff = [];
  for (const n of openNotes) {
    if (!n.handedOff) continue;
    if (n.unread) {
      pendingHandoff.push(n);
      continue;
    }
    const thread = await readAnnotationThreadCold(projectRoot, n.annotationId, annotations).catch(() => null);
    const latestAuthor = String(thread?.messages?.at(-1)?.author ?? '');
    if (!latestAuthor.startsWith('agent:')) {
      pendingHandoff.push(n);
    }
  }

  // 2. Check active Rho conversation & project-notes.md section continuity (cold disk read only).
  let runningConvId: string | null = null;
  let runningSentMs = 0;
  const convDir = path.join(projectRoot, '.rho', 'rho', 'conversations');
  const convFiles = layout ? layout.store.ids('rho', 'conversation') : await fs.readdir(convDir).then(list => list.filter(n => n.startsWith('c-') && n.endsWith('.json'))).catch(() => []);
  for (const name of convFiles) {
    const conv = layout ? layout.store.snapshot(() => layout.conversations.load(name)) :
      await fs.readFile(path.join(convDir, name), 'utf8').then(t => JSON.parse(t)).catch(() => null);
    if (!conv || conv.trashedAt || !Array.isArray(conv.turns)) continue;
    const lastTurn = conv.turns.at(-1);
    if (lastTurn?.state === 'running') {
      const sentMs = Date.parse(String(lastTurn.sentAt ?? conv.updatedAt ?? ''));
      if (!runningConvId || sentMs >= runningSentMs) {
        runningConvId = String(conv.id);
        runningSentMs = Number.isFinite(sentMs) ? sentMs : Date.now() - 60_000;
      }
    }
  }

  const notesFile = path.join(projectRoot, projectNotesPath);
  const notesText = await fs.readFile(notesFile, 'utf8').catch(() => null);
  const notesLines = notesText ? notesText.replace(/\r\n/g, '\n').split('\n').length : 0;
  let missingNotesUpdate = false;
  if (runningConvId) {
    const markerStr = `<!-- rho:session ${runningConvId} -->`;
    const hasSessionSection = Boolean(notesText && notesText.includes(markerStr));
    if (!hasSessionSection) {
      const wroteFiles = await hasRecentProjectFileWrite(projectRoot, runningSentMs);
      if (wroteFiles || pendingHandoff.length > 0) {
        missingNotesUpdate = true;
      }
    }
  }

  if (!pendingHandoff.length && !missingNotesUpdate) {
    return {};
  }

  if (markerFile) {
    await fs.mkdir(markerDir, { recursive: true, mode: 0o700 }).catch(() => {});
    await fs.writeFile(markerFile, new Date().toISOString() + '\n', { mode: 0o600 }).catch(() => {});
  }

  if (pendingHandoff.length && missingNotesUpdate && runningConvId) {
    const first = pendingHandoff[0]!;
    const vStr = typeof first.version === 'number' ? String(first.version) : '<version>';
    return {
      decision: 'block',
      reason: `One-time Rho continuity check before finishing: complete both your project-notes.md section and reply to sticky note "${first.annotationId}" (${pendingHandoff.length} unread) in ONE zero-read call via rho_call({ operation: "notes.append", input: { changeId: "handoff-${runningConvId}", title: "<short title>", sections: { question: "...", keyResults: "...", files: "..." }, replies: [{ annotationId: "${first.annotationId}", expectedVersion: ${vStr}, text: "<concise status & verified artifact>" }] } }).`,
    };
  }
  const actions: string[] = [];
  if (pendingHandoff.length) {
    const first = pendingHandoff[0]!;
    const vStr = typeof first.version === 'number' ? String(first.version) : '<version>';
    actions.push(
      `Reply to handed-off sticky note "${first.annotationId}" (${pendingHandoff.length} unread) via rho_call({ operation: "annotation.reply", input: { annotationId: "${first.annotationId}", expectedVersion: ${vStr}, changeId: "reply-${first.annotationId}", text: "<concise status & verified artifact>" } })`,
    );
  }
  if (missingNotesUpdate && runningConvId) {
    actions.push(
      `Record your concise <=25-line session section in 1 zero-read call via rho_call({ operation: "notes.append", input: { changeId: "notes-${runningConvId}", title: "<short title>", sections: { question: "...", dataAndMethod: "...", keyResults: "...", files: "..." } } })`,
    );
  }
  return {
    decision: 'block',
    reason: `One-time Rho continuity check before finishing: ${actions.join('; ')}.`,
  };
}

export async function graphCli(args: string[]): Promise<number> {
  const sub = args[0] && !args[0].startsWith('-') ? args[0] : 'digest';
  const rest = args[0] && !args[0].startsWith('-') ? args.slice(1) : args;
  const fail = (code: number, msg: string) => {
    process.stderr.write(msg.trimEnd() + '\n');
    return code;
  };

  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        project: { type: 'string' },
        'state-dir': { type: 'string' },
        'max-tokens': { type: 'string' },
        mode: { type: 'string' },
        node: { type: 'string' },
        claim: { type: 'string' },
        path: { type: 'string' },
        query: { type: 'string' },
        before: { type: 'string' },
        limit: { type: 'string' },
        cursor: { type: 'string' },
        json: { type: 'boolean' },
        'hook-json': { type: 'boolean' },
        'read-only': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (err) {
    return fail(2, (err instanceof Error ? err.message : String(err)) + '\n\n' + graphCliUsage);
  }

  const { values, positionals } = parsed;
  if (values.help) {
    process.stdout.write(graphCliUsage);
    return 0;
  }
  if (!['digest', 'read', 'stop-check'].includes(sub)) {
    return fail(2, `Unknown graph subcommand "${sub}". Use "digest", "read" or "stop-check".\n\n` + graphCliUsage);
  }

  const rawFolder = values.project ?? positionals[0] ?? process.cwd();
  const folder = await fs.realpath(path.resolve(rawFolder)).catch(() => null);
  if (!folder) {
    if (sub === 'stop-check' && values['hook-json']) {
      process.stdout.write('{}\n');
      return 0;
    }
    return fail(1, `Project folder does not exist: ${rawFolder}`);
  }
  const discovered = await discoverProjectRecord(folder, values['state-dir']).catch(() => null);
  const root = discovered?.root ?? folder;
  let layout: RecordLayout | undefined;
  try {
    if (discovered && root !== folder && sub === 'stop-check') await paths({ root: folder });
    layout = await coldRecords({ root, id: discovered?.id });
  } catch (error) {
    const message = error instanceof Error && error.message === upgradeProjectReader
      ? upgradeProjectReader : 'Rho could not safely check the project records. Work history is unknown.';
    if (!values['hook-json']) return fail(1, message);
    const warning = sub === 'digest'
      ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: message } }
      : { systemMessage: message };
    process.stdout.write(JSON.stringify(warning) + '\n');
    return 0;
  }
  const service = new WorkLayersService();
  try {
    if (sub === 'stop-check') {
      const stdinPayload = values['hook-json'] ? await readStdinJsonBounded() : {};
      const decision = await evaluateStopCheck(root, stdinPayload, layout);
      process.stdout.write(JSON.stringify(decision) + '\n');
      return 0;
    }
    if (!values['hook-json'] && discovered) await warnIfStaleService(discovered.stateDir).catch(() => {});
    const project = discovered
      ? {
          id: discovered.id,
          root: discovered.root,
          name: discovered.name,
          ...(discovered.workspace ? { workspace: true } : {}),
          ...(discovered.sources ? { sources: discovered.sources } : {}),
        }
      : { id: 'cli:' + path.basename(folder), root: folder, name: path.basename(folder) };
    const stateDir = values['state-dir'] ?? discovered?.stateDir;
    const coldPorts = createProjectGraphPorts(project, {
      layout,
      readColdAgentLabels: () => readColdAgentLabels(stateDir, discovered?.id),
    });
    coldPorts.observeOnly = !!layout || values['hook-json'] || values['read-only'];
    if (layout) {
      coldPorts.metadata = ownerMetadata(root, layout, 'rho');
      coldPorts.consoleMetadata = ownerMetadata(root, layout, 'console');
      const reader = layout.store.owner('rho');
      coldPorts.claims = { read: () => reader.read('metadata', 'rho/claims-ledger.json'), publish: async () => false };
    }
    if (discovered) coldPorts.execution = {};
    if (sub === 'digest') {
      const maxTokens = values['max-tokens'] ? Number.parseInt(values['max-tokens'], 10) : 350;
      if (!Number.isFinite(maxTokens) || maxTokens < 50 || maxTokens > 2000) {
        return fail(2, 'Choose --max-tokens between 50 and 2000.');
      }
      const res = await service.digest(project, maxTokens, coldPorts);
      const hasPathContext = Boolean(
        project.workspace
        || externalProjectSources({
          root: project.root,
          sources: (project.sources ?? []).map(s => ({ id: s.id, name: s.name ?? '', root: s.root })),
        }).length > 0,
      );
      if (values['hook-json']) {
        const rawConvId = typeof process.env.RHO_CONVERSATION_ID === 'string'
          ? process.env.RHO_CONVERSATION_ID.replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 128)
          : '';
        const sessionAttr = rawConvId ? ` session="${rawConvId}"` : '';
        let emitEmptyRhoGuard = false;
        if (!res.hasPriorWork && !hasPathContext && !res.observationIssues?.length) {
          const hasRhoStateDir = await fs.stat(path.join(project.root, '.rho')).then(s => s.isDirectory(), () => false);
          if (hasRhoStateDir) {
            const entries = await fs.readdir(project.root, { withFileTypes: true }).catch(() => []);
            emitEmptyRhoGuard = entries.some(e => !isIgnoredProjectEntry(e.name, e.isDirectory()));
          }
        }
        let contextText = '';
        if (res.hasPriorWork || hasPathContext || res.observationIssues?.length) {
          contextText = sessionAttr
            ? res.digest.replace(/^<rho_work_state_digest\b/, `<rho_work_state_digest${sessionAttr}`)
            : res.digest;
        } else if (emitEmptyRhoGuard || rawConvId) {
          const tag = rawConvId ? 'rho_session_context' : 'rho_work_state_digest';
          const rootPart = rawConvId ? ` root="${project.root}"` : '';
          const guardLine = emitEmptyRhoGuard
            ? 'No prior work lines or open notes yet; treat .rho/ as private host state and do not inspect it (only .rho/scratch/ is writable for temp files).'
            : 'No prior work lines or open notes yet.';
          contextText = `<${tag}${sessionAttr} project="${project.name}"${rootPart} revision="${res.revision}">\n${guardLine}\n</${tag}>`;
        }
        process.stdout.write(JSON.stringify(
          contextText
            ? {
                hookSpecificOutput: {
                  hookEventName: 'SessionStart',
                  additionalContext: contextText,
                },
              }
            : {},
        ) + '\n');
      } else if (values.json) {
        process.stdout.write(JSON.stringify(res) + '\n');
      } else {
        for (const issue of res.observationIssues ?? []) process.stderr.write(issue + '\n');
        process.stdout.write(res.digest + '\n');
      }
      return 0;
    }

    const limit = values.limit ? Number.parseInt(values.limit, 10) : undefined;
    const mode = values.mode as 'overview' | 'node' | 'support' | 'search' | undefined;
    if (mode !== undefined && !['overview', 'node', 'support', 'search'].includes(mode)) {
      return fail(2, 'Choose --mode overview, node, support or search.');
    }
    const result = await service.read(project, {
      ...(mode ? { mode } : {}),
      ...(values.node ? { nodeId: values.node } : {}),
      ...(values.claim ? { claimId: values.claim } : {}),
      ...(values.path ? { path: values.path } : {}),
      ...(values.query ? { query: values.query } : {}),
      ...(values.before ? { before: values.before } : {}),
      ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
      ...(values.cursor ? { cursor: values.cursor } : {}),
    }, coldPorts);
    if (values.json) {
      process.stdout.write(JSON.stringify(result) + '\n');
    } else {
      const topo = typeof result.topology === 'string' ? result.topology + '\n\n' : '';
      process.stdout.write(topo + JSON.stringify(result, null, 2) + '\n');
    }
    return 0;
  } finally {
    service.close();
    await layout?.store.close();
  }
}
