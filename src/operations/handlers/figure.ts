import { localBrowserId } from '../../browser-access.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function figureRead(this: ServicePorts, { method, principal, b, p, owners, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const figures = this.hosts.figuresFor(p);
  const ref = { cellId: b.cellId, plot: b.plot, path: b.path, sha256: b.sha256, page: b.page };
  const res = await figures.read({ ...ref, form: b.form, marks: b.marks, selection: b.selection, where: b.where, limit: b.limit });
  if (principal.id.startsWith('agent:')) {
    const hints = await this.openAnnotationHints(owners, principal.id, {
      figure: { cellId: b.cellId, plot: b.plot, path: b.path, sha256: b.sha256 },
    });
    if (hints.length) return { ...res, openAnnotations: hints };
  }
  return res;
}

export async function figureSelect(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const figures = this.hosts.figuresFor(p);
  const ref = { cellId: b.cellId, plot: b.plot, path: b.path, sha256: b.sha256, page: b.page };
  const result = await figures.select({ ...ref, marks: b.marks, note: b.note, changeId: b.changeId }, principal.id);
  const kept = result.selection;
  const subject = kept.sha256 ? 'file:' + kept.sha256 : kept.cellId + ':' + kept.plot;
  await this.emit(p, 'figure.changed', subject, principal.id);
  if (principal.id.startsWith('agent:')) await this.emit(p, 'figure.changed', subject, localBrowserId);
  return result;
}
