#!/usr/bin/env node
// Zero-dependency modular plan tracker, parallel file-lock checker, dashboard syncer,
// and Markdown link/path validator for Rho's Verification & Continuity Program.
//
// Usage:
//   node docs/reports/verification-and-continuity-plan/track.mjs status
//   node docs/reports/verification-and-continuity-plan/track.mjs next [--json] [--wave W0]
//   node docs/reports/verification-and-continuity-plan/track.mjs claim <WP-ID> --agent <name> [--worktree <path>] [--force]
//   node docs/reports/verification-and-continuity-plan/track.mjs update <WP-ID> --status <status> [--commit <repo@sha>] [--evidence "<checks>"] [--note "<msg>"]
//   node docs/reports/verification-and-continuity-plan/track.mjs sync
//   node docs/reports/verification-and-continuity-plan/track.mjs check

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const planDir = path.dirname(fileURLToPath(import.meta.url));
const rhoRoot = path.resolve(planDir, '../../..');
const projectsRoot = path.resolve(rhoRoot, '..');
const cardsDir = path.join(planDir, 'cards');
const tracksDir = path.join(planDir, 'tracks');
const boardPath = path.join(planDir, 'STATUS-BOARD.md');

const VALID_STATUSES = new Set(['pending', 'in_progress', 'in_review', 'verified', 'blocked', 'deferred']);
const VALID_WAVES = ['W0', 'W1', 'W2', 'W3', 'W4'];
const VALID_TRACKS = new Set(['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']);

const TRACK_FILES = {
  T1: 'tracks/T1-contracts-and-table-kernel.md',
  T2: 'tracks/T2-claim-identity-invalidation-and-choice-graph.md',
  T3: 'tracks/T3-cognitive-inspector-triage-and-decisions.md',
  T4: 'tracks/T4-studio-split-continuity-pdf-and-versioned-selection.md',
  T5: 'tracks/T5-agent-writing-notes-feedback-and-offline-verify.md',
  T6: 'tracks/T6-baseline-walkthroughs-and-empirical-evaluation.md',
  T7: 'tracks/T7-independent-infrastructure-and-isolation.md',
};

const WAVE_TITLES = {
  W0: 'Wave 0 · 基线走查与同构基础契约（最高 4 路并发）',
  W1: 'Wave 1 · 组件纯内核、身份地基与分栏连续性（最高 5 路并发）',
  W2: 'Wave 2 · 核对引擎、冷读跃迁、依赖失效与版本上下文（最高 5 路并发）',
  W3: 'Wave 3 · 四栏交接分诊、认知检查器、回答恢复与离线复核（最高 4 路并发）',
  W4: 'Wave 4 · 实证盲测、真人对照与受门禁远期立项',
};

function parseInlineList(raw) {
  const inner = raw.trim().replace(/^\[/, '').replace(/\]$/, '').trim();
  if (!inner) return [];
  return inner.split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
}

