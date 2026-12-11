// Deterministic token, prefix-cache, process, boundary-attention, and quality-gated
// efficiency ledger for Rho Agent trials (scripts/agent-trials.mjs).
//
// Aligns with the continuity & efficiency modeling protocol in Rho-paper/systems-article:
// - Per-request U / R / O token accounting (deduplicated across multi-block assistant
//   JSONL rows sharing one message.id / requestId) and prefix-cache stability checks;
// - Action-strip timelines, reconstruction-action counts, stale-file read counts, and
//   turn_to_target process indicators;
// - Boundary text tokenization (tiktoken o200k_base when python3+tiktoken is available,
//   explicitly recorded fallback otherwise), content-hash deduplicated deliverable quotas,
//   and the 45-point human-factors rate sensitivity grid;
// - Quality-gated ratio-of-totals efficiency, deterministic seeded paired task-cluster
//   bootstrap intervals, and the 6-outcome non-inferiority decision rule.

import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const DEFAULT_TOKEN_WEIGHTS = Object.freeze({ alphaU: 1.0, alphaC: 0.2, alphaO: 4.0 });

export const EXAMPLE_A_RATES = Object.freeze({
  readTokPerMin: 300,
  writeTokPerMin: 30,
  switchSeconds: 5,
  readFraction: 1.0,
});

export const SENSITIVITY_GRID_45 = Object.freeze({
  readTokPerMin: [200, 300, 500],
  writeTokPerMin: [20, 30, 60],
  switchSeconds: [0, 5, 15, 30, 60],
});

const TEXT_DELIVERABLE_EXT = /\.(?:md|txt|csv|tsv|json|ya?ml|r|py|sh|qmd|rmd|html|svg|tex|log)$/i;
const GRAPH_READ_TOOLS = new Set(['mcp__rho__rho_graph_read']);
const READ_SEARCH_TOOLS = new Set([
  'Read', 'Glob', 'Grep', 'LS', 'ListDir',
  'mcp__rho__rho_index', 'mcp__rho__rho_resolve', 'mcp__rho__rho_read',
]);
const EDIT_WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const RUN_COMPUTE_TOOLS = new Set(['Bash']);

// Heuristic deterministic fallback when python3 + tiktoken is unavailable (e.g. minimal CI).
// Approximates English/code at ~4 bytes/token and CJK/non-ASCII at ~1.5 chars/token.
export function estimateTokensHeuristic(text) {
  if (!text) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) ascii++;
    else nonAscii++;
  }
  return Math.ceil(ascii / 4 + nonAscii / 1.5);
}

