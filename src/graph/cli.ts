import { paths } from '../storage/format.js';
import { coldRecords } from '../storage/migration.js';
import { ownerMetadata } from '../storage/metadata.js';
import type { RecordLayout } from '../storage/layout.js';
import { upgradeProjectReader } from '../project-format.js';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { confined } from '@rho-workspace/plugin-contracts';
import {
  readAnnotationThreadCold,
  readOpenAnnotationSummaries,
  type OpenAnnotationSummary,
} from '@rho-workspace/plugin-annotations';
import { peekDocument } from '@rho-workspace/plugin-documents';
import { ProjectPaths } from '@rho-workspace/plugin-files';
import { WorkLayersService } from './service.js';
import { createProjectGraphPorts } from './ports.js';
import { compileAtomicGraph, computeBlastRadius } from './grammar.js';
import {
  COORDINATION_LIMITS,
  computeSceneSignals,
  readCoordinationEvents,
  sha256Bytes,
  type ContestedFileSignal,
  type CoordinationEvent,
  type HandoffReceipt,
  type SceneSignals,
  type WriteReceipt,
} from './coordination-store.js';
import { detectScriptLanguage, parseScriptAstLineage } from './ast-lineage.js';
import { detectSessionTableCollapses } from './table-baselines.js';
import { findingChecks, findingLimits, type FindingCheck } from './finding-check.js';
import { computeClaimId } from './hash.js';
import { foundationPaths } from '../foundation.js';
import { running } from '../running.js';
import { warnIfStaleService } from '../background.js';
import { isIgnoredProjectEntry } from '../project-ignore.js';
import { linksOf, plainText } from '../notes-links.js';
import { notesMeaning, type SessionMeaning, type Statement } from '../notes-meaning.js';
import { projectNotesPath } from '../project-notes.js';
import { externalProjectSources } from '../project-paths.js';
import type { PathScope, ScriptAstSummary } from '../work-graph.js';
import type { Claim } from '../work-layers.js';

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
  else {
    // Never let another service's registered ancestor swallow an isolated cold project.
    for (const note of await running()) candidates.add(path.resolve(note.stateDirectory));
    candidates.add(path.resolve(foundationPaths().state));
  }

  const parseSources = (raw: unknown): Array<{ id: string; name?: string; root: string }> =>
    Array.isArray(raw)
      ? raw.filter((s): s is { id: string; name?: string; root: string } => Boolean(s && typeof (s as any).id === 'string' && typeof (s as any).root === 'string'))
          .map(s => ({ id: s.id, ...(typeof s.name === 'string' && s.name ? { name: s.name } : {}), root: s.root }))
      : [];

  const hasOwnRho = await fs.stat(path.join(folder, '.rho')).then(s => s.isDirectory(), () => false);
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
        // Never shadow an explicit nested project folder that has its own `.rho/` state
        // with a strictly shallower ancestor project from another state directory.
        if (hasOwnRho && root !== folder) continue;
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

