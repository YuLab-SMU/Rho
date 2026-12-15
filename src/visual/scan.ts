import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { OpenAnnotationSummary } from '@rho-workspace/plugin-annotations';
import {
  auditFigureIntegrity,
  injectAgentFiducialOverlay,
  parseRecord,
  type FigureIntegrityIssue,
} from '@rho-workspace/plugin-figures';
import { confined, readJson } from '@rho-workspace/plugin-contracts';
import { isIgnoredProjectEntry } from '../project-ignore.js';
import type { PerspectiveSummary } from '../perspective.js';
import type {
  VisualImageFormat,
  VisualImagePayload,
  VisualScanPayload,
  VisualScanPreset,
  VisualScanTableStrip,
  VisualScanTile,
} from './types.js';

const execFileAsync = promisify(execFile);

// Agent-Dedicated High-Density Visual Scan Composer (Dual-Track: Warm Chromium HTML Sheet
// + Zero-Chromium Python PIL / Pure-Node SVG Fast Path).
//
// Design philosophy:
// - Humans excel at stateful interaction (hover, zoom, scroll, lasso, sticky notes).
// - VLM Agents excel at parallel high-density scanning over zero-chrome contact sheets
//   with pre-unrolled outlier/note fiducials, [A1..D4] coordinate grids, S0->S1 side-by-side
//   visual diff strips, and mechanical integrity alert badges.
// - Read-only, zero Core Host / kernel / Agent wakeup, bounded I/O and payload (<350 KB WebP).

const FIGURE_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg)$/i;
const TABLE_EXT_RE = /\.(?:csv|tsv|tab)$/i;
const MAX_SCAN_FILE_BYTES = 12 * 1024 * 1024;
const MAX_SCAN_TILES = 6;
const MAX_WALK_FILES = 600;

export interface AgentScanContext {
  openNotes: ReadonlyArray<OpenAnnotationSummary>;
  perspective?: PerspectiveSummary | null;
}

interface LoadedFigureTile {
  tile: VisualScanTile;
  mimeType: string;
  rawBytes: Buffer;
  svgText?: string;
  absPath?: string;
}

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function extToKind(filePath: string): VisualScanTile['kind'] {
  const ext = filePath.split('.').at(-1)?.toLowerCase() ?? '';
  if (ext === 'jpg' || ext === 'jpeg') return 'jpeg';
  if (ext === 'webp') return 'webp';
  if (ext === 'gif') return 'gif';
  if (ext === 'svg') return 'svg';
  return 'png';
}

function kindToMime(kind: VisualScanTile['kind']): string {
  return kind === 'svg' ? 'image/svg+xml' : `image/${kind}`;
}

