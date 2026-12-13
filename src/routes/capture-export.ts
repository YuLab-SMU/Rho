import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { confined, Fault, requireThat } from '@rho-workspace/plugin-contracts';
import { CaptureError, captureReplay, captureShot, type CaptureFormat } from '../capture/index.js';
import { localBrowserId } from '../browser-access.js';
import type { Principal, Project } from '../state.js';

export async function handleCaptureExport(baseUrl: string, p: Project, principal: Principal, b: any) {
  requireThat(principal.id === localBrowserId, 'scope', 'Only the person at this machine can export UI captures.');
  const rootExists = await fs.stat(p.root).then(s => s.isDirectory(), () => false);
  requireThat(rootExists, 'not_found', `Registered project folder is missing on disk: ${p.root}. Recreate the folder or run "rho remove --missing" to clean stale entries.`, { projectId: p.id, missingRoot: true });
  const mode: 'shot' | 'replay' = b.mode ?? 'shot';
  const format: CaptureFormat = b.format ?? (mode === 'replay' ? 'mp4' : 'png');
  requireThat(mode === 'replay' || format === 'png', 'invalid', 'Screen snapshots (mode: "shot") export PNG images; use mode: "replay" for GIF, MP4 or WebM.');
  const stamp = new Date().toISOString().replace(/[-:.]/g, '');
  const exportId: string = b.exportId ?? `${mode}-${format}-${stamp}-${randomBytes(2).toString('hex')}`;
  requireThat(/^[A-Za-z0-9._-]{1,80}$/.test(exportId) && exportId !== '.' && exportId !== '..' && !exportId.includes('..'), 'invalid', 'exportId must be a safe folder name without path traversal.');
  const relativeDir = path.posix.join('exports/captures', exportId);
  const destDir = await confined(p.root, relativeDir, true);
  await fs.mkdir(path.dirname(destDir), { recursive: true });
  await fs.mkdir(destDir).catch((e: NodeJS.ErrnoException) => {
    throw e.code === 'EEXIST' ? new Fault('conflict', `Export folder ${relativeDir} already exists. Choose a new exportId.`, { destination: relativeDir }) : e;
  });
  const fileName = `${mode}.${format}`;
  const outFile = path.join(destDir, fileName);
  const manifestFile = path.join(destDir, 'capture-manifest.json');
  const viewport: [number, number] | undefined = b.viewport ? [b.viewport.width, b.viewport.height] : undefined;
  try {
    const outcome = mode === 'shot'
      ? await captureShot({
          baseUrl,
          projectId: p.id,
          projectName: p.name ?? path.basename(p.root),
          page: b.page,
          workspace: b.workspace,
          conversation: b.conversationId,
          panel: b.panel,
          replayAt: b.replayAt,
          chrome: b.chrome,
          viewport,
          dpr: b.dpr,
          out: outFile,
          manifestPath: manifestFile,
          extraRedactPrefixes: [p.root],
        })
      : await captureReplay({
          baseUrl,
          projectId: p.id,
          projectName: p.name ?? path.basename(p.root),
          projectRoot: p.root,
          conversationId: b.conversationId,
          granularity: b.granularity,
          panel: b.panel,
          chrome: b.chrome,
          viewport,
          dpr: b.dpr,
          outputs: [{ path: outFile, format }],
          width: b.width,
          fps: b.fps,
          manifestPath: manifestFile,
          extraRedactPrefixes: [p.root],
        });
    return {
      exportId,
      destination: relativeDir,
      mode,
      outputs: outcome.manifest.outputs.map(o => ({
        path: path.posix.join(relativeDir, path.basename(o.path)),
        format: o.format,
        bytes: o.bytes,
        sha256: o.sha256,
        ...(o.width !== undefined ? { width: o.width } : {}),
        ...(o.height !== undefined ? { height: o.height } : {}),
        ...(o.frames !== undefined ? { frames: o.frames } : {}),
        ...(o.durationSeconds !== undefined ? { durationSeconds: o.durationSeconds } : {}),
        ...(o.warning ? { warning: o.warning } : {}),
      })),
      manifestPath: path.posix.join(relativeDir, 'capture-manifest.json'),
      partial: outcome.manifest.partial,
      ...(outcome.manifest.partialReason ? { partialReason: outcome.manifest.partialReason } : {}),
    };
  } catch (error) {
    await fs.rmdir(destDir).catch(() => {});
    if (error instanceof CaptureError) {
      const kind = error.kind === 'busy' ? 'conflict'
        : error.kind === 'usage' ? 'invalid'
        : error.kind === 'limit' ? 'limit'
        : ['browser_missing', 'encoder_missing', 'unreachable'].includes(error.kind) ? 'unavailable'
        : 'condition';
      throw new Fault(kind, error.message, { captureKind: error.kind, next: error.next });
    }
    throw error;
  }
}