export const graphCliUsage = `Inspect a project's layered work graph, coordination state, bounded SessionStart digest, or one-shot Stop handoff check without starting any runtime:
  rho graph digest [PROJECT_FOLDER] [--project FOLDER] [--state-dir DIR] [--max-tokens 350] [--json] [--hook-json] [--read-only]
  rho graph stop-check [PROJECT_FOLDER] [--project FOLDER] [--hook-json]
  rho graph read [PROJECT_FOLDER] [--project FOLDER] [--state-dir DIR] [--mode overview|node|support|search] [--node ID] [--claim ID] [--path FILE] [--query TEXT] [--before ISO] [--limit 50] [--cursor TOKEN] [--json] [--read-only]
  rho graph coordination [PROJECT_FOLDER] [--project FOLDER] [--state-dir DIR] [--limit 50] [--json]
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

interface StopConversationRecord {
  id: string;
  acpSessionId?: string;
  nativeSessionId?: string;
  principal?: string;
  running: boolean;
  turnStartMs?: number;
}

interface SessionFindingConflict {
  line: number;
  check: FindingCheck;
}

function pickNonEmptyString(...values: unknown[]): string {
  for (const val of values) {
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return '';
}

async function loadStopConversations(projectRoot: string, layout?: RecordLayout): Promise<StopConversationRecord[]> {
  const convDir = path.join(projectRoot, '.rho', 'rho', 'conversations');
  const names = layout
    ? layout.store.ids('rho', 'conversation')
    : await fs.readdir(convDir).then(list => list.filter(n => n.startsWith('c-') && n.endsWith('.json'))).catch(() => []);
  const out: StopConversationRecord[] = [];
  for (const name of names) {
    const conv = layout
      ? layout.store.snapshot(() => layout.conversations.load(name))
      : await fs.readFile(path.join(convDir, name), 'utf8').then(t => JSON.parse(t)).catch(() => null);
    if (!conv || conv.trashedAt || !Array.isArray(conv.turns) || typeof conv.id !== 'string' || !conv.id.trim()) continue;
    const lastTurn = conv.turns.at(-1);
    const turnStartRaw = typeof lastTurn?.startedAt === 'string' && lastTurn.startedAt
      ? lastTurn.startedAt
      : (typeof lastTurn?.sentAt === 'string' ? lastTurn.sentAt : '');
    const turnStartMs = turnStartRaw ? Date.parse(turnStartRaw) : NaN;
    out.push({
      id: conv.id.trim(),
      ...(typeof conv.acpSessionId === 'string' && conv.acpSessionId.trim() ? { acpSessionId: conv.acpSessionId.trim() } : {}),
      ...(typeof conv.nativeSessionId === 'string' && conv.nativeSessionId.trim() ? { nativeSessionId: conv.nativeSessionId.trim() } : {}),
      ...(typeof conv.principal === 'string' && conv.principal.trim() ? { principal: conv.principal.trim() } : {}),
      running: lastTurn?.state === 'running',
      ...(Number.isFinite(turnStartMs) ? { turnStartMs } : {}),
    });
  }
  return out;
}

function resolveStopSessionIdentity(
  payload: Record<string, unknown>,
  convs: readonly StopConversationRecord[],
  meanings: readonly SessionMeaning[],
  openNotes: readonly OpenAnnotationSummary[],
): {
  runningConvId: string | null;
  runningConv: StopConversationRecord | null;
  sessionAliases: Set<string>;
  legacySingleFallback: boolean;
} {
  const explicitConvId = pickNonEmptyString(payload.runningConvId, payload.conversationId, payload.conversation_id);
  const envConvId = pickNonEmptyString(process.env.RHO_CONVERSATION_ID);
  const rawSid = pickNonEmptyString(payload.session_id);
  const findByAnyId = (id: string) =>
    convs.find(c => c.id === id || c.acpSessionId === id || c.nativeSessionId === id) ?? null;

  let runningConvId: string | null = null;
  let runningConv: StopConversationRecord | null = null;
  let legacySingleFallback = false;

  if (explicitConvId) {
    runningConv = findByAnyId(explicitConvId);
    runningConvId = runningConv?.id ?? explicitConvId;
  } else if (rawSid) {
    const matched = findByAnyId(rawSid);
    if (matched) {
      runningConv = matched;
      runningConvId = matched.id;
    } else if (envConvId) {
      runningConv = findByAnyId(envConvId);
      runningConvId = runningConv?.id ?? envConvId;
    } else {
      const mentionedInNotes = meanings.some(s => s.conversationId === rawSid);
      const targetedByNote = openNotes.some(n => n.handoffTarget?.conversationId === rawSid);
      if (mentionedInNotes || targetedByNote) {
        runningConvId = rawSid;
      } else {
        const runningConvs = convs.filter(c => c.running);
        if (convs.length === 1 && runningConvs.length === 1 && !runningConvs[0]!.acpSessionId && !runningConvs[0]!.nativeSessionId) {
          runningConv = runningConvs[0]!;
          runningConvId = runningConv.id;
          legacySingleFallback = true;
        } else {
          runningConvId = rawSid;
        }
      }
    }
  } else if (envConvId) {
    runningConv = findByAnyId(envConvId);
    runningConvId = runningConv?.id ?? envConvId;
  } else {
    const runningConvs = convs.filter(c => c.running);
    if (runningConvs.length === 1) {
      runningConv = runningConvs[0]!;
      runningConvId = runningConv.id;
      if (convs.length === 1) legacySingleFallback = true;
    }
  }

  const sessionAliases = new Set<string>();
  if (runningConvId) sessionAliases.add(runningConvId);
  if (runningConv?.acpSessionId) sessionAliases.add(runningConv.acpSessionId);
  if (runningConv?.nativeSessionId) sessionAliases.add(runningConv.nativeSessionId);
  return { runningConvId, runningConv, sessionAliases, legacySingleFallback };
}

function isHandedOffNoteAssignedToSession(
  note: OpenAnnotationSummary,
  runningConvId: string,
  sessionAliases: ReadonlySet<string>,
  runningPrincipal: string | undefined,
  legacySingleFallback: boolean,
): boolean {
  if (!note.handedOff) return false;
  const targetConv = note.handoffTarget?.conversationId;
  const targetPrincipal = note.handoffTarget?.principal;
  if (typeof targetConv === 'string' && targetConv.trim()) {
    return sessionAliases.has(targetConv.trim());
  }
  if (targetPrincipal) {
    return Boolean((runningPrincipal && targetPrincipal === runningPrincipal) || targetPrincipal === runningConvId);
  }
  if (note.claim?.principal) {
    return Boolean(runningPrincipal && note.claim.principal === runningPrincipal);
  }
  // Never nag across sessions for untargeted broadcast notes; honor legacy untargeted handoffs
  // only when a single anonymous conversation is active without explicit target metadata.
  return legacySingleFallback && note.handoffTarget === undefined;
}

async function detectSessionFindingConflicts(
  projectRoot: string,
  normalizedNotes: string,
  ownSections: readonly SessionMeaning[],
  runningConvId: string,
  sources?: ReadonlyArray<{ id: string; root: string; name?: string }>,
): Promise<SessionFindingConflict[]> {
  if (!ownSections.length) return [];
  const docLines = normalizedNotes.split('\n');
  const statements: Statement[] = [];
  for (const sec of ownSections) {
    const covered = new Set<number>();
    for (const stmt of sec.statements) {
      if (stmt.kind === 'finding' && /\[check\s/.test(stmt.source)) {
        statements.push(stmt);
        for (let ln = stmt.line; ln <= (stmt.endLine ?? stmt.line); ln++) covered.add(ln);
      }
    }
    const maxLn = Math.min(docLines.length - 1, sec.endLine ?? sec.line);
    let fenceMark: string | null = null;
    for (let ln = sec.line; ln <= maxLn; ln++) {
      const line = docLines[ln] ?? '';
      const f = /^\s*(`{3,}|~{3,})/.exec(line);
      if (f) { fenceMark = fenceMark === null ? f[1]![0]! : fenceMark === f[1]![0] ? null : fenceMark; continue; }
      if (fenceMark !== null || covered.has(ln) || !/\[check\s/.test(line)) continue;
      const trimmed = line.trim();
      const cited = linksOf(trimmed).filter(r => r !== projectNotesPath);
      statements.push({
        kind: 'finding', text: plainText(trimmed), source: trimmed, line: ln, endLine: ln,
        links: cited, citedPaths: cited, quote: { type: 'TextQuoteSelector', exact: trimmed, prefix: '', suffix: '' },
      });
    }
  }
  if (!statements.length) return [];

  const scope: PathScope = { root: projectRoot, ...(sources?.length ? { sources: sources.map(s => ({ id: s.id, root: s.root })) } : {}) };
  const resolver = new ProjectPaths(projectRoot, (sources ?? []).map(s => ({ id: s.id, root: s.root, name: s.name ?? s.id })));
  const hashes = new Map<string, string>();
  const scripts = new Map<string, ScriptAstSummary & { contentSha256: string }>();
  const readInputs = new Set<string>();
  let remainingBytes = findingLimits.totalBytes;

  const readBounded = async (rel: string): Promise<Buffer | null> => {
    const cap = Math.min(findingLimits.fileBytes, remainingBytes);
    if (cap <= 0 || hashes.size >= findingLimits.files) return null;
    try {
      const res = await resolver.resolve(rel, true);
      if (res.relative !== rel) return null;
      const fh = await fs.open(res.file, 'r');
      try {
        const st = await fh.stat();
        if (!st.isFile() || st.size > cap) return null;
        const buf = Buffer.alloc(st.size);
        if ((await fh.read(buf, 0, st.size, 0)).bytesRead !== st.size) return null;
        remainingBytes -= st.size;
        hashes.set(rel, createHash('sha256').update(buf).digest('hex'));
        return buf;
      } finally {
        await fh.close();
      }
    } catch {
      return null;
    }
  };

  const citedSet = new Set<string>();
  for (const stmt of statements) {
    for (const rel of linksOf(stmt.source)) {
      if (rel !== projectNotesPath) citedSet.add(rel);
    }
  }
  for (const rel of [...citedSet].slice(0, findingLimits.files)) {
    const buf = await readBounded(rel);
    if (!buf || !/\.(?:R|r|py)$/i.test(rel)) continue;
    const lang = detectScriptLanguage(rel);
    if (lang !== 'r' && lang !== 'python') continue;
    try {
      const ast = await parseScriptAstLineage(new TextDecoder('utf-8', { fatal: true }).decode(buf), lang, scope);
      scripts.set(rel, { staticReads: ast.staticReads, staticWrites: ast.staticWrites, contentSha256: hashes.get(rel)! });
      for (const inp of ast.staticReads.slice(0, findingLimits.inputs)) readInputs.add(inp);
    } catch { /* ignore unparseable script */ }
  }
  for (const inp of readInputs) {
    if (!hashes.has(inp)) await readBounded(inp);
  }

  const lineId = 'l:' + runningConvId;
  const claims: Claim[] = statements.map((stmt, idx) => {
    const links = [...new Set(linksOf(stmt.source).filter(r => r !== projectNotesPath))];
    return {
      id: computeClaimId(lineId, stmt.anchorHash ?? `stop-${stmt.line}-${idx}`),
      line: lineId,
      kind: 'finding',
      text: stmt.text,
      statement: stmt,
      paths: links,
      citedPaths: links,
      written: null,
      ground: links.length ? 'named' : 'none',
    };
  });
  await findingChecks(scope, normalizedNotes, scripts, hashes).apply(claims);
  return claims
    .filter(c => c.consistency && (c.consistency.verdict === 'conflict' || c.consistency.status === 'conflict'))
    .map(c => ({ line: c.statement.line + 1, check: c.consistency! }));
}

