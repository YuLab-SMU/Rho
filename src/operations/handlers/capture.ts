import { metadata } from '../../storage/metadata.js';
import { CaptureError } from '../../capture/index.js';
import { readOpenAnnotationSummaries } from '@rho-workspace/plugin-annotations';
import { Fault, requireThat } from '@rho-workspace/plugin-contracts';
import { handleCaptureExport } from '../../routes/capture-export.js';
import { localBrowserId } from '../../browser-access.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function visualSessionSync(this: ServicePorts, { principal, b, p }: ProjectCall) {
  requireThat(principal.id === localBrowserId, 'scope', 'Only the local browser tab can sync live visual session state.');
  return this.visualLens.syncSession(p, b);
}

export async function visualRead(this: ServicePorts, { principal, b, p }: ProjectCall) {
  try {
    const isScan = b.mode === 'scan' || Boolean(b.preset) || Boolean(b.targets?.length);
    let scanContext: import('../../visual/scan.js').AgentScanContext | undefined;
    if (isScan) {
      const [openNotes, synced] = await Promise.all([
        readOpenAnnotationSummaries(p.root, metadata(p, 'annotations')).catch(() => []),
        this.workGraph.syncProject(p, this.graphPorts(p, principal)).catch(() => null),
      ]);
      scanContext = {
        openNotes,
        perspective: synced?.hot?.perspective ?? null,
      };
    }
    return await this.visualLens.read(this.url, p, b, scanContext);
  } catch (error) {
    if (error instanceof CaptureError) {
      const kind =
        error.kind === 'busy'
          ? 'conflict'
          : error.kind === 'usage'
            ? 'invalid'
            : error.kind === 'limit'
              ? 'limit'
              : ['browser_missing', 'encoder_missing', 'unreachable'].includes(error.kind)
                ? 'unavailable'
                : 'condition';
      throw new Fault(kind, error.message, { visualKind: error.kind, next: error.next });
    }
    throw error;
  }
}

export async function captureExport(this: ServicePorts, { principal, b, p }: ProjectCall) {
  return handleCaptureExport(this.url, p, principal, b);
}
