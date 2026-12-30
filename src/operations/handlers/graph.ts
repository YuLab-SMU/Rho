import { metadata } from '../../storage/metadata.js';
import { readOpenAnnotationSummaries } from '@rho-workspace/plugin-annotations';
import { localBrowserId } from '../../browser-access.js';
import { readColdManagedOperations } from '../../graph/service.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function graphRead(this: ServicePorts, { principal, b, p }: ProjectCall) {
  const ports = this.graphPorts(p, principal);
  const isPrivileged = principal.id === localBrowserId || principal.id === 'operator';
  if (isPrivileged || (principal.methods.includes('action.lookup') && principal.methods.includes('resource.list'))) {
    ports.execution = this.config.executionSupport ?? {};
  }
  ports.canReadFigures = isPrivileged || principal.methods.includes('figure.read');
  const result = await this.workGraph.read(p, b, ports);
  if (principal.id.startsWith('agent:')) {
    const [openNotes, pendingOps] = await Promise.all([
      readOpenAnnotationSummaries(p.root, metadata(p, 'annotations')).catch(() => []),
      readColdManagedOperations(p.root, undefined, metadata(p)).catch(() => []),
    ]);
    if (openNotes.length || pendingOps.length) {
      return { ...result, continuity: { openStickyNotes: openNotes.length, pendingManagedOps: pendingOps.length } };
    }
  }
  return result;
}

export async function graphDigest(this: ServicePorts, { principal, b, p }: ProjectCall) {
  return this.workGraph.digest(p, b.maxTokens, this.graphPorts(p, principal), undefined, {
    ...(typeof b.includeToolHints === 'boolean' ? { includeToolHints: b.includeToolHints } : {}),
  });
}