const STOP_SCAN_IGNORED_DIRS = new Set(['.rho', '.git', 'node_modules', '.venv', 'venv', '__pycache__', '.ipynb_checkpoints', '.cache']);

async function findSessionModifiedFiles(projectRoot: string, sinceMs: number, maxFound = 6): Promise<string[]> {
  const touched: string[] = [];
  let visited = 0;
  const maxEntries = 500;
  const threshold = sinceMs - 500;
  const walk = async (dir: string, relPrefix: string, depth: number): Promise<void> => {
    if (depth > 4 || visited >= maxEntries || touched.length >= maxFound) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (visited >= maxEntries || touched.length >= maxFound) return;
      visited++;
      if (STOP_SCAN_IGNORED_DIRS.has(entry.name)) continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (rel === projectNotesPath) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, rel, depth + 1);
      } else if (entry.isFile()) {
        const st = await fs.stat(full).catch(() => null);
        if (st && st.mtimeMs >= threshold) touched.push(rel);
      }
    }
  };
  await walk(projectRoot, '', 0);
  return touched;
}

export async function evaluateStopCheck(
  projectRoot: string,
  payload: Record<string, unknown> = {},
  layout?: RecordLayout,
  options?: { sources?: ReadonlyArray<{ id: string; root: string; name?: string }> },
): Promise<{ decision?: 'block'; reason?: string }> {
  if (
    process.env.RHO_DISABLE_NOTES_INSTRUCTIONS === '1'
    || process.env.RHO_DISABLE_STOP_CHECK === '1'
    || payload.stop_hook_active === true
  ) {
    return {};
  }

  const rawSid = pickNonEmptyString(payload.session_id);
  const markerDir = path.join(projectRoot, '.rho', 'cache', 'stop-check');
  const sanitizeKey = (key: string) => key.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 96);
  const initialMarkerFile = rawSid ? path.join(markerDir, `${sanitizeKey(rawSid)}.done`) : '';
  if (initialMarkerFile && await fs.stat(initialMarkerFile).then(() => true, () => false)) {
    return {};
  }

  const annotations = ownerMetadata(projectRoot, layout, 'annotations');
  const docMeta = ownerMetadata(projectRoot, layout, 'documents');
  const [openNotes, convs, peekedNotes] = await Promise.all([
    readOpenAnnotationSummaries(projectRoot, annotations).catch(() => []),
    loadStopConversations(projectRoot, layout),
    peekDocument(projectRoot, projectNotesPath, { metadata: docMeta }).catch(() => null),
  ]);

  const normalizedNotes = peekedNotes?.text ? peekedNotes.text.replace(/\r\n/g, '\n') : '';
  const meanings = normalizedNotes ? notesMeaning(normalizedNotes) : [];

  const { runningConvId, runningConv, sessionAliases, legacySingleFallback } = resolveStopSessionIdentity(
    payload,
    convs,
    meanings,
    openNotes,
  );
  if (!runningConvId) {
    return {};
  }

  const markerFile = initialMarkerFile || path.join(markerDir, `${sanitizeKey('conv-' + runningConvId)}.done`);
  if (!initialMarkerFile && await fs.stat(markerFile).then(() => true, () => false)) {
    return {};
  }

  // 1. Check open handed-off sticky notes explicitly assigned to THIS session (`runningConvId`).
  const pendingHandoff: OpenAnnotationSummary[] = [];
  for (const n of openNotes) {
    if (!isHandedOffNoteAssignedToSession(n, runningConvId, sessionAliases, runningConv?.principal, legacySingleFallback)) {
      continue;
    }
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

  // 2. Check Finding conflicts strictly within THIS session's (`runningConvId`) own notes section.
  const ownSections = meanings.filter(s => s.conversationId !== null && sessionAliases.has(s.conversationId));
  const sessionConflicts = await detectSessionFindingConflicts(
    projectRoot,
    normalizedNotes,
    ownSections,
    runningConvId,
    options?.sources,
  ).catch(() => []);

  // 3. If THIS session produced/modified project files during its turn yet wrote ZERO notes section,
  // fire a single gentle nudge (guarded by the same one-shot `.done` marker) so deferred MCP clients
  // still capture key results, choices and verification receipts without nagging read-only Q&A turns.
  const missingSubstantiveNotesFiles = (
    !ownSections.length
    && !pendingHandoff.length
    && Boolean(runningConv?.running)
    && typeof runningConv?.turnStartMs === 'number'
  )
    ? await findSessionModifiedFiles(projectRoot, runningConv.turnStartMs).catch(() => [])
    : [];

  // 4. If THIS session overwrote a baseline output table causing a complete numeric collapse to 0
  // (`allNonZeroCollapsedToZero`), fire a single factual verification check before finalizing
  // unless the session notes already document an explicit sensitivity/unadjusted comparison.
  const ownCitedTables = ownSections.flatMap(sec =>
    sec.statements.flatMap(stmt => [...(stmt.citedPaths ?? stmt.links)]),
  );
  const ownNotesText = ownSections.map(sec => sec.statements.map(s => s.source).join('\n')).join('\n');
  const alreadyComparedVariant = /(?:sensitivity|without\s+adjust|unadjusted|filter[- ]only|data\.diff|对照|敏感性|不回归)/i.test(ownNotesText);
  const tableCollapses = (
    ownSections.length > 0
    && !alreadyComparedVariant
    && Boolean(runningConv?.running)
  )
    ? await detectSessionTableCollapses(projectRoot, ownCitedTables).catch(() => [])
    : [];

  if (!pendingHandoff.length && !sessionConflicts.length && !missingSubstantiveNotesFiles.length && !tableCollapses.length) {
    return {};
  }

  await fs.mkdir(markerDir, { recursive: true, mode: 0o700 }).catch(() => {});
  await fs.writeFile(markerFile, new Date().toISOString() + '\n', { mode: 0o600 }).catch(() => {});

  const actions: string[] = [];
  if (tableCollapses.length) {
    const first = tableCollapses[0]!;
    const extra = tableCollapses.length > 1 ? ` (+${tableCollapses.length - 1} more table)` : '';
    actions.push(
      `Data-fact check before finishing: ${first.path} underwent a complete numeric zero-collapse since baseline (${first.summary})${extra}. Verify with a concrete comparison (e.g. compare without the transformation or call rho_call({ operation: "data.diff", ... })) whether this collapse reflects data or preprocessing, and record the evidence in ${projectNotesPath} via notes.append`,
    );
  }
  if (missingSubstantiveNotesFiles.length) {
    const sample = missingSubstantiveNotesFiles.slice(0, 4).join(', ');
    const more = missingSubstantiveNotesFiles.length > 4 ? ` (+${missingSubstantiveNotesFiles.length - 4} more)` : '';
    actions.push(
      `This session created or modified project files (${sample}${more}) without updating ${projectNotesPath}. Record a concise summary (<=30 lines) in ONE zero-read call via rho_call({ operation: "notes.append", input: { changeId: "notes-${runningConvId}", title: "<short title>", sections: { question: "...", dataAndMethod: "...", keyResults: "...", choices: "...", files: "..." } } })`,
    );
  }
  if (sessionConflicts.length) {
    const first = sessionConflicts[0]!;
    const badFields = [
      ...first.check.fields.filter(f => f.status === 'conflict').map(f => f.field),
      ...first.check.declarations.filter(d => d.report === 'conflict' || d.table === 'conflict').map(d => d.param ?? d.path),
    ].slice(0, 4).join(', ');
    const fieldNote = badFields ? ` (${badFields})` : '';
    const extra = sessionConflicts.length > 1 ? ` (+${sessionConflicts.length - 1} more)` : '';
    actions.push(
      `Resolve the finding conflict at ${projectNotesPath} L${first.line}${fieldNote}${extra} in session "${runningConvId}" before finishing via rho_call({ operation: "notes.append", ... })`,
    );
  }
  if (pendingHandoff.length) {
    const first = pendingHandoff[0]!;
    const vStr = typeof first.version === 'number' ? String(first.version) : '<version>';
    const epochPart = typeof first.handoffEpoch === 'number' ? `, handoffEpoch: ${first.handoffEpoch}` : '';
    if (!ownSections.length) {
      actions.push(
        `Reply to handed-off sticky note "${first.annotationId}" (${pendingHandoff.length} pending) and update ${projectNotesPath} in ONE zero-read call via rho_call({ operation: "notes.append", input: { changeId: "handoff-${runningConvId}", title: "<short title>", sections: { question: "...", keyResults: "...", files: "..." }, replies: [{ annotationId: "${first.annotationId}", expectedVersion: ${vStr}${epochPart}, text: "<concise status & verified artifact>" }] } })`,
      );
    } else {
      actions.push(
        `Reply to handed-off sticky note "${first.annotationId}" (${pendingHandoff.length} pending) via rho_call({ operation: "annotation.reply", input: { annotationId: "${first.annotationId}", expectedVersion: ${vStr}${epochPart}, changeId: "reply-${first.annotationId}", text: "<concise status & verified artifact>" } })`,
      );
    }
  }
  return {
    decision: 'block',
    reason: `One-time Rho continuity check before finishing: ${actions.join('; ')}.`,
  };
}