function parseFrontmatter(content, filePath) {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(content);
  if (!match) throw new Error(`Missing YAML frontmatter in ${filePath}`);
  const [, yamlText, body] = match;
  const data = {};
  let currentListKey = null;

  for (const rawLine of yamlText.split('\n')) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
    const listMatch = /^\s*-\s+(.+)$/.exec(rawLine);
    if (listMatch && currentListKey) {
      data[currentListKey].push(listMatch[1].trim().replace(/^['"]|['"]$/g, ''));
      continue;
    }
    const kvMatch = /^([a-zA-Z0-9_]+):\s*(.*)$/.exec(rawLine);
    if (!kvMatch) throw new Error(`Malformed frontmatter line in ${filePath}: "${rawLine}"`);
    const [, key, rest] = kvMatch;
    currentListKey = null;
    if (rest === '') {
      data[key] = [];
      currentListKey = key;
    } else if (rest.trim().startsWith('[')) {
      data[key] = parseInlineList(rest);
    } else {
      data[key] = rest.trim().replace(/^['"]|['"]$/g, '');
    }
  }
  return { data, body };
}

function serializeFrontmatter(data) {
  const inlineArrayKeys = new Set(['owners', 'depends_on', 'commits']);
  const blockArrayKeys = new Set(['locked_files', 'shared_gate_files']);
  const orderedKeys = [
    'id', 'title', 'track', 'wave', 'priority', 'status',
    'owners', 'depends_on', 'assigned_agent', 'worktree',
    'commits', 'updated_at', 'locked_files', 'shared_gate_files',
  ];
  const lines = ['---'];
  for (const key of orderedKeys) {
    const val = data[key];
    if (inlineArrayKeys.has(key)) {
      const arr = Array.isArray(val) ? val : [];
      lines.push(`${key}: [${arr.join(', ')}]`);
    } else if (blockArrayKeys.has(key)) {
      const arr = Array.isArray(val) ? val : [];
      if (arr.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const item of arr) lines.push(`  - ${item}`);
      }
    } else {
      lines.push(`${key}: ${val ?? ''}`);
    }
  }
  lines.push('---');
  return lines.join('\n');
}

function normalizeLockPath(entry) {
  return entry.replace(/\s*\[NEW\]\s*$/i, '').trim();
}

function isNewLockPath(entry) {
  return /\[NEW\]\s*$/i.test(entry.trim());
}

function loadCards() {
  const files = fs.readdirSync(cardsDir).filter(f => /^WP-\d+.*\.md$/.test(f)).sort();
  const cards = [];
  for (const file of files) {
    const absPath = path.join(cardsDir, file);
    const content = fs.readFileSync(absPath, 'utf8');
    const { data, body } = parseFrontmatter(content, absPath);
    cards.push({
      file,
      relPath: `cards/${file}`,
      absPath,
      data,
      body,
      normalizedLocks: (data.locked_files ?? []).map(normalizeLockPath),
    });
  }
  return cards;
}

function computeDispatchMap(cards) {
  const byId = new Map(cards.map(c => [c.data.id, c]));
  const inProgress = cards.filter(c => c.data.status === 'in_progress');
  const activeFileOwners = new Map();
  for (const card of inProgress) {
    for (const lock of card.normalizedLocks) {
      activeFileOwners.set(lock, card.data.id);
    }
  }

  const states = new Map();
  for (const card of cards) {
    const st = card.data.status;
    const unmetDeps = (card.data.depends_on ?? []).filter(depId => byId.get(depId)?.data.status !== 'verified');
    const lockConflicts = [];
    for (const lock of card.normalizedLocks) {
      const holder = activeFileOwners.get(lock);
      if (holder && holder !== card.data.id) lockConflicts.push(`${lock} (locked by ${holder})`);
    }
    let dispatch = st.toUpperCase();
    if (st === 'pending') {
      if (unmetDeps.length > 0) dispatch = 'WAITING_DEPS';
      else if (lockConflicts.length > 0) dispatch = 'FILE_LOCKED';
      else dispatch = 'READY';
    }
    states.set(card.data.id, { dispatch, unmetDeps, lockConflicts });
  }
  return { byId, states, activeFileOwners };
}

function selectMaximalParallelBatch(cards, states, waveFilter = null) {
  const candidates = cards.filter(c => {
    if (waveFilter && c.data.wave !== waveFilter) return false;
    return states.get(c.data.id)?.dispatch === 'READY';
  });
  const selected = [];
  const claimedFiles = new Set();
  for (const card of candidates) {
    const overlaps = card.normalizedLocks.some(f => claimedFiles.has(f));
    if (!overlaps) {
      selected.push(card);
      for (const f of card.normalizedLocks) claimedFiles.add(f);
    }
  }
  return selected;
}

function parseFlags(args) {
  const flags = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = args[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      flags._.push(token);
    }
  }
  return flags;
}

function appendLogEntry(body, entryLine) {
  const trimmed = body.trimEnd();
  return `${trimmed}\n- ${entryLine}\n`;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function statusBadge(card, dispatchInfo) {
  const s = card.data.status;
  if (s === 'verified') return 'verified';
  if (s === 'in_progress') return 'in_progress';
  if (s === 'in_review') return 'in_review';
  if (s === 'blocked') return 'blocked';
  if (s === 'deferred') return 'deferred';
  return dispatchInfo.dispatch === 'READY' ? 'ready' : `waiting (${dispatchInfo.unmetDeps.join(', ')})`;
}

function generateBoardMarkdown(cards, states) {
  const activeScope = cards.filter(c => c.data.status !== 'deferred');
  const verifiedCount = activeScope.filter(c => c.data.status === 'verified').length;
  const inProgressCards = cards.filter(c => c.data.status === 'in_progress');
  const inReviewCards = cards.filter(c => c.data.status === 'in_review');
  const deferredCards = cards.filter(c => c.data.status === 'deferred');
  const readyBatch = selectMaximalParallelBatch(cards, states);
  const latestDate = cards.reduce((acc, c) => (c.data.updated_at > acc ? c.data.updated_at : acc), '2026-12-28');

  const lines = [
    '# Rho 证据链、认知图谱 V2 与成果连续性：动态开发总看板',
    '',
    `> **自动生成文件（请勿在并行分支手工编辑）**：本看板由 \`node docs/reports/verification-and-continuity-plan/track.mjs sync\` 从 [\`cards/WP-*.md\`](README.md#4-模块化文档结构与导读) 确定性汇总生成。并行 Agent 仅修改各自负责的单张工作包卡片。`,
    '',
    `- **最近同步日期**：\`${latestDate}\` · **主线完成度**：**${verifiedCount} / ${activeScope.length}** 已验证（另有 ${deferredCards.length} 项受门禁保护暂缓项）`,
    `- **当前在途并行 Agent**：**${inProgressCards.length}** · **待合流复核**：**${inReviewCards.length}** · **此刻可零冲突立即并发派单**：**${readyBatch.length} 路**`,
    `- **导航**：[总计划 README](README.md) · [并行波次与文件锁矩阵](PARALLEL-DAG.md)`,
    '',
    '---',
    '',
    '## 1. 各波次推进概况',
    '',
    '| 波次 | 说明 | 已验证 | 在途 / 待审 | 就绪可派 | 等待前置 / 暂缓 |',
    '| :--- | :--- | :---: | :---: | :---: | :---: |',
  ];

  for (const wave of VALID_WAVES) {
    const wCards = cards.filter(c => c.data.wave === wave);
    const v = wCards.filter(c => c.data.status === 'verified').length;
    const prog = wCards.filter(c => c.data.status === 'in_progress' || c.data.status === 'in_review').length;
    const rdy = wCards.filter(c => states.get(c.data.id)?.dispatch === 'READY').length;
    const wait = wCards.length - v - prog - rdy;
    lines.push(`| **${wave}** | ${WAVE_TITLES[wave]} | ${v} / ${wCards.length} | ${prog} | **${rdy}** | ${wait} |`);
  }

  lines.push('', '---', '', '## 2. 此刻可零文件冲突并行派发的 Ready 队列', '');
  if (readyBatch.length === 0) {
    lines.push('当前无待派发就绪项（全部已完成，或在等待在途前置任务合流）。');
  } else {
    lines.push('| 工作包 | 波次 | 优先级 | 所属仓库 | 赛道 | 排他锁定源码文件数 | 快速认领命令 |');
    lines.push('| :--- | :---: | :---: | :--- | :---: | :---: | :--- |');
    for (const c of readyBatch) {
      const trackLink = `[${c.data.track}](${TRACK_FILES[c.data.track]})`;
      lines.push(
        `| **[${c.data.id}](${c.relPath})** ${c.data.title} | ${c.data.wave} | ${c.data.priority} | \`${c.data.owners.join(', ')}\` | ${trackLink} | ${c.normalizedLocks.length} | \`node .../track.mjs claim ${c.data.id} --agent <id>\` |`
      );
    }
  }

  if (inProgressCards.length > 0) {
    lines.push('', '---', '', '## 3. 当前在途并行工作树（Active Claims）', '');
    lines.push('| 工作包 | 负责 Agent | Worktree / 分支 | 锁定文件范围 | 更新日期 |');
    lines.push('| :--- | :--- | :--- | :--- | :---: |');
    for (const c of inProgressCards) {
      lines.push(
        `| **[${c.data.id}](${c.relPath})** | \`${c.data.assigned_agent}\` | \`${c.data.worktree}\` | ${c.normalizedLocks.map(f => `\`${f}\``).join(', ')} | \`${c.data.updated_at}\` |`
      );
    }
  }

  lines.push('', '---', '', `## ${inProgressCards.length > 0 ? '4' : '3'}. 全量 20 项工作包跟踪总表`, '');
  lines.push('| ID | 波次 | 赛道 | 工作包名称 | 责任仓库 | 前置依赖 | 当前状态 | 负责 Agent | 验证提交 |');
  lines.push('| :--- | :---: | :---: | :--- | :--- | :--- | :--- | :--- | :--- |');

  for (const c of cards) {
    const d = c.data;
    const st = statusBadge(c, states.get(d.id));
    const deps = d.depends_on.length ? d.depends_on.join(', ') : '—';
    const commits = d.commits.length ? d.commits.map(x => `\`${x}\``).join(', ') : '—';
    const trackLink = `[${d.track}](${TRACK_FILES[d.track]})`;
    lines.push(
      `| **[${d.id}](${c.relPath})** | ${d.wave} | ${trackLink} | ${d.title} | \`${d.owners.join(', ')}\` | ${deps} | \`${st}\` | \`${d.assigned_agent}\` | ${commits} |`
    );
  }

  lines.push(
    '',
    '---',
    '',
    `## ${inProgressCards.length > 0 ? '5' : '4'}. 波次合流必跑门禁（Wave Integration Gate Checklist）`,
    '',
    '1. `node docs/reports/verification-and-continuity-plan/track.mjs check`（DAG 无环、文件排他锁、源码路径与 Markdown 链接 0 错误）',
    '2. `npm --prefix ../Rho-plugins run build && npm --prefix ../Rho-plugins test`（当本波次涉及 `Rho-plugins` 时先行合入验证）',
    '3. `npm run build && npm run check:contracts && npm run test:contracts`（统一重生成并校验 190+ 操作协议契约）',
    '4. `npm run check:pack && npm run check:engineering && npm run docs:check`（守住首包 `< 750 KiB` / `gzip < 250 KiB` 与 0 超长函数门禁）',
    '5. `node docs/reports/verification-and-continuity-plan/track.mjs sync`（在 `main` 刷新本看板并同步 `docs/STATUS.md`）',
    ''
  );
  return lines.join('\n');
}

function githubSlug(headingText) {
  return headingText
    .trim()
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

function collectMarkdownFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, entry);
    const st = fs.statSync(full);
    if (st.isDirectory()) collectMarkdownFiles(full, out);
    else if (entry.endsWith('.md')) out.push(full);
  }
  return out;
}

