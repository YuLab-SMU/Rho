import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isSupportedTabularPath, profileTabularFile } from './graph/table-profile-core.js';
import { checkWorkspaceNarrativeConflicts } from './graph/narrative-check.js';

const CN_INDEX_NAME = '交接索引.md';
const EN_INDEX_NAME = 'REVIEW-INDEX.md';
const SKIP_SCAN_DIRS = new Set(['.rho', '.git', 'node_modules', '__pycache__', '.venv', 'venv', '.cache', '.worktrees']);
const MAX_WARNING_CHARS = 500;

function sanitizeIndexRelPath(rawInput: string): string {
  const cleaned = rawInput.replace(/\\/g, '/').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().replace(/^(?:\.\/)+/, '');
  if (!cleaned || cleaned === 'project') return 'project';
  const internalRunMatch = cleaned.match(/(?:^|\/)\.rho\/plugins\/runs\/[a-f0-9]+\/(?:artifacts\/)?(.+)$/i);
  if (internalRunMatch) {
    const base = path.posix.basename(internalRunMatch[1]!.replace(/\/+$/, ''));
    return base ? `artifact:${base}` : 'project';
  }
  const norm = path.posix.normalize(cleaned).replace(/^(?:\.\/)+/, '');
  const segments = norm.split('/').filter(Boolean);
  if (norm.startsWith('/') || segments.some(seg => seg === '..' || seg === '.rho')) {
    const base = path.posix.basename(norm);
    const safeBase = base && base !== '..' && base !== '.' && base !== '.rho' ? base : '';
    if (segments.includes('.rho')) return safeBase ? `artifact:${safeBase}` : 'project';
    return 'project';
  }
  return norm;
}

function resolveThreadPath(
  thread: any,
  resourcesByRef: ReadonlyMap<string, string>,
  resourcesById: ReadonlyMap<string, string>,
  docsById: ReadonlyMap<string, string>,
): { path: string; versionPrefix: string } {
  const rawRes = thread?.anchor?.resource ?? thread?.source?.resource;
  const resId = typeof rawRes?.id === 'string' ? rawRes.id : '';
  const resVer = typeof rawRes?.version === 'string' ? rawRes.version : '';
  const directPath =
    (typeof thread?.anchor?.path === 'string' && thread.anchor.path)
    || (typeof thread?.source?.path === 'string' && thread.source.path)
    || (typeof thread?.source?.metadata?.path === 'string' && thread.source.metadata.path)
    || (resId && resVer ? resourcesByRef.get(`${resId}@${resVer}`) : undefined)
    || (resId ? resourcesById.get(resId) : undefined)
    || (typeof thread?.anchor?.documentId === 'string' ? docsById.get(thread.anchor.documentId) : undefined)
    || 'project';
  const safePath = sanitizeIndexRelPath(String(directPath));
  const sha = resVer || (typeof thread?.source?.sha256 === 'string' ? thread.source.sha256 : '');
  return {
    path: safePath,
    versionPrefix: /^[a-f0-9]{8,64}$/i.test(sha) ? sha.slice(0, 8) : 'current',
  };
}

function statusLabel(thread: any, zh: boolean): string {
  if (thread?.status === 'resolved') return zh ? '已解决' : 'resolved';
  const msgs: any[] = Array.isArray(thread?.messages) ? thread.messages : [];
  let lastAgentIdx = -1;
  let lastHumanIdx = -1;
  for (let i = 0; i < msgs.length; i++) {
    const author = typeof msgs[i]?.author === 'string' ? msgs[i].author : '';
    if (author.startsWith('agent:')) lastAgentIdx = i;
    else if (author) lastHumanIdx = i;
  }
  if (lastAgentIdx > 0 && lastAgentIdx > lastHumanIdx) {
    const lastAgentMsg = msgs[lastAgentIdx];
    const lastAgentAt = typeof lastAgentMsg?.at === 'string' ? Date.parse(lastAgentMsg.at) || 0 : 0;
    const handoffAt = typeof thread?.handoff?.at === 'string' ? Date.parse(thread.handoff.at) || 0 : 0;
    const decisions: any[] = Array.isArray(thread?.decisions) ? thread.decisions : [];
    const lastDecision = decisions.at(-1);
    const rejectedByDecision = Boolean(
      lastDecision
      && lastDecision.status === 'needs-changes'
      && (!lastDecision.at || !lastAgentAt || (Date.parse(lastDecision.at) || 0) >= lastAgentAt),
    );
    const rehandedOffAfterReply = Boolean(handoffAt && lastAgentAt && handoffAt > lastAgentAt);
    if (!rejectedByDecision && !rehandedOffAfterReply) {
      return zh ? '待复核（已提交回复）' : 'addressed (awaiting review)';
    }
  }
  return zh ? '待处理' : 'open';
}