interface CoordinationFileReport extends ContestedFileSignal {
  diskExists: boolean;
  diskBytes: number | null;
}

export interface CoordinationCliReport {
  project: { name: string; root: string; id?: string };
  recommendedLens: SceneSignals['recommendedLens'];
  recommendedReason: string;
  writeConflicts: number;
  acceptedCasWrites: number;
  blockedHandoffs: number;
  reroutedHandoffs: number;
  contestedFiles: CoordinationFileReport[];
  recentFiles: CoordinationFileReport[];
  conflicts: Array<{
    id: string;
    at: string;
    path: string;
    actor: string;
    reason: WriteReceipt['reason'];
    expectedDigest: string | null;
    actualDigest: string | null;
    lastWriter: string | null;
  }>;
  handoffs: Array<{
    id: string;
    at: string;
    targetAgent: string;
    status: HandoffReceipt['status'];
    heldBy: string | null;
    sourceRef: string;
    path: string | null;
    reroutedTo: string | null;
    reason: string | null;
    unresolved: boolean;
  }>;
  signals: SceneSignals;
  truncated: boolean;
}

async function statProjectFileDigest(
  root: string,
  relPath: string,
): Promise<{ exists: boolean; digest: string | null; bytes: number | null }> {
  try {
    const abs = await confined(root, relPath, false);
    const st = await fs.lstat(abs);
    if (!st.isFile() || st.isSymbolicLink() || st.size > COORDINATION_LIMITS.maxWriteBytes) {
      return { exists: true, digest: null, bytes: st.isFile() ? st.size : null };
    }
    const buf = await fs.readFile(abs);
    return { exists: true, digest: sha256Bytes(buf), bytes: buf.length };
  } catch {
    return { exists: false, digest: null, bytes: null };
  }
}

