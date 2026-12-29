import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { confined, requireThat } from '@rho-workspace/plugin-contracts';
import { peekDocument } from '@rho-workspace/plugin-documents';
import {
  COORDINATION_LIMITS,
  conditionalWriteProjectFile,
  normalizeProjectRelPath,
  readCoordinationEvents,
  sha256Bytes,
  type ConditionalWriteResult,
} from './graph/coordination-store.js';
import { discoverProjectRecord } from './graph/cli.js';
import type { RecordLayout } from './storage/layout.js';
import { ownerMetadata } from './storage/metadata.js';
import { coldRecords } from './storage/migration.js';

export interface FileStatResult {
  projectRoot: string;
  path: string;
  exists: boolean;
  bytes: number;
  digest: string | null;
  lastWriter: string | null;
  lastWriteAt: string | null;
  writeCount: number;
  conflictCount: number;
  dirtyBuffer: boolean;
  truncatedHistory?: boolean;
}

export const fileCliUsage = `Inspect file digests or perform atomic compare-and-swap (CAS) project file writes without starting any daemon:
  rho file stat <PATH> [--project FOLDER] [--json]
  rho file write <PATH> --expect-digest <SHA256|none|any> [--mode replace|append] [--content TEXT | --from FILE | --stdin] [--change-id ID] [--as NAME] [--session-id ID] [--agent NAME] [--project FOLDER] [--json]

Exit codes:
  0  stat succeeded, or write succeeded ("written" / "idempotent")
  3  write conflict ("stale_digest", "exists", "unsaved_buffer", "lock_timeout")
  1  invalid arguments, scope error, or I/O error
`;

function fail(message: string): number {
  process.stderr.write(message.trimEnd() + '\n');
  return 1;
}

async function resolveProjectRoot(explicitProject?: string): Promise<string> {
  if (explicitProject !== undefined) {
    const trimmed = explicitProject.trim();
    requireThat(trimmed.length > 0, 'invalid', '--project requires a non-empty folder path.');
    const resolved = await fs.realpath(path.resolve(trimmed)).catch(() => null);
    requireThat(resolved !== null, 'invalid', `Project folder does not exist: ${explicitProject}`);
    const st = await fs.stat(resolved).catch(() => null);
    requireThat(Boolean(st?.isDirectory()), 'invalid', `Project path is not a directory: ${explicitProject}`);
    return resolved;
  }
  const cwd = await fs.realpath(process.cwd()).catch(() => path.resolve(process.cwd()));
  const discovered = await discoverProjectRecord(cwd).catch(() => null);
  return discovered?.root ?? cwd;
}

async function checkColdDirtyBuffer(
  projectRoot: string,
  relPath: string,
): Promise<{ dirty: boolean; holder?: string | null } | null> {
  let layout: RecordLayout | undefined;
  try {
    layout = await coldRecords({ root: projectRoot }).catch(() => undefined);
    const metadata = ownerMetadata(projectRoot, layout, 'documents');
    const peeked = await peekDocument(projectRoot, relPath, { metadata }).catch(() => null);
    if (peeked?.dirty) {
      return { dirty: true, holder: 'open-editor-buffer' };
    }
    return null;
  } finally {
    await layout?.store.close().catch(() => {});
  }
}