// Count tokens for an array of strings in one python3/tiktoken invocation so overhead stays low.
// Returns { tokenizer: string, counts: number[] }.
export function countTokensBatch(texts, options = {}) {
  const list = Array.isArray(texts) ? texts.map(t => String(t ?? '')) : [];
  if (list.length === 0) {
    return { tokenizer: options.forceHeuristic ? 'heuristic:ascii4-cjk1.5' : 'none', counts: [] };
  }
  if (!options.forceHeuristic) {
    const py = options.python ?? process.env.RHO_TRIAL_PYTHON ?? 'python3';
    const script = [
      'import json, sys, tiktoken',
      'enc = tiktoken.get_encoding("o200k_base")',
      'items = json.loads(sys.stdin.read())',
      'print(json.dumps({"version": getattr(tiktoken, "__version__", "unknown"), "counts": [len(enc.encode(s, disallowed_special=())) for s in items]}))',
    ].join('\n');
    try {
      const stdout = execFileSync(py, ['-c', script], {
        input: JSON.stringify(list),
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        timeout: options.timeoutMs ?? 8000,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      const parsed = JSON.parse(stdout.trim());
      if (Array.isArray(parsed.counts) && parsed.counts.length === list.length) {
        return {
          tokenizer: `tiktoken:${parsed.version}:o200k_base`,
          counts: parsed.counts.map(Number),
        };
      }
    } catch {
      // Fall back transparently to deterministic heuristic below.
    }
  }
  return {
    tokenizer: 'heuristic:ascii4-cjk1.5',
    counts: list.map(estimateTokensHeuristic),
  };
}

function classifyToolUse(name, input) {
  if (GRAPH_READ_TOOLS.has(name)) return { category: 'graph', graphMode: String(input?.mode ?? 'auto') };
  if (name === 'mcp__rho__rho_call') {
    const op = String(input?.operation ?? input?.method ?? '');
    if (op === 'graph.read' || op === 'project.graph.read') {
      return { category: 'graph', graphMode: String(input?.input?.mode ?? 'auto') };
    }
    if (/\.run$|^kernel\.run$|^run\.submit$|^console\.run$/.test(op)) return { category: 'run_compute' };
    if (/\.write$|\.create$|\.update$|\.delete$|\.save$|\.edit$|^annotation\./.test(op)) return { category: 'edit_write' };
    if (/\.read$|\.list$|\.page$|\.search$|\.get$|\.digest$/.test(op)) return { category: 'read_search' };
    return { category: 'other' };
  }
  if (RUN_COMPUTE_TOOLS.has(name)) {
    const cmd = String(input?.command ?? '');
    if (/\brho\s+graph\s+(?:read|digest)\b/.test(cmd)) return { category: 'graph', graphMode: 'cli' };
    return { category: 'run_compute' };
  }
  if (EDIT_WRITE_TOOLS.has(name)) return { category: 'edit_write' };
  if (READ_SEARCH_TOOLS.has(name)) return { category: 'read_search' };
  return { category: 'other' };
}

function normalizeRelPath(p) {
  return String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function toolTouchesAnyPath(input, normalizedTargets) {
  if (!normalizedTargets.length) return false;
  const serialized = JSON.stringify(input ?? {}).replace(/\\/g, '/');
  return normalizedTargets.some(t => t && serialized.includes(t));
}

function textMatchesAnyPattern(text, patterns) {
  if (!text || !patterns.length) return false;
  return patterns.some(pat => {
    try {
      return new RegExp(pat).test(text);
    } catch {
      return text.includes(pat);
    }
  });
}

// Parse raw Claude Code / Anthropic-style JSONL transcript entries into:
// - exact per-request U/R/O token ledger & prefix-cache diagnostics
// - process metrics, action-strip timeline, turn_to_target, staleReads
// - raw user/assistant boundary texts for attention conversion
export function parseTranscriptLedger(entries, options = {}) {
  const weights = {
    alphaU: options.weights?.alphaU ?? DEFAULT_TOKEN_WEIGHTS.alphaU,
    alphaC: options.weights?.alphaC ?? DEFAULT_TOKEN_WEIGHTS.alphaC,
    alphaO: options.weights?.alphaO ?? DEFAULT_TOKEN_WEIGHTS.alphaO,
  };
  const targetPaths = (options.target?.paths ?? []).map(normalizeRelPath).filter(Boolean);
  const targetPatterns = (options.target?.patterns ?? []).map(String).filter(Boolean);
  const stalePaths = (options.stalePaths ?? []).map(normalizeRelPath).filter(Boolean);

  // Deduplicate assistant requests by message.id / requestId (Claude JSONL emits one row
  // per content block with the same message.id and repeated message.usage).
  const requestOrder = [];
  const requestMap = new Map();
  const seenToolIds = new Set();
  const assistantTexts = [];
  const userPrompts = [];

  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    if (!entry || typeof entry !== 'object') continue;
    const msg = entry.message;

    // Collect human-written user prompts (excluding tool_result envelopes).
    if (entry.type === 'user' && msg) {
      if (typeof msg.content === 'string' && msg.content.trim()) {
        userPrompts.push(msg.content);
      } else if (Array.isArray(msg.content)) {
        const textParts = msg.content
          .filter(b => b && b.type === 'text' && typeof b.text === 'string' && b.text.trim())
          .map(b => b.text);
        const hasToolResult = msg.content.some(b => b && b.type === 'tool_result');
        if (textParts.length && !hasToolResult) userPrompts.push(textParts.join('\n'));
      }
      continue;
    }

    if (entry.type !== 'assistant' && msg?.role !== 'assistant') continue;
    const reqKey = msg?.id ?? entry.requestId ?? `line:${idx}`;
    let rec = requestMap.get(reqKey);
    if (!rec) {
      rec = {
        key: reqKey,
        reqIndex: requestOrder.length + 1,
        uncachedBase: 0,
        cacheCreation: 0,
        cached: 0,
        output: 0,
        hasUsage: false,
        tools: [],
        categories: new Set(),
        textParts: [],
        hitTarget: false,
        hitStale: false,
      };
      requestMap.set(reqKey, rec);
      requestOrder.push(rec);
    }

    const u = msg?.usage;
    if (u && typeof u === 'object') {
      rec.hasUsage = true;
      // Take max across streamed partial chunks of the same message.id so final counts win.
      rec.uncachedBase = Math.max(rec.uncachedBase, Number(u.input_tokens ?? 0));
      rec.cacheCreation = Math.max(rec.cacheCreation, Number(u.cache_creation_input_tokens ?? 0));
      rec.cached = Math.max(rec.cached, Number(u.cache_read_input_tokens ?? 0));
      rec.output = Math.max(rec.output, Number(u.output_tokens ?? 0));
    }

    const blocks = Array.isArray(msg?.content) ? msg.content : [];
    for (const b of blocks) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        rec.textParts.push(b.text);
        assistantTexts.push(b.text);
        if (textMatchesAnyPattern(b.text, targetPatterns)) rec.hitTarget = true;
      } else if (b.type === 'tool_use') {
        const tid = b.id ?? `${reqKey}:tool:${rec.tools.length}`;
        if (seenToolIds.has(tid)) continue;
        seenToolIds.add(tid);
        const cls = classifyToolUse(b.name, b.input);
        const touchesTarget = toolTouchesAnyPath(b.input, targetPaths);
        const touchesStale = toolTouchesAnyPath(b.input, stalePaths);
        if (touchesTarget) rec.hitTarget = true;
        if (touchesStale) rec.hitStale = true;
        rec.categories.add(cls.category);
        rec.tools.push({
          id: tid,
          name: b.name,
          category: cls.category,
          ...(cls.graphMode ? { graphMode: cls.graphMode } : {}),
          touchesTarget,
          touchesStale,
        });
      }
    }
  }

  let uncachedBase = 0;
  let cacheCreation = 0;
  let cached = 0;
  let output = 0;
  let warmUncached = 0;
  let warmCached = 0;
  let prefixMissSpikes = 0;
  let usageMissingRequests = 0;
  let prevTotalInput = 0;

  let firstValidToolRequest = null;
  let turnToTarget = null;
  let turnToFirstAction = null;
  let reconstructionActions = 0;
  let staleReads = 0;
  const graphCalls = { total: 0, overview: 0, node: 0, support: 0, search: 0, auto: 0, cli: 0 };
  const toolCounts = { graph: 0, read_search: 0, edit_write: 0, run_compute: 0, other: 0 };
  const timeline = [];

  for (const rec of requestOrder) {
    const U = rec.uncachedBase + rec.cacheCreation;
    const R = rec.cached;
    const O = rec.output;
    const L = U + R;

    if (!rec.hasUsage) usageMissingRequests++;
    uncachedBase += rec.uncachedBase;
    cacheCreation += rec.cacheCreation;
    cached += R;
    output += O;

    if (rec.reqIndex >= 2 && rec.hasUsage) {
      warmUncached += U;
      warmCached += R;
      if (prevTotalInput > 0 && rec.cacheCreation > 2000 && R < prevTotalInput * 0.5) {
        prefixMissSpikes++;
      }
    }
    if (rec.hasUsage) prevTotalInput = L;

    if (rec.tools.length > 0 && firstValidToolRequest === null) {
      firstValidToolRequest = rec.reqIndex;
    }
    if (rec.hitTarget && turnToTarget === null) {
      turnToTarget = rec.reqIndex;
    }

    for (const t of rec.tools) {
      toolCounts[t.category] = (toolCounts[t.category] ?? 0) + 1;
      if (t.category === 'graph') {
        graphCalls.total++;
        const m = t.graphMode && t.graphMode in graphCalls ? t.graphMode : 'auto';
        graphCalls[m]++;
      }
      if (t.touchesStale && (t.category === 'read_search' || t.category === 'run_compute')) {
        staleReads++;
      }
      if ((t.category === 'edit_write' || t.category === 'run_compute') && turnToFirstAction === null) {
        turnToFirstAction = rec.reqIndex;
      }
      if ((t.category === 'read_search' || t.category === 'graph') && turnToFirstAction === null) {
        reconstructionActions++;
      }
    }

    // Main action label for Fig. 4 request-strip timeline rendering.
    let mainAction = 'final_reply';
    if (rec.tools.length > 0) {
      if (rec.categories.has('edit_write')) mainAction = 'edit_write';
      else if (rec.categories.has('run_compute')) mainAction = 'run_compute';
      else if (rec.categories.has('graph')) mainAction = 'graph';
      else if (rec.categories.has('read_search')) mainAction = 'read_search';
      else mainAction = 'other';
    }

    timeline.push({
      req: rec.reqIndex,
      action: mainAction,
      toolCount: rec.tools.length,
      L,
      U,
      R,
      O,
      ...(rec.hitTarget ? { hitTarget: true } : {}),
      ...(rec.hitStale ? { hitStale: true } : {}),
    });
  }

  const uncached = uncachedBase + cacheCreation;
  const totalInput = uncached + cached;
  const rawTokens = totalInput + output;
  const weightedTokens = Number(
    (weights.alphaU * uncached + weights.alphaC * cached + weights.alphaO * output).toFixed(2),
  );
  const cacheHitRate = totalInput > 0 ? Number((cached / totalInput).toFixed(4)) : null;
  const warmTotalInput = warmUncached + warmCached;
  const warmCacheHitRate = warmTotalInput > 0 ? Number((warmCached / warmTotalInput).toFixed(4)) : null;

  return {
    ledger: {
      requests: requestOrder.length,
      usageMissingRequests,
      uncachedBase,
      cacheCreation,
      uncached,
      cached,
      output,
      totalInput,
      rawTokens,
      weightedTokens,
      cacheHitRate,
      warmCacheHitRate,
      prefixMissSpikes,
      weights,
    },
    process: {
      firstValidToolRequest,
      turnToTarget,
      turnToFirstAction,
      reconstructionActions,
      staleReads,
      graphCalls,
      toolCounts,
      timeline,
    },
    boundaryTexts: {
      assistantTexts,
      // Exclude the shared initial prompt (index 0); count only follow-up user messages.
      followUpUserTexts: userPrompts.slice(1),
    },
  };
}

