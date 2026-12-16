import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { warnIfStaleService } from '../background.js';
import { launchCaptureBrowser, parseDpr } from '../capture/browser.js';
import { CaptureError } from '../capture/types.js';
import { findProject } from '../connect-cli.js';
import {
  visualLimits,
  type VisualChrome,
  type VisualImageFormat,
  type VisualPage,
  type VisualPanel,
  type VisualReadOutput,
  type VisualTarget,
} from './types.js';

export const visualUsage = `Inspect rendered Rho WebUI visual state (Agent Visual Lens) from the shell:
  rho visual scan [PROJECT_FOLDER] [--preset delta|integrity|gallery|empathy] [--out FILE]
  rho visual tree [PROJECT_FOLDER] [OPTIONS]      print compact DOM / Shadow-DOM / iframe visual tree
  rho visual shot [PROJECT_FOLDER] --out FILE     render screenshot via warm server pool + visual tree
  rho visual live [PROJECT_FOLDER] [--json]       inspect active synced browser tab status and visual tree
  rho visual doctor [--json]                      check Chromium availability and visual budgets

Options:
  --out FILE                Image file path for shot/scan (.webp or .png; required for shot)
  --preset NAME             delta|integrity|gallery|empathy (for scan; default: delta)
  --targets LIST            Comma-separated project-relative figure/table paths (for scan)
  --target MODE             live|headless|node (default: live; node forces zero-Chromium fast scan)
  --page NAME               overview|studio|graph|research|skills|review|agent|settings|console|notebook|rho-skills|files|plugins|processes
  --workspace ID            Studio composition ID (e.g. workspace)
  --conversation ID         Conversation ID to show in Studio or Agent panel
  --panel MODE              none|agent|notes
  --replay-at MS            Historical replay timestamp in epoch milliseconds
  --chrome MODE             full|stage
  --view VIEW_ID            Deep-link and crop one [data-rho-view-id] pane
  --note ANNOTATION_ID      Deep-link and scroll to a sticky note anchor
  --lines START[-END]       Deep-link and scroll an editor view read-only to line range
  --format FMT              webp|png (default: inferred from --out extension, else webp)
  --max-width N             Max image width in pixels, 320..1920 (default: ${visualLimits.defaultWidth})
  --viewport WxH            Override viewport size (e.g. 1280x800)
  --dpr N                   Device pixel ratio, 1..2 (default: ${visualLimits.defaultDpr})
  --state-dir DIR           Rho service state directory
  --json                    Print machine-readable JSON on stdout (image bytes written to --out)
  -h, --help                Show this help
`;

const validPages = new Set<VisualPage>([
  'overview', 'studio', 'graph', 'skills', 'review', 'agent', 'settings',
  'console', 'notebook', 'rho-skills', 'research', 'files', 'plugins', 'processes',
]);

function fail(code: number, message: string): number {
  process.stderr.write(message.trimEnd() + '\n');
  return code;
}

function parseViewportFlag(raw: string | undefined): { width: number; height: number } | undefined {
  if (!raw) return undefined;
  const match = /^(\d{3,4})x(\d{3,4})$/.exec(raw.trim());
  const width = match ? Number(match[1]) : 0;
  const height = match ? Number(match[2]) : 0;
  if (!match || width < visualLimits.minWidth || width > visualLimits.maxWidth || height < visualLimits.minHeight || height > visualLimits.maxHeight) {
    throw new CaptureError(
      'usage',
      `Viewport "${raw}" is outside allowed bounds (${visualLimits.minWidth}..${visualLimits.maxWidth} x ${visualLimits.minHeight}..${visualLimits.maxHeight}).`,
      'Pass a viewport such as --viewport 1280x800.',
    );
  }
  return { width, height };
}