async function readRegularFileNoFollow(
  absTarget: string,
): Promise<{ exists: boolean; bytes: number; digest: string | null }> {
  const lstat = await fs.lstat(absTarget).catch((err: any) =>
    err?.code === 'ENOENT' ? null : Promise.reject(err),
  );
  if (!lstat) return { exists: false, bytes: 0, digest: null };
  requireThat(
    !lstat.isSymbolicLink() && lstat.isFile(),
    'scope',
    'Target must be a regular file, not a symlink or directory.',
  );
  requireThat(
    lstat.size <= COORDINATION_LIMITS.maxWriteBytes,
    'limit',
    `File exceeds ${COORDINATION_LIMITS.maxWriteBytes} byte inspection limit.`,
  );
  let fh: fs.FileHandle;
  try {
    fh = await fs.open(absTarget, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  } catch (err: any) {
    if (err?.code === 'ELOOP') {
      requireThat(false, 'scope', 'Symbolic links are not supported at this boundary.');
    }
    if (err?.code === 'ENOENT') return { exists: false, bytes: 0, digest: null };
    throw err;
  }
  try {
    const st = await fh.stat();
    requireThat(st.isFile(), 'scope', 'Target must be a regular file, not a directory.');
    requireThat(
      st.size <= COORDINATION_LIMITS.maxWriteBytes,
      'limit',
      `File exceeds ${COORDINATION_LIMITS.maxWriteBytes} byte inspection limit.`,
    );
    const buf = await fh.readFile();
    return { exists: true, bytes: buf.length, digest: sha256Bytes(buf) };
  } finally {
    await fh.close();
  }
}

export async function statProjectFile(projectRoot: string, rawPath: string): Promise<FileStatResult> {
  const root = await fs.realpath(projectRoot).catch(() => path.resolve(projectRoot));
  const relPath = normalizeProjectRelPath(rawPath);
  const absTarget = await confined(root, relPath, true);
  const fileInfo = await readRegularFileNoFollow(absTarget);
  const [{ events, truncated }, dirty] = await Promise.all([
    readCoordinationEvents(root),
    checkColdDirtyBuffer(root, relPath),
  ]);

  let writeCount = 0;
  let conflictCount = 0;
  let lastWriter: string | null = null;
  let lastWriteAt: string | null = null;
  for (const ev of events) {
    if ((ev.kind !== 'write-accepted' && ev.kind !== 'write-conflict') || ev.path !== relPath) continue;
    if (ev.kind === 'write-accepted') {
      writeCount++;
      lastWriter = ev.lastWriter ?? (ev.agent ? `${ev.agent} (${ev.principalId})` : ev.principalId);
      lastWriteAt = ev.at;
    } else {
      conflictCount++;
    }
  }

  return {
    projectRoot: root,
    path: relPath,
    exists: fileInfo.exists,
    bytes: fileInfo.bytes,
    digest: fileInfo.digest,
    lastWriter,
    lastWriteAt,
    writeCount,
    conflictCount,
    dirtyBuffer: Boolean(dirty?.dirty),
    ...(truncated ? { truncatedHistory: true } : {}),
  };
}

async function readStdinUtf8(maxBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    requireThat(total <= maxBytes, 'limit', `Stdin payload exceeds ${maxBytes} byte limit.`);
    chunks.push(buf);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    requireThat(false, 'invalid', 'Stdin content must be valid UTF-8 text.');
  }
}

async function readWriteContent(values: {
  content?: string;
  from?: string;
  stdin?: boolean;
}): Promise<string> {
  const sources = [
    values.content !== undefined,
    values.from !== undefined,
    values.stdin === true,
  ].filter(Boolean).length;
  requireThat(sources <= 1, 'invalid', 'Choose only one content source: --content, --from, or --stdin.');

  if (values.content !== undefined) return values.content;
  if (values.from !== undefined) {
    const sourcePath = path.resolve(values.from);
    const st = await fs.stat(sourcePath).catch(() => null);
    requireThat(Boolean(st?.isFile()), 'invalid', `Source file does not exist or is not a regular file: ${values.from}`);
    requireThat(
      st!.size <= COORDINATION_LIMITS.maxWriteBytes,
      'limit',
      `Source file exceeds ${COORDINATION_LIMITS.maxWriteBytes} byte limit.`,
    );
    const raw = await fs.readFile(sourcePath);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      requireThat(false, 'invalid', `Source file is not valid UTF-8 text: ${values.from}`);
    }
  }
  if (values.stdin || !process.stdin.isTTY) {
    return readStdinUtf8(COORDINATION_LIMITS.maxWriteBytes);
  }
  requireThat(false, 'invalid', 'Provide write content via --content TEXT, --from FILE, or --stdin.');
}