// Collect up to `fileQuota` newly created/modified deliverable text files in `projectDir`,
// deduplicating by SHA-256 content hash so identical files across submissions are billed once.
export async function collectDeliverableTexts(projectDir, options = {}) {
  const fileQuota = options.fileQuota ?? 4;
  const baselineHashes = new Set(options.baselineHashes ?? []);
  const skipDirs = new Set(['.rho', '.git', '.venv', 'node_modules', '__pycache__', 'data']);
  const candidates = [];

  async function walk(dir) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!skipDirs.has(e.name)) await walk(full);
        continue;
      }
      if (!TEXT_DELIVERABLE_EXT.test(e.name)) continue;
      const rel = normalizeRelPath(path.relative(projectDir, full));
      if (rel === 'README.md' || rel === 'HANDOFF.md') continue;
      let stat;
      try { stat = await fs.stat(full); } catch { continue; }
      candidates.push({ rel, full, mtimeMs: stat.mtimeMs, size: stat.size });
    }
  }
  await walk(projectDir);
  // Deterministic order: newest first, tie-broken lexicographically by relative path.
  candidates.sort((a, b) => (b.mtimeMs - a.mtimeMs) || a.rel.localeCompare(b.rel));

  const seenHashes = new Set(baselineHashes);
  const selected = [];
  for (const c of candidates) {
    if (selected.length >= fileQuota) break;
    if (c.size > 512 * 1024) continue; // Guard against massive accidental dumps.
    let buf;
    try { buf = await fs.readFile(c.full); } catch { continue; }
    const sha256 = createHash('sha256').update(buf).digest('hex');
    if (seenHashes.has(sha256)) continue;
    seenHashes.add(sha256);
    selected.push({ path: c.rel, sha256, bytes: buf.length, text: buf.toString('utf8') });
  }
  return selected;
}

