import { metadata } from '../../storage/metadata.js';
import { EvidenceExporter } from '../../evidence-export.js';
import { requireThat } from '@rho-workspace/plugin-contracts';
import { localBrowserId } from '../../browser-access.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function evidence(this: ServicePorts, { method, principal, b, p, owners }: ProjectCall) {
  requireThat(principal.id === localBrowserId, 'scope', 'Only the person at this machine selects an evidence export.');
  const exporter = new EvidenceExporter(
    p.root,
    {
      thread: (id) => owners.need('annotations').read(id),
      resources: () => owners.need('files').list(),
      bytes: (ref) => owners.need('files').bytes(ref),
      observations: (id) => this.conversations.reviewEvidence(p, id),
      ...(owners.tables ? { table: (ref: any) => owners.need('tables').page(ref, 0, 200) } : {}),
    },
    this.config.evidence, metadata(p),
  );
  return method === 'evidence.preview' ? exporter.preview(b.annotationId) : exporter.export(b);
}