function formatWriteOutput(result: ConditionalWriteResult, asJson: boolean): number {
  if (asJson) {
    process.stdout.write(JSON.stringify(result) + '\n');
    return result.ok ? 0 : 3;
  }
  if (result.ok) {
    process.stdout.write(
      `${result.status} ${result.path} digest=${result.digest} bytes=${result.bytes} receipt=${result.receiptId}\n`,
    );
    return 0;
  }
  const actual = result.actualDigest ?? 'none';
  const writer = result.lastWriter ?? 'unknown';
  process.stderr.write(
    `conflict (${result.reason}) ${result.path}: expected=${result.expectedDigest ?? 'none'} actualDigest=${actual} lastWriter=${writer} receipt=${result.receiptId}\n${result.message}\n`,
  );
  return 3;
}

async function handleStatCommand(args: string[]): Promise<number> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      project: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const { values, positionals } = parsed;
  if (values.help) {
    process.stdout.write(fileCliUsage);
    return 0;
  }
  requireThat(positionals.length === 1, 'invalid', 'Usage: rho file stat <PATH> [--project FOLDER] [--json]');
  const projectRoot = await resolveProjectRoot(values.project);
  const result = await statProjectFile(projectRoot, positionals[0]!);
  if (values.json) {
    process.stdout.write(JSON.stringify(result) + '\n');
    return 0;
  }
  const lines = [
    `path: ${result.path}`,
    `exists: ${result.exists}`,
    `bytes: ${result.bytes}`,
    `digest: ${result.digest ?? 'none'}`,
    `writes: ${result.writeCount}, conflicts: ${result.conflictCount}`,
    `lastWriter: ${result.lastWriter ?? 'none'}`,
    ...(result.dirtyBuffer ? ['dirtyBuffer: true (unsaved editor buffer)'] : []),
  ];
  process.stdout.write(lines.join('\n') + '\n');
  return 0;
}

async function handleWriteCommand(args: string[]): Promise<number> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      'expect-digest': { type: 'string' },
      mode: { type: 'string' },
      content: { type: 'string' },
      from: { type: 'string' },
      stdin: { type: 'boolean' },
      'change-id': { type: 'string' },
      as: { type: 'string' },
      'session-id': { type: 'string' },
      agent: { type: 'string' },
      project: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const { values, positionals } = parsed;
  if (values.help) {
    process.stdout.write(fileCliUsage);
    return 0;
  }
  requireThat(positionals.length === 1, 'invalid', 'Usage: rho file write <PATH> --expect-digest <SHA256|none|any> [options]');
  const expectRaw = values['expect-digest']?.trim();
  requireThat(Boolean(expectRaw), 'invalid', '--expect-digest <SHA256|none|any> is required.');
  const mode = (values.mode ?? 'replace').trim();
  requireThat(mode === 'replace' || mode === 'append', 'invalid', 'Choose --mode replace or append.');

  const projectRoot = await resolveProjectRoot(values.project);
  const content = await readWriteContent({ content: values.content, from: values.from, stdin: values.stdin });
  const rawAs = values.as?.trim();
  const principalId = rawAs ? (rawAs.includes(':') ? rawAs : `cli:${rawAs}`) : 'cli:local';
  const sessionId = values['session-id']?.trim()
    || process.env.RHO_CONVERSATION_ID?.trim()
    || process.env.CODEX_THREAD_ID?.trim()
    || process.env.CLAUDE_SESSION_ID?.trim()
    || process.env.RHO_SESSION_ID?.trim()
    || null;
  const agent = values.agent?.trim() || null;

  const result = await conditionalWriteProjectFile(projectRoot, {
    path: positionals[0]!,
    content,
    mode,
    expectedDigest: expectRaw!,
    changeId: values['change-id']?.trim() || undefined,
    principalId,
    sessionId,
    agent,
    checkDirtyBuffer: relPath => checkColdDirtyBuffer(projectRoot, relPath),
  });
  return formatWriteOutput(result, Boolean(values.json));
}

export async function runFileCli(argv: string[]): Promise<number> {
  const sub = argv[0];
  if (!sub || sub === '--help' || sub === '-h' || sub === 'help') {
    process.stdout.write(fileCliUsage);
    return sub ? 0 : 1;
  }
  try {
    if (sub === 'stat') return await handleStatCommand(argv.slice(1));
    if (sub === 'write') return await handleWriteCommand(argv.slice(1));
    return fail(`Unknown file subcommand "${sub}". Use "stat" or "write".\n\n${fileCliUsage}`);
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}