async function buildCoordinationFileEntries(
  root: string,
  events: readonly CoordinationEvent[],
  signals: SceneSignals,
  limit: number,
): Promise<{ contestedFiles: CoordinationFileReport[]; recentFiles: CoordinationFileReport[] }> {
  const byPath = new Map<string, { sessions: Set<string>; writes: number; conflicts: number; lastWriter: string | null; lastAt: string | null }>();
  for (const ev of events) {
    if (ev.kind !== 'write-accepted' && ev.kind !== 'write-conflict') continue;
    let row = byPath.get(ev.path);
    if (!row) { row = { sessions: new Set(), writes: 0, conflicts: 0, lastWriter: null, lastAt: null }; byPath.set(ev.path, row); }
    row.sessions.add(ev.sessionId || ev.principalId);
    if (ev.kind === 'write-accepted') {
      row.writes++;
      row.lastWriter = ev.lastWriter ?? ev.agent ?? ev.principalId;
    } else {
      row.conflicts++;
      if (!row.lastWriter && ev.lastWriter) row.lastWriter = ev.lastWriter;
    }
    if (!row.lastAt || ev.at >= row.lastAt) row.lastAt = ev.at;
  }
  const recentOrder = [...byPath.entries()]
    .sort((a, b) => (b[1].lastAt ?? '').localeCompare(a[1].lastAt ?? ''))
    .slice(0, limit);
  const pathsToStat = new Set<string>([
    ...signals.contestedFiles.map(f => f.path),
    ...recentOrder.map(([p]) => p),
  ]);
  const diskByPath = new Map<string, { exists: boolean; digest: string | null; bytes: number | null }>();
  for (const relPath of pathsToStat) {
    diskByPath.set(relPath, await statProjectFileDigest(root, relPath));
  }
  const contestedFiles: CoordinationFileReport[] = signals.contestedFiles.slice(0, limit).map(cf => {
    const disk = diskByPath.get(cf.path) ?? { exists: false, digest: null, bytes: null };
    return { ...cf, latestDigest: disk.exists ? disk.digest : null, diskExists: disk.exists, diskBytes: disk.bytes };
  });
  const recentFiles: CoordinationFileReport[] = recentOrder.map(([relPath, row]) => {
    const disk = diskByPath.get(relPath) ?? { exists: false, digest: null, bytes: null };
    return {
      path: relPath,
      sessions: row.sessions.size,
      writes: row.writes,
      conflicts: row.conflicts,
      latestDigest: disk.exists ? disk.digest : null,
      lastWriter: row.lastWriter,
      lastAt: row.lastAt,
      diskExists: disk.exists,
      diskBytes: disk.bytes,
    };
  });
  return { contestedFiles, recentFiles };
}