export function attentionMinutesAt(visibleTokens, writeTokens, switches, rates = EXAMPLE_A_RATES) {
  const phi = rates.readFraction ?? 1.0;
  const readMin = phi * (visibleTokens / rates.readTokPerMin);
  const writeMin = writeTokens / rates.writeTokPerMin;
  const recapMin = switches * (rates.switchSeconds / 60);
  return readMin + writeMin + recapMin;
}

// Compute boundary attention metrics (Example A + 45-point grid) for one run.
export function computeBoundaryAttention({
  assistantTexts = [],
  deliverables = [],
  followUpUserTexts = [],
  sessionSwitches = 0,
  tokenOptions = {},
}) {
  const msgText = assistantTexts.join('\n\n');
  const followUpText = followUpUserTexts.join('\n\n');
  const delivTexts = deliverables.map(d => d.text);

  const { tokenizer, counts } = countTokensBatch([msgText, followUpText, ...delivTexts], tokenOptions);
  const visibleAssistantTokens = counts[0] ?? 0;
  const followUpUserTokens = counts[1] ?? 0;
  const deliverableTokenCounts = counts.slice(2);
  const inspectedDeliverableTokens = deliverableTokenCounts.reduce((a, b) => a + b, 0);
  const totalVisibleTokens = visibleAssistantTokens + inspectedDeliverableTokens;

  const exampleAMinutes = Number(
    attentionMinutesAt(totalVisibleTokens, followUpUserTokens, sessionSwitches, EXAMPLE_A_RATES).toFixed(4),
  );

  const gridValues = [];
  for (const vr of SENSITIVITY_GRID_45.readTokPerMin) {
    for (const vw of SENSITIVITY_GRID_45.writeTokPerMin) {
      for (const sw of SENSITIVITY_GRID_45.switchSeconds) {
        gridValues.push(attentionMinutesAt(totalVisibleTokens, followUpUserTokens, sessionSwitches, {
          readTokPerMin: vr,
          writeTokPerMin: vw,
          switchSeconds: sw,
          readFraction: 1.0,
        }));
      }
    }
  }
  gridValues.sort((a, b) => a - b);

  return {
    tokenizer,
    visibleAssistantTokens,
    inspectedDeliverableTokens,
    totalVisibleTokens,
    inspectedFiles: deliverables.map((d, idx) => ({
      path: d.path,
      sha256: d.sha256,
      tokens: deliverableTokenCounts[idx] ?? 0,
    })),
    followUpUserTokens,
    sessionSwitches,
    exampleAMinutes,
    grid45: {
      points: gridValues.length,
      minMinutes: Number((gridValues[0] ?? 0).toFixed(4)),
      maxMinutes: Number((gridValues[gridValues.length - 1] ?? 0).toFixed(4)),
    },
  };
}