async function fileShaPrefix(projectRoot: string, relPath: string): Promise<string | null> {
  if (!relPath || relPath === 'project' || relPath.startsWith('artifact:') || relPath.startsWith('@') || relPath.includes('..')) {
    return null;
  }
  try {
    const rootResolved = path.resolve(projectRoot);
    const abs = path.resolve(rootResolved, relPath);
    if (!abs.startsWith(rootResolved + path.sep)) return null;
    const lst = await fs.lstat(abs);
    if (!lst.isFile() || lst.isSymbolicLink()) return null;
    const [realRoot, realAbs] = await Promise.all([fs.realpath(rootResolved), fs.realpath(abs)]);
    if (!realAbs.startsWith(realRoot + path.sep)) return null;
    const bytes = await fs.readFile(realAbs);
    return createHash('sha256').update(bytes).digest('hex').slice(0, 8);
  } catch {
    return null;
  }
}

function escapeGfmCell(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ').trim();
}

/**
 * Project `.rho` annotation state one-way into the workspace review handoff index whenever
 * a regular index file (`交接索引.md` or `REVIEW-INDEX.md`) already exists in `projectRoot`, or when
 * an external Agent participant/handoff exists on a project with open human review notes.
 * Refuses symlinks and keeps zero tool/product names in the projected file.
 */
export async function syncWorkspaceReviewIndex(input: {
  projectRoot: string;
  isManagedWorkspace?: boolean;
  hasExternalParticipant?: boolean;
  threads: readonly any[];
  resources?: ReadonlyArray<{ id: string; version?: string; path?: string | null }>;
  documents?: ReadonlyArray<{ id: string; path: string }>;
}): Promise<void> {
  const { projectRoot, threads } = input;
  const cnPath = path.join(projectRoot, CN_INDEX_NAME);
  const enPath = path.join(projectRoot, EN_INDEX_NAME);
  const [cnStat, enStat] = await Promise.all([
    fs.lstat(cnPath).catch(() => null),
    fs.lstat(enPath).catch(() => null),
  ]);
  // Never clobber, follow, or unlink symlinked or non-regular index targets.
  if ((cnStat && !cnStat.isFile()) || (enStat && !enStat.isFile())) return;
  const hasCn = Boolean(cnStat?.isFile());
  const hasEn = Boolean(enStat?.isFile());

  const hasOpenHumanReview = threads.some(t => {
    if (!t || t.status === 'resolved') return false;
    const firstAuthor = Array.isArray(t.messages) && typeof t.messages[0]?.author === 'string'
      ? t.messages[0].author
      : (typeof t.createdBy === 'string' ? t.createdBy : '');
    return !firstAuthor.startsWith('agent:');
  });
  const hasExternalHandoff = !input.isManagedWorkspace && (
    (Boolean(input.hasExternalParticipant) && hasOpenHumanReview)
    || threads.some(t => t && t.status !== 'resolved' && (t.handoff?.targetChannel === 'external-agent' || process.env.RHO_AUTO_REVIEW_INDEX === '1'))
  );
  if (!hasCn && !hasEn && !hasExternalHandoff) return;

  if (!threads.length && hasEn && !hasCn) {
    await fs.rm(enPath, { force: true }).catch(() => {});
    return;
  }

  const targetPath = hasCn ? cnPath : enPath;
  const zh = hasCn;

  const resourcesByRef = new Map<string, string>();
  const resourcesById = new Map<string, string>();
  for (const r of input.resources ?? []) {
    if (!r.id || !r.path) continue;
    if (r.version) resourcesByRef.set(`${r.id}@${r.version}`, r.path);
    if (!resourcesById.has(r.id)) resourcesById.set(r.id, r.path);
  }
  const docsById = new Map<string, string>();
  for (const d of input.documents ?? []) if (d.id && d.path) docsById.set(d.id, d.path);

  const rows: string[] = [];
  for (const t of threads) {
    if (!t?.annotationId) continue;
    const resolved = resolveThreadPath(t, resourcesByRef, resourcesById, docsById);
    const ver = resolved.versionPrefix !== 'current'
      ? resolved.versionPrefix
      : ((await fileShaPrefix(projectRoot, resolved.path)) ?? 'current');
    rows.push(`| ${escapeGfmCell(resolved.path)} | ${escapeGfmCell(ver)} | ${escapeGfmCell(String(t.annotationId))} | ${statusLabel(t, zh)} |`);
  }

  const content = zh
    ? [
        '# 编辑部交接索引',
        '',
        '| 当前文件 | 文件版本（SHA-256 前八位） | 共享批注编号 | 状态 |',
        '| --- | --- | --- | --- |',
        ...rows,
        '',
        '批注属于项目的共享工作记录，独立于 CSV 和本地文件属性。本索引由项目共享状态单向同步。',
        '',
      ].join('\n')
    : [
        '# Shared Review Index',
        '',
        '| Target file | Version (SHA-256 prefix) | Review ID | Status |',
        '| --- | --- | --- | --- |',
        ...rows,
        '',
        'Review annotations belong to the project’s shared work records, stored separately from file contents and extended attributes. This index is projected automatically from shared state.',
        '',
      ].join('\n');

  const tmp = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, content, 'utf8');
  await fs.rename(tmp, targetPath);
}