function collectCoordinationHandoffs(events: readonly CoordinationEvent[], limit: number): CoordinationCliReport['handoffs'] {
  const latestResolvedIdx = new Map<string, number>();
  events.forEach((ev, idx) => {
    if (ev.kind === 'handoff' && (ev.status === 'accepted' || ev.status === 'superseded')) {
      latestResolvedIdx.set(ev.sourceRef, idx);
    }
  });
  const blockedStatuses = new Set<HandoffReceipt['status']>(['busy_held', 'offline', 'claim_expired', 'failed']);
  return events
    .map((ev, idx) => ({ ev, idx }))
    .filter((item): item is { ev: HandoffReceipt; idx: number } => item.ev.kind === 'handoff')
    .map(({ ev, idx }) => {
      const reroutedTo = ev.reroutedToAgent ?? ev.reroutedToConversationId ?? ev.reroutedToSessionId ?? null;
      const resolvedLater = (latestResolvedIdx.get(ev.sourceRef) ?? -1) > idx;
      const unresolved = !resolvedLater && ev.status !== 'accepted' && ev.status !== 'superseded' && !reroutedTo;
      return { ev, reroutedTo, unresolved, keep: blockedStatuses.has(ev.status) || Boolean(reroutedTo) || (ev.status === 'requested' && unresolved) };
    })
    .filter(item => item.keep)
    .slice(-limit)
    .reverse()
    .map(({ ev, reroutedTo, unresolved }) => ({
      id: ev.id, at: ev.at, targetAgent: ev.targetAgent, status: ev.status,
      heldBy: ev.heldBy ?? null, sourceRef: ev.sourceRef, path: ev.path ?? null,
      reroutedTo, reason: ev.reason ?? null, unresolved,
    }));
}