function headingsOf(mdFile) {
  const text = fs.readFileSync(mdFile, 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '');
  const slugs = new Set();
  let inFence = false;
  for (const line of text.split('\n')) {
    if (/^(`{3,}|~{3,})/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = /^#{1,6}\s+(.+)$/.exec(line);
    if (m) slugs.add(githubSlug(m[1]));
    const idAttr = /<a\s+id=["']([^"']+)["']/.exec(line);
    if (idAttr) slugs.add(idAttr[1]);
  }
  return slugs;
}

function isTransitiveDep(startId, targetId, byId, visited = new Set()) {
  if (visited.has(startId)) return false;
  visited.add(startId);
  const card = byId.get(startId);
  if (!card) return false;
  for (const dep of card.data.depends_on ?? []) {
    if (dep === targetId || isTransitiveDep(dep, targetId, byId, visited)) return true;
  }
  return false;
}

function runChecks(cards) {
  const errors = [];
  const byId = new Map();

  for (const card of cards) {
    const d = card.data;
    if (!d.id || !/^WP-\d{2}[a-z]?$/.test(d.id)) errors.push(`${card.relPath}: invalid id "${d.id}"`);
    if (byId.has(d.id)) errors.push(`${card.relPath}: duplicate id "${d.id}"`);
    byId.set(d.id, card);
    if (!VALID_STATUSES.has(d.status)) errors.push(`${card.relPath}: invalid status "${d.status}"`);
    if (!VALID_WAVES.includes(d.wave)) errors.push(`${card.relPath}: invalid wave "${d.wave}"`);
    if (!VALID_TRACKS.has(d.track)) errors.push(`${card.relPath}: invalid track "${d.track}"`);
    if (!Array.isArray(d.locked_files) || d.locked_files.length === 0) {
      errors.push(`${card.relPath}: locked_files must be a non-empty list`);
    }
  }

  // 1. Validate depends_on existence & DAG acyclicity
  const visiting = new Set();
  const visited = new Set();
  function dfs(id, stack) {
    if (visiting.has(id)) {
      errors.push(`Dependency cycle detected: ${[...stack, id].join(' -> ')}`);
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    const card = byId.get(id);
    if (card) {
      for (const dep of card.data.depends_on ?? []) {
        if (!byId.has(dep)) errors.push(`${card.relPath}: unknown depends_on "${dep}"`);
        else dfs(dep, [...stack, id]);
      }
    }
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of byId.keys()) dfs(id, []);

  // 2. Validate same-wave concurrent file-lock disjointness & active in_progress disjointness
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const a = cards[i];
      const b = cards[j];
      const bothActive = a.data.status === 'in_progress' && b.data.status === 'in_progress';
      const sameWaveConcurrent =
        a.data.wave === b.data.wave &&
        a.data.status !== 'deferred' &&
        b.data.status !== 'deferred' &&
        !isTransitiveDep(a.data.id, b.data.id, byId) &&
        !isTransitiveDep(b.data.id, a.data.id, byId);

      if (bothActive || sameWaveConcurrent) {
        const setA = new Set(a.normalizedLocks);
        for (const f of b.normalizedLocks) {
          if (setA.has(f)) {
            errors.push(
              `File-lock collision (${bothActive ? 'both in_progress' : `same wave ${a.data.wave}`}): ${a.data.id} and ${b.data.id} both lock "${f}"`
            );
          }
        }
      }
    }
  }

  // 3. Validate disk existence of locked_files across sibling repositories
  for (const card of cards) {
    for (const rawEntry of card.data.locked_files ?? []) {
      const relRepoPath = normalizeLockPath(rawEntry);
      const absTarget = path.resolve(projectsRoot, relRepoPath);
      if (isNewLockPath(rawEntry)) {
        const repoName = relRepoPath.split('/')[0];
        const repoDir = path.resolve(projectsRoot, repoName);
        if (!fs.existsSync(repoDir)) {
          errors.push(`${card.relPath}: owning repository directory missing for [NEW] path "${relRepoPath}"`);
        }
      } else if (!fs.existsSync(absTarget)) {
        errors.push(`${card.relPath}: locked source file does not exist on disk: "${relRepoPath}" (expected ${absTarget})`);
      }
    }
  }

  // 4. Validate all relative Markdown links and anchors across the plan directory
  const mdFiles = collectMarkdownFiles(planDir);
  const headingCache = new Map();
  const getHeadings = f => {
    if (!headingCache.has(f)) headingCache.set(f, headingsOf(f));
    return headingCache.get(f);
  };

  for (const mdFile of mdFiles) {
    const relFromPlan = path.relative(planDir, mdFile);
    const raw = fs.readFileSync(mdFile, 'utf8');
    let inFence = false;
    const lines = raw.split('\n');
    lines.forEach((line, idx) => {
      if (/^(`{3,}|~{3,})/.test(line.trim())) {
        inFence = !inFence;
        return;
      }
      if (inFence) return;
      const stripped = line.replace(/`[^`]*`/g, '');
      const linkRe = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
      let m;
      while ((m = linkRe.exec(stripped)) !== null) {
        const target = m[1];
        if (/^(https?:|mailto:|conversation:|file:)/.test(target)) continue;
        const [filePart, anchorPart] = target.split('#');
        const resolvedFile = filePart ? path.resolve(path.dirname(mdFile), filePart) : mdFile;
        if (!fs.existsSync(resolvedFile)) {
          errors.push(`${relFromPlan}:${idx + 1}: broken relative link "${target}" -> ${resolvedFile}`);
          continue;
        }
        if (anchorPart && resolvedFile.endsWith('.md') && !/^L\d+/.test(anchorPart)) {
          const slugs = getHeadings(resolvedFile);
          const decoded = decodeURIComponent(anchorPart).toLowerCase();
          if (!slugs.has(decoded)) {
            errors.push(`${relFromPlan}:${idx + 1}: missing anchor "#${anchorPart}" in ${path.relative(projectsRoot, resolvedFile)}`);
          }
        }
      }
    });
  }

  return { errors, mdCount: mdFiles.length };
}

// --- CLI Entry ---
const [, , rawCmd = 'status', ...restArgs] = process.argv;
const flags = parseFlags(restArgs);
const cards = loadCards();
const { byId, states } = computeDispatchMap(cards);

if (rawCmd === 'status') {
  const active = cards.filter(c => c.data.status !== 'deferred');
  const verified = active.filter(c => c.data.status === 'verified').length;
  const inProg = cards.filter(c => c.data.status === 'in_progress');
  const batch = selectMaximalParallelBatch(cards, states, flags.wave ?? null);

  console.log(`Rho Verification & Continuity Program — ${verified}/${active.length} verified (${cards.length - active.length} deferred)`);
  console.log(`Active in_progress agents: ${inProg.length} | Conflict-free parallel READY batch: ${batch.length}\n`);
  for (const w of VALID_WAVES) {
    const wc = cards.filter(c => c.data.wave === w);
    const wv = wc.filter(c => c.data.status === 'verified').length;
    const wr = wc.filter(c => states.get(c.data.id)?.dispatch === 'READY').length;
    const wp = wc.filter(c => c.data.status === 'in_progress').length;
    console.log(`  ${w}: ${wv}/${wc.length} verified | ${wp} in_progress | ${wr} ready`);
  }
  console.log('\nReady to dispatch in parallel right now (0 file-lock overlap):');
  for (const c of batch) {
    console.log(`  - ${c.data.id} [${c.data.wave} · ${c.data.priority} · ${c.data.owners.join(',')}] ${c.data.title}`);
  }
  if (inProg.length) {
    console.log('\nCurrently in_progress:');
    for (const c of inProg) {
      console.log(`  - ${c.data.id} (${c.data.assigned_agent} @ ${c.data.worktree}): ${c.data.title}`);
    }
  }
} else if (rawCmd === 'next') {
  const batch = selectMaximalParallelBatch(cards, states, flags.wave ?? null);
  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          parallelCount: batch.length,
          batch: batch.map(c => ({
            id: c.data.id,
            title: c.data.title,
            wave: c.data.wave,
            priority: c.data.priority,
            track: c.data.track,
            trackDoc: TRACK_FILES[c.data.track],
            cardDoc: c.relPath,
            owners: c.data.owners,
            lockedFiles: c.normalizedLocks,
          })),
        },
        null,
        2
      )
    );
  } else {
    console.log(`Conflict-free parallel batch (${batch.length} work packages):`);
    for (const c of batch) {
      console.log(`  ${c.data.id} (${c.data.wave}, owners=${c.data.owners.join(',')}) -> ${c.relPath}`);
    }
  }
} else if (rawCmd === 'claim') {
  const wpId = flags._[0];
  const agent = flags.agent;
  if (!wpId || !agent) {
    console.error('Usage: track.mjs claim <WP-ID> --agent <agent-name> [--worktree <path>] [--force]');
    process.exit(1);
  }
  const card = byId.get(wpId);
  if (!card) {
    console.error(`Unknown work package: ${wpId}`);
    process.exit(1);
  }
  const info = states.get(wpId);
  if (info.unmetDeps.length > 0 && !flags.force) {
    console.error(`Cannot claim ${wpId}: unmet dependencies [${info.unmetDeps.join(', ')}] (pass --force to override).`);
    process.exit(1);
  }
  if (info.lockConflicts.length > 0) {
    console.error(`Cannot claim ${wpId}: file-lock conflict with active worktree:\n  ${info.lockConflicts.join('\n  ')}`);
    process.exit(1);
  }
  card.data.status = 'in_progress';
  card.data.assigned_agent = String(agent);
  card.data.worktree = flags.worktree ? String(flags.worktree) : card.data.worktree || 'local';
  card.data.updated_at = todayIso();
  const nextBody = appendLogEntry(
    card.body,
    `\`${card.data.updated_at}\`：由 \`${card.data.assigned_agent}\` 认领（worktree: \`${card.data.worktree}\`），状态切换为 \`in_progress\`。`
  );
  fs.writeFileSync(card.absPath, `${serializeFrontmatter(card.data)}\n${nextBody}`);
  console.log(`Claimed ${wpId} for ${card.data.assigned_agent} (${card.relPath}). Remember: only commit this card on your branch; run 'sync' at Wave Gate.`);
} else if (rawCmd === 'update') {
  const wpId = flags._[0];
  const nextStatus = flags.status;
  if (!wpId || !nextStatus || !VALID_STATUSES.has(nextStatus)) {
    console.error(`Usage: track.mjs update <WP-ID> --status <${[...VALID_STATUSES].join('|')}> [--commit <repo@sha>] [--evidence "<checks>"] [--note "<msg>"]`);
    process.exit(1);
  }
  const card = byId.get(wpId);
  if (!card) {
    console.error(`Unknown work package: ${wpId}`);
    process.exit(1);
  }
  if (nextStatus === 'verified' && !flags.evidence) {
    console.error(`Refusing to mark ${wpId} as verified without --evidence "<executed checks>" (AGENTS.md: only executed checks count as passes).`);
    process.exit(1);
  }
  card.data.status = nextStatus;
  card.data.updated_at = todayIso();
  if (nextStatus === 'pending') {
    card.data.assigned_agent = 'unassigned';
    card.data.worktree = 'none';
  }
  if (flags.commit) {
    const commits = new Set(card.data.commits ?? []);
    commits.add(String(flags.commit));
    card.data.commits = [...commits];
  }
  const details = [
    `状态更新为 \`${nextStatus}\``,
    flags.commit ? `commit: \`${flags.commit}\`` : '',
    flags.evidence ? `实测证据: ${flags.evidence}` : '',
    flags.note ? `备注: ${flags.note}` : '',
  ].filter(Boolean).join('；');
  const nextBody = appendLogEntry(card.body, `\`${card.data.updated_at}\`：${details}。`);
  fs.writeFileSync(card.absPath, `${serializeFrontmatter(card.data)}\n${nextBody}`);
  console.log(`Updated ${wpId} -> ${nextStatus} (${card.relPath}).`);
} else if (rawCmd === 'sync') {
  const md = generateBoardMarkdown(cards, states);
  fs.writeFileSync(boardPath, md);
  console.log(`Synced ${path.relative(rhoRoot, boardPath)} from ${cards.length} work package cards.`);
} else if (rawCmd === 'check') {
  if (!fs.existsSync(boardPath)) {
    fs.writeFileSync(boardPath, generateBoardMarkdown(cards, states));
  }
  const { errors, mdCount } = runChecks(cards);
  if (errors.length > 0) {
    console.error(`Plan validation FAILED with ${errors.length} error(s):`);
    for (const err of errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log(
    `Plan check PASSED: ${cards.length} work packages, acyclic DAG, 0 same-wave file-lock overlaps, all locked disk paths verified, and ${mdCount} Markdown files passed link/anchor checks.`
  );
} else {
  console.error(`Unknown subcommand "${rawCmd}". Expected: status | next | claim | update | sync | check`);
  process.exit(1);
}