function formatHumanVisualSummary(res: VisualReadOutput, savedPath?: string): string {
  const lines: string[] = [];
  const liveTag = res.liveSession.connected
    ? `live tab ${res.liveSession.tabId ?? ''} (${res.liveSession.stale ? 'stale' : 'active'}, age ${res.liveSession.ageMs ?? 0} ms)`
    : 'no active local browser tab';
  lines.push(`Visual Lens [${res.source}${res.pixelSource && res.pixelSource !== 'none' ? ` / ${res.pixelSource}` : ''}] · ${res.renderMs} ms · ${liveTag}`);
  lines.push(`Address: ${res.address.hash} (page=${res.address.page ?? 'unknown'}${res.address.workspace ? `, workspace=${res.address.workspace}` : ''}${res.address.view ? `, view=${res.address.view}` : ''})`);

  if (savedPath && res.image) {
    lines.push(`Image: ${savedPath} (${res.image.format}, ${res.image.width}x${res.image.height}, ${res.image.bytes} bytes${res.image.fallbackFrom ? `, fallback from ${res.image.fallbackFrom}` : ''})`);
  } else if (res.imageOmittedReason) {
    lines.push(`Image omitted: ${res.imageOmittedReason}`);
  }
  if (res.partial && res.partialReason) {
    lines.push(`Partial: ${res.partialReason}`);
  }

  const tree = res.tree;
  if (tree) {
    lines.push(`Viewport: ${tree.viewport.width}x${tree.viewport.height}@${tree.viewport.dpr}x · phase=${tree.phase ?? 'unknown'} · shadows=${tree.shadowRootCount} · frames=${tree.frameCount}${tree.overflowX ? ' · OVERFLOW-X' : ''}${tree.truncated ? ` · truncated(+${tree.omittedNodes})` : ''}`);
    if (tree.alerts.length) {
      lines.push(`Alerts (${tree.alerts.length}): ${tree.alerts.join(' | ')}`);
    }
    if (tree.overlays.length) {
      lines.push(`Overlays (${tree.overlays.length}): ${tree.overlays.map(o => `${o.kind}${o.title ? ` "${o.title}"` : ''}`).join(', ')}`);
    }
    if (tree.stickyNotes.length) {
      lines.push(`Sticky notes (${tree.stickyNotes.length}): ${tree.stickyNotes.map(n => `${n.author ? n.author + ': ' : ''}${n.text}`).join(' | ')}`);
    }
    for (const pane of tree.panes) {
      const rect = `${pane.rect[0]},${pane.rect[1]} ${pane.rect[2]}x${pane.rect[3]}`;
      lines.push(`  - [${pane.id}] ${pane.component} (${pane.state}${pane.active ? ', active' : ''}${pane.empty ? ', empty' : ''}) @ ${rect}${pane.title ? ` · "${pane.title}"` : ''}`);
      if (pane.alerts?.length) lines.push(`      alerts: ${pane.alerts.join(' | ')}`);
      if (pane.frames?.length) {
        for (const f of pane.frames) {
          lines.push(`      iframe#${f.frameIndex} (${f.state})${f.title ? ` "${f.title}"` : ''}${f.headings?.length ? ` headings=[${f.headings.join(', ')}]` : ''}${f.textExcerpt ? ` :: ${f.textExcerpt.slice(0, 120)}` : ''}`);
        }
      }
      if (pane.summary) {
        const compact = JSON.stringify(pane.summary);
        lines.push(`      summary: ${compact.length > 220 ? compact.slice(0, 219) + '…' : compact}`);
      }
    }
  }
  return lines.join('\n') + '\n';
}