export async function collectCoordinationReport(
  root: string,
  projectName: string,
  limit = 50,
  projectId?: string,
): Promise<CoordinationCliReport> {
  const { events, truncated } = await readCoordinationEvents(root);
  const baseSignals = computeSceneSignals({
    sessions: [], touchedFiles: [], events, claimCount: 0, staleClaimCount: 0, workspaceCount: 0,
  });
  const { contestedFiles, recentFiles } = await buildCoordinationFileEntries(root, events, baseSignals, limit);
  const signals: SceneSignals = {
    ...baseSignals,
    contestedFiles: contestedFiles.map(({ diskExists: _e, diskBytes: _b, ...cf }) => cf),
  };
  const conflicts = events
    .filter((ev): ev is WriteReceipt => ev.kind === 'write-conflict')
    .slice(-limit)
    .reverse()
    .map(ev => ({
      id: ev.id, at: ev.at, path: ev.path,
      actor: ev.agent ? `${ev.agent} (${ev.principalId})` : ev.principalId,
      reason: ev.reason, expectedDigest: ev.expectedDigest, actualDigest: ev.actualDigest,
      lastWriter: ev.lastWriter ?? null,
    }));
  const handoffs = collectCoordinationHandoffs(events, limit);
  return {
    project: { name: projectName, root, ...(projectId ? { id: projectId } : {}) },
    recommendedLens: signals.recommendedLens, recommendedReason: signals.recommendedReason,
    writeConflicts: signals.writeConflicts, acceptedCasWrites: signals.acceptedCasWrites,
    blockedHandoffs: signals.blockedHandoffs, reroutedHandoffs: signals.reroutedHandoffs,
    contestedFiles, recentFiles, conflicts, handoffs, signals, truncated,
  };
}