// Compare candidate vs control suite-total boundary attention across all 45 parameter settings.
export function compareBoundarySensitivity(candidateRuns, controlRuns) {
  const sumRuns = (runs) => ({
    vis: runs.reduce((s, r) => s + (r.boundary?.totalVisibleTokens ?? 0), 0),
    write: runs.reduce((s, r) => s + (r.boundary?.followUpUserTokens ?? 0), 0),
    sw: runs.reduce((s, r) => s + (r.boundary?.sessionSwitches ?? 0), 0),
  });
  const cand = sumRuns(candidateRuns);
  const ctrl = sumRuns(controlRuns);

  const exCand = attentionMinutesAt(cand.vis, cand.write, cand.sw, EXAMPLE_A_RATES);
  const exCtrl = attentionMinutesAt(ctrl.vis, ctrl.write, ctrl.sw, EXAMPLE_A_RATES);
  const exampleARatio = exCtrl > 0 ? Number((exCand / exCtrl).toFixed(4)) : null;

  const ratios = [];
  for (const vr of SENSITIVITY_GRID_45.readTokPerMin) {
    for (const vw of SENSITIVITY_GRID_45.writeTokPerMin) {
      for (const sw of SENSITIVITY_GRID_45.switchSeconds) {
        const rates = { readTokPerMin: vr, writeTokPerMin: vw, switchSeconds: sw, readFraction: 1.0 };
        const aCand = attentionMinutesAt(cand.vis, cand.write, cand.sw, rates);
        const aCtrl = attentionMinutesAt(ctrl.vis, ctrl.write, ctrl.sw, rates);
        if (aCtrl > 0) ratios.push(aCand / aCtrl);
      }
    }
  }
  ratios.sort((a, b) => a - b);
  const minRatio = ratios.length ? Number(ratios[0].toFixed(4)) : null;
  const maxRatio = ratios.length ? Number(ratios[ratios.length - 1].toFixed(4)) : null;

  return {
    points: ratios.length,
    exampleACandMin: Number(exCand.toFixed(4)),
    exampleACtrlMin: Number(exCtrl.toFixed(4)),
    exampleARatio,
    minRatio,
    maxRatio,
    directionStableBelow1: maxRatio !== null && maxRatio < 1.0,
    directionStableAbove1: minRatio !== null && minRatio > 1.0,
  };
}

