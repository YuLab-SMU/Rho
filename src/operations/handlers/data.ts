import fs from 'node:fs/promises';
import { Fault } from '@rho-workspace/plugin-contracts';
import { ProjectPaths } from '@rho-workspace/plugin-files';
import { TABLE_PROFILE_LIMITS } from '../../graph/table-profile-core.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

async function readBoundedTableBytes(absPath: string, maxBytes: number): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const fh = await fs.open(absPath, 'r');
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new Fault('invalid', 'Target path is not a regular file.');
    const readLen = Math.min(st.size, maxBytes);
    const buf = Buffer.allocUnsafe(readLen);
    let offset = 0;
    while (offset < readLen) {
      const { bytesRead } = await fh.read(buf, offset, readLen - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    return { bytes: buf.subarray(0, offset), truncated: st.size > maxBytes };
  } finally {
    await fh.close().catch(() => {});
  }
}

export async function objectRead(this: ServicePorts, { b, owners }: ProjectCall) {
  return owners.need('objects').read(b.resource);
}

export async function mediaDescribe(this: ServicePorts, { b, owners }: ProjectCall) {
  return owners.need('media').describe(b.resource);
}

export async function dataPage(this: ServicePorts, { principal, b, owners, p }: ProjectCall) {
  owners.need('tables');
  const page = await this.workGraph.table(p, 'page', b);
  if (principal.id.startsWith('agent:')) {
    const hints = await this.openAnnotationHints(owners, principal.id, { resource: b.resource, path: page.resource?.path });
    if (hints.length) return { ...page, openAnnotations: hints };
  }
  return page;
}

export async function dataPlot(this: ServicePorts, { b, owners, p }: ProjectCall) {
  owners.need('charts');
  return this.workGraph.table(p, 'plot', b);
}

export async function dataCompare(this: ServicePorts, { b, p, owners }: ProjectCall) {
  const compared = await owners.need('tables').compare(b.left, b.right, b.options);
  await this.emit(p, 'resource.changed', compared.id);
  return compared;
}

export async function dataDiff(this: ServicePorts, { b, p }: ProjectCall) {
  const paths = new ProjectPaths(
    p.root,
    (p.sources ?? []).map(s => ({ id: s.id, root: s.root, name: s.name ?? s.id })),
  );
  const [beforeRes, afterRes] = await Promise.all([
    paths.resolve(b.before, true),
    paths.resolve(b.after, true),
  ]);
  const maxBytes = TABLE_PROFILE_LIMITS.maxCsvScanBytes;
  const [beforeData, afterData, { computeTableTransitionSummary }] = await Promise.all([
    readBoundedTableBytes(beforeRes.file, maxBytes),
    readBoundedTableBytes(afterRes.file, maxBytes),
    import('../../graph/table-profile.js'),
  ]);
  const summary = computeTableTransitionSummary(beforeData.bytes, afterData.bytes, {
    path: afterRes.relative,
    ...(b.entityKey !== undefined ? { entityKey: b.entityKey } : {}),
    oldBytesTruncated: beforeData.truncated,
    newBytesTruncated: afterData.truncated,
  });
  return {
    before: beforeRes.relative,
    after: afterRes.relative,
    ...summary,
  };
}