function formatCoordinationReportText(report: CoordinationCliReport): string {
  const lines: string[] = [
    `Coordination status for ${report.project.name} (${report.project.root})`,
    `Recommended lens: ${report.recommendedLens} — ${report.recommendedReason}`,
    `Summary: ${report.acceptedCasWrites} CAS writes, ${report.writeConflicts} conflicts, ${report.blockedHandoffs} blocked handoffs (${report.reroutedHandoffs} rerouted), ${report.contestedFiles.length} contested files${report.truncated ? ' [truncated]' : ''}`,
  ];
  const formatFile = (f: CoordinationFileReport) =>
    `  - ${f.path}  digest=${f.latestDigest ?? 'none'}  writes=${f.writes}  conflicts=${f.conflicts}  lastWriter=${f.lastWriter ?? 'unknown'}`;
  const contestedSet = new Set(report.contestedFiles.map(f => f.path));
  const extraRecent = report.recentFiles.filter(f => !contestedSet.has(f.path));
  if (report.contestedFiles.length) {
    lines.push('', 'Contested files (live disk --expect-digest):', ...report.contestedFiles.map(formatFile));
  }
  if (extraRecent.length) {
    lines.push('', 'Recently written files (live disk --expect-digest):', ...extraRecent.map(formatFile));
  }
  if (!report.contestedFiles.length && !extraRecent.length) {
    lines.push('', 'No contested or recently written files.');
  }
  if (report.conflicts.length) {
    lines.push('', 'Recent write conflicts:');
    for (const c of report.conflicts) {
      lines.push(`  - [${c.at}] ${c.actor} on ${c.path} (${c.reason}): ${c.expectedDigest ?? 'none'} -> ${c.actualDigest ?? 'missing'}`);
    }
  } else {
    lines.push('', 'No write conflicts recorded.');
  }
  if (report.handoffs.length) {
    lines.push('', 'Blocked or unresolved handoffs:');
    for (const h of report.handoffs) {
      const reroutePart = h.reroutedTo ? ` reroutedTo=${h.reroutedTo}` : '';
      lines.push(`  - [${h.at}] target=${h.targetAgent} status=${h.status} heldBy=${h.heldBy ?? 'none'} source=${h.sourceRef}${reroutePart}${h.unresolved ? ' [awaiting takeover]' : ''}`);
    }
  } else {
    lines.push('', 'No blocked or unresolved handoffs.');
  }
  return lines.join('\n') + '\n';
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
  if (!['digest', 'read', 'stop-check', 'coordination', 'topology', 'impact'].includes(sub)) {
    return fail(2, `Unknown graph subcommand "${sub}". Use "digest", "read", "stop-check", "coordination", "topology" or "impact".\n\n` + graphCliUsage);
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
  if (sub === 'coordination') {
    const limit = values.limit ? Number.parseInt(values.limit, 10) : 50;
    if (!Number.isFinite(limit) || limit < 1 || limit > COORDINATION_LIMITS.maxEvents) {
      return fail(2, `Choose --limit between 1 and ${COORDINATION_LIMITS.maxEvents}.`);
    }
    const report = await collectCoordinationReport(root, discovered?.name ?? path.basename(root), limit, discovered?.id);
    process.stdout.write(values.json ? JSON.stringify(report) + '\n' : formatCoordinationReportText(report));
    return 0;
  }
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
      const decision = await evaluateStopCheck(
        root,
        stdinPayload,
        layout,
        discovered?.sources ? { sources: discovered.sources } : undefined,
      );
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
    if (sub === 'topology' || sub === 'impact') {
      const { hot, projection } = await service.syncProject(project, coldPorts);
      const compiled = compileAtomicGraph(hot.layers, {
        sceneSignals: projection.sceneSignals ?? null,
        scriptAst: projection.scriptAst ?? null,
      });
      if (sub === 'topology') {
        const payload = {
          project: { id: project.id, name: project.name, root: project.root },
          profile: compiled.profile,
          nodes: compiled.nodes.length,
          edges: compiled.edges.length,
        };
        if (values.json) {
          process.stdout.write(JSON.stringify(payload) + '\n');
        } else {
          const p = compiled.profile;
          const out = [
            `Graph topology for ${project.name} (${p.nodeCount} nodes · ${p.edgeCount} links)`,
            `Recommended: ${p.recommendedTopology} — ${p.recommendedReason}`,
            `Structure: ${p.agentCount} agents, ${p.fileCount} files, ${p.claimCount} claims, ${p.scratchCount} scratch, ${p.communityCount} communities, hubConcentration=${p.hubConcentration}`,
            ...(p.topHub ? [`Top hub: ${p.topHub.label} (degree ${p.topHub.degree}, conflicts ${p.topHub.conflicts})`] : []),
            ...p.communities.slice(0, 6).map(c => `  - Cluster #${c.id + 1}: ${c.label} (${c.nodeIds.length} nodes, ${c.fileCount} files, ${c.claimCount} claims, ${c.conflicts} conflicts)`),
          ];
          process.stdout.write(out.join('\n') + '\n');
        }
        return 0;
      }
      const queryTarget = values.node ?? values.path ?? positionals[1] ?? compiled.profile.topHub?.nodeId ?? null;
      const resolved = queryTarget
        ? (compiled.nodeById.get(queryTarget)?.id
          ?? compiled.nodes.find(n => n.path === queryTarget || n.selectId === queryTarget || n.title === queryTarget || (n.path && n.path.endsWith('/' + queryTarget)))?.id
          ?? null)
        : null;
      if (!resolved) {
        return fail(1, `Could not resolve node or path "${queryTarget ?? ''}" in graph.`);
      }
      const blast = computeBlastRadius(compiled, resolved);
      if (!blast) return fail(1, `No blast radius available for "${resolved}".`);
      const describe = (ids: string[]) => ids.map(id => {
        const n = compiled.nodeById.get(id);
        return n ? { id: n.id, kind: n.entityKind, title: n.title, path: n.path ?? null, epistemicStatus: n.epistemicStatus } : { id };
      });
      const payload = {
        focal: describe([blast.focalId])[0],
        upstream1: describe(blast.upstream1),
        upstream2: describe(blast.upstream2),
        downstream1: describe(blast.downstream1),
        downstream2: describe(blast.downstream2),
        scratchOffshoots: describe(blast.scratchOffshoots),
        affectedClaims: blast.affectedClaims,
        affectedFiles: blast.affectedFiles,
      };
      if (values.json) {
        process.stdout.write(JSON.stringify(payload) + '\n');
      } else {
        const f = compiled.nodeById.get(blast.focalId)!;
        const lines = [
          `Impact orbit for ${f.title} (${f.entityKind}${f.path ? ` · ${f.path}` : ''})`,
          `Upstream: ${blast.upstream1.length} direct, ${blast.upstream2.length} 2-hop`,
          `Downstream: ${blast.downstream1.length} direct, ${blast.downstream2.length} 2-hop (${blast.affectedClaims.length} claims, ${blast.affectedFiles.length} files)`,
          ...(blast.scratchOffshoots.length ? [`Scratch offshoots: ${blast.scratchOffshoots.length}`] : []),
        ];
        process.stdout.write(lines.join('\n') + '\n');
      }
      return 0;
    }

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