// Deterministic Mulberry32 PRNG for reproducible task-cluster bootstrap intervals.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

// Binary acceptance a(x; s) = 1 iff run completed, domain & version checks did not fail,
// and no unauthorized duplicate execution occurred.
export function isAcceptedRun(run) {
  if (!run || run.state !== 'completed') return false;
  if (run.domainPassed === false) return false;
  if (run.versionMatched === false) return false;
  if (run.duplicateExec === true) return false;
  return true;
}

export function runQualityScore(run) {
  if (!run) return 0;
  if (typeof run.qualityScore === 'number' && Number.isFinite(run.qualityScore)) {
    return Math.max(0, Math.min(1, run.qualityScore));
  }
  return isAcceptedRun(run) ? 1 : 0;
}

// Six-outcome quality-constrained decision rule (MiniMax Code Table 2 / Blueprint §2.4).
// `deltaQCi`: [lo, hi] for Q(cand) - Q(ctrl) on [0, 1] scale.
// `resourceRatioCi`: [lo, hi] for C(cand) / C(ctrl) (< 1 saves resources).
// `margin`: pre-specified non-inferiority margin epsilon > 0 (e.g. 0.05), or null if unregistered.
export function classifyQualityGate(deltaQCi, resourceRatioCi, margin = null) {
  if (!deltaQCi || !resourceRatioCi) return 'insufficient_data';
  const [qLo, qHi] = deltaQCi;
  const [rLo, rHi] = resourceRatioCi;
  const resourceLower = rHi < 1.0;
  const resourceHigher = rLo > 1.0;
  const resourceNotHigher = !resourceHigher;

  if (qLo > 0) {
    return resourceNotHigher ? 'valid_optimization_superior' : 'quality_cost_tradeoff';
  }
  if (margin !== null && margin > 0) {
    if (qLo > -margin && resourceLower) return 'valid_optimization_non_inferior';
    if (qHi <= -margin && resourceLower) return 'cost_quality_tradeoff_inferior';
    if (qLo <= -margin && qHi > -margin && resourceLower) return 'inconclusive_gate';
  } else if (resourceLower) {
    // No pre-registered margin and not superior: report interval without formal optimization claim.
    return 'inconclusive_gate';
  }
  return 'not_an_optimization';
}