function imageDims(kind: VisualScanTile['kind'], data: Buffer): [number | null, number | null] {
  if (kind === 'png' && data.length >= 24 && data.readUInt32BE(0) === 0x89504e47) {
    return [data.readUInt32BE(16), data.readUInt32BE(20)];
  }
  if (kind === 'gif' && data.length >= 10 && data.toString('latin1', 0, 4) === 'GIF8') {
    return [data.readUInt16LE(6), data.readUInt16LE(8)];
  }
  if (kind === 'jpeg' && data[0] === 0xff && data[1] === 0xd8) {
    for (let i = 2; i + 9 < data.length;) {
      if (data[i] !== 0xff) break;
      const marker = data[i + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return [data.readUInt16BE(i + 7), data.readUInt16BE(i + 5)];
      }
      i += 2 + data.readUInt16BE(i + 2);
    }
  }
  if (kind === 'svg') {
    const tag = /<svg\b[^>]*>/i.exec(data.toString('utf8', 0, Math.min(data.length, 8192)))?.[0] ?? '';
    const vb = /\bviewBox\s*=\s*["']\s*[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(tag);
    if (vb) return [Math.round(Number(vb[1])), Math.round(Number(vb[2]))];
    const w = /\bwidth\s*=\s*["']\s*([\d.]+)/i.exec(tag)?.[1];
    const h = /\bheight\s*=\s*["']\s*([\d.]+)/i.exec(tag)?.[1];
    if (w && h) return [Math.round(Number(w)), Math.round(Number(h))];
  }
  return [null, null];
}

async function walkProjectVisualAndTables(root: string): Promise<{
  figures: Array<{ rel: string; abs: string; mtimeMs: number; bytes: number }>;
  tables: Array<{ rel: string; abs: string; mtimeMs: number; bytes: number }>;
}> {
  const figures: Array<{ rel: string; abs: string; mtimeMs: number; bytes: number }> = [];
  const tables: Array<{ rel: string; abs: string; mtimeMs: number; bytes: number }> = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: '', depth: 0 }];
  let visited = 0;

  while (queue.length > 0 && visited < MAX_WALK_FILES) {
    const { dir, depth } = queue.shift()!;
    const absDir = dir ? path.join(root, dir) : root;
    const entries = await fs.readdir(absDir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (visited >= MAX_WALK_FILES) break;
      if (isIgnoredProjectEntry(ent.name, ent.isDirectory())) continue;
      if (ent.isSymbolicLink()) continue;
      const rel = dir ? `${dir}/${ent.name}` : ent.name;
      const abs = path.join(root, rel);
      if (ent.isDirectory()) {
        if (depth < 4) queue.push({ dir: rel, depth: depth + 1 });
        continue;
      }
      if (!ent.isFile()) continue;
      visited++;
      if (FIGURE_EXT_RE.test(ent.name)) {
        const st = await fs.stat(abs).catch(() => null);
        if (st && st.size > 0 && st.size <= MAX_SCAN_FILE_BYTES) {
          figures.push({ rel, abs, mtimeMs: st.mtimeMs, bytes: st.size });
        }
      } else if (TABLE_EXT_RE.test(ent.name)) {
        const st = await fs.stat(abs).catch(() => null);
        if (st && st.size > 0 && st.size <= 4 * 1024 * 1024) {
          tables.push({ rel, abs, mtimeMs: st.mtimeMs, bytes: st.size });
        }
      }
    }
  }
  figures.sort((a, b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel));
  tables.sort((a, b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel));
  return { figures, tables };
}

/** Looks up the newest retained prior version (S0) of a file from Rho's read-only files registry. */
async function findRetainedBaseline(
  projectRoot: string,
  relPath: string,
  currentSha256: string,
): Promise<{ sha256: string; bytes: Buffer; absPath?: string; unchanged: boolean } | null> {
  const regFile = path.join(projectRoot, '.rho', 'plugins', 'files', 'registry.json');
  const reg = await readJson<any>(regFile, null).catch(() => null);
  const items: any[] = Array.isArray(reg) ? reg : Array.isArray(reg?.resources) ? reg.resources : Array.isArray(reg?.items) ? reg.items : [];
  const norm = relPath.replace(/\\/g, '/').replace(/^\.?\//, '');
  const allForPath = items.filter(item => {
    const p = String(item?.path ?? item?.provenance?.originalPath ?? '').replace(/\\/g, '/').replace(/^\.?\//, '');
    return p === norm && typeof item?.version === 'string';
  });
  const diffCandidate = allForPath.filter(item => item.version !== currentSha256).at(-1);
  const sameCandidate = allForPath.filter(item => item.version === currentSha256).at(-1);
  const candidate = diffCandidate ?? sameCandidate;
  if (!candidate) return null;

  const version = String(candidate.version);
  const unchanged = version === currentSha256;
  const possibleBlobs = [
    ...(typeof candidate.storage?.path === 'string' ? [candidate.storage.path] : []),
    path.join(projectRoot, '.rho', 'plugins', 'files', 'blobs', version),
    path.join(projectRoot, '.rho', 'plugins', 'files', 'objects', version),
  ];
  for (const blobPath of possibleBlobs) {
    try {
      const data = await fs.readFile(blobPath);
      if (data.length > 0 && data.length <= MAX_SCAN_FILE_BYTES) {
        return { sha256: version, bytes: data, absPath: blobPath, unchanged };
      }
    } catch { /* try next */ }
  }
  return null;
}

/** Looks for any persisted `rho.figure/1` JSON descriptor matching a saved figure sha256 or path. */
async function findFigureRecordIntegrity(
  projectRoot: string,
  fileSha256: string,
): Promise<{ issues: FigureIntegrityIssue[]; recordSvg?: string } | null> {
  // Check `.rho/plugins/kernel` saved plot records or `.rho/plugins/figures` sidecars cold without waking kernels.
  const candidateFiles = [
    path.join(projectRoot, '.rho', 'plugins', 'figures', `file-${fileSha256.slice(0, 32)}`, 'record.json'),
    path.join(projectRoot, '.rho', 'plugins', 'figures', `${fileSha256}.json`),
  ];
  for (const file of candidateFiles) {
    try {
      const raw = await fs.readFile(file);
      const record = parseRecord(raw);
      const report = auditFigureIntegrity(record);
      return { issues: report.issues, recordSvg: record.svg };
    } catch { /* absent or not a rho.figure/1 record */ }
  }
  return null;
}

function splitDelimitedLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === delim) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

async function readTableMicroStrip(
  absPath: string,
  relPath: string,
  pinnedKeys: ReadonlySet<string>,
): Promise<VisualScanTableStrip | null> {
  try {
    const raw = await fs.readFile(absPath, 'utf8');
    const lines = raw.split(/\r?\n/).filter(l => l.trim().length > 0);
    if (lines.length < 2) return null;
    const delim = relPath.toLowerCase().endsWith('.csv') ? ',' : '\t';
    const headers = splitDelimitedLine(lines[0]!, delim).slice(0, 7);
    const toRowObj = (line: string): Record<string, string> => {
      const vals = splitDelimitedLine(line, delim);
      const obj: Record<string, string> = {};
      for (let i = 0; i < headers.length; i++) {
        obj[headers[i]!] = (vals[i] ?? '').slice(0, 28);
      }
      return obj;
    };
    const dataLines = lines.slice(1);
    const pinnedRows: Array<Record<string, string>> = [];
    if (pinnedKeys.size > 0) {
      for (const dl of dataLines) {
        if (pinnedRows.length >= 3) break;
        for (const pk of pinnedKeys) {
          if (dl.includes(pk)) {
            pinnedRows.push(toRowObj(dl));
            break;
          }
        }
      }
    }
    const headRows = dataLines.slice(0, 3).map(toRowObj);
    const tailRows = dataLines.length > 5 ? dataLines.slice(-2).map(toRowObj) : [];
    return {
      path: relPath,
      totalRows: dataLines.length,
      columns: headers,
      pinnedRows,
      headRows,
      tailRows,
    };
  } catch {
    return null;
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildContactSheetHtml(
  preset: VisualScanPreset,
  loadedTiles: LoadedFigureTile[],
  tableStrips: VisualScanTableStrip[],
  legibilityAlerts: string[],
  kSetIntact: string[],
): string {
  const cols = loadedTiles.length <= 1 ? 1 : loadedTiles.length === 2 ? 2 : loadedTiles.length <= 4 ? 2 : 3;
  const tileCards = loadedTiles.map(lt => {
    const t = lt.tile;
    const imgSrc = lt.svgText
      ? `data:image/svg+xml;base64,${Buffer.from(lt.svgText, 'utf8').toString('base64')}`
      : `data:${lt.mimeType};base64,${lt.rawBytes.toString('base64')}`;
    const roleClass = t.role === 's0-baseline' ? 'role-s0' : t.role === 's1-current' ? 'role-s1' : 'role-fig';
    const deltaChip = t.changedSinceBaseline === false
      ? '<span class="chip warn">!UNCHANGED_SINCE_S0</span>'
      : t.changedSinceBaseline === true
        ? '<span class="chip ok">CHANGED vs S0</span>'
        : '';
    const alertChips = t.integrityAlerts.slice(0, 2).map(a => `<span class="chip err">${escapeHtml(a.slice(0, 64))}</span>`).join('');
    const pinnedChip = t.pinnedKeys?.length ? `<span class="chip pin">★ ${escapeHtml(t.pinnedKeys.slice(0, 2).join(', '))}</span>` : '';
    const dims = t.width && t.height ? `${t.width}×${t.height}` : `${Math.round(t.bytes / 1024)}KB`;
    const gridOverlay = preset === 'integrity' || preset === 'delta'
      ? `<div class="fid-grid">${['A','B','C','D'].flatMap(c => [1,2,3,4].map(r => `<span>${c}${r}</span>`)).join('')}</div>`
      : '';
    return `<section class="tile ${roleClass}">
      <header class="tile-head">
        <span class="badge">${escapeHtml(t.badge)}</span>
        <span class="path">${escapeHtml(t.path)}</span>
        <span class="meta">${dims} · ${t.sha256.slice(0, 8)}</span>
        ${deltaChip}${pinnedChip}${alertChips}
      </header>
      <div class="tile-stage">
        <img src="${imgSrc}" alt="${escapeHtml(t.path)}" />
        ${gridOverlay}
      </div>
    </section>`;
  }).join('\n');

  const stripsHtml = tableStrips.map(strip => {
    const rows = [
      ...strip.pinnedRows.map(r => ({ kind: '★', r })),
      ...strip.headRows.map(r => ({ kind: 'H', r })),
      ...strip.tailRows.map(r => ({ kind: 'T', r })),
    ].slice(0, 5);
    const ths = `<th>#</th>${strip.columns.map(c => `<th>${escapeHtml(c)}</th>`).join('')}`;
    const trs = rows.map(row => `<tr class="${row.kind === '★' ? 'pinned-row' : ''}"><td>${row.kind}</td>${strip.columns.map(c => `<td>${escapeHtml(row.r[c] ?? '')}</td>`).join('')}</tr>`).join('');
    return `<div class="strip">
      <div class="strip-title">${escapeHtml(strip.path)} (${strip.totalRows} rows)</div>
      <table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>
    </div>`;
  }).join('');

  const alertsBanner = legibilityAlerts.length
    ? `<div class="alerts">${legibilityAlerts.slice(0, 4).map(a => `<div class="alert-item">⚠ ${escapeHtml(a)}</div>`).join('')}</div>`
    : '';
  const kBar = kSetIntact.length
    ? `<div class="kbar">K-SET READ-ONLY (0 WRITES): ${escapeHtml(kSetIntact.slice(0, 5).join(' · '))}</div>`
    : '';

  return `<!doctype html>
<html><head><meta charset="utf-8"/><style>
*{box-sizing:border-box}
html,body{margin:0;padding:0;width:1536px;height:1024px;overflow:hidden;background:#0b1120;color:#e2e8f0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.sheet{display:flex;flex-direction:column;width:1536px;height:1024px;padding:10px;gap:8px}
.top{display:flex;align-items:center;justify-content:space-between;padding:6px 10px;border-radius:6px;background:#111827;border:1px solid #334155;font-size:12px}
.top strong{color:#38bdf8;letter-spacing:.04em}
.alerts{display:flex;flex-direction:column;gap:4px;padding:6px 10px;border-radius:6px;background:#451a03;border:1px solid #f59e0b;color:#fde68a;font-size:11.5px}
.grid{flex:1;min-height:0;display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:8px}
.tile{display:flex;flex-direction:column;min-height:0;border-radius:6px;border:1px solid #334155;background:#0f172a;overflow:hidden}
.tile.role-s0{border-color:#f59e0b}
.tile.role-s1{border-color:#10b981}
.tile-head{display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:5px 8px;background:#1e293b;font-size:11px;border-bottom:1px solid #334155}
.badge{padding:1px 6px;border-radius:4px;background:#0284c7;color:#fff;font-weight:700}
.tile.role-s0 .badge{background:#d97706}
.tile.role-s1 .badge{background:#059669}
.path{color:#f8fafc;font-weight:600}
.meta{color:#94a3b8}
.chip{padding:1px 5px;border-radius:4px;font-weight:700;font-size:10px}
.chip.ok{background:#065f46;color:#a7f3d0}
.chip.warn{background:#92400e;color:#fef3c7}
.chip.err{background:#991b1b;color:#fecaca}
.chip.pin{background:#5b21b6;color:#ede9fe}
.tile-stage{position:relative;flex:1;min-height:0;display:flex;align-items:center;justify-content:center;background:#ffffff;overflow:hidden}
.tile-stage img{max-width:100%;max-height:100%;object-fit:contain;display:block}
.fid-grid{position:absolute;inset:0;display:grid;grid-template-columns:repeat(4,1fr);grid-template-rows:repeat(4,1fr);pointer-events:none}
.fid-grid span{border-right:1px dashed rgba(2,132,199,.24);border-bottom:1px dashed rgba(2,132,199,.24);padding:2px 4px;font-size:10px;font-weight:700;color:rgba(2,132,199,.58)}
.strips{display:grid;grid-template-columns:repeat(${Math.max(1, tableStrips.length)},minmax(0,1fr));gap:8px;max-height:190px;overflow:hidden}
.strip{border:1px solid #334155;border-radius:6px;background:#111827;padding:5px 7px;overflow:hidden}
.strip-title{font-size:10.5px;color:#38bdf8;font-weight:700;margin-bottom:3px}
table{width:100%;border-collapse:collapse;font-size:10px}
th,td{text-align:left;padding:2px 4px;border-bottom:1px solid #1e293b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:140px}
th{color:#94a3b8}
tr.pinned-row td{background:rgba(124,58,237,.24);color:#f5f3ff;font-weight:700}
.kbar{padding:4px 8px;border-radius:5px;background:#064e3b;border:1px solid #10b981;color:#a7f3d0;font-size:11px;font-weight:600}
</style></head>
<body><div class="sheet">
  <div class="top">
    <strong>RHO VISUAL SCAN SHEET (AGENT VIEW) · PRESET=${escapeHtml(preset.toUpperCase())}</strong>
    <span>${loadedTiles.length} tile(s) · ${tableStrips.length} table strip(s) · zero-chrome diagnostic projection</span>
  </div>
  ${alertsBanner}
  <div class="grid">${tileCards || '<div style="display:flex;align-items:center;justify-content:center;color:#94a3b8;font-size:15px">No visual figures found in project scope.</div>'}</div>
  ${stripsHtml ? `<div class="strips">${stripsHtml}</div>` : ''}
  ${kBar}
</div></body></html>`;
}

function buildPureNodeSvgSheet(
  preset: VisualScanPreset,
  loadedTiles: LoadedFigureTile[],
  legibilityAlerts: string[],
  kSetIntact: string[],
): string {
  const W = 1536, H = 1024;
  const cols = loadedTiles.length <= 1 ? 1 : loadedTiles.length <= 4 ? 2 : 3;
  const rows = Math.max(1, Math.ceil(loadedTiles.length / cols));
  const headerH = 42 + (legibilityAlerts.length ? 26 : 0);
  const footerH = kSetIntact.length ? 30 : 10;
  const cellW = Math.floor((W - 24 - (cols - 1) * 10) / cols);
  const cellH = Math.floor((H - headerH - footerH - 16 - (rows - 1) * 10) / rows);

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `<rect width="${W}" height="${H}" fill="#0b1120"/>`,
    `<rect x="10" y="8" width="${W - 20}" height="28" rx="5" fill="#111827" stroke="#334155"/>`,
    `<text x="20" y="26" font-family="ui-monospace,monospace" font-size="13" font-weight="700" fill="#38bdf8">RHO VISUAL SCAN SHEET (AGENT VIEW) · PRESET=${escapeHtml(preset.toUpperCase())} · ${loadedTiles.length} TILE(S)</text>`,
  ];
  if (legibilityAlerts.length) {
    parts.push(`<rect x="10" y="40" width="${W - 20}" height="22" rx="4" fill="#451a03" stroke="#f59e0b"/>`);
    parts.push(`<text x="18" y="55" font-family="ui-monospace,monospace" font-size="11" fill="#fde68a">⚠ ${escapeHtml(legibilityAlerts[0]!.slice(0, 140))}</text>`);
  }
  loadedTiles.forEach((lt, idx) => {
    const c = idx % cols, r = Math.floor(idx / cols);
    const x = 12 + c * (cellW + 10);
    const y = headerH + 6 + r * (cellH + 10);
    const t = lt.tile;
    const stroke = t.role === 's0-baseline' ? '#f59e0b' : t.role === 's1-current' ? '#10b981' : '#334155';
    parts.push(`<rect x="${x}" y="${y}" width="${cellW}" height="${cellH}" rx="6" fill="#0f172a" stroke="${stroke}" stroke-width="1.5"/>`);
    parts.push(`<rect x="${x}" y="${y}" width="${cellW}" height="24" rx="5" fill="#1e293b"/>`);
    parts.push(`<text x="${x + 8}" y="${y + 16}" font-family="ui-monospace,monospace" font-size="11" font-weight="700" fill="#f8fafc">${escapeHtml(`[${t.badge}] ${t.path} (${t.sha256.slice(0, 8)})`)}</text>`);
    parts.push(`<rect x="${x + 2}" y="${y + 25}" width="${cellW - 4}" height="${cellH - 27}" fill="#ffffff"/>`);
    const href = lt.svgText
      ? `data:image/svg+xml;base64,${Buffer.from(lt.svgText, 'utf8').toString('base64')}`
      : `data:${lt.mimeType};base64,${lt.rawBytes.toString('base64')}`;
    parts.push(`<image x="${x + 4}" y="${y + 27}" width="${cellW - 8}" height="${cellH - 31}" preserveAspectRatio="xMidYMid meet" href="${href}"/>`);
  });
  if (kSetIntact.length) {
    parts.push(`<rect x="10" y="${H - 28}" width="${W - 20}" height="22" rx="4" fill="#064e3b" stroke="#10b981"/>`);
    parts.push(`<text x="18" y="${H - 13}" font-family="ui-monospace,monospace" font-size="11" fill="#a7f3d0">K-SET READ-ONLY: ${escapeHtml(kSetIntact.slice(0, 5).join(' · '))}</text>`);
  }
  parts.push('</svg>');
  return parts.join('\n');
}

const PIL_COMPOSITE_SCRIPT = String.raw`
import base64, io, json, math, sys
from PIL import Image, ImageDraw, ImageFont

spec = json.loads(sys.stdin.read())
W, H = int(spec.get("width", 1536)), int(spec.get("height", 1024))
fmt = "WEBP" if spec.get("format", "webp").lower() == "webp" else "PNG"
canvas = Image.new("RGB", (W, H), (11, 17, 32))
draw = ImageDraw.Draw(canvas)
font = ImageFont.load_default()

def clip_text(s, max_ch):
    s = str(s or "")
    return s if len(s) <= max_ch else s[:max_ch - 1] + "..."

# Top banner
draw.rectangle([10, 8, W - 10, 36], fill=(17, 24, 39), outline=(51, 65, 85))
draw.text((20, 16), clip_text(spec.get("banner", "RHO VISUAL SCAN SHEET (AGENT VIEW)"), 180), fill=(56, 189, 248), font=font)

y_top = 42
alerts = spec.get("alerts") or []
if alerts:
    ah = min(56, 16 + 14 * min(3, len(alerts)))
    draw.rectangle([10, y_top, W - 10, y_top + ah], fill=(69, 26, 3), outline=(245, 158, 11))
    for idx, al in enumerate(alerts[:3]):
        draw.text((18, y_top + 6 + idx * 14), clip_text("! " + al, 175), fill=(253, 230, 138), font=font)
    y_top += ah + 6

strips = spec.get("tableStrips") or []
k_intact = spec.get("kSetIntact") or []
y_bot = H - 10
if k_intact:
    draw.rectangle([10, y_bot - 24, W - 10, y_bot], fill=(6, 78, 59), outline=(16, 185, 129))
    draw.text((18, y_bot - 18), clip_text("K-SET READ-ONLY (0 WRITES): " + " | ".join(k_intact[:6]), 175), fill=(167, 243, 208), font=font)
    y_bot -= 30

if strips:
    sh = 135
    draw.rectangle([10, y_bot - sh, W - 10, y_bot], fill=(17, 24, 39), outline=(51, 65, 85))
    sw = (W - 28) // max(1, len(strips[:2]))
    for si, st in enumerate(strips[:2]):
        sx = 16 + si * sw
        draw.text((sx, y_bot - sh + 6), clip_text(f"{st['path']} ({st['totalRows']} rows)", 85), fill=(56, 189, 248), font=font)
        cols = st.get("columns") or []
        hdr = " | ".join(clip_text(c, 14) for c in cols[:6])
        draw.text((sx, y_bot - sh + 22), clip_text(hdr, 95), fill=(148, 163, 184), font=font)
        rows = [("*" , r) for r in (st.get("pinnedRows") or [])] + [("H", r) for r in (st.get("headRows") or [])] + [("T", r) for r in (st.get("tailRows") or [])]
        for ri, (tag, row) in enumerate(rows[:5]):
            line = f"[{tag}] " + " | ".join(clip_text(row.get(c, ""), 14) for c in cols[:6])
            color = (233, 213, 255) if tag == "*" else (226, 232, 240)
            draw.text((sx, y_bot - sh + 38 + ri * 17), clip_text(line, 95), fill=color, font=font)
    y_bot -= sh + 6

tiles = spec.get("tiles") or []
n = len(tiles)
if n > 0:
    cols = 1 if n == 1 else (2 if n <= 4 else 3)
    rows = math.ceil(n / cols)
    gap = 10
    tw = (W - 20 - (cols - 1) * gap) // cols
    th = max(120, (y_bot - y_top - (rows - 1) * gap) // rows)
    for idx, t in enumerate(tiles):
        c, r = idx % cols, idx // cols
        x0 = 10 + c * (tw + gap)
        y0 = y_top + r * (th + gap)
        x1, y1 = x0 + tw, y0 + th
        role = t.get("role", "figure")
        border = (245, 158, 11) if role == "s0-baseline" else ((16, 185, 129) if role == "s1-current" else (71, 85, 105))
        draw.rectangle([x0, y0, x1, y1], fill=(15, 23, 42), outline=border, width=2)
        draw.rectangle([x0 + 1, y0 + 1, x1 - 1, y0 + 26], fill=(30, 41, 59))
        head = f"[{t.get('badge', 'F')}] {t.get('path', '')} ({t.get('sha256', '')[:8]})"
        if t.get("changedSinceBaseline") is False:
            head += " [!UNCHANGED_SINCE_S0]"
        elif t.get("changedSinceBaseline") is True:
            head += " [CHANGED]"
        if t.get("integrityAlerts"):
            head += " [" + t["integrityAlerts"][0][:40] + "]"
        draw.text((x0 + 8, y0 + 8), clip_text(head, max(32, tw // 7)), fill=(248, 250, 252), font=font)
        # Render raster tile image centered with white stage + [A1..D4] fiducial sector grid
        stage_x0, stage_y0, stage_x1, stage_y1 = x0 + 3, y0 + 27, x1 - 3, y1 - 3
        draw.rectangle([stage_x0, stage_y0, stage_x1, stage_y1], fill=(255, 255, 255))
        b64 = t.get("dataBase64")
        if b64:
            try:
                im = Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGB")
                sw, sh = max(1, stage_x1 - stage_x0 - 4), max(1, stage_y1 - stage_y0 - 4)
                scale = min(sw / max(1, im.width), sh / max(1, im.height))
                nw, nh = max(1, int(im.width * scale)), max(1, int(im.height * scale))
                im = im.resize((nw, nh), Image.Resampling.LANCZOS if hasattr(Image, "Resampling") else Image.LANCZOS)
                px = stage_x0 + 2 + (sw - nw) // 2
                py = stage_y0 + 2 + (sh - nh) // 2
                canvas.paste(im, (px, py))
            except Exception as exc:
                draw.text((stage_x0 + 10, stage_y0 + 14), f"Unrasterizable tile ({exc})", fill=(185, 28, 28), font=font)
        # Draw [A1..D4] fiducial sector lines & corner tags
        if spec.get("grid", True):
            sw, sh = stage_x1 - stage_x0, stage_y1 - stage_y0
            for i in range(1, 4):
                gx = stage_x0 + (sw * i) // 4
                gy = stage_y0 + (sh * i) // 4
                draw.line([(gx, stage_y0), (gx, stage_y1)], fill=(186, 230, 253), width=1)
                draw.line([(stage_x0, gy), (stage_x1, gy)], fill=(186, 230, 253), width=1)
            for rr in range(4):
                for cc, col_ch in enumerate(["A", "B", "C", "D"]):
                    draw.text((stage_x0 + (sw * cc) // 4 + 4, stage_y0 + (sh * rr) // 4 + 3), f"{col_ch}{rr+1}", fill=(2, 132, 199), font=font)

buf = io.BytesIO()
if fmt == "WEBP":
    canvas.save(buf, format="WEBP", quality=80, method=4)
else:
    canvas.save(buf, format="PNG", optimize=True)
raw = buf.getvalue()
print(json.dumps({"format": fmt.lower(), "width": W, "height": H, "bytes": len(raw), "dataBase64": base64.b64encode(raw).decode("ascii")}))
`;

async function rasterizeWithPythonPil(
  preset: VisualScanPreset,
  loadedTiles: LoadedFigureTile[],
  tableStrips: VisualScanTableStrip[],
  legibilityAlerts: string[],
  kSetIntact: string[],
  format: VisualImageFormat,
): Promise<VisualImagePayload | null> {
  const rasterTiles = loadedTiles.map(lt => ({
    ...lt.tile,
    ...(lt.tile.kind !== 'svg' ? { dataBase64: lt.rawBytes.toString('base64') } : {}),
  }));
  const payload = {
    width: 1536,
    height: 1024,
    format,
    grid: preset === 'integrity' || preset === 'delta',
    banner: `RHO VISUAL SCAN SHEET (AGENT VIEW) | PRESET=${preset.toUpperCase()} | ${loadedTiles.length} tile(s) | ${tableStrips.length} table strip(s)`,
    alerts: legibilityAlerts,
    tableStrips,
    kSetIntact,
    tiles: rasterTiles,
  };
  try {
    const child = execFileAsync('python3', ['-c', PIL_COMPOSITE_SCRIPT], {
      timeout: 8000,
      maxBuffer: 16 * 1024 * 1024,
    });
    child.child.stdin?.end(JSON.stringify(payload));
    const { stdout } = await child;
    const parsed = JSON.parse(stdout.trim());
    if (!parsed?.dataBase64) return null;
    const buf = Buffer.from(parsed.dataBase64, 'base64');
    const actualFmt: 'webp' | 'png' = parsed.format === 'png' ? 'png' : 'webp';
    return {
      mimeType: actualFmt === 'webp' ? 'image/webp' : 'image/png',
      format: actualFmt,
      width: Number(parsed.width) || 1536,
      height: Number(parsed.height) || 1024,
      bytes: buf.length,
      sha256: sha256Hex(buf),
      dataBase64: parsed.dataBase64,
    };
  } catch {
    return null;
  }
}

export interface AgentScanBuildResult {
  html: string;
  svgSheet: string;
  scan: VisualScanPayload;
  rasterFallback: () => Promise<VisualImagePayload | null>;
}

/**
 * Builds the zero-chrome, high-density Agent Visual Contact Sheet from the shared project state.
 * Supports both Warm Chromium HTML rendering (Track 1) and Zero-Chromium Python PIL / Pure-Node SVG (Track 2).
 */
export async function buildAgentScanSheet(options: {
  projectRoot: string;
  preset: VisualScanPreset;
  targets?: string[];
  format: VisualImageFormat;
  context?: AgentScanContext;
}): Promise<AgentScanBuildResult> {
  const { projectRoot, preset, format, context } = options;
  const openNotes = context?.openNotes ?? [];
  const perspective = context?.perspective ?? null;

  const pinnedKeys = new Set<string>();
  const noteTargetPaths = new Set<string>();
  for (const n of openNotes) {
    if (n.path) noteTargetPaths.add(n.path.replace(/^\.?\//, ''));
    if (n.locus && n.locus.startsWith('rows:')) {
      for (const k of n.locus.slice(5).split(',')) if (k.trim()) pinnedKeys.add(k.trim());
    }
  }

  const walked = await walkProjectVisualAndTables(projectRoot);
  const explicitFigures: Array<{ rel: string; abs: string }> = [];
  const explicitTables: Array<{ rel: string; abs: string }> = [];

  for (const rawTarget of (options.targets ?? []).slice(0, 9)) {
    const clean = String(rawTarget ?? '').replace(/\\/g, '/').replace(/^\.?\//, '').trim();
    if (!clean) continue;
    try {
      const abs = await confined(projectRoot, clean);
      const st = await fs.stat(abs).catch(() => null);
      if (!st?.isFile()) continue;
      if (FIGURE_EXT_RE.test(clean)) explicitFigures.push({ rel: clean, abs });
      else if (TABLE_EXT_RE.test(clean)) explicitTables.push({ rel: clean, abs });
    } catch { /* ignore out-of-project targets safely */ }
  }

  // Prioritize explicit targets, then flipped outputs & open-note figures, then newest figures.
  const flippedSet = new Set(perspective?.legibility.flipped ?? []);
  const candidateFigs = explicitFigures.length > 0
    ? explicitFigures
    : [...walked.figures]
        .sort((a, b) => {
          const scoreA = (noteTargetPaths.has(a.rel) ? 4 : 0) + (flippedSet.has(a.rel) ? 2 : 0);
          const scoreB = (noteTargetPaths.has(b.rel) ? 4 : 0) + (flippedSet.has(b.rel) ? 2 : 0);
          return scoreB - scoreA || b.mtimeMs - a.mtimeMs;
        })
        .map(f => ({ rel: f.rel, abs: f.abs }));

  const maxFigs = preset === 'delta' ? 2 : preset === 'gallery' ? MAX_SCAN_TILES : 4;
  const chosenFigs = candidateFigs.slice(0, maxFigs);

  const loadedTiles: LoadedFigureTile[] = [];
  const integrityIssues: VisualScanPayload['integrityIssues'] = [];

  let figCounter = 0;
  for (const f of chosenFigs) {
    figCounter++;
    const rawBytes = await fs.readFile(f.abs).catch(() => null);
    if (!rawBytes || rawBytes.length > MAX_SCAN_FILE_BYTES) continue;
    const sha = sha256Hex(rawBytes);
    const kind = extToKind(f.rel);
    const [w, h] = imageDims(kind, rawBytes);
    const recordAudit = await findFigureRecordIntegrity(projectRoot, sha);
    const fileIssues = recordAudit?.issues ?? [];
    for (const iss of fileIssues) {
      integrityIssues.push({ path: f.rel, kind: iss.kind, severity: iss.severity, message: iss.message });
    }

    let svgText = kind === 'svg' ? rawBytes.toString('utf8') : undefined;
    if (svgText && (preset === 'integrity' || preset === 'delta')) {
      svgText = injectAgentFiducialOverlay(svgText, fileIssues, {
        grid: true,
        badgePrefix: `F${figCounter}: ${path.basename(f.rel)}`,
        pinnedKeys: [...pinnedKeys],
      });
    }

    const baseline = preset === 'delta' ? await findRetainedBaseline(projectRoot, f.rel, sha) : null;
    if (preset === 'delta' && baseline && !baseline.unchanged) {
      const [bw, bh] = imageDims(kind, baseline.bytes);
      loadedTiles.push({
        tile: {
          badge: `F${figCounter}.S0`,
          role: 's0-baseline',
          path: f.rel,
          kind,
          width: bw,
          height: bh,
          bytes: baseline.bytes.length,
          sha256: baseline.sha256,
          integrityAlerts: [],
        },
        mimeType: kindToMime(kind),
        rawBytes: baseline.bytes,
        ...(kind === 'svg' ? { svgText: baseline.bytes.toString('utf8') } : {}),
        absPath: baseline.absPath,
      });
    }

    loadedTiles.push({
      tile: {
        badge: preset === 'delta' ? `F${figCounter}.S1` : `F${figCounter}`,
        role: preset === 'delta' ? 's1-current' : 'figure',
        path: f.rel,
        kind,
        width: w,
        height: h,
        bytes: rawBytes.length,
        sha256: sha,
        ...(baseline ? { changedSinceBaseline: baseline.sha256 !== sha, baselineSha256: baseline.sha256 } : {}),
        integrityAlerts: fileIssues.map(i => `${i.kind}: ${i.message}`),
        ...(pinnedKeys.size ? { pinnedKeys: [...pinnedKeys].slice(0, 4) } : {}),
      },
      mimeType: kindToMime(kind),
      rawBytes,
      ...(svgText ? { svgText } : {}),
      absPath: f.abs,
    });
  }

  // Select up to 2 companion output tables (explicit, note-anchored, or flipped/newest).
  const candidateTables = explicitTables.length > 0
    ? explicitTables
    : [...walked.tables]
        .sort((a, b) => {
          const sa = (noteTargetPaths.has(a.rel) ? 4 : 0) + (flippedSet.has(a.rel) ? 2 : 0);
          const sb = (noteTargetPaths.has(b.rel) ? 4 : 0) + (flippedSet.has(b.rel) ? 2 : 0);
          return sb - sa || b.mtimeMs - a.mtimeMs;
        })
        .map(t => ({ rel: t.rel, abs: t.abs }));

  const tableStrips: VisualScanTableStrip[] = [];
  for (const tbl of candidateTables.slice(0, 2)) {
    const strip = await readTableMicroStrip(tbl.abs, tbl.rel, pinnedKeys);
    if (strip) tableStrips.push(strip);
  }

  const legibilityAlerts: string[] = [];
  if (perspective) {
    for (const r of perspective.legibility.partialPropagationRisks) legibilityAlerts.push(`PARTIAL_PROPAGATION: ${r.reason}`);
    for (const d of perspective.legibility.viewDrift) legibilityAlerts.push(`VIEW_DRIFT: ${d.reason}`);
    if (preset === 'empathy' && perspective.person.unseenOutputs.length > 0) {
      legibilityAlerts.push(`UNSEEN_BY_PERSON: ${perspective.person.unseenOutputs.join(', ')}`);
    }
  }
  for (const iss of integrityIssues.slice(0, 3)) {
    legibilityAlerts.push(`${iss.kind} (${iss.path}): ${iss.message}`);
  }

  const kSetIntact = perspective?.legibility.intactK ?? [];
  const html = buildContactSheetHtml(preset, loadedTiles, tableStrips, legibilityAlerts, kSetIntact);
  const svgSheet = buildPureNodeSvgSheet(preset, loadedTiles, legibilityAlerts, kSetIntact);

  const summary = [
    `Agent scan (${preset}): ${loadedTiles.length} tile(s)`,
    tableStrips.length ? `${tableStrips.length} table strip(s)` : '',
    integrityIssues.length ? `${integrityIssues.length} integrity alert(s)` : '0 integrity alerts',
    legibilityAlerts.length ? `${legibilityAlerts.length} legibility alert(s)` : '',
    kSetIntact.length ? `${kSetIntact.length} read-only K-set file(s)` : '',
  ].filter(Boolean).join(' · ');

  const scan: VisualScanPayload = {
    preset,
    renderer: 'chromium-sheet',
    summary,
    tiles: loadedTiles.map(lt => lt.tile),
    integrityIssues,
    tableStrips,
    legibilityAlerts,
    kSetIntact,
    svgSheetBytes: Buffer.byteLength(svgSheet, 'utf8'),
  };

  return {
    html,
    svgSheet,
    scan,
    rasterFallback: () => rasterizeWithPythonPil(preset, loadedTiles, tableStrips, legibilityAlerts, kSetIntact, format),
  };
}