export async function visualCli(args: string[]): Promise<number> {
  const first = args[0];
  if (!first || first === '-h' || first === '--help') {
    process.stdout.write(visualUsage);
    return 0;
  }

  const sub = ['scan', 'tree', 'shot', 'live', 'doctor'].includes(first) ? first : 'tree';
  const rest = ['scan', 'tree', 'shot', 'live', 'doctor'].includes(first) ? args.slice(1) : args;

  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        out: { type: 'string' },
        preset: { type: 'string' },
        targets: { type: 'string' },
        target: { type: 'string' },
        page: { type: 'string' },
        workspace: { type: 'string' },
        conversation: { type: 'string' },
        panel: { type: 'string' },
        'replay-at': { type: 'string' },
        chrome: { type: 'string' },
        view: { type: 'string' },
        note: { type: 'string' },
        lines: { type: 'string' },
        format: { type: 'string' },
        'max-width': { type: 'string' },
        viewport: { type: 'string' },
        dpr: { type: 'string' },
        'state-dir': { type: 'string' },
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    return fail(2, `${(error as Error).message}\n\n${visualUsage}`);
  }

  const { values, positionals } = parsed;
  if (values.help) {
    process.stdout.write(visualUsage);
    return 0;
  }

  if (sub === 'doctor') {
    let browserInfo: { available: boolean; name?: string; error?: string };
    try {
      const launched = await launchCaptureBrowser('auto');
      await launched.browser.close().catch(() => {});
      browserInfo = { available: true, name: launched.name };
    } catch (error) {
      browserInfo = { available: false, error: error instanceof Error ? error.message : String(error) };
    }
    const report = {
      ok: browserInfo.available,
      browser: browserInfo,
      limits: visualLimits,
    };
    if (values.json) {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    } else {
      process.stdout.write([
        `Visual Lens doctor:`,
        `  Chromium renderer: ${browserInfo.available ? `ready (${browserInfo.name})` : `unavailable (${browserInfo.error})`}`,
        `  Warm pool: maxWarmPages=${visualLimits.maxWarmPages}, idleTtlMs=${visualLimits.idleTtlMs}, maxConcurrentRenders=${visualLimits.maxConcurrentRenders}`,
        `  Budgets: maxImageBytes=${visualLimits.maxImageBytes}, maxTreeBytes=${visualLimits.maxTreeBytes}, maxFrames=${visualLimits.maxFrames}`,
      ].join('\n') + '\n');
    }
    return browserInfo.available ? 0 : 1;
  }

  try {
    const target: VisualTarget = values.target === 'headless' ? 'headless' : values.target === 'node' ? 'node' : values.target === undefined || values.target === 'live'
      ? 'live'
      : (() => { throw new CaptureError('usage', `Unknown --target "${values.target}".`, 'Use --target live, headless or node.'); })();
    const preset = values.preset
      ? (['delta', 'integrity', 'gallery', 'empathy'].includes(values.preset) ? values.preset as 'delta' | 'integrity' | 'gallery' | 'empathy' : (() => { throw new CaptureError('usage', `Unknown --preset "${values.preset}".`, 'Use delta, integrity, gallery or empathy.'); })())
      : undefined;
    const targets = values.targets ? values.targets.split(',').map(s => s.trim()).filter(Boolean) : undefined;

    const page = values.page ? (validPages.has(values.page as VisualPage) ? values.page as VisualPage : (() => { throw new CaptureError('usage', `Unknown --page "${values.page}".`, `Use one of: ${[...validPages].join(', ')}.`); })()) : undefined;
    const panel = values.panel ? (['none', 'agent', 'notes'].includes(values.panel) ? values.panel as VisualPanel : (() => { throw new CaptureError('usage', `Unknown --panel "${values.panel}".`, 'Use --panel none, agent or notes.'); })()) : undefined;
    const chrome = values.chrome ? (['full', 'stage'].includes(values.chrome) ? values.chrome as VisualChrome : (() => { throw new CaptureError('usage', `Unknown --chrome "${values.chrome}".`, 'Use --chrome full or --chrome stage.'); })()) : undefined;
    const replayAt = values['replay-at'] !== undefined
      ? (/^\d+$/.test(values['replay-at'].trim()) ? Number(values['replay-at'].trim()) : (() => { throw new CaptureError('usage', `Invalid --replay-at "${values['replay-at']}".`, 'Pass epoch milliseconds.'); })())
      : undefined;
    const viewport = parseViewportFlag(values.viewport);
    const dpr = values.dpr !== undefined ? parseDpr(values.dpr) : undefined;
    const maxWidth = values['max-width'] !== undefined
      ? (/^\d+$/.test(values['max-width'].trim()) ? Number(values['max-width'].trim()) : (() => { throw new CaptureError('usage', `Invalid --max-width "${values['max-width']}".`, 'Pass an integer between 320 and 1920.'); })())
      : undefined;

    if (sub === 'shot' && !values.out) {
      throw new CaptureError('usage', 'rho visual shot requires --out FILE (.webp or .png).', 'Pass e.g. --out screen.webp.');
    }

    let format: VisualImageFormat | undefined;
    if (values.format) {
      if (values.format !== 'webp' && values.format !== 'png') {
        throw new CaptureError('usage', `Unknown --format "${values.format}".`, 'Use --format webp or --format png.');
      }
      format = values.format;
    } else if (values.out) {
      format = values.out.toLowerCase().endsWith('.png') ? 'png' : 'webp';
    }

    const asked = path.resolve(positionals[0] ?? process.cwd());
    const folder = await fs.realpath(asked).catch(() => null);
    if (!folder) return fail(1, `Project folder does not exist on disk: ${asked}.`);

    const search = await findProject(folder, values['state-dir'] ? path.resolve(values['state-dir']) : null, { includeSources: true });
    if (!search.found) return fail(search.code, search.message);
    await warnIfStaleService(search.found.state);

    const mode = sub === 'scan' ? 'scan' : sub === 'shot' ? 'both' : 'tree';
    const response = await search.found.client.call('visual.read', {
      projectId: search.found.project.id,
      mode,
      target,
      ...(preset ? { preset } : {}),
      ...(targets?.length ? { targets } : {}),
      ...(page ? { page } : {}),
      ...(values.workspace ? { workspace: values.workspace } : {}),
      ...(values.conversation ? { conversationId: values.conversation } : {}),
      ...(panel ? { panel } : {}),
      ...(replayAt !== undefined ? { replayAt } : {}),
      ...(chrome ? { chrome } : {}),
      ...(values.view ? { view: values.view } : {}),
      ...(values.note ? { note: values.note } : {}),
      ...(values.lines ? { lines: values.lines } : {}),
      ...(format ? { format } : {}),
      ...(maxWidth !== undefined ? { maxWidth } : {}),
      ...(viewport ? { viewport } : {}),
      ...(dpr !== undefined ? { dpr } : {}),
    }) as VisualReadOutput;

    let savedPath: string | undefined;
    if (values.out && response.image?.dataBase64) {
      savedPath = path.resolve(values.out);
      await fs.mkdir(path.dirname(savedPath), { recursive: true });
      await fs.writeFile(savedPath, Buffer.from(response.image.dataBase64, 'base64'));
    }

    if (values.json) {
      const { image, ...restOut } = response;
      const imageMeta = image ? {
        mimeType: image.mimeType,
        format: image.format,
        width: image.width,
        height: image.height,
        bytes: image.bytes,
        sha256: image.sha256,
        ...(image.fallbackFrom ? { fallbackFrom: image.fallbackFrom } : {}),
        ...(savedPath ? { path: savedPath } : {}),
      } : undefined;
      process.stdout.write(JSON.stringify({ ok: true, ...restOut, ...(imageMeta ? { image: imageMeta } : {}) }, null, 2) + '\n');
    } else {
      process.stdout.write(formatHumanVisualSummary(response, savedPath));
    }
    return 0;
  } catch (error) {
    if (error instanceof CaptureError) {
      return fail(error.kind === 'usage' ? 2 : 1, `${error.message}\n${error.next}`);
    }
    const e = error as { error?: { message?: string }; message?: string };
    return fail(1, e?.error?.message ?? e?.message ?? String(error));
  }
}