// Evaluate paired blocks [{ base, cand }, ...] with suite ratio-of-totals metrics,
// paired task-cluster bootstrap 95% CIs, 45-point boundary sensitivity, and gate verdict.
export function evaluateArmComparison(pairs, options = {}) {
  const resamples = options.resamples ?? 5000;
  const seed = options.seed ?? 20261211;
  const margin = options.margin ?? null;

  const baseRuns = pairs.map(p => p.base);
  const candRuns = pairs.map(p => p.cand);
  const n = pairs.length;

  const summarize = (runs) => {
    const W = runs.reduce((s, r) => s + (isAcceptedRun(r) ? 1 : 0), 0);
    const Q = runs.length ? runs.reduce((s, r) => s + runQualityScore(r), 0) / runs.length : 0;
    const tau = runs.reduce((s, r) => s + (r.ledger?.weightedTokens ?? 0), 0);
    const raw = runs.reduce((s, r) => s + (r.ledger?.rawTokens ?? 0), 0);
    const uncached = runs.reduce((s, r) => s + (r.ledger?.uncached ?? 0), 0);
    const cached = runs.reduce((s, r) => s + (r.ledger?.cached ?? 0), 0);
    const output = runs.reduce((s, r) => s + (r.ledger?.output ?? 0), 0);
    const requests = runs.reduce((s, r) => s + (r.ledger?.requests ?? 0), 0);
    const reconActions = runs.reduce((s, r) => s + (r.process?.reconstructionActions ?? 0), 0);
    const staleReads = runs.reduce((s, r) => s + (r.process?.staleReads ?? 0), 0);
    const etaTok = tau > 0 ? W / tau : null;
    return {
      n: runs.length,
      W,
      Q: Number(Q.toFixed(4)),
      weightedTokens: Number(tau.toFixed(2)),
      rawTokens: raw,
      uncached,
      cached,
      output,
      requests,
      reconActions,
      staleReads,
      cacheHitRate: (uncached + cached) > 0 ? Number((cached / (uncached + cached)).toFixed(4)) : null,
      weightedTokensPerAccepted: W > 0 ? Number((tau / W).toFixed(2)) : null,
      rawTokensPerAccepted: W > 0 ? Number((raw / W).toFixed(2)) : null,
      requestsPerAccepted: W > 0 ? Number((requests / W).toFixed(2)) : null,
      etaTok,
    };
  };

  const base = summarize(baseRuns);
  const cand = summarize(candRuns);
  const deltaQ = Number((cand.Q - base.Q).toFixed(4));
  const weightedTokenRatio = base.weightedTokens > 0 ? Number((cand.weightedTokens / base.weightedTokens).toFixed(4)) : null;
  const requestRatio = base.requests > 0 ? Number((cand.requests / base.requests).toFixed(4)) : null;
  const tokenGainG = (base.etaTok && cand.etaTok) ? Number((cand.etaTok / base.etaTok).toFixed(4)) : null;

  const rng = mulberry32(seed);
  const bootDeltaQ = [];
  const bootTokenRatio = [];
  const bootReqRatio = [];
  const bootGainG = [];

  if (n > 0) {
    for (let b = 0; b < resamples; b++) {
      let qBase = 0, qCand = 0, wBase = 0, wCand = 0;
      let tBase = 0, tCand = 0, rBase = 0, rCand = 0;
      for (let i = 0; i < n; i++) {
        const pick = pairs[Math.floor(rng() * n)];
        qBase += runQualityScore(pick.base);
        qCand += runQualityScore(pick.cand);
        if (isAcceptedRun(pick.base)) wBase++;
        if (isAcceptedRun(pick.cand)) wCand++;
        tBase += pick.base.ledger?.weightedTokens ?? 0;
        tCand += pick.cand.ledger?.weightedTokens ?? 0;
        rBase += pick.base.ledger?.requests ?? 0;
        rCand += pick.cand.ledger?.requests ?? 0;
      }
      bootDeltaQ.push((qCand - qBase) / n);
      if (tBase > 0) bootTokenRatio.push(tCand / tBase);
      if (rBase > 0) bootReqRatio.push(rCand / rBase);
      if (wBase > 0 && wCand > 0 && tBase > 0 && tCand > 0) {
        bootGainG.push((wCand / tCand) / (wBase / tBase));
      }
    }
  }

  const ci = (arr) => {
    if (!arr.length) return null;
    arr.sort((a, b) => a - b);
    return [Number(percentile(arr, 0.025).toFixed(4)), Number(percentile(arr, 0.975).toFixed(4))];
  };

  const deltaQCi = ci(bootDeltaQ);
  const weightedTokenRatioCi = ci(bootTokenRatio);
  const requestRatioCi = ci(bootReqRatio);
  const tokenGainGCi = ci(bootGainG);
  const boundarySensitivity = compareBoundarySensitivity(candRuns, baseRuns);
  const verdict = classifyQualityGate(deltaQCi, weightedTokenRatioCi, margin);

  return {
    blocks: n,
    margin,
    base,
    cand,
    deltaQ,
    deltaQCi,
    weightedTokenRatio,
    weightedTokenRatioCi,
    requestRatio,
    requestRatioCi,
    tokenGainG,
    tokenGainGCi,
    boundarySensitivity,
    verdict,
  };
}