async function collectBoundedProjectFiles(
  projectRoot: string,
  maxFiles = 128,
  maxDepth = 3,
): Promise<Array<{ path: string; absPath: string; modifiedAt: string }>> {
  const out: Array<{ path: string; absPath: string; modifiedAt: string }> = [];
  let visited = 0;
  const walk = async (dir: string, prefix: string, depth: number): Promise<void> => {
    if (depth > maxDepth || out.length >= maxFiles || visited >= 512) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const d of entries) {
      if (out.length >= maxFiles || visited >= 512) return;
      visited++;
      if (d.name.startsWith('.') || SKIP_SCAN_DIRS.has(d.name) || d.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${d.name}` : d.name;
      const absPath = path.join(dir, d.name);
      if (d.isDirectory()) {
        await walk(absPath, rel, depth + 1);
      } else if (d.isFile()) {
        const st = await fs.stat(absPath).catch(() => null);
        if (!st || st.size === 0 || st.size > 2 * 1024 * 1024) continue;
        out.push({ path: rel, absPath, modifiedAt: st.mtime.toISOString() });
      }
    }
  };
  await walk(projectRoot, '', 0);
  return out;
}

function clipWarning(text: string): string {
  return text.length <= MAX_WARNING_CHARS ? text : text.slice(0, MAX_WARNING_CHARS - 1).trimEnd() + '…';
}

/**
 * Collect deterministic mechanical warnings (ragged CSV columns & prose-vs-table direction
 * contradictions) in the workspace so `annotation.reply` alerts the Agent immediately.
 */
export async function collectWorkspaceReplyWarnings(
  projectRoot: string,
  replyText?: string,
): Promise<string[]> {
  const warnings: string[] = [];
  const candidates = await collectBoundedProjectFiles(projectRoot, 128, 3);
  for (const c of candidates) {
    if (isSupportedTabularPath(c.path) && warnings.length < 6) {
      const prof = await profileTabularFile(c.absPath, c.path).catch(() => null);
      if (prof && (prof.irregularRowCount ?? 0) > 0) {
        const sample = (prof.irregularRows ?? []).slice(0, 4).map(r => `row ${r.row} has ${r.fields} fields`).join(', ');
        warnings.push(clipWarning(`CSV column mismatch in ${c.path}: ${prof.irregularRowCount} row(s) do not match ${prof.colCount} header columns (${sample}; check for unquoted commas/delimiters).`));
      }
    }
  }
  const extra = typeof replyText === 'string' && replyText.trim()
    ? [{ path: 'annotation.reply', text: replyText }]
    : undefined;
  const narrative = await checkWorkspaceNarrativeConflicts(projectRoot, candidates, extra).catch(() => []);
  for (const nc of narrative.slice(0, 4)) {
    warnings.push(clipWarning(`Narrative conflict in ${nc.path}: ${nc.summary}`));
  }
  return warnings.slice(0, 8);
}
